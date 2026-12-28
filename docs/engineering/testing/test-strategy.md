# 测试策略

> **文档编号**：ENG-TEST-001
> **版本**：v1.0
> **状态**：冻结（受 ADR-0002 契约冻结机制约束）
> **真源定位**：**测试分层边界、测试替身策略、关键场景编号空间、缺陷分级与准入门禁**的唯一真源。
> **依赖真源**：
>
> - 覆盖率门槛数值 → [`docs/engineering/engineering-standards.md`](../engineering-standards.md)（本文只规定"如何执行与判定"，不重新定义数值）
> - 契约真源与错误码 → [`docs/contracts/openapi.yaml`](../../contracts/openapi.yaml)、[`docs/contracts/error-codes.yaml`](../../contracts/error-codes.yaml)
> - 期望态 / 观测态语义 → [`docs/domain/state-machines.md`](../../domain/state-machines.md)
> - 租户隔离强制规则 → [`docs/domain/tenancy-isolation.md`](../../domain/tenancy-isolation.md)
> - 权限点与角色 → [`docs/security/roles-permissions.md`](../../security/roles-permissions.md)
> - 限流与配额口径 → [`docs/security/rate-quota.md`](../../security/rate-quota.md)
> - 性能场景与红线 → [`docs/engineering/capacity-testing.md`](../capacity-testing.md)（本文只规定"什么时候跑、门槛是什么"）
> - SLI 口径 → [`docs/engineering/observability-slo.md`](../observability-slo.md)
> - 里程碑硬指标 → [`docs/roadmap/milestones.md`](../../roadmap/milestones.md)

**本文使用专用规则前缀 `TS-01` ~ `TS-30`**，与工程规范的 `ES-*`、容量测试的 `CT-*`、观测性的 `O-*`、里程碑的 `M*` / `MS-*`、权限的 `RP-*`、领域的 `LF-*` / `DR-*`、编排的 `O-0x`、限流的 `RQ-*`、审计的 `A-*`、契约的 `C-*`、版本的 `V-*`、数据的 `N-*`、告警的 `R-*` **均不冲突**。

## 相关

- [工程规范](../engineering-standards.md) —— Monorepo 结构、模块边界、覆盖率门槛、提交规范
- [容量测试](../capacity-testing.md) —— k6 场景、性能基线与性能红线
- [SLO 与观测](../observability-slo.md) —— SLI/SLO 口径与告警规则名
- [发布与灰度](../release-rollout.md) —— 性能红线即发布阻塞条件
- [多租户隔离](../../domain/tenancy-isolation.md) —— RLS 与应用层归属校验
- [角色与权限](../../security/roles-permissions.md) —— 65 个 operation 的权限矩阵
- [Manifest 契约](../../contracts/agent-manifest.md) —— 注册清单字段与平台规则
- [错误码真源](../../contracts/error-codes.yaml) —— 码表唯一权威
- [里程碑](../../roadmap/milestones.md) —— M0~M5 硬指标

