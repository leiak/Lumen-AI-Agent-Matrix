# 审计事件与事件总线

> 谁在什么时候对什么资源做了什么，全部落库可查；平台内的事件分发走 **outbox 表**，语义为 **at-least-once 投递 + 消费端幂等**。

**真源状态**：本文档是**审计动作枚举表、`audit_events.detail` 规范、事件总线投递语义与重试策略**的唯一真源。表结构以 [数据库 DDL](../data/database-ddl.sql) 为准；错误码以 [error-codes.yaml](../contracts/error-codes.yaml) 为准。

## 相关

- [术语表与命名约定](../glossary.md) —— `aud_` / `evt_` 前缀与状态枚举
- [冲突裁决台账](../conflict-ledger.md) —— C-46（不建 users 表）/ C-58（outbox 重试与去重）/ C-64（RLS 静默过滤）/ C-130（`alert.trigger` 补入审计动作闭集）/ C-131（清理审计的粒度与 `DELETE ... LIMIT` 语法）/ C-146（审计动作闭集与落地对账）
- [数据库 DDL](../data/database-ddl.sql) —— `audit_events` / `event_outbox` 表结构与索引
- [平台 API 契约](../contracts/openapi.yaml) —— `listAuditEvents`、`AuditEvent`、`RealtimeEvent`
- [多租户隔离](../domain/tenancy-isolation.md) —— 跨租户命中必须写审计
- [观测性规范](./observability.md) —— 观测数据与审计数据的边界
- [门禁脚本 `check_audit_coverage.py`](../../tools/contract-check/check_audit_coverage.py) —— AC-1 ~ AC-8：§5 与代码的逐行对账（A-43 的机检口径）

---

## 1. 覆盖原则

**规则 A-01**：所有**写操作**（注册、更新、删除、启停、轮换、调用、取消、授权变更）**100% 写审计事件**。读操作默认不写，除下列例外。

**规则 A-02**：以下读操作**必须**写审计：

| 场景         | 说明                                                |
| ------------ | --------------------------------------------------- |
| 越权访问     | 权限判定失败（`40001` / `40003` / `40004`）         |
| 跨租户命中   | 服务端发现资源归属与 `ctx.tenant_id` 不一致（C-10） |
| 凭证使用     | 出向凭证被用于调用智能体                            |
| 敏感数据读取 | 明文凭证创建 / 轮换响应                             |

**规则 A-03**：审计写入与业务写入**同事务**（`audit_events` 与业务表在同一事务内提交）。审计写失败 → 业务写回滚。

**规则 A-04**：审计表**只追加**，不提供 update / delete 接口（仅保留期到期后的物理清理）。

---

## 2. `audit_events` 表字段

DDL 定义（`docs/data/database-ddl.sql`）：

| 字段            | 类型        | 约束                                      | 说明                           |
| --------------- | ----------- | ----------------------------------------- | ------------------------------ |
| `id`            | TEXT        | PK，`^aud_[0-9A-HJKMNP-TV-Z]{26}$`        | 审计事件 ID，前缀 `aud_`       |
| `tenant_id`     | TEXT        | NOT NULL，FK → `tenants(id)`              | 租户边界；RLS 依据列           |
| `project_id`    | TEXT        | 可空                                      | 平台级动作（租户管理）为空     |
| `actor_id`      | TEXT        | NOT NULL                                  | 执行者标识，见 §3              |
| `actor_type`    | TEXT        | NOT NULL，CHECK ∈ `{user, system, agent}` | 执行者类型                     |
| `action`        | TEXT        | NOT NULL                                  | 动作名，枚举见 §5              |
| `resource_type` | TEXT        | NOT NULL                                  | 资源类型，枚举见 §5            |
| `resource_id`   | TEXT        | 可空                                      | 资源 ID；平台级动作为空        |
| `trace_id`      | TEXT        | 可空                                      | 关联链路，格式 `tr_<26位ULID>` |
| `ip`            | TEXT        | 可空                                      | 来源 IP                        |
| `user_agent`    | TEXT        | 可空                                      | 来源 UA                        |
| `detail`        | JSONB       | NOT NULL DEFAULT `{}`                     | 动作附加信息，见 §6            |
| `created_at`    | TIMESTAMPTZ | NOT NULL DEFAULT `now()`                  | 发生时间（UTC）                |

索引：`idx_audit_tenant_time` / `idx_audit_project_time` / `idx_audit_resource` / `idx_audit_trace`。

**规则 A-05**：`audit_events` 参与 RLS（策略基于 `tenant_id`）。查询必须走带 `tenant_id` 条件的仓储方法。

**规则 A-06**：应用层**不得**依赖"影响行数为 0"来推断越权——RLS 对不可见行是静默过滤而非报错（C-64）。归属校验必须在查询前显式完成。

---

## 3. 执行者（actor）

**规则 A-07（C-46）**：平台**不建 users 表**。用户身份由外部 IdP（OIDC）负责，所有用户相关列一律存 OIDC `sub`。

| `actor_type` | `actor_id` 取值                                                           | 典型场景                       |
| ------------ | ------------------------------------------------------------------------- | ------------------------------ |
| `user`       | OIDC `sub`（如 `0o2abc123`）                                              | 控制台操作、开放 API 调用      |
| `system`     | 平台内部服务标识（如 `scheduler` / `health-evaluator` / `retention-job`） | 定时任务、健康裁决、清理       |
| `agent`      | `agt_` 前缀的智能体 ID                                                    | 智能体自助注册、心跳、状态上报 |

**规则 A-08**：`user` 的 `actor_id` **不透明、不解析**：平台不解析姓名、邮箱、部门，只存 `sub` 原值与 `user_agent` / `ip`。

**规则 A-09**：`agent` 类型的审计事件必须能通过 `resource_id` 或 `detail.agent_id` 关联到智能体，且必须可由 `X-Agent-Key` 反查校验（C-40：以 key 反查出的 `agent_id` 为准）。

**规则 A-10**：平台内部服务之间的调用**不算**智能体（C-59），`actor_type='system'`。

---

## 4. 资源类型（`resource_type`）

| `resource_type`           | 对应表                                                     | ID 前缀 |
| ------------------------- | ---------------------------------------------------------- | ------- |
| `tenant`                  | `tenants`                                                  | `tn_`   |
| `project`                 | `projects`                                                 | `prj_`  |
| `environment`             | `environments`                                             | `env_`  |
| `member`                  | `project_members`                                          | `mb_`   |
| `agent`                   | `agents`                                                   | `agt_`  |
| `agent_version`           | `agent_versions`                                           | `agv_`  |
| `capability`              | `capabilities`                                             | `cap_`  |
| `deployment`              | `agent_deployments`                                        | `dep_`  |
| `instance`                | `agent_instances`                                          | `inst_` |
| `credential`              | `agent_credentials_inbound` / `agent_credentials_outbound` | `cred_` |
| `dependency`              | `agent_dependencies`                                       | `adp_`  |
| `config`                  | `agent_config_items`                                       | `cfg_`  |
| `call`                    | `call_records`                                             | `call_` |
| `task`                    | `tasks`                                                    | `tsk_`  |
| `alert_rule`              | `alert_rules`                                              | `alr_`  |
| `alert`                   | `alerts`                                                   | `alt_`  |
| `orchestration`           | `orchestrations`                                           | `orc_`  |
| `orchestration_execution` | `orchestration_executions`                                 | `exec_` |

