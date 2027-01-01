# AgentVisor 文档体系

> AgentVisor 的**规范体系入口**。本目录回答三个问题：**文档在哪**、**某个事实以哪里为准**、**改了之后走什么流程**。

**规模**：77 篇 Markdown（37,703 行，含 6 篇归档快照）+ 8 份机器可读契约产物（8,069 行）+ 33 个校验脚本 + 5 个生成器。

## 相关

- [项目入口 README](../README.md) —— 项目定位、现状、按角色的阅读路径
- [验证记录 VERIFICATION.md](../VERIFICATION.md) —— 每一项验证的实际输出与结论
- [冲突裁决台账](./conflict-ledger.md) —— 145 条契约级冲突的唯一裁决落点（C-01 ~ C-151）
- [未决问题台账](./open-issues.md) —— 11 条登记条目（OI-01 ~ OI-09 已裁决、OI-10 ~ OI-11 未裁决），每条带阻塞对象与负责人
- [ADR 索引](./adr/README.md) —— 19 篇架构决策记录

---

## 0. 本目录的约束

> **规则 DS-01（单一真源）**：**每类事实只在一个地方定义**，其它文档一律**引用**。发现两处定义同一事实，即为缺陷。
>
> **规则 DS-02（机器可校验）**：凡是**能被机器判定的事实**（错误码、字段名、路径、约束、覆盖率），必须落成**机器可读产物**并接入 CI 门禁，而不是只写在散文里。
>
> **规则 DS-03（冻结机制）**：契约类文档受 [ADR-0002](./adr/0002-contract-freeze-and-single-source-of-truth.md) 约束。变更必须走 §5 的流程，不得"先改代码再补文档"。
>
> **规则 DS-04（可追溯）**：任何裁决都必须**有落点**（台账 `C-xx` 或 ADR 编号），任何未决问题都必须**有阻塞对象与负责人**。

---

## 1. 按角色的阅读路径

| 角色                                       | 先读                                                                                                       | 再读                                                                                                                                            | 最后读                                                                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **智能体开发者**（要把自己的智能体接进来） | [接入手册](./engineering/runbooks/onboarding-agent.md)                                                     | [Manifest 规范](./contracts/agent-manifest.md) · [Adapter 契约](./contracts/adapter-contract.md) · [响应包络](./contracts/response-envelope.md) | [契约测试](./engineering/testing/contract-testing.md) · [自检清单](./engineering/runbooks/onboarding-agent.md) §7 |
| **平台后端**                               | [API 索引](./contracts/api-index.md) · [错误码真源](./contracts/error-codes.yaml)                          | [领域模型](./domain/domain-model.md) · [状态机](./domain/state-machines.md) · [租户隔离](./domain/tenancy-isolation.md)                         | [端到端时序](./domain/sequences.md) · [工程规范](./engineering/engineering-standards.md)                          |
| **平台前端 / 控制台**                      | [控制台视图字段契约](./platform/console-views.md)                                                          | [视觉规范](./platform/console-visual-spec.md) · [观测性](./platform/observability.md)                                                           | [API 索引](./contracts/api-index.md) §4 · [权限点](./security/roles-permissions.md)                               |
| **SRE / 运维**                             | [部署拓扑](./engineering/deployment-topology.md) · [SLO 与观测](./engineering/observability-slo.md)        | [事故响应手册](./engineering/runbooks/incident-response.md) · [告警规则](./platform/alert-rules.md)                                             | [密钥管理](./engineering/secrets-management.md) · [发布与灰度](./engineering/release-rollout.md)                  |
| **安全 / 合规**                            | [认证与安全](./security/auth-security.md) · [威胁模型](./security/threat-model.md)                         | [角色与权限](./security/roles-permissions.md) · [配置与密钥](./security/secrets-config.md)                                                      | [数据留存与脱敏](./security/data-retention-and-masking.md) · [审计事件](./platform/audit-events.md)               |
| **测试 / QA**                              | [测试策略](./engineering/testing/test-strategy.md) · [契约测试](./engineering/testing/contract-testing.md) | [验收标准](./engineering/testing/acceptance-criteria.md)                                                                                        | [CI/CD](./engineering/ci-cd.md) §5 · [里程碑](./roadmap/milestones.md)                                            |
| **技术负责人 / 评审者**                    | [路线图](./roadmap/roadmap.md) · [里程碑](./roadmap/milestones.md)                                         | [冲突裁决台账](./conflict-ledger.md) · [未决问题](./open-issues.md)                                                                             | [ADR 索引](./adr/README.md) · [验证记录](../VERIFICATION.md)                                                      |

---

## 2. 目录结构与文档清单

```
docs/
├── README.md                 ← 本文件：索引 / 真源矩阵 / 变更流程
├── glossary.md               术语、枚举、ID 前缀、命名约定
├── conflict-ledger.md        145 条冲突 → 唯一裁决落点（机检）
├── open-issues.md            11 条登记条目（阻塞对象 + 负责人 + 截止）
├── adr/                      19 篇 ADR + 索引
├── contracts/                契约层：接口、Manifest、包络、错误码、Adapter、适配器宿主、健康、流式异步、编排
├── domain/                   领域层：模型、状态机、时序、租户隔离、生命周期与漂移
├── data/                     数据层：DDL、逐表注解、迁移指南
├── security/                 安全层：认证、权限、限流、密钥、威胁模型、留存脱敏
├── platform/                 平台层：可观测、审计、告警、控制台视图与视觉
├── engineering/              工程层：规范、本地开发、CI/CD、部署拓扑、SLO、容量、发布、密钥、SDK
│   ├── testing/              测试策略 / 契约测试 / 验收标准
│   └── runbooks/             接入手册 / 故障排查 / 事故响应
├── operations/               运维层：环境变量与配置清单
├── roadmap/                  路线图 / 里程碑
└── _archive/                 原始 5 篇快照 + 迁移映射表（只读、豁免区）
```

