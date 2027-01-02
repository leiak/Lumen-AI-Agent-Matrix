# 验收标准

> AgentVisor **M0 ~ M5 六个里程碑的逐条验收清单**。每条给出**度量口径、执行方式、判据、证据形式与关联用例**，可由第三人独立执行并复现结论。

**真源状态**：本文档是**验收执行方式与判据**的唯一真源。**里程碑硬指标本身**（编号、口径、阈值）在 [里程碑](../../roadmap/milestones.md)；二者**逐条一一对应**，milestones 的每个 `M<x>-<n>` 在本文都有一条同名验收项，反之亦然。阶段划分见 [路线图](../../roadmap/roadmap.md)。

## 相关

- [里程碑](../../roadmap/milestones.md) —— M0~M5 硬指标的真源
- [路线图](../../roadmap/roadmap.md) —— 阶段 0~5 的范围与交付物
- [契约测试](./contract-testing.md) —— `TC-*` 用例的断言规则
- [测试策略](./test-strategy.md) —— 各层测试的边界与工具
- [CI/CD](../ci-cd.md) —— 门禁与流水线的执行位置
- [SLO 与观测](../observability-slo.md) —— SLI 查询语句
- [容量测试](../capacity-testing.md) —— k6 场景与性能红线
- [密钥管理](../secrets-management.md) —— M5-8 / M5-9 的验收依据
- [发布与灰度](../release-rollout.md) —— M5-6 / M5-7 的验收依据
- [冲突裁决台账](../../conflict-ledger.md) —— 验收所依赖的裁决

---

## 0. 验收通则

### 0.1 判定规则

| 结论        | 判据                                                                 |
| ----------- | -------------------------------------------------------------------- |
| **PASS**    | 全部子项满足，且证据可复现                                           |
| **FAIL**    | 任一子项不满足                                                       |
| **BLOCKED** | 前置里程碑未完成，或存在未解除的阻塞项（见 milestones 各节"阻塞项"） |

> **规则 AC-01**：**不允许口头确认**。任何一条验收项的结论必须附**可复现的执行记录**（命令 + 输出 + 时间戳 + 环境标识）。结论为 PASS 而无证据的，判定为 FAIL（RM-14）。

### 0.2 证据形式

| 证据类型     | 存放                                          | 保留期 |
| ------------ | --------------------------------------------- | ------ |
| 脚本输出     | CI 任务日志                                   | 90 天  |
| 压测报告     | 制品库（k6 JSON summary + HTML report）       | 180 天 |
| 演练计时     | 演练记录表（含操作人、时间戳、录像/文字记录） | 2 年   |
| 对账脚本输出 | 制品库                                        | 180 天 |
| 截图 / 录屏  | 制品库                                        | 90 天  |

### 0.3 执行环境

| 指标         | 要求                                              |
| ------------ | ------------------------------------------------- |
| staging 规格 | **≥ 生产的 70%**（M5-3 阻塞项）                   |
| PostgreSQL   | **16**（与生产同大版本，CI-25）                   |
| Temporal     | 每环境独立 namespace（M4-4 阻塞项）               |
| 数据         | 脱敏快照 + 合成租户数据，**不含**任何真实客户数据 |

### 0.4 验收入口

```bash
# M0 契约门禁（可在任意一台有 Python 3.11 + Docker 的机器上跑）
python docs/contracts/verify-contracts.py --samples
python docs/contracts/sync-openapi-schemas.py --check
python -m openapi_spec_validator docs/contracts/openapi.yaml
python docs/platform/_check_console_coverage.py
python docs/_lint_docs.py
```

> **规则 AC-02**：**M0 的门禁是永久性的**（MS-02）。M1~M5 的每次验收都必须**重跑** M0 全部命令，且结果必须为 PASS。

---

## 1. M0 —— 契约冻结与地基

