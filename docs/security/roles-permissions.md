# 角色与权限

> 6 个项目角色、**全量权限点**、**每个 action 一行的全量权限矩阵**与 invoker 数据范围的唯一真源。

**真源状态**：本文档是「角色 → 权限点」映射与「权限点 → action」矩阵的唯一真源；接口路径引用 [openapi.yaml](../contracts/openapi.yaml)，错误码引用 [error-codes.yaml](../contracts/error-codes.yaml)。C-44 裁决要求权限矩阵**全量重画、每个 action 一行**，本表即该重画结果。

## 相关

- [认证与安全](./auth-security.md) —— 5 类认证主体、认证流水线
- [限流与配额](./rate-quota.md) —— `40004` 与 `40007` 的边界
- [多租户隔离](../domain/tenancy-isolation.md) —— `ctx` 构造、数据范围过滤
- [审计事件](../platform/audit-events.md) —— 授权失败与越权尝试的审计动作
- [术语表](../glossary.md) —— 角色枚举的唯一真源
- [OpenAPI 契约](../contracts/openapi.yaml) —— operation 清单（65 个）

---

## 1. 角色

角色是**项目级**的，存于 `project_members.role`，取值闭集 6 个（DDL `CHECK` 约束）。

| 角色            | 定位       | 一句话职责                                                 |
| --------------- | ---------- | ---------------------------------------------------------- |
| `project_owner` | 项目所有者 | 项目最终责任人，拥有全部权限，含项目删除                   |
| `project_admin` | 项目管理员 | 管理成员、环境、告警规则与全部智能体资产，唯独不能删除项目 |
| `developer`     | 开发者     | 构建与发布智能体、版本、配置与编排，并发起调用             |
| `operator`      | 运维       | 值守运行中的系统：启停部署、处理告警、看指标日志与审计     |
| `invoker`       | 调用方     | 只能发起调用，且**只能看自己的**调用记录与任务             |
| `viewer`        | 只读观察者 | 只读项目内的拓扑、概览、编排与告警，不写任何东西           |

> **规则 RP-01**：角色取值的唯一真源是 [glossary.md](../glossary.md) §5 与 DDL `project_members.role` 的 `CHECK` 约束。新增角色必须同时改这两处 + 本文档 + `MemberUpsert` 的 `enum`。
>
> **规则 RP-02**：角色**只在项目内生效**。同一用户在 A 项目是 `developer`、在 B 项目可以是 `viewer`。判定必须带 `project_id`。

---

## 2. 全量权限点表

权限点命名规则：`<资源>:<动作>`，全小写，冒号分隔。动作部分允许下划线（如 `agent:version_create`）。

### 2.1 项目 / 环境 / 成员

| 权限点                  | 含义                                | 判定要点                                |
| ----------------------- | ----------------------------------- | --------------------------------------- |
| `project:create`        | 在租户下创建项目                    | 目标租户 = `ctx.tenantId`               |
| `project:read`          | 读项目详情 / 列表                   | 列表只返回本人为成员的项目              |
| `project:update`        | 改项目定义                          | 不含成员角色变更                        |
| `project:delete`        | 软删除项目                          | 仅 `project_owner`                      |
| `project:overview_read` | 读项目概览                          | 派生汇总，不含敏感明细                  |
| `env:read`              | 读环境列表 / 详情                   | —                                       |
| `env:create`            | 创建环境                            | 项目创建时自动建 dev/test/staging/prod  |
| `env:update`            | 改环境（`display_name` / `config`） | —                                       |
| `env:delete`            | 删环境                              | 环境内有 `enabled` 部署时返回 `20012`   |
| `member:read`           | 读成员与角色                        | 返回 `user_id`（OIDC `sub`）与 `role`   |
| `member:write`          | 添加 / 更新成员角色                 | 目标角色不得高于操作者自身角色（RP-10） |
| `member:delete`         | 移除成员                            | 移除最后一个 `project_owner` 时拒绝     |

