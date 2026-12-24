# ADR-0004：编排执行引擎采用 Temporal

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：[ADR-0003](./0003-postgresql-over-neo4j.md)、[ADR-0007](./0007-dual-contract-mode-native-and-adapted.md)、[ADR-0011](./0011-observability-stack-otel-prometheus-loki.md)、[ADR-0014](./0014-platform-is-not-an-agent.md)、[冲突裁决台账](../conflict-ledger.md)、[编排 DSL 真源](../contracts/orchestration.schema.json)

## 背景

AgentVisor 的编排能力从一开始就有两种互斥的定位，在旧文档里反复摇摆：

- **平台自研执行引擎**：`docs/_archive/luodijianyi.md` 阶段 4「后端」写着"编排服务：DSL 校验/存储/执行"、"执行引擎：DAG 调度 + 节点执行器 + 重试/补偿"，把执行写进了平台后端的职责。
- **平台只定义 DSL，执行交给专业引擎**：同一份文档的阶段 4「风险」栏写着"编排执行引擎自研成本高 → 优先评估 Temporal"，「关键决策点」表也写着"编排引擎 | 优先 Temporal，不自研"。

这两处表述互相矛盾，必须由一份 ADR 关闭。裁决所需的全部事实已经落在契约里：

### 契约已经把边界画出来了

`docs/contracts/orchestration.schema.json` 的 `description` 字段写得非常明确：

> 平台只负责 DSL 的定义、校验与执行态展示；实际执行由 Temporal Workflow 承载（ADR-0004）。DSL 描述业务意图，不暴露 Temporal 概念。

这句话是本 ADR 的锚点：**DSL 是平台的资产，执行不是**。注意后半句"DSL 描述业务意图，不暴露 Temporal 概念"——它意味着 Temporal 的概念（workflow、activity、task queue、retry policy、signal、query）**不允许出现在 DSL schema 里**，否则平台就把执行引擎的实现细节泄漏进了面向用户的契约。

### 两条裁决把"平台存什么"钉死了

| 裁决 | 内容                                                                                                                                                                                                              | 落点                                                                                          |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| C-23 | `orchestrations` 增 `temporal_workflow_id / temporal_run_id / last_execution_id / last_execution_status`；**平台只存执行态镜像**                                                                                  | DDL `orchestrations`；ADR-0004                                                                |
| C-41 | `run` 语义收窄为**向 Temporal 提交 workflow**，返回 `{workflow_id, run_id, execution_id}`（C-129 修订：三项缺一不可）；新增只读 `GET /v1/projects/{project_id}/orchestrations/{orc_id}/executions` 暴露执行态镜像 | ADR-0004；`docs/contracts/openapi.yaml`（`runOrchestration` / `listOrchestrationExecutions`） |

C-41 同时解决了一个更早的冲突：`run` 接口与"平台不执行编排"的旧说法互斥（C-41 的原文表述）。裁决把 `run` 重新定义为**提交**，而不是**执行**——HTTP 状态是 `202`（已提交），响应体是 `OrchestrationRun`（`workflow_id` / `run_id` / `execution_id`），而不是执行结果。

### 平台侧仍然要自己实现的东西

把 DSL schema 逐字段读一遍，会发现平台**没有因此卸下**编排相关的责任，反而新增了几项：

| DSL 字段                                                                                                                     | 平台必须做的事                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `nodes[].retry`（`max_attempts` 1..10、`backoff_ms`、`backoff_multiplier` 1..10、`max_backoff_ms`、`retry_on` 错误码白名单） | 把 DSL 的重试参数翻译成引擎的重试配置，并按 `retry_on` 过滤可重试的码（空数组表示仅重试码表中 `retryable=true` 的码） |
| `nodes[].compensate_with`                                                                                                    | 失败时定位到补偿节点并触发它——这是**编排语义**，不是引擎语义                                                          |
| `nodes[].allow_dangerous`                                                                                                    | 目标能力标记 `dangerous` 时必须显式置 `true` 才能执行——这是**治理语义**，引擎不认识这个概念                           |
| `nodes[].agent.agent_id` 留空                                                                                                | 按灰度权重路由到当前环境的 enabled 部署（C-21）——这是**平台路由职责**                                                 |
| `nodes[].agent` 引用                                                                                                         | 校验引用的 `agent_name + capability` 必须存在于目标项目已部署的智能体中（规则 O-05）                                  |
| `nodes[].parallel.aggregation`（`all` / `any` / `collect`）                                                                  | 分支结果的聚合语义                                                                                                    |
| `nodes[].timeout_ms` / `approval_timeout_ms`                                                                                 | 与 Manifest 的 `runtime.timeout_ms`（100..600000）取更严格者                                                          |

