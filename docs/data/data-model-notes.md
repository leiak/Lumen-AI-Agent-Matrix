# 数据模型说明

> AgentVisor 的持久化模型：**24 张表**，全部带 ID 前缀 CHECK、全部枚举列带 CHECK、不使用 PG ENUM；除 `tenants` 与 `platform_settings` 外全部带 `tenant_id` 并启用 RLS。

**真源状态**：本文档**解释** [database-ddl.sql](./database-ddl.sql) 的真源，是该 DDL 的**逐表注解**（用途、索引、租户列、分区与查询模式）。表结构本身若与本文档冲突，**以 DDL 为准**。

## 相关

- [数据库 DDL](./database-ddl.sql) —— 24 张表的结构、索引、RLS 与角色（唯一真源）
- [DDL 冒烟测试](./ddl-smoke-test.sql) —— 行为用例 T1~T11 与 RLS-1~RLS-9
- [术语表与命名约定](../glossary.md) —— ID 前缀表（`tn_` ~ `exec_`）
- [冲突裁决台账](../conflict-ledger.md) —— C-43 / C-48 / C-49 / C-61 等裁决
- [迁移指南](./migration.md) —— DDL 变更的落地流程与兼容规则
- [多租户隔离](../domain/tenancy-isolation.md) —— RLS 策略与应用角色约束

---

## 1. 全局设计约束

来自 DDL 文件头与 ADR-0009 的固化约束：

| 编号 | 约束                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------ |
| M-01 | 除 `tenants` 外，所有业务表必须带 `tenant_id TEXT NOT NULL`——冗余存储换取"隔离可判定"，不依赖 JOIN 反推                  |
| M-02 | 每个业务表启用 **Row Level Security**（`ENABLE` + `FORCE`），策略为 `tenant_id = current_setting('app.tenant_id', true)` |
| M-03 | 所有枚举列使用 **CHECK 约束**，**不使用 PG ENUM 类型**（`ALTER TYPE` 需锁表，迁移成本高）                                |
| M-04 | 所有主键带 **ID 前缀 CHECK**，正则 `^<prefix>_[0-9A-HJKMNP-TV-Z]{26}$`（Crockford Base32）                               |
| M-05 | 唯一索引一律以 `tenant_id` 打头，保证租户内唯一                                                                          |
| M-06 | 时间列使用 `TIMESTAMPTZ`，存 UTC                                                                                         |

**规则 M-07（C-43）**：新增表必须同时申请**新前缀**并在 `id` 列加 CHECK；前缀**不得复用**（`alr_`/`alt_`、`dep_`/`adp_` 是两次典型教训）。

**规则 M-08（C-48）**：新增枚举列必须加 CHECK；加值时用 `ALTER TABLE ... DROP CONSTRAINT / ADD CONSTRAINT`，**不得**改用 ENUM 类型。

**规则 M-09（C-10）**：应用连接角色必须是 `NOSUPERUSER NOBYPASSRLS`。超级用户与 `BYPASSRLS` 角色**始终绕过** RLS，即使已 `FORCE ROW LEVEL SECURITY`。

**规则 M-10（C-64）**：RLS 对不可见行的 UPDATE / DELETE 是**静默过滤**（影响 0 行）而非报错。应用层**不得**用"影响行数为 0"推断越权，必须在查询前做归属校验。

---

## 2. 24 张表总览

| #   | 表名                         | 用途                            | 主键前缀                | `tenant_id` | RLS |
| --- | ---------------------------- | ------------------------------- | ----------------------- | ----------- | --- |
| 1   | `tenants`                    | 租户，平台最高隔离边界          | `tn_`                   | —           | 否  |
| 2   | `platform_settings`          | 平台级键值配置                  | `key`                   | —           | 否  |
| 3   | `projects`                   | 项目，管理边界                  | `prj_`                  | 有          | 是  |
| 4   | `environments`               | 项目环境                        | `env_`                  | 有          | 是  |
| 5   | `project_members`            | 项目成员与角色                  | `mb_`                   | 有          | 是  |
| 6   | `agents`                     | 智能体定义（租户级目录）        | `agt_`                  | 有          | 是  |
| 7   | `agent_versions`             | 版本快照，`manifest` 为唯一真源 | `agv_`                  | 有          | 是  |
| 8   | `capabilities`               | 能力**派生索引**                | `cap_`                  | 有          | 是  |
| 9   | `agent_deployments`          | 部署绑定（路由单元）            | `dep_`                  | 有          | 是  |
| 10  | `agent_instances`            | 运行时实例（部署副本）          | `inst_`                 | 有          | 是  |
| 11  | `agent_credentials_inbound`  | 入向凭证（平台存 hash）         | `cred_`                 | 有          | 是  |
| 12  | `agent_credentials_outbound` | 出向凭证（平台持密，信封加密）  | `cred_`                 | 有          | 是  |
| 13  | `agent_health_evidence`      | 健康证据（三来源）              | BIGSERIAL（见 §4 例外） | 有          | 是  |
| 14  | `agent_dependencies`         | 依赖边（拓扑 `depends_on`）     | `adp_`                  | 有          | 是  |
| 15  | `agent_config_items`         | 6 层配置项                      | `cfg_`                  | 有          | 是  |
| 16  | `call_records`               | 调用记录（业务事实）            | `call_`                 | 有          | 是  |
| 17  | `tasks`                      | 异步任务                        | `tsk_`                  | 有          | 是  |
| 18  | `audit_events`               | 审计事件（只追加）              | `aud_`                  | 有          | 是  |
| 19  | `event_outbox`               | 事件发件箱                      | `evt_`                  | 有          | 是  |
| 20  | `alert_rules`                | 告警**规则**                    | `alr_`                  | 有          | 是  |
| 21  | `alerts`                     | 告警**实例**                    | `alt_`                  | 有          | 是  |
| 22  | `orchestrations`             | 编排定义 + Temporal 镜像        | `orc_`                  | 有          | 是  |
| 23  | `orchestration_executions`   | 编排执行记录                    | `exec_`                 | 有          | 是  |
| 24  | `idempotency_records`        | 幂等记录（`Idempotency-Key`）   | `idr_`                  | 有          | 是  |

