# 错误码契约

> 平台错误码的分区、命名、HTTP 映射、可重试语义，以及新增错误码的流程。

**真源状态**：**错误码表本身（code / http / const / retryable / fatal / details）的唯一真源是
[`error-codes.yaml`](./error-codes.yaml)**；本文档解释其**语义与使用规则**，
并给出常见错误的**处置建议**。本文档不重复定义码值。

## 相关

- [统一响应包络](./response-envelope.md) —— 包络字段集、`details` 结构与 code↔HTTP 双轨
- [Manifest 契约](./agent-manifest.md) —— 注册相关错误码的触发点
- [流式与异步](./stream-async.md) —— 运行时（3xxxx）错误码
- [Adapter 接入契约](./adapter-contract.md) —— 智能体侧码到平台侧码的翻译
- [术语表](../glossary.md) —— 错误码分区与 `code → HTTP` 是函数的约定
- [冲突台账](../conflict-ledger.md) —— C-01 / C-11 / C-12 / C-13 裁决

---

## 1. 分区与命名规则

### 1.1 码段分区

| 分区         | 范围    | 语义                          | 典型归属                                  |
| ------------ | ------- | ----------------------------- | ----------------------------------------- |
| success      | `0`     | 成功                          | `0 OK`                                    |
| common       | `1xxxx` | 通用 / 参数 / 限流            | 参数校验、限流、幂等                      |
| registration | `2xxxx` | 注册与生命周期                | Manifest 校验、版本、部署、凭证           |
| runtime      | `3xxxx` | 调用与运行时                  | 超时、离线、过载、流式、任务              |
| security     | `4xxxx` | 认证 / 授权 / 配额 / 租户边界 | 鉴权、RBAC、配额、Agent Key               |
| platform     | `5xxxx` | 平台内部 / 依赖故障           | 内部错误、DB、MQ、KMS、Temporal、对象存储 |

**分区只表达归属，不表达严重程度**。严重程度由 `fatal` 与 `retryable` 两个布尔位表达。

### 1.2 命名规则

| 项       | 规则                                                                        | 示例                   |
| -------- | --------------------------------------------------------------------------- | ---------------------- |
| 数字     | 5 位十进制，**不跨分区复用**，**作废码位留空不复用**                        | `20002`                |
| 常量名   | 全大写 + 下划线，**一经发布不可重命名**（ADR-0002）                         | `AGENT_VERSION_EXISTS` |
| 一码一义 | 同一个 `const` **不得**挂在两个 `code` 上；同一个 `code` **不得**有两种语义 | —                      |
| 文档写法 | 一律 `20002 AGENT_VERSION_EXISTS`（数字 + 常量名）                          | —                      |

**作废与预留**：

- `10008 RETIRED_INVALID_CURSOR`：游标分页作废后**保留码位、不复用**（C-17）。
- `10009 RESERVED`：**预留码位、不可使用**，避免与历史码段混淆。

> **禁止复用**：一个码一旦发布，它的语义就**冻结**了。
> 语义变化必须**新增**码，不能"改含义"。

---

## 2. `code → HTTP` 是函数

**含义**：每个错误码**唯一确定**一个 HTTP 状态码。

| 性质         | 说明                                                            |
| ------------ | --------------------------------------------------------------- |
| 单向确定     | `code → http` 是函数：一个码**只对应一个** HTTP 状态            |
| 非单射       | 反向**不是**函数：同一个 HTTP 状态可承载多个码                  |
| 平台侧强制   | 平台 API 的失败响应**必有非 2xx**（C-12）                       |
| 智能体侧豁免 | 智能体可以返回 `200 + 非 0 code`，由 **Adapter 归一化**（C-53） |

为什么坚持"是函数"：

1. **网关可静态路由**：CDN / API Gateway / 熔断中间件可以只按 HTTP 状态做限流与熔断，
   不必理解业务码。
2. **码表可静态校验**：`verify-contracts.py` 的 V2 检查"每个码唯一确定一个 HTTP 状态"，
   防止同一语义在不同接口返回不同状态。
3. **智能体侧的自由度被收敛**：Adapter 翻译时只需查一张"智能体码 → 平台码"的表，
   平台码的 HTTP 状态由码表直接给出。

同一 HTTP 状态承载多个码的示例：

