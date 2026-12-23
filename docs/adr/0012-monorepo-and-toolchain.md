# ADR-0012：采用单仓多包 Monorepo 与统一工具链

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：ADR-0002、ADR-0008、ADR-0013、**C-66**（目录结构裁决，见 [冲突裁决台账](../conflict-ledger.md)）、[术语表](../glossary.md)、[错误码唯一真源](../contracts/error-codes.yaml)、[契约同步脚本](../contracts/sync-openapi-schemas.py)、[契约校验器](../contracts/verify-contracts.py)、[工程规范 §1（目录结构唯一真源）](../engineering/engineering-standards.md)、[部署拓扑 §1（运行时组件清单）](../engineering/deployment-topology.md)、[工程结构与 SDK 规范（归档）](../_archive/info.md)、[落地建议（归档）](../_archive/luodijianyi.md)

## 背景

AgentVisor 的产品形态决定了它必须同时产出**多种语言的制品**：一个 Web 控制台、一个平台后端、若干个 Adapter，以及给智能体团队用的 SDK。旧文档已经明确了这一点：

- `docs/_archive/info.md` §21.1 给出的目标目录包含 `packages/sdk-python/`、`packages/sdk-java/`、`packages/sdk-ts/` 三个 SDK 包、`packages/protocol/` 契约包、`services/` 六个后端服务、`adapters/` 五类适配器、`apps/` 两个前端应用。
- `docs/contracts/error-codes.yaml` 的文件头进一步坐实了这一点，它列出了三份**生成物**的目标路径：
  - `packages/protocol/src/generated/error-codes.ts`（由 `scripts/codegen/error-codes.ts` 生成）
  - `packages/sdk-python/visor_sdk/generated/error_codes.py`
  - `packages/sdk-java/.../ErrorCode.java`

也就是说：**同一份错误码真源要同时喂给 TypeScript、Python、Java 三条语言线**。这三条线的产物形态、构建工具、测试框架完全不同，但它们的内容必须永远一致——一个 `const` 改名或一个码位新增，三条线必须同步生效。

同期还发生了另一件事：**契约本身从"散落各文档"收敛成了"独立真源文件 + 镜像"**。C-62 裁决的根因是 `openapi.yaml` 引用外部 schema URL 导致**无法离线校验**（`openapi-spec-validator` 解析不了指向外部文件/URL 的 `$ref`），因此改用四件套：

| 组成     | 具体落点                                                                                            |
| -------- | --------------------------------------------------------------------------------------------------- |
| 真源     | `docs/contracts/agent-manifest.schema.json`、`docs/contracts/orchestration.schema.json`             |
| 镜像     | `openapi.yaml` 中 `# >>> BEGIN GENERATED: schemas >>>` 到 `# >>> END GENERATED: schemas <<<` 的区间 |
| 同步     | `docs/contracts/sync-openapi-schemas.py`（幂等；用 `yaml.safe_dump` 生成镜像块）                    |
| 漂移校验 | `docs/contracts/verify-contracts.py` 的 V5 项（逐字段比对镜像与真源）                               |

`verify-contracts.py` 已经在 CI 门禁里校验 5 组不变量：V1 码表唯一性、V2 `code → HTTP` 是函数、V3 OpenAPI 与码表双向交叉引用、V4 Schema 的 `x-platform-rules.error_code` 合法、V5 真源镜像无漂移；另有可选的 V6 Manifest 样例语料校验。

**这套机制目前全部用 Python 实现**（`sync-openapi-schemas.py` 依赖 `pyyaml`，`verify-contracts.py` 依赖 `pyyaml` 与可选的 `jsonschema`），与后端、前端用什么语言完全无关。这一点很重要：契约校验链**不属于**任何一个应用包的工具链，它是仓库级门禁。

