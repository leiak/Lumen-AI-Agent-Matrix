# 归档说明（原始 5 篇快照）

> 本目录保存 AgentVisor 项目**重构前的原始设计文档**，内容**一字未改**，仅作追溯用。
> 现行规范一律以 `docs/` 下的正式文档为准。

## 归档原则

| 原则 | 说明 |
|---|---|
| **原文快照** | 文件内容与重构前**逐字节一致**，不改写、不纠错、不补注。下表登记的 **MD5 与行数是防篡改基线**——由归档当日的原始文件算出，此后任何改动都会使门禁失败 |
| **只读** | 本目录内容**冻结**。任何修改都必须新建正式文档，而不是改这里 |
| **豁免区** | 本目录是"旧路径清零"检查（AI-C7 / M0-14）唯一的**豁免区**——旧路径出现在这里是**预期的** |
| **不参与门禁** | 文档 lint（`python docs/_lint_docs.py`）**跳过**本目录：快照中的规则编号、链接、结构不再有效 |

> **规则 AR-01**：**归档文档不作为任何裁决的依据**。当归档内容与正式文档冲突时，一律以正式文档为准；冲突本身的裁决记录在 [冲突裁决台账](../conflict-ledger.md)。

## 归档清单

| 文件 | 原行数 | 内容定位 | MD5 |
|---|---|---|---|
| [`basic.md`](./basic.md) | 439 | 初版总体方案：定位、架构、数据模型、Manifest、包络、接口清单、生命周期、控制台、安全、工程目录、MVP 路线 | `36ccba3bdab0cea52053fa4a059894f1` |
| [`info.md`](./info.md) | 1509 | 全量规范扩写：术语、权限、领域模型、DDL、Manifest、包络、错误码、Adapter、健康、SSE/异步、完整 API、鉴权、限流、审计与事件总线、可观测性、告警、版本兼容、配置密钥、编排 DSL、控制台字段 | `83b62bffeba3f52ea8c1f3b2fedd1c52` |
| [`keshihua.md`](./keshihua.md) | 160 | 前端视角：可视化场景清单与优先级、技术栈选型、后端配套、核心场景做法、工程与性能要点、落地路线 | `bc2e163041f9d27d2660f7a6032860ba` |
| [`luodijianyi.md`](./luodijianyi.md) | 259 | 落地视角：总体策略、阶段 0~5、团队配置、关键决策点、里程碑与验收总表、三个"不要做" | `4ebdf065b79eee9d9c07db2cc25f07d9` |
| [`zhinengti.md`](./zhinengti.md) | 258 | 接入视角：智能体需要实现什么——义务总览、逐项说明、按能力选做、推荐项、安全合规、自检清单、MVP 七件事 | `49f0d9e2f4d8bde920c3b4aa1c3eeb9c` |