### 2.1 契约层 `docs/contracts/`

| 文档                                                     | 定位                                                                           | 行数 |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ | ---- |
| [api-index.md](./contracts/api-index.md)                 | 平台 HTTP 接口清单与横切语义（认证主体 / 幂等 / 分页 / 限流）；旧→新路径迁移表 | 691  |
| [agent-manifest.md](./contracts/agent-manifest.md)       | Manifest 字段语义、必填/条件必填、校验规则、版本化                             | 650  |
| [response-envelope.md](./contracts/response-envelope.md) | 包络恒定字段集、错误形态、分页/异步/流式体                                     | 325  |
| [error-codes.md](./contracts/error-codes.md)             | 错误码分区、命名规则、HTTP 映射原则、retryable、details 结构、如何新增         | 327  |
| [adapter-contract.md](./contracts/adapter-contract.md)   | 双 `contract_mode`、6 类 Profile、错误翻译、插件注册                           | 467  |
| [adapter-runtime.md](./contracts/adapter-runtime.md)     | 适配器宿主的内部 RPC 契约：端点、请求体、认证、错误口径、超时归属、健康探针    | 352  |
| [health-heartbeat.md](./contracts/health-heartbeat.md)   | 证据模型、Health Evaluator、探测参数、离线/降级                                | 583  |
| [stream-async.md](./contracts/stream-async.md)           | SSE 事件状态机、seq 规则、断连、取消、24h 上限、结果外置                       | 649  |
| [orchestration.md](./contracts/orchestration.md)         | DSL 语义、节点/边/表达式方言、并行、与 Temporal 的映射边界                     | 867  |
| [version-compat.md](./contracts/version-compat.md)       | SemVer、`schema_version`、API 版本、弃用窗口、兼容矩阵、破坏性检测             | 661  |
| [samples/README.md](./contracts/samples/README.md)       | 正/反样例语料清单与期望结论                                                    | 224  |

### 2.2 领域层 `docs/domain/`

| 文档                                                      | 定位                                                     | 行数 |
| --------------------------------------------------------- | -------------------------------------------------------- | ---- |
| [domain-model.md](./domain/domain-model.md)               | 实体定义、ER 图、基数、聚合边界、不变量                  | 442  |
| [state-machines.md](./domain/state-machines.md)           | 期望态/观测态二分 + 全部状态图 + Health Evaluator 判定表 | 620  |
| [sequences.md](./domain/sequences.md)                     | 九条主链路时序图 + "时序消息 → 实现落点"逐条对照表       | 907  |
| [tenancy-isolation.md](./domain/tenancy-isolation.md)     | 租户隔离强制规则、RLS 策略、数据访问层注入、越权审计     | 411  |
| [lifecycle-and-drift.md](./domain/lifecycle-and-drift.md) | 注册→上线→版本→废弃→下线→归档，及期望态/观测态漂移收敛   | 469  |

### 2.3 数据层 `docs/data/` / 安全层 `docs/security/`

| 文档                                                                      | 定位                                                       | 行数 |
| ------------------------------------------------------------------------- | ---------------------------------------------------------- | ---- |
| [data-model-notes.md](./data/data-model-notes.md)                         | DDL 的逐表注解：用途、索引、租户列、分区与查询模式         | 430  |
| [migration.md](./data/migration.md)                                       | 迁移流程、向后兼容规则、回滚判定、seed 规范                | 330  |
| [auth-security.md](./security/auth-security.md)                           | 认证主体矩阵、JWT claims、Agent Key 生命周期、签名         | 664  |
| [roles-permissions.md](./security/roles-permissions.md)                   | 角色、权限点全表、全量矩阵、invoker 数据范围、求值算法     | 572  |
| [rate-quota.md](./security/rate-quota.md)                                 | 限流维度 D1~D6 与算法、存储位置、响应头、429 与 40007 区分 | 378  |
| [secrets-config.md](./security/secrets-config.md)                         | 配置合并算法、`secret_ref` 语法、信封加密、轮换双活窗口    | 596  |
| [threat-model.md](./security/threat-model.md)                             | STRIDE、数据流图、信任边界、攻击面、缓解与残余风险         | 320  |
| [data-retention-and-masking.md](./security/data-retention-and-masking.md) | 保留期矩阵、脱敏字典、清理作业                             | 392  |

### 2.4 平台层 `docs/platform/` / 工程层 `docs/engineering/`

