# 统一响应包络

> 平台所有 HTTP API 的统一响应结构：恒定 6 字段、失败时 `data` 恒为 `null`。

**真源状态**：本文档解释 `response-envelope.schema.json` 的真源；
**字段集、结构约束与失败形态**以该 schema 为准，
**错误码引用规则与 code↔HTTP 双轨**以本文档为准。

## 相关

- [错误码](./error-codes.md) —— `code → HTTP` 映射与 `details` 结构定义
- [Manifest 契约](./agent-manifest.md) —— 智能体侧需实现的契约
- [Adapter 接入契约](./adapter-contract.md) —— 智能体侧 `200 + 非 0 code` 的归一化
- [流式与异步](./stream-async.md) —— SSE 事件体与异步受理体
- [编排 DSL](./orchestration.md) —— 编排相关的包络用法
- [冲突台账](../conflict-ledger.md) —— C-12 双轨 / C-17 分页 / C-18 字段集恒定

---

## 1. 为什么要有统一包络

平台的 46 条接口、48 个 schema 必须能被一套客户端代码统一解析：
判断成功、提取错误码、关联链路、定位请求，全部只依赖**固定的顶层字段**。
因此包络的字段集被裁决为**恒定 6 项**（C-18）——不随接口、不随成败变化。

---

## 2. 恒定 6 字段集

| 字段         | 类型             | 必填 | 语义                                | 使用建议                                   |
| ------------ | ---------------- | ---- | ----------------------------------- | ------------------------------------------ |
| `code`       | integer ≥ 0      | 是   | 业务错误码。`0` = 成功，非 0 = 失败 | **唯一的判定依据**                         |
| `message`    | string ≤ 256     | 是   | 英文短描述                          | 仅用于日志与兜底展示，**不得用于逻辑判断** |
| `data`       | any / `null`     | 是   | 业务结果                            | 失败时**恒为 `null`**                      |
| `trace_id`   | `tr_<26位ULID>`  | 是   | 链路标识                            | 排障主键，跨服务传递                       |
| `request_id` | `req_<26位ULID>` | 是   | 单次请求标识                        | 回传给平台支持定位单次请求                 |
| `timestamp`  | ISO 8601 UTC     | 是   | 服务端生成时间                      | 客户端可据此校正本地时钟                   |

> **`details` 不是第 7 个恒定字段**：它**只在失败时可出现**（可选）。
> 成功响应**不应**携带 `details`；失败响应**应**携带 `details`（若该错误码定义了结构）。

```json
{
  "code": 0,
  "message": "success",
  "data": { "agent_id": "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8" },
  "trace_id": "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  "request_id": "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  "timestamp": "2026-12-12T07:30:00.123Z"
}
```

---

## 3. 失败形态

失败时**必须**满足三条硬约束：

| 约束 | 说明                                                              |
| ---- | ----------------------------------------------------------------- |
| 1    | `code` 非 0，且取值来自 `error-codes.yaml`                        |
| 2    | `data` **恒为 `null`**（不是 `{}`、不是 `[]`、不是省略）          |
| 3    | 6 个字段**一个不少**（`additionalProperties: false`，无多余字段） |

```json
{
  "code": 30001,
  "message": "agent offline",
  "data": null,
  "trace_id": "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  "request_id": "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  "timestamp": "2026-12-12T07:30:00.123Z",
  "details": {
    "agent_id": "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    "instance_id": "inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    "last_heartbeat_at": "2026-12-12T07:24:00.000Z"
  }
}
```

> **为什么 `data` 必须为 `null` 而不是 `{}`**：`data` 的类型在不同接口间本就不同，
> 用空对象占位会让客户端"判空"逻辑出现两种写法。恒为 `null` 让
> `if (res.code !== 0) { /* res.data 一定是 null */ }` 成为唯一正确范式。

---

## 4. `details`：结构化错误上下文