| HTTP | 平台码                                                                                                                                                                                                                                                                                  |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `10001 INVALID_PARAM`、`20001 MANIFEST_INVALID`、`20007 SCHEMA_INVALID`、`20015 CONTRACT_MODE_UNSUPPORTED`、`20016 MANIFEST_VERSION_UNSUPPORTED`、`20017 DEPENDENCY_INVALID`、`30003 CAPABILITY_UNSUPPORTED`、`30007 STREAM_UNSUPPORTED`、`30008 ASYNC_UNSUPPORTED`                     |
| 409  | `10005 CONFLICT`、`10008 RETIRED_INVALID_CURSOR`、`10010 IDEMPOTENCY_KEY_CONFLICT`、`20002 AGENT_VERSION_EXISTS`、`20005 AGENT_NAME_CONFLICT`、`20009 ENV_NOT_ALLOWED`、`20010 VERSION_RETIRED`、`20012 DEPLOYMENT_STATE_INVALID`、`20018 VERSION_STATE_INVALID`、`30011 TASK_CANCELED` |
| 503  | `20008 HEALTH_CHECK_FAILED`、`30001 AGENT_OFFLINE`、`30006 AGENT_OVERLOADED`、`50002 DEPENDENCY_UNAVAILABLE`、`50005 MQ_UNAVAILABLE`、`50007 SECRET_UNAVAILABLE`、`50008 TEMPORAL_UNAVAILABLE`                                                                                          |

> 因此客户端**不能只判 HTTP 状态**。正确范式见
> [统一响应包络 §10](./response-envelope.md)。

---

## 3. `retryable`：是否可安全重试

| 字段        | 含义                                                                |
| ----------- | ------------------------------------------------------------------- |
| `retryable` | `true` 表示**在相同输入下重试有可能成功**，且重试本身是安全的       |
| `fatal`     | `true` 表示该错误会**终止流程**（编排节点遇到它默认失败并触发补偿） |

### 3.1 `retryable = true` 的三个前提

**同时**满足才允许自动重试：

| #   | 前提             | 说明                                       |
| --- | ---------------- | ------------------------------------------ |
| 1   | 操作**幂等**     | 或请求携带 `Idempotency-Key`（≤ 128 字符） |
| 2   | 重试有**上限**   | 指数退避 + 最大次数 + 熔断阈值             |
| 3   | 失败是**瞬时**的 | 不是参数错误、不是权限错误、不是业务拒绝   |

**典型可重试**：`30001 AGENT_OFFLINE`、`30002 AGENT_TIMEOUT`、`30006 AGENT_OVERLOADED`、
`20008 HEALTH_CHECK_FAILED`、`50002 DEPENDENCY_UNAVAILABLE`、`50003 DEPENDENCY_TIMEOUT`、
`10006 RATE_LIMITED`（按 `Retry-After`）。

**典型不可重试**：`10001 INVALID_PARAM`、`30003 CAPABILITY_UNSUPPORTED`、
`40001 PROJECT_FORBIDDEN`、`40004 ROLE_FORBIDDEN`、`20002 AGENT_VERSION_EXISTS`。
重试它们只是浪费配额并放大故障。

### 3.2 `retryable` 与 `fatal` 的组合

| `retryable` | `fatal` | 含义                     | 编排中的行为                     |
| ----------- | ------- | ------------------------ | -------------------------------- |
| `true`      | `false` | 瞬时故障                 | 节点按 `retry.max_attempts` 重试 |
| `true`      | `true`  | 瞬时故障但已耗尽预算     | 节点最终失败，触发补偿           |
| `false`     | `false` | 确定性拒绝               | 立即失败，不重试                 |
| `false`     | `true`  | 确定性拒绝且**语义终局** | 立即失败并触发补偿，不再尝试     |

> `40006 TOKEN_EXPIRED` 是 `retryable=true` 的特例：客户端应**先刷新令牌再重试**，
> 而不是原样重发。

---

## 4. `details` 结构

`details` 只在**失败**时出现，其结构**逐码定义**在 `error-codes.yaml`。字段说明：

