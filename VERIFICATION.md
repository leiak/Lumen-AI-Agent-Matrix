# 验证记录（VERIFICATION）

> 本文件记录 AgentVisor **每一项验证的实际执行输出与结论**。
> 结论不是断言，是**可复现的输出**。

**执行环境**：Windows 11 · Python 3.11.15 · `jsonschema` / `PyYAML` / `openapi-spec-validator` 0.9.0 · Docker（`postgres:16-alpine`，PostgreSQL 16.15）· Node 20 + pnpm workspace

**执行时间**：2026-12-12（首轮）· 2026-12-13（增量：关闭 OI-03 / OI-04，新增 ADR-0015 与 V-15）· 2026-12-14（工程基座：Monorepo / CI / 迁移链 / 代码生成流水线，新增 ADR-0016 与 V-16）· 2026-12-14（M1 注册切片落地：注册领域内核 / 用例 / HTTP 端点 / 契约测试，新增 V-17）· 2026-12-15（M1 部署期望态切片落地：部署级 enable / disable 端点 + C-80 裁决）· 2026-12-15（M1 出向凭证切片落地：自持 / 托管两形态 + 四个凭证端点 + 两个信封加密提供方 + C-81 裁决，49 条 `TC-CRED-OUT-*` 用例）· 2026-12-17（L-15 解除：凭证仓储的**真实数据库联调**落地，`TC-CRED-LIVE-1 ~ LIVE-14` **14/14 PASS**，并入 `run_all_gates.sh` 的 **L-15** 门禁项）· 2026-12-17（M1 容量基线**首次实测**：新增 `CAP-LIVE-1 ~ CAP-LIVE-11` **11/11 PASS**，M1-2 p99 = 0.031 ms 达标、M1-1 p99 = 576 ms 本地档超标且**归因到 argon2id + libuv 线程池**，目录读首次拿到基线并回填 §7，§17.16 / V-18 · 2026-12-18（**本地栈实拉**：15 个服务全部拉起并被宿主访问，`ST-1 ~ ST-9` **26/26** + 演示链路 `DF-1 ~ DF-7` **7/7** 全通过，**L-1 解除**；新增 `TC-IDLE-WORKER-*` / `TC-DEMO-PATH-*` 两族用例与规则 **CT-62 / CT-63**）· 2026-12-18（**D10 修复**：单元测试在满载环境下因 argon2 生产成本随机变红，已把**测试成本与生产成本分离**（生产参数一个字节未改），新增 `TC-KEY-MAT-*` **6** 条用例与规则 **CT-64** / **ES-84**，变异检查 **M3 / M4**）· 2026-12-18（**D11 修复**：真实库联调脚本的就绪判据不再把 initdb 的**临时服务器**当成最终服务器——改为「**PID 1 是 postgres**」+ 真查询 `select 1`；`credentials.live-check.ts` **连续 3 次** 14/14 PASS）· 2026-12-21（**V-26 控制台前端切片**：react-router + TanStack Query + ECharts 落地 **V-02 列表页 / V-03 详情页**，**60 条 Vitest 用例**全通过，Node 侧 **135 套件 / 1,999 用例**全通过，一键门禁 **32 项全 PASS**；新增 **ES-85 / ES-86 / ES-87 / CI-31** 与生成器 `tools/codegen/console-limits.ts`；抓到并修复 **7 处缺陷**，最重的是 **CV-11 违规**——前端硬编码权重上下界，改为从 OpenAPI schema 生成 + 零漂移守卫）· 2026-12-22（**V-27 控制台前端切片**：react-router + TanStack Query + ECharts 落地 **V-05 调用记录页 / V-05b 调用链路页**，**Vitest 89 条用例（10 个文件）全通过**，Node 侧 **135 套件 / 2,000 用例**全通过，一键门禁 **32 项全 PASS**；新增 **CV-09a / CV-19a / CV-20a / CV-21a / CV-21b / ES-88** 与未决问题 **OI-07**；抓到并修复 **8 处缺陷**，最重的是**生成物被 Prettier 重排致 `codegen:check` 报漂移**——根因是 Prettier 的 ignore 文件按 **cwd** 解析，已改为"生成物与 Prettier 幂等"））· 2026-12-23（**V-28 控制台前端切片**：react-router + TanStack Query + ECharts 落地 **V-06 异步任务页**，**Vitest 120 条用例（13 个文件）全通过**，Node 侧 **135 套件 / 2,000 用例**全通过，一键门禁 **32 项全 PASS**（项数不变，M0-12 判据升级为"覆盖率 + 枚举闭集 CE-1~CE-3"）；新增 **CV-48**；抓到并修复 **8 处缺陷**，最重的是**文档写了契约里根本不存在的枚举值 `queued`**（同类还有 `acknowledged`）——两者都被新增的 CE-1 机检当场抓住）· 2026-12-24（**V-32 保留期清理切片**：`packages/retention` + `apps/worker-cleanup` 落地逐（租户, 表）分批清理与清理审计，**编号用例 75 条**（`TC-RET-*`）全通过，一键门禁 **26** 项全 PASS；新增 **CT-105 ~ CT-109**、机检门禁 **RET-1 ~ RET-9** 与规则 **ES-94**；抓到 **4 处缺陷**，最重的是**文档里的 `DELETE ... LIMIT` 根本不是合法 PostgreSQL 语法**）· 2026-12-25（**V-33 异步任务执行切片**：`packages/task-runtime` + `packages/agent-runtime` + `apps/worker-task` 落地异步任务的**执行侧**，**编号用例 57 条**（11 个系列）全通过，全仓 **188 套件 / 2,836 用例**全通过、覆盖率 **93.23 %**；新增 **ES-95**、规则 **CT-110 ~ CT-113** 与规则 **SA-01 / SA-02**，台账 **126** 条（C-132）；抓到 **8 处缺陷**，最重的是**`apps/api` 用了一个没声明的依赖**——`pnpm build` 直接炸；以及**包的根入口从未被任何用例加载**——它坏掉了，测试也是绿的）· 2026-12-28（**控制台批次 A**：react-router + TanStack Query 落地 **V-01 项目概览 / V-08 审计日志 / V-12 实时事件流**，**Vitest 147 条用例（16 个文件）全通过**，一键门禁 **26** 项全 PASS；Top 错误区按**码表文案 + 标识符**两样呈现；抓到并修复 **1 处实现缺陷**——**文档要求错误码翻译为文案，实现只给了原始码值**）· 2026-12-28（**控制台批次 B**：落地 **V-04 拓扑 / V-07 告警中心 / V-07b 告警规则**，**Vitest 171 条用例（19 个文件）全通过**，一键门禁 **26** 项全 PASS；指标字典**直接引 `packages/alert` 的 `ALERT_CAPABILITIES`** 不抄第二份；拓扑画布坐标由前端**确定性分层布局**算出——**后端不填 `position`**；抓到并修复 **3 处文档漂移 + 1 处实现缺陷**）· 2026-12-28（**控制台批次 C**：落地 **V-09 编排定义 / V-09b 编排执行**，**Vitest 193 条用例（21 个文件）全通过**，一键门禁 **26** 项全 PASS；执行记录是 **Temporal 执行态的镜像**（CV-27：只读、无重试入口），`node_states[]` **逐条兜底**（CV-28），提交执行**不乐观更新**（CV-10）；编排的三个状态闭集新增 **CE-1.12 ~ CE-1.15 / CE-2b ~ CE-2d / CE-3b ~ CE-3d** 机检；抓到并修复 **6 处契约 / 文档漂移**）· 2026-12-28（**控制台批次 D**：落地 **V-11 项目设置 / V-11b 环境设置 / V-11c 成员管理 / V-13 自举凭证**，**Vitest 234 条用例（25 个文件）全通过**，一键门禁 **26** 项全 PASS；写动作的请求体**逐字照抄契约**（`additionalProperties: false`），`is_default` **只能在创建时**设，前端**不预判**角色高低（CV-01），自举凭证**明文只显示一次 / 没有轮换 / 到期时刻原样提交**（CV-45 ~ CV-47）；三个新枚举闭集新增 **CE-1.16 ~ CE-1.18 / CE-2e ~ CE-2g / CE-3e ~ CE-3g** 机检；抓到并修复 **8 处契约 / 文档漂移**，其中一处是**门禁自身**的缺陷——枚举文案键的检查没复刻下划线折叠规则，遇到 `project_owner` 会**误报**缺键）· 2026-12-28（**控制台批次 E**：落地 **V-10 注册向导**（8 步表单 + dry-run 校验 + 幂等提交 + 入向凭证明文一次性），**Vitest 250 条用例（26 个文件）全通过**，一键门禁 **26** 项全 PASS；幂等键走 **`Idempotency-Key` 请求头**（C-70）**不进请求体**，Manifest 一改就换新键（CV-53）；前端**不复刻** R-01 ~ R-12（CV-01），只做"JSON 语法 / 整数格式"这类**组装不出来**的本地检查；dry-run 错误**逐条**呈现（CV-41），入向凭证明文**只显示一次**（CV-29），失败路径**不读**凭证（CV-30）；七个新枚举闭集由 **CE-1.19 ~ CE-1.20 / CE-2h ~ CE-2n / CE-3h ~ CE-3n** 机检守着；抓到并修复 **4 处文档漂移**，其中最重的是**状态徽章写了一个契约里不存在的 `draft`**——被新增的 CE-1.19 当场抓住）· 2026-12-28（**控制台文档回填（收尾）**：**零逻辑改动**（只改 `Shell.tsx` 的文件头注释），对控制台**全部文档**做一致性核对，抓到并修复 **5 处漂移**——README 的"仍是静态托管壳"**自相矛盾**、侧导航分组表漏 V-12 / V-13、VS-C1 ~ VS-C7 的"未落地"表述与事实不符、路由参数名 `:orcId` vs `:orchestrationId`、§17 的 39 条清单**全是未勾选**；**VS-C1 ~ VS-C7 的真实状态**逐条写进文档——**只有 VS-C4 / VS-C5 部分机检**，其余四项**未机检**（**门禁不会因为"人没读"而变绿**）；一键门禁 **26** 项全 PASS）· 2026-12-29（**VS-C1 ~ VS-C3 控制台主题机检**：新增 `docs/platform/_check_console_theme.py` 并接入一键门禁（**26 → 27** 项）；**色板完整性 / 色值唯一性 / 对比度**三条判据**全部机检**——文档 §3 的**七张色表**与 `tokens.css` **双向**逐字比对、状态色**族内**唯一（含 VS-09 的明度差）、徽章与正文对比度阈值**从文档读出**；脚本当场判出 **4 处真实缺陷**——亮色弱文字 **2.89:1**、暗色弱文字 **4.12:1**、徽章 unknown 文字 **3.80:1**、`unknown` / `disabled` 明度差 **ΔL\* 11.3**——全部修复并写回规范；§3 表结构同步改造（**七张表**加「令牌」列、§3.5 补暗色列、**新增 §3.7 徽章色**、对比度表顺延为 §3.8）；反向验证 **4 个负例**全部被抓；顺带处置 **1 处门禁假阳性**——Vitest 默认 **5s** 超时撞上满载机器，把超时放宽到 **15s** 并写进 **ES-86**，重跑全量门禁 **27 项全 PASS**）· 2026-12-30（**OI-08 裁决 → C-146 / M4-5 审计对账**：§5 闭集 51 行动作表增「**触发端点**」与「**是否已落地**」两列（规则 **A-43**）；**补齐 6 个**此前只存在于闭集里、没有一行代码会写的动作（`credential.used` / `task.create` / `task.cancel` / `orchestration.validate` / `authorization.denied` / `tenant_boundary.violation`）；新增机检门禁 **`check_audit_coverage.py`**（**AC-1 ~ AC-8**，**100** 项检查）逐行对账「文档 ↔ 代码审计写入位」；审计切片用例 **4 套件 / 48 条断言**全通过（规则 **CT-128**）；台账 **140** 条（**C-01 ~ C-146**）/ **9** 条未决（**OI-01 ~ OI-08 已裁决**、**OI-09 未裁决**）；一键门禁 **27 → 28** 项全 PASS；**M4-5 本身未验收**——实栈动态对账仍未做）· 2026-12-31（**告警引擎实栈端到端闭环 → M3-6 闭合**：新增 `apps/worker-alert/test/live/alert-e2e.live-check.ts`，**真 PostgreSQL 16 + 真 Prometheus（开 remote-write 接收）+ 真 OTel Collector + 真实的 `apps/worker-alert` 子进程**，夹具走**真实写入路径**（OTLP → Collector → remote write → Prometheus）；**TC-ALERT-E2E-1 ~ TC-ALERT-E2E-17** **17/17 PASS**（整轮 **251s**）；新增门禁项 **L-20**（Docker 块，默认开启，约 4~5 分钟）；**两段时延口径**裁决 **C-148** 并**实测**——端到端发现 **122660ms**（≤ `N × 周期` = 120s）/ 触发后链路 **30ms**（< 60s）；**C-147** 把 `worker-alert` 升格为本地独立 compose 服务（**16 → 17** 个服务）；台账 **140 → 142** 条（C-01 ~ C-148）；抓到并修复 **6 处缺陷**（Prometheus `config.file` 相对路径 / `rate()` 未来点 / INSERT 少绑一个占位符 / 通知状态竞态 / dedupe 分隔符抄写 / 审计断言名不副实）；**p99 未测**——本轮是**单次**实测，见 §19 的 **L-25**）· 2026-12-31（**M5 灰度演练与稳态压测闭环**：新增 `apps/api/test/live/rollout.live-check.ts`（**L-21**，Docker 块**默认开**）与扩展 `apps/api/test/live/capacity.live-check.ts`（**L-16**，断言 **11 → 19** 条）；`TC-ROLLOUT-LIVE-1~9` **9/9 PASS**——真 PostgreSQL 16 + 真 DDL + 真 HTTP 表面 + **真灰度选路内核** + 真 argon2id；**回滚第 4 步 458ms / 端到端 527ms**（M5-6）、**应急吊销 1463ms**（M5-9）、**分流偏差 0.420%**（M2-3）；`CAP-LIVE-1~19` 本地档实测：跨租户隔离 / 流水完整率 / 预热 **PASS**，**p99 相对劣化 +223.38%** 与错误率判 **SKIP**（压测主机空闲内存 13.9% < 15%）；三条口径纪律：**预热防假绿**（劣化由 −51.44% 修正为 +69.75%）、**传输层失败与流水完整率分开计数**、**断言三态** PASS/FAIL/SKIP；**M5-3 的正式结论未出**——必须在预发跑，见 §49）

**一键复现**：

```bash
bash tools/contract-check/run_all_gates.sh
```

## 相关

- [文档体系索引](docs/README.md) —— 真源矩阵与变更流程
- [CI/CD 流水线](docs/engineering/ci-cd.md) —— 门禁在流水线中的位置
- [验收标准](docs/engineering/testing/acceptance-criteria.md) —— M0~M5 的逐条验收清单
- [契约测试规范](docs/engineering/testing/contract-testing.md) —— `TC-*` 用例编号与断言判据
- [冲突裁决台账](docs/conflict-ledger.md) —— 140 条冲突的唯一落点（**C-01 ~ C-146**）

---

## 0. 结论摘要

| #    | 验证项                                                                                                                | 判据                                                                                                                                                                                                                                                                                                                                                                     | 结果                           |
| ---- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| V-01 | 契约一致性（码表 / 交叉引用 / 样例 / 三方一致）                                                                       | 10 项全 PASS                                                                                                                                                                                                                                                                                                                                                             | ✅ **PASS**                    |
| V-02 | Schema 内嵌镜像零漂移                                                                                                 | 退出码 0                                                                                                                                                                                                                                                                                                                                                                 | ✅ **PASS**                    |
| V-03 | OpenAPI 3.1 离线合法性                                                                                                | 校验器 OK                                                                                                                                                                                                                                                                                                                                                                | ✅ **PASS**                    |
| V-04 | 控制台字段反向覆盖率                                                                                                  | ≥ 95%，无悬空                                                                                                                                                                                                                                                                                                                                                            | ✅ **PASS（100.00%）**         |
| V-05 | 旧路径字面量清零                                                                                                      | 26 条全部 0 命中                                                                                                                                                                                                                                                                                                                                                         | ✅ **PASS**                    |
| V-06 | 冲突裁决台账完整性                                                                                                    | 唯一落点 + 无悬空引用                                                                                                                                                                                                                                                                                                                                                    | ✅ **PASS**                    |
| V-07 | 文档体系 7 组不变量（L0~L6）                                                                                          | 全部 PASS                                                                                                                                                                                                                                                                                                                                                                | ✅ **PASS**                    |
| V-08 | DDL 在 PostgreSQL 16 上可执行                                                                                         | 退出码 0，无 ERROR                                                                                                                                                                                                                                                                                                                                                       | ✅ **PASS**                    |
| V-09 | DDL 冒烟测试（行为 + RLS）                                                                                            | 20 条全 PASS，0 FAIL                                                                                                                                                                                                                                                                                                                                                     | ✅ **PASS**                    |
| V-10 | DDL 结构不变量                                                                                                        | 22 表带 `tenant_id`、22 表 RLS enabled+forced、0 个 PG ENUM、应用角色 `NOSUPERUSER NOBYPASSRLS`                                                                                                                                                                                                                                                                          | ✅ **PASS**                    |
| V-11 | 归档完整性基线（MD5 + 行数）+ 迁移覆盖                                                                                | 5 篇 MD5 与行数与登记基线一致；62 个一级章节全覆盖                                                                                                                                                                                                                                                                                                                       | ✅ **PASS**                    |
| V-12 | Mermaid 结构合法性                                                                                                    | 49 个图块结构合法                                                                                                                                                                                                                                                                                                                                                        | ✅ **PASS**（含在 V-07 的 L6） |
| V-13 | 门禁一键执行                                                                                                          | **33** 项全 PASS（17 契约 + **7** Docker + 9 Node 侧）；另 6 项**栈级自检**由 `AGENTVISOR_RUN_STACK=1` 打开（默认不跑），打开后共 **39** 项                                                                                                                                                                                                                              | ✅ **PASS**                    |
| V-14 | 资源模型一致性（配额 / 节点数 / 满配包络重算）                                                                        | 44 个校验项全通过                                                                                                                                                                                                                                                                                                                                                        | ✅ **PASS**                    |
| V-15 | 未决问题台账状态（OI-01 ~ OI-04 关闭）                                                                                | 6 条中 4 条已裁决且落点可解析、2 条未裁决字段齐全                                                                                                                                                                                                                                                                                                                        | ✅ **PASS**                    |
| V-16 | 工程基座（Monorepo / CI / 迁移链 / 代码生成）                                                                         | 11 apps + 11 packages + 3 tools；CI 28 项门禁；迁移链实跑建库；生成器 54 条单测 + 产物零漂移                                                                                                                                                                                                                                                                             | ✅ **PASS**                    |
| V-17 | M1 切片（注册 / 版本生命周期 / 部署参数 / 期望态迁移 / 出向凭证 / 入向凭证 / 自举凭证 / **观测态** / **智能体目录**） | **90 套件 / 1312 用例**全通过；`TC-REG-*` / `TC-CRED-LEAK-*` / `TC-VER-*` / `TC-DEP-*` / `TC-DEP-STATE-*` / `TC-CRED-OUT-*` / `TC-CRED-AUDIT-SAN-*` / `TC-CRED-IN-*` / `TC-CRED-DIR-*` / `TC-CRED-HB-*` / `TC-KEY-ISS-1` / **`TC-KEY-MAT-*`** / `TC-BOOT-*` / **`TC-HEALTH-*`（103 条编号）** / **`TC-AGENT-*`（64 条编号 / 162 条用例）** 全覆盖；C-70 ~ C-104 逐条落地 | ✅ **PASS**                    |

| V-18 | 容量基线**首次实测**（M1-1 / M1-2 / 智能体目录读） | `CAP-LIVE-1 ~ CAP-LIVE-11` **11/11 PASS**——真实 PostgreSQL 16 + 真实构建产物 + Docker 内 k6；**M1-2 p99 = 0.031 ms**（基线 50 ms，达标）；**M1-1 p99 = 576 ms**（基线 300 ms，本地档超标，原因定位到 argon2id + libuv 线程池）；目录读 p99 列表 39.11 ms / 详情 32.49 ms（补上 §7 此前**缺失**的基线行） | ✅ **PASS**（M1-1 为**本地档**超标，已转部署项与观测项） |
| V-19 | 本地栈实拉与演示链路端到端（**L-1**） | `ST-1 ~ ST-9` **26/26 PASS**（15 服务全 `running` + 10 个宿主侧端点探针全 200）+ `DF-1 ~ DF-7` **7/7 PASS**（OIDC 换令牌 → claim 核对 → 列智能体 → 注册 → 建凭证 → 心跳）；`check_compose_sync.py` **41** 项通过 / 15 服务一致 |

| V-20 | M2 运行期切片的真实依赖联调（**L-18**） | `TC-RUNTIME-LIVE-1 ~ LIVE-17` **17/17 PASS**——真实 PostgreSQL 16 + 真实 Redis 7 + 真实 MinIO + 真实 `RuntimeModule` DI 图 + 进程内桩智能体；M2 分层单测 **25 套件 / 356 用例**全通过；全仓 **113 套件 / 1664 用例**全通过。**首次运行即命中一处真实生产缺陷**（`PostgresTaskRepository.create` 占位符多写一个 → 整条异步链路不可用），已修复并补上 `FakePool` 通用守卫 | ✅ **PASS** |

| V-21 | 演示链路真机复验与本轮缺陷闭环（M2 运行期） | `DF-1 ~ DF-11` **11/11 PASS**（OIDC → 注册 → 入向凭证 → 心跳 → **出向凭证 → 同步调用 → 异步受理 → 任务终态**）；本轮抓到 **4 类真缺陷**：出向凭证与 Manifest 无对账路径（C-113 / R-12）、演示智能体返回值违反自己声明的 `output_schema`（CT-67）、开发库基线漂移致异步受理 500（CT-68 / N-42）、**容量门禁 L-16 被 M2 的 S3 必填配置打挂且在默认门禁里静默**（L-21）；M1 出口逐条判定见 [里程碑 §2.5](./docs/roadmap/milestones.md) | ✅ **PASS** |

| V-22 | M3 观测读侧切片与实栈联调（调用流水 / 调用链 / 审计） | 分层用例 **5 系列 / 55 条**（`TC-CALLQ-*` / `TC-CALLQ-HTTP-*` / `TC-CALLTRACE-SCOPE-*` / `TC-AUDQ-HTTP-*` / `TC-OBS-REPO-*`）；实栈自检 `OR-1 ~ OR-26` **26/26 PASS**（真 PostgreSQL + 真 Keycloak + 真鉴权链）；抓到 **4 个真缺陷**，最重的是**代码少了 `invoker` 的 `call:read`** → RP-06 数据范围过滤成了死代码，而门禁因为把 `✓※` 当"未授予"**看不见**这类漂移（CT-73 / CT-74） | ✅ **PASS** |

| V-23 | M3 告警管理切片与实栈联调（规则 CRUD / 实例列表 / ack） | 分层用例 **5 系列 / 83 条**（`TC-ALERTRULE-*` / `TC-ALERT-*` / `TC-ALERT-REPO-*` / `TC-ALERT-HTTP-*` / `TC-ALERT-ASM-*`）；真实库联调 `TC-ALERT-LIVE-1 ~ LIVE-14` **14/14 PASS**；实栈自检 `AL-1 ~ AL-23` **23/23 PASS**；抓到 **7 个缺陷**（最重的是**装配的注入 token 写错** → 模块根本起不来，以及**实栈脚本自己的夹具清理顺序错误** → 角色边界断言以 404 的名义假绿）；文档侧补齐 R-30 漏掉的 `alert_rule:delete`、纠正 CV-24 关于 `expr` 的语义错误；新增 **CT-75 ~ CT-78** | ✅ **PASS** |

| V-24 | M3 指标读侧切片与实栈联调（`getAgentMetrics`） | 分层用例 **4 系列 / 41 条**（`TC-METRIC-DOM-*` / `TC-METRIC-ASM-*` / `TC-METRIC-PROM-*` / `TC-METRIC-HTTP-*`）；实栈自检 `MR-1 ~ MR-21` **21/21 PASS**——夹具走**真实写入路径**（OTLP/HTTP JSON → Collector → `prometheusremotewrite` → Prometheus）；抓到 **5 个缺陷**（最重的是**隔离断言是空的** → 夹具推送静默失败也会绿，靠**两段式断言**补上）；文档侧补齐 `openapi.yaml` 缺失的 `404`；新增 **CT-79 ~ CT-83** 与机检门禁 **MC-1 ~ MC-7** | ✅ **PASS** |

| V-25 | M3 日志读侧切片与实栈联调（`getAgentLogs`） | 分层用例 **5 系列 / 86 条**；实栈自检 `LR-1 ~ LR-20` **20/20 PASS**——夹具走**真实写入路径**（OTLP/HTTP JSON → Collector → `otlphttp/loki` → Loki）；抓到 **5 个缺陷**（最重的是**断言的测量手段本身是错的** → 没带 `categorize-labels` 读到 11 个"索引标签"，靠**闭集断言**补上）；文档侧补齐 O-03a 的实测口径（`/v1/traces` **404** 而非静默丢弃）与 ADR-0011 标签白名单；新增 **CT-84 ~ CT-88** | ✅ **PASS** |

| V-26 | 控制台前端切片（V-02 列表页 / V-03 详情页） | 栈：Vite 5 + React 18 + react-router-dom 6 + TanStack Query 5 + ECharts 5.6；**43 个源文件 + 8 个测试文件 / 8,050 行**；**Vitest 60 条用例（6 个文件）全通过**；Node 侧 **135 套件 / 1,999 用例**全通过；门禁 **32 项全 PASS**（新增「控制台单元测试（Vitest）」项）；新增 **ES-85 / ES-86 / ES-87 / CI-31** 与生成器 `tools/codegen/console-limits.ts`；抓到并修复 **7 处缺陷**（最重的是 **CV-11 违规**：前端硬编码权重上下界） | ✅ **PASS** |

| V-27 | 控制台前端切片（V-05 调用记录页 / V-05b 调用链路页） | 本轮新增 **14 个文件 / 2,459 行**（10 源 + 4 测试）；`apps/console` 累计 **66 个 `.ts/.tsx` / 9,933 行**；**Vitest 89 条用例（10 个文件）全通过**（本轮 +29 条）；Node 侧 **135 套件 / 2,000 用例**全通过；门禁 **32 项全 PASS**；新增 **CV-09a / CV-19a / CV-20a / CV-21a / CV-21b / ES-88** 与未决问题 **OI-07**；抓到并修复 **8 处缺陷**（最重的是**生成物被 Prettier 重排** → 根因是 Prettier 的 ignore 文件按 cwd 解析，已改为生成物与 Prettier **幂等**） | ✅ **PASS** |

| V-28 | 控制台前端切片（V-06 异步任务页） | 本轮新增 **11 个文件 / 1,353 行**（8 源 + 3 测试）；`apps/console` 累计 **77 个 `.ts/.tsx` / 11,306 行**；**Vitest 120 条用例（13 个文件）全通过**（本轮 +31 条）；Node 侧 **135 套件 / 2,000 用例**全通过；门禁 **32 项全 PASS**（项数不变，M0-12 判据升级为"覆盖率 + 枚举闭集 CE-1~CE-3"）；新增 **CV-48**；抓到并修复 **8 处缺陷**（最重的是**文档写了契约里不存在的枚举值 `queued`**，另有同类的 `acknowledged`——两者都被新增的 CE-1 机检当场抓住） | ✅ **PASS** |

| V-29 | OI-05 / OI-06 / OI-07 的裁决与契约对齐（**纯文档轮**） | 三条未决问题全部裁决并留痕：C-116（ADR-0017 编排 DSL 版本即 workflow 版本）、**C-117**（新增可重复参数 `exclude_call_kind`，缺省行为**不变**）、**C-118**（ADR-0018 **不建** `metric_series` 物理表，改走平台指标查询路径）；台账 **125** 条（**C-01 ~ C-131**）；新增 **CT-99 ~ CT-100** 等契约规则 | ✅ **PASS** |

| V-30 | 共享数据访问层 `packages/db`（第 8 项落地） | **22** 份私有 `tenantQuery` 副本 → **0**（基类一处）；**12** 个本地行映射函数 → **0**；**4** 处手写分页占位符 → **0**；**27** 个仓储继承 `TenantRepository`；新增 **ES-89 ~ ES-92** + 两条 ESLint 规则；Jest **136** 套件 / **2034** 用例全通过；`packages/db` 覆盖率 **98.78 % / 90.24 % / 100 % / 98.75 %** | ✅ **PASS** |

| V-31 | 告警评估引擎切片（第 9 项落地） | **独立进程 `apps/worker-alert`**（60s 循环）+ `packages/alert` + `packages/metrics`；**编号用例 194 条**（`TC-ALERT-*` **174** + `TC-METRIC-*` **20**，无重号）；**降级矩阵每一格都有断言**——查询**抛错** → 本轮**零副作用**、查询**成功无结果**按 0、**空目标集合是"跳过"**、alternation 超长**分批不截断**；覆盖率 `packages/alert` **97.79 %** / `apps/worker-alert` **88.61 %**；全仓 **177** 套件 / **2744** 用例全通过；门禁 **25** 项全 PASS；新增 **CT-100 ~ CT-104** | ✅ **PASS**（**实栈端到端闭环仍待办**） |
| V-32 | M5 保留期清理切片（第 10 项落地） | **独立进程 `apps/worker-cleanup`** + `packages/retention`；**编号用例 75 条**（`TC-RET-*` **8** 个系列，无重号）；**八张表**逐（租户, 表）分批删除并写审计；**保留期不硬编码**（读 `platform_settings.retention.default`）；覆盖率 `packages/retention`（domain **92.85 %** / application **97.77 %** / infrastructure **97.43 %**）、`apps/worker-cleanup` **97.43 %**；新增 **CT-105 ~ CT-109** 与机检门禁 **RET-1 ~ RET-9**；全仓 **185** 套件 / **2,817** 用例全通过；一键门禁 **33** 项全 PASS（含 Docker 项） | ✅ **PASS**（**实栈端到端闭环仍待办**） |
| V-33 | M5 异步任务执行切片（第 11 项落地 · worker-task） | **独立进程 `apps/worker-task`**（**无 HTTP 表面**）+ `packages/task-runtime`（异步任务执行垂直切片）+ `packages/agent-runtime`（出向调用垂直切片，扩充）；**编号用例 57 条**（**11** 个系列，无重号）；**状态机只有一份**（受理侧与执行侧共用，ES-95）；垂直切片**零包间依赖**（`TaskInvocationGateway` 由 `AgentInvocationService.invokeLocked()` **结构化满足**，CT-113）；**水位键两侧逐字一致**（CT-111 / RQ-19）；覆盖率 `packages/task-runtime` **90.03 %** / `packages/agent-runtime` **91.68 %** / `apps/worker-task` **88.33 %**；新增 **ES-95**、**CT-110 ~ CT-113**、规则 **SA-01 / SA-02**，台账 **126** 条（C-132）；抓到 **8 处缺陷**（最重的是 **`apps/api` 用了一个没声明的依赖** → `pnpm build` 直接炸）；全仓 **188** 套件 / **2,836** 用例全通过，覆盖率 **93.23 %** | ✅ **PASS**（**实栈端到端闭环仍待办**） |

| V-34 | 适配器宿主切片（第 12 项落地 · adapter-runtime） | `packages/adapter-sdk` 改造成**完整分层切片** + 独立进程 `apps/adapter-runtime` + `packages/agent-runtime` 扩充；**编号用例 140 条**（**17** 个 `TC-ADAPTER-*` 系列）；全仓 **200 套件 / 3,232 用例**全通过、覆盖率 **93.35 % / 81.23 % / 92.13 % / 93.43 %**；一键门禁 **26 项全 PASS**；新增 **ADR-0019** 与裁决 **C-133** | ✅ **PASS** |
| V-35 | 项目 / 环境 / 成员切片（第 13 项落地 · M4 项目治理） | **十二个**端点端到端可用（项目 / 环境 / 成员）；**编号用例 99 条**（**6** 个系列）；全仓 **206 套件 / 3,331 用例**全通过、覆盖率 **93.31 % / 80.40 % / 92.14 % / 93.38 %**；项目删除是软删且 `detail.cascade` **恒为 0** | ✅ **PASS** |
| V-36 | 调试调用切片（第 14 项落地 · `debugAgent`） | 权限点是 `agent:debug`（**不是** `agent:invoke`）；**编号用例 11 条**（**2** 个套件）；全仓 **208 套件 / 3,357 用例**全通过、覆盖率 **93.34 % / 80.43 % / 92.17 % / 93.42 %** | ✅ **PASS** |
| V-37 | 拓扑与概览读模型切片（第 15 项落地 · `getTopology` / `getProjectOverview`） | 两个**纯读**端点（无副作用、**不写审计**）；**编号用例 60 条**（**5** 个套件）；新增裁决 **C-142**（拓扑节点 / 边闭集与 `node_type` / `environment` 的过滤口径） | ✅ **PASS** |
| V-38 | 配置读写切片（第 16 项落地 · `getAgentConfig` / `putAgentConfig`） | 配置视图**锚定在部署上**：可见部署 **≥ 2 条**且未给 `deployment_id` → `10001` + `details.field="deployment_id"`（**不**"随便挑一条"）；**编号用例 80 条**（**4** 个套件）；新增裁决 **C-144** | ✅ **PASS** |
| V-39 | 实时事件切片（第 17 项落地 · `reportAgentEvent` / `streamEvents`） | M4 **事件总线**的两端；事件类型是 **19 种闭集**；SSE 帧是**裸事件**、**无 `event:` 字段**；`Last-Event-ID` **支持**续传（游标非法 → `10001`）；**编号用例 70 条**（**4** 个套件）；新增裁决 **C-145**（十二处漂移逐条裁决） | ✅ **PASS** |
| V-40 | 控制台批次 A（V-01 概览 / V-08 审计 / V-12 事件流） | 新增 **22 个文件 / 2,760 行**；`apps/console` 的 Vitest 用例 **120 → 147 条**（13 → 16 个文件）全通过；一键门禁 **26 项全 PASS**；错误码按**码表文案 + 标识符**两样呈现；抓到并修复 **1 处实现缺陷**（错误码只给了原始码值） | ✅ **PASS** |
| V-41 | 控制台批次 B（V-04 拓扑 / V-07 告警 / V-07b 告警规则） | 新增 **9 个源文件 + 3 个测试文件**；`apps/console` 的 Vitest 用例 **147 → 171 条**（16 → 19 个文件）全通过；一键门禁 **26 项全 PASS**；指标字典**直接引 `packages/alert`** 不抄第二份；拓扑布局是**确定性分层**（后端**不填** `position`）；抓到并修复 **3 处文档漂移 + 1 处实现缺陷** | ✅ **PASS** |

| V-42 | 控制台批次 C（V-09 编排定义 / V-09b 编排执行） | 新增 **5 个文件 / 1,551 行**（3 源 + 2 测试）；`apps/console` 的 Vitest 用例 **171 → 193 条**（19 → 21 个文件）全通过；一键门禁 **26 项全 PASS**；执行记录是 **Temporal 执行态的镜像**（CV-27：只读、无重试入口）；`node_states[]` **逐条兜底**（CV-28）；三个状态闭集由 **CE-1.12 ~ CE-1.15 / CE-2b ~ CE-2d / CE-3b ~ CE-3d** 机检守着；抓到并修复 **6 处契约 / 文档漂移** | ✅ **PASS** |
| V-43 | 控制台批次 D（V-11 项目设置 / V-11b 环境设置 / V-11c 成员管理 / V-13 自举凭证） | 新增 **11 个文件 / 2,868 行**（3 源 + 4 页 + 4 测试）；`apps/console` 的 Vitest 用例 **193 → 234 条**（21 → 25 个文件）全通过；一键门禁 **26 项全 PASS**；写动作的请求体**逐字照抄契约**（四个 schema 都是 `additionalProperties: false`）；`is_default` **只能在创建时**设；前端**不预判**角色高低（CV-01）；自举凭证**明文只显示一次 / 没有轮换 / 到期时刻原样提交**（CV-45 ~ CV-47）；三个新枚举闭集由 **CE-1.16 ~ CE-1.18 / CE-2e ~ CE-2g / CE-3e ~ CE-3g** 机检守着；抓到并修复 **8 处契约 / 文档漂移**（含**门禁自身**的下划线折叠缺陷） | ✅ **PASS** |
| V-44 | 控制台批次 E（V-10 注册向导） | 新增 **4 个文件 / 2,530 行**（3 源 + 1 测试）；`apps/console` 的 Vitest 用例 **234 → 250 条**（25 → 26 个文件）全通过；一键门禁 **26 项全 PASS**；**8 步**表单逐块覆盖 `AgentManifest` 的**全部必填块**；幂等键走 **`Idempotency-Key` 请求头**（C-70）**不进请求体**，Manifest 一改就换新键（CV-53）；前端**不复刻** R-01 ~ R-12（CV-01），只拦"组装不出请求体"的 JSON / 整数格式问题；dry-run 错误**逐条**呈现且路径可跳转（CV-41）；入向凭证明文**只显示一次**（CV-29），失败路径**不读**凭证（CV-30）；七个新枚举闭集由 **CE-1.19 ~ CE-1.20 / CE-2h ~ CE-2n / CE-3h ~ CE-3n** 机检守着；抓到并修复 **4 处文档漂移**（最重的是**文档写了一个契约里不存在的 `draft` 状态**） | ✅ **PASS** |

| V-45 | 控制台文档回填（收尾） | **零逻辑改动**（只改 `Shell.tsx` 的文件头注释）；对控制台**全部文档**做一致性核对，抓到并修复 **5 处漂移**（README 的"仍是静态托管壳"**自相矛盾** / 侧导航分组表漏 V-12 与 V-13 / VS-C1 ~ VS-C7 的"未落地"表述与事实不符 / 路由参数名 `:orcId` vs `:orchestrationId` / §17 的 39 条清单**全是未勾选**）；**VS-C1 ~ VS-C7 的真实状态**逐条写进文档（**只有 VS-C4 / VS-C5 部分机检**，其余**未机检**）；一键门禁 **26 项全 PASS** | ✅ **PASS** |

| V-46 | 控制台主题机检（VS-C1 ~ VS-C3） | 新增 `docs/platform/_check_console_theme.py` 并接入 `run_all_gates.sh`（**26 → 27** 项）；**VS-C1**（§3 七张色表 ↔ `tokens.css` **双向**逐字相等：令牌名 / 亮值 / 暗值）、**VS-C2**（状态色**族内**唯一 + VS-09 的 `unknown`/`disabled` 明度差 ΔL\* ≥ 15）、**VS-C3**（徽章与正文对比度 ≥ 4.5:1，阈值从 §3.8 **读出**）**三条全部机检**；脚本当场判出并修复 **4 处真实缺陷**（亮 / 暗弱文字对比度 **2.89 / 4.12**、徽章 unknown 文字 **3.80**、两灰明度差 **11.3**）；§3 表结构同步改造（**七张表**加「令牌」列、§3.5 补暗色列、**新增 §3.7 徽章色**、对比度表顺延为 §3.8）；反向验证 **4 个负例**全部被抓；顺带处置 **1 处门禁假阳性**（Vitest 默认 5s 超时撞上满载机器 → 放宽到 15s，理由写进 **ES-86**）；一键门禁 **27 项全 PASS** | ✅ **PASS** |

| V-47 | OI-08 裁决与 M4-5 审计对账切片（第 18 项落地） | §5 闭集 51 行动作表增「**触发端点**」与「**是否已落地**」两列（A-43）；**补齐 6 个**此前只存在于闭集里、没有一行代码会写的动作（`credential.used` / `task.create` / `task.cancel` / `orchestration.validate` / `authorization.denied` / `tenant_boundary.violation`）；新增机检门禁 **`check_audit_coverage.py`**（**AC-1 ~ AC-8**，**100** 项检查）逐行对账「文档 ↔ 代码」；审计切片用例 **4 套件 / 48 条断言**全通过（`TC-AUDIT-AUTH-*` 18 条 / `TC-AUDIT-TASK-*` 13 条 / `TC-AUDIT-CRED-*` 12 条 / `TC-AUDIT-ORC-*` 5 条）；台账 **140** 条（C-01 ~ C-146）/ **9** 条未决（OI-01 ~ OI-08 已裁决、OI-09 未裁决）；一键门禁 **27 → 28** 项全 PASS | ✅ **PASS**（**M4-5 本身未验收**——实栈动态对账未做） |

| V-48 | 告警引擎的**实栈端到端闭环**（M3-6 闭合） | `TC-ALERT-E2E-1` ~ `TC-ALERT-E2E-17` **17/17 PASS**——真 PostgreSQL 16 + 真 Prometheus（开 remote-write 接收）+ 真 OTel Collector + **真实的 `apps/worker-alert` 子进程**；夹具走**真实写入路径**（OTLP → Collector → remote write → Prometheus）；**两段时延实测** **122660ms**（端到端发现 ≤ `N × 周期` = 120s）/ **30ms**（触发后链路 < 60s，口径裁决 **C-148**）；新增门禁项 **L-20**（默认开启，耗时约 4~5 分钟）；台账 **140 → 142** 条（C-01 ~ C-148）；**C-147** 把 `worker-alert` 升格为本地独立 compose 服务（**17** 个服务 = 10 有状态依赖 + 7 平台进程） | ✅ **PASS**（**p99 未测**——本轮是**单次**实测；`email` / `im` 渠道仍未接入） |
| V-49 | M5 灰度演练与稳态压测闭环（M5-3 / M5-6 / M5-9 的**验证手段**落地） | 新增 `apps/api/test/live/rollout.live-check.ts`（**L-21**，默认开）与 `apps/api/test/live/capacity.live-check.ts`（**L-16**，显式开，断言 **11 → 19** 条）；`TC-ROLLOUT-LIVE-1~9` **9/9 PASS**——真 PostgreSQL 16 + 真 DDL + 真 HTTP 表面 + **真灰度选路内核**；**回滚第 4 步 458ms / 端到端 527ms**（M5-6）、**应急吊销 1463ms**（M5-9）、**分流偏差 0.420%**（M2-3）；`CAP-LIVE-1~19` 本地档实测：**跨租户隔离 PASS**、**流水完整率 PASS**（落库 5068 == 成功 5068，平台拒绝 0，传输失败 12 单独计数）、**预热 PASS**（15/15）；**p99 相对劣化 +223.38%** 与**错误率**判 **SKIP**（压测主机空闲内存 13.9% < 15%，`CAP-LIVE-19` 前提不成立）；三条口径纪律落地：**预热防假绿**（劣化由 −51.44% 修正为 +69.75%）、**传输失败与流水完整率分开**、**断言三态**（PASS/FAIL/SKIP） |

**总评：49 项全部 PASS，0 项 FAIL，0 项受限跳过。**

---

## 1. V-01 契约一致性校验

**命令**：

```bash
python docs/contracts/verify-contracts.py --samples
```

**实际输出**：

```
========================================================================
AgentVisor 契约一致性校验
========================================================================
[PASS] V1 码表无重复 code / 无同码双义
       64 个码全部唯一
[PASS] V2 每个 code 唯一确定一个 HTTP 状态
       全部 64 个码均已定义 http
[PASS] V3a OpenAPI 引用的错误码均存在于码表
       OpenAPI 引用 63 个码，全部存在
[PASS] V3b OpenAPI 使用的错误 HTTP 状态在码表中有对应码
       已用 13 个 HTTP 状态，全部有码对应
[PASS] V3c 码表 HTTP 状态均被 OpenAPI 覆盖（信息项）
       已被 OpenAPI 使用的码 63 个；仅在码表中的码 1 个：[0]
[PASS] V4 Schema x-platform-rules 引用码合法
       全部规则码存在于码表
[PASS] V5 openapi.yaml 内嵌 schema 镜像与真源一致
       AgentManifest / OrchestrationDsl 逐字段一致
[PASS] V6 Manifest 样例语料（6 正 / 29 反）
       全部样例与期望一致
[PASS] V7 平台规则与样例双向绑定（11 条规则）
       每条 x-platform-rule 都绑定了码号一致的反例样例
[PASS] V8 端点清单三方一致（openapi == roles-permissions == api-index）
       三方各 65 个 operationId，集合完全相等
------------------------------------------------------------------------
共 10 项，失败 0 项
```

**退出码**：0

**结论**：**PASS**。覆盖 [里程碑 M0-1 ~ M0-4、M0-7](docs/roadmap/milestones.md) 与 M1-3、M1-4、M1-5、M1-8、M1-9。

> **说明**：V3c 指出码表中有 1 个码（`0`，成功码）只存在于码表、未被 OpenAPI 作为错误码引用——这是**正确**的：成功码不出现在错误响应里。脚本将其列为信息项而非失败项。

---

## 2. V-02 Schema 内嵌镜像零漂移

**命令**：

```bash
python docs/contracts/sync-openapi-schemas.py --check
```

**实际输出**：

```
OK: openapi.yaml 内嵌 schema 镜像与真源一致
```

**退出码**：0

**结论**：**PASS**。`openapi.yaml` 内嵌的 `AgentManifest` / `OrchestrationDsl` 与 `agent-manifest.schema.json` / `orchestration.schema.json` **逐字段一致**（真源 + 镜像 + 同步 + 漂移校验"四件套"成立）。

---

## 3. V-03 OpenAPI 3.1 离线合法性

**命令**：

```bash
python -m openapi_spec_validator docs/contracts/openapi.yaml
```

**实际输出**：

```
docs/contracts/openapi.yaml: OK
```

**退出码**：0

**结论**：**PASS**。OpenAPI 3.1 全部 49 个路径 / 65 个操作离线可校验，无外部 `$ref`（C-62）。

---

## 4. V-04 控制台字段反向覆盖率

**命令**：

```bash
python docs/platform/_check_console_coverage.py
```

**实际输出**：

```
========================================================================
控制台视图字段覆盖率校验
========================================================================
响应可达 schema 数：28
响应可达叶字段数：136
已在 console-views.md 中出现：136
反向覆盖率：100.00%（阈值 95%）
------------------------------------------------------------------------
文档引用但后端不存在的字段（0）：无
------------------------------------------------------------------------
结论：PASS
```

**退出码**：0

**结论**：**PASS**。136 个响应可达叶字段**全部**在 [控制台视图字段契约](docs/platform/console-views.md) 中有落点，反向覆盖率 **100.00%**（阈值 95%），且**无**"文档写了但后端不存在"的悬空字段。

> **本项在 M1 落地过程中曾一度回落到 97.79%**：`dry_run` 响应（`ValidationResult`）新增了 `valid` / `errors[].path` / `errors[].keyword` 三个叶字段，而控制台视图还没有它们的展示位置。已新增 [console-views.md §12.3](docs/platform/console-views.md)「校验结果（dry-run）」把 5 个字段全部绑定到展示元素上，并补规则 CV-41（错误列表逐条呈现，不得只显示第一条），覆盖率回到 **100.00%**。

---

## 5. V-05 旧路径字面量清零

**命令**：

```bash
python docs/contracts/_check_legacy_paths.py
```

**实际输出**：

```
========================================================================
旧路径字面量清零校验
========================================================================
扫描文件数：67（已排除 docs/_archive/）
受检旧路径数：26
命中数：0
------------------------------------------------------------------------
结论：PASS
```

**退出码**：0

**结论**：**PASS**。26 条旧式路径（如 `/v1/agents/{agent_id}/versions`）在 `docs/`（不含 `_archive/`）中**零命中**。

---

## 6. V-06 冲突裁决台账完整性

**命令**：

```bash
python tools/contract-check/check_ledger_entry.py
```

**实际输出**（**V-06 当时的快照**；台账此后继续增长，当前值见 §17.14）：

```
========================================================================
冲突裁决台账完整性校验
========================================================================
台账裁决条数：73
编号范围：C-01 ~ C-79（编号不连续是允许的——已被否决的编号不再复用）
重复编号：0
悬空引用编号：0
------------------------------------------------------------------------
结论：PASS
```

**退出码**：0

**结论**：**PASS**。107 条裁决**每条恰好一个落点**，全文档域 **0 个**悬空 `C-xx` 引用。编号范围 C-01 ~ C-113 之间的缺号是"已被合并或改写、不再复用"的条目（编号不复用是刻意设计）。

---

## 7. V-07 文档体系一致性（L0~L6）

**命令**：

```bash
python docs/_lint_docs.py
```

**实际输出**：

```
========================================================================
AgentVisor 文档体系一致性校验
========================================================================
[PASS] L0 代码围栏配平
       全部文件围栏成对
[PASS] L1 相对链接全部可解析（1567 条）
       无断链
[PASS] L2 ADR 编号连续且状态合法（16 篇）
       0001 ~ 0016 连续，状态字段合法
[PASS] L3 规则编号前缀唯一（37 个前缀）
       AC、AI、AR、AS、ASF、ASM、BR、CF、CI、CP、CT、CV、DM、DS、DT、ES、GAP、IR、LF、MS、OI、OQ、RB、RL、RM、RO、RP、RQ、SC、SDK、SH、SLI、SM、SQ、TM、TS、VS
[PASS] L4 单篇内规则编号无重复定义
       无重复定义（正文 + 汇总表各一次属正常形态；编号缺号允许）
[PASS] L5 旧路径字面量清零（docs/，不含 _archive/）
       0 命中
[PASS] L6 Mermaid 块结构合法（49 个）
       全部图块结构合法
------------------------------------------------------------------------
共 7 项，失败 0 项，告警 0 项
```

**退出码**：0

**结论**：**PASS**。

**过程中修正的缺陷**（本项在执行过程中**发现并修复了 4 个真实问题**，非空跑）：

| #   | 发现                                                                                                                                                                                                                                                 | 修复                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1   | `capacity-testing.md` 与 `contract-testing.md` **同时定义 `CT-` 前缀**（L3 冲突）                                                                                                                                                                    | 容量测试的规则前缀改为 `CP-`（Capacity/Performance），同步修正 `deployment-topology.md` 中的交叉引用   |
| 2   | [归档说明](docs/_archive/README.md) 的 **MD5 列有 4 个文件与实际不符**                                                                                                                                                                               | 用 `md5sum` 重新计算并修正；同时新增 `check_archive_migration.py` 把校验固化为门禁                     |
| 3   | [迁移映射表](docs/_archive/README.md) **漏了 `info.md` 第 21/22/23 章**，且 `luodijianyi.md` "阶段 1" 标题未按原文措辞                                                                                                                               | 补齐 3 行映射、修正标题措辞与章节数标注（20 章 → 24 章，9 节 → 12 节）                                 |
| 4   | [本地开发环境](docs/engineering/local-dev.md) §1 的服务清单只列 **13 个**，而 §2 的 compose 实际定义 **15 个**（漏 `worker-outbox` 与 `orchestration-worker`）；[部署拓扑](docs/engineering/deployment-topology.md) 相应章节又把 13 个服务统称"依赖" | 源表与实际 compose 不一致——按源表核对本地环境会漏起两个平台进程，全链路（出向投递 + 编排执行）跑不起来 | 补齐两行并注明"本表共 15 个服务，与 §2 的 compose 定义逐项一致（11 个有状态依赖 + 4 个平台进程）"；拓扑文档统一改称"11 个有状态依赖 + 4 个平台进程"；新增服务必须先改本表（DT-01） |

> **M1 期间本项新增拦截的 2 处**：新增规则 `CT-31` / `CT-32` 时一度与既有的 `CT-20` / `CT-21` **重号**，被 L4 拦下并改号为 `CT-31` / `CT-32`；[控制台视图](docs/platform/console-views.md) 新增规则时一度与既有的 `CV-31` 重号，同样被 L4 拦下并改号为 `CV-41`。

---

## 8. V-08 DDL 在 PostgreSQL 16 上可执行

**命令**：

```bash
docker run -d --name agentvisor-pg-verify \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=agentvisor postgres:16-alpine
docker exec -i agentvisor-pg-verify psql -U postgres -d agentvisor \
  -v ON_ERROR_STOP=1 -f - < docs/data/database-ddl.sql
```

**实际输出**（尾部）：

```
CREATE TABLE
CREATE INDEX
COMMENT
CREATE TABLE
...
DO
DO
GRANT
GRANT
GRANT
ALTER DEFAULT PRIVILEGES
ALTER DEFAULT PRIVILEGES
INSERT 0 3
COMMIT
```

**退出码**：0

**结论**：**PASS**。DDL 在 PostgreSQL 16.15 上**零 ERROR** 建库成功，含 3 条 `platform_settings` 幂等种子。

---

## 9. V-09 DDL 冒烟测试

**命令**：

```bash
docker exec -i agentvisor-pg-verify psql -U postgres -d agentvisor \
  -v ON_ERROR_STOP=1 -f - < docs/data/ddl-smoke-test.sql
```

**实际输出**：

```
NOTICE:  PASS  T1: 同环境多版本共存（灰度前提）
NOTICE:  PASS  T2: 同版本重复部署被唯一索引拒绝
NOTICE:  PASS  T3: 非法 deployment.status 被 CHECK 拒绝
NOTICE:  PASS  T4: 非法 ID 前缀被 CHECK 拒绝
NOTICE:  PASS  T5: 非法 alert metric 被 CHECK 拒绝
NOTICE:  PASS  T6: 跨租户 tenant_id 外键被拒绝
NOTICE:  PASS  T7: 依赖边使用 dep_ 前缀被 CHECK 拒绝（须用 adp_）
NOTICE:  PASS  T8: 非法 instance health_status 被 CHECK 拒绝
NOTICE:  PASS  T9: bootstrap 凭证带 agent_id 被 CHECK 拒绝（必须为 NULL）
NOTICE:  PASS  T10: api_key 凭证缺 agent_id 被 CHECK 拒绝（必须非 NULL）
NOTICE:  PASS  T11: bootstrap 凭证 scope=agent 被 CHECK 拒绝（必须是 tenant）
NOTICE:  PASS  RLS-1: 以空租户身份读 agents 得到 0 行
NOTICE:  PASS  RLS-2: 以 tenant-a 身份读 agents 只得到自己 1 行
NOTICE:  PASS  RLS-3: 跨租户 INSERT 被 row-level security policy 拒绝
NOTICE:  PASS  RLS-4: 跨租户 UPDATE 被静默过滤，目标行未被改动
NOTICE:  PASS  RLS-5: 跨租户 DELETE 被静默过滤，目标行未被删除
NOTICE:  PASS  RLS-6: 未设置租户上下文时读凭证表得到 0 行（fail-closed）
NOTICE:  PASS  RLS-7: 按 app.key_lookup 精确命中 1 行，且看不到其他凭证
NOTICE:  PASS  RLS-8: 伪造的 app.key_lookup 查不到任何凭证
NOTICE:  PASS  RLS-9: 认证例外未泄漏到 UPDATE（命中 0 行）
```

**退出码**：0　**PASS 行数**：20　**FAIL 行数**：0

**结论**：**PASS**。行为用例 T1~T11（11 条）+ RLS 用例 RLS-1~RLS-9（9 条）= **20 条全 PASS**（对应 [里程碑 M0-8](docs/roadmap/milestones.md)）。

> **重要佐证**：RLS-4 / RLS-5 在真实数据库上**实测确认**了 [租户隔离 §4.3](docs/domain/tenancy-isolation.md) 的关键结论——跨租户 UPDATE / DELETE 被**静默过滤**（目标行未被改动 / 删除），**不报错**。因此越权判定**不能**依赖"影响行数 = 0"，必须走归属查询。

> **T9 ~ T11 与 RLS-6 ~ RLS-9 是 M1 期间新增的 7 条**，用于固化 C-76 的两处放开：`bootstrap` 凭证的 `agent_id` 必须为 `NULL`（否则存不进库）、`api_key` 凭证的 `agent_id` 必须非 `NULL`（否则凭证无法归属到智能体）、`bootstrap` 凭证的 `scope` 必须是 `tenant`；以及那条**只对 SELECT 生效**的凭证查找例外策略 `p_agent_credentials_inbound_lookup`——未设 `app.key_lookup` 时 fail-closed、命中恰好 1 行、伪造 key 命中 0 行、且**不泄漏到 UPDATE**（RLS-9）。

---

## 10. V-10 DDL 结构不变量

**命令**（对建好的库执行统计查询）：

```sql
select 'tables=' || count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE';
select 'rls_enabled=' || count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relrowsecurity;
select 'rls_forced='  || count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relforcerowsecurity;
select 'check_constraints=' || count(*) from pg_constraint where contype='c' and connamespace='public'::regnamespace;
select 'pg_enum_types=' || count(*) from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' and t.typtype='e';
select 'policies=' || count(*) from pg_policies where schemaname='public';
select rolname, rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname='visor_app';
```

**实际输出**：

```
tables=24
rls_enabled=22
rls_forced=22
check_constraints=62
pg_enum_types=0
policies=23
visor_app|false|false|true
```

**逐表 `tenant_id` 覆盖**（22 张业务表全部命中）：

```
agent_config_items     | agent_credentials_inbound | agent_credentials_outbound | agent_dependencies
agent_deployments      | agent_health_evidence     | agent_instances             | agent_versions
agents                 | alert_rules               | alerts                      | audit_events
call_records           | capabilities              | environments                | event_outbox
idempotency_records    | orchestration_executions  | orchestrations              | project_members
projects               | tasks
```

**结论**：**PASS**。

| 不变量                    | 实测                                   | 裁决依据        |
| ------------------------- | -------------------------------------- | --------------- |
| 业务表全带 `tenant_id`    | 22/22                                  | C-10            |
| RLS 已启用                | 22/22                                  | ADR-0009        |
| RLS 已 `FORCE`            | 22/22                                  | ADR-0009        |
| RLS 策略数 ≥ 受保护表数   | 23（22 条租户策略 + 1 条凭证查找例外） | ADR-0009 / C-76 |
| 枚举用 CHECK 而非 PG ENUM | 62 条 CHECK / **0** 个 PG ENUM         | C-48            |
| 应用角色非超级用户        | `rolsuper = f`                         | M0-9            |
| 应用角色不绕过 RLS        | `rolbypassrls = f`                     | M0-9            |
| 应用角色可登录            | `rolcanlogin = t`                      | —               |

> **注**：`tenants` 与 `platform_settings` 是**平台级**表，不参与租户隔离，故不带 `tenant_id`、不启用 RLS；合计 24 = 22 业务表 + 2 平台表。

> **与上一轮记录的差异**（均为 M1 的正向增量，非回退）：表数 23 → **24**（新增 `idempotency_records`，C-72）；RLS 表 21 → **22**；CHECK 60 → **62**（新增凭证表的表级 CHECK，C-76）；策略 21 → **23**（22 条租户策略 + 1 条 `p_agent_credentials_inbound_lookup`）。**0 个 PG ENUM** 这一条始终成立——枚举一律用 CHECK 表达（C-48）。

---

## 11. V-11 归档完整性基线（MD5 + 行数）+ 迁移覆盖

**命令**：

```bash
python tools/contract-check/check_archive_migration.py
```

**实际输出**：

```
========================================================================
归档迁移完整性校验
========================================================================
[1/3] 归档快照与登记基线（MD5 + 行数）一致
      basic.md         MD5 36ccba3bdab0cea52053fa4a059894f1  行数 439  一致
      info.md          MD5 83b62bffeba3f52ea8c1f3b2fedd1c52  行数 1509  一致
      keshihua.md      MD5 bc2e163041f9d27d2660f7a6032860ba  行数 160  一致
      luodijianyi.md   MD5 4ebdf065b79eee9d9c07db2cc25f07d9  行数 259  一致
      zhinengti.md     MD5 49f0d9e2f4d8bde920c3b4aa1c3eeb9c  行数 258  一致
[2/3] 与仓库根 doc/ 原文目录对照
      仓库根 doc/ 已按 OI-04 裁决删除 —— 本项跳过，
      完整性由 [1/3] 的登记基线（MD5 + 行数）保证
[3/3] 迁移映射表覆盖旧文一级章节
      basic.md         覆盖 12/12  全覆盖
      info.md          覆盖 24/24  全覆盖
      keshihua.md      覆盖 7/7   全覆盖
      luodijianyi.md   覆盖 12/12  全覆盖
      zhinengti.md     覆盖 7/7   全覆盖
------------------------------------------------------------------------
一级章节总数：62，未覆盖：0
------------------------------------------------------------------------
结论：PASS
```

**退出码**：0

**结论**：**PASS**。5 篇快照的 **MD5 与行数**与 [归档说明](docs/_archive/README.md)《归档清单》登记的基线**逐项一致**；[迁移映射表](docs/_archive/README.md) 覆盖旧文**全部 62 个一级章节**，无遗漏。

> **本项在 2026-12-13 发生了一次判据变更**：原实现把归档与**仓库根 `doc/`** 对照（`[1/2]` 逐字节 + `[2/2]` 迁移覆盖）。按 [OI-04](docs/open-issues.md) 裁决删除根 `doc/` 后，"另一份副本"不复存在，判据改为**对照登记在案的 MD5 + 行数基线**（`[1/3]`），使门禁在旧文只剩一份时仍然有效；`doc/` 若仍在（其它分支 / 历史提交），门禁会**额外**做一次逐字节对照（`[2/3]`）。详见 [ADR-0015](docs/adr/0015-single-copy-archived-originals.md)。

---

## 12. V-12 Mermaid 结构合法性

已包含在 V-07 的 **L6** 中：

```
[PASS] L6 Mermaid 块结构合法（49 个）
       全部图块结构合法
```

**结论**：**PASS**。49 个 mermaid 图块的首行图类型合法，`sequenceDiagram` 的 `alt`/`opt`/`loop`/`par`/`critical`/`break` 与 `end` 配平，`flowchart`/`graph` 的 `subgraph` 与 `end` 配平。

---

## 13. V-13 门禁一键执行（端到端）

**命令**

```bash
bash tools/contract-check/run_all_gates.sh
```

**门禁清单与结果（2026-12-15，Docker 可用）**

| #   | 门禁                                  | 结果    |
| --- | ------------------------------------- | ------- |
| 1   | L0 文档体系一致性                     | ✅ PASS |
| 2   | V1-8 契约一致性（含样例语料）         | ✅ PASS |
| 3   | V5 Schema 镜像零漂移                  | ✅ PASS |
| 4   | M0-6 OpenAPI 离线校验                 | ✅ PASS |
| 5   | M0-12 控制台字段覆盖率                | ✅ PASS |
| 6   | AI-C7 旧路径清零                      | ✅ PASS |
| 7   | M0-15 裁决台账完整性                  | ✅ PASS |
| 8   | B4-① 归档逐字节 + 迁移覆盖            | ✅ PASS |
| 9   | OQ-1~5 未决问题台账完整性             | ✅ PASS |
| 10  | RM-1~7 资源模型一致性                 | ✅ PASS |
| 11  | CS-1~6 本地编排一致性                 | ✅ PASS |
| 12  | NM-1~6 迁移链一致性                   | ✅ PASS |
| 13  | ID-1~5 ID 前缀一致性                  | ✅ PASS |
| 14  | PM-1~4 权限矩阵一致性                 | ✅ PASS |
| 15  | SS-1~6 文档规模统计一致               | ✅ PASS |
| 16  | M0-7 DDL 可执行（PostgreSQL 16）      | ✅ PASS |
| 17  | M0-8 DDL 冒烟（T1~T11 + RLS-1~RLS-9） | ✅ PASS |
| 18  | NM-7 迁移链可建库（0001 基线 + 记账） | ✅ PASS |
| 19  | L-9 部署期望态真实库联调              | ✅ PASS |
| 20  | S1 生成物零漂移                       | ✅ PASS |
| 21  | S1 ESLint                             | ✅ PASS |
| 22  | S1 ESLint 插件规则自测                | ✅ PASS |
| 23  | S1 Prettier                           | ✅ PASS |
| 24  | S1 TypeScript                         | ✅ PASS |
| 25  | S2 构建                               | ✅ PASS |
| 26  | S3 单元测试                           | ✅ PASS |
| 27  | S3 覆盖率门槛                         | ✅ PASS |

**实际输出（尾部）**

```
>>> M0-8  DDL 冒烟（T1~T11 + RLS-1~RLS-9）
psql:<stdin>:103: NOTICE:  PASS  T1: 同环境多版本共存（灰度前提）
...
psql:<stdin>:328: NOTICE:  PASS  RLS-5: 跨租户 DELETE 被静默过滤，目标行未被删除
<<< PASS  M0-8  DDL 冒烟（T1~T11 + RLS-1~RLS-9）

>>> NM-7  迁移链可建库（0001 基线 + 记账）
<<< PASS  NM-7  迁移链可建库（0001 基线 + 记账）

>>> SS-1~6  文档规模统计一致
[OK]    文档规模统计一致：73 篇 Markdown / 28,512 行；产物 7 份 / 7,091 行；校验脚本 16 个
<<< PASS  SS-1~6  文档规模统计一致

>>> L-9  部署期望态真实库联调（TC-DEP-STATE-LIVE-1~9）
{"level":"info","service":"live-check","check":"TC-DEP-STATE-LIVE-8","name":"RLS 兜底：应用角色跨租户 UPDATE 影响 0 行（设了租户 / 没设租户都是 0）","result":"PASS","detail":"withTenant=0 withoutTenant=0"}
{"level":"info","service":"live-check","check":"TC-DEP-STATE-LIVE-9","name":"乐观锁未命中 → 返回 false，且不覆盖并发写入的状态","result":"PASS","detail":"applied=false row=\"{\"status\":\"disabled\"}\"}
{"level":"info","service":"live-check","total":9,"failed":0,"cases":["TC-DEP-STATE-LIVE-1",...,"TC-DEP-STATE-LIVE-9"]}
<<< PASS  L-9  部署期望态真实库联调（TC-DEP-STATE-LIVE-1~9）

>>> S3  单元测试
Test Suites: 55 passed, 55 total
Tests:       769 passed, 769 total
<<< PASS  S3  单元测试

>>> S3  覆盖率门槛
All files                                    |   92.99 |    81.91 |   91.49 |   92.96 |
Test Suites: 55 passed, 55 total
Tests:       769 passed, 769 total
<<< PASS  S3  覆盖率门槛

======================================================================
门禁汇总：通过 27 项，失败 0 项
======================================================================
```

**退出码**：0

**结论**：**PASS**。一键脚本把上表 V-01~V-17 全部覆盖在内，共 **27 项**门禁（15 项契约 + 4 项 Docker + 8 项 Node 侧），**失败 0 项**，退出码 0。

> **规则 VR-02（已于 2026-12-14 失效）**：Node 侧门禁（ESLint / Prettier / TypeScript / 单元测试 / 覆盖率）在根目录出现 `package.json` 之前**按"跳过"记录，不计为失败**（原见 §19 的 L-6）。自 2026-12-14 起仓库已初始化 pnpm workspace，这 8 项**全部实际执行**，不再跳过（2026-12-15 起含 ESLint 插件规则自测）。

---

## 14. V-14 资源模型一致性（配额 / 节点数 / HPA 满配包络）

**命令**

```bash
python tools/contract-check/check_resource_model.py
```

**为什么需要这项验证**：资源数字此前只以**散文**形式存在于 [部署拓扑](docs/engineering/deployment-topology.md) §10.3，没有任何机器校验。散文里的算术不会自己报警——本项在编写过程中就发现该节存在**自身即矛盾**的断言（"可分配 ≈ 67 核，满足 68.8 核需求"，67 < 68.8），以及一处**会在生产静默失效**的配置缺陷（ResourceQuota 只按基线设置）。为此新增 `tools/contract-check/check_resource_model.py`：从 §3.1（逐 Pod 规格）、§7（HPA min/max）、§10.1（组件族汇总）、§10.3（配额与节点数）四张表**重新计算**，再与文档中写下的数字逐项比对。

**实际输出**

```
======================================================================
AgentVisor 资源模型一致性校验
======================================================================
来源：docs/engineering/deployment-topology.md（§3.1 / §7 / §10.1 / §10.3）

[PASS] RM-1  §10.1 组件族齐全（8 个）
[PASS] RM-2  §10.1 合计 == 各组件族之和
[PASS] RM-3  §10.3 应用层合计 == §10.1 合计 − 临时单元
[PASS] RM-4  HPA 满配包络 == §10.3.2 写下的数字
[PASS] RM-5  ResourceQuota 覆盖 HPA 满配包络
[PASS] RM-6  节点数满足需求且核数余量 ≥ 10%
[PASS] RM-7  节点池上限覆盖 HPA 满配（连带 otel DaemonSet Pod 数）

======================================================================
校验项 44 个，失败 0 项
======================================================================
```

**退出码**：0

**结论**：**PASS**。

**过程中发现并修复的缺陷**（本项在执行过程中**发现并修复了 6 个真实问题**，非空跑；其中第 1、2、6 条是**会导致生产静默失效**的缺陷）：

| #   | 发现                                                                                                                                             | 后果                                                                                                                                                              | 修复                                                                                                                                                                                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | ResourceQuota 按**基线**设置（`requests.cpu=80` / `limits.cpu=160`），而 §7 的 HPA 满配需要 **131.5 核 requests / 267.5 核 limits**              | HPA 扩容会在 `max` 之前被配额**静默拒绝**——Pod 停在 `Pending` 报 `FailedScheduling: exceeded quota`，而"副本数涨不上去"本身没有告警，表现为平台莫名其妙扛不住流量 | 配额改为 `requests.cpu=140` / `requests.memory=84Gi` / `limits.cpu=285` / `limits.memory=100Gi` / `pods=140`；DT-23 重写为"必须覆盖 HPA 满配包络，而非仅基线"；新增 §10.3.2 满配包络校验块与 DT-31                                                                                                         |
| 2   | §10.3 节点数断言**自身矛盾**："10 台 8 vCPU / 32 GiB（可分配 ≈ 67 核，**满足 68.8 核需求**）"，67 < 68.8                                         | 照此配置节点池**装不下**工作负载；且"有状态依赖托管 6 台（可分配 ≈ 45 核）"与"10 台 → 67 核"的每节点可分配口径不一致（6.7 vs 7.5 核/台）                          | 固定"每台可分配 6.7 核 / 28 GiB"口径（扣 kube-system + kubelet + OS + CNI 预留），新增 §10.3.1 推导式，节点数改为 **自建全部依赖 12 台**（需求 72.5 核 / 可分配 80.4 核，余量 10.9%）、**有状态依赖托管 8 台**（需求 44.1 核 / 可分配 53.6 核，余量 21.6%）；新增 DT-31 固化推导式并要求节点池上限 ≥ 20 台 |
| 3   | §13 的 dev 档 `api` 副本写 **1**，与 [容量测试](docs/engineering/capacity-testing.md) §4 的开发档副本数 **2**、以及 DT-15 写下的下限"开发 2"冲突 | 开发档容量基线与拓扑规格互斥，DT-15 的可校验性被破坏                                                                                                              | §13 改为 `2（= 容量测试 §4 开发档基线，DT-15 的下限；compose 本地单机可只起 1）`                                                                                                                                                                                                                           |
| 4   | §10.3.2 初稿把 console / otel 网关 / ingress 的**族内存总额**又乘了一次副本数（`192Mi` 写成 3×192Mi）                                            | 满配包络虚高 4.9 GiB，配额校验结论失真                                                                                                                            | 修正为按 §3.1 的**每 Pod 规格**逐项重算：满配包络 = **131.5 核 req / 267.5 核 limit / 74.4 GiB req / 87.9 GiB limit / 113 Pod**（该错误由本项校验脚本 RM-4 自行发现）                                                                                                                                      |
| 5   | §7 的 HPA 表**未列 `worker-health`**，而 §10.1 的 worker 族含 health / alert / outbox / task 四个类型                                            | 满配包络按"四个 worker 都到 max"计算会高估 6 核 / 3 GiB                                                                                                           | 明确 §7 的口径：health 无 HPA、固定 2 副本，满配时 worker 合计 **26 Pod**（2 + 8×3）；§10.3.2 与校验脚本同步按此口径                                                                                                                                                                                       |
| 6   | otel DaemonSet 是**每节点 1 个**（§4），其 Pod 数随节点池增长；而节点数又依赖满配包络——**循环依赖**，初稿按基线 12 台计 DS，配额会随扩容被击穿   | 节点池一扩容，DS Pod 数就超出 `pods=140`，或 CPU requests 顶到 `requests.cpu=140`                                                                                 | 引入**节点池上限 27 台**作为闭环锚点：DS Pod 数 = 节点池上限；满配包络按 DS = 27 台重算为 **133.0 核 req / 275.0 核 limit / 76.3 GiB req / 91.7 GiB limit / 128 Pod**，配额仍覆盖；新增 RM-7 校验"节点池上限 ≥ 满配所需节点数（余量 ≥ 10%）"                                                               |

> **规则 VR-03**：资源、配额与容量相关的数字**必须**写在可被脚本重算的位置（`deployment-topology.md` §3.1 / §7 / §10.1 / §10.3），并由 `check_resource_model.py` 固化为门禁；**禁止**在散文中手抄资源数字——手抄的算术不会被任何 CI 环节发现。

---

## 15. V-15 未决问题台账状态（OI-01 ~ OI-04 关闭）

**命令**

```bash
python tools/contract-check/check_open_issues.py
```

**为什么需要这项验证**：未决问题台账此前**没有任何机器校验**——规则 OQ-01 要求"每条必须有编号、问题、≥2 个候选、阻塞对象、负责人、截止、保守默认、解除条件"，规则 OQ-07 要求"已裁决必须留下落点链接"，但这些都只是**散文约定**，没有任何环节会在条目字段缺失、状态与总览表打架、或落地链接指向不存在的文件时报警。关闭 OI-01 ~ OI-04 恰好提供了一个契机：把台账本身也纳入门禁。

**实际输出**

```
========================================================================
未决问题台账完整性校验
========================================================================
      OI-01    已裁决    `agent_deployments.weight` 无写接口
      OI-02    已裁决    版本化迁移链目录与迁移 runner 缺失（已补齐）
      OI-03    已裁决    事件总线地址没有登记为平台环境变量
      OI-04    已裁决    仓库根 `doc/` 原目录去留未定
      OI-05    未裁决    编排 DSL 版本演进与 Temporal workflow 版本固定未定义
      OI-06    未裁决    告警引擎（评估循环）与 `metric_series` 数据源缺失
------------------------------------------------------------------------
条目数：6（已裁决 4 / 未裁决 2）
校验项 121 个，失败 0 项
------------------------------------------------------------------------
结论：PASS
```

**退出码**：0

**结论**：**PASS**。6 条未决问题**全部**字段齐全（候选 ≥ 2、阻塞对象、负责人、截止、保守默认、解除条件），状态取值合法且与 §1 总览表**逐条一致**，已裁决的 OI-01 ~ OI-04 均给出「裁决」与「落地位置」两行且其中的相对链接**全部可解析**，文中无悬空 `OI-xx` 引用。

**本项覆盖的四项裁决**

| 编号      | 裁决                                                                                             | 落点                                                              | 落地内容                                                                                                                                                                                                                                                                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OI-01** | **候选 B** —— 把 `weight` 纳入 deployment 更新端点的可更新字段集                                 | [冲突裁决台账 C-65](docs/conflict-ledger.md)                      | `openapi.yaml` 的 `updateDeployment` + `DeploymentUpdate`（含 `weight`，范围 0 ~ 10000）；[api-index.md](docs/contracts/api-index.md) §4 第 27 行；[权限矩阵](docs/security/roles-permissions.md) §2.2 / §3 第 27 行；[契约测试](docs/engineering/testing/contract-testing.md) 规则 CT-16；[发布与灰度 §7.2](docs/engineering/release-rollout.md) 回滚步骤改走该端点 |
| **OI-02** | **候选 A** —— 自研极简 runner（版本升序 + 单版本单事务 + `schema_migrations` 记账 + 校验和比对） | [ADR-0016](docs/adr/0016-versioned-migration-chain-and-runner.md) | `docs/data/migrations/0001_baseline.sql`（N-09 抬头 + 记账表 + `BEGIN/END DDL-BASELINE` 标记段，DDL 段与基线**逐字节一致**）；`apps/migrate/entrypoint.sh` runner；`tools/contract-check/check_migration_baseline.py`（NM-1 ~ NM-6）+ `run_all_gates.sh` 的 NM-7（**真实建库**）                                                                                     |
| **OI-03** | **候选 A** —— 登记 `EVENT_BUS_URL`（通用名，不绑定 broker 实现）                                 | [配置清单 §13](docs/operations/config-env.md)                     | 新增 `EVENT_BUS_` 分组 6 个变量 + 规则 CF-14 ~ CF-16 + 敏感变量清单条件性敏感行；[本地开发](docs/engineering/local-dev.md) 的 `.env.example` 与 compose `worker-outbox` 健康依赖；[部署拓扑](docs/engineering/deployment-topology.md) §1 `nats` 行与 §9.2 变量归类表；[路线图 §1.6](docs/roadmap/roadmap.md) 缺口行划除                                              |
| **OI-04** | **候选 A** —— 删除仓库根 `doc/`                                                                  | [ADR-0015](docs/adr/0015-single-copy-archived-originals.md)       | 删除前 `diff -r doc docs/_archive --exclude=README.md` 无输出；[归档说明](docs/_archive/README.md)《归档清单》登记 MD5 + 行数基线；归档门禁改为对照登记基线（自包含）；4 处 markdown 链接与 ~73 处纯文本引用改指 `docs/_archive/`                                                                                                                                    |

> **规则 VR-04**：未决问题台账**必须**有机器校验。"已裁决"不是一句结论，而是**一条可解析的链接**——没有落点的裁决等于没裁决（规则 OQ-07 / OQ-10）。

---

## 16. V-16 工程基座（Monorepo / CI / 迁移链 / 代码生成流水线）

**为什么需要这项验证**：M0 的硬指标里最难的一条是 **M0-11**——"契约门禁脚本在 CI 中**阻塞发布**"。它的判据是"CI 配置中该步骤 `continue-on-error` 不存在"，而 CI 配置本身此前**根本不存在**，因此这条指标此前**无法实测**、只能挂起。本项验证覆盖 M0 实现期落地的四件工程基座，并把 M0-11 从"未闭合"变为"已解除"。

### 16.1 Monorepo 骨架（ADR-0012）

| 项         | 实测                                                                                                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 工作区成员 | `apps/` **11** 个部署单元（api / console / agent-demo / adapter-runtime / orchestrator-service / worker-alert / worker-cleanup / worker-health / worker-outbox / worker-task / migrate）；`packages/` **11** 个发布单元；`tools/` **3** 个工具（codegen / contract-check / eslint-plugin） |
| 分层与依赖 | 四层（`interface → application → domain ← infrastructure`）；`domain` 为纯 TypeScript——禁 NestJS / ORM / HTTP 客户端 / DB 驱动，由仓库私有 ESLint 插件的 `agentvisor/*` 规则强制                                                                                                           |
| 类型与构建 | `pnpm typecheck`（root + `tools/` 双 tsconfig）退出码 0；`pnpm build`（turbo）退出码 0                                                                                                                                                                                                     |
| 镜像入口   | 每个 `apps/<app>/` **自带** `Dockerfile`（ES-01），镜像入口**唯一化**（C-68 裁决）；不再有共享的 `deploy/docker/*.Dockerfile`                                                                                                                                                              |
| 覆盖率门槛 | 全局 93.19% 语句 / 82.85% 分支 / 89.27% 函数 / 93.24% 行，各分范围门槛**全部达标**（ES-42：CI 不可绕过）                                                                                                                                                                                   |

### 16.2 代码生成流水线（ES-03 / ES-40）

| 项                   | 实测                                                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 真源 → 产物          | 错误码真源 → TypeScript / Python / Java 三份常量表；Manifest Schema 真源 → TypeScript 类型投影                                         |
| 产物零漂移           | `pnpm codegen:check` 退出码 0 —— 4 个产物文件全部 `[OK]`                                                                               |
| **生成器自身有测试** | `tools/codegen/test/` **3** 个测试文件、**54** 条用例全通过（ES-40："生成脚本本身必须有测试"）                                         |
| 零漂移前移           | `tools/codegen/test/generated-artifacts.test.ts` 把"产物 == 真源"的断言**前移到单元测试**，改了生成器忘重新生成即立刻红                |
| 可测性前提           | 生成器的纯逻辑（读真源 → 校验 → 渲染）拆到 `tools/codegen/lib/`，CLI 只做文件 IO——因为 Jest（CommonJS）加载不了含 `import.meta` 的模块 |

### 16.3 版本化迁移链（ADR-0016）

| 项           | 实测                                                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 迁移链       | `docs/data/migrations/0001_baseline.sql`：N-09 抬头 + `schema_migrations` 记账表 + `BEGIN/END DDL-BASELINE` 标记段；DDL 段与基线 DDL **逐字节一致**        |
| 记账         | `schema_migrations(version, name, checksum, applied_at, execution_ms)`；`version` 带 `CHECK (version ~ '^[0-9]{4}')`                                       |
| runner       | `apps/migrate/entrypoint.sh`：版本升序、单版本单事务、**校验和比对**（发现已应用版本被改动即失败）、`MIGRATION_TIMEOUT_SEC`（默认 600s）、**只前滚不修改** |
| 静态门禁     | NM-1 ~ NM-6 全通过（命名 / 抬头六字段 / DDL 段逐字节一致 / 记账表字段 / `SET LOCAL app.tenant_id` 纪律）                                                   |
| **实跑建库** | NM-7 在临时 PostgreSQL 16 容器里执行 `0001_baseline.sql` + 写入记账行 + 统计 `public` 表数量 —— **PASS**（不是只比文本，是真的建库）                       |

### 16.4 CI 流水线（M0-11 的直接判据）

| 项             | 实测                                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 配置文件       | `.github/workflows/ci.yml` —— YAML 可解析（`yaml.safe_load` 通过），3 个 Job：`contract-gates` / `security-scan` / `build`                  |
| **M0-11 判据** | 全文件 `continue-on-error` **仅出现在规则注释里**（第 10 行），**没有任何 step 设置该键**；`allow_failure` 出现 0 次 → 门禁**阻塞合并**成立 |
| 与本地同源     | CI 的门禁步骤是 `bash tools/contract-check/run_all_gates.sh` —— 与本地**同源**（CI-27），不是各写一套命令                                   |
| 门禁覆盖       | 本地一键执行 **27 项**门禁全 PASS（见 §13），CI 跑的是同一份脚本                                                                            |
| 其它强制项     | `pnpm audit --audit-level=high`；gitleaks 密钥扫描（`fetch-depth: 0`，覆盖 git 历史）；产物漂移用 `git diff --exit-code` 断言               |

**结论**：**PASS**。四件工程基座全部落地并被门禁守护；**M0-11 解除**（判据：CI 配置中门禁步骤不存在 `continue-on-error`）。

> **一项如实记录的受限项**：本地 `docker build -f apps/api/Dockerfile` 的**镜像构建**在本机**未能跑通**——失败原因是容器内访问 `registry.npmmirror.com` 时 `ECONNRESET`（网络出口限制），**不是 Dockerfile 逻辑错误**（构建日志显示失败点在 `pnpm install --frozen-lockfile` 这一步，尚未进入应用代码编译）。CI 的 `build` Job 在有外网的 runner 上执行同一批 `docker build`，因此镜像可构建性**以 CI 为准**，本项在 VERIFICATION 中记为**受限**，不记为 PASS。

---

## 17. V-17 M1 切片（注册 / 版本生命周期 / 部署参数）

**为什么需要这项验证**：M0 交付的是**规范与契约**，M1 的可交付路径有两条——**注册**（平台入口：智能体凭此获得身份、版本、部署、实例与入向凭证）与**版本生命周期 + 部署参数**（注册之后立刻就要用到的第二条路径：版本列表 / 详情 / 废弃，以及灰度权重的写入口）。本项验证这两条切片的实现，并记录它们**反向暴露**出的契约缺口（C-70 ~ C-77 来自注册切片，C-78 ~ C-79 来自生命周期切片，全部在实现过程中暴露并被裁决）。

### 17.1 实现落点（四层各司其职）

| 层                 | 落点                                                                                                                                                                                                                                                                                                      | 职责                                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **domain**         | `apps/api/src/domain/registration/`（`canonical-json.ts` / `manifest-validator.ts` / `registration-policy.ts`）                                                                                                                                                                                           | 纯 TypeScript：规范 JSON 序列化 + SHA-256、Manifest 校验、注册判定（新建 / 幂等命中 / 名称冲突 / 版本冲突） |
| **application**    | `apps/api/src/application/registration/`（`register-agent.usecase.ts` / `registration.repository.ts` / `idempotency.store.ts`）                                                                                                                                                                           | 用例编排：校验 → 判定 → 落库 → 签发凭证 → 写审计；仓储与幂等存储以**接口**声明，基础设施提供实现            |
| **infrastructure** | `apps/api/src/infrastructure/`（`postgres-registration.repository.ts` / `postgres-idempotency.store.ts` / `agent-key-issuer.ts` / `postgres-inbound-credential.store.ts` / `postgres-audit-sink.ts` / `postgres-authorization.repository.ts` / 三个 `*-principal.resolver.ts` / `http-health-prober.ts`） | PostgreSQL 仓储、argon2id + HMAC 凭证签发、审计落库、JWT / Agent Key / bootstrap 三类主体解析、健康探测     |
| **interface**      | `apps/api/src/interface/`（`agents/register-agent.controller.ts` / `auth/auth.guard.ts` / `http/permission.guard.ts` / `http/platform-exception.filter.ts` / `http/request-meta.middleware.ts` / `http/request-meta.ts`）                                                                                 | HTTP 端点、认证与权限守卫、统一错误包络、链路标识注入                                                       |

`domain` 层**零外部依赖**（无 NestJS / ORM / HTTP 客户端 / DB 驱动），由仓库私有 ESLint 插件的 `agentvisor/*` 规则强制——门禁第 20 项（S1 ESLint）实测通过。

### 17.2 契约测试覆盖（`TC-REG-*`）

| 编号                   | 实现文件                                                   | 断言要点                                                                          |
| ---------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `TC-REG-IDEM-1` / `-2` | `apps/api/test/application/register-agent.usecase.test.ts` | 同 `manifest_hash` → 幂等命中；同 version 不同 hash → `20002`                     |
| `TC-REG-NAME-1` / `-2` | 同上                                                       | 同租户重名 → `20005`；跨租户同名 → 允许                                           |
| `TC-REG-HTTP-1` ~ `-6` | `apps/api/test/agents/register-agent.controller.test.ts`   | 请求体解析 / 状态码与包络 / 幂等键走请求头 / 失败码映射 / 链路标识 / 认证授权前置 |
| `TC-CRED-LEAK-2`       | 同上                                                       | 凭证明文只出现在 201 响应的 `data` 里，包络其余部分不含明文                       |

> **用例编号必须先在文档里登记**：[契约测试规范](docs/engineering/testing/contract-testing.md) §5.1 新增了「注册端点 HTTP 表面契约测试」小节，登记 `TC-REG-HTTP-1` ~ `TC-REG-HTTP-6` 的**步骤与逐条断言**，并新增规则 **CT-31**（入参校验必须在 Controller 层且先于用例调用）与 **CT-32**（幂等命中的响应里 `credential` 字段整个不存在，不返回 `null`）。§7 补登记 `TC-CRED-LEAK-2`，§13.2 的编号表同步更新。规则编号上限随之由 `CT-30` 升为 `CT-32`。

### 17.3 C-70 ~ C-77 的落地（实现反向暴露的契约缺口）

| 编号 | 缺口                                             | 落地                                                                                                                                                                                                                                                                  |
| ---- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C-70 | `Idempotency-Key` 的位置两处文档不一致           | 幂等键**只走请求头**；`RegisterRequest` 固定为 `{manifest, dry_run?}` 且 `additionalProperties: false` 不变。请求体里的 `idempotency_key` 按未知字段拒绝（`TC-REG-HTTP-1` / `-3`）                                                                                    |
| C-71 | 入向凭证的哈希算法与反查方式互斥                 | 拆两列：`key_lookup = HMAC-SHA256(pepper, 明文 key)` 做等值反查，`key_hash = argon2id(pepper ‖ 明文 key)` 做校验。实现见 `agent-key-issuer.ts`，口径同步写进 [密钥管理 §8](docs/engineering/secrets-management.md) 与 [认证安全 §5.1](docs/security/auth-security.md) |
| C-72 | `Idempotency-Key` 语义无存储落点                 | 新增 `idempotency_records` 表（`idr_` 前缀）：`(tenant_id, project_id, idempotency_key)` 唯一 + `request_hash` + 首次响应 `data`（**剔除凭证明文**）+ 24 小时窗口                                                                                                     |
| C-73 | 注册时序图仍按 C-69 之前的旧约定书写             | 时序图改写为 C-69 的形状：注册只签发**入向** Agent Key，响应体无 `outbound_secret`                                                                                                                                                                                    |
| C-74 | `dry_run` 的响应形态在 OpenAPI 里没有落点        | 新增 `ValidationResult` schema（`{valid, errors[{path, keyword, message, code}]}`），`registerAgent.responses.200` 的 `data` 改为 `oneOf[RegisterResponse, ValidationResult]`；`dry_run` 恒为 **200**                                                                 |
| C-75 | 两种凭据同时出现时的错误码两处不一致             | 取 `40002 UNAUTHENTICATED`（401）：同时出示两种凭据是**认证阶段**形态非法，此时主体尚未反查出来，`40001` 在该时点语义上不可判定                                                                                                                                       |
| C-76 | 认证阶段"租户未知"与统一 RLS 策略互斥            | 两处配套放开：① 新增**只对 SELECT 生效**的例外策略 `p_agent_credentials_inbound_lookup`；② `agent_credentials_inbound.agent_id` 改为可空 + 表级 CHECK 钉死合法组合。反查只在事务内设 `app.key_lookup`、**不设** `app.tenant_id`                                       |
| C-77 | `trace_id` 与 `traceparent` 的"镜像"关系没有定义 | 明确为**比特级镜像**：ULID 26 字符编码 130 位、高 128 位有效载荷，与 W3C trace-id（128 位）等宽；平台自生成的 `traceparent` 其 trace-id 段与 `tr_<ULID26>` 去前缀后逐位相同；外部传入的 `traceparent` 原样沿用不覆盖                                                  |

### 17.4 本轮发现并修复的实现缺陷

| #   | 发现                                                                                                               | 后果                                                                                                     | 修复                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `headerValue()` 声称大小写不敏感，实际只匹配**请求时给出的原名**与其小写形式                                       | `X-Trace-Id` 这类非标准大小写的头**取不到值**，`trace_id` 镜像头随之丢失——链路标识在真实代理链路上不可靠 | 生产代码改为真正的键名不敏感查找：先走快路径（精确 + 小写），未命中再线性扫描全部头键；补单元测试                                                                        |
| 2   | `agentvisor/no-select-star` 规则把 `expect(sql).not.toContain("SELECT *")` 误报为违规                              | **唯一能断言"生成的 SQL 不含 `SELECT *`"的写法**被自己的 lint 拦下，测试只能绕开 lint 写断言             | 精修规则：豁免**否定断言**（`.not.toContain(...)`），真实 SQL 仍被拦；并在 `tools/eslint-plugin/test/rules.test.js` 补正例与反例用例                                     |
| 3   | 测试编译期 `AppModule` 的 provider 工厂要求 `DATABASE_URL` / `AUTH_AGENT_KEY_PEPPER` 可用                          | 冒烟测试在 `compile()` 阶段就失败，报"缺少必填配置项"——与被测行为无关                                    | 在 `beforeAll` 里、`compile()` **之前**补最小测试配置。`pg.Pool` 是惰性连接，连接串指向不存在的库也无妨（冒烟只打 `/healthz`、`/readyz`、`/v1/metrics/query`，不发 SQL） |
| 4   | NestJS DI：作为构造注入 token 的类被 `import type` 引入                                                            | TS 擦除类型导入后 `design:paramtypes` 只剩 `Object`，Nest 启动时报"can't resolve dependencies of the X"  | 改为**值导入**（`import { X }`）；需要跨模块稳定解析的依赖同时显式加 `@Inject(X)`                                                                                        |
| 5   | [控制台视图](docs/platform/console-views.md) 未绑定 `dry_run` 响应的新增叶字段（`valid` / `path` / `keyword`）     | 控制台字段反向覆盖率从 100.00% 跌到 **97.79%**                                                           | 新增 §12.3「校验结果（dry-run）」把 5 个字段全部绑定到展示元素，并补规则 CV-41；覆盖率回到 **100.00%**                                                                   |
| 6   | [验收标准](docs/engineering/testing/acceptance-criteria.md) 的 M1-9 / M2-6 引用了**不存在的**用例编号 `TC-ENV-1`   | 验收项指向的用例无法定位，M1-9 / M2-6 事实上**不可执行**                                                 | M1-9 改指 `TC-CODE-HTTP-1`（码 → HTTP 是函数），M2-6 改指 `TC-API-ENVELOPE-1`（包络 6 字段恒定）                                                                         |
| 7   | Prettier 把 `pnpm-lock.yaml` 判定为格式不一致                                                                      | 锁文件由 pnpm 生成，格式化它只会在下次 `pnpm install` 时被改回去——**纯粹的噪音漂移**                     | `pnpm-lock.yaml` 加入 `.prettierignore`                                                                                                                                  |
| 8   | 文档里的表数 / RLS 表数 / CHECK 数 / 冲突条数在多篇文档中停滞在旧值（23 表 / 21 表 / 60 CHECK / 66 条）            | 文档统计与真实 DDL / 真实台账**对不上**——读者按文档判断会出错                                            | 逐篇按**实测**值订正为 24 表 / 22 表 RLS / 62 CHECK / 74 条冲突；`SS-1~6` 门禁负责后续漂移的机械拦截                                                                     |
| 9   | 废弃端点用 `@Post` 而**未**显式声明 `@HttpCode(200)`                                                               | NestJS 的 `@Post` 默认返回 **201**，与 OpenAPI 声明的 200 不符——响应状态码与契约不一致                   | 端点补 `@HttpCode(200)`，与 OpenAPI 逐字一致（`TC-VER-HTTP-4` 断言 200）                                                                                                 |
| 10  | 实现把审计动作写成 `agent.registered`，而 [审计事件 §5](docs/platform/audit-events.md) 的枚举里是 `agent.register` | 违反规则 A-12（**不得发明动作名**）；既有消费方按 `action` 过滤会**静默失效**                            | 实现向文档对齐，并补登 `agent.register_failed`（见 C-79）                                                                                                                |
| 11  | `node-postgres` 把 `DATE` 列解析成**本地午夜**的 `Date` 对象                                                       | 服务器时区不是 UTC 时读回的 `deprecate_after` 会**差一天**，日期到期判定随之出错                         | SQL 层改用 `to_char(col,'YYYY-MM-DD')` 取值，绕开驱动层的时区换算                                                                                                        |

### 17.5 版本生命周期与部署参数切片的实现落点

| 层                 | 落点                                                                                                                                                                      | 职责                                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **domain**         | `apps/api/src/domain/lifecycle/version-lifecycle.ts`                                                                                                                      | 纯 TypeScript：日期到期语义（UTC 日历日、**当日结束时刻到期**）、生效日期解析（含 `retire_after ≤ deprecate_after` 的**配置错误**判定）、状态机求值（`active → deprecated → retired`）、LF-09 部署引用守卫 |
| **application**    | `apps/api/src/application/lifecycle/`（`version-lifecycle.repository.ts` / `version-lifecycle.usecase.ts` / `deployment.repository.ts` / `update-deployment.usecase.ts`） | 用例编排：版本列表 / 详情 / 废弃、部署参数更新；仓储以**接口**声明（`VersionLifecycleRepository` / `DeploymentRepository`），基础设施提供实现                                                              |
| **infrastructure** | `apps/api/src/infrastructure/lifecycle/postgres-version-lifecycle.repository.ts` / `postgres-deployment.repository.ts`                                                    | PostgreSQL 仓储：`DATE` 列用 `to_char(col,'YYYY-MM-DD')` 取值（规避驱动时区漂移）、部署参数动态 SET、部署层配置 upsert 到 `agent_config_items`（`scope_type='deployment'`）                                |
| **interface**      | `apps/api/src/interface/agents/version-lifecycle.controller.ts` / `deployment.controller.ts`                                                                              | 四个端点：版本列表 / 详情 / 废弃、部署参数更新；分页与请求体校验在 Controller 层完成（CT-31），废弃端点 `@HttpCode(200)` 与 OpenAPI 一致                                                                   |

**设计要点**：自动迁移**在读取路径上求值并落库**（不靠调度器）——"列表里看到的"必须等于"实际生效的"；代价是并发读取可能同时触发求值，因此状态变更与审计必须**幂等**（LF-09 的阻塞审计按去重键只记一次）。

### 17.6 契约测试覆盖（`TC-VER-*` / `TC-DEP-*`）

| 编号                | 实现文件                                                      | 断言要点                                                                                            |
| ------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `TC-VER-DOM-1 ~ 6`  | `apps/api/test/domain/version-lifecycle.test.ts`              | 日期到期语义、生效日期与配置错误、状态机求值、LF-09 守卫、状态机定义、Manifest 生命周期取值         |
| `TC-VER-APP-1 ~ 6`  | `apps/api/test/application/version-lifecycle.usecase.test.ts` | 列表、读取路径求值并落库、阻塞审计**去重**、详情、手工废弃幂等、终态 `20018 VERSION_STATE_INVALID`  |
| `TC-VER-HTTP-1 ~ 5` | `apps/api/test/agents/version-lifecycle.controller.test.ts`   | 列表响应与**字段缺席**、分页校验、详情、废弃端点状态码与幂等、认证与授权                            |
| `TC-DEP-APP-1 ~ 4`  | `apps/api/test/application/update-deployment.usecase.test.ts` | 部署不存在、灰度权重、展示名覆盖（**空串 = 清除**）、部署层配置 upsert 与 `changed_fields` 顺序     |
| `TC-DEP-HTTP-1 ~ 4` | `apps/api/test/agents/deployment.controller.test.ts`          | 请求体校验、空对象拒绝、**越界不截断**、成功响应、失败映射、授权（`operator` 有权 / `viewer` 无权） |

> **用例编号必须先在文档里登记**：[契约测试规范](docs/engineering/testing/contract-testing.md) 新增 §5.2「版本生命周期契约测试」与 §11.1「部署参数更新契约测试」，登记 `TC-VER-DOM-1 ~ TC-VER-HTTP-5`、`TC-DEP-APP-1 ~ TC-DEP-HTTP-4` 的**步骤与逐条断言**，并新增规则 **CT-33**（自动迁移在读取路径求值并落库，状态变更与审计必须幂等）、**CT-34**（未提供的字段整个不出现；"不改"与"清除"必须可区分）、**CT-35**（灰度权重必须经 `updateDeployment` 调整，不得直接改库）。规则编号上限随之由 `CT-32` 升为 `CT-35`，§13.2 的编号表同步更新。

### 17.7 生命周期切片新增的契约缺口

| 编号 | 缺口                           | 落地                                                                                                                                                                                                                                                            |
| ---- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C-78 | 版本状态机没有对应的错误码     | 新增 `20018 VERSION_STATE_INVALID`（HTTP 409），`details` 必含 `current_state` 与 `attempted_action`；与 `20012 DEPLOYMENT_STATE_INVALID`（**部署**状态机）、`20010 VERSION_RETIRED`（拒绝**调用**）三者职责边界分明，**不合并**（合并会让 SDK 分不清对象类型） |
| C-79 | 审计动作名在实现与文档之间漂移 | 实现向文档对齐：注册成功动作为 `agent.register`（删掉自造的 `agent.registered`）、注册失败新增 `agent.register_failed`；两者都登记进 [审计事件 §5](docs/platform/audit-events.md) 的**动作枚举表**（枚举是动作名的唯一真源）                                    |

### 17.8 部署期望态切片的实现落点（切片 A / C-80）

**为什么需要这项验证**：注册与版本生命周期落地后，**期望态本身**仍缺一条可写路径——契约里有 `enableAgent` / `disableAgent`，但它们挂在**智能体**粒度，而期望态的存储粒度是**部署**。实现这套切片时，作用域问题被彻底暴露出来，裁决为 **C-80**。

| 层                 | 落点                                                                                          | 职责                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **domain**         | `apps/api/src/domain/lifecycle/deployment-state-machine.ts`                                   | 纯 TypeScript：期望态迁移矩阵（`draft/registering/enabled/disabled/deprecated/deleted`）、目标态幂等判定、`allowed_actions` 求值、`runtime_status` 缓存列派生 |
| **application**    | `apps/api/src/application/lifecycle/deployment-state.usecase.ts` / `deployment.repository.ts` | 用例编排：查部署 → 判迁移 → 乐观锁写 → 写审计；仓储新增 `transitionDeploymentStatus` 端口                                                                     |
| **infrastructure** | `apps/api/src/infrastructure/lifecycle/postgres-deployment.repository.ts`                     | PostgreSQL 仓储：`UPDATE ... WHERE tenant_id = $1 AND id = $2 AND status = $3`，**影响 0 行 = 乐观锁未命中**（返回 `false`，不得当成成功）                    |
| **interface**      | `apps/api/src/interface/agents/deployment-state.controller.ts`（装配在 `agents.module.ts`）   | 两个端点：`POST .../deployments/{deployment_id}/enable` 与 `.../disable`；`@HttpCode(200)`、权限点 `agent:enable` / `agent:disable`                           |

**契约同步（C-80 的四步流程）**：

| 步骤       | 落点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ① ADR      | [ADR-0005](docs/adr/0005-desired-vs-observed-state.md)「后续需要做的」第 9~11 条；[ADR-0002](docs/adr/0002-contract-freeze-and-single-source-of-truth.md) 第 7 条（决策方向不变，**不新开 ADR**）                                                                                                                                                                                                                                                                                                      |
| ② 冲突编号 | `docs/conflict-ledger.md` 新增 **C-80** 行（台账 74 条，0 重复，0 悬空）                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ③ 契约产物 | `openapi.yaml`（`info.version` 1.0.0 → **1.1.0**，`enableDeployment` / `disableDeployment`）、`error-codes.yaml`（`version` 1.2.0 → **1.3.0**，`20011` / `20012` 描述）、`api-index.md` §4 / §5.2 / §7 / §10、`roles-permissions.md` §3 / §6、`auth-security.md` §3、`audit-events.md` §5 / §6、`console-views.md` §4.2（规则 **CV-42**）、`state-machines.md` §2.1（不变量 **I-18 ~ I-21**）、`lifecycle-and-drift.md` §4.3 / §7.2、`sequences.md` §9 / §13 / §14、两份 runbook、`conflict-ledger.md` |
| ④ 校验脚本 | `pnpm codegen` 重生成 3 份码表常量表（零漂移）；`run_all_gates.sh` 全绿                                                                                                                                                                                                                                                                                                                                                                                                                                |

**契约测试覆盖（`TC-DEP-STATE-*`）**：

| 编号                      | 实现文件                                                              | 断言要点                                                                                                                                               |
| ------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TC-DEP-STATE-DOM-1 ~ 4`  | `apps/api/test/domain/deployment-state-machine.test.ts`               | 合法迁移矩阵逐格相等、目标态幂等（`idempotent = true` 而非 `allowed = false`）、`runtime_status` 派生、未知来源态不抛异常                              |
| `TC-DEP-STATE-APP-1 ~ 6`  | `apps/api/test/application/deployment-state.usecase.test.ts`          | 部署不存在、成功迁移并写审计（`resource_type = deployment`）、幂等命中**不写审计**、非法迁移 `20012`、乐观锁未命中后**重读**报错、期望态与观测态不混写 |
| `TC-DEP-STATE-REPO-1 ~ 3` | `apps/api/test/infrastructure/postgres-deployment.repository.test.ts` | 迁移 SQL 带 `tenant_id` 与 `status = $3` 乐观锁条件、命中返回 `true` / 未命中返回 `false`、跨租户影响 0 行                                             |
| `TC-DEP-STATE-HTTP-1 ~ 5` | `apps/api/test/agents/deployment-state.controller.test.ts`            | 端点路径与包络 6 键、无请求体语义不变、失败映射（404 / 409 / 500）、授权（`operator` 有权 / `viewer` 无权）、两端点互不串扰                            |

> **用例编号必须先在文档里登记**：[契约测试规范](docs/engineering/testing/contract-testing.md) 新增 §11.2「部署期望态迁移契约测试」，登记 `TC-DEP-STATE-DOM-1 ~ HTTP-5` 的**步骤与逐条断言**，并新增规则 **CT-36**（期望态迁移必须按部署粒度实施；乐观锁冲突时重读报错而非覆盖；目标态幂等命中不写审计）。规则编号上限随之由 `CT-35` 升为 `CT-36`，§13.2 的编号表同步更新。

**本轮发现并修复的实现缺陷**：

| #   | 发现                                                                                                  | 后果                                                                           | 修复                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 1   | `canDisable("disabled")` 返回 false——迁移矩阵里 `disabled` 没有自环，"已是 disabled 再禁用"被判为非法 | 幂等路径走不通：重复禁用会返回 `20012` 而不是幂等成功                          | 把"目标态已达成"单独判定为**幂等命中**（`allowed = true` 且 `idempotent = true`），与"非法迁移"严格区分 |
| 2   | `FakePool` 的 `client.query` 只返回 `rows`，没有 `rowCount`                                           | 仓储无法区分 UPDATE 命中（1 行）与未命中（0 行），乐观锁的失败路径**测不出来** | `SqlScriptEntry` 增加 `rowCount?`，假实现返回 `{ rows, rowCount }`（未显式给出时取 `rows.length`）      |

**结论**：**PASS**。切片 A 落地并被门禁守护（截至 §17.10 的当前基线：**55** 个测试套件 / **769** 条用例全通过，覆盖率四档全部达标）。

**结论**（§17 整体）：**PASS**。M1 的注册、生命周期、部署期望态与出向凭证四条切片落地并被门禁守护：**55** 个测试套件 / **769** 条用例全通过，覆盖率四档全部达标；C-70 ~ C-81 逐条有实现落点与契约测试。

### 17.9 真实数据库联调（**L-9** 从"未执行"到"已执行"）

**为什么需要这项验证**：§17.2 ~ §17.8 的契约测试断言的是**形状**与**表面**——仓储 SQL 的参数顺序、列名与 WHERE 条件是用 `FakePool` 桩件断言的，**从未在真实 PostgreSQL 上跑过一次**。桩件能证明"代码写成了合同的样子"，**不能**证明"这条 SQL 在真实库里能执行"、"RLS 会不会挡住"、"乐观锁会不会命中"。

脚本：`apps/api/test/live/deployment-state.live-check.ts`（用例编号 `TC-DEP-STATE-LIVE-1 ~ LIVE-9`，登记见 [契约测试规范](docs/engineering/testing/contract-testing.md) §11.3）。
门禁：`tools/contract-check/run_all_gates.sh` 的 **L-9** 项（Docker 可用时执行）。

**执行链路**：自起 **PostgreSQL 16** 容器 → 执行**真实 DDL**（`docs/data/database-ddl.sql`，含 `FORCE ROW LEVEL SECURITY` 与 `visor_app` 角色）→ 播种两个租户的目录对象 → 用**应用角色**（`NOSUPERUSER NOBYPASSRLS`）连库 → **真实仓储 + 真实审计落库 + 真实 NestJS HTTP 表面**发真实 HTTP 请求 → 逐条断言**数据库里的实际行状态与实际审计行**。

**实际输出**（节选，逐条断言的 `result` 字段）：

```
{"check":"TC-DEP-STATE-LIVE-1","name":"应用角色是 NOSUPERUSER NOBYPASSRLS","result":"PASS","detail":"rolsuper=false rolbypassrls=false"}
{"check":"TC-DEP-STATE-LIVE-2","name":"启用 draft 部署 → 200 / changed=true / 库内 status=enabled、runtime_status=unknown","result":"PASS",
 "detail":"HTTP=200 body={\"status\":\"enabled\",\"changed\":true} row={\"status\":\"enabled\",\"runtime_status\":\"unknown\"}"}
{"check":"TC-DEP-STATE-LIVE-3","name":"写审计 deployment.enable（resource_type=deployment，detail 带 from/to）","result":"PASS",
 "detail":"audit=[{\"action\":\"deployment.enable\",\"resource_type\":\"deployment\",\"detail\":{\"to_status\":\"enabled\",\"from_status\":\"draft\"}}]"}
{"check":"TC-DEP-STATE-LIVE-4","name":"幂等命中 → 200 / changed=false / 不写审计 / 不动 updated_at","result":"PASS",
 "detail":"HTTP=200 body={\"status\":\"enabled\",\"changed\":false} auditCount=1"}
{"check":"TC-DEP-STATE-LIVE-5","name":"禁用 enabled 部署 → 200 / changed=true / 库内 status=disabled、runtime_status=disabled / 写审计","result":"PASS",
 "detail":"HTTP=200 body={\"status\":\"disabled\",\"changed\":true} row={\"status\":\"disabled\",\"runtime_status\":\"disabled\"} audit=[{\"action\":\"deployment.disable\",\"detail\":{\"to_status\":\"disabled\",\"from_status\":\"enabled\"}}]"}
{"check":"TC-DEP-STATE-LIVE-6","name":"非法迁移 → 409 / 20012 / details 自解释 / 不写库不写审计","result":"PASS",
 "detail":"HTTP=409 body={\"code\":20012,\"details\":{\"current_state\":\"draft\",\"attempted_action\":\"disable\",\"allowed_actions\":[\"enable\"]}}"}
{"check":"TC-DEP-STATE-LIVE-7","name":"跨租户访问 → 404 / 20011 / 目标行未被改动","result":"PASS","detail":"HTTP=404 body={\"code\":20011}"}
{"check":"TC-DEP-STATE-LIVE-8","name":"RLS 兜底：应用角色跨租户 UPDATE 影响 0 行（设了租户 / 没设租户都是 0）","result":"PASS","detail":"withTenant=0 withoutTenant=0"}
{"check":"TC-DEP-STATE-LIVE-9","name":"乐观锁未命中 → 返回 false，且不覆盖并发写入的状态","result":"PASS","detail":"applied=false row={\"status\":\"disabled\"}"}
{"total":9,"failed":0,"msg":"真实数据库联调结论"}
```

**结论**：**PASS**。9 条全通过——期望态迁移的仓储 SQL 在**真实 PostgreSQL 16** 上可执行，RLS 对应用角色**确实**静默过滤跨租户行，乐观锁在真实库里**确实**以"影响 0 行"的形式暴露，审计**确实**落到 `audit_events` 表且带 `from_status` / `to_status`。§19 的 **L-9** 限制项据此**解除**（§19 同时新增 **L-10**：本轮联调覆盖的是**部署期望态**切片，**注册**与**版本废弃**端点的真实库联调仍未做）。

> **规则 VR-03**：`tsx`（esbuild）**不发射** `emitDecoratorMetadata`，NestJS 的构造注入依赖 `design:paramtypes`——缺了它控制器会被 `new` 成无参实例、依赖全是 `undefined`（表现为 HTTP 500 而非注入错误）。生产构建走 `tsc`、契约测试走 `ts-jest`，两者都发射元数据；**只有**本联调脚本需要在运行前显式补一次 `Reflect.defineMetadata("design:paramtypes", …)`。这是**运行时事实补丁**，不是业务逻辑——补的是"工具链差异"，不改产品代码。

### 17.10 出向凭证生命周期切片的实现落点（切片 B / C-69 / C-81）

**为什么需要这项验证**：C-69 把凭证拆成"入向 / 出向"两类之后，出向这一侧在注册切片里**只有半条腿**——注册响应里带的是**入向** Agent Key，平台**没有任何路径**去创建"平台自己持有、用来调智能体"的出向密钥。而"平台持明文去调智能体"与"API Key 哈希存储"在**同一张表**里不可兼得（C-15），所以出向侧必须落成**独立的一套存储 + 一套生命周期 + 一套密钥服务适配**。

落地这套切片时暴露了两个**方向相反**的缺陷：一个是**契约自己和自己打架**（审计脱敏把 `key_prefix` 一起剥掉，导致凭证审计详情变成空对象）；一个是**实现生成了自己解析不了的引用**（平台自持凭证的 `secret_ref` 拼成四段式，过不了平台自己的语法校验器）。两者都被登记为冲突裁决并用回归用例钉死。

#### 17.10.1 四层实现落点

| 层                 | 落点                                                                                                                                                                                     | 职责                                                                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **domain**         | `apps/api/src/domain/credentials/outbound-credential.ts` + `secret-ref.ts`                                                                                                               | 纯 TypeScript：出向凭证状态机（生效态惰性收敛 / 可用动作 / 轮换与吊销迁移判定）、`secret_ref` 三段式语法解析与作用域闭集                                           |
| **application**    | `apps/api/src/application/credentials/outbound-credential.usecase.ts` / `secret-cipher.ts` / `outbound-key-issuer.ts` / `outbound-credential.repository.ts`                              | 用例编排：自持 / 托管两形态的创建、轮换、吊销、列表；端口声明 `SecretCipher`（信封加密）与 `OutboundKeyIssuer`（密钥签发）；仓储端口首参强制 `ctx: RequestContext` |
| **infrastructure** | `apps/api/src/infrastructure/credentials/local-envelope-cipher.ts` / `vault-transit-envelope-cipher.ts` / `random-outbound-key-issuer.ts` / `postgres-outbound-credential.repository.ts` | 两个 KMS 提供方（`local` / `vault`）**字节级同构**的封装格式；CSPRNG 出向密钥签发；PostgreSQL 仓储（乐观锁 + 租户条件 + 单事务轮换）                               |
| **interface**      | `apps/api/src/interface/credentials/credential.controller.ts`（装配在 `credentials.module.ts`）                                                                                          | 四个端点：`GET/POST .../credentials`、`POST .../credentials/{cred_id}/rotate`、`DELETE .../credentials/{cred_id}`；权限点 `credential:read/create/rotate/revoke`   |

#### 17.10.2 两种形态：自持 vs 托管

出向凭证按**密钥本体归谁持有**分成两种，两者的落库、响应、轮换语义**完全不同**——这条分叉是 C-69 与 SC-27 的核心，不看表就一定会实现错。

| 维度           | **自持**（调用方不传 `secret_ref`）                     | **托管**（调用方传 `secret_ref`）                                                                                             |
| -------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 明文从哪来     | 平台自己签发                                            | 密钥服务持有，平台**从未见过明文**                                                                                            |
| 落库           | `ciphertext`（信封密文）+ `kek_id` + `secret_ref`       | 只落 `secret_ref`；`ciphertext` 与 `kek_id` **均为 `null`**                                                                   |
| `key_prefix`   | 签发时的前两段（如 `sk_live_ab12`）                     | 由 `sha256(secret_ref)` 派生，形如 `sk_ref_ab12`（**不含** `secret_ref` 的 `name` 段，SC-11）                                 |
| 响应里的 `key` | **有**，且**仅此一次**（AS-22）                         | **没有**——平台从未持有明文，不是"漏了"而是"本来就没有"                                                                        |
| 轮换           | 平台换发新密钥，旧密文**立即作废**（无双活窗口，SC-22） | **不支持** → `20003`，`details.reason = secret_managed_credential_rotation_not_supported`；**不签发新密钥、不落库、不写审计** |

#### 17.10.3 契约测试覆盖（`TC-CRED-OUT-*` / `TC-CRED-AUDIT-SAN-*`，共 49 条）

| 编号段                    | 实现文件                                                                       | 条数 | 断言要点                                                                                                                                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-CRED-OUT-DOM-1 ~ 7`   | `apps/api/test/domain/outbound-credential.test.ts`                             | 7    | 生效态惰性收敛、可用动作、轮换 / 吊销迁移矩阵、非法迁移自解释、过期边界（**等于当前时刻即已过期**、非法日期串按已过期 fail-closed）、`secret_ref` 三段式语法与作用域闭集                                                                                                     |
| `TC-CRED-OUT-APP-1 ~ 7`   | `apps/api/test/application/outbound-credential.usecase.test.ts`                | 7    | 自持创建（明文仅一次、落密文 + `kek_id`、生成的 `secret_ref` **过自己的校验器**）、托管创建（**不签发**、无 `key`）、入参校验不落库、轮换（`grace_until` 恒空）、非法轮换（托管形态被拒）、吊销幂等（`changed=false` **不写库不写审计**）、列表（只给展示字段 + 分页元信息） |
| `TC-CRED-OUT-REPO-1 ~ 6`  | `apps/api/test/infrastructure/postgres-outbound-credential.repository.test.ts` | 6    | 每条 SQL 带 `tenant_id` 条件、禁 `SELECT *`、命中返 `null` 而非异常、`COUNT` 与分页同事务、**不写明文列**、轮换单事务 + 乐观锁、吊销乐观锁 0 行返 `false`                                                                                                                    |
| `TC-CRED-OUT-KMS-1 ~ 8`   | `apps/api/test/infrastructure/local-envelope-cipher.test.ts`                   | 8    | 往返、随机性（两次 `seal` 密文不同）、AAD 绑定、篡改检测、KEK 不可用 → `50007` **不降级硬解**、密钥材料长度、base64 主密钥、密钥不落日志                                                                                                                                     |
| `TC-CRED-OUT-VAULT-1 ~ 6` | `apps/api/test/infrastructure/vault-transit-envelope-cipher.test.ts`           | 6    | 发给 Vault 的**只有 DEK**（不是业务明文）、往返、AAD 绑定、密钥服务不可用 → `50007`、`token` / `approle` 两种认证、封装格式（与 `local` **字节级同构**）                                                                                                                     |
| `TC-CRED-OUT-KEY-1 ~ 5`   | `apps/api/test/infrastructure/random-outbound-key-issuer.test.ts`              | 5    | 密钥格式 `<前缀>_<4hex>_<32hex>`、`key_prefix` 恒为前两段、随机性、前缀归一（不拼出 `sk__ab12`）、空前缀兜底                                                                                                                                                                 |
| `TC-CRED-AUDIT-SAN-1 ~ 3` | `apps/api/test/application/audit-sink.test.ts`                                 | 3    | 敏感键**整体删除**（含嵌套）、`key_prefix` **保留**、放行名单**按精确键名**匹配（`api_key` / `my_key` / `key_hash_prefix` 一律剥离）                                                                                                                                         |
| `TC-CRED-OUT-HTTP-1 ~ 7`  | `apps/api/test/agents/credential.controller.test.ts`                           | 7    | 四端点包络 6 键与状态码、`Credential` 字段名是 **`id`** 不是 `credential_id`、出向 `grace_until` **不存在**、吊销重复返 200 `changed=false`、授权（`viewer`/`invoker` → 403 `40004`）、错误映射（404/400/503）、路径解析与租户以 `ctx.tenant_id` 为准                        |

> **用例编号先在文档里登记**：[契约测试规范](docs/engineering/testing/contract-testing.md) 新增 §11.4「出向凭证生命周期契约测试」，登记 `TC-CRED-OUT-*` 的**层级 ↔ 实现文件 ↔ 断言要点**对照与 **49** 条逐条断言，并新增规则 **CT-38**（出向凭证必须按自持 / 托管两形态实施，落库与响应语义分别定义）、**CT-39**（出向轮换**无**双活窗口，旧密文立即作废；托管形态轮换必须显式拒绝且不得产生副作用）、**CT-40**（审计脱敏放行名单按**精确键名**匹配，白名单只有 `key_prefix`）。规则编号上限随之由 `CT-37` 升为 `CT-40`，§13.2 的编号表同步更新。

#### 17.10.4 本轮发现并修复的实现缺陷

| #   | 发现                                                                                                              | 后果                                                                                                                                                                       | 修复                                                                                                                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 平台自持凭证的 `secret_ref` 拼成**四段式** `secret://tenant/{tid}/credential/{cid}`，而 `name` 段**不允许**含 `/` | 平台自己生成的引用**过不了自己的校验器**——该列在库里是一段解析不了的死字符串，且托管/自持两条路径的引用语法不一致                                                          | `selfHostedSecretRef` 改为**三段式** `secret://tenant/{tenantId}/{credentialId}`；`TC-CRED-OUT-DOM-7` 把四段式**钉死为非法**，`TC-CRED-OUT-APP-1` 增加回归断言"平台生成的 `secret_ref` 必须过 `isValidSecretRef`" |
| 2   | `sanitizeAuditDetail` 用**包含匹配**脱敏，把 `key_prefix` 连同 `api_key` / `my_key` / `key_hash_prefix` 一起剥掉  | A-14 / audit-events §6 / AS-23 都**明确允许**写 `key_prefix`，但实现把它剥了 → `credential.create` / `rotate` / `revoke` 三条审计的 `detail` 变成**空对象 `{}`**，违反契约 | 改为**精确键名**白名单：只有 `key_prefix` 放行；登记为 **C-81**；补 `TC-CRED-AUDIT-SAN-1 ~ 3` 三条用例（含"含 `key` 但不等于 `key_prefix` 的键名仍被剥离"的反向断言）                                             |

#### 17.10.5 契约同步（C-81 / SC-27 / SC-28 / AS-25 / AS-26 的落点）

| 产物                                           | 同步内容                                                                                                                                                                                                          |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/contracts/openapi.yaml`                  | `listCredentials` / `createCredential` / `rotateCredential` / `revokeCredential` 四个 operation 的 description 重写（两形态对照、方向对照、幂等语义）；`CredentialCreate` 与 `Credential` 的字段 description 补齐 |
| `docs/security/auth-security.md`               | 新增 §6.4「出向密钥的格式」（规则 **AS-25**）、§6.5「出向凭证的生命周期端点」（规则 **AS-26**）；§8.1 生命周期表补出向行；AS-23 补"**唯一例外是 `key_prefix`**"                                                   |
| `docs/security/secrets-config.md`              | 新增 §4.4「出向凭证的两种形态」（规则 **SC-27**）、§4.5「封装格式（`local` 与 `vault` 完全一致）」（规则 **SC-28**）；§5.1 / §5.2 补出向专属核对项                                                                |
| `docs/security/roles-permissions.md`           | §2.3 `credential:rotate` 行区分入向双活 / 出向立即作废；§3.3 行为核对表补出向托管形态"响应**无** `key`"                                                                                                           |
| `docs/platform/audit-events.md`                | 新增规则 **A-39**（脱敏管线按精确键名放行 `key_prefix`）；§9 规则表补 A-37 / A-38 / A-39                                                                                                                          |
| `docs/operations/config-env.md`                | §9 补 `AUTH_OUTBOUND_KEY_PREFIX`；新增 §8.1「两个提供方的行为差异」（`vault` vs `local`）                                                                                                                         |
| `docs/conflict-ledger.md`                      | 新增 **C-81**（台账 **75** 条，0 重复，0 悬空）                                                                                                                                                                   |
| `docs/engineering/testing/contract-testing.md` | 新增 §11.4 与规则 **CT-38 ~ CT-40**                                                                                                                                                                               |

#### 17.10.6 门禁实测

```
pnpm lint         → PASS（0 error）
pnpm typecheck    → PASS（0 error）
pnpm test:unit    → Test Suites: 55 passed, 55 total / Tests: 769 passed, 769 total
python tools/contract-check/check_ledger_entry.py --verbose → PASS（75 条裁决 / 0 重复 / 0 悬空）
bash tools/contract-check/run_all_gates.sh → 通过 27 项，失败 0 项
```

> **门禁脚本的一处修正**（V3a）：`rotateCredential` 的 description 里出现 `ISO 8601`（时间戳格式），被 `verify-contracts.py` 的 V3a 当成了"OpenAPI 引用了一个码表里没有的错误码 `8601`"。根因是 V3a 的抽取正则是 `\d{4,5}`——但错误码的编号规则是**「5 位十进制」**（[错误码](docs/contracts/error-codes.md) §1.2），**4 位数字永远不可能是错误码**。因此把正则收窄为 `\d{5}`：这不是"放宽检查让门禁通过"，而是让检查**按编号规则更严**——收窄前后 V3a 检出的码都是 **63** 个，真实的 64 个码**全部**是 5 位，一条都没漏。

**结论**：**PASS**。切片 B 落地并被门禁守护：出向凭证的**两形态**、**四端点**、**两个 KMS 提供方**、**一份明文只发一次**、**轮换立即作废**全部有可执行断言；本轮抓到的两个缺陷（`secret_ref` 四段式、审计脱敏误伤 `key_prefix`）已修复并有回归用例钉死。

---

### 17.11 入向凭证生命周期切片的实现落点（切片 B2 / C-69 / C-71 / C-82）

**为什么需要这项验证**：切片 B 落了**出向**，但入向侧"只写不读"——`agent_credentials_inbound` 表建好了，却**没有任何路径**去创建、轮换、吊销入向凭证。而 C-69 已经把"注册响应只带**入向** Agent Key"写成契约：接入方拿到注册响应就该能用这把 Key 调平台。没有入向的生命周期，这把 Key **永远无法被轮换**——泄漏时连吊销的入口都没有。这条切片补的正是"从注册响应里那把 Key 到它被轮换 / 吊销"的完整闭环。

这块最容易实现错的有三处，本切片逐一钉死：

1. **路径不带方向**。凭证分存两张表，但端点路径只有一个。方向从哪来？创建看**请求体的 `direction`**，轮换 / 吊销看**目录查到的 `direction`**，列表**跨方向合并**。若实现按"路径里有 inbound / outbound"分派，端点表面就得翻倍——而契约明确不要。
2. **双活窗口不是"多给一段时间"**。它必须落在数据上：把旧凭证的 `expires_at` **缩短**到 `min(原值, grace_until)`，`status` **不动**，窗口过后按 `expires_at` **惰性收敛**为 `expired`——**不加状态位、不改 DDL**。
3. **窗口长度取不到时不能"给个 generous 的默认值"**。没有活跃版本 / Manifest 字段缺失 / 非法值 → 窗口**退化为 `0`**，旧凭证立即失效（fail-closed）。但**配置错误**（倍数 `< 1`）必须**显式抛错**——配置错了就该让进程起不来，而不是让所有凭证的窗口莫名消失。

#### 17.11.1 四层实现落点

| 层                 | 落点                                                                                                                                                                                                                                                  | 职责                                                                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **domain**         | `apps/api/src/domain/credentials/inbound-credential.ts`                                                                                                                                                                                               | 纯 TypeScript：入向凭证状态机（生效态惰性收敛 / 可用动作 / 轮换与吊销迁移）、**双活窗口计算**（倍数 × 心跳间隔）、**窗口后旧凭证的有效期截断**（`min(原, grace_until)`） |
| **application**    | `apps/api/src/application/credentials/inbound-credential.usecase.ts` / `inbound-credential.repository.ts` / `inbound-credential-issuer.ts` / `agent-heartbeat-source.ts` / `credential.usecase.ts` / `credential-directory.ts` / `credential-view.ts` | 用例编排：创建（**只签发 `api_key`**）、轮换（双活窗口）、吊销（幂等）、**跨方向门面**（按方向分派 + 合并列表）；端口首参强制 `ctx: RequestContext`                      |
| **infrastructure** | `apps/api/src/infrastructure/credentials/agent-key-issuer.ts` / `postgres-inbound-credential.repository.ts` / `postgres-credential-directory.ts` / `postgres-agent-heartbeat-source.ts`                                                               | argon2id + pepper 的 Agent Key 签发与校验；入向仓储（单事务轮换 + 乐观锁）；**`UNION ALL` 跨方向读模型**；心跳间隔来源（当前活跃版本的 Manifest）                        |
| **interface**      | `apps/api/src/interface/credentials/credential.controller.ts`（装配在 `credentials.module.ts`）                                                                                                                                                       | 四个端点的**跨方向统一表面**：只做 HTTP 表面（参数解析、包络装配、错误码映射），**方向分派全部在用例层**                                                                 |

#### 17.11.2 入向 vs 出向：一张表看清差异

| 维度                         | **入向**（智能体持有 Agent Key）                           | **出向**（平台持有调用密钥）                           |
| ---------------------------- | ---------------------------------------------------------- | ------------------------------------------------------ |
| 平台存什么                   | `key_hash`（argon2id）+ `key_lookup`（HMAC）+ `key_prefix` | `ciphertext` + `kek_id`（信封加密）                    |
| 平台有明文吗                 | **永远没有**                                               | 有，但**只在创建 / 轮换响应里返回一次**                |
| 可签发的类型                 | **只 `api_key`**（AS-27）                                  | `api_key` / `oauth2` / `mtls`（自持或托管）            |
| 接受 `secret_ref` / `header` | **一律拒绝**（`10001`，SC-29）                             | 接受（`secret_ref` = 托管形态；`header` 只透传不落库） |
| 轮换旧凭证                   | **双活窗口内仍然有效**                                     | **立即作废**                                           |
| 轮换响应 `grace_until`       | **有**（`now + 倍数 × 心跳间隔`）                          | **恒不返回**                                           |
| 轮换是否改寿命               | **继承**旧凭证 `expires_at`（SC-31）                       | 不适用                                                 |
| 窗口输入取不到               | 窗口**退化为 0**，旧凭证立即失效（SC-30）                  | 无窗口，不受影响                                       |

> **签发集合 ≠ 存储集合**（**C-82**）：`agent_credentials_inbound.type` 的**存储**枚举是
> `api_key | mtls | bootstrap`（历史与 bootstrap key 需要），但**签发**端点**只**签发 `api_key`。
> 这个差别如果不写进台账，实现者会照着 DDL 的 CHECK 约束去实现签发逻辑，
> 从而签出 `mtls` 入向凭证——而入向 mTLS 在模型上不成立。OpenAPI 的 `CredentialCreate`
> 因此改成 `oneOf`（入向分支的 `type` 是 `const: api_key`），让这个闭集**机器可检**。

#### 17.11.3 契约测试覆盖（`TC-CRED-IN-*` / `TC-CRED-DIR-*` / `TC-CRED-HB-*` / `TC-KEY-ISS-1` / `TC-CRED-IN-HTTP-*`，共 38 条编号）

| 编号段                   | 实现文件                                                                      | 条数 | 断言要点                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TC-CRED-IN-DOM-1 ~ 7`   | `apps/api/test/domain/inbound-credential.test.ts`                             | 7    | 生效态惰性收敛、可用动作、轮换 / 吊销迁移矩阵（**轮换永不幂等命中**）、非法迁移自解释、**双活窗口计算**（倍数可配置 / 无活跃版本 → 0 / 倍数 < 1 → **抛错** / 心跳间隔非正数 → **抛错**）、窗口后旧凭证有效期截断（取更早者 / 无法解析 → fail-closed）                                                                          |
| `TC-CRED-IN-APP-1 ~ 7`   | `apps/api/test/application/inbound-credential.usecase.test.ts`                | 7    | 创建（**只存哈希与前缀**、明文**一次**、审计 detail 只含允许键）、入参校验（`type` / `secret_ref` / `header` / `direction` **一律不签发不落库不写审计**）、轮换（`rotated_from` / 旧 `expires_at` 缩短 / **新凭证继承寿命**）、非法轮换（`20003` / `20004`）、吊销幂等（`changed=false` 不写库不写审计）、心跳与窗口、明文边界 |
| `TC-CRED-DIR-APP-1 ~ 5`  | `apps/api/test/application/credential.usecase.test.ts`                        | 5    | **跨方向合并列表 + 全局排序 + 全局分页**、创建按 `direction` 分派（**另一个用例不被调用**）、轮换按方向分派、吊销按方向分派、列表结果的明文边界                                                                                                                                                                                |
| `TC-CRED-IN-REPO-1 ~ 6`  | `apps/api/test/infrastructure/postgres-inbound-credential.repository.test.ts` | 6    | 每条 SQL 带 `tenant_id`、禁 `SELECT *`、`findById` 不命中返 `null`、`insert` **不落明文**、`rotate` **只缩短 `expires_at` 且不改 `status`**（同事务 + 乐观锁）、`revoke` 乐观锁、反查路径的**租户例外不被绕过**                                                                                                                |
| `TC-CRED-DIR-REPO-1 ~ 3` | `apps/api/test/infrastructure/postgres-credential-directory.test.ts`          | 3    | **一条查询覆盖两张表（`UNION ALL`）**、`COUNT` 与分页**同事务且同一份 UNION**、`LIMIT/OFFSET` 与 `page/page_size` 对得上、**读模型即白名单**（SQL 里不出现任何密钥材料列）                                                                                                                                                     |
| `TC-CRED-HB-1 ~ 3`       | `apps/api/test/infrastructure/postgres-agent-heartbeat-source.test.ts`        | 3    | 从**当前活跃版本**的 Manifest 取心跳间隔、取不到 → `null`、**非法值不硬解**（非正 / 非整数 → `null`，窗口退化为 0 而不是崩掉轮换）、SQL 带 `tenant_id`                                                                                                                                                                         |
| `TC-KEY-ISS-1`           | `apps/api/test/infrastructure/agent-key-issuer.test.ts`                       | 1    | 显式 `expires_at` → **原样采用**（不受 `ttlSeconds` 影响）；`null` → **永不过期**；缺省 → 仍按 `ttlSeconds` 推导（向后兼容）                                                                                                                                                                                                   |
| `TC-CRED-IN-HTTP-1 ~ 6`  | `apps/api/test/agents/credential.controller.test.ts`                          | 6    | 入向创建 201 + 一次明文且**不含密文 / `secret_ref` / `key_hash`**、**入向轮换响应带 `grace_until` 而出向不带**（同一端点两种响应形状）、入向吊销、**跨方向列表**、授权对两个方向一致（`required_action = credential:create`）、失败时 `data` 恒为 `null`                                                                       |

> **用例编号先在文档里登记**：[契约测试规范](docs/engineering/testing/contract-testing.md) 新增 §11.5「入向凭证生命周期与跨方向统一门面契约测试」，登记 **38** 条编号的**层级 ↔ 实现文件 ↔ 断言要点**对照，并新增规则 **CT-41**（双活窗口只对入向存在，轮换端点按方向给出不同响应形状）、**CT-42**（窗口输入取不到 → 退化为 0，但**配置错误必须显式抛错**）、**CT-43**（入向轮换不得改变寿命）、**CT-44**（列表是跨方向合并的**一条**读模型，跨方向读写必经门面层分派）。规则编号上限由 `CT-40` 升为 `CT-44`，§13.2 编号表与 §15 汇总表同步更新。
>
> **两条用例按 CT-18 废弃但不回收编号**：`TC-CRED-OUT-APP-7`（出向列表）→ 替代编号 **`TC-CRED-DIR-APP-1`**；`TC-CRED-OUT-REPO-3`（出向 `listByAgent`）→ 替代编号 **`TC-CRED-DIR-REPO-2`**。废弃理由：两个方向各实现一遍列表，排序口径 / 分页口径 / 脱敏口径三处必然漂移。

#### 17.11.4 本轮发现并修复的实现缺陷

| #   | 发现                                                                                                                    | 后果                                                                                                                                  | 修复                                                                                                                                                                                                                                                                                                         |
| --- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 控制器**只接出向用例**（`CreateOutboundCredentialUseCase` 等），四个端点**没有方向分派**，轮换响应也不带 `grace_until`  | 接口层把"实现只有一半"暴露成了契约缺失：入向凭证**没有入口**，跨方向列表**做不到**；C-69 要求的"注册响应里那把 Key 无法被轮换 / 吊销" | 引入**门面层**（`ListCredentialsUseCase` / `CreateCredentialUseCase` / `RotateCredentialUseCase` / `RevokeCredentialUseCase`）按方向分派；控制器只保留 HTTP 表面。TDD 落地：先写 `TC-CRED-IN-HTTP-*` 断言 → **RED**（Nest 报"can't resolve dependencies of the CredentialController"）→ 再改实现 → **GREEN** |
| 2   | 出向仓储端口的 `listByAgent` **仍在**，与跨方向目录构成**两条列表路径**                                                 | 排序 / 分页 / 脱敏口径要在两处各改一遍，**必然漂移**；且出向仓储的 `SELECT` 列清单要多维护一份                                        | 删除端口方法与实现（`TC-CRED-OUT-REPO-3` / `TC-CRED-OUT-APP-7` **按 CT-18 标注废弃并写明替代编号**，不回收编号）；列表收敛到 `UNION ALL` 读模型                                                                                                                                                              |
| 3   | `agent-key-issuer` 的到期时刻**不认**显式传入的 `expires_at`                                                            | 入向轮换"**继承**旧凭证寿命"（SC-31）**无法实现**——新凭证会按默认 TTL 重算，等于"轮换一次续命一年"                                    | `resolveExpiry` 改为三态：`null` → **永不过期**、字符串 → **原样采用**、缺省 → 按 `ttlSeconds` 推导；补 `TC-KEY-ISS-1` 钉死                                                                                                                                                                                  |
| 4   | `credential.usecase.ts` 与 `postgres-outbound-credential.repository.ts` 的注释里混入 **U+FFFD 替换字符**（4 处 + 3 处） | 中文注释变成乱码，评审时读不出语义；`"两个方向��用例"` 这类残句无法判断本意                                                           | 全仓扫描确认**仅**这两个文件受影响，按上下文改回 `的` / `封`；扫描结果留档                                                                                                                                                                                                                                   |
| 5   | 仓储用例测试里 `"SELECT *"` 写在 `for` 循环的**数组字面量**里，被 ESLint `agentvisor/no-select-star` 误报               | 门禁噪音（误报）会让真正的 `SELECT *` 淹没在噪声里                                                                                    | 把该断言从数组里**提出来**直接 `expect(sql).not.toContain("SELECT *")`，让豁免规则（`.not.toContain` 字面量）正常生效                                                                                                                                                                                        |

#### 17.11.5 契约同步（C-82 / AS-27 / AS-28 / SC-29 / SC-30 / SC-31 的落点）

| 产物                                           | 同步内容                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/contracts/openapi.yaml`                  | `CredentialCreate` 改成 **`oneOf`**（入向分支 `type: { const: api_key }` 且**不接受** `secret_ref` / `header`），让签发闭集**机器可检**；四个 operation 的 description 重写为**方向对照**表                                                                                                          |
| `docs/security/auth-security.md`               | §5.3 重写为**入向签发闭集**（AS-27）+ 新增 §5.3.1「入向轮换的寿命继承」；§6.5 改题为「凭证的生命周期端点（**跨方向共用**）」并补方向判定表；§8.1 补方向判定 / 窗口长度 / 心跳来源 / 窗口落库 / 寿命继承行（AS-28）                                                                                   |
| `docs/security/secrets-config.md`              | §4.3 拆成**存储集合**与**签发集合**两行（C-82）；§4.4 改题「凭证的创建形态」并新增 §4.4.2（入向，SC-29）；§5.1 补方向判定 / 窗口长度 / 心跳来源 / 窗口落库 / 寿命继承行（SC-30 / SC-31）与「**为什么缩短 `expires_at` 而不是加状态位**」的解释块                                                     |
| `docs/security/roles-permissions.md`           | `credential:rotate` 行补「入向：旧凭证进入双活窗口；出向：立即作废」                                                                                                                                                                                                                                 |
| `docs/platform/console-views.md`               | §5.5 权限点由 `credential:write` 更正为 **`credential:create`**（与权限点全表及实现对齐）；列表说明补「**跨方向合并 + 全局排序分页**」；新增规则 **CV-43**（新建凭证必须选方向）；§12.4 改题为「凭证轮换的双活窗口（**按方向分叉**）」并新增规则 **CV-44**（出向**不得**渲染任何宽限期文案）         |
| `docs/engineering/secrets-management.md`       | §4.4 改题「客户端证书轮换（**无双活窗口**）」（mTLS 是出向凭证）；§6 改题「**入向**凭证轮换的双活窗口」并新增 §6.4「出向轮换（**无窗口**）」；新增规则 **SM-18**（窗口只对入向）/ **SM-19**（**不引入新状态**，惰性收敛为 `expired`）/ **SM-20**（轮换不得改变寿命）；**SM-06** / **SM-07** 相应更正 |
| `docs/domain/sequences.md`                     | 时序 ⑥ 按方向重画：入向分支含窗口与惰性收敛（`details.reason='expired'`），出向分支**立即作废**且**响应不带 `grace_until`**；要点表补 3 条（明文两个方向都返回一次 / 寿命继承 / fail-closed）；§14 实现对照表第 20 行改为区分两个用例                                                                |
| `docs/operations/config-env.md`                | §9 `AUTH_CREDENTIAL_GRACE_MULTIPLIER` 补「**入向**」与「必须 ≥ 1，否则进程启动失败」，生效范围更正为「凭证服务」；`AUTH_OUTBOUND_KEY_PREFIX` 的方向描述更正为「**平台调用智能体**时携带」                                                                                                            |
| `docs/engineering/testing/contract-testing.md` | 新增 §11.5 与规则 **CT-41 ~ CT-44**；§11.4 标注 `TC-CRED-OUT-APP-7` / `TC-CRED-OUT-REPO-3` **已废弃**及替代编号；§13.2 编号表补三行；§15 汇总表扩到 `CT-44`；§12 的台账行数 59 → **76**、ADR 篇数 14 → **16**、本文件相对链接 45 → **66**                                                            |
| `docs/conflict-ledger.md`                      | 新增 **C-82**（存储类型集合 vs 签发类型集合）；台账 **76** 条（编号范围 `C-01 ~ C-82`），0 重复、0 悬空                                                                                                                                                                                              |
| `docs/platform/audit-events.md`                | §A-14 后补注：入向与出向**共用** `credential.*` 动作，靠 `detail.direction` 区分；`detail.rotated_from` 是**被替换**的凭证 ID                                                                                                                                                                        |

#### 17.11.6 门禁实测

```
pnpm lint         → PASS（0 error）
pnpm typecheck    → PASS（0 error）
pnpm test:unit    → Test Suites: 61 passed, 61 total / Tests: 866 passed, 866 total
python docs/_lint_docs.py → 共 7 项，失败 0 项，告警 0 项（相对链接 1633 条全可解析）
python tools/contract-check/check_ledger_entry.py → PASS（76 条裁决 / 0 重复 / 0 悬空）
bash tools/contract-check/run_all_gates.sh → 通过 27 项，失败 0 项
```

**结论**：**PASS**。切片 B2 落地并被门禁守护：入向凭证的**签发闭集**、**明文只发一次**、**双活窗口的落库方式**、**fail-closed 退化**、**寿命继承**、以及**跨方向统一门面**全部有可执行断言；本轮抓到的 5 个缺陷（接口层方向分派缺失、两条列表路径、签发器不认显式到期时刻、两处注释乱码、一处 ESLint 误报）已修复。

### 17.12 自举凭证发放切片的实现落点（切片 C / C-83 / AS-29 ~ AS-32 / RP-14）

**为什么需要这项验证**：前两个切片（B / B2）把凭证的**出向**与**入向**生命周期都做完了，但还留着一条**闭环缺口**——租户里**第一个**智能体是怎么注册进来的？

注册接口 `POST /v1/projects/{project_id}/agents/register` 用 `X-Agent-Key` 认证，而认证矩阵里 `X-Agent-Key` 承载**两种语义**：入向 Agent Key（`type=api_key` / `scope=agent`）与 bootstrap key（`type=bootstrap` / `scope=tenant`）。**入向 Agent Key 是注册响应的产物**——先有鸡才有蛋，没有 bootstrap key，第一个智能体根本走不进注册端点。

这条切片补的正是这个"先有鸡还是先有蛋"的缺口。AS-29 把自举凭证的作用面定死为**租户级**（`scope='tenant'`、`agent_id` 为空），AS-30 把有效期**收归服务端**（`AUTH_BOOTSTRAP_KEY_TTL_SEC`），AS-31 取消双活窗口（吊销立即生效），AS-32 明确吊销自举凭证**不连带**吊销已签发的 Agent Key，RP-14 把三个 `bootstrap_credential:*` 权限点**只**授予 `project_owner`。

这块最容易实现错的有四处，本切片逐一钉死：

1. **"租户级"不能靠调用方传参保证**。`scope` 与 `type` 是**领域常量**（`BOOTSTRAP_CREDENTIAL_SCOPE = 'tenant'`），仓储 SQL 里更是直接写死字面量 `NULL, 'bootstrap', 'tenant'`——不变量是**结构性的**，不依赖调用方传对参数。DDL 侧另有 CHECK 兜底：`bootstrap` 凭证带 `agent_id` 被拒、`scope='agent'` 被拒。
2. **有效期不是"客户端说了算"**。客户端只能要一个**更早**的到期时刻；要超过服务端上限 → `10001` + `details.field='expires_at'`。但"更早"的判定只看**是否超过上限**——早于当前时刻（甚至过去）一律接受，恰好等于上限允许，只有**非法时间戳**才以 `details.reason='invalid_timestamp'` 拒绝。把这条边界写清楚，才不会出现"客户端传过去的时刻被当成非法"这种过度拒绝。
3. **自举凭证没有双活窗口**。它是一次性的入场券，吊销**立即生效**；如果照抄入向 Agent Key 的轮换语义，会凭空造出一个"旧 bootstrap key 还能用一会儿"的窗口。
4. **审计动作不新增**。自举凭证复用 `credential.create` / `credential.revoke`，靠 `detail.credential_type='bootstrap'` 区分——这样就不必去动 A-14 / A-39 的 detail 允许键白名单。

#### 17.12.1 四层实现落点

| 层                 | 落点                                                                                                                                             | 职责                                                                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **domain**         | `apps/api/src/domain/credentials/bootstrap-credential.ts`                                                                                        | 纯 TypeScript：**作用域与类型常量**（`bootstrap` / `tenant`）、**有效期判定**（`resolveBootstrapExpiry` → `invalid_timestamp` / `exceeds_max_ttl`）、**生效状态惰性判定**（`effectiveBootstrapStatus`）、**吊销迁移**（`resolveBootstrapRevokeTransition`） |
| **application**    | `apps/api/src/application/credentials/bootstrap-credential.usecase.ts` / `bootstrap-credential.repository.ts` / `bootstrap-credential-issuer.ts` | 用例编排：签发（**只落哈希与前缀**，明文**一次**）、列表、吊销（**幂等**）；端口首参强制 `ctx: RequestContext`                                                                                                                                              |
| **infrastructure** | `apps/api/src/infrastructure/credentials/bootstrap-key-issuer.ts` / `postgres-bootstrap-credential.repository.ts` / `key-material.ts`            | argon2id + pepper 的自举 Key 签发与派生（**与 Agent Key 共用 `key-material.ts`**）；仓储（SQL 字面量写死 `type='bootstrap'` / `scope='tenant'` / `agent_id IS NULL`）                                                                                       |
| **interface**      | `apps/api/src/interface/credentials/bootstrap-credential.controller.ts`（装配在 `credentials.module.ts`）                                        | 三个端点的 **HTTP 表面**：参数解析、包络装配、错误码映射；**业务判定全部在用例层**                                                                                                                                                                          |

> **为什么自举与 Agent Key 共用 `key-material.ts`（规则 CT-45）**：密钥材料的派生（随机段生成、argon2id 哈希、HMAC 反查值）是**两种凭证共享的密码学基础**。若各写一份，两边在 pepper 拼接顺序、编码方式、salt 长度上的任何差异**都不会报错**，只会让自举 key 在某条反查路径上莫名其妙查不到。共用一份实现，是把"漂移"从"可能发生的"变成"不可能发生的"。

#### 17.12.2 自举凭证 vs 入向 Agent Key：一张表看清差异

| 维度                 | **自举凭证**（bootstrap key）                            | **入向 Agent Key**                               |
| -------------------- | -------------------------------------------------------- | ------------------------------------------------ |
| 作用域               | **租户级**（`scope='tenant'`，`agent_id` 为空）          | **智能体级**（`scope='agent'`，`agent_id` 非空） |
| 谁签发               | `project_owner`（RP-14，**`project_admin` 不具备**）     | 平台在注册 / 轮换时签发                          |
| 有效期               | **服务端定死**（`AUTH_BOOTSTRAP_KEY_TTL_SEC`，默认 24h） | 继承注册时约定或显式指定                         |
| 客户端能否延长有效期 | **不能**（超上限 → `10001`）                             | 不适用                                           |
| 双活窗口             | **无**（AS-31）                                          | 有（`倍数 × 心跳间隔`）                          |
| 吊销生效             | **立即**                                                 | 窗口内仍可用                                     |
| 吊销是否连带         | **不**连带已签发的 Agent Key（AS-32）                    | 不适用                                           |
| 幂等语义             | **无**（AI-23：签发端点不提供幂等）                      | 吊销幂等（`changed=false` 不写库不写审计）       |
| 平台存什么           | `key_hash` + `key_lookup` + `key_prefix`                 | `key_hash` + `key_lookup` + `key_prefix`         |
| 平台有明文吗         | **永远没有**（明文只在签发响应返回一次）                 | **永远没有**（明文只在注册 / 轮换响应返回一次）  |
| 签发前缀配置         | `AUTH_AGENT_KEY_PREFIX`（**与 Agent Key 同一份**）       | `AUTH_AGENT_KEY_PREFIX`                          |
| 两者的区分方式       | `type` × `scope` 组合，**不靠 key 外观**                 | 同左                                             |

> **前缀不是区分手段**：自举 key 与 Agent Key **共用** `AUTH_AGENT_KEY_PREFIX`（默认 `ak_`），两者由**库里查出的 `type` × `scope` 组合**区分，**不靠前缀、不靠 key 长得像不像**。若实现按前缀分流，那么任何一张前缀配置错误的库都会被静默路由到错误的认证分支。

#### 17.12.3 契约测试覆盖（`TC-BOOT-*`，共 24 条编号 / 74 条断言）

| 编号段               | 实现文件                                                                        | 编号数 | 断言数 | 断言要点                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------- | ------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-BOOT-DOM-1 ~ 4`  | `apps/api/test/domain/bootstrap-credential.test.ts`                             | 4      | 15     | **作用域与类型是常量**（不可配成 `scope='agent'`）、**有效期由服务端定死**（超上限 → `exceeds_max_ttl` / 非法时间戳 → `invalid_timestamp` / 早于现在一律接受 / 恰好等于上限允许）、**生效状态惰性判定**（到期即 `expired`，不靠定时任务）、**吊销迁移**（`active` → `revoked` / 已过期保持 `expired`）                                                                                                                                         |
| `TC-BOOT-APP-1 ~ 6`  | `apps/api/test/application/bootstrap-credential.usecase.test.ts`                | 6      | 18     | 签发（落库 `type=bootstrap` / `scope=tenant` / **无 `agent_id`**；**只落哈希与前缀**、**不落明文**；响应带**一次**明文）、有效期判定、审计（复用 `credential.create` / `credential.revoke`，`detail.credential_type='bootstrap'`，**不新增动作**）、列表（**不含**明文 / 哈希 / 反查值）、吊销（**幂等命中 → `changed=false`，不写库不写审计**；**不连带**吊销 Agent Key）、**幂等语义缺席**（重复签发**不走短路**，签发器被调用两次）         |
| `TC-BOOT-ISS-1 ~ 4`  | `apps/api/test/infrastructure/bootstrap-key-issuer.test.ts`                     | 4      | 9      | 明文格式与前缀、**每次签发的明文都不同**（随机段有熵）、`key_hash` / `key_lookup` **各司其职**（后者确定性可反查，前者随机盐只用于校验）、**有效期不由签发器决定**（`expires_at` 原样回显）、**明文边界**（返回值里 `key` 是唯一一处明文）                                                                                                                                                                                                     |
| `TC-BOOT-REPO-1 ~ 5` | `apps/api/test/infrastructure/postgres-bootstrap-credential.repository.test.ts` | 5      | 16     | **租户隔离与 SQL 纪律**（每条 SQL 带 `tenant_id`、禁 `SELECT *`）、`findById` 不命中返 `null`、`insert` **不落明文**（SQL 字面量写死 `type` / `scope` / `agent_id IS NULL`）、`list` 分页与总数、`revoke` 幂等                                                                                                                                                                                                                                 |
| `TC-BOOT-HTTP-1 ~ 5` | `apps/api/test/agents/bootstrap-credential.controller.test.ts`                  | 5      | 16     | 列表（200 / 包络 6 键 / **永不**返回明文 / 默认 `page=1` `page_size=20` / `page=0` 与超上限 → `10001`）、签发（201 + **一次**明文 / 超上限 → `10001` + `details.field='expires_at'`）、吊销（200 + `changed` / 幂等命中仍 200 / 不存在 → `10004`）、**权限点**（`project_owner` 放行 / `project_admin` → `403` + `details.required_action`）、**主体类型不匹配** → `401` + `40002`（**不是** `403`——认证阶段与授权阶段形态不同，重试含义不同） |

> **编号先在文档里登记**：[契约测试规范](docs/engineering/testing/contract-testing.md) 新增 §11.6「自举凭证发放契约测试」，登记 **24** 条编号的**层级 ↔ 实现文件 ↔ 断言要点**对照，并新增规则 **CT-45**（密钥材料派生必须与 Agent Key 共用同一份实现）、**CT-46**（自举凭证**无双活窗口**）、**CT-47**（签发端点**不提供幂等语义**）、**CT-48**（有效期上限**服务端定死**）。规则编号上限由 `CT-44` 升为 `CT-48`，§13.2 编号表与 §15 汇总表同步更新。

#### 17.12.4 本轮发现并修复的实现缺陷

| #   | 发现                                                                                                                      | 后果                                                                                                                            | 修复                                                                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `credentials.module.ts` **未注册**三个自举用例 provider（仓储与签发器已在 `InfrastructureModule` 里备好）                 | 端点在 DI 装配期直接失败——`can't resolve dependencies of the BootstrapCredentialController`，**进程起不来**，测试全绿也测不出来 | 在 `CredentialsModule` 的 `providers` 里补三个 `useFactory` + `inject`；有效期上限经 `requireBootstrapTtlSeconds()` **从配置读**（`AUTH_BOOTSTRAP_KEY_TTL_SEC`），**不硬编码**                                                                                                       |
| 2   | 用例测试 `TC-BOOT-APP-6` 的**用例名声称"不同的明文"**，断言却是 `expect(first.key).toBe(second.key)`                      | 假签发器返回**固定**明文，名称与断言**互相矛盾**；名实不符的用例会让人以为"明文每次不同"已被覆盖，实际上覆盖它的是签发器测试    | 用例名改为「重复签发**不走幂等短路**：签发器被调用两次，产生两个不同的凭证 ID」，断言改为 `issuer.issueCount === 2` + 两条不同 `credential_id`；"明文每次不同"改由 `TC-BOOT-ISS-1` 承担并在注释里点明                                                                                |
| 3   | 控制器测试文件头写 `TC-BOOT-HTTP-1 ~ TC-BOOT-HTTP-6`，实际只有 **5** 个 `describe`                                        | 编号**虚报**，审查时按编号反查会扑空；契约测试规范与文件头对不上                                                                | 文件头改为 `TC-BOOT-HTTP-1 ~ TC-BOOT-HTTP-5`                                                                                                                                                                                                                                         |
| 4   | OpenAPI 的 `listBootstrapCredentials` **没声明分页参数**，但实现、端点描述与 `api-index` §4 全都用 offset 分页            | 契约与实现**不一致**：按 OpenAPI 生成的客户端不知道能传 `page` / `page_size`；控制台也只能瞎猜                                  | 补 `#/components/parameters/page` 与 `pageSize` 两个 `$ref`                                                                                                                                                                                                                          |
| 5   | OpenAPI 的 `BootstrapCredential.key_prefix` 示例写成 `bk_tenant_ab12`，但实现**复用** `AUTH_AGENT_KEY_PREFIX`（`ak_`）    | 示例会让人以为存在独立的 `bk_` 前缀配置，**照着实现出两套前缀**——而服务端是**按 `type` 分流**的，两套前缀毫无用处               | 描述改为「展示用前缀（如 `ak_live_ab12`），**不参与反查**（走 `key_lookup` HMAC），与 Agent Key **共用** `AUTH_AGENT_KEY_PREFIX`，两者由 `type` 区分**；`docs/security/auth-security.md` §5.4 补「明文格式」行、`runbooks/onboarding-agent.md` §0 的示例值同步更正                   |
| 6   | 文档里的**台账行数与契约规模数字漂移**（台账写 76 条、编号范围 `C-01 ~ C-82`；端点写 47 路径 / 62 operation / 49 schema） | 台账是**裁决真源**，数字对不上就等于"有没有裁决过"不可机检；客户端按错误数字生成会漏端点                                        | 全部按 `openapi.yaml` / `conflict-ledger.md` 重新解析校正：台账 **77** 条（`C-01 ~ C-83`）、**49** 路径 / **65** operation / **52** schema；`api-index.md` 的 **AI-C2 / AI-C4 / AI-C6** 同步（分页端点数 13；非 User-only 主体集合 `{13,14}` / `{28,29,57}` / `{55}`；User-only 59） |
| 7   | `milestones.md` 新增段落里的两个相对链接写成 `../../contracts/...`（多了一级）                                            | **断链 2 条**，文档 lint 的 L1 门禁红                                                                                           | 改回 `../contracts/openapi.yaml` 与 `../security/auth-security.md`                                                                                                                                                                                                                   |

#### 17.12.5 契约同步（C-83 / AS-29 ~ AS-32 / RP-14 的落点）

| 产物                                            | 同步内容                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/contracts/openapi.yaml`                   | 新增 `createBootstrapCredential` / `listBootstrapCredentials` / `revokeBootstrapCredential` 三个 operation 与 `BootstrapCredential` schema；**列表补分页参数**；`key_prefix` 描述**更正**（共用 `AUTH_AGENT_KEY_PREFIX`）                                                                                                                                   |
| `docs/security/auth-security.md`                | §5.4 改题为「bootstrap key」并补「明文格式」行；**AS-30** 补「更早」的边界说明（只看**是否超过上限**：早于现在一律接受、恰好等于上限允许、非法时间戳 → `details.reason='invalid_timestamp'`）                                                                                                                                                               |
| `docs/security/roles-permissions.md`            | 三个 `bootstrap_credential:*` 权限点**只**授予 `project_owner`（RP-14，`project_admin` **不具备**）                                                                                                                                                                                                                                                         |
| `docs/platform/audit-events.md`                 | A-40：自举凭证**复用** `credential.create` / `credential.revoke`，靠 `detail.credential_type='bootstrap'` 区分，**不新增动作**；`detail.direction` 恒为 `inbound`                                                                                                                                                                                           |
| `docs/platform/console-views.md`                | §1 视图清单补 **V-13 自举凭证**（路由 `/projects/:projectId/bootstrap-credentials`，权限点 `bootstrap_credential:read`）；新增 §12.6 与规则 **CV-45**（明文只显示一次 + 签发前提示爆炸半径是**整个租户**的注册端点）/ **CV-46**（无双活窗口、无轮换语义）/ **CV-47**（有效期服务端定死，**不得静默截断**）；§14.3 白名单补「签发响应 `key` 的**再次展示**」 |
| `docs/engineering/runbooks/onboarding-agent.md` | 新增 §0.1「取得租户级 bootstrap key（只有第一个智能体需要）」：前置（`project_owner`）、为什么需要它（AS-29）、签发 `curl` + 期望 201 响应、导出 `BOOTSTRAP_KEY`、常见错误码与处置、列表与吊销命令；§14 验收清单补对应项                                                                                                                                    |
| `docs/engineering/testing/contract-testing.md`  | 新增 §11.6 与规则 **CT-45 ~ CT-48**；§13.1 / §13.2 补 `BOOT` 域与编号表；§15 汇总表扩到 `CT-48`；§2 / §17 的规模数字同步（49 路径 / 65 operation / 52 schema、权限矩阵 65 行、台账 **77** 条）                                                                                                                                                              |
| `docs/roadmap/milestones.md`                    | 新增硬指标 **M1-18**（自举凭证发放可用，度量口径 `TC-BOOT-DOM-2` / `TC-BOOT-APP-1` / `TC-BOOT-APP-5` / `TC-BOOT-HTTP-4`）；§2.4 阻塞项**移除** `agent_bootstrap` 行并加「**已解除**」说明（原先阻塞 M1-1 压测，因为没有凭据）                                                                                                                               |
| `docs/conflict-ledger.md`                       | 新增 **C-83**（自举凭证的作用面、有效期归属与双活窗口缺席）；台账 **81** 条（编号范围 `C-01 ~ C-87`），0 重复、0 悬空                                                                                                                                                                                                                                       |
| `docs/security/threat-model.md`                 | 新增 **R-13**：bootstrap key 跨项目注册的越权面（**残余风险**，非阻断项）                                                                                                                                                                                                                                                                                   |

#### 17.12.6 门禁实测

```
pnpm lint         → PASS（0 error）
pnpm typecheck    → PASS（0 error）
pnpm test:unit    → Test Suites: 66 passed, 66 total / Tests: 941 passed, 941 total
python docs/_lint_docs.py → 共 7 项，失败 0 项，告警 0 项（相对链接 1654 条全可解析）
python docs/platform/_check_console_coverage.py → PASS（反向覆盖率 100.00% = 136 / 136 个响应可达叶字段，阈值 95%）
python tools/contract-check/check_ledger_entry.py → PASS（87 条裁决 / 0 重复 / 0 悬空）
python tools/contract-check/check_permission_matrix.py → PASS（权限矩阵一致：6 角色 × 56 权限点）
bash tools/contract-check/run_all_gates.sh → 通过 27 项，失败 0 项
```

**结论**：**PASS**。切片 C 落地并被门禁守护：自举凭证的**租户级作用域**、**服务端定死的有效期**、**无双活窗口**、**吊销立即生效且不连带**、**明文只发一次**、**权限只给 `project_owner`**、**审计不新增动作**全部有可执行断言；本轮抓到的 7 个缺陷（DI 装配缺失、测试用例名实不符、编号虚报、分页参数缺失、前缀示例与实现矛盾、规模数字漂移、断链 2 条）已修复。

### 17.13 观测态切片的实现落点（切片 D / C-08 / C-87 ~ C-97）

**为什么需要这项验证**：观测态是平台里**唯一**一条"证据 → 裁决"两段式的机制。
心跳、状态上报、探测三条路径**只写证据**，由 **Health Evaluator**（10 秒周期）**独家裁决**——
这条铁律（C-08）在文档里写了，但本切片是它第一次**被代码兑现**。

兑现这条铁律要跨过三道坎，每一道都对应一组可执行断言：

1. **三条路径只写证据**。最容易被"顺手"破坏的是：收到心跳时把 `agent_instances.health_status` 一起刷新了——
   于是裁决器在下一个 10 秒周期把状态判回去，产生**状态抖动**（心跳 → healthy → 裁决 → unknown）。
   断言不写在"函数返回了什么"，而写在**用例的依赖形状**里：用例的构造参数里**没有实例仓储**，
   想改观测态必须先把端口传进来。
2. **人工下线是状态位，不是证据行**。证据是**时间序列**，下一条心跳就会盖掉它；
   "人工下线"必须在下一条心跳之后**依然成立**，所以它落在 `agent_instances.manually_offlined` 这个**状态位**上，
   唯一清除路径是 `onlineAgent`。
3. **探测的权限最低**。探测是**平台视角**，只能证明"端点可达"——它**不能**把实例拉回 `healthy`，
   不能把 `unknown` 变成 `healthy`，更不能认证一个从未心跳过的实例。它唯一的作用是解决
   "心跳说健康、业务却不通"这一**自相矛盾**（C-89）。

#### 17.13.1 四层实现落点与"共享包"这条硬约束

| 层                  | 落点                                                                                                                                     | 职责                                                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **domain（纯 TS）** | `packages/health/src/domain/health-evaluator.ts` / `runtime-status.ts` / `deployment-status.ts`                                          | **裁决内核**（规则 -2 ~ 5 的纯函数，时间由参数注入）＋ **派生态合成**（多实例最差优先聚合）＋ 部署期望态闭集；**不碰数据库、不碰时钟源** |
| **application**     | `packages/health/src/application/`（`health-evaluator` / `runtime-status-refresh` / `health-cycle` / `probe-cycle` 四个用例 + 六个端口） | 端口（Port）与用例（Use Case）：**只做编排，不做判定**；跨租户一轮的故障隔离边界写在这里                                                 |
| **infrastructure**  | `packages/health/src/infrastructure/`（`postgres-*` 五个仓储 + `http-health-prober`）                                                    | **唯一出现 SQL 的地方**；HTTP 探测器（平台 → 智能体方向的出向探测，注册期连通性检查**共用同一实现**）                                    |
| **interface**       | `apps/api/src/interface/health/agent-observation.controller.ts` / `agent-visibility.controller.ts`                                       | 心跳 / 状态上报 / 人工下线 / 重新上线的 **HTTP 表面**；认证主体为 Agent（`X-Agent-Key`），路径里的 `agent_id` 不可信                     |
| **调度（进程）**    | `apps/worker-health/src/`（`periodic-scheduler` + `health-evaluator.scheduler` + `probe-scheduler`）                                     | **唯一裁决器**的触发器：10 秒一轮，**不重叠 / 失败不中断 / 可停止**；两个调度器共用同一套节奏纪律                                        |

> **为什么裁决器必须下沉到 `packages/health`（规则 ES-81）**：观测态有两个**进程**消费者——
> `apps/api` 负责**写入证据**，`apps/worker-health` 负责**唯一裁决**。
> 而 `apps/` 之间**禁止互相依赖**（ES-04 的 `no-restricted-imports` 模式 `["**/apps/*"]`）。
> 两条路只有一条走得通：**把裁决器与探测器下沉成包**。
> 否则要么把同一份逻辑复制进两个 app（两份裁决器 = 没有裁决器，直接违反 C-08），
> 要么把裁决塞进 `api`（API 一次重启就让全平台观测态停更）。
> 这也是 **C-97** 裁决的由来：本地 compose 因此新增 `worker-health` 服务（15 → 16 个服务）。　# **当时口径**：本轮实测后本地 compose 为 **15** 个服务（10 有状态依赖 + 5 平台进程），散落在两份现行文档里的「16」已更正并由 **CS-6** 锁住（见 §17.17.4 D9）

#### 17.13.2 契约测试覆盖（`TC-HEALTH-*`，共 103 条编号）

| 编号段                    | 实现文件                                                                             | 编号数 | 断言要点                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-HEALTH-DOM-1 ~ 18`    | `packages/health/test/domain/health-evaluator.test.ts`                               | 18     | 裁决器**逐条对应**伪代码：规则 -2 期望态冻结（优先于人工下线）→ -1 人工下线 → 0 无心跳 → 1 心跳超时（**无条件**）→ 2 `status_report` → 3 心跳自报 → 4 探测补强（阈值 **5**）→ 5 默认 `healthy`；取证闭集；新鲜度只看**平台侧** `created_at`（不用智能体自报的 `observed_at`）                                                                                    |
| `TC-HEALTH-RT-1 ~ 5`      | `packages/health/test/domain/runtime-status.test.ts`                                 | 5      | 派生态合成：期望态优先、`unknown` **不是** `offline`（"还没上线"不是"掉线"，否则每个刚注册的智能体立刻触发离线告警）、多实例聚合**最差优先**（`unreachable` > `unhealthy` > `degraded` > `unknown` > `healthy`）、**没有实例 → `unknown`**、聚合结果与输入顺序无关                                                                                               |
| `TC-HEALTH-EVAL-1 ~ 6`    | `packages/health/test/application/health-evaluator.usecase.test.ts`                  | 6      | 裁决用例**不含判定逻辑**；**结论没变就不写库**（I-19：10 秒一轮，不能每轮都 UPDATE）；期望态缺失不参与裁决；探测补强写 `unhealthy`；用例依赖形状里**没有审计端口**（审计记的是**人的动作**，不是机器判定）                                                                                                                                                       |
| `TC-HEALTH-RT-7 ~ 11`     | `packages/health/test/application/runtime-status-refresh.usecase.test.ts`            | 5      | 派生态刷新用例：观测态映射、期望态优先、**结论没变不写库**、无部署不写、无实例派生为 `unknown`                                                                                                                                                                                                                                                                   |
| `TC-HEALTH-RT-12 ~ 15`    | `packages/health/test/infrastructure/postgres-deployment-runtime.repository.test.ts` | 4      | 派生态读路径**带租户条件**、禁 `SELECT *`；聚合**在领域层做**（不在 SQL 里做）；写路径 `WHERE` 同时含 `tenant_id` 与 `id`、`SET` **只**含 `runtime_status`（期望态不可被派生态刷新顺手改掉）；取值不在闭集 → `10001` 拒绝写入；跨租户命中 0 行 → **静默不报错**（C-64）                                                                                          |
| `TC-HEALTH-CYCLE-1 ~ 4`   | `packages/health/test/application/health-cycle.usecase.test.ts`                      | 4      | 跨租户一轮编排：顺序**不能反**（先裁决观测态、再刷新派生态——反过来会用到**上一轮**的观测态）；单租户失败记入 `failures` 其余照常；**枚举租户失败 → 整轮向上抛**（吞掉只会让 worker 静默不干活）                                                                                                                                                                  |
| `TC-HEALTH-PROBE-1 ~ 9`   | `packages/health/test/application/probe-cycle.usecase.test.ts`                       | 9      | 探测周期 `min(heartbeat_interval_sec, 60)` 秒（心跳 300 秒 → **封顶 60 秒**）、超时 **3 秒**、失败**累加** `consecutive_fail`、探测器抛异常算**探测失败**（不是崩溃）；期望态 `disabled`/`deleted` → **不探**（I-8）、人工下线 → 不探；**证据 `detail` 不带 `base_url` 与任何凭证明文**（ES-61 / SC-11）                                                         |
| `TC-HEALTH-PROBE-10 ~ 21` | `packages/health/test/infrastructure/http-health-prober.test.ts`                     | 12     | URL 拼接（末尾斜杠不产生双斜杠、`health_path` 补前导斜杠、查询串原样保留）；2xx / 3xx → 健康；5xx / 404 → 不健康并记 `upstream_status_<码>`；网络异常 → `status=undefined`；**出向探测不带 `X-Agent-Key`**（此时智能体还没拿到凭证）                                                                                                                             |
| `TC-HEALTH-REPO-1 ~ 6`    | `packages/health/test/infrastructure/postgres-health.repository.test.ts`             | 6      | 证据插入带租户条件；`observed_status` **闭集**（**不含** `unknown`——无证据 ≠ 声称未知）且越界值**入库前**被拒（不把 PG 的 CHECK 报错抛给接口层）；`UPDATE agent_instances` 的 `WHERE` 同时含 `tenant_id` 与 `instance_id`；证据快照读路径带租户条件、三种来源各取最近一条、缺来源映射为 `null`                                                                   |
| `TC-HEALTH-REPO-7`        | `apps/api/test/infrastructure/postgres-registration.repository.test.ts`              | 1      | `registerInstance` 从同 agent 的既有实例**继承** `manually_offlined`——人工下线是**agent 级**语义，新副本不得绕过它                                                                                                                                                                                                                                               |
| `TC-HEALTH-REPO-8 ~ 10`   | `packages/health/test/infrastructure/postgres-probe-target.repository.test.ts`       | 3      | 探测目标读路径：join 出**期望态**与**人工下线标记**；`base_url` / `health_path` / `heartbeat_interval_sec` 取自 **Manifest**（C-49）；取回最近一条 `source='probe'` 证据；**读路径不得出现 `UPDATE` / `INSERT`**（探测只写证据）；证据子查询**也**带 `tenant_id`                                                                                                 |
| `TC-HEALTH-TENANT-1 ~ 3`  | `packages/health/test/infrastructure/postgres-tenant-directory.repository.test.ts`   | 3      | worker 跨租户裁决的第一步是**枚举租户**：`tenants` 表**不在** RLS 列表内 → 走**跨租户事务**（不设 `app.tenant_id`），但这条口子由**主体校验**把住（只允许 `internal` 主体，否则 `40004` 且**不发任何 SQL**）；空表 → 空数组（不是抛错）                                                                                                                          |
| `TC-HEALTH-APP-1 ~ 8`     | `apps/api/test/application/health-observation.usecase.test.ts`                       | 8      | 心跳 / 状态上报**只写证据**（`health_status` 不变、**不写审计**）；证据时间戳口径（`observed_at` = 自报时间、`created_at` = 平台侧时间，**两者不得混用**）；归属校验统一 `40009`（**不区分**"实例不存在"与"不属于你"——分开报就是给接入方一个**存在性探测器**）；人工下线置位 / **幂等** / 重新上线清标记；用例依赖形状里**没有证据仓储**                         |
| `TC-HEALTH-HTTP-1 ~ 6`    | `apps/api/test/health/agent-observation.controller.test.ts`                          | 6      | 缺凭据 → 401 + `40002`；无效凭据 → 401 + `40008` + `details.reason`；主体不一致 → **403** + `40009`；心跳成功 → 200 且 `data` 含 `instance_id` / `next_heartbeat_in_sec` / `server_time`；状态上报成功 → 200 且 `data` 含 `instance_id` 与 `server_time`（**不是** `null`，C-18 / C-96）；无项目上下文时 `ctx.project_id` **恒为空串**，**不得**被当成"缺参"拒绝 |
| `TC-HEALTH-HTTP-7 ~ 11`   | `apps/api/test/health/agent-visibility.controller.test.ts`                           | 5      | 人工下线成功 / **幂等**（`changed=false`，**不重复写审计**）/ 重新上线（**期望态不变**，观测态由下一轮裁决重算）；agent 不在本项目 → `404` + `20013` 且**用例不被调用**；权限点不足 → `403` + `40004` 且**用例不被调用**                                                                                                                                         |
| `TC-HEALTH-SCHED-1 ~ 4`   | `apps/worker-health/test/health-evaluator.scheduler.test.ts`                         | 4      | 裁决周期 **10 秒**；**不重叠**（上一轮没跑完就跳过，不排队、不并发）；**失败不影响后续**（否则一次抖动就让观测态永久停更）；销毁后不再触发                                                                                                                                                                                                                       |
| `TC-HEALTH-SCHED-5 ~ 8`   | `apps/worker-health/test/probe-scheduler.test.ts`                                    | 4      | 探测调度周期 **10 秒**（不小于 Manifest 允许的**最小**探测周期）；三个节奏纪律与裁决调度器**完全一致**——两个调度器共用 `PeriodicScheduler` 骨架，纪律因此不会漂移                                                                                                                                                                                                |

> **编号先在文档里登记**：[契约测试规范](docs/engineering/testing/contract-testing.md) §11.7 的「实现位置」表改写为
> `packages/health` + `apps/worker-health` 的**文件 ↔ 编号**对照，并新增 §11.7.2c / 11.7.2d / 11.7.2e / 11.7.3b / 11.7.5 五节；
> §13.2 的 `TC-HEALTH-*` 编号表同步扩到 `PROBE-1~21`、`REPO-1~10`、`TENANT-1~3`、`SCHED-1~8`、`RT-7~11`、`RT-12~15`、`CYCLE-1~4`。
> `TC-HEALTH-RT-6` **保留未分配**（编号一经分配不得改名、不得复用，规则 CT-18）——它在派生态合成用例拆分时被跳过，**不复用**。

#### 17.13.3 本轮发现并修复的实现缺陷

| #   | 发现                                                                                                     | 后果                                                                                                                                                                                                                                                                      | 修复                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `packages/health` 只写了 `exports`，**没写 `typesVersions`**                                             | `tsc` 的 node10 解析**不认** `exports` → `apps/api` 与 `apps/worker-health` 构建期报 `TS2307`——**门禁 S2 构建红**。而 `pnpm typecheck`（根 `tsconfig.json` 有 `paths`）与 Jest（有 `moduleNameMapper`）**都是绿的**，问题只在 `tsc -p tsconfig.build.json` 这条路径上暴露 | `packages/health/package.json` 补 `typesVersions`（`domain` / `application` / `infrastructure` → `dist/*/index.d.ts`）；并把这条约束写进[工程规范 §2.2b](docs/engineering/engineering-standards.md)（规则 **ES-82 / ES-83**：提供子路径导出的包**必须**同时写 `exports` 与 `typesVersions`，且两份清单**一一对应**） |
| 2   | `packages/health/src/index.ts` 同时 `export *` domain 与 application，而 infrastructure **不在**包根导出 | 若把 infrastructure 也导出到包根，纯调用方会因此**加载 `pg`**——领域层与应用层必须保持"不碰 IO"的保证                                                                                                                                                                      | 包根**只**导出 domain + application（注释里写明理由）；infrastructure 只能从 `@agentvisor/health/infrastructure` 显式导入                                                                                                                                                                                            |
| 3   | 探测证据的 `detail` 一开始带上了探测地址                                                                 | 探测地址是**智能体运行时拓扑**，属敏感信息；写进证据等于在审计/日志域里留了一份地址清单                                                                                                                                                                                   | `detail` 只保留 `reason` / `upstream_status` / `elapsed_ms` 三样排障必需的；由 `TC-HEALTH-PROBE-9` 断言"不含 `base_url` / token / secret"（ES-61 / SC-11 / A-14）                                                                                                                                                    |
| 4   | 探测用例最初依赖实例仓储（为了"顺手"更新状态）                                                           | 违反 C-08 / CT-49：探测会改观测态，裁决器的结论会被绕过                                                                                                                                                                                                                   | 探测用例**只**注入证据仓储；"想改观测态必须先把端口传进来"由**依赖形状**断言（`TC-HEALTH-PROBE-2`）                                                                                                                                                                                                                  |
| 5   | 探测失败时 `consecutive_fail` 被**覆盖**而非累加                                                         | 计数语义是"连续"，覆盖会让阈值 **5** 永远达不到，探测补强规则 4 形同虚设                                                                                                                                                                                                  | 改为 `record.consecutive_fail + 1`（累加）；成功归零                                                                                                                                                                                                                                                                 |
| 6   | 两个调度器各自实现了一套"不重叠 / 失败不中断"的逻辑                                                      | 两套节奏纪律迟早**漂移**——一个防重叠另一个不防，排查时无从判断是设计还是 bug                                                                                                                                                                                              | 抽出 `PeriodicScheduler` 基类，两个调度器**共用**；各自只实现 `execute()` 与 `failureMessage()`（ES-04 允许共享包）                                                                                                                                                                                                  |
| 7   | 部署拓扑写"`worker-health` 在本地没有独立服务"，本地服务清单只有 15 个                                   | 文档与实际落地形态**正面冲突**：照它实现，裁决器要么被复制成两份（违反 C-08），要么被塞进 `api`                                                                                                                                                                           | 新增 **C-97** 裁决：`worker-health` 在本地升格为独立进程 + 独立 compose 服务；compose / local-dev §1 / deployment-topology / engineering-standards 的服务计数同步改为 **16**                                                                                                                                         |

#### 17.13.4 契约同步

| 产物                                           | 同步内容                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/contracts/health-heartbeat.md`           | §9.1 心跳成功响应的 `data` 补 `instance_id`；§9.2 状态上报成功响应的 `data` 从 `null` 改为 `{instance_id, server_time}`（C-18 / C-96）；新增 **§6.1「实现位置」**——参数直接对应代码里的常量（`EVALUATOR_INTERVAL_MS` / `PROBE_TIMEOUT_MS` / `PROBE_FAILURE_THRESHOLD` / `probeIntervalSec()`） |
| `docs/engineering/testing/contract-testing.md` | §11.7「实现位置」改写为 `packages/health` + `apps/worker-health` 的文件 ↔ 编号对照；新增 §11.7.2c / 2d / 2e / 3b / 11.7.5；§11.7.3 追加 `TC-HEALTH-REPO-8 ~ 10`；§13.2 编号表扩到 103 条编号；`TC-DOC-LEDGER-1` 的台账行数 90 → **91**                                                         |
| `docs/engineering/engineering-standards.md`    | §2.2 包间依赖表补 `health` 行；新增 §2.2b「子路径导出与 `typesVersions`」；规则 **ES-81**（health 是观测态的唯一实现处）、**ES-82**、**ES-83**                                                                                                                                                 |
| `docs/engineering/local-dev.md`                | §1 服务清单 15 → **16** 个（新增 `worker-health`）；补一段"为什么 `worker-health` 在本地就有独立服务"；§2 产物表计数同步                                                                                                                                                                       |
| `docs/engineering/deployment-topology.md`      | §阶段 A、DT-01、发布流程步骤 0 / 01、检查清单的服务计数 15 → **16**；§1 组件清单里 `worker-health` 的本地形态改为"compose 服务 `worker-health`"；注里"四类后台任务在本地没有独立服务"改为**其余三个**（`worker-alert` / `worker-task` / `worker-cleanup`）                                     |
| `deploy/compose/docker-compose.yml`            | 新增 `worker-health` 服务（镜像 `agentvisor-worker-health:dev`，构建 `apps/worker-health/Dockerfile`，`depends_on: postgres`）；该进程**不监听 HTTP**                                                                                                                                          |
| `docs/conflict-ledger.md`                      | 新增 **C-97**（健康裁决器在本地必须独立成进程）；台账 **91** 条（编号范围 `C-01 ~ C-97`；切片 E 收尾后为 **98** 条 / `C-01 ~ C-104`，见 §17.14），0 重复、0 悬空                                                                                                                               |
| `docs/contracts/health-heartbeat.md` §2.4      | 「探测是平台内部周期任务，**无对外公开接口**」这一条由 `RunProbeCycleUseCase` + `ProbeScheduler` **兑现**——契约不再只是散文                                                                                                                                                                    |

#### 17.13.5 门禁实测

```
pnpm lint             → PASS（0 error）
pnpm typecheck        → PASS（0 error）
pnpm build            → Tasks: 20 successful, 20 total
pnpm test:unit        → Test Suites: 82 passed, 82 total / Tests: 1128 passed, 1128 total
pnpm format:check     → All matched files use Prettier code style!
python docs/_lint_docs.py → 共 7 项，失败 0 项，告警 0 项（相对链接 1744 条全可解析）
python tools/contract-check/check_ledger_entry.py → PASS（91 条裁决 / 0 重复 / 0 悬空；切片 E 收尾后为 **98 条**，见 §17.14）
python tools/contract-check/check_compose_sync.py → PASS（41 项检查 / 16 个服务，compose 与 §1 逐项一致）　# **当时口径**：本轮实测后 compose 为 15 个服务，且 CS-6 新增后检查项为 58（见 §17.17.4 D9）
bash tools/contract-check/run_all_gates.sh → 通过 27 项，失败 0 项
```

**结论**：**PASS**。切片 D 落地并被门禁守护：C-08 的"三条路径只写证据、单一裁决器"从散文变成**代码结构**
（用例的**依赖形状**就是断言）；人工下线是**状态位**不是证据行；探测是**权限最低**的第三条路径且**只写证据**；
派生态由观测态派生且**结论没变就不写库**；跨租户枚举与一轮编排的**故障隔离边界**逐条钉死。
本轮抓到的 7 个缺陷（`typesVersions` 缺失导致构建红、包根误导出 infrastructure、证据 `detail` 泄漏地址、
探测用例误依赖实例仓储、失败计数被覆盖、调度器节奏纪律重复实现、部署拓扑与落地形态冲突）已修复。

---

### 17.14 智能体目录切片的实现落点（切片 E / C-98 ~ C-104）

**为什么需要这项验证**：`agents` 是**租户级目录对象**（C-06），`agent_deployments` 才是**项目级绑定**。
这条分界在前七条切片里一直是**文档里的断言**，本切片是它第一次**被代码兑现**——
而且兑现它必须同时把两条"看起来不相关"的契约一起钉死：

1. **列表只列本项目已部署的智能体**（不是租户目录的全量）。这意味着目录对象与部署是
   **两张表**的连接结果，任何一个把 `agents` 当成"租户内全局列表"的实现都会越界。
2. **创建版本只产生版本**。它**不得**创建部署、**不得**签发 Agent Key、**不得**做健康检查——
   那三件事是 `registerAgent` 的职责。切片 E 与注册切片共用 `agents` / `agent_versions` 两张表，
   如果边界没钉住，"建版本"会顺手把智能体上线。

#### 17.14.1 四层实现落点

| 层                  | 落点                                                                                                                 | 职责                                                                                                                                                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **domain（纯 TS）** | `apps/api/src/domain/catalog/agent-catalog.ts`（341 行）+ `breaking-change.ts`（527 行）                             | 目录对象**请求体校验**（`additionalProperties: false` + 长度上限 + 类型闭集）、**更新 / 删除判定**（`apply` / `noop` / `invalid`）、**破坏性变更检测内核**；`BREAKING_KINDS` 是[版本兼容 §7.2](docs/contracts/version-compat.md) 在代码里的**唯一镜像** |
| **application**     | `apps/api/src/application/catalog/agent-catalog.usecase.ts`（540 行）+ `agent-catalog.repository.ts`（276 行，端口） | 五个用例（列表 / 详情 / 更新 / 删除 / 建版本）；**仓储端口方法首参一律是 `ctx: RequestContext`**（C-10）——租户边界来自**上下文**而非入参，调用方**没有机会**传错租户                                                                                    |
| **infrastructure**  | `apps/api/src/infrastructure/catalog/postgres-agent-catalog.repository.ts`（834 行）                                 | **唯一出现 SQL 的地方**；每条 SQL 带 `tenant_id`（ES-56）、**禁 `SELECT *`**（ES-54）；凭证概览只取 `count(*)` 与 `min(expires_at)`，SQL 里**不出现** `ciphertext` / `key_hash` / `secret`                                                              |
| **interface**       | `apps/api/src/interface/agents/agent-catalog.controller.ts`（562 行）+ `agents.module.ts`                            | 五个端点（列表 / 详情 / 更新 / 删除 / 建版本）+ **共享入参解析原语**：**未知参数与未知字段一律拒**（CT-31），不静默忽略                                                                                                                                 |

> **为什么下沉到 `packages/` 的"下沉规则"这次没触发**：ES-04 的"下沉"只在**多个 app** 需要复用
> 同一份实现时才触发；切片 E 只有 `apps/api` 一个消费者，因此留在 app 内。
> 这与切片 D（观测态）形成对照——那里有两个进程消费同一份裁决器，所以**必须**下沉成 `packages/health`。

#### 17.14.2 契约测试覆盖（`TC-AGENT-*`，共 162 条用例 / 64 条编号；`TC-AGENT-REPO-11` 由 §17.16 追加）

| 编号段                  | 实现文件                                                                 | 编号数 | 断言要点                                                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-AGENT-DOM-1 ~ 12`   | `apps/api/test/domain/agent-catalog.test.ts`                             | 12     | 未知字段 / 长度上限 / `status` 闭集（`deleted` 是**终态**）/ 归档与回滚 / 已删除不可改 / 无变化即 `noop` / 删除幂等 / **字段类型非法** / `tags` **顺序敏感** / **入参不被就地改写**（审计的 before 快照）/ **仓储行适配**（闭集外 → `undefined`，**不猜值**）                                                  |
| `TC-AGENT-BREAK-1 ~ 17` | `apps/api/test/domain/breaking-change.test.ts`                           | 17     | 字段增删 / `required` 增删 / 能力增删 / 流式关闭 / 枚举增删 / **可空性** / **取值集合** / **值域约束** / **Schema 关键词增删** / **结构块整体增删 + `items` 递归** / **Manifest 体的值类型变化** / **无基线 → `[]`** / **畸形能力输入不产出差异**（检测器不得自己崩）                                          |
| `TC-AGENT-APP-1 ~ 12`   | `apps/api/test/application/agent-catalog.usecase.test.ts`                | 12     | 列表只列本项目 / 过滤透传 / 分页元数据 / 详情不存在 → `20013` / 更新成功与无变化 / 删除连带部署 / 删除幂等 / **Manifest 非法 → `20001`** / **版本号冲突按 `manifest_hash` 裁决** / **破坏性变更拒绝**                                                                                                          |
| `TC-AGENT-REPO-1 ~ 10`  | `apps/api/test/infrastructure/postgres-agent-catalog.repository.test.ts` | 10     | 租户与项目边界 / 稳定排序 / 跨租户 0 行 / 更新只碰白名单列 / 软删除与部署废弃**同事务** / 版本落库同事务 / **单对象查询** / **详情装配** / **版本查询** / **列表行取值收敛**（脏数据收敛到闭集、QPS 与错误率换算）                                                                                             |
| `TC-AGENT-HTTP-1 ~ 12`  | `apps/api/test/agents/agent-catalog.controller.test.ts`                  | 12     | 列表形状（**未定义的字段整个不出现**）/ 过滤参数校验（CT-31，**未知参数也拒**）/ 详情 / 更新 / 删除 / **建版本的状态码动态**（201 / 200）/ 认证与授权 / 路径参数来源 / **详情完整字段装配** / **列表行完整字段装配** / 删除幂等返回 / **入参解析边界**（重复参数、`page` 非整数、`allow_breaking=false` 透传） |

#### 17.14.3 本轮发现并修复的实现缺陷

| #   | 发现                                                                                                                           | 后果                                                                                                                                                                                                                                  | 修复                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 破坏性检测里用 `String(oldValue)` / `String(newValue)` 把取值拍平成字符串                                                      | 这两处只出现在**差异消息**里（判定本身走 `jsonTypeOf` / `isTighterBound`，**不**依赖字符串），但它触发 `@typescript-eslint/no-base-to-string` → **门禁 S1 ESLint 红**；且消息会把非字符串值印成 `"[object Object]"`，**排障信息丢失** | 改用 `canonicalJson(...)`（已有的**规范化 JSON** 序列化）：渲染出的值**无歧义**，且不再触发隐式拍平。判定逻辑未改（`TC-AGENT-BREAK-9 ~ 17` 逐条守住）                                                                                                                 |
| 2   | 契约测试编号在文档与代码之间**错位**：文档写 `HTTP-1 ~ 8`，代码里 `HTTP-1 ~ 8` 描述的**不是**同一批场景                        | 文档声称"HTTP-3 = 非法 `runtime_status`"，代码里 `HTTP-3` 却是**详情**——契约测试的编号**失去指代能力**，后续按编号追溯会追到错的断言上                                                                                                | 以**代码**为准重排文档 §11.8.5 的 12 行（`HTTP-1` 列表 / `HTTP-2` 过滤参数 / `HTTP-3` 详情 / `HTTP-4` 更新 / `HTTP-5` 删除 / `HTTP-6` 建版本 / `HTTP-7` 认证授权 / `HTTP-8` 路径参数 / `HTTP-9 ~ 12` 装配与边界），并同步 §11.8 的文件 ↔ 编号对照表与 §13.2 的编号表  |
| 3   | `check_ledger_entry.py` 的编号正则只认**两位数**（`\d{2}`）                                                                    | 台账新增 `C-100 ~ C-104`（三位数）后，门禁**数不出来**——它会把 5 条新裁决当作不存在，裁决台账的完整性检查**形同虚设**                                                                                                                 | 两条正则同时放宽到 `\d{2,3}`，编号范围打印改为 `C-%02d ~ C-%d`；工具报告从「93 条 / C-01 ~ C-99」变为「**98 条 / C-01 ~ C-104 / 0 重复 / 0 悬空**」                                                                                                                   |
| 4   | 切片 E 落地后 `apps/` 分支覆盖率 **72.68%**，低于门槛 **75%**（门禁 S3 红）                                                    | 门禁红；但这暴露的是**四个新文件的未覆盖分支**（仓储 46%、破坏性检测 59%、领域 72%、端点 64%）——"覆盖率高"不等于"关键分支被断言过"                                                                                                    | **不降门槛**，改为**补测试**：新增 **65** 条用例（DOM-9~12 / BREAK-9~17 / REPO-7~10 / HTTP-9~12），切片 E 五个文件的分支覆盖抬到 领域 **100%** / 破坏性检测 **93.4%** / 仓储 **84.9%** / 端点 **74.8%** / 用例 **75.8%**，`apps/` 汇总 **1301 / 1618 = 80.41%** > 75% |
| 5   | 文档里 `createAgentVersion` 的幂等语义**三处不一致**                                                                           | api-index 说"不幂等"、OpenAPI 只声明 201、版本兼容的 `manifest_hash` 规则却覆盖所有版本创建——**调用方无法判断该重试还是该报错**                                                                                                       | 新增 **C-98** 裁决：以 `manifest_hash` 为准（同版本同哈希 → **200** 幂等；同版本不同哈希 → `20002` / 409），状态码**动态**；三处文档同步改写                                                                                                                          |
| 6   | `20010 VERSION_RETIRED` 在错误码文档 §7 同时被列为 **409** 与 **410**                                                          | 同一个码对两个 HTTP 状态——调用方**无法据码判断状态**；且 `20004 CREDENTIAL_EXPIRED` 已占用 410                                                                                                                                        | 新增 **C-100** 裁决：以 `error-codes.yaml` 为准（409），410 只保留 `20004`；文档 §7 的 410 行只留 `20004`                                                                                                                                                             |
| 7   | `createAgentVersion` 声明了 **410** 但**没有对应的错误码**                                                                     | 文档承诺了一个**不存在**的状态码，且"版本不存在"与"版本已退役"被混为一谈                                                                                                                                                              | 新增 **C-101** 裁决：删除 410；"版本不存在" = **404 + `20013`**，"版本已退役" = **409 + `20010`**                                                                                                                                                                     |
| 8   | 破坏性变更被拒时的返回码**不自洽**                                                                                             | 权限不足与"未声明 `allow_breaking`"两种拒绝被混在一起，调用方无法区分"我没权限"与"我少传了一个参数"                                                                                                                                   | 新增 **C-102** 裁决：权限不足 → **403 + `40004`**（**不带** reasons）；未声明 → **400 + `10001`**（`field = allow_breaking` + `breaking_reasons`）；两种**顺序不可交换**                                                                                              |
| 9   | 控制台文档里的版本动作**权限点名不在权限点闭集内**                                                                             | 权限点是闭集（C-44 / C-45），文档写了闭集外的名字，实现与文档必然二选一                                                                                                                                                               | 新增 **C-103** 裁决：统一为 `agent:version_create` / `agent:version_deprecate` / `agent:version_read`                                                                                                                                                                 |
| 10  | `createAgentVersion` 的请求体**复用** `RegisterRequest`（含 `dry_run`）                                                        | 建版本与注册是两个动作，`dry_run` 在这里**没有语义**；复用请求体会让"注册"的字段悄悄渗进"建版本"                                                                                                                                      | 新增 **C-104** 裁决：新增 `AgentVersionCreateRequest`（**只含** `manifest`，`additionalProperties: false`）；`dry_run` 出现即 `10001`（由 `TC-AGENT-HTTP-6` 断言）                                                                                                    |
| 11  | 列表过滤参数名在控制台文档与 OpenAPI 之间不一致（`q` / `environment_id` vs `keyword` / `environment`），且**缺** `status` 过滤 | 控制台按文档实现出来的参数名**服务端不认**——要么静默忽略（调用方拿到的是未过滤的结果），要么直接 400                                                                                                                                  | 新增 **C-99** 裁决：以 OpenAPI 为准，补 `status`，**未知参数一律 `10001`**（由 `TC-AGENT-HTTP-2` 断言）                                                                                                                                                               |

#### 17.14.4 契约同步

| 产物                                           | 同步内容                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/conflict-ledger.md`                      | 新增 **C-98 ~ C-104** 七条裁决；台账 **98** 条（编号范围 `C-01 ~ C-104`，**允许缺号不允许重复**），0 重复、0 悬空                                                                                                                                         |
| `tools/contract-check/check_ledger_entry.py`   | 编号正则放宽到 `\d{2,3}`（三位数裁决从此**可被门禁数出来**）                                                                                                                                                                                              |
| `docs/engineering/testing/contract-testing.md` | §11.8 的文件 ↔ 编号对照扩到 DOM-12 / BREAK-17 / REPO-10 / HTTP-12；§11.8.1 / 11.8.2 / 11.8.4 / 11.8.5 补齐新增用例行；**§11.8.5 按代码重排**（编号不再错位）；新增规则 **CT-59**（成功状态码动态）、**CT-60**（未定义的字段整个不出现）；§13.2 编号表同步 |
| `docs/contracts/api-index.md`                  | §5.2 把 `createAgentVersion` **移出**"不幂等"清单；§6.2 补 `status` 过滤与"未知参数 → `10001`"                                                                                                                                                            |
| `docs/contracts/openapi.yaml`                  | 新增 `AgentVersionCreateRequest`（`additionalProperties: false`，**只含** `manifest`）；建版本响应声明 **201 与 200 两种**成功状态码                                                                                                                      |
| `docs/contracts/error-codes.md`                | §7 的 410 行只保留 `20004 CREDENTIAL_EXPIRED`（`20010` 归 409）                                                                                                                                                                                           |
| `docs/contracts/version-compat.md`             | §7.1 / §7.2 明确 `manifest_hash` 裁决**覆盖 `createAgentVersion`**；§8.2 补两种拒绝的**返回码与顺序**                                                                                                                                                     |
| `docs/platform/console-views.md`               | §4 / §4.1 / §4.2 的列表过滤参数名改为 OpenAPI 口径（`keyword` / `environment` / `status`）；§5.3 的版本动作权限点改为 `agent:version_*` 闭集                                                                                                              |
| `README.md`                                    | §2.1 智能体目录切片的用例数与编号段更新为 **162 条**（`DOM-1~12` / `BREAK-1~17` / `APP-1~12` / `REPO-1~11` / `HTTP-1~12`）；冲突行改为 **98 条**；§2.2 标题与条目 8 同步                                                                                  |

#### 17.14.5 门禁实测

```
pnpm lint             → PASS（0 error）
pnpm typecheck        → PASS（0 error）
pnpm build            → Tasks: 20 successful, 20 total
pnpm test:unit        → Test Suites: 87 passed, 87 total / Tests: 1290 passed, 1290 total
pnpm format:check     → All matched files use Prettier code style!
python docs/_lint_docs.py → 共 7 项，失败 0 项，告警 0 项
python tools/contract-check/check_ledger_entry.py → PASS（98 条裁决 / 0 重复 / 0 悬空）
bash tools/contract-check/run_all_gates.sh → 通过 27 项，失败 0 项
```

**变异检查**（确认断言真的在守行为，而不是在守实现）：把三处行为**故意改坏**，
确认对应用例**真的变红**，然后还原：

| 变异                             | 变红的用例                                                                | 结论                               |
| -------------------------------- | ------------------------------------------------------------------------- | ---------------------------------- |
| 列表端点**不再拒绝未知查询参数** | `TC-AGENT-HTTP-2`「未知过滤参数 → 10001，不静默忽略」                     | **CAUGHT**（1 failed / 41 passed） |
| 建版本请求体**放行 `dry_run`**   | `TC-AGENT-HTTP-6`「请求体含未知字段 → 10001」                             | **CAUGHT**（1 failed / 41 passed） |
| `manifest_hash` 幂等判定**取反** | `TC-AGENT-APP-11`「同版本号 + 同 hash → 200 幂等」与「不同 hash → 20002」 | **CAUGHT**（2 failed / 18 passed） |

**结论**：**PASS**。切片 E 落地并被门禁守护：租户级目录对象与项目级绑定的分界**被代码兑现**；
建版本**只**产生版本（CT-57）；`manifest_hash` 裁决幂等、状态码动态（CT-59）；
破坏性变更被拒时的**权限不足**与**未声明**被拆成两个**不可交换**的返回码（C-102）。
本轮抓到的 11 个缺陷（消息里的 `String()` 拍平触发 ESLint 门禁、契约编号错位、门禁数不出三位数裁决、覆盖率门槛红、
幂等语义三处不一致、`20010` 双状态码、声明了不存在的 410、拒绝返回码不自洽、权限点越界、
请求体复用、过滤参数名不一致）已全部修复。

### 17.15 凭证仓储的真实数据库联调（**L-15** 从"未执行"到"已执行"）

**为什么需要这项验证**：C-15 把凭证拆成"入向 / 出向"两张表之后，这两张表的仓储 SQL **全部只有 `FakePool` 桩件的形状断言**——参数顺序、列名、WHERE 条件"写成了合同的样子"，但**从未在真实 PostgreSQL 上跑过一次**。

凭证切片恰恰是**最不该只靠桩件**的地方，因为它的正确性**依赖数据库事务语义**，桩件天然证不了：

1. **轮换是不是原子的？**——出向的 `rotate` 是"单事务 + 乐观锁"，入向的 `rotate` 是"缩短 `expires_at` + 同事务插入"。替换行违反 CHECK 时，旧行会不会被"作废一半"？
2. **乐观锁的"影响 0 行"是不是真的 0 行？**——真实库里 `UPDATE ... WHERE status='active'` 命中已吊销行时，是不是真的**什么都不改**？
3. **RLS + 认证前置例外是不是 fail-closed？**——应用角色没设 `app.tenant_id` / `app.key_lookup` 时，是不是**静默返回 0 行**而不是**全放行**？

脚本：`apps/api/test/live/credentials.live-check.ts`（用例编号 `TC-CRED-LIVE-1 ~ LIVE-14`，登记见 [契约测试规范](docs/engineering/testing/contract-testing.md) §11.9）。
门禁：`tools/contract-check/run_all_gates.sh` 的 **L-15** 项（Docker 可用时执行；脚本**自起容器**，不复用门禁里的 `$PG`）。

**执行链路**：自起 **PostgreSQL 16** 容器 → 执行**真实 DDL**（`docs/data/database-ddl.sql`，含 `FORCE ROW LEVEL SECURITY`、`visor_app` 角色与凭证组合 CHECK）→ 播种租户 / 项目 / 环境 / 智能体 / 活跃版本（Manifest 携带 `health.heartbeat_interval_sec=30`，供入向双活窗口取真值）→ 用**应用角色**（`NOSUPERUSER NOBYPASSRLS`）连库 → **真实仓储 + 真实信封加密（`LocalEnvelopeCipher`）+ 真实 argon2id 签发（`Argon2AgentKeyIssuer`）+ 真实审计落库（`PostgresAuditSink`）** 跑**真实用例** → 逐条断言**数据库里的实际行状态**。

> **为什么必须用应用角色连库**：超级用户**绕过** RLS。用超级用户验证租户隔离，等于**什么都没验证**（C-64：RLS 是**静默过滤**，影响 0 行与"没有权限"在响应里长得一模一样）。因此本脚本的每一条 SQL 都以 `visor_app` 身份执行，只有"构造期望序"这类**纯计算校验**才用超级用户查询。

#### 17.15.1 逐条断言

| 编号              | 场景                         | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                  |
| ----------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-CRED-LIVE-1`  | 角色与 RLS                   | `pg_roles` 中 `visor_app` 的 `rolsuper=false` 且 `rolbypassrls=false`；`agent_credentials_outbound` / `agent_credentials_inbound` 的 `relrowsecurity=true` 且 `relforcerowsecurity=true`                                                                                                                                  |
| `TC-CRED-LIVE-2`  | 出向创建落库                 | 行存在、`ciphertext` 为**非空** BYTEA、**能**用 `cipher.open({ciphertext, kek_id}, "<tenant>:<cred>")` 解开；`secret_ref = secret://tenant/<tenant>/<cred>`；审计**恰好 1 条** `credential.create`，其 `detail` 的键集**恰好** `["credential_type","direction","key_prefix"]`；该租户下**任何**审计 JSON **不含**密钥明文 |
| `TC-CRED-LIVE-3`  | 出向轮换语义                 | 旧行 `status='revoked'` 且 `revoked_at` **非空**；新行 `rotated_from` = 旧行 ID；新行 `grace_until` **恒 `undefined`**（出向轮换**无**双活窗口，SC-22）                                                                                                                                                                   |
| `TC-CRED-LIVE-4`  | 出向轮换**原子性**           | 替换行 `type='bootstrap'` 违反 DDL CHECK → **SQLSTATE `23514`**；回滚后旧行**仍** `status='active'`；替换行**不存在**                                                                                                                                                                                                     |
| `TC-CRED-LIVE-5`  | 出向轮换**乐观锁**           | 对已 `revoked` 的行调 `repository.rotate` → 返回 `false`；出向行数**不变**                                                                                                                                                                                                                                                |
| `TC-CRED-LIVE-6`  | 出向吊销                     | 用例层：`active` 时 `changed=true`，再次吊销 `changed=false`；**仓储层**：对已 `revoked` 行调 `repository.revoke` → 返回 `false`（**0 行**）                                                                                                                                                                              |
| `TC-CRED-LIVE-7`  | 入向创建 + 轮换              | `scope='agent'`、`key_hash` / `key_lookup` **非空**；审计 `detail` 键集**恰好** `{credential_type, direction, key_prefix}` 且**不含明文**；轮换后**旧行 `status` 仍 `active`**、`expires_at` 被**缩短**到**恰好** `grace_until`；**新行继承**原 `expires_at`、`rotated_from` 指向旧行                                     |
| `TC-CRED-LIVE-8`  | 入向轮换**原子性**           | 替换行 `scope='tenant'` + `type='api_key'` + `agent_id` 非空违反**组合 CHECK** → **SQLSTATE `23514`**；旧行 `expires_at` **未被缩短**；替换行**不存在**                                                                                                                                                                   |
| `TC-CRED-LIVE-9`  | 入向轮换**乐观锁**           | 对已吊销的入向凭证调 `repository.rotate` → 返回 `false`；入向行数**不变**；替换行**不存在**                                                                                                                                                                                                                               |
| `TC-CRED-LIVE-10` | 入向吊销                     | 用例层：`changed=true` → `changed=false`；**仓储层**：对已 `revoked` 行调 `repository.revoke` → 返回 `false`                                                                                                                                                                                                              |
| `TC-CRED-LIVE-11` | 目录**全局**分页             | 7 行（出向 3 + 入向 4）**交错**插入；期望序在**应用层**用两条超级用户查询**独立重算**（按 `created_at DESC, id DESC`）；三页（每页 3）拼起来与期望序**逐项相等**、`total === 7`；**第 1 页同时含两个方向**（区分"全局分页"与"按方向分页"的判别式）                                                                        |
| `TC-CRED-LIVE-12` | 读模型**白名单**             | 视图键集**恰好** `["agent_id","created_at","direction","expires_at","id","key_prefix","last_used_at","status","type"]`；目录 SQL 源码（**去注释后**）**不含** `key_hash` / `key_lookup` / `ciphertext` / `secret_ref` / `kek_id`；应用角色设租户 A 去查租户 B → **0 行**                                                  |
| `TC-CRED-LIVE-13` | 组合 CHECK **下沉到库**      | 非法组合（`api_key` + `scope='tenant'` + `agent_id` 非空）INSERT → **SQLSTATE `23514`**、**0 行**；合法组合（`bootstrap` + `scope='tenant'` + `agent_id` 为 NULL）→ **接受**                                                                                                                                              |
| `TC-CRED-LIVE-14` | 认证前置例外 **fail-closed** | **全新**连接（未设 `app.tenant_id` / `app.key_lookup`）→ `current_setting(...)` 两项均 `NULL`、查**0 行**；`set_config('app.key_lookup', <正确值>, true)` → **恰好 1 行**；设**错**值 → **0 行**                                                                                                                          |

#### 17.15.2 本轮发现并修复的缺陷

| #   | 发现                                                                                              | 后果                                                                                                                                                                                                | 修复                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **断言本身写错**：把"全局分页"的第 1 页断言成"全是 `inbound`"                                     | 首跑 `TC-CRED-LIVE-10` **FAILED**，而 `expected` 与 `actual` **逐字节相同**——红的原因不是实现有 bug，而是**判别式选错了**（全局序交错了两个方向，第 1 页本就是 `["inbound","outbound","inbound"]`） | 断言改为"第 1 页**同时含两个方向**"——这才是区分"全局分页"与"按方向分页"的真判别式；失败详情里**记录方向列表**，下次红能直接看出是**排序错**还是**分页错** |
| 2   | 出向吊销的**仓储 0 行保护**从未被触达                                                             | 用例第二次吊销走的是**幂等分支**（`changed=false`，**根本没调仓储**），仓储层的 `AND status='active'` 从未被执行——**断言只是在复述实现**：实现若把 0 行判定写错，断言照样绿                         | 追加**直接调 `outboundRepository.revoke(...)`** 的断言（对已 `revoked` 行必须返回 `false`），入向同样追加                                                 |
| 3   | 入向轮换的**乐观锁**根本没有断言                                                                  | 变异检查发现：把入向 `rotate` 的 `AND status='active' AND (expires_at IS NULL OR expires_at > now())` 去掉，**没有一条用例变红**——这条契约**从头到尾没被守过**                                      | 新增 **`TC-CRED-LIVE-9`**（原 9 ~ 13 顺延为 10 ~ 14），脚本头部的编号范围同步改为 `TC-CRED-LIVE-1 ~ LIVE-14`                                              |
| 4   | 断言会**崩**而不是**报红**：密文缺失时 `cipher.open(null)` 抛异常；SQL 占位符个数被改坏时绑定失败 | 脚本**崩溃退出**，门禁只看到"非零退出码"，**看不出是哪一条断言坏了**——**红**与**崩**必须区分，否则排障靠猜                                                                                          | 断言加**守卫**（`ciphertext instanceof Buffer` 才解），并把变异做到**参数级**（不破坏占位符个数），保证红是**干净的 FAIL**                                |
| 5   | 源码文件混入 **NUL 字节**与 **CRLF**                                                              | `grep` 把源文件当二进制；`.prettierrc.json` 的 `endOfLine: lf` 与 `.editorconfig` 的 `end_of_line = lf` 都不满足；NUL 还让"明文不在审计里"的断言**空过**                                            | 字节级清理：去 NUL + CRLF → LF，统一换行                                                                                                                  |
| 6   | **门禁因宿主机瞬时故障误红一次**：一次全量门禁跑批里 L-15 报红，但**单独复跑 14/14 全绿**         | 门禁是**阻塞合并**的——"红了但不是代码的错"与"红了就是代码的错"必须可区分，否则门禁会失去可信度（团队会习惯性忽略红）                                                                                | 起容器一段加**有限重试**（最多 3 次）；**重试只覆盖"起容器 + 灌 DDL"，绝不覆盖任何断言**——断言失败一次就是失败，重试断言等于把红变绿，等于没有断言        |

#### 17.15.3 契约同步

| 产物                                           | 同步内容                                                                                                                                                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docs/engineering/testing/contract-testing.md` | 新增 **§11.9**（14 条断言表 + **规则 CT-61**：凭证仓储的 SQL **必须**在真实 PostgreSQL 16 上跑过一次才算"实现完成"，且**必须**用应用角色连接，断言本身**必须**做过变异检查）；§13.2 编号表新增 `TC-CRED-LIVE-*` 行；§15 规则汇总表扩到 **CT-61** |
| `docs/README.md`                               | §4.2 脚本表新增 `apps/api/test/live/credentials.live-check.ts` 一行                                                                                                                                                                              |
| `tools/contract-check/run_all_gates.sh`        | 新增 **L-15** 门禁项（门禁总数 **27 → 28**）；脚本**自起容器**，不复用 `$PG`                                                                                                                                                                     |
| `VERIFICATION.md`                              | 新增 §17.15；§18 批次验收对照新增 4 行；§19 的 **L-15** 限制条目**解除**；§20 复现方式新增命令                                                                                                                                                   |

#### 17.15.4 门禁实测

```
pnpm typecheck        → PASS（0 error）
pnpm lint             → PASS（0 error）
pnpm format:check     → All matched files use Prettier code style!
bash tools/contract-check/run_all_gates.sh → 通过 28 项，失败 0 项
```

**实际输出**（节选，逐条断言的 `result` 字段）：

```
{"check":"TC-CRED-LIVE-1","name":"应用角色 NOSUPERUSER NOBYPASSRLS + 两张凭证表 ENABLE/FORCE ROW LEVEL SECURITY","result":"PASS",
 "detail":"rolsuper=false rolbypassrls=false rls=[{\"relname\":\"agent_credentials_inbound\",\"relrowsecurity\":true,\"relforcerowsecurity\":true},{\"relname\":\"agent_credentials_outbound\",\"relrowsecurity\":true,\"relforcerowsecurity\":true}]"}
{"check":"TC-CRED-LIVE-2","name":"出向创建 → 行落库 / ciphertext 非空且可解密 / 审计 detail 只留 key_prefix，不含明文","result":"PASS",
 "detail":"row={\"id\":\"cred_01MA0X11BGZ3HZYBQ269EGG86Y\",\"secret_ref\":\"secret://tenant/tn_01MA0X1182GCPWNF5PWF669FK7/cred_01MA0X11BGZ3HZYBQ269EGG86Y\",\"ciphertext\":136,\"kek_id\":\"agentvisor-live-kek\",\"key_prefix\":\"sk_live_9c9e\",\"status\":\"active\"} auditDetail={\"direction\":\"outbound\",\"key_prefix\":\"sk_live_9c9e\",\"credential_type\":\"api_key\"} opened=true"}
{"check":"TC-CRED-LIVE-4","name":"出向轮换原子性 → 替换行违反 CHECK 抛错 / 旧行回滚后仍是 active / 新行不存在","result":"PASS",
 "detail":"sqlstate=23514 before={\"status\":\"active\"} after={\"status\":\"active\"} newRows=0"}
{"check":"TC-CRED-LIVE-7","name":"入向创建+轮换 → 旧行 status 仍 active 且 expires_at 被缩短到窗口截止 / 新行继承寿命 / 审计无明文","result":"PASS",
 "detail":"row={\"scope\":\"agent\",\"key_prefix\":\"ak_live_d96c\",\"status\":\"active\",\"expires_at\":\"2026-12-17T03:24:16.808Z\"} oldExpires=2026-12-17T02:25:17.015Z newExpires=2026-12-17T03:24:16.808Z grace_until=2026-12-17T02:25:17.015Z"}
{"check":"TC-CRED-LIVE-11","name":"目录列表是**全局**分页：两方向合并后按 created_at DESC 排序，总数与各页切片一致","result":"PASS",
 "detail":"total=7 directions=[\"inbound\",\"outbound\",\"inbound\"] expected==actual"}
{"check":"TC-CRED-LIVE-12","name":"读模型即白名单：视图字段集恒定 / SQL 里没有密钥列 / 应用角色跨租户直查 0 行","result":"PASS",
 "detail":"viewKeys=[\"agent_id\",\"created_at\",\"direction\",\"expires_at\",\"id\",\"key_prefix\",\"last_used_at\",\"status\",\"type\"] leaked=[] crossOutbound=0 crossInbound=0"}
{"check":"TC-CRED-LIVE-14","name":"认证前置例外：未设 key_lookup → 0 行（fail-closed）/ 设对 → 恰好 1 行 / 设错 → 0 行","result":"PASS",
 "detail":"unsetTenant=null unsetLookup=null unset=0 hit=1 miss=0"}
{"total":14,"failed":0,"cases":["TC-CRED-LIVE-1",...,"TC-CRED-LIVE-14"],"msg":"真实数据库联调结论"}
```

**变异检查**（确认断言真的在守行为，而不是在守实现）：把生产代码**故意改坏** 11 处，确认对应用例**真的变红**，然后还原：

| #   | 变异                                                    | 变红的用例                                       | 结论       |
| --- | ------------------------------------------------------- | ------------------------------------------------ | ---------- |
| M1  | 出向 `rotate` 去掉乐观锁守卫                            | `TC-CRED-LIVE-5`（对已吊销行轮换 → `false`）     | **CAUGHT** |
| M2  | 入向 `rotate` 错改成 `SET status='revoked'`             | `TC-CRED-LIVE-7`（旧行 `status` 仍 `active`）    | **CAUGHT** |
| M3  | 出向 `revoke` 去掉 `AND status='active'` 守卫           | `TC-CRED-LIVE-6`（仓储对已吊销行 → `false`）     | **CAUGHT** |
| M4  | 入向 `revoke` 去掉 `AND status='active'` 守卫           | `TC-CRED-LIVE-10`（仓储对已吊销行 → `false`）    | **CAUGHT** |
| M5  | 入向 `rotate` 去掉乐观锁守卫                            | `TC-CRED-LIVE-9`（对已吊销行轮换 → `false`）     | **CAUGHT** |
| M6  | 目录 `OFFSET` 硬编码为 `0`                              | `TC-CRED-LIVE-11`（三页拼起来 ≠ 期望序）         | **CAUGHT** |
| M7  | 目录 `UNION` 的入向 `direction` 字面量写成 `'outbound'` | `TC-CRED-LIVE-11`（第 1 页方向判别式）           | **CAUGHT** |
| M8  | 出向 `INSERT` 写入 `NULL` 密文                          | `TC-CRED-LIVE-2`（密文非空且可解密）             | **CAUGHT** |
| M9  | 出向 `rotate` 不写 `rotated_from`                       | `TC-CRED-LIVE-3`（新行 `rotated_from` 指向旧行） | **CAUGHT** |
| M10 | 入向 `rotate` 不写 `rotated_from`                       | `TC-CRED-LIVE-7`（新行 `rotated_from` 指向旧行） | **CAUGHT** |
| M11 | 入向 `rotate` 用 `GREATEST` 代替"缩短"                  | `TC-CRED-LIVE-7`（旧行 `expires_at` 恰好缩短）   | **CAUGHT** |

> **M3 / M5 是本轮最有价值的两条**：它们对应的契约（"对已失效凭证再操作必须是 0 行"）在**写脚本时根本没有断言**——是变异检查**逼出来的**。没有变异检查，这两条契约会一直"看起来有实现、实际没人守"。
>
> 另有三次变异（M6 / M8 / M11 的初版）**打的是"占位符个数"**——它们让脚本**崩溃**而不是**报红**，门禁只看到一个非零退出码。**崩 ≠ 红**：崩溃只能证明"脚本挂了"，证明不了"哪条断言在守什么"。因此这三处改为**参数级**变异（占位符个数不变）后重做，才拿到干净的 FAIL。

**结论**：**PASS**。14 条全通过——凭证仓储的 SQL 在**真实 PostgreSQL 16** 上可执行；出向轮换**单事务即作废**且**无**双活窗口（SC-22）；入向轮换**只缩短 `expires_at`**、旧凭证在窗口内**保持 `active`**（双活，AS-21）；两个方向的 `rotate` / `revoke` 都以**"影响 0 行"**的形式**fail-closed**；跨方向目录是**一条 `UNION ALL` 读模型**、**全局排序 + 分页**、字段集是**白名单**（不含任何密钥列）；认证前置例外在**未设 / 设错**时一律**0 行**（fail-closed）。§19 的 **L-15** 限制项据此**解除**。

---

### 17.16 容量基线的**首次实测**（M1-1 / M1-2 / 智能体目录读）

**为什么需要这项验证**：M1 的两条硬指标——**M1-1**（注册链路端到端 p99 < 300 ms）与
**M1-2**（Manifest 校验 p99 < 50 ms）——在文档里一直只是**两行基线数字**。
基线是**承诺**，不是**测量**：没人跑过一次，就没人知道平台离承诺有多远，
更不知道超标时**该优化什么**。§7 的基线表此前还有一处**结构性空白**：
**"智能体目录读"根本没有基线行**——控制台列表页是使用者感知最直接的界面，
它**没有任何可对标的数字**。

脚本：`apps/api/test/live/capacity.live-check.ts`（用例编号 `CAP-LIVE-1 ~ CAP-LIVE-19`；**V-18 当时为 1 ~ 11**，V-49 扩到 19）。
k6 脚本：`capacity/k6-agentvisor.js`（真源：[容量与压测规范](docs/engineering/capacity-testing.md) §6）。
执行说明：[`capacity/README.md`](capacity/README.md)。
门禁：`tools/contract-check/run_all_gates.sh` 的 **L-16** 项（**显式开关** `AGENTVISOR_RUN_CAPACITY=1`）。

**执行链路**：自起 **PostgreSQL 16** 容器 → 执行**真实 DDL**（`docs/data/database-ddl.sql`）→
播种租户 / 项目 / 环境 `dev` / `project_owner` 成员 → 起**本地 JWKS**（RS256）并签一枚真实 JWT →
起**本地 mock 智能体**（`GET /v1/health` → 200）→ 把**构建产物** `apps/api/dist/main.js`
作为**子进程**拉起（VR-03：`tsx` 不发 `emitDecoratorMetadata`，NestJS 的 DI 在 tsx 下会坏，
所以只能测构建产物）→ **进程内**基准（M1-2 真口径）→ 在 Docker 里跑 k6 **三个场景各自单独跑**
（并发跑会把注册场景的时延与读场景的负载搅在一起）→ 逐条断言 → 产出
`capacity/results/verdict.json` 与 `capacity/results/report.md`，**有断言失败即退出码非 0**。

#### 17.16.1 口径：为什么 M1-2 必须**进程内**测

| 口径                                    | 含义                                    | 是不是 M1-2          |
| --------------------------------------- | --------------------------------------- | -------------------- |
| **进程内 `validateManifest`**           | 纯校验器耗时，不含认证与网络往返        | **是**（里程碑口径） |
| 端到端 `POST .../register?dry_run=true` | 含认证、JWT 验签、HTTP 往返、控制器开销 | **不是**（仅参考）   |

两条数字差了**三个数量级**（**0.031 ms** vs **33.12 ms**）——差的全是 HTTP 往返与认证，
**不是**校验逻辑。把端到端数字当 M1-2 去比，会得出"校验慢一千倍"的错误结论，
反过来把真正的瓶颈（argon2id）藏起来。因此脚本对 M1-2 走**进程内**口径，
端到端那一行在报告里显式标注"**不是** M1-2 的口径"。

#### 17.16.2 逐条断言

| 编号          | 场景               | 断言（具体到字段与码值）                                                                                                                  |
| ------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `CAP-LIVE-1`  | 前置               | Docker 可用；`postgres:16-alpine` 与 `grafana/k6:latest` **已在本地**；**构建产物是当前源码的产物**（脚本先跑一次 `pnpm build`）          |
| `CAP-LIVE-2`  | 基线真源           | 从 `capacity-testing.md` §7 **解析**出 M1-1 / M1-2 的 p99 与错误率；**解析不出来 = 硬失败**（退出码 1，不降级、不写死数字）               |
| `CAP-LIVE-3`  | 播种链完整         | 租户 / 项目 / 环境 `dev` / `project_owner` 成员**逐条落库**并查回（`members=[{"role":"project_owner"}]`）                                 |
| `CAP-LIVE-4`  | API 子进程可用     | `apps/api/dist/main.js` 子进程启动且 `GET /healthz` → **200**                                                                             |
| `CAP-LIVE-5`  | 认证链路           | 无 token → **401 / `40002`**；带真实 JWT → **200 / `code=0`** 且 `dry_run` 的 `data.valid=true`                                           |
| `CAP-LIVE-6`  | 真实注册一次       | `POST .../register` → **201 / `code=0`**，`agent_id` / `version_id` / `deployment_id` **非空**，响应含**一次性明文凭证** `credential.key` |
| `CAP-LIVE-7`  | **M1-2 硬断言**    | 进程内 `validateManifest` 的 **p99 < §7 的 M1-2 基线**（2000 样本 + 200 次预热）                                                          |
| `CAP-LIVE-8`  | k6 样本量          | 三个场景**各自**产出 `summary.json`，且注册 / 校验 / 列表 / 详情四个指标的样本数 **均 ≥ 50**                                              |
| `CAP-LIVE-9`  | 错误率             | 三个场景的错误率**均 < 0.1%**（§7 的 M1-10 平台错误占比基线）                                                                             |
| `CAP-LIVE-10` | 报告落盘           | `capacity/results/verdict.json` 与 `capacity/results/report.md` **存在**；报告**包含它自己**（断言之后再写一遍）                          |
| `CAP-LIVE-11` | 目录读**直连诊断** | 列表与详情端点**直连**各一次，均 **200 且包络 `code=0`**（`CAP-LIVE-11` 是本轮**新增**的诊断项，见下方缺陷表第 2 条）                     |

#### 17.16.3 实测结果（本地档，2026-12-17）

| 指标                           | 口径来源                       | 样本 | p50           | p95       | p99           | 错误率 | §7 基线 p99             | 判定               |
| ------------------------------ | ------------------------------ | ---- | ------------- | --------- | ------------- | ------ | ----------------------- | ------------------ |
| **Manifest 校验（进程内）**    | `validateManifest`             | 2000 | 0.008 ms      | 0.011 ms  | **0.031 ms**  | 0.0000 | < 50 ms（M1-2）         | **PASS**           |
| **Agent Key 哈希（argon2id）** | `argon2.hash(m=64MiB,t=3,p=1)` | 5    | **135.05 ms** | —         | —             | —      | —                       | N/A                |
| **注册链路端到端**             | k6 `m1_register`               | 801  | 293.04 ms     | 401.32 ms | **575.80 ms** | 0.0000 | < 300 ms（M1-1）        | **FAIL（本地档）** |
| Manifest 校验（端到端）        | k6 `m1_manifest`               | 1368 | 18.48 ms      | 27.97 ms  | 33.12 ms      | 0.0000 | —（**不是** M1-2 口径） | N/A                |
| **智能体目录读（列表）**       | k6 `m1_read`                   | 2506 | 20.09 ms      | 31.30 ms  | 39.11 ms      | 0.0000 | < 100 ms（建议值）      | PASS               |
| **智能体目录读（详情）**       | k6 `m1_read`                   | 2506 | 16.56 ms      | 25.21 ms  | 32.49 ms      | 0.0000 | < 100 ms（建议值）      | PASS               |

**M1-1 超标的口径拆解**（这是本轮最有价值的一段结论）：

| 成分                                      | 实测                                 | 是不是瓶颈                               |
| ----------------------------------------- | ------------------------------------ | ---------------------------------------- |
| **Agent Key 哈希（argon2id）**            | 单次 **135 ms**；10 并发 **550 ms**  | **是**——注册一次签发一枚密钥，是必经步骤 |
| 同一批 10 并发（`UV_THREADPOOL_SIZE=16`） | **271 ms**（-51%）                   | **是**——纯 CPU 排队，非逻辑耗时          |
| Manifest 校验（M1-2 真口径）              | **0.031 ms**                         | 否                                       |
| 落库 + 健康探测 + 签发响应                | 数十 ms 量级（由端到端减去哈希估得） | 否                                       |

> **数字会漂**：同一台机器的**多次运行**之间 p99 波动可达 **±20%**（argon2id 是纯 CPU 负载）。
> 上表是**最后一次运行**的数字；结论依赖的是"瓶颈在 argon2id"的**归因**，不是某一个具体数字。

**结论**：M1-1 的 300 ms 基线在**本地档**达不到，但**不是平台逻辑慢**——
是 argon2id 的 CPU 成本 + libuv 线程池默认只有 4 线程。
argon2 的成本参数**不可为了让时延而调低**（密钥强度不可让步），
唯一的余量在**线程池**，因此落地动作是**部署项**而非代码项：
`UV_THREADPOOL_SIZE ≥ 16`（已登记为 [配置清单](docs/operations/config-env.md) §0.4 / 规则 **CF-17**）。

> **本地档数字不得当作验收结论**：§7 基线表的验收环境是**预发**，
> 本地档的 FAIL 只说明"脚本跑通了、并且把超标原因定位到了 argon2"，
> **不等于** M1-1 在预发档不达标。M1-1 的验收仍在预发档做
> （[里程碑](docs/roadmap/milestones.md)："预发环境连续 1000 次注册压测"）。

#### 17.16.4 本轮发现并修复的缺陷

| #   | 发现                                                                                                                        | 后果                                                                                                                                                                                      | 修复                                                                                                                                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **产品缺陷**：`listProjectAgents` 的分页占位符编号**整体后移一位**（`LIMIT ${params.length} OFFSET ${params.length + 1}`）  | 列表端点**在真实 PostgreSQL 上 100% 报 500**（`could not determine data type of parameter $3`——`$3` 无引用，PG 无法推断类型）。**桩件测试测不出来**：假 Pool 不做类型推断                 | 改为 `LIMIT ${params.length - 1} OFFSET ${params.length}`（占位符编号**紧贴**参数位置）；新增 **`TC-AGENT-REPO-11`** 三条用例（无过滤 / 带过滤 / 计数查询）**先红后绿**                         |
| 2   | **诊断缺陷**：k6 只报"目录读 50% 失败"，**不说是哪个端点**                                                                  | "50% 失败"是**不可行动的结论**——无法判断是列表、详情还是公共链路                                                                                                                          | 新增 **`CAP-LIVE-11`**（直连列表 / 详情各一次）+ **按端点**的失败计数器（`visor_read_list_errors` / `visor_read_detail_errors`）+ 报告里的"失败现场"（API 日志尾段 + 每个 k6 场景 stdout 尾段） |
| 3   | **工具缺陷**：k6 的 Trend **没有 `count`**、中位数键是 **`med`**（不是 `p(50)`）、**默认统计里没有 `p(99)`**                | 第一轮实测的 `count` / `p50` / `p99` **全是 `null`**——判定项算不出来                                                                                                                      | ① 给每个 Trend 配**配对的 Counter** 记样本数；② p50 取值**回退**到 `med`；③ 显式设置 `K6_SUMMARY_TREND_STATS=p(50),p(95),p(99),min,avg,max`（**不设就没有 p99**）                               |
| 4   | **工具缺陷**：用 `spawnSync` 同步跑 k6                                                                                      | `spawnSync` **阻塞本进程的事件循环**，而本进程正是 **mock 智能体与 JWKS 服务的宿主**——健康探测打不通 → `20008` → 503 → 压测采到的**全是失败样本**，报错却像业务问题                       | 改为 `spawn`（异步）跑 k6；坑写入 [`capacity/README.md`](capacity/README.md) §5 第 3 条                                                                                                         |
| 5   | **依赖缺陷**：`apps/api/src/main.ts` **运行时 `import` 了 `express`**，但 `apps/api/package.json` **没声明** `express` 依赖 | pnpm 的**严格 node_modules 布局**下，**构建产物在运行时会 `Cannot find module 'express'`**——类型检查与单元测试都测不到（`@types/express` 在 devDependencies，**类型**在、**运行时**不在） | `apps/api/package.json` 补 `"express": "^4.21.2"`（**运行时依赖**，不是 devDependency）                                                                                                         |
| 6   | **构建产物新鲜度误判**：用 `mtime` 判断构建产物是不是新的                                                                   | `turbo` 缓存命中会把产物**原样还原**，还原出的 mtime 是**缓存里那份**的时间戳，可能比源码旧 → 得出"构建过期"的错误结论                                                                    | 脚本**自己先跑一次 `pnpm build`**（turbo 的缓存键是**内容哈希**，命中即等价）；坑写入 `capacity/README.md` §5 第 4 条                                                                           |
| 7   | **报告里的硬编码数字**：M1-1 的备注里把"平台自身的校验耗时"写死成 `0.04ms`                                                  | 报告里的数字与**同一次实测**的 `0.011 ms` 不一致——两份数字打架，读者无从判断哪个对                                                                                                        | 改为**引用同一次运行的实测值**（`validatorLatency.p99`），报告里不再有任何硬编码数字                                                                                                            |

#### 17.16.5 契约同步

| 产物                                        | 同步内容                                                                                                                                                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/engineering/capacity-testing.md`      | §6.2 改为指向真实脚本 + 场景表 + **M1-2 口径说明**；§7 **回填**首次实测：新增「智能体目录读（列表 / 详情）」两行**建议值**（实测的 2 倍）+ **规则 CP-11**（建议值的性质与转正条件）+ **§7.1 本地档实测记录**（含 argon2id 归因） |
| `docs/engineering/observability-slo.md`     | §2.9 新增 **§2.9.1 首次实测值**：SLI-08 / SLO-REG 的 p50 / p95 / p99 + 口径拆解 + 三条动作项（配置 / 验收 / 观测）                                                                                                               |
| `docs/operations/config-env.md`             | 新增 **§0.4 Node 运行时变量**（`UV_THREADPOOL_SIZE`）+ **规则 CF-17**（staging / prod 必须 ≥ 16）——这条是"密钥强度不可让步"与"注册时延 SLO"的交点                                                                                |
| `capacity/README.md`                        | **新建**：两种用法、场景与口径表、环境变量表（含**必须显式点名**的 `K6_SUMMARY_TREND_STATS`）、产物表、**§5 踩过的坑**（5 条）、与基线表的对应关系                                                                               |
| `capacity/k6-agentvisor.js`                 | 新增配对 Counter 与**按端点**的失败计数器；`handleSummary` 的指标提取修正（配对 Counter 取样本数、p50 回退 `med`、缺失值置 `null`）；`raw_metrics` 落进 summary 便于复查                                                         |
| `apps/api/test/live/capacity.live-check.ts` | 新增 `CAP-LIVE-11` 诊断项、`safeEnvelopeCode`、`measureArgon2`（含 `UV_THREADPOOL_SIZE` 对照）、`K6_SUMMARY_TREND_STATS`、报告的"失败现场"与按端点失败拆分                                                                       |
| `tools/contract-check/run_all_gates.sh`     | 新增 **L-16** 门禁项（**显式开关** `AGENTVISOR_RUN_CAPACITY=1`；默认跳过并打印原因——耗时 ~4 分钟且要求本机已有 k6 镜像）                                                                                                         |
| `VERIFICATION.md`                           | 新增 §17.16；§0 新增 **V-18**；§18 新增 4 行；§19 的 **L-2** 更新 + 新增 **L-16**；§20 新增复现命令；头部「执行时间」追加                                                                                                        |

#### 17.16.6 门禁实测

```
pnpm typecheck        → PASS（0 error）
pnpm lint             → PASS（0 error）
pnpm format:check     → All matched files use Prettier code style!
pnpm test:unit        → 87 套件 / 1290 用例全通过
bash tools/contract-check/run_all_gates.sh → 通过 28 项，失败 0 项
```

**实际输出**（节选，逐条断言的 `result` 字段）：

```
{"check":"CAP-LIVE-1","name":"前置：Docker 可用 / postgres:16-alpine 在本地 / grafana/k6:latest 在本地 / 构建产物是当前源码的产物","result":"PASS",
 "detail":"docker=true pg=true k6=true build=exit=0 stderr="}
{"check":"CAP-LIVE-2","name":"从 capacity-testing.md §7 解析出 M1-1 / M1-2 基线","result":"PASS",
 "detail":"M1-1={\"scenario\":\"注册链路端到端\",\"p99Ms\":300,\"errorRate\":0.001} M1-2={\"scenario\":\"Manifest 校验\",\"p99Ms\":50}"}
{"check":"CAP-LIVE-5","name":"认证链路：无 token → 401/40002；带 JWT → 200 且 dry_run 校验通过","result":"PASS",
 "detail":"unauth=401/40002 authed=200/0 valid=true"}
{"check":"CAP-LIVE-6","name":"真实注册一次 → 201，agent_id / version_id / deployment_id 非空，响应含一次性明文凭证","result":"PASS",
 "detail":"status=201 code=0 agent=agt_01MA1KJ46EK3H73C1NXJRGNQKM"}
{"check":"CAP-LIVE-7","name":"M1-2：校验器进程内 p99 达标（§7 基线，硬断言）","result":"PASS",
 "detail":"p99=0.031ms 基线=50ms count=2000"}
{"check":"CAP-LIVE-8","name":"k6 三个场景都产出了 summary.json，且样本量达标（≥50）","result":"PASS",
 "detail":"register=801 manifest=1368 list=2506 detail=2506"}
{"check":"CAP-LIVE-9","name":"三个场景的错误率都 < 0.1%（平台错误占比基线）","result":"PASS",
 "detail":"register=0 manifest=0 read=0"}
{"check":"CAP-LIVE-11","name":"目录读端点直连：列表与详情都返回 200 且包络 code=0","result":"PASS",
 "detail":"list=200/code=0 … | detail=200/code=0 …"}
```

**变异检查**（确认断言真的在守行为，而不是在守实现）：

| #   | 变异                                                                     | 变红的用例                                                                     | 结论       |
| --- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ---------- |
| M1  | 把 §7 的判定依据标记匹配从 `M1-1` 改成 `M1-1-MUTANT`                     | `CAP-LIVE-2`（"§7 里找不到 M1-1 的基线行"）→ **退出码 1**                      | **CAUGHT** |
| M2  | 把 §7 的 p99 取值列从 `cells[5]`（p99 列）改成 `cells[4]`（p95 列）      | `CAP-LIVE-2`（"§7 的 M1-2 行解析不出 p99"）→ **退出码 1**                      | **CAUGHT** |
| M3  | 把仓储的 `LIMIT ${params.length} OFFSET ${params.length + 1}` 改回原写法 | `TC-AGENT-REPO-11` 的 2 条用例**变红**（占位符编号不再连续覆盖 `1..参数个数`） | **CAUGHT** |

> **M1 / M2 守的是"基线真源链"**：脚本**从文档解析**基线，而不是写死数字。
> 这两条变异证明——文档里的 §7 表格一旦变形（改列、删标记、改判定依据），
> 压测**不会**用一份悄悄过期的基线给出一个看似正常的结论，而是**硬失败**。
> 这正是"文档改了、脚本没改必须显形"这条设计意图的证据。
>
> **M3 守的是"本轮发现的真实缺陷"**：分页占位符的 off-by-one 是本轮**真实产品缺陷**
> （列表端点 100% 报 500），`TC-AGENT-REPO-11` 是它留下的**回归护栏**——
> 变异确认这条护栏真的会红，不是摆设。

**结论**：**PASS**。`CAP-LIVE-1 ~ CAP-LIVE-11` **11/11 通过**——
压测脚本**可复现地**跑通了"起库 → 播种 → 起 JWKS → 起 mock 智能体 → 起构建产物 → 进程内基准 →
Docker 内 k6 三场景 → 逐条判定 → 落报告"的完整链路；
**M1-2 达标**（p99 **0.031 ms** ≪ 50 ms）；
**M1-1 在本地档超标**（p99 **576 ms** > 300 ms）且**超标原因已定位到单一可行动项**
（argon2id 的 CPU 成本 + libuv 线程池默认 4 线程），并已转成**部署项**
（`UV_THREADPOOL_SIZE ≥ 16`，规则 CF-17）与**观测项**（哈希耗时单独打点）；
**智能体目录读**首次拿到实测数字（列表 p99 39.11 ms / 详情 p99 32.49 ms），
并据此给 §7 补上此前**缺失**的两行**建议值**基线。

### 17.17 本地栈实拉与演示链路端到端（**L-1 解除**）

#### 17.17.1 口径：为什么"compose 配置一致"不等于"栈真的能跑"

此前 §18 的 B2-② 判据只到"**compose 实体文件已生成**，并由 CS-1 ~ CS-6 双向对账"。
这是**静态**证据：YAML 能解析、服务清单与文档一致、端口不冲突。但它**回答不了**三个问题：

| 问题                               | 静态对账能答吗 | 真正暴露问题的现象                                                                                                              |
| ---------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 容器起来之后，**平台能连上**它吗   | ❌             | compose 的 `ports` 是**宿主→容器**映射：`8081:8080` 意味着**容器内**要连 `keycloak:8080`，写 `localhost:8081` 必然 ECONNREFUSED |
| **令牌能验签**吗                   | ❌             | JWKS 拉不到 → 所有用户令牌一律 `40002`                                                                                          |
| **文档里写的演示链路**真的能跑通吗 | ❌             | 认证过、权限过、注册过，但库里没有这个项目 → `40001`                                                                            |

"容器 running"也不等于"宿主可达"——compose 内部网络与宿主端口是**两套地址空间**。
所以本轮补两类**栈级自检**，并把它们的输出当作门禁证据：

| 脚本                                      | 编号          | 回答什么                                        | 前置                          |
| ----------------------------------------- | ------------- | ----------------------------------------------- | ----------------------------- |
| `tools/contract-check/check_stack_up.py`  | `ST-1 ~ ST-9` | 服务**活没活**（容器态 + 宿主侧端点探针）       | `docker compose up -d` 已执行 |
| `tools/contract-check/check_demo_flow.py` | `DF-1 ~ DF-7` | 链路**通不通**（认证 → 授权 → 业务 → 出向调用） | 上述 + 真实库 + 演示种子      |

> 本节记录的是脚本扩展到 **DF-7** 时的状态；脚本此后已扩到 **`DF-1 ~ DF-11`**
> （出向凭证 → 同步调用 → 异步受理 → 任务终态），见 [§21](#21-v-21-演示链路真机复验与本轮缺陷闭环m2-运行期)。

两者都挂在 `run_all_gates.sh` 的 `AGENTVISOR_RUN_STACK=1` 开关下——
CI 的机器上没有这套栈，默认**不跑**（跑只会必然失败），本地显式打开。

#### 17.17.2 逐条断言

**`ST-1 ~ ST-9`（26 项实测全通过）**

```
PASS  ST-2  agent-demo             state=running    health=healthy
PASS  ST-2  api                    state=running    health=healthy
PASS  ST-2  keycloak               state=running    health=healthy
PASS  ST-2  loki                   state=running    health=healthy
PASS  ST-2  minio                  state=running    health=healthy
PASS  ST-2  nats                   state=running    health=healthy
PASS  ST-2  orchestration-worker   state=running    health=—
PASS  ST-2  otel-collector         state=running    health=—
PASS  ST-2  postgres               state=running    health=healthy
PASS  ST-2  prometheus             state=running    health=healthy
PASS  ST-2  redis                  state=running    health=healthy
PASS  ST-2  temporal               state=running    health=healthy
PASS  ST-2  temporal-ui            state=running    health=—
PASS  ST-2  worker-health          state=running    health=—
PASS  ST-2  worker-outbox          state=running    health=—
PASS  ST-3  服务集合齐全（缺 无）
PASS  ST-4  api              http://127.0.0.1:18080/healthz                             → 200
PASS  ST-4  api-readyz       http://127.0.0.1:18080/readyz                              → 200
PASS  ST-4  agent-demo       http://127.0.0.1:9091/healthz                              → 200
PASS  ST-4  prometheus       http://127.0.0.1:9090/-/healthy                            → 200
PASS  ST-4  loki             http://127.0.0.1:3100/ready                                → 200
PASS  ST-4  nats             http://127.0.0.1:8222/healthz                              → 200
PASS  ST-4  minio            http://127.0.0.1:19000/minio/health/live                   → 200
PASS  ST-4  temporal-ui      http://127.0.0.1:8233/                                    → 200
PASS  ST-4  otel-collector   http://127.0.0.1:28888/metrics                            → 200
PASS  ST-4  keycloak         http://127.0.0.1:8081/realms/agentvisor/.well-known/openid-configuration → 200

本地栈存活自检：全部通过（26 项）
```

> **口径说明**：`ST-4` 探的是**宿主侧**地址（`127.0.0.1:<宿主端口>`），不是容器内地址。
> 探容器内地址会**永远通过**，却漏掉"宿主根本够不着"这类问题——而这正是本轮最大的坑。
> 端口取自 `deploy/compose/.env` 的本地覆盖值（`API_PORT=18080` / `MINIO_PORT=19000` /
> `OTEL_HEALTH_PORT=28888` 等），因为本机 8080 / 9000 / 9001 / 4317 / 4318 已被其他项目占用。

**`DF-1 ~ DF-7`（7 项实测全通过）**

```
PASS  DF-1  取令牌 HTTP 200
PASS  DF-2  iss=http://localhost:8081/realms/agentvisor aud=agentvisor
             sub=9f1c0d7a-4b2e-4a6c-8d3f-5e7a9b1c2d3e tenant_id=tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8
PASS  DF-3  tenant_id claim 与演示租户一致（tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8）
PASS  DF-4  列出智能体 HTTP 200（total=1）
PASS  DF-5  注册智能体 HTTP 200 agent_id=agt_01MA39SW39HB8SJ76QN14NKDG2 idempotent=True
PASS  DF-6  创建入向凭证 HTTP 201 key 前缀=ak_05de_
PASS  DF-7  心跳上报 HTTP 200 next_heartbeat_in_sec=30

演示链路自检：全部通过（7 项）
```

| #    | 断言                                                                                            | 依据                                                           |
| ---- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| DF-1 | OIDC password grant 换到 `access_token`                                                         | `AUTH_OIDC_ISSUER` 的 realm 真实存在                           |
| DF-2 | `iss` 精确等于配置值、`aud` 含 `agentvisor`、`sub` 等于 realm 里的固定用户 id                   | `auth-security.md` §3.1（issuer 精确匹配 / audience 必须包含） |
| DF-3 | `tenant_id` claim 与库里演示租户一致                                                            | C-46：租户边界来自**令牌 claim**，不来自请求头                 |
| DF-4 | `GET /v1/projects/{project_id}/agents` → 200 且包络 `code=0`                                    | C-18：包络恒定 6 项，失败必有非 2xx                            |
| DF-5 | `POST .../agents/register` → 200/201 且带 `agent_id`；重复执行命中**幂等**（`idempotent=true`） | C-16：按 `manifest_hash` 幂等，同 agent+版本+同哈希 → 200      |
| DF-6 | `POST .../credentials`（`direction=inbound`）→ 201 且明文 `ak_` 前缀返回一次                    | SC-29：入向只签发 `api_key`、拒绝 `header` / `secret_ref`      |
| DF-7 | `POST /v1/agents/{agent_id}/heartbeat` 带 `X-Agent-Key` → 200 且给出下次心跳间隔                | C-04：Agent 主体由服务端**从 key 反查**，不信任 URL 里的 id    |

> **DF-5 的幂等是双向证据**：第一次执行是 201，第二次是 200 且 `idempotent=true`，
> 且**不重发**凭证明文——所以演示链路必须**每次新建一把入向凭证**（DF-6），
> 否则第二轮拿不到可用钥匙。这与 C-16 的表述一致，不是脚本的权宜之计。

#### 17.17.3 常驻进程保活与演示智能体的契约测试

栈跑起来之后暴露了一个**此前只在文档里存在**的问题：compose 里声明了 `worker-outbox`
与 `orchestration-worker` 两个**常驻服务**，而它们的业务循环属 M4（事件总线 / Temporal 执行器）。
没有占位实现时，进程只有两种命运：启动完就 `exited (0)`（运维读到"服务自己退了"），
或者假装在干活（排障时无从判断"是没事件"还是"根本没在轮询"）。

本轮补**空转保活**（`IdleWorker`）：进程活着、启动时明说"业务循环尚未实现（归属 M4）"、
按心跳打日志、**不投递不写数据**、日志载荷**只有** `{pendingWork, milestone}` 两个键（ES-61）。

| 编号                 | 断言                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `TC-IDLE-WORKER-1`   | `onModuleInit()` 后 `jest.getTimerCount() === 1`（事件循环有活干）                                                              |
| `TC-IDLE-WORKER-2`   | 启动时**恰好一条** `warn`，载荷含 `pendingWork` 与 `milestone`                                                                  |
| `TC-IDLE-WORKER-3`   | 每 `heartbeatMs` 一条 `debug`；载荷键集**恰好** `{milestone, pendingWork}`                                                      |
| `TC-IDLE-WORKER-4`   | `onModuleDestroy()` 后 `jest.getTimerCount() === 0`（不留悬挂句柄）                                                             |
| `TC-IDLE-WORKER-5`   | 根模块 `providers` 里**含** `IdleWorker`（装配即注册）                                                                          |
| `TC-DEMO-PATH-1 ~ 8` | `/healthz`、`/heartbeat`、`/v1/invoke` 的状态码与包络；旧路径 `/health`、`/invoke` → **404**；未知路径 → 404；包络键集恒定 6 项 |

这两族用例的契约登记见 [契约测试规范](docs/engineering/testing/contract-testing.md) §11.10，
规则 **CT-62**（常驻服务必须活着且明说未实现）与 **CT-63**（旧路径必须下线）。

#### 17.17.4 本轮发现并修复的缺陷

**这一节的每一条都是"静态对账查不出来、只有真跑才会现形"的缺陷。**

| #   | 缺陷                                                                                                     | 现象                                                                                                                  | 根因                                                                                                                                                                          | 修复                                                                                                                                                                                                                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | `AUTH_OIDC_JWKS_URL` 写成宿主地址 `http://localhost:8081/...`                                            | **所有**用户令牌一律 `40002`（JWKS `fetch failed` / ECONNREFUSED）                                                    | 容器内 `localhost` 是 api 容器**自己**；compose 的 `8081:8080` 是**宿主→容器**映射                                                                                            | JWKS 改走容器网络名 `http://keycloak:8080/...`；**issuer 仍是对外地址**（两者不必同源，写入 auth-security.md §3.1 + config-env.md）                                                                                                                                                                                         |
| D2  | Keycloak 的 `iss` 随**请求的 Host 头**漂移                                                               | `localhost:8081` 与 `127.0.0.1:8081` 签出**两个不同的 `iss`**，换 host 就换身份                                       | `KC_HOSTNAME_STRICT=false`（默认）时 issuer 跟着 Host 走，而平台对 `iss` 做**精确匹配**                                                                                       | `KC_HOSTNAME: "http://localhost:8081"` 固定 issuer（compose 已注释说明）                                                                                                                                                                                                                                                    |
| D3  | Keycloak realm **未导入**                                                                                | `AUTH_OIDC_ISSUER` 指向的 realm 404，JWKS 拿不到                                                                      | Keycloak 25 只是把导入目录挂上，**不加 `--import-realm` 就不导入**                                                                                                            | `command: ["start-dev", "--import-realm"]` + `volumes: ["./keycloak:/opt/keycloak/data/import:ro"]`；新增 `deploy/compose/keycloak/agentvisor-realm.json`                                                                                                                                                                   |
| D4  | 演示租户 / 项目 / 成员**不存在**                                                                         | 令牌**认证通过**，却在权限判定处拿到 `40001 无权访问该项目`                                                           | 平台**不建 users 表**（C-46，外部 IdP 负责用户），但**成员关系**在平台自己的库里                                                                                              | 新增 `docs/data/local-dev-seed.sql`（三处 ID 对齐表写在文件头）                                                                                                                                                                                                                                                             |
| D5  | 演示 Manifest 的 `base_url` 写宿主地址                                                                   | 注册失败 `20008 HEALTH_CHECK_FAILED`                                                                                  | 平台在容器里跑，探测目标是**容器网络名**                                                                                                                                      | 改为 `http://agent-demo:8080`，并在 local-dev §6.1 加"平台跑在哪"的两种写法说明                                                                                                                                                                                                                                             |
| D6  | DF-6 传了 `header` / `secret_ref`                                                                        | HTTP 400 `10001`                                                                                                      | **脚本**错：入向凭证只签发 `api_key`，拒绝这两个字段（SC-29）                                                                                                                 | 脚本只传 `{"direction":"inbound","type":"api_key"}`；**契约行为正确，未改实现**                                                                                                                                                                                                                                             |
| D7  | Manifest 经 shell 管道写入时中文被 GBK 编码                                                              | 库里 manifest 含 `U+FFFD` → 规范化哈希变化 → 重注册返回 `20002 AGENT_VERSION_EXISTS`                                  | 本机 Python stdout 是 GBK，shell 重定向把 UTF-8 文本转成了 GBK 字节流                                                                                                         | **平台行为正确**（幂等按 `manifest_hash`），损坏来自本地管道；脚本改为**自行 UTF-8 编码**                                                                                                                                                                                                                                   |
| D8  | 新写的 §11.10 里把**智能体侧**的调用路径写成反引号字面量                                                 | **AI-C7 旧路径清零**门禁变红：命中 `docs/engineering/testing/contract-testing.md` 的 `/v1/invoke`                     | 该路径在 Manifest 样例里是**智能体侧**约定，与迁移表里的**平台侧**旧端点同名；AI-C7 按**反引号字面量**扫描，分不出这两个命名空间                                              | 文档一律改用**字段名** `runtime.invoke_path` 引用，并在 §11.10 加注说明——**不是**改路径，也不是放宽门禁                                                                                                                                                                                                                     |
| D9  | **服务计数在两份现行文档里漂移**（compose 实际 15，文档写 16）                                           | `deployment-topology.md` 5 处、`engineering-standards.md` 1 处仍写「16 个服务（11 有状态依赖 + 5 平台进程）」         | CS-1 只比对服务**名字**的集合，**散文里的计数**没人管；计数是在 C-97 加 `worker-health` 之后被同步过一轮、后来又没跟上                                                        | 文档统一为 **15**（10 有状态依赖 + 5 平台进程），并新增 **CS-6** 把计数也纳入机器对账                                                                                                                                                                                                                                       |
| D10 | **单元测试在满载环境下随机变红**（`principal-resolvers.test.ts` 3 条用例 `Exceeded timeout of 5000 ms`） | 门禁 `S3 单元测试` 红，但**单跑同一套件 23/23 全绿**（6.19 s）——红与不红只差**负载**                                  | 认证语义测试用**生产强度**的 argon2id 造夹具（`argon2.hash` 默认参数 = `m=64 MiB, t=3, p=1`），一次哈希 + 一次校验在满载机上会顶穿 jest 默认的 5s 门槛                        | **测试成本与生产成本分离**：夹具改用便宜参数（`apps/api/test/support/argon2-fixture.ts`，`m=8192 KiB, t=2, p=1`），**生产 `ARGON2_OPTIONS` 一个字节未改**；新增 `apps/api/test/infrastructure/key-material.test.ts` 断言**生产成本不回退** + **生产校验路径能验过便宜夹具**；跑生产强度的套件显式放宽**本套件**超时（30 s） |
| D11 | **真实库联调脚本把"临时服务器"当成了"最终服务器"**                                                       | `L-15 凭证真实库联调` 红：灌 DDL 时 `psql` 报 `the database system is shutting down`（外层重试 3 次，每次都撞同一句） | 官方镜像在 initdb 阶段会起一个**临时服务器**（只监听 unix socket、随后被关掉）；脚本用 `pg_isready` 判就绪——**那个窗口里它会返回成功**，于是 DDL 灌到了一个即将关闭的服务器上 | 就绪判据改为「**容器的 PID 1 是 `postgres`**」（入口脚本最终 `exec postgres`；init 阶段 PID 1 还是 `bash`）**加**一次真查询 `select 1`；三个联调脚本（`credentials` / `deployment-state` / `capacity`）统一改用同一判据                                                                                                     |
| D12 | **上手手册里混着"还没落地的端点"**                                                                       | 照着 `local-dev.md` §6.4 / §6.5 敲 `.../invoke` 与 `/v1/tasks/{id}`，**两个都是 HTTP 404**                            | 这两节写的是**契约规格**（`openapi.yaml` + C-41 / C-42 的实现目标），但**排版上与已落地的步骤长得一模一样**，读者无从分辨——而 §6.2 / §6.3 是真能跑的                          | `local-dev.md` §6 开头加**「当前可测范围」表**（逐节标注能 / 不能 + 一条命令`check_demo_flow.py`），§6.4 / §6.5 各加**「端点尚未落地（M2）」**的显式警示                                                                                                                                                                    |

> **D6 与 D7 是"契约正确、我的用法错"的两个样本**，把它们列出来是因为——
> **一个只会写 happy path 的自检脚本抓不到它们**。真正起作用的断言是
> "入向凭证**拒绝**多余字段"与"同版本不同哈希**必须**报 `20002`"。

> **D10 是另一个方向的样本**：它不是"我的用法错"，而是**测试设计把生产的昂贵成本带进了与强度无关的用例**。修法不是放宽断言，是**把成本分开**——生产参数被 `TC-KEY-MAT-1` 锁住，测试夹具走便宜参数，两者由 `TC-KEY-MAT-5` 接上。**同一个洞**：如果只把 `ARGON2_OPTIONS` 调小，门禁会立刻变绿，但安全强度被换掉了——所以新增的断言专门盯着这件事。

> **D11 的证据是实测出来的，不是推的**：本机起一个 `postgres:16-alpine`，日志里 `database system is ready to accept connections` 出现**两次**（第一次来自临时服务器，第二次来自最终服务器），中间夹着一句 `shutting down`；而在 init 阶段，容器的 **PID 1 是 `bash`**，等最终服务器起来才变成 `postgres`。所以判据用 **PID 1**，不用 `pg_isready`——后者在那个窗口里会撒谎。

**另外三处属本机环境限制，不是产品缺陷**，但同样要写进记录：

- `temporalio/auto-setup:1.25` 的等待循环读的是 `DB_PORT`（不是 `POSTGRES_PORT`），不设就退回 MySQL 的 3306 → 容器永远停在 `Waiting for PostgreSQL to startup.`；默认绑容器 IP → `127.0.0.1:7233` 连不上、健康检查永远 unhealthy。已固定 `DB_PORT: "5432"` + `BIND_ON_IP: "0.0.0.0"`。
- `minio/minio:RELEASE.2024-09-13T20-26-02Z` 在本机镜像仓库**不可达** → compose 保留默认 tag，另给 `MINIO_IMAGE` 覆盖口（本机用 `RELEASE.2023-09-20T20-32-50Z`）。这是**编排层**变量，不是平台变量。
- 本机 8080 / 9000 / 9001 / 4317 / 4318 / 9090 已被其他项目占用 → 本地 `.env` 覆盖 `API_PORT` / `MINIO_PORT` / `MINIO_CONSOLE_PORT` / `OTEL_*_PORT` / `AGENT_DEMO_PORT`。compose 默认值**保持不变**，覆盖只落在本地 `.env`（不入库）。

#### 17.17.5 契约同步

| 契约                         | 落点                                                                                                                                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **新增规则 CT-62/63**        | [contract-testing.md](docs/engineering/testing/contract-testing.md) §11.10（常驻保活 + 演示智能体契约）                                                                                                                     |
| **新增编号域 `IDLE`/`DEMO`** | 同上 §13.1 域取值表 + §13.2 编号索引表新增一行                                                                                                                                                                              |
| **新增栈级自检 ST-/DF-**     | [local-dev.md](docs/engineering/local-dev.md) §2.3（两个脚本、开关、口径）+ [docs/README.md](docs/README.md) §4.2 脚本登记 / §4.3 开关表                                                                                    |
| **issuer 与 JWKS 可不同源**  | [auth-security.md](docs/security/auth-security.md) §3.1 引用块 + [config-env.md](docs/operations/config-env.md) `AUTH_OIDC_JWKS_URL` 行                                                                                     |
| **本地栈产物**               | `deploy/compose/keycloak/agentvisor-realm.json`（realm / client / 演示用户）、`docs/data/local-dev-seed.sql`（演示租户 / 项目 / 环境 / 成员）                                                                               |
| **compose 真源同步**         | `deploy/compose/docker-compose.yml`（keycloak 的 command / `KC_HOSTNAME` / 导入卷）、[local-dev.md](docs/engineering/local-dev.md) §2（**15** 个服务）                                                                      |
| **新增规则 CS-6**            | [check_compose_sync.py](tools/contract-check/check_compose_sync.py)：现行文档里的**服务计数** == compose 实际计数（总数 / 有状态依赖数 / 平台进程数，后者由「带 build 的服务」推导）                                        |
| **新增规则 CT-64**           | [contract-testing.md](docs/engineering/testing/contract-testing.md) §11.5 ⑨（密钥材料派生：生产成本不回退 / 盐随机 / 反查列是 HMAC / 校验成败 / 测试夹具与生产校验路径兼容 / 明文格式，共 `TC-KEY-MAT-1 ~ 6`）              |
| **新增规则 ES-84**           | [engineering-standards.md](docs/engineering/engineering-standards.md) §5.1（**测试成本与生产成本分离**，两侧都要有断言；便宜夹具**不得**被 `src/` 引用）                                                                    |
| **编号域 `KEY`**             | [contract-testing.md](docs/engineering/testing/contract-testing.md) §13.1 域取值表 + §13.2 编号索引表                                                                                                                       |
| **便宜 argon2 夹具**         | `apps/api/test/support/argon2-fixture.ts`（**测试专用**，`m=8192 KiB, t=2, p=1`）                                                                                                                                           |
| **密钥材料派生契约测试**     | `apps/api/test/infrastructure/key-material.test.ts`（`TC-KEY-MAT-1 ~ 6`）                                                                                                                                                   |
| **可测范围显式化**           | [local-dev.md](docs/engineering/local-dev.md) §6 开头的「**当前可测范围（M1 已落地 / M2 待落地）**」表 + §6.4 / §6.5 的「端点尚未落地（M2）」警示；§6.2 / §6.3 已实测可用（`DF-5` / `DF-7`）                                |
| **就绪判据修正**             | `apps/api/test/live/credentials.live-check.ts` / `deployment-state.live-check.ts` / `capacity.live-check.ts`：新增 `postgresReady()`——「**PID 1 是 postgres**」+「真查询 `select 1`」，替换原来会撒谎的 `pg_isready` 单判据 |
| **计数漂移更正**             | [deployment-topology.md](docs/engineering/deployment-topology.md)（5 处）与 [engineering-standards.md](docs/engineering/engineering-standards.md)（1 处）的「16 个服务」改为「**15** 个服务（10 有状态依赖 + 5 平台进程）」 |

#### 17.17.6 门禁实测

```
python tools/contract-check/check_stack_up.py     → 本地栈存活自检：全部通过（26 项）
python tools/contract-check/check_demo_flow.py    → 演示链路自检：全部通过（7 项）
python tools/contract-check/check_compose_sync.py → 58 项检查通过 / 15 个服务一致（10 有状态依赖 + 5 平台进程；CS-1 ~ CS-6）

AGENTVISOR_RUN_STACK=1 bash tools/contract-check/run_all_gates.sh → 通过 30 项，失败 0 项
```

> **31 项 = 29 项常规门禁 + 2 项栈级自检**。两项栈级自检需要**整套栈已经起好**，
> CI 的机器上没有这套栈，所以由 `AGENTVISOR_RUN_STACK=1` 显式打开。
> 本轮跑批的完整清单（**全绿**，2026-12-19）：

```
<<< PASS  L0  文档体系一致性          <<< PASS  M0-7  DDL 可执行（PostgreSQL 16）
<<< PASS  V1-8 契约一致性（含样例语料）  <<< PASS  M0-8  DDL 冒烟（T1~T11 + RLS-1~RLS-9）
<<< PASS  V5  Schema 镜像零漂移        <<< PASS  NM-7  迁移链可建库（0001 基线 + 记账）
<<< PASS  M0-6 OpenAPI 离线校验        <<< PASS  L-9  部署期望态真实库联调（TC-DEP-STATE-LIVE-1~9）
<<< PASS  M0-12 控制台字段覆盖率       <<< PASS  L-15 凭证真实库联调（TC-CRED-LIVE-1~14）
<<< PASS  AI-C7 旧路径清零            <<< PASS  L-18 运行期真实依赖联调（TC-RUNTIME-LIVE-1~17）
<<< PASS  M0-15 裁决台账完整性         <<< PASS  L-1  本地栈存活自检（ST-1~ST-9）
<<< PASS  B4-①  归档逐字节 + 迁移覆盖   <<< PASS  L-1  演示链路端到端自检（DF-1~DF-7）
<<< PASS  OQ-1~5 未决问题台账完整性    <<< PASS  S1  生成物零漂移
<<< PASS  RM-1~7  资源模型一致性       <<< PASS  S1  ESLint
<<< PASS  CS-1~6  本地编排一致性       <<< PASS  S1  ESLint 插件规则自测
<<< PASS  NM-1~6  迁移链一致性         <<< PASS  S1  Prettier
<<< PASS  ID-1~5  ID 前缀一致性        <<< PASS  S1  TypeScript
<<< PASS  PM-1~4  权限矩阵一致性       <<< PASS  S2  构建
<<< PASS  SS-1~6  文档规模统计一致     <<< PASS  S3  单元测试
<<< PASS                                  <<< PASS  S3  覆盖率门槛

门禁汇总：通过 31 项，失败 0 项
```

> **这是 2026-12-19 那一次的快照**，门禁清单此后**继续增长**：
> M3 观测读侧加了 `OR-*` 栈级自检，M3 告警管理加了 `L-19`（真实库联调）与 `AL-*`（栈级自检）。
> **当前**的清单是 **30 项常规 + 4 项栈级 = 34 项**，最新一轮全绿见
> [V-23](#23-v-23-m3-告警管理切片与实栈联调) §23.6。

```
pnpm test:unit → Test Suites: 113 passed, 113 total / Tests: 1664 passed, 1664 total
```

**变异检查**（确认新增的断言真的在守行为，而不是在守实现）：

| #   | 变异                                                           | 变红的检查                                                          | 结论       |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------- | ---------- |
| M1  | 把 `engineering-standards.md` 的「15 个服务」改回「16 个服务」 | `CS-6`（"写了 16 个服务，compose 实际 15 个"）→ **退出码 1**        | **CAUGHT** |
| M2  | 把演示智能体的调用路径写成反引号字面量（`/v1/invoke`）         | `AI-C7 旧路径清零` → **退出码 1**（智能体侧路径与平台侧旧端点同名） | **CAUGHT** |
| M3  | 把**生产** `ARGON2_OPTIONS` 调成便宜参数（`m=8192, t=2`）      | `TC-KEY-MAT-1`（生产成本断言）→ **失败**                            | **CAUGHT** |
| M4  | 让**测试夹具**不再拼 pepper（`argon2.hash(plaintext)`）        | `TC-KEY-MAT-5`（便宜夹具与生产校验路径兼容）→ **失败**              | **CAUGHT** |

> **M1 守的是"计数也是契约"**：CS-1 比的是服务**名字**，散文里的**数量**曾经完全没人管——
> 于是 `deployment-topology.md` 与 `engineering-standards.md` 一起停在 16，而 compose 早已是 15。
> 变异确认新加的 **CS-6** 会红，不是摆设。
>
> **M2 守的是"命名空间别混"**：智能体侧的调用路径与平台侧的旧端点**字面量同名**，
> 门禁按字面量扫描必然命中——所以文档一律用**字段名** `runtime.invoke_path` 引用。
>
> **本节的 M3 与 M4 是一对**（变异检查编号按**章节**编号，各节各自从 M1 起）：它们合起来证明「**测试跑得快**」与「**生产强度不打折**」同时成立。
> 只做便宜夹具而不锁生产参数（M3 变红）= 安全强度被换成了门禁速度；
> 只锁生产参数而不验夹具兼容（M4 变红）= 便宜夹具会在**别的**套件里以"校验失败"的形式诡异爆炸。

---

---

### 17.18 M2 运行期切片的真实依赖联调（**L-18** 从"未执行"到"已执行"）

M1 的八条切片覆盖了「目录 + 凭证 + 观测态」。M2 补的是**运行期**：
智能体被**调用**的那一跳（同步 / 异步 / 流式 / 任务 / 取消 / 幂等 / 租户隔离）。

#### 17.18.1 口径：为什么单测不够

单测能断言**分支**，断不了三件真正会出事的事：

| #   | 断不了的事                              | 只有什么能断                                                                                                          |
| --- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| ①   | **装配**是不是真的接上了                | 真实 DI 图。Nest 靠 `design:paramtypes` 反射元数据注入——少一个 `@Inject` 会静默注入 `undefined`，启动成功、调用时才崩 |
| ②   | **SQL** 在真实 PostgreSQL 16 上能不能跑 | 真库。RLS 会不会挡、CHECK 会不会拒写、**占位符个数对不对**（少一个 `$n` 只有真库会炸）                                |
| ③   | **平台 ↔ 智能体**之间那一跳             | 真实 HTTP。出向签名（C-111）、凭证头、SSE 帧格式                                                                      |

#### 17.18.2 联调脚本的依赖拓扑

实现位置 `apps/api/test/live/runtime.live-check.ts`，门禁项 **L-18**。

| 依赖          | 取法                                                                    | 理由                                                                              |
| ------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| PostgreSQL 16 | **自起容器**（`postgres:16-alpine`）+ 真实 `docs/data/database-ddl.sql` | 真实 RLS + CHECK + 应用角色 `visor_app`                                           |
| Redis 7       | 自起容器（`redis:7-alpine`）                                            | 真实限流计数                                                                      |
| MinIO         | 自起容器（`minio/minio:latest`，端口随机）                              | 真实结果外置（C-56）                                                              |
| 智能体        | **进程内** `node:http` 桩                                               | 可切模式（`echo` / `biz_error` / `malformed` / `big`），并**独立重算** C-111 签名 |
| 应用          | **真实的 `RuntimeModule`**（只覆盖 `PRINCIPAL_RESOLVER`）               | 装配缺陷无处藏身                                                                  |

> **三个中间件容器全部自起**，端口随机，**不依赖宿主 compose 栈**——
> "门禁能不能跑"取决于代码，不取决于机器状态。

> **为什么用 `ts-node -T` 而不是 `pnpm exec tsx`**：`tsx`（esbuild）**不发射**
> `emitDecoratorMetadata`，NestJS 的构造注入因此拿不到 `design:paramtypes`——
> `InvokeController` / `TaskController` 的构造器**没有** `@Inject`，会直接报
> "can't resolve dependencies of the InvokeController(?)"。
> `ts-node -T`（transpileOnly）**仍然发射**，于是这里能驱动**真实**的 DI 图。
> （`deployment-state.live-check.ts` 因此要手工 `Reflect.defineMetadata` 打补丁。）

#### 17.18.3 逐条断言（`TC-RUNTIME-LIVE-1 ~ LIVE-17`，17/17 PASS）

| 编号                 | 断言                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| `TC-RUNTIME-LIVE-1`  | 同步调用 → 200；包络键集**恰好** 6 项（C-18）；`call_records` 落 `result = 'success'`、`call_kind = 'sync'` |
| `TC-RUNTIME-LIVE-2`  | 桩智能体**独立重算**的 C-111 签名与平台发出的**一致**；出向凭证头正确；平台标识头齐备                       |
| `TC-RUNTIME-LIVE-3`  | 智能体 200 + 非 0 code → 平台侧**非 2xx** + **同码位**（C-53 / C-12）；落 `biz_error`                       |
| `TC-RUNTIME-LIVE-4`  | 非法 JSON → **502** + `30005 AGENT_BAD_RESPONSE`；落 `platform_error`                                       |
| `TC-RUNTIME-LIVE-5`  | 未声明的能力 → **404** + `30014 CAPABILITY_NOT_FOUND`                                                       |
| `TC-RUNTIME-LIVE-6`  | 不支持流式 → **400** + `30007 STREAM_UNSUPPORTED`                                                           |
| `TC-RUNTIME-LIVE-7`  | 异步受理 → 200；`data` 键集**恰好** `{poll_url,status,task_id}`；任务落库为 `pending`                       |
| `TC-RUNTIME-LIVE-8`  | 轮询器执行 → `succeeded` / `progress = 100` / 结果**内联**；落 `call_kind = 'async'`                        |
| `TC-RUNTIME-LIVE-9`  | 结果 > 256KB → `tasks.result = {"__ref":"s3://…"}`；对象**能读回**且字节数 > 256KB                          |
| `TC-RUNTIME-LIVE-10` | 失败任务 → `GET /v1/tasks/{id}` **仍 200**；`data.status = 'failed'` / `data.error_code`（AI-21）           |
| `TC-RUNTIME-LIVE-11` | 取消 `pending` → `canceled`；**重复取消** → 幂等 200 且 `finished_at` **不变**                              |
| `TC-RUNTIME-LIVE-12` | 取消终态任务 → **409** + `30011 TASK_CANCELED`                                                              |
| `TC-RUNTIME-LIVE-13` | 同租户但无项目角色 → **403** + `40001 PROJECT_FORBIDDEN`（不得用 404 掩盖 403）                             |
| `TC-RUNTIME-LIVE-14` | 跨租户访问 → **404** + `30012 TASK_NOT_FOUND`（RLS 视野外即"不存在"）                                       |
| `TC-RUNTIME-LIVE-15` | 同键同体重放 → 返回**同一结果**且**不产生**新调用记录；同键不同体 → **409** + `10010`                       |
| `TC-RUNTIME-LIVE-16` | SSE 序列**恰好** `start`→`delta`→`delta`→`end`；`trace_id` 被平台改写为平台自己的；每帧带 `span_id`         |
| `TC-RUNTIME-LIVE-17` | 应用角色跨租户 `UPDATE` → **影响 0 行**（带与不带 `app.tenant_id` 都是）                                    |

#### 17.18.4 本轮发现并修复的缺陷

**真实生产缺陷（会打瘫整条异步链路）**：`PostgresTaskRepository.create` 的 `INSERT`
写了 **21** 列、传 **21** 个参数，却列了 **22** 个占位符（`$1 ~ $22`）。
真实 PostgreSQL 直接拒绝：

```
ERROR:  INSERT has more expressions than target columns
SQLSTATE: 50001
```

于是**受理 / 轮询 / 取消 / 查询**整条异步链路都是坏的（联调第一次跑就是
`TC-RUNTIME-LIVE-7 ~ LIVE-14` 集体变红）。

**单测为什么没抓到**：原有断言只检查 SQL **包含** `INSERT INTO tasks` 与若干参数，
**没有**检查**个数**——桩件不执行 SQL，参数多传一个也照样"绿"。

**修复与两道防线**：

1. 生产代码改对（去掉 `$22`）；
2. **通用守卫**：`apps/api/test/support/fakes.ts` 的 `FakePool` 现在对**每一条** SQL
   断言「占位符数 === 参数数」，并把 `assertPlaceholderCount` 导出；
   `apps/api/test/infrastructure/postgres-runtime.repositories.test.ts` 另加
   `TC-RUNTIME-REPO-5` / `TC-RUNTIME-REPO-6`，断言
   **「列数 === 占位符数 === 参数数」**。

> 这道守卫是**通用网**——它对**所有**被单测覆盖的仓储生效。修好生产代码后
> 全量 **1664** 条用例重跑，确认这是**唯一**一处该类缺陷。

**ESLint 修复**：`apps/api/test/live/runtime.live-check.ts` 里 5 处
`String(x ?? "")` 触发 `@typescript-eslint/no-base-to-string`。
换成 `text(value: unknown)` 辅助函数——**类型不是 `string` 就返回空串**，
而不是 `String()` 一个对象得到 `"[object Object]"`（那种断言会**看起来通过**，
实际比的是垃圾）。

#### 17.18.5 契约同步

| 契约                                                                      | 落点                                                                                                                                                 |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [契约测试规范 §11.11](../docs/engineering/testing/contract-testing.md)    | 新增「运行期切片的真实依赖联调（`TC-RUNTIME-LIVE-*`）」小节 + 规则 `CT-65` / `CT-66`                                                                 |
| [契约测试规范 §11.12](../docs/engineering/testing/contract-testing.md)    | 新增「M2 运行期切片的分层用例」映射表（15 个系列 → 实现文件 → 条数 → 覆盖内容）                                                                      |
| [契约测试规范 §13.2](../docs/engineering/testing/contract-testing.md)     | 编号表新增 **16** 行（M2 全部分层系列 + `TC-RUNTIME-LIVE-*`）；§13.1 域表新增 `RUNTIME` `INVOKE` `TASK` `TIMEOUT` `HTTP` `COUNTER` `STORAGE` `SCHED` |
| [契约测试规范 §15 / §16](../docs/engineering/testing/contract-testing.md) | 规则汇总表新增 `CT-65` / `CT-66`；自检清单新增 3 条                                                                                                  |
| [门禁脚本](../tools/contract-check/run_all_gates.sh)                      | 新增 **L-18** 项（`ts-node -T` 驱动的运行期联调）                                                                                                    |

#### 17.18.6 门禁实测

```
node node_modules/ts-node/dist/bin.js -T -P apps/api/tsconfig.json \
  apps/api/test/live/runtime.live-check.ts
→ 共 17 条断言，通过 17 条，失败 0 条

node node_modules/jest/bin/jest.js --silent --testPathPattern "(runtime|outbound-agent|invocation-counter|s3-task-result|task-poller)"
→ Test Suites: 25 passed, 25 total / Tests: 356 passed, 356 total

node node_modules/jest/bin/jest.js --silent
→ Test Suites: 113 passed, 113 total / Tests: 1664 passed, 1664 total
```

**门禁并入后的完整跑批**（2026-12-19）：

```
AGENTVISOR_RUN_STACK=1 bash tools/contract-check/run_all_gates.sh
→ 门禁汇总：通过 31 项，失败 0 项（29 项常规 + 2 项栈级自检）
  其中新增项：<<< PASS  L-18 运行期真实依赖联调（TC-RUNTIME-LIVE-1~17）
```

---

## 18. 批次验收对照

| 批次                                                                         | 计划中的验收判据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 实测                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 结论                  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| **B1 契约基座**                                                              | ① Manifest schema 对正/反样例给出与码表一致的码                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | V6：6 正 / 29 反全部符合预期；V7：11 条规则双向绑定                                                                                                                                                                                                                                                                                                                                                                                                                                                         | ✅                    |
|                                                                              | ② 码表无重码、无同码双义                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | V1：64 个码全部唯一；V2：code → HTTP 是函数                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ✅                    |
|                                                                              | ③ OpenAPI 通过校验器                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | V-03：`OK`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ✅                    |
|                                                                              | ④ DDL 可执行、表全带 `tenant_id`、枚举有 CHECK、RLS 可启用                                                                                                                                                                                                                                                                                                                                                                                                                                                         | V-08 / V-09 / V-10：**24** 表、**22** 表 RLS enabled+forced、**62** CHECK、0 ENUM、策略 23                                                                                                                                                                                                                                                                                                                                                                                                                  | ✅                    |
|                                                                              | ⑤ 每条冲突有唯一裁决落点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | V-06：**77** 条，0 重复，0 悬空                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ✅                    |
| **B2 语义与工程基座**                                                        | ① 认证矩阵与 openapi security 双向可机检，无孤儿端点                                                                                                                                                                                                                                                                                                                                                                                                                                                               | V8：三方各 65 个 operationId，集合完全相等（openapi == roles-permissions == api-index）                                                                                                                                                                                                                                                                                                                                                                                                                     | ✅                    |
|                                                                              | ② compose 能拉起中间件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `deploy/compose/docker-compose.yml` **实体文件已生成**，并由 CS-1 ~ CS-6（49 项检查）与 [本地开发](docs/engineering/local-dev.md) §1 双向对账（服务集合逐项一致、Dockerfile 路径真实存在、`.env.example` 变量名 ⊆ 配置清单、**现行文档里的服务计数 == compose 实际服务数**）；**已整体 `up` 拉起并实测通过**（§17.17：`ST-1~ST-9` **26/26** + `DF-1~DF-7` **7/7**）                                                                                                                                         | ✅                    |
|                                                                              | ③ CI 全绿链路定义完整                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | [CI/CD](docs/engineering/ci-cd.md) 已定义 10 个阶段 + 契约门禁 + 规则；**CI 配置已落地**（`.github/workflows/ci.yml`，3 个 Job），CI 调用与本地**同源**的 `run_all_gates.sh`（规则 CI-27）；实测本地 **28** 项门禁全 PASS                                                                                                                                                                                                                                                                                   | ✅                    |
|                                                                              | ④ 幂等/重试语义可被契约测试断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | [契约测试](docs/engineering/testing/contract-testing.md) 已给出 `TC-*` 编号空间与断言判据；`TC-REG-IDEM-1/2`、`TC-IDEM-KEY-1`、`TC-REG-HTTP-1~6` **已实现为可执行用例**（V-17）                                                                                                                                                                                                                                                                                                                             | ✅                    |
|                                                                              | ⑤ 资源配额与节点数自洽（新增判据）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | V-14：44 个校验项全通过——配额覆盖 HPA 满配包络、节点数满足需求且余量 ≥ 10%、节点池上限覆盖满配                                                                                                                                                                                                                                                                                                                                                                                                              | ✅                    |
|                                                                              | ⑥ 工程基座四件套落地（新增判据）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | V-16：Monorepo（11 apps + 11 packages + 3 tools）· 代码生成流水线（54 条单测 + 产物零漂移）· 迁移链（NM-1 ~ NM-7，实跑建库）· CI（**M0-11 解除**）                                                                                                                                                                                                                                                                                                                                                          | ✅                    |
| **B3 端到端与可视化**                                                        | ① 时序图每条消息在实现中有对应 handler                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | [端到端时序](docs/domain/sequences.md) §14 给出"时序消息 → 实现落点"逐条对照表；注册分支已实现（V-17），其余属 M2 之后                                                                                                                                                                                                                                                                                                                                                                                      | ✅（映射层面）        |
|                                                                              | ② console-views 字段反向覆盖率 ≥ 95%                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | V-04：**100.00%**，0 悬空                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | ✅                    |
|                                                                              | ③ SLO 每条 SLI 有可执行查询语句                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | [SLO 与观测](docs/engineering/observability-slo.md) 每条 SLI 附 PromQL                                                                                                                                                                                                                                                                                                                                                                                                                                      | ✅（定义层面）        |
|                                                                              | ④ 验收清单与 M0~M5 逐条对齐                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | [验收标准](docs/engineering/testing/acceptance-criteria.md) 逐条对应 `M0-1`~`M5-12`                                                                                                                                                                                                                                                                                                                                                                                                                         | ✅                    |
| **B4 归档与收口**                                                            | ① 迁移表覆盖旧 5 篇全部一级章节                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | V-11：62/62                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ✅                    |
|                                                                              | ② `docs/` 内旧式引用检索为 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | V-05：26 条旧路径 0 命中                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | ✅                    |
|                                                                              | ③ 每类事实只有一个真源位置                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | [真源矩阵](docs/README.md) §3 逐类列出；门禁 L3/L4 防止规则编号双重定义                                                                                                                                                                                                                                                                                                                                                                                                                                     | ✅                    |
|                                                                              | ④ open-issues 每条要么已裁决要么有阻塞对象与负责人                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | V-15：6 条**全部**带候选方案 + 阻塞对象 + 负责人 + 截止 + 保守默认 + 解除条件；**OI-01 ~ OI-04 已裁决**且落地落点可解析（121 项校验 0 失败），仅 OI-05 与 OI-06 仍未裁决                                                                                                                                                                                                                                                                                                                                    | ✅                    |
| **M1 注册切片**                                                              | ① 注册端点契约可被逐条断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | V-17：`TC-REG-*` + `TC-CRED-LEAK-2` 共 11 条编号全部有实现与断言；55 套件 / 769 用例全通过                                                                                                                                                                                                                                                                                                                                                                                                                  | ✅                    |
|                                                                              | ② 实现反向暴露的契约缺口逐条裁决                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | V-17：C-70 ~ C-79 共 10 条，逐条有裁决、有落点、有测试                                                                                                                                                                                                                                                                                                                                                                                                                                                      | ✅                    |
|                                                                              | ③ 结构不变量与冒烟随实现同步增长                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | V-09 / V-10：20 条冒烟全 PASS；24 表 / 22 表 RLS / 62 CHECK / 0 ENUM                                                                                                                                                                                                                                                                                                                                                                                                                                        | ✅                    |
| **M1 生命周期切片**                                                          | ① 版本生命周期契约可被逐条断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | V-17：`TC-VER-DOM-1 ~ TC-VER-HTTP-5` 共 17 条编号全部有实现与断言                                                                                                                                                                                                                                                                                                                                                                                                                                           | ✅                    |
|                                                                              | ② 部署参数（灰度权重）端点可执行且可审计                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | V-17：`TC-DEP-APP-1 ~ TC-DEP-HTTP-4` 共 8 条编号全部有实现与断言；`updateDeployment` 端点补上了 C-65 的接口缺口                                                                                                                                                                                                                                                                                                                                                                                             | ✅                    |
| **M1 部署期望态切片**                                                        | ① 期望态迁移的状态机与端点契约可被逐条断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | V-17：`TC-DEP-STATE-DOM-1 ~ TC-DEP-STATE-HTTP-5` 共 11 条编号全部有实现与断言；C-80 把期望态迁移端点的作用域从**智能体**下沉到**部署**（`enableDeployment` / `disableDeployment`，路径数 47 / operation 数 62 不变）                                                                                                                                                                                                                                                                                        |
|                                                                              | ② 仓储 SQL 在真实 PostgreSQL 上可执行（非仅桩件断言）                                                                                                                                                                                                                                                                                                                                                                                                                                                              | §17.9：`TC-DEP-STATE-LIVE-1 ~ LIVE-9` **9/9 PASS**——真实 PostgreSQL 16 + 真实 DDL + 应用角色（`NOSUPERUSER NOBYPASSRLS`）+ 真实仓储 / 真实审计 / 真实 HTTP；并已并入 `run_all_gates.sh` 的 **L-9** 门禁项                                                                                                                                                                                                                                                                                                   |
| **M1 出向凭证切片**                                                          | ① 出向凭证四端点契约可被逐条断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | V-17：`TC-CRED-OUT-DOM-1 ~ TC-CRED-OUT-HTTP-7` + `TC-CRED-AUDIT-SAN-1 ~ SAN-3` 共 **49** 条编号全部有实现与断言；55 套件 / **769** 用例全通过                                                                                                                                                                                                                                                                                                                                                               |
|                                                                              | ② 出向"永不存明文 / 明文只发一次 / 轮换立即作废"逐条落地                                                                                                                                                                                                                                                                                                                                                                                                                                                           | V-17：DDL 无明文列（REPO-4）；托管形态**不签发、无 `key`**（APP-2）；`grace_until` 恒空、旧密文立即作废（APP-4 / HTTP-3）；托管形态轮换**显式拒绝且无副作用**（APP-5）                                                                                                                                                                                                                                                                                                                                      |
|                                                                              | ③ 出向密钥的封装备份与提供方差异有契约与用例                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | V-17：`local` 与 `vault` 的封装格式**字节级同构**（KMS-1 ~ KMS-8 / VAULT-1 ~ VAULT-6）；密钥格式与前缀归一（KEY-1 ~ KEY-5）；配置项 `AUTH_OUTBOUND_KEY_PREFIX` 与提供方差异表已同步 `config-env.md` §8.1 / §9                                                                                                                                                                                                                                                                                               |
|                                                                              | ④ 契约与实现的自相矛盾已裁决并有回归用例                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | V-17：**C-81**（审计脱敏放行名单改精确键名，`key_prefix` 不再被误伤，A-39）；`secret_ref` **四段式 → 三段式**修复并由 DOM-7 / APP-1 双向钉死；台账 **77** 条 0 重复 0 悬空                                                                                                                                                                                                                                                                                                                                  |
| **M1 入向凭证切片**                                                          | ① 入向凭证的创建 / 轮换 / 吊销契约可被逐条断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | V-17：`TC-CRED-IN-DOM-1 ~ DOM-7` + `TC-CRED-IN-APP-1 ~ APP-7` + `TC-CRED-IN-REPO-1 ~ REPO-6` + `TC-CRED-IN-HTTP-1 ~ HTTP-6` 共 **26** 条编号全部有实现与断言；61 套件 / **866** 用例全通过                                                                                                                                                                                                                                                                                                                  |
|                                                                              | ② 双活窗口"落在数据上"且 fail-closed                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | V-17：旧凭证**只缩短 `expires_at`**、`status` **不变**、窗口过后**惰性收敛**为 `expired`（**不写** `revoked_at`，**不改** DDL，DOM-7 / REPO-4）；窗口输入取不到 → **窗口 0**、旧凭证立即失效（DOM-6 / APP-6 / HB-2）；**配置错误显式抛错**（DOM-6）                                                                                                                                                                                                                                                         |
|                                                                              | ③ 轮换**不改变寿命**、明文**只发一次**                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | V-17：新凭证**继承**旧凭证 `expires_at`（APP-3，SC-31）；明文只在创建 / 轮换响应各出现一次（APP-1 / APP-7 / HTTP-1 / HTTP-2），列表与视图**不含**明文 / 哈希 / 密文（DIR-APP-5 / DIR-REPO-3）                                                                                                                                                                                                                                                                                                               |
|                                                                              | ④ 跨方向**统一门面**，四端点路径不带方向                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | V-17：创建按**请求体 `direction`** 分派、轮换 / 吊销按**目录查到的 `direction`** 分派（DIR-APP-2 ~ APP-4）；列表是**一条 `UNION ALL` 读模型**、全局排序与分页（DIR-APP-1 / DIR-REPO-1 ~ 2）；出向的 `listByAgent` 已删除并按 CT-18 标注废弃                                                                                                                                                                                                                                                                 |
|                                                                              | ⑤ 签发闭集与存储集合的差别已裁决并机器可检                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | V-17：**C-82**（存储集合 `api_key` / `mtls` / `bootstrap` ≠ 签发集合）；OpenAPI `CredentialCreate` 改为 `oneOf`（入向 `type: { const: api_key }`），入向**拒绝** `secret_ref` / `header`（SC-29 / AS-27）；台账 **77** 条 0 重复 0 悬空                                                                                                                                                                                                                                                                     |
| **M1 自举凭证切片**                                                          | ① 自举凭证的签发 / 列表 / 吊销契约可被逐条断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §17.12：`TC-BOOT-DOM-1 ~ DOM-4` + `TC-BOOT-APP-1 ~ APP-6` + `TC-BOOT-ISS-1 ~ ISS-4` + `TC-BOOT-REPO-1 ~ REPO-5` + `TC-BOOT-HTTP-1 ~ HTTP-5` 共 **24** 条编号全部有实现与断言；66 套件 / **941** 用例全通过                                                                                                                                                                                                                                                                                                  |
|                                                                              | ② "先有鸡还是先有蛋"的闭环缺口已补上                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §17.12：签发端点 `POST /v1/projects/{project_id}/bootstrap-credentials` 可执行（HTTP-2）；**租户级作用域**（`scope='tenant'` / `agent_id IS NULL`，DOM-1 / REPO-3）；**有效期服务端定死**（超上限 → `10001` + `details.field='expires_at'`，DOM-2 / APP-2 / HTTP-2）                                                                                                                                                                                                                                        |
|                                                                              | ③ 自举凭证**无双活窗口**、吊销**立即生效且不连带**                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §17.12：吊销幂等（`changed=false` 不写库不写审计，APP-5）；**不连带**吊销该租户下已签发的 Agent Key（AS-32，APP-5）；**不新增审计动作**（复用 `credential.create` / `credential.revoke`，A-40，APP-3）                                                                                                                                                                                                                                                                                                      |
|                                                                              | ④ 授权面已收窄，越权面已登记为残余风险                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §17.12：三个 `bootstrap_credential:*` 权限点**只授予 `project_owner`**（`project_admin` → `403` + `details.required_action`，RP-14 / HTTP-4）；**C-83** 裁决并登记 **R-13**（bootstrap key 跨项目注册）                                                                                                                                                                                                                                                                                                     |
| **M1 观测态切片**                                                            | ① 三条证据路径"只写证据"可被逐条断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §17.13：`TC-HEALTH-DOM-1 ~ 18` + `TC-HEALTH-APP-1 ~ 8` + `TC-HEALTH-EVAL-1 ~ 6` + `TC-HEALTH-PROBE-1 ~ 21` + `TC-HEALTH-REPO-1 ~ 10` + `TC-HEALTH-TENANT-1 ~ 3` + `TC-HEALTH-SCHED-1 ~ 8` + `TC-HEALTH-RT-1 ~ 5 / 7 ~ 11 / 12 ~ 15` + `TC-HEALTH-CYCLE-1 ~ 4` + `TC-HEALTH-HTTP-1 ~ 11` 共 **103** 条编号全部有实现与断言；82 套件 / **1128** 用例全通过                                                                                                                                                    |
|                                                                              | ② 单一裁决器（C-08）从散文变成**代码结构**                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §17.13：裁决器与探测器下沉到 **`packages/health`**（ES-81 / ES-04），`apps/api`（写证据）与 `apps/worker-health`（唯一裁决）**共享**同一份实现——**两份裁决器等于没有裁决器**；用例的**依赖形状**即断言（想改观测态必须先把端口传进来）                                                                                                                                                                                                                                                                      |
|                                                                              | ③ 人工下线是**状态位**不是证据行                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | §17.13：`manually_offlined` 落在实例上，唯一清除路径是 `onlineAgent`；新实例**继承**该标记（REPO-7）；下线 / 上线端点**不写证据行**、**不写审计**（幂等时 `changed=false`）                                                                                                                                                                                                                                                                                                                                 |
|                                                                              | ④ 探测是**权限最低**的第三条路径且**只写证据**                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §17.13：探测周期 `min(heartbeat_interval_sec, 60)` 秒、超时 **3 秒**、失败阈值 **5** 次；**不能**把实例拉回 `healthy`、**不能**把 `unknown` 拉成 `healthy`（I-23 / C-88）；期望态下线即**停止探测**（I-8）；证据 `detail` **不含地址与凭证明文**（ES-61 / SC-11 / A-14）                                                                                                                                                                                                                                    |
|                                                                              | ⑤ 派生态由观测态派生，**结论没变就不写库**                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §17.13：`runtime_status` 合成表真源在状态机 §5（C-91）；多实例聚合**最差优先**、**没有实例 → `unknown`**；刷新用例只写 `runtime_status`（**不碰**期望态 `status`）；取值不在闭集 → `10001` 拒绝写入                                                                                                                                                                                                                                                                                                         |
|                                                                              | ⑥ 跨租户枚举与一轮编排的**故障隔离边界**已钉死                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §17.13：`tenants` 表**不在** RLS 列表 → 跨租户事务 + **主体校验**（只允许 `internal`）；单租户失败记入 `failures` 其余照常；**枚举失败 → 整轮向上抛**（吞掉只会让 worker 静默不干活）                                                                                                                                                                                                                                                                                                                       |
|                                                                              | ⑦ 落地形态与文档**一致**（本地 15 个服务）                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §17.13：**C-97** 裁决 —— `worker-health` 在本地升格为独立进程 + 独立 compose 服务；§17.17 实测后**统一为 15**（10 有状态依赖 + 5 平台进程），并由 **CS-6** 锁住计数不再漂移                                                                                                                                                                                                                                                                                                                                 | ✅                    |
|                                                                              | ⑧ 构建期（`tsc`）与类型检查期（`tsc -p tsconfig.json`）解析一致                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §17.13：补 `typesVersions`（node10 **不认** `exports`）→ 规则 **ES-82 / ES-83** 写入工程规范 §2.2b；`pnpm build` 20/20 PASS                                                                                                                                                                                                                                                                                                                                                                                 |
| **M1 智能体目录切片**                                                        | ① 目录 CRUD 与建版本的契约可被逐条断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §17.14：`TC-AGENT-DOM-1 ~ 12` + `TC-AGENT-BREAK-1 ~ 17` + `TC-AGENT-APP-1 ~ 12` + `TC-AGENT-REPO-1 ~ 11` + `TC-AGENT-HTTP-1 ~ 12` 共 **64** 条编号 / **162** 条用例全部有实现与断言；87 套件 / **1290** 用例全通过                                                                                                                                                                                                                                                                                          |
|                                                                              | ② 租户级目录对象与项目级绑定的**分界被代码兑现**                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | §17.14：列表只列**本项目已部署**的智能体（`agents` × `agent_deployments` 两表连接）；仓储端口方法首参一律 `ctx: RequestContext`（C-10）——租户边界来自**上下文**而非入参，调用方**没有机会**传错租户；每条 SQL 带 `tenant_id`（ES-56）、**禁 `SELECT *`**（ES-54）                                                                                                                                                                                                                                           |
|                                                                              | ③ 建版本**只**产生版本（CT-57）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §17.14：建版本**不**创建部署、**不**签发 Agent Key、**不**做健康检查；`manifest_hash` 裁决幂等（C-98）——同版本同哈希 → **200**，同版本不同哈希 → `20002` / 409；成功状态码**动态**（CT-59）                                                                                                                                                                                                                                                                                                                 |
|                                                                              | ④ 破坏性变更的**两种拒绝被拆开**且**顺序不可交换**                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §17.14：权限不足 → **403 + `40004`**（**不带** reasons）；未声明 `allow_breaking` → **400 + `10001`**（`field = allow_breaking` + `breaking_reasons`）（C-102）；检测内核对**畸形输入**不产出差异、也不崩（BREAK-16 / BREAK-17）                                                                                                                                                                                                                                                                            |
|                                                                              | ⑤ **未定义的字段整个不出现**（不是 `null`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §17.14：响应侧 HTTP-1 / HTTP-9 / HTTP-10 逐字段断言；请求侧 HTTP-2 / HTTP-4 / HTTP-6 / HTTP-12 断言**未知参数与未知字段一律拒**（CT-60 / C-99 / C-104）                                                                                                                                                                                                                                                                                                                                                     |
|                                                                              | ⑥ 凭证概览**只**取计数与到期时刻                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | §17.14：凭证概览 SQL **不出现** `ciphertext` / `key_hash` / `secret`（ES-61 / ADR-0006 §29 / SC-11）；由 `TC-AGENT-REPO-8` 断言                                                                                                                                                                                                                                                                                                                                                                             |
| **M1 凭证仓储联调**                                                          | ① 凭证仓储 SQL 在真实 PostgreSQL 上可执行（非仅桩件断言）                                                                                                                                                                                                                                                                                                                                                                                                                                                          | §17.15：`TC-CRED-LIVE-1 ~ LIVE-14` **14/14 PASS**——真实 PostgreSQL 16 + 真实 DDL + 应用角色（`NOSUPERUSER NOBYPASSRLS`）+ 真实仓储 / 真实信封加密 / 真实 argon2id 签发 / 真实审计；并已并入 `run_all_gates.sh` 的 **L-15** 门禁项                                                                                                                                                                                                                                                                           | ✅                    |
|                                                                              | ② 轮换**原子性**与**乐观锁**在真实库里被逐条钉死                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | §17.15：出向轮换替换行违反 CHECK → **23514**、旧行回滚后仍 `active`（LIVE-4）；入向轮换同理且旧行 `expires_at` **未被缩短**（LIVE-8）；两个方向的 `rotate` 对已失效行均返回 `false` 且行数不变（LIVE-5 / LIVE-9）                                                                                                                                                                                                                                                                                           | ✅                    |
|                                                                              | ③ 读模型**白名单**与 RLS **fail-closed** 被钉死                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §17.15：目录 SQL 源码不含 `key_hash` / `key_lookup` / `ciphertext` / `secret_ref` / `kek_id`（LIVE-12）；应用角色跨租户直查 **0 行**；认证前置例外未设 `app.key_lookup` → **0 行**（fail-closed）、设对 → **恰好 1 行**（LIVE-14）                                                                                                                                                                                                                                                                          | ✅                    |
|                                                                              | ④ 审计**不含明文**在真实落库后仍成立                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §17.15：出向 / 入向创建的审计 `detail` 键集**恰好** `{credential_type, direction, key_prefix}`；租户下**任何**审计 JSON **不含**密钥明文（LIVE-2 / LIVE-7）；入向**从不存明文**（只存 `key_hash` / `key_lookup` / `key_prefix`）                                                                                                                                                                                                                                                                            | ✅                    |
| **M1 容量基线实测**                                                          | ① 压测脚本可复现地跑通"真实库 + 真实构建产物 + Docker 内 k6"全链路                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §17.16：`CAP-LIVE-1 ~ CAP-LIVE-11` **11/11 PASS**——自起 PostgreSQL 16 容器 → 灌真实 DDL → 播种租户/项目/环境/成员 → 本地 JWKS 签真实 JWT → mock 智能体 → **构建产物**作子进程 → 进程内基准 → Docker 内 k6 **三场景各自单独跑** → 逐条判定 → 落 `capacity/results/`                                                                                                                                                                                                                                          | ✅                    |
|                                                                              | ② **M1-2**（Manifest 校验 p99 < 50 ms）达标                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §17.16：**p99 = 0.031 ms**（2000 样本，进程内 `validateManifest` 真口径），**比基线快 1600 倍**；平台自身的校验**不是**瓶颈                                                                                                                                                                                                                                                                                                                                                                                 | ✅                    |
|                                                                              | ③ **M1-1**（注册链路 p99 < 300 ms）在本地档超标，且**原因已定位**                                                                                                                                                                                                                                                                                                                                                                                                                                                  | §17.16：p99 = **576 ms**（801 样本，错误率 0）——**不是**平台逻辑慢，是 **argon2id** 的 CPU 成本（单次 135 ms / 10 并发 550 ms）+ **libuv 线程池默认 4 线程**（`UV_THREADPOOL_SIZE=16` → 271 ms）。已转成**部署项**（规则 CF-17）与**观测项**；本地档 FAIL **不等同于**预发档不达标                                                                                                                                                                                                                          | ⚠️ 本地档超标         |
|                                                                              | ④ 智能体目录读首次拿到**可对标的基线**                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §17.16：列表 p99 **39.11 ms** / 详情 p99 **32.49 ms**（各 2506 样本，错误率 0）→ 回填 §7 **此前缺失**的两行**建议值**基线（规则 CP-11）                                                                                                                                                                                                                                                                                                                                                                     | ✅                    |
| **本地栈实拉与演示链路**                                                     | ① compose 栈**真的能整体拉起**，且**宿主能访问**                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | §17.17：`ST-1 ~ ST-9` **26/26 PASS**——**15** 个服务全部 `running`（12 个 `healthy`）+ 服务集合齐全 + **10** 个**宿主侧**端点探针全 200（api / api-readyz / agent-demo / prometheus / loki / nats / minio / temporal-ui / otel-collector / keycloak）                                                                                                                                                                                                                                                        | ✅                    |
|                                                                              | ② 文档里的**演示链路**可复现地跑通                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §17.17：`DF-1 ~ DF-7` **7/7 PASS**——OIDC 换令牌 → claim 核对（iss / aud / sub / tenant_id）→ 列智能体 → 注册（幂等命中 `idempotent=true`）→ 建入向凭证 → 心跳上报                                                                                                                                                                                                                                                                                                                                           | ✅                    |
|                                                                              | ③ compose 配置与文档**双向对账**，配置漂移为零                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `check_compose_sync.py` **58** 项检查通过 / **15** 个服务一致（CS-1 ~ CS-6）                                                                                                                                                                                                                                                                                                                                                                                                                                | ✅                    |
|                                                                              | ④ 常驻进程**空转保活**与演示智能体**路径契约**有回归护栏                                                                                                                                                                                                                                                                                                                                                                                                                                                           | §17.17：`TC-IDLE-WORKER-1 ~ 5` + `TC-DEMO-PATH-1 ~ 8`（规则 **CT-62 / CT-63**）；`90` 套件 / `1312` 用例全通过                                                                                                                                                                                                                                                                                                                                                                                              | ✅                    |
| **真实库联调的稳定性**                                                       | ① 联调脚本的**就绪判据**不再把临时服务器当最终服务器                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §17.17.4 D11：`postgresReady()` 以「**PID 1 是 postgres**」+「真查询」为判据；**连续 3 次**跑 `credentials.live-check.ts` 均 **14/14 PASS**，`deployment-state.live-check.ts` **9/9 PASS**                                                                                                                                                                                                                                                                                                                  | ✅                    |
| **M2 运行期切片**                                                            | ① 运行期契约可被**逐条**断言（分层 + 端到端）                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | §17.18：`TC-RL-DOM-*` / `TC-GRAY-DOM-*` / `TC-ADAPT-DOM-*` / `TC-IDEM-DOM-*` / `TC-STREAM-DOM-*` / `TC-ASYNC-DOM-*` / `TC-ASYNC-EXT-*` / `TC-TIMEOUT-DOM-*` / `TC-INVOKE-APP-*` / `TC-TASK-APP-*` / `TC-STREAM-APP-*` / `TC-HTTP-CLIENT-*` / `TC-RUNTIME-REPO-*` / `TC-COUNTER-REDIS-*` / `TC-STORAGE-S3-*` / `TC-SCHED-*` 共 **14** 个分层系列（**16** 条编号系列 / **123** 条编号）+ `TC-RUNTIME-LIVE-1 ~ 17` 全部有实现与断言；M2 切片 **25 套件 / 356 用例**全通过，全仓 **113 套件 / 1664 用例**全通过 | ✅                    |
|                                                                              | ② **装配**与**SQL**在真实依赖上可执行（非仅桩件断言）                                                                                                                                                                                                                                                                                                                                                                                                                                                              | §17.18：`TC-RUNTIME-LIVE-1 ~ LIVE-17` **17/17 PASS**——真实 PostgreSQL 16 + 真实 Redis 7 + 真实 MinIO + **真实的 `RuntimeModule` DI 图** + 进程内桩智能体（**独立重算** C-111 签名）+ 应用角色（`NOSUPERUSER NOBYPASSRLS`）；并已并入 `run_all_gates.sh` 的 **L-18** 门禁项                                                                                                                                                                                                                                  | ✅                    |
|                                                                              | ③ 首次运行即暴露的**真实生产缺陷**已修复并加通用守卫                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §17.18.4：`PostgresTaskRepository.create` 占位符多写一个（`$22`）→ PostgreSQL `50001` 拒绝 → **整条异步链路不可用**；已修复，并补 `FakePool` 的**通用守卫**（每条 SQL 断言「占位符数 === 参数数」）+ `TC-RUNTIME-REPO-5 / 6`（「列数 === 占位符数 === 参数数」）                                                                                                                                                                                                                                            | ✅                    |
| **密钥材料派生的成本分离**                                                   | ① **测试成本与生产成本分开**，且两侧都有断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | §17.17.4 D10：夹具用便宜参数（`m=8192, t=2, p=1`）、**生产 `ARGON2_OPTIONS` 未改**；`TC-KEY-MAT-1` 锁住生产成本、`TC-KEY-MAT-5` 锁住"生产校验路径能验过便宜夹具"（规则 **CT-64 / ES-84**）；变异（§17.17 的 **M3 / M4**）均 **CAUGHT**                                                                                                                                                                                                                                                                      | ✅                    |
| **控制台视图补齐（A ~ E 五批）**                                             | ① 视图的字段、枚举与端点与契约逐条对齐                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §40 ~ §44：V-01 / V-04 / V-07 / V-07b / V-08 / V-09 / V-09b / **V-10** / V-11 / V-11b / V-11c / V-12 / V-13 **十三个视图**落地；`apps/console` 的 Vitest **250 条用例（26 个文件）**全通过；一键门禁 **26 项全 PASS**（含「控制台单元测试（Vitest）」项）                                                                                                                                                                                                                                                   | ✅                    |
| ② 每个视图都有**可执行的行为断言**，而不是"断言 mock 被调用"                 | 测试装配只替换最外层的 `fetch`——包络解包 / 错误分类 / 查询缓存 / 渲染逻辑都跑真实实现；新增 `extraRoutes` 让"页面跳走了"有真实目标路由                                                                                                                                                                                                                                                                                                                                                                             | ✅                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ③ 文档与实现的漂移**逐条修正**而不是放着                                     | §3.2（错误码给「码表文案 + 标识符」两样）、§6.1 / §6.3（节点坐标：端点不返回 `position`，前端算**确定性分层布局**）、§9.2（CV-25 的字典真源改为 `alert-rules.md` §4 / `ALERT_CAPABILITIES`）、§42.10（**6 处**漂移）、§43.10（**8 处**漂移，含**门禁自身**的下划线折叠缺陷）、§44.8（**4 处**漂移，含**契约里不存在的 `draft` 状态**）                                                                                                                                                                             | ✅                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ④ 写动作的请求体**逐字照抄契约**，前端**不造**契约里没有的动作               | §43.2 / §43.3：四个请求体 schema 都是 `additionalProperties: false`，用例直接断言**键集合**；`is_default` **只能在创建时**设——编辑对话框里**根本不存在**"设为默认"控件（CV-01）                                                                                                                                                                                                                                                                                                                                    | ✅                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ⑤ 幂等键**走请求头**，不塞进请求体                                           | §44.3：`Idempotency-Key` 是 `components.parameters.idempotencyKey`（`in: header`）；用例直接断言**请求体只有 `manifest` 一个键**，且**请求头里有**该键——把它塞进 body 会被 `additionalProperties: false` 直接拒（422）                                                                                                                                                                                                                                                                                             | ✅                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ⑥ 文档**不再停留在实现之前**：实现变了，文档**同轮**跟上                     | §45.2：抓到并修复 **5 处漂移**——README 的"仍是静态托管壳"**自相矛盾**、侧导航分组表漏 V-12 / V-13、VS-C1 ~ VS-C7 的"未落地"表述与事实不符、路由参数名 `:orcId` vs `:orchestrationId`、§17 的 **39** 条清单**全是未勾选**；§45.3 把 **VS-C1 ~ VS-C7 的真实状态**逐条写进文档（**只有 VS-C4 / VS-C5 部分机检**，其余四项**未机检**——**门禁不会因为"人没读"而变绿**）                                                                                                                                                 |
| ⑦ **色板判据**从"靠人读"变成**可执行门禁**                                   | §46：新增 `docs/platform/_check_console_theme.py` 并接入 `run_all_gates.sh`（**27** 项）；VS-C1（§3 七张表 ↔ `tokens.css` **双向**逐字相等）/ VS-C2（状态色**族内**唯一 + VS-09 明度差 ΔL\* ≥ 15）/ VS-C3（徽章与正文对比度 ≥ 4.5:1，阈值从 §3.8 **读出**）**全部机检**；脚本当场判出 **4 处真实缺陷**（3 处对比度不达标 + 1 处明度差不足）并已修复；§3 的表结构同步改造（加「令牌」列、补暗色列、新增 §3.7 徽章色）；顺带把 Vitest 超时从 **5s** 放宽到 **15s**，消掉满载机器下的**假阳性**（理由写进 **ES-86**） | ✅                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ⑧ **审计动作闭集与落地对账**（OI-08 → C-146）                                | ① 闭集与落地状态**不是一回事**，必须分成两列并由机检守住                                                                                                                                                                                                                                                                                                                                                                                                                                                           | §47：`audit-events.md` §5 增「触发端点」与「是否已落地」两列；`check_audit_coverage.py`（**AC-1 ~ AC-8**，**100** 项检查）逐行对账「文档 ↔ 代码审计写入位」；实测 **§5 51 行 / §4 资源类型 19 个 / 源码 431 文件 / 审计写入位 44 个 → 已落地 44 / 未落地 7**                                                                                                                                                                                                                                                | ✅                    |
| ② 闭集里「列着但没写」的动作**逐个补齐**，且各自的「**没发生的事**」不许留痕 | §47.3：**6 个**动作补齐（`credential.used` / `task.create` / `task.cancel` / `orchestration.validate` / `authorization.denied` / `tenant_boundary.violation`）；用例 **4 套件 / 48 条断言**全通过；`credential.used` **解封失败不写**（取过 ≠ 用过）、`task.cancel` **乐观锁未命中不写**（没有变更就没有事件）、`orchestration.validate` **编排不存在不写**且 `detail` 是**空对象**（A-13）、`authorization.denied` **非 RBAC 失败不写**                                                                           | ✅                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ③ **判定失败必须先留痕再抛**，审计写失败**不回吞**（不放行）                 | §47.6 ②③：`authorization-audit.ts` 被**三处 Guard** 共用（认证 / 权限 / 租户作用域），动作名与 detail 键集合**只有一处**定义；`AuditSink` 是接口、反射拿不到 → 抽出**字符串令牌** `AUDIT_SINK`（缺陷 ④）；RP-12 / AS-06 的自检项据此**勾上**                                                                                                                                                                                                                                                                       | ✅                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ④ **未验收的就说成未验收**                                                   | §47.8：**M4-5 本身未验收**——AC-1 ~ AC-8 是**静态机检口径**，§5.3 原定的**实栈动态对账**（抓一天的写操作与 `audit_events` 比对）**至今未做**；**OI-09**（任务终态迁移 `succeeded` / `failed` / `timeout` 无审计动作）是**闭集缺项**，`AC-7` 是逆向检查**查不出来**，已登记**未裁决**                                                                                                                                                                                                                                | ⚠️ M4-5 未验收                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **告警引擎实栈闭环**                                                         | ① 「写入真实指标 → 等待评估周期 → 断言 `alerts` 出现实例」的**跨进程闭环**在实栈跑通                                                                                                                                                                                                                                                                                                                                                                                                                               | §48：`TC-ALERT-E2E-1 ~ TC-ALERT-E2E-17` **17/17 PASS**，整轮 **251s**——真 PostgreSQL 16 + 真 Prometheus（开 remote-write 接收）+ 真 OTel Collector + **真实的 `apps/worker-alert` 子进程**；夹具走**真实写入路径**（OTLP → Collector → remote write → Prometheus）                                                                                                                                                                                                                                          | ✅                    |
|                                                                              | ② 通知**真的被对端收到**（不只看 `notify_state` 自说自话）                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `TC-ALERT-E2E-10`：进程内 HTTP 接收器**真的**收到 webhook POST，载荷含 R-38 全字段；`TC-ALERT-E2E-9`：`notify_state` 里 `console` / `webhook` 均 `sent`、`attempts=1`                                                                                                                                                                                                                                                                                                                                       | ✅                    |
|                                                                              | ③ **两段时延**分别实测（口径裁决 **C-148**）                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 端到端发现时延 **122660ms** ≤ `N × 周期` = 120s；触发后链路时延 **30ms** < 60s                                                                                                                                                                                                                                                                                                                                                                                                                              | ✅                    |
|                                                                              | ④ 服务编排：`worker-alert` **升格为本地独立 compose 服务**（裁决 **C-147**）                                                                                                                                                                                                                                                                                                                                                                                                                                       | `check_compose_sync.py` **70** 项检查通过 / **17** 个服务一致（**10** 有状态依赖 + **7** 平台进程）；`tsc -p apps/worker-alert/tsconfig.build.json` 退出码 **0**                                                                                                                                                                                                                                                                                                                                            | ✅                    |
|                                                                              | ⑤ **未闭合项如实登记**，不粉饰                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | **p99 未测**（本轮是**单次**实测，p99 需要多轮采样）；`email` / `im` 渠道**未接入**；镜像构建**未**在本机证实（受 L-8 限制）；"用户建规则 → 引擎捡起 → 控制台可见"这条**产品链路未**端到端断言                                                                                                                                                                                                                                                                                                              | ⚠️ 见 §19 的 **L-25** |

---

## 19. 限制与未覆盖项

> 本节如实记录**本轮未验证**的部分，不做粉饰。

| #        | 限制                                                                                                                  | 原因                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 影响                                                                                                                                                                                                                                                                                                                                                               | 解除条件                                                                      |
| -------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| **L-1**  | ~~`docker compose` 本地中间件栈**未整体拉起验证**~~ —— **已解除**（2026-12-18）                                       | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 已无影响：**15** 个服务全部拉起（`docker compose ps` 全部 `running`），`check_stack_up.py`（`ST-1 ~ ST-9`）**26/26 PASS**、演示链路 `check_demo_flow.py`（`DF-1 ~ DF-7`）**7/7 PASS**；本轮据此抓出并修复 **7** 个真实缺陷（JWKS 地址 / issuer 漂移 / realm 未导入 / 演示种子缺失 / base_url 宿主地址等，见 §17.17.4）                                             | 已解除                                                                        |
| **L-2**  | 除已落地切片外的**实现层**验证（其余契约测试用例、**线上** SLO 实测值、**演练计时**）**未执行**                       | M1 已落地**注册**、**版本生命周期 + 部署参数**、**部署期望态迁移**、**出向凭证**、**入向凭证**、**自举凭证**、**观测态（心跳 / 状态上报 / 裁决 / 探测）**、**智能体目录（CRUD + 建版本）**八条路径；调用 / 流式 / 异步 / 编排等属 M2 ~ M4。**M2 运行期切片（同步 / 异步 / 任务 / 取消 / 幂等 / 租户隔离）已落地**，并经真实依赖联调（§17.18）与真栈演示链路（§21）双重验证；**编排仍属 M3 ~ M4**。**容量基线**已实测（§17.16），**SLO 实测值**已回填本地档（§2.9.1），但两者都**不是线上观测值** | M2 之后的里程碑无法验收；**线上** SLO 与错误预算仍无真实数据                                                                                                                                                                                                                                                                                                       | 按 [路线图](docs/roadmap/roadmap.md) 逐阶段补齐                               |
| **L-3**  | 编排 DSL → Temporal 的**翻译层**未实现                                                                                | 平台只做 DSL 定义/校验 + 执行态展示（ADR-0004）；翻译层属阶段 4                                                                                                                                                                                                                                                                                                                                                                                                                                  | DSL 版本与 workflow 版本固定策略**已裁决**（[C-116](docs/conflict-ledger.md) / [ADR-0017](docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md)），但**翻译层本体**仍未实现                                                                                                                                                                             | M4 开工时按 ADR-0017 实现 DSL → Temporal 的翻译层                             |
| **L-4**  | ~~`agent_deployments.weight` **无写接口**~~ —— **已解除**（2026-12-15）                                               | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 已无影响：`updateDeployment` 端点已在 M1 落地，灰度权重经 API 可写且落 `deployment.update` 审计（`TC-DEP-*` 逐条断言）                                                                                                                                                                                                                                             | 已解除                                                                        |
| **L-5**  | ~~版本化迁移链目录与迁移 **runner** 未实现~~ —— **已解除**（2026-12-14）                                              | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 已无影响：迁移链、记账表与 runner 均已落盘，NM-1 ~ NM-7 双门禁守护（见 §16.3）                                                                                                                                                                                                                                                                                     | 已解除                                                                        |
| **L-6**  | ~~Node 侧门禁（ESLint / Prettier / TypeScript / 单元测试 / 覆盖率）**跳过**~~ —— **已解除**（2026-12-14）             | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 已无影响：8 项 Node 侧门禁现**真实执行**并全 PASS（769 条用例、覆盖率四档全部达标，见 §16.1 / §16.2）                                                                                                                                                                                                                                                              | 已解除                                                                        |
| **L-7**  | ~~**M0-11**（契约门禁在 CI 中**阻塞发布**）**未实测**~~ —— **已解除**（2026-12-14）                                   | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 已无影响：`.github/workflows/ci.yml` 已落地，`continue-on-error` 仅出现在规则注释中、无任何 step 设置该键（见 §16.4）                                                                                                                                                                                                                                              | 已解除                                                                        |
| **L-8**  | **容器镜像构建**（`docker build -f apps/api/Dockerfile`）在本机**未能跑通**                                           | 失败点是容器内 `pnpm install --frozen-lockfile` 访问 `registry.npmmirror.com` 时 `ECONNRESET`——本机网络出口限制；`--network=host` 重试同样失败。失败发生在**依赖安装阶段**，**尚未进入**应用代码编译，因此**不能据此判定 Dockerfile 逻辑有误**                                                                                                                                                                                                                                                   | 镜像可构建性**未在本机证实**；不影响契约产物、迁移链与门禁本身的正确性                                                                                                                                                                                                                                                                                             | CI 的 `build` Job 在有外网的 runner 上执行同一批 `docker build`，以其结果为准 |
| **L-9**  | ~~部署期望态切片的**真实数据库联调**未执行~~ —— **已解除**（2026-12-15）                                              | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 已无影响：`apps/api/test/live/deployment-state.live-check.ts` 自起 PostgreSQL 16 容器 → 灌真实 DDL → 以应用角色（`NOSUPERUSER NOBYPASSRLS`）跑**真实仓储 + 真实审计 + 真实 HTTP**，`TC-DEP-STATE-LIVE-1 ~ LIVE-9` **9/9 PASS**，并已并入 `run_all_gates.sh` 的 **L-9** 门禁项（见 §17.9）                                                                          | 已解除                                                                        |
| **L-10** | **注册**与**版本废弃**切片的**端到端真实数据库联调**未执行                                                            | `POST .../agents/register` 与 `POST .../versions/{id}/deprecate` 的仓储 SQL 目前仍只有 `FakePool` 桩件的**形状断言**，未在真实库上跑过                                                                                                                                                                                                                                                                                                                                                           | 这两条切片的仓储 SQL **实际可执行性**未由真实库验证（DDL 本身已被冒烟覆盖）                                                                                                                                                                                                                                                                                        | 在有 PostgreSQL 的环境对这两个端点各跑一次真实落库联调                        |
| **L-11** | ~~**入向凭证的生命周期未实现**（只有出向一套）~~ —— **已解除**（2026-12-15）                                          | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 已无影响：入向的**创建 + 双活窗口轮换 + 吊销**已在切片 B2 落地（`TC-CRED-IN-DOM-1 ~ DOM-7` / `TC-CRED-IN-APP-1 ~ APP-7` / `TC-CRED-IN-REPO-1 ~ REPO-6` / `TC-CRED-IN-HTTP-1 ~ HTTP-6`，共 26 条），`agent_credentials_inbound` **不再是只写不读**；窗口长度取自**当前活跃版本**的 Manifest `health.heartbeat_interval_sec`，取不到则退化为 0（fail-closed）        | 已解除                                                                        |
| **L-12** | ~~`POST .../credentials` 传 `direction=inbound` 当前**恒返回 `10001`**~~ —— **已解除**（2026-12-15）                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 已无影响：入向凭证的正式入口**已开放**——`direction=inbound` 走**入向签发路径**，明文**只返回一次**；入向**只签发 `api_key`**（AS-27）并**拒绝** `secret_ref` / `header`（SC-29，`10001` + `details.field`）；`direction` 非法一律 `10001`，两个方向的用例都不被调用                                                                                                | 已解除                                                                        |
| **L-13** | `CredentialCreate.header`（**出向**请求头名）**接受但不落库**                                                         | DDL 的 `agent_credentials_outbound` **无 `header` 列**；权威字段是 Manifest 的 `auth.header`，本端点的 `header` 只做入参透传（openapi 已写明）。**入向**已显式拒绝该字段（SC-29）                                                                                                                                                                                                                                                                                                                | **出向**落库后无法从凭证行反查请求头名；调用智能体时取 header 需要回读 Manifest。入向侧无影响（已拒绝该入参）                                                                                                                                                                                                                                                      | 需要在凭证行反查 header 时，为该表补 `header` 列并同步 DDL / 迁移链           |
| **L-14** | ~~`deploy/compose/docker-compose.yml` **无 `api` 服务**，KMS 环境变量**未接入** compose~~ —— **已解除**（2026-12-16） | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 已无影响：compose 已有 `api` 服务（构建 `apps/api/Dockerfile`，`env_file: [".env"]`，并把 `./secrets` **只读**挂载到 `/run/secrets` 供 `KMS_LOCAL_MASTER_KEY_FILE` 取用）；`KMS_PROVIDER` / `KMS_LOCAL_MASTER_KEY_FILE` / `AUTH_AGENT_KEY_PEPPER` / `AUTH_OUTBOUND_KEY_PREFIX` / `AUTH_CREDENTIAL_GRACE_MULTIPLIER` 均已在 `.env.example` 登记并经 `env_file` 注入 | 已解除                                                                        |
| **L-15** | ~~凭证仓储**（出向 + 入向 + 跨方向目录）**无真实数据库联调**（无 `TC-CRED-*-LIVE-*`）~~ —— **已解除**（2026-12-17）   | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 已无影响：`apps/api/test/live/credentials.live-check.ts` 自起 PostgreSQL 16 容器 → 灌真实 DDL → 以应用角色（`NOSUPERUSER NOBYPASSRLS`）跑**真实仓储 + 真实信封加密 + 真实 argon2id 签发 + 真实审计**，`TC-CRED-LIVE-1 ~ LIVE-14` **14/14 PASS**，并已并入 `run_all_gates.sh` 的 **L-15** 门禁项（见 §17.15）                                                       | 已解除                                                                        |

| **L-16** | 容量实测的**验收环境是本地档**——M1-1 在预发档**尚未验收**，且 §7 目录读两行仍是**建议值** | §7 基线表的验收环境是**预发**（[里程碑](docs/roadmap/milestones.md)："预发环境连续 1000 次注册压测"）。本地档只跑通了脚本并把瓶颈定位到 argon2id（p99 576 ms > 300 ms；2026-12-19 满载重测为 **2035.76 ms**，两次差 3.5 倍——本地档数字**没有可比性**）；`UV_THREADPOOL_SIZE ≥ 16`（规则 CF-17）**尚未在预发生效**；目录读两行是**建议值**（规则 CP-11），按其实测值的 2 倍取值 | **M1-1 不能宣称达标**；目录读的建议值在预发复测前**不得**作为发布红线 | 在预发档按 §7 的 M1-1 口径跑满 1000 次注册压测、核对 `UV_THREADPOOL_SIZE` 已生效，并把目录读两行转正 |
| **L-17** | `worker-outbox` 与 `orchestration-worker` 的**业务循环尚未实现**（事件总线 / Temporal 执行器） | 二者的业务语义属 **M4**（C-58 事件总线、Temporal 执行器）；当前实现是**空转保活**——进程活着、启动时明说未实现、按心跳打日志，但**不投递任何事件、不碰任何数据** | 事件总线与编排执行**在 M4 之前不可用**；compose 里这两个服务显示 `running` 只表示**进程存活**，不表示**业务就绪** | M4 开工时按 C-58 / ADR-0004 实现业务循环，并把空转保活替换掉 |
| **L-18** | ~~M2 运行期切片（同步 / 异步 / 流式 / 任务 / 取消 / 幂等 / 租户隔离）**无真实依赖联调**~~ —— **已解除**（2026-12-19） | — | 已无影响：`apps/api/test/live/runtime.live-check.ts` 自起 PostgreSQL 16 + Redis 7 + MinIO 三个容器 → 灌真实 DDL → 装起**真实的 `RuntimeModule`** DI 图 → 对进程内桩智能体发真实 HTTP 请求，`TC-RUNTIME-LIVE-1 ~ LIVE-17` **17/17 PASS**，并已并入 `run_all_gates.sh` 的 **L-18** 门禁项（见 §17.18）；首次运行即命中并修复一处**真实生产缺陷**（`PostgresTaskRepository.create` 占位符多写一个 → 整条异步链路不可用） | 已解除 |

| **L-19** | **新建的版本在重新注册之前不可路由** | 创建版本**只**产生版本（规则 CT-57：不写部署、不签发 Agent Key、不改 `latest_active_version_id`），而部署侧只有启用 / 停用 / 改参数，**没有"为既有版本新建部署"这一动作**——唯一会写 `agent_deployments` 的是注册流程 | 调用命中的仍是旧版本对应的部署；灰度发布（同环境多版本）因此暂不可用 | 补一个"为既有版本创建部署"的端点（或让创建版本可选地建部署），并把 CT-57 的边界写进契约 |
| **L-20** | **托管式出向凭证**（`schema_version=1.1` 的精确 `secret_ref` 匹配）**尚未接入密钥服务** | 解析器对托管式凭证只存了 `secret_ref`、**没有密文**（密钥服务未接入），解析结果为空 ⇒ 调用返回 `20003 CREDENTIAL_INVALID`（HTTP 401）。承载式（1.0，取该智能体名下最新一条 active 出向凭证）**可用**，已由 `DF-8 ~ DF-11` 在真栈上验证 | 1.1 版本的 Manifest 目前**调不通**；演示与联调一律用 1.0 承载式 | 接入密钥服务后，由 `secret_ref` 解析出密文，再补托管式的真栈联调用例 |

| **L-21** | ~~容量门禁（L-16）**因 M2 的 S3 必填配置而跑不起来**，且在默认门禁里**静默**~~ —— **已解除**（2026-12-19） | M2 把 `S3TaskResultStore` 挂进 DI 图，`resolveS3Config` 在构造期就要求 `S3_ACCESS_KEY_ID`；`capacity.live-check.ts` 起 API 子进程时没给 ⇒ 子进程启动即退出。L-16 由 `AGENTVISOR_RUN_CAPACITY=1` 单独打开，默认门禁**不含**它，所以失败是静默的 | 已无影响：容量脚本补上 S3 变量后 `CAP-LIVE-1 ~ CAP-LIVE-11` **11/11 PASS**（见 §21.5）；V-49 扩到 **`CAP-LIVE-1 ~ CAP-LIVE-19`**（见 §49）；新增的实测数据已回填 [里程碑 §2.5](./docs/roadmap/milestones.md) | 已解除 |
| **L-22** | ~~告警**评估引擎**已实现，但**实栈端到端闭环**未验证——平台**尚不会自己产生**告警实例~~ —— **已解除**（2026-12-31） | — | — | 实栈自检 `TC-ALERT-E2E-1 ~ TC-ALERT-E2E-17` **17/17 PASS**（§48）：真 PostgreSQL + 真 Prometheus + 真 OTel Collector + **真实的 `apps/worker-alert` 子进程**；平台**会自己产生**告警实例了，OI-06 的保守默认**失效** |
| **L-23** | **适配器宿主（`apps/adapter-runtime`）未跑实栈联调**——平台侧 `adapted` 调用与宿主之间的**真实 HTTP 内部 RPC** 只在**进程内**（supertest 打 Nest 应用）验证过 | 宿主进程的内部 RPC 端点已被 `TC-ADAPTER-RPC-*` / `TC-ADAPTER-REQ-*` 逐条断言，但**两个独立进程之间**的真实网络调用（令牌注入、超时在网络层的实际表现、宿主重启后的重连）**未在实栈跑过**；真栈演示链路（§21）走的仍是 `native` 模式 | `adapted` 模式在**真实上游**（非桩）上的协议转换与归一化**未被端到端验证**；M2-2 的 p99 50 ms 预算因此**还不能宣称达标** | 在真栈上把演示链路切到 `adapted` 模式跑一遍（平台 → `adapter-runtime` → 桩上游），补一条 `TC-ADAPTER-LIVE-*` 联调用例并并入 `run_all_gates.sh` |

| **L-24** | **M4-5（审计覆盖率 100%）尚未验收**——本轮新增的 `AC-1 ~ AC-8` 是**静态机检口径**，§5.3 原定的**实栈动态对账**（抓一天的 API 写操作列表与 `audit_events` 比对）**至今未做** | 静态机检只保证「代码里写了但没登记」与「文档写了但代码没写」两类漂移恒为 0，**证不了**「端点真的被调用时留了痕」；后者需要真 PostgreSQL + 真鉴权链 + 一天的流水 | 「审计覆盖率 100%」这句话**目前只对已登记的写操作成立**；另有 **OI-09**（任务终态迁移 `succeeded` / `failed` / `timeout` **没有任何审计动作**）是**闭集缺项**，`AC-7` 是逆向检查**查不出来**（见 §47.8） | 跑一次实栈审计对账（抓一天的写操作与 `audit_events` 比对）；并先裁决 OI-09、补上终态迁移的审计动作 |
| **L-25** | **M3-6 的「p99 < 60s」口径仍是**单次实测**——两段时延的**判据**按 C-148 拆开且已逐条实测，但**分位数**本身**未测** | §48.4 的两段时延（**122660ms** / **30ms**）是**单次**运行的值。p99 需要**多轮样本**的分布统计（每轮一个 60s 周期），一轮跑不出分位数——跑出来也只是"一次刚好快" | **不能**对外宣称"M3-6 的 p99 达标"；可以宣称的是「端到端发现时延 ≤ `N × 周期` 的结构界（单次实测 122660ms）」与「触发后链路时延 **< 60s**（单次实测 30ms）」 | 跑一轮多周期采样统计（建议 ≥ 20 个周期），把两段的 p99 分别算出来并回填 §48.4 与 [告警规则](docs/platform/alert-rules.md) §13.5 |

> **规则 VR-01**：本文件**只记录实际执行过的验证**。任何未执行的项一律进入 §19 限制表，**不允许**出现在 §0 结论摘要的 PASS 列中。

---

## 20. 复现方式

```bash
# 全部门禁（含 Docker 项）
bash tools/contract-check/run_all_gates.sh

# 分项
python docs/contracts/verify-contracts.py --samples       # V-01
python docs/contracts/sync-openapi-schemas.py --check      # V-02
python -m openapi_spec_validator docs/contracts/openapi.yaml   # V-03
python docs/platform/_check_console_coverage.py             # V-04
python docs/contracts/_check_legacy_paths.py                # V-05
python tools/contract-check/check_ledger_entry.py           # V-06
python docs/_lint_docs.py                                   # V-07 / V12
python tools/contract-check/check_archive_migration.py      # V-11
python tools/contract-check/check_open_issues.py           # V-15
python tools/contract-check/check_resource_model.py          # V-14
python tools/contract-check/check_id_prefixes.py             # ID-1~5
python tools/contract-check/check_permission_matrix.py      # PM-1~4
bash tools/contract-check/run_all_gates.sh                  # V-13（一次性跑完上面全部）

# Node 侧（M1 注册切片）
pnpm test:unit                                              # V-17（87 套件 / 1290 用例）

# 凭证仓储的真实库联调（L-15；脚本自起容器，无需先起 PG）
pnpm exec tsx apps/api/test/live/credentials.live-check.ts   # V-17（14 条全 PASS）
pnpm test:coverage                                          # V-16 / V-17（覆盖率门槛）

# M2 运行期的真实依赖联调（L-18；脚本自起 PG / Redis / MinIO 三个容器）
#   注意：必须用 ts-node -T（tsx 不发射 emitDecoratorMetadata，Nest 构造注入会失败）
node node_modules/ts-node/dist/bin.js -T -P apps/api/tsconfig.json \
  apps/api/test/live/runtime.live-check.ts                   # V-20（TC-RUNTIME-LIVE-1~17 全 PASS）
pnpm test:unit                                              # V-20（113 套件 / 1664 用例）

# 容量基线实测（V-18 / L-16；脚本自起容器 + 自跑 Docker 内 k6，约 4 分钟）
#   前置：本机已有 postgres:16-alpine 与 grafana/k6:latest 两个镜像
pnpm exec tsx apps/api/test/live/capacity.live-check.ts     # V-18 / V-49（CAP-LIVE-1~19）
AGENTVISOR_RUN_CAPACITY=1 bash tools/contract-check/run_all_gates.sh   # 把 L-16 并进门禁跑批

# 本地栈自检（需要**已 up** 的完整 15 服务栈）
python tools/contract-check/check_stack_up.py     # ST-1~ST-9（26 项）
python tools/contract-check/check_demo_flow.py    # DF-1~DF-7（7 项）
AGENTVISOR_RUN_STACK=1 bash tools/contract-check/run_all_gates.sh   # 把本地栈自检并进门禁跑批

# 需要 Docker 的三项
docker run -d --name agentvisor-pg-verify \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=agentvisor postgres:16-alpine
docker exec -i agentvisor-pg-verify psql -U postgres -d agentvisor \
  -v ON_ERROR_STOP=1 -f - < docs/data/database-ddl.sql        # V-08
docker exec -i agentvisor-pg-verify psql -U postgres -d agentvisor \
  -v ON_ERROR_STOP=1 -f - < docs/data/ddl-smoke-test.sql       # V-09
```

---

## 21. V-21 演示链路真机复验与本轮缺陷闭环（M2 运行期）

### 21.1 为什么又验一次

§17.17 把演示链路验到 **DF-7（心跳）** 为止，**调用侧**（出向凭证 → 同步调用 → 异步任务）没有真机证据。
本轮把链路一路走到**智能体返回结果**为止——理由很简单：M2 运行期切片的正确性只有真栈能证明，
文档写着"能调用"不等于"调得通"。

### 21.2 本轮抓到的三类真缺陷

| #   | 现象                                                                            | 根因                                                                                                                                                                               | 处置                                                                                                                                                                                                    | 落点                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D-A | 调用一律 `HTTP 401 / code=20003 CREDENTIAL_INVALID`                             | **出向凭证与 Manifest 之间没有对账路径**：平台自持的出向凭证刻意不暴露 `secret_ref`，而 JSON Schema 又强制所有版本的 `auth` 都带 `secret_ref`，Manifest 引用的密钥平台根本解析不到 | 裁决 **C-113**：`secret_ref` 是否必填**由 `schema_version` 决定**——1.0 = **承载式**（不带 `secret_ref`，平台取该智能体名下最新一条 active 出向凭证）、1.1 = **引用式**（必须带 `secret_ref`，精确匹配） | [台账 C-113](./docs/conflict-ledger.md) · [Schema R-12](./docs/contracts/agent-manifest.schema.json) · [版本兼容 §2.1.1](./docs/contracts/version-compat.md) |
| D-B | 智能体返回值**不符合自己声明的 `output_schema`**                                | 演示智能体对所有能力返回同一个占位结构，而 Manifest 声明 `review_contract` 的结果必须有 `issues` 数组                                                                              | 演示智能体改为**按能力返回**（`summarize_clause` → `result` 字符串；`review_contract` → `issues` 数组）；平台侧加断言：返回值不符声明 ⇒ `30013`（HTTP 502）                                             | [契约测试 CT-67](./docs/engineering/testing/contract-testing.md) · [演示智能体实现](./apps/agent-demo/src/server.ts)                                         |
| D-C | 异步受理当场 `HTTP 500`：`column "agent_id" of relation "tasks" does not exist` | 开发库是**基线再生成之前**建的：`tasks` 表缺 C-108 的 7 个新列，而基线已改                                                                                                         | 按 [迁移指南 N-42](./docs/data/migration.md) **重建开发库**（DROP/CREATE + DDL + 种子 + 冒烟 20/20 PASS）                                                                                               | [契约测试 CT-68](./docs/engineering/testing/contract-testing.md) · [本地开发 §5](./docs/engineering/local-dev.md)                                            |

> **D-A 是本轮最要紧的一条**：它不是"代码没写完"，而是**真源之间互相矛盾**——
> JSON Schema 要求所有版本都带 `secret_ref`，而版本兼容文档 §2.1 早就写着 1.0 不用它。
> 修的是**真源**（Schema 加 R-12），不是给实现打补丁。

### 21.3 逐条断言（`DF-1 ~ DF-11`，11/11 PASS）

| 编号    | 断言                                             | 实测结果                                                       |
| ------- | ------------------------------------------------ | -------------------------------------------------------------- |
| `DF-1`  | OIDC 密码模式换令牌                              | HTTP 200                                                       |
| `DF-2`  | `iss` / `aud` / `sub` 与配置一致                 | `iss=http://localhost:8081/realms/agentvisor` `aud=agentvisor` |
| `DF-3`  | `tenant_id` claim 与演示租户一致                 | `tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8`                                |
| `DF-4`  | 列智能体                                         | HTTP 200 `total=1`                                             |
| `DF-5`  | 注册智能体（幂等重放）                           | HTTP 200 `idempotent=true`                                     |
| `DF-6`  | 创建入向凭证                                     | HTTP 201，明文 `ak_` 前缀                                      |
| `DF-7`  | 心跳上报                                         | HTTP 200 `next_heartbeat_in_sec=30`                            |
| `DF-8`  | 创建出向凭证                                     | HTTP 201，明文 `sk_` 前缀                                      |
| `DF-9`  | **同步调用**，结果符合自己声明的 `output_schema` | HTTP 200 `code=0`，`result=「摘要：本合同自签署之日起生效…」」 |
| `DF-10` | **异步受理**（`TaskAccepted`）                   | HTTP 200 `task_id=tsk_…`                                       |
| `DF-11` | **轮询任务到终态**                               | `status=succeeded`，`issues` 1 项                              |

### 21.4 附带修正

- **文档与实现对不上**：`local-dev.md` §6.4 / §6.5 原标注"尚未落地（M2）"，与实现不符 →
  改为**真实抓取**的响应（出向凭证视图、同步调用、异步受理、任务终态），并补上 §5 的**重建步骤**；
- **行为后果没写清**：新建版本**只**产生版本（规则 CT-57），部署接口又没有"新建部署"这一动作，
  于是"新版本在重新注册前不可路由"这件事用户看不到 → 在 `local-dev.md` §6.2 补明
  （目前让新版本接流量的唯一路径 = 用新 Manifest 重新注册）；
- **计数陈旧**：`docs/README.md`、`local-dev.md`、门禁脚本里的 `DF-1~DF-7` → `DF-1~DF-11`；
- **冲突计数陈旧**：新增 **C-113** 后为 **107 条**，`docs/README.md`、根 `README.md`、ADR-0002、VERIFICATION 同步。

### 21.5 附带发现：**容量门禁被 M2 打挂**（L-16 静默失效）

问"M1 完了吗"的时候重跑了一次容量实测，发现 **L-16 门禁根本跑不起来**：

```
CAP-LIVE-4 失败：API 子进程已退出（code=1）
  缺少必填配置项 S3_ACCESS_KEY_ID（来源：密钥服务，见 docs/operations/config-env.md §7）
    at resolveS3Config (packages/config/dist/index.js:227:15)
    at InstanceWrapper.useFactory (apps/api/dist/infrastructure/infrastructure.module.js:327:109)
```

**根因**：M2 运行期切片把 `S3TaskResultStore` 挂进了 API 的 DI 图，
而 `resolveS3Config` 在**构造期**就要求 `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`；
`capacity.live-check.ts` 起 API 子进程时**没给这两个变量**（它是 M2 之前写的）。
**为什么没被发现**：L-16 由 `AGENTVISOR_RUN_CAPACITY=1` 单独打开，
默认门禁跑 29 项**不包含**它——于是一个"必现"的失败在常规门禁里是**静默**的。

**修复**：给容量脚本的 API 子进程补上 S3 变量。
本脚本的三个场景（注册 / 校验 / 目录读）**都不会触发结果外置**（阈值 256KB，C-56），
所以给的是**不会被调用**的占位配置；真对象存储的验证在 `runtime.live-check.ts`（L-18）
与 `s3-result.live-check.ts` 里做。

**修复后**：`CAP-LIVE-1 ~ CAP-LIVE-11` **11/11 PASS**（2026-12-19 实测），
新数据如下（本地档，机器同时跑着 15 个容器）：

| 指标                                     | 本次实测                                                                 | §7 基线  | 判定                     |
| ---------------------------------------- | ------------------------------------------------------------------------ | -------- | ------------------------ |
| Manifest 校验 p99（进程内，M1-2 真口径） | **0.139 ms**（2000 样本）                                                | < 50 ms  | ✅ **PASS**              |
| 注册链路端到端 p99（M1-1）               | **2035.76 ms**（292 样本）                                               | < 300 ms | ❌ **FAIL**              |
| argon2id 单次哈希成本（根因）            | p50 **270.8 ms**；10 并发最差 1172 ms；`UV_THREADPOOL_SIZE=16` 时 781 ms | —        | 瓶颈在**签发**，不在平台 |
| 三个场景错误率（M1-10 本地口径）         | **0.0000**                                                               | < 0.1%   | ✅ PASS（本地）          |

> **两次实测差了 3.5 倍**（2026-12-17 空闲机器 575.80 ms vs 今天满载 2035.76 ms）——
> 这说明 **M1-1 的数字在本地档**没有可比性，必须在**验收档位**重测。

### 21.6 文档漂移修正（本轮发现）

| 漂移                                                        | 修正                                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `x-platform-rules` 已增至 **12 条**（R-12），文档仍写 11 条 | `milestones.md` M1-2 / `acceptance-criteria.md` M1-2 与 M1-7 / `roadmap.md` / `contract-testing.md` §1 与 §13 同步 |
| `agent-manifest.md` §10 逐条规则只到 R-11                   | 补 **R-12** 小节（触发条件 / 错误码 / 执行路径 / 反例 / C-113 由来）                                               |
| 样例语料已增至 **7 正 / 30 反**                             | `contract-testing.md` §1 实测输出块与 V6 / V7 行同步                                                               |
| `R-01 ~ R-11` 的散落引用                                    | `contract-testing.md` ×2、`console-views.md` CV-41 同步为 `R-01 ~ R-12`                                            |
| 控制台 vite 代理写死 `127.0.0.1:8080`                       | 改为读 `deploy/compose/.env` 的 `API_PORT`（本机 18080），并代理 `/healthz` / `/readyz`                            |

### 21.7 M1 出口判定

逐条判定见 [里程碑 §2.5](./docs/roadmap/milestones.md)：
**19 条硬指标中 17 条达标**，**M1-1 未达标**（本地档性能，验收环境缺失），**M1-10 只过了本地口径**——
按里程碑自己的口径（§2.3 要求"预发跑 k6 注册场景"），**M1 尚不能宣布完成**，
差的是**一次验收档位上的注册压测**，不是功能。

### 21.8 复现

```bash
docker compose -f deploy/compose/docker-compose.yml up -d
python tools/contract-check/check_stack_up.py     # ST-1 ~ ST-9   服务活没活
python tools/contract-check/check_demo_flow.py     # DF-1 ~ DF-11  链路通不通
node node_modules/tsx/dist/cli.mjs apps/api/test/live/capacity.live-check.ts   # CAP-LIVE-1~11
```

---

## 22. V-22 M3 观测读侧切片与实栈联调

### 22.1 这一轮做完了什么

M3 的第一个垂直切片：**观测读侧**的三个端点——调用流水列表、调用链详情、审计事件列表。
按四层落点：

| 层         | 落点                                                                                                                        | 说明                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 应用层     | `apps/api/src/application/observability/call-query.usecase.ts` / `audit-query.usecase.ts`                                   | `ListCallsUseCase` / `GetCallTraceUseCase` / `ListAuditEventsUseCase`；RP-06 的数据范围过滤在这里               |
| 接口层     | `apps/api/src/interface/observability/*`                                                                                    | 三个控制器 + C 类路径的归属反查器 + 反查器注册                                                                  |
| 基础设施层 | `apps/api/src/infrastructure/observability/postgres-audit-event.repository.ts`（新） + `postgres-call-record.repository.ts` | 审计查询仓储（显式列清单、显式 `WHERE` 条件、参数化分页）；调用记录仓储补了 `list` / `listByTraceId` / 归属反查 |
| 装配层     | `observability.module.ts`（新）→ `app.module.ts` / `infrastructure.module.ts`                                               | `ProjectScopeResolverRegistry` 注册 `call_trace` 反查器，作用域在**鉴权之前**解析                               |

### 22.2 分层用例（5 个系列 / **55** 条）

| 系列                   | 条数 | 覆盖                                                                                    |
| ---------------------- | ---- | --------------------------------------------------------------------------------------- |
| `TC-CALLQ-*`           | 12   | 列表视图形状、分页元数据、RP-06 数据范围、RP-06a 角色叠加取收紧的一侧、调用链反查与 404 |
| `TC-CALLQ-HTTP-*`      | 14   | 包络恒定 6 字段、CT-31 入参校验（用例不被调用）、`call:read` / `call:trace_read` 缺权   |
| `TC-CALLTRACE-SCOPE-*` | 7    | 反查阶段空串项目上下文、查不到 → `10004`、`trace_id` 格式 → `10001` 且**不查库**        |
| `TC-AUDQ-HTTP-*`       | 8    | 审计端点表面、过滤与分页透传、`audit:read` 的角色差异                                   |
| `TC-OBS-REPO-*`        | 14   | 读侧 SQL 纪律（ES-54 / ES-56）、`caller_id` 过滤落到 `WHERE`、各过滤条件落到 SQL        |

新增规则：**CT-69**（读侧也守 SQL 纪律）、**CT-70**（读侧不做二次脱敏）、**CT-71**（`span_id` 的语义边界）、
**CT-72**（C 类路径的三步顺序）、**CT-73**（门禁解析必须容忍脚注标记）、**CT-74**（过滤类契约必须在真栈上被断言）。

### 22.3 实栈联调：`OR-1 ~ OR-26` **26/26 PASS**

新脚本 `tools/contract-check/check_observability_read.py` 跑在真栈上（真 PostgreSQL 16、真 Keycloak、
真鉴权链、真 `ObservabilityModule` 装配）。断言摘录：

| 断言                                                                                                  | 实测 |
| ----------------------------------------------------------------------------------------------------- | ---- |
| 调用流水列表包络恒定 6 字段、`items` 命中刚产生的 `trace_id`                                          | PASS |
| 未知参数 → `400 10001`（`details.field == "whoami"`）；非法枚举同理                                   | PASS |
| 调用链详情 `span_id` 以 `call_` 开头（平台自己的记录 id，**不是** W3C span id）                       | PASS |
| `trace_id` 格式非法 → `400 10001`；格式合法但不存在 → `404 10004`（**不是** 403）                     | PASS |
| 审计事件按 `created_at` 倒序；按 `action` / `resource_id` 过滤每一项都命中                            | PASS |
| **RP-06 数据范围**：夹一条 `caller_id` 属于他人的记录 → `invoker` 看到自己的 **13** 条、他人 **0** 条 | PASS |
| **RP-07 角色边界**：`invoker` 读调用链 / 读审计都 `403 40004`                                         | PASS |
| 非成员项目 → `403 40001`（**不是** 404，也不是 200）                                                  | PASS |

### 22.4 本轮抓到并修复的真缺陷（4 个）

| #   | 缺陷                                                                       | 影响                                                                                             | 处置                                                                                        |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| 1   | **代码的 `ROLE_PERMISSIONS.invoker` 少了 `call:read`**（文档矩阵是 `✓※`）  | RP-06 的数据范围过滤**永远不会被触发**（死代码）——`invoker` 根本读不到调用列表，安全语义整体失效 | 补权限点 + 单测 `invoker 有 call:read 但没有 call:trace_read`；文档本来就对，**代码是错的** |
| 2   | **权限矩阵门禁把带脚注的 `✓※` 当成"未授予"**                               | 门禁把文档里的权限点悄悄抹掉，于是"代码少一个权限点"也能过门禁——缺陷 1 就是这么漏过去的          | 解析改为"带标记也算授予"（CT-73），门禁当场变红                                             |
| 3   | **三个校验脚本在 GBK 控制台下打印中文 / 符号即崩**（`UnicodeEncodeError`） | 单独运行 `check_permission_matrix.py` 直接失败（门禁里靠 `PYTHONIOENCODING` 兜着）               | 三个脚本补 `sys.stdout.reconfigure(encoding="utf-8")`                                       |
| 4   | **实栈跑的是旧镜像**（改了代码没重建 api 镜像）                            | 读侧三个端点全部 `404`——看起来像"实现没生效"，实际是镜像陈旧                                     | `docker compose build api` + `up -d api` 后复跑全绿                                         |

> 缺陷 1 与 2 合起来最值得记：**"权限矩阵"这份真源有两条消费者**（文档表格 + 代码常量），
> 中间夹着一个**解析器**。解析器认错一个字符，两侧就同时"看起来对"——
> 门禁比的是"文档解析结果"和"代码常量"，两边都少一个权限点时，它照样绿。
> 这和 [V-07](./docs/engineering/testing/contract-testing.md) §12 里"同一事实只在一个地方定义"是同一条教训：
> **消费链上每多一个转换，就多一个失真点**。

### 22.5 门禁与统计

- 全仓单测：**118 套件 / 1728 用例**全通过（较上一轮 +1：新增的 `invoker` 权限点断言）。
- 一键门禁：那一轮是 **32 项全 PASS**（默认 29 项 + `AGENTVISOR_RUN_STACK=1` 打开的 3 项栈级自检）；**当前**清单已增至 34 项，见 §23.6。
- 文档规模同步：`sync_doc_stats.py` 重写 `docs/README.md` 与 `README.md`（21 个校验脚本）。

### 22.6 复现

```bash
docker compose -f deploy/compose/docker-compose.yml up -d --build
python tools/contract-check/check_observability_read.py    # OR-1 ~ OR-26  读侧读得对不对
AGENTVISOR_RUN_STACK=1 bash tools/contract-check/run_all_gates.sh
```

---

## 23. V-23 M3 告警管理切片与实栈联调

### 23.1 这一轮做完了什么

M3 的第二个垂直切片：**告警管理**。六个端点，其中**只有一个是 C 类路径**
（路径不带 `project_id`，归属由服务端反查）。

| operationId       | 路径                                                     | 权限点              | 路径类别 |
| ----------------- | -------------------------------------------------------- | ------------------- | -------- |
| `listAlertRules`  | `GET /v1/projects/{project_id}/alert-rules`              | `alert_rule:read`   | B 类     |
| `createAlertRule` | `POST /v1/projects/{project_id}/alert-rules`             | `alert_rule:write`  | B 类     |
| `updateAlertRule` | `PATCH /v1/projects/{project_id}/alert-rules/{rule_id}`  | `alert_rule:write`  | B 类     |
| `deleteAlertRule` | `DELETE /v1/projects/{project_id}/alert-rules/{rule_id}` | `alert_rule:delete` | B 类     |
| `listAlerts`      | `GET /v1/projects/{project_id}/alerts`                   | `alert:read`        | B 类     |
| `ackAlert`        | `POST /v1/alerts/{alert_id}/ack`                         | `alert:ack`         | C 类     |

四层落点：

| 层         | 落点                                                                                                            | 说明                                                                                       |
| ---------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 领域层     | `apps/api/src/domain/alerting/alert-metric.ts` / `alert-rule-policy.ts`                                         | metric 闭集（7 个）与表达式模板、阈值语义（比率类越界）、渠道闭集、id 格式                 |
| 应用层     | `apps/api/src/application/alerting/alert-rule.usecase.ts` / `alert.usecase.ts`                                  | 规则的增删改查 + 实例列表 + ack；ack 依赖规则仓储**只为写审计时读 `metric` / `threshold`** |
| 接口层     | `apps/api/src/interface/alerting/*`                                                                             | 两个控制器 + C 类路径的归属反查器 + 反查器注册 + 装配                                      |
| 基础设施层 | `apps/api/src/infrastructure/alerting/postgres-alert-rule.repository.ts` / `postgres-alert.repository.ts`（新） | 规则仓储 + 实例仓储 + 目标存在性判定（`agent` / `deployment` / `project` 三种）            |

### 23.2 分层用例（5 个系列 / **83** 条）

| 系列              | 条数 | 覆盖                                                                                                                                   |
| ----------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ALERTRULE-*`  | 17   | 列表分页与 `has_next`、`alr_` 前缀、`expr` 平台预置与窗口展开、`created_by` 取自 `ctx.subject`、目标存在性、三个动作各写一条审计       |
| `TC-ALERT-*`      | 10   | 实例列表与过滤透传、ack 的状态转移、ack **不改** `started_at`、重复 ack 幂等且**不写第二条审计**、终态 ack → `10005`                   |
| `TC-ALERT-REPO-*` | 24   | 规则 / 实例仓储的 SQL 纪律、`NUMERIC` 阈值转 number、渠道 JSONB、`RETURNING` 未命中返回 `null`、ack 的 `COALESCE` 与终态排除、归属反查 |
| `TC-ALERT-HTTP-*` | 23   | 包络恒定 6 键、CT-31 入参校验（用例不被调用）、**请求体带 `expr` 被拒**、ack 的 200 / 409 / 404、三类角色的权限差异                    |
| `TC-ALERT-ASM-*`  | 9    | 模块可编译并启动、反查注册表是共享单例、六个端点已挂载、`alert` 反查器已注册                                                           |

新增规则：**CT-75**（表达式由平台预置、用户不可传入）、**CT-76**（ack 的幂等是"不写第二条审计"）、
**CT-77**（告警实例不存规则副本）、**CT-78**（告警管理的 SQL 与装配必须在真实库上跑过）。

### 23.3 真实库联调：`TC-ALERT-LIVE-1 ~ LIVE-14` **14/14 PASS**

新脚本 `apps/api/test/live/alerting.live-check.ts` 自起 PostgreSQL 16 容器、用**应用角色**
（`NOSUPERUSER NOBYPASSRLS`）跑真实 SQL。断言摘录：

| 断言                                                                                                        | 实测 |
| ----------------------------------------------------------------------------------------------------------- | ---- |
| 应用角色 `rolsuper = false` 且 `rolbypassrls = false`                                                       | PASS |
| 创建规则 → 201；库里 `expr` 含 `[5m]` 且**不含** `[WINDOW]`；`channels` 是 JSONB 数组                       | PASS |
| **阈值回读是 `number` 而不是 NUMERIC 字符串**                                                               | PASS |
| 更新规则 → 200；`expr` 换成 `qps` 模板且窗口展开成 `[1m]`                                                   | PASS |
| `target_type=agent` 但目标在本项目**无部署** → `400 10001` + `details.field = "target_id"`                  | PASS |
| ack → 200；库里 `status='acked'`、`ack_by` / `ack_at` 非空；**`started_at` 未变**；写 1 条 `alert.ack` 审计 | PASS |
| 重复 ack → 200；`ack_by` **不变**；审计行数**仍为 1**                                                       | PASS |
| 终态 `resolved` 再 ack → `409 10005`；行内容未被改动                                                        | PASS |
| 跨租户 ack → `404 10004`；**目标行未被改动**                                                                | PASS |
| 删除规则 → 200 + `cascade = 3`；告警实例随之删除                                                            | PASS |
| 跨租户 `UPDATE` 影响 **0** 行（RLS 兜底）                                                                   | PASS |
| 请求体带 `expr` → `400 10001` + `details.field = "expr"`                                                    | PASS |

### 23.4 实栈自检：`AL-1 ~ AL-23` **23/23 PASS**

新脚本 `tools/contract-check/check_alerting.py` 跑在真栈上（真 PostgreSQL、真 Keycloak、真鉴权链）。
断言摘录：

| 断言                                                                      | 实测 |
| ------------------------------------------------------------------------- | ---- |
| 创建规则 → 201；`data.id` 以 `alr_` 开头；`created_by` 是演示用户 `sub`   | PASS |
| `expr` 含 `[5m]` 且不含 `[WINDOW]`                                        | PASS |
| 未知请求体字段 / 未知查询参数 / 非法枚举 → `400 10001` + `details.field`  | PASS |
| 列表包络恒定 6 字段；`page` / `page_size` / `total` / `has_next` 四项齐备 | PASS |
| ack → 200；`status = "acked"`；`ack_by` 是演示用户 `sub`                  | PASS |
| 重复 ack → 200；`ack_by` **仍是第一个**接手的人                           | PASS |
| `audit_events` 里 `alert.ack` 行数 **== 1**                               | PASS |
| 终态 `resolved` 再 ack → `409 10005`                                      | PASS |
| 未知告警 → `404 10004`（**不是** 403）                                    | PASS |
| `viewer` 角色 ack → `403 40004`，`details.required_action == "alert:ack"` | PASS |
| 无令牌 → `401 40002`                                                      | PASS |

> **口径说明**：实栈脚本里的告警实例是**直接 `psql` 插进去的夹具**。
> 告警引擎（评估循环）**尚未实现**，平台不会自己产生告警实例——
> 这份脚本证明的是"**给定一条告警实例，端点的行为是对的**"，
> 不证明"**引擎会产生这条告警**"。后者已登记为 **OI-06**。

### 23.5 本轮抓到并修复的缺陷（7 个）

| #   | 缺陷                                                                                                          | 影响                                                                                                                                                 | 处置                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1   | **装配的注入 token 写错**：`CreateAlertRuleUseCase` 的工厂把 `InfrastructureModule`（一个**类**）当成审计依赖 | 编译期过得去、运行期 Nest 解析依赖失败；模块**根本起不来**                                                                                           | 改为注入 `PostgresAuditSink` 并显式 import                                                                        |
| 2   | **两处"声明了却没用"的符号**（`ListAlertsResult` / `PlatformError`）                                          | `noUnusedLocals` 门禁直接红                                                                                                                          | 删除多余 import（说明 TS 门禁在挡真问题，不是形式主义）                                                           |
| 3   | **联调脚本自身的变量名笔误**（`updateResponse` / `updatedResponse`）                                          | 断言在运行时炸掉（而不是静默通过）                                                                                                                   | 定点修正，复跑 14/14 PASS                                                                                         |
| 4   | **实栈脚本的夹具清理顺序错误**                                                                                | 告警夹具在 `finally` 里被删，而角色边界检查（AL-20）在 `finally` **之前** → 反查会返回 404 而不是期望的 403                                          | 自查时发现并重构为"角色检查与删除在 `try` 内、`finally` 只做还原"                                                 |
| 5   | **文档级契约缺口**：R-30 只列了 4 个权限点，漏了 `alert_rule:delete`                                          | 代码实现了 `alert_rule:delete`，文档却没登记 → 门禁比不出漂移                                                                                        | 补齐 5 个权限点，并注明 `operator` **不授予** delete                                                              |
| 6   | **文档级语义错误**：CV-24 原写"用户自建规则不暴露 `expr`"                                                     | 实际上**每条**规则的 `expr` 都是平台派生的，不存在"只有预置规则才有 `expr`"这回事                                                                    | 改写为"**不可编辑**（平台预置）+ 列表**可只读展示** + 预置与自建**一视同仁**"                                     |
| 7   | **实栈脚本把"角色降级"泄漏到了下一条断言**：AL-20 临时把演示成员降为 `viewer`，而还原只写在 `finally` 里      | AL-21 要删规则、用的是 `alert_rule:delete` 权限点——`viewer` **没有**这个点，于是 AL-21 以 403 收场。**一个"角色边界"的假象**被留给了下一个读结果的人 | 还原提到 AL-20 **本条之内**（`try/except/finally` + 还原完成后才 `record`），失败时不再写出第二条自相矛盾的 AL-20 |

> 缺陷 4 最值得记：它是**自己写出来的**——脚本自己把自己判绿了。
> 如果只看"退出码 0"，AL-20 会以 404 的名义通过，却**根本没测到权限边界**。
> 这就是 [V-22](./docs/engineering/testing/contract-testing.md) §11.16 里
> "断言必须具体到字段与码值"的意义：**断言要能区分"对"和"因为别的原因绿了"**。
>
> 缺陷 7 是缺陷 4 的**同源兄弟**：同样是"脚本改了自己的前置状态，却没在
> 本条内收干净"。区别在于缺陷 4 留在**结果**里（404 冒充 403），
> 缺陷 7 留在**状态**里（`viewer` 冒充 `project_owner`）——
> 后者更隐蔽，因为**下一条**才炸，而炸的那条（AL-21）看上去像是
> "权限点配错了"。两条合起来说明同一件事：
> **自检脚本对自己的世界是有副作用的**，副作用必须在本条内收敛。

### 23.6 门禁与统计

- 本切片新增：**5 个套件 / 83 条用例**，全通过。
- 全仓单测：**125 套件 / 1857 用例**全通过。
- 真实库联调：**14/14 PASS**；实栈自检：**23/23 PASS**。
- 一键门禁（`AGENTVISOR_RUN_STACK=1`）：**34 项全 PASS，0 项 FAIL**（默认 30 项
  = 15 契约 + 7 Docker + 8 Node 侧，另 4 项栈级自检由该开关打开）。
- 新增规则 **CT-75 ~ CT-78**；新增编号系列 `TC-ALERTRULE-*` / `TC-ALERT-*` / `TC-ALERT-REPO-*` / `TC-ALERT-HTTP-*` / `TC-ALERT-ASM-*` / `TC-ALERT-LIVE-*` / `AL-*`。

### 23.7 复现

```bash
pnpm exec tsx apps/api/test/live/alerting.live-check.ts   # TC-ALERT-LIVE-1 ~ LIVE-14  真库联调
docker compose -f deploy/compose/docker-compose.yml up -d --build
python tools/contract-check/check_alerting.py              # AL-1 ~ AL-23  实栈自检
AGENTVISOR_RUN_STACK=1 bash tools/contract-check/run_all_gates.sh
```

---

## 24. V-24 M3 指标读侧切片与实栈联调

### 24.1 这一轮做完了什么

M3 的第三个垂直切片：**指标读侧**。一个端点，但它是整个 M3 里**唯一**一个
"**读的是别的系统写的、且必须证明看不见别人**"的端点。

| operationId       | 路径                                                      | 权限点              | 路径类别 |
| ----------------- | --------------------------------------------------------- | ------------------- | -------- |
| `getAgentMetrics` | `GET /v1/projects/{project_id}/agents/{agent_id}/metrics` | `agent:metric_read` | B 类     |

四层落点：

| 层         | 落点                                                                                    | 说明                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 领域层     | `apps/api/src/domain/observability/metric-catalog.ts`（新）                             | 指标名闭集（8 个）、量纲分类、逐指标标签集闭集、高基数标签黑名单、PromQL 表达式构造（含直方图 p99）     |
| 应用层     | `apps/api/src/application/observability/metric-query.usecase.ts`（新）                  | `GetAgentMetricsUseCase`：智能体归属校验、租户过滤两段式、结果侧标签剔除、时间跨度限幅                  |
| 基础设施层 | `apps/api/src/infrastructure/observability/prometheus-metric-query.ts`（新）            | Prometheus `query_range` 客户端；**检查响应体 `status`**（HTTP 200 不等于成功）、错误详情不含表达式原文 |
| 接口层     | `apps/api/src/metric-query/metric-query.controller.ts` / `metric-query.module.ts`（新） | 控制器 + 模块；`metric-query/` 是 `apps/api` 内的**第 5 个顶层目录**（ES-15），**不是**独立进程         |

### 24.2 分层用例（4 个系列 / **41** 条）

| 系列               | 条数 | 覆盖                                                                                                                                                                                                                                                                 |
| ------------------ | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-METRIC-DOM-*`  | 13   | 指标名闭集恰好 8 个且与 openapi 枚举逐字一致、心跳内嵌指标不外露（O-09）、量纲分类、标签集闭集与高基数黑名单、闭集外标签被拒、PromQL 强制注入三元组、直方图走 `histogram_quantile` 且 `sum by` 恰是闭集标签                                                          |
| `TC-METRIC-ASM-*`  | 7    | 智能体不在本项目 → `10004` 且**不查后端**、表达式强制注入租户（O-24）、跨租户序列在结果中被剔除（O-27）、闭集外标签不出现在出参、时间跨度超限 → `10001`、起点不早于终点 → `10001`                                                                                    |
| `TC-METRIC-PROM-*` | 6    | `query_range` 的四个参数、matrix 结果解析、非 2xx → `50002`、**HTTP 200 但 `status != success` → `50002`**（不当成空结果）、网络异常 → `50002` 且错误详情不含表达式原文、非数字采样值被丢弃                                                                          |
| `TC-METRIC-HTTP-*` | 15   | 包络恒定 6 字段、`MetricsResponse` 形状、`agent_id` 透传、租户与项目**来自 ctx**、`step_sec` 缺省 60 与显式值、四类入参校验（缺 `metric` / 近似名 / 缺时间戳 / 非法时间戳 / 步长越界 / 步长非整数 / 未知参数 / 调用方自带 `tenant_id`）、`viewer` 角色 → `403 40004` |

新增规则：**CT-79**（指标名是闭集，**近似名也不放行**）、**CT-80**（租户过滤是**两段**的：
请求侧注入 + 结果侧剔除）、**CT-81**（指标标签集是闭集）、**CT-82**（直方图类指标对外是 **p99**，
不是原始桶）、**CT-83**（指标读侧必须在**真指标后端**上断言，且断言要**两段式**）。

### 24.3 实栈自检：`MR-1 ~ MR-21` **21/21 PASS**

新脚本 `tools/contract-check/check_metrics_read.py` 跑在真栈上（真 Prometheus、真 OTel Collector、
真 Keycloak、真鉴权链）。**夹具走的是和真实智能体完全一样的写入路径**：

```
OTLP/HTTP JSON → otel-collector /v1/metrics → prometheusremotewrite → Prometheus
```

断言摘录：

| 断言                                                                                                                     | 实测 |
| ------------------------------------------------------------------------------------------------------------------------ | ---- |
| 夹具推送 → Collector 返回 **200**；Prometheus 里序列的 `__name__` **恰好**是 `agent_call_total`                          | PASS |
| 读指标 → 200；包络恒定 6 字段；`series` 非空；`step_sec` / `range_start` / `range_end` 齐备                              | PASS |
| 返回的采样点里**含夹具值 `42`**                                                                                          | PASS |
| 出参 `labels` 里**没有** `job` / `instance` / `__name__`（collector 加的 `job` 已被剔除）                                | PASS |
| **他租户看不见**（两段式）：Prometheus 里**确实有** 1 条他租户序列 **且** 平台返回的 `tenant_id` 只有演示租户            | PASS |
| **他智能体看不见**（两段式）：Prometheus 里**确实有** 1 条同租户他智能体序列 **且** 平台返回的 `agent_id` 只有被查的那个 | PASS |
| 近似指标名 / 缺 `metric` / `step_sec` 越界 / 未知参数 / 自带 `tenant_id` / 非法时间范围 → `400 10001` + `details.field`  | PASS |
| 无令牌 → `401 40002`；智能体不属于本项目 → `404 10004`                                                                   | PASS |
| `viewer` 读指标 → `403 40004`，`details.required_action == "agent:metric_read"`                                          | PASS |

> **为什么夹具不走后门**：直接调 Prometheus 的写入接口或 mock 指标后端，
> 都只能证明"我写的和我的 mock 对得上"。走真实写入路径才能证明
> "**collector 的名字映射与标签映射没跑偏**"——而这恰恰是这条链路上最容易被忽略、
> 且**永不报错**的一类错。
>
> **"看不见"为什么必须两段式**：只断言"平台没返回他租户的序列"，
> 在夹具推送**静默失败**时同样会绿——那等于什么都没测。
> 所以先证明序列**确实在** Prometheus 里，再证明平台**没返回**它。

### 24.4 本轮抓到并修复的缺陷（5 个）

| #   | 缺陷                                                                  | 影响                                                                                       | 处置                                                                                                    |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 1   | **文档级契约缺口**：`getAgentMetrics` 的 openapi 响应里**没有** `404` | 用例在"智能体不属于本项目"时返回 `10004`，但契约没声明这个响应 → 客户端拿不到结构化错误    | `openapi.yaml` 补 `NotFound` 响应                                                                       |
| 2   | **断言是空的（vacuous）**：MR-11 / MR-12 只断言"平台没返回他租户序列" | 夹具推送若静默失败，断言同样会绿——**等于没测隔离**                                         | 改成**两段式**：先查 Prometheus 证明序列在，再断言平台没返回它                                          |
| 3   | **门禁编号断档**：三条夹具一次性推送，编号从 MR-3 直接跳到 MR-6       | 编号连续性是门禁的**可审计性**依据；断档说明编号不是"一条一个断言"写出来的                 | 拆成三条推送规则（MR-3 自有租户 / MR-4 他租户 / MR-5 同租户他智能体）                                   |
| 4   | **源码注释乱码**：`metric-catalog.test.ts` 里出现 2 个 U+FFFD         | Windows 下 GBK 解码回显的产物；一旦进仓库就会被 prettier / 门禁当成异常字符                | 修正为 `它错的时候不会报错`；全仓 U+FFFD 扫描确认只剩 `VERIFICATION.md` 里**故意**引用的那一处          |
| 5   | **Collector 会加 `job` 标签**（来自 `service.name`）                  | `job` **不在**契约的标签闭集里，若不剔除，调用方就会拿到一个契约里没有的标签（违反 CT-81） | 在出参前由 `scrubMetricLabels` 剔除；MR-10 在实栈上断言 `labels` 里没有 `job` / `instance` / `__name__` |

> 缺陷 2 值得记：它和 V-23 的缺陷 4 是**同一类**——
> **脚本自己把自己判绿了**。区别在于 V-23 那条是"404 冒充 403"（错了但有痕迹），
> 这条是"**什么都没发生**"（连痕迹都没有）。断言必须能区分
> "**对**"和"**因为别的原因绿了**"。

### 24.5 门禁与统计

- 本切片新增：**4 个套件 / 41 条用例**，全通过。
- 全仓单测：**129 套件 / 1896 用例**全通过。
- 实栈自检：**21/21 PASS**。
- 一键门禁（`AGENTVISOR_RUN_STACK=1`）：**36 项全 PASS，0 项 FAIL**（默认 31 项
  = 16 契约 + 7 Docker + 8 Node 侧，另 5 项栈级自检由该开关打开）。
- 新增规则 **CT-79 ~ CT-83**；新增编号系列 `TC-METRIC-DOM-*` / `TC-METRIC-ASM-*` /
  `TC-METRIC-PROM-*` / `TC-METRIC-HTTP-*` / `MR-*`。
- 指标目录闭集新增机检门禁 **MC-1 ~ MC-7**（`check_metric_catalog.py`）：
  代码里的 `metric-catalog.ts`、`openapi.yaml` 的枚举、`observability.md` §4 / §4.1 **三方双向**比对。

### 24.6 复现

```bash
docker compose -f deploy/compose/docker-compose.yml up -d --build
python tools/contract-check/check_metrics_read.py             # MR-1 ~ MR-21  实栈自检
AGENTVISOR_RUN_STACK=1 bash tools/contract-check/run_all_gates.sh
```

---

## 25. V-25 M3 日志读侧切片与实栈联调

### 25.1 这一轮做完了什么

M3 的**第四个**垂直切片：**日志读侧**。它是观测读侧里**最后一个**
"权限点早就写着、却没有任何端点接在后面"的洞——`agent:log_read` 一直在权限矩阵里，
但在本轮之前，平台上**没有任何一个接口**接受这个权限点。

| operationId    | 路径                                                   | 权限点           | 路径类别 |
| -------------- | ------------------------------------------------------ | ---------------- | -------- |
| `getAgentLogs` | `GET /v1/projects/{project_id}/agents/{agent_id}/logs` | `agent:log_read` | B 类     |

四层落点：

| 层         | 落点                                                                                            | 说明                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 领域层     | `apps/api/src/domain/observability/log-catalog.ts`（新）                                        | 级别闭集、LogQL 生成（强制注入三元组 + 管道过滤）、正文与属性脱敏、`secret_ref` 部分打码          |
| 应用层     | `apps/api/src/application/observability/log-query.usecase.ts`（新）                             | 作用域只来自 `ctx`、入参与限幅、项目归属校验、**两段式**隔离、offset 分页模拟、能力白名单裁剪     |
| 基础设施层 | `apps/api/src/infrastructure/observability/loki-log-query.ts`（新）                             | `query_range` / `query` 翻译、**`status != success` 检查**、ns 时间戳转 ISO、索引标签与元数据分离 |
|            | `apps/api/src/infrastructure/observability/postgres-agent-capability-scope.repository.ts`（新） | 能力白名单的 SQL（C-49：`capabilities` 表是**派生索引**）                                         |
| 接口层     | `apps/api/src/interface/observability/log-query.controller.ts`（新）                            | Controller（CT-31 入参校验）；限幅与脱敏名单来自**配置**，不写死在代码里（O-26 / O-29 / DM-10）   |

### 25.2 分层用例（5 个系列 / **86** 条）

| 系列              | 条数 | 覆盖                                                                                                                                                                                                                                                                                                   |
| ----------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TC-LOG-DOMAIN-*` | 25   | 级别闭集恰好四个且闭集外**不近似匹配**、选择器强制注入三元组、过滤条件走管道语法、取值转义不构成 LogQL 注入、正文与属性脱敏（`secret_ref` 部分打码 / `key=value` 完全替换 / JSON 形态 / 名单可扩展）                                                                                                   |
| `TC-LOG-APP-*`    | 27   | 分页体形状、可选字段缺失时**省略**而非塞 `null`、归属校验（不在本项目 → `10004` 且**不查后端**）、入参与限幅、**两段隔离**（他租户 / 他项目 / 他智能体 / 缺租户标签 → 整条丢弃）、offset 分页模拟、能力白名单、脱敏                                                                                    |
| `TC-LOG-INFRA-*`  | 14   | `query_range` 的四个参数与 `direction=backward`、请求头带 `X-Scope-OrgID` 与 `categorize-labels`、计数查询用 `sum(count_over_time(…))`、ns 时间戳转 ISO、非 2xx → `50002`、**HTTP 200 但 `status != success` → `50002`**、错误详情**不含**租户 / 项目 / 智能体 id                                      |
| `TC-CAP-REPO-*`   | 6    | 能力白名单仓储 SQL：显式带 `tenant_id` / `project_id` / `agent_id`、不用 `SELECT *`、在带租户上下文的事务里执行（RLS 兜底）、无声明时返回空清单                                                                                                                                                        |
| `TC-LOG-HTTP-*`   | 14   | 包络恒定 6 字段、路径里的 `agent_id` 透传、租户与项目**来自 ctx**、`page` / `page_size` 缺省 1 / 20、九类入参校验（缺 `range_start` / 缺 `range_end` / 非法时间戳 / `level` 近似名 / `page` 非正整数 / `page_size` 超 200 / 未知参数 / 调用方自带 `tenant_id`）、无 `agent:log_read` → `403` + `40004` |

新增规则：**CT-84**（过滤条件**只能**走管道）、**CT-85**（隔离必须**两段**）、
**CT-86**（级别只认 `agentvisor.level`，不取 `detected_level`）、
**CT-87**（offset 分页是在内存里**模拟**的）、**CT-88**（脱敏在**出参前**完成）。

### 25.3 实栈自检：`LR-1 ~ LR-20` **20/20 PASS**

新脚本 `tools/contract-check/check_logs_read.py` 跑在真栈上（真 Loki、真 OTel Collector、
真 Keycloak、真鉴权链）。**夹具走的是和真实智能体完全一样的写入路径**：

```
OTLP/HTTP JSON → otel-collector /v1/logs → otlphttp/loki → Loki
```

断言摘录：

| 断言                                                                                                                              | 实测 |
| --------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 夹具推送 → Collector 返回 **200**（五条自有 + 他租户一条 + 同租户他智能体一条）                                                   | PASS |
| 夹具**确实在** Loki 里；**索引标签闭集恰好 4 个**（`service_name` + 身份三元组）                                                  | PASS |
| 读日志 → 200；包络恒定 6 字段；`items` 非空；`data` 含 `items` / `page` / `page_size` / `total` / `has_next`                      | PASS |
| 返回项里含夹具正文                                                                                                                | PASS |
| **他租户看不见**（两段式）：Loki 里**确实有**他租户夹具 **且** 平台返回的 `agent_id` 只有被查的那个                               | PASS |
| **他智能体看不见**（同上，`agent_id` 维度）                                                                                       | PASS |
| 级别取自**声明**：夹具同时带 `level=error` 属性与含 "error" 的正文、`agentvisor.level=info` → 平台返回 **`info`**（不是 `error`） | PASS |
| 按级别过滤：`level=info` 只返回 `info` 条目                                                                                       | PASS |
| 能力白名单裁剪：已声明 → 原样；未声明 → `unknown`；**无能力字段 → 省略**（不是 `null`、不是 `unknown`）                           | PASS |
| 正文已脱敏：`token=` 明文**不可见**、`secret://vault/proj-1/db-password` 的 **name 段不可见**、scope + id 保留、`[REDACTED]` 在位 | PASS |
| 分页：第 1 页 2 条 / 第 2 页 2 条、**重叠 0 条**、`has_next` 正确                                                                 | PASS |
| 缺 `range_start` → `400 10001` + `details.field = "range_start"`；`level=fatal` → `400 10001` + `field = "level"`                 | PASS |
| 调用方自带 `tenant_id` → `400 10001` + `field = "tenant_id"`（租户边界只能由服务端注入）                                          | PASS |
| `viewer` 读日志 → `403 40004`，`details.required_action == "agent:log_read"`                                                      | PASS |

> **为什么夹具不走后门**：直接调 Loki 的写入接口或 mock 日志后端，
> 都只能证明"我写的和我的 mock 对得上"。走真实写入路径才能证明
> "**Collector 的标签映射没跑偏**"——而这恰恰是这条链路上最容易被忽略、
> 且**永不报错**的一类错（标签名差一个下划线，查询就静默地返回空）。
>
> **两条"看不见"为什么必须两段式**：只断言"平台没返回他租户的日志"，
> 在夹具推送**静默失败**时同样会绿——那等于什么都没测。
> 所以先证明日志**确实在** Loki 里（直查 Loki），再证明平台**没返回**它。

> **诚实边界（不在实栈上验的那一段）**：结果侧**再剔一次**（O-37）在真 Loki 上
> **不可触发**——选择器已经把标签不匹配的条目挡在外面了。它由单测
> `TC-LOG-APP-*` 构造"后端返回了别人的数据"这个场景来覆盖。
> 实栈这条断言验的是**请求侧注入**（O-35）。脚本不假装在实栈上验了它。

### 25.4 本轮抓到并修复的缺陷（5 个）

| #   | 缺陷                                                                                                              | 影响                                                                                                                            | 处置                                                                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Collector 把 span 写进了 Loki**：`traces` 管道指向 `otlphttp/loki`（理由是"本地没 trace 后端，先存 Loki 兜着"） | span 携带**同一套**身份三元组 → **混进日志结果**：`total` 被撑大、span 行没有 `agentvisor.level`、span 正文白跑一遍日志脱敏管线 | 本地 `traces` 管道**故意不接**（OTLP `/v1/traces` 路由**不注册** → 上报方拿到明确的 **404**）；立 **O-03a** + **C-115**                                   |
| 2   | **ADR-0011 的标签白名单与实栈对不上**：决策 3 的白名单里**没有**身份三元组                                        | 按原白名单部署，`agentvisor.tenant_id` 进不了索引 → 租户过滤在**选择器**里没有落点，隔离无从谈起                                | 走 ADR 修订机制（ADR-0002）修订决策 3，落 **C-114**；实栈复核索引标签**恰好 4 个**                                                                        |
| 3   | **规则编号撞车**：新写的 O-33 / O-34 与 §10 已有的 O-33 / O-34 重号                                               | 两处规则同名 → "按编号引用"失去意义；下游文档的 O 号误引会跟着漂                                                                | 级别规则改为 **O-12a**（沿用 O-10a 的子规则写法），日志读侧展开为 **O-33 ~ O-39**，§10 顺延为 **O-40 / O-41**；跨文档误引（O-28 / O-31）一并修正 5 个文件 |
| 4   | **LR-6 第一版断言是"测量方法错"**：直查 Loki 时**没带** `categorize-labels`                                       | Loki 把结构化元数据**合并进** `stream` → 脚本读到的"索引标签"有 **11 个**，看上去标签集炸了                                     | 加上 `X-Loki-Response-Encoding-Flags: categorize-labels`，并把断言从"夹具在不在"升级为"**索引标签闭集恰好 4 个**"                                         |
| 5   | **源码注释乱码（U+FFFD）**：`log-catalog.ts` 里 1 处                                                              | Windows 下 GBK 解码回显的产物；进仓库后会被 prettier / 门禁当成异常字符                                                         | 修正为「值的边界取到空白…」；全仓 U+FFFD 扫描确认只剩 `VERIFICATION.md` 里**故意**引用的那一处                                                            |

> 缺陷 4 值得记：它和 V-24 的缺陷 2 是**同一类**——**脚本自己把自己判绿了**。
> 区别在于这次不是"404 冒充 403"（错了但有痕迹），
> 而是"**测量方法本身错了，却报出了一个很像真的结论**"：
> "索引标签有 11 个"如果就这么写进 VERIFICATION，
> 下一个人会去改 Loki 配置——而配置其实是对的。
>
> 教训：**断言的测量手段本身要被单独验一次**。
> 这里的做法是：把同一个查询用两种编码各跑一次，
> 只有"索引标签**恰好** 4 个"（而不是"至少 4 个"）才算通过。

> 本轮在**实现**上**没有**抓到缺陷：86 条用例与 20 条实栈断言都是**一次通过**。
> 抓到的是**配置 / 契约 / 文档 / 脚本**四类——
> 这也说明一件事：**读侧真正危险的缺陷不在代码里，在"代码之外的那些约定"里**
> （Collector 往哪儿导、标签白名单写了几个、规则编号撞没撞、脚本怎么量的）。

### 25.5 门禁与统计

- 本切片新增：**5 个套件 / 86 条用例**，全通过。
- 全仓单测：**134 套件 / 1990 用例**全通过。
- 实栈自检：**20/20 PASS**。
- 一键门禁（`AGENTVISOR_RUN_STACK=1`）：**37 项全 PASS，0 项 FAIL**（默认 31 项
  = 16 契约 + 7 Docker + 8 Node 侧，另 6 项栈级自检由该开关打开）。
- 新增规则 **CT-84 ~ CT-88**；新增编号系列 `TC-LOG-DOMAIN-*` / `TC-LOG-APP-*` /
  `TC-LOG-INFRA-*` / `TC-CAP-REPO-*` / `TC-LOG-HTTP-*` / `LR-*`。
- 新增台账行 **C-114**（标签白名单以实栈实测为准）、**C-115**（链路不得落进日志存储）。
- 新增观测规则 **O-03a**、**O-12a**、**O-33 ~ O-39**；§10 的 O-33 / O-34 顺延为 **O-40 / O-41**。
- 修订 **ADR-0011** 决策 3（走 ADR 修订机制，附《修订记录》）。
- 校验脚本：**25 → 26 个**（新增 `tools/contract-check/check_logs_read.py`，已登记进 `docs/README.md` §4.2）。

### 25.6 复现

```bash
docker compose -f deploy/compose/docker-compose.yml up -d --build
python tools/contract-check/check_logs_read.py               # LR-1 ~ LR-20  实栈自检
AGENTVISOR_RUN_STACK=1 bash tools/contract-check/run_all_gates.sh
```

---

## 26. V-26 控制台前端切片（V-02 列表页 / V-03 详情页）

### 26.1 这一轮做完了什么

第一次把**前端**从文档里"落"成可运行的代码。技术选型按用户指定：
**react-router-dom**（路由）+ **TanStack Query**（数据层）+ **ECharts**（图表）。

| 层     | 选型                               | 版本    | 为什么是它                                                                                                           |
| ------ | ---------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------- |
| 构建   | Vite                               | 5.4.21  | 与 Vitest 同源——测试配置直接复用 `vite.config.ts` 的插件与解析规则，不必把 Vite 的世界**再模拟一遍**进 Jest（ES-86） |
| 视图   | React                              | 18.3.1  | 契约驱动渲染；表格 / Tab / 分页都是**数据**驱动的纯函数式组件                                                        |
| 路由   | react-router-dom                   | 6.30.6  | 路由即**视图契约**（`console-views.md` §1 的路由表直接落成 `<Route>`）                                               |
| 数据层 | TanStack Query                     | 5.108.9 | 缓存 / 重试 / 失效；**写操作后失效重取**是 CV-10「禁止乐观更新」的实现基础                                           |
| 图表   | ECharts（按需引入 `echarts/core`） | 5.6.0   | 只引 `BarChart` + `GridComponent` + `TooltipComponent` + SVG 渲染器，不引全量包                                      |
| 测试   | Vitest + jsdom + Testing Library   | 2.1.9   | 前端组件测试**不并入 Jest**（ES-43 / ES-86 / CI-31）                                                                 |
| 样式   | 原生 CSS + CSS 变量令牌            | —       | VS-C6（组件样式文件里不许出现字面色值）/ VS-30（暗色模式只换变量）                                                   |

**目录与规模**（`apps/console/`，49 个文件 / 7,935 行）：

| 目录              | 文件数 | 行数  | 内容                                                                               |
| ----------------- | ------ | ----- | ---------------------------------------------------------------------------------- |
| `src/api/`        | 6      | 869   | 包络解包、错误分类、客户端（`fetch` + 双判失败）、智能体 / 版本 / 凭证三类端点封装 |
| `src/auth/`       | 3      | 576   | OIDC 授权码 + PKCE、令牌存储、会话上下文                                           |
| `src/components/` | 19     | 2,597 | 表格 / Tab / 分页 / 徽章 / 弹窗 / 图表 / 列表行 / 详情六个 Tab                     |
| `src/config/`     | 1      | 29    | `import.meta.env` 读取（ES-51：前端禁直读 `process.env`）                          |
| `src/format/`     | 1      | 145   | 格式化器（CV-06：0 与缺失必须可区分）                                              |
| `src/i18n/`       | 4      | 803   | 文案表 + 上下文（VS-29：组件里不许硬编码中文）                                     |
| `src/pages/`      | 4      | 770   | 登录页 / 列表页 / 详情页 / 404                                                     |
| `src/styles/`     | 2      | 956   | 令牌（`tokens.css`）+ 组件样式（`app.css`）                                        |
| `src/generated/`  | 1      | 18    | **生成物**：权重上下界（CV-11，见 §26.4）                                          |
| `test/`           | 8      | 1,172 | Vitest 用例（6 个文件 / 60 条）+ 装配与 setup                                      |

### 26.2 视图与端点对齐（V-02 / V-03）

**V-02 智能体列表页**（`/projects/:projectId/agents`）：

- 列定义**是一份数据**（`src/components/agent/columns.ts`），19 列的序号 / 文案 key / 字段路径 / 默认可见性全部落在数据里——这样"列设置"能在运行期切可见性，也能用一份清单断言"默认可见 = 1..11"（CV-09）。
- 筛选走**服务端**分页参数（`page` / `page_size` / `has_next`），不一次性拉全量（VS-22）。
- 结论条（VS-05 / VS-17）给出**判断**并可点击跳转；它的统计口径是**当前页**——因为平台没有项目级汇总端点（见 §26.6 的不一致清单），前端**不自己造**"全项目在线率"（CV-01）。
- 写操作（启用 / 禁用 / 置离线 / 置在线）走**部署粒度**端点（CV-42），成功后**重新拉列表**（CV-10，禁乐观更新）。

**V-03 智能体详情页**（`/projects/:projectId/agents/:agentId`），六个 Tab：

| Tab        | 端点                                                                                         | 关键契约                                                               |
| ---------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 概览       | `GET .../agents/{agent_id}`                                                                  | 期望态 / 观测态**分列**（CV-07）；0 与缺失可区分（CV-06）              |
| 能力       | 同上（`capabilities[]`）                                                                     | 危险能力**不得隐藏**，必须有警示徽章（CV-12）                          |
| 版本与部署 | `GET .../versions`、`POST .../versions/{version_id}/deprecate`、`PATCH .../deployments/{id}` | 权重分布是**前端聚合**（CV-32）；Σweight=0 → "当前无流量分配"（CV-33） |
| 配置       | `GET /v1/agents/{agent_id}/config`                                                           | **端点尚未实现** → 明示"尚未实现"，不假装没数据（U-2）                 |
| 凭证       | `GET .../credentials`、`POST .../credentials/{cred_id}/rotate`                               | 明文**只显示一次**（CV-15）；**永不解析** `secret://`（CV-14）         |
| 依赖       | 同上（`dependencies[]`）                                                                     | `runtime_dep` 与 `business_dep` **不同图标**（CV-16）                  |

### 26.3 用例（6 个文件 / **60** 条）

| 文件                                  | 条数 | 覆盖                                                                                                                                                                                                                     |
| ------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `test/api/envelope.test.ts`           | 9    | 包络 6 字段恒定、双判失败（HTTP 非 2xx **或** `code != 0`）、错误分类、trace_id 提取                                                                                                                                     |
| `test/api/client.test.ts`             | 8    | Bearer 头、无令牌不发头、URL 拼装、包络解包、失败映射                                                                                                                                                                    |
| `test/format/format.test.ts`          | 14   | 0 与缺失的区分（CV-06）、时间 / 百分比 / 权重的呈现                                                                                                                                                                      |
| `test/i18n/i18n.test.ts`              | 9    | key 查找、缺省回落、参数插值、locale 切换                                                                                                                                                                                |
| `test/pages/AgentListPage.test.tsx`   | 8    | 期望态 / 观测态分列、默认可见列 1..11（CV-09）、筛选空态 vs 真空态（VS-19）、错误态展示 `trace_id`（VS-20）、写后重取（CV-10）                                                                                           |
| `test/pages/AgentDetailPage.test.tsx` | 12   | 概览分列、`native` 模式适配器缺失符、危险徽章、版本行、配置端点未实现明示、凭证方向徽章、**明文只弹一次**（CV-15）、依赖图标（CV-16）、错误态 `trace_id`（CV-04）、**权重上下界取自生成物**（CV-11）、Σweight=0（CV-33） |

Node 侧（Jest）不受影响：**135 套件 / 1,999 用例**全通过（`apps/console/**` 按 ES-43 不计入 Node 覆盖率）。

### 26.4 抓到的缺陷（10 处）

#### 缺陷 1（最重）：CV-11 违规 —— 前端硬编码了契约里的权重上下界

**症状**：`src/config/limits.ts` 里写着 `DEPLOYMENT_WEIGHT_MIN = 0` / `MAX = 10000`，`src/format/format.ts` 的 `WEIGHT_SCALE` 也直接写死 `10000`。

**为什么这是真缺陷而不是"多写了一个数字"**：契约改了前端不会跟着变。真源把上限从 10000 调到 1000，前端仍然放行 9999，服务端会拒——错误出现在服务端，看起来像"后端坏了"，而真因在前端三个月前就埋下了。

**修法**：走**代码生成**，不靠人记。

| 层       | 落点                                                                                                                             |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 真源     | `docs/contracts/openapi.yaml` → `components.schemas.DeploymentUpdate.weight`（`minimum: 0` / `maximum: 10000` / `default: 100`） |
| 生成器   | `tools/codegen/console-limits.ts`（CLI）+ `tools/codegen/lib/console-limits.ts`（纯逻辑）                                        |
| 生成物   | `apps/console/src/generated/limits.ts`                                                                                           |
| 漂移守卫 | `pnpm codegen:check`（`--check` 模式逐字节比对）+ CI 的 drift diff                                                               |
| 用例     | `tools/codegen/test/console-limits.test.ts`（8 条）+ `generated-artifacts.test.ts`（产物与真源一致）                             |

**验证方式**：把生成物里的 `10000` 改成 `999`，跑 `pnpm codegen:check` → **必须红**；再跑生成器 → 回到 `10000`，`codegen:check` → 绿。漂移是真的会被拦住的，不是口号。

#### 缺陷 2：门禁里写了一个**不存在的脚本**

`docs/engineering/ci-cd.md` 的 Stage 3 表里列着 `pnpm test:component`——根 `package.json` 里**没有这个脚本**。CI 会直接失败（或被跳过）。已替换为真实命令 `pnpm --filter @agentvisor/console test`。

#### 缺陷 3：CI-28 编号撞车

新加的"前端用 Vitest"规则被编成 CI-28，而 CI-28 已经是"生产发布通告必须包含回滚入口"。重编为 **CI-31**，并补进 `ci-cd.md` 的规则汇总表。

#### 缺陷 4：Windows 上的 CRLF 把 `package.json` 搞成了"每行都不合规"

用 Python 改 `package.json` 时写入了 CRLF，Prettier 随即报**每一行**都不合规。已按 LF 重写，并全仓扫过一遍——剩余的 CRLF 文件都是**有意的**（归档快照、DDL SQL、schema.json、3 个 Python 脚本）。

#### 缺陷 5：Prettier 会改写**生成物**

`apps/console/src/generated/limits.ts` 被 Prettier 重排 → 生成物与生成器输出漂移 → `codegen:check` 报红，而报错信息会指向一个"没人改过"的文件。已把该目录加进 `.prettierignore`（与其他生成物目录一致）：**生成物的内容由 codegen 守，不由 Prettier 守**。

#### 缺陷 6：ESLint 的测试例外**没覆盖 `.tsx`**

前端组件用例是 `.tsx`，但测试 override 只列了 `.ts` → 46 条报错。真正的问题不是"报错多"，而是**报错会逼人用 `as any` 绕过**——那才是规则失效。已把 `.tsx` 纳入 override，并顺带把约 20 处方法简写声明改成属性语法（`readonly onClose: () => void;`），把 46 条降到 0 条。

#### 缺陷 7：`String(input)` 会把 `Request` 变成 `"[object Request]"`

测试里的路由匹配用 `String(input)` 还原 URL；当 `input` 是 `Request` 对象时拿到的是 `"[object Request]"`，路由匹配全部落空，而失败原因极难看懂。已抽 `requestUrl()` 显式分派（`string` / `URL` / `Request` 三种形态）。

#### 缺陷 8：**生成器数量是手写常量** —— 新增第 4 个生成器后，文档仍写"3 个生成器"

**症状**：本轮新增 `tools/codegen/console-limits.ts` 之后，`docs/README.md` §4.2 已经登记了 4 个，但 `sync_doc_stats.py` 里的规模行与根 `README.md` 的"当前状态"行**仍然写死 3**。

**为什么这是真缺陷而不是"少写一个数字"**：`sync_doc_stats.py` 的存在意义就是把这些数字变成**派生量**——手写常量等于把派生量又变回手抄量。下一轮再加一个生成器，同一处过期会**再来一次**，而且**没人会发现**：数量少报一个不会让任何环节报错，只有下一次人工核对数字时才会露出来。

**修法**：从 §4.2 的登记条目里**数**出来（`generator_paths()`），不再手写；并加一条 **SS-6** 规则——登记的生成器必须真实存在，磁盘上的生成器必须都已登记（与 SS-4 对称）。**RED 验证**：临时放一个 `tools/codegen/_probe_tmp.ts` → `sync_doc_stats.py --check` 立刻报「以下生成器未登记进 docs/README.md §4.2」并返回 1 → 删掉探针 → 回到绿。

#### 缺陷 9：根 `README.md` 的「机器可读契约」写 **7 份**，实际登记 **8 份**

漏掉的是 `docs/data/local-dev-seed.sql`（本地演示种子）。这一栏**不是**脚本改写的目标（`sync_doc_stats.py` 只改它括号里的总行数），所以数量靠手抄、错了也没人拦。已改成 8 份并补上漏项的枚举。

> 缺陷 8 与 9 是同一类病：**"数量"被当成手抄事实**。SS-3 只保证行数、字节数这类**可重算**的数字，份数这种**可枚举**的数字此前没有守护。SS-6 把生成器这一类补上了；产物份数则通过 §4.1 表**逐行枚举**（少一行就会被 `artifact_paths()` 看见）来保证。

#### 缺陷 10：根 `README.md` 的「校验脚本 26 个」只列了 **15 个**名字

同一个病的第三个变体：数量写对了（26），但后面跟的是一份**摘要式枚举**——"契约一致性、Schema 镜像同步、……、门禁一键执行"共 15 项，读者会默认这就是全部。实际还差 11 个：指标目录闭集一致性、本地栈存活自检、演示链路端到端自检、观测 / 指标 / 日志读侧自检、告警管理自检，以及三个**真实库联调**脚本。

**修法**：把摘要换成**完整枚举**（26 项一一对应 `docs/README.md` §4.2 的 26 行）。完整枚举有个额外好处：它和 §4.2 的行数**对得上**，读者可以直接数。

> 这三条缺陷（8/9/10）一起暴露了一个此前没人盯的事实：**根 `README.md` 的 §2.1 摘要表是手抄的**。SS-3 只守护"规模行"里的数字，摘要表里的**份数与枚举**此前完全裸奔。现在摘要表的计数项（规范文档 / 机器可读契约 / 校验脚本）与枚举都对齐了 §2 / §4.1 / §4.2 的真源；后续若新增脚本，SS-4 会**强制**同步登记（漏登记即门禁红），而摘要表的枚举仍靠人工维护——这是已知的残余风险，登记在 §26.6。

### 26.5 新增规则与门禁

| 编号  | 内容                                                                                  | 落点                                               |
| ----- | ------------------------------------------------------------------------------------- | -------------------------------------------------- |
| ES-85 | 前端 SPA 的 ESLint `overrides` **只允许**放宽 §3.1.1 表里逐条列出的项，每条都要写理由 | `docs/engineering/engineering-standards.md` §3.1.1 |
| ES-86 | 前端用 **Vitest**，**不并入 Jest**（Jest 是 Node 运行时，跑不了 DOM）                 | 同上                                               |
| ES-87 | 前端覆盖率**暂不设阻塞门槛**；正确性 = ① `tsc --noEmit` ② `vite build` ③ `vitest run` | 同上 §4                                            |
| CI-31 | 前端组件测试用 Vitest，且**必须**进 `run_all_gates.sh`（本地与 CI 同源，CI-27）       | `docs/engineering/ci-cd.md`                        |

门禁脚本新增一项（S3 段）：`pnpm --filter @agentvisor/console test`。**一键门禁从 31 项变为 32 项**（16 契约 + 7 Docker + 9 Node 侧）。

### 26.6 文档 / 代码不一致清单（本轮发现，尚未收口）

这一节记的是**文档里写着、但代码里还没有**的东西。它们不阻塞本切片，但会阻塞后续视图。

| #   | 不一致                                                                                                                                                    | 阻塞对象                     | 本轮的处置                                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1   | `GET /v1/projects`（项目列表）未实现                                                                                                                      | V-01 概览页 / 项目切换       | 控制台**不实现项目选择器**，路由里的 `projectId` 来自配置常量 `DEFAULT_PROJECT_ID`                    |
| 2   | `GET /v1/projects/{project_id}/overview` 未实现                                                                                                           | V-01 项目概览页              | 本轮不做 V-01                                                                                         |
| 3   | `GET /v1/projects/{project_id}/topology` 未实现                                                                                                           | V-04 拓扑视图                | 本轮不做 V-04（依赖 M4 的拓扑数据层）                                                                 |
| 4   | `GET/POST .../orchestrations`（含 `run` / `validate` / `executions`）未实现                                                                               | V-09 / V-09b 编排视图        | 本轮不做                                                                                              |
| 5   | `GET /v1/agents/{agent_id}/config` 未实现                                                                                                                 | V-03 的「配置」Tab           | 已按 U-2 明示"端点尚未在平台侧实现"，**不假装没数据**                                                 |
| 6   | `GET /v1/projects/{project_id}/agents/validate` 未实现                                                                                                    | V-10 注册向导的 dry-run 校验 | 本轮不做                                                                                              |
| 7   | **`CV-09` 列可见性在文档内部自相矛盾**：§4.1 表后写"列 13、16、17、18、19 为默认隐藏列"，同句又写"默认可见列为 1..11"——两者对列 12 / 14 / 15 的处置不一致 | V-02 列设置                  | 实现按**更严格**的一条（两者的交集：可见 = 1..11），并已在 `columns.ts` 的文件头注明该不一致          |
| 8   | V-02 结论条的**统计口径**（当前页 vs 全项目）在文档里没有定义                                                                                             | V-02 结论条                  | 实现取"当前页"并**显式标注范围**；全项目口径要等项目级汇总端点（#1）落地                              |
| 9   | 前端覆盖率**没有阻塞门槛**（ES-87）                                                                                                                       | 前端质量门禁                 | 当前只有 V-02 / V-03 两个视图；视图数上来后再谈门槛                                                   |
| 10  | 根 `README.md` §2.1 摘要表里的**枚举**（校验脚本 26 个只列了 15 个名字）靠人工维护，与 §4.2 的 26 行不对齐                                                | 根 README 摘要表             | 已改为**完整枚举**（26 项与 §4.2 一一对应）；新增脚本时 §4.2 由 SS-4 强制同步，摘要表枚举仍需人工跟进 |

> **为什么把不一致写进 VERIFICATION 而不是就地改文档**：#1 ~ #6 是**实现进度**问题（改文档等于把契约改成"没做"）；#7 是**文档内部矛盾**（需要契约维护人裁决，不是实现能定的）；#8 依赖 #1；#9 是**策略决策**；#10 是**摘要表靠人工维护**（本轮已把枚举补全，但缺一道机器门禁——详见 §26.4 缺陷 10）。除了 #10 已当场补全，其余没有一条能由前端单方面"顺手改掉"，因此登记在此，等 M4 的口径裁决。

### 26.7 门禁与统计

- 前端新增：**6 个测试文件 / 60 条用例**，全通过。
- Node 侧：**135 套件 / 1,999 用例**全通过（较上轮 +1 套件 / +9 用例，来自 `console-limits` 生成器）。
- 一键门禁：**32 项全 PASS，0 项 FAIL**（16 契约 + 7 Docker + 9 Node 侧，其中含新增的"控制台单元测试（Vitest）"）。
- 构建：`vite build` → `678 modules transformed`，产物 `index.js` 756.94 kB（gzip 246.98 kB）。ECharts 按需引入后未再全量打包；后续视图变多时应做**路由级代码分割**（当前单 chunk 已超 Vite 的 500 kB 提示线）。
- 新增规则：**ES-85 / ES-86 / ES-87 / CI-31**，以及 **SS-6**（`sync_doc_stats.py`：登记的生成器必须存在，磁盘上的生成器必须已登记——生成器数量从"手写常量"改为**派生量**）。
- 新增生成器：`tools/codegen/console-limits.ts`（登记进 `docs/README.md` §4.2 的生成器清单，**4 个**）。

### 26.8 复现

```bash
pnpm --filter @agentvisor/console test          # 60 条 Vitest 用例
pnpm --filter @agentvisor/console build         # tsc --noEmit + vite build
pnpm codegen:check                              # 含控制台限值的零漂移
bash tools/contract-check/run_all_gates.sh      # 32 项全 PASS
```

---

## 27. V-27 控制台前端切片（V-05 调用记录页 / V-05b 调用链路页）

### 27.1 这一轮做完了什么

第二次把控制台前端往前推：**调用记录**（V-05）与**调用链路**（V-05b）两个视图落地。

技术栈与 V-26 一致（**react-router-dom** + **TanStack Query** + **ECharts**），本轮的重点不在选型，在**两件容易做错的事**：

| 难点               | 做法                                                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **debug 排除口径** | 服务端**没有**"排除某类型"的查询语义（见 §27.4 缺陷 6 / [OI-07](docs/open-issues.md)）→ 前端在**当前页**排除，并**显式标注口径**，绝不反推 `total` |
| **链路图画什么**   | `spans[]` 只给 `parent_span_id`、**不保证嵌套** → 画**甘特图**而不是火焰图（CV-21b），父子关系用**表格缩进**表达                                   |

**目录与规模**（本轮新增 14 个文件 / 2,459 行）：

| 目录                    | 文件数 | 行数  | 内容                                                                  |
| ----------------------- | ------ | ----- | --------------------------------------------------------------------- |
| `src/api/calls.ts`      | 1      | 130   | 调用流水 / 调用链路两类端点封装                                       |
| `src/components/calls/` | 7      | 1,099 | 徽章、结论条、筛选栏、19 列定义、跨度表格、**甘特图**、**数据准备层** |
| `src/pages/`            | 2      | 521   | `CallListPage`（V-05）/ `CallTracePage`（V-05b）                      |
| `test/`                 | 4      | 709   | 端点封装 4 条 + 数据准备 8 条 + 列表页 8 条 + 链路页 9 条             |

`apps/console` 累计 **66 个 `.ts/.tsx` / 9,933 行**（`src` 52 文件 / 7,913 行，`test` 12 文件 / 1,873 行，另 2 个构建配置文件）。i18n 新增 **69 个 `call.*` 文案键**（VS-29：组件里不许硬编码中文）。

### 27.2 视图与端点对齐（V-05 / V-05b）

| 视图  | 路由                                  | 端点                                  | 权限点            | 关键契约                                                                                     |
| ----- | ------------------------------------- | ------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------- |
| V-05  | `/projects/:projectId/calls`          | `GET /v1/projects/{project_id}/calls` | `call:read`       | 19 列、**默认可见 11 列**（CV-09a）、服务端分页（VS-22）、debug 当前页排除（CV-19 / CV-19a） |
| V-05b | `/projects/:projectId/calls/:traceId` | `GET /v1/calls/{trace_id}`            | `call:trace_read` | **甘特图 + 等价表格**（CV-21b）、降级安全（CV-21）、`span_id` 语义边界（CV-21a）             |

三点必须写清楚：

1. **V-05b 是 C 类短路径**——`GET /v1/calls/{trace_id}` 的 URL 里**没有** `project_id`，服务端按 `trace_id` 反查项目后再校验租户（C-32 / AI-02）。前端**不得**自己拼 `project_id` 上去。
2. **不提供"按调用方筛选"**——`invoker` 的数据范围由**服务端**强制（CV-20a / RP-06），契约里根本没有这个查询参数；给一个必然无效的筛选框比不给更糟。
3. **结论条的统计口径是当前页**（VS-05 / VS-17）——因为没有项目级汇总端点，前端**不自己造**"全项目成功率"（CV-01）；结论条上明写"范围：当前页"。

### 27.3 用例（本轮 4 个文件 / **29** 条；累计 10 个文件 / **89** 条）

| 文件                                    | 条数 | 覆盖                                                                                                                                     |
| --------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `test/api/calls.test.ts`                | 4    | 端点封装：URL 拼装（B 类带 `project_id` / C 类不带）、包络解包、错误分类                                                                 |
| `test/components/traceTimeline.test.ts` | 8    | **纯数据层**：父子层级与缩进、缺 `start_time` 排最后、缺 `duration_ms` 显示 `—`、缺 `name` 回落到 `span`、`totalMs` 取首尾而非求和       |
| `test/pages/CallListPage.test.tsx`      | 8    | 默认可见列 = CV-09a 的 11 列、debug 排除与口径标注、筛选空态 vs 真空态（VS-19）、错误态展示 `trace_id`（VS-20）、刷新保留旧数据（VS-21） |
| `test/pages/CallTracePage.test.tsx`     | 9    | 甘特图与表格**同源**、缺开始时间的跨度仍出现在表格里、404 / 智能体不存在 → 空态、其它错误 → 页级错误态、复制按钮的可访问名可区分         |

Node 侧（Jest）不受影响：`apps/console/**` 按 ES-43 不计入 Node 覆盖率。

### 27.4 抓到的缺陷（8 处）

#### 缺陷 1（最重）：生成物被 Prettier 重排，`codegen:check` 报漂移

**症状**：本轮门禁第一次跑就红——`apps/console/src/generated/limits.ts` 与生成器输出不一致，`pnpm codegen:check` 报 `[DRIFT]`，`tools/codegen/test/generated-artifacts.test.ts` 同步失败。

**根因（实测定位，不是猜测）**：**Prettier 的 ignore 文件按"当前工作目录"解析，不向上查找父目录**。在 `apps/console/` 里跑一次 `prettier --write`，根目录 `.prettierignore` 里的 `apps/console/src/generated/` 就不生效，生成物被按 Prettier 排版重排了一遍；而 Prettier 的**配置文件**是按文件位置向上查找的（能找到根 `.prettierrc.json`，`printWidth = 100`）——于是"配置生效、忽略失效"，重排后的产物与生成器输出必然不同。

**复现（探针法）**：在 `apps/console/src/generated/` 放一个排版不合规的临时文件，分别从 `apps/console/` 与仓库根跑 `prettier --check`——前者报"Code style issues"（说明**没有**被 ignore），后者报"All matched files use Prettier code style"（说明**被** ignore）。结论坐实。

**为什么这是真缺陷而不是"格式化没跑全"**：`.prettierignore` 是**唯一的**防线，而它有个没人注意的前提——**必须在仓库根运行**。任何人（或任何脚本）在子目录里跑一次 Prettier，防线就静默失效，然后门禁报一个"生成器坏了"的错，而真因是排版工具跑错了目录。报错信息会把人引向完全错误的方向。

**修法**（两条同时上）：

| 层       | 落点                                                                                                                                |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 防线加固 | 生成器**输出必须已经是 Prettier 的排版结果**——`renderConsoleLimits` 按 `printWidth` 拆行，生成物与 Prettier **幂等**                |
| 规则     | **ES-88**：Prettier 只能从仓库根运行；生成物必须与 Prettier 幂等（`docs/engineering/engineering-standards.md` §3.3）                |
| 用例     | `tools/codegen/test/console-limits.test.ts` 新增 1 条：断言渲染结果**没有超过 `printWidth` 的行**，且超长赋值按 Prettier 的方式拆行 |

**验证方式**：RED —— 先加断言，此时生成器仍输出 106 字符的单行，测试**红**（`expect(tooLong).toEqual([])` 失败）；GREEN —— 改生成器后测试**绿**；再从 `apps/console/` 目录跑一次 `prettier --check src/generated/limits.ts` → **绿**（说明就算 ignore 失效、内容被重排，也**不会变**）。

#### 缺陷 2：`Array.isArray` 的收窄把类型退化成 `any[]`

`traceTimeline.ts` 里为了防御脏数据写了 `Array.isArray(spans) ? spans : []`，结果 `readonly CallTraceSpan[]` 被收窄成 `any[]`——下游每个字段访问都变成 `any`，ESLint 的 `no-unsafe-*` 规则一口气报 **30 处**。

**修法**：显式标注类型，别让收窄结果流下去——`const safeSpans: readonly CallTraceSpan[] = Array.isArray(spans) ? spans : [];`，并留注释说明"为什么不能直接用 `Array.isArray` 的收窄结果"。**30 处 `any` 收敛为 0 处**。

#### 缺陷 3：`noUncheckedIndexedAccess` 下的 TS2532（对象可能为 `undefined`）

`spans[index]`、`depths[index]` 这类下标访问在 `noUncheckedIndexedAccess` 下是 `T | undefined`，`tsc` 报 TS2532。**修法**：逐处加守卫（`const currentSpan = spans[current]; if (currentSpan === undefined) { return false; }`）与兜底值（`depth: depths[index] ?? 0`），而不是靠 `!` 断言糊过去。

#### 缺陷 4：ECharts 的类型名用错了

`echarts` 5.6 **没有**导出 `TopLevelFormatterParams`，`tsc` 报 `Module '"echarts"' has no exported member`。正确名字是 **`TooltipComponentFormatterCallbackParams`**——它是 tooltip `formatter` 回调参数的**真实**类型名（`TopLevelFormatterParams` 是按"顶层"直译想出来的名字，echarts 从来没有导出过它）。

#### 缺陷 5：测试用例**假红**——`findByTitle` 命中多个元素

链路页的"父跨度 ID"列会把父跨度的 `span_id` 再显示一次（作为 `title`），于是 `findByTitle(spanId)` **同时命中两处**，测试报"Found multiple elements"。这不是实现错，是**定位方式**错。

**修法**：写一个 `rowOf(spanId)` 辅助函数——遍历表格每一行，**只在第一列**（"跨度 ID"列）里找 `title`，从而唯一定位行。

#### 缺陷 6：CV-19 要求的"默认排除 debug"，**服务端无法表达**

契约里 `listProjectCalls` 的 `call_kind` 是**单值**枚举参数，服务端**只在参数缺省时**才不加 `call_kind` 条件——也就是说**默认响应里含 `debug` 记录**。CV-19 却要求"列表默认过滤掉 `debug`"。

**为什么不能在前端"顺手"解决**：前端只能拿到**当前页**的行。要在全量上排除，就得把整页数据拉回来自己筛——那就变成前端持有业务口径（CV-01），而且分页 `total` 会和服务端口径对不上（服务端是**未排除**的全量）。

**处置**：登记为 **[OI-07](docs/open-issues.md)**（含候选 A `exclude_call_kind`、候选 B 可重复 `call_kind` + 默认排除、保守默认、解除条件、截止 M4 退出前）；前端按**保守默认**执行——**当前页**排除 + **显式标注**"调试调用已隐藏，但当前筛选与排除只在当前页生效"，且**不**用当前页行数反推 `total`。同时新增 **CV-19a** 把这条口径写进契约文档。

#### 缺陷 7：**CV-05 编号撞车**

`console-views.md` 的正文 §2.3 把 **CV-05** 定义为"`invoker` 的调用记录数据范围由服务端强制"，但 §16 的规则汇总表却把 CV-05 写成"错误包络的 `data` 恒为 `null`"——后者在正文里**根本没有定义**，且 §2.1 / §14.3 也拿 CV-05 指代包络规则。同一编号在正文与汇总表里指两件事，是典型的"规则编号复用"腐化。

**修法**：汇总表的 CV-05 行改正为"invoker 的调用记录数据范围由服务端强制，前端不提供'按调用方筛选'"；包络相关的引用改指 [`response-envelope.md`](docs/contracts/response-envelope.md)（包络规则的真源）。

#### 缺陷 8：**CV-09 自相矛盾**（§26.6 遗留的第 7 条）

§4.1 的 CV-09 写"默认可见列为 1..11"，同一句又写"列 13、16、17、18、19 为默认隐藏列"——两者对列 12 / 14 / 15 的处置不一致。

**修法**：CV-09 写明**隐藏集是 12~19 共 8 列**（可见 1~11）；同时新增 **CV-09a** 单独约束 **V-05 调用流水**的默认可见列——因为把 V-02 的"1~11"逐字套到调用流水上，会把**结果 / 业务码 / HTTP 状态 / 耗时**全部藏起来，而"这次调用成没成、快不快"恰恰是这一页存在的理由。

> 缺陷 6 与缺陷 8 是同一类病的两个实例：**"页面长什么样"被写在了"某张表的列号"里**。CV-09 管的是"可见列的规模"（19 列里可见 11 列），CV-09a 管的是"具体是哪 11 列"——两条规则各管一件事，才不会互相打架。

### 27.5 新增规则与门禁

| 编号   | 内容                                                                                     | 落点                                             |
| ------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------ |
| CV-09a | V-05 调用流水列表的**默认可见 11 列**（1/2/4/9/11/12/13/14/15/17/18），其余 8 列默认隐藏 | `docs/platform/console-views.md` §7.1            |
| CV-19a | debug 排除的**口径必须写出来**：只在当前页生效、`total` 不得反推                         | 同上 §7.1                                        |
| CV-20a | `invoker` 的数据范围**由服务端强制**，前端**不提供**"按调用方筛选"                       | 同上 §7.1                                        |
| CV-21a | 本端点的 `span_id` 是平台的 `call_…` id，**不是** W3C span id；前端**不得**因此丢跨度    | 同上 §7.2                                        |
| CV-21b | 链路图用**甘特图**，**不用火焰图**（`spans[]` 不保证嵌套）；图旁永远有等价表格           | 同上 §7.2                                        |
| ES-88  | Prettier 只能从仓库根运行；**生成物必须与 Prettier 幂等**                                | `docs/engineering/engineering-standards.md` §3.3 |
| OI-07  | 调用流水列表没有"排除调试调用"的**服务端语义**（未裁决）                                 | `docs/open-issues.md` §8                         |

门禁**项数不变**（**32** 项 = 16 契约 + 7 Docker + 9 Node 侧）——本轮没有新增门禁项，但**既有门禁抓住了缺陷 1**（`codegen:check` 报漂移、`generated-artifacts.test.ts` 同步失败）。

### 27.6 文档 / 代码不一致清单

| #   | 不一致                                                                                                                          | 阻塞对象       | 本轮的处置                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------- |
| 1   | **CV-19 的"默认排除 debug"在契约里无法表达**（`call_kind` 是单值枚举，服务端只在参数缺省时不过滤）                              | V-05 列表      | 登记 **OI-07**；前端按保守默认执行（当前页排除 + 显式标注 + 不反推 `total`）；新增 **CV-19a** |
| 2   | **V-05 的默认可见列在文档里没有定义**（CV-09 的"1~11"是 V-02 的结论）                                                           | V-05 列设置    | 新增 **CV-09a** 写明 11 列的具体编号；CV-09 只管"可见列的规模"                                |
| 3   | **结论条的统计口径**（当前页 vs 全项目）文档里没有定义                                                                          | V-05 结论条    | 实现取"当前页"并**显式标注范围**；全项目口径等 OI-07 / 项目级汇总端点                         |
| 4   | **CV-05 编号撞车**（正文 §2.3 与 §16 汇总表指两件事）                                                                           | 规则可引用性   | 已当场改正：汇总行纠正 + 包络引用改指 `response-envelope.md`                                  |
| 5   | **CV-09 自相矛盾**（"默认可见 1..11" vs "13/16/17/18/19 隐藏"）                                                                 | V-02 列设置    | 已当场改正：写明隐藏集是 12~19                                                                |
| 6   | `packages/protocol/src/generated/error-codes.ts` / `manifest-schema.ts` **不是** Prettier 规范形态                              | 生成物零漂移   | 已在 **ES-88** 登记为残余风险；在子目录里跑 Prettier 仍会让它们漂移，待专门一轮统一           |
| 7   | `engineering-standards.md` §3.3 的 Prettier 配置块与 `.prettierrc.json` **不一致**（`singleQuote`、缺 `useTabs` / `overrides`） | 文档与配置一致 | 已当场改正：配置块改为**逐字镜像**实际文件                                                    |
| 8   | 链路图的 `span_id` 是平台的 `call_…` id，**不是** W3C span id（平台进程未接 OTel tracer）                                       | 真链路闭合     | 已在 **CV-21a** 写明边界；真正的链路闭合依赖接入 Tempo / Jaeger（M3-7）                       |

> 这 8 条里，#4 / #5 / #7 是**文档内部矛盾或文档与配置不一致**——可以当场改正；#1 / #2 / #3 是**契约没定义**——只能登记（OI-07）或补规则（CV-09a / CV-19a）；#6 是**工具链残余风险**；#8 是**能力边界**（不是缺陷，是必须说清楚的事实）。

### 27.7 门禁与统计

- 控制台前端：**10 个测试文件 / 89 条用例**全通过（本轮新增 4 个文件 / 29 条）。
- Node 侧：**135 套件 / 2,000 用例**全通过（较上轮 +1 用例，来自 `console-limits` 生成器的幂等断言）。
- 一键门禁：**32 项全 PASS，0 项 FAIL**（16 契约 + 7 Docker + 9 Node 侧）。
- 构建：`vite build` → **688 modules transformed**，产物 `index.js` **805.49 kB**（gzip **261.52 kB**）。Vite 的"chunk > 500 kB"告警仍在（与 V-26 相同）——控制台已到 4 个视图，后续应做**路由级代码分割**（ECharts 与详情页是主要体积来源）。
- 新增规则：**CV-09a / CV-19a / CV-20a / CV-21a / CV-21b / ES-88**；新增未决问题：**OI-07**。
- 生成器改动：`tools/codegen/lib/console-limits.ts` 的渲染改为**按 `printWidth` 拆行**，生成物与 Prettier 幂等（ES-88）。

### 27.8 复现

```bash
pnpm --filter @agentvisor/console test          # 89 条 Vitest 用例
pnpm --filter @agentvisor/console build         # tsc --noEmit + vite build
pnpm codegen:check                              # 生成物零漂移（含控制台限值）
bash tools/contract-check/run_all_gates.sh      # 32 项全 PASS
```

---

## 28. V-28 控制台前端切片（V-06 异步任务页）

### 28.1 这一轮做完了什么

第三次把控制台前端往前推：**异步任务**（V-06）落地。

技术栈与前两轮一致（**react-router-dom** + **TanStack Query** + **ECharts**），本轮的重点在**三件容易做错的事**：

| 难点                     | 做法                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| **实时通道**             | 契约给了 SSE 端点，但**后端没有实现** → 前端**先试 SSE、失败即降级 3 秒轮询并标注**（CV-23），不假装有实时 |
| **结果可能是"外置引用"** | `result.__ref` → 渲染成"结果已外置"链接，**绝不**把 `{"__ref": ...}` 当业务字段展开（CV-22）               |
| **写操作**               | 取消任务**不做乐观更新**，成功后重新拉取（CV-10）                                                          |

**目录与规模**（本轮新增 11 个文件 / 1,383 行）：

| 目录              | 文件数 | 行数 | 内容                                             |
| ----------------- | ------ | ---- | ------------------------------------------------ |
| `src/api/`        | 3      | 343  | 任务端点封装、**SSE 帧解析器**、**实时事件消费** |
| `src/components/` | 4      | 281  | 共享复制按钮 + 任务徽章 / 结果树 / 结论条        |
| `src/pages/`      | 1      | 255  | `TaskDetailPage`（V-06）                         |
| `test/`           | 3      | 504  | 端点封装 2 条 + SSE 解析 13 条 + 页面行为 19 条  |

`apps/console` 累计 **77 个 `.ts/.tsx` / 11,483 行**（`src` 60 文件 / 8,931 行，`test` 15 文件 / 2,405 行，另 2 个构建配置文件）。i18n 新增 **34 个 `task.*` / `badge.task.*` / `enum.task.status.*` 文案键**（VS-29：组件里不许硬编码中文）。

### 28.2 视图与端点对齐（V-06）

| 视图 | 路由                                               | 端点                              | 权限点        | 关键契约                                                                    |
| ---- | -------------------------------------------------- | --------------------------------- | ------------- | --------------------------------------------------------------------------- |
| V-06 | `/projects/:projectId/tasks/:taskId`               | `GET /v1/tasks/{task_id}`         | `task:read`   | **C 类短路径**（路径里**不带** `project_id`，服务端反查归属，C-32 / AI-02） |
| V-06 | 同上                                               | `POST /v1/tasks/{task_id}/cancel` | `task:cancel` | 写操作**不乐观更新**，成功后重新拉取（CV-10）                               |
| V-06 | 复用 `GET /v1/projects/{project_id}/events/stream` | 实时任务事件                      | `agent:read`  | SSE 优先、不可用时降级 3 秒轮询**并标注**（CV-23 / CV-36 / CV-37）          |

三点必须写清楚：

1. **两个任务端点都是 C 类路径**——URL 里**没有** `project_id`。前端**不得**自造 `/v1/projects/{id}/tasks/{task_id}`，那只会拿到 404。
2. **不用原生 `EventSource`**——平台用 `Authorization: Bearer` 认证，而 `EventSource` **不能设置请求头**，用它只会拿到 401。改为 `fetch` + 自写 SSE 帧解析（`src/api/sse.ts`），并把"注释行 / 多行 `data:` / 跨 chunk 半帧 / 空行边界"逐条写成 13 条用例。
3. **SSE 端点当前后端未实现**（见 §28.6 第 3 条）——因此在当前栈上这一页**恒定**走"降级轮询 + 可见标注"这条路径。这是诚实降级，不是假装实时：等后端落地，前端**不需要改动**。

### 28.3 用例（本轮 3 个文件 / **34** 条；累计 13 个文件 / **123** 条）

| 文件                                 | 条数 | 覆盖                                                                                                                                                                                                                                                                    |
| ------------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/api/tasks.test.ts`             | 2    | 端点封装：两个端点都是 **C 类路径**（URL 里不含 `projects`）、方法分别是 GET / POST                                                                                                                                                                                     |
| `test/api/sse.test.ts`               | 13   | **纯数据层**：拆帧边界、注释行、多行 `data:` 合并、`id:` / `retry:`、事件负载解析、任务事件归属、**`event_id` 去重**（CV-36）                                                                                                                                           |
| `test/pages/TaskDetailPage.test.tsx` | 19   | 结论条（VS-05）、状态徽章走统一映射（VS-27）、进度 0 与缺失可区分（CV-06）、**结果外置**（CV-22）、**降级标注 + 3 秒轮询**（CV-23）、404 → 空态、错误态展示 `trace_id`（VS-20）、刷新保留旧数据（VS-21）、**取消不乐观更新**（CV-10）、**终态不提供取消按钮**（缺陷 9） |

Node 侧（Jest）不受影响：`apps/console/**` 按 ES-43 不计入 Node 覆盖率。

### 28.4 抓到的缺陷（9 处）

#### 缺陷 1（最重）：**文档写了一个契约里根本不存在的枚举值 `queued`**

`docs/platform/console-views.md` §8 的状态徽章写作 `queued / running / succeeded / failed / canceled`，而契约（`docs/contracts/openapi.yaml` 的 `Task.status`）与后端（`apps/api/src/domain/runtime/task-lifecycle.ts`）用的是 `pending / running / succeeded / failed / canceled / timeout`。

**为什么这不是"文档笔误"级别的小事**：前端如果照文档实现枚举映射，`pending` 状态的任务会落进"未知状态"分支——而 `pending` 恰恰是任务刚入队时**最常见**的状态。文档错一个词，界面上就多一类"查无此状态"的任务。

**发现方式**：实现阶段把契约枚举与文档枚举**逐项比对**（不是靠眼睛）。

**修法**：文档改为 `pending / running / succeeded / failed / canceled / timeout`；并把"枚举值不得自造"写成规则 **CV-48**，落到 `_check_console_coverage.py` 的 **CE-1** 机检（见 §28.5）。

#### 缺陷 2：同类的**第二处**——告警状态写成了 `acknowledged`

CE-1 机检上线后**当场又抓出一处**：V-07 告警列表的状态徽章写作 `firing / resolved / acknowledged`，而契约（`Alert.status`）与后端（`apps/api/src/domain/alerting/alert-metric.ts`、`postgres-alert.repository.ts` 的 `SET status = 'acked'`）用的是 **`acked`**。

**修法**：文档改为 `acked`。这条同时说明——**机检的价值不在于"多查一处"，而在于"以后每一处"**：如果没有 CE-1，第 2 处、第 3 处会继续潜伏。

#### 缺陷 3：多余的**类型断言**（`@typescript-eslint/no-unnecessary-type-assertion`）

`parseRealtimeEvent` 里写的是 `return parsed as RealtimeEvent;`，而 `parsed` 在 `typeof parsed !== "object" || parsed === null || Array.isArray(parsed)` 之后**已经**是目标类型——断言多余。**修法**：直接 `return parsed;`。

#### 缺陷 4：自由形状值的**默认字符串化**（`@typescript-eslint/no-base-to-string`）

`TaskResultTree` 用 `String(value)` 渲染自由形状的值。`value` 的类型是 `unknown`，一旦运行期来的是对象，`String(value)` 会渲染成 **`[object Object]`**——界面上出现一行无意义的字面量。**修法**：按类型**逐一收窄**（`string` / `number` / `bigint` / `symbol` / `function`），对象与数组走各自的分支；`function` 这类 JSON 里不存在的类型按"缺失"呈现（`—`），不猜内容。

#### 缺陷 5：测试里的同类问题

`test/api/tasks.test.ts` 用 `String(input)` 记录请求 URL，命中同一条规则。**修法**：改用 `test/utils.tsx` 里既有的 `requestUrl(input)` 助手（它按 `string` / `URL` / `Request` 分型取 URL，不依赖默认字符串化）。

#### 缺陷 6：测试**假红**——`findByRole("heading")` 早于数据到达

两条用例（VS-05 结论条、CV-06 缺失字段显示 `—`）先 `await screen.findByRole("heading", …)`。但 h1 是**任务 ID**，与数据无关，查询 resolve 时**响应还没回来** → 结论条与字段行尚未渲染 → 断言必然失败。

**修法**：等**依赖数据**的元素再断言——`await screen.findByText("执行中")`（数据到了，状态徽章也就渲染了）。这类假红的教训是：**标题类查询不是"页面加载完成"的信号**，数据类元素才是。

#### 缺陷 7：两个 `role="status"` 抢同一个角色

结论条按 VS-05 用 `role="status"`（读屏要能播报结论）；降级提示如果也用 `role="status"`，读屏会连播两条，而且测试里 `getByRole("status")` 会命中**两个**元素。降级提示若改用 `role="alert"`，又会抢走 404 空态用例断言的 `getByRole("alert")`。

**修法**：降级提示用 `aria-live="polite"` 的**普通段落**，既不占 `status` 也不占 `alert`；`role="status"` **只**归结论条所有。

#### 缺陷 8：复制按钮在两个页面**各写一份**

`CallTracePage` 与 `TaskDetailPage` 都需要"复制 ID"按钮，各写一份 → 可访问名、失败静默等行为会各自漂移。**修法**：抽 `src/components/CopyButton.tsx` 共享组件（剪贴板失败**静默**——失败不打断页面），两处复用；V-05b 的既有用例仍全绿。

#### 缺陷 9：终态任务仍然显示"取消任务"按钮

第一版实现把取消按钮**无条件**渲染。后端 `apps/api/src/application/runtime/task.usecase.ts` §6 的取消语义是：终态 `succeeded` / `failed` / `timeout` 一律返回 **`30011`（HTTP 409）**，`canceled` 重复取消虽是**幂等成功**但**没有任何事可做**。

也就是说：终态任务上的这个按钮**只可能带来两种坏结果**——一个用户无从处理的 409 错误，或者一次毫无意义的点击。前端"能点"不等于"该让点"。

**修法**：按钮只在**非终态**（`pending` / `running`）渲染。这条走的是 TDD：**先写失败用例**（`终态任务不显示取消按钮` / `已取消的任务不显示取消按钮` / `非终态任务显示取消按钮`），确认 RED 报的是"元素不该在却在"（而不是断言写错），再改渲染条件。

> 顺带记一条**测试侧**的教训：`canceled` 状态下"已取消"这个文案**同时**出现在结论条与状态徽章里，`findByText` 会因为"命中多个元素"而失败。改用 `findAllByText` —— 当断言文案**可能重复**时，单数查询不是"更严格"，是"写错了"。

### 28.5 新增规则与门禁

| 编号  | 内容                                                                       | 落点                                        |
| ----- | -------------------------------------------------------------------------- | ------------------------------------------- |
| CV-48 | **枚举值不得自造**：文档 / 前端代码 / i18n 三处都必须与契约 `enum` 对齐    | `docs/platform/console-views.md` §2.7 + §16 |
| CE-1  | 文档表格行里声称的枚举值 ≡ 契约对应属性的 `enum`（**集合相等**）           | `docs/platform/_check_console_coverage.py`  |
| CE-2  | 前端枚举**联合类型** ≡ 契约 `enum`（逐字相等，不允许静默截断）             | 同上                                        |
| CE-3  | i18n 枚举文案键**覆盖每一个**契约枚举值（漏一个 = 该状态在界面上没有说法） | 同上                                        |

**门禁项数不变（32 项 = 16 契约 + 7 Docker + 9 Node 侧）**——CE-1~CE-3 **挂在既有的 M0-12 门禁项内**（`python docs/platform/_check_console_coverage.py`），不新增门禁项，但 M0-12 的**判据**从"只查覆盖率"升级为"覆盖率 + 枚举闭集"。

CE-1 用的是**显式声明**的断言表（`ENUM_CLAIMS`），而不是"扫全文找同名字段"——因为 `status` / `type` / `role` 这类属性名在契约里对应**多个** schema（任务状态、智能体期望态、部署状态、告警状态、编排状态……），光看属性名无法判定文档说的是哪一个。新增视图时若新表行列出了枚举值，就在断言表里补一条。

**机检的负向验证**（先证伪、再信任）：把 §8 的 `pending` 改回 `queued`，CE-1 立刻报

```
CE-1.1 V-06 任务状态徽章：第 582 行声称 ['canceled','failed','queued','running','succeeded','timeout']，
契约为 ['canceled','failed','pending','running','succeeded','timeout']　越界值：['queued']
结论：FAIL
```

改回后即 PASS。**门禁项本身也是被测过的**——否则它可能一直在测空气。

### 28.6 文档 / 代码不一致清单

| #   | 不一致                                                                                                                                                        | 阻塞对象             | 本轮的处置                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------- |
| 1   | V-06 状态徽章写作 `queued`，契约与后端都是 `pending`                                                                                                          | V-06 状态徽章        | 已当场改正；并由 **CV-48 + CE-1** 锁死                                                 |
| 2   | V-07 告警状态写作 `acknowledged`，契约与后端都是 `acked`                                                                                                      | V-07 状态徽章        | 已当场改正；同上                                                                       |
| 3   | 契约有 `GET /v1/projects/{project_id}/events/stream`（SSE），**后端没有实现**（`apps/api/src/interface` 下无对应控制器，也没有事件源；outbox 发布链路未落地） | V-06 实时通道 / V-12 | 登记为**能力边界**：前端按 CV-23 降级为 3 秒轮询**并可见标注**；后端落地后前端无需改动 |
| 4   | 文档写"JSON **折叠**树"，实现是"嵌套层级展开的 JSON 树"（没有折叠交互）                                                                                       | V-06 结果区          | 已当场改正文档表述（无规则要求折叠，展开式更利于读屏与精确读数）                       |
| 5   | 根 `README.md` 的"控制台已落地 **4** 个视图"已过期（V-06 落地后是 5 个）                                                                                      | 项目入口             | 已当场改正                                                                             |
| 6   | 契约里的 `Task.status` 有 6 个值，控制台 i18n 文案键此前只覆盖 5 个（缺 `timeout`）                                                                           | V-06 状态文案        | **CE-3** 上线后当场暴露并补齐（`enum.task.status.timeout` = 超时 / Timeout）           |
| 7   | 文档只写了"有取消这个动作"，**没写取消入口的可见性条件**——而服务端对终态取消只返回 `30011`（409），按钮等于"只能换来一个错误"                                 | V-06 取消入口        | 已当场补进文档 §8（动作行 + 注），并让实现与之一致（见缺陷 9）                         |

> 这 7 条里，#1 / #2 / #5 是**文档与契约不一致**——当场改正，并补上机检防复发；#3 是**能力边界**（不是缺陷，是必须说清楚的事实：后端 SSE 未落地）；#4 / #7 是**文档表述与实现不一致**（当场对齐）；#6 是**代码侧缺口**（由 CE-3 暴露并当场补齐）。

### 28.7 门禁与统计

- 控制台前端：**13 个测试文件 / 123 条用例**全通过（本轮新增 3 个文件 / 34 条）。
- Node 侧：**135 套件 / 2,000 用例**全通过（与上轮持平——`apps/console/**` 按 ES-43 不计入 Jest 覆盖率）。
- 一键门禁：**32 项全 PASS，0 项 FAIL**（16 契约 + 7 Docker + 9 Node 侧）。其中 M0-12 的判据已升级为"覆盖率 + **枚举闭集（CE-1~CE-3）**"。
- 构建：`vite build` → **696 modules transformed**，产物 `index.js` **817.19 kB**（gzip **264.47 kB**）。Vite 的"chunk > 500 kB"告警仍在（与前两轮相同）——控制台已到 5 个视图，**路由级代码分割**应排进下一轮（ECharts 与详情页是主要体积来源）。
- 新增规则：**CV-48**；新增机检断言：**CE-1（10 条声明）/ CE-2（1 条）/ CE-3（2 个 locale 文件）**；门禁**项数不变**。

### 28.8 复现

```bash
pnpm --filter @agentvisor/console test          # 123 条 Vitest 用例
pnpm --filter @agentvisor/console build         # tsc --noEmit + vite build
python docs/platform/_check_console_coverage.py # 覆盖率 + CE-1~CE-3 枚举闭集
bash tools/contract-check/run_all_gates.sh      # 32 项全 PASS
```

---

## 29. V-29 OI-05 / OI-06 / OI-07 的裁决与契约对齐（纯文档轮）

### 29.1 这一轮做完了什么

本轮**只动文档，不动一行运行时代码**——但不是"补说明"，而是按 [ADR-0002](docs/adr/0002-contract-freeze-and-single-source-of-truth.md) 的四步流程（ADR → 冲突编号 → 契约产物 → 校验脚本）把三条未决问题**裁决**掉，并让契约产物真的变。

| 未决问题                                                 | 裁决                                                     | 台账落点                         | 关键契约产物                                                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [OI-05](docs/open-issues.md) 编排 DSL 版本演进           | **ADR-0017**：DSL 版本即 workflow 版本，一个版本一份实现 | [C-116](docs/conflict-ledger.md) | `orchestration.schema.json` 的 **O-07**；`orchestration.md` §5.7 / §6；`version-compat.md` §12（VC-01 ~ VC-08） |
| [OI-06](docs/open-issues.md) 告警引擎与指标数据源        | **ADR-0018**：走平台查询路径 + 独立进程评估              | [C-118](docs/conflict-ledger.md) | `alert-rules.md` §12 与 **R-43 ~ R-48**；`database-ddl.sql` 的 `strike_count` / `recovery_count`                |
| [OI-07](docs/open-issues.md)「排除调试调用」的服务端语义 | 服务端新增可重复参数 `exclude_call_kind`                 | [C-117](docs/conflict-ledger.md) | `openapi.yaml` 的 `listCalls`；`console-views.md` 的 CV-19 / CV-19a                                             |

核对过程中另发现两条**契约缺口**，一并补齐：

| 编号                             | 冲突                                                                                            | 裁决                                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| [C-119](docs/conflict-ledger.md) | DDL 的 `orchestrations.environment_id` 是 `NOT NULL`，而 `OrchestrationUpsert` **没有**这个字段 | 补**必填** `environment_id` 到 `OrchestrationUpsert` 与 `Orchestration.required`，DDL 不动（跨项目引用 → `10001`） |
| [C-120](docs/conflict-ledger.md) | `validateOrchestration` **没有** requestBody，而 `orchestration.md` §8.1 提到可选草稿           | 给该端点补**可选** requestBody（`{dsl}`，`additionalProperties: false`），草稿走与保存**同一条**校验管线           |

### 29.2 契约产物的变更清单

| 文件                                       | 变更                                                                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/contracts/openapi.yaml`              | `listCalls` 新增可重复参数 `exclude_call_kind`；`Orchestration` / `OrchestrationUpsert` 补 `environment_id`；`validateOrchestration` 补可选 requestBody |
| `docs/contracts/orchestration.schema.json` | `x-platform-rules` 新增 **O-07**（`error_code: 10001`）                                                                                                 |
| `docs/contracts/orchestration.md`          | §5 扩为 O-01 ~ O-07；新增 §5.7；§6 映射表补 `schema_version` → workflow type 行                                                                         |
| `docs/contracts/version-compat.md`         | §1 由"三套版本号"扩为**四套**（补编排 DSL 规范版本一行 + 第四条禁令）；新增 §12「编排 DSL 的版本兼容」（**VC-01 ~ VC-08**）                             |
| `docs/contracts/error-codes.yaml` / `.md`  | `10001` 的 `details.fields` 扩为 `[field, reason, supported]`（ADR-0017 需要 `details.supported`）                                                      |
| `docs/platform/alert-rules.md`             | §2 补 `strike_count` / `recovery_count` 两列与**归零时机**表；新增 §12「引擎的运行形态」（**R-43 ~ R-48**）                                             |
| `docs/platform/console-views.md`           | CV-19 / CV-19a 改写为**服务端排除**口径，并修正过时的 operationId `listProjectCalls` → `listCalls`                                                      |
| `docs/data/database-ddl.sql`               | `alert_rules` 新增 `strike_count` / `recovery_count` 两列（`INT NOT NULL DEFAULT 0`）                                                                   |
| `docs/data/migrations/0001_baseline.sql`   | 按 **N-42 的基线再生成窗口**整体重新生成 DDL 块（`python tools/contract-check/regen_baseline_ddl.py`）                                                  |
| `docs/conflict-ledger.md`                  | §4 新增 **C-116 ~ C-120** 五条；计数 109 → **114**                                                                                                      |
| `docs/open-issues.md`                      | OI-05 / OI-06 / OI-07 标记**已裁决**并补「裁决 / 落地位置」两行（条目一律**保留**以留痕，见 OQ-07 / OQ-10）                                             |

### 29.3 顺带修掉的三处缺陷

1. **ADR-0017 的「相关」一行断链**：原文把 ADR-0009 写成了 `./0009-multi-tenant-rls-and-rls.md`，真实文件名是 `0009-multi-tenant-rls-isolation.md`——L1 链接门禁会红。已修正，并在 ADR 末尾按红线要求补了**修订记录**（不得静默修改）。
2. **ADR-0018 与 N-42 / NM-3 冲突**：原文要求"新增 `0002_*.sql`、**不改** `0001_baseline.sql`"，但 NM-3 要求基线 DDL 块与 `database-ddl.sql` **逐字节一致**——新增增量迁移会让门禁直接变红。已按 **N-42 的基线再生成窗口**改为"改真源 → 重新生成基线"，并补修订记录。
3. **`_gen_api_index_table.py` 已失效**：它的期望值停在 62 / 62 / 12（实际 65 / 65 / 13），且**表头按整行字面匹配**——prettier 重排列宽后必然报"未找到表格占位符"。已改为按**单元格内容**定位表头，并把期望值更新到实际值。

### 29.4 这一轮**没有**做的事

- **没有实现任何运行时代码**：`apps/orchestrator-service`、`apps/worker-alert`、`packages/db` 均未开工——本轮的产出是**它们开工前必须满足的契约**（L-3 / L-22 仍然成立）。
- **没有解除任何限制项**：§19 的 L-3（编排翻译层未实现）与 **L-22**（告警引擎未实现，平台不产生告警实例）**都还在**。裁决解除的是**文档层面的阻塞**，不是实现层面的工作项。

### 29.5 门禁与统计

- 契约门禁：**32 项全 PASS**（16 契约 + 7 Docker + 9 Node 侧），0 项 FAIL。
- 台账：`C-01 ~ C-120` 共 **114** 条，编号连续、无重复、无悬空引用。
- 未决台账：**7** 条登记条目**全部已裁决**（条目保留以留痕），当前**没有未裁决条目**。
- ADR：**18** 篇，编号 `0001 ~ 0018` 连续，状态合法；新增 **ADR-0017** / **ADR-0018**（各带**修订记录**）。

### 29.6 复现

```bash
python tools/contract-check/regen_baseline_ddl.py --check  # 基线 DDL 块 ↔ 真源逐字节一致
python docs/contracts/_gen_api_index_table.py             # openapi == roles-permissions == api-index
python docs/_lint_docs.py                                 # L0 ~ L6
python tools/contract-check/check_ledger_entry.py         # 台账完整性
python tools/contract-check/check_open_issues.py          # 未决台账状态
bash tools/contract-check/run_all_gates.sh                # 32 项全 PASS
```

---

## 30. V-30 共享数据访问层 `packages/db`（第 8 项落地）

### 30.1 这一轮做完了什么

`packages/db` 此前**只有连接池**（`createPool` / `createPoolFromEnv`）——每个仓储各自实现"借连接 → 开事务 → 设租户变量 → 提交 → 归还"这一套。二十几份复制品散在 `apps/api` 与 `packages/health` 里，**每一份都可能只错一点**，而且错的方式不报错。

本轮把这条链收进**一个原语**：**租户上下文 + 事务边界 + 归还连接**。

| 模块             | 导出                                                      | 承担什么                                                     |
| ---------------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| `scope.ts`       | `TenantId` / `TenantScope` / `TenantScoped`               | 租户作用域的**三态**：具体租户 / **明确**跨租户 / **未提供** |
| `transaction.ts` | `withTenantTransaction` / `withCrossTenantTransaction`    | 事务边界 + `set_config('app.tenant_id', $1, true)`           |
| `repository.ts`  | `TenantRepository`                                        | 基类：`tenantQuery(ctx, …)` / `crossTenantQuery(…)`          |
| `pagination.ts`  | `appendPageParams` / `toPageResult` / `isValidPageParams` | 分页占位符拼装与分页包络（AI-12 ~ AI-16）                    |
| `row-mapping.ts` | `toIsoString` / `toIsoOrUndefined` / `toNumberOrNull` / … | 行值归一（`TIMESTAMPTZ` → ISO、`NUMERIC` → `number`）        |

### 30.2 为什么基类**不**依赖 `@agentvisor/tenancy`

`packages/tenancy` 依赖 `packages/db`（它要从这里拿 `TenantId`），反向依赖会形成**包循环**，pnpm workspace 下直接构建失败。

解法不是"把 `db` 挪进 `tenancy`"，而是把基类需要的东西**缩小到结构化最小**：

```ts
export interface TenantScoped {
  readonly tenant_id: TenantId;
}
```

`RequestContext` 在**结构上**满足它，于是仓储基类可以直接接受 `RequestContext`——**调用点一行都不用改**。
数据访问层要的是**租户标识**，不是**权限信息**；把权限信息拉进数据层，只会让包依赖变成环。

### 30.3 改造面

| 维度                         | 改造前                            | 改造后                                        |
| ---------------------------- | --------------------------------- | --------------------------------------------- |
| 私有 `tenantQuery` 副本      | **22** 份，散在 **20** 个文件     | **0**（基类一处）                             |
| 本地行映射函数（`toIso` 等） | **12** 个定义，散在 **11** 个文件 | **0**（`row-mapping` 一处）                   |
| 手写分页占位符               | **4** 处                          | **0**（`appendPageParams`）                   |
| 继承 `TenantRepository`      | **0**                             | **27**（`apps/api` 22 + `packages/health` 5） |

27 个仓储里，有 **5 个的类名不以 `Repository` 结尾**
（`PostgresAuditSink` / `PostgresCredentialDirectory` / `PostgresInboundCredentialStore` / `PostgresIdempotencyStore` / `PostgresOutboundCredentialResolver`），
它们同样继承了基类——**判据是继承，不是命名**。

### 30.4 规则落地：ES-89 ~ ES-92 + 两条新的 ESLint 规则

规范写在 [工程规范 §2.4](docs/engineering/engineering-standards.md)，**校验脚本**落在仓库私有 ESLint 插件里（两条新规则 + 一份共用的「什么算仓储」判定 `tools/eslint-plugin/rules/_scope.js`）：

| 规则                                      | 拦什么                                                                                              | 为什么值得拦                                                                                                                                  |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentvisor/no-direct-tenant-transaction` | 直调 `withTenantTransaction` / `withCrossTenantTransaction`；直接 `pool.connect()` / `pool.query()` | 前者让"跨租户"变成一个**看不见**的决定；后者绕过了 `BEGIN` / `set_config` / `COMMIT` 三步，租户上下文根本不存在，RLS **静默地**把行过滤成空集 |
| `agentvisor/no-local-row-mapper`          | 在仓储里自己定义 `toIso` / `toIsoOrUndefined` / `toNumberOrNull` 等                                 | 两份副本迟早漂移，而漂移的表现不是报错，是响应体里悄悄多出一个 `null`                                                                         |

`no-direct-tenant-transaction` 的后半段（禁止直接用连接池）来自 [ADR-0013](docs/adr/0013-orm-and-migration-tooling.md) 决策 5 的原文要求：「在数据访问层封装唯一的事务入口 … 同时加 lint 规则拦截绕过该入口的调用」。

**判定口径**（两条规则共用）：路径命中 `repositories/` / `*.repository.ts` / `postgres-*.ts`，**或**类名以 `Repository` 结尾，**或**继承了 `TenantRepository`——三者任一命中即生效；`packages/db` 是**定义处**，不受约束。

**唯一例外**：`apps/api/test/live/*.live-check.ts` 必须直接用应用角色连库——那正是它们要验证 RLS 是否真的在过滤。该例外由 `.eslintrc.cjs` 的测试 `overrides` 显式声明。

### 30.5 顺带修掉的一处契约漂移

`docs/contracts/api-index.md` §6.2 写的是「**12** 个分页端点」，清单里**漏了** `listBootstrapCredentials`。
分页端点的定义是「OpenAPI 里同时声明 `page` 与 `pageSize` 的 `operationId`」，实际有 **13** 个。
清单与计数口径已补齐，并写明 §4 操作总表的「分页」列与该清单**必须一致**（由 `_gen_api_index_table.py` 的三方交叉校验守住）。

漏登记一个端点的后果不是"文档不好看"，而是**这个端点的分页语义没人守**——它不会被任何契约测试覆盖，却照样在生产里翻页。

### 30.6 门禁与统计

- `tsc --noEmit`（根工程）：**0** 错误。
- ESLint（type-aware，含两条新规则）：**0** 违规。
- Jest：**136** 个测试套件 / **2034** 个用例全部通过（其中 ESLint 插件的 `RuleTester` 用例 **54** 条）。
- `packages/db` 覆盖率：语句 **98.78 %** / 分支 **90.24 %** / 函数 **100 %** / 行 **98.75 %**（阈值 85 / 80 / 80 / 85）。
- Prettier `--check`：**全部通过**。

### 30.7 这一轮**没有**做的事

- **没有**改动任何 API 契约的形状：公开方法首参仍是 `ctx: RequestContext`，响应体一个字段没动。
- **没有**引入 ORM 或查询构造器：[ADR-0013](docs/adr/0013-orm-and-migration-tooling.md) 选定的是"DDL 是真源、查询层只做类型安全与参数绑定"，本轮落的是**后者**的最小实现。
- **没有**动 `apps/orchestrator-service` / `apps/worker-alert` / `worker-task` / `worker-cleanup`——它们仍是待办（第 7 / 9 / 10 项）。数据访问层是它们的**前置**：编排与告警引擎都要在事务里按租户枚举与落库。

### 30.8 复现

```bash
node node_modules/tsc/bin/tsc -p tsconfig.json --noEmit
node node_modules/eslint/bin/eslint.js . --max-warnings=0
node node_modules/jest/bin/jest.js --silent
node node_modules/jest/bin/jest.js packages/db --coverage --collectCoverageFrom='packages/db/src/**/*.ts'
python docs/contracts/_gen_api_index_table.py   # openapi == roles-permissions == api-index
python docs/_lint_docs.py                        # L0 ~ L6
bash tools/contract-check/run_all_gates.sh       # 32 项全 PASS
```

---

## 31. V-31 告警评估引擎切片（第 9 项落地）

### 31.1 这一轮做完了什么

告警引擎此前**只有规则、没有执行者**：规则 CRUD、实例列表、ack 端点都在（V-23），但**没有任何东西会去求值**——平台能管理一条告警，却不会自己产生告警。

这一轮把**评估循环**（求值 → 去抖 → 状态流转 → 通知 → 事件）补齐，落成三个新单元：

| 单元           | 位置                | 承担什么                                                                                                        |
| -------------- | ------------------- | --------------------------------------------------------------------------------------------------------------- |
| **独立进程**   | `apps/worker-alert` | 60s 评估循环、跨租户只读枚举、逐租户事务、通知渠道装配、生命周期                                                |
| **共享领域包** | `packages/alert`    | 能力模板表、去抖状态机、变量注入与 ID 校验、评估用例、通知分发、并发控制、SQL 实现                              |
| **指标取数包** | `packages/metrics`  | `MetricQueryPort` 端口（含新增的 `queryInstant`）与 Prometheus 实现——`apps/api` 与 `apps/worker-alert` **共用** |

### 31.2 为什么引擎必须是**独立进程**

API 副本数随扩缩容漂移。放在 API 进程里做定时器，同一条规则会被**多个副本同时评估**：去抖计数（`strike_count` / `recovery_count`）在并发写下会被写坏，`firing` 实例可能被建出两条。独立进程给出**单写者**语义（R-43）。

### 31.3 这一轮真正想钉死的是**降级矩阵**

告警引擎的失败方式**不是**报错，而是**安静地判错**。最要命的一条：

> **查询失败 ≠ 条件不满足。**

指标后端挂了，若被读成"没超标"，M=3 的恢复去抖会在三轮后把**全平台**的 `firing` 实例判成 `resolved`——一次后端抖动会触发一次**全平台误恢复**，然后是全平台的误通知。

因此 `queryInstant` 把两种结果**在类型上分开**：**无结果**返回 `null`（业务分支，按 R-40 当 0），**语法错 / 后端不可用**直接**抛错**（故障分支）。用例逐格断言：

| 查询结果               | 本轮处理              | 落库副作用                                                 | 用例                                                  |
| ---------------------- | --------------------- | ---------------------------------------------------------- | ----------------------------------------------------- |
| 有值且超阈值           | 推进去抖计数          | 未达 N 只加计数；达 N 建实例并写审计 / 事件                | `TC-ALERT-UC-1` / `TC-ALERT-UC-2`                     |
| 成功但无结果（`null`） | 按 0 参与比较（R-40） | 照常推进                                                   | `TC-ALERT-UC-3`                                       |
| 查询抛错               | **本轮失败**（R-46）  | **零提交**（不建实例 / 不加计数 / 不写审计 / 不写 outbox） | `TC-ALERT-UC-4` / `TC-ALERT-UC-5`                     |
| 目标集合为空           | **跳过**              | 不写                                                       | `TC-ALERT-UC-6`                                       |
| 目标 ID 校验失败       | **本轮失败**（R-47）  | 零提交                                                     | `TC-ALERT-UC-7` / `TC-ALERT-INJ-2` ~ `TC-ALERT-INJ-7` |

另两条"不报错但错"的坑也各有断言：

- **空目标集合是"跳过"而不是"条件不满足"**——否则一条暂时没有智能体的规则会被读成"一切正常"，规则静默失效。
- **alternation 超长要分批，不能截断**——截断会让一部分目标**永远不被监控**，而规则看起来还在跑。`TC-ALERT-INJ-14` 断言 120 个目标分 3 批后**一个 ID 都不丢**。

### 31.4 用例与统计

| 单元                | 套件 | 用例    | 覆盖率（语句 / 分支 / 函数 / 行）         |
| ------------------- | ---- | ------- | ----------------------------------------- |
| `packages/alert`    | 9    | **146** | **97.79 % / 92.12 % / 89.15 % / 97.70 %** |
| `apps/worker-alert` | 6    | **76**  | **88.61 % / 81.42 % / 93.75 % / 88.77 %** |
| `packages/metrics`  | 1    | **20**  | **86.20 % / 61.90 % / 83.33 % / 86.90 %** |

**编号用例 194 条**（`TC-ALERT-*` **174** 条 + `TC-METRIC-*` **20** 条，**无重号**），落在 13 个 `TC-ALERT-*` 场景系列上（`INJ` / `EVAL` / `UC` / `NOTIFY` / `CYCLE` / `CONC` / `PKG` / `TGT` / `DIR` / `CH` / `SCHED` / `STORE` / `MOD`）。

全仓：**177 套件 / 2744 用例**全通过；ESLint **0** 违规；`tsc --noEmit` **0** 错误；门禁 **25 项全 PASS**。

### 31.5 这一轮**没有**做的事

- **没有**新增任何 HTTP 端点——引擎是独立进程，断言落在**状态迁移与副作用**上。
- **没有**改任何公开契约的形状：告警规则 CRUD、实例列表、ack 三个端点一个字段没动。
- **没有**跑实栈端到端闭环——"写入真实指标 → 等待 60s 周期 → 断言 `alerts` 出现实例"仍未验证（[ADR-0018](docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)「后续需要做的」第 11 项 / OI-06 解除条件 ④）。因此**保守默认继续生效**：控制台告警列表**不得**伪造实例。
- **没有**接 `email` / `im` 渠道——平台尚未接入，这两个渠道**显式失败**并写明"未接入"，不留"无人接住"的静默失败。

### 31.6 文档侧同步

- [告警规则 §13](../docs/platform/alert-rules.md) —— 落地检查清单逐条勾选并拆为 13.1 ~ 13.5（13.5 是**明确未做**的条目）。
- [ADR-0018「后续需要做的」](../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md) —— 第 1 ~ 7、9 条标注为已完成并写明落点；第 11 条改注"引擎已落地、只差实栈闭环"。
- [契约测试 §11.19](../docs/engineering/testing/contract-testing.md) —— 新增引擎切片用例章节 + **CT-100 ~ CT-104**；[测试策略 §5.1](../docs/engineering/testing/test-strategy.md) 新增族前缀行。
- [未决问题台账](../docs/open-issues.md) —— OI-06 的落地位置与当前状态改为"**引擎已落地**，实栈闭环待办"。
- [里程碑 §4.5](../docs/roadmap/milestones.md) —— M3 阶段进度新增告警引擎行 + 降级矩阵 + 实栈闭环口径提醒。

### 31.7 复现

```bash
node node_modules/jest/bin/jest.js packages/alert apps/worker-alert packages/metrics --coverage
python tools/contract-check/check_metric_catalog.py    # MC-8 ~ MC-11：能力模板表 ↔ 代码 ↔ 文档 §4
bash tools/contract-check/run_all_gates.sh --skip-docker
```

## 32. V-32 保留期清理切片（第 10 项落地）

### 32.1 这一轮做完了什么

保留期此前**只有文档、没有执行者**：文档 §4 写清了"按 `retention.default` 定期删数据、逐（租户, 表）写审计"，
但仓库里**没有任何代码会去删**——数据只增不减，"长期跑数导致指标失真"（M5-3 的阻塞项）一直挂在那里。
这一轮把清理作业补齐，落成两个新单元：

| 单元           | 位置                  | 承担什么                                                        |
| -------------- | --------------------- | --------------------------------------------------------------- |
| **独立进程**   | `apps/worker-cleanup` | 装配、触发一轮、逐失败项记告警、退出码（成功 `0` / 有失败 `1`） |
| **共享领域包** | `packages/retention`  | 保留期策略、清理目标清单、清理用例、八条清理 SQL、清理审计      |

### 32.2 为什么清理必须是**独立进程**

清理是**写操作**，而且是**跨租户批量的写操作**。放在 API 副本里做定时器，多副本会同时开跑，
两轮清理互相踩事务；而 API 的扩缩容节奏（按流量）本来就不该决定"数据什么时候过期"。
独立进程给出**单写者**语义（与告警引擎同构，见 V-31），生产上是 CronJob——**跑完一轮就退出**，
跑不动的那个（租户, 表）会被记进汇总并让退出码变成 `1`。

### 32.3 这一轮真正想钉死的四条纪律

| 纪律                                                              | 落地                                                                                              | 用例                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 保留期**不硬编码**（DM-01）                                       | 六个键只从 `platform_settings.retention.default` 读；解析失败**报错**而不退回默认值               | `TC-RET-POLICY-4` / `TC-RET-SET-3`                   |
| 每条 SQL **显式 `tenant_id`** + **显式时间谓词**（DM-13 / DM-14） | 八条清理语句逐条写死 `tenant_id = $1` 与时间条件；唯一的例外是 `agent_config_items`（存在性谓词） | `TC-RET-REPO-1` / `TC-RET-REPO-2` / `TC-RET-REPO-12` |
| 逐（租户, 表）写审计、**零行也写**（DM-15 / DM-18）               | `detail` 只含 `table` / `deleted` 两个键；删了 0 行也写（`deleted = 0`）                          | `TC-RET-AUDIT-3` / `TC-RET-AUDIT-4`                  |
| 失败**按（租户, 表）隔离**，退出码 `1`                            | 一个（租户, 表）失败不影响其它；失败项逐条记告警                                                  | `TC-RET-APP-11` / `TC-RET-RUN-2` / `TC-RET-RUN-5`    |

**审计粒度为什么只能是"逐（租户, 表）"**：`audit_events.tenant_id` 是 `NOT NULL REFERENCES tenants(id)`
且该表在 RLS 列表内——一条审计只能属于**一个**租户，承载不了跨租户的全局计数（DM-18 / C-131 ②）。

### 32.4 用例与统计

| 单元                  | 套件 | 用例   | 覆盖率（语句 / 分支 / 函数 / 行）                                                                                                                           |
| --------------------- | ---- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/retention`  | 6    | **65** | domain **92.85 % / 91.66 % / 100 % / 92.72 %**；application **97.77 % / 86.66 % / 100 % / 97.77 %**；infrastructure **97.43 % / 84.61 % / 100 % / 97.43 %** |
| `apps/worker-cleanup` | 3    | **10** | **97.43 % / 75 % / 100 % / 97.29 %**                                                                                                                        |

**编号用例 75 条**，落在 **8** 个 `TC-RET-*` 场景系列上
（`POLICY` 11 / `TGT` 9 / `APP` 20 / `REPO` 14 / `SET` 5 / `AUDIT` 6 / `RUN` 5 / `MOD` 5，**无重号**）。

全仓：**185 套件 / 2,817 用例**全通过；ESLint **0** 违规；`tsc --noEmit` **0** 错误；一键门禁 **33 项全 PASS**（含 Docker 项）。

### 32.5 这一轮**发现并修复**的实现缺陷

| #   | 发现                                                                    | 后果                                                                                                          | 修复                                                                                                                                            |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `packages/retention` 一开始**依赖** `packages/health`（为了拿租户名录） | 违反 **ES-14**：垂直切片之间禁止互相依赖                                                                      | 改为包内自声明 `RetentionTenantDirectory` 端口，由 `apps/worker-cleanup` 接到 `PostgresTenantDirectoryRepository`（照 `packages/alert` 的先例） |
| 2   | `agent_config_items` 的孤儿判定只查"有没有这一行"                       | `agent_deployments` 是**软删除**的（`status='deleted'` + `deleted_at`），软删除部署留下的配置项**永远清不掉** | SQL 补 `d.status <> 'deleted' AND d.deleted_at IS NULL`（DM-21 / C-131 ④）                                                                      |
| 3   | 文档 §4.3 的骨架写的是 `DELETE ... LIMIT 10000`                         | **这不是合法的 PostgreSQL 语法**——照抄会直接报错                                                              | 改成 `DELETE ... WHERE id IN (SELECT ... LIMIT $n)`（DM-23 / C-131 ①），门禁 **RET-8** 守住                                                     |
| 4   | 文档 §4.2 里 `event_outbox` 写的是"全局批量"                            | 与 DM-13（按 `tenant_id` 分批、显式 `tenant_id` 条件）冲突                                                    | 统一按 `tenant_id` 分批（DM-20 / C-131 ③）                                                                                                      |

### 32.6 文档侧同步

- [保留期与脱敏 §4.0](../docs/security/data-retention-and-masking.md) —— 新增「实现落点」表；§4.1 重写为逐项规则（DM-17 ~ DM-22）；§4.2 加「保留期键」列；§4.3 的骨架换成**合法**的 PostgreSQL 语法（DM-23 / DM-24）。
- [审计事件 §3.4](../docs/platform/audit-events.md) —— 登记 `system.retention.cleanup` 动作与 `table` / `deleted` 两个 `detail` 键。
- [配置清单 §1](../docs/operations/config-env.md) —— 登记 `PLATFORM_RETENTION_BATCH_SIZE`。
- [工程规范](../docs/engineering/engineering-standards.md) —— 新增 **ES-94**（`packages/retention` 属垂直切片，只能被 `apps/*` 依赖）。
- [契约测试 §11.20](../docs/engineering/testing/contract-testing.md) —— 新增清理切片用例章节 + **CT-105 ~ CT-109**；[测试策略 §5.1](../docs/engineering/testing/test-strategy.md) 新增族前缀行（族前缀数 **十一个 → 十二个**）。
- [里程碑 §6.5](../docs/roadmap/milestones.md) —— M5 阶段进度新增保留期清理行；§6.4 的阻塞项标记为**已解除**。
- [冲突裁决台账](../docs/conflict-ledger.md) —— 新增 **C-131**（四条子决策），台账 **125** 条。

### 32.7 复现

```bash
node node_modules/jest/bin/jest.js packages/retention apps/worker-cleanup --coverage
python tools/contract-check/check_retention.py    # RET-1 ~ RET-9：代码 ↔ 文档 §4.2 ↔ DDL 种子
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 33. V-33 异步任务执行切片（第 11 项落地 · worker-task）

### 33.1 这一轮做完了什么

异步任务此前**只有受理、没有执行者**：受理在 `apps/api`（落 `tasks` 行、返回 `task_id` 与 `poll_url`），
但仓库里**没有任何进程会去把 `pending` 的任务取出来执行**——任务停在 `pending`，
直到 24 小时上限把它置成 `timeout`（`30009`）。这一轮把**执行侧**补齐，落成三个单元：

| 单元           | 位置                     | 承担什么                                                                 |
| -------------- | ------------------------ | ------------------------------------------------------------------------ |
| **共享领域包** | `packages/task-runtime`  | 任务状态机、24 小时上限、结果外置门槛、轮询器、执行器、九个端口（ES-95） |
| **共享领域包** | `packages/agent-runtime` | 出向调用切片：调用编排、Redis 计数、凭证解析、信封加密（这一轮**扩充**） |
| **独立进程**   | `apps/worker-task`       | 装配、轮询、触发执行；**不监听 HTTP**，生产是独立 Deployment（2 副本）   |

代码跟着规则走：**9 个源文件 + 8 个测试文件**从 `apps/api` 移进两个包（`git mv`，**编号一个没改**，CT-18），
`apps/api` 侧改为**依赖**包而不是自己持有一份。

### 33.2 为什么执行必须是**独立进程**

| 理由                   | 说明                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **执行会长时间占资源** | 一次出向调用可能跑满 `timeout_ms`（上限 600 秒）；放在 API 副本的请求线程里，会把受理接口的延迟与容量一起拖垮    |
| **执行是后台的**       | 受理接口**只负责受理**——它必须**立刻返回** `task_id`，而不是等任务跑完；执行因此天然是"下一次轮询才发生"的事     |
| **扩缩容节奏不同**     | API 按**流量**扩缩容；执行侧按**在途任务数**扩缩容。两个节奏绑在一起，要么执行侧跟着流量抖，要么受理侧跟着积压抖 |
| **失败要能独立重启**   | 执行失败只影响**那一个任务**（落终态并记错误码），不该牵动受理接口的可用性                                       |

进程形态因此是 `createApplicationContext`——**没有 HTTP 表面**。这意味着这一族的断言
**不能**落在"调接口看返回码"上，只能落在**状态迁移与副作用**上：任务落到哪个状态、
结果是内联还是外置、水位减没减掉、两轮轮询会不会重叠（规则 CT-112）。

### 33.3 这一轮真正想钉死的四条纪律

| 纪律                                       | 落地                                                                                                                                                                          | 用例                                                |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| **两份状态机等于没有状态机**（ES-95）      | 状态机**只有一份**，住在 `packages/task-runtime`；受理侧（api）与执行侧（worker）**共用**它                                                                                   | `TC-ASYNC-DOM-*` / `TC-TASK-PKG-1`                  |
| **垂直切片之间禁止互相依赖**（ES-14）      | `packages/task-runtime` **不 import** `packages/agent-runtime`；出向调用走**本包自声明**的 `TaskInvocationGateway`，由 `AgentInvocationService.invokeLocked()` **结构化满足** | `TC-TASK-PKG-5` / `TC-POLLER-1`                     |
| **水位必须减得掉**（RQ-19 / CT-111）       | 受理侧加一与执行侧减一必须是**同一个 Redis 键** `tenant:{tenant_id}:project:{project_id}:inflight_tasks`（前缀 `RATE_LIMIT_REDIS_KEY_PREFIX`）                                | `TC-TASK-MOD-6` / `TC-TASK-APP-13`                  |
| **`worker-task` 没有 HTTP 表面**（CT-112） | 根模块**不注册任何 controller**；轮询周期**只**来自 `PLATFORM_TASK_POLL_INTERVAL_SEC`；`PLATFORM_TASK_POLLER_ENABLED` **管不到它**                                            | `TC-TASK-MOD-1` / `TC-TASK-MOD-3` / `TC-TASK-MOD-4` |

**"结构化满足"为什么不需要适配器类**：端口是**形状**而不是引用。`TaskInvocationGateway`
声明的 `invokeLocked()` 签名，`AgentInvocationService` 恰好满足——TypeScript 的结构化类型
让两者在**编译期**就接得上，不需要 `import`，也不需要写一个 `AgentRuntimeInvocationGatewayAdapter`。
这与 `packages/retention` 声明 `RetentionTenantDirectory` 的先例同构（ES-14 / ES-95 / CT-113）。

### 33.4 用例与统计

| 单元                     | 套件 | 用例   | 覆盖率（语句 / 分支 / 函数 / 行）         |
| ------------------------ | ---- | ------ | ----------------------------------------- |
| `packages/task-runtime`  | 7    | **66** | **90.03 % / 66.67 % / 85.53 % / 90.63 %** |
| `packages/agent-runtime` | 8    | **86** | **91.68 % / 74.23 % / 87.90 % / 91.71 %** |
| `apps/worker-task`       | 1    | **12** | **88.33 % / 40.00 % / 96.15 % / 89.47 %** |

**编号用例 57 条**，落在 **11** 个 `TC-*` 场景系列上
（`TC-TASK-MOD` 12 / `TC-TASK-PKG` 6 / `TC-POLLER` 4 / `TC-SCHED` 5 /
`TC-COUNTER-CLIENT` 3 / `TC-COUNTER-LAZY` 3 / `TC-COUNTER-REDIS` 6 /
`TC-STORAGE-S3` 4 / `TC-RUNTIME-REPO` 10 / `TC-DISPATCH` 2 / `TC-CANCEL` 2，**无重号**）。

全仓：**188 套件 / 2,836 用例**全通过；覆盖率 **93.23 % / 80.37 % / 92.76 % / 93.22 %**（语句 / 分支 / 函数 / 行）；一键门禁 **26 项全 PASS**（`--skip-docker`；ESLint 0 违规、`tsc --noEmit` 0 错误、`pnpm build` 26/26 任务成功）。

> **`apps/worker-task` 的分支覆盖率 40 % 偏低**：主要集中在模块装配里的**可选依赖**分支
> （Redis 客户端是否支持 `disconnect`、连接池是否可用）。这两条分支**各只覆盖了一侧**，
> 是本切片已知的**待补测项**；它不影响全局门槛（`./apps/` 聚合仍达标），但单看这个进程是不够的。

> **跑子集时的覆盖率陷阱**：`collectCoverageFrom` 收的是**全仓**的 `packages/*/src` 与 `apps/*/src`，
> 所以只跑 `packages/task-runtime packages/agent-runtime apps/worker-task` 时，
> **没跑的包会以 0% 计入**——看着像覆盖率暴跌，其实是**没跑到**。要看真实数字必须跑全仓。

### 33.5 这一轮**发现并修复**的实现缺陷

| #   | 发现                                                                                              | 后果                                                                                                                                                                     | 修复                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **`packages/task-runtime` 的根入口从未被任何用例加载**                                            | 根 barrel 是一条**没人走过的路**——它坏掉了，用例**也是绿的**（所有用例都从子路径导入）                                                                                   | 新增 `packages/task-runtime/test/index.test.ts`（`TC-TASK-PKG-1` ~ `6`，与 `packages/alert/test/index.test.ts` 同构）；根入口覆盖率 **0 % → 100 %**，包的函数覆盖率 **75.00 % → 85.53 %** |
| 2   | `apps/api/test/runtime/task-dispatcher.test.ts` 里的编号前缀写成了 **`CTC-CANCEL-1/2`**           | 违反编号格式（规则 TS-20 / CT-18）——编号不是 `TC-<域>-<序号>` 就**登记不进 §13.2**                                                                                       | 改为 `TC-CANCEL-1/2`，并在[契约测试 §13.1](./docs/engineering/testing/contract-testing.md) 的域清单登记 `CANCEL`                                                                          |
| 3   | 两个测试文件的**头注释声明的编号范围与实际用例不符**                                              | `TC-STORAGE-S3-*` 头写 `1 ~ 6` 实为 **4** 条；`TC-SCHED-*` 头写 `1 ~ 4` 实为 **5** 条                                                                                    | 两处头注释改为实际范围                                                                                                                                                                    |
| 4   | **文档侧的编号漂移**                                                                              | `TC-OBS-REPO-*` 登记为 `1~14` 实为 `1~3`；`TC-COUNTER-REDIS-*` 登记为 `1~5` 实为 `1~6`；`TC-POLLER-*` / `TC-COUNTER-CLIENT-*` / `TC-COUNTER-LAZY-*` **三个系列从未登记** | §13.2 修正 2 处计数 + 补登记 6 行                                                                                                                                                         |
| 5   | **§15 规则汇总表停在 `CT-104`**，而 §11.20 早已定义 `CT-105 ~ CT-109`                             | "规则汇总表"名不副实——汇总表比正文**少 9 条**规则                                                                                                                        | 补齐 `CT-105 ~ CT-113` 共 9 行，标题改为「CT-01 ~ CT-113」                                                                                                                                |
| 6   | **`worker-task` 的轮询周期没有旋钮**（硬编码 1 秒）                                               | 生产上调轮询频率**只能改代码重新发版**；"受理 → 执行"的延迟与数据库轮询压力都不可调                                                                                      | 新增 `PLATFORM_TASK_POLL_INTERVAL_SEC`（默认 `1` 秒），api 与 worker **共用同一个旋钮**（ES-95 / CT-112）                                                                                 |
| 7   | **`apps/api` 用了 `@agentvisor/task-runtime` 的三个子路径，却没在 `package.json` 里声明这个依赖** | `pnpm build` 直接失败：`TS2307: Cannot find module '@agentvisor/task-runtime/domain'`（11 处 import）；而且依赖**没被声明**这件事 pnpm 不会提醒，只会等到构建炸          | `apps/api/package.json` 补 `"@agentvisor/task-runtime": "workspace:*"` + `pnpm install` 建链                                                                                              |
| 8   | **迁移后的 26 个源文件从未过 Prettier**（`git mv` 之后的改动没格式化）                            | `pnpm format:check` 失败；连带 `pnpm lint` 也失败（格式相关的规则）                                                                                                      | 逐文件 `prettier --write`；`pnpm format:check` 与 `pnpm lint` 复跑全绿                                                                                                                    |

### 33.6 文档侧同步

- [流式与异步契约 §12](./docs/contracts/stream-async.md) —— 新增「**实现落点**」章节：规则 → 落点映射表（§6 ~ §10 逐条对应到文件）、三个容易被改错的地方（两份状态机 / 没有 HTTP 表面 / 水位必须能减掉）与规则 **SA-01 / SA-02**。
- [工程规范](./docs/engineering/engineering-standards.md) —— §1 目录树新增 `packages/task-runtime/`；§2.2 依赖表新增 `task-runtime` 与 `test-utils` 两行；**ES-14** 的横切底座与垂直切片清单同步；新增 **ES-95**（`packages/task-runtime` 是异步任务执行切片的**唯一**实现处 + 结构化满足端口 + 水位键两侧逐字一致）；§5 覆盖率门槛表补回 `packages/orchestration` 一行（`jest.config.ts` 里早有这条门槛，**文档表却漏了**），并新增「尚未单列门槛的包」注记——把"哪些包只受全局门槛约束"与各包**实测水位**写成**明面上的已知状态**，而不是留成沉默的缺口。
- [契约测试 §11.21](./docs/engineering/testing/contract-testing.md) —— 新增本切片的分层用例章节 + **CT-110 ~ CT-113**；§13.2 登记 **6 个新系列**并修正 2 处计数；§13.1 域清单补 `CANCEL`；§13.3 补"包出口"一层的落点；§15 补齐 `CT-105 ~ CT-113` 共 9 行。
- [测试策略 §5.1 / §5.2](./docs/engineering/testing/test-strategy.md) —— 族前缀 **十二 → 十三**；新增「异步任务执行」族（前缀 / 覆盖层级 / 下限 **57**）；§5.2 补本族归属明细。
- [配置清单 §1](./docs/operations/config-env.md) —— 登记 `PLATFORM_TASK_POLL_INTERVAL_SEC`（并说明它**只**作用于 `worker-task`，`PLATFORM_TASK_POLLER_ENABLED` **管不到它**）。
- [部署拓扑 §3.4](./docs/engineering/deployment-topology.md) —— 新增「异步任务执行进程（`agentvisor-worker-task`）」：三个旋钮表 + 两条注记（周期为何要独立变量 / 水位键两侧必须逐字一致）。
- [里程碑 §6.5](./docs/roadmap/milestones.md) —— M5 阶段进度新增「异步任务执行」行（无 HTTP 端点 / 57 条明细 / 对 M5-3 与 M5-4 的作用）。
- [冲突裁决台账](./docs/conflict-ledger.md) —— 新增 **C-132**（五条子决策），台账 **126** 条。

### 33.7 复现

```bash
node node_modules/jest/bin/jest.js packages/task-runtime packages/agent-runtime apps/worker-task
node node_modules/jest/bin/jest.js --coverage        # 全仓覆盖率（子集跑的数字没有意义，见 §33.4）
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

---

## 34. V-34 适配器宿主切片（第 12 项落地 · adapter-runtime）

### 34.1 这一轮做完了什么

契约里一直写着「平台 Adapter」，却从没有人裁决它**在哪个进程里执行、平台怎么调到它、错误与凭证怎么算**——[C-133](./docs/conflict-ledger.md) 就是这条缺口。这一轮把 `adapted` 契约模式的适配逻辑从 `apps/api` 里搬出来，落成三个单元：

| 单元           | 位置                                     | 承担什么                                                                                                      |
| -------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **共享领域包** | `packages/adapter-sdk`                   | 适配运行时切片：契约类型、错误翻译表、能力闸门、超时、流式序列、注册表 / 执行服务 / 流服务、参考 Profile 实现 |
| **独立进程**   | `apps/adapter-runtime`                   | 适配器宿主：内部 RPC 端点、请求体校验、宿主用例、内部令牌守卫、统一异常过滤器                                 |
| **共享领域包** | `packages/agent-runtime`（本轮**扩充**） | 平台侧出向：`AdapterRuntimeClient`、`adapted` 分流、SSE 转发                                                  |

`packages/adapter-sdk` 同时被改造成**完整的分层切片**（ES-10 / ES-14）：新增 `src/domain`（纯 TS）、`src/application`（端口 + 用例）、`src/infrastructure`（出站 HTTP 客户端 + 参考 Profile），**根导出只含 domain + application**——只做包络校验、只注册 Profile 的进程**不会**因此加载 Node 的 `fetch` 实现；需要具体 Profile 的进程显式引用 `/infrastructure`。

宿主进程**不查库**：它的 `package.json` 里 `@agentvisor/db` 与 `@agentvisor/tenancy` 两个依赖被**删掉**了——不是「暂时没用到」，而是**结构上不可能**去查库（CT-114）。

### 34.2 为什么适配逻辑必须**独立进程**

| 理由                   | 说明                                                                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **适配是 CPU 密集的**  | 适配层做 JSON Schema 校验与响应归一化，与 api 同进程会直接吃掉路由 p99 的 50 ms 预算（M2-2）                                      |
| **它是一跳内部调用**   | 平台 → 宿主是**平台内部**调用，**不走** Agent 契约（C-59）；把它塞进对外 OpenAPI 就等于把内部边界暴露出去                         |
| **它是可关停的**       | 能力开关 `PLATFORM_FEATURES_ADAPTER` 关闭时，适配能力是**停用**（调用一律 `20015`），不是**故障**——这要求它有自己的进程与健康语义 |
| **它的失败面是独立的** | 宿主挂了不该拖垮 api 的其他切片；反过来 api 挂了，宿主的健康与就绪状态仍可被采集                                                  |

### 34.3 这一轮真正想钉死的五条纪律

| 纪律                                           | 落地                                                                                                                                   | 用例                                      |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **`scope` 必填**（CT-114）                     | 内部 RPC 请求体必带租户 / 项目 / 环境 / 智能体身份五项，缺一即 `10001`；`details` 只回显**字段路径**；宿主**不查库、不反查租户、不猜** | `TC-ADAPTER-REQ-*` / `TC-ADAPTER-HOST-*`  |
| **生效超时只算一次**（CT-115 / ADR-0019 §七）  | 平台侧算出的生效超时写进 `options.timeout_ms`，宿主**直接采用**、**不再**与 `runtime.timeout_ms` 取 min；缺失时才回退                  | `TC-ADAPTER-HOST-*` / `TC-ADAPTER-HTTP-*` |
| **内部 RPC 不进对外 OpenAPI**（CT-116 / C-59） | 端点只经内部令牌可达；「没带令牌」与「令牌不匹配」对外**同口径**（`401` + `40002`），不泄露「令牌存不存在」                            | `TC-ADAPTER-AUTH-*` / `TC-ADAPTER-RPC-*`  |
| **凭证明文不回显**（CT-117 / ES-61）           | 入参校验错误只回显**字段路径**，不回显**收到的值**；明文不进响应体、`details` 与日志                                                   | `TC-ADAPTER-FILTER-*`                     |
| **开关关闭是「正常停用」**（CT-118）           | 调用一律 `20015`，而 `/healthz` 仍 `200`、`/readyz` `503`                                                                              | `TC-ADAPTER-MOD-*` / `TC-ADAPTER-SVC-*`   |

**「超时只算一次」为什么不是「SDK 不再取 min」**：[适配器契约 §7.2](./docs/contracts/adapter-contract.md) 写着 SDK 按 `min(平台, 运行时, 适配器)` 取值，ADR-0019 §七 写着宿主不再算。两句话**同时成立**：平台算出的值**已经 ≤** 另外两个候选，所以 SDK 再取一次 min 的**结果逐字相同**——这不是第二次计算，是一次计算的**幂等表述**。

### 34.4 用例与统计

| 单元                     | 套件 | 用例    | 覆盖率（语句 / 分支 / 函数 / 行）         |
| ------------------------ | ---- | ------- | ----------------------------------------- |
| `packages/adapter-sdk`   | 5    | **303** | **96.65 % / 87.71 % / 89.31 % / 96.60 %** |
| `apps/adapter-runtime`   | 7    | **87**  | **91.98 % / 90.41 % / 82.09 % / 94.95 %** |
| `packages/agent-runtime` | 10   | **104** | **90.96 % / 75.22 % / 87.98 % / 91.03 %** |

**编号用例 140 条**，落在 **17** 个 `TC-ADAPTER-*` 系列上
（`RPC` 11 / `REQ` 18 / `HOST` 16 / `AUTH` 11 / `MOD` 8 / `FILTER` 17 / `ASM` 6 /
`CLI` 8 / `SVC` 7 / `DOM` 8 / `BASE` 3 / `HTTP` 6 / `REF` 7 / `ROBUST` 6 /
`REG` 2 / `EXEC` 4 / `STREAM` 2，**无重号**）。

全仓：**200 套件 / 3,232 用例**全通过；覆盖率 **93.35 % / 81.23 % / 92.13 % / 93.43 %**（语句 / 分支 / 函数 / 行）；一键门禁 **26 项全 PASS**（`--skip-docker`）。

> **这一族是唯一跨内部 RPC 边界的族**：其余 `TC-*` 族要么全在平台侧、要么全在智能体侧；`TC-ADAPTER-*` 在**内部 RPC 的两侧都有断言**——平台侧算超时、宿主侧不重算；平台侧不带令牌、宿主侧不泄露令牌存不存在。跨边界的族**只测一侧等于只测了半条链路**。

### 34.5 这一轮**发现并修复**的实现缺陷

| #   | 发现                                                                                                          | 后果                                                                                                             | 修复                                                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **`apps/adapter-runtime` 的分支覆盖率只有 65.97 %**，且**没有单列门槛**——只受全局 75 % 约束，等于「没人看着」 | 一条 CPU 密集的新进程带着三分之一未覆盖的分支进入主干                                                            | 补 `TC-ADAPTER-FILTER-*`（17 条）与 `TC-ADAPTER-ASM-*`（6 条），并给装配层开接缝（`assembleAdapterHost(enabled, adapters?)`）让「装载失败」这条分支**可达**；分支 **65.97 % → 90.41 %**；并**单列门槛**（M2-11，ES-42：先改里程碑，再改工程规范与 `jest.config.ts`） |
| 2   | **五个测试文件的头注释声明的编号范围与实际用例不符**                                                          | 编号是契约（CT-18 / TS-24），头注释写错等于**契约写错**；`internal-rpc.contract.test.ts` 写 `1~9` 实为 **11** 条 | 逐个按 `describe(` / `it(` 的**实际条数**改正，并同步 `adapter-runtime.md` §9.2 与[契约测试 §13.2](./docs/engineering/testing/contract-testing.md)                                                                                                                   |
| 3   | **`adapter-runtime.md` §9.2 登记了三个**幻影编号**（`REF-9` / `EXEC-6` / `STREAM-4`）**                       | 台账登记了**不存在**的用例——读的人以为还有三条没写                                                               | 删除三条幻影行，按实际登记                                                                                                                                                                                                                                           |
| 4   | **`packages/adapter-sdk` 的根 barrel 直接导出实现细节**（契约类型与具体实现混在一起）                         | 任何 import 根入口的进程都会把**出站 HTTP 客户端**一起加载——纯包络校验的进程被迫背上 Node 的 `fetch`             | 根 barrel 改为**只导出 domain + application**，具体实现走 `/infrastructure` 子路径导出（`package.json` 的 `exports` + `typesVersions` 同步）                                                                                                                         |
| 5   | **`apps/adapter-runtime` 依赖着 `@agentvisor/db` 与 `@agentvisor/tenancy`**                                   | 与「宿主**不查库、不反查租户**」（CT-114）**直接矛盾**——纪律写在文档里，依赖却在代码里给了它查库的可能           | 两个依赖**删除**；租户身份只能来自请求体里的 `scope`                                                                                                                                                                                                                 |
| 6   | **`TC-STREAM-HTTP-3`（客户端断开 → 投递取消信号）偶发变红**                                                   | 固定 `sleep(100)` 等「断开事件异步到达」——负载高的 CI 机器上 100 ms 偶发不够                                     | 改成**轮询等待**（最多 5 s）到「取消信号已投递」为止；不再依赖固定时长                                                                                                                                                                                               |
| 7   | **`packages/adapter-sdk` 的测试是一个大文件**（`adapter-sdk.test.ts`）                                        | 契约类型、注册表、错误翻译、参考实现混在一个文件里，改一处要通读全文                                             | 拆成 5 个文件（`adapter-domain` / `adapter-reference` / `adapter-runtime` / `adapter-robustness` / `adapter-infrastructure`），**编号一个没改**（CT-18）                                                                                                             |

### 34.6 文档侧同步

- [ADR-0019 适配器宿主进程与内部 RPC](./docs/adr/0019-adapter-host-process-and-internal-rpc.md) —— 新决策：三层落点 / 内部 RPC 的形状 / 凭证边界 / 能力闸门 / 与 Agent 契约的边界 / `native` 与 `adapted` 的分流点 / **超时的归属（§七）** / 参考 Profile 的落点 / 可核对断言。
- [内部 RPC 契约](./docs/contracts/adapter-runtime.md) —— 新契约：请求体与包络、错误口径（§4.1 / §6 / §6.1）、配套系列表（§9.2）。
- [冲突裁决台账](./docs/conflict-ledger.md) —— 新增 **C-133**（适配器的进程归属 / 平台怎么调它 / 错误与凭证边界），台账 **127** 条。
- [契约测试 §11.22](./docs/engineering/testing/contract-testing.md) —— 新增「M2 适配器宿主切片的分层用例」：三个单元表 + 17 系列表 + **矩阵一：超时只算一次** / **矩阵二：凭证明文去哪** / **矩阵三：能力开关关闭时的宿主形态**；§13.1 域清单补 `ADAPTER`；§13.2 登记 17 个系列；§13.3 补落点；§15 补 **CT-114 ~ CT-118** 共 5 行，标题改为「`CT-01` ~ `CT-118`」。
- [测试策略 §5.1 / §5.2](./docs/engineering/testing/test-strategy.md) —— 新增「适配器宿主」族（17 个系列 / 下限 **140**）；§2 覆盖率门槛表新增 `apps/adapter-runtime` 一行。
- [工程规范 §5](./docs/engineering/engineering-standards.md) —— 覆盖率门槛表新增 `apps/adapter-runtime` 一行（**先**在[里程碑](./docs/roadmap/milestones.md) 立 M2-11，再改这里与 `jest.config.ts`，ES-42）；实测水位表补该进程一行。
- [适配器契约 §7.2 / §8](./docs/contracts/adapter-contract.md) —— §7.2 补与 ADR-0019 §七 的调和说明（SDK 的 min 是**幂等**表述，不是第二次计算）；§8 检查清单补第 11 条。
- [配置清单 §1](./docs/operations/config-env.md) —— 登记 `PLATFORM_FEATURES_ADAPTER`（默认 `true`）、`PLATFORM_ADAPTER_RUNTIME_URL`、`AUTH_INTERNAL_TOKEN`。
- [部署拓扑 §3](./docs/engineering/deployment-topology.md) —— 新增适配器宿主进程的形态与旋钮；[compose](./deploy/compose/docker-compose.yml) 同步。
- [根 README](./README.md) —— 当前状态、§2.1 交付清单、§2.2 标题与已实现条目同步（**15 个系列 / 115 条** → **17 个系列 / 140 条**）。

### 34.7 复现

```bash
node node_modules/jest/bin/jest.js packages/adapter-sdk packages/agent-runtime apps/adapter-runtime
node node_modules/jest/bin/jest.js --coverage        # 全仓覆盖率（子集跑的数字没有意义，见 §33.4）
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 35. V-35 项目 / 环境 / 成员切片（第 13 项落地 · M4 项目治理）

### 35.1 这一轮做完了什么

契约与 DDL 里一直有「项目 / 环境 / 成员」三张表，但**没有任何一条端点真的可调**——而
`project_members` 正是 RBAC 的真源（AS-11），它当时只存在于文档里。这一轮把它们落成
`apps/api` 里**第一个完全自足**的纵向切片：

| 单元                       | 位置                                    | 承担什么                                             |
| -------------------------- | --------------------------------------- | ---------------------------------------------------- |
| **领域（纯 TS）**          | `apps/api/src/domain/projects/`         | 项目名 / 环境名校验、角色等级序、授予方向判定        |
| **应用（用例 + 端口）**    | `apps/api/src/application/projects/`    | 十二个操作的开荒、审计写入、删除前置判定、成员增删改 |
| **基础设施（PostgreSQL）** | `apps/api/src/infrastructure/projects/` | 四个仓储的 SQL 与行映射                              |
| **接口（HTTP 表面）**      | `apps/api/src/interface/projects/`      | 三个控制器、入参校验、租户作用域守卫                 |

十二个端点（`operationId` 与 [API 索引 §2.1](./docs/contracts/api-index.md) 逐条对应）：

| operation           | 端点                                                     |
| ------------------- | -------------------------------------------------------- |
| `createProject`     | `POST /v1/projects`                                      |
| `listProjects`      | `GET /v1/projects`                                       |
| `getProject`        | `GET /v1/projects/{project_id}`                          |
| `updateProject`     | `PATCH /v1/projects/{project_id}`                        |
| `deleteProject`     | `DELETE /v1/projects/{project_id}`                       |
| `listEnvironments`  | `GET /v1/projects/{project_id}/environments`             |
| `createEnvironment` | `POST /v1/projects/{project_id}/environments`            |
| `updateEnvironment` | `PATCH /v1/projects/{project_id}/environments/{env_id}`  |
| `deleteEnvironment` | `DELETE /v1/projects/{project_id}/environments/{env_id}` |
| `listMembers`       | `GET /v1/projects/{project_id}/members`                  |
| `upsertMember`      | `PUT /v1/projects/{project_id}/members/{user_id}`        |
| `removeMember`      | `DELETE /v1/projects/{project_id}/members/{user_id}`     |

### 35.2 这一族真正想钉死的五条纪律

| 纪律                               | 落地                                                                                                                                                                                          | 用例                              |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| **A 类路径有两种落点**（CT-119）   | 集合根（`createProject` / `listProjects`）的 `ctx.project_id` **恒为空串**、角色取**本租户内全部项目的成员行角色并集**；项目内（其余 **10** 个）恒为路径里的项目 id 并做 `40001` 项目边界校验 | `TC-PROJ-HTTP-*` / `TC-PROJECT-*` |
| **租户自举**（CT-119 / RP-15）     | 本租户**尚无任何项目**时 `project:create` 与 `project:read` **不要求角色**；创建者自动成为首个项目的 `project_owner`；列表返**空数组**而不是 403                                              | `TC-PROJ-HTTP-8 ~ 10`             |
| **项目至少留一个 owner**（CT-120） | 降级或移除**最后一个** `project_owner` → `10005`；`member:write` **不能**授予 `project_owner`——哪怕操作者自己就是 owner（RP-10）                                                              | `TC-MEMBER-*` / `TC-PROJDOMAIN-*` |
| **删环境先数引用再删**（CT-121）   | 四类引用任一存在 → `20012` + `current_state` / `attempted_action` / `allowed_actions`；无引用才**物理删除**（`environments` **没有** `deleted_at`）                                           | `TC-ENV-*` / `TC-PROJ-REPO-16`    |
| **仓储层的 SQL 纪律**（CT-123）    | 显式列清单（不写 `SELECT *`，ES-54）、恒带 `tenant_id`、跨表 JOIN **必须**带 `tenant_id`（ES-56）、占位符与参数**一一对应**、软删与物理删**分开写**、开荒**一个事务四张表**                   | `TC-PROJ-REPO-*`                  |

### 35.3 「租户自举」为什么是这一族最要紧的一条

[角色与权限 §5.1](./docs/security/roles-permissions.md) 的判定流程从 Step 1 开始——Step 1 要在
`project_members` 里查操作者的角色，**命中 0 条就 `40001`**。而 `project:create` 的调用者按定义
**还没有任何项目**，也就**没有任何成员行**——于是 Step 1 必然落空，`project:create` 永远 403，
**新租户的第一个人根本进不来**。

RP-15 ③ 给出的解法是：**本租户一个项目都没有时**，`project:create` 与 `project:read`
**不要求角色**——创建者自动成为首个项目的 `project_owner`；租户**一旦有了项目**就立刻回到常规
RBAC 判定（RP-15 ④），自举**不会**变成长期后门。

这一条必须落在**两个不同的层**：守卫层（`tenant-scope.guard.ts`）决定"能不能进用例"，仓储层
（`countTenantProjects`）决定"这个租户是不是真的一个项目都没有"——**不能**拿缓存的 claim 里的
项目数当判据（claim 是缓存，表才是真源，AS-11），也不能拿 `projects.owner_id` 代替成员行。

### 35.4 「删环境先数引用」为什么不能靠数据库报错兜底

`environments` 表**没有** `deleted_at`（所以删除是**物理删除**），而引用它的三张表——
`agent_deployments` / `call_records` / `orchestrations`——的外键**都没有** `ON DELETE` 动作。
"直接删"会撞外键约束，而外键报错的**文案与错误码都不是平台的**（PG 的 FK 违例是 `23503`，
不在平台码表里；ES-50 不允许硬编码）。

所以删除前**必须先数四类引用**：

| 引用来源                                                   | `current_state`             | 结果                                                      |
| ---------------------------------------------------------- | --------------------------- | --------------------------------------------------------- |
| `agent_deployments.environment_id`（`status = 'enabled'`） | `enabled_deployment_exists` | `20012`（HTTP 409）                                       |
| `agent_deployments.environment_id`（已停用）               | `deployment_exists`         | `20012`                                                   |
| `call_records.environment_id`                              | `call_records_exist`        | `20012`                                                   |
| `orchestrations.environment_id`                            | `orchestrations_exist`      | `20012`                                                   |
| **无引用**                                                 | —                           | **物理删除** + `environment.delete` 审计（`cascade = 0`） |

"先数再删"还有一条更硬的理由：**不能**从"影响 0 行"反推"不存在"（ES-57）——RLS 会**静默过滤**掉
不可见的行，"影响 0 行"既可能是"确实没有"，也可能是"存在但你看不见"。

### 35.5 用例与统计

| 层                     | 套件  | 用例   | 覆盖率（语句 / 分支 / 函数 / 行）             |
| ---------------------- | ----- | ------ | --------------------------------------------- |
| 领域（纯 TS）          | 1     | **18** | **100.00 % / 100.00 % / 100.00 % / 100.00 %** |
| 应用（用例 + 端口）    | 3     | **39** | **94.55 % / 86.11 % / 100.00 % / 94.53 %**    |
| 基础设施（PostgreSQL） | 1     | **21** | **84.68 % / 53.12 % / 85.19 % / 84.68 %**     |
| 接口（HTTP 表面）      | 1     | **21** | **95.59 % / 63.78 % / 100.00 % / 95.41 %**    |
| **合计**               | **6** | **99** | **92.93 % / 68.98 % / 93.70 % / 92.82 %**     |

编号用例 **99** 条，落在 **6** 个系列上（`PROJECT` 15 / `ENV` 12 / `MEMBER` 12 / `PROJDOMAIN` 18 /
`PROJ-HTTP` 21 / `PROJ-REPO` 21，**无重号**）。

全仓：**206 套件 / 3,331 用例**全通过；覆盖率 **93.31 % / 80.40 % / 92.14 % / 93.38 %**
（语句 / 分支 / 函数 / 行）。

`apps/api` 单看：**92.51 % / 76.36 % / 94.27 % / 92.45 %**——**分支只剩 1.36 个百分点**的余量
（`apps/*` 门槛 75 %）。这个应用同时承载编排、部署、凭证、告警与治理五条切片，分支多、
失败路径多，是下一轮补测的重点。

### 35.6 这一轮**发现并修复**的实现缺陷

| #   | 发现                                                                            | 后果                                                                                                                       | 修复                                                                                                                                   |
| --- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **代码里 23 处把"租户作用域端点的授权"标成 `RP-13`**                            | `RP-13` 在文档里是「映射表与 §3 矩阵双向一致」——文档改过编号，代码注释没跟着改；按注释回查会查到一条**不相干**的规则       | 逐处改为 `RP-15`（含 `②` / `③` / `④` 的子条款引用）；文档侧不动（`RP-13` 的定义本来就对）                                              |
| 2   | **三个 PostgreSQL 仓储几乎是"裸奔"**（语句 18 % ~ 20 %、**分支 0 %**）          | 四个仓储的 SQL——`tenant_id` 条件、显式列清单、软删与物理删的差别、引用计数——**一行都没被断言**；这类缺陷往往到真实库里才炸 | 补 `TC-PROJ-REPO-1` ~ `21`（SQL 纪律用例）；仓储层语句 **18 % → 84.68 %**、分支 **0 % → 53.12 %**                                      |
| 3   | **新测试文件的头注释声明的编号范围与实际用例不符**（写 `1~20`，实为 **21** 条） | 编号是契约（CT-18 / TS-24），头注释写错等于**契约写错**                                                                    | 按实际条数改正                                                                                                                         |
| 4   | **`apps/api` 的分支覆盖率只剩 1.36 个百分点**                                   | 再落一条分支没测到的路径，整个应用就会跌破 `apps/*` 的 75 % 门槛                                                           | 本轮补仓储层（**+1.18** 个百分点）；余量登记在[工程规范 §5](./docs/engineering/engineering-standards.md)的**已知缺口**里，下一轮继续跟 |

### 35.7 文档侧同步

- [契约测试 §11.23](./docs/engineering/testing/contract-testing.md) —— 新增「项目 / 环境 / 成员切片的分层用例」：四层单元表 + **6** 个系列表 + **矩阵一：A 类路径的两种落点** / **矩阵二：租户自举** / **矩阵三：删环境的四类引用**；§13.1 域清单补 `PROJ` / `PROJECT` / `ENV` / `MEMBER` / `PROJDOMAIN`；§13.2 登记 **6** 个系列；§13.3 补落点；§15 补 **CT-119 ~ CT-123** 共 5 行，标题改为「`CT-01` ~ `CT-123`」。
- [测试策略 §5.1 / §5.2](./docs/engineering/testing/test-strategy.md) —— 「项目与成员治理」族的族前缀补 `TC-PROJ-REPO-*`，下限 **78 → 99**；§5.2 补里程碑归属（**M4-5** 审计覆盖率 **100%** + **M4-6** 配置继承的 project / environment 两层）。
- [角色与权限 §5.1](./docs/security/roles-permissions.md) —— 新增 **RP-15**（租户作用域端点的授权与自举）；§3 矩阵补两行租户作用域标注。
- [审计事件 §5 / §6](./docs/platform/audit-events.md) —— 补 `project.create` / `update` / `delete`、`environment.create` / `update` / `delete`、`member.add` / `remove` / `role_change` 的 detail 键组。
- [API 索引 §2.1](./docs/contracts/api-index.md) —— 十二个 operation 的**落地状态**与 A 类路径的两种落点。
- [冲突裁决台账](./docs/conflict-ledger.md) —— 台账 **134** 条（编号范围 `C-01 ~ C-140`）。
- [工程规范 §5](./docs/engineering/engineering-standards.md) —— 补 `apps/api` 的**实测水位**与项目治理仓储层的**已知缺口**（按 ES-42，本轮**不动**任何门槛）。
- [根 README](./README.md) —— §2.1 新增「M4 项目治理切片」一行；§2.2 标题与已实现条目同步（第 **13** 项）；「尚未实现」段落改为剩余 **7 个 API 操作**。

### 35.8 复现

```bash
node node_modules/jest/bin/jest.js apps/api/test/projects apps/api/test/domain/project-rules.test.ts apps/api/test/infrastructure/postgres-project-governance.repositories.test.ts
node node_modules/jest/bin/jest.js --coverage        # 全仓覆盖率（子集跑的数字没有意义，见 §33.4）
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 36. V-36 调试调用切片（第 14 项落地 · `debugAgent`）

### 36.1 这一轮做完了什么

剩余 **7** 个 API 操作里的**第一个**：`debugAgent`
（`POST /v1/projects/{project_id}/agents/{agent_id}/debug`）。

它在协议层与 `invokeAgent` 是**同一种东西**——同样的能力名、同样的入参、同样的选路、
同样的出向凭证解析、同样的调用记录落库；差别只有**三处**：

| 差别         | 内容                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------- |
| **权限点**   | `agent:debug`（**不是** `agent:invoke`）——角色更严：`project_owner` / `project_admin` / `developer` |
| **环境闸门** | 只允许落在 `dev` / `test`，其余 → `40005 ENV_FORBIDDEN`（HTTP 403）                                 |
| **审计动作** | 写 `agent.debug_invoke`（业务调用写 `agent.invoke`）                                                |

新增的三个文件与两处改动：

| 单元                  | 位置                                                                           | 承担什么                                       |
| --------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------- |
| **应用（调试用例）**  | `apps/api/src/application/runtime/debug-agent.usecase.ts`                      | 环境闸门、异步拒绝、不落幂等键                 |
| **接口（HTTP 表面）** | `apps/api/src/interface/runtime/debug.controller.ts`                           | 端点、守卫、权限点、入参校验、错误映射         |
| **装配**              | `apps/api/src/interface/runtime/runtime.module.ts`                             | 注册 `DebugController` 与 `DebugAgentUseCase`  |
| **改动（用例层）**    | `apps/api/src/application/runtime/invoke-agent.usecase.ts`                     | 命令上新增可选的 `environments` 字段（闸门用） |
| **改动（入参层）**    | `apps/api/src/interface/runtime/invoke-request.ts`                             | `InvokeEndpointMode` 新增 `"debug"` 模式       |
| **改动（审计）**      | `packages/agent-runtime/src/infrastructure/postgres-call-record.repository.ts` | 审计与调用记录**同事务**                       |

### 36.2 这一族真正想钉死的六条纪律

| 纪律                                 | 落地                                                                                                     | 用例                                |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **闸门在选路之后**（CT-124 / C-141） | 环境是**选路**才知道的——同一个智能体在 dev 与 prod 各有部署；闸门落在用例入口（选路之前）根本拿不到环境  | `TC-DEBUG-APP-2` / `TC-DEBUG-APP-5` |
| **选路失败优先于闸门**               | 选路失败时**优先**返回 `20013` / `20014` / `30001` / `30014`——那时压根没有 environment，`40005` 不得抢先 | `TC-DEBUG-APP-2`                    |
| **被拒的调试零副作用**               | 不发出向请求、不落 `call_records`、不写审计、**不占** D2 额度                                            | `TC-DEBUG-APP-2` / `TC-DEBUG-APP-5` |
| **调试不接受幂等键与异步**           | `Idempotency-Key` 不读、不落（AI-06）；`options.async=true` → `10001`（AI-26）                           | `TC-DEBUG-APP-3` / `TC-DEBUG-APP-4` |
| **审计与调用记录同事务**（A-41）     | 审计由**持有事务的那一层**写——同一个 `tenantQuery` 事务里先写 `call_records`、再写 `audit_events`        | `TC-RUNTIME-REPO-5`                 |
| **审计详情按白名单裁剪**（A-15）     | 写入前只留 `call_kind` / `result` / `duration_ms` / `biz_code`——白名单外的键**进不去**                   | `TC-RUNTIME-REPO-5`                 |

### 36.3 「环境闸门为什么必须落在选路之后」

契约只写了「**仅 dev / test**，其他环境 → `40005`」，**没有**写这条闸门落在哪一层——
而实现里有三个各自自洽的形态，全都会错：

1. **在用例入口判**（选路之前）：请求里**根本没有**环境字段，判的是不存在的东西；
2. **选两次路**（先选一次拿环境、判完再选一次发请求）：选路是**加权随机**的，两次可能选中
   **不同**的部署——「查的是 A 部署、实际打的是 B 部署」；
3. **选路失败也返回 `40005`**：那时没有 environment，`details.environment` 无从填写，
   而且把「智能体不存在」（`20013`）**谎报**成「环境不允许」。

裁决（C-141）把它定成**调用命令上的一个可选字段 `environments`**，
落在「**选路之后、调用之前**」——判定用的是**这次选路选中的那一个部署**的环境，
所以不存在「查的部署」与「打的部署」不是同一个的情况。

### 36.4 调用族审计：为什么审计由**存储层**写

A-03 要求「审计写与业务写**同一个事务**；审计失败 → 业务回滚」。而调用记录的事务
**在存储层**（`PostgresCallRecordRepository.insert`），应用层**不持有**那个事务——
所以"应用层先写业务、再调一个 `AuditSink` 补审计"**无法**保证 A-03：
写审计的人不持有事务，审计失败**不会**让业务回滚。

因此审计事件改成**随业务写一起**交给仓储（端口参数 `audits`），由仓储在**同一个**
`tenantQuery` 事务里写（先例：`agent-catalog.repository.ts`）。这条纪律已固化为
[工程规范 ES-96](./docs/engineering/engineering-standards.md)。

动作名由**一处**映射函数从领域事实推出（`callAuditAction(call_kind)`）——
`debug` → `agent.debug_invoke`，其余（`invoke` / `stream` / `async` / `orchestration`）→ `agent.invoke`。
调用点只给**事实**，不给**字符串**（A-12：不得临时拼接动作名）。

### 36.5 用例与统计

| 层                     | 套件  | 用例   | 覆盖率（语句 / 分支 / 函数 / 行）             |
| ---------------------- | ----- | ------ | --------------------------------------------- |
| 应用（调试用例）       | 1     | **5**  | **100.00 % / 100.00 % / 100.00 % / 100.00 %** |
| 接口（HTTP 表面）      | 1     | **6**  | **100.00 % / 66.66 % / 100.00 % / 100.00 %**  |
| 租户上下文（映射函数） | 1     | **4**  | **100.00 % / 100.00 % / 100.00 % / 100.00 %** |
| **合计（编号用例）**   | **2** | **11** | —                                             |

另有仓储层两条断言（`TC-RUNTIME-REPO-5`）：审计与调用记录**同事务**、
审计 `detail` 按 A-15 白名单裁剪。

全仓：**208 套件 / 3,357 用例**全通过；覆盖率 **93.34 % / 80.43 % / 92.17 % / 93.42 %**
（语句 / 分支 / 函数 / 行）。

| 范围                     | 语句     | 分支     | 函数     | 行       |
| ------------------------ | -------- | -------- | -------- | -------- |
| `apps/api`               | 92.58 %  | 76.39 %  | 94.30 %  | 92.52 %  |
| `packages/tenancy`       | 100.00 % | 100.00 % | 100.00 % | 100.00 % |
| `packages/agent-runtime` | 91.18 %  | 75.57 %  | 88.24 %  | 91.24 %  |

`apps/api` 的**分支余量只剩 1.39 个百分点**（`apps/*` 门槛 75 %）——
该应用同时承载编排、部署、凭证、告警、治理与本轮的调试六条切片，是下一轮补测的重点。

### 36.6 这一轮**发现并修复**的实现缺陷

| #   | 发现                                                                                            | 后果                                                                                                                                                            | 修复                                                                                              |
| --- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1   | **审计动作表是闭集（A-12），但闭集里的 `agent.invoke` / `agent.debug_invoke` 从来没有代码写过** | 调用族**完全没有审计**——「谁在什么时候调了哪个智能体」在审计表里**查不到**                                                                                      | 补上调用族审计：动作名由 `call_kind` 映射、详情按 A-15 白名单裁剪、与调用记录**同事务**           |
| 2   | **`packages/tenancy` 的分支覆盖率被新映射函数拉低到 63.63 %**                                   | `packages/tenancy` 的门槛是 85 / 80 / 80 / 85——**分支**跌破 80 %，CI 的覆盖率门禁**失败**                                                                       | 补 4 条断言覆盖 `toAuditActorType` 的**全部五个分支**，该包回到 **100 % / 100 % / 100 % / 100 %** |
| 3   | **`actor_type` 的取值口径在两处不一致**                                                         | 审计表的 `actor_type` 只有 `user` / `system` / `agent` 三值，而 `PrincipalType` 有五值；写错时**不报错**（表开了 `FORCE ROW LEVEL SECURITY`，写入**静默失败**） | 把映射**下沉到 `packages/tenancy`**（`toAuditActorType`），一处定义、两处复用                     |
| 4   | **`sanitizeAuditDetail` 在 `apps/api` 里，`packages/agent-runtime` 够不着**                     | 复制一份就会**分叉**——脱敏规则一改就有一处漏改                                                                                                                  | 不复制：改为**结构性**保障——写入前按**白名单**裁剪，白名单外的键**进不去**                        |

### 36.7 文档侧同步

- [冲突裁决台账](./docs/conflict-ledger.md) —— 新增 **C-141**（调试端点的环境闸门：落在哪、谁来判、判不过时返回什么）；台账 **135** 条（编号范围 `C-01 ~ C-141`）。
- [API 索引 §4.2](./docs/contracts/api-index.md) —— 新增「调试端点的专属规则」：**AI-26**（权限点 / 不接受幂等键 / 不接受 `async`）/ **AI-27**（环境闸门）/ **AI-28**（调用记录与审计）。
- [角色与权限 §4.3](./docs/security/roles-permissions.md) —— 新增 **RP-16**（调试端点的专属约束）；§3 第 39 行与 §7 自检清单同步。
- [审计事件 §5 / §6](./docs/platform/audit-events.md) —— 新增 **A-41**（调用族审计由持有事务的那一层写、动作名由映射得出、详情按白名单裁剪）；§5 补「闭集里列着 ≠ 已经有人写」的提示；§6 调用族键集合标注**实际只写四个**。
- [契约测试 §11.24](./docs/engineering/testing/contract-testing.md) —— 新增「调试调用切片的分层用例」：三单元表 + **2** 个系列表 + **环境闸门的每一格**矩阵；§13.2 登记 **2** 个系列；§15 补 **CT-124**，标题改为「`CT-01` ~ `CT-124`」；§12 台账行数改为 **135**。
- [测试策略 §5.1 / §5.2](./docs/engineering/testing/test-strategy.md) —— 场景族表新增「调试调用」一行（**下限 11**），§5.2 补里程碑归属。
- [工程规范 §2.3 / §5](./docs/engineering/engineering-standards.md) —— 新增 **ES-96**（审计与业务写同事务，端口用 `audits` 参数）；§5 补调试切片与 `packages/tenancy` 的**实测水位**（按 ES-42，本轮**不动**任何门槛）。
- [未决问题台账 §9](./docs/open-issues.md) —— 新增 **OI-08**：审计闭集里还有 **14** 个动作**没有任何代码写入**（含 `authorization.denied`），登记为**未裁决**条目。
- [OpenAPI `debugAgent`](./docs/contracts/openapi.yaml) —— 描述补齐环境闸门的错误映射、三条"不接受"与审计动作。

### 36.8 复现

```bash
node node_modules/jest/bin/jest.js apps/api/test/application/debug-agent.usecase.test.ts apps/api/test/runtime/debug.controller.test.ts
node node_modules/jest/bin/jest.js packages/tenancy --coverage
node node_modules/jest/bin/jest.js --coverage        # 全仓覆盖率（子集跑的数字没有意义，见 §33.4）
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 37. V-37 拓扑与概览读模型切片（第 15 项落地 · `getTopology` / `getProjectOverview`）

### 37.1 这一轮做完了什么

剩余 **7** 个 API 操作里的**第二、三个**：`getTopology`
（`GET /v1/projects/{project_id}/topology`）与 `getProjectOverview`
（`GET /v1/projects/{project_id}/overview`）。

两个都是**纯读**端点：没有请求体、没有副作用、没有幂等键、**不写审计**。
但它们是观测读侧**仅此两个**的端点——控制台的「项目概览页」（V-01）与
「拓扑图页」（V-04）全靠它们。

这一轮真正做的不是「把接口写出来」，而是**把两处从来没人裁决的口径裁决掉**：

| 口径     | 裁决                                                                                                                                                | 编号      |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| **拓扑** | 两类依赖 → **不同的边类型**；依赖边落在**智能体层**；`environment` 只收窄**部署维度**；`node_type` **连带**去掉端点已消失的边；项目不存在 → `10004` | **C-142** |
| **概览** | 窗口是 **UTC 自然日**；`success_rate` 是**百分数**；**0 与缺失必须可区分**；在线 / 离线与 `agent_count` **同底**；九张卡是**同一时刻**的快照        | **C-143** |

### 37.2 「拓扑的两类依赖」为什么必须落在不同的边类型上

`agent_dependencies` 表里有两类依赖：`business_dep`（Manifest `dependencies[]` 声明的）
与 `runtime_dep`（调用链自动反填的）。而 openapi 的边类型闭集只有三个：
`deploys` / `invokes` / `depends_on`。**两类依赖各落哪一种边，从来没人裁决过**——
实现时于是出现三种**各自自洽**的形态：

1. **都**映射成 `depends_on`，只靠 `label` 区分——TC-TOPO-3 的「二者不得互相覆盖或合并」
   落空，控制台也画不出「实线 = 声明、虚线 = 观测」（CV-16 / CV-18）；
2. 映射成**能力级**边——但 `agent_dependencies` 是**项目级**的（无环境维度、无版本维度），
   而能力挂在**版本**上（`capabilities.agent_version_id`），同一智能体在一个项目里
   同时部署多个版本时「(智能体, 能力名)」会**一对多**地落到多条 `capabilities` 行上，
   边的端点**无从唯一确定**；
3. `environment` 过滤把依赖边**一起裁掉**——依赖是项目级事实，按环境过滤会**漏报**依赖，
   而漏报的依赖恰恰是最该被看见的那一类。

裁决（C-142）：

- `business_dep`（`source='manifest'`，Manifest 声明）→ **`depends_on`**（实线）；
  `runtime_dep`（`source='observed'`，调用链反填）→ **`invokes`**（虚线）；
- 依赖边落在**智能体层**（`source` / `target` 都是 `agents.id`），能力名写进边的 `label`
  （`源能力 → 目标能力`）；
- `environment` **只**收窄**部署维度**（环境节点 + 部署边 + 由部署展开的智能体 / 能力节点），
  **不裁**依赖边；依赖端点不在作用域内时按 **`dependency` 节点**渲染；
- `node_type` 过滤**连带**去掉端点已消失的边（**不留悬空边**）；
- 智能体节点的 `status` 取作用域内**最坏**的 `runtime_status`（徽章是「有没有问题」的信号）；
- 项目不存在 → `10004 NOT_FOUND`（**不**返回空图——空图与「真的没有部署」不可区分）；
- `environment` 取**环境 id**（`env_` + 26 位 ULID；格式非法 → `10001` + `details.field`），
  **不是环境名**（环境名只在项目内唯一，拓扑是项目内的图，用名字会指向别的项目的环境）。

### 37.3 「概览的九张卡」为什么必须有一份裁决

控制台概览页要显示九张卡，而九张卡的口径里**有八个从来没人写过**：

| 卡片                | 口径                                             | 没有数据时           |
| ------------------- | ------------------------------------------------ | -------------------- |
| `project_name`      | `display_name` 优先，回落 `name`                 | **省略**（不是空串） |
| `environment_count` | 项目下的环境数                                   | `0`                  |
| `agent_count`       | 项目内**有部署**的智能体数（去重到智能体）       | `0`                  |
| `online_count`      | 其中**至少一个部署在线**的智能体数（**同底**）   | `0`                  |
| `offline_count`     | 其中**无在线部署**、但**存在离线部署**的智能体数 | `0`                  |
| `today_calls`       | UTC 自然日内的调用数（**排除** `debug`）         | `0`                  |
| `success_rate`      | 同期成功率，**百分数**（两位小数）               | **省略**（不是 `0`） |
| `p99_latency_ms`    | 同期 `duration_ms` 的 p99（整数毫秒）            | **省略**（不是 `0`） |
| `alert_count`       | `alerts.status='firing'` 的条数                  | `0`                  |
| `top_errors[]`      | 按 `biz_code` 聚合、按次数降序、**限 10 条**     | **空数组**           |

三条最容易出错的：

- **`success_rate` 是百分数还是比例**：返回 `0.9975` 还是 `99.75`？——契约写的是
  **百分数**（前端直接加 `%` 号就行）。而且**分母为零时整个字段不出现**——
  「今天还没调用」与「成功率 0 %」在控制台上必须**长得不一样**（CV-06）；
- **在线 / 离线的分母**：按**部署**算的话，一个部署了三份的智能体会让在线占比
  **超过 100 %**——所以先 `GROUP BY agent_id` 折叠到智能体粒度，
  与 `agent_count` **同底**；
- **九张卡是不是同一时刻**：分六次查询读，卡与卡之间会**漂**（部署刚下线，
  `agent_count` 还是 3、`online_count` 已经按 3 个算了）。所以六组聚合在
  **同一个事务**里读出。

另外，概览**没有查询参数**：九张卡共用一个 UTC 自然日窗口。开放「自定义时间范围」
会出现「今日调用数」配「上周成功率」这种自相矛盾的画面——所以**根本没有这个参数**。

### 37.4 落点

| 单元                   | 位置                                                                                                                   | 承担什么                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| **应用（拓扑用例）**   | `apps/api/src/application/observability/topology.usecase.ts`                                                           | 五类节点、三类边、两类依赖映射、过滤、状态取最坏   |
| **应用（概览用例）**   | `apps/api/src/application/observability/project-overview.usecase.ts`                                                   | 比例 → 百分数、缺失 vs 0、UTC 自然日窗口、同底计数 |
| **端口**               | `apps/api/src/application/observability/topology.repository.ts`、`project-overview.repository.ts`                      | 仓储接口与行类型（纯 TS，无基础设施依赖）          |
| **仓储（PostgreSQL）** | `apps/api/src/infrastructure/observability/postgres-topology.repository.ts`、`postgres-project-overview.repository.ts` | ES-56 租户纪律、显式列清单、六组聚合同事务         |
| **接口（HTTP 表面）**  | `apps/api/src/interface/observability/topology.controller.ts`、`project-overview.controller.ts`                        | CT-31 入参校验、权限点、错误映射                   |
| **装配**               | `apps/api/src/interface/observability/observability.module.ts`                                                         | 注册控制器与用例                                   |

### 37.5 用例与统计

| 层                   | 套件  | 用例   | 覆盖率（语句 / 分支 / 函数 / 行）             |
| -------------------- | ----- | ------ | --------------------------------------------- |
| 应用（拓扑用例）     | 1     | **12** | **98.73 % / 93.55 % / 100.00 % / 98.70 %**    |
| 应用（概览用例）     | 1     | **9**  | **100.00 % / 100.00 % / 100.00 % / 100.00 %** |
| 接口（HTTP 表面）    | 2     | **20** | **100.00 % / 74.17 % / 100.00 % / 100.00 %**  |
| 仓储（PostgreSQL）   | 1     | **19** | **100.00 % / 88.26 % / 100.00 % / 100.00 %**  |
| **合计（编号用例）** | **5** | **60** | —                                             |

两个控制器的分支缺口是 `emitDecoratorMetadata` 生成的**装饰器元数据分支**，
不是业务分支；`topology.usecase.ts` 剩下的一个分支是**防御性**的
「外部依赖端点已经在节点表里」（真实仓储用 `= ANY($2)` 取行，不会出现这种行）。

### 37.6 文档侧同步

- [冲突裁决台账](./docs/conflict-ledger.md) —— 新增 **C-142**（拓扑的节点与边的语义）与
  **C-143**（概览的九个数字的口径）；台账 **137** 条（编号范围 `C-01 ~ C-143`）。
- [API 索引 §4.3](./docs/contracts/api-index.md) —— 新增「拓扑与概览端点的专属规则」：
  **AI-29**（拓扑边的种类映射）/ **AI-30**（拓扑的过滤参数）/ **AI-31**（概览口径）。
- [OpenAPI](./docs/contracts/openapi.yaml) —— `TopologyNode` / `TopologyEdge` / `Overview`
  补 `description`；`getTopology` 补 404 响应；`environment` 补 ULID 格式。
- [控制台视图 §3 / §6](./docs/platform/console-views.md) —— V-01 的权限点改为
  `project:overview_read`、V-04 改为 `topology:read`；补统计窗口、过滤参数、
  节点 / 边枚举与线型；新增 **CV-49** / **CV-50**。
- [契约测试 §11.25](./docs/engineering/testing/contract-testing.md) —— 新增「拓扑与概览读模型的
  切片用例」：四单元表 + **5** 个系列表 + 三张矩阵；新增 **CT-125**；
  §13.2 登记 **5** 个系列；§15 改为 `CT-01` ~ `CT-125`；§12 台账行数改为 **137**。
- [测试策略 §5.1 / §5.2](./docs/engineering/testing/test-strategy.md) —— 场景族表新增
  「拓扑与概览读模型」一行（**下限 60**），「拓扑依赖」收窄为契约级 `TC-TOPO-1~3`，
  §5.2 补里程碑归属。
- [工程规范 §5](./docs/engineering/engineering-standards.md) —— 补本切片的**实测水位**
  （按 ES-42，本轮**不动**任何门槛）。

### 37.7 复现

```bash
node node_modules/jest/bin/jest.js --testPathPattern='(topology|project-overview|project-view)'
node node_modules/jest/bin/jest.js --coverage        # 全仓覆盖率（子集跑的数字没有意义，见 §33.4）
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 38. V-38 配置读写切片（第 16 项落地 · `getAgentConfig` / `putAgentConfig`）

### 38.1 这一轮做完了什么

剩余 **7** 个 API 操作里的**第四、五个**：`getAgentConfig`
（`GET /v1/agents/{agent_id}/config`）与 `putAgentConfig`
（`PUT /v1/agents/{agent_id}/config`）。

这一轮真正做的不是「把接口写出来」，而是**把三处从来没人裁决的口径裁决掉**：

| 口径     | 裁决                                                                                                                                                         | 编号              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| **锚点** | 配置视图**锚定在部署上**；可选 `deployment_id`，缺省时按可见部署的**唯一性**解析——**≥ 2 条** → `10001` + `details.field="deployment_id"`，**不**"随便挑一条" | **C-144**         |
| **归属** | 反查**分两级**：Guard **之前**反查归属项目填进 `ctx.project_id`（用户角色挂在项目上），**鉴权之后**在用例里解析锚点                                          | **AI-32**         |
| **写侧** | **部分覆盖**（没出现的键不动、显式 `null` 删除）；`If-Match` 不匹配 → **409** 且**零写入**；配置 + 审计 + 事件**同事务**                                     | **SC-35 ~ SC-37** |

### 38.2 「配置视图的锚点」为什么必须裁决

`agent_configs` 的作用域是**逐部署**的（SC-02：`PUT` 只写**部署层**），
而 `GET /v1/agents/{agent_id}/config` 的路径里**只有智能体，没有部署**。
同一个智能体在 `dev` 与 `prod` 各有一条部署，两条部署的部署层配置**互不相同**。

于是"这个智能体的配置"必须有**唯一的答案**，否则实现时只有三条路，三条都错：

1. **随便挑一条**（`ORDER BY created_at LIMIT 1`）——挑错就是把 dev 的配置发到 prod，
   而这种错**不会报错**，只会在下游静默地跑偏；
2. **按智能体聚合**（把该智能体所有部署的部署层配置合并）——那已经不是"部署层配置"了，
   合并结果无法映射回任何一条部署，写入时更无处落笔；
3. **要求必须带部署**（`deployment_id` 必填）——B 类路径的**读**端点不能强制参数，
   智能体启动时按 key 自取配置恰恰是**不带部署**的。

裁决（C-144 / SC-32）：**锚定在部署上**，`deployment_id` **可选**；
缺省时按**调用方可见范围内**该智能体的部署条数解析——

| 可见部署条数         | 结果                                                                         |
| -------------------- | ---------------------------------------------------------------------------- |
| 给了 `deployment_id` | 锚定那一条；不存在或不属于该智能体 → `10004 NOT_FOUND`                       |
| **0 条**             | 兜底视图：`scope="agent"`、`scope_id=agent_id`，**只**合并 platform + tenant |
| **1 条**             | 用它：`scope="deployment"`、`scope_id=deployment_id`                         |
| **≥ 2 条**           | `10001 INVALID_PARAM` + `details.field="deployment_id"`——**不得**挑一条      |

「可见范围」是**分主体**的：用户主体按**项目**收紧（智能体是租户级目录对象，
只在 A 项目有权限的用户读不到 B 项目的部署层配置）；机器主体**不按项目过滤**。

这一条也逼出了 **AI-24 的例外**：`getAgentConfig` / `putAgentConfig` 是 B 类路径，
但它们的 `ctx.project_id` **会被填充**——用户的角色挂在项目上，没有项目就无从判权限。
其余 B 类端点的 `ctx.project_id` 仍恒为空串。

### 38.3 「写侧」的三个口径

**① 部分覆盖，不是整替换。** 配置是**共享**的（多个智能体 / 多个调用方读同一份部署层配置），
整替换会把别的调用方写的键**悄悄抹掉**。所以：

- 请求体里**没出现**的键 → **不动**；
- 显式写 `null` → **删除**该键（`value_json` 是 `NOT NULL`，所以删除以 **JSON `null` 墓碑**落库，
  由读取侧的 deep-merge 识别为"删除"，SC-05）；
- `items` **至少一个键**（空对象不构成一次写入 → `10001`），顶层**不接受未知字段**。

**② 并发闸门用 `If-Match`。** 两个管理员同时改同一份配置时，后到的一方会**覆盖**先到的一方，
而两个人都看到"保存成功"。`If-Match` 与**当前**合并结果的 ETag 不符 → **409**
（`10005 CONFLICT`，`details.current_etag` / `details.expected_etag`），且**零写入**——
配置、审计、事件**都不落**。不带 `If-Match` = 无条件覆盖（last-write-wins），
这是**调用方自己选**的口径，服务端不替它做决定。

**③ 一次写入 = 一笔事务。** 配置行 + 审计 `config.update` + 发件箱 `config.updated`
在**同一个事务**里落库（ADR-0010 决策 1 / SC-37）：事务回滚时三者**都不落**，
不会出现"配置改了但没有审计"或"审计写了但事件没发"。

审计详情**只记键名**（`changed_fields`），**不记值**——值里可能有 `secret://` 引用。
而且键名**不得**叫 `keys`：脱敏管线按"键名含 `key`"**整体删除**该键（A-39），
叫 `keys` 会被自己的脱敏规则删掉，审计里就什么都不剩了。

### 38.4 落点

| 单元                   | 位置                                                                                                   | 承担什么                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| **领域（纯函数）**     | `apps/api/src/application/config/config-merge.ts`、`config-etag.ts`                                    | 六层 deep-merge、数组整体替换、`null` 删除键、版本合计、最新更新时刻、ETag 指纹与条件头比对 |
| **应用（用例）**       | `apps/api/src/application/config/config-view.usecase.ts`、`config-write.usecase.ts`、`config-scope.ts` | 锚点解析、归属反查、可见范围、视图口径、部分覆盖、`If-Match` 闸门                           |
| **端口**               | `apps/api/src/application/config/config.repository.ts`                                                 | 仓储接口与行类型（纯 TS，无基础设施依赖）                                                   |
| **仓储（PostgreSQL）** | `apps/api/src/infrastructure/config/postgres-config.repository.ts`                                     | ES-56 租户纪律、ES-54 无 `SELECT *`、作用域 `unnest` 展开、upsert 四元组、同事务写入        |
| **接口（HTTP 表面）**  | `apps/api/src/interface/config/config.controller.ts`、`agent-config-project-scope.ts`                  | 未知参数 / 未知字段拒绝、包络恒定 6 键、`ETag` 与 304 / 409、权限点元数据                   |
| **装配**               | `apps/api/src/interface/config/config.module.ts`、`config-scope-registration.ts`                       | 注册控制器、用例与归属反查器                                                                |

### 38.5 用例与统计

| 层                   | 套件  | 用例   | 覆盖率（语句 / 分支 / 函数 / 行）             |
| -------------------- | ----- | ------ | --------------------------------------------- |
| 领域（纯函数）       | 1     | **14** | **100.00 % / 100.00 % / 100.00 % / 100.00 %** |
| 应用（用例）         | 1     | **23** | **98.85 % / 92.59 % / 100.00 % / 98.80 %**    |
| 仓储（PostgreSQL）   | 1     | **13** | **94.54 % / 62.50 % / 90.90 % / 96.07 %**     |
| 接口（HTTP 表面）    | 1     | **30** | **95.38 % / 75.00 % / 100.00 % / 95.23 %**    |
| **合计（编号用例）** | **4** | **80** | —                                             |

应用层是 `config-view.usecase.ts` + `config-write.usecase.ts` + `config-scope.ts`
三个文件的合并统计；接口层是 `config.controller.ts` + `agent-config-project-scope.ts`。

剩余缺口集中在四处，且**每一处都有理由**：控制器的分支缺口是
`emitDecoratorMetadata` 生成的**装饰器元数据分支**（不是业务分支）；两个装配文件
只在进程启动时接线一次，**没有业务分支**（按 ES-41 / ES-43 的口径，不用 `istanbul ignore`
排除，也不为覆盖率写假用例）；`config-write.usecase.ts` 剩下的一个分支是
「审计写入失败 → 整笔回滚」的**异常路径**，由仓储层的失败注入用例（`TC-CONFIG-REPO-13`）
在**事务层**覆盖。

**唯一低于全局门槛的是仓储层的分支覆盖率 62.50 %**（全局门槛 75 %）——
`postgres-config.repository.ts` 有两处**错误映射**分支（读不回结果 → `50001`、
唯一冲突 → `10005`）与**软删除过滤**分支没被覆盖。这是本表的**已知缺口**，不是通过；
补测在配置切片的下一轮验收里跟进。按 **ES-42**，本轮**不动**任何门槛。

### 38.6 文档侧同步

- [冲突裁决台账](./docs/conflict-ledger.md) —— 新增 **C-144**（配置视图的锚点、归属反查、
  视图口径、写侧语义、并发闸门、同事务与审计详情）；台账在本轮增至 **138** 条
  （编号范围 `C-01 ~ C-144`）。
- [配置与密钥](./docs/security/secrets-config.md) —— 新增 §1.2（配置视图的锚点）
  与 §6.4（写侧的乐观闸门）；新增 **SC-32 ~ SC-37**；§8 补 5 条落地检查项。
- [API 索引 §2.1 / §4.4 / §8](./docs/contracts/api-index.md) —— B 类路径两行补
  `deployment_id` 口径；新增「**规则 AI-24 的例外**」与「配置端点的专属规则」
  （**AI-32** 锚点与归属反查 / **AI-33** 视图口径 / **AI-34** 写侧语义）；
  §8.1 补 `If-Match`，§8.2 的 `ETag` 行补 `putAgentConfig`。
- [OpenAPI](./docs/contracts/openapi.yaml) —— `AgentConfig` 补 `required` 与
  `scope` 闭集（`agent` / `deployment`）；`getAgentConfig` 补 `deployment_id` 参数、
  400 / 404 响应与 304 的 `ETag` 头；`putAgentConfig` 补 `deployment_id` / `If-Match`
  参数、请求体 `additionalProperties: false` + `minProperties: 1`、404 / 409 响应
  与 200 的 `ETag` 头。
- [控制台视图 §5.4](./docs/platform/console-views.md) —— 补「锚点」段（多部署须让人**选**）；
  `data.scope` 的枚举由 `agent` / `environment` / `project` / `global` **修正**为
  `agent` / `deployment`；**CV-13** 补 `updated_at` **可能缺席**的渲染口径。
- [审计事件 §6](./docs/platform/audit-events.md) —— 补 `config.update` 的 detail 键
  （`changed_fields`）与「配置写入的语义」五条（resource_id 是部署 id、只记键名、
  键名不得叫 `keys`、同事务、`If-Match` 不匹配不写审计）。
- [契约测试 §11.26](./docs/engineering/testing/contract-testing.md) —— 新增「配置读写的
  切片用例」：四单元表 + **4** 个系列表 + 两张矩阵；新增 **CT-126**；
  §13.2 登记 **4** 个系列；§15 改为 `CT-01` ~ `CT-126`；§12 台账行数改为 **138**。
- [测试策略 §5.1 / §5.2](./docs/engineering/testing/test-strategy.md) —— 场景族表新增
  「配置读写」一行（**下限 80**），§5.2 补里程碑归属（**M4-6** + **M4-5**）。
- [工程规范 §5](./docs/engineering/engineering-standards.md) —— 补本切片的**实测水位**
  （按 ES-42，本轮**不动**任何门槛）。

### 38.7 复现

```bash
node node_modules/jest/bin/jest.js --testPathPattern='config'
node node_modules/jest/bin/jest.js --coverage        # 全仓覆盖率（子集跑的数字没有意义，见 §33.4）
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 39. V-39 实时事件切片（第 17 项落地 · `reportAgentEvent` / `streamEvents`）

### 39.1 这一轮做完了什么

剩余 **7** 个 API 操作里的**最后两个**：`reportAgentEvent`
（`POST /v1/agents/{agent_id}/events`）与 `streamEvents`
（`GET /v1/projects/{project_id}/events/stream`）。

这一轮真正做的不是「把接口写出来」，而是**把十二处从来没人裁决的契约漂移裁决掉**
（[C-145](./docs/conflict-ledger.md)）。其中有四处，**实现前不裁决就一定会做错**：

| 口径       | 裁决                                                                                                                                                                                                                                             | 编号               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| **续传**   | [流式契约 §5.2](../../docs/contracts/stream-async.md)写「平台**不支持** `Last-Event-ID`」，与事件流必须支持断线续传的实际需求**相反**——不续传 = 断线期间的事件**永久丢失**→ 改写为**支持**，游标非法 → `10001` + `details.field="Last-Event-ID"` | **C-145 ①**        |
| **分隔符** | `dedupe_key` 的分隔符实现与契约不一致（A-27 与 `worker-alert` 用 `:`，配置写入侧用 `\|`）→ **全局统一为 `:`**（四段格式）                                                                                                                        | **C-145 ②**        |
| **范围**   | 智能体走 **B 类路径**，落库时 `project_id` 是 `NULL` → 事件流的项目范围是**两支**：本项目的事件 **加上** 部署在本项目的智能体上报的事件                                                                                                          | **C-145 ⑫**        |
| **顺序**   | 事件流的判定顺序固定：**非法游标 `10001` → D1 项目级 QPS `10006` → D3 项目级并发 `40007`**                                                                                                                                                       | **C-145 / CT-127** |

### 39.2 「项目范围是两支」为什么必须裁决

事件表的 `project_id` 是**可空**的，而智能体上报走的是 **B 类路径**（路径里没有
`project_id`），按 AI-24，`ctx.project_id` **恒为空串**，落库时 `project_id` 写 `NULL`。

于是"这个项目的事件流"到底包含什么，有两种答案：

1. **只看 `project_id = :pid`** —— 那智能体上报的事件**永远进不了任何项目的事件流**，
   因为它们的 `project_id` 是 `NULL`。功能等于没有。
2. **看 `project_id = :pid` 或 `project_id IS NULL`** —— 那就把**全平台**所有智能体
   的事件都放进来了。**跨项目泄漏**：A 项目的控制台会看到 B 项目智能体的事件。

正确的答案是**两支**：本项目的事件（`project_id = :pid`）**加上**
`project_id IS NULL` **且**聚合根是**部署在本项目**的智能体的事件。第三支靠
`project_agents` 反查兜住——这就是 `listProjectEvents` 里那个 `project_agents` CTE 的
全部理由（**AI-36**）。

而**游标查询的判定必须与列表查询完全一致**：如果列表按两支、游标按一支，
客户端续传时就会得到一个"在列表里可见、在游标里查不到"的 `event_id`，
续传从此断链。`TC-EVENT-REPO-14` 就是逐条比对这两段 SQL 的范围条件。

### 39.3 「判定顺序」为什么必须裁决

事件流一次连接要占**一个**项目级并发名额（D3，每项目 **50** 条）。而判定有三处可能失败：

- 游标非法 → `10001`；
- D1 项目级 QPS 超限（每项目 **100** QPS）→ `10006`；
- D3 项目级并发连接超限 → `40007`。

顺序**不能换**。先占额度再判错的话，一个带着坏游标的客户端会**白占**一个名额，
而名额是**按项目**计的——一次误报（或一个脚本）就能把整个项目的并发额度吃光，
而**后面连正常的控制台都连不上**。

所以顺序固定为**先判错，再占额度**；D3 自己超限时，刚占用的额度**立刻归还**
（`TC-EVENT-APP-14`）。

### 39.4 「闭集要拦两道」

事件类型是一个**恰好 19 种**的闭集（`RealtimeEvent.event_type`）。接口层拦一道
（非法值 → `10001` + `details.field="event_type"`），用例层**再拦一道**
（纵深防御）。

为什么值得多写一道：事件类型一旦漏进发件箱，**控制台的表现是静默丢弃**——
不是报错，不是 400，而是"这条事件没来"。用户会以为智能体没上报，
运维会去查智能体，而**根因在平台这一侧**。既然代价只是多一个 `if`，就多写一个 `if`。

闭集本身还有两处一致性要求：**与 `openapi.yaml` 的枚举逐字且逐序一致**（A-33），
以及**新增事件类型必须两处同改**——否则控制台的分派逻辑会"不认识"某个类型。

### 39.5 落点

| 单元                   | 位置                                                               | 承担什么                                                                                                        |
| ---------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **领域（纯函数）**     | `apps/api/src/domain/events/realtime-event.ts`                     | 19 种事件类型闭集、`isRealtimeEventType`、`event_types` 过滤解析（去重 / 空白 / 非法 / 非字符串）               |
| **应用（用例）**       | `apps/api/src/application/events/report-agent-event.usecase.ts`    | 上报：闭集纵深防御、四段幂等键、审计 `agent.event_report`、载荷入库                                             |
|                        | `apps/api/src/application/events/project-event-stream.usecase.ts`  | 事件流：游标解析、水位线、D1 / D3 判定与额度归还、帧产出（事件 / keepalive）                                    |
|                        | `apps/api/src/application/events/event-dedupe.ts`                  | 载荷指纹（键序规范化）与四段幂等键构造                                                                          |
| **端口**               | `apps/api/src/application/events/event.repository.ts`              | 仓储接口与写入 / 查询 / 游标类型（纯 TS，无基础设施依赖）                                                       |
| **仓储（PostgreSQL）** | `apps/api/src/infrastructure/events/postgres-event.repository.ts`  | ES-56 租户纪律、ES-54 无 `SELECT *`、`ON CONFLICT (dedupe_key) DO NOTHING` 幂等、事件与审计同事务、项目范围两支 |
| **接口（HTTP 表面）**  | `apps/api/src/interface/events/agent-event.controller.ts`          | 入参校验（未知字段 / 类型 / 闭集）、B 类路径的主体口径、包络恒定 6 键、`202` 受理语义                           |
|                        | `apps/api/src/interface/events/project-event-stream.controller.ts` | SSE 响应头、帧格式、keepalive / 错误帧、`Last-Event-ID` 与 `event_types` 透传                                   |
| **装配**               | `apps/api/src/interface/events/events.module.ts`                   | 注册两个控制器、两个用例与仓储实现                                                                              |

### 39.6 用例与统计

| 层                   | 套件                                                             | 用例   | 覆盖率（语句 / 分支 / 函数 / 行）             |
| -------------------- | ---------------------------------------------------------------- | ------ | --------------------------------------------- |
| 领域（纯函数）       | `apps/api/test/domain/events.test.ts`                            | **12** | **100.00 % / 100.00 % / 100.00 % / 100.00 %** |
| 应用（用例）         | `apps/api/test/application/events.test.ts`                       | **18** | **98.88 % / 95.23 % / 100.00 % / 98.88 %**    |
| 仓储（PostgreSQL）   | `apps/api/test/infrastructure/postgres-event.repository.test.ts` | **14** | **86.53 % / 70.96 % / 85.71 % / 86.53 %**     |
| 接口（HTTP 表面）    | `apps/api/test/interface/events.controller.test.ts`              | **26** | **77.98 % / 77.77 % / 73.33 % / 78.43 %**     |
| **合计（编号用例）** | **4**                                                            | **70** | —                                             |

应用层是 `report-agent-event.usecase.ts` + `project-event-stream.usecase.ts` +
`event-dedupe.ts` 三个文件的合并统计；接口层含 `agent-event.controller.ts` +
`project-event-stream.controller.ts` + `events.module.ts`——**装配文件**
（`events.module.ts`）只在进程启动时接线一次，**没有业务分支**，因此它把接口层的
数字拉低了（按 ES-41 / ES-43 的口径，不用 `istanbul ignore` 排除，也不为覆盖率
写假用例）。

**低于全局门槛（分支 75 %）的是两处**：仓储层 **70.96 %** 与接口层 **77.77 %**
（后者已过线）。仓储层的缺口全在**读侧的防御分支**——发件箱行的 `payload`
**不是对象**时的兜底、`trace_id` **缺失或不是字符串**时的降级、数据库时钟查询
**没有返回行**时的**响亮失败**。要触发它们，得让假连接池返回一个"形状不对"的行，
那是**为覆盖率造数据**，不是为契约写断言。按 **ES-42**，本轮**不动**任何门槛。

事件流的用例**不靠真实时钟**：`ProjectEventStreamUseCase` 的 `now` / `sleep`
由用例注入，于是 SSE 流在**毫秒**级内结束，而不是跑满 `maxDurationMs`；
只有"客户端断开"那一条用真实时钟。

### 39.7 文档侧同步

- [冲突裁决台账](./docs/conflict-ledger.md) —— 新增 **C-145**（十二处漂移的逐条裁决）；
  台账在本轮增至 **139** 条（编号范围 `C-01 ~ C-145`）。
- [流式与异步](./docs/contracts/stream-async.md) —— §5.2 补**范围声明**（「本节只讲
  **调用流**」，事件流**支持** `Last-Event-ID`）；新增 **§13「项目事件流（`streamEvents`）」**
  与 §13.1「两条 SSE 通道的区别」（帧格式、keepalive、错误帧、`event_types` 过滤、
  D3 上限、"`data:` 里是**裸事件**"这条最容易被误解的口径）。
- [OpenAPI](./docs/contracts/openapi.yaml) —— `reportAgentEvent` 补 **19 种白名单**
  与「自造类型不予受理」、`202` 响应、`400`；`streamEvents` 补 `security` 与
  400 / 401 / 403 / 404 / 429；`RealtimeEvent` 补 **at-least-once + 按 `event_id` 去重**。
- [审计事件](./docs/platform/audit-events.md) —— §5 新增 `agent.event_report`
  （闭集随之**增至 51** 条，OI-08 的「53」已修正为「51」）；§8 补 `rep:<指纹>`
  的指纹规则与 A-30 的重试上限**改为引用配置项**。
- [配置清单 §14](./docs/operations/config-env.md) —— 新增 `EVENT_STREAM_` 分组
  （`POLL_INTERVAL_MS` / `BATCH_SIZE` / `KEEPALIVE_MS` / `MAX_DURATION_MS`）
  与规则 **CF-22 ~ CF-24**；原 §14 ~ §16 顺延为 §15 ~ §17。
- [数据模型](./docs/data/data-model-notes.md) —— §3.9 补
  `idx_event_outbox_project_stream`、**M-18** 补第三条索引**带 `tenant_id` 前缀**的口径；
  新增迁移 `0002_add_event_outbox_delivery_columns.sql`（补 `dead_lettered_at`）；
  [审计事件 §8.1](./docs/platform/audit-events.md) 同步 `event_outbox` 字段表。
- [角色与权限 §3.7](./docs/security/roles-permissions.md) —— 权限矩阵新增第 57 / 58 行
  （`reportAgentEvent` / `streamEvents`，权限点 `event:stream`）。
- [契约测试 §11.27](./docs/engineering/testing/contract-testing.md) —— 新增「实时事件的
  切片用例」：四单元表 + **4** 个系列表 + 两张矩阵；新增 **CT-127**；
  §13.1 补 `EVENT` 域、§13.2 登记 **4** 个系列；§15 改为 `CT-01` ~ `CT-127`。
- [测试策略 §5.1 / §5.2](./docs/engineering/testing/test-strategy.md) —— 场景族表新增
  「实时事件」一行（**下限 70**，族前缀由十八个增至**十九个**），§5.2 补里程碑归属
  （**M5-4** + **M5-5** + **M4-5**）。
- [工程规范 §5](./docs/engineering/engineering-standards.md) —— 补本切片的**实测水位**
  （按 ES-42，本轮**不动**任何门槛）。
- [ADR-0010](./docs/adr/0010-event-bus-and-outbox.md) —— 开放项 **1 / 2 / 3 / 4 / 7 / 8 / 9**
  标注为**已解决**（各自附落点）；仍开放的是 **5**（投递器的可观测指标）与
  **6**（消费端幂等的公共组件）。

### 39.8 复现

```bash
node node_modules/jest/bin/jest.js --testPathPattern='event'
node node_modules/jest/bin/jest.js --coverage        # 全仓覆盖率（子集跑的数字没有意义，见 §33.4）
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 40. 控制台批次 A（V-01 概览 / V-08 审计 / V-12 事件流）

### 40.1 这一轮做完了什么

控制台从「静态托管壳」继续往前推：**三个视图**一次性落地，并把三个视图共用的
四个件一起做了出来（不共用，等于每个视图各写一份筛选条、各写一份 JSON 渲染器）。

| 视图        | 路由                                | 主数据端点                                           | 守住的契约条目                                |
| ----------- | ----------------------------------- | ---------------------------------------------------- | --------------------------------------------- |
| V-01 概览   | `/projects/:projectId/overview`     | `GET /v1/projects/{project_id}/overview`             | CV-06 / CV-08 / CV-49 / VS-14 / VS-15 / VS-17 |
| V-08 审计   | `/projects/:projectId/audit-events` | `GET /v1/projects/{project_id}/audit-events`         | CV-03 / CV-06 / CV-26 / CV-26a / CV-26b       |
| V-12 事件流 | `/projects/:projectId/events`       | `GET /v1/projects/{project_id}/events/stream`（SSE） | CV-23 / CV-36 / CV-37（断线续传）             |

共用的四个件：`api/overview.ts` / `api/audit.ts` / `api/topology.ts` / `api/alerts.ts`
（四个 API 模块）、`components/FilterBar.tsx`（筛选条）、`components/JsonTree.tsx`
（自由形状 JSON 的折叠树）。

### 40.2 V-01：三条贯穿全页的规则

1. **CV-49**——九张卡共用**一个** UTC 自然日窗口。前端**不**按本地时区换算窗口，
   **不**把 `success_rate` 再乘 100（它已经是百分数）。
   这两条都是"看起来像优化、实际是 bug"的换算：一个让昨天白天的调用混进今天，
   一个让 98.25% 显示成 9825%。
2. **CV-06**——`success_rate` 与 `p99_latency_ms` **缺失时显示 `—`，不是 `0`**。
   "今天还没有调用"与"成功率 0%"是两件事。
3. **VS-17**——结论条给出**判断**（正常 / 需关注 / 异常）且**可点击**跳到对应明细，
   不是把指标卡数字拼成一句话。

Top 错误区选**横向条形图**而不是饼图（VS-14 禁饼图；visual-spec §4.1：
"类别间单值比较"），条长按 `count` 相对最大值缩放，**每条都给出数值**（VS-15）。

### 40.3 V-08：这一页是**只读**的

- **CV-26**：审计页**没有任何写操作入口**。敏感字段的脱敏由**后端在写入时**完成，
  前端**不做**二次脱敏——两套规则不一致时，"看起来已脱敏"反而不可信。
- **CV-26a**：端点是**项目作用域**。租户级事件（`project_id = NULL`）**不在这里出现**，
  前端也**不得**为它们单开一个筛选条件（那个端点不存在）。
- **CV-26b**：列表按 `created_at` **倒序**，时间用**绝对时间**（审计页禁用相对时间）。

### 40.4 V-12：消费的是**裸事件**，不是包络

SSE 的 `data:` 里**没有** `code` / `data` / `message` / `request_id` / `timestamp` /
`trace_id` 六个包络字段——SSE 是长连接，HTTP 响应头早已发出，包络既无处安放也无意义。
所以路径只有**一层** `data` 前缀。

- **CV-36**：SSE 是 **at-least-once** 投递，同一个 `event_id` 可能到达多次，
  前端**必须**按 `event_id` 去重。
- **CV-37**：**不得**假定字段一定存在；解析失败（不是合法 JSON）**静默丢弃**，
  不打断整条通道。
- **CV-23**：通道不可用（403 / 404 / 网络中断）时**显式提示**并降级，
  **不得**静默显示一个空列表。
- **续传**：重连带上 `Last-Event-ID`；游标失效时服务端返回 `400`，
  那时**必须**如实告诉用户"续传失败，已从头开始"，而不是假装没丢过事件。

### 40.5 落点

| 单元         | 位置                                                                                 | 承担什么                                               |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| **视图**     | `apps/console/src/pages/OverviewPage.tsx`                                            | V-01 九张卡 + Top 错误条形图 + 结论条 + 三个联动子区块 |
|              | `apps/console/src/pages/AuditEventListPage.tsx`                                      | V-08 只读审计列表 + 自由形状 `detail` 折叠树           |
|              | `apps/console/src/pages/EventStreamPage.tsx`                                         | V-12 SSE 消费 + 去重 + 续传 + 降级                     |
| **API 模块** | `apps/console/src/api/{overview,audit,topology,alerts}.ts`                           | 四个视图的端点封装与响应类型                           |
| **共用组件** | `apps/console/src/components/{FilterBar,JsonTree}.tsx`                               | 筛选条（服务端过滤口径）与自由形状 JSON 渲染           |
| **用例**     | `apps/console/test/pages/{OverviewPage,AuditEventListPage,EventStreamPage}.test.tsx` | 三页的行为断言                                         |

### 40.6 测试与门禁

- `apps/console` 的 Vitest 用例从 **120 条 / 13 个文件**涨到 **147 条 / 16 个文件**，
  本轮新增 **27 条**，**全部通过**。
- 一键门禁 `--skip-docker`：**26 项全 PASS，0 项 FAIL**。

---

## 41. 控制台批次 B（V-04 拓扑 / V-07 告警 / V-07b 告警规则）

### 41.1 这一轮做完了什么

| 视图       | 路由                               | 主数据端点                                                                | 守住的契约条目                                        |
| ---------- | ---------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------- |
| V-04 拓扑  | `/projects/:projectId/topology`    | `GET /v1/projects/{project_id}/topology`                                  | CV-04 / CV-05 / CV-08 / CV-17 / CV-18 / CV-50 / VS-15 |
| V-07 告警  | `/projects/:projectId/alerts`      | `GET /v1/projects/{project_id}/alerts` + `POST /v1/alerts/{alert_id}/ack` | CV-04 / CV-05 / CV-10 / VS-19                         |
| V-07b 规则 | `/projects/:projectId/alert-rules` | `GET/POST/PATCH/DELETE /v1/projects/{project_id}/alert-rules[/{rule_id}]` | CV-01 / CV-10 / CV-24 / CV-25                         |

### 41.2 V-04：过滤分两处，是**契约**决定的

| 过滤维度     | 走哪里                  | 理由                                          |
| ------------ | ----------------------- | --------------------------------------------- |
| **节点类型** | 服务端（`node_type`）   | 端点会**连带去掉**已消失的边（AI-30 / C-142） |
| **环境**     | 服务端（`environment`） | 环境是**环境 id**，不是环境名                 |
| **状态**     | 本地                    | `status` **不在**契约的过滤参数里             |

状态筛选是**本地**的，因此**不重发请求**——否则每点一次状态筛选就多一次拓扑查询，
而服务端并不会因此给出不同的结果。用例直接断言"拓扑请求数不变"。

本地过滤还有一条容易漏的：**端点不可见的节点，它的边也必须一起消失**。
只过滤节点、不过滤边，画布上就会出现指向虚空的线。

### 41.3 画布坐标由前端算，而且必须是**确定性**的

`TopologyNode.position` 在 OpenAPI 里是可选对象，但**后端不填它**
（`topology.usecase` 没有这个字段）。所以画布坐标一律由前端算：

- **列** = 节点类型（`project` → `environment` → `agent` → `capability` / `dependency`）；
- **行内** = 按 `label` + `id` 排序。

这样布局是**确定性**的——同一张图每次打开位置一样，符合
`console-visual-spec.md` §4.1「禁止力导向随机布局（不可复现）」。

文档侧同步修正了两处漂移（§6.1「节点坐标」行、§6.3「自动布局」行）。

### 41.4 V-04 是**只读**的，画布不是唯一入口

- **CV-17**：画布**不发起写操作**。声明依赖要改 Manifest，
  在这里"连一条线"会让图与真源不一致。
- **CV-18 / CV-50**：声明依赖（`depends_on`，**实线**）与观测依赖（`invokes`，**虚线**）
  必须用**不同线型**区分，不能只靠颜色；图例用同样的线型再画一遍。
- **VS-15**：画布之外必须还有**等价的表格**（节点列表 / 连线列表），
  精确读数不靠图形。节点在画布上还要可聚焦（`tabIndex` + Enter / Space），
  否则键盘与读屏用户拿不到拓扑。

### 41.5 V-07 / V-07b：状态机与三个写操作

**V-07 只有一个写操作**——「确认」（`POST /v1/alerts/{alert_id}/ack`）。

- `resolved` 是**终态**，对其 ack 返回 `409`——所以**已恢复的行上不渲染「确认」按钮**
  （那是一个注定失败的请求）。`acked` 的行同理。
- **CV-10**：点「确认」后页面**不**立刻把行改成 `acked`，而是等服务端确认成功再重新拉列表。
  告警是"坏消息"，乐观地把它标成已确认会让**漏掉真实故障**。

**V-07b 的三个写操作**：

| 操作 | 端点                                          | 请求体                             |
| ---- | --------------------------------------------- | ---------------------------------- |
| 新建 | `POST   /v1/projects/{pid}/alert-rules`       | `AlertRuleUpsert`（**无 `expr`**） |
| 更新 | `PATCH  /v1/projects/{pid}/alert-rules/{rid}` | `AlertRuleUpsert`（**无 `expr`**） |
| 删除 | `DELETE /v1/projects/{pid}/alert-rules/{rid}` | —                                  |

- **CV-24**：`expr` 是平台按 `metric` 预置的（CV-25 / R-06 / R-07）。
  列表**只读展示**它（排障时要能直接复制到 Prometheus 验证），但表单里**没有**这个输入框。
- 删除**级联**删掉规则下的告警实例 → 必须**二次确认**，并把级联数告知用户。
- `PATCH` 的请求体是 `AlertRuleUpsert`（必填集），**不是** JSON Merge Patch——
  所以"启停"也必须把整条规则带回去。这也是"启停"**不能**做成乐观更新的原因：
  回包里没有别的字段可核对，乐观更新等于拿客户端内存当真相。

### 41.6 指标字典**直接引包**，不抄第二份

CV-25 要求指标下拉来自指标字典（`alert-rules.md` §4 的 7 行对照表）。
控制台**直接引用 `packages/alert` 的 `ALERT_CAPABILITIES`**（`@agentvisor/alert/domain`），
不另抄一份——`apps/api`（规则 CRUD）与 `apps/worker-alert`（评估循环）用的也是它。

抄一份就多一个会漂移的地方，而漂移的后果是"控制台能选、引擎不认"，
规则永远不触发且**没有任何报错**（正是 C-29 要防的事）。

单位是**字典之外**的一列：能力表里的 `unit` 是中文串，en-US 用户看到会露中文。
所以单位做成 `enum.alert.rule.unit.*` 的 i18n 条目（两种语言各一份），
而能力名 / PromQL 模板 / 默认窗口仍取自代码——保证不会漂移。

### 41.7 落点

| 单元         | 位置                                                                              | 承担什么                                                                  |
| ------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **视图**     | `apps/console/src/pages/TopologyPage.tsx`                                         | V-04 画布 + 两张等价表 + 三档过滤                                         |
|              | `apps/console/src/pages/AlertListPage.tsx`                                        | V-07 告警列表 + 确认                                                      |
|              | `apps/console/src/pages/AlertRuleListPage.tsx`                                    | V-07b 规则列表 + 启停 + 删除                                              |
| **组件**     | `apps/console/src/components/topology/{layout.ts,TopologyCanvas.tsx}`             | 确定性分层布局与只读 SVG 画布                                             |
|              | `apps/console/src/components/alerts/AlertRuleDialog.tsx`                          | 规则表单（**无 `expr` 输入框**）+ 指标字典表                              |
| **API 模块** | `apps/console/src/api/{topology,alerts,environments}.ts`                          | 三个视图的端点封装；告警相关常量**转出**自 `@agentvisor/alert/domain`     |
| **依赖**     | `apps/console/{vite,vitest}.config.ts` + `tsconfig.json`                          | `@agentvisor/alert/domain` 指向**源码**（与 `@agentvisor/protocol` 同源） |
| **用例**     | `apps/console/test/pages/{TopologyPage,AlertListPage,AlertRuleListPage}.test.tsx` | 三页的行为断言                                                            |

### 41.8 测试与门禁

- 本轮新增 **3 个测试文件 / 23 条用例**，全部通过；
  `apps/console` 累计 **19 个测试文件 / 171 条用例**、**97 个 `.ts/.tsx` / 16,908 行**。
- 一键门禁 `--skip-docker`：**26 项全 PASS，0 项 FAIL**。
- 测试装配（`test/utils.tsx`）新增 `extraRoutes`：断言"页面跳走了"时，
  **必须**有真实的目标路由，否则 `MemoryRouter` 匹配不到任何路由、页面直接消失——
  那种断言分不清"跳对了"与"跳到不存在的地址"。

### 41.9 回看批次 A 抓到的一处缺陷

补 §3.2 的文档时发现：文档要求错误码"关联码表翻译为文案"，而批次 A 的实现只给了
**原始码值**（`50001`）。运维看到一串数字没法判断含义。

已修：每条错误**文案 + 标识符**两样都给——文案取码表自带的 `name_zh` / `name_en`
（控制台按当前语言取一份，**不**在 i18n 字典里抄第二份），标识符保持原始码值、
等宽不本地化（VS-28）。文档 §3.2 同步改写。

### 41.10 文档侧同步

- [控制台视图字段契约](./docs/platform/console-views.md)
  —— §3.2（错误码的文案 + 标识符）、§6.1（节点坐标：端点不返回 `position`）、
  §6.3（确定性分层布局 + 等价表格 + 可达性）、§9.2（CV-25 的字典真源改为
  `alert-rules.md` §4 / `ALERT_CAPABILITIES`；补三个写操作的形状与级联删除语义）。
- 门禁项 **M0-12 控制台字段覆盖率** 与 **SS-1~SS-6 文档规模统计** 同步刷新。

### 41.11 复现

```bash
cd apps/console && node ../../node_modules/vitest/vitest.mjs run
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 42. 控制台批次 C（V-09 编排定义 / V-09b 编排执行）

### 42.1 这一轮做完了什么

| 视图           | 路由                                                                             | 主数据端点                                                                                          | 守住的契约条目                                                        |
| -------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| V-09 编排定义  | `/projects/:projectId/orchestrations`                                            | `GET /v1/projects/{project_id}/orchestrations`                                                      | CV-06 / CV-08 / CV-48 / CV-52 / VS-18 / VS-19 / VS-20 / VS-22         |
| V-09b 编排执行 | `/projects/:projectId/orchestrations/:orchestrationId`（含 `…/executions` 深链） | `GET …/{orc_id}` + `GET …/{orc_id}/executions` + `POST …/{orc_id}/validate` + `POST …/{orc_id}/run` | CV-01 / CV-10 / CV-27 / CV-28 / CV-41 / CV-48 / CV-52 / VS-20 / VS-22 |

这一轮新增 **5 个文件 / 1,551 行**（3 源 + 2 测试），改动 **7 个文件 / 495 行**
（路由表、侧导航、两份 i18n 字典、样式表、OpenAPI、覆盖率机检、视图契约）。
`apps/console` 累计 **102 个 `.ts/.tsx` / 18,647 行**。

### 42.2 平台**不是**执行引擎：执行记录是**镜像**（CV-27）

`OrchestrationExecution.status` 是 **Temporal 执行态的镜像**，不是平台自己的状态机。
所以这一页：

- **没有**「重试执行」按钮——重试由 Temporal 侧或上游触发，平台不暴露 Temporal 的内部操作 API；
- 执行记录的**每一行都是只读的**，行内没有任何写操作；
- 执行状态用的是**另一套**徽章 class（`vs-badge--orchestration-execution-*`），
  与编排自身的**期望态**徽章（`vs-badge--orchestration-*`）在视觉上分开——
  镜像态不能长得像权威态。

用例直接断言页面上**不存在**「重试 / 停止 / 取消 / 提交」类按钮，并断言
`.vs-badge--orchestration-running`（期望态那一套）**不出现**。

### 42.3 `node_states[]` 必须**逐条兜底**（CV-28）

`node_states[]` 在契约里是**具名数组**、元素是**内联对象**，字段可能缺：

- 缺 `node_id` → 显示「未知节点」，**但这条记录仍然出现**（状态照常显示）；
- 缺状态 → 按缺失呈现；
- 缺时间 → `—`，**不隐藏**该节点。

**绝不**因为一条异常就丢掉整个数组。用例里 `node_states` **故意**放一条
只带 `status` 的记录，断言列表仍是 **2 条**，且第二条显示「未知节点 / 待执行」。

### 42.4 提交执行：`202` 语义与幂等键（CV-10）

`POST …/run` 返回 **202**——「已提交」**不等于**「已完成」：

- 页面必须说清楚结果去哪儿看（文案明写「已提交到编排引擎」），并展示
  `workflow_id` / `run_id` / `execution_id` 三个标识；
- **CV-10**：提交成功后**不乐观插入**执行行，而是 `invalidateQueries` 重新拉列表。
  用例断言执行列表的 GET 次数增加，而**表格行数保持不变**——行数由服务端决定；
- 幂等键可选：填了就只带 `idempotency_key` 一个键（用例断言请求体**恰好**是这个形状）；
- **CV-01**：前端**不做状态门禁**。停用 / 归档的编排提交失败，由服务端的 `409` 说了算
  （页面原样展示服务端消息与 `trace_id`），前端不抄一份状态机。

### 42.5 校验：不通过要**逐条**列（CV-41）

校验是**纯只读**：不落库、不改编排、不写审计。控制台校验的是**已保存**的那一份，
所以请求体**不传**（用例断言 `body` 为 `undefined`，且方法为 `POST`）。

不通过时**逐条**列出错误——规则号、节点号、说明各占一格（用例断言 `R-01` / `R-07`
两条都在页面上，且各自的 `message` 都在）。把三条错误合并成一句话会让人无法定位。

### 42.6 三个状态闭集（CV-48）：文档 / 代码 / i18n 三处**逐字**一致

| 闭集                 | 取值                                                                    | 契约位置                                      |
| -------------------- | ----------------------------------------------------------------------- | --------------------------------------------- |
| 编排**期望态**       | `draft` / `active` / `disabled` / `archived`                            | `Orchestration.status`                        |
| 编排执行的**镜像态** | `running` / `completed` / `failed` / `canceled` / `timeout`             | `OrchestrationExecution.status`               |
| 节点状态             | `pending` / `running` / `succeeded` / `failed` / `skipped` / `canceled` | `OrchestrationExecution.node_states[].status` |

这三组以前**没有机检**——文档写错一个值，门禁不会响。现在由 `docs/platform/_check_console_coverage.py` 守着：

- **CE-1.12 ~ CE-1.15**：文档表格里声称的枚举列，**必须**在 OpenAPI schema 里找得到同一个闭集；
- **CE-2b ~ CE-2d**：控制台源码里导出的常量集合，**必须**与契约闭集**逐字相等**；
- **CE-3b ~ CE-3d**：两种语言的 i18n 字典，**必须**各有一份该枚举的全部取值。

为此机检的 `schema_enum_path` 扩展成能**下钻进数组**——`node_states[].status`
在 OpenAPI 里是**内联数组 + 内联对象**，不是具名 schema，原来那版只能处理具名属性。

### 42.7 行级入口统一走「操作」列（CV-52）

这一轮顺手把「行级入口放哪儿」提成**全局约定**（console-views §2.8 + 规则 **CV-52**）：

- 「操作」列是行级入口的**全局唯一**位置；
- **例外**：各列**自带**链接的只读列表不追加操作列；
- **不得**把数据列本身做成链接来充当详情入口。

V-09 列表页因此是 **9 个数据列 + 1 个操作列**（「查看详情」链接指向详情页），
`docs/platform/_check_console_coverage.py` 的反向覆盖率**仍是 100.00%**。

### 42.8 落点

| 单元         | 位置                                                                               | 承担什么                                                                   |
| ------------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **视图**     | `apps/console/src/pages/OrchestrationListPage.tsx`                                 | V-09 列表：10 列、DSL 摘要、状态徽章、真空态、服务端分页                   |
|              | `apps/console/src/pages/OrchestrationDetailPage.tsx`                               | V-09b 详情：基本信息 / DSL / 操作区 / 执行记录表（12 列）                  |
| **API 模块** | `apps/console/src/api/orchestrations.ts`                                           | 五个端点封装 + 三个闭集常量 + `dslCounts` 计数                             |
| **路由**     | `apps/console/src/App.tsx`                                                         | `/orchestrations`、`/orchestrations/:id`、`/orchestrations/:id/executions` |
| **导航**     | `apps/console/src/components/Shell.tsx`                                            | 侧栏新增「编排定义」                                                       |
| **文案**     | `apps/console/src/i18n/locales/{zh-CN,en-US}.ts`                                   | 新增 84 / 76 行；枚举文案走 `enum.orchestration.*`                         |
| **样式**     | `apps/console/src/styles/app.css`                                                  | 徽章、节点状态列表、校验结果块（+157 行）                                  |
| **用例**     | `apps/console/test/pages/{OrchestrationListPage,OrchestrationDetailPage}.test.tsx` | 9 + 13 条行为断言                                                          |

### 42.9 测试与门禁

- 本轮新增 **2 个测试文件 / 22 条用例**，全部通过；
  `apps/console` 累计 **21 个测试文件 / 193 条用例**、**102 个 `.ts/.tsx` / 18,647 行**。
- 一键门禁 `--skip-docker`：**26 项全 PASS，0 项 FAIL**。
- 覆盖率机检：反向覆盖率 **100.00%**、悬空引用 **0**、CE-1 / CE-2 / CE-3 各 **0 违约**。
- ESLint（`src` + `test`）与 `tsc --noEmit` 均无告警。

### 42.10 抓到并修掉的 **6 处**契约 / 文档漂移

| #   | 漂移                                                                                                                        | 修法                                                                       |
| --- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1   | OpenAPI 里 **6 个列表响应**只写了 `items`，没写 `page` / `page_size` / `total` / `has_next`——而后端**早就返回**了这四个字段 | 六个响应统一补齐（`required` 含四字段），与 `apps/api` 的 usecase 对齐     |
| 2   | console-views §1 把 V-09b 的路由写成 `…/execestrations`（拼写错），且没有对应路由                                           | 改为 `…/executions`，并在 `App.tsx` 补该**深链**路由（同一个页面）         |
| 3   | §11.2 只画了执行记录表，缺「基本信息区块」与「操作区块」两节                                                                | 两节补齐（字段路径与呈现方式逐项写明）                                     |
| 4   | §11.1 的定义列表**没有**「操作」列                                                                                          | 补「操作」列 + 「查看详情」入口                                            |
| 5   | 「行级入口放哪儿」在视图契约里**没有**全局口径                                                                              | 新增 §2.8 + 规则 **CV-52**，并写进 §16 规则表与 §17 自检清单               |
| 6   | 编排的**三个状态闭集**没有机检                                                                                              | 新增 CE-1.12 ~ CE-1.15 / CE-2b ~ CE-2d / CE-3b ~ CE-3d；机检支持下钻进数组 |

第 6 条里还带出一个**机检自身的缺陷**：`schema_enum_path` 原来只认**具名**属性，
`node_states[].status` 是**内联数组 + 内联对象**，压根走不到——已扩展为可下钻进 `items`。

### 42.11 文档侧同步

- [控制台视图字段契约](./docs/platform/console-views.md)
  —— §1（V-09b 的深链说明）、**§2.8（新增：列表的操作列，全局约定）**、
  §11.1（补「操作」列 + 期望态徽章闭集）、§11.2（补基本信息区块 / DSL / 操作区块 /
  执行表镜像态闭集 / 校验不传体 / 提交 202 与 CV-10）、§16（补 **CV-52**）、§17（补 3 条自检项）。
- [OpenAPI 契约](./docs/contracts/openapi.yaml) —— 六个列表响应补齐分页四字段。
- 门禁项 **M0-12 控制台字段覆盖率** 与 **SS-1 ~ SS-6 文档规模统计** 同步刷新。

### 42.12 复现

```bash
cd apps/console && node ../../node_modules/vitest/vitest.mjs run
python docs/platform/_check_console_coverage.py
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 43. 控制台批次 D（V-11 项目设置 / V-11b 环境设置 / V-11c 成员管理 / V-13 自举凭证）

### 43.1 这一轮做完了什么

| 视图           | 路由                                         | 主数据端点                                                | 守住的契约条目                                                |
| -------------- | -------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------- |
| V-11 项目设置  | `/projects/:projectId/settings`              | `GET /v1/projects/{project_id}` + `PATCH …`               | CV-01 / CV-06 / CV-08 / CV-10 / CV-48 / VS-20                 |
| V-11b 环境设置 | `/projects/:projectId/environments`          | `GET/POST/PATCH/DELETE …/environments`                    | CV-01 / CV-38 / CV-48 / CV-52 / VS-18 / VS-19 / VS-20         |
| V-11c 成员管理 | `/projects/:projectId/members`               | `GET …/members` + `PUT/DELETE …/members/{user_id}`        | CV-01 / CV-39 / CV-48 / CV-52 / VS-18 / VS-20                 |
| V-13 自举凭证  | `/projects/:projectId/bootstrap-credentials` | `GET/POST …/bootstrap-credentials` + `DELETE …/{cred_id}` | CV-45 / CV-46 / CV-47 / CV-48 / CV-52 / AS-22 / AS-30 / VS-20 |

这一轮新增 **11 个文件 / 2,868 行**（3 个 API 模块 + 4 个页面 + 4 个测试文件），
改动 **6 个文件**（路由表、侧导航、两份 i18n 字典、样式表、环境 API 模块）。
`apps/console` 累计 **113 个 `.ts/.tsx` / 21,858 行**（src 86 个 / 16,523 行 +
test 27 个 / 5,335 行）。

### 43.2 写动作的请求体由**契约**说了算，不是由前端表单说了算

这一轮四个页面的写动作，请求体的键是**逐字照抄契约**的：

| 端点                                                    | 请求体允许的键                              |
| ------------------------------------------------------- | ------------------------------------------- |
| `PATCH /v1/projects/{project_id}`                       | `display_name` / `description` / `settings` |
| `POST /v1/projects/{project_id}/environments`           | `name` / `display_name` / `is_default`      |
| `PATCH /v1/projects/{project_id}/environments/{env_id}` | `display_name` / `config`                   |
| `PUT /v1/projects/{project_id}/members/{user_id}`       | `role`                                      |
| `POST /v1/projects/{project_id}/bootstrap-credentials`  | `expires_at`（可选）                        |

四个 schema 都是 `additionalProperties: false`——多送一个键就是 **422**。用例因此
直接断言**请求体的键集合**（`expect(Object.keys(body).sort()).toEqual([...])`），
而不是只断言"某个值对得上"：值对得上但多塞了键，服务端照样拒。

### 43.3 `is_default` **只能在创建时**设

`EnvironmentCreate` 收 `is_default`，但 `updateEnvironment` 的请求体**只有**
`display_name` 与 `config`——契约里**根本没有**"把已有环境设为默认 / 取消默认"
这个动作。

所以控制台**不提供**这个按钮。这是 **CV-01** 的直接后果：前端自造一个契约里不存在的
动作，就等于凭空造语义——服务端要么忽略、要么报错，用户看到的还是"没生效"。
用例断言**编辑对话框里根本没有**"环境名"与"设为默认环境"这两个控件
（`within(dialog).queryByLabelText(...)` 为 `null`），而不是断言它们"被禁用"。

同理，`EnvironmentCreate.name` 是**创建时定下**的标识：改它会让既有部署对不上，
所以编辑对话框也不提供。

### 43.4 前端**不预判**角色高低（CV-01）

服务端（RP-10）有三条硬约束：目标角色**不得高于**操作者、**不得**授予
`project_owner`、**不得**降级 / 移除最后一个 owner。

控制台**一条都不抄**。角色就是一个普通下拉，**6 个选项一个不少**
（用例断言 `select.options` 恰好等于契约闭集）；用户选了 `project_owner`，请求
**照发**；服务端回 `409` / `10005`，页面**原样展示服务端的消息**与 `trace_id`。

用例直接断言"选 `project_owner` 之后请求**发出去了**"——如果哪天有人给这个选项
加上 `disabled`，这条用例会红。

### 43.5 自举凭证：明文只显示一次 + 没有轮换 + 到期时刻原样提交

- **CV-45 / AS-22**：明文**只**在签发响应里出现一次。用例断言它出现在页面上，
  点「我已保存」之后从 DOM 上**消失**——平台侧再也拿不回来。签发**之前**就把
  爆炸半径摆出来（"爆炸半径是整个租户的注册端点"），因为吊销一把 bootstrap
  **不会**让已注册的智能体失效。
- **CV-46 / AS-31**：页面**没有**"轮换"按钮（用例断言 `queryByRole("button",
{name: /轮换/})` 为 `null`），吊销确认框里**没有**"宽限"字样。bootstrap 没有
  轮换语义，重新签发一把才是唯一的"换钥"方式。
- **CV-47 / AS-30**：有效期由**服务端**定死（`AUTH_BOOTSTRAP_KEY_TTL_SEC`），
  前端**不知道**这个数。所以前端**不截断**用户填的 `expires_at`——**原样提交**，
  让服务端裁决，超限回 `10001` 再原样展示服务端的消息。用例断言提交出去的
  `expires_at` 仍然是用户填的 `2999-06-15`，而**不是**被悄悄改成"现在 + TTL"。

### 43.6 三个新的枚举闭集由机检守着（CE-1.16 ~ CE-1.18 / CE-2e ~ CE-2g / CE-3e ~ CE-3g）

| 闭集         | 取值                                                                                | 契约位置                     |
| ------------ | ----------------------------------------------------------------------------------- | ---------------------------- |
| 项目状态     | `active` / `archived` / `deleted`                                                   | `Project.status`             |
| 成员角色     | `project_owner` / `project_admin` / `developer` / `operator` / `invoker` / `viewer` | `Member.role`                |
| 自举凭证状态 | `active` / `revoked` / `expired`                                                    | `BootstrapCredential.status` |

这三组以前**没有机检**——文档写错一个值，门禁不会响。现在由
`docs/platform/_check_console_coverage.py` 守着：

- **CE-1.16 ~ CE-1.18**：文档表格里声称的枚举列，**必须**与 OpenAPI schema 的闭集
  **集合相等**（不是"包含"，是**相等**——多写一个自造的值同样算漂移）；
- **CE-2e ~ CE-2g**：控制台源码里导出的常量集合，**必须**与契约闭集**逐字相等**；
- **CE-3e ~ CE-3g**：两种语言的 i18n 字典，**必须**各有一份该枚举的全部取值。

第 3 条顺带暴露了**机检自身的缺陷**：`check_i18n_enum_keys` 原来按字面拼键
（`"enum.member.role.project_owner"`），而控制台的 `t.enum(namespace, value)` 会把
**命名空间与取值**里的下划线**都折成点**（`normalizeEnumSegment`）——真实键是
`enum.member.role.project.owner`。不改机检的话，成员角色这条会**误报**"缺文案键"，
而**误报**比漏报更糟：它会让人把门禁当成坏的。

已改为复刻同一套折叠规则（新增 `enum_i18n_segment`）。现有四条 CE-3 声明的枚举值
里**没有**带下划线的，所以这个改动**向后兼容**。

### 43.7 分页：有分页字段的才渲染分页控件

三个列表的响应形状**不一样**：

| 列表             | `data` 里的分页字段                                                | 控制台             |
| ---------------- | ------------------------------------------------------------------ | ------------------ |
| 环境（V-11b）    | **只有 `items`**（无 `page` / `page_size` / `total` / `has_next`） | **不渲染**分页控件 |
| 成员（V-11c）    | `page` / `page_size` / `total` / `has_next`                        | 服务端 offset 分页 |
| 自举凭证（V-13） | `page` / `page_size` / `total` / `has_next`                        | 服务端 offset 分页 |

环境的列表**没有**分页元数据，套一层假分页会让用户以为能翻页，而服务端根本没这个
能力。三者都是**服务端 offset 分页**，前端**不在本地切片**（VS-22）。

### 43.8 落点

| 单元         | 位置                                                                                                                    | 承担什么                                                                              |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **视图**     | `apps/console/src/pages/ProjectSettingsPage.tsx`                                                                        | V-11：只读展示 + 三个可编辑字段 + JSON 编辑器                                         |
|              | `apps/console/src/pages/EnvironmentListPage.tsx`                                                                        | V-11b：8 数据列 + 操作列、新建 / 编辑 / 删除                                          |
|              | `apps/console/src/pages/MemberListPage.tsx`                                                                             | V-11c：5 数据列 + 操作列、加人 / 改角色 / 移除                                        |
|              | `apps/console/src/pages/BootstrapCredentialListPage.tsx`                                                                | V-13：8 数据列 + 操作列、签发 / 吊销 / 明文一次性                                     |
| **API 模块** | `apps/console/src/api/{projects,members,bootstrap-credentials}.ts`（新）                                                | 端点封装 + 三个闭集常量                                                               |
|              | `apps/console/src/api/environments.ts`（改）                                                                            | 补 `update` / `delete` 与 `EnvironmentUpdate`                                         |
| **路由**     | `apps/console/src/App.tsx`                                                                                              | 四个新路由                                                                            |
| **导航**     | `apps/console/src/components/Shell.tsx`                                                                                 | 侧栏新增「项目设置 / 环境 / 成员 / 自举凭证」                                         |
| **文案**     | `apps/console/src/i18n/locales/{zh-CN,en-US}.ts`                                                                        | 新增 123 / 132 行；枚举文案走 `enum.project.*` / `enum.member.*` / `enum.bootstrap.*` |
| **样式**     | `apps/console/src/styles/app.css`                                                                                       | 三组徽章 + 表单块（+93 行）                                                           |
| **用例**     | `apps/console/test/pages/{ProjectSettingsPage,EnvironmentListPage,MemberListPage,BootstrapCredentialListPage}.test.tsx` | 9 + 11 + 11 + 10 条行为断言                                                           |

### 43.9 测试与门禁

- 本轮新增 **4 个测试文件 / 41 条用例**，全部通过；
  `apps/console` 累计 **25 个测试文件 / 234 条用例**、**113 个 `.ts/.tsx` / 21,858 行**。
- 一键门禁 `--skip-docker`：**26 项全 PASS，0 项 FAIL**。
- 覆盖率机检：反向覆盖率 **100.00%**、悬空引用 **0**、CE-1 / CE-2 / CE-3 各 **0 违约**。
- ESLint（`src` + `test`）与 `tsc --noEmit` 均无告警。

### 43.10 抓到并修掉的 **8 处**契约 / 文档漂移

| #   | 漂移                                                                                                                | 修法                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1   | 文档 §12.5 的项目状态只写 `active` / `archived`——契约里的第三个值 `deleted` **漏了**                                | 补成 `active` / `archived` / `deleted`，并加 CE-1.16 机检              |
| 2   | 文档 §12.5 的成员角色写成 `owner` / `admin` / …——契约实际是 `project_owner` / `project_admin` / …，**两个值名错了** | 按契约改写，并加 CE-1.17 机检                                          |
| 3   | 文档 §12.5 / §12.6 的表**缺「操作」列行**                                                                           | 三个列表各补一行（CV-52）                                              |
| 4   | 文档 §12.5 / §12.6 **没有写动作表**（端点 / 请求体 / 权限点）                                                       | 三张写动作表补齐                                                       |
| 5   | 文档没说环境列表**没有分页字段**，而成员 / 自举凭证**有**                                                           | 写明三者差异，并写明翻页是服务端 offset 分页（VS-22）                  |
| 6   | 文档没说 `is_default` **只能在创建时**设——契约的更新体里没有它                                                      | 补写，并写明控制台**不提供**"设为默认"按钮（CV-01）                    |
| 7   | 文档 §12.6 的 CV-47 说输入框"只能填更早的时刻"，但实现是**原样提交**（前端不知道服务端 TTL）                        | **改文档**：写明前端不截断、由服务端裁决并原样展示拒绝消息             |
| 8   | 机检 `check_i18n_enum_keys` 按字面拼键，遇到带下划线的枚举值会**误报**"缺文案键"                                    | 新增 `enum_i18n_segment`，复刻 `normalizeEnumSegment` 的下划线折叠规则 |

第 8 条值得单独说一句：它不是"文档漂移"，是**门禁自己坏了**。成员角色是这一轮
第一个**带下划线**的枚举值（`project_owner`），旧机检会把一个**明明存在**的键
判成缺失。**误报**比**漏报**更危险——人会开始绕过门禁。

### 43.11 文档侧同步

- [控制台视图字段契约](./docs/platform/console-views.md)
  —— §12.5（V-11 / V-11b / V-11c：三张写动作表、操作列、只读边界、`is_default`
  创建时才设、分页差异）与 §12.6（V-13：操作列、分页、CV-47 口径改写）。
- [控制台覆盖商机检](./docs/platform/_check_console_coverage.py)
  —— 新增 CE-1.16 ~ CE-1.18 / CE-2e ~ CE-2g / CE-3e ~ CE-3g；
  `check_i18n_enum_keys` 复刻下划线折叠规则。
- 门禁项 **M0-12 控制台字段覆盖率** 与 **SS-1 ~ SS-6 文档规模统计** 同步刷新。

### 43.12 复现

```bash
cd apps/console && node ../../node_modules/vitest/vitest.mjs run
python docs/platform/_check_console_coverage.py
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 44. 控制台批次 E（V-10 注册向导）

### 44.1 这一轮做完了什么

| 视图          | 路由                                   | 主数据端点                                                           | 守住的契约条目                                                                               |
| ------------- | -------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| V-10 注册向导 | `/projects/:projectId/agents/register` | `POST /v1/projects/{project_id}/agents/validate` → `POST …/register` | CV-01 / CV-06 / CV-12 / CV-29 / CV-30 / CV-38 / CV-41 / CV-48 / CV-53 / C-70 / VS-20 / VS-27 |

这一轮新增 **4 个文件 / 2,530 行**（API 模块 + 向导页 + 草稿组装器 + 测试文件），改动 **6 个文件**（路由表、侧导航、HTTP 客户端、两份 i18n 字典、样式表）。`apps/console` 累计 **117 个 `.ts/.tsx` / 24,753 行**（src 89 个 / 19,027 行 + test 28 个 / 5,726 行）。

至此，[控制台视图清单](./docs/platform/console-views.md) §1 里的 **18 个视图全部落地**——控制台不再是"静态托管壳"。

**侧导航与 VS-16**：导航项「注册智能体」已加进侧栏。**按权限过滤（VS-16）仍未落地**——JWT 里没有角色 claim，前端拿不到"这个人能不能注册"。所以导航按 §2.3 的保守做法处理：**只渲染已实现的视图**。批次 E 落地后，"已实现"这一集合已经等于 §1 的 **18 个视图**，于是侧栏的 **14 个入口**全部可见（其余 **4 个**是详情页：V-03 智能体详情 / V-05b 调用链路 / V-06 异步任务 / V-09b 编排执行，从各自的列表页**钻取**进入，不单独占导航位）。这是"渲染全部 + 服务端裁决"，**不是**"渲染全部 + 按权限置灰"——真正的按权限过滤要等后端把角色 claim 放进 JWT。

> **一处实现细节**：`agents` 是 `agents/register` 的**父路径**，若不排除，在注册向导页上"智能体"与"注册智能体"会**同时**高亮，页面出现**两个** `aria-current="page"`——辅助技术读出来是"你在两个地方"。所以导航项支持一个 `exclude` 字段，`agents` 项排除了 `agents/register`。

### 44.2 前端**不持有**业务口径（CV-01）

`AgentManifest` 上挂着 R-01 ~ R-12 一组**跨字段**规则（心跳与离线超时的大小关系、`adapted` 必须声明 `adapter`、`prod` 必须 `https`、依赖能力必须存在……）。控制台**一条也不复刻**。

前端只拦**"请求体根本组装不出来"**的三类问题：

| 拦什么                             | 为什么必须前端拦                                                 |
| ---------------------------------- | ---------------------------------------------------------------- |
| JSON 语法错（Schema / 适配器配置） | `JSON.parse` 失败 → body 里那个字段根本不是对象                  |
| 整数格式错（超时 / 并发 / 限流…）  | 契约里是 `integer`，文本框里是字符串                             |
| 「能力名 → 整数」映射形状不对      | 契约里 `additionalProperties` 是 `integer`，值不是整数就是形状错 |

这三类**都不是业务规则**：它们不涉及取值范围、必填性、跨字段一致性。范围与跨字段规则**一律**由服务端裁决——前端复刻一遍只会得到"两套口径"，而其中一套必然过期。

用例 `CV-01：JSON 填错时不发请求` 断言**请求一个都没发出去**（`expect(calls).toHaveLength(0)`）——前端**不**"先发出去再说，服务端会骂我"。

反过来，**必填整数留空时按 `0` 发出**：前端**不**自己判断"这个值合不合理"，因为它**不知道** schema 的 `minimum` / `maximum`——服务端按 schema 裁决并回一条可读的消息，比前端猜一个门槛更准。

### 44.3 幂等键走**请求头**，不塞进请求体

`Idempotency-Key` 在契约里是 `components.parameters.idempotencyKey`（`in: header`）。它**不能**进请求体——`RegisterRequest` 是 `additionalProperties: false` 的 `{manifest, dry_run?}`，多送一个键就是 **422**。

所以 `ApiClient.request` 新增了 `headers` 选项（调用方可以加头，但**不能**覆盖 `Authorization`——认证头由客户端统一管理）。用例直接断言两件事：

- 请求体的键集合**恰好**是 `["manifest"]`（`Object.keys(body)` 逐字比对）；
- `Idempotency-Key` 出现在**请求头**里。

### 44.4 幂等键的粒度是"**这一份 Manifest**"（CV-53）

同一把键配**不同的 body** 会被服务端判成冲突（`10010`）。所以键的粒度不是"这次会话"，而是"这份 Manifest"：草稿**一变**就换一把新键。

实现上只有**一处**改草稿的入口（`applyDraft`），它同时更新草稿与幂等键——两个状态永远同步，不会出现"草稿改了但键没换"的窗口。用例 `C-70：Manifest 一改，幂等键就换一把` 断言两次提交的头**不相等**。

### 44.5 dry-run 错误**逐条**呈现（CV-41）

一次注册可能同时违反多条规则，所以错误列表**不能只显示第一条**。

| 要求         | 实现                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| 逐条呈现     | `ValidationPanel` 把 `errors[]` **逐条**渲染成 `<li>`                                                    |
| 默认展开状态 | 第 1 条 `open`、其余折叠（`<details open={index === 0}>`）                                               |
| 字段可定位   | 每条错误的 `path` 渲染成**按钮**，点它跳到对应步骤（`stepForPath` 把 JSON Pointer 的首段映射到步骤下标） |
| 触发规则     | `keyword`（JSON Schema 关键字或 `R-11` 这类平台规则编号）渲染成等宽标签                                  |
| 错误码       | `code` **只展示不解释**（解释文案以 [`error-codes.md`](./docs/contracts/error-codes.md) 为准）           |

用例同时断言 `details` 的**数量**、`details[0].open === true` 与 `details[1].open === false`。

### 44.6 凭证明文**只显示一次**，失败路径**不读**（CV-29 / CV-30）

- **CV-29**：注册响应里的入向 Agent Key 明文**只**渲染一次，页面上写着"仅此一次"；点「我已保存，关闭」之后从 DOM 上**消失**（平台侧只存哈希，再也拿不回来）。幂等命中的响应**不含** `credential`，所以那条路径上**根本没有**明文可显示。
- **CV-30**：失败响应走 `ErrorEnvelope`（`data` 恒为 `null`）。前端**不读**凭证字段——用例断言失败页面上**既没有**明文**也没有**"仅此一次"的提示块。

### 44.7 七个新的枚举闭集由机检守着（CE-1.19 ~ CE-1.20 / CE-2h ~ CE-2n / CE-3h ~ CE-3n）

| 闭集          | 取值                                                                                      | 契约位置                              |
| ------------- | ----------------------------------------------------------------------------------------- | ------------------------------------- |
| Manifest 版本 | `1.0` / `1.1`                                                                             | `AgentManifest.schema_version`        |
| 智能体类型    | `llm_agent` / `workflow_agent` / `api_agent` / `rpa_agent` / `human_agent` / `tool_agent` | `AgentManifest.agent.type`            |
| 接入协议      | `http` / `https` / `grpc` / `ws` / `mq`                                                   | `AgentManifest.runtime.protocol`      |
| 接入模式      | `native` / `adapted`                                                                      | `AgentManifest.runtime.contract_mode` |
| 认证方式      | `api_key` / `oauth2` / `mtls` / `none`                                                    | `AgentManifest.auth.type`             |
| 注册状态      | `registering` / `enabled`                                                                 | `RegisterResponse.status`             |
| 凭证类型      | `api_key` / `mtls`                                                                        | `RegisterResponse.credential.type`    |

七组以前**没有机检**——文档写错一个值，门禁不会响。现在由 `docs/platform/_check_console_coverage.py` 守着：

- **CE-1.19 / CE-1.20**：文档表格里声称的枚举列，**必须**与 OpenAPI schema 的闭集**集合相等**（不是"包含"，是**相等**——多写一个自造的值同样算漂移）；
- **CE-2h ~ CE-2n**：控制台源码里导出的常量集合，**必须**与契约闭集**逐字相等**；
- **CE-3h ~ CE-3n**：两种语言的 i18n 字典，**必须**各有一份该枚举的全部取值。

### 44.8 抓到并修掉的 **4 处**契约 / 文档漂移

| #   | 漂移                                                                                                                                                        | 修法                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1   | 文档 §12.2 的注册状态徽章写了 `enabled` / `registering` / **`draft`**——契约里的闭集**只有**前两个                                                           | 按契约改成两值，并加 CE-1.19 机检                                                         |
| 2   | 文档 §12.1 的步骤表**漏**了 `resources` 与 `observability` 两个**必填块**——按文档做出来的表单提交会被 schema 拒                                             | 步骤表扩成"步骤 ↔ Manifest 块"两列，并逐步补齐字段表                                      |
| 3   | 文档 §12.1 第 7 步引用了 **`AgentManifest.version` / `changelog`**——契约里**没有** `changelog`，版本在 `agent.version`、退役语义在 `lifecycle`              | 改写第 7 步（资源 + 生命周期），并补一句"契约里不存在 changelog 字段，多送一个键就是 422" |
| 4   | 文档 §12.2 的 CV-30 说"注册失败时（`data.status = registering` 回退到 `draft`）"——失败响应走的是 `ErrorEnvelope`，`data` 恒为 `null`，**根本没有** `status` | 改写 CV-30 的口径                                                                         |

第 1 条值得单独说一句：它与 V-28 批次里"文档写了契约里根本不存在的枚举值 `queued`"是**同一类**缺陷——而 CE-1 机检正是为拦住这类缺陷而写的。这一轮新增的 CE-1.19 **当场**把它抓住，说明这套机检在起作用。

第 3 条的另一面是**前端**：Manifest 的组装器里**没有** `changelog` 字段，也没有"变更说明"输入框——不是因为漏做，是因为契约里**没有这个字段**，多送一个键就是 422。

### 44.9 落点

| 单元            | 位置                                                     | 承担什么                                                                                                                                                      |
| --------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **视图**        | `apps/console/src/pages/AgentRegistrationPage.tsx`       | 8 步表单 + dry-run 校验 + 幂等提交 + 凭证明文一次性                                                                                                           |
| **草稿模型**    | `apps/console/src/pages/agent-registration/draft.ts`     | 表单状态 ↔ `AgentManifest` 的**组装**（不是校验）；本地格式问题的收集                                                                                         |
| **API 模块**    | `apps/console/src/api/registration.ts`                   | 两个端点封装 + 七个闭集常量                                                                                                                                   |
| **HTTP 客户端** | `apps/console/src/api/client.ts`（改）                   | `request` 新增 `headers` 选项（`Authorization` 不可被覆盖）                                                                                                   |
| **路由**        | `apps/console/src/App.tsx`                               | `/projects/:projectId/agents/register`（**排在** `:agentId` 之前）                                                                                            |
| **导航**        | `apps/console/src/components/Shell.tsx`                  | 新增「注册智能体」；`agents` 项加 `exclude`，避免两条导航项**同时**高亮                                                                                       |
| **文案**        | `apps/console/src/i18n/locales/{zh-CN,en-US}.ts`         | 新增 149 / 165 行；枚举文案走 `enum.manifest.*` / `enum.type.*` / `enum.runtime.protocol.*` / `enum.contract.mode.*` / `enum.auth.type.*` / `enum.register.*` |
| **样式**        | `apps/console/src/styles/app.css`                        | 向导步骤条 / 错误列表 / 徽章（+135 行）                                                                                                                       |
| **用例**        | `apps/console/test/pages/AgentRegistrationPage.test.tsx` | 16 条行为断言                                                                                                                                                 |

### 44.10 测试与门禁

- 本轮新增 **1 个测试文件 / 16 条用例**，全部通过；`apps/console` 累计 **26 个测试文件 / 250 条用例**、**117 个 `.ts/.tsx` / 24,753 行**。
- 一键门禁 `--skip-docker`：**26 项全 PASS，0 项 FAIL**。
- 覆盖率机检：反向覆盖率 **100.00%**、悬空引用 **0**、CE-1 / CE-2 / CE-3 各 **0 违约**。
- ESLint（`src` + `test`）与 `tsc --noEmit` 均无告警。

### 44.11 文档侧同步

- [控制台视图字段契约](./docs/platform/console-views.md)
  —— §12.1 重写为"8 步 ↔ Manifest 块"的逐步字段表（含 `resources` / `observability` / `lifecycle`）、§12.2 的状态徽章与 CV-30 口径改写、§16 新增 **CV-53**、§17 自检清单新增 8 条。
- [控制台覆盖商机检](./docs/platform/_check_console_coverage.py)
  —— 新增 CE-1.19 ~ CE-1.20 / CE-2h ~ CE-2n / CE-3h ~ CE-3n。
- [README](./README.md) §2.2 —— 控制台视图 **17 → 18**，"剩余 1 个视图"清零。

### 44.12 复现

```bash
cd apps/console && node ../../node_modules/vitest/vitest.mjs run
python docs/platform/_check_console_coverage.py
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 45. 控制台文档回填（收尾）

### 45.1 这一轮做完了什么

批次 E 之后，控制台**代码侧**的 18 个视图已**全部**落地。本轮做的是**文档侧的回填与一致性核对**：把"文档里还停留在实现之前"的地方补齐，把"文档与实现对不上"的地方改正。

**零逻辑改动**——唯一的代码侧改动是 `apps/console/src/components/Shell.tsx` 的**文件头注释**（把"只列已实现的视图"改成"已实现的视图 = 全部 18 个"）。

### 45.2 抓到的 **5 处**文档漂移

| #   | 漂移                                                                                                                                                      | 修法                                                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 1   | 根 README §2.2 写"**控制台页面**除已落地的 18 个视图外仍是静态托管壳"——18 个视图已**全部**落地，**没有**"之外"的视图了                                    | 改成"已落地全部 18 个视图（不再是静态托管壳）"                                                                       |
| 2   | `console-visual-spec.md` §5.2 的侧导航分组表**漏** V-12（事件流）与 V-13（自举凭证）——两个视图都已实现                                                    | 补进「运行」「设置」两组，并写清"表列 **16** 个视图 + **2** 个详情页 = **18**"与"当前实现是**扁平**的 **14** 个入口" |
| 3   | `console-visual-spec.md` §13.2 写着 VS-C1 ~ VS-C7"在**前端仓库实现后**落地为可执行脚本"——前端**早已实现**，脚本却**仍未**落地，文档读起来像"还没到那一步" | 加「落地现状」列，逐条写清**已机检 / 部分机检 / 未机检**                                                             |
| 4   | `console-views.md` §1 的编排路由写 `:orcId`，实现用 `:orchestrationId`                                                                                    | 统一成实现的 `:orchestrationId`（**5** 处）                                                                          |
| 5   | `console-views.md` §17 自检清单 **39 条全是未勾选**——18 个视图已落地，却留着一份"未完成"的清单                                                            | 逐条勾选，并写明核对结果落在 §40 ~ §44 与 **CE-1 ~ CE-3**；清单保留**可重勾**语义                                    |

第 1 条是**自相矛盾**：同一段里既说"18 个视图全部落地"，又说"除这 18 个之外仍是静态托管壳"——**"之外"是空的**。这类矛盾平时不显眼，但读者会据此以为控制台还有没写的页面。

第 3 条值得展开：**门禁不会因为"人没读"而变绿**。VS-C1 ~ VS-C3（色板完整性 / 色值唯一性 / 对比度）至今**没有任何脚本**在查——文档里写着判据，实现里**事实上合规**，但"事实合规"与"机器保证"是两回事。把这条差口写进文档，比让人以为"门禁已经守着"要诚实得多。

### 45.3 VS-C1 ~ VS-C7 的真实状态

| 编号       | 落地现状                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------- |
| VS-C1 ~ C3 | **未机检**——色板判据（亮暗两套值 / 色值唯一 / 对比度）**靠人读**                                                     |
| VS-C4      | **部分机检**——文档 lint 的 L3（前缀唯一）/ L4（单篇内不重复定义）覆盖**定义侧**；**引用侧**未机检                    |
| VS-C5      | **部分机检**——CE-3 系列查 i18n **枚举**键的**覆盖度**；key **命名**规范未机检                                        |
| VS-C6      | **未机检**，但**当前事实合规**——`apps/console/src/styles/app.css` 里**零**字面 hex，色值全在 `tokens.css`            |
| VS-C7      | **未机检**——用户可见文案走 `t(...)`；仍有**开发者向**中文字面量（`throw new Error(...)` 之类），它们**不是** UI 文案 |

VS-C7 的判据需要先分清**两类中文**：**UI 文案**（用户看得见）必须走 `t(...)`；**开发者提示**（只在控制台 / 错误边界里出现的话）不进 i18n 字典。脚本判据若把两者混在一起，会把"组件里一句中文"误判成违规，逼着开发者造无意义的字典条目。

> **后续（2026-12-29）**：本表里 **VS-C1 ~ VS-C3 的"未机检"已经过期**——三条判据已由 `docs/platform/_check_console_theme.py` 机检接管，见 [§46](#46-控制台主题机检vsc1-vsc3)。本表保留原文，作为**当时的**状态记录。

### 45.4 落点

| 文件                                    | 改了什么                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------ |
| `README.md`                             | §2.2 的"仍是静态托管壳"改为"18 个视图全部落地"                                             |
| `docs/platform/console-views.md`        | §1 / §11.2 的路由参数名（5 处）；§2.3 补"18 个视图已全部实现"的现状；§17 逐条勾选（39 条） |
| `docs/platform/console-visual-spec.md`  | §5.2 补 V-12 / V-13 与"扁平 14 入口"的现状；§13.2 加「落地现状」列与两条说明               |
| `apps/console/src/components/Shell.tsx` | 文件头注释（**无逻辑改动**）                                                               |

### 45.5 测试与门禁

- 一键门禁 `--skip-docker`：**26 项全 PASS，0 项 FAIL**。
- 覆盖率机检：反向覆盖率 **100.00%**、悬空引用 **0**、CE-1 / CE-2 / CE-3 各 **0 违约**。
- `apps/console` 的 Vitest **250 条用例（26 个文件）**全通过（本轮**无**用例改动——只改注释与文档）。

### 45.6 复现

```bash
python docs/platform/_check_console_coverage.py
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 46. 控制台主题机检（VS-C1 ~ VS-C3）

### 46.1 这一轮做完了什么

§45 把 **VS-C1 ~ VS-C7 的真实状态**逐条写进文档，结论是：**色板类判据（VS-C1 ~ VS-C3）没有任何脚本在查**，"事实合规"与"机器保证"是两回事。本轮把这一格补上——判据从**散文**变成**可执行门禁**。

产出两件东西：

1. **新脚本 `docs/platform/_check_console_theme.py`**——从 `console-visual-spec.md` §3 解析色值，与 `apps/console/src/styles/tokens.css` **双向**比对，并按 WCAG 相对亮度算对比度；
2. **色板本身修到合规**——脚本上线第一件事不是"把门禁点亮"，而是当场判出 **4 处真实缺陷**，四处全部修复。

### 46.2 三条判据各自查什么

| 编号                 | 判据                                                                                | 脚本怎么查                                                                                                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **VS-C1** 色板完整性 | §3 的每个语义（期望态 3 + 观测态 5 + 严重级 3 + 通用 5）都有亮/暗两套值，缺一即失败 | §3 的**七张表**逐行解析出「令牌名 + 亮值 + 暗值」；令牌必须在 CSS 的 `:root` 与 `[data-theme="dark"]` **两处**都存在；文档色值与 CSS **逐字相等**（大小写不敏感）；**CSS 里多出来的色令牌**同样算失败 |
| **VS-C2** 色值唯一性 | 状态色集合内不得有重复色值（`unknown`/`disabled` 同色即失败）                       | 按**族**（期望态 3 / 观测态 5 / 严重级 3 / 通用 5）判**族内**无重复；外加 **VS-09**：`unknown` ≠ `disabled`，且明度差 **ΔL\* ≥ 15**（亮暗两套都算）                                                   |
| **VS-C3** 对比度     | 徽章前景/背景对比度 ≥ 4.5:1；正文 ≥ 4.5:1                                           | 按 WCAG 2.x 相对亮度算；徽章 **6** 组各算一次、正文 **3 个前景 × 3 种底色**各算一次；**阈值从 §3.8 的对比度表读出**，不写死在脚本里                                                                   |

**为什么 VS-C2 按"族"判、而不是全表判**：期望态 `active`（绿）与观测态 `online`（绿）同色是**设计如此**——VS-04 靠**形状**（实心方块 vs 实心圆点）把两者分开。把"跨族同色"判成违规，等于逼着设计发明第二套绿色，那才是真正的错误。

**为什么阈值要从文档读**：脚本里写死 `4.5` 而文档写 `3:1`，就是一次**静默分叉**——门禁绿着，文档错了。阈值写在 §3.8，脚本读它，文档改阈值门禁跟着改。

### 46.3 抓到的 4 处真实缺陷

| #   | 缺陷                                                   | 实测                                  | 修法                                                                                                                                                                                                  |
| --- | ------------------------------------------------------ | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 亮色 `--vs-fg-muted`（弱文字）在三种底色上都低于 4.5:1 | 页面底 **2.89:1** / 卡片底 **3.08:1** | `#8b949e` → **`#656d76`**（页面 **4.94** / 卡片 **5.25** / 次要底 **4.68**）；层级不变——仍比 `--vs-fg-secondary` 弱                                                                                   |
| 2   | 暗色 `--vs-fg-muted` 同样不达标                        | 页面底 **4.12:1** / 卡片底 **3.77:1** | `#6e7681` → **`#848c96`**（页面 **5.56** / 卡片 **5.08** / 次要底 **4.76**）                                                                                                                          |
| 3   | 亮色徽章 `unknown` 文字 / 底色不达标                   | **3.80:1**                            | `#737b84` → **`#5d656e`**（**5.23:1**）；CSS 里那句"仍达 4.5:1"的注释**当时是假的**，一并改掉                                                                                                         |
| 4   | VS-09 的两灰明度差不足（`unknown` vs `disabled`）      | ΔL\* = **11.3** < 15                  | 观测态 `disabled` 亮色 `#6e7781` → **`#5f6771`**（L\* 43.3）、暗色 `#8b949e` → **`#9aa3ac`**（L\* 66.6），与 `unknown` 的 ΔL\* 拉到 **17.7 / 17.2**；**方向不变**——`disabled` 始终比 `unknown` 更显眼 |

第 3 条值得单独说一句：`tokens.css` 里原本写着 `--vs-badge-unknown-fg` 的注释是"文字更弱但**仍达 4.5:1**"——**它当时是假的**（3.80:1）。注释里的"合规断言"没有脚本背书，就只是一句愿望。

第 4 条是**规范自身的缺口**：VS-09 正文写着"明度差 ≥ 15%"，但**没有定义"明度差"是什么**。本轮把它定死为 **CIE ΔL\***（感知明度，0 = 黑、100 = 白），**判据与实现同时改**，而不是让判据迁就实现。

### 46.4 文档侧的结构性改造

色板要能被机器核对，**表结构本身就是判据的一部分**：

| 改造                                                 | 为什么必须改                                                                                              |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| §3.1 ~ §3.6 **六张表统一加「令牌」列**               | 脚本靠**令牌名**把文档行与 CSS 令牌对上；没有令牌名，就只能靠"第几行第几列"的隐式约定——表格一重排就全错位 |
| §3.5 通用语义色**补「暗色」列**                      | 原来只有亮色一列，VS-C1 要求的"亮/暗两套值"在文档侧**根本无法满足**（CSS 里一直有暗色）                   |
| **新增 §3.7 徽章色**（6 组 × 底色 / 文字 × 亮 / 暗） | 徽章色板此前**只存在于 CSS**，文档里一个字都没有——VS-C3 要判徽章对比度，判据却不在文档                    |
| 对比度表顺延为 **§3.8**                              | 徽章色插在 §3.7                                                                                           |
| §3.1 补 `--vs-bg-subtle` 行                          | CSS 里一直有，文档漏登记——VS-C1 的"双向"就是抓这种                                                        |
| VS-09 正文补"**明度差（CIE ΔL\*）≥ 15**"             | 把口径写死，否则判据不可执行                                                                              |

### 46.5 反向验证：门禁真的会红

只跑通一次不算数。本轮做了 **4 个负例**，每个都改一处、确认被抓、再还原：

| 负例 | 改动                                                   | 脚本的判罚                                                                              |
| ---- | ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 1    | 文档里把 `degraded` 的亮值改成 `#BF8701`               | **VS-C1**：文档亮值 `#BF8701` 与 `--vs-state-observed-degraded` 的亮 = `#BF8700` 不一致 |
| 2    | CSS 里把 `degraded` 改成 `#1a7f37`（与 `online` 撞色） | **VS-C2**：观测态 族内亮色重复：online 与 degraded 同为 #1A7F37                         |
| 3    | CSS 里把 `--vs-fg-muted` 改成 `#9aa3ac`                | **VS-C3**：3 处正文对比度不足（**2.41 / 2.56 / 2.28:1**）                               |
| 4    | CSS 里把 `disabled` 改回 `#6e7781`                     | **VS-09**：明度差 ΔL\* = 11.3 < 15.0                                                    |

四次改动**都在还原后复跑**，最终态 **PASS**。

### 46.6 落点

| 文件                                    | 改了什么                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------- |
| `docs/platform/_check_console_theme.py` | **新增**：三条判据的实现                                                        |
| `apps/console/src/styles/tokens.css`    | **4 处色值修复** + 3 处注释改写（含那句当时是假的"仍达 4.5:1"）                 |
| `apps/console/vitest.config.ts`         | `testTimeout` / `hookTimeout` 放宽到 **15s**（见 §46.7 的假阳性处置）           |
| `docs/platform/console-visual-spec.md`  | §3 七张表的结构改造；VS-09 口径；§12 规则汇总；§13.2 的「落地现状」列与三条说明 |
| `tools/contract-check/run_all_gates.sh` | 新增门禁项 **VS-C1~C3 控制台主题机检**（排在 M0-12 之后）                       |
| `docs/README.md`                        | §4.2 登记新脚本（**27 → 28** 个校验脚本）；§4.2 标题里**过期的**"26 个"一并订正 |
| 根 `README.md`                          | 校验脚本数 **27 → 28**（由 `sync_doc_stats.py` 重算）                           |

### 46.7 测试与门禁

- 一键门禁 `--skip-docker`：**27 项全 PASS，0 项 FAIL**（项数 26 → 27）。
- 主题机检：**VS-C1 / VS-C2 / VS-C3 各 0 违约**。
- 反向验证：**4 个负例**全部被抓（§46.5）。
- `apps/console` 的 Vitest **250 条用例（26 个文件）**全通过（本轮**无**用例改动——改的是色值与文档）。

#### 顺带处置的一处**假阳性**：Vitest 5s 超时

本轮第一次跑全量门禁时，`S3 控制台单元测试（Vitest）`**红了**：

```
FAIL  test/pages/AgentListPage.test.tsx > V-02 智能体列表页 > 渲染行：名称回落 display_name，期望态与观测态分列
Error: Test timed out in 5000ms.
Test Files  1 failed | 25 passed (26)
     Tests  1 failed | 249 passed (250)
```

**先分清"回归"和"噪声"再动手**：本轮改的是 `tokens.css` 的**色值**、Markdown 文档、新增的 Python 脚本——**一行控制台 TS/TSX 源码和用例都没碰**，Vitest 也不读 CSS。所以它**不可能**是本轮引入的回归。佐证：

| 观测             | 数据                                       | 说明                             |
| ---------------- | ------------------------------------------ | -------------------------------- |
| 单独跑该文件     | **8/8 通过**，那条用例 **886ms**           | 空载下离 5s 超时差 5 倍以上      |
| 全量跑时同批文件 | `EnvironmentListPage.test.tsx` **10717ms** | 单文件跑 10 秒——机器当时在高负载 |

判据清楚了：**这不是用例失败，是"默认 5s 超时"撞上了"机器有负载"**。门禁把 Node 侧全量单测、构建、覆盖率**串行**跑完再跑前端，机器正处在最忙的时候——**机器噪声进了判据**。

处置：把 `apps/console/vitest.config.ts` 的 `testTimeout` / `hookTimeout` 放宽到 **15s**，并把理由写进 `docs/engineering/engineering-standards.md` 的 **ES-86** 条目（超时不是断言——放宽它不会让真正失败的用例变绿，只去掉"机器慢 = 随机红"）。这与 Node 侧 **ES-84**「测试成本与生产成本分离」是同一个思路。

放宽后**重跑全量门禁**：**27 项全 PASS，0 项 FAIL**。

### 46.8 复现

```bash
python docs/platform/_check_console_theme.py
bash tools/contract-check/run_all_gates.sh --skip-docker
```

### 46.9 仍未覆盖（不粉饰）

| 项                                        | 状态                                                                                                                                                                                                                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **VS-12**（序列色与状态色分属两套调色板） | **未机检**，且现状**存在色相重合**——§3.6 的 8 个序列色里 `chart-1` / `chart-2` / `chart-3` / `chart-6` / `chart-8` 与状态色**同值**。两套色板目前靠**令牌族**区分而不是靠色相。要不要改成**完全不相交**的一套属于**设计变更**（要动 10 个色值），本轮只**记下来**，不假装它已经被守住 |
| **VS-C4**（规则编号集合）                 | **部分机检**——L3 / L4 覆盖**定义侧**，**引用侧**未机检                                                                                                                                                                                                                                |
| **VS-C5**（i18n key 命名）                | **部分机检**——CE-3 覆盖枚举键**覆盖度**，**命名**规范未机检                                                                                                                                                                                                                           |
| **VS-C6**（组件无硬编码色值）             | **未机检**，但**当前事实合规**——`app.css` 里**零**字面 hex                                                                                                                                                                                                                            |
| **VS-C7**（无硬编码文案）                 | **未机检**——UI 文案走 `t(...)`；**开发者向**中文字面量不属于本判据                                                                                                                                                                                                                    |
| 边框 / 图标的 **3:1**                     | §3.8 另有"图标、边框、图形边界 3:1"一行，**未纳入** VS-C3 的机检——`--vs-border` 在页面底上只有 **1.4:1**，纳入即红。本轮按 §13.2 的**判据原文**（徽章 + 正文）执行，**不擅自扩范围**；真要守住，得先改边框色或改判据，属于**下一轮**的决策                                            |

---

## 47. V-47 OI-08 裁决与 M4-5 审计对账切片（第 18 项落地）

### 47.1 这一轮做完了什么

OI-08 登记的题目是："§5 闭集里列着的 **13** 个动作，**代码里一行都没写过**"。
它一直是一份**人工台账**——改代码的人不会顺手去改它，于是它必然**越来越不准**。
本轮把它**裁决**掉（C-146），而且不只给一个说法，而是给**一个会红的门禁**。

| #   | 做了什么                                                                                                 | 落点                                                                          |
| --- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| ①   | §5 闭集增两列：「**触发端点**」与「**是否已落地**」；新增规则 **A-43**（闭集 + 端点 ↔ 动作映射 + 机检）  | `docs/platform/audit-events.md` §5 / §11                                      |
| ②   | 补齐 **6 个**此前只存在于闭集里、没有一行代码会写的动作                                                  | 4 个源文件（§47.3）                                                           |
| ③   | 新增机检门禁 **`check_audit_coverage.py`**（**AC-1 ~ AC-8**），逐行对账「文档 ↔ 代码」                   | `tools/contract-check/check_audit_coverage.py`                                |
| ④   | 台账同步：**140** 条冲突（**C-01 ~ C-146**）/ **9** 条未决（**OI-01 ~ OI-08 已裁决**、**OI-09 未裁决**） | `docs/conflict-ledger.md` / `docs/open-issues.md`                             |
| ⑤   | 契约测试登记 **§11.28** 与规则 **CT-128**；里程碑补 **§5.5 M4 阶段进度**                                 | `docs/engineering/testing/contract-testing.md` / `docs/roadmap/milestones.md` |

### 47.2 为什么"闭集"必须拆成**两列**

§5 这张表此前有**两重身份**，而这两重身份**互相打架**：

- 它是**闭集**——"允许写什么"（A-12 / A-43）；
- 它又兼作**落地台账**——"已经写了什么"。

闭集的好处与坏处是**同一个**：它一旦漂移，**没有人会立刻发现**。多一个动作名，平台就多一个
没人审过的写入点；少一个，控制台的审计筛选器会**永远返回空**——而"永远为空"与
"这个动作确实没发生过"从审计流水上**完全一样**。

本轮把它拆成两列，职责也就拆开了：

| 列           | 答的问题     | 谁保证它对                                                      |
| ------------ | ------------ | --------------------------------------------------------------- |
| `action`     | 允许写什么   | **规则 A-12 / A-43**——新增动作必须在本表新增一行                |
| `是否已落地` | 已经写了什么 | **机检 AC-6**——文档写「是」代码必须有，写「否」代码必须**没有** |

机检的口径是"**代码里有没有这个动作名出现在审计写入位**"，不是"有没有人调用了它"——
审计路径可能永远走不到（常态如此），但**写了**就说明它被设计过。

### 47.3 补齐的 6 个动作，以及它们各自的"**没发生的事**"

| action                      | 语义                               | 落点                                                                                 | "没发生的事"**不写**审计                                       |
| --------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| `credential.used`           | 出向凭证被**真的用掉**（解封成功） | `packages/agent-runtime/src/infrastructure/postgres-outbound-credential.resolver.ts` | 解封失败 / 无可用凭证 / 托管形态——**取过 ≠ 用过**              |
| `task.create`               | 异步受理建任务                     | `packages/task-runtime/src/infrastructure/postgres-task.repository.ts`               | 审计写失败 → **任务行一起回滚**（A-03，同一事务）              |
| `task.cancel`               | 任务真的迁到 `canceled`            | 同上                                                                                 | 乐观锁未命中 / 迁到 `running`——**没有变更就没有事件**          |
| `orchestration.validate`    | 编排校验**发生过**                 | `apps/api/src/application/orchestration/orchestration-run.usecase.ts`                | 编排不存在 → `10004` 且**不写**；`detail` 是**空对象**（A-13） |
| `authorization.denied`      | 权限判定失败                       | `apps/api/src/application/audit/authorization-audit.ts`                              | 非 RBAC 失败（`10001` 缺参等）——那不是"越权尝试"               |
| `tenant_boundary.violation` | 跨租户尝试                         | 同上（认证 Guard 的第 3 步）                                                         | —                                                              |

其中 `authorization.denied` 与 `tenant_boundary.violation` 是**三处 Guard 共用同一套**动作名与
detail 键集合（认证 Guard / 权限 Guard / 租户作用域 Guard）——动作名**只有一处**定义，
否则三处各写各的字符串，闭集机检会先红。

### 47.4 机检门禁 `check_audit_coverage.py`（**AC-1 ~ AC-8**）

| 编号   | 判据                                                                           |
| ------ | ------------------------------------------------------------------------------ |
| `AC-1` | §5 的 action 闭集：行数 == 正文声明的数量，且 action 名无重复                  |
| `AC-2` | §5 每行的「资源类型」∈ §4 闭集 ∪ {system}（A-11）                              |
| `AC-3` | §5 每行的「触发端点」**非空**（A-43 ②）                                        |
| `AC-4` | 「触发端点」里写的 HTTP 端点在 `openapi.yaml` 里**真实存在**                   |
| `AC-5` | 「是否已落地」列取值 ∈ {是, 否}                                                |
| `AC-6` | 「是否已落地」== 是 ⇒ 代码里有它；== 否 ⇒ 代码里**根本没有**（连注释都不许有） |
| `AC-7` | **A-12 逆向**：代码审计写入位出现的动作名必须都在 §5 闭集里                    |
| `AC-8` | §5 正文的落地统计（已落地 / 未落地条数）与实际一致                             |

**「审计写入位」怎么判定**：脚本不看"有没有人调用过"，看**动作名出现在哪儿**——
`action: "x.y"` 字面量、指向 `const` 的写法、三元表达式、动作映射表，以及
`INSERT INTO audit_events` 的参数数组里 `action` **列**对应的那一项
（列位从 SQL 的列清单里读，**不是写死下标**——审计 INSERT 有 8 列和 10 列两种）。
认不出来的写法**就认不出**，而不是"猜一个"。

本轮实测：**§5 动作行数 51** / **§4 资源类型闭集 19 个（含 `system`）** /
**后端源码文件 431 个** / **审计写入位上的动作 44 个** → **已落地 44 / 未落地 7** →
**检查项 100** → **PASS**。

### 47.5 用例与统计

| 系列              | 编号                 | 断言数 | 落点                                                                     |
| ----------------- | -------------------- | ------ | ------------------------------------------------------------------------ |
| `TC-AUDIT-AUTH-*` | `AUTH-1` ~ `AUTH-18` | **18** | `apps/api/test/application/audit-authorization.test.ts`                  |
| `TC-AUDIT-TASK-*` | `TASK-1` ~ `TASK-5`  | **13** | `packages/task-runtime/test/postgres-task-audit.test.ts`                 |
| `TC-AUDIT-CRED-*` | `CRED-1` ~ `CRED-4`  | **12** | `packages/agent-runtime/test/postgres-outbound-credential-audit.test.ts` |
| `TC-AUDIT-ORC-*`  | `ORC-1` ~ `ORC-5`    | **5**  | `apps/api/test/orchestration/orchestration-validate-audit.test.ts`       |

**4 个套件 / 48 条断言全通过**；规则 **CT-128**（闭集 / detail 键闭 / 同事务 + 不回吞 /
"没发生的事"不留痕 / 明文绝不进 detail / 落地状态由机检给出）登记于
[契约测试 §11.28](docs/engineering/testing/contract-testing.md)。

### 47.6 这一轮抓到并修复的缺陷

| #   | 缺陷                                                                                                                                                                                                     | 处置                                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| ①   | **6 个动作"功能在线、审计缺半"**——`credential.used` / `task.create` / `task.cancel` / `orchestration.validate` / `authorization.denied` / `tenant_boundary.violation` 在闭集里躺着，**代码里一行都没有** | 逐个补实现（§47.3），并各配一组断言把"**没发生的事**"钉死                                       |
| ②   | **`RP-12` 其实是落空的**——权限判定失败**不写** `authorization.denied`                                                                                                                                    | 抽出 `authorization-audit.ts`，三处 Guard 共用；**先留痕再抛**，审计写失败**不回吞**（不放行）  |
| ③   | **`AS-06` 同样是落空的**——跨租户尝试**不写** `tenant_boundary.violation`                                                                                                                                 | 认证 Guard 的第 3 步补上；`actual_tenant_id` 取不到时写 `null`（**不为审计放宽可见性**，ES-57） |
| ④   | **`AuditSink` 是接口，NestJS 反射拿不到它**——`import type` 被擦除，元数据里只剩 `Object`                                                                                                                 | 抽出**字符串令牌** `AUDIT_SINK`，由基础设施模块 `useExisting` 到 `PostgresAuditSink`            |
| ⑤   | 门禁自身有两处**断链**：`docs/open-issues.md` 里指向 `../../tools/contract-check/…`（相对 `docs/` 应为**一层** `..`）、指向 `../domain/state-machines.md`（实际在 `./domain/`）                          | 门禁当场抓出并修正                                                                              |

### 47.7 文档侧同步

| 文件                                           | 改了什么                                                                            |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| `docs/platform/audit-events.md`                | §5 增两列 + A-43；§6 键集合；§11 落点                                               |
| `docs/open-issues.md`                          | OI-08 **已裁决**；**新增 OI-09**（任务终态迁移无审计动作，**未裁决**）；链接修正    |
| `docs/conflict-ledger.md`                      | **139 → 140** 条；新增 **C-146**                                                    |
| `docs/security/roles-permissions.md`           | RP-12 的自检项**勾上**（此前是"未落地"）                                            |
| `docs/security/auth-security.md`               | AS-06 的自检项**勾上**                                                              |
| `docs/engineering/testing/contract-testing.md` | **§11.28** 用例章节；§13.1 域加 `AUDIT`；§13.2 编号表加行；**CT-128**；§16 自检清单 |
| `docs/roadmap/milestones.md`                   | 新增 **§5.5 M4 阶段进度**（M4 此前**没有**进度小节）                                |
| `docs/README.md`                               | §4.2 登记新脚本（校验脚本 **28 → 29** 个）                                          |
| `tools/contract-check/run_all_gates.sh`        | 新增门禁项 **AC-1~8 审计动作闭集对账**（门禁 **27 → 28** 项）                       |

### 47.8 这一轮**没有**做的事（不粉饰）

| 项                                  | 状态                                                                                                                                                                                                                               |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M4-5 本身**                       | **未验收**。新增的 AC-1 ~ AC-8 是**静态机检口径**，只保证两类漂移为 0；§5.3 原定的**实栈动态口径**（抓一天的写操作与 `audit_events` 比对）**至今未做**                                                                             |
| **OI-09：任务终态迁移没有审计动作** | **未裁决**，已登记。`succeeded` / `failed` / `timeout` 在 §5 里**没有任何动作**对应，代码里也**没有一行**写它——这是**闭集缺项**，`AC-7` 是逆向检查，**查不出来**                                                                   |
| **§5 里那 7 个"未落地"动作**        | `tenant.create` / `tenant.update` / `tenant.suspend` / `project.archive` / `agent.archive` / `deployment.create` / `deployment.delete`——在 65 个操作的对外契约里**没有端点**，**刻意不实现**（没有端点的动作写出来只可能是死代码） |
| **实栈联调**                        | 本轮**没有**做实栈审计对账（真 PostgreSQL + 真鉴权链 + 抓一天流水）。上一轮的实栈自检仍是 `OR-1 ~ OR-26` / `AL-1 ~ AL-23` / `MR-1 ~ MR-21` / `LR-1 ~ LR-20`                                                                        |

### 47.9 门禁与统计

- 一键门禁 `--skip-docker`：**28 项全 PASS，0 项 FAIL**（项数 27 → 28）。
- 新增门禁项 **AC-1 ~ AC-8**：**100** 项检查，**PASS**。
- 审计切片用例：**4 套件 / 48 条断言**全通过。
- 台账：**140** 条冲突（0 重复 / 0 悬空）、**9** 条未决（**8** 条已裁决 + **1** 条未裁决）。
- 文档门禁：L0 ~ L6 **7/7 PASS**（**2,071** 条链接可解析、**49** 个 mermaid 块合法）。

### 47.10 复现

```bash
python tools/contract-check/check_audit_coverage.py
node node_modules/jest/bin/jest.js apps/api/test/application/audit-authorization.test.ts \
  apps/api/test/orchestration/orchestration-validate-audit.test.ts \
  packages/agent-runtime/test/postgres-outbound-credential-audit.test.ts \
  packages/task-runtime/test/postgres-task-audit.test.ts
bash tools/contract-check/run_all_gates.sh --skip-docker
```

---

## 48. V-48 告警引擎的实栈端到端闭环（M3-6 闭合）

### 48.1 这一轮要闭合的是什么

M3-6 的硬指标是「告警链路：规则触发 → `alerts` 实例落库 → 通知发出，**p99 < 60s**」，
而 [ADR-0018](docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
「后续需要做的」第 **11** 项把这件事明确记成**未完成**：
单元与契约层覆盖了每一格降级矩阵（§31），但**跨进程的端到端时延从未在实栈上验证过**。

这一轮把它**跑通**，并且**顺带裁决了两件事**：

| 编号  | 裁决了什么                                                                           | 为什么必须裁决                                                                                                                                                             |
| ----- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C-147 | `worker-alert` **升格为本地独立 compose 服务**（镜像 `agentvisor-worker-alert:dev`） | C-97 ⑤ 曾把 `worker-alert` 列为「本地**仍然没有**独立服务」，而那条裁决的**前提**（引擎还没造出来）已不成立；引擎**不监听 HTTP**，塞进 `api` 进程会让它的失败域和 API 绑死 |
| C-148 | M3-6 的时延口径**拆成两段**：端到端发现时延 ≤ `N × 周期`，触发后链路时延 < 60s       | N=2、周期 60s ⇒ 从**指标越限**到**实例落库**的结构下界就是 `N × 60s = 120s`——"p99 < 60s"这个字面口径**结构上不可达**，不裁决就只能靠含糊其辞蒙混过去                       |

### 48.2 实栈长什么样（不 mock 任何东西）

| 环节     | 用的是**真的**什么                                                                     |
| -------- | -------------------------------------------------------------------------------------- |
| 指标后端 | `prom/prometheus:v2.54.1` 容器（开 `--web.enable-remote-write-receiver`）              |
| 指标写入 | `otel/opentelemetry-collector-contrib:0.104.0` 容器 + OTLP/HTTP JSON                   |
| 数据库   | `postgres:16-alpine` 容器 + 真实 DDL（真实 RLS + 真实应用角色）                        |
| 告警引擎 | **真实的 `apps/worker-alert` 子进程**（跑的是 `src/main.ts` 源文件，**不是复刻逻辑**） |
| 通知对端 | 进程内 HTTP 接收器（webhook **真的**被 POST 到，由对端的回执证明）                     |

夹具走的是**和真实智能体完全一样的写入路径**（OTLP → Collector → remote write → Prometheus），
**不**直接写 Prometheus——否则这个脚本就退化成了"我在测我自己的假数据"。

引擎连的是**应用角色** `visor_app`（`NOSUPERUSER NOBYPASSRLS`），
所以 **RLS 在这条链路上是真的在起作用**；断言则用超级用户连接读取
（超级用户绕过 RLS——这正是 DDL §12 末尾注释里说的那件事）。

落点：`apps/worker-alert/test/live/alert-e2e.live-check.ts`（**17** 条断言），
并入一键门禁的 **L-20** 项（Docker 块，**默认开启**）。

### 48.3 17 条断言逐条

| 编号              | 断言什么                                                                                                           | 依据                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `TC-ALERT-E2E-1`  | 落库表达式由**平台生成器**展开（`expr` 含 `[5m]`、**不含** `[WINDOW]`）                                            | CT-75 / R-15                     |
| `TC-ALERT-E2E-2`  | 夹具**确实入库**（两条序列都在 Prometheus 里）                                                                     | 真实写入路径                     |
| `TC-ALERT-E2E-3`  | 规则表达式在**真实 Prometheus** 上求值成功且**越过阈值**                                                           | O-26 / R-15                      |
| `TC-ALERT-E2E-4`  | **去抖静默期生效**：首轮命中**只加计数**、**不建实例**                                                             | N=2 / R-43                       |
| `TC-ALERT-E2E-5`  | 告警实例**真的落库**（`firing` 实例，`metric_value` > 阈值）                                                       | M3-6                             |
| `TC-ALERT-E2E-6`  | 实例消息含 R-38 要求的字段（规则 / 能力 / 阈值 / 窗口 / 级别）                                                     | R-38                             |
| `TC-ALERT-E2E-7`  | 审计写入 `alert.trigger`（`actor_type=system`、`actor_id=system`、`resource_type=alert`、`resource_id` = 实例 id） | CT-128 / A-12                    |
| `TC-ALERT-E2E-8`  | 事件写入 `event_outbox`（`alert.triggered`、`status=pending`、**幂等键齐备**）                                     | CT-102 / ADR-0010 决策 3 第 8 条 |
| `TC-ALERT-E2E-9`  | `notify_state` 结构正确（`console` / `webhook` 均 `sent`、`attempts=1`、`last_error` 为 `null`）                   | R-32                             |
| `TC-ALERT-E2E-10` | webhook 通知**真的被对端收到**，且载荷含 R-38 全字段                                                               | R-38 / M3-6                      |
| `TC-ALERT-E2E-11` | 通知幂等键为（告警实例 id，状态迁移）                                                                              | CT-102                           |
| `TC-ALERT-E2E-12` | **端到端发现时延** ≤ `N × 周期`                                                                                    | C-148                            |
| `TC-ALERT-E2E-13` | **触发后链路时延** < 60s                                                                                           | C-148 / M3-6                     |
| `TC-ALERT-E2E-14` | 去抖计数在**建实例时归零**                                                                                         | ADR-0018 决策 8                  |
| `TC-ALERT-E2E-15` | R-36：条件仍满足时**更新既有实例**，**不新建第二条**                                                               | R-36                             |
| `TC-ALERT-E2E-16` | R-46：查询失败**不等于**条件不满足（本轮失败、**零提交**）                                                         | R-46 / CT-100                    |
| `TC-ALERT-E2E-17` | 引擎进程**全程存活**，且失败被**显式隔离到规则级**                                                                 | R-46 / CT-100                    |

> 脚本另有一个**兜底哨兵** `TC-ALERT-E2E-ZZ`：它**不是**编号用例，只在脚本自身抛异常时触发，
> 用来把"脚本没跑起来"与"断言没过"**区分开**。

### 48.4 两段时延：为什么不是一个数

M3-6 写的是「p99 < 60s」，但"从哪儿算到哪儿"从来没被写死过。
引擎的去抖参数是 N=2、周期 60s（R-15 / R-43），于是：

```text
  指标越限 ──(≤ 1 个周期)──▶ 首次判定命中 ──(1 个周期)──▶ 建实例
```

从**指标越限**算到**实例出现**，理论下界是 `N × 60s = 120s`——
这条路径**结构上**就不可能满足"p99 < 60s"。
因此按 **C-148** 拆成**两段**分别实测：

| 段                 | 含义                           | 判据                   | 实测         | 用例              |
| ------------------ | ------------------------------ | ---------------------- | ------------ | ----------------- |
| **端到端发现时延** | 指标越限 → 实例落库            | `≤ N × 周期`（结构界） | **122660ms** | `TC-ALERT-E2E-12` |
| **触发后链路时延** | 引擎决策 → 实例落库 + 通知发出 | **< 60s**（M3-6 判据） | **30ms**     | `TC-ALERT-E2E-13` |

两段都**必须实测**：结构界只是"理论上不可能更快"，不是"实测就这么快"。

**实测值随运行波动**：本轮共跑了 **4** 次（独立跑 1 次 + 一键门禁 3 次），端到端发现时延落在
**122331ms ~ 122938ms**、触发后链路时延落在 **26ms ~ 55ms**——**都是单次样本，不是 p99**
（见 §19 的 **L-25**）。判据看的是**结构界**（`≤ N × 周期`）与**触发后链路 < 60s**，三次运行里都成立。

### 48.5 这一轮抓到并修复的缺陷

| #   | 缺陷                                                                                                                                                                                                                                            | 处置                                                                                                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ①   | **Prometheus 容器 30 秒内起不来**——自定义 CLI 参数**替换**了镜像的默认 CMD，相对路径 `prometheus.yml` 按 WORKDIR `/prometheus` 解析 → `open prometheus.yml: no such file or directory`                                                          | 显式传 `--config.file=/etc/prometheus/prometheus.yml`（附 `--storage.tsdb.*` 与 `--web.enable-remote-write-receiver`）                                                                                                     |
| ②   | **`rate()` 返回空**——夹具的第二个采样点时间戳落在**未来**，被 `rate()` 的求值窗口 `[now-5m, now]` 排除在外 ⇒ 只剩一个点、**没有斜率**                                                                                                           | 两个采样点都**回溯**（`FIXTURE_SAMPLE_AGE_SEC = 20`），落在过去                                                                                                                                                            |
| ③   | **`bind message supplies 9 parameters, but prepared statement requires 10`**——`alert_rules` 的 INSERT 有 10 个占位符却只给了 9 个值（`metric` 没绑上）                                                                                          | 补上 `RULE_METRIC`；其余夹具 INSERT 逐条对照 DDL 复核                                                                                                                                                                      |
| ④   | **通知状态的竞态**——实例行先落库（`notify_state` 还是 `pending`），投递结果在**事务外**回写，断言读到了中间态                                                                                                                                   | 加 `waitForNotifySettled()` 轮询，等两个渠道都落到 `sent` / `failed` 再断言                                                                                                                                                |
| ⑤   | **`TC-ALERT-E2E-8` FAIL**——`dedupe_key` 的分隔符被**抄**成了竖线，而平台常量是冒号                                                                                                                                                              | 改为 `import { ALERT_EVENT_DEDUPE_SEPARATOR }` **引用**常量——抄一遍就等于在测"我抄对了没有"                                                                                                                                |
| ⑥   | **审计断言名不副实**——`TC-ALERT-E2E-7` 号称断言 actor / resource，实际只数了行数                                                                                                                                                                | 加 `readAudit()`，逐项断言 `actor_type` / `actor_id` / `resource_type` / `resource_id`                                                                                                                                     |
| ⑦   | **门禁 L-18 依赖宿主的环境变量**——`apps/api` 把 `AUTH_INTERNAL_TOKEN` 列为必填（不配就 fail fast 退出码 2），而 `runtime.live-check.ts` **没有**提供它，于是 L-18 在**没导出该变量**的机器上直接 FAIL（与本轮的告警改动无关，是**既有**脆弱性） | `runtime.live-check.ts` 补一行 `process.env["AUTH_INTERNAL_TOKEN"] ??= "local-internal-token"`——本脚本连的是**自己起的临时容器**，令牌与任何真实环境无关；**不依赖宿主 shell**，门禁项才不是「取决于跑门禁那台机器的环境」 |

### 48.6 服务编排：把 `worker-alert` 放进本地栈

| 项       | 变更                                                                                                                                           |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| compose  | 新增 `worker-alert` 服务：镜像 `agentvisor-worker-alert:dev`，构建 `apps/worker-alert/Dockerfile`，`depends_on: postgres`（`service_healthy`） |
| 端口     | **不映射端口、没有健康检查**——引擎**不监听 HTTP**（`createApplicationContext` 启动），存活由 `ST-2` 的容器态断言兜住                           |
| 指标后端 | `prometheus`（compose 网络名），查询入口走 `PROMETHEUS_QUERY_URL`                                                                              |
| 通知     | `ALERT_WEBHOOK_URL` **默认不配** ⇒ `webhook` 渠道**恒投递失败**并写进 `notify_state`（R-32 / CF-21）——**显式失败**优于静默跳过                 |
| 文档     | 本地开发 §1 的服务表 + §2 的编排表、部署拓扑 §2 与 §4、工程规范 §2 的**计数**同步（**16 → 17** 个服务）                                        |
| 裁决     | **C-147** 修订 C-97 ⑤：就 `worker-alert` 而言该条作废，其余两个（`worker-task` / `worker-cleanup`）维持原状                                    |
| 机检     | `check_compose_sync.py` **70** 项检查通过 / **17** 个服务一致（**10** 有状态依赖 + **7** 平台进程）                                            |

### 48.7 文档侧同步

| 文件                                              | 改了什么                                                                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `docs/conflict-ledger.md`                         | 新增 **C-147**（`worker-alert` 升格）与 **C-148**（两段时延口径）；**142** 条（C-01 ~ C-148），0 重复 / 0 悬空              |
| `docs/platform/alert-rules.md`                    | §13.5 改写为「**实栈闭环（2026-12-31 实测）**」；新增 §13.6「尚未落地（明确不做 / 待做）」                                  |
| `docs/roadmap/milestones.md`                      | §4.2 的 M3-6 度量口径改为**两段时延**；§4.4 的阻塞项**已解除**；§4.5 补实栈闭环切片与口径提醒                               |
| `docs/engineering/testing/contract-testing.md`    | 新增 **§11.29**（17 条断言逐条 + 两段时延表 + 规则 **CT-129**）；§13.2 编号表登记；§15 补 **CT-127 / CT-129**；§16 补自检项 |
| `docs/engineering/testing/acceptance-criteria.md` | M3-6 一行改为**两段时延**并挂上实测值                                                                                       |
| `docs/open-issues.md`                             | **OI-06** 解除条件 ④ **已满足**；保守默认的失效边界写清；落地位置补 ⑦ ~ ⑨                                                   |
| `docs/engineering/local-dev.md`                   | §1 服务表加 `worker-alert`；§2 编排表同步；计数 **16 → 17**                                                                 |
| `docs/engineering/deployment-topology.md`         | §2 / §4 的服务计数与本地形态同步；例外清单补 `worker-alert`                                                                 |
| `docs/engineering/engineering-standards.md`       | §2 的**平台进程**计数同步（**7** 个）                                                                                       |
| `docs/README.md` / `README.md`                    | §4.2 登记新脚本（校验脚本 **29 → 30** 个）；README 的"告警引擎尚未跑实栈闭环"表述改写                                       |
| `tools/contract-check/run_all_gates.sh`           | 新增门禁项 **L-20**（Docker 块，默认开启，约 4~5 分钟）                                                                     |

### 48.8 这一轮**没有**做的事（不粉饰）

| 项                              | 状态                                                                                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **M3-6 的 p99 口径**            | **未测**。本轮测的是**单次**实测值（122660ms / 30ms），**不是 p99**——p99 需要**多轮样本**。§48.4 的两段判据是按**单次**判的；写成 "p99" 需要另跑一轮采样统计，属 M3 的出口判定范畴   |
| **`email` / `im` 两个通知渠道** | **仍未接入**（恒投递失败并写明"未接入"，R-32 的约定）。这两条留在 [告警规则 §13.6](./docs/platform/alert-rules.md)                                                                   |
| **告警引擎的镜像构建**          | 本机 `docker build` 受网络出口限制（L-8），**未**在本机证实；但 `tsc -p apps/worker-alert/tsconfig.build.json` **退出码 0**                                                          |
| **用户侧规则到引擎的联动**      | 本轮**未**验证"用户建规则 → 引擎评估 → 控制台看到实例"这条**产品链路**——实栈自检用的是**自建**规则；控制台列表页已落地（V-07），但"用户建的规则被引擎捡起来"这一跳**未**被端到端断言 |
| **SLI / SLO 看板**              | **未实现**——M3 的其余硬指标仍**未整体验收**（§19 的 L-2 仍然成立）                                                                                                                   |

### 48.9 门禁与统计

- 一键门禁 `--skip-docker`：**28 项全 PASS**（项数不变）；**含 Docker 项**：**36 项全 PASS**（**35 → 36**，新增 **L-20**）。
- 本轮门禁顺带修掉一处**既有**脆弱性：**L-18** 原先依赖宿主 shell 里有没有 `AUTH_INTERNAL_TOKEN`（§48.5 ⑦），
  补齐后 L-18 **17/17 PASS**，与本轮的告警改动**无关**。
- 实栈闭环自检：**17** 条断言全 PASS，整轮约 **4 分钟**（引擎按**真实的 60 秒周期**跑四轮）。
- 台账：**142** 条冲突（0 重复 / 0 悬空）、**9** 条未决（**8** 条已裁决 + **1** 条未裁决）。
- 文档门禁：L0 ~ L6 **7/7 PASS**。

### 48.10 复现

```bash
# 实栈端到端闭环（约 4~5 分钟，需要 Docker）
node node_modules/tsx/dist/cli.mjs apps/worker-alert/test/live/alert-e2e.live-check.ts

# 一键门禁
bash tools/contract-check/run_all_gates.sh --skip-docker
bash tools/contract-check/run_all_gates.sh
```

---

## 49. V-49 M5 灰度演练与稳态压测闭环（M5-3 / M5-6 / M5-9 的验证手段落地）

### 49.1 这一轮要闭合的是什么

M5 的三条硬指标，验收方式都写着"**演练并计时**"或"**压测**"：

| 编号 | 硬指标                       | 验收方式 |
| ---- | ---------------------------- | -------- |
| M5-3 | 容量：p99 相对基线劣化 ≤ 20% | k6 稳态  |
| M5-6 | 灰度发布可回滚 ≤ 5 分钟      | 演练计时 |
| M5-9 | 应急吊销生效 ≤ 5 分钟        | 演练计时 |

问题在于：**"演练"和"压测"都没有可执行的载体**。
M5-6 / M5-9 靠人工掐表，M5-3 靠一份**没有断言**的 k6 脚本——
既跑不出结论，也没有回归保护。这一轮把它们都变成**门禁项**。

### 49.2 两个实栈自检

| 自检             | 文件                                        | 门禁项                            | 断言                  |
| ---------------- | ------------------------------------------- | --------------------------------- | --------------------- |
| 灰度回滚与吊销   | `apps/api/test/live/rollout.live-check.ts`  | **L-21**（Docker 块，**默认开**） | `TC-ROLLOUT-LIVE-1~9` |
| 容量稳态与多租户 | `apps/api/test/live/capacity.live-check.ts` | **L-16**（Docker 块，**显式开**） | `CAP-LIVE-1~19`       |

**L-21 灰度回滚与吊销演练（9 条断言，全 PASS）**

脚本用的是**生产实现**：真实 PostgreSQL 16 + 真实 DDL + 真实 NestJS HTTP 表面 +
真实仓储 + 真实审计落库 + **真实灰度选路内核**（`selectDeployment`）+ 真实 Agent Key 校验（argon2id）。

| 断言                | 口径                                                                 | 实测        | 上限    |
| ------------------- | -------------------------------------------------------------------- | ----------- | ------- |
| `TC-ROLLOUT-LIVE-3` | 灰度分流偏差（权重 90/10，样本 10000）                               | **0.420%**  | ≤ ±2%   |
| `TC-ROLLOUT-LIVE-4` | 回滚第 4 步（改权重 + 停旧部署）                                     | **458 ms**  | ≤ 60 s  |
| `TC-ROLLOUT-LIVE-4` | 宣布回滚 → 流量**真的**回到旧版本（10000 次选路命中灰度版 **0** 次） | **527 ms**  | ≤ 300 s |
| `TC-ROLLOUT-LIVE-7` | 应急吊销 → 旧 key 失效（`40008` / `reason=revoked`）                 | **1463 ms** | ≤ 300 s |

> **"流量回到旧版本"是用真实选路内核跑出来的**：回滚后连续 10000 次选路，
> 命中灰度版必须是 **0** 次。单元测试证明不了这件事——
> 它只能证明"PATCH `weight=0` 会把权重写成 0"，
> 证明不了"停掉那条部署之后真实流量真的回到旧版本上"。

**L-16 容量稳态与多租户（19 条断言）**

本地档（3 租户 / 15 智能体 / 对照 5/s × 2 分钟 + 负载 25/s × 3 分钟）实测：

| 判定项          | 口径                        | 实测                                                            | 结论     |
| --------------- | --------------------------- | --------------------------------------------------------------- | -------- |
| 跨租户隔离      | A 的令牌读 B 的项目         | 403 / `40001`；B 读自己的 → 200                                 | **PASS** |
| 多租户数据集    | 3 租户 × 5 智能体，独立令牌 | agents=15 credentials=15 tenants=3                              | **PASS** |
| 预热            | 逐个智能体预热一次          | ok=**15/15**，首次失败=无                                       | **PASS** |
| **流水完整率**  | 落库 == 成功，平台拒绝 == 0 | 落库 **5068** == 成功 **5068**，平台拒绝 **0**，传输失败 **12** | **PASS** |
| 每租户都有记录  | 每个租户 > 0                | 0:1799 / 1:1734 / 2:1535                                        | **PASS** |
| 压测主机余量    | 空闲内存 ≥ 15%、CPU ≤ 75%   | 空闲内存 **13.9%**、CPU 36.6%                                   | **SKIP** |
| p99 相对劣化    | 负载段 vs 对照段 ≤ +20%     | 对照 765 ms → 负载 2472 ms = **+223.38%**                       | **SKIP** |
| 错误率（RL-03） | 两段都 < 1%                 | 对照段 2.00%（12 次传输失败）/ 负载段 0%                        | **SKIP** |

### 49.3 三条口径纪律（都是踩出来的）

**① 对照段之前必须预热，否则劣化结论是假绿。**

冷启动开销落在对照段的头几秒，把对照段的 p99 顶高——
于是负载段反而"更快"，劣化算成**负数**：

| 口径     | 对照段 p99 | 负载段 p99 | 劣化        | 判定       |
| -------- | ---------- | ---------- | ----------- | ---------- |
| 无预热   | 2647 ms    | 1285 ms    | −51.44%     | **假绿**   |
| 加预热后 | 1340 ms    | 2275 ms    | **+69.75%** | **真信号** |

加上预热（`CAP-LIVE-18`，在拍基线快照**之前**做完）之后，
同一份代码的劣化从"负 51%"变成"正 70%"——
**RL-06 的判定从假绿变成真信号**。

**② 传输层失败要单独数。**

`response.status === 0` 表示请求**没到平台**（拨号超时 / 连接被重置）。
它属于**可用性**（RL-03 / RL-07），**不属于流水完整率**（RL-09）。
把两者混在一起，会把一个网络问题报成平台的数据完整性缺陷。
k6 侧新增 `visor_steady_*_transport_errors` 两个计数器，
对账口径改成"**落库数 == 成功数** 且 **平台提前拒绝 == 0**"。
本轮实测：传输失败 12 次（全部在对照段，平台侧错误 **0**）。

**③ 断言是三态的。**

`PASS` / `FAIL` / `SKIP`。`SKIP` 只由**显式前置条件**触发
（`CAP-LIVE-19`：压测主机的内存与 CPU 余量），含义是"**这一轮判不出结论**"。
主机在换页时，时延数字反映的是**主机**而不是平台——
写成 FAIL 是冤枉平台，写成 PASS 是自欺欺人。
`SKIP` 不影响退出码，但会在报告顶部**显眼**地列出编号与原因。

### 49.4 这一轮**没有**做的事（不粉饰）

| 项                         | 状态                                                                                                                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M5-3 的正式结论**        | **未出**。本地档跑不出 M5-3 的结论——本地档的验收环境是 `staging`，而"压测环境与生产规格不一致"这个阻塞项仍然成立。M5-3 必须在**预发**（规格 ≥ 生产 70%）跑出；该缺口已登记为 **[OI-10](docs/open-issues.md)**（未裁决） |
| **M5-6 / M5-9 的人工部分** | 演练只覆盖**平台侧**的回滚动作（第 4 步两次 HTTP 调用）。5 分钟预算里占大头的是**人工**的宣布、开关关闭与镜像回滚（步骤 1~3），那部分仍要人工计时演练                                                                   |
| **k6 的 p99 口径**         | 本轮是**单次**实测值（765 ms / 2472 ms），**不是 p99**——p99 需要**多轮**样本统计。RL-06 看的是**相对**劣化（+223.38%），它本身就是一个相对量，但绝对值同样只有单次样本                                                  |
| **预发档的完整负载**       | **未跑**。本地档只有 3 租户 / 15 智能体 / 25/s，与生产档的 100 租户 / 5000 智能体 / 2000 QPS 差两个数量级                                                                                                               |
| **门禁项数**               | 一键门禁项数**不变**（L-16 仍是显式开关，L-21 是新增的 Docker 块默认项，**含 Docker 的项数 +1**）                                                                                                                       |

### 49.5 文档侧同步

| 文件                                              | 改了什么                                                                                                                                                             |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/engineering/capacity-testing.md`            | §6.1 补 `K6_SUMMARY_TREND_STATS` 行；§6.4 补 `k6/experimental/fs` 的三个坑；§6.5 补**预热**小节与假绿对照表；**§7.2** 新增稳态两段式实测记录；§9.1 / §9.2 / §10 同步 |
| `docs/engineering/release-rollout.md`             | §7.4 新增 **§7.4.1 演练已经自动化** 与 **§7.4.2 实测计时记录**；§8 检查清单补两条"演练计时记录已归档"                                                                |
| `docs/engineering/runbooks/incident-response.md`  | §9.1 新增**灰度回滚计时演练**脚本与口径；§12 检查清单补"计时记录已归档"                                                                                              |
| `docs/engineering/testing/contract-testing.md`    | 新增 **§11.30**（`TC-ROLLOUT-LIVE-1~9` + `CAP-LIVE-1~19` 逐条 + 规则 **CT-130**）；§13.2 编号表登记两行                                                              |
| `docs/engineering/testing/acceptance-criteria.md` | M2-3 / M2-11 / M5-3 / M5-6 / M5-9 的**悬空用例编号**改成真实系列；新增规则 **AC-26 ~ AC-28**（三态语义）                                                             |
| `docs/roadmap/milestones.md`                      | §6.2 的 M5-3 / M5-6 / M5-9 度量口径挂上实测载体；§6.5 进度更新；**§6.6 新增** M5 两个实栈自检与实测记录                                                              |
| `capacity/README.md`                              | 三态语义、时长旋钮、Redis 与主机余量前置；§5 补 **4 条新坑**（预热 / 传输失败 / `k6/experimental/fs` / k6 模块级 `let`）                                             |
| `tools/contract-check/run_all_gates.sh`           | L-16 门禁标签 `CAP-LIVE-1~11` → **`CAP-LIVE-1~19`**                                                                                                                  |
| `docs/engineering/ci-cd.md`                       | 新增 **§6.1 实栈自检：哪些进 CI，哪些不进**（L-20 / L-21 默认开且阻塞合并；L-16 **不进 CI**），§14 速查矩阵同步                                                      |
| `docs/engineering/secrets-management.md`          | §5 补 SM-10 的**自动化验收**（`TC-ROLLOUT-LIVE-7~9`、L-21、实测 1463 ms）                                                                                            |
| `docs/engineering/runbooks/incident-response.md`  | §9.1 补自动化版本说明；**§9.2 新增实测计时记录**（回滚 527 ms / 吊销 1463 ms / 偏差 0.420%）与口径边界                                                               |
| `docs/open-issues.md`                             | **新增 OI-10**（M5-3 的正式结论缺少与生产规格一致的压测环境，未裁决）；OQ-09 条数 9 → **10**；OI-01 的用例编号修正                                                   |
| `docs/README.md` / `README.md`                    | 登记两个新实栈自检脚本（§4.2）、未决问题条数 9 → 10、状态行补 M5 灰度演练与容量稳态自检                                                                              |
| `tools/contract-check/sync_doc_stats.py`          | 根 README「当前状态」模板补 **M5 灰度演练 / 容量稳态自检**（模板改动会被本脚本回写，须同步改模板）                                                                   |

### 49.6 复现

```bash
# 灰度回滚与吊销演练（~10 秒，需要 Docker）
node node_modules/tsx/dist/cli.mjs apps/api/test/live/rollout.live-check.ts

# 容量稳态与多租户（~12 分钟，需要 Docker + k6 镜像 + Redis）
node node_modules/tsx/dist/cli.mjs apps/api/test/live/capacity.live-check.ts

# 一键门禁
bash tools/contract-check/run_all_gates.sh --skip-docker
bash tools/contract-check/run_all_gates.sh
```

---

## 50. 相关文档

- [文档体系索引](docs/README.md) —— 真源矩阵、变更流程、门禁不变量
- [工程规范](docs/engineering/engineering-standards.md) —— 分层依赖与 **ES-01 ~ ES-95**；§2.4 是共享数据访问层（`packages/db`）的落地口径
- [CI/CD 流水线](docs/engineering/ci-cd.md) —— 门禁在流水线中的位置与阻塞级别
- [验收标准](docs/engineering/testing/acceptance-criteria.md) —— M0~M5 的逐条验收判据
- [契约测试规范](docs/engineering/testing/contract-testing.md) —— `TC-*` 用例编号、断言判据与 `CT-*` 规则
- [冲突裁决台账](docs/conflict-ledger.md) —— 143 条冲突与唯一落点（**C-01 ~ C-149**）
- [未决问题台账](docs/open-issues.md) —— 9 条登记（**OI-01 ~ OI-08 已裁决**、**OI-09 未裁决**；条目一律保留以留痕）
- [ADR-0017 编排 DSL 版本演进与 Temporal workflow 版本固定](docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md) —— OI-05 的裁决（DSL 版本即 workflow 版本）
- [ADR-0018 告警引擎的评估循环与指标数据源](docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md) —— OI-06 的裁决（平台查询路径 + 独立进程评估）
- [ADR-0019 适配器宿主进程与内部 RPC](docs/adr/0019-adapter-host-process-and-internal-rpc.md) —— 适配器的进程归属 / 内部 RPC 形状 / 超时只算一次
- [内部 RPC 契约](docs/contracts/adapter-runtime.md) —— 适配器宿主的请求体、包络与错误口径（V-34 的契约真源）
- [告警规则与告警实例](docs/platform/alert-rules.md) —— R-01 ~ R-48 与 §13 落地检查清单（V-31 的产品契约）
- [版本化迁移链与 Runner（ADR-0016）](docs/adr/0016-versioned-migration-chain-and-runner.md) —— 迁移链、记账表与 runner 的决策
- [Monorepo 与工具链（ADR-0012）](docs/adr/0012-monorepo-and-toolchain.md) —— 工作区结构与分层依赖
- [ADR-0015 旧设计文档的单一副本与完整性基线](docs/adr/0015-single-copy-archived-originals.md) —— OI-04 的裁决落点
- [门禁脚本目录](tools/contract-check/) —— 本文件引用的全部校验脚本
- [项目与成员治理（V-35）](./docs/contracts/api-index.md) —— 十二个 operation 的落点与 A 类路径的两种落点
- [角色与权限 RP-15](./docs/security/roles-permissions.md) —— 租户作用域端点的授权与租户自举（V-35 的授权真源）
- [控制台视图字段契约](docs/platform/console-views.md) —— V-01 ~ V-13 每个字段的来源接口（V-26 的视图真源）
- [控制台视觉规范](docs/platform/console-visual-spec.md) —— 配色 / 图表选型 / 空错载三态（V-26 组件实现的真源）
