/**
 * 自举凭证（bootstrap credential）用例测试（应用层）。
 *
 * 覆盖的契约：
 *   - `docs/security/auth-security.md` §5.4.1（发放流程）；
 *   - `docs/contracts/openapi.yaml` 的 `createBootstrapCredential` /
 *     `listBootstrapCredentials` / `revokeBootstrapCredential`；
 *   - 规则 AS-14（入向永不存明文）、AS-22（明文只返回一次）、AS-29（作用面是租户）、
 *     AS-30（有效期服务端定死）、AS-31（无双活窗口）、AS-32（吊销不级联）；
 *   - A-14 / A-39（审计 detail 白名单）、A-40（复用 `credential.*` 动作）；
 *   - I-19（目标态幂等：目标态已达成 → 不写库、不写审计）。
 *
 * 用例编号：TC-BOOT-APP-1 ~ TC-BOOT-APP-6。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  BootstrapCredentialRecord,
  BootstrapCredentialRepository,
} from "../../src/application/credentials/bootstrap-credential.repository";
import type {
  BootstrapCredentialIssueRequest,
  BootstrapCredentialIssuer,
  IssuedBootstrapCredential,
} from "../../src/application/credentials/bootstrap-credential-issuer";
import {
  CreateBootstrapCredentialUseCase,
  ListBootstrapCredentialsUseCase,
  RevokeBootstrapCredentialUseCase,
} from "../../src/application/credentials/bootstrap-credential.usecase";
import { FakeAuditSink, FIXTURE, requestContext } from "../support/fakes";

const NOW = new Date("2026-01-01T00:00:00.000Z");
const MAX_TTL_SEC = 86400;

/** 假签发器返回的明文（断言"明文只出现一次"时用它）。 */
const PLAINTEXT_KEY = "ak_test_ab12_00112233445566778899aabbccddeeff";

/** 自举凭证仓储的假实现（内存版）。 */
class StubBootstrapCredentialRepository implements BootstrapCredentialRepository {
  readonly rows = new Map<string, BootstrapCredentialRecord>();
  readonly inserted: BootstrapCredentialRecord[] = [];
  readonly revocations: { credential_id: string; revoked_at: string }[] = [];
  /** 乐观锁是否命中；false = 模拟"凭证状态已被并发改动"。 */
  optimisticLockHit = true;
  /** 列表接口返回的条目（与 `rows` 独立，用于分页断言）。 */
  listed: { items: BootstrapCredentialRecord[]; total: number } = { items: [], total: 0 };

  async insert(_ctx: RequestContext, row: BootstrapCredentialRecord): Promise<void> {
    this.inserted.push(row);
    this.rows.set(row.credential_id, row);
  }

  async findById(
    _ctx: RequestContext,
    credentialId: string,
  ): Promise<BootstrapCredentialRecord | null> {
    return this.rows.get(credentialId) ?? null;
  }

  async list(
    _ctx: RequestContext,
    _page: number,
    _pageSize: number,
  ): Promise<{ items: BootstrapCredentialRecord[]; total: number }> {
    return this.listed;
  }

  async revoke(_ctx: RequestContext, credentialId: string, revokedAt: string): Promise<boolean> {
    this.revocations.push({ credential_id: credentialId, revoked_at: revokedAt });
    if (!this.optimisticLockHit) {
      return false;
    }
    const old = this.rows.get(credentialId);
    if (old === undefined) {
      return false;
    }
    this.rows.set(credentialId, { ...old, status: "revoked", revoked_at: revokedAt });
    return true;
  }
}

/** 自举签发器的假实现。 */
class StubBootstrapCredentialIssuer implements BootstrapCredentialIssuer {
  issueCount = 0;
  readonly requests: BootstrapCredentialIssueRequest[] = [];

  async issue(
    _ctx: RequestContext,
    input: BootstrapCredentialIssueRequest,
  ): Promise<IssuedBootstrapCredential> {
    this.issueCount += 1;
    this.requests.push(input);
    return {
      credential_id: `cred_${String(this.issueCount).padStart(26, "0")}`,
      key: PLAINTEXT_KEY,
      key_prefix: "ak_test_ab12",
      key_hash: "$argon2id$v=19$m=65536,t=3,p=1$fake$fake",
      key_lookup: "b".repeat(64),
      expires_at: input.expires_at,
    };
  }
}

