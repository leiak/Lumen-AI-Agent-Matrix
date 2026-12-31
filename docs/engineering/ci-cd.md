# CI/CD 流水线

> AgentVisor 的**流水线阶段、门禁矩阵、制品与环境晋级、发布与回滚触发条件**的统一规定。所有门禁在本文定义唯一，代码仓库的流水线定义必须与本文一致。

**真源状态**：本文档是**流水线阶段划分、门禁清单与阻塞级别、制品策略、环境晋级路径、发布/回滚触发条件**的唯一真源。代码风格与提交规范在 [工程规范](./engineering-standards.md)，契约断言规则在 [契约测试](./testing/contract-testing.md)，发布策略细节在 [发布与灰度](./release-rollout.md)，数据库迁移规范在 [数据迁移](../data/migration.md)。

## 相关

- [工程规范](./engineering-standards.md) —— 分层、覆盖率门槛、提交与分支策略
- [契约测试](./testing/contract-testing.md) —— 契约断言的具体规则与用例编号
- [测试策略](./testing/test-strategy.md) —— 各层测试的边界与工具
- [验收标准](./testing/acceptance-criteria.md) —— M0~M5 的逐条验收
- [发布与灰度](./release-rollout.md) —— 发布开关、影子流量、DB 兼容规则
- [部署拓扑](./deployment-topology.md) —— 生产形态、组件副本、HPA、迁移 Job
- [密钥管理](./secrets-management.md) —— CI 中的密钥处理边界
- [配置与环境变量清单](../operations/config-env.md) —— 环境变量名的唯一真源
- [数据迁移](../data/migration.md) —— 迁移流程与回滚
- [冲突裁决台账](../conflict-ledger.md) —— 契约变更必须登记裁决
- [里程碑](../roadmap/milestones.md) —— 门禁与里程碑指标的对齐关系

---

## 1. 流水线总览

```mermaid
flowchart TD
    A[PR 提交] --> B[Stage 1 静态门禁]
    B --> C[Stage 2 依赖与安全扫描]
    C --> D[Stage 3 构建与单测]
    D --> E[Stage 4 契约门禁]
    E --> F[Stage 5 集成与 E2E]
    F --> G[Stage 6 制品构建与签名]
    G --> H[Stage 7 部署 staging]
    H --> I[Stage 8 staging 验证]
    I --> J[Stage 9 部署 prod]
    J --> K[Stage 10 发布后验证]
    K --> L{验证通过?}
    L -- 否 --> M[自动回滚]
    M --> N[事故响应]
    L -- 是 --> O[发布完成通告]
```

| 阶段                   | 触发             | 阻塞范围    | 失败含义                       |
| ---------------------- | ---------------- | ----------- | ------------------------------ |
| 1 静态门禁             | PR               | 合并        | 代码规范 / 类型 / 分层违规     |
| 2 依赖与安全扫描       | PR               | 合并        | 依赖漏洞、密钥泄漏             |
| 3 构建与单测           | PR               | 合并        | 编译失败、单测失败、覆盖率不足 |
| 4 契约门禁             | PR               | 合并        | 契约真源漂移或不一致           |
| 5 集成与 E2E           | PR               | 合并        | 跨组件行为不符                 |
| 6 制品构建与签名       | PR / tag         | 合并 + 发布 | 镜像不可复现、签名失败         |
| 7~8 staging 部署与验证 | 合并到 `develop` | 晋级 prod   | staging 不健康                 |
| 9~10 prod 部署与验证   | 打 tag           | 发布        | 生产不健康 → 自动回滚          |

> **规则 CI-01**：**契约门禁（Stage 4）不可跳过、不可 `continue-on-error`、不可设为 `allow_failure`**。契约漂移是本项目最高级别的阻断（M0-11）。

---

## 2. Stage 1 —— 静态门禁

| 检查                | 命令                                          | 工具                                          | 门禁                             |
| ------------------- | --------------------------------------------- | --------------------------------------------- | -------------------------------- |
| 依赖安装            | `pnpm install --frozen-lockfile`              | pnpm                                          | 锁文件必须一致                   |
| Lint                | `pnpm lint`                                   | ESLint（含 type-aware）                       | error 级规则 0 违规              |
| ESLint 插件规则自测 | `node tools/eslint-plugin/test/rules.test.js` | ESLint `RuleTester`（`tools/eslint-plugin/`） | 0 失败（规则既不漏报，也不误报） |
| 格式                | `pnpm format:check`                           | Prettier `--check`                            | 0 差异                           |
| 类型                | `pnpm typecheck`                              | `tsc --noEmit`                                | 0 错误                           |
| 循环依赖            | `pnpm lint:cycles`                            | `import/no-cycle`                             | 0 环                             |
| 分层约束            | `pnpm lint:boundaries`                        | ESLint `no-restricted-imports`                | 0 违规                           |
| 租户上下文          | `pnpm lint:request-context`                   | ESLint `local/no-missing-request-context`     | 0 违规                           |
| 硬编码错误码        | `pnpm lint:error-codes`                       | ESLint `no-restricted-syntax`                 | 0 违规                           |
| 硬编码密钥          | `pnpm lint:secrets`                           | ESLint `local/no-hardcoded-secret`            | 0 违规                           |

