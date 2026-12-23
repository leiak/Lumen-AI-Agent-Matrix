# Manifest 契约

> 智能体注册清单（Manifest）的字段语义、平台规则与注册流程中的字段流转。

**真源状态**：本文档解释 `agent-manifest.schema.json` 的真源；
**字段的类型、必填性、枚举与正则**以该 schema 为准，
**字段的业务语义、平台规则与流转**以本文档为准。

## 相关

- [统一响应包络](./response-envelope.md) —— 注册接口的响应包络与失败形态
- [错误码](./error-codes.md) —— `2xxxx` 注册分区的错误码语义
- [版本与兼容性](./version-compat.md) —— `schema_version` 1.0 / 1.1 差异与 `manifest_hash`
- [Adapter 接入契约](./adapter-contract.md) —— `contract_mode=adapted` 的行为差异
- [心跳与健康](./health-heartbeat.md) —— `health` 段字段与 R-01
- [冲突台账](../conflict-ledger.md) —— C-02 / C-06 / C-07 / C-16 / C-27 / C-28 裁决
- [术语表](../glossary.md) —— 命名约定、ID 前缀、错误码分区

---

## 1. Manifest 是什么

Manifest 是**智能体向平台声明"我是什么、我能做什么、我怎么被调用"**的唯一入口。
平台只以 Manifest 全文为真源：能力清单、输入输出 Schema、超时、健康参数、
依赖关系全部从 Manifest 中解析，平台**不做**代码扫描或运行时反射。

| 维度     | 结论                                                                                                      |
| -------- | --------------------------------------------------------------------------------------------------------- |
| 形态     | 单个 JSON 对象，UTF-8，顶层 `additionalProperties: false`                                                 |
| 校验入口 | `POST /v1/projects/{project_id}/agents/validate`（仅校验）与 `.../agents/register`（校验并落库）          |
| 存储     | `agent_versions.manifest` 为**唯一真源**；`capabilities` 表是同事务重建的**派生索引**，禁止直接写（C-49） |
| 不可变性 | 同一 `(agent, version)` 的 Manifest **不可修改**；改内容必须升版本号                                      |
| 唯一标识 | `manifest_hash = SHA-256(canonical_json(manifest))`，小写十六进制 64 字符                                 |

---

## 2. 顶层结构

| 字段             | 必填 | 类型               | 说明                                         |
| ---------------- | ---- | ------------------ | -------------------------------------------- |
| `schema_version` | 是   | `"1.0"` \| `"1.1"` | Manifest 规范版本。平台**同时支持**两个版本  |
| `agent`          | 是   | object             | 智能体自身的身份信息                         |
| `project`        | 是   | object             | 注册目标项目与环境                           |
| `runtime`        | 是   | object             | 运行时接入参数（地址、路径、超时、能力开关） |
| `auth`           | 是   | object             | 平台调用智能体时使用的**出向**认证方式       |
| `capabilities`   | 是   | array              | 能力声明，**至少 1 个**、至多 50 个          |
| `resources`      | 是   | object             | 并发与限流自述                               |
| `observability`  | 是   | object             | 日志 / 指标 / 链路的上报义务声明             |
| `health`         | 是   | object             | 心跳周期与离线判定阈值                       |
| `dependencies`   | 否   | array              | 业务依赖声明（拓扑 `business_dep` 边）       |
| `lifecycle`      | 否   | object             | 计划废弃 / 下线日期                          |
| `metadata`       | 否   | object             | 扩展字段，平台原样存储、不参与校验           |

> **顶层没有"可选但重要"的字段**：除上述 11 个之外写入任何键都会被
> `additionalProperties: false` 拒绝（`20001 MANIFEST_INVALID`）。
> 自定义信息一律放 `metadata`。

---

## 3. `agent`：身份

