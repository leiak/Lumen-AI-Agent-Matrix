/**
 * 告警表达式的**变量注入**与**目标分批**。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §3（R-09 的四个变量来源）、R-47（注入安全）、
 *     R-10（强制注入租户过滤）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 5（变量注入的安全规则）、决策 12 第 40 条（"没拿到数"与"条件不满足"的区分）。
 *
 * ## 三种结果，不是两种
 *
 * | 结果    | 含义                                   | 引擎的处置                          |
 * | ------- | -------------------------------------- | ----------------------------------- |
 * | `ok`    | 拿到 1..N 条可求值的表达式              | 逐条求值，任一条抛错 → 本轮失败     |
 * | `skip`  | **本轮无可评估对象**（目标集合为空）  | 本轮**不评估**这条规则（不是"不满足"）|
 * | `error` | 目标 ID **不合法**（数据问题）         | 本轮**评估失败**并记日志（R-45 隔离）|
 *
 * `skip` 与 `error` 必须分开：前者是"这条规则现在没有对象可看"，
 * 后者是"这条规则的目标数据坏了"。把后者当成前者，规则会**静默失效**。
 *
 * ## 为什么 alternation 超长要**分批**而不是截断
 *
 * 一个 alternation 里若有 500 个 agent，表达式会长到几十 KB，
 * Prometheus 侧解析成本与查询成本都会失控。但**截断更危险**：
 * 被截掉的那部分目标会**静默失去告警覆盖**——规则看起来还在跑，
 * 实际上有一批智能体永远不会被监控。所以超限时**分批查询**，
 * 每一批都完整覆盖自己的目标（ADR-0018 决策 5 的脚注）。
 *
 * ## 分批之后，"条件是否满足"怎么算
 *
 * 一条规则在任一时刻**最多一条 `firing` 实例**（R-36），
 * 所以分批**不产生多条实例**。规则级的判定是
 * **"存在一个超标目标"**（任一批次满足即满足），
 * 实例上记录的 `metric_value` 取**满足批次里的最大值**（最严重的那个）。
 */

import { isPlatformId } from "./alert-ids";

/** 一条规则在某一轮上解析出的**目标绑定**。 */
export interface AlertTargetBinding {
  /** 租户 ID（`tn_` 前缀）。 */
  readonly tenant_id: string;
  /** 项目 ID（`prj_` 前缀）。 */
  readonly project_id: string;
  /**
   * 目标智能体集合。
   *
   * - `target_type='agent'` 且带 `target_id` → 该智能体；
   * - `target_type='agent'` 且不带 `target_id` → 项目内全部智能体；
   * - `target_type='deployment'` → 该部署所属的智能体；
   * - `target_type='project'` → 项目内全部智能体。
   */
  readonly agent_ids: readonly string[];
  /** 部署 ID（`dep_` 前缀）；仅 `target_type='deployment'` 时有值。 */
  readonly deployment_id: string | undefined;
}

/** 注入的结果。 */
export type AlertInjectionOutcome =
  | { readonly kind: "ok"; readonly expressions: readonly string[] }
  | { readonly kind: "skip"; readonly reason: string }
  | { readonly kind: "error"; readonly reason: string };

/** 默认的 alternation 条目上限（配置项 `ALERT_ALTERNATION_MAX_ENTRIES`）。 */
export const ALERT_ALTERNATION_MAX_ENTRIES_DEFAULT = 50;

/**
 * 把 agent ID 列表切成若干**批次**，每批不超过 `maxEntries` 条。
 *
 * 分批**不丢任何 ID**——这是与"截断"的根本区别。
 */
export function batchAgentIds(
  agentIds: readonly string[],
  maxEntries: number,
): readonly (readonly string[])[] {
  if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
    throw new Error(`alternation 条目上限必须是正整数，收到：${String(maxEntries)}`);
  }
  const batches: string[][] = [];
  for (let index = 0; index < agentIds.length; index += maxEntries) {
    batches.push(agentIds.slice(index, index + maxEntries));
  }
  return batches;
}

/**
 * 校验目标绑定并生成**可求值的表达式列表**。
 *
 * @param template 能力模板（含 `$tenant_id` 等占位符与 `[WINDOW]` 占位符）。
 * @param binding 本轮解析出的目标绑定。
 * @param maxAlternationEntries 单个 alternation 的条目上限。
 */
export function buildAlertExpressions(
  template: string,
  binding: AlertTargetBinding,
  maxAlternationEntries: number = ALERT_ALTERNATION_MAX_ENTRIES_DEFAULT,
): AlertInjectionOutcome {
  // ---- 1. 平台 ID 的前缀与字符集（R-47）------------------------------
  if (!isPlatformId("tenant", binding.tenant_id)) {
    return { kind: "error", reason: "tenant_id 不是合法的平台 ID" };
  }
  if (!isPlatformId("project", binding.project_id)) {
    return { kind: "error", reason: "project_id 不是合法的平台 ID" };
  }
  if (binding.deployment_id !== undefined && !isPlatformId("deployment", binding.deployment_id)) {
    return { kind: "error", reason: "deployment_id 不是合法的平台 ID" };
  }
  for (const agentId of binding.agent_ids) {
    if (!isPlatformId("agent", agentId)) {
      return { kind: "error", reason: "agent_id 不是合法的平台 ID" };
    }
  }

  // ---- 2. 空目标集合 → **跳过**，不是"条件不满足" ---------------------
  if (binding.agent_ids.length === 0) {
    return { kind: "skip", reason: "本轮没有可评估的目标" };
  }

  // ---- 3. 模板里引用了却没有值的变量 → 错误 ----------------------------
  if (template.includes("$deployment_id") && binding.deployment_id === undefined) {
    return { kind: "error", reason: "表达式需要 $deployment_id，但本轮没有部署目标" };
  }

  // ---- 4. 分批 + 逐批注入 ---------------------------------------------
  const batches = batchAgentIds(binding.agent_ids, maxAlternationEntries);
  const expressions: string[] = [];
  for (const batch of batches) {
    const alternation = batch.join("|");
    const expr = template
      .replace(/\$tenant_id/g, binding.tenant_id)
      .replace(/\$project_id/g, binding.project_id)
      .replace(/\$agent_id/g, alternation)
      .replace(/\$deployment_id/g, binding.deployment_id ?? "");
    if (expr.includes("$")) {
      return { kind: "error", reason: "表达式存在未注入的变量占位符" };
    }
    expressions.push(expr);
  }

  return { kind: "ok", expressions };
}
