/**
 * 破坏性变更检测的领域测试（纯函数）。
 *
 * 被测对象：`apps/api/src/domain/catalog/breaking-change.ts`。
 * 实现 [version-compat §7](../../contracts/version-compat.md) 的判定算法：
 * 新版本 Manifest 与当前版本 Manifest 的差异 → "是否破坏性"。
 *
 * 用例编号：TC-AGENT-BREAK-1 ~ TC-AGENT-BREAK-17。
 *
 * ## 为什么这个判定必须逐条穷举
 *
 * `allow_breaking=true` 是调用方对"我确认这是破坏性的"的**显式声明**（version-compat §8），
 * 而平台在检测到破坏性差异而调用方未声明时**拒绝**该次提交。也就是说：
 * **漏判**（该破坏的判成兼容）会让下游调用方在升级后被静默打断；
 * **误判**（兼容的判成破坏）会让正常的小版本发布被卡住。两侧都要有断言。
 */

import {
  detectBreakingChanges,
  hasBreakingChanges,
  type BreakingDiff,
} from "../../src/domain/catalog/breaking-change";
import { validManifest } from "../support/fakes";

/** 取某一种差异类型。 */
function kindsOf(diffs: readonly BreakingDiff[]): string[] {
  return diffs.map((diff) => diff.kind);
}

/** 深拷贝一份 Manifest（避免用例之间互相污染）。 */
function clone(manifest: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;
}

/** 取出某个能力块。 */
function capabilityOf(manifest: Record<string, unknown>, index = 0): Record<string, unknown> {
  const capabilities = manifest["capabilities"] as Record<string, unknown>[];
  return capabilities[index] as Record<string, unknown>;
}

