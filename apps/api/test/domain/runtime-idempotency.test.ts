/**
 * 幂等键判定（领域内核）测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/api-index.md` 规则 AI-06（只有 `registerAgent` 与 `invokeAgent`
 *     接受 `Idempotency-Key`，其余端点忽略该头且不报错）；
 *   - AI-07（键长 ≤ 128，超出 → `10001 INVALID_PARAM`）；
 *   - AI-08（同 key + 同 body → 返回首次结果）；
 *   - AI-09（同 key + 不同 body → `10010 IDEMPOTENCY_KEY_CONFLICT`，不执行第二次）；
 *   - AI-10（幂等窗口 24 小时）；
 *   - AI-11（`registerAgent` / `createAgentVersion` 的幂等由 `manifest_hash` 裁决，
 *     与 `Idempotency-Key` 正交）。
 *
 * 用例编号：TC-IDEM-DOM-1 ~ TC-IDEM-DOM-6。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  IDEMPOTENCY_HONOURING_OPERATIONS,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_WINDOW_MS,
  assertIdempotencyKeyLength,
  computeRequestHash,
  decideIdempotency,
  honoursIdempotencyKey,
  idempotencyConflictError,
  idempotencyExpiresAt,
  type IdempotencySnapshot,
} from "../../src/domain/runtime/idempotency";

const KEY = "review-2026-12-18-0001";
const NOW = new Date("2026-12-18T12:00:00.000Z");
const BODY = { capability: "review_contract", input: { id: 1 } };

/** 构造一条幂等记录快照（字段与 `IdempotencyStore` 端口一致）。 */
function snapshot(overrides: Partial<IdempotencySnapshot> = {}): IdempotencySnapshot {
  return {
    idempotency_key: KEY,
    request_hash: computeRequestHash(BODY),
    response_status: 200,
    response_data: { summary: "ok" },
    expires_at: idempotencyExpiresAt(NOW),
    ...overrides,
  };
}

