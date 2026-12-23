# ADR-0014：平台自身不是智能体

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：ADR-0007、ADR-0009、[../conflict-ledger.md](../conflict-ledger.md)、[../glossary.md](../glossary.md)、[../data/database-ddl.sql](../data/database-ddl.sql)

## 背景

AgentVisor 是一个"管理智能体的平台"。而平台自身也调用智能体、也有心跳、也有版本、也有被别的系统调用的接口。如果不明确划界，会立刻出现几个具体问题：

1. **平台要不要给自己注册一条 `agents` 记录？** 如果要，那么平台的健康检查、能力声明、版本管理都要走一遍与普通智能体相同的流程，但平台的"能力"是注册、路由、观测、编排——这些与 Manifest 的 `capabilities[]` 语义完全不同。
2. **平台的调用要不要进 `call_records`？** 该表的 `agent_id TEXT NOT NULL REFERENCES agents(id)` 是硬外键——平台不是 Agent，就写不进去。
3. **拓扑图里要不要出现平台节点？** `TopologyNode.type` 枚举只有 `project / environment / agent / capability / dependency`，没有 `platform`。
4. **平台的依赖要不要进 `agent_dependencies`？** `runtime_dep` 边是从调用链反填的，`business_dep` 边来自 Manifest 声明；平台不是 Manifest 的主体。
5. **平台自己调自己算不算一条边？** 若算，拓扑图会出现自指。

C-59 裁决明确回答了这个问题：

> **不算**（ADR-0014）；平台内部服务调用走内部 API，不走 Agent 契约。

这不是一个可以随意选择的口径问题，它在契约层有可验证的落点：

| 契约事实                                                                          | 位置                                                   |
| --------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `call_records.agent_id TEXT NOT NULL REFERENCES agents(id)`                       | [../data/database-ddl.sql](../data/database-ddl.sql)   |
| `agent_deployments.agent_id TEXT NOT NULL REFERENCES agents(id)`                  | 同上                                                   |
| `agent_instances.agent_id TEXT NOT NULL REFERENCES agents(id)`                    | 同上                                                   |
| `agent_dependencies.source_agent_id / target_agent_id` 均 `REFERENCES agents(id)` | 同上                                                   |
| `TopologyNode.type` 枚举无 `platform`                                             | [../contracts/openapi.yaml](../contracts/openapi.yaml) |
| `RealtimeEvent.event_type` 枚举无平台自身事件                                     | 同上                                                   |
| `internalToken`：「服务间令牌，仅用于平台内部 RPC，不对外暴露」                   | 同上（`components.securitySchemes`）                   |
| `audit_events.actor_type` 枚举为 `user / system / agent`                          | [../data/database-ddl.sql](../data/database-ddl.sql)   |

也就是说：**数据库的硬外键已经替我们回答了这个问题**。平台若要成为 Agent，必须先在 `agents` 表里有一行记录——而那行记录的 `name`、`type`、`latest_active_version_id` 全都要按智能体的规则填，`type` 枚举（`llm_agent / workflow_agent / api_agent / rpa_agent / human_agent / tool_agent`）里没有一项能描述"平台"。给平台硬塞一个 `type` 就是一次对领域模型的污染。

`docs/glossary.md` §1 已经把这条写进平台定位：「AgentVisor | 可视化智能体管理平台。本身**不是**智能体（ADR-0014）。」

## 决策

**AgentVisor 平台自身不注册为 Agent，不参与 Agent 目录、版本、部署、实例、凭证与拓扑。平台内部服务之间的调用走内部 API（internal token），不走 Agent 契约。**

### 一、平台内部调用走内部 API

平台由一组内部服务组成——按 `docs/_archive/info.md` §21.1 的目标目录，它们是 `services/{identity, registry, runtime-proxy, orchestrator, observability, alerting}`。这些服务之间的互调用是**平台内部的实现细节**，不构成"智能体调用"。

判定规则如下：

| 判据                                | 结论                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 调用双方都在平台内部（服务 → 服务） | 内部 API，`internalToken` 认证，不产生 Agent 语义                                                                              |
| 平台 → 被管理的智能体               | 出向调用，使用 `agent_credentials_outbound` 中的凭证，走统一调用契约（`invoke` / `invoke/stream`），属于 `Platform→Agent` 方向 |
| 外部调用方 → 平台                   | 平台 API，用户主体（OIDC JWT）或 Agent 主体（`X-Agent-Key`）                                                                   |