**规则 M-11**：`tenants` 与 `platform_settings` 属于**平台自身**，不带 `tenant_id`、不启用 RLS；其余 22 张表全部启用 RLS。

---

## 3. 逐表注解

### 3.1 租户与平台配置

| 表                  | 关键索引 | 外键行为  |
| ------------------- | -------- | --------- |
| `tenants`           | PK `id`  | 无出向 FK |
| `platform_settings` | PK `key` | 无出向 FK |

- `tenants.status` ∈ `{active, suspended, closed}`；`settings` JSONB 存租户级覆盖配置。
- `platform_settings` 承载平台级默认值：`rate_limits.default`、`alert_rules.default`、`retention.default`。

### 3.2 项目 / 环境 / 成员

| 表                | 关键索引                                                                                                              | 外键行为                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `projects`        | `uq_projects_tenant_name` UNIQUE `(tenant_id, lower(name))`；`idx_projects_tenant` 部分索引（`deleted_at IS NULL`）   | `tenant_id → tenants(id)`（默认 NO ACTION）                                            |
| `environments`    | `uq_environments_project_name` UNIQUE `(project_id, name)`；`idx_environments_tenant_project`；`ck_environments_name` | `tenant_id → tenants(id)` NO ACTION；`project_id → projects(id)` **ON DELETE CASCADE** |
| `project_members` | `uq_project_members` UNIQUE `(project_id, user_id)`；`idx_project_members_tenant`                                     | `tenant_id → tenants(id)` NO ACTION；`project_id → projects(id)` **ON DELETE CASCADE** |

- `projects.owner_id` 存 OIDC `sub`（C-46，平台不建 users 表）。
- `project_members.user_id` 存 OIDC `sub`；`role` ∈ 6 个角色枚举。

### 3.3 智能体目录

| 表               | 关键索引                                                                                                            | 外键行为                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `agents`         | `uq_agents_tenant_name` UNIQUE `(tenant_id, lower(name))`；`idx_agents_tenant_type` 部分索引；`idx_agents_tags` GIN | `tenant_id → tenants(id)` NO ACTION；`latest_active_version_id → agent_versions(id)`（C-31，**后加** FK，默认 NO ACTION） |
| `agent_versions` | `uq_agent_versions` UNIQUE `(agent_id, version)`；`ck_agent_versions_semver`；`idx_agent_versions_tenant_agent`     | `tenant_id → tenants(id)` NO ACTION；`agent_id → agents(id)` **ON DELETE CASCADE**                                        |
| `capabilities`   | `uq_capabilities_version_name` UNIQUE `(agent_version_id, name)`；`idx_capabilities_tenant`                         | `tenant_id → tenants(id)` NO ACTION；`agent_version_id → agent_versions(id)` **ON DELETE CASCADE**                        |

**规则 M-12（C-49，重要）**：`agent_versions.manifest` 是智能体能力定义的**唯一真源**。

- `capabilities` 表是**派生索引**：由 `manifest.capabilities[]` 在**同一事务**内重建。
- `capabilities` **可重建、禁止直接写**（DDL 表注释已固化）；任何对该表的直接 INSERT / UPDATE 都属违规。
- 派生字段：`name` / `description` / `input_schema` / `output_schema` / `supports_stream` / `supports_async` / `dangerous` / `tags` 全部来自 Manifest。
- 重建失败必须使整个版本写入事务回滚，不得留下半重建状态。

**规则 M-13**：`agents` 是**租户级**目录对象（C-06），**不加** `project_id`；项目可见性由 `agent_deployments` 决定。名称唯一性作用域为租户且大小写不敏感。

### 3.4 部署与实例

