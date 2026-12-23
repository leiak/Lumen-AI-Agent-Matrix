/**
 * 入向凭证生命周期用例测试（应用层）。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §5（Agent Key 生命周期）、§8（轮换与双活窗口）；
 *   - `docs/security/secrets-config.md` §4.3（两张凭证表）、§5（轮换与双活窗口）；
 *   - `docs/contracts/openapi.yaml` 的 `createCredential` / `rotateCredential` /
 *     `revokeCredential` / `listCredentials`；
 *   - `docs/platform/audit-events.md` §5（动作枚举）、§6（`credential.*` 的 detail 允许键）；
 *   - 规则 AS-14（argon2id + pepper）、AS-21（窗口倍数）、AS-22（明文只返回一次）、
 *     AS-27（入向只签发 `api_key`）；A-14（审计 detail 允许键）。
 *
 * ## 与出向的根本区别
 *
 * 入向凭证由**智能体持有**，平台只存哈希。轮换时旧凭证**保留双活窗口**
 * （新旧均有效），而不是像出向那样立即作废。
 *
 * 用例编号：TC-CRED-IN-APP-1 ~ TC-CRED-IN-APP-7。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentHeartbeatSource } from "../../src/application/credentials/agent-heartbeat-source";
import type {
  InboundCredentialIssueRequest,
  InboundCredentialIssuer,
  IssuedInboundCredential,
} from "../../src/application/credentials/inbound-credential-issuer";
import type {
  InboundCredentialRecord,
  InboundCredentialRepository,
  InboundCredentialRotation,
} from "../../src/application/credentials/inbound-credential.repository";
import {
  CreateInboundCredentialUseCase,
  RevokeInboundCredentialUseCase,
  RotateInboundCredentialUseCase,
} from "../../src/application/credentials/inbound-credential.usecase";
import { FakeAuditSink, FIXTURE, requestContext } from "../support/fakes";

const NOW = new Date("2026-01-01T00:00:00.000Z");

/** 假签发器返回的明文（断言"明文只出现一次"时用它）。 */
const PLAINTEXT_KEY = "ak_test_ab12_00112233445566778899aabbccddeeff";

/** 入向凭证仓储的假实现（内存版）。 */
class StubInboundCredentialRepository implements InboundCredentialRepository {
  readonly rows = new Map<string, InboundCredentialRecord>();
  readonly inserted: InboundCredentialRecord[] = [];
  readonly rotations: {
    credential_id: string;
    replacement_id: string;
    /** 新凭证的轮换来源（血缘）。 */
    rotated_from: string | undefined;
    old_expires_at: string;
  }[] = [];
  readonly revocations: { credential_id: string; revoked_at: string }[] = [];
  /** 乐观锁是否命中；false = 模拟"凭证状态已被并发改动"。 */
  optimisticLockHit = true;

  async findById(
    _ctx: RequestContext,
    agentId: string,
    credentialId: string,
  ): Promise<InboundCredentialRecord | null> {
    const row = this.rows.get(credentialId);
    if (row === undefined || row.agent_id !== agentId) {
      return null;
    }
    return row;
  }

  async insert(_ctx: RequestContext, row: InboundCredentialRecord): Promise<void> {
    this.inserted.push(row);
    this.rows.set(row.credential_id, row);
  }

