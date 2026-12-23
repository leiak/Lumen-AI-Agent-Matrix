# 领域模型

> **本文档是平台实体定义与关系的唯一真源。**
> 表结构以 `docs/data/database-ddl.sql` 为准；本文档定义**语义、基数、不变量与聚合边界**。
>
> **真源状态**：DDL 是物理结构的唯一真源；本文档是领域语义与不变量的唯一真源。

## 相关

- [状态机](./state-machines.md) —— 期望态/观测态与流转
- [租户隔离](./tenancy-isolation.md) —— 多租户强制规则
- [术语表](../glossary.md) —— 术语与 ID 前缀
- [数据模型说明](../data/data-model-notes.md) —— 索引、查询模式、租户列矩阵
- [冲突台账](../conflict-ledger.md) —— 领域模型类裁决（C-05~C-09、C-21~C-26、C-49、C-58、C-59）

---

## 1. 分层

平台领域分三层，上层依赖下层，下层不知道上层。

```
┌──────────────────────────────────────────────────────────────┐
│ 治理层  Governance                                           │
│   审计 audit_events · 告警规则 alert_rules · 告警实例 alerts  │
│   事件总线 event_outbox                                       │
├──────────────────────────────────────────────────────────────┤
│ 目录层  Catalog                                              │
│   租户 tenants · 项目 projects · 环境 environments · 成员      │
│   智能体 agents · 版本 agent_versions · 能力 capabilities     │
├──────────────────────────────────────────────────────────────┤
│ 运行层  Runtime                                              │
│   部署 agent_deployments · 实例 agent_instances              │
│   凭证 inbound/outbound · 健康证据 agent_health_evidence     │
│   依赖 agent_dependencies · 配置 agent_config_items           │
│   调用 call_records · 任务 tasks · 编排 orchestrations        │
└──────────────────────────────────────────────────────────────┘
```

**依赖方向**：治理层可引用下层 ID；运行层不知道治理层；目录层不知道运行层。

---

## 2. 聚合边界

| 聚合           | 根实体                | 内部实体                                                                                     | 一致性边界           |
| -------------- | --------------------- | -------------------------------------------------------------------------------------------- | -------------------- |
| **租户聚合**   | `tenants`             | `platform_settings`（全局，仅平台可写）                                                      | 租户创建/关闭        |
| **项目聚合**   | `projects`            | `environments`、`project_members`                                                            | 项目内环境与成员变更 |
| **智能体聚合** | `agents`              | `agent_versions`、`capabilities`（派生）                                                     | 目录条目与版本       |
| **部署聚合**   | `agent_deployments`   | `agent_instances`、`agent_health_evidence`、`agent_config_items`(deployment/instance 作用域) | 期望态与观测态的写入 |
| **凭证聚合**   | `agent_credentials_*` | —                                                                                            | 创建/轮换/吊销       |
| **编排聚合**   | `orchestrations`      | `orchestration_executions`                                                                   | DSL 定义与执行态镜像 |
| **观测聚合**   | `call_records`        | `tasks`                                                                                      | 调用与异步任务       |

**跨聚合引用**只存 ID，不做外键级联（除明确标注的 CASCADE）。

---

## 3. ER 图