| 文档                                                                           | 定位                                                                 | 行数 |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ---- |
| [observability.md](./platform/observability.md)                                | 指标目录、平台能力名语义、属性字典、采样、基数治理                   | 396  |
| [audit-events.md](./platform/audit-events.md)                                  | 审计动作枚举、事件 schema、outbox、投递语义、保留期                  | 637  |
| [alert-rules.md](./platform/alert-rules.md)                                    | 规则模型、metric→PromQL 语义表、默认规则、去抖恢复、告警实例生命周期 | 445  |
| [console-views.md](./platform/console-views.md)                                | **视图字段契约**：每个字段标注来源接口与响应 schema 路径             | 1620 |
| [console-visual-spec.md](./platform/console-visual-spec.md)                    | 配色状态色、图表选型、栅格、空/错/加载态、大屏、a11y、i18n           | 652  |
| [engineering-standards.md](./engineering/engineering-standards.md)             | Monorepo、模块边界、分层依赖、lint、提交分支、覆盖率门槛             | 835  |
| [local-dev.md](./engineering/local-dev.md)                                     | compose 服务清单与端口、启动顺序、seed、demo agent、常见问题         | 648  |
| [ci-cd.md](./engineering/ci-cd.md)                                             | 流水线阶段、门禁清单、制品策略、环境晋级、发布/回滚触发              | 563  |
| [deployment-topology.md](./engineering/deployment-topology.md)                 | 部署形态、组件副本、HPA、迁移 Job、可用区与 RPO/RTO                  | 554  |
| [observability-slo.md](./engineering/observability-slo.md)                     | SLI 定义、SLO 目标值、错误预算、告警规则名映射                       | 647  |
| [capacity-testing.md](./engineering/capacity-testing.md)                       | 容量模型、k6 场景骨架、基线、性能红线                                | 785  |
| [release-rollout.md](./engineering/release-rollout.md)                         | 发布流程、版本号与制品、灰度开关、影子流量、回滚手册                 | 523  |
| [secrets-management.md](./engineering/secrets-management.md)                   | KMS/Vault、KEK/DEK 轮换、证书签发、应急吊销                          | 450  |
| [sdk-spec.md](./engineering/sdk-spec.md)                                       | SDK 功能矩阵、幂等/重试/超时/熔断、trace 注入、异常层级              | 389  |
| [testing/test-strategy.md](./engineering/testing/test-strategy.md)             | 测试分层边界、替身策略、场景编号空间、缺陷分级、准入门禁             | 598  |
| [testing/contract-testing.md](./engineering/testing/contract-testing.md)       | 契约测试层次、`TC-*` 用例编号、断言判据、门禁级别                    | 3791 |
| [testing/acceptance-criteria.md](./engineering/testing/acceptance-criteria.md) | M0~M5 逐条验收：度量口径、执行方式、判据、证据形式                   | 299  |
| [runbooks/onboarding-agent.md](./engineering/runbooks/onboarding-agent.md)     | 智能体接入的操作步骤与自检清单                                       | 690  |
| [runbooks/troubleshooting.md](./engineering/runbooks/troubleshooting.md)       | 症状 → 排查路径索引                                                  | 494  |
| [runbooks/incident-response.md](./engineering/runbooks/incident-response.md)   | 事故分级、止损手段、升级沟通、恢复验证、复盘与演练                   | 585  |
| [operations/config-env.md](./operations/config-env.md)                         | 平台环境变量名、类型、默认值、必填性、来源与生效范围                 | 475  |

### 2.5 决策与路线 `docs/adr/` `docs/roadmap/`

- [ADR 索引](./adr/README.md) —— 19 篇决策的一览表与状态定义
- [路线图](./roadmap/roadmap.md) —— 阶段 0~5 的目标、范围、交付物、退出标准、依赖
- [里程碑](./roadmap/milestones.md) —— M0~M5 的**硬指标**（编号、口径、阈值）

### 2.6 根级文档与归档

| 文档                                       | 定位                                                       | 行数                        |
| ------------------------------------------ | ---------------------------------------------------------- | --------------------------- |
| [README.md](./README.md)                   | 本文件：索引、真源矩阵、变更流程、门禁不变量               | —（本文件，行数随编辑变动） |
| [glossary.md](./glossary.md)               | 术语、枚举、ID 前缀、命名约定                              | 204                         |
| [conflict-ledger.md](./conflict-ledger.md) | 143 条冲突 → 唯一裁决落点（机检）                          | 214                         |
| [open-issues.md](./open-issues.md)         | 10 条登记条目（阻塞对象 + 负责人 + 截止 + 保守默认）       | 361                         |
| [_archive/README.md](./_archive/README.md) | 归档说明与《迁移映射表》（旧文一级章节 → 现行文档）        | 155                         |
| [_archive/ 5 篇原文](./_archive/)          | 原始设计的**逐字节**快照（只读、豁免区；不再作为裁决依据） | 2,625                       |

---

## 3. 真源矩阵

> 一类事实 → **唯一**定义位置。其余文档一律**引用**，不复制、不重定义、不改写。
> 括号内为**校验方式**。

### 3.1 机器可读产物（最高权威）

| 事实                                                    | 唯一真源                                                                                    | 校验方式  |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------- |
| 错误码全集（code / const / HTTP / retryable / details） | [`docs/contracts/error-codes.yaml`](./contracts/error-codes.yaml)                           | 25,994 B  |
| Manifest 结构与跨字段规则                               | [`docs/contracts/agent-manifest.schema.json`](./contracts/agent-manifest.schema.json)       | 19,906 B  |
| 统一包络结构                                            | [`docs/contracts/response-envelope.schema.json`](./contracts/response-envelope.schema.json) | 7,133 B   |
| 编排 DSL 结构                                           | [`docs/contracts/orchestration.schema.json`](./contracts/orchestration.schema.json)         | 9,419 B   |
| 端点形状（路径 / 方法 / 请求体 / 响应体 / 状态码）      | [`docs/contracts/openapi.yaml`](./contracts/openapi.yaml)                                   | 148,673 B |
| 物理表结构、索引、约束、RLS                             | [`docs/data/database-ddl.sql`](./data/database-ddl.sql)                                     | 36,945 B  |

### 3.2 语义真源（Markdown）