| 字段           | 必填 | 约束                                | 语义                                                                                                                                        |
| -------------- | ---- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`         | 是   | `^[a-z][a-z0-9-]{1,63}$`            | 智能体唯一名。**唯一性作用域为租户**（大小写不敏感），见 R-10                                                                               |
| `display_name` | 是   | 1~128 字符                          | 控制台展示名，可含中文                                                                                                                      |
| `type`         | 是   | 枚举 6 值                           | `llm_agent` / `workflow_agent` / `api_agent` / `rpa_agent` / `human_agent` / `tool_agent`。决定控制台图标、默认能力集与可用 Adapter Profile |
| `version`      | 是   | `^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$` | SemVer。MAJOR 变更必须为破坏性且需 `allow_breaking=true`                                                                                    |
| `description`  | 是   | ≤ 1024 字符                         | 人类可读描述                                                                                                                                |
| `vendor`       | 否   | ≤ 128 字符                          | 供应商标识                                                                                                                                  |
| `tags`         | 否   | ≤ 20 项，每项 ≤ 32 字符             | 检索标签                                                                                                                                    |
| `owner_team`   | 否   | ≤ 64 字符                           | 负责团队标识，用于**告警路由**与**成本归集**                                                                                                |

**名称唯一性是租户级而非项目级**（C-06）：`agents` 表的唯一键是
`UNIQUE(tenant_id, lower(name))`。同一个名字可以在 A 项目注册、在 B 项目再注册，
但**两者指向同一个 `agents` 目录条目**，只是产生不同的部署。

---

## 4. `project`：注册目标

| 字段          | 必填 | 约束                           | 语义                    |
| ------------- | ---- | ------------------------------ | ----------------------- |
| `project_id`  | 是   | `^prj_[0-9A-HJKMNP-TV-Z]{26}$` | 目标项目 ID（ULID）     |
| `environment` | 是   | `^[a-z][a-z0-9_-]{1,31}$`      | **环境名**，不是环境 ID |

内置环境 `dev` / `test` / `staging` / `prod`，但**允许自定义**。
平台在注册时按 `(project_id, environment)` **upsert** 解析出 `environment_id`（C-07），
因此 Manifest 中恒用环境名。

> 环境名参与两条硬规则：`prod` 强制 `https`（R-08）、`auth.type=none` 仅允许非 `prod`（R-02）。

---

## 5. `runtime`：接入参数

| 字段                | 必填         | 约束                            | 语义                                                                          |
| ------------------- | ------------ | ------------------------------- | ----------------------------------------------------------------------------- |
| `protocol`          | 是           | `http`/`https`/`grpc`/`ws`/`mq` | 传输协议。必须与 `base_url` 的 scheme 一致（R-07）                            |
| `contract_mode`     | 是           | `native`/`adapted`              | 接入模式。**新接入唯一允许 `native`**（ADR-0007 / C-03）                      |
| `adapter`           | **条件必填** | `^[a-z][a-z0-9_-]{1,63}$`       | `contract_mode=adapted` 时必填（R-06）                                        |
| `adapter_config`    | 否           | object                          | 适配器私有配置，内容由 Adapter Profile 定义，**平台不做通用校验**             |
| `base_url`          | 是           | `^https?://`，≤ 2048 字符       | 智能体基础地址。`prod` 强制 `https`（R-08）                                   |
| `invoke_path`       | 是           | `^/`，≤ 512 字符                | 调用路径                                                                      |
| `health_path`       | 是           | `^/`，≤ 512 字符                | 健康检查路径，注册时由平台探测（`20008 HEALTH_CHECK_FAILED`）                 |
| `streaming`         | 是           | boolean                         | 运行时是否支持流式。**为能力级 `supports_stream` 的上界**（R-04）             |
| `async_task`        | 是           | boolean                         | 运行时是否支持异步任务。为能力级 `supports_async` 的上界（R-05）              |
| `timeout_ms`        | 是           | 100 ~ 600000                    | 默认超时。实际超时 = `min(manifest.timeout_ms, options.timeout_ms, 部署配置)` |
| `max_payload_bytes` | 否           | 1024 ~ 10485760                 | 单次调用载荷上限                                                              |

> **注意**：`base_url` 的 schema 正则只允许 `http(s)`。声明 `protocol=grpc` 时
> `base_url` 仍写 `https://host`（gRPC over TLS 的常规写法），
> 协议与 scheme 的一致性由 R-07 覆盖。

---

## 6. `auth`：出向认证

`auth` 描述的是**平台 → 智能体**方向的凭证。**密钥明文绝不入 Manifest**，
只填 `secret_ref` 引用（C-27）。

| `type`    | 必填字段                                         | 可选字段            | 语义                             |
| --------- | ------------------------------------------------ | ------------------- | -------------------------------- |
| `api_key` | `header`（`^[A-Za-z0-9-]{1,64}$`）、`secret_ref` | —                   | 静态密钥，放在指定请求头         |
| `oauth2`  | `token_url`（`^https?://`）、`secret_ref`        | `scopes`（≤ 32 项） | 平台代智能体取令牌               |
| `mtls`    | `secret_ref`                                     | `ca_ref`            | 双向 TLS                         |
| `none`    | —                                                | —                   | **仅允许非 `prod` 环境**（R-02） |

`secret_ref` 格式固定为 `secret://<scope>/<id>/<name>`，
`scope ∈ platform | tenant | project | environment | deployment`，
`<id>` 与 `<name>` 允许 `[A-Za-z0-9_.:-]`。

> `auth` 用 `oneOf` 表达四个互斥分支：既不允许"两个 type 同时满足"，
> 也不允许"四个都不满足"。

### 6.1 两种形态：`schema_version` 决定 `secret_ref` 是否必填

`secret_ref` 是否必填**不是**由 `auth.type` 决定，而是由 **Manifest 版本**决定
（R-12；版本差异见 [`version-compat.md`](version-compat.md) §2.1）：