| 表                  | 关键索引                                                                                                                                                                                                                                  | 外键行为                                                                                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_deployments` | `uq_agent_deployments_active` UNIQUE 部分索引 `(tenant_id, project_id, environment_id, agent_id, version_id) WHERE status <> 'deleted'`；`idx_agent_deployments_route` 部分索引 `WHERE status='enabled'`；`idx_agent_deployments_version` | `tenant_id → tenants(id)` NO ACTION；`project_id → projects(id)` **CASCADE**；`environment_id → environments(id)` NO ACTION；`agent_id → agents(id)` NO ACTION；`version_id → agent_versions(id)` NO ACTION |
| `agent_instances`   | `idx_agent_instances_tenant_agent`；`idx_agent_instances_deployment`                                                                                                                                                                      | `tenant_id → tenants(id)` NO ACTION；`agent_id → agents(id)` **CASCADE**；`deployment_id → agent_deployments(id)` **ON DELETE SET NULL**                                                                    |

- `agent_deployments.status` 是**期望态**（`draft/registering/enabled/disabled/deprecated/deleted`）；`runtime_status` 是**派生态**（只读，`online/degraded/offline/disabled/unknown`）。
- `agent_instances.health_status` 是**观测态**（`unknown/healthy/degraded/unhealthy/unreachable`）。
- `deployment_id` 使用 **ON DELETE SET NULL**：部署被删后实例仍保留历史证据，但不再挂在任何部署下。
- 路由索引 `idx_agent_deployments_route` 服务于灰度加权随机选路（C-21）：一次查找拿到同 `(project, env, agent)` 下全部 `enabled` 候选。

### 3.5 凭证（C-15 拆分）

| 表                           | 关键索引                                                                             | 外键行为                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_credentials_inbound`  | `idx_cred_inbound_agent` 部分索引 `WHERE status='active'`；`idx_cred_inbound_lookup` | `tenant_id → tenants(id)` NO ACTION；`agent_id → agents(id)` **CASCADE**（**可空**：bootstrap 凭证无 agent）；`rotated_from → 同表(id)` NO ACTION |
| `agent_credentials_outbound` | `idx_cred_outbound_agent` 部分索引 `WHERE status='active'`                           | `tenant_id → tenants(id)` NO ACTION；`agent_id → agents(id)` **CASCADE**；`rotated_from → 同表(id)` NO ACTION                                     |

- 两表共用 `cred_` 前缀但**表不同**（`glossary.md` §7 已说明）。
- 入向只存 `key_hash`（argon2id）+ `key_prefix`；出向存 `ciphertext` + `kek_id`（信封加密，支持 KEK 轮换）。
- `type` 入向 ∈ `{api_key, mtls, bootstrap}`，出向 ∈ `{api_key, oauth2, mtls}`。
- **`agent_credentials_inbound.agent_id` 可空，且只对 bootstrap 凭证为空**：bootstrap 是**租户级自举凭证**，用途就是注册该租户的**第一个**智能体——那时还不存在任何 agent 可挂（AS-01 §1.1 / AS-04）。表级 CHECK 把"合法组合"钉死成两种：`bootstrap+tenant+agent_id IS NULL` 与 `api_key/mtls+agent+agent_id IS NOT NULL`；AS-01 §1.1 说的两种"非法组合"因此**在库里就存不进去**，服务端的 `40008` 只是兜底而不是唯一防线。

### 3.6 健康证据（C-08）

| 表                      | 关键索引                                                                                                                                                      | 外键行为                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agent_health_evidence` | `idx_health_evidence_lookup` `(tenant_id, instance_id, source, observed_at DESC)`；`idx_health_evidence_agent_time` `(tenant_id, agent_id, observed_at DESC)` | `tenant_id → tenants(id)` NO ACTION；`agent_id → agents(id)` **CASCADE**；`instance_id → agent_instances(id)` **CASCADE**；`deployment_id → agent_deployments(id)` **CASCADE** |

- `source` ∈ `{heartbeat, probe, status_report, invoke}`；`observed_status` ∈ `{healthy, degraded, unhealthy, unreachable}`。
- 三条来源路径**只写证据**，由 **Health Evaluator** 按 `status_report > heartbeat > probe` 优先级裁决最终状态。

### 3.7 依赖与配置

| 表                   | 关键索引                                                                                                                                                                                           | 外键行为                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_dependencies` | `uq_agent_dependencies` UNIQUE `(tenant_id, project_id, source_agent_id, source_capability, target_agent_id, target_capability, kind)`；`idx_agent_dependencies_src`；`idx_agent_dependencies_tgt` | `tenant_id → tenants(id)` NO ACTION；`project_id → projects(id)` **CASCADE**；`source_agent_id → agents(id)` **CASCADE**；`target_agent_id → agents(id)` **CASCADE** |
| `agent_config_items` | `uq_agent_config_items` UNIQUE `(tenant_id, scope_type, scope_id, key)`；`idx_agent_config_scope`                                                                                                  | `tenant_id → tenants(id)` NO ACTION；`scope_id` **无 FK**（多态引用）                                                                                                |