**关键区分**：平台"调用智能体"这件事，是 `Platform→Agent` 方向的**出向**调用，不是"平台作为一个 Agent 被调用"。平台是契约的**发起方**，不是**被管理方**。

`internalToken` 的定义本身就承担了这条边界：「服务间令牌，仅用于平台内部 RPC，不对外暴露。」它在 OpenAPI 的 `securitySchemes` 中定义，但不出现在任何对外端点的 `security` 中——对外端点用的是 `userJwt` / `agentKey` / `agentBootstrapKey`。

### 二、平台不进入 Agent 目录体系

平台**不产生**下列任何记录：

| 表                           | 平台是否有记录                                                                |
| ---------------------------- | ----------------------------------------------------------------------------- |
| `agents`                     | 无。平台不是目录对象                                                          |
| `agent_versions`             | 无。平台没有 Manifest，也就没有 `manifest_hash`                               |
| `capabilities`               | 无。该表是 `agent_versions.manifest` 的派生索引（C-49），无版本即无派生       |
| `agent_deployments`          | 无。平台没有"部署到某项目某环境"的概念                                        |
| `agent_instances`            | 无。平台没有实例副本概念                                                      |
| `agent_credentials_inbound`  | 无。平台内部 RPC 用内部令牌，不走 Agent Key 体系                              |
| `agent_credentials_outbound` | 无。平台不需要调用自己                                                        |
| `agent_dependencies`         | 无。`source_agent_id` / `target_agent_id` 均外键到 `agents(id)`，平台无对应行 |

平台**不产生**下列 ID：`agt_`、`agv_`、`cap_`、`dep_`、`inst_`、`cred_`、`adp_` —— 全部这些前缀都严格对应 `docs/glossary.md` §7 的实体类型，平台不属于其中任何一类。

### 三、平台的自我观测走内部通道

平台自身的可观测性需求（日志、指标、链路、健康）由平台内部的服务网格与 OTel 基础设施承载，**不通过 Agent 契约实现**：

- 平台内部调用的链路进入 OTel 的 span 树，但不进入 `call_records`——`call_records` 的语义是"业务调用记录"，其每一行都指向一个被管理的智能体；
- 平台的健康状态由平台的部署系统与内部健康端点负责，不由 `agent_health_evidence` 承载——该表的 `agent_id` 外键到 `agents(id)`；
- 平台内部服务调用 `registry` 去取智能体信息时，用的是内部 API，返回的不是"Agent 契约"包络，而是内部 RPC 的返回结构。

**这不意味着平台不可观测**。平台的可观测栈（ADR-0011：OpenTelemetry + Prometheus + Loki）与被管理智能体的观测栈是同一套基础设施——OTel SDK 埋点、OTLP 上报、Prometheus 指标、Loki 日志，对平台自身和智能体一视同仁。区别只在于：**智能体的观测数据通过 `observability.log_report / metrics_report / trace_propagation` 声明位直连上报**（C-57），而平台自己的观测不需要任何声明——它就在平台里。

### 四、平台的"审计身份"是 system，不是 agent

`audit_events.actor_type` 的枚举是 `user / system / agent`。平台的自动化行为（定时任务、状态巡检、灰度路由、告警评估）记为 `system`；智能体自身发起的行为记为 `agent`；人类操作记为 `user`。

这条枚举的存在本身就是"平台不是 Agent"的证据链之一：如果平台是 Agent，它的自动行为应当记为 `agent`；但 `agent` 这一取值专指**被管理的智能体**作为行为主体（如智能体上报事件触发审计），与 `system`（平台自身行为）区分。

### 五、边界情形与判定

平台在若干场合表现得"像 Agent"，需要明确判定：

