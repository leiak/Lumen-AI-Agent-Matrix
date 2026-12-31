# 告警规则与告警实例

> **规则**（`alr_`）描述"什么条件下算异常"；**告警实例**（`alt_`）记录"某次异常正在发生"。两者是**两个实体**，ID 前缀必须区分。

**真源状态**：本文档是**平台能力名 → PromQL 语义映射、去抖与恢复策略、告警实例生命周期**的唯一真源。表结构以 [数据库 DDL](../data/database-ddl.sql) 为准；对外契约以 [openapi.yaml](../contracts/openapi.yaml) 为准。

## 相关

- [术语表与命名约定](../glossary.md) —— `alr_` / `alt_` 前缀、平台能力名清单
- [冲突裁决台账](../conflict-ledger.md) —— C-24（补齐 `alerts` 表）/ C-29（`expr` 平台预置）/ C-30（指标租户隔离）/ C-118（引擎的评估循环与指标数据源）
- [ADR-0018 告警引擎的评估循环与指标数据源](../adr/0018-alert-engine-evaluation-loop-and-metric-source.md) —— §12 的决策来源
- [数据库 DDL](../data/database-ddl.sql) —— `alert_rules` / `alerts` 表结构、索引与平台默认规则种子
- [平台 API 契约](../contracts/openapi.yaml) —— `AlertRule` / `Alert` / `AlertRuleUpsert` 与告警路径
- [观测性规范](./observability.md) —— 平台指标目录与 `debug` 调用的 SLA 排除口径
- [数据模型说明](../data/data-model-notes.md) —— 告警两表的租户列与索引

---

## 1. 两个实体

| 对比项   | 告警规则 `alert_rules`           | 告警实例 `alerts`                              |
| -------- | -------------------------------- | ---------------------------------------------- |
| ID 前缀  | `alr_`                           | `alt_`                                         |
| 语义     | "判定条件"（用户可创建、可编辑） | "一次异常的运行时记录"（系统生成）             |
| 生命周期 | 长期存在，`enabled` 控制启停     | 一次触发一条，恢复后终结                       |
| 数量关系 | 1 条规则                         | N 条实例（每次触发一条）                       |
| 删除行为 | —                                | 规则删除 → 实例级联删除（`ON DELETE CASCADE`） |

**规则 R-01（C-24）**：**禁止**把告警实例的 ID 前缀写成 `alr_`。API 路径参数也遵循此约定：规则用 `rule_id`（`^alr_...`），实例用 `alert_id`（`^alt_...`）。

**规则 R-02**：`alerts.rule_id` 引用 `alert_rules.id`；`alerts` 不持有规则的副本字段（阈值、窗口、表达式一律实时从规则读取），避免规则与实例语义漂移。

---

## 2. `alert_rules` 字段规范

| 字段                        | 类型        | 约束                                              | 说明                                         |
| --------------------------- | ----------- | ------------------------------------------------- | -------------------------------------------- |
| `id`                        | TEXT        | PK，`^alr_[0-9A-HJKMNP-TV-Z]{26}$`                | 规则 ID                                      |
| `tenant_id`                 | TEXT        | NOT NULL                                          | 租户边界                                     |
| `project_id`                | TEXT        | NOT NULL，FK → `projects(id)` `ON DELETE CASCADE` | 规则归属项目；项目删除时规则一并删除         |
| `name`                      | TEXT        | NOT NULL                                          | 规则名（项目内可读）                         |
| `target_type`               | TEXT        | NOT NULL，CHECK ∈ `{agent, deployment, project}`  | 监控对象类型                                 |
| `target_id`                 | TEXT        | 可空                                              | 对象 ID；`target_type='project'` 时为 NULL   |
| `metric`                    | TEXT        | NOT NULL，CHECK ∈ 7 个平台能力名                  | 平台能力名，见 §4                            |
| `operator`                  | TEXT        | NOT NULL，CHECK ∈ `{gt, gte, lt, lte, eq}`        | 比较符                                       |
| `threshold`                 | NUMERIC     | NOT NULL                                          | 阈值                                         |
| `window_sec`                | INT         | NOT NULL，`> 0`                                   | 评估窗口（秒）                               |
| `severity`                  | TEXT        | NOT NULL，CHECK ∈ `{info, warning, critical}`     | 严重级别                                     |
| `channels`                  | JSONB       | NOT NULL DEFAULT `[]`                             | 通知渠道数组                                 |
| `expr`                      | TEXT        | 可空                                              | **平台预置**的 PromQL 语义，用户不可自定义   |
| `enabled`                   | BOOLEAN     | NOT NULL DEFAULT `true`                           | 是否启用                                     |
| `strike_count`              | INT         | NOT NULL DEFAULT `0`                              | 连续**满足**条件的次数（触发去抖 N=2，§6）   |
| `recovery_count`            | INT         | NOT NULL DEFAULT `0`                              | 连续**不满足**条件的次数（恢复去抖 M=3，§6） |
| `created_by`                | TEXT        | NOT NULL                                          | 创建者（OIDC `sub` / `system`）              |
| `created_at` / `updated_at` | TIMESTAMPTZ | NOT NULL                                          | 时间戳                                       |

