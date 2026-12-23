/**
 * 生成物零漂移的单元测试（规则 ES-40 + CI-06）。
 *
 * `pnpm codegen:check` 是 CI 里的门禁；这条用例把同一件事前移到**单元测试**：
 * 改了生成器却忘了重新生成产物，这里立刻红。
 *
 * 注意它读的是仓库里的**真源**（`docs/contracts/`）与**产物**（各语言 SDK 的
 * generated 目录），因此它同时也在守护"真源 → 产物"这条链路没被绕过。
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  assertUniqueCodes,
  parseErrorCodeTable,
  renderJava,
  renderPython,
  renderTypeScript,
  type ErrorCodeTable,
} from "../lib/error-codes";
import { renderManifestSchema, type JsonSchema } from "../lib/manifest-schema";
import { parseConsoleLimits, renderConsoleLimits } from "../lib/console-limits";

const ROOT = resolve(__dirname, "../../..");

function read(relative: string): string {
  return readFileSync(join(ROOT, relative), "utf-8").replace(/\r\n/g, "\n");
}

describe("错误码生成物与真源一致", () => {
  const table: ErrorCodeTable = parseErrorCodeTable(
    read(join("docs", "contracts", "error-codes.yaml")),
    "docs/contracts/error-codes.yaml",
  );

  it("真源自身通过唯一性校验", () => {
    expect(() => assertUniqueCodes(table)).not.toThrow();
  });

  it("TypeScript 产物零漂移", () => {
    const expected = renderTypeScript(table);
    expect(read(join("packages", "protocol", "src", "generated", "error-codes.ts"))).toBe(expected);
  });

  it("Python 产物零漂移", () => {
    const expected = renderPython(table);
    expect(read(join("packages", "sdk-python", "visor_sdk", "generated", "error_codes.py"))).toBe(
      expected,
    );
  });

  it("Java 产物零漂移", () => {
    const expected = renderJava(table);
    expect(
      read(
        join(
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
      ),
    ).toBe(expected);
  });
});

describe("Manifest Schema 产物与真源一致", () => {
  it("TypeScript 产物零漂移", () => {
    const schema = JSON.parse(
      read(join("docs", "contracts", "agent-manifest.schema.json")),
    ) as JsonSchema;
    const expected = renderManifestSchema(schema);
    expect(read(join("packages", "protocol", "src", "generated", "manifest-schema.ts"))).toBe(
      expected,
    );
  });
});

describe("控制台限值产物与真源一致", () => {
  it("TypeScript 产物零漂移（CV-11：权重范围必须来自 schema）", () => {
    const limits = parseConsoleLimits(
      read(join("docs", "contracts", "openapi.yaml")),
      "docs/contracts/openapi.yaml",
    );
    const expected = renderConsoleLimits(limits);
    expect(read(join("apps", "console", "src", "generated", "limits.ts"))).toBe(expected);
  });
});
