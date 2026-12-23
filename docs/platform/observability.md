# 观测性规范

> 智能体日志与指标**直连**上报（OTel Collector / Loki、Prometheus remote-write），平台只负责**查询、鉴权与配额**，不新增任何写入接口。

**真源状态**：本文档是**平台指标目录、平台能力名语义、观测属性字典与基数治理规则**的唯一真源。`agent-manifest.schema.json` 的 `observability` 段只定义**声明位**的 JSON 结构，其运行时语义以本文档为准；`database-ddl.sql` 定义 `call_records` 的落库字段。

## 相关

- [术语表与命名约定](../glossary.md) —— ID 前缀、状态枚举、平台能力名的唯一真源
- [冲突裁决台账](../conflict-ledger.md) —— C-29 / C-30 / C-57 / C-60 的裁决与落点
- [错误码真源](../contracts/error-codes.yaml) —— `10006` / `40007` 等限流与配额码
- [平台 API 契约](../contracts/openapi.yaml) —— `getAgentMetrics` / `getAgentLogs` / `listCalls` / `getCallTrace`
- [智能体注册清单 Schema](../contracts/agent-manifest.schema.json) —— `observability` 声明位
- [数据库 DDL](../data/database-ddl.sql) —— `call_records` 表结构与索引
- [告警规则与实例](./alert-rules.md) —— 平台能力名在告警引擎中的 PromQL 语义
- [审计事件](./audit-events.md) —— 观测数据与审计数据的边界

---

## 1. 职责边界（C-57）

| 关注点     | 智能体侧                                       | 平台侧                                                              |
| ---------- | ---------------------------------------------- | ------------------------------------------------------------------- |
| 日志采集   | 直连 OTel Collector / Loki                     | **只查询**（`getAgentLogs`），不提供写入接口                        |
| 指标采集   | 直连 Prometheus remote-write                   | **只查询**（`getAgentMetrics`），经 `metric_query` 服务注入租户过滤 |
| 链路       | 上报 span 到平台 OTLP 端点并回传 `traceparent` | 承载 `traceparent` 的**唯一权威**语义，聚合展示 `getCallTrace`      |
| 调用流水   | —                                              | 落 `call_records`（控制面事实，非采样指标）                         |
| 鉴权与配额 | —                                              | 平台负责（`10006` 速率 / `40007` 配额）                             |

**规则 O-01**：平台**不得**新增日志或指标的写入型 API。任何"让智能体把日志 POST 给平台"的设计一律驳回。

**规则 O-02**：平台的观测数据分两类，互不混用：

- **采样类**（日志 / 指标 / span）：在时序与日志后端保存，受保留期约束，可近似丢失。
- **流水类**（`call_records` / `tasks` / `audit_events`）：在 PostgreSQL 保存，是业务事实，受事务与审计约束。

---

## 2. 上报链路

```mermaid
flowchart LR
  A[智能体进程] -->|OTLP gRPC/HTTP| B[OTel Collector]
  A -->|Prometheus remote-write| P[Prometheus]
  A -->|POST /v1/agents/{agent_id}/heartbeat| H[平台注册服务]
  C[调用方] -->|traceparent| A
  B --> L[Loki]
  B --> T[Trace 后端]
  P --> Q[平台 metric_query 服务]
  L --> Q2[平台日志查询服务]
  Q -->|强制注入 tenant_id 白名单| U[控制台 / 开放 API]
  Q2 -->|按 tenant 过滤 + 脱敏| U
  H --> D[(call_records / agent_instances)]
```

**规则 O-03**：W3C `traceparent` 是链路传播的**唯一权威**。平台不依赖 `X-Platform-Trace-Id` 参与链路判断，该头仅为镜像头。

**规则 O-04**：`trace_id` 格式为 `tr_<26位ULID>`；`request_id` 格式为 `req_<26位ULID>`。二者均由平台生成，回传调用方排障。

