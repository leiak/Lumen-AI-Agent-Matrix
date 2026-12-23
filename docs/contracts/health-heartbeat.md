# 心跳与健康裁决契约

> 心跳、探测、状态上报三条证据路径与 Health Evaluator 的裁决规则。

**真源状态**：本文档解释 `agent_health_evidence` 与 Health Evaluator 的真源；
状态取值与流转的权威定义在 [状态机](../domain/state-machines.md)。

## 相关

- [状态机与健康裁决](../domain/state-machines.md) —— 观测态取值与流转（权威）
- [Manifest 契约](./agent-manifest.md) —— `health` 段字段与 R-01
- [统一响应包络](./response-envelope.md) —— 心跳/状态上报的请求体结构
- [错误码](./error-codes.md) —— 健康相关错误码

---

## 1. 适用范围与真源边界

本文档规定 AgentVisor 平台如何把三类独立信号收敛成**一个**观测态
`agent_instances.health_status`，以及对外派生态 `runtime_status` 的合成方式。

| 事项                                | 唯一真源                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------- |
| 状态**取值集合**（观测态 / 派生态） | [状态机 §3 / §5](../domain/state-machines.md) 与 DDL 的 CHECK 约束                    |
| 状态**流转与裁决规则**              | [状态机 §4](../domain/state-machines.md)（Health Evaluator 单一裁决器，C-08）         |
| 证据表**物理结构**                  | [database-ddl.sql](../data/database-ddl.sql) 的 `agent_health_evidence`               |
| 心跳/状态上报**接口体**             | [openapi.yaml](./openapi.yaml) 的 `HeartbeatRequest` / `StatusReport`                 |
| 心跳周期与超时**声明值**            | [agent-manifest.schema.json](./agent-manifest.schema.json) 的 `health` 段 + 规则 R-01 |
| 错误码**数值与常量名**              | [error-codes.yaml](./error-codes.yaml)                                                |

延伸阅读：[Adapter 契约](./adapter-contract.md)（`healthProbe(ctx)`）、
[告警规则](../platform/alert-rules.md)、[可观测性](../platform/observability.md)、
[冲突台账](../conflict-ledger.md)（C-08 / C-11）、[数据库 DDL](../data/database-ddl.sql)。

> **裁决背景（C-08）**：旧设计中心跳与探测各自直接改写状态，两条路径互相覆盖，
> 最终状态取决于"谁最后写"。现在三条路径**只写证据、不改状态**，
> 由唯一的 Health Evaluator 按固定优先级周期裁决。

---

## 2. 证据模型

### 2.1 `agent_health_evidence` 字段表

以下字段与 `docs/data/database-ddl.sql` 的实际 DDL 逐列一致：

