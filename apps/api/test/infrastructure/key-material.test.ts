/**
 * 密钥材料派生层的契约测试。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §5.1（Agent Key 格式）、§5.4.1（bootstrap key 发放）；
 *   - `docs/security/secrets-config.md` §4.3；
 *   - 规则 AS-14 / C-71（两列各司其职）。
 *
 * ## 这个套件在守什么
 *
 * 认证语义测试为了快，用的是**便宜参数**的 argon2 夹具
 * （见 `test/support/argon2-fixture.ts`）。那就必须有人在**两侧**兜底：
 *
 *   1. **生产成本不能回退** —— 生产必须仍然是 `argon2id / m=65536, t=3, p=1`。
 *      有人为了"跑得快"把 `ARGON2_OPTIONS` 调小，这条断言立刻红。
 *   2. **便宜夹具与生产校验路径必须兼容** —— 生产的 `verifyKeyMaterial`
 *      要能验过便宜夹具造出来的哈希，否则测试夹具会在**别的**地方
 *      （而不是这里）以"校验失败"的形式诡异爆炸。
 *
 * 这两条合起来才是完整的：**测试跑得快** 与 **生产强度不打折** 互不干扰。
 */

import { createHmac } from "node:crypto";

import {
  deriveKeyMaterial,
  generateKey,
  verifyKeyMaterial,
} from "../../src/infrastructure/credentials/key-material";
import { hashTestKeyMaterial, lookupTestKeyMaterial } from "../support/argon2-fixture";

const PEPPER = "p".repeat(32);

/**
 * 这个套件**故意**跑生产强度的 argon2id（m=64 MiB），因为它守的就是生产成本。
 * 生产强度的一次哈希在满载机器上可能越过 jest 默认的 5s 门槛，
 * 所以这里显式放宽**本套件**的超时——放宽的是**时间**，不是**断言**。
 */
jest.setTimeout(30_000);

/** 生产 argon2id 参数在编码哈希里的前缀（`$argon2id$v=19$m=65536,t=3,p=1$`）。 */
const PROD_ARGON2_PREFIX = "$argon2id$v=19$m=65536,t=3,p=1$";

describe("deriveKeyMaterial —— 生产参数", () => {
  it("哈希是 argon2id，且成本参数与 ARGON2_OPTIONS 一致（m=65536, t=3, p=1）", async () => {
    const material = await deriveKeyMaterial(PEPPER, "ak_probe_0011_2233");
    expect(material.key_hash.startsWith(PROD_ARGON2_PREFIX)).toBe(true);
  });

  it("同一把密钥两次派生的哈希不同（盐随机，不能反查）", async () => {
    const a = await deriveKeyMaterial(PEPPER, "ak_probe_0011_2233");
    const b = await deriveKeyMaterial(PEPPER, "ak_probe_0011_2233");
    expect(a.key_hash).not.toBe(b.key_hash);
  });

  it("key_lookup 是 HMAC-SHA256(pepper, 明文)，与哈希无关且可索引", async () => {
    const material = await deriveKeyMaterial(PEPPER, "ak_probe_0011_2233");
    expect(material.key_lookup).toBe(
      createHmac("sha256", PEPPER).update("ak_probe_0011_2233", "utf8").digest("hex"),
    );
  });

  it("pepper 不同 → key_lookup 不同（pepper 参与反查）", async () => {
    const a = await deriveKeyMaterial(PEPPER, "ak_probe_0011_2233");
    const b = await deriveKeyMaterial("q".repeat(32), "ak_probe_0011_2233");
    expect(a.key_lookup).not.toBe(b.key_lookup);
  });
});

describe("verifyKeyMaterial —— 校验", () => {
  it("明文正确 → 通过", async () => {
    const material = await deriveKeyMaterial(PEPPER, "ak_probe_0011_2233");
    await expect(verifyKeyMaterial(PEPPER, material, "ak_probe_0011_2233")).resolves.toBe(true);
  });

  it("明文错误 → 拒绝", async () => {
    const material = await deriveKeyMaterial(PEPPER, "ak_probe_0011_2233");
    await expect(verifyKeyMaterial(PEPPER, material, "ak_probe_0011_2233x")).resolves.toBe(false);
  });

  it("pepper 错误 → 拒绝（pepper 是密码材料的一部分）", async () => {
    const material = await deriveKeyMaterial(PEPPER, "ak_probe_0011_2233");
    await expect(verifyKeyMaterial("q".repeat(32), material, "ak_probe_0011_2233")).resolves.toBe(
      false,
    );
  });
});

describe("测试夹具与生产校验路径的兼容性", () => {
  it("生产校验路径能验过便宜参数的测试夹具（认证语义测试因此可以跑得快）", async () => {
    const key = "ak_test_ab12_00112233445566778899aabbccddeeff";
    const key_hash = await hashTestKeyMaterial(PEPPER, key);
    const key_lookup = lookupTestKeyMaterial(PEPPER, key);
    await expect(verifyKeyMaterial(PEPPER, { key_hash, key_lookup }, key)).resolves.toBe(true);
  });

  it("便宜夹具的反查列与生产反查列一致（反查不依赖 argon2 参数）", async () => {
    const key = "ak_test_ab12_00112233445566778899aabbccddeeff";
    expect(lookupTestKeyMaterial(PEPPER, key)).toBe(
      createHmac("sha256", PEPPER).update(key, "utf8").digest("hex"),
    );
  });
});

describe("generateKey —— 格式", () => {
  it("密钥形如 <prefix>_<4 位前缀段>_<32 位随机段>，且展示前缀是其前缀", () => {
    const generated = generateKey("ak_");
    expect(generated.key).toMatch(/^ak_[0-9a-f]{4}_[0-9a-f]{32}$/);
    expect(generated.key.startsWith(generated.key_prefix)).toBe(true);
  });

  it("前缀末尾多余的下划线会被去掉（不拼出 ak__ab12）", () => {
    const generated = generateKey("ak__");
    expect(generated.key).toMatch(/^ak_[0-9a-f]{4}_[0-9a-f]{32}$/);
  });
});