| `schema_version` | `auth` 形态 | `secret_ref` | 密钥从哪来                                                                          |
| ---------------- | ----------- | ------------ | ----------------------------------------------------------------------------------- |
| `1.0`            | **承载式**  | **不填**     | 平台用**自己的出向凭证**（该智能体名下的最新 `active` 凭证）注入请求头              |
| `1.1`            | **引用式**  | **必填**     | 平台按 `secret_ref` 解析出向凭证；解析不到 → `20003 CREDENTIAL_INVALID`（HTTP 401） |

**为什么 1.0 是承载式**：1.0 的接入方不引用平台密钥服务，
只声明"用哪种认证、密钥放哪个头"，密钥由平台侧持有并注入。
平台侧的解析规则是：Manifest **没有** `secret_ref` ⇒ 取该智能体
**最新一条 `active` 出向凭证**（`PostgresOutboundCredentialResolver`）。
这条路径让"平台自持凭证 + Manifest 只声明承载方式"的接入方式可用，
否则这类接入方将永远无法通过平台调用智能体。

**为什么 1.1 是引用式**：引用式让"哪个部署用哪把密钥"成为**可寻址、可审计**的事实，
密钥轮换（ADR-0006 §29）依赖 `secret_ref` 指向具体的凭证条目。
1.0 的承载式无法参与密钥轮换的自动编排——这正是 1.1 引入 `secret_ref` 的动因之一。

> **安全边界不变**：两种形态都**禁止**密钥明文进入 Manifest；
> 承载式下密钥只在平台内存活（出向凭证的 ciphertext 由信封加密存放），
> 引用式下 Manifest 里只有 `secret://` 引用。
> 日志、审计与错误详情只允许出现 `scope` 与 `id` 两段，`name` 段必须打码（SC-11 / A-14）。

---

## 7. `capabilities`：能力声明

数组，**1 ~ 50 个**。每个能力的 `name` 在**本 Manifest 内唯一**（R-03）。

| 字段              | 必填 | 约束                                    | 语义                                                                            |
| ----------------- | ---- | --------------------------------------- | ------------------------------------------------------------------------------- |
| `name`            | 是   | `^[a-z][a-z0-9_]{1,63}$`                | 能力名。注意用**下划线**，与智能体名的**连字符**不同                            |
| `description`     | 是   | ≤ 512 字符                              | 能力说明                                                                        |
| `input_schema`    | 是   | JSON Schema，`type` **必须**为 `object` | 入参 Schema。不合法 → `20007 SCHEMA_INVALID`                                    |
| `output_schema`   | 是   | JSON Schema，`type` **必须**为 `object` | 出参 Schema。平台据此校验智能体返回的 `data`（`30013 OUTPUT_SCHEMA_VIOLATION`） |
| `supports_stream` | 是   | boolean                                 | 该能力是否支持流式。**受 `runtime.streaming` 上界约束**（R-04）                 |
| `supports_async`  | 是   | boolean                                 | 该能力是否支持异步。受 `runtime.async_task` 上界约束（R-05）                    |
| `tags`            | 否   | ≤ 20 项                                 | 能力标签                                                                        |
| `dangerous`       | 否   | boolean，默认 `false`                   | 高危标记。控制台调用前二次确认；编排中需显式 `allow_dangerous`                  |

**能力级优先于运行时级**（C-28）：运行时支持流式不代表每个能力都支持；
能力级开关是最终判据，运行时级只是它的上界。

---

## 8. `dependencies`：业务依赖

数组，≤ 50 项。用于拓扑图的 `depends_on` 边（`kind=business_dep`）。
**`runtime_dep` 边由调用链自动反填，不需要声明**（C-25）。

| 字段         | 必填 | 约束                     | 语义                                         |
| ------------ | ---- | ------------------------ | -------------------------------------------- |
| `agent_name` | 是   | `^[a-z][a-z0-9-]{1,63}$` | 被依赖的智能体名（同租户内）                 |
| `capability` | 是   | `^[a-z][a-z0-9_]{1,63}$` | 被依赖的能力名                               |
| `optional`   | 否   | boolean，默认 `false`    | 标记为可选依赖（下游缺失不影响本智能体可用） |

**不得声明自己**（R-09）：`dependencies[].agent_name` 不能等于 `agent.name`。

---

## 9. `resources` / `observability` / `health`

### 9.1 `resources`

| 字段                         | 必填 | 约束                     | 语义                                                                             |
| ---------------------------- | ---- | ------------------------ | -------------------------------------------------------------------------------- |
| `max_concurrency`            | 是   | 1 ~ 10000                | 实例级并发上限。超出 → `30006 AGENT_OVERLOADED`                                  |
| `rate_limit_qps`             | 是   | 0 ~ 100000               | 智能体**自述**的建议 QPS，`0` 表示不声明。平台实际限流取 `min(本值, 项目级 QPS)` |
| `capability_max_concurrency` | 否   | 键为能力名，值 1 ~ 10000 | 能力级并发上限**覆盖**（1.1 新增）                                               |
| `max_payload_bytes`          | 否   | 1024 ~ 10485760          | 载荷上限。与 `runtime.max_payload_bytes` 取更小者生效                            |