| 事实                                      | 唯一真源                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| 术语、枚举、ID 前缀、命名约定             | [`glossary.md`](./glossary.md)                                                               |
| 平台 HTTP 接口清单与横切语义              | [`contracts/api-index.md`](./contracts/api-index.md)                                         |
| 认证主体 → 凭据 → 接口 映射               | [`security/auth-security.md`](./security/auth-security.md)                                   |
| 角色 → 权限点 与 权限点 → action 矩阵     | [`security/roles-permissions.md`](./security/roles-permissions.md)                           |
| 限流维度与算法                            | [`security/rate-quota.md`](./security/rate-quota.md)                                         |
| 配置合并算法、`secret_ref` 语法、信封加密 | [`security/secrets-config.md`](./security/secrets-config.md)                                 |
| 保留期与脱敏字典                          | [`security/data-retention-and-masking.md`](./security/data-retention-and-masking.md)         |
| 领域语义与不变量                          | [`domain/domain-model.md`](./domain/domain-model.md)                                         |
| 期望态 / 观测态定义与迁移规则             | [`domain/state-machines.md`](./domain/state-machines.md)                                     |
| 健康证据与 Health Evaluator 判定          | [`contracts/health-heartbeat.md`](./contracts/health-heartbeat.md)                           |
| 租户隔离规则与 RLS 用法                   | [`domain/tenancy-isolation.md`](./domain/tenancy-isolation.md)                               |
| 平台指标目录与能力名语义                  | [`platform/observability.md`](./platform/observability.md)                                   |
| 告警规则、PromQL 语义、告警实例生命周期   | [`platform/alert-rules.md`](./platform/alert-rules.md)                                       |
| 审计动作枚举与事件 schema                 | [`platform/audit-events.md`](./platform/audit-events.md)                                     |
| 适配器宿主的内部 RPC 契约                 | [`contracts/adapter-runtime.md`](./contracts/adapter-runtime.md)                             |
| 控制台**字段**契约                        | [`platform/console-views.md`](./platform/console-views.md)                                   |
| 控制台**视觉**契约                        | [`platform/console-visual-spec.md`](./platform/console-visual-spec.md)                       |
| SLI / SLO / 错误预算                      | [`engineering/observability-slo.md`](./engineering/observability-slo.md)                     |
| 环境变量名                                | [`operations/config-env.md`](./operations/config-env.md)                                     |
| 迁移流程与兼容规则                        | [`data/migration.md`](./data/migration.md)                                                   |
| 里程碑硬指标                              | [`roadmap/milestones.md`](./roadmap/milestones.md)                                           |
| 验收执行方式与判据                        | [`engineering/testing/acceptance-criteria.md`](./engineering/testing/acceptance-criteria.md) |
| 契约测试用例编号与断言规则                | [`engineering/testing/contract-testing.md`](./engineering/testing/contract-testing.md)       |
| 已裁决冲突的唯一落点                      | [`conflict-ledger.md`](./conflict-ledger.md)                                                 |
| 未决问题                                  | [`open-issues.md`](./open-issues.md)                                                         |

### 3.3 决策真源

**ADR 负责"为什么"，文档负责"是什么"。** 一份 ADR 记录**决策、背景、备选方案与否决理由、后果**；它**不重复**规范正文。二者冲突时，以对应规范文档的**当前**表述为准，并回到 ADR 补一条修订记录。

| 编号                                                                     | 决策                                                                  |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| [ADR-0001](./adr/0001-nestjs-typescript-backend.md)                      | 后端采用 NestJS / TypeScript                                          |
| [ADR-0002](./adr/0002-contract-freeze-and-single-source-of-truth.md)     | 契约冻结与单一真源机制                                                |
| [ADR-0003](./adr/0003-postgresql-over-neo4j.md)                          | 关系库选 PostgreSQL 16（非 Neo4j）                                    |
| [ADR-0004](./adr/0004-temporal-as-orchestration-engine.md)               | 编排引擎采用 Temporal；平台只做 DSL 定义/校验 + 执行态展示            |
| [ADR-0005](./adr/0005-desired-vs-observed-state.md)                      | 期望态 / 观测态二分                                                   |
| [ADR-0006](./adr/0006-authentication-scheme.md)                          | 认证方案（外部 IdP + Agent Key + 内部令牌）                           |
| [ADR-0007](./adr/0007-dual-contract-mode-native-and-adapted.md)          | 双接入模式 `native` / `adapted`                                       |
| [ADR-0008](./adr/0008-error-code-to-http-mapping.md)                     | 错误码 → HTTP 是函数                                                  |
| [ADR-0009](./adr/0009-multi-tenant-rls-isolation.md)                     | 多租户 RLS 隔离                                                       |
| [ADR-0010](./adr/0010-event-bus-and-outbox.md)                           | 事件总线与 outbox                                                     |
| [ADR-0011](./adr/0011-observability-stack-otel-prometheus-loki.md)       | 可观测栈（OTel / Prometheus / Loki）                                  |
| [ADR-0012](./adr/0012-monorepo-and-toolchain.md)                         | Monorepo 与工具链                                                     |
| [ADR-0013](./adr/0013-orm-and-migration-tooling.md)                      | SQL-first 版本化迁移 + 类型安全 TS 查询层                             |
| [ADR-0014](./adr/0014-platform-is-not-an-agent.md)                       | 平台本身不是智能体                                                    |
| [ADR-0015](./adr/0015-single-copy-archived-originals.md)                 | 旧设计文档的单一副本与完整性基线（根 `doc/` 已删除）                  |
| [ADR-0016](./adr/0016-versioned-migration-chain-and-runner.md)           | 版本化迁移链与迁移 Runner（记账、只前滚不修改、门禁实跑）             |
| [ADR-0017](./adr/0017-orchestration-dsl-version-and-workflow-pinning.md) | 编排 DSL 版本即 workflow 版本（一个版本一份实现，`patched()` 收敛口） |
| [ADR-0018](./adr/0018-alert-engine-evaluation-loop-and-metric-source.md) | 告警引擎的评估循环与指标数据源（独立进程、平台查询路径、失败≠不满足） |
| [ADR-0019](./adr/0019-adapter-host-process-and-internal-rpc.md)          | 适配器宿主是独立进程 + 内部 RPC 通道（超时只算一次、scope 必填）      |

