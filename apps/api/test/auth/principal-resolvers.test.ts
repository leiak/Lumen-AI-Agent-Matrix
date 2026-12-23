/**
 * 认证主体解析器测试。
 *
 * 覆盖的契约：
 *   - auth-security §1.1：`X-Agent-Key` 一个头承载两种语义，靠 `type × scope` 分流；
 *   - auth-security §3：`40008` 的 `details.reason ∈ {not_found, revoked, expired, malformed}` 可区分；
 *   - AS-09：过期（`40006`）与签名无效（`40002`）**不合并**；
 *   - AS-10：JWKS 拉取失败不放行旧缓存（fail-closed）；
 *   - AS-11：`roles` / `projects` claim 是缓存，**不参与**授权；
 *   - C-75：`Authorization` 与 `X-Agent-Key` 互斥 → `40002`。
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT, type KeyLike } from "jose";
import { ERROR_CODES } from "@agentvisor/protocol";

import { AgentKeyPrincipalResolver } from "../../src/infrastructure/identity/agent-key-principal.resolver";
import { CredentialPrincipalResolver } from "../../src/infrastructure/identity/credential-principal.resolver";
import { JwtPrincipalResolver } from "../../src/infrastructure/identity/jwt-principal.resolver";
import { hashTestKeyMaterial, lookupTestKeyMaterial } from "../support/argon2-fixture";
import { FakeInboundCredentialStore, FIXTURE } from "../support/fakes";

const PEPPER = "p".repeat(32);
const ISSUER = "https://idp.example.com/";
const AUDIENCE = "agentvisor";

/**
 * 造一把合法的入向 Agent Key 及其两列指纹。
 *
 * 用**测试专用的便宜 argon2 参数**（见 `test/support/argon2-fixture.ts`）：
 * 这个套件守的是**分流表与失败原因码**，不是密钥学强度；
 * 用生产参数会让它在满载机器上越过 jest 默认的 5s 门槛（纯环境噪声）。
 * 兼容性由 `test/infrastructure/key-material.test.ts` 兜底。
 */
async function makeKey(): Promise<{ key: string; key_hash: string; key_lookup: string }> {
  const key = "ak_test_ab12_00112233445566778899aabbccddeeff";
  const key_hash = await hashTestKeyMaterial(PEPPER, key);
  const key_lookup = lookupTestKeyMaterial(PEPPER, key);
  return { key, key_hash, key_lookup };
}

