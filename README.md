# AgentVisor

> **智能体可视化管理平台** —— 让智能体"进得来、看得见、调得动、管得住"。

AgentVisor 是一个**管理智能体的平台**，它**本身不是智能体**（[ADR-0014](docs/adr/0014-platform-is-not-an-agent.md)）。它提供注册、版本、部署、调用转发、观测、告警、编排定义与治理审计能力，让一支由多个智能体组成的系统**可被统一纳管**。

**当前状态**：**规范体系已冻结，M0 工程基座已就位，M1 已落地八条切片，M2 运行期切片已落地，M3 观测与告警切片已落地，M5 保留期清理切片、M5 异步任务执行切片与 M5 灰度演练/容量稳态自检已落地，M2 / M4 的阶段进度与出口判定已逐条补齐，任务终态审计（OI-09 / C-151）与平台路由开销测量载体（OI-11 / C-152）已落地**。本仓库当前交付的是 **79 篇规范文档（44,158 行，含 6 篇归档快照）+ 8 份机器可读契约产物 + 33 个校验脚本 + 5 个生成器**——契约、代码骨架、CI 门禁与迁移链均已就绪；**注册**、**版本生命周期 + 部署参数（灰度权重）**、**部署期望态迁移**、**出向凭证**、**入向凭证**、**自举凭证**、**观测态（心跳 / 状态上报 / 裁决 / 探测）**与**智能体目录（CRUD + 建版本）**八条切片，以及 **M2 运行期切片**（同步调用 / 流式调用 / 异步任务 / 灰度选路 / 限额 / 幂等 / 出向签名 / 结果外置）、**M3 观测与告警切片**（调用流水 / 调用链 / 审计事件 / 告警规则 / 告警实例 / 智能体指标 / 智能体日志 / 告警评估引擎）、**M5 保留期清理切片**（保留期策略 / 清理目标 / 逐租户分批清理 / 清理审计）、**M5 异步任务执行切片**（任务状态机 / 轮询器 / 执行器 / 结果外置 / 独立执行进程）与**M5 灰度演练 / 容量稳态自检**（回滚 / 吊销实栈演练 + k6 稳态两段式）、**M2 / M4 阶段进度与出口判定**（逐条 ✅ / ⚠️ / ❌ 判定）与**任务终态审计**（`task.finish` 同事务留痕 / OI-09 → C-151）与**平台路由开销的测量载体**（响应头 `X-Platform-Route-Overhead-Ms` + k6 `steady_route_overhead` 场景 / OI-11 → C-152）（领域内核 / 用例 / HTTP 端点 / 契约测试）已实现并被门禁守护，其余平台能力待后续里程碑。

---

## 1. 定位

| 维度         | 说明                                                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| **是什么**   | 智能体的**注册中心 + 网关 + 观测台 + 治理层**                                                                                     |
| **不是什么** | 不是智能体本体（不执行智能体逻辑）；不是自研 DAG 调度引擎（编排由 Temporal 承载）；不是通用 APM（不替代 OpenTelemetry）           |
| **谁用**     | ① 智能体开发者（把智能体接进来）；② 平台运维/SRE（管好它）；③ 业务方（通过编排组合它）                                            |
| **核心能力** | 注册与版本化 · 期望态/观测态管理 · 同步/流式/异步调用 · 灰度路由 · 依赖拓扑 · 指标/日志/链路 · 告警 · 审计 · 编排定义与执行态展示 |
| **多租户**   | 全表带 `tenant_id` + PostgreSQL **RLS** 兜底 + 应用层强制（[ADR-0009](docs/adr/0009-multi-tenant-rls-isolation.md)）              |

---

## 2. 现状

### 2.1 已交付

