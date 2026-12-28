# ADR-0010：事件总线与 Outbox——at-least-once 交付 + 消费端幂等

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：[ADR-0002 契约冻结与单一真源](./0002-contract-freeze-and-single-source-of-truth.md)、[ADR-0009 多租户隔离](./0009-multi-tenant-rls-isolation.md)、[ADR-0011 可观测栈](./0011-observability-stack-otel-prometheus-loki.md)、[ADR-0014 平台不是智能体](./0014-platform-is-not-an-agent.md)、[冲突裁决台账](../conflict-ledger.md)、[术语表](../glossary.md)、[数据库 DDL](../data/database-ddl.sql)、[OpenAPI 契约](../contracts/openapi.yaml)

## 背景

AgentVisor 的控制台需要把后端发生的变化实时推给前端。旧文档给出的画面是「状态变更 → 推送 → 前端刷新」——[`docs/_archive/keshihua.md`](../_archive/keshihua.md) §3 在讨论实时推送时把事件总线的候选列为 Kafka / NATS / Redis Stream，并给出了这条数据流。推送到前端的通道在契约里也已经定型：`GET /v1/projects/{project_id}/events/stream` 是 SSE 兜底通道，与 WebSocket 通道推送同一批事件，支持 `Last-Event-ID` 断线续传，并支持 `event_types` 查询参数做事件类型过滤。

事件类型本身也已有固定目录。[OpenAPI 契约](../contracts/openapi.yaml) 的 `RealtimeEvent.event_type` 枚举了 19 个值，覆盖智能体生命周期、凭证、调用、任务、告警、配置与编排：

```
agent.online / agent.offline / agent.degraded / agent.disabled
agent.registered / agent.updated
credential.rotated / credential.revoked
call.started / call.finished / call.failed
task.created / task.updated / task.finished
alert.triggered / alert.resolved
config.updated
orchestration.started / orchestration.finished
```

但旧设计在"事件从哪来、怎么保证不丢、重复了怎么办"这三个问题上完全没有答案，而这三点恰恰是事件总线最容易出事的地方：

- **C-58**：`event_outbox` 表原本只有最小字段，**没有重试与去重机制**。裁决要求补 `tenant_id`、`dedupe_key UNIQUE`、`attempts`、`next_retry_at`、`dead_lettered_at`，并把交付语义定为 **at-least-once + 消费端幂等**。
- **双写一致性风险**：业务写（改 `agent_deployments.status`）与事件发布（推 `agent.online`）如果分属两个系统，就可能出现"状态已改但事件丢了"或"事件发了但状态没改"两种不一致。前者让控制台永久显示错误状态，后者让控制台显示并不存在的事实。
- **MQ 不可用时的行为未定义**。错误码表里已经有 `50005 MQ_UNAVAILABLE`（HTTP 503），其描述明确写着"事件写入失败走 outbox 重试，**不阻断主链路**"——这意味着事件发布失败**不能**让业务写失败，但也就意味着平台必须自己兜住失败的事件。
- **多租户隔离**：事件携带租户语义，一旦跨租户投递，控制台就会显示别的租户的智能体状态。当前 `event_outbox` 表缺少 `tenant_id`，无法参与 RLS 隔离。

本 ADR 把事件的产出、投递、幂等、隔离四个环节一次性定死。

## 决策

### 决策 1：采用事务性 Outbox

1. **所有平台产生的业务事件先写入 `event_outbox` 表，再由投递器异步转发到消息总线**。写 `event_outbox` 与写业务表**在同一个数据库事务内**完成。
2. **投递器（Outbox Publisher）**是独立进程（或独立模块），轮询 `event_outbox` 中待投递的记录，转发到 MQ 后把 `status` 更新为 `published`。
3. **业务链路不直接调用 MQ 发布接口**。业务代码只做一件事：在事务里 `INSERT INTO event_outbox`。

### 决策 2：`event_outbox` 表结构（与 DDL 一致）

