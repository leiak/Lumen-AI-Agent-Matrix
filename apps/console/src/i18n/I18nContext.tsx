/**
 * 语言上下文。
 *
 * 规则 VS-29：组件里**禁止**硬编码中文，所有文案经 `t()` 取。
 */
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";

import {
  createTranslator,
  detectLocale,
  DEFAULT_LOCALE,
  type Locale,
  type Translator,
} from "./index";

export interface I18nContextValue {
  locale: Locale;
  t: Translator;
  readonly setLocale: (locale: Locale) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);

const LOCALE_STORAGE_KEY = "agentvisor.console.locale";

function readStoredLocale(): Locale | null {
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return raw === "zh-CN" || raw === "en-US" ? raw : null;
  } catch {
    return null;
  }
}

export interface I18nProviderProps {
  children: ReactNode;
  initialLocale?: Locale;
}

export function I18nProvider({ children, initialLocale }: I18nProviderProps): JSX.Element {
  const [locale, setLocaleState] = useState<Locale>(
    () =>
      initialLocale ??
      readStoredLocale() ??
      detectLocale(typeof navigator === "undefined" ? undefined : navigator.language) ??
      DEFAULT_LOCALE,
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      t: createTranslator(locale),
      setLocale: (next: Locale) => {
        setLocaleState(next);
        try {
          window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
        } catch {
          // 存不下不影响使用。
        }
      },
    }),
    [locale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const value = useContext(I18nContext);
  if (value === null) {
    throw new Error("useI18n 必须在 I18nProvider 内使用");
  }
  return value;
}
