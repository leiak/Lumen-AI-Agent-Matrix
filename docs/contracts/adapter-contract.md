# Adapter 接入契约

> 平台侧适配器如何把存量系统的私有协议转换为 AgentVisor 统一契约。

**真源状态**：本文档解释 `agent-manifest.schema.json` 与 `response-envelope.schema.json` 的真源；
Adapter 的行为约定与错误翻译规则以本文档为准。

## 相关

- [Manifest 契约](./agent-manifest.md) —— `contract_mode` / `adapter` / `auth` 的字段语义
- [统一响应包络](./response-envelope.md) —— 包络字段集与失败形态
- [错误码](./error-codes.md) —— 错误码分区与 `code → HTTP` 映射
- [冲突台账](../conflict-ledger.md) —— C-03 双模式 / C-12 双轨 / C-53 方向澄清

---

## 1. Adapter 的定位

Adapter 是**平台侧**的协议转换插件，只在 `runtime.contract_mode = adapted` 时参与调用链。

| 项       | 说明                                                                                        |
| -------- | ------------------------------------------------------------------------------------------- |
| 归属     | 平台（Platform），不属于任何智能体；平台自身不算 Agent（ADR-0014）                          |
| 触发条件 | Manifest 声明 `contract_mode=adapted` 且 `runtime.adapter` 命中已注册 Profile               |
| 职责     | ① 私有协议 ↔ 统一契约双向转换 ② 出向凭证注入 ③ 上游错误 → 平台错误码翻译 ④ SSE 事件序列重排 |
| 不负责   | ① 权限判定 ② 限流/配额 ③ 编排 ④ 业务语义改写 ⑤ 输出契约校验（由平台在包络归一后做）         |
| 幂等性   | Adapter 的 `invoke` **不保证幂等**；调用方需通过 `Idempotency-Key` 自行保证                 |

---

## 2. TypeScript 接口定义

