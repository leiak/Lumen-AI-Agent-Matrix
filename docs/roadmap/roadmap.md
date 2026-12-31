# 路线图（阶段 0 ~ 5）

> AgentVisor 的阶段划分、每阶段的目标与范围、交付物、退出标准与依赖关系。阶段的**硬指标**在 [里程碑](./milestones.md) 中定义。

**真源状态**：本文档是**阶段划分、范围边界、交付物清单与阶段依赖关系**的唯一真源。每个里程碑的**可量化硬指标**与验收方式见 [里程碑](./milestones.md)；逐条验收清单见 [验收标准](../engineering/testing/acceptance-criteria.md)。

## 相关

- [里程碑（M0~M5）](./milestones.md) —— 每个里程碑的硬指标、验收方式与阻塞项
- [验收标准](../engineering/testing/acceptance-criteria.md) —— 逐条验收清单，与里程碑逐条对齐
- [冲突裁决台账](../conflict-ledger.md) —— 各阶段依赖的裁决（C-01~C-64）
- [术语表与命名约定](../glossary.md) —— 贯穿全阶段的术语基准
- [错误码真源](../contracts/error-codes.yaml) —— 契约层的唯一真源
- [配置与环境变量清单](../operations/config-env.md) —— 环境变量名的唯一真源

---

## 0. 阶段总览

| 阶段       | 名称           | 里程碑 | 主题                               | 前置阶段 |
| ---------- | -------------- | ------ | ---------------------------------- | -------- |
| **阶段 0** | 契约与地基     | M0     | 把"平台长什么样"钉死为可执行的文件 | —        |
| **阶段 1** | 注册与生命周期 | M1     | 智能体进得来、活得起来             | 阶段 0   |
| **阶段 2** | 调用与运行时   | M2     | 调得对、调得稳、灰度可控           | 阶段 1   |
| **阶段 3** | 观测与告警     | M3     | 看得见、出问题能发现               | 阶段 2   |
| **阶段 4** | 编排与治理     | M4     | 串得起来、查得到、改得动           | 阶段 3   |
| **阶段 5** | 多租户与规模化 | M5     | 隔离得住、扛得住、发布得稳         | 阶段 4   |

> **规则 RM-01**：阶段划分**不按时间承诺**，按**能力依赖**排序。上一阶段的退出标准未全部达成，下一阶段不得进入**发布**，但可以进入**开发**（并行探索不阻塞）。
>
> **规则 RM-02**：每阶段的退出标准以 [里程碑](./milestones.md) 的硬指标为准，本文不重复定义数值，只做引用。
>
> **规则 RM-03**：任何阶段都不允许以"先上线再补文档"的方式跳过契约门禁（阶段 0 的门禁是永久性的）。

---

## 1. 阶段 0 —— 契约与地基（M0）

### 1.1 目标

把"平台到底长什么样"用**机器可校验**的文件钉死：API、错误码、Manifest Schema、编排 DSL、数据库 DDL 全部落成文件，并接入 CI 门禁，让"契约漂移"在合入前就被发现，而不是在生产上。

### 1.2 范围

**包含**：

- 错误码唯一真源与 `code → HTTP` 严格映射（ADR-0008）
- OpenAPI 3.1 契约（统一包络、认证主体矩阵、分页、幂等）
- Manifest Schema（JSON Schema 2020-12 + 12 条 `x-platform-rules`）
- 编排 DSL Schema 与 DAG 校验规则（O-01 ~ O-06）
- PostgreSQL 16 DDL 基线 + 行为/RLS 冒烟测试
- 契约门禁脚本与 CI 集成
- 术语表与冲突裁决台账

**不包含**：任何运行时实现、任何 HTTP 接口实现、任何前端页面。

### 1.3 交付物