**规则 O-05**：SSE（流式调用）**所有事件**（`start` / `delta` / `ping` / `error` / `end`）都必须携带 `trace_id` 与 `span_id`；`delta` 额外要求 `seq` 单调递增。

**规则 O-03a**（**链路不得落进日志存储**）：Loki 是**日志**的存储，`getAgentLogs` 的选择器
按身份三元组匹配；span 携带**同一套**三元组，一旦被写进 Loki 就会**混进日志结果**——
`total` 被撑大、span 行没有 `agentvisor.level`（O-12a）、span 正文还会白跑一遍日志脱敏管线。
因此链路的后端**必须**与日志后端**分开**；在平台 trace 后端就位之前（M3-7 未闭合），
本地 Collector 的 `traces` 管道**故意不接**——此时 OTLP 的 `/v1/traces` 路由**不注册**，
上报方拿到**明确的 404**，而不是"收下了其实丢在半路"，更不是伪装成日志存下来。
采集配置见 `deploy/compose/otel-collector-config.yaml` 的同名注释。

---

## 3. Manifest `observability` 声明位

Manifest 必填段 `observability` 含三个布尔声明位与一个可选端点：

| 字段                | 类型            | 语义                                                                          |
| ------------------- | --------------- | ----------------------------------------------------------------------------- |
| `log_report`        | boolean（必填） | `true` = 智能体**有义务**通过 OTel Collector / Loki 直连上报日志              |
| `metrics_report`    | boolean（必填） | `true` = 智能体**有义务**通过 Prometheus remote-write 直连上报指标            |
| `trace_propagation` | boolean（必填） | `true` = 智能体**有义务**把内部 span 上报到平台 OTLP 端点并回传 `traceparent` |
| `otel_endpoint`     | string（可选）  | OTLP 上报端点；留空则使用平台下发的默认值                                     |

**规则 O-06（声明位 ≠ 接收开关）**：这三个布尔位表达**智能体的义务**，**不是**平台的接收开关。

- 置 `true` 但未直连上报 → 平台**不会**因此报错，也不会代为接收；表现为该智能体在指标查询中"无数据"。
- 置 `false` 但实际直连上报 → 平台**照常接收并查询**；平台不因声明与实际不符而阻断流量。
- 平台**不因**这三个字段做任何写接口路由决策；平台侧唯一可执行的约束是 `otel_endpoint` 的取值格式校验（`^https?://`）。

**规则 O-07**：`otel_endpoint` 缺省时使用平台下发的默认值；平台默认值由部署配置提供，不落在 `agent_versions.manifest` 内，因此不参与 `manifest_hash` 的语义漂移。

---

## 4. 平台指标目录

对外可查询的指标名**唯一来源**为 `openapi.yaml` 的 `getAgentMetrics` 枚举，共 8 个：

| 指标名                   | 类型      | 语义                       | 落地来源                                   |
| ------------------------ | --------- | -------------------------- | ------------------------------------------ |
| `agent_call_total`       | counter   | 调用总次数                 | remote-write 直连                          |
| `agent_call_duration_ms` | histogram | 调用耗时分布               | remote-write 直连                          |
| `agent_errors_total`     | counter   | 按 `result` 分类的失败次数 | remote-write 直连                          |
| `agent_inflight`         | gauge     | 在途并发数                 | remote-write；心跳 `metrics.inflight` 同义 |
| `agent_qps`              | gauge     | 当前 QPS                   | remote-write；心跳 `metrics.qps` 同义      |
| `agent_online`           | gauge     | 在线标志（1/0）            | 平台侧派生，落 `agent_instances` 观测态    |
| `task_total`             | counter   | 异步任务总数               | 平台侧派生，落 `tasks`                     |
| `task_duration_ms`       | histogram | 异步任务耗时分布           | 平台侧派生，落 `tasks`                     |

