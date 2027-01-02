# 里程碑（M0 ~ M5）

> AgentVisor 的六个交付里程碑，每个里程碑带**可量化的硬指标**、验收方式与阻塞项。阶段划分（阶段 0~5）与本文档一一对应。

**真源状态**：本文档是**里程碑硬指标的唯一真源**。逐条验收清单见 [验收标准](../engineering/testing/acceptance-criteria.md)，二者必须逐条对齐；阶段目标与交付物见 [路线图](./roadmap.md)。

## 相关

- [路线图](./roadmap.md) —— 阶段 0~5 的目标、范围、交付物与退出标准
- [验收标准](../engineering/testing/acceptance-criteria.md) —— M0~M5 逐条验收清单
- [术语表与命名约定](../glossary.md) —— ID 前缀与枚举值的唯一真源
- [错误码真源](../contracts/error-codes.yaml) —— 指标口径中引用的错误码
- [平台 API 契约](../contracts/openapi.yaml) —— 被验收的接口集合
- [冲突裁决台账](../conflict-ledger.md) —— 各里程碑依赖的裁决
- [观测性规范](../platform/observability.md) —— 指标目录与 SLA 口径

---

## 0. 里程碑总览

| 里程碑 | 名称           | 阶段   | 核心交付                                | 前置 |
| ------ | -------------- | ------ | --------------------------------------- | ---- |
| **M0** | 契约冻结与地基 | 阶段 0 | 契约文件、DDL、CI 门禁跑通              | —    |
| **M1** | 注册与生命周期 | 阶段 1 | Manifest 注册、版本、部署、凭证         | M0   |
| **M2** | 调用与运行时   | 阶段 2 | 同步 / 流式 / 异步调用、灰度路由        | M1   |
| **M3** | 观测与告警     | 阶段 3 | 指标 / 日志 / 链路 / 告警规则与实例     | M2   |
| **M4** | 编排与治理     | 阶段 4 | 编排 DSL、Temporal 提交、审计与配置继承 | M3   |
| **M5** | 多租户与规模化 | 阶段 5 | RLS 隔离、限流配额、容量与灰度发布      | M4   |

> **规则 MS-01**：一个里程碑的"退出标准"全部达成，才能宣布该里程碑完成，并允许进入下一里程碑的**开发**（不阻塞并行探索）。
>
> **规则 MS-02**：M0 的契约门禁是**永久性**的，后续每个里程碑的验收都必须重跑同一套门禁（见 [CI/CD](../engineering/ci-cd.md)）。

---

## 1. M0 —— 契约冻结与地基

### 1.1 目标

把"平台到底长什么样"用可执行的文件钉死：API、错误码、Manifest Schema、数据库 DDL 全部机器可校验，并接入 CI 门禁。

### 1.2 硬指标

| 编号  | 硬指标                                                                                                                                   | 度量口径                                                                             |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| M0-1  | `docs/contracts/error-codes.yaml` 中错误码数量 ≥ 60，且**无重复 code、无同 const 双义**                                                  | `python docs/contracts/verify-contracts.py` 的 V1 项输出                             |
| M0-2  | **每个** code 唯一确定一个 HTTP 状态（`code → HTTP` 是函数）                                                                             | 同上 V2 项输出                                                                       |
| M0-3  | OpenAPI 引用的错误码 100% 存在于码表；码表中的 HTTP 状态 100% 被 OpenAPI 覆盖                                                            | 同上 V3a / V3b 项输出                                                                |
| M0-4  | `agent-manifest.schema.json` 与 `orchestration.schema.json` 的 `x-platform-rules.error_code` 100% 存在于码表                             | 同上 V4 项输出                                                                       |
| M0-5  | `openapi.yaml` 内嵌 schema 镜像与独立真源**逐字段一致**（零漂移）                                                                        | `python docs/contracts/sync-openapi-schemas.py --check` 退出码 0                     |
| M0-6  | `openapi.yaml` 通过 `openapi-spec-validator` 离线校验                                                                                    | 校验器退出码 0                                                                       |
| M0-7  | `docs/data/database-ddl.sql` 在 PostgreSQL 16 上执行成功（0 错误）                                                                       | `psql -v ON_ERROR_STOP=1 -f docs/data/database-ddl.sql` 退出码 0                     |
| M0-8  | `docs/data/ddl-smoke-test.sql` 全部用例 PASS：行为用例 **T1~T11 共 11 条** + RLS 用例 **RLS-1~RLS-9 共 9 条** = **20 条全 PASS，0 FAIL** | 冒烟脚本输出的 `PASS` / `FAIL` 行                                                    |
| M0-9  | 应用角色 `visor_app` 满足 `NOSUPERUSER` 且 `NOBYPASSRLS`                                                                                 | `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='visor_app'` 两列均为 `f` |
| M0-10 | ID 前缀一致性：DDL 全部 `id` 列的 CHECK 与术语表 §7 前缀表**完全一致**，含 `dep_`（部署）与 `adp_`（依赖边）区分                         | `check_id_prefixes.py`（ID-1~5：DDL↔术语表↔`ids.ts`）+ T4 / T7                       |
| M0-11 | 契约门禁脚本在 CI 中**阻塞发布**（非 `allow_failure`）                                                                                   | CI 配置中该步骤 `continue-on-error` 不存在                                           |

### 1.3 验收方式

```bash
# 1) 契约一致性（含 Manifest 样例语料）
python docs/contracts/verify-contracts.py --samples

# 2) 内嵌 schema 镜像零漂移
python docs/contracts/sync-openapi-schemas.py --check

# 3) OpenAPI 离线校验
openapi-spec-validator docs/contracts/openapi.yaml

# 4) DDL + 冒烟
psql -v ON_ERROR_STOP=1 -f docs/data/database-ddl.sql
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor \
  -v ON_ERROR_STOP=1 -f - < docs/data/ddl-smoke-test.sql
```

### 1.4 阻塞项

| 阻塞项                                                                  | 影响的指标                                                                                                                | 解除条件                                                                                                                                                | 状态                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manifest 样例语料目录 `docs/contracts/samples/agent-manifest/` 未建立   | M0-5 的 `--samples` 项直接判 FAIL                                                                                         | 建立 `valid/` 与 `invalid/` 两个子目录及语料                                                                                                            | ✅ **已解除**（2026-12-12）：`valid/` 6 例 + `invalid/` 29 例已落盘，`verify-contracts.py --samples` 的 V6 项 35 例全通过                                                                                                                                                                                 |
| `openapi-spec-validator` 依赖外部 schema URL（C-62）                    | M0-6 无法离线执行                                                                                                         | 采用"真源 + 镜像 + 同步 + 漂移校验"四件套                                                                                                               | ✅ **已解除**（2026-12-12）：四件套已落地，`openapi.yaml` 内嵌 schema 由 `sync-openapi-schemas.py --check` 保证零漂移                                                                                                                                                                                     |
| 代码仓库（`package.json` / pnpm workspace）与 CI 流水线配置**尚未创建** | **M0-11**（门禁在 CI 中阻塞发布）**无法实测**——判据是"CI 配置中该步骤 `continue-on-error` 不存在"，而 CI 配置本身还不存在 | M0 实现期初始化 monorepo（[ADR-0012](../adr/0012-monorepo-and-toolchain.md)）并落地流水线配置，把 `run_all_gates.sh` 作为**阻塞**步骤调用（规则 CI-27） | ✅ **已解除**（2026-12-14）：pnpm workspace（`apps/` 11 个部署单元 + `packages/` 11 个发布单元 + `tools/` 3 个工具）已初始化；`.github/workflows/ci.yml` 已落地，门禁以 `bash tools/contract-check/run_all_gates.sh` 作为**阻塞步骤**调用（全仓无 `continue-on-error`），本地与 CI **同源**（规则 CI-27） |

---

## 2. M1 —— 注册与生命周期

### 2.1 目标

一个智能体能被写入目录、版本化、部署到环境、并拿到唯一凭据。

### 2.2 硬指标

| 编号  | 硬指标                                                                                                                                                                                                                                                                                                                                                                                  | 度量口径                                                                                  |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| M1-1  | 注册链路端到端可用（Manifest → 注册 → 拿凭证），**p99 < 300ms**                                                                                                                                                                                                                                                                                                                         | 预发环境连续 1000 次注册压测的 p99 端到端时延                                             |
| M1-2  | Manifest 校验耗时 **p99 < 50ms**（含 12 条 `x-platform-rules` 全量校验）                                                                                                                                                                                                                                                                                                                | 校验器埋点直方图                                                                          |
| M1-3  | 注册幂等正确：同 agent + 同 version + 同 `manifest_hash` → **HTTP 200 且 `idempotent=true`**，不返回 `20002`                                                                                                                                                                                                                                                                            | 契约测试用例 TC-REG-IDEM-1                                                                |
| M1-4  | 版本冲突正确：同 agent + 同 version + **不同** `manifest_hash` → `20002`（HTTP 409）                                                                                                                                                                                                                                                                                                    | TC-REG-IDEM-2                                                                             |
| M1-5  | 同 `Idempotency-Key` + 不同 body → `10010`（HTTP 409）                                                                                                                                                                                                                                                                                                                                  | TC-IDEM-KEY-1                                                                             |
| M1-6  | 入向 Agent Key 明文**仅在注册响应返回一次**（C-69），后续 `listCredentials` 100% 不返回明文或哈希                                                                                                                                                                                                                                                                                       | TC-CRED-LEAK-1                                                                            |
| M1-7  | Manifest 非法输入的判定准确率 **100%**：每条违规至少命中一个预期错误码（`20001`/`20006`/`20007`/`20016`/`20017`/`20015`）                                                                                                                                                                                                                                                               | ≥ 15 组正反样例全部符合预期                                                               |
| M1-8  | 名称唯一性按**租户**判定：同租户重名 → `20005`；跨租户同名 → **允许**（C-06）                                                                                                                                                                                                                                                                                                           | TC-REG-NAME-1 / TC-REG-NAME-2                                                             |
| M1-9  | 平台侧失败 **100% 为非 2xx HTTP**（`code → HTTP` 是函数）                                                                                                                                                                                                                                                                                                                               | 契约测试遍历全部码表条目                                                                  |
| M1-10 | 注册失败率（5xx）**< 0.1%**，滚动 7 天                                                                                                                                                                                                                                                                                                                                                  | 平台指标 `agent_call_total{result="platform_error"}`                                      |
| M1-11 | 接入手册可执行：按 [接入手册](../engineering/runbooks/onboarding-agent.md) 全流程走一遍，无人工干预                                                                                                                                                                                                                                                                                     | 走查，全部步骤通过                                                                        |
| M1-12 | 版本生命周期正确：废弃版本写入 `deprecate_after`、退役版本写入 `retire_after`；`status` 流转 `active → deprecated → retired`                                                                                                                                                                                                                                                            | TC-VER-DOM-3 / TC-VER-APP-2 / TC-VER-APP-5                                                |
| M1-13 | 生命周期日期语义：`deprecate_after` / `retire_after` 按 **UTC 日历日**判定、**当日结束时刻到期**；`retire_after ≤ deprecate_after` 判为配置错误并**忽略** `retire_after`                                                                                                                                                                                                                | TC-VER-DOM-1 / TC-VER-DOM-2 / TC-VER-DOM-6                                                |
| M1-14 | 退役引用守卫（LF-09）：`retire_after` 到期但版本仍被 `enabled` 部署引用 → **不自动退役**，记一条 `outcome=blocked` 的 `agent_version.retire` 审计且**去重**；解除引用后再次读取 → 正常退役                                                                                                                                                                                              | TC-VER-DOM-4 / TC-VER-APP-3                                                               |
| M1-15 | 灰度权重可写且可审计：权重经 `PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}` 调整后**立即生效**并落 `deployment.update` 审计；越界 → `10001`（**报错不截断**）；字段省略 → 不改                                                                                                                                                                         | TC-DEP-APP-2 / TC-DEP-HTTP-1 / TC-DEP-HTTP-2                                              |
| M1-16 | 期望态迁移按**部署粒度**：启用 / 禁用经 `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/{enable,disable}` 迁移**单条部署**的期望态；落 `deployment.enable` / `deployment.disable` 审计（`resource_type = deployment`）；非法迁移 → `20012` 且 `details` 含 `current_state` / `attempted_action` / `allowed_actions`；灰度期停旧部署**不影响**同环境新部署 | TC-DEP-STATE-DOM-1 / TC-DEP-STATE-APP-2 / TC-DEP-STATE-APP-4 / TC-DEP-STATE-HTTP-1        |
| M1-17 | 目标态幂等与乐观锁：目标态已达成时返回 **HTTP 200** 且 `data.changed = false`，**不写库、不写审计**；并发修改导致乐观锁未命中时**重读**并按真实态报 `20012`，**不覆盖**对方意图                                                                                                                                                                                                         | TC-DEP-STATE-DOM-2 / TC-DEP-STATE-APP-3 / TC-DEP-STATE-APP-5 / TC-DEP-STATE-REPO-2        |
| M1-18 | 自举凭证发放可用：租户级 bootstrap key 的签发 / 列举 / 吊销三端点闭环；明文**仅签发响应返回一次**，列表与审计 100% 不含明文；有效期上限由 `AUTH_BOOTSTRAP_KEY_TTL_SEC` 定死，请求体只接受**更早**的 `expires_at`；吊销**立即生效**且**不**级联到已签发的 Agent Key；三个权限点**只授予 `project_owner`**                                                                                | TC-BOOT-DOM-2 / TC-BOOT-APP-1 / TC-BOOT-APP-5 / TC-BOOT-HTTP-4                            |
| M1-19 | 观测态闭环：心跳 / 状态上报两条路径**只写证据**、不改 `agent_instances.health_status`；Health Evaluator 按 `status_report > heartbeat > probe` 裁决，规则 -1（人工下线）优先级最高；人工下线走 `manually_offlined` **状态位**（`offlineAgent` 置位 / `onlineAgent` 清除，心跳与状态上报**无权**清除）；无 `project_id` 的端点上 `ctx.project_id` 恒为空串且 fail-closed                 | TC-HEALTH-DOM-1 / TC-HEALTH-DOM-10 / TC-HEALTH-APP-1 / TC-HEALTH-APP-5 / TC-HEALTH-HTTP-4 |