`details` 是**可选对象**，其内部结构**由错误码定义**，不由包络定义。
结构真源在 `error-codes.yaml` 的每个码条目的 `details` 字段。

| 码表字段      | 含义                                                         |
| ------------- | ------------------------------------------------------------ |
| `fields`      | 该错误码允许出现的**字段名全集**                             |
| `required`    | 其中**必须出现**的字段子集                                   |
| `errors_item` | 当字段是数组时的元素结构（如 `20001` 的 `details.errors[]`） |
| `target_enum` | 字段的取值枚举（如 `20007` 的 `target`）                     |
| `reason_enum` | 字段的取值枚举（如 `40008` 的 `reason`）                     |

典型形态：

| 错误码                            | `details` 结构                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------- |
| `20001 MANIFEST_INVALID`          | `{ "errors": [ { "path": "<JSON Pointer>", "keyword": "...", "message": "...", "code": 20001 } ] }` |
| `20002 AGENT_VERSION_EXISTS`      | `{ "agent_id": "...", "version": "1.0.0", "manifest_hash": "..." }`                                 |
| `10006 RATE_LIMITED`              | `{ "scope": "...", "limit": 100, "remaining": 0, "reset_at": "..." }`                               |
| `30001 AGENT_OFFLINE`             | `{ "agent_id": "...", "instance_id": "...", "last_heartbeat_at": "..." }`                           |
| `30015 STREAM_PROTOCOL_VIOLATION` | `{ "capability": "...", "reason": "...", "expected_seq": 3, "actual_seq": 7 }`                      |

**规则**：

- `details` 中的字段名**只能**取自该码的 `fields`；出现未登记字段视为**服务端契约缺陷**。
- `required` 中的字段**不得缺失**。
- `details` **不承载**人类可读的多语言文案（那是 `message` + 前端 i18n 映射的职责）。
- `details` **不得**包含密钥、令牌、完整请求体等敏感内容。

---

## 5. 分页体

平台**统一使用 offset 分页**（C-17）：`page` 从 1 起，`page_size` 默认 20、上限 200。
**不使用游标分页**；旧码 `10008 RETIRED_INVALID_CURSOR` 已作废留空、不复用。

| 字段        | 类型    | 约束             | 语义           |
| ----------- | ------- | ---------------- | -------------- |
| `items`     | array   | —                | 当前页数据     |
| `page`      | integer | ≥ 1，默认 1      | 页码           |
| `page_size` | integer | 1 ~ 200，默认 20 | 每页条数       |
| `total`     | integer | ≥ 0              | 总条数         |
| `has_next`  | boolean | —                | 是否还有下一页 |

分页响应的 `data` 就是 `page_meta` 对象本身：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "items": [{ "id": "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8", "name": "contract-reviewer" }],
    "page": 1,
    "page_size": 20,
    "total": 37,
    "has_next": true
  },
  "trace_id": "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  "request_id": "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  "timestamp": "2026-12-12T07:30:00.123Z"
}
```

> 请求侧参数：`page`（query，整数，最小 1）、`page_size`（query，整数，1~200）。
> `total` 是**全量计数**，不是本页条数。

---

## 6. 异步受理体

调用时传 `options.async=true`，平台**立即受理**并返回任务句柄，**不等待业务结果**。

| 字段       | 类型   | 约束                           | 语义                                  |
| ---------- | ------ | ------------------------------ | ------------------------------------- |
| `task_id`  | string | `^tsk_[0-9A-HJKMNP-TV-Z]{26}$` | 任务 ID                               |
| `status`   | string | `pending` \| `running`         | 受理瞬间的状态                        |
| `poll_url` | string | —                              | 轮询地址（`GET /v1/tasks/{task_id}`） |

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "task_id": "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    "status": "pending",
    "poll_url": "/v1/tasks/tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8"
  },
  "trace_id": "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  "request_id": "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  "timestamp": "2026-12-12T07:30:00.123Z"
}
```

