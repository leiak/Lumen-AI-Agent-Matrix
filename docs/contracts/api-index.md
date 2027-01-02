# API 索引

> **本文档是平台 HTTP 接口清单与横切语义（认证主体 / 幂等 / 分页 / 限流）的唯一真源。**
>
> **真源边界**（三方分工，不得互相复制）：
>
> | 事实                                               | 唯一真源                                                 | 本文档的角色            |
> | -------------------------------------------------- | -------------------------------------------------------- | ----------------------- |
> | 端点形状（路径 / 方法 / 请求体 / 响应体 / 状态码） | [openapi.yaml](./openapi.yaml)                           | **引用**，不复制 schema |
> | 权限点定义、角色映射、允许角色                     | [roles-permissions.md](../security/roles-permissions.md) | **引用**，只给权限点名  |
> | 错误码与 HTTP 映射                                 | [error-codes.yaml](./error-codes.yaml)                   | **引用**，只给码号      |
> | 认证主体与凭据                                     | [auth-security.md](../security/auth-security.md)         | **引用**，只给主体名    |
> | 限流与配额算法                                     | [rate-quota.md](../security/rate-quota.md)               | **引用**，只给维度编号  |
> | 端点清单 + 横切语义                                | **本文档**                                               | —                       |

## 相关

- [OpenAPI 契约](./openapi.yaml) —— 端点形状真源（49 路径 / 54 schema / 65 operation）
- [统一响应包络](./response-envelope.md) —— 所有端点的响应结构
- [错误码](./error-codes.md) —— 码号与 HTTP 映射
- [认证与安全](../security/auth-security.md) —— 5 类认证主体
- [角色与权限](../security/roles-permissions.md) —— 权限点与角色矩阵
- [限流与配额](../security/rate-quota.md) —— D1~D6 六个限流维度
- [术语表](../glossary.md) —— ID 前缀与命名约定
- [冲突台账](../conflict-ledger.md) —— C-32 ~ C-37 路径统一裁决

---

## 1. 三个数量

| 数量         | 值     | 说明                      |
| ------------ | ------ | ------------------------- |
| 路径（path） | **49** | OpenAPI `paths` 键数      |
| operation    | **65** | 路径 × 方法的展开数       |
| schema       | **54** | `components.schemas` 键数 |

