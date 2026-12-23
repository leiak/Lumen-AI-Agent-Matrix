# 术语表与命名约定

> **本文档是 AgentVisor 全体文档的词汇基准（single source of truth）。**
> 任何文档出现与本文档不一致的术语、枚举值、ID 前缀、路径形态，均以本文档为准；
> 确需变更时，先改本文档，再由 `docs/conflict-ledger.md` 记录裁决编号。
>
> 相关：[领域模型](./domain/domain-model.md) · [状态机](./domain/state-machines.md) ·
> [错误码](./contracts/error-codes.md) · [API 索引](./contracts/api-index.md)

---

## 1. 平台定位

| 术语       | 英文                   | 定义                                                                        |
| ---------- | ---------------------- | --------------------------------------------------------------------------- |
| AgentVisor | AgentVisor             | 可视化智能体管理平台。本身**不是**智能体（ADR-0014）。                      |
| 平台       | Platform               | AgentVisor 后端服务的集合（注册、路由、观测、治理、编排定义）。             |
| 智能体     | Agent                  | 被管理的业务能力单元。有明确的能力契约（Capability）与生命周期。            |
| 智能体定义 | AgentDefinition        | 智能体的**目录条目**（租户级），描述"它是什么"，不含部署信息。              |
| 版本       | AgentVersion           | 智能体定义的某个不可变快照，由 `manifest` 全文 + `manifest_hash` 唯一标识。 |
| 部署       | Deployment             | 智能体在某项目某环境下的**路由单元**。灰度分流的最小单位。                  |
| 实例       | Instance               | 部署的一个运行时副本（进程/容器）。部署与实例是 1:N。                       |
| 能力       | Capability             | 智能体对外暴露的一个可调用单元，有 `input_schema` / `output_schema`。       |
| 编排       | Orchestration          | 由多个智能体与控制节点组成的有向无环流程定义（DSL）。                       |
| 编排执行   | OrchestrationExecution | 编排的一次实际运行。平台只存**执行态镜像**（ADR-0004）。                    |

---

## 2. 接入模式与契约

| 术语            | 定义                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Manifest        | 智能体注册清单。JSON Schema 真源见 [agent-manifest.schema.json](./contracts/agent-manifest.schema.json)。                      |
| `contract_mode` | 接入模式。`native` = 智能体原生实现平台契约（**新接入唯一允许**）；`adapted` = 存量系统，由平台 Adapter 做协议转换。ADR-0007。 |
| Adapter         | 平台侧的协议适配器。`contract_mode=adapted` 时由平台负责把存量私有协议转成平台契约。                                           |
| 统一包络        | 所有平台 API 的统一响应结构，字段集恒为 6 项。详见 [response-envelope.md](./contracts/response-envelope.md)。                  |
| `traceparent`   | W3C Trace Context 头。**链路传播的唯一权威**。                                                                                 |
| `trace_id`      | 平台链路标识，格式 `tr_<26位ULID>`。                                                                                           |
| `request_id`    | 单次请求标识，格式 `req_<26位ULID>`，回传给调用方排障。                                                                        |

---

## 3. 状态语义（期望态 / 观测态二分）

平台**不设单一 status 字段**表达一切。详见 [state-machines.md](./domain/state-machines.md)。

| 术语                  | 载体                            | 取值                                                                        |
| --------------------- | ------------------------------- | --------------------------------------------------------------------------- |
| 期望态 Desired State  | `agent_deployments.status`      | `draft` / `registering` / `enabled` / `disabled` / `deprecated` / `deleted` |
| 观测态 Observed State | `agent_instances.health_status` | `unknown` / `healthy` / `degraded` / `unhealthy` / `unreachable`            |
| 派生态 Derived        | API 字段 `runtime_status`       | `online` / `degraded` / `offline` / `disabled` / `unknown`                  |
| 目录态                | `agents.status`                 | `active` / `archived` / `deleted`                                           |
| 版本态                | `agent_versions.status`         | `active` / `deprecated` / `retired`                                         |

> **规则**：`expected` 与 `observed` 永不混用同一个字段。
> `online` / `offline` **不是**期望态；`enabled` / `disabled` **不是**观测态。

---

## 4. 认证主体（5 类）

