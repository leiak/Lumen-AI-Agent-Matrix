# ADR-0005：期望态 / 观测态二分与 Health Evaluator

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：[ADR-0003](./0003-postgresql-over-neo4j.md)、[ADR-0008](./0008-error-code-to-http-mapping.md)、[ADR-0011](./0011-observability-stack-otel-prometheus-loki.md)、[ADR-0014](./0014-platform-is-not-an-agent.md)、[冲突裁决台账](../conflict-ledger.md)、[术语表](../glossary.md)、[数据库 DDL](../data/database-ddl.sql)

## 背景

AgentVisor 要回答一个控制台每天都要回答的问题：**这个智能体现在是什么状态？** 而"状态"这个词在旧文档里同时指代了四件性质完全不同的东西：

- 操作者**希望**它处于什么状态（已启用 / 已禁用 / 草稿）；
- 运行时**实际**处于什么状态（健康 / 降级 / 不可达 / 离线）；
- 它在这个平台目录里是否还**有效**（活跃 / 已归档 / 已删除）；
- 它的某个**版本**是否还**可被调用**（活跃 / 已废弃 / 已下线）。

C-05 裁决把这个问题定性为"三套 status 语义交叠（online/degraded/offline 与 active/disabled 混用）"，并给出了二分方案。这不是措辞问题，而是**数据模型问题**：如果两类语义共用一个字段，那么"管理员主动禁用了一个本来就不健康的部署"这个事件就无法表达——是 `disabled` 还是 `unhealthy`？

### 裁决已经给出的框架

C-05 裁决全文：

> **期望态/观测态二分**：`agent_deployments.status` = 期望态（`draft/registering/enabled/disabled/deprecated/deleted`）；`agent_instances.health_status` = 观测态（`unknown/healthy/degraded/unhealthy/unreachable`）；API 额外暴露**派生字段** `runtime_status`。

C-08 裁决全文：

> 新增 **`agent_health_evidence`** 表，三条路径（heartbeat/probe/status_report）只写证据不直接改状态；**单一裁决器 Health Evaluator** 按 `status_report > heartbeat > probe` 优先级判定。

这两条裁决合在一起定义了三层结构：**期望态（人写的）**、**观测态（机器判的）**、**派生态（合成的）**。`docs/glossary.md` §3 用两条规则把边界钉死：

> **规则**：`expected` 与 `observed` 永不混用同一个字段。
> `online` / `offline` **不是**期望态；`enabled` / `disabled` **不是**观测态。

`docs/glossary.md` §3 同时列出了五组状态，它们的载体互不重叠：

| 语义组                | 载体                            | 取值                                                                        |
| --------------------- | ------------------------------- | --------------------------------------------------------------------------- |
| 期望态 Desired State  | `agent_deployments.status`      | `draft` / `registering` / `enabled` / `disabled` / `deprecated` / `deleted` |
| 观测态 Observed State | `agent_instances.health_status` | `unknown` / `healthy` / `degraded` / `unhealthy` / `unreachable`            |
| 派生态 Derived        | API 字段 `runtime_status`       | `online` / `degraded` / `offline` / `disabled` / `unknown`                  |
| 目录态                | `agents.status`                 | `active` / `archived` / `deleted`                                           |
| 版本态                | `agent_versions.status`         | `active` / `deprecated` / `retired`                                         |

注意 `draft`、`registering` 这两个期望态取值，以及 `deprecated` 在期望态与版本态中同时出现但语义不同（期望态的 `deprecated` 是部署的期望态，版本态的 `deprecated` 是版本的可用性）——这些重名正是必须靠"载体"而非"取值"来区分的原因。

### 多路健康信号的存在

智能体的健康信息来自三条路径，它们的时效性与可信度天然不同：

| 路径         | 载体                                   | 时效                             | 可信度                                     |
| ------------ | -------------------------------------- | -------------------------------- | ------------------------------------------ |
| 主动状态上报 | `POST /v1/agents/{agent_id}/status`    | 实时                             | 最高——只有实例自己知道自己的内部状态       |
| 心跳         | `POST /v1/agents/{agent_id}/heartbeat` | 按 `heartbeat_interval_sec` 周期 | 中——证明进程活着，但不一定健康             |
| 平台主动探测 | `runtime.health_path`                  | 周期探测                         | 最低——可能探测到的是负载均衡器而非真实实例 |

