# ADR-0018：告警引擎的评估循环与指标数据源

- **状态**：Accepted
- **日期**：2026-12-23
- **决策者**：AgentVisor 架构组
- **相关**：[ADR-0002 契约冻结与单一真源](./0002-contract-freeze-and-single-source-of-truth.md)、[ADR-0004 Temporal 作为编排引擎](./0004-temporal-as-orchestration-engine.md)、[ADR-0010 事件总线与事务 outbox](./0010-event-bus-and-outbox.md)、[ADR-0013 ORM 与迁移工具](./0013-orm-and-migration-tooling.md)、[ADR-0016 版本化迁移链与迁移 Runner](./0016-versioned-migration-chain-and-runner.md)、[冲突裁决台账](../conflict-ledger.md)（C-29 / C-30 / C-58 / C-60）、[告警规则产品契约](../platform/alert-rules.md)、[可观测性契约](../platform/observability.md)、[未决问题台账](../open-issues.md)（OI-06）

## 背景

[告警规则契约](../platform/alert-rules.md) 用 R-01 ~ R-42 把告警引擎的行为写得很完整：`expr` 由平台预置、变量在求值前注入、租户过滤强制注入、连续 2 次触发、连续 3 次恢复、60 秒评估周期、`firing → acked → resolved` 生命周期、通知重试 3 次。**规则是完备的，缺的是执行它们的东西。**

当前仓库里有三块"告警"，但**没有一块会自己产生告警**：

| 现状                                          | 位置                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------ |
| 规则 CRUD、实例列表、ack 端点                 | `apps/api/src/interface/alerting/`、`apps/api/src/application/alerting/` |
| 告警规则的产品契约（R-01 ~ R-42）             | `docs/platform/alert-rules.md`                                           |
| **评估循环（求值 → 去抖 → 状态流转 → 通知）** | **不存在**                                                               |

结果是 OI-06 的保守默认一直在生效：**引擎未上线前平台不产生任何告警实例**，控制台的告警列表必然为空。

### 真正的卡点：`metric_series` 是一张不存在的表

[OI-06](../open-issues.md) 之所以被登记为阻塞项，起因是 [C-29](../conflict-ledger.md) 的裁决原文：

> 告警引擎查平台 `metric_series` 而非直查 Prometheus

而 **`metric_series` 在 DDL 里根本不存在**。`docs/data/database-ddl.sql` 的 24 张表是：`tenants` / `platform_settings` / `projects` / `environments` / `project_members` / `agents` / `agent_versions` / `capabilities` / `agent_deployments` / `agent_instances` / `agent_credentials_inbound` / `agent_credentials_outbound` / `agent_health_evidence` / `agent_dependencies` / `agent_config_items` / `call_records` / `tasks` / `audit_events` / `event_outbox` / `alert_rules` / `alerts` / `orchestrations` / `orchestration_executions` / `idempotency_records`——**没有 `metric_series`**。

契约层同样没有它的形状。心跳上报内嵌的 `metrics` 是固定 4 字段闭集（`inflight` / `qps` / `memory_mb` / `queue_depth`），且 [可观测性 §4 的 O-09](../platform/observability.md) 明确把 `memory_mb` / `queue_queue_depth` 排除在平台指标目录之外。平台指标目录只有 8 个指标（`agent_call_total` / `agent_call_duration_ms` / `agent_errors_total` / `agent_inflight` / `agent_qps` / `agent_online` / `task_total` / `task_duration_ms`），且它们的对外形态是 `MetricsResponse.series[].points[].{ts, value}` —— **查询响应**，不是**存储记录**。

于是 C-29 的"平台 `metric_series`"处于一个尴尬的状态：它指向一个既没有表、也没有契约形状的东西。但 C-29 的**实质**是不能丢的——它裁决的是"告警引擎**不直查 Prometheus**，而是查平台自己的指标序列"，目的是让同名能力的语义在所有租户、所有入口下**一致**（R-06 的理由正是"一个租户的 `error_rate` 含 `debug`、另一个不含，阈值就失去可比性"）。

### 契约层其实已经指明了方向

三处独立的表述指向同一个答案：

1. **R-10**（告警规则 §3）：表达式执行前，引擎**强制注入** `tenant_id` 过滤（**与对外指标查询同源要求，C-30**）。
2. **C-30**（台账）：对外指标走平台 `metric_query` 服务强制注入 tenant 过滤；**Prometheus 仅作内部源，不直接暴露**。
3. **C-29**（台账）：告警引擎查**平台**指标序列**而非直查 Prometheus**。

也就是说：**"平台指标序列"这个概念早就存在了**——它就是 `metric_query` 服务加租户过滤后的查询结果。C-29 里的 `metric_series` 当时是在用一个**尚未落地的表名**指代这个概念。C-30 已经明确"Prometheus 仅作内部源"，因此"引擎直查 Prometheus"（OI-06 的候选 B 原话）**与 C-30 直接冲突**——而 C-30 是已裁决的、且被 O-23 / O-24 / O-27 三条可观测性规则反复加固的。