| 字段               | 类型          | 约束                                                           | 含义                                               |
| ------------------ | ------------- | -------------------------------------------------------------- | -------------------------------------------------- |
| `id`               | `BIGSERIAL`   | `PRIMARY KEY`                                                  | 证据行自增主键（非业务 ID）                        |
| `tenant_id`        | `TEXT`        | `NOT NULL`，`REFERENCES tenants(id)`                           | 租户隔离键；RLS 策略以此过滤                       |
| `agent_id`         | `TEXT`        | `NOT NULL`，`REFERENCES agents(id) ON DELETE CASCADE`          | 证据归属的智能体                                   |
| `instance_id`      | `TEXT`        | `NOT NULL`，`REFERENCES agent_instances(id) ON DELETE CASCADE` | 证据归属的运行实例                                 |
| `deployment_id`    | `TEXT`        | `REFERENCES agent_deployments(id) ON DELETE CASCADE`           | 证据归属的部署（可空）                             |
| `source`           | `TEXT`        | `NOT NULL`，CHECK 枚举（见 2.2）                               | 证据来源路径                                       |
| `observed_status`  | `TEXT`        | `NOT NULL`，CHECK 枚举（见 2.2）                               | 该证据**声称**的状态                               |
| `observed_at`      | `TIMESTAMPTZ` | `NOT NULL`                                                     | 证据**产生**时间（智能体自报时间 / 探测完成时间）  |
| `consecutive_fail` | `INT`         | `NOT NULL DEFAULT 0`                                           | 截至该条证据的连续失败计数（探测路径使用）         |
| `detail`           | `JSONB`       | `NOT NULL DEFAULT '{}'`                                        | 结构化附加信息（原因、指标快照、上游状态、耗时等） |
| `created_at`       | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()`                                       | 平台**收到/落库**时间                              |

索引：`idx_health_evidence_lookup (tenant_id, instance_id, source, observed_at DESC)`
（裁决主查询，取某实例某来源最新证据）与 `idx_health_evidence_agent_time (tenant_id, agent_id, observed_at DESC)`
（按智能体查近期证据，用于排障与离线时长统计）。

### 2.2 两个 CHECK 约束的枚举

| 约束                    | 列                | 允许取值                                             |
| ----------------------- | ----------------- | ---------------------------------------------------- |
| `source` CHECK          | `source`          | `heartbeat` / `probe` / `status_report` / `invoke`   |
| `observed_status` CHECK | `observed_status` | `healthy` / `degraded` / `unhealthy` / `unreachable` |

两点必须注意：

- `source` 的 CHECK 还预留了 `invoke`（调用期证据），但**裁决只用三条路径**：
  `heartbeat` / `probe` / `status_report`。
- `observed_status` 的枚举**不含 `unknown`**。
  `unknown` 只作为 `agent_instances.health_status` 的**初始/兜底**取值出现，
  任何一条证据都**不能**声称 `unknown`（无证据 ≠ 声称未知）。

### 2.3 与状态机 §4.1 逻辑字段的映射

[状态机 §4.1](../domain/state-machines.md) 以逻辑字段描述证据模型，DDL 是其物理落地：
`status` → `observed_status`（取值集合相同）、`reason` / `metrics` → `detail`（JSONB，
其中 `detail.metrics` 承载心跳指标快照）、`observed_at` → `observed_at`（证据产生时间）、
`received_at` → `created_at`（平台收到时间）、`id` → `id`（物理主键）。

> 裁决算法中出现的 `received_at` 一律指 DDL 的 `created_at`（平台侧时间），
> `observed_at` 是智能体/探测侧时间。二者都可能与客户端时钟有偏差，
> 因此**新鲜度判定以平台侧 `created_at` 为准**。

### 2.4 三种证据来源

| 来源            | 产生者                                                        | 载荷                                                                                                                  | 写入接口                                                                                             | 时效性                                                                                |
| --------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `heartbeat`     | 智能体实例**主动**按 `health.heartbeat_interval_sec` 周期发送 | `HeartbeatRequest`：`instance_id` / `status` / `timestamp` / `reason` / `metrics{inflight,qps,memory_mb,queue_depth}` | `POST /v1/agents/{agent_id}/heartbeat`（`X-Agent-Key` 认证）                                         | 自 `created_at` 起 `manifest.health.offline_timeout_sec` 内视为新鲜；超时即触发规则 1 |
| `probe`         | 平台侧探测器调用 Adapter 的 `healthProbe(ctx)`                | `AdapterHealthReport`：`healthy` / `upstream_status` / `reason` / `elapsed_ms`；连续失败数写入 `consecutive_fail`     | 平台内部周期任务，**无对外公开接口**；注册期探测走同一探测实现，失败返回 `20008 HEALTH_CHECK_FAILED` | 按探测周期 `min(heartbeat_interval_sec, 60)` 秒累积；连续失败达 **5** 次触发规则 3    |
| `status_report` | 智能体实例**主动**上报健康状态变化                            | `StatusReport`：`instance_id` / `status` / `reason`                                                                   | `POST /v1/agents/{agent_id}/status`（`X-Agent-Key` 认证）                                            | **无独立 TTL**；其有效性由"不早于最近一条心跳"这一条件界定（规则 2）                  |

补充说明：

- `heartbeat` 与 `status_report` 是**智能体自报**，能表达业务语义（`degraded` / `unhealthy`）；
- `probe` 是**平台视角**，只能证明"端点可达"，无法证明业务健康，优先级最低，
  且**不能单独把实例拉回 `healthy`**；
- 注册期连通性探测失败返回 `20008 HEALTH_CHECK_FAILED`（HTTP **503**，C-11）；
  运行期探测失败**只记证据**，不中断在途调用。

### 2.5 人工下线标记（**不是**证据，C-84）

运维通过 `POST .../agents/{agent_id}/offline` 主动下线时，**不能**写证据行——
证据是**时间序列**，下一条心跳就会盖掉它，"人工下线"必须在下一条心跳之后依然成立。

因此人工下线落在**实例上的状态位** `agent_instances.manually_offlined`
（`BOOLEAN NOT NULL DEFAULT false`）：

| 维度       | 证据行（`agent_health_evidence`）          | 人工下线标记（`agent_instances.manually_offlined`） |
| ---------- | ------------------------------------------ | --------------------------------------------------- |
| 性质       | **时间序列**的一行——只描述"某个时刻的观察" | **状态位**——描述"现在仍然如此"                      |
| 写入方     | 心跳接收器 / 探测器 / 状态上报接收器       | 仅 `offlineAgent` 端点                              |
| 清除方     | 由时间自然推进（新证据取代旧证据）         | **仅** `onlineAgent` 端点（心跳与状态上报无权清除） |
| 被谁读     | Health Evaluator 取"最近一条"              | Health Evaluator 每轮直接读当前值                   |
| 是否进裁决 | 是（规则 0~5）                             | 是（**规则 -1**，仅排在规则 -2 之后）               |

裁决规则（规则 -1，见 [状态机 §4.3](../domain/state-machines.md)）：

```text
if instance.manually_offlined:
    return unreachable        # 无条件：人工下线优先于心跳与状态上报
