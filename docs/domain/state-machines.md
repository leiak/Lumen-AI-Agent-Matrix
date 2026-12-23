# 状态机与健康裁决

> **本文档是平台状态语义的唯一真源。**
> 任何文档出现 `status` / `health_status` / `runtime_status` 的取值与流转，必须与本文档一致。
>
> **真源状态**：状态**取值**的真源在 `docs/data/database-ddl.sql` 的 CHECK 约束；
> 本文档是状态**语义与流转规则**的唯一真源。

## 相关

- [领域模型](./domain-model.md) —— 实体与关系
- [租户隔离](./tenancy-isolation.md) —— 多租户强制规则
- [错误码](../contracts/error-codes.md) —— 状态相关错误码
- [心跳与健康](../contracts/health-heartbeat.md) —— Health Evaluator 细则
- [编排 DSL](../contracts/orchestration.md) —— 编排节点与执行态
- [冲突台账](../conflict-ledger.md) —— C-05 / C-08 / C-21 裁决

---

## 1. 为什么必须拆成两套状态

旧设计里"智能体状态"混在一张表的一个 `status` 列上，同时承载了三类互不相容的含义：

1. **平台希望它是什么**（用户点了"启用"）
2. **它现在实际是什么**（进程还活着吗）
3. **目录条目是否还有效**（是不是已归档）

把它们塞进一个字段，会导致三个具体故障：

- 用户点了"启用"，但智能体进程没起来 → 状态显示 `enabled`，用户以为好了，调用全部失败。
- 智能体心跳超时 → 需要自动变成"离线"，但 `enabled` 是用户设的期望，不能被系统改写。
- 智能体归档了，但某个环境还部署着它 → 目录态与部署态打架。

**裁决（C-05）**：平台不设单一状态字段表达一切，改为**期望态 / 观测态二分**，
再由一个**派生态**字段把两者合成对外可读的状态。

```
                    期望态（人写）              观测态（系统写）
              agent_deployments.status    agent_instances.health_status
                    draft/registering/          unknown/healthy/degraded/
                    enabled/disabled/           unhealthy/unreachable
                    deprecated/deleted
                            │                        │
                            └──────────┬─────────────┘
                                       ▼
                              派生 runtime_status
                        online/degraded/offline/disabled/unknown
```

---

## 2. 期望态：`agent_deployments.status`

**含义**：管理员（或自动化流程）**希望**这个部署处于什么状态。
**谁可以写**：只有管理操作（API 的 enable / disable / register / delete）可以写。
**系统会不会自动改**：不会。系统只能通过派生字段反映实际情况，**绝不改写期望态**。

| 值            | 含义                                                 | 可否被调用         | 允许的下一态                          |
| ------------- | ---------------------------------------------------- | ------------------ | ------------------------------------- |
| `draft`       | 已登记但未启用（刚注册、等待配置或审批）             | 否                 | `registering` / `enabled` / `deleted` |
| `registering` | 正在执行注册后置流程（健康检查、凭据下发、实例登记） | 否                 | `enabled` / `draft` / `deleted`       |
| `enabled`     | 已启用，参与路由与调用                               | 是                 | `disabled` / `deprecated` / `deleted` |
| `disabled`    | 已禁用，不参与路由，但配置与凭据保留                 | 否（`20014`）      | `enabled` / `deleted`                 |
| `deprecated`  | 已废弃（版本被新版本取代或 `deprecate_after` 到期）  | 是（带告警响应头） | `deleted` / `enabled`                 |
| `deleted`     | 已删除（软删除）                                     | 否                 | —（终态）                             |

```mermaid
stateDiagram-v2
    [*] --> draft: 注册（dry_run=false 且未启用）
    draft --> registering: 管理员启用 / 自动注册完成
    registering --> enabled: 健康检查通过 + 实例登记完成
    registering --> draft: 健康检查失败（20008）
    enabled --> disabled: 管理员禁用
    disabled --> enabled: 管理员重新启用
    enabled --> deprecated: 版本被取代 / deprecate_after 到期
    deprecated --> enabled: 回滚（恢复旧版本）
    enabled --> deleted: 管理员删除
    disabled --> deleted: 管理员删除
    deprecated --> deleted: 管理员删除
    deleted --> [*]
```

**不变量**：

- I-1：`deleted` 是终态，不可回到其他态。要"复活"必须重新注册。
- I-2：`status = 'enabled'` 是**参与路由的唯一条件**。`deprecated` 不参与路由。
- I-3：期望态的任何变更都必须写审计（`audit_events`）。
- I-4：期望态**不存在** `online` / `offline` / `degraded` / `healthy` 这些值——
  写入会被 DDL 的 CHECK 约束拒绝（冒烟测试 T3 覆盖）。