> **规则 CI-02**：**禁止 `eslint-disable` 整文件豁免**（ES-22 / ES-77）。CI 额外检查 `.eslintrc.cjs` 中被关闭的 error 级规则；发现即失败。
>
> **规则 CI-03**：**禁止 `process.env` 直读**（ES-62）。所有配置经 `@agentvisor/config`，缺必填项即启动失败——这条在启动冒烟中也要验证。

---

## 3. Stage 2 —— 依赖与安全扫描

| 检查             | 工具                                          | 判据                          |
| ---------------- | --------------------------------------------- | ----------------------------- |
| 依赖漏洞         | `pnpm audit --audit-level=high` + OSV-Scanner | **0 个 high/critical** 未豁免 |
| 容器基础镜像漏洞 | Trivy（镜像层）                               | **0 个 high/critical** 未豁免 |
| 密钥泄漏         | Gitleaks（历史 + 当前）                       | **0 处** 命中                 |
| 许可证合规       | `license-checker`                             | 全部为允许清单内的许可证      |
| 依赖锁一致性     | `pnpm-lock.yaml` 校验                         | 与 `package.json` 一致        |

> **审计端点只存在于官方 npm registry**：仓库 `.npmrc` 指定的镜像源（npmmirror）
> 没有 `/-/npm/v1/security/audits` 端点，直接跑 `pnpm audit` 会得到
> `ERR_PNPM_AUDIT_ENDPOINT_NOT_EXISTS`——那是"审计没跑成"，**不是**"没有漏洞"。
> 因此 CI 的审计步骤必须显式指定 `npm_config_registry=https://registry.npmjs.org`，
> 否则这一门禁只是**假绿**。
>
> **规则 CI-04**：漏洞豁免必须写进 `docs/security/threat-model.md` 的残余风险表，注明 CVE、受影响范围、缓解措施与复查日期。**禁止**在流水线配置里静默豁免。
>
> **规则 CI-05**：Gitleaks 扫描范围**必须包含 git 历史**（`--log-opts`），而不只是工作区——密钥泄漏常常发生在已合并的提交里。

---

## 4. Stage 3 —— 构建与单测

| 检查         | 命令                                     | 判据                                                        |
| ------------ | ---------------------------------------- | ----------------------------------------------------------- |
| 单元测试     | `pnpm test:unit`                         | 0 失败                                                      |
| 组件测试     | `pnpm --filter @agentvisor/console test` | 0 失败（前端 **Vitest**，不并入 Jest，见 ES-43）            |
| 覆盖率       | `pnpm test:coverage`                     | 达到 [工程规范 §5](./engineering-standards.md) 的分范围门槛 |
| 类型产物生成 | `pnpm codegen` 后 `git diff --exit-code` | 生成物与真源一致（零漂移）                                  |

> **规则 CI-31**：前端 SPA 的组件测试用 **Vitest**（Vite 原生、jsdom 运行环境），**不并入 Jest**——
> Jest 是 Node 运行时，跑不了 DOM；控制台的用例因此由 `vitest run` 执行（`apps/console/vitest.config.ts`）。
> 该门禁与本地门禁**同源**（CI-27）：它写在 `tools/contract-check/run_all_gates.sh` 里，CI 调脚本即自动生效。
> 前端的**类型与构建**保证由 `pnpm build` 里的 `tsc --noEmit && vite build` 承担（ES-43）。

> **规则 CI-06**：**代码生成物必须与真源零漂移**。CI 重新运行 `tools/codegen/` 后 `git diff` 必须为空。这条把"改了 `error-codes.yaml` 但忘了生成 TS 常量"变成一次确定性失败，而不是线上才发现。
>
> **规则 CI-07**：覆盖率门槛**不可在 CI 中降级**。调整门槛必须先改 [工程规范](./engineering-standards.md) 与 [里程碑](../roadmap/milestones.md)（ES-42）。

---

## 5. Stage 4 —— 契约门禁（最高优先级）

本阶段全部命令**可本地复现**，不依赖任何外部服务（除可选的 Docker）。

> **表里 23 行的口径**：**22 行是脚本项**（19 项无需 Docker + 3 项需 Docker：
> DDL 可执行 / DDL 冒烟 / 迁移链可建库），**1 行**（"变更登记"）是**规则检查**——
> 脚本能查"台账字段齐不齐"，查不了"**这次**变更有没有登记裁决"。
> 换句话说，**脚本能防漂移，防不了"忘了走流程"**。

