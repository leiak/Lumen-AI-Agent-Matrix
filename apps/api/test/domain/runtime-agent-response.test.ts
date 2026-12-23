/**
 * 智能体响应归一化（领域内核）测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/response-envelope.md` §2 / §3：包络字段集恒为 6 项；
 *   - `docs/conflict-ledger.md` C-53 / C-12：**只有智能体 → 平台方向**允许
 *     `HTTP 200 + 非 0 code`，由归一化层翻成平台侧非 2xx（方向不能反）；
 *   - `docs/contracts/error-codes.yaml` `30005 AGENT_BAD_RESPONSE`：
 *     返回内容不是合法 JSON 或不符合统一包络结构；
 *   - `docs/contracts/error-codes.yaml` `30013 OUTPUT_SCHEMA_VIOLATION`：
 *     返回的 `data` 不符合能力声明的 `output_schema`。
 *
 * 用例编号：TC-ADAPT-DOM-1 ~ TC-ADAPT-DOM-6。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  assertAgentOutput,
  parseAgentEnvelope,
  validateAgentOutput,
} from "../../src/domain/runtime/agent-response";

/** 构造一个合法的智能体侧包络体。 */
function envelope(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    code: 0,
    message: "success",
    data: { summary: "ok" },
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
    timestamp: "2026-12-18T03:00:00.000Z",
    ...overrides,
  });
}

