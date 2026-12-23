# ADR-0001：后端采用 NestJS / TypeScript

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：[ADR-0002](./0002-contract-freeze-and-single-source-of-truth.md)、[ADR-0007](./0007-dual-contract-mode-native-and-adapted.md)、[ADR-0009](./0009-multi-tenant-rls-isolation.md)、ADR-0012、ADR-0013、[冲突裁决台账](../conflict-ledger.md)、[术语表](../glossary.md)

## 背景

AgentVisor 的后端要在契约冻结之后动工，但"后端语言"这一项在旧文档里始终是一个**未决的双选项**，而它一旦选错，返工成本分布在整个仓库：

- `docs/_archive/keshihua.md` §3「后端可视化配套」把 BFF 聚合层与 WebSocket 网关都写成"**NestJS**（与前端同 TS）**或** Go"，两处都没有给出裁决依据。
- `docs/_archive/luodijianyi.md` 的「关键决策点」表把这一项列为**阶段 0** 的决策点，附的判断依据是"团队 TS 强 → NestJS；要高并发 → Go"——这是排期经验，不是架构论证。
- 同一份文档的阶段 1 又写明"用第 5 节的 FastAPI 骨架"做 `api_agent` Demo，说明 **Python 是智能体侧的主流选型**，而不是平台侧；这两件事在旧文档里被并列陈述，容易被误读为"平台也可以用 Python"。
- `docs/_archive/keshihua.md` §3 还把「事件总线」写成"Kafka / NATS / Redis Stream"三种并列选项，与后端语言无关但同属阶段 0–3 的未决项；本 ADR 只关闭语言这一项，事件总线由 ADR-0010 关闭。

语言选型之所以必须在此刻关闭，是因为 `docs/_archive/luodijianyi.md` 把"规范冻结"列为 M0 里程碑、"打通最小闭环"列为 M1 里程碑，而后端语言决定了**协议层（`packages/protocol`）用什么语言写**、**SDK 用什么语言与它共享类型**、**契约门禁脚本用什么语言与它协同**。晚一个阶段决定，就要么多维护一份跨语言协议层，要么让门禁与被门禁系统同语言而失去独立性。

### 契约已经冻结，门禁已经存在

AgentVisor 的契约层已经被固化到 `docs/contracts/` 下，且带有一整套机器可校验的门禁：

| 契约产物      | 真源文件                                    | 门禁项                              |
| ------------- | ------------------------------------------- | ----------------------------------- |
| 错误码表      | `docs/contracts/error-codes.yaml`           | V1 码表唯一性 / V2 code→HTTP 是函数 |
| Manifest 规范 | `docs/contracts/agent-manifest.schema.json` | V4 规则码合法 / V5 真源镜像无漂移   |
| 编排 DSL      | `docs/contracts/orchestration.schema.json`  | V4 规则码合法 / V5 真源镜像无漂移   |
| 平台 API      | `docs/contracts/openapi.yaml`               | V3 双向交叉引用 / V5 镜像一致       |

`docs/contracts/error-codes.yaml` 的文件头明确写出三份**代码生成目标**：

- `packages/protocol/src/generated/error-codes.ts`（由 `scripts/codegen/error-codes.ts` 生成）
- `packages/sdk-python/visor_sdk/generated/error_codes.py`
- `packages/sdk-java/.../ErrorCode.java`

也就是说，同一份错误码真源要分发到 **TypeScript / Python / Java** 三种语言里，其中 TypeScript 侧被命名为 `packages/protocol`——一个**跨语言共享的协议层**。语言选型必须回答的核心问题因此可以精确表述为：

> 平台后端用什么语言消费这份协议层，才能让"契约 → 类型 → 实现"这条链最短、且**不引入第二份需要人工同步的副本**？