```typescript
// docs/contracts/adapter-contract.md —— Adapter 契约类型定义
// 字段名与 response-envelope.schema.json 严格一致，不得改名。

/** 平台统一响应包络。字段集恒为 6 项，details 仅失败时可选。 */
export interface AdapterEnvelope {
  code: number; // 业务错误码。0 成功，非 0 失败。取值见 error-codes.yaml
  message: string; // 英文短描述，不得用于逻辑判断
  data: unknown | null; // 业务结果，失败时恒为 null
  trace_id: string; // 链路标识，格式 tr_<26位ULID>
  request_id: string; // 请求标识，格式 req_<26位ULID>
  timestamp: string; // 服务端生成时间，ISO 8601 UTC
  details?: Record<string, unknown>; // 结构化错误上下文，仅失败时可出现
}

/** SSE 事件类型。与 openapi.yaml 的 StreamEvent 一致。 */
export type AdapterStreamEventType = "start" | "delta" | "ping" | "error" | "end";

/** 归一化后的流式事件。所有事件必带 trace_id / span_id。 */
export interface AdapterStreamEvent {
  event: AdapterStreamEventType;
  data: {
    trace_id: string; // 链路标识
    span_id: string; // W3C span 标识
    seq?: number; // 仅 delta 携带，必须单调递增，从 1 开始
    content?: string; // 增量文本
    code?: number; // 仅 error 事件携带，取平台错误码
    message?: string; // 仅 error 事件携带
    finish_reason?: string; // 仅 end 事件携带
    usage?: Record<string, unknown>; // token 用量统计
  };
}

/** Adapter 支持的能力维度。 */
export interface AdapterCapabilities {
  invoke: boolean; // 是否能把私有协议转换为统一调用请求（capability + input）
  stream: boolean; // 是否支持 SSE 流式
  async_task: boolean; // 是否支持异步任务受理与轮询
  cancel: boolean; // 是否支持任务取消（cancelTask）
  health: boolean; // 是否提供健康探测实现（healthProbe）
}

/** Adapter Profile：注册到平台的插件标识与能力声明。 */
export interface AdapterProfile {
  /** Profile 标识。与 Manifest 的 runtime.adapter 对应，必须匹配 ^[a-z][a-z0-9_-]{1,63}$。 */
  id: string;
  version: string; // Profile 自身的 SemVer 版本
  display_name: string; // 人类可读名称
  capabilities: AdapterCapabilities; // 该 Profile 支持的能力维度
  config_schema?: Record<string, unknown>; // 私有配置结构定义，平台据此校验 adapter_config
  applies_to_agent_types?: string[]; // 适用的智能体类型；为空表示适用全部
}

/** 一次调用的上下文。由平台注入，Adapter 不得修改。 */
export interface AdapterContext {
  trace_id: string; // 平台侧链路标识
  request_id: string; // 平台侧请求标识
  traceparent?: string; // W3C traceparent，链路传播的唯一权威
  tenant_id: string; // 租户标识
  project_id: string; // 项目标识
  environment: string; // 环境名（非 id）
  agent_name: string; // 智能体名
  agent_version: string; // 智能体版本（SemVer 串）
  capability: string; // 被调用的能力名
  timeout_ms: number; // 实际生效的超时（毫秒），平台已按 min 语义计算完毕
  signal?: AbortSignal; // 取消信号，触发即表示调用方已放弃本次调用
  /** 出向凭证。Adapter 负责按 Manifest 的 auth 注入到出站请求。 */
  credential?: {
    type: "api_key" | "oauth2" | "mtls" | "none";
    header?: string; // api_key 模式下承载密钥的请求头名
    value?: string; // api_key / oauth2 的实际值；mtls 为客户端证书材料
    ca_ref?: string; // mtls 的 CA 证书引用
  };
  /** Manifest 的 runtime 片段（base_url / invoke_path / health_path 等）。 */
  runtime: {
    protocol: "http" | "https" | "grpc" | "ws" | "mq";
    base_url: string;
    invoke_path: string;
    health_path: string;
    streaming: boolean;
    async_task: boolean;
    timeout_ms: number;
  };
  adapter_config?: Record<string, unknown>; // 私有配置，已按 Profile 的 config_schema 校验
}

/** 平台 → Adapter 的调用请求。字段与统一调用请求体一致。 */
export interface AdapterRequest {
  capability: string; // 能力名
  input: Record<string, unknown>; // 能力输入，必须符合该能力的 input_schema
  options: {
    stream: boolean;
    async: boolean;
    timeout_ms?: number; // 未指定时取 context.timeout_ms
    idempotency_key?: string; // 幂等键，原样透传给上游（若上游支持）
  };
}

/** Adapter → 平台的响应。 */
export interface AdapterResponse {
  envelope: AdapterEnvelope; // 归一化后的统一包络，code=0 表示成功
  task?: { task_id: string; status: "pending" | "running"; poll_url: string }; // 异步受理结果
  elapsed_ms?: number; // Adapter 实际耗时（毫秒），用于 SLA 与超时归因
}

/** 健康探测结果。 */
export interface AdapterHealthReport {
  healthy: boolean;
  upstream_status?: number; // 上游 HTTP 状态；非 HTTP 传输（如 mq）可为 undefined
  reason?: string; // 人类可读原因，写入 details.reason
  elapsed_ms?: number; // 探测耗时（毫秒）
}

/**
 * Adapter 插件接口。所有方法必须自行尊重 context.signal。
 * 实现方不得吞掉 AbortError，须将取消转换为可识别的取消结果。
 */
export interface Adapter {
  /** 同步调用。实现必须返回归一化后的包络。 */
  invoke(req: AdapterRequest, ctx: AdapterContext): Promise<AdapterResponse>;
  /**
   * 流式调用。返回事件流，实现须保证
   * start → (delta | ping)* → end | error 的序列与 delta.seq 单调递增。
   */
  invokeStream(req: AdapterRequest, ctx: AdapterContext): AsyncIterable<AdapterStreamEvent>;
  /** 取消异步任务。必须幂等：重复调用不得产生副作用，也不得抛错。 */
  cancelTask(task_id: string, ctx: AdapterContext): Promise<void>;
  /** 健康探测。用于注册期连通性检查与运行期探活。 */
  healthProbe(ctx: AdapterContext): Promise<AdapterHealthReport>;
}

/** 插件注册函数返回的句柄。 */
export interface AdapterRegistration {
  profile: AdapterProfile;
  adapter: Adapter; // 该 Profile 绑定的适配器实现
  unregister(): void; // 注销句柄
}

/** 平台内部的 Profile 注册表。全局唯一，进程内单例。 */
export interface AdapterRegistry {
  get(id: string): AdapterProfile | undefined;
  list(): AdapterProfile[];
  register(profile: AdapterProfile, adapter: Adapter): AdapterRegistration;
}

/** 校验 Profile 标识是否合法。 */
export const ADAPTER_ID_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;
```

