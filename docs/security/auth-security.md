# 认证与凭据安全

> 平台 5 类认证主体、凭据形态、Agent Key / bootstrap key 生命周期、请求签名与凭据轮换的**唯一真源**；接口与错误码由 OpenAPI 与 `error-codes.yaml` 承载，本文档只做解释与约束。

**真源状态**：本文档是「认证主体 → 凭据 → 接口」映射、JWT claim 规范、Agent Key 生命周期的唯一真源；错误码数值引用 [error-codes.yaml](../contracts/error-codes.yaml)，接口路径与 `security` 字段引用 [openapi.yaml](../contracts/openapi.yaml)，两者与本文档不一致时以契约为准并回改本文档。

## 相关

- [角色与权限](./roles-permissions.md) —— 角色 → 权限点映射的唯一真源
- [限流与配额](./rate-quota.md) —— `10006` / `40007` 的触发边界与存储位置
- [密钥与配置](./secrets-config.md) —— `secret_ref` 语法、信封加密、配置 6 层合并
- [威胁模型](./threat-model.md) —— 认证链路的攻击面与残余风险
- [ADR-0006 认证方案](../adr/0006-authentication-scheme.md) —— 本文档的上游决策
- [多租户隔离](../domain/tenancy-isolation.md) —— `ctx` 构造与 RLS 兜底
- [错误码真源](../contracts/error-codes.yaml) —— `4xxxx` 分区码位

---

## 1. 认证主体与凭据矩阵（唯一真源）

平台有 **5 类**认证主体。其中 4 类是"调用方 → 平台"方向，1 类是"平台 → 智能体"方向。

| #   | 主体              | 凭据                                | 请求头                            | 方向          | 适用范围                                         | 是否参与 RBAC |
| --- | ----------------- | ----------------------------------- | --------------------------------- | ------------- | ------------------------------------------------ | ------------- |
| 1   | `user`            | OIDC JWT                            | `Authorization: Bearer <jwt>`     | 调用方 → 平台 | 控制台与外部调用方                               | **是**        |
| 2   | `agent`           | Agent Key                           | `X-Agent-Key`                     | 调用方 → 平台 | 智能体自身的注册 / 心跳 / 状态 / 配置 / 事件上报 | **否**        |
| 3   | `agent-bootstrap` | 租户级 bootstrap key                | `X-Agent-Key`（同一头，语义不同） | 调用方 → 平台 | 首次注册与 Manifest 校验                         | **否**        |
| 4   | `internal`        | 服务间令牌（opaque）                | `Authorization: Bearer <opaque>`  | 调用方 → 平台 | 平台内部服务互调                                 | **否**        |
| 5   | `platform→agent`  | 出向凭证（api_key / oauth2 / mtls） | `Authorization` + `X-Platform-*`  | 平台 → 智能体 | 平台调用智能体能力                               | **否**        |

> **规则 AS-01**：主体 1~4 在 OpenAPI 中各有一个 `securityScheme`（`userJwt` / `agentKey` / `agentBootstrapKey` / `internalToken`）。主体 5 **不在** `securitySchemes` 中——它的方向相反，且由 Manifest 的 `auth` 段声明。
>
> **规则 AS-02**：`internalToken` 当前**不对应任何对外 operation**，仅在 `securitySchemes` 中声明。内部 RPC 不在本契约范围内（[ADR-0014](../adr/0014-platform-is-not-an-agent.md)）。

### 1.1 同一请求头承载两种语义

`X-Agent-Key` 同时承载主体 2 与主体 3。服务端按 `agent_credentials_inbound` 的 `type` 与 `scope` 分流：

| `type`      | `scope`  | 判定结果       | 允许的接口                                                           |
| ----------- | -------- | -------------- | -------------------------------------------------------------------- |
| `bootstrap` | `tenant` | bootstrap 主体 | `registerAgent` / `validateManifest`                                 |
| `api_key`   | `agent`  | Agent 主体     | `heartbeat` / `reportStatus` / `reportAgentEvent` / `getAgentConfig` |
| `api_key`   | `tenant` | **非法组合**   | 拒绝，`40008`                                                        |
| `bootstrap` | `agent`  | **非法组合**   | 拒绝，`40008`                                                        |

> **规则 AS-03**：二者**不得互相降级**——bootstrap key 不能用于心跳与状态上报，Agent Key 也不能用于注册。降级会让"已注册智能体"反过来伪造"新智能体注册"。

### 1.2 逐接口认证矩阵

下表覆盖 OpenAPI 全部 **65 个 operation**。`scheme` 列的取值直接对应 [openapi.yaml](../contracts/openapi.yaml) 的 `security` 字段；未显式声明的 operation 走全局默认 `security: [userJwt]`。

