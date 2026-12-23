/**
 * OIDC（Keycloak）授权码 + PKCE 流程。
 *
 * ## 为什么是授权码而不是密码直授
 *
 * 本地 realm 同时开了 `standardFlowEnabled` 与 `directAccessGrantsEnabled`
 * （`deploy/compose/keycloak/agentvisor-realm.json`），但后者（`grant_type=password`）
 * 只是**给本地脚本用的**（`tools/contract-check/check_demo_flow.py` 就是这么拿令牌的）。
 * 浏览器控制台走密码直授等于把用户口令交给前端代码——那是生产环境绝不能有的形态。
 * 授权码 + PKCE 走标准流程，客户端拿不到口令，Keycloak 也只回 code。
 *
 * ## 平台侧不实现登录（AS-12）
 *
 * 平台没有 `/login`、没有 token 端点（`apps/api/src/interface/**` 全量确认）。
 * 浏览器必须**自己**去 IdP 要令牌，再把 access token 放进
 * `Authorization: Bearer <JWT>` 头——平台不读 Cookie（U-13）。
 */
import { ApiError } from "../api/envelope";
import { ERROR_CODES } from "@agentvisor/protocol";

export interface OidcConfig {
  /** 例如 `http://localhost:8081/realms/agentvisor`。 */
  issuer: string;
  /** 公共客户端 ID：`agentvisor-console`。 */
  clientId: string;
  /** 回调地址，必须落在 realm 注册的 `redirectUris` 里。 */
  redirectUri: string;
  scope: string;
}

export const DEFAULT_SCOPE = "openid profile email";

export interface TokenSet {
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly id_token?: string;
  /** 过期时刻（epoch 毫秒）。 */
  readonly expires_at: number;
}

export interface OidcEndpoints {
  readonly authorize: string;
  readonly token: string;
}

/** 从 issuer 推导授权与令牌端点。 */
export function oidcEndpoints(issuer: string): OidcEndpoints {
  const base = issuer.replace(/\/+$/, "");
  return {
    authorize: `${base}/protocol/openid-connect/auth`,
    token: `${base}/protocol/openid-connect/token`,
  };
}

/** 授权码 + PKCE 的一次性上下文。 */
export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
  readonly state: string;
}

function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  let binary = "";
  for (const byte of new Uint8Array(digest)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * 生成 PKCE 三件套（verifier / challenge / state）。
 *
 * `state` 是 CSRF 防护：回调时必须与发起登录时存下的值一致。
 */
export async function createPkcePair(): Promise<PkcePair> {
  const verifier = randomBase64Url(32);
  const challenge = await sha256Base64Url(verifier);
  return { verifier, challenge, state: randomBase64Url(16) };
}

/** 构造授权跳转地址。 */
export function buildAuthorizeUrl(config: OidcConfig, challenge: string, state: string): string {
  const { authorize } = oidcEndpoints(config.issuer);
  const search = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: config.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${authorize}?${search.toString()}`;
}

interface TokenEndpointResponse {
  readonly access_token?: string;
  readonly refresh_token?: string;
  readonly id_token?: string;
  readonly expires_in?: number;
  readonly error?: string;
  readonly error_description?: string;
}

async function postTokenRequest(
  tokenUrl: string,
  body: URLSearchParams,
  fetchImpl: typeof fetch,
): Promise<TokenSet> {
  let response: Response;
  try {
    response = await fetchImpl(tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
    });
  } catch {
    // 网络层失败没有 `trace_id`（请求根本没发出去），只能给一个依赖不可用的码。
    // 原始异常不带进 `details`——前端的错误详情一律不外泄（CV-04）。
    throw new ApiError({
      code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
      message: "无法连接身份服务（IdP）",
      kind: "network",
    });
  }
  const text = await response.text();
  let payload: TokenEndpointResponse = {};
  try {
    payload = JSON.parse(text) as TokenEndpointResponse;
  } catch {
    payload = {};
  }
  if (!response.ok || payload.access_token === undefined) {
    throw new ApiError({
      code: ERROR_CODES.UNAUTHENTICATED,
      message:
        payload.error_description ??
        payload.error ??
        `身份服务拒绝了登录请求（HTTP ${response.status}）`,
      httpStatus: response.status,
      kind: "api",
    });
  }
  const expiresIn = payload.expires_in ?? 1800;
  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    id_token: payload.id_token,
    expires_at: Date.now() + expiresIn * 1000,
  };
}

/** 用授权码换令牌。 */
export async function exchangeCodeForTokens(
  config: OidcConfig,
  code: string,
  verifier: string,
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<TokenSet> {
  const { token } = oidcEndpoints(config.issuer);
  return postTokenRequest(
    token,
    new URLSearchParams({
      grant_type: "authorization_code",
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      code,
      code_verifier: verifier,
    }),
    fetchImpl,
  );
}

/** 用 refresh token 换新令牌。 */
export async function refreshTokens(
  config: OidcConfig,
  refreshToken: string,
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<TokenSet> {
  const { token } = oidcEndpoints(config.issuer);
  return postTokenRequest(
    token,
    new URLSearchParams({
      grant_type: "refresh_token",
      client_id: config.clientId,
      refresh_token: refreshToken,
    }),
    fetchImpl,
  );
}

/**
 * 令牌是否已过期。
 *
 * 提前 30 秒判定——网络往返 + 时钟漂移都可能让一个"刚好没过期"的令牌
 * 在到达服务端时已经过期。
 */
export function isTokenExpired(tokens: TokenSet | null, now: number = Date.now()): boolean {
  if (tokens === null) {
    return true;
  }
  return tokens.expires_at - 30_000 <= now;
}

/**
 * 从 JWT 里读 `sub`（只用于界面显示"当前登录"）。
 *
 * **不验签**——这里只是把一个已经由服务端验过签的令牌里的展示字段读出来，
 * 不做任何授权判断。真正的授权判定永远在服务端。
 */
export function readJwtSubject(token: string | undefined): string | null {
  if (token === undefined || token === "") {
    return null;
  }
  const segments = token.split(".");
  const payloadSegment = segments[1];
  if (payloadSegment === undefined) {
    return null;
  }
  try {
    const padded = payloadSegment.replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(padded.padEnd(padded.length + ((4 - (padded.length % 4)) % 4), "="));
    const payload = JSON.parse(json) as { sub?: unknown };
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}
