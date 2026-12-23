/**
 * 错误码生成器的**纯逻辑**部分。
 *
 * 与 CLI（`tools/codegen/error-codes.ts`）分离的理由：CLI 依赖 `import.meta.url`
 * 定位仓库根目录，而 Jest（CommonJS）无法加载含 `import.meta` 的模块。把
 * "读真源 → 校验 → 渲染"这段纯函数拆出来，才能**对生成器本身写测试**
 * （规则 ES-40：生成脚本本身必须有测试）。
 *
 * 本模块不碰文件系统、不读 `process.argv`——所有输入都是参数。
 */

import { parse } from "yaml";

export interface ErrorCodeEntry {
  readonly code: number;
  readonly http: number;
  readonly const: string;
  readonly name_zh: string;
  readonly name_en: string;
  readonly category: string;
  readonly retryable?: boolean;
  readonly fatal?: boolean;
  readonly details?: { readonly fields?: readonly string[]; readonly required?: readonly string[] };
  readonly description?: string;
}

export interface ErrorCodeTable {
  readonly version: string;
  readonly updated_at: string;
  readonly categories: Record<string, { readonly range: string; readonly label: string }>;
  readonly codes: readonly ErrorCodeEntry[];
}

/** 生成器名字——写进文件头，供"这段代码是谁生成的"追溯。 */
export const GENERATOR = "tools/codegen/error-codes.ts";

/** 解析错误码真源；真源为空或结构不对时抛错。 */
export function parseErrorCodeTable(raw: string, source: string): ErrorCodeTable {
  const table = parse(raw) as ErrorCodeTable;
  if (!table || !Array.isArray(table.codes) || table.codes.length === 0) {
    throw new Error(`错误码真源为空或格式不对：${source}`);
  }
  return table;
}

/**
 * 校验真源本身的硬约束（ADR-0008）。
 *
 * `code → HTTP` 必须是**函数**：一个码值只能对应一个 HTTP 状态码。
 * 反向**不要求**单射——多个业务码可以共用同一个 HTTP 状态（例如都返回 400）。
 */
export function assertUniqueCodes(table: ErrorCodeTable): void {
  const byCode = new Map<number, string>();
  const byConst = new Map<string, number>();
  for (const entry of table.codes) {
    if (byCode.has(entry.code)) {
      throw new Error(`错误码重复：${entry.code}（${byCode.get(entry.code)} / ${entry.const}）`);
    }
    byCode.set(entry.code, entry.const);

    if (byConst.has(entry.const)) {
      throw new Error(`常量名重复：${entry.const}`);
    }
    byConst.set(entry.const, entry.code);
  }
}

function q(value: string): string {
  return JSON.stringify(value);
}

function banner(tool: string, version: string, updatedAt: string): string[] {
  return [
    "// " + "-".repeat(74),
    "// 本文件由代码生成器自动生成 —— **禁止手工编辑**（ES-03）。",
    `// 生成器：${GENERATOR}（${tool}）`,
    "// 真源：  docs/contracts/error-codes.yaml",
    `// 真源版本：${version}（更新于 ${updatedAt}）`,
    "// " + "-".repeat(74),
  ];
}