- `agent_dependencies.kind` ∈ `{runtime_dep, business_dep}`；`source` ∈ `{manifest, observed}`。
- **规则 M-14（C-61）**：依赖边 ID 前缀为 `adp_`，**不是** `dep_`（`dep_` 属于 `agent_deployments`）。冒烟测试 T7 覆盖此约束。
- `agent_config_items.scope_type` ∈ `{platform, tenant, project, environment, deployment, instance}`；合并顺序 platform → tenant → project → environment → deployment → instance，逐层 deep-merge，数组整体替换（C-26）。

### 3.8 调用记录与任务

| 表             | 关键索引                                                                                                                                                        | 外键行为                                                                                                                                                                                                                                              |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `call_records` | `idx_call_records_trace` `(tenant_id, trace_id)`；`idx_call_records_project_time`；`idx_call_records_agent_time`；`idx_call_records_capability`                 | `tenant_id → tenants(id)` NO ACTION；`project_id / environment_id / deployment_id / agent_id / version_id` 全部 NO ACTION（历史事实，不随父删除）                                                                                                     |
| `tasks`        | `idx_tasks_tenant_status` `(tenant_id, project_id, status, created_at DESC)`；`idx_tasks_call`；`idx_tasks_agent_time` `(tenant_id, agent_id, created_at DESC)` | `tenant_id → tenants(id)` NO ACTION；`call_id → call_records(id)` NO ACTION；`project_id → projects(id)` NO ACTION；`deployment_id → agent_deployments(id)` NO ACTION；`agent_id → agents(id)` NO ACTION；`version_id → agent_versions(id)` NO ACTION |

- `call_records` 不级联删除：调用是**历史事实**，父对象删除不应抹掉调用记录。
- `call_records.call_kind` ∈ `{invoke, stream, async, debug, orchestration}`；`debug` **不计入 SLA 指标**（C-60）。
- `tasks.result` 在结果 > 256KB 时存 `{"__ref":"s3://..."}`（C-56）；任务上限 24h。
- `tasks` 承载**执行所需的全部上下文**（C-108）：`agent_id` / `version_id` / `capability` /
  `caller_id` / `trace_id` / `request_id` / `request_payload`。
  - `request_payload` 存**受理时的请求体**（`{capability, input, options}`），与幂等摘要
    用的是**同一个** body——受理与执行是两次独立事务，跨事务传递参数只能靠任务行本身；
  - `agent_id` / `version_id` 落库而不是执行时反查：能力声明是按版本建的**派生索引**，
    反查会引入"执行时刻的派生状态"，让任务结果不可复现；
  - `caller_id` 落库而不是回捞 `call_records`：任务在执行前**还没有**调用记录。

### 3.9 审计与事件

| 表             | 关键索引                                                                                                                                                                                                                        | 外键行为                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `audit_events` | `idx_audit_tenant_time`；`idx_audit_project_time`；`idx_audit_resource` `(tenant_id, resource_type, resource_id)`；`idx_audit_trace`                                                                                            | `tenant_id → tenants(id)` NO ACTION；`project_id` **无 FK**（可空，允许项目删除后审计仍在） |
| `event_outbox` | `uq_event_outbox_dedupe` UNIQUE `(dedupe_key)`；`idx_event_outbox_pending` 部分索引 `WHERE status IN ('pending','failed')`；`idx_event_outbox_project_stream` `(tenant_id, project_id, created_at, id)`（项目事件流的翻页索引） | `tenant_id → tenants(id)` NO ACTION；`project_id` **无 FK**                                 |

- `audit_events` 与 `event_outbox` 的 `project_id` **不建外键**：审计与事件的生存期独立于项目。
- `dedupe_key` 是**全局唯一**（不带 `tenant_id` 前缀），因为去重语义跨租户统一。

### 3.10 告警（C-24）

| 表            | 关键索引                                                                                                                                | 外键行为                                                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `alert_rules` | `idx_alert_rules_project` `(tenant_id, project_id)`；`idx_alert_rules_target` `(tenant_id, target_type, target_id)`                     | `tenant_id → tenants(id)` NO ACTION；`project_id → projects(id)` **ON DELETE CASCADE**                                          |
| `alerts`      | `idx_alerts_project_status` `(tenant_id, project_id, status, started_at DESC)`；`idx_alerts_rule_status` `(tenant_id, rule_id, status)` | `tenant_id → tenants(id)` NO ACTION；`project_id → projects(id)` **CASCADE**；`rule_id → alert_rules(id)` **ON DELETE CASCADE** |

- **规则 M-15（C-24）**：`alert_rules.id` = `alr_`，`alerts.id` = `alt_`，前缀**不得**混用。
- `alerts.rule_id` ON DELETE CASCADE：规则删除时其历史实例一并删除（实例本身无独立价值）。
- `alert_rules.expr` 由平台按 `metric` 预置，用户不可自定义（C-29）。

### 3.11 编排（C-23）