`docs/contracts/openapi.yaml` 的 `reportStatus` operation 描述直接写明了优先级：「智能体主动上报健康状态变化。**该来源在 Health Evaluator 中优先级最高**，立即生效」。

C-08 的关键设计是**证据与判定分离**：三条路径**只写证据**（`agent_health_evidence`），**不直接改状态**；改状态这件事只由 Health Evaluator 一处做。这与[错误码唯一真源](./0008-error-code-to-http-mapping.md)的设计思路是同一种：同一类事实只在一个地方定义。

### DDL 已经把硬约束写死了

`docs/data/database-ddl.sql` 中相关约束：

| 位置                                     | 约束                                                                                                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_deployments.status`               | `CHECK (status IN ('draft','registering','enabled','disabled','deprecated','deleted'))`                                                                   |
| `agent_deployments.runtime_status`       | `CHECK (runtime_status IN ('online','degraded','offline','disabled','unknown'))`，列注释标注"派生态（只读）"                                              |
| `agent_instances.health_status`          | `CHECK (health_status IN ('unknown','healthy','degraded','unhealthy','unreachable'))`                                                                     |
| `agent_health_evidence.source`           | `CHECK (source IN ('heartbeat','probe','status_report','invoke'))`                                                                                        |
| `agent_health_evidence.observed_status`  | `CHECK (observed_status IN ('healthy','degraded','unhealthy','unreachable'))`                                                                             |
| `agent_health_evidence.consecutive_fail` | `INT NOT NULL DEFAULT 0`                                                                                                                                  |
| `agent_health_evidence` 索引             | `idx_health_evidence_lookup (tenant_id, instance_id, source, observed_at DESC)`、`idx_health_evidence_agent_time (tenant_id, agent_id, observed_at DESC)` |

冒烟测试 `docs/data/ddl-smoke-test.sql` 把语义边界变成了可执行断言：

- **T3**：向 `agent_deployments.status` 写入 `'online'` 被 `check_violation` 拒绝——期望态不含 `online`。
- **T8**：向 `agent_instances.health_status` 写入 `'offline'` 被 `check_violation` 拒绝——观测态不含 `offline`；`offline` 属于派生态。

这两个用例是本 ADR 最直接的证据：**错误的数据在数据库层就被拒绝，不依赖应用层自觉**。

### 时间参数与判定阈值

Manifest 的 `health` 对象给出两个时间参数与一条跨字段规则：

| 字段                            | 范围    | 含义                           |
| ------------------------------- | ------- | ------------------------------ |
| `health.heartbeat_interval_sec` | 10..300 | 心跳上报周期                   |
| `health.offline_timeout_sec`    | 20..900 | 超过该时长未收到心跳即判定离线 |

平台规则 **R-01**：`health.offline_timeout_sec >= health.heartbeat_interval_sec * 2`，错误码 `20001`——该规则由平台校验器补充执行，因为 JSON Schema 无法做跨字段比较。

相关的错误码把判定结果与调用后果绑定：

| 码                          | HTTP | 语义                                                                                                 |
| --------------------------- | ---- | ---------------------------------------------------------------------------------------------------- |
| `30001 AGENT_OFFLINE`       | 503  | 部署的派生 `runtime_status` 为 `offline`（心跳超时或探测持续失败）；`details` 含 `last_heartbeat_at` |
| `30002 AGENT_TIMEOUT`       | 504  | 在 `timeout_ms` 内未收到智能体的完整响应                                                             |
| `20008 HEALTH_CHECK_FAILED` | 503  | 注册流程中平台对 `health_path` 的连通性探测失败                                                      |
| `20014 AGENT_DISABLED`      | 403  | 部署处于 `disabled` 期望态，调用被拒绝，`fatal: true`                                                |

`30001` 与 `20014` 并存这件事本身就是二分法的价值：前者是**观测到的故障**（可重试，`retryable: true`），后者是**人为的决策**（不可重试，`fatal: true`）。二者 HTTP 状态不同（503 vs 403），语义完全不同，绝不能共用一个字段。

告警侧也消费这套语义：`docs/glossary.md` §11 的平台能力名包含 `heartbeat_lost` 与 `offline_duration_sec`，DDL 的 `alert_rules.metric` CHECK 约束列出全部 7 个指标（`error_rate` / `p99_latency_ms` / `qps` / `heartbeat_lost` / `offline_duration_sec` / `inflight` / `task_fail_rate`）。`heartbeat_lost` 与 `offline_duration_sec` 都是**观测态的时序度量**，它们的定义只能建立在观测态之上。

## 决策

**平台采用期望态 / 观测态二分：期望态由人写入、观测态由 Health Evaluator 独占写入、对外只暴露派生的 `runtime_status`。**

具体地：

1. **`agent_deployments.status` 只承载期望态**，取值限于 `draft` / `registering` / `enabled` / `disabled` / `deprecated` / `deleted`。任何"平台观察到智能体不健康"的事件**不得**写入该字段。
2. **`agent_instances.health_status` 只承载观测态**，取值限于 `unknown` / `healthy` / `degraded` / `unhealthy` / `unreachable`。任何"操作者希望改变什么"的操作**不得**写入该字段。
3. **`agent_deployments.runtime_status` 是派生态且只读**，取值限于 `online` / `degraded` / `offline` / `disabled` / `unknown`，由 `deployment.status` 与 `instance.health_status` **合成**得到（OpenAPI 的 `AgentSummary.runtime_status` 描述原文："派生态。由 deployment.status + instance.health_status 合成"）。API 响应中的 `runtime_status` 字段取自该列，不在响应时临时计算。
4. **三条健康路径只写证据，不改状态**：`heartbeat` / `probe` / `status_report`（以及 `invoke` 调用中观察到的结果）一律写入 `agent_health_evidence` 表。
5. **Health Evaluator 是唯一的状态裁决器**，按 `status_report > heartbeat > probe` 的优先级选择证据来源，写入 `agent_instances.health_status`，并据此更新 `agent_deployments.runtime_status`。
6. **`consecutive_fail` 用于抑制抖动**：连续失败次数达到阈值前，观测态**完全不因探测失败翻转**（既不是 `degraded` 也不是 `unhealthy`）；达到阈值 5 次时也**只**能把**自报 `healthy`** 的实例拉低成 `unhealthy`——探测永远不能把实例拉高（I-23 / C-89 / C-90）。阈值取值为平台侧实现参数，不写入 Manifest。
7. **判定时序由 Manifest 驱动**：心跳超时以 `health.offline_timeout_sec` 为准；R-01 规则保证 `offline_timeout_sec >= heartbeat_interval_sec * 2`，该约束在注册校验时以 `20001` 拦截。
8. **错误码与状态语义一一对应**：`30001 AGENT_OFFLINE`（503，观测态导致）用于离线场景，`20014 AGENT_DISABLED`（403，期望态导致）用于禁用场景；调用方据此区分"该等"与"该换路径"。
9. **目录态与版本态独立**：智能体目录对象的 `agents.status`（`active`/`archived`/`deleted`）与版本的 `agent_versions.status`（`active`/`deprecated`/`retired`）是另外两套语义，与期望态/观测态互不混用；版本为 `retired` 时调用返回 `20010 VERSION_RETIRED`（409，`fatal: true`），而部署为 `deprecated` 期望态时**仍可被直接调用**（响应带 `X-Agent-Version-Deprecated: true` 告警头），只是**不参与灰度路由**（I-2 / I-10）。

### 派生态 `runtime_status` 的合成规则

派生态的值域只有 5 个，而输入有 6 个期望态 × 5 个观测态，合成规则必须唯一，否则同一份数据在不同服务里会渲染出不同结果。规则如下：

| 部署期望态 `deployment.status` | 实例观测态 `instance.health_status` | 派生 `runtime_status` |
| ------------------------------ | ----------------------------------- | --------------------- |
| `draft` / `registering`        | 任意                                | `unknown`             |
| `deleted` / `disabled`         | 任意                                | `disabled`            |
| `enabled`                      | `healthy`                           | `online`              |
| `enabled`                      | `degraded`                          | `degraded`            |
| `enabled`                      | `unhealthy` / `unreachable`         | `offline`             |
| `enabled` / `deprecated`       | `unknown`                           | `unknown`             |
| `deprecated`                   | `healthy` / `degraded`              | `online` / `degraded` |
| `deprecated`                   | `unhealthy` / `unreachable`         | `offline`             |

> **合成规则的唯一真源是 [状态机 §5](../domain/state-machines.md)**，本表是它的摘要副本；
> 两处必须逐行一致（门禁 `check_ledger_entry.py` 之外的 `docs/_lint_docs.py` 人工核对项，C-91）。
> 两处曾经不一致的两点已按状态机 §5 裁决：
> ① `deprecated` **参与**合成（部署仍可被直接调用，带告警响应头），**不参与灰度路由**（I-2 / I-10）；
> ② 观测态 `unknown` 映射为 `unknown` 而**不是** `offline`——"还没上线"不是"掉线"，
> 把它算作 `offline` 会让每个刚注册的智能体立刻触发离线告警（C-91）。

三条关键推论：

- **`disabled` 优先于观测态**：一个被主动禁用的部署，无论实例是否健康，`runtime_status` 都是 `disabled`。这正是二分法的价值——"禁用"不是"故障"，两者的排障动作完全不同（禁用是找操作者，故障是找智能体）。
- **`draft` / `registering` 一律 `unknown`**：注册尚未完成时不存在"在线"的事实，不能因为某个实例碰巧心跳了一次就显示 `online`。
- **`unknown` 观测态映射为 `offline` 而非 `unknown`**：对 `enabled` 的部署，"从未有过健康证据"与"已经不可达"在调用侧的后果相同（`30001 AGENT_OFFLINE`），因此合并为 `offline`；`runtime_status` 保留 `unknown` 取值只用于期望态尚未就绪的场景。

## 备选方案

### 方案 A：期望态 / 观测态二分 + 单一 Health Evaluator

- **优点**：
  - **能表达复合事实**："被禁用的不健康部署"在二分模型下是两个独立字段的值，天然可表达；单字段模型下只能二选一。
  - **错误码语义可分离**：`30001`（503，可重试，故障）与 `20014`（403，`fatal`，人为决策）分别对应观测态与期望态，客户端能据此采取不同动作。
  - **状态写入点唯一**：Health Evaluator 独占 `health_status` 的写权，消除多路径竞态；C-08 的证据表设计让"为什么是这个状态"可追溯。
  - **数据库层强制**：`CHECK` 约束在 T3 / T8 两个冒烟用例中被验证，错误语义写不进库。
  - **与既有裁决一致**：C-05 与 C-08 已经把这条路径定死，本 ADR 是对已生效裁决的完整化与固化，而不是新开一条路。
- **缺点**：
  - **需要维护派生态 `runtime_status` 的同步**：合成规则散落在多处时容易漂移，需要单一实现点。
  - **状态更新链路多一跳**：证据 → Evaluator → `health_status` → `runtime_status`，比"谁发现谁直接改"多一次异步处理，观测延迟略增。
  - **排查链路更长**：控制台显示 `offline` 时，要回溯 `agent_health_evidence` 才能知道是心跳超时还是探测失败。
  - **需要明确"派生态只读"的实现约束**：`runtime_status` 若被应用代码直接写入，合成规则即失效。
- **否决原因**：**不适用**（本方案为选定方案）。

### 方案 B：单一 status 字段混装 online/degraded/offline 与 active/disabled

- **优点**：
  - **表结构最简单**：只有一列，查询与展示逻辑都少一层。
  - **前端消费直接**：不需要区分"人写的"和"机器判的"。
  - 实现工作量最小。
- **缺点**：
  - **C-05 明确否决了这一方案**："三套 status 语义交叠（online/degraded/offline 与 active/disabled 混用）"。
  - **无法表达复合事实**：禁用一个不健康的部署时状态二选一。
  - **写入主体冲突**：操作者写 `disabled`、Health Evaluator 写 `offline`，两者写同一列 → 竞态与覆盖。
  - **错误码无法分离语义**：`30001` 与 `20014` 都变成"这个 status 值的不同含义"，SDK 侧无法给出稳定的处理建议。
  - **告警指标失去定义基础**：`heartbeat_lost` / `offline_duration_sec` 只能在观测态上定义，混装字段里"offline 持续了多久"会被人为的 `disabled` 污染。
- **否决原因**：这是 C-05 已经裁决淘汰的形态；混装字段的写入主体冲突是结构性的，不是纪律可以弥补的。

### 方案 C：以平台主动探测为主、被动上报为辅

- **优点**：
  - **证据来源单一**：只有 `probe` 一条路径写入状态，判定逻辑最简单，不存在优先级仲裁。
  - **不依赖智能体自觉**：智能体即使不实现心跳，平台也能通过 `health_path` 判定其可用性。
  - 与 `20008 HEALTH_CHECK_FAILED` 的探测语义一致，注册流程的探测与运行期的探测可以复用同一套代码。
- **缺点**：
  - **探测对象可能不是实例本身**：`health_path` 前面可能挂着负载均衡器，探测返回 200 不代表任一实例健康——这正是 C-08 把它排在最低优先级的根本原因。
  - **探测频率与探测质量冲突**：探测要频繁才能及时发现故障，但频繁探测又给智能体带来额外压力。
  - **探测结果滞后**：故障发生后，最长要等到下一次探测才能被发现，而 `heartbeat_interval_sec` 最短 10 秒（Manifest 下限）意味着心跳路径理论上能更快。
  - **丢失"实例自己知道"的信息**：智能体内部的降级（模型超时、队列积压）只有它自己知道，`status_report` 能上报 `reason`（如 `model_timeout`），探测拿不到这些。
  - 与已生效的 C-08 裁决相反——C-08 明确给出优先级顺序为 `status_report > heartbeat > probe`。
- **否决原因**：探测的可信度最低，把它作为主路径会让"健康"退化为"探测端点活着"；且与 C-08 已生效的优先级裁决直接冲突。

### 方案 D：三路证据各自直接改状态（无裁决器）

- **优点**：
  - **无延迟**：谁发现谁直接写，状态更新是同步的，没有 Evaluator 这一跳。
  - **实现最简单**：每个路径各写各的，互不干涉。
  - 与 C-08 裁决**恰好相反**，但保留了证据表。
- **缺点**：
  - **写入竞态**：三路同时到达时，最后写入者赢，同一时刻可能得到 `healthy` 也可能得到 `unhealthy`，结果不可预测。
  - **优先级无处表达**：C-08 要求的 `status_report > heartbeat > probe` 在这个模型下无法实现——每条路径都认为自己有最终发言权。
  - **`consecutive_fail` 无处计算**：该字段是"连续失败次数"，只有在单一裁决点按时间顺序消费证据时才能正确累加；多写入点各自维护会得出不同数字。
  - **难以解释状态**：控制台显示 `degraded` 时，无法回答"这是智能体自己说的，还是探测推断的"。
  - 违背"同一事实只在一个地方定义"这一全局原则（`docs/conflict-ledger.md` §0 的裁决原则 1）。
- **否决原因**：裁决器是"证据表"设计的必要配套；没有裁决器的证据表只是一张日志表。

## 影响与后果

### 正面

- **复合事实可表达且可存储**：期望态与观测态分列两处，`disabled` + `unhealthy`、`enabled` + `healthy`、`draft` + `unknown` 都能无歧义地存下来。
- **错误码语义稳定**：调用方看到 `30001` 就知道是观测态问题（该等、该重试），看到 `20014` 就知道是人为禁用（该换路径），处理策略不依赖对字段的额外理解。
- **错误数据进不了库**：T3 / T8 两个冒烟用例证明 `CHECK` 约束会拒绝 `'online'` 写进期望态、拒绝 `'offline'` 写进观测态；`docs/glossary.md` §3 的两条规则由数据库执行，而非依赖评审自觉。
- **状态可追溯**：`agent_health_evidence` 保留了每一路证据及其时间戳与 `detail`，排障时能回答"这个 `degraded` 是谁判的、什么时候判的、连续失败几次"。
- **告警指标有稳定的定义基础**：`heartbeat_lost` 与 `offline_duration_sec` 这两个指标只在观测态上计算，不会被人为的 `disabled` 污染。
- **控制台渲染口径统一**：`runtime_status` 是唯一的对外展示字段，`AgentSummary` / `AgentDetail` 只需要这一个字段就能回答"能不能调"。

### 负面 / 代价

- **状态更新多一跳**：证据写入与状态更新之间存在异步间隔，`runtime_status` 的更新有延迟；在心跳周期最短 10 秒的量级下，这个延迟可接受，但不能假设状态是实时的。
- **派生态需要同步维护**：`runtime_status` 由合成规则得出，若在多处独立实现，规则漂移会导致同一部署在不同页面显示不同状态。必须保证单一实现点。
- **排查路径变长**：界面上只有一个状态灯时，要定位原因需要下钻到证据表，而不是看一列状态就能判断。
- **`consecutive_fail` 的阈值需要调参**：阈值太小会抖动，太大会延迟故障暴露。这是一个需要实测的取值，不写进 Manifest（Manifest 里只写时间参数）。
- **派生规则与 DDL 强耦合**：合成规则改动必须同步改 `agent_deployments.runtime_status` 的 CHECK 约束（取值集变了就不能只改代码）。

### 后续需要做的

1. 实现 Health Evaluator：输入为 `agent_health_evidence` 中某实例的最近证据，输出为 `agent_instances.health_status` 与 `agent_deployments.runtime_status` 的一次写入；证据选择按 `status_report > heartbeat > probe`（`invoke` 来源按调用结果归入观测，但不覆盖高优先级来源）。
2. 实现 `consecutive_fail` 的累加与重置：在 Evaluator 内按 `(instance_id, source)` 顺序消费证据，连续失败计数达阈值才翻转观测态，收到成功证据时归零；阈值实现为平台侧常量并加注释说明取值理由。
3. 实现派生态 `runtime_status` 的同步器，**合成规则以本 ADR「派生态 `runtime_status` 的合成规则」一节为唯一来源**，放在单一模块中；`agent_deployments.runtime_status` 的写入只允许经由该模块，禁止业务代码直接赋值。
4. 在注册校验中实现平台规则 **R-01**：`health.offline_timeout_sec >= health.heartbeat_interval_sec * 2`，违反时返回 `20001 MANIFEST_INVALID`，`details.errors` 逐条给出 JSON Pointer 路径；该规则以 `docs/contracts/agent-manifest.schema.json` 的 `x-platform-rules` 为准。
5. 在 `docs/data/ddl-smoke-test.sql` 中补两个用例：**T9** 断言 `agent_deployments.runtime_status` 写入 `'healthy'` 被 `check_violation` 拒绝（派生态取值集不含 `healthy`）；**T10** 断言 `agent_health_evidence.source` 写入 `'heartbeat '`（带尾空格）或 `'sms'` 被拒绝（枚举外取值）。
6. 在 `docs/contracts/openapi.yaml` 的 `AgentSummary.runtime_status` 描述后补充合成规则摘要，使前端与 SDK 开发者无需阅读 ADR 即可正确渲染状态灯。
7. 在 `docs/glossary.md` §3 的状态表中，为每一组状态补注"由谁写入"（期望态＝人 / 观测态＝Health Evaluator / 派生态＝合成器 / 目录态＝目录服务 / 版本态＝生命周期服务），使写入主体在术语层即可见。
8. 在 `docs/adr/README.md` 的「决策一览」中登记本 ADR，并在 `docs/conflict-ledger.md` 的 C-05 与 C-08 两行的"裁决"列末尾补上"（ADR-0005）"标注，使裁决与 ADR 之间可双向索引。
9. **把期望态迁移端点的作用域下沉到部署粒度**（裁决 **C-80**，2026-12-15 追加）：本 ADR 的二分决策**方向不变**，但契约产物需要变更——`enableAgent` / `disableAgent` 原本挂在**智能体**粒度，而期望态的存储粒度是**部署**（`agent_deployments`），且同一 `(project, environment, agent)` 下允许**多条**非 `deleted` 部署（灰度前提）。智能体粒度的端点无法表达"仅停旧部署"，LF-08 的灰度收敛终态（单一版本 `weight=100`，其余 `disabled`）因此不可达。路径改为 `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/enable` 与 `.../disable`，operationId 改为 `enableDeployment` / `disableDeployment`，权限点 `agent:enable` / `agent:disable` **不变**。落到 `docs/contracts/openapi.yaml`、`docs/contracts/api-index.md` §4 / §5.2 / §7 / §10、`docs/domain/state-machines.md` §2.1、`docs/security/roles-permissions.md` §3 / §6、`docs/security/auth-security.md` §3、`docs/platform/audit-events.md` §5 / §6、`docs/platform/console-views.md` §4.2、`docs/engineering/runbooks/onboarding-agent.md` §7 / §13、`docs/engineering/runbooks/incident-response.md` §3。
10. **在 `docs/domain/state-machines.md` §2.1 补齐期望态迁移的规则细节**：① **目标态幂等**——目标态已达成时返回 HTTP 200 且 `data.changed = false`，**不写库、不写审计**（新增不变量 I-19）；② 非法迁移统一 `20012 DEPLOYMENT_STATE_INVALID`，`details` 必含 `current_state` / `attempted_action` / `allowed_actions`（`allowed_actions` 只列端点可触发的动作，供调用方判断按钮可用性，I-20）；③ 迁移用**乐观锁**实现（`UPDATE ... WHERE status = $from_status`），未命中则重读并按真实态报错，**绝不覆盖**并发方的意图（I-21）；④ 期望态迁移的作用域是部署而非智能体（I-18）。
11. **区分观测侧与期望侧的审计动作名**（裁决 **C-80**）：`deployment.enable` / `deployment.disable` 的语义**收窄**为"部署期望态迁移"，`detail` 增 `from_status` / `to_status`；观测侧的人工覆盖动作 `offlineAgent` / `onlineAgent` 改用**新动作名** `agent.offline` / `agent.online`，按规则 A-12 登记进 `docs/platform/audit-events.md` §5 的枚举表（枚举表是动作名的唯一真源）。二者不得混用：前者改期望态，后者只写观测证据。

## 附：状态写入主体一览

| 字段                                               | 取值集                                                            | 写入主体                          | 是否可由 API 直接改写                                             |
| -------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------- |
| `agent_deployments.status`                         | `draft`/`registering`/`enabled`/`disabled`/`deprecated`/`deleted` | 操作者（经部署状态机）            | 是（经状态机校验，`20012 DEPLOYMENT_STATE_INVALID` 拦截非法迁移） |
| `agent_instances.health_status`                    | `unknown`/`healthy`/`degraded`/`unhealthy`/`unreachable`          | Health Evaluator                  | 否                                                                |
| `agent_deployments.runtime_status`                 | `online`/`degraded`/`offline`/`disabled`/`unknown`                | 派生态合成器                      | 否（只读）                                                        |
| `agent_health_evidence.source` / `observed_status` | 见 DDL CHECK                                                      | 心跳 / 探测 / 状态上报 / 调用观察 | 是（写入证据，不改状态）                                          |
| `agents.status`                                    | `active`/`archived`/`deleted`                                     | 目录服务                          | 是                                                                |
| `agent_versions.status`                            | `active`/`deprecated`/`retired`                                   | 版本生命周期服务                  | 是（受 `lifecycle.deprecate_after` / `retire_after` 约束）        |