---

## 3. 插件注册方式

### 3.1 标识命名规则

Profile 标识（= Manifest 的 `runtime.adapter`）必须匹配 `^[a-z][a-z0-9_-]{1,63}$`。

| 规则     | 值                                                 |
| -------- | -------------------------------------------------- |
| 首字符   | 小写字母                                           |
| 后续字符 | 小写字母 / 数字 / 下划线 / 连字符                  |
| 总长度   | 2 ~ 64（含）                                       |
| 大小写   | 全部小写，平台按精确串匹配（**不**做大小写不敏感） |
| 唯一性   | 进程内全局唯一；重复注册抛错                       |

推荐命名：`<协议族>-<业务域>`，如 `legacy-rest`、`openai-compat`、`grpc-web`、`legacy-form`、`private-soap`、`internal-svc`。

### 3.2 注册表结构与注册函数

注册表是**进程内单例**，由平台在启动时装载（`AdapterRegistry`）。注册顺序不影响调用。

```typescript
/** 进程内单例注册表，由平台启动时装载。 */
declare const registry: AdapterRegistry;

/**
 * 注册一个 Adapter Profile。幂等键为 profile.id + profile.version。
 * 标识非法或未实现 invoke 时抛错，平台在启动期捕获并跳过该 Profile。
 */
export function registerAdapterProfile(profile: AdapterProfile, adapter: Adapter): AdapterRegistration {
  if (!ADAPTER_ID_PATTERN.test(profile.id)) {
    throw new Error(`非法 adapter profile 标识：${profile.id}`);
  }
  if (!adapter.invoke) {
    throw new Error(`adapter profile ${profile.id} 必须实现 invoke`);
  }
  return registry.register(profile, adapter);
}
```

### 3.3 与 Manifest `runtime.adapter` 的对应

| 场景                                               | 行为                                                       | 失败码                                                                                  |
| -------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `contract_mode=native`                             | 不查注册表；Manifest 出现 `runtime.adapter` 视为冗余，忽略 | —                                                                                       |
| `adapted` 且 `runtime.adapter` 缺失                | 注册期拦截（R-06）                                         | `20015 CONTRACT_MODE_UNSUPPORTED`                                                       |
| `adapted` 且标识未注册                             | 注册期拦截；运行时同样拦截                                 | `20015 CONTRACT_MODE_UNSUPPORTED`                                                       |
| `adapted` 且 Profile 不支持该能力维度              | 调用期拦截                                                 | `30003 CAPABILITY_UNSUPPORTED` / `30007 STREAM_UNSUPPORTED` / `30008 ASYNC_UNSUPPORTED` |
| `adapter_config` 不符合 Profile 的 `config_schema` | 注册期拦截                                                 | `10001 INVALID_PARAM`                                                                   |

> 标识与 Manifest 字段一一对应：**Manifest 写什么，平台就调哪个 Profile**。平台不按 `agent.type` 猜测 Profile。

### 3.4 版本兼容与灰度

| 维度         | 规则                                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------------------------------- |
| Profile 版本 | SemVer。**MAJOR** 变更 = 包络结构或错误语义不兼容，须同时提供旧版与新版并分批切流                                |
| 兼容判定     | 平台校验 `profile.version` 与 Manifest `schema_version` 的兼容矩阵；不匹配返回 `20015 CONTRACT_MODE_UNSUPPORTED` |
| Profile 灰度 | 同一 Profile 的多版本并存时，由部署灰度 `weight` 分流（见 [状态机](../domain/state-machines.md)）                |
| 废弃         | Profile 下线前须发告警头并保留可回滚窗口；下线后仍被 Manifest 引用则 `20015`                                     |
| 禁止项       | 不得跨租户可见；不得在运行时热替换进程内实现，须走发布流程                                                       |