配套事实同样重要：`docs/contracts/sync-openapi-schemas.py` 与 `docs/contracts/verify-contracts.py` 都是 **Python** 脚本。它们的职责分别是把独立 JSON Schema 真源同步进 `openapi.yaml` 的生成区，以及在 CI 中比对真源与镜像是否逐字段一致。这意味着**契约门禁链本身是一个独立于平台后端的 Python 工具链**——这正是"选 TS 不会让契约失去独立校验"的前提：门禁不需要与被门禁系统同语言。

### 平台侧的负载画像

判断"Go 的并发优势是否构成决定性因素"的前提，是看清平台到底在做什么。从 `docs/contracts/openapi.yaml` 的 path 定义可以逐条推出平台侧的实际动作：

| 端点                                                             | 平台侧实际动作                                                               | 负载性质           |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------ |
| `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`        | 按 `weight` 归一化加权随机选中 enabled 部署并转发；命中项记入 `call_records` | IO 转发 + 契约校验 |
| `POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream` | 转发 SSE 流并回吐 `start/delta/ping/error/end` 事件                          | 长连接 IO 转发     |
| `POST /v1/agents/{agent_id}/heartbeat`                           | 周期接收心跳上报，返回 `next_heartbeat_in_sec`                               | 周期性小包         |
| `POST /v1/agents/{agent_id}/status`                              | 接收智能体主动状态上报                                                       | 周期性小包         |
| `POST /v1/projects/{project_id}/agents/register`                 | 校验 Manifest + 探测 `runtime.health_path` + 落库 + 生成凭证                 | 计算密集但频率极低 |
| `POST /v1/projects/{project_id}/agents/validate`                 | 仅校验不落库（`dry_run`）                                                    | 计算密集但频率极低 |
| `POST /v1/projects/{project_id}/agents/{agent_id}/debug`         | 绕过 SLA 统计的调试调用                                                      | 低频               |
| `GET /v1/projects/{project_id}/agents/{agent_id}/metrics`        | 走平台 `metric_query` 服务代理查询                                           | 查询代理           |
| `GET /v1/projects/{project_id}/events/stream`                    | 推送 `RealtimeEvent`                                                         | 长连接 IO 转发     |

关键判据来自 Manifest 自述与错误码的组合：Manifest 的 `resources.max_concurrency`（1..10000）与 `resources.capability_max_concurrency` 描述的是**智能体自己**能扛的并发；平台侧的越限判定由 `30006 AGENT_OVERLOADED`（HTTP 503）承担，`30001 AGENT_OFFLINE`（HTTP 503）承担离线拦截。**平台不是"自己扛住全部 QPS 计算"的服务，而是"决定谁能被调用、并把调用正确转发出去"的服务**。当并发上限由被管方声明、超限由平台主动拒绝时，"平台自身需要极限算力"这个前提不成立。

### 类型系统不能替代运行时校验

还有一条不能忽略的约束：`20001 MANIFEST_INVALID` 的 `details.errors` 是 `path / keyword / message / code` 的数组（JSON Pointer 路径 + 平台错误码），`errors_item` 在码表中被明确定义为 `{path: string, keyword: string, message: string, code: integer}`。这说明平台必须能把校验器产出的**结构化错误**原样透传给调用方，而不是只抛一个"参数错误"。同理，`30013 OUTPUT_SCHEMA_ViolATION` 需要 `capability/path/reason`，`20007 SCHEMA_INVALID` 需要 `capability/target/reason`（`target_enum: [input_schema, output_schema]`）。

结论是明确的：**无论选哪种语言，运行时 JSON Schema 校验都不可省**；但**编译期类型**能消掉的是"手写校验样板 + 字段改名引发的静默不一致"这类成本。这两件事的权重决定了语言的价值分布。

### 选型评估矩阵

把上面识别出的约束逐条对照三个候选方案，可以得到一张不带感情色彩的对齐表。这张表是本 ADR 后续论证的骨架，也是评审时唯一需要逐行确认的东西：

