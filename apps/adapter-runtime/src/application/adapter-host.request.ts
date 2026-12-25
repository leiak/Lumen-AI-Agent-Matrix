/**
 * 内部 RPC 请求体的**解析与校验**（宿主侧）。
 *
 * 契约依据：
 *   - `docs/contracts/adapter-runtime.md` §3（请求体）、§3.1（字段语义）、§6（错误口径）；
 *   - `docs/contracts/adapter-contract.md` §2（`AdapterContext` / `AdapterRequest` 的形状）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md` §三（凭证边界）、
 *     §五（内部 RPC 与 Agent 契约的边界）。
 *
 * ## 为什么宿主要**逐字段校验**而不是直接转发
 *
 * 宿主是**独立进程**（ADR-0019），它的入向端口面对的是"平台内部服务"——
 * 但"内部"不等于"可信"。平台侧的一个 bug（把 `runtime` 段拼错、把
 * `scope` 漏了）如果不在宿主这里挡住，就会变成一次**带着错误上下文**的
 * 上游调用，而上游可能已经产生了副作用。
 *
 * 更要紧的是**错误口径**：字段缺失必须落 `10001 INVALID_PARAM`，
 * 而不是让 `undefined` 一路传到出站客户端、最后变成一个语焉不详的
 * `30004 ADAPTER_ERROR`——那样排障时看到的是"上游坏了"，实际上上游根本没被调用。
 *
 * ## 为什么这一层住在 `application`
 *
 * 工程规范 ES-11：应用层不含 NestJS 装饰器、不含 SQL、不含 HTTP 客户端。
 * 这里是纯函数（输入 `unknown`，输出 `AdapterContext` + `AdapterRequest`），
 * 所以它既能被控制器调用，也能被单测直接调用。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type {
  AdapterContext,
  AdapterCredential,
  AdapterRequest,
  AdapterRuntimeFragment,
} from "@agentvisor/adapter-sdk";

/** 解析后的内部 RPC 请求（宿主视角）。 */
export interface AdapterHostRequest {
  /** Profile 标识（= Manifest `runtime.adapter`）。 */
  readonly profile_id: string;
  /** Profile 版本；`undefined` 表示取注册表里版本号最高的那个。 */
  readonly profile_version: string | undefined;
  /** 归一化后的调用请求。 */
  readonly request: AdapterRequest;
  /** 归一化后的调用上下文。 */
  readonly context: AdapterContext;
}

/** 合法的上游传输协议（与 Manifest `runtime.protocol` 的枚举一致）。 */
const RUNTIME_PROTOCOLS: readonly AdapterRuntimeFragment["protocol"][] = [
  "http",
  "https",
  "grpc",
  "ws",
  "mq",
];

/** 合法的凭证类型（与 Manifest `auth.type` 的枚举一致）。 */
const CREDENTIAL_TYPES: readonly AdapterCredential["type"][] = [
  "api_key",
  "oauth2",
  "mtls",
  "none",
];

/**
 * 解析并校验一份内部 RPC 请求体。
 *
 * @throws PlatformError `10001 INVALID_PARAM`（字段缺失 / 类型不对 / 枚举越界）。
 */