| 情形                                    | 判定                               | 理由                                                                         |
| --------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------- |
| 平台调用编排引擎 Temporal 提交 workflow | 内部 API，不是 Agent 调用          | Temporal 是平台内部的编排依赖，不是被管理的智能体                            |
| 平台向被管理的智能体发起 `invoke`       | `Platform→Agent` 出向调用          | 方向是平台 → 智能体；平台是发起方                                            |
| 平台的 `runtime-proxy` 被外部调用方调用 | 平台 API（用户或 Agent 主体）      | 对外契约是平台 API，不是 Agent 契约                                          |
| 平台自检（探活、配置加载）              | 内部行为                           | 不产生调用记录，不进拓扑                                                     |
| 控制台里出现一个"平台的调用"            | 不应出现                           | 平台不是 Agent，拓扑与调用记录中不应有平台节点                               |
| 平台提供内置 Demo 智能体用于演示        | 该 Demo 必须是**注册的真实 Agent** | 不能在平台内部"假装"一个 Agent；它必须走注册流程、拿 `agt_` id、出现在目录里 |

最后一条尤其重要：如果平台为了开箱体验而内置一个"假 Agent"，它就必须违反本决策的全部约束（没有 `agt_` id、无法被 `call_records` 引用、无法出现在拓扑中）。正确做法是把它做成一个真实注册的 Agent，与其他智能体完全平权。

### 六、"平台不是 Agent"的对外表达

平台的对外身份由 `docs/glossary.md` §1 定义：

| 术语       | 定义                                                             |
| ---------- | ---------------------------------------------------------------- |
| AgentVisor | 可视化智能体管理平台。本身**不是**智能体（ADR-0014）。           |
| 平台       | AgentVisor 后端服务的集合（注册、路由、观测、治理、编排定义）。  |
| 智能体     | 被管理的业务能力单元。有明确的能力契约（Capability）与生命周期。 |

三者的区分是**能力契约的有无**：智能体有 `capabilities[]`（含 `input_schema` / `output_schema`）、有版本、有生命周期（`active / deprecated / retired`）；平台有服务，没有能力契约。

因此，平台**不注册**、**不发布**、**不生成 SDK**、**不作为 Adapter 的目标**、**不出现在被管理清单中**。

## 七、本决策在契约层的可核对断言

本决策不是一句原则，而是可以在数据与接口层逐条核对的断言。评审与 CI 都可以按这张表检查：

| 断言                  | 核对位置                                                                                           | 核对方法                                       |
| --------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 平台不占用 `agt_` id  | `agents.id` 的 CHECK `^agt_[0-9A-HJKMNP-TV-Z]{26}$`                                                | 平台不调用注册端点                             |
| 平台无版本            | `agent_versions.agent_id REFERENCES agents(id)`                                                    | 平台无 `agents` 行即无版本                     |
| 平台不进调用记录      | `call_records.agent_id TEXT NOT NULL REFERENCES agents(id)`                                        | 平台无法构造合法的 `agent_id`                  |
| 平台不进部署与实例    | `agent_deployments.agent_id` / `agent_instances.agent_id` 均外键到 `agents(id)`                    | 同上                                           |
| 平台不进依赖边        | `agent_dependencies.source_agent_id` / `target_agent_id` 均外键到 `agents(id)`                     | 同上                                           |
| 平台不是能力来源      | `capabilities.agent_version_id REFERENCES agent_versions(id)`                                      | `capabilities` 是版本的派生索引（C-49）        |
| 平台无入向/出向凭证   | `agent_credentials_inbound.agent_id` / `agent_credentials_outbound.agent_id` 均外键到 `agents(id)` | 平台用 `internalToken`，不用 Agent Key 体系    |
| 平台无健康证据        | `agent_health_evidence.agent_id REFERENCES agents(id)`                                             | 平台健康由平台部署系统负责                     |
| 拓扑无平台节点        | `TopologyNode.type` 枚举 `project / environment / agent / capability / dependency`                 | 无 `platform` 取值可填                         |
| 平台行为审计为 system | `audit_events.actor_type` 枚举 `user / system / agent`                                             | 平台自动化行为取 `system`                      |
| 内部令牌不对外        | `internalToken` 的 `securitySchemes` 描述「仅用于平台内部 RPC，不对外暴露」                        | 对外端点的 `security` 中不出现 `internalToken` |

这张表的实际价值在于：**它把"平台不是 Agent"从一句需要在文档里反复解释的话，变成了外键约束与枚举取值**。当有人提出"要不要把平台也注册进来"时，答案是"外键不允许"，而不是"我们觉得不合适"。