describe("破坏性变更检测", () => {
  describe("TC-AGENT-BREAK-1 删除字段", () => {
    it("删除 runtime 下的字段 → 破坏性 field_removed", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const runtime = newManifest["runtime"] as Record<string, unknown>;
      delete runtime["health_path"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(hasBreakingChanges(diffs)).toBe(true);
      expect(kindsOf(diffs)).toContain("field_removed");
    });
  });

  describe("TC-AGENT-BREAK-2 新增可选字段", () => {
    it("新增 agent.tier → 兼容 field_added_optional", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const agent = newManifest["agent"] as Record<string, unknown>;
      agent["tier"] = "gold";

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(hasBreakingChanges(diffs)).toBe(false);
      expect(kindsOf(diffs)).toContain("field_added_optional");
    });
  });

  describe("TC-AGENT-BREAK-3 input_schema 新增必填属性", () => {
    it("required 追加 tenant → 破坏性 required_prop_added", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const inputSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      inputSchema["required"] = ["tenant"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(hasBreakingChanges(diffs)).toBe(true);
      expect(kindsOf(diffs)).toContain("required_prop_added");
    });
  });

  describe("TC-AGENT-BREAK-4 input_schema 新增可选属性", () => {
    it("properties 追加 locale → 兼容 property_added", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const inputSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      const properties = inputSchema["properties"] as Record<string, unknown>;
      properties["locale"] = { type: "string" };

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(hasBreakingChanges(diffs)).toBe(false);
      expect(kindsOf(diffs)).toContain("property_added");
    });
  });

  describe("TC-AGENT-BREAK-5 output_schema 新增属性", () => {
    it("properties 追加 score → 兼容（下游按“容忍未知字段”读取）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const outputSchema = capabilityOf(newManifest)["output_schema"] as Record<string, unknown>;
      const properties = outputSchema["properties"] as Record<string, unknown>;
      properties["score"] = { type: "number" };

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(hasBreakingChanges(diffs)).toBe(false);
      expect(kindsOf(diffs)).toContain("property_added");
    });
  });

  describe("TC-AGENT-BREAK-6 能力增删", () => {
    it("删除能力 → 破坏性 capability_removed", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      newManifest["capabilities"] = [];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(hasBreakingChanges(diffs)).toBe(true);
      expect(kindsOf(diffs)).toContain("capability_removed");
    });

    it("新增能力 → 兼容 capability_added", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const capabilities = newManifest["capabilities"] as Record<string, unknown>[];
      capabilities.push({
        name: "summarize",
        input_schema: { type: "object", properties: {} },
        output_schema: { type: "object", properties: {} },
      });

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(hasBreakingChanges(diffs)).toBe(false);
      expect(kindsOf(diffs)).toContain("capability_added");
    });
  });

  describe("TC-AGENT-BREAK-7 流式能力被关闭", () => {
    it("supports_stream 由 true 改 false → 破坏性", () => {
      const oldManifest = validManifest();
      capabilityOf(oldManifest)["supports_stream"] = true;
      const newManifest = clone(oldManifest);
      capabilityOf(newManifest)["supports_stream"] = false;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(hasBreakingChanges(diffs)).toBe(true);
      expect(kindsOf(diffs)).toContain("stream_or_async_disabled");
    });

    it("supports_stream 由 false 改 true → 兼容", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      capabilityOf(newManifest)["supports_stream"] = true;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      // 旧的是 false、新的是 true —— 不在破坏性集合里
      expect(kindsOf(diffs)).not.toContain("stream_or_async_disabled");
    });
  });

  describe("TC-AGENT-BREAK-8 枚举与 metadata", () => {
    it("枚举取值删除 → 破坏性 enum_value_removed", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const inputSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      inputSchema["enum"] = ["a", "b"];
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["enum"] = ["a", "b", "c"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(hasBreakingChanges(diffs)).toBe(true);
      expect(kindsOf(diffs)).toContain("enum_value_removed");
    });

    it("metadata 内容变化 → 兼容 metadata_changed", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      newManifest["metadata"] = { note: "改了一版" };
      oldManifest["metadata"] = { note: "初版" };

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(hasBreakingChanges(diffs)).toBe(false);
      expect(kindsOf(diffs)).toContain("metadata_changed");
    });

    it("Manifest 完全相同 → 无差异", () => {
      const manifest = validManifest();

      const diffs = detectBreakingChanges(manifest, clone(manifest));

      expect(diffs).toEqual([]);
    });
  });

  describe("TC-AGENT-BREAK-9 类型的可空性", () => {
    it("可空 → 不可空 → 收紧（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["type"] = ["string", "null"];
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["type"] = "string";

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_narrowed");
      expect(hasBreakingChanges(diffs)).toBe(true);
    });

    it("不可空 → 可空 → 放宽（兼容）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["type"] = "string";
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["type"] = ["string", "null"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_widened");
      expect(hasBreakingChanges(diffs)).toBe(false);
    });
  });

  describe("TC-AGENT-BREAK-10 类型的取值集合", () => {
    it("取值集合缩小 → 收紧（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["type"] = ["string", "number"];
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["type"] = ["string"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_narrowed");
    });

    it("取值集合扩大 → 放宽（兼容）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["type"] = ["string"];
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["type"] = ["string", "number"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_widened");
    });

    it("取值集合既不相同也不互相包含 → 按收紧处理（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["type"] = ["string", "number"];
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["type"] = ["boolean"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_narrowed");
    });
  });

  describe("TC-AGENT-BREAK-11 值域约束", () => {
    it("maxLength 变小 → 收紧（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["maxLength"] = 100;
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["maxLength"] = 50;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_narrowed");
      expect(diffs.some((diff) => diff.path.endsWith("/maxLength"))).toBe(true);
    });

    it("maxLength 变大 → 放宽（兼容）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["maxLength"] = 50;
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["maxLength"] = 100;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_widened");
    });

    it("minLength 变大 → 收紧（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["minLength"] = 10;
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["minLength"] = 20;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_narrowed");
      expect(diffs.some((diff) => diff.path.endsWith("/minLength"))).toBe(true);
    });

    it("minimum 变小 → 放宽（兼容）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["minimum"] = 5;
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["minimum"] = 1;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_widened");
    });

    it("exclusiveMaximum 变小 → 收紧（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["exclusiveMaximum"] = 10;
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["exclusiveMaximum"] = 5;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_narrowed");
    });

    it("值域不是数字 → 不判定宽窄（不产生值域差异）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["maxLength"] = "100";
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["maxLength"] = "50";

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(diffs.some((diff) => diff.path.endsWith("/maxLength"))).toBe(false);
    });
  });

  describe("TC-AGENT-BREAK-12 Schema 关键词的增删", () => {
    it("删除一个未处理的关键词 → field_removed（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["additionalProperties"] = false;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("field_removed");
      expect(diffs.some((diff) => diff.path.endsWith("/additionalProperties"))).toBe(true);
    });

    it("新增一个未处理的关键词 → field_added_optional（兼容）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["additionalProperties"] = false;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("field_added_optional");
      expect(hasBreakingChanges(diffs)).toBe(false);
    });

    it("pattern 变化 → 按收紧处理（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["pattern"] = "^a+$";
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["pattern"] = "^a{2,}$";

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_narrowed");
      expect(diffs.some((diff) => diff.path.endsWith("/pattern"))).toBe(true);
    });
  });

  describe("TC-AGENT-BREAK-13 Schema 结构块的整体增删", () => {
    it("整个 properties 被删除 → property_removed（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      delete newSchema["properties"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("property_removed");
      expect(diffs.some((diff) => diff.path.endsWith("/properties"))).toBe(true);
    });

    it("新增整个 properties → property_added（兼容）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      delete oldSchema["properties"];
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["properties"] = { text: { type: "string" } };

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("property_added");
      expect(hasBreakingChanges(diffs)).toBe(false);
    });

    it("必填属性被移除 → required_prop_removed（兼容，放宽）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["required"] = ["text"];
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["required"] = [];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("required_prop_removed");
      expect(hasBreakingChanges(diffs)).toBe(false);
    });

    it("items 递归比对", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["items"] = { type: "string" };
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["items"] = { type: "number" };

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(diffs.some((diff) => diff.path.includes("/items"))).toBe(true);
      expect(hasBreakingChanges(diffs)).toBe(true);
    });
  });

  describe("TC-AGENT-BREAK-14 枚举约束的增删", () => {
    it("枚举取值新增 → enum_value_added（兼容）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["enum"] = ["a"];
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      newSchema["enum"] = ["a", "b"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("enum_value_added");
      expect(hasBreakingChanges(diffs)).toBe(false);
    });

    it("枚举约束被整体删除 → 按取值删除处理（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldSchema = capabilityOf(oldManifest)["input_schema"] as Record<string, unknown>;
      oldSchema["enum"] = ["a", "b"];
      const newSchema = capabilityOf(newManifest)["input_schema"] as Record<string, unknown>;
      delete newSchema["enum"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("enum_value_removed");
      expect(hasBreakingChanges(diffs)).toBe(true);
    });
  });

  describe("TC-AGENT-BREAK-15 Manifest 体里的值类型变化", () => {
    it("null → 字符串 → 放宽（兼容）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldRuntime = oldManifest["runtime"] as Record<string, unknown>;
      oldRuntime["timeout_ms"] = null;
      const newRuntime = newManifest["runtime"] as Record<string, unknown>;
      newRuntime["timeout_ms"] = "30s";

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_widened");
    });

    it("字符串 → null → 收紧（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldRuntime = oldManifest["runtime"] as Record<string, unknown>;
      oldRuntime["timeout_ms"] = 30000;
      const newRuntime = newManifest["runtime"] as Record<string, unknown>;
      newRuntime["timeout_ms"] = null;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_narrowed");
    });

    it("数组 → 数字 → 收紧（破坏性）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldResources = oldManifest["resources"] as Record<string, unknown>;
      oldResources["max_concurrency"] = [16];
      const newResources = newManifest["resources"] as Record<string, unknown>;
      newResources["max_concurrency"] = 16;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("type_narrowed");
    });

    it("同类型不同值 → 不产生差异（字段值变化不是破坏性变更）", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const oldRuntime = oldManifest["runtime"] as Record<string, unknown>;
      oldRuntime["timeout_ms"] = 30000;
      const newRuntime = newManifest["runtime"] as Record<string, unknown>;
      newRuntime["timeout_ms"] = 60000;

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(diffs).toEqual([]);
    });

    it("嵌套对象里的字段被删除 → field_removed", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      const newRuntime = newManifest["runtime"] as Record<string, unknown>;
      delete newRuntime["health_path"];

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("field_removed");
      expect(diffs.some((diff) => diff.path === "/runtime/health_path")).toBe(true);
    });

    it("Manifest 体里的 input_schema 也走 Schema 判定", () => {
      const oldManifest = validManifest();
      const newManifest = clone(oldManifest);
      oldManifest["input_schema"] = { type: "object", properties: { a: { type: "string" } } };
      newManifest["input_schema"] = { type: "object", properties: {} };

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(kindsOf(diffs)).toContain("property_removed");
      expect(diffs.some((diff) => diff.path === "/input_schema/properties/a")).toBe(true);
    });
  });

  describe("TC-AGENT-BREAK-16 没有可比对的基线", () => {
    it("基线不是对象 → 无差异（首次发布没有破坏性可言）", () => {
      expect(detectBreakingChanges(null, validManifest())).toEqual([]);
      expect(detectBreakingChanges(validManifest(), null)).toEqual([]);
      expect(detectBreakingChanges("not-a-manifest", validManifest())).toEqual([]);
    });
  });

  describe("TC-AGENT-BREAK-17 能力集合的畸形输入", () => {
    it("capabilities 不是数组 → 视为空集合", () => {
      const oldManifest = validManifest({ capabilities: "review" });
      const newManifest = clone(oldManifest);

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(diffs).toEqual([]);
    });

    it("能力项不是对象或没有名字 → 跳过，不产出差异", () => {
      const oldManifest = validManifest({ capabilities: [null, "review", { name: 7 }] });
      const newManifest = clone(oldManifest);

      const diffs = detectBreakingChanges(oldManifest, newManifest);

      expect(diffs).toEqual([]);
    });
  });
});