| 编号      | 验收项                 | 度量口径                                                                                                  | 执行方式                                                                                                                   | 判据                                   | 关联用例             |
| --------- | ---------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------------------- |
| **M0-1**  | 错误码数量与唯一性     | `error-codes.yaml` 中 code ≥ 60，无重复 code、无同 const 双义                                             | `python docs/contracts/verify-contracts.py --samples`                                                                      | V1 = PASS；输出"全部 N 个码唯一"       | V1                   |
| **M0-2**  | code → HTTP 是函数     | 每个 code 唯一确定一个 HTTP 状态                                                                          | 同上                                                                                                                       | V2 = PASS                              | V2                   |
| **M0-3**  | 错误码双向交叉引用     | OpenAPI 引用的码 100% 在码表；码表的 HTTP 状态 100% 被 OpenAPI 覆盖                                       | 同上                                                                                                                       | V3a = PASS 且 V3b = PASS               | V3a / V3b / V3c      |
| **M0-4**  | Schema 规则码合法      | `agent-manifest.schema.json` 与 `orchestration.schema.json` 的 `x-platform-rules.error_code` 100% 在码表  | 同上                                                                                                                       | V4 = PASS                              | V4                   |
| **M0-5**  | 内嵌 schema 镜像零漂移 | `openapi.yaml` 的 `AgentManifest` / `OrchestrationDsl` 与独立真源**逐字段一致**                           | `python docs/contracts/sync-openapi-schemas.py --check`                                                                    | 退出码 0，输出"无漂移"                 | V5                   |
| **M0-6**  | OpenAPI 离线合法       | OpenAPI 3.1 通过校验器                                                                                    | `python -m openapi_spec_validator docs/contracts/openapi.yaml`                                                             | 输出 `docs/contracts/openapi.yaml: OK` | —                    |
| **M0-7**  | DDL 可执行             | `database-ddl.sql` 在 PostgreSQL 16 上 0 错误                                                             | `psql -v ON_ERROR_STOP=1 -f docs/data/database-ddl.sql`                                                                    | 退出码 0，无 ERROR                     | —                    |
| **M0-8**  | DDL 冒烟全通过         | 行为用例 T1~T11（11 条）+ RLS 用例 RLS-1~RLS-9（9 条）= **20 条全 PASS，0 FAIL**                          | `docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 -f - < docs/data/ddl-smoke-test.sql` | 输出 20 行 `PASS`、0 行 `FAIL`         | T1~T11 / RLS-1~RLS-9 |
| **M0-9**  | 应用角色权限           | `visor_app` 为 `NOSUPERUSER` 且 `NOBYPASSRLS`                                                             | `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='visor_app'`                                                    | 两列均为 `f`                           | —                    |
| **M0-10** | ID 前缀一致性          | DDL 全部 `id` 列 CHECK 与术语表 §7 前缀表完全一致（含 `dep_` 与 `adp_` 区分）                             | 逐列比对 + T4 / T7                                                                                                         | 比对差异数 == 0；T4 / T7 = PASS        | T4 / T7              |
| **M0-11** | 契约门禁阻塞发布       | CI 中契约门禁步骤 `continue-on-error` 不存在                                                              | 检查 CI 配置                                                                                                               | 该字段不存在                           | CI-01                |
| **M0-12** | 控制台字段覆盖率       | 反向覆盖率 ≥ 95%；无悬空字段引用；**枚举闭集一致**（CE-1 文档 / CE-2 前端代码 / CE-3 i18n 文案键，CV-48） | `python docs/platform/_check_console_coverage.py`                                                                          | 退出码 0                               | —                    |
| **M0-13** | 文档体系一致性         | 相对链接 0 断链；ADR 编号 0001~0019 连续；规则编号前缀唯一                                                | `python docs/_lint_docs.py`                                                                                                | L1/L2/L3 = PASS                        | —                    |
| **M0-14** | 旧路径清零             | `docs/`（不含 `_archive/`）中 26 条旧路径字面量命中数 == 0                                                | `python docs/contracts/_check_legacy_paths.py`                                                                             | 退出码 0                               | AI-C7                |
| **M0-15** | 裁决台账完整性         | 每个 `C-xx` 编号**恰好一个**裁决落点；无悬空引用                                                          | 台账解析 + 跨文档引用扫描                                                                                                  | 重复编号 0；悬空引用 0                 | —                    |

> **规则 AC-03**：M0 的 15 条**全部 PASS** 才允许宣布 M0 完成。其中 M0-1 ~ M0-6、M0-11 ~ M0-15 **每次后续里程碑验收都要重跑**。

---

## 2. M1 —— 注册与生命周期