| 评估维度                         | 依据                                             | NestJS / TS          | Go                     | Python / FastAPI       |
| -------------------------------- | ------------------------------------------------ | -------------------- | ---------------------- | ---------------------- |
| 协议层是否与后端同语言           | `packages/protocol/src/generated/error-codes.ts` | ✅ 同语言同类型系统  | ❌ 需新增第 4 份生成物 | ❌ 需新增第 4 份生成物 |
| 能否与前端共享 OpenAPI 类型链    | `docs/_archive/keshihua.md` §2                   | ✅                   | ❌                     | ❌                     |
| 长连接 IO（SSE / WS / 心跳）成本 | `invoke/stream`、`/events/stream`                | 中（单进程事件循环） | 低（每连接成本最低）   | 高（GIL 需多进程架构） |
| CPU 密集任务适应性               | 指标聚合、批量校验                               | 低                   | 高                     | 中（多进程可缓解）     |
| `details` 异构结构的类型表达     | 码表逐码不同形状                                 | 高（判别式联合）     | 中（需手写 struct）    | 低（运行时约定）       |
| 门禁链是否独立于被门禁系统       | `verify-contracts.py` 为 Python                  | ✅ 保持独立          | ✅ 保持独立            | ⚠️ 需刻意保持独立      |
| 与旧设计稿是否一致               | `docs/_archive/keshihua.md` §3                   | ✅ 已列首选          | ✅ 已列候选            | ❌ 仅出现在智能体侧    |
| 团队既有能力                     | `docs/_archive/luodijianyi.md` 决策表            | ✅ TS 强             | 需引入                 | 智能体侧已有           |

矩阵里有两处值得单独说明：

- **「门禁链是否独立」一行对 Python 是 ⚠️ 而不是 ❌**：Python 本身不是问题，`verify-contracts.py` 与 `sync-openapi-schemas.py` 就是 Python 的；风险在于"顺手把后端也写成 Python，于是门禁与被门禁系统共享依赖、共享 bug、共享升级节奏"。这个风险可以通过纪律消除，但相比之下"TS 后端 + Python 门禁"是**默认就安全**的组合。
- **「长连接 IO」一行是 Go 唯一明确占优的维度**，因此后文必须论证它在本负载画像下**不构成决定性因素**——这是本 ADR 最需要被挑战的部分，不应被"Go 更快"的口号带过。

## 决策

**平台后端采用 NestJS + TypeScript 实现。**

具体地：

1. 平台后端代码使用 TypeScript，以 NestJS 作为应用框架；契约相关类型统一放在 `packages/protocol`，其中 `src/generated/error-codes.ts` 由 `scripts/codegen/error-codes.ts` 从 `docs/contracts/error-codes.yaml` 生成，**不手写**。
2. Python 与 Java 侧的生成物（`packages/sdk-python/visor_sdk/generated/error_codes.py`、`packages/sdk-java/.../ErrorCode.java`）由同一份真源生成，与平台后端语言**无耦合**；三者的一致性由码表真源保证，而不是靠人工同步。
3. 契约同步与校验链（`docs/contracts/sync-openapi-schemas.py`、`docs/contracts/verify-contracts.py`）**保持 Python 实现**并作为 CI 门禁，不随平台后端语言一起迁移——契约门禁必须独立于被门禁的系统，否则门禁与被门禁系统同生共死时，它就失去了独立性。
4. 平台的**运行时校验**（Manifest JSON Schema 校验、DSL 的 O-01..O-06 规则校验）必须由独立于 TypeScript 类型系统的 JSON Schema 校验器执行；TS 类型只用于编译期约束，**不能替代**运行时校验。
5. 服务划分沿用 `docs/_archive/info.md` §21.1 的目录形态（`apps/`、`services/`、`adapters/`、`packages/`）：`services/` 下的 `identity`、`registry`、`runtime-proxy`、`orchestrator`、`observability`、`alerting` 作为**模块边界**存在于同一个 NestJS 应用中，是否拆成独立部署单元由容量需要决定，而不是由语言决定。
6. 平台侧一切 IO 转发路径必须**优先复用 Node.js 的异步 IO 模型**，禁止在请求处理路径中引入同步阻塞调用——因为 `invoke/stream` 与 `/events/stream` 是长连接负载，一个同步阻塞调用即可拖垮整个事件循环。
7. 控制台前端与后端的 API 类型均从 `docs/contracts/openapi.yaml` 生成（前端用 `openapi-typescript / orval`，见 `docs/_archive/keshihua.md` §2），后端生成物同样归入 `packages/protocol`。

