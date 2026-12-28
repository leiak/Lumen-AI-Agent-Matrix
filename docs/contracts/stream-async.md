# 流式与异步契约

> SSE 事件序列、断连重连、任务状态机与结果外置的完整约定。

**真源状态**：本文档解释 `response-envelope.schema.json` 与 `openapi.yaml` 的真源；
流式事件序列与任务生命周期的行为约定以本文档为准。

## 相关

- [统一响应包络](./response-envelope.md) —— 包络字段集与失败形态
- [Manifest 契约](./agent-manifest.md) —— `streaming` / `async_task` 与能力级开关
- [错误码](./error-codes.md) —— 运行时错误码（3xxxx）
- [状态机](../domain/state-machines.md) —— 任务状态机

---

## 1. 适用范围

| 交互            | 端点                                                             | 触发条件                    | 返回形态                                              |
| --------------- | ---------------------------------------------------------------- | --------------------------- | ----------------------------------------------------- |
| 流式调用        | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream` | 端点本身（`stream` 可省略） | `text/event-stream`                                   |
| 异步调用        | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`        | `options.async=true`        | 包络 `data = {task_id, status, poll_url}`             |
| 任务查询 / 取消 | `GET /v1/tasks/{task_id}` / `POST /v1/tasks/{task_id}/cancel`    | 凭 `task_id`                | 包络 `data = Task`                                    |
| **项目事件流**  | `GET /v1/projects/{project_id}/events/stream`                    | 端点本身                    | `text/event-stream`（**裸 `RealtimeEvent`**，见 §13） |

能力是否允许流式 / 异步，由 Manifest 的**能力级开关**为准，`runtime` 级为上界（C-28、R-04 / R-05）：`runtime.streaming=false` ⇒ 所有 `capabilities[].supports_stream` 必须为 `false`；`runtime.async_task=false` ⇒ 所有 `capabilities[].supports_async` 必须为 `false`。

| 判定失败场景                                 | 错误码                       | HTTP | 发生在哪个端点          |
| -------------------------------------------- | ---------------------------- | ---- | ----------------------- |
| 请求 `stream=true`，能力或接入模式不支持流式 | `30007 STREAM_UNSUPPORTED`   | 400  | **仅** `/invoke/stream` |
| 请求 `async=true`，能力不支持异步任务        | `30008 ASYNC_UNSUPPORTED`    | 400  | 仅 `/invoke`            |
| 能力在该 agent 版本的 Manifest 中未声明      | `30014 CAPABILITY_NOT_FOUND` | 404  | 两个端点                |
| 能力名不合法                                 | `10001 INVALID_PARAM`        | 400  | 两个端点                |

### 1.1 `options.stream` 的归属（C-110）

两个端点复用同一个 `InvokeRequest`，但 `options.stream` **只属于流式端点**：

| 请求                                                  | 结果                                                        |
| ----------------------------------------------------- | ----------------------------------------------------------- |
| `POST .../invoke` + `options.stream=true`             | `10001 INVALID_PARAM`——**用错了端点**，改 URL 即可          |
| `POST .../invoke` + `options.stream=true, async=true` | `10001 INVALID_PARAM`——`stream` 与 `async` 互斥             |
| `POST .../invoke/stream`（省略 `options.stream`）     | 正常流式                                                    |
| `POST .../invoke/stream` + `options.stream=false`     | `10001 INVALID_PARAM`——该端点只承载流式                     |
| `POST .../invoke/stream` + `options.async=true`       | `10001 INVALID_PARAM`——异步请走 `/invoke` 并置 `async=true` |

**用错端点**（`10001`）与**能力不支持**（`30007`）是两种不同的错误：前者是调用方拼错了
URL，后者是这次调用确实做不到。两者的补救动作不同，不能合并成一个码。

---

## 2. SSE 事件状态机

事件类型集合恒为 `start / delta / ping / error / end`，与 `openapi.yaml` 的 `StreamEvent` 枚举逐字一致。事件序列固定为 `start → (delta | ping)* → end | error`。

```mermaid
stateDiagram-v2
    [*] --> start: 首个事件必须是 start
    start --> delta: delta(seq)
    start --> ping: ping
    start --> error: error
    start --> end: end（无内容直接结束）
    delta --> delta: delta(seq+1)
    delta --> ping: ping
    delta --> end: end
    delta --> error: error
    ping --> ping: ping
    ping --> delta: delta(seq)
    ping --> end: end
    ping --> error: error
    end --> [*]
    error --> [*]
```

不变量：

- **I-S1**：第一个事件必须是 `start`，否则记 `30015 STREAM_PROTOCOL_VIOLATION`。
- **I-S2**：必须以 `end` 或 `error` 收尾；连接在收尾事件前断开视为断流。
- **I-S3**：`start` 之后不得再次出现 `start`。
- **I-S4**：`ping` 不携带 `seq`，也不影响 `delta` 的 `seq` 计数。