| 编号      | 验收项                | 度量口径                                                                                                                                                                                                                                                                                                              | 执行方式                                             | 判据                                        | 关联用例                                                                           |
| --------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------- |
| **M1-1**  | 注册链路时延          | 预发连续 1000 次注册，端到端 p99 < **300ms**                                                                                                                                                                                                                                                                          | k6 注册场景                                          | 报告 `http_req_duration p(99) < 300`        | —                                                                                  |
| **M1-2**  | Manifest 校验时延     | 含 12 条 `x-platform-rules` 全量校验，p99 < **50ms**                                                                                                                                                                                                                                                                  | 校验器埋点直方图                                     | P99 < 50ms                                  | —                                                                                  |
| **M1-3**  | 注册幂等              | 同 agent + 同 version + 同 `manifest_hash` → **HTTP 200** 且 `data.idempotent = true`，**不**返回 `20002`                                                                                                                                                                                                             | 契约测试                                             | 用例 PASS                                   | TC-REG-IDEM-1                                                                      |
| **M1-4**  | 版本冲突              | 同 agent + 同 version + 不同 `manifest_hash` → `20002`（HTTP 409）                                                                                                                                                                                                                                                    | 契约测试                                             | 用例 PASS                                   | TC-REG-IDEM-2                                                                      |
| **M1-5**  | 幂等键冲突            | 同 `Idempotency-Key` + 不同 body → `10010`（HTTP 409）                                                                                                                                                                                                                                                                | 契约测试                                             | 用例 PASS                                   | TC-IDEM-KEY-1                                                                      |
| **M1-6**  | 凭证明文只回一次      | 入向 Agent Key 明文**仅在注册响应返回一次**（C-69）；`GET .../credentials` 100% 不返回明文或哈希                                                                                                                                                                                                                      | 契约测试 + 响应体扫描                                | 用例 PASS；扫描命中 0                       | TC-CRED-LEAK-1                                                                     |
| **M1-7**  | Manifest 判定准确率   | 每条违规至少命中一个预期错误码（`20001`/`20006`/`20007`/`20015`/`20016`/`20017`）；准确率 **100%**                                                                                                                                                                                                                    | `verify-contracts.py --samples` 的 V6/V7             | 7 正 / 30 反全部符合预期；12 条规则双向绑定 | V6 / V7                                                                            |
| **M1-8**  | 名称唯一性按租户      | 同租户重名 → `20005`；跨租户同名 → **允许**                                                                                                                                                                                                                                                                           | 契约测试                                             | 两条用例 PASS                               | TC-REG-NAME-1 / TC-REG-NAME-2                                                      |
| **M1-9**  | 平台失败必为非 2xx    | 遍历码表全部条目，平台侧失败的 HTTP 状态 100% 为非 2xx                                                                                                                                                                                                                                                                | 契约测试（遍历码表）                                 | 违规数 == 0                                 | TC-CODE-HTTP-1                                                                     |
| **M1-10** | 注册 5xx 率           | **< 0.1%**，滚动 7 天                                                                                                                                                                                                                                                                                                 | 平台指标 `agent_call_total{result="platform_error"}` | 7 天窗口内 < 0.1%                           | —                                                                                  |
| **M1-11** | 接入手册可执行        | 按 [接入手册](../runbooks/onboarding-agent.md) 全流程走一遍，无人工干预                                                                                                                                                                                                                                               | 走查                                                 | 全部步骤通过                                | —                                                                                  |
| **M1-12** | 版本生命周期          | 废弃版本写入 `deprecate_after`，退役版本写入 `retire_after`；`status` 流转 `active → deprecated → retired`                                                                                                                                                                                                            | 契约测试                                             | 用例 PASS                                   | TC-VER-DOM-3 / TC-VER-APP-2 / TC-VER-APP-5                                         |
| **M1-13** | 生命周期日期语义      | `deprecate_after` / `retire_after` 按 **UTC 日历日**判定、**当日结束时刻到期**；`retire_after ≤ deprecate_after` 判为配置错误并**忽略** `retire_after`                                                                                                                                                                | 契约测试                                             | 用例 PASS                                   | TC-VER-DOM-1 / TC-VER-DOM-2 / TC-VER-DOM-6                                         |
| **M1-14** | 退役引用守卫（LF-09） | `retire_after` 到期但版本仍被 `enabled` 部署引用 → **不自动退役**，记一条 `outcome=blocked` 的 `agent_version.retire` 审计且**去重**；解除引用后再次读取 → 正常退役                                                                                                                                                   | 契约测试                                             | 用例 PASS                                   | TC-VER-DOM-4 / TC-VER-APP-3                                                        |
| **M1-15** | 灰度权重可写且可审计  | 权重经 `PATCH .../deployments/{deployment_id}` 调整后**立即生效**并落 `deployment.update` 审计；越界 → `10001`（**报错不截断**）；字段省略 → 不改                                                                                                                                                                     | 契约测试                                             | 用例 PASS                                   | TC-DEP-APP-2 / TC-DEP-HTTP-1 / TC-DEP-HTTP-2                                       |
| **M1-16** | 期望态迁移按部署粒度  | 启用 / 禁用经 `POST .../deployments/{deployment_id}/{enable,disable}` 迁移**单条部署**的期望态；落 `deployment.enable` / `deployment.disable` 审计（`resource_type = deployment`）；非法迁移 → `20012` 且 `details` 含 `current_state` / `attempted_action` / `allowed_actions`；灰度期停旧部署**不影响**同环境新部署 | 契约测试                                             | 用例 PASS                                   | TC-DEP-STATE-DOM-1 / TC-DEP-STATE-APP-2 / TC-DEP-STATE-APP-4 / TC-DEP-STATE-HTTP-1 |
| **M1-17** | 目标态幂等与乐观锁    | 目标态已达成时返回 **HTTP 200** 且 `data.changed = false`，**不写库、不写审计**；并发修改导致乐观锁未命中时**重读**并按真实态报 `20012`，**不覆盖**对方意图                                                                                                                                                           | 契约测试                                             | 用例 PASS                                   | TC-DEP-STATE-DOM-2 / TC-DEP-STATE-APP-3 / TC-DEP-STATE-APP-5 / TC-DEP-STATE-REPO-2 |

---

## 3. M2 —— 调用与运行时