前端一侧的工具链在 `docs/_archive/keshihua.md` §2 已经定得相当细：Vite 构建、React Router v6、TanStack Query、Zustand、Ant Design 5、TanStack Table、ECharts、AntV G6、AntV X6 / React Flow、Formily、Monaco Editor、WebSocket、dagre / elkjs，测试用 Vitest + Playwright。关键的一条是：**API 类型由 `openapi-typescript` / `orval` 从 OpenAPI 生成**，不手写。

`docs/_archive/luodijianyi.md` 阶段 0 的交付物里把"仓库结构、CI、代码规范、分支策略"列为工程准备的产出，同时把"规范先行 / 规范冻结"排在第一阶段、"SDK 先行"列为关键策略。`docs/_archive/info.md` §22.3 要求"平台与每个 Adapter 之间跑契约测试"。

**现状核对**（撰写于本轮文档重构期间）：当时仓库根目录下只有 `doc/` 与 `docs/` 两个目录（`doc/` 已于 2026-12-13 按 [OI-04](../open-issues.md) 裁决归档至 `docs/_archive/` 并删除，见 [ADR-0015](./0015-single-copy-archived-originals.md)），既没有 `packages/`，也没有 `scripts/`，更没有任何包管理器配置文件（`pnpm-workspace.yaml` / `package.json` / `tsconfig.base.json` 均不存在）。已存在的只有 `docs/contracts/` 下的 5 个契约产物与 2 个 Python 脚本、`docs/data/` 下的 DDL 与冒烟测试。

因此本 ADR 规定的是**目标态布局与落地顺序**，不是描述现状。这一点必须写清楚，否则会被误读成"仓库已经是 monorepo 了"。

## 决策

我们采用**单仓多包 monorepo**（pnpm workspace），并把"契约单一真源"从一条纪律变成一条**物理约束**。

### 1. 仓库布局

> **修订（2026-12-14，依据 C-66）**：本节原先直接抄录归档旧稿 `docs/_archive/info.md` §21.1 的目录（`apps/` + `services/` + `adapters/` + `scripts/`），与 [工程规范 §1](../engineering/engineering-standards.md) 的布局（`apps/` + `packages/` + `tools/` + `deploy/`）冲突，两份文档都自称真源。**该目录清单已作废**——仓库目录结构的唯一真源是 [工程规范 §1](../engineering/engineering-standards.md)，本 ADR 只保留"单仓多包 + pnpm workspace + `packages/protocol` 是依赖根"这三条**决策**。作废理由见本文末尾《修订记录》。

按 [工程规范 §1](../engineering/engineering-standards.md) 落地，根目录包含：

```
apps/            api / orchestrator-service / adapter-runtime / worker-outbox /
                 worker-task / metric-query / console / agent-demo
                 （每个子目录 = 一个可部署进程，ES-01）
packages/        protocol / sdk-typescript / sdk-python / sdk-java / adapter-sdk /
                 config / logger / telemetry / db / tenancy / test-utils
                 （每个子目录 = 一个发布单元，ES-02）
tools/           codegen/（error-codes.ts 等代码生成脚本）/ contract-check/ / k6/
docs/            契约与数据定义（真源所在地）
deploy/          compose/ / k8s/ / helm/
```

补充两条本 ADR 固化的约定：

- `docs/` 下的契约文件是**仓库的一等公民**，不是文档附属物。它与 `packages/protocol` 同级受保护，任何改动都要走 ADR-0002 的冻结流程。
- 代码生成脚本统一放 `tools/codegen/`，与 `packages/*/src/generated/` 一一对应（工具目录名以 [工程规范 §1](../engineering/engineering-standards.md) 为准——`tools/contract-check/` 已存在且是 CI 的调用入口）。

### 2. 单仓是"单一真源"的物理保障