---

## 3. 事件类型逐条说明

| 事件    | 必填字段                                 | 可选字段                 | 语义                           | 发送时机                                                      |
| ------- | ---------------------------------------- | ------------------------ | ------------------------------ | ------------------------------------------------------------- |
| `start` | `trace_id`、`span_id`                    | `capability`、`usage`    | 流已建立，宣告关联标识与能力名 | 建连成功后立即发送，且必须是第一个事件                        |
| `delta` | `trace_id`、`span_id`、`seq`、`content`  | `usage`                  | 一段增量输出内容               | 智能体产出增量时发送；`seq` 从 1 开始单调递增                 |
| `ping`  | `trace_id`、`span_id`                    | —                        | 心跳，保活与探测对端存活       | 空闲期内按心跳周期发送；不携带 `seq`                          |
| `error` | `trace_id`、`span_id`、`code`、`message` | —                        | 流内错误，终止本次流           | 智能体或平台中途失败时发送；`code` 取 `error-codes.yaml` 码值 |
| `end`   | `trace_id`、`span_id`                    | `finish_reason`、`usage` | 流正常结束                     | 智能体完成输出后发送；必须是最后一个事件                      |

### 3.1 标识字段（C-09）

**所有事件都必须携带 `trace_id` 与 `span_id`**，无例外——包括 `ping` 与 `error`。`trace_id` 格式为 `tr_<26 位 ULID>`（与包络一致），`span_id` 格式为 `sp_<26 位 ULID>`（本流对应的 span）。

- 请求可携带 W3C `traceparent` 头，平台以其为**唯一权威**。
- `X-Platform-Trace-Id` 只是**镜像头**，仅用于排障，**不得**作为链路关联依据。
- 流中任一事件缺失 `trace_id` 或 `span_id`，平台按 `30015 STREAM_PROTOCOL_VIOLATION` 处理。

### 3.2 完整 SSE 报文示例

```text
event: start
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234AB","capability":"review_contract"}
event: delta
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234AB","seq":1,"content":"审阅结果：条款 3 与条款 7 存在冲突。"}
event: ping
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234AB"}
event: delta
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234AB","seq":2,"content":"建议修订。"}
event: end
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234AB","finish_reason":"stop","usage":{"input_tokens":128,"output_tokens":64}}
```

错误流收尾示例：

```text
event: error
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234AB","code":30002,"message":"agent invocation timeout"}
```

---

## 4. `seq` 规则

| 规则           | 判定                                               | 违反后果                                           |
| -------------- | -------------------------------------------------- | -------------------------------------------------- |
| **单调递增**   | `seq[i] > seq[i-1]`，严格大于                      | `30015 STREAM_PROTOCOL_VIOLATION`                  |
| **可跳号**     | `seq[i] > seq[i-1] + 1` 允许（智能体可合并内部步） | 不算违规                                           |
| **重复或回退** | `seq[i] <= seq[i-1]`                               | `30015 STREAM_PROTOCOL_VIOLATION`                  |
| **缺失 `seq`** | `delta` 事件无 `seq` 字段                          | **视为断流**，记 `30015 STREAM_PROTOCOL_VIOLATION` |
| **起始值**     | 首条 `delta` 的 `seq` 从 1 开始（推荐）            | 平台按收到的首个 `seq` 建立期望基线                |

`ping` / `start` / `end` / `error` **不携带 `seq`**，也不参与 `seq` 计数。平台记录 `30015 STREAM_PROTOCOL_VIOLATION` 时 `details` 的用法：

| `details` 字段 | 含义                       | 出现条件         |
| -------------- | -------------------------- | ---------------- |
| `capability`   | 出错的能力名               | **必填**         |
| `reason`       | 违规原因描述               | **必填**         |
| `expected_seq` | 平台期望收到的下一个 `seq` | 序列类违规时出现 |
| `actual_seq`   | 实际收到的 `seq`           | 序列类违规时出现 |

`seq` 回退示例（`delta` 缺 `seq` 时同理，`reason` 改为 `delta event missing seq`、`actual_seq` 为 `null`）：

```json
{
  "code": 30015,
  "message": "stream protocol violation",
  "data": null,
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:00:00Z",
  "details": {
    "capability": "review_contract",
    "reason": "seq not monotonically increasing",
    "expected_seq": 4,
    "actual_seq": 3
  }
}
```

失败包的 `data` 恒为 `null`，字段集恒为 `code / message / data / trace_id / request_id / timestamp`，`details` 仅在失败时可出现（C-18）。

---

## 5. 断连与重连

### 5.1 客户端断开

| 步骤 | 平台行为                                                    |
| ---- | ----------------------------------------------------------- |
| 1    | 检测到 SSE 连接断开（TCP 关闭 / 代理超时 / 客户端主动关闭） |
| 2    | 发送**取消信号**，终止智能体侧仍在进行的生成                |
| 3    | 停止写入该流的后续事件，释放并发额度                        |
| 4    | 在 `call_records` 落一条 `call_kind=stream` 记录            |

