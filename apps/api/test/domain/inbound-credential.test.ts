/**
 * 入向凭证状态机测试（纯领域逻辑）。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §5（Agent Key 生命周期）、§8（轮换与双活窗口）；
 *   - `docs/security/secrets-config.md` §5（轮换与双活窗口）；
 *   - 规则 AS-21：窗口 = `AUTH_CREDENTIAL_GRACE_MULTIPLIER` × `heartbeat_interval_sec`；
 *   - 规则 AS-22：明文仅在创建 / 轮换响应返回一次。
 *
 * 用例编号：TC-CRED-IN-DOM-1 ~ TC-CRED-IN-DOM-7。
 */

import {
  allowedInboundActions,
  computeInboundGraceWindow,
  effectiveInboundStatus,
  resolveInboundCredentialTransition,
  resolveInboundGraceExpiry,
} from "../../src/domain/credentials/inbound-credential";

describe("入向凭证状态机", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");

  describe("TC-CRED-IN-DOM-1 生效状态", () => {
    it("active 且未到有效期 → active", () => {
      expect(
        effectiveInboundStatus({ status: "active", expires_at: "2026-01-02T00:00:00.000Z" }, now),
      ).toBe("active");
    });

    it("active 但已过 expires_at → expired（惰性收敛，不依赖后台作业）", () => {
      expect(
        effectiveInboundStatus({ status: "active", expires_at: "2025-12-31T23:59:59.000Z" }, now),
      ).toBe("expired");
    });

    it("revoked 恒为 revoked——即便有效期未到", () => {
      expect(
        effectiveInboundStatus({ status: "revoked", expires_at: "2026-01-02T00:00:00.000Z" }, now),
      ).toBe("revoked");
    });

    it("没有 expires_at 的 active 凭证永不自动过期", () => {
      expect(effectiveInboundStatus({ status: "active" }, now)).toBe("active");
    });
  });

  describe("TC-CRED-IN-DOM-2 可用动作", () => {
    it("active → 可 rotate 可 revoke", () => {
      expect(allowedInboundActions({ status: "active" }, now)).toEqual(["rotate", "revoke"]);
    });

    it("expired → 无可用动作", () => {
      expect(
        allowedInboundActions({ status: "active", expires_at: "2025-12-31T23:59:59.000Z" }, now),
      ).toEqual([]);
    });

    it("revoked → 无可用动作", () => {
      expect(allowedInboundActions({ status: "revoked" }, now)).toEqual([]);
    });
  });

  describe("TC-CRED-IN-DOM-3 轮换迁移", () => {
    it("active 上轮换 → 允许，旧凭证在双活窗口内**保持 active**（与出向立即作废相反）", () => {
      const transition = resolveInboundCredentialTransition({ status: "active" }, "rotate", now);

      expect(transition.allowed).toBe(true);
      expect(transition.idempotent).toBe(false);
      expect(transition.current_status).toBe("active");
      expect(transition.target_status).toBe("active");
      expect(transition.allowed_actions).toEqual(["rotate", "revoke"]);
    });

    it("轮换**永远不是幂等命中**——它每次都产生一把新密钥", () => {
      const transition = resolveInboundCredentialTransition({ status: "active" }, "rotate", now);

      expect(transition.idempotent).toBe(false);
    });

    it("已过期的凭证不可轮换", () => {
      const transition = resolveInboundCredentialTransition(
        { status: "active", expires_at: "2025-12-31T23:59:59.000Z" },
        "rotate",
        now,
      );

      expect(transition.allowed).toBe(false);
      expect(transition.current_status).toBe("expired");
      expect(transition.allowed_actions).toEqual([]);
    });

    it("已吊销的凭证不可轮换", () => {
      const transition = resolveInboundCredentialTransition({ status: "revoked" }, "rotate", now);

      expect(transition.allowed).toBe(false);
      expect(transition.current_status).toBe("revoked");
      expect(transition.target_status).toBe("revoked");
    });
  });

  describe("TC-CRED-IN-DOM-4 吊销迁移", () => {
    it("active 上吊销 → 允许，目标态 revoked（**立即**生效，不等双活窗口）", () => {
      const transition = resolveInboundCredentialTransition({ status: "active" }, "revoke", now);

      expect(transition.allowed).toBe(true);
      expect(transition.idempotent).toBe(false);
      expect(transition.target_status).toBe("revoked");
    });

    it("已吊销再吊销 → 幂等命中（不写库、不写审计）", () => {
      const transition = resolveInboundCredentialTransition({ status: "revoked" }, "revoke", now);

      expect(transition.allowed).toBe(true);
      expect(transition.idempotent).toBe(true);
      expect(transition.target_status).toBe("revoked");
    });

    it("已过期再吊销 → 幂等 no-op（凭证本就已不可用）", () => {
      const transition = resolveInboundCredentialTransition(
        { status: "active", expires_at: "2025-12-31T23:59:59.000Z" },
        "revoke",
        now,
      );

      expect(transition.allowed).toBe(true);
      expect(transition.idempotent).toBe(true);
      expect(transition.current_status).toBe("expired");
    });
  });

  describe("TC-CRED-IN-DOM-5 非法迁移自解释", () => {
    it("迁移结果带上 current_status 与 allowed_actions，调用方不必再查文档", () => {
      const transition = resolveInboundCredentialTransition({ status: "revoked" }, "rotate", now);

      expect(transition.current_status).toBe("revoked");
      expect(transition.attempted_action).toBe("rotate");
      expect(transition.allowed_actions).toEqual([]);
    });
  });

  describe("TC-CRED-IN-DOM-6 双活窗口计算", () => {
    it("窗口 = 倍数 × 心跳间隔（默认 2 × 30 = 60 秒）", () => {
      const window = computeInboundGraceWindow({
        now,
        heartbeatIntervalSec: 30,
        multiplier: 2,
      });

      expect(window.grace_seconds).toBe(60);
      expect(window.grace_until).toBe("2026-01-01T00:01:00.000Z");
    });

    it("智能体**没有活跃版本**（心跳无从谈起）→ 窗口为 0，旧凭证立即失效", () => {
      const window = computeInboundGraceWindow({
        now,
        heartbeatIntervalSec: null,
        multiplier: 2,
      });

      expect(window.grace_seconds).toBe(0);
      expect(window.grace_until).toBe("2026-01-01T00:00:00.000Z");
    });

    it("倍数是配置驱动的——改成 3 就是 3 倍窗口", () => {
      const window = computeInboundGraceWindow({
        now,
        heartbeatIntervalSec: 30,
        multiplier: 3,
      });

      expect(window.grace_seconds).toBe(90);
    });

    it("倍数小于 1 → 抛错（配置错误必须显式失败，不能悄悄退化成 0）", () => {
      expect(() =>
        computeInboundGraceWindow({ now, heartbeatIntervalSec: 30, multiplier: 0 }),
      ).toThrow();
    });

    it("心跳间隔非正数 → 抛错", () => {
      expect(() =>
        computeInboundGraceWindow({ now, heartbeatIntervalSec: 0, multiplier: 2 }),
      ).toThrow();
    });
  });

  describe("TC-CRED-IN-DOM-7 双活窗口后的旧凭证有效期", () => {
    it("原本没有有效期 → 窗口截止时刻就是新的到期时刻", () => {
      expect(resolveInboundGraceExpiry(undefined, "2026-01-01T00:01:00.000Z")).toBe(
        "2026-01-01T00:01:00.000Z",
      );
    });

    it("原本的有效期**早于**窗口截止 → 取更早的那个（不得延长旧凭证寿命）", () => {
      expect(
        resolveInboundGraceExpiry("2026-01-01T00:00:30.000Z", "2026-01-01T00:01:00.000Z"),
      ).toBe("2026-01-01T00:00:30.000Z");
    });

    it("原本的有效期**晚于**窗口截止 → 截到窗口截止（旧凭证不得活过双活窗口）", () => {
      expect(
        resolveInboundGraceExpiry("2026-06-01T00:00:00.000Z", "2026-01-01T00:01:00.000Z"),
      ).toBe("2026-01-01T00:01:00.000Z");
    });

    it("原本的有效期**无法解析** → 按窗口截止处理（fail-closed：宁可早死，不可多活）", () => {
      expect(resolveInboundGraceExpiry("not-a-date", "2026-01-01T00:01:00.000Z")).toBe(
        "2026-01-01T00:01:00.000Z",
      );
    });
  });
});