| #   | operationId                   | METHOD + 路径                                                                   | scheme                           | 主体                   | 附加校验                                                                                 |
| --- | ----------------------------- | ------------------------------------------------------------------------------- | -------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------- |
| 1   | `createProject`               | `POST /v1/projects`                                                             | `userJwt`                        | user                   | 目标租户 = `tenant_id` claim；**租户作用域**（AS-34 修订 / RP-15），租户零项目时自举放行 |
| 2   | `listProjects`                | `GET /v1/projects`                                                              | `userJwt`                        | user                   | **租户作用域**（AS-34 修订 / RP-15）；仅返回本人为成员的项目                             |
| 3   | `getProject`                  | `GET /v1/projects/{project_id}`                                                 | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 4   | `updateProject`               | `PATCH /v1/projects/{project_id}`                                               | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 5   | `deleteProject`               | `DELETE /v1/projects/{project_id}`                                              | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 6   | `listEnvironments`            | `GET /v1/projects/{project_id}/environments`                                    | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 7   | `createEnvironment`           | `POST /v1/projects/{project_id}/environments`                                   | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 8   | `updateEnvironment`           | `PATCH /v1/projects/{project_id}/environments/{env_id}`                         | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 9   | `deleteEnvironment`           | `DELETE /v1/projects/{project_id}/environments/{env_id}`                        | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 10  | `listMembers`                 | `GET /v1/projects/{project_id}/members`                                         | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 11  | `upsertMember`                | `PUT /v1/projects/{project_id}/members/{user_id}`                               | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 12  | `removeMember`                | `DELETE /v1/projects/{project_id}/members/{user_id}`                            | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 13  | `registerAgent`               | `POST /v1/projects/{project_id}/agents/register`                                | `agentBootstrapKey` \| `userJwt` | agent-bootstrap / user | bootstrap key 租户 = 路径项目租户                                                        |
| 14  | `validateManifest`            | `POST /v1/projects/{project_id}/agents/validate`                                | `agentBootstrapKey` \| `userJwt` | agent-bootstrap / user | 同上；纯只读，不写审计                                                                   |
| 15  | `listProjectAgents`           | `GET /v1/projects/{project_id}/agents`                                          | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 16  | `getAgent`                    | `GET /v1/projects/{project_id}/agents/{agent_id}`                               | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 17  | `updateAgent`                 | `PATCH /v1/projects/{project_id}/agents/{agent_id}`                             | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 18  | `deleteAgent`                 | `DELETE /v1/projects/{project_id}/agents/{agent_id}`                            | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 19  | `listAgentVersions`           | `GET /v1/projects/{project_id}/agents/{agent_id}/versions`                      | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 20  | `createAgentVersion`          | `POST /v1/projects/{project_id}/agents/{agent_id}/versions`                     | `userJwt`                        | user                   | 破坏性变更需 `allow_breaking=true` + 管理员角色                                          |
| 21  | `getAgentVersion`             | `GET /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}`         | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 22  | `deprecateAgentVersion`       | `POST .../versions/{version_id}/deprecate`                                      | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 23  | `enableDeployment`            | `POST .../deployments/{deployment_id}/enable`                                   | `userJwt`                        | user                   | 项目成员校验；部署必须属于该 project + agent                                             |
| 24  | `disableDeployment`           | `POST .../deployments/{deployment_id}/disable`                                  | `userJwt`                        | user                   | 项目成员校验；部署必须属于该 project + agent                                             |
| 25  | `offlineAgent`                | `POST .../agents/{agent_id}/offline`                                            | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 26  | `onlineAgent`                 | `POST .../agents/{agent_id}/online`                                             | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 27  | `updateDeployment`            | `PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}` | `userJwt`                        | user                   | 项目成员校验；权重调整立即生效                                                           |
| 28  | `heartbeat`                   | `POST /v1/agents/{agent_id}/heartbeat`                                          | `agentKey`                       | agent                  | **key 反查 agent_id**，路径只作一致性校验；路径**无** `project_id`（AS-33）              |
| 29  | `reportStatus`                | `POST /v1/agents/{agent_id}/status`                                             | `agentKey`                       | agent                  | 同上                                                                                     |
| 30  | `listCredentials`             | `GET .../agents/{agent_id}/credentials`                                         | `userJwt`                        | user                   | 仅返回 `key_prefix`                                                                      |
| 31  | `createCredential`            | `POST .../agents/{agent_id}/credentials`                                        | `userJwt`                        | user                   | 明文仅本次返回                                                                           |
| 32  | `rotateCredential`            | `POST .../credentials/{cred_id}/rotate`                                         | `userJwt`                        | user                   | 双活窗口内新旧均有效                                                                     |
| 33  | `revokeCredential`            | `DELETE .../credentials/{cred_id}`                                              | `userJwt`                        | user                   | 立即失效                                                                                 |
| 34  | `createBootstrapCredential`   | `POST /v1/projects/{project_id}/bootstrap-credentials`                          | `userJwt`                        | user                   | 仅 `project_owner`；明文仅本次返回；有效期服务端定死                                     |
| 35  | `listBootstrapCredentials`    | `GET /v1/projects/{project_id}/bootstrap-credentials`                           | `userJwt`                        | user                   | 仅 `project_owner`；只返回 `key_prefix`                                                  |
| 36  | `revokeBootstrapCredential`   | `DELETE /v1/projects/{project_id}/bootstrap-credentials/{cred_id}`              | `userJwt`                        | user                   | 仅 `project_owner`；立即失效                                                             |
| 37  | `invokeAgent`                 | `POST .../agents/{agent_id}/invoke`                                             | `userJwt`                        | user                   | 写 `call_records.caller_id`                                                              |
| 38  | `invokeAgentStream`           | `POST .../agents/{agent_id}/invoke/stream`                                      | `userJwt`                        | user                   | 同上                                                                                     |
| 39  | `debugAgent`                  | `POST .../agents/{agent_id}/debug`                                              | `userJwt`                        | user                   | 仅 dev / test，其余 `40005`                                                              |
| 40  | `getTask`                     | `GET /v1/tasks/{task_id}`                                                       | `userJwt`                        | user                   | 反查 `project_id` 后校验                                                                 |
| 41  | `cancelTask`                  | `POST /v1/tasks/{task_id}/cancel`                                               | `userJwt`                        | user                   | 反查 `project_id` 后校验                                                                 |
| 42  | `getAgentMetrics`             | `GET .../agents/{agent_id}/metrics`                                             | `userJwt`                        | user                   | 强制注入 tenant 过滤                                                                     |
| 43  | `getAgentLogs`                | `GET .../agents/{agent_id}/logs`                                                | `userJwt`                        | user                   | 返回内容已脱敏                                                                           |
| 44  | `listCalls`                   | `GET /v1/projects/{project_id}/calls`                                           | `userJwt`                        | user                   | invoker 强制 `caller_id` 过滤                                                            |
| 45  | `getCallTrace`                | `GET /v1/calls/{trace_id}`                                                      | `userJwt`                        | user                   | 反查 `project_id` 后校验                                                                 |
| 46  | `getTopology`                 | `GET /v1/projects/{project_id}/topology`                                        | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 47  | `getProjectOverview`          | `GET /v1/projects/{project_id}/overview`                                        | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 48  | `listAlertRules`              | `GET /v1/projects/{project_id}/alert-rules`                                     | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 49  | `createAlertRule`             | `POST /v1/projects/{project_id}/alert-rules`                                    | `userJwt`                        | user                   | `expr` 由平台预置                                                                        |
| 50  | `updateAlertRule`             | `PATCH .../alert-rules/{rule_id}`                                               | `userJwt`                        | user                   | 同上                                                                                     |
| 51  | `deleteAlertRule`             | `DELETE .../alert-rules/{rule_id}`                                              | `userJwt`                        | user                   | 同上                                                                                     |
| 52  | `listAlerts`                  | `GET /v1/projects/{project_id}/alerts`                                          | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 53  | `ackAlert`                    | `POST /v1/alerts/{alert_id}/ack`                                                | `userJwt`                        | user                   | 反查 `project_id` 后校验                                                                 |
| 54  | `listAuditEvents`             | `GET /v1/projects/{project_id}/audit-events`                                    | `userJwt`                        | user                   | 仅 owner / admin / operator                                                              |
| 55  | `getAgentConfig`              | `GET /v1/agents/{agent_id}/config`                                              | `agentKey` \| `userJwt`          | agent / user           | **key 反查 agent_id**；支持 `If-None-Match`                                              |
| 56  | `putAgentConfig`              | `PUT /v1/agents/{agent_id}/config`                                              | `userJwt`                        | user                   | 写部署层配置项                                                                           |
| 57  | `reportAgentEvent`            | `POST /v1/agents/{agent_id}/events`                                             | `agentKey`                       | agent                  | **key 反查 agent_id**；路径**无** `project_id`（AS-33）                                  |
| 58  | `streamEvents`                | `GET /v1/projects/{project_id}/events/stream`                                   | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 59  | `listOrchestrations`          | `GET /v1/projects/{project_id}/orchestrations`                                  | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 60  | `createOrchestration`         | `POST /v1/projects/{project_id}/orchestrations`                                 | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 61  | `getOrchestration`            | `GET .../orchestrations/{orc_id}`                                               | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 62  | `updateOrchestration`         | `PATCH .../orchestrations/{orc_id}`                                             | `userJwt`                        | user                   | 项目成员校验                                                                             |
| 63  | `validateOrchestration`       | `POST .../orchestrations/{orc_id}/validate`                                     | `userJwt`                        | user                   | 纯只读，不写审计                                                                         |
| 64  | `runOrchestration`            | `POST .../orchestrations/{orc_id}/run`                                          | `userJwt`                        | user                   | 提交 Temporal workflow                                                                   |
| 65  | `listOrchestrationExecutions` | `GET .../orchestrations/{orc_id}/executions`                                    | `userJwt`                        | user                   | 只读执行态镜像                                                                           |