**规则 O-08**：任何**不在**该枚举内的指标名一律不对外暴露；新增指标名必须同时修改 `openapi.yaml` 与本文档，并走契约冻结流程。

**规则 O-09**：心跳请求内嵌的 `memory_mb` / `queue_depth` 属于**实例运行时事实**（落 `agent_instances.runtime` / `resources`），**不属于**平台指标目录，不通过 `getAgentMetrics` 暴露。

> **§4 与 §4.1 已被机器校验**：门禁脚本 `tools/contract-check/check_metric_catalog.py`
> （MC-1~MC-7）把「代码里的指标目录」`apps/api/src/domain/observability/metric-catalog.ts`、
> 「契约面」`openapi.yaml` 的 `getAgentMetrics` 枚举与「本文档」§4 / §4.1
> **三方双向**逐字比对——指标名、量纲类型、逐指标的标签集，
> 并守住「高基数标签 0 命中」与 `step_sec` 的下界与缺省值。
> 闭集的坏处和好处是同一个：**它一旦漂移，没有人会立刻发现**——
> 多一个指标名就多暴露一个没人审过的数据面，少一个则让前端拿到一个永远返回空的指标，
> 而「永远为空」看起来和「这个智能体确实没有调用」一模一样。

### 4.1 指标标签集（闭集）

| 指标                     | 标签集（全集）                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| `agent_call_total`       | `tenant_id`, `project_id`, `environment_id`, `agent_id`, `capability`, `call_kind`, `result` |
| `agent_call_duration_ms` | `tenant_id`, `project_id`, `environment_id`, `agent_id`, `capability`, `call_kind`           |
| `agent_errors_total`     | `tenant_id`, `project_id`, `environment_id`, `agent_id`, `capability`, `call_kind`, `result` |
| `agent_inflight`         | `tenant_id`, `project_id`, `environment_id`, `agent_id`                                      |
| `agent_qps`              | `tenant_id`, `project_id`, `environment_id`, `agent_id`                                      |
| `agent_online`           | `tenant_id`, `project_id`, `environment_id`, `agent_id`                                      |
| `task_total`             | `tenant_id`, `project_id`, `environment_id`, `agent_id`, `status`                            |
| `task_duration_ms`       | `tenant_id`, `project_id`, `environment_id`, `agent_id`                                      |

**规则 O-10**：标签集是**闭集**。新增标签必须走契约变更；禁止在既有指标上追加标签。

**规则 O-10a**（**直方图类指标对外是 p99，不是原始桶**）：
`agent_call_duration_ms` 与 `task_duration_ms` 是 histogram 量纲，
但 `getAgentMetrics` 返回的是 **`histogram_quantile(0.99, …)` 的结果**，**不带** `le` 标签。
两个理由：
① 原始桶带 `le`，会**破坏标签闭集**（O-10）；
② p99 与平台自身的 `p99_latency_ms` 能力**语义一致**——
C-29 要求「同名语义在所有租户里是同一套」，对外给原始桶会让调用方自己算 p99，
而不同调用方的分位数算法不一定相同。

---

## 5. 观测属性字典

属性（attribute）用于 span 与日志行，不用于指标标签。

