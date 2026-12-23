/**
 * 自举凭证签发器（基础设施层）测试。
 *
 * 覆盖的契约：
 *   - AS-14 / C-71：两列各司其职——`key_lookup` 确定性可反查，`key_hash` 随机盐只用于校验；
 *   - auth-security §5.1：明文格式 `<prefix><4 hex>_<32 hex>`，前缀段只用于展示；
 *   - AS-30：到期时刻由**调用方**（用例层）算好后传入，签发器原样采用；
 *   - ADR-0006 §29：明文只存在于返回值里，不落库、不进日志。
 *
 * 用例编号：TC-BOOT-ISS-1 ~ TC-BOOT-ISS-4。
 */

import { createHmac } from "node:crypto";
import argon2 from "argon2";

import { Argon2BootstrapKeyIssuer } from "../../src/infrastructure/credentials/bootstrap-key-issuer";
import { requestContext } from "../support/fakes";

const PEPPER = "p".repeat(32);

/**
 * 本套件跑的是**生产强度**的 argon2id（m=64 MiB）——因为它守的就是签发器的
 * 真实成本。生产强度的一次哈希在满载机器上可能越过 jest 默认的 5s 门槛，
 * 所以显式放宽**本套件**的超时：放宽的是**时间**，不是**断言**。
 */
jest.setTimeout(30_000);

function issuer(overrides: Partial<{ pepper: string; keyPrefix: string }> = {}) {
  return new Argon2BootstrapKeyIssuer({
    pepper: overrides.pepper ?? PEPPER,
    keyPrefix: overrides.keyPrefix ?? "ak_live",
  });
}

describe("Argon2BootstrapKeyIssuer —— 构造期校验", () => {
  it("pepper 短于 32 字节 → 直接拒绝启动（弱 pepper 会毁掉全部凭证）", () => {
    expect(() => issuer({ pepper: "short" })).toThrow(/32/);
  });

  it("前缀末尾的下划线不重复拼接（默认前缀 `ak_` 不产生 `ak__ab12`）", async () => {
    const issued = await issuer({ keyPrefix: "ak_" }).issue(requestContext(), {
      expires_at: "2026-01-02T00:00:00.000Z",
    });

    expect(issued.key_prefix).toMatch(/^ak_[0-9a-f]{4}$/);
  });

  it("合法参数 → 构造成功", () => {
    expect(() => issuer()).not.toThrow();
  });
});

describe("TC-BOOT-ISS-1 明文格式", () => {
  it("明文格式为 `<prefix>_<4 hex>_<32 hex>`，前缀段可用于展示", async () => {
    const issued = await issuer().issue(requestContext(), {
      expires_at: "2026-01-02T00:00:00.000Z",
    });

    expect(issued.key).toMatch(/^ak_live_[0-9a-f]{4}_[0-9a-f]{32}$/);
    expect(issued.key_prefix).toMatch(/^ak_live_[0-9a-f]{4}$/);
    expect(issued.key.startsWith(`${issued.key_prefix}_`)).toBe(true);
    expect(issued.credential_id).toMatch(/^cred_[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("每次签发的明文都不同（随机段有熵）", async () => {
    const a = await issuer().issue(requestContext(), { expires_at: "2026-01-02T00:00:00.000Z" });
    const b = await issuer().issue(requestContext(), { expires_at: "2026-01-02T00:00:00.000Z" });

    expect(a.key).not.toBe(b.key);
    expect(a.key_hash).not.toBe(b.key_hash);
  });
});

describe("TC-BOOT-ISS-2 两列各司其职（C-71）", () => {
  it("key_hash 是 argon2id（不可反查），key_lookup 是 HMAC-SHA256(pepper, key)（可反查）", async () => {
    const issued = await issuer().issue(requestContext(), {
      expires_at: "2026-01-02T00:00:00.000Z",
    });

    expect(issued.key_hash.startsWith("$argon2id$")).toBe(true);
    expect(issued.key_lookup).toBe(
      createHmac("sha256", PEPPER).update(issued.key, "utf8").digest("hex"),
    );
    expect(issued.key_lookup).not.toBe(issued.key_hash);
  });

  it("argon2id 的输入材料是 `pepper ‖ key`（pepper 不入库）", async () => {
    const issued = await issuer().issue(requestContext(), {
      expires_at: "2026-01-02T00:00:00.000Z",
    });

    expect(await argon2.verify(issued.key_hash, `${PEPPER}${issued.key}`)).toBe(true);
    expect(await argon2.verify(issued.key_hash, issued.key)).toBe(false);
  });
});

describe("TC-BOOT-ISS-3 有效期由调用方给（AS-30）", () => {
  it("到期时刻原样回传——签发器不参与有效期决策", async () => {
    const issued = await issuer().issue(requestContext(), {
      expires_at: "2026-01-02T06:00:00.000Z",
    });

    expect(issued.expires_at).toBe("2026-01-02T06:00:00.000Z");
  });
});

describe("TC-BOOT-ISS-4 明文边界", () => {
  it("返回对象里的 `key` 是唯一一处明文——哈希与反查值都不等于它", async () => {
    const issued = await issuer().issue(requestContext(), {
      expires_at: "2026-01-02T00:00:00.000Z",
    });

    expect(issued.key_hash).not.toContain(issued.key);
    expect(issued.key_lookup).not.toContain(issued.key);
    expect(JSON.stringify({ ...issued, key: "" })).not.toContain(issued.key);
  });
});