另外，DSL 里还有一组**平台规则**（`x-platform-rules`），schema 自己写明了"JSON Schema 不做图算法"：

| 规则 | 内容                                                                             | 错误码  |
| ---- | -------------------------------------------------------------------------------- | ------- |
| O-01 | 图中不得有环                                                                     | `20001` |
| O-02 | 所有边的 `from`/`to` 必须指向存在的节点                                          | `20001` |
| O-03 | 必须且只能有一个 `end` 节点（可多个但至少一个）                                  | `20001` |
| O-04 | `type=agent` 的节点必须声明 `agent.agent_name` 与 `agent.capability`             | `20001` |
| O-05 | `type=agent` 引用的 `agent_name + capability` 必须存在于目标项目已部署的智能体中 | `20001` |
| O-06 | 入口节点集合 = 入度为 0 的节点                                                   | `20001` |

这些是**图的算法性校验**，必须由平台编排服务实现，schema 无能为力。

### 引擎不可用时怎么办

码表已经把答案写好了：`50008 TEMPORAL_UNAVAILABLE`，HTTP `503`，属于 `platform` 分区，`details` 含 `operation`，`retryable: true`，`fatal: true`。`docs/contracts/openapi.yaml` 的 `runOrchestration` operation 直接声明了 `"503": 编排引擎不可用（50008）`。

这意味着**不存在"平台自己兜底执行一遍"的空间**：引擎不可用时平台返回 503，而不是悄悄用自研调度器跑起来。自研降级执行会引入两套语义不一致的执行路径，是所有编排系统最经典的故障源。

### 契约里已经写明的边界，以及它为什么不是"平台不干活"

C-41 把 `run` 的语义收窄为"向 Temporal 提交 workflow"，但这条裁决容易被读成"平台只做转发"。实际上契约在多个位置保留了平台的实质性职责：

| 契约位置                                                     | 平台的实质职责                                                                       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `orchestration.schema.json` 的 `x-platform-rules` O-01..O-06 | 图算法校验由**平台编排服务**执行，schema 自己注明"JSON Schema 不做图算法"            |
| `orchestration.schema.json` 的 `nodes[].agent.agent_id` 描述 | 留空则"按灰度权重路由到当前环境的 enabled 部署"——路由在平台                          |
| `orchestration.schema.json` 的 `nodes[].allow_dangerous`     | 目标能力标记 `dangerous` 时必须显式置 `true` 才能执行——治理在平台                    |
| `orchestration.schema.json` 的 `nodes[].compensate_with`     | 失败时执行的补偿节点——编排语义在平台                                                 |
| `orchestration.schema.json` 的 `nodes[].retry.retry_on`      | 可重试的平台错误码白名单，空数组表示仅重试 `retryable=true` 的码——重试语义在平台     |
| `openapi.yaml` 的 `runOrchestration`                         | 平台只负责提交，返回 `workflow_id` 与 `run_id`；**平台不暴露 Temporal 内部操作 API** |
| DDL `orchestration_executions.node_states`                   | 从 Temporal Query 读回的镜像，供控制台渲染——平台负责把引擎状态翻译成用户能看的东西   |

因此本 ADR 的准确表述是：**平台把"调度与持久化执行"交给引擎，但保留"编排语义、治理校验、路由决策与状态呈现"**。把这两者混为一谈（要么"平台全干"，要么"平台全扔"）都会导致错误的实现。

### 编排与链路的衔接

C-09 裁决规定：统一 `tr_<ULID26>`，**W3C `traceparent` 为唯一权威**，编排内以 `traceparent` 续接 workflow span。这条对引擎选型有直接影响：引擎必须是能把 `traceparent` 贯穿到每个 activity 的——Temporal 的 workflow/activity 上下文模型天然支持这种续接，而自研调度器需要自己实现上下文传播。

### DSL 的节点类型决定了"谁执行什么"

`docs/contracts/orchestration.schema.json` 的 `nodes[].type` 枚举有 8 个值，它们的执行主体各不相同，这一层划分直接对应"平台 vs 引擎"的职责边界：