| 主体            | 凭据                                | 用途                                   |
| --------------- | ----------------------------------- | -------------------------------------- |
| User            | OIDC JWT（`Authorization: Bearer`） | 控制台与外部调用方操作                 |
| Agent           | `X-Agent-Key`（入向凭证）           | 智能体自身注册/心跳/状态/配置/事件上报 |
| Agent-bootstrap | 租户级 bootstrap key（同一请求头）  | 首次注册与 Manifest 校验               |
| Internal        | 服务间令牌                          | 平台内部服务互调                       |
| Platform→Agent  | 出向凭证（api_key / oauth2 / mtls） | 平台调用智能体                         |

> **Agent Key 定位原则**：服务端**一律以 key 反查出的 agent_id 为准**，不信任 URL 路径中的 agent_id。
> 不一致返回 `40009`。

---

## 5. 角色

`project_owner` / `project_admin` / `developer` / `operator` / `invoker` / `viewer`

角色 → 权限点映射的唯一真源：[roles-permissions.md](./security/roles-permissions.md)。

---

## 6. 环境

- 内置环境名：`dev` / `test` / `staging` / `prod`（项目创建时自动创建，允许自定义）。
- Manifest 中**恒用环境名**（不是 id）；注册时平台按 `(project_id, name)` upsert 解析为 id。
- `prod` 强制 `https`；`auth.type=none` 仅允许非 `prod`（R-02 / R-08）。

---

## 7. ID 前缀表（唯一真源：DDL 的 CHECK 约束）

所有 ID 均为 `<前缀>_<26位ULID>`，ULID 字符集为 Crockford Base32（`0-9 A-Z` 去掉 `I L O U`）。

| 前缀    | 实体                              | 表                                                         |
| ------- | --------------------------------- | ---------------------------------------------------------- |
| `tn_`   | 租户                              | `tenants`                                                  |
| `prj_`  | 项目                              | `projects`                                                 |
| `env_`  | 环境                              | `environments`                                             |
| `mb_`   | 项目成员                          | `project_members`                                          |
| `agt_`  | 智能体定义                        | `agents`                                                   |
| `agv_`  | 智能体版本                        | `agent_versions`                                           |
| `cap_`  | 能力（派生索引）                  | `capabilities`                                             |
| `dep_`  | 部署                              | `agent_deployments`                                        |
| `inst_` | 实例                              | `agent_instances`                                          |
| `cred_` | 凭证（入向/出向共用前缀，表不同） | `agent_credentials_inbound` / `agent_credentials_outbound` |
| `adp_`  | 依赖边                            | `agent_dependencies`                                       |
| `cfg_`  | 配置项                            | `agent_config_items`                                       |
| `call_` | 调用记录                          | `call_records`                                             |
| `tsk_`  | 异步任务                          | `tasks`                                                    |
| `aud_`  | 审计事件                          | `audit_events`                                             |
| `evt_`  | 事件（outbox）                    | `event_outbox`                                             |
| `alr_`  | **告警规则**                      | `alert_rules`                                              |
| `alt_`  | **告警实例**                      | `alerts`                                                   |
| `orc_`  | 编排                              | `orchestrations`                                           |
| `exec_` | 编排执行                          | `orchestration_executions`                                 |
| `idr_`  | 幂等记录                          | `idempotency_records`                                      |
| `tr_`   | 链路（不在库中，运行时生成）      | —                                                          |
| `sp_`   | 链路跨度（不在库中，运行时生成）  | —                                                          |
| `req_`  | 请求（不在库中，运行时生成）      | —                                                          |

> **规则**：前缀唯一对应一个实体类型。新增实体必须申请新前缀，**不得复用**。
> `alr_`（规则）与 `alt_`（实例）必须区分——旧文档两者都写 `alr_`，是明确的 ID 冲突（C-24）。
> `dep_`（部署）与 `adp_`（依赖边）同理（C-61）。
>
> **例外**：`cred_` 由 `agent_credentials_inbound` / `agent_credentials_outbound` **两表共用**——
> 入向与出向凭证是同一类实体（C-15 拆表），但方向不同、外观一致，共用前缀是刻意的。
> `agent_health_evidence.id` 是 `BIGSERIAL`，**没有**前缀 CHECK：它是纯追加的内部证据流水表，
> 不作为对外资源 ID 暴露（例外说明 M-16，见[数据模型说明](./data/data-model-notes.md)）。
>
> 本表由门禁 `ID-1 ~ ID-5`（`tools/contract-check/check_id_prefixes.py`）与
> DDL 的 CHECK 约束、`packages/protocol/src/ids.ts` 的 `ID_PREFIX` 常量**逐条比对**，
> 任何一侧漂移即失败。

