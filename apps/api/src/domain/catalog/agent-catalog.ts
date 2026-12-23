/**
 * 智能体目录对象（`agents` 表）的领域规则——**纯函数**。
 *
 * **契约依据**：`docs/contracts/openapi.yaml` 的 `AgentUpdate` schema、
 * `docs/contracts/version-compat.md`（版本与目录对象的关系）、
 * `docs/domain/state-machines.md`（目录对象生命周期）、
 * `docs/domain/lifecycle-and-drift.md`（归档与留存）。
 *
 * ## 为什么单独一个"目录对象"状态机
 *
 * `agents` 是**租户级目录对象**（C-06），`agent_deployments` 是**项目级绑定**。
 * 两者的状态各走各的：
 *
 * | 对象           | 状态字段        | 取值                                                |
 * | -------------- | --------------- | --------------------------------------------------- |
 * | 目录对象       | `agents.status` | `active` / `archived` / `deleted`                   |
 * | 部署绑定       | `deployments.status` | `draft` / `registering` / `enabled` / `disabled` / `deprecated` / `deleted` |
 *
 * 目录对象的 `archived` 是**归档**（不再出现在活跃目录里，可回滚），
 * 与部署的 `disabled`（停止接流量）是两回事——把两者混用会让"归档了但还在接流量"
 * 或者"禁用了却从目录里消失"这类错误无从表达。
 *
 * ## 软删除是终态
 *
 * `deleted` 只能由删除端点进入，且**不可回退**（不能靠 `updateAgent` 复活）。
 * 这条约束写成纯函数而不是散落在 SQL 的 `WHERE` 里，才可以被逐条穷举。
 *
 * 本文件属于 `domain` 层：**不含** SQL、不含 NestJS 装饰器、不含数据库驱动
 * （工程规范 ES-10）。
 */

/** 目录对象的生命周期状态。 */
export type AgentCatalogStatus = "active" | "archived" | "deleted";

/** 智能体类型（`agents.type` 的 CHECK 闭集）。 */
export type AgentType =
  "llm_agent" | "workflow_agent" | "api_agent" | "rpa_agent" | "human_agent" | "tool_agent";

/** 派生态 `runtime_status` 的取值闭集（C-91）。 */
export type RuntimeStatus = "online" | "degraded" | "offline" | "disabled" | "unknown";

/** `agents.type` 的全部取值。 */
export const AGENT_TYPES: readonly AgentType[] = [
  "llm_agent",
  "workflow_agent",
  "api_agent",
  "rpa_agent",
  "human_agent",
  "tool_agent",
];

/** `runtime_status` 的全部取值。 */
export const RUNTIME_STATUSES: readonly RuntimeStatus[] = [
  "online",
  "degraded",
  "offline",
  "disabled",
  "unknown",
];

/** 目录对象的全部状态。 */
export const AGENT_CATALOG_STATUSES: readonly AgentCatalogStatus[] = [
  "active",
  "archived",
  "deleted",
];

/** `updateAgent` 允许写入的状态（`deleted` 是终态，只能由删除端点进入）。 */
export const UPDATABLE_CATALOG_STATUSES: readonly ("active" | "archived")[] = [
  "active",
  "archived",
];

/**
 * 字段长度上限（`AgentUpdate` schema 的约束）。
 *
 * 这些数字是**契约常量**：控制台的输入框提示、SDK 的客户端校验、
 * 服务端的入参校验都必须用同一组值，否则就会出现"前端放行、后端拒绝"。
 */
export const AGENT_UPDATE_LIMITS = {
  /** `display_name` 的最大字符数。 */
  display_name: 128,
  /** `description` 的最大字符数。 */
  description: 1024,
  /** `owner_team` 的最大字符数。 */
  owner_team: 64,
  /** 单个标签的最大字符数。 */
  tag: 32,
  /** 标签条数的上限。 */
  tags: 20,
} as const;

/** 可被 `updateAgent` 改写的字段名（审计 `detail.changed_fields` 的取值闭集）。 */
export const AGENT_UPDATE_FIELDS: readonly (keyof AgentUpdatePatch)[] = [
  "display_name",
  "description",
  "tags",
  "owner_team",
  "status",
];

