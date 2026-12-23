/**
 * 国际化入口。
 *
 * 规则来源：`docs/platform/console-visual-spec.md` §10。
 *
 * - **VS-27**：枚举值不翻译。展示层经**统一映射表**（本文件的 `enum()`）
 *   查文案，组件里**不得**散落 `t("status." + value)` 这种拼接。
 * - **VS-28**：标识符（ID、trace_id、hash、枚举串）不做本地化变换。
 * - **VS-29**：文案 key 命名 `<scope>.<component>.<element>`，
 *   匹配 `^[a-z0-9]+(\.[a-z0-9]+)+$`；组件中禁止硬编码中文。
 */
import { enUS } from "./locales/en-US";
import { zhCN } from "./locales/zh-CN";

export const LOCALES = ["zh-CN", "en-US"] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "zh-CN";

export const DICTIONARIES: Readonly<Record<Locale, Record<string, string>>> = {
  "zh-CN": zhCN,
  "en-US": enUS,
};

/** 插值变量。 */
export type TranslationVars = Readonly<Record<string, string | number>>;

export interface Translator {
  /** 按 key 取文案；缺失时回落 key 本身（便于定位，不抛异常）。 */
  (key: string, vars?: TranslationVars): string;
  /**
   * 统一枚举映射表（VS-27）。
   *
   * @param namespace 枚举域，如 `runtime_status` / `status` / `type`。
   * @param value 后端返回的**原始**枚举串。
   *
   * 未知枚举值**原样返回**——新枚举上线时不该在控制台显示空白。
   */
  enum: (namespace: string, value: string) => string;
}

/**
 * 枚举映射表的 key 由 namespace 与 value 拼成，但两者都带下划线
 * （`runtime_status` / `runtime_dep`），而文案 key 规范禁止下划线（VS-C5）。
 *
 * 折中办法：**查表时**把下划线折成点（`runtime_status` → `runtime.status`），
 * 字典里的 key 按折后的形式书写。这样既满足命名规范，又能保证映射表是
 * **从枚举值推导出来的**，而不是在组件里手写一长串 key。
 */
function normalizeEnumSegment(segment: string): string {
  return segment.replace(/_/g, ".");
}

const KEY_PATTERN = /^[a-z0-9]+(\.[a-z0-9]+)+$/;

/** 校验 key 是否符合命名规范（VS-C5）。 */
export function isValidTranslationKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

function interpolate(template: string, vars?: TranslationVars): string {
  if (vars === undefined) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * 创建某个语言的翻译函数。
 */
export function createTranslator(locale: Locale): Translator {
  const dictionary = DICTIONARIES[locale];

  const translate = ((key: string, vars?: TranslationVars): string => {
    const template = dictionary[key];
    if (template === undefined) {
      return key;
    }
    return interpolate(template, vars);
  }) as Translator;

  translate.enum = (namespace: string, value: string): string => {
    const key = `enum.${normalizeEnumSegment(namespace)}.${normalizeEnumSegment(value)}`;
    const template = dictionary[key];
    return template === undefined ? value : template;
  };

  return translate;
}

/**
 * 从浏览器语言推断初始语言。
 *
 * 只做前缀匹配（`zh*` → zh-CN，其余 → en-US），不做完整区域匹配——
 * 界面只有两种语言，猜错的代价是"文案语言不对"，不是功能不可用。
 */
export function detectLocale(navigatorLanguage: string | undefined): Locale {
  const raw = (navigatorLanguage ?? "").toLowerCase();
  return raw.startsWith("zh") ? "zh-CN" : "en-US";
}