| 类别                  | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **规范文档**          | 79 篇 Markdown，44,158 行（`docs/` 73 篇 + 根 README 与 VERIFICATION.md），覆盖契约 / 领域 / 数据 / 安全 / 平台 / 工程 / 运维 / 决策 / 路线                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **机器可读契约**      | 8 份产物：错误码 YAML、OpenAPI 3.1、3 份 JSON Schema、数据库 DDL、DDL 冒烟测试、本地演示种子（共 8,079 行）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **校验脚本**          | 33 个：契约一致性、Schema 镜像零漂移、控制台字段反向覆盖率、控制台主题机检、旧路径清零、文档 lint、裁决台账完整性、归档迁移完整性、未决问题台账完整性、资源模型一致性、本地编排一致性、迁移链一致性、基线 DDL 重生成、ID 前缀一致性、权限矩阵一致性、指标目录闭集一致性、**审计动作闭集对账**、文档规模统计同步、一键门禁、本地栈存活自检、演示链路端到端自检、观测读侧自检、告警管理自检、指标读侧自检、日志读侧自检、告警管理真实库联调、部署期望态真实库联调、凭证仓储真实库联调、告警引擎实栈端到端闭环自检、**灰度回滚与应急吊销实栈演练自检**、**容量稳态实栈自检**                                                                                                                                                                                                                                                                                                                                                                                                    |
| **决策记录**          | 19 篇 ADR（0001~0019，编号连续、状态合法）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **冲突裁决**          | **146 条**契约级冲突（编号范围 C-01 ~ C-152，缺号是已被合并改写、不复用的条目），**每条恰好一个裁决落点**，零悬空引用                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **迁移追溯**          | 原始 5 篇（2,625 行）**逐字节**归档，附覆盖其全部一级章节的迁移映射表                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **工程基座**          | pnpm Monorepo（`apps/` 11 个部署单元 + `packages/` 18 个发布单元 + `tools/` 3 个工具）、CI 流水线、版本化迁移链、跨语言代码生成流水线                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **M1 注册切片**       | 注册链路端到端实现：`domain`（规范 JSON / Manifest 校验 / 注册判定）+ `application`（注册用例）+ `infrastructure`（PostgreSQL 仓储 / argon2id 凭证签发 / 审计 / 主体解析）+ `interface`（HTTP 端点 / 认证授权守卫 / 统一包络）；契约测试 `TC-REG-*` 与 `TC-CRED-LEAK-*` 逐条断言其行为                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **M1 生命周期切片**   | 版本生命周期与部署参数端到端实现：`domain`（生命周期纯函数内核：日期语义 / 状态机 / LF-09 守卫）+ `application`（版本列表 / 详情 / 废弃 / 部署参数用例）+ `infrastructure`（版本与部署 PostgreSQL 仓储）+ `interface`（版本生命周期端点 / 部署参数端点）；契约测试 `TC-VER-*`（17 条）与 `TC-DEP-*`（8 条）逐条断言其行为                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **M1 部署期望态切片** | 期望态迁移端到端实现：`domain`（部署状态机：迁移矩阵 / 目标态幂等判定 / `allowed_actions` 求值）+ `application`（迁移用例：查态 → 判迁移 → 乐观锁写 → 写审计）+ `infrastructure`（PostgreSQL 仓储，`WHERE status = $3` 乐观锁，**影响 0 行 ≠ 成功**）+ `interface`（`enableDeployment` / `disableDeployment` 端点）；契约测试 `TC-DEP-STATE-*`（11 条）+ **真实 PostgreSQL 16 联调** `TC-DEP-STATE-LIVE-1 ~ 9`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **M1 出向凭证切片**   | 出向凭证生命周期端到端实现：`domain`（出向凭证状态机 + `secret_ref` 三段式语法）+ `application`（自持 / 托管两形态的创建 / 轮换 / 吊销 / 列表用例，端口 `SecretCipher` 与 `OutboundKeyIssuer`）+ `infrastructure`（`local` 与 `vault` 两个**字节级同构**的信封加密提供方、CSPRNG 密钥签发、PostgreSQL 仓储）+ `interface`（四个凭证端点）；契约测试 `TC-CRED-OUT-*` 与 `TC-CRED-AUDIT-SAN-*`（49 条）逐条断言其行为                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **M1 入向凭证切片**   | 入向凭证生命周期端到端实现：`domain`（入向凭证状态机 + **双活窗口计算** + 窗口后旧凭证有效期截断）+ `application`（创建 / 轮换 / 吊销用例 + **跨方向统一门面**：创建按请求体 `direction` 分派、轮换 / 吊销按目录查到的 `direction` 分派、列表 `UNION ALL` 跨方向合并）+ `infrastructure`（argon2id + pepper 的 Agent Key 签发、入向仓储单事务轮换、跨方向读模型、心跳间隔来源）+ `interface`（四个凭证端点的跨方向统一表面）；契约测试 `TC-CRED-IN-*` / `TC-CRED-DIR-*` / `TC-CRED-HB-*` / `TC-KEY-ISS-1`（38 条编号）逐条断言其行为                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **M1 自举凭证切片**   | 自举凭证发放端到端实现：`domain`（作用域与类型常量、**服务端定死**的有效期、吊销迁移）+ `application`（签发 / 列表 / 吊销用例，只落**哈希与前缀**、明文**仅返回一次**）+ `infrastructure`（argon2id + pepper 的自举 Key 签发、仓储 SQL 字面量写死 `type='bootstrap'` / `scope='tenant'` / `agent_id IS NULL`）+ `interface`（三个端点）；契约测试 `TC-BOOT-*`（24 条编号）逐条断言其行为；**租户级作用域**、**无双活窗口**、**吊销立即生效且不连带**、**权限只给 `project_owner`**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **M1 观测态切片**     | 观测态垂直切片端到端实现：`domain`（**裁决内核纯函数**：规则 -2 ~ 5；派生态合成：多实例**最差优先**）+ `application`（裁决 / 派生态刷新 / 跨租户一轮 / 探测周期四个用例与六个端口）+ `infrastructure`（五个 PostgreSQL 仓储 + HTTP 探测器）+ `interface`（心跳 / 状态上报 / 人工下线 / 重新上线四个端点）+ **独立进程 `apps/worker-health`**（10 秒一轮的**唯一裁决器**与主动探测，不监听 HTTP）；契约测试 `TC-HEALTH-*`（103 条编号）逐条断言其行为；裁决器下沉到 **`packages/health`** 供两个进程共享（**两份裁决器等于没有裁决器**）                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **M1 智能体目录切片** | 智能体目录 CRUD 端到端实现：`domain`（目录对象校验 / 更新判定 / 删除判定 + **破坏性变更检测内核**，`BREAKING_KINDS` 是版本兼容 §7.2 在代码里的**唯一镜像**）+ `application`（列表 / 详情 / 更新 / 删除 / 建版本五个用例，仓储首参强制 `ctx`，租户边界来自上下文而非入参）+ `infrastructure`（PostgreSQL 目录仓储，**无 `SELECT *`**、每条 SQL 带 `tenant_id`）+ `interface`（五个端点 + 共享入参解析原语，**未知参数与未知字段一律拒**）；契约测试 `TC-AGENT-*`（`DOM-1~12` / `BREAK-1~17` / `APP-1~12` / `REPO-1~11` / `HTTP-1~12`，**162 条**）逐条断言其行为；`createAgentVersion` 的**幂等由 `manifest_hash` 裁决**（同版本同哈希 → `200`，同版本不同哈希 → `20002`），状态码**动态**（`201` 新建 / `200` 幂等）；**未定义的字段整个不出现**，而不是出现为 `null`                                                                                                                                                                                                        |
| **M2 运行期切片**     | 智能体**被调用**的那一跳：`domain`（灰度选路 / 限额判定 / 幂等 / 超时取值 / 响应归一化 / SSE 协议 / 任务生命周期 / 结果外置判定，**纯 TS 无 I/O**）+ `application`（同步调用 / 流式调用 / 任务查询与取消 / 轮询执行四个用例与六个端口）+ `infrastructure`（出向 HTTP 客户端含 **C-111 出向签名**、PostgreSQL 调用记录与任务仓储、Redis 计数、S3 结果外置、任务轮询调度器）+ `interface`（`POST .../invoke`、`POST .../invoke/stream`、`GET /v1/tasks/{task_id}`、`POST .../cancel` 四个端点 + **真实的 Nest DI 图**）；契约测试 **14 个分层系列（123 条编号）** 逐条断言其行为；**真实依赖联调** `TC-RUNTIME-LIVE-1 ~ 17`（自起 PostgreSQL 16 + Redis 7 + MinIO 三容器，**17/17 PASS**）                                                                                                                                                                                                                                                                                     |
| **M2 适配器宿主切片** | `adapted` 模式的适配逻辑**独立成进程** `apps/adapter-runtime`：内部 RPC 端点 + 请求体校验 + 宿主用例 + 内部令牌守卫 + 异常过滤器（**无对外端口**，端点**不进对外 OpenAPI**，C-59）；平台侧出向客户端落在 `packages/agent-runtime`（`AdapterRuntimeClient`），`adapted` 分流按**平台侧算好的生效超时**走 `options.timeout_ms`（ADR-0019 §七，宿主**不重算**）；请求体**必带 `scope`**（缺任一字段 → `10001`，宿主**不查库也不猜**）；凭证明文**不进响应体 / `details` / 日志**（ES-61）；能力开关关闭 → 调用一律 `20015`，而 `/healthz` 仍 `200`、`/readyz` `503`；契约测试 **`TC-ADAPTER-*`（17 个系列 / 140 条编号）**跨三个单元逐条断言其行为                                                                                                                                                                                                                                                                                                                              |
| **M3 告警引擎切片**   | 告警**从规则到实例**的那一跳：**独立进程 `apps/worker-alert`**（周期 60s，**不**放 API 进程定时器——副本数漂移会让同一条规则被并发评估，去抖计数写坏）+ 共享领域包 **`packages/alert`**（能力模板表 / 去抖状态机 / 变量注入与 ID 校验 / 评估用例 / 通知分发）+ 指标取数包 **`packages/metrics`**（`MetricQueryPort` 端口 + `queryInstant`）；**没有 HTTP 端点**——它是独立进程，断言落在**状态迁移与副作用**上；契约测试 **`TC-ALERT-*`（174 条）+ `TC-METRIC-*`（20 条）= 194 条编号**，其中**降级矩阵每一格都有断言**：查询**成功无结果**按 0（不触发）、查询**抛错** → 本轮**零副作用**（不建实例 / 不加计数 / 不写审计 / 不写 outbox）、**空目标集合是"跳过"而不是"条件不满足"**、alternation 超长**分批不截断**、N=2 触发 / M=3 恢复、通知**只投递给规则点名的渠道**、状态迁移写审计且事件**只写 outbox**（不直发 broker）                                                                                                                                                |
| **M4 项目治理切片**   | 项目 / 环境 / 成员治理端到端实现：`domain`（项目名与环境名校验 / 角色等级序 / 授予方向判定，**纯 TS**）+ `application`（十二个用例：开荒 / 列表 / 详情 / 更新 / 删除 / 环境 CRUD / 成员 CRUD，**每个写操作写一条审计**）+ `infrastructure`（四个 PostgreSQL 仓储：**显式列清单**、恒带 `tenant_id`、跨表 JOIN 带 `tenant_id`、**软删与物理删分开**）+ `interface`（三个控制器 + **租户作用域守卫**）；契约测试 **`TC-PROJECT-*` / `TC-ENV-*` / `TC-MEMBER-*` / `TC-PROJDOMAIN-*` / `TC-PROJ-HTTP-*` / `TC-PROJ-REPO-*`（6 个系列 / 99 条编号）** 逐条断言其行为；**A 类路径的两种落点**（集合根 = 租户作用域，`ctx.project_id` 恒为空串 / 项目内 = 路径里的项目 id）、**租户自举**（租户零项目时 `project:create` 与 `project:read` **不要求角色**，列表返**空数组**而不是 403）、**最后一个 owner 不可降级或移除** → `10005`、`member:write` **不能**授予 `project_owner` → `40004`、**删环境先数四类引用** → `20012`、**项目删除是软删除且不级联**（`detail.cascade = 0`） |

