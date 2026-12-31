/**
 * 出向凭证"被使用"的留痕（OI-08 → C-146 裁决落地）。
 *
 * 覆盖的契约：
 *   - A-01：`credential.used` 必须留痕——"这把出向凭证被用过"是追溯的关键事实；
 *   - A-03：刷新 `last_used_at` 与写审计在**同一个事务**里；
 *   - A-14 / A-16 / A-39：detail **不含**明文密钥 / `secret_ref` / `ciphertext`，
 *     只允许 §6 的 `credential.*` 那四个键（`key_prefix` 是唯一被放行的准敏感键）；
 *   - A-42：取不到的值写 `null`，不省略键；
 *   - 「用过」的口径：**解封成功**才算用过——解封失败说明这把凭证没被用成，
 *     记一条 `credential.used` 会把"取过"说成"用过"。
 *
 * 用例编号：TC-AUDIT-CRED-1 ~ TC-AUDIT-CRED-4（每个编号是一组断言，组名在 `describe` 标题上）。
 */

import type { Pool } from "pg";
import { FakePool, FIXTURE, requestContext } from "@agentvisor/test-utils/testing";

import type { SecretCipher } from "../src/application/secret-cipher";
import { PostgresOutboundCredentialResolver } from "../src/infrastructure/postgres-outbound-credential.resolver";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 记录解封调用的假信封。 */
class RecordingCipher implements SecretCipher {
  readonly opened: { ciphertext: Buffer; kek_id: string; aad: string }[] = [];

  async seal(plaintext: string, _aad: string): Promise<{ ciphertext: Buffer; kek_id: string }> {
    return { ciphertext: Buffer.from(plaintext), kek_id: "kek-1" };
  }

  async open(sealed: { ciphertext: Buffer; kek_id: string }, aad: string): Promise<string> {
    this.opened.push({ ciphertext: sealed.ciphertext, kek_id: sealed.kek_id, aad });
    return sealed.ciphertext.toString("utf8");
  }
}

/** 解封必定失败的假信封。 */
class FailingCipher implements SecretCipher {
  async seal(plaintext: string, _aad: string): Promise<{ ciphertext: Buffer; kek_id: string }> {
    return { ciphertext: Buffer.from(plaintext), kek_id: "kek-1" };
  }

  async open(): Promise<string> {
    throw new Error("解封失败（密钥服务不可用）");
  }
}

/** 一行可用的出向凭证。 */
function credentialRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: FIXTURE.credential_id,
    type: "api_key",
    secret_ref: "secret://project/p/reviewer",
    ciphertext: Buffer.from("sk_live_ab12_secret"),
    kek_id: "kek-1",
    key_prefix: "sk_l",
    rotated_from: null,
    ...overrides,
  };
}

/** 取出审计那条 INSERT 的参数。 */
function auditParams(pool: FakePool): readonly unknown[] {
  const query = pool
    .businessQueries()
    .find((item) => item.sql.includes("INSERT INTO audit_events"));
  return query?.params ?? [];
}

