/**
 * 统一异常过滤器测试。
 *
 * 覆盖的契约：
 *   - C-18：包络字段集**恒定 6 项**；失败时 `data` 恒为 `null`；
 *   - C-12 / ADR-0008：`code → HTTP` 是函数，HTTP 状态**由错误码推导**；
 *   - AI-18：平台侧失败必有非 2xx；
 *   - ES-61：明文秘密不得出现在 `details` 里。
 */

import { HttpException } from "@nestjs/common";
import type { ArgumentsHost } from "@nestjs/common";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";

interface Captured {
  status: number;
  body: Record<string, unknown>;
}

/** 造一个只暴露 `switchToHttp()` 的 `ArgumentsHost` 假实现。 */
function hostOf(request: unknown, captured: Captured): ArgumentsHost {
  const response = {
    status(code: number) {
      captured.status = code;
      return response;
    },
    json(body: unknown) {
      captured.body = body as Record<string, unknown>;
    },
  };
  return {
    switchToHttp() {
      return {
        getResponse: () => response,
        getRequest: () => request,
      };
    },
  } as unknown as ArgumentsHost;
}

function requestOf(headers: Record<string, string | string[] | undefined> = {}): {
  headers: Record<string, string | string[] | undefined>;
  requestMeta?: { trace_id: string; request_id: string };
} {
  return { headers };
}

describe("PlatformExceptionFilter", () => {
  it("PlatformError → 对应 HTTP 状态 + 恒定 6 字段包络", () => {
    const captured: Captured = { status: 0, body: {} };
    const filter = new PlatformExceptionFilter();
    filter.catch(
      new PlatformError(ERROR_CODES.NOT_FOUND, "资源不存在"),
      hostOf(requestOf(), captured),
    );
    expect(captured.status).toBe(404);
    expect(Object.keys(captured.body).sort()).toEqual([
      "code",
      "data",
      "message",
      "request_id",
      "timestamp",
      "trace_id",
    ]);
    expect(captured.body["code"]).toBe(ERROR_CODES.NOT_FOUND);
    expect(captured.body["data"]).toBeNull();
  });

  it("带 details 时才出现 details 字段（字段集恒定 6 项，details 是可选附加项）", () => {
    const captured: Captured = { status: 0, body: {} };
    const filter = new PlatformExceptionFilter();
    filter.catch(
      new PlatformError(ERROR_CODES.INVALID_PARAM, "参数不合法", { field: "manifest" }),
      hostOf(requestOf(), captured),
    );
    expect(captured.body["details"]).toEqual({ field: "manifest" });
  });

  it("details 里的明文秘密被剔除（ES-61）", () => {
    const captured: Captured = { status: 0, body: {} };
    const filter = new PlatformExceptionFilter();
    filter.catch(
      new PlatformError(ERROR_CODES.AGENT_KEY_INVALID, "凭证无效", {
        reason: "not_found",
        key_hash: "$argon2id$...",
      }),
      hostOf(requestOf(), captured),
    );
    expect(captured.body["details"]).toEqual({ reason: "not_found" });
  });

  it("40002 没有 details 契约 → 不允许带 details", () => {
    const captured: Captured = { status: 0, body: {} };
    const filter = new PlatformExceptionFilter();
    filter.catch(
      new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证"),
      hostOf(requestOf(), captured),
    );
    expect(captured.status).toBe(401);
    expect(captured.body["details"]).toBeUndefined();
  });

  it("复用请求上的 requestMeta（中间件生成，异常时也必须有标识）", () => {
    const captured: Captured = { status: 0, body: {} };
    const request = requestOf();
    request.requestMeta = { trace_id: "tr_fixed", request_id: "req_fixed" };
    const filter = new PlatformExceptionFilter();
    filter.catch(new PlatformError(ERROR_CODES.INTERNAL_ERROR, "x"), hostOf(request, captured));
    expect(captured.body["trace_id"]).toBe("tr_fixed");
    expect(captured.body["request_id"]).toBe("req_fixed");
  });

  it("框架 HttpException(404) → 10004，而不是 NestJS 的 {statusCode, message}", () => {
    const captured: Captured = { status: 0, body: {} };
    const filter = new PlatformExceptionFilter();
    filter.catch(new HttpException("not found", 404), hostOf(requestOf(), captured));
    expect(captured.status).toBe(404);
    expect(captured.body["code"]).toBe(ERROR_CODES.NOT_FOUND);
    expect(captured.body["message"]).toBe("not found");
  });

  it("框架 HttpException 带对象响应体 → 取其中的 message", () => {
    const captured: Captured = { status: 0, body: {} };
    const filter = new PlatformExceptionFilter();
    filter.catch(new HttpException({ message: ["a", "b"] }, 400), hostOf(requestOf(), captured));
    expect(captured.status).toBe(400);
    expect(captured.body["code"]).toBe(ERROR_CODES.INVALID_PARAM);
    expect(captured.body["message"]).toBe("a；b");
  });

  it("框架 HttpException 的 message 是空数组 → 回落到默认文案", () => {
    const captured: Captured = { status: 0, body: {} };
    const filter = new PlatformExceptionFilter();
    filter.catch(new HttpException({ message: [] }, 403), hostOf(requestOf(), captured));
    expect(captured.body["code"]).toBe(ERROR_CODES.ROLE_FORBIDDEN);
    expect(captured.body["message"]).toBe("角色权限不足");
  });

  it("未知异常 → 50001，且原始信息只进日志不进响应体", () => {
    const captured: Captured = { status: 0, body: {} };
    const logged: { details: Record<string, unknown>; message: string }[] = [];
    const filter = new PlatformExceptionFilter({
      error(details: Record<string, unknown>, message: string): void {
        logged.push({ details, message });
      },
    });
    filter.catch(
      new Error("connection string postgres://user:secret@host/db"),
      hostOf(requestOf(), captured),
    );
    expect(captured.status).toBe(500);
    expect(captured.body["code"]).toBe(ERROR_CODES.INTERNAL_ERROR);
    expect(captured.body["message"]).toBe("平台内部错误");
    expect(JSON.stringify(captured.body)).not.toContain("secret");
    expect(logged).toHaveLength(1);
    expect(String(logged[0]?.details["error"])).toContain("postgres://");
  });

  it("非 Error 的未知异常同样归一为 50001", () => {
    const captured: Captured = { status: 0, body: {} };
    const filter = new PlatformExceptionFilter();
    filter.catch("boom", hostOf(requestOf(), captured));
    expect(captured.status).toBe(500);
    expect(captured.body["code"]).toBe(ERROR_CODES.INTERNAL_ERROR);
  });
});
