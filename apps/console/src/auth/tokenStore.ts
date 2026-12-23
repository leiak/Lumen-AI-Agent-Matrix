/**
 * 令牌存储。
 *
 * ## 为什么是 sessionStorage 而不是 localStorage
 *
 * access token 是**凭据**。放 `localStorage` 意味着它会一直留在磁盘上，
 * 关掉浏览器也在——XSS 一旦得手，攻击者能直接读走。
 * `sessionStorage` 随标签页关闭而销毁，风险面小得多。
 * 代价是"关掉浏览器再回来要重新登录"——对内部控制台完全可以接受。
 *
 * 存储不可用时（隐私模式、`sessionStorage` 被禁）退回内存存储：
 * 功能降级（刷新要重新登录），但**不崩**。
 */
import type { TokenSet } from "./oidc";

const STORAGE_KEY = "agentvisor.console.tokens";

export interface TokenStorage {
  read(): TokenSet | null;
  write(tokens: TokenSet | null): void;
}

function parse(raw: string | null): TokenSet | null {
  if (raw === null || raw === "") {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<TokenSet>;
    if (typeof parsed.access_token !== "string" || typeof parsed.expires_at !== "number") {
      return null;
    }
    return parsed as TokenSet;
  } catch {
    return null;
  }
}

export function createMemoryTokenStorage(): TokenStorage {
  let current: TokenSet | null = null;
  return {
    read: () => current,
    write: (tokens) => {
      current = tokens;
    },
  };
}

export function createSessionTokenStorage(): TokenStorage {
  const fallback = createMemoryTokenStorage();
  const safeSession = (): Storage | null => {
    try {
      return window.sessionStorage;
    } catch {
      return null;
    }
  };
  return {
    read: () => {
      const storage = safeSession();
      if (storage === null) {
        return fallback.read();
      }
      return parse(storage.getItem(STORAGE_KEY));
    },
    write: (tokens) => {
      const storage = safeSession();
      if (storage === null) {
        fallback.write(tokens);
        return;
      }
      try {
        if (tokens === null) {
          storage.removeItem(STORAGE_KEY);
        } else {
          storage.setItem(STORAGE_KEY, JSON.stringify(tokens));
        }
      } catch {
        fallback.write(tokens);
      }
    },
  };
}