索引：`idx_alert_rules_project`（`tenant_id, project_id`）、`idx_alert_rules_target`（`tenant_id, target_type, target_id`）。

**规则 R-03**：`created_by` 是审计字段，**NOT NULL 且不允许为空**——旧 seed 缺失该列导致冒烟测试中断，是已修复的缺陷（C-63）。

**去抖计数的落点与归零时机（ADR-0018 决策 8 / C-118）**：两个计数挂在**规则**一侧，
与规则**同事务**更新——它们描述的是"这条规则最近连续满足/不满足了几次"，
而 `alerts` 表描述的是"这一次异常"，两者**不是同一件事**。归零时机逐条写死：

| 本轮判定           | 计数变化                  | 实例变化                   |
| ------------------ | ------------------------- | -------------------------- |
| 满足，达 N         | `strike_count` **归零**   | **创建** `firing` 实例     |
| 满足，未达 N       | `strike_count` **+1**     | 不创建（R-15 静默期）      |
| 不满足，未达 M     | `recovery_count` **+1**   | 保持 `firing`（R-16）      |
| 不满足，达 M       | `recovery_count` **归零** | 实例转 `resolved`（R-17）  |
| 已 `firing` 又满足 | 按前两行处理              | **更新**原实例，**不新建** |

### 2.1 `target_type` 与 `target_id`

| `target_type` | `target_id`    | 评估范围                                       |
| ------------- | -------------- | ---------------------------------------------- |
| `agent`       | `agt_` 前缀 ID | 该智能体在**本项目**下所有 deployment 的聚合值 |
| `deployment`  | `dep_` 前缀 ID | 该部署（含其版本）的聚合值                     |
| `project`     | NULL           | 本项目下所有智能体的聚合值                     |

**规则 R-04**：`target_type='project'` 时 `target_id` 必须为 NULL；其余两种必须非空且存在。**规则 R-05**：`target_id` 必须与 `target_type` 匹配其 ID 前缀，否则返回 `10001`。

---

## 3. `expr` 由平台预置（C-29）

**规则 R-06**：`expr` **由平台按 `metric` 预置，用户不可自定义**。理由：各租户自写表达式会导致同名能力语义不一致（如一个租户的 `error_rate` 含 `debug`、另一个不含），告警阈值失去可比性。

**规则 R-07**：创建 / 更新规则时，平台依据 `metric` 从内置表达式模板表取出 `expr` 并写入；`AlertRuleUpsert` 的 `additionalProperties: false` 且**不含** `expr` 字段，因此 API 层即拒绝用户传入自定义表达式。

**规则 R-08**：表达式模板中的窗口占位 `[WINDOW]` 在落库时替换为 `alert_rules.window_sec`（例如 `300` 秒 → `[5m]`）。落库的 `expr` 是**已展开**的最终表达式，便于排障时直接复制到 Prometheus 验证。

**规则 R-09**：表达式中的租户/项目/目标变量由告警引擎在执行前注入，**不**存储在 `expr` 里：

| 变量             | 取值来源                                                |
| ---------------- | ------------------------------------------------------- |
| `$tenant_id`     | `alert_rules.tenant_id`                                 |
| `$project_id`    | `alert_rules.project_id`                                |
| `$agent_id`      | 由 `target_type` 解析出的 agent 集合（正则形式 `a\|b`） |
| `$deployment_id` | `target_type='deployment'` 时的部署 ID                  |

**规则 R-10**：表达式执行前，引擎**强制注入** `tenant_id` 过滤（与对外指标查询同源要求，C-30）。规则不得跨租户聚合。

---

## 4. 平台能力名 → PromQL 语义对照表

平台能力名共 7 个（`error_rate` / `p99_latency_ms` / `qps` / `heartbeat_lost` / `offline_duration_sec` / `inflight` / `task_fail_rate`），每个能力在告警引擎中**只有一套**语义。