> 本文另有两位"邻居"：同目录的 [契约测试](./contract-testing.md)（契约断言细则）与 [CI/CD](../ci-cd.md)（流水线阶段与凭据）。本文只给出**分工边界**，不复制它们的内容；完整链接清单见 [§15](#15-相关文档)。

## 0. 定位与适用范围

平台有 65 个 operation、21 张启用 RLS 的业务表、6 个项目角色、3 个 SDK 包、两套接入模式。只写 "happy path 单测" 会让以下四类问题一路漏到生产，本文逐条封死：

| 问题                                         | 本文的封死方式                                |
| -------------------------------------------- | --------------------------------------------- |
| 同一个错误码在不同接口返回不同 HTTP 状态     | §6 契约层：遍历码表断言 `code → HTTP` 是函数  |
| 跨租户数据在某个读接口上漏了过滤             | §5 的 `TC-TEN-*` 族 + §9 的 RLS 越权用例集    |
| 灰度权重写了 80/20 实际命中 100/0            | §5 的 `TC-GRAY-*` 族：样本 ≥ 10000 偏差 ≤ ±2% |
| 智能体返回 `HTTP 200 + 非 0 code` 被当成成功 | §5 的 `TC-ADAPT-*` 族：两套模式各一套断言     |

**在范围内**：测试分层定义、各层的门禁与失败含义、覆盖率执行口径、测试替身策略、测试数据与语料维护、关键场景的用例编号空间与断言要点、缺陷分级与准入规则、本地与 CI 的执行命令清单。

**不在范围内**（本文不覆盖的内容及其真源）：覆盖率门槛的**具体数值** → [工程规范 §5](../engineering-standards.md)；契约的**逐条断言期望值**、遍历顺序、报告格式 → 同目录 [契约测试](./contract-testing.md)；CI 流水线的**阶段编排、并发策略、缓存、凭据** → [CI/CD](../ci-cd.md)；压测脚本、容量模型、性能红线数值 → [容量测试](../capacity-testing.md)；SLI / SLO 的统计口径与 PromQL → [SLO 与观测](../observability-slo.md)；里程碑验收清单 → [里程碑](../../roadmap/milestones.md)；权限点与角色的**定义** → [角色与权限](../../security/roles-permissions.md)。

> **规则 TS-01**：本文**不得**重新定义任何其他文档的真源内容。出现分歧时以被引用的真源为准，本文按 [冲突裁决台账](../../conflict-ledger.md) 的流程修订。

## 1. 测试分层

### 1.1 七层定义

```mermaid
flowchart TB
  A["性能与容量层 · k6 · 阻塞发布"]
  B["安全测试层 · SAST/SCA/DAST/密钥扫描 · 合并+发布"]
  C["端到端层 · E2E · 合并（冒烟）+ 发布（全量）"]
  D["集成层 · Testcontainers · 阻塞合并"]
  E["契约层 · openapi/错误码/Manifest · 阻塞合并"]
  F["组件层 · UseCase/仓储/策略 · 阻塞合并"]
  G["单元层 · domain 纯函数 · 阻塞合并"]
  A --> B --> C --> D --> E --> F --> G
```

| 层         | 目的                              | 范围                                                             | 工具                                                                                      | 运行时机                                       | 门禁（阻塞合并）                                | 失败含义                                                               |
| ---------- | --------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------- |
| **单元**   | 验证纯函数与值对象                | `domain` 层纯 TS、`packages/protocol` 的构造器                   | Jest + Istanbul                                                                           | 每次 PR                                        | **是**                                          | 领域规则写错，定位成本最低的一层                                       |
| **组件**   | 验证单个 UseCase 的编排与事务边界 | `application` 层用例、仓储实现（对 Testcontainers 的真实 DB）    | Jest + Testcontainers                                                                     | 每次 PR                                        | **是**                                          | 用例编排或幂等处理错误                                                 |
| **契约**   | 验证对外形状与错误语义            | `openapi.yaml` / `error-codes.yaml` / Manifest schema / 统一包络 | `verify-contracts.py`、`sync-openapi-schemas.py`、`openapi-spec-validator`、Jest 契约套件 | 每次 PR                                        | **是**                                          | 对外契约被破坏，**必须**先改真源再改代码                               |
| **集成**   | 验证跨进程协作                    | 平台 API + PostgreSQL 16 + Redis + Temporal + Fake Agent         | Jest + Testcontainers + Supertest                                                         | 每次 PR                                        | **是**                                          | 多组件协同（outbox、幂等键、RLS）出错                                  |
| **端到端** | 验证用户可见的完整旅程            | 跨全部进程的注册 → 部署 → 调用 → 观测 → 吊销                     | Playwright / Supertest + 故障注入器                                                       | 每次 PR 跑冒烟子集；合并到 `develop` 后跑全量  | PR 冒烟 **是**；全量 **阻塞发布**               | 全链路断裂，或某接口行为与契约不符                                     |
| **性能**   | 验证时延、吞吐与红线              | 平台接入层（路由 / 记账 / 观测写入）                             | k6                                                                                        | 每次 PR 冒烟；每日 `main` 回归；里程碑验收全量 | PR 冒烟 **是**；全量 **阻塞发布**               | 触达性能红线（[容量测试 §8](../capacity-testing.md) 的 RL-01 ~ RL-10） |
| **安全**   | 验证不存在已知漏洞与越权路径      | 代码、依赖、镜像、运行时、租户边界                               | ESLint(type-aware) / Semgrep / osv-scanner / Trivy / gitleaks / OWASP ZAP                 | 每次 PR；DAST 每日与发布前                     | SAST / SCA / 密钥扫描 **是**；DAST **阻塞发布** | 出现可利用漏洞或跨租户可见性                                           |

> **规则 TS-02**：层与层的**唯一分界线是"是否跨越进程或网络边界"**。跨进程边界的逻辑不得写在单元层（它会退化成 Mock-heavy 的假测试），纯函数的逻辑不得写在集成层（它会拖慢流水线且掩盖定位）。
>
> **规则 TS-03**：**每个 operation（65 个）至少有一条契约层断言**；**每个权限点**（[角色与权限 §5.3](../../security/roles-permissions.md) 的闭集）至少有一条 `TC-TEN-*` 越权用例。缺一即 CI 门禁失败。
>
> **规则 TS-04**：单元层与组件层**必须**在 **5 分钟**内跑完，集成层 **10 分钟**内，端到端冒烟子集 **8 分钟**内，单次 PR 的全部阻塞性测试合计 **≤ 20 分钟**；超时即视为分层失衡，必须拆分或降级到更下层。
>
> **规则 TS-05**：**禁止"假绿"测试**。禁止恒真断言（`expect(true).toBe(true)`）、无 `expect` 的用例、以 `try/catch` 吞掉断言失败。新增测试文件若无断言语句，由 lint 规则直接报错。

### 1.2 CI 与测试层次的关系

```mermaid
flowchart LR
  subgraph PRG["PR 门禁 · 阻塞合并"]
    direction TB
    P1["lint / format / typecheck"]
    P2["单元 + 组件 + 覆盖率"]
    P3["契约测试 + 集成测试"]
    P4["SAST / SCA / 密钥扫描"]
    P5["E2E 冒烟子集 + k6 性能冒烟"]
    P1 --> P2 --> P3 --> P4 --> P5
  end
  subgraph MG["main 与定时 · 阻塞发布"]
    direction TB
    M1["全量 E2E"]
    M2["k6 all 场景 + 覆盖率复核 + DAST"]
    M3["DDL 冒烟 RLS-1 ~ RLS-9"]
    M1 --> M2 --> M3
  end
  PRG ==>|"合并到 develop 后触发"| MG
```

> **规则 TS-06**：PR 门禁与发布门禁**不是同一套命令**。PR 门禁跑**子集**，发布门禁跑**全量**；两者的判定标准分别写在 §12 与 §10。禁止把"PR 通过"当作"发布通过"。
>
> **规则 TS-07**：CI 中的每个测试步骤必须**失败即非零退出码**，禁止 `continue-on-error` 或 `|| true`。M0-11 已把契约门禁定为永久阻塞项，本文的所有测试门禁继承该原则。

## 2. 覆盖率门槛

覆盖率数值**唯一真源**是 [工程规范 §5](../engineering-standards.md)，在 `jest.config.ts` 的 `coverageThreshold` 中硬编码。下表仅为**引用**，用于说明本文的判定口径；修改数值必须先改 [里程碑](../../roadmap/milestones.md)。

| 范围                                                  | 行覆盖率 | 分支覆盖率 | 函数覆盖率 | 语句覆盖率 | 阻塞发布 |
| ----------------------------------------------------- | -------- | ---------- | ---------- | ---------- | -------- |
| 全局                                                  | ≥ 80%    | ≥ 75%      | ≥ 70%      | ≥ 80%      | 是       |
| `packages/protocol`                                   | ≥ 95%    | ≥ 90%      | ≥ 90%      | ≥ 95%      | 是       |
| `packages/adapter-sdk`                                | ≥ 90%    | ≥ 85%      | ≥ 85%      | ≥ 90%      | 是       |
| `packages/db` / `packages/tenancy`                    | ≥ 85%    | ≥ 80%      | ≥ 80%      | ≥ 85%      | 是       |
| `apps/adapter-runtime`                                | ≥ 80%    | ≥ 75%      | ≥ 70%      | ≥ 80%      | 是       |
| `apps/*`                                              | ≥ 80%    | ≥ 75%      | ≥ 70%      | ≥ 80%      | 是       |
| `packages/sdk-typescript` / `sdk-python` / `sdk-java` | ≥ 70%    | ≥ 60%      | ≥ 60%      | ≥ 70%      | 是       |

**平台核心 vs SDK 的差异理由**（本文的判定口径）：平台核心（`protocol` / `adapter-sdk` / `db` / `tenancy` 与 `apps/*`）承载**契约语义、隔离判定与归一化逻辑**，错误直接导致越权或契约破坏，因此按行覆盖率 80% ~ 95% 收口；三个 SDK 包只做**协议封装**，其分支复杂度来自各语言生态差异，且发版节奏独立，因此放宽到行覆盖率 ≥ 70%、分支 ≥ 60%。

> **规则 TS-08**：覆盖率判定必须**同时**满足全局门槛与**包级门槛**两条线；只满足全局门槛而违反包级门槛即判**失败**（例如 `packages/protocol` 行覆盖率 92% 即失败）。
>
> **规则 TS-09**：**每个新增或修改的源文件**，其覆盖率**不得低于**所在范围的对应门槛。禁止"新增文件 0 覆盖"来拉低整体数字。
>
> **规则 TS-10**：`packages/protocol/src/generated/` 是代码生成物，**不计入**覆盖率统计，但**生成脚本本身必须有测试**（对应 ES-40）。
>
> **规则 TS-11**：禁止用 `/* istanbul ignore file */` 整体豁免文件来绕过门槛；`istanbul ignore` 在 `domain` 层以外使用必须写明理由并附 issue 编号（对应 ES-41）。**新增 / 修改文件行覆盖率低于门槛的 PR，评审人直接打回。**

**覆盖率之外的强制判定**：覆盖率只是下限。下列三类"看起来覆盖了但没意义"的情况由 §10 的缺陷分级兜底——只断言"没抛异常"、不断言结果值；只走 happy path、异常分支用 `expect.anything()` 敷衍；用一个大 `it()` 覆盖多个断言点（**禁止**：一个用例只断言一个行为点）。

## 3. 测试替身策略

| 替身               | 用途                                                     | 实现位置                                          | 关键约束                                                                                                  |
| ------------------ | -------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Fake Agent**     | 模拟智能体侧 HTTP 服务（native 与 adapted 两套 Profile） | `packages/test-utils/src/fake-agent/`             | 独立进程、随机端口；默认**阻断出网**；能按脚本返回任意状态码 / 包络 / SSE 序列                            |
| **Mock Temporal**  | 模拟编排引擎                                             | `@temporalio/testing` 或 Temporal TestServer 容器 | namespace 按运行隔离 `test-<runId>`；禁止连到共享 / 预发 namespace                                        |
| **Testcontainers** | 真实 PostgreSQL 16 / Redis                               | 集成层                                            | 镜像 tag 固定 **16.x / 7.x**；每个测试套件独立容器、TTL ≤ **15 分钟**；`app.tenant_id` 必须走 `SET LOCAL` |
| **桩时钟**         | 冻结 / 推进时间                                          | `packages/test-utils/src/clock.ts`                | 心跳、超时、限流窗口、24h 任务上限的用例**必须**使用桩时钟；单条用例真实 `sleep` 不得超过 **2 秒**        |
| **桩 KMS**         | 解析 `secret://` 引用                                    | `packages/test-utils/src/fake-kms.ts`             | 密钥只存内存 map，**禁止**落盘、禁止进日志、禁止进快照                                                    |

> **规则 TS-12**：**Fake Agent 是唯一的智能体替身**。禁止在测试中直接 Mock 平台的 HTTP 客户端来"假装"智能体返回——那会跳过归一化路径，使 `TC-ADAPT-*` 族失去意义。Fake Agent 必须走**真实 socket**。
>
> **规则 TS-13**：Fake Agent 必须**双 Profile**：`native` 返回统一包络；`adapted` 返回私有协议（可返回 `HTTP 200 + 非 0 code`、非 JSON、非包络结构），用于驱动归一化断言。缺任一 Profile，Adapter 契约测试判定为**不完整**。
>
> **规则 TS-14**：Mock Temporal 只能用于**编排提交与执行态镜像**的验证；**禁止**用 Mock Temporal 断言编排 DSL 的校验结果（那是纯函数，走单元层）。
>
> **规则 TS-15**：桩 KMS / 桩时钟 / Fake Agent **禁止**在生产构建中被 import（由 `packages/config` 的环境校验 + 打包期检查保证）。测试替身泄漏到生产镜像即 S0 缺陷。

## 4. 数据与环境管理

### 4.1 测试数据工厂

所有测试数据由 `packages/test-utils` 的工厂函数生成，禁止在用例里裸写 `INSERT`：

| 工厂                                                                                                        | 产出                                                         | 说明                                                                       |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `makeTenant(seq)` / `makeProject(tenantId, name)` / `makeEnvironment(projectId, name)`                      | `tn_<runId><seq>` / `prj_<runId><seq>` / `env_<runId><seq>`  | 每个用例独立租户；项目名唯一；环境名取 `dev` / `test` / `staging` / `prod` |
| `makeAgent(tenantId, name)` / `makeVersion(agentId, semver)` / `makeDeployment(agentId, versionId, weight)` | `agt_<runId><seq>` / `agv_<runId><seq>` / `dep_<runId><seq>` | 名称在租户内唯一；SemVer 合法；`weight ∈ [0, 10000]`                       |
| `makeManifest(overrides)` / `makeCredential(direction)`                                                     | Manifest 对象 / `cred_<runId><seq>`                          | 基于 `valid-full.json` 深合并；`direction ∈ {inbound, outbound}`           |

> **规则 TS-16**：**一个用例只使用一个租户**。需要跨租户场景时由用例显式创建第二个租户，并**断言跨租户不可见**。禁止"共用一个全局租户 + 靠 `DELETE` 清理"的做法——它会在并发执行时互相污染。
>
> **规则 TS-17**：**测试数据的租户隔离必须在数据层被验证**：数据工厂写入后，必须以 `visor_app` 角色（`NOSUPERUSER NOBYPASSRLS`）读取一次并断言行数相符，防止测试在超级用户连接下"假通过"。
>
> **规则 TS-18**：**确定性种子**。测试环境的 `SEED` 固定为 `20260101`；随机数一律用带种子的 PRNG，禁止直接调用 `Math.random()` / `uuid4()`（生产代码中允许，但测试中必须通过注入的 PRNG）。同一提交重跑 **100 次结果必须完全一致**。
>
> **规则 TS-19**：**可重放**。任何失败的用例必须输出足以复现的上下文：`trace_id`（`tr_<26位ULID>`）、`request_id`（`req_<26位ULID>`）、`Idempotency-Key`、`runId`。用例日志缺少这三者即视为缺陷（起评 S2）。

**环境矩阵与环境隔离**

| 环境 | 数据库                          | Redis                   | Temporal       | 智能体侧   | 用途                      |
| ---- | ------------------------------- | ----------------------- | -------------- | ---------- | ------------------------- |
| 本地 | docker compose 的 PostgreSQL 16 | docker compose 的 Redis | TestServer     | Fake Agent | 开发自测                  |
| CI   | Testcontainers（每次新建）      | Testcontainers          | TestServer     | Fake Agent | PR 门禁                   |
| 预发 | 独立实例                        | 独立实例                | 独立 namespace | 真实接入方 | 发布前验收、DAST、k6 全量 |

预发的 Temporal namespace 必须按环境独立（对应 M4-4 的阻塞项），故障注入**不得**污染生产 namespace；CI 容器的数据卷**每次运行重建**，不得跨次复用；预发环境的 `projects.settings.rate_limits` 在压测前必须放开（[容量测试 CT-P-01](../capacity-testing.md)），否则压测会被 `10006` 截断。

## 5. 关键场景的测试设计

### 5.1 场景族总表

`TC-*` **用例编号体系**的真源在同目录 [契约测试](./contract-testing.md)；本表的十九个**族前缀**是本文为集成 / 端到端 / 性能 / 安全类用例建立的命名空间。契约类用例的具体编号由契约测试定义（如 `TC-REG-MANIFEST-1`、`TC-ORC-O01-1`），与本文的族前缀**同根不冲突**；本文只规定族前缀、覆盖层级与规模下限。

| 场景族             | 用例编号前缀                                                                                                                                                                | 覆盖层级      | 用例数下限 | 核心断言要点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 注册与幂等         | `TC-REG-*`                                                                                                                                                                  | 契约 + 集成   | **25**     | 同 `agent` + 同 `version` + 同 `manifest_hash` → HTTP 200 且 `idempotent=true`；同 `agent` + 同 `version` + 不同 `manifest_hash` → `20002`；同 `Idempotency-Key` + 不同 body → `10010`；同租户重名 → `20005`（HTTP 409）；**跨租户同名允许**；`agents/validate` 不落库、不写审计                                                                                                                                                                                                                                                                                                                                                                                       |
| 凭证轮换与吊销     | `TC-SEC-*`                                                                                                                                                                  | 集成 + 端到端 | **12**     | 出向凭证明文**仅在创建 / 轮换响应返回一次**；`listCredentials` 100% 不返回明文或哈希；轮换后新旧凭证**双活窗口 = 2 × `heartbeat_interval_sec`**；吊销到旧密钥完全不可用 **≤ 5 分钟**；越权读取他人凭证 → `40001` / `40003`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 灰度路由           | `TC-GRAY-*`                                                                                                                                                                 | 单元 + 集成   | **10**     | 候选集合**只含** `status = 'enabled'` 的部署；`weight = 0` 不接流量；样本 **≥ 10000** 时实测占比与配置偏差 **≤ ±2%**；命中结果写入 `call_records.hit_weight`；权重变更**不影响**历史记录                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| SSE 流式           | `TC-STREAM-*`                                                                                                                                                               | 契约 + 集成   | **8**      | 首个事件必须是 `start`；`seq` 严格单调递增（可跳号、不可重复或回退）；`ping` **不携带 `seq`** 且不参与计数；必须以 `end` 或 `error` 收尾；违规一律记 `30015`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 异步任务           | `TC-ASYNC-*`                                                                                                                                                                | 集成          | **8**      | 受理返回 `task_id` + `poll_url`；`GET /v1/tasks/{task_id}` **恒返回 HTTP 200**（失败体现在 `status` / `error_code`）；超过 **24 小时**未完成置 `timeout` 并记 `30009`；`cancelTask` **幂等**；结果 **> 256KB** 外置到对象存储                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Adapter 双模式     | `TC-ADAPT-*`                                                                                                                                                                | 契约          | **12**     | `native` 与 `adapted` 各一套；智能体侧 `HTTP 200 + 非 0 code` 在 `adapted` 下被归一化为平台侧**非 2xx**；`data` 不符 `output_schema` → `30013`；`adapted` 缺适配器配置 → `20015`；`contract_mode` 取值非法 → `20015`                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 多租户越权         | `TC-TEN-*`                                                                                                                                                                  | 集成 + 端到端 | **20**     | 跨租户数据可见数 = **0**；跨租户尝试写审计 `tenant.violation.detected` / `tenant.violation.project_access` / `tenant.violation.agent_key_scope`；未设置 `app.tenant_id` 时 RLS **fail-closed**（返回空集而非全部）；`invoker` 强制 `caller_id = ctx.subject` 过滤；归属校验在**查询前**完成，不以"影响 0 行"推断越权                                                                                                                                                                                                                                                                                                                                                   |
| 限流与配额         | `TC-RL-*`                                                                                                                                                                   | 集成          | **10**     | 短窗口超限 → `10006`（HTTP 429）且响应带 `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Reset` / `Retry-After` **四个头**；长窗口配额耗尽 → `40007`（HTTP 429）；项目 `settings.rate_limits` **优先于**平台默认值；生效的智能体级 QPS = `min(平台/项目配置, resources.rate_limit_qps)`                                                                                                                                                                                                                                                                                                                                                                   |
| 编排               | `TC-ORC-*`                                                                                                                                                                  | 契约 + 集成   | **460**    | 平台规则 `O-01` ~ `O-06` **漏检率 0**；`run` 只返回 `{workflow_id, run_id, execution_id}`（恰好三项，C-129），平台**不执行**编排；Temporal 不可用 → `50008`，且**只读**编排定义接口仍可用；危险能力（`capabilities[].dangerous=true`）未显式 `allow_dangerous` → 节点失败并给出明确错误                                                                                                                                                                                                                                                                                                                                                                                |
| 拓扑依赖（契约级） | `TC-TOPO-1~3`                                                                                                                                                               | 集成          | **3**      | `business_dep` 来自 Manifest `dependencies[]`（`source = 'manifest'`）；`runtime_dep` 由调用链自动反填（`source = 'observed'`）；二者**不混淆**；自依赖 / 缺 capability → `20017`；拓扑查询过滤 `status <> 'deleted'`                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 告警评估引擎       | `TC-ALERT-*`（引擎场景：`INJ` / `EVAL` / `UC` / `NOTIFY` / `CYCLE` / `CONC` / `PKG` / `TGT` / `DIR` / `CH` / `SCHED` / `STORE` / `MOD`）                                    | 单元 + 契约   | **174**    | 降级矩阵**每一格都有断言**：查询**成功无结果**按 0（不触发）、查询**抛错** → 本轮**零副作用**（不建实例 / 不加计数 / 不写审计 / 不写 outbox）、**空目标集合是"跳过"而不是"条件不满足"**、alternation 超长**分批不截断**（一个 ID 都不丢）、变量注入前校验前缀与字符集、N=2 触发 / M=3 恢复、`acked → firing` 回退清 ack 但保留 `started_at`、通知**只投递给规则点名的渠道**、投递失败**不**阻塞状态流转、跨租户枚举**只读**且单租户失败被隔离、状态迁移写审计且事件**只写 outbox**（不直发 broker）                                                                                                                                                                    |
| 保留期清理         | `TC-RET-*`（系列：`POLICY` / `TGT` / `APP` / `REPO` / `SET` / `AUDIT` / `RUN` / `MOD`）                                                                                     | 单元 + 契约   | **75**     | 保留期**不硬编码**（读 `platform_settings.retention.default`）；八张表的清理语句**都带显式 `tenant_id` 与时间谓词**；`DELETE ... LIMIT` 不出现；逐（租户, 表）写审计且**零行也写**；失败项被隔离且退出码为 `1`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 适配器宿主         | `TC-ADAPTER-*`（系列：`RPC` / `REQ` / `HOST` / `AUTH` / `MOD` / `FILTER` / `ASM` / `CLI` / `SVC` / `DOM` / `BASE` / `HTTP` / `REF` / `ROBUST` / `REG` / `EXEC` / `STREAM`） | 单元 + 契约   | **140**    | 内部 RPC 请求体**必带 `scope`**（缺任一字段 → `10001`，宿主**不查库也不猜**）；生效超时**平台侧算一次**（宿主直接采用 `options.timeout_ms`，不再与 `runtime.timeout_ms` 取 min）；内部 RPC 端点**不进对外 OpenAPI**、只经内部令牌可达，「没带令牌」与「令牌不匹配」对外**同口径**（`401` + `40002`）；凭证明文**不进响应体 / `details` / 日志**；能力开关关闭 → 调用一律 `20015`，而 `/healthz` 仍 `200`、`/readyz` `503`                                                                                                                                                                                                                                              |
| 异步任务执行       | `TC-TASK-*` / `TC-POLLER-*` / `TC-SCHED-*` / `TC-COUNTER-*` / `TC-STORAGE-*` / `TC-RUNTIME-REPO-*` / `TC-DISPATCH-*` / `TC-CANCEL-*`                                        | 单元 + 契约   | **57**     | 受理与执行**锁同一个部署**（执行时按 `deployment_id` 反查，**不重走灰度**，C-109）；水位计的键在受理侧与执行侧**逐字一致**（`tenant:{tenant_id}:project:{project_id}:inflight_tasks` + `RATE_LIMIT_REDIS_KEY_PREFIX`）——受理时加的水位必须减得掉；24 小时未完成置终态 `timeout` 并记 `30009`；结果 **> 256KB** 外置为 `{"__ref":"s3://..."}` 且引用**不可**当内联结果返回；轮询**每租户**取批量有上限且两轮**不重叠**；`worker-task` **没有 HTTP 表面**（模块元数据里没有 controller），轮询周期只来自 `PLATFORM_TASK_POLL_INTERVAL_SEC`；取消投递失败**只告警**、不阻断状态；`packages/task-runtime` 的**根出口**与其三个子路径出口**各导出什么**，是**可断言**的事实 |

| 项目与成员治理 | `TC-PROJECT-*` / `TC-ENV-*` / `TC-MEMBER-*` / `TC-PROJDOMAIN-*` / `TC-PROJ-HTTP-*` / `TC-PROJ-REPO-*` | 单元 + 契约 | **99** | A 类路径的**两种落点**（集合根 = 租户作用域 / 项目内）；**租户自举**（租户零项目时 `project:create` 与 `project:read` **不要求角色**，列表返**空数组**而不是 403）；`project_members` 才是 RBAC 真源（`projects.owner_id` **不是**权限输入）；一次开荒写四张表（项目 + 四个内置环境 + owner 成员行 + 默认告警规则）；名称格式在**领域层**判、唯一性由唯一键兜底（→ `10005`）；**删环境先数四类引用**（enabled 部署 / 已停用部署 / 调用记录 / 编排）→ `20012`；**最后一个 owner 不可降级或移除** → `10005`；`member:write` **不能**授予 `project_owner` → `40004`；每个写操作写一条审计，**什么都没改则不写**；三个仓储的 **SQL 纪律**（显式列清单 / 恒带 `tenant_id` / 跨表 JOIN 带 `tenant_id` / 不写 `SELECT *` / 占位符与参数一一对应 / 开荒四表一事务 / 唯一冲突 → `10005` / 软删与物理删分开 / 成员 upsert / owner 计数） |
| 拓扑与概览读模型 | `TC-TOPO-APP-*` / `TC-TOPO-HTTP-*` / `TC-PROJVIEW-REPO-*` / `TC-OVERVIEW-APP-*` / `TC-OVERVIEW-HTTP-*` | 单元 + 契约 | **60** | **两类依赖必须落在不同的边类型上**：`business_dep` → `depends_on`（实线）、`runtime_dep` → `invokes`（虚线），**不得**互相覆盖或合并（C-142 / TC-TOPO-3）；依赖边落在**智能体层**、能力名写进 `label`；`environment` 只收窄**部署维度**、**不裁**依赖边，`node_type` **连带**去掉端点已消失的边；拓扑项目不存在 → `10004`（**不**返回空图）；概览窗口是 **UTC 自然日**、`success_rate` 是**百分数**且没有调用时**不返回**该字段（**不是 0**，CV-06）、三个调用类指标**排除** `call_kind='debug'`；在线 / 离线**按智能体**计数与 `agent_count` **同底**；九张卡在**同一个事务**里读出；概览**没有查询参数**；读模型的 SQL **恒带 `tenant_id`**、跨表 JOIN **两侧**都带（ES-56）、**不写** `SELECT *`（ES-54）
| 调试调用 | `TC-DEBUG-APP-*` / `TC-DEBUG-HTTP-*` | 单元 + 契约 | **11** | **环境闸门**：只允许落在 `dev` / `test`，其余 → `40005` + `details.environment` **必填**；闸门落在**选路之后、调用之前**——被拒的调试**零副作用**（不出向请求、不落调用记录、不写审计、**不占** D2 额度）；**选路失败时优先返回选路错误码**（`40005` 不得抢先）；调试**不接受** `Idempotency-Key`、**不接受** `options.async=true`；调用族审计与 `call_records` **同事务**（A-41），动作名由 `call_kind` **映射**（`agent.invoke` / `agent.debug_invoke`）、`detail` 按 A-15 **四键白名单**裁剪 |
| 配置读写 | `TC-CONFIG-DOM-*` / `TC-CONFIG-APP-*` / `TC-CONFIG-REPO-*` / `TC-CONFIG-HTTP-*` | 单元 + 契约 + 集成 | **80** | **锚点唯一**：可见部署 **≥ 2 条**时必须显式 `deployment_id`，否则 `10001` + `details.field="deployment_id"`——**不**"挑一条"；**归属反查**：用户主体按项目收紧可见范围，机器主体**不按项目过滤**；**部分覆盖**：没出现的键**不动**，显式 `null` **删除**，空 `items` 被拒；**并发闸门**：`If-Match` 不匹配 → **409** 且**零写入**；**同事务**：配置 + 审计 `config.update` + 发件箱 `config.updated` 一起落，一起回滚；审计详情**只有键名**没有值（A-39） |
| 实时事件 | `TC-EVENT-DOM-*` / `TC-EVENT-APP-*` / `TC-EVENT-REPO-*` / `TC-EVENT-HTTP-*` | 单元 + 契约 + 集成 | **70** | **事件类型闭集恰好 19 种**（与 `openapi.yaml` 的枚举**逐字且逐序**一致，A-33），非法值在接口层与用例层**各拦一道**；**幂等键是四段格式**，指纹**只覆盖客户端提交的字段**，命中 → `accepted=false` 且**不写第二条审计行**（A-27 / A-28）；**项目范围是两支**：本项目自身的事件 **加上** 部署在本项目的智能体上报的事件（AI-36）；事件流的判定顺序固定：**非法游标 `10001` → D1 QPS `10006` → D3 并发 `40007`**，前两者**不占**并发额度；帧格式是 `id:` + `data:`（**没有** `event:`），`data` 里是**裸事件**而不是统一包络；投递语义 **at-least-once**，客户端按 `event_id` 去重 |

> **拓扑与概览读模型这一族把「拓扑依赖」拆成了两层**：契约级的 `TC-TOPO-1~3`
> 留在[契约测试 §11](./contract-testing.md)（断言两类依赖**各自来自哪里**）；
> 切片级的 `TC-TOPO-APP-*` / `TC-TOPO-HTTP-*` / `TC-PROJVIEW-REPO-*` /
> `TC-OVERVIEW-APP-*` / `TC-OVERVIEW-HTTP-*` 共 **60** 条落在
> [契约测试 §11.25](./contract-testing.md)（断言**语义、过滤、口径与 SQL 纪律**）。
> 拆分的理由是 TS-20：一个族前缀只对应一个族——`TC-TOPO-1~3`（契约级）与
> `TC-TOPO-APP-*`（切片级）是**两种粒度**，混在一张表里会让「编号 → 断言」
> 的映射失真。拆分后下限**没有降低**：原来挂在 `TC-TOPO-*` 上的 **8** 条，
> 由「契约级 3 条 + 切片级 24 条拓扑用例 + 36 条概览 / 读模型用例」**超额覆盖**。
>
> **保留期清理这一族没有 HTTP 表面**：清理作业跑在独立进程 `apps/worker-cleanup`
> （生产上是 CronJob），所以断言落在**落库了哪些行、写了哪些审计、退出码是多少**上。
>
> **这一族的"唯一真源"是 `platform_settings.retention.default`**：六个键
> （`call_records_days` / `audit_events_days` / `tasks_days` / `events_days` /
> `logs_days` / `traces_days`）**不得出现在代码里**，用例先断言"代码里没有硬编码天数"，
> 再断言读出来的策略与配置表一致（`TC-RET-POLICY-*` / `TC-RET-SET-*`）。

> **异步任务执行这一族有两个进程、一份规则**：受理在 `apps/api`，执行在
> `apps/worker-task`（生产是独立 Deployment），而**状态机只有一份**——
> `packages/task-runtime`（ES-95）。两份状态机等于没有状态机：受理侧认为
> "任务是 `pending`"，执行侧却按另一套判定改写状态，任务就会永远停在中间态。
>
> **这一族同样没有 HTTP 表面**（`worker-task` 用 `createApplicationContext`，
> **不监听 HTTP**），所以断言落在**状态迁移与副作用**上——任务落到哪个状态、
> 结果是内联还是外置、水位减没减掉、轮询两轮会不会重叠。
>
> **这一族最要紧的一条是"水位必须能减掉"**：受理侧给
> `tenant:{tenant_id}:project:{project_id}:inflight_tasks` 加一，执行侧必须给
> **同一个键**减一。键名或前缀只要有一处不一致（比如 worker 用了自己的默认前缀），
> 在途任务数就会**只增不减**——限流会在跑了一段时间之后把整个租户拒之门外，
> 而现象与限流本身毫无关系。所以 `TC-TASK-MOD-6` 直接断言两侧的前缀逐字相同。
>
> **这一族还有一条"包出口"断言**（`TC-TASK-PKG-*`，6 条）：受理侧与执行侧走的是
> **同一个** barrel，所以"这个包对外承诺了什么"必须是一条**可断言**的事实——
> 状态机原语、24 小时上限、结果外置门槛从**根入口**导出；基础设施实现
> （`PostgresTaskRepository` / `S3TaskResultStore` / `TaskPollerScheduler`）
> **不在**根出口，必须走子路径——**纯调用方不加载 `pg`**。没有这一条，
> 根入口就是一条**没人走过的路**：它坏掉了，用例也是绿的。

> **适配器宿主这一族跨三个单元**：适配领域内核在 `packages/adapter-sdk`，宿主进程在
> `apps/adapter-runtime`，平台侧的出向在 `packages/agent-runtime`。它是**唯一**一族
> "平台侧与宿主侧各有一半"的切片——所以断言必须**两侧都写**：只测平台侧，
> "请求体发出去对不对"没人管；只测宿主侧，"平台侧真的发成那样了吗"也没人管。
>
> 这一族最要紧的两条是**"超时只算一次"**与**"凭证明文不回显"**：前者算两遍，
> 用户看到的就是"平台说 100 ms、实际 50 ms 就断了"；后者一旦破了，`details`
> 就成了明文泄漏的口子（ES-61）。
>
> **项目 / 环境 / 成员这一族是 A 类路径的第一次真实落地**：A 类路径有**两种落点**——
> **集合根**（`createProject` / `listProjects`，租户作用域）与**项目内**（带 `project_id`）。
> 两者的 `ctx.project_id` 与授权口径**完全不同**：集合根恒为**空串** `""`，角色取**本租户下全部项目**
> 的成员行角色**并集**（RP-15）；项目内恒为路径里的项目 id，做 `40001` 项目边界校验。
>
> 这一族最要紧的一条是**租户自举**：本租户**尚无任何项目**时，`project:create` 与 `project:read`
> **不要求角色**——创建者自动成为首个项目的 `project_owner`，列表返回**空数组而不是 403**。
> 少了这一条，新租户的**第一个**用户会卡死在"没有项目 → 没有角色 → `project:create` 永远 403"的死结里。
>
> 另一条要紧的是**删环境先数引用**：`environments` **没有** `deleted_at`，三张引用表的外键
> **都没有** `ON DELETE`——所以删除前必须**先数四类引用**，任一存在即 `20012`，
> 不能靠数据库报错兜底（ES-57：不能从"0 行受影响"反推存在性）。

> 再往下是**仓储层的 SQL 纪律**（`TC-PROJ-REPO-*`，21 条）：三个 PostgreSQL 仓储的每一条语句
> 都必须**显式列清单**、**恒带 `tenant_id`**，跨表 JOIN **必须**带 `tenant_id`（ES-56）、
> **不写** `SELECT *`（ES-54）；唯一键冲突（`23505`）翻译成 `10005 CONFLICT`、读不回结果翻译成
> `50001`；软删除（`projects`）与物理删除（`environments`）**分开写**；开荒**一个事务四张表**。
> 这一层最容易出的错是**"看起来对、其实漏了条件"**——用例层的桩库不会真的执行 SQL，
> 所以 `tenant_id` 漏写、占位符跳号这类问题**只有这一层能测出来**。

> **实时事件这一族是「上报」与「读取」两头**：上报端点是 **B 类路径**（路径里没有
> `project_id`），读取端点是 **A 类路径**（项目内）。两头共用同一个数据源
> ——`event_outbox`（事务发件箱），而**读侧的项目范围是两支**：本项目自身的事件，
> **加上**部署在本项目的智能体上报的事件（B 类路径落库时 `project_id` 是 `NULL`，
> 这一支必须靠**反查部署**兜住）。
>
> 这一族最要紧的一条是**判定顺序**：**非法游标 → D1 QPS → D3 并发**。前两者**不占**
> 并发额度，D3 超限时**立刻归还**刚占用的额度——顺序反了的话，一个带着坏游标的
> 客户端会白占一个名额，而名额是**按项目**计的，一次误报就能把整个项目的并发额度吃光。
>
> 另一条是**闭集要拦两道**：接口层一道、用例层一道（纵深防御）。漏进发件箱的类型，
> 控制台的表现是**静默丢弃**而不是报错——用户只看到"事件没来"，却查不出任何错误。
>
> **告警引擎的取数出口**：`TC-METRIC-INST-*`（14 条）是告警引擎**唯一**的取数出口，
> 归属既有域 `METRIC`（见[契约测试 §13.2](./contract-testing.md)），**不另立族前缀**——
> "查不到"与"没超标"必须是两种结果，而这条区分正好落在这个系列的断言里。
>
> **这一族没有 HTTP 表面**：引擎跑在独立进程 `apps/worker-alert`，60 秒一轮
> （告警规则 R-43），所以断言落在**状态迁移与副作用**上——落库了几次、写了哪些审计与
> outbox、通知发给了谁。

> **编排族下限的口径**：`460` 是**用例条数**——编排切片的 `it()` 总数（`apps/api/test/orchestration/` + `apps/orchestrator-service/test/` + `packages/orchestration/test/` 三处）。其中**带编号**的是 415 条，编号清单见 [契约测试 §13.2](./contract-testing.md)；其余是无编号的补充断言。编号与用例**一对一**：一个编号只对应一条用例（规则 CT-18），既有编号不得改名、不得改号。
>
> **规则 TS-20**：**场景族与编号前缀一一绑定**，新增场景必须归入既有族或新增族并同步本表；用例文件名与 `it()` 标题必须包含完整编号（如 `TC-REG-IDEM-1`），否则 CI 的编号追溯脚本无法建立"编号 → 里程碑指标"的映射。
>
> **规则 TS-21**：**每个场景族的用例数下限是硬门禁**。低于下限即视为该场景族"覆盖不足"，CI 失败，不接受"暂时补不上"的豁免（下调下限必须先改 [里程碑](../../roadmap/milestones.md)）。
>
> **规则 TS-22**：**断言必须落到可观察的输出上**：HTTP 状态码、`code`、`details` 字段、数据库行、审计事件、响应头。禁止只断言"调用成功"。
>
> **规则 TS-23**：**失败注入是必选项**。每个涉及外部依赖的场景族（凭证、灰度、流式、异步、编排）至少包含 **1 条故障注入用例**：依赖不可用、超时、返回非法包络。注入点由用例显式声明，不依赖全局开关。

### 5.2 与里程碑用例编号的对齐

[里程碑](../../roadmap/milestones.md) 已引用的编号在本文编号空间中的归属：`TC-REG-IDEM-1` / `TC-REG-IDEM-2` → `TC-REG-IDEM-*`（M1-3 / M1-4）；`TC-IDEM-KEY-1` → `TC-REG-IDEM-KEY-1`（M1-5）；`TC-CRED-LEAK-1` → `TC-SEC-LEAK-1`（M1-6）；`TC-REG-NAME-1` / `TC-REG-NAME-2` → `TC-REG-NAME-*`（M1-8）；`TC-ADAPT-OUTPUT-1` → `TC-ADAPT-OUTPUT-1`（M2-5）；`TC-ASYNC-1` / `TC-ASYNC-2` → `TC-ASYNC-*`（M2-7）；`TC-STREAM-1` ~ `TC-STREAM-3` → `TC-STREAM-*`（M2-8）；`TC-TOPO-1` ~ `TC-TOPO-3` → `TC-TOPO-*`（M4-8）；`TC-SEC-ROTATE-1` → `TC-SEC-ROTATE-1`（M5-8）。

> **保留期清理族的归属**：`TC-RET-POLICY-*` / `TC-RET-TGT-*` / `TC-RET-APP-*` / `TC-RET-REPO-*` / `TC-RET-SET-*` / `TC-RET-AUDIT-*` / `TC-RET-RUN-*` / `TC-RET-MOD-*` 共 **75** 条，归属 **M5-3**（容量口径：长期跑数导致指标失真）与 **M5-10**（可观测性：清理动作必须留审计）。编号清单见[契约测试 §13.2](./contract-testing.md)。

> **异步任务执行族的归属**：`TC-TASK-MOD-*`（12）/ `TC-TASK-PKG-*`（6）/ `TC-POLLER-*`（4）/ `TC-SCHED-*`（5）/ `TC-COUNTER-CLIENT-*`（3）/ `TC-COUNTER-LAZY-*`（3）/ `TC-COUNTER-REDIS-*`（6）/ `TC-STORAGE-S3-*`（4）/ `TC-RUNTIME-REPO-*`（10）/ `TC-DISPATCH-*`（2）/ `TC-CANCEL-*`（2）共 **57** 条，归属 **M2**（调用与运行时：异步受理 → 执行 → 结果取回）与 **M5-4**（限流与配额：在途任务水位必须能减掉）。编号清单见[契约测试 §13.2](./contract-testing.md) 与 [§11.21](./contract-testing.md)。

> **适配器宿主族的归属**：`TC-ADAPTER-RPC-*`（11）/ `TC-ADAPTER-REQ-*`（18）/ `TC-ADAPTER-HOST-*`（16）/ `TC-ADAPTER-AUTH-*`（11）/ `TC-ADAPTER-MOD-*`（8）/ `TC-ADAPTER-FILTER-*`（17）/ `TC-ADAPTER-ASM-*`（6）/ `TC-ADAPTER-CLI-*`（8）/ `TC-ADAPTER-SVC-*`（7）/ `TC-ADAPTER-DOM-*`（8）/ `TC-ADAPTER-BASE-*`（3）/ `TC-ADAPTER-HTTP-*`（6）/ `TC-ADAPTER-REF-*`（7）/ `TC-ADAPTER-ROBUST-*`（6）/ `TC-ADAPTER-REG-*`（2）/ `TC-ADAPTER-EXEC-*`（4）/ `TC-ADAPTER-STREAM-*`（2）共 **140** 条，归属 **M2**（调用与运行时：`adapted` 模式的协议转换与归一化）。编号清单见[契约测试 §13.2](./contract-testing.md) 与 [§11.22](./contract-testing.md)。
>
> **项目 / 环境 / 成员族的归属**：`TC-PROJECT-*`（15）/ `TC-ENV-*`（12）/ `TC-MEMBER-*`（12）/ `TC-PROJDOMAIN-*`（18）/ `TC-PROJ-HTTP-*`（21）/ `TC-PROJ-REPO-*`（21）共 **99** 条，归属 **M4-5**（审计覆盖率 **100%**：项目 / 环境 / 成员三类写操作各留一条审计，**什么都没改则不写**）与 **M4-6**（配置继承六层里的 **project / environment** 两层）。编号清单见[契约测试 §13.2](./contract-testing.md) 与 [§11.23](./contract-testing.md)。
>
> **调试调用族的归属**：`TC-DEBUG-APP-*`（5）/ `TC-DEBUG-HTTP-*`（6）共 **11** 条，归属 **M4-5**（审计覆盖率 **100%**：调用族的审计与调用记录**同事务**，动作名 `agent.invoke` / `agent.debug_invoke`）与**调试端点的环境闸门**（C-141 / AI-26 ~ AI-28 / RP-16，尚未单列为里程碑项）。编号清单见[契约测试 §13.2](./contract-testing.md) 与 [§11.24](./contract-testing.md)。
>
> **拓扑与概览读模型族的归属**：`TC-TOPO-APP-*`（12）/ `TC-TOPO-HTTP-*`（12）/
> `TC-PROJVIEW-REPO-*`（19）/ `TC-OVERVIEW-APP-*`（9）/ `TC-OVERVIEW-HTTP-*`（8）
> 共 **60** 条，归属 **M4-8**（依赖拓扑正确：两类依赖不混淆，C-142）与
> **M3-8**（调试调用不污染 SLA：概览的三个调用类指标**排除** `call_kind='debug'`，
> C-60 / C-143）。编号清单见
> [契约测试 §13.2](./contract-testing.md) 与 [§11.25](./contract-testing.md)。
>
> **配置读写族的归属**：`TC-CONFIG-DOM-*`（14）/ `TC-CONFIG-APP-*`（23）/
> `TC-CONFIG-REPO-*`（13）/ `TC-CONFIG-HTTP-*`（30）共 **80** 条，归属 **M4-6**
> （配置继承六层里的 **deployment / instance** 两层：合并顺序、数组整体替换、
> 高层 `null` 删除键）与 **M4-5**（审计覆盖率 **100%**：配置写入的审计与配置行、
> 发件箱事件**同事务**，详情**只记键名**不记值）。编号清单见
> [契约测试 §13.2](./contract-testing.md) 与 [§11.26](./contract-testing.md)。
>
> **这一族是 B 类路径的配置端点**：路径里**没有**部署，而部署层配置是**逐部署**的，
> 于是"这个智能体的配置"必须有**唯一的答案**。最要紧的一条是**锚点唯一**：
> 可见部署多于一条时**不得**"随便挑一条"——挑错就是把另一个环境的配置当成
> 当前配置发下去，而这种错**不会报错**，只会在下游静默地跑偏。
>
> 另一条是**写侧不得静默覆盖**：写入是**部分覆盖**（没出现的键不动、显式 `null` 删除），
> `If-Match` 不匹配时**零写入**——配置、审计、事件**都不落**，而不是"先写了再说"。
>
> **实时事件族的归属**：`TC-EVENT-DOM-*`（12）/ `TC-EVENT-APP-*`（18）/
> `TC-EVENT-REPO-*`（14）/ `TC-EVENT-HTTP-*`（26）共 **70** 条，归属 **M5-4**
> （限流：项目级 QPS 与并发 SSE 连接上限，超限分别是 `10006` 与 `40007`）、
> **M5-5**（幂等键生效：同键同内容只执行一次，命中返回**既有**那条事件）、
> **M4-5**（审计覆盖率 **100%**：上报的审计与事件写**同事务**，详情**不落载荷**）。
> 编号清单见[契约测试 §13.2](./contract-testing.md) 与 [§11.27](./contract-testing.md)。
>
> 这一族的投递语义是 **at-least-once**（ADR-0010），**不是** exactly-once：
> 断线续传靠 `Last-Event-ID`，客户端按 `event_id` 去重。因此"同一条事件被投递两次"
> **不是**故障，用例断言的是"**幂等命中不写第二条审计行**"，而不是"事件只到一次"。
>
> **规则 TS-24**：**编号一经登记不得重命名**。里程碑文档中的编号若与本文族前缀不一致，以本文 §5.2 的映射为准，并在**同一提交**内同步修正里程碑文档，保证两份文档可双向检索。

## 6. 契约测试的边界

契约测试横跨多层，但**断言细则只有一处真源**。分工如下：

| 断言对象                                     | 本文负责                               | [契约测试](./contract-testing.md) 负责   |
| -------------------------------------------- | -------------------------------------- | ---------------------------------------- |
| `openapi.yaml` 结构与内嵌 schema 镜像        | 门禁时机（PR 必跑、阻塞合并）          | 断言规则与判定细则                       |
| `error-codes.yaml` 与 `code → HTTP` 的函数性 | 覆盖率要求（**遍历全部 ≥ 60 条码**）   | 遍历顺序、重复码 / 双义 const 的检查细则 |
| Manifest schema 与样例语料                   | 语料目录结构与维护责任（§11）          | 每份样例的期望结论与判定方式             |
| 统一包络 6 字段                              | 断言所属层级（契约层 + 集成层各 1 组） | 字段级期望值与失败时序                   |
| Adapter 双模式                               | **两套套件必须同时存在**的门禁         | 每类 Profile 的映射期望值                |

> **规则 TS-25**：**本文不复制任何契约断言的期望值表**。凡"某个接口失败时应该返回什么"的完整清单，一律在 [契约测试](./contract-testing.md) 中维护；本文只规定它**必须在哪些层被跑、规模下限是多少、失败阻塞不阻塞合并**。

## 7. 端到端测试场景与稳定化策略

### 7.1 端到端场景清单

| #     | 场景                                                                                                  | 覆盖的关键判定                                                                                          |
| ----- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| E2E-1 | 租户 A 注册智能体 → 部署到 `dev` → 平台生成出向凭证 → 启用部署                                        | 期望态 `draft → registering → enabled`；出向凭证明文仅此一次返回                                        |
| E2E-2 | 智能体用 `X-Agent-Key` 上报心跳 → 观测态从 `unknown` 转 `healthy` → 派生 `runtime_status` 转 `online` | 期望态不被系统改写；观测态只由证据裁决                                                                  |
| E2E-3 | 灰度发布：老版本权重 90 / 新版本 10 → 连续调用 → 权重调整 → 回滚                                      | 命中分布偏差 ≤ ±2%；回滚 **≤ 5 分钟**（M5-6）                                                           |
| E2E-4 | 流式调用完整旅程（`start → delta → ping → end`）                                                      | 事件序列合法；每个事件带 `trace_id` + `span_id`                                                         |
| E2E-5 | 异步任务旅程（受理 → 轮询 → 取消 / 超时）                                                             | `poll_url` 可用；取消幂等；24h 超时记 `30009`                                                           |
| E2E-6 | 凭证轮换 → 双活窗口内新旧凭证均可调用 → 吊销 → 旧密钥失效                                             | 轮换零中断（M5-8）；吊销 ≤ 5 分钟（M5-9）                                                               |
| E2E-7 | 跨租户越权旅程（用 A 租户凭据访问 B 租户资源）                                                        | 返回 `40001` / `40003`；写审计 `tenant.violation.*`                                                     |
| E2E-8 | 编排旅程（创建 → 校验 → 提交 → 读执行态镜像）                                                         | `run` 返回 `{workflow_id, run_id, execution_id}`（恰好三项，C-129）；只读定义在 Temporal 不可用时仍可用 |
| E2E-9 | 观测旅程（调用 → 指标 / 日志 / 审计可查）                                                             | `debug` 调用不污染 SLA；日志已脱敏；指标查询强制注入租户过滤                                            |

### 7.2 稳定化策略

端到端测试的敌人是**不确定性**。四条对策：

| 对策           | 做法                                                                                                                      | 量化约束                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **外部依赖桩** | 智能体侧一律 Fake Agent；密钥服务一律桩 KMS；对象存储用内存实现；消息总线用进程内 outbox 投递器                           | E2E **禁止**访问真实外部网络，出网由容器网络策略阻断，违规即失败                                   |
| **时序控制**   | 心跳、超时、限流窗口、24h 任务上限**全部用桩时钟推进**                                                                    | 单条用例真实 `sleep` **≤ 2 秒**；整条 E2E 用例墙钟时间 **≤ 30 秒**                                 |
| **重试注入**   | 故障注入器可注入 `500` / `503` / 响应超时 / 流中断 / 慢响应                                                               | 注入点必须在用例里**显式声明**，不允许全局开关；每个注入用例**至少断言一次**平台侧的重试或降级行为 |
| **抖动抑制**   | 固定种子 PRNG；HTTP 客户端重试 **≤ 1 次**且仅对幂等请求；SSE 读超时 30 秒；断言只比较**相对顺序与阈值**，不比较墙钟绝对值 | 同一提交连跑 **20 次**，失败数必须为 **0**                                                         |

> **规则 TS-26**：端到端用例失败后**自动重跑 1 次**；两次都失败即判失败（不掩盖真实缺陷）。**7 天内重跑通过率 < 99%** 的用例必须移入 `quarantine` 目录并在 **3 个工作日**内修复；`quarantine` 中的用例**不计入**门禁，但总数 **≤ 用例总数的 2%**（按 1200 条总量计即 **≤ 24 条**），超限即 CI 失败。

## 8. 性能与容量测试

[容量测试](../capacity-testing.md) 定义场景、基线与红线，本文只定义**什么时候跑、门槛是什么、失败怎么办**。

| 档位           | 场景                            | 负载                                      | 时机                | 门槛                                                                                                                                  | 失败后果     |
| -------------- | ------------------------------- | ----------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **PR 冒烟**    | `steady_read` + `steady_invoke` | 各 10 VU / 2 分钟                         | 每次 PR             | `steady_invoke` p99 **< 500 ms**、错误率 **< 1%**；`steady_read` p99 **< 500 ms**、失败率 **< 1%**；`register_burst` p99 **< 300 ms** | **阻塞合并** |
| **主干回归**   | `steady_read` + `steady_invoke` | 各 10 VU / 2 分钟                         | 每日 `main`         | 同上，且相对已归档基线**劣化 ≤ 20%**（RL-06）                                                                                         | 阻塞发布     |
| **里程碑验收** | `all`                           | 预发档 **500 QPS** / 20 租户 / 500 智能体 | 每个里程碑验收 1 次 | 容量测试 §7 基线表**逐行通过**，§8 的 RL-01 ~ RL-10 **零触发**；流水完整率 **100%**（M2-9）                                           | **阻塞发布** |
| **季度回归**   | `all`                           | 生产档参数                                | 每季度 1 次         | 同上                                                                                                                                  | 阻塞发布     |

> **规则 TS-27**：**性能冒烟不达标即阻塞合并**，不设"先合后修"的例外通道；确需豁免必须由平台负责人书面批准，且豁免有效期 **≤ 7 天**。性能红线（RL-01 ~ RL-10）的判定一律以 [SLO 与观测](../observability-slo.md) 的查询语句为准，k6 的 threshold 只是**早期拦截**，不能替代发布期的 SLO 复核。

## 9. 安全测试

| 类别                | 工具                                           | 频率             | 门禁         | 阻断阈值                                                                      |
| ------------------- | ---------------------------------------------- | ---------------- | ------------ | ----------------------------------------------------------------------------- |
| **SAST**            | ESLint（type-aware）+ Semgrep 规则集           | 每次 PR          | **阻塞合并** | Critical / High **0 条**；Medium **≤ 3 条**（超出需逐条豁免说明）；Low 仅登记 |
| **SCA（依赖漏洞）** | `pnpm audit` + osv-scanner                     | 每次 PR          | **阻塞合并** | Critical / High **0 条**                                                      |
| **镜像漏洞扫描**    | Trivy（扫 `deploy/` 产出的镜像）               | 每次 PR + 发布前 | **阻塞发布** | Critical / High **0 条**                                                      |
| **密钥泄漏扫描**    | gitleaks（全历史 + 工作区）                    | 每次 PR          | **阻塞合并** | **任意命中即阻断**（不设阈值）                                                |
| **DAST**            | OWASP ZAP 基线扫描                             | 每日 + 发布前    | **阻塞发布** | High 及以上 **0 条**；Medium **≤ 5 条**                                       |
| **RLS 与越权用例**  | `docs/data/ddl-smoke-test.sql` + `TC-TEN-*` 族 | 每次 PR          | **阻塞合并** | RLS-1 ~ RLS-9 **全 PASS**（M0-8）；越权用例 **0 失败**                        |

**RLS 越权用例的硬性要求**：① 连接角色必须是 `visor_app`（`NOSUPERUSER NOBYPASSRLS`），**不得**用 `postgres` 连接执行断言；② 必须包含 "**未设置** `app.tenant_id`" 的用例，断言返回**空集**（fail-closed）而不是全部行；③ 必须包含 `UPDATE` / `DELETE` 跨租户用例，断言**不报错但影响 0 行**（RLS 静默过滤的真实行为），并断言应用层在查询前就做了归属校验；④ 必须包含 "Agent Key 与路径 `agent_id` 不一致 → `40009`" 的用例。

> **规则 TS-28**：**跨租户可见数为 0 是不可豁免的红线**（M5-1）。任何一条 `TC-TEN-*` 失败即阻断合并与发布，**不接受"待修复"标记**。安全类扫描（SAST / SCA / 密钥泄漏）在 PR 门禁中的优先级高于性能冒烟：安全失败时性能步骤不再执行。

## 10. 缺陷分级与准入门禁

```mermaid
flowchart LR
  N["待分级"] --> S0["S0 致命"]
  N --> S1["S1 严重"]
  N --> S2["S2 一般"]
  N --> S3["S3 轻微"]
  S0 --> F["修复中"]
  S1 --> F
  S2 --> F
  S3 --> B["延期队列"]
  F --> V["回归验证"]
  V -->|"回归通过"| C["已关闭"]
  V -->|"回归失败"| F
  B --> C
```

| 级别        | 定义                                                                 | 典型例子                                              | 修复时限        | 门禁影响                                         |
| ----------- | -------------------------------------------------------------------- | ----------------------------------------------------- | --------------- | ------------------------------------------------ |
| **S0 致命** | 数据泄漏 / 越权可见 / 凭证明文泄漏 / 平台整体不可用 / 生产数据被破坏 | 跨租户读到他人数据；`listCredentials` 返回明文        | **24 小时**     | 立即停止发布，**阻塞合并 + 阻塞发布**            |
| **S1 严重** | 核心链路失败 / 契约被破坏 / 门禁本身失效 / RLS 用例失败              | `code → HTTP` 不再是函数；幂等键失效；`TC-TEN-*` 失败 | **3 个工作日**  | **阻塞合并 + 阻塞发布**                          |
| **S2 一般** | 非核心路径缺陷 / 边界条件错误 / 文档与实现不一致                     | 分页边界多返回一条；错误提示文案错误                  | **10 个工作日** | 阻塞合并（需有 owner 与修复计划）；发布需 ≤ 2 条 |
| **S3 轻微** | 文案 / 样式 / 日志级别 / 注释                                        | 变量命名不达意                                        | 下个迭代        | **不阻塞**，登记即可                             |

| 关卡             | S0    | S1    | S2                              | 覆盖率门槛 | 契约门禁 | 安全门禁 |
| ---------------- | ----- | ----- | ------------------------------- | ---------- | -------- | -------- |
| 合并到 `develop` | **0** | **0** | **≤ 2** 且均有 owner 与修复计划 | 通过       | 通过     | 通过     |
| 合并到 `main`    | **0** | **0** | **0**                           | 通过       | 通过     | 通过     |
| 发布             | **0** | **0** | **0**                           | 通过       | 通过     | 通过     |

> **规则 TS-29**：**缺陷门禁与测试门禁是两道串联的闸门**：测试门禁全绿只表示"没有被测出来的问题"，**不表示**"没有问题"。合并到 `main` 与发布两个关卡额外要求 **S0 = 0、S1 = 0、S2 = 0**。任何 S0/S1 缺陷的存在，其测试代码视为**不完整**，必须补回归用例后方可关闭。

## 11. 测试数据与语料维护

### 11.1 Manifest 语料

语料真源目录：[`docs/contracts/samples/agent-manifest/`](../../contracts/samples/agent-manifest/)，组织方式与判定规则见 [样例语料 README](../../contracts/samples/README.md)。

| 目录                      | 判定方                                      | 数量下限 | 期望                                                                       |
| ------------------------- | ------------------------------------------- | -------- | -------------------------------------------------------------------------- |
| `valid/`                  | JSON Schema 必须通过（0 错误）              | **≥ 6**  | 覆盖 minimal / full / adapter 模式 / 流式异步 / native oauth2 / 预发布版本 |
| `invalid/`                | JSON Schema 必须拒绝（≥ 1 错误）            | **≥ 29** | 每条失败模式至少 1 份                                                      |
| `invalid-platform-rules/` | Schema 通过（0 错误），由**平台校验器**拒绝 | **≥ 7**  | 覆盖 `O-01` ~ `O-06` 与唯一性、依赖图算法                                  |

> **规则 TS-30**：**语料与真源同提交更新**。`agent-manifest.schema.json` 或平台规则变更时，新增的每一种失败模式**必须**至少补 1 份 `invalid/`（或 `invalid-platform-rules/`）样例，且样例文件名中的错误码必须与 [`error-codes.yaml`](../../contracts/error-codes.yaml) 中的 `code` **完全一致**（纯数字、不带下划线）。连续 **2 个里程碑**未被任何测试引用的样例，由 CI 脚本输出清单，人工确认后删除；删除必须在 PR 描述中记录被删样例对应的规则变更。

### 11.2 样例代码片段规范

| 项         | 规范                                                                                                                                                                                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 编码与缩进 | UTF-8、**LF** 换行、**2 空格**缩进、文件末尾保留一个换行；JSON 不支持注释，需要说明时写在同名 README 或样例清单表中                                                                                                                                  |
| JSON 键序  | 顶层键按 [Manifest 契约 §2](../../contracts/agent-manifest.md) 的声明顺序排列（`schema_version` → `agent` → `project` → `runtime` → `auth` → `capabilities` → `resources` → `observability` → `health` → `dependencies` → `lifecycle` → `metadata`） |
| 文件名     | 小写连字符；反例统一为 `invalid-<场景>-<错误码>.json`；正例统一为 `valid-<场景>.json`                                                                                                                                                                |
| ID 占位    | 一律使用占位字面量（`tn_00000000000000000000000000`、`prj_00000000000000000000000000`、`agt_00000000000000000000000000`），**禁止**出现真实租户 / 项目 / 智能体 ID                                                                                   |
| 密钥       | **禁止**出现任何真实密钥、token、口令；`secret_ref` 只写引用路径                                                                                                                                                                                     |

**失效样例的清理**：平台规则变更或 Schema 变更导致某样例不再违规时，移入 `valid/` 或删除并在 PR 描述记录规则编号，**同一提交**内完成；错误码被作废 / 改名时，样例文件名与期望错误码同步更新，**同一提交**内完成；样例连续 **2 个里程碑**未被引用时，由 CI 输出清单 → 人工确认 → 删除或补引用，在**下一个迭代**内完成。

## 12. 本地与 CI 中的执行方式

本文只给"跑什么"。流水线阶段、并发、缓存、凭据归 [CI/CD](../ci-cd.md)。

### 12.1 脚本清单

| 命令                                                 | 覆盖层次                                                                                        | 阻塞合并       | 预期耗时      |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------- | ------------- |
| `pnpm lint` / `pnpm format:check` / `pnpm typecheck` | ESLint（type-aware，含 `local/no-missing-request-context`）、Prettier `--check`、`tsc --noEmit` | **是**         | 合计 < 5 分钟 |
| `pnpm test`                                          | 单元 + 组件                                                                                     | **是**         | < 5 分钟      |
| `pnpm test:contract`                                 | 契约层（openapi / 错误码 / Manifest / 包络）                                                    | **是**         | < 4 分钟      |
| `pnpm test:integration`                              | 集成层（Testcontainers）                                                                        | **是**         | < 10 分钟     |
| `pnpm test:e2e`                                      | 端到端冒烟子集                                                                                  | **是**         | < 8 分钟      |
| `pnpm test:coverage`                                 | 覆盖率门槛判定（全局 + 包级）                                                                   | **是**         | < 8 分钟      |
| `pnpm test:perf:smoke`                               | k6 性能冒烟（10 VU）                                                                            | **是**         | < 5 分钟      |
| `pnpm audit:sast` / `pnpm audit:secrets`             | Semgrep + osv-scanner / gitleaks                                                                | **是**         | 合计 < 5 分钟 |
| `pnpm test:e2e:full`                                 | 端到端全量                                                                                      | 否（阻塞发布） | < 30 分钟     |
| `pnpm test:perf:full`                                | k6 `all` 场景（预发档）                                                                         | 否（阻塞发布） | < 40 分钟     |

### 12.2 契约、DDL 的验证命令与本地调试

契约与 DDL 命令取自 [里程碑 §1.3](../../roadmap/milestones.md) 的验收方式，本文原样引用；后两条用于本地单层调试与固定种子复现：

```bash
python docs/contracts/verify-contracts.py --samples
python docs/contracts/sync-openapi-schemas.py --check
openapi-spec-validator docs/contracts/openapi.yaml
psql -v ON_ERROR_STOP=1 -f docs/data/database-ddl.sql
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor \
  -v ON_ERROR_STOP=1 -f - < docs/data/ddl-smoke-test.sql
pnpm test -- -t 'TC-REG-'                          # 只跑一个场景族
SEED=20260101 RUN_ID=local01 pnpm test:integration  # 固定种子 + 可重放
```

- 本地执行**必须**使用与 CI 相同的 `SEED`（`20260101`），否则本地通过、CI 失败的排查成本极高；
- 本地**不得**连接预发 / 生产数据库；`packages/config` 校验 `PLATFORM_ENV` 与数据库地址的一致性，不一致直接拒绝启动；
- 性能冒烟在本地跑时使用 [容量测试 §9.2](../capacity-testing.md) 的"本地"档（10 VU / 3 分钟 / 1 租户 5 智能体 1 能力），**阈值失败即报错**，不做本地豁免。

## 13. 规则汇总表

| 编号      | 规则                                                                                 | 所在章节 |
| --------- | ------------------------------------------------------------------------------------ | -------- |
| **TS-01** | 本文不得重新定义其他文档的真源内容，分歧以被引用真源为准                             | §0       |
| **TS-02** | 层的唯一分界线是"是否跨越进程或网络边界"                                             | §1.1     |
| **TS-03** | 每个 operation 至少一条契约层断言；每个权限点至少一条越权用例                        | §1.1     |
| **TS-04** | 单元+组件 ≤ 5 分钟、集成 ≤ 10 分钟、E2E 冒烟 ≤ 8 分钟，PR 合计 ≤ 20 分钟             | §1.1     |
| **TS-05** | 禁止假绿测试：无断言的测试文件由 lint 直接报错                                       | §1.1     |
| **TS-06** | PR 门禁与发布门禁不是同一套命令，禁止以"PR 通过"代替"发布通过"                       | §1.2     |
| **TS-07** | 每个测试步骤失败即非零退出码，禁止 `continue-on-error`                               | §1.2     |
| **TS-08** | 覆盖率判定同时满足全局门槛与包级门槛                                                 | §2       |
| **TS-09** | 每个新增/修改文件的覆盖率不得低于所在范围门槛                                        | §2       |
| **TS-10** | `packages/protocol/src/generated/` 不计入覆盖率，但生成脚本必须有测试                | §2       |
| **TS-11** | 禁止用 `istanbul ignore file` 绕过门槛；低于门槛的 PR 直接打回                       | §2       |
| **TS-12** | Fake Agent 是唯一的智能体替身，且必须走真实 socket                                   | §3       |
| **TS-13** | Fake Agent 必须双 Profile（native / adapted），缺一即判定不完整                      | §3       |
| **TS-14** | Mock Temporal 只用于编排提交与执行态镜像，禁用于 DSL 校验断言                        | §3       |
| **TS-15** | 测试替身禁止进入生产构建，泄漏即 S0 缺陷                                             | §3       |
| **TS-16** | 一个用例只使用一个租户，跨租户场景必须显式创建并断言不可见                           | §4.1     |
| **TS-17** | 测试数据的租户隔离必须以 `visor_app` 角色验证                                        | §4.1     |
| **TS-18** | 确定性种子 `SEED=20260101`，同提交重跑 100 次结果一致                                | §4.1     |
| **TS-19** | 失败用例必须输出 `trace_id` / `request_id` / `Idempotency-Key`，否则缺陷起评 S2      | §4.1     |
| **TS-20** | 场景族与编号前缀一一绑定，用例标题必须含完整编号                                     | §5.1     |
| **TS-21** | 各场景族用例数下限是硬门禁，不可豁免                                                 | §5.1     |
| **TS-22** | 断言必须落到可观察输出，禁止只断言"调用成功"                                         | §5.1     |
| **TS-23** | 每个涉及外部依赖的场景族至少 1 条故障注入用例，注入点显式声明                        | §5.1     |
| **TS-24** | 编号一经登记不得重命名；映射变更须同提交同步里程碑文档                               | §5.2     |
| **TS-25** | 本文不复制契约断言期望值表，只规定层次、规模与门禁                                   | §6       |
| **TS-26** | E2E 失败自动重跑 1 次；7 天通过率 < 99% 进 `quarantine`，3 个工作日内修复，总数 ≤ 2% | §7.2     |
| **TS-27** | 性能冒烟不达标即阻塞合并；红线判定以 SLO 查询语句为准                                | §8       |
| **TS-28** | 跨租户可见数为 0 不可豁免；安全门禁优先于性能步骤                                    | §9       |
| **TS-29** | 合并到 `main` 与发布要求 S0 = 0、S1 = 0、S2 = 0；S0/S1 关闭前必须补回归用例          | §10      |
| **TS-30** | 语料与真源同提交更新；样例文件名错误码与码表完全一致；失效样例清理时限               | §11.1    |

## 14. 自检清单

- [ ] 单元、组件、集成、契约、E2E 冒烟五层**全部通过**，且耗时在 TS-04 的上限内。
- [ ] 覆盖率满足**全局**与**包级**两条线（[工程规范 §5](../engineering-standards.md)），新增 / 修改文件不低于所在范围门槛。
- [ ] `verify-contracts.py --samples` 与 `sync-openapi-schemas.py --check` 均退出码 **0**；`openapi-spec-validator` 通过。
- [ ] `docs/data/ddl-smoke-test.sql` 的 T1~T11 与 RLS-1~RLS-9 **20 条全 PASS**（M0-8）；RLS 断言使用 `visor_app` 角色，"未设置 `app.tenant_id`" 用例返回空集。
- [ ] `TC-TEN-*` 族**零失败**；**全部**场景族的用例数均达到 §5.1 的下限，且编号可在仓库全文检索到。
- [ ] 全部用例未使用真实密钥、真实租户 / 项目 / 智能体 ID；桩 KMS 与 Fake Agent 未进入生产构建产物；同一提交连跑 **20 次**的 E2E 结果一致，`quarantine` 用例总数 **≤ 24 条**。
- [ ] SAST / SCA / 镜像扫描 / 密钥扫描**零 Critical/High**；DAST 无 High；性能冒烟三场景阈值全部通过，且相对基线劣化 **≤ 20%**。
- [ ] S0 = **0**、S1 = **0**；合并到 `main` 与发布时 S2 = **0**。
- [ ] 本次提交涉及的 Schema / 平台规则变更已同步补充样例，且样例文件名错误码与码表一致。

## 15. 相关文档

### 15.1 直接依赖（真源）

- 工程与发布：[工程规范](../engineering-standards.md) · [容量测试](../capacity-testing.md) · [SLO 与观测](../observability-slo.md) · [发布与灰度](../release-rollout.md) · [本地开发](../local-dev.md) · [SDK 规范](../sdk-spec.md) · [密钥管理](../secrets-management.md)
- 领域与安全：[多租户隔离](../../domain/tenancy-isolation.md) · [状态机](../../domain/state-machines.md) · [生命周期与漂移](../../domain/lifecycle-and-drift.md) · [角色与权限](../../security/roles-permissions.md) · [限流与配额](../../security/rate-quota.md)
- 契约：[openapi.yaml](../../contracts/openapi.yaml) · [error-codes.yaml](../../contracts/error-codes.yaml) · [Manifest 契约](../../contracts/agent-manifest.md) · [统一包络](../../contracts/response-envelope.md) · [流式与异步](../../contracts/stream-async.md) · [编排 DSL](../../contracts/orchestration.md) · [Adapter 契约](../../contracts/adapter-contract.md) · [样例语料](../../contracts/samples/README.md)
- 数据与观测：[DDL](../../data/database-ddl.sql) · [DDL 冒烟](../../data/ddl-smoke-test.sql) · [观测性规范](../../platform/observability.md) · [告警规则](../../platform/alert-rules.md)
- 基准：[术语表](../../glossary.md) · [冲突台账](../../conflict-ledger.md) · [里程碑](../../roadmap/milestones.md)

### 15.2 同级与邻接文档（分工见 §6 与 §12）

- [契约测试](./contract-testing.md) —— 契约断言细则：逐条期望值、遍历顺序、失败报告格式、`TC-*` 编号体系
- [CI/CD](../ci-cd.md) —— 流水线阶段编排、并发策略、缓存与凭据
- [验收标准](./acceptance-criteria.md) —— M0~M5 逐条验收清单

### 15.3 相关文章

- [接入手册](../runbooks/onboarding-agent.md) —— 注册链路的操作步骤，可直接转成 E2E-1 的操作脚本；[故障排查](../runbooks/troubleshooting.md) —— 故障定位路径，与 §7.2 的故障注入用例互为对照
