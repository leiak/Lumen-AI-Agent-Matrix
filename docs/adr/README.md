# ADR 索引

**ADR 记录"为什么"，文档记录"什么"。**

`docs/` 下的契约产物（错误码表、JSON Schema、OpenAPI、DDL）描述的是系统**当前是什么样**；ADR 描述的是系统**为什么是这样**，以及当初**否决了什么**。两者缺一不可：只有文档，读者只能看到结论，无法判断结论是否仍然成立、能否安全更改；只有 ADR，读者知道动机却不知道落到哪一行代码、哪个字段、哪个码位。

因此本项目对契约变更的顺序有硬性要求：**先改 ADR，再改契约产物**。ADR 回答"为什么变"，冲突台账（[../conflict-ledger.md](../conflict-ledger.md)）记录"这次变更的唯一裁决与落点"，契约产物才承载"变成什么"。顺序颠倒会导致落点失效、变更失去审计链。

ADR 本身也是契约的一部分：它规定了什么事实算契约、变更要走哪几步、校验脚本要断言哪些不变量（见 [./0002-contract-freeze-and-single-source-of-truth.md](./0002-contract-freeze-and-single-source-of-truth.md)）。

---

## 决策一览

| 编号                                                                 | 标题                              | 状态     | 一句话结论                                                                                                                                                                                                       |
| -------------------------------------------------------------------- | --------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ADR-0001](./0001-nestjs-typescript-backend.md)                      | NestJS / TypeScript 后端          | Accepted | 平台后端采用 NestJS / TypeScript，与契约同源的类型层让"契约漂移"在编译期暴露；平台负载以 IO 转发与契约校验为主，不足以支撑为 Go 的并发优势付出双语言心智成本。                                                   |
| [ADR-0002](./0002-contract-freeze-and-single-source-of-truth.md)     | 契约冻结与单一真源                | Accepted | 事实分三层真源（词汇 / 契约 / 数据），变更必须走"ADR → 冲突编号 → 契约产物 → 校验脚本"四步，CI 用 `verify-contracts.py` 与 `sync-openapi-schemas.py` 把一致性从约定变成断言。                                    |
| [ADR-0003](./0003-postgresql-over-neo4j.md)                          | PostgreSQL 16 而非 Neo4j          | Accepted | 主存储只用 PostgreSQL 16：表达式唯一索引、部分唯一索引、CHECK、RLS、行锁、JSONB + GIN 全部原生可用；拓扑边量级小，读放大由 PostgreSQL 覆盖，引入图库只会带来双写一致性与第二套租户隔离。                         |
| [ADR-0004](./0004-temporal-as-orchestration-engine.md)               | Temporal 作为编排引擎             | Accepted | 平台只负责 DSL 的定义、校验与执行态展示，实际执行由 Temporal Workflow 承载；平台不暴露 Temporal 内部操作 API，只保存执行态镜像。                                                                                 |
| [ADR-0005](./0005-desired-vs-observed-state.md)                      | 期望态 / 观测态二分               | Accepted | 期望态（`agent_deployments.status`）与观测态（`agent_instances.health_status`）永不同列，三条健康来源只写证据，由单一 Health Evaluator 按 `status_report > heartbeat > probe` 裁决，派生 `runtime_status` 只读。 |
| [ADR-0006](./0006-authentication-scheme.md)                          | 认证方案                          | Accepted | 五类主体并行：OIDC JWT（用户）、Agent Key（智能体）、租户级 bootstrap key（首次注册）、内部令牌（服务间）、出向凭证（平台 → 智能体）；入向只存单向哈希，出向信封加密，明文一次性返回。                           |
| [ADR-0007](./0007-dual-contract-mode-native-and-adapted.md)          | 双接入模式 native / adapted       | Accepted | 新接入只允许 `native`，`adapted` 仅用于存量系统且由平台 Adapter 承担协议转换；SDK 与 SOP 是 native 的两种交付形态，对外包络永远统一。                                                                            |
| [ADR-0008](./0008-error-code-to-http-mapping.md)                     | 错误码与 HTTP 映射                | Accepted | `code → HTTP` 是函数（每个码唯一确定一个 HTTP 状态，同一 HTTP 可承载多个码）；平台侧失败必有非 2xx，智能体侧的 `200 + 非 0 code` 仅限智能体 → 平台方向并由 Adapter 归一化。                                      |
| [ADR-0009](./0009-multi-tenant-rls-isolation.md)                     | 多租户隔离与 RLS                  | Accepted | 全表冗余 `tenant_id` + PostgreSQL RLS 兜底，应用层 `ctx` 与 RLS 并联；应用角色必须 `NOSUPERUSER NOBYPASSRLS`，且 RLS 对不可见行的 UPDATE/DELETE 是静默过滤，不得以"影响 0 行"判断越权。                          |
| [ADR-0010](./0010-event-bus-and-outbox.md)                           | 事件总线与 outbox                 | Accepted | 事件与业务写同事务落 `event_outbox`，交付语义 at-least-once，消费端按 `event_id` 幂等；MQ 不可用返回 `50005` 但不阻断主链路。                                                                                    |
| [ADR-0011](./0011-observability-stack-otel-prometheus-loki.md)       | 可观测栈                          | Accepted | OpenTelemetry + Prometheus + Loki；日志与指标走直连上报（OTLP / remote-write），平台只提供查询与配额，租户过滤在查询侧强制注入，Prometheus 不直接对外暴露。                                                      |
| [ADR-0012](./0012-monorepo-and-toolchain.md)                         | Monorepo 与工具链                 | Accepted | 单仓多包（pnpm workspace），`packages/protocol` 是所有包的依赖根，生成物统一落在 `generated/` 且禁止手写，契约校验作为 CI 第一道门禁。                                                                           |
| [ADR-0013](./0013-orm-and-migration-tooling.md)                      | ORM 与迁移工具                    | Accepted | DDL 是数据层唯一真源，迁移采用 SQL-first 的版本化 `.sql` 文件，查询层只负责类型安全与参数绑定、不与 DDL 争真源；连接池必须保证 `SET LOCAL app.tenant_id` 的事务边界。                                            |
| [ADR-0014](./0014-platform-is-not-an-agent.md)                       | 平台自身不是智能体                | Accepted | 平台不注册为 Agent、不进目录 / 版本 / 部署 / 凭证 / 拓扑；平台内部服务互调走内部 API（`internalToken`），平台作为 Agent 的外键在数据层即不可成立。                                                               |
| [ADR-0015](./0015-single-copy-archived-originals.md)                 | 旧设计文档的单一副本与完整性基线  | Accepted | 旧文唯一副本位于 `docs/_archive/`，仓库根 `doc/` 已删除；完整性由《归档清单》登记的 MD5 + 行数基线保证，归档门禁自包含，豁免区只留一处。                                                                         |
| [ADR-0016](./0016-versioned-migration-chain-and-runner.md)           | 版本化迁移链与迁移 Runner         | Accepted | 迁移链目录 `docs/data/migrations/`、`0001_baseline.sql` 为基线迁移、`schema_migrations` 记账、单版本单事务、**只前滚不修改**（校验和比对）、600 秒超时；门禁实跑建库。                                           |
| [ADR-0017](./0017-orchestration-dsl-version-and-workflow-pinning.md) | 编排 DSL 版本演进与 workflow 固定 | Accepted | 一个 DSL 版本 = 一个 workflow type = 一份独立实现；同版本内的行为变更收敛到 Temporal `patched()`；已保存的 DSL **不可修改**（O-07），要改就新建编排。                                                            |
| [ADR-0018](./0018-alert-engine-evaluation-loop-and-metric-source.md) | 告警引擎的评估循环与指标数据源    | Accepted | 引擎经**平台指标查询路径**取数、跑在独立进程 `apps/worker-alert`（周期 60s）；**查询失败 ≠ 条件不满足**；去抖计数挂在规则一侧（`strike_count` / `recovery_count`）。                                             |
| [ADR-0019](./0019-adapter-host-process-and-internal-rpc.md)          | 适配器宿主进程与内部 RPC 通道     | Accepted | 适配器宿主是独立进程 `apps/adapter-runtime`，适配逻辑只有一份、落在 `packages/adapter-sdk`；平台与宿主之间走内部 HTTP + `internalToken`，端点不进对外 OpenAPI，错误沿用同一份平台码空间。                        |

