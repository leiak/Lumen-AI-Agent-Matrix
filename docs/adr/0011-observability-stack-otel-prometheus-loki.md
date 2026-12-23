# ADR-0011：可观测栈采用 OpenTelemetry + Prometheus + Loki

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：ADR-0004、ADR-0009、ADR-0010、ADR-0012、[冲突裁决台账](../conflict-ledger.md)、[术语表](../glossary.md)、[Manifest Schema](../contracts/agent-manifest.schema.json)、[OpenAPI](../contracts/openapi.yaml)、[DDL](../data/database-ddl.sql)、[可视化选型（归档）](../_archive/keshihua.md)

## 背景

AgentVisor 是智能体管理平台，它自己不是智能体（见 ADR-0014），但它必须回答三个运维问题：**某个智能体现在好不好、刚才那次调用为什么慢、上一次故障到底影响面多大**。这三个问题分别对应指标、日志、链路三类信号，三者必须在同一套标识体系下才能关联起来。

旧文档在可观测上的问题不是"没提"，而是"提了但互相冲突，且没有落到可执行的地方"：

- `docs/_archive/keshihua.md` §3 给出的是**选型建议**而非决策："日志/调用链 Loki/ELK + OpenTelemetry"、"指标存储 Prometheus / VictoriaMetrics"；§3 的表格里同时出现 Kafka / NATS / Redis Stream 三种事件总线候选，没有任何一条被裁决。同一份文档另一处又写 "BFF 聚合层 NestJS（或 Go）"，说明当时确实处在"什么都还没定"的状态。
- `docs/_archive/luodijianyi.md` 阶段 2 把 "Trace：OTel 接入，调用链存储"、"日志采集：结构化日志 + 脱敏" 列为交付物，并在风险栏写 "日志脱敏遗漏 → 上线前做脱敏规则评审"，但没有规定日志与指标**从哪来、经过谁、存到哪**。

这三类信号在本次契约收敛中直接引发了四条冲突，且都已裁决：

| 冲突     | 冲突内容                          | 裁决要点                                                                                                                                                                              |
| -------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **C-09** | `trace_id` 格式二义、贯穿链不闭合 | 统一 `tr_<ULID26>`；**W3C `traceparent` 为唯一权威**，`X-Platform-Trace-Id` 降为镜像头；SSE **所有事件**带 trace_id + span_id；编排内以 `traceparent` 续接 workflow span              |
| **C-30** | 指标标签跨租户可读                | 对外指标走平台 `metric_query` 服务**强制注入 tenant 过滤**；Prometheus 仅作内部源，**不直接暴露**                                                                                     |
| **C-57** | 日志/指标上报义务无接口           | **走直连**（OTel OTLP + Prometheus remote-write），平台只管查询与鉴权配额，**不新增写接口**；Manifest 中 `observability.log_report / metrics_report / trace_propagation` 为**声明位** |
| **C-60** | debug 调用污染 SLA 指标           | 写 `call_records` 但打标 `call_kind='debug'`，指标用独立 label；非 dev/test 环境调用返回 `40005 ENV_FORBIDDEN`                                                                        |

另外 **C-29** 已经裁定"每个能力在告警引擎中有**唯一 PromQL 语义**，`alert_rules.expr` 由平台预置、用户不可自定义"——这意味着告警层天然需要一个确定的 PromQL 表达式集合，等于反向要求指标存储必须是有稳定标签语义的时序库。

已经存在的硬约束（不可回头改）：