| #   | 检查                   | 命令                                                                                                                          | 判据                                                                                                                                                                                                                                                              | 阻塞                                                                                                                                                   |
| --- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 码表与 OpenAPI 一致性  | `python docs/contracts/verify-contracts.py --samples`                                                                         | 10 项全 PASS（V1~V8 + 样例语料）                                                                                                                                                                                                                                  | 是                                                                                                                                                     |
| 2   | Schema 镜像零漂移      | `python docs/contracts/sync-openapi-schemas.py --check`                                                                       | 退出码 0                                                                                                                                                                                                                                                          | 是                                                                                                                                                     |
| 3   | OpenAPI 合法性         | `python -m openapi_spec_validator docs/contracts/openapi.yaml`                                                                | `OK`                                                                                                                                                                                                                                                              | 是                                                                                                                                                     |
| 4   | DDL 可执行             | `docker compose -f deploy/compose/docker-compose.yml up -d postgres && psql -v ON_ERROR_STOP=1 -f docs/data/database-ddl.sql` | 0 错误                                                                                                                                                                                                                                                            | 是                                                                                                                                                     |
| 5   | DDL 冒烟               | `docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 -f - < docs/data/ddl-smoke-test.sql`    | 20/20 PASS（T1~T11 + RLS-1~RLS-9）                                                                                                                                                                                                                                | 是                                                                                                                                                     |
| 6   | 控制台字段覆盖率       | `python docs/platform/_check_console_coverage.py`                                                                             | 反向覆盖率 ≥ 95%，无悬空引用，**枚举闭集一致**（CE-1~CE-3 / CV-48）                                                                                                                                                                                               | 是                                                                                                                                                     |
| 7   | 文档完整性             | `python docs/_lint_docs.py`                                                                                                   | 相对链接 0 断链；ADR 编号连续；规则编号不冲突                                                                                                                                                                                                                     | 是                                                                                                                                                     |
| 8   | 旧路径清零             | 见 §5.1                                                                                                                       | 命中数 == 0                                                                                                                                                                                                                                                       | 是                                                                                                                                                     |
| 9   | 变更登记               | 见 §5.2                                                                                                                       | 契约真源变更均有裁决编号                                                                                                                                                                                                                                          | 是                                                                                                                                                     |
| 10  | 裁决台账完整性         | `python tools/contract-check/check_ledger_entry.py`                                                                           | C-01 ~ C-115 每个编号**只出现一次**（唯一裁决落点）、`docs/` 全域引用的 C-xx **无悬空引用**、台账行数与编号范围一致                                                                                                                                               | 是                                                                                                                                                     |
| 11  | 归档迁移完整性         | `python tools/contract-check/check_archive_migration.py`                                                                      | 5 篇快照的 MD5 + 行数与《归档清单》登记基线一致 + 迁移映射覆盖旧文全部一级章节                                                                                                                                                                                    | 是                                                                                                                                                     |
| 12  | 未决问题台账完整性     | `python tools/contract-check/check_open_issues.py`                                                                            | 121 个校验项全通过：每条 OI-xx 字段齐全（候选 ≥ 2、阻塞对象、负责人、截止、保守默认、解除条件）、状态合法且总览表一致、已裁决条目有裁决与落地位置且链接可解析、无悬空 OI 引用                                                                                     | 是                                                                                                                                                     |
| 13  | 资源模型一致性         | `python tools/contract-check/check_resource_model.py`                                                                         | 44 个校验项全通过：配额覆盖 HPA 满配包络、节点数满足需求且核数余量 ≥ 10%、节点池上限覆盖满配                                                                                                                                                                      | 是                                                                                                                                                     |
| 14  | 本地编排一致性         | `python tools/contract-check/check_compose_sync.py`                                                                           | CS-1~CS-6 全通过：compose 服务集合 == [本地开发 §1](./local-dev.md) 服务清单、dockerfile 路径真实存在、`.env.example` 变量已在 [配置清单](../operations/config-env.md) 登记、平台进程只用 `/healthz` 与 `/readyz`、**现行文档里的服务计数 == compose 实际服务数** | 是                                                                                                                                                     |
| 15  | 迁移链一致性           | `python tools/contract-check/check_migration_baseline.py`                                                                     | NM-1~NM-6 全通过：迁移文件命名 `NNNN_snake_case.sql`、N-09 抬头六字段齐全、`0001_baseline.sql` 的 DDL 段与 [基线 DDL](../data/database-ddl.sql) **逐字节一致**、记账表 `schema_migrations` 字段齐全                                                               | 是                                                                                                                                                     |
| 16  | ID 前缀一致性          | `python tools/contract-check/check_id_prefixes.py`                                                                            | ID-1~ID-5 全通过（68 个检查项）：DDL 每张带前缀的表都在术语表 §7 **同一行**登记、术语表登记的表真实存在于 DDL、代码 `ID_PREFIX` 24 项与术语表一致、无两张表共用同一前缀（`cred_` 两表共用为文档化例外）                                                           | 是                                                                                                                                                     |
| 17  | 权限矩阵一致性         | `python tools/contract-check/check_permission_matrix.py`                                                                      | PM-1~PM-4 全通过：6 角色 × 56 权限点的全量矩阵在文档 §2 / §6 ↔ 代码 `PermissionPoint` / `ROLE_PERMISSIONS` ↔ 术语表 §5 ↔ DDL CHECK **全部对齐**、无悬空权限点                                                                                                     | 是                                                                                                                                                     |
| 18  | 指标目录闭集一致       | `python tools/contract-check/check_metric_catalog.py`                                                                         | MC-1~MC-7 全通过（30 个检查项）：代码指标目录 / openapi 枚举 / [观测规范 §4·§4.1](../plat                                                                                                                                                                         |
| 19  | 控制台主题机检         | `python docs/platform/_check_console_theme.py`                                                                                | VS-C1~VS-C3 各 0 违约：色表 ↔ `tokens.css` **双向逐字相等** / 状态色族内唯一 + 明度差 ΔL\* ≥ 15 / 徽章与正文对比度 ≥ 4.5:1                                                                                                                                        |
| 20  | 保留期清理一致性       | `python tools/contract-check/check_retention.py`                                                                              | RET-1~RET-9 全通过：代码 `CLEANUP_TARGETS` ↔ 保留期与脱敏 §4.2 的表名集合 / 保留期键 / 过期方式 / 宽限期**双向**比对，每条清理 SQL **显式带 `tenant_id`**、带显式时间谓词、按子查询 `LIMIT` 分批                                                                  |
| 21  | 审计动作闭集对账       | `python tools/contract-check/check_audit_coverage.py`                                                                         | AC-1~AC-8 全通过（100 个检查项）：[审计事件 §5](../platform/audit-events.md) 的 51 行动作表 ↔ 后端源码**审计写入位**上的动作名**逐行对账**（A-12 逆向 + A-43）；「是否已落地」列不得与代码漂移，「触发端点」列写的 HTTP 端点必须在 `openapi.yaml` 里真实存在      | form/observability.md) **三方双向**逐字一致、逐指标标签集一致、高基数标签 0 命中、量纲分类一致、`step_sec` 下界与缺省值在 openapi ↔ 控制器常量两侧一致 | 是  |
| 22  | 迁移链可建库（Docker） | `bash tools/contract-check/run_all_gates.sh`（NM-7 项）                                                                       | 临时 PostgreSQL 16 容器中 `0001_baseline.sql` 执行成功 + 记账行写入成功 + `public` 表数量 > 0                                                                                                                                                                     | 是                                                                                                                                                     |
| 23  | 文档规模统计一致       | `python tools/contract-check/sync_doc_stats.py --check`                                                                       | SS-1~SS-6 全通过：§2 清单行数 == 真实行数、§4.1 字节数 == 真实字节数、两份 README 的规模行 == 重算值、§4.2 脚本与生成器登记均与磁盘**双向**一致（生成器数量因此是**派生量**，不是手写常量）、`docs/` 每篇 Markdown 均已登记                                       | 是                                                                                                                                                     |

