/**
 * 入向 Agent Key 签发器测试。
 *
 * 覆盖的契约：
 *   - AS-14 / C-71：两列各司其职——`key_lookup` 确定性可反查，`key_hash` 随机盐只用于校验；
 *   - auth-security §5.1：明文格式 `<prefix><4 hex>_<32 hex>`，前缀段只用于展示；
 *   - ADR-0006 §29：明文只存在于返回值里，不落库、不进日志。
 */

import { createHmac } from "node:crypto";
import argon2 from "argon2";

import {
  Argon2AgentKeyIssuer,
  verifyInboundAgentKey,
} from "../../src/infrastructure/credentials/agent-key-issuer";
import { requestContext } from "../support/fakes";

const PEPPER = "p".repeat(32);

/**
 * 本套件跑的是**生产强度**的 argon2id（m=64 MiB）——因为它守的就是签发器的
 * 真实成本。生产强度的一次哈希在满载机器上可能越过 jest 默认的 5s 门槛，
 * 所以显式放宽**本套件**的超时：放宽的是**时间**，不是**断言**。
 */
jest.setTimeout(30_000);
const NOW = new Date("2026-01-01T00:00:00.000Z");

function issuer(
  overrides: Partial<{ pepper: string; keyPrefix: string; defaultTtlSeconds: number }> = {},
) {
  return new Argon2AgentKeyIssuer({
    pepper: overrides.pepper ?? PEPPER,
    keyPrefix: overrides.keyPrefix ?? "ak_live",
    defaultTtlSeconds: overrides.defaultTtlSeconds ?? 7776000,
    now: () => NOW,
  });
}

describe("Argon2AgentKeyIssuer —— 构造期校验", () => {
  it("pepper 短于 32 字节 → 直接拒绝启动（弱 pepper 会毁掉全部凭证）", () => {
    expect(() => issuer({ pepper: "short" })).toThrow(/32/);
  });

  it("前缀末尾的下划线不重复拼接（默认前缀 `ak_` 不产生 `ak__ab12`）", async () => {
    const issued = await issuer({ keyPrefix: "ak_" }).issue(requestContext(), {
      agent_id: "agt_1",
      ttlSeconds: 3600,
    });
    expect(issued.key_prefix).toMatch(/^ak_[0-9a-f]{4}$/);
  });

  it("keyPrefix 不以 ak_ 开头 → 拒绝（不满足 §5.1 的格式约束）", () => {
    expect(() => issuer({ keyPrefix: "live" })).toThrow(/ak_/);
  });

  it("合法参数 → 构造成功", () => {
    expect(() => issuer()).not.toThrow();
  });
});