- **一次修改，全语言同步**：改 `docs/contracts/error-codes.yaml` 的一个码 → 跑 `tools/codegen/error-codes.ts` → TS / Python / Java 三份 `generated/error_codes.*` 同时更新。在多仓方案下，"改契约"要跨 N 个仓库发 N 个 PR，**必然出现某个仓库漏改**，而漏改的直接后果是同一码位在两种语言里含义不同——这正是 C-01 / C-02 那类"同一码位双重语义"冲突的温床。
- **一次 CI 跑完全部门禁**：`verify-contracts.py` 与 `sync-openapi-schemas.py --check` 是仓库级作业，与具体包无关，多仓方案下这些检查要么不进任何仓库的 CI（形同虚设），要么要在每个仓库里复制一份脚本（副本必然漂移）。

### 3. 生成物纪律

- 所有由真源生成的文件一律放在包的 `generated/` 子目录下（`packages/protocol/src/generated/`、`packages/sdk-python/visor_sdk/generated/`、`packages/sdk-java/.../generated/`）。
- `generated/` 目录下的文件**禁止手写**，也不接受人工格式化。代码评审中对 `generated/` 的 diff 一律直接接受，只评审真源的 diff。
- 真源 → 生成物的映射必须一一对应且可枚举：`error-codes.yaml` → 三份 `error_codes.*`；`agent-manifest.schema.json` + `orchestration.schema.json` → `openapi.yaml` 的内嵌镜像区；`openapi.yaml` → 前端的 `openapi-typescript` / `orval` 类型。

### 4. 包依赖方向

- `packages/protocol` 是**所有包的依赖根**：它承载 Manifest / Envelope / ErrorCode / Schema 的类型与常量，`services/*`、`adapters/*`、`packages/sdk-*` 都可以依赖它。
- **反向依赖被禁止**：`packages/*` 不得依赖 `services/*` 或 `apps/*`。`packages/protocol` 必须是纯类型 + 常量包，不含任何数据库、HTTP 框架或运行时依赖。
- `services/*` 之间**不直接互相 import**，跨服务调用走内部 API（`internalToken` 认证主体，见 ADR-0006），这样 ADR-0014 要求的"平台内部服务调用走内部 API，不走 Agent 契约"在包结构上也有对应。
- `apps/web-console` 只依赖 `packages/protocol` 生成的类型与 `openapi.yaml` 生成的 API 类型，不依赖任何 `services/*` 源码。

### 5. 工具链

| 范畴         | 选型                                                                                                                                                     | 依据                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 包管理       | pnpm workspace                                                                                                                                           | 单一 lockfile、workspace 协议、磁盘高效的 store                                  |
| 语言         | TypeScript（`apps/*`、`services/*`、`packages/protocol`、`packages/sdk-ts`、`adapters/*`）、Python（`packages/sdk-python`）、Java（`packages/sdk-java`） | `docs/_archive/info.md` §21.1 与错误码生成物路径                                 |
| 构建         | Vite（前端）                                                                                                                                             | `docs/_archive/keshihua.md` §2                                                   |
| API 类型生成 | `openapi-typescript` / `orval`                                                                                                                           | `docs/_archive/keshihua.md` §2「API 类型由 OpenAPI 生成」                        |
| 前端测试     | Vitest + Playwright                                                                                                                                      | `docs/_archive/keshihua.md` §2                                                   |
| 契约工具链   | Python 3（`pyyaml`、`jsonschema`）                                                                                                                       | `docs/contracts/sync-openapi-schemas.py`、`docs/contracts/verify-contracts.py`   |
| 代码生成     | TypeScript 脚本（`tools/codegen/`）                                                                                                                      | `docs/contracts/error-codes.yaml` 头部「由 `tools/codegen/error-codes.ts` 生成」 |

**Python 不进入 Node 工具链**：`docs/contracts/` 下的两个脚本保持独立，不塞进 pnpm workspace 的构建生命周期。但它们**共用同一个 CI 作业**：契约校验作业同时跑 Python 脚本与 Node 侧的类型生成检查，任一失败即整个 PR 失败。

### 6. CI 门禁顺序