### 2.2 工程基座已就位，M1 八条切片 + M2 运行期切片 + M2 适配器宿主切片 + M3 告警引擎切片 + M4 项目治理切片已落地

M0 的**工程基座**已落地并被门禁守护：

| 基座         | 落地内容                                                                                                                                                                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Monorepo** | pnpm workspace（[ADR-0012](docs/adr/0012-monorepo-and-toolchain.md)）：`apps/` 11 个部署单元、`packages/` 18 个发布单元、`tools/{codegen,contract-check,eslint-plugin}`、四层分层依赖与私有 ESLint 规则                                                                    |
| **CI**       | [`.github/workflows/ci.yml`](.github/workflows/ci.yml)：静态 + 契约门禁（**阻塞合并**）、依赖审计 + 密钥扫描（含 git 历史）、构建与**镜像可构建性**；CI-27 要求 CI 调用本地**同源**脚本 `run_all_gates.sh`                                                                 |
| **迁移链**   | `docs/data/migrations/0001_baseline.sql`（DDL 段与基线 DDL **逐字节一致**）+ `schema_migrations` 记账表 + 迁移 runner（校验和比对、超时、**只前滚不修改**）；门禁用临时 PostgreSQL 16 **实测建库**                                                                         |
| **代码生成** | 错误码真源 → TypeScript / Python / Java 三份常量表；Manifest Schema → TypeScript 类型投影；**编排 DSL Schema → TypeScript 类型投影**；OpenAPI → 控制台限值（CV-11：前端**不得**硬编码契约限值）；生成器**自身有单元测试**（ES-40），产物零漂移由 `pnpm codegen:check` 守住 |

**已实现**：

1. **注册链路**（M1 的第一条可交付路径）——`POST /v1/projects/{project_id}/agents/register` 端到端可用：Manifest 校验 → 注册判定（新建 / 幂等命中 / 名称冲突 / 版本冲突）→ 落库 → 签发入向 Agent Key（argon2id 哈希 + HMAC 反查）→ 写审计事件；契约测试 `TC-REG-*` 与 `TC-CRED-LEAK-*` 逐条断言其行为。
2. **版本生命周期与部署参数**（M1 的第二条可交付路径）——`GET .../versions`、`GET .../versions/{version_id}`、`POST .../versions/{version_id}/deprecate`、`PATCH .../deployments/{deployment_id}` 四个端点端到端可用：生命周期日期按 **UTC 日历日**在**读取路径**上求值并落库（`active → deprecated → retired`）、`retire_after ≤ deprecate_after` 判为配置错误并**忽略** `retire_after`、退役被 `enabled` 部署引用时**不自动退役**（LF-09，记一条 `outcome=blocked` 的去重审计）；灰度权重、展示名覆盖与部署层配置经同一个部署参数端点调整并落 `deployment.update` 审计；契约测试 `TC-VER-*`（17 条）与 `TC-DEP-*`（8 条）逐条断言其行为。
3. **部署期望态迁移**（M1 的第三条可交付路径）——`POST .../deployments/{deployment_id}/enable` 与 `.../disable` 两个端点端到端可用：期望态**迁移矩阵**按**部署**粒度判定（不是智能体粒度，C-80）、目标态已达成走**幂等命中**（HTTP 200 + `changed=false` + **不写库不写审计**，I-19）、非法迁移返回 `20012` 并在 `details` 里带上 `current_state` / `attempted_action` / `allowed_actions` 自解释、仓储用 `WHERE status = $3` 做**乐观锁**（**影响 0 行 ≠ 成功**，命中失败后重读再报错）；契约测试 `TC-DEP-STATE-*`（11 条）+ **真实 PostgreSQL 16 联调** `TC-DEP-STATE-LIVE-1 ~ 9`（9/9 PASS）。
4. **出向凭证生命周期**（M1 的第四条可交付路径）——`GET/POST .../credentials`、`POST .../credentials/{cred_id}/rotate`、`DELETE .../credentials/{cred_id}` 四个端点端到端可用：**自持**（平台生成密钥 → 信封加密 → 落密文 + `kek_id` → 明文**仅返回一次**）与**托管**（调用方自带 `secret_ref` → 平台**从未持有明文** → 响应**无** `key`）两种形态分叉；出向**永不存明文**、轮换**无双活窗口**（旧密文**立即作废**，SC-22）、托管形态轮换显式拒绝且**无副作用**；`local` 与 `vault` 两个信封加密提供方**字节级同构**，KMS 不可用**不降级硬解**（`50007`）；契约测试 `TC-CRED-OUT-*` 与 `TC-CRED-AUDIT-SAN-*`（49 条）逐条断言其行为。