| 属性名                      | 出现位置   | 类型   | 高基数                                              | 保留期 |
| --------------------------- | ---------- | ------ | --------------------------------------------------- | ------ |
| `agentvisor.tenant_id`      | span / log | string | 否                                                  | 随载体 |
| `agentvisor.project_id`     | span / log | string | 否                                                  | 随载体 |
| `agentvisor.environment_id` | span / log | string | 否                                                  | 随载体 |
| `agentvisor.agent_id`       | span / log | string | 否                                                  | 随载体 |
| `agentvisor.capability`     | span / log | string | 否（受 Manifest 白名单约束）                        | 随载体 |
| `agentvisor.level`          | log        | string | 否（**闭集**：`debug` / `info` / `warn` / `error`） | 随载体 |
| `agentvisor.event`          | log        | string | 否（事件名，建议 `域.动作`）                        | 随载体 |
| `agentvisor.call_kind`      | span / log | string | 否                                                  | 随载体 |
| `agentvisor.result`         | span / log | string | 否                                                  | 随载体 |
| `agentvisor.biz_code`       | span / log | int    | 否                                                  | 随载体 |
| `agentvisor.deployment_id`  | span / log | string | 否                                                  | 随载体 |
| `agentvisor.version_id`     | span / log | string | 否                                                  | 随载体 |
| `agentvisor.hit_weight`     | span       | int    | 否                                                  | 随载体 |
| `agentvisor.trace_id`       | span / log | string | **是**                                              | 随载体 |
| `agentvisor.span_id`        | span / log | string | **是**                                              | 随载体 |
| `agentvisor.request_id`     | log        | string | **是**                                              | 随载体 |
| `agentvisor.user_agent`     | log        | string | 否                                                  | 随载体 |
| `agentvisor.ip`             | log        | string | 否                                                  | 随载体 |
| `agentvisor.error_message`  | log        | string | 否                                                  | 随载体 |

**规则 O-11**：标记"高基数"的属性（`trace_id` / `span_id` / `request_id`）**禁止**作为 Prometheus 标签——它们只允许出现在 span / 日志属性上。

**规则 O-12**：`capability` 属性值必须来自该智能体版本 Manifest 已声明的能力集合；平台在日志查询侧做白名单裁剪，未声明值降级为 `unknown`。

### 5.0 属性名的写法（两条硬约束）

**① 必须带 `agentvisor.` 前缀。**

不带前缀会和 OTel 的**原生字段**撞车：Loki 把 OTLP 的原生 `traceId` 写成
`trace_id` 这个结构化元数据键，**同名属性会被原生值覆盖**（实测：同时发
`traceId=abc…` 与 `trace_id=tr_…` 时，落库只剩原生值）。而 OTel 原生 trace id
是 W3C 的 32 位十六进制，与平台自己的 `tr_<ULID26>`（C-19）**不是同一个东西**——
撞车等于把平台链路 ID 弄丢。

所以：平台的链路标识一律用 `agentvisor.trace_id` / `agentvisor.span_id` /
`agentvisor.request_id`，**不写**裸 `trace_id`。

**② 点号会被规范化成下划线。**

Loki 按 Prometheus 的标签名规范把 `.` 换成 `_`：

| 规范属性名              | Loki 侧实际键名         | 位置         |
| ----------------------- | ----------------------- | ------------ |
| `agentvisor.tenant_id`  | `agentvisor_tenant_id`  | **索引标签** |
| `agentvisor.project_id` | `agentvisor_project_id` | **索引标签** |
| `agentvisor.agent_id`   | `agentvisor_agent_id`   | **索引标签** |
| `service.name`          | `service_name`          | **索引标签** |
| `agentvisor.level`      | `agentvisor_level`      | 结构化元数据 |
| `agentvisor.event`      | `agentvisor_event`      | 结构化元数据 |
| `agentvisor.trace_id`   | `agentvisor_trace_id`   | 结构化元数据 |
| `agentvisor.span_id`    | `agentvisor_span_id`    | 结构化元数据 |
| `agentvisor.request_id` | `agentvisor_request_id` | 结构化元数据 |
| `agentvisor.capability` | `agentvisor_capability` | 结构化元数据 |

**索引标签闭集 = 4 个**（ADR-0011 §3 决策 7）：其余属性一律进结构化元数据，
否则 stream 基数会随属性维度爆炸。

**规则 O-12a**：日志的**级别**取 `agentvisor.level`（智能体**显式声明**的闭集四值），
**不取** Loki 的 `detected_level`。`detected_level` 是 Loki **自己**从记录里推断的
字段，实测优先级是「记录里的 `level` 属性 > **正文里的 level 关键词** > severity」——
于是 `"handled error response"` 这样一条正常日志会被判成 `error`。那是**后端的
猜测**，不是智能体的声明。