**规则 A-11**：`resource_type` 必须是上表中的值或 `system`（平台自身设置，如 `platform_settings`）。

---

## 5. 审计动作枚举表

命名规则：`<resource>.<verb>`，全小写，下划线分词。保留期统一取 `platform_settings.retention.default` 的 `audit_events_days`（默认 **365 天**）。

本表共 **52** 个 action，是**闭集**（A-12 / A-43）。

| 列             | 含义                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| **触发者**     | 谁执行了这件事——`actor_type` 的口径（控制台操作 / 机器主体 / 平台内部服务）。                          |
| **触发端点**   | 这件事发生在**哪个 HTTP 端点 / 哪个后台作业**上。「触发者」答"谁"，「触发端点」答"在哪"。              |
| **是否已落地** | 代码里**真的有人写**这个 action 吗。`否` = 闭集里列着，但目前**没有任何代码路径会写它**（A-43 机检）。 |

| action                      | 是否已落地 | 触发端点                                                                                                                                       | 触发者                | 资源类型      | 记录 detail                     | 保留期 |
| --------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------- | ------------------------------- | ------ |
| `tenant.create`             | 否         | （无对外端点）                                                                                                                                 | user                  | tenant        | 是                              | 365 天 |
| `tenant.update`             | 否         | （无对外端点）                                                                                                                                 | user                  | tenant        | 是                              | 365 天 |
| `tenant.suspend`            | 否         | （无对外端点）                                                                                                                                 | user / system         | tenant        | 是                              | 365 天 |
| `project.create`            | 是         | `POST /v1/projects`                                                                                                                            | user                  | project       | 是                              | 365 天 |
| `project.update`            | 是         | `PATCH /v1/projects/{project_id}`                                                                                                              | user                  | project       | 是                              | 365 天 |
| `project.archive`           | 否         | （无对外端点）                                                                                                                                 | user                  | project       | 是                              | 365 天 |
| `project.delete`            | 是         | `DELETE /v1/projects/{project_id}`                                                                                                             | user                  | project       | 是                              | 365 天 |
| `environment.create`        | 是         | `POST /v1/projects/{project_id}/environments`                                                                                                  | user / system         | environment   | 是                              | 365 天 |
| `environment.update`        | 是         | `PATCH /v1/projects/{project_id}/environments/{env_id}`                                                                                        | user                  | environment   | 是                              | 365 天 |
| `environment.delete`        | 是         | `DELETE /v1/projects/{project_id}/environments/{env_id}`                                                                                       | user                  | environment   | 是                              | 365 天 |
| `member.add`                | 是         | `PUT /v1/projects/{project_id}/members/{user_id}`                                                                                              | user                  | member        | 是                              | 365 天 |
| `member.remove`             | 是         | `DELETE /v1/projects/{project_id}/members/{user_id}`                                                                                           | user                  | member        | 是                              | 365 天 |
| `member.role_change`        | 是         | `PUT /v1/projects/{project_id}/members/{user_id}`                                                                                              | user                  | member        | 是                              | 365 天 |
| `agent.register`            | 是         | `POST /v1/projects/{project_id}/agents/register`                                                                                               | user / agent          | agent         | 是                              | 365 天 |
| `agent.register_failed`     | 是         | `POST /v1/projects/{project_id}/agents/register`                                                                                               | user / agent          | agent         | 是                              | 365 天 |
| `agent.update`              | 是         | `PATCH /v1/projects/{project_id}/agents/{agent_id}`                                                                                            | user                  | agent         | 是                              | 365 天 |
| `agent.archive`             | 否         | （无对外端点）                                                                                                                                 | user                  | agent         | 是                              | 365 天 |
| `agent.delete`              | 是         | `DELETE /v1/projects/{project_id}/agents/{agent_id}`                                                                                           | user                  | agent         | 是                              | 365 天 |
| `agent_version.create`      | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/versions`                                                                                    | user / agent          | agent_version | 是                              | 365 天 |
| `agent_version.deprecate`   | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}/deprecate`                                                             | user                  | agent_version | 是                              | 365 天 |
| `agent_version.retire`      | 是         | 版本生命周期作业（无 HTTP 端点）                                                                                                               | user / system         | agent_version | 是                              | 365 天 |
| `deployment.create`         | 否         | （无对外端点）                                                                                                                                 | user                  | deployment    | 是                              | 365 天 |
| `deployment.update`         | 是         | `PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}`                                                                | user                  | deployment    | 是                              | 365 天 |
| `deployment.enable`         | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/enable`                                                          | user                  | deployment    | 是                              | 365 天 |
| `deployment.disable`        | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/disable`                                                         | user                  | deployment    | 是                              | 365 天 |
| `agent.offline`             | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/offline`                                                                                     | user                  | agent         | 是                              | 365 天 |
| `agent.online`              | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/online`                                                                                      | user                  | agent         | 是                              | 365 天 |
| `agent.event_report`        | 是         | `POST /v1/agents/{agent_id}/events`                                                                                                            | agent                 | agent         | 是（`agent_id` / `event_type`） | 365 天 |
| `deployment.delete`         | 否         | （无对外端点）                                                                                                                                 | user                  | deployment    | 是                              | 365 天 |
| `credential.create`         | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials`；`POST /v1/projects/{project_id}/bootstrap-credentials`                         | user                  | credential    | 是（**不含明文**）              | 365 天 |
| `credential.rotate`         | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}/rotate`                                                                | user                  | credential    | 是（**不含明文**）              | 365 天 |
| `credential.revoke`         | 是         | `DELETE /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}`；`DELETE /v1/projects/{project_id}/bootstrap-credentials/{cred_id}` | user                  | credential    | 是                              | 365 天 |
| `credential.used`           | 是         | 出向凭证解析器（调用链内部，无 HTTP 端点）                                                                                                     | system                | credential    | 是                              | 365 天 |
| `config.update`             | 是         | `PUT /v1/agents/{agent_id}/config`                                                                                                             | user / system         | config        | 是                              | 365 天 |
| `agent.invoke`              | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`；`POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream`                    | user / agent / system | call          | 是                              | 365 天 |
| `agent.debug_invoke`        | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/debug`                                                                                       | user                  | call          | 是                              | 365 天 |
| `task.cancel`               | 是         | `POST /v1/tasks/{task_id}/cancel`                                                                                                              | user                  | task          | 是                              | 365 天 |
| `task.create`               | 是         | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`（异步受理分支）                                                                      | user / agent          | task          | 是                              | 365 天 |
| `task.finish`               | 是         | 任务执行器（`packages/task-runtime` 执行侧：`apps/worker-task` 与 `apps/api` 内置轮询器，无 HTTP 端点）                                        | system                | task          | 是                              | 365 天 |
| `alert_rule.create`         | 是         | `POST /v1/projects/{project_id}/alert-rules`                                                                                                   | user                  | alert_rule    | 是                              | 365 天 |
| `alert_rule.update`         | 是         | `PATCH /v1/projects/{project_id}/alert-rules/{rule_id}`                                                                                        | user                  | alert_rule    | 是                              | 365 天 |
| `alert_rule.delete`         | 是         | `DELETE /v1/projects/{project_id}/alert-rules/{rule_id}`                                                                                       | user                  | alert_rule    | 是                              | 365 天 |
| `alert.trigger`             | 是         | 告警引擎（`apps/worker-alert`，无 HTTP 端点）                                                                                                  | system                | alert         | 是                              | 365 天 |
| `alert.ack`                 | 是         | `POST /v1/alerts/{alert_id}/ack`                                                                                                               | user                  | alert         | 是                              | 365 天 |
| `alert.resolve`             | 是         | 告警引擎（`apps/worker-alert`，无 HTTP 端点）                                                                                                  | system                | alert         | 是                              | 365 天 |
| `orchestration.create`      | 是         | `POST /v1/projects/{project_id}/orchestrations`                                                                                                | user                  | orchestration | 是                              | 365 天 |
| `orchestration.update`      | 是         | `PATCH /v1/projects/{project_id}/orchestrations/{orc_id}`                                                                                      | user                  | orchestration | 是                              | 365 天 |
| `orchestration.run`         | 是         | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/run`                                                                                   | user / system         | orchestration | 是                              | 365 天 |
| `orchestration.validate`    | 是         | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/validate`                                                                              | user                  | orchestration | 否                              | 365 天 |
| `authorization.denied`      | 是         | 认证 / 权限 / 租户作用域 Guard（无 HTTP 端点）                                                                                                 | user / agent          | system        | 是                              | 365 天 |
| `tenant_boundary.violation` | 是         | 认证 Guard 的跨租户判定（无 HTTP 端点）                                                                                                        | system                | system        | 是                              | 365 天 |
| `system.retention.cleanup`  | 是         | 保留期清理作业（`apps/worker-cleanup`，无 HTTP 端点）                                                                                          | system                | system        | 是（`table` / `deleted`）       | 365 天 |

**规则 A-12**：新增 action 必须在本表新增一行，**不得**在代码中临时拼接新动作名。

**`agent.event_report` 的语义**（C-145 裁决 ④）：由 `POST /v1/agents/{agent_id}/events`
（`reportAgentEvent`）落地——**智能体自报**一条实时事件时留痕。
`resource_type = agent`、`resource_id = agent_id`，`detail` **只有** `agent_id` 与
`event_type` 两个键，**不写上报载荷**（A-16：载荷是业务数据，不是审计元信息）。
触发者是 `agent`（B 类路径，机器主体），与 `agent.register` 的 `user / agent` 不同——
上报是**智能体自己**发起的，不需要人工参与。

**实现状态**：本表的「是否已落地」列**就是**落地状态的答案（C-146 裁决后不再依赖
人工台账）：`是` = 代码里有人写，`否` = 闭集里列着但**没有代码路径会写它**。
调用族（`agent.invoke` / `agent.debug_invoke`）由调用链落地（见 [A-41](#规则-a-41)）；
`task.create` / `task.cancel` / `credential.used` / `orchestration.validate` /
`authorization.denied` / `tenant_boundary.violation` 在 M4-5 这一轮补齐；
`task.finish` 由 C-151（OI-09）补齐——任务执行的**终态迁移**此前是**闭集缺项**
（§5 里**根本没有**对应动作名，机检的逆向检查照不到）。

截至当前，52 个 action 里 **45 个已落地**、**7 个未落地**
（`tenant.create` / `tenant.update` / `tenant.suspend` / `project.archive` /
`agent.archive` / `deployment.create` / `deployment.delete`）——这 7 个在 65 个操作的
对外契约里**没有对应端点**，因此它们既不会被触发，也**不应该**被实现：没有端点的
动作写出来只可能是死代码。**闭集里列着 ≠ 已经有人写**——查"某个动作有没有被写过"
要看**这一列**（或让门禁替你查），**不要**只看这张表里有没有它。

**规则 A-13**：编排校验（`orchestrations/{orc_id}/validate`）记为 `orchestration.validate`，且 `detail` 不记录输入内容。智能体清单校验（`agents/validate`）是**纯只读**操作，不产生业务副作用，**不写审计表**。

**规则 A-14**：`credential.*` 动作的 `detail` **禁止**写入明文密钥、`secret_ref` 全量路径中的密钥名或 `ciphertext`；只允许写 `key_prefix`、凭证类型、方向（inbound/outbound）、轮换来源 ID。

**入向与出向共用同一组动作**：`credential.create` / `credential.rotate` / `credential.revoke`
对两个方向都写，靠 `detail.direction` 区分（`inbound` / `outbound`）。
`credential.rotate` 的 `detail.rotated_from` 是**被轮换掉的上一把凭证的 ID**——
入向轮换它一定**有值**（新旧之间是链），出向轮换同样有值；血缘靠它追溯。
两个方向的 `detail` 键集合**完全一致**（§6 的 `credential.*` 行），不因方向分叉。

**告警类动作的分工**（C-130）：

| action          | 触发者 | 谁写的            | 语义                                                                                        |
| --------------- | ------ | ----------------- | ------------------------------------------------------------------------------------------- |
| `alert.trigger` | system | 告警引擎          | 实例进入 `firing`——**首次触发**与**从 `acked` 回落到 `firing` 的重新触发**都记这一个 action |
| `alert.ack`     | user   | API（`apps/api`） | 用户确认告警（**引擎绝不 ack**，ADR-0018 决策 10）                                          |
| `alert.resolve` | system | 告警引擎          | 实例恢复为 `resolved`（条件连续 M 次不满足）                                                |

`alert.trigger` 的 `detail` 键集合与 §6 的 `alert.*` 组**完全一致**
（`rule_id` / `severity` / `metric` / `metric_value` / `threshold`）——**不新增**任何键。

**为什么"重新触发"不再单开一个 action**：从 `acked` 回落成 `firing` 与首次触发在语义上
都是"这个目标又越界了"。拆成两个动作只会让审计检索需要查两个名字；
而"它之前被 ack 过没有"这件事，`alerts.ack_by` / `ack_at` 与实例的 `started_at`
（保留首次触发时刻）已经答得出来。**规则 A-12** 要求新增 action 必须在本表新增一行——
`alert.trigger` 就是这一行。

**规则 A-15**：`agent.invoke` 与 `agent.debug_invoke` 的 `detail` 只写**元信息**（`call_kind` / `result` / `duration_ms` / `biz_code`），**不写**输入输出正文。

**规则 A-41**（C-141）：**调用族的审计由持有事务的那一层写，且与业务写在同一个事务里**。

① **谁写**：调用记录与它的审计**都由存储层写**——
`packages/agent-runtime/src/infrastructure/postgres-call-record.repository.ts` 在写
`call_records` 的**同一个** `tenantQuery` 事务里追加 `INSERT INTO audit_events`。
**不是**应用层先写业务、再调一个 `AuditSink` 补审计——那种写法无法保证
「审计写失败 → 业务回滚」（A-03），因为写审计的人**不持有**那个事务。
`apps/api/src/application/catalog/agent-catalog.repository.ts` 是同一个道理的先例。
② **动作名怎么来**：由 `call_kind` **映射**得到，映射只有一处
（`callAuditAction()`）：`call_kind === "debug"` → `agent.debug_invoke`，
其余（`invoke` / `stream` / `async` / `orchestration`）→ `agent.invoke`。
动作名**不得**在调用点拼字符串（A-12）。
③ **详情怎么裁**：写入前按 **A-15 的四个键**做**白名单**裁剪
（`call_kind` / `result` / `duration_ms` / `biz_code`），
白名单外的键**进不去** `detail`——这是**结构性**保障，不依赖调用方自觉。
`detail` 的键集合**随 action 变化**：`agent.debug_invoke` 只写调试的元信息，
`agent.invoke` 写业务调用的元信息，二者**共用**同一条写入口。
④ **`actor_type` 的取值**：审计表的 `actor_type` 只有 `user` / `system` / `agent`
三个值，而平台内部的主体类型更多；映射由 `packages/tenancy` 的
`toAuditActorType()` **一处**完成（`agent` / `agent_bootstrap` → `agent`，
`internal` / `platform` → `system`，`user` → `user`）。
**理由**：审计表开了 `FORCE ROW LEVEL SECURITY`，值不合规时写入会**静默失败**——
不报错、不落行，于是「审计写了没有」这件事看起来永远是成功的。

**规则 A-43**（C-146 裁决 ①）：审计动作名**只能**来自本表的闭集，并且**必须**能回答
"它在哪儿发生"。三条子要求：

① **闭集**：新增动作必须在本表新增一行（A-12），**不得**在代码里临时拼接。
② **端点 ↔ 动作映射**：每一行都必须填「触发端点」——要么是一个**在 OpenAPI 契约里
真实存在**的 HTTP 端点，要么明确写"无 HTTP 端点"并说明由**哪个后台作业**触发。
空着不填 = 这一行答不出"它什么时候会发生"，审计检索就少了最后一环。
③ **机检**：`tools/contract-check/check_audit_coverage.py`（AC-1 ~ AC-8）逐行对账：

- 文档写「已落地」而**代码里找不到**这个动作 → 门禁红（文档比代码乐观）；
- 文档写「未落地」而**代码里写了** → 门禁红（文档比代码悲观）；
- 代码在**审计写入位**用了一个**不在闭集里**的动作名 → 门禁红（A-12 逆向）；
- 「触发端点」里写的 HTTP 端点在 `openapi.yaml` 里**不存在** → 门禁红；
- §4 的「资源类型」列写了闭集之外的值 → 门禁红（A-11）。

机检的口径是"**代码里有没有这个动作名出现在审计写入位**"，不是"有没有人调用了它"——
审计路径可能永远走不到（常态如此），但**写了**就说明它被设计过。

---

## 6. `detail` 字段规范

`detail` 为 JSONB，默认 `{}`。按 action 分组，键集合固定：

| action 组                                          | 允许的键                                                                                                                                                              |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `*.create` / `*.update`                            | `changed_fields`（数组：字段名列表）、`before` / `after`（**脱敏后**的快照，仅 `project` / `agent` / `config` / `alert_rule`）                                        |
| `agent.register` / `agent.register_failed`         | `version`、`version_id`、`deployment_id`、`environment_id`、`manifest_hash`、`outcome`（`applied` / `failed`）、`reason`（失败原因）                                  |
| `agent_version.create`                             | `agent_id`、`version`、`version_id`、`old_manifest_hash`、`new_manifest_hash`、`breaking`、`allow_breaking`、`breaking_reasons`（破坏性差异清单）                     |
| `agent_version.deprecate` / `agent_version.retire` | `agent_id`、`version`、`from_status`、`to_status`、`trigger`（`manual` / `lifecycle_date` / `new_version`）、`outcome`（`applied` / `blocked`）、`reason`（阻塞原因） |
| `*.delete` / `*.archive` / `*.disable`             | `reason`（可选）、`cascade`（被级联影响的对象计数）                                                                                                                   |
| `member.add` / `member.remove`                     | `user_id`、`role`                                                                                                                                                     |
| `member.role_change`                               | `user_id`、`from_role`、`to_role`                                                                                                                                     |
| `deployment.enable` / `deployment.disable`         | `from_status`、`to_status`、`reason`（可选）                                                                                                                          |
| `config.update`                                    | `agent_id`、`deployment_id`、`scope`、`scope_id`、`changed_fields`（**只有键名**——`before` / `after` 快照**不写**，值里可能有 `secret://` 引用）                      |
| `agent.offline` / `agent.online`                   | `reason`（可选）                                                                                                                                                      |
| `agent.event_report`                               | `agent_id`、`event_type`（**不含**上报载荷——A-16）                                                                                                                    |
| `credential.*`                                     | `credential_type`、`direction`、`key_prefix`、`rotated_from`                                                                                                          |
| `agent.invoke` / `agent.debug_invoke`              | `call_kind`、`result`、`duration_ms`、`biz_code`（**当前实现只写这四个**——A-15 白名单；`http_status` / `capability` / `version_id` 为**预留**，尚未写入）             |
| `task.*`                                           | `task_status`、`error_code`                                                                                                                                           |
| `alert.*`                                          | `rule_id`、`severity`、`metric`、`metric_value`、`threshold`                                                                                                          |
| `orchestration.*`                                  | `orchestration_name`、`version`、`execution_id`、`temporal_run_id`                                                                                                    |
| `authorization.denied`                             | `required_permission`、`role`、`target_resource_type`、`target_resource_id`、`error_code`                                                                             |
| `tenant_boundary.violation`                        | `expected_tenant_id`、`actual_tenant_id`、`resource_type`、`resource_id`                                                                                              |
| `system.retention.cleanup`                         | `table`、`deleted`                                                                                                                                                    |