function bootstrapCredential(
  overrides: Partial<BootstrapCredentialRecord> = {},
): BootstrapCredentialRecord {
  return {
    credential_id: FIXTURE.credential_id,
    type: "bootstrap",
    scope: "tenant",
    key_hash: "$argon2id$v=19$m=65536,t=3,p=1$fake$fake",
    key_lookup: "b".repeat(64),
    key_prefix: "ak_test_ab12",
    status: "active",
    expires_at: "2026-01-02T00:00:00.000Z",
    last_used_at: undefined,
    revoked_at: undefined,
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("自举凭证用例", () => {
  const ctx = requestContext();
  let repository: StubBootstrapCredentialRepository;
  let issuer: StubBootstrapCredentialIssuer;
  let audit: FakeAuditSink;

  const build = () => {
    const options = { now: () => NOW, maxTtlSeconds: MAX_TTL_SEC };
    return {
      create: new CreateBootstrapCredentialUseCase(repository, issuer, audit, options),
      list: new ListBootstrapCredentialsUseCase(repository),
      revoke: new RevokeBootstrapCredentialUseCase(repository, audit, options),
    };
  };

  beforeEach(() => {
    repository = new StubBootstrapCredentialRepository();
    issuer = new StubBootstrapCredentialIssuer();
    audit = new FakeAuditSink();
  });

  describe("TC-BOOT-APP-1 签发", () => {
    it("落库为 type=bootstrap / scope=tenant，且**没有 agent_id**（AS-29）", async () => {
      const { create } = build();

      await create.execute({}, ctx);

      expect(repository.inserted).toHaveLength(1);
      const row = repository.inserted[0]!;
      expect(row.type).toBe("bootstrap");
      expect(row.scope).toBe("tenant");
      expect(row.status).toBe("active");
      expect(row).not.toHaveProperty("agent_id");
    });

    it("落库只含哈希与前缀，**不落明文**；响应带一次明文（AS-14 / AS-22）", async () => {
      const { create } = build();

      const result = await create.execute({}, ctx);

      const row = repository.inserted[0]!;
      expect(row.key_hash).toBe("$argon2id$v=19$m=65536,t=3,p=1$fake$fake");
      expect(row.key_lookup).toBe("b".repeat(64));
      expect(row.key_prefix).toBe("ak_test_ab12");
      expect(JSON.stringify(row)).not.toContain(PLAINTEXT_KEY);
      expect(result.key).toBe(PLAINTEXT_KEY);
    });

    it("有效期 = 签发时刻 + AUTH_BOOTSTRAP_KEY_TTL_SEC（AS-30）", async () => {
      const { create } = build();

      await create.execute({}, ctx);

      expect(repository.inserted[0]!.expires_at).toBe("2026-01-02T00:00:00.000Z");
      expect(issuer.requests[0]!.expires_at).toBe("2026-01-02T00:00:00.000Z");
    });

    it("对外视图里**没有**明文、哈希与反查值", async () => {
      const { create } = build();

      const result = await create.execute({}, ctx);

      const serialized = JSON.stringify(result.credential);
      expect(serialized).not.toContain(PLAINTEXT_KEY);
      expect(serialized).not.toContain("argon2id");
      expect(serialized).not.toContain("b".repeat(64));
      expect(result.credential.scope).toBe("tenant");
      expect(result.credential.type).toBe("bootstrap");
    });
  });

  describe("TC-BOOT-APP-2 有效期由服务端定死（AS-30）", () => {
    it("指定更晚的 expires_at → 10001，details.field = expires_at，**不签发不落库不写审计**", async () => {
      const { create } = build();

      const error = (await create
        .execute({ expires_at: "2026-01-03T00:00:00.000Z" }, ctx)
        .then(() => undefined)
        .catch((err: unknown) => err as PlatformError)) as PlatformError;

      expect(error.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(error.details).toMatchObject({ field: "expires_at", reason: "exceeds_max_ttl" });
      expect(issuer.issueCount).toBe(0);
      expect(repository.inserted).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("非法时间戳 → 10001，details.reason = invalid_timestamp", async () => {
      const { create } = build();

      const error = (await create
        .execute({ expires_at: "not-a-timestamp" }, ctx)
        .then(() => undefined)
        .catch((err: unknown) => err as PlatformError)) as PlatformError;

      expect(error.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(error.details).toMatchObject({ field: "expires_at", reason: "invalid_timestamp" });
      expect(issuer.issueCount).toBe(0);
    });

    it("指定更早的 expires_at → 采用调用方给的值", async () => {
      const { create } = build();

      await create.execute({ expires_at: "2026-01-01T06:00:00.000Z" }, ctx);

      expect(repository.inserted[0]!.expires_at).toBe("2026-01-01T06:00:00.000Z");
    });
  });

  describe("TC-BOOT-APP-3 审计（复用 credential.* 动作，A-40）", () => {
    it("创建写 credential.create，detail 只含允许键且 credential_type=bootstrap", async () => {
      const { create } = build();

      await create.execute({}, ctx);

      expect(audit.events).toHaveLength(1);
      const event = audit.events[0]!.event;
      expect(event.action).toBe("credential.create");
      expect(event.detail).toEqual({
        credential_type: "bootstrap",
        direction: "inbound",
        key_prefix: "ak_test_ab12",
      });
      expect(JSON.stringify(event.detail)).not.toContain(PLAINTEXT_KEY);
    });

    it("不新增审计动作：自举凭证复用 credential.create / credential.revoke", async () => {
      const { create, revoke } = build();
      await create.execute({}, ctx);
      repository.rows.set(FIXTURE.credential_id, bootstrapCredential());
      await revoke.execute({ credential_id: FIXTURE.credential_id }, ctx);

      const actions = audit.events.map((entry) => entry.event.action);
      expect(actions).toEqual(["credential.create", "credential.revoke"]);
    });
  });

  describe("TC-BOOT-APP-4 列表", () => {
    it("返回分页结果，has_next 按 total 与当前页计算", async () => {
      repository.listed = {
        items: [bootstrapCredential()],
        total: 45,
      };
      const { list } = build();

      const result = await list.execute({ page: 1, page_size: 20 }, ctx);

      expect(result.page).toBe(1);
      expect(result.page_size).toBe(20);
      expect(result.total).toBe(45);
      expect(result.has_next).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(result.items[0]!.id).toBe(FIXTURE.credential_id);
    });

    it("最后一页 → has_next = false", async () => {
      repository.listed = { items: [bootstrapCredential()], total: 21 };
      const { list } = build();

      const result = await list.execute({ page: 2, page_size: 20 }, ctx);

      expect(result.has_next).toBe(false);
    });

    it("列表项**不含**明文、哈希与反查值（AS-22）", async () => {
      repository.listed = { items: [bootstrapCredential()], total: 1 };
      const { list } = build();

      const result = await list.execute({ page: 1, page_size: 20 }, ctx);

      const serialized = JSON.stringify(result.items);
      expect(serialized).not.toContain(PLAINTEXT_KEY);
      expect(serialized).not.toContain("argon2id");
      expect(serialized).not.toContain("b".repeat(64));
    });
  });

  describe("TC-BOOT-APP-5 吊销（AS-31 / AS-32）", () => {
    it("首次吊销 → changed = true，审计 credential.revoke", async () => {
      const { revoke } = build();
      repository.rows.set(FIXTURE.credential_id, bootstrapCredential());

      const result = await revoke.execute({ credential_id: FIXTURE.credential_id }, ctx);

      expect(result.changed).toBe(true);
      expect(result.status).toBe("revoked");
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("credential.revoke");
      expect(audit.events[0]!.event.detail).toMatchObject({
        credential_type: "bootstrap",
        direction: "inbound",
      });
    });

    it("再次吊销 → changed = false，**不写库、不写审计**（I-19）", async () => {
      const { revoke } = build();
      repository.rows.set(FIXTURE.credential_id, bootstrapCredential({ status: "revoked" }));

      const result = await revoke.execute({ credential_id: FIXTURE.credential_id }, ctx);

      expect(result.changed).toBe(false);
      expect(result.status).toBe("revoked");
      expect(repository.revocations).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("已过期 → 幂等命中，且状态**保持 expired**（不被改写成 revoked）", async () => {
      const { revoke } = build();
      repository.rows.set(
        FIXTURE.credential_id,
        bootstrapCredential({ expires_at: "2025-01-01T00:00:00.000Z" }),
      );

      const result = await revoke.execute({ credential_id: FIXTURE.credential_id }, ctx);

      expect(result.changed).toBe(false);
      expect(result.status).toBe("expired");
      expect(repository.revocations).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("凭证不存在 → 10004", async () => {
      const { revoke } = build();

      await expect(
        revoke.execute({ credential_id: FIXTURE.credential_id }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    });

    it("吊销**不**连带吊销该租户下已签发的 Agent Key（AS-32）", async () => {
      const { revoke } = build();
      repository.rows.set(FIXTURE.credential_id, bootstrapCredential());

      await revoke.execute({ credential_id: FIXTURE.credential_id }, ctx);

      // 用例层只碰自举凭证本身——仓储层收到的那一次调用就是全部副作用。
      expect(repository.revocations).toHaveLength(1);
      expect(repository.revocations[0]!.credential_id).toBe(FIXTURE.credential_id);
    });
  });

  describe("TC-BOOT-APP-6 幂等语义缺席（AI-23）", () => {
    it("重复签发**不走幂等短路**：签发器被调用两次，产生两个不同的凭证 ID", async () => {
      const { create } = build();

      const first = await create.execute({}, ctx);
      const second = await create.execute({}, ctx);

      // 用例层不做任何短路——每次调用都落到签发器，再各自落一条记录。
      expect(issuer.issueCount).toBe(2);
      expect(repository.inserted).toHaveLength(2);
      expect(repository.inserted[0]!.credential_id).not.toBe(repository.inserted[1]!.credential_id);
      expect(first.credential.id).not.toBe(second.credential.id);
      // 明文的**每次不同**由签发器保证（TC-BOOT-ISS-1），
      // 这里的假签发器返回固定明文，故不对明文作断言。
      // 入库记录不含明文由 TC-BOOT-APP-1 覆盖。
    });
  });
});