代码侧也已有对应物：`apps/api/src/application/observability/metric-query.usecase.ts` 定义了 `MetricQueryPort`（`queryRange`），`apps/api/src/infrastructure/observability/prometheus-metric-query.ts` 是它的 Prometheus 实现，且该实现的注释里写着"**换后端（M3 之后可能换成平台自建的 `metric_series`）只换基础设施层的实现**"——**这行注释正是 OI-06 的困惑在代码里的化石**。

### 一个必须先说清的事实：告警要的查询形状与控制台不一样

控制台的 `getAgentMetrics` 走 `metric-catalog.ts` 的 `buildMetricQuery`，产出**按 agent 展开的原始序列**（`queryRange`）。告警要的却是 [告警规则 §4](../platform/alert-rules.md) 的**能力级聚合**——例如 `error_rate` 是

```
sum(rate(agent_errors_total{tenant_id="$tenant_id",...,call_kind!="debug"}[WINDOW]))
  / sum(rate(agent_call_total{...,call_kind!="debug"}[WINDOW]))
```

这是**瞬时标量**（一个数），不是时间序列（一条序列）。所以本 ADR 要回答的**不只是**"查哪里"，还有"查什么形状的查询、用什么端口承载、租户隔离怎么保证、引擎在哪跑、失败怎么降级"。

---

## 决策

**不新建 `metric_series` 物理表。告警引擎通过平台的指标查询路径取数，与对外指标查询同源、同租户过滤纪律。**

### 决策 1：C-29 的 `metric_series` 重新解释为**概念**，不是**表**

1. C-29 裁决中的"平台 `metric_series`"**解释为"平台的指标序列"**——即平台 `metric_query` 服务在强制租户过滤后返回的查询结果。**不创建同名物理表**。
2. C-29 的**实质**（每个平台能力名有唯一 PromQL 语义、`expr` 用户不可自定义）**完整保留**，其落点从"表"移到"查询层的唯一语义表"（决策 4 / 5）。
3. 该重新解释**修订** C-29 中"查平台 `metric_series`"的字面表述，并在台账中以 **C-118** 显式记录修订关系（不删除、不改写 C-29 原文）。

> **为什么不是"漏了一张表没建"**：如果 C-29 的本意是一张物理表，那么它会同时给出表结构、写入路径、采集器与保留策略——C-29 一个都没有给，而 C-30 明确说"Prometheus 仅作内部源"。一张"平台自建的时序表"若要承载 `agent_call_total` 这类**由智能体 remote-write 直连 Prometheus** 采集的指标，平台就必须自己再实现一遍采集 + 存储 + 保留——这正是 C-30 已经排除掉的"直接暴露 Prometheus"路径的对偶版本。C-29 更合理的读法是"平台对外提供的**那一套**指标序列"，而不是"平台自己再存一份"。

### 决策 2：引擎经**平台指标查询路径**取数

4. 告警引擎**不得**持有 Prometheus 地址、**不得**自行构造 PromQL 直查。它经由平台的指标查询端口取数，与对外指标查询走**同一条代码路径**（同一个基础设施适配器、同一套错误映射、同一套租户过滤注入）。
5. 因此 R-10 的"与对外指标查询同源"由**代码结构**保证，而不是靠"两处实现记得保持一致"的约定。
6. 若将来指标后端更换（Prometheus → 别的），**只换基础设施层实现**，引擎与对外查询**同时**切换——这是决策 1 的直接收益：不存在"控制台已切、告警还在查旧库"的中间态。

### 决策 3：新增**瞬时查询**端口（聚合标量），与区间查询并列

7. 现有 `MetricQueryPort` 只有 `queryRange`（返回序列）。告警需要**瞬时聚合查询**：返回**一个标量**。为此在平台指标查询端口上新增 `queryInstant(query): Promise<number | null>`。
8. `queryInstant` 的语义：
   - 返回**单个数值**（引擎比较的对象）；
   - **无结果**时返回 `null`（对应 PromQL 的"空结果"与"分母为 0"）；
   - 表达式**语法错误 / 后端不可用** → 抛错，**不得**返回 `null`。
9. `null` 与"抛错"必须严格区分——决策 12 依赖这个区分。

> **为什么 `null` 与抛错要分开**：PromQL 的"空结果"（如 `offline_duration_sec` 在线时无结果、比值型表达式分母为 0）是**正常的业务状态**，按 R-40 应按 0 处理、不触发。而"表达式写错了"是**故障**，把它当 0 会让引擎认为"条件不满足"，进而触发恢复去抖——这正是决策 12 要防的事故。

### 决策 4：能力模板表是**代码里的唯一真源**，与文档逐条对齐