---

## 4. 机器可读产物与校验脚本

### 4.1 产物（8 份）

| 产物                 | 路径                                           | 规模      |
| -------------------- | ---------------------------------------------- | --------- |
| 错误码真源           | `docs/contracts/error-codes.yaml`              | 28,864 B  |
| OpenAPI 3.1 全量端点 | `docs/contracts/openapi.yaml`                  | 202,943 B |
| Manifest Schema      | `docs/contracts/agent-manifest.schema.json`    | 20,788 B  |
| 编排 DSL Schema      | `docs/contracts/orchestration.schema.json`     | 9,861 B   |
| 响应包络 Schema      | `docs/contracts/response-envelope.schema.json` | 7,133 B   |
| 数据库基线 DDL       | `docs/data/database-ddl.sql`                   | 43,088 B  |
| DDL 冒烟测试         | `docs/data/ddl-smoke-test.sql`                 | 18,400 B  |
| 本地演示种子         | `docs/data/local-dev-seed.sql`                 | 3,316 B   |

### 4.2 校验脚本（33 个）+ 5 个生成器

| 脚本                                                  | 校验内容                                                                                                                                                                                                                                                                                                                                                                                                   | 退出码                              |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `docs/contracts/verify-contracts.py`                  | 10 项契约一致性检查（V1~V8，含样例语料）                                                                                                                                                                                                                                                                                                                                                                   | 0 = 全通过                          |
| `docs/contracts/sync-openapi-schemas.py`              | 内嵌 schema 镜像**零漂移**                                                                                                                                                                                                                                                                                                                                                                                 | 0 = 无漂移                          |
| `docs/platform/_check_console_coverage.py`            | 控制台字段**反向覆盖率** ≥ 95%、无悬空字段、**枚举闭集一致**（CE-1 文档 / CE-2 前端代码 / CE-3 i18n 文案键）                                                                                                                                                                                                                                                                                               | 0 = 达标                            |
| `docs/platform/_check_console_theme.py`               | 控制台主题机检（VS-C1~VS-C3）：§3 七张色表 ↔ `tokens.css` **双向**一致（令牌名 / 亮值 / 暗值逐字相等）、状态色**族内**唯一（含 VS-09 的 `unknown` / `disabled` 明度差 ΔL\* ≥ 15）、徽章与正文对比度 ≥ 4.5:1（阈值从 §3.8 对比度表**读出**）                                                                                                                                                                | 0 = 全通过                          |
| `docs/contracts/_check_legacy_paths.py`               | 旧路径字面量清零（26 条）                                                                                                                                                                                                                                                                                                                                                                                  | 0 = 0 命中                          |
| `docs/_lint_docs.py`                                  | 文档体系 7 组不变量（L0~L6）                                                                                                                                                                                                                                                                                                                                                                               | 0 = 全通过                          |
| `tools/contract-check/check_ledger_entry.py`          | 裁决台账完整性（唯一落点 + 无悬空引用）                                                                                                                                                                                                                                                                                                                                                                    | 0 = 通过                            |
| `tools/contract-check/check_archive_migration.py`     | 归档对照《归档清单》登记的 **MD5 + 行数**基线 + 迁移映射表覆盖旧文**全部一级章节**                                                                                                                                                                                                                                                                                                                         | 0 = 通过                            |
| `tools/contract-check/check_resource_model.py`        | 资源模型重算（§3.1 / §7 / §10.1 / §10.3 四表互校 + 配额与节点数推导）                                                                                                                                                                                                                                                                                                                                      | 0 = 通过                            |
| `tools/contract-check/check_open_issues.py`           | 未决问题台账完整性（字段齐全 / 状态合法且与总览表一致 / 已裁决有可解析落点 / 无悬空 `OI-xx` 引用）                                                                                                                                                                                                                                                                                                         | 0 = 通过                            |
| `tools/contract-check/check_compose_sync.py`          | 本地编排一致性：compose 服务集合 == 本地开发 §1 清单、dockerfile 真实存在、`.env.example` 变量已登记、探针只用 `/healthz` 与 `/readyz`                                                                                                                                                                                                                                                                     | 0 = 通过                            |
| `tools/contract-check/check_migration_baseline.py`    | 迁移链一致性：`0001_baseline.sql` 的 DDL 段与基线 DDL **逐字节一致**、迁移文件命名与 N-09 抬头齐全、记账表字段齐全                                                                                                                                                                                                                                                                                         | 0 = 通过                            |
| `tools/contract-check/regen_baseline_ddl.py`          | **基线重生成器**：把 `docs/data/database-ddl.sql` 整体写回 `0001_baseline.sql` 的 DDL 块（迁移文件头要求"改真源 → 重新生成"，此前无生成器，NM-3 变红时无从下手）；`--check` 只校验不改文件                                                                                                                                                                                                                 | 0 = 一致                            |
| `tools/contract-check/check_id_prefixes.py`           | ID 前缀一致性（ID-1~ID-5）：DDL 的前缀 CHECK ↔ 术语表 §7 ↔ `packages/protocol/src/ids.ts` 三方逐条比对                                                                                                                                                                                                                                                                                                     | 0 = 通过                            |
| `tools/contract-check/check_permission_matrix.py`     | 权限矩阵一致性（PM-1~PM-4）：角色权限文档 §2 / §6 ↔ `packages/tenancy` 的 `PermissionPoint` / `ROLE_PERMISSIONS` ↔ 术语表 §5 ↔ DDL `role` CHECK 四方逐条比对                                                                                                                                                                                                                                               | 0 = 通过                            |
| `tools/contract-check/check_metric_catalog.py`        | 指标目录闭集一致性（MC-1~MC-7）：代码 `metric-catalog.ts` ↔ openapi `getAgentMetrics` 枚举 ↔ `observability.md` §4 / §4.1 **三方双向**逐字比对（指标名 / 量纲 / 标签集），并守住**高基数标签 0 命中**与 `step_sec` 的下界与缺省值                                                                                                                                                                          | 0 = 通过                            |
| `tools/contract-check/check_retention.py`             | 保留期清理一致性（RET-1~RET-9）：代码 `CLEANUP_TARGETS` ↔ 保留期与脱敏 §4.2 的表名集合 / 保留期键 / 过期方式 / 宽限期**双向**比对，六个保留期键 ↔ §1 ↔ DDL 种子 `retention.default` 三方一致，每条清理 SQL **显式带 `tenant_id`**、带显式时间谓词、按子查询 `LIMIT` 分批（不用 PostgreSQL 不支持的 `DELETE ... LIMIT`），清理审计动作在 §3.4 白名单表里                                                    | 0 = 通过                            |
| `tools/contract-check/check_audit_coverage.py`        | 审计动作闭集与落地对账（AC-1~AC-8）：`audit-events.md` §5 的 51 行动作表 ↔ 后端源码**审计写入位**上的动作名**逐行对账**（A-12 逆向 + A-43），「是否已落地」列不得与代码漂移，「触发端点」列写的 HTTP 端点必须在 `openapi.yaml` 里真实存在，「资源类型」列须落在 §4 闭集内                                                                                                                                  | 0 = 通过                            |
| `tools/contract-check/sync_doc_stats.py`              | 文档规模统计同步：§2 行数 / §4.1 字节数 / 规模行 / 脚本登记必须与磁盘一致（SS-1~SS-6）                                                                                                                                                                                                                                                                                                                     | 0 = 一致                            |
| `tools/contract-check/run_all_gates.sh`               | 一键跑全部门禁（含 Docker 项）                                                                                                                                                                                                                                                                                                                                                                             | 0 = 全通过                          |
| `tools/contract-check/check_stack_up.py`              | 本地栈**存活**自检（ST-1~ST-9）：15 个容器的状态与健康、服务集合齐全、**从宿主**打 10 个端点探针（容器 running ≠ 宿主可达）                                                                                                                                                                                                                                                                                | 0 = 全通过                          |
| `tools/contract-check/check_demo_flow.py`             | 演示链路**端到端**自检（DF-1~DF-11）：取令牌 → claims → 列智能体 → 注册 → 建入向凭证 → 心跳 → 建出向凭证 → 同步调用 → 异步受理 → 任务终态（认证 / 授权 / 业务 / 出向调用全链路）                                                                                                                                                                                                                           | 0 = 全通过                          |
| `tools/contract-check/check_observability_read.py`    | 观测读侧**实栈**自检（OR-1~OR-26）：三个读端点的包络与形状、入参校验、分页、调用链 span 语义、404/403 不互相掩盖、审计过滤与倒序、**RP-06 数据范围**（真库夹具）、**RP-07 角色边界**、非成员项目                                                                                                                                                                                                           | 0 = 全通过                          |
| `tools/contract-check/check_alerting.py`              | 告警管理**实栈**自检（AL-1~AL-23）：规则 CRUD 的包络与形状、`expr` 平台预置、四类入参校验、列表与分页、告警实例列表与过滤、ack 的三态（首次 / 重复幂等 / 终态 409）、**审计只写一条**、404 / 401 / 403 的边界、删除的级联计数                                                                                                                                                                              | 0 = 全通过                          |
| `tools/contract-check/check_metrics_read.py`          | 指标读侧**实栈**自检（MR-1~MR-21）：走**真实写入路径**（OTLP/HTTP → OTel Collector → prometheusremotewrite → Prometheus）推入三条夹具序列，再验指标名映射、序列名落库、标签**闭集**、**他租户 / 他智能体的序列看不见**（两段式断言）、四类入参校验、404 / 401 / 403 边界、`viewer` 角色无权                                                                                                                | 0 = 全通过                          |
| `tools/contract-check/check_logs_read.py`             | 日志读侧**实栈**自检（LR-1~LR-20）：走**真实写入路径**（OTLP/HTTP → OTel Collector → otlphttp/loki → Loki）推入五条自有夹具与两条他方夹具，再验夹具确实入库、索引标签**闭集恰好 4 个**、**他租户 / 他智能体的日志看不见**（两段式断言）、级别取自 `agentvisor.level` 而非 `detected_level`、能力白名单裁剪、**脱敏在出参前**完成、分页不重复、三类入参校验、404 / 401 / 403 边界、`viewer` 角色无权        | 0 = 全通过                          |
| `apps/api/test/live/alerting.live-check.ts`           | 告警管理的**真实库**联调：自起 PostgreSQL 16 容器 → 灌真实 DDL → 用应用角色（`NOSUPERUSER NOBYPASSRLS`）跑**真实用例 + 真实仓储 + 真实审计 + 真实 HTTP**（`TC-ALERT-LIVE-1~14`）                                                                                                                                                                                                                           | 0 = 14 条全 PASS                    |
| `apps/api/test/live/deployment-state.live-check.ts`   | 部署期望态迁移的**真实库**联调：自起 PostgreSQL 16 容器 → 灌真实 DDL → 用应用角色（`NOSUPERUSER NOBYPASSRLS`）跑**真实仓储 + 真实审计 + 真实 HTTP**（`TC-DEP-STATE-LIVE-1~9`）                                                                                                                                                                                                                             | 0 = 9 条全 PASS                     |
| `apps/worker-alert/test/live/alert-e2e.live-check.ts` | 告警引擎的**实栈端到端闭环**自检：自起 PostgreSQL 16 + Prometheus（开 remote-write 接收）+ OTel Collector 三个容器 → 灌真实 DDL → 拉起**真实的 `apps/worker-alert` 子进程** → 夹具走**真实写入路径**（OTLP → Collector → remote write → Prometheus）→ 断言去抖静默期、实例落库、审计与 outbox、`notify_state`、webhook 被对端**真的收到**、**两段时延**分别实测、查询失败**零提交**（`TC-ALERT-E2E-1~17`） | 0 = 17 条全 PASS                    |
| `apps/api/test/live/credentials.live-check.ts`        | 凭证仓储的**真实库**联调：自起 PostgreSQL 16 容器 → 灌真实 DDL → 用应用角色（`NOSUPERUSER NOBYPASSRLS`）跑**真实用例 + 真实仓储 + 真实信封加密 + 真实 argon2id 签发 + 真实审计落库**（`TC-CRED-LIVE-1~14`）                                                                                                                                                                                                | 0 = 14 条全 PASS                    |
| `tools/contract-check/check_k6_script.py`             | k6 稳态脚本的**静态形状**自检（KT-1~KT-8）：场景结构、阈值口径、**趋势统计白名单**（`p(99)` 必须显式声明）、计数器与趋势**配对**（趋势没有 `count`）、模块级 `let` **不是** VU 间共享、稳态两段式与预热旋钮、`k6/experimental/fs` 的异步用法                                                                                                                                                               | 0 = 通过                            |
| `apps/api/test/live/rollout.live-check.ts`            | 灰度回滚与应急吊销的**实栈演练**自检（TC-ROLLOUT-LIVE-1~9）：自起 PostgreSQL 16 → 真实选路内核 + 真实 HTTP 表面 + 真实 argon2id 校验 → 回滚计时（≤ 300 s）、吊销计时（≤ 300 s）、10000 次选路分流偏差（≤ ±2%）、跨租户改权重被拒（403 / `40001`）、吊销幂等；**三态**断言 PASS / FAIL / SKIP                                                                                                               | 0 = 9 条全 PASS                     |
| `apps/api/test/live/capacity.live-check.ts`           | 容量稳态的**实栈**自检（CAP-LIVE-1~19）：多租户播种 → 预热 → 稳态两段式（对照段 + 负载段）→ 落库数与成功数对账、平台拒绝数、传输失败数、每租户命中分布、p99 相对劣化（≤ 20%）、**压测主机余量**前置（CT-P-08）→ `SKIP` 表示这一轮判不出结论                                                                                                                                                                | 0 = 通过（SKIP 也返回 0，见 AC-26） |

