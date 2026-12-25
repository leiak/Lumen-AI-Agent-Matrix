/**
 * `@agentvisor/tenancy` —— 请求上下文与权限点判定。
 *
 * 认证主体五类（`docs/security/auth-security.md`，C-04）：
 *   User / Agent / Agent-bootstrap / Internal / Platform→Agent。
 *
 * ## 本文件是**代码侧**的权限矩阵，不是真源
 *
 * 真源是 `docs/security/roles-permissions.md`（§2 全量权限点表 + §6 角色 × 权限点速查表），
 * 角色闭集另见 `docs/glossary.md` §5 与 DDL `project_members.role` 的 CHECK 约束。
 *
 * 本文件与真源的一致性由门禁 `tools/contract-check/check_permission_matrix.py`
 * （PM-1 ~ PM-4）强制：**任何一侧改了而另一侧没改，门禁立刻失败**。
 * 历史教训：早期代码里用的是 `owner` / `admin` / 5 角色 / 20 个权限点的缩写矩阵，
 * 与文档的 6 角色 / 53 权限点**完全不同**——`developer` 这个角色在代码里根本不存在，
 * 于是"开发者可以注册智能体"这条规则在实现层失效。
 */

import type { TenantId } from "@agentvisor/db";

export type { TenantId };

/** 五类认证主体。 */
export type PrincipalType = "user" | "agent" | "agent_bootstrap" | "internal" | "platform";

/** 平台内置角色（项目级；真源：`docs/security/roles-permissions.md` §1）。 */
export type Role =
  "project_owner" | "project_admin" | "developer" | "operator" | "invoker" | "viewer";

/** 请求上下文：所有仓储方法与权限判定的唯一入参来源。 */
export interface RequestContext {
  readonly tenant_id: TenantId;
  readonly project_id: string;
  readonly subject: string;
  readonly principal_type: PrincipalType;
  readonly roles: readonly Role[];
  readonly trace_id: string;
  readonly request_id: string;
  /**
   * W3C `traceparent`（链路传播的唯一权威）。
   *
   * **可选**：不是所有入口都带得出它（如后台任务执行器没有入站请求头）。
   * 缺省时下游**不得伪造**一个——伪造的 traceparent 会把两条链路接成一条，
   * 排障时看到的是一条不存在的因果关系。缺省就是"这条链路没有 W3C 标识"。
   */
  readonly traceparent?: string;
}

/** 权限点（`docs/security/roles-permissions.md` §2 是唯一真源）。 */
export type PermissionPoint =
  | "project:create"
  | "project:read"
  | "project:update"
  | "project:delete"
  | "project:overview_read"
  | "env:read"
  | "env:create"
  | "env:update"
  | "env:delete"
  | "member:read"
  | "member:write"
  | "member:delete"
  | "agent:register"
  | "agent:validate"
  | "agent:read"
  | "agent:update"
  | "agent:delete"
  | "agent:version_read"
  | "agent:version_create"
  | "agent:version_deprecate"
  | "agent:enable"
  | "agent:disable"
  | "agent:offline"
  | "agent:online"
  | "deployment:update"
  | "credential:read"
  | "credential:create"
  | "credential:rotate"
  | "credential:revoke"
  | "bootstrap_credential:read"
  | "bootstrap_credential:create"
  | "bootstrap_credential:revoke"
  | "agent:invoke"
  | "agent:invoke_stream"
  | "agent:debug"
  | "task:read"
  | "task:cancel"
  | "agent:metric_read"
  | "agent:log_read"
  | "call:read"
  | "call:trace_read"
  | "topology:read"
  | "alert_rule:read"
  | "alert_rule:write"
  | "alert_rule:delete"
  | "alert:read"
  | "alert:ack"
  | "audit:read"
  | "config:read"
  | "config:write"
  | "event:stream"
  | "orchestration:read"
  | "orchestration:write"
  | "orchestration:validate"
  | "orchestration:run"
  | "orchestration:execution_read";

/** 全部权限点（供枚举、校验与门禁比对使用）。 */
export const ALL_PERMISSION_POINTS: readonly PermissionPoint[] = [
  "project:create",
  "project:read",
  "project:update",
  "project:delete",
  "project:overview_read",
  "env:read",
  "env:create",
  "env:update",
  "env:delete",
  "member:read",
  "member:write",
  "member:delete",
  "agent:register",
  "agent:validate",
  "agent:read",
  "agent:update",
  "agent:delete",
  "agent:version_read",
  "agent:version_create",
  "agent:version_deprecate",
  "agent:enable",
  "agent:disable",
  "agent:offline",
  "agent:online",
  "deployment:update",
  "credential:read",
  "credential:create",
  "credential:rotate",
  "credential:revoke",
  "bootstrap_credential:read",
  "bootstrap_credential:create",
  "bootstrap_credential:revoke",
  "agent:invoke",
  "agent:invoke_stream",
  "agent:debug",
  "task:read",
  "task:cancel",
  "agent:metric_read",
  "agent:log_read",
  "call:read",
  "call:trace_read",
  "topology:read",
  "alert_rule:read",
  "alert_rule:write",
  "alert_rule:delete",
  "alert:read",
  "alert:ack",
  "audit:read",
  "config:read",
  "config:write",
  "event:stream",
  "orchestration:read",
  "orchestration:write",
  "orchestration:validate",
  "orchestration:run",
  "orchestration:execution_read",
];

/** 全部角色。 */
export const ALL_ROLES: readonly Role[] = [
  "project_owner",
  "project_admin",
  "developer",
  "operator",
  "invoker",
  "viewer",
];