> `task.*` 这一组目前覆盖**三个**动作：`task.create` / `task.cancel` / `task.finish`（C-151 新增）。
> 三个动作的 `detail` **键集合完全一样**——这是 A-42 的闭集要求，所以 `task.finish`
> **没有引入任何新键**：状态沿用 `task_status`，错误码沿用 `error_code`。

**规则 A-16**：`detail` 中**禁止**出现：明文密钥、Token、请求体 / 响应体原文、用户 PII（姓名 / 邮箱 / 手机号）、密钥服务返回的密钥名。

**规则 A-39**（C-81）：写入前的**脱敏管线**按**精确键名**放行 `key_prefix`——白名单只有这一个键。
其余任何键名里含 `key` / `secret` / `ciphertext` / `token` / `password` / `plaintext` 的，
连同其**嵌套位置**的值一律**整体删除**（不保留原键）。
放行必须用**精确相等**而不是"键名包含 `key_prefix`"——否则 `my_key_prefix` 这类键会被误放行。
`key_prefix` 是允许的（§6 的 `credential.*` 行、A-14），不是敏感信息：它是给人看的展示前缀，不含密钥材料。

**规则 A-40**（自举凭证）：签发 / 吊销**自举凭证**（`type='bootstrap'`、`scope='tenant'`）
写的仍是 `credential.create` / `credential.revoke` 两个 action，
`resource_type = credential`，靠 `detail.credential_type = "bootstrap"` 区分。