未声明 `agentvisor.level` 的日志**不显示级别徽标**，并且不进入按级别过滤的视图——
这是**已知边界**，不是"平台把它当成 info"。

### 5.1 保留期

保留期默认值来自 `platform_settings` 的 `retention.default`：

| 数据           | 键                  | 默认保留期 |
| -------------- | ------------------- | ---------- |
| 调用记录       | `call_records_days` | 30 天      |
| 审计事件       | `audit_events_days` | 365 天     |
| 异步任务       | `tasks_days`        | 7 天       |
| 事件（outbox） | `events_days`       | 30 天      |
| 日志           | `logs_days`         | 14 天      |
| 链路           | `traces_days`       | 14 天      |

**规则 O-13**：日志与链路保留期**不得超过**调用记录保留期，否则会出现"链路存在但调用记录已过期"的悬空视图；控制台对悬空 trace 显示"流水已过期"。

---

## 6. 基数治理规则

| 编号 | 规则                                                                                                                               |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------- |
| O-14 | 指标标签值只允许来自平台闭集标签（§4.1）；**禁止**把用户输入、错误消息、URL 路径、原始请求体作为标签值                             |
| O-15 | `trace_id` / `span_id` / `request_id` / `user_id` / `email` / `IP` 一律不得作为指标标签                                            |
| O-16 | `capability` 标签值域为 Manifest 声明集（单版本 ≤ 50 项），由平台在写入前校验                                                      |
| O-17 | `agent_id` 标签值域为 `agt_` 前缀 ID，随租户智能体数量增长；平台按租户分片存储，单租户 series 上限由平台配额控制，超限触发 `40007` |
| O-18 | 单租户单指标的 series 数上限（基数预算）由平台侧配置承载，超限时**拒绝新的标签组合**并告警，而不是静默丢弃                         |
| O-19 | 直连上报的时序数据在进入长期存储前必须经过 `metric_query` 的同一套标签白名单校验（防止智能体私自引入未登记标签）                   |
| O-20 | 基数问题一律用"减少标签维度"解决，禁止用"提高保留期"或"提高存储配额"掩盖                                                           |

---

## 7. SLA 口径（C-60）

`call_records.call_kind` ∈ `{invoke, stream, async, debug, orchestration}`：

| `call_kind`     | 计入 SLA 指标 | 说明                                 |
| --------------- | ------------- | ------------------------------------ |
| `invoke`        | 是            | 同步调用                             |
| `stream`        | 是            | 流式调用                             |
| `async`         | 是            | 异步任务                             |
| `orchestration` | 是            | 编排节点调用                         |
| `debug`         | **否**        | 独立 label，不计入错误率与时延分位数 |

**规则 O-21**：`call_kind='debug'` 的记录仍写 `call_records`（可追溯），但在 `error_rate` / `p99_latency_ms` 的聚合中**必须**以 `call_kind!="debug"` 排除。

**规则 O-22**：非 `dev` / `test` 环境调用 debug 接口返回 `40005 ENV_FORBIDDEN`。

### 7.1 `call_records` 支撑的关键字段

| 字段                                        | 用途                                                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `tenant_id`                                 | 多租户聚合与隔离（C-22）                                                                        |
| `version_id`                                | 按版本拆分指标（灰度期对比）                                                                    |
| `hit_weight`                                | 记录本次命中的灰度权重（C-21）                                                                  |
| `biz_code`                                  | 业务错误码统计                                                                                  |
| `http_status`                               | 传输层失败归类                                                                                  |
| `duration_ms`                               | 时延分位数计算                                                                                  |
| `caller_id`                                 | 调用方维度分析；`invoker` 角色强制 `caller_id = ctx.subject` 过滤                               |
| `deployment_id` / `agent_id` / `capability` | 目标维度分析                                                                                    |
| `result`                                    | 失败归类：`success` / `biz_error` / `timeout` / `rejected` / `adapter_error` / `platform_error` |