---

## 状态流转

ADR 的状态只允许五种取值：

| 状态         | 含义                                       | 何时使用                                           |
| ------------ | ------------------------------------------ | -------------------------------------------------- |
| `Proposed`   | 已提出，尚未决策                           | 讨论中；有争议、结论未定时使用                     |
| `Accepted`   | 已决策并生效                               | 本批 19 篇全部为此状态                             |
| `Rejected`   | 已讨论并否决                               | 方案被否决且不打算重开                             |
| `Deprecated` | 曾生效，现已不再推荐，但历史决策仍解释现状 | 例如某项技术选型被更好的方案取代，但代码尚未迁移完 |
| `Superseded` | 已被新的 ADR 取代                          | 必须指向取代它的新 ADR 编号                        |

流转规则：

- `Proposed → Accepted`：结论达成一致，决策者签字。
- `Proposed → Rejected`：讨论后否决；**文件保留**，作为"为什么不这么做"的记录。
- `Accepted → Deprecated`：决策本身没错，但执行前提消失（如所依赖的组件不再维护）。Deprecated 的 ADR 仍需保留全部内容，只改状态行。
- `Accepted → Superseded`：被新决策取代。**必须在新 ADR 的「相关」一行反向链接被取代的 ADR**，被取代的 ADR 状态改为 `Superseded` 并指向新编号。
- `Accepted → Proposed`：**不允许**。已生效的决策不能退回讨论态；有异议时开新 ADR 并把旧的置为 `Superseded`。

