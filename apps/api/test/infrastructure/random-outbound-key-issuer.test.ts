/**
 * 出向密钥签发器测试（随机生成）。
 *
 * 契约依据：`docs/security/auth-security.md` §5（入向 key 的格式约定）——
 * 出向沿用**同一套**格式约定，只换前缀：
 *   `key = <前缀>_<4 位十六进制前缀段>_<32 位十六进制随机段>`
 *   `key_prefix = <前缀>_<4 位十六进制前缀段>`
 * 前缀来自 `AUTH_OUTBOUND_KEY_PREFIX`（默认 `sk_`），末尾下划线会被去掉，
 * 避免拼出 `sk__ab12` 这种双下划线。
 *
 * 用例编号：TC-CRED-OUT-KEY-1 ~ TC-CRED-OUT-KEY-5。
 */

import { RandomOutboundKeyIssuer } from "../../src/infrastructure/credentials/random-outbound-key-issuer";

describe("出向密钥签发器", () => {
  const issuer = (prefix: string): RandomOutboundKeyIssuer => new RandomOutboundKeyIssuer(prefix);

  describe("TC-CRED-OUT-KEY-1 格式", () => {
    it("key 形如 <前缀>_<4 hex>_<32 hex>", async () => {
      const issued = await issuer("sk_").issue();

      expect(issued.key).toMatch(/^sk_[0-9a-f]{4}_[0-9a-f]{32}$/);
    });

    it("key_prefix 形如 <前缀>_<4 hex>", async () => {
      const issued = await issuer("sk_").issue();

      expect(issued.key_prefix).toMatch(/^sk_[0-9a-f]{4}$/);
    });
  });

  describe("TC-CRED-OUT-KEY-2 前缀段与随机段的关系", () => {
    it("key 以 key_prefix 开头", async () => {
      const issued = await issuer("sk_").issue();

      expect(issued.key.startsWith(`${issued.key_prefix}_`)).toBe(true);
    });

    it("key 的前缀段就是 key_prefix，随机段是 32 位", async () => {
      const issued = await issuer("sk_").issue();

      const match = /^([0-9a-z_]*_[0-9a-f]{4})_([0-9a-f]{32})$/.exec(issued.key);
      expect(match?.[1]).toBe(issued.key_prefix);
      expect(match?.[2]).toHaveLength(32);
    });
  });

  describe("TC-CRED-OUT-KEY-3 随机性", () => {
    it("两次签发得到不同的 key", async () => {
      const first = await issuer("sk_").issue();
      const second = await issuer("sk_").issue();

      expect(first.key).not.toBe(second.key);
    });
  });

  describe("TC-CRED-OUT-KEY-4 前缀归一", () => {
    it("配置值末尾的下划线被去掉（不拼出双下划线）", async () => {
      const issued = await issuer("sk_").issue();

      expect(issued.key_prefix).not.toContain("__");
      expect(issued.key).not.toContain("__");
    });

    it("配置值不带末尾下划线也能用", async () => {
      const issued = await issuer("sk").issue();

      expect(issued.key).toMatch(/^sk_[0-9a-f]{4}_[0-9a-f]{32}$/);
    });
  });

  describe("TC-CRED-OUT-KEY-5 空前缀兜底", () => {
    it("前缀为空 → 退化成不带前缀段的纯随机 key（不产生前导下划线）", async () => {
      const issued = await issuer("").issue();

      expect(issued.key).toMatch(/^[0-9a-f]{4}_[0-9a-f]{32}$/);
      expect(issued.key).not.toContain("__");
    });
  });
});
