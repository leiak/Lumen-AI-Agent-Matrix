/**
 * Adapter 契约的类型定义。
 *
 * **契约依据**：[`docs/contracts/adapter-contract.md`](../../../../docs/contracts/adapter-contract.md) §2
 * 「TypeScript 接口定义」——该节是类型层的**唯一真源**，本文件逐字对齐它的
 * 字段名与语义，不改名、不加字段、不删字段。
 *
 * ## 为什么这份类型住在**包**里
 *
 * 适配器有三类消费者：
 *   - `apps/adapter-runtime`（**宿主进程**：装载 Profile、执行适配）；
 *   - `apps/api`（**发起方**：把 adapted 调用转成内部 RPC 请求）；
 *   - 未来的第三方 Profile 实现（写自己的适配器，引用这里的类型）。
 *
 * ES-04 禁止 `apps/` 互相 import，所以类型必须下沉到 `packages/`
 * （ES-14：垂直切片只被 app 依赖，不被其它包依赖）。
 *
 * ## 方向性硬约束（C-53 / ADR-0007）
 *
 * **智能体 → 平台**方向允许 `HTTP 200 + 非 0 code`；Adapter 负责把它归一化成
 * 平台包络。**平台 → 智能体**方向不存在这条豁免——"业务错误走 200"的豁免
 * **只适用于智能体侧**。
 */

import type { ErrorDetails } from "@agentvisor/protocol";

/**
 * 平台统一响应包络。字段集恒为 6 项，`details` 仅失败时可选。
 *
 * 与 `@agentvisor/protocol` 的 `Envelope<T>` **结构一致**，但这里单独声明：
 * 包与包之间不互相依赖（ES-14），重复声明一个**形状**不构成依赖。
 */
export interface AdapterEnvelope {
  /** 业务错误码。0 成功，非 0 失败。取值见 `error-codes.yaml`。 */
  readonly code: number;
  /** 英文短描述，**不得用于逻辑判断**。 */
  readonly message: string;
  /** 业务结果，失败时恒为 `null`。 */
  readonly data: unknown;
  /** 链路标识，格式 `tr_<26 位 ULID>`。 */
  readonly trace_id: string;
  /** 请求标识，格式 `req_<26 位 ULID>`。 */
  readonly request_id: string;
  /** 服务端生成时间，ISO 8601 UTC。 */
  readonly timestamp: string;
  /** 结构化错误上下文，仅失败时可出现。 */
  readonly details?: ErrorDetails;
}

/** SSE 事件类型。与 `openapi.yaml` 的 `StreamEvent` 一致。 */
export type AdapterStreamEventType = "start" | "delta" | "ping" | "error" | "end";

/** 归一化后的流式事件。所有事件必带 `trace_id` / `span_id`。 */
export interface AdapterStreamEvent {
  readonly event: AdapterStreamEventType;
  readonly data: {
    /** 链路标识。 */
    readonly trace_id: string;
    /** W3C span 标识。 */
    readonly span_id: string;
    /** 仅 `delta` 携带，必须单调递增，从 1 开始。 */
    readonly seq?: number;
    /** 仅 `start` 携带：被调用的能力名（流式契约 §3）。 */
    readonly capability?: string;
    /** 增量文本。 */
    readonly content?: string;
    /** 仅 `error` 事件携带，取平台错误码。 */
    readonly code?: number;
    /** 仅 `error` 事件携带。 */
    readonly message?: string;
    /** 仅 `end` 事件携带。 */
    readonly finish_reason?: string;
    /** token 用量统计。 */
    readonly usage?: Record<string, unknown>;
  };
}

/** Adapter 支持的能力维度。 */
export interface AdapterCapabilities {
  /** 是否能把私有协议转换为统一调用请求（capability + input）。 */
  readonly invoke: boolean;
  /** 是否支持 SSE 流式。 */
  readonly stream: boolean;
  /** 是否支持异步任务受理与轮询。 */
  readonly async_task: boolean;
  /** 是否支持任务取消（`cancelTask`）。 */
  readonly cancel: boolean;
  /** 是否提供健康探测实现（`healthProbe`）。 */
  readonly health: boolean;
}

/** Adapter Profile：注册到平台的插件标识与能力声明。 */
export interface AdapterProfile {
  /** Profile 标识。与 Manifest 的 `runtime.adapter` 对应。 */
  readonly id: string;
  /** Profile 自身的 SemVer 版本。 */
  readonly version: string;
  /** 人类可读名称。 */
  readonly display_name: string;
  /** 该 Profile 支持的能力维度。 */
  readonly capabilities: AdapterCapabilities;
  /** 私有配置结构定义，平台据此校验 `adapter_config`。 */
  readonly config_schema?: Record<string, unknown>;
  /** 适用的智能体类型；为空表示适用全部。 */
  readonly applies_to_agent_types?: readonly string[];
}