不新增 action 的理由：审计动作表是**闭集**（A-12），每加一个 action 都要同步
OpenAPI 描述、审计动作枚举与检索口径；而 bootstrap 凭证在**语义上就是一把凭证**，
它的 `detail` 键集合与 `credential.*` **完全一致**（`credential_type` /
`direction` / `key_prefix` / `rotated_from`），因此复用现成的 action 最省事，
也最不容易出现"两套几乎一样的动作名"。

其中 `detail.direction` 恒为 `inbound`——bootstrap key 是**智能体 → 平台**方向的凭证
（智能体出示给平台），只是它**不绑定**任何智能体。

**规则 A-42**（C-146 裁决 ②）：`detail` 里**取不到的值一律写 `null`，不省略键**。
键集合是**闭的**——同一个 action 的两条审计，`detail` 的键集合必须**一模一样**。
省略键会让"这个字段当时取不到"与"这个字段根本不存在"从审计流水里**分不出来**，
检索时只能靠猜。三处典型：

- `task.create` / `task.cancel` / `task.finish` 的 `error_code`：任务没有错误码时写 `null`——成功终态（`succeeded`）恒为 `null`；
- `authorization.denied` 的 `target_resource_id`：端点不指向具体实例时写 `null`；
- `tenant_boundary.violation` 的 `actual_tenant_id`：跨租户命中时写 `null`——
  RLS 下**看不见**别的租户的行，所以"实际租户"**查不到**（C-64）。这不是实现偷懒，
  是行级安全的直接后果；写 `null` 才是诚实的答案，写一个猜出来的租户 id 才是撒谎。

