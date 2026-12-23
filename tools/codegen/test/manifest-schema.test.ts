/**
 * Manifest Schema 生成器的单元测试（规则 ES-40：生成脚本本身必须有测试）。
 *
 * 被测对象是 `tools/codegen/lib/manifest-schema.ts` 里的纯函数：
 * 把 JSON Schema（draft 2020-12）机械转换成 TypeScript 类型投影。
 *
 * 这些用例守住两条底线：
 *   ① 转换器**只表达结构形状**，取值约束一律以 JSON Schema 原件为准——
 *      所以 if/then、not 这类"收紧取值"的关键字必须被忽略，而不是被翻译成类型；
 *   ② $ref 必须就地内联，且同名类型不得重复定义（否则产物编译不过）。
 */

import {
  extractSchemaVersion,
  isRecord,
  literal,
  pascal,
  renderManifestSchema,
  resolveRef,
  type JsonSchema,
} from "../lib/manifest-schema";

describe("pascal", () => {
  it("把 kebab / snake / 空格分隔转成 PascalCase", () => {
    expect(pascal("agent-manifest")).toBe("AgentManifest");
    expect(pascal("agent_manifest")).toBe("AgentManifest");
    expect(pascal("agent manifest")).toBe("AgentManifest");
  });

  it("首字母大写、其余保持原样", () => {
    expect(pascal("runtime")).toBe("Runtime");
    expect(pascal("capabilities")).toBe("Capabilities");
  });

  it("空输入返回空串", () => {
    expect(pascal("")).toBe("");
    expect(pascal("---")).toBe("");
  });
});

describe("isRecord", () => {
  it("普通对象为真", () => {
    expect(isRecord({})).toBe(true);
  });

  it("数组、null、基础类型为假", () => {
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord("x")).toBe(false);
    expect(isRecord(1)).toBe(false);
  });
});

describe("literal", () => {
  it("字符串加引号、数字与布尔转成字面量", () => {
    expect(literal("a")).toBe('"a"');
    expect(literal(7)).toBe("7");
    expect(literal(true)).toBe("true");
  });

  it("无法表达的类型退化为 unknown", () => {
    expect(literal(null)).toBe("unknown");
    expect(literal({})).toBe("unknown");
  });
});

describe("resolveRef", () => {
  const root: JsonSchema = {
    $defs: {
      SecretRef: { type: "string" },
    },
  };

  it("解析 #/$defs/ 形式的引用", () => {
    expect(resolveRef({ $ref: "#/$defs/SecretRef" }, root)).toEqual({ type: "string" });
  });

  it("无 $ref 时原样返回", () => {
    const schema: JsonSchema = { type: "string" };
    expect(resolveRef(schema, root)).toBe(schema);
  });

  it("指向不存在的定义时原样返回（不抛错，交由上游按未知类型处理）", () => {
    const schema: JsonSchema = { $ref: "#/$defs/Nope" };
    expect(resolveRef(schema, root)).toBe(schema);
  });

  it("根上没有 $defs 时原样返回", () => {
    const schema: JsonSchema = { $ref: "#/$defs/SecretRef" };
    expect(resolveRef(schema, {})).toBe(schema);
  });
});

describe("extractSchemaVersion", () => {
  it("取 schema_version 的 const", () => {
    expect(extractSchemaVersion({ properties: { schema_version: { const: "1.1" } } })).toBe("1.1");
  });

  it("schema_version 是 enum 时取第一项", () => {
    expect(extractSchemaVersion({ properties: { schema_version: { enum: ["1.0", "1.1"] } } })).toBe(
      "1.0",
    );
  });

  it("取不到时返回空串", () => {
    expect(extractSchemaVersion({})).toBe("");
    expect(extractSchemaVersion({ properties: {} })).toBe("");
    expect(extractSchemaVersion({ properties: { schema_version: { type: "string" } } })).toBe("");
  });
});