- I-18：期望态迁移的作用域是**部署**（`deployment_id`），**不是**智能体（C-80）。
- I-19：目标态幂等——目标态已达成时返回 HTTP 200 且 `changed = false`，**不写库、不写审计**。
- I-20：非法迁移一律返回 `20012`，`details` 必含 `current_state` / `attempted_action` / `allowed_actions`。
- I-21：期望态迁移用**乐观锁**实现，绝不覆盖并发操作者的意图。

---

## 2.1 期望态迁移动作（部署级）

期望态的**粒度是部署（deployment），不是智能体**。`agent_deployments` 在同一
`(project_id, environment_id, agent_id)` 下可以同时存在多条记录（灰度期多版本共存，C-21），
所以"启用 / 禁用"必须指明**哪一条部署**——否则停旧版本会把新版本一起停掉，
LF-08 的终态（单一版本 `weight=100`，其余 `disabled`）永远收敛不了。

### 2.1.1 动作与端点

| 动作 | operationId         | 端点                                                                                   | 目标态     | 权限点          |
| ---- | ------------------- | -------------------------------------------------------------------------------------- | ---------- | --------------- |
| 启用 | `enableDeployment`  | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/enable`  | `enabled`  | `agent:enable`  |
| 禁用 | `disableDeployment` | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/disable` | `disabled` | `agent:disable` |

| 动作 | 允许的来源态                                                |
| ---- | ----------------------------------------------------------- |
| 启用 | `draft` / `registering` / `disabled` / `deprecated`（回滚） |
| 禁用 | `enabled`                                                   |

> **期望态按部署粒度、观测态按实例粒度**——这不是不对称，是两条轴各自的最小收敛单元。
> `offlineAgent` / `onlineAgent` 写的是**观测侧的人工下线标记**
> （`agent_instances.manually_offlined`，C-84），
> 期望态不变，与本节的 `enable` / `disable` 是两件事（C-80）。

### 2.1.2 目标态幂等

目标态**已经达成**时（例如对 `enabled` 的部署再调一次启用）：

- 返回 HTTP **200**，`data.changed = false`；
- **不写库、不写审计**——状态没变就没有状态变更事件（I-19）；
- 响应其余字段（`deployment_id` / `agent_id` / `version_id` / `status`）照常返回。

这条规则让控制台和 CI 可以放心地重复点击 / 重试。

### 2.1.3 非法迁移与 `allowed_actions`

来源态不在上表时返回 `20012 DEPLOYMENT_STATE_INVALID`（HTTP 409），`details` 含：

| 字段               | 含义                                                          |
| ------------------ | ------------------------------------------------------------- |
| `current_state`    | 迁移前的期望态                                                |
| `attempted_action` | 本次尝试的动作（`enable` / `disable`）                        |
| `allowed_actions`  | **当前态下可用的端点动作**列表（取值域 `enable` / `disable`） |

`allowed_actions` 的取值表：

| 当前态                    | `allowed_actions` |
| ------------------------- | ----------------- |
| `draft` / `registering`   | `["enable"]`      |
| `enabled`                 | `["disable"]`     |
| `disabled` / `deprecated` | `["enable"]`      |
| `deleted`                 | `[]`              |

> `allowed_actions` 只列**端点可触发的动作**（`enable` / `disable`），不列 `registering` /
> `deprecated` / `deleted` 这些由生命周期或删除端点驱动的迁移。
> 该字段供调用方做按钮可用性判断，**不构成客户端状态机**——服务端仍是唯一裁决方。

### 2.1.4 乐观锁

状态迁移用**乐观锁**实现：`UPDATE ... WHERE id = $id AND status = $from_status`。
影响 0 行说明期望态在"读"与"写"之间被别的操作者改了——此时**重新读一次**，
按**实际**状态报 `20012`（`current_state` 是重读到的真实态），**绝不覆盖**另一方的意图。

### 2.1.5 派生缓存列的同步

状态迁移同时更新 `agent_deployments.runtime_status` 缓存列：

| 目标态     | `runtime_status` 缓存值 | 说明                                   |
| ---------- | ----------------------- | -------------------------------------- |
| `disabled` | `disabled`              | 期望态直接决定，观测冻结（I-8）        |
| `enabled`  | `unknown`               | 观测尚未刷新，等 Health Evaluator 裁决 |

### 2.1.6 与 `updateDeployment` 的分工

| 端点                                             | 改什么                                        | 改不改期望态 |
| ------------------------------------------------ | --------------------------------------------- | ------------ |
| `updateDeployment`（PATCH）                      | `weight` / `display_name_override` / `config` | **否**       |
| `enableDeployment` / `disableDeployment`（POST） | 期望态 `status`                               | **是**       |