> **`project:create` / `project:read` 覆盖两类端点**：带 `project_id` 的项目内端点，
> 以及**租户作用域**端点（`POST /v1/projects` / `GET /v1/projects`）。
> 后者的判定规则见 [RP-15](#51-判定流程)。

### 2.2 智能体与版本

| 权限点                    | 含义                                         | 判定要点                                                                               |
| ------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------- |
| `agent:register`          | 注册智能体                                   | 幂等按 `manifest_hash` 裁决（C-16）                                                    |
| `agent:validate`          | 仅校验 Manifest，不落库                      | 纯只读，**不写审计**（A-13）                                                           |
| `agent:read`              | 读智能体定义 / 列表                          | 列表只返回当前项目**已部署**的智能体                                                   |
| `agent:update`            | 改智能体定义                                 | 不含版本                                                                               |
| `agent:delete`            | 软删除目录对象                               | 引用它的部署一并置 `deprecated`                                                        |
| `agent:version_read`      | 读版本列表 / 详情                            | 详情含 `manifest` 与 `capabilities`                                                    |
| `agent:version_create`    | 新增版本                                     | 破坏性变更（删必填 / 改类型）需 `allow_breaking=true` **且**具备管理员角色             |
| `agent:version_deprecate` | 废弃版本                                     | `active → deprecated`；`deprecated` 仍可调用并返回告警头                               |
| `agent:enable`            | 启用部署                                     | 期望态 `draft/registering/disabled → enabled`                                          |
| `agent:disable`           | 禁用部署                                     | 期望态 `enabled → disabled`；调用返回 `20014`                                          |
| `agent:offline`           | 主动下线                                     | 期望态不变；置位实例状态位 `manually_offlined`，**不写证据行**（C-84）                 |
| `agent:online`            | 重新上线                                     | 期望态不变；清除 `manually_offlined` 标记，观测态由下一次裁决重算（C-84 / I-22）       |
| `deployment:update`       | 改部署参数（灰度权重 / 展示名 / 部署层配置） | 权重调整**立即生效**；不改期望态；见 [生命周期 §4.3](../domain/lifecycle-and-drift.md) |

### 2.3 凭证

| 权限点                        | 含义           | 判定要点                                                          |
| ----------------------------- | -------------- | ----------------------------------------------------------------- |
| `credential:read`             | 读凭证列表     | 只返回 `key_prefix`，永不返回明文或哈希                           |
| `credential:create`           | 新建凭证       | `direction ∈ {inbound, outbound}`；明文仅本次返回                 |
| `credential:rotate`           | 轮换凭证       | **入向**：旧凭证进入双活窗口（2 × 心跳间隔）；**出向**：立即作废  |
| `credential:revoke`           | 吊销凭证       | 立即失效，用于泄漏应急                                            |
| `bootstrap_credential:read`   | 读自举凭证列表 | 只返回 `key_prefix`；列表按**租户**返回（AS-29）                  |
| `bootstrap_credential:create` | 签发自举凭证   | **仅 `project_owner`**；明文仅本次返回；有效期服务端定死（AS-30） |
| `bootstrap_credential:revoke` | 吊销自举凭证   | 立即生效；**不**连带吊销已签发的 Agent Key（AS-32）               |

> **规则 RP-14**：三个 `bootstrap_credential:*` 权限点**只授予 `project_owner`**——
> `project_admin` **不具备**。理由：签发出去的是一把**租户级**、可复制、可转交给他人
> 乃至流水线的长期共享秘密，其授权面**大于**"在本项目里注册智能体"
> （后者 `developer` 就有）。签发是"把租户的一把钥匙交出去"，因此要求
> **项目最终责任人**签发（AS-29）。
>
> 这三个权限点**不覆盖**智能体级凭证——那四个仍走 `credential:*`，
> 持有者是 `project_owner` + `project_admin`。两者不重叠、也不互相替代。

### 2.4 调用与任务

| 权限点                | 含义         | 判定要点                                                                |
| --------------------- | ------------ | ----------------------------------------------------------------------- |
| `agent:invoke`        | 同步调用能力 | 写 `call_records.caller_id = ctx.subject`                               |
| `agent:invoke_stream` | 流式调用     | SSE 事件序列固定 `start → (delta\|ping)* → end\|error`                  |
| `agent:debug`         | 调试调用     | **仅 dev / test**，其他环境返回 `40005`；`call_kind='debug'` 不计入 SLA |
| `task:read`           | 读异步任务   | `invoker` 强制 `caller_id` 过滤（C-45）                                 |
| `task:cancel`         | 取消异步任务 | 幂等；取消失败仅置 `cancel_failed` 并告警                               |

### 2.5 观测

| 权限点              | 含义           | 判定要点                                                              |
| ------------------- | -------------- | --------------------------------------------------------------------- |
| `agent:metric_read` | 读智能体指标   | 走 `metric_query` 服务，强制注入 tenant 过滤（C-30）                  |
| `agent:log_read`    | 读智能体日志   | 返回内容已按脱敏规则处理（O-29）；租户边界由服务端注入（O-35 / O-37） |
| `call:read`         | 读调用记录列表 | `invoker` 强制 `caller_id = ctx.subject`（C-45）                      |
| `call:trace_read`   | 读调用链详情   | 从 `trace_id` 反查 `project_id` 后校验                                |
| `topology:read`     | 读拓扑图数据   | 节点/边类型闭集见 OpenAPI                                             |

### 2.6 告警 / 审计 / 配置 / 事件 / 编排

| 权限点                         | 含义                       | 判定要点                                                              |
| ------------------------------ | -------------------------- | --------------------------------------------------------------------- |
| `alert_rule:read`              | 读告警规则列表             | —                                                                     |
| `alert_rule:write`             | 创建 / 更新告警规则        | `expr` 由平台按 `metric` 预置，用户不可自定义（C-29）                 |
| `alert_rule:delete`            | 删除告警规则               | —                                                                     |
| `alert:read`                   | 读告警实例列表             | —                                                                     |
| `alert:ack`                    | 确认告警                   | 写 `alerts.ack_by` / `ack_at`                                         |
| `audit:read`                   | 读审计事件                 | 仅 owner / admin / operator（OpenAPI 描述明确）                       |
| `config:read`                  | 读合并后配置               | 支持 `If-None-Match`，未变更返回 304                                  |
| `config:write`                 | 写配置项                   | `PUT` 写**部署层**配置项                                              |
| `event:stream`                 | 订阅实时事件流（SSE）      | 支持 `Last-Event-ID` 断线续传                                         |
| `orchestration:read`           | 读编排列表 / 详情          | —                                                                     |
| `orchestration:write`          | 创建 / 更新编排            | 名称+版本在 `(tenant, project, env)` 内唯一                           |
| `orchestration:validate`       | 校验编排 DSL               | 纯只读，不写审计（A-13）                                              |
| `orchestration:run`            | 提交编排执行               | 向 Temporal 提交 workflow，返回 `{workflow_id, run_id, execution_id}` |
| `orchestration:execution_read` | 读编排执行记录与执行态镜像 | 只读镜像，不是执行本身                                                |

> **规则 RP-03**：智能体主体（`agent` / `agent-bootstrap` / `internal` / `platform→agent`）**不参与 RBAC**。它们的授权完全由凭据形态决定（key 绑定哪个智能体、bootstrap 绑定哪个租户），不存在"角色"。见 [auth-security.md §1](./auth-security.md)。

---

## 3. 全量权限矩阵（每个 action 一行）

覆盖 OpenAPI 全部 **65 个 operation**。**允许的角色**列中：

- `—` 表示该 operation **不经过 RBAC**，由凭据本身定权（主体固定）。
- 其余为角色闭集。

### 3.1 项目 / 环境 / 成员（12 个 operation）

| #   | operationId         | METHOD + 路径                                 | 所需权限点       | 允许的角色                       | 数据范围 / 附加约束                                                                                                                 |
| --- | ------------------- | --------------------------------------------- | ---------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `createProject`     | `POST /v1/projects`                           | `project:create` | `project_owner`, `project_admin` | **租户作用域**（RP-15）：角色取租户内并集，租户零项目时自举放行；新项目 `owner_id` = `ctx.subject`；自动建 4 个内置环境             |
| 2   | `listProjects`      | `GET /v1/projects`                            | `project:read`   | 全部 6 角色                      | **租户作用域**（RP-15）；仅返回本人为成员的项目                                                                                     |
| 3   | `getProject`        | `GET /v1/projects/{project_id}`               | `project:read`   | 全部 6 角色                      | `project_members` 命中                                                                                                              |
| 4   | `updateProject`     | `PATCH /v1/projects/{project_id}`             | `project:update` | `project_owner`, `project_admin` | 写审计 `project.update`                                                                                                             |
| 5   | `deleteProject`     | `DELETE /v1/projects/{project_id}`            | `project:delete` | `project_owner`                  | 软删除；写审计 `project.delete`                                                                                                     |
| 6   | `listEnvironments`  | `GET /v1/projects/{project_id}/environments`  | `env:read`       | 全部 6 角色                      | —                                                                                                                                   |
| 7   | `createEnvironment` | `POST /v1/projects/{project_id}/environments` | `env:create`     | `project_owner`, `project_admin` | 名称 `^[a-z][a-z0-9_-]{1,31}$`，项目内唯一                                                                                          |
| 8   | `updateEnvironment` | `PATCH .../environments/{env_id}`             | `env:update`     | `project_owner`, `project_admin` | 写审计 `environment.update`                                                                                                         |
| 9   | `deleteEnvironment` | `DELETE .../environments/{env_id}`            | `env:delete`     | `project_owner`, `project_admin` | 物理删除（无 `deleted_at`）；有部署 / 调用记录 / 编排引用 → `20012`                                                                 |
| 10  | `listMembers`       | `GET /v1/projects/{project_id}/members`       | `member:read`    | `project_owner`, `project_admin` | 返回 `user_id`（OIDC `sub`）+ `role`                                                                                                |
| 11  | `upsertMember`      | `PUT .../members/{user_id}`                   | `member:write`   | `project_owner`, `project_admin` | 目标角色不得高于操作者（RP-10）；不得授予 `project_owner`；降级最后一个 owner → `10005`；写审计 `member.add` / `member.role_change` |
| 12  | `removeMember`      | `DELETE .../members/{user_id}`                | `member:delete`  | `project_owner`, `project_admin` | 移除最后一个 owner → `10005`；写审计 `member.remove`                                                                                |

### 3.2 注册与生命周期（17 个 operation）

| #   | operationId             | METHOD + 路径                                  | 所需权限点                | 允许的角色                                    | 数据范围 / 附加约束                                                                |
| --- | ----------------------- | ---------------------------------------------- | ------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------- |
| 13  | `registerAgent`         | `POST .../agents/register`                     | `agent:register`          | `project_owner`, `project_admin`, `developer` | 主体亦可为 `agent-bootstrap`；平台生成出向凭证，明文仅本次返回                     |
| 14  | `validateManifest`      | `POST .../agents/validate`                     | `agent:validate`          | `project_owner`, `project_admin`, `developer` | 主体亦可为 `agent-bootstrap`；不落库、不写审计                                     |
| 15  | `listProjectAgents`     | `GET .../agents`                               | `agent:read`              | 全部 6 角色                                   | 仅返回当前项目**已部署**的智能体                                                   |
| 16  | `getAgent`              | `GET .../agents/{agent_id}`                    | `agent:read`              | 全部 6 角色                                   | —                                                                                  |
| 17  | `updateAgent`           | `PATCH .../agents/{agent_id}`                  | `agent:update`            | `project_owner`, `project_admin`, `developer` | 写审计 `agent.update`                                                              |
| 18  | `deleteAgent`           | `DELETE .../agents/{agent_id}`                 | `agent:delete`            | `project_owner`, `project_admin`              | 软删除；引用它的部署一并 `deprecated`                                              |
| 19  | `listAgentVersions`     | `GET .../agents/{agent_id}/versions`           | `agent:version_read`      | 全部 6 角色                                   | —                                                                                  |
| 20  | `createAgentVersion`    | `POST .../agents/{agent_id}/versions`          | `agent:version_create`    | `project_owner`, `project_admin`, `developer` | 破坏性变更需 `allow_breaking=true` **且**角色为 owner/admin                        |
| 21  | `getAgentVersion`       | `GET .../versions/{version_id}`                | `agent:version_read`      | 全部 6 角色                                   | 详情含 `manifest` 与 `capabilities`                                                |
| 22  | `deprecateAgentVersion` | `POST .../versions/{version_id}/deprecate`     | `agent:version_deprecate` | `project_owner`, `project_admin`, `developer` | 写审计 `agent_version.deprecate`                                                   |
| 23  | `enableDeployment`      | `POST .../deployments/{deployment_id}/enable`  | `agent:enable`            | `project_owner`, `project_admin`, `operator`  | **部署级**期望态迁移；幂等命中 `changed=false`；非法迁移 → `20012`                 |
| 24  | `disableDeployment`     | `POST .../deployments/{deployment_id}/disable` | `agent:disable`           | `project_owner`, `project_admin`, `operator`  | **部署级**期望态迁移；写审计 `deployment.disable`                                  |
| 25  | `offlineAgent`          | `POST .../agents/{agent_id}/offline`           | `agent:offline`           | `project_owner`, `project_admin`, `operator`  | 期望态不变，仅置位人工下线标记 `manually_offlined`（C-84）；写审计 `agent.offline` |
| 26  | `onlineAgent`           | `POST .../agents/{agent_id}/online`            | `agent:online`            | `project_owner`, `project_admin`, `operator`  | 期望态不变，仅清除人工下线标记 `manually_offlined`（C-84）；写审计 `agent.online`  |
| 27  | `updateDeployment`      | `PATCH .../deployments/{deployment_id}`        | `deployment:update`       | `project_owner`, `project_admin`, `operator`  | 灰度权重调整**立即生效**；不改期望态；写审计 `deployment.update`                   |
| 28  | `heartbeat`             | `POST /v1/agents/{agent_id}/heartbeat`         | —                         | —                                             | 主体 = `agent`；**以 key 反查的 agent_id 为准**，不一致 → `40009`                  |
| 29  | `reportStatus`          | `POST /v1/agents/{agent_id}/status`            | —                         | —                                             | 主体 = `agent`；同 28                                                              |

### 3.3 凭证与自举凭证（7 个 operation）

| #   | operationId                 | METHOD + 路径                                | 所需权限点                    | 允许的角色                       | 数据范围 / 附加约束                                                                                     |
| --- | --------------------------- | -------------------------------------------- | ----------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 30  | `listCredentials`           | `GET .../credentials`                        | `credential:read`             | `project_owner`, `project_admin` | 只返回 `key_prefix`                                                                                     |
| 31  | `createCredential`          | `POST .../credentials`                       | `credential:create`           | `project_owner`, `project_admin` | 明文仅本次返回；写审计 `credential.create`（不含明文）；出向托管形态（带 `secret_ref`）响应**无** `key` |
| 32  | `rotateCredential`          | `POST .../credentials/{cred_id}/rotate`      | `credential:rotate`           | `project_owner`, `project_admin` | 入向双活窗口 = 2 × 心跳间隔；**出向无窗口、立即作废**；写审计 `credential.rotate`                       |
| 33  | `revokeCredential`          | `DELETE .../credentials/{cred_id}`           | `credential:revoke`           | `project_owner`, `project_admin` | 立即失效；写审计 `credential.revoke`                                                                    |
| 34  | `createBootstrapCredential` | `POST .../bootstrap-credentials`             | `bootstrap_credential:create` | `project_owner`                  | 明文仅本次返回；有效期服务端定死（AS-30）；写审计 `credential.create`（`credential_type='bootstrap'`）  |
| 35  | `listBootstrapCredentials`  | `GET .../bootstrap-credentials`              | `bootstrap_credential:read`   | `project_owner`                  | 只返回 `key_prefix`；列表按**租户**返回（AS-29）                                                        |
| 36  | `revokeBootstrapCredential` | `DELETE .../bootstrap-credentials/{cred_id}` | `bootstrap_credential:revoke` | `project_owner`                  | 立即失效；不连带吊销已签发的 Agent Key（AS-32）                                                         |

### 3.4 调用与任务（5 个 operation）

| #   | operationId         | METHOD + 路径                              | 所需权限点            | 允许的角色                                                           | 数据范围 / 附加约束                                                                                                                             |
| --- | ------------------- | ------------------------------------------ | --------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 37  | `invokeAgent`       | `POST .../agents/{agent_id}/invoke`        | `agent:invoke`        | `project_owner`, `project_admin`, `developer`, `operator`, `invoker` | `call_records.caller_id = ctx.subject`                                                                                                          |
| 38  | `invokeAgentStream` | `POST .../agents/{agent_id}/invoke/stream` | `agent:invoke_stream` | `project_owner`, `project_admin`, `developer`, `operator`, `invoker` | 同 34；每个 SSE 事件带 `trace_id` + `span_id`                                                                                                   |
| 39  | `debugAgent`        | `POST .../agents/{agent_id}/debug`         | `agent:debug`         | `project_owner`, `project_admin`, `developer`                        | **仅 dev / test**，其他环境 → `40005`（`details.environment` 必填）；`call_kind='debug'` 不计入 SLA；闸门与入参约束见 **RP-16 / AI-26 ~ AI-28** |
| 40  | `getTask`           | `GET /v1/tasks/{task_id}`                  | `task:read`           | `project_owner`, `project_admin`, `developer`, `operator`, `invoker` | 反查 `project_id` 后校验；`invoker` 强制 `caller_id` 过滤                                                                                       |
| 41  | `cancelTask`        | `POST /v1/tasks/{task_id}/cancel`          | `task:cancel`         | `project_owner`, `project_admin`, `developer`, `operator`            | 幂等；失败仅置 `cancel_failed`                                                                                                                  |

### 3.5 观测（6 个 operation）

| #   | operationId          | METHOD + 路径                            | 所需权限点              | 允许的角色                                                           | 数据范围 / 附加约束                                                                |
| --- | -------------------- | ---------------------------------------- | ----------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 42  | `getAgentMetrics`    | `GET .../agents/{agent_id}/metrics`      | `agent:metric_read`     | `project_owner`, `project_admin`, `developer`, `operator`            | 强制注入 tenant 过滤；不直暴露 Prometheus                                          |
| 43  | `getAgentLogs`       | `GET .../agents/{agent_id}/logs`         | `agent:log_read`        | `project_owner`, `project_admin`, `operator`                         | 返回内容已脱敏（[data-retention-and-masking.md](./data-retention-and-masking.md)） |
| 44  | `listCalls`          | `GET /v1/projects/{project_id}/calls`    | `call:read`             | `project_owner`, `project_admin`, `developer`, `operator`, `invoker` | **`invoker` 强制 `caller_id = ctx.subject`**（C-45）                               |
| 45  | `getCallTrace`       | `GET /v1/calls/{trace_id}`               | `call:trace_read`       | `project_owner`, `project_admin`, `developer`, `operator`            | 从 `trace_id` 反查 `project_id` 后校验                                             |
| 46  | `getTopology`        | `GET /v1/projects/{project_id}/topology` | `topology:read`         | 全部 6 角色                                                          | —                                                                                  |
| 47  | `getProjectOverview` | `GET /v1/projects/{project_id}/overview` | `project:overview_read` | 全部 6 角色                                                          | 派生汇总                                                                           |

### 3.6 告警 / 审计（7 个 operation）

| #   | operationId       | METHOD + 路径                      | 所需权限点          | 允许的角色                                             | 数据范围 / 附加约束                          |
| --- | ----------------- | ---------------------------------- | ------------------- | ------------------------------------------------------ | -------------------------------------------- |
| 48  | `listAlertRules`  | `GET .../alert-rules`              | `alert_rule:read`   | `project_owner`, `project_admin`, `operator`           | —                                            |
| 49  | `createAlertRule` | `POST .../alert-rules`             | `alert_rule:write`  | `project_owner`, `project_admin`, `operator`           | `expr` 平台预置（C-29）                      |
| 50  | `updateAlertRule` | `PATCH .../alert-rules/{rule_id}`  | `alert_rule:write`  | `project_owner`, `project_admin`, `operator`           | 同 46                                        |
| 51  | `deleteAlertRule` | `DELETE .../alert-rules/{rule_id}` | `alert_rule:delete` | `project_owner`, `project_admin`                       | 写审计 `alert_rule.delete`                   |
| 52  | `listAlerts`      | `GET .../alerts`                   | `alert:read`        | `project_owner`, `project_admin`, `operator`, `viewer` | —                                            |
| 53  | `ackAlert`        | `POST /v1/alerts/{alert_id}/ack`   | `alert:ack`         | `project_owner`, `project_admin`, `operator`           | 反查 `project_id` 后校验；写审计 `alert.ack` |
| 54  | `listAuditEvents` | `GET .../audit-events`             | `audit:read`        | `project_owner`, `project_admin`, `operator`           | 仅三者可见（OpenAPI 描述明确）               |

### 3.7 配置 / 事件（4 个 operation）

| #   | operationId        | METHOD + 路径                       | 所需权限点     | 允许的角色                                                          | 数据范围 / 附加约束                                               |
| --- | ------------------ | ----------------------------------- | -------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 55  | `getAgentConfig`   | `GET /v1/agents/{agent_id}/config`  | `config:read`  | `project_owner`, `project_admin`, `developer`, `operator`           | 主体亦可为 `agent`（以 key 反查 agent_id）；返回合并结果 + `ETag` |
| 56  | `putAgentConfig`   | `PUT /v1/agents/{agent_id}/config`  | `config:write` | `project_owner`, `project_admin`, `developer`                       | 写**部署层**配置项；写审计 `config.update`                        |
| 57  | `reportAgentEvent` | `POST /v1/agents/{agent_id}/events` | —              | —                                                                   | 主体 = `agent`；以 key 反查的 agent_id 为准                       |
| 58  | `streamEvents`     | `GET .../events/stream`             | `event:stream` | `project_owner`, `project_admin`, `developer`, `operator`, `viewer` | SSE 兜底通道；支持 `Last-Event-ID`                                |

### 3.8 编排（7 个 operation）

| #   | operationId                   | METHOD + 路径                                | 所需权限点                     | 允许的角色                                                | 数据范围 / 附加约束                                   |
| --- | ----------------------------- | -------------------------------------------- | ------------------------------ | --------------------------------------------------------- | ----------------------------------------------------- |
| 59  | `listOrchestrations`          | `GET .../orchestrations`                     | `orchestration:read`           | 全部 6 角色                                               | —                                                     |
| 60  | `createOrchestration`         | `POST .../orchestrations`                    | `orchestration:write`          | `project_owner`, `project_admin`, `developer`             | 写审计 `orchestration.create`                         |
| 61  | `getOrchestration`            | `GET .../orchestrations/{orc_id}`            | `orchestration:read`           | 全部 6 角色                                               | —                                                     |
| 62  | `updateOrchestration`         | `PATCH .../orchestrations/{orc_id}`          | `orchestration:write`          | `project_owner`, `project_admin`, `developer`             | 写审计 `orchestration.update`                         |
| 63  | `validateOrchestration`       | `POST .../orchestrations/{orc_id}/validate`  | `orchestration:validate`       | `project_owner`, `project_admin`, `developer`             | 纯只读，不写审计（A-13）                              |
| 64  | `runOrchestration`            | `POST .../orchestrations/{orc_id}/run`       | `orchestration:run`            | `project_owner`, `project_admin`, `developer`, `operator` | 向 Temporal 提交 workflow；写审计 `orchestration.run` |
| 65  | `listOrchestrationExecutions` | `GET .../orchestrations/{orc_id}/executions` | `orchestration:execution_read` | 全部 6 角色                                               | 只读执行态镜像                                        |

> **规则 RP-04**：矩阵行数 = OpenAPI operation 数 = **65**。CI 可比对 `openapi.yaml` 的 operation 数量与本表行数，二者不等即失败。
>
> **规则 RP-05**：`viewer` 在本矩阵中**不出现于任何写操作**。它只出现在读操作行。

---

## 4. invoker 数据范围（C-45）

`invoker` 是唯一一个**带数据范围约束**的角色。它不只是"能看调用记录"，而是"只能看**自己发起**的调用记录"。

### 4.1 强制过滤规则

| 数据           | 附加过滤条件                                | 实现位置                  |
| -------------- | ------------------------------------------- | ------------------------- |
| `call_records` | `caller_id = ctx.subject`                   | `listCalls` 的 WHERE 条件 |
| `tasks`        | 所属 `call_records.caller_id = ctx.subject` | `getTask` 反查后校验      |

> **规则 RP-06**（数据范围）：`invoker` 的 `call:read` 与 `task:read` 强制附加 `caller_id = ctx.subject`。该过滤**在服务端强制**，不接受客户端传入的 `caller_id` 参数覆盖。
>
> **规则 RP-06a**（角色叠加时取**收紧**的一侧）：角色是**可叠加**的（§5.1 Step 1），"同时是 `developer` 和 `invoker`"是有意义的组合。此时**只要角色集合里含 `invoker`，就强制** `caller_id = ctx.subject`——
> 即选 **fail-closed** 那一侧，不因为"还持有权限更高的角色"而放宽。
>
> 理由：数据范围是**读取限制**，放宽它的代价（泄露别人的调用流水）远大于收紧它的代价
> （管理者想看全量时，改用一个不带 `invoker` 的账号即可）。
>
> 实现落点：`ListCallsUseCase` 的 `applyCallerScope`（`apps/api/src/application/observability/call-query.usecase.ts`）。
>
> **规则 RP-07**：`invoker` **没有** `call:trace_read` 权限点。链路详情可能包含其他主体的调用片段，不通过 `caller_id` 过滤即越权。
>
> **规则 RP-08**：过滤条件必须作为**附加条件与项目过滤并存**（`AND`），不得替换：

```sql
-- listCalls（invoker 场景）
SELECT * FROM call_records
 WHERE tenant_id = $1            -- RLS / 应用层租户条件
   AND project_id = $2           -- 项目边界
   AND caller_id = $3            -- invoker 数据范围（C-45）
 ORDER BY started_at DESC;
```

> **规则 RP-09**：非 `invoker` 角色不受此过滤约束——`operator` 与 `developer` 能看项目内全部调用记录，这是排障需要。

### 4.2 成员角色提升的限制

> **规则 RP-10**：`member:write` 只能把成员设为**不高于操作者自身**的角色。角色等级序（从高到低）：
>
> `project_owner` > `project_admin` > `developer` > `operator` > `invoker` > `viewer`
>
> `project_admin` **不能**把自己提升为 `project_owner`，也不能把他人提升为 `project_owner`。唯一的 `project_owner` 变更路径是平台运营通道（`internal` 主体 + 全量审计）。
>
> **补充（`project_owner` 是 `member:write` 的绝对禁区）**：**任何**角色——包括操作者
> 自己就是 `project_owner`——都不能经 `member:write` 把成员设为 `project_owner`。
> 也就是说 `member:write` 的可授予角色只有 5 个（`project_admin` / `developer` /
> `operator` / `invoker` / `viewer`）。想**授予** `project_owner`，只有平台运营通道一条路。
>
> **降级方向不受这条限制**：把已有的 `project_owner` 降成 `project_admin` 之类是**允许**的
> （这是 owner 的主动移交）。唯一的硬约束是**不变量**「项目至少留一个 owner」：
> 降级**最后一个** owner → `10005 CONFLICT`；经 `member:delete` 移除**最后一个** owner
> → 同样 `10005`。

### 4.3 调试端点的专属约束（RP-16）

> **规则 RP-16**：`debugAgent`（`agent:debug`）在 RBAC 之外**另有一道环境闸门**——
> 调试只允许落在 `dev` / `test` 环境，其他环境 → `40005 ENV_FORBIDDEN`
> （HTTP **403**，`details.environment` 必填）。
>
> ① **闸门落在「选路之后、调用之前」**：环境是**选路**才知道的（同一个智能体在 dev 与
> prod 各有部署），而闸门要拦的正是「这次调试会打到哪个环境」——
> 落在用例入口（选路之前）根本拿不到环境；落在调用之后则拦不住。
> 判定用的是**这次选路选中的那一个部署**的环境，加权随机**不会**出现
> 「查的是 A 部署、实际打的是 B 部署」。
> ② **选路失败时优先返回选路错误码**（`20013` / `20014` / `30001` / `30014`）——
> 那时压根没有 environment，`40005` 不得抢先。
> ③ **闸门在 D2 / D6 之前**：被拒的调试**不消耗**智能体级速率额度、
> **不**做请求体体积检查。
> ④ **角色集合比 `agent:invoke` 更严**：`operator` / `invoker` / `viewer`
> **没有** `agent:debug`——调试能读到智能体的真实返回，不是运维值守动作。

完整裁决见 [冲突台账 C-141](../conflict-ledger.md) 与
[api-index.md §4.2](../contracts/api-index.md)（AI-26 ~ AI-28）。

---

## 5. 权限求值算法

### 5.1 判定流程

```
输入：ctx (含 subject / subjectType / roles / tenantId / projectId) + action + 目标资源

Step 0  主体类型分流
        subjectType != 'user'  → 走凭据鉴权路径，不做 RBAC（RP-03）
        subjectType == 'user'  → 进入 Step 1

Step 1  取操作者在该项目的角色集合
        SELECT role FROM project_members
         WHERE tenant_id = $1 AND project_id = $2 AND user_id = $3
        命中 0 条 → 40001 PROJECT_FORBIDDEN
        命中多条 → 取集合并（角色是可叠加的）

Step 2  查所需权限点
        权限点由「接口 → 权限点」映射表固定（本文档 §3）
        无映射的接口 → 拒绝（fail-closed），返回 50001 并告警

Step 3  角色集合是否包含该权限点
        任一角色的权限点集合包含目标权限点 → 通过
        否则 → 40004 ROLE_FORBIDDEN，details 带 required_action + role

Step 4  数据范围过滤
        invoker 且权限点 ∈ {call:read, task:read} → 追加 caller_id = ctx.subject
        角色可叠加：只要集合里含 invoker 就按调用方过滤（取收紧的一侧，RP-06a）
        其他角色 → 追加项目边界条件

Step 5  环境边界
        debug 类操作仅 dev / test → 否则 40005 ENV_FORBIDDEN

Step 6  租户边界
        资源 tenant_id != ctx.tenantId → 40003 TENANT_FORBIDDEN + 写审计
```

> **规则 RP-15**（**租户作用域端点**的授权）：A 类路径中落在**集合根**、路径里**没有**
> `project_id` 的**用户主体**端点（当前 2 个：`createProject` / `listProjects`）
> 走一套**独立**的判定：
>
> ① **`ctx.project_id` 恒为空串 `""`**——这类端点操作的**就是「租户下的项目集合本身」**，
> 既没有项目，也**反查不出**归属项目（对比 [AI-02](./../contracts/api-index.md)：
> C 类路径才能反查 `project_id`）。因此**不做** Step 1 的 `40001 PROJECT_FORBIDDEN`
> 项目边界校验——没有项目可校验。
> ② **角色集合 = 用户在本租户下**全部**项目的成员行角色**并集**。RBAC 的真源仍然是
> `project_members`（AS-11），只是判定时把租户内的多行合成一个集合；集合为**空**
> 表示"该用户在本租户内没有任何身份"。
> ③ **租户自举**：本租户下**尚无任何项目**时，`project:create` 与 `project:read`
> **不要求**角色——创建者自动成为首个项目的 `project_owner`（见 `createProject`
> 的开荒流程）。这是新租户唯一的入口，必须能走通。
> ④ 租户一旦**有了**项目，就回到常规 RBAC 判定：按 ② 的角色并集判定 `project:create`
> / `project:read`，不满足 → `40004 ROLE_FORBIDDEN`。
> ⑤ **数据范围不因自举放宽**：`listProjects` 始终只返回**当前用户作为成员**的项目；
> 租户里没有项目时返回空列表（`items` 为空 + 分页元数据），**不是**错误。
>
> 租户自举**只**放宽「有没有角色」这一步，**不放宽**租户边界（Step 6）、
> **不放宽**输入校验（CT-31），也**不放宽**「项目必须至少留一个 owner」这类不变量。

### 5.2 失败语义

| 判定失败点         | 错误码                        | HTTP | `details`                                     |
| ------------------ | ----------------------------- | ---- | --------------------------------------------- |
| Step 0（凭据问题） | `40002` / `40006` / `40008`   | 401  | 见 [auth-security.md §10](./auth-security.md) |
| Step 1             | `40001 PROJECT_FORBIDDEN`     | 403  | `project_id`                                  |
| Step 2             | `50001 INTERNAL_ERROR` + 告警 | 500  | —                                             |
| Step 3             | `40004 ROLE_FORBIDDEN`        | 403  | `required_action`（必带）、`role`             |
| Step 5             | `40005 ENV_FORBIDDEN`         | 403  | `environment`                                 |
| Step 6             | `40003 TENANT_FORBIDDEN`      | 403  | `tenant_id`                                   |

**租户作用域端点**（[RP-15](#51-判定流程)）没有 Step 1 的 `40001`——它没有项目可校验；
角色不足时直接落到 Step 3：

| 判定失败点                                 | 错误码                 | HTTP | `details`                         |
| ------------------------------------------ | ---------------------- | ---- | --------------------------------- |
| 租户作用域，角色并集为空且租户**已有**项目 | `40004 ROLE_FORBIDDEN` | 403  | `required_action`（必带）、`role` |

> **规则 RP-11**：`40004` **只**表达 RBAC 判定失败。配额超限用 `40007`（429），限流用 `10006`（429），不得复用 `40004`（C-01 裁决）。
>
> **规则 RP-12**：权限判定失败必须写审计事件 `authorization.denied`，`detail` 带 `required_permission` / `role` / `target_resource_type` / `target_resource_id` / `error_code`（[审计事件 §6](../platform/audit-events.md)）。

### 5.3 权限点映射表（接口 → 权限点）

| 权限点                         | 覆盖的 operationId                           |
| ------------------------------ | -------------------------------------------- |
| `project:create`               | `createProject`                              |
| `project:read`                 | `listProjects`, `getProject`                 |
| `project:update`               | `updateProject`                              |
| `project:delete`               | `deleteProject`                              |
| `project:overview_read`        | `getProjectOverview`                         |
| `env:read`                     | `listEnvironments`                           |
| `env:create`                   | `createEnvironment`                          |
| `env:update`                   | `updateEnvironment`                          |
| `env:delete`                   | `deleteEnvironment`                          |
| `member:read`                  | `listMembers`                                |
| `member:write`                 | `upsertMember`                               |
| `member:delete`                | `removeMember`                               |
| `agent:register`               | `registerAgent`                              |
| `agent:validate`               | `validateManifest`                           |
| `agent:read`                   | `listProjectAgents`, `getAgent`              |
| `agent:update`                 | `updateAgent`                                |
| `agent:delete`                 | `deleteAgent`                                |
| `agent:version_read`           | `listAgentVersions`, `getAgentVersion`       |
| `agent:version_create`         | `createAgentVersion`                         |
| `agent:version_deprecate`      | `deprecateAgentVersion`                      |
| `agent:enable`                 | `enableDeployment`                           |
| `agent:disable`                | `disableDeployment`                          |
| `agent:offline`                | `offlineAgent`                               |
| `agent:online`                 | `onlineAgent`                                |
| `deployment:update`            | `updateDeployment`                           |
| `credential:read`              | `listCredentials`                            |
| `credential:create`            | `createCredential`                           |
| `credential:rotate`            | `rotateCredential`                           |
| `credential:revoke`            | `revokeCredential`                           |
| `bootstrap_credential:read`    | `listBootstrapCredentials`                   |
| `bootstrap_credential:create`  | `createBootstrapCredential`                  |
| `bootstrap_credential:revoke`  | `revokeBootstrapCredential`                  |
| `agent:invoke`                 | `invokeAgent`                                |
| `agent:invoke_stream`          | `invokeAgentStream`                          |
| `agent:debug`                  | `debugAgent`                                 |
| `task:read`                    | `getTask`                                    |
| `task:cancel`                  | `cancelTask`                                 |
| `agent:metric_read`            | `getAgentMetrics`                            |
| `agent:log_read`               | `getAgentLogs`                               |
| `call:read`                    | `listCalls`                                  |
| `call:trace_read`              | `getCallTrace`                               |
| `topology:read`                | `getTopology`                                |
| `alert_rule:read`              | `listAlertRules`                             |
| `alert_rule:write`             | `createAlertRule`, `updateAlertRule`         |
| `alert_rule:delete`            | `deleteAlertRule`                            |
| `alert:read`                   | `listAlerts`                                 |
| `alert:ack`                    | `ackAlert`                                   |
| `audit:read`                   | `listAuditEvents`                            |
| `config:read`                  | `getAgentConfig`                             |
| `config:write`                 | `putAgentConfig`                             |
| `event:stream`                 | `streamEvents`                               |
| `orchestration:read`           | `listOrchestrations`, `getOrchestration`     |
| `orchestration:write`          | `createOrchestration`, `updateOrchestration` |
| `orchestration:validate`       | `validateOrchestration`                      |
| `orchestration:run`            | `runOrchestration`                           |
| `orchestration:execution_read` | `listOrchestrationExecutions`                |

**不经过 RBAC 的 operation**（凭据鉴权，共 4 个）：
`heartbeat`、`reportStatus`、`reportAgentEvent`、`getAgentConfig`（该接口同时接受 `userJwt`，用户路径仍走 RBAC）。

> **规则 RP-13**：映射表与 §3 矩阵必须双向一致：§3 中每个带权限点的行，都必须在本表出现；本表中每个权限点，都必须在 §3 出现。

---

## 6. 角色 × 权限点速查

> 列名用 §1 的角色闭集**全名**（`project_owner` / `project_admin` / …），与 DDL `project_members.role` 的 CHECK 约束、术语表 §5 一致——不写缩写，避免与 `owner`（租户所有者）混淆。

| 权限点                         | project_owner | project_admin | developer | operator | invoker | viewer |
| ------------------------------ | :-----------: | :-----------: | :-------: | :------: | :-----: | :----: |
| `project:create`               |       ✓       |       ✓       |           |          |         |        |
| `project:read`                 |       ✓       |       ✓       |     ✓     |    ✓     |    ✓    |   ✓    |
| `project:update`               |       ✓       |       ✓       |           |          |         |        |
| `project:delete`               |       ✓       |               |           |          |         |        |
| `project:overview_read`        |       ✓       |       ✓       |     ✓     |    ✓     |    ✓    |   ✓    |
| `env:read`                     |       ✓       |       ✓       |     ✓     |    ✓     |    ✓    |   ✓    |
| `env:create`                   |       ✓       |       ✓       |           |          |         |        |
| `env:update`                   |       ✓       |       ✓       |           |          |         |        |
| `env:delete`                   |       ✓       |       ✓       |           |          |         |        |
| `member:read`                  |       ✓       |       ✓       |           |          |         |        |
| `member:write`                 |       ✓       |       ✓       |           |          |         |        |
| `member:delete`                |       ✓       |       ✓       |           |          |         |        |
| `agent:register`               |       ✓       |       ✓       |     ✓     |          |         |        |
| `agent:validate`               |       ✓       |       ✓       |     ✓     |          |         |        |
| `agent:read`                   |       ✓       |       ✓       |     ✓     |    ✓     |    ✓    |   ✓    |
| `agent:update`                 |       ✓       |       ✓       |     ✓     |          |         |        |
| `agent:delete`                 |       ✓       |       ✓       |           |          |         |        |
| `agent:version_read`           |       ✓       |       ✓       |     ✓     |    ✓     |    ✓    |   ✓    |
| `agent:version_create`         |       ✓       |       ✓       |     ✓     |          |         |        |
| `agent:version_deprecate`      |       ✓       |       ✓       |     ✓     |          |         |        |
| `agent:enable`                 |       ✓       |       ✓       |           |    ✓     |         |        |
| `agent:disable`                |       ✓       |       ✓       |           |    ✓     |         |        |
| `agent:offline`                |       ✓       |       ✓       |           |    ✓     |         |        |
| `agent:online`                 |       ✓       |       ✓       |           |    ✓     |         |        |
| `deployment:update`            |       ✓       |       ✓       |           |    ✓     |         |        |
| `credential:read`              |       ✓       |       ✓       |           |          |         |        |
| `credential:create`            |       ✓       |       ✓       |           |          |         |        |
| `credential:rotate`            |       ✓       |       ✓       |           |          |         |        |
| `credential:revoke`            |       ✓       |       ✓       |           |          |         |        |
| `bootstrap_credential:read`    |       ✓       |               |           |          |         |        |
| `bootstrap_credential:create`  |       ✓       |               |           |          |         |        |
| `bootstrap_credential:revoke`  |       ✓       |               |           |          |         |        |
| `agent:invoke`                 |       ✓       |       ✓       |     ✓     |    ✓     |    ✓    |        |
| `agent:invoke_stream`          |       ✓       |       ✓       |     ✓     |    ✓     |    ✓    |        |
| `agent:debug`                  |       ✓       |       ✓       |     ✓     |          |         |        |
| `task:read`                    |       ✓       |       ✓       |     ✓     |    ✓     |    ✓    |        |
| `task:cancel`                  |       ✓       |       ✓       |     ✓     |    ✓     |         |        |
| `agent:metric_read`            |       ✓       |       ✓       |     ✓     |    ✓     |         |        |
| `agent:log_read`               |       ✓       |       ✓       |           |    ✓     |         |        |
| `call:read`                    |       ✓       |       ✓       |     ✓     |    ✓     |   ✓※    |        |
| `call:trace_read`              |       ✓       |       ✓       |     ✓     |    ✓     |         |        |
| `topology:read`                |       ✓       |       ✓       |     ✓     |    ✓     |    ✓    |   ✓    |
| `alert_rule:read`              |       ✓       |       ✓       |           |    ✓     |         |        |
| `alert_rule:write`             |       ✓       |       ✓       |           |    ✓     |         |        |
| `alert_rule:delete`            |       ✓       |       ✓       |           |          |         |        |
| `alert:read`                   |       ✓       |       ✓       |           |    ✓     |         |   ✓    |
| `alert:ack`                    |       ✓       |       ✓       |           |    ✓     |         |        |
| `audit:read`                   |       ✓       |       ✓       |           |    ✓     |         |        |
| `config:read`                  |       ✓       |       ✓       |     ✓     |    ✓     |         |        |
| `config:write`                 |       ✓       |       ✓       |     ✓     |          |         |        |
| `event:stream`                 |       ✓       |       ✓       |     ✓     |    ✓     |         |   ✓    |
| `orchestration:read`           |       ✓       |       ✓       |     ✓     |    ✓     |    ✓    |   ✓    |
| `orchestration:write`          |       ✓       |       ✓       |     ✓     |          |         |        |
| `orchestration:validate`       |       ✓       |       ✓       |     ✓     |          |         |        |
| `orchestration:run`            |       ✓       |       ✓       |     ✓     |    ✓     |         |        |
| `orchestration:execution_read` |       ✓       |       ✓       |     ✓     |    ✓     |         |   ✓    |

※ `invoker` 的 `call:read` / `task:read` 附带强制数据范围过滤（C-45 / RP-06）。

---

## 7. 自检清单

- [ ] 权限矩阵行数 = OpenAPI operation 数（当前 **62**）
- [ ] 矩阵中**每个 action 一行**，没有通配行
- [ ] §5.3 映射表与 §3 矩阵双向一致（RP-13）
- [ ] 智能体主体不经过 RBAC（RP-03）
- [ ] `invoker` 的 `call:read` / `task:read` 服务端强制 `caller_id` 过滤，且不可被客户端参数覆盖（RP-06）
- [ ] `invoker` 无 `call:trace_read`（RP-07）
- [ ] `member:write` 不能提升到高于操作者的角色（RP-10）
- [ ] `member:write` 不能授予 `project_owner`，且降级 / 移除最后一个 owner 被拒（RP-10）
- [x] 权限判定失败写审计 `authorization.denied`，`detail` 带 `required_permission`（RP-12）——已由 `apps/api/src/application/audit/authorization-audit.ts` 落地，认证 Guard / 权限 Guard / 租户作用域 Guard 三处共用同一套动作名与 detail 键集合（C-146）
- [ ] `40004` 未被用于表达配额或限流超限（RP-11）
- [ ] 租户作用域端点（`POST /v1/projects` / `GET /v1/projects`）的 `ctx.project_id` 恒为空串，不做 `40001`（RP-15）
- [ ] 租户作用域端点的角色取**租户内并集**；租户零项目时 `project:create` / `project:read` 自举放行（RP-15）
- [ ] `listProjects` 始终只返回本人为成员的项目，租户零项目时返回**空列表**而不是错误（RP-15）
- [ ] `debugAgent` 的环境闸门落在**选路之后、调用之前**；被拒的调试**不**消耗智能体级额度（RP-16 / AI-27）
- [ ] `debugAgent` **不接受** `Idempotency-Key`，**不接受** `options.async=true`（AI-26）
- [ ] `debugAgent` 的调用记录 `call_kind='debug'`（**不计入 SLA**），并写审计 `agent.debug_invoke`（AI-28）
