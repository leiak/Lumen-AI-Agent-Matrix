/**
 * 越权与跨租户判定的**审计写入**（OI-08 / C-146 裁决落地）。
 *
 * 契约依据：
 *   - `docs/platform/audit-events.md` §5（`authorization.denied` /
 *     `tenant_boundary.violation` 两个动作）、§6（各自的 `detail` 键集合）；
 *   - `docs/security/roles-permissions.md` §5.2 **RP-12**（权限判定失败必须写审计）；
 *   - `docs/security/auth-security.md` §2 **AS-06**（租户边界判定必须写
 *     `tenant_boundary.violation`）；
 *   - `docs/platform/audit-events.md` §1 **A-02**（越权访问 / 跨租户命中必须写审计）。
 *
 * ## 为什么单独一个模块
 *
 * 三个写入点分散在**三个**地方（认证 Guard、权限 Guard、租户作用域 Guard），
 * 但它们必须说**同一套话**：
 *
 *   - 动作名只能来自 §5 闭集（A-12）——不许各写各的字符串；
 *   - `detail` 的键集合必须**逐字一致**（§6）——检索方按 `action` + 键名取；
 *   - 权限点 → 目标资源的映射只能有**一处**——两处映射必然漂移。
 *
 * 所以映射表与写入函数都收在这里，其余三个 Guard 只负责"把事实传进来"。
 *
 * ## 取不到的值写 `null`，不省略键
 *
 * 键集合因此是**闭的**：检索方不必同时处理"键不存在"与"值为空"两种情况。
 * 例：端点路径里没有目标资源的 id（列表类端点）→ `target_resource_id` 为 `null`。
 *
 * ## 审计写失败**不回吞**
 *
 * 拒绝路径上"写审计"本身就是这次请求**唯一的产出**。吞掉它等于
 * "拒绝照做，但没人知道有人试过"——那正是 OI-08 记的那半个缺口。
 * 因此写失败就**抛出去**：请求失败（不放行），监控能看见。
 * 这与 A-03「审计写失败 → 业务写回滚」是同一个思路。
 */

import type { PermissionPoint } from "@agentvisor/tenancy";

import type { AuditActorContext, AuditSink } from "./audit-sink";

/** 越权判定失败的动作名（§5 闭集，A-12）。 */
export const AUTHORIZATION_DENIED_ACTION = "authorization.denied";

/** 跨租户命中的动作名（§5 闭集，A-12）。 */
export const TENANT_BOUNDARY_VIOLATION_ACTION = "tenant_boundary.violation";

/** 被拒操作指向的资源（`detail.target_resource_type` / `target_resource_id`）。 */
export interface AuditTarget {
  /** §4 的 `resource_type` 闭集取值。 */
  readonly target_resource_type: string;
  /** 路径里承载该资源标识的 id；端点不带时为 `null`。 */
  readonly target_resource_id: string | null;
}

/** 权限点 → (目标资源类型, 承载该资源 id 的路径参数)。 */
interface TargetSpec {
  readonly resource_type: string;
  /**
   * 路径参数名。`undefined` 表示**该端点不携带资源实例 id**
   * （例如列表类端点只带父级 id）——此时 `target_resource_id` 写 `null`。
   */
  readonly id_param: string | undefined;
}

/**
 * 权限点 → 目标资源的**唯一**映射表。
 *
 * 键是 `PermissionPoint` 的**闭集**（`@agentvisor/tenancy`）——写错一个键名
 * TypeScript 立刻报错；少写一个键（新增权限点却忘了登记）同样报错。
 * 这比"运行时按前缀猜"可靠：猜错不会报错，只会让审计检索查不到。
 *
 * 两条口径：
 *
 *   ① **资源类型**取 §4 的 `resource_type` 闭集。§4 里没有的域
 *      （审计 / 拓扑 / 事件流）一律折成 `project`——它们本来就是项目级视图。
 *   ② **id 取路径里那个参数**。配置端点挂在智能体路径下
 *      （`/v1/agents/{agent_id}/config`），所以 `config.*` 的
 *      `target_resource_id` 记的是**智能体 id**；`config.update` 审计里的
 *      `resource_id` 另有口径（部署 id），两者不冲突——这里记的是
 *      **请求路径指向的那个 id**。
 */
