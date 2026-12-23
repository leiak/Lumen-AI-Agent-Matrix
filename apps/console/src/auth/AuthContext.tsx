/**
 * 会话上下文：登录、登出、令牌续期、认证失效。
 *
 * 真源：`docs/security/auth-security.md` §4（AS-12：平台不实现登录，
 * 用户交互式认证完全在 IdP 侧完成）。
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { OIDC_CLIENT_ID, OIDC_ISSUER } from "../config/env";
import {
  buildAuthorizeUrl,
  createPkcePair,
  DEFAULT_SCOPE,
  exchangeCodeForTokens,
  isTokenExpired,
  type OidcConfig,
  readJwtSubject,
  refreshTokens,
  type TokenSet,
} from "./oidc";
import { createSessionTokenStorage, type TokenStorage } from "./tokenStore";

const PKCE_STORAGE_KEY = "agentvisor.console.pkce";

export type AuthStatus = "loading" | "authenticated" | "anonymous";

export interface AuthContextValue {
  status: AuthStatus;
  tokens: TokenSet | null;
  /** 令牌里的 `sub`，仅用于界面显示"当前登录"。 */
  subject: string | null;
  /** 发起登录；`returnTo` 是登录成功后要回到的站内路径。 */
  readonly login: (returnTo?: string) => void;
  readonly logout: () => void;
  /** 令牌失效时由 API 客户端回调（`40002` / `40006`）。 */
  readonly expire: () => void;
  /** 当前 access token；未登录时为 `null`。 */
  readonly accessToken: () => string | null;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  children: ReactNode;
  /** 便于测试注入。 */
  storage?: TokenStorage;
  config?: OidcConfig;
  /** 便于测试注入跳转行为。 */
  navigate?: (url: string) => void;
  fetchImpl?: typeof fetch;
}

function readPkceFromStorage(): { verifier: string; state: string } | null {
  try {
    const raw = window.sessionStorage.getItem(PKCE_STORAGE_KEY);
    if (raw === null) {
      return null;
    }
    const parsed = JSON.parse(raw) as { verifier?: unknown; state?: unknown };
    if (typeof parsed.verifier !== "string" || typeof parsed.state !== "string") {
      return null;
    }
    return { verifier: parsed.verifier, state: parsed.state };
  } catch {
    return null;
  }
}

function writePkceToStorage(verifier: string, state: string): void {
  try {
    window.sessionStorage.setItem(PKCE_STORAGE_KEY, JSON.stringify({ verifier, state }));
  } catch {
    // 存不下就存不下——登录会因此失败一次，用户重试即可。
  }
}

function clearPkceFromStorage(): void {
  try {
    window.sessionStorage.removeItem(PKCE_STORAGE_KEY);
  } catch {
    // 同上。
  }
}

export function AuthProvider({
  children,
  storage = createSessionTokenStorage(),
  config = {
    issuer: OIDC_ISSUER,
    clientId: OIDC_CLIENT_ID,
    redirectUri: `${window.location.origin}/auth/callback`,
    scope: DEFAULT_SCOPE,
  },
  navigate,
  fetchImpl = globalThis.fetch.bind(globalThis),
}: AuthProviderProps): JSX.Element {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [tokens, setTokens] = useState<TokenSet | null>(null);
  const storageRef = useRef<TokenStorage>(storage);
  const configRef = useRef<OidcConfig>(config);
  const navigateRef = useRef<((url: string) => void) | undefined>(navigate);

  const go = useCallback((url: string): void => {
    const navigateFn = navigateRef.current;
    if (navigateFn !== undefined) {
      navigateFn(url);
      return;
    }
    window.location.assign(url);
  }, []);

  const applyTokens = useCallback((next: TokenSet | null): void => {
    storageRef.current.write(next);
    setTokens(next);
    setStatus(next === null ? "anonymous" : "authenticated");
  }, []);

  // 挂载时：处理回调码 → 校验已有令牌 → 必要时续期。
  useEffect(() => {
    let cancelled = false;

    const bootstrap = async (): Promise<void> => {
      const params = new URLSearchParams(window.location.search);
      const code = params.get("code");
      const state = params.get("state");

      if (code !== null && state !== null) {
        const pkce = readPkceFromStorage();
        clearPkceFromStorage();
        if (pkce === null || pkce.state !== state) {
          // state 不匹配 = 可能是 CSRF，直接拒绝。
          applyTokens(null);
          return;
        }
        try {
          const exchanged = await exchangeCodeForTokens(
            configRef.current,
            code,
            pkce.verifier,
            fetchImpl,
          );
          if (cancelled) {
            return;
          }
          applyTokens(exchanged);
          // 清掉 URL 上的 code/state，避免刷新时重复兑换。
          const clean = `${window.location.pathname}${window.location.search.replace(
            /([?&])(code|state)=[^&]*/g,
            "",
          )}${window.location.hash}`;
          window.history.replaceState({}, "", clean);
          return;
        } catch {
          if (!cancelled) {
            applyTokens(null);
          }
          return;
        }
      }

      const stored = storageRef.current.read();
      if (stored === null) {
        applyTokens(null);
        return;
      }
      if (!isTokenExpired(stored)) {
        applyTokens(stored);
        return;
      }
      if (stored.refresh_token !== undefined) {
        try {
          const renewed = await refreshTokens(configRef.current, stored.refresh_token, fetchImpl);
          if (!cancelled) {
            applyTokens(renewed);
          }
          return;
        } catch {
          if (!cancelled) {
            applyTokens(null);
          }
          return;
        }
      }
      applyTokens(null);
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [applyTokens, fetchImpl]);

  const login = useCallback(
    (returnTo?: string): void => {
      const start = async (): Promise<void> => {
        const pair = await createPkcePair();
        writePkceToStorage(pair.verifier, pair.state);
        const url = buildAuthorizeUrl(configRef.current, pair.challenge, pair.state);
        const target =
          returnTo === undefined ? url : `${url}&return_to=${encodeURIComponent(returnTo)}`;
        go(target);
      };
      void start();
    },
    [go],
  );

  const logout = useCallback((): void => {
    applyTokens(null);
  }, [applyTokens]);

  const expire = useCallback((): void => {
    applyTokens(null);
    const returnTo = `${window.location.pathname}${window.location.search}`;
    login(returnTo);
  }, [applyTokens, login]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      tokens,
      subject: readJwtSubject(tokens?.access_token),
      login,
      logout,
      expire,
      accessToken: () => tokens?.access_token ?? null,
    }),
    [status, tokens, login, logout, expire],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (value === null) {
    throw new Error("useAuth 必须在 AuthProvider 内使用");
  }
  return value;
}