### 9.2 `observability`

| 字段                | 必填 | 语义                                                                                       |
| ------------------- | ---- | ------------------------------------------------------------------------------------------ |
| `log_report`        | 是   | `true` 表示智能体**必须**通过 OTel Collector / Loki **直连**上报日志，不经平台 API（C-57） |
| `metrics_report`    | 是   | `true` 表示**必须**通过 Prometheus remote-write 直连上报指标                               |
| `trace_propagation` | 是   | `true` 表示**必须**把内部 span 上报到平台 OTLP 端点并回传 `traceparent`                    |
| `otel_endpoint`     | 否   | OTLP 上报端点。留空用平台下发默认值                                                        |

> 这三个字段是**义务声明位**，不是上报通道。平台**不提供**日志/指标写接口（C-57）。

### 9.3 `health`

| 字段                     | 必填 | 约束     | 语义                                                                            |
| ------------------------ | ---- | -------- | ------------------------------------------------------------------------------- |
| `heartbeat_interval_sec` | 是   | 10 ~ 300 | 心跳周期（秒）                                                                  |
| `offline_timeout_sec`    | 是   | 20 ~ 900 | 超过该时长未收到心跳即判定离线。**必须 ≥ `heartbeat_interval_sec × 2`**（R-01） |

---

## 10. 平台规则 R-01 ~ R-12

`x-platform-rules` 中登记的规则有**三条**执行路径：

| 路径                   | 含义                                                                                    | 覆盖的规则                              |
| ---------------------- | --------------------------------------------------------------------------------------- | --------------------------------------- |
| **JSON Schema 内建**   | 写在 schema 的 `allOf` 里，结构化校验即可判定                                           | R-02 / R-04 / R-05 / R-06 / R-08 / R-12 |
| **平台校验器补充**     | JSON Schema 表达力不足（跨字段比较、数组内唯一性），由**纯函数**校验器补充判定          | R-01 / R-03 / R-07 / R-09               |
| **注册服务（需查库）** | 跨**对象 / 跨租户**的判定（唯一性、依赖能力存在性），纯函数校验器**根本拿不到**这些事实 | R-10 / R-11                             |

> **R-10 / R-11 是"查库规则"，不是"校验器规则"**：
> 里程碑 **M1-2** 的口径是"Manifest **校验**耗时"，指的是**校验器**那部分——
> R-10 / R-11 的判定发生在**注册用例**里（要查租户内的既有智能体与它的能力），
> 它们的成本随库内数据量变化，不计入校验器耗时。

违反任一规则，注册接口返回 `20001 MANIFEST_INVALID`（或规则专属码），
`details.errors[]` 逐条给出 JSON Pointer 路径与平台错误码。

---

### R-01　`offline_timeout_sec >= heartbeat_interval_sec * 2`

| 项                | 内容                                                                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **触发条件**      | `health.offline_timeout_sec < health.heartbeat_interval_sec × 2`                                                                    |
| **错误码**        | `20001 MANIFEST_INVALID`                                                                                                            |
| **为何要 ≥ 2 倍** | 心跳周期是"多久发一次"，离线阈值是"多久算死"。阈值小于 2 倍周期时，一次网络抖动或一次 GC 停顿就会误判离线，产生大面积误告警与误重试 |
| **修复示例**      | 见下                                                                                                                                |

```jsonc
// ❌ 违反：周期 30s，超时 30s（阈值 < 2×30）
"health": { "heartbeat_interval_sec": 30, "offline_timeout_sec": 30 }

// ✅ 修复：超时 90s ≥ 2×30
"health": { "heartbeat_interval_sec": 30, "offline_timeout_sec": 90 }
```

**样例**：[`invalid-platform-rules/invalid-offline-timeout-too-small-20001.json`](./samples/agent-manifest/invalid-platform-rules/invalid-offline-timeout-too-small-20001.json)

---

### R-02　`auth.type=none` 仅允许非 `prod` 环境

| 项           | 内容                                                                        |
| ------------ | --------------------------------------------------------------------------- |
| **触发条件** | `auth.type == "none"` 且 `project.environment == "prod"`                    |
| **错误码**   | `20001 MANIFEST_INVALID`                                                    |
| **执行路径** | JSON Schema 内建（schema 的 `allOf` 第 1 条）                               |
| **为何**     | 生产环境的智能体不接受任何来源的调用等于裸奔；`prod` 必须有可轮换的出向凭证 |

```jsonc
// ❌ 违反
"project": { "project_id": "prj_...", "environment": "prod" },
"auth": { "type": "none" }

// ✅ 修复：改为 api_key（并给出 secret_ref）
"auth": {
  "type": "api_key",
  "header": "X-Agent-Key",
  "secret_ref": "secret://project/prj_.../agent_key"
}
```