| 能力名                 | PromQL（模板，`[WINDOW]` 为占位）                                                                                                                                                                                                                                 | 默认窗口 | 聚合方式                                           | 单位     | 备注                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------- |
| `error_rate`           | `sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW])) / sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW]))` | 300s     | 全局比值（先求和再相除，**不是**各序列比值的平均） | 比例 0~1 | **排除 `call_kind='debug'`**（C-60）；分母为 0 时结果按 0 处理，不触发                      |
| `p99_latency_ms`       | `histogram_quantile(0.99, sum by (le) (rate(agent_call_duration_ms_bucket{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW])))`                                                                                   | 300s     | `histogram_quantile` over `le`                     | 毫秒     | **排除 `debug`**；无样本时返回空，不触发                                                    |
| `qps`                  | `sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW]))`                                                                                                                                   | 300s     | `sum(rate(...))`                                   | 请求/秒  | **排除 `debug`**                                                                            |
| `inflight`             | `max_over_time(agent_inflight{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[WINDOW])`                                                                                                                                                    | 300s     | 窗口内取最大值（gauge 类指标不可用 `rate`）        | 并发数   | 用于饱和度判定                                                                              |
| `heartbeat_lost`       | `sum(changes(agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[WINDOW]))`                                                                                                                                                       | 300s     | `sum(changes(...))`，统计在线标志翻转次数          | 次       | 1 → 0 的翻转记为一次心跳丢失；离线时 `agent_online` 恒为 0，无翻转                          |
| `offline_duration_sec` | `(time() - timestamp(agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"})) unless on(agent_id) (agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"} == 1)`                                        | 300s     | 瞬时值（`unless` 排除在线序列）                    | 秒       | 离线时 = 当前时刻 − 最近一个 `agent_online` 样本时刻；在线时**无结果**（按 0 处理，不触发） |
| `task_fail_rate`       | `sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",status=~"failed\|timeout\|canceled"}[WINDOW])) / sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[WINDOW]))`                 | 600s     | 全局比值                                           | 比例 0~1 | 分母为 0 时按 0 处理                                                                        |

**规则 R-11**：能力名与 `operator` 的组合必须"方向自洽"：比率类（`error_rate` / `task_fail_rate`）的阈值是 0~1 的比例；计数类（`qps` / `inflight` / `heartbeat_lost`）是绝对值；时延类（`p99_latency_ms`）单位毫秒；时长类（`offline_duration_sec`）单位秒。平台在创建规则时校验阈值量纲，量纲不符返回 `10001`。

**规则 R-12**：`metric` 的取值必须来自 §4 的 7 项；`alert_rules.metric` 有 CHECK 约束，非法值在数据库层被拒绝（冒烟测试 T5 覆盖）。

---

## 5. `alerts` 字段规范

| 字段           | 类型        | 约束                                                           | 说明                           |
| -------------- | ----------- | -------------------------------------------------------------- | ------------------------------ |
| `id`           | TEXT        | PK，`^alt_[0-9A-HJKMNP-TV-Z]{26}$`                             | 告警实例 ID                    |
| `tenant_id`    | TEXT        | NOT NULL                                                       | 租户边界                       |
| `project_id`   | TEXT        | NOT NULL，FK → `projects(id)` `ON DELETE CASCADE`              | 归属项目                       |
| `rule_id`      | TEXT        | NOT NULL，FK → `alert_rules(id)` `ON DELETE CASCADE`           | 来源规则                       |
| `target_type`  | TEXT        | NOT NULL，CHECK ∈ `{agent, deployment, project}`               | 快照自规则                     |
| `target_id`    | TEXT        | 可空                                                           | 快照自规则                     |
| `severity`     | TEXT        | NOT NULL，CHECK ∈ `{info, warning, critical}`                  | 快照自规则                     |
| `status`       | TEXT        | NOT NULL DEFAULT `firing`，CHECK ∈ `{firing, resolved, acked}` | 实例状态                       |
| `message`      | TEXT        | NOT NULL                                                       | 人类可读描述（含实际值与阈值） |
| `metric_value` | NUMERIC     | 可空                                                           | 触发时的实际值                 |
| `started_at`   | TIMESTAMPTZ | NOT NULL DEFAULT `now()`                                       | 首次触发时刻                   |
| `resolved_at`  | TIMESTAMPTZ | 可空                                                           | 恢复时刻                       |
| `ack_by`       | TEXT        | 可空                                                           | 确认人（OIDC `sub`）           |
| `ack_at`       | TIMESTAMPTZ | 可空                                                           | 确认时刻                       |
| `notify_state` | JSONB       | NOT NULL DEFAULT `{}`                                          | 各渠道的通知投递状态           |
| `created_at`   | TIMESTAMPTZ | NOT NULL DEFAULT `now()`                                       | 创建时刻                       |