5. **入向凭证生命周期**（M1 的第五条可交付路径）——`GET/POST .../credentials`、`POST .../credentials/{cred_id}/rotate`、`DELETE .../credentials/{cred_id}` 四个端点**跨方向共用**：创建按**请求体的 `direction`** 分派、轮换 / 吊销按**目录查到的 `direction`** 分派、列表是**一条 `UNION ALL` 跨方向读模型**（全局排序与分页）。入向只签发 `api_key`（AS-27）、只存哈希与前缀（**永不存明文**）、**拒绝** `secret_ref` / `header`（SC-29）；**双活窗口** = `AUTH_CREDENTIAL_GRACE_MULTIPLIER` × 当前活跃版本的 `heartbeat_interval_sec`，落在数据上是**把旧凭证的 `expires_at` 缩短**到 `min(原值, grace_until)`（`status` 不动，**不改 DDL**，窗口过后**惰性收敛**为 `expired`），窗口输入取不到则**退化为 0**（fail-closed），而**配置错误必须显式抛错**；轮换**不改变寿命**（新凭证继承旧凭证的 `expires_at`，SC-31）。契约测试 `TC-CRED-IN-*` / `TC-CRED-DIR-*` / `TC-CRED-HB-*` / `TC-KEY-ISS-1`（38 条编号）逐条断言其行为。

6. **自举凭证发放**（M1 的第六条可交付路径）——`POST /v1/projects/{project_id}/bootstrap-credentials` 端到端可用：租户里**第一个**智能体用它走注册端点（注册接口的 `X-Agent-Key` 同时承载**入向 Agent Key**与**bootstrap key**两种语义，而前者是注册响应的产物——先有鸡才有蛋，这条切片补的正是这个闭环缺口）。作用域**租户级**（`scope='tenant'`、`agent_id` 为空，作用域与类型是**领域常量**而非调用方传参）、有效期**服务端定死**（超上限 → `10001` + `details.field='expires_at'`）、**无双活窗口**（吊销**立即生效**）、吊销**不连带**已签发的 Agent Key；三个权限点**只授予 `project_owner`**；契约测试 `TC-BOOT-*`（24 条编号）逐条断言其行为。

7. **观测态（心跳 / 状态上报 / 唯一裁决器 / 主动探测）**（M1 的第七条可交付路径）——`POST /v1/agents/{agent_id}/heartbeat`、`POST /v1/agents/{agent_id}/status`、`POST .../offline`、`POST .../online` 四个端点端到端可用；三条证据路径（心跳 / 状态上报 / 探测）**只写证据不改状态**，由 **Health Evaluator**（10 秒周期）**独家裁决**（C-08）。裁决内核是**纯函数**（规则 -2 ~ 5，时间由参数注入），派生态 `runtime_status` 由观测态**派生**（多实例**最差优先**）且**结论没变就不写库**；人工下线是**状态位**不是证据行（唯一清除路径是 `onlineAgent`）；探测是**权限最低**的路径——只能证明"端点可达"，**不能**把实例拉回 `healthy`、**不能**把 `unknown` 拉成 `healthy`，唯一作用是解决"心跳说健康、业务却不通"这一矛盾。裁决器与探测器下沉到 **`packages/health`** 供 `apps/api`（写证据）与 `apps/worker-health`（**唯一裁决**）共享——`apps/` 之间禁止互相依赖（ES-04），而两份裁决器等于没有裁决器；契约测试 `TC-HEALTH-*`（103 条编号）逐条断言其行为。

8. **智能体目录 CRUD**（M1 的第八条可交付路径）——`GET /v1/projects/{project_id}/agents`、`GET/PATCH/DELETE .../agents/{agent_id}`、`POST .../agents/{agent_id}/versions` 五个端点端到端可用：`agents` 是**租户级目录对象**（C-06），`agent_deployments` 是**项目级绑定**——列表**按部署分行**（控制台要展示权重与部署列），同一智能体在两个环境各部署一次就是两行；更新是**补丁语义**，与当前值完全一致时 `changed=false` 且**不落库不写审计**（I-19），`deleted` 是**终态**不可回退；删除是**幂等**的（对已删除对象再删一次返回 200 且 `changed=false`）；建版本的**幂等由 `manifest_hash` 裁决**——同 `agent_id` + 同 `version` + 同哈希 → `200` 幂等命中（不新建），同版本**不同**哈希 → `20002 AGENT_VERSION_EXISTS`（409）；破坏性变更走**两道闸门**且**顺序不可交换**：**先判权限**（不足 → `40004` 403，不带变更明细）**再判声明**（未带 `allow_breaking=true` → `10001` 400，`details.field='allow_breaking'` + `breaking_reasons`）。契约测试 `TC-AGENT-*`（`DOM-1~12` / `BREAK-1~17` / `APP-1~12` / `REPO-1~11` / `HTTP-1~12`，**162 条**）逐条断言其行为。

9. **运行期调用（同步 / 流式 / 异步任务）**（M2 的可交付路径）——`POST /v1/projects/{project_id}/agents/{agent_id}/invoke`、`POST .../invoke/stream`、`GET /v1/tasks/{task_id}`、`POST /v1/tasks/{task_id}/cancel` 四个端点端到端可用：调用前先按**项目的默认环境**取候选部署，再按 `weight` **归一化加权随机**选路（C-21，命中结果记 `version_id` 与 `hit_weight`）；**限额**分六种且**错误码互不混用**（D1/D2/D5 速率 → `10006`，D3/D4 配额与并发 → `40007`，D6 请求体 → `10007`，智能体自身并发 → `30006`）；**幂等**按 `Idempotency-Key` + 请求体摘要裁决（同键同体重放返回**同一结果**且不产生新调用记录，同键不同体 → `10010`）；**出向**请求带 **C-111 签名**（`METHOD\n目标\n时间戳\nsha256hex(body)`）与出向凭证头，平台**永不**把上游的错误当自己的成功（智能体 200 + 非 0 code → 平台非 2xx + 同码位，C-53 / C-12）；**流式**只有 `/invoke/stream` 一条路，帧序列 `start → delta* → end`，每帧带 `trace_id` 与 `span_id`；**异步**受理返回 `{task_id,status,poll_url}`，任务状态机 `pending → running → succeeded/failed/canceled/timeout`，**失败的任务查询仍返回 200**（错误在 `data` 里，AI-21），结果 > 256KB **外置**到对象存储（`{"__ref":"s3://…"}`，C-56），任务 **24 小时**上限。契约测试 **14 个分层系列（123 条编号）** 逐条断言其行为；**真实依赖联调** `TC-RUNTIME-LIVE-1 ~ 17`（自起 PostgreSQL 16 + Redis 7 + MinIO 三容器 + **真实的 Nest DI 图**）**17/17 PASS**，并已并入门禁 **L-18**。
10. **编排（DSL 定义 / 校验 / 执行模型 / 端点）**（M4 的可交付路径）——七个端点端到端可用：`GET/POST /v1/projects/{project_id}/orchestrations`（列表 / 创建）、`GET/PATCH .../{orc_id}`（详情 / 更新）、`POST .../{orc_id}/validate`（校验）、`POST .../{orc_id}/run`（提交执行）、`GET .../{orc_id}/executions`（执行记录）：DSL 的**结构**由 JSON Schema 判、**图规则**由 `O-01` ~ `O-06` 判（环 / 悬空边 / 无 `end` 节点 / 缺能力声明 / 引用未部署的智能体 / 多个起始子图），失败统一 `20001 MANIFEST_INVALID`（HTTP 400）；`run` 是**提交**不是**执行**——返回 **202** 且 `data` **恰好**是 `{workflow_id, run_id, execution_id}`（ADR-0004 / C-129），平台**不执行**编排；执行模型住在 `apps/orchestrator-service/src/domain/`（**只**依赖 `@agentvisor/protocol`——Temporal 的沙箱只认白名单，`ajv` 那种依赖进不去，ES-93 / C-127）；危险能力在**运行期**由平台的节点执行器拦截（`30016`，**一次 HTTP 都不发**，但仍落 `result='rejected'` 的调用记录，C-125）；人工审批三态分明（批准 = 成功 / 拒绝 = 成功 / 超时 = 失败 `30017`，C-126）；契约测试 **102 条编号**（`TC-ORC-*`）分三层（静态校验 / 执行模型 / HTTP 表面）逐条断言其行为，其中 `TC-ORC-BUNDLE-2` **真跑**一遍 Temporal 的打包器——证明工作流代码能被沙箱装下。