**第 2 步按 `contract_mode` 分两种机制**（契约依据：[适配器契约 §7.3](./adapter-contract.md)）：

| `contract_mode` | 取消机制                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| `native`        | **中止在途请求**：平台用 `AbortController` 记住这条流（键 = 本次流的 `call_id`），断开时直接 `abort()` |
| `adapted`       | 经 Adapter 向智能体发送取消信号（`ctx.signal` → Adapter → 上游请求）                                   |

- `native` 模式下智能体**没有**取消端点的义务——契约里取消的定义就是"中止在途请求"。
  平台**不发明**一个智能体侧不存在的端点。
- 两种机制都是**尽力而为**：投递失败只告警不阻断（§6.2），平台侧的 `call_records` 照常落。

客户端断开**不产生**平台侧错误包络——HTTP 响应头早已发出，无法再改写状态码；断流信息只体现在调用记录与链路追踪中。

### 5.2 `Last-Event-ID` 续传的边界

> **本节的范围**：只讲**调用流**（`invokeAgentStream`）。
> **项目事件流**（`streamEvents`）是**另一条通道**，它的事件**持久化**在 `event_outbox` 里，
> 因此**支持** `Last-Event-ID` 断线续传——详见 [§13](#13-项目事件流streamevents)。
> 两条通道的差别见 [§13.1](#131-两条-sse-通道的区别)。

**平台不支持从任意 `seq` 断点续传。** SSE 的 `Last-Event-ID` 要求服务端保留并重放历史事件，而平台**不保留**流式增量事件的持久化副本。客户端携带 `Last-Event-ID` 重连时，平台**不会**据此补发历史 `delta`：要么重新发起一次完整调用，要么由**业务层自行重放**已消费的内容。需要"断点续传"语义的能力（如长文档分块处理），应走**异步任务 + 对象存储**路线，而非流式重连。

| 诉求                 | 正确做法                                                               |
| -------------------- | ---------------------------------------------------------------------- |
| 客户端网络抖动后续跑 | 由业务层保存已消费片段并重放，平台不提供续传                           |
| 服务端中断后续跑     | 改用 `options.async=true` 提交异步任务，轮询 `GET /v1/tasks/{task_id}` |
| 平台侧事件重放       | 不支持，请使用任务结果而非流增量                                       |

### 5.3 超时与心跳

| 参数           | 取值                                                                                | 作用                                     |
| -------------- | ----------------------------------------------------------------------------------- | ---------------------------------------- |
| 单次调用超时   | `min(manifest.runtime.timeout_ms, options.timeout_ms, 部署配置)`，上限 **600000ms** | 超过即断开流，记 `30002 AGENT_TIMEOUT`   |
| 心跳 `ping`    | 由智能体/平台按心跳周期发送                                                         | 保活穿透中间代理，探测对端存活           |
| 无 `ping` 窗口 | 超过心跳容忍窗口未收到任何事件                                                      | 平台判定断流，主动断开并取消智能体侧任务 |

`ping` 是**保活与存活探测**手段，**不是**超时计时器；超时判定由上述超时参数决定。`ping` 不携带 `seq`，不推进 `seq` 计数（见 §2 I-S4）。

---

## 6. 取消传导（C-42）

`POST /v1/tasks/{task_id}/cancel` 的完整语义：

| 步骤 | 动作                                | 失败处理                                              |
| ---- | ----------------------------------- | ----------------------------------------------------- |
| 1    | 校验任务归属与当前状态              | 终态任务 → `30011 TASK_CANCELED`（见 §6.1）           |
| 2    | 置 `tasks.status = canceled`        | —                                                     |
| 3    | 经 Adapter 向智能体发送取消（幂等） | 失败**只告警不阻断**，记 `tasks.cancel_failed = true` |
| 4    | 停止对智能体的轮询                  | —                                                     |
| 5    | 返回 HTTP 200 与最新 `Task`         | —                                                     |

### 6.1 幂等性与 `30011 TASK_CANCELED` 的触发条件

`cancelTask` 是**幂等**的：对**已经处于 `canceled`** 的任务重复取消，返回 HTTP 200 成功，任务内容不变；对**已经处于终态**（`succeeded` / `failed` / `timeout`）的任务执行取消，返回 `30011 TASK_CANCELED`（HTTP 409）。

| 任务当前状态                       | 取消结果                                     |
| ---------------------------------- | -------------------------------------------- |
| `pending`                          | 成功取消 → `canceled`                        |
| `running`                          | 成功取消 → `canceled`                        |
| `canceled`                         | **幂等成功**（HTTP 200），**不**返回 `30011` |
| `succeeded` / `failed` / `timeout` | **`30011 TASK_CANCELED`**（HTTP 409）        |

### 6.2 取消失败不阻断

| 项       | 约定                                                                                |
| -------- | ----------------------------------------------------------------------------------- |
| 触发     | Adapter 向智能体发送取消时连接失败、超时或智能体返回错误                            |
| 记录     | `tasks.cancel_failed = true`（DDL 中该列 `NOT NULL DEFAULT false`）                 |
| 平台响应 | **仍返回 HTTP 200 成功**，任务状态已是 `canceled`                                   |
| 监控     | 产生**告警**（可按 `cancel_failed` 建规则），但**不阻断**取消结果，也不改写任务终态 |

即：`canceled` 是平台侧的**权威终态**，智能体侧是否真的停下，属于**尽力而为**的收敛动作。

---

## 7. 异步任务 24 小时上限

### 7.1 两个"超时"必须区分

| 概念                 | 取值                                                                                                        | 作用范围                                | 触发后                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------- |
| **单次调用超时**     | `min(manifest.runtime.timeout_ms, options.timeout_ms, 部署配置)`，`timeout_ms` 上限 **600000ms**（10 分钟） | 一次 HTTP 调用（同步或流式）            | 断开该次调用，记 `30002 AGENT_TIMEOUT`                         |
| **任务生命周期上限** | **24 小时**（`86400000ms`）                                                                                 | 一个异步任务从 `pending` 到终态的全过程 | 置 `tasks.status = timeout`，停止轮询，记 `30009 TASK_TIMEOUT` |

两者**互不覆盖**：异步任务的单次调用超时（如 600000ms）只约束"平台向智能体发起的每一次请求"，任务的整体存活时间仍可长达 24 小时。

### 7.2 超时处理

自 `tasks.created_at` 起满 24 小时、任务仍处 `pending` / `running` 时（`pending` 的这条转移见 [C-105](../conflict-ledger.md)）：置 `tasks.status = timeout`（终态）并写 `finished_at` → 停止对智能体的轮询，经 Adapter 发送取消（尽力而为，规则同 §6.2）→ 记 `30009 TASK_TIMEOUT`，`details = {task_id, timeout_ms}`。

- `30009 TASK_TIMEOUT` 的 `details.timeout_ms` = **86400000**（24 小时），不是 `manifest.runtime.timeout_ms`。
- 超时是**终态**：`timeout` 之后调用 `cancelTask` 返回 `30011 TASK_CANCELED`。

---

## 8. 结果 > 256KB 外置对象存储（C-56）

| 项           | 约定                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------- |
| 阈值         | **256KB = 262144 字节**                                                                   |
| 判定对象     | 结果**序列化后的 UTF-8 字节数**（不是字符数，不是字段数）                                 |
| 判定时机     | 任务成功、写入 `tasks.result` 之前                                                        |
| 超阈值动作   | 整份结果写入对象存储，`tasks.result` 存**引用** `{"__ref":"s3://..."}`                    |
| 未超阈值动作 | 结果**内联**写入 `tasks.result`                                                           |
| 保留期       | 任务记录保留 `tasks_days: 7`（`platform_settings.retention.default`），外置对象同生命周期 |

**情形 A：内联结果（≤ 256KB）**

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "task_id": "tsk_01HZY3K9MNPQRSTVWXYZ01234AB",
    "status": "succeeded",
    "progress": 100,
    "result": {
      "summary": "共 42 条审阅意见",
      "items": [{ "clause": 3, "severity": "high", "comment": "与条款 7 冲突" }]
    },
    "created_at": "2026-12-12T09:00:00Z",
    "updated_at": "2026-12-12T09:00:12Z",
    "finished_at": "2026-12-12T09:00:12Z"
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T09:00:12Z"
}
```

**情形 B：外置结果（> 256KB）**

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "task_id": "tsk_01HZY3K9MNPQRSTVWXYZ01234AB",
    "status": "succeeded",
    "progress": 100,
    "result": {
      "__ref": "s3://agentvisor-results/prj_01HZY3K9MNPQRSTVWXYZ01234AB/tsk_01HZY3K9MNPQRSTVWXYZ01234AB/result.json"
    },
    "created_at": "2026-12-12T09:00:00Z",
    "updated_at": "2026-12-12T09:31:40Z",
    "finished_at": "2026-12-12T09:31:40Z"
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T09:31:40Z"
}
```

对象存储读写失败时记 `50009 STORAGE_ERROR`（HTTP 500），`details` 含 `operation`（必填）与 `bucket`；任务无法正常落结果，按失败路径处理（`tasks.status=failed` + `error_code=50009`）。该码 `retryable=true`，可按 `Idempotency-Key` 重试提交。

---

## 9. 任务状态机

与 [状态机 §8](../domain/state-machines.md) 完全一致。

```mermaid
stateDiagram-v2
    [*] --> pending: 受理（POST invoke, async=true）
    pending --> running: 开始执行
    pending --> canceled: cancelTask
    pending --> timeout: 超过 24h 上限
    pending --> failed: 受理后启动失败
    running --> succeeded: 执行成功
    running --> failed: 执行失败
    running --> canceled: cancelTask
    running --> timeout: 超过 24h 上限
    succeeded --> [*]
    failed --> [*]
    canceled --> [*]
    timeout --> [*]
```

### 9.1 状态表

| 值          | 含义                                      | 可转出到                                        | 终态   | 失败时 `tasks.error_code`                                                      |
| ----------- | ----------------------------------------- | ----------------------------------------------- | ------ | ------------------------------------------------------------------------------ |
| `pending`   | 已受理，尚未开始执行                      | `running` / `canceled` / `failed` / `timeout`   | 否     | —                                                                              |
| `running`   | 执行中                                    | `succeeded` / `failed` / `canceled` / `timeout` | 否     | —                                                                              |
| `succeeded` | 成功，结果在 `tasks.result`               | —                                               | **是** | `null`                                                                         |
| `failed`    | 失败，`error_code` / `error_message` 有值 | —                                               | **是** | 业务失败码（如 `30010 TASK_FAILED`）或平台侧错误码（如 `50009 STORAGE_ERROR`） |
| `canceled`  | 被取消（平台主动或上游取消）              | —                                               | **是** | `null`（取消投递失败记在 `cancel_failed`）                                     |
| `timeout`   | 超过任务上限（24 小时）                   | —                                               | **是** | `30009 TASK_TIMEOUT`（`details.timeout_ms = 86400000`）                        |

### 9.2 查询接口的失败语义（C-18 精神 / I-17）

**`GET /v1/tasks/{task_id}` 即使任务失败也返回 HTTP 200。**

| 情形                                      | HTTP    | `code`                 | 失败信息位置                                             |
| ----------------------------------------- | ------- | ---------------------- | -------------------------------------------------------- |
| 任务存在（无论成功 / 失败 / 取消 / 超时） | **200** | `0`                    | `data.status` + `data.error_code` + `data.error_message` |
| 任务不存在或不属于当前租户                | 404     | `30012 TASK_NOT_FOUND` | —                                                        |
| 调用方无项目权限                          | 403     | —                      | —                                                        |

因此**客户端必须读 `data.status`**，不能只看 HTTP 状态码或包络 `code` 判断任务成败。

### 9.3 取消接口的响应语义

| 情形                                          | HTTP | `code`                 |
| --------------------------------------------- | ---- | ---------------------- |
| 取消成功（含对 `canceled` 任务的幂等重放）    | 200  | `0`                    |
| 任务已处于 `succeeded` / `failed` / `timeout` | 409  | `30011 TASK_CANCELED`  |
| 任务不存在                                    | 404  | `30012 TASK_NOT_FOUND` |

---

## 10. 异步受理体

### 10.1 受理响应结构

`POST /v1/projects/{project_id}/agents/{agent_id}/invoke` 带 `options.async=true` 时，返回 HTTP 200，响应体为 `async_task_accepted`：

| 字段            | 类型    | 约束                           | 说明                                 |
| --------------- | ------- | ------------------------------ | ------------------------------------ |
| `code`          | integer | 恒为 `0`                       | 受理成功                             |
| `message`       | string  | —                              | 短描述                               |
| `data.task_id`  | string  | `^tsk_[0-9A-HJKMNP-TV-Z]{26}$` | 任务 ID，形如 `tsk_<26 位 ULID>`     |
| `data.status`   | string  | 枚举 `pending` / `running`     | 受理瞬间的任务状态                   |
| `data.poll_url` | string  | —                              | 轮询地址，形如 `/v1/tasks/{task_id}` |
| `trace_id`      | string  | `^tr_[0-9A-HJKMNP-TV-Z]{26}$`  | 与 SSE / 任务链路一致                |
| `request_id`    | string  | `^req_[0-9A-HJKMNP-TV-Z]{26}$` | 排障用                               |
| `timestamp`     | string  | ISO 8601 UTC                   | 服务端生成时间                       |

`data` 的字段集恒为 `{task_id, status, poll_url}` 三项，**不可**多出字段；受理响应的 `data.status` 只可能是 `pending` 或 `running`，**不可能**是终态。

### 10.2 受理与轮询的完整示例

受理请求：

```http
POST /v1/projects/prj_01HZY3K9MNPQRSTVWXYZ01234AB/agents/agt_01HZY3K9MNPQRSTVWXYZ01234AB/invoke HTTP/1.1
Authorization: Bearer <jwt>
Content-Type: application/json
Idempotency-Key: review-2026-12-12-0001
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01

{ "capability": "review_contract",
  "input": { "contract_id": "ct_8842", "mode": "full" },
  "options": { "async": true, "timeout_ms": 600000 } }
```

受理响应：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "task_id": "tsk_01HZY3K9MNPQRSTVWXYZ01234AB",
    "status": "pending",
    "poll_url": "/v1/tasks/tsk_01HZY3K9MNPQRSTVWXYZ01234AB"
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T09:00:00Z"
}
```

轮询请求：`GET /v1/tasks/tsk_01HZY3K9MNPQRSTVWXYZ01234AB`（`Authorization: Bearer <jwt>`）。

轮询响应（执行中，HTTP 200）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "task_id": "tsk_01HZY3K9MNPQRSTVWXYZ01234AB",
    "status": "running",
    "progress": 45,
    "created_at": "2026-12-12T09:00:00Z",
    "updated_at": "2026-12-12T09:04:31Z"
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T09:04:31Z"
}
```