同一口径也适用于 `credential.used` 的 `rotated_from`（没轮换过就是 `null`）。
**白名单裁剪**（A-39 / A-41 的 `pick*AuditDetail`）只负责**挡住不该有的键**，
**不负责**补齐缺失的键——补齐是调用方的责任，且缺一个键就是一条**不合规**的审计。

**版本生命周期动作的语义补充**：

- `agent_version.deprecate` / `agent_version.retire` 的 `trigger` 区分**人工调用废弃端点**（`manual`）、**生命周期日期到期自动迁移**（`lifecycle_date`）与**新版本发布连带废弃旧版本**（`new_version`）；`outcome` 区分迁移**已生效**（`applied`）与**被阻塞**（`blocked`）。
- `agent_version.create` 的 `detail` 是 §8.4（version-compat）要求的**同事务审计**：`old_manifest_hash` / `new_manifest_hash` 用于回答"这次到底改了什么"，`breaking` / `allow_breaking` 用于回答"破坏性这件事是谁确认的"，`breaking_reasons` 是差异清单（路径 + 差异类型 + 说明）。
- `outcome = "blocked"` 只出现在 LF-09 场景（版本仍被 `enabled` 部署引用，平台不自动退役），且**同一版本只记一次**——自动迁移每次读取都会重新判定，不去重会在审计表里刷屏。
- `agent.register` 记录**注册成功**（含一次性 Agent Key 的签发事实，但 `detail` **不含**明文，`key_prefix` 也不写入此处）；`agent.register_failed` 记录**注册流程走到健康检查失败**这一步——版本与部署已落库，但部署期望态被退回 `draft`。失败响应**不含凭证明文**（C-69）。
- `deployment.update` 的 `detail.changed_fields` 只列**本次实际改动**的字段名（`weight` / `display_name_override` / `config`）；什么都没改时不写审计。
- `deployment.enable` / `deployment.disable` 记录**部署期望态**迁移：`from_status` 是迁移前的期望态，`to_status` 是迁移后的期望态（`enabled` / `disabled`）。这一组键**优先于** `*.disable` 通配组（`reason` 仍是可选键），因为迁移类动作必须能回答"从什么态迁到了什么态"。**目标态幂等命中时不写审计**（状态没变就没有状态变更事件）。
- 部署期望态迁移的审计 `resource_type = deployment`、`resource_id = deployment_id`（**不是** `agent_id`）——灰度期一个智能体有多条部署，按智能体聚合会丢失粒度。
- `agent.offline` / `agent.online` 是**观测侧**的人工覆盖动作（对应 `offlineAgent` / `onlineAgent`），**不改期望态**。它们与 `deployment.enable` / `deployment.disable` 是两回事：`deployment.*` 记录期望态迁移，`agent.offline` / `agent.online` 记录人工干预的观测证据。

**配置写入的语义**（C-144）：

- `config.update` 由 `PUT /v1/agents/{agent_id}/config` 写入，`resource_type = config`、
  `resource_id = deployment_id`（**不是** `agent_id`——部署层配置是**逐部署**的，
  按智能体聚合会丢粒度）。
- `detail.changed_fields` 只列**本次实际提交**的键名（**不含值**）。值里可能有
  `secret://` 引用，把值写进审计详情等于把密钥名泄进审计流水（SC-11 / A-16）。
- 键名**不得**叫 `keys`：脱敏管线按"键名含 `key`"**整体删除**该键（A-39），
  叫 `keys` 会被自己的脱敏规则删掉——审计里就什么都不剩了。因此用
  `changed_fields`（与 `deployment.update` 同一口径）。
- 审计、配置写入与发件箱事件（`config.updated`）在**同一个事务**里落库
  （ADR-0010 决策 1 / SC-37）；事务回滚时三者**都不落**。
- `If-Match` 不匹配 → **409**，**不写审计**——配置没动过，就没有"配置动过"这回事。

**成员动作的语义**：