11. **告警评估引擎（评估循环）**（M3 的可交付路径）——**没有 HTTP 端点**：评估循环跑在**独立进程 `apps/worker-alert`**（周期 60s），因为 API 副本数随扩缩容漂移会让**同一条规则被并发评估**，去抖计数（`strike_count` / `recovery_count`）在并发写下会被写坏（R-43）。取数走**平台指标查询路径**——引擎**不持有** Prometheus 地址（`packages/metrics` 的 `MetricQueryPort` + `queryInstant`），与对外指标查询**同一条代码路径**，C-30 的"强制注入 tenant 过滤"因此天然成立。**查询失败 ≠ 条件不满足**（R-46）：指标后端挂了若被读成"没超标"，M=3 的恢复去抖会在三轮后把**全平台**的 `firing` 实例误判成 `resolved`；查询**成功但无结果**（`null`）按 0 处理（R-40）。变量注入前**校验前缀与字符集**（R-47），`$agent_id` 的 alternation 超长时**分批查询**、**不截断**——截断会让规则少算一部分目标，在阈值附近产生误判；**空目标集合是"跳过"而不是"条件不满足"**。跨租户**只读**枚举后**逐租户**开独立事务，单租户失败被**隔离**（R-44 / R-45）。去抖 N=2 触发 / M=3 恢复，`acked` 后再次满足回到 `firing`（清 ack 但保留 `started_at`）；**引擎绝不 ack**（R-48，ack 归 API）；状态迁移写 `audit_events`，事件**只写** `event_outbox`（**不直发** broker，ES-74）。契约测试 **`TC-ALERT-*`（174 条）+ `TC-METRIC-*`（20 条）= 194 条编号**逐条断言其行为——**降级矩阵每一格都有断言**。**未完成**：跨进程端到端时延（写入真实指标 → 等待 60s 周期 → 断言 `alerts` 出现实例）尚未在实栈验证（[ADR-0018](docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)「后续需要做的」第 11 项 / OI-06 解除条件 ④）。

12. **适配器宿主（adapted 模式的协议转换与归一化）**（M2 的可交付路径）——**独立进程 `apps/adapter-runtime`**：`adapted` 契约模式下的适配逻辑（上游协议 → 平台包络的转换与归一化）从 `api` 进程里搬出来，搬进一个**只经内部 RPC 可达**的宿主进程。搬的理由与 `worker-health` / `worker-alert` 同源——适配层做 JSON Schema 校验与响应归一化是 **CPU 密集**的，与 api 同进程会直接吃掉路由 p99 的 50 ms 预算（M2-2）。三条纪律落在这一跳上：**超时只算一次**（平台侧算一次生效超时写进 `options.timeout_ms`，宿主**直接采用**、**不再**与 `runtime.timeout_ms` 取 min——算两遍就会出现"平台说 100 ms、实际 50 ms 就断了"的偏差，ADR-0019 §七）、**scope 必填**（内部 RPC 请求体**必带**租户 / 项目 / 环境 / 智能体身份五项，缺一即 `10001`，宿主**不查库、不反查租户、不猜**——猜出来的租户比没有租户更危险）、**凭证明文不回显**（入参校验错误只回显**字段路径**不回显**收到的值**，明文**不进**响应体 / `details` / 日志，ES-61）。内部 RPC 的端点**不进对外 OpenAPI**（C-59），只经内部令牌可达，且「没带令牌」与「令牌不匹配」对外**同口径**（`401` + `40002`），不泄露"令牌存不存在"。能力开关（`PLATFORM_FEATURES_ADAPTER`）关闭是**正常停用**而不是故障——调用一律 `20015`，而 `/healthz` 仍 `200`、`/readyz` `503`。契约测试 **`TC-ADAPTER-*`（17 个系列 / 140 条编号）**跨 `packages/adapter-sdk`（领域内核 + SDK）、`apps/adapter-runtime`（宿主进程）、`packages/agent-runtime`（平台侧出向）**三个单元**逐条断言其行为。

13. **项目 / 环境 / 成员治理**（M4 的可交付路径）——`POST /v1/projects`、`GET /v1/projects`、`GET/PATCH/DELETE /v1/projects/{project_id}`、`GET/POST /v1/projects/{project_id}/environments`、`PATCH/DELETE .../environments/{env_id}`、`GET /v1/projects/{project_id}/members`、`PUT/DELETE .../members/{user_id}` 十二个端点端到端可用。**一次开荒写四张表**（项目行 + 四个内置环境 + owner 成员行 + 平台默认告警规则）并写**一条** `project.create` 审计——创建者自动成为新项目的 `project_owner`，所以**不需要**先有角色。**A 类路径有两种落点**：落在**集合根**的 `createProject` / `listProjects` 的 `ctx.project_id` **恒为空串**、角色取**本租户下全部项目的成员行角色并集**（RP-15）；其余**十个**端点的 `ctx.project_id` 恒为路径里的项目 id 并做 `40001` 项目边界校验。**租户自举**是这一族最要紧的一条：本租户**尚无任何项目**时 `project:create` 与 `project:read` **不要求角色**——少了它，新租户的**第一个**用户会卡死在"没有项目 → 没有角色 → `project:create` 永远 403"的死结里；一旦租户有了项目就**立刻**回到常规 RBAC 判定。**RBAC 的真源是 `project_members`**（AS-11），`projects.owner_id` **不是**权限输入；`member:write` **不能**授予 `project_owner`——哪怕操作者自己就是 owner（RP-10），owner 只能经平台运营通道产生；**降级或移除最后一个 owner → `10005`**。**删环境先数引用**：`environments` **没有** `deleted_at`、三张引用表的外键**都没有** `ON DELETE`，所以删除前**必须先数四类引用**（enabled 部署 / 已停用部署 / 调用记录 / 编排），任一存在即 `20012` 并带 `current_state` / `attempted_action` / `allowed_actions`，无引用才**物理删除**（不能靠数据库报错兜底，ES-57）。**项目删除是软删除**（`status='deleted'` + `deleted_at`）且**不级联**——环境 / 成员 / 部署不随项目连带删除，因此 `project.delete` 的 `detail.cascade` **恒为 0**。契约测试 **`TC-PROJECT-*`（15）/ `TC-ENV-*`（12）/ `TC-MEMBER-*`（12）/ `TC-PROJDOMAIN-*`（18）/ `TC-PROJ-HTTP-*`（21）/ `TC-PROJ-REPO-*`（21）= 99 条编号**，分**领域 / 应用 / 基础设施 / 接口**四层逐条断言其行为——其中 `TC-PROJ-REPO-*` 是**仓储层的 SQL 纪律**（显式列清单 / 恒带 `tenant_id` / 跨表 JOIN 带 `tenant_id` / 不写 `SELECT *` / 占位符与参数一一对应 / 开荒四表一事务 / 唯一冲突翻译成 `10005` / 软删与物理删分开 / 成员 upsert / owner 计数）。