> **规则 AS-04**：本表与 [openapi.yaml](../contracts/openapi.yaml) 的 `security` 字段**双向一一对应**。新增或修改 operation 时两侧必须同改，CI 可比对。

---

## 2. 认证流水线（固定 7 步）

请求按固定顺序处理，**先认证、后授权、最后限流与配额**。前一步失败即短路，不进入后续步骤。

| 步骤 | 判定内容                                          | 失败错误码                            | 关键规则                              |
| ---- | ------------------------------------------------- | ------------------------------------- | ------------------------------------- |
| 1    | 认证：凭据存在、格式合法、未过期、未吊销          | `40002` / `40006` / `40008` / `20004` | 失败则**无法反查主体**                |
| 2    | 主体定位：反查 `agent_id` / `sub`，与路径参数比对 | `40009`                               | 仅在第 1 步成功后执行                 |
| 3    | 租户边界：主体租户 = 资源租户                     | `40003`                               | 跨租户命中写审计                      |
| 4    | 项目边界：主体是目标项目成员                      | `40001`                               | `project_members` 查询                |
| 5    | 角色权限：角色包含所需权限点                      | `40004`                               | 语义严格限定为 RBAC 失败              |
| 6    | 环境边界：目标环境允许该操作                      | `40005`                               | 如 debug 仅 dev/test                  |
| 7    | 限流 / 配额：短窗口速率 + 长窗口配额              | `10006` / `40007`                     | 详见 [rate-quota.md](./rate-quota.md) |

> **规则 AS-05**：第 1 步失败时**不得**返回 `40009`。凭据无效时无从反查主体，也就无从判断路径里的 `agent_id` 是否匹配；此时必须返回 `40008`。
>
> **规则 AS-06**：第 3 步判定跨租户时，除返回 `40003` 外必须写一条 `audit_events`，`action=tenant_boundary.violation`（[多租户隔离 §R-07](../domain/tenancy-isolation.md)）。

### 2.1 Agent Key 定位原则

> **服务端一律以 key 反查出的 `agent_id` 为准，不信任 URL 路径中的 `agent_id`。**

```
1. 从请求头取 X-Agent-Key
2. 校验格式：前缀 ak_ + key_prefix 段 + 随机段
3. 计算 `key_lookup = HMAC-SHA256(pepper, key)`，在 agent_credentials_inbound 中按 key_lookup 定位候选行
4. 命中 → 得到 agent_id、tenant_id、scope、type
5. 与 URL 路径中的 agent_id 比对
6. 不一致 → 40009 AGENT_KEY_MISMATCH
```

| 场景                                    | 结果                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| key 不存在 / 已吊销 / 已过期 / 格式非法 | `40008 AGENT_KEY_INVALID`（401），`details.reason ∈ {not_found, revoked, expired, malformed}` |
| key 有效但与路径 `agent_id` 不一致      | `40009 AGENT_KEY_MISMATCH`（403），`details.agent_id` = **key 反查出的** agent_id             |
| key 有效且一致                          | 继续第 3 步（租户边界）                                                                       |

> **规则 AS-07**：绝不允许用路径里的 `agent_id` 去查租户——否则伪造的路径参数就能决定数据范围。
>
> **规则 AS-08**：心跳、状态、配置拉取、事件上报四类接口的路径**不含** `project_id`（C-39），因为 Agent Key 已唯一确定智能体。

### 2.2 无 `project_id` 端点的上下文形状（C-85）

`heartbeat` / `reportStatus` / `reportAgentEvent` / `getAgentConfig` 四类端点**没有**项目边界
（规则 AS-08）。此时 `RequestContext.project_id`
（见 [多租户隔离 R-06](../domain/tenancy-isolation.md)）
**恒为空串 `""`**，而不是 `undefined`、不是 `null`、也不是某个占位符。

| 主体                    | 路径含 `project_id`？    | `ctx.project_id`             | 项目边界校验                            |
| ----------------------- | ------------------------ | ---------------------------- | --------------------------------------- |
| `user`                  | 是                       | 路径里的 `project_id`        | `project_members` 查询，失败 `40001`    |
| `user`                  | **否**（租户作用域端点） | **空串 `""`**                | 跳过（无项目边界可校验，见 AS-34 修订） |
| `agent`                 | 是                       | 路径里的 `project_id`        | 跳过（Agent 主体不参与 RBAC）           |
| `agent`                 | **否**                   | **空串 `""`**                | 跳过（无项目边界可校验）                |
| `agent-bootstrap`       | 是                       | 路径里的 `project_id`        | 跳过                                    |
| `internal` / `platform` | 视端点而定               | 路径里的 `project_id` 或空串 | 按端点语义                              |

> **规则 AS-33**：`ctx.project_id` 为空串时，**任何按 `project_id` 过滤的仓储查询必须命中 0 行**——
> 空串永远不是合法的 `project_id`（合法格式为 `prj_<ULID26>`），所以它天然 **fail-closed**。
> 明确禁止把空串当作"不过滤"或"任意项目"；仓储若需要项目维度，**必须**显式拒绝空串并返回错误，
> **不得**静默放宽为租户级查询。
> **租户作用域端点不违反本规则**：`listProjects` 的查询**不按 `project_id` 过滤**——
> 它按 `tenant_id` + **当前用户作为成员**（`project_members`）过滤，
> 是"本租户内我参与的项目"，不是"任意项目"。
>
> **规则 AS-34**：`project_id` 的**必填性**按主体判定，而不是按路径判定：
> `user` 主体在任何端点都必须有项目上下文（缺失 → `10001 INVALID_PARAM`）；
> `agent` 主体在**不含** `project_id` 的端点上允许缺失（`ctx.project_id = ""`）。
> 这与认证流水线的顺序一致——**先认证（第 1~2 步）再校验项目边界（第 4 步）**：
> 凭据无效时必须先返回 `40008`，而不是先因路径缺参返回 `10001`。
>
> **AS-34 修订（租户作用域端点）**：`POST /v1/projects` 与 `GET /v1/projects` 是
> **租户作用域端点**（见 [api-index.md AI-25](../contracts/api-index.md) 与
> [roles-permissions.md RP-15](./roles-permissions.md)）——它们操作的**就是「租户下的项目
> 集合本身」**，没有项目，也**反查不出**归属项目。对这两个端点：
>
> - `ctx.project_id` **恒为空串 `""`**（不是 `10001`）；
> - **不执行**项目边界校验（无项目可校验），因此也**不会**返回 `40001 PROJECT_FORBIDDEN`；
> - 授权改走 [RP-15](./roles-permissions.md) 的租户作用域判定：角色取本租户内全部项目的
>   成员行角色**并集**，租户零项目时**自举**放行 `project:create` / `project:read`；
> - 租户边界（`ctx.tenant_id`）、输入校验（CT-31）与"项目至少留一个 owner"等不变量
>   **一律不放宽**。
>
> 这是 AS-34 的**唯一**例外：其余 `user` 主体的端点仍然必须带项目上下文。