export function renderTypeScript(table: ErrorCodeTable): string {
  const lines: string[] = [];
  lines.push(...banner("TypeScript", table.version, table.updated_at));
  lines.push("");
  lines.push("/* eslint-disable */");
  lines.push("");
  lines.push(`export const ERROR_CODE_TABLE_VERSION = ${q(table.version)};`);
  lines.push("");
  lines.push("/** 错误码常量表：const 名 → 码值。码值一律来自真源，禁止手写。 */");
  lines.push("export const ERROR_CODES = {");
  for (const entry of table.codes) {
    lines.push(`  ${entry.const}: ${entry.code},`);
  }
  lines.push("} as const;");
  lines.push("");
  lines.push("export type ErrorCodeName = keyof typeof ERROR_CODES;");
  lines.push("export type ErrorCode = (typeof ERROR_CODES)[ErrorCodeName];");
  lines.push("");
  lines.push("export interface ErrorCodeMeta {");
  lines.push("  readonly code: number;");
  lines.push("  readonly http: number;");
  lines.push("  readonly nameEn: string;");
  lines.push("  readonly nameZh: string;");
  lines.push("  readonly category: string;");
  lines.push("  readonly retryable: boolean;");
  lines.push("  readonly fatal: boolean;");
  lines.push("  readonly description?: string;");
  lines.push("  readonly detailsFields?: readonly string[];");
  lines.push("}");
  lines.push("");
  lines.push("/** 码值 → 元数据（含 HTTP 映射）。 */");
  lines.push("export const ERROR_CODE_META: Readonly<Record<number, ErrorCodeMeta>> = {");
  for (const entry of table.codes) {
    const parts = [
      `code: ${entry.code}`,
      `http: ${entry.http}`,
      `nameEn: ${q(entry.name_en)}`,
      `nameZh: ${q(entry.name_zh)}`,
      `category: ${q(entry.category)}`,
      `retryable: ${entry.retryable === true}`,
      `fatal: ${entry.fatal === true}`,
    ];
    if (entry.description) parts.push(`description: ${q(entry.description)}`);
    if (entry.details?.fields) {
      parts.push(`detailsFields: [${entry.details.fields.map(q).join(", ")}]`);
    }
    lines.push(`  ${entry.code}: { ${parts.join(", ")} },`);
  }
  lines.push("};");
  lines.push("");
  lines.push(
    "/** 码值 → HTTP 状态码。`code → HTTP` 是函数（每个码唯一确定一个状态），同一状态可承载多个码（ADR-0008）。 */",
  );
  lines.push("export const HTTP_STATUS_BY_CODE: Readonly<Record<number, number>> = {");
  for (const entry of table.codes) {
    lines.push(`  ${entry.code}: ${entry.http},`);
  }
  lines.push("};");
  lines.push("");
  lines.push("/** 分区 → 码段标签（用于日志聚合与告警分级）。 */");
  lines.push("export const ERROR_CATEGORIES: Readonly<Record<string, string>> = {");
  for (const [key, meta] of Object.entries(table.categories)) {
    lines.push(`  ${key}: ${q(meta.label)},`);
  }
  lines.push("};");
  lines.push("");
  return lines.join("\n");
}