两者分开是为了避免顺序耦合（`docs/domain/lifecycle-and-drift.md` §4.3）：
"调参数"和"改期望态"互不依赖，任一端强制另一端的不变量都会制造隐式先后。

---

## 3. 观测态：`agent_instances.health_status`

**含义**：系统**实际观测到**的实例运行状况。
**谁可以写**：只有健康证据写入路径（心跳接收器、探测器、状态上报接收器）
与 **Health Evaluator** 可以写。管理操作**不能**直接写。

| 值            | 含义                                                     | 判定依据                                                            |
| ------------- | -------------------------------------------------------- | ------------------------------------------------------------------- |
| `unknown`     | 尚无心跳证据（刚注册、还没到第一次心跳），或期望态已下线 | 无心跳证据；或期望态 `disabled` / `deleted`（**规则 -2 冻结**）     |
| `healthy`     | 明确健康                                                 | 心跳新鲜且自报 healthy（或更新的状态上报报 healthy）                |
| `degraded`    | 部分可用（负载高、个别能力失败、指标超阈值）             | 心跳或状态上报自报 degraded                                         |
| `unhealthy`   | 明确不健康，但**仍可达**                                 | 心跳 / 状态上报自报 unhealthy，或心跳自报 healthy 而探测连续失败 ≥5 |
| `unreachable` | **不可达**                                               | 心跳超时（**无条件**），或自报 unreachable，或人工下线标记          |

> **探测成功不能单独成立 `healthy`**（规则 5）：`healthy` 的唯一来源是**新鲜心跳的自报**
> （或比心跳更新的状态上报）。平台探测只证明"端点可达"，它能把 `healthy` 拉低成 `unhealthy`，
> 但**不能**把 `unknown` 拉高成 `healthy`——否则一个从未发过心跳的实例会被探测"认证"为在线（C-88 / C-90）。

> **观测态只有 Health Evaluator 能写**：管理操作（含人工下线）**不能**直接写 `health_status`——
> 人工下线写的是实例上的**状态位** `manually_offlined`，由裁决器读它并产出 `unreachable`（规则 -1 / C-84）。
>
> **期望态下线时观测态冻结**（规则 -2 / I-8）：期望态被改为 `disabled` / `deleted` 后，
> 观测态冻结在 `unknown`——**无论**证据说什么，也**无论**有没有人工下线标记。
> 重新 `enable` 之后，观测态由下一次裁决按当时的证据重新算出来。

```mermaid
stateDiagram-v2
    [*] --> unknown
    unknown --> healthy: 收到心跳 healthy
    unknown --> degraded: 收到心跳 degraded
    unknown --> unhealthy: 收到心跳 unhealthy
    unknown --> unreachable: 心跳超时（超过 offline_timeout_sec）
    healthy --> degraded: 收到心跳 degraded / 收到更新的状态上报 degraded
    healthy --> unhealthy: 收到心跳 unhealthy / 探测连续失败 ≥5 次
    healthy --> unreachable: 心跳超时 / 人工下线（规则 -1）
    degraded --> healthy: 心跳 healthy
    degraded --> unhealthy: 收到心跳 unhealthy / 收到更新的状态上报 unhealthy
    degraded --> unreachable: 心跳超时 / 人工下线（规则 -1）
    unhealthy --> healthy: 心跳 healthy
    unhealthy --> unreachable: 心跳超时 / 人工下线（规则 -1）
    healthy --> unknown: 期望态 disabled/deleted（规则 -2 冻结）
    degraded --> unknown: 期望态 disabled/deleted（规则 -2 冻结）
    unhealthy --> unknown: 期望态 disabled/deleted（规则 -2 冻结）
    unreachable --> unknown: 期望态 disabled/deleted（规则 -2 冻结）
    unreachable --> healthy: **收到新的心跳**（唯一恢复路径）
    unreachable --> healthy: onlineAgent 清除人工下线标记且心跳新鲜
```

> **图上的迁移规则就是 §4.4 判定表的行**：没有"探测失败 → degraded"这条边——探测在阈值前**不翻转**
> 观测态，在阈值后只把**自报 healthy** 的实例拉低成 `unhealthy`（规则 4 / C-89 / C-90）。

**不变量**：

- I-5：`unreachable` 的**唯一恢复路径是收到新的心跳**。探测成功**不能**把 `unreachable` 拉回 `healthy`
  —— 否则一次偶然成功的探测就会掩盖真实的进程死亡（**防抖动**，C-08）。
  （人工下线是**另一条**独立的置位 / 清除路径，见 **I-22**；"唯一"说的是**心跳超时**这一成因。）