> 另有 5 个**生成器**（非门禁）：
> ① `docs/contracts/_gen_api_index_table.py`——从 `openapi.yaml` + 权限矩阵重新生成 [api-index.md](./contracts/api-index.md) §4 的端点总表；
> ② `tools/codegen/error-codes.ts`——从错误码真源生成 TypeScript / Python / Java 三份常量表；
> ③ `tools/codegen/manifest-schema.ts`——从 Manifest Schema 真源生成 TypeScript 类型投影；
> ④ `tools/codegen/console-limits.ts`——从 OpenAPI 真源的 `DeploymentUpdate.weight` 约束生成控制台的权重上下界（规则 CV-11：前端**不得**硬编码契约限值）；
> ⑤ `tools/codegen/orchestration-schema.ts`——从编排 DSL Schema 真源（`docs/contracts/orchestration.schema.json`）生成 TypeScript 类型投影到 `packages/protocol/src/generated/orchestration-schema.ts`（规则 ES-05：契约真源**不得**在代码里被复制粘贴）。
>
> 五个生成器都有**单元测试**（`tools/codegen/test/`，规则 ES-40），并且产物零漂移由 `pnpm codegen:check` 门禁守住。

### 4.3 本地一键执行

```bash
bash tools/contract-check/run_all_gates.sh              # 全部门禁
bash tools/contract-check/run_all_gates.sh --skip-docker # 跳过需要 Docker 的项
```

