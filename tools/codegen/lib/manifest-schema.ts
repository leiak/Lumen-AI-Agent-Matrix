/**
 * Manifest Schema 生成器的**纯逻辑**部分。
 *
 * 与 CLI（`tools/codegen/manifest-schema.ts`）分离的理由同 `lib/error-codes.ts`：
 * CLI 依赖 `import.meta.url`，Jest（CommonJS）加载不了含 `import.meta` 的模块。
 * 拆出纯函数后，**生成器本身可以被单元测试**（规则 ES-40）。
 */

export type JsonSchema = Record<string, unknown>;

interface Ctx {
  /** 已生成的 interface 源码，按依赖顺序排列（被依赖者在前）。 */
  readonly blocks: string[];
  /** 名字 → 是否已生成，避免重复定义与无限递归。 */
  readonly emitted: Set<string>;
  /** 真源路径（写进每个 interface 的注释里）。 */
  readonly sourcePath: string;
}

// ------------------------------------------------------------------ 工具

export function pascal(name: string): string {
  return name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

export function isRecord(value: unknown): value is JsonSchema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function literal(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "unknown";
}

export function resolveRef(schema: JsonSchema, root: JsonSchema): JsonSchema {
  const ref = schema["$ref"];
  if (typeof ref !== "string") return schema;
  const prefix = "#/$defs/";
  if (!ref.startsWith(prefix)) return schema;
  const name = ref.slice(prefix.length);
  const defs = root["$defs"];
  if (!isRecord(defs)) return schema;
  const target = defs[name];
  return isRecord(target) ? target : schema;
}

// ------------------------------------------------------------------ 类型转换

function schemaType(schema: JsonSchema, name: string, ctx: Ctx, root: JsonSchema): string {
  const resolved = resolveRef(schema, root);

  // 约束性关键字：不改变结构形状，忽略
  if ("if" in resolved || "then" in resolved || "else" in resolved) {
    return "unknown";
  }

  const oneOf = resolved["oneOf"] ?? resolved["anyOf"];
  if (Array.isArray(oneOf) && oneOf.length > 0) {
    const variants = oneOf.map((branch, index) =>
      schemaType(isRecord(branch) ? branch : {}, `${name}${index}`, ctx, root),
    );
    return unique(variants).join(" | ");
  }

  const allOf = resolved["allOf"];
  if (Array.isArray(allOf) && allOf.length > 0) {
    const members = allOf
      .filter(isRecord)
      .filter((member) => !("if" in member) && !("then" in member) && !("else" in member))
      .map((member) => schemaType(member, name, ctx, root));
    const effective = members.filter((m) => m !== "unknown");
    if (effective.length > 0) {
      return unique(effective).join(" & ");
    }
  }

  if ("const" in resolved) {
    return literal(resolved["const"]);
  }

  const enumValues = resolved["enum"];
  if (Array.isArray(enumValues) && enumValues.length > 0) {
    return unique(enumValues.map(literal)).join(" | ");
  }

  const rawType: unknown = resolved["type"];
  const types: string[] = Array.isArray(rawType)
    ? (rawType as string[])
    : typeof rawType === "string"
      ? [rawType]
      : [];

  if (types.includes("object") || isRecord(resolved["properties"])) {
    return objectType(resolved, name, ctx, root);
  }
  if (types.includes("array") || isRecord(resolved["items"])) {
    const items = resolved["items"];
    const element = isRecord(items) ? schemaType(items, `${name}Item`, ctx, root) : "unknown";
    return `readonly ${element}[]`;
  }
  if (types.includes("string")) return "string";
  if (types.includes("integer") || types.includes("number")) return "number";
  if (types.includes("boolean")) return "boolean";
  if (types.includes("null")) return "null";
  if (types.length === 0) {
    // 没有 type 但有 properties/items 的情况已在上面兜底
    return "unknown";
  }
  return unique(types.map((t) => primitiveType(t))).join(" | ");
}

function primitiveType(type: string): string {
  switch (type) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    default:
      return "unknown";
  }
}