### 与语言相关的工程约定

下列约定是本决策的直接推论，写在这里是为了让后来的代码评审有据可依：

| 约定             | 内容                                                                                    | 触发的契约事实                                                       |
| ---------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 生成物只读       | `packages/protocol/src/generated/` 下的文件一律由脚本产出，任何手工修改在评审中直接拒绝 | `docs/contracts/openapi.yaml` 的生成区已有同款声明                   |
| 校验器唯一       | Manifest / DSL 的运行时校验只有一条实现路径，产出的错误明细直接映射到码表的 `details`   | `20001` 的 `details.errors` 为 `{path, keyword, message, code}` 数组 |
| 错误码不内联     | 业务代码引用 `packages/protocol` 的常量，不写数字字面量                                 | 码表的 `const` 字段一经发布不可重命名                                |
| 契约工具链不迁移 | `docs/contracts/` 下的两个 Python 脚本不随平台语言重写                                  | C-62 裁决要求 OpenAPI 可离线校验                                     |
| 阻塞调用零容忍   | 请求处理路径上的同步 API 视为缺陷                                                       | `invoke/stream`、`heartbeat` 为长连接/高频路径                       |

## 备选方案

### 方案 A：NestJS / TypeScript

- **优点**：
  - 与 `packages/protocol` 的生成物（`error-codes.ts`）**同语言同类型系统**，协议层可直接作为后端源码的类型依赖，不需要跨语言边界的桩（stub）或重复声明。
  - 与控制台前端共享 TypeScript 工具链：前端 API 类型由 `openapi-typescript / orval` 从 OpenAPI 生成（`docs/_archive/keshihua.md` §2），后端同样能从同一份 OpenAPI 生成类型，"契约 → 前后端类型"只有一条路径。
  - 与旧文档给出的候选位置一致——`docs/_archive/keshihua.md` §3 的 BFF 聚合层与 WebSocket 网关都把 NestJS 列为首选，落地时不需要推翻既有设计稿。
  - NestJS 的依赖注入与模块化，适合 `docs/_archive/info.md` §21.1 中 `services/{identity,registry,runtime-proxy,orchestrator,observability,alerting}` 这种**同仓库多服务边界**的组织方式：先在一个进程内以模块划分，再按需拆进程。
  - NestJS 原生支持 SSE 与 WebSocket，契合 `invoke/stream` 与 `/v1/projects/{project_id}/events/stream` 两处流式端点。
  - TypeScript 的结构化类型适合表达 `details` 这类**异构结构**：码表中每个码的 `details.fields` / `details.required` / `details.errors_item` / `details.target_enum` / `details.reason_enum` 都是逐码不同的形状（如 `10006` 要 `scope/limit/remaining/reset_at`，`10007` 要 `limit_bytes/actual_bytes`，`20016` 要 `schema_version/supported`），TypeScript 的字面量联合与判别式联合能把这套结构表达成类型，动态类型则只能靠运行时约定。
- **缺点**：
  - 单进程内存占用高于 Go，同样硬件下可承载的并发长连接数更少。
  - 冷启动时间更长，对"按需拉起"的伸缩策略不友好。
  - **不适合 CPU 密集任务**：若未来把大规模指标聚合、日志全文检索等计算放进平台进程，Node.js 事件循环会被阻塞。
  - 类型系统只约束编译期，Manifest 等外部输入仍必须走运行时 JSON Schema 校验。
  - 生态中 ORM / 迁移工具的成熟度与选型需要单独决策（本 ADR 不展开，见 ADR-0013）。