4. `event_outbox` 的落地结构以 [`docs/data/database-ddl.sql`](../data/database-ddl.sql) 为准：

   | 列                            | 类型          | 说明                                                                |
   | ----------------------------- | ------------- | ------------------------------------------------------------------- |
   | `id`                          | `TEXT`        | 主键，CHECK 前缀 `evt_`                                             |
   | `tenant_id`                   | `TEXT`        | 外键指向 `tenants(id)`，RLS 隔离依据                                |
   | `project_id`                  | `TEXT`        | 可空；平台级事件无项目归属                                          |
   | `event_type`                  | `TEXT`        | 事件类型，取值见 `RealtimeEvent.event_type` 枚举                    |
   | `aggregate_type`              | `TEXT`        | 聚合根类型                                                          |
   | `aggregate_id`                | `TEXT`        | 聚合根 ID（如 `agt_` / `dep_` / `tsk_` / `alt_`）                   |
   | `payload`                     | `JSONB`       | 事件负载                                                            |
   | `dedupe_key`                  | `TEXT`        | 去重键，**全局唯一**                                                |
   | `status`                      | `TEXT`        | CHECK 约束取值 `pending` / `published` / `failed` / `dead_lettered` |
   | `attempts`                    | `INT`         | 已尝试投递次数                                                      |
   | `next_retry_at`               | `TIMESTAMPTZ` | 下次可投递时间                                                      |
   | `last_error`                  | `TEXT`        | 最近一次失败原因                                                    |
   | `created_at` / `published_at` | `TIMESTAMPTZ` | 创建与投递成功时间                                                  |

5. **两个索引承载投递语义**：
   - `uq_event_outbox_dedupe`：`UNIQUE (dedupe_key)`——保证同一业务事实只产生一条事件记录。
   - `idx_event_outbox_pending`：部分索引 `ON (status, next_retry_at) WHERE status IN ('pending','failed')`——只索引待投递记录，投递器的扫描范围不随历史事件量增长。
6. **`event_outbox` 纳入 RLS 覆盖范围**。DDL 的 RLS 段对包括 `event_outbox` 在内的 22 张业务表统一执行 `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`，策略基于 `tenant_id = current_setting('app.tenant_id', true)`。

### 决策 3：`dedupe_key` 的构造规则

7. **`dedupe_key` 必须是幂等的**：同一条业务事实无论重试多少次，构造出的 `dedupe_key` 必须完全相同。否则唯一索引形同虚设。
8. **`dedupe_key` 的构成**：`event_type` + `aggregate_type` + `aggregate_id` + **业务侧单调标识**。四段以固定分隔符连接。
9. **严禁把随机数或每次都变的时间戳放进 `dedupe_key`**。以下写法一律禁止：
   - `evt_<ULID>`——`id` 本身是每次新建都不同的随机标识；
   - `..._<created_at>`——同一业务事实在重试时 `created_at` 可能不同；
   - `..._<当前时间戳>`——同上。
10. **业务侧单调标识按事件类型确定**，原则是取自业务实体的稳定字段：
    - 状态类事件（`agent.online` / `agent.offline` / `agent.degraded` / `agent.disabled`）→ 取部署 ID `dep_` 与**状态迁移后的目标状态**。
    - 调用类事件（`call.started` / `call.finished` / `call.failed`）→ 取调用记录 ID `call_`。
    - 任务类事件（`task.created` / `task.updated` / `task.finished`）→ 取任务 ID `tsk_` 与目标状态。
    - 告警类事件（`alert.triggered` / `alert.resolved`）→ 取告警实例 ID `alt_` 与目标状态。
    - 配置类事件（`config.updated`）→ 取配置项作用域标识与配置项 `version`。
    - 凭证类事件（`credential.rotated` / `credential.revoked`）→ 取凭证 ID `cred_` 与目标状态。
11. **状态类事件允许同一实体的多次不同状态迁移各自成事件**，因为单调标识里带了目标状态；同一状态重复迁移则产生相同的 `dedupe_key`，被唯一索引吸收。

### 决策 4：投递、重试与死信

12. **投递器只扫描 `status IN ('pending','failed')` 且 `next_retry_at <= now()` 的记录**，按 `next_retry_at` 顺序处理。
13. **投递失败时**：`attempts` 加 1，写 `last_error`，`status` 置为 `failed`，并按退避规则设置 `next_retry_at`。
14. **退避规则**：失败次数越多，`next_retry_at` 越靠后。具体间隔由投递器配置项决定并记入运行日志；重试次数上限由配置项决定。
15. **超过重试上限后置 `status = 'dead_lettered'`**，不再自动重试。死信事件保留在表中供人工排查，不做物理删除。
16. **`status = 'published'` 后写 `published_at`**。投递器在"转发成功但更新状态失败"的窗口内会重复转发——这正是 at-least-once 的来源。