| 码表字段      | 含义                                                                                   |
| ------------- | -------------------------------------------------------------------------------------- |
| `fields`      | 该码允许出现的字段名全集                                                               |
| `required`    | 必须出现的字段子集                                                                     |
| `errors_item` | 数组字段的元素结构（仅 `20001` 使用）                                                  |
| `target_enum` | 字段取值枚举（`20007` 的 `target`：`input_schema` / `output_schema`）                  |
| `reason_enum` | 字段取值枚举（`40008` 的 `reason`：`not_found` / `revoked` / `expired` / `malformed`） |

**通用约定**：

- `details` 的键**只能**取自该码的 `fields`；出现未登记键 = **服务端契约缺陷**。
- `required` 中的键**不得缺失**。
- `details` **不得**包含密钥、令牌、完整请求体等敏感内容。
- `details` 是**机器可读**的：客户端应按字段名判断，不要解析 `message` 文本。

`20001 MANIFEST_INVALID` 的 `details.errors[]` 是最常被消费的结构：

```json
{
  "errors": [
    {
      "path": "/capabilities/0/supports_stream",
      "keyword": "const",
      "message": "runtime.streaming=false 时能力不支持流式",
      "code": 20001
    }
  ]
}
```

`path` 是 **JSON Pointer**，可精确指向出错位置。

---

## 5. 常见错误码的处置建议

> 下表是**处置建议**，不是码表定义。码值的权威定义见
> [`error-codes.yaml`](./error-codes.yaml)。未列出的码请直接查该文件。

### 5.1 通用（1xxxx）

| 错误码                           | 含义                         | 可重试 | 调用方该怎么办                                                                                   |
| -------------------------------- | ---------------------------- | ------ | ------------------------------------------------------------------------------------------------ |
| `10001 INVALID_PARAM`            | 参数校验失败                 | 否     | 读 `details.field` / `details.reason` 修正请求，不要重试；取值受枚举约束时读 `details.supported` |
| `10002 INVALID_JSON`             | 请求体不是合法 JSON          | 否     | 修正序列化逻辑                                                                                   |
| `10003 UNSUPPORTED_CONTENT_TYPE` | Content-Type 不支持          | 否     | 改用 `application/json`（流式接口除外）                                                          |
| `10004 NOT_FOUND`                | 资源不存在                   | 否     | 核对路径参数；语义更明确的资源用专属码                                                           |
| `10005 CONFLICT`                 | 通用资源冲突                 | 否     | 读当前状态后决定是否重试业务动作                                                                 |
| `10006 RATE_LIMITED`             | 短窗口速率超限               | 是     | 按响应头 `Retry-After` / `X-RateLimit-Reset` 退避后重试                                          |
| `10007 PAYLOAD_TOO_LARGE`        | 请求体过大                   | 否     | 拆分请求或压缩载荷；核对 `max_payload_bytes`                                                     |
| `10010 IDEMPOTENCY_KEY_CONFLICT` | 同幂等键配了不同请求体       | 否     | 换新的 `Idempotency-Key`，或先取回首次结果                                                       |
| `10008 RETIRED_INVALID_CURSOR`   | （已作废）客户端在用游标分页 | 否     | 迁移到 offset 分页（`page` / `page_size`）                                                       |

### 5.2 注册与生命周期（2xxxx）