---

## 8. 查询与租户隔离（C-30）

**规则 O-23**：对外的指标查询**只**通过平台 `metric_query` 服务完成，**不得**把 Prometheus 的查询端点直接暴露给租户。

`metric_query` 服务的强制行为：

| 编号 | 行为                                                                                  |
| ---- | ------------------------------------------------------------------------------------- |
| O-24 | 每次查询**强制注入** `tenant_id` 白名单过滤（按 `ctx.tenant_id` 生成 label 匹配子句） |
| O-25 | 只接受 `getAgentMetrics` 枚举内的指标名；其他名称直接 `10001`                         |
| O-26 | 查询的时间范围与 `step_sec` 由平台限幅（`step_sec` ≥ 10，默认 60），防止全量扫描      |
| O-27 | 跨租户标签值在查询结果中被剔除，而不是仅靠上游 RLS                                    |
| O-28 | 查询行为本身计入配额，超限返回 `40007`                                                |

**规则 O-29**：日志查询（`getAgentLogs`）返回内容必须已按脱敏规则处理；脱敏规则见 `security/data-retention-and-masking.md`。

### 8.1 日志查询（`getAgentLogs`）

日志与指标走的是**两套后端、两套查询面**：指标走 Prometheus + PromQL，
日志走 Loki + LogQL。但**对外的隔离纪律完全一样**（O-23 / O-24 / O-27）。

| 编号 | 行为                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------- |
| O-33 | 日志查询同样**计入配额**（与指标查询一致，O-28），超限返回 `40007`                             |
| O-34 | 对外只通过 `getAgentLogs` 端点查询，**不得**把 Loki 的查询端点直接暴露给租户                   |
| O-35 | 每次查询**强制注入** `tenant_id` / `project_id` / `agent_id` 三个索引标签匹配（按 `ctx` 生成） |
| O-36 | 过滤条件（级别 / `trace_id`）一律走 LogQL **管道**语法；结构化元数据**不能**写进 `{…}` 选择器  |
| O-37 | 结果侧**再剔一次**：标签缺失或与 `ctx` 不符的条目**整条丢弃**（纵深防御）                      |
| O-38 | 能力值不在该智能体已声明的能力集合内 → 降级为 `unknown`（O-12 的日志侧实现）                   |
| O-39 | 脱敏在**映射成出参之前**完成——平台返回的每一条内容都已经是脱敏后的                             |

#### 8.1.1 为什么过滤条件必须走管道

Loki 里只有 **stream label（索引标签）** 能写进 `{…}` 选择器；平台关心的
`level` / `trace_id` / `event` 全都是**结构化元数据**。

实测：把结构化元数据写进选择器（如 `{agentvisor_level="info"}`）会**匹配不到
任何 stream**（返回 0 条），而不是"匹配到 0 条日志"——两者的区别是**静默的空结果**，
排障时最难查的那一类。

正确写法是管道：`{…} | agentvisor_level="info"`。

#### 8.1.2 为什么隔离要**两段**

第一段（O-35 注入）保证的是"我**请求**的是我的数据"；但**后端返回什么**是后端
说了算。只要后端有**任何一条路径**（多租户共用实例、标签写错、缓存串了）返回了
别人的数据，注入就形同虚设——而这类问题在只测注入的单测里是**绿的**。

所以 O-37 的结果侧剔除是第二段防线：第一段降低出事的概率，第二段让出事也不至于
变成数据泄露。

#### 8.1.3 分页是怎么做的（以及它的边界）

Loki 的区间查询**只有 `limit`，没有 offset**——它给的是"最新的 N 条"。而平台对外是
**offset 分页**（C-17）。所以平台的做法是：