| 交付物                | 路径                                           | 状态   |
| --------------------- | ---------------------------------------------- | ------ |
| 错误码唯一真源        | `docs/contracts/error-codes.yaml`              | 已就绪 |
| 平台 API 契约         | `docs/contracts/openapi.yaml`                  | 已就绪 |
| Manifest Schema       | `docs/contracts/agent-manifest.schema.json`    | 已就绪 |
| 编排 DSL Schema       | `docs/contracts/orchestration.schema.json`     | 已就绪 |
| 统一包络 Schema       | `docs/contracts/response-envelope.schema.json` | 已就绪 |
| 契约一致性校验器      | `docs/contracts/verify-contracts.py`           | 已就绪 |
| OpenAPI schema 同步器 | `docs/contracts/sync-openapi-schemas.py`       | 已就绪 |
| 数据库基线 DDL        | `docs/data/database-ddl.sql`                   | 已就绪 |
| DDL 冒烟测试          | `docs/data/ddl-smoke-test.sql`                 | 已就绪 |
| 术语表与命名约定      | `docs/glossary.md`                             | 已就绪 |
| 冲突裁决台账          | `docs/conflict-ledger.md`                      | 已就绪 |
| 工程规范              | `docs/engineering/engineering-standards.md`    | 已就绪 |
| CI/CD 流水线          | `docs/engineering/ci-cd.md`                    | 已就绪 |

### 1.4 退出标准

全部达成 [M0-1 ~ M0-11](../roadmap/milestones.md)：码表无重复、`code → HTTP` 是函数、OpenAPI 与码表双向覆盖、schema 镜像零漂移、OpenAPI 离线校验通过、DDL 可执行、冒烟 **20 条用例全 PASS**、应用角色 `NOSUPERUSER NOBYPASSRLS`、ID 前缀一致、门禁阻塞发布。

### 1.5 依赖

- **无前置阶段依赖**。
- 外部依赖：PostgreSQL 16 实例、Python 3.11+（`pyyaml` / `jsonschema`）、`openapi-spec-validator`。

### 1.6 待补