### 决策 5：消费端幂等

17. **交付语义是 at-least-once，平台不承诺 exactly-once**。重复投递是正常现象，不是故障。
18. **消费端必须按 `event_id` 幂等**：`event_outbox` 的表注释明确写着「交付语义 at-least-once，消费端必须按 `event_id` 幂等」。`event_id` 即事件记录的 `id`，前缀 `evt_`，格式 `evt_<26位ULID>`。
19. **消费端的幂等实现方式**：以 `event_id` 为主键写入一张已消费记录表（或等价的存在性检查），重复事件直接丢弃并返回成功。
20. **推送通道侧同样要幂等**：SSE 通道支持 `Last-Event-ID` 断线续传，客户端重连时可能重放已收到的事件，因此前端按 `event_id` 去重。

### 决策 6：MQ 不可用不阻断主链路

21. **MQ 不可用时，业务写仍然成功**，事件停留在 `event_outbox` 中等待重试。返回给调用方的失败码是 `50005 MQ_UNAVAILABLE`（HTTP 503），但这只表示**事件发布受阻**，不表示业务操作失败。
22. **投递器必须对 MQ 不可用有独立的健康信号**，使"业务成功但事件积压"这类问题可被监控发现，而不是静默堆积。
23. **`event_outbox` 中 `status='pending'` 的积压量应作为可观测指标**（告警指标目录见 [术语表](../glossary.md) §11）。

### 决策 7：事件与审计的分工

24. **审计事件不是总线事件**。`audit_events` 是独立的落库表，表注释为「审计事件。所有写操作 100% 覆盖」，与 `event_outbox` 是两个不同的表、两种不同的用途：
    - `audit_events` 记录**谁做了什么**（`actor_id`、`actor_type` 取值 `user` / `system` / `agent`、`action`、`resource_type`、`resource_id`、`trace_id`），用于合规追溯，**必须 100% 覆盖所有写操作**。
    - `event_outbox` 记录**发生了什么变化**（`event_type`、`aggregate_type`、`aggregate_id`、`payload`），用于驱动控制台的实时更新。
25. **审计事件与业务写在同一事务内写入 `audit_events`**，但不通过事件总线投递——审计是"存下来给人查"，事件是"发出去给系统用"。
26. **审计查询接口**为 `GET /v1/projects/{project_id}/audit-events`，与实时事件流 `GET /v1/projects/{project_id}/events/stream` 是两条独立通道。

### 决策 8：事件的三个来源

27. | 来源       | 产出方式                                                               | 事件入口                                                      |
    | ---------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- |
    | 平台业务写 | 业务事务内写 `event_outbox`                                            | —                                                             |
    | 智能体上报 | 智能体调用 `POST /v1/agents/{agent_id}/events`，平台转写为 outbox 记录 | `reportAgentEvent`，`security` 为 `agentKey`，返回 202 已受理 |
    | 编排执行态 | 编排服务在执行态变化时写 `event_outbox`                                | —                                                             |
28. **智能体上报的边界**：`reportAgentEvent` 的请求体是 `AgentEvent`（`event_type` / `payload` / `occurred_at`），该端点的描述明确写着「**日志与指标不走此接口**——日志走 OTel Collector，指标走 Prometheus remote-write 直连」（C-57）。业务事件与遥测数据是两条完全不同的通道，不能混用。
29. **智能体上报的事件类型受限**：平台只接受 `RealtimeEvent.event_type` 枚举内的 19 个类型；智能体自造的事件类型不予受理。
30. **SSE 通道是兜底而非唯一**：WebSocket 通道推送同一批事件，SSE 是降级方案。两条通道的 `event_id` 空间一致。

## 备选方案

### 方案 A：事务性 Outbox + at-least-once + 消费端幂等（选定）