- `member.add` / `member.role_change` / `member.remove` 三个动作对应 `project_members` 一行的**新增 / 改角色 / 移除**。三者的 `resource_type` 恒为 `member`，`resource_id` 是**成员行的 id**（不是 `user_id`——同一个人在不同项目有不同的成员行）。
- `detail.user_id` 是被改动那个用户的 OIDC `sub`；`detail.role` 是该用户**此刻**的角色——`member.add` 是新角色，`member.remove` 是**被移除前**的角色（移除后这行就没了，角色得留在审计里）。
- `member.role_change` 的 `from_role` 与 `to_role` **成对出现**——只写新角色就答不出"从什么变成什么"，审计检索会退化成按当前角色猜。
- 角色**没变**时**不写审计**（`member.role_change` 都不写），与 `deployment.update` 同一口径：没有变更就没有变更事件。

**环境删除的语义**：

- `environment.delete` 是**物理删除**——`environments` 表没有 `deleted_at`，删了就是删了。
- `detail.cascade` 恒为 `0`：三处外键（`agent_deployments` / `call_records` / `orchestrations`）都**没有** `ON DELETE CASCADE`，删环境**不会**连带删掉任何东西。正是因为如此，**有**引用的环境根本删不掉——会被 `20012 DEPLOYMENT_STATE_INVALID` 先拦下，`details.current_state` 说明被什么挡住。所以"能删成功"本身就等价于"没有任何引用"。

**保留期清理动作的语义**（C-131）：

`system.retention.cleanup` 由保留期清理作业（`apps/worker-cleanup`）写入，
**逐（租户, 表）**一条——`audit_events.tenant_id` 是 `NOT NULL REFERENCES tenants(id)`，
一条审计只能属于一个租户，承载不了跨租户的全局计数。
因此 `detail.deleted` 的口径是**该租户该表**删掉的行数；
"某表全平台共删多少行"由作业的运行汇总给出，不落在审计表里。
`detail` **只有** `table` 与 `deleted` 两个键——清理 0 行也写（区分"作业没跑"与"确实没数据"）。

**任务动作的语义**（C-146 落地；`task.finish` 由 C-151 落地）：

- `task.create` 与 `task.cancel` 由 `packages/task-runtime/src/infrastructure/postgres-task.repository.ts`
  写入，**与 `tasks` 行同事务**（A-03）——审计写失败 → 任务行一起回滚。
  放在**持有事务的那一层**写，理由与 A-41 相同：应用层补审计保证不了同事务。
- `detail` **恰好**两个键：`task_status`（任务状态）与 `error_code`（错误码，
  没有就是 `null`——A-42）。`task.cancel` 的 `task_status` 恒为 `canceled`。
- `resource_type = task`、`resource_id = task_id`。
- **没有状态变更就没有事件**：乐观锁未命中（`UPDATE` 影响行数为 0）时**不写**审计——
  与 `deployment.enable` 的"目标态幂等命中时不写审计"同一口径。
  迁到 `running` 之类的非取消态也**不写** `task.cancel`——动作名与实际发生的事对不上，
  比不写更糟。

**`task.finish` 的语义**（C-151 裁决 · OI-09）：

- **覆盖执行侧达成的三种终态**：`succeeded` / `failed` / `timeout`。
  它们都由执行器把任务从 `pending` / `running` 推进到终态时达成，
  因此 `task_status` 取**终态本身**（`succeeded` / `failed` / `timeout`）。
- **与 `task.cancel` 不重叠**：`canceled` 是**人**取消的，走 `task.cancel`——
  同一个终态只写一个动作。写两个就是同一件事被记了两遍，其中一个必然在说谎。
  把执行失败记成 `task.cancel` 尤其危险：那会让"人取消了任务"这句话变成假的。
- **写入点与 `task.create` / `task.cancel` 同一处**（任务仓储的 `transition()`），
  **同一个事务**（A-03）——审计写失败 → 状态迁移一起回滚。
  放在仓储而不是执行器（应用层）的原因与 A-41 相同：**只有持有事务的那一层**
  能保证「审计写失败 → 业务写回滚」。
- **执行者是系统**（`actor_type = system`）：终态由后台执行器 / 轮询器达成，
  走的是平台内部上下文（`principal_type = internal`），不是某个用户的请求。
- `error_code` 取迁移补丁里的错误码：`failed` 是平台错误码、`timeout` 是 `30009`、
  `succeeded` 恒为 `null`（A-42：取不到写 `null`，**不省略键**）。
- **没有状态变更就没有事件**：乐观锁未命中（取消与自然完成抢写时只有一方成功）
  时**不写** `task.finish`——**没有迁移成的那一方没有发生任何事**。
- **代价（明写出来，不藏）**：审计写入量随任务量**线性增长**——每个任务多一条
  （`succeeded` 一条）。这是 A-01「所有写操作 100% 留痕」的应有之义，
  与 `task.create` 同口径（一个任务本来就是**两条**：受理一条、终结一条）。
  保留期同为 365 天。

**凭证使用动作的语义**（C-146 落地）：

- `credential.used` 由出向凭证解析器
  （`packages/agent-runtime/src/infrastructure/postgres-outbound-credential.resolver.ts`）
  在**解封成功之后**写入，**没有 HTTP 端点**——它在**调用链内部**发生。
- 「用过」的口径是**解封成功**：解封失败说明这把凭证**没被用成**，
  记一条 `credential.used` 会把"取过"说成"用过"。因此托管形态（明文在密钥服务里，
  平台解不开）与"根本没有可用凭证"两种情况**都不写**这条审计。
- 刷新 `last_used_at` 与写审计在**同一个事务**里（A-03）——「最后使用时刻」与
  「使用留痕」不允许只落一半。
- `detail` **恰好**四个键，与 §6 的 `credential.*` 组**完全一致**：
  `credential_type` / `direction`（恒为 `outbound`）/ `key_prefix` / `rotated_from`。
  **不含**明文密钥、`secret_ref`、`ciphertext`（A-14 / A-16 / A-39）——
  `key_prefix` 是唯一被放行的准敏感键。

**编排校验动作的语义**（A-13）：

- `orchestration.validate` 的 `detail` 是**空对象 `{}`**——它是 §5 里唯一
  「记录 detail = 否」的动作：校验的**输入内容**（草稿 DSL）**不得**进审计
  （A-16：那是业务数据，不是审计元信息）。"校验发生过"这件事本身由
  `action` + `resource_id`（`orchestration_id`）承担。
- 校验**通过与否都记**——两种结果都是"校验发生过"。
- 编排**不存在**（`10004`）时**不写**审计：没校验过，就没痕迹。
- 审计写失败 → 校验请求失败（A-03 的同构要求）：留痕失败就不能算校验通过。

**越权与跨租户判定的语义**（RP-12 / AS-06，C-146 落地）：

- `authorization.denied` 与 `tenant_boundary.violation` 由**拒绝路径**写：
  权限判定失败（`40004`）写前者，服务端发现资源归属与 `ctx.tenant_id` 不一致写后者。
- 两条的 `resource_type` **恒为 `system`**——被拒资源的类型写在 `detail` 里
  （`target_resource_type` / `resource_type`），事件本身挂在平台自身这个维度上。