### 5.1 旧路径清零

`docs/`（**不含** `docs/_archive/`）中检索 [api-index §10](./../contracts/api-index.md) 的 26 条旧路径字面量，命中数必须为 **0**。

```bash
python docs/contracts/_check_legacy_paths.py
```

> **规则 CI-08**：**归档目录是唯一豁免区**。`docs/_archive/` 保存原始 5 篇快照，其内含旧路径是**预期的**；CI 必须显式排除该目录，而不是把整个检查关掉。

### 5.2 契约变更必须登记裁决

```bash
python tools/contract-check/check_ledger_entry.py --base origin/main
```

当 PR 修改了 `docs/contracts/`、`docs/data/` 或 `docs/conflict-ledger.md` 时：

- 修改 `docs/contracts/**` 或 `docs/data/**` → PR 描述中**必须**引用一个 `C-xx` 裁决编号；
- 修改 `docs/conflict-ledger.md` → 台账中**必须**新增行，且该编号**不得**已存在于台账其它位置（唯一裁决落点）。

> **规则 CI-09**：**一个冲突编号只能有一个裁决落点**。台账行数与编号唯一性在 CI 中校验。

---

## 6. Stage 5 —— 集成与 E2E

| 检查                             | 范围                                    | 环境           | 门禁                        |
| -------------------------------- | --------------------------------------- | -------------- | --------------------------- |
| 集成测试                         | `apps/api` + `packages/db` + PostgreSQL | Testcontainers | 是                          |
| RLS 越权用例集                   | 跨租户读写                              | Testcontainers | 是                          |
| 契约测试套件                     | `docs/contracts/` 产物的运行时断言      | Testcontainers | 是                          |
| Adapter 契约（native / adapted） | `packages/adapter-sdk`                  | 内存           | 是                          |
| E2E（关键路径）                  | 注册 → 调用 → 灰度 → 告警               | docker compose | 是                          |
| E2E（全量）                      | 全部                                    | docker compose | 合并前跑，**不**阻塞 hotfix |

> **规则 CI-10**：**E2E 全量套件不阻塞 hotfix 通道**，但必须在 hotfix 合并后 2 小时内补跑并归档结果。阻塞 hotfix 会在事故中造成"不敢发布"的负反馈。
>
> **规则 CI-11**：集成测试**必须**使用 Testcontainers 起真实 PostgreSQL 16，**禁止**用内存数据库替身——RLS 行为无法用替身验证（C-10 / C-64）。

### 6.1 实栈自检：哪些进 CI，哪些不进

一键门禁 `tools/contract-check/run_all_gates.sh` 里有几个**实栈**自检项（需要 Docker）。
它们的 CI 归属**不统一**，理由各不相同：

| 门禁项   | 内容                                | 本地一键门禁 | CI             | 理由                                                                                      |
| -------- | ----------------------------------- | ------------ | -------------- | ----------------------------------------------------------------------------------------- |
| **L-20** | 告警引擎实栈端到端闭环（**17** 条） | ✅ 默认开    | ✅ 阻塞合并    | 真 Prometheus + 真 Collector + 真引擎子进程，CI 有这些前置；**关掉就等于不测 M3-6**       |
| **L-21** | 灰度回滚与应急吊销演练（**9** 条）  | ✅ 默认开    | ✅ 阻塞合并    | 自起一个 PostgreSQL 16 容器，约 **10 秒**；M5-6 / M5-9 的**唯一**验收载体，不跑就没有证据 |
| **L-16** | 容量稳态与多租户（**19** 条）       | ❌ 显式开关  | ❌ **不进 CI** | 需要 `grafana/k6:latest` 镜像 + **被压的真实平台栈**；CI 常规作业没有这些前置             |