**为什么用空串而不是把 `project_id` 改成可选字段**：`RequestContext` 被所有仓储方法强制首参
（[多租户隔离 R-06](../domain/tenancy-isolation.md)），它的目的之一就是让"忘记加范围条件"
变成**编译错误**。把字段改成 `project_id?: string` 会让**每一个**仓储都多出一条
"这一列到底有没有项目范围"的分支——而空串把这条分支变成了一条**恒定安全**的默认值：
拼进 `WHERE project_id = $n` 必然 0 行，不存在"忘了判空导致跨项目泄漏"的可能。

---

## 3. JWT claims 规范（`user` 主体）

平台**不建 users 表**（C-46）。用户身份一律来自外部 IdP（OIDC）签发的 JWT。

### 3.1 必填 claims

| claim       | 类型     | 语义                                                                                                 | 校验                                                                                    |
| ----------- | -------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `sub`       | string   | OIDC 用户唯一标识。平台内所有"人"的标识都用它                                                        | 非空；与 `projects.owner_id` / `project_members.user_id` / `audit_events.actor_id` 同域 |
| `tenant_id` | string   | 用户所属租户，`tn_` 前缀                                                                             | 非空；须与目标资源租户一致                                                              |
| `roles`     | string[] | 角色集合，取值 ⊆ `project_owner` / `project_admin` / `developer` / `operator` / `invoker` / `viewer` | 元素必须是闭集内值，**未知值忽略而非报错**（避免 IdP 升级即全站 403）                   |
| `projects`  | string[] | 用户有成员关系的项目 ID 列表，`prj_` 前缀                                                            | 非空数组；与 `project_members` 交叉核对                                                 |

### 3.2 建议 claims

| claim | 类型               | 语义                                                     |
| ----- | ------------------ | -------------------------------------------------------- |
| `exp` | number             | 过期时间（秒，Unix epoch）。过期 → `40006 TOKEN_EXPIRED` |
| `iat` | number             | 签发时间（秒）                                           |
| `iss` | string             | 签发方，必须等于 `AUTH_OIDC_ISSUER`                      |
| `aud` | string \| string[] | 受众，必须包含 `AUTH_OIDC_AUDIENCE`（默认 `agentvisor`） |

### 3.3 校验顺序

```
1. 取 Authorization: Bearer <jwt>；缺失或格式非法 → 40002
2. 验签（JWKS / AUTH_OIDC_JWKS_URL），签名不通过 → 40002
3. 校验 iss → 不匹配 → 40002
4. 校验 aud → 不包含 → 40002
5. 校验 exp → 已过期 → 40006（retryable=true，刷新后重试）
6. 取 sub / tenant_id / roles / projects；sub 或 tenant_id 缺失 → 40002
```

> **规则 AS-09**：`exp` 过期与签名无效**不合并**：前者是 `40006`（401，可刷新重试），后者是 `40002`（401，不可重试）。
>
> **规则 AS-10**：JWKS 拉取失败时是否放行旧缓存由 `AUTH_JWKS_REFRESH_FAILOPEN` 控制，默认 `false`；**`prod` 必须为 `false`**（[配置清单 §9](../operations/config-env.md)）。放行旧缓存意味着已吊销的令牌在一段时间内仍可用。
>
> **规则 AS-11**：`projects` claim 与 `project_members` 表的关系是"**claim 是缓存，表是真源**"。平台的角色判定以 `project_members` 为准——成员被移除后，claim 尚未过期也不能再访问该项目。

---

## 4. OIDC 集成

| 项        | 取值来源                                  | 说明                             |
| --------- | ----------------------------------------- | -------------------------------- |
| Issuer    | `AUTH_OIDC_ISSUER`（必填）                | 校验 `iss` claim（**精确匹配**） |
| Audience  | `AUTH_OIDC_AUDIENCE`（默认 `agentvisor`） | 校验 `aud` claim                 |
| JWKS 地址 | `AUTH_OIDC_JWKS_URL`（必填）              | 验签公钥来源                     |

> **Issuer 与 JWKS 地址可以不同源**：`iss` 是令牌里的**声明**，校验它只需要一个字符串常量；
> JWKS 是**平台进程要去拉的东西**，地址必须从平台所在网络可达。
> 本地 compose 栈里就是典型例子：issuer 是对外地址 `http://localhost:8081/realms/agentvisor`
> （控制台在浏览器里拿令牌，签发的 `iss` 就是它），而 JWKS 走容器网络名
> `http://keycloak:8080/realms/agentvisor/protocol/openid-connect/certs`
> （平台容器里的 `localhost` 是它自己，指向宿主必然连不上）。
> | JWKS 缓存 | `AUTH_JWKS_CACHE_SEC`（默认 `300` 秒） | 轮换后最长 5 分钟旧 key 仍被接受 |
> | 控制台 client id | `AUTH_OIDC_CLIENT_ID` | 浏览器端使用 |
> | 刷新失败放行 | `AUTH_JWKS_REFRESH_FAILOPEN`（默认 `false`） | `prod` 禁止开启 |

> **规则 AS-12**：平台**不实现**登录、密码、MFA、会话。用户交互式认证完全在 IdP 侧完成；平台只做 token 校验与授权。
>
> **规则 AS-13**：成员关系同步无邀请态——成员由 IdP 侧同步后直接写入 `project_members`（`upsertMember` 描述）。平台不维护"待接受邀请"状态。

---

## 5. Agent Key 生命周期

### 5.1 格式与存储

| 项       | 规则                                                                                                                  |
| -------- | --------------------------------------------------------------------------------------------------------------------- |
| 格式     | `key = <AUTH_AGENT_KEY_PREFIX>_<4 位十六进制前缀段>_<32 位十六进制随机段>`，例：`ak_live_ab12_<32 hex>`               |
| 前缀段   | `key_prefix = <AUTH_AGENT_KEY_PREFIX>_<4 位十六进制前缀段>`，例：`ak_live_ab12`。**只用于展示与人工比对，不参与反查** |
| 前缀来源 | `AUTH_AGENT_KEY_PREFIX`（默认 `ak_`）。配置值末尾的下划线会被去掉，避免拼出 `ak__ab12` 这种双下划线                   |
| 平台存储 | **只存** `key_hash`（argon2id，单向不可逆）+ `key_lookup`（HMAC-SHA256 确定性反查键）+ `key_prefix`（展示用）         |
| 永不存储 | 明文。平台**任何接口**都不返回明文或哈希                                                                              |
| pepper   | `AUTH_AGENT_KEY_PEPPER`（密钥服务提供，180 天轮换）。轮换 pepper 意味着**所有已有 Agent Key 全部失效**，需整体重发    |

