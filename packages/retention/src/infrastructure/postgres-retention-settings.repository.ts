/**
 * 保留期设置的 PostgreSQL 实现。
 *
 * **契约依据**：`docs/security/data-retention-and-masking.md` §1（保留期来源）、
 * DM-01（不硬编码）、`docs/data/database-ddl.sql`（`platform_settings` 种子
 * `retention.default`）。
 *
 * ## 三条纪律
 *
 *   ① **只读平台级配置**：`platform_settings` **不在** RLS 列表内
 *      （它存的是平台自身的配置，不是租户数据），因此以跨租户只读事务读取；
 *   ② **主体校验在 SQL 之前**：只有 `internal` 主体能读保留期——
 *      一个 HTTP 请求绝不该改保留期；
 *   ③ **不合法就抛错**：配置缺项 / 非整数 / < 1 天一律抛
 *      `RetentionPolicyError`，**绝不**退回"代码里的默认值"——
 *      那等于把天数硬编码换个地方藏起来。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { parseRetentionPolicy, type RetentionPolicy } from "../domain/retention-policy";
import type { RetentionSettingsRepository } from "../application/retention-settings.port";

/** 保留期配置项的键。 */
export const RETENTION_SETTING_KEY = "retention.default";

/** `platform_settings` 的一行（只取需要的列）。 */
interface PlatformSettingRow {
  readonly value: unknown;
}

export class PostgresRetentionSettingsRepository
  extends TenantRepository
  implements RetentionSettingsRepository
{
  constructor(pool: Pool) {
    super(pool);
  }

  async loadPolicy(ctx: RequestContext): Promise<RetentionPolicy> {
    if (ctx.principal_type !== "internal") {
      throw new PlatformError(
        ERROR_CODES.ROLE_FORBIDDEN,
        "读取保留期是内部运维操作，只允许 internal 主体调用",
      );
    }

    // `platform_settings` 是平台级配置表，不带 tenant_id，
    // 因此以**跨租户只读**事务读取（`tenantId: null`）。
    const value = await this.crossTenantQuery(async (client) => {
      const result = await client.query<PlatformSettingRow>(
        `SELECT value
           FROM platform_settings
          WHERE key = $1`,
        [RETENTION_SETTING_KEY],
      );
      return result.rows[0]?.value;
    });

    if (value === undefined) {
      throw new PlatformError(
        ERROR_CODES.INTERNAL_ERROR,
        `platform_settings 缺少保留期配置：${RETENTION_SETTING_KEY}`,
      );
    }

    return parseRetentionPolicy(value);
  }
}