const PERMISSION_TARGETS: Readonly<Record<PermissionPoint, TargetSpec>> = {
  "project:create": { resource_type: "project", id_param: "project_id" },
  "project:read": { resource_type: "project", id_param: "project_id" },
  "project:update": { resource_type: "project", id_param: "project_id" },
  "project:delete": { resource_type: "project", id_param: "project_id" },
  "project:overview_read": { resource_type: "project", id_param: "project_id" },
  "env:read": { resource_type: "environment", id_param: "env_id" },
  "env:create": { resource_type: "environment", id_param: "env_id" },
  "env:update": { resource_type: "environment", id_param: "env_id" },
  "env:delete": { resource_type: "environment", id_param: "env_id" },
  "member:read": { resource_type: "member", id_param: "user_id" },
  "member:write": { resource_type: "member", id_param: "user_id" },
  "member:delete": { resource_type: "member", id_param: "user_id" },
  "agent:register": { resource_type: "agent", id_param: undefined },
  "agent:validate": { resource_type: "agent", id_param: "agent_id" },
  "agent:read": { resource_type: "agent", id_param: "agent_id" },
  "agent:update": { resource_type: "agent", id_param: "agent_id" },
  "agent:delete": { resource_type: "agent", id_param: "agent_id" },
  "agent:version_read": { resource_type: "agent_version", id_param: "version_id" },
  "agent:version_create": { resource_type: "agent_version", id_param: undefined },
  "agent:version_deprecate": { resource_type: "agent_version", id_param: "version_id" },
  // 启停作用在**部署**的期望态上（端点路径带 `deployment_id`）。
  "agent:enable": { resource_type: "deployment", id_param: "deployment_id" },
  "agent:disable": { resource_type: "deployment", id_param: "deployment_id" },
  "agent:offline": { resource_type: "agent", id_param: "agent_id" },
  "agent:online": { resource_type: "agent", id_param: "agent_id" },
  "deployment:update": { resource_type: "deployment", id_param: "deployment_id" },
  "credential:read": { resource_type: "credential", id_param: undefined },
  "credential:create": { resource_type: "credential", id_param: undefined },
  "credential:rotate": { resource_type: "credential", id_param: "cred_id" },
  "credential:revoke": { resource_type: "credential", id_param: "cred_id" },
  "bootstrap_credential:read": { resource_type: "credential", id_param: undefined },
  "bootstrap_credential:create": { resource_type: "credential", id_param: undefined },
  "bootstrap_credential:revoke": { resource_type: "credential", id_param: "cred_id" },
  "agent:invoke": { resource_type: "agent", id_param: "agent_id" },
  "agent:invoke_stream": { resource_type: "agent", id_param: "agent_id" },
  "agent:debug": { resource_type: "agent", id_param: "agent_id" },
  "task:read": { resource_type: "task", id_param: "task_id" },
  "task:cancel": { resource_type: "task", id_param: "task_id" },
  "agent:metric_read": { resource_type: "agent", id_param: "agent_id" },
  "agent:log_read": { resource_type: "agent", id_param: "agent_id" },
  "call:read": { resource_type: "call", id_param: undefined },
  "call:trace_read": { resource_type: "call", id_param: "trace_id" },
  // 拓扑 / 审计 / 事件流都是**项目级**视图，§4 里没有对应的资源类型 → 折成 `project`。
  "topology:read": { resource_type: "project", id_param: "project_id" },
  "alert_rule:read": { resource_type: "alert_rule", id_param: undefined },
  "alert_rule:write": { resource_type: "alert_rule", id_param: "rule_id" },
  "alert_rule:delete": { resource_type: "alert_rule", id_param: "rule_id" },
  "alert:read": { resource_type: "alert", id_param: undefined },
  "alert:ack": { resource_type: "alert", id_param: "alert_id" },
  "audit:read": { resource_type: "project", id_param: "project_id" },
  "config:read": { resource_type: "config", id_param: "agent_id" },
  "config:write": { resource_type: "config", id_param: "agent_id" },
  "event:stream": { resource_type: "project", id_param: "project_id" },
  "orchestration:read": { resource_type: "orchestration", id_param: "orc_id" },
  "orchestration:write": { resource_type: "orchestration", id_param: "orc_id" },
  "orchestration:validate": { resource_type: "orchestration", id_param: "orc_id" },
  "orchestration:run": { resource_type: "orchestration", id_param: "orc_id" },
  "orchestration:execution_read": { resource_type: "orchestration", id_param: "orc_id" },
};