```bash
# L-16 需要显式打开
AGENTVISOR_RUN_CAPACITY=1 bash tools/contract-check/run_all_gates.sh
```

> **为什么 L-16 不进 CI**：完整负载实测要**被压的真实平台栈**（API + PG + Redis + MinIO）
> 与 `grafana/k6` 镜像，还要起构建产物当子进程。把一个"在 CI 常规作业里必然跑不起来"的
> 压测作业写进 CI，是**自欺欺人**。
>
> **CI 守的是 k6 脚本的静态形状**（**KT-1~KT-8**，秒级、每次 PR 都跑），
> 完整负载实测由**预发**的发布流水线承担（见 [容量测试 §9.2](./capacity-testing.md)）。
>
> **L-16 的断言是三态的**：`PASS` / `FAIL` / `SKIP`。
> `SKIP` 由显式前置条件触发（压测主机余量），含义是"**这一轮判不出结论**"——
> 它**不是**"平台不达标"，也**不是**"达标"。详见规则 **AC-26 / AC-27**。

---

## 7. Stage 6 —— 制品构建与签名

### 7.1 镜像

| 项       | 规则                                                               |
| -------- | ------------------------------------------------------------------ |
| 构建     | `docker buildx build --platform linux/amd64,linux/arm64`           |
| 多阶段   | `builder` → `runner`；**最终镜像不含构建工具链**                   |
| 基础镜像 | 固定 **digest**（不是 tag）                                        |
| 非 root  | 运行用户 `uid=10001`，`readOnlyRootFilesystem=true`                |
| 标签     | `app-<name>:<semver>-<gitsha>`；同时打 `latest` 与 `<semver>` 别名 |
| 推送     | 合并到 `main` 后推送；`develop` 只构建不推送                       |
| 缓存     | BuildKit 内联缓存 + 远程缓存（`--cache-from type=registry`）       |

> **规则 CI-12**：**镜像必须固定 digest**。用 `node:22-alpine` 这种浮动 tag 会让"同一个 tag 对应不同镜像"，破坏可复现发布与回滚。

### 7.2 供应链

| 项       | 规则                                                              |
| -------- | ----------------------------------------------------------------- |
| SBOM     | 每次构建生成 CycloneDX SBOM（`syft`），随制品归档                 |
| 签名     | `cosign sign`（keyless，OIDC）                                    |
| 溯源     | `cosign attest` 关联 SBOM 与构建 provenance                       |
| 产物清单 | `artifacts.json` 记录每个镜像的 digest、SBOM 哈希、签名、构建时间 |

> **规则 CI-13**：**部署只允许使用 digest**，不使用 tag。tag 只用于人读。

### 7.3 制品晋级

```mermaid
flowchart LR
    A[构建 · digest] --> B[staging 部署]
    B --> C[staging 验证]
    C -->|通过| D[promote · 同一 digest]
    D --> E[prod 部署]
    E --> F[发布后验证]
    C -->|失败| G[废弃 · 不得重建同一 tag]
```

> **规则 CI-14**：**同一制品（digest）晋级，禁止"重新构建"**。staging 验过的二进制必须就是 prod 跑的二进制。重新构建会引入时间差与依赖漂移。

---

## 8. 环境与晋级

| 环境      | 用途            | 规格                          | 数据     | 触发             |
| --------- | --------------- | ----------------------------- | -------- | ---------------- |
| `dev`     | 本地 / 功能分支 | 单机 compose                  | 种子数据 | PR 手动          |
| `staging` | 集成验证        | **≥ 生产 70%**（M5-3 阻塞项） | 脱敏快照 | 合并到 `develop` |
| `prod`    | 生产            | 100%                          | 真实     | 打 tag + 审批    |

| 环境      | PostgreSQL | Temporal                          | 队列      | 密钥                  |
| --------- | ---------- | --------------------------------- | --------- | --------------------- |
| `dev`     | 本地容器   | 本地容器                          | 本地 NATS | `.env` 明文（仅本地） |
| `staging` | 独立实例   | **独立 namespace**（M4-4 阻塞项） | 独立      | KMS 托管              |
| `prod`    | 高可用实例 | 独立 namespace                    | 独立      | KMS 托管              |

> **规则 CI-15**：**Temporal namespace 必须按环境隔离**。否则 staging 的故障注入会污染 prod 的执行态（M4-4 阻塞项）。
>
> **规则 CI-16**：**`dev` 环境禁止使用真实密钥**。CI 提供 `secret-scan` 断言：`dev` 镜像的层中不含生产密钥指纹。

### 8.1 发布节奏

| 分支                    | 触发              | 目标环境            | 审批                           |
| ----------------------- | ----------------- | ------------------- | ------------------------------ |
| `feature/*` → `develop` | PR 合并           | staging 自动部署    | 1 人 approval                  |
| `develop` → `release/*` | PR 合并           | staging 部署 + 冒烟 | 1 人 approval                  |
| `release/*` → `main`    | PR 合并（打 tag） | prod 部署           | **2 人 approval** + 发布负责人 |
| `hotfix/*` → `main`     | PR 合并           | prod 部署           | **2 人 approval**              |

> **规则 CI-17**：**生产发布必须 2 人 approval**，且其中至少一人是发布负责人。契约破坏性变更（`major`）额外需要平台负责人评审（ES-80 / ES-32）。