索引：`idx_alerts_project_status`（`tenant_id, project_id, status, started_at DESC`）、`idx_alerts_rule_status`（`tenant_id, rule_id, status`）。

**规则 R-13**：`target_type` / `target_id` / `severity` 是规则值的**快照**，规则后续被修改不影响已产生的实例。

**规则 R-14**：`notify_state` 结构固定为 `{"<channel>": {"state": "sent|pending|failed", "attempts": n, "last_error": "...", "sent_at": "..."}}`，键为 `channels` 中的渠道名。

---

## 6. 去抖与恢复策略

| 参数         | 默认值         | 含义                                             |
| ------------ | -------------- | ------------------------------------------------ |
| 触发去抖 `N` | **2**          | 连续 **N** 个评估周期满足条件才创建告警实例      |
| 恢复去抖 `M` | **3**          | 连续 **M** 个评估周期不满足条件才置为 `resolved` |
| 评估周期     | 60s            | 告警引擎的求值间隔                               |
| 通知重试     | 3 次，指数退避 | 渠道投递失败重试                                 |

**规则 R-15**：条件满足但未达连续 N 次时**不创建实例、不发通知**（静默期），只记录评估计数。

**规则 R-16**：实例处于 `firing` 时，若条件短暂回落但未连续 M 次，实例**保持 `firing`**，不重复通知。

**规则 R-17**：实例处于 `firing` 或 `acked` 时，条件连续 M 次不满足 → 置 `status='resolved'`，写 `resolved_at`，发送 `alert.resolved` 事件。

**规则 R-18**：`acked` 状态下条件再次满足（连续 N 次）→ 回到 `firing`，清空 `ack_by` / `ack_at`，重置 `started_at` 不变（保持首次触发时刻），并**重新通知**。

**规则 R-19**：离线类能力（`heartbeat_lost` / `offline_duration_sec`）的"连续次数"以**评估周期**计。评估周期 60s、`M=3` 时，相当于要求**持续离线 3 分钟**才判定恢复，与默认 `offline_timeout_sec`（≥ 2 倍心跳间隔）相容。

**规则 R-20**：去抖参数为**平台级默认值**，不暴露给租户逐条配置；建议以 `platform_settings` 新增键 `alert_rules.debounce` 承载（该键尚未在 DDL 种子中落地，需随迁移补齐，见 [迁移指南](../data/migration.md)）。

**规则 R-21**：规则被禁用（`enabled=false`）时，不再评估，也不新建实例；**已存在的 `firing` 实例不会被自动置为 `resolved`**，需人工 `ack` 或删除规则（级联删除实例）。

---

## 7. 告警实例生命周期

```mermaid
stateDiagram-v2
  [*] --> firing: 条件连续 N 次满足<br/>创建 alt_ 实例 + 通知
  firing --> acked: 用户 ack（ackAlert 接口）
  firing --> resolved: 条件连续 M 次不满足<br/>写 resolved_at
  acked --> resolved: 条件连续 M 次不满足
  acked --> firing: 条件再次连续 N 次满足<br/>重置 ack，重复通知
  resolved --> [*]: 终结（只追加，不复用实例）
```

**规则 R-22**：`resolved` 是**终态**。条件再次满足时**新建**一条 `alt_` 实例，**不复用**已 resolved 的实例。

**规则 R-23**：`ack` 操作是**幂等**的：对已 `acked` 的实例再次 ack 返回原状态，不报错、不重复通知。

**规则 R-24**：`ack` 不改变 `started_at`；`acked` 与 `firing` 的差别仅在于"已有人接手"。

**规则 R-25**：`ackAlert` 的权限校验从告警实例**反查 `project_id`** 后判定（`/v1/alerts/{alert_id}/ack` 不带 `project_id`）。

**规则 R-41**：ack 的**幂等**语义在两个层面同时成立，且**只写一次审计**：

| 情形                              | HTTP | 库内结果                                 | 审计                |
| --------------------------------- | ---- | ---------------------------------------- | ------------------- |
| `firing` → 首次 ack               | 200  | `status='acked'`，写 `ack_by` / `ack_at` | 写 1 条 `alert.ack` |
| 已 `acked` → 再次 ack（幂等命中） | 200  | **完全不变**（含 `ack_by`）              | **不写**（R-41）    |
| 已被**别人**抢先 ack（并发窗口）  | 200  | 完全不变                                 | **不写**（R-41）    |
| `resolved` → ack（终态，R-22）    | 409  | 完全不变                                 | 不写                |
| 实例在并发窗口里被删了            | 404  | —                                        | 不写                |