| 编号      | 验收项                   | 度量口径                                                                                                                                   | 执行方式                                                                                                                                                             | 判据                            | 关联用例                                                                                                             |
| --------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **M2-1**  | 同步调用平台开销         | 端到端 p99 < **500ms**（只计平台开销，扣减智能体自报耗时）                                                                                 | 调用记录聚合（**7 天滚动**）                                                                                                                                         | P99 < 500ms，7 天滚动           | `TC-INVOKE-APP-1` ~ `15` / `TC-INVOKE-HTTP-1` ~ `8`（**功能面**；性能面待验收档位）                                  |
| **M2-2**  | 路由开销                 | 网关入站到转发出去的差值 p99 < **50ms**                                                                                                    | 网关埋点（**载体已就位**：响应头 `X-Platform-Route-Overhead-Ms` + k6 `steady_route_overhead`，见 [C-152](../../conflict-ledger.md) / [OI-11](../../open-issues.md)） | P99 < 50ms                      | `TC-ROUTE-OVH-1` ~ `12`（**载体与口径**）；实栈 p99 结论待**验收档位**（规则 **CT-131**）                            |
| **M2-3**  | 灰度分流偏差             | 配置 80/20，实测落在 **78 ~ 22**（±2%）；采样 ≥ **10000** 次                                                                               | 灰度对账脚本 + L-21 演练                                                                                                                                             | 偏差 ≤ 2%                       | `TC-GRAY-DOM-1` ~ `6` / `TC-ROLLOUT-LIVE-3`；契约层条目 `TC-GRAY-WEIGHT-1` / `TC-GRAY-HIT-1` / `TC-GRAY-DEVIATION-1` |
| **M2-4**  | Adapter 错误归一化       | 智能体侧 `HTTP 200 + 非 0 code` 被 100% 归一化为平台侧非 2xx                                                                               | Adapter 契约测试（native + adapted 两套）                                                                                                                            | 两套全绿                        | `TC-ADAPT-DOM-2` / `TC-ADAPTER-EXEC-1` ~ `4`                                                                         |
| **M2-5**  | 输出 schema 校验         | `data` 不符 `output_schema` → `30013`，**误判率 0**                                                                                        | 契约测试                                                                                                                                                             | 用例 PASS                       | `TC-ADAPT-DOM-4`                                                                                                     |
| **M2-6**  | 包络字段集恒定           | 字段集恒为 6 项 `code`/`message`/`data`/`trace_id`/`request_id`/`timestamp`；失败时 `data` 恒为 `null`                                     | 包络 schema 全量校验                                                                                                                                                 | 100% 通过                       | `TC-ADAPT-DOM-5`                                                                                                     |
| **M2-7**  | 异步任务                 | 受理返回 `task_id` + `poll_url`；**24h** 未完成置 `timeout` 并返回 `30009`                                                                 | 契约测试                                                                                                                                                             | 用例 PASS                       | `TC-INVOKE-APP-9` / `TC-TASK-APP-12` / `TC-ASYNC-DOM-5`                                                              |
| **M2-8**  | SSE 事件序列             | 100% 满足：非 `start` 开头、`seq` 单调递增、以 `end` 或 `error` 收尾；违规 → `30015`                                                       | 协议违规注入                                                                                                                                                         | 用例 PASS                       | `TC-STREAM-DOM-1` ~ `9` / `TC-STREAM-APP-4` ~ `5` / `TC-STREAM-HTTP-1` ~ `5`                                         |
| **M2-9**  | 调用流水完整率           | 每次调用都有 `call_records` 记录，且含 `version_id` / `hit_weight` / `tenant_id`                                                           | 对账脚本（请求数 vs 落库数）+ 实栈 `CAP-LIVE-17`                                                                                                                     | 完整率 100%                     | `TC-INVOKE-APP-1` / `TC-GRAY-HIT-1` / `CAP-LIVE-17`                                                                  |
| **M2-10** | 适配器独立进程           | `adapted` 模式的适配逻辑住在独立进程 `apps/adapter-runtime`；内部 RPC 端点**不进对外 OpenAPI**、只经内部令牌可达；生效超时**平台侧算一次** | 契约测试 + OpenAPI 离线校验                                                                                                                                          | 三条断言 PASS                   | `TC-ADAPTER-RPC-1` ~ `11` / `TC-ADAPTER-SVC-1` ~ `7` / `TC-ADAPTER-HOST-1` ~ `16`                                    |
| **M2-11** | 适配器宿主单列覆盖率门槛 | 行 ≥ 80% / 分支 ≥ 75% / 函数 ≥ 70% / 语句 ≥ 80%（`apps/adapter-runtime` 不再只受全局门槛约束）                                             | `pnpm test:coverage`                                                                                                                                                 | 退出码 0（实测分支 **90.41%**） | —（判据落在 `jest.config.ts` 的 `coverageThreshold`）                                                                |

> **本表曾多出三条 M2 条目，已按规则 AC-06 删除并各自归位**（裁决见 [C-150](../../conflict-ledger.md)）：
> "幂等写接口"归 **M5-5**、"权重可写"归 **M1-15**、"调试调用不污染 SLA"归 **M3-8**——
> 三者在各自里程碑里**本来就有**条目，此处重复登记会让同一个编号在两处指向两件事。
>
> **M2-1 / M2-2 的性质**：两条都是**性能类**验收项，口径要**生产档位**的数据；
> 本地档判不出结论时按规则 **AC-26 / AC-27** 记 `SKIP`，**不得**当作 PASS。
>
> **M2-2 的载体已就位，但指标尚未验收**（[C-152](../../conflict-ledger.md)）：
> 差值的**算法**与**载体**（响应头 `X-Platform-Route-Overhead-Ms` + k6 `steady_route_overhead`）
> 都已落地并由 `TC-ROUTE-OVH-1` ~ `12` 守住；
> 但 **p99 < 50ms 的实栈结论仍未产出**——那需要**验收档位**的运行环境。
> 因此 M2-2 在 [里程碑 §3.6](../../roadmap/milestones.md) 记 **⚠️ 部分**（载体已就位 / 实栈结论未做），
> **不得**记达标（规则 **CT-131**）。

---

## 4. M3 —— 观测与告警