10. 告警规则 §4 的 **7 个能力名 → PromQL 模板**对照表，落成代码真源（例如 `packages/alert/src/domain/alert-capability.ts` 的 `ALERT_CAPABILITIES`），每个能力一条模板 + `[WINDOW]` 占位符 + 默认窗口 + 聚合方式 + 单位。
11. 模板表与 `docs/platform/alert-rules.md` §4 **逐条比对**，由门禁脚本守护（新增或扩展 `tools/contract-check/check_metric_catalog.py`）。这是"文档是契约、代码实现它"在告警侧的落法，与 `metric-catalog.ts` 的做法一致（该文件已经说明了"为什么不直接读 openapi"的同一道理）。
12. **告警引擎求值时使用的表达式由能力模板 + 变量注入 + 窗口展开生成**；`alert_rules.expr` 是**落库时的展开结果**（R-08：窗口已展开），用于排障时直接复制到 Prometheus 验证。

### 决策 5：变量注入的安全规则

13. R-09 的四个变量（`$tenant_id` / `$project_id` / `$agent_id` / `$deployment_id`）在**求值前**注入，**不落库**。注入的**值只能来自平台生成的 ID**：
    - `$tenant_id` ← `alert_rules.tenant_id`；
    - `$project_id` ← `alert_rules.project_id`；
    - `$agent_id` ← 由 `target_type` 解析出的 agent 集合，形如 `agt_a|agt_b`（**正则 alternation**，不是纯字符串）；
    - `$deployment_id` ← `target_type='deployment'` 时的部署 ID。
14. 引擎在注入前**必须校验**每个 ID 的**前缀与字符集**（平台 ID 形如 `agt_` + 26 位 Crockford Base32；部署形如 `dep_`）。校验不通过 → **该条规则本轮评估失败并记录日志**，**不注入、不求值**。
15. **禁止**把任何用户提供的文本拼进 PromQL。表达式模板本身是**平台代码**里的常量，变量位置是**结构化替换**而非字符串拼接——这是 Prometheus 注入防护的底线。
16. `target_type='project'` 时 `$agent_id` 是"本项目下所有 agent 的 alternation"；该集合为空 → 本轮**不评估**（无可评估对象），**不**当作"条件不满足"。

> **为什么 alternation 要校验**：一个 alternation 里若有 500 个 agent，表达式会长到几百 KB，Prometheus 侧解析成本与查询成本都会失控。因此引擎对 alternation 的**长度**设上限（与 [可观测性 §8 的 O-26](../platform/observability.md) 时间跨度限幅同源），超限时**分批评估**而不是截断——截断会让部分目标**静默失去告警覆盖**，那比慢更危险。

### 决策 6：评估循环在**独立进程** `apps/worker-alert` 里

17. 告警引擎是**独立可部署单元** `apps/worker-alert`，与 `apps/worker-health` / `apps/worker-outbox` 同构，评估周期 **60 秒**。
18. **不放在 API 进程里做定时器**：API 的扩缩容会让评估频率随副本数漂移；多副本还会导致**同一规则被同时评估**（去抖计数被并发写坏、`firing` 实例可能被建出两条）。独立进程给出**单写者**语义。
19. 评估循环的周期、启动时的**首轮延迟**、以及"上一轮还没跑完"的处置（跳过本轮，不并发）都写在 `apps/worker-alert` 的实现里，并由单元测试覆盖。
20. 引擎**不产生 HTTP 副作用**给用户；它写 `alerts` 表、`audit_events`（状态迁移）与 `event_outbox`（事件）。

### 决策 7：租户枚举与**单租户失败隔离**

21. `tenants` 表**不在** RLS 覆盖范围内（DDL §12 的 RLS 表清单里有 `alert_rules` / `alerts`，但没有 `tenants`——`tenants` 本身也没有 `tenant_id` 列）。因此引擎用一次**跨租户事务**（`withTenantTransaction(pool, { tenantId: null })`）**只读**枚举租户 id。
22. 枚举之后，**每一个租户**的评估都在**独立的、带该租户上下文**的事务里进行（`set_config('app.tenant_id', ...)`），使 RLS 与应用层的 `tenant_id` 条件**双重生效**。
23. **单个租户的评估失败不影响其它租户**：失败只影响该租户本轮，记录日志并进入下一轮；引擎**整体不退出**。
24. 引擎连接使用的应用角色必须满足 DDL §12 的要求（`NOSUPERUSER` + `NOBYPASSRLS`）——超级用户会绕过 RLS，跨租户枚举与单租户隔离都随之失效。

### 决策 8：去抖与恢复参数沿用 R-15 ~ R-19，**不新增可调项**

