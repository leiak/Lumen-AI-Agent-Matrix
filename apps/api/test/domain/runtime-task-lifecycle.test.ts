/**
 * 异步任务状态机（领域内核）测试。
 *
 * 覆盖的契约：
 *   - `docs/domain/state-machines.md` §8 任务状态表与 I-14 ~ I-17；
 *   - `docs/contracts/stream-async.md` §6.1 取消幂等性与 `30011` 触发条件；
 *   - `docs/contracts/stream-async.md` §7.1 / §7.2 任务 24h 上限；
 *   - `docs/contracts/stream-async.md` §9.3 取消接口响应语义；
 *   - `docs/contracts/error-codes.yaml` `30011 TASK_CANCELED`。
 *
 * 用例编号：TC-ASYNC-DOM-1 ~ TC-ASYNC-DOM-6。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  TASK_MAX_LIFETIME_MS,
  canTransition,
  decideCancel,
  evaluateTaskExpiry,
  isTerminalStatus,
  taskCanceledError,
  type TaskStatus,
} from "../../src/domain/runtime/task-lifecycle";

const TASK_ID = "tsk_01HZY3K9MNPQRSTVWXYZ01234AB";

/** 固定"现在"。 */
const NOW = new Date("2026-12-18T12:00:00.000Z");

