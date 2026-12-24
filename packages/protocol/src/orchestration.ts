/**
 * 编排 DSL 的**版本派生**与 workflow type 命名。
 *
 * 契约依据：
 *   - `docs/contracts/orchestration.schema.json` 的 `properties.schema_version.enum`
 *     （DSL 规范版本的**唯一真源**，ADR-0017 决策 1 第 1 条）；
 *   - `docs/contracts/orchestration.md` §6（`schema_version` → workflow type 的映射表）；
 *   - [ADR-0017](../../../docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md)
 *     决策 2 第 5 ~ 7 条（命名规则固定为 `agentvisor_orchestration__v<major>_<minor>`）。
 *
 * ## 为什么这段逻辑住在 `protocol`
 *
 * ① 它是**契约**：workflow type 的命名规则写在 `orchestration.md` §6 里，
 *    属于"同一事实只在一个地方定义"的那一类（裁决原则 1）；
 * ② 它被**两个进程**需要：`apps/api` 提交 workflow 时要用它算 workflow type，
 *    `apps/orchestrator-service` 注册 worker 时要用它把 type 映射回实现；
 * ③ 它**不依赖任何东西**——放进 `protocol` 不会引入新的依赖边，
 *    而放进 `apps/` 里的任一个都会让另一个进程拿不到（ES-04 禁止 apps 互相 import）。
 *
 * ## 为什么 workflow type **不写进 DSL**
 *
 * ADR-0004 决策 5：「DSL 中不出现任何 Temporal 概念」。
 * `schema_version` 是**编排 DSL 自己的**规范版本，不是 Temporal 的版本；
 * 把两者绑定是**平台内部的翻译层**做的事，用户既不需要知道、也不能指定
 * （ADR-0017 决策 2 第 6 条）。
 */

import { ORCHESTRATION_DSL_SCHEMA } from "./generated/orchestration-schema";

/** workflow type 的固定前缀（ADR-0017 决策 2 第 5 条）。 */
export const ORCHESTRATION_WORKFLOW_TYPE_PREFIX = "agentvisor_orchestration";

/**
 * 人工审批的**信号名**（平台内部契约）。
 *
 * `human_approval` 节点等的就是这个信号（编排契约 §2.4）。
 *
 * ## 为什么住在 `protocol`
 *
 * 发信号的是**提交侧**（谁替人点"同意"），收信号的是**执行侧**
 * （`apps/orchestrator-service` 的 workflow）。ES-04 禁止 apps 互相 import，
 * 所以这个字符串必须有一个**两边都拿得到**的住处。
 *
 * 它是**平台内部**标识：不出现在 DSL 里，也不暴露给编排的调用方。
 */
export const ORCHESTRATION_APPROVAL_SIGNAL = "agentvisor_orchestration_approval";

/**
 * 人工审批信号的**载荷**。
 *
 * `node_id` 是必需的——编排里可能有**多个**审批节点，
 * 信号必须指明它批的是哪一个。
 */
export interface OrchestrationApprovalSignal {
  /** 被审批的节点 id。 */
  readonly node_id: string;
  /** 审批结论（`false` = 拒绝）。 */
  readonly approved: boolean;
  /** 审批意见（可选）。 */
  readonly comment?: string;
  /** 审批人（可选）。 */
  readonly assignee?: string;
}

/**
 * workflow type 的字面量类型。
 *
 * 模板字面量让"拼错版本号"在**编译期**就露出来——
 * 例如 `agentvisor_orchestration__v1_x` 无法赋值给这个类型。
 */
export type OrchestrationWorkflowType = `agentvisor_orchestration__v${number}_${number}`;

/** DSL 规范版本的拆分结果。 */
export interface OrchestrationSchemaVersion {
  readonly major: number;
  readonly minor: number;
}

/** 读出真源里登记的 `schema_version` 枚举。 */
function readSchemaVersionEnum(): readonly string[] {
  const properties = ORCHESTRATION_DSL_SCHEMA["properties"];
  if (properties === undefined || typeof properties !== "object") {
    return [];
  }
  const versionSchema = (properties as Record<string, unknown>)["schema_version"];
  if (versionSchema === undefined || typeof versionSchema !== "object") {
    return [];
  }
  const values = (versionSchema as Record<string, unknown>)["enum"];
  if (!Array.isArray(values)) {
    return [];
  }
  return values.filter((value): value is string => typeof value === "string");
}

/**
 * 当前平台支持的 DSL 规范版本集合。
 *
 * 真源是 `orchestration.schema.json` 的枚举——**平台必须同时支持枚举内的全部取值**
 * （ADR-0017 决策 1 第 4 条），旧版本提交方无需立即迁移。
 */
export function supportedOrchestrationSchemaVersions(): readonly string[] {
  return readSchemaVersionEnum();
}

/** 该 `schema_version` 是否在支持集合内。 */
export function isSupportedOrchestrationSchemaVersion(schemaVersion: string): boolean {
  return supportedOrchestrationSchemaVersions().includes(schemaVersion);
}

/**
 * 拆分 `schema_version`（形如 `1.0`）。
 *
 * 格式非法时返回 `null`——**不抛错**：调用方（校验管线）需要把它当成
 * "一条错误"而不是"一次崩溃"。
 */
export function parseOrchestrationSchemaVersion(
  schemaVersion: string,
): OrchestrationSchemaVersion | null {
  const match = /^(\d+)\.(\d+)$/.exec(schemaVersion);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  return { major: Number(match[1]), minor: Number(match[2]) };
}

/**
 * 由 `schema_version` 派生 workflow type。
 *
 * `schema_version = "1.0"` → `agentvisor_orchestration__v1_0`。
 *
 * 格式非法时**抛错**：调用点是提交 workflow 的路径，
 * 那条路径上"版本不可解析"本来就该中止（ADR-0017 决策 1 第 3 条要求
 * 返回 `10001`，由上层把异常翻译成协议错误）。
 */
export function deriveOrchestrationWorkflowType(schemaVersion: string): OrchestrationWorkflowType {
  const parsed = parseOrchestrationSchemaVersion(schemaVersion);
  if (parsed === null) {
    throw new Error(`无法由 schema_version「${schemaVersion}」派生 workflow type。`);
  }
  return `${ORCHESTRATION_WORKFLOW_TYPE_PREFIX}__v${parsed.major}_${parsed.minor}`;
}

/**
 * 派生 workflow type，失败时返回 `null`（不抛错）。
 *
 * 与 {@link deriveOrchestrationWorkflowType} 的区别只有一个：**不抛**。
 * 注册表这类"需要遍历全部取值"的场合用它。
 */
export function tryDeriveOrchestrationWorkflowType(
  schemaVersion: string,
): OrchestrationWorkflowType | null {
  const parsed = parseOrchestrationSchemaVersion(schemaVersion);
  if (parsed === null) {
    return null;
  }
  return `${ORCHESTRATION_WORKFLOW_TYPE_PREFIX}__v${parsed.major}_${parsed.minor}`;
}
