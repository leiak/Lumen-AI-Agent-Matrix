/**
 * 出向凭证生命周期用例测试（应用层）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `createCredential` / `rotateCredential` /
 *     `revokeCredential` / `listCredentials`；
 *   - `docs/security/secrets-config.md` §4.2（信封加密）、§4.3（两张凭证表）、§5（轮换）；
 *   - `docs/security/auth-security.md` §8（轮换与双活窗口）、§9（明文可见边界）；
 *   - `docs/platform/audit-events.md` §5（动作枚举）、§6（`credential.*` 的 detail 允许键）。
 *
 * 用例编号：TC-CRED-OUT-APP-1 ~ TC-CRED-OUT-APP-6。
 * TC-CRED-OUT-APP-7（列表）**已废弃**——列表改走跨方向的凭证目录，
 * 替代编号 TC-CRED-DIR-APP-1（CT-18：编号保留不回收）。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  CreateOutboundCredentialUseCase,
  RevokeOutboundCredentialUseCase,
  RotateOutboundCredentialUseCase,
} from "../../src/application/credentials/outbound-credential.usecase";
import type { OutboundCredentialRecord } from "../../src/application/credentials/outbound-credential.repository";
import { isValidSecretRef, parseSecretRef } from "../../src/domain/credentials/secret-ref";
import { FakeAuditSink, FIXTURE, requestContext } from "../support/fakes";

const NOW = new Date("2026-01-01T00:00:00.000Z");

/** 出向凭证仓储的假实现（内存版）。 */
class StubOutboundCredentialRepository {
  readonly rows = new Map<string, OutboundCredentialRecord>();
  readonly inserted: OutboundCredentialRecord[] = [];
  readonly rotations: { credential_id: string; replacement_id: string }[] = [];
  readonly revocations: { credential_id: string; revoked_at: string }[] = [];
  /** 乐观锁是否命中；false = 模拟"凭证状态已被并发改动"。 */
  optimisticLockHit = true;

  async findById(
    _ctx: RequestContext,
    agentId: string,
    credentialId: string,
  ): Promise<OutboundCredentialRecord | null> {
    const row = this.rows.get(credentialId);
    if (row === undefined || row.agent_id !== agentId) {
      return null;
    }
    return row;
  }

  async insert(_ctx: RequestContext, row: OutboundCredentialRecord): Promise<void> {
    this.inserted.push(row);
    this.rows.set(row.credential_id, row);
  }

  async rotate(
    _ctx: RequestContext,
    input: { agent_id: string; credential_id: string; replacement: OutboundCredentialRecord },
  ): Promise<boolean> {
    this.rotations.push({
      credential_id: input.credential_id,
      replacement_id: input.replacement.credential_id,
    });
    if (!this.optimisticLockHit) {
      return false;
    }
    const old = this.rows.get(input.credential_id);
    if (old !== undefined) {
      this.rows.set(input.credential_id, {
        ...old,
        status: "revoked",
        revoked_at: NOW.toISOString(),
      });
    }
    this.rows.set(input.replacement.credential_id, input.replacement);
    return true;
  }

  async revoke(
    _ctx: RequestContext,
    agentId: string,
    credentialId: string,
    revokedAt: string,
  ): Promise<boolean> {
    this.revocations.push({ credential_id: credentialId, revoked_at: revokedAt });
    if (!this.optimisticLockHit) {
      return false;
    }
    const old = this.rows.get(credentialId);
    if (old === undefined || old.agent_id !== agentId) {
      return false;
    }
    this.rows.set(credentialId, { ...old, status: "revoked", revoked_at: revokedAt });
    return true;
  }
}

/** 信封加密端口的假实现。 */
class StubSecretCipher {
  readonly sealed: { plaintext: string; aad: string }[] = [];
  readonly opened: { ciphertext: Buffer; aad: string }[] = [];

  async seal(plaintext: string, aad: string): Promise<{ ciphertext: Buffer; kek_id: string }> {
    this.sealed.push({ plaintext, aad });
    return { ciphertext: Buffer.from(`sealed:${plaintext}`, "utf8"), kek_id: "kek-test" };
  }