| 错误码                               | 含义                            | 可重试 | 调用方该怎么办                                              |
| ------------------------------------ | ------------------------------- | ------ | ----------------------------------------------------------- |
| `20001 MANIFEST_INVALID`             | Manifest 校验失败               | 否     | 逐条修 `details.errors[]`；先调 `.../agents/validate` 自检  |
| `20002 AGENT_VERSION_EXISTS`         | 同版本但内容不同                | 否     | 升版本号；内容完全一致时注册返回 200 幂等成功               |
| `20003 CREDENTIAL_INVALID`           | 凭证被拒绝                      | 否     | 出向：轮换出向凭证；入向：核对平台签名与 Agent Key          |
| `20004 CREDENTIAL_EXPIRED`           | 凭证已过期                      | 否     | 走 `.../credentials/{cred_id}/rotate` 轮换                  |
| `20005 AGENT_NAME_CONFLICT`          | 租户内名称冲突                  | 否     | 换名；注意唯一性作用域是**租户**不是项目                    |
| `20006 CAPABILITY_DUPLICATE`         | 能力名重复                      | 否     | 改能力名（R-03）                                            |
| `20007 SCHEMA_INVALID`               | 输入/输出 Schema 非法           | 否     | 确保 `input_schema` / `output_schema` 的 `type` 为 `object` |
| `20008 HEALTH_CHECK_FAILED`          | 注册时健康探测失败              | 是     | 修 `health_path` 与网络可达性后重新注册；HTTP 503           |
| `20009 ENV_NOT_ALLOWED`              | 环境不允许                      | 否     | 用已存在且被允许的环境名                                    |
| `20010 VERSION_RETIRED`              | 版本已下线（retired），禁止调用 | 否     | 迁移到新版本；HTTP 409                                      |
| `20011 DEPLOYMENT_NOT_FOUND`         | 部署不存在                      | 否     | 核对 `project_id` + `environment`                           |
| `20012 DEPLOYMENT_STATE_INVALID`     | 部署状态迁移非法                | 否     | 读 `details.allowed_actions` 后再操作                       |
| `20013 AGENT_NOT_FOUND`              | 智能体不存在                    | 否     | 核对 `agent_id` 与租户归属                                  |
| `20014 AGENT_DISABLED`               | 部署已禁用                      | 否     | 启用部署（HTTP 403）                                        |
| `20015 CONTRACT_MODE_UNSUPPORTED`    | 接入模式不支持 / 缺适配器       | 否     | `adapted` 模式必须声明 `runtime.adapter`（R-06）            |
| `20016 MANIFEST_VERSION_UNSUPPORTED` | Manifest 版本不支持             | 否     | 改用平台支持的 `schema_version`                             |
| `20017 DEPENDENCY_INVALID`           | 依赖声明非法                    | 否     | 去掉自依赖（R-09），核对目标 agent/capability               |
| `20018 VERSION_STATE_INVALID`        | 版本状态迁移非法                | 否     | 读 `details.allowed_states`；`retired` 是终态不可再迁移     |

### 5.3 调用与运行时（3xxxx）

| 错误码                            | 含义                            | 可重试 | 调用方该怎么办                                         |
| --------------------------------- | ------------------------------- | ------ | ------------------------------------------------------ |
| `30001 AGENT_OFFLINE`             | 派生 `runtime_status = offline` | 是     | 熔断阈值内重试，并降级到备用部署                       |
| `30002 AGENT_TIMEOUT`             | 调用超时                        | 是     | 缩小输入或调高 `timeout_ms` 后重试                     |
| `30003 CAPABILITY_UNSUPPORTED`    | 能力不支持 / 未开启流式异步     | 否     | 换能力或先在 Manifest 中开启对应开关                   |
| `30004 ADAPTER_ERROR`             | 适配器内部失败                  | 是     | 熔断内重试；持续失败联系 Adapter 负责人                |
| `30005 AGENT_BAD_RESPONSE`        | 智能体返回非法包络              | 是     | 重试一次；持续失败说明对端未实现契约                   |
| `30006 AGENT_OVERLOADED`          | 并发超限                        | 是     | 退避重试或排队；核对 `max_concurrency`                 |
| `30007 STREAM_UNSUPPORTED`        | 不支持流式                      | 否     | 改用同步调用                                           |
| `30008 ASYNC_UNSUPPORTED`         | 不支持异步                      | 否     | 改用同步调用                                           |
| `30009 TASK_TIMEOUT`              | 任务超过 24h 上限               | 否     | 拆分任务；平台已停止轮询                               |
| `30010 TASK_FAILED`               | 任务失败                        | 否     | 轮询接口返回 HTTP 200，看 `data.error_code`            |
| `30011 TASK_CANCELED`             | 任务已取消 / 已结束             | 否     | 幂等；不要对终态任务重复取消                           |
| `30012 TASK_NOT_FOUND`            | 任务不存在                      | 否     | 核对 `task_id` 与租户归属                              |
| `30013 OUTPUT_SCHEMA_VIOLATION`   | 返回不符合 `output_schema`      | 否     | 修对端实现；这是**契约缺陷**不是瞬时故障               |
| `30014 CAPABILITY_NOT_FOUND`      | 该版本未声明此能力              | 否     | 核对版本与能力名                                       |
| `30015 STREAM_PROTOCOL_VIOLATION` | SSE 序列违规                    | 否     | 修对端事件序列（缺 `start` / `seq` 不递增 / 缺 `end`） |

### 5.4 安全（4xxxx）