三条推论：

1. **重复 ack 不重复写审计**——审计行表达的是"**有人接手了这条告警**"这一事实，
   不是"有人又点了一次确认"。第二次确认没有产生新事实，因此不产生新行。
   副作用是：`ack_by` 保留**第一个**接手的人（数据库层 `COALESCE(ack_by, …)`），
   排障时该找的是**第一个**接手的人，不是最后一个点按钮的人。
2. **终态 ack 是 409 而不是静默成功**（错误码 `10005 CONFLICT`）——静默成功会让
   调用方以为"这条告警已经有人处理了"，而实际上它早已恢复、根本不需要处理。
3. **并发窗口里的状态变化是 409**——写入影响了 0 行且重读到的状态既不是 `acked`
   也不是 `resolved` 时，说明状态被别人改了；此时**不能**报成功。

---

## 8. 平台默认规则

项目创建时，平台按 `platform_settings` 的 `alert_rules.default` 自动创建默认规则（见 `openapi.yaml` `createProject` 描述）。当前种子内容：

| name                    | metric           | operator | threshold | window_sec | severity   |
| ----------------------- | ---------------- | -------- | --------- | ---------- | ---------- |
| `agent_offline`         | `heartbeat_lost` | `gt`     | 0         | 300        | `critical` |
| `high_error_rate`       | `error_rate`     | `gt`     | 0.05      | 300        | `warning`  |
| `p99_latency_high`      | `p99_latency_ms` | `gt`     | 10000     | 300        | `warning`  |
| `concurrency_saturated` | `inflight`       | `gte`    | 1         | 60         | `warning`  |
| `task_failure_rate`     | `task_fail_rate` | `gt`     | 0.10      | 600        | `critical` |

**规则 R-26**：默认规则的 `expr` 同样由平台按 §4 的模板预置，种子数据只存 `metric` / `operator` / `threshold` / `window_sec` / `severity`。

**规则 R-27**：默认规则 `target_type='agent'`、`target_id=NULL`（作用于项目内全部智能体）；具体绑定由用户在控制台调整为具体 `agent_id`。

**规则 R-28**：默认规则可被用户编辑或禁用，但**不可删除后不可恢复**——删除即从 `platform_settings` 之外消失，需重新创建。

---

## 9. API 与权限

| 路径                                                     | operationId       | 说明                                                        |
| -------------------------------------------------------- | ----------------- | ----------------------------------------------------------- |
| `GET /v1/projects/{project_id}/alert-rules`              | `listAlertRules`  | 规则列表                                                    |
| `POST /v1/projects/{project_id}/alert-rules`             | `createAlertRule` | 创建规则（`expr` 平台预置）                                 |
| `PATCH /v1/projects/{project_id}/alert-rules/{rule_id}`  | `updateAlertRule` | 更新规则                                                    |
| `DELETE /v1/projects/{project_id}/alert-rules/{rule_id}` | `deleteAlertRule` | 删除规则（级联删除实例）                                    |
| `GET /v1/projects/{project_id}/alerts`                   | `listAlerts`      | 告警实例列表，可按 `status` / `severity` / `target_id` 过滤 |
| `POST /v1/alerts/{alert_id}/ack`                         | `ackAlert`        | 确认告警                                                    |

**规则 R-29**：路径参数 `rule_id` 的 pattern 为 `^alr_...`，`alert_id` 的 pattern 为 `^alt_...`（`openapi.yaml` 已固化）。

**规则 R-30**：告警相关权限点共 5 个：`alert_rule:read` / `alert_rule:write` / `alert_rule:delete` / `alert:read` / `alert:ack`。`viewer` 只有读权限（`alert_rule:read` + `alert:read`）；`operator` 可读、可写、可 ack，但**没有** `alert_rule:delete`（删除规则会级联删掉告警实例，属破坏性操作）。

**规则 R-31**：分页统一 offset 分页，`page` 从 1 起，`page_size` 默认 20、上限 200（C-17）。

**规则 R-42**：`deleteAlertRule` 的响应 `data` 形如 `{"rule_id": "alr_…", "cascade": 3}`。`cascade` 是**被级联删除的告警实例数**——级联是数据库行为（`ON DELETE CASCADE`），但调用方需要知道"我连带删掉了多少条告警"，所以应用层**先数再删**。

