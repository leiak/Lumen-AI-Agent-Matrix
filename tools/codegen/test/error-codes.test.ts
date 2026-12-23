/**
 * 错误码生成器的单元测试（规则 ES-40：生成脚本本身必须有测试）。
 *
 * 被测对象是 `tools/codegen/lib/error-codes.ts` 里的纯函数：
 * 读真源 → 校验 → 渲染成三种语言的常量表。
 *
 * 这些用例守住三条底线：
 *   ① 真源结构不对 → 生成器必须**失败**，而不是产出一份坏文件；
 *   ② `code → HTTP` 是函数（ADR-0008）：同一个码不能出现两次；
 *   ③ 三种语言的产物里，码值、HTTP 状态、版本号必须与真源逐项一致。
 */

import {
  GENERATOR,
  assertUniqueCodes,
  parseErrorCodeTable,
  renderJava,
  renderPython,
  renderTypeScript,
  type ErrorCodeTable,
} from "../lib/error-codes";

const SOURCE = "docs/contracts/error-codes.yaml";

/** 一份最小可用的真源（与真源文件同构，但足够小，便于断言）。 */
const MINIMAL_YAML = `
version: "9.9.9"
updated_at: "2026-01-01"
categories:
  auth:
    range: "4xxxx"
    label: "认证与授权"
codes:
  - code: 40001
    http: 401
    const: UNAUTHORIZED
    name_zh: 未认证
    name_en: Unauthorized
    category: auth
    retryable: false
    fatal: true
  - code: 40002
    http: 403
    const: FORBIDDEN
    name_zh: 无权限
    name_en: Forbidden
    category: auth
    retryable: false
    fatal: true
`;

function table(): ErrorCodeTable {
  return parseErrorCodeTable(MINIMAL_YAML, SOURCE);
}

describe("parseErrorCodeTable", () => {
  it("解析出版本、分类与码列表", () => {
    const parsed = table();
    expect(parsed.version).toBe("9.9.9");
    expect(parsed.updated_at).toBe("2026-01-01");
    expect(Object.keys(parsed.categories)).toEqual(["auth"]);
    expect(parsed.codes).toHaveLength(2);
    expect(parsed.codes[0]?.code).toBe(40001);
    expect(parsed.codes[1]?.const).toBe("FORBIDDEN");
  });

  it("真源为空时抛错，并指明是哪个文件", () => {
    expect(() => parseErrorCodeTable("", SOURCE)).toThrow(/错误码真源为空或格式不对/);
    expect(() => parseErrorCodeTable("", SOURCE)).toThrow(SOURCE);
  });

  it("codes 不是数组时抛错", () => {
    expect(() => parseErrorCodeTable("version: '1'\ncodes: 42\n", SOURCE)).toThrow(
      /错误码真源为空或格式不对/,
    );
  });

  it("codes 为空数组时抛错（真源不允许没有码）", () => {
    expect(() => parseErrorCodeTable("version: '1'\ncodes: []\n", SOURCE)).toThrow(
      /错误码真源为空或格式不对/,
    );
  });
});

describe("assertUniqueCodes", () => {
  it("唯一码表通过校验", () => {
    expect(() => assertUniqueCodes(table())).not.toThrow();
  });

  it("码值重复时抛错", () => {
    const duplicated: ErrorCodeTable = {
      ...table(),
      codes: [{ ...table().codes[0]! }, { ...table().codes[0]!, const: "OTHER" }],
    };
    expect(() => assertUniqueCodes(duplicated)).toThrow(/错误码重复：40001/);
  });

  it("常量名重复时抛错", () => {
    const duplicated: ErrorCodeTable = {
      ...table(),
      codes: [
        { ...table().codes[0]! },
        { ...table().codes[1]!, code: 40099, const: table().codes[0]!.const },
      ],
    };
    expect(() => assertUniqueCodes(duplicated)).toThrow(/常量名重复/);
  });

  it("同一 HTTP 状态承载多个码是允许的（code → HTTP 是函数，不是双射）", () => {
    const shared: ErrorCodeTable = {
      ...table(),
      codes: [{ ...table().codes[0]! }, { ...table().codes[1]!, code: 40003, http: 401 }],
    };
    expect(() => assertUniqueCodes(shared)).not.toThrow();
  });
});