### 何时该开新 ADR，而不是改旧 ADR

改旧 ADR 会破坏审计链——"当初为什么这么决定"将无法还原。因此：

| 情形                                 | 做法                                                                                                                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 决策的前提变了，需要换方案           | **开新 ADR**，旧 ADR 置 `Superseded`                                                                                                                                    |
| 决策不变，只是补充了细节、举例或链接 | 直接改旧 ADR，但**不得改动「决策」与「备选方案」的实质内容**                                                                                                            |
| 契约产物需要变更，但决策方向不变     | 改旧 ADR 的「后续需要做的」并追加新条目，同时按 [./0002-contract-freeze-and-single-source-of-truth.md](./0002-contract-freeze-and-single-source-of-truth.md) 走四步流程 |
| 发现旧 ADR 与事实不符（写错了）      | 修正文字，并在该 ADR 末尾追加"修订记录"说明修正了哪一条、依据哪个 `C-xx` 编号；**不得静默修改**                                                                         |

判断标准很简单：**如果改完之后，读者无法从新版本看出当初做过什么选择、否决过什么，那就说明改错了，应该开新 ADR。**

---

## 编写规范

### 编号与文件名

- 编号格式 `ADR-NNNN`，四位数字，从 `0001` 起连续分配，**不复用、不重排**。
- 文件名格式 `NNNN-kebab-case-英文短标题.md`，前缀与 ADR 编号一致。
- 标题行格式 `# ADR-NNNN：<中文标题>`，编号与文件名必须一致。

### 固定结构

每篇 ADR 使用同一骨架，便于横向对比与自动提取：