```

> 例外在**更早**的规则 -2 里：期望态已是 `disabled` / `deleted` 时观测态先被冻结成 `unknown`
> （I-8），根本走不到规则 -1——"不该再对外服务的实例既不在线也不离线"。

> **为什么不能做成证据**：`status_report` 证据的语义是"智能体自报状态"，
> 而人工下线是**运维对平台的指令**，方向相反且主体不同；把它伪装成智能体自报，
> 会让"是谁让它下线的"这一信息在数据层丢失（审计里也就没有 `agent.offline` 这条线索）。

---

## 3. Health Evaluator 裁决算法

### 3.1 优先级

```text
status_report  >  heartbeat  >  probe
（智能体自报）    （周期心跳）    （平台主动探测）
```

### 3.2 判定伪代码

```text
evaluate(instance):
  now = 当前时间
  latest_report = 最近一条 status_report 证据
  latest_beat  = 最近一条 heartbeat 证据
  probe_state  = 最近一次探测结果（连续失败计数 consecutive_fail）

  # 规则 -2（最高优先级）：期望态已 disabled/deleted → unknown（I-8 冻结）
  #   不该再对外服务的实例既不在线也不离线——不看证据，也不看人工下线标记。
  #   "冻结"的含义是观测态不再有意义；期望态重新 enable 后由下一次裁决按当时的证据重算。
  if expected_status == 'disabled' or expected_status == 'deleted':
      return unknown

  # 规则 -1（插队规则）：人工下线标记 → unreachable，无条件
  #   人工下线是运维的显式指令，优先于一切自动判定（C-84 / §2.5）。
  if instance.manually_offlined:
      return unreachable

  # 规则 0（前置）：尚无心跳证据 → unknown
  #   （§4.4 判定表、§3 观测态表：unknown = 尚无心跳基线）
  if latest_beat is null:
      return unknown

  # 规则 1：心跳超时 → unreachable，无条件
  if (now - latest_beat.received_at) > offline_timeout_sec:
      return unreachable

  # 规则 2：status_report 优先
  if latest_report is not null
     and (latest_report.received_at >= latest_beat.received_at):
      return latest_report.status

  # 规则 3：心跳自报（非 healthy 时直接采信）
  if latest_beat.status != 'healthy':
      return latest_beat.status

  # 规则 4：探测补强 —— 心跳自报 healthy，但业务探测连续失败
  #   探测解决的是"心跳说健康、业务却不通"这一矛盾；
  #   心跳已自报 degraded/unhealthy 时不存在矛盾，探测不再升级（规则 3 已返回）。
  if consecutive_probe_failures >= 5:
      return unhealthy          # 心跳仍新鲜 → 进程活着但业务不通

  # 规则 5：探测成功不改变心跳结论
  return healthy
