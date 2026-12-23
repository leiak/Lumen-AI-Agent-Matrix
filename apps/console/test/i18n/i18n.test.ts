/**
 * 国际化层的断言。
 *
 * 规则来自 `docs/platform/console-visual-spec.md` §10：
 *   - VS-27：**枚举值不翻译**，展示层经**统一映射表**查文案，不得在组件里散落拼接 key；
 *   - VS-29：文案 key 必须匹配 `^[a-z0-9]+(\.[a-z0-9]+)+$`，组件中禁止硬编码中文；
 *   - VS-C5：全部 key 匹配命名规范。
 */
import { describe, expect, it } from "vitest";

import { DICTIONARIES, LOCALES, createTranslator } from "../../src/i18n";

describe("i18n 资源", () => {
  it("支持 zh-CN 与 en-US 两种语言", () => {
    expect(LOCALES).toEqual(["zh-CN", "en-US"]);
  });

  it("两种语言的 key 集合完全一致", () => {
    const zhKeys = Object.keys(DICTIONARIES["zh-CN"]).sort();
    const enKeys = Object.keys(DICTIONARIES["en-US"]).sort();
    expect(zhKeys).toEqual(enKeys);
    expect(zhKeys.length).toBeGreaterThan(0);
  });

  it("全部 key 匹配命名规范 `^[a-z0-9]+(\\.[a-z0-9]+)+$`（VS-C5）", () => {
    for (const locale of LOCALES) {
      for (const key of Object.keys(DICTIONARIES[locale])) {
        expect(key, `${locale} 的 key ${key} 不符合命名规范`).toMatch(/^[a-z0-9]+(\.[a-z0-9]+)+$/);
      }
    }
  });

  it("任何语言下都没有空文案", () => {
    for (const locale of LOCALES) {
      for (const [key, value] of Object.entries(DICTIONARIES[locale])) {
        expect(value.trim(), `${locale} 的 ${key} 是空文案`).not.toBe("");
      }
    }
  });
});

describe("createTranslator", () => {
  it("按语言返回对应文案", () => {
    const zh = createTranslator("zh-CN");
    const en = createTranslator("en-US");
    expect(zh("common.retry")).toBe("重试");
    expect(en("common.retry")).toBe("Retry");
  });

  it("缺失 key 回落到 key 本身（不抛异常，便于定位）", () => {
    expect(createTranslator("zh-CN")("does.not.exist")).toBe("does.not.exist");
  });

  it("支持 {name} 形式的插值", () => {
    expect(createTranslator("en-US")("agent.list.total", { count: 12 })).toContain("12");
  });

  it("枚举文案走统一映射表（VS-27）", () => {
    expect(createTranslator("zh-CN").enum("runtime_status", "online")).toBe("在线");
    expect(createTranslator("en-US").enum("runtime_status", "online")).toBe("online");
  });

  it("枚举值未知时原样返回（不吞掉新枚举）", () => {
    expect(createTranslator("zh-CN").enum("runtime_status", "brand_new")).toBe("brand_new");
  });
});