| 编号      | 验收项           | 度量口径                                                                                                                                                           | 执行方式                                                                                   | 判据                                            | 关联用例                                                                     |
| --------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------- | ---------------------------------------------------------------------------- |
| **M3-1**  | 指标目录一致     | 指标目录与 `openapi.yaml` 的 `getAgentMetrics` 枚举**完全一致**（8 个），无多余无缺失                                                                              | 逐项比对                                                                                   | 差集双向为空                                    | —                                                                            |
| **M3-2**  | 标签闭集         | 指标标签集为**闭集**；高基数属性（`trace_id`/`span_id`/`request_id`）**0 次**出现在指标标签中                                                                      | 标签白名单校验器                                                                           | 0 违规                                          | —                                                                            |
| **M3-3**  | SLI 可用性       | **≥ 99.9%**（30 天滚动），错误预算消耗 **< 50%**                                                                                                                   | SLO 查询语句逐条执行                                                                       | 全部达标                                        | —                                                                            |
| **M3-4**  | 时延 SLO         | `p99_latency_ms` **< 1000ms**                                                                                                                                      | Prometheus 直查 `agent_call_duration_ms`                                                   | P99 < 1000ms                                    | —                                                                            |
| **M3-5**  | 告警能力一一对应 | 7 个能力名（`error_rate`/`p99_latency_ms`/`qps`/`heartbeat_lost`/`offline_duration_sec`/`inflight`/`task_fail_rate`）各自唯一 PromQL 语义，用户不可自定义          | `alert_rules.expr` 只读校验                                                                | 7/7 匹配；用户提交自定义 expr 被拒              | —                                                                            |
| **M3-6**  | 告警链路时延     | **两段时延**（C-148）：**触发后链路时延**（引擎决策 → `alerts` 实例落库 + 通知发出）p99 < **60s**；**端到端发现时延**（指标越限 → 实例落库）≤ `N × 周期`（结构界） | 实栈端到端闭环自检：真指标后端 + 真采集 + 真数据库 + **真实的 `apps/worker-alert` 子进程** | 触发后链路时延 < 60s；端到端发现时延 ≤ N × 周期 | TC-ALERT-E2E-12 / TC-ALERT-E2E-13（2026-12-31 **单次**实测 122660ms / 30ms） |
| **M3-7**  | 链路闭合率       | **≥ 99%**：平台入口生成的 `trace_id` 能在时序后端查到对应 span                                                                                                     | 抽样 1000 条 `call_records.trace_id`                                                       | 闭合率 ≥ 99%                                    | —                                                                            |
| **M3-8**  | 调试隔离         | `call_kind='debug'` 100% 排除于 SLA 聚合                                                                                                                           | PromQL 断言                                                                                | 断言 PASS                                       | —                                                                            |
| **M3-9**  | 日志脱敏         | 抽样 1000 条返回日志，**0 条**命中 `LOG_REDACT_FIELDS` 中的敏感字段值                                                                                              | 脱敏回归测试                                                                               | 命中 0                                          | —                                                                            |
| **M3-10** | 跨租户指标隔离   | 非本租户标签值在查询结果中被剔除，**0 次**越权                                                                                                                     | `metric_query` 越权用例                                                                    | 全部 PASS                                       | TC-TEN-3                                                                     |
| **M3-11** | 告警实例生命周期 | `alr_`（规则）与 `alt_`（告警实例）ID 前缀不混用；告警可 `ack` 且记录 `ack_by`/`ack_at`                                                                            | 契约测试                                                                                   | 用例 PASS                                       | TC-ALERT-2                                                                   |

---

## 5. M4 —— 编排与治理