- I-6：心跳超时 → `unreachable` 是**无条件**的，不看探测结果。
- I-7：探测连续失败 ≥5 次**且心跳自报 `healthy`** → `unhealthy`（**不置 `unreachable`**）。
  含义：进程活着但业务不通。探测解决的是"**心跳说健康、业务却不通**"这一矛盾；
  心跳已自报 `degraded` / `unhealthy` 时不存在矛盾，探测**不再升级**（C-89）。
- I-23：**探测在阈值前不翻转任何观测态**。连续失败次数 < 5 时，观测态**完全不受探测影响**
  （不是 `degraded`，也不是 `unhealthy`）；达到阈值 5 时也**只**能把**自报 `healthy`** 的实例
  拉低为 `unhealthy`（I-7）。探测**永远**不能把实例拉高（C-88 / C-90）。
- I-8：期望态为 `disabled` / `deleted` 时停止探测与心跳处理，观测态**冻结**在 `unknown`
  （裁决**规则 -2**，优先于人工下线标记，见 §4.3）。
- I-9：观测态**不存在** `online` / `offline` / `enabled` / `disabled` 这些值
  （DDL CHECK 约束；冒烟测试 T8 覆盖）。
- I-22：**人工下线标记** `agent_instances.manually_offlined` 是实例上的**状态位**，**不是**证据行
  （C-84）。它置位时裁决器**无条件**判 `unreachable`（规则 -1），**优先于**心跳与状态上报
  （期望态已 `disabled` / `deleted` 时由更早的**规则 -2** 冻结为 `unknown`，C-92）；
  它的**唯一**清除路径是 `onlineAgent` 端点——心跳与状态上报**不得**清除它。
  理由：证据是**时间序列**，下一条心跳就会盖掉一条"人工下线"证据，人工下线必须活得比证据久。

---

## 4. Health Evaluator：单一裁决器

旧设计里心跳与探测**各自直接改状态**，两条路径会互相覆盖——探测成功可以把刚被判离线的实例改回在线，
心跳又能把探测判死的实例拉起来。最终状态取决于"谁最后写"。

**裁决（C-08）**：三条路径**只写证据，不改状态**。
新增 `agent_health_evidence` 表存证据，由**唯一的 Health Evaluator** 定期（10 秒）裁决。

### 4.1 证据模型

`agent_health_evidence` 每行是一条证据。**物理结构以 [DDL](../data/database-ddl.sql) 为准**（`agent_health_evidence` 表）；本节只解释每列的语义。

| 列                 | 含义                                                         | 备注                                                        |
| ------------------ | ------------------------------------------------------------ | ----------------------------------------------------------- |
| `id`               | 证据行自增主键（`BIGSERIAL`）                                | **非业务 ID**，不参与对外暴露，不进 API 响应                |
| `tenant_id`        | 租户隔离键                                                   | RLS 策略以此过滤（ES-56 / C-10）                            |
| `agent_id`         | 证据归属的智能体                                             | 与 `instance_id` 冗余一份，便于按智能体维度查询             |
| `instance_id`      | 证据归属的运行实例                                           | 裁决的最小粒度                                              |
| `deployment_id`    | 证据归属的部署（可空）                                       | 实例未绑定部署时为空                                        |
| `source`           | 证据来源：`heartbeat` / `probe` / `status_report` / `invoke` | `invoke` 是调用期证据，**裁决只用前三条**                   |
| `observed_status`  | 该证据**声称**的状态                                         | CHECK：`healthy` / `degraded` / `unhealthy` / `unreachable` |
| `observed_at`      | 证据**产生**时间（智能体侧）                                 | 智能体自报的时刻，可与平台侧时钟有偏差                      |
| `consecutive_fail` | 截至该条证据的连续失败计数                                   | 探测路径使用；其余路径恒为 0                                |
| `detail`           | 结构化附加信息（JSONB）                                      | `detail.reason` / `detail.metrics` / 上游状态 / 耗时        |
| `created_at`       | 平台**收到 / 落库**时间（平台侧）                            | **新鲜度判定以本列为准**（不是 `observed_at`）              |

> **两套字段名的映射**：裁决伪代码里用 `status` / `reason` / `metrics` / `received_at` 这套**逻辑名**，物理列分别是 `observed_status` / `detail.reason` / `detail.metrics` / `created_at`。映射关系见 [心跳与健康 §2.3](../contracts/health-heartbeat.md)。
>
> **为什么新鲜度看 `created_at` 而不是 `observed_at`**：`observed_at` 由智能体自报，**客户端时钟不可信**——把"是否超时"的判定建立在不可信时钟上，等于把在线判定交给接入方。平台收到证据的时刻才是平台能担保的事实。
>
> **证据不能声称 `unknown`**：`observed_status` 的 CHECK 里**没有** `unknown`。`unknown` 只是 `agent_instances.health_status` 的**初始 / 兜底**取值——"没有任何证据"与"声称自己未知"是两件不同的事，前者由裁决器判定，后者不是一个合法的自报状态。
>
> **证据的行号不是业务 ID**：本表主键是 `BIGSERIAL`，**不是** `evt_` 前缀 + ULID。证据行**不对外暴露**，不参与 `Idempotency-Key` 语义，也不需要 ID 前缀。