| 表                         | 关键索引                                                                                                                       | 外键行为                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `orchestrations`           | `uq_orchestrations_name_version` UNIQUE `(tenant_id, project_id, environment_id, name, version)`；`idx_orchestrations_project` | `tenant_id → tenants(id)` NO ACTION；`project_id → projects(id)` **CASCADE**；`environment_id → environments(id)` NO ACTION                 |
| `orchestration_executions` | `idx_orch_exec_project` `(tenant_id, project_id, started_at DESC)`；`idx_orch_exec_run` `(temporal_run_id)`                    | `tenant_id → tenants(id)` NO ACTION；`project_id → projects(id)` **CASCADE**；`orchestration_id → orchestrations(id)` **ON DELETE CASCADE** |

- 平台只存 **DSL 与执行态镜像**；执行由 Temporal 承载（ADR-0004）。
- `orchestrations.temporal_workflow_id / temporal_run_id / last_execution_id / last_execution_status` 是镜像列，**无外键**指向 `orchestration_executions`（避免循环依赖）。
- `orchestration_executions.node_states` 是从 Temporal Query 读回的镜像 JSON。

---

## 4. ID 前缀与约束

| 前缀    | 实体             | 表                                                         |
| ------- | ---------------- | ---------------------------------------------------------- |
| `tn_`   | 租户             | `tenants`                                                  |
| `prj_`  | 项目             | `projects`                                                 |
| `env_`  | 环境             | `environments`                                             |
| `mb_`   | 项目成员         | `project_members`                                          |
| `agt_`  | 智能体定义       | `agents`                                                   |
| `agv_`  | 智能体版本       | `agent_versions`                                           |
| `cap_`  | 能力（派生索引） | `capabilities`                                             |
| `dep_`  | 部署             | `agent_deployments`                                        |
| `inst_` | 实例             | `agent_instances`                                          |
| `cred_` | 凭证             | `agent_credentials_inbound` / `agent_credentials_outbound` |
| `adp_`  | 依赖边           | `agent_dependencies`                                       |
| `cfg_`  | 配置项           | `agent_config_items`                                       |
| `call_` | 调用记录         | `call_records`                                             |
| `tsk_`  | 异步任务         | `tasks`                                                    |
| `aud_`  | 审计事件         | `audit_events`                                             |
| `evt_`  | 事件             | `event_outbox`                                             |
| `alr_`  | 告警**规则**     | `alert_rules`                                              |
| `alt_`  | 告警**实例**     | `alerts`                                                   |
| `orc_`  | 编排             | `orchestrations`                                           |
| `exec_` | 编排执行         | `orchestration_executions`                                 |
| `idr_`  | 幂等记录         | `idempotency_records`                                      |

**例外说明 M-16**：`agent_health_evidence.id` 是 `BIGSERIAL` 自增主键，**没有** ID 前缀 CHECK——它是纯追加的内部证据流水表，不作为对外资源 ID 暴露。其余 23 张表的主键均带前缀 CHECK。

**规则 M-17**：正则 `^<prefix>_[0-9A-HJKMNP-TV-Z]{26}$` 中的字符集为 Crockford Base32（去掉 `I` `L` `O` `U`），避免手抄歧义。

---

## 5. 租户列矩阵