| 节点类型         | 谁来执行                 | 关键字段                                                                       | 说明                                                               |
| ---------------- | ------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `agent`          | 平台节点执行器调智能体   | `agent.agent_name` / `agent.agent_id` / `agent.capability` / `allow_dangerous` | 目标必须是已部署智能体（O-05）；未指定 `agent_id` 时按权重灰度路由 |
| `condition`      | 平台求值表达式并选分支   | `expr` / `branches` / `cases`                                                  | `cases` 优先于 `branches`                                          |
| `parallel`       | 引擎并行调度各分支       | `parallel_branches`（2..20）/ `aggregation`（`all`/`any`/`collect`）           | 分支是子图（边集合）                                               |
| `human_approval` | 引擎等待外部信号         | `assignee`（OIDC `sub`）/ `approval_timeout_ms`                                | 审批人是外部 IdP 主体，不是平台用户表（C-46）                      |
| `delay`          | 引擎定时器               | `delay_ms`                                                                     | 纯等待，不触碰智能体                                               |
| `transform`      | 平台节点执行器做数据变换 | `transform.op`（`jsonpath`/`template`/`jq`）                                   | 纯计算                                                             |
| `subflow`        | 引擎调子编排             | `subflow.name` / `subflow.input_map`                                           | 递归编排                                                           |
| `end`            | —                        | —                                                                              | 终止节点，至少一个（O-03）                                         |

这张表说明了一个关键事实：**"执行"本身被拆成了两类**。`delay`、`parallel`、分支编排这类**纯调度**行为是引擎的天然职责；而 `agent` 调用、`transform` 变换、危险能力确认这类**需要平台语义**的行为必须由平台的节点执行器实现。选 Temporal 等于只把前一类交出去，后一类仍然是平台的代码——这直接决定了决策第 5 条的边界。

## 决策

**编排的执行由 Temporal Workflow 承载。平台负责 DSL 的定义、校验、存储与执行态展示，不实现自己的 DAG 调度引擎。**

具体地：

1. 平台的编排服务只提供三件事：**定义**（`orchestrations.dsl`）、**校验**（JSON Schema + O-01..O-06）、**展示**（`orchestration_executions.node_states` 执行态镜像）。
2. `POST /v1/projects/{project_id}/orchestrations/{orc_id}/run` 的语义是**向 Temporal 提交 workflow**，返回 `202` 与 `{workflow_id, run_id, execution_id}`；平台不等待执行完成，也不在该请求内执行任何节点。
3. 平台**不暴露** Temporal 的内部操作 API（不暴露 signal、query、terminate 等端点）；对外只暴露 `GET /v1/projects/{project_id}/orchestrations/{orc_id}/executions`，返回从 Temporal 读回的执行态镜像。
4. `orchestrations` 表存 `temporal_workflow_id` / `temporal_run_id` / `last_execution_id` / `last_execution_status`；`orchestration_executions` 表存 `temporal_run_id` / `status` / `node_states`（`node_states` 是从 Temporal Query 读回的镜像，供控制台渲染）。**平台数据库不作为执行的真相来源**。
5. DSL schema 中**不出现任何 Temporal 概念**；DSL 的 `retry` / `compensate_with` / `allow_dangerous` / `aggregation` 由平台翻译成引擎配置与节点执行逻辑，翻译规则在平台编排服务中实现，不写进 DSL。
6. 图算法性校验（O-01..O-06）由平台编排服务在**保存时与提交时**各执行一次，失败统一返回 `20001 MANIFEST_INVALID` 语义的 `20001`（编排 DSL 校验失败复用注册与生命周期分区的 `20001`，`details.errors` 逐条给出路径）。
7. 引擎不可用时，`run` 返回 `50008 TEMPORAL_UNAVAILABLE`（HTTP 503）；平台**不做自研降级执行**。
8. 灰度路由仍在平台侧：DSL 节点未指定 `agent_id` 时，平台按 C-21 的规则（同 `(project, env, agent)` 下 `status='enabled'` 的部署按 `weight` 归一化加权随机）解析出具体部署与版本，命中结果记入 `call_records.version_id` 与 `hit_weight`。**引擎只负责按平台给出的目标调用，路由决策不交给引擎**。
9. 编排内的链路以 W3C `traceparent` 续接 workflow span（遵循 C-09），平台在提交 workflow 时把入站 `traceparent` 传入引擎上下文。