export function parseAdapterHostRequest(body: unknown): AdapterHostRequest {
  const root = requireObject(body, "body");
  const capability = requireString(root["capability"], "capability");
  const input = requireObject(root["input"], "input");
  const options = requireObject(root["options"], "options");
  const runtime = readRuntime(requireObject(root["runtime"], "runtime"));
  const trace = requireObject(root["trace"], "trace");
  const scope = requireObject(root["scope"], "scope");

  const request: AdapterRequest = {
    capability,
    input,
    options: {
      stream: optionalBoolean(options["stream"], "options.stream") ?? false,
      async: optionalBoolean(options["async"], "options.async") ?? false,
      timeout_ms: optionalNumber(options["timeout_ms"], "options.timeout_ms"),
    },
  };

  const context: AdapterContext = {
    trace_id: requireString(trace["trace_id"], "trace.trace_id"),
    request_id: requireString(trace["request_id"], "trace.request_id"),
    traceparent: optionalString(trace["traceparent"], "trace.traceparent"),
    tenant_id: requireString(scope["tenant_id"], "scope.tenant_id"),
    project_id: requireString(scope["project_id"], "scope.project_id"),
    environment: requireString(scope["environment"], "scope.environment"),
    agent_name: requireString(scope["agent_name"], "scope.agent_name"),
    agent_version: requireString(scope["agent_version"], "scope.agent_version"),
    capability,
    timeout_ms: request.options.timeout_ms ?? runtime.timeout_ms,
    credential: readCredential(root["credential"]),
    runtime,
    adapter_config: optionalObject(root["adapter_config"], "adapter_config"),
  };

  return {
    profile_id: requireString(root["adapter"], "adapter"),
    profile_version: optionalString(root["version"], "version"),
    request,
    context,
  };
}

/** 读 Manifest `runtime` 段的快照。 */
function readRuntime(source: Record<string, unknown>): AdapterRuntimeFragment {
  const protocol = requireString(source["protocol"], "runtime.protocol");
  if (!RUNTIME_PROTOCOLS.includes(protocol as AdapterRuntimeFragment["protocol"])) {
    throw invalidParam("runtime.protocol");
  }
  return {
    protocol: protocol as AdapterRuntimeFragment["protocol"],
    base_url: requireString(source["base_url"], "runtime.base_url"),
    invoke_path: requireString(source["invoke_path"], "runtime.invoke_path"),
    health_path: requireString(source["health_path"], "runtime.health_path"),
    streaming: optionalBoolean(source["streaming"], "runtime.streaming") ?? false,
    async_task: optionalBoolean(source["async_task"], "runtime.async_task") ?? false,
    timeout_ms: requireNumber(source["timeout_ms"], "runtime.timeout_ms"),
  };
}

/** 读已解析的出向凭证（明文只在这一次调用的栈上存在）。 */
function readCredential(raw: unknown): AdapterCredential | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  const source = requireObject(raw, "credential");
  const type = requireString(source["type"], "credential.type");
  if (!CREDENTIAL_TYPES.includes(type as AdapterCredential["type"])) {
    throw invalidParam("credential.type");
  }
  return {
    type: type as AdapterCredential["type"],
    header: optionalString(source["header"], "credential.header"),
    value: optionalString(source["value"], "credential.value"),
    ca_ref: optionalString(source["ca_ref"], "credential.ca_ref"),
  };
}

/** 读一个对象字段（缺省或非对象 → `10001`）。 */
function requireObject(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw invalidParam(path);
  }
  return value as Record<string, unknown>;
}

/** 读一个可选对象字段（缺省 → `undefined`；非对象 → `10001`）。 */
function optionalObject(value: unknown, path: string): Record<string, unknown> | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return requireObject(value, path);
}

/** 读一个非空字符串字段。 */
function requireString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw invalidParam(path);
  }
  return value;
}

/** 读一个可选字符串字段。 */
function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw invalidParam(path);
  }
  return value;
}

/** 读一个有限数字字段。 */
function requireNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidParam(path);
  }
  return value;
}

/** 读一个可选的有限数字字段。 */
function optionalNumber(value: unknown, path: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return requireNumber(value, path);
}

/** 读一个可选布尔字段。 */
function optionalBoolean(value: unknown, path: string): boolean | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw invalidParam(path);
  }
  return value;
}

/**
 * 构造参数非法异常。
 *
 * `details` 里只放**字段路径**，**不放收到的值**——收到的值可能是凭证明文
 * （`credential.value`），回显它等于把秘密发回去（ES-61 / TC-ADAPTER-RPC-9）。
 */
function invalidParam(path: string): PlatformError {
  return new PlatformError(ERROR_CODES.INVALID_PARAM, "请求参数不合法", {
    field: path,
    reason: "missing_or_invalid",
  });
}