| 表                           | `tenant_id` | RLS | 租户打头的索引                                                                                                                                                         |
| ---------------------------- | ----------- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenants`                    | —           | 否  | —                                                                                                                                                                      |
| `platform_settings`          | —           | 否  | —                                                                                                                                                                      |
| `projects`                   | 有          | 是  | `uq_projects_tenant_name`、`idx_projects_tenant`                                                                                                                       |
| `environments`               | 有          | 是  | `idx_environments_tenant_project`                                                                                                                                      |
| `project_members`            | 有          | 是  | `idx_project_members_tenant`                                                                                                                                           |
| `agents`                     | 有          | 是  | `uq_agents_tenant_name`、`idx_agents_tenant_type`                                                                                                                      |
| `agent_versions`             | 有          | 是  | `idx_agent_versions_tenant_agent`                                                                                                                                      |
| `capabilities`               | 有          | 是  | `idx_capabilities_tenant`                                                                                                                                              |
| `agent_deployments`          | 有          | 是  | `uq_agent_deployments_active`、`idx_agent_deployments_route`、`idx_agent_deployments_version`                                                                          |
| `agent_instances`            | 有          | 是  | `idx_agent_instances_tenant_agent`、`idx_agent_instances_deployment`                                                                                                   |
| `agent_credentials_inbound`  | 有          | 是  | `idx_cred_inbound_agent`、`idx_cred_inbound_lookup`                                                                                                                    |
| `agent_credentials_outbound` | 有          | 是  | `idx_cred_outbound_agent`                                                                                                                                              |
| `agent_health_evidence`      | 有          | 是  | `idx_health_evidence_lookup`、`idx_health_evidence_agent_time`                                                                                                         |
| `agent_dependencies`         | 有          | 是  | `uq_agent_dependencies`、`idx_agent_dependencies_src`、`idx_agent_dependencies_tgt`                                                                                    |
| `agent_config_items`         | 有          | 是  | `uq_agent_config_items`、`idx_agent_config_scope`                                                                                                                      |
| `call_records`               | 有          | 是  | `idx_call_records_trace`、`idx_call_records_project_time`、`idx_call_records_agent_time`、`idx_call_records_capability`                                                |
| `tasks`                      | 有          | 是  | `idx_tasks_tenant_status`、`idx_tasks_call`、`idx_tasks_agent_time`                                                                                                    |
| `audit_events`               | 有          | 是  | `idx_audit_tenant_time`、`idx_audit_project_time`、`idx_audit_resource`、`idx_audit_trace`                                                                             |
| `event_outbox`               | 有          | 是  | `uq_event_outbox_dedupe`（**不带** tenant_id 前缀）、`idx_event_outbox_pending`（**不带** tenant_id 前缀）、`idx_event_outbox_project_stream`（**带** tenant_id 前缀） |
| `alert_rules`                | 有          | 是  | `idx_alert_rules_project`、`idx_alert_rules_target`                                                                                                                    |
| `alerts`                     | 有          | 是  | `idx_alerts_project_status`、`idx_alerts_rule_status`                                                                                                                  |
| `orchestrations`             | 有          | 是  | `uq_orchestrations_name_version`、`idx_orchestrations_project`                                                                                                         |
| `orchestration_executions`   | 有          | 是  | `idx_orch_exec_project`                                                                                                                                                |

**规则 M-18**：`event_outbox` 的 `uq_event_outbox_dedupe` 与 `idx_event_outbox_pending` 是**唯一两个不带** `tenant_id` 前缀的索引——`dedupe_key` 需要全局唯一，`idx_event_outbox_pending` 是投递调度索引（跨租户扫描是投递器的正当职责）。第三个索引 `idx_event_outbox_project_stream` **带** `tenant_id` 前缀：项目事件流是**项目作用域**的读侧，翻页索引必须跟着租户条件走（ES-56）。

---

## 6. ER 图

```mermaid
erDiagram
  tenants ||--o{ projects : "tenant_id"
  tenants ||--o{ environments : "tenant_id"
  tenants ||--o{ project_members : "tenant_id"
  tenants ||--o{ agents : "tenant_id"
  tenants ||--o{ agent_versions : "tenant_id"
  tenants ||--o{ capabilities : "tenant_id"
  tenants ||--o{ agent_deployments : "tenant_id"
  tenants ||--o{ agent_instances : "tenant_id"
  tenants ||--o{ agent_credentials_inbound : "tenant_id"
  tenants ||--o{ agent_credentials_outbound : "tenant_id"
  tenants ||--o{ agent_health_evidence : "tenant_id"
  tenants ||--o{ agent_dependencies : "tenant_id"
  tenants ||--o{ agent_config_items : "tenant_id"
  tenants ||--o{ call_records : "tenant_id"
  tenants ||--o{ tasks : "tenant_id"
  tenants ||--o{ audit_events : "tenant_id"
  tenants ||--o{ event_outbox : "tenant_id"
  tenants ||--o{ alert_rules : "tenant_id"
  tenants ||--o{ alerts : "tenant_id"
  tenants ||--o{ orchestrations : "tenant_id"
  tenants ||--o{ orchestration_executions : "tenant_id"
  tenants ||--o{ idempotency_records : "tenant_id"

  projects ||--o{ environments : "project_id CASCADE"
  projects ||--o{ project_members : "project_id CASCADE"
  projects ||--o{ agent_deployments : "project_id CASCADE"
  projects ||--o{ agent_dependencies : "project_id CASCADE"
  projects ||--o{ alert_rules : "project_id CASCADE"
  projects ||--o{ alerts : "project_id CASCADE"
  projects ||--o{ orchestrations : "project_id CASCADE"
  projects ||--o{ orchestration_executions : "project_id CASCADE"
  projects ||--o{ idempotency_records : "project_id CASCADE"

  agents ||--o{ agent_versions : "agent_id CASCADE"
  agents ||--o{ agent_deployments : "agent_id"
  agents ||--o{ agent_instances : "agent_id CASCADE"
  agents ||--o{ agent_credentials_inbound : "agent_id CASCADE"
  agents ||--o{ agent_credentials_outbound : "agent_id CASCADE"
  agents ||--o{ agent_health_evidence : "agent_id CASCADE"
  agents ||--o{ agent_dependencies : "source_agent_id / target_agent_id CASCADE"

  agent_versions ||--o{ capabilities : "agent_version_id CASCADE"
  agent_versions ||--o{ agent_deployments : "version_id"
  agent_versions ||--o{ call_records : "version_id"
  agents ||--o| agent_versions : "latest_active_version_id"

  agent_deployments ||--o{ agent_instances : "deployment_id SET NULL"
  agent_deployments ||--o{ agent_health_evidence : "deployment_id CASCADE"
  agent_deployments ||--o{ call_records : "deployment_id"
  agent_deployments ||--o{ tasks : "deployment_id"
  agents ||--o{ tasks : "agent_id"
  agent_versions ||--o{ tasks : "version_id"

  agent_instances ||--o{ agent_health_evidence : "instance_id CASCADE"

  call_records ||--o{ tasks : "call_id"
  environments ||--o{ agent_deployments : "environment_id"
  environments ||--o{ call_records : "environment_id"
  environments ||--o{ orchestrations : "environment_id"

  alert_rules ||--o{ alerts : "rule_id CASCADE"
  orchestrations ||--o{ orchestration_executions : "orchestration_id CASCADE"
```

---

## 7. 分区与归档策略

**当前状态（诚实声明）**：现有 DDL 中**没有**任何 `PARTITION BY` 声明，所有表都是普通表；RLS 与索引已就绪，分区化是**规划中的**优化，需通过 [迁移指南](./migration.md) 落地。

### 7.1 分区候选（按增长速率排序）

| 表                         | 增长来源          | 建议分区键             | 分区粒度 | 保留期（`retention.default`） |
| -------------------------- | ----------------- | ---------------------- | -------- | ----------------------------- |
| `call_records`             | 每次调用一行      | `started_at`（RANGE）  | 月       | `call_records_days` = 30      |
| `audit_events`             | 每次写操作一行    | `created_at`（RANGE）  | 月       | `audit_events_days` = 365     |
| `agent_health_evidence`    | 每次心跳/探测一行 | `observed_at`（RANGE） | 月       | 随实例保留期                  |
| `event_outbox`             | 每次状态变更一行  | `created_at`（RANGE）  | 月       | `events_days` = 30            |
| `tasks`                    | 每个异步任务一行  | `created_at`（RANGE）  | 月       | `tasks_days` = 7              |
| `orchestration_executions` | 每次编排运行一行  | `started_at`（RANGE）  | 月       | 无独立键，随编排              |

**规则 M-19**：分区化时**必须**保留原有的主键 CHECK、唯一索引与 RLS 策略；分区父表的 RLS 策略会向下继承到分区，但**唯一索引在分区父表上必须是分区键包含索引**（否则无法保证全局唯一）。因此：

- `call_records` 的主键 `id` 无业务含义，可直接按 `started_at` 分区，主键需调整为 `(id, started_at)` 或在分区父表上建带分区键的复合唯一约束。
- `audit_events.id` 同理。
- `event_outbox.dedupe_key` 的全局唯一约束**无法**在分区父表上表达（不含分区键），故 `event_outbox` **不做分区**，改用保留期批量 DELETE 归档。

### 7.2 归档

| 数据类别                | 归档方式                  | 说明                                                                                                                      |
| ----------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `call_records`          | 到期**删除**（分区 DROP） | 调用记录保留 30 天，过期无查询价值                                                                                        |
| `audit_events`          | 到期**删除**              | 审计保留 365 天；到期**物理删除**，不搬迁冷存储（口径见 [数据留存与脱敏 §D2](../security/data-retention-and-masking.md)） |
| `event_outbox`          | 到期**批量 DELETE**       | `status IN ('published','dead_lettered')` 且 `created_at` 早于保留期                                                      |
| `tasks`                 | 到期**删除**              | 任务结果若已外置到对象存储（`__ref`）可只删元数据                                                                         |
| `agent_health_evidence` | 按实例保留期**删除**      | 实例下线后 N 天清理                                                                                                       |

**规则 M-20**：归档作业以 `system` 身份执行（`actor_type='system'`），并写审计事件（动作 `system.retention.cleanup`），记录删除行数与表名。

---

## 8. 高频查询模式 → 索引映射

| #    | 查询场景                                                   | 建议 SQL 形态                                                                                 | 命中索引                                  |
| ---- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Q-01 | 灰度选路：某 `(project, env, agent)` 下所有 `enabled` 部署 | `WHERE tenant_id=? AND project_id=? AND environment_id=? AND agent_id=? AND status='enabled'` | `idx_agent_deployments_route`（部分索引） |
| Q-02 | 幂等注册：同 agent + 同 version 查 hash                    | `WHERE agent_id=? AND version=?`                                                              | `uq_agent_versions`                       |
| Q-03 | 租户内智能体名查重（大小写不敏感）                         | `WHERE tenant_id=? AND lower(name)=?`                                                         | `uq_agents_tenant_name`（表达式唯一索引） |
| Q-04 | 项目列表（未删除）                                         | `WHERE tenant_id=? AND deleted_at IS NULL`                                                    | `idx_projects_tenant`（部分索引）         |
| Q-05 | 按 trace 查调用记录                                        | `WHERE tenant_id=? AND trace_id=?`                                                            | `idx_call_records_trace`                  |
| Q-06 | 项目内近期调用列表                                         | `WHERE tenant_id=? AND project_id=? AND started_at > ? ORDER BY started_at DESC`              | `idx_call_records_project_time`           |
| Q-07 | 某智能体近期调用列表                                       | `WHERE tenant_id=? AND agent_id=? AND started_at > ?`                                         | `idx_call_records_agent_time`             |
| Q-08 | 按能力维度统计                                             | `WHERE tenant_id=? AND capability=? AND started_at > ?`                                       | `idx_call_records_capability`             |
| Q-09 | 任务列表（按状态）                                         | `WHERE tenant_id=? AND project_id=? AND status=? ORDER BY created_at DESC`                    | `idx_tasks_tenant_status`                 |
| Q-10 | 某次调用派生的任务                                         | `WHERE call_id=?`                                                                             | `idx_tasks_call`                          |
| Q-11 | 审计时间线（租户级）                                       | `WHERE tenant_id=? AND created_at > ? ORDER BY created_at DESC`                               | `idx_audit_tenant_time`                   |
| Q-12 | 审计按项目                                                 | `WHERE tenant_id=? AND project_id=? AND created_at > ?`                                       | `idx_audit_project_time`                  |
| Q-13 | 审计按资源追溯                                             | `WHERE tenant_id=? AND resource_type=? AND resource_id=?`                                     | `idx_audit_resource`                      |
| Q-14 | 审计按链路关联                                             | `WHERE tenant_id=? AND trace_id=?`                                                            | `idx_audit_trace`                         |
| Q-15 | 出站队列调度                                               | `WHERE status IN ('pending','failed') AND next_retry_at <= now()`                             | `idx_event_outbox_pending`（部分索引）    |
| Q-16 | 告警实例列表（项目 + 状态）                                | `WHERE tenant_id=? AND project_id=? AND status=? ORDER BY started_at DESC`                    | `idx_alerts_project_status`               |
| Q-17 | 某规则的活跃实例                                           | `WHERE tenant_id=? AND rule_id=? AND status=?`                                                | `idx_alerts_rule_status`                  |
| Q-18 | 告警规则按目标匹配                                         | `WHERE tenant_id=? AND target_type=? AND target_id=?`                                         | `idx_alert_rules_target`                  |
| Q-19 | 心跳/探测定时清理                                          | `WHERE tenant_id=? AND instance_id=? AND source=? AND observed_at > ?`                        | `idx_health_evidence_lookup`              |
| Q-20 | 拓扑：出边 / 入边                                          | `WHERE tenant_id=? AND project_id=? AND source_agent_id=?` / `... AND target_agent_id=?`      | `idx_agent_dependencies_src` / `_tgt`     |
| Q-21 | 配置读取（按作用域）                                       | `WHERE tenant_id=? AND scope_type=? AND scope_id=?`                                           | `idx_agent_config_scope`                  |
| Q-22 | 能力列表（按版本）                                         | `WHERE tenant_id=? AND agent_version_id=?`                                                    | `idx_capabilities_tenant`                 |
| Q-23 | 编排执行时间线                                             | `WHERE tenant_id=? AND project_id=? AND started_at > ?`                                       | `idx_orch_exec_project`                   |
| Q-24 | 按 Temporal run 查执行                                     | `WHERE temporal_run_id=?`                                                                     | `idx_orch_exec_run`                       |
| Q-25 | 环境解析（注册时 upsert）                                  | `WHERE project_id=? AND name=?`                                                               | `uq_environments_project_name`            |
| Q-26 | 出向凭证按 agent 取有效凭证                                | `WHERE tenant_id=? AND agent_id=? AND status='active'`                                        | `idx_cred_outbound_agent`（部分索引）     |
| Q-27 | 入向凭证校验                                               | `WHERE key_lookup=?`（命中后再用 argon2id 校验）                                              | `idx_cred_inbound_lookup`                 |
| Q-28 | 智能体标签筛选                                             | `WHERE tags @> ARRAY[...]`                                                                    | `idx_agents_tags`（GIN）                  |

**规则 M-21**：所有查询必须带 `tenant_id` 条件。RLS 是**兜底**而非替代——应用层 Repository 方法首参强制 `ctx: RequestContext`（C-10）。

**规则 M-22**：新增高频查询前先用 `EXPLAIN` 确认走索引；如需新索引，优先考虑**部分索引**（`WHERE status = 'enabled'`、`WHERE deleted_at IS NULL`）以控制写放大。

---

## 9. 一致性校验清单

迁移或 DDL 变更后必须逐条核对：

- [ ] 新表已加入 DDL 中 RLS 的 `FOREACH t IN ARRAY [...]` 列表。
- [ ] 新表主键带前缀 CHECK，且前缀已在 [术语表 §7](../glossary.md) 登记。
- [ ] 所有枚举列有 CHECK；未使用 PG ENUM 类型。
- [ ] 唯一索引以 `tenant_id` 打头（`event_outbox` 的 `dedupe_key` 除外，且已显式记录）。
- [ ] 非唯一索引同样带 `tenant_id`（唯一例外是 `event_outbox` 的 `dedupe_key` 与投递调度索引，见 M-18）。
- [ ] 外键的 `ON DELETE` 行为与 §3 一致（CASCADE / SET NULL / 默认 NO ACTION）。
- [ ] `capabilities` 未被业务代码直接写入。
- [ ] 应用角色为 `NOSUPERUSER NOBYPASSRLS`。
- [ ] `docs/data/ddl-smoke-test.sql` 全量通过。
