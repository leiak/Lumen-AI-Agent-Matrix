/**
 * 租户目录的 PostgreSQL 实现（**唯一**允许跨租户读的实现）。
 *
 * **强制约束**：
 *   ① 禁止 `SELECT *`（ES-54）；
 *   ② 调用方必须是 `internal` 主体——一个 HTTP 请求绝不能枚举租户；
 *   ③ 以**跨租户事务**执行（`tenantId: null`）——
 *      `tenants` 表**不在** RLS 列表内，它是租户的**名录**，本身不是租户数据。
 *
 * ## 为什么这里可以跨租户，而别处不行
 *
 * RLS 的语义是"看不见的行等于没有"。worker 要裁决**所有**租户的实例，
 * 就必须先知道有哪些租户。关掉 RLS 是错的做法；
 * 正确的做法是：租户名录表不在 RLS 列表内（它不存租户数据），
 * worker 读到租户 id 后，**逐个租户**用带 `app.tenant_id` 的上下文去裁决。
 *
 * 越权面被两道门守住：
 *
 *   ① 主体校验——只有 `internal` 主体能枚举（HTTP 请求的主体恒不是它）；
 *   ② 逐租户上下文——枚举出来的 id 只能用来**建立租户上下文**，
 *      后续每条 SQL 仍带 `tenant_id` 条件。
 */

import type { Pool } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { TenantDirectoryRepository } from "../application/tenant-directory.repository";

/** `tenants` 表的一行（只取需要的列）。 */
interface TenantRow {
  readonly id: string;
}

export class PostgresTenantDirectoryRepository implements TenantDirectoryRepository {
  constructor(private readonly pool: Pool) {}

  async listTenantIds(ctx: RequestContext): Promise<readonly string[]> {
    // 主体校验在 SQL **之前**：不合格的调用方连连接都不借。
    if (ctx.principal_type !== "internal") {
      throw new PlatformError(
        ERROR_CODES.ROLE_FORBIDDEN,
        "枚举租户是内部运维操作，只允许 internal 主体调用",
      );
    }

    // `tenantId: null` = 跨租户事务：不设 `app.tenant_id`。
    return withTenantTransaction(this.pool, { tenantId: null }, async (client) => {
      const result = await client.query<TenantRow>(
        `SELECT id
           FROM tenants
          ORDER BY id ASC`,
      );
      return result.rows.map((row) => row.id);
    });
  }
}