> **本目录是这 5 篇内容的唯一副本**：仓库根的 `doc/` 已按 [OI-04 裁决](../open-issues.md#5-oi-04--仓库根-doc-原目录去留已裁决)（候选 A：删除）于 **2026-12-13** 移除，因此下表登记的 MD5 既是**追溯凭据**，也是**完整性保证**——CI 门禁 `check_archive_migration.py` 以它为准逐项校验，任何对归档快照的意外改动都会被拦下。
>
> 校验命令：`md5sum docs/_archive/*.md`（Windows：`certutil -hashfile <file> MD5`）；一次性核对全部：`python tools/contract-check/check_archive_migration.py`

---

## 迁移映射表

> **覆盖度判据**：旧 5 篇的**全部一级章节**都必须在本表中出现。缺失即为迁移遗漏。
> **冲突索引**：凡在迁移过程中发现原文自相矛盾、或与其它原文冲突的章节，均在本表标注裁决编号，可在 [冲突裁决台账](../conflict-ledger.md) 查到"裁决落点"。

### 1. `basic.md`（12 章）

| 旧章节 | 迁往 | 冲突裁决 |
|---|---|---|
| 1 总体定位与设计原则 | [`docs/README.md`](../README.md) §1 · [ADR-0014](../adr/0014-platform-is-not-an-agent.md) | C-59 |
| 2 推荐总体架构 | [ADR-0001](../adr/0001-nestjs-typescript-backend.md) · [ADR-0003](../adr/0003-postgresql-over-neo4j.md) · [ADR-0004](../adr/0004-temporal-as-orchestration-engine.md) · [部署拓扑](../engineering/deployment-topology.md) | C-06 / C-23 / C-41 |
| 3 核心数据模型 | [领域模型](../domain/domain-model.md) · [DDL](../data/database-ddl.sql) · [数据模型说明](../data/data-model-notes.md) | C-05 / C-06 / C-22 / C-24 / C-25 / C-26 / C-43 / C-48 |
| 4 统一注册规范：Agent Manifest | [Manifest 规范](../contracts/agent-manifest.md) · [JSON Schema](../contracts/agent-manifest.schema.json) · [样例语料](../contracts/samples/agent-manifest/) | C-03 / C-07 / C-14 / C-27 / C-28 |
| 5 统一接口返回规则 | [响应包络](../contracts/response-envelope.md) · [Envelope Schema](../contracts/response-envelope.schema.json) | C-12 / C-18 |
| 6 必须定义的平台接口清单 | [API 索引](../contracts/api-index.md) §4 · [OpenAPI](../contracts/openapi.yaml) | C-04 / C-32 ~ C-37 |
| 7 注册与生命周期流程 | [生命周期与漂移](../domain/lifecycle-and-drift.md) · [状态机](../domain/state-machines.md) | C-05 / C-08 |
| 8 可视化控制台需要完善的能力 | [控制台视图契约](../platform/console-views.md) · [视觉规范](../platform/console-visual-spec.md) | — |
| 9 安全与权限 | [认证与安全](../security/auth-security.md) · [角色与权限](../security/roles-permissions.md) · [威胁模型](../security/threat-model.md) | C-04 / C-10 / C-44 / C-45 |
| 10 工程目录建议 | [工程规范](../engineering/engineering-standards.md) §1 · [ADR-0012](../adr/0012-monorepo-and-toolchain.md) | — |
| 11 MVP 路线建议 | [路线图](../roadmap/roadmap.md) · [里程碑](../roadmap/milestones.md) | — |
| 12 最需要先补齐的三份规范文档 | 已补齐：[Manifest](../contracts/agent-manifest.md) · [包络](../contracts/response-envelope.md) · [错误码](../contracts/error-codes.md) | — |

### 2. `info.md`（24 章）

| 旧章节 | 迁往 | 冲突裁决 |
|---|---|---|
| 0 文档总览（建议拆分的规范文件） | [docs/README.md](../README.md)（索引与真源矩阵） | — |
| 1 术语与命名规范 | [术语表与命名约定](../glossary.md) | C-43 / C-48 |
| 2 角色与权限定义 | [角色与权限](../security/roles-permissions.md) | C-44 / C-45 |
| 3 领域模型与状态机 | [领域模型](../domain/domain-model.md) · [状态机](../domain/state-machines.md) | C-05 / C-08 |
| 4 数据库 DDL 草案 | [DDL](../data/database-ddl.sql) · [数据模型说明](../data/data-model-notes.md) · [迁移规范](../data/migration.md) | C-10 / C-22 / C-24 / C-26 / C-31 / C-43 / C-49 / C-58 |
| 5 Agent Manifest 规范 | [Manifest 规范](../contracts/agent-manifest.md) · [Schema](../contracts/agent-manifest.schema.json) · [样例](../contracts/samples/agent-manifest/) | C-03 / C-07 / C-14 / C-15 / C-27 / C-28 / C-49 |
| 6 统一响应包络 | [响应包络](../contracts/response-envelope.md) | C-12 / C-17 / C-18 |
| 7 错误码全表 | [错误码说明](../contracts/error-codes.md) · [错误码真源](../contracts/error-codes.yaml) | C-01 / C-02 / C-11 / C-13 / C-29 |
| 8 适配器协议 | [Adapter 契约](../contracts/adapter-contract.md) | C-03 / C-12 / C-53 |
| 9 心跳与健康检查规范 | [心跳与健康](../contracts/health-heartbeat.md) · [状态机](../domain/state-machines.md) | C-08 |
| 10 流式与异步任务规范 | [流式与异步](../contracts/stream-async.md) | C-42 / C-56 / C-57 |
| 11 完整 API 定义 | [OpenAPI](../contracts/openapi.yaml) · [API 索引](../contracts/api-index.md) | C-04 / C-17 / C-32 ~ C-37 / C-41 / C-65 |
| 12 认证鉴权与安全 | [认证与安全](../security/auth-security.md) | C-04 / C-06 / C-13 / C-46 |
| 13 限流与配额 | [限流与配额](../security/rate-quota.md) | C-01 / C-55 / C-60 |
| 14 审计事件与事件总线 | [审计事件](../platform/audit-events.md) · [ADR-0010](../adr/0010-event-bus-and-outbox.md) | C-58 |
| 15 可观测性字段定义 | [可观测性](../platform/observability.md) · [ADR-0011](../adr/0011-observability-stack-otel-prometheus-loki.md) | C-30 / C-57 |
| 16 告警规则定义 | [告警规则](../platform/alert-rules.md) | C-24 / C-29 / C-30 |
| 17 版本与兼容策略 | [版本与兼容](../contracts/version-compat.md) · [ADR-0002](../adr/0002-contract-freeze-and-single-source-of-truth.md) | — |
| 18 配置与密钥规范 | [配置与密钥](../security/secrets-config.md) · [密钥管理](../engineering/secrets-management.md) | C-15 / C-26 |
| 19 编排 DSL 定义 | [编排](../contracts/orchestration.md) · [DSL Schema](../contracts/orchestration.schema.json) · [ADR-0004](../adr/0004-temporal-as-orchestration-engine.md) | C-23 / C-41 |
| 20 可视化控制台视图字段定义 | [控制台视图契约](../platform/console-views.md) · [视觉规范](../platform/console-visual-spec.md) | — |
| 21 工程结构与 SDK 规范 | [工程规范](../engineering/engineering-standards.md) §1 · [SDK 规范](../engineering/sdk-spec.md) · [ADR-0012](../adr/0012-monorepo-and-toolchain.md) | C-42 |
| 22 测试与验收 | [测试策略](../engineering/testing/test-strategy.md) · [契约测试](../engineering/testing/contract-testing.md) · [验收标准](../engineering/testing/acceptance-criteria.md) | C-16 / C-29 |
| 23 交付物清单（Checklist） | [docs/README.md](../README.md) §2（文档清单）· [路线图](../roadmap/roadmap.md) §1.3（交付物） | — |

### 3. `keshihua.md`（7 章）

| 旧章节 | 迁往 | 冲突裁决 |
|---|---|---|
| 1 可视化场景清单与优先级 | [控制台视图契约](../platform/console-views.md) §1 | — |
| 2 前端整体技术栈（推荐组合） | [视觉规范](../platform/console-visual-spec.md) · [工程规范](../engineering/engineering-standards.md) | — |
| 3 后端可视化配套 | [API 索引](../contracts/api-index.md) · [可观测性](../platform/observability.md) | C-24 / C-25 / C-29 |
| 4 核心场景的具体做法 | [控制台视图契约](../platform/console-views.md) §3 ~ §15 | — |
| 5 工程与性能要点 | [工程规范](../engineering/engineering-standards.md) · [容量测试](../engineering/capacity-testing.md) · [前端规范](../engineering/engineering-standards.md) | — |
| 6 落地路线 | [路线图](../roadmap/roadmap.md) | — |
| 7 最终推荐技术栈（一句话版） | [ADR-0001](../adr/0001-nestjs-typescript-backend.md) · [ADR-0012](../adr/0012-monorepo-and-toolchain.md) · [视觉规范](../platform/console-visual-spec.md) | — |

### 4. `luodijianyi.md`（12 节）

| 旧章节 | 迁往 | 冲突裁决 |
|---|---|---|
| 0 总体策略与关键原则 | [路线图](../roadmap/roadmap.md) §0 · [冲突裁决台账](../conflict-ledger.md) | C-01 ~ C-65 |
| 阶段 0：规范冻结与工程准备 | [路线图](../roadmap/roadmap.md) §1 · [CI/CD](../engineering/ci-cd.md) | — |
| 阶段 1：打通最小闭环（4~6 周）★最关键 | [路线图](../roadmap/roadmap.md) §2 · [接入手册](../engineering/runbooks/onboarding-agent.md) | C-14 / C-15 |
| 阶段 2：治理与可观测 | [路线图](../roadmap/roadmap.md) §3 · [可观测性](../platform/observability.md) · [告警规则](../platform/alert-rules.md) | C-24 / C-29 / C-30 |
| 阶段 3：实时与拓扑 | [路线图](../roadmap/roadmap.md) §4 · [控制台视图契约](../platform/console-views.md) §6 · [流式与异步](../contracts/stream-async.md) | C-25 / C-58 |
| 阶段 4：编排与高级治理 | [路线图](../roadmap/roadmap.md) §5 · [编排](../contracts/orchestration.md) · [审计事件](../platform/audit-events.md) | C-23 / C-41 |
| 阶段 5：规模化与运营 | [路线图](../roadmap/roadmap.md) §6 · [限流与配额](../security/rate-quota.md) · [租户隔离](../domain/tenancy-isolation.md) | C-10 / C-55 |
| 横向：团队配置建议 | [工程规范](../engineering/engineering-standards.md) §4 | — |
| 关键决策点（按时间顺序） | [冲突裁决台账](../conflict-ledger.md) · [ADR 索引](../adr/README.md) | C-01 ~ C-65 |
| 里程碑与验收总表 | [里程碑](../roadmap/milestones.md) · [验收标准](../engineering/testing/acceptance-criteria.md) | — |
| 三个"不要做" | [路线图](../roadmap/roadmap.md) §"明确不做" · [冲突裁决台账](../conflict-ledger.md) | C-59 / C-73 / C-74 |
| 一句话总结 | [README.md](../README.md) | — |

### 5. `zhinengti.md`（7 章）

| 旧章节 | 迁往 | 冲突裁决 |
|---|---|---|
| 1 义务总览 | [接入手册](../engineering/runbooks/onboarding-agent.md) §2 | C-03 / C-12 / C-57 |
| 2 逐项说明 | [接入手册](../engineering/runbooks/onboarding-agent.md) §3 ~ §5 · [Manifest 规范](../contracts/agent-manifest.md) · [Adapter 契约](../contracts/adapter-contract.md) | C-12 / C-27 / C-53 |
| 3 按能力选做的义务 | [Adapter 契约](../contracts/adapter-contract.md) · [流式与异步](../contracts/stream-async.md) | C-28 / C-42 |
| 4 可选但强烈推荐的义务 | [可观测性](../platform/observability.md) · [ADR-0011](../adr/0011-observability-stack-otel-prometheus-loki.md) | C-57 |
| 5 安全与合规要求 | [认证与安全](../security/auth-security.md) · [密钥管理](../engineering/secrets-management.md) · [数据留存与脱敏](../security/data-retention-and-masking.md) | C-15 / C-64 |
| 6 智能体接入自检清单 | [接入手册](../engineering/runbooks/onboarding-agent.md) §7 · [验收标准](../engineering/testing/acceptance-criteria.md) §2 | — |
| 7 最小可用智能体（MVP 只需做 7 件事） | [本地开发](../engineering/local-dev.md) §demo agent · [工程规范](../engineering/engineering-standards.md) §1（`apps/agent-demo`） | — |

---

## 冲突编号索引

原文中出现的、或迁移过程中暴露的契约级冲突，其编号与裁决见 [冲突裁决台账](../conflict-ledger.md)。台账中每条都标注了：

- **来源**：哪篇原文的哪一节暴露了该冲突；
- **裁决**：唯一结论（不得出现"或""建议""视情况"）；
- **影响面**：哪些正式文档依赖该裁决。

> **规则 AR-02**：归档内容**不作为裁决来源**。台账中的"来源"列指向原文的**位置描述**（章节标题），而不是可被检索的链接——因为原文已被判定为不可靠。

## 迁移完整性自检

仓库根 `doc/` 已删除（见 [OI-04](../open-issues.md)），自检基准改为**《归档清单》登记的 MD5 与行数基线**：

```bash
# 门禁脚本：快照 MD5/行数对照登记基线 + 迁移映射表覆盖旧文全部一级章节
python tools/contract-check/check_archive_migration.py
```

判据：**退出码 0**，且输出中 5 篇快照的 `MD5 … 行数 … 一致` 与 `覆盖 n/n 全覆盖`。

手工核对：

```bash
md5sum docs/_archive/basic.md docs/_archive/info.md \
       docs/_archive/keshihua.md docs/_archive/luodijianyi.md docs/_archive/zhinengti.md
```

若仓库根 `doc/` **仍然存在**（例如在别的分支或历史提交上），门禁会额外做一次"归档 vs 原文"的逐字节对照，两侧 MD5 必须相同。
