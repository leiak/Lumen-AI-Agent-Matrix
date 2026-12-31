# 工程规范

> AgentVisor 仓库的**结构、分层、编码风格、提交规范与质量门槛**的统一约定。所有提交必须同时满足本文档与 [CI/CD](./ci-cd.md) 的门禁。

**真源状态**：本文档是**仓库目录结构、模块依赖边界、代码风格、提交与分支策略、覆盖率门槛**的唯一真源。错误码与契约的定义真源在 `docs/contracts/`，本文档只规定**如何使用**它们。

> **目录结构的裁决依据（C-66）**：本节 §1 的布局是仓库目录结构的唯一真源。[ADR-0012](./../adr/0012-monorepo-and-toolchain.md) §1 曾给出另一套布局（`apps/` + `services/` + `adapters/` + `scripts/`），该清单已按 **C-66** 作废——其进程划分被 ADR-0004 / ADR-0010 / C-30 三条后续裁决实质推翻，目录来源是归档旧稿 `info.md` §21.1（归档不作为裁决依据，AR-01），且缺少 `config` / `db` / `tenancy` 等强制点的承载包。详见 [ADR-0012 修订记录 1](./../adr/0012-monorepo-and-toolchain.md)。
>
> **补充（2026-12-14，依据 C-67）**：本节 §1 的 `apps/` 清单在 C-66 裁决后又与 [部署拓扑 §1](./deployment-topology.md) 的运行时组件清单对了一次账——原清单把 `metric-query` 误列为独立进程、且缺 `worker-health` / `worker-alert` / `worker-cleanup`。现以部署拓扑 §1 为准校正为 **11 个 `apps/` 目录**，并新增 [§1.2 目录 ↔ 部署组件映射](#12-apps-目录--部署组件映射) 作为两侧一一对应的唯一真源（规则 **ES-15**）。

## 相关

- [术语表与命名约定](../glossary.md) —— 命名、ID 前缀、枚举值的唯一真源
- [冲突裁决台账](../conflict-ledger.md) —— 任何规范变更都要先在此登记裁决编号
- [CI/CD](./ci-cd.md) —— 流水线阶段与门禁，本文规范在 CI 中如何被强制
- [测试策略](./testing/test-strategy.md) —— 各层测试的边界与工具
- [契约测试](./testing/contract-testing.md) —— `docs/contracts/` 产物的断言方式
- [配置与环境变量清单](../operations/config-env.md) —— 环境变量名的唯一真源
- [里程碑](../roadmap/milestones.md) —— 覆盖率门槛对应的里程碑指标

---

## 1. Monorepo 目录结构

仓库采用 **Monorepo**（ADR-0012），单仓多包，统一版本、统一 CI。

```text
agentvisor/
├── apps/                                  # 可独立构建与部署的单元（每个目录 = 一个部署单元，ES-01）
│   ├── api/                               # NestJS 平台 API，唯一对外入口；**内含 metric_query 模块**
│   │   └── src/
│   │       ├── main.ts
│   │       ├── app.module.ts
│   │       ├── interface/                 # 接口层：controllers / dto / guards / pipes
│   │       ├── application/               # 应用层：用例编排、事务边界
│   │       ├── domain/                    # 领域层：实体、值对象、策略（纯 TS）
│   │       ├── infrastructure/            # 基础设施层：仓储、外部客户端
│   │       └── metric-query/              # 指标查询模块（**非独立进程**，见 §1.2）
│   ├── orchestrator-service/              # 编排：DSL 校验 + 向 Temporal 提交 + 执行态镜像
│   │   └── src/
│   │       ├── domain/execution/          # 编排**执行模型**（波调度 / 边点亮 / 表达式求值）——**app 内私有**，见 §2.5
│   │       ├── workflow/                  # Temporal workflow / activity 与执行态镜像回写
│   │       ├── application/               # 节点执行器（含危险能力治理闸门）
│   │       └── infrastructure/            # 执行态镜像的 PostgreSQL 实现
│   ├── adapter-runtime/                   # contract_mode=adapted 的协议适配与归一化
│   ├── worker-health/                     # 健康裁决（心跳定性 + runtime_status 派生）
│   ├── worker-alert/                      # 告警引擎：规则评估 → alerts 落库 → 通知
│   ├── worker-outbox/                     # outbox 投递器（at-least-once）
│   ├── worker-task/                       # 异步任务轮询与回收（24h 上限）
│   ├── worker-cleanup/                    # 保留期清理（retention.default 六项），生产为 CronJob
│   ├── console/                           # 前端控制台
│   ├── agent-demo/                        # 示例智能体（demo agent，local-dev 用）
│   └── migrate/                           # 一次性迁移 Job 镜像（psql + docs/data/migrations/*.sql）
│
├── packages/                              # 可复用库，不含进程入口
│   ├── protocol/                          # 契约层（最底层）：包络、错误码、Schema 类型
│   │   └── src/
│   │       ├── generated/                 # 代码生成物，禁止手工编辑
│   │       │   ├── error-codes.ts         # 由 error-codes.yaml 生成
│   │       │   └── manifest-schema.ts     # 由 agent-manifest.schema.json 生成
│   │       ├── envelope.ts                # 统一包络类型与构造器
│   │       ├── error-codes.ts             # 手工维护的 const 枚举引用
│   │       └── index.ts
│   ├── sdk-typescript/                    # TS SDK（调用方）
│   ├── sdk-python/                        # Python SDK（调用方）
│   ├── sdk-java/                          # Java SDK（调用方）
│   ├── adapter-sdk/                       # Adapter 契约基类与归一化工具
│   ├── agent-runtime/                     # 智能体调用运行时：出向 HTTP、签名、响应归一化（api 与 orchestrator 共用）
│   ├── task-runtime/                      # 异步任务执行垂直切片：任务状态机、轮询器、执行器、结果外置（ES-95）
│   ├── orchestration/                     # 编排 DSL 的类型与**静态**校验（结构 / 图算法 / 表达式结构级检查）
│   ├── config/                            # 配置加载 + 必填校验（对应 config-env.md）
│   ├── logger/                            # 结构化日志与脱敏
│   ├── telemetry/                         # OTel span / 指标 / traceparent 注入
│   ├── health/                            # 观测态垂直切片：健康裁决内核 + 端口 + PostgreSQL 实现（ES-81）
│   ├── retention/                         # 保留期清理垂直切片：保留期策略 + 清理目标 + 逐租户分批清理与清理审计（ES-94）
│   ├── db/                                # 共享数据访问层：连接池、事务/租户边界、Repository 基类、分页与行映射
│   ├── tenancy/                           # RequestContext、角色与权限点判定
│   └── test-utils/                        # 工厂函数、租户夹具、契约断言助手
│
├── tools/
│   ├── codegen/                           # 契约 → 代码的生成器（error-codes / manifest-schema / orchestration-schema / console-limits）
│   ├── contract-check/                    # 契约门禁的封装（Python 校验器 + run_all_gates.sh）
│   ├── eslint-plugin/                     # 仓库私有 ESLint 插件（agentvisor/* 规则，纯 CommonJS）
│   └── k6/                                # 容量测试脚本
│
├── deploy/
│   ├── compose/                           # docker-compose.yml 与 .env.example
│   ├── k8s/                               # 裸清单
│   └── helm/                              # Helm chart
│
├── docs/                                  # 本文档所在
├── .github/workflows/                     # CI 流水线定义
├── package.json
├── pnpm-workspace.yaml
├── turbo.json                             # 任务编排与缓存
├── tsconfig.base.json
├── .eslintrc.cjs
└── .prettierrc.json
```

### 1.1 目录规则

| 规则      | 说明                                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **ES-01** | `apps/` 下每个子目录是**一个可部署单元**，必须有独立 `Dockerfile` 与 `package.json#name`；进程清单见 §1.2                                       |
| **ES-02** | `packages/` 下每个子目录是**一个发布单元**，必须导出公共 API（`index.ts`），禁止深路径 import 绕过入口                                          |
| **ES-03** | `packages/protocol/src/generated/` 与 `apps/console/src/generated/` 是**代码生成物**，禁止手工编辑；改动必须改 `docs/contracts/` 真源再重新生成 |
| **ES-04** | `apps/` 之间**禁止互相 import**；需要复用就下沉到 `packages/`                                                                                   |
| **ES-05** | `docs/` 下的契约真源**不得**在代码中被复制粘贴，只能通过 `packages/protocol` 引用生成物                                                         |
| **ES-06** | 单个源文件超过 **500 行**必须拆分；单函数超过 **60 行**必须拆分；圈复杂度 > **15** 必须重构                                                     |

---

### 1.2 `apps/` 目录 ↔ 部署组件映射

> **规则 ES-15**：`apps/` 下的目录与 [部署拓扑 §1](./deployment-topology.md) 的运行时组件**必须一一对应**。新增或删除进程时**两侧必须同时修改**，否则仓库里会出现"有目录没组件"或"有组件没目录"的漂移。本表是这一对应关系的**唯一真源**。

| `apps/` 目录                | 运行时组件（部署拓扑 §1）                        | 生产形态                                                                              | 本地 compose 服务           |
| --------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------- |
| `apps/api`                  | `agentvisor-api`（**内含 `metric_query` 模块**） | Deployment，12 副本                                                                   | `api`（`8080:8080`）        |
| `apps/console`              | `agentvisor-console`                             | Deployment + nginx 静态托管，3 副本                                                   | 无（开发服务器）            |
| `apps/orchestrator-service` | `agentvisor-orchestration-worker`                | Deployment，3 副本                                                                    | `orchestration-worker`      |
| `apps/adapter-runtime`      | `agentvisor-adapter-runtime`                     | Deployment，4 副本                                                                    | `adapter-runtime`（仅内部） |
| `apps/worker-health`        | `agentvisor-worker-health`                       | Deployment，2 副本                                                                    | `worker-health`             |
| `apps/worker-alert`         | `agentvisor-worker-alert`                        | Deployment，2 副本                                                                    | `worker-alert`（C-147）     |
| `apps/worker-outbox`        | `agentvisor-worker-outbox`                       | Deployment，2 副本                                                                    | `worker-outbox`             |
| `apps/worker-task`          | `agentvisor-worker-task`                         | Deployment，2 副本                                                                    | 无独立服务                  |
| `apps/worker-cleanup`       | `agentvisor-worker-cleanup`                      | **CronJob**，每日 02:00，`concurrencyPolicy: Forbid`                                  | 无独立服务                  |
| `apps/agent-demo`           | `agent-demo`                                     | **不上生产**（仅 staging 可选）                                                       | `agent-demo`（`9091:8080`） |
| `apps/migrate`              | `agentvisor-migrate`                             | **一次性 Job**（独立镜像：`psql` + `docs/data/migrations/*.sql`，生产按 digest 引用） | 无（本地手工执行迁移）      |

三点必须记住：

1. **`metric_query` 不是独立进程**——它是 `apps/api` 内的模块（与 C-30 一致；[部署拓扑 §1](./deployment-topology.md) 明确"`metric-query` **不作为独立 Deployment**"）。拆分条件是 Prometheus 查询 p99 连续 10 分钟超过 api 的 25 ms 预算；真要拆开，必须同时改本表与部署拓扑 §1。
2. **`apps/migrate` 是非常驻的一次性 Job 镜像**，不是 Node 进程：它的构建单元是 `psql` 客户端 + `docs/data/migrations/*.sql`（[部署拓扑 §6.1](./deployment-topology.md)）。仓库保留 `apps/migrate/` 目录，是为了让 ES-01 的"每个 `apps/` 目录都有独立构建单元"这一条在**机器检查下**没有例外项。
3. **本地 compose 的 17 个服务是部署拓扑的子集**：本地只有 `api` / `adapter-runtime` / `worker-outbox` / `worker-health` / `worker-alert` / `orchestration-worker` / `agent-demo` 7 个平台进程，其余 worker 与 api 共用进程（[部署拓扑 §1](./deployment-topology.md) 注）。**本地形态不得发明新服务名**（规则 DT-01）。

---

## 2. 分层与依赖规则

### 2.1 应用内四层

```text
interface  ──依赖──▶  application  ──依赖──▶  domain
     ▲                      │                    ▲
     └──────────────────────┴────────────────────┘
                    infrastructure ──实现──▶ domain 的仓储接口
```

| 层               | 职责                                            | 允许依赖                  | **禁止**依赖                                                   |
| ---------------- | ----------------------------------------------- | ------------------------- | -------------------------------------------------------------- |
| `interface`      | HTTP 路由、DTO 校验、鉴权 Guard、响应包装       | `application`、`protocol` | `infrastructure` 的具体实现                                    |
| `application`    | 用例编排、事务边界、幂等键处理                  | `domain`、`protocol`      | `interface`、ORM 实体、HTTP 概念                               |
| `domain`         | 实体、值对象、状态机、权限/灰度策略             | **仅** `protocol`         | 任何框架（NestJS/ORM/HTTP 客户端）、`interface`、`application` |
| `infrastructure` | Repository 实现、HTTP/Redis/Temporal/KMS 客户端 | `domain`、`protocol`      | `interface`、`application`（除通过接口回调）                   |

> **规则 ES-10**：`domain` 层必须是**纯 TypeScript**，不含 NestJS 装饰器、不含 ORM 实体映射、不含 `fetch`/`axios` 调用。状态机与灰度权重归一化算法属于 `domain`。
>
> **规则 ES-11**：`interface` 层**不得**出现业务分支判断；业务分支必须在 `application` 或 `domain`。
>
> **规则 ES-12**：跨层调用必须通过 `application` 层暴露的用例（UseCase）入口，`interface` 不得直接调用 `infrastructure`。

### 2.2 包间依赖

依赖只能**向下**，禁止环。

| 包                  | 可依赖                         | 禁止依赖                                        |
| ------------------- | ------------------------------ | ----------------------------------------------- |
| `protocol`          | 无                             | 任何其他包                                      |
| `config` / `logger` | 无（不依赖任何 `packages/*`）  | 业务包                                          |
| `telemetry`         | `protocol`                     | 业务包、`db`、`tenancy`、任何 `apps/*`          |
| `db`                | `protocol`、`config`、`logger` | `tenancy`（`tenancy` 依赖 `db`，反向禁止）      |
| `tenancy`           | `protocol`、`db`               | `adapter-sdk`、SDK 包                           |
| `adapter-sdk`       | `protocol`                     | `db`、`tenancy`                                 |
| `health`            | `protocol`、`db`、`tenancy`    | 任何 `apps/*`                                   |
| `retention`         | `protocol`、`db`、`tenancy`    | `health`、任何 `apps/*`                         |
| `orchestration`     | `protocol`                     | `db`、`tenancy`、`agent-runtime`、任何 `apps/*` |
| `agent-runtime`     | `protocol`、`db`、`tenancy`    | `orchestration`、`health`、任何 `apps/*`        |
| `task-runtime`      | `protocol`、`db`、`tenancy`    | `agent-runtime`、`health`、任何 `apps/*`        |
| `test-utils`        | `protocol`、`tenancy`          | `db`、任何业务包、任何 `apps/*`                 |
| `sdk-*`             | `protocol`                     | `db`、`tenancy`、`adapter-sdk`、任何 `apps/*`   |

> **规则 ES-13**：`sdk-*` 三个包之间**不得**互相依赖，也不依赖 `apps/*`；它们只依赖 `protocol`。
>
> **规则 ES-14（2026-12-24 修订，依据 C-127）**：本表把 `packages/` 分成两类，**依赖方向由类型决定**：
> ① **横切底座**——`protocol`（契约）、`db`（数据访问）、`tenancy`（租户上下文）、`config`（配置）、`logger`（日志）、`test-utils`（测试夹具）：可以被 `apps/` 与 `packages/` **共同依赖**；
> ② **垂直切片**——`health`、`agent-runtime`、`task-runtime`、`orchestration`、`adapter-sdk`、`telemetry`：**只允许被 `apps/` 依赖**，`packages/` 之间**禁止**互相依赖；
> ③ `packages/protocol` 仍是最底层——它**不依赖**任何其他包；
> ④ **新增**公共包前**必须**先论证"不能放进已有包"，论证的**判据**见 [§2.5](#25-新增公共包的判据能不能被-temporal-打包)。
>
> **为什么修订**：原文写"`packages/protocol` 是唯一允许被 `apps/` 与 `packages/` 共同依赖的包"——这与仓库现状不符：`db`、`tenancy`、`config`、`logger` 都被 `apps/` 与 `packages/` 共同依赖。原文真正想约束的是**包之间的横向依赖**（一份裁决器只能有一份，两份等于没有），而不是"哪些包可以被 app 用"——按字面执行会让 `health`（ES-81 要求的观测态唯一实现处）无处安放。修订后这句话**既符合现状又保留约束力**。
>
> **规则 ES-81**：`packages/health` 是**观测态垂直切片**的唯一实现处（裁决内核 + 端口 + PostgreSQL 实现）。`apps/api` 与 `apps/worker-health` **共享**它——两份裁决器等于没有裁决器（C-08）。任何新的观测态逻辑必须落在本包，不得落在任一 `app` 里。
>
> **规则 ES-94**：`packages/retention` 是**保留期清理垂直切片**的唯一实现处（保留期策略 + 清理目标 + 清理审计的规则）。`apps/worker-cleanup` 只负责**装配与触发**——两份清理规则等于没有规则。
> 本包**不依赖** `packages/health`：垂直切片之间禁止互相依赖（ES-14）。跨租户枚举租户的端口由本包**自己声明**（`RetentionTenantDirectory`），实现由应用提供（`PostgresTenantDirectoryRepository`，`packages/health` 的跨租户只读实现）。

> **规则 ES-95**：`packages/task-runtime` 是**异步任务执行垂直切片**的唯一实现处（任务状态机 + 轮询器 + 执行器 + 结果外置的规则）。`apps/api`（**受理**侧）与 `apps/worker-task`（**执行**侧）**共享**它——两份状态机等于没有状态机（C-132）。
> 本包**不依赖** `packages/agent-runtime`：垂直切片之间禁止互相依赖（ES-14）。执行侧需要的"出向调用"能力由本包**自己声明端口**（`TaskInvocationGateway`），由 `packages/agent-runtime` 的 `AgentInvocationService.invokeLocked()` **结构化满足**——端口是**形状**而不是引用，因此不需要包间依赖，也不需要适配器类。
> 同理，`TaskGaugeCounter` 由 `RedisInvocationCounter.decrementGauge(scope)` 结构化满足：受理侧加的水位与执行侧减的水位**必须是同一个 Redis 键**（`tenant:{tenant_id}:project:{project_id}:inflight_tasks`，前缀 `RATE_LIMIT_REDIS_KEY_PREFIX`），否则受理时加的水位永远减不掉（RQ-19）。

> **规则 ES-96**（2026-12-26 新增，依据 A-41 / C-141）：**审计行必须与业务写在同一个事务里**，
> 而**只有持有事务的那一层**能保证这一点——所以审计事件通过**端口参数**交给仓储，
> 由仓储在**同一个** `tenantQuery` 事务里一起写。
>
> ① **端口形状**：业务仓储的写方法多一个 `audits` 参数
> （如 `CallRecordRepository.insert(ctx, entry, audits)`），参数里是**结构化**的审计事件，
> **不是**已经拼好的 SQL；
> ② **禁止**"应用层先写业务、再调 `AuditSink` 补审计"——那种写法里写审计的人**不持有**那个事务，
> 审计失败**不会**让业务回滚（A-03 落空），而调用方**看不到**哪一半写成功；
> ③ **动作名不得在调用点拼接**（A-12）——动作名由**一处**映射函数从领域事实推出
> （调用族是 `callAuditAction(call_kind)`），调用点只给**事实**，不给**字符串**；
> ④ **详情按白名单裁剪**：写入前按动作的键白名单裁掉其余键（A-15 / A-39），
> 这样"多写了一个键"在**结构上**就不可能发生，而不是靠调用方自觉；
> ⑤ 先例：`apps/api/src/application/catalog/agent-catalog.repository.ts`（目录审计）
> 与 `packages/agent-runtime/src/infrastructure/postgres-call-record.repository.ts`（调用族审计）。

### 2.2b 子路径导出与 `typesVersions`（node10 解析的硬约束）

`tsconfig.base.json` 用 `moduleResolution: "Node"`（node10）+ `module: "CommonJS"`。
node10 **不认** `package.json` 的 `exports` 字段——它只认 `main` / `types`，
并按目录拼路径。因此**包以子路径导出**（如 `@agentvisor/health/application`）时：

- **运行时**（Node）走 `exports`，正常；
- **类型解析**（`tsc`）走 node10，**找不到**子路径的类型 → `TS2307`。

解法是**同一个包里同时给两份声明**：

| 消费者                                     | 解析方式                                                | 配置位置                  |
| ------------------------------------------ | ------------------------------------------------------- | ------------------------- |
| 根 `tsconfig.json`（typecheck、IDE）       | `compilerOptions.paths` 映射到**源码** `packages/*/src` | 根 `tsconfig.json`        |
| Jest                                       | `moduleNameMapper` 映射到**源码**                       | 根 `jest.config.ts`       |
| 各包的 `tsconfig.build.json`（`tsc` 产出） | `typesVersions` 映射到**产物** `dist/*/index.d.ts`      | 被引用包的 `package.json` |

> **规则 ES-82**：**任何**提供子路径导出的包，`package.json` 必须**同时**写 `exports`（运行时）
> 与 `typesVersions`（node10 类型解析）。只写 `exports` 会让 `pnpm build` 失败——
> 而 `pnpm build` 是门禁项（[CI/CD](./ci-cd.md) 的 S2）。
>
> **规则 ES-83**：`exports` 与 `typesVersions` 的子路径清单必须**一一对应**——
> 漏一个子路径，该子路径的消费者在构建期报 `TS2307`。

### 2.3 跨层强制点

| 强制点     | 规则                                                                                                                                                                                                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 租户边界   | 所有仓储的**公开**方法首参强制 `ctx: RequestContext`（C-10），由 ESLint 自定义规则 `no-missing-request-context` 检查                                                                                                                                                                         |
| RLS        | 数据访问层借出连接后执行 `SELECT set_config('app.tenant_id', $1, true)`（C-10，事务内局部作用域，等价于 `SET LOCAL`），必须与事务边界同生命周期；**读操作同样必须开事务**——RLS 策略用 `current_setting('app.tenant_id', true)`，未设置时策略不匹配任何行，读操作会**静默返回空集**而不是报错 |
| 错误码     | 业务代码**禁止**写裸数字错误码，只能用 `@agentvisor/protocol` 导出的常量                                                                                                                                                                                                                     |
| 包络       | HTTP 响应必须经 `packages/protocol` 的包络构造器，禁止手写 `{code,message,data,...}`                                                                                                                                                                                                         |
| 幂等       | 写接口的幂等处理统一在 `application` 层入口，键为 `Idempotency-Key`（≤128 字符）                                                                                                                                                                                                             |
| 数据访问层 | PostgreSQL 访问**一律**经 `packages/db`（见 §2.4）：仓储继承 `TenantRepository`，事务走 `tenantQuery`，分页与行映射用共享原语                                                                                                                                                                |
| 审计       | 审计行与业务写**同事务**（A-03）：审计由**持有事务的那一层**写——端口用 `audits` 参数把审计事件**随业务写一起**交给仓储；**禁止**"业务写完再调一个 `AuditSink` 补审计"（ES-96 / A-41）                                                                                                        |

---

### 2.4 共享数据访问层（`packages/db`）

`packages/db` 是**所有** PostgreSQL 访问的唯一入口。它把三件"每个仓储都要做、
但每处都可能写错"的事收进**同一个原语**：**租户上下文 + 事务边界 + 归还连接**。

| 模块             | 导出                                                      | 承担什么                                                     |
| ---------------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| `scope.ts`       | `TenantId` / `TenantScope` / `TenantScoped`               | 租户作用域的**三态**：具体租户 / **明确**跨租户 / **未提供** |
| `transaction.ts` | `withTenantTransaction` / `withCrossTenantTransaction`    | 事务边界 + `set_config('app.tenant_id', $1, true)`           |
| `repository.ts`  | `TenantRepository`                                        | 基类：`tenantQuery(ctx, …)` / `crossTenantQuery(…)`          |
| `pagination.ts`  | `appendPageParams` / `toPageResult` / `isValidPageParams` | 分页占位符拼装与分页包络（AI-12 ~ AI-16）                    |
| `row-mapping.ts` | `toIsoString` / `toIsoOrUndefined` / `toNumberOrNull` / … | 行值归一（`TIMESTAMPTZ` → ISO、`NUMERIC` → `number`）        |

> **规则 ES-89**：PostgreSQL 仓储**必须**继承 `TenantRepository`，
> 公开方法首参仍是 `ctx: RequestContext`，事务一律走 `this.tenantQuery(ctx, …)`。
> **禁止**在仓储里另写一份"包一层 `withTenantTransaction`"的私有方法——
> 那会让 `BEGIN` / `set_config` / `COMMIT` 三步重新散开，而这三步**分开写就会错**：
> 事务外设置租户变量会让 RLS 按**上一个租户**过滤，且**不报任何错**（C-64）。
>
> **同样禁止**在仓储里直接 `pool.connect()` / `pool.query()`——
> 那是绕过基类的另一半路径，绕过去同样没有租户上下文，
> 表现为 RLS **静默地**把行过滤成空集（方向是安全的，但功能是坏的）。
> 这条的规范来源是 [ADR-0013](../adr/0013-orm-and-migration-tooling.md) 决策 5：
> 「在数据访问层封装唯一的事务入口 … 同时加 lint 规则拦截绕过该入口的调用」。
> 由 `agentvisor/no-direct-tenant-transaction` 强制。
>
> > **例外**：实栈联调脚本（`apps/api/test/live/*.live-check.ts`）**必须**直接用
> > 应用角色连库——那正是它们要验证 RLS 是否真的在过滤。
> > 该例外由 `.eslintrc.cjs` 的测试 `overrides` 显式声明。

> **规则 ES-90**：跨租户访问**必须**显式调用 `this.crossTenantQuery(…)`，
> 且**只允许只读**。跨租户**写**会让 RLS 完全失效——RLS 的过滤依据就是
> `app.tenant_id`，没有它就没有任何行级兜底（C-10）。

> **规则 ES-91**：分页的 `LIMIT` / `OFFSET` 占位符**必须**由 `appendPageParams`
> 生成，**禁止**手写 `params.push(pageSize, offset)` 再拼 `$${params.length - 1}`。
> 手写时占位符编号与参数下标会**错位一位**，SQL 引用了不存在的参数位，
> 列表端点 100% 报 500（TC-AGENT-REPO-11 守着这条）。

> **规则 ES-92**：数据库时间戳与数值列的行映射**必须**用 `row-mapping.ts`
> 的函数，**禁止**在仓储里各写一份 `toIso`。
> `pg` 驱动对 `NUMERIC` / `BIGINT` 返回**字符串**、对 `TIMESTAMPTZ` 返回 `Date`；
> 漏转换不会报错，只会让 `null` / `undefined` 悄悄进响应体。

> **为什么基类不依赖 `@agentvisor/tenancy`**：`tenancy` 依赖 `db`（它要从这里拿
> `TenantId`），反向依赖会形成**包循环**，pnpm workspace 下直接构建失败。
> 所以基类只认一个**结构化最小契约** `TenantScoped`（只要能拿出 `tenant_id`），
> `RequestContext` 在结构上满足它——调用点因此**一行都不用改**。
> 数据访问层需要的是**租户标识**，不是**权限信息**。

---

### 2.5 新增公共包的判据（能不能被 Temporal 打包）

§2.2 的 **ES-14** 要求"新增公共包前必须先论证不能放进已有包"，但没说**怎么论证**。本节给出判据（C-127）。

**为什么判据是"能不能被 Temporal 打包"**

平台里有两类代码，约束完全不同：

| 这段代码会被打进 Temporal workflow 吗？       | 约束                                                           | 落点                                      |
| --------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------- |
| **会**（workflow / 确定性执行逻辑）           | 依赖必须收敛到**零运行时依赖**——沙箱只认 Temporal 的模块白名单 | 只能住在 `apps/orchestrator-service` 内部 |
| **不会**（HTTP 出口、数据库、校验、领域语义） | 依赖按 §2.2 表登记，可自由下沉到 `packages/`                   | 可以下沉                                  |

Temporal 不是 `require` 你的工作流文件，而是用 webpack 把它**打成一个包**，再放进一个 V8 隔离区里跑；隔离区的 `disallowedModules` 只放行 Node 的少量内置模块与 `@temporalio/*`。所以"这段代码很干净"**不能靠嘴说**——它必须**真的能被打包器打成一个包**。

**三个已落地的判例**

| 代码                                                            | 进沙箱？ | 落点                                              | 依赖                             |
| --------------------------------------------------------------- | -------- | ------------------------------------------------- | -------------------------------- |
| 编排 DSL 的**静态**校验（图算法、表达式结构级检查、`ajv` 校验） | 否       | `packages/orchestration`                          | `protocol`（`ajv` 只在校验期用） |
| 编排的**执行模型**（波调度、边的点亮、表达式求值、节点结算）    | **是**   | `apps/orchestrator-service/src/domain/execution/` | **只有** `protocol`              |
| 智能体调用运行时（出向 HTTP、签名、响应归一化）                 | 否       | `packages/agent-runtime`                          | `protocol`、`db`、`tenancy`      |

**为什么执行模型不能进 `packages/orchestration`**：那本包的出口（barrel）带着 JSON Schema 校验用的 `ajv`，`ajv` 的模块级代码依赖 Node 的 `module`——把它打进 workflow bundle 会让沙箱**在加载时就炸**。注意这是**加载时**崩，不是运行时报错：编排会**永远跑不起来**，而且报错信息是一段 webpack 堆栈，极难排查。

**`OrchestrationWorkflowInput` 为什么在 `packages/protocol`**：它是**跨进程传递的数据契约**（提交方 → Temporal），不是某个 app 的实现细节。放协议层才不违反 ES-14（`protocol` 是横切底座）。

**机械化守卫**：`apps/orchestrator-service/scripts/check-workflow-bundle.ts` 真跑一遍 `bundleWorkflowCode`，由 `test/workflow-bundle.test.ts` 守住（CI 门禁项）。判据因此**不需要靠评审记性**——每次改依赖，打包门禁立刻告诉你有没有踩到沙箱的雷。

> **规则 ES-93**：新增公共包前，必须先回答一个问题：**这段代码会被打进 Temporal workflow 吗？**
> ① **会** ⇒ 它**只能**住在 `apps/` 内部，依赖必须收敛到 `@agentvisor/protocol`（零运行时依赖），且 PR 里必须说明打包门禁通过；
> ② **不会** ⇒ 可以下沉到 `packages/`，按 §2.2 表登记依赖，并论证"不能放进已有包"；
> ③ 判据由 `check-workflow-bundle.ts` **机械保证**，不靠评审记性。

---

## 3. ESLint 与 Prettier

### 3.1 ESLint 关键规则

| 规则                                                | 级别  | 说明                                                                                                                                                                                  |
| --------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@typescript-eslint/no-explicit-any`                | error | 禁止 `any`；用 `unknown` + 类型守卫替代                                                                                                                                               |
| `@typescript-eslint/no-floating-promises`           | error | 禁止未 `await` 的 Promise（需 type-aware linting）                                                                                                                                    |
| `@typescript-eslint/explicit-module-boundary-types` | error | 导出的函数必须有显式返回类型                                                                                                                                                          |
| `@typescript-eslint/consistent-type-imports`        | error | 类型导入必须用 `import type`                                                                                                                                                          |
| `no-restricted-imports`                             | error | 禁止 `apps/*` 互相 import；禁止 `domain` 引 `@nestjs/*`、ORM、HTTP 客户端                                                                                                             |
| `import/no-cycle`                                   | error | 禁止循环依赖                                                                                                                                                                          |
| `no-restricted-syntax`                              | error | 禁止裸数字错误码字面量（`10001`、`30013` 等），必须用常量                                                                                                                             |
| `no-restricted-syntax`                              | error | 禁止 `console.log`（统一用 `@agentvisor/logger`）                                                                                                                                     |
| `no-restricted-syntax`                              | error | 禁止 `debugger`、禁止 `process.env` 直读（必须经 `@agentvisor/config`）                                                                                                               |
| `agentvisor/no-missing-request-context`             | error | 仓储的**公开**方法首参必须是 `ctx: RequestContext`（构造器与 `private`/`protected` 内部方法除外）                                                                                     |
| `agentvisor/no-hardcoded-secret`                    | error | 禁止出现形如 `password`/`secret`/`token` 的硬编码字符串字面量赋值                                                                                                                     |
| `agentvisor/no-select-star`                         | error | 禁止 `SELECT *`                                                                                                                                                                       |
| `agentvisor/no-direct-tenant-transaction`           | error | 仓储里禁止直调 `withTenantTransaction` / `withCrossTenantTransaction`，也禁止直接 `pool.connect()` / `pool.query()`，必须走基类的 `tenantQuery` / `crossTenantQuery`（ES-89 / ES-90） |
| `agentvisor/no-local-row-mapper`                    | error | 仓储里禁止自己定义 `toIso` / `toIsoOrUndefined` / `toNumberOrNull` 等行映射函数，必须用 `@agentvisor/db` 的 `row-mapping`（ES-92）                                                    |

> **五条 `agentvisor/*` 规则由仓库私有插件实现**，代码在 `tools/eslint-plugin/`（纯 CommonJS 运行时——ESLint 直接 `require`，不能是 TS 源码）。插件自身的质量由 Jest 的 `RuleTester` 用例保证（`tools/eslint-plugin/test/`），**规则没有测试 = 规则不存在**。
>
> 后两条规则共用同一份「什么算仓储」的判定（`tools/eslint-plugin/rules/_scope.js`）：
> **路径**命中仓储命名（`repositories/` 目录 / `*.repository.ts` / `postgres-*.ts`）、
> **类名**以 `Repository` 结尾、或**继承了 `TenantRepository`**——三者任一命中即生效。
> `packages/db` 自身是原语的**定义处**，不受约束（基类内部当然要直接调 `withTenantTransaction`）。

> **规则 ES-44**：`process.env` 直读禁令（ES-51）**只作用于产品代码**。测试文件（`**/test/**`、`**/*.test.ts(x)`、`**/*.spec.ts(x)`）允许直接读写 `process.env`——只有测试能操纵进程环境，才能验证配置解析与连接串拼装；测试文件里的其余限制（错误码字面量、`console.*`、`debugger`）照旧生效。该例外由 `.eslintrc.cjs` 的 `overrides` 显式声明，**不得**扩散到 `src/`。
>
> 测试文件的识别模式**必须同时覆盖 `.tsx`**——前端的组件用例就是 `.tsx`（`apps/console/test/**/*.test.tsx`）。
> 漏掉 `.tsx` 会让组件用例整体落回产品代码的严格规则集：`unbound-method`（把回调声明成方法简写）、
> `no-misused-promises`（把返回 Promise 的函数直接交给 `onClick`）这类**与业务无关**的报错会把用例挡在门外，
> 逼着人用 `as any` 之类的手段绕过——那才是真正的规则失效。

#### 3.1.1 前端 SPA（`apps/console/**`）的 ESLint 例外

前端跑在**浏览器**里，不是 Node 进程，Node 侧的若干规矩对它不成立（也不该照搬）。
`.eslintrc.cjs` 用一条 `overrides` 把差异写死——**例外只有下表这五条，且逐条给了理由**：

| 规则                                 | 前端的处置   | 理由                                                                                                                           |
| ------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `import/no-cycle`                    | **关闭**     | 前端组件互相引用是常态（页面 → 组件 → 组件），循环依赖在打包器里不成问题                                                       |
| `console.log` / `console.debug`      | **仍然禁止** | 浏览器控制台就是前端的日志出口，但 `log`/`debug` 是**调试噪音**；需要输出用 `console.error` / `console.warn`（这两条**放行**） |
| `process.env` 直读                   | **仍然禁止** | 前端读的是 `import.meta.env`（Vite 在构建期注入，见 `apps/console/src/config/env.ts`）；`process` 在浏览器里不存在             |
| 错误码字面量（`10001` / `30013` 等） | **仍然禁止** | 控制台的错误码必须来自 `@agentvisor/protocol` 的生成产物（ES-50），后端与前端用同一份码表                                      |
| `debugger` 语句                      | **仍然禁止** | 与 Node 侧一致                                                                                                                 |

> **规则 ES-85**：前端 SPA 的 ESLint `overrides` **只允许**放宽上表逐条列出的项；
> 每一条放宽都必须在本表里写明**理由**。新增前端目录（比如 `apps/console-admin`）时，
> 要么复用 `apps/console` 的这条 `overrides`，要么新写一条并在本表登记——**不允许**用整文件 `eslint-disable` 绕过（ES-22 / ES-77）。
>
> **规则 ES-86**：前端用 **Vitest**（Vite 原生、jsdom）跑组件测试，**不并入 Jest**——
> Jest 是 Node 运行时，跑不了 DOM 环境。控制台的用例由 `pnpm --filter @agentvisor/console test`（`vitest run`）执行，
> 该门禁写在 `tools/contract-check/run_all_gates.sh` 里，因此**本地与 CI 同源**（CI-27 / CI-31）。
>
> **超时预算（前端）**：控制台用例的超时设为 **15s**（`apps/console/vitest.config.ts` 的 `testTimeout` / `hookTimeout`），
> 而**不是** Vitest 默认的 5s。理由：门禁把 Node 侧全量单测、构建、覆盖率**串行**跑完再跑前端，
> 此时机器处于高负载，同一份用例**空载下 0.9s**、**全量跑时可能超过 5s**，触发 `Test timed out` 的**假阳性**——
> 它和"断言失败"是两回事。**超时不是断言**：放宽它不会让真正失败的用例变绿，只去掉"机器慢 = 随机红"。
> 这与 Node 侧 ES-84 的"测试成本与生产成本分离"是同一个思路：**让机器噪声不进判据**。

### 3.2 关键配置片段

```jsonc
// .eslintrc.cjs（节选）
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: { project: ['./tsconfig.json'], sourceType: 'module' },
  plugins: ['@typescript-eslint', 'import', 'agentvisor'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:@typescript-eslint/recommended-type-checked',
    'plugin:import/recommended',
    'plugin:import/typescript',
  ],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-floating-promises': 'error',
    '@typescript-eslint/explicit-module-boundary-types': 'error',
    '@typescript-eslint/consistent-type-imports': 'error',
    'import/no-cycle': 'error',
    'no-restricted-imports': ['error', {
      patterns: [
        { group: ['../../apps/*'], message: 'apps 之间禁止互相依赖，请下沉到 packages/。' },
        { group: ['**/domain/**', '@nestjs/*', 'typeorm', 'axios'], message: 'domain 层必须是纯 TypeScript。' },
      ],
    }],
    'no-restricted-syntax': ['error',
      { selector: "Literal[value=/^(100|200|300|400|500)[0-9]{2}$/]",
        message: '禁止硬编码错误码，请使用 @agentvisor/protocol 导出的常量。' },
      { selector: "CallExpression[callee.name='console']", message: '请使用 @agentvisor/logger。' },
      { selector: "MemberExpression[object.name='process'][property.name='env']",
        message: '请使用 @agentvisor/config 读取配置。' },
    ],
  },
};
```

### 3.3 Prettier

仓库根 `.prettierrc.json` 的**实际内容**（与本节一致；改配置必须同步改这里）：

```json
{
  "semi": true,
  "singleQuote": false,
  "trailingComma": "all",
  "printWidth": 100,
  "tabWidth": 2,
  "useTabs": false,
  "arrowParens": "always",
  "endOfLine": "lf",
  "overrides": [
    { "files": ["*.md"], "options": { "printWidth": 120, "proseWrap": "preserve" } },
    { "files": ["*.yml", "*.yaml"], "options": { "singleQuote": false } }
  ]
}
```

| 规则      | 说明                                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **ES-20** | 格式化由 Prettier 统一执行，**禁止**在提交前手动改格式；CI 检查 `prettier --check`                                                         |
| **ES-21** | ESLint 负责**语义**约束，Prettier 负责**排版**；两者冲突时以 Prettier 为准，但 ESLint 的 `error` 级别规则不可关闭                          |
| **ES-22** | 禁用 `eslint-disable`；确需豁免必须写明原因并附 issue 编号，且**只禁用单条规则**（禁止 `/* eslint-disable */` 整文件禁用）                 |
| **ES-88** | **Prettier 只能从仓库根运行**（`pnpm format` / `pnpm format:check`）；且**生成物必须与 Prettier 幂等**（跑一次 Prettier 不改变它一个字符） |

> **规则 ES-88 的理由（一条踩过的坑）**：Prettier 的 ignore 文件（`.prettierignore`）按**当前工作目录**解析，**不向上查找父目录**。在 `apps/console/` 里跑一次 `prettier --write`，根目录的 `.prettierignore` 就不生效——`apps/console/src/generated/limits.ts` 这类生成物会被**重排一遍**，随即与生成器输出不一致，`pnpm codegen:check` 报漂移（VERIFICATION §27.4 缺陷 1）。
>
> 两条配套要求：
>
> 1. 格式化**从仓库根**执行（`pnpm format`）；确需在子目录里跑，必须显式带 `--ignore-path ../../.prettierignore`。
> 2. **生成物本身就要是 Prettier 的排版结果**——这样即使 ignore 失效、内容被重排，也**不会变**，`codegen:check` 依然绿。这条对**新生成器**是硬要求（`tools/codegen/lib/console-limits.ts` 已按此实现，并由 `tools/codegen/test/console-limits.test.ts` 断言"没有超过 `printWidth` 的行"）。
>
> **已知残余风险**：`packages/protocol/src/generated/error-codes.ts` 与 `manifest-schema.ts` 目前**还不是** Prettier 规范形态，在子目录里跑 Prettier 仍会让它们漂移。已登记在 [VERIFICATION §27.6](../../VERIFICATION.md)，待专门一轮统一（要么让生成器输出规范化形态，要么给这两个生成物补子目录级 ignore 文件）。

---

## 4. 提交信息与分支策略

### 4.1 提交信息（Conventional Commits）

格式：

```text
<type>(<scope>): <subject>

<body>

<footer>
```

| 字段      | 规则                                                                                                                 |
| --------- | -------------------------------------------------------------------------------------------------------------------- |
| `type`    | `feat` / `fix` / `docs` / `refactor` / `test` / `ci` / `chore` / `build` / `perf` / `revert`                         |
| `scope`   | 子系统或包名：`protocol` / `registry` / `invoke` / `orchestration` / `observability` / `tenancy` / `sdk` / `deps` 等 |
| `subject` | 祈使句、≤ 72 字符、不以句号结尾、中文或英文均可（同一仓库内保持一致）                                                |
| `body`    | 说明**为什么**改，不复述 diff；每行 ≤ 100 字符                                                                       |
| `footer`  | `BREAKING CHANGE: <说明>` / `Refs: #<issue>` / `Closes: #<issue>`                                                    |

示例：

```text
feat(registry): 注册接口支持 Idempotency-Key 幂等

同 key 同 body 返回首次结果，同 key 不同 body 返回 10010。
注册幂等按 manifest_hash 裁决，避免客户端重试造成重复部署。

Refs: #412
```

### 4.2 分支策略

| 分支                    | 生命周期 | 合并到               | 保护规则                                                                                   |
| ----------------------- | -------- | -------------------- | ------------------------------------------------------------------------------------------ |
| `main`                  | 长期     | —                    | 保护分支；需 **2 人 approval** + CI 全绿 + **squash merge**；只接受来自 `release/*` 的合并 |
| `develop`               | 长期     | `main`（走 release） | 保护分支；需 **1 人 approval** + CI 全绿 + squash merge                                    |
| `feature/<模块>-<简述>` | 短       | `develop`            | 常规分支；PR 需 1 人 approval                                                              |
| `fix/<模块>-<简述>`     | 短       | `develop`            | 同上；线上紧急修复可先合 `develop` 再 cherry-pick 到 `release/*`                           |
| `hotfix/<简述>`         | 短       | `main` + `develop`   | 紧急通道：需 **2 人 approval**，合并后立即补回归测试                                       |
| `release/<版本号>`      | 短       | `main`               | 仅接受 `fix/*` 合并；发布完成后打 tag 并删除                                               |

> **规则 ES-30**：分支名用 `/` 分隔，模块名取自 §4.1 的 `scope` 取值集合。
>
> **规则 ES-31**：**禁止**直接向 `main` 推送；所有合入走 PR，且 PR 必须通过 [CI/CD](./ci-cd.md) 的全部阻塞门禁。
>
> **规则 ES-32**：`main` 上的每次提交对应一个发布号（SemVer，见术语表 §9）；契约破坏性变更必须走 `major`，并同步 [冲突裁决台账](../conflict-ledger.md)。
>
> **规则 ES-33**：合并方式统一 **squash merge**，保证 `main` 的历史线性可读。

### 4.3 提交前检查清单

```bash
pnpm install --frozen-lockfile
pnpm lint          # ESLint（含 type-aware）
pnpm format:check  # Prettier --check
pnpm typecheck     # tsc --noEmit
pnpm test          # 单测 + 集成
pnpm test:coverage # 覆盖率门槛

# 前端 SPA（Vitest，不并入 Jest —— ES-86）
pnpm --filter @agentvisor/console test
```

---

## 5. 代码覆盖率门槛

覆盖率由 Jest + Istanbul 统计，门槛在 `jest.config.ts` 的 `coverageThreshold` 中**硬编码**，CI 不可绕过。

| 范围                                                  | 行覆盖率（lines）    | 分支覆盖率（branches） | 函数覆盖率（functions） | 是否阻塞发布 |
| ----------------------------------------------------- | -------------------- | ---------------------- | ----------------------- | ------------ |
| **全局**                                              | **≥ 80%**            | **≥ 75%**              | ≥ 70%                   | **是**       |
| `packages/protocol`                                   | **≥ 95%**            | ≥ 90%                  | ≥ 90%                   | **是**       |
| `packages/adapter-sdk`                                | ≥ 90%                | ≥ 85%                  | ≥ 85%                   | **是**       |
| `packages/sdk-typescript` / `sdk-python` / `sdk-java` | ≥ 70%                | ≥ 60%                  | ≥ 60%                   | **是**       |
| `packages/db` / `packages/tenancy`                    | ≥ 85%                | ≥ 80%                  | ≥ 80%                   | **是**       |
| `packages/orchestration`                              | ≥ 90%                | ≥ 85%                  | ≥ 90%                   | **是**       |
| `apps/adapter-runtime`                                | ≥ 80%                | ≥ 75%                  | ≥ 70%                   | **是**       |
| `apps/*`                                              | ≥ 80%                | ≥ 75%                  | ≥ 70%                   | **是**       |
| 每个新增/修改文件                                     | 不低于所在范围的门槛 | —                      | —                       | **是**       |

> **尚未单列门槛的包**：`packages/health`、`packages/agent-runtime`、`packages/task-runtime`、
> `packages/alert`、`packages/metrics`、`packages/retention`、`packages/test-utils`
> **目前只受全局门槛约束**——它们的覆盖率**没有各自的硬底线**，
> 只在全局聚合里被"顺带"守住。这不是本表的疏漏，而是**已知状态**：单列门槛要按里程碑走
> （ES-42：先改里程碑再改本表与 `jest.config.ts`），因此留待对应里程碑的验收轮次统一处理。
> 各包的**实测水位**（2026-12-25，语句 / 分支 / 函数 / 行）：
>
> | 包                       | 语句    | 分支    | 函数     | 行      |
> | ------------------------ | ------- | ------- | -------- | ------- |
> | `packages/health`        | 95.81 % | 83.33 % | 100.00 % | 95.79 % |
> | `packages/agent-runtime` | 90.96 % | 75.22 % | 87.98 %  | 91.03 % |
> | `packages/task-runtime`  | 90.03 % | 66.67 % | 85.53 %  | 90.53 % |
> | `packages/alert`         | 97.80 % | 92.13 % | 92.77 %  | 97.71 % |
> | `packages/metrics`       | 86.21 % | 61.90 % | 83.33 %  | 86.90 % |
> | `packages/retention`     | 94.37 % | 88.46 % | 100.00 % | 94.33 % |
> | `packages/test-utils`    | 98.15 % | 82.14 % | 100.00 % | 98.04 % |
>
> `packages/tenancy`（2026-12-27）：**100.00 % / 100.00 % / 100.00 % / 100.00 %**——
> 新增的 `toAuditActorType()`（审计表 `actor_type` 只有三类取值，而平台主体有五类）
> **五个分支全部有断言**；这个映射一旦漏测，审计写入会**静默失败**
> （`audit_events` 开了 `FORCE ROW LEVEL SECURITY`）。
> | `apps/adapter-runtime` | 91.98 % | 90.41 % | 82.09 % | 94.95 % |
>
> 其中 **`packages/task-runtime`（66.67 %）与 `packages/metrics`（61.90 %）的分支覆盖率低于全局门槛 75 %**——
> 全局门槛是**跨全仓聚合**判定的，这两个包单看确实偏低。这是本表的**已知缺口**，不是通过；
> 对应的补测在各自切片的验收轮次里跟进。

> **`apps/api` 的实测水位**（2026-12-27，语句 / 分支 / 函数 / 行）：
> **92.67 % / 76.92 % / 94.47 % / 92.60 %**——受 `apps/*` 门槛（80 / 75 / 70 / 80）约束。
> 值得注意的是**分支覆盖率只剩 1.92 个百分点**的余量：这个应用同时承载编排、部署、凭证、
> 告警与治理五条切片，分支分支多、失败路径多。
>
> 本轮新增的**调试切片**（`debugAgent`）把应用层与接口层都拉满了：
> `debug-agent.usecase.ts` **100 % / 100 % / 100 % / 100 %**，
> `debug.controller.ts` **100 % / 66.66 % / 100 % / 100 %**——
> 接口层的分支缺口在「错误由用例抛出」这一支上（`result.kind === "async"` 的分支
> 在调试端点**不可达**，因为调试不接受 `options.async=true`）。
>
> | 切片               | 语句    | 分支    | 函数    | 行      |
> | ------------------ | ------- | ------- | ------- | ------- |
> | 项目治理（仓储层） | 84.68 % | 53.12 % | 85.19 % | 84.68 % |
>
> **项目治理的仓储层是当前最薄的一环**——`postgres-environment.repository.ts` 只有
> **67.50 % 语句 / 40.74 % 分支**。本轮新增的 `TC-PROJ-REPO-1` ~ `21`（SQL 纪律用例）已把三个
> PostgreSQL 仓储从 **18 % ~ 20 %** 抬到 **67 % ~ 98 %**，但**分支覆盖仍低于全仓聚合口径**，
> 尤其是"唯一冲突 / 读不回结果 / 引用计数"这几条失败路径。
> 这是本表的**已知缺口**，不是通过——补测在项目治理切片的验收轮次里跟进。
> 按 **ES-42**，本轮**不下调也不上调**任何门槛，只登记实测水位。

> **本轮新增的「拓扑与概览读模型」切片**（`getTopology` / `getProjectOverview`）
> 把**观测读侧**的两个端点补齐了，实测水位（2026-12-27，语句 / 分支 / 函数 / 行）：
>
> | 文件                                      | 语句     | 分支     | 函数     | 行       |
> | ----------------------------------------- | -------- | -------- | -------- | -------- |
> | `project-overview.usecase.ts`             | 100.00 % | 100.00 % | 100.00 % | 100.00 % |
> | `topology.usecase.ts`                     | 98.73 %  | 93.55 %  | 100.00 % | 98.70 %  |
> | `postgres-project-overview.repository.ts` | 100.00 % | 91.89 %  | 100.00 % | 100.00 % |
> | `postgres-topology.repository.ts`         | 100.00 % | 84.62 %  | 100.00 % | 100.00 % |
> | `project-overview.controller.ts`          | 100.00 % | 75.00 %  | 100.00 % | 100.00 % |
> | `topology.controller.ts`                  | 100.00 % | 73.33 %  | 100.00 % | 100.00 % |
>
> 六个文件的**语句 / 函数 / 行**都到了 **100 %**。两个控制器剩下的分支缺口
> **不是业务分支**，而是 `emitDecoratorMetadata` 为 NestJS 装饰器生成的
> `design:paramtypes` 条件表达式——那是**编译器产物**，追不到也测不了；
> 真正的业务分支（未知参数、枚举越界、环境 id 格式、权限点、失败映射）**全部有断言**。
>
> `topology.usecase.ts` 剩下的一个分支是**防御性**的「外部依赖端点已经在节点表里」：
> 真实仓储用 `= ANY($2)` 取行，**不可能**返回没请求过的 id，所以这条分支
> **留作防御**，不强行凑断言——为了覆盖率写一条假仓储才能触发的断言，
> 是**给覆盖率写代码**，不是给契约写代码。

> **本轮新增的「配置读写」切片**（`getAgentConfig` / `putAgentConfig`）
> 把 B 类路径上的**两个配置端点**补齐了，实测水位（2026-12-27，语句 / 分支 / 函数 / 行）：
>
> | 文件                            | 语句     | 分支     | 函数     | 行       |
> | ------------------------------- | -------- | -------- | -------- | -------- |
> | `config-merge.ts`               | 100.00 % | 100.00 % | 100.00 % | 100.00 % |
> | `config-etag.ts`                | 100.00 % | 100.00 % | 100.00 % | 100.00 % |
> | `config-view.usecase.ts`        | 100.00 % | 100.00 % | 100.00 % | 100.00 % |
> | `config-write.usecase.ts`       | 100.00 % | 83.33 %  | 100.00 % | 100.00 % |
> | `config.repository.ts`          | 100.00 % | 100.00 % | 100.00 % | 100.00 % |
> | `config-scope.ts`               | 97.87 %  | 93.75 %  | 100.00 % | 97.77 %  |
> | `agent-config-project-scope.ts` | 90.00 %  | 80.00 %  | 100.00 % | 90.00 %  |
> | `config.controller.ts`          | 96.36 %  | 74.46 %  | 100.00 % | 96.22 %  |
> | `postgres-config.repository.ts` | 94.54 %  | 62.50 %  | 90.90 %  | 96.07 %  |
>
> 领域层（`config-merge` / `config-etag`）与两个用例层（`config-view` / `config-write`）
> 已经是**语句 / 函数 / 行 100 %**。剩余缺口集中在三处，且**每一处都有理由**：
>
> - `config.controller.ts` 的分支缺口在「错误由用例抛出」这一支——
>   `emitDecoratorMetadata` 为 NestJS 装饰器生成的 `design:paramtypes` 条件表达式，
>   那是**编译器产物**，追不到也测不了（与拓扑切片同一口径）。
> - `config-scope-registration.ts` 与 `config.module.ts` 是**装配文件**——
>   它们只在进程启动时接线一次，**没有业务分支**；按 ES-41 / ES-43 的口径，
>   这类文件**不靠 `istanbul ignore` 排除**，也不用为覆盖率写假用例。
> - `config-write.usecase.ts` 剩下的一个分支是「审计写入失败 → 整笔回滚」的
>   **异常路径**，由仓储层的失败注入用例（`TC-CONFIG-REPO-13`）在**事务层**覆盖，
>   在**用例层**再追一遍属于重复断言。
>
> **唯一低于全局门槛的是仓储层**：
> `postgres-config.repository.ts` 的**分支覆盖率 62.50 %**（全局门槛 75 %）——
> 两处**错误映射**分支（读不回结果 → `50001`、唯一冲突 → `10005`）与**软删除过滤**分支
> 还没被覆盖。这是本表的**已知缺口**，不是通过；补测在配置切片的下一轮验收里跟进。
> 按 **ES-42**，本轮**不下调也不上调**任何门槛，只登记实测水位。

> **本轮新增的「实时事件」切片**（`reportAgentEvent` / `streamEvents`）
> 把 B 类路径上的**上报端点**与 A 类路径上的**项目事件流**补齐了，
> 实测水位（2026-12-28，语句 / 分支 / 函数 / 行）：
>
> | 文件                                 | 语句     | 分支     | 函数     | 行       |
> | ------------------------------------ | -------- | -------- | -------- | -------- |
> | `realtime-event.ts`                  | 100.00 % | 100.00 % | 100.00 % | 100.00 % |
> | `event-dedupe.ts`                    | 100.00 % | 100.00 % | 100.00 % | 100.00 % |
> | `report-agent-event.usecase.ts`      | 100.00 % | 100.00 % | 100.00 % | 100.00 % |
> | `project-event-stream.usecase.ts`    | 98.46 %  | 93.75 %  | 100.00 % | 98.46 %  |
> | `postgres-event.repository.ts`       | 86.53 %  | 70.96 %  | 85.71 %  | 86.53 %  |
> | `agent-event.controller.ts`          | 95.83 %  | 83.87 %  | 100.00 % | 95.55 %  |
> | `project-event-stream.controller.ts` | 92.85 %  | 72.72 %  | 100.00 % | 92.50 %  |
>
> 领域层（`realtime-event`）与上报用例（`report-agent-event`）已经是**四项全 100 %**；
> 事件流用例只差 `toIsoString` 的**一个兜底分支**。剩余缺口集中在四处，
> 且**每一处都有理由**：
>
> - `events.module.ts` 是**装配文件**——它只在进程启动时接线一次，**没有业务分支**；
>   按 ES-41 / ES-43 的口径，这类文件**不靠 `istanbul ignore` 排除**，
>   也不用为覆盖率写假用例。
> - `postgres-event.repository.ts` 的缺口在**读侧的防御分支**：发件箱行的 `payload`
>   **不是对象**时的兜底（`{}`）、`trace_id` **缺失或不是字符串**时的降级（`undefined`）、
>   数据库时钟查询**没有返回行**时的**响亮失败**。要触发它们，得让假连接池返回一个
>   "形状不对"的行——那是**为覆盖率造数据**，不是为契约写断言。
> - `project-event-stream.controller.ts` 的分支缺口在**客户端断开的那一支**
>   （`: error` 注释帧已经写不出去）与 `switch` 的兜底分支——断开是**真实网络事件**，
>   用例里用 `res.destroy()` 覆盖了主路径。
> - `agent-event.controller.ts` 的两行是 `occurred_at` **不是字符串**（被"不是
>   ISO-8601"那条用例**提前挡住**了）与**主体缺失**（Guard 已挂 `req.auth`，
>   这一支是防御性的）。
>
> **低于全局门槛的是两处的分支覆盖率**：`postgres-event.repository.ts` 的 **70.96 %**
> 与 `project-event-stream.controller.ts` 的 **72.72 %**（全局门槛 75 %）。
> 这是本表的**已知缺口**，不是通过；按 **ES-42**，本轮**不下调也不上调**任何门槛，
> 只登记实测水位。

```ts
// jest.config.ts（节选）
export default {
  coverageReporters: ["text", "lcov", "json-summary"],
  collectCoverageFrom: [
    "packages/*/src/**/*.ts",
    "apps/*/src/**/*.ts",
    "!packages/protocol/src/generated/**",
    "!apps/*/src/main.ts",
    "!apps/console/**",
    "!**/*.d.ts",
  ],
  coverageThreshold: {
    global: { lines: 80, branches: 75, functions: 70, statements: 80 },
    "./packages/protocol/": { lines: 95, branches: 90, functions: 90, statements: 95 },
    "./packages/adapter-sdk/": { lines: 90, branches: 85, functions: 85, statements: 90 },
    "./packages/orchestration/": { lines: 90, branches: 85, functions: 90, statements: 90 },
    "./packages/db/": { lines: 85, branches: 80, functions: 80, statements: 85 },
    "./packages/tenancy/": { lines: 85, branches: 80, functions: 80, statements: 85 },
    "./apps/adapter-runtime/": { lines: 80, branches: 75, functions: 70, statements: 80 },
  },
};
```

> **规则 ES-40**：`packages/protocol/src/generated/` **不计入**覆盖率统计（代码生成物），但生成脚本本身必须有测试。
>
> **规则 ES-41**：覆盖率下降**不得**通过"给测试文件加 `/* istanbul ignore file */`"绕过。`istanbul ignore` 在 `domain` 层以外的使用必须写明理由。
>
> **规则 ES-42**：覆盖率门槛与 [里程碑](../roadmap/milestones.md) 的 M0/M1 指标一致；调整门槛必须先改里程碑文档，再改本文档与 `jest.config.ts`。
>
> **规则 ES-43**：覆盖率统计**范围**只排除两类文件，且排除项必须写在 `jest.config.ts` 的 `collectCoverageFrom` 里（配置级排除），**禁止**用 `/* istanbul ignore file */` 注释排除（ES-41）：
>
> | 排除项                               | 理由                                                                                                                                                         |
> | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
> | `packages/protocol/src/generated/**` | 代码生成物（ES-03）；生成脚本自身的测试在 `tools/codegen/`（ES-40）                                                                                          |
> | `apps/*/src/main.ts`                 | 进程入口：只有 `listen()` 引导，无可测逻辑；被测逻辑一律放在 `main.ts` **之外**的模块（`app.module.ts` / `server.ts`），入口文件只做装配                     |
> | `apps/console/**`                    | 前端 SPA：由 `tsc --noEmit` + `vite build` 保证类型与构建正确，不纳入 Node 覆盖率统计；前端用例由 **Vitest** 执行（ES-86），**不计入**本表的 Node 覆盖率门槛 |

> **规则 ES-87**：前端覆盖率（`vitest run --coverage`）**暂不设阻塞门槛**——
> 前端当前只有两个页面视图（V-02 / V-03），先有**可执行的行为断言**（CV/VS 规则逐条落到用例），
> 门槛待视图数量与组件库稳定后再定（对齐 ES-42「先改里程碑再改门槛」）。
> 在此之前，前端的正确性由三件事保证：① `tsc --noEmit`（类型）② `vite build`（构建）③ `vitest run`（行为断言）。

### 5.1 测试成本与生产成本的分离

有一类测试**必须**跑生产强度的计算：它守的就是那个强度本身。
但**绝大多数**测试只是借道某个昂贵原语（比如 argon2id）来验证别的东西——
分流表、失败原因码、状态机、路由。

把两者混在一起，代价是**门禁随机变红**：生产强度的一次哈希（`m=64 MiB`）在
**满载机器**上会越过 Jest 默认的 5s 用例门槛，于是失败信息是
`Exceeded timeout of 5000 ms`——一个**与被测行为毫无关系**的红。

规则是**把成本分开，并让两侧都有断言**：

| 谁                     | 用什么成本                               | 由谁断言                                                            |
| ---------------------- | ---------------------------------------- | ------------------------------------------------------------------- |
| **生产实现**           | 生产成本（argon2id `m=65536, t=3, p=1`） | `TC-KEY-MAT-1` 断言编码哈希的**成本参数**，调小即红                 |
| **认证语义类测试**     | 便宜参数夹具（`m=8192, t=2, p=1`）       | `TC-KEY-MAT-5` 断言**生产校验路径能验过便宜夹具**（否则会炸在别处） |
| **成本本身相关的测试** | 生产成本                                 | 该套件**显式放宽自己的超时**（放宽的是**时间**，不是**断言**）      |

> **规则 ES-84**：**禁止**为了让门禁变绿而调小**生产**的密钥学参数或放宽**断言**；
> 正确做法是**让测试用便宜夹具**，并用一条断言把"生产参数不许回退"和
> "便宜夹具必须能被生产校验路径接受"**同时**锁住。
> 便宜夹具放在 `apps/api/test/support/argon2-fixture.ts` 这类**测试专用**位置，
> **不得**被 `src/` 引用（否则就是给生产开了降强度的后门）。

---

## 6. 禁止事项清单

### 6.1 契约与数据

| 编号      | 禁止                                                                             | 原因                                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ES-50** | 禁止在代码中硬编码错误码数字                                                     | 码表是唯一真源，硬编码会绕过 `verify-contracts.py` 的校验                                                                                                       |
| **ES-51** | 禁止新增码位而不改 `docs/contracts/error-codes.yaml`                             | 码段划分是分区契约                                                                                                                                              |
| **ES-52** | 禁止手工编辑 `packages/protocol/src/generated/` 与 `apps/console/src/generated/` | 与真源漂移，CI 会失败                                                                                                                                           |
| **ES-53** | 禁止修改 `docs/contracts/` 真源而不登记 `docs/conflict-ledger.md` 裁决编号       | 单一真源原则（C-01~C-64）                                                                                                                                       |
| **ES-54** | 禁止 `SELECT *`                                                                  | 列变更会静默改变行为                                                                                                                                            |
| **ES-55** | 禁止在循环中执行数据库查询（N+1）                                                | 容量红线（见 [容量测试](./capacity-testing.md)）                                                                                                                |
| **ES-56** | 禁止跨租户 JOIN 不带 `tenant_id` 条件                                            | RLS 兜底不能替代应用层归属校验（C-64）                                                                                                                          |
| **ES-57** | 禁止用"影响行数为 0"推断越权                                                     | PostgreSQL 的 RLS 对不可见行是**静默过滤**而非报错（C-64）                                                                                                      |
| **ES-58** | 禁止修改 `docs/data/database-ddl.sql` 的 ID 前缀 CHECK 而不同步术语表 §7         | 前缀唯一对应一个实体类型（C-61）；由 **ID-1~ID-5 门禁**（`tools/contract-check/check_id_prefixes.py`）机检，DDL / 术语表 §7 / 代码 `ID_PREFIX` 三处必须逐字一致 |

### 6.2 安全与配置

| 编号      | 禁止                                                   | 原因                                                              |
| --------- | ------------------------------------------------------ | ----------------------------------------------------------------- |
| **ES-60** | 禁止把密钥、口令、token 写入代码库、镜像层、CI 日志    | 见 [密钥管理](./secrets-management.md)                            |
| **ES-61** | 禁止在日志、错误包络 `details`、审计事件中输出密钥明文 | 只允许 `key_prefix` 或引用 ID                                     |
| **ES-62** | 禁止直接 `process.env` 读取配置                        | 必须经 `@agentvisor/config` 校验，缺必填项即启动失败              |
| **ES-63** | 禁止应用连接使用超级用户或带 `BYPASSRLS` 的角色        | 超级用户**始终**绕过 RLS，即使 `FORCE ROW LEVEL SECURITY`（C-10） |
| **ES-64** | 禁止在响应中返回凭证明文或哈希                         | 明文仅在创建/轮换响应返回一次（C-14/C-15）                        |
| **ES-65** | 禁止把 Prometheus / Loki 查询端点直接暴露给租户        | 对外只经 `metric_query` 注入租户过滤（C-30）                      |

### 6.3 架构与协作

| 编号      | 禁止                                       | 原因                                                                  |
| --------- | ------------------------------------------ | --------------------------------------------------------------------- |
| **ES-70** | 禁止 `apps/*` 互相 import                  | 保持进程边界                                                          |
| **ES-71** | 禁止 `domain` 层引入框架或 IO              | 领域规则必须可纯函数测试                                              |
| **ES-72** | 禁止在平台内部服务调用中使用智能体契约     | 平台本身不是智能体（ADR-0014 / C-59）                                 |
| **ES-73** | 禁止平台自行实现编排调度器                 | 平台只做 DSL 定义/校验 + 执行态展示，执行由 Temporal 承载（ADR-0004） |
| **ES-74** | 禁止绕过 outbox 直接向消息总线发布业务事件 | 保证 at-least-once 与可重放（C-58）                                   |
| **ES-75** | 禁止消费端不做幂等                         | 事件投递语义是 at-least-once                                          |
| **ES-76** | 禁止让智能体把日志/指标 POST 给平台        | 上报走直连，平台只查询（C-57）                                        |
| **ES-77** | 禁止整文件 `eslint-disable`                | 豁免必须可追溯                                                        |
| **ES-78** | 禁止直接向 `main` 推送                     | 保护分支 + PR + 门禁                                                  |

---

## 7. 代码评审要点

评审人按下列清单核对，**任一项不通过即打回**：

1. **契约一致性**：是否引入了真源中不存在的错误码、路径、枚举值、ID 前缀。
2. **租户安全**：是否所有数据访问都经 `ctx: RequestContext`；是否有跨租户写入路径。
3. **幂等性**：写接口是否处理 `Idempotency-Key`；重试路径是否幂等。
4. **契约方向**：智能体侧是否返回了统一包络；Adapter 是否完成了 `HTTP 200 + 非 0 code` 的归一化（ADR-0008 / C-53）。
5. **可观测性**：是否产生 span / 日志并携带 `trace_id`；新增指标是否落在指标目录闭集内。
6. **测试充分性**：新增分支是否被覆盖；契约变更是否补了契约测试。
7. **兼容性**：是否破坏数据库兼容规则（见 [发布与灰度](./release-rollout.md)）。

> **规则 ES-80**：契约变更类 PR（改动 `docs/contracts/`、`docs/data/`、`packages/protocol`）必须由**平台负责人**评审；安全相关改动（凭证、鉴权、密钥）必须由**安全负责人**会签。