describe("renderTypeScript", () => {
  const output = renderTypeScript(table());

  it("带生成器与真源标注的抬头（禁止手工编辑）", () => {
    expect(output).toContain("禁止手工编辑");
    expect(output).toContain(GENERATOR);
    expect(output).toContain("docs/contracts/error-codes.yaml");
  });

  it("导出码值常量表，码值与真源一致", () => {
    expect(output).toContain("export const ERROR_CODES = {");
    expect(output).toContain("UNAUTHORIZED: 40001,");
    expect(output).toContain("FORBIDDEN: 40002,");
    expect(output).toContain('export const ERROR_CODE_TABLE_VERSION = "9.9.9";');
  });

  it("导出码值 → HTTP 状态映射，且每码一行", () => {
    expect(output).toContain("export const HTTP_STATUS_BY_CODE");
    expect(output).toContain("40001: 401,");
    expect(output).toContain("40002: 403,");
  });

  it("导出码值 → 元数据，含中文名与分区", () => {
    expect(output).toContain("export const ERROR_CODE_META");
    expect(output).toContain('nameZh: "未认证"');
    expect(output).toContain('category: "auth"');
    expect(output).toContain("retryable: false");
    expect(output).toContain("fatal: true");
  });

  it("导出分区标签表", () => {
    expect(output).toContain("export const ERROR_CATEGORIES");
    expect(output).toContain('auth: "认证与授权"');
  });
});

describe("renderPython", () => {
  const output = renderPython(table());

  it("带真源标注的抬头", () => {
    expect(output).toContain("禁止手工编辑");
    expect(output).toContain("docs/contracts/error-codes.yaml");
    expect(output).toContain('ERROR_CODE_TABLE_VERSION: Final[str] = "9.9.9"');
  });

  it("生成 IntEnum 常量类", () => {
    expect(output).toContain("class ErrorCode(IntEnum):");
    expect(output).toContain("    UNAUTHORIZED = 40001");
    expect(output).toContain("    FORBIDDEN = 40002");
  });

  it("生成码值 → HTTP 状态映射与查询函数", () => {
    expect(output).toContain("HTTP_STATUS_BY_CODE: Final[Dict[int, int]] = {");
    expect(output).toContain("    40001: 401,");
    expect(output).toContain("def http_status_for(code: int) -> Optional[int]:");
  });

  it("字典字面量内的缩进统一为 4 空格（与 ERROR_CODE_META 一致）", () => {
    expect(output).toContain("\n    40002: 403,");
    expect(output).not.toContain("\n  40002: 403,");
  });

  it("生成分区标签表", () => {
    expect(output).toContain("ERROR_CATEGORIES: Final[Dict[str, str]] = {");
    expect(output).toContain('    "auth": "认证与授权",');
  });
});

describe("renderJava", () => {
  const output = renderJava(table());

  it("带真源标注的抬头与包声明", () => {
    expect(output).toContain("禁止手工编辑");
    expect(output).toContain("package io.agentvisor.sdk.generated;");
  });

  it("生成常量字段与版本字段", () => {
    expect(output).toContain("public static final int UNAUTHORIZED = 40001;");
    expect(output).toContain("public static final int FORBIDDEN = 40002;");
    expect(output).toContain('public static final String ERROR_CODE_TABLE_VERSION = "9.9.9";');
  });

  it("生成不可变的码值 → HTTP 状态映射与查询方法", () => {
    expect(output).toContain("public static final Map<Integer, Integer> HTTP_STATUS_BY_CODE;");
    expect(output).toContain("map.put(40001, 401);");
    expect(output).toContain("Collections.unmodifiableMap(map)");
    expect(output).toContain("public static Integer httpStatusFor(int code)");
  });
});

describe("三种语言的产物互相一致", () => {
  it("同一个码在三种语言里指向同一个 HTTP 状态", () => {
    const parsed = table();
    const ts = renderTypeScript(parsed);
    const py = renderPython(parsed);
    const java = renderJava(parsed);
    for (const entry of parsed.codes) {
      expect(ts).toContain(`${entry.code}: ${entry.http},`);
      expect(py).toContain(`    ${entry.code}: ${entry.http},`);
      expect(java).toContain(`map.put(${entry.code}, ${entry.http});`);
    }
  });
});