```mermaid
erDiagram
    tenants ||--o{ projects : "拥有"
    tenants ||--o{ environments : ""
    tenants ||--o{ agents : "拥有目录条目"
    tenants ||--o{ platform_settings : ""

    projects ||--o{ environments : "包含"
    projects ||--o{ project_members : "成员"
    projects ||--o{ agent_deployments : "部署"
    projects ||--o{ agent_dependencies : ""
    projects ||--o{ alert_rules : ""
    projects ||--o{ alerts : ""
    projects ||--o{ orchestrations : ""
    projects ||--o{ call_records : ""
    projects ||--o{ tasks : ""
    projects ||--o{ agent_config_items : "project 作用域"

    environments ||--o{ agent_deployments : "部署"
    environments ||--o{ agent_config_items : "environment 作用域"

    agents ||--o{ agent_versions : "有版本"
    agents ||--o{ agent_deployments : "被部署"
    agents ||--o{ agent_instances : "有实例"
    agents ||--o{ agent_dependencies : "依赖两端"
    agents ||--o{ agent_credentials_inbound : ""
    agents ||--o{ agent_credentials_outbound : ""
    projects ||--o{ idempotency_records : "幂等记录"

    agent_versions ||--o{ capabilities : "派生能力索引"
    agent_versions ||--o{ agent_deployments : "被部署为"

    agent_deployments ||--o{ agent_instances : "副本"
    agent_instances ||--o{ agent_health_evidence : "证据"

    alert_rules ||--o{ alerts : "产生"

    orchestrations ||--o{ orchestration_executions : "执行"

    tenants {
        text id PK "tn_"
        text name
        text status "active|suspended|closed"
        jsonb settings
    }
    projects {
        text id PK "prj_"
        text tenant_id FK
        text name "租户内唯一(lower)"
        text owner_id "OIDC sub"
        text status "active|archived|deleted"
        jsonb settings "含 rate_limits"
    }
    environments {
        text id PK "env_"
        text project_id FK
        text name "项目内唯一"
        bool is_default
    }
    agents {
        text id PK "agt_"
        text tenant_id FK
        text name "租户内唯一(lower)"
        text type "llm_agent|workflow_agent|api_agent|rpa_agent|human_agent|tool_agent"
        text status "active|archived|deleted"
        text latest_active_version_id FK
    }
    agent_versions {
        text id PK "agv_"
        text agent_id FK
        text version "SemVer"
        jsonb manifest "唯一真源"
        text manifest_hash "SHA-256"
        text status "active|deprecated|retired"
    }
    agent_deployments {
        text id PK "dep_"
        text project_id FK
        text environment_id FK
        text agent_id FK
        text version_id FK
        text status "期望态"
        text runtime_status "派生态"
        int weight "0..10000"
    }
    agent_instances {
        text id PK "inst_"
        text agent_id FK
        text deployment_id FK "可空=SET NULL"
        text health_status "观测态"
    }
    call_records {
        text id PK "call_"
        text trace_id
        text version_id "灰度命中"
        int hit_weight
        text result "success|biz_error|..."
    }
    tasks {
        text id PK "tsk_"
        text status
        jsonb result "或 __ref 外置"
    }
```

---

## 4. 实体定义

### 4.1 租户 `tenants`

平台最高隔离边界。所有业务数据都挂在租户下。

| 字段       | 含义                              | 约束             |
| ---------- | --------------------------------- | ---------------- |
| `id`       | `tn_` + ULID                      | PK               |
| `name`     | 租户显示名                        | 非空             |
| `status`   | `active` / `suspended` / `closed` | CHECK            |
| `settings` | 租户级默认配置                    | JSONB，默认 `{}` |

> **平台自身不是租户**。`platform_settings` 表不带 `tenant_id`，因为它属于平台而不是某个租户。

### 4.2 项目 `projects`

**智能体的管理边界**，但**不是智能体的归属边界**（C-06）。

| 字段        | 含义                              | 约束                                                                     |
| ----------- | --------------------------------- | ------------------------------------------------------------------------ |
| `id`        | `prj_` + ULID                     | PK                                                                       |
| `tenant_id` | 所属租户                          | FK → tenants                                                             |
| `name`      | 项目名                            | **租户内唯一（大小写不敏感）**，表达式唯一索引 `uq_projects_tenant_name` |
| `owner_id`  | 负责人                            | **OIDC `sub`**，平台不建 users 表（C-46）                                |
| `status`    | `active` / `archived` / `deleted` | CHECK                                                                    |
| `settings`  | 项目配置，含 `rate_limits`        | JSONB                                                                    |

**内置环境**：项目创建时自动创建 `dev` / `test` / `staging` / `prod` 四个环境。

### 4.3 环境 `environments`

| 字段         | 含义          | 约束                                       |
| ------------ | ------------- | ------------------------------------------ |
| `id`         | `env_` + ULID | PK                                         |
| `name`       | 环境名        | 项目内唯一；正则 `^[a-z][a-z0-9_-]{1,31}$` |
| `is_default` | 是否默认环境  | 布尔                                       |

**Manifest 中恒用环境名，不用 id**（C-07）。注册时平台按 `(project_id, name)` upsert 解析为 id；
不存在的环境名会自动创建（若项目允许自定义环境）。

### 4.4 项目成员 `project_members`

| 字段      | 含义                                                                                |
| --------- | ----------------------------------------------------------------------------------- |
| `user_id` | OIDC `sub`                                                                          |
| `role`    | `project_owner` / `project_admin` / `developer` / `operator` / `invoker` / `viewer` |

