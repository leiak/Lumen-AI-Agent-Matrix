/**
 * 出向调用客户端端口（平台 → 智能体）。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §6.3（平台 → 智能体的请求头与签名）；
 *   - `docs/contracts/stream-async.md` §5.1（客户端断开 → 向智能体发取消信号）；
 *   - `docs/contracts/stream-async.md` §2 / §3（SSE 事件序列）；
 *   - `docs/contracts/error-codes.yaml` `30002` / `30004` / `30005`。
 *
 * ## 为什么是端口
 *
 * 出站 HTTP 属于**外部系统**（ES-12）：应用层只认"发一个请求、拿回一个响应"
 * 这件事，具体是 `undici`、`fetch` 还是 gRPC，是基础设施层的选择。
 *
 * ## 签名与时间戳在**基础设施层**计算
 *
 * `X-Platform-Signature` 需要按请求内容计算 HMAC——签名算法属于凭据子系统
 * （基础设施层）。本端口因此接收**已经解析好的凭证明文**与**待签名的元数据**，
 * 由实现负责拼装最终请求头。
 *
 * ## 明文的边界
 *
 * `secret` 只在**这一个函数调用的栈上**存在：它被塞进请求头，然后随
 * `OutboundAgentClient` 返回值一起消失。它不进日志、不进审计、不进错误详情
 * （ES-61 / A-14 / SC-11）。
 *
 * ## 它的家
 *
 * 本文件住在 `@agentvisor/agent-runtime`——出向 HTTP 调用同时服务 api 直调与
 * 编排 agent 节点（ES-04 / ES-14）。
 */

import type { OutboundAuth } from "./outbound-credential";

/** 出向请求。 */
export interface OutboundInvokeRequest {
  /** 完整 URL（`base_url` + `invoke_path`）。 */
  readonly url: string;
  readonly method: "POST";
  /** 调用方需要签名的请求头（`X-Platform-*`）。 */
  readonly headers: Record<string, string>;
  /** 请求体（已序列化的 JSON 字符串）。 */
  readonly body: string;
  /** 单次调用超时（毫秒）。 */
  readonly timeout_ms: number;
  /** 链路标识（进 `X-Platform-Trace-Id`）。 */
  readonly trace_id: string;
  /** 平台请求 ID（进 `X-Platform-Request-Id`）。 */
  readonly request_id: string;
  /** 目标智能体（进 `X-Platform-Agent-Id`）。 */
  readonly agent_id: string;
  /** 所属项目（进 `X-Platform-Project-Id`）。 */
  readonly project_id: string;
  /** 环境名（进 `X-Platform-Environment`）。 */
  readonly environment: string;
  /** 目标能力名（进 `X-Platform-Capability`）。 */
  readonly capability: string;
  /**
   * 取消关联键。
   *
   * 实现用它记住"这条在途请求"，取消时按这个键中止（`native` 模式下取消的
   * 机制就是中止在途请求，见 `docs/contracts/adapter-contract.md` 的取消传导）。
   * 流式调用用 `call_id`，异步任务用 `task_id`；不需要取消时留空。
   */
  readonly cancel_key?: string;
  /** 出向凭证（明文）；`none` 时 `secret` 为 `undefined`。 */
  readonly auth: OutboundAuth;
}

/** 出向响应。 */
export interface OutboundInvokeResponse {
  readonly status: number;
  /** 响应体原文（智能体侧包络，归一化在应用层做）。 */
  readonly body: string;
  readonly headers: Record<string, string>;
  /** 端到端耗时（毫秒），写进 `call_records.duration_ms`。 */
  readonly elapsed_ms: number;
}

/** SSE 事件（智能体 → 平台）。 */
export interface OutboundStreamEvent {
  /** 事件名（`start` / `delta` / `ping` / `error` / `end`）。 */
  readonly event: string;
  /** 事件数据（已 JSON 解析）。 */
  readonly data: Record<string, unknown>;
}

/** 出向调用客户端端口。 */
export interface OutboundAgentClient {
  /** 同步调用。 */
  invoke(request: OutboundInvokeRequest): Promise<OutboundInvokeResponse>;

  /**
   * 打开流式调用。
   *
   * @returns 事件流。实现**必须**在流结束或出错时结束迭代（否则调用方会挂死）。
   */
  openStream(request: OutboundInvokeRequest): Promise<AsyncIterable<OutboundStreamEvent>>;

  /**
   * 向智能体发送取消信号（C-42 / §5.1）。
   *
   * 取消是**尽力而为**：失败只告警不阻断（§6.2），因此本方法**不抛错**，
   * 只返回是否投递成功。
   */
  cancel(request: {
    readonly url: string;
    readonly headers: Record<string, string>;
    readonly timeout_ms: number;
    readonly trace_id: string;
    readonly task_id: string;
  }): Promise<boolean>;

  /**
   * 取消一条**正在进行的流式调用**（§5.1 客户端断开）。
   *
   * 与任务取消分开：流没有 `task_id`，它的标识是本次流的 `call_id`。
   * 同样是**尽力而为**——失败只告警不阻断。
   */
  cancelStream(request: {
    readonly url: string;
    readonly headers: Record<string, string>;
    readonly timeout_ms: number;
    readonly trace_id: string;
    /** 本次流的调用记录 ID（`call_<26 位 ULID>`）。 */
    readonly stream_id: string;
  }): Promise<boolean>;
}