### 4.2 优先级

```
status_report  >  heartbeat  >  probe
（智能体自报）    （周期心跳）    （平台主动探测）
```

**理由**：`status_report` 是智能体**主动**报告的业务状态，最准确，且能立即生效；
心跳是周期性的，滞后最多一个周期；探测是平台视角，只能证明"端点可达"，无法证明业务健康。

### 4.3 裁决算法

```text
evaluate(instance):
  now = 当前时间
  latest_report = 最近一条 status_report 证据
  latest_beat  = 最近一条 heartbeat 证据
  probe_state  = 最近一次探测结果（连续失败计数 consecutive_probe_failures）

  # 规则 -2（最高优先级）：期望态已 disabled/deleted → unknown（I-8 冻结）
  #   不该再对外服务的实例既不在线也不离线——不看证据，也不看人工下线标记。
  #   "冻结"的含义是观测态不再有意义；期望态重新 enable 后由下一次裁决按当时的证据重算。
  if expected_status == 'disabled' or expected_status == 'deleted':
      return unknown

  # 规则 -1（插队规则）：人工下线标记 → unreachable，无条件
  #   人工下线是运维的**显式指令**，优先于一切自动判定：
  #   即使心跳新鲜、即使 status_report 刚报 healthy，实例仍是不可用的。
  if instance.manually_offlined:
      return unreachable

  # 规则 0：尚无心跳证据 → unknown
  # （"从未收到过"与"收到了但超时"是两回事，见下方说明）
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
  #   探测解决的是"心跳说健康、业务却不通"这一**矛盾**；
  #   心跳已自报 degraded/unhealthy 时不存在矛盾，探测不再升级（规则 3 已返回）。
  if consecutive_probe_failures >= 5:
      return unhealthy          # 心跳仍新鲜 → 进程活着但业务不通

  # 规则 5：探测成功不改变心跳结论
  return healthy
```

**关键点**：

- **规则 -2 排在最前**（编号为负，是"插队规则"的记号）。期望态已是 `disabled` / `deleted` 时，
  观测态**冻结**在 `unknown`（I-8）——既不看证据，也不看人工下线标记：
  "不该再对外服务的实例既不在线也不离线"，判成 `healthy` / `degraded` / `unreachable`
  都是在描述一个平台已经不再关心的状态。冻结的推论是：**期望态重新 `enable` 之后，
  观测态由下一次裁决按当时的证据重新算出来**（心跳还在发就还是 `healthy`，
  心跳早就停了就是 `unreachable`）。
- **规则 -1 紧随其后**。它是**运维指令**，不是**观测结论**：
  证据能证明"进程还活着"，但证明不了"运维希望它被路由"。人工下线时即使心跳新鲜、
  `status_report` 刚报 `healthy`，实例仍判 `unreachable`——否则"下线"这件事会在下一个心跳周期
  被自己撤销（C-84 / I-22）。
- **规则 0 必须排在规则 1 前面，且它的条件是"没有心跳"**。若没有规则 0 先拦一道，**从未收到过心跳**的实例会被判成 `unreachable`——但"从来没上线过"和"上线后失联"是**两件不同的事**：前者不该触发离线告警（否则每个刚注册的智能体都会立刻告警）。§3 的观测态表与 §4.4 判定表都规定"从未收到 → `unknown`"，本节按该结论执行。
  规则 0 的条件**只看心跳**，不看 `status_report` 与探测：有探测证据而没有心跳时，实例**仍然**是 `unknown`——
  心跳是**存活基线**，`status_report` 的新旧比较（规则 2）也必须以心跳为基准，没有心跳就没有基准（C-88）。
- 规则 1 紧随规则 0 —— **心跳超时是无条件判定**，探测成功也救不回来（I-5）。
- 规则 2 要求 `status_report` 比心跳**更新**，否则以心跳为准（避免过期的自报覆盖新心跳）。
- 规则 3 依赖规则 1 已排除心跳超时，因此"心跳仍新鲜"是前提。
- **规则 3 先于规则 4**：心跳自报 `degraded` / `unhealthy` 时**直接采信**，探测**不再升级**。
  探测的作用是解决"心跳说健康、业务却不通"这一**矛盾**，只把 `healthy` 拉低成 `unhealthy`；
  若心跳已经自报不健康，平台没有理由把它升级成更严重的档位——探测的优先级本来就最低（C-89）。