---

## 9. Stage 9~10 —— 生产发布与回滚触发

### 9.1 发布步骤

| 步  | 动作                                 | 验证              | 失败处理           |
| --- | ------------------------------------ | ----------------- | ------------------ |
| 1   | 记录当前版本 digest 与指标基线       | 基线已落库        | 阻塞               |
| 2   | 执行数据库迁移 Job                   | 迁移成功 + 无长锁 | 回滚迁移（若可逆） |
| 3   | 滚动部署 API（先 10% → 观察 → 100%） | 就绪探针通过      | 自动回滚           |
| 4   | 滚动部署 Worker                      | 无积压增长        | 自动回滚           |
| 5   | 滚动部署 Adapter Runtime             | 冒烟用例通过      | 自动回滚           |
| 6   | 部署控制台静态资源                   | 页面可访问        | 回滚静态资源       |
| 7   | 发布后验证（§9.2）                   | 全部通过          | 自动回滚           |
| 8   | 发布通告                             | 通告已发出        | 人工补发           |

### 9.2 发布后验证（自动回滚判据）

以下任一条件在 **10 分钟观察窗口内**触发，即**自动回滚**：

| #   | 判据            | 阈值                        | 数据源                                      |
| --- | --------------- | --------------------------- | ------------------------------------------- |
| 1   | 平台 5xx 比例   | > 1%（对比基线）            | `agent_call_total{result="platform_error"}` |
| 2   | 平台侧 p99 时延 | > 基线 1.5 倍               | `agent_call_duration_ms`                    |
| 3   | 调用成功率      | < 基线 − 2 个百分点         | `agent_call_total`                          |
| 4   | 健康裁决异常    | 观测态在 5 分钟内大面积翻转 | `agent_health_evidence` 增量                |
| 5   | 数据库错误      | > 10 次/分钟                | 应用日志错误计数                            |
| 6   | 部署健康        | 出现 `CrashLoopBackOff`     | K8s 事件                                    |

> **规则 CI-18**：**自动回滚是默认行为，不是一种可选策略**。回滚判定由流水线执行，不依赖人工观察。回滚失败（回滚后仍不健康）才升级为事故，交给 [事故响应](./runbooks/incident-response.md)。
>
> **规则 CI-19**：**回滚只回滚应用制品，不回滚数据库**。数据库回滚只在迁移本身可逆且未产生新数据写入时由人工执行（见 [数据迁移](../data/migration.md)）。这条避免了"回滚应用但 schema 已变"造成的更坏故障。

### 9.3 人工回滚触发

| 触发                                 | 决策人            | 时限                                           |
| ------------------------------------ | ----------------- | ---------------------------------------------- |
| 发布后 30 分钟内发现功能缺陷         | 发布负责人        | 立即                                           |
| 引发 P1 / P0 事故                    | 事故指挥（IC）    | 按 [事故响应](./runbooks/incident-response.md) |
| 指标异常但未触发自动判据             | 发布负责人 + 值班 | 30 分钟内决策                                  |
| 依赖服务（KMS / Temporal / IdP）故障 | 值班              | 按事故分级                                     |

> **规则 CI-20**：**灰度回滚（改权重）不超过 5 分钟**（M5-6）。这是 `PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}` 存在的根本原因——没有写端点就没有快速止血手段（C-65）。

---

## 10. 数据库迁移在流水线中的位置

```mermaid
sequenceDiagram
    participant CI as CI 流水线
    participant J as 迁移 Job
    participant DB as PostgreSQL
    participant API as API（滚动部署）
    CI->>J: 启动迁移 Job（与新镜像同版本）
    J->>DB: 申请 advisory lock
    J->>DB: 执行迁移（向后兼容）
    DB-->>J: 成功
    J-->>CI: 退出码 0
    CI->>API: 滚动部署新版本
    Note over CI,API: 迁移先行，代码后行
```

| 规则                           | 说明                                             |
| ------------------------------ | ------------------------------------------------ |
| 迁移必须**先于**新版本代码生效 | 新代码依赖新列 → 先加列                          |
| 迁移 Job 与应用镜像**同版本**  | 避免"迁移脚本与代码逻辑版本错配"                 |
| 迁移用 `advisory lock` 串行化  | 多个 Job 并发会互相冲突                          |
| 迁移必须**向后兼容**           | 见 [发布与灰度](./release-rollout.md) 的兼容规则 |
| 删列必须跨两个版本             | 第一个版本停止读写，第二个版本才删               |

> **规则 CI-21**：**迁移失败必须阻塞发布**，不得跳过。迁移是发布的一部分，不是发布的前置建议。
>
> **规则 CI-22**：迁移 Job 必须有**超时**（默认 10 分钟）与**自动回滚**（仅当迁移可逆）。

---

## 11. 密钥在 CI 中的处理

| 项       | 规则                                                  |
| -------- | ----------------------------------------------------- |
| 拉取     | OIDC 联合身份（keyless），不使用长期 AK/SK            |
| 作用域   | 按仓库 + 按环境隔离；prod 拉取需额外审批              |
| 生命周期 | 短期凭据（≤ 1 小时），Job 结束即失效                  |
| 日志     | 打印前经 `@agentvisor/logger` 脱敏（ES-61）           |
| 禁止     | 禁止 `echo $SECRET`；禁止把 `.env` 作为 artifact 上传 |
| 禁止     | 禁止在 PR 触发的流水线中注入 prod 密钥                |