1. 取回 `page × page_size + 1` 条（多一条用来判断还有没有下一页）；
2. 在内存里按时间**全局**倒序排序（不是按 stream 分组——否则"最新一条"可能不是
   最新那条），时间相同时按服务名与正文做**确定性 tiebreak**；
3. 按 offset 切窗；
4. `total` 另发一次 `count_over_time` 计数查询。

**已知边界**：翻页深度受后端 `limit` 上限约束（`LOKI_QUERY_MAX_LIMIT`，默认 1000）。
超出该深度的翻页会返回**空页**而不是报错——这是 offset 分页叠加"只有 limit"的后端
所固有的形状，写在这里而不是假装它不存在。

---

## 9. 平台能力名与指标的关系

平台能力名（告警用）共 7 个，定义见 [术语表 §11](../glossary.md)：
`error_rate` / `p99_latency_ms` / `qps` / `heartbeat_lost` / `offline_duration_sec` / `inflight` / `task_fail_rate`。

能力名**不是**指标名——它是对指标做**确定性聚合与阈值比较**后的判定语义。映射关系：

| 能力名                 | 由哪些平台指标派生                        |
| ---------------------- | ----------------------------------------- |
| `error_rate`           | `agent_errors_total` / `agent_call_total` |
| `p99_latency_ms`       | `agent_call_duration_ms`                  |
| `qps`                  | `agent_call_total`                        |
| `inflight`             | `agent_inflight`                          |
| `heartbeat_lost`       | `agent_online`                            |
| `offline_duration_sec` | `agent_online`                            |
| `task_fail_rate`       | `task_total`                              |

**规则 O-30**：每个能力名在告警引擎中**只有一套** PromQL 语义，由平台预置并写入 `alert_rules.expr`，用户不可自定义。详见 [告警规则](./alert-rules.md)。

**规则 O-31**：`error_rate` 与 `p99_latency_ms` 的聚合**必须**排除 `call_kind='debug'`（与 §7 一致）。

---

## 10. 保留期与归档的观测侧约束

| 编号 | 规则                                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------------------- |
| O-32 | 采样类数据的保留期以 `platform_settings.retention.default` 为准，平台管理员可按租户下调，**不可上调超过平台上限**    |
| O-40 | 日志与链路在保留期到期后从后端删除；调用记录与审计事件到期后走归档（见 [数据模型说明](../data/data-model-notes.md)） |
| O-41 | 归档数据不得被 `getCallTrace` / `getAgentMetrics` / `getAgentLogs` 返回；接口返回"已归档"标记而不是空数组            |

---

## 11. 落地检查清单

- [ ] Manifest 的 `observability` 三位声明齐备（`log_report` / `metrics_report` / `trace_propagation`）。
- [ ] 智能体侧直连 OTel Collector / Loki 与 Prometheus remote-write，**不**向平台发日志/指标写请求。
- [ ] 智能体内部 span 上报到平台 OTLP 端点，并原样回传入站 `traceparent`。
- [ ] SSE 每个事件都带 `trace_id` + `span_id`。
- [ ] 指标标签集严格等于 §4.1 的闭集，无高基数属性混入。
- [ ] `call_kind='debug'` 的记录在 SLA 聚合中被排除。
- [ ] 指标查询只经 `metric_query`，租户过滤由服务端注入而非调用方传入。
- [ ] 日志查询只经 `getAgentLogs`；选择器强制注入租户 / 项目 / 智能体三个索引标签。
- [ ] 过滤条件走 LogQL 管道语法（`{…} | agentvisor_level="…"`），不写进 `{…}` 选择器。
- [ ] 结果侧再剔一次：标签缺失或与 `ctx` 不符的条目整条丢弃。
- [ ] 日志级别取 `agentvisor.level`，不取 Loki 的 `detected_level`。
- [ ] 日志正文与属性在**出参前**已脱敏（`LOG_REDACT_FIELDS` + `secret_ref` 部分打码）。