- 规则 5 明确"探测成功不改变心跳结论"——只有心跳与状态上报能把实例判成 `unreachable` 之外的任何状态。

### 4.4 判定表

**适用前提**：`manually_offlined = false`（未人工下线）**且**期望态为 `enabled` / `deprecated`
（期望态为 `disabled` / `deleted` 时由**规则 -2** 冻结为 `unknown`，本表整表不适用——见 I-8）。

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

> 表中"心跳超时"行**优先于**其余所有行：`status_report` 再新也不能把心跳已超时的实例判为在线——这正是规则 1"无条件"的含义。
>
> 口径定义："新鲜" = `now − 心跳.created_at ≤ offline_timeout_sec`；"有且更新" = 存在 `status_report` 证据且其 `created_at ≥ 心跳.created_at`；"有但比心跳旧" = 存在 `status_report` 证据但其 `created_at < 心跳.created_at`。

**人工下线优先（C-84 / 规则 -1）**：`manually_offlined = true` 时，上表**整表不适用**——

| 人工下线标记 | 期望态                                             | 最终 `health_status`                  |
| ------------ | -------------------------------------------------- | ------------------------------------- |
| 已置位       | `enabled` / `deprecated` / `draft` / `registering` | `unreachable`（**无条件**）           |
| 已置位       | `disabled` / `deleted`                             | `unknown`（I-8 冻结，优先于人工下线） |

标记**只**由 `offlineAgent` 置位、**只**由 `onlineAgent` 清除；心跳与状态上报**不得**清除它（I-22）。

### 4.5 周期与参数

| 参数                  | 默认值                                | 来源                                                                |
| --------------------- | ------------------------------------- | ------------------------------------------------------------------- |
| Health Evaluator 周期 | 10 秒                                 | 平台配置                                                            |
| 探测周期              | `min(heartbeat_interval_sec, 60)` 秒  | 平台配置                                                            |
| 探测超时              | 3 秒                                  | 平台配置                                                            |
| 探测重试次数          | 1 次（单次探测不重试）                | 平台配置                                                            |
| 探测连续失败阈值      | 5 次                                  | 平台配置                                                            |
| 心跳超时              | `manifest.health.offline_timeout_sec` | **Manifest 声明**，必须 ≥ `heartbeat_interval_sec × 2`（规则 R-01） |

---

## 5. 派生态：`runtime_status`

对外 API 暴露的 `runtime_status` 是**期望态与观测态的合成**，由服务端在查询时计算，**不落库**
（DDL 中的 `agent_deployments.runtime_status` 是缓存列，以 Health Evaluator 的写入为准，最终一致）。

| 期望态                   | 观测态        | → `runtime_status` |
| ------------------------ | ------------- | ------------------ |
| `disabled` / `deleted`   | 任意          | `disabled`         |
| `draft` / `registering`  | 任意          | `unknown`          |
| `enabled` / `deprecated` | `healthy`     | `online`           |
| `enabled` / `deprecated` | `degraded`    | `degraded`         |
| `enabled` / `deprecated` | `unhealthy`   | `offline`          |
| `enabled` / `deprecated` | `unreachable` | `offline`          |
| `enabled` / `deprecated` | `unknown`     | `unknown`          |

```mermaid
flowchart TD
  A[期望态] --> B{期望态是<br/>disabled/deleted?}
  B -->|是| Z1[disabled]
  B -->|否| C{期望态是<br/>draft/registering?}
  C -->|是| Z2[unknown]
  C -->|否| D[观测态]
  D -->|healthy| Z3[online]
  D -->|degraded| Z4[degraded]
  D -->|unhealthy| Z5[offline]
  D -->|unreachable| Z6[offline]
  D -->|unknown| Z7[unknown]
```

> **注意**：`unhealthy` 与 `unreachable` 都映射为 `offline`。
> 二者的区别保留在 `agent_instances.health_status` 中（用于告警分级与排障），
> 对外的粗粒度视图不区分——"业务不通"和"进程死了"对调用方是同一种失败。

---

## 6. 灰度：`weight` 与路由（C-21）

同一 `(project_id, environment_id, agent_id)` 下可以有**多个 `enabled` 部署**（不同版本），
靠 `weight` 做流量分配。

### 6.1 路由算法

```text
candidates = SELECT * FROM agent_deployments
             WHERE tenant_id = ? AND project_id = ? AND environment_id = ?
               AND agent_id = ? AND status = 'enabled'
             -- 走部分唯一索引 uq / idx_agent_deployments_route
             -- 再按能力收窄：其版本的 manifest 声明了本次请求的 capability
             -- （C-107：capabilities 是按 agent_version_id 建的派生索引）

if candidates is empty:
    return 30001 AGENT_OFFLINE

total = sum(c.weight for c in candidates)
r = random(0, total)          # 均匀随机，取值 [0, total)
acc = 0
for c in candidates (按 id 排序，保证确定性):
    acc += c.weight
    if r < acc:
        return c               # 命中
return candidates[-1]          # 兜底（浮点误差保护）
```