```

**规则 0 的必要性**：[状态机 §4.3](../domain/state-machines.md) 的规则 1 字面写作
"`latest_beat is null` → `unreachable`"，而同一文档 §4.4 判定表与 §3 观测态表
均规定"**从未收到**心跳 → `unknown`"，§3 的状态图亦为 `[*] --> unknown`，
且 `unknown --> unreachable` 只发生在"心跳超时"之后。
本文档按 §4.4 的结论执行：**从未收到过心跳的实例为 `unknown`**，
规则 0 即该前提条件。规则 0 的条件**只看心跳**——有探测证据或 `status_report`
而没有心跳时，实例**仍然**是 `unknown`：心跳是**存活基线**，
规则 2 的新旧比较也必须以心跳为基准，没有心跳就没有基准（C-88）。

**关键点**：

- **规则 -2 与规则 -1 是两条"插队规则"**（编号为负），且**规则 -2 在前**：
  期望态已是 `disabled` / `deleted` 时观测态**冻结**在 `unknown`（规则 -2 / I-8），
  既不看证据也不看人工下线标记——"不该再对外服务的实例既不在线也不离线"（C-92）。
- **规则 -1 紧随其后**——它是**运维指令**而非**观测结论**：
  人工下线时即使心跳新鲜、`status_report` 刚报 `healthy`，实例仍判 `unreachable`。
  详见 §2.5 与 [状态机 §4.3](../domain/state-machines.md)。
- 规则 1 紧随规则 0 —— **心跳超时是无条件判定**，探测成功也救不回来（I-5 / I-6）。
- 规则 2 要求 `status_report` 比心跳**更新**（`received_at >= `），否则以心跳为准，
  避免过期的自报覆盖更新的心跳。
- 规则 3 依赖规则 1 已排除心跳超时，因此"心跳仍新鲜"是前提。
- **规则 3 先于规则 4**：心跳自报 `degraded` / `unhealthy` 时**直接采信**，探测**不再升级**。
  探测只解决"心跳说健康、业务却不通"这一**矛盾**，只把 `healthy` 拉低成 `unhealthy`（C-89）。
- 规则 5 明确"探测成功不改变心跳结论"——只有心跳与状态上报能把实例判成
  `unreachable` 之外的任何状态；探测成功**不能**把 `unknown` 拉成 `healthy`（I-23 / C-88）。

### 3.3 优先级理由

| 排序 | 来源            | 理由                                                                                       |
| ---- | --------------- | ------------------------------------------------------------------------------------------ |
| 1    | `status_report` | 智能体**主动**报告的业务状态，最准确；且是**状态变化时**才上报，能立即生效，滞后接近 0     |
| 2    | `heartbeat`     | 周期性的存活与自报信号，信息量小于状态上报；滞后最多一个 `heartbeat_interval_sec` 周期     |
| 3    | `probe`         | 平台视角，只能证明"端点可达"，无法证明业务健康；在负载高或局部故障时可能与真实业务状态背离 |

因此，**探测永远不能覆盖心跳与状态上报的结论**——它只在"**心跳说健康、业务却不通**"
这一矛盾方向上提供补强（规则 4），且**只能把 `healthy` 拉低成 `unhealthy`**，
永远不能把实例拉高（C-89 / I-23）。心跳已自报 `degraded` / `unhealthy` 时，
平台没有理由把实例升级成更严重的档位——探测的优先级本来就最低。

---

## 4. 判定表

下表与 [状态机 §4.4](../domain/state-machines.md) 结论完全一致；
**适用前提**：`manually_offlined = false`（未人工下线）**且**期望态为 `enabled` / `deprecated`
（期望态为 `disabled` / `deleted` 时由**规则 -2** 冻结为 `unknown`，本表整表不适用——见 I-8）；
"新鲜"= `now - 心跳.created_at <= offline_timeout_sec`；
"有且更新"= 存在 `status_report` 证据且其 `created_at >= 心跳.created_at`；
"比心跳旧"= 存在 `status_report` 证据但其 `created_at < 心跳.created_at`。

| 心跳           | status_report         | 探测连续失败 | 最终 `health_status`                      |
| -------------- | --------------------- | ------------ | ----------------------------------------- |
| 超时           | 任意                  | 任意         | `unreachable`                             |
| 从未收到       | 任意                  | 任意         | `unknown`（无心跳基线，不判 unreachable） |
| 新鲜 healthy   | 无                    | 0~4          | `healthy`                                 |
| 新鲜 healthy   | 无                    | ≥5           | `unhealthy`                               |
| 新鲜 healthy   | 有且更新，healthy     | 任意         | `healthy`                                 |
| 新鲜 healthy   | 有且更新，degraded    | 任意         | `degraded`                                |
| 新鲜 healthy   | 有且更新，unhealthy   | 任意         | `unhealthy`                               |
| 新鲜 healthy   | 有且更新，unreachable | 任意         | `unreachable`                             |
| 新鲜 healthy   | 有但比心跳旧          | 0~4          | `healthy`                                 |
| 新鲜 healthy   | 有但比心跳旧          | ≥5           | `unhealthy`                               |
| 新鲜 degraded  | 无                    | 任意         | `degraded`                                |
| 新鲜 degraded  | 有且更新，healthy     | 任意         | `healthy`                                 |
| 新鲜 degraded  | 有且更新，degraded    | 任意         | `degraded`                                |
| 新鲜 degraded  | 有但比心跳旧          | 任意         | `degraded`（以心跳为准）                  |
| 新鲜 unhealthy | 无                    | 任意         | `unhealthy`                               |
| 新鲜 unhealthy | 有且更新，healthy     | 任意         | `healthy`                                 |
| 新鲜 unhealthy | 有但比心跳旧          | 任意         | `unhealthy`（以心跳为准）                 |

> 表中"心跳超时"行**优先于**其余所有行：`status_report` 再新也不能把心跳已超时的实例
> 判为在线；这正是规则 1"无条件"的含义。
>
> **规则 -2 在整张表之上**：期望态为 `disabled` / `deleted` 时观测态冻结 `unknown`（I-8），
> 既不看心跳也不看探测，更不看人工下线标记——"不该再对外服务的实例既不在线也不离线"。

**人工下线优先（C-84 / 规则 -1）**：`manually_offlined = true` 时，上表**整表不适用**
（期望态为 `disabled` / `deleted` 时更早一步由**规则 -2** 冻结为 `unknown`）——

| 人工下线标记 | 期望态                                             | 最终 `health_status`                  |
| ------------ | -------------------------------------------------- | ------------------------------------- |
| 已置位       | `enabled` / `deprecated` / `draft` / `registering` | `unreachable`（**无条件**）           |
| 已置位       | `disabled` / `deleted`                             | `unknown`（I-8 冻结，优先于人工下线） |

标记**只**由 `offlineAgent` 置位、**只**由 `onlineAgent` 清除；心跳与状态上报**不得**清除它（I-22）。

---

## 5. 关键不变量

以下不变量与 [状态机 §3](../domain/state-machines.md) 的 I-5 / I-6 / I-7 逐字对应：

### 5.1 心跳超时 → `unreachable` 无条件

- 一旦 `(now - 心跳.created_at) > offline_timeout_sec`，实例直接判为 `unreachable`；
- **不看探测结果**：探测连续失败与否、成功与否，都不改变该结论；
- **不看 `status_report`**：即使状态上报刚刚到达且声称 `healthy`，心跳超时依然优先；
- 唯一例外是期望态为 `disabled` / `deleted`——此时由**规则 -2** 先把观测态冻结在 `unknown`
  （I-8：停止探测与心跳处理，观测态不再有意义），根本走不到"超时"这一判定。
- **"从未收到心跳"不是超时**：没有心跳走的是**规则 0** → `unknown`，**不**判 `unreachable`
  ——"从来没上线过"与"上线后失联"是两件事（C-88）。

### 5.2 探测连续失败 ≥ 5 次但心跳自报 `healthy` → `unhealthy`

- 判定为 `unhealthy`，**不置 `unreachable`**；
- 语义是"**进程活着但业务不通**"——心跳能到达说明进程与网络链路还在，
  但业务端点持续不可用；
- **前提是心跳自报 `healthy`**：心跳已自报 `degraded` / `unhealthy` 时**不适用**——
  探测不再升级，实例维持心跳自报的状态（C-89）；
- **连续失败次数 < 5 时探测不翻转任何状态**（I-23）：不是 `degraded`，也不是 `unhealthy`；
- `unhealthy` 与 `unreachable` 的区分保留在 `agent_instances.health_status`，
  用于**告警分级与排障**；对外的粗粒度 `runtime_status` 两者都映射为 `offline`。

### 5.3 探测成功不能把 `offline` / `unreachable` 拉回 `online`（防抖动）

- `unreachable` 的**唯一恢复路径是收到新的心跳**（I-5）；
- 一次偶然成功的探测**不得**把实例从 `unreachable` 改判为 `healthy`——
  否则单次探测抖动就会掩盖真实的进程死亡，造成状态反复翻转；
- 反向同理：心跳超时判出的 `unreachable` 也不能被探测成功救回（I-6）；
- 因此在实现上，**探测路径只允许把状态推向更差的方向**（累计失败 ≥ 5 且心跳自报 `healthy`
  时 → `unhealthy`），把状态拉回更好的方向只能由心跳或状态上报触发；
- 同理，**探测路径不能把 `unknown` 拉成 `healthy`**——`healthy` 的唯一来源是新鲜心跳的自报
  （或比心跳更新的状态上报）（I-23 / C-88）。

### 5.4 状态取值闭集

- 观测态取值集合严格是：`unknown` / `healthy` / `degraded` / `unhealthy` / `unreachable`；
- 观测态**不存在** `online` / `offline` / `enabled` / `disabled` 这些值（DDL CHECK 约束）；
- 派生态取值集合严格是：`online` / `degraded` / `offline` / `disabled` / `unknown`；
- 派生态**不存在** `healthy` / `unhealthy` / `unreachable` 这些值。

### 5.5 人工下线标记不受证据路径影响（C-84 / I-22）

- 人工下线标记 `manually_offlined` 是**状态位**，裁决器每轮直接读它；
- 它置位时观测态**无条件**为 `unreachable`（期望态已 disabled/deleted 时为 `unknown`），
  **优先于**心跳、`status_report` 与探测的任何结论；
- 心跳与状态上报**不得**清除该标记——否则"下线"会被下一个心跳周期撤销；
- 清除它的**唯一**路径是 `onlineAgent` 端点（`POST .../agents/{agent_id}/online`）；
- 清除后**不会**立即变健康：观测态由下一轮裁决按证据重算，
  心跳不新鲜时仍是 `unreachable`（I-5 的恢复路径依然成立）。

---

## 6. 探测与裁决参数

| 参数                  | 默认值 / 取值                                              | 来源                                                                    |
| --------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| Health Evaluator 周期 | **10 秒**                                                  | 平台配置                                                                |
| 探测周期              | `min(heartbeat_interval_sec, 60)` 秒                       | 平台配置                                                                |
| 探测超时              | **3 秒**                                                   | 平台配置                                                                |
| 探测重试次数          | **1 次**（单次探测不重试；失败由下一探测周期自然重试）     | 平台配置                                                                |
| 探测连续失败阈值      | **5 次**（达阈值 → `unhealthy`）                           | 平台配置                                                                |
| 心跳周期              | `manifest.health.heartbeat_interval_sec`（取值 10~300 秒） | **Manifest 声明**                                                       |
| 心跳超时              | `manifest.health.offline_timeout_sec`（取值 20~900 秒）    | **Manifest 声明**，必须 ≥ `heartbeat_interval_sec × 2`（规则 **R-01**） |
| 状态上报优先级        | `status_report > heartbeat > probe`                        | 平台裁决（C-08）                                                        |

**R-01 的强制点**：

- Manifest 校验时，`health.offline_timeout_sec >= health.heartbeat_interval_sec * 2`
  是**跨字段**规则，JSON Schema 本身无法表达，由平台校验器补充；
- 违反 R-01 时返回 `20001 MANIFEST_INVALID`（HTTP 400），
  `details.errors` 逐条给出 JSON Pointer 路径与平台错误码；
- 语义动因：超时窗口至少覆盖两个心跳周期，避免**单次心跳丢包**就被判离线。

### 6.1 实现位置

参数不是"写在文档里等着有人实现"，而是**直接对应代码里的常量**：

| 参数                  | 代码位置                                                           | 常量 / 字段                        |
| --------------------- | ------------------------------------------------------------------ | ---------------------------------- |
| Health Evaluator 周期 | `apps/worker-health/src/health-evaluator.scheduler.ts`             | `EVALUATOR_INTERVAL_MS = 10_000`   |
| 探测周期              | `packages/health/src/application/probe-cycle.usecase.ts`           | `probeIntervalSec()`（封顶 60 秒） |
| 探测超时              | `packages/health/src/application/probe-cycle.usecase.ts`           | `PROBE_TIMEOUT_MS = 3_000`         |
| 探测连续失败阈值      | `packages/health/src/domain/health-evaluator.ts`                   | `PROBE_FAILURE_THRESHOLD = 5`      |
| 心跳周期 / 心跳超时   | `packages/health/src/application/probe-target.repository.ts`（读） | Manifest `health.*`（C-49）        |
| 探测调度周期          | `apps/worker-health/src/probe-scheduler.ts`                        | `PROBE_CYCLE_INTERVAL_MS = 10_000` |

> 探测是**平台内部周期任务，无对外公开接口**（§2.4）——
> 所以它的"实现"只在 `apps/worker-health` 进程里，外部看不到任何探测端点。
> 探测与裁决共用 `@agentvisor/health` 包里的实现（`apps/` 之间禁止互相依赖，ES-04），
> 因此**不存在两份裁决器**（C-08）。

---

## 7. 离线与降级的告警联动

### 7.1 平台能力名（告警用）

平台能力名**唯一真源**在 [术语表 §11](../glossary.md)，
与指标的派生关系见 [可观测性 §9](../platform/observability.md)；
每个能力名在告警引擎中只有**一套**平台预置 PromQL 语义（`alert_rules.expr`，用户不可自定义）。

| 能力名                 | 由哪些平台指标派生                        | 语义                                     |
| ---------------------- | ----------------------------------------- | ---------------------------------------- |
| `heartbeat_lost`       | `agent_online`                            | 在线标志由 1 翻转为 0 的次数（心跳丢失） |
| `offline_duration_sec` | `agent_online`                            | 离线的持续时长（秒）                     |
| `error_rate`           | `agent_errors_total` / `agent_call_total` | 调用失败率                               |
| `p99_latency_ms`       | `agent_call_duration_ms`                  | 调用耗时 P99                             |
| `inflight`             | `agent_inflight`                          | 在途并发数                               |
| `qps`                  | `agent_call_total`                        | 当前 QPS                                 |
| `task_fail_rate`       | `task_total`                              | 异步任务失败率                           |

平台指标 `agent_online`（gauge，1/0）是**平台侧派生**量，落在 `agent_instances` 观测态上——
即观测态 `unhealthy` / `unreachable` → `agent_online = 0`。

### 7.2 平台默认告警规则

项目创建时按 `platform_settings.alert_rules.default` 播种（见 [告警规则 §8](../platform/alert-rules.md)）：

| name                    | metric           | operator | threshold | window_sec | severity   |
| ----------------------- | ---------------- | -------- | --------- | ---------- | ---------- |
| `agent_offline`         | `heartbeat_lost` | `gt`     | 0         | 300        | `critical` |
| `high_error_rate`       | `error_rate`     | `gt`     | 0.05      | 300        | `warning`  |
| `p99_latency_high`      | `p99_latency_ms` | `gt`     | 10000     | 300        | `warning`  |
| `concurrency_saturated` | `inflight`       | `gte`    | 1         | 60         | `warning`  |
| `task_failure_rate`     | `task_fail_rate` | `gt`     | 0.10      | 600        | `critical` |

### 7.3 观测态 → 告警 / 事件 / 错误码联动

| 观测态变化                                                    | 平台能力名联动                                                  | 实时事件         | 调用侧表现                                                          |
| ------------------------------------------------------------- | --------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------- |
| `healthy` → `degraded`                                        | `inflight` / `qps` 上升常伴随发生，触发 `concurrency_saturated` | `agent.degraded` | 调用可能返回 `30006 AGENT_OVERLOADED`（HTTP 503）                   |
| `healthy` → `unhealthy`（探测连续失败 ≥ 5，心跳自报 healthy） | 业务侧 `error_rate` / `p99_latency_ms` 通常同步恶化             | `agent.degraded` | 调用可能返回 `30002 AGENT_TIMEOUT`（HTTP 504）                      |
| → `unreachable`（心跳超时）                                   | `heartbeat_lost` 翻转、`offline_duration_sec` 递增              | `agent.offline`  | 派生 `runtime_status = offline` → `30001 AGENT_OFFLINE`（HTTP 503） |
| → `unreachable`（**人工下线**，规则 -1）                      | 同上（人工下线期间同样计为不可用）                              | `agent.offline`  | 同上；`onlineAgent` 清除标记后由下一轮裁决重算                      |
| → `unknown`（期望态 disabled/deleted）                        | `offline_duration_sec` 停止计时                                 | `agent.disabled` | 部署 `disabled` 时调用被拒绝                                        |

事件类型取自 [openapi.yaml](./openapi.yaml) 的 `RealtimeEvent.event_type` 枚举，
健康相关取值为 `agent.online` / `agent.offline` / `agent.degraded` / `agent.disabled`。

> `heartbeat_lost` 与 `offline_duration_sec` 都由 `agent_online` 派生：
> 前者统计**翻转次数**（1 → 0 记一次），后者度量**持续时长**（在线时无结果，按 0 处理）。

---

## 8. 实例观测态与部署派生态 `runtime_status`

### 8.1 映射表

映射与 [状态机 §5](../domain/state-machines.md) 完全一致：

| 期望态 `agent_deployments.status` | 观测态 `agent_instances.health_status` | → `runtime_status` |
| --------------------------------- | -------------------------------------- | ------------------ |
| `disabled` / `deleted`            | 任意                                   | `disabled`         |
| `draft` / `registering`           | 任意                                   | `unknown`          |
| `enabled` / `deprecated`          | `healthy`                              | `online`           |
| `enabled` / `deprecated`          | `degraded`                             | `degraded`         |
| `enabled` / `deprecated`          | `unhealthy`                            | `offline`          |
| `enabled` / `deprecated`          | `unreachable`                          | `offline`          |
| `enabled` / `deprecated`          | `unknown`                              | `unknown`          |

要点：

- `unhealthy` 与 `unreachable` **都**映射为 `offline`。
  区分保留在 `agent_instances.health_status` 中（用于告警分级与排障）；
  对外的粗粒度视图不区分——"业务不通"和"进程死了"对调用方是同一种失败。
- `deprecated` 期望态**参与**该映射（仍可调用，带告警响应头），
  但**不参与路由**（I-2 / I-10）。

### 8.2 多实例聚合

一个部署可对应多个 `agent_instances`。状态机 §5 未展开聚合规则，
本契约补充**最差值优先**（worst-wins）聚合用于部署级观测态：
`offline（unhealthy / unreachable） > degraded > unknown > online（healthy）`——
即部署下任一实例 `unhealthy` / `unreachable` → 部署观测态为不可用；
全部实例 `healthy` → 部署观测态为 `healthy`。

### 8.3 计算时机与缓存列

- `runtime_status` 是**派生态**：服务端在**查询时计算**，**不落库**；
- DDL 中的 `agent_deployments.runtime_status` 是**缓存列**
  （`CHECK (runtime_status IN ('online','degraded','offline','disabled','unknown'))`），
  以 Health Evaluator 的写入为准，**最终一致**；
- 因此读取时以 `agent_instances` 为准（`[状态机 §11](../domain/state-machines.md)` 的一致性保证表：
  派生态最终一致，观测态最终一致，期望态强一致）。

---

## 9. 接口调用示例

### 9.1 心跳上报 `POST /v1/agents/{agent_id}/heartbeat`

请求头：`X-Agent-Key: ak_live_ab12...`（`agentKey` 安全方案）。
服务端**以 Agent Key 反查出的 `agent_id` 为准**，路径中的 `agent_id` 仅作一致性校验。

请求体（字段名与 `HeartbeatRequest` 严格一致）：

```json
{
  "instance_id": "inst_01HZY8K3M7QWERTYUIOPASDFGH",
  "status": "healthy",
  "reason": "all capabilities ready",
  "metrics": {
    "inflight": 3,
    "qps": 42.5,
    "memory_mb": 512.0,
    "queue_depth": 0
  },
  "timestamp": "2026-12-12T09:31:00Z"
}
```

成功响应（统一包络，`data` 为心跳专属字段）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "instance_id": "inst_01HZY8K3M7QWERTYUIOPASDFGH",
    "next_heartbeat_in_sec": 30,
    "server_time": "2026-12-12T09:31:02Z"
  },
  "trace_id": "tr_01HZY8K3M7QWERTYUIOPASDFGH",
  "request_id": "req_01HZY8K3M7QWERTYUIOPASDFGH",
  "timestamp": "2026-12-12T09:31:02Z"
}
```