## 备选方案

### 方案 A：Temporal

- **优点**：
  - **持久化执行与重放语义**是编排场景的核心需求：长流程跨越小时甚至跨天（DSL 的 `timeout_ms` 上限 86400000，即 24 小时；`approval_timeout_ms` 上限 604800000，即 7 天），进程重启不能丢状态。Temporal 的事件历史天然提供这一保证。
  - **失败与重试语义成熟**：DSL 的 `retry` 语义（`max_attempts`、`backoff_ms`、`backoff_multiplier`、`max_backoff_ms`）与 `compensate_with` 补偿语义可以直接映射，不需要平台自己实现"指数退避 + 补偿栈"。
  - **可观测性内建**：workflow 与 activity 的执行历史自带时间线，与平台要求的"执行态镜像"（`node_states`）需求吻合；也便于与 C-09 的 `traceparent` 续接。
  - **`docs/_archive/luodijianyi.md` 已两次给出同一建议**（阶段 4 风险栏 + 关键决策点表），是既有规划中唯一被反复确认的编排方向。
  - **平台不必维护一套分布式调度基础设施**：工作流分发、worker 拉取、任务重试、故障恢复都由引擎承担，平台团队把精力放在契约与治理上。
- **缺点**：
  - **引入一个平台不掌控的强依赖**：引擎不可用 = 编排不可用（`50008`）。
  - **多一套运维对象**：Temporal 服务与其持久化存储需要独立部署、监控与升级。
  - **DSL → 引擎的翻译层必须由平台实现**：DSL 的 `retry` / `compensate_with` / `allow_dangerous` / `aggregation` 都不是引擎原生概念，需要一层翻译 + 一层节点执行器。
  - **执行态镜像是最终一致的**：平台库里看到的 `node_states` 落后于引擎真实状态，控制台可能短暂显示不一致。
  - **引入了一个新的技术栈**：团队需要学习 Temporal 的 workflow 确定性约束（代码不得有非确定性 IO）。
- **否决原因**：**不适用**（本方案为选定方案）。

### 方案 B：自研 DAG 调度引擎

- **优点**：
  - **完全掌控执行语义**：DSL 的 `compensate_with`、`allow_dangerous`、`aggregation` 可以直接表达，不需要翻译层。
  - **没有额外的运维对象**：不引入 Temporal 服务及其存储。
  - **执行态同步是强一致的**：调度器与平台库同进程/同库，控制台看到的状态即时准确，不存在镜像滞后。
  - 可以为 AgentVisor 特有的需求（如能力级并发限流、危险能力二次确认）做定制裁剪。
- **缺点**：
  - **`docs/_archive/luodijianyi.md` 阶段 4 风险栏已经给出结论**："编排执行引擎自研成本高 → 优先评估 Temporal"。这条经验判断在本 ADR 中被采信，因为它描述的正是被否方案的固有成本——分布式持久化执行不是一次性成本，是长期维护成本。
  - **持久化执行要从零做**：崩溃恢复、重放、幂等 activity、长流程的状态存储，任意一项做浅了都会在生产上暴露。
  - **重试与补偿语义要自己发明**：而 DSL 的 `retry_on` 白名单语义（仅重试指定码，或仅重试 `retryable=true` 的码）与 `compensate_with` 的补偿顺序，需要平台自己定义并保证幂等——这是最容易出错的一类逻辑。
  - **偏离 `docs/_archive/luodijianyi.md` 阶段 0 "规范先行 → 最小闭环先跑通"的排序**：自研引擎会把编排从"阶段 4"提前成"阶段 1–2"级的工作量，挤占注册/调用/观测这些关键路径。
  - **平台与智能体的调用边界会被侵蚀**：自研调度器最终会顺手把 Agent 调用逻辑也吸进去，导致 `30004 ADAPTER_ERROR` 这类归一化职责边界模糊。
- **否决原因**：自研成本高且属长期成本；平台的核心竞争力在契约与治理，而不是分布式工作流调度。

### 方案 C：通用数据工作流 / 批处理引擎

- **优点**：
  - 生态成熟，有现成的 DAG 编排、任务依赖、重试、可视化能力，不必自己造。
  - 通常自带 UI，可以直接给用户看执行图，节省控制台编排画布的工作。