- 单条候选 → 100% 命中。
- `weight` 取值范围 `0..10000`（DDL CHECK）。**`weight = 0` 表示完全不接流量**（用于预热与紧急摘流）。
- 命中后把 `deployment_id` / `version_id` / `hit_weight` 写入 `call_records`。
- **候选集必须按能力收窄**（C-107）：只有其版本声明了该能力的部署才参与随机。
  否则灰度期间命中老版本会随机报 `30014 CAPABILITY_NOT_FOUND`——那是平台自己
  制造的错误，不该由调用方承担。收窄是**仓储层 SQL 的责任**，领域层只做加权随机。
- **异步任务不走这条算法**（C-109）：受理时选定的部署被记进 `tasks.deployment_id`，
  执行时按部署 ID 直接取，**不重新灰度**——否则同一次任务可能落在另一个版本上。

#### 环境怎么来（C-112）

调用的 URL 里**没有环境段**（`POST /v1/projects/{project_id}/agents/{agent_id}/invoke`），
但路由作用域是 `(project_id, environment_id, agent_id)`。调用落在**项目的默认环境**上：

| 优先级 | 规则                                                                             |
| ------ | -------------------------------------------------------------------------------- |
| ①      | `projects.settings.default_environment`（项目级显式指定的环境名）                |
| ②      | `environments.is_default = true`                                                 |
| ③      | 该项目**最早创建**的环境（`created_at ASC`）——兜底，保证结果**确定**，不依赖行序 |

- 三条规则收敛到**一条 SQL 的 `ORDER BY`**，因此同一项目在任何节点上算出的候选集**完全一致**——
  这是灰度可复现的前提（否则同一个请求在两个实例上可能命中不同版本）。
- 项目**没有任何环境** → 候选集为空 → `30001 AGENT_OFFLINE`。
- 换环境的唯一方式是改项目的默认环境或 `default_environment`——**没有**"调用时临时指定环境"的入口。

### 6.2 灰度调整

| 操作                                                          | 效果                                            |
| ------------------------------------------------------------- | ----------------------------------------------- |
| 把新版本部署置 `enabled`，`weight = 10`；老版本 `weight = 90` | 10% 流量走新版本                                |
| 把新版本 `weight` 提到 100，老版本降到 0                      | 全量切到新版本（老版本仍 `enabled` 但不接流量） |
| 把老版本置 `disabled`                                         | 老版本立即退出路由                              |
| 把老版本 `weight = 0` 并观察                                  | 预摘流，保留配置以便回滚                        |

**不变量**：

- I-10：候选集合**只包含 `status = 'enabled'`** 的部署。`deprecated` 不接流量。
- I-11：同 `(tenant, project, environment, agent, version)` 只能有一条非 `deleted` 部署（部分唯一索引）。
- I-12：灰度只影响**新发起的调用**；已建立的连接/流式调用不切换目标。
- I-13：权重变更**不影响** `call_records` 的历史记录。
- I-24：候选集合**按能力收窄**——只有其版本声明了该能力的部署才参与随机（C-107）。
  平台查不到任何能力声明 → `30014 CAPABILITY_NOT_FOUND`；智能体明确拒绝 → `30003`。
- I-25：异步任务**锁定受理时的部署**（C-109）。执行阶段不重新灰度；部署在此期间
  被下线 / 删除时，任务按 `20011` 失败，而不是改投另一个版本。
- I-26：调用的环境作用域**恒等于项目的默认环境**（C-112）——URL 不带环境段，
  默认环境由 `projects.settings.default_environment` → `environments.is_default` →
  最早创建的环境**三级降级**确定，且必须由同一节点得出（候选集可复现）。

---

## 7. 版本状态机：`agent_versions.status`

| 值           | 含义             | 调用行为                                                         | 进入方式                                                     |
| ------------ | ---------------- | ---------------------------------------------------------------- | ------------------------------------------------------------ |
| `active`     | 当前推荐版本     | 正常调用                                                         | 注册时默认；或从 `deprecated` 回滚                           |
| `deprecated` | 已废弃，计划下线 | **仍可调用**，响应带告警头（`X-Agent-Version-Deprecated: true`） | 管理员 deprecate / 新版本发布时自动 / `deprecate_after` 到期 |
| `retired`    | 已下线           | **拒绝调用**，返回 `20010 VERSION_RETIRED`                       | `retire_after` 到期自动，或管理员手动                        |