function objectType(schema: JsonSchema, name: string, ctx: Ctx, root: JsonSchema): string {
  const interfaceName = pascal(name) || "AgentManifest";
  if (ctx.emitted.has(interfaceName)) {
    return interfaceName;
  }
  ctx.emitted.add(interfaceName);

  const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
  const required = new Set(
    Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [],
  );
  const additional = schema["additionalProperties"];

  const lines: string[] = [];
  for (const [key, value] of Object.entries(properties)) {
    if (!isRecord(value)) continue;
    const fieldType = schemaType(value, `${interfaceName}${pascal(key)}`, ctx, root);
    lines.push(`  ${JSON.stringify(key)}${required.has(key) ? "" : "?"}: ${fieldType};`);
  }

  if (isRecord(additional)) {
    const indexType = schemaType(additional, `${interfaceName}Additional`, ctx, root);
    lines.push(`  [key: string]: ${indexType};`);
  } else if (additional !== false) {
    lines.push("  [key: string]: unknown;");
  }

  ctx.blocks.push(
    [
      `/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 \`${ctx.sourcePath}\`。 */`,
      `export interface ${interfaceName} {`,
      ...(lines.length > 0 ? lines : ["  [key: string]: unknown;"]),
      "}",
    ].join("\n"),
  );

  return interfaceName;
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}

// ------------------------------------------------------------------ 渲染

export function extractSchemaVersion(schema: JsonSchema): string {
  const properties = schema["properties"];
  if (!isRecord(properties)) return "";
  const versionSchema = properties["schema_version"];
  if (!isRecord(versionSchema)) return "";
  const constValue: unknown = versionSchema["const"];
  if (typeof constValue === "string") return constValue;
  const enumValues = versionSchema["enum"];
  if (Array.isArray(enumValues) && enumValues.length > 0) {
    const first: unknown = enumValues[0];
    return typeof first === "string" ? first : "";
  }
  return "";
}

/**
 * 渲染一个「JSON Schema → TypeScript 模块」的参数集合。
 *
 * 为什么做成参数化而不是复制一份渲染逻辑：契约真源不止一份
 * （`agent-manifest.schema.json` 与 `orchestration.schema.json`），
 * 而**转换规则必须只有一份**——两处各写一套投影器，迟早漂移，
 * 而漂移的表现是"类型说合法、运行时校验拒绝"（或反过来）。
 */
export interface SchemaRenderOptions {
  /** 根类型名（如 `AgentManifest` / `OrchestrationDsl`）。 */
  readonly rootTypeName: string;
  /** Schema 原件常量名（如 `AGENT_MANIFEST_SCHEMA`）。 */
  readonly schemaConstName: string;
  /** `$id` 常量名。 */
  readonly schemaIdConstName: string;
  /** `schema_version` 常量名。 */
  readonly schemaVersionConstName: string;
  /** `JsonSchemaObject` 这类结构标注接口的名字（避免两个产物导出同名符号）。 */
  readonly jsonSchemaObjectName: string;
  /** 生成器路径（写进文件抬头）。 */
  readonly generatorPath: string;
  /** 真源路径（写进文件抬头）。 */
  readonly sourcePath: string;
  /** Schema 原件上方的说明文字。 */
  readonly schemaDoc: string;
}

/**
 * 渲染「JSON Schema 原件 + 类型投影」模块。
 *
 * 这是 Manifest 与编排 DSL 两份生成物的**唯一**渲染实现。
 */