> **规则 AS-14**：`key_hash` 使用 argon2id 且带 pepper。pepper 泄露前，单靠数据库中的哈希无法离线爆破出可用的 key（哈希不可逆 + pepper 不在库中）。

> **pepper 的混合方式（实现口径）**：`node-argon2` 没有原生的 pepper 参数，所以 pepper 以**拼进密码材料**的方式生效——
>
> ```text
> key_hash   = argon2id(password = pepper ‖ 明文 key)      ← pepper 直接拼在明文前面
> key_lookup = HMAC-SHA256(key = pepper, message = 明文 key)
> ```
>
> 两条路径**共用同一把 pepper**，因此 pepper 一变，历史凭证全部失效（只能整体轮换重发）。pepper **不入库**，只存在于密钥服务与进程内存中。

### 5.2 状态机

| `status`  | 含义                        | 校验结果                    |
| --------- | --------------------------- | --------------------------- |
| `active`  | 生效中                      | 通过                        |
| `revoked` | 已吊销                      | `40008`（`reason=revoked`） |
| `expired` | 已过期（`expires_at` 已过） | `40008`（`reason=expired`） |

到期判定**在读取时按 `expires_at` 实时计算**，不依赖定时任务改状态；定时任务只做数据收敛。

### 5.3 生命周期操作

| 操作 | 端点                                          | 效果                                                            |
| ---- | --------------------------------------------- | --------------------------------------------------------------- |
| 创建 | `POST .../credentials`（`direction=inbound`） | 平台生成明文，**仅本次响应返回**                                |
| 轮换 | `POST .../credentials/{cred_id}/rotate`       | 生成新凭证；旧凭证进入双活窗口（见 §8）                         |
| 吊销 | `DELETE .../credentials/{cred_id}`            | `status=revoked`，记录 `revoked_at`。**立即失效**，用于泄漏应急 |
| 过期 | 自动                                          | `expires_at` 到达即失效                                         |

入向凭证的**签发闭集**（AS-27）：

| 字段         | 入向创建端点的取值                                     | 越界时的结果                                         |
| ------------ | ------------------------------------------------------ | ---------------------------------------------------- |
| `direction`  | 只能是 `inbound`                                       | `10001`，`details.field = "direction"`               |
| `type`       | **只能是 `api_key`**                                   | `10001`，`details.field = "type"`                    |
| `secret_ref` | **不接受**（凭证本体在智能体手里，平台不引用密钥服务） | `10001`，`details.field = "secret_ref"`              |
| `header`     | **不接受**（权威来源是 Manifest 的 `auth.header`）     | `10001`，`details.field = "header"`                  |
| `expires_at` | 可选；缺省按 `AUTH_AGENT_KEY_TTL_SEC` 推导             | 非法时间戳 → `10001`，`details.field = "expires_at"` |

> **规则 AS-27**：入向凭证的**创建端点只签发 `api_key`**。
>
> DDL 允许 `agent_credentials_inbound.type ∈ {api_key, mtls, bootstrap}`（AS-17），
> 但"**能存**"不等于"**这个端点能签发**"：
>
> - `mtls` —— 客户端证书由 **PKI 链路**签发，平台不生成证书，也就没有"明文密钥"可哈希；
> - `bootstrap` —— **租户级**自举凭证（`scope='tenant'`、`agent_id` 为空），
>   用途是注册该租户的**第一个**智能体，走自举链路；
> - `oauth2` —— **出向**凭证类型（平台持有、用来调智能体）。
>
> 这条边界已登记为冲突台账 **C-82**。

### 5.3.1 入向轮换的寿命继承

入向轮换时，新凭证**继承**旧凭证的有效期：

| 旧凭证            | 新凭证                  |
| ----------------- | ----------------------- |
| 有 `expires_at`   | **同一个** `expires_at` |
| `expires_at` 为空 | 同样**永不过期**        |

轮换既不得延长也不得缩短寿命——否则"轮换一次续命一年"会成为绕过 TTL 的后门。

### 5.4 bootstrap key

| 项       | 规则                                                                                                                                |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 作用域   | `scope='tenant'`，`type='bootstrap'`，**租户级**（一个 key 服务租户下多个智能体的首次注册）                                         |
| 有效期   | `AUTH_BOOTSTRAP_KEY_TTL_SEC`（默认 `86400` 秒 = 24h）                                                                               |
| 明文格式 | `<AUTH_AGENT_KEY_PREFIX>_<4 位十六进制>_<32 位十六进制>`——与 Agent Key **同一前缀配置**；两者靠 `type` 区分，不是靠前缀区分（§5.1） |
| 用途     | 仅 `registerAgent` / `validateManifest`                                                                                             |
| 禁止     | 不得用于心跳、状态上报、配置拉取、事件上报（AS-03）                                                                                 |
| 吊销     | 吊销一个 bootstrap key **不**连带吊销该租户下已注册智能体的 Agent Key——自举能力可被单独回收                                         |

> **规则 AS-15**：bootstrap key 是**租户级**的，泄漏后攻击者可以该租户下任意智能体名发起注册尝试。因此 bootstrap key 的发放对象、保管方与吊销时机必须有明确责任人（见 [data-retention-and-masking.md](./data-retention-and-masking.md) 责任人列）。

#### 5.4.1 发放流程（本节是发放流程的**唯一真源**）

M1 之前"bootstrap key 怎么来的"是**空白**：文档只定义了它是什么、用途是什么，
却没有任何一条路径能把它**签发出来**——于是"注册智能体"这条主链路在
**第一个**智能体上无法走通（`milestones.md` §2.4 的 M1 阻塞项）。

本节把发放流程补齐，链路是：

```text
项目负责人（user / JWT）
  │  POST /v1/projects/{project_id}/bootstrap-credentials
  │  权限点 bootstrap_credential:create（仅 project_owner）
  ▼
平台签发 bootstrap 凭证
  │  落库：type='bootstrap'、scope='tenant'、agent_id=NULL
  │        key_hash（argon2id）/ key_lookup（HMAC）/ key_prefix
  │  响应：明文 key，**仅此一次**
  ▼
负责人把明文交给智能体开发者 / CI 流水线（带外交付，不进日志、不进工单正文）
  ▼
智能体用 X-Agent-Key 携带该 key 调用
  POST /v1/projects/{project_id}/agents/register
  │  主体解析成 agent_bootstrap（AS-01 §1.1 的 bootstrap + tenant 分支）
  │  租户校验：凭证的 tenant_id == 路径项目的 tenant_id
  ▼
注册成功 → 平台签发该智能体的**入向 Agent Key**（一次性明文，C-69）
  │  从此该智能体用 Agent Key 走心跳 / 上报，不再用 bootstrap key
  ▼
bootstrap key 用完即弃 → 吊销（也可等 24h 自然过期）
```