轮询响应（任务失败，**仍为 HTTP 200**，失败信息在 `status` 与 `error_code` 中）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "task_id": "tsk_01HZY3K9MNPQRSTVWXYZ01234AB",
    "status": "failed",
    "progress": 100,
    "error_code": 30010,
    "error_message": "upstream agent returned business error",
    "created_at": "2026-12-12T09:00:00Z",
    "updated_at": "2026-12-12T09:00:12Z",
    "finished_at": "2026-12-12T09:00:12Z"
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T09:00:12Z"
}
```

### 10.3 轮询建议

| 项         | 建议                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| 轮询间隔   | 建议 3s 起、指数退避，上限 30s                                                                               |
| 终止条件   | `status ∈ {succeeded, failed, canceled, timeout}` 时停止轮询                                                 |
| 超时兜底   | 客户端自身也应设不超过 24h 的总等待上限                                                                      |
| 幂等       | 提交侧用 `Idempotency-Key`；同 key + 同 body 幂等成功，同 key + 不同 body → `10010 IDEMPOTENCY_KEY_CONFLICT` |
| 请求体过大 | 请求体超过 `max_payload_bytes` → `10007 PAYLOAD_TOO_LARGE`（HTTP 413）                                       |

---

## 11. 错误码索引（本契约涉及）

完整码表以 [错误码](./error-codes.md) 为唯一真源，下表仅列出本文档引用到的码。

| 码      | 常量名                      | HTTP | 触发场景                                                                                                 |
| ------- | --------------------------- | ---- | -------------------------------------------------------------------------------------------------------- |
| `30002` | `AGENT_TIMEOUT`             | 504  | 单次调用在 `timeout_ms` 内未拿到完整响应                                                                 |
| `30007` | `STREAM_UNSUPPORTED`        | 400  | 请求 `stream=true` 但能力/接入模式不支持流式                                                             |
| `30008` | `ASYNC_UNSUPPORTED`         | 400  | 请求 `async=true` 但能力不支持异步                                                                       |
| `30009` | `TASK_TIMEOUT`              | 504  | 异步任务超过 24h 上限                                                                                    |
| `30010` | `TASK_FAILED`               | 500  | 异步任务执行失败（轮询接口仍返回 HTTP 200）                                                              |
| `30011` | `TASK_CANCELED`             | 409  | 对已取消或已结束的任务执行取消                                                                           |
| `30012` | `TASK_NOT_FOUND`            | 404  | `task_id` 不存在或不属于当前租户                                                                         |
| `30014` | `CAPABILITY_NOT_FOUND`      | 404  | 该 agent 版本未声明此能力                                                                                |
| `30015` | `STREAM_PROTOCOL_VIOLATION` | 502  | SSE 序列违规（缺 `start` / 非 `start` 开头 / `seq` 非单调递增 / `delta` 缺 `seq` / 缺 `end` 或 `error`） |
| `10001` | `INVALID_PARAM`             | 400  | 请求参数不合法（如能力名格式错误）                                                                       |
| `10007` | `PAYLOAD_TOO_LARGE`         | 413  | 请求体超过 `max_payload_bytes`                                                                           |
| `10010` | `IDEMPOTENCY_KEY_CONFLICT`  | 409  | 相同幂等键用于不同请求体                                                                                 |
| `50009` | `STORAGE_ERROR`             | 500  | 大结果外置时对象存储读写失败                                                                             |

---

## 12. 实现落点

本契约描述的**异步受理与异步执行**分属**两个进程**，但**共享一份规则**。规则只有一份，所以它必须住在包里（ES-14）：受理侧（`apps/api`）与执行侧（`apps/worker-task`）都依赖 `packages/task-runtime`，谁都不许自己写一份状态机（C-132 / ES-95）。

### 12.1 规则 → 落点

| 关注点                       | 契约位置 | 落点                                                                   | 说明                                                                  |
| ---------------------------- | -------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 状态机 / 终态不可转出        | §9.1     | `packages/task-runtime/src/domain/task-lifecycle.ts`                   | 纯 TypeScript（ES-10），无框架无 IO，可单独断言边界值                 |
| 24 小时上限（任务级）        | §7       | `packages/task-runtime/src/domain/task-lifecycle.ts`                   | `pending` 也可转 `timeout`（C-105）；与调用级超时**分开**             |
| 结果 > 256KB 外置            | §8       | `packages/task-runtime/src/domain/result-externality.ts`               | 门槛与对象键规则；写对象存储由基础设施层做                            |
| 取消决策（可不可取消）       | §6.1     | `packages/task-runtime/src/domain/task-lifecycle.ts`                   | `decideCancel` 决定返回 `30011` 还是接受取消                          |
| 轮询 / 执行 / 持久化         | §9 §10   | `packages/task-runtime/src/application`                                | 端口 + 用例；受理与执行共用同一份编排规则                             |
| 任务的 SQL                   | §9.1     | `packages/task-runtime/src/infrastructure/postgres-task.repository.ts` | 唯一出现任务表 SQL 的地方（ES-12）                                    |
| 结果外置的对象存储           | §8       | `packages/task-runtime/src/infrastructure/s3-task-result.store.ts`     | 签名 PUT / GET                                                        |
| 出向调用（真正把任务跑起来） | §9 §10   | `packages/agent-runtime/src/application/agent-invocation.service.ts`   | 执行侧通过 `TaskInvocationGateway` **结构化满足**，不 import（ES-14） |
| 受理入口（HTTP）             | §10      | `apps/api/src/interface/runtime/task.controller.ts`                    | 只做协议转换与鉴权，规则不在这里                                      |
| 执行入口（进程）             | §9       | `apps/worker-task`                                                     | 独立 Deployment，**不监听 HTTP**；只装配并跑轮询器                    |

### 12.2 三个容易被改错的地方

| 项                           | 规则                                                                                                                                                                                                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **两份状态机等于没有状态机** | 受理侧判"能不能受理"，执行侧判"能不能执行"，两边对同一个 `status` 的解读**必须逐字一致**。因此状态机只允许有 `packages/task-runtime` 一份实现（ES-95）。                                                                                                  |
| **没有 HTTP 表面**           | `apps/worker-task` **不提供任何 HTTP 端点**——它是被调度器驱动的工作进程，不是服务。想要"执行结果"只能通过 `tasks` 表的状态去读（§9.2 的查询接口在 `apps/api`）。                                                                                          |
| **水位必须能减掉**           | 受理时加的水位与执行完成时减的水位**必须是同一个 Redis 键**：`tenant:{tenant_id}:project:{project_id}:inflight_tasks`（前缀 `RATE_LIMIT_REDIS_KEY_PREFIX`）。两侧键名逐字不同的话，受理时加的水位永远减不掉，在途额度会被**永久占死**（RQ-19 / CT-111）。 |

> **规则 SA-01**：本契约的实现落点遵守 [工程规范 §2.2](../engineering/engineering-standards.md) 的包依赖表——`packages/task-runtime` 只依赖 `protocol`、`db`、`tenancy`，**不依赖** `packages/agent-runtime`。两个垂直切片之间的协作走**结构化类型**（端口是形状，不是引用），不需要适配器类，也不需要包间 import。
>
> **规则 SA-02**：受理侧（`apps/api`）与执行侧（`apps/worker-task`）的**轮询周期是同一个旋钮** `PLATFORM_TASK_POLL_INTERVAL_SEC`（默认 1 秒）。`PLATFORM_TASK_POLLER_ENABLED` **只管 api 进程内要不要轮询**（本地形态），管不到 `worker-task`。

---

## 13. 项目事件流（`streamEvents`）

> **本节是 C-145 裁决 ① 的落点**：§5.2 说的"平台不支持 `Last-Event-ID`"**只针对调用流**。
> 项目事件流是**另一条通道**，它的事件落在 `event_outbox` 表里、是**持久化**的，
> 因此**支持**断线续传。

### 13.1 两条 SSE 通道的区别

| 维度            | 调用流 `invokeAgentStream`                                       | 项目事件流 `streamEvents`                          |
| --------------- | ---------------------------------------------------------------- | -------------------------------------------------- |
| 端点            | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream` | `GET /v1/projects/{project_id}/events/stream`      |
| 主体            | 用户 / 智能体 / 内部                                             | **用户**（需 `event:stream` 权限点）               |
| 事件来源        | 智能体侧的生成增量                                               | `event_outbox` 表（平台业务事件 + 智能体上报事件） |
| 事件是否持久化  | **否**                                                           | **是**（保留期 `events_days`，默认 30 天）         |
| `Last-Event-ID` | **不支持**（§5.2）                                               | **支持**（§13.3）                                  |
| 帧的 `event:`   | 有（`start` / `delta` / `ping` / `error` / `end`）               | **无**                                             |
| `data:` 载荷    | `SseMessage`                                                     | **裸 `RealtimeEvent`**（**不是**统一包络）         |
| 并发上限        | 按调用侧的限流口径                                               | 每项目 **50** 条并发连接（D3），超限 `40007`       |