## 八、路径与枚举里的 "agent" 字样不改变平台身份

OpenAPI 的路径中有大量以 `/v1/agents/{agent_id}/...` 形式出现的端点。这容易引发一个误解："平台里满地都是 agent 路径，平台不就是一个 Agent 吗？"答案是否定的——**路径里的 `agents` 指的是路径参数所指向的资源，不是调用方的身份**。把端点按调用方与主体的关系分类，边界一目了然：

| 端点类别                     | 代表端点                                                                                                                                                                                 | 调用方身份                                     | 平台在此扮演的角色                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------- |
| 管理类（主体是 Agent）       | `POST /v1/projects/{project_id}/agents/register`、`.../agents/{agent_id}/versions`、`.../enable`、`.../disable`、`.../credentials`、`.../invoke`、`.../debug`、`.../metrics`、`.../logs` | `userJwt`（用户）或平台内部（`internalToken`） | 平台的注册与治理 API。平台是**服务端与编排方**，不是被调用方              |
| 入向上报类（调用方是 Agent） | `POST /v1/agents/{agent_id}/heartbeat`、`POST /v1/agents/{agent_id}/status`、`POST /v1/agents/{agent_id}/events`                                                                         | `agentKey`（智能体）                           | 平台托管的入向端点。**智能体是调用方，平台是接收方**                      |
| 配置类                       | `GET /v1/agents/{agent_id}/config`（`agentKey` 或 `userJwt`）、`PUT /v1/agents/{agent_id}/config`（仅 `userJwt`）                                                                        | 智能体（拉取）或用户（更新）                   | 平台的配置分发 API。配置项在 `agent_config_items` 表中按租户与 Agent 归属 |
| 平台内部                     | `services/*` 之间的 RPC                                                                                                                                                                  | `internalToken`                                | 平台实现细节，**不出现在对外 OpenAPI 中**                                 |

第二类是本决策最直接的证据：**`heartbeat`、`status`、`events` 三个端点用 `agentKey` 认证**，说明它们的调用方必须持有 Agent Key——即必须是一个已注册的智能体。平台自身不需要向自己发心跳、不需要向自己上报状态、不需要向自己发业务事件。**平台没有 `agent_credentials_inbound` 的记录，就不会出现在这三个端点的合法调用方集合里**。

第三类也值得单独点出：`GET /v1/agents/{agent_id}/config` 同时接受 `agentKey` 与 `userJwt`，而 `PUT` 只接受 `userJwt`。这说明"智能体可以读自己的配置，但改配置必须由人来做"——这是智能体作为**被管理对象**的典型特征（配置是被下发的，不是自证的）。平台不需要这个限制，因为平台没有"自己的配置需要被别人下发"这回事。

同理，`.../agents/{agent_id}/invoke` 表达的是"平台作为调用方，去调用一个被管理的智能体"。这是 `Platform→Agent` 方向的出向调用，方向性在路径上是清楚的：调用是**平台发起的**，智能体是被调用的。

## 九、平台自身的依赖不进拓扑

拓扑的边有两个来源，与 `agent_dependencies.kind` 的枚举一一对应：

| 边的来源         | `kind`         | `source`   | 内容                                               |
| ---------------- | -------------- | ---------- | -------------------------------------------------- |
| 从调用链反填     | `runtime_dep`  | `observed` | 实际发生的智能体 → 智能体调用                      |
| 从 Manifest 声明 | `business_dep` | `manifest` | 智能体在 Manifest 的 `dependencies[]` 中声明的依赖 |

两类边的两端都是智能体，**平台的内部依赖不在这两类里**：

- 平台调用 Temporal 提交 workflow——这是平台依赖编排引擎，不是智能体依赖智能体；
- 平台读写 PostgreSQL——这是存储实现细节；
- 平台调用 Prometheus / Loki 做查询——这是观测实现细节。

这些依赖当然真实存在，但它们属于**部署与运维拓扑**（服务依赖图），不属于**业务智能体拓扑**。两者混在一张图里会造成严重的误读：租户看到"我的智能体依赖 Temporal"，会以为自己可以影响或替换 Temporal 的版本；实际上 Temporal 是平台提供的编排能力，租户看到的是编排定义里的节点，不是基础设施。