---

## 4. 双 `contract_mode` 的行为差异

`runtime.contract_mode` 取值 `native` / `adapted`，由 C-03 裁决。对外包络**永远统一**，差异只在“谁来干活”。

| 对比项                         | `native`                                            | `adapted`                                                                                     |
| ------------------------------ | --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 谁实现统一包络                 | 智能体自己返回 6 项包络                             | **平台 Adapter** 构造包络                                                                     |
| 谁负责凭证注入                 | 智能体自行校验（平台仍持有出向凭证）                | **Adapter** 按 `auth` 把凭证注入上游请求头                                                    |
| 谁负责错误翻译                 | 智能体直接返回平台错误码                            | **Adapter** 把上游私有错误翻译为平台码                                                        |
| 谁负责 SSE 事件序列            | 智能体直接产出 `start → delta* → end`               | **Adapter** 重排/补齐事件序列                                                                 |
| 谁负责 `seq`                   | 智能体自行编号                                      | **Adapter** 分配 `seq`（从 1 单调递增）                                                       |
| 流式支持                       | 依据 `runtime.streaming` 与能力级 `supports_stream` | 依据 Profile `capabilities.stream` 与上游实际能力                                             |
| 异步支持                       | 依据 `runtime.async_task` 与能力级 `supports_async` | 依据 Profile `capabilities.async_task`                                                        |
| 注册期校验项                   | Manifest 校验 + `health_path` 探测                  | Manifest 校验 + Profile 存在性 + `adapter_config` 校验 + `health_path` 探测（探测走 Profile） |
| 新接入是否允许                 | **允许，且为唯一允许**（ADR-0007）                  | **不允许**。仅存量系统迁移                                                                    |
| 智能体侧可否 `200 + 非 0 code` | 不允许。原生实现必须返回平台包络与平台错误码        | **允许**。上游私有协议的 `200 + 业务失败` 由 Adapter 归一化（C-53）                           |

> **方向澄清（C-53）**：“业务错误走 200”这句话**仅适用于智能体→平台方向**。
> 平台侧 API 失败必有非 2xx（C-12），且 `code → HTTP` 是函数。

---

## 5. 六类 Profile 的映射方式

### 5.1 ① HTTP REST 存量接口

| 项           | 内容                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| 入站 → 出站  | 入站：平台统一调用请求 `{capability, input, options}`；出站：`POST {base_url}{invoke_path}`，请求体由 `adapter_config` 模板拼装 |
| 能力映射     | `capability` → `adapter_config.routes[].path`；`input` → 字段映射（`adapter_config.routes[].field_map`）                        |
| 错误翻译要点 | 上游 4xx/5xx → 平台码；上游 `200` + 私有业务码 → 平台码；上游非 JSON → `30005 AGENT_BAD_RESPONSE`                               |
| 流式 / 异步  | 流式：上游为 chunked JSON 时可用 NDJSON 逐行转 `delta`；异步：上游有"提交 + 查询"两段式接口时支持                               |
| 注意事项     | 上游字段名与能力 schema 不一致时**只做映射不做语义改写**；映射失败 → `30004 ADAPTER_ERROR`                                      |

### 5.2 ② OpenAI 兼容接口

| 项           | 内容                                                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 入站 → 出站  | 入站：平台统一调用请求；出站：`POST /chat/completions`（或 `/responses`），body 为 `model` / `messages` / `stream`                                                                               |
| 能力映射     | `input` → `messages[]`（`adapter_config.messages_map` 指定角色与内容字段）；`capability` → `model` 或固定值                                                                                      |
| 错误翻译要点 | 上游 `{"error":{"message","type","code"}}` → 平台码；`type=invalid_request_error` → `10001 INVALID_PARAM`；`type=authentication_error` → `20003 CREDENTIAL_INVALID`；限流 → `10006 RATE_LIMITED` |
| 流式 / 异步  | 流式：上游 `data: {...}` 的 SSE → 平台 `delta`，Adapter 剥离 `[DONE]` 并补 `end`；异步：不支持（上游无任务模型）                                                                                 |
| 注意事项     | 上游 `finish_reason` → 平台 `end` 事件的 `finish_reason`；`usage` → 平台 `usage`；`seq` 由 Adapter 重新编号，不透传上游序号                                                                      |