- **优点**：
  - **消除双写不一致**。业务状态与事件记录在同一个事务里落库，要么都成功要么都回滚，不存在"状态改了但事件丢了"的中间态。
  - **不依赖 MQ 的事务能力**。Kafka / NATS / Redis Stream 的事务语义差异很大，outbox 只要求一个普通的主键唯一索引，跨 MQ 可移植。
  - **失败事件不会丢失**。MQ 挂掉时事件留在表里，靠 `attempts` / `next_retry_at` 退避重试，超过上限转 `dead_lettered` 留待人工处理。
  - **去重由数据库保证**。`uq_event_outbox_dedupe` 是数据库级唯一约束，不依赖应用层先查后写的正确性。
  - **投递器可以独立扩缩容**，与业务服务解耦。
- **缺点**：
  - **多一次数据库写**。每个事件在业务事务里多插一行，业务写延迟略有增加。
  - **投递有延迟**。事件从落库到到达前端至少多一个轮询周期，"智能体上下线 ≤ 5s 反映到控制台"这类目标需要投递器足够快地轮询。
  - **必须实现幂等消费**，平台内部所有订阅方都要自己处理重复。
  - **投递器自身是需要运维的组件**：它的滞后、积压、死信都需要监控。
- **否决原因**：不否决，即选定方案。它是唯一能同时满足"不丢事件"与"不引入分布式事务依赖"的方案。

### 方案 B：业务事务内直接同步发布到 MQ

- **优点**：实现最简单，没有额外的表、没有投递器；事件延迟最低。
- **缺点**：
  - **双写不一致**：数据库提交成功但 MQ 发布失败时，事件永久丢失，控制台状态与实际状态长期背离，且没有任何补偿机制。
  - **MQ 故障会拖垮业务**：MQ 变慢会让所有业务写变慢甚至失败，这与 `50005` 描述里"不阻断主链路"的要求直接冲突。
  - **无法做去重**：没有持久化的中间状态，重试只能由调用方发起，事件可能被重复发布多次。
- **否决原因**：用一个"最坏情况下的静默数据丢失"换取几毫秒延迟，不符合事件总线作为"控制台状态来源"的定位。

### 方案 C：只依赖 MQ 的事务消息（本地消息表交给 MQ 托管）

- **优点**：不需要平台自己维护投递器；消息顺序与事务边界由 MQ 保证。
- **缺点**：
  - **MQ 能力差异导致不可移植**。Kafka 的事务消息、NATS JetStream 的去重窗口、Redis Stream 的消费者组语义各不相同，选定任何一个都把平台锁定在该 MQ 上。
  - **去重窗口是有限的**。MQ 侧的去重窗口一旦滑过，重复事件仍会到达消费端，幂等责任依然要落在消费端——也就是说这个方案**并没有省掉幂等**，只是多了一层不确定性。
  - **无法回答"这个事件发出去了吗"**。MQ 事务解决了原子性，但平台仍需要查询"某次状态变更对应的事件是否已投递"，这正是 outbox 表提供的。
- **否决原因**：它没有解决幂等这个真正的问题（幂等始终是消费端的责任），却引入了 MQ 绑定与去重窗口的额外不确定性。

### 方案 D：不做事件总线，订阅端直接轮询业务表

- **优点**：零额外组件；数据永远一致（读的就是业务表）；实现最简单。
- **缺点**：
  - **轮询成本随智能体数量线性增长**。控制台要显示所有智能体的实时状态，每次全量轮询会持续压数据库。
  - **延迟不可控**，且无法做到"秒级"反映状态变化。
  - **契约已经排除了它**。`RealtimeEvent` 的 19 个事件类型、`GET /v1/projects/{project_id}/events/stream` 的 SSE 通道与 `Last-Event-ID` 续传，都已把"事件驱动推送"写进契约。
  - **写放大**：轮询侧要反复构造与传输全量状态，而事件驱动只传变化量。
- **否决原因**：与已定型的实时推送契约冲突，且在规模上不可持续。

## 影响与后果

### 正面

