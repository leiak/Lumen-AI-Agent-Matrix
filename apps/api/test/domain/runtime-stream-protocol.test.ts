/**
 * SSE 事件协议校验（领域内核）测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/stream-async.md` §2 不变量 I-S1 ~ I-S4；
 *   - `docs/contracts/stream-async.md` §3：每个事件必带 `trace_id` + `span_id`；
 *   - `docs/contracts/stream-async.md` §4：`seq` 单调递增、可跳号、缺失即断流；
 *   - `docs/contracts/error-codes.yaml` `30015 STREAM_PROTOCOL_VIOLATION`：
 *     `details` 必含 `capability` 与 `reason`，序列类违规另带
 *     `expected_seq` / `actual_seq`。
 *
 * 用例编号：TC-STREAM-DOM-1 ~ TC-STREAM-DOM-8。
 */

import {
  StreamProtocolValidator,
  type StreamEventInput,
} from "../../src/domain/runtime/stream-protocol";

const CAPABILITY = "review_contract";
const TRACE_ID = "tr_01HZY3K9MNPQRSTVWXYZ01234AB";
const SPAN_ID = "sp_01HZY3K9MNPQRSTVWXYZ01234AB";

/** 构造一个事件。 */
function event(name: string, data: Record<string, unknown> = {}): StreamEventInput {
  return {
    event: name,
    data: { trace_id: TRACE_ID, span_id: SPAN_ID, ...data },
  };
}

/** 走完整条序列，返回每一步的判定。 */
function feed(
  validator: StreamProtocolValidator,
  events: readonly StreamEventInput[],
): ReturnType<StreamProtocolValidator["accept"]>[] {
  return events.map((item) => validator.accept(item));
}

describe("SSE 事件协议校验", () => {
  describe("TC-STREAM-DOM-1 首个事件必须是 start（I-S1）", () => {
    it("以 delta 开头的序列被判定为违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      const verdict = validator.accept(event("delta", { seq: 1, content: "x" }));

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toMatch(/start/);
    });

    it("以 ping 开头的序列同样违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      expect(validator.accept(event("ping")).ok).toBe(false);
    });

    it("合法序列 start → delta → end 全部通过", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      const verdicts = feed(validator, [
        event("start", { capability: CAPABILITY }),
        event("delta", { seq: 1, content: "审阅结果" }),
        event("end", { finish_reason: "stop" }),
      ]);

      expect(verdicts.every((verdict) => verdict.ok)).toBe(true);
      expect(validator.terminated).toBe(true);
    });
  });

  describe("TC-STREAM-DOM-2 start 之后不得再次 start（I-S3）", () => {
    it("第二个 start 被判定为违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      const verdict = validator.accept(event("start"));

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toMatch(/start/);
    });
  });

  describe("TC-STREAM-DOM-3 delta 的 seq 必须严格递增", () => {
    it("seq 回退被判定为违规，并给出期望值与实际值", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      validator.accept(event("delta", { seq: 3, content: "a" }));
      const verdict = validator.accept(event("delta", { seq: 2, content: "b" }));

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toMatch(/seq/);
      expect(verdict.expected_seq).toBe(4);
      expect(verdict.actual_seq).toBe(2);
    });

    it("seq 重复同样违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      validator.accept(event("delta", { seq: 1, content: "a" }));
      const verdict = validator.accept(event("delta", { seq: 1, content: "b" }));

      expect(verdict.ok).toBe(false);
    });

    it("可跳号（1 → 5）不算违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      expect(validator.accept(event("delta", { seq: 1, content: "a" })).ok).toBe(true);
      expect(validator.accept(event("delta", { seq: 5, content: "b" })).ok).toBe(true);
    });

    it("首个 delta 建立基线：它自己的 seq 不参与判定", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      const verdict = validator.accept(event("delta", { seq: 7, content: "a" }));

      expect(verdict.ok).toBe(true);
    });
  });

  describe("TC-STREAM-DOM-4 delta 缺 seq 视为断流", () => {
    it("reason 为 `delta event missing seq`，actual_seq 为 null", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      const verdict = validator.accept(event("delta", { content: "无 seq" }));

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toBe("delta event missing seq");
      expect(verdict.actual_seq).toBeNull();
    });
  });

  describe("TC-STREAM-DOM-5 每个事件都必须带 trace_id 与 span_id", () => {
    it("缺 trace_id 的事件违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      const verdict = validator.accept({ event: "start", data: { span_id: SPAN_ID } });

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toMatch(/trace_id/);
    });

    it("缺 span_id 的事件违规（ping 也不例外）", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      const verdict = validator.accept({ event: "ping", data: { trace_id: TRACE_ID } });

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toMatch(/span_id/);
    });
  });

  describe("TC-STREAM-DOM-6 必须以 end 或 error 收尾（I-S2）", () => {
    it("收到 end 时 finish() 通过", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      validator.accept(event("delta", { seq: 1, content: "a" }));
      validator.accept(event("end"));

      expect(validator.finish().ok).toBe(true);
    });

    it("收到 error 时 finish() 通过（错误流也是合法收尾）", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      validator.accept(event("error", { code: 30002, message: "agent invocation timeout" }));

      expect(validator.finish().ok).toBe(true);
    });

    it("流在收尾事件前断开时 finish() 判定违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      validator.accept(event("delta", { seq: 1, content: "a" }));
      const verdict = validator.finish();

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toMatch(/end|error/);
    });
  });

  describe("TC-STREAM-DOM-7 ping 不携带 seq 且不推进 seq 计数（I-S4）", () => {
    it("ping 出现在两个 delta 之间不影响 seq 判定", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      validator.accept(event("delta", { seq: 1, content: "a" }));
      expect(validator.accept(event("ping")).ok).toBe(true);
      expect(validator.accept(event("delta", { seq: 2, content: "b" })).ok).toBe(true);
    });

    it("ping 自身不携带 seq 也不算违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      expect(validator.accept(event("ping")).ok).toBe(true);
    });
  });

  describe("TC-STREAM-DOM-8 收尾事件之后不得再有事件", () => {
    it("end 之后再来的 delta 违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      validator.accept(event("end"));
      const verdict = validator.accept(event("delta", { seq: 1, content: "a" }));

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toMatch(/end|terminal|收尾/i);
    });

    it("未知事件类型违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      const verdict = validator.accept(event("chunk"));

      expect(verdict.ok).toBe(false);
    });
  });

  describe("TC-STREAM-DOM-9 事件必填字段（§3 逐条说明）", () => {
    it("delta 缺 content 违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      const verdict = validator.accept(event("delta", { seq: 1 }));

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toBe("delta event missing content");
    });

    it("error 缺 code 违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      const verdict = validator.accept(event("error", { message: "boom" }));

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toBe("error event missing code");
    });

    it("error 缺 message 违规", () => {
      const validator = new StreamProtocolValidator(CAPABILITY);

      validator.accept(event("start"));
      const verdict = validator.accept(event("error", { code: 30002 }));

      expect(verdict.ok).toBe(false);
      if (verdict.ok) {
        throw new Error("应当违规");
      }
      expect(verdict.reason).toBe("error event missing message");
    });
  });
});