顺序不可颠倒，因为后面的检查依赖前面的产物正确：

1. **契约漂移校验**：`python docs/contracts/sync-openapi-schemas.py --check`（镜像与真源一致）+ `python docs/contracts/verify-contracts.py`（V1~V5 全过，样例语料启用时加 V6）。
2. **代码生成一致**：跑 `tools/codegen/error-codes.ts` 后 `git diff --exit-code`，确保 `packages/*/generated/` 与真源一致——这一条等价于对生成物做漂移检测。
3. **类型与构建**：`packages/protocol` → `services/*` → `adapters/*` → `apps/*` 按依赖方向构建，任何一步的类型错误都在此处暴露。
4. **单元测试**（Vitest）。
5. **契约测试**：平台与每个 Adapter 之间的契约测试（`docs/_archive/info.md` §22.3），以及 SDK 侧的包络编解码往返测试。

### 7. 尚未落地的部分

本 ADR 撰写时，仓库根目录**没有** `packages/`、`tools/codegen/`、`apps/`，也没有 `pnpm-workspace.yaml`、`package.json`、CI 配置。这些是本 ADR 的**交付物**，按第 8 节的顺序落地。（**2026-12-14 更新**：`pnpm-workspace.yaml` / 根 `package.json` / `packages/protocol` / `tools/codegen/` / `apps/api` 已在开发第 0 步落地，见《修订记录》。）

### 8. 分支与提交策略

`docs/_archive/luodijianyi.md` 阶段 0 把"仓库结构、CI、代码规范、分支策略"并列为工程准备的交付物，本 ADR 把其中的"分支策略"一并固化：

- **契约与实现同 PR**：任何触及真源（`docs/contracts/` 下的码表、Schema、OpenAPI）的提交，**必须**在同一个 PR 里包含由它生成的全部产物与受影响的实现改动。不允许"先提契约 PR，再补实现 PR"——那正是契约与实现漂移的起点。
- **契约破坏性变更走 ADR**：变更错误码语义、删除码位、修改 `x-platform-rules` 指向的码，都必须先改 ADR（见 ADR-0002 的冻结流程），再改契约产物，最后改实现。
- **分支粒度对应交付物**：分支按"一个可交付单元"划分（如"错误码码生成流水线"、"指标白名单接入"），避免长期存在的大分支。
- **生成物 diff 不单独成 PR**：产物必须随真源一起出现在同一个 PR 的 diff 中（评审时对 `generated/` 的 diff 直接接受），不允许出现"只更新生成物"的提交。

## 备选方案

### 方案 A：单仓多包 monorepo（pnpm workspace）

- **优点**：
  - 契约真源与它的所有消费者物理同仓，"改契约"是一次原子提交，不存在"某个 SDK 包漏改"的窗口。
  - 仓库级 CI 门禁可以一次跑完 V1~V5 契约不变量 + 生成物漂移 + 跨包类型检查 + Adapter 契约测试。
  - 跨包重构（例如错误码常量改名涉及 protocol / sdk-ts / services 三处）是一次提交就能完成的事，在多仓方案里需要跨仓库协调发布顺序。
  - 单一 lockfile 消除了"同一依赖在不同包解析到不同版本"导致的类型不一致（这类问题在 TypeScript 项目中表现为 mysterious type error，极难排查）。
  - 契约文档（`docs/`）与实现同仓，评审契约变更时可以在同一个 PR 里看到实现影响面。
- **缺点**：
  - 仓库体积随包数量增长；CI 需要靠缓存与按变更范围跳过来控制时长。
  - 包边界靠约定而非物理隔离，理论上可能出现循环依赖，需要靠 lint 规则（如 `import/no-cycle` 与依赖方向规则）兜住。
  - 所有包的依赖安装耦合在一起，某个包引入一个有漏洞的依赖会污染整个仓库的告警面。
  - 单一 lockfile 意味着一个包想升级某个依赖时，可能连带影响其他包，需要有意识地做升级 PR。