> **轮询接口的失败语义**：`GET /v1/tasks/{task_id}` 即使任务**失败**也返回 **HTTP 200**，
> 失败信息体现在 `data.status` 与 `data.error_code` 中。
> 这是"传输层成功 ≠ 业务成功"的典型场景，客户端必须**同时**检查
> 包络 `code` 与 `data.status`。

---

## 7. 流式体（SSE）

流式接口 `POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream`
返回 `Content-Type: text/event-stream`，**不使用**包络包装——每个事件是一个独立的
SSE 消息体。事件类型固定 5 种：

| 事件    | 语义                             | 必带字段                                            |
| ------- | -------------------------------- | --------------------------------------------------- |
| `start` | 流的开始，**必须是第一个事件**   | `trace_id`、`span_id`                               |
| `delta` | 增量内容                         | `trace_id`、`span_id`、`seq`（单调递增）、`content` |
| `ping`  | 保活，避免中间设备掐断空闲连接   | `trace_id`、`span_id`                               |
| `error` | 流内错误，随后流终止             | `trace_id`、`span_id`、`code`、`message`            |
| `end`   | 正常结束，**必须是最后一个事件** | `trace_id`、`span_id`、`finish_reason`              |

```
event: start
data: {"trace_id":"tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8","span_id":"sp_01HZY7K9Q2M4N6P8R0T2V4X6Y8"}

event: delta
data: {"trace_id":"tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8","span_id":"sp_01HZY7K9Q2M4N6P8R0T2V4X6Y8","seq":1,"content":"合同"}

event: end
data: {"trace_id":"tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8","span_id":"sp_01HZY7K9Q2M4N6P8R0T2V4X6Y8","finish_reason":"stop"}
```

关键约束：

- **所有事件都带 `trace_id` 与 `span_id`**（C-09）：`traceparent` 是链路传播的**唯一权威**，
  `X-Platform-Trace-Id` 仅为镜像头。
- `delta` **必须**带 `seq` 且**单调递增**；缺失 `seq` 即视为**断流**，
  平台记 `30015 STREAM_PROTOCOL_VIOLATION`。
- 事件序列必须是 `start → (delta | ping)* → end | error`，缺 `start` 或缺 `end`/`error` 均为违规。

详见 [流式与异步](./stream-async.md)。

---

## 8. `code` 与 HTTP 的双轨（C-12）

平台把"HTTP 状态"与"业务错误码"分成**两条轨道**，并在两个方向上采用**不同策略**。

### 8.1 平台侧（调用方 → 平台）

| 规则                     | 说明                                                                  |
| ------------------------ | --------------------------------------------------------------------- |
| 失败**必有非 2xx**       | 平台 API 的失败响应，HTTP 状态**不可能**是 2xx                        |
| `code → HTTP` 是**函数** | 每个错误码**唯一确定**一个 HTTP 状态；同一个 HTTP 状态可承载多个码    |
| 客户端**双判**           | 正确做法是**同时**检查 HTTP 状态与 `code`；只判其一会在语义细化后失效 |

```text
HTTP 409  + code 20002   → 版本已存在
HTTP 409  + code 20005   → 名称冲突
HTTP 409  + code 20009   → 环境不允许
HTTP 409  + code 10010   → 幂等键冲突
```

同一个 HTTP 状态承载多个码，因此**只看 HTTP 状态无法区分失败原因**。

### 8.2 智能体侧（平台 → 智能体）

| 规则                            | 说明                                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **允许** `HTTP 200 + 非 0 code` | 智能体可以在 200 响应里用 `code` 表达业务失败                                                            |
| **仅适用于智能体 → 平台方向**   | 这条豁免**只存在于智能体侧**，平台侧 API 不适用（C-53）                                                  |
| Adapter **归一化**              | `contract_mode=adapted` 时，Adapter 负责把智能体侧的 `200 + 非 0 code` 翻译成平台侧的**非 2xx + 平台码** |