另有**六项需要"整套栈已经起好"的检查**（临时 PostgreSQL 容器不等于整套栈），
默认**不跑**，显式打开：

```bash
docker compose -f deploy/compose/docker-compose.yml up -d   # 先起栈
AGENTVISOR_RUN_STACK=1 bash tools/contract-check/run_all_gates.sh
```

| 开关                        | 打开的检查                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENTVISOR_RUN_STACK=1`    | 本地栈存活自检（ST-1~ST-9）+ 演示链路自检（DF-1~DF-11）+ 观测读侧（OR-1~OR-26）+ 告警管理（AL-1~AL-23）+ 指标读侧（MR-1~MR-21）+ 日志读侧（LR-1~LR-20） |
| `AGENTVISOR_RUN_CAPACITY=1` | 容量基线实测（CAP-LIVE-1~11，约 4 分钟）                                                                                                                |

**Docker 块默认包含一项耗时门禁**：`L-20 告警引擎实栈端到端闭环`——引擎按**真实的 60 秒周期**跑四轮，整轮约 **4~5 分钟**。周期不缩短是有意的：只有真实周期下测出来的「端到端发现时延」才是生产可用的数字。

各项的**实际输出与结论**记录在 [VERIFICATION.md](../VERIFICATION.md)。

---

## 5. 变更流程

> **规则 DS-05**：契约类变更（端点、错误码、Manifest 字段、DDL、DSL、权限点、指标口径）**必须**先改**真源产物**，再改引用它的文档，最后跑门禁。顺序反过来即视为缺陷。

```mermaid
flowchart TD
    A["提出变更"] --> B{"属于契约类？"}
    B -->|否：措辞/排版/补充说明| C["直接改文档"]
    B -->|是| D["改真源产物<br/>yaml / json / sql"]
    D --> E["更新引用文档"]
    E --> F["跑全部门禁<br/>run_all_gates.sh"]
    F --> G{"门禁全通过？"}
    G -->|否| E
    G -->|是| H{"涉及取舍或新事实？"}
    H -->|是| I["补 ADR 或台账 C-xx"]
    H -->|否| J["提交评审"]
    I --> J
    C --> F