- **否决原因**：不否决——这是本 ADR 的选定方案。

### 方案 B：多仓（每个包独立 repository）

- **优点**：
  - 物理隔离最强，一个包的依赖升级不会波及其他包。
  - 每个包可以独立发版、独立配置 CI 与权限。
  - 包体积小，clone 与本地构建都快。
- **缺点**：
  - **直接违背 C-62 的教训**。C-62 的根因正是"openapi.yaml 引用外部 schema URL 导致无法离线校验"——外部引用在多仓方案里会变成"跨仓库引用"，离线校验彻底无望。
  - 契约真源放哪个仓库都会引发"其他仓库要不要拉一份副本"的争论，副本就是漂移的起点。C-62 已经用"真源 + 镜像 + 同步 + 漂移校验"四件套解决了单仓内的这个问题，多仓只会让四件套变成 N 份。
  - 跨包改动（改码表 → 重新生成 TS/Python/Java 三份产物 → 更新前端 API 类型 → 跑跨包契约测试）需要多个 PR 和多次 CI，失败面与等待时间都被放大。
  - 版本对齐要靠人工维护：多仓 monorepo 里最常见的事故就是"某个 SDK 落后于平台两个版本"，而 SDK 落后直接导致智能体侧包络解析失败。
  - 文档与实现分离后，`docs/` 里的契约与某个服务仓库里的实现会逐渐漂移，而"同一事实只在一个地方定义"这条原则在多仓里没有物理保障。
  - 私有化交付要求平台与 SDK 成对发布，多仓下"成对发布"要靠跨仓库的发布编排保证，任何一次编排失败都会产生"平台已升级、SDK 未升级"的窗口。
  - 多仓下"某次提交改了契约"这件事本身需要跨仓库查询才能还原，审计与回溯成本随仓库数增长。
  - 权限与审计：跨仓库的审计要聚合多套 CI 日志，追溯"某个码位是哪次提交改的"需要跨仓库检索。
- **否决原因**：多仓把"契约一致性"从工程问题降级为纪律问题，而本项目已经因为纪律问题吃过 61 处冲突的亏。

### 方案 C：单一大仓，不分包，只靠目录约定

- **优点**：
  - 结构最简单，构建工具最少。
  - 没有包边界，也就没有依赖方向问题与循环依赖问题。
- **缺点**：
  - **无法表达"契约类型包"这一必要抽象**。`packages/protocol` 的存在意义是：Python SDK 与 Java SDK 之外的 TS 侧（后端服务、Adapter、前端）都需要同一份类型与常量，而它们不应该从 `services/` 里 import。
  - `packages/sdk-python`、`packages/sdk-java` 与后端服务的**发布节奏不同**：SDK 需要独立发版给外部用户，后端不需要。没有包边界就没有独立的版本号与发版流程。
  - `packages/protocol` 的"纯类型 + 零运行时依赖"约束无处表达。分包时这条约束是天然成立的（一个包只能依赖自己声明的依赖），不分包时只能靠 code review 人工把关。
  - `generated/` 目录纪律与"禁止手写"的保护无法在目录约定层面落实——没有包边界，就没有"这个包的 `generated/` 是只读产物"的规则载体。
  - `docs/_archive/info.md` §21.1 的目录结构本来就是按包组织的；放弃分包等于放弃已归档的设计。
- **否决原因**：省下的结构成本远大于收益：把可复用、可独立发版、需强约束的三类制品（protocol / sdk-* / 服务）混在一棵树里，只会让依赖方向靠自觉维持。

## 影响与后果

### 正面