1. **Manifest 的 `observability` 段是必填的**（`agent-manifest.schema.json` 的 `required` 列表包含 `observability`），且三个布尔位有明确语义：`log_report=true` 时"智能体必须通过 OTel Collector / Loki 直连上报日志，**不经平台 API**"；`metrics_report=true` 时"必须通过 Prometheus remote-write 直连上报指标"；`trace_propagation=true` 时"必须把内部 span 上报到平台 OTel OTLP 端点，并回传 traceparent"。`otel_endpoint` 留空则使用平台下发的默认值。
2. **平台侧查询端点已经定稿**，且被明确写成"不直接暴露 Prometheus 查询"：`GET /v1/projects/{project_id}/agents/{agent_id}/metrics` 的描述是"走平台 `metric_query` 服务，**强制注入 tenant_id 白名单过滤**，不直接暴露 Prometheus 查询"；`GET /v1/projects/{project_id}/agents/{agent_id}/logs` 的描述是"智能体日志由 OTel Collector / Loki 直连上报，平台只提供查询"；`GET /v1/calls/{trace_id}` 按 trace_id 返回 `CallTrace`（spans 数组含 span_id / parent_span_id / name / service / agent_id / capability / start_time / duration_ms / status / attributes）。
3. **指标名是白名单**：`getAgentMetrics` 的 `metric` 查询参数 `required: true`，枚举固定为 8 个 —— `agent_call_total`、`agent_call_duration_ms`、`agent_errors_total`、`agent_inflight`、`agent_qps`、`agent_online`、`task_total`、`task_duration_ms`。
4. **告警能力名是另一套固定 7 个**（`glossary.md` §11）：`error_rate` / `p99_latency_ms` / `qps` / `heartbeat_lost` / `offline_duration_sec` / `inflight` / `task_fail_rate`。DDL 中 `alert_rules.metric` 的 CHECK 约束正是这 7 个值。这与上面的 8 个原始指标名不是同一套——**能力名是对原始指标的加工语义**，两者必须有一张确定的映射表，不能混用。
5. **保留期已有默认值落点**：DDL 的 `platform_settings` 种子中 `retention.default` = `{"call_records_days":30,"audit_events_days":365,"tasks_days":7,"events_days":30,"logs_days":14,"traces_days":14}`。日志 14 天、链路 14 天是本 ADR 必须尊重的既定数字。
6. **没有 `users` 表**（C-46：外部 IdP 负责用户，平台不建 users 表），因此可观测数据里的"人"维度只能存 OIDC `sub` 或 `actor_id`，不能引用平台用户表。
7. **多租户隔离是兜底式的**（C-10）：RLS 保护的是**平台自己的 PostgreSQL 表**，对 Prometheus 与 Loki 这类**外部存储无效**。可观测数据的租户隔离必须在**查询侧**单独实现——这是本 ADR 与 ADR-0009 分工的边界。

三类信号与存储的最终对应关系如下，本 ADR 把它作为后续所有可观测相关改动的对照表：

| 信号     | 采集通道                | 存储                      | 平台是否提供写接口                       | 平台查询端点                                              | 保留期来源                                 |
| -------- | ----------------------- | ------------------------- | ---------------------------------------- | --------------------------------------------------------- | ------------------------------------------ |
| 指标     | Prometheus remote-write | Prometheus                | 否                                       | `GET /v1/projects/{project_id}/agents/{agent_id}/metrics` | `retention.default`                        |
| 日志     | OTel Collector → Loki   | Loki                      | 否                                       | `GET /v1/projects/{project_id}/agents/{agent_id}/logs`    | `retention.default.logs_days` = 14         |
| 链路     | OTLP → OTel Collector   | 平台 trace 后端           | 否（`traceparent` 是传播头，不是写接口） | `GET /v1/calls/{trace_id}`                                | `retention.default.traces_days` = 14       |
| 调用摘要 | 平台自身写入            | PostgreSQL `call_records` | 是（平台内部写）                         | `GET /v1/projects/{project_id}/calls`                     | `retention.default.call_records_days` = 30 |

## 决策

我们采用 **OpenTelemetry（链路）+ Prometheus（指标）+ Loki（日志）** 的三件套，并按下列规则固化。

### 1. 链路：OTel 采集，`traceparent` 唯一权威

- 平台与智能体侧的链路一律使用 W3C Trace Context：入站请求若携带 `traceparent` 则沿用，缺失则由平台生成并**回写** `traceparent`。
- 平台自身的 `trace_id` 格式固定为 `tr_<26位ULID>`（`response-envelope.schema.json` 的 `envelope.trace_id` 正则 `^tr_[0-9A-HJKMNP-TV-Z]{26}$`），`request_id` 固定为 `req_<26位ULID>`。
- 响应头固定返回 `X-Trace-Id` 与 `X-Request-Id`，二者与响应体中的 `trace_id` / `request_id` 一致（`openapi.yaml` 的 `components.headers` 明确如此定义），因此排障时从任意一侧拿到的标识都指向同一次请求。
- `X-Platform-Trace-Id` 仅作为**镜像头**存在，用于兼容既有调用方日志打印，**不得**用于任何关联、查询或去重逻辑；链路关联一律走 `traceparent`。
- SSE 的**所有**事件类型（`start` / `delta` / `ping` / `error` / `end`）都必须携带 `trace_id` 与 `span_id`（`SseMessage` schema 的 `data` 中这两个字段是必填存在的），不允许只有部分事件带。
- 流式事件序列本身受契约约束：`start` 开头、`delta` / `ping` 居中、`end` 或 `error` 结尾，序号单调递增；违规由 `30015 STREAM_PROTOCOL_VIOLATION` 判定（HTTP 502）。可观测栈据此可以从事件序列判断"流式链路是否完整"。
- 编排内的节点调用以 `traceparent` 续接 workflow span（见 ADR-0004），使一次编排执行在链路视图里是**一棵 span 树**而不是 N 条散链。