```

**步骤细则**：

1. **判定是否契约类**——改了之后**别的模块的行为会变**，就是契约类。
2. **改真源产物**：`error-codes.yaml` / `*.schema.json` / `openapi.yaml` / `database-ddl.sql`。
3. **同步内嵌镜像**：`openapi.yaml` 内嵌的 `AgentManifest` / `OrchestrationDsl` 必须与独立 Schema 一致——由 `sync-openapi-schemas.py` 保证，**不要手改镜像**。
4. **更新引用文档**：按 §3 的真源矩阵逐个核对受影响文档，只**引用**、不复制。
5. **跑门禁**：`bash tools/contract-check/run_all_gates.sh` 必须全绿。
6. **补裁决**：若本次变更**推翻或新增**了一条事实，在 [冲突裁决台账](./conflict-ledger.md) 新增 `C-xx`（编号不复用），并更新 [归档说明](./_archive/README.md) 的冲突索引。
7. **若仍有疑问**：登记到 [未决问题台账](./open-issues.md)（带阻塞对象与负责人），**不要**在正文里写"待定"。

> **规则 DS-06**：**已发布的迁移文件不可修改**（只前滚），已冻结的 ADR 只能**追加修订记录**，不能改写历史结论。

---

## 6. 门禁不变量

`python docs/_lint_docs.py` 校验以下 7 组不变量，全部为**硬门禁**：

| 编号   | 不变量                              | 失败含义                                    |
| ------ | ----------------------------------- | ------------------------------------------- |
| **L0** | 代码围栏配平                        | Markdown 结构被截断                         |
| **L1** | 相对链接全部可解析                  | 有悬空引用，读者会点空                      |
| **L2** | ADR 编号连续（0001~0019）且状态合法 | 决策记录有缺号或状态非法                    |
| **L3** | 规则编号前缀**唯一**                | 两个文档都在定义同一前缀的规则，权威性不明  |
| **L4** | 单篇内规则编号不重复                | 同一条规则被定义两次                        |
| **L5** | 旧路径字面量清零（26 条）           | 旧的 `/v1/agents/{agent_id}/...` 形态仍散落 |
| **L6** | Mermaid 块结构合法                  | 图渲染不出来                                |

> **规则 DS-07**：**编号缺号是允许的**（多篇文档按"分组编号"约定刻意留出区间）。**重复才是缺陷**。

---

## 7. 自检清单

改动本目录后逐条核对：

- [ ] 新增/修改的文档在 §2 的清单里有对应条目，行数已更新
- [ ] 新增的**事实**只定义在一处，其它位置是引用
- [ ] 所有相对链接可解析（`python docs/_lint_docs.py` 的 L1 = PASS）
- [ ] 新的规则编号前缀**未被其它文档占用**（L3 = PASS）
- [ ] 契约类改动**先改真源产物**（DS-05）
- [ ] `bash tools/contract-check/run_all_gates.sh` 全绿
- [ ] 裁决已落到台账 `C-xx` 或 ADR（DS-04）
- [ ] 未决问题已登记且带**阻塞对象 + 负责人 + 截止**（DS-04）
- [ ] [VERIFICATION.md](../VERIFICATION.md) 已更新本次验证的实际输出

---

## 8. 相关文档

- [项目入口 README](../README.md) —— 定位、现状、按角色的阅读路径、决策摘要
- [验证记录 VERIFICATION.md](../VERIFICATION.md) —— 每项验证的实际输出与结论
- [冲突裁决台账](./conflict-ledger.md) —— 145 条冲突的唯一落点
- [未决问题台账](./open-issues.md) —— 11 条登记条目（OI-10 ~ OI-11 未裁决）
- [ADR-0002 契约冻结与单一真源](./adr/0002-contract-freeze-and-single-source-of-truth.md) —— 冻结机制
- [归档说明](./_archive/README.md) —— 原始 5 篇的迁移映射表
