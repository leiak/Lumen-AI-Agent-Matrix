/**
 * 审计事件查询用例（观测读侧）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listAuditEvents`；
 *   - `docs/security/roles-permissions.md` §8 矩阵第 54 行（`audit:read`，
 *     仅 owner / admin / operator 可见——RBAC 判定在 Guard 里做）；
 *   - `docs/platform/audit-events.md` §6（事件字段）。
 *
 * ## 这个用例只做两件事
 *
 *   ① 按 `ctx` 的租户与项目边界查（边界由仓储的 SQL 收口，用例不重复判断）；
 *   ② 把分页元数据算出来（`has_next`）。
 *
 * 权限判定**不在这里**——它在 `PermissionGuard` 里、发生在业务代码之前。
 * 用例层再判一遍权限，等于把"谁能看"这件事分散到两个地方。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AuditEventFilters,
  AuditEventQueryRepository,
  AuditEventRecord,
} from "./audit-query.repository";

/** 列表命令。 */
export interface ListAuditEventsCommand {
  readonly filters: AuditEventFilters;
  readonly page: number;
  readonly page_size: number;
}

/** 列表结果（分页元数据与包络的 `PageMeta` 同形）。 */
export interface ListAuditEventsResult {
  readonly items: readonly AuditEventRecord[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 列出审计事件。 */
export class ListAuditEventsUseCase {
  constructor(private readonly events: AuditEventQueryRepository) {}

  async execute(
    command: ListAuditEventsCommand,
    ctx: RequestContext,
  ): Promise<ListAuditEventsResult> {
    const page = await this.events.list(ctx, command.filters, command.page, command.page_size);

    return {
      items: page.items,
      page: command.page,
      page_size: command.page_size,
      total: page.total,
      has_next: command.page * command.page_size < page.total,
    };
  }
}
