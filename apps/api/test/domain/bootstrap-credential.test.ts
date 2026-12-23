/**
 * 自举凭证（bootstrap credential）领域规则测试。
 *
 * 覆盖的契约：
 *   - AS-29：bootstrap 凭证的作用面是**租户**（`scope='tenant'`、`agent_id` 为空）；
 *   - AS-30：有效期由服务端定死（`AUTH_BOOTSTRAP_KEY_TTL_SEC`），请求体只能要**更早**的
 *     `expires_at`，不得延长；超上限 → `10001`；
 *   - AS-31：bootstrap **没有**双活窗口，吊销**立即生效**；
 *   - I-19：目标态幂等（已吊销 / 已过期 → 不写库、不写审计）。
 *
 * 用例编号：TC-BOOT-DOM-1 ~ TC-BOOT-DOM-4。
 */

import {
  BOOTSTRAP_CREDENTIAL_SCOPE,
  BOOTSTRAP_CREDENTIAL_TYPE,
  effectiveBootstrapStatus,
  resolveBootstrapExpiry,
  resolveBootstrapRevokeTransition,
} from "../../src/domain/credentials/bootstrap-credential";

const NOW = new Date("2026-01-01T00:00:00.000Z");
const MAX_TTL_SEC = 86400;

describe("TC-BOOT-DOM-1 作用域与类型是常量", () => {
  it("类型恒为 bootstrap、作用域恒为 tenant（AS-29）", () => {
    expect(BOOTSTRAP_CREDENTIAL_TYPE).toBe("bootstrap");
    expect(BOOTSTRAP_CREDENTIAL_SCOPE).toBe("tenant");
  });
});

describe("TC-BOOT-DOM-2 有效期由服务端定死（AS-30）", () => {
  it("不指定 expires_at → 服务端上限（now + AUTH_BOOTSTRAP_KEY_TTL_SEC）", () => {
    const result = resolveBootstrapExpiry({ now: NOW, maxTtlSeconds: MAX_TTL_SEC });

    expect(result).toEqual({ ok: true, expires_at: "2026-01-02T00:00:00.000Z" });
  });

  it("指定的 expires_at **更早** → 采用调用方给的值", () => {
    const result = resolveBootstrapExpiry({
      now: NOW,
      requestedExpiresAt: "2026-01-01T06:00:00.000Z",
      maxTtlSeconds: MAX_TTL_SEC,
    });

    expect(result).toEqual({ ok: true, expires_at: "2026-01-01T06:00:00.000Z" });
  });

  it("指定的 expires_at **更晚** → 拒绝（reason = exceeds_max_ttl），不得延长", () => {
    const result = resolveBootstrapExpiry({
      now: NOW,
      requestedExpiresAt: "2026-01-03T00:00:00.000Z",
      maxTtlSeconds: MAX_TTL_SEC,
    });

    expect(result).toEqual({ ok: false, reason: "exceeds_max_ttl" });
  });

  it("恰好等于上限 → 允许（边界是「不得超过」，不是「必须小于」）", () => {
    const result = resolveBootstrapExpiry({
      now: NOW,
      requestedExpiresAt: "2026-01-02T00:00:00.000Z",
      maxTtlSeconds: MAX_TTL_SEC,
    });

    expect(result).toEqual({ ok: true, expires_at: "2026-01-02T00:00:00.000Z" });
  });

  it("不是合法时间戳 → 拒绝（reason = invalid_timestamp）", () => {
    const result = resolveBootstrapExpiry({
      now: NOW,
      requestedExpiresAt: "not-a-timestamp",
      maxTtlSeconds: MAX_TTL_SEC,
    });

    expect(result).toEqual({ ok: false, reason: "invalid_timestamp" });
  });

  it("上限本身非法（≤ 0）→ 抛错（配置错误，不是用户输入）", () => {
    expect(() => resolveBootstrapExpiry({ now: NOW, maxTtlSeconds: 0 })).toThrow(
      /AUTH_BOOTSTRAP_KEY_TTL_SEC/,
    );
  });

  it("归一化成 ISO 8601（带时区偏移的输入也能比较）", () => {
    const result = resolveBootstrapExpiry({
      now: NOW,
      requestedExpiresAt: "2026-01-01T08:00:00.000+08:00",
      maxTtlSeconds: MAX_TTL_SEC,
    });

    expect(result).toEqual({ ok: true, expires_at: "2026-01-01T00:00:00.000Z" });
  });
});

describe("TC-BOOT-DOM-3 生效状态是惰性判定的", () => {
  it("status=active 且未到期 → active", () => {
    const status = effectiveBootstrapStatus(
      { status: "active", expires_at: "2026-01-02T00:00:00.000Z" },
      NOW,
    );

    expect(status).toBe("active");
  });

  it("status=active 但已过 expires_at → expired（惰性收敛）", () => {
    const status = effectiveBootstrapStatus(
      { status: "active", expires_at: "2025-12-31T23:59:59.000Z" },
      NOW,
    );

    expect(status).toBe("expired");
  });

  it("expires_at 解析失败 → expired（fail-closed）", () => {
    const status = effectiveBootstrapStatus({ status: "active", expires_at: "坏时间" }, NOW);

    expect(status).toBe("expired");
  });

  it("status=revoked → revoked（不因到期而改写）", () => {
    const status = effectiveBootstrapStatus(
      { status: "revoked", expires_at: "2025-01-01T00:00:00.000Z" },
      NOW,
    );

    expect(status).toBe("revoked");
  });
});

describe("TC-BOOT-DOM-4 吊销迁移（AS-31 / I-19）", () => {
  it("active → 可吊销，不是幂等命中", () => {
    const transition = resolveBootstrapRevokeTransition(
      { status: "active", expires_at: "2026-01-02T00:00:00.000Z" },
      NOW,
    );

    expect(transition).toEqual({
      idempotent: false,
      current_status: "active",
      target_status: "revoked",
    });
  });

  it("已吊销 → 幂等命中（不写库、不写审计）", () => {
    const transition = resolveBootstrapRevokeTransition({ status: "revoked" }, NOW);

    expect(transition).toEqual({
      idempotent: true,
      current_status: "revoked",
      target_status: "revoked",
    });
  });

  it("已过期 → 幂等命中，且**不**改写成 revoked", () => {
    const transition = resolveBootstrapRevokeTransition(
      { status: "active", expires_at: "2025-01-01T00:00:00.000Z" },
      NOW,
    );

    expect(transition).toEqual({
      idempotent: true,
      current_status: "expired",
      target_status: "expired",
    });
  });
});