### 5.3 ③ gRPC-web 接口

| 项           | 内容                                                                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 入站 → 出站  | 入站：平台统一调用请求；出站：`POST {base_url}`，body 为 gRPC-web 帧（`application/grpc-web+proto`），字段以 Protobuf 编码                                                                                                     |
| 能力映射     | `capability` → gRPC 方法全名（`adapter_config.methods[].name`）；`input` → Protobuf 消息（字段号映射表）                                                                                                                       |
| 错误翻译要点 | 按 gRPC status 数值映射到平台码：未认证/无权限 → `20003 CREDENTIAL_INVALID`；参数非法 → `10001 INVALID_PARAM`；超时 → `30002 AGENT_TIMEOUT`；上游不可用 → `50002 DEPENDENCY_UNAVAILABLE`；其余未知状态 → `30004 ADAPTER_ERROR` |
| 流式 / 异步  | 流式：上游 server-streaming（逐帧）→ 平台 `delta`；异步：客户端流式不支持异步任务模型                                                                                                                                          |
| 注意事项     | 帧格式与 trailer 中的 `grpc-status` 必须解析；仅看 HTTP 状态会丢失真实错误码                                                                                                                                                   |

### 5.4 ④ 遗留表单接口（`application/x-www-form-urlencoded`）

| 项           | 内容                                                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| 入站 → 出站  | 入站：平台统一调用请求；出站：`POST {base_url}{invoke_path}`，`Content-Type: application/x-www-form-urlencoded`                   |
| 能力映射     | `input` 的每个键映射为一个表单字段；嵌套结构需先展平（`adapter_config.flatten`）                                                  |
| 错误翻译要点 | 上游返回 HTML/纯文本错误页 → 不可解析 → `30005 AGENT_BAD_RESPONSE`；表单内置错误码（常见于 `errorCode` / `errcode` 字段）→ 平台码 |
| 流式 / 异步  | 流式：不支持（表单响应一次性返回）；异步：若上游有工单号 + 查询接口，可映射为异步任务                                             |
| 注意事项     | 平台只接受 `application/json`（`10003 UNSUPPORTED_CONTENT_TYPE`），**但 Adapter 出站不受此限**；字段编码需按 GBK/UTF-8 显式指定   |

### 5.5 ⑤ 私有 SOAP 接口

| 项           | 内容                                                                                                                                                                                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 入站 → 出站  | 入站：平台统一调用请求；出站：`POST {base_url}{invoke_path}`，body 为构造的 SOAP Envelope（`text/xml`）                                                                                      |
| 能力映射     | `capability` → SOAP 操作名（`adapter_config.operations[].name`）；`input` → SOAP Body 元素（字段名映射表）                                                                                   |
| 错误翻译要点 | 优先解析 `SOAP Fault` 的 `faultcode` / `faultstring`：`Client`（认证类）→ `20003 CREDENTIAL_INVALID`；`Server` → `50002 DEPENDENCY_UNAVAILABLE`；HTTP 5xx + 无 Fault → `30004 ADAPTER_ERROR` |
| 流式 / 异步  | 流式：不支持；异步：若上游为"提交工单 + 轮询"模式，可映射为异步任务                                                                                                                          |
| 注意事项     | 必须**同时**解析 HTTP 状态与 SOAP Fault，二者可能不一致；WSDL 变更由 Profile 版本承载                                                                                                        |

### 5.6 ⑥ 内部已有服务（平台内部 / 内部 API）