`TopologyNode.type` 的枚举（`project / environment / agent / capability / dependency`）中没有 `platform` 也没有 `service`，正是在数据结构层面把这两类拓扑隔开。因此本决策的一条推论是：**平台服务清单、平台的版本、平台的部署拓扑，不进入 `GET /v1/projects/{project_id}/topology` 的返回结构**；平台的这部分信息由平台自身的部署系统与运维视图负责。

## 备选方案

### 方案 A：平台注册为一个特殊类型的 Agent（`type = 'platform'` 或 `type = 'api_agent'`）

- **优点**：平台可以复用 Agent 的全部既有设施——目录、版本、部署、实例、凭证、健康、拓扑，代码路径统一，不需要额外的内部调用体系。
- **缺点**：**污染领域模型**。`agent.type` 的枚举（`llm_agent / workflow_agent / api_agent / rpa_agent / human_agent / tool_agent`）中每一项都描述"一种业务能力形态"，`platform` 不属于任何一种，硬塞进去要么扩枚举（让所有消费方都要处理新类型），要么谎称 `api_agent`（语义错误）；平台被迫拥有 `manifest_hash`、被迫被灰度路由命中、被迫出现在所有用户的智能体列表里；控制台需要处处特判"这一条是平台，别渲染成智能体卡片"。
- **否决原因**：省掉的是内部实现复杂度，付出的是对外概念污染与长期维护税。平台的调用形态（内部 RPC）与 Agent 的调用形态（对外契约）本就不同，用一个类型掩盖差异会让差异在别处爆发。

### 方案 B：平台注册为 Agent，但标记为"内部/不可见"

- **优点**：复用既有设施；对外列表通过过滤隐藏。
- **缺点**：**过滤不是隔离**。记录仍然存在于 `agents`、`agent_versions`、`agent_deployments`、`agent_instances` 中，占用 `agt_` id 空间，仍会出现在拓扑的 JOIN 结果里、仍会被 `call_records` 引用、仍需在每个列表接口里写过滤条件；过滤条件一旦漏写（新增接口时是高频事故），平台就会出现在用户的目录里。
- **否决原因**：把"不该存在的数据"的问题转成"每次查询都要记得过滤"的问题，后者必然漏。

### 方案 C：平台内部调用也走 Agent 契约（把内部服务包装成 Agent）

- **优点**：调用链、错误码、观测口径完全统一；平台的内部依赖关系也能出现在拓扑图上。
- **缺点**：内部服务要写 Manifest、要注册、要心跳、要有凭证轮换——为一个平台内部的函数调用引入完整的注册与生命周期体系；平台对平台的调用会污染 `call_records` 与指标（平台的内部错误率会与智能体的错误率混在一起）；`50008 TEMPORAL_UNAVAILABLE` 这类平台内部依赖故障会被记成"某个 Agent 调用失败"。
- **否决原因**：与 `docs/_archive/luodijianyi.md` 的总体策略「不让智能体互相兼容」是同一类问题的放大版——异构之间不互相迁就，而是各自守自己的契约、用适配层连接。平台内部服务的契约就是内部 API。

### 方案 D：平台与 Agent 混为一体，不做区分（"平台即最大的 Agent"）

- **优点**：概念最省，用户心智模型单一。
- **缺点**：租户隔离、权限模型、审计主体全部混淆；平台自身的部署与被管理智能体的部署在同一个 `agent_deployments` 表里竞争灰度权重；平台故障会表现为"某个 Agent 离线"，排障方向被误导。
- **否决原因**：两者的生命周期、故障域、责任归属完全不同，混为一体后每一次故障排查都要先回答"这是平台还是 Agent"。

## 影响与后果

### 正面