/** 路径参数集合（Nest 的 `req.params` 形状）。 */
export type AuditPathParams = Readonly<Record<string, string | undefined>>;

/**
 * 解析权限点指向的目标资源。
 *
 * @param permission 端点声明的权限点；`undefined` 表示端点没声明（不属于 RBAC 端点）。
 * @param params 请求路径参数。
 */
export function resolvePermissionTarget(
  permission: PermissionPoint | undefined,
  params: AuditPathParams | undefined,
): AuditTarget {
  if (permission === undefined) {
    // 端点没声明权限点 → 没有"权限点指向的资源"，退回到**项目**：
    // 拒绝发生在项目边界上（40001 / 40003），项目就是目标。
    return { target_resource_type: "project", target_resource_id: projectIdOf(params) };
  }
  const spec = PERMISSION_TARGETS[permission];
  const id = spec.id_param === undefined ? undefined : params?.[spec.id_param];
  return {
    target_resource_type: spec.resource_type,
    target_resource_id: id === undefined || id.length === 0 ? null : id,
  };
}

/** 取路径里的项目 id（没有则 `null`）。 */
export function projectIdOf(params: AuditPathParams | undefined): string | null {
  const id = params?.["project_id"];
  return id === undefined || id.length === 0 ? null : id;
}

/** `authorization.denied` 的入参（RP-12）。 */
export interface AuthorizationDeniedInput {
  /** 端点声明的权限点；端点没声明时为 `null`。 */
  readonly required_permission: string | null;
  /** 判定时的角色集合（逗号分隔）；没有角色时为空串。 */
  readonly role: string;
  /** 被拒操作指向的资源。 */
  readonly target: AuditTarget;
  /** 判定失败的错误码（`40001` / `40004`）。 */
  readonly error_code: number;
}

/**
 * 写一条 `authorization.denied`。
 *
 * `detail` 的键集合**恰好**是 §6 规定的那五个（不多不少）：
 * `required_permission` / `role` / `target_resource_type` /
 * `target_resource_id` / `error_code`。
 */
export async function recordAuthorizationDenied(
  sink: AuditSink,
  ctx: AuditActorContext,
  input: AuthorizationDeniedInput,
): Promise<void> {
  await sink.record(ctx, {
    action: AUTHORIZATION_DENIED_ACTION,
    resource_type: "system",
    resource_id: undefined,
    detail: {
      required_permission: input.required_permission,
      role: input.role,
      target_resource_type: input.target.target_resource_type,
      target_resource_id: input.target.target_resource_id,
      error_code: input.error_code,
    },
  });
}

/** `tenant_boundary.violation` 的入参（AS-06）。 */
export interface TenantBoundaryViolationInput {
  /** 请求上下文里的租户（`ctx.tenant_id`）。 */
  readonly expected_tenant_id: string;
  /**
   * 资源**实际**所属的租户。
   *
   * 平台**不**为了审计而放宽可见性：归属查询带 `tenant_id` 条件，
   * 别的租户的项目在这一租户下**不可见** → 查不到 → 这里写 `null`。
   * 这是刻意的（ES-57：跨租户命中与"资源不存在"是同一个结果），
   * 审计行记的是"**这条请求撞了租户边界**"，而不是"另一个租户叫什么"。
   */
  readonly actual_tenant_id: string | null;
  /** 撞到边界的资源类型。 */
  readonly resource_type: string;
  /** 撞到边界的资源 id。 */
  readonly resource_id: string;
}

/**
 * 写一条 `tenant_boundary.violation`。
 *
 * `detail` 的键集合**恰好**是 §6 规定的那四个：
 * `expected_tenant_id` / `actual_tenant_id` / `resource_type` / `resource_id`。
 */
export async function recordTenantBoundaryViolation(
  sink: AuditSink,
  ctx: AuditActorContext,
  input: TenantBoundaryViolationInput,
): Promise<void> {
  await sink.record(ctx, {
    action: TENANT_BOUNDARY_VIOLATION_ACTION,
    resource_type: "system",
    resource_id: undefined,
    detail: {
      expected_tenant_id: input.expected_tenant_id,
      actual_tenant_id: input.actual_tenant_id,
      resource_type: input.resource_type,
      resource_id: input.resource_id,
    },
  });
}