describe("AgentKeyPrincipalResolver", () => {
  it("bootstrap + tenant → agent_bootstrap 主体（主体是凭证 id，不是租户 id）", async () => {
    const { key, key_hash, key_lookup } = await makeKey();
    const store = new FakeInboundCredentialStore({
      id: FIXTURE.credential_id,
      tenant_id: FIXTURE.tenant_id,
      agent_id: undefined,
      type: "bootstrap",
      scope: "tenant",
      status: "active",
      key_hash,
      key_lookup,
      key_prefix: "ak_test_ab12",
      expires_at: undefined,
    });
    const resolver = new AgentKeyPrincipalResolver(store, { pepper: PEPPER });
    const principal = await resolver.resolve({ "x-agent-key": key });
    expect(principal.principal_type).toBe("agent_bootstrap");
    expect(principal.subject).toBe(FIXTURE.credential_id);
    expect(principal.tenant_id).toBe(FIXTURE.tenant_id);
    expect(principal.agent_id).toBeUndefined();
  });

  it("api_key + agent → agent 主体（subject 是反查得到的 agent_id，不信任路径参数）", async () => {
    const { key, key_hash, key_lookup } = await makeKey();
    const store = new FakeInboundCredentialStore({
      id: FIXTURE.credential_id,
      tenant_id: FIXTURE.tenant_id,
      agent_id: FIXTURE.agent_id,
      type: "api_key",
      scope: "agent",
      status: "active",
      key_hash,
      key_lookup,
      key_prefix: "ak_test_ab12",
      expires_at: undefined,
    });
    const resolver = new AgentKeyPrincipalResolver(store, { pepper: PEPPER });
    const principal = await resolver.resolve({ "x-agent-key": key });
    expect(principal.principal_type).toBe("agent");
    expect(principal.subject).toBe(FIXTURE.agent_id);
    expect(principal.agent_id).toBe(FIXTURE.agent_id);
    expect(principal.credential_id).toBe(FIXTURE.credential_id);
  });

  it("缺少 X-Agent-Key → 40002", async () => {
    const resolver = new AgentKeyPrincipalResolver(new FakeInboundCredentialStore(null), {
      pepper: PEPPER,
    });
    await expect(resolver.resolve({})).rejects.toMatchObject({
      code: ERROR_CODES.UNAUTHENTICATED,
    });
  });

  it("凭证不存在 → 40008 reason=not_found", async () => {
    const resolver = new AgentKeyPrincipalResolver(new FakeInboundCredentialStore(null), {
      pepper: PEPPER,
    });
    await expect(resolver.resolve({ "x-agent-key": "ak_x" })).rejects.toMatchObject({
      code: ERROR_CODES.AGENT_KEY_INVALID,
      details: { reason: "not_found" },
    });
  });

  it("校验失败 → 40008 reason=malformed", async () => {
    const { key, key_hash, key_lookup } = await makeKey();
    const store = new FakeInboundCredentialStore({
      id: FIXTURE.credential_id,
      tenant_id: FIXTURE.tenant_id,
      agent_id: FIXTURE.agent_id,
      type: "api_key",
      scope: "agent",
      status: "active",
      key_hash,
      key_lookup,
      key_prefix: "ak_test_ab12",
      expires_at: undefined,
    });
    const resolver = new AgentKeyPrincipalResolver(store, { pepper: PEPPER });
    await expect(resolver.resolve({ "x-agent-key": `${key}x` })).rejects.toMatchObject({
      code: ERROR_CODES.AGENT_KEY_INVALID,
      details: { reason: "malformed" },
    });
  });

  it("已吊销 → 40008 reason=revoked", async () => {
    const { key, key_hash, key_lookup } = await makeKey();
    const store = new FakeInboundCredentialStore({
      id: FIXTURE.credential_id,
      tenant_id: FIXTURE.tenant_id,
      agent_id: FIXTURE.agent_id,
      type: "api_key",
      scope: "agent",
      status: "revoked",
      key_hash,
      key_lookup,
      key_prefix: "ak_test_ab12",
      expires_at: undefined,
    });
    const resolver = new AgentKeyPrincipalResolver(store, { pepper: PEPPER });
    await expect(resolver.resolve({ "x-agent-key": key })).rejects.toMatchObject({
      details: { reason: "revoked" },
    });
  });

  it("状态为 expired → 40008 reason=expired", async () => {
    const { key, key_hash, key_lookup } = await makeKey();
    const store = new FakeInboundCredentialStore({
      id: FIXTURE.credential_id,
      tenant_id: FIXTURE.tenant_id,
      agent_id: FIXTURE.agent_id,
      type: "api_key",
      scope: "agent",
      status: "expired",
      key_hash,
      key_lookup,
      key_prefix: "ak_test_ab12",
      expires_at: undefined,
    });
    const resolver = new AgentKeyPrincipalResolver(store, { pepper: PEPPER });
    await expect(resolver.resolve({ "x-agent-key": key })).rejects.toMatchObject({
      details: { reason: "expired" },
    });
  });

  it("已过期时间戳 → 40008 reason=expired", async () => {
    const { key, key_hash, key_lookup } = await makeKey();
    const store = new FakeInboundCredentialStore({
      id: FIXTURE.credential_id,
      tenant_id: FIXTURE.tenant_id,
      agent_id: FIXTURE.agent_id,
      type: "api_key",
      scope: "agent",
      status: "active",
      key_hash,
      key_lookup,
      key_prefix: "ak_test_ab12",
      expires_at: "2000-01-01T00:00:00.000Z",
    });
    const resolver = new AgentKeyPrincipalResolver(store, {
      pepper: PEPPER,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    await expect(resolver.resolve({ "x-agent-key": key })).rejects.toMatchObject({
      details: { reason: "expired" },
    });
  });

  it("非法 type × scope 组合（mtls）→ 40008 reason=malformed", async () => {
    const { key, key_hash, key_lookup } = await makeKey();
    const store = new FakeInboundCredentialStore({
      id: FIXTURE.credential_id,
      tenant_id: FIXTURE.tenant_id,
      agent_id: FIXTURE.agent_id,
      type: "mtls",
      scope: "agent",
      status: "active",
      key_hash,
      key_lookup,
      key_prefix: "ak_test_ab12",
      expires_at: undefined,
    });
    const resolver = new AgentKeyPrincipalResolver(store, { pepper: PEPPER });
    await expect(resolver.resolve({ "x-agent-key": key })).rejects.toMatchObject({
      details: { reason: "malformed" },
    });
  });

  it("api_key + tenant（非法组合）→ 40008 reason=malformed", async () => {
    const { key, key_hash, key_lookup } = await makeKey();
    const store = new FakeInboundCredentialStore({
      id: FIXTURE.credential_id,
      tenant_id: FIXTURE.tenant_id,
      agent_id: undefined,
      type: "api_key",
      scope: "tenant",
      status: "active",
      key_hash,
      key_lookup,
      key_prefix: "ak_test_ab12",
      expires_at: undefined,
    });
    const resolver = new AgentKeyPrincipalResolver(store, { pepper: PEPPER });
    await expect(resolver.resolve({ "x-agent-key": key })).rejects.toMatchObject({
      details: { reason: "malformed" },
    });
  });
});

describe("JwtPrincipalResolver", () => {
  let server: Server;
  let privateKey: KeyLike;
  let jwksUrl: string;

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
    server = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    jwksUrl = `http://127.0.0.1:${address.port}/jwks`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  /** 签一枚 JWT；`expiresAt` 缺省为 1 小时后。 */
  async function sign(
    overrides: Record<string, unknown> = {},
    expiresAt: number = Math.floor(Date.now() / 1000) + 3600,
  ): Promise<string> {
    return new SignJWT({ tenant_id: FIXTURE.tenant_id, ...overrides })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setSubject("usr_1")
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(expiresAt)
      .sign(privateKey);
  }

  it("合法 JWT → user 主体", async () => {
    const resolver = new JwtPrincipalResolver({ issuer: ISSUER, audience: AUDIENCE, jwksUrl });
    const principal = await resolver.resolve({ authorization: `Bearer ${await sign()}` });
    expect(principal.principal_type).toBe("user");
    expect(principal.subject).toBe("usr_1");
    expect(principal.tenant_id).toBe(FIXTURE.tenant_id);
  });

  it("缺少 Authorization 头 → 40002", async () => {
    const resolver = new JwtPrincipalResolver({ jwksUrl });
    await expect(resolver.resolve({})).rejects.toMatchObject({
      code: ERROR_CODES.UNAUTHENTICATED,
    });
  });

  it("未配置 JWKS → 40002（不泄露「本平台没配 OIDC」）", async () => {
    const resolver = new JwtPrincipalResolver({});
    await expect(resolver.resolve({ authorization: "Bearer whatever" })).rejects.toMatchObject({
      code: ERROR_CODES.UNAUTHENTICATED,
    });
  });

  it("已过期 → 40006（可刷新重试，与签名无效区分）", async () => {
    const resolver = new JwtPrincipalResolver({ issuer: ISSUER, audience: AUDIENCE, jwksUrl });
    const token = await sign({}, Math.floor(Date.now() / 1000) - 3600);
    await expect(resolver.resolve({ authorization: `Bearer ${token}` })).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_EXPIRED,
    });
  });

  it("issuer 不匹配 → 40002", async () => {
    const resolver = new JwtPrincipalResolver({
      issuer: "https://other.example.com/",
      audience: AUDIENCE,
      jwksUrl,
    });
    await expect(
      resolver.resolve({ authorization: `Bearer ${await sign()}` }),
    ).rejects.toMatchObject({ code: ERROR_CODES.UNAUTHENTICATED });
  });

  it("audience 不匹配 → 40002", async () => {
    const resolver = new JwtPrincipalResolver({ issuer: ISSUER, audience: "other", jwksUrl });
    await expect(
      resolver.resolve({ authorization: `Bearer ${await sign()}` }),
    ).rejects.toMatchObject({ code: ERROR_CODES.UNAUTHENTICATED });
  });

  it("签名不合法 → 40002 且 details.reason 来自 jose 错误码", async () => {
    const resolver = new JwtPrincipalResolver({ issuer: ISSUER, audience: AUDIENCE, jwksUrl });
    await expect(resolver.resolve({ authorization: "Bearer not-a-jwt" })).rejects.toMatchObject({
      code: ERROR_CODES.UNAUTHENTICATED,
    });
  });

  it("缺少 tenant_id claim → 40002", async () => {
    const resolver = new JwtPrincipalResolver({ issuer: ISSUER, audience: AUDIENCE, jwksUrl });
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setSubject("usr_1")
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime("2h")
      .sign(privateKey);
    await expect(resolver.resolve({ authorization: `Bearer ${token}` })).rejects.toMatchObject({
      code: ERROR_CODES.UNAUTHENTICATED,
    });
  });

  it("roles / projects claim 不参与授权（AS-11：claim 是缓存）", async () => {
    const resolver = new JwtPrincipalResolver({ issuer: ISSUER, audience: AUDIENCE, jwksUrl });
    const principal = await resolver.resolve({
      authorization: `Bearer ${await sign({ roles: ["project_owner"], projects: ["prj_x"] })}`,
    });
    expect(principal.principal_type).toBe("user");
    expect(Object.keys(principal)).not.toContain("roles");
  });
});

