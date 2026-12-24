/**
 * 编排 DSL **版本派生**与 workflow type 命名的单元测试。
 *
 * 契约依据：
 *   - `docs/contracts/orchestration.schema.json` 的 `properties.schema_version.enum`
 *     （DSL 规范版本的**唯一真源**，ADR-0017 决策 1 第 1 条）；
 *   - `docs/contracts/orchestration.md` §6（`schema_version` → workflow type 的映射表）；
 *   - [ADR-0017](../../../docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md)
 *     决策 2 第 5 ~ 7 条（命名规则固定为 `agentvisor_orchestration__v<major>_<minor>`）。
 *
 * ## 为什么这组用例要**替换生成物**
 *
 * `supportedOrchestrationSchemaVersions()` 的真源是**生成物**里的枚举。
 * 真源被改坏时（生成器漏字段、schema 结构漂移），平台必须**安静地退化成
 * "不支持任何版本"**，而不是抛错——因为"不支持"会走到 `10001`（可解释的协议错误），
 * 而抛错会走到 `50001`（不可解释的内部错误）。
 *
 * 所以这几条用例把生成物替换成**各种坏形状**，断言退化行为是"返回空集合"。
 */

let mockSchema: Record<string, unknown> = {};

jest.mock("../src/generated/orchestration-schema", () => ({
  get ORCHESTRATION_DSL_SCHEMA(): Record<string, unknown> {
    return mockSchema;
  },
}));

import {
  deriveOrchestrationWorkflowType,
  isSupportedOrchestrationSchemaVersion,
  ORCHESTRATION_APPROVAL_SIGNAL,
  ORCHESTRATION_WORKFLOW_TYPE_PREFIX,
  parseOrchestrationSchemaVersion,
  supportedOrchestrationSchemaVersions,
  tryDeriveOrchestrationWorkflowType,
} from "../src/orchestration";

describe("schema_version 枚举的读取", () => {
  it("真源正常时读出枚举里的全部取值", () => {
    mockSchema = { properties: { schema_version: { enum: ["1.0", "1.1"] } } };

    expect(supportedOrchestrationSchemaVersions()).toEqual(["1.0", "1.1"]);
    expect(isSupportedOrchestrationSchemaVersion("1.1")).toBe(true);
    expect(isSupportedOrchestrationSchemaVersion("2.0")).toBe(false);
  });

  it("枚举里混入非字符串时只保留字符串（不把噪声带进支持集合）", () => {
    mockSchema = { properties: { schema_version: { enum: ["1.0", 7, null] } } };

    expect(supportedOrchestrationSchemaVersions()).toEqual(["1.0"]);
  });

  it("真源里没有 properties → 退化成空集合（不抛错）", () => {
    mockSchema = {};

    expect(supportedOrchestrationSchemaVersions()).toEqual([]);
  });

  it("properties 不是对象 → 退化成空集合（不抛错）", () => {
    mockSchema = { properties: "不是对象" };

    expect(supportedOrchestrationSchemaVersions()).toEqual([]);
  });

  it("properties 里没有 schema_version → 退化成空集合（不抛错）", () => {
    mockSchema = { properties: { name: { type: "string" } } };

    expect(supportedOrchestrationSchemaVersions()).toEqual([]);
  });

  it("schema_version 不是对象 → 退化成空集合（不抛错）", () => {
    mockSchema = { properties: { schema_version: "1.0" } };

    expect(supportedOrchestrationSchemaVersions()).toEqual([]);
  });

  it("enum 不是数组 → 退化成空集合（不抛错）", () => {
    mockSchema = { properties: { schema_version: { enum: "1.0" } } };

    expect(supportedOrchestrationSchemaVersions()).toEqual([]);
  });
});

describe("schema_version 的解析", () => {
  it("合法版本拆成 major / minor", () => {
    expect(parseOrchestrationSchemaVersion("1.0")).toEqual({ major: 1, minor: 0 });
    expect(parseOrchestrationSchemaVersion("12.34")).toEqual({ major: 12, minor: 34 });
  });

  it("格式非法时返回 null（不抛错——调用方需要把它当成「一条错误」）", () => {
    expect(parseOrchestrationSchemaVersion("abc")).toBeNull();
    expect(parseOrchestrationSchemaVersion("1")).toBeNull();
    expect(parseOrchestrationSchemaVersion("1.0.0")).toBeNull();
    expect(parseOrchestrationSchemaVersion("")).toBeNull();
  });
});

describe("workflow type 的派生", () => {
  it("由 schema_version 派生平台内部命名（ADR-0017 决策 2 第 5 条）", () => {
    expect(deriveOrchestrationWorkflowType("1.0")).toBe("agentvisor_orchestration__v1_0");
    expect(ORCHESTRATION_WORKFLOW_TYPE_PREFIX).toBe("agentvisor_orchestration");
  });

  it("版本号格式非法时**抛错**——提交路径上「版本不可解析」本来就该中止", () => {
    expect(() => deriveOrchestrationWorkflowType("abc")).toThrow(/无法由 schema_version/);
  });

  it("tryDerive 版本号格式非法时**返回 null**（不抛错，注册表要能遍历）", () => {
    expect(tryDeriveOrchestrationWorkflowType("abc")).toBeNull();
    expect(tryDeriveOrchestrationWorkflowType("2.1")).toBe("agentvisor_orchestration__v2_1");
  });
});

describe("人工审批信号名", () => {
  it("是平台内部契约，不随 DSL 走", () => {
    expect(ORCHESTRATION_APPROVAL_SIGNAL).toBe("agentvisor_orchestration_approval");
  });
});