- **领域模型保持干净**：`agents` 表里的每一行都是一个真实的业务能力单元；`call_records` 的每一行都指向一个被管理的智能体；拓扑图里的每一处节点都对应一个可操作的对象。
- **平台可观测性不受影响**：平台与智能体共用同一套 OTel / Prometheus / Loki 基础设施（ADR-0011），平台的日志、指标、链路照常采集，只是走平台内部路径而非 Agent 契约。
- **内部调用不被业务语义污染**：平台的内部失败率、超时率不会混进智能体的 SLA 指标（注意 `call_records.call_kind='debug'` 已用独立 label 隔离调试流量，C-60 是同一思路的另一种应用）。
- **审计主体清晰**：`actor_type` 的 `user / system / agent` 三值语义明确，平台行为归 `system`。
- **认证边界清晰**：内部 RPC 用 `internalToken`（不对外暴露），对外端点用 `userJwt` / `agentKey` / `agentBootstrapKey`，两套凭据不会互相渗透。
- **裁决可被机器核对**：数据库的外键约束使得"平台不是 Agent"成为一条结构性事实，而不是一句约定——`call_records.agent_id` 指向 `agents(id)`，平台没有 `agt_` id 就无法被写成调用主体。

### 负面 / 代价

- **平台内部调用需要另一套约定**：内部 RPC 的错误语义、认证、超时与追踪不自动继承 Agent 契约的规则（`code → HTTP` 是函数等），必须单独定义并保持一致，否则排障时要在两套心智模型间切换。
- **内部与外部的 trace 衔接需要显式处理**：平台内部调用的 span 与平台 → 智能体的 span 处于同一条 trace 中，但只有后者进入业务侧的调用链视图，控制台的调用链页面不能完整呈现平台内部路径——这是有意的取舍，但必须在产品上说明，避免"调用链断了一段"的困惑。
- **"平台内部"的边界需要持续维护**：哪些调用算内部、哪些算对外，是一条会随架构演进而模糊的线。平台拆分成更多服务、或引入平台侧的对外开放能力时，这条线需要重新审视。
- **平台不可被租户"管理"**：不提供"把平台加入某项目"的接口——这是刻意的，但用户可能期望统一的对象列表，因此需要在控制台上明确区分"平台自身"与"被管理对象"。
- **内置 Demo 需要额外成本**：演示用智能体必须真实注册（走完整注册流程、拿凭证、心跳），演示环境的初始化脚本要比"内置一个假对象"复杂。
- **平台的自我状态不可被租户查询**：因为平台不在 `agents` / `agent_deployments` / `agent_instances` 中，租户无法在控制台里看到"平台当前是否健康"。这是刻意的——平台健康属于平台运营范畴——但对外沟通时需要说明"平台状态由平台侧负责，不通过租户视图呈现"。
- **口径需要在新功能设计时被反复确认**：任何新增的、看起来像"平台也能做的事"（如平台级批量调用、平台作为被调用方）都必须先对照本决策的断言表判定，而不是默认按 Agent 语义实现。

### 后续需要做的

1. **在注册准入路径上禁止注册平台自身**：注册服务应拒绝 `agent.name` 命中平台保留名的请求（如 `agentvisor`、`platform` 等保留名清单），并把保留名清单落到 glossary 或配置中，避免有人真的注册出一个叫"平台"的智能体造成混淆。
2. **定义并产出内部 RPC 的错误与认证规范**：在 `docs/security/auth-security.md`（尚未产出）中补充内部令牌的签发、轮换、有效期与失效处理，并说明内部 RPC 的错误返回结构与 Agent 契约的关系（是否沿用同一 `code` 空间）。
3. **在 `call_records` 的写入路径上加断言**：写入时校验 `deployment_id` / `agent_id` / `version_id` 三者自洽（同一部署必然对应同一 `agent_id` 与 `version_id`），防止内部实现误把平台内部调用写成业务调用记录。
4. **在拓扑构建逻辑中显式排除平台**：拓扑节点与边的组装只允许来自 `agents` / `agent_deployments` / `agent_dependencies` / `agent_instances` 四类来源，不存在"平台节点"这一分支，从而在代码层面保证平台不会出现在拓扑图上。
5. **在控制台上区分"平台自身"与"被管理对象"**：管理界面中不得把平台自身渲染为智能体卡片；平台级功能（平台设置、平台级告警规则）放在独立区域，避免与租户级对象混排。
6. **为演示环境的初始化脚本补齐真实注册流程**：把 Demo 智能体的初始化改为"调用注册端点 + 轮换出向凭证 + 启动心跳"的完整链路，而不是直接向数据库插入 `agents` 行，以确保演示环境与生产环境的对象形态完全一致。
