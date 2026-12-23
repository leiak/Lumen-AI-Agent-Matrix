/**
 * 审计详情脱敏测试。
 *
 * 契约依据：
 *   - ADR-0006 §29：**凭证哈希不入日志、不入审计详情**；
 *   - `docs/platform/audit-events.md` §6：`credential.*` 动作的 detail **允许**写
 *     `key_prefix`（只允许 `key_prefix`、凭证类型、方向、轮换来源 ID）；
 *   - 规则 ES-61：禁止在日志 / 错误包络 / 审计事件中输出密钥明文。
 *
 * 用例编号：TC-CRED-AUDIT-SAN-1 ~ TC-CRED-AUDIT-SAN-3。
 */

import { sanitizeAuditDetail } from "../../src/application/audit/audit-sink";

describe("审计详情脱敏", () => {
  describe("TC-CRED-AUDIT-SAN-1 敏感字段整体删除", () => {
    it("key_hash / key_lookup / ciphertext / secret_ref / plaintext 一律删除", () => {
      const detail = sanitizeAuditDetail({
        key_hash: "$argon2id$secret",
        key_lookup: "0".repeat(64),
        ciphertext: "enc",
        secret_ref: "secret://tenant/t1/credential/c1",
        plaintext: "sk_live_ab12_secret",
        credential_type: "api_key",
      });

      expect(detail).toEqual({ credential_type: "api_key" });
    });

    it("嵌套对象里的敏感字段同样删除", () => {
      const detail = sanitizeAuditDetail({
        nested: { key_hash: "h", credential_type: "api_key" },
      });

      expect(detail["nested"]).toEqual({ credential_type: "api_key" });
    });

    it("数组里的敏感字段同样删除", () => {
      const detail = sanitizeAuditDetail({
        items: [{ ciphertext: "enc", credential_type: "api_key" }],
      });

      expect(detail["items"]).toEqual([{ credential_type: "api_key" }]);
    });
  });

  describe("TC-CRED-AUDIT-SAN-2 key_prefix 是允许的", () => {
    it("key_prefix **保留**（audit-events §6 明确允许写）", () => {
      const detail = sanitizeAuditDetail({
        credential_type: "api_key",
        direction: "outbound",
        key_prefix: "sk_test_ab12",
      });

      expect(detail).toEqual({
        credential_type: "api_key",
        direction: "outbound",
        key_prefix: "sk_test_ab12",
      });
    });

    it("嵌套里的 key_prefix 也保留", () => {
      const detail = sanitizeAuditDetail({ nested: { key_prefix: "sk_test_ab12" } });

      expect(detail["nested"]).toEqual({ key_prefix: "sk_test_ab12" });
    });
  });

  describe("TC-CRED-AUDIT-SAN-3 只放行精确的 key_prefix", () => {
    it("别的含 'key' 的键仍然删除（放行不能变成通配）", () => {
      const detail = sanitizeAuditDetail({
        key: "sk_live_ab12_secret",
        api_key: "sk_live_ab12_secret",
        my_key: "sk_live_ab12_secret",
        key_prefix: "sk_test_ab12",
      });

      expect(detail).toEqual({ key_prefix: "sk_test_ab12" });
    });
  });
});