describe("智能体响应归一化", () => {
  describe("TC-ADAPT-DOM-1 合法成功包络", () => {
    it("code=0 时判定为成功并原样带回 data", () => {
      const outcome = parseAgentEnvelope(envelope());

      expect(outcome.kind).toBe("success");
      if (outcome.kind !== "success") {
        throw new Error("应当是 success");
      }
      expect(outcome.envelope.data).toEqual({ summary: "ok" });
      expect(outcome.envelope.trace_id).toBe("tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
    });

    it("data 可以是 null（不是所有能力都有返回体）", () => {
      const outcome = parseAgentEnvelope(envelope({ data: null }));

      expect(outcome.kind).toBe("success");
      if (outcome.kind !== "success") {
        throw new Error("应当是 success");
      }
      expect(outcome.envelope.data).toBeNull();
    });
  });

  describe("TC-ADAPT-DOM-2 智能体侧 200 + 非 0 code 被归一化", () => {
    it("业务错误码被识别为 biz_error（C-53 / M2-4）", () => {
      const outcome = parseAgentEnvelope(
        envelope({ code: ERROR_CODES.CAPABILITY_UNSUPPORTED, message: "capability unsupported" }),
      );

      expect(outcome.kind).toBe("biz_error");
      if (outcome.kind !== "biz_error") {
        throw new Error("应当是 biz_error");
      }
      expect(outcome.code).toBe(ERROR_CODES.CAPABILITY_UNSUPPORTED);
      expect(outcome.message).toBe("capability unsupported");
    });

    it("biz_error 携带的码能唯一确定 HTTP 状态（code → HTTP 是函数）", () => {
      const outcome = parseAgentEnvelope(envelope({ code: ERROR_CODES.CREDENTIAL_INVALID }));

      expect(outcome.kind).toBe("biz_error");
      if (outcome.kind !== "biz_error") {
        throw new Error("应当是 biz_error");
      }
      // 20003 CREDENTIAL_INVALID → HTTP 401（C-13：智能体拒绝平台凭证）。
      expect(new PlatformError(outcome.code, outcome.message).httpStatus).toBe(401);
    });

    it("智能体侧的业务错误**不是**平台侧成功", () => {
      const outcome = parseAgentEnvelope(envelope({ code: ERROR_CODES.TASK_FAILED }));

      expect(outcome.kind).not.toBe("success");
    });
  });

  describe("TC-ADAPT-DOM-3 非法响应体判为 malformed", () => {
    it("不是合法 JSON", () => {
      const outcome = parseAgentEnvelope("not json at all");

      expect(outcome.kind).toBe("malformed");
      if (outcome.kind !== "malformed") {
        throw new Error("应当是 malformed");
      }
      expect(outcome.reason).toMatch(/JSON/);
      expect(outcome.raw_excerpt.length).toBeGreaterThan(0);
    });

    it("不是 JSON 对象（数组）", () => {
      const outcome = parseAgentEnvelope("[1,2,3]");

      expect(outcome.kind).toBe("malformed");
    });

    it("缺少包络必填字段", () => {
      const broken = JSON.parse(envelope()) as Record<string, unknown>;
      delete broken["trace_id"];

      const outcome = parseAgentEnvelope(JSON.stringify(broken));

      expect(outcome.kind).toBe("malformed");
      if (outcome.kind !== "malformed") {
        throw new Error("应当是 malformed");
      }
      expect(outcome.reason).toContain("trace_id");
    });

    it("code 不是整数", () => {
      const outcome = parseAgentEnvelope(envelope({ code: "0" }));

      expect(outcome.kind).toBe("malformed");
    });

    it("code 不在平台错误码真源内（智能体用了未登记的码）", () => {
      const outcome = parseAgentEnvelope(envelope({ code: 99999 }));

      expect(outcome.kind).toBe("malformed");
      if (outcome.kind !== "malformed") {
        throw new Error("应当是 malformed");
      }
      expect(outcome.reason).toMatch(/99999/);
    });

    it("raw_excerpt 被截断，不把整段响应塞进错误详情", () => {
      const outcome = parseAgentEnvelope("x".repeat(5000));

      expect(outcome.kind).toBe("malformed");
      if (outcome.kind !== "malformed") {
        throw new Error("应当是 malformed");
      }
      expect(outcome.raw_excerpt.length).toBeLessThanOrEqual(300);
    });
  });

  describe("TC-ADAPT-DOM-4 输出 schema 校验", () => {
    const outputSchema = {
      type: "object",
      properties: {
        summary: { type: "string" },
        items: { type: "array", items: { type: "object" } },
      },
      required: ["summary", "items"],
    } as Record<string, unknown>;

    it("符合 output_schema 时通过", () => {
      const result = validateAgentOutput(
        { summary: "共 42 条审阅意见", items: [{ clause: 3 }] },
        outputSchema,
      );

      expect(result.ok).toBe(true);
    });

    it("缺少必填字段时失败，并给出 JSON Pointer 路径", () => {
      const result = validateAgentOutput({ summary: "只有摘要" }, outputSchema);

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("应当失败");
      }
      expect(result.path).toBe("/items");
      expect(result.reason).toBeTruthy();
    });

    it("字段类型不符时失败，路径指向具体字段", () => {
      const result = validateAgentOutput({ summary: 42, items: [] }, outputSchema);

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("应当失败");
      }
      expect(result.path).toBe("/summary");
    });

    it("assertAgentOutput 在违规时抛 30013（HTTP 502）", () => {
      try {
        assertAgentOutput({ summary: "只有摘要" }, outputSchema, "review_contract");
        throw new Error("应当抛错");
      } catch (error) {
        expect(error).toBeInstanceOf(PlatformError);
        const platformError = error as PlatformError;
        expect(platformError.code).toBe(ERROR_CODES.OUTPUT_SCHEMA_VIOLATION);
        expect(platformError.httpStatus).toBe(502);
        expect(platformError.details).toMatchObject({
          capability: "review_contract",
          path: "/items",
        });
      }
    });

    it("合规结果不抛错", () => {
      expect(() =>
        assertAgentOutput({ summary: "ok", items: [] }, outputSchema, "review_contract"),
      ).not.toThrow();
    });
  });

  describe("TC-ADAPT-DOM-5 包络字段集恒定", () => {
    it("归一化后保留下来的字段就是契约里的 6 项", () => {
      const outcome = parseAgentEnvelope(envelope());

      expect(outcome.kind).toBe("success");
      if (outcome.kind !== "success") {
        throw new Error("应当是 success");
      }
      expect(Object.keys(outcome.envelope).sort()).toEqual([
        "code",
        "data",
        "message",
        "request_id",
        "timestamp",
        "trace_id",
      ]);
    });

    it("智能体多带一个字段时，多出来的字段不被带入归一化结果", () => {
      const outcome = parseAgentEnvelope(envelope({ extra: "ignored" }));

      expect(outcome.kind).toBe("success");
      if (outcome.kind !== "success") {
        throw new Error("应当是 success");
      }
      expect(Object.keys(outcome.envelope)).not.toContain("extra");
    });
  });

  describe("TC-ADAPT-DOM-6 malformed 对应 30005", () => {
    it("malformed 的 reason 可直接映射到 30005 的 details", () => {
      const outcome = parseAgentEnvelope("<<<not json>>>");

      expect(outcome.kind).toBe("malformed");
      if (outcome.kind !== "malformed") {
        throw new Error("应当是 malformed");
      }
      const error = new PlatformError(ERROR_CODES.AGENT_BAD_RESPONSE, "智能体返回非法", {
        agent_id: "agt_01MA39SW39HB8SJ76QN14NKDG2",
        reason: outcome.reason,
        raw_excerpt: outcome.raw_excerpt,
      });
      expect(error.httpStatus).toBe(502);
    });
  });
});