| 错误码                     | 含义                         | 可重试 | 调用方该怎么办                                                   |
| -------------------------- | ---------------------------- | ------ | ---------------------------------------------------------------- |
| `40001 PROJECT_FORBIDDEN`  | 不是项目成员 / 被 RLS 拒绝   | 否     | 申请项目成员权限                                                 |
| `40002 UNAUTHENTICATED`    | 缺少或非法凭据               | 否     | 补齐正确类型的凭据                                               |
| `40003 TENANT_FORBIDDEN`   | 跨租户访问被拒               | 否     | 停止访问；该事件已写审计                                         |
| `40004 ROLE_FORBIDDEN`     | 角色权限点不足               | 否     | 换角色；**不要**用配额码代替本码                                 |
| `40005 ENV_FORBIDDEN`      | 环境不允许该操作             | 否     | 换环境（如 debug 接口仅 dev/test）                               |
| `40006 TOKEN_EXPIRED`      | JWT 过期                     | 是     | **先刷新令牌**再重试                                             |
| `40007 QUOTA_EXCEEDED`     | 长窗口配额耗尽               | 否     | 等配额窗口重置或提配额；**不要**与 `10006` 混淆                  |
| `40008 AGENT_KEY_INVALID`  | Agent Key 无效               | 否     | 看 `details.reason`：`not_found`/`revoked`/`expired`/`malformed` |
| `40009 AGENT_KEY_MISMATCH` | Key 与路径 `agent_id` 不一致 | 否     | **以 key 反查结果为准**，修正路径                                |
| `40010 SIGNATURE_INVALID`  | 平台签名校验失败             | 否     | 核对签名算法与 canonical body                                    |
| `40011 SIGNATURE_EXPIRED`  | 超出签名时间窗               | 否     | 校准时钟；默认窗口 ±300s                                         |

### 5.5 平台（5xxxx）

| 错误码                         | 含义                                   | 可重试 | 调用方该怎么办                         |
| ------------------------------ | -------------------------------------- | ------ | -------------------------------------- |
| `50001 INTERNAL_ERROR`         | 未分类的内部异常                       | 是     | 重试；持续失败提供 `trace_id` 报障     |
| `50002 DEPENDENCY_UNAVAILABLE` | 外部依赖不可用                         | 是     | 退避重试，触发降级                     |
| `50003 DEPENDENCY_TIMEOUT`     | 依赖调用超时                           | 是     | 退避重试                               |
| `50004 DB_ERROR`               | 数据库操作失败                         | 是     | 重试；持续失败报障                     |
| `50005 MQ_UNAVAILABLE`         | 事件总线不可用                         | 是     | 主链路不阻断；事件走 outbox 重试       |
| `50006 SERIALIZATION_ERROR`    | 序列化/反序列化抛错                    | 否     | 修请求体或客户端 SDK                   |
| `50007 SECRET_UNAVAILABLE`     | 密钥服务不可用或 `secret_ref` 解析失败 | 是     | 检查 KMS/Vault；确认 `secret_ref` 格式 |
| `50008 TEMPORAL_UNAVAILABLE`   | 编排引擎不可用                         | 是     | 退避后重试提交                         |
| `50009 STORAGE_ERROR`          | 对象存储读写失败                       | 是     | 退避重试；大结果外置场景需检查桶策略   |

---

## 6. 如何新增一个错误码

### 6.1 流程

| 步  | 动作                                             | 落点                                                    |
| --- | ------------------------------------------------ | ------------------------------------------------------- |
| ①   | 判断是否**真的**需要新码                         | 优先复用语义明确的既有码                                |
| ②   | 确定分区与码值                                   | **在分区内取下一个未使用的 5 位数**，不得复用作废码位   |
| ③   | 确定 `const` 名                                  | 全大写 + 下划线，一经发布**不可重命名**                 |
| ④   | 确定 `http`                                      | 保证 `code → http` 仍是**函数**（一个码只对应一个状态） |
| ⑤   | 确定 `retryable` / `fatal`                       | 见 §3                                                   |
| ⑥   | 确定 `details` 结构                              | 能结构化就不要塞进 `message`                            |
| ⑦   | 补 `name_zh` / `name_en` / `description`         | `name_en` 用于 `message` 字段                           |
| ⑧   | 在 `openapi.yaml` 中**至少使用一次**该 HTTP 状态 | 否则 V3c 覆盖检查会提示缺口                             |
| ⑨   | 运行校验器                                       | `python docs/contracts/verify-contracts.py`             |
| ⑩   | 若涉及 Schema 规则，在 `x-platform-rules` 中登记 | 校验器 V4 会检查码是否在码表内                          |
| ⑪   | 在冲突台账登记裁决（若本次变更裁决了旧冲突）     | `docs/conflict-ledger.md`                               |
| ⑫   | 重新生成 SDK 常量表                              | `scripts/codegen/error-codes.ts` 等                     |