| 项           | 内容                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| 入站 → 出站  | 入站：平台统一调用请求；出站：内部服务调用（`http`/`grpc`/`mq`），复用平台内部服务间令牌                                 |
| 能力映射     | `capability` → 内部路由；`input` → 内部 DTO（可与平台契约同名）                                                          |
| 错误翻译要点 | 内部服务返回的包络若已是 6 项结构，**只校验不重写**；否则按私有协议翻译；内部依赖不可用 → `50002 DEPENDENCY_UNAVAILABLE` |
| 流式 / 异步  | 流式：内部 MQ 消费模式可映射；异步：内部任务系统可映射，`task_id` 由平台侧生成                                           |
| 注意事项     | 平台内部服务调用**不走 Agent 契约**（C-59）；Adapter 仅用于把内部服务伪装成对外智能体能力                                |

---

## 6. 错误翻译规则

### 6.1 方向约束

| 方向                      | 允许 `HTTP 200 + 非 0 code`？       | 裁决 |
| ------------------------- | ----------------------------------- | ---- |
| 调用方 → 平台             | **不允许**。平台 API 失败必有非 2xx | C-12 |
| 平台 → 智能体（请求方向） | 不适用                              | —    |
| 智能体 → 平台（响应方向） | **允许**。由 Adapter 归一化         | C-53 |

> Adapter 的职责就是把「智能体侧的 `200 + 非 0 code`」或「上游私有错误」翻译成**平台侧的非 2xx + 平台码**。
> 平台码一律取自 [error-codes.yaml](./error-codes.yaml)，`code → HTTP` 是函数。

### 6.2 映射表

| 上游 / 智能体侧信号                    | 平台错误码                        | 平台 HTTP | 触发条件                                                                                                              |
| -------------------------------------- | --------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------- |
| 智能体 `200` + `code=20003`            | `20003 CREDENTIAL_INVALID`        | 401       | 出向凭证被拒（`details.direction=outbound`）；入向被拒时 `details.direction=inbound` 且 `upstream_status=401`（C-13） |
| 智能体 `200` + `code=20004`            | `20004 CREDENTIAL_EXPIRED`        | 410       | 凭证超过 `expires_at`                                                                                                 |
| 上游 `401` / `403`（鉴权类）           | `20003 CREDENTIAL_INVALID`        | 401       | Adapter 注入的凭证无效（不新增码位，C-13）                                                                            |
| 密钥服务不可用 / `secret_ref` 解析失败 | `50007 SECRET_UNAVAILABLE`        | 503       | Adapter 取凭证阶段失败                                                                                                |
| Manifest 缺 `adapter` / Profile 未注册 | `20015 CONTRACT_MODE_UNSUPPORTED` | 400       | R-06 或运行期查找失败                                                                                                 |
| 入参不合法 / 上游报参数错              | `10001 INVALID_PARAM`             | 400       | `details.field` 指出字段                                                                                              |
| 上游返回体不是合法 JSON                | `10002 INVALID_JSON`              | 400       | Adapter 反序列化失败                                                                                                  |
| 上游要求不支持的内容类型               | `10003 UNSUPPORTED_CONTENT_TYPE`  | 415       | 平台侧只接受 `application/json`（流式接口除外）                                                                       |
| 上游返回 `429`                         | `10006 RATE_LIMITED`              | 429       | 短窗口速率超限，透传 `Retry-After`                                                                                    |
| 部署派生状态为 offline                 | `30001 AGENT_OFFLINE`             | 503       | 心跳超时或探测持续失败                                                                                                |
| 超过 `timeout_ms` 未拿到完整响应       | `30002 AGENT_TIMEOUT`             | 504       | `details.timeout_ms` / `elapsed_ms`                                                                                   |
| 能力未声明或上游显式拒绝               | `30003 CAPABILITY_UNSUPPORTED`    | 400       | `details.capability`                                                                                                  |
| Adapter 协议转换 / 凭证注入 / 翻译失败 | `30004 ADAPTER_ERROR`             | 502       | `details.adapter_type` / `details.reason`                                                                             |
| 上游响应不符合统一包络结构             | `30005 AGENT_BAD_RESPONSE`        | 502       | `details.raw_excerpt` 截断上游原文                                                                                    |
| 请求 `stream=true` 但该能力不支持      | `30007 STREAM_UNSUPPORTED`        | 400       | Profile 或能力不支持流式                                                                                              |
| 请求 `async=true` 但该能力不支持       | `30008 ASYNC_UNSUPPORTED`         | 400       | Profile 或能力不支持异步                                                                                              |
| 归一化后的 `data` 不符 `output_schema` | `30013 OUTPUT_SCHEMA_VIOLATION`   | 502       | `details.capability` / `details.path` / `details.reason`                                                              |
| 上游服务不可用 / 连接被拒              | `50002 DEPENDENCY_UNAVAILABLE`    | 503       | `details.dependency`                                                                                                  |
| Adapter 未分类内部异常                 | `50001 INTERNAL_ERROR`            | 500       | 必须记录 `trace_id` 与堆栈                                                                                            |