- `authorization.denied` 的 `detail` **恰好**五个键：`required_permission` /
  `role` / `target_resource_type` / `target_resource_id` / `error_code`。
  端点没声明权限点时 `required_permission` 为 `null`（A-42）。
- `tenant_boundary.violation` 的 `detail` **恰好**四个键：`expected_tenant_id` /
  `actual_tenant_id` / `resource_type` / `resource_id`。
- **审计写在抛错之前**：先留痕，再拒绝。顺序反了的话，审计写失败会**掩盖**
  真正的拒绝原因——调用方拿到的是"审计服务不可用"而不是"你没有权限"。
- 审计写失败**不回吞**：异常继续往外抛。吞掉它等于"审计服务挂了 → 拒绝就不留痕了"，
  而 RP-12 要求的恰恰是"拒绝**一定**留痕"。

**规则 A-17**：`detail` 单条大小上限 **8 KB**；超限截断并置 `detail.truncated = true`。

**规则 A-18**：`before` / `after` 快照必须经过与日志查询相同的脱敏管线；无对应脱敏规则的新增字段一律不写入快照。

---

## 7. 查询与权限

`GET /v1/projects/{project_id}/audit-events`（`listAuditEvents`）：

| 规则 | 内容                                                                                            |
| ---- | ----------------------------------------------------------------------------------------------- |
| A-19 | 可见角色：`project_owner` / `project_admin` / `operator`。其他角色返回 `40004`                  |
| A-20 | 过滤参数：`action` / `actor_id` / `resource_type` / `resource_id` / `range_start` / `range_end` |
| A-21 | 分页统一为 offset 分页：`page` 从 1 起，`page_size` 默认 20、上限 200（C-17）                   |
| A-22 | `invoker` 角色**不可见**审计事件（无 `audit:read` 权限点）                                      |
| A-23 | 查询行为本身也写审计（`system` 类型，资源 `system`），避免"审计查询无痕"                        |

---

## 8. 事件总线（outbox）

### 8.1 `event_outbox` 表字段

| 字段               | 类型        | 约束                                                                              | 说明                                           |
| ------------------ | ----------- | --------------------------------------------------------------------------------- | ---------------------------------------------- |
| `id`               | TEXT        | PK，`^evt_[0-9A-HJKMNP-TV-Z]{26}$`                                                | 事件 ID，前缀 `evt_`                           |
| `tenant_id`        | TEXT        | NOT NULL，FK → `tenants(id)`                                                      | 租户边界                                       |
| `project_id`       | TEXT        | 可空                                                                              | 平台级事件为空                                 |
| `event_type`       | TEXT        | NOT NULL                                                                          | 事件类型，取值见 §8.3                          |
| `aggregate_type`   | TEXT        | NOT NULL                                                                          | 聚合根类型（如 `agent`）                       |
| `aggregate_id`     | TEXT        | NOT NULL                                                                          | 聚合根 ID                                      |
| `payload`          | JSONB       | NOT NULL                                                                          | 事件正文                                       |
| `dedupe_key`       | TEXT        | NOT NULL，**UNIQUE**                                                              | 去重键                                         |
| `status`           | TEXT        | NOT NULL DEFAULT `pending`，CHECK ∈ `{pending, published, failed, dead_lettered}` | 投递状态                                       |
| `attempts`         | INT         | NOT NULL DEFAULT 0                                                                | 已尝试次数                                     |
| `next_retry_at`    | TIMESTAMPTZ | NOT NULL DEFAULT `now()`                                                          | 下次重试时间                                   |
| `last_error`       | TEXT        | 可空                                                                              | 最近一次失败原因                               |
| `created_at`       | TIMESTAMPTZ | NOT NULL DEFAULT `now()`                                                          | 创建时间                                       |
| `published_at`     | TIMESTAMPTZ | 可空                                                                              | 成功投递时间                                   |
| `dead_lettered_at` | TIMESTAMPTZ | 可空                                                                              | 投递彻底失败（`status='dead_lettered'`）的时刻 |

索引：`uq_event_outbox_dedupe`（UNIQUE）、`idx_event_outbox_pending`（`status IN ('pending','failed')` 部分索引）、`idx_event_outbox_project_stream`（`(tenant_id, project_id, created_at, id)`，项目事件流的翻页索引）。

### 8.2 投递语义（C-58）

**规则 A-24**：语义是 **at-least-once 投递 + 消费端幂等**。平台**不承诺** exactly-once。

**规则 A-25**：业务写与 outbox 写**同一事务**提交（Transactional Outbox），杜绝"业务成功但事件丢失"。

**规则 A-26**：消费者**必须**按 `event_id`（即 `evt_` 前缀 ID）做幂等处理：重复投递视为同一次事件，不得重复产生副作用。

**规则 A-27**：`dedupe_key` **全局唯一**（跨租户）。生成规则：

```
dedupe_key = "<event_type>:<aggregate_type>:<aggregate_id>:<discriminator>"
```

- `discriminator` 为业务判别串，有**三种**形态：
  - `to:<new_state>` —— 状态变更；
  - `cmd:<command_id>` —— 命令类；
  - `rep:<指纹>` —— **智能体自报**的事件（`reportAgentEvent`）：上报本身既没有外部命令 id，
    也没有状态迁移，判别串取**上报内容的指纹**。
- 例：`agent.registered:agent:agt_1K2P91GHFKZVE0G9F31RQ3HABX:to:active`
- 例：`task.created:agent:agt_1K2P91GHFKZVE0G9F31RQ3HABX:rep:9f2c1ab34d5e6f708192a3b4c5d6e7f8`

**`rep:` 指纹的两条硬要求**（C-145 裁决 ⑤）：

1. **只覆盖客户端提交的字段**（`event_type` / 客户端给的 `occurred_at` / `payload`），
   **不覆盖**服务端补的时间戳——否则每次重试都算出不同的指纹，幂等直接失效。
2. **先按键序规范化再哈希**：等价载荷若键序不同（`{"a":1,"b":2}` vs `{"b":2,"a":1}`），
   必须算出**同一个**指纹；否则一次「重试」会被当成「上报了两次」。

指纹取 `sha256` 的**前 32 位十六进制**（128 位）：完整 64 位塞进 `dedupe_key` 太长，
而 128 位远低于同一智能体同一类型事件量级的生日碰撞可观测区间。

**规则 A-28**：同一业务动作重复执行且 `discriminator` 相同时，**不得**产生第二条 outbox 记录；唯一索引冲突即视为"该事件已入队"，业务侧按幂等成功处理。

**规则 A-29**：重试采用**指数退避**：`next_retry_at = now() + base * 2^(attempts-1)`，并加抖动，上限封顶。平台默认 `base = 30s`、封顶 `1h`。