**无邀请态**：成员由 IdP 侧同步后直接写入本表。
唯一约束 `(project_id, user_id)`。

### 4.5 智能体 `agents` —— 租户级目录对象

**关键设计（C-06）**：`agents` **不含 `project_id`**。一个智能体定义属于**租户**，
可以跨项目部署；"哪些项目能看到这个智能体"由 `agent_deployments` 决定。

| 字段                       | 含义                                                              |
| -------------------------- | ----------------------------------------------------------------- |
| `name`                     | 智能体名，**租户内唯一（大小写不敏感）**，`uq_agents_tenant_name` |
| `type`                     | 6 种类型，决定控制台图标、默认能力集与可用的 Adapter Profile      |
| `status`                   | **目录态** `active` / `archived` / `deleted`（与运行态无关）      |
| `latest_active_version_id` | FK → `agent_versions.id`（C-31）                                  |

### 4.6 版本 `agent_versions`

**Manifest 全文是唯一真源。**

| 字段            | 含义                                                                |
| --------------- | ------------------------------------------------------------------- |
| `manifest`      | JSONB，完整 Manifest 快照。**唯一真源**                             |
| `manifest_hash` | `SHA-256(canonical_json(manifest))`。**注册幂等的裁决依据**（C-16） |
| `version`       | SemVer，`^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`                         |
| `status`        | `active` / `deprecated` / `retired`                                 |

版本**不可变**。要改就发新版本（见 [version-compat](../contracts/version-compat.md)）。

### 4.7 能力 `capabilities` —— 派生索引

> **不是真源**（C-49）。由 `agent_versions.manifest` 在同一事务内重建。
> 表注释已标注"可重建，禁止直接写"。

| 字段                                 | 来源                                                    |
| ------------------------------------ | ------------------------------------------------------- |
| `name` / `description`               | `manifest.capabilities[].name / .description`           |
| `input_schema` / `output_schema`     | `manifest.capabilities[].input_schema / .output_schema` |
| `supports_stream` / `supports_async` | 同名字段                                                |
| `dangerous` / `tags`                 | 同名字段                                                |

**用途**：能力名查询、按能力检索、拓扑图节点生成——这些查询用 JSONB 索引代价高，
用派生表代价低。派生表坏了可以从 `manifest` 全量重建，不丢事实。

### 4.8 部署 `agent_deployments` —— 路由单元

**关键设计（C-21）**：唯一键**含 `version_id`**，因此同一环境同一智能体可以**同时存在多个版本**——
这正是灰度发布的前提。同时 `weight` 提供流量分配。