**最容易误解的一条**：项目事件流的 `data:` 里是**裸事件对象**，
**没有** `code` / `data` / `message` / `request_id` / `timestamp` / `trace_id` 这六个包络字段。
消费方读的是 `data.event_id` / `data.event_type` / `data.aggregate.id` / `data.payload`，
**不是** `data.data.event_id`。

### 13.2 帧格式

```text
id: evt_01K2P91GHFKZVE0G9F31RQ3HABX
data: {"event_id":"evt_01K2P91GHFKZVE0G9F31RQ3HABX","event_type":"task.created","occurred_at":"2026-12-27T03:21:44.000Z","aggregate":{"type":"agent","id":"agt_01K2P91GHFKZVE0G9F31RQ3HABX"},"payload":{...}}

```

| 帧           | 形态                   | 说明                                                           |
| ------------ | ---------------------- | -------------------------------------------------------------- |
| 事件帧       | `id:` + `data:` + 空行 | **没有** `event:` 字段；`id` 就是 `event_id`（续传游标）       |
| keepalive 帧 | `: ping` + 空行        | **注释帧**，SSE 客户端会**忽略**它——它不产生事件，也不推进游标 |
| 错误帧       | `: error` + 空行       | 同上；错误以**关闭连接**的方式表达，而不是塞进一帧里           |