**尚未实现**：**全部 65 个 API 操作均已落地**——`debugAgent`（排障）、`getTopology`（依赖拓扑）、`getProjectOverview`（项目概览）、`getAgentConfig` / `putAgentConfig`（智能体配置读写）与 `reportAgentEvent` / `streamEvents`（M4 **事件总线**的两端）分别落在[验证记录](VERIFICATION.md) §36 / §37 / §38 / §39；**控制台页面**已落地 [控制台视图清单](docs/platform/console-views.md) §1 的**全部 18 个视图**（不再是静态托管壳）；编排切片**尚未跑实栈联调**（真实 Temporal + PostgreSQL 的编排执行还没端到端跑通）；告警引擎的**实栈端到端闭环已于 2026-12-31 验证通过**（真 Prometheus + 真 OTel Collector + 真 PostgreSQL + **真实的 `apps/worker-alert` 子进程**，`TC-ALERT-E2E-1` ~ `TC-ALERT-E2E-17` **17/17 PASS**；时延口径按 C-148 拆成两段**单次**实测：端到端发现时延 **122660ms** ≤ `N × 周期` = 120s、触发后链路时延 **30ms** < 60s）。`apps/` 中 `api`、`worker-health`、`worker-alert`、`worker-task`、`worker-cleanup` 已是**完整实现**，`orchestrator-service` 已落地编排切片，`adapter-runtime` 已落地适配器宿主切片；M2 的任务轮询器与执行器已**独立成进程** `apps/worker-task`（`PLATFORM_TASK_POLLER_ENABLED` 默认关闭，生产由该进程承担），保留期清理落在 `apps/worker-cleanup`，其余进程也仍是骨架与健康探针；控制台已落地 **18 个视图**（V-01 项目概览 / V-02 智能体列表 / V-03 智能体详情 / V-04 拓扑 / V-05 调用记录 / V-05b 调用链路 / V-06 异步任务 / V-07 告警中心 / V-07b 告警规则 / V-08 审计日志 / V-09 编排定义 / V-09b 编排执行 / **V-10 注册向导** / V-11 项目设置 / V-11b 环境设置 / V-11c 成员管理 / V-12 实时事件流 / V-13 自举凭证，见 [验证记录](VERIFICATION.md) §26 / §27 / §28 / §40 / §41 / §42 / §43 / §44），[控制台视图清单](docs/platform/console-views.md) §1 里的 **18 个视图全部落地**。已落地切片的未覆盖项逐条登记在 [验证记录](VERIFICATION.md) §19（如镜像构建、线上 SLO 实测值等）。

### 2.3 已知缺口（11 条登记，**9 条已裁决**、**OI-10 ~ OI-11 未裁决**）

见 [未决问题台账](docs/open-issues.md)。摘要：

| 编号  | 缺口                                                                                         | 阻塞对象                                         | 负责人                                   | 截止      | 状态                                                                                                                                                                                                                                               |
| ----- | -------------------------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OI-01 | `agent_deployments.weight` 无写接口                                                          | M5-6 灰度回滚                                    | 契约维护人                               | M4 退出前 | **已裁决**（落点 `docs/conflict-ledger.md` C-65；写接口已在 M1 落地为 `updateDeployment`）                                                                                                                                                         |
| OI-02 | 版本化迁移链与迁移 runner 未实现                                                             | 任何 DB 结构变更                                 | 数据层负责人                             | M5 开工前 | **已裁决**（落点 `docs/adr/0016-versioned-migration-chain-and-runner.md`）                                                                                                                                                                         |
| OI-03 | 事件总线地址未登记为环境变量                                                                 | outbox → broker 发布                             | 平台架构组                               | M1 开工前 | **已裁决**（`EVENT_BUS_URL`，落点 `docs/operations/config-env.md` §12）                                                                                                                                                                            |
| OI-04 | 仓库根 `doc/` 原目录去留未定                                                                 | 旧路径清零豁免区边界                             | 仓库维护人                               | M0 退出前 | **已裁决**（删除 `doc/`，落点 ADR-0015）                                                                                                                                                                                                           |
| OI-05 | 编排 DSL 版本与 Temporal workflow 版本固定未定义                                             | 编排服务实现                                     | 编排服务负责人                           | M4 开工前 | **已裁决**（落点 `docs/conflict-ledger.md` C-116；ADR-0017「DSL 版本即 workflow 版本」）                                                                                                                                                           |
| OI-06 | 告警引擎（评估循环）与 `metric_series` 数据源缺失                                            | M3 告警引擎闭环                                  | 数据层负责人                             | M3 退出前 | **已裁决**（落点 `docs/conflict-ledger.md` C-118；ADR-0018 **不建** `metric_series` 物理表；**引擎已于 2026-12-24 落地**，实栈闭环待办）                                                                                                           |
| OI-07 | 调用流水列表没有"排除调试调用"的服务端语义                                                   | V-05 列表默认排除                                | 契约维护人（提案）· 平台架构组（裁决）   | M4 退出前 | **已裁决**（落点 `docs/conflict-ledger.md` C-117；新增可重复参数 `exclude_call_kind`）                                                                                                                                                             |
| OI-08 | 审计动作闭集 §5 里还有 **13** 个动作没有任何代码写入                                         | M4-5 审计覆盖率 100% 的对账脚本                  | 平台架构组（提案）· 数据层负责人（裁决） | M4 退出前 | **已裁决**（落点 `docs/conflict-ledger.md` C-146；§5 增「触发端点」与「是否已落地」两列，**52 个动作里 45 个已落地 / 7 个未落地**（`task.finish` 由 C-151 补齐），并由机检 `check_audit_coverage.py`（AC-1 ~ AC-8）对账）                          |
| OI-09 | 任务执行的**终态迁移**（`running` → `succeeded` / `failed` / `timeout`）**没有任何审计动作** | M4-5 审计对账的覆盖边界；任务失败 / 超时的追溯链 | 平台架构组（提案）· 数据层负责人（裁决） | M4 退出前 | **已裁决**（落点 `docs/conflict-ledger.md` C-151；§5 新增 `task.finish`，由任务仓储 `transition()` **同事务**写审计（`succeeded` / `failed` / `timeout`，与 `task.cancel` 不重叠），闭集 **51 → 52**、已落地 **44 → 45**；实栈动态对账**仍未做**） |
| OI-10 | M5-3 的**正式结论**缺少与生产规格一致的压测环境（预发档）                                    | M5-3 容量稳态硬指标；M5 阶段出口                 | SRE 负责人（提案）· 平台架构组（裁决）   | M5 退出前 | **未裁决**（本地档只跑到了**脚本自检**；正式结论**只能**出自与生产规格一致的压测环境）                                                                                                                                                             |
| OI-11 | M2-2 平台路由开销 p99 < 50ms **没有测量载体**（k6 无场景、代码无埋点）                       | M2-2 硬指标；M2 阶段出口                         | 平台架构组（提案）· SRE 负责人（裁决）   | M2 退出前 | **已裁决**（落点 `docs/conflict-ledger.md` C-152；**测量载体已就位**——同步调用响应头 `X-Platform-Route-Overhead-Ms` + k6 场景 `steady_route_overhead`，`TC-ROUTE-OVH-1` ~ `12` 守住；M2-2 记 **⚠️ 部分**：**实栈 p99 结论未做**，待验收档位）      |

