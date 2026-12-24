/**
 * 告警引擎的**租户目录**（跨租户**只读**枚举）。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` R-44（`tenants` 不在 RLS 覆盖内，跨租户事务
 *     **只做只读枚举**，枚举后逐租户开独立事务评估）、R-45（单租户失败隔离）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 7 第 21 / 22 条；
 *   - 工程规范 ES-63（应用角色须 `NOSUPERUSER` + `NOBYPASSRLS`）。
 *
 * ## 为什么这里允许跨租户
 *
 * `tenants` 是租户的**名录**，本身不存租户数据（它连 `tenant_id` 列都没有），
 * 因此 DDL §12 的 RLS 表清单里没有它。引擎要裁决**所有**租户的规则，
 * 就必须先知道有哪些租户。
 *
 * 越权面被两道门守住：
 *
 *   ① **跨租户事务只读**——这里只发 `SELECT`，不写任何行；
 *   ② **逐租户上下文**——枚举出来的 id 只用来建立租户上下文，
 *      后续每条 SQL 仍带 `tenant_id` 条件，且事务内 `set_config('app.tenant_id', …)`。
 *
 * 本文件属于 infrastructure 层：允许碰数据库（工程规范 ES-12）。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import type { AlertTenantDirectory } from "@agentvisor/alert/application";

/** `tenants` 表的一行（只取需要的列）。 */
interface TenantRow {
  readonly id: string;
}

/** 告警引擎的租户目录（跨租户只读）。 */
export class PostgresAlertTenantDirectory extends TenantRepository implements AlertTenantDirectory {
  constructor(pool: Pool) {
    super(pool);
  }

  async listTenantIds(): Promise<readonly string[]> {
    // `tenantId: null` = 跨租户事务：不设 `app.tenant_id`。
    // 这里**只读**——任何写操作都必须回到带租户上下文的 `tenantQuery` 里。
    return this.crossTenantQuery(async (client) => {
      const result = await client.query<TenantRow>(
        `SELECT id
           FROM tenants
          ORDER BY id ASC`,
      );
      return result.rows.map((row) => row.id);
    });
  }
}