- **契约一致性从纪律变成机制**：改 `error-codes.yaml` → 一次提交 → 三种语言的产物同步更新。跨语言不一致这个失败模式被物理消除。
- **契约门禁有了确定的宿主**：`verify-contracts.py` 的 V1~V5 是仓库级作业，CI 必过；C-62 裁决的四件套在单仓内闭合。
- **契约变更的影响面在 PR 里直接可见**：改一个码位时，同一个 PR 的 diff 会同时显示码表、TS/Python/Java 三份产物、OpenAPI 引用与受影响的实现，评审者不必跨仓库拼图。
- **多语言 SDK 的发布有统一出口**：SDK 的版本、变更日志、兼容性说明与协议包同仓，SDK 落后于平台的问题在 PR 阶段就能发现。
- **前端类型零手写**：`openapi-typescript` / `orval` 从 `openapi.yaml` 生成，前后端字段不一致会在编译期暴露，而不是在运行时。
- **契约测试有地方可放**：平台与每个 Adapter 之间的契约测试（`docs/_archive/info.md` §22.3）在同仓内可以共享测试夹具与样例语料。
- **依赖方向可被机器检查**：`packages/protocol` 不依赖任何运行时框架这条约束，可以用 lint 规则表达为 CI 必过项。
- **Adapter 契约测试有固定落点**：`adapters/*` 在单仓内可与 `services/runtime-proxy` 共享同一套请求/响应夹具，Adapter 与平台的契约一致性由 CI 保证，而不是靠发布流程约定。

### 负面 / 代价

- **仓库体积与 CI 时长增长**：包越多，依赖安装与全量构建越慢。必须用变更范围检测 + 缓存来控制，否则契约 PR 会被 CI 拖慢。
- **单一 lockfile 的耦合**：一次依赖升级可能影响多个包，需要养成分批升级 PR 的习惯。
- **跨语言代码生成器的维护成本**：TypeScript 写的生成器要同时吐出 TS / Python / Java 三种形态（三份 `error_codes.*`），模板与格式化规则各语言不同，是仓库里最容易腐化的一块代码。
- **Python 与 Node 双工具链共存**：契约脚本是 Python、代码生成是 TypeScript，本地开发需要两套环境。缓解办法是把两者都放进同一个 CI 作业（同一阶段失败），不让它们成为两条独立的流水线。
- **包边界的纪律成本**：依赖方向、禁止循环依赖、`generated/` 只读，这三条规则都需要工具或评审保障，前期要投入配置成本。
- **Python SDK 与 Java SDK 的发布仍是人工动作**：即使在单仓里，外部用户拉取 SDK 的方式（包管理器 / Maven / PyPI）各不相同，把内部改动同步到各分发渠道这一步无法自动化。
- **"目标态尚未落地"的落差**：本 ADR 描述的布局目前一条都还没实现，评审者容易误以为已经具备。
- **CI 门禁链较长**：契约校验 → 生成 → 构建 → 单测 → 契约测试共五步串行，任一步变慢都会体现在 PR 时长上；需要用缓存与变更范围检测压住。

### 后续需要做的