**样例**：[`invalid/invalid-auth-none-in-prod-20001.json`](./samples/agent-manifest/invalid/invalid-auth-none-in-prod-20001.json)

---

### R-03　`capabilities[].name` 在本 Manifest 内唯一

| 项           | 内容                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| **触发条件** | 同一 Manifest 中出现两个及以上相同的 `capabilities[].name`                                               |
| **错误码**   | `20006 CAPABILITY_DUPLICATE`                                                                             |
| **执行路径** | 平台校验器（JSON Schema 无法表达数组元素唯一性）                                                         |
| **为何**     | 能力名是派生索引 `capabilities` 表的主键维度，也是调用路由的寻址键；重名会让调用落到哪一个能力变得不确定 |

```jsonc
// ❌ 违反：两个 review_contract
"capabilities": [
  { "name": "review_contract", "...": "..." },
  { "name": "review_contract", "...": "..." }
]

// ✅ 修复：改成不同能力名
"capabilities": [
  { "name": "review_contract", "...": "..." },
  { "name": "summarize_clause", "...": "..." }
]
```

**样例**：[`invalid-platform-rules/invalid-duplicate-capability-name-20006.json`](./samples/agent-manifest/invalid-platform-rules/invalid-duplicate-capability-name-20006.json)

---

### R-04　`runtime.streaming=false ⇒ 所有 capability.supports_stream=false`

| 项           | 内容                                                                           |
| ------------ | ------------------------------------------------------------------------------ |
| **触发条件** | `runtime.streaming == false` 且存在 `capabilities[i].supports_stream == true`  |
| **错误码**   | `20001 MANIFEST_INVALID`                                                       |
| **执行路径** | JSON Schema 内建                                                               |
| **为何**     | 运行时是能力级的**上界**。运行时整体不支持流式时，能力不可能单方面支持（C-28） |

```jsonc
// ❌ 违反
"runtime": { "streaming": false, "...": "..." },
"capabilities": [{ "name": "review_contract", "supports_stream": true, "...": "..." }]

// ✅ 修复（二选一）
"runtime": { "streaming": true, "...": "..." }          // 提升运行时能力
"capabilities": [{ "supports_stream": false, "...": "..." }]  // 或关闭该能力
```

**样例**：[`invalid/invalid-streaming-false-but-cap-stream-true-20001.json`](./samples/agent-manifest/invalid/invalid-streaming-false-but-cap-stream-true-20001.json)

---

### R-05　`runtime.async_task=false ⇒ 所有 capability.supports_async=false`

| 项           | 内容                                                                          |
| ------------ | ----------------------------------------------------------------------------- |
| **触发条件** | `runtime.async_task == false` 且存在 `capabilities[i].supports_async == true` |
| **错误码**   | `20001 MANIFEST_INVALID`                                                      |
| **执行路径** | JSON Schema 内建                                                              |

```jsonc
// ❌ 违反
"runtime": { "async_task": false, "...": "..." },
"capabilities": [{ "supports_async": true, "...": "..." }]

// ✅ 修复
"runtime": { "async_task": true, "...": "..." }
```

**样例**：[`invalid/invalid-async-false-but-cap-async-true-20001.json`](./samples/agent-manifest/invalid/invalid-async-false-but-cap-async-true-20001.json)

---

### R-06　`contract_mode=adapted ⇒ 必须声明 runtime.adapter`

| 项           | 内容                                                                               |
| ------------ | ---------------------------------------------------------------------------------- |
| **触发条件** | `runtime.contract_mode == "adapted"` 且 `runtime.adapter` 缺失                     |
| **错误码**   | `20015 CONTRACT_MODE_UNSUPPORTED`                                                  |
| **执行路径** | JSON Schema 内建（缺失即触发 `required`）                                          |
| **为何**     | `adapted` 模式下平台侧 Adapter 负责协议转换；没有 Adapter 标识，平台无从选择转换器 |

```jsonc
// ❌ 违反
"runtime": { "contract_mode": "adapted", "...": "..." }

// ✅ 修复
"runtime": {
  "contract_mode": "adapted",
  "adapter": "legacy-rest",
  "adapter_config": { "legacy_path": "/api/v2/do" },
  "...": "..."
}
```

**样例**：[`invalid/invalid-contract-mode-adapted-without-adapter-20015.json`](./samples/agent-manifest/invalid/invalid-contract-mode-adapted-without-adapter-20015.json)

---

### R-07　`runtime.base_url` 协议与 `runtime.protocol` 一致

| 项           | 内容                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| **触发条件** | `runtime.protocol == "https"` 但 `base_url` 以 `http://` 开头；或 `runtime.protocol == "http"` 但 `base_url` 以 `https://` 开头 |
| **错误码**   | `20001 MANIFEST_INVALID`                                                                                                        |
| **执行路径** | 平台校验器（schema 只保证 `base_url` 以 `http(s)://` 开头，无法做跨字段比较）                                                   |
| **为何**     | 声明 `https` 却给出 `http://` 端点会让平台以为链路是加密的，实际却是明文                                                        |