- **缺点**：
  - **模型不匹配**：这类引擎面向"数据管道"，节点是数据处理算子；AgentVisor 的节点是"调用一个智能体的某个能力"，其语义（能力级输入输出 Schema、危险能力确认、灰度路由命中）是数据管道没有的概念。
  - **DSL 无法复用**：平台的 DSL 已经在 `docs/contracts/orchestration.schema.json` 冻结，包含 `human_approval`、`delay`、`transform`、`subflow`、`parallel` 等节点类型；改用数据工作流引擎意味着 DSL 要重写成对方的模型，契约冻结作废。
  - **租户隔离与配额模型不匹配**：平台要求所有业务表带 `tenant_id` 并受 RLS 保护（C-10），第三方引擎的数据模型通常不带租户维度，隔离要另建一套机制。
  - **执行态模型不兼容**：平台的执行态状态集合是 `running/completed/failed/canceled/timeout`，`node_states` 的节点态是 `pending/running/succeeded/failed/skipped/canceled`，与数据工作流引擎的状态机对不齐，镜像写回需要额外映射层。
  - **同样会引入外部强依赖**，却没有 Temporal 在长流程持久化执行上的成熟度。
- **否决原因**：领域模型不匹配，且会作废已冻结的 DSL 契约；等价于"为了用别人的模型，先扔掉自己的模型"。

## 影响与后果

### 正面

- **平台职责边界清晰且可验证**：DSL 定义 / 校验 / 执行态展示三件事都能在契约里找到落点（`orchestration.schema.json`、`POST .../orchestrations/{orc_id}/validate`、`GET .../executions`），执行则完全在引擎内。
- **不自研分布式调度**：持久化执行、崩溃恢复、重试退避、补偿栈由引擎承担，平台团队的工作量集中在契约与治理——这正是 `docs/_archive/luodijianyi.md` 阶段 0 "规范先行"策略的延续。
- **DSL 保持用户友好**：因为不暴露 Temporal 概念，编排画布（`docs/_archive/keshihua.md` §4.2 提到的 X6 / React Flow）产出的 DSL 只描述业务意图，用户不需要理解 task queue 或 workflow id。
- **校验责任明确**：O-01..O-06 由平台实现，且平台规则与引擎无关——将来即使更换引擎，校验逻辑不受影响。
- **失败语义统一**：引擎不可用返回 `50008 TEMPORAL_UNAVAILABLE`（HTTP 503、`retryable: true`），与 `50002 DEPENDENCY_UNAVAILABLE`、`50003 DEPENDENCY_TIMEOUT` 构成一致的平台故障分区。

### 负面 / 代价

- **编排可用性受制于外部依赖**：Temporal 整体不可用时，平台所有编排能力不可用（`50008`）。这是本决策引入的最大单点。
- **执行态镜像最终一致**：平台库中的 `node_states` 落后于引擎真实状态，控制台可能短暂显示节点仍在 `running` 而实际已结束；`orchestration_executions.last_execution_status` 亦然。
- **DSL → 引擎的翻译层是平台自己的代码**：DSL 的 `retry` / `compensate_with` / `allow_dangerous` / `aggregation` 都不是引擎原生概念，这层翻译逻辑的复杂度不会因为选了 Temporal 而消失，只是从"调度"挪到了"节点执行器"。
- **Temporal 的确定性约束会约束节点执行器写法**：workflow 代码中不允许非确定性 IO，所有外部调用必须在 activity 中执行，节点执行器的代码组织方式因此被限定。
- **多一套运维对象**：Temporal 服务及其持久化存储需要独立的部署、监控、容量规划与升级流程。
- **平台不掌控重试的真实执行**：平台只能通过 DSL 的 `retry_on` 白名单间接约束重试行为，真正的退避次数由引擎的 worker 配置决定，两者可能不一致。
- **平台仍需自己实现节点执行器**：`agent` 节点的调用、`transform` 节点的运算、`allow_dangerous` 的治理校验，都不是引擎能力。这一层的代码量与"自研调度器"方案的差别在于：不需要实现分布式调度、持久化恢复与任务分发，只需要在引擎给的上下文里做业务动作。
- **Temporal 的确定性约束会外溢到平台代码组织**：节点执行器中凡是被 workflow 直接调用的逻辑都必须满足确定性要求，所有 IO 必须放在 activity 中执行。这条约束会体现在代码结构上，需要在评审中明确。