1. **在仓库根初始化 pnpm workspace**：新建 `pnpm-workspace.yaml`（覆盖 `apps/*`、`packages/*`）、根 `package.json`（`private: true`）、`tsconfig.base.json`（供各 TS 包 `extends`），并加 `.gitignore` 忽略 `node_modules/` 与构建产物目录。这是本 ADR 的第一个落地动作。（**2026-12-14 已落地**）
2. **落地第一条生成流水线**：创建 `packages/protocol/` 包（`src/generated/` + `src/index.ts`）与 `tools/codegen/error-codes.ts`，输入 `docs/contracts/error-codes.yaml`，输出 `packages/protocol/src/generated/error-codes.ts`、`packages/sdk-python/visor_sdk/generated/error_codes.py`、`packages/sdk-java/.../ErrorCode.java` 三份产物，产物内统一带 "由 scripts/codegen/error-codes.ts 生成，勿手工编辑" 头注释。
3. **把契约校验接入 CI 必过作业**：新增一个 CI 作业，同时执行 `python docs/contracts/sync-openapi-schemas.py --check` 与 `python docs/contracts/verify-contracts.py`（启用 `--samples` 时样例目录需已存在，否则 V6 会因目录缺失而失败——样例目录尚未产出，需先补齐或暂时不传 `--samples`）。
4. **给生成物加漂移检测**：CI 中在跑完 `scripts/codegen/error-codes.ts` 后执行 `git diff --exit-code -- packages/*/src/generated/ packages/sdk-python/visor_sdk/generated/`，有差异即失败。
5. **建立依赖方向 lint**：配置 ESLint 的 `import/no-cycle` 与自定义规则，限制 `packages/*` 不得 import `services/*`、`apps/*`，把"决策 4"从约定变成 CI 门禁。
6. **写明生成物与真源的对应表**：在 `docs/adr/README.md`（本批 ADR 的索引，由架构组维护）之外的实现文档中列出"真源文件 → 生成物路径 → 生成命令"的完整清单，至少覆盖 `error-codes.yaml`、`agent-manifest.schema.json`、`orchestration.schema.json`、`openapi.yaml` 四条链路。
7. **补齐缺失目录骨架**：按 [工程规范 §1](../engineering/engineering-standards.md) 的目录清单，在 `apps/` 与 `packages/` 下建立空包（各含 `package.json` 与一个 `src/index.ts`），先让 workspace 能安装与构建，再逐包填充实现。（**2026-12-14 已落地**：8 个 `apps/*` + 11 个 `packages/*` 骨架）
8. **固化提交规范与分支策略**：在仓库根新增 `CONTRIBUTING.md`（该文件尚未产出），写明"契约与实现同 PR"、"破坏性变更先改 ADR"、"生成物 diff 直接接受"三条规则，并给出分支命名约定；CI 增加一条检查：若 PR diff 命中 `docs/contracts/` 下的真源文件，则必须同时命中对应的 `generated/` 目录，否则失败。
9. **为跨语言代码生成器补单测**：为 `tools/codegen/error-codes.ts` 写"同一份 `error-codes.yaml` 生成的三份产物中的码集合与真源完全一致"的断言（三份产物各解析出 code 列表做集合比较），避免生成器自身腐化后无人察觉。

---

## 修订记录

### 修订 1（2026-12-14）：目录结构以工程规范 §1 为准，C-66

**修正了哪一条**：§1「仓库布局」的目录清单（`apps/` + `services/` + `adapters/` + `scripts/`）、§1 补充约定中的"生成脚本放 `scripts/codegen/`"、§5 工具链表的"代码生成"行、§6 门禁顺序第 2 步的脚本路径、§7「尚未落地的部分」的目录枚举、§8 后续需要做的第 1 / 2 / 7 / 9 项。

**依据哪个 C-xx 编号**：**C-66**（见 [冲突裁决台账](../conflict-ledger.md) §4）。

**为什么必须改**：本 ADR 与 [工程规范 §1](../engineering/engineering-standards.md) 对"仓库目录结构"给出了**两套互不相容**的答案，且两份文档都自称唯一真源——ADR-0012 是 Accepted 决策，工程规范 §1 开头写着"本文档是仓库目录结构……的唯一真源"。冲突在开发第 0 步（初始化 monorepo）被触发：照 ADR-0012 建出来的目录树，与照工程规范建的目录树**进程划分不同**（`services/` 6 个 vs `apps/` 8 个）、**工具目录名不同**（`scripts/` vs `tools/`）、**SDK 包名不同**（`sdk-ts` vs `sdk-typescript`）。任选其一开工，另一份立刻成为永久性漂移源。

**作废 ADR-0012 目录清单的五条理由**：