  async open(sealed: { ciphertext: Buffer; kek_id: string }, aad: string): Promise<string> {
    this.opened.push({ ciphertext: sealed.ciphertext, aad });
    return sealed.ciphertext.toString("utf8").replace(/^sealed:/, "");
  }
}

/** 出向密钥签发端口的假实现。 */
class StubOutboundKeyIssuer {
  issueCount = 0;

  async issue(): Promise<{ key: string; key_prefix: string }> {
    this.issueCount += 1;
    return { key: "sk_test_ab12_00112233445566778899aabbccddeeff", key_prefix: "sk_test_ab12" };
  }
}

function outboundCredential(
  overrides: Partial<OutboundCredentialRecord> = {},
): OutboundCredentialRecord {
  return {
    credential_id: FIXTURE.credential_id,
    agent_id: FIXTURE.agent_id,
    type: "api_key",
    secret_ref: `secret://tenant/${FIXTURE.tenant_id}/${FIXTURE.credential_id}`,
    ciphertext: Buffer.from("sealed", "utf8"),
    kek_id: "kek-test",
    key_prefix: "sk_test_ab12",
    status: "active",
    expires_at: undefined,
    last_used_at: undefined,
    revoked_at: undefined,
    rotated_from: undefined,
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("出向凭证生命周期用例", () => {
  const ctx = requestContext();
  let repository: StubOutboundCredentialRepository;
  let cipher: StubSecretCipher;
  let issuer: StubOutboundKeyIssuer;
  let audit: FakeAuditSink;

  const build = () => {
    const options = { now: () => NOW };
    return {
      create: new CreateOutboundCredentialUseCase(repository, cipher, issuer, audit, options),
      rotate: new RotateOutboundCredentialUseCase(repository, cipher, issuer, audit, options),
      revoke: new RevokeOutboundCredentialUseCase(repository, audit, options),
    };
  };

  beforeEach(() => {
    repository = new StubOutboundCredentialRepository();
    cipher = new StubSecretCipher();
    issuer = new StubOutboundKeyIssuer();
    audit = new FakeAuditSink();
  });

  describe("TC-CRED-OUT-APP-1 自持模式创建", () => {
    it("平台生成密钥 → 落密文 + kek_id，响应带明文（仅此一次）", async () => {
      const { create } = build();

      const result = await create.execute(
        { agent_id: FIXTURE.agent_id, direction: "outbound", type: "api_key" },
        ctx,
      );

      expect(result.key).toBe("sk_test_ab12_00112233445566778899aabbccddeeff");
      expect(result.credential.key_prefix).toBe("sk_test_ab12");
      expect(result.credential.direction).toBe("outbound");

      const row = repository.inserted[0];
      expect(row?.ciphertext).toBeDefined();
      expect(row?.kek_id).toBe("kek-test");
      expect(row?.secret_ref).toBe(`secret://tenant/${FIXTURE.tenant_id}/${row?.credential_id}`);
    });

    it("明文只交给信封加密器，仓储拿到的**只有密文**", async () => {
      const { create } = build();

      await create.execute(
        { agent_id: FIXTURE.agent_id, direction: "outbound", type: "api_key" },
        ctx,
      );

      // 明文只出现在"签发 → 加密"这一段；仓储收到的是密文。
      expect(cipher.sealed[0]?.plaintext).toBe("sk_test_ab12_00112233445566778899aabbccddeeff");
      const row = repository.inserted[0];
      expect(row?.ciphertext?.toString("utf8")).toBe(
        "sealed:sk_test_ab12_00112233445566778899aabbccddeeff",
      );
      expect(row?.ciphertext).not.toBe(
        Buffer.from("sk_test_ab12_00112233445566778899aabbccddeeff"),
      );
    });

    it("平台自己生成的 secret_ref 必须**过自己的语法校验**（三段式，name 段不含 `/`）", async () => {
      const { create } = build();

      await create.execute(
        { agent_id: FIXTURE.agent_id, direction: "outbound", type: "api_key" },
        ctx,
      );

      const secretRef = repository.inserted[0]?.secret_ref ?? "";
      expect(isValidSecretRef(secretRef)).toBe(true);
      expect(parseSecretRef(secretRef)?.scope).toBe("tenant");
    });

    it("AAD 把密文钉在 (tenant_id, credential_id) 上", async () => {
      const { create } = build();

      await create.execute(
        { agent_id: FIXTURE.agent_id, direction: "outbound", type: "api_key" },
        ctx,
      );

      const credentialId = repository.inserted[0]?.credential_id ?? "";
      expect(cipher.sealed[0]?.aad).toBe(`${FIXTURE.tenant_id}:${credentialId}`);
    });

    it("写审计 credential.create，detail 不含明文但含 key_prefix / credential_type / direction", async () => {
      const { create } = build();

      await create.execute(
        { agent_id: FIXTURE.agent_id, direction: "outbound", type: "api_key" },
        ctx,
      );

      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("credential.create");
      expect(audit.events[0]?.event.resource_type).toBe("credential");
      expect(audit.events[0]?.event.detail).toMatchObject({
        credential_type: "api_key",
        direction: "outbound",
        key_prefix: "sk_test_ab12",
      });
      expect(JSON.stringify(audit.events[0]?.event.detail)).not.toContain(
        "00112233445566778899aabbccddeeff",
      );
    });
  });

  describe("TC-CRED-OUT-APP-2 托管模式创建（调用方自带 secret_ref）", () => {
    it("不生成密钥、不落密文、响应不含明文，secret_ref 原样落库", async () => {
      const { create } = build();
      const secretRef = `secret://project/${FIXTURE.project_id}/vendor_key`;

      const result = await create.execute(
        {
          agent_id: FIXTURE.agent_id,
          direction: "outbound",
          type: "api_key",
          secret_ref: secretRef,
        },
        ctx,
      );

      expect(result.key).toBeUndefined();
      expect(issuer.issueCount).toBe(0);
      expect(cipher.sealed).toHaveLength(0);

      const row = repository.inserted[0];
      expect(row?.secret_ref).toBe(secretRef);
      expect(row?.ciphertext).toBeNull();
      expect(row?.kek_id).toBeNull();
      // key_prefix 仍必须有值（DDL NOT NULL）——但不得包含 secret_ref 的密钥名。
      expect(row?.key_prefix).toMatch(/^sk_ref_[0-9a-f]{4}$/);
      expect(row?.key_prefix).not.toContain("vendor_key");
    });
  });

  describe("TC-CRED-OUT-APP-3 入参校验", () => {
    it("direction=inbound → 10001 INVALID_PARAM（details.field=direction）", async () => {
      const { create } = build();

      await expect(
        create.execute({ agent_id: FIXTURE.agent_id, direction: "inbound", type: "api_key" }, ctx),
      ).rejects.toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "direction" },
      });
    });

    it("type 不在出向白名单（bootstrap）→ 10001 INVALID_PARAM（details.field=type）", async () => {
      const { create } = build();

      await expect(
        create.execute(
          { agent_id: FIXTURE.agent_id, direction: "outbound", type: "bootstrap" },
          ctx,
        ),
      ).rejects.toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "type" },
      });
    });

    it("secret_ref 语法非法 → 10001 INVALID_PARAM（details.field=secret_ref）", async () => {
      const { create } = build();

      await expect(
        create.execute(
          {
            agent_id: FIXTURE.agent_id,
            direction: "outbound",
            type: "api_key",
            secret_ref: "not-a-secret-ref",
          },
          ctx,
        ),
      ).rejects.toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "secret_ref" },
      });
    });

    it("非法请求不落库、不写审计", async () => {
      const { create } = build();

      await expect(
        create.execute(
          {
            agent_id: FIXTURE.agent_id,
            direction: "outbound",
            type: "api_key",
            secret_ref: "bad",
          },
          ctx,
        ),
      ).rejects.toBeInstanceOf(PlatformError);

      expect(repository.inserted).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });
  });

  describe("TC-CRED-OUT-APP-4 轮换", () => {
    it("新凭证落库、rotated_from 指向旧凭证，旧凭证立即作废（SC-22）", async () => {
      repository.rows.set(FIXTURE.credential_id, outboundCredential());
      const { rotate } = build();

      const result = await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(result.key).toBe("sk_test_ab12_00112233445566778899aabbccddeeff");
      // 出向轮换**没有**双活窗口（SC-22）
      expect(result.grace_until).toBeUndefined();
      expect(result.credential.status).toBe("active");

      const replacement = repository.rows.get(result.credential.id);
      expect(replacement?.rotated_from).toBe(FIXTURE.credential_id);
      expect(replacement?.ciphertext).toBeDefined();

      const old = repository.rows.get(FIXTURE.credential_id);
      expect(old?.status).toBe("revoked");
    });

    it("写审计 credential.rotate，detail 含 rotated_from", async () => {
      repository.rows.set(FIXTURE.credential_id, outboundCredential());
      const { rotate } = build();

      await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("credential.rotate");
      expect(audit.events[0]?.event.detail).toMatchObject({
        rotated_from: FIXTURE.credential_id,
        direction: "outbound",
      });
    });

    it("凭证不存在 → 10004 NOT_FOUND", async () => {
      const { rotate } = build();

      await expect(
        rotate.execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    });
  });

  describe("TC-CRED-OUT-APP-5 非法轮换", () => {
    it("已吊销的凭证 → 20003 CREDENTIAL_INVALID，details 带 current_status", async () => {
      repository.rows.set(FIXTURE.credential_id, outboundCredential({ status: "revoked" }));
      const { rotate } = build();

      await expect(
        rotate.execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx),
      ).rejects.toMatchObject({
        code: ERROR_CODES.CREDENTIAL_INVALID,
        details: { current_status: "revoked", direction: "outbound" },
      });
      expect(audit.events).toHaveLength(0);
    });

    it("已过期的凭证 → 20004 CREDENTIAL_EXPIRED", async () => {
      repository.rows.set(
        FIXTURE.credential_id,
        outboundCredential({ expires_at: "2025-12-31T00:00:00.000Z" }),
      );
      const { rotate } = build();

      await expect(
        rotate.execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx),
      ).rejects.toMatchObject({
        code: ERROR_CODES.CREDENTIAL_EXPIRED,
        details: { direction: "outbound" },
      });
    });
  });

  it("托管形态凭证（无密文）→ 20003，reason=secret_managed_credential_rotation_not_supported", async () => {
    repository.rows.set(
      FIXTURE.credential_id,
      outboundCredential({
        ciphertext: null,
        kek_id: null,
        secret_ref: `secret://project/${FIXTURE.project_id}/vendor_key`,
      }),
    );
    const { rotate } = build();

    await expect(
      rotate.execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx),
    ).rejects.toMatchObject({
      code: ERROR_CODES.CREDENTIAL_INVALID,
      details: {
        direction: "outbound",
        reason: "secret_managed_credential_rotation_not_supported",
      },
    });
    // 平台不持有密钥 → 无从签发新的；**不得**把它悄悄换成自持凭证。
    expect(issuer.issueCount).toBe(0);
    expect(repository.rotations).toHaveLength(0);
    expect(audit.events).toHaveLength(0);
  });

  describe("TC-CRED-OUT-APP-6 吊销", () => {
    it("吊销 → 状态 revoked，写审计 credential.revoke", async () => {
      repository.rows.set(FIXTURE.credential_id, outboundCredential());
      const { revoke } = build();

      const result = await revoke.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(result.changed).toBe(true);
      expect(result.status).toBe("revoked");
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("credential.revoke");
      expect(audit.events[0]?.event.detail).toMatchObject({
        credential_type: "api_key",
        direction: "outbound",
      });
    });

    it("重复吊销 → 幂等命中：changed=false 且**不写审计**", async () => {
      repository.rows.set(FIXTURE.credential_id, outboundCredential({ status: "revoked" }));
      const { revoke } = build();

      const result = await revoke.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(result.changed).toBe(false);
      expect(repository.revocations).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("凭证不存在 → 10004 NOT_FOUND", async () => {
      const { revoke } = build();

      await expect(
        revoke.execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    });
  });

  // TC-CRED-OUT-APP-7（原"出向凭证列表"）**已废弃**：
  // 列表改为跨方向统一，走凭证目录（UNION 读模型）。
  // 替代编号：TC-CRED-DIR-APP-1（跨方向列表 + 分页元信息）。
  // 按 CT-18，编号保留不回收，只标注废弃与替代。
});