- **业务状态与事件不再可能不一致**。两者在同一事务里落库，事务回滚时一起消失。
- **事件不丢**。MQ 故障只影响事件"何时到达"，不影响"是否会被送达"。`attempts` / `next_retry_at` / `dead_lettered` 三个字段把"重试"与"放弃"这两个终局都显式化，不存在无限重试也不存在静默丢弃。
- **去重由数据库保证**。`uq_event_outbox_dedupe` 是唯一索引，重复事件在入库时就被吸收，不会进入投递器。
- **消费端可以写得简单**。幂等键就是 `event_id`，不需要理解事件的业务语义。
- **多租户隔离覆盖事件**。`event_outbox` 带 `tenant_id` 并纳入 RLS，跨租户事件在数据层就不可见（见 [ADR-0009](./0009-multi-tenant-rls-isolation.md)）。
- **业务写不被 MQ 拖累**。MQ 不可用时主链路照常成功，错误码 `50005 MQ_UNAVAILABLE` 精确描述"事件发布受阻"而非"业务失败"。

### 负面 / 代价

- **每个业务写多一次插入**。高频事件类型（如 `call.started` / `call.finished`）在调用量大时会给 `event_outbox` 带来可观的数据量，需要配合保留期清理（`platform_settings` 中的 `retention.default` 已含 `events_days: 30`）。
- **投递延迟是固有的**。事件落库到前端可见之间至少隔一个轮询周期。控制台的"实时"是"秒级"而非"毫秒级"。
- **幂等责任外移到每个消费方**。平台内部的告警引擎、实时推送网关、编排服务等每一个订阅方都要实现按 `event_id` 去重，漏做一个就会重复触发。
- **`dedupe_key` 规则被写错的后果是隐蔽的**：如果某个事件类型把随机 ID 或时间戳混进去，唯一索引不会报错，但去重静默失效，表现为"事件重复到达"。这类 bug 必须在 code review 时靠规则比对发现，不能指望测试。
- **死信需要有人处理**。`dead_lettered` 的事件留在表里，若没有配套的查询与清理机制，会变成无人认领的垃圾数据。
- **投递器成为新的单点**。它挂了不影响业务写，但所有实时推送会一起停摆；它必须被监控。
- **审计与事件两套表带来"查不到"的困惑**。用户问"谁改了这个智能体"要查 `audit_events`，问"这个智能体什么时候上的线"要查 `event_outbox`，两条链路的 `action` / `event_type` 命名不同。

### 后续需要做的