/** 角色 → 权限点矩阵（与 `roles-permissions.md` §6 逐行一致）。 */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly PermissionPoint[]>> = {
  project_owner: [
    "project:create",
    "project:read",
    "project:update",
    "project:delete",
    "project:overview_read",
    "env:read",
    "env:create",
    "env:update",
    "env:delete",
    "member:read",
    "member:write",
    "member:delete",
    "agent:register",
    "agent:validate",
    "agent:read",
    "agent:update",
    "agent:delete",
    "agent:version_read",
    "agent:version_create",
    "agent:version_deprecate",
    "agent:enable",
    "agent:disable",
    "agent:offline",
    "agent:online",
    "deployment:update",
    "credential:read",
    "credential:create",
    "credential:rotate",
    "credential:revoke",
    "bootstrap_credential:read",
    "bootstrap_credential:create",
    "bootstrap_credential:revoke",
    "agent:invoke",
    "agent:invoke_stream",
    "agent:debug",
    "task:read",
    "task:cancel",
    "agent:metric_read",
    "agent:log_read",
    "call:read",
    "call:trace_read",
    "topology:read",
    "alert_rule:read",
    "alert_rule:write",
    "alert_rule:delete",
    "alert:read",
    "alert:ack",
    "audit:read",
    "config:read",
    "config:write",
    "event:stream",
    "orchestration:read",
    "orchestration:write",
    "orchestration:validate",
    "orchestration:run",
    "orchestration:execution_read",
  ],
  project_admin: [
    "project:create",
    "project:read",
    "project:update",
    "project:overview_read",
    "env:read",
    "env:create",
    "env:update",
    "env:delete",
    "member:read",
    "member:write",
    "member:delete",
    "agent:register",
    "agent:validate",
    "agent:read",
    "agent:update",
    "agent:delete",
    "agent:version_read",
    "agent:version_create",
    "agent:version_deprecate",
    "agent:enable",
    "agent:disable",
    "agent:offline",
    "agent:online",
    "deployment:update",
    "credential:read",
    "credential:create",
    "credential:rotate",
    "credential:revoke",
    "agent:invoke",
    "agent:invoke_stream",
    "agent:debug",
    "task:read",
    "task:cancel",
    "agent:metric_read",
    "agent:log_read",
    "call:read",
    "call:trace_read",
    "topology:read",
    "alert_rule:read",
    "alert_rule:write",
    "alert_rule:delete",
    "alert:read",
    "alert:ack",
    "audit:read",
    "config:read",
    "config:write",
    "event:stream",
    "orchestration:read",
    "orchestration:write",
    "orchestration:validate",
    "orchestration:run",
    "orchestration:execution_read",
  ],
  developer: [
    "project:read",
    "project:overview_read",
    "env:read",
    "agent:register",
    "agent:validate",
    "agent:read",
    "agent:update",
    "agent:version_read",
    "agent:version_create",
    "agent:version_deprecate",
    "agent:invoke",
    "agent:invoke_stream",
    "agent:debug",
    "task:read",
    "task:cancel",
    "agent:metric_read",
    "call:read",
    "call:trace_read",
    "topology:read",
    "config:read",
    "config:write",
    "event:stream",
    "orchestration:read",
    "orchestration:write",
    "orchestration:validate",
    "orchestration:run",
    "orchestration:execution_read",
  ],
  operator: [
    "project:read",
    "project:overview_read",
    "env:read",
    "agent:read",
    "agent:version_read",
    "agent:enable",
    "agent:disable",
    "agent:offline",
    "agent:online",
    "deployment:update",
    "agent:invoke",
    "agent:invoke_stream",
    "task:read",
    "task:cancel",
    "agent:metric_read",
    "agent:log_read",
    "call:read",
    "call:trace_read",
    "topology:read",
    "alert_rule:read",
    "alert_rule:write",
    "alert:read",
    "alert:ack",
    "audit:read",
    "config:read",
    "event:stream",
    "orchestration:read",
    "orchestration:run",
    "orchestration:execution_read",
  ],
  invoker: [
    "project:read",
    "project:overview_read",
    "env:read",
    "agent:read",
    "agent:version_read",
    "agent:invoke",
    "agent:invoke_stream",
    "task:read",
    // RP-06：`call:read` 带**强制数据范围**（只看自己发起的调用），
    // 所以权限点必须在；过滤由用例层强制，不接受客户端参数覆盖。
    // RP-07：与之相对，`call:trace_read` **不在**此列——链路里有别人的片段。
    "call:read",
    "topology:read",
    "orchestration:read",
  ],
  viewer: [
    "project:read",
    "project:overview_read",
    "env:read",
    "agent:read",
    "agent:version_read",
    "topology:read",
    "alert:read",
    "event:stream",
    "orchestration:read",
    "orchestration:execution_read",
  ],
};

/** 判断主体是否具备权限点。 */
export function hasPermission(
  ctx: Pick<RequestContext, "roles">,
  permission: PermissionPoint,
): boolean {
  return ctx.roles.some((role) => ROLE_PERMISSIONS[role].includes(permission));
}

/**
 * 判断主体是否具备**数据范围**。
 *
 * `invoker` 只能读自己发起的调用（`caller_id = ctx.subject`，C-45），
 * 权限点通过**不等于**数据范围通过。
 */
export function isWithinDataScope(
  ctx: Pick<RequestContext, "roles" | "subject">,
  record: { readonly caller_id?: string },
): boolean {
  if (ctx.roles.includes("project_owner") || ctx.roles.includes("project_admin")) return true;
  if (ctx.roles.includes("invoker")) {
    return record.caller_id !== undefined && record.caller_id === ctx.subject;
  }
  return true;
}
