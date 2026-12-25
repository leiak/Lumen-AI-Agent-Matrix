import { HttpException, type ArgumentsHost } from "@nestjs/common";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  PlatformExceptionFilter,
  sanitizeErrorDetails,
} from "../src/interface/platform-exception.filter";

/**
 * 统一异常过滤器的**单元**测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-runtime.md` §4.1（失败必有非 2xx + 恒定 6 字段包络）、
 *     §6（错误口径）、§6.1（流没能建立 vs 流内失败）；
 *   - `docs/contracts/response-envelope.md` §2 / §3（包络恒定 6 字段、失败时 `data` 恒为 `null`）；
 *   - C-12 / ADR-0008（`code → HTTP` 是**函数**，由错误码推导而非由异常类型推导）；
 *   - C-18（包络字段集恒定 6 项）；
 *   - ES-61（凭证明文不进响应体 / `details` / 日志）。
 *
 * 用例编号：TC-ADAPTER-FILTER-1 ~ TC-ADAPTER-FILTER-17。
 *
 * ## 为什么这一层**不**起 HTTP
 *
 * 宿主端点表面已经在 `internal-rpc.contract.test.ts` 里用**真实 HTTP** 断言过
 * （失败必有非 2xx、`data` 恒为 `null`）。这一层要钉的是**另一件事**：
 * **分类**与**脱敏**这两段逻辑本身——
 * 它们决定了"一个错误该长什么样"，却几乎**不可能**从 HTTP 表面全部走到：
 * `HttpException` 的各个状态分支、未知异常的两种形态、数组形式的请求头……
 * 那些都要**直接驱动过滤器**才覆盖得到。
 *
 * ## 为什么过滤器是**宿主侧失败的唯一出口**
 *
 * NestJS 默认会把未捕获异常渲染成 `{statusCode, message, error}`——
 * 那是**非契约形态**。所以哪怕是"框架抛的异常"也必须走这里，
 * 否则调用方会收到一个没有 `code`、没有 `trace_id` 的怪东西。
 */

/** 过滤器响应体（失败包络的 6 个字段 + 可选 `details`）。 */
interface FailureBody {
  code: number;
  message: string;
  data: unknown;
  trace_id: string;
  request_id: string;
  timestamp: string;
  details?: Record<string, unknown>;
}

/** 一次过滤的结果。 */
interface Filtered {
  readonly status: number;
  readonly body: FailureBody;
  /** 过滤器写进日志的条目。 */
  readonly logged: unknown[];
}

/** 过滤器写入的响应槽位（只暴露 `status` 与 `json`）。 */
interface FakeResponse {
  status(code: number): FakeResponse;
  json(payload: unknown): void;
}

/** 造一个只暴露请求头与响应槽位的 `ArgumentsHost` 假实现。 */
function hostOf(headers: Record<string, string | string[] | undefined>): {
  host: ArgumentsHost;
  state: { status: number; body?: FailureBody };
} {
  const state: { status: number; body?: FailureBody } = { status: 0 };

  const response: FakeResponse = {
    status(code: number): FakeResponse {
      state.status = code;
      return response;
    },
    json(payload: unknown): void {
      state.body = payload as FailureBody;
    },
  };

  const host = {
    switchToHttp() {
      return {
        getResponse: () => response,
        getRequest: () => ({ headers }),
      };
    },
  } as unknown as ArgumentsHost;

  return { host, state };
}

/** 跑一次过滤器并取回结果。 */
function filter(
  exception: unknown,
  headers: Record<string, string | string[] | undefined> = {},
  logger?: { error(details: Record<string, unknown>, message: string): void },
): Filtered {
  const { host, state } = hostOf(headers);
  const logged: unknown[] = [];
  const filterInstance = new PlatformExceptionFilter(
    logger === undefined
      ? undefined
      : {
          error(details: Record<string, unknown>, message: string): void {
            logged.push({ details, message });
          },
        },
  );
  filterInstance.catch(exception, host);
  if (state.body === undefined) {
    throw new Error("过滤器没有写出响应体");
  }
  return { status: state.status, body: state.body, logged };
}