### 6.3 翻译规则细则

1. **上游码优先**：上游返回的是**平台码**（即同一份 `error-codes.yaml`）时，Adapter **原样透传**，不重新归类。
2. **私有码走映射表**：`adapter_config.error_map` 可声明 `上游私有码 → 平台码`；未声明的私有码一律落到 `30004 ADAPTER_ERROR`。
3. **HTTP 优先于内容**：上游同时给出非 2xx HTTP 与结构化错误体时，**以结构化错误体为准**；若其 HTTP 与平台码不一致，以平台码为准。
4. **`data` 恒为 null**：失败时 Adapter 构造的包络 `data` 必须为 `null`，业务内容放 `details`。
5. **`message` 用英文短描述**：取码表的 `name_en`，不要透传上游的中文/长文本；上游原文放 `details.raw_excerpt`。
6. **不得吞码**：Adapter 不得为了“让调用成功”而把失败码改成 `0`。

---

## 7. 生命周期、超时与取消

### 7.1 生命周期

| 阶段   | 触发                | 行为                                                    | 失败处理                                                                        |
| ------ | ------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 初始化 | 平台启动            | 装载 Profile 注册表；校验标识唯一性与 `invoke` 实现存在 | 注册失败则该 Profile 不可用；引用它的注册返回 `20015 CONTRACT_MODE_UNSUPPORTED` |
| 健康   | 注册期 / 运行期探活 | `healthProbe(ctx)`；探测失败时 Adapter 抛出             | 注册期失败 → 拒绝注册；运行期失败 → 记健康证据，不直接中断调用                  |
| 就绪   | Profile 装载完成    | 能力维度与 Manifest 声明交叉校验（流式/异步）           | 不匹配 → 调用期返回 `30007` / `30008`                                           |
| 调用   | 每次调用            | `invoke` / `invokeStream`                               | 异常 → `30004 ADAPTER_ERROR`；超时 → `30002 AGENT_TIMEOUT`                      |
| 关闭   | 平台优雅停机        | 停止接受新调用；等待在途调用结束或超时；释放连接池      | 强杀前仍须尽力取消在途任务                                                      |

### 7.2 超时语义

实际生效超时取 **min**：

```
effective_timeout = min(manifest.runtime.timeout_ms, options.timeout_ms, 部署配置上限)
```

| 规则     | 说明                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------- |
| 取 min   | 三者缺省时以 `manifest.runtime.timeout_ms` 为准；`options.timeout_ms` 缺省即不参与比较               |
| 上下界   | 下界 100 ms；上界 600000 ms（10 分钟），与 Manifest 一致                                             |
| 计时起点 | Adapter 收到请求的时刻；含凭证获取、建连、首字节                                                     |
| 超时动作 | 中止上游请求（`AbortSignal`），构造 `30002 AGENT_TIMEOUT`；`details` 记 `timeout_ms` 与 `elapsed_ms` |
| 流式超时 | 按**首字节超时**与**空闲超时**分别计时，均取同一 min 值                                              |

> **与 ADR-0019 §七 的关系（只算一次）**：在 `adapted` 模式下，适配逻辑住在**独立进程**
> `apps/adapter-runtime`，平台与宿主之间走**内部 RPC**。平台侧**先**算一次生效超时
> （`effectiveCallTimeoutMs`），把它写进内部 RPC 的 `options.timeout_ms`；宿主**直接采用**
> 它，**不再**与 `runtime.timeout_ms` 取 min。
>
> 本节的 `effectiveAdapterTimeoutMs` **仍然按 min 取**——这**不构成第二次计算**：
> 平台算出的值已经 **≤** 另外两个候选（Manifest / 部署上限），再取一次 min 的结果
> **逐字相同**。口径见[适配运行时内部 RPC 契约 §7](./adapter-runtime.md)。