describe("Argon2AgentKeyIssuer —— 签发", () => {
  it("明文格式为 `<prefix><4 hex>_<32 hex>`，前缀段可用于展示", async () => {
    const issued = await issuer().issue(requestContext(), {
      agent_id: "agt_1",
      ttlSeconds: 3600,
    });

    expect(issued.type).toBe("api_key");
    expect(issued.key).toMatch(/^ak_live_[0-9a-f]{4}_[0-9a-f]{32}$/);
    expect(issued.key_prefix).toMatch(/^ak_live_[0-9a-f]{4}$/);
    expect(issued.key.startsWith(`${issued.key_prefix}_`)).toBe(true);
    expect(issued.credential_id).toMatch(/^cred_[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("key_hash 是 argon2id（不可反查），key_lookup 是 HMAC-SHA256(pepper, key)（可反查）", async () => {
    const issued = await issuer().issue(requestContext(), {
      agent_id: "agt_1",
      ttlSeconds: 3600,
    });

    expect(issued.key_hash.startsWith("$argon2id$")).toBe(true);
    expect(issued.key_lookup).toBe(
      createHmac("sha256", PEPPER).update(issued.key, "utf8").digest("hex"),
    );
    // 两列不相等——这正是"不可用哈希反查"的原因（C-71）。
    expect(issued.key_lookup).not.toBe(issued.key_hash);
  });

  it("argon2id 的输入材料是 `pepper ‖ key`（pepper 不入库）", async () => {
    const issued = await issuer().issue(requestContext(), {
      agent_id: "agt_1",
      ttlSeconds: 3600,
    });

    expect(await argon2.verify(issued.key_hash, `${PEPPER}${issued.key}`)).toBe(true);
    // 少了 pepper 就验不过——这就是 pepper 丢失 = 全部凭证作废的机制。
    expect(await argon2.verify(issued.key_hash, issued.key)).toBe(false);
  });

  it("每次签发的明文都不同（随机段有熵）", async () => {
    const a = await issuer().issue(requestContext(), { agent_id: "agt_1", ttlSeconds: 3600 });
    const b = await issuer().issue(requestContext(), { agent_id: "agt_1", ttlSeconds: 3600 });
    expect(a.key).not.toBe(b.key);
    expect(a.key_hash).not.toBe(b.key_hash);
  });

  it("expires_at = 签发时刻 + ttl", async () => {
    const issued = await issuer().issue(requestContext(), {
      agent_id: "agt_1",
      ttlSeconds: 3600,
    });
    expect(issued.expires_at).toBe("2026-01-01T01:00:00.000Z");
  });

  it("ttl 传 0 或负数 → 回落到默认有效期", async () => {
    const issued = await issuer({ defaultTtlSeconds: 7200 }).issue(requestContext(), {
      agent_id: "agt_1",
      ttlSeconds: 0,
    });
    expect(issued.expires_at).toBe("2026-01-01T02:00:00.000Z");
  });
});

describe("TC-KEY-ISS-1 显式到期时刻", () => {
  it("显式给出 expires_at → 原样采用，不受 ttlSeconds 影响", async () => {
    const issued = await issuer().issue(requestContext(), {
      agent_id: "agt_1",
      ttlSeconds: 3600,
      expires_at: "2027-06-01T00:00:00.000Z",
    });

    expect(issued.expires_at).toBe("2027-06-01T00:00:00.000Z");
  });

  it("expires_at = null → 永不过期（expires_at 为 undefined）", async () => {
    const issued = await issuer().issue(requestContext(), {
      agent_id: "agt_1",
      ttlSeconds: 3600,
      expires_at: null,
    });

    expect(issued.expires_at).toBeUndefined();
  });

  it("expires_at 缺省 → 仍按 ttlSeconds 推导（向后兼容）", async () => {
    const issued = await issuer().issue(requestContext(), {
      agent_id: "agt_1",
      ttlSeconds: 3600,
    });

    expect(issued.expires_at).toBe("2026-01-01T01:00:00.000Z");
  });
});

describe("verifyInboundAgentKey", () => {
  it("正确的 key → 校验通过", async () => {
    const issued = await issuer().issue(requestContext(), { agent_id: "agt_1", ttlSeconds: 3600 });
    const ok = await verifyInboundAgentKey(
      PEPPER,
      { key_hash: issued.key_hash, key_lookup: issued.key_lookup },
      issued.key,
    );
    expect(ok).toBe(true);
  });

  it("key 错误 → 校验失败（lookup 就不匹配，短路在 argon2 之前）", async () => {
    const issued = await issuer().issue(requestContext(), { agent_id: "agt_1", ttlSeconds: 3600 });
    const ok = await verifyInboundAgentKey(
      PEPPER,
      { key_hash: issued.key_hash, key_lookup: issued.key_lookup },
      `${issued.key}x`,
    );
    expect(ok).toBe(false);
  });

  it("key_lookup 对不上 → 直接失败，不做 argon2 校验", async () => {
    const issued = await issuer().issue(requestContext(), { agent_id: "agt_1", ttlSeconds: 3600 });
    const ok = await verifyInboundAgentKey(
      PEPPER,
      { key_hash: issued.key_hash, key_lookup: "0".repeat(64) },
      issued.key,
    );
    expect(ok).toBe(false);
  });

  it("key_hash 损坏 → 视为校验失败，不抛错", async () => {
    const issued = await issuer().issue(requestContext(), { agent_id: "agt_1", ttlSeconds: 3600 });
    const ok = await verifyInboundAgentKey(
      PEPPER,
      { key_hash: "not-an-argon2-hash", key_lookup: issued.key_lookup },
      issued.key,
    );
    expect(ok).toBe(false);
  });

  it("pepper 不一致 → 校验失败", async () => {
    const issued = await issuer().issue(requestContext(), { agent_id: "agt_1", ttlSeconds: 3600 });
    const ok = await verifyInboundAgentKey(
      "q".repeat(32),
      { key_hash: issued.key_hash, key_lookup: issued.key_lookup },
      issued.key,
    );
    expect(ok).toBe(false);
  });
});