---

## 3. 文档地图

```
README.md                    ← 本文件：项目入口
VERIFICATION.md              ← 验证记录：每项验证的实际输出与结论
docs/_archive/               原始 5 篇的唯一副本（只读快照；根目录 doc/ 已按 OI-04 裁决删除）
docs/
├── README.md                ← 文档索引 / 真源矩阵 / 变更流程
├── glossary.md              术语、枚举、ID 前缀、命名约定
├── conflict-ledger.md       146 条冲突 → 唯一裁决落点
├── open-issues.md           11 条登记问题（OI-01 ~ OI-09、OI-11 已裁决，OI-10 未裁决）
├── adr/                     19 篇 ADR + 索引
├── contracts/               契约层（11 篇 + 8 份机器可读产物 + 样例语料）
├── domain/                  领域层（5 篇）
├── data/                    数据层（DDL、逐表注解、迁移指南）
├── security/                安全层（6 篇）
├── platform/                平台层（5 篇）
├── engineering/             工程层（12 篇 + testing/3 + runbooks/3）
├── operations/              运维层（环境变量清单）
├── roadmap/                 路线图 / 里程碑
└── _archive/                原始 5 篇快照 + 迁移映射表
tools/contract-check/        门禁脚本（台账 / 归档 / 未决问题 / 资源模型校验 + 一键执行）
```

**逐篇清单与行数**见 [docs/README.md §2](docs/README.md)。

---

## 4. 按角色的阅读路径

| 角色             | 起点                                                      | 路径                                                                                                                                                                                                                                                                              |
| ---------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **智能体开发者** | [接入手册](docs/engineering/runbooks/onboarding-agent.md) | → [Manifest 规范](docs/contracts/agent-manifest.md) → [Adapter 契约](docs/contracts/adapter-contract.md) → [响应包络](docs/contracts/response-envelope.md) → [契约测试](docs/engineering/testing/contract-testing.md) → [自检清单](docs/engineering/runbooks/onboarding-agent.md) |
| **平台后端**     | [API 索引](docs/contracts/api-index.md)                   | → [领域模型](docs/domain/domain-model.md) → [状态机](docs/domain/state-machines.md) → [租户隔离](docs/domain/tenancy-isolation.md) → [端到端时序](docs/domain/sequences.md) → [工程规范](docs/engineering/engineering-standards.md)                                               |
| **平台前端**     | [控制台视图字段契约](docs/platform/console-views.md)      | → [视觉规范](docs/platform/console-visual-spec.md) → [观测性](docs/platform/observability.md) → [权限点](docs/security/roles-permissions.md)                                                                                                                                      |
| **SRE / 运维**   | [部署拓扑](docs/engineering/deployment-topology.md)       | → [SLO 与观测](docs/engineering/observability-slo.md) → [事故响应](docs/engineering/runbooks/incident-response.md) → [告警规则](docs/platform/alert-rules.md) → [发布与灰度](docs/engineering/release-rollout.md)                                                                 |
| **安全 / 合规**  | [认证与安全](docs/security/auth-security.md)              | → [威胁模型](docs/security/threat-model.md) → [角色与权限](docs/security/roles-permissions.md) → [配置与密钥](docs/security/secrets-config.md) → [数据留存与脱敏](docs/security/data-retention-and-masking.md)                                                                    |
| **测试 / QA**    | [测试策略](docs/engineering/testing/test-strategy.md)     | → [契约测试](docs/engineering/testing/contract-testing.md) → [验收标准](docs/engineering/testing/acceptance-criteria.md) → [CI/CD 门禁](docs/engineering/ci-cd.md)                                                                                                                |
| **技术负责人**   | [路线图](docs/roadmap/roadmap.md)                         | → [里程碑](docs/roadmap/milestones.md) → [冲突裁决台账](docs/conflict-ledger.md) → [未决问题](docs/open-issues.md) → [ADR 索引](docs/adr/README.md) → [验证记录](VERIFICATION.md)                                                                                                 |

---

## 5. 决策摘要

> 完整论证见 [ADR 索引](docs/adr/README.md)。**ADR 负责"为什么"，文档负责"是什么"。**