export function renderSchemaModule(schema: JsonSchema, options: SchemaRenderOptions): string {
  const ctx: Ctx = { blocks: [], emitted: new Set(), sourcePath: options.sourcePath };
  const rootType = schemaType(schema, options.rootTypeName, ctx, schema);

  const schemaVersion = extractSchemaVersion(schema);

  const lines: string[] = [];
  lines.push("// " + "-".repeat(74));
  lines.push("// 本文件由代码生成器自动生成 —— **禁止手工编辑**（ES-03）。");
  lines.push(`// 生成器：${options.generatorPath}`);
  lines.push(`// 真源：  ${options.sourcePath}`);
  lines.push("// " + "-".repeat(74));
  lines.push("");
  lines.push("/* eslint-disable */");
  lines.push("");
  lines.push("/** 运行时校验用的最小 JSON Schema 描述（结构由真源保证，这里只做类型标注）。 */");
  lines.push(`export interface ${options.jsonSchemaObjectName} {`);
  lines.push("  readonly [key: string]: unknown;");
  lines.push("}");
  lines.push("");
  const rawId: unknown = schema["$id"];
  const schemaId = typeof rawId === "string" ? rawId : "";
  lines.push(`export const ${options.schemaIdConstName} = ${JSON.stringify(schemaId)};`);
  lines.push(`export const ${options.schemaVersionConstName} = ${JSON.stringify(schemaVersion)};`);
  lines.push("");
  lines.push("/**");
  lines.push(` * ${options.schemaDoc}`);
  lines.push(" * 运行时校验（Ajv）必须使用**这份**原件，不要另写一份副本（ES-05）。");
  lines.push(" */");
  lines.push(
    `export const ${options.schemaConstName}: ${options.jsonSchemaObjectName} = ${JSON.stringify(
      schema,
      null,
      2,
    )};`,
  );
  lines.push("");
  lines.push("// ---------------------------------------------------------------- 类型投影");
  lines.push("//");
  lines.push("// 以下类型由上面的 JSON Schema 机械转换而来，只表达**结构形状**；");
  lines.push("// 取值范围、pattern、条件必填（if/then）等约束一律以 JSON Schema 原件为准。");
  lines.push("");
  for (const block of ctx.blocks) {
    lines.push(block);
    lines.push("");
  }
  if (rootType !== options.rootTypeName) {
    lines.push(`export type ${options.rootTypeName} = ${rootType};`);
  }
  lines.push("");
  return lines.join("\n");
}

/** Manifest Schema 的渲染参数。 */
export const MANIFEST_SCHEMA_RENDER_OPTIONS: SchemaRenderOptions = {
  rootTypeName: "AgentManifest",
  schemaConstName: "AGENT_MANIFEST_SCHEMA",
  schemaIdConstName: "AGENT_MANIFEST_SCHEMA_ID",
  schemaVersionConstName: "AGENT_MANIFEST_SCHEMA_VERSION",
  jsonSchemaObjectName: "JsonSchemaObject",
  generatorPath: "tools/codegen/manifest-schema.ts",
  sourcePath: "docs/contracts/agent-manifest.schema.json",
  schemaDoc: "智能体 Manifest 的 JSON Schema 原件（draft 2020-12）。",
};

/** 编排 DSL Schema 的渲染参数。 */
export const ORCHESTRATION_SCHEMA_RENDER_OPTIONS: SchemaRenderOptions = {
  rootTypeName: "OrchestrationDsl",
  schemaConstName: "ORCHESTRATION_DSL_SCHEMA",
  schemaIdConstName: "ORCHESTRATION_DSL_SCHEMA_ID",
  schemaVersionConstName: "ORCHESTRATION_DSL_SCHEMA_VERSION",
  jsonSchemaObjectName: "OrchestrationJsonSchemaObject",
  generatorPath: "tools/codegen/orchestration-schema.ts",
  sourcePath: "docs/contracts/orchestration.schema.json",
  schemaDoc: "编排 DSL 的 JSON Schema 原件（draft 2020-12）。",
};

export function renderManifestSchema(schema: JsonSchema): string {
  return renderSchemaModule(schema, MANIFEST_SCHEMA_RENDER_OPTIONS);
}

export function renderOrchestrationSchema(schema: JsonSchema): string {
  return renderSchemaModule(schema, ORCHESTRATION_SCHEMA_RENDER_OPTIONS);
}