失败响应示例（Agent Key 无效，HTTP 401，`data` 恒为 `null`）：

```json
{
  "code": 40008,
  "message": "agent key invalid",
  "data": null,
  "trace_id": "tr_01HZY8K3M7QWERTYUIOPASDFGH",
  "request_id": "req_01HZY8K3M7QWERTYUIOPASDFGH",
  "timestamp": "2026-12-12T09:31:02Z",
  "details": { "reason": "expired" }
}
```

### 9.2 状态上报 `POST /v1/agents/{agent_id}/status`

请求体（字段名与 `StatusReport` 严格一致；该来源在 Health Evaluator 中优先级最高）：

```json
{
  "instance_id": "inst_01HZY8K3M7QWERTYUIOPASDFGH",
  "status": "degraded",
  "reason": "db connection pool exhausted"
}
```

成功响应：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "instance_id": "inst_01HZY8K3M7QWERTYUIOPASDFGH",
    "server_time": "2026-12-12T09:35:10Z"
  },
  "trace_id": "tr_01HZY8K3M7QWERTYUIOPASDFGH",
  "request_id": "req_01HZY8K3M7QWERTYUIOPASDFGH",
  "timestamp": "2026-12-12T09:35:10Z"
}
```

> 成功响应的 `data` **不是** `null`——`data` 承载业务值是包络的恒定语义（C-18 / C-96）。
> 心跳与状态上报都回 `instance_id`，让智能体确认"平台认出的是我上报的那个实例"。

> `status_report` 的 `status` 允许 `healthy` / `degraded` / `unhealthy` / `unreachable`，
> **不含 `unknown`**——自报路径无法声称"未知"。
> 若需要表达"进程已不可达"，应上报 `unreachable`；但注意心跳超时仍是无条件判 `unreachable` 的路径。

### 9.3 本文档涉及的错误码

| 码      | 常量                     | HTTP | 在健康链路中的触发场景                                                     |
| ------- | ------------------------ | ---- | -------------------------------------------------------------------------- |
| `20008` | `HEALTH_CHECK_FAILED`    | 503  | 注册期对 `runtime.health_path` 的连通性探测失败（依赖侧不健康，C-11）      |
| `20001` | `MANIFEST_INVALID`       | 400  | `health` 段违反 R-01（`offline_timeout_sec < heartbeat_interval_sec × 2`） |
| `30001` | `AGENT_OFFLINE`          | 503  | 派生 `runtime_status = offline`（心跳超时或探测持续失败）时调用            |
| `30002` | `AGENT_TIMEOUT`          | 504  | 在 `timeout_ms` 内未收到智能体完整响应                                     |
| `30006` | `AGENT_OVERLOADED`       | 503  | 已达 `max_concurrency` 或能力级并发上限（常伴随 `degraded`）               |
| `40008` | `AGENT_KEY_INVALID`      | 401  | `X-Agent-Key` 不存在、已吊销、已过期或格式非法                             |
| `40009` | `AGENT_KEY_MISMATCH`     | 403  | Agent Key 与 URL 中的 `agent_id` 不绑定（以 key 反查结果为准，C-04）       |
| `40002` | `UNAUTHENTICATED`        | 401  | 缺少凭据、凭据格式非法，或凭据类型不适用于该接口                           |
| `10006` | `RATE_LIMITED`           | 429  | 短窗口速率超限（响应带 `X-RateLimit-*` 与 `Retry-After`）                  |
| `50002` | `DEPENDENCY_UNAVAILABLE` | 503  | 外部依赖（Redis / MQ / 智能体上游）不可用                                  |

> **勘误提示**：[状态机 §10](../domain/state-machines.md) 的错误码表把 `30001` 写成
> `AGENT_NOT_AVAILABLE`，`20010` 写成 `AGENT_VERSION_RETIRED`。
> 按 [error-codes.yaml](./error-codes.yaml) 的单一真源定义，
> `30001` 的常量名是 **`AGENT_OFFLINE`**，`20010` 是 `VERSION_RETIRED`。
> 本文档只使用码表中真实存在的常量名。