| 编号                                                                    | 决策                                          | 一句话理由                                                           |
| ----------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------- |
| [0001](docs/adr/0001-nestjs-typescript-backend.md)                      | 后端 **NestJS / TypeScript**                  | 前后端同语言，契约类型可共享，团队成本最低                           |
| [0002](docs/adr/0002-contract-freeze-and-single-source-of-truth.md)     | **契约冻结 + 单一真源**                       | 根因不是文档少，是没有真源；先钉死再写码                             |
| [0003](docs/adr/0003-postgresql-over-neo4j.md)                          | **PostgreSQL 16**（非图库）                   | 关系数据 + RLS + 丰富索引已够；图查询在应用层做                      |
| [0004](docs/adr/0004-temporal-as-orchestration-engine.md)               | 编排引擎 **Temporal**                         | 平台只做 DSL 定义/校验 + 执行态展示，不自研调度                      |
| [0005](docs/adr/0005-desired-vs-observed-state.md)                      | **期望态 / 观测态二分**                       | 三套 status 语义交叠是最大的建模错误来源                             |
| [0006](docs/adr/0006-authentication-scheme.md)                          | 外部 IdP + Agent Key + 内部令牌               | 平台不建 users 表；五类认证主体逐一落到接口                          |
| [0007](docs/adr/0007-dual-contract-mode-native-and-adapted.md)          | 双接入模式 `native` / `adapted`               | 新接入只允许 native；存量用 Adapter 兜底                             |
| [0008](docs/adr/0008-error-code-to-http-mapping.md)                     | 错误码 → HTTP **是函数**                      | 双轨制让"平台失败必非 2xx"无法保证                                   |
| [0009](docs/adr/0009-multi-tenant-rls-isolation.md)                     | **RLS 兜底**的多租户隔离                      | 应用层约定不够；数据库层必须 fail-closed                             |
| [0010](docs/adr/0010-event-bus-and-outbox.md)                           | 事件总线 + **outbox**                         | 业务库与消息投递必须原子，否则丢事件                                 |
| [0011](docs/adr/0011-observability-stack-otel-prometheus-loki.md)       | OTel / Prometheus / Loki                      | 不自研可观测栈；平台只管查询与鉴权配额                               |
| [0012](docs/adr/0012-monorepo-and-toolchain.md)                         | **Monorepo** + pnpm + Turborepo               | 契约产物与代码同仓，改契约必然改码                                   |
| [0013](docs/adr/0013-orm-and-migration-tooling.md)                      | **SQL-first 版本化迁移** + 类型安全 TS 查询层 | DDL 是唯一真源，ORM 不得反向生成 schema                              |
| [0014](docs/adr/0014-platform-is-not-an-agent.md)                       | **平台本身不是智能体**                        | 避免平台逻辑被错误地纳入智能体生命周期                               |
| [0015](docs/adr/0015-single-copy-archived-originals.md)                 | 旧设计文档**单一副本 + 可机检基线**           | 仓库里不留同名副本；完整性靠《归档清单》登记的 MD5 + 行数基线保证    |
| [0016](docs/adr/0016-versioned-migration-chain-and-runner.md)           | **版本化迁移链 + 迁移 Runner**                | 迁移必须可追溯、可复现、可回滚；「只前滚不修改」是硬约束             |
| [0017](docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md) | 编排 DSL 版本即 workflow 版本                 | 一个 DSL 版本对应一份实现，避免同一个流程有两种语义                  |
| [0018](docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md) | 告警引擎的评估循环与指标数据源                | 引擎跑独立进程、取数走平台查询路径；「查询失败」不等于「条件不满足」 |
| [0019](docs/adr/0019-adapter-host-process-and-internal-rpc.md)          | 适配器宿主是**独立进程** + 内部 RPC 通道      | 适配逻辑只有一份；超时**平台侧算一次**；宿主不查库、不猜租户         |

### 5.1 三条最容易忽略的技术约定

1. **平台侧失败必有非 2xx**，且 `code → HTTP` 是函数（每个码唯一确定一个 HTTP 状态；同一状态可承载多个码）（[错误码真源](docs/contracts/error-codes.yaml)）。智能体侧允许 `200 + 非 0 code`，由 Adapter 归一化——**这个方向不能反**。
2. **入向凭证存哈希、出向凭证信封加密**，两表拆分。同一张表无法同时满足"智能体持密钥"和"平台持明文去调用"。
3. **RLS 会静默过滤 UPDATE/DELETE**：不可见的行不进入目标集，**影响 0 行但不报错**。越权判定**不能**靠"影响行数 = 0"，必须先做归属查询（[租户隔离 §4.3](docs/domain/tenancy-isolation.md)）。

---

## 6. 真源矩阵（摘要）

> 完整矩阵见 [docs/README.md §3](docs/README.md)。核心：**每类事实只在一个地方定义**。

| 事实                            | 唯一真源                             |
| ------------------------------- | ------------------------------------ |
| 错误码全集                      | `docs/contracts/error-codes.yaml`    |
| 端点形状                        | `docs/contracts/openapi.yaml`        |
| Manifest / 包络 / 编排 DSL 结构 | `docs/contracts/*.schema.json`       |
| 物理表结构                      | `docs/data/database-ddl.sql`         |
| 接口清单与横切语义              | `docs/contracts/api-index.md`        |
| 术语 / 枚举 / ID 前缀           | `docs/glossary.md`                   |
| 认证主体矩阵                    | `docs/security/auth-security.md`     |
| 角色与权限点                    | `docs/security/roles-permissions.md` |
| 期望态 / 观测态                 | `docs/domain/state-machines.md`      |
| 环境变量名                      | `docs/operations/config-env.md`      |
| 控制台字段契约                  | `docs/platform/console-views.md`     |
| 里程碑硬指标                    | `docs/roadmap/milestones.md`         |
| 冲突裁决                        | `docs/conflict-ledger.md`            |

---

## 7. 本地校验

```bash
# 全部门禁（含 Docker：DDL 建库 + 冒烟）
bash tools/contract-check/run_all_gates.sh

# 跳过需要 Docker 的项
bash tools/contract-check/run_all_gates.sh --skip-docker
```

单项：

```bash
python docs/contracts/verify-contracts.py --samples   # 10 项契约一致性
python docs/contracts/sync-openapi-schemas.py --check # Schema 镜像零漂移
python -m openapi_spec_validator docs/contracts/openapi.yaml
python docs/platform/_check_console_coverage.py       # 控制台字段覆盖率 + 枚举闭集 CE-1~CE-3
python docs/contracts/_check_legacy_paths.py          # 旧路径清零
python docs/_lint_docs.py                             # 文档体系 7 组不变量
python tools/contract-check/check_ledger_entry.py     # 裁决台账完整性
python tools/contract-check/check_archive_migration.py # 归档基线 + 迁移覆盖
python tools/contract-check/check_open_issues.py      # 未决问题台账完整性
python tools/contract-check/check_resource_model.py  # 资源模型重算（配额 / 节点数）
```

各项的**实际输出与结论**见 [VERIFICATION.md](VERIFICATION.md)。

---

## 8. 下一步

按 [路线图](docs/roadmap/roadmap.md) 的阶段划分：

| 阶段   | 里程碑 | 主题           | 当前                                                             |
| ------ | ------ | -------------- | ---------------------------------------------------------------- |
| 阶段 0 | M0     | 契约与地基     | ✅ **已就位**（规范 + 工程基座 + 门禁）                          |
| 阶段 1 | M1     | 注册与生命周期 | ✅ **已落地八条切片**（注册 / 版本 / 部署 / 凭证 / 观测 / 目录） |
| 阶段 2 | M2     | 调用与运行时   | 🚧 进行中（**运行期切片已落地**：同步 / 流式 / 异步任务）        |
| 阶段 3 | M3     | 观测与告警     | 🚧 进行中（**告警引擎切片已落地**：评估循环 + 实例落库 + 通知）  |
| 阶段 4 | M4     | 编排与治理     | 🚧 进行中（**编排切片已落地**：DSL 校验 / 执行模型 / 编排端点）  |
| 阶段 5 | M5     | 多租户与规模化 | ⬜ 未开始                                                        |

阶段 0 的退出标准见 [里程碑 M0](docs/roadmap/milestones.md)，逐条验收见 [验收标准](docs/engineering/testing/acceptance-criteria.md)。

---

## 9. 许可与归档

- 重构前的 5 篇原始设计**逐字节**保存在 [`docs/_archive/`](docs/_archive/README.md)，**是仓库中的唯一副本**；根目录 `doc/` 已按 OI-04 裁决删除（[ADR-0015](docs/adr/0015-single-copy-archived-originals.md)）。归档内容**不再作为任何裁决的依据**（规则 AR-01），完整性由《归档清单》登记的 MD5 + 行数基线保证，迁移映射表覆盖其**全部一级章节**。
- 现行规范**一律**以 `docs/` 下的正式文档为准。