### 需要持续观察的指标

| 观察项         | 观测方式                                                    | 触发重新评估的信号                              |
| -------------- | ----------------------------------------------------------- | ----------------------------------------------- |
| 引擎可用性     | `50008` 的发生频次                                          | 出现连续不可用事件，导致编排能力事实上不可用    |
| 镜像滞后       | `orchestration_executions.node_states` 与引擎真实状态的延迟 | 控制台长期显示与实际不符，需要用户反复刷新      |
| 翻译层缺陷密度 | 节点执行器中与 `retry` / `compensate_with` 相关的缺陷占比   | 缺陷集中在翻译层，说明 DSL→引擎映射需要重新设计 |

### 后续需要做的

1. 在平台编排服务中实现 O-01..O-06 六条校验，失败统一返回 `20001`，`details.errors` 逐条给出 JSON Pointer 路径与平台错误码；校验在**保存 DSL 时**与**提交 workflow 时**各执行一次，规则文本以 `docs/contracts/orchestration.schema.json` 的 `x-platform-rules` 为准，不另立标准。
2. 实现 DSL → Temporal 的翻译层，明确映射表：`retry` → 引擎重试配置、`compensate_with` → 失败补偿、`allow_dangerous` → 调用前的治理校验、`aggregation` → 并行分支聚合、`timeout_ms` → 引擎超时；映射表以代码注释形式落在编排服务中，并在 `docs/contracts/orchestration.schema.json` 的 `description` 中保持"DSL 描述业务意图，不暴露 Temporal 概念"的表述不变。
3. 实现执行态镜像的写回：从 Temporal Query 读回节点状态，按 `pending/running/succeeded/failed/skipped/canceled` 写入 `orchestration_executions.node_states`，并同步 `orchestrations.last_execution_status`（`running/completed/failed/canceled/timeout`）。
4. 在 `runOrchestration` 的实现中，把入站 `traceparent` 传入引擎上下文，使编排内的 span 与平台调用链续接（C-09）；在 `orchestration_executions.trace_id` 写入对应的 `tr_<ULID26>`。
5. 提交 workflow 失败或引擎不可用时，返回 `50008 TEMPORAL_UNAVAILABLE`（HTTP 503），**不得**回退到任何自研执行路径；在编排服务的实现评审清单中把这条列为检查项。
6. 实现灰度路由解析：DSL 节点未指定 `agent_id` 时，按 C-21 规则在 `(project, env, agent)` 下对 `status='enabled'` 的部署按 `weight` 归一化加权随机，把命中的 `version_id` 与 `hit_weight` 写入 `call_records`（`call_kind='orchestration'`）。
7. 为编排服务补一条与 `docs/contracts/openapi.yaml` 的契约测试：断言 `runOrchestration` 返回 `202` 且响应体满足 `OrchestrationRun`（`workflow_id` / `run_id` 必填），断言 `listOrchestrationExecutions` 返回的每条执行记录的 `status` 取值落在 `running/completed/failed/canceled/timeout` 内。
8. **（部分已完成）** 在 `docs/adr/README.md` 的「决策一览」中登记本 ADR —— **已完成**。`docs/_archive/luodijianyi.md` 阶段 4「后端」中"执行引擎：DAG 调度 + 节点执行器 + 重试/补偿"**保持原样**（只读快照，规则 AR-01）；自研表述由**正式文档侧**消除——[编排契约](../contracts/orchestration.md) §6 的 DSL → Temporal 映射表与本文档的「决策」段共同承担该口径。
9. 为编排服务补一组针对节点类型的单元测试：分别构造 `condition`（`cases` 优先于 `branches`）、`parallel`（`aggregation` 取 `all`/`any`/`collect` 三值）、`human_approval`（`assignee` 超时后走 `approval_timeout_ms`）、`delay`、`transform`（`op` 取 `jsonpath`/`template`/`jq`）、`subflow` 的 DSL，断言翻译结果符合决策第 5 条的映射表。
10. 在 `docs/contracts/orchestration.schema.json` 的 `description` 中保持"DSL 描述业务意图，不暴露 Temporal 概念"这一句不变，并在该文件中新增一条 `x-platform-rules`，注明"DSL 中不得出现引擎概念（workflow / activity / task queue / signal / query）"，错误码取 `20001`。