25. 触发去抖 **N=2**、恢复去抖 **M=3**、评估周期 **60s**、通知重试 **3 次指数退避**——全部沿用 [告警规则 §6](../platform/alert-rules.md) 的既有默认值，**不引入**新的可配置项。
26. 离线类能力（`heartbeat_lost` / `offline_duration_sec`）的"连续次数"以**评估周期**计（R-19）：60s 周期 + M=3 ≈ 要求持续离线 3 分钟。
27. **去抖计数存在哪里**是本决策唯一需要新增的东西。裁决：**计数挂在 `alert_rules`（规则）一侧，不挂 `alerts`（实例）一侧**——

    | 列                           | 位置 | 含义                                  | 何时变化                         |
    | ---------------------------- | ---- | ------------------------------------- | -------------------------------- |
    | `alert_rules.strike_count`   | 规则 | 连续满足条件但**未达 N** 的评估次数   | 条件满足 → +1；条件不满足 → 归零 |
    | `alert_rules.recovery_count` | 规则 | 连续不满足条件但**未达 M** 的评估次数 | 条件不满足 → +1；条件满足 → 归零 |

    两列 `INT NOT NULL DEFAULT 0`，随实例状态的迁移在**同一事务**内更新。

    > **为什么不能挂在实例上**：未达 N 次时**还不存在实例**（R-15 的静默期——"不创建实例、不发通知"），计数无处可放；而恢复侧在实例尚为 `firing` 时才有恢复计数，`resolved` 后计数随实例一起归零。规则级计数是唯一能同时承载"触发前"与"恢复前"两个阶段的位置。
    >
    > **为什么规则级是正确粒度**：一条规则的评估目标由 `target_type` / `target_id` 唯一确定——`deployment` 目标是一条规则对一个部署，`agent` 目标是一条规则对一个 agent 的部署集合，`project` 目标是一条规则对本项目的集合。计数是"这条规则这一目标"的连续次数，规则级计数恰好一一对应。

28. 计数与状态的**归零时机**必须严格：
    - 条件满足且 `strike_count` 达到 N → **创建**实例（`firing`），`strike_count` 归零、`recovery_count` 归零；
    - 条件满足但未达 N → `strike_count` +1，**不创建实例**；
    - 条件不满足且实例为 `firing` / `acked`，`recovery_count` 未达 M → `recovery_count` +1，**实例保持原状态**（R-16）；
    - 条件不满足且 `recovery_count` 达到 M → 置 `resolved`，`recovery_count` 归零（R-17）；
    - 条件满足且实例为 `firing` → 更新 `metric_value` / `message`，**不新建**实例（R-36），两个计数归零。

### 决策 9：实例生命周期与抑制

29. **同一条规则 + 同一个目标**在任一时刻**最多一条 `firing` 实例**（R-36）：条件再次满足时更新既有实例的 `metric_value` 与 `message`，**不新建**。
30. `resolved` 是**终态**（R-22）：条件再次满足时**新建**一条实例，不复用已 resolved 的实例。
31. 规则被禁用（`enabled=false`）时**不再评估**，**已存在的 `firing` 实例不会被自动 resolve**（R-21）——禁用不是恢复。
32. `acked → firing` 的回退（R-18）：条件再次连续满足 N 次 → 回到 `firing`，清空 `ack_by` / `ack_at`，`started_at` **不变**（保持首次触发时刻），并**重新通知**。

### 决策 10：ack 归 **API**，不归引擎

33. `ack` 是**用户动作**，由 `POST /v1/alerts/{alert_id}/ack` 端点执行（R-41：幂等、只写一次审计）。**引擎绝不 ack**。
34. 引擎在状态流转时**不得**清空他人已写的 `ack_by` / `ack_at`，除非发生 R-18 的 `acked → firing` 回退（该回退**本来就要**清空）。

### 决策 11：通知语义

35. `channels` 为**空数组** → 规则照常评估、照常产生实例与状态流转，但**不发任何通知**（R-32）。
36. 渠道投递失败**不影响**状态流转（R-34）：实例仍按去抖规则正常 `firing` / `resolved`，失败只体现在 `notify_state` 上。
37. 投递重试 **3 次**、指数退避，仍失败则 `notify_state.<channel>.state='failed'` 并保留 `last_error`（R-35）。
38. `console` 渠道**永远可达**（控制台读的是 `alerts` 表本身），因此它没有投递失败的可能；`webhook` / `email` / `im` 是外部投递。
39. 通知的**幂等键**为 `(alert_id, 状态迁移)`——同一次状态迁移（例如 `firing` 的首次通知、`resolved` 的通知）只投递一次，即使引擎重启重试也不重复。这直接落实 [ADR-0010](./0010-event-bus-and-outbox.md) 决策 5 的"消费端按 `event_id` 幂等"义务。

### 决策 12：**查询失败 ≠ 条件不满足**（降级语义）

40. 指标后端不可用、表达式错误、租户上下文缺失等**任何"这一轮没拿到数"**的情况 → **本轮评估失败**：
    - **不**创建实例、**不**修改已有实例、**不**累加 `strike_count` / `recovery_count`；
    - 记日志并进入下一轮。