**规则 A-30**：`attempts` 达到平台上限后置 `status='dead_lettered'`，写 `last_error` 与 `dead_lettered_at`，并产生一条 `system` 类型的审计事件（资源 `system`）提示人工介入。上限**由配置项决定**（ADR-0010 决策 14），平台默认 `EVENT_BUS_PUBLISH_MAX_ATTEMPTS = 5`（C-145 裁决 ⑥：此前本文写「默认 10」、配置清单写「默认 5」，现统一以配置清单为准）。

**规则 A-31**：`dead_lettered` 的事件**不自动重放**；重放必须由人工触发，且重放前需先修正下游问题。

**规则 A-32**：`published` 状态在成功投递后写入，`published_at` 记录时刻；`published` 与 `dead_lettered` 的记录在保留期（`events_days`，默认 30 天）后清理。

### 8.3 事件类型

`event_type` 取值与 `openapi.yaml` 的 `RealtimeEvent.event_type` 枚举一致：

| 分类           | 事件类型                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| 智能体生命周期 | `agent.online`、`agent.offline`、`agent.degraded`、`agent.disabled`、`agent.registered`、`agent.updated` |
| 凭证           | `credential.rotated`、`credential.revoked`                                                               |
| 调用           | `call.started`、`call.finished`、`call.failed`                                                           |
| 任务           | `task.created`、`task.updated`、`task.finished`                                                          |
| 告警           | `alert.triggered`、`alert.resolved`                                                                      |
| 配置           | `config.updated`                                                                                         |
| 编排           | `orchestration.started`、`orchestration.finished`                                                        |

**规则 A-33**：新增事件类型必须同步修改 `openapi.yaml` 的枚举与本表，两处不一致视为契约漂移。

本表的 **19 种**同时是 `reportAgentEvent` 的**受理白名单**（ADR-0010 开放项 7）：
智能体自造的类型**一律拒绝**（`10001 INVALID_PARAM`），
`details.reason` 会把允许的取值列出来——调用方不必翻文档就知道该传什么。

**为什么不给智能体开「私有事件类型」**：事件流消费方按**类型前缀**分派
（`task.` 刷新任务视图、`alert.` 刷新告警视图）。若平台另开一套「智能体私有类型」，
消费方就要维护两套分派逻辑，而「这条事件该不该刷新页面」往往只取决于前缀。

### 8.4 outbox 状态机

```mermaid
stateDiagram-v2
  [*] --> pending: 业务事务提交
  pending --> published: 投递成功
  pending --> failed: 投递失败 attempts+1
  failed --> pending: 到达 next_retry_at
  failed --> dead_lettered: attempts 达到上限
  pending --> dead_lettered: attempts 达到上限
  published --> [*]
  dead_lettered --> [*]: 人工介入
```

---

## 9. 审计与 outbox 的关系

| 规则 | 内容                                                                                                                                                                                                |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A-34 | 审计事件**只写 `audit_events`**，**不**通过 outbox 分发；outbox 面向**实时事件流与外部集成**                                                                                                        |
| A-35 | 需要"既留审计又发实时事件"的动作（如 `agent.registered`）写两处：审计进 `audit_events`，事件进 `event_outbox`                                                                                       |
| A-36 | outbox 的 `payload` **不复制**审计的 `detail` 全文，只携带实时消费所需的最小字段集                                                                                                                  |
| A-37 | 审计事件到期后**物理删除**，不做归档搬迁                                                                                                                                                            |
| A-38 | 审计表**不参与**分区；未来分区化时 `tenant_id` 必须与 `created_at` 一致且不改变 ID 前缀规则                                                                                                         |
| A-39 | 脱敏管线按**精确键名**放行 `key_prefix`；其余含 `key` / `secret` / `ciphertext` / `token` 的键名整体删除（含嵌套）                                                                                  |
| A-40 | **自举凭证（bootstrap）复用 `credential.create` / `credential.revoke`**，靠 `detail.credential_type = "bootstrap"` 与智能体级入向凭证区分；不新增 action，也不放宽 A-14 / A-39 的 `detail` 键白名单 |

---

## 10. 保留期与归档

| 数据           | 保留期键            | 默认   |
| -------------- | ------------------- | ------ |
| 审计事件       | `audit_events_days` | 365 天 |
| 事件（outbox） | `events_days`       | 30 天  |

> A-37 / A-38 / A-39 的内容见 [§9 规则表](#9-审计与-outbox-的关系)；A-39 的展开见 [§6](#6-detail-字段规范)。

---

## 11. 落地检查清单

- [x] 每个**业务写操作**在同事务内写 `audit_events`（心跳等高频观测写除外——见 `heartbeat.usecase.ts` 的显式豁免）。
- [x] `actor_id` 用 OIDC `sub`，平台不建 users 表。
- [x] action 全部取自 §5 枚举表，无临时拼接（**机检**：AC-7）。
- [x] `detail` 无明文密钥、无请求/响应体、无 PII，单条 ≤ 8 KB。
- [x] outbox 与业务写同事务提交，`dedupe_key` 全局唯一。
- [x] 消费者按 `event_id` 幂等；平台不承诺 exactly-once。
- [ ] `dead_lettered` 有告警与人工介入路径。
- [x] `member.*` 的 `detail` 键集合与 §6 一致（`user_id` / `role` / `from_role` / `to_role`）。
- [x] `environment.delete` 的 `detail.cascade` 恒为 `0`（外键无 `ON DELETE CASCADE`）。
- [x] 调用族的审计与 `call_records` **同事务**（A-41）：审计写失败 → 调用记录一起回滚。
- [x] `agent.event_report` 的 `detail` 只有 `agent_id` 与 `event_type`，**不含**上报载荷（A-16）。
- [x] 幂等命中（同一 `dedupe_key`）时**不写第二条审计行**（A-28）。
- [x] `dead_lettered` 的行有 `dead_lettered_at`，不是从 `created_at` 推的。
- [x] 调用族审计的 `detail` 只剩 `call_kind` / `result` / `duration_ms` / `biz_code`（A-15 白名单裁剪）。
- [x] 每个 action 都能在 §5 查到「是否已落地」与「触发端点」两列，且**逐行机检**（A-43 / AC-1 ~ AC-8）。
- [x] §5 的 action 闭集共 **52** 个：**45 个已落地**、**7 个未落地**（无对外端点，刻意不实现）。
- [x] `detail` 取不到的值写 `null`、**不省略键**（A-42）。
- [x] `authorization.denied` / `tenant_boundary.violation` 在**拒绝路径**上、**抛错之前**留痕（RP-12 / AS-06）。
- [x] `task.create` / `task.cancel` / `credential.used` 的审计与业务写**同事务**（A-03）。
- [x] `task.finish` 覆盖 `succeeded` / `failed` / `timeout` 三种**执行侧**终态，与 `task.cancel`（`canceled`）**不重叠**（C-151 / OI-09）。
- [x] `orchestration.validate` 的 `detail` 是**空对象**，不记录校验输入（A-13）。