| 编号      | 验收项             | 度量口径                                                                                                                    | 执行方式                                                                                       | 判据                                            | 关联用例                                                                        |
| --------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------- |
| **M4-1**  | DSL 校验完备       | 提交前发现**全部**非法图（环、悬空边、无 end 节点、引用不存在的智能体），**漏检率 0**                                       | O-01 ~ O-06 规则逐条用例                                                                       | 全部 PASS                                       | `TC-ORC-O01-1` ~ `O06-1` / `TC-ORC-EXPR-VALID-1` ~ `9`                          |
| **M4-2**  | `run` 语义收窄     | 返回 `{workflow_id, run_id, execution_id}`；平台**不执行**编排                                                              | 契约测试断言返回体字段集合                                                                     | 字段集合**恰好**三项                            | `TC-ORC-RUN-1` / `TC-ORC-HTTP-5`                                                |
| **M4-3**  | 执行态镜像延迟     | `orchestration_executions.node_states` 相对 Temporal 真实状态 p95 < **3s**                                                  | 镜像新鲜度打点（**载体缺失**）                                                                 | P95 < 3s                                        | —（**无实栈证据**）                                                             |
| **M4-4**  | Temporal 故障隔离  | Temporal 不可用时 `run` 返回 `50008`；编排**定义接口不受影响**（只读定义仍可用）                                            | 故障注入测试                                                                                   | 两条断言 PASS（**"只读仍可用"侧尚无专号用例**） | `TC-ORC-APP-49` / `TC-ORC-APP-55` / `56` / `57`                                 |
| **M4-5**  | 审计覆盖率         | **100%**：所有写操作在 `audit_events` 留痕（含 `actor_id`/`action`/`resource_type`/`trace_id`）                             | **静态机检**（`check_audit_coverage.py`，AC-1 ~ AC-8）+ **实栈对账**（抓一天写操作 vs 审计表） | 覆盖率 100%（**实栈对账尚未做 → 未验收**）      | `TC-AUDIT-AUTH-*` / `TC-AUDIT-TASK-*` / `TC-AUDIT-CRED-*` / `TC-AUDIT-ORC-*`    |
| **M4-6**  | 配置继承           | 6 层（platform→tenant→project→environment→deployment→instance）**逐层 deep-merge，数组整体替换**                            | 配置合并用例集                                                                                 | 全部 PASS                                       | `TC-CONFIG-DOM-1` ~ `14` / `TC-CONFIG-APP-1` ~ `23` / `TC-CONFIG-HTTP-1` ~ `30` |
| **M4-7**  | 事件投递语义       | **at-least-once** + 消费端幂等：重复投递 **0 次**造成重复副作用                                                             | outbox 去重键测试 + 消费端幂等测试                                                             | 重复副作用 0（**投递侧未落地**）                | `TC-EVENT-DOM-11` / `TC-EVENT-REPO-3`（**写侧**幂等）；**投递侧无载体**         |
| **M4-8**  | 依赖拓扑           | `runtime_dep`（调用链自动反填）与 `business_dep`（Manifest 声明）不混淆                                                     | 契约测试                                                                                       | 全部 PASS                                       | `TC-TOPO-APP-1` ~ `12` / `TC-TOPO-HTTP-1` ~ `12`                                |
| **M4-9**  | 危险能力闸门       | `capabilities[].dangerous=true` 的能力在编排中**必须显式 `allow_dangerous`** 才可执行                                       | 未声明时节点失败并给出明确错误                                                                 | 用例 PASS                                       | `TC-ORC-DANGER-1` ~ `4`                                                         |
| **M4-10** | 人工审批三态       | 批准 = 成功、**拒绝 = 成功**（路由交给下游 `condition`）、**超时 = 失败** `30017`；平台**不**默认批准                       | 契约测试                                                                                       | 全部 PASS                                       | `TC-ORC-APPROVAL-1` ~ `8`                                                       |
| **M4-11** | 打包准入与版本守卫 | 执行模型能被 Temporal 打成包（沙箱准入）+ `schema_version` ↔ workflow type 由启动期守卫把守                                 | 契约测试                                                                                       | 全部 PASS                                       | `TC-ORC-BUNDLE-1` ~ `2` / `TC-ORC-REGISTRY-1` ~ `11`                            |
| **M4-12** | 重试判据归一       | `retry_on` 白名单**优先于**真源元数据，越界参数一律**收敛**到区间内                                                         | 契约测试                                                                                       | 全部 PASS                                       | `TC-ORC-RETRY-1` ~ `14`                                                         |
| **M4-13** | 镜像回写纪律       | `node_states` **全量覆盖**；终态回写**同步编排行**；镜像行不存在 ⇒ **静默跳过**并返回 `false`（不编造镜像行）               | 契约测试                                                                                       | 全部 PASS                                       | `TC-ORC-MIR-1` ~ `11`                                                           |
| **M4-14** | 执行目标解析钉死   | DSL 钉死的 `agent_id` / `version` 优先；候选集**按能力收窄**；缺省只认 `readInvocationRoute`；`environment_id` **显式传参** | 契约测试                                                                                       | 全部 PASS                                       | `TC-ORC-TGT-1` ~ `17`                                                           |
| **M4-15** | 错误码翻译唯一     | 节点超时 → `30017`、清单非法 → `20001`、子编排缺失 → `10004`、DSL 版本不明 → `10001`、其余 → `50001`                        | 契约测试                                                                                       | 全部 PASS                                       | `TC-ORC-EXEC-11` ~ `35` / `TC-ORC-SVC-1` ~ `13`                                 |
| **M4-16** | 嵌套并行归属方向   | 外层必须把**内层子树**占有的节点摘掉；只摘直接内层的话，孙层占有的节点仍会被跑两遍                                          | 契约测试                                                                                       | 全部 PASS                                       | `TC-ORC-EXEC-104` ~ `105`                                                       |
| **M4-17** | 编号与用例一对一   | `describe` 的锚点编号就是**块内第一个** `it` 的编号，其后逐个递增；既有编号**不得改名、不得改号**                           | 契约测试                                                                                       | 无一号两用                                      | `TC-ORC-TGT-1` ~ `17` / `TC-ORC-SVC-1` ~ `13` / `TC-ORC-DANGER-4`               |

> **本表曾把"跨文档引用一致"登记成 M4-10，已删除**：那是**文档一致性**问题，归 M0 的文档门禁
> （`python docs/_lint_docs.py`），**不是** M4 的硬指标，不该占 M4 编号（裁决见 [C-150](../../conflict-ledger.md)）。
>
> **逐条判定结论**见 [里程碑 §5.6](../../roadmap/milestones.md)：17 条中 **13 条达标**、**3 条部分**（M4-4 / M4-5 / M4-7）、**1 条未达标**（M4-3）。

---

## 6. M5 —— 多租户与规模化

