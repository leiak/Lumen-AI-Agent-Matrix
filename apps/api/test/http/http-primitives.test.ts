/**
 * 接口层 HTTP 基元测试：请求元信息、请求头读取、脱敏、中间件。
 *
 * 覆盖的契约：
 *   - C-09 / C-77：`traceparent` 与 `trace_id` 的"镜像"是**逐位**对应（C-77）；
 *   - C-18：包络字段集恒定（由 `platform-exception.filter` 的用例保证）；
 *   - ES-61：明文秘密不得出现在错误包络 `details` 里。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  buildRequestMeta,
  buildTraceparent,
  headerValue,
  parseTraceparent,
  ulidToBytes,
} from "../../src/interface/http/request-meta";
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  readAgentKey,
  readBearerToken,
  readIdempotencyKey,
} from "../../src/interface/http/request-headers";
import {
  RequestMetaMiddleware,
  type HttpResponseLike,
  type RequestWithMeta,
} from "../../src/interface/http/request-meta.middleware";
import { isSecretDetailKey, sanitizeErrorDetails } from "../../src/interface/http/error-details";

describe("parseTraceparent", () => {
  it("合法格式原样返回（去掉首尾空白）", () => {
    const value = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    expect(parseTraceparent(`  ${value}  `)).toBe(value);
  });

  it("缺少请求头 → undefined", () => {
    expect(parseTraceparent(undefined)).toBeUndefined();
  });

  it.each([
    ["版本号不是 00", "01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"],
    ["trace-id 长度不足", "00-4bf92f3577b34da6-00f067aa0ba902b7-01"],
    ["含非十六进制字符", "00-4bf92f3577b34da6a3ce929d0e0e473g-00f067aa0ba902b7-01"],
    ["整体格式错误", "not-a-traceparent"],
  ])("%s → undefined（非法 traceparent 必须丢弃而不是报错）", (_label, value) => {
    expect(parseTraceparent(value)).toBeUndefined();
  });
});

describe("ulidToBytes / buildTraceparent（C-77：镜像是逐位的）", () => {
  it("26 位 ULID 还原成 16 字节", () => {
    const bytes = ulidToBytes("01HZY7K9Q2M4N6P8R0T2V4X6Y8");
    expect(bytes).toHaveLength(16);
  });

  it("长度不是 26 → 抛错", () => {
    expect(() => ulidToBytes("01HZY7K9Q2M4N6P8R0T2V4X6Y")).toThrow(/26 位/);
  });

  it("含非法字符 → 抛错", () => {
    expect(() => ulidToBytes("01HZY7K9Q2M4N6P8R0T2V4X6YU")).toThrow(/非法字符/);
  });

  it("traceparent 的 trace-id 与 trace_id 的 ULID 逐位相同", () => {
    const traceId = "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
    const traceparent = buildTraceparent(traceId);
    const traceHex = traceparent.split("-")[1] ?? "";
    expect(traceHex).toBe(Buffer.from(ulidToBytes("01HZY7K9Q2M4N6P8R0T2V4X6Y8")).toString("hex"));
    expect(traceHex).toHaveLength(32);
  });

  it("不带 `tr_` 前缀也能构造", () => {
    const traceparent = buildTraceparent("01HZY7K9Q2M4N6P8R0T2V4X6Y8");
    expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });
});

describe("buildRequestMeta", () => {
  it("平台自生成时 traceparent 与 trace_id 逐位镜像", () => {
    const meta = buildRequestMeta({});
    expect(meta.trace_id).toMatch(/^tr_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(meta.request_id).toMatch(/^req_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(meta.inherited_traceparent).toBe(false);
    const traceHex = meta.traceparent.split("-")[1] ?? "";
    expect(traceHex).toBe(Buffer.from(ulidToBytes(meta.trace_id.slice(3))).toString("hex"));
  });

  it("入站 traceparent 合法 → 原样沿用（下游不得改写上游 trace-id）", () => {
    const inbound = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    const meta = buildRequestMeta({ traceparent: inbound });
    expect(meta.traceparent).toBe(inbound);
    expect(meta.inherited_traceparent).toBe(true);
  });

  it("入站 traceparent 非法 → 丢弃并重新生成", () => {
    const meta = buildRequestMeta({ traceparent: "garbage" });
    expect(meta.inherited_traceparent).toBe(false);
    expect(meta.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });
});

describe("headerValue", () => {
  it("大小写不敏感", () => {
    expect(headerValue({ "X-Trace-Id": "v" }, "x-trace-id")).toBe("v");
  });

  it("数组取第一项", () => {
    expect(headerValue({ "x-a": ["first", "second"] }, "x-a")).toBe("first");
  });

  it("缺失 → undefined", () => {
    expect(headerValue({}, "x-a")).toBeUndefined();
  });
});

describe("readBearerToken", () => {
  it("取 Bearer 后的令牌", () => {
    expect(readBearerToken({ authorization: "Bearer abc.def.ghi" })).toBe("abc.def.ghi");
  });

  it("大小写不敏感的 Bearer", () => {
    expect(readBearerToken({ authorization: "bearer abc" })).toBe("abc");
  });

  it("缺少请求头 → undefined", () => {
    expect(readBearerToken({})).toBeUndefined();
  });

  it("不是 Bearer 形态 → undefined", () => {
    expect(readBearerToken({ authorization: "Basic abc" })).toBeUndefined();
  });
});

describe("readAgentKey", () => {
  it("取值并去空白", () => {
    expect(readAgentKey({ "x-agent-key": "  ak_xxx  " })).toBe("ak_xxx");
  });

  it("空串视为缺失", () => {
    expect(readAgentKey({ "x-agent-key": "   " })).toBeUndefined();
  });

  it("缺失 → undefined", () => {
    expect(readAgentKey({})).toBeUndefined();
  });
});

describe("readIdempotencyKey", () => {
  it("取值并去空白", () => {
    expect(readIdempotencyKey({ "idempotency-key": " k-1 " })).toBe("k-1");
  });

  it("空串视为未提供", () => {
    expect(readIdempotencyKey({ "idempotency-key": "  " })).toBeUndefined();
  });

  it("缺失 → undefined", () => {
    expect(readIdempotencyKey({})).toBeUndefined();
  });

  it("超长 → 10001（幂等键要落库成索引列，不能无界长）", () => {
    const tooLong = "k".repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1);
    try {
      readIdempotencyKey({ "idempotency-key": tooLong });
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.INVALID_PARAM);
      expect((error as PlatformError).details).toEqual({
        field: "Idempotency-Key",
        reason: `长度不得超过 ${IDEMPOTENCY_KEY_MAX_LENGTH} 字符`,
      });
    }
  });

  it("恰好等于上限 → 放行", () => {
    const exact = "k".repeat(IDEMPOTENCY_KEY_MAX_LENGTH);
    expect(readIdempotencyKey({ "idempotency-key": exact })).toBe(exact);
  });
});

describe("RequestMetaMiddleware", () => {
  it("生成标识、挂到请求上并回写响应头", () => {
    const middleware = new RequestMetaMiddleware();
    const req: RequestWithMeta = { headers: {} };
    const headers: Record<string, string> = {};
    const res: HttpResponseLike = {
      status(): HttpResponseLike {
        return res;
      },
      setHeader(name: string, value: string): void {
        headers[name] = value;
      },
    };
    let called = false;
    middleware.use(req, res, () => {
      called = true;
    });
    expect(called).toBe(true);
    const meta = req.requestMeta;
    expect(meta?.trace_id).toBeDefined();
    expect(headers["X-Platform-Trace-Id"]).toBe(meta?.trace_id);
    expect(headers["X-Request-Id"]).toBe(meta?.request_id);
  });
});

describe("error-details 脱敏（ES-61）", () => {
  it.each([
    "plaintext",
    "secret",
    "password",
    "token",
    "ciphertext",
    "key_hash",
    "key_lookup",
    "authorization",
    "api_key",
    "private_key",
  ])("%s 命中敏感清单", (key) => {
    expect(isSecretDetailKey(key)).toBe(true);
    expect(isSecretDetailKey(key.toUpperCase())).toBe(true);
  });

  it("idempotency_key **不**命中（它 error-codes.yaml 里的必填契约字段）", () => {
    expect(isSecretDetailKey("idempotency_key")).toBe(false);
    expect(isSecretDetailKey("health_path")).toBe(false);
    expect(isSecretDetailKey("required_action")).toBe(false);
  });

  it("命中即整体删除，不是打码", () => {
    const sanitized = sanitizeErrorDetails({
      field: "manifest",
      key_hash: "$argon2id$...",
      nested: { secret: "s", keep: 1 },
      list: [{ token: "t", keep: 2 }],
    });
    expect(sanitized).toEqual({
      field: "manifest",
      nested: { keep: 1 },
      list: [{ keep: 2 }],
    });
  });
});