export function renderPython(table: ErrorCodeTable): string {
  const lines: string[] = [];
  lines.push("# " + "-".repeat(74));
  lines.push("# 本文件由代码生成器自动生成 —— **禁止手工编辑**（ES-03）。");
  lines.push(`# 生成器：${GENERATOR}（Python）`);
  lines.push("# 真源：  docs/contracts/error-codes.yaml");
  lines.push(`# 真源版本：${table.version}（更新于 ${table.updated_at}）`);
  lines.push("# " + "-".repeat(74));
  lines.push("");
  lines.push("from __future__ import annotations");
  lines.push("");
  lines.push("from enum import IntEnum");
  lines.push("from typing import Dict, Final, Optional, Tuple");
  lines.push("");
  lines.push(`ERROR_CODE_TABLE_VERSION: Final[str] = ${q(table.version)}`);
  lines.push("");
  lines.push("");
  lines.push("class ErrorCode(IntEnum):");
  lines.push('    """AgentVisor 错误码常量表（码值来自唯一真源，禁止手写）。"""');
  lines.push("");
  for (const entry of table.codes) {
    lines.push(`    ${entry.const} = ${entry.code}`);
  }
  lines.push("");
  lines.push("");
  lines.push("#: 码值 → (HTTP 状态码, 英文名, 中文名, 分区, 可重试, 致命)");
  lines.push("ERROR_CODE_META: Final[Dict[int, Tuple[int, str, str, str, bool, bool]]] = {");
  for (const entry of table.codes) {
    lines.push(
      `    ${entry.code}: (` +
        `${entry.http}, ` +
        `${q(entry.name_en)}, ` +
        `${q(entry.name_zh)}, ` +
        `${q(entry.category)}, ` +
        `${entry.retryable === true}, ` +
        `${entry.fatal === true}` +
        "),",
    );
  }
  lines.push("}");
  lines.push("");
  lines.push("");
  lines.push(
    "#: 码值 → HTTP 状态码。`code → HTTP` 是函数（每个码唯一确定一个状态），同一状态可承载多个码（ADR-0008）。",
  );
  lines.push("HTTP_STATUS_BY_CODE: Final[Dict[int, int]] = {");
  for (const entry of table.codes) {
    lines.push(`    ${entry.code}: ${entry.http},`);
  }
  lines.push("}");
  lines.push("");
  lines.push("");
  lines.push("ERROR_CATEGORIES: Final[Dict[str, str]] = {");
  for (const [key, meta] of Object.entries(table.categories)) {
    lines.push(`    ${q(key)}: ${q(meta.label)},`);
  }
  lines.push("}");
  lines.push("");
  lines.push("");
  lines.push("");
  lines.push("def http_status_for(code: int) -> Optional[int]:");
  lines.push('    """返回码值对应的 HTTP 状态码；未登记的码返回 None。"""');
  lines.push("    return HTTP_STATUS_BY_CODE.get(code)");
  lines.push("");
  return lines.join("\n");
}

export function renderJava(table: ErrorCodeTable): string {
  const lines: string[] = [];
  lines.push("/*");
  lines.push(" * " + "-".repeat(74));
  lines.push(" * 本文件由代码生成器自动生成 —— **禁止手工编辑**（ES-03）。");
  lines.push(` * 生成器：${GENERATOR}（Java）`);
  lines.push(" * 真源：  docs/contracts/error-codes.yaml");
  lines.push(` * 真源版本：${table.version}（更新于 ${table.updated_at}）`);
  lines.push(" * " + "-".repeat(74));
  lines.push(" */");
  lines.push("package io.agentvisor.sdk.generated;");
  lines.push("");
  lines.push("import java.util.Collections;");
  lines.push("import java.util.LinkedHashMap;");
  lines.push("import java.util.Map;");
  lines.push("");
  lines.push("/** AgentVisor 错误码常量表（码值来自唯一真源，禁止手写）。 */");
  lines.push("public final class ErrorCode {");
  lines.push("");
  lines.push("    private ErrorCode() {");
  lines.push("        // 工具类，禁止实例化");
  lines.push("    }");
  lines.push("");
  lines.push(`    public static final String ERROR_CODE_TABLE_VERSION = ${q(table.version)};`);
  lines.push("");
  for (const entry of table.codes) {
    lines.push(`    public static final int ${entry.const} = ${entry.code};`);
  }
  lines.push("");
  lines.push(
    "    /** 码值 → HTTP 状态码。`code → HTTP` 是函数（每个码唯一确定一个状态），同一状态可承载多个码（ADR-0008）。 */",
  );
  lines.push("    public static final Map<Integer, Integer> HTTP_STATUS_BY_CODE;");
  lines.push("");
  lines.push("    static {");
  lines.push("        Map<Integer, Integer> map = new LinkedHashMap<>();");
  for (const entry of table.codes) {
    lines.push(`        map.put(${entry.code}, ${entry.http});`);
  }
  lines.push("        HTTP_STATUS_BY_CODE = Collections.unmodifiableMap(map);");
  lines.push("    }");
  lines.push("");
  lines.push("    public static Integer httpStatusFor(int code) {");
  lines.push("        return HTTP_STATUS_BY_CODE.get(code);");
  lines.push("    }");
  lines.push("}");
  lines.push("");
  return lines.join("\n");
}