41. **特别地**：指标后端故障**不得**被解释为"条件不满足"。若如此，M=3 的恢复去抖会在后端故障满 3 分钟后把**全部** `firing` 实例误判为 `resolved`——一次指标后端的抖动会引发**全平台告警的假恢复**，进而让上游的抑制与通知逻辑全部失效。
42. 反向同理：查询成功但**无结果**（`null`）按 R-40 当 **0** 处理（不触发 `gt` 类规则），这属于**正常的业务状态**，与第 39 条的"失败"是**两件事**。
43. 该区分由 `queryInstant` 的返回值形状（`number` / `null` / 抛错）承载（决策 3 第 8 / 9 条），并由单元测试逐条断言。

### 决策 13：事件与审计

44. 告警实例的**状态迁移**写入 `audit_events`（`action='alert.trigger'` / `alert.resolve'`），与告警管理切片的审计口径一致。
45. `alert.triggered` / `alert.resolved` 两类事件写入 `event_outbox`（[ADR-0010](./0010-event-bus-and-outbox.md)），`dedupe_key` 按 ADR-0010 决策 2 的构造规则给出。
46. 引擎**不直发** broker——只写 outbox 表，由 `worker-outbox` 发布（ES-74）。

### 决策 14：共享逻辑落在 `packages/alert/`

47. 告警的**领域逻辑**（能力模板表、去抖判定、状态机、变量注入与校验、量纲校验）落到新建的 `packages/alert/`（ES-04：`packages/*` 才是跨 app 的共享单元，apps 之间**不得**互相依赖）。
48. `apps/api`（规则 CRUD、实例列表、ack）与 `apps/worker-alert`（评估循环）**共享** `packages/alert`。
49. 现有 `apps/api/src/domain/alerting/*` 与 `apps/api/src/application/alerting/*` 中**纯领域**的部分**上提**到 `packages/alert/src/domain/`；**依赖数据库**的部分（仓储实现）留在 `apps/api/src/infrastructure/alerting/`，引擎侧另配一份实现（`packages/alert/src/infrastructure/` 或 `apps/worker-alert` 内的适配器）——**同一张表的两套实现必须共用同一套 SQL 片段常量**，否则两边会漂移。

### 决策 15：`metric-query` 空壳补齐为平台指标查询服务

50. `apps/api/src/metric-query/`（现为 114 + 62 行的空壳）补齐为**平台指标查询服务**的实现：把 `MetricQueryPort` 的实现从 `apps/api/src/infrastructure/observability/prometheus-metric-query.ts` **提升**为该服务的正式实现，并让 `apps/worker-alert` 通过 `packages/` 共享的端口访问它。
51. 由于 `apps/*` 之间**不得**互相依赖（ES-04），指标查询端口与其基础设施实现**必须**上提到 `packages/`（例如 `packages/metrics/`），由 `apps/api` 与 `apps/worker-alert` 共同依赖。

---

## 备选方案

### 方案 A：不建表，走平台指标查询路径（选定）

- **做法**：决策 1 ~ 15 全部采纳。
- **优点**：
  - **零新增存储**：不引入采集器、不引入时序表、不引入保留策略与分区，DDL 与迁移链零改动（决策 8 那一处 `alert_rules` 两列除外）。
  - **C-29 的实质完整保留**："每个能力名唯一 PromQL 语义"从表上移到代码里的能力模板表，落点更靠前、更难漂移。
  - **与 C-30 一致**：引擎不碰 Prometheus，与"Prometheus 仅作内部源"的口径统一，OI-06 候选 B 的"直查 Prometheus"被明确否决。
  - **控制台与告警必然一致**：二者走同一条查询路径、同一套租户过滤、同一批底层指标；口径分裂在结构上被排除。
  - **后端可替换**：换指标后端时引擎与对外查询**同时**切换，不存在中间态。
  - **降级语义清晰**：决策 12 的"失败 ≠ 不满足"有明确的类型承载（`number` / `null` / 抛错）。
- **缺点**：
  - **每次评估都要打指标后端**：一个租户有 R 条规则，评估周期 60s，就是每分钟 R 次查询；规则多时需要限流/并发控制（决策 5 的 alternation 分批与查询并发上限）。
  - **多一次网络往返与一次降级判断**：告警路径比"读本地表"多一跳。
  - **需要新增 `packages/metrics/` 与 `packages/alert/` 两个包**：包结构与依赖图变大。
  - **`alert_rules` 要加两列**（决策 8）：DDL 与迁移链要动一次。
- **否决原因**：**不否决，即选定方案。** 它的成本（网络往返、两个新包）是**可见且可控**的工程量，而它避免的是"平台自建第二套指标存储"——那是一笔**架构性**的长期负债：两套存储意味着两套采集、两套保留策略、两套故障模式，以及"控制台读 A、告警读 B"的永久性口径风险。

### 方案 B：建 `metric_series` 时序表 + 平台自建采集器

