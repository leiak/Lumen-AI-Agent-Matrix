/**
 * 错误码跨语言代码生成器（CLI）。
 *
 * 真源：`docs/contracts/error-codes.yaml`（唯一权威定义，ADR-0008）。
 * 产出：
 *   packages/protocol/src/generated/error-codes.ts
 *   packages/sdk-python/visor_sdk/generated/error_codes.py
 *   packages/sdk-java/src/main/java/io/agentvisor/sdk/generated/ErrorCode.java
 *
 * 纯逻辑（读真源 → 校验 → 渲染）在 `tools/codegen/lib/error-codes.ts`，
 * 那里有对应的单元测试（规则 ES-40：生成脚本本身必须有测试）。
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
import {
  assertUniqueCodes,
  parseErrorCodeTable,
  renderJava,
  renderPython,
  renderTypeScript,
  type ErrorCodeTable,
} from "./lib/error-codes";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");

const SOURCE = join(ROOT, "docs", "contracts", "error-codes.yaml");

interface Target {
  readonly path: string;
  readonly render: (table: ErrorCodeTable) => string;
}

const TARGETS: readonly Target[] = [
  {
    path: join("packages", "protocol", "src", "generated", "error-codes.ts"),
    render: renderTypeScript,
  },
  {
    path: join("packages", "sdk-python", "visor_sdk", "generated", "error_codes.py"),
    render: renderPython,
  },
  {
    path: join(
      "packages",
      "sdk-java",
      "src",
      "main",
      "java",
      "io",
      "agentvisor",
      "sdk",
      "generated",
      "ErrorCode.java",
    ),
    render: renderJava,
  },
];

function main(): number {
  const checkOnly = process.argv.includes("--check");
  const table = parseErrorCodeTable(readFileSync(SOURCE, "utf-8"), SOURCE);
  assertUniqueCodes(table);

  const drift: string[] = [];
  for (const target of TARGETS) {
    const absolute = join(ROOT, target.path);
    const expected = target.render(table);
    const exists = existsSync(absolute);
    const actual = exists ? readFileSync(absolute, "utf-8") : "";
    const normalizedActual = actual.replace(/\r\n/g, "\n");
    if (normalizedActual === expected) {
      console.log(`[OK]    ${target.path}`);
      continue;
    }
    if (checkOnly) {
      drift.push(target.path);
      console.log(`[DRIFT] ${target.path}`);
    } else {
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, expected, "utf-8");
      console.log(`[WRITE] ${target.path}`);
    }
  }

  if (checkOnly) {
    if (drift.length > 0) {
      console.error("");
      console.error(`生成物与真源漂移（${drift.length} 个文件）。请执行：pnpm codegen`);
      return 1;
    }
    console.log("");
    console.log(`生成物与真源零漂移（${TARGETS.length} 个文件）。`);
    return 0;
  }

  console.log("");
  console.log(`已按真源生成 ${TARGETS.length} 个文件（码表版本 ${table.version}）。`);
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`执行错误：${message}`);
  process.exitCode = 2;
}