```mermaid
stateDiagram-v2
    [*] --> active
    active --> deprecated: deprecate / 新版本发布
    deprecated --> active: 回滚
    deprecated --> retired: retire_after 到期 / 手动下线
    retired --> [*]
```

**与部署状态的关系**：版本状态与部署期望态**正交**。
一个 `deprecated` 版本如果仍被部署为 `enabled`，它仍然接流量（这正是灰度期的常见状态）；
只有版本转 `retired` 才硬性拒绝调用。

---

## 8. 任务状态机：`tasks.status`

| 值          | 含义                                      | 可转出到                                        |
| ----------- | ----------------------------------------- | ----------------------------------------------- |
| `pending`   | 已受理，尚未开始                          | `running` / `canceled` / `failed` / `timeout`   |
| `running`   | 执行中                                    | `succeeded` / `failed` / `canceled` / `timeout` |
| `succeeded` | 成功，结果在 `tasks.result`               | —（终态）                                       |
| `failed`    | 失败，`error_code` / `error_message` 有值 | —（终态）                                       |
| `canceled`  | 被取消（平台主动或上游取消）              | —（终态）                                       |
| `timeout`   | 超过任务上限（**24 小时**）               | —（终态）                                       |

**不变量**：

- I-14：任务生命周期**上限 24 小时**。超时后平台置 `timeout` 并停止轮询（C-56）。该上限对 `pending` 同样生效——`pending` 也可转出到 `timeout`（见 [C-105](../conflict-ledger.md)）。
- I-15：`canceled` 是幂等的。重复调用 `cancelTask` 返回成功，不报错。
- I-16：结果 > **256KB** 时外置到对象存储，`tasks.result` 存 `{"__ref":"s3://..."}`（C-56）。
- I-17：`GET /v1/tasks/{task_id}` **即使任务失败也返回 HTTP 200**，失败信息体现在 `status` 与 `error_code` 中。

---

## 9. 编排执行状态机：`orchestration_executions.status`

| 值          | 含义                     |
| ----------- | ------------------------ |
| `running`   | 执行中                   |
| `completed` | 全部节点成功             |
| `failed`    | 有节点失败（可含已补偿） |
| `canceled`  | 被取消                   |
| `timeout`   | 超过编排 `timeout_ms`    |

平台只存**执行态镜像**（ADR-0004），权威状态在 Temporal。平台侧镜像允许最终一致，
但**每个节点**的 `node_states` 必须能定位到失败原因。

---

## 10. 状态相关错误码

| 码      | 常量                       | HTTP | 触发场景                                                         |
| ------- | -------------------------- | ---- | ---------------------------------------------------------------- |
| `20008` | `HEALTH_CHECK_FAILED`      | 503  | 注册时健康检查失败 → 期望态退回 `draft`                          |
| `20010` | `VERSION_RETIRED`          | 409  | 调用已 `retired` 的版本（`deprecated` 不拒绝调用，只返回告警头） |
| `20011` | `DEPLOYMENT_NOT_FOUND`     | 404  | 部署不存在，或不属于该 `project + agent`，或已软删除             |
| `20012` | `DEPLOYMENT_STATE_INVALID` | 409  | 对处于非法状态的部署执行状态迁移操作（`details` 见 §2.1.3）      |
| `20014` | `AGENT_DISABLED`           | 403  | 调用 `status = 'disabled'` 的部署                                |
| `30001` | `AGENT_OFFLINE`            | 503  | 无可用候选（无 `enabled` 部署，或全部 `unreachable`）            |

> **码表真源**：[error-codes.yaml](../contracts/error-codes.yaml)。
> 本表只列与状态机直接相关的码，**不是**完整码表；常量名与 HTTP 状态一律以码表为准。
> 破坏性变更冲突在版本创建时以 `20001 MANIFEST_INVALID` 报出（`details.errors` 逐条给出 JSON Pointer），
> 见 [version-compat](../contracts/version-compat.md)。

---

## 11. 一致性保证

| 保证           | 范围               | 机制                                                                                            |
| -------------- | ------------------ | ----------------------------------------------------------------------------------------------- |
| 期望态强一致   | 期望态变更         | 同一事务内写 `agent_deployments` + 写 `audit_events` + 发 outbox 事件                           |
| 观测态最终一致 | 观测态变更         | Health Evaluator 10 秒周期；`agent_instances.health_status` 与 `last_heartbeat_at` 同一事务写入 |
| 派生态最终一致 | `runtime_status`   | 查询时计算或读缓存列；以 `agent_instances` 为准                                                 |
| 路由原子       | 一次调用选中的部署 | 单条 SQL 取候选集 + 内存加权随机；`call_records` 记录命中结果                                   |
| 跨服务一致     | 事件               | outbox + **at-least-once 投递 + 消费端幂等**（C-58）                                            |