describe("幂等键判定", () => {
  describe("TC-IDEM-DOM-1 哪些端点认幂等键（AI-06）", () => {
    it("只有 registerAgent 与 invokeAgent 认幂等键", () => {
      expect(IDEMPOTENCY_HONOURING_OPERATIONS).toEqual(["registerAgent", "invokeAgent"]);
      expect(honoursIdempotencyKey("registerAgent")).toBe(true);
      expect(honoursIdempotencyKey("invokeAgent")).toBe(true);
    });

    it("其余端点忽略幂等键", () => {
      expect(honoursIdempotencyKey("getTask")).toBe(false);
      expect(honoursIdempotencyKey("cancelTask")).toBe(false);
      expect(honoursIdempotencyKey("listCalls")).toBe(false);
      expect(honoursIdempotencyKey("createAgentVersion")).toBe(false);
    });

    it("不认幂等键的端点即使带了超长键也不报错（AI-06「忽略」而非「拒绝」）", () => {
      const decision = decideIdempotency({
        operation: "getTask",
        key: "x".repeat(500),
        body: { a: 1 },
        now: NOW,
      });

      expect(decision.kind).toBe("new");
    });
  });

  describe("TC-IDEM-DOM-2 键长校验（AI-07）", () => {
    it("128 字符的键合法", () => {
      expect(() =>
        assertIdempotencyKeyLength("k".repeat(IDEMPOTENCY_KEY_MAX_LENGTH)),
      ).not.toThrow();
    });

    it("超过 128 字符抛 10001 INVALID_PARAM（HTTP 400）", () => {
      try {
        assertIdempotencyKeyLength("k".repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1));
        throw new Error("应当抛错");
      } catch (error) {
        expect(error).toBeInstanceOf(PlatformError);
        const platformError = error as PlatformError;
        expect(platformError.code).toBe(ERROR_CODES.INVALID_PARAM);
        expect(platformError.httpStatus).toBe(400);
      }
    });

    it("认幂等键的端点上超长键会让判定直接失败", () => {
      expect(() =>
        decideIdempotency({
          operation: "invokeAgent",
          key: "k".repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1),
          body: { a: 1 },
          now: NOW,
        }),
      ).toThrow(PlatformError);
    });
  });

  describe("TC-IDEM-DOM-3 同 key 同 body → 重放首次结果（AI-08）", () => {
    it("判定为 replay，并带回首次的状态码与响应体", () => {
      const stored = snapshot();

      const decision = decideIdempotency({
        operation: "invokeAgent",
        key: KEY,
        body: BODY,
        snapshot: stored,
        now: NOW,
      });

      expect(decision.kind).toBe("replay");
      if (decision.kind !== "replay") {
        throw new Error("应当是 replay");
      }
      expect(decision.snapshot.response_status).toBe(200);
      expect(decision.snapshot.response_data).toEqual(stored.response_data);
    });

    it("首次请求（无记录）判定为 new", () => {
      const decision = decideIdempotency({
        operation: "invokeAgent",
        key: KEY,
        body: BODY,
        now: NOW,
      });

      expect(decision.kind).toBe("new");
    });

    it("没有带幂等键时也是 new", () => {
      const decision = decideIdempotency({
        operation: "invokeAgent",
        body: { a: 1 },
        now: NOW,
      });

      expect(decision.kind).toBe("new");
    });
  });

  describe("TC-IDEM-DOM-4 同 key 不同 body → 冲突（AI-09）", () => {
    it("判定为 conflict", () => {
      const decision = decideIdempotency({
        operation: "invokeAgent",
        key: KEY,
        body: { capability: "review_contract", input: { id: 2 } },
        snapshot: snapshot(),
        now: NOW,
      });

      expect(decision.kind).toBe("conflict");
    });

    it("冲突错误是 10010 IDEMPOTENCY_KEY_CONFLICT（HTTP 409）", () => {
      try {
        throw idempotencyConflictError(KEY);
      } catch (error) {
        expect(error).toBeInstanceOf(PlatformError);
        const platformError = error as PlatformError;
        expect(platformError.code).toBe(ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT);
        expect(platformError.httpStatus).toBe(409);
        expect(platformError.details).toMatchObject({ idempotency_key: KEY });
      }
    });

    it("请求体字段顺序不同不构成冲突（摘要与键序无关）", () => {
      const decision = decideIdempotency({
        operation: "invokeAgent",
        key: KEY,
        body: { input: { id: 1 }, capability: "review_contract" },
        snapshot: snapshot(),
        now: NOW,
      });

      expect(decision.kind).toBe("replay");
    });
  });

  describe("TC-IDEM-DOM-5 幂等窗口 24 小时（AI-10）", () => {
    it("窗口常量为 86400000ms", () => {
      expect(IDEMPOTENCY_WINDOW_MS).toBe(86_400_000);
    });

    it("到期时刻 = 创建时刻 + 24 小时", () => {
      expect(idempotencyExpiresAt(NOW)).toBe("2026-12-19T12:00:00.000Z");
    });

    it("窗口内的冲突仍然冲突", () => {
      const decision = decideIdempotency({
        operation: "invokeAgent",
        key: KEY,
        body: { capability: "review_contract", input: { id: 2 } },
        snapshot: snapshot(),
        now: NOW,
      });

      expect(decision.kind).toBe("conflict");
    });

    it("超过 24 小时的记录失效，key 可被复用", () => {
      const stale = snapshot({
        expires_at: idempotencyExpiresAt(new Date(NOW.getTime() - IDEMPOTENCY_WINDOW_MS)),
      });

      const decision = decideIdempotency({
        operation: "invokeAgent",
        key: KEY,
        body: { capability: "review_contract", input: { id: 2 } },
        snapshot: stale,
        now: NOW,
      });

      expect(decision.kind).toBe("new");
    });

    it("刚过窗口边界一点点仍然失效", () => {
      const stale = snapshot({ expires_at: new Date(NOW.getTime() - 1).toISOString() });

      const decision = decideIdempotency({
        operation: "invokeAgent",
        key: KEY,
        body: { capability: "review_contract", input: { id: 2 } },
        snapshot: stale,
        now: NOW,
      });

      expect(decision.kind).toBe("new");
    });
  });

  describe("TC-IDEM-DOM-6 请求体摘要", () => {
    it("同内容同摘要", () => {
      expect(computeRequestHash({ a: 1, b: 2 })).toBe(computeRequestHash({ b: 2, a: 1 }));
    });

    it("不同内容不同摘要", () => {
      expect(computeRequestHash({ a: 1 })).not.toBe(computeRequestHash({ a: 2 }));
    });

    it("数组顺序不同则摘要不同", () => {
      expect(computeRequestHash({ a: [1, 2] })).not.toBe(computeRequestHash({ a: [2, 1] }));
    });

    it("嵌套对象的键序不同则摘要相同", () => {
      expect(computeRequestHash({ a: { x: 1, y: 2 } })).toBe(
        computeRequestHash({ a: { y: 2, x: 1 } }),
      );
    });
  });
});