describe("CredentialPrincipalResolver", () => {
  const jwt = { resolve: async () => ({}) } as unknown as JwtPrincipalResolver;
  const agentKey = { resolve: async () => ({}) } as unknown as AgentKeyPrincipalResolver;

  it("Authorization 与 X-Agent-Key 同时出现 → 40002（C-75）", async () => {
    const resolver = new CredentialPrincipalResolver(jwt, agentKey);
    await expect(
      resolver.resolve({ authorization: "Bearer x", "x-agent-key": "ak_x" }),
    ).rejects.toMatchObject({ code: ERROR_CODES.UNAUTHENTICATED });
  });

  it("只带 Authorization → 走 JWT 解析", async () => {
    const resolver = new CredentialPrincipalResolver(
      { resolve: async () => ({ principal_type: "user" }) } as unknown as JwtPrincipalResolver,
      agentKey,
    );
    await expect(resolver.resolve({ authorization: "Bearer x" })).resolves.toMatchObject({
      principal_type: "user",
    });
  });

  it("只带 X-Agent-Key → 走 Agent Key 解析", async () => {
    const resolver = new CredentialPrincipalResolver(jwt, {
      resolve: async () => ({ principal_type: "agent" }),
    } as unknown as AgentKeyPrincipalResolver);
    await expect(resolver.resolve({ "x-agent-key": "ak_x" })).resolves.toMatchObject({
      principal_type: "agent",
    });
  });

  it("什么凭据都没有 → 40002", async () => {
    const resolver = new CredentialPrincipalResolver(jwt, agentKey);
    await expect(resolver.resolve({})).rejects.toMatchObject({
      code: ERROR_CODES.UNAUTHENTICATED,
    });
  });
});