> **规则 CI-23**：**来自 fork 的 PR 一律不注入任何密钥**，且只运行不接触外部服务的子集（静态门禁 + 契约门禁 + 单测）。这既是安全要求，也避免 PR 触发生产侧副作用。

---

## 12. 缓存与执行效率

| 缓存              | 键                 | 失效条件              |
| ----------------- | ------------------ | --------------------- |
| pnpm store        | lockfile hash      | `pnpm-lock.yaml` 变更 |
| Turbo 任务缓存    | 源文件 + 配置 hash | 任一依赖变更          |
| Docker BuildKit   | 镜像层 hash        | 基础镜像 digest 变更  |
| Playwright 浏览器 | 浏览器版本         | 手动                  |

> **规则 CI-24**：**缓存不得缓存测试结果**。测试结果缓存会导致"代码没变但测试没跑"被误认为已验证。Turbo 的 `test` 任务必须标记 `cache: false`。

---

## 13. 依赖与缓存锁定

| 项       | 规则                                                    |
| -------- | ------------------------------------------------------- |
| 安装     | 全部使用 `--frozen-lockfile`                            |
| CI 镜像  | 固定 digest                                             |
| 工具版本 | `node` / `pnpm` / `python` 版本由 `.tool-versions` 固定 |
| 基础镜像 | 固定 digest（CI-12）                                    |
| 数据库   | CI 用 `postgres:16-alpine`，与生产同大版本              |

> **规则 CI-25**：**CI 与生产的 PostgreSQL 大版本必须一致**（均为 16）。跨大版本的 DDL 行为差异会让 RLS 与 CHECK 约束的验证失真。

---

## 14. 门禁速查矩阵

| 门禁                                  | 阻塞合并 | 阻塞发布 | 本地可复现                         |
| ------------------------------------- | -------- | -------- | ---------------------------------- |
| 静态门禁（lint / format / typecheck） | ✅       | ✅       | ✅                                 |
| 依赖与安全扫描                        | ✅       | ✅       | 部分（审计）                       |
| 单测 + 覆盖率                         | ✅       | ✅       | ✅                                 |
| 契约门禁（Stage 4 全部 23 项）        | ✅       | ✅       | ✅（除 DDL / 迁移链建库需 Docker） |
| 集成 / RLS / 契约测试                 | ✅       | ✅       | 需 Docker                          |
| E2E 关键路径                          | ✅       | ✅       | 需 Docker                          |
| E2E 全量                              | ❌       | ✅       | 需 Docker                          |
| 实栈自检（L-20 告警 / L-21 灰度演练） | ✅       | ✅       | 需 Docker                          |
| 容量实测（L-16）                      | ❌       | ❌       | 需 Docker + k6 镜像（**不进 CI**） |
| 制品构建 + SBOM + 签名                | ✅       | ✅       | ❌                                 |
| staging 验证                          | —        | ✅       | ❌                                 |
| 发布后验证 + 自动回滚                 | —        | ✅       | ❌                                 |

---

## 15. 本地复现完整门禁

```bash
# 一键执行与 CI Stage 1~5 等价的检查
bash tools/contract-check/run_all_gates.sh
```