- **否决原因**：**不适用**（本方案为选定方案）。

### 方案 B：Go

- **优点**：
  - 并发模型与内存占用对长连接负载最友好，`invoke/stream` 与心跳这类"大量空闲长连接"场景的每连接成本最低。
  - 静态编译、单二进制部署，冷启动快，适合容器按需伸缩。
  - 在 CPU 密集任务上同样表现良好，不存在事件循环阻塞问题。
  - 标准库 `net/http` + `context` 对超时与取消（对应 `30002 AGENT_TIMEOUT`、C-42 的任务取消传导）表达自然。
- **缺点**：
  - **与 `packages/protocol` 断裂**：错误码真源当前生成到的是 `error-codes.ts`，Go 后端需要新增一份 Go 生成物，等于把同一份真源分发到第四种语言，并新增一个需要长期维护的代码生成目标——而这正是"单一真源"原则想避免的成本。
  - 与控制台前端不同语言，`docs/_archive/keshihua.md` §2 确立的"前端 API 类型由 OpenAPI 生成"无法顺势延伸到后端，OpenAPI 的 schema 约束在后端退化为手写校验逻辑。
  - 团队既有能力在旧文档中被记为"团队 TS 强"，改 Go 意味着额外的语言引入成本。
  - **本负载画像下并发优势不构成决定性因素**：平台侧的并发上限由 Manifest 自述的 `resources.max_concurrency` 与 `resources.capability_max_concurrency` 决定，超限由 `30006 AGENT_OVERLOADED` 主动拒绝；平台的瓶颈是转发 IO 与契约校验，不是平台自身的算力。
  - `details` 这类逐码异构结构在 Go 里只能靠手写 struct 与运行时 tag 组织，与码表真源的同步需要额外机制。
- **否决原因**：并发与内存优势在本负载画像下不足以抵消"协议层断裂 + 多一个生成物语言"的长期成本；且契约层已经冻结在 JSON/YAML 真源上，后端语言不应反过来影响契约的分发方式。

### 方案 C：Python / FastAPI

- **优点**：
  - 契约门禁链（`sync-openapi-schemas.py`、`verify-contracts.py`）本身是 Python，门禁与被门禁系统同语言，运维心智模型统一。
  - `docs/_archive/luodijianyi.md` 阶段 1 的 `api_agent` Demo 已用 FastAPI 骨架，智能体侧生态与平台侧可以共享部分库（如 JSON Schema 校验库）。
  - JSON Schema 校验生态成熟，`20001 MANIFEST_INVALID` 的 `details.errors` 拼装容易。
- **缺点**：
  - **动态类型在契约密集的场景下最吃亏**：AgentVisor 的契约面（Manifest 字段级约束、DSL 节点类型、错误码 `details` 结构）极其繁密，`20001` 的错误明细、`30013 OUTPUT_SCHEMA_VIOLATION` 的 `capability/path/reason` 都需要精确的类型匹配，动态类型缺少编译期保障，只能靠测试补。
  - **运行时不成熟**：GIL 使多进程/多线程模型在长连接转发场景需要额外架构（多进程 + 进程间通信 + 负载分发），复杂度反而高于 Node.js 的单进程事件循环。
  - 与控制台前端（React + TypeScript）无法共享类型链路，OpenAPI 生成的类型对后端不可用。
  - 平台后端用 Python 与"智能体侧用 Python"混同，会加剧 `docs/_archive/luodijianyi.md` 里两者并列陈述造成的误读——而智能体侧才是 Python 的主场。
  - `packages/sdk-python` 面向的是**接入平台的智能体**，其生成物与平台后端不是同一个东西，共享它们并不能让协议层受益。
