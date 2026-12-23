/**
 * 限流 / 配额 / 并发上限判定（领域内核）测试。
 *
 * 覆盖的契约：
 *   - `docs/security/rate-quota.md` §2 六个限流维度 D1 ~ D6；
 *   - `docs/security/rate-quota.md` §4.1 速率算法（滑动窗口）与 §4.2 配额算法；
 *   - `docs/security/rate-quota.md` §4.3 六种"拒绝"的错误码不得混用（RQ-14）；
 *   - `docs/security/rate-quota.md` 规则 RQ-04 / RQ-08（阈值只能收紧不能放宽）；
 *   - `docs/contracts/error-codes.yaml` `10006` / `40007` / `10007` / `30006`。
 *
 * 用例编号：TC-RL-DOM-1 ~ TC-RL-DOM-7。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  clampProjectLimit,
  effectiveAgentQps,
  evaluateAgentConcurrency,
  evaluatePayloadSize,
  evaluateQuota,
  evaluateRateLimit,
  evaluateRateLimitCounted,
  type LimitDecision,
} from "../../src/domain/runtime/limits";

const PROJECT_SCOPE = "project:prj_01HZY3K9MNPQRSTVWXYZ01234AB";
const AGENT_ID = "agt_01MA39SW39HB8SJ76QN14NKDG2";
const NOW = new Date("2026-12-18T12:00:30.000Z");

describe("限流 / 配额 / 并发上限判定", () => {
  describe("TC-RL-DOM-1 速率判定（D1 / D2 / D5 → 10006）", () => {
    it("窗口内未达阈值时放行", () => {
      const decision = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 100,
        used: 99,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.allowed).toBe(true);
    });

    it("窗口内已达阈值时拒绝（used + 1 > limit）", () => {
      const decision = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 100,
        used: 100,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.allowed).toBe(false);
    });

    it("恰好等于阈值的最后一次请求被放行", () => {
      const decision = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 100,
        used: 99,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.allowed).toBe(true);
    });

    it("拒绝时产出 10006 RATE_LIMITED（HTTP 429）", () => {
      const decision = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 100,
        used: 100,
        now: NOW,
        window_seconds: 60,
      });

      const error = decision.error;
      expect(error).toBeInstanceOf(PlatformError);
      expect(error?.code).toBe(ERROR_CODES.RATE_LIMITED);
      expect(error?.httpStatus).toBe(429);
    });
  });

  describe("TC-RL-DOM-2 速率 details 与响应头口径（RQ-12）", () => {
    it("remaining 是本次请求计入之后的剩余额度", () => {
      const decision = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 100,
        used: 10,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.remaining).toBe(89);
    });

    it("remaining 不会出现负数", () => {
      const decision = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 100,
        used: 150,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.remaining).toBe(0);
    });

    it("reset_at 对齐到下一个窗口边界（Unix 秒）", () => {
      const decision = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 100,
        used: 0,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.reset_at % 60).toBe(0);
      expect(decision.reset_at).toBe(Math.floor(NOW.getTime() / 1000) + 30);
    });

    it("Retry-After = max(1, reset_at - now)", () => {
      const decision = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 100,
        used: 0,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.retry_after).toBe(30);
    });

    it("details 带齐 scope / limit / remaining / reset_at", () => {
      const decision = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 100,
        used: 100,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.error?.details).toMatchObject({
        scope: PROJECT_SCOPE,
        limit: 100,
        remaining: 0,
      });
      expect(decision.error?.details?.["reset_at"]).toBeDefined();
    });
  });

  describe("TC-RL-DOM-3 长窗口配额（→ 40007）", () => {
    it("已用量加本次用量未超配额时放行", () => {
      const decision = evaluateQuota({
        scope: PROJECT_SCOPE,
        limit: 10_000,
        used: 9_999,
        window: "2026-12-18",
        reset_at: new Date("2026-12-19T00:00:00.000Z"),
      });

      expect(decision.allowed).toBe(true);
    });

    it("已用量达到配额时拒绝，产出 40007 QUOTA_EXCEEDED", () => {
      const decision = evaluateQuota({
        scope: PROJECT_SCOPE,
        limit: 10_000,
        used: 10_000,
        window: "2026-12-18",
        reset_at: new Date("2026-12-19T00:00:00.000Z"),
      });

      expect(decision.allowed).toBe(false);
      expect(decision.error?.code).toBe(ERROR_CODES.QUOTA_EXCEEDED);
      expect(decision.error?.httpStatus).toBe(429);
    });

    it("拒绝时 details.used == details.limit", () => {
      const decision = evaluateQuota({
        scope: PROJECT_SCOPE,
        limit: 10_000,
        used: 10_000,
        window: "2026-12-18",
        reset_at: new Date("2026-12-19T00:00:00.000Z"),
      });

      expect(decision.error?.details).toMatchObject({ limit: 10_000, used: 10_000 });
      expect(decision.error?.details?.["scope"]).toBe(PROJECT_SCOPE);
      expect(decision.error?.details?.["reset_at"]).toBeDefined();
    });
  });

  describe("TC-RL-DOM-4 项目级并发额度（D3 / D4 → 40007）", () => {
    it("在途任务数未达上限时放行", () => {
      const decision = evaluateQuota({
        scope: PROJECT_SCOPE,
        limit: 1000,
        used: 999,
        window: "in_flight",
        reset_at: new Date("2026-12-19T00:00:00.000Z"),
      });

      expect(decision.allowed).toBe(true);
    });

    it("在途任务数达到上限时拒绝（D4）", () => {
      const decision = evaluateQuota({
        scope: PROJECT_SCOPE,
        limit: 1000,
        used: 1000,
        window: "in_flight",
        reset_at: new Date("2026-12-19T00:00:00.000Z"),
      });

      expect(decision.allowed).toBe(false);
      expect(decision.error?.code).toBe(ERROR_CODES.QUOTA_EXCEEDED);
    });

    it("并发 SSE 连接数达到上限时拒绝（D3）", () => {
      const decision = evaluateQuota({
        scope: PROJECT_SCOPE,
        limit: 50,
        used: 50,
        window: "in_flight",
        reset_at: new Date("2026-12-19T00:00:00.000Z"),
      });

      expect(decision.allowed).toBe(false);
      expect(decision.error?.code).toBe(ERROR_CODES.QUOTA_EXCEEDED);
      expect(decision.error?.httpStatus).toBe(429);
    });

    it("项目容量耗尽不占用智能体并发错误码（RQ-14）", () => {
      const decision = evaluateQuota({
        scope: PROJECT_SCOPE,
        limit: 50,
        used: 50,
        window: "in_flight",
        reset_at: new Date("2026-12-19T00:00:00.000Z"),
      });

      expect(decision.error?.code).not.toBe(ERROR_CODES.AGENT_OVERLOADED);
      expect(decision.error?.code).not.toBe(ERROR_CODES.RATE_LIMITED);
    });
  });

  describe("TC-RL-DOM-5 请求体体积（D6 → 10007）", () => {
    it("未超 1MB 时放行", () => {
      const decision = evaluatePayloadSize(1_048_576, 1_048_576);

      expect(decision.allowed).toBe(true);
    });

    it("超过上限时拒绝，产出 10007 PAYLOAD_TOO_LARGE（HTTP 413）", () => {
      const decision = evaluatePayloadSize(1_048_577, 1_048_576);

      expect(decision.allowed).toBe(false);
      expect(decision.error?.code).toBe(ERROR_CODES.PAYLOAD_TOO_LARGE);
      expect(decision.error?.httpStatus).toBe(413);
    });

    it("details 带 limit_bytes 与 actual_bytes", () => {
      const decision = evaluatePayloadSize(2_000_000, 1_048_576);

      expect(decision.error?.details).toMatchObject({
        limit_bytes: 1_048_576,
        actual_bytes: 2_000_000,
      });
    });
  });

  describe("TC-RL-DOM-6 智能体自身并发上限（→ 30006）", () => {
    it("未达 max_concurrency 时放行", () => {
      const decision = evaluateAgentConcurrency({
        agent_id: AGENT_ID,
        max_concurrency: 4,
        inflight: 3,
      });

      expect(decision.allowed).toBe(true);
    });

    it("达到 max_concurrency 时拒绝，产出 30006 AGENT_OVERLOADED（HTTP 503）", () => {
      const decision = evaluateAgentConcurrency({
        agent_id: AGENT_ID,
        max_concurrency: 4,
        inflight: 4,
      });

      expect(decision.allowed).toBe(false);
      expect(decision.error?.code).toBe(ERROR_CODES.AGENT_OVERLOADED);
      expect(decision.error?.httpStatus).toBe(503);
    });

    it("智能体并发超限不是 429（RQ-14）", () => {
      const decision = evaluateAgentConcurrency({
        agent_id: AGENT_ID,
        max_concurrency: 4,
        inflight: 9,
      });

      expect(decision.error?.httpStatus).not.toBe(429);
    });

    it("details 带 agent_id 与 max_concurrency", () => {
      const decision = evaluateAgentConcurrency({
        agent_id: AGENT_ID,
        max_concurrency: 4,
        inflight: 4,
      });

      expect(decision.error?.details).toMatchObject({
        agent_id: AGENT_ID,
        max_concurrency: 4,
      });
    });
  });

  describe("TC-RL-DOM-7 有效阈值计算（RQ-04 / RQ-08）", () => {
    it("智能体自述 QPS 只能收紧平台阈值", () => {
      expect(effectiveAgentQps(10, 5)).toBe(5);
    });

    it("智能体自述 QPS 更大时不放宽平台阈值", () => {
      expect(effectiveAgentQps(10, 100)).toBe(10);
    });

    it("智能体未声明速率（0）时用平台阈值", () => {
      expect(effectiveAgentQps(10, 0)).toBe(10);
    });

    it("项目级覆盖未配置时用平台默认值", () => {
      expect(clampProjectLimit(undefined, 100)).toBe(100);
    });

    it("项目级覆盖只能收紧", () => {
      expect(clampProjectLimit(50, 100)).toBe(50);
    });

    it("项目级覆盖试图放宽时被裁剪回平台默认值", () => {
      expect(clampProjectLimit(500, 100)).toBe(100);
    });
  });

  describe("TC-RL-DOM-8 六种拒绝的错误码互不混用（RQ-14）", () => {
    it("每种拒绝落在自己的错误码上", () => {
      const codes = new Set<number>();

      const rate = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 1,
        used: 1,
        now: NOW,
        window_seconds: 60,
      });
      const quota = evaluateQuota({
        scope: PROJECT_SCOPE,
        limit: 1,
        used: 1,
        window: "2026-12",
        reset_at: new Date("2026-12-19T00:00:00.000Z"),
      });
      const payload = evaluatePayloadSize(2, 1);
      const concurrency = evaluateAgentConcurrency({
        agent_id: AGENT_ID,
        max_concurrency: 1,
        inflight: 1,
      });

      for (const decision of [rate, quota, payload, concurrency]) {
        expect(decision.error).toBeDefined();
        codes.add(decision.error?.code ?? 0);
      }

      expect(codes.size).toBe(4);
      expect(codes.has(ERROR_CODES.RATE_LIMITED)).toBe(true);
      expect(codes.has(ERROR_CODES.QUOTA_EXCEEDED)).toBe(true);
      expect(codes.has(ERROR_CODES.PAYLOAD_TOO_LARGE)).toBe(true);
      expect(codes.has(ERROR_CODES.AGENT_OVERLOADED)).toBe(true);
    });

    it("限流判定结果始终带 scope，便于排障", () => {
      const decision: LimitDecision = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 1,
        used: 1,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.error?.details?.["scope"]).toBe(PROJECT_SCOPE);
    });
  });

  describe("TC-RL-DOM-9 计数端口的 INCR 口径（counted = 计入之后的计数）", () => {
    it("counted == limit → 放行（本次请求正好用满额度）", () => {
      const decision = evaluateRateLimitCounted({
        scope: PROJECT_SCOPE,
        limit: 100,
        counted: 100,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.allowed).toBe(true);
    });

    it("counted > limit → 拒绝 10006", () => {
      const decision = evaluateRateLimitCounted({
        scope: PROJECT_SCOPE,
        limit: 100,
        counted: 101,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.allowed).toBe(false);
      expect(decision.error?.code).toBe(ERROR_CODES.RATE_LIMITED);
    });

    it("counted == 0（首次请求）→ 放行，且 remaining = limit - 1", () => {
      const decision = evaluateRateLimitCounted({
        scope: PROJECT_SCOPE,
        limit: 100,
        counted: 0,
        now: NOW,
        window_seconds: 60,
      });

      expect(decision.allowed).toBe(true);
      expect(decision.remaining).toBe(99);
    });

    it("与 evaluateRateLimit 的 used 口径等价（counted = used + 1）", () => {
      const counted = evaluateRateLimitCounted({
        scope: PROJECT_SCOPE,
        limit: 100,
        counted: 101,
        now: NOW,
        window_seconds: 60,
      });
      const used = evaluateRateLimit({
        scope: PROJECT_SCOPE,
        limit: 100,
        used: 100,
        now: NOW,
        window_seconds: 60,
      });

      expect(counted.allowed).toBe(used.allowed);
      expect(counted.remaining).toBe(used.remaining);
      expect(counted.reset_at).toBe(used.reset_at);
    });
  });
});