### 3.3 验收方式

- 契约测试套件全绿（见 [契约测试](../engineering/testing/contract-testing.md)）。
- 预发跑 k6 注册场景（见 [容量测试](../engineering/capacity-testing.md)）。
- 走一遍 [智能体接入手册](../engineering/runbooks/onboarding-agent.md) 的全部步骤，无人工干预。

### 3.4 阻塞项

| 阻塞项                          | 影响                  | 解除条件                                        |
| ------------------------------- | --------------------- | ----------------------------------------------- |
| `capabilities` 派生索引重建时机 | M1-7 判定依赖派生索引 | 与 `agent_versions.manifest` 同事务重建（C-49） |

> **已解除**：`agent_bootstrap` 类型的租户级 key 发放流程（原先阻塞 M1-1 压测，因为没有凭据）
> 已由**切片 C** 定义并实现——发放接口见 `POST /v1/projects/{project_id}/bootstrap-credentials`
> （[OpenAPI](../contracts/openapi.yaml) 的 `createBootstrapCredential`），
> 有效期上限 `AUTH_BOOTSTRAP_KEY_TTL_SEC`，规则见 [认证与安全 §5.4.1](../security/auth-security.md)，
> 硬指标见 M1-18。

### 2.5 M1 出口判定（2026-12-19 实测）

> 下表是**逐条实测**的结论，不是"感觉做完了"。每行的证据都能在门禁输出里找到。
> 判定口径见 [VERIFICATION.md](../../VERIFICATION.md) §17（V-17）与 §19（限制表）。

| 编号  | 状态          | 证据与结论                                                                                                                                                                                                                                                                                                                                                                                             |
| ----- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M1-1  | ❌ **未达标** | **本地档**注册端到端 p99 = **2035.76 ms**（2026-12-19 实测，机器同时跑着 15 个容器）＞ 300 ms 基线；同日 2026-12-17 在空闲机器上是 **575.80 ms**——两次差 3.5 倍，是**机器负载**差异。根因已定位到 **argon2id**（每次注册签发一把 Agent Key，单次哈希 271 ~ 1172 ms，`UV_THREADPOOL_SIZE=16` 时 781 ms）；平台自身开销（Manifest 校验 0.139 ms）不是瓶颈。**验收环境（预发 + 连续 1000 次）本机不具备** |
| M1-2  | ✅ 达标       | 进程内 `validateManifest` p99 = **0.139 ms**（基线 50 ms，2000 样本 + 200 次预热）——`CAP-LIVE-7`                                                                                                                                                                                                                                                                                                       |
| M1-3  | ✅ 达标       | `TC-REG-IDEM-1`                                                                                                                                                                                                                                                                                                                                                                                        |
| M1-4  | ✅ 达标       | `TC-REG-IDEM-2`                                                                                                                                                                                                                                                                                                                                                                                        |
| M1-5  | ✅ 达标       | `TC-IDEM-KEY-1`                                                                                                                                                                                                                                                                                                                                                                                        |
| M1-6  | ✅ 达标       | `TC-CRED-LEAK-1`（`listCredentials` 100% 不含明文与哈希）                                                                                                                                                                                                                                                                                                                                              |
| M1-7  | ✅ 达标       | 样例语料 **7 正 / 30 反**全部命中预期错误码；**12 条** `x-platform-rules` 与样例双向绑定（V6 / V7）                                                                                                                                                                                                                                                                                                    |
| M1-8  | ✅ 达标       | `TC-REG-NAME-1` / `TC-REG-NAME-2`                                                                                                                                                                                                                                                                                                                                                                      |
| M1-9  | ✅ 达标       | V1 / V2 / V3：**64 个码**全部唯一且 `code → HTTP` 是函数（平台侧失败 100% 非 2xx）                                                                                                                                                                                                                                                                                                                     |
| M1-10 | ⚠️ **部分**   | **本地口径**错误率 0.0000 < 0.1%（`CAP-LIVE-9`）；但指标原文要求的是"**滚动 7 天**"的平台指标，**本地无生产数据**，不能宣称达标                                                                                                                                                                                                                                                                        |
| M1-11 | ✅ 达标       | 接入手册全流程走查 = 演示链路 `DF-1 ~ DF-11`（真实 compose 栈，**11/11 PASS**，含注册 / 凭证 / 心跳 / 调用 / 异步任务终态）                                                                                                                                                                                                                                                                            |
| M1-12 | ✅ 达标       | `TC-VER-DOM-3` / `TC-VER-APP-2` / `TC-VER-APP-5`                                                                                                                                                                                                                                                                                                                                                       |
| M1-13 | ✅ 达标       | `TC-VER-DOM-1` / `TC-VER-DOM-2` / `TC-VER-DOM-6`                                                                                                                                                                                                                                                                                                                                                       |
| M1-14 | ✅ 达标       | `TC-VER-DOM-4` / `TC-VER-APP-3`（退役引用守卫 LF-09）                                                                                                                                                                                                                                                                                                                                                  |
| M1-15 | ✅ 达标       | `TC-DEP-APP-2` / `TC-DEP-HTTP-1` / `TC-DEP-HTTP-2`                                                                                                                                                                                                                                                                                                                                                     |
| M1-16 | ✅ 达标       | `TC-DEP-STATE-DOM-1` / `APP-2` / `APP-4` / `HTTP-1`                                                                                                                                                                                                                                                                                                                                                    |
| M1-17 | ✅ 达标       | `TC-DEP-STATE-DOM-2` / `APP-3` / `APP-5` / `REPO-2`                                                                                                                                                                                                                                                                                                                                                    |
| M1-18 | ✅ 达标       | `TC-BOOT-DOM-2` / `APP-1` / `APP-5` / `HTTP-4`                                                                                                                                                                                                                                                                                                                                                         |
| M1-19 | ✅ 达标       | `TC-HEALTH-DOM-1` / `DOM-10` / `APP-1` / `APP-5` / `HTTP-4`                                                                                                                                                                                                                                                                                                                                            |

**出口判定**：19 条硬指标中 **17 条达标**，**M1-1 未达标**（本地档性能，验收环境缺失），**M1-10 只过了本地口径**。
按里程碑自己的口径（§2.3 要求"预发跑 k6 注册场景"），**M1 尚不能宣布完成**；
差的是**一次在验收档位上的注册压测**，不是功能。

> **M1-1 的两条候选解法**（都还没做，需要 ADR）：
> ① **签发策略**：Agent Key 的 argon2id 成本是**每注册一次**付一次，而幂等重放**不签发**——
> 可以在压测口径里区分"首签"与"重放"（当前口径是全量首签）；
> ② **成本参数**：argon2id 的 `m/t/p` 是**安全参数**，降它等于降安全（ES-84 禁止把生产参数与测试成本混为一谈），
> 所以只能在**预发档**用生产参数测，不能在本机降参取巧。

---

## 3. M2 —— 调用与运行时

### 3.1 目标

平台能把一次调用正确路由到正确的智能体版本，正确归一化响应，正确记账。

### 3.2 硬指标