- **做法**：OI-06 候选 A。在 DDL 里加 `metric_series` 表（`tenant_id` / `metric` / `labels` / `ts` / `value`），平台自己按周期把指标点写入该表，告警引擎**只读**该表。
- **优点**：
  - **告警读的是本地表**：查询延迟低、无网络往返、无指标后端故障模式；告警的可用性不再依赖 Prometheus 的可用性。
  - **多租户隔离由表的 `tenant_id` + RLS 保证**：与 C-29 的字面表述完全对齐，不需要重新解释。
  - **查询形状自由**：本地表可以直接写"最近 N 分钟的聚合"，不受 PromQL 语法限制。
- **缺点**：
  - **要自己承担一整套采集与存储**：平台必须实现采集器、写入路径、保留策略、分区与归档。这与"指标由智能体 remote-write 直连 Prometheus 采集"（[可观测性 §4](../platform/observability.md)）的既有设计**正面冲突**——要么平台**双写**（采集器既写 Prometheus 又写自己的表），要么平台**接管**采集（改掉 remote-write 直连）。
  - **两份数据源必然对不齐**：Prometheus 里的序列与 `metric_series` 里的序列在采集延迟、补写、重试之后会有差异。告警按哪份算、控制台按哪份显示，是一个**永久性**的口径问题——而这正是 C-29 要消灭的东西。
  - **存储成本与保留策略是新的长期负担**：高频指标 × 多租户 × 长保留期。
  - **多一套故障模式**：自己的表也要监控、也要备份、也要迁移。
  - **C-29 的重新解释反而更别扭**：若最终建了表，C-29 的原文就**不需要**重新解释——也就是说，方案 B 保留了 C-29 的字面，但代价是上面五条。
- **否决原因**：它用**架构性负债**换**运行时便利**。告警路径多一次网络往返是可接受的（决策 12 已经把"后端不可用"的处置定义清楚了：跳过本轮，不误判）；而"平台自己维护第二套时序存储"是**不可逆的方向性选择**——它把一个本可以换后端的问题，变成了一个要长期养两套数据的问题。更关键的是它与既有设计（remote-write 直连 Prometheus、C-30 的"Prometheus 仅作内部源"）**正面冲突**，需要连带推翻已裁决的条款。

### 方案 C：引擎直查 Prometheus

- **做法**：OI-06 候选 B 的字面表述——不建表，也不走平台 `metric_query`，引擎自己拿 Prometheus 地址直查。
- **优点**：
  - **实现最省事**：引擎自己拼 PromQL、自己注入租户过滤，链路最短。
  - **无跨进程依赖**：不需要把指标查询服务做成可共享的包。
- **缺点**：
  - **与 C-30 直接冲突**：C-30 已裁决"Prometheus 仅作内部源，不直接暴露"。引擎直查 Prometheus 就是在平台内部**再开一条**绕过 `metric_query` 的路——它虽然不对租户暴露，但**对平台自己的代码**暴露了后端，破坏了"租户过滤由服务端统一注入"的单点纪律。
  - **租户过滤会分叉**：过滤逻辑要在两处实现（`metric-query.usecase.ts` 与引擎），一旦分叉，"控制台看到的"与"告警算出来的"就可能不一致——**这正是 C-29 最初要解决的问题**。
  - **错误映射分叉**：Prometheus 的"HTTP 200 + `status: error`"这个坑（`prometheus-metric-query.ts` 的注释专门讲了）在引擎侧要重新踩一遍。
  - **决策 12 的降级语义无处安放**：两条路径各自定义"查询失败"，跨路径比较时无从对齐。
- **否决原因**：**与已裁决的 C-30 冲突**，且它把 C-29 要消灭的"语义分叉"从一个位置复制到两个位置。它是三个候选里唯一一个**不能靠重新解释 C-29 来成立**的——C-29 说"查平台指标序列而非直查 Prometheus"，方案 C 恰恰是"直查 Prometheus"。

---

## 影响与后果

### 正面

- **OI-06 的四个候选被收敛为一个可实现的方案**：数据源、查询形状、隔离、降级、生命周期、通知六件事全部有确定答案，M3 的出口判定（"告警能真的触发"）有了落地路径。
- **C-29 的实质被保留且落点更硬**：唯一 PromQL 语义从"表"移到"代码里的能力模板表"，并由门禁逐条比对文档——比一张没人读的第二份存储更可靠。
- **口径分裂在结构上被消除**：控制台与告警走同一条查询路径，R-06 的"同名能力语义一致"不再依赖人为纪律。
- **降级语义被显式定义**（决策 12）："查询失败"与"条件不满足"是两种类型、两种处置，杜绝了"后端抖动 → 全平台假恢复"这一类事故。
- **单写者语义**（决策 6）：独立进程保证去抖计数不会被多副本并发写坏。

### 负面 / 代价