**为什么 keepalive 是注释帧而不是事件帧**：注释帧不进入客户端的事件队列，
于是它既不会被当成业务事件（触发一次无意义的刷新），
也不会污染 `Last-Event-ID` 的游标语义。

### 13.3 断线续传

请求头 `Last-Event-ID` 携带**上一条事件的 `event_id`**：

| 情形                                           | 行为                                                             |
| ---------------------------------------------- | ---------------------------------------------------------------- |
| 游标在**项目范围内**且未过保留期               | 从该位置**之后**续传（按 `(created_at, id)` 全序翻页）           |
| 游标**不存在** / 已过保留期 / **不属于本项目** | `400` + `10001 INVALID_PARAM`，`details.field = "Last-Event-ID"` |
| **不带**游标（新连接）                         | 从**数据库时钟**减 1 秒安全余量起                                |

**为什么非法游标要报错而不是静默从头开始**：静默从头开始会把保留期（默认 30 天）里的
历史一次性灌给客户端——客户端以为只漏了几条，实际收到的是几万条。
"报错"与"灌历史"两种失败里，前者至少有明确的信号。

**为什么水位线取数据库时钟**：事件行的 `created_at` 也是数据库写的。
用应用时钟去比，两边不一致会让水位线落在"未来"（**丢事件**）
或"过去"（**灌历史**）——后者就是上面那个问题。