| 字段             | 含义                                                                              |
| ---------------- | --------------------------------------------------------------------------------- |
| `version_id`     | 部署的是哪个版本。**同一版本在同一环境只能有一条非 deleted 部署**                 |
| `status`         | **期望态**（见 [状态机 §2](./state-machines.md#2-期望态agent_deploymentsstatus)） |
| `runtime_status` | **派生态**缓存列，以 Health Evaluator 写入为准，最终一致                          |
| `weight`         | `0..10000`。`0` = 不接流量（预热 / 紧急摘流）                                     |

> **早期设计错误（已修正）**：最初 `agent_deployments` 同时有 `instance_id`（1:1）
> 且唯一键不含 `version_id`。前者无法表达 HA 多副本，后者让灰度无处落地。
> 现在关系表达为 `agent_instances.deployment_id`（1:N），唯一索引为
> `uq_agent_deployments_active (tenant_id, project_id, environment_id, agent_id, version_id) WHERE status <> 'deleted'`。

### 4.9 实例 `agent_instances` —— 部署的副本

| 字段                                          | 含义                                                                                   |
| --------------------------------------------- | -------------------------------------------------------------------------------------- |
| `deployment_id`                               | 所属部署，FK `ON DELETE SET NULL`（部署删了实例记录保留，便于排障）                    |
| `runtime`                                     | 运行时配置快照，**不含密钥**                                                           |
| `health_status`                               | **观测态**（见 [状态机 §3](./state-machines.md#3-观测态agent_instanceshealth_status)） |
| `last_heartbeat_at` / `last_status_report_at` | 时间戳，供判定使用                                                                     |

### 4.10 凭证 —— 拆两表（C-15）

**为什么拆**：旧设计要求"API Key 哈希存储"（智能体持有），同时又要求"平台持明文去调智能体"。
同一张表无法同时满足。拆开后：

| 表                           | 持有方     | 平台存什么                               | 用途                                          |
| ---------------------------- | ---------- | ---------------------------------------- | --------------------------------------------- |
| `agent_credentials_inbound`  | **智能体** | `key_hash` + `key_lookup` + `key_prefix` | 校验心跳 / 注册 / 状态上报 / 拉配置的入站身份 |
| `agent_credentials_outbound` | **平台**   | **信封加密**的 ciphertext + `kek_id`     | 平台调用智能体时使用                          |

**明文仅在创建/轮换的响应中返回一次**，永不重复下发。列表接口只返回 `key_prefix`。

### 4.11 健康证据 `agent_health_evidence`

见 [状态机 §4](./state-machines.md#4-health-evaluator单一裁决器)。**只存证据，不改状态**（C-08）。

### 4.12 依赖 `agent_dependencies`

| 字段                                      | 含义                                                             |
| ----------------------------------------- | ---------------------------------------------------------------- |
| `kind`                                    | `runtime_dep`（调用链自动反填）/ `business_dep`（Manifest 声明） |
| `source`                                  | `manifest` / `observed`                                          |
| `source_capability` / `target_capability` | 能力级依赖（可为 NULL 表示 agent 级依赖）                        |

**ID 前缀 `adp_`**，与部署的 `dep_` 区分（C-61）。

### 4.13 配置项 `agent_config_items`

6 层作用域（C-26）：`platform` / `tenant` / `project` / `environment` / `deployment` / `instance`。
合并规则见 [secrets-config](../security/secrets-config.md)。

### 4.14 调用记录 `call_records`

每次调用（含 debug）都写一行。关键字段：

| 字段                        | 用途                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------- |
| `version_id` / `hit_weight` | 灰度命中分析（C-22）                                                                    |
| `tenant_id`                 | 多租户聚合                                                                              |
| `call_kind`                 | `invoke` / `stream` / `async` / `debug` / `orchestration`；**debug 不计入 SLA**（C-60） |
| `result`                    | `success` / `biz_error` / `timeout` / `rejected` / `adapter_error` / `platform_error`   |
| `biz_code`                  | 业务错误码（非平台错误码）                                                              |

### 4.15 异步任务 `tasks`

见 [状态机 §8](./state-machines.md#8-任务状态机tasksstatus)。**结果 > 256KB 外置**（C-56）。

### 4.16 事件总线 `event_outbox`

at-least-once 投递 + 消费端幂等（C-58）。字段含 `dedupe_key UNIQUE` / `attempts` /
`next_retry_at` / `dead_lettered_at`。

### 4.17 告警 `alert_rules` / `alerts`

两个独立实体，**ID 前缀区分**（C-24）：`alr_` = 规则，`alt_` = 实例。
`alerts` 通过 `rule_id` 引用 `alert_rules`，级联删除。

### 4.18 编排 `orchestrations` / `orchestration_executions`

| 字段                                          | 含义                                                                 |
| --------------------------------------------- | -------------------------------------------------------------------- |
| `dsl`                                         | JSONB，编排定义。**真源**（同 Manifest 策略：可从 DSL 重建派生状态） |
| `temporal_workflow_id` / `temporal_run_id`    | Temporal 侧标识（C-23）                                              |
| `last_execution_id` / `last_execution_status` | 最近一次的执行镜像                                                   |

**平台只负责 DSL 的定义、校验与执行态展示**（ADR-0004）。实际执行由 Temporal 承载。

### 4.19 幂等记录 `idempotency_records`（C-72）

**为什么需要**：客户端可以用 `Idempotency-Key` 头声明"这次请求重试时不要重复执行副作用"。
平台必须记住"这个键之前绑定了哪个请求体、第一次的结果是什么"，否则无法区分
"重试"与"用同一个键发了个不同的请求"（后者要报 `10010`）。

| 字段              | 含义                                                                  |
| ----------------- | --------------------------------------------------------------------- |
| `idempotency_key` | 客户端提供的幂等键（`Idempotency-Key` 头，≤ 128 字符）                |
| `request_hash`    | `SHA-256(canonical_json(请求体))`——用来判断"是不是同一个请求"         |
| `response_status` | 首次响应的 HTTP 状态                                                  |
| `response_data`   | 首次响应的 `data`。**剔除凭证明文**——明文只下发一次，重放也不重复下发 |
| `expires_at`      | 幂等窗口到期（默认 24 小时），过期记录由清理作业回收                  |

**不变量**：

- 唯一键是 `(tenant_id, project_id, idempotency_key)`——不同租户 / 不同项目可以用同一个键。
- `response_data` 里**永远不含**任何凭证明文（SM-93 / SM-94 同源约束）。
- 幂等记录**不是**业务事实：它可以在窗口过期后被清理，清理不影响任何业务对象的生命周期。

---

## 5. 基数

| 关系                    | 基数          | 说明                         |
| ----------------------- | ------------- | ---------------------------- |
| 租户 → 项目             | 1:N           |                              |
| 租户 → 智能体           | 1:N           | 智能体是租户级资产（C-06）   |
| 项目 → 环境             | 1:N           | 每个项目至少 4 个内置环境    |
| 项目 → 成员             | 1:N           |                              |
| 智能体 → 版本           | 1:N           | 版本不可变                   |
| 智能体 → 部署           | 1:N           | 跨项目                       |
| 环境 → 部署             | 1:N           |                              |
| 版本 → 部署             | 1:N           | 同版本可在多个环境部署       |
| 部署 → 实例             | **1:N**       | HA 多副本                    |
| 实例 → 健康证据         | 1:N           | 证据追加写，按时间保留窗口   |
| 能力 → 部署             | N:M（经版本） |                              |
| 智能体 ↔ 智能体（依赖） | N:M           | 自关联，`agent_dependencies` |
| 告警规则 → 告警实例     | 1:N           |                              |
| 编排 → 执行             | 1:N           |                              |

---

## 6. 不变量

| 编号 | 不变量                                                                | 强制位置                                 |
| ---- | --------------------------------------------------------------------- | ---------------------------------------- |
| I-1  | `agent_deployments` 期望态只有 6 个合法值                             | DDL CHECK                                |
| I-2  | `agent_instances.health_status` 只有 5 个合法值                       | DDL CHECK                                |
| I-3  | 智能体名在租户内唯一（大小写不敏感）                                  | `uq_agents_tenant_name`                  |
| I-4  | 项目名在租户内唯一（大小写不敏感）                                    | `uq_projects_tenant_name`                |
| I-5  | 同 `(tenant, project, env, agent, version)` 只能有一条非 deleted 部署 | `uq_agent_deployments_active`            |
| I-6  | 所有业务表带 `tenant_id` 且启用 RLS                                   | DDL RLS 段 + `visor_app` 角色            |
| I-7  | 版本不可变                                                            | 应用层：只允许 INSERT 新版本 + 改 status |
| I-8  | `capabilities` 表内容可由 `manifest` 完全重建                         | 同事务重建，标注可重建                   |
| I-9  | 路由候选集合只含 `status = 'enabled'`                                 | 应用层 + `idx_agent_deployments_route`   |
| I-10 | 平台自身不注册为智能体                                                | ADR-0014                                 |

---

## 7. 聚合之间的一致性

跨聚合的写入**不走分布式事务**，靠 outbox + 幂等消费：

```mermaid
sequenceDiagram
    participant API as 平台 API
    participant DB as PostgreSQL
    participant OB as event_outbox
    participant BUS as 事件总线
    participant C as 消费者（控制台/告警/审计）

    API->>DB: BEGIN
    API->>DB: UPDATE agent_deployments SET status='enabled'
    API->>DB: INSERT INTO audit_events (...)
    API->>OB: INSERT INTO event_outbox (dedupe_key, payload)
    API->>DB: COMMIT

    Note over OB: 独立发布器轮询未投递事件
    OB->>BUS: 发布（at-least-once）
    BUS->>C: 投递（可能重复）
    C->>C: 按 event_id 幂等去重后处理
```

**规则**：

- 业务写入与 outbox 写入**必须在同一事务**。
- 消费者**必须**按 `event_id` / `dedupe_key` 幂等。
- 投递语义是 **at-least-once**，不保证 exactly-once。
- 死信（`dead_lettered_at` 非空）必须有人处理，见 [runbooks](../engineering/runbooks/troubleshooting.md)。