1. **来源是归档旧稿**。ADR-0012 §1 原文写的是"按 `docs/_archive/info.md` §21.1 的目录结构落地"。归档说明的规则 AR-01 / AR-02 明确规定"归档文档不作为任何裁决的依据"——一份已 Accepted 的 ADR 把自己的目录清单锚定在归档稿上，这个锚点本身就不成立。
2. **进程划分已被后续裁决实质推翻**。ADR-0012 的 `services/` 划分预设平台自带调度器与 6 个后端服务；但 ADR-0004 裁决"编排由 Temporal 承载，平台不自研调度器"（`services/orchestrator` 的调度职责消失）、ADR-0010 裁决"outbox + at-least-once"（`worker-outbox` 成为独立进程，取代通用的 observability/alerting 服务划分）、C-30 裁决"`metric_query` 强制注入租户过滤"且部署拓扑明确它"**不作为独立 Deployment**，与 api 共用认证与租户上下文"。这些裁决都是在 ADR-0012 之后做出的，旧划分没有跟着回改。
3. **运行时组件清单是更硬的证据**。[部署拓扑 §1](../engineering/deployment-topology.md) 给出的组件清单（`agentvisor-api` 含 metric_query 模块、4 类 worker、`worker-cleanup` CronJob、`orchestration-worker`、`adapter-runtime`、`console`、`agent-demo`）与 [工程规范 §1](../engineering/engineering-standards.md) 的 `apps/` 列表**逐项对应**，且这张表被 `check_resource_model.py` 按副本数、CPU/内存、ResourceQuota、HPA 满配包络**机检**（RM-1 ~ RM-7）。部署清单与代码目录必须同源——工程规范满足这一点，ADR-0012 的旧划分不满足。
4. **工程规范补齐了 ADR-0012 布局缺失的必需包**。ADR-0012 §4 的依赖方向规则与本项目自己的强制点——ES-62（禁止 `process.env` 直读，必须经 `@agentvisor/config`）、ES-63（应用角色 `NOSUPERUSER NOBYPASSRLS`，RLS 的 `SET LOCAL` 边界）、ES-13（`db` 与 `tenancy` 的单向依赖）——在 ADR-0012 的目录里**没有承载包**。工程规范的 `config` / `logger` / `telemetry` / `db` / `tenancy` / `adapter-sdk` / `test-utils` 正是这些强制点的落点。
5. **工具目录名以已存在的事实为准**。`tools/contract-check/` 已经是 4 个门禁脚本的所在地、也是 CI 与 `run_all_gates.sh` 的调用入口；为迁就 ADR-0012 而把它改成 `scripts/contract-check/`，等于让门禁入口与生成器目录分家。

**本 ADR 的核心决策不受影响**：「单仓多包 monorepo + pnpm workspace」「`packages/protocol` 是所有包的依赖根且是纯类型 + 零运行时依赖」「生成物一律落在 `generated/` 且禁止手写」「真源 → 生成物 → 漂移校验」「契约与实现同 PR」「CI 门禁顺序：契约漂移 → 生成一致 → 类型与构建 → 单测 → 契约测试」——**全部继续有效**。被作废的只是 §1 那张**目录清单**，以及它对 `services/` `adapters/` `scripts/` 三个目录名的具体指定。

**对「决策」与「备选方案」的实质内容有无改动**：**无**。本修订不改变"为什么选 monorepo 而不选多仓 / 不选单一大仓"，不改变方案 A / B / C 的优劣与否决理由，也不新增备选方案。目录清单在本 ADR 中只是"决策 1：仓库布局"下的**执行细节**，其依据（进程划分）已由后续裁决改写，按 [ADR-0002](./0002-contract-freeze-and-single-source-of-truth.md) 的"发现旧 ADR 与事实不符（写错了）→ 修正文字并追加修订记录"处理，不得静默修改。

**落地状态**：C-66 已登记于 [冲突裁决台账](../conflict-ledger.md) §4；本 ADR §1 已改为引用 [工程规范 §1](../engineering/engineering-standards.md)；monorepo 骨架已于 2026-12-14 按工程规范布局创建。