**为什么路径带 `project_id`、作用面却是租户**：路径里的 `project_id` 决定
**谁能签发**（必须是该项目的 `project_owner`）与**审计归属**
（`audit_events.project_id`）；凭证本身的作用面由 `scope='tenant'` 决定，
覆盖**本租户内任意项目**的注册端点。

这与 `agents` 的定位是一致的（C-06）：`agents` 是**租户级**目录对象，
注册到哪个项目只决定部署落在哪里，不决定智能体归谁。

**授权面为什么落在租户而不是项目**：平台的数据层隔离边界是**租户**
（RLS 策略按 `tenant_id`，项目不是隔离边界）。把 bootstrap key 收窄到项目
会在应用层引入一个数据层并不强制的边界，反而制造"项目边界比租户边界更严"
的错觉。因此本平台按租户授权，并在 [threat-model.md](./threat-model.md)
登记残余风险（跨项目注册的越权面）。

| 端点                                         | 权限点                        | 主体                    | 说明                         |
| -------------------------------------------- | ----------------------------- | ----------------------- | ---------------------------- |
| `POST .../bootstrap-credentials`             | `bootstrap_credential:create` | user（`project_owner`） | 签发，响应返回**一次性**明文 |
| `GET .../bootstrap-credentials`              | `bootstrap_credential:read`   | user（`project_owner`） | 只返回 `key_prefix`          |
| `DELETE .../bootstrap-credentials/{cred_id}` | `bootstrap_credential:revoke` | user（`project_owner`） | 立即失效，幂等               |

> **规则 AS-29**：bootstrap 凭证的**作用面是租户**（`scope='tenant'`、`agent_id` 为空），
> 可用于**本租户内任意项目**的 `registerAgent` / `validateManifest`；
> 路径里的 `project_id` **只**决定签发权限与审计归属，**不**收窄作用面。
>
> 签发权限点 `bootstrap_credential:create` **只授予 `project_owner`**——
> `project_admin` 不具备该权限点。理由：签发出去的是一把**租户级**、
> 可复制、可转交给他人乃至流水线的长期共享秘密，其授权面**大于**
> "在本项目里注册智能体"（后者 `developer` 就有），因此要求**项目最终责任人**签发。

> **规则 AS-30**：bootstrap 凭证的**有效期由服务端定死**——`AUTH_BOOTSTRAP_KEY_TTL_SEC`
> （默认 24h）。请求体可以指定**更早**的 `expires_at`，**不得延长**；
> 超过上限 → `10001 INVALID_PARAM`，`details.field = "expires_at"`。
>
> **"更早"的边界**：判定只看**不得超过上限**，不要求"晚于当前时刻"。
> 因此请求体给一个**早于现在**的 `expires_at`（甚至过去时刻）**一律接受**——
> 那是一个"签出来就已经过期"的凭证，语义上是调用方自找的，但**它不构成风险**
> （一把过期钥匙什么也做不了），而**拒绝**它只会让调用方多绕一圈。
> 恰好等于上限（`now + AUTH_BOOTSTRAP_KEY_TTL_SEC`）**允许**——边界是"不得超过"，
> 不是"必须小于"。非法时间戳 → `10001`，`details.reason = "invalid_timestamp"`。
>
> 理由：bootstrap key 是一把**共享**密钥，一旦允许调用方自选寿命，
> "24 小时后自动失效"这条兜底就形同虚设。

> **规则 AS-31**：bootstrap 凭证**没有双活窗口**。双活窗口（AS-21）解决的是
> "智能体换钥需要时间"，而 bootstrap key 是**平台签发、平台侧管理**的凭证，
> 换钥走"重新签发 + 吊销旧钥"即可，不需要新旧并存的窗口。
> 因此 bootstrap 的吊销**立即生效**。

> **规则 AS-32**：吊销 bootstrap 凭证**不**连带吊销该租户下已签发的智能体
> Agent Key。自举能力（注册）与已注册智能体的运行凭证是**两件事**，
> 前者可以单独回收而不惊动后者。

**明文的一次性语义**：bootstrap 明文与入向 Agent Key 一样，**只在签发响应里返回一次**，
之后任何接口都拿不回（AS-22）。落库的只有 `key_hash` / `key_lookup` / `key_prefix`——
**永不存明文**（AS-14 / ADR-0006 §29）。

**签发端点不提供幂等语义**：本端点**不接受** `Idempotency-Key`（AI-23）。
原因很直接——幂等要把"首次结果"存下来，而首次结果里**含明文密钥**，
存它就等于平台持有了明文（与 AS-14 冲突）。因此签发是"一次性动作"：
调用方必须把返回的明文**立即**持久化，重试会得到**另一把**不同的 key。

---

## 6. 出向凭证（`platform→agent` 主体）

### 6.1 与入向的根本矛盾

| 方向                  | 平台需要的能力          | 存储形态                              |
| --------------------- | ----------------------- | ------------------------------------- |
| 入向（智能体 → 平台） | 只需"证明你持有 key"    | argon2id **单向哈希**                 |
| 出向（平台 → 智能体） | 需要"把 key 交给智能体" | **信封加密**：`ciphertext` + `kek_id` |

裁决采用**信封加密**（C-15）。详见 [secrets-config.md](./secrets-config.md)。

### 6.2 Manifest `auth` 段（oneOf 四分支）

| 分支      | 必填                                | 可选     | 说明                           |
| --------- | ----------------------------------- | -------- | ------------------------------ |
| `api_key` | `type` / `header` / `secret_ref`    | —        | `header` 是密钥放哪个请求头    |
| `oauth2`  | `type` / `token_url` / `secret_ref` | `scopes` | 平台按 `token_url` 取 token    |
| `mtls`    | `type` / `secret_ref`               | `ca_ref` | 双向 TLS                       |
| `none`    | `type`                              | —        | **仅允许非 prod 环境**（R-02） |

> **规则 AS-16**：Manifest 只填 `secret_ref`，**密钥本体不入 Manifest**。
>
> **规则 AS-17**：出向 `type ∈ {api_key, oauth2, mtls}`；入向 `type ∈ {api_key, mtls, bootstrap}`。两者共用 `cred_` ID 前缀但落在不同表。

### 6.3 平台 → 智能体的请求头与签名

平台调用智能体时，除 `Authorization: Bearer <credential>` 外携带：

| 请求头                   | 含义                  |
| ------------------------ | --------------------- |
| `X-Platform-Request-Id`  | 平台请求 ID           |
| `X-Platform-Trace-Id`    | 链路 ID（`tr_` 前缀） |
| `X-Platform-Agent-Id`    | 目标智能体 ID         |
| `X-Platform-Project-Id`  | 所属项目 ID           |
| `X-Platform-Environment` | 环境名                |
| `X-Platform-Capability`  | 目标能力名            |
| `X-Platform-Timestamp`   | 签发时间戳（秒）      |
| `X-Platform-Signature`   | 请求签名              |