1. ✅ **已解决（2026-12-28，裁决见 C-145 ⑥）** —— **对齐 C-58 裁决与 DDL 落地之间的表述差异**：台账 C-58 写的是"补 `tenant_id`、`dedupe_key UNIQUE`、`attempts`、`next_retry_at`、`dead_lettered_at`"，而 [`docs/data/database-ddl.sql`](../data/database-ddl.sql) 实际落地为 `status` 枚举值 `'dead_lettered'`，**没有独立的 `dead_lettered_at` 列**（当前只有 `created_at` 与 `published_at`）。需在下次契约评审中确认以 DDL 为准，并把 `docs/conflict-ledger.md` 中 C-58 的表述更新为"以 `status='dead_lettered'` 表示死信，不设独立时间列"；若确需时间列，则同步在 DDL 中新增并在 `event_outbox` 的 CHECK 约束中一并校验。　**现状**：C-145 ⑥ 裁定**补时间列**——`dead_lettered_at TIMESTAMPTZ` 已落进[`docs/data/database-ddl.sql`](../data/database-ddl.sql) 与幂等迁移 `0002_add_event_outbox_delivery_columns.sql`，`event_outbox` 字段表同步更新；同一次迁移还补了 `idx_event_outbox_project_stream (tenant_id, project_id, created_at, id)`（项目事件流的翻页索引）。C-58 的表述因此与 DDL **一致**，台账**不再需要改**。
2. ✅ **已解决（2026-12-28）** —— **为 `event_outbox` 定义 `dedupe_key` 的逐事件类型构造规则表**：把本 ADR 决策 3 第 10 条的六类映射写进 `docs/platform/audit-events.md`（尚未产出），并要求每个新增 `event_type` 在登记时同时登记其 `dedupe_key` 构造式。　**现状**：[`docs/platform/audit-events.md`](../platform/audit-events.md) **§8.2**（规则 **A-27**）已给出四段格式与三类判别式（`to:` / `cmd:` / `rep:`），**§8.3**（规则 **A-33**）要求新增事件类型**同步**改 `openapi.yaml` 的枚举与该表；智能体自报事件走 `rep:<指纹>`，指纹**只覆盖客户端提交的字段**（C-145 ⑤）。
3. ✅ **已解决（2026-12-28）** —— **在 `docs/platform/audit-events.md` 中明确审计与事件的分工**：写明 `audit_events` 100% 覆盖写操作且不进入事件总线、`event_outbox` 面向实时消费，两者可通过 `trace_id` 关联。　**现状**：该文档**已产出**，**§9「审计与 outbox 的关系」**即这一分工的真源。
4. ✅ **已解决（2026-12-28）** —— **补齐 `event_outbox` 的保留期清理作业**：`platform_settings` 的 `retention.default` 已含 `events_days: 30`，需实现按该键清理 `status='published'` 且 `published_at` 早于保留期的记录；清理作业本身必须是幂等的，且按 `tenant_id` 分批执行以避开长事务与 RLS 下的全表锁。　**现状**：`packages/retention` + `apps/worker-cleanup` 已按 `platform_settings.retention.default.events_days` 清理 `event_outbox`，断言见 `TC-RET-*` 族（见[契约测试 §11.20](../engineering/testing/contract-testing.md)）。
5. **为投递器定义可观测指标**：至少包含待投递积压量（`status IN ('pending','failed')` 的行数与最早 `created_at` 的年龄）、投递成功率、`dead_lettered` 计数、投递延迟分布；这些指标不进入 [术语表](../glossary.md) §11 的**告警指标**目录（那 7 个指标有唯一 PromQL 语义、用户不可自定义），而应作为平台内部运维指标单独暴露。
6. **实现消费端幂等的公共组件**：在平台内部所有订阅方之间统一"按 `event_id` 去重"的实现，避免每个消费方各写一份；若采用独立的已消费记录表，该表需同样纳入 RLS 与 `tenant_id`。
7. ✅ **已解决（2026-12-28，C-145 ⑦）** —— **在 `docs/contracts/openapi.yaml` 的 `reportAgentEvent` 描述中补一句事件类型白名单说明**：当前只说明"日志与指标不走此接口"，未说明平台只接受 `RealtimeEvent.event_type` 枚举内的 19 个类型，智能体自造类型不予受理。　**现状**：`reportAgentEvent` 的描述已列出**全部 19 种**白名单并写明「**智能体自造的类型不予受理**（`10001 INVALID_PARAM`，`details.reason` 列出允许取值）」；`RealtimeEvent.event_type` 的枚举是**同一闭集**（规则 A-33）。服务端**再拦一道**（`apps/api/src/application/events/report-agent-event.usecase.ts` 的纵深防御），断言见 `TC-EVENT-DOM-1~3` / `TC-EVENT-APP-9` / `TC-EVENT-HTTP-7`。
8. ✅ **已解决（2026-12-28）** —— **修复 `docs/contracts/openapi.yaml` 的 YAML 缩进错误**：第 2219 行的 `parameters:` 列表中，查询参数项（第 2220~2239 行，8 空格缩进）与 `- $ref: '#/components/parameters/page'` / `pageSize`（第 2240~2241 行，6 空格缩进）混用缩进，导致 `yaml.safe_load` 解析失败（报错位置：line 2213 / 2240）。该文件必须能被离线解析，否则 [`verify-contracts.py`](../contracts/verify-contracts.py) 的 V1~V5 全部无法执行。修法：把第 2240~2241 行统一缩进到 8 空格。　**现状**：缩进已统一，`yaml.safe_load` 解析通过，[`verify-contracts.py`](../contracts/verify-contracts.py) 的 V1~V8 全部可执行。
9. ✅ **已解决（2026-12-28，C-145 ⑧）** —— **在 `docs/contracts/openapi.yaml` 的 `RealtimeEvent` 描述中补一句交付语义**：「事件按 at-least-once 投递，客户端须按 `event_id` 去重」，使前端与 SDK 不必翻阅本 ADR 即可知道去重义务。　**现状**：`RealtimeEvent` 的描述已写明「事件按 **at-least-once** 投递，客户端**须按 `event_id` 去重**」，并明说平台**不承诺** exactly-once——重复到达是**正常现象**、不是故障。