| 编号      | 验收项         | 度量口径                                                                                                                  | 执行方式                                                                          | 判据                   | 关联用例                                                            |
| --------- | -------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------- |
| **M5-1**  | 租户隔离       | **0** 跨租户数据可见（RLS + 应用层双保险）                                                                                | 冒烟 RLS-1~RLS-9 + 越权用例集                                                     | 全部 PASS；越权命中 0  | TC-TEN-1 / TC-TEN-2                                                 |
| **M5-2**  | 隔离实现正确性 | 所有仓储方法首参强制 `ctx: RequestContext`                                                                                | 代码审计 + ESLint `no-missing-request-context`                                    | 0 违规                 | —                                                                   |
| **M5-3**  | 容量           | 支撑 **100 租户 / 5000 智能体 / 2000 QPS** 稳态，p99 不劣化 > 20%                                                         | k6 稳态场景（staging）+ L-16 实栈自检                                             | 三项均达标             | CAP-LIVE-14 / CAP-LIVE-15 / CAP-LIVE-16 / CAP-LIVE-17 / CAP-LIVE-19 |
| **M5-4**  | 限流生效       | 短窗口超限 → `10006` 且带 `X-RateLimit-*` 与 `Retry-After`；长窗口超限 → `40007`                                          | 限流用例集                                                                        | 全部 PASS              | TC-RL-1 / TC-RL-2                                                   |
| **M5-5**  | 幂等键生效     | 写接口同 key 同 body 只执行一次；同 key 不同 body → `10010`                                                               | 幂等用例集                                                                        | 全部 PASS              | TC-IDEM-KEY-1                                                       |
| **M5-6**  | 灰度可回滚     | 任一版本回滚 **≤ 5 分钟**（改权重 + 停旧部署）                                                                            | **实栈演练计时**（L-21 `TC-ROLLOUT-LIVE-4`：真实选路内核 + 真实 HTTP 表面）       | ≤ 5 分钟               | TC-ROLLOUT-LIVE-4 / TC-ROLLOUT-LIVE-5                               |
| **M5-7**  | 数据库零停机   | 遵守"先加列后改代码、先双写后切读、删列跨两个版本"；发布期间**无**因迁移导致的 5xx 峰值                                   | 迁移审计 + 发布监控                                                               | 迁移违规 0；5xx 峰值 0 | —                                                                   |
| **M5-8**  | 密钥轮换零中断 | 轮换窗口 = **2 × `heartbeat_interval_sec`**；窗口内新旧凭证**双活**；窗口后旧 key → `40008`（`details.reason='revoked'`） | 契约测试 + 演练                                                                   | 用例 PASS              | TC-SEC-ROTATE-1                                                     |
| **M5-9**  | 应急吊销生效   | **≤ 5 分钟**（从 `revokeCredential` 调用到旧密钥完全不可用）                                                              | **实栈演练计时**（L-21 `TC-ROLLOUT-LIVE-7`：真实 argon2id 校验 + 真实 HTTP 表面） | ≤ 5 分钟               | TC-ROLLOUT-LIVE-7 / TC-ROLLOUT-LIVE-8                               |
| **M5-10** | 可观测性完备   | 所有 SLI 的查询语句**可执行**；告警规则与能力名一一对应                                                                   | 逐条执行 SLO 查询                                                                 | 全部可执行且返回数据   | —                                                                   |
| **M5-11** | 保留期作业     | 清理作业只删除终态数据，且不触碰未到期的业务数据                                                                          | 清理作业回归测试                                                                  | 违规删除 0             | —                                                                   |
| **M5-12** | 控制台字段契约 | 反向覆盖率 ≥ 95%，每个字段可追溯到来源端点与 schema                                                                       | `python docs/platform/_check_console_coverage.py`                                 | 退出码 0               | —                                                                   |

---

## 7. 验收执行流程

```mermaid
flowchart TD
    A[里程碑计划达成] --> B[逐条执行验收项]
    B --> C{每条是否有可复现证据?}
    C -- 否 --> D[判 FAIL 或 BLOCKED]
    C -- 是 --> E[记录命令 + 输出 + 时间戳]
    E --> F[全部条目 PASS?]
    F -- 否 --> D
    F -- 是 --> G[重跑 M0 全部门禁]
    G --> H[M0 全 PASS?]
    H -- 否 --> D
    H -- 是 --> I[宣布里程碑完成]
    I --> J[归档验收记录]
    D --> K[记录阻塞项并回到里程碑计划]
```

> **规则 AC-04**：**每条验收项的证据必须可由第三人复现**。复现失败即判 FAIL。
>
> **规则 AC-05**：验收过程中发现契约缺陷，**先裁决再修复**——在 [冲突裁决台账](../../conflict-ledger.md) 登记裁决编号后修改真源，**禁止**在验收中"顺手改一下"绕过裁决流程（ES-53）。

---

## 8. 规则汇总