| 失败场景                                  | 错误码                    | HTTP | `details`                    |
| ----------------------------------------- | ------------------------- | ---- | ---------------------------- |
| 签名与服务端计算值不匹配                  | `40010 SIGNATURE_INVALID` | 401  | —                            |
| `X-Platform-Timestamp` 与服务端时间差超窗 | `40011 SIGNATURE_EXPIRED` | 401  | `window_sec` / `server_time` |

> **规则 AS-18**：时间窗默认 **±300 秒**，由 `AUTH_SIGNATURE_WINDOW_SEC` 承载。
>
> **规则 AS-19**：这与智能体访问平台时的 `40008` 构成**方向对称**的两套码：智能体拒绝平台 → `40010`/`40011`；平台拒绝智能体 → `40008`/`40009`。
>
> **规则 AS-20**：`X-Platform-Timestamp` 与 `X-Platform-Signature` 必须一起校验——只有签名没有时间戳等于没有防重放。
>
> **规则 AS-35（C-111）**：签名的**规范串**固定为四段、换行分隔，任何实现都必须按同一份字节算：
>
> ```text
> 规范串 = METHOD + "\n" + 目标(pathname + search) + "\n" + 时间戳(Unix 秒) + "\n" + sha256hex(body)
> 签名   = HMAC-SHA256(出向凭证明文, 规范串) 的十六进制小写
> ```
>
> - 四段都**不含换行**（路径与摘要都是单行），因此不存在"分段歧义"——不像拼接可变长字段那样需要长度前缀。
> - `sha256hex(body)` 是**请求体原文**的 SHA-256 十六进制摘要（空体即空串的摘要）。
> - 签名密钥是**出向凭证明文**，只在计算的那一次存在于栈上：不进日志、不进错误详情、不进审计（ES-61 / A-14）。
> - 平台侧**实现**必须用**最终发出的** URL 与 body 计算签名——否则签名与实际请求脱节，校验必然失败。

### 6.4 出向密钥的格式

出向密钥由**平台签发**（自持形态），格式与入向 Agent Key **同构**，只换前缀来源：

```text
key        = <前缀>_<4 位十六进制前缀段>_<32 位十六进制随机段>
key_prefix = <前缀>_<4 位十六进制前缀段>
```

| 项       | 规则                                                                                                        |
| -------- | ----------------------------------------------------------------------------------------------------------- |
| 前缀来源 | `AUTH_OUTBOUND_KEY_PREFIX`（默认 `sk_`）。配置值末尾的下划线会被去掉，避免拼出 `sk__ab12` 这种双下划线      |
| 随机源   | 进程内 CSPRNG（`crypto.randomBytes`），**不经过 KMS**——出向密钥是平台自己签发的，不需要向密钥服务索取       |
| 强度     | 32 位十六进制随机段 = **128 bit**；4 位前缀段是**给人看**的（控制台列表、工单口头比对），**不参与任何反查** |
| 展示     | 列表 / 审计 / 日志里只出现 `key_prefix`；`key` 明文只在创建 / 轮换响应出现一次                              |

> **规则 AS-25**：出向密钥**不得**出现在日志、指标标签、调用记录或审计详情里；唯一允许落库的形态是信封密文（SC-17）。

### 6.5 凭证的生命周期端点（**跨方向共用**）

这四个端点**同时**服务入向与出向——路径里没有 `direction`，方向由端点自己判定：

| 操作 | 端点                                     | 权限点              | 方向判定依据                   | 效果                                                                    |
| ---- | ---------------------------------------- | ------------------- | ------------------------------ | ----------------------------------------------------------------------- |
| 列表 | `GET .../agents/{agent_id}/credentials`  | `credential:read`   | —（**跨方向合并**）            | 只返回 `key_prefix` 等元信息，**永不**返回明文 / 哈希 / `secret_ref`    |
| 创建 | `POST .../agents/{agent_id}/credentials` | `credential:create` | **请求体的 `direction`**       | 入向签发 Agent Key；出向自持形态信封加密落库、托管形态只落 `secret_ref` |
| 轮换 | `POST .../credentials/{cred_id}/rotate`  | `credential:rotate` | **凭证目录查到的 `direction`** | 新密钥 + 旧凭证按方向处理（入向有双活窗口，出向**立即作废**，见 §8）    |
| 吊销 | `DELETE .../credentials/{cred_id}`       | `credential:revoke` | **凭证目录查到的 `direction`** | `status='revoked'`，**立即生效**，用于泄漏应急；幂等                    |

列表的合并在**数据层**完成（一条跨两表的 UNION 读模型，全局 `created_at DESC, id DESC` 排序与分页），
所以"列表泄漏密钥"在结构上不可能发生——读模型的 SQL 里**根本没有** `key_hash` /
`ciphertext` / `secret_ref` 这些列。

四个端点的认证主体都是 **User（JWT）**——凭证由平台的运维/管理人员操作，
不是智能体自己调用（[api-index.md §8](../contracts/api-index.md) 权限矩阵）。

> **规则 AS-26**：出向凭证的四个权限点**只授予 `project_owner` 与 `project_admin`**
> （`invoker` / `viewer` 一律拒绝，HTTP 403 + `40004 ROLE_FORBIDDEN`）。

---

## 7. 内部主体（`internal`）

| 项         | 规则                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| 凭据       | `AUTH_INTERNAL_TOKEN`（密钥服务提供，90 天轮换）                                                         |
| 形态       | opaque bearer（非 JWT）                                                                                  |
| 范围       | **仅**平台内部 RPC，不对外暴露                                                                           |
| 参与调用链 | **不参与**。内部调用不产生 `call_records` 记录，不走 Agent 契约（C-59）                                  |
| 运营视图   | 跨租户运营（计费、全局健康）走独立管理 API 路径 + `INTERNAL` 主体 + 全量审计，**不得**用超级用户连库实现 |

---

## 8. 凭据轮换与双活窗口

### 8.1 入向 / 出向轮换