- **每轮评估都要打指标后端**：规则数 × 每分钟 = 后端查询量。需要查询并发上限与失败退避（决策 5、12）。
- **两个新包**：`packages/metrics/`（指标查询端口 + 基础设施实现）与 `packages/alert/`（告警领域逻辑）。包结构变大，`jest.config.ts` 的 `moduleNameMapper` 与各包的 `package.json` / `tsconfig` 都要跟着加。
- **`apps/api` 的告警代码要上提**：`apps/api/src/domain/alerting/*` 与 `application/alerting/*` 中的纯领域部分迁到 `packages/alert/src/domain/`，这是一次**搬迁**（不是重写），要保证测试同步迁移、覆盖率不掉。
- **DDL 要动一次**：`alert_rules` 新增 `strike_count` / `recovery_count` 两列（决策 8），并同步 `database-ddl.sql` 真源。**迁移链走 N-42 的「基线再生成窗口」**——本项目**尚未首次生产部署**，因此按"改真源 → 重新生成基线"同步 `0001_baseline.sql`（`python tools/contract-check/regen_baseline_ddl.py`），**不新增** `0002_*.sql`：新增增量迁移会让 NM-3 的「基线 DDL 块 ↔ `database-ddl.sql` **逐字节一致**」门禁直接变红，而窗口期根本没有增量迁移的语义需求。
- **`metric-query.usecase.ts` 的过期注释要改**：`MetricQueryPort` 上"（M3 之后可能换成平台自建的 `metric_series`）"这句注释在本裁决下已失效，必须删改——留着它等于在代码里留一个已被推翻的承诺。
- **能力模板表是第二份"能力语义"**：§4 的文档表与代码表并存，需要门禁逐条比对，否则会漂移。这是"文档是契约"的固有代价，本次用门禁把它变成可检的。

### 后续需要做的

1. ~~**新建 `packages/metrics/`**：把 `MetricQueryPort` 从 `apps/api/src/application/observability/metric-query.usecase.ts` 上提为包的端口（新增 `queryInstant`），把 `PrometheusMetricQuery` 上提为包的实现；`apps/api` 与 `apps/worker-alert` 共同依赖。~~ —— **已完成（2026-12-24）**：落为 `packages/metrics/`（端口 `metric-query.port.ts` + 实现 `prometheus-metric-query.ts`）；`queryInstant` 按决策 3 落地，`null`（无结果）与**抛错**（故障）是两个可区分的结果（`TC-METRIC-INST-1` ~ `TC-METRIC-INST-14`）。
2. ~~**在 DDL 与迁移链中给 `alert_rules` 加 `strike_count` / `recovery_count` 两列**：改 `docs/data/database-ddl.sql`（真源），再按 **N-42 的基线再生成窗口**重新生成 `docs/data/migrations/0001_baseline.sql` 的 DDL 块（`python tools/contract-check/regen_baseline_ddl.py`），**不新增** `0002_*.sql`；同步 `alert-rules.md` §2 的字段规范表与 §12「引擎的运行形态」。~~ —— **已完成（2026-12-24）**：真源 `docs/data/database-ddl.sql` 加两列，按 N-42 的基线再生成窗口同步 `docs/data/migrations/0001_baseline.sql`（**未新增** `0002_*.sql`）；`alert-rules.md` §2 与 §12 已同步。
3. ~~**新建 `packages/alert/`**：能力模板表（§4 的 7 条）、去抖判定、实例状态机、变量注入与 ID 校验、量纲校验；把 `apps/api/src/domain/alerting/*` 的纯领域部分上提至此。~~ —— **已完成（2026-12-24）**：落为 `packages/alert/`——`domain/`（能力模板表、去抖状态机、变量注入与 ID 校验）、`application/`（评估用例、通知分发、并发控制）、`infrastructure/`（SQL 实现）；`apps/worker-alert` 与 `apps/api` 共同依赖它（ES-04）。
4. ~~**扩展门禁 `tools/contract-check/check_metric_catalog.py`**：增加"§4 能力模板表 ↔ 代码 `ALERT_CAPABILITIES`"的逐条比对（能力名、模板、默认窗口、单位四列），并断言 7 个能力名与 `alert_rules.metric` 的 CHECK 约束一致。~~ —— **已完成（2026-12-24）**：门禁扩为 **MC-8 ~ MC-11**——能力名三方一致（代码 / 文档 §4 / DDL CHECK）、模板逐字一致、默认窗口逐字一致、单位与聚合方式逐字一致。
5. ~~**实现 `apps/worker-alert`**：60s 评估循环（决策 6）、跨租户枚举 + 单租户事务（决策 7）、单租户失败隔离（决策 23）、去抖与恢复（决策 8）、状态流转（决策 9）、通知（决策 11）、事件与审计（决策 13）。~~ —— **已完成（2026-12-24）**：落为 `apps/worker-alert`（独立进程、60s 循环、跨租户**只读**枚举 + 逐租户事务、单租户失败隔离、去抖与恢复、状态流转、通知、事件与审计）。
6. ~~**补单元测试**，逐条覆盖决策 12 的降级矩阵：查询成功有值 / 查询成功无结果（`null`）/ 查询抛错 / 空 alternation / ID 校验失败 / alternation 超长分批——**每一格都要有一个断言**。~~ —— **已完成（2026-12-24）**：降级矩阵**每一格都有断言**（`TC-ALERT-UC-1` ~ `TC-ALERT-UC-7`）；引擎族共 **174** 条用例，取数出口另 **20** 条（`TC-METRIC-*`），合计 **194** 条编号用例。
7. ~~**删除 `metric-query.usecase.ts` 里关于"可能换成平台自建的 `metric_series`"的注释**（决策 1 的代码侧收尾）。~~ —— **已完成（2026-12-24）**：过期注释已删除，代码里不再留已被推翻的承诺。
8. ~~**在 `docs/platform/alert-rules.md` 补一节「引擎的运行形态」**：评估周期 60s、独立进程、租户枚举方式、降级语义（决策 12）、通知幂等键（决策 39）。~~ —— **已完成（2026-12-23）**：落为 `alert-rules.md` §12 与规则 **R-43 ~ R-48**。
9. ~~**在 `docs/operations/config-env.md` 登记引擎所需配置**：`ALERT_EVALUATION_INTERVAL_SEC`（默认 60）、`ALERT_QUERY_MAX_CONCURRENCY`、`ALERT_QUERY_TIMEOUT_MS`、`ALERT_ALTERNATION_MAX_ENTRIES`；并补进 `packages/config` 的 zod schema（**当前 schema 缺 `EVENT_BUS_*` 与 `TEMPORAL_*` 两组，见 worker 勘察结论**，本条只加告警组）。~~ —— **已完成（2026-12-24）**：`config-env.md` §12 登记 `ALERT_` 组 **5** 个变量（含 `ALERT_WEBHOOK_URL`）并新增规则 **CF-19 ~ CF-21**；`packages/config` 的 zod schema 同步补齐告警组（ES-51）。
10. ~~**在台账新增 C-118**（修订 C-29）、并在 `docs/open-issues.md` 关闭 OI-06（保留条目、标记已裁决、填「裁决 / 落地位置 / 当前状态」三行）。~~ —— **已完成（2026-12-23）**：台账新增 **C-118**（记录对 C-29 的修订关系，**不改写 C-29 原文**）；`open-issues.md` 的 OI-06 保留条目并标记已裁决，三行齐备。
11. **补真实数据源的契约测试**（OI-06 解除条件 ④，仍**未完成**）：把当前用 `psql` 直接插夹具的 `AL-11` 实栈自检，改为"写入指标 → 等待评估周期 → 断言 `alerts` 出现实例"的闭环。第 5 条的 `apps/worker-alert` **已落地**，剩下的只有**实栈闭环本身**——单元与契约层已把降级矩阵的每一格钉死，但**跨进程的端到端时延**（写入 → 60s 周期 → 落库）尚未在实栈上验证过。
12. ~~**在 `VERIFICATION.md` §19 的限制表更新 L-3 / L-17 之外新增一条**：本 ADR 落地前，告警引擎仍不产生实例（OI-06 保守默认仍生效）。~~ —— **已完成（2026-12-23）**：落为 `VERIFICATION.md` §19 的 **L-22**。