**说明（`expr` 的读写不对称）**：三条规则端点的响应**包含** `expr`（平台预置、窗口已展开），供排障时直接复制到 Prometheus 验证；写入方向**不接受** `expr`（R-07，`AlertRuleUpsert` 的 `additionalProperties: false`）。控制台**界面上**是否显示该字段，由控制台视图契约约束（[console-views §9.2](./console-views.md) 的 CV-24），与 API 的读写不对称是两回事。

---

## 10. 通知与渠道

**规则 R-32**：`alert_rules.channels` 是**渠道标识数组**（JSONB，默认 `[]`）。空数组表示规则可创建与评估，但**不发任何通知**（用于只观测不打扰的场景）。

| 渠道标识  | 说明                                           |
| --------- | ---------------------------------------------- |
| `console` | 平台控制台告警中心（默认必达，不依赖外部配置） |
| `webhook` | 外部 HTTP 回调                                 |
| `email`   | 邮件                                           |
| `im`      | 企业 IM 机器人                                 |

**规则 R-33**：投递状态写入 `alerts.notify_state`，结构固定为：

```json
{
  "<channel>": {
    "state": "sent",
    "attempts": 1,
    "last_error": null,
    "sent_at": "2026-12-12T10:00:00Z"
  }
}
```

| `state`   | 含义                   |
| --------- | ---------------------- |
| `pending` | 已排队未投递           |
| `sent`    | 投递成功               |
| `failed`  | 投递失败且已达重试上限 |

**规则 R-34**：渠道投递失败**不影响**告警实例的状态流转。实例仍按 §6 的去抖规则正常 `firing` / `resolved`；投递失败只体现在 `notify_state` 上。

**规则 R-35**：渠道投递重试 **3 次**，指数退避；仍失败则置 `failed` 并保留 `last_error`。

**规则 R-36（抑制）**：**同一条规则 + 同一个目标**在任一时刻**最多存在一条 `firing` 实例**。条件再次满足时更新既有实例的 `metric_value` 与 `message`，**不新建**实例。

**规则 R-37**：`firing` → `resolved` 与 `firing` → `acked` 两种状态变化都会触发一次通知；`acked` → `firing` 的重新触发**也**会通知（此时被确认人已在处理，通知用于提示情况恶化）。

**规则 R-38**：通知内容必须包含：规则名、目标（类型 + ID）、能力名、实际值、阈值、窗口、严重级别、`trace_id`（若可关联）、实例 ID（`alt_` 前缀）。

---

## 11. 计算示例

以规则 `high_error_rate`（`error_rate` / `gt` / `0.05` / `300s` / `warning`）为例，评估周期 60s：

| 评估点 | 窗口内错误率 | 是否满足 `> 0.05` | 连续满足次数    | 动作                                                           |
| ------ | ------------ | ----------------- | --------------- | -------------------------------------------------------------- |
| T0     | 0.01         | 否                | 0               | 无（不创建实例）                                               |
| T1     | 0.08         | 是                | 1               | 静默（未达 N=2）                                               |
| T2     | 0.09         | 是                | 2               | **创建 `alt_` 实例**，状态 `firing`，`started_at = T2`，发通知 |
| T3     | 0.02         | 否                | 0               | 保持 `firing`（未达 M=3）                                      |
| T4     | 0.01         | 否                | 0               | 保持 `firing`                                                  |
| T5     | 0.00         | 否                | 0               | 保持 `firing`                                                  |
| T6     | 0.01         | 否                | 3（连续不满足） | 置 `resolved`，写 `resolved_at = T6`，发恢复通知               |

**规则 R-39**：`started_at` 取**实例首次创建时刻**（T2），不是条件首次满足的时刻（T1）。T1~T2 之间的静默期不计入 `started_at`。

**规则 R-40**：分母为 0（如窗口内无调用）时，`error_rate` 按 0 处理，**不触发** `gt` 类规则。

---

---

## 12. 引擎的运行形态