- **否决原因**：Python 的优势集中在智能体侧与门禁脚本侧；平台侧需要的恰恰是**静态类型 + 契约同源 + 长连接 IO**，Python 在这三点上均不占优。

## 影响与后果

### 正面

- **契约 → 类型 → 实现只有一条路径**：`error-codes.yaml` → `scripts/codegen/error-codes.ts` → `packages/protocol` → 平台后端；前端则从同一份 `openapi.yaml` 生成类型。契约漂移由 `verify-contracts.py` 的 V5（真源镜像无漂移）在 CI 拦截，V3（双向交叉引用）保证码表与 OpenAPI 互不脱节。
- **旧设计稿不需要推翻**：`docs/_archive/keshihua.md` §3 的 BFF 与 WebSocket 网关选型、NestJS 侧的实现路径与本决策一致；`docs/_archive/luodijianyi.md` 的阶段 0 决策点被正式关闭，"技术栈定稿"这一交付物可以勾掉。
- **协议层可直接复用给 SDK**：`packages/sdk-ts` 与 `packages/protocol` 同语言，TypeScript 智能体接入 SDK 的实现成本最低；Python / Java SDK 走各自的生成物路径，互不阻塞。
- **运行时校验的位置明确**：`20001` 的 `details.errors`、DSL 的 O-01..O-06 都有明确实现归属（JSON Schema 校验器 + 编排服务），不会因为"TS 已经有类型了"而被漏做——这一点被写进决策第 4 条，具有约束力。
- **`details` 结构可以类型化**：逐码不同的 `details.fields` 形状在 TS 中可用判别式联合表达，码表新增字段时类型检查会直接报错，而不是等到线上才发现漏传。

### 负面 / 代价

- **内存与冷启动代价**：同等硬件下可承载的并发长连接数低于 Go。缓解手段是水平扩容而非单进程优化。
- **CPU 密集任务不能放在平台进程内**：Manifest 校验、指标聚合这类任务若成为瓶颈，需要拆到独立进程（Go / Python / Rust 均可），不能靠加大 Node 集群解决。
- **多一份生成物语言差异**：Python / Java 侧生成物由各自语言的 codegen 脚本产出，`packages/protocol` 的 TS 生成物与它们**不共享同一份实现**，一致性只能靠 `verify-contracts.py` 保证，而不是靠代码复用。
- **运行时校验不可省**：TS 类型在编译期通过后，外部 JSON 仍需 schema 校验；这部分代码量与 Go 方案相同，属于语言无关的必要成本。
- **异步编程的心智负担**：NestJS 的请求生命周期中禁止同步阻塞调用，SSE 与心跳场景下误用同步 API 会拖垮整个事件循环，需要在代码评审中明确检查。
- **单一生态的锁定**：协议层与后端同语言后，若将来需要为某个特定场景（例如高性能流式网关）单独引入 Go 服务，就必须再补一份 Go 侧的错误码生成物——本 ADR 接受这一风险，因为它当前没有实际需求驱动。
- **长连接密度的天花板低于 Go**：在 `invoke/stream` 与 `/events/stream` 同时保持大量空闲连接的场景下，单实例可承载的连接数是本方案最先触顶的容量指标。缓解路径是水平扩容；但扩容本身要求 `packages/protocol` 保持无状态可水平复制。

### 需要持续观察的指标

本决策的代价集中在容量维度，因此以下三项必须在实现阶段被显式度量，而不是等出事再补：

| 观察项             | 观测方式                                   | 触发重新评估的阈值信号                         |
| ------------------ | ------------------------------------------ | ---------------------------------------------- |
| 单实例并发长连接数 | 网关侧连接计数与 `agent_inflight` 指标对照 | 单实例连接数先于 CPU 饱和触顶                  |
| 事件循环阻塞       | 请求处理路径的延迟毛刺与 `p99_latency_ms`  | 出现与负载无关的周期性延迟尖峰                 |
| 契约校验耗时       | `20001` 校验路径的耗时分布                 | 大 Manifest 校验耗时进入同步转发路径的关键路径 |