等价的手工命令序列：

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:coverage
python docs/contracts/verify-contracts.py --samples
python docs/contracts/sync-openapi-schemas.py --check
python -m openapi_spec_validator docs/contracts/openapi.yaml
python docs/platform/_check_console_coverage.py
python docs/_lint_docs.py
python tools/contract-check/check_archive_migration.py
python tools/contract-check/check_open_issues.py
python tools/contract-check/check_resource_model.py
python tools/contract-check/check_compose_sync.py
python tools/contract-check/check_migration_baseline.py
python tools/contract-check/check_ledger_entry.py
python tools/contract-check/check_id_prefixes.py
python tools/contract-check/check_permission_matrix.py
python tools/contract-check/check_metric_catalog.py
python tools/contract-check/sync_doc_stats.py --check
pnpm codegen:check
```

> **规则 CI-26**：**每个阻塞门禁都必须有等价的本地可复现命令**。做不到的门禁意味着开发者无法自查，只能靠 CI 报错，效率与信任度双输。
>
> **规则 CI-27**：本地脚本 `tools/contract-check/run_all_gates.sh` 与 CI 配置**必须同源**——CI 调用该脚本，而不是各写一套命令。

---

## 16. 通知与状态

| 事件         | 通道                   | 内容                                                |
| ------------ | ---------------------- | --------------------------------------------------- |
| PR 检查失败  | PR 评论 + 失败步骤摘要 | 失败命令与输出片段                                  |
| 契约门禁失败 | PR 评论 + 开发者频道   | 失败项编号（V3 / AI-C2 / M0-x …）                   |
| staging 部署 | 开发者频道             | 版本 + 环境 + 链接                                  |
| 生产发布     | 全体频道 + 状态页      | 版本、变更摘要、回滚入口                            |
| 自动回滚     | 值班频道（高优先级）   | 触发判据 + 版本 + 回滚结果                          |
| 生产事故     | 事故频道 + 状态页      | 按 [事故响应](./runbooks/incident-response.md) 模板 |

> **规则 CI-28**：**生产发布的通告必须包含"回滚入口"**（一条可复制执行的命令或链接）。值班在事故中不应临时找文档。

---

## 17. 规则汇总

| 编号      | 规则                                                      |
| --------- | --------------------------------------------------------- |
| **CI-01** | 契约门禁不可跳过、不可 `continue-on-error`                |
| **CI-02** | 禁止整文件 `eslint-disable`；CI 校验被关闭的 error 级规则 |
| **CI-03** | 禁止 `process.env` 直读；启动冒烟验证必填配置缺失即失败   |
| **CI-04** | 漏洞豁免必须登记到威胁模型的残余风险表                    |
| **CI-05** | 密钥扫描必须覆盖 git 历史                                 |
| **CI-06** | 代码生成物必须与真源零漂移（重新生成后 `git diff` 为空）  |
| **CI-07** | 覆盖率门槛不可在 CI 中降级                                |
| **CI-08** | `docs/_archive/` 是旧路径检查的唯一豁免区                 |
| **CI-09** | 一个冲突编号只能有一个裁决落点                            |
| **CI-10** | E2E 全量不阻塞 hotfix，但需 2 小时内补跑                  |
| **CI-11** | 集成测试必须用真实 PostgreSQL 16，禁用内存替身            |
| **CI-12** | 镜像必须固定 digest                                       |
| **CI-13** | 部署只允许使用 digest，tag 仅供人读                       |
| **CI-14** | 同一制品（digest）晋级，禁止重新构建                      |
| **CI-15** | Temporal namespace 必须按环境隔离                         |
| **CI-16** | `dev` 环境禁止使用真实密钥                                |
| **CI-17** | 生产发布需 2 人 approval，含发布负责人                    |
| **CI-18** | 自动回滚是默认行为，不依赖人工观察                        |
| **CI-19** | 回滚只回滚应用制品，不回滚数据库                          |
| **CI-20** | 灰度回滚不超过 5 分钟（M5-6）                             |
| **CI-21** | 迁移失败必须阻塞发布                                      |
| **CI-22** | 迁移 Job 必须有超时与自动回滚（可逆时）                   |
| **CI-23** | fork PR 不注入任何密钥，只跑无副作用子集                  |
| **CI-24** | 缓存不得缓存测试结果                                      |
| **CI-25** | CI 与生产的 PostgreSQL 大版本一致（均 16）                |
| **CI-26** | 每个阻塞门禁都必须有等价本地命令                          |
| **CI-27** | 本地门禁脚本与 CI 配置同源                                |
| **CI-28** | 生产发布通告必须包含回滚入口                              |
| **CI-29** | 发布后验证的 6 条自动回滚判据不可被单独关闭               |
| **CI-30** | 迁移与代码发布顺序固定为"迁移先行、代码后行"              |
| **CI-31** | 前端组件测试用 Vitest，不并入 Jest（ES-43）               |

---

## 18. 自检清单

- [ ] Stage 4 的 20 项契约检查在 CI 中**全部阻塞**
- [ ] `python docs/contracts/verify-contracts.py --samples` 通过
- [ ] `python docs/contracts/sync-openapi-schemas.py --check` 通过
- [ ] `python -m openapi_spec_validator docs/contracts/openapi.yaml` 通过
- [ ] `python docs/platform/_check_console_coverage.py` 反向覆盖率 ≥ 95% 且枚举闭集 CE-1~CE-3 全绿
- [ ] `python docs/_lint_docs.py` 0 断链
- [ ] `python tools/contract-check/check_archive_migration.py` 快照基线一致 + 迁移覆盖 62/62
- [ ] `python tools/contract-check/check_open_issues.py` 台账字段齐全、状态一致、无悬空引用
- [ ] `python tools/contract-check/check_resource_model.py` 44 个校验项全通过
- [ ] DDL 在 PostgreSQL 16 上执行成功，冒烟 20/20 PASS
- [ ] 镜像固定 digest，SBOM 与签名齐全
- [ ] staging 与 prod 用同一 digest 晋级
- [ ] 6 条自动回滚判据全部生效
- [ ] 迁移 Job 先于应用部署
- [ ] fork PR 无密钥注入
- [ ] 本地 `tools/contract-check/run_all_gates.sh` 与 CI 同源

---

## 19. 相关文档

| 文档                                              | 关系                            |
| ------------------------------------------------- | ------------------------------- |
| [工程规范](./engineering-standards.md)            | 分层、覆盖率、提交与分支策略    |
| [契约测试](./testing/contract-testing.md)         | 契约断言规则与用例编号          |
| [测试策略](./testing/test-strategy.md)            | 各层测试边界                    |
| [验收标准](./testing/acceptance-criteria.md)      | M0~M5 逐条验收                  |
| [发布与灰度](./release-rollout.md)                | 发布开关、影子流量、DB 兼容规则 |
| [部署拓扑](./deployment-topology.md)              | 生产形态、迁移 Job、探针        |
| [密钥管理](./secrets-management.md)               | 密钥边界                        |
| [数据迁移](../data/migration.md)                  | 迁移流程与回滚                  |
| [配置与环境变量清单](../operations/config-env.md) | 环境变量真源                    |
| [观测性 SLO](./observability-slo.md)              | 自动回滚判据的数据源定义        |
| [里程碑](../roadmap/milestones.md)                | 门禁与里程碑的对齐              |