> 本节回答"**谁来跑评估循环**、**跑到什么程度算数**"。
> 规则语义在 §1 ~ §7，执行形态由 [ADR-0018](../adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
> 裁决（台账落点 [C-118](../conflict-ledger.md)）。

| 项           | 取值 / 语义                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| 承载进程     | **独立进程 `apps/worker-alert`**——**不是** API 进程内的定时器                                                     |
| 评估周期     | 60 秒（`ALERT_EVALUATION_INTERVAL_SEC`，默认 60）                                                                 |
| 租户枚举     | 跨租户**只读**事务枚举 `tenants`，再**逐租户**开独立事务评估                                                      |
| 单租户失败   | **隔离**——一个租户失败不影响其它租户，该租户本轮整体跳过                                                          |
| 查询数据源   | **平台指标查询路径**（与对外指标查询同一条代码路径），引擎**不持有** Prometheus 地址                              |
| 查询形状     | **瞬时标量**（`queryInstant`）——告警要的是能力级**聚合值**，不是原始序列                                          |
| 变量注入     | 值只来自**平台生成的 ID**；注入前校验前缀与字符集；**禁止**把用户输入拼进 PromQL                                  |
| 去抖计数落点 | `alert_rules.strike_count` / `alert_rules.recovery_count`，与规则**同事务**更新                                   |
| 通知幂等键   | `(alert_id, 状态迁移)`                                                                                            |
| 事件 / 审计  | 状态迁移写 `audit_events`；`alert.triggered` / `alert.resolved` 写 `event_outbox`（引擎**不直发** broker，ES-74） |

**规则 R-43**（独立进程）：评估循环**必须**跑在独立进程 `apps/worker-alert`。
**禁止**放在 API 进程里用定时器驱动——副本数随扩缩容漂移会让**同一条规则被并发评估**，
去抖计数（`strike_count` / `recovery_count`）在并发写下会被写坏，去抖语义随之失效。

**规则 R-44**（跨租户枚举）：`tenants` 表**不在 RLS 覆盖内**，因此跨租户事务**只做只读枚举**；
枚举出租户后，**每个租户**在**独立的带租户上下文事务**中评估。
应用连接角色必须 `NOSUPERUSER` + `NOBYPASSRLS`（ES-63）。

**规则 R-45**（单租户失败隔离）：某个租户的评估**整体失败**时，**不得**影响其它租户；
失败租户本轮**不产生任何状态变更**（不创建、不恢复、不加计数），并在日志中记明租户与原因。

**规则 R-46**（查询失败 ≠ 条件不满足）：指标查询**抛错**（语法错 / 后端不可用）时，
本轮**不创建**告警、**不修改**既有实例、**不加**任何计数。
**绝不可**把"查不到"解释成"条件不满足"——否则 M=3 的恢复判定会把全平台 firing 实例误判为 resolved。
查询**成功但无结果**（`null`，含分母为 0）按 §11 R-40 当 `0` 处理。

**规则 R-47**（变量注入安全）：注入 PromQL 的变量值**只能**来自平台生成的 ID。
`$agent_id` 的取值形如 `agt_a|agt_b` 的**正则 alternation**，注入前必须校验**前缀**与**字符集**，
校验不通过则**本轮评估失败**（按 R-45 隔离）。
alternation 过长时**分批查询**，**不得**截断——截断会让规则少算一部分目标，
在阈值附近产生误判。

**规则 R-48**（ack 归 API）：**引擎绝不 ack**——`ack` 只由 API 侧的 ack 端点产生。
引擎也**不得**清除他人写入的 `ack_by` / `ack_at`（唯一例外是 R-18 的 `acked → firing` 回退）。

---

## 13. 落地检查清单

> 勾选项 = **已实现且有用例兜底**；每条后面标出落点。
> 未勾选的条目是**明确未做**的，不允许含糊过去。

### 13.1 规则与实例（API 侧）

- [x] 规则 ID 用 `alr_`，实例 ID 用 `alt_`，两表两前缀不混用。
      （`apps/api/src/application/alerting/alert-rule.usecase.ts`，R-01 / R-05）
- [x] `expr` 由平台按 `metric` 预置并展开窗口占位；API 不接受用户传入 `expr`。
      （`buildAlertExpr(input.metric, input.window_sec)`，R-07 / R-08）
- [x] `created_by` 非空。（`docs/data/database-ddl.sql` `alert_rules.created_by TEXT NOT NULL`，R-03）

### 13.2 表达式与注入（引擎侧）

- [x] 表达式执行前强制注入 `tenant_id` 过滤。（`packages/alert/src/domain/alert-injection.ts`，R-10）
- [x] `error_rate` / `p99_latency_ms` / `qps` 的聚合排除 `call_kind='debug'`。
      （`ALERT_CAPABILITIES` 模板，`tools/contract-check/check_metric_catalog.py` 校验）
- [x] 注入前校验**前缀**与**字符集**；不通过则**本轮失败**（不是静默跳过）。
      （`TC-ALERT-INJ-2` ~ `TC-ALERT-INJ-7`）
- [x] alternation 超长**分批**，**不截断**——一个 ID 都不丢。
      （`TC-ALERT-INJ-14` / `TC-ALERT-INJ-15`）
- [x] 空目标集合是**"跳过"**，不是"条件不满足"。（`TC-ALERT-INJ-8` / `TC-ALERT-INJ-9`）

### 13.3 状态机（引擎侧）

- [x] 触发需连续 N 次，恢复需连续 M 次；`acked` 后再次满足回到 `firing`。
      （`packages/alert/src/domain/alert-evaluation.ts`，`TC-ALERT-EVAL-*`）
- [x] `resolved` 为终态，再次满足时新建实例。（R-22，`TC-ALERT-EVAL-*` / `TC-ALERT-UC-*`）
- [x] 去抖计数落在 `alert_rules.strike_count` / `alert_rules.recovery_count`，
      与状态迁移**同事务**。（ADR-0018 决策 8）

### 13.4 运行形态（引擎侧）

- [x] 评估循环跑在**独立进程** `apps/worker-alert`，**不是** API 进程内的定时器（R-43）。
- [x] 跨租户**只读**枚举 + **逐租户**独立事务；单租户失败被**隔离**（R-44 / R-45）。
- [x] 查询**失败 ≠ 条件不满足**：抛错时本轮**零副作用**（R-46，`TC-ALERT-UC-4` / `TC-ALERT-UC-5`）。
- [x] 引擎**绝不 ack**（R-48，ack 归 API）。
- [x] 通知**只投递给规则点名的渠道**；投递失败**不**阻塞状态流转（R-32 / R-34）。
- [x] 状态迁移写 `audit_events`；事件**只写** `event_outbox`（**不直发** broker，ES-74 / ADR-0018 决策 13）。

### 13.5 实栈闭环（2026-12-31 实测）

- [x] **实栈闭环**：写入真实指标 → 等待评估周期 → 在 `alerts` 表观察到实例。
      （`apps/worker-alert/test/live/alert-e2e.live-check.ts`，`TC-ALERT-E2E-1` ~ `TC-ALERT-E2E-17`，**17/17 PASS**）
      自起 PostgreSQL 16 + Prometheus（开 remote-write 接收）+ OTel Collector；
      夹具走的是**和真实智能体一样的写入路径**（OTLP → collector → remote write → Prometheus）；
      引擎是**真实的 `apps/worker-alert` 子进程**（源文件直接跑，不是复刻逻辑）；
      通知对端是**真的 HTTP 接收器**——所以"webhook 真的发出去了"是被**对端收到**证明的，
      而不是被引擎自己的日志证明的。
      引擎连的是**应用角色** `visor_app`（`NOSUPERUSER NOBYPASSRLS`），所以 RLS 在这条链路上**真的**在起作用。
- [x] **两段时延**已实测（口径裁决见 [冲突裁决台账](../conflict-ledger.md) C-148）：
      **端到端发现时延**（指标越限 → 实例落库）实测 **122660ms**，判据是 `≤ N × 周期 = 120s`
      （去抖参数 N=2 决定的**结构界**，不是 SLA）；
      **触发后链路时延**（引擎决策 → 实例落库 + 通知发出）实测 **30ms**，判据是 **< 60s**
      （M3-6 的**硬指标判据**——它衡量引擎自身的速度，与轮询周期无关）。
      两段都由 `TC-ALERT-E2E-12` / `TC-ALERT-E2E-13` **实测**得出，不是推算。
      **实测值随运行波动**：本轮共跑了 4 次（独立跑 1 次 + 一键门禁 3 次），
      端到端发现时延落在 **122331ms ~ 122938ms**、触发后链路时延落在 **26ms ~ 55ms**——
      **都是单次样本，不是 p99**（见 [VERIFICATION.md](../../VERIFICATION.md) §19 的 **L-25**）。
- [x] **降级矩阵的实栈侧钉死**：停掉 Prometheus 制造「指标后端不可用」后，
      轮次照跑但**零提交**——`updated_at` 未变、`recovery_count` 仍为 0、
      实例**不**被误判成 `resolved`、**不**产生 `alert.resolve` 审计与 `alert.resolved` 事件（R-46）。
      （`TC-ALERT-E2E-16` / `TC-ALERT-E2E-17`）

### 13.6 尚未落地（明确不做 / 待做）

- [ ] `email` / `im` 渠道：平台**尚未接入**，投递**显式失败**并写明"未接入"
      （`UnconfiguredAlertChannel`），不留"无人接住"的静默失败。