> **规则 AI-01**：本文档 §4 的清单必须**恰好 65 行**，与 OpenAPI operation 数、
> [roles-permissions.md §3](../security/roles-permissions.md#3-全量权限矩阵每个-action-一行) 的矩阵行数三者相等。
> 任何一方增删端点，三处必须同时更新，CI 校验（§12）不通过即阻断合并。

---

## 2. URL 形态总则

### 2.1 三类路径

平台接口只有三种形态，没有第四种：

| 形态              | 模板                              | 用于                                          | 例                                                   |
| ----------------- | --------------------------------- | --------------------------------------------- | ---------------------------------------------------- |
| **A. 项目域**     | `/v1/projects[/{project_id}]/...` | 受项目边界约束的治理与目录资源                | `/v1/projects/{project_id}/agents/{agent_id}/invoke` |
| **B. 智能体自持** | `/v1/agents/{agent_id}/...`       | 智能体自己发起的请求（心跳 / 上报 / 拉配置）  | `/v1/agents/{agent_id}/heartbeat`                    |
| **C. 全局资源**   | `/v1/<资源>/{id}[/...]`           | ID 本身全局唯一、服务端可反查归属的短路径资源 | `/v1/tasks/{task_id}`                                |

**A 类的两种落点**（共 56 个 operation）：

| 落点                          | operation 数 | 路径形态                        | `ctx.project_id`    |
| ----------------------------- | ------------ | ------------------------------- | ------------------- |
| **集合根**（租户作用域）      | 2            | `/v1/projects`                  | **恒为空串 `""`**   |
| **项目内**（带 `project_id`） | 54           | `/v1/projects/{project_id}/...` | 恒为路径里的项目 id |

集合根的两个 operation 是 `createProject` 与 `listProjects`——它们操作的
**就是"租户下的项目集合本身"**，既没有项目，也**反查不出**归属项目。
这类端点叫**租户作用域端点**，规则见 **AI-25**。

> **规则 AI-25**（租户作用域路径形态）：
> ① **租户作用域端点** = A 类路径中落在**集合根**、路径里**没有** `project_id` 的
> **用户主体**端点（当前 2 个：`createProject` / `listProjects`）；
> ② 它们的 `ctx.project_id` **恒为空串 `""`**（与 AI-24 同一 fail-closed 约定），
> **不做** `40001 PROJECT_FORBIDDEN` 的项目边界校验——没有项目可校验；
> ③ 角色集合取**租户作用域**：用户在本租户下**全部**项目的成员行角色**并集**
> （RBAC 的真源是项目级的 `project_members`，见
> [roles-permissions.md RP-15](../security/roles-permissions.md)）；
> ④ **租户自举**：本租户下尚无任何项目时，`createProject` **不要求**角色——
> 创建者自动成为首个项目的 `project_owner`；租户一旦有了项目，就回到常规 RBAC 判定；
> ⑤ 数据范围仍由各自的仓储收紧——`listProjects` 只返回**当前用户作为成员**的项目。

**B 类路径清单**（共 5 个 operation）：

| 路径                                   | 主体         | 归属反查方式                                                          |
| -------------------------------------- | ------------ | --------------------------------------------------------------------- |
| `POST /v1/agents/{agent_id}/heartbeat` | Agent        | key 反查 `agent_id`                                                   |
| `POST /v1/agents/{agent_id}/status`    | Agent        | key 反查 `agent_id`                                                   |
| `GET /v1/agents/{agent_id}/config`     | Agent + User | key 反查 / `agent_id` → 部署 → `project_id`；多部署须 `deployment_id` |
| `PUT /v1/agents/{agent_id}/config`     | User         | `agent_id` → 部署 → `project_id`；多部署须 `deployment_id`            |
| `POST /v1/agents/{agent_id}/events`    | Agent        | key 反查 `agent_id`                                                   |

**C 类路径清单**（共 4 个 operation）：

| 路径                              | 归属反查方式              |
| --------------------------------- | ------------------------- |
| `GET /v1/tasks/{task_id}`         | `tasks.project_id`        |
| `POST /v1/tasks/{task_id}/cancel` | `tasks.project_id`        |
| `GET /v1/calls/{trace_id}`        | `call_records.project_id` |
| `POST /v1/alerts/{alert_id}/ack`  | `alerts.project_id`       |

> **A 类 = 56 个 operation**，B 类 5 个，C 类 4 个，合计 **65**。

> **规则 AI-02**（C-32）：C 类路径服务端**必须反查 `project_id` 并做归属校验**，
> 校验失败返回 `403`（`40001 PROJECT_FORBIDDEN`），**不得**因为"找不到"就返回 `404`——
> 归属校验发生在查询之前（见 [租户隔离 §4.3](../domain/tenancy-isolation.md#43-update--delete静默过滤不报错)）。

> **规则 AI-24**（C-85 / AS-33）：**B 类路径没有项目边界**，因此这些端点上的
> `ctx.project_id` **恒为空串 `""`**——不是 `undefined`、不是 `null`、不是占位符。
> 空串是 **fail-closed** 的：合法 `project_id` 形如 `prj_<ULID26>`，空串永远不是其中之一，
> 所以任何 `WHERE project_id = $n` 必然命中 **0 行**。
> **禁止**把空串解释为「不过滤」或「任意项目」；需要项目维度的仓储必须**显式拒绝**空串并返回 `10001`。
> 另见 [多租户隔离 R-06.1](../domain/tenancy-isolation.md) 与
> [认证与安全 §2.2](../security/auth-security.md)。
>
> **规则 AI-24 的例外（C-144 / AI-32）**：`getAgentConfig` / `putAgentConfig`
> 这**两个** B 类端点**会**在 Guard 之前把归属项目反查出来并**填充** `ctx.project_id`
> ——用户的角色挂在项目上，没有项目就无从判权限。**机器主体**仍是空串，
> 且**不**按项目过滤。其余 B 类端点的 `ctx.project_id` 恒为空串。

### 2.2 路径参数

| 参数            | ID 前缀 | 取自                                         |
| --------------- | ------- | -------------------------------------------- |
| `project_id`    | `prj_`  | URL                                          |
| `agent_id`      | `agt_`  | URL                                          |
| `env_id`        | `env_`  | URL                                          |
| `version_id`    | `agv_`  | URL（**用 id，不用 version 字符串**，C-33）  |
| `cred_id`       | `cred_` | URL                                          |
| `rule_id`       | `alr_`  | URL                                          |
| `alert_id`      | `alt_`  | URL                                          |
| `orc_id`        | `orc_`  | URL                                          |
| `user_id`       | —       | URL（**OIDC `sub`**，不是平台自建 ID，C-46） |
| `task_id`       | `tsk_`  | URL                                          |
| `deployment_id` | `dep_`  | URL                                          |
| `trace_id`      | `tr_`   | URL                                          |

> **规则 AI-03**：路径参数的正则由 OpenAPI 的 `pattern` 锁定，格式统一为
> `<前缀>_<26 位 ULID>`（Crockford Base32，字符集 `0-9 A-Z` 去掉 `I L O U`）。
> `trace_id` 例外（`tr_` + 26 位 ULID，运行时生成）。

### 2.3 写法约定

| 项         | 规则                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 版本前缀   | 一律 `/v1`。破坏性变更只能进 `/v2`（[version-compat §4](./version-compat.md)）                                                              |
| 尾部斜杠   | **不接受**。`/v1/projects/` 与 `/v1/projects` 是两个不同请求                                                                                |
| 大小写     | 路径**大小写敏感**；资源名（项目名 / 智能体名）大小写不敏感唯一                                                                             |
| 动作型路径 | 只用于**状态迁移**语义：`/enable` `/disable` `/offline` `/online` `/deprecate` `/rotate` `/cancel` `/ack` `/run` `/validate` `/register`    |
| 集合型路径 | 复数名词：`/agents` `/versions` `/credentials` `/calls` `/alerts` `/alert-rules` `/orchestrations` `/executions` `/members` `/environments` |
| 资源名     | 单数名词：`/agent` `/version` `/credential` `/call` `/alert` `/rule` `/orchestration` `/task` `/event`                                      |

---

## 3. 认证主体

平台有 **5 类认证主体**（C-04）。主体类型决定授权路径：
**用户主体走 RBAC，机器主体不走 RBAC**（[roles-permissions.md RP-03](../security/roles-permissions.md)）。

| 主体               | 凭据                                | 承载头                           | 出现在哪些端点                             |
| ------------------ | ----------------------------------- | -------------------------------- | ------------------------------------------ |
| **User**           | OIDC JWT                            | `Authorization: Bearer <jwt>`    | 全部 65 个 operation 的**默认**主体        |
| **Agent**          | 入向凭证                            | `X-Agent-Key: ak_<前缀>_<随机>`  | 3 个（28, 29, 57）+ 55 双通道              |
| **Bootstrap**      | 租户级 bootstrap key                | `X-Agent-Key: ak_<前缀>_<随机>`  | 2 个（13, 14）                             |
| **Internal**       | 服务间令牌                          | `Authorization: Bearer <opaque>` | **不对外暴露**，仅内部 RPC                 |
| **Platform→Agent** | 出向凭证（api_key / oauth2 / mtls） | 由平台在调用智能体时附加         | **不是平台入站端点**，是平台调智能体的方向 |

### 3.1 主体 × 端点分组

| 主体                 | 端点 operationId                                | 授权依据                                                                           |
| -------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| **User**             | 其余 **59** 个                                  | RBAC：角色 → 权限点（[roles-permissions.md §3](../security/roles-permissions.md)） |
| **Agent**            | `heartbeat`、`reportStatus`、`reportAgentEvent` | 凭据绑定的 agent_id（**以 key 反查为准**）                                         |
| **Agent + User**     | `getAgentConfig`                                | 双通道：智能体拉配置 / 用户查配置                                                  |
| **Bootstrap + User** | `registerAgent`、`validateManifest`             | 双通道：首次注册可用 bootstrap key，也可用用户 JWT                                 |
| **Internal**         | 无对外端点                                      | 平台内部服务互调，不经公网网关                                                     |
| **Platform→Agent**   | 无                                              | 平台调智能体，使用出向凭证                                                         |

> **规则 AI-04**（Agent Key 定位）：服务端**一律以 key 反查出的 `agent_id` 为准**，
> 绝不信任 URL 路径里的 `agent_id`。二者不一致返回 `40009 AGENT_KEY_MISMATCH`。
> 详见 [auth-security.md](../security/auth-security.md)。

> **规则 AI-05**（Bootstrap key 作用域）：bootstrap key 绑定**租户**，不是智能体。
> 它只对 `registerAgent` / `validateManifest` 有效，不能用于心跳、状态上报或拉配置。

### 3.2 认证失败语义

| 情形                               | 码                         | HTTP |
| ---------------------------------- | -------------------------- | ---- |
| 未携带凭据 / 凭据格式错            | `40002 UNAUTHENTICATED`    | 401  |
| JWT 过期                           | `40006 TOKEN_EXPIRED`      | 401  |
| Agent Key 不存在 / 已吊销          | `40008 AGENT_KEY_INVALID`  | 401  |
| Agent Key 与路径 `agent_id` 不匹配 | `40009 AGENT_KEY_MISMATCH` | 403  |
| 签名无效 / 过期                    | `40010` / `40011`          | 401  |

---

## 4. 接口总表（65 个 operation）

列含义：

- **主体**：可用该端点的主体类型（详见 §3）。
- **权限点**：RBAC 所需权限点；`—` 表示该端点**不经过 RBAC**（凭据定权）。
- **幂等**：是否**接受** `Idempotency-Key` 请求头。注意：**天然幂等**（重复调用返回成功、不重复产生副作用）的端点另见 §5.2——`cancelTask` / `ackAlert` 天然幂等但**不接受**该头。
- **分页**：是否接受 `page` / `page_size` 查询参数。
- **限流**：命中的限流维度编号（定义见 [rate-quota.md §2](../security/rate-quota.md)）。

| #   | operationId                   | METHOD + 路径                                                                          | 认证主体         | 权限点                         | 幂等 | 分页 | 限流维度          |
| --- | ----------------------------- | -------------------------------------------------------------------------------------- | ---------------- | ------------------------------ | ---- | ---- | ----------------- |
| 1   | `createProject`               | `POST /v1/projects`                                                                    | User             | `project:create`               | —    | —    | D1 · D6           |
| 2   | `listProjects`                | `GET /v1/projects`                                                                     | User             | `project:read`                 | —    | 是   | D1                |
| 3   | `getProject`                  | `GET /v1/projects/{project_id}`                                                        | User             | `project:read`                 | —    | —    | D1                |
| 4   | `updateProject`               | `PATCH /v1/projects/{project_id}`                                                      | User             | `project:update`               | —    | —    | D1 · D6           |
| 5   | `deleteProject`               | `DELETE /v1/projects/{project_id}`                                                     | User             | `project:delete`               | —    | —    | D1                |
| 6   | `listEnvironments`            | `GET /v1/projects/{project_id}/environments`                                           | User             | `env:read`                     | —    | —    | D1                |
| 7   | `createEnvironment`           | `POST /v1/projects/{project_id}/environments`                                          | User             | `env:create`                   | —    | —    | D1 · D6           |
| 8   | `updateEnvironment`           | `PATCH /v1/projects/{project_id}/environments/{env_id}`                                | User             | `env:update`                   | —    | —    | D1 · D6           |
| 9   | `deleteEnvironment`           | `DELETE /v1/projects/{project_id}/environments/{env_id}`                               | User             | `env:delete`                   | —    | —    | D1                |
| 10  | `listMembers`                 | `GET /v1/projects/{project_id}/members`                                                | User             | `member:read`                  | —    | 是   | D1                |
| 11  | `upsertMember`                | `PUT /v1/projects/{project_id}/members/{user_id}`                                      | User             | `member:write`                 | —    | —    | D1 · D6           |
| 12  | `removeMember`                | `DELETE /v1/projects/{project_id}/members/{user_id}`                                   | User             | `member:delete`                | —    | —    | D1                |
| 13  | `registerAgent`               | `POST /v1/projects/{project_id}/agents/register`                                       | Bootstrap + User | `agent:register`               | 是   | —    | D1 · D5 · D6      |
| 14  | `validateManifest`            | `POST /v1/projects/{project_id}/agents/validate`                                       | Bootstrap + User | `agent:validate`               | —    | —    | D1 · D6           |
| 15  | `listProjectAgents`           | `GET /v1/projects/{project_id}/agents`                                                 | User             | `agent:read`                   | —    | 是   | D1                |
| 16  | `getAgent`                    | `GET /v1/projects/{project_id}/agents/{agent_id}`                                      | User             | `agent:read`                   | —    | —    | D1                |
| 17  | `updateAgent`                 | `PATCH /v1/projects/{project_id}/agents/{agent_id}`                                    | User             | `agent:update`                 | —    | —    | D1 · D6           |
| 18  | `deleteAgent`                 | `DELETE /v1/projects/{project_id}/agents/{agent_id}`                                   | User             | `agent:delete`                 | —    | —    | D1                |
| 19  | `listAgentVersions`           | `GET /v1/projects/{project_id}/agents/{agent_id}/versions`                             | User             | `agent:version_read`           | —    | 是   | D1                |
| 20  | `createAgentVersion`          | `POST /v1/projects/{project_id}/agents/{agent_id}/versions`                            | User             | `agent:version_create`         | —    | —    | D1 · D5 · D6      |
| 21  | `getAgentVersion`             | `GET /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}`                | User             | `agent:version_read`           | —    | —    | D1                |
| 22  | `deprecateAgentVersion`       | `POST /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}/deprecate`     | User             | `agent:version_deprecate`      | —    | —    | D1                |
| 23  | `enableDeployment`            | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/enable`  | User             | `agent:enable`                 | —    | —    | D1                |
| 24  | `disableDeployment`           | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/disable` | User             | `agent:disable`                | —    | —    | D1                |
| 25  | `offlineAgent`                | `POST /v1/projects/{project_id}/agents/{agent_id}/offline`                             | User             | `agent:offline`                | —    | —    | D1                |
| 26  | `onlineAgent`                 | `POST /v1/projects/{project_id}/agents/{agent_id}/online`                              | User             | `agent:online`                 | —    | —    | D1                |
| 27  | `updateDeployment`            | `PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}`        | User             | `deployment:update`            | —    | —    | D1 · D6           |
| 28  | `heartbeat`                   | `POST /v1/agents/{agent_id}/heartbeat`                                                 | Agent            | `—`                            | —    | —    | D1 · D6           |
| 29  | `reportStatus`                | `POST /v1/agents/{agent_id}/status`                                                    | Agent            | `—`                            | —    | —    | D1 · D6           |
| 30  | `listCredentials`             | `GET /v1/projects/{project_id}/agents/{agent_id}/credentials`                          | User             | `credential:read`              | —    | 是   | D1                |
| 31  | `createCredential`            | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials`                         | User             | `credential:create`            | —    | —    | D1 · D6           |
| 32  | `rotateCredential`            | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}/rotate`        | User             | `credential:rotate`            | —    | —    | D1                |
| 33  | `revokeCredential`            | `DELETE /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}`             | User             | `credential:revoke`            | —    | —    | D1                |
| 34  | `createBootstrapCredential`   | `POST /v1/projects/{project_id}/bootstrap-credentials`                                 | User             | `bootstrap_credential:create`  | —    | —    | D1 · D6           |
| 35  | `listBootstrapCredentials`    | `GET /v1/projects/{project_id}/bootstrap-credentials`                                  | User             | `bootstrap_credential:read`    | —    | 是   | D1                |
| 36  | `revokeBootstrapCredential`   | `DELETE /v1/projects/{project_id}/bootstrap-credentials/{cred_id}`                     | User             | `bootstrap_credential:revoke`  | —    | —    | D1                |
| 37  | `invokeAgent`                 | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`                              | User             | `agent:invoke`                 | 是   | —    | D1 · D2 · D4 · D6 |
| 38  | `invokeAgentStream`           | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream`                       | User             | `agent:invoke_stream`          | —    | —    | D1 · D2 · D3 · D6 |
| 39  | `debugAgent`                  | `POST /v1/projects/{project_id}/agents/{agent_id}/debug`                               | User             | `agent:debug`                  | —    | —    | D1 · D2 · D6      |
| 40  | `getTask`                     | `GET /v1/tasks/{task_id}`                                                              | User             | `task:read`                    | —    | —    | D1                |
| 41  | `cancelTask`                  | `POST /v1/tasks/{task_id}/cancel`                                                      | User             | `task:cancel`                  | —    | —    | D1                |
| 42  | `getAgentMetrics`             | `GET /v1/projects/{project_id}/agents/{agent_id}/metrics`                              | User             | `agent:metric_read`            | —    | —    | D1                |
| 43  | `getAgentLogs`                | `GET /v1/projects/{project_id}/agents/{agent_id}/logs`                                 | User             | `agent:log_read`               | —    | 是   | D1                |
| 44  | `listCalls`                   | `GET /v1/projects/{project_id}/calls`                                                  | User             | `call:read`                    | —    | 是   | D1                |
| 45  | `getCallTrace`                | `GET /v1/calls/{trace_id}`                                                             | User             | `call:trace_read`              | —    | —    | D1                |
| 46  | `getTopology`                 | `GET /v1/projects/{project_id}/topology`                                               | User             | `topology:read`                | —    | —    | D1                |
| 47  | `getProjectOverview`          | `GET /v1/projects/{project_id}/overview`                                               | User             | `project:overview_read`        | —    | —    | D1                |
| 48  | `listAlertRules`              | `GET /v1/projects/{project_id}/alert-rules`                                            | User             | `alert_rule:read`              | —    | 是   | D1                |
| 49  | `createAlertRule`             | `POST /v1/projects/{project_id}/alert-rules`                                           | User             | `alert_rule:write`             | —    | —    | D1 · D6           |
| 50  | `updateAlertRule`             | `PATCH /v1/projects/{project_id}/alert-rules/{rule_id}`                                | User             | `alert_rule:write`             | —    | —    | D1 · D6           |
| 51  | `deleteAlertRule`             | `DELETE /v1/projects/{project_id}/alert-rules/{rule_id}`                               | User             | `alert_rule:delete`            | —    | —    | D1                |
| 52  | `listAlerts`                  | `GET /v1/projects/{project_id}/alerts`                                                 | User             | `alert:read`                   | —    | 是   | D1                |
| 53  | `ackAlert`                    | `POST /v1/alerts/{alert_id}/ack`                                                       | User             | `alert:ack`                    | —    | —    | D1                |
| 54  | `listAuditEvents`             | `GET /v1/projects/{project_id}/audit-events`                                           | User             | `audit:read`                   | —    | 是   | D1                |
| 55  | `getAgentConfig`              | `GET /v1/agents/{agent_id}/config`                                                     | Agent + User     | `config:read`                  | —    | —    | D1                |
| 56  | `putAgentConfig`              | `PUT /v1/agents/{agent_id}/config`                                                     | User             | `config:write`                 | —    | —    | D1 · D6           |
| 57  | `reportAgentEvent`            | `POST /v1/agents/{agent_id}/events`                                                    | Agent            | `—`                            | —    | —    | D1 · D6           |
| 58  | `streamEvents`                | `GET /v1/projects/{project_id}/events/stream`                                          | User             | `event:stream`                 | —    | —    | D1 · D3           |
| 59  | `listOrchestrations`          | `GET /v1/projects/{project_id}/orchestrations`                                         | User             | `orchestration:read`           | —    | 是   | D1                |
| 60  | `createOrchestration`         | `POST /v1/projects/{project_id}/orchestrations`                                        | User             | `orchestration:write`          | —    | —    | D1 · D6           |
| 61  | `getOrchestration`            | `GET /v1/projects/{project_id}/orchestrations/{orc_id}`                                | User             | `orchestration:read`           | —    | —    | D1                |
| 62  | `updateOrchestration`         | `PATCH /v1/projects/{project_id}/orchestrations/{orc_id}`                              | User             | `orchestration:write`          | —    | —    | D1 · D6           |
| 63  | `validateOrchestration`       | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/validate`                      | User             | `orchestration:validate`       | —    | —    | D1 · D6           |
| 64  | `runOrchestration`            | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/run`                           | User             | `orchestration:run`            | —    | —    | D1 · D6           |
| 65  | `listOrchestrationExecutions` | `GET /v1/projects/{project_id}/orchestrations/{orc_id}/executions`                     | User             | `orchestration:execution_read` | —    | 是   | D1                |

### 4.1 凭证四个端点的**方向**语义（`#30` ~ `#33`）

这四个端点的路径**不带 `direction`**，但凭证分存两张表
（`agent_credentials_inbound` / `agent_credentials_outbound`）。方向由端点自己判定：

| operationId        | 方向判定依据                   | 方向对结果的影响                                                                 |
| ------------------ | ------------------------------ | -------------------------------------------------------------------------------- |
| `listCredentials`  | —（**跨方向合并**）            | 每条凭证带自己的 `direction`；排序与分页是**全局**的                             |
| `createCredential` | **请求体的 `direction`**       | 入向签发 Agent Key；出向按自持 / 托管两种形态处理                                |
| `rotateCredential` | **凭证目录查到的 `direction`** | 入向**有**双活窗口（响应带 `grace_until`）；出向**没有**（`grace_until` 恒为空） |
| `revokeCredential` | **凭证目录查到的 `direction`** | 两方向都是**立即**吊销（不等双活窗口），幂等                                     |

`direction` 取值不在 `{inbound, outbound}` 内 → `10001 INVALID_PARAM`，
`details.field = "direction"`。

详见 [认证与凭据 §5.3 / §6.5 / §8](../security/auth-security.md)。

### 4.2 调试端点（`debugAgent`）的专属规则（AI-26 ~ AI-28）

`POST /v1/projects/{project_id}/agents/{agent_id}/debug` 与 `invokeAgent` 在协议层是
**同一种东西**——同样的能力名、同样的入参、同样的选路、同样的出向凭证解析、
同样的调用记录落库。差别只有下面这三条，**必须**逐条实现：

| 规则      | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AI-26** | ① **权限点**是 `agent:debug`（**不是** `agent:invoke`）——调试不是业务调用，角色更严（见 [roles-permissions.md §3 第 39 行](../security/roles-permissions.md)）；② **不接受** `Idempotency-Key`（AI-06：只有 `registerAgent` 与 `invokeAgent` 接受该头）；③ **不接受** `options.async=true`——调试是**同步探针** → `10001 INVALID_PARAM` + `details.field = "options.async"`；④ **不接受** `options.stream=true`（流式只走 `/invoke/stream`，C-110） |
| **AI-27** | **环境闸门**：调试只允许落在 `dev` / `test` 环境。选路命中的部署所属环境**不在**名单内 → `40005 ENV_FORBIDDEN`（HTTP **403**）+ `details.environment`（**必填**，取**环境名** `environments.name`）。闸门落在**选路之后、调用之前**——环境是选路才知道的（C-141）                                                                                                                                                                                   |
| **AI-28** | 调试调用落 `call_records` 且 `call_kind='debug'`（**不计入 SLA 指标**，C-60），并写审计 `agent.debug_invoke`（与调用记录**同事务**，A-03）。业务调用写 `agent.invoke`（A-15：详情只写元信息，**不写**输入输出正文）                                                                                                                                                                                                                                |

被环境闸门拒掉的调试**不产生任何副作用**：不发出向请求、不落 `call_records`、
不写审计、**不消耗** D2 智能体级速率额度（闸门在 D2 / D6 之前）。

完整裁决见 [冲突台账 C-141](../conflict-ledger.md)，
角色矩阵见 [roles-permissions.md §3 第 39 行 / §4.3](../security/roles-permissions.md)，
审计动作见 [audit-events.md §5](../platform/audit-events.md)。

### 4.3 拓扑与概览端点的专属规则（AI-29 ~ AI-31）

`getTopology`（`GET /v1/projects/{project_id}/topology`）与 `getProjectOverview`
（`GET /v1/projects/{project_id}/overview`）是观测读侧的两个**纯读**端点：没有请求体、
没有副作用、没有幂等键、**不写审计**。但"图上画什么"与"卡片上填什么"是**业务口径**，
此前从未被写进契约，实现时便各写各的——下面三条规则把那部分口径定死。

| 规则      | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **AI-29** | **拓扑边的种类映射**（C-142）：`agent_dependencies` 的两类依赖落在**不同的边类型**上——`business_dep`（`source='manifest'`，Manifest 声明）→ **`depends_on`**（声明依赖，画**实线**）；`runtime_dep`（`source='observed'`，调用链反填）→ **`invokes`**（观测依赖，画**虚线**）。二者**不得**互相覆盖或合并（TC-TOPO-3）。依赖边落在**智能体层**（`source` / `target` 都是 `agents.id`），能力名写进边的 `label`（`源能力 → 目标能力`）——`agent_dependencies` 是**项目级**的（无环境维度、无版本维度），而能力挂在**版本**上，一智能体多版本时「(智能体, 能力名)」会**一对多**，能力级边的端点无从唯一确定                                                                                                                                                                                                                       |
| **AI-30** | **拓扑的过滤参数**（C-142）：`environment` 取**环境 id**（`env_` + 26 位 ULID），**不是环境名**——环境名只在项目内唯一，而拓扑是项目内的图，用名字会指向别的项目的环境；格式非法 → `10001 INVALID_PARAM` + `details.field = "environment"`。`environment` 只收窄**部署维度**（环境节点 + 部署边 + 由部署展开的智能体 / 能力节点），**不裁**依赖边（依赖是项目级事实，按环境过滤会**漏报**依赖）；依赖端点不在作用域内时按 **`dependency` 节点**渲染。`node_type` 只保留该类节点，并**连带去掉端点已消失的边**（不得留悬空边——前端在 `data.nodes` 里找不到端点的线是画不出来的）。未知查询参数一律 → `10001`（不静默忽略，否则调用方以为过滤生效了、实际拿到的是**全量**图）                                                                                                                                                     |
| **AI-31** | **概览口径**（C-143）：**没有查询参数**——九张卡共用**一个**统计窗口，一旦开放「自定义时间范围」就会出现「今日调用数」配「上周成功率」这种自相矛盾的画面。「今日」= **UTC 自然日**（平台没有用户时区，取一个**确定**的边界才可复现、可对账）。`success_rate` 是**百分数**（0 ~ 100，两位小数），**没有调用时不返回该字段**而不是返回 `0`（「成功率 0%」与「今天还没有调用」是两件事，CV-06）。`today_calls` / `success_rate` / `p99_latency_ms` **排除** `call_kind='debug'`（C-60 / SLI-R-03——运维点几次调试就能把成功率按下去）。在线 / 离线**按智能体**计数，与 `agent_count` **同底**（一个智能体多环境多份部署只算一个，否则在线占比会超过 100%）。`p99_latency_ms` 取整到毫秒；`alert_count` 只数 `status='firing'`；`top_errors` 按 `biz_code` 聚合失败调用、按次数降序、**限 10 条**，不在码表的码**原样返回**（CV-08） |

拓扑项目不存在 → `10004 NOT_FOUND`（HTTP 404），**不**返回空图——空图与「真的没有部署」
不可区分。概览项目不存在**不报错**：`project_name` 缺省，其余计数按空集算。

完整裁决见 [冲突台账 C-142 / C-143](../conflict-ledger.md)，
视图口径见 [console-views.md §3 / §6](../platform/console-views.md)。

### 4.4 配置端点的专属规则（AI-32 ~ AI-34）

`getAgentConfig`（`GET /v1/agents/{agent_id}/config`）与 `putAgentConfig`
（`PUT /v1/agents/{agent_id}/config`）是 B 类路径里的**两个配置端点**：
路径里**没有**部署，而部署层配置是**逐部署**的（SC-01 / SC-02）——
同一个智能体在 dev 与 prod 各有一条部署，两条部署的部署层配置**互不相同**。
于是"这个智能体的配置"必须有**唯一的答案**，否则实现时只能"随便挑一条"。

| 规则      | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **AI-32** | **锚点与归属反查**（C-144 / SC-32 ~ SC-34）：可选查询参数 `deployment_id`。**给了** → 锚定那一条部署（不存在或不属于该智能体 → `10004 NOT_FOUND`，**不**拿它当存在性探测器）；**没给** → 按**调用方可见范围内**该智能体的部署条数解析——**0 条** → 兜底视图（`scope='agent'`，**只**合并 platform + tenant 两层，其余四层**不参与**）；**1 条** → 用它；**≥ 2 条** → `10001 INVALID_PARAM` + `details.field='deployment_id'`。**不得**"随便挑一条"——挑错就是把另一个环境的配置当成当前配置发下去。归属反查**分两级**：Guard **之前**把归属项目反查出来填进 `ctx.project_id`（用户角色挂在项目上，没有项目就无从判权限），**鉴权之后**在用例里解析锚点。用户主体按**项目**收紧可见范围（智能体是租户级目录对象，只在 A 项目有权限的用户读不到 B 项目的部署层配置）；机器主体**不按项目过滤**（AI-24 的空串语义在机器主体上成立） |
| **AI-33** | **视图口径**（C-144 / SC-33）：`scope` 闭集 = **`agent` / `deployment`**（**不是** `environment` / `project` / `global`）；`scope_id` 相应是 `agent_id` 或 `deployment_id`；`version` = **参与合并的所有行 `version` 之和**；`updated_at` = 参与行的**最新** `updated_at`，**一行都没有时该键不出现**（**不是**空串、**不是**当前时间）；`items` 是 6 层 deep-merge 的结果（数组整体替换，高层 `null` 删除键）。`ETag` 是**合并结果**的指纹（SC-23），`If-None-Match` 命中 → **304**（**无正文**，但 `ETag` 仍回）                                                                                                                                                                                                                                                                                                             |
| **AI-34** | **写侧语义**（C-144 / SC-35 ~ SC-37）：`PUT` 是**部分覆盖**——请求体 `{"items": {...}}`，**没出现的键不动**，**显式 `null` 删除**该键；`items` **至少一个键**（空对象 → `10001`，它不构成一次写入），顶层**不接受未知字段**（→ `10001` + `details.field`）。写入一律落**部署层**（SC-02）。`If-Match` **可选**：与**当前**合并结果的 ETag 不符 → `409`（`10005 CONFLICT`）+ `details.current_etag` / `details.expected_etag`，**零写入**；不带 = 无条件覆盖。一次写入 = 配置 + 审计 `config.update` + 发件箱 `config.updated` 在**同一个事务**里落库；审计详情**只记键名**（`changed_fields`），**不记值**                                                                                                                                                                                                                      |

完整裁决见 [冲突台账 C-144](../conflict-ledger.md)，
合并算法与 ETag 规则见 [secrets-config.md §1.2 / §6.4](../security/secrets-config.md)，
审计动作见 [audit-events.md §6](../platform/audit-events.md)。

### 4.5 实时事件端点的专属规则（AI-35 ~ AI-37）

`reportAgentEvent`（`POST /v1/agents/{agent_id}/events`）与 `streamEvents`
（`GET /v1/projects/{project_id}/events/stream`）是**一对**端点：
前者是**写入**（B 类路径，智能体自报），后者是**读取**（A 类路径，用户订阅）。

| 规则      | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AI-35** | **白名单与幂等**（C-145）：上报的 `event_type` 必须是 **19 种闭集**之一（`RealtimeEvent.event_type` 的枚举，与 `audit-events.md` §8.3 的表**逐字一致**，规则 A-33）；闭集外的类型 → `10001 INVALID_PARAM` + `details.field='event_type'`，`details.reason` 列出允许取值——**不**静默丢弃。顶层**不接受未知字段**（→ `10001`）；`payload` 必须是 JSON **对象**（数组 / 标量 → 拒）。**幂等**由**内容指纹**裁决：同一智能体上报**完全相同**的内容（`event_type` + 客户端给的 `occurred_at` + `payload`，按键序规范化后取 `sha256` 前 32 位十六进制）只入队**一次**；重复上报返回 **202** 且 `accepted=false`、`event_id` 是**既有**那一条，**不写第二条审计行**（A-28）。该端点**不接受** `Idempotency-Key`（AI-06）——幂等键是**内容**派生的，不是调用方给的 |
| **AI-36** | **事件流的项目范围与续传**（C-145）：`Last-Event-ID` 请求头携带**上一条事件的 `event_id`**，服务端在**项目范围**内解析它并从该位置**之后**续传；游标不存在 / 已过保留期 / 不属于本项目 → `10001 INVALID_PARAM` + `details.field='Last-Event-ID'`（**不**静默从头开始，那会把保留期内的历史一次性灌给客户端）。**不带**游标的**新连接**从**数据库时钟**减 1 秒安全余量起。项目范围的判定是**两类**：`project_id = :pid` 的事件，**加上** `project_id IS NULL` 且聚合根是**部署在本项目**的智能体的事件——智能体上报走 B 类路径，**没有项目上下文**（B 类的 `ctx.project_id` 恒为空串，AI-24）                                                                                                                                                               |
| **AI-37** | **权限、并发与帧格式**（C-145）：`streamEvents` 需要 `event:stream` 权限点（project_owner / project_admin / developer / operator / viewer；**不含** invoker），命中 D3（每项目 **50** 条并发 SSE 连接，超限 → `40007 QUOTA_EXCEEDED`，HTTP 429）。帧格式 = `id: <event_id>` + `data: <RealtimeEvent>` + 空行，**没有** `event:` 字段；keepalive 是注释帧 `: ping`；**`data:` 里是裸事件，不是统一包络**（消费方读 `data.event_id` / `data.event_type` / `data.aggregate.id`，**不是** `data.data.*`）。`event_types` 是**逗号分隔**的类型过滤，缺省 = 全部类型，闭集外取值 → `10001 INVALID_PARAM` + `details.field='event_types'`                                                                                                                        |

完整裁决见 [冲突台账 C-145](../conflict-ledger.md)，
帧格式与断线续传的完整口径见 [stream-async.md §13](./stream-async.md)，
事件类型闭集见 [audit-events.md §8.3](../platform/audit-events.md)。

---

## 5. 幂等

### 5.1 规则

| 规则      | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AI-06** | 只有 `registerAgent` 与 `invokeAgent` 接受 `Idempotency-Key`。其余端点**忽略**该头（不报错）                                                                                                                                                                                                                                                                                                                                                            |
| **AI-07** | 幂等键长度 ≤ **128** 字符。超出 → `10001 INVALID_PARAM`                                                                                                                                                                                                                                                                                                                                                                                                 |
| **AI-08** | 同 key + **同 body** → 返回**首次**结果（含首次的状态码），不重复执行副作用                                                                                                                                                                                                                                                                                                                                                                             |
| **AI-09** | 同 key + **不同 body** → `10010 IDEMPOTENCY_KEY_CONFLICT`（HTTP **409**），**不执行**第二次请求                                                                                                                                                                                                                                                                                                                                                         |
| **AI-10** | 幂等窗口：**24 小时**。窗口后 key 失效，可被复用                                                                                                                                                                                                                                                                                                                                                                                                        |
| **AI-23** | `createBootstrapCredential`（自举凭证签发）**不提供幂等语义**，也**不接受** `Idempotency-Key`。原因：幂等要把"首次结果"存下来，而首次结果**含明文密钥**——存它等于平台持有了明文（与 AS-14 冲突）。因此签发是**一次性动作**：重复调用会得到**另一把**不同的 key，调用方必须把返回的明文**立即**持久化                                                                                                                                                    |
| **AI-11** | `registerAgent` 与 `createAgentVersion` 的幂等**由 `manifest_hash` 裁决**，与 `Idempotency-Key` **正交**：<br>同 agent + 同 version + **同 hash** → 幂等成功（响应含 `idempotent: true`）<br>同 agent + 同 version + **不同 hash** → `20002 AGENT_VERSION_EXISTS`（HTTP 409）<br>`createAgentVersion` 的**成功状态码是动态的**：真创建 **201**、幂等命中 **200**——调用方要靠它判断"要不要刷新版本列表"<br>（[version-compat §10](./version-compat.md)） |

### 5.2 适用范围

| 端点                 | 幂等语义                     | 冲突码                                        |
| -------------------- | ---------------------------- | --------------------------------------------- |
| `registerAgent`      | Manifest 内容哈希            | `20002`（内容冲突）/ `10010`（key 冲突）      |
| `createAgentVersion` | Manifest 内容哈希            | `20002`（内容冲突）                           |
| `invokeAgent`        | 请求体哈希 + 调用方身份      | `10010`                                       |
| `reportAgentEvent`   | **上报内容指纹**（见 AI-35） | `—`（重复上报返回 **202**，`accepted=false`） |

> **不幂等的写操作**（重复调用会产生第二次副作用，调用方需自行去重）：
> `createProject`、`createEnvironment`、`upsertMember`、`createCredential`、
> `rotateCredential`、`createAlertRule`、`createOrchestration`、
> `runOrchestration`、`createBootstrapCredential`（AI-23）、
> 其余状态迁移端点（`offline` / `online` /
> `deprecate` / `cancel` / `ack`）。
>
> **`createAgentVersion` 不在此列**——它按 `manifest_hash` 幂等（AI-11）：
> 同版本号 + 同内容 → 幂等命中，**不创建新版本**、旧版本也不会被重复废弃。
>
> 其中 `cancelTask` / `ackAlert` **是**幂等的——重复调用返回成功，不报错
> （[state-machines.md I-15](../domain/state-machines.md)）。
>
> `enableDeployment` / `disableDeployment` **也是**幂等的（**目标态幂等**，不是 key 幂等）：
> 目标期望态已经达成时返回 HTTP 200、`data.changed = false`，**不写库、不写审计**；
> 目标态未达成时才真正迁移并写一条审计。详见
> [state-machines.md §2](../domain/state-machines.md)。

---

## 6. 分页

### 6.1 规则

| 规则      | 内容                                                                                 |
| --------- | ------------------------------------------------------------------------------------ |
| **AI-12** | **只用 offset 分页**。`page` 从 **1** 起，`page_size` 默认 **20**、上限 **200**      |
| **AI-13** | 越界参数 → `10001 INVALID_PARAM`（`page < 1`、`page_size < 1`、`page_size > 200`）   |
| **AI-14** | 响应 `data` 恒为 `{ items, page, page_size, total, has_next }`                       |
| **AI-15** | **不使用游标分页**。旧码 `10008 RETIRED_INVALID_CURSOR` **作废留空，不复用**（C-17） |
| **AI-16** | 排序固定，未显式指定时按 `created_at DESC, id DESC`（保证分页稳定）                  |

### 6.2 13 个分页端点

`listProjects`、`listMembers`、`listProjectAgents`、`listAgentVersions`、
`listCredentials`、`listBootstrapCredentials`、`getAgentLogs`、`listCalls`、
`listAlertRules`、`listAlerts`、`listAuditEvents`、`listOrchestrations`、
`listOrchestrationExecutions`

> **计数口径**：分页端点 = OpenAPI 里同时声明 `page` 与 `pageSize` 两个参数的
> `operationId`。§4 操作总表的「分页」列与本节清单**必须一致**，
> 由 `tools/contract-check/_gen_api_index_table.py` 的三方交叉校验守住
> （`openapi.yaml` == `roles-permissions.md` == 本文件）。
> 漏登记一个端点的后果是"这个端点的分页语义没人守"——
> 它不会被任何契约测试覆盖，却照样在生产里翻页。

> **不分页的集合端点**：`listEnvironments`。
> 项目内环境数由项目配置决定（内置 4 个 + 自定义），**天然有界**，分页无意义。
>
> **带过滤的列表端点**：`listProjectAgents` 支持 `environment` / `type` / `runtime_status` /
> `tag` / `keyword` / `status` 过滤；过滤与分页**同时生效**（先过滤后分页）。
> 过滤参数的**名字以 OpenAPI 为准**（`keyword` / `environment`），
> 未知参数一律 `10001`——静默忽略会让调用方拿到**未过滤**的全量结果（C-99）。

> **分页语义唯一的例外是 `getAgentLogs`**：它**必须**带 `range_start` 与 `range_end`
> （ISO 8601，缺一 → `10001`），且跨度受 `LOKI_QUERY_MAX_RANGE_SEC` 限幅。
> 原因是日志后端是 Loki——它的区间查询**只有 `limit` 没有 `offset`**，
> 平台的 offset 分页是在内存里按时间全局排序后切窗模拟出来的（见
> [观测性规范 §8.1](../platform/observability.md#81-日志查询getagentlogs)）。
> 可选过滤：`level`（闭集 `debug`/`info`/`warn`/`error`）与 `trace_id`。
> **不接受** `tenant_id` / `project_id` 之外的任何作用域参数——租户边界只由服务端注入（O-35）。

---

## 7. 限流与配额

限流算法、配额算法、错误码区分（`10006` vs `40007`）见
[rate-quota.md](../security/rate-quota.md)。本文档只声明**端点 → 维度**的映射。

| 维度   | 含义                  | 默认值 | 命中端点                                                                                                           |
| ------ | --------------------- | ------ | ------------------------------------------------------------------------------------------------------------------ |
| **D1** | 项目级 QPS            | 100    | **全部 65 个**（A 类用 URL 里的 `project_id`；B 类经 `agent_id` 反查；C 类经资源反查——三者都算在**所属项目**名下） |
| **D2** | 智能体级 QPS          | 10     | `invokeAgent`、`invokeAgentStream`、`debugAgent`                                                                   |
| **D3** | 项目级并发 SSE 连接数 | 50     | `invokeAgentStream`、`streamEvents`                                                                                |
| **D4** | 项目级在途异步任务数  | 1000   | `invokeAgent`（创建异步任务时计数）                                                                                |
| **D5** | 项目级每分钟注册次数  | 10     | `registerAgent`、`createAgentVersion`                                                                              |
| **D6** | 请求体大小            | 1 MB   | 全部带 `requestBody` 的端点                                                                                        |

> **规则 AI-17**：超**速率** → `10006 RATE_LIMITED`（HTTP **429**，`retryable: true`），
> 响应头必带 `X-RateLimit-Limit` / `-Remaining` / `-Reset` 与 `Retry-After`。
> 超**配额** → `40007 QUOTA_EXCEEDED`（HTTP **429**，`retryable: false`），**不要重试**。
> 超**智能体并发** → `30006 AGENT_OVERLOADED`（HTTP **503**），**不是 429**。
> 这三个语义**互不混用**（C-01）。

---

## 8. 通用请求头与响应头

### 8.1 请求头

| 头                | 必需性                     | 说明                                                                    |
| ----------------- | -------------------------- | ----------------------------------------------------------------------- |
| `Authorization`   | User 主体必需              | `Bearer <JWT>`                                                          |
| `X-Agent-Key`     | Agent / Bootstrap 主体必需 | 与 `Authorization` **互斥**（同时出现 → `40002`，见 C-75）              |
| `Idempotency-Key` | 可选                       | 仅 `registerAgent` / `invokeAgent` 生效，≤128 字符                      |
| `traceparent`     | 可选                       | **W3C Trace Context，链路传播的唯一权威**（C-19）                       |
| `If-None-Match`   | 可选                       | 仅 `getAgentConfig`；命中返回 **304**                                   |
| `If-Match`        | 可选                       | 仅 `putAgentConfig`；不匹配返回 **409**，且**零写入**                   |
| `Last-Event-ID`   | 可选                       | 仅 `streamEvents`；断线续传                                             |
| `Content-Type`    | 有请求体时必需             | `application/json`；不符 → `10003 UNSUPPORTED_CONTENT_TYPE`（HTTP 415） |

### 8.2 响应头

| 头                              | 出现条件                                      | 说明                                                                                                                                                                                                                                                                     |
| ------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `X-Platform-Trace-Id`           | 全部                                          | **镜像头**，值为 `tr_<ULID>`；权威仍是响应体的 `trace_id`                                                                                                                                                                                                                |
| `X-Request-Id`                  | 全部                                          | `req_<ULID>`，与响应体 `request_id` 一致                                                                                                                                                                                                                                 |
| `X-Agent-Version-Deprecated`    | 调用命中 `deprecated` 版本                    | `true`。**调用仍成功**                                                                                                                                                                                                                                                   |
| `X-RateLimit-*` / `Retry-After` | 触发速率限流                                  | 见 §7                                                                                                                                                                                                                                                                    |
| `ETag`                          | `getAgentConfig` / `putAgentConfig`           | 配置版本哈希；读侧配合 `If-None-Match`（304），写侧配合 `If-Match`（409）                                                                                                                                                                                                |
| `X-Platform-Route-Overhead-Ms`  | **仅**同步调用（`invokeAgent`）且**测得出**时 | **平台路由开销**（毫秒）：「**网关入站 → 转发出去**」的差值，**不含**智能体自身耗时。**缺头 = 未测量**（**不是 0**）——异步受理、幂等重放、流式端点与没有入站请求的内部入口一律**不带**。口径见 [里程碑 M2-2](../roadmap/milestones.md) 与 [C-152](../conflict-ledger.md) |

### 8.3 链路传播

- `traceparent` 是**唯一权威**；`X-Platform-Trace-Id` 仅为镜像，便于不支持 W3C 的客户端排障。
- `X-Platform-Route-Overhead-Ms` 是**测量载体**，不是链路标识：它只在**同步调用**且**测得出**时出现，
  **缺头表示「这条链路没有路由开销测量」**，不得当成 `0` 参与 p99 统计（规则 **CT-131**）。
- SSE（`invokeAgentStream` / `streamEvents`）的**每一个事件**都必须带 `trace_id` 与 `span_id`。
- 编排内部以 `traceparent` 续接 workflow span（[orchestration.md](./orchestration.md)）。

#### 8.3.1 "镜像"的确切含义（C-77）

镜像 = **同比特**，不是同字符串。两者字面形态本就不同（`trace_id` 是 `tr_<ULID26>`，W3C trace-id 是 32 位十六进制），
所以必须说清"镜像到哪一位"：

```text
ULID（26 字符 Crockford Base32）= 130 位
  ├─ 48 位 时间戳（高位）
  └─ 80 位 随机（低位）
     └─ 取高 128 位 = 时间戳 48 + 随机 80  ←── 有效载荷
```

ULID 的 26 个字符编码 130 位，其中**高 128 位是有效载荷**（末尾 2 位为补零）。
W3C trace-id 是 **16 字节 = 128 位**——与 ULID 有效载荷**等宽**。

因此：

| 场景                               | 关系                                                                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 平台**自己生成** `traceparent`     | trace-id 段 = 平台 `trace_id`（`tr_<ULID26>`）去掉 `tr_` 前缀后的那 16 字节的十六进制表示——**逐位相同**    |
| 外部**传入** `traceparent`（合法） | **原样沿用不覆盖**；平台另生成自己的 `trace_id`，此时二者**不相等**，靠 trace context 关联而不是字符串相等 |
| 外部传入 `traceparent`（**非法**） | **丢弃**并自行生成（不合规的 traceparent 会污染下游的链路图）                                              |

> 实现落点：`apps/api/src/interface/http/request-meta.ts` 的 `ulidToBytes` / `buildTraceparent`。
> 同一份 128 位既是平台的 `trace_id`，也是平台生成的 `traceparent` 的 trace-id 段——
> 这是"两者可比"的**前提**：宽度必须相等，否则"镜像"无从谈起。

---

## 9. 状态码约定

| 规则      | 内容                                                                                                  |
| --------- | ----------------------------------------------------------------------------------------------------- |
| **AI-18** | **平台侧失败必有非 2xx**。`code → HTTP` 是函数，每个码唯一确定一个 HTTP 状态（C-12）                  |
| **AI-19** | 智能体侧允许 `HTTP 200 + 非 0 code`，由 **Adapter** 归一化为平台语义（C-53）                          |
| **AI-20** | 失败时响应包络的 `data` **恒为 `null`**；`details` 可选                                               |
| **AI-21** | `GET /v1/tasks/{task_id}` **即使任务失败也返回 HTTP 200**，失败信息体现在 `status` 与 `error_code` 中 |

| HTTP | 语义                      | 典型码                                                                          |
| ---- | ------------------------- | ------------------------------------------------------------------------------- |
| 200  | 成功                      | `0`                                                                             |
| 201  | 创建成功                  | `0`                                                                             |
| 202  | 已受理                    | `0`                                                                             |
| 304  | 配置未变更                | —                                                                               |
| 400  | 参数 / 契约非法           | `10001` `10002` `20001` `20007` `20015` `20016` `20017` `30003` `30007` `30008` |
| 401  | 未认证 / 凭据无效         | `40002` `40006` `40008` `40010` `40011` `20003`                                 |
| 403  | 无权限 / 越界             | `40001` `40003` `40004` `40005` `40009` `20014`                                 |
| 404  | 资源不存在                | `10004` `20011` `20013` `30012` `30014`                                         |
| 409  | 状态冲突                  | `10005` `10008` `10010` `20002` `20005` `20009` `20010` `20012` `20018` `30011` |
| 410  | 资源已下线                | `20004`                                                                         |
| 413  | 请求体过大                | `10007`                                                                         |
| 415  | 媒体类型不支持            | `10003`                                                                         |
| 429  | 速率 / 配额超限           | `10006` `40007`                                                                 |
| 500  | 平台内部错误              | `50001` `50004` `50006` `30010` `50009`                                         |
| 502  | 上游智能体异常            | `30004` `30005` `30013` `30015`                                                 |
| 503  | 依赖不可用 / 智能体不可用 | `20008` `30001` `30006` `50002` `50005` `50007` `50008`                         |
| 504  | 上游超时                  | `30002` `30009` `50003`                                                         |

---

## 10. 旧 → 新路径迁移表（C-32 ~ C-37）

旧文档（[`docs/_archive/`](../_archive/README.md) 5 篇快照）中的路径与本契约的对应关系。
**旧路径一律不存在于本契约**——这是有意的：平台尚未发布，不存在兼容负担。

| #   | 旧路径                                                    | 新路径                                                                                 | 裁决        | 迁移动作                                                               |
| --- | --------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------- |
| 1   | `GET /v1/agents/{agent_id}`                               | `GET /v1/projects/{project_id}/agents/{agent_id}`                                      | C-32        | 路径加 `project_id` 段                                                 |
| 2   | `GET /v1/agents/{agent_id}/versions`                      | `GET /v1/projects/{project_id}/agents/{agent_id}/versions`                             | C-32        | 同上                                                                   |
| 3   | `POST /v1/agents/{agent_id}/versions`                     | `POST /v1/projects/{project_id}/agents/{agent_id}/versions`                            | C-32        | 同上                                                                   |
| 4   | `GET /v1/agents/{agent_id}/versions/{version}`            | `GET /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}`                | C-32 + C-33 | 加 `project_id`；`{version}` → **`{version_id}`**                      |
| 5   | `POST /v1/agents/{agent_id}/versions/{version}/deprecate` | `POST /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}/deprecate`     | C-32 + C-33 | 同上                                                                   |
| 6   | `GET /v1/agents/{agent_id}/credentials`                   | `GET /v1/projects/{project_id}/agents/{agent_id}/credentials`                          | C-32        | 路径加 `project_id`                                                    |
| 7   | `POST /v1/agents/{agent_id}/credentials`                  | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials`                         | C-32        | 同上                                                                   |
| 8   | `DELETE /v1/agents/{agent_id}/credentials/{cred_id}`      | `DELETE /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}`             | C-32        | 同上                                                                   |
| 9   | `POST /v1/agents/{agent_id}/credentials/rotate`           | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}/rotate`        | C-32 + C-37 | 加 `project_id`；补 **`cred_id`** 路径段                               |
| 10  | `POST /v1/agents/{agent_id}/enable`                       | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/enable`  | C-32 + C-80 | 路径加 `project_id`；**再加 `deployment_id` 段（期望态落在部署粒度）** |
| 11  | `POST /v1/agents/{agent_id}/disable`                      | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/disable` | C-32 + C-80 | 同上                                                                   |
| 12  | `POST /v1/agents/{agent_id}/offline`                      | `POST /v1/projects/{project_id}/agents/{agent_id}/offline`                             | C-32        | 同上                                                                   |
| 13  | `POST /v1/agents/{agent_id}/online`                       | `POST /v1/projects/{project_id}/agents/{agent_id}/online`                              | C-32        | 同上                                                                   |
| 14  | `POST /v1/agents/{agent_id}/invoke`                       | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`                              | C-32        | 同上                                                                   |
| 15  | `POST /v1/agents/{agent_id}/invoke/stream`                | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream`                       | C-32        | 同上                                                                   |
| 16  | `POST /v1/agents/{agent_id}/debug`                        | `POST /v1/projects/{project_id}/agents/{agent_id}/debug`                               | C-32        | 同上                                                                   |
| 17  | `GET /v1/agents/{agent_id}/metrics`                       | `GET /v1/projects/{project_id}/agents/{agent_id}/metrics`                              | C-32        | 同上                                                                   |
| 18  | `GET /v1/agents/{agent_id}/logs`                          | `GET /v1/projects/{project_id}/agents/{agent_id}/logs`                                 | C-32        | 同上                                                                   |
| 19  | `GET /v1/alert-rules`                                     | `GET /v1/projects/{project_id}/alert-rules`                                            | C-34        | 加 `project_id` 段                                                     |
| 20  | `PATCH /v1/alert-rules/{rule_id}`                         | `PATCH /v1/projects/{project_id}/alert-rules/{rule_id}`                                | C-34        | 同上                                                                   |
| 21  | `DELETE /v1/alert-rules/{rule_id}`                        | `DELETE /v1/projects/{project_id}/alert-rules/{rule_id}`                               | C-34        | 同上                                                                   |
| 22  | `GET /v1/calls`                                           | `GET /v1/projects/{project_id}/calls`                                                  | C-35        | 加 `project_id` 段                                                     |
| 23  | `GET /v1/events/stream`                                   | `GET /v1/projects/{project_id}/events/stream`                                          | C-36        | 加 `project_id` 段                                                     |
| 24  | `GET /v1/orchestrations/{orc_id}`                         | `GET /v1/projects/{project_id}/orchestrations/{orc_id}`                                | C-37        | 加 `project_id` 段                                                     |
| 25  | `POST /v1/orchestrations/{orc_id}/validate`               | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/validate`                      | C-37        | 同上                                                                   |
| 26  | `POST /v1/orchestrations/{orc_id}/run`                    | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/run`                           | C-37        | 同上                                                                   |

### 10.1 **保持不变**的路径（B 类 / C 类）

这些路径在旧文档中就已经正确，本轮**不动**：

| 路径                                   | 为什么不变                       |
| -------------------------------------- | -------------------------------- |
| `POST /v1/agents/{agent_id}/heartbeat` | 智能体自持路径，不依赖项目上下文 |
| `POST /v1/agents/{agent_id}/status`    | 同上                             |
| `GET /v1/agents/{agent_id}/config`     | 同上                             |
| `PUT /v1/agents/{agent_id}/config`     | 同上                             |
| `POST /v1/agents/{agent_id}/events`    | 同上                             |
| `GET /v1/tasks/{task_id}`              | 全局资源，`tsk_` 全局唯一        |
| `POST /v1/tasks/{task_id}/cancel`      | 同上                             |
| `GET /v1/calls/{trace_id}`             | 全局资源，`tr_` 全局唯一         |
| `POST /v1/alerts/{alert_id}/ack`       | 全局资源，`alt_` 全局唯一        |

### 10.2 旧文档中**被废弃**的路径（不迁移）

| 旧路径                                         | 处置         | 理由                                                                                                                                        |
| ---------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/health`                               | **删除**     | 平台自身存活探针不对外；用 K8s readiness/liveness 或 `GET /v1/projects` 的 401 区分                                                         |
| `POST /v1/invoke`                              | **删除**     | 无 `agent_id` 的"匿名调用"无法定位路由目标（灰度路由需要 `agent_id`）                                                                       |
| `GET /v1/ws/events`                            | **删除**     | WebSocket 通道**不属于本契约**。实时事件统一走 SSE `GET /v1/projects/{project_id}/events/stream`（见 [stream-async.md](./stream-async.md)） |
| `GET /v1/projects/{id}/topology`               | **重命名**   | `{id}` → `{project_id}`（C-37 统一参数名）                                                                                                  |
| `GET /v1/projects/prj_01H/agents/register`     | **示例改写** | 只是文档里的示例 URL，改为 `{project_id}` 占位符                                                                                            |
| `GET /v1/tasks/task_001` / `/v1/tasks/tsk_01H` | **示例改写** | 只是文档里的示例值，改为 `{task_id}` 占位符                                                                                                 |

### 10.3 迁移期策略

| 项                   | 结论                                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| 是否提供旧路径兼容层 | **不提供**。平台尚未发布 v1，不存在需要保护的存量客户端                |
| 旧路径的响应         | 旧路径**不存在**于 OpenAPI，网关直接返回 `404`（`10004`）              |
| 迁移检查             | CI 检索 `docs/`（不含 `_archive/`）中的旧路径字面量，出现即失败（§12） |

---

## 11. 端点分组速查

| 分组            | operationId                                                                                                                                                                                                                                                                                        | 端点数 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 项目            | `createProject` `listProjects` `getProject` `updateProject` `deleteProject`                                                                                                                                                                                                                        | 5      |
| 环境            | `listEnvironments` `createEnvironment` `updateEnvironment` `deleteEnvironment`                                                                                                                                                                                                                     | 4      |
| 成员            | `listMembers` `upsertMember` `removeMember`                                                                                                                                                                                                                                                        | 3      |
| 注册与生命周期  | `registerAgent` `validateManifest` `listProjectAgents` `getAgent` `updateAgent` `deleteAgent` `listAgentVersions` `createAgentVersion` `getAgentVersion` `deprecateAgentVersion` `enableDeployment` `disableDeployment` `offlineAgent` `onlineAgent` `updateDeployment` `heartbeat` `reportStatus` | 17     |
| 凭证 / 自举凭证 | `listCredentials` `createCredential` `rotateCredential` `revokeCredential` `createBootstrapCredential` `listBootstrapCredentials` `revokeBootstrapCredential`                                                                                                                                      | 7      |
| 调用与任务      | `invokeAgent` `invokeAgentStream` `debugAgent` `getTask` `cancelTask`                                                                                                                                                                                                                              | 5      |
| 观测            | `getAgentMetrics` `getAgentLogs` `listCalls` `getCallTrace` `getTopology` `getProjectOverview`                                                                                                                                                                                                     | 6      |
| 告警 / 审计     | `listAlertRules` `createAlertRule` `updateAlertRule` `deleteAlertRule` `listAlerts` `ackAlert` `listAuditEvents`                                                                                                                                                                                   | 7      |
| 配置 / 事件     | `getAgentConfig` `putAgentConfig` `reportAgentEvent` `streamEvents`                                                                                                                                                                                                                                | 4      |
| 编排            | `listOrchestrations` `createOrchestration` `getOrchestration` `updateOrchestration` `validateOrchestration` `runOrchestration` `listOrchestrationExecutions`                                                                                                                                       | 7      |
| **合计**        |                                                                                                                                                                                                                                                                                                    | **65** |

> 分组边界与 [roles-permissions.md §3](../security/roles-permissions.md) 的小节一一对应，
> 两处的分组编号可直接对照。

---

## 12. CI 机检项

以下检查必须全部通过才能合并（脚本：`docs/contracts/verify-contracts.py`）。

| 编号       | 检查             | 判据                                                                                                                                     |
| ---------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **AI-C1**  | 端点清单三方一致 | OpenAPI operation 集合 == 本文档 §4 清单 == roles-permissions §3 矩阵，**三者差集为空**                                                  |
| **AI-C2**  | 清单行数         | 本文档 §4 恰好 **65** 行，且 `operationId` 无重复                                                                                        |
| **AI-C3**  | 无孤儿端点       | OpenAPI 中每个 operation 都在本文档 §4 出现，**反之亦然**                                                                                |
| **AI-C4**  | 分页归属         | 带 `page` / `page_size` 的 operation **只能是 GET**；分页端点数 == **13**                                                                |
| **AI-C5**  | 幂等归属         | 带 `Idempotency-Key` 的 operation 集合 == `{registerAgent, invokeAgent}`                                                                 |
| **AI-C6**  | 主体归属         | 非 User-only 主体的 operation 集合 == `{13,14}`（Bootstrap+User）、`{28,29,57}`（Agent-only）、`{55}`（Agent+User）；User-only == **59** |
| **AI-C7**  | 旧路径清零       | `docs/`（不含 `_archive/`）中检索 §10 的 26 条旧路径字面量，命中数 == **0**                                                              |
| **AI-C8**  | 权限点合法       | §4 权限点列的每个值都存在于 roles-permissions §2 的权限点表中                                                                            |
| **AI-C9**  | 限流维度合法     | §4 限流列的每个维度编号都 ∈ {D1…D6}                                                                                                      |
| **AI-C10** | 错误码闭环       | 引用到的错误码都存在于 `error-codes.yaml`（由 `verify-contracts.py` V3a 覆盖）                                                           |

> **规则 AI-22**：新增端点时，**先改 `openapi.yaml`**，再改本文档 §4 清单，
> 再改 `roles-permissions.md` §3 矩阵——三处缺一，AI-C1 即失败。
> 顺序反过来做会产生孤儿端点，必须回滚重来。

---

## 13. 自检清单

新增或修改端点时逐条确认：

- [ ] `openapi.yaml` 已更新并通过 `openapi-spec-validator`
- [ ] 本文档 §4 清单已加行，且分页/幂等/主体/限流四列填写正确
- [ ] `roles-permissions.md` §3 矩阵已加行、§5.3 映射表已更新
- [ ] 权限点已在 `roles-permissions.md` §2 定义（不允许在 §3 现场造点）
- [ ] 错误码已进 `error-codes.yaml`，且 `code → HTTP` 唯一
- [ ] 该 operationId 已出现在 `verify-contracts.py` 的 AI-C1 集合检查中
- [ ] 写操作是否需要 `Idempotency-Key`？需要则已加入 §5 的适用范围
- [ ] 集合端点是否分页？分页端点数同步更新
- [ ] 非 User 主体的端点是否写明了凭据作用域与失败码？
- [ ] 是否触发了新的限流维度？已更新 §7
- [ ] 响应是否遵守统一包络 6 字段？失败时 `data` 是否为 `null`？