| 编号  | 硬指标                                                                                                                                                       | 度量口径                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M2-1  | 同步调用端到端 **p99 < 500ms**（不含智能体自身业务耗时，只计平台开销）                                                                                       | 平台侧 `duration_ms` 扣减智能体自报耗时的差值，7 天滚动                                                                                                                 |
| M2-2  | 平台路由开销 **p99 < 50ms**                                                                                                                                  | 网关入站到转发出去的差值（**载体已就位**：响应头 `X-Platform-Route-Overhead-Ms` + k6 `steady_route_overhead`；**实栈结论未做**，见 §3.6 与 [OI-11](../open-issues.md)） |
| M2-3  | 灰度分流偏差 **≤ ±2%**（配置 80/20，实测落在 78~22）                                                                                                         | `call_records.hit_weight` 加权统计，采样 ≥ 10000 次                                                                                                                     |
| M2-4  | 智能体侧 `HTTP 200 + 非 0 code` 被 Adapter **100% 归一化**为平台侧非 2xx（ADR-0008 / C-53）                                                                  | Adapter 契约测试两套（native / adapted）全绿                                                                                                                            |
| M2-5  | 输出 schema 校验：`data` 不符合 `output_schema` → `30013`，**误判率 0**                                                                                      | `TC-ADAPT-DOM-4`                                                                                                                                                        |
| M2-6  | 统一包络字段集**恒为 6 项**：`code`/`message`/`data`/`trace_id`/`request_id`/`timestamp`；失败时 `data` 恒为 `null`                                          | 包络 schema 校验 100% 通过                                                                                                                                              |
| M2-7  | 异步任务：受理返回 `task_id` + `poll_url`，**24h** 未完成置 `timeout` 并返回 `30009`                                                                         | `TC-INVOKE-APP-9` / `TC-TASK-APP-12` / `TC-ASYNC-DOM-5`                                                                                                                 |
| M2-8  | 流式（SSE）事件序列 100% 满足：非 `start` 开头、`seq` 单调递增、以 `end` 或 `error` 收尾；违规 → `30015`                                                     | `TC-STREAM-DOM-1` ~ `9` / `TC-STREAM-APP-4` ~ `5`                                                                                                                       |
| M2-9  | 调用流水完整率 **100%**：每次调用都有 `call_records` 记录，且含 `version_id` / `hit_weight` / `tenant_id`                                                    | 对账脚本：请求数 vs 落库数                                                                                                                                              |
| M2-10 | `adapted` 模式的适配逻辑住在**独立进程** `apps/adapter-runtime`；内部 RPC 端点**不进对外 OpenAPI**、只经内部令牌可达；生效超时**平台侧算一次**（宿主不重算） | `TC-ADAPTER-RPC-1~11` + `TC-ADAPTER-SVC-1~7` 全绿；`openapi.yaml` 中**无** `/internal/**` 路径                                                                          |
| M2-11 | 适配器宿主进程**单列覆盖率门槛**：行 ≥ 80% / 分支 ≥ 75% / 函数 ≥ 70% / 语句 ≥ 80%（`apps/adapter-runtime` 不再只受全局门槛约束）                             | `jest.config.ts` 的 `coverageThreshold` 含 `./apps/adapter-runtime/` 一项；`pnpm test:coverage` 通过                                                                    |

### 2.3 验收方式

- Adapter 契约测试（native 与 adapted 各一套）全绿。
- 适配器宿主的内部 RPC 契约测试（`TC-ADAPTER-RPC-*` / `TC-ADAPTER-SVC-*`）全绿，且对外 OpenAPI 中**没有**内部 RPC 路径。
- 适配器宿主进程**单列覆盖率门槛**已生效（`jest.config.ts` 的 `./apps/adapter-runtime/` 一项）。
- 灰度比例对账脚本执行 ≥ 10000 次调用后自动判定。
- SSE 协议违规用例逐条注入。

### 2.4 阻塞项

| 阻塞项                                 | 影响               | 解除条件                                         |
| -------------------------------------- | ------------------ | ------------------------------------------------ |
| 智能体侧统一包络 schema 未下发到接入方 | M2-4/M2-6 无法验证 | 随 Manifest 发布 `response-envelope.schema.json` |
| 灰度随机算法未在 SDK 侧统一            | M2-3 偏差不可归因  | 平台侧实现，SDK 不参与路由                       |

### 3.5 M2 阶段进度（2026-12-31 更新）

**M2 的 11 条硬指标里，9 条已经拿到可判定的证据**（M2-3 ~ M2-11），
**1 条只过了功能面**（M2-1 同步调用时延，性能面要**验收档位**的 7 天滚动数据），
**1 条的测量载体已经落地、但实栈结论仍未做**（M2-2 平台路由开销——载体由 [C-152](../conflict-ledger.md)
裁决并落地，**p99 < 50ms 的实栈数字**仍要**验收档位**的运行环境）。
下表只记录**已落地的切片**与它对硬指标的前置作用。

