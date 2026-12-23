/**
 * 控制台限值代码生成器（CLI）。
 *
 * 真源：`docs/contracts/openapi.yaml`（`components.schemas.DeploymentUpdate.weight`）。
 * 产出：
 *   apps/console/src/generated/limits.ts
 *
 * 规则 **CV-11**：权重取值范围由 schema 约束决定，前端**不得**硬编码。
 * 规则 **ES-03 / ES-52**：生成物禁止手工编辑；`pnpm codegen:check` 保证零漂移。
 *
 * 纯逻辑在 `tools/codegen/lib/console-limits.ts`，那里有对应的单元测试
 * （规则 ES-40：生成脚本本身必须有测试）。
 *
 * 用法：
 *   pnpm codegen          # 生成并写入
 *   pnpm codegen:check    # 只校验是否漂移（CI 门禁，规则 CI-06）
 *
 * 退出码：0 = 通过 / 已生成；1 = 存在漂移；2 = 执行错误。
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseConsoleLimits, renderConsoleLimits } from "./lib/console-limits";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");

const SOURCE = join(ROOT, "docs", "contracts", "openapi.yaml");
const TARGET = join("apps", "console", "src", "generated", "limits.ts");

function main(): number {
  const checkOnly = process.argv.includes("--check");
  const limits = parseConsoleLimits(readFileSync(SOURCE, "utf-8"), SOURCE);
  const expected = renderConsoleLimits(limits);
  const absolute = join(ROOT, TARGET);
  const exists = existsSync(absolute);
  const actual = exists ? readFileSync(absolute, "utf-8").replace(/\r\n/g, "\n") : "";

  if (actual === expected) {
    console.log(`[OK]    ${TARGET}`);
    if (checkOnly) {
      console.log("");
      console.log("控制台限值生成物与真源零漂移。");
      return 0;
    }
    return 0;
  }

  if (checkOnly) {
    console.log(`[DRIFT] ${TARGET}`);
    console.error("");
    console.error(`生成物与真源漂移（${TARGET}）。请执行：pnpm codegen`);
    return 1;
  }

  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, expected, "utf-8");
  console.log(`[WRITE] ${TARGET}`);
  console.log("");
  console.log(
    `已按真源生成控制台限值（权重区间 ${limits.deploymentWeightMin} ~ ${limits.deploymentWeightMax}）。`,
  );
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`执行错误：${message}`);
  process.exitCode = 2;
}