| 项       | 规则                                                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 端点     | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}/rotate`                                                                                           |
| 方向判定 | 请求体**没有** `direction`——由凭证目录查到的 `direction` 决定。凭证不存在 → `10004 NOT_FOUND`                                                                             |
| 双活窗口 | **只对入向**（智能体持有）成立：旧凭证保留 **2 × `heartbeat_interval_sec`**（`AUTH_CREDENTIAL_GRACE_MULTIPLIER` 默认 `2`），窗口内新旧**均有效**，之后旧凭证自动失效      |
| 窗口长度 | 倍数 × **当前活跃版本**的 `health.heartbeat_interval_sec`（Manifest 真源，C-49）。取不到 / 取坏了 → 窗口退化为 `0`（**fail-closed**：宁可旧凭证早死）                     |
| 窗口落库 | **不改 `status`、不加状态位**——把旧凭证的 `expires_at` **缩短**到 `min(原 expires_at, grace_until)`。窗口过后按 `expires_at` **惰性收敛**为 `expired`，不需要后台作业扫表 |
| 寿命继承 | 新凭证**继承**旧凭证的 `expires_at`（原本永不过期就继续永不过期）——轮换既不延长也不缩短寿命（§5.3.1）                                                                     |
| 出向轮换 | **无双活窗口**（SC-22）：平台自己持有密钥，不需要兼容"还在用旧版的智能体"，旧密文**立即作废**（`status='revoked'`）                                                       |
| 响应     | 返回新凭证 `key`（明文，**仅本次**）+ `grace_until`（ISO 8601）。**出向轮换的 `grace_until` 恒为空**                                                                      |
| 原子性   | 轮换是**一个事务**：旧凭证作废 + 新凭证落库要么都成功要么都失败（不允许"只作废不新建"或"只新建不作废"）                                                                   |
| 轮换链   | 两张凭证表都有 `rotated_from` 自引用列，指向被轮换掉的上一把凭证                                                                                                          |

> **规则 AS-21**：双活窗口的倍数取自 `AUTH_CREDENTIAL_GRACE_MULTIPLIER`，不硬编码。窗口长度必须 ≥ 2 倍心跳间隔，否则智能体在窗口内会因换钥而丢心跳。
>
> **规则 AS-22**：**出向凭证明文仅在创建 / 轮换响应返回一次**，永不重复下发。列表接口只返回 `key_prefix`。
>
> **规则 AS-28**（fail-closed）：双活窗口的输入取不到时（无活跃版本、Manifest 字段缺失或非法），
> 窗口一律退化为 `0`——旧凭证**立即**失效。绝不给一个"状态不明"的智能体留活路。

### 8.2 轮换检查清单

- [ ] 轮换前确认新 key 已在智能体侧生效（旧 key 仍在双活窗口内）
- [ ] 轮换后观察一个完整心跳周期，确认 `last_used_at` 已迁移到新凭证
- [ ] 双活窗口结束后确认旧凭证 `status` 收敛为 `expired`
- [ ] 轮换事件已写 `audit_events`，`action=credential.rotate`，`detail` 只含 `key_prefix` / `credential_type` / `direction` / `rotated_from`（A-14）

---

## 9. 明文可见边界（硬边界）

| 场景                   | 明文是否可见                          | 落点                                                       |
| ---------------------- | ------------------------------------- | ---------------------------------------------------------- |
| 注册响应               | **可见一次**                          | `RegisterResponse.credential.key`                          |
| 创建凭证响应           | **可见一次**                          | `createCredential` 响应的 `key` 字段                       |
| 轮换凭证响应           | **可见一次**                          | `rotateCredential` 响应的 `key` 字段                       |
| 凭证列表               | **不可见**                            | 只返回 `key_prefix`                                        |
| 智能体拉取自身配置     | **不可见**                            | 返回逐层合并后的配置项，密钥不在其中                       |
| 数据库                 | 入向只有哈希；出向只有密文 + `kek_id` | `agent_credentials_inbound` / `agent_credentials_outbound` |
| 日志 / 指标 / 审计详情 | **不可见**                            | 一律只记 `key_prefix` 或引用 ID（CF-03 / A-14）            |

> **规则 AS-23**：`audit_events.detail` 是 JSONB，写入前必须剥离任何与 `key_hash` / `ciphertext` / `secret_ref` 密钥名相关的字段。
>
> **唯一例外是 `key_prefix`**：它是 A-14 与 [audit-events.md §6](../platform/audit-events.md) 明确**允许**写进
> `credential.*` 详情的展示字段（`sk_live_ab12`），不含密钥材料——剥离它会让
> `credential.create` / `rotate` / `revoke` 的审计详情变成空对象，反而违反契约（C-81）。

---

## 10. 错误码归属速查

| 场景                               | code                       | HTTP | `details`                                 |
| ---------------------------------- | -------------------------- | ---- | ----------------------------------------- |
| 缺凭据 / 格式非法 / 凭据类型不适用 | `40002 UNAUTHENTICATED`    | 401  | —                                         |
| JWT 已过期                         | `40006 TOKEN_EXPIRED`      | 401  | —                                         |
| 跨租户访问                         | `40003 TENANT_FORBIDDEN`   | 403  | `tenant_id`                               |
| 非项目成员                         | `40001 PROJECT_FORBIDDEN`  | 403  | `project_id`                              |
| 角色权限不足                       | `40004 ROLE_FORBIDDEN`     | 403  | `required_action`（必带）、`role`         |
| 环境不允许                         | `40005 ENV_FORBIDDEN`      | 403  | `environment`                             |
| `X-Agent-Key` 非法                 | `40008 AGENT_KEY_INVALID`  | 401  | `reason`                                  |
| Agent Key 与资源不匹配             | `40009 AGENT_KEY_MISMATCH` | 403  | `agent_id`                                |
| 出向凭证被拒 / 入向侧拒绝平台签名  | `20003 CREDENTIAL_INVALID` | 401  | `direction`（+ 入向时 `upstream_status`） |
| 凭证过期                           | `20004 CREDENTIAL_EXPIRED` | 410  | `direction` / `expired_at`                |
| 平台签名不匹配                     | `40010 SIGNATURE_INVALID`  | 401  | —                                         |
| 平台签名超时间窗                   | `40011 SIGNATURE_EXPIRED`  | 401  | `window_sec` / `server_time`              |

> **规则 AS-24**：`40004` 的语义**严格限定为 RBAC 判定失败**（C-01）。配额超限用 `40007`，不得复用 `40004`。

---

## 11. 自检清单

- [ ] 每个 operation 的 `security` 与 [roles-permissions.md](./roles-permissions.md) 的矩阵双向对齐
- [ ] Agent Key 反查逻辑在服务端**统一实现**，不存在"用路径 agent_id 查租户"的旁路
- [ ] `X-Agent-Key` 的 `type` / `scope` 分流有显式分支，非法组合被拒
- [ ] bootstrap key 与 Agent Key 不存在互相降级路径
- [ ] 平台角色是 `NOSUPERUSER NOBYPASSRLS`，RLS 生效
- [ ] 任何接口都不返回 `key_hash` / `ciphertext` / 明文（除创建 / 轮换 / 注册三处一次性下发）
- [ ] 审计 `detail`、日志、调用记录中无密钥材料（CF-03 / A-14 / A-16）
- [x] 跨租户尝试写 `audit_events`（AS-06，`action=tenant_boundary.violation`，`detail` 带 `expected_tenant_id` / `actual_tenant_id` / `resource_type` / `resource_id`）——已由 `apps/api/src/application/audit/authorization-audit.ts` 落地，认证 Guard 的第 3 步（租户边界）写入（C-146）
- [ ] `exp` 过期与签名无效返回不同错误码