| 已落地内容     | 端点                                                                                                    | 用例系列                                                                                  | 对硬指标的作用                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 同步调用       | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`                                               | `TC-INVOKE-APP-1` ~ `15`、`TC-INVOKE-HTTP-1` ~ `8`                                        | M2-1 的**功能面**、M2-9 的**流水落库**（`version_id` / `hit_weight` 逐条断言）   |
| 路由开销载体   | **无对外端点**（中间件打点 → 响应头 `X-Platform-Route-Overhead-Ms`）                                    | `TC-ROUTE-OVH-1` ~ `12`；k6 `steady_route_overhead`                                       | M2-2 的**测量载体与口径**（**实栈 p99 结论未做**）                               |
| 灰度选路       | **无 HTTP 端点**（`packages/agent-runtime` 的 `selectDeployment`）                                      | `TC-GRAY-DOM-1` ~ `6`；实栈 `TC-ROLLOUT-LIVE-3`                                           | M2-3（归一化加权随机 + 偏差自动判定）                                            |
| Adapter 归一化 | `POST .../invoke`（`adapted` 模式，宿主 `apps/adapter-runtime`）                                        | `TC-ADAPT-DOM-1` ~ `6`、`TC-ADAPTER-EXEC-1` ~ `4`                                         | M2-4（错误归一化）、M2-5（输出 schema）、M2-6（包络 6 字段恒定）                 |
| 异步任务       | `POST .../invoke`（`options.async=true`）、`GET /v1/tasks/{task_id}`、`POST /v1/tasks/{task_id}/cancel` | `TC-INVOKE-APP-9`、`TC-TASK-APP-1` ~ `14`、`TC-TASK-HTTP-1` ~ `7`、`TC-ASYNC-DOM-1` ~ `6` | M2-7（受理三字段 + 24h 上限 → `timeout` + `30009`）                              |
| 流式（SSE）    | `POST .../invoke/stream`                                                                                | `TC-STREAM-DOM-1` ~ `9`、`TC-STREAM-APP-1` ~ `11`、`TC-STREAM-HTTP-1` ~ `5`               | M2-8（序列 100% 合规，违规 → `30015`）                                           |
| 适配器宿主进程 | **无对外 HTTP 端点**（独立进程 `apps/adapter-runtime`，内部 RPC 只经内部令牌可达）                      | `TC-ADAPTER-RPC-1` ~ `11`、`TC-ADAPTER-SVC-1` ~ `7`、`TC-ADAPTER-HOST-1` ~ `16`           | M2-10（内部 RPC 不进对外 OpenAPI、生效超时平台侧算一次）                         |
| 单列覆盖率门槛 | **无端点**（`jest.config.ts` 的 `coverageThreshold`）                                                   | —                                                                                         | M2-11（`./apps/adapter-runtime/` 独立门槛：行 80 / 分支 75 / 函数 70 / 语句 80） |

> **口径提醒（M2-1 / M2-2 是两条性能指标，本地档判不出结论）**：
> M2-1 的口径是「平台侧 `duration_ms` **扣减**智能体自报耗时」的 **7 天滚动**值——
> 它要的是**生产数据**，本地档既没有 7 天，也没有智能体自报耗时。
> k6 脚本里**有** `steady_invoke` 场景（场景表已把 M2-1 登记在它名下），
> 但它是**端到端**数字、含智能体自身耗时，**不能**当 M2-1 的结论；
> 本轮只跑了稳态两段式（`steady_baseline` / `steady_load`），**没有**跑 `steady_invoke`。
>
> **M2-2（网关入站到转发出去的差值 p99 < 50ms）的载体已经落地，实栈结论仍未做**：
> 差值的**算法**（中间件打点 → 转发前取点）与**载体**（响应头 `X-Platform-Route-Overhead-Ms`
>
> - k6 `steady_route_overhead` 场景）都已落地，由 `TC-ROUTE-OVH-1` ~ `12` 守住
>   （[C-152](../conflict-ledger.md) 裁决，[OI-11](../open-issues.md) 已裁决）；
>   [验收标准 §3](../engineering/testing/acceptance-criteria.md) 里它的「关联用例」也不再是空的。
>   但 **p99 < 50ms 的实栈数字仍未产出**——那需要**验收档位**的运行环境，
>   与 [OI-10](../open-issues.md) 是**同类环境前提**（**不同指标**）。

### 3.6 M2 出口判定（2026-12-31 实测）

> 下表是**逐条实测**的结论，不是"感觉做完了"。每行的证据都能在门禁输出或实栈报告里找到。
> 判定口径见 [VERIFICATION.md](../../VERIFICATION.md) §51（V-50）。
> 标记：**✅ 达标** / **⚠️ 部分**（有证据但口径不完整或依赖实栈）/ **❌ 未达标**（无证据或无载体）。

| 编号  | 状态        | 证据与结论                                                                                                                                                                                                                                                                                                                                                                                        |
| ----- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M2-1  | ⚠️ **部分** | **功能面 ✅**：`TC-INVOKE-APP-1` ~ `15` / `TC-INVOKE-HTTP-1` ~ `8` 全绿。**性能面未验收**：口径要 7 天滚动的生产数据，本地档没有；k6 `steady_invoke` 场景**存在但本轮未跑**                                                                                                                                                                                                                       |
| M2-2  | ⚠️ **部分** | **载体 ✅**：差值口径（中间件入站打点 → 转发前取点，**不含**智能体耗时）与载体（响应头 `X-Platform-Route-Overhead-Ms` + k6 `steady_route_overhead` 场景，`p(99)<50`）均已落地，由 `TC-ROUTE-OVH-1` ~ `12` 守住（[C-152](../conflict-ledger.md) / [OI-11](../open-issues.md) 已裁决）。**实栈结论未做**：p99 < 50ms 的数字仍需**验收档位**的运行环境——**载体存在 ≠ 指标已验收**（规则 **CT-131**） |
| M2-3  | ✅ 达标     | 实现层 `TC-GRAY-DOM-1` ~ `6`（归一化加权随机、权重为 0 不接流量、只在 `enabled` 间选路）；契约层 `TC-GRAY-WEIGHT-1` / `TC-GRAY-HIT-1` / `TC-GRAY-DEVIATION-1`；**实栈** `TC-ROLLOUT-LIVE-3`：样本 **10000** 次、分流偏差 **0.420%**（上限 ±2%；演练用 **90/10** 权重，判据与 §3.2 的 80/20 同为 ±2%）                                                                                             |
| M2-4  | ✅ 达标     | `TC-ADAPT-DOM-2`（智能体侧 200 + 非 0 code 被归一化为平台侧非 2xx）+ `TC-ADAPTER-EXEC-1` ~ `4`                                                                                                                                                                                                                                                                                                    |
| M2-5  | ✅ 达标     | `TC-ADAPT-DOM-4`（输出 schema 校验，误判率 0）；非法包络 → `30005` 由 `TC-ADAPT-DOM-6` 兜住                                                                                                                                                                                                                                                                                                       |
| M2-6  | ✅ 达标     | `TC-ADAPT-DOM-5`（包络字段集恒为 6 项，失败时 `data` 恒为 `null`）                                                                                                                                                                                                                                                                                                                                |
| M2-7  | ✅ 达标     | `TC-INVOKE-APP-9`（受理返回 `task_id` + `poll_url`，`data` 恒为三项）+ `TC-TASK-APP-12`（超过 24h → `timeout` + `30009`）+ `TC-ASYNC-DOM-5`（24 小时上限）                                                                                                                                                                                                                                        |
| M2-8  | ✅ 达标     | `TC-STREAM-DOM-1` ~ `9`（首个事件必须是 `start` / `seq` 严格递增 / 必须以 `end` 或 `error` 收尾 / `ping` 不推进 `seq`）+ `TC-STREAM-APP-4` ~ `5`（违规 → `30015`）+ `TC-STREAM-HTTP-1` ~ `5`                                                                                                                                                                                                      |
| M2-9  | ✅ 达标     | **实栈** `CAP-LIVE-17`：落库 **5068** == 成功 **5068**、平台提前拒绝 **0**（口径见 C-149）；**字段面**：`TC-INVOKE-APP-1` 逐条断言 `version_id` / `hit_weight`，契约层 `TC-GRAY-HIT-1` 断言落库条数 == 请求数                                                                                                                                                                                     |
| M2-10 | ✅ 达标     | `TC-ADAPTER-RPC-1` ~ `11` + `TC-ADAPTER-SVC-1` ~ `7` + `TC-ADAPTER-HOST-1` ~ `16`；**对外 OpenAPI 中 `/internal/**` 路径 0 命中**（`docs/contracts/openapi.yaml` 全文）                                                                                                                                                                                                                           |
| M2-11 | ✅ 达标     | `jest.config.ts` 的 `coverageThreshold` 含 `"./apps/adapter-runtime/": { lines: 80, branches: 75, functions: 70, statements: 80 }`；实测分支覆盖率 **90.41%** ≥ 75%，门禁 `test:coverage` 通过                                                                                                                                                                                                    |

**出口判定**：11 条硬指标中 **9 条达标**（M2-3 ~ M2-11），**M2-1 只过了功能面**（性能面待验收档位），
**M2-2 的测量载体已就位、实栈结论未做**。
按 §3.3 的验收方式（Adapter 契约测试全绿 + 灰度对账 ≥ 10000 次 + SSE 违规注入），**M2 的功能面已经全绿**；
差的是**两条性能指标**——两条**都**卡在**同一个环境前提**上：**验收档位**的运行环境。

> **M2-2 的载体已落地（[C-152](../conflict-ledger.md) 裁决，候选 A）**：
> ① **测量窗口** = 中间件的入站时刻 → 转发给智能体**之前**的出站时刻，
> 因为转发发生在智能体开始干活**之前**，这个窗口**天然不含**智能体自身耗时；
> ② **载体** = 响应头 `X-Platform-Route-Overhead-Ms`（**仅**同步调用端点回带）——
> **不与** M2-1 的 `call_records.duration_ms` 共用字段（那个字段**含**智能体耗时，共用会把两条口径**混成一条**），
> 也**不新增数据库列**；
> ③ **缺省即「未测量」**，**不得**当成 `0`——异步受理、幂等重放、流式端点与内部发起的入口**一律不带**该头；
> ④ **载体存在 ≠ 指标已验收**：p99 < 50ms 的**实栈结论仍未产出**，所以 M2-2 记 **⚠️ 部分**而不是 ✅
> （规则 **CT-131** / AC-01：无证据的 PASS 判为 FAIL）。

---

## 4. M3 —— 观测与告警

### 4.1 目标

每一次调用都能被观测到，每一次异常都能被告警发现，每一次告警都能被定位到链路。

### 4.2 硬指标

| 编号  | 硬指标                                                                                                                                                                                          | 度量口径                                                                                                                             |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| M3-1  | 指标目录与 `openapi.yaml` 的 `getAgentMetrics` 枚举**完全一致**（8 个），无多余无缺失                                                                                                           | 逐项比对                                                                                                                             |
| M3-2  | 指标标签集为**闭集**，且高基数属性（`trace_id`/`span_id`/`request_id`）**0 次**出现在指标标签中                                                                                                 | 标签白名单校验器 0 违规                                                                                                              |
| M3-3  | SLI 可用性 **≥ 99.9%**（30 天滚动），错误预算消耗 **< 50%**                                                                                                                                     | 见 [SLO 与观测](../engineering/observability-slo.md)                                                                                 |
| M3-4  | `p99_latency_ms` 的 SLO 目标 **< 1000ms**                                                                                                                                                       | Prometheus 直查 `agent_call_duration_ms`                                                                                             |
| M3-5  | 告警规则与平台能力名**一一对应**：7 个能力名（`error_rate`/`p99_latency_ms`/`qps`/`heartbeat_lost`/`offline_duration_sec`/`inflight`/`task_fail_rate`）各自**唯一** PromQL 语义，用户不可自定义 | `alert_rules.expr` 只读校验                                                                                                          |
| M3-6  | 告警链路：规则触发 → `alerts` 实例落库 → 通知发出，**p99 < 60s**                                                                                                                                | **两段时延**（C-148）：**触发后链路时延**（决策 → 落库 + 通知）< 60s 为判据；**端到端发现时延**（指标越限 → 落库）≤ N × 周期为结构界 |
| M3-7  | 链路闭合率 **≥ 99%**：平台入口生成的 `trace_id` 能在时序后端查到对应 span                                                                                                                       | 抽样 1000 条 `call_records.trace_id`                                                                                                 |
| M3-8  | 调试调用**不污染** SLA：`call_kind='debug'` 在 `error_rate` / `p99_latency_ms` 聚合中被 100% 排除（C-60）                                                                                       | PromQL 断言                                                                                                                          |
| M3-9  | 日志查询强制脱敏：抽样 1000 条返回日志，**0 条**命中 `LOG_REDACT_FIELDS` 中的敏感字段值                                                                                                         | 脱敏回归测试                                                                                                                         |
| M3-10 | 跨租户指标越权 **0 次**：非本租户标签值在查询结果中被剔除（C-30）                                                                                                                               | `metric_query` 越权用例全绿                                                                                                          |

### 4.3 验收方式

- 按 [SLO 与观测](../engineering/observability-slo.md) 中的 SLI 查询语句逐条执行并记录。
- 告警演练：人为触发 5 类告警，核对 `alerts` 表实例与通知。
- 链路闭合抽样脚本。

### 4.4 阻塞项

| 阻塞项                                                  | 影响                         | 解除条件                                                            |
| ------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------- |
| 智能体侧未直连 OTel Collector / Prometheus（C-57）      | M3-7 链路闭合率不足          | Manifest `observability` 声明位为 `true` 且接入方完成直连           |
| `metric_query` 未强制注入租户过滤                       | M3-10 无法保证               | 过滤逻辑下沉到服务端（C-30）                                        |
| 告警引擎的**实栈端到端闭环**未验证（ADR-0018 第 11 项） | M3-6 的「p99 < 60s」无法保证 | 「写入指标 → 等待 60s 周期 → 断言 `alerts` 出现实例」的实栈自检通过 |

> **已解除**（2026-12-31）：实栈自检 `TC-ALERT-E2E-1` ~ `TC-ALERT-E2E-17` **17/17 PASS**——
> 自起 PostgreSQL 16 + Prometheus（开 remote-write 接收）+ OTel Collector，
> 夹具走**和真实智能体一样的写入路径**（OTLP → collector → remote write → Prometheus），
> 引擎是**真实的 `apps/worker-alert` 子进程**，通知对端是**真的 HTTP 接收器**。
> 解除条件原文要求的"写入指标 → 等待 60s 周期 → 断言 `alerts` 出现实例"逐条被断言到了。
> 时延口径按 [C-148](../conflict-ledger.md) 拆成两段：
> **端到端发现时延**实测 **122660ms**（结构界 `≤ N × 周期 = 120s`）、
> **触发后链路时延**实测 **30ms**（M3-6 判据 **< 60s**）。
> **实测值随运行波动**：本轮共跑了 4 次，端到端发现时延落在 **122331ms ~ 122938ms**、
> 触发后链路时延落在 **26ms ~ 55ms**——**单次样本，不是 p99**（见 §4.5）。
> 落点：`apps/worker-alert/test/live/alert-e2e.live-check.ts`、
> [告警规则 §13.5](../platform/alert-rules.md)。

### 4.5 M3 阶段进度（2026-12-31 更新）

**M3 的 10 条硬指标尚未整体验收**——SLI/SLO 看板还没实现；
告警链路的**实栈端到端闭环**已于 2026-12-31 闭合（见本节末尾）。
告警**引擎**（评估循环）已于 2026-12-24 落地（`apps/worker-alert`），
`metric_series` 物理表按 [ADR-0018](../adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
**裁决不建**（改为走平台指标查询路径）。下表只记录**已落地的切片**
与它对硬指标的前置作用。

| 已落地内容    | 端点                                                          | 用例系列                                                                                   | 对硬指标的作用                                                                   |
| ------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| 调用流水列表  | `GET /v1/projects/{project_id}/calls`                         | `TC-CALLQ-*` / `TC-CALLQ-HTTP-*` / `TC-OBS-REPO-*`                                         | M3-4 / M3-8 的**数据源**已就位（p99 与 debug 隔离可基于它判定）                  |
| 调用链详情    | `GET /v1/calls/{trace_id}`                                    | `TC-CALLQ-*` / `TC-CALLTRACE-SCOPE-*` / `TC-OBS-REPO-*`                                    | M3-7 的**平台侧**一半已就位；另一半依赖 trace 后端（见下）                       |
| 审计事件列表  | `GET /v1/projects/{project_id}/audit-events`                  | `TC-AUDQ-HTTP-*` / `TC-OBS-REPO-*`                                                         | 治理类端点的读侧就位（写侧与产品化属阶段 4）                                     |
| 告警规则 CRUD | `GET/POST/PATCH/DELETE /v1/projects/{project_id}/alert-rules` | `TC-ALERTRULE-*` / `TC-ALERT-HTTP-*` / `TC-ALERT-REPO-*`                                   | M3-5 的**规则侧**已就位（`expr` 平台预置、用户不可自定义）                       |
| 告警实例列表  | `GET /v1/projects/{project_id}/alerts`                        | `TC-ALERT-*` / `TC-ALERT-HTTP-*` / `TC-ALERT-REPO-*`                                       | M3-6 的**读侧**已就位（实例来源已于 2026-12-31 由引擎实栈闭环钉死）              |
| 告警确认      | `POST /v1/alerts/{alert_id}/ack`                              | `TC-ALERT-*` / `TC-ALERT-HTTP-*` / `TC-ALERT-ASM-*`                                        | 告警处置链路的**确认**环节已就位（幂等 + 终态 409 + 审计只写一条）               |
| 智能体指标    | `GET /v1/projects/{project_id}/agents/{agent_id}/metrics`     | `TC-METRIC-DOM-*` / `TC-METRIC-ASM-*` / `TC-METRIC-PROM-*` / `TC-METRIC-HTTP-*`            | M3-1 / M3-2 / M3-10 的**读侧**已就位（指标目录闭集 + 标签闭集 + 租户过滤两段式） |
| 智能体日志    | `GET /v1/projects/{project_id}/agents/{agent_id}/logs`        | `TC-LOG-DOMAIN-*` / `TC-LOG-APP-*` / `TC-LOG-INFRA-*` / `TC-CAP-REPO-*` / `TC-LOG-HTTP-*`  | M3-9 的**读侧**已就位（出参前脱敏 + 租户过滤两段式）                             |
| 告警评估引擎  | **无 HTTP 端点**（独立进程 `apps/worker-alert`，周期 60s）    | `TC-ALERT-*`（**174** 条）+ `TC-METRIC-INST-*`（**14** 条）+ `TC-ALERT-E2E-*`（**17** 条） | M3-6 的**生产侧**已就位并**实栈闭环**：规则 → 条件判定 → 实例落库 → 通知 → 事件  |

> **实栈已验证（`OR-1~OR-26`，2026-12-19）**：三个端点不止停在单测——
> `tools/contract-check/check_observability_read.py` 在真栈（真 PostgreSQL、真 Keycloak、
> 真鉴权链）上逐条断言：**数据范围**（`invoker` 看得到自己的 13 条、看不到他人的 0 条）、
> **角色边界**（`invoker` 读调用链 / 读审计都 `403 40004`）、404 与 403 不互相掩盖、
> 审计过滤与倒序、分页元数据。
>
> 实栈自检当场抓出并修掉了一个**真缺陷**：代码的 `ROLE_PERMISSIONS.invoker` 少了
> `call:read`，导致 RP-06 的数据范围过滤**永远不会被触发**（死代码）——
> 文档（矩阵 `✓※`）是对的，代码是错的。门禁之所以没发现，是因为权限矩阵校验
> 把带脚注的 `✓※` 当成"未授予"（CT-73）。

> **口径提醒（M3-7 尚未闭合）**：`getCallTrace` 返回的 `span_id` 是**平台自己的调用记录 id**
> （`call_…`），**不是** W3C span id——平台进程当前**没有**接入 OTel tracer provider。
> 所以本切片给的是"**平台自己记录的调用序列**"，不是完整的分布式链路。
> M3-7 的"链路闭合率 ≥ 99%"仍然**未达标**，解除条件是 §4.4 的第一行（智能体侧直连 + 平台接 trace 后端）。

> **告警管理切片已落地（2026-12-20）**：规则 CRUD + 实例列表 + ack 三个能力按四层实现完毕。
> 真库联调 `TC-ALERT-LIVE-1~14` **14/14 PASS**（自起 PostgreSQL 16、应用角色、真实 SQL）；
> 实栈自检 `AL-1~AL-23` **23/23 PASS**（真 PostgreSQL、真 Keycloak、真鉴权链）。
> 两条关键契约在真栈上被钉死：**ack 的幂等是"不写第二条审计"**（CT-76）——
> 重复确认保留第一个接手人，审计行数恒为 1；**表达式由平台预置**（CT-75）——
> 请求体带 `expr` 直接 `10001`，库里不残留 `[WINDOW]` 占位符。

> **口径提醒（M3-6 已闭合）**：本切片做的是"**给定一条告警实例，端点行为是否正确**"，
> **不是**"**引擎会不会产生这条告警**"——告警引擎（评估循环）当时**还没实现**，
> `metric_series` 数据源**也还没裁决**，已登记为 **OI-06**。
> 因此当时的实栈自检里的告警实例是 `psql` 直插的**夹具**。
> **当前进展**：引擎已于 2026-12-24 落地（见下「告警评估引擎切片」），
> **实栈端到端闭环已于 2026-12-31 验证通过**（见本节末尾），
> 因此"平台当前**不会自己产生**任何告警实例"这条保守默认**已不再成立**——
> 但控制台**仍不得伪造**告警实例（实例必须来自引擎的真实评估）。

> **指标读侧切片已落地（2026-12-20）**：`getAgentMetrics` 按四层实现完毕，
> 分层用例 `TC-METRIC-*` **41 条**全通过，实栈自检 `MR-1~MR-21` **21/21 PASS**。
> 关键在于夹具走的是**和真实智能体一样的写入路径**
> （OTLP/HTTP JSON → Collector → `prometheusremotewrite` → Prometheus），
> 因此"**collector 的名字映射与标签映射没跑偏**"这件事被真正证过——
> 实测确认 OTLP 指标名落库后**恰好**是 `agent_call_total`，
> 且 collector 额外加的 `job` 标签**不在**契约闭集里，已在出参前剔除。
> 租户隔离是**两段式**且**两段式断言**：先证明他租户 / 他智能体的序列
> **确实在** Prometheus 里，再证明平台**没返回**它（只断言后半段的话，
> 夹具推送静默失败也会绿）。
> 另新增机检门禁 **MC-1~MC-7**（`check_metric_catalog.py`）：
> 代码目录 / `openapi.yaml` / `observability.md` §4·§4.1 三方双向比对。
>
> **口径提醒（M3-7 仍未闭合、M3-4 口径已定）**：本切片给的是**时序后端里的**指标，
> 不是**分布式链路**——M3-7 的"链路闭合率 ≥ 99%"依赖 trace 后端接入，仍未达标；
> M3-4 的 `p99_latency_ms` 对外取 **`histogram_quantile(0.99, …)`**（CT-82），
> 与平台能力名 `p99_latency_ms` 的语义一致（C-29）。

> **日志读侧切片已落地（2026-12-20）**：`getAgentLogs` 按四层实现完毕，
> 分层用例 `TC-LOG-*` / `TC-CAP-REPO-*` **86 条**全通过（5 个套件）。
> 落点与用例编号见[契约测试 §11.18](../engineering/testing/contract-testing.md)；
> 规则 **CT-84 ~ CT-88** 同章登记。
>
> 这条链路比指标读侧多两个**不报错**的坑，都已在契约里钉死：
> ① **过滤条件只能走 LogQL 管道**（CT-84）——把结构化元数据写进 `{…}` 选择器
> 会**匹配不到任何 stream**，是**静默的空结果**；
> ② **级别只认 `agentvisor.level`**（CT-86）——Loki 的 `detected_level` 是它
> **自己从正文里猜**的，实测会把 `"handled error response"` 这类正常日志判成 `error`。
>
> 另有两处**形状上的已知边界**写进了文档而不是藏起来：
> offset 分页是在内存里**模拟**的（Loki 只有 `limit`，CT-87），
> 翻页深度受 `LOKI_QUERY_MAX_LIMIT` 约束，超出返回**空页**而不是报错；
> 未声明 `agentvisor.level` 的日志**不显示级别徽标**，也不进入按级别过滤的视图。
>
> **口径提醒（M3-9 的验收口径）**：M3-9 要求"抽样 1000 条返回日志，
> **0 条**命中 `LOG_REDACT_FIELDS` 中的敏感字段值"。本切片把脱敏做在**出参前**
> （CT-88），即**平台返回什么就已经是脱敏后的**——这条硬指标在平台侧成立；
> 但抽样 1000 条的规模仍依赖真实接入方的日志量，属阶段 4 的运营验收。

> **告警评估引擎切片已落地（2026-12-24）**：**M3-6 的生产侧**补齐——
> 独立进程 `apps/worker-alert`（周期 60s）+ 共享领域包 `packages/alert` +
> 指标取数包 `packages/metrics`。用例 `TC-ALERT-*` **174** 条 + `TC-METRIC-INST-*`
> **14** 条全通过，取数出口的区间查询另 **6** 条（`TC-METRIC-PROM-*`），
> 合计 **194** 条编号用例。落点与用例编号见[契约测试 §11.19](../engineering/testing/contract-testing.md)；
> 规则 **CT-100 ~ CT-104** 同章登记；运行形态见[告警规则 §12](../platform/alert-rules.md)；
> 落地检查清单见[告警规则 §13](../platform/alert-rules.md)。
>
> 这块最要紧的一条是**降级矩阵**——它决定"指标后端挂了"会被读成什么：
>
> | 查询结果               | 本轮处理              | 落库副作用                                  |
> | ---------------------- | --------------------- | ------------------------------------------- |
> | 有值且超阈值           | 推进去抖计数          | 未达 N 只加计数；达 N 建实例并写审计 / 事件 |
> | 成功但无结果（`null`） | 按 0 参与比较（R-40） | 照常推进                                    |
> | 查询抛错               | **本轮失败**（R-46）  | **零提交**                                  |
> | 目标集合为空           | **跳过**              | 不写                                        |
> | 目标 ID 校验失败       | **本轮失败**（R-47）  | 零提交                                      |
>
> "查询失败"与"条件不满足"必须是**两个**结果：把后端不可用读成"没超标"，
> M=3 的恢复去抖会在三轮后把**全平台**的 `firing` 实例判成 `resolved`。
>
> **口径提醒（M3-6 的实栈闭环已闭合，2026-12-31）**：此前本切片验证的是**引擎自身的判定与落库**，
> **不是**"从真实指标写入到 `alerts` 出现实例"的**跨进程端到端时延**。
> 该闭环已于 2026-12-31 在**实栈**上验证通过（真 PostgreSQL 16 + 真 Prometheus + 真 OTel Collector +
> 真 60s 周期 + **真实的 `apps/worker-alert` 子进程**），
> 用例 `TC-ALERT-E2E-1` ~ `TC-ALERT-E2E-17` **17/17 PASS**——
> [ADR-0018「后续需要做的」第 11 项](../adr/0018-alert-engine-evaluation-loop-and-metric-source.md) **已解除**，
> OI-06 的**解除条件 ④**随之解除（见 §4.4 的「已解除」）。
> 时延口径按 [C-148](../conflict-ledger.md) 拆成两段并**实测**：
> **端到端发现时延** **122660ms**（结构界 `≤ N × 周期 = 120s`）、
> **触发后链路时延** **30ms**（M3-6 判据 **< 60s**）。
> **实测值随运行波动**：本轮共跑了 4 次，端到端发现时延落在 **122331ms ~ 122938ms**、
> 触发后链路时延落在 **26ms ~ 55ms**——**单次样本，不是 p99**。
> 落点：`apps/worker-alert/test/live/alert-e2e.live-check.ts`、
> [告警规则 §13.5](../platform/alert-rules.md)。
>
> **保守默认 OQ-06 的边界随之收窄**：控制台告警列表**仍不得伪造实例**
> （实例必须来自引擎的真实评估），但"平台当前**不会自己产生**任何告警实例"这条默认
> **不再成立**——引擎在实栈上已能自己产生实例。

---

## 5. M4 —— 编排与治理

### 5.1 目标

多个智能体可以被编排成一条 DAG 并真正跑起来；平台的操作全部可审计。

### 5.2 硬指标

| 编号  | 硬指标                                                                                                                                                                                                                                                                                                                                                  | 度量口径                                                                                                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| M4-1  | 编排 DSL 校验：提交前发现全部非法图（环、悬空边、无 end 节点、引用不存在的智能体），**漏检率 0**                                                                                                                                                                                                                                                        | `TC-ORC-O01-1` ~ `O06-1` + `TC-ORC-EXPR-VALID-1` ~ `9`                                                                 |
| M4-2  | `run` 语义收窄为提交 workflow，返回 `{workflow_id, run_id, execution_id}`，平台**不执行**编排（ADR-0004 / C-41）                                                                                                                                                                                                                                        | `TC-ORC-RUN-1` + `TC-ORC-HTTP-5`：字段集**恰好**三项                                                                   |
| M4-3  | 执行态镜像延迟 **p95 < 3s**（`orchestration_executions.node_states` 相对 Temporal 真实状态）                                                                                                                                                                                                                                                            | 镜像新鲜度打点                                                                                                         |
| M4-4  | Temporal 不可用时 `run` 返回 `50008`，编排定义接口**不受影响**（只读定义仍可用）                                                                                                                                                                                                                                                                        | 故障注入测试                                                                                                           |
| M4-5  | 审计覆盖率 **100%**：所有写操作在 `audit_events` 留痕（含 `actor_id` / `action` / `resource_type` / `trace_id`）                                                                                                                                                                                                                                        | 对账脚本                                                                                                               |
| M4-6  | 配置继承正确：6 层（platform→tenant→project→environment→deployment→instance）**逐层 deep-merge，数组整体替换**（C-26）                                                                                                                                                                                                                                  | 配置合并用例集                                                                                                         |
| M4-7  | 事件总线 **at-least-once** 投递 + 消费端幂等：重复投递 0 次造成重复副作用                                                                                                                                                                                                                                                                               | outbox 去重键测试 + 消费端幂等测试                                                                                     |
| M4-8  | 依赖拓扑正确：`runtime_dep` 由调用链自动反填，`business_dep` 由 Manifest 声明，两者不混淆                                                                                                                                                                                                                                                               | `TC-TOPO-APP-1` ~ `12` / `TC-TOPO-HTTP-1` ~ `12`                                                                       |
| M4-9  | 危险能力（`capabilities[].dangerous=true`）在编排中**必须显式 `allow_dangerous`** 才可执行                                                                                                                                                                                                                                                              | `TC-ORC-DANGER-1` ~ `3`（C-125）：未声明 → 节点失败 `30016`、**一次 HTTP 都不发**、仍落 `result='rejected'` 的调用记录 |
| M4-10 | 人工审批的三态分清：批准 = 成功、**拒绝 = 成功**（路由交给下游 `condition`）、**超时 = 失败** `30017`；平台**不**默认批准                                                                                                                                                                                                                               | `TC-ORC-APPROVAL-1` ~ `8`（C-126）                                                                                     |
| M4-11 | 编排的执行模型**能被 Temporal 打成包**（沙箱准入）+ `schema_version` ↔ workflow type 由启动期守卫把守                                                                                                                                                                                                                                                   | `TC-ORC-BUNDLE-2`、`TC-ORC-REGISTRY-1` ~ `11`（ES-93 / C-127）                                                         |
| M4-12 | 节点级重试判据与参数归一化：`retry_on` 白名单**优先于**真源元数据，越界参数一律**收敛**到区间内                                                                                                                                                                                                                                                         | `TC-ORC-RETRY-1` ~ `14`（CT-92）                                                                                       |
| M4-13 | 编排执行态镜像的**回写纪律**：`node_states` 是**全量覆盖**不是追加；终态回写**同步编排行**（`last_execution_id` / `last_execution_status`）；镜像行不存在 ⇒ **静默跳过**并返回 `false`（不编造镜像行）                                                                                                                                                  | `TC-ORC-MIR-5` ~ `11`（CT-66）                                                                                         |
| M4-14 | 编排执行目标的解析**钉死语义**：DSL 钉死的 `agent_id` / `version` 优先；候选集**按能力收窄**（`capable` 只收 `enabled` 且声明了该能力的部署）；缺省只认 `readInvocationRoute` 一处；`environment_id` **显式传参**，不走项目默认环境回落（C-112）                                                                                                        | `TC-ORC-TGT-1` ~ `17`                                                                                                  |
| M4-15 | 编排执行链路的**错误码翻译唯一**：节点超时 → `30017`、清单非法 → `20001`、子编排缺失 → `10004`、DSL 版本不明 → `10001`、其余异常 → `50001`；Activity 返回值**可选字段缺省时整个键不出现**（事件历史要求可序列化）                                                                                                                                       | `TC-ORC-EXEC-11` ~ `35`、`TC-ORC-SVC-1` ~ `13`（CT-98）                                                                |
| M4-16 | **嵌套并行的归属方向**：内层分支的成员**同时**被内层占有 → **外层必须把内层占有的节点摘掉**（方向反了就是外层抢内层的成员跑，内层反而丢掉自己的成员、内层的边随之断掉）；三层嵌套时外层摘的是**内层子树**占有的节点——只摘直接内层的话，孙层占有的节点仍会被跑两遍                                                                                       | `TC-ORC-EXEC-104` ~ `105`（契约 §9.7）                                                                                 |
| M4-17 | **编号与用例一对一**（CT-18 的落地）：`describe` 的锚点编号就是**块内第一个** `it` 的编号，其后逐个递增——所以 `describe("TC-ORC-TGT-4 …")` 挂 6 条 `it` 就占 `TGT-4` ~ `TGT-9`；既有编号**不得改名、不得改号**，新增断言只能往后取新号（危险能力放行后成功那条原本**与 `DANGER-1` 撞号**——一号两用是缺陷不是分配，修复只能新取号 `DANGER-4`，不能改号） | `TC-ORC-TGT-1` ~ `17`、`TC-ORC-SVC-1` ~ `13`、`TC-ORC-DANGER-4`（契约 §13.1）                                          |

### 5.3 验收方式

- 编排 DSL 校验用例集全绿（`packages/orchestration/test/`）。
- 编排执行模型用例集全绿（`apps/orchestrator-service/test/`），其中**打包门禁**必须真的跑一遍 `bundleWorkflowCode`。
- 编排端点 HTTP 表面用例集全绿（`apps/api/test/orchestration/`）：`202` + 三字段、`409` + `10005`、`400` + `10001`（含 `description` 被拒）。
- 编排仓储回归用例集全绿（`apps/orchestrator-service/test/orchestration-*-persistence.test.ts`）：读侧 SQL 带 `tenant_id` 与显式列、写侧租户 id 取自 `ctx`、**占位符数 === 参数数**。
- 故障注入：停掉 Temporal，验证 `50008` 与只读定义可用。
- 审计对账：抓取一天的 API 写操作列表与 `audit_events` 比对。

### 5.4 阻塞项

| 阻塞项                                        | 影响                      | 解除条件                                                       |
| --------------------------------------------- | ------------------------- | -------------------------------------------------------------- |
| Temporal namespace 未按环境隔离               | M4-4 故障注入可能污染预发 | 每环境独立 namespace                                           |
| `event_outbox` 的 `dedupe_key` 生成规则未固化 | M4-7 幂等判定不稳         | 按 `aggregate_type + aggregate_id + event_type + version` 生成 |

### 5.5 M4 阶段进度（2026-12-30 更新）

**M4 的 17 条硬指标里，本轮推进的是 M4-5 的度量口径**（覆盖率"怎么算"），**不是指标本身**。
OI-08 于 2026-12-30 裁决（C-146），把 §5 闭集里"**允许写什么**"与"**已经写了什么**"
拆成两列，并交给机检逐行对账（AC-1 ~ AC-8）。M4-3（镜像延迟 p95）与
M4-4（Temporal 故障注入）**依赖实栈**，M4-7（事件总线幂等）**尚未落地**，
M4-17 是编号纪律而非功能。下表只记录**已落地的切片**与它对硬指标的前置作用。

| 已落地内容       | 端点                                                                                                                       | 用例系列                                                                                                                                                                                                                                                                                  | 对硬指标的作用                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 编排定义 CRUD    | `GET` `POST` `/v1/projects/{project_id}/orchestrations`；`GET` `PATCH` `/v1/projects/{project_id}/orchestrations/{orc_id}` | `TC-ORC-APP-*`（**74**）、`TC-ORC-REPO-*`（**34**）、`TC-ORC-HTTP-*`（**7**）                                                                                                                                                                                                             | M4-2 的**写侧**已就位（定义可存、可读、可改）                                                                            |
| 编排 DSL 校验    | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/validate`                                                          | `TC-ORC-O01-1` ~ `O06-1`、`TC-ORC-EXPR-VALID-1` ~ `9`（`packages/orchestration/test/validator.test.ts`）                                                                                                                                                                                  | M4-1 的**校验器**已就位（环 / 悬空边 / 无 end 节点 / 引用不存在的智能体，四类非法图各有专号）                            |
| 编排提交执行     | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/run`                                                               | `TC-ORC-RUN-1`、`TC-ORC-HTTP-5`、`TC-ORC-APP-*`                                                                                                                                                                                                                                           | M4-2 的**字段集断言**已就位（`data` 恰好 `{workflow_id, run_id, execution_id}`，平台不执行编排）                         |
| 编排执行模型     | **无 HTTP 端点**（独立进程 `apps/orchestrator-service`）                                                                   | `TC-ORC-EXEC-*`（**105**）、`TC-ORC-EXPR-*`（**94**）、`TC-ORC-TGT-*`（**17**）、`TC-ORC-RETRY-*`（**14**）、`TC-ORC-SVC-*`（**13**）、`TC-ORC-REGISTRY-*`（**11**）、`TC-ORC-BUNDLE-*`（**2**）、`TC-ORC-APPROVAL-*`（**8**）、`TC-ORC-DANGER-*`（**4**）、`TC-ORC-TRANSFORM-*`（**3**） | M4-9 ~ M4-12、M4-15、M4-16 的**判据**已就位（危险能力放行 / 审批三态 / 打包准入 / 重试归一 / 错误码翻译 / 嵌套并行归属） |
| 编排执行态镜像   | `GET /v1/projects/{project_id}/orchestrations/{orc_id}/executions`                                                         | `TC-ORC-MIR-*`（**11**）、`TC-ORC-REPO-*`                                                                                                                                                                                                                                                 | M4-13 的**回写纪律**已就位（全量覆盖 / 终态回写编排行 / 镜像行缺失静默跳过）                                             |
| 依赖拓扑         | `GET /v1/projects/{project_id}/topology`                                                                                   | `TC-TOPO-APP-*`（**12**）、`TC-TOPO-HTTP-*`（**12**）                                                                                                                                                                                                                                     | M4-8 的**两类依赖不混淆**已就位（`runtime_dep` → `invokes`，`business_dep` → `depends_on`）                              |
| 配置继承（6 层） | `GET` `PUT` `/v1/agents/{agent_id}/config`                                                                                 | `TC-CONFIG-DOM-*`（**14**）、`TC-CONFIG-APP-*`（**23**）、`TC-CONFIG-HTTP-*`（**30**）                                                                                                                                                                                                    | M4-6 的**合并语义**已就位（逐层 deep-merge、数组整体替换、`null` 删除）                                                  |
| 审计动作闭集对账 | **无 HTTP 端点**（门禁脚本 `tools/contract-check/check_audit_coverage.py`）                                                | `AC-1` ~ `AC-8`                                                                                                                                                                                                                                                                           | M4-5 的**度量口径**已就位（§5 闭集 ↔ 代码审计写入位逐行对账）                                                            |

> **审计补齐切片已落地（2026-12-30）**：OI-08 裁决（C-146）顺手补齐了 **6 个此前只存在于
> 闭集里、没有任何一行代码会写**的动作——`credential.used` / `task.create` /
> `task.cancel` / `orchestration.validate` / `authorization.denied` /
> `tenant_boundary.violation`。分层用例 `TC-AUDIT-CRED-*`（**12** 条断言）、
> `TC-AUDIT-TASK-*`（**13** 条断言）、`TC-AUDIT-AUTH-*`（**18** 条）、
> `TC-AUDIT-ORC-*`（**5** 条）全通过；落点与用例编号见
> [契约测试 §11.28](../engineering/testing/contract-testing.md)，规则 **CT-128** 同章登记。
>
> §5 的「是否已落地」列因此从**人工台账**变成**机检可对账**：52 个 action 里
> **45 个已落地 / 7 个未落地**。那 7 个（`tenant.create` / `tenant.update` /
> `tenant.suspend` / `project.archive` / `agent.archive` / `deployment.create` /
> `deployment.delete`）在 65 个操作的对外契约里**没有对应端点**——
> 它们既不会被触发，也**不应该**被实现：没有端点的动作写出来只可能是死代码。

> **口径提醒（M4-5 换了口径，但仍未验收）**：§5.3 里 M4-5 的验收方式原文是
> "抓取一天的 API 写操作列表与 `audit_events` 比对"——那是**实栈动态口径**。
> C-146 新增的 `AC-1 ~ AC-8` 是**静态机检口径**：它保证"代码里写了但没登记"与
> "文档写了但代码没写"两类漂移恒为 **0**，但它**证不了**"端点真的被调用时留了痕"。
> 两者**互补**，不是替代——**实栈抓取对账至今未做**，所以 M4-5 **尚未验收**，
> §5.2 的口径行仍然成立。

> **口径提醒（OI-09 已于 2026-12-31 由 C-151 裁决并落地）**：`AC-7` 是**逆向**检查——
> "代码里出现的动作名必须在闭集里"，但它**查不出**"该留痕的事没留痕"。
> 任务执行的**终态迁移**（`succeeded` / `failed` / `timeout`）曾是一个这样的缺口：
> §5 里**没有任何动作**对应它，代码里也**没有一行**写它——
> 这是**闭集缺项**，比"闭集里有但没写"更隐蔽（登记为 **OI-09**）。
> 现已补齐：§5 新增 `task.finish`，由任务仓储的 `transition()` 在迁移到这三种终态时
> **同事务**写审计（`detail` 沿用 `task.*` 闭集，取不到写 `null`——A-42），
> 由 `TC-AUDIT-TASK-6` ~ `TC-AUDIT-TASK-8` 断言。闭集因此由 **51 → 52**、
> 已落地由 **44 → 45**。
>
> **但实栈动态口径仍然没做**：AC-1 ~ AC-8 保证的是"文档 ↔ 代码"的**静态**一致，
> 它**证不了**"端点真的被调用时留了痕"。M4-5 的出口判定因此**仍是 ⚠️ 部分**。

### 5.6 M4 出口判定（2026-12-31 实测）

> 下表是**逐条实测**的结论。判定口径见 [VERIFICATION.md](../../VERIFICATION.md) §51（V-50）。
> 标记同 §3.6：**✅ 达标** / **⚠️ 部分** / **❌ 未达标**。

| 编号  | 状态          | 证据与结论                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M4-1  | ✅ 达标       | `TC-ORC-O01-1` ~ `O06-1`（六类非法图各一个专号）+ `TC-ORC-EXPR-VALID-1` ~ `9`（`packages/orchestration/test/validator.test.ts`）                                                                                                                                                                                                                                                                                  |
| M4-2  | ✅ 达标       | `TC-ORC-RUN-1` + `TC-ORC-HTTP-5`：`data` 字段集**恰好** `{workflow_id, run_id, execution_id}`，平台不执行编排（ADR-0004 / C-41）                                                                                                                                                                                                                                                                                  |
| M4-3  | ❌ **未达标** | **无实栈证据**：口径是「镜像新鲜度打点」，仓库里**没有**这个打点，也没有一条断言 p95 < 3s 的用例。本轮推进的是 M4-5 的**度量口径**（C-146），**不是** M4-3 本身                                                                                                                                                                                                                                                   |
| M4-4  | ⚠️ **部分**   | **`50008` 侧 ✅**：`TC-ORC-APP-49`（引擎不可用 → `50008` 冒泡且不落镜像行）、`TC-ORC-APP-55` / `56` / `57`（建连失败 / 被拒 / 无回执 → 同一句 `50008`）。**「只读定义仍可用」侧无专号用例**——它目前靠 `orchestration.module.ts` **不在模块初始化期校验 Temporal 配置**的装配纪律保证（读路径不碰引擎），但**没有**一条"引擎失效后回读编排定义"的回归用例                                                          |
| M4-5  | ⚠️ **部分**   | **静态机检口径已就位**（C-146 的 `AC-1` ~ `AC-8`）：52 个动作里 **45 个已落地 / 7 个未落地**（那 7 个在 65 个对外操作里**没有对应端点**，本就不该实现）。**闭集缺项已补**（C-151 / OI-09）：任务终态 `succeeded` / `failed` / `timeout` 由 `task.finish` 留痕（`TC-AUDIT-TASK-6` ~ `8`）。**实栈对账（抓一天写操作 vs `audit_events`）至今未做** → 本指标**尚未验收**（实栈动态口径**另计**，与闭集缺项是两回事） |
| M4-6  | ✅ 达标       | `TC-CONFIG-DOM-1` ~ `14` + `TC-CONFIG-APP-1` ~ `23` + `TC-CONFIG-HTTP-1` ~ `30`：6 层逐层 deep-merge、数组整体替换、`null` 删除（C-26）                                                                                                                                                                                                                                                                           |
| M4-7  | ⚠️ **部分**   | **写侧幂等 ✅**：`TC-EVENT-DOM-11`（`dedupe_key` = `<事件类型>:<聚合类型>:<聚合 id>:rep:<指纹>`）+ `TC-EVENT-REPO-3`（`ON CONFLICT (dedupe_key) DO NOTHING`）。**投递侧 ❌**：`apps/worker-outbox/src/` 只有 `app.module.ts` / `idle-worker.ts` / `main.ts`——**没有发布器**，"重复投递 0 次造成重复副作用"这半条**无法验证**（消费端幂等亦无用例）                                                                |
| M4-8  | ✅ 达标       | `TC-TOPO-APP-1` ~ `12` + `TC-TOPO-HTTP-1` ~ `12`：`runtime_dep` → `invokes`（调用链自动反填）与 `business_dep` → `depends_on`（Manifest 声明）**两类依赖不混淆**                                                                                                                                                                                                                                                  |
| M4-9  | ✅ 达标       | `TC-ORC-DANGER-1` ~ `4`：未声明 `allow_dangerous` → 节点失败 `30016`、**一次 HTTP 都不发**、仍落 `result='rejected'` 的调用记录（C-125）                                                                                                                                                                                                                                                                          |
| M4-10 | ✅ 达标       | `TC-ORC-APPROVAL-1` ~ `8`：批准 = 成功、**拒绝 = 成功**（路由交给下游 `condition`）、**超时 = 失败** `30017`，平台**不**默认批准（C-126）                                                                                                                                                                                                                                                                         |
| M4-11 | ✅ 达标       | `TC-ORC-BUNDLE-1` ~ `2`（Temporal 打包准入）+ `TC-ORC-REGISTRY-1` ~ `11`（`schema_version` ↔ workflow type 启动期守卫，ES-93 / C-127）                                                                                                                                                                                                                                                                            |
| M4-12 | ✅ 达标       | `TC-ORC-RETRY-1` ~ `14`：`retry_on` 白名单**优先于**真源元数据，越界参数一律**收敛**到区间内（CT-92）                                                                                                                                                                                                                                                                                                             |
| M4-13 | ✅ 达标       | `TC-ORC-MIR-1` ~ `11`：`node_states` 全量覆盖、终态回写**同步编排行**、镜像行缺失**静默跳过**并返回 `false`（CT-66）                                                                                                                                                                                                                                                                                              |
| M4-14 | ✅ 达标       | `TC-ORC-TGT-1` ~ `17`：DSL 钉死的 `agent_id` / `version` 优先、候选集按能力收窄（`capable` 只收 `enabled` 且声明该能力的部署）、缺省只认 `readInvocationRoute`、`environment_id` 显式传参不走项目默认回落（C-112）                                                                                                                                                                                                |
| M4-15 | ✅ 达标       | `TC-ORC-EXEC-11` ~ `35` + `TC-ORC-SVC-1` ~ `13`：节点超时 → `30017`、清单非法 → `20001`、子编排缺失 → `10004`、DSL 版本不明 → `10001`、其余 → `50001`；Activity 可选字段缺省时**整个键不出现**（CT-98）                                                                                                                                                                                                           |
| M4-16 | ✅ 达标       | `TC-ORC-EXEC-104` ~ `105`：外层摘掉的是**内层子树**占有的节点（只摘直接内层的话，孙层占有的节点仍会被跑两遍），契约 §9.7                                                                                                                                                                                                                                                                                          |
| M4-17 | ✅ 达标       | **编号纪律而非功能**：`describe` 锚点编号就是**块内第一个** `it` 的编号、其后逐个递增；既有编号**不得改名、不得改号**（危险能力放行后成功那条原本与 `DANGER-1` 撞号，修复只能新取 `DANGER-4`）。核对载体：`TC-ORC-TGT-1` ~ `17`、`TC-ORC-SVC-1` ~ `13`、`TC-ORC-DANGER-4`（契约 §13.1）                                                                                                                           |

**出口判定**：17 条硬指标中 **13 条达标**（M4-1、M4-2、M4-6、M4-8 ~ M4-17），
**3 条部分达标**（M4-4、M4-5、M4-7），**1 条未达标**（M4-3）。
按 [路线图 §5.4](../roadmap/roadmap.md) 的退出标准（「全部达成 M4-1 ~ M4-17」），
**M4 尚不能宣告出口**。

> **四条部分 / 未达标的共同点**：M4-3 与 M4-4 的另一半都**依赖实栈**（真实 Temporal 实例 + 故障注入），
> M4-5 的实栈对账与 M4-7 的投递侧都**依赖尚未落地的组件**。
> 这不是"补几条用例就能过"——**没有实栈环境，就没有实栈证据**；
> 与 M5-3 的 [OI-10](../open-issues.md) 是同一类问题：**环境档位**。
> 在 [路线图 §5.4](../roadmap/roadmap.md) 的退出标准被真正满足之前，
> 本表**不得**被解读为"M4 已完成"。

---

## 6. M5 —— 多租户与规模化

### 6.1 目标

平台在真实多租户与真实流量下保持隔离、限流、可运维、可灰度发布。

### 6.2 硬指标

| 编号  | 硬指标                                                                                                            | 度量口径                                                                                         |
| ----- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| M5-1  | 租户隔离：**0** 跨租户数据可见（RLS + 应用层双保险）                                                              | 冒烟脚本 RLS-1 ~ RLS-9 全 PASS + 越权用例集                                                      |
| M5-2  | 隔离实现正确性：应用层所有仓储方法首参强制 `ctx: RequestContext`（C-10）                                          | 代码审计 + 静态检查规则                                                                          |
| M5-3  | 容量：支撑 **100 个租户 / 5000 个智能体 / 2000 QPS** 的稳态负载，p99 不劣化超过 20%                               | k6 稳态场景（见 [容量测试](../engineering/capacity-testing.md)）+ `CAP-LIVE-15` 实栈自检         |
| M5-4  | 限流生效：短窗口超限返回 `10006` 且带 `X-RateLimit-*` 与 `Retry-After`；长窗口超限返回 `40007`                    | 限流用例集                                                                                       |
| M5-5  | 幂等键生效：写接口同 key 同 body 只执行一次；同 key 不同 body → `10010`                                           | 幂等用例集                                                                                       |
| M5-6  | 灰度发布可回滚：任一版本回滚 **≤ 5 分钟** 完成（改权重 + 停旧部署）                                               | 演练计时（`TC-ROLLOUT-LIVE-4` 实栈演练，见[发布与灰度](../engineering/release-rollout.md) §7.4） |
| M5-7  | 数据库变更零停机：所有迁移遵守"先加列后改代码、先双写后切读、删列跨两个版本"，发布期间**无**因迁移导致的 5xx 峰值 | 迁移审计 + 发布监控                                                                              |
| M5-8  | 密钥轮换零中断：轮换窗口 = 2 × `heartbeat_interval_sec`，窗口内新旧凭证**双活**                                   | TC-SEC-ROTATE-1                                                                                  |
| M5-9  | 应急吊销生效时间 **≤ 5 分钟**（从 `revokeCredential` 调用到旧密钥完全不可用）                                     | 演练计时（`TC-ROLLOUT-LIVE-7` 实栈演练，见[发布与灰度](../engineering/release-rollout.md) §7.4） |
| M5-10 | 可观测性完备率 **100%**：所有 SLI 的查询语句可执行、告警规则与能力名一一对应                                      | 见 [SLO 与观测](../engineering/observability-slo.md)                                             |

### 6.3 验收方式

- k6 容量场景在预发跑通并留档报告。
- 回滚演练、密钥轮换演练、吊销演练各执行一次并计时。
- 迁移审计：逐条对照 [发布与灰度](../engineering/release-rollout.md) 的兼容规则。

### 6.4 阻塞项

| 阻塞项                   | 影响                      | 解除条件                                                                                                            |
| ------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 压测环境与生产规格不一致 | M5-3 数据不可信           | 预发规格 ≥ 生产的 70%（**已登记为 [OI-10](../open-issues.md)**，2026-12-31）                                        |
| 保留期清理任务未实现     | M5-3 长期跑数导致指标失真 | **已解除**（2026-12-24）：`packages/retention` + `apps/worker-cleanup` 按 `retention.default` 落地定期清理，见 §6.5 |

### 6.5 M5 阶段进度（2026-12-31 更新）

**M5 的 10 条硬指标尚未开始验收**——压测环境（预发）还没到位，k6 稳态场景只跑到了**本地档**。

下表只记录**已落地的切片**与它对硬指标的前置作用。

M5 的**第一个垂直切片**是**保留期清理**，已于 2026-12-24 落地
（`packages/retention` + `apps/worker-cleanup`）；**第二个**是**异步任务执行**，
同日落地（`packages/task-runtime` + `packages/agent-runtime` + `apps/worker-task`）。

| 已落地内容   | 端点                                                                         | 用例系列                                                                                                                                                                                                                                                              | 对硬指标的作用                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 保留期清理   | **无 HTTP 端点**（独立进程 `apps/worker-cleanup`，生产上是 CronJob）         | `TC-RET-*`（**75** 条：`POLICY` 11 / `TGT` 9 / `APP` 20 / `REPO` 14 / `SET` 5 / `AUDIT` 6 / `RUN` 5 / `MOD` 5）                                                                                                                                                       | M5-3 的**数据保鲜**前置已就位：保留期天数**只**来自 `platform_settings.retention.default`（**不硬编码**），逐（租户, 表）分批删除并写审计 → 长期跑数不再让指标失真；M5-10 的**可观测性**口径多了一个可审计动作（`system.retention.cleanup`）                                                                                                                                                                                                                   |
| 异步任务执行 | **无 HTTP 端点**（独立进程 `apps/worker-task`，生产上是 Deployment，2 副本） | 异步任务执行族共 **57** 条：`TC-TASK-MOD-*` 12 / `TC-TASK-PKG-*` 6 / `TC-POLLER-*` 4 / `TC-SCHED-*` 5 / `TC-COUNTER-CLIENT-*` 3 / `TC-COUNTER-LAZY-*` 3 / `TC-COUNTER-REDIS-*` 6 / `TC-STORAGE-S3-*` 4 / `TC-RUNTIME-REPO-*` 10 / `TC-DISPATCH-*` 2 / `TC-CANCEL-*` 2 | M5-4 的**在途额度**口径闭合：受理加的水位与执行减的水位是**同一个 Redis 键**（CT-111）——否则在途任务数只增不减，限流会在跑了一段时间之后把整个租户拒之门外；M5-3 的**异步积压**可独立调节：轮询周期 `PLATFORM_TASK_POLL_INTERVAL_SEC`、每轮批量 `PLATFORM_TASK_POLL_BATCH_SIZE`、24 小时上限三者是三个独立旋钮，执行侧独立扩缩容（按在途任务数）；**受理侧与执行侧共用同一个包**（`packages/task-runtime`），包的**公开出口**是可断言的事实（`TC-TASK-PKG-*`） |

> 这一族**没有 HTTP 表面**：清理作业跑在独立进程里（`apps/worker-cleanup`），
> 所以断言落在**落库了哪些行、写了哪些审计、退出码是多少**上——
> 详见[契约测试 §11.20](../engineering/testing/contract-testing.md)。
>
> **口径提醒（这一族只覆盖平台库里的 8 张表）**：`docs/security/data-retention-and-masking.md`
> §4.2 里 **D5 / D6 / D10** 那部分（调用记录正文、智能体日志正文、链路追踪采样）
> 由**后端的生命周期规则**承担——它们**不在平台库**里，平台无权删。
> 平台侧的清理作业只负责平台库内的那 8 张表。
>
> **口径提醒（实栈闭环尚未闭合）**：本切片验证的是**逻辑实现**（分批、隔离、审计、退出码），
> **不是**"真 PostgreSQL + 真 CronJob 周期"的端到端清理时长。M5-3 的容量结论
> 仍要等 k6 稳态场景（见[容量测试](../engineering/capacity-testing.md)）。

---

### 6.6 M5 的两个实栈自检（2026-12-31 落地）

| 自检             | 文件                                        | 门禁项             | 断言                  | 覆盖的硬指标           |
| ---------------- | ------------------------------------------- | ------------------ | --------------------- | ---------------------- |
| 灰度回滚与吊销   | `apps/api/test/live/rollout.live-check.ts`  | **L-21**（默认开） | `TC-ROLLOUT-LIVE-1~9` | **M5-6 / M5-9** / M2-3 |
| 容量稳态与多租户 | `apps/api/test/live/capacity.live-check.ts` | **L-16**（显式开） | `CAP-LIVE-1~19`       | **M5-3** / M5-1 / M2-9 |

#### 6.6.1 灰度回滚与应急吊销（L-21，`TC-ROLLOUT-LIVE-1~9`）

脚本用的是**生产实现**：真实 PostgreSQL 16 + 真实 DDL + 真实 NestJS HTTP 表面 +
真实仓储 + 真实审计落库 + **真实灰度选路内核**（`selectDeployment`）+ 真实 Agent Key 校验（argon2id）。

**2026-12-31 实测结果：9 条断言全 PASS。**

| 断言                | 口径                                                                 | 实测值      | 上限    |
| ------------------- | -------------------------------------------------------------------- | ----------- | ------- |
| `TC-ROLLOUT-LIVE-3` | 灰度分流偏差（权重 90/10，样本 10000）                               | **0.420%**  | ≤ ±2%   |
| `TC-ROLLOUT-LIVE-4` | 回滚第 4 步（改权重 + 停旧部署）                                     | **458 ms**  | ≤ 60 s  |
| `TC-ROLLOUT-LIVE-4` | 宣布回滚 → 流量**真的**回到旧版本（10000 次选路命中灰度版 **0** 次） | **527 ms**  | ≤ 300 s |
| `TC-ROLLOUT-LIVE-7` | 应急吊销 → 旧 key 失效（`40008` / `reason=revoked`）                 | **1463 ms** | ≤ 300 s |

> **M5-6 / M5-9 的验收方式本来就是"演练计时"**——这两条**不是**单元测试能证明的东西。
> 单元测试只能证明"PATCH `weight=0` 会把权重写成 0"，证明不了"停掉那条部署之后
> **真实流量**真的回到旧版本上"。演练现在**自动化**了，跑的是 L-21 门禁。
>
> **但要注意边界**：演练只覆盖**平台侧**的回滚动作（第 4 步两次 HTTP 调用）。
> 5 分钟预算里占大头的是**人工**的宣布、开关关闭与镜像回滚（步骤 1~3），
> 那部分仍然要人工计时演练。详见[发布与灰度](../engineering/release-rollout.md) §7.4。

#### 6.6.2 容量稳态与多租户（L-16，`CAP-LIVE-1~19`）

在**本地档**（3 租户 / 15 智能体）跑通了完整链路：播种 → 构建产物启动 → 认证 → 真实注册 →
目录读 → **多租户数据集（每租户独立令牌）** → 跨租户隔离 → 预热 → k6 两段式稳态 → 流水对账。

三条口径纪律是这一轮踩出来的：

1. **对照段之前必须预热**——冷启动开销把对照段的 p99 顶高，
   于是负载段反而"更快"，劣化算成**负数**，RL-06 的判定变成**假绿**。
   加了预热（`CAP-LIVE-18`）之后，劣化从 −51.44% 变成 +69.75%——**真信号**。
2. **传输层失败要单独数**——`status === 0`（请求**没到平台**）属于**可用性**，
   不属于**流水完整率**。混在一起会把网络问题报成平台的数据完整性缺陷。
3. **断言是三态的**——`PASS` / `FAIL` / `SKIP`。
   `SKIP` 只由**显式前置条件**触发（`CAP-LIVE-19`：压测主机的内存与 CPU 余量），
   含义是"**这一轮判不出结论**"。主机在换页时，时延数字反映的是主机，
   写成 FAIL 是冤枉平台，写成 PASS 是自欺欺人。

> **本地档跑不出 M5-3 的结论**，这是**设计如此**，不是缺陷：
> §6.4 的阻塞项"压测环境与生产规格不一致"仍然成立，
> 该缺口已按规则 OQ-01 登记为 **[OI-10](../open-issues.md)**（未裁决：预发档 / 生产规格等价环境 / 分级结论三选一）。
> M5-3 的正式结论必须在**预发**（规格 ≥ 生产的 70%）跑出，见[容量测试](../engineering/capacity-testing.md) §9.2。
> 本地档的用途是**脚本自检**：证明 k6 脚本、断言口径与流水对账链路是通的。

---

## 7. 里程碑与文档的对应关系

| 里程碑 | 主要验收文档                                            | 支撑文档                                                                                                                                    |
| ------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| M0     | [契约测试](../engineering/testing/contract-testing.md)  | [CI/CD](../engineering/ci-cd.md)、[工程规范](../engineering/engineering-standards.md)                                                       |
| M1     | [接入手册](../engineering/runbooks/onboarding-agent.md) | [契约测试](../engineering/testing/contract-testing.md)、[密钥管理](../engineering/secrets-management.md)                                    |
| M2     | [契约测试](../engineering/testing/contract-testing.md)  | [SDK 规范](../engineering/sdk-spec.md)                                                                                                      |
| M3     | [SLO 与观测](../engineering/observability-slo.md)       | [故障排查](../engineering/runbooks/troubleshooting.md)、[事故响应](../engineering/runbooks/incident-response.md)                            |
| M4     | [测试策略](../engineering/testing/test-strategy.md)     | [编排契约](../contracts/orchestration.md)、[SDK 规范](../engineering/sdk-spec.md)、[工程规范](../engineering/engineering-standards.md)      |
| M5     | [容量测试](../engineering/capacity-testing.md)          | [部署拓扑](../engineering/deployment-topology.md)、[发布与灰度](../engineering/release-rollout.md)、[配置清单](../operations/config-env.md) |
