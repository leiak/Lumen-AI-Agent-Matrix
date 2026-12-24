/**
 * 编排工作流**注册表守卫**的单元测试。
 *
 * 守卫的作用是：把 ADR-0017 决策 1 第 4 条（"平台必须支持枚举内的全部
 * `schema_version`"）从"靠人记得"变成"机器盯着"。
 *
 * 它防的是**启动期**的错：少一个实现、多一个实现、workflow type 拼错、
 * 或者入口模块的导出名与注册表对不上。
 */

import {
  deriveOrchestrationWorkflowType,
  supportedOrchestrationSchemaVersions,
} from "@agentvisor/protocol";

import {
  assertOrchestrationWorkflowRegistry,
  exportedWorkflowTypeNames,
  ORCHESTRATION_WORKFLOW_REGISTRY,
  OrchestrationWorkflowRegistryError,
  type OrchestrationWorkflowRegistration,
} from "../src/workflow/workflow-registry";

/** 造一条注册（实现随便给一个同形状的函数）。 */
function registration(
  schemaVersion: string,
  workflowType?: string,
): OrchestrationWorkflowRegistration {
  return {
    schema_version: schemaVersion,
    workflow_type: workflowType ?? deriveOrchestrationWorkflowType(schemaVersion),
    implementation: async () => ({ status: "completed", outputs: {} }),
  };
}

describe("编排工作流注册表", () => {
  it("TC-ORC-REGISTRY-1：默认注册表通过守卫", () => {
    expect(() => {
      assertOrchestrationWorkflowRegistry();
    }).not.toThrow();
  });

  it("TC-ORC-REGISTRY-2：每个受支持的 schema_version 都恰好有一个实现", () => {
    const supported = supportedOrchestrationSchemaVersions();
    const registered = ORCHESTRATION_WORKFLOW_REGISTRY.map((item) => item.schema_version);
    expect(registered.sort()).toEqual([...supported].sort());
  });

  it("TC-ORC-REGISTRY-3：入口模块导出的名字就是注册表里的 workflow type", () => {
    // Temporal 按 `mod[workflowType]` 找实现——导出名错了就**永远跑不起来**。
    expect([...exportedWorkflowTypeNames()].sort()).toEqual(
      ORCHESTRATION_WORKFLOW_REGISTRY.map((item) => item.workflow_type).sort(),
    );
  });

  it("TC-ORC-REGISTRY-4：入口模块不导出 default（否则任何 workflow type 都会跑起来）", () => {
    expect(exportedWorkflowTypeNames()).not.toContain("default");
  });

  it("TC-ORC-REGISTRY-5：注册与入口导出名一致时守卫通过（缺实现的那一版）", () => {
    const registry = [registration("1.0")];
    expect(() => {
      assertOrchestrationWorkflowRegistry(registry, ["agentvisor_orchestration__v1_0"]);
    }).not.toThrow();
  });

  it("TC-ORC-REGISTRY-6：受支持的版本没有实现时守卫报错", () => {
    const supported = supportedOrchestrationSchemaVersions();
    const missing = supported[0] ?? "1.0";
    expect(() => {
      assertOrchestrationWorkflowRegistry([], []);
    }).toThrow(OrchestrationWorkflowRegistryError);
    expect(() => {
      assertOrchestrationWorkflowRegistry([], []);
    }).toThrow(new RegExp(missing.replace(/\./g, "\\.")));
  });

  it("TC-ORC-REGISTRY-7：注册了平台不支持的版本时守卫报错", () => {
    expect(() => {
      assertOrchestrationWorkflowRegistry(
        [registration("1.0"), registration("9.9")],
        ["agentvisor_orchestration__v1_0", "agentvisor_orchestration__v9_9"],
      );
    }).toThrow(OrchestrationWorkflowRegistryError);
  });

  it("TC-ORC-REGISTRY-8：同一个版本注册了两次时守卫报错", () => {
    expect(() => {
      assertOrchestrationWorkflowRegistry(
        [registration("1.0"), registration("1.0")],
        ["agentvisor_orchestration__v1_0"],
      );
    }).toThrow(OrchestrationWorkflowRegistryError);
  });

  it("TC-ORC-REGISTRY-9：workflow_type 与 schema_version 对不上时守卫报错", () => {
    expect(() => {
      assertOrchestrationWorkflowRegistry(
        [registration("1.0", "agentvisor_orchestration__v2_0")],
        ["agentvisor_orchestration__v2_0"],
      );
    }).toThrow(OrchestrationWorkflowRegistryError);
  });

  it("TC-ORC-REGISTRY-10：入口模块少导出某个 workflow type 时守卫报错", () => {
    expect(() => {
      assertOrchestrationWorkflowRegistry([registration("1.0")], []);
    }).toThrow(OrchestrationWorkflowRegistryError);
  });

  it("TC-ORC-REGISTRY-11：入口模块多导出某个 workflow type 时守卫报错", () => {
    expect(() => {
      assertOrchestrationWorkflowRegistry(
        [registration("1.0")],
        ["agentvisor_orchestration__v1_0", "agentvisor_orchestration__v9_9"],
      );
    }).toThrow(OrchestrationWorkflowRegistryError);
  });
});
