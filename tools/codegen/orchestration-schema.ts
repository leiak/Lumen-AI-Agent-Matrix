/**
 * 编排 DSL Schema 代码生成器（CLI）。
 *
 * 真源：`docs/contracts/orchestration.schema.json`（JSON Schema draft 2020-12）。
 * 产出：`packages/protocol/src/generated/orchestration-schema.ts`
 *
 * ## 为什么编排 DSL 的生成物也放在 `packages/protocol`
 *
 * 规则 ES-05：`docs/` 下的契约真源**不得**在代码里被复制粘贴，
 * 只能通过 `packages/protocol` 引用生成物。编排 DSL 的真源就在 `docs/contracts/`，
 * 它的运行时校验（Ajv）必须用**原件**——另写一份副本的漂移表现是
 * "画布能存、引擎跑不了"或者反过来。
 *
 * 渲染逻辑与 Manifest 共用 `tools/codegen/lib/manifest-schema.ts` 里的
 * `renderSchemaModule`（**一份**转换规则，两处使用）。
 *
 * 用法：
 *   pnpm codegen          # 生成并写入
 *   pnpm codegen:check    # 只校验是否漂移（CI 门禁，规则 CI-06）
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderOrchestrationSchema, type JsonSchema } from "./lib/manifest-schema";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");

const SOURCE = join(ROOT, "docs", "contracts", "orchestration.schema.json");
const TARGET = join("packages", "protocol", "src", "generated", "orchestration-schema.ts");

function main(): number {
  const checkOnly = process.argv.includes("--check");
  const schema = JSON.parse(readFileSync(SOURCE, "utf-8")) as JsonSchema;
  const expected = renderOrchestrationSchema(schema);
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