### 2. 指标：Prometheus 作内部源，对外只暴露平台 `metric_query` 服务

- Prometheus 集群**不对外暴露**，仅供平台内部查询服务读取。
- 对外指标查询统一走 `GET /v1/projects/{project_id}/agents/{agent_id}/metrics`，由 `metric_query` 服务在生成 PromQL 时**强制注入 tenant_id 白名单过滤**，调用方无法通过参数构造跨租户查询。
- 查询参数 `metric` 只接受白名单中的 8 个原始指标名；`range_start` / `range_end` 必填，`step_sec` 缺省 60、最小 10。
- 响应统一为 `MetricsResponse`：`series[].metric`、`series[].labels`、`series[].points[].ts/value`，外加 `step_sec`、`range_start`、`range_end`。
- **SLA 指标的 debug 隔离**：`call_kind='debug'` 的调用记录仍然写入 `call_records`（便于排障与审计），但在指标侧使用**独立 label**，不进入 SLA 口径的 `error_rate` / `p99_latency_ms` 计算；非 dev/test 环境的 debug 调用由 API 层直接拒绝并返回 `40005 ENV_FORBIDDEN`。
- **指标查询的时间粒度有下界**：`getAgentMetrics` 的 `step_sec` 最小 10、缺省 60，配合 `range_start` / `range_end` 必填，共同限制单次查询可拉取的原始点数，避免一次查询把 Prometheus 打成全量扫描。
- **查询侧的配额与鉴权由平台负责**：C-57 明确平台"只管查询与鉴权配额"。查询端点复用项目级限流（`platform_settings` 的 `rate_limits.default` 中 `project_qps` 缺省 100）与角色权限点；超出配额返回 `10006 RATE_LIMITED`（短窗口速率）或 `40007 QUOTA_EXCEEDED`（长窗口配额），两者不得混用（C-01 裁决）。

### 3. 日志：Loki 存储，OTel Collector 直连上报