describe("统一异常过滤器", () => {
  it("TC-ADAPTER-FILTER-1：PlatformError → 码值原样，失败时 data 恒为 null", () => {
    const result = filter(new PlatformError(ERROR_CODES.ADAPTER_ERROR, "上游适配失败"));
    expect(result.body.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    expect(result.body.message).toBe("上游适配失败");
    expect(result.body.data).toBeNull();
  });

  it("TC-ADAPTER-FILTER-2：包络字段集恒定 6 项（details 只在有内容时出现）", () => {
    const result = filter(new PlatformError(ERROR_CODES.ADAPTER_ERROR, "上游适配失败"));
    expect(Object.keys(result.body).sort()).toEqual([
      "code",
      "data",
      "message",
      "request_id",
      "timestamp",
      "trace_id",
    ]);
    expect(result.body.details).toBeUndefined();
  });

  it("TC-ADAPTER-FILTER-3：PlatformError 带了 details 时原样带出", () => {
    const result = filter(
      new PlatformError(ERROR_CODES.INVALID_PARAM, "参数不合法", { field: "scope.tenant_id" }),
    );
    expect(result.body.details).toEqual({ field: "scope.tenant_id" });
  });

  it("TC-ADAPTER-FILTER-4：details 里的敏感键**整体删除**（不是打码）", () => {
    const result = filter(
      new PlatformError(ERROR_CODES.INVALID_PARAM, "参数不合法", {
        field: "credential.value",
        password: "hunter2",
        api_key: "ak_live_xxx",
        authorization: "Bearer xxx",
      }),
    );
    expect(result.body.details).toEqual({ field: "credential.value" });
    expect(JSON.stringify(result.body)).not.toContain("hunter2");
    expect(JSON.stringify(result.body)).not.toContain("ak_live_xxx");
  });

  it("TC-ADAPTER-FILTER-5：嵌套对象与数组里的敏感键也一并删除", () => {
    const result = filter(
      new PlatformError(ERROR_CODES.INVALID_PARAM, "参数不合法", {
        upstream: { token: "t_secret", nested: { secret: "s_secret", keep: "kept" } },
        items: [{ plaintext: "p_secret" }, { ok: "fine" }],
      }),
    );
    expect(result.body.details).toEqual({
      upstream: { nested: { keep: "kept" } },
      items: [{}, { ok: "fine" }],
    });
  });

  it("TC-ADAPTER-FILTER-6：请求体不是合法 JSON → 10002（不是 10001）", () => {
    const parseFailure = Object.assign(new SyntaxError("Unexpected token }"), {
      type: "entity.parse.failed",
      status: 400,
    });
    const result = filter(parseFailure);
    expect(result.body.code).toBe(ERROR_CODES.INVALID_JSON);
    expect(result.status).toBe(400);
  });

  it("TC-ADAPTER-FILTER-7：带 status 的 SyntaxError 也按非法 JSON 归类", () => {
    const result = filter(Object.assign(new SyntaxError("bad"), { statusCode: 400 }));
    expect(result.body.code).toBe(ERROR_CODES.INVALID_JSON);
  });

  it("TC-ADAPTER-FILTER-8：HttpException 400 / 401 / 404 → 10001 / 40002 / 10004", () => {
    expect(filter(new HttpException("bad", 400)).body.code).toBe(ERROR_CODES.INVALID_PARAM);
    expect(filter(new HttpException("no", 401)).body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    expect(filter(new HttpException("missing", 404)).body.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(filter(new HttpException("no", 401)).status).toBe(401);
  });

  it("TC-ADAPTER-FILTER-9：HttpException 405 / 413 / 415 → 10004 / 10007 / 10003", () => {
    expect(filter(new HttpException("m", 405)).body.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(filter(new HttpException("big", 413)).body.code).toBe(ERROR_CODES.PAYLOAD_TOO_LARGE);
    expect(filter(new HttpException("type", 415)).body.code).toBe(
      ERROR_CODES.UNSUPPORTED_CONTENT_TYPE,
    );
    expect(filter(new HttpException("type", 415)).status).toBe(415);
  });

  it("TC-ADAPTER-FILTER-10：未登记的 HttpException 状态 → 50001", () => {
    const result = filter(new HttpException("teapot", 418));
    expect(result.body.code).toBe(ERROR_CODES.INTERNAL_ERROR);
    expect(result.status).toBe(500);
  });

  it("TC-ADAPTER-FILTER-11：未知异常 → 50001，且原始信息只进日志不进响应体", () => {
    const result = filter(
      new Error("boom"),
      {},
      {
        error(_details: Record<string, unknown>, _message: string): void {
          // 记录在过滤器的 logger 上；下面统一断言。
        },
      },
    );
    expect(result.body.code).toBe(ERROR_CODES.INTERNAL_ERROR);
    expect(result.body.message).toBe("平台内部错误");
    expect(JSON.stringify(result.body)).not.toContain("boom");
    expect(result.logged.length).toBe(1);
  });

  it("TC-ADAPTER-FILTER-12：未知异常不是 Error 实例时，日志里用 String(exception)", () => {
    const result = filter(
      "just a string",
      {},
      {
        error(_details: Record<string, unknown>, _message: string): void {
          // 记录在过滤器的 logger 上；下面统一断言。
        },
      },
    );
    const entry = result.logged[0] as { details: { error: string; stack?: string } };
    expect(entry.details.error).toBe("just a string");
    expect(entry.details.stack).toBeUndefined();
  });

  it("TC-ADAPTER-FILTER-13：没有注入 logger 时不炸（logger 是可选依赖）", () => {
    const result = filter(new Error("boom"));
    expect(result.body.code).toBe(ERROR_CODES.INTERNAL_ERROR);
    expect(result.logged.length).toBe(0);
  });

  it("TC-ADAPTER-FILTER-14：链路上下文优先取平台侧随请求带过来的标识", () => {
    const result = filter(new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证"), {
      "x-platform-trace-id": "tr_platform_trace",
      "x-platform-request-id": "req_platform_request",
    });
    expect(result.body.trace_id).toBe("tr_platform_trace");
    expect(result.body.request_id).toBe("req_platform_request");
  });

  it("TC-ADAPTER-FILTER-15：没有平台标识时自行生成 trace_id / request_id", () => {
    const result = filter(new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证"));
    expect(result.body.trace_id).toMatch(/^tr_/);
    expect(result.body.request_id).toMatch(/^req_/);
    expect(result.body.trace_id).not.toBe(result.body.request_id);
  });

  it("TC-ADAPTER-FILTER-16：请求头是数组或大小写不同，仍取得到值", () => {
    const asArray = filter(new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证"), {
      "X-Platform-Trace-Id": ["tr_from_array", "tr_second"],
    });
    expect(asArray.body.trace_id).toBe("tr_from_array");
    const exact = filter(new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证"), {
      "x-platform-request-id": "req_exact",
    });
    expect(exact.body.request_id).toBe("req_exact");
  });

  it("TC-ADAPTER-FILTER-17：脱敏是**键名命中即整体删除**，值本身不参与判断", () => {
    expect(sanitizeErrorDetails({ note: "token 里没有敏感信息" })).toEqual({
      note: "token 里没有敏感信息",
    });
    expect(sanitizeErrorDetails({ user_token: "x" })).toEqual({});
  });
});