---

## 修订记录

| 日期       | 修订内容                                                                                                                                                                                                                                                                                                                       | 依据                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| 2026-12-23 | 「负面 / 代价」第 5 条与「后续需要做的」第 2 条：把"新增 `0002_*.sql`、**不改** `0001_baseline.sql`"改为**按 N-42 的「基线再生成窗口」同步**——本项目尚未首次生产部署，改真源后重新生成基线即可；新增增量迁移会让 NM-3 的「基线 DDL 块 ↔ `database-ddl.sql` 逐字节一致」门禁直接变红。**决策与备选方案未动**。                  | [C-118](../conflict-ledger.md)、[迁移指南 N-42](../data/migration.md)      |
| 2026-12-23 | 「后续需要做的」第 8 / 10 / 12 条标注为**已完成**（落点：`alert-rules.md` §12 + R-43 ~ R-48、台账 C-118、`open-issues.md` OI-06、`VERIFICATION.md` L-22）；第 11 条补注"依赖第 5 条的引擎落地"。**决策与备选方案未动**。                                                                                                       | [C-118](../conflict-ledger.md)                                             |
| 2026-12-24 | 「后续需要做的」第 1 ~ 7、9 条标注为**已完成**（落点：`packages/metrics/`、`packages/alert/`、`apps/worker-alert`、门禁 MC-8 ~ MC-11、`config-env.md` §12 + CF-19 ~ CF-21、**194** 条编号用例）；第 11 条改注"引擎已落地、只差实栈闭环"；`alert-rules.md` §13 落地检查清单逐条勾选并拆为 13.1 ~ 13.5。**决策与备选方案未动**。 | [C-118](../conflict-ledger.md)、[告警规则 §13](../platform/alert-rules.md) |