### 7.3 取消信号透传

| 项                | 约定                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 触发源            | ① 平台 `POST /v1/tasks/{task_id}/cancel` ② 流式调用中客户端断开 ③ 调用方超时                                           |
| 传递路径          | 平台 → `ctx.signal`（`AbortSignal`）→ Adapter → 上游请求（HTTP `AbortController` / gRPC `Context` 取消 / MQ 消费停止） |
| Adapter 义务      | 所有出站 I/O 必须绑定 `ctx.signal`；`AbortError` **不得**被包装成 `30004 ADAPTER_ERROR`，须保留取消语义                |
| 取消后返回        | 平台侧任务置 `tasks.status=canceled`；不再轮询；不再对上游发起新请求                                                   |
| `cancelTask` 幂等 | 重复调用对已取消/已结束任务必须**无副作用且不抛错**；上游无取消语义时静默成功                                          |

#### `native` 模式没有 Adapter，取消 = 中止在途请求

`contract_mode = native` 的智能体**不经过 Adapter**，因此上表的"传递路径"退化成两跳：

```text
平台 → AbortController.abort() → 在途 HTTP 请求
```

- 平台用**取消关联键**记住每条在途请求：流式调用用 `call_id`，异步任务用 `task_id`。
- 关联键在**第一次 `await` 之前**登记——这样"刚开流就断开"也能命中它。
- 契约**不要求** `native` 智能体实现取消端点：取消的定义就是"中止在途请求"，
  平台**不发明**智能体侧不存在的端点。
- 两种模式都是**尽力而为**：投递失败只告警不阻断（§7.4）。

### 7.4 失败只告警不阻断（C-42）

| 项       | 约定                                                                 |
| -------- | -------------------------------------------------------------------- |
| 场景     | 平台已置 `tasks.status=canceled` 后，经 Adapter 调 `cancelTask`      |
| 取消失败 | 记 `cancel_failed` 事件 + 触发告警；**不改变取消结果**，不返回失败码 |
| 幂等要求 | 取消接口对重复调用返回成功；上游任务不存在时视为已取消               |
| 上限保护 | 取消重试最多 3 次，指数退避；仍失败则只告警，不阻塞任务表写入        |

---

## 8. 实现检查清单

| #   | 检查项                                                                                | 依据                                                                                                     |
| --- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1   | Profile 标识匹配 `^[a-z][a-z0-9_-]{1,63}$`                                            | [术语表](../glossary.md) §9                                                                              |
| 2   | `contract_mode=adapted` 必须声明 `runtime.adapter`                                    | R-06                                                                                                     |
| 3   | 失败包络 `data` 恒为 `null`，`details` 仅失败出现                                     | C-18                                                                                                     |
| 4   | 平台侧失败必有非 2xx，`code → HTTP` 唯一确定                                          | C-12                                                                                                     |
| 5   | 只有智能体→平台方向允许 `200 + 非 0 code`                                             | C-53                                                                                                     |
| 6   | 凭证类错误只用 `20003` / `20004`，不新增码位                                          | C-13                                                                                                     |
| 7   | 流式事件序列 `start → (delta \| ping)* → end \| error`，`delta.seq` 从 1 单调递增     | [openapi.yaml](./openapi.yaml)                                                                           |
| 8   | 取消幂等、失败只告警不阻断                                                            | C-42                                                                                                     |
| 9   | 新接入唯一允许 `native`                                                               | ADR-0007                                                                                                 |
| 10  | 错误码数值与常量名必须逐字等于 `error-codes.yaml`                                     | [error-codes.yaml](./error-codes.yaml)                                                                   |
| 11  | `adapted` 模式的适配逻辑住在**独立进程** `apps/adapter-runtime`，平台与宿主走内部 RPC | [ADR-0019](../adr/0019-adapter-host-process-and-internal-rpc.md) · [内部 RPC 契约](./adapter-runtime.md) |