```text
智能体侧： HTTP 200 + code 30003        （能力不支持）
              ↓ Adapter 翻译
平台侧：   HTTP 400 + code 30003        （code → HTTP 是函数，不新增码）
```

| 方向                     | 失败时 HTTP            | 失败时 `code`  | 谁负责翻译         |
| ------------------------ | ---------------------- | -------------- | ------------------ |
| 调用方 → 平台 API        | **非 2xx**             | 平台码表中的码 | 平台               |
| 平台 → 智能体（native）  | 由智能体决定，允许 200 | 智能体自报     | 平台侧读取时归一化 |
| 平台 → 智能体（adapted） | 允许 200               | 智能体私有码   | **Adapter**        |

> **结论**：智能体可以"偷懒"返回 200 + 非 0 code，但**平台对外暴露的接口永远遵守
> 非 2xx 规则**。客户端只需要面对一种形态。

---

## 9. 错误码的引用规则

| 场景             | 规则                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **文档中**       | 错误码一律写成 `20002 AGENT_VERSION_EXISTS` 形式：**数字 + 常量名**；数字与 `error-codes.yaml` 的 `code` 字段完全一致           |
| **文档中禁止**   | 只写数字而不写常量名；或只写常量名而不写数字；或使用码表中不存在的常量名                                                        |
| **禁止复制码表** | 任何文档都**不得**重新列举整张码表，只能**引用** `error-codes.yaml`；需要总览时给出"码 → 含义 → 是否可重试"的摘要并注明真源链接 |
| **客户端实现**   | 从生成的常量表引用（`packages/protocol/src/generated/error-codes.ts` 等），**不得手写数字**                                     |
| **新增错误码**   | 流程与校验清单见 [错误码](./error-codes.md)                                                                                     |

---

## 10. 客户端解析范式

```typescript
/**
 * 统一包络的客户端解析范式。
 * 关键点：同时检查 HTTP 状态与业务 code，任一非成功即为失败。
 */
interface Envelope<T> {
  code: number;
  message: string;
  data: T | null;
  trace_id: string;
  request_id: string;
  timestamp: string;
  details?: Record<string, unknown>;
}

function unwrap<T>(httpStatus: number, body: Envelope<T>): T {
  // 平台侧失败必有非 2xx；双判可防御性地覆盖任何一侧的异常。
  if (httpStatus < 200 || httpStatus >= 300 || body.code !== 0) {
    const err = new Error(`agentvisor error ${body.code}: ${body.message}`);
    (err as Error & { code: number; details?: unknown; traceId: string }).code = body.code;
    (err as Error & { code: number; details?: unknown; traceId: string }).details = body.details;
    (err as Error & { code: number; details?: unknown; traceId: string }).traceId = body.trace_id;
    throw err;
  }
  // 成功时 data 必非 null（失败形态已保证 data 恒为 null）。
  return body.data as T;
}
```

---

## 11. 各体型的对照表

| 体型       | 出现位置                    | `data` 类型                               | 失败形态                            |
| ---------- | --------------------------- | ----------------------------------------- | ----------------------------------- |
| 普通包络   | 绝大多数接口                | 接口自定义对象                            | `data: null` + `details`            |
| 分页包络   | 列表类接口                  | `page_meta`（含 `items`）                 | `data: null` + `details`            |
| 异步受理体 | `options.async=true` 的调用 | `{task_id, status, poll_url}`             | `data: null` + `details`            |
| 任务查询体 | `GET /v1/tasks/{task_id}`   | `Task`（含 `status`/`progress`/`result`） | `data: null` + `details`            |
| 流式事件体 | `.../invoke/stream`         | 不适用（不走包络）                        | `error` 事件携带 `code` + `message` |
| 注册响应   | `.../agents/register`       | `RegisterResponse`                        | `data: null` + `details`            |
