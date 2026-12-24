/**
 * 编排 DSL 钉扎守卫的单元测试。
 *
 * 真源：[ADR-0017](../../../docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md)
 * 决策 1（版本支持性）与决策 5（已保存的 DSL 不可修改 = O-07）；
 * 契约：`docs/contracts/orchestration.md` §5.7 与 §8.4。
 */

import {
  ERROR_CODES,
  PlatformError,
  deriveOrchestrationWorkflowType,
  isSupportedOrchestrationSchemaVersion,
  supportedOrchestrationSchemaVersions,
} from "@agentvisor/protocol";
import {
  assertDslUnchanged,
  assertSupportedSchemaVersion,
  canonicalJson,
  readSchemaVersion,
} from "@agentvisor/orchestration";

describe("schema_version 守卫（ADR-0017 决策 1）", () => {
  it("支持的版本来自真源的枚举，而不是代码里的硬编码列表", () => {
    expect(supportedOrchestrationSchemaVersions()).toContain("1.0");
    expect(isSupportedOrchestrationSchemaVersion("1.0")).toBe(true);
    expect(isSupportedOrchestrationSchemaVersion("9.9")).toBe(false);
  });

  it("不支持的版本抛 10001，并带上 field 与 supported", () => {
    expect.assertions(3);
    try {
      assertSupportedSchemaVersion({ schema_version: "9.9" });
    } catch (error) {
      expect(error).toBeInstanceOf(PlatformError);
      const platformError = error as PlatformError;
      expect(platformError.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(platformError.details).toMatchObject({
        field: "dsl.schema_version",
        supported: expect.arrayContaining(["1.0"]),
      });
    }
  });

  it("缺失 schema_version 同样被拒", () => {
    expect(() => assertSupportedSchemaVersion({})).toThrow(PlatformError);
  });

  it("DSL 根本不是对象（null / 数组）时读不出 schema_version", () => {
    expect(readSchemaVersion(null)).toBeUndefined();
    expect(readSchemaVersion([])).toBeUndefined();
    expect(readSchemaVersion("1.0")).toBeUndefined();
  });

  it("支持的版本原样通过", () => {
    expect(() => assertSupportedSchemaVersion({ schema_version: "1.0" })).not.toThrow();
  });
});

describe("workflow type 派生（ADR-0017 决策 2）", () => {
  it("由 schema_version 派生平台内部命名", () => {
    expect(deriveOrchestrationWorkflowType("1.0")).toBe("agentvisor_orchestration__v1_0");
  });

  it("版本号格式不对时无法派生", () => {
    expect(() => deriveOrchestrationWorkflowType("abc")).toThrow();
  });
});

describe("O-07 已保存的 DSL 不可修改（ADR-0017 决策 5）", () => {
  it("结构相同即视为未修改（键序不同不算改动）", () => {
    const saved = { name: "x", schema_version: "1.0" };
    const submitted = { schema_version: "1.0", name: "x" };
    expect(() => assertDslUnchanged(saved, submitted)).not.toThrow();
  });

  it("内容不同抛 10001，details.field = 'dsl'", () => {
    expect.assertions(2);
    try {
      assertDslUnchanged({ name: "x" }, { name: "y" });
    } catch (error) {
      expect(error).toBeInstanceOf(PlatformError);
      const platformError = error as PlatformError;
      expect(platformError.details).toMatchObject({ field: "dsl" });
    }
  });
});

describe("canonicalJson", () => {
  it("对象键按字典序排序，数组保持原序", () => {
    expect(canonicalJson({ b: 1, a: [2, 1] })).toBe('{"a":[2,1],"b":1}');
  });
});