| 缺口                                                       | 影响                                                                         | 备注                                                                                                                                                                                                           |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/data/migrations/` 版本化迁移链目录尚未创建           | 目前只有基线快照 `database-ddl.sql`，无法执行"从零建库 → 增量升级"两条路径   | 首个版本迁移承载基线全量内容，规则见 [迁移指南 §3](../data/migration.md)                                                                                                                                       |
| 迁移 **runner** 未实现                                     | 迁移的版本记账、事务边界、`CREATE INDEX CONCURRENTLY` 无事务标记均无实现载体 | 选型已由 [ADR-0013](../adr/0013-orm-and-migration-tooling.md) 裁决；落地前用 `psql -v ON_ERROR_STOP=1 -f` 逐个执行                                                                                             |
| ~~`agent_deployments.weight` **无写接口**（GAP-01）~~      | ~~M5-6 的"改权重"回滚动作无 API 可依~~                                       | **已补齐**：`updateDeployment` 端点（`DeploymentUpdate.weight`）已由 **C-65** 落地，权重调整立即生效且不改期望态（见 [发布与灰度 §7.2](../engineering/release-rollout.md)），[OI-01](../open-issues.md) 已关闭 |
| ~~`docs/operations/config-env.md` 未登记事件总线地址变量~~ | ~~本地 compose 拉起了 broker，但进程侧拿不到总线地址~~                       | **已补齐**：`EVENT_BUS_URL` 等 6 个变量登记在 [配置清单 §13](../operations/config-env.md)（规则 CF-14 ~ CF-16），[OI-03](../open-issues.md) 已关闭                                                             |

---

## 2. 阶段 1 —— 注册与生命周期（M1）

### 2.1 目标

一个智能体能够被**写入目录**（`agents`）、**版本化**（`agent_versions`）、**部署到环境**（`agent_deployments`）、**拿到唯一凭据**（`agent_credentials_*`），并且整个过程**幂等、可校验、可审计**。

### 2.2 范围

**包含**：

- Manifest 校验器（JSON Schema + `x-platform-rules` 跨字段规则）
- 注册接口（`registerAgent`）、预校验接口（`validateManifest`）
- 版本生命周期（active / deprecated / retired）与 `manifest_hash` 幂等裁决（C-16）
- 部署状态机（期望态 `draft/registering/enabled/disabled/deprecated/deleted`）
- 凭证：入向（智能体持，平台存哈希）与出向（平台持，信封加密）两表拆分（C-15）
- Agent Key 发放与 bootstrap key 流程
- 注册链路审计事件

**不包含**：调用转发、指标查询、编排。

### 2.3 交付物

| 交付物                                 | 路径                                                     | 状态   |
| -------------------------------------- | -------------------------------------------------------- | ------ |
| 领域模型                               | `docs/domain/domain-model.md`                            | 已就绪 |
| 状态机（期望态/观测态二分，C-05）      | `docs/domain/state-machines.md`                          | 已就绪 |
| 双接入模式（native/adapted，ADR-0007） | `docs/adr/0007-dual-contract-mode-native-and-adapted.md` | 已就绪 |
| Adapter 契约                           | `docs/contracts/adapter-contract.md`                     | 已就绪 |
| 密钥管理                               | `docs/engineering/secrets-management.md`                 | 已就绪 |
| 智能体接入手册                         | `docs/engineering/runbooks/onboarding-agent.md`          | 已就绪 |
| 契约测试                               | `docs/engineering/testing/contract-testing.md`           | 已就绪 |
| 错误码与 HTTP 映射 ADR                 | `docs/adr/0008-error-code-to-http-mapping.md`            | 已就绪 |
| 认证方案 ADR                           | `docs/adr/0006-authentication-scheme.md`                 | 已就绪 |

### 2.4 退出标准

全部达成 [M1-1 ~ M1-19](../roadmap/milestones.md)：注册链路端到端 p99 < 300ms、校验 p99 < 50ms、注册幂等与版本冲突判定正确、`Idempotency-Key` 语义正确、凭证明文只返回一次、Manifest 非法输入判定准确率 100%、租户级名称唯一、平台侧失败 100% 非 2xx、注册 5xx < 0.1%，以及接入手册可执行、版本生命周期与日期语义、退役引用守卫、灰度权重可写且可审计、期望态迁移按部署粒度、目标态幂等与乐观锁、自举凭证发放可用、观测态闭环。

### 2.5 依赖

- 阶段 0 全部退出标准达成（尤其是**契约冻结**——注册接口在契约冻结后只能按变更流程演进）。
- 外部依赖：外部 IdP（OIDC，本地开发用 Keycloak）；平台**不建 users 表**（C-46）。

---

## 3. 阶段 2 —— 调用与运行时（M2）

### 3.1 目标

平台能把一次调用**正确路由**到正确的智能体版本，**正确归一化**响应（含智能体侧 `HTTP 200 + 非 0 code`），**正确记账**（`call_records`），并支持同步 / 流式 / 异步三种形态。

### 3.2 范围

**包含**：

- 同步调用 `invokeAgent`、流式调用 `invokeAgentStream`（SSE）、异步任务（提交 + 轮询 + 取消）
- 灰度路由（按 `weight` 归一化加权随机，C-21），命中记录 `version_id` + `hit_weight`
- Adapter 归一化层（`contract_mode=adapted`）与错误翻译
- 输出 schema 校验（`30013`）、SSE 协议违规检测（`30015`）
- `call_records` 流水落库（含 `tenant_id` / `version_id` / `hit_weight`，C-22）
- 超时与并发上限（`resources.max_concurrency`、能力级 `capability_max_concurrency`）
- 幂等键在调用链路的贯通

**不包含**：指标聚合与告警（阶段 3）、编排 DAG（阶段 4）。

### 3.3 交付物

| 交付物         | 路径                                           | 状态   |
| -------------- | ---------------------------------------------- | ------ |
| 流式与异步契约 | `docs/contracts/stream-async.md`               | 已就绪 |
| Adapter 契约   | `docs/contracts/adapter-contract.md`           | 已就绪 |
| SDK 规范       | `docs/engineering/sdk-spec.md`                 | 已就绪 |
| 状态机         | `docs/domain/state-machines.md`                | 已就绪 |
| 测试策略       | `docs/engineering/testing/test-strategy.md`    | 已就绪 |
| 故障排查手册   | `docs/engineering/runbooks/troubleshooting.md` | 已就绪 |

### 3.4 退出标准

全部达成 [M2-1 ~ M2-11](../roadmap/milestones.md)：平台路由开销 p99 < 50ms、同步调用端到端 p99 < 500ms、灰度偏差 ≤ ±2%、Adapter 归一化 100%、输出校验误判 0、包络 6 字段恒定、异步任务 24h 上限、SSE 序列 100% 合规、流水完整率 100%、适配器逻辑住在独立进程且内部 RPC 不进对外 OpenAPI、适配器宿主单列覆盖率门槛。

### 3.5 依赖

- 阶段 1 达成（否则没有可调用的智能体与凭据）。
- 外部依赖：智能体侧必须实现统一包络；`adapted` 模式依赖已注册的 Adapter 实现。

---

## 4. 阶段 3 —— 观测与告警（M3）

### 4.1 目标

每一次调用都能被观测到，每一次异常都能被告警发现，每一次告警都能被定位到链路与流水。

### 4.2 范围

**包含**：

- 平台指标目录（8 个指标）与**闭集**标签集
- `metric_query` 服务（对外指标查询唯一入口，强制注入租户过滤，C-30）
- 日志查询（直连 Loki，平台只查询，C-57）
- 链路传播（W3C `traceparent` 唯一权威，C-09）与链路聚合
- 告警规则（`alert_rules`，`expr` 由平台预置、用户不可自定义，C-29）与告警实例（`alerts`）
- 7 个平台能力名的唯一 PromQL 语义
- SLI / SLO 与错误预算
- 调试调用与 SLA 的隔离（`call_kind='debug'`，C-60）

**不包含**：审计事件的产品化（阶段 4）、容量保障（阶段 5）。

### 4.3 交付物

| 交付物                         | 路径                                                        | 状态   |
| ------------------------------ | ----------------------------------------------------------- | ------ |
| 观测性规范（指标目录唯一真源） | `docs/platform/observability.md`                            | 已就绪 |
| 告警规则与实例                 | `docs/platform/alert-rules.md`                              | 已就绪 |
| SLI / SLO 与错误预算           | `docs/engineering/observability-slo.md`                     | 已就绪 |
| 可观测栈 ADR                   | `docs/adr/0011-observability-stack-otel-prometheus-loki.md` | 已就绪 |
| 容量测试                       | `docs/engineering/capacity-testing.md`                      | 已就绪 |
| 事故响应手册                   | `docs/engineering/runbooks/incident-response.md`            | 已就绪 |
| 故障排查手册                   | `docs/engineering/runbooks/troubleshooting.md`              | 已就绪 |

### 4.4 退出标准

全部达成 [M3-1 ~ M3-10](../roadmap/milestones.md)：指标目录与契约枚举完全一致、标签闭集零违规、可用性 ≥ 99.9% 且错误预算消耗 < 50%、p99 SLO < 1000ms、告警延迟（**触发后链路时延** p99 < 60s，口径见 C-148；端到端发现时延 ≤ `N × 周期` 为结构界）、链路闭合率 ≥ 99%、debug 调用不污染 SLA、日志零泄漏、跨租户指标越权 0 次。

### 4.5 依赖

- 阶段 2 达成（否则没有调用流水可观测）。
- 外部依赖：智能体侧直连 OTel Collector / Prometheus（C-57），否则链路闭合率与指标覆盖不达标。

---

## 5. 阶段 4 —— 编排与治理（M5 之前）（M4）

### 5.1 目标

多个智能体可以被编排成一条 DAG 并**真正跑起来**；平台的操作全部**可审计**；配置可以**分层继承**。

### 5.2 范围

**包含**：

- 编排 DSL 定义与校验（O-01 ~ O-06：环、悬空边、end 节点、能力引用）
- `run` 接口语义收窄为**向 Temporal 提交 workflow**（ADR-0004 / C-41），返回 `{workflow_id, run_id, execution_id}`
- 编排执行态镜像（`orchestration_executions.node_states`）
- 审计事件（所有写操作 100% 覆盖）
- 配置 6 层继承与合并（逐层 deep-merge，数组整体替换，C-26）
- 依赖拓扑（`runtime_dep` 自动反填 + `business_dep` 声明，C-25）
- 事件总线（outbox + at-least-once + 消费端幂等，C-58）

**不包含**：跨区域多活（阶段 5 之后）、计费。

### 5.3 交付物

| 交付物                | 路径                                                | 状态   |
| --------------------- | --------------------------------------------------- | ------ |
| 编排契约              | `docs/contracts/orchestration.md`                   | 已就绪 |
| Temporal 编排引擎 ADR | `docs/adr/0004-temporal-as-orchestration-engine.md` | 已就绪 |
| 审计事件              | `docs/platform/audit-events.md`                     | 已就绪 |
| 领域模型              | `docs/domain/domain-model.md`                       | 已就绪 |
| 状态机                | `docs/domain/state-machines.md`                     | 已就绪 |
| 发布与灰度            | `docs/engineering/release-rollout.md`               | 已就绪 |
| 迁移指南              | `docs/data/migration.md`                            | 已就绪 |

### 5.4 退出标准

全部达成 [M4-1 ~ M4-17](../roadmap/milestones.md)：DSL 校验漏检率 0、`run` 只提交不执行、镜像延迟 p95 < 3s、Temporal 故障隔离、审计覆盖率 100%、配置继承语义正确、事件幂等、依赖拓扑正确、危险能力需显式放行、人工审批三态分清、打包准入与版本守卫、重试判据归一、镜像回写纪律、执行目标解析钉死、错误码翻译唯一、嵌套并行归属方向、编号与用例一对一。

### 5.5 依赖

- 阶段 3 达成（否则执行态无法观测，事故不可定位）。
- 外部依赖：Temporal 集群（namespace 按环境隔离）。

---

## 6. 阶段 5 —— 多租户与规模化（M5）

### 6.1 目标

平台在**真实多租户**与**真实流量**下保持：数据隔离得住、流量限得住、容量扛得住、发布回滚快、密钥轮换不断。

### 6.2 范围

**包含**：

- 多租户隔离（RLS + 应用层双保险，C-10）与应用角色约束
- 限流与配额（短窗口 `10006` / 长窗口 `40007`，C-01、C-55）
- 容量模型与压测（100 租户 / 5000 智能体 / 2000 QPS）
- 部署拓扑与高可用形态（K8s、依赖中间件 HA）
- 发布与灰度（影子流量、开关、数据库兼容规则、回滚手册）
- 密钥轮换与应急吊销（双活窗口 = 2 × `heartbeat_interval_sec`）
- 数据保留与清理

**不包含**：跨区域双活、计费与结算、自助式配额售卖。

### 6.3 交付物

| 交付物              | 路径                                          | 状态   |
| ------------------- | --------------------------------------------- | ------ |
| 多租户 RLS 隔离 ADR | `docs/adr/0009-multi-tenant-rls-isolation.md` | 已就绪 |
| 租户隔离说明        | `docs/domain/tenancy-isolation.md`            | 已就绪 |
| 部署拓扑            | `docs/engineering/deployment-topology.md`     | 已就绪 |
| 容量测试            | `docs/engineering/capacity-testing.md`        | 已就绪 |
| 发布与灰度          | `docs/engineering/release-rollout.md`         | 已就绪 |
| 密钥管理            | `docs/engineering/secrets-management.md`      | 已就绪 |
| 配置与环境变量清单  | `docs/operations/config-env.md`               | 已就绪 |
| 本地开发环境        | `docs/engineering/local-dev.md`               | 已就绪 |
| 数据模型说明        | `docs/data/data-model-notes.md`               | 已就绪 |

### 6.4 退出标准

全部达成 [M5-1 ~ M5-10](../roadmap/milestones.md)：跨租户可见性 0、仓储方法强制 `RequestContext`、容量达标（QPS 2000 稳态下 p99 劣化 ≤ 20%）、限流与配额生效、幂等键生效、回滚 ≤ 5 分钟、数据库变更零停机、密钥轮换零中断、应急吊销 ≤ 5 分钟、可观测性完备率 100%。

### 6.5 依赖

- 阶段 4 达成（否则事件与配置继承无落地载体）。
- 外部依赖：K8s 集群、PostgreSQL 主备、Redis 集群、NATS JetStream 集群、Temporal 集群、对象存储、KMS/Vault。

---

## 7. 跨阶段约束

| 编号      | 约束                                                                                                                                   |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **RM-10** | 契约真源（`docs/contracts/`）**只增不改语义**：破坏性变更必须走 ADR-0002 的冻结与变更流程，并在 `docs/conflict-ledger.md` 登记裁决编号 |
| **RM-11** | 数据库变更遵守 [迁移指南](../data/migration.md) 的向后兼容规则：先加列后改代码、先双写后切读、删列跨两个版本                           |
| **RM-12** | 所有新增配置项必须先登记到 [配置与环境变量清单](../operations/config-env.md)，再进入代码                                               |
| **RM-13** | 每个阶段结束时必须更新本页的"交付物状态"列，**不允许**出现"未就绪但已声称交付"                                                         |
| **RM-14** | 任何阶段的退出标准判定以 [验收标准](../engineering/testing/acceptance-criteria.md) 的逐条执行结果为准，不接受口头确认                  |
| **RM-15** | 平台**不是**智能体（ADR-0014）：平台内部服务互调走内部 API，不走 Agent 契约；编排执行由 Temporal 承载（ADR-0004）                      |

---

## 8. 文档就绪度总览

| 领域 | 文档                                                                    | 就绪 | 备注                                                                                  |
| ---- | ----------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------- |
| 契约 | `docs/contracts/*`                                                      | ✅   | 唯一真源集合，含 2 个门禁脚本                                                         |
| 数据 | `docs/data/*`                                                           | ✅   | 基线 DDL、冒烟、数据模型说明、迁移指南                                                |
| 领域 | `docs/domain/*`                                                         | ✅   | 领域模型、状态机、租户隔离                                                            |
| 平台 | `docs/platform/*`                                                       | ✅   | 观测性、告警规则、审计事件                                                            |
| 工程 | `docs/engineering/*`                                                    | ✅   | 9 篇 + 3 篇测试 + 3 篇运行手册                                                        |
| 运维 | `docs/operations/config-env.md`                                         | ✅   | 环境变量唯一真源                                                                      |
| 路线 | `docs/roadmap/*`                                                        | ✅   | 路线图与里程碑                                                                        |
| ADR  | `docs/adr/*`                                                            | ✅   | 0001 ~ 0014 连续、状态字段合法（编号与状态由 `python docs/_lint_docs.py` 的 L2 校验） |
| 归档 | `docs/_archive/`                                                        | ✅   | 5 篇原文逐字节快照 + 迁移映射表（覆盖旧文全部一级章节）                               |
| 收口 | `docs/open-issues.md`、`docs/README.md`、`README.md`、`VERIFICATION.md` | ✅   | 开放问题台账、文档索引、项目入口与验证记录                                            |
