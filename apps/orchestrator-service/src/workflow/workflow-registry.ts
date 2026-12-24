/**
 * 编排工作流的**注册表**与它的**守卫**。
 *
 * 契约依据：[ADR-0017](../../../docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md)
 * 决策 1（`schema_version` 是唯一真源，平台**必须**支持枚举内的全部取值）、
 * 决策 2（workflow type 命名规则固定）。
 *
 * ## 守卫在防什么
 *
 * ADR-0017 决策 1 第 4 条：平台**必须**同时支持
 * `orchestration.schema.json` 里枚举的**全部** `schema_version`。
 * 这条要求如果只靠"人记得加"，迟早会漏——枚举里加了 `1.1`，
 * 没人写实现，提交方拿到的是一个**说不清**的错误。
 *
 * 所以守卫做**三件事**，任何一件不成立都在 worker 启动时炸：
 *
 *   1. **不多不少**：受支持的每个 `schema_version` 都有且**只有一个**实现；
 *   2. **名字对得上**：每个注册的 `workflow_type` 必须**等于**
 *      `deriveOrchestrationWorkflowType(schema_version)`；
 *   3. **导出名对得上**：入口模块（`workflows.ts`）的**导出名集合**
 *      必须**恰好**等于注册的 `workflow_type` 集合——
 *      因为 Temporal 就是按 `mod[workflowType]` 找实现的（见 `workflows.ts`）。
 *
 * ## 为什么第 3 条要查**导出名**而不是只看注册表
 *
 * 注册表说"我支持 `1.0`"是一回事；入口模块**真的导出**了
 * `agentvisor_orchestration__v1_0` 是另一回事。两者不一致时，
 * Temporal 会在**运行时**（有人提交编排时）才炸——
 * 那时候故障现场已经不在现场了。
 */

import {
  deriveOrchestrationWorkflowType,
  supportedOrchestrationSchemaVersions,
} from "@agentvisor/protocol";

import { orchestrationV1Workflow } from "./orchestration-v1.workflow";
import type { OrchestrationWorkflowFn } from "./workflow-types";
import * as workflowEntry from "./workflows";

/** 一条注册：某个 DSL 规范版本 ↔ 某个 workflow type ↔ 某个实现。 */
export interface OrchestrationWorkflowRegistration {
  /** DSL 规范版本（`orchestration.schema.json` 的枚举取值）。 */
  readonly schema_version: string;
  /** Temporal 的 workflow type（**由** `schema_version` 派生，不手写）。 */
  readonly workflow_type: string;
  /** 实现。 */
  readonly implementation: OrchestrationWorkflowFn;
}

/**
 * 编排工作流的注册表。
 *
 * 新增一个 DSL 规范版本时，要改**两处**：
 * `orchestration.schema.json` 的枚举（真源）与这张表。
 * 守卫会把两边的不一致**在启动时**指出来。
 */
export const ORCHESTRATION_WORKFLOW_REGISTRY: readonly OrchestrationWorkflowRegistration[] = [
  {
    schema_version: "1.0",
    workflow_type: deriveOrchestrationWorkflowType("1.0"),
    implementation: orchestrationV1Workflow,
  },
];

/** 守卫失败时抛出的错误（消息要能**直接**指出差在哪）。 */
export class OrchestrationWorkflowRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrchestrationWorkflowRegistryError";
  }
}

/**
 * 核对注册表与入口模块。
 *
 * @throws OrchestrationWorkflowRegistryError 任何一条不成立。
 */
export function assertOrchestrationWorkflowRegistry(
  registry: readonly OrchestrationWorkflowRegistration[] = ORCHESTRATION_WORKFLOW_REGISTRY,
  entryExports: readonly string[] = exportedWorkflowTypeNames(),
): void {
  const supported = supportedOrchestrationSchemaVersions();
  const registered = registry.map((item) => item.schema_version);

  const missing = supported.filter((version) => !registered.includes(version));
  if (missing.length > 0) {
    throw new OrchestrationWorkflowRegistryError(
      `以下受支持的 schema_version 没有实现：${missing.join("、")}。`,
    );
  }

  const unknown = registered.filter((version) => !supported.includes(version));
  if (unknown.length > 0) {
    throw new OrchestrationWorkflowRegistryError(
      `注册了平台不支持的 schema_version：${unknown.join("、")}。`,
    );
  }

  const duplicated = registered.filter((version, index) => registered.indexOf(version) !== index);
  if (duplicated.length > 0) {
    throw new OrchestrationWorkflowRegistryError(
      `以下 schema_version 注册了多个实现：${[...new Set(duplicated)].join("、")}。`,
    );
  }

  for (const item of registry) {
    const expected = deriveOrchestrationWorkflowType(item.schema_version);
    if (item.workflow_type !== expected) {
      throw new OrchestrationWorkflowRegistryError(
        `schema_version「${item.schema_version}」的 workflow_type 写成了` +
          `「${item.workflow_type}」，应当是「${expected}」。`,
      );
    }
  }

  const expectedTypes = registry.map((item) => item.workflow_type).sort();
  const actualTypes = [...entryExports].sort();
  const missingExports = expectedTypes.filter((type) => !actualTypes.includes(type));
  if (missingExports.length > 0) {
    throw new OrchestrationWorkflowRegistryError(
      `入口模块没有导出这些 workflow type：${missingExports.join("、")}。`,
    );
  }
  const surplusExports = actualTypes.filter((type) => !expectedTypes.includes(type));
  if (surplusExports.length > 0) {
    throw new OrchestrationWorkflowRegistryError(
      `入口模块多导出了这些 workflow type：${surplusExports.join("、")}。`,
    );
  }
}

/** 入口模块实际导出的名字（Temporal 就是按这些名字找实现的）。 */
export function exportedWorkflowTypeNames(): readonly string[] {
  return Object.keys(workflowEntry);
}