```jsonc
// ❌ 违反：protocol 声明 https，端点却是 http
"runtime": { "protocol": "https", "base_url": "http://agents.example.com", "...": "..." }

// ✅ 修复
"runtime": { "protocol": "https", "base_url": "https://agents.example.com", "...": "..." }
```

**样例**：[`invalid-platform-rules/invalid-protocol-mismatch-20001.json`](./samples/agent-manifest/invalid-platform-rules/invalid-protocol-mismatch-20001.json)

---

### R-08　`prod` 环境强制 `https`

| 项           | 内容                                                                       |
| ------------ | -------------------------------------------------------------------------- |
| **触发条件** | `project.environment == "prod"` 且 `runtime.base_url` 不以 `https://` 开头 |
| **错误码**   | `20001 MANIFEST_INVALID`                                                   |
| **执行路径** | JSON Schema 内建                                                           |
| **为何**     | 生产环境的调用载荷与出向凭证不得走明文                                     |

```jsonc
// ❌ 违反
"project": { "environment": "prod", "...": "..." },
"runtime": { "base_url": "http://agents.example.com", "...": "..." }

// ✅ 修复
"runtime": { "base_url": "https://agents.example.com", "...": "..." }
```

**样例**：[`invalid/invalid-prod-with-http-url-20001.json`](./samples/agent-manifest/invalid/invalid-prod-with-http-url-20001.json)

---

### R-09　禁止自依赖

| 项           | 内容                                                                     |
| ------------ | ------------------------------------------------------------------------ |
| **触发条件** | 存在 `dependencies[i].agent_name == agent.name`                          |
| **错误码**   | `20017 DEPENDENCY_INVALID`                                               |
| **执行路径** | 平台校验器                                                               |
| **为何**     | 自依赖在拓扑图上是一个自环，会让依赖排序、灰度推进与故障传播全部失去意义 |

```jsonc
// ❌ 违反
"agent": { "name": "contract-reviewer", "...": "..." },
"dependencies": [{ "agent_name": "contract-reviewer", "capability": "review_contract" }]

// ✅ 修复：指向真正的下游
"dependencies": [{ "agent_name": "knowledge-base", "capability": "search_docs" }]
```

**样例**：[`invalid-platform-rules/invalid-self-dependency-20017.json`](./samples/agent-manifest/invalid-platform-rules/invalid-self-dependency-20017.json)

---

### R-10　同租户内 `agent.name` 唯一（大小写不敏感）

| 项           | 内容                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| **触发条件** | 同一 `tenant_id` 下已存在 `lower(agent.name)` 相同的智能体                                                   |
| **错误码**   | `20005 AGENT_NAME_CONFLICT`                                                                                  |
| **执行路径** | 注册服务（查库 + 唯一键 `UNIQUE(tenant_id, lower(name))`，C-06）——**不是**纯函数校验器能判的                 |
| **为何**     | 唯一性作用域是**租户**而不是项目：智能体是租户级目录对象，跨项目复用同一个名字应当是"同一个智能体的不同部署" |

```jsonc
// ❌ 违反：租户内已存在 contract-reviewer（哪怕在另一个项目）
"agent": { "name": "contract-reviewer", "...": "..." }

// ✅ 修复：换一个未被占用的名字
"agent": { "name": "contract-reviewer-v2", "...": "..." }
```

**样例**：[`invalid-platform-rules/invalid-agent-name-conflict-20005.json`](./samples/agent-manifest/invalid-platform-rules/invalid-agent-name-conflict-20005.json)
（配套样例 `invalid-agent-name-conflict-peer-20005.json` 展示跨项目仍然冲突）

---

### R-11　`dependencies[].capability` 必须存在于目标智能体已声明的能力中

| 项           | 内容                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| **触发条件** | `dependencies[i].capability` 不在目标智能体（`dependencies[i].agent_name`）已声明的 `capabilities` 里      |
| **错误码**   | `20017 DEPENDENCY_INVALID`                                                                                 |
| **执行路径** | 注册服务（**需查库**：目标智能体的能力来自它已注册版本的 Manifest 真源，C-49）——纯函数校验器拿不到这个事实 |
| **为何**     | 依赖边是拓扑图的输入；指向一个**不存在的能力**，会让编排在运行期才炸，而运行期炸意味着**已经发起了调用**   |

```jsonc
// ❌ 违反：目标智能体没有 declare capability "summarize_clause"
"dependencies": [{ "agent_name": "knowledge-base", "capability": "summarize_clause" }]

// ✅ 修复：指向目标智能体已声明的能力
"dependencies": [{ "agent_name": "knowledge-base", "capability": "search_docs" }]
```

