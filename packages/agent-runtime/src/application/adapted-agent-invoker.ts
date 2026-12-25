/**
 * adapted 模式的出向调用端口（平台 → **适配器宿主**）。
 *
 * 契约依据：
 *   - `docs/contracts/adapter-runtime.md` §2（端点）、§3（请求体）、§3.1（字段语义）、
 *     §4（响应）、§7（超时）；
 *   - `docs/contracts/adapter-contract.md` §4（双模式差异）、§7（超时与取消）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md`（宿主是独立进程）；
 *   - `docs/conflict-ledger.md` C-59（平台内部服务调用**不走** Agent 契约）、
 *     C-133（宿主形态与内部 RPC 通道的裁决）。
 *
 * ## 为什么它是**端口**而不是一个 HTTP 客户端
 *
 * 出站 HTTP 属于**外部系统**（ES-12）：应用层只认"发一个请求、拿回一个响应"
 * 这件事。`apps/api` 与 `apps/worker-task` 用 HTTP + 内部令牌实现它；
 * 测试里可以用假实现替换。
 *
 * ## 为什么端口的形状**逐字等于**内部 RPC 的请求体
 *
 * 这个端口的形状就是 `docs/contracts/adapter-runtime.md` §3 那份 jsonc。
 * 它**不是**"平台内部的形状"，也不是"再抽象一层的形状"——
 * 抽象一层的代价是：平台拼一份、客户端再翻译一份，两份形状会**漂移**，
 * 而且漂移**不会编译报错**（只在联调时表现为"宿主说字段缺失"）。
 *
 * 所以这里的类型**逐字重新声明**了 §3 的那份形状，而不是引用
 * `@agentvisor/adapter-sdk`：ES-14 规定垂直切片之间禁止互相依赖
 * （`agent-runtime` 与 `adapter-sdk` 谁都不该 import 谁）。
 * 重复声明一个**形状**不是依赖；两边由同一份契约产物约束，并被契约测试守住。
 *
 * ## 超时：**平台侧算一次，宿主侧不再算**
 *
 * `options.timeout_ms` 是**平台侧算好的生效超时**（`effectiveCallTimeoutMs`
 * 已经把 Manifest、请求选项、部署配置三者取了 min）。
 * 宿主把它当作本次调用的**唯一超时真源**——它不再与 `runtime.timeout_ms`
 * 取 min，因为 `runtime.timeout_ms` 只是 Manifest 的快照，已经被算进那个 min 里。
 * 详见 [ADR-0019 §七](../../../docs/adr/0019-adapter-host-process-and-internal-rpc.md)。
 *
 * ## 明文的边界
 *
 * `credential.value` 是**已解析**的出向凭证明文（由平台侧解析，见 ADR-0019 §三）。
 * 它只在这一个函数调用的栈上存在：不进日志、不进审计、不进错误详情
 * （ES-61 / A-14 / SC-11）。
 */

import type { OutboundStreamEvent } from "./outbound-agent.client";

/** Manifest `runtime` 片段（宿主按这份快照出站，不解析 Manifest）。 */
export interface AdaptedRuntimeFragment {
  readonly protocol: "http" | "https" | "grpc" | "ws" | "mq";
  readonly base_url: string;
  readonly invoke_path: string;
  readonly health_path: string;
  readonly streaming: boolean;
  readonly async_task: boolean;
  readonly timeout_ms: number;
}

/** 已解析的出向凭证（**明文只在内存里**）。 */
export interface AdaptedCredential {
  readonly type: "api_key" | "oauth2" | "mtls" | "none";
  /** `api_key` 模式下承载密钥的请求头名。 */
  readonly header?: string;
  /** `api_key` / `oauth2` 的实际值。 */
  readonly value?: string;
  /** `mtls` 的 CA 证书引用。 */
  readonly ca_ref?: string;
}

/** 调用的作用域（租户 / 项目 / 环境 / 智能体身份）。 */
export interface AdaptedScope {
  readonly tenant_id: string;
  readonly project_id: string;
  /** 环境名（非 id）。 */
  readonly environment: string;
  /** 智能体名。 */
  readonly agent_name: string;
  /** 智能体版本（SemVer 串）。 */
  readonly agent_version: string;
}

/** 链路标识（宿主原样带到上游；`traceparent` 是唯一权威）。 */
export interface AdaptedTrace {
  readonly trace_id: string;
  readonly request_id: string;
  /** W3C `traceparent`。 */
  readonly traceparent: string | undefined;
}

/** adapted 模式的一次调用请求（平台 → 宿主）。**逐字等于契约 §3 的请求体**。 */
export interface AdaptedInvokeRequest {
  /** Profile 标识（= Manifest `runtime.adapter`）。 */
  readonly adapter: string;
  /** Profile 版本；`undefined` 表示取注册表里版本号最高的那个。 */
  readonly version: string | undefined;
  /** 能力名。 */
  readonly capability: string;
  /** 业务入参。 */
  readonly input: Record<string, unknown>;
  readonly options: {
    readonly stream: boolean;
    readonly async: boolean;
    /** 生效超时（毫秒）——**平台侧已按 min 语义算好**，宿主直接采用。 */
    readonly timeout_ms: number;
  };
  /** Manifest `runtime` 段的快照。 */
  readonly runtime: AdaptedRuntimeFragment;
  /** 部署级私有配置。 */
  readonly adapter_config: Record<string, unknown> | undefined;
  /** 已解析的出向凭证。 */
  readonly credential: AdaptedCredential | undefined;
  /** 调用作用域。 */
  readonly scope: AdaptedScope;
  /** 链路标识。 */
  readonly trace: AdaptedTrace;
  /** 取消关联键（流式 = `call_id`，异步 = `task_id`）。 */
  readonly cancel_key: string | undefined;
}

/** adapted 模式的调用响应（宿主 → 平台）。 */
export interface AdaptedInvokeResponse {
  /** 宿主的 HTTP 状态（失败时为非 2xx）。 */
  readonly status: number;
  /** 响应体原文（平台包络，归一化在应用层做）。 */
  readonly body: string;
  /** 端到端耗时（毫秒）。 */
  readonly elapsed_ms: number;
}

/**
 * adapted 模式的出向调用端口。
 *
 * 实现方负责：拼装内部 RPC 请求、带上内部令牌、解析 SSE。
 */
export interface AdaptedAgentInvoker {
  /** 同步调用。 */
  invoke(request: AdaptedInvokeRequest): Promise<AdaptedInvokeResponse>;

  /**
   * 打开流式调用。
   *
   * @returns 事件流。实现**必须**在流结束或出错时结束迭代（否则调用方会挂死）。
   */
  openStream(request: AdaptedInvokeRequest): Promise<AsyncIterable<OutboundStreamEvent>>;
}