/** 目录对象当前值的快照（判定"这次改动到底改了什么"的输入）。 */
export interface AgentCatalogValues {
  readonly display_name: string | undefined;
  readonly description: string | undefined;
  readonly tags: readonly string[];
  readonly owner_team: string | undefined;
  readonly status: AgentCatalogStatus;
}

/** `updateAgent` 的补丁（**已通过**校验的形态）。 */
export interface AgentUpdatePatch {
  readonly display_name?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly owner_team?: string;
  readonly status?: "active" | "archived";
}

/** 校验结果：失败时给出**具体字段名**（`details.field` 的来源）。 */
export type AgentUpdateValidation =
  | { readonly ok: true; readonly patch: AgentUpdatePatch }
  | { readonly ok: false; readonly field: string; readonly reason: string };

/** 更新判定结果。 */
export type AgentUpdateDecision =
  | {
      readonly kind: "apply";
      /** 本次**实际**改动的字段名（审计 `detail.changed_fields`）。 */
      readonly changed_fields: readonly string[];
      readonly next: AgentCatalogValues;
    }
  | { readonly kind: "noop"; readonly changed_fields: readonly string[] }
  | { readonly kind: "invalid"; readonly reason: string };

/** 删除判定结果。 */
export type AgentDeleteDecision = { readonly kind: "delete" } | { readonly kind: "noop" };

/** 读取对象上的一级字段。 */
function prop(source: unknown, key: string): unknown {
  if (source === null || typeof source !== "object" || Array.isArray(source)) {
    return undefined;
  }
  return (source as Record<string, unknown>)[key];
}

/** 判断某个 key 是否是本补丁允许的字段。 */
function isUpdateField(key: string): key is keyof AgentUpdatePatch {
  return (AGENT_UPDATE_FIELDS as readonly string[]).includes(key);
}

/**
 * 校验 `updateAgent` 的请求体。
 *
 * `AgentUpdate` 的 schema 写死了 `additionalProperties: false`——服务端**必须**
 * 真的拒绝未知字段。否则契约说的是一回事、代码做的是另一回事，
 * 调用方传错了字段却拿到 200，错误会一路沉到运行期。
 */
export function validateAgentUpdate(body: unknown): AgentUpdateValidation {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, field: "body", reason: "请求体必须是 JSON 对象" };
  }
  const record = body as Record<string, unknown>;

  const unknownKey = Object.keys(record).find((key) => !isUpdateField(key));
  if (unknownKey !== undefined) {
    return {
      ok: false,
      field: unknownKey,
      reason: `未知字段：${unknownKey}（AgentUpdate 只允许 display_name / description / tags / owner_team / status）`,
    };
  }

  const displayName = record["display_name"];
  if (displayName !== undefined) {
    if (typeof displayName !== "string") {
      return { ok: false, field: "display_name", reason: "display_name 必须是字符串" };
    }
    if (displayName.length > AGENT_UPDATE_LIMITS.display_name) {
      return {
        ok: false,
        field: "display_name",
        reason: `display_name 不得超过 ${AGENT_UPDATE_LIMITS.display_name} 个字符`,
      };
    }
  }

  const description = record["description"];
  if (description !== undefined) {
    if (typeof description !== "string") {
      return { ok: false, field: "description", reason: "description 必须是字符串" };
    }
    if (description.length > AGENT_UPDATE_LIMITS.description) {
      return {
        ok: false,
        field: "description",
        reason: `description 不得超过 ${AGENT_UPDATE_LIMITS.description} 个字符`,
      };
    }
  }

  const ownerTeam = record["owner_team"];
  if (ownerTeam !== undefined) {
    if (typeof ownerTeam !== "string") {
      return { ok: false, field: "owner_team", reason: "owner_team 必须是字符串" };
    }
    if (ownerTeam.length > AGENT_UPDATE_LIMITS.owner_team) {
      return {
        ok: false,
        field: "owner_team",
        reason: `owner_team 不得超过 ${AGENT_UPDATE_LIMITS.owner_team} 个字符`,
      };
    }
  }

  const tags = record["tags"];
  if (tags !== undefined) {
    if (!Array.isArray(tags)) {
      return { ok: false, field: "tags", reason: "tags 必须是字符串数组" };
    }
    if (tags.length > AGENT_UPDATE_LIMITS.tags) {
      return {
        ok: false,
        field: "tags",
        reason: `tags 不得超过 ${AGENT_UPDATE_LIMITS.tags} 条`,
      };
    }
    for (const tag of tags) {
      if (typeof tag !== "string") {
        return { ok: false, field: "tags", reason: "tags 的每一项都必须是字符串" };
      }
      if (tag.length > AGENT_UPDATE_LIMITS.tag) {
        return {
          ok: false,
          field: "tags",
          reason: `单个标签不得超过 ${AGENT_UPDATE_LIMITS.tag} 个字符`,
        };
      }
    }
  }

  const status = record["status"];
  if (status !== undefined) {
    if (status !== "active" && status !== "archived") {
      return {
        ok: false,
        field: "status",
        reason: "status 只能是 active 或 archived（deleted 是终态，只能由删除端点进入）",
      };
    }
  }

  // 补丁**只收录真正出现的字段**——没传的字段不进补丁，
  // 否则"把 description 清空"（显式传 `null`）与"没碰 description"就分不清了。
  const patch: AgentUpdatePatch = {
    ...(displayName === undefined ? {} : { display_name: displayName }),
    ...(description === undefined ? {} : { description: description }),
    ...(tags === undefined ? {} : { tags: tags as readonly string[] }),
    ...(ownerTeam === undefined ? {} : { owner_team: ownerTeam }),
    ...(status === undefined ? {} : { status: status }),
  };
  return { ok: true, patch };
}