```markdown
# ADR-NNNN：<中文标题>

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：ADR-XXXX、<相对链接>

## 背景

## 决策

## 备选方案

### 方案 A：<名称>

- **优点**：
- **缺点**：
- **否决原因**：

### 方案 B：<名称>

## 影响与后果

### 正面

### 负面 / 代价

### 后续需要做的
```

要求：

- **备选方案至少两个**，且每个备选都要写明"否决原因"——只写"没选 B"而不写为什么，是不合格的 ADR。
- **影响必须两面写**。"负面 / 代价"为空通常意味着还没想清楚。
- **「后续需要做的」每一条都是可执行动作**：改哪个文件、改成什么、怎么验证。不接受"后续考虑""未来可能"这类表述。
- 篇幅 200~400 行。低于 200 行通常意味着权衡分析不足；高于 400 行通常意味着该拆成两篇。

### 内容红线

1. **不得引入文档中不存在的新事实**。所有具体数值（错误码、HTTP 状态、ID 前缀、枚举取值、字段名、表名、端点路径）必须能在 `docs/contracts/`、`docs/data/`、[../glossary.md](../glossary.md)、[../conflict-ledger.md](../conflict-ledger.md) 中找到依据。写之前先读、grep 核对。
2. **术语、ID 前缀、状态枚举严格照 glossary**。禁止自造前缀、禁止自造状态值。glossary 是唯一真源；确需变更时先改 glossary，再在台账记冲突编号。
3. **每篇至少引用一条 `C-xx` 冲突编号**（相关时多引几条），并在「相关」里给出指向 [../conflict-ledger.md](../conflict-ledger.md) 的链接。
4. **全中文**撰写；专有名词、状态值、代码标识符、端点路径保留英文原文。
5. **相对链接**：从 `docs/adr/` 出发，指向 `docs/` 下的文件用 `../<路径>`，同目录用 `./<文件名>`。链接必须指向真实存在的文件。尚未产出的文件（如 `docs/domain/state-machines.md`、`docs/security/auth-security.md`）只能以纯文本 `code` 形式点名并注明"该文件尚未产出"，**不得写成 markdown 链接**。

### 与冲突台账的关系

| 文档                                           | 记录什么                   | 谁先改 |
| ---------------------------------------------- | -------------------------- | ------ |
| ADR                                            | 为什么这样决定、否决了什么 | 第一步 |
| [../conflict-ledger.md](../conflict-ledger.md) | 这次冲突的唯一裁决与落点   | 第二步 |
| 契约产物（`docs/contracts/`、`docs/data/`）    | 实际是什么                 | 第三步 |
| 校验脚本                                       | 这些产物彼此不矛盾         | 第四步 |

台账的"落点"列必须指向真实存在的文件与具体锚点，且每个 `C-xx` 编号**恰好出现一次**在"裁决"列——这是台账自身可被脚本核对的原因。

### 评审流程

| 步骤     | 负责方     | 通过标准                                           |
| -------- | ---------- | -------------------------------------------------- |
| 起草     | 提出者     | 满足本规范全部红线；事实可逐条追溯到源文件         |
| 事实核对 | 另一名成员 | 抽查所有数值、枚举、路径与源文件一致；无自造术语   |
| 决策评审 | 架构组     | 备选方案完整、否决理由成立、影响两面都写           |
| 落地     | 提出者     | 冲突台账新增 `C-xx` 行；契约产物同步；校验脚本通过 |

### 新增 ADR 的检查清单

- [ ] 文件名与编号一致，状态取值合法
- [ ] 「相关」一行含冲突编号与指向台账的链接
- [ ] 所有链接指向真实存在的文件
- [ ] 至少一个 `C-xx` 编号被引用
- [ ] 备选方案 ≥ 2，每项含"否决原因"
- [ ] 「负面 / 代价」非空
- [ ] 「后续需要做的」每条可执行
- [ ] 全文 200~400 行
- [ ] 术语与 ID 前缀与 [../glossary.md](../glossary.md) 一致
