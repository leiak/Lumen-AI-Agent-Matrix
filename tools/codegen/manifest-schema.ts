/**
 * Manifest Schema 代码生成器（CLI）。
 *
 * 真源：`docs/contracts/agent-manifest.schema.json`（JSON Schema draft 2020-12）。
 * 产出：`packages/protocol/src/generated/manifest-schema.ts`
 *
 * 产出包含两部分：
 *   ① `AGENT_MANIFEST_SCHEMA` —— 原始 JSON Schema（供 Ajv 等校验器在运行时使用）
 *   ② `AgentManifest` 及其子类型 —— 由 JSON Schema 机械转换得到的 TypeScript 类型
 *
 * 转换器的表达能力边界（有意保守，转换规则见 `lib/manifest-schema.ts` 内注释）：
 *   - 支持：object / array / string / integer / number / boolean / null
 *   - 支持：enum → 字面量联合；const → 字面量
 *   - 支持：oneOf / anyOf → 联合；allOf → 交叉
 *   - 支持：$ref → 就地内联（仅支持 "#/$defs/<name>"）
 *   - **不支持**：if/then、not、dependentRequired 等**约束性**关键字——
 *     它们不改变数据的结构形状，只收紧取值范围，因此转换时忽略。
 *     约束的真源始终是 JSON Schema 本身，本文件只是它的类型投影。
 *
 * 纯逻辑在 `tools/codegen/lib/manifest-schema.ts`（那里有对应的单元测试，
 * 规则 ES-40：生成脚本本身必须有测试）。
 *
 * 用法：
 *   pnpm codegen          # 生成并写入
 *   pnpm codegen:check    # 只校验是否漂移（CI 门禁，规则 CI-06）
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderManifestSchema, type JsonSchema } from "./lib/manifest-schema";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");

const SOURCE = join(ROOT, "docs", "contracts", "agent-manifest.schema.json");
const TARGET = join("packages", "protocol", "src", "generated", "manifest-schema.ts");

function main(): number {
  const checkOnly = process.argv.includes("--check");
  const schema = JSON.parse(readFileSync(SOURCE, "utf-8")) as JsonSchema;
  const expected = renderManifestSchema(schema);
  const absolute = join(ROOT, TARGET);

  if (checkOnly) {
    const actual = existsSync(absolute)
      ? readFileSync(absolute, "utf-8").replace(/\r\n/g, "\n")
      : "";
    if (actual === expected) {
      console.log(`[OK]    ${TARGET}`);
      console.log("");
      console.log("生成物与真源零漂移。");
      return 0;
    }
    console.error(`[DRIFT] ${TARGET}`);
    console.error("生成物与真源漂移。请执行：pnpm codegen");
    return 1;
  }

  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, expected, "utf-8");
  console.log(`[WRITE] ${TARGET}`);
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`执行错误：${message}`);
  process.exitCode = 2;
}