describe("异步任务状态机", () => {
  describe("TC-ASYNC-DOM-1 终态判定", () => {
    it("succeeded / failed / canceled / timeout 是终态", () => {
      expect(isTerminalStatus("succeeded")).toBe(true);
      expect(isTerminalStatus("failed")).toBe(true);
      expect(isTerminalStatus("canceled")).toBe(true);
      expect(isTerminalStatus("timeout")).toBe(true);
    });

    it("pending / running 不是终态", () => {
      expect(isTerminalStatus("pending")).toBe(false);
      expect(isTerminalStatus("running")).toBe(false);
    });
  });

  describe("TC-ASYNC-DOM-2 状态转移表", () => {
    it("pending 可转到 running / canceled / failed / timeout", () => {
      expect(canTransition("pending", "running")).toBe(true);
      expect(canTransition("pending", "canceled")).toBe(true);
      expect(canTransition("pending", "failed")).toBe(true);
      expect(canTransition("pending", "timeout")).toBe(true);
    });

    it("pending 不能直接转到 succeeded（必须先 running）", () => {
      expect(canTransition("pending", "succeeded")).toBe(false);
    });

    it("running 可转到 succeeded / failed / canceled / timeout", () => {
      expect(canTransition("running", "succeeded")).toBe(true);
      expect(canTransition("running", "failed")).toBe(true);
      expect(canTransition("running", "canceled")).toBe(true);
      expect(canTransition("running", "timeout")).toBe(true);
    });

    it("终态不可再转出", () => {
      const terminals: TaskStatus[] = ["succeeded", "failed", "canceled", "timeout"];
      const targets: TaskStatus[] = [
        "pending",
        "running",
        "succeeded",
        "failed",
        "canceled",
        "timeout",
      ];

      for (const from of terminals) {
        for (const to of targets) {
          expect(canTransition(from, to)).toBe(false);
        }
      }
    });

    it("不能转到自身", () => {
      expect(canTransition("running", "running")).toBe(false);
      expect(canTransition("pending", "pending")).toBe(false);
    });
  });

  describe("TC-ASYNC-DOM-3 取消决策（§6.1）", () => {
    it("pending 任务被取消 → 转入 canceled", () => {
      const decision = decideCancel("pending");

      expect(decision.kind).toBe("cancel");
      if (decision.kind !== "cancel") {
        throw new Error("应当是 cancel");
      }
      expect(decision.next_status).toBe("canceled");
    });

    it("running 任务被取消 → 转入 canceled", () => {
      const decision = decideCancel("running");

      expect(decision.kind).toBe("cancel");
      if (decision.kind !== "cancel") {
        throw new Error("应当是 cancel");
      }
      expect(decision.next_status).toBe("canceled");
    });

    it("已 canceled 的任务重复取消 → 幂等成功，不是 30011", () => {
      const decision = decideCancel("canceled");

      expect(decision.kind).toBe("idempotent");
      if (decision.kind !== "idempotent") {
        throw new Error("应当是 idempotent");
      }
      expect(decision.next_status).toBe("canceled");
    });

    it("succeeded / failed / timeout 的任务取消 → 30011 TASK_CANCELED", () => {
      for (const status of ["succeeded", "failed", "timeout"] as const) {
        const decision = decideCancel(status);

        expect(decision.kind).toBe("reject");
        if (decision.kind !== "reject") {
          throw new Error("应当是 reject");
        }
        expect(decision.error_code).toBe(ERROR_CODES.TASK_CANCELED);
      }
    });
  });

  describe("TC-ASYNC-DOM-4 30011 的 HTTP 语义", () => {
    it("对终态任务取消产出 30011，HTTP 409", () => {
      const error = taskCanceledError(TASK_ID, "succeeded");

      expect(error).toBeInstanceOf(PlatformError);
      expect(error.code).toBe(ERROR_CODES.TASK_CANCELED);
      expect(error.httpStatus).toBe(409);
    });

    it("取消决策本身是纯函数，不抛错——由调用方决定怎么中断", () => {
      expect(() => decideCancel("succeeded")).not.toThrow();
      expect(decideCancel("succeeded").kind).toBe("reject");
    });
  });

  describe("TC-ASYNC-DOM-5 任务 24 小时上限（I-14 / §7.2）", () => {
    it("上限常量是 86400000ms（24 小时）", () => {
      expect(TASK_MAX_LIFETIME_MS).toBe(86_400_000);
    });

    it("未满 24 小时的 pending 任务不过期", () => {
      const created = new Date("2026-12-18T11:59:59.000Z");

      const outcome = evaluateTaskExpiry({ created_at: created, status: "pending", now: NOW });

      expect(outcome.expired).toBe(false);
    });

    it("满 24 小时的 pending 任务过期 → timeout", () => {
      const created = new Date(NOW.getTime() - TASK_MAX_LIFETIME_MS);

      const outcome = evaluateTaskExpiry({ created_at: created, status: "pending", now: NOW });

      expect(outcome.expired).toBe(true);
      expect(outcome.next_status).toBe("timeout");
      expect(outcome.timeout_ms).toBe(TASK_MAX_LIFETIME_MS);
    });

    it("满 24 小时的 running 任务过期 → timeout", () => {
      const created = new Date(NOW.getTime() - TASK_MAX_LIFETIME_MS - 1000);

      const outcome = evaluateTaskExpiry({ created_at: created, status: "running", now: NOW });

      expect(outcome.expired).toBe(true);
      expect(outcome.next_status).toBe("timeout");
    });

    it("终态任务不再判定过期（已收敛）", () => {
      const created = new Date(NOW.getTime() - TASK_MAX_LIFETIME_MS * 10);

      for (const status of ["succeeded", "failed", "canceled", "timeout"] as const) {
        const outcome = evaluateTaskExpiry({ created_at: created, status, now: NOW });
        expect(outcome.expired).toBe(false);
      }
    });

    it("timeout 的 details.timeout_ms 是 24h，而不是 manifest 的单次调用超时", () => {
      const outcome = evaluateTaskExpiry({
        created_at: new Date(NOW.getTime() - TASK_MAX_LIFETIME_MS),
        status: "running",
        now: NOW,
      });

      expect(outcome.timeout_ms).toBe(86_400_000);
      expect(outcome.timeout_ms).not.toBe(600_000);
    });
  });

  describe("TC-ASYNC-DOM-6 任务标识在错误详情中可追溯", () => {
    it("30011 的 details 带上 task_id 与当前状态", () => {
      const error = taskCanceledError(TASK_ID, "failed");

      expect(error.details).toMatchObject({ task_id: TASK_ID, status: "failed" });
    });
  });
});