/** 一次调用的上下文。由平台注入，Adapter 不得修改。 */
export interface AdapterContext {
  /** 平台侧链路标识。 */
  readonly trace_id: string;
  /** 平台侧请求标识。 */
  readonly request_id: string;
  /** W3C traceparent，链路传播的唯一权威。 */
  readonly traceparent?: string;
  /** 租户标识。 */
  readonly tenant_id: string;
  /** 项目标识。 */
  readonly project_id: string;
  /** 环境名（非 id）。 */
  readonly environment: string;
  /** 智能体名。 */
  readonly agent_name: string;
  /** 智能体版本（SemVer 串）。 */
  readonly agent_version: string;
  /** 被调用的能力名。 */
  readonly capability: string;
  /** 实际生效的超时（毫秒），平台已按 min 语义计算完毕。 */
  readonly timeout_ms: number;
  /** 取消信号，触发即表示调用方已放弃本次调用。 */
  readonly signal?: AbortSignal;
  /** 出向凭证。Adapter 负责按 Manifest 的 `auth` 注入到出站请求。 */
  readonly credential?: AdapterCredential;
  /** Manifest 的 `runtime` 片段（`base_url` / `invoke_path` / `health_path` 等）。 */
  readonly runtime: AdapterRuntimeFragment;
  /** 私有配置，已按 Profile 的 `config_schema` 校验。 */
  readonly adapter_config?: Record<string, unknown>;
}

/** 出向凭证。 */
export interface AdapterCredential {
  readonly type: "api_key" | "oauth2" | "mtls" | "none";
  /** `api_key` 模式下承载密钥的请求头名。 */
  readonly header?: string;
  /** `api_key` / `oauth2` 的实际值；`mtls` 为客户端证书材料。 */
  readonly value?: string;
  /** `mtls` 的 CA 证书引用。 */
  readonly ca_ref?: string;
}

/** Manifest 的 `runtime` 片段。 */
export interface AdapterRuntimeFragment {
  readonly protocol: "http" | "https" | "grpc" | "ws" | "mq";
  readonly base_url: string;
  readonly invoke_path: string;
  readonly health_path: string;
  readonly streaming: boolean;
  readonly async_task: boolean;
  readonly timeout_ms: number;
}

/** 平台 → Adapter 的调用请求。字段与统一调用请求体一致。 */
export interface AdapterRequest {
  /** 能力名。 */
  readonly capability: string;
  /** 能力输入，必须符合该能力的 `input_schema`。 */
  readonly input: Record<string, unknown>;
  readonly options: {
    readonly stream: boolean;
    readonly async: boolean;
    /** 未指定时取 `context.timeout_ms`。 */
    readonly timeout_ms?: number;
    /** 幂等键，原样透传给上游（若上游支持）。 */
    readonly idempotency_key?: string;
  };
}

/** Adapter → 平台的响应。 */
export interface AdapterResponse {
  /** 归一化后的统一包络，`code=0` 表示成功。 */
  readonly envelope: AdapterEnvelope;
  /** 异步受理结果。 */
  readonly task?: {
    readonly task_id: string;
    readonly status: "pending" | "running";
    readonly poll_url: string;
  };
  /** Adapter 实际耗时（毫秒），用于 SLA 与超时归因。 */
  readonly elapsed_ms?: number;
}

/** 健康探测结果。 */
export interface AdapterHealthReport {
  readonly healthy: boolean;
  /** 上游 HTTP 状态；非 HTTP 传输（如 mq）可为 `undefined`。 */
  readonly upstream_status?: number;
  /** 人类可读原因，写入 `details.reason`。 */
  readonly reason?: string;
  /** 探测耗时（毫秒）。 */
  readonly elapsed_ms?: number;
}

/**
 * Adapter 插件接口。所有方法必须自行尊重 `context.signal`。
 *
 * 实现方**不得吞掉 AbortError**，须将取消转换为可识别的取消结果。
 */
export interface Adapter {
  /** 同步调用。实现必须返回归一化后的包络。 */
  invoke(req: AdapterRequest, ctx: AdapterContext): Promise<AdapterResponse>;
  /**
   * 流式调用。返回事件流，实现须保证
   * `start → (delta | ping)* → end | error` 的序列与 `delta.seq` 单调递增。
   */
  invokeStream(req: AdapterRequest, ctx: AdapterContext): AsyncIterable<AdapterStreamEvent>;
  /** 取消异步任务。必须幂等：重复调用不得产生副作用，也不得抛错。 */
  cancelTask(task_id: string, ctx: AdapterContext): Promise<void>;
  /** 健康探测。用于注册期连通性检查与运行期探活。 */
  healthProbe(ctx: AdapterContext): Promise<AdapterHealthReport>;
}