---

## 8. 错误码

唯一真源：[error-codes.yaml](./contracts/error-codes.yaml)。

| 分区         | 范围    | 语义                          |
| ------------ | ------- | ----------------------------- |
| success      | `0`     | 成功                          |
| common       | `1xxxx` | 通用（参数、限流、幂等）      |
| registration | `2xxxx` | 注册与生命周期                |
| runtime      | `3xxxx` | 运行时调用                    |
| security     | `4xxxx` | 认证 / 授权 / 配额 / 租户边界 |
| platform     | `5xxxx` | 平台自身故障                  |

**规则**：`code → HTTP` 是函数（每个码唯一确定一个 HTTP 状态）；同一 HTTP 状态可承载多个码。
平台 API 侧失败必有非 2xx；智能体侧允许 `HTTP 200 + 非 0 code`，由 Adapter 归一化（ADR-0008）。

---

## 9. 命名约定

| 对象              | 规则                                                                                         | 示例                                  |
| ----------------- | -------------------------------------------------------------------------------------------- | ------------------------------------- |
| 项目名 / 智能体名 | `^[a-z][a-z0-9-]{1,63}$`，**租户内唯一（大小写不敏感）**                                     | `contract-reviewer`                   |
| 环境名            | `^[a-z][a-z0-9_-]{1,31}$`，**项目内唯一**                                                    | `staging`                             |
| 能力名            | `^[a-z][a-z0-9_]{1,63}$`，**Manifest 内唯一**                                                | `review_contract`                     |
| Adapter 标识      | `^[a-z][a-z0-9_-]{1,63}$`                                                                    | `legacy-rest`                         |
| 编排名            | `^[a-z][a-z0-9_-]{1,63}$`                                                                    | `contract-pipeline`                   |
| 节点 ID           | `^[a-z][a-z0-9_]{0,63}$`                                                                     | `fetch_and_review`                    |
| 语义化版本        | `^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`                                                          | `1.2.0-rc.1`                          |
| `secret_ref`      | `secret://<scope>/<id>/<name>`，scope ∈ `platform\|tenant\|project\|environment\|deployment` | `secret://project/prj_xxx/openai_key` |

---

## 10. 分页与幂等

| 概念     | 约定                                                                                                                               |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 分页     | **offset 分页**。`page` 从 1 起，`page_size` 默认 20、上限 200。响应 `data` 含 `items/page/page_size/total/has_next`。             |
| 游标分页 | **不使用**。旧码 `10008 RETIRED_INVALID_CURSOR` 作废留空，不复用（C-17）。                                                         |
| 幂等键   | 请求头 `Idempotency-Key`（≤128 字符）。同 key + 同 body → 幂等返回首次结果；同 key + 不同 body → `10010`。                         |
| 注册幂等 | 按 `manifest_hash` 裁决：同 agent + 同 version + **同 hash** → 幂等成功（`idempotent=true`）；同 version **不同 hash** → `20002`。 |

---

## 11. 平台能力名（Metric）

`error_rate` / `p99_latency_ms` / `qps` / `heartbeat_lost` / `offline_duration_sec` /
`inflight` / `task_fail_rate`

每个能力在告警引擎中有**唯一 PromQL 语义**（`alert_rules.expr` 由平台预置，用户不可自定义，C-29）。

---

## 12. 常用缩写

| 缩写       | 含义                                        |
| ---------- | ------------------------------------------- |
| RLS        | PostgreSQL Row Level Security，行级安全策略 |
| OIDC       | OpenID Connect，外部身份提供方              |
| OTel       | OpenTelemetry                               |
| OTLP       | OpenTelemetry Protocol                      |
| SLI / SLO  | 服务等级指标 / 目标                         |
| DAG        | 有向无环图（编排图）                        |
| HA         | 高可用，多副本部署                          |
| TTL        | 生存时间                                    |
| KMS        | 密钥管理服务                                |
| KEK / DEK  | 主密钥 / 数据密钥（信封加密）               |
| DAG 式灰度 | 通过 `weight` 加权随机分流流量到多个版本    |