- 智能体日志由 **OTel Collector → Loki** 直连上报，平台**只提供查询**，不提供写入接口。
- 平台日志查询走 `GET /v1/projects/{project_id}/agents/{agent_id}/logs`，支持 `level`（`debug` / `info` / `warn` / `error`）、`trace_id`、`range_start` / `range_end` 过滤，返回 `LogEntry` 列表。
- `LogEntry` 的结构化字段固定为 `timestamp` / `level` / `service` / `trace_id` / `span_id` / `agent_id` / `capability` / `event` / `message`——其中 `trace_id` 与 `span_id` 使日志可与链路直接 join。
- **标签基数受控**：Loki 的 **index label 闭集恰好 4 个**——`service_name` + 身份三元组 `agentvisor_tenant_id` / `agentvisor_project_id` / `agentvisor_agent_id`；`level` / `capability` / `event` / `trace_id` / `span_id` / `request_id` / 用户输入等一律**不进索引**，作为**结构化元数据**随行存储（用管道语法 `| field="value"` 过滤）。**禁止**把 `trace_id`、`request_id`、用户输入等高基数字段作为 label。> **修订 1（2026-12-20）**：本条原先写的是「`service` / `agent_id` / `level` / `capability`」——该名单**漏掉了身份三元组**，而三元组正是决策 7「租户过滤落在**选择器**里」的唯一落点；且 `level` / `capability` 在实际采集配置里是结构化元数据而非 index label。闭集由 Loki 3.1.1 实测确定，详见《修订记录》与 [观测性规范 §5.0](../platform/observability.md#50-属性名的写法两条硬约束)。

### 4. 上报义务：Manifest 声明位，平台不新增写接口

- Manifest 的 `observability.log_report` / `metrics_report` / `trace_propagation` 是**声明位**：为 `true` 即代表智能体承诺按对应通道直连上报；为 `false` 表示该智能体不上报，平台对应查询端点返回空集而非报错。
- 平台**不为日志与指标新增任何写接口**（C-57）。这条决策的直接后果是：平台 PostgreSQL 不承担日志/指标的高基数写入压力，`call_records` 只保留调用级摘要（`duration_ms`、`input_size`、`output_size`、`result`、`biz_code`、`http_status`、`hit_weight`）。
- `otel_endpoint` 留空时使用平台下发的默认值，平台在注册响应中不下发该值，由智能体在拉取配置或读取环境变量时获取。

### 5. 告警：唯一 PromQL 语义

- `alert_rules.expr` 由平台预置、用户不可编辑（DDL 注释「唯一 PromQL 语义（C-29 裁决）」）。
- 7 个能力名到 PromQL 表达式的映射是**一对一且唯一**的：`error_rate`、`p99_latency_ms`、`qps`、`heartbeat_lost`、`offline_duration_sec`、`inflight`、`task_fail_rate`。这 7 个能力名是**对 8 个原始指标名的加工语义**，映射表必须显式维护，不得让用户自由拼 PromQL。
- `alert_rules` 的 `operator` 取值限定为 `gt` / `gte` / `lt` / `lte` / `eq`；`severity` 取值限定为 `info` / `warning` / `critical`；`threshold` 与 `window_sec` 共同决定判定窗口。

### 6. 保留期统一从 `platform_settings` 读取

- 日志与链路的保留期取 `platform_settings` 中 `retention.default` 的 `logs_days`（14）与 `traces_days`（14），调用记录取 `call_records_days`（30），任务取 `tasks_days`（7），事件取 `events_days`（30），审计取 `audit_events_days`（365）。
- 保留期**不硬编码在代码里**，由清理任务读取配置表执行，避免与 DDL 种子值漂移。

### 7. 查询侧租户注入的具体规则

C-30 要求"强制注入 tenant 过滤"，本 ADR 把它落实为以下三条不可绕过的规则：

1. **唯一的 Prometheus 读取方是平台 `metric_query` 服务**。任何其他进程（包括运维脚本）不得直连 Prometheus 查询接口；对平台的暴露形式只有 `getAgentMetrics`。
2. **注入发生在 PromQL 生成之前**，且注入的租户标识取自服务端上下文（`RequestContext` 的租户），**不接受**来自请求参数的 tenant 值——即使用户构造了 `tenant_id` 查询参数也不参与过滤条件的构成。
3. **注入后的表达式若因任何原因为空或退化为全量**，必须拒绝执行并返回错误，而不是放行一个无过滤的查询。这一条是防止"注入失败等于不过滤"这类最危险的实现偏差。

对日志查询同构处理：`getAgentLogs` 的路径中带 `project_id`，服务端由 `project_id` 反查租户后再过滤 Loki 查询条件；`trace_id` 与 `level` 只是过滤维度，不参与租户判定。

## 备选方案

### 方案 A：OpenTelemetry + Prometheus + Loki（选定）

- **优点**：
  - 三类信号各有专长存储：Prometheus 的时序模型与 PromQL 直接服务于 `p99_latency_ms` / `error_rate` / `inflight` 这类滑窗指标；Loki 的"索引标签 + 行内容"模型适合按 `trace_id` 检索的日志；OTel 统一了 SDK、Collector 与后端协议。
  - OTel 是**协议与 SDK 层**的抽象，不是厂商绑定：日志可以走 OTLP → Collector → Loki，链路走 OTLP → Collector → 平台 trace 后端，指标走 Prometheus remote-write，三者共用一套 Collector 配置与一套 SDK 初始化。
  - 与 C-09 天然契合：W3C `traceparent` 本就是 OTel 的传播标准，不需要为平台自造一套链路头。
  - Manifest 的 `observability` 三个声明位可以直接映射到"是否配置 Collector 的对应 pipeline"，不需要额外的协商接口。
  - Loki 对 `trace_id` 的检索成本低于 Elasticsearch 全量索引，而 `LogEntry` 里已经带了 `trace_id` / `span_id`，日志与链路 join 不需要二次扫描。
  - 三套组件都有成熟的私有化部署形态，能覆盖 `docs/_archive/keshihua.md` 已经隐含的内网交付假设。
- **缺点**：
  - 三套系统三套运维面，部署与容量规划的成本高于单体方案。
  - OTel Collector 成为日志/链路的**单点**：Collector 宕机期间上报数据会丢，需要 Collector 自身的部署冗余与持久化队列。
  - Prometheus 与 Loki 都不理解"租户"这个概念，隔离必须由平台查询层自己实现，不能指望存储侧兜底。
  - Loki 的 label 基数一旦失控，索引膨胀不可逆，需要在采集配置评审阶段就卡住，不能等到上线后补救。
  - 三套存储各有各的"查不到就是查不到"语义，跨信号关联（先从指标发现问题、再按 trace_id 查日志、再按 trace_id 查 span）依赖 `trace_id` 格式全链路一致，任何一端偷懒改格式都会让这条排障路径断掉。
- **否决原因**：不否决——这是本 ADR 的选定方案。

### 方案 B：ELK（Elasticsearch + Logstash + Kibana）全家桶，日志/指标/链路一体

- **优点**：
  - 单一集群同时承担日志检索、指标聚合与链路存储，运维组件数量最少。
  - 全文检索能力最强，`message` 里出现任意关键词都能命中，适合"按内容搜日志"的场景。
  - Kibana 的可视化开箱即用，不必额外拼 Grafana。
- **缺点**：
  - 指标聚合在 ES 上成本高：滑窗 `p99` 需要自建聚合或依赖 transform 管道，与 Prometheus 的原生 PromQL 差距明显。
  - 资源占用重。日志与指标混在同一索引里，指标的高频写入会挤压日志的检索资源。
  - 与已冻结的契约冲突：`getAgentMetrics` 的描述明确写"走平台 `metric_query` 服务"，且 `metric` 参数是固定 8 个枚举值——这条路径假定后端是一个**按指标名查询**的模型，而不是让用户对 ES 写 DSL。
  - 智能体侧的"直连上报"只有 OTLP / Prometheus remote-write 两条被裁决的通道，没有 ES 的直连通道；走 ES 需要平台自建 ingest 服务，等于把 C-57 刚裁掉的"平台写接口"又请回来。
- **否决原因**：一体化换来的是指标查询能力下降与写接口回流；本项目的 SLA 指标是硬需求，不能为了组件数牺牲 PromQL。

### 方案 C：云厂商托管的日志 / 指标 / 链路服务

- **优点**：
  - 免运维，容量弹性与跨可用区冗余由厂商负责。
  - 各产品的查询语言（PromQL 兼容层、LogQL 兼容层）通常可直接复用。
- **缺点**：
  - 把可观测数据出到外部服务，与"平台自身可管可控"的产品定位冲突；AgentVisor 的客户往往要求数据不出内网。
  - 计费模型与调用量强绑定，`call_records` / `tasks` 的增长会直接转化为账单项，成本不可控。
  - 厂商锁定使得 C-57 裁决的"直连上报通道"必须依赖厂商特定端点与认证方式，`observability.otel_endpoint` 的语义会从"平台下发 OTLP 端点"退化为"平台下发厂商端点"。
  - 各家托管产品的查询语义不完全一致，"能力名到 PromQL 的唯一映射"（C-29）在托管方案里往往要降级成"能力名到厂商查询语句的映射"，而厂商查询语句不是公开稳定接口，升级即可能破坏告警语义。
- **否决原因**：本平台的部署形态需要支持私有化与内网交付，托管方案无法覆盖该场景。

### 方案 D：自研采集器与自建存储

- **优点**：
  - 采集格式、存储布局、查询接口完全自控，无第三方协议约束。
  - 可以精确针对 AgentVisor 的调用模型优化存储。
- **缺点**：
  - 采集器的正确性、丢数补数、重试、批处理全部要自己实现与验证，成本远超本项目现阶段。
  - 自建存储等于放弃 `traceparent` 这种已被业界广泛实现的传播标准，会重新制造 C-09 那类"链路标识二义"的问题。
  - 自建方案还必须重新实现一套"日志按 trace_id 检索"的能力，而 Loki / Elasticsearch 在这个问题上已有成熟索引结构。
  - 与 C-57 裁决的"直连上报"通道无关——没有标准协议，智能体侧就必须引入 SDK 或平台写接口，接入成本从"小时"退回"天"（对照 `docs/_archive/luodijianyi.md` "SDK 先行"的策略目标）。
- **否决原因**：重复造轮子的成本远高于收益，且与已冻结的接入成本目标冲突。

## 影响与后果

### 正面

- **链路闭环**：C-09 裁决要求的"唯一权威"有了具体载体。`traceparent` 贯穿"平台 → 智能体 → 智能体内部 span → 编排节点 → SSE 事件"，`GET /v1/calls/{trace_id}` 是唯一入口即可看到完整 span 树。
- **租户隔离不落空**：C-30 的"强制注入 tenant 过滤"有了明确落点——`metric_query` 服务是唯一的 Prometheus 读取方，Prometheus 本身不对外。日志查询同理，查询端点按 `project_id` 反查租户后过滤。
- **写入压力从平台库卸载**：C-57 的"不新增写接口"在物理上成立。`call_records` 只存调用摘要，日志与指标不落 PostgreSQL，平台的库压力与智能体日志量脱钩。
- **SLA 口径干净**：C-60 的 debug 隔离让 `error_rate` / `p99_latency_ms` 不被排障流量污染，同时 debug 调用仍完整留痕在 `call_records` 与链路中。
- **告警语义唯一**：C-29 的预置 PromQL 与本 ADR 的 8 个原始指标名共同构成"原始指标 → 能力名 → 告警阈值"的确定链路，不存在用户手写 PromQL 造成的语义分叉。
- **接入方负担明确**：Manifest 三个布尔位就把上报义务讲清楚了，智能体团队看 Manifest 即知要不要接 Collector、接哪个通道。
- **排障入口统一**：`GET /v1/calls/{trace_id}` 是链路的唯一入口，`LogEntry.trace_id` 与 `CallTrace.trace_id` 是同一个格式的同一个值，指标、调用链、日志三处可以用同一个字符串串起来。
- **可观测数据不占平台的租户表**：日志与指标不进 PostgreSQL，因此 ADR-0009 的 RLS 策略表清单里没有它们，本 ADR 与 ADR-0009 不存在覆盖冲突。
- **告警链路自洽**：`alert_rules.expr` 预置 + 能力名唯一，意味着从"智能体上线"到"错误率告警触发"不需要任何用户侧 PromQL 知识。

### 负面 / 代价

- **三套存储的运维成本**：Prometheus 的容量与保留、Loki 的 chunk 与索引膨胀、OTel Collector 的吞吐与丢数策略，都需要独立监控。
- **Collector 成为新的关键依赖**：日志与链路上报路径上多了一跳。Collector 故障会静默丢数据（平台侧表现为查询结果变空，而不是报错），需要单独给 Collector 配告警。
- **租户过滤的代码成本落在平台**：每次新增指标查询能力，都必须同时更新"8 个原始指标名白名单"与"tenant 注入逻辑"两处，漏一处就是跨租户泄露。
- **能力名与原始指标名两套命名的认知负担**：7 个能力名（`error_rate` 等）对 8 个原始指标名（`agent_errors_total` 等），`glossary.md` §11 只定义了前者，映射关系必须另找地方定义，目前尚无该文档。
- **Loki 索引约束是硬约束**：label 基数一旦写错，索引会迅速膨胀，且事后清理代价高。这条规则需要在采集配置评审时检查。
- **私有化交付复杂度**：三套系统要在客户环境部署，交付文档与部署编排的篇幅会明显大于单体方案。
- **Prometheus 不对外暴露带来的副作用**：排障时（尤其是客户现场）无法直接用 Grafana 连 Prometheus，排查路径必须走平台的 `metric_query` 服务，观测性下降。可接受，但要在运维手册中写明。
- **排障路径变长**：一次故障的完整还原需要跨三套存储分别查（指标定位时间窗 → 日志按 `trace_id` 检索 → 链路按 `trace_id` 展开 span），不再是一次 Elasticsearch 全文查询。缓解手段是 `trace_id` 在三处格式一致、`LogEntry` 与 `CallTrace` 都带 `trace_id`。
- **智能体侧的能力要求提高**：选择直连上报意味着智能体团队要么引入 OTel SDK / Collector，要么使用 Prometheus remote-write 客户端。对不具备可观测基础的老系统，只能靠 `adapted` 模式由平台 Adapter 兜住上报（见 ADR-0007）。
- **`observability` 声明位与实际上报之间的偏差无法自动发现**：Manifest 声明 `metrics_report=true` 但智能体没真的上报时，平台只能看到"指标为空"。需要靠 Agent Key 心跳路径中携带的 `metrics` 字段（`inflight` / `qps` / `memory_mb` / `queue_depth`）做最低限度的存活交叉验证。

### 后续需要做的

1. **产出 `docs/platform/observability.md`（该文件尚未产出）**，内容必须包含三张表：① 8 个原始指标名（`agent_call_total` / `agent_call_duration_ms` / `agent_errors_total` / `agent_inflight` / `agent_qps` / `agent_online` / `task_total` / `task_duration_ms`）到 7 个能力名（`error_rate` / `p99_latency_ms` / `qps` / `heartbeat_lost` / `offline_duration_sec` / `inflight` / `task_fail_rate`）的**唯一映射表**；② `alert_rules.expr` 的预置 PromQL 模板（含 `operator` 取值与 `window_sec` 的拼接规则）；③ `metric_query` 服务的 **tenant_id 强制注入位置**说明（注入发生在 PromQL 生成前还是后、失败时返回哪个错误码）。
2. **在 `docs/glossary.md` 中补一节「平台原始指标名」**，把 8 个 `agent_*` / `task_*` 指标名与 §11 的 7 个能力名并列写清，明确"原始指标名用于 `getAgentMetrics` 的 `metric` 参数，能力名用于 `alert_rules.metric`，两者不是同一套命名"，避免继续按旧文档混用。
3. **在 OTel Collector 配置模板中固化 label 白名单**：日志 index label 只允许 `service_name` + 身份三元组（**恰好 4 个**，见决策 3 的修订 1），`level` / `capability` / `trace_id` / `request_id` 一律作为结构化元数据随行存储；把该约束写进采集配置的注释与验收清单。**已完成**：见 `deploy/compose/loki.yaml` 的 `otlp_config` 与 [观测性规范 §5.0](../platform/observability.md#50-属性名的写法两条硬约束)。
4. **给 `call_kind='debug'` 建立独立指标 label 的具体实现要求**：在 `metric_query` 的 PromQL 生成逻辑中，所有 SLA 相关表达式必须带 `call_kind!="debug"` 过滤，并在 `docs/platform/observability.md` 中把该过滤写进每条 `expr` 模板。
5. **在 OpenAPI 的 `getAgentLogs` 描述中补一句脱敏责任说明**：该端点描述已引用 `docs/security/data-retention-and-masking.md`（该文件尚未产出），需补出该文件，明确返回日志的脱敏规则与保留期（`logs_days` = 14）来源为 `platform_settings` 的 `retention.default`。
6. **把保留期清理任务接入 `platform_settings`**：清理任务不得内嵌天数，必须在启动时读取 `retention.default` 并刷新，六项保留期（`call_records_days` 30 / `audit_events_days` 365 / `tasks_days` 7 / `events_days` 30 / `logs_days` 14 / `traces_days` 14）逐项对齐。
7. **建立 Collector / Prometheus / Loki 自身的监控**：至少覆盖上报丢弃计数、Prometheus 存储占用、Loki 索引大小三项，并在平台 `alert_rules` 的默认规则之外单独配置（默认规则种子中只有 5 条智能体侧规则，不覆盖基础设施）。
8. **在 `agent_health_evidence` 表的 `source` 语义中明确上报通道的健康**：该表的 `source` CHECK 已限定为 `heartbeat` / `probe` / `status_report` / `invoke` 四值，`detail` 为 JSONB——需在 `docs/domain/state-machines.md`（该文件尚未产出）中写清"直连上报中断"是否计入健康判定，以及中断时 `observed_status` 取 `degraded` 还是 `unreachable`，避免上报侧故障被误判为智能体故障。
9. **给 `getCallTrace` 补齐"trace 反查 project_id"的服务端实现约束**：该端点路径中只有 `trace_id`（无 `project_id`），OpenAPI 描述为"服务端从 trace 反查 project_id 后做权限校验"；需在实现规范中写明反查的数据来源（`call_records.trace_id` 索引）与反查失败时返回的错误码。
10. **在 Manifest 样例语料中补齐 `observability` 四种组合**：`docs/contracts/agent-manifest.schema.json` 的 `x-examples` 已列出 `samples/agent-manifest/valid-minimal.json` / `valid-full.json` / `invalid/` 三个路径（样例目录尚未产出），需补齐覆盖 `log_report` / `metrics_report` / `trace_propagation` 分别为 `true` 与 `false` 的样例，供 `verify-contracts.py --samples` 校验。
11. **在采集配置评审清单中加入"标签基数"检查项**：要求每个新增的 Prometheus 指标名与 Loki label 都能在 `getAgentMetrics` 的 `metric` 白名单或本 ADR 第 3 条的 label 白名单中找到对应；未登记的指标名一律不得上线。

---

## 修订记录

### 修订 1（2026-12-20）：决策 3 的 Loki label 白名单以实栈实测为准，C-114 / C-115

**修正了哪一条**：决策 3 的第 4 条（标签基数受控）里的 label 白名单。

**修正前的写法**：「Loki 的 stream label 只允许使用低基数字段（`service` / `agent_id` / `level` / `capability`）」。

**修正后的写法**：index label 闭集**恰好 4 个**——`service_name` + 身份三元组
`agentvisor_tenant_id` / `agentvisor_project_id` / `agentvisor_agent_id`；
`level` / `capability` / `event` / `trace_id` / `span_id` / `request_id` 一律
走**结构化元数据**。

**依据**：Loki 3.1.1 本地实栈实测（`/loki/api/v1/labels` 与 `/series` 返回的索引标签集合，
以及 `deploy/compose/loki.yaml` 的 `otlp_config` 实际生效结果）：

| 维度         | 修正前的名单                                    | 实测                                                                     |
| ------------ | ----------------------------------------------- | ------------------------------------------------------------------------ |
| index        | `service` / `agent_id` / `level` / `capability` | `service_name` + 身份三元组（**4 个**）                                  |
| 结构化元数据 | ——                                              | `level` / `capability` / `event` / `trace_id` / `span_id` / `request_id` |

旧名单的**致命缺口**是漏掉了身份三元组：决策 7 要求"租户过滤落在**选择器**里"，
而结构化元数据**不能**写进 `{…}` 选择器（实测会**匹配不到任何 stream**，是静默的空结果）。
照旧名单实现，租户过滤将**无处落地**——这是安全后果，不是风格问题。

**另附两条实测得来的硬约束**（已落进
[观测性规范 §5.0](../platform/observability.md#50-属性名的写法两条硬约束)）：

1. 属性名**必须**带 `agentvisor.` 前缀——OTel 原生 `traceId` 会**覆盖**同名的
   `trace_id` 属性，而原生值是 W3C 32 位十六进制，与平台的 `tr_<ULID26>`（C-19）
   不是一回事，撞车等于把平台链路 ID 弄丢；
2. 点号被 Prometheus 规范成下划线（`agentvisor.tenant_id` → `agentvisor_tenant_id`），
   代码里的属性键名**必须**用规范化后的形式。

**对「决策」与「备选方案」的实质内容有无改动**：**无**。本修订**不改变**
"为什么选 OTel + Prometheus + Loki 而不选 ELK / 云托管 / 自研"，不改变方案 A / B / C / D
的优劣与否决理由，也不新增备选方案。改的只是决策 3 里**一份写错了的标签名单**——
它写错的原因是写于实栈落地之前，属于"凭想象写下的事实"，按
[ADR-0002](./0002-contract-freeze-and-single-source-of-truth.md)
的"发现旧 ADR 与事实不符（写错了）→ 修正文字并追加修订记录"处理，**不得静默修改**。

**一并裁定的第二项（C-115）**：本 ADR 的三类信号对照表规定链路存"平台 trace 后端"，
而本地 `deploy/compose/otel-collector-config.yaml` 的 `traces` 管道把 span 也导进了
Loki（理由是"本地没有 trace 后端，先存 Loki 兜着"）。日志读侧上线后，这个兜底变成污染源：
span 携带与日志**同一套**身份三元组，会混进 `getAgentLogs` 的结果，撑大 `total`、
没有 `agentvisor.level`、还白跑一遍日志脱敏管线。
**裁决**：链路不得落进日志存储（新增规则 **O-03a**）；本地 `traces` 管道**故意不接**——
诚实丢弃并打 WARN，等平台 trace 后端就位（M3-7）再接回，且**不得**再指向 `otlphttp/loki`。