describe("renderManifestSchema", () => {
  const schema: JsonSchema = {
    $id: "https://agentvisor.dev/schemas/agent-manifest/1.1",
    type: "object",
    required: ["schema_version", "name"],
    properties: {
      schema_version: { const: "1.1" },
      name: { type: "string" },
      description: { type: "string" },
      enabled: { type: "boolean" },
      retries: { type: "integer" },
      mode: { enum: ["native", "adapted"] },
      tags: { type: "array", items: { type: "string" } },
      secret: { $ref: "#/$defs/SecretRef" },
      entry: { $ref: "#/$defs/Entry" },
    },
    $defs: {
      SecretRef: { type: "string" },
      Entry: {
        type: "object",
        properties: {
          kind: { const: "http" },
          url: { type: "string" },
        },
        required: ["kind", "url"],
      },
    },
  };

  const output = renderManifestSchema(schema);

  it("带生成器与真源标注的抬头", () => {
    expect(output).toContain("禁止手工编辑");
    expect(output).toContain("tools/codegen/manifest-schema.ts");
    expect(output).toContain("docs/contracts/agent-manifest.schema.json");
  });

  it("内嵌 JSON Schema 原件（运行时校验必须用它，而不是另写一份）", () => {
    expect(output).toContain("export const AGENT_MANIFEST_SCHEMA: JsonSchemaObject = {");
    expect(output).toContain('"$id": "https://agentvisor.dev/schemas/agent-manifest/1.1"');
  });

  it("导出 schema id 与版本常量", () => {
    expect(output).toContain(
      'export const AGENT_MANIFEST_SCHEMA_ID = "https://agentvisor.dev/schemas/agent-manifest/1.1";',
    );
    expect(output).toContain('export const AGENT_MANIFEST_SCHEMA_VERSION = "1.1";');
  });

  it("必填字段不带可选标记，可选字段带 ?", () => {
    expect(output).toContain('"name": string;');
    expect(output).toContain('"description"?: string;');
  });

  it("基础类型被正确投影", () => {
    expect(output).toContain('"enabled"?: boolean;');
    expect(output).toContain('"retries"?: number;');
  });

  it("enum 投影成字面量联合", () => {
    expect(output).toContain('"mode"?: "native" | "adapted";');
  });

  it("const 投影成字面量", () => {
    expect(output).toContain('"schema_version": "1.1";');
  });

  it("数组投影成只读数组", () => {
    expect(output).toContain('"tags"?: readonly string[];');
  });

  it("$ref 被就地内联成被引用类型", () => {
    expect(output).toContain('"secret"?: string;');
    expect(output).toContain("export interface AgentManifestEntry {");
    expect(output).toContain('"kind": "http";');
  });

  it("每个 interface 只生成一次（同名不得重复定义）", () => {
    const interfaces = output.match(/export interface (\w+) \{/g) ?? [];
    expect(new Set(interfaces).size).toBe(interfaces.length);
  });

  it("结构约束性关键字（if/then）被忽略，只留 unknown", () => {
    const constrained = renderManifestSchema({
      type: "object",
      properties: {
        kind: { type: "string" },
        extra: { if: { properties: { kind: { const: "a" } } }, then: { type: "string" } },
      },
    });
    expect(constrained).toContain('"extra"?: unknown;');
  });

  it("oneOf 投影成联合类型", () => {
    const union = renderManifestSchema({
      type: "object",
      properties: {
        auth: {
          oneOf: [
            { type: "object", properties: { type: { const: "api_key" } } },
            { type: "object", properties: { type: { const: "none" } } },
          ],
        },
      },
    });
    expect(union).toContain("export interface AgentManifestAuth0 {");
    expect(union).toContain("export interface AgentManifestAuth1 {");
  });

  it("产物末尾是合法结尾，便于与已提交文件逐字节比对", () => {
    expect(output.endsWith("\n")).toBe(true);
  });
});