| 编号      | 规则                                                                                                                                                                                                                                                                                                                          |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AC-01** | 不允许口头确认；无证据的 PASS 判为 FAIL                                                                                                                                                                                                                                                                                       |
| **AC-02** | M0 门禁是永久性的，M1~M5 每次验收都要重跑                                                                                                                                                                                                                                                                                     |
| **AC-03** | M0 的 15 条全 PASS 才允许宣布 M0 完成                                                                                                                                                                                                                                                                                         |
| **AC-04** | 每条验收项的证据必须可由第三人复现                                                                                                                                                                                                                                                                                            |
| **AC-05** | 验收中发现契约缺陷，先裁决再修复                                                                                                                                                                                                                                                                                              |
| **AC-06** | 验收项与 milestones 编号严格一一对应，不新增、不合并、不重编号                                                                                                                                                                                                                                                                |
| **AC-07** | 阻塞项未解除的里程碑判 BLOCKED，不得判 PASS                                                                                                                                                                                                                                                                                   |
| **AC-08** | 压测类验收必须在 **staging** 执行，且 staging 规格 ≥ 生产 70%                                                                                                                                                                                                                                                                 |
| **AC-09** | 演练类验收必须计时并记录操作人                                                                                                                                                                                                                                                                                                |
| **AC-10** | 验收使用的环境标识（版本、digest、环境名）必须记录在证据中                                                                                                                                                                                                                                                                    |
| **AC-11** | 验收数据必须是脱敏或合成数据，禁止使用真实客户数据                                                                                                                                                                                                                                                                            |
| **AC-12** | 任何一条 FAIL 即整体 FAIL，不做加权平均                                                                                                                                                                                                                                                                                       |
| **AC-13** | 验收记录归档保留期：脚本输出 90 天，压测与对账 180 天，演练 2 年                                                                                                                                                                                                                                                              |
| **AC-14** | 验收项的判据不得低于 milestones 的阈值；判据更严时以更严者为准，并回写 milestones                                                                                                                                                                                                                                             |
| **AC-15** | 阈值变更必须先改 milestones，再改本文，再改 CI 配置                                                                                                                                                                                                                                                                           |
| **AC-16** | 验收必须在**同一环境**内连续完成，跨环境拼接证据无效                                                                                                                                                                                                                                                                          |
| **AC-17** | 涉及时间的验收项（轮换窗口、超时、回滚）必须在**实测**环境触发，不得用静态配置推断                                                                                                                                                                                                                                            |
| **AC-18** | 涉及回滚的验收项必须实际执行回滚，不得只演练不执行                                                                                                                                                                                                                                                                            |
| **AC-19** | 涉及越权的验收项必须以**非本租户**身份真实发起请求，不得只检查代码                                                                                                                                                                                                                                                            |
| **AC-20** | 验收结论必须写明所依赖的 ADR 与裁决编号                                                                                                                                                                                                                                                                                       |
| **AC-21** | 同一验收项连续两次 FAIL 时，必须升级为缺陷单并指定负责人                                                                                                                                                                                                                                                                      |
| **AC-22** | 验收环境与生产环境的配置差异必须在证据中列出                                                                                                                                                                                                                                                                                  |
| **AC-23** | 契约类验收（M0）必须在**每次 CI 运行**中执行，不接受"手工跑过一次"                                                                                                                                                                                                                                                            |
| **AC-24** | 文档类验收项（M0-12 ~ M0-15）必须由脚本产出，脚本本身纳入 CI                                                                                                                                                                                                                                                                  |
| **AC-25** | 验收项的判据如与实现不符，以**真源**为准并立即登记缺陷，不得反向修改判据迁就实现                                                                                                                                                                                                                                              |
| **AC-26** | 实栈自检的断言结论是**三态**（`PASS` / `FAIL` / `SKIP`）；`SKIP` 只允许由**显式前置条件**触发（如压测主机余量），含义是"**本轮判不出结论**"，**不得**当作 PASS，也**不得**当作 FAIL 计入达标率                                                                                                                                |
| **AC-27** | `SKIP` 的断言必须在报告里**显眼**地列出编号与原因；一份没有 `SKIP` 说明、却对时延类指标下了结论的报告，视同**未执行**                                                                                                                                                                                                         |
| **AC-28** | 演练类验收（AC-09）的计时**可以**由自动化实栈演练产出（L-21），但记录里必须同时写明**操作人**与**环境标识**（AC-10）                                                                                                                                                                                                          |
| **AC-29** | 硬指标编号的真源是 [里程碑](../../roadmap/milestones.md) 的硬指标表；本文的 `M<x>-<n>` 条目与它**严格一一对应**——不新增、不合并、不重编号（AC-06）。本文出现里程碑没有的编号、或里程碑的编号在本文缺失，一律判 **FAIL**；修正方向永远是**改本文去对齐里程碑**，不是给里程碑补条目（裁决见 [C-150](../../conflict-ledger.md)） |

---

## 9. 自检清单

- [ ] milestones 中每个 `M<x>-<n>` 在本文都有同名条目（AC-06）
- [ ] 本文每条验收项都能指向一个真实可执行的命令或脚本（AC-23 / AC-24）
- [ ] 引用的 `TC-*` 用例编号在 [契约测试](./contract-testing.md) 中存在
- [ ] 引用的错误码在 `error-codes.yaml` 中存在且 HTTP 状态一致
- [ ] 所有相对链接可解析（由 `python docs/_lint_docs.py` 覆盖）
- [ ] 阈值与 milestones 逐条一致，无一处放宽（AC-14）
- [ ] 证据形式与保留期符合 §0.2
- [ ] 演练类条目的计时口径与 [事故响应](../runbooks/incident-response.md) §9 一致
- [ ] 引用的 `CAP-LIVE-*` / `TC-ROLLOUT-LIVE-*` 编号在 [契约测试](./contract-testing.md) §11.30 中存在
- [ ] 实栈自检的 `SKIP` 结论在验收记录里**单独列出**，没有被算成 PASS 或 FAIL（AC-26 / AC-27）
- [ ] 本文的 `M<x>-<n>` 与 [里程碑](../../roadmap/milestones.md) 的硬指标表**逐条一一对应**——无多余编号、无缺失编号（AC-06 / AC-29）
- [ ] 本文引用的每个 `TC-*` 编号在**代码或契约测试文档**里**真实存在**——不许出现「照着应有编号写的占位符」（AC-04）

---

## 10. 相关文档

| 文档                                         | 关系                     |
| -------------------------------------------- | ------------------------ |
| [里程碑](../../roadmap/milestones.md)        | 硬指标真源，本文逐条对应 |
| [路线图](../../roadmap/roadmap.md)           | 阶段划分与退出标准       |
| [契约测试](./contract-testing.md)            | `TC-*` 用例的断言规则    |
| [测试策略](./test-strategy.md)               | 各层测试边界与工具       |
| [CI/CD](../ci-cd.md)                         | 门禁执行位置与阻塞策略   |
| [SLO 与观测](../observability-slo.md)        | SLI 查询语句与告警对应   |
| [容量测试](../capacity-testing.md)           | k6 场景与红线            |
| [密钥管理](../secrets-management.md)         | M5-8 / M5-9 依据         |
| [发布与灰度](../release-rollout.md)          | M5-6 / M5-7 依据         |
| [接入手册](../runbooks/onboarding-agent.md)  | M1-11 依据               |
| [事故响应](../runbooks/incident-response.md) | 演练与复盘               |
| [冲突裁决台账](../../conflict-ledger.md)     | 验收所依赖的裁决         |