/** 审计的 `detail`（第 10 个参数，JSONB）。 */
function auditDetail(pool: FakePool): Record<string, unknown> {
  const params = auditParams(pool);
  const raw = params[9];
  return typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

describe("TC-AUDIT-CRED-1 凭证被真的用掉时留痕", () => {
  it("解封成功后写 credential.used", async () => {
    const pool = new FakePool([
      { contains: "FROM agent_credentials_outbound", rows: [credentialRow()] },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    expect(auditParams(pool)[5]).toBe("credential.used");
  });

  it("资源类型是 credential，资源 id 是那把凭证", async () => {
    const pool = new FakePool([
      { contains: "FROM agent_credentials_outbound", rows: [credentialRow()] },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    const params = auditParams(pool);
    expect(params[6]).toBe("credential");
    expect(params[7]).toBe(FIXTURE.credential_id);
  });

  it("刷新 last_used_at 与写审计在**同一个事务**里", async () => {
    const pool = new FakePool([
      { contains: "FROM agent_credentials_outbound", rows: [credentialRow()] },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    const kinds = pool.recorded.map((query) => query.sql.trim().toUpperCase());
    const updateIndex = pool.recorded.findIndex((query) =>
      query.sql.includes("UPDATE agent_credentials_outbound"),
    );
    const auditIndex = pool.recorded.findIndex((query) =>
      query.sql.includes("INSERT INTO audit_events"),
    );
    // 解析流程有**两个**事务：先查库（解封在事务外），再刷新 `last_used_at` + 写审计。
    // 这里断言的是**第二个**事务：UPDATE 与审计 INSERT 落在同一个 BEGIN/COMMIT 之间。
    const begin = kinds.lastIndexOf("BEGIN", updateIndex);
    const commit = kinds.indexOf("COMMIT", auditIndex);
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(updateIndex).toBeGreaterThan(begin);
    expect(auditIndex).toBeGreaterThan(updateIndex);
    expect(commit).toBeGreaterThan(auditIndex);
  });
});

describe("TC-AUDIT-CRED-2 detail 的键集合与内容", () => {
  it("detail 恰好四个键（§6 的 credential.* 闭集）", async () => {
    const pool = new FakePool([
      { contains: "FROM agent_credentials_outbound", rows: [credentialRow()] },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    expect(Object.keys(auditDetail(pool)).sort()).toEqual([
      "credential_type",
      "direction",
      "key_prefix",
      "rotated_from",
    ]);
  });

  it("direction 恒为 outbound，credential_type 取库里的类型", async () => {
    const pool = new FakePool([
      { contains: "FROM agent_credentials_outbound", rows: [credentialRow({ type: "oauth2" })] },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "oauth2",
      secret_ref: "secret://project/p/reviewer",
    });

    const detail = auditDetail(pool);
    expect(detail["direction"]).toBe("outbound");
    expect(detail["credential_type"]).toBe("oauth2");
  });

  it("key_prefix 写进 detail（A-14 明确允许的准敏感键）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_credentials_outbound",
        rows: [credentialRow({ key_prefix: "sk_l" })],
      },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    expect(auditDetail(pool)["key_prefix"]).toBe("sk_l");
  });

  it("没有轮换来源时写 null 而不是省略键（A-42）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_credentials_outbound",
        rows: [credentialRow({ rotated_from: null })],
      },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    const detail = auditDetail(pool);
    expect("rotated_from" in detail).toBe(true);
    expect(detail["rotated_from"]).toBeNull();
  });

  it("轮换来源有值时按原值写", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_credentials_outbound",
        rows: [credentialRow({ rotated_from: "cred_previous" })],
      },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    expect(auditDetail(pool)["rotated_from"]).toBe("cred_previous");
  });
});

describe("TC-AUDIT-CRED-3 明文与密文绝不入审计", () => {
  it("detail 里没有明文密钥 / secret_ref / ciphertext", async () => {
    const pool = new FakePool([
      { contains: "FROM agent_credentials_outbound", rows: [credentialRow()] },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    const serialized = JSON.stringify(auditDetail(pool));
    expect(serialized).not.toContain("sk_live_ab12_secret");
    expect(serialized).not.toContain("secret://");
    expect(serialized).not.toContain("ciphertext");
  });
});

describe("TC-AUDIT-CRED-4 「用过」的口径", () => {
  it("解封失败 → 不写 credential.used（取过 ≠ 用过）", async () => {
    const pool = new FakePool([
      { contains: "FROM agent_credentials_outbound", rows: [credentialRow()] },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new FailingCipher());

    await expect(
      resolver.resolve(CTX, {
        agent_id: FIXTURE.agent_id,
        auth_type: "api_key",
        secret_ref: "secret://project/p/reviewer",
      }),
    ).rejects.toThrow("解封失败");
    expect(auditParams(pool)).toHaveLength(0);
  });

  it("没有可用凭证 → 不写 credential.used", async () => {
    const pool = new FakePool();
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    const auth = await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    expect(auth).toBeNull();
    expect(auditParams(pool)).toHaveLength(0);
  });

  it("托管形态（明文在密钥服务里）→ 不写 credential.used", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_credentials_outbound",
        rows: [credentialRow({ ciphertext: null, kek_id: null })],
      },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    const auth = await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    expect(auth).toBeNull();
    expect(auditParams(pool)).toHaveLength(0);
  });
});