  async rotate(_ctx: RequestContext, rotation: InboundCredentialRotation): Promise<boolean> {
    this.rotations.push({
      credential_id: rotation.credential_id,
      replacement_id: rotation.replacement.credential_id,
      rotated_from: rotation.replacement.rotated_from,
      old_expires_at: rotation.old_expires_at,
    });
    if (!this.optimisticLockHit) {
      return false;
    }
    const old = this.rows.get(rotation.credential_id);
    if (old === undefined) {
      return false;
    }
    // 双活窗口的实现方式：旧凭证的 `expires_at` **缩短**到窗口截止时刻，
    // 状态保持 `active`——窗口过后按 `expires_at` 惰性收敛为 `expired`。
    this.rows.set(rotation.credential_id, {
      ...old,
      expires_at: rotation.old_expires_at,
    });
    this.rows.set(rotation.replacement.credential_id, rotation.replacement);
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

/** 入向签发器的假实现。 */
class StubInboundCredentialIssuer implements InboundCredentialIssuer {
  issueCount = 0;
  readonly requests: InboundCredentialIssueRequest[] = [];

  async issue(
    _ctx: RequestContext,
    input: InboundCredentialIssueRequest,
  ): Promise<IssuedInboundCredential> {
    this.issueCount += 1;
    this.requests.push(input);
    const expiresAt =
      input.expires_at === null
        ? undefined
        : (input.expires_at ?? new Date(NOW.getTime() + input.ttlSeconds * 1000).toISOString());
    return {
      credential_id: `cred_${String(this.issueCount).padStart(26, "0")}`,
      type: "api_key",
      key: PLAINTEXT_KEY,
      key_prefix: "ak_test_ab12",
      key_hash: "$argon2id$v=19$m=65536,t=3,p=1$fake$fake",
      key_lookup: "a".repeat(64),
      expires_at: expiresAt,
    };
  }
}

/** 心跳间隔来源的假实现。 */
class StubAgentHeartbeatSource implements AgentHeartbeatSource {
  /** 返回给用例的心跳间隔；`null` = 该智能体没有活跃版本。 */
  intervalSec: number | null = 30;
  resolveCount = 0;

  async resolveHeartbeatIntervalSec(
    _ctx: RequestContext,
    _agentId: string,
  ): Promise<number | null> {
    this.resolveCount += 1;
    return this.intervalSec;
  }
}

function inboundCredential(
  overrides: Partial<InboundCredentialRecord> = {},
): InboundCredentialRecord {
  return {
    credential_id: FIXTURE.credential_id,
    agent_id: FIXTURE.agent_id,
    type: "api_key",
    scope: "agent",
    key_hash: "$argon2id$v=19$m=65536,t=3,p=1$fake$fake",
    key_lookup: "a".repeat(64),
    key_prefix: "ak_test_ab12",
    status: "active",
    expires_at: undefined,
    last_used_at: undefined,
    revoked_at: undefined,
    rotated_from: undefined,
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("入向凭证生命周期用例", () => {
  const ctx = requestContext();
  let repository: StubInboundCredentialRepository;
  let issuer: StubInboundCredentialIssuer;
  let heartbeat: StubAgentHeartbeatSource;
  let audit: FakeAuditSink;

  const build = () => {
    const options = { now: () => NOW, graceMultiplier: 2 };
    return {
      create: new CreateInboundCredentialUseCase(repository, issuer, audit, options),
      rotate: new RotateInboundCredentialUseCase(repository, issuer, heartbeat, audit, options),
      revoke: new RevokeInboundCredentialUseCase(repository, audit, options),
    };
  };

  beforeEach(() => {
    repository = new StubInboundCredentialRepository();
    issuer = new StubInboundCredentialIssuer();
    heartbeat = new StubAgentHeartbeatSource();
    audit = new FakeAuditSink();
  });

  describe("TC-CRED-IN-APP-1 创建入向凭证", () => {
    it("落库只含哈希与前缀，**不落明文**；响应带一次明文（AS-22）", async () => {
      const { create } = build();

      const result = await create.execute(
        { agent_id: FIXTURE.agent_id, direction: "inbound", type: "api_key" },
        ctx,
      );

      expect(repository.inserted).toHaveLength(1);
      const row = repository.inserted[0]!;
      expect(row.key_hash).toBe("$argon2id$v=19$m=65536,t=3,p=1$fake$fake");
      expect(row.key_lookup).toBe("a".repeat(64));
      expect(row.key_prefix).toBe("ak_test_ab12");
      expect(row.scope).toBe("agent");
      expect(row.status).toBe("active");
      expect(JSON.stringify(row)).not.toContain(PLAINTEXT_KEY);
      expect(result.key).toBe(PLAINTEXT_KEY);
      expect(result.credential.direction).toBe("inbound");
    });

    it("审计 detail 只含允许键，且**不含**明文与哈希（A-14）", async () => {
      const { create } = build();

      await create.execute(
        { agent_id: FIXTURE.agent_id, direction: "inbound", type: "api_key" },
        ctx,
      );

      expect(audit.events).toHaveLength(1);
      const event = audit.events[0]!.event;
      expect(event.action).toBe("credential.create");
      expect(event.detail).toEqual({
        credential_type: "api_key",
        direction: "inbound",
        key_prefix: "ak_test_ab12",
      });
      expect(JSON.stringify(event.detail)).not.toContain(PLAINTEXT_KEY);
    });

    it("调用方指定 expires_at → 按指定时刻落库", async () => {
      const { create } = build();

      await create.execute(
        {
          agent_id: FIXTURE.agent_id,
          direction: "inbound",
          type: "api_key",
          expires_at: "2027-01-01T00:00:00.000Z",
        },
        ctx,
      );

      expect(repository.inserted[0]!.expires_at).toBe("2027-01-01T00:00:00.000Z");
      expect(issuer.requests[0]!.expires_at).toBe("2027-01-01T00:00:00.000Z");
    });
  });

  describe("TC-CRED-IN-APP-2 入参校验不落库", () => {
    it("type 不是 api_key → 10001，details.field = type，**不签发不落库不写审计**", async () => {
      const { create } = build();

      await expect(
        create.execute({ agent_id: FIXTURE.agent_id, direction: "inbound", type: "mtls" }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PARAM });

      expect(issuer.issueCount).toBe(0);
      expect(repository.inserted).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("入向不接受 secret_ref → 10001，details.field = secret_ref", async () => {
      const { create } = build();

      const error = (await create
        .execute(
          {
            agent_id: FIXTURE.agent_id,
            direction: "inbound",
            type: "api_key",
            secret_ref: "secret://project/p1/k",
          },
          ctx,
        )
        .then(() => undefined)
        .catch((err: unknown) => err as PlatformError)) as PlatformError;

      expect(error.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(error.details).toMatchObject({ field: "secret_ref" });
      expect(repository.inserted).toHaveLength(0);
    });

    it("入向不接受 header → 10001，details.field = header", async () => {
      const { create } = build();

      const error = (await create
        .execute(
          {
            agent_id: FIXTURE.agent_id,
            direction: "inbound",
            type: "api_key",
            header: "X-Agent-Key",
          },
          ctx,
        )
        .then(() => undefined)
        .catch((err: unknown) => err as PlatformError)) as PlatformError;

      expect(error.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(error.details).toMatchObject({ field: "header" });
      expect(repository.inserted).toHaveLength(0);
    });

    it("direction 不是 inbound → 10001（纵深防御：本端点只签发入向）", async () => {
      const { create } = build();

      await expect(
        create.execute({ agent_id: FIXTURE.agent_id, direction: "outbound", type: "api_key" }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PARAM });
      expect(issuer.issueCount).toBe(0);
    });
  });

  describe("TC-CRED-IN-APP-3 轮换与双活窗口", () => {
    it("新凭证 rotated_from 指向旧凭证；旧凭证 expires_at 缩短到 grace_until", async () => {
      const { rotate } = build();
      repository.rows.set(
        FIXTURE.credential_id,
        inboundCredential({ expires_at: "2026-06-01T00:00:00.000Z" }),
      );

      const result = await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      // 窗口 = 2 × 30s = 60s
      expect(result.grace_until).toBe("2026-01-01T00:01:00.000Z");
      expect(repository.rotations).toHaveLength(1);
      expect(repository.rotations[0]!.rotated_from).toBe(FIXTURE.credential_id);
      expect(repository.rotations[0]!.old_expires_at).toBe("2026-01-01T00:01:00.000Z");
      expect(repository.rows.get(FIXTURE.credential_id)!.status).toBe("active");
    });

    it("新凭证**继承**旧凭证的有效期（轮换不延长也不缩短寿命）", async () => {
      const { rotate } = build();
      repository.rows.set(
        FIXTURE.credential_id,
        inboundCredential({ expires_at: "2026-06-01T00:00:00.000Z" }),
      );

      await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(issuer.requests[0]!.expires_at).toBe("2026-06-01T00:00:00.000Z");
    });

    it("旧凭证原本**没有**有效期 → 新凭证也不设有效期（继承「永不过期」）", async () => {
      const { rotate } = build();
      repository.rows.set(FIXTURE.credential_id, inboundCredential());

      await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(issuer.requests[0]!.expires_at).toBeNull();
    });

    it("审计 detail 含 rotated_from，且不含明文", async () => {
      const { rotate } = build();
      repository.rows.set(FIXTURE.credential_id, inboundCredential());

      await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(audit.events).toHaveLength(1);
      const event = audit.events[0]!.event;
      expect(event.action).toBe("credential.rotate");
      expect(event.detail).toMatchObject({
        credential_type: "api_key",
        direction: "inbound",
        rotated_from: FIXTURE.credential_id,
      });
      expect(JSON.stringify(event.detail)).not.toContain(PLAINTEXT_KEY);
    });

    it("凭证不存在 → 10004，**不签发**新密钥", async () => {
      const { rotate } = build();

      await expect(
        rotate.execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
      expect(issuer.issueCount).toBe(0);
    });
  });

  describe("TC-CRED-IN-APP-4 非法轮换", () => {
    it("已吊销 → 20003 CREDENTIAL_INVALID，details 带 current_status", async () => {
      const { rotate } = build();
      repository.rows.set(FIXTURE.credential_id, inboundCredential({ status: "revoked" }));

      const error = (await rotate
        .execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx)
        .then(() => undefined)
        .catch((err: unknown) => err as PlatformError)) as PlatformError;

      expect(error.code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
      expect(error.details).toMatchObject({ direction: "inbound", current_status: "revoked" });
      expect(issuer.issueCount).toBe(0);
      expect(repository.rotations).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("已过期 → 20004 CREDENTIAL_EXPIRED", async () => {
      const { rotate } = build();
      repository.rows.set(
        FIXTURE.credential_id,
        inboundCredential({ expires_at: "2025-12-31T23:59:59.000Z" }),
      );

      await expect(
        rotate.execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.CREDENTIAL_EXPIRED });
      expect(issuer.issueCount).toBe(0);
    });
  });

  describe("TC-CRED-IN-APP-5 吊销与幂等", () => {
    it("首次吊销 → changed = true，审计 credential.revoke", async () => {
      const { revoke } = build();
      repository.rows.set(FIXTURE.credential_id, inboundCredential());

      const result = await revoke.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(result.changed).toBe(true);
      expect(result.status).toBe("revoked");
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("credential.revoke");
      expect(audit.events[0]!.event.detail).toMatchObject({
        credential_type: "api_key",
        direction: "inbound",
      });
    });

    it("再次吊销 → changed = false，**不写库、不写审计**（I-19）", async () => {
      const { revoke } = build();
      repository.rows.set(FIXTURE.credential_id, inboundCredential({ status: "revoked" }));

      const result = await revoke.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(result.changed).toBe(false);
      expect(repository.revocations).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("凭证不存在 → 10004", async () => {
      const { revoke } = build();

      await expect(
        revoke.execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    });
  });

  describe("TC-CRED-IN-APP-6 心跳间隔与窗口", () => {
    it("窗口倍数取自配置，不硬编码（改成 3 就是 3 倍）", async () => {
      repository.rows.set(FIXTURE.credential_id, inboundCredential());
      const rotate = new RotateInboundCredentialUseCase(repository, issuer, heartbeat, audit, {
        now: () => NOW,
        graceMultiplier: 3,
      });

      const result = await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(result.grace_until).toBe("2026-01-01T00:01:30.000Z");
    });

    it("智能体**没有活跃版本** → 窗口为 0，旧凭证立即失效（fail-closed）", async () => {
      heartbeat.intervalSec = null;
      repository.rows.set(
        FIXTURE.credential_id,
        inboundCredential({ expires_at: "2026-06-01T00:00:00.000Z" }),
      );
      const { rotate } = build();

      const result = await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(result.grace_until).toBe("2026-01-01T00:00:00.000Z");
      expect(repository.rotations[0]!.old_expires_at).toBe("2026-01-01T00:00:00.000Z");
    });

    it("旧凭证原本的有效期更早 → 取更早的那个（不得延长旧凭证寿命）", async () => {
      repository.rows.set(
        FIXTURE.credential_id,
        inboundCredential({ expires_at: "2026-01-01T00:00:30.000Z" }),
      );
      const { rotate } = build();

      await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(repository.rotations[0]!.old_expires_at).toBe("2026-01-01T00:00:30.000Z");
    });
  });

  describe("TC-CRED-IN-APP-7 明文边界", () => {
    it("对外视图里**没有**明文、哈希与反查值", async () => {
      const { create } = build();

      const result = await create.execute(
        { agent_id: FIXTURE.agent_id, direction: "inbound", type: "api_key" },
        ctx,
      );

      const serialized = JSON.stringify(result.credential);
      expect(serialized).not.toContain(PLAINTEXT_KEY);
      expect(serialized).not.toContain("argon2id");
      expect(serialized).not.toContain("a".repeat(64));
    });

    it("轮换响应里的 `key` 是**新**明文，且只出现一次", async () => {
      const { rotate } = build();
      repository.rows.set(FIXTURE.credential_id, inboundCredential());

      const result = await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(result.key).toBe(PLAINTEXT_KEY);
      expect(JSON.stringify(result.credential)).not.toContain(PLAINTEXT_KEY);
    });
  });
});