### 6.2 校验清单

新增前逐条自检：

- [ ] 码值在正确分区内，且**未被使用过**（含作废码位）
- [ ] `const` 名在全表内**唯一**，且不与既有常量形近混淆
- [ ] 该码的**语义**与所有既有码**不重叠**（否则应复用既有码）
- [ ] `http` 已确定，且与语义匹配（如"依赖侧不健康"用 503 而不是 422 —— C-11）
- [ ] `retryable` / `fatal` 已确定，且与 §3 的组合表一致
- [ ] `details` 的 `fields` / `required` 已确定（无 `details` 时**省略该键**，不要写空对象）
- [ ] OpenAPI 中至少有一处引用该 HTTP 状态，且 description 里**写出了数字与常量名**
- [ ] `python docs/contracts/verify-contracts.py` 全部 PASS（V1 / V2 / V3 / V4 / V5）
- [ ] SDK 常量表已重新生成，版本号已更新（`error-codes.yaml` 的 `version` / `updated_at`）

### 6.3 禁止事项

| 禁止                                    | 原因                                  |
| --------------------------------------- | ------------------------------------- |
| 复用已作废码位（`10008`）               | 客户端会按旧语义处理，行为不可预期    |
| 改变已发布码的语义                      | 客户端已按旧语义编码，破坏兼容        |
| 一个码承载两种语义                      | 客户端无法用码做分支判断              |
| 在 `message` 里塞结构化信息             | `message` 是英文短描述，不保证稳定    |
| 只在文档里写码、不进 `error-codes.yaml` | 校验器 V3/V4 会失败；SDK 也生成不出来 |

---

## 7. 与 HTTP 状态的关系速查

| HTTP            | 平台侧语义                 | 典型码                                                                          |
| --------------- | -------------------------- | ------------------------------------------------------------------------------- |
| 200 / 201 / 202 | 成功                       | `0 OK`                                                                          |
| 400             | 请求本身不合法             | `10001`、`20001`、`20007`、`20015`、`30003`、`30007`、`30008`                   |
| 401             | 认证失败                   | `20003`、`40002`、`40006`、`40008`、`40010`、`40011`                            |
| 403             | 授权 / 环境 / 配额边界     | `40001`、`40003`、`40004`、`40005`、`40007`、`40009`、`20014`                   |
| 404             | 资源不存在                 | `10004`、`20011`、`20013`、`30012`、`30014`                                     |
| 409             | 状态冲突                   | `10005`、`10010`、`20002`、`20005`、`20009`、`20010`、`20012`、`20018`、`30011` |
| 410             | 资源已下线                 | `20004`                                                                         |
| 413             | 载荷过大                   | `10007`                                                                         |
| 415             | 内容类型不支持             | `10003`                                                                         |
| 429             | 限流 / 配额                | `10006`、`40007`                                                                |
| 500             | 平台内部错误               | `50001`、`50004`、`50006`、`30010`                                              |
| 502             | 上游返回异常               | `30004`、`30005`、`30013`                                                       |
| 503             | 依赖侧不健康 / 过载 / 离线 | `20008`、`30001`、`30006`、`50002`、`50005`、`50007`、`50008`                   |
| 504             | 超时                       | `30002`、`50003`                                                                |

> `410 Gone` 与 `409 Conflict` 的分工：`410` 用于"**曾经存在、现在被明确下线**"，
> `409` 用于"**当前状态不允许该操作**"。
>
> **注意 `20010 VERSION_RETIRED` 属于 `409` 而不是 `410`**：退役的版本记录**仍在库里**
> （可查、可追溯），只是"不能再被调用 / 不能在它之上再改"——这是**状态冲突**，
> 不是"资源地址已失效"。真源是 [`error-codes.yaml`](./error-codes.yaml)（`http: 409`）。