### 13.4 项目范围怎么算

事件流读的是 `event_outbox`，**没有**另一张"项目事件表"。落在某项目范围内的事件有**两类**：

| 类别                 | 判定                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------- |
| 平台业务事件         | `project_id = :pid`                                                                                   |
| **智能体上报**的事件 | `project_id IS NULL` **且** `aggregate_type='agent'` **且** `aggregate_id` 是**部署在本项目**的智能体 |

第二类是必须的：智能体上报走的是 **B 类路径**（`/v1/agents/{agent_id}/events`），
**没有项目上下文**（B 类的 `ctx.project_id` 恒为空串，AI-24），
所以它落库时 `project_id` 是 `NULL`。
若不按"部署在本项目"回查，A 项目就能读到 B 项目智能体上报的事件——那是越权读。

### 13.5 类型过滤

查询参数 `event_types` 是**逗号分隔**的事件类型列表（取值 = `RealtimeEvent.event_type` 的 19 种闭集）：

- 缺省 / 空串 → 订阅**全部**类型；
- 重复的类型 → 去重；
- 闭集外的类型 → `400` + `10001 INVALID_PARAM`，`details.field = "event_types"`，
  `details.reason` 列出允许的取值。

**为什么不静默丢弃非法类型**：静默丢弃会让调用方以为"我订阅了 `alert.trigged`"，
实际收到的是**未过滤**的全量——"结果多了一倍"比"请求被拒"难查得多。

### 13.6 落点

| 关注点                | 落点                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 事件类型闭集（19 种） | `apps/api/src/domain/events/realtime-event.ts`                                                                       |
| 幂等键构造（`rep:`）  | `apps/api/src/application/events/event-dedupe.ts`                                                                    |
| 事件仓储端口          | `apps/api/src/application/events/event.repository.ts`                                                                |
| 发件箱读写（SQL）     | `apps/api/src/infrastructure/events/postgres-event.repository.ts`                                                    |
| SSE 控制器            | `apps/api/src/interface/events/project-event-stream.controller.ts`                                                   |
| 上报端点              | `apps/api/src/interface/events/agent-event.controller.ts`                                                            |
| 事件类型清单（真源）  | `docs/platform/audit-events.md` §8.3 与 `openapi.yaml` 的 `RealtimeEvent.event_type` 枚举（**逐字一致**，规则 A-33） |