/** 两个标签数组是否相等（**顺序敏感**——标签是有序展示的）。 */
function sameTags(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((tag, index) => tag === right[index]);
}

/**
 * 判定一次更新要不要落库。
 *
 * 三种结果：
 * - `apply`：有**实际**改动 → 落库 + 写审计；
 * - `noop`：补丁与当前值**完全一致** → **不**落库、**不**写审计（I-19 的同类约束：
 *   "结论变了才写库"——没有变化就没有事件）；
 * - `invalid`：对象已是终态（`deleted`）→ 拒绝。
 */
export function decideAgentUpdate(
  current: AgentCatalogValues,
  patch: AgentUpdatePatch,
): AgentUpdateDecision {
  if (current.status === "deleted") {
    return { kind: "invalid", reason: "智能体已被删除，不可修改" };
  }

  const changed: string[] = [];
  // `next` 是**改动后**的取值快照：不可变地逐字段替换，不就地改 `current`
  // （`current` 是调用方的对象，就地改会污染审计里的 `before` 快照）。
  let next: AgentCatalogValues = { ...current };

  if (patch.display_name !== undefined && patch.display_name !== current.display_name) {
    changed.push("display_name");
    next = { ...next, display_name: patch.display_name };
  }
  if (patch.description !== undefined && patch.description !== current.description) {
    changed.push("description");
    next = { ...next, description: patch.description };
  }
  if (patch.tags !== undefined && !sameTags(patch.tags, current.tags)) {
    changed.push("tags");
    next = { ...next, tags: patch.tags };
  }
  if (patch.owner_team !== undefined && patch.owner_team !== current.owner_team) {
    changed.push("owner_team");
    next = { ...next, owner_team: patch.owner_team };
  }
  if (patch.status !== undefined && patch.status !== current.status) {
    changed.push("status");
    next = { ...next, status: patch.status };
  }

  if (changed.length === 0) {
    return { kind: "noop", changed_fields: [] };
  }
  return { kind: "apply", changed_fields: changed, next };
}

/**
 * 判定一次删除要不要落库。
 *
 * 幂等：对已是 `deleted` 的对象再删一次 → `noop`（**不**重复落库、**不**重复写审计）。
 */
export function decideAgentDelete(current: AgentCatalogValues): AgentDeleteDecision {
  if (current.status === "deleted") {
    return { kind: "noop" };
  }
  return { kind: "delete" };
}

/** 读一个目录条目的 `status` 字段（供仓储层把数据库行适配成领域形状）。 */
export function readCatalogStatus(value: unknown): AgentCatalogStatus | undefined {
  const status = prop(value, "status");
  if (status === "active" || status === "archived" || status === "deleted") {
    return status;
  }
  return undefined;
}