**样例**：[`invalid-platform-rules/invalid-dependency-capability-missing-20017.json`](./samples/agent-manifest/invalid-platform-rules/invalid-dependency-capability-missing-20017.json)

---

### R-12　`schema_version=1.1` ⇒ 出向认证必须引用 `secret_ref`

| 项           | 内容                                                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| **触发条件** | `schema_version == "1.1"` 且 `auth` 的 `api_key` / `oauth2` / `mtls` 分支**缺 `secret_ref`**（`auth.type=none` 不适用） |
| **错误码**   | `20001 MANIFEST_INVALID`                                                                                                |
| **执行路径** | **JSON Schema 内建**（`allOf` 分支的 `then.properties.auth.oneOf` 直接要求 `secret_ref`）——不需要查库                   |
| **为何**     | `1.0` 是**承载式**、`1.1` 是**引用式**：见 [§6.1](#61-两种形态schema_version-决定-secret_ref-是否必填)                  |

```jsonc
// ❌ 违反：1.1 是引用式，必须指明用哪一把密钥
{ "schema_version": "1.1", "auth": { "type": "api_key", "header": "X-Agent-Key" } }

// ✅ 修复：给出 secret_ref（精确匹配）
{ "schema_version": "1.1",
  "auth": { "type": "api_key", "header": "X-Agent-Key",
            "secret_ref": "secret://project/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/reviewer_key" } }
```

**样例**：[`invalid/invalid-schema-1.1-auth-missing-secret-ref-20001.json`](./samples/agent-manifest/invalid/invalid-schema-1.1-auth-missing-secret-ref-20001.json)

> **为什么这条规则是 C-113 裁决的结果**：在 R-12 之前，JSON Schema 对**所有**版本都强制
> `secret_ref`，而 [版本兼容 §2.1](./version-compat.md) 早就写着 1.0 不用它——
> 两份真源互相矛盾，表现为调用一律 `401 / 20003 CREDENTIAL_INVALID`。
> 裁决是：**`secret_ref` 是否必填由 `schema_version` 决定**（C-113）。

---

## 11. 版本化：`schema_version` 1.0 vs 1.1

| 维度                                   | `1.0`                            | `1.1`                                  |
| -------------------------------------- | -------------------------------- | -------------------------------------- |
| `runtime.contract_mode`                | 不存在，**隐含为 `native`**      | 显式声明 `native` / `adapted`          |
| `auth.secret_ref`                      | **不使用**；`auth` 只声明 `type` | 必填（`none` 除外），指向密钥服务      |
| `dependencies[]`                       | 不存在                           | 可声明业务依赖                         |
| `resources.capability_max_concurrency` | 不存在                           | 可声明能力级并发覆盖                   |
| 能力流式/异步                          | 由运行时统一约束                 | **能力级优先**，运行时级为上界（C-28） |

平台**同时支持** 1.0 与 1.1：提交 1.0 时按 1.0 语义校验，**不做字段补全、不做隐式升级**。
提交 1.1 时平台按 1.1 语义校验。
提交其它版本 → `20016 MANIFEST_VERSION_UNSUPPORTED`。

> 1.0 → 1.1 的迁移细节与破坏性变更判定见 [版本与兼容性](./version-compat.md)。

---

## 12. `manifest_hash` 的生成

```
manifest_hash = lowercase_hex( SHA-256( canonical_json(manifest) ) )
```

`canonical_json` 的定义（**必须与平台实现逐字节一致**）：

| 步骤 | 规则                                                                |
| ---- | ------------------------------------------------------------------- |
| 1    | 取**待注册的 Manifest 原文对象**（不是校验后的补全版）              |
| 2    | 递归排序所有对象的键，按**码点字典序**（升序）                      |
| 3    | 数组**保持原顺序**，不排序                                          |
| 4    | 序列化时使用**紧凑分隔符**（`,` 与 `:`，无空格）                    |
| 5    | 字符编码 **UTF-8**，非 ASCII 字符**不转义**                         |
| 6    | 数字用最短表示（整数不带 `.0`），`null` / `true` / `false` 用字面量 |
| 7    | 结果取 **SHA-256** 摘要，输出**小写十六进制**（64 字符）            |

```python
import hashlib, json

def canonical_json(obj) -> bytes:
    """与平台 canonical_json 实现保持一致的序列化。"""
    return json.dumps(
        obj,
        sort_keys=True,          # 键按字典序
        separators=(",", ":"),    # 紧凑分隔符
        ensure_ascii=False,       # UTF-8 原样输出
        allow_nan=False,
    ).encode("utf-8")

def manifest_hash(manifest: dict) -> str:
    return hashlib.sha256(canonical_json(manifest)).hexdigest()
```

**幂等语义**（C-16）：同 `agent` + 同 `version` + **同 `manifest_hash`** → 注册返回
HTTP 200 且 `idempotent=true`；同 `version` 但 **hash 不同** → `20002 AGENT_VERSION_EXISTS`（HTTP 409）。

> `metadata` 里的任何改动都会改变 `manifest_hash`，从而触发 `20002`。
> 需要"只加备注不改契约"时，请升版本号而不是改 `metadata`。

---

## 13. 注册流程中的字段流转

```
POST /v1/projects/{project_id}/agents/register
  body: { "manifest": {...}, "dry_run": false }
```

| 阶段       | 输入字段                                     | 处理                                                                                          | 落点                                                             |
| ---------- | -------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| ① 鉴权     | `X-Agent-Key`（bootstrap）或 JWT             | 解析租户与项目归属                                                                            | —                                                                |
| ② 结构校验 | Manifest 全文                                | JSON Schema 校验 → R-02/04/05/06/08                                                           | 失败 → `20001` / `20015`                                         |
| ③ 平台规则 | Manifest 全文                                | R-01/03/07/09/10                                                                              | 失败 → `20001` / `20006` / `20017` / `20005`                     |
| ④ 名称唯一 | `agent.name`                                 | 按 `(tenant_id, lower(name))` 查 `agents`                                                     | 已存在 → 复用目录条目；冲突 → `20005`                            |
| ⑤ 哈希     | Manifest 全文                                | `manifest_hash`                                                                               | 与 `agent_versions.manifest_hash` 比较（C-16）                   |
| ⑥ 环境解析 | `project.project_id` + `project.environment` | 按 `(project_id, name)` upsert                                                                | 得到 `environment_id`；不允许 → `20009 ENV_NOT_ALLOWED`          |
| ⑦ 版本落库 | Manifest 全文                                | 写入 `agent_versions.manifest`                                                                | 幂等 → `idempotent=true`；冲突 → `20002`                         |
| ⑧ 能力索引 | `capabilities[]`                             | 同事务重建派生索引 `capabilities` 表                                                          | —                                                                |
| ⑨ 依赖边   | `dependencies[]`                             | 写入 `agent_dependencies`（`kind=business_dep`, `source=manifest`）                           | 自依赖 → `20017`                                                 |
| ⑩ 部署     | `runtime.*` + `resources.*`                  | 写入 `agent_deployments`（期望态 `draft`）                                                    | —                                                                |
| ⑪ 凭证     | `auth.secret_ref`                            | 解析**出向**凭证引用（出向明文不由注册响应下发，见 C-69）；注册响应另行签发**入向 Agent Key** | —                                                                |
| ⑫ 健康探测 | `runtime.health_path`                        | 平台主动探测                                                                                  | 失败 → `20008 HEALTH_CHECK_FAILED`（HTTP 503），部署退回 `draft` |
| ⑬ 实例登记 | —                                            | 写入 `agent_instances`（观测态 `unknown`）                                                    | —                                                                |

**响应**（`RegisterResponse`）：

| 字段                                                                           | 含义                                                      |
| ------------------------------------------------------------------------------ | --------------------------------------------------------- |
| `agent_id` / `version_id` / `deployment_id` / `instance_id` / `environment_id` | 本次创建（或复用）的资源 ID                               |
| `status`                                                                       | `registering` 或 `enabled`                                |
| `credential`                                                                   | 入向 Agent Key 明文，**仅本次返回，永不重复下发**（C-69） |
| `idempotent`                                                                   | `true` 表示本次为幂等命中，未创建新资源                   |

**字段流转总览**：

| Manifest 段                       | 落到哪张表                                |
| --------------------------------- | ----------------------------------------- |
| `agent.*`                         | `agents`（目录条目，租户级）              |
| `agent.version` + Manifest 全文   | `agent_versions`（不可变快照）            |
| `capabilities[]`                  | `capabilities`（派生索引，可重建）        |
| `runtime.*` / `resources.*`       | `agent_deployments`（期望态 + 路由配置）  |
| `health.*` / `runtime.timeout_ms` | `agent_instances.runtime`（运行时快照）   |
| `dependencies[]`                  | `agent_dependencies`（`business_dep` 边） |
| `project.environment`             | `environments`（按名 upsert 解析为 id）   |

---

## 14. 样例语料

完整语料见 [样例说明](./samples/README.md)：

| 目录                                                                                                 | 含义                                                                     |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [`samples/agent-manifest/valid/`](./samples/agent-manifest/valid/)                                   | 必须通过 JSON Schema 校验的合法样例                                      |
| [`samples/agent-manifest/invalid/`](./samples/agent-manifest/invalid/)                               | 必须被 JSON Schema 拒绝的结构错误样例                                    |
| [`samples/agent-manifest/invalid-platform-rules/`](./samples/agent-manifest/invalid-platform-rules/) | **结构合法但违反平台规则**的样例（JSON Schema 不校验，由平台校验器拒绝） |

一键校验：

```bash
python docs/contracts/verify-contracts.py --samples
```