### 后续需要做的

1. 在 `packages/protocol` 下实现 `scripts/codegen/error-codes.ts`：从 `docs/contracts/error-codes.yaml` 读取 `codes` 数组，生成 `src/generated/error-codes.ts`，导出每个码的 `code` 常量、`const` 字符串常量与 `http` 映射；生成物头部写明"由 scripts/codegen/error-codes.ts 生成，勿手工编辑"，与 `docs/contracts/openapi.yaml` 中生成区的注释风格保持一致。
2. 在 CI 中把 `python docs/contracts/verify-contracts.py` 与 `python docs/contracts/sync-openapi-schemas.py --check` 设为必过门禁，两条命令的退出码语义已在脚本 docstring 中写明（0 = 通过 / 1 = 失败 / 2 = 执行错误）。
3. 定义 `packages/protocol` 对 Manifest / DSL 校验器的调用约定：**校验必须由 JSON Schema 校验器执行**，校验失败统一映射为 `20001`（`details.errors` 逐条给出 `path`/`keyword`/`message`/`code`），与 `docs/contracts/error-codes.yaml` 中 `20001` 的 `details` 定义逐字段对齐。
4. 在后端代码评审清单中加入一条硬性检查：**请求处理路径中不得出现同步阻塞 IO**，尤其是 `invoke/stream` 与 `heartbeat` 两条路径。
5. **旧稿中的"NestJS 或 Go"二义表述不得就地改写**：`docs/_archive/keshihua.md` §3 与 `docs/_archive/luodijianyi.md`「关键决策点」表是**只读快照**（规则 AR-01 / [ADR-0015](./0015-single-copy-archived-originals.md)）。其中的"NestJS 或 Go"是**已被本 ADR 裁决的旧表述**——保留原样正是为了让读者看见这次裁决改了什么；现行口径以本 ADR 与 [ADR 索引](./README.md) 为准，迁移去向见 [归档说明](../_archive/README.md) 的《迁移映射表》。
6. 同上：`docs/_archive/luodijianyi.md` 阶段 0 交付物清单中的"技术栈定稿（……后端 NestJS/Go……）"保持原样，二义表述由**正式文档侧**消除——[部署拓扑](../engineering/deployment-topology.md) §1 的组件清单与本文档的「决策」段均只写 NestJS / TypeScript。
7. 为 `packages/sdk-python` 与 `packages/sdk-java` 各补一个 codegen 脚本，输出 `visor_sdk/generated/error_codes.py` 与 `ErrorCode.java`，并在 `verify-contracts.py` 中增加一条校验：三个生成物中的码集合必须与 `error-codes.yaml` 的 `codes` 集合完全相等。
8. **（已完成）** 在 `docs/adr/README.md` 的「决策一览」表中登记本 ADR，并把"后端语言"标注为已关闭，防止 `docs/_archive/keshihua.md` 与 `docs/_archive/luodijianyi.md` 中残留的"NestJS/Go"表述被再次当作未决项。
9. 为 `packages/protocol` 补一份最小可用导出面：`Envelope` / `ErrorEnvelope` 的类型（对齐 `docs/contracts/response-envelope.schema.json` 的 6 项恒定字段集）、`InvokeRequest` / `InvokeResponse`（对齐 `response-envelope.schema.json` 的 `invoke_request` / `invoke_response`）、以及 `HeartbeatRequest` / `StatusReport`，全部从 `docs/contracts/openapi.yaml` 的对应组件生成。
10. 为后端建立一条契约测试：把 `docs/contracts/openapi.yaml` 中每个 operation 的 `responses` 状态码集合与 `docs/contracts/error-codes.yaml` 的 `http` 字段做交叉断言，确保实现抛出的每个错误都能落到一个已定义的码上——这一条把 ADR-0008 的"code → HTTP 是函数"从文档约定变成可执行断言。
