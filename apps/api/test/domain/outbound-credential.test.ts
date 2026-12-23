/**
 * 出向凭证状态机测试（纯领域逻辑）。
 *
 * 契约依据：
 *   - `docs/security/secrets-config.md` §4.3（两张凭证表）、§5（轮换与双活窗口）；
 *   - `docs/security/auth-security.md` §6（出向凭证 = 信封加密）、§8（轮换）；
 *   - 规则 SC-22：**双活窗口只对入向有实际意义**，出向凭证轮换时旧密文**立即作废**。
 *
 * 用例编号：TC-CRED-OUT-DOM-1 ~ TC-CRED-OUT-DOM-7。
 */

import {
  allowedOutboundActions,
  effectiveOutboundStatus,
  resolveOutboundCredentialTransition,
} from "../../src/domain/credentials/outbound-credential";
import {
  isValidSecretRef,
  parseSecretRef,
  SECRET_REF_SCOPES,
} from "../../src/domain/credentials/secret-ref";

describe("出向凭证状态机", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");

  describe("TC-CRED-OUT-DOM-1 生效状态", () => {
    it("active 且未到有效期 → active", () => {
      expect(
        effectiveOutboundStatus({ status: "active", expires_at: "2026-01-02T00:00:00.000Z" }, now),
      ).toBe("active");
    });

    it("active 但已过 expires_at → expired（惰性收敛，不依赖后台作业）", () => {
      expect(
        effectiveOutboundStatus({ status: "active", expires_at: "2025-12-31T23:59:59.000Z" }, now),
      ).toBe("expired");
    });

    it("revoked 恒为 revoked——即便有效期未到", () => {
      expect(
        effectiveOutboundStatus({ status: "revoked", expires_at: "2026-01-02T00:00:00.000Z" }, now),
      ).toBe("revoked");
    });

    it("没有 expires_at 的 active 凭证永不自动过期", () => {
      expect(effectiveOutboundStatus({ status: "active" }, now)).toBe("active");
    });
  });

  describe("TC-CRED-OUT-DOM-2 可用动作", () => {
    it("active → 可 rotate 可 revoke", () => {
      expect(allowedOutboundActions({ status: "active" }, now)).toEqual(["rotate", "revoke"]);
    });

    it("expired → 无可用动作", () => {
      expect(
        allowedOutboundActions({ status: "active", expires_at: "2025-12-31T23:59:59.000Z" }, now),
      ).toEqual([]);
    });

    it("revoked → 无可用动作", () => {
      expect(allowedOutboundActions({ status: "revoked" }, now)).toEqual([]);
    });
  });

  describe("TC-CRED-OUT-DOM-3 轮换迁移", () => {
    it("active 上轮换 → 允许，旧凭证目标态是 revoked（SC-22：立即作废，无双活窗口）", () => {
      const transition = resolveOutboundCredentialTransition({ status: "active" }, "rotate", now);

      expect(transition.allowed).toBe(true);
      expect(transition.idempotent).toBe(false);
      expect(transition.current_status).toBe("active");
      expect(transition.target_status).toBe("revoked");
      expect(transition.allowed_actions).toEqual(["rotate", "revoke"]);
    });

    it("已过期的凭证不可轮换", () => {
      const transition = resolveOutboundCredentialTransition(
        { status: "active", expires_at: "2025-12-31T23:59:59.000Z" },
        "rotate",
        now,
      );

      expect(transition.allowed).toBe(false);
      expect(transition.current_status).toBe("expired");
      expect(transition.allowed_actions).toEqual([]);
    });

    it("已吊销的凭证不可轮换", () => {
      const transition = resolveOutboundCredentialTransition({ status: "revoked" }, "rotate", now);

      expect(transition.allowed).toBe(false);
      expect(transition.current_status).toBe("revoked");
      expect(transition.target_status).toBe("revoked");
    });
  });

  describe("TC-CRED-OUT-DOM-4 吊销迁移", () => {
    it("active 上吊销 → 允许，目标态 revoked", () => {
      const transition = resolveOutboundCredentialTransition({ status: "active" }, "revoke", now);

      expect(transition.allowed).toBe(true);
      expect(transition.idempotent).toBe(false);
      expect(transition.target_status).toBe("revoked");
    });

    it("已吊销再吊销 → 幂等命中（不写库、不写审计）", () => {
      const transition = resolveOutboundCredentialTransition({ status: "revoked" }, "revoke", now);

      expect(transition.allowed).toBe(true);
      expect(transition.idempotent).toBe(true);
      expect(transition.target_status).toBe("revoked");
    });

    it("已过期再吊销 → 幂等 no-op（凭证本就已不可用）", () => {
      const transition = resolveOutboundCredentialTransition(
        { status: "active", expires_at: "2025-12-31T23:59:59.000Z" },
        "revoke",
        now,
      );

      expect(transition.allowed).toBe(true);
      expect(transition.idempotent).toBe(true);
      expect(transition.current_status).toBe("expired");
    });
  });

  describe("TC-CRED-OUT-DOM-5 非法迁移自解释", () => {
    it("迁移结果带上 current_status 与 allowed_actions，调用方不必再查文档", () => {
      const transition = resolveOutboundCredentialTransition({ status: "revoked" }, "rotate", now);

      expect(transition.current_status).toBe("revoked");
      expect(transition.attempted_action).toBe("rotate");
      expect(transition.allowed_actions).toEqual([]);
    });
  });

  describe("TC-CRED-OUT-DOM-6 过期判定边界", () => {
    it("expires_at 恰好等于当前时刻 → 已过期（边界含在过期侧）", () => {
      expect(
        effectiveOutboundStatus({ status: "active", expires_at: now.toISOString() }, now),
      ).toBe("expired");
    });

    it("非法 expires_at 字符串按**已过期**处理（fail-closed：宁可不许用，不误放行）", () => {
      expect(effectiveOutboundStatus({ status: "active", expires_at: "not-a-date" }, now)).toBe(
        "expired",
      );
    });
  });

  describe("TC-CRED-OUT-DOM-7 secret_ref 语法", () => {
    it("合法引用解析出 scope / id / name 三段", () => {
      const parsed = parseSecretRef("secret://tenant/tnt_01HZY/cred_01HZY");

      expect(parsed).toEqual({
        scope: "tenant",
        id: "tnt_01HZY",
        name: "cred_01HZY",
      });
    });

    it("`name` 段**不得**含 `/`——四段式引用（`…/credential/<id>`）非法", () => {
      // 平台自己生成的出向凭证引用曾经是四段式，过不了自己的校验器。
      // 这条用例把那类形态钉死为非法，防止它再被拼出来。
      expect(parseSecretRef("secret://tenant/tnt_01HZY/credential/cred_01HZY")).toBeNull();
      expect(isValidSecretRef("secret://tenant/tnt_01HZY/credential/cred_01HZY")).toBe(false);
    });

    it("作用域闭集只有 5 个取值——**不含** `instance`（SC-09）", () => {
      expect([...SECRET_REF_SCOPES]).toEqual([
        "platform",
        "tenant",
        "project",
        "environment",
        "deployment",
      ]);
      expect(parseSecretRef("secret://instance/inst_01HZY/key")).toBeNull();
    });

    it("语法非法 → `null`（**不抛异常**：调用方按入参非法处理，报 `10001` 而不是 `50007`）", () => {
      expect(parseSecretRef("not-a-secret-ref")).toBeNull();
      expect(parseSecretRef("secret://tenant/tnt_01HZY")).toBeNull();
      expect(parseSecretRef("secret://tenant/tnt_01HZY/")).toBeNull();
      expect(parseSecretRef("")).toBeNull();
    });

    it("`isValidSecretRef` 与 `parseSecretRef` 的判定口径一致", () => {
      for (const value of [
        "secret://platform/plat/vault_kek",
        "secret://tenant/tnt_01HZY/key",
        "secret://project/prj_01HZY/key",
        "secret://environment/env_01HZY/key",
        "secret://deployment/dep_01HZY/key",
      ]) {
        expect(isValidSecretRef(value)).toBe(true);
        expect(parseSecretRef(value)).not.toBeNull();
      }
    });
  });
});
