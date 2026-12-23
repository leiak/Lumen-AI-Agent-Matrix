# ADR-0007：双接入模式 native / adapted

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：ADR-0002、ADR-0008、ADR-0014、[../conflict-ledger.md](../conflict-ledger.md)、[../contracts/agent-manifest.schema.json](../contracts/agent-manifest.schema.json)

## 背景

旧设计中存在一处**不可调和的自相矛盾**，它是 C-03 的原始表述：

> 一条说 "Adapter 转换私有协议"——即平台允许智能体用私有协议，平台负责转换；
> 另一条说 "智能体必须直接返回统一包络"——即智能体必须自己实现平台契约。

两者同时成立是不可能的。如果平台在协议层做转换，那么"智能体必须返回统一包络"就是假的；如果智能体必须返回统一包络，那么 Adapter 就没有存在意义。

这个矛盾如果不在契约层裁决，会直接渗透到实现层：

- **注册校验**：平台拿到 Manifest 后，要不要检查智能体是否真的会返回统一包络？
- **调用链路**：平台是直接把请求透传给智能体，还是先转成私有协议再发出去？
- **错误语义**：智能体返回 `HTTP 200 + code=30001` 时，平台是把 30001 原样透出，还是翻译成平台自己的码？
- **SDK 交付**：平台要给智能体方发什么？如果平台同时支持两种协议，SDK 要提供几套接口？
- **SOP 文档**：接入文档要写几套流程？

更麻烦的是"两种模式并存"本身带来的运维成本。旧设计没有区分"新接入"与"存量接入"，导致任何人注册智能体都可以选"平台帮我转"，结果是所有新接入方都会走最省事的那条路——平台承担全部协议翻译责任，而新系统本可以直接实现契约。

第三个约束来自 `docs/_archive/luodijianyi.md` 的总体策略：「平台做适配，智能体守契约 | 异构转换在 Adapter 层，不让智能体互相兼容」，以及阶段 1 风险条目「不要在阶段 1 就做 5 种 Adapter——先 `http_json` 打通」。这说明 Adapter 层是**必要**的，但其覆盖面必须被刻意限制。

## 决策

在 Manifest 的 `runtime.contract_mode` 上建立**两种接入模式**，并明确各自的准入条件与责任边界。

### 一、两种模式的定义

| 模式      | 含义                                                                         | 责任方   | 准入                       |
| --------- | ---------------------------------------------------------------------------- | -------- | -------------------------- |
| `native`  | 智能体**原生实现** AgentVisor 契约：直接接受平台统一请求体、直接返回统一包络 | 智能体方 | **新接入唯一允许的模式**   |
| `adapted` | 存量系统保留私有协议，由**平台侧 Adapter** 做协议转换、凭证注入、错误翻译    | 平台方   | 仅存量系统；不得用于新接入 |

平台规则 R-06 强制：`contract_mode == 'adapted'` ⇒ `runtime.adapter` 必须存在，否则返回 `20015 CONTRACT_MODE_UNSUPPORTED`。Manifest 的 `runtime.adapter` 取值遵循 `^[a-z][a-z0-9_-]{1,63}$`（glossary §9 命名约定，如 `legacy-rest`），`runtime.adapter_config` 存放适配器私有配置，平台不做通用校验。

### 二、新接入只允许 native

**平台在注册校验阶段拒绝 `contract_mode = adapted` 的新接入请求。** 具体地：

- 平台的注册准入路径（`POST /v1/projects/{project_id}/agents/register`）只接受 `native`；
- `adapted` 的登记入口是**平台侧的存量迁移通道**，由平台工程侧执行，用于把已在生产运行的存量系统纳入管理，不对租户开放自助注册；
- Manifest 里 `runtime.contract_mode` 保留 `adapted` 枚举值，是因为被适配的智能体仍然要有一个可被平台识别的版本记录——它的 Manifest 描述的是"平台侧的接入配置"，而不是"这个系统原本的样子"。

这条约束的后果是：**Adapter 的数量增长被限制在存量范围内，不会随新接入量线性增长**。平台不需要为每一种新协议写一个 Adapter，因为新接入方只需要实现契约。

### 三、对外包络永远统一

无论内部是 native 还是 adapted，**平台对外暴露的 HTTP 契约只有一套**：

- 平台 API 的响应结构恒为统一包络（`code / message / data / trace_id / request_id / timestamp`，`details` 仅失败时可选，失败时 `data` 恒为 `null`）；
- 平台 API 侧失败必有非 2xx HTTP 状态，`code → HTTP` 是函数（ADR-0008）；
- `adapted` 模式下的"智能体侧允许 `HTTP 200 + 非 0 code`"这一宽松约定，只存在于**平台与被适配系统之间**，且由 Adapter 归一化后再对外呈现（详见 ADR-0008 与 C-53）。

也就是说：**模式是平台内部的实现分支，不是对外的契约分支**。控制台、CLI、外部调用方不需要知道自己面对的是 native 还是 adapted。

### 四、SDK 与 SOP 的差异

`native` 模式下，智能体方有两种落地方式，二者都是 native，区别只在于"谁来写那几行胶水代码"：

| 交付形态 | 全称                                         | 内容                                                                                                                                 | 适用对象                                                           | 依赖                             |
| -------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | -------------------------------- |
| **SDK**  | Software Development Kit（软件开发工具包）   | 代码库，封装统一包络编解码、错误码常量、注册、心跳、状态上报、调用客户端、trace 注入                                                 | 有工程团队、愿意引入依赖的接入方                                   | 需要引入并随宿主进程升级         |
| **SOP**  | Standard Operating Procedure（标准操作流程） | 接入操作手册：逐条列出"注册请求体长什么样、心跳多久发一次、返回包络六个字段分别填什么、traceparent 怎么回传"，由接入方按文档自行实现 | 异构技术栈（Java / Go / Rust）、无法或不愿引入依赖的环境、老旧系统 | 零依赖，但实现质量依赖接入方自觉 |

两者的**契约义务完全相同**：都必须满足 [../contracts/agent-manifest.schema.json](../contracts/agent-manifest.schema.json) 的结构约束、必须返回统一包络、必须遵守心跳与超时约定、必须回传 `traceparent`。SDK 只是把这些义务用代码固化了一遍，SOP 只是把它们用文字固化了一遍。

因此：

- **平台不因接入方选了 SDK 还是 SOP 而改变契约**，也不提供"SDK 模式"与"SOP 模式"这种第三种 `contract_mode`；
- SDK 是**平台的交付物**（`packages/sdk-python`、`packages/sdk-java`、`packages/sdk-ts` 等），SOP 是**平台的交付物**（接入文档），二者都是 native 模式的实现路径；
- 平台对二者的验收方式相同：走同一套注册与调用链路，通过同一套 `call_records` 与指标观测。

`adapted` 模式则是**第三种**情况：接入方**零改造**，但代价是协议转换的责任落在平台侧，且平台要维护 Adapter 的实现与配置。

### 五、两种模式的调用链路对照

同一个 `POST /v1/projects/{project_id}/agents/{agent_id}/invoke` 请求，在两种模式下的平台内部路径不同，但**对外结果必须一致**：

| 环节     | `native`                                                                | `adapted`                                                           |
| -------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 请求校验 | 校验 `capability` 在该版本 Manifest 的 `capabilities[]` 中声明          | 同左（`capabilities` 仍来自平台侧的 Manifest 副本）                 |
| 路由     | 按 `agent_deployments` 的 `weight` 归一化加权随机选出部署（C-21）       | 同左                                                                |
| 凭证     | 由平台按 `agent_credentials_outbound` 解密后注入                        | 同左，但注入发生在 Adapter 内部                                     |
| 请求构造 | 直接按统一请求体构造并发出                                              | 先由 Adapter 翻译成私有协议                                         |
| 响应处理 | 直接按统一包络解析                                                      | 由 Adapter 翻译回统一包络，并执行 `translateError`                  |
| 输出校验 | 按该能力的 `output_schema` 校验，不符则 `30013 OUTPUT_SCHEMA_VIOLATION` | 同左（校验对象是 Adapter 归一化之后的结果）                         |
| 错误归口 | 智能体侧返回的非 0 code 需由平台归一化                                  | 由 `translateError` 归一化；无法翻译则 `30004 ADAPTER_ERROR`（502） |

**关键**：无论哪种模式，**平台对智能体响应的校验强度相同**。`adapted` 不意味着"降低校验"——Adapter 造出来的数据同样必须符合 `output_schema`，否则一样返回 `30013`。这条是双模式不产生质量洼地的保证。

### 六、从 adapted 迁移到 native 的路径

`adapted` 是过渡态，因此必须可退出。本决策规定迁移路径：

1. 存量智能体在 `adapted` 模式下完成改造：实现统一包络、按 `agent-manifest.schema.json` 提供 Manifest、实现心跳与状态上报；
2. 用新的 Manifest（`contract_mode = native`）注册为新的版本——**不改写既有版本**。`agent_versions` 的版本记录是不可变快照（`manifest` 全文 + `manifest_hash`），因此 `adapted` 版本与 `native` 版本在同一 `agent_id` 下并存是允许的；
3. 通过部署的 `weight` 做灰度：同一 `(project, environment, agent)` 下可以同时存在指向 `adapted` 版本与 `native` 版本的部署，权重从 100/0 逐步移到 0/100；
4. 灰度完成后，把 `adapted` 版本的部署置为 `disabled`（期望态，`agent_deployments.status` 枚举之一），并按 ADR-0005 的状态语义使其在派生态中体现为 `disabled` 而不是 `offline`；
5. 当该 Agent 在所有环境下的部署都不再指向 `adapted` 版本时，对应的 Adapter 才可退役。

这条路径依赖 C-21 的灰度能力与 ADR-0005 的期望态/观测态二分——这也是这两项裁决必须先落地的原因。

### 七、Adapter 的职责边界

Adapter 只做四件事，且这四件事在 `docs/_archive/info.md` §8 的适配器契约中有明确的方法划分：

| 职责     | 对应方法                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------ |
| 协议转换 | 把平台统一请求转成存量系统的私有请求体，并把私有响应转回统一包络                                             |
| 凭证注入 | 按 `agent_credentials_outbound` 中的出向凭证类型（`api_key / oauth2 / mtls`）注入认证信息                    |
| 错误翻译 | `translateError`：把存量系统的私有错误映射为平台错误码；映射失败时归一化为 `30004 ADAPTER_ERROR`（HTTP 502） |
| 链路注入 | `injectTrace`：注入 `traceparent` 与 `X-Platform-Request-Id` 等链路头                                        |

Adapter **不做**：编排调度、灰度路由、限流与并发控制、租户隔离。这些是平台的核心能力，无论哪种模式都由平台承担。

Adapter 类型清单（`docs/_archive/info.md` §8.5）：`http_json` / `openai_compatible` / `mcp` / `grpc` / `mq` / `custom`。落地顺序按 `docs/_archive/luodijianyi.md` 的阶段 1 结论：先只做 `http_json` 打通闭环，再逐步扩展。

### 八、模式标识的存储与可见性

- `contract_mode` 出现在 Manifest 中，因此随 `agent_versions.manifest` 一起存入 `agent_versions` 表（唯一真源，C-49）；它**不是**独立的数据库列——模式是版本的属性，不是目录对象的属性。
- `AgentDetail.endpoints` 对外暴露 `contract_mode` 与 `adapter`，便于控制台与排障区分"这个智能体是原生接入还是被适配的"。
- 模式**不影响**平台的对外契约、不影响错误码、不影响调用链结构；它只影响平台内部"如何把请求送出去"。

### 九、schema_version 1.0 的兼容处理

Manifest `schema_version` 支持 `1.0` 与 `1.1`。约定：**`1.0` 视为 `native` 模式，且 `auth` 不使用 `secret_ref`**。这样，早于 `contract_mode` 字段引入的存量 Manifest 在平台上按 native 处理——它本来就必须返回统一包络（C-03 的原始表述之一），否则无法通过平台校验。

### 十、模式无关的 Manifest 约束

有一类约束经常被误解为"只对 native 生效"，实际上**两种模式都必须满足**——因为平台的 Manifest 描述的是"平台侧的接入配置"，而平台无论通过哪条路径发送请求，都要先向被管方承诺一组能力边界。

这些约束由 `agent-manifest.schema.json` 的 `x-platform-rules` 承载，且与 `contract_mode` 无关：

| 规则 | 表达式                                                                        | 违反时的错误码               | 两种模式下的适用范围                                            |
| ---- | ----------------------------------------------------------------------------- | ---------------------------- | --------------------------------------------------------------- |
| R-01 | `health.offline_timeout_sec >= health.heartbeat_interval_sec * 2`             | `20001`                      | 两种模式都要提供心跳与健康探测，`adapted` 下由 Adapter 代理心跳 |
| R-02 | `auth.type == 'none'` ⇒ `project.environment != 'prod'`                       | `20001`                      | 凭证方案是平台侧的统一治理，与模式无关                          |
| R-03 | `capabilities[].name` 在本 Manifest 内唯一                                    | `20006 CAPABILITY_DUPLICATE` | 能力集是平台的路由与校验依据，两种模式同一套                    |
| R-04 | `runtime.streaming == false` ⇒ 所有 `capabilities[].supports_stream == false` | `20001`                      | 流式是能力级声明的上界，`adapted` 下由 Adapter 决定能否支撑流式 |
| R-05 | `runtime.async_task == false` ⇒ 所有 `capabilities[].supports_async == false` | `20001`                      | 同上，异步任务同理                                              |
| R-07 | `runtime.protocol == 'https'` ⇒ `base_url` 以 `https://` 开头                 | `20001`                      | 出站协议与地址必须自洽，两种模式都受检                          |
| R-08 | prod 环境强制 `https`                                                         | `20001`                      | 同上                                                            |

**这一节的实践含义**：Adapter 不能成为"绕过平台约束的通道"。一个 `adapted` 智能体如果其存量系统不支持流式，它的 Manifest 就必须把 `runtime.streaming` 置为 `false` 且所有能力的 `supports_stream` 置为 `false`——平台**不负责**探测存量系统能否流式，也不允许 Adapter 在运行时偷偷开启流式。因为流式能力一旦在平台侧被声明，就会进入调用链的分支逻辑（`call_records.call_kind` 的 `stream` 取值），声明与实际不符会产生无法归因的错乱。

同理，**Adapter 不得放宽能力边界**：`capabilities[].input_schema` / `output_schema` 是平台的校验依据，Adapter 转换后的结果必须满足 `output_schema`，否则一律 `30013 OUTPUT_SCHEMA_VIOLATION`。

### 十一、SOP 路径的最小验收清单

SOP 路径没有代码可测，平台只能用**注册时的静态校验 + 运行时的契约校验**来兜底。以下清单把「SOP 也必须满足与 SDK 相同的契约义务」落成可执行的检查项，每一项都对应前文已引用的契约事实：

| #   | 检查项                                                                                  | 触发时机                                                                                                                                                                       | 失败时的错误码                                                       |
| --- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| 1   | Manifest 结构与跨字段规则全部满足                                                       | 注册 / 校验（`POST /v1/projects/{project_id}/agents/register`，其请求体 `RegisterRequest.dry_run = true` 时仅校验不落库；或 `POST /v1/projects/{project_id}/agents/validate`） | `20001 MANIFEST_INVALID`                                             |
| 2   | `schema_version` 在平台支持的版本集合内（`1.0` / `1.1`）                                | 注册                                                                                                                                                                           | `20016 MANIFEST_VERSION_UNSUPPORTED`                                 |
| 3   | `runtime.contract_mode` 在支持列表内；`adapted` 时 `runtime.adapter` 非空               | 注册                                                                                                                                                                           | `20015 CONTRACT_MODE_UNSUPPORTED`                                    |
| 4   | 能力名在本 Manifest 内唯一                                                              | 注册                                                                                                                                                                           | `20006 CAPABILITY_DUPLICATE`                                         |
| 5   | 同租户内 `agent.name` 唯一（大小写不敏感）                                              | 注册                                                                                                                                                                           | `20005 AGENT_NAME_CONFLICT`                                          |
| 6   | `input_schema` / `output_schema` 是合法 JSON Schema 且 `type` 为 `object`               | 注册                                                                                                                                                                           | `20007 SCHEMA_INVALID`                                               |
| 7   | 返回体是合法 JSON 且符合统一包络六字段                                                  | 调用时                                                                                                                                                                         | `30005 AGENT_BAD_RESPONSE`                                           |
| 8   | 返回 `data` 符合该能力的 `output_schema`                                                | 调用时                                                                                                                                                                         | `30013 OUTPUT_SCHEMA_VIOLATION`                                      |
| 9   | 心跳按 `health.heartbeat_interval_sec` 周期到达，且 `offline_timeout_sec` 留有 2 倍余量 | 运行期                                                                                                                                                                         | 由 ADR-0005 的 Health Evaluator 落到 `agent_instances.health_status` |
| 10  | 回传 `traceparent`（W3C 格式），平台以该头为链路权威来源                                | 调用时                                                                                                                                                                         | 链路断裂，落到 `30002 AGENT_TIMEOUT` 之外的排障路径                  |

清单 1 的报错形态是可核对的：`POST /v1/projects/{project_id}/agents/validate` 的 200 响应在统一包络的 `data` 中返回 `valid: boolean` 与 `errors[]`，每条错误含 `path`（JSON Pointer）/ `keyword` / `message` / `code`（平台错误码整数）。这意味着**接入方可以在不落库的前提下拿到与 SDK 完全相同的结构化校验反馈**——SOP 路径接入方只要把 Manifest 提交到 validate 端点，就能拿到逐条可定位的失败原因，不需要自己排查。

**清单 7~8 是 SOP 与 SDK 的分水岭**：SDK 把它们固化成了代码里的解析与校验函数，SOP 把它们写成了文字条款。**平台的验收标准不因交付形态而降低**——这是本决策反复强调的一点：SOP 不是"次一等"的接入路径，而是"用文字代替代码"的同一条路径。

清单 1~6 在 `adapted` 模式下的判定主体同样是平台——因为 Manifest 记的是平台侧的接入配置，而不是存量系统的原始形态。所以 `adapted` 并不意味着"少填几个字段"，只是 `runtime.adapter` 与 `runtime.adapter_config` 取代了一部分原本由智能体方填写的运行时信息。

## 备选方案

### 方案 A：单模式，只允许 native（严格但不可落地）

- **优点**：契约最小，平台无 Adapter 分支，无 `30004 ADAPTER_ERROR` 这一类错误码；所有智能体行为一致；测试面小。
- **缺点**：所有存量系统必须改造才能被管理；改造周期与风险不可控；不具备"先把存量纳管、再逐步改造"的过渡路径；存量系统在改造完成前处于管理盲区。
- **否决原因**：存量系统的改造成本不由平台承担，平台必须提供过渡手段。但本决策**不因此**允许新接入走 adapted——两者必须分开。

### 方案 B：双模式，且新接入也可选 adapted（被否决的方案）

- **优点**：接入方零改造门槛最低；平台承担全部兼容成本，接入方体验最好。
- **缺点**：**所有新接入都会选最省事的那条路**，Adapter 数量随接入量线性增长；平台的协议翻译责任无限扩大；`30004 ADAPTER_ERROR` 成为常态错误而非边缘情况；契约的收敛被推迟——平台事实上在维护 N 种私有协议，而不是在维护一套契约。同时与 `docs/_archive/luodijianyi.md`「平台做适配，智能体守契约」「不让智能体互相兼容」的策略相悖。
- **否决原因**：双模式的**存在价值**是给存量系统留过渡期，而不是给新接入提供"不守契约"的选项。把门槛放到新接入一侧，等于取消了契约收敛。

### 方案 C：单模式，只允许 adapted（平台全包）

- **优点**：接入方零改造；平台承担全部协议兼容。
- **缺点**：平台事实上成为一个"协议网关"，需要为每种私有协议实现 Adapter；统一包络的收敛能力被架空；智能体方永远不需要理解 `traceparent`、心跳语义与超时约定，链路与观测质量无法保证。
- **否决原因**：与平台的核心价值（统一契约、统一观测、统一治理）直接冲突。

### 方案 D：双模式，但把 `contract_mode` 提升为接入审批项之外的自由字段

- **优点**：实现简单，Manifest 里一个字段而已。
- **缺点**：不解决 C-03 的本质矛盾——没有规定谁负责遵守契约，冲突只是被字段化了。
- **否决原因**：字段化不等于裁决。必须同时规定准入条件与责任边界。

## 影响与后果

### 正面

- **C-03 的矛盾被消解**：两种模式的责任方明确，Adapter 的存在与 native 的契约义务不再互斥。
- **契约对外唯一**：控制台、CLI、外部调用方只面对一套包络与一套错误码，模式是内部实现细节。
- **Adapter 规模可控**：新接入不产生新 Adapter，Adapter 数量只与存量系统相关。
- **SDK 与 SOP 各有其位**：技术栈异构或不愿引入依赖的接入方有零依赖路径，且契约义务与 SDK 路径完全相同，不产生"标准路径"与"非标准路径"的分裂。
- **契约收敛可度量**：`adapted` 版本的占比、Adapter 数量随时间下降，是"平台在推动智能体守契约"的客观指标；每完成一次 adapted → native 的迁移，平台的协议翻译责任就少一块，这是可观测的收益而非抽象承诺。
- **错误语义有唯一归口**：私有错误经 `translateError` 归一化，无法翻译的一律落到 `30004 ADAPTER_ERROR`，平台侧不会出现"未定义错误"。

### 负面 / 代价

- **平台要维护 Adapter 实现**：`adapted` 路径的协议转换、凭证注入、错误翻译、链路注入都要有代码与测试，Adapter 自身的 bug 会表现为平台侧错误。
- **两种模式的行为差异需要被观测**：native 与 adapted 的调用链形态、错误分布不同，指标上必须有区分手段，否则 Adapter 故障会被误判为智能体故障。
- **平台承担了"存量迁完即废弃 Adapter"的隐性成本**：Adapter 有生命周期，但目前没有"下线某个 Adapter"的契约机制。
- **准入规则需要强制执行点**：如果注册校验不强制拦截 `adapted`，方案 B 的后果会重新出现——规则必须落在代码路径上，而不是写在文档里。
- **SDK 路径与 SOP 路径的质量差异**：SOP 路径的实现质量取决于接入方，平台无法通过代码强制，只能通过注册校验（`20001 MANIFEST_INVALID`）、调用时的输出 Schema 校验（`30013 OUTPUT_SCHEMA_VIOLATION`）与包络校验（`30005 AGENT_BAD_RESPONSE`）在运行时拦截。

### 后续需要做的

1. **在注册准入路径上强制 `contract_mode = native`**：在注册服务的准入判定中显式拒绝 `adapted`，返回 `20015 CONTRACT_MODE_UNSUPPORTED` 并在 `details.supported` 中给出当前允许的取值；`adapted` 的登记改由平台工程侧的存量迁移工具执行，不暴露为租户自助入口。
2. **为 `adapted` 建立独立的观测维度**：在 `call_records` 的指标体系中区分 native 与 adapted 调用（当前 `call_records.call_kind` 枚举为 `invoke / stream / async / debug / orchestration`，不含模式维度），使 Adapter 故障可被单独归因；具体落法为在 `call_records.meta` 中记录 `contract_mode` 并在指标查询侧按该字段聚合。
3. **产出 `docs/contracts/adapter-contract.md`**（**已完成**）：C-03 的落点指向该文件，该文件已产出——TS 接口、插件注册、双 `contract_mode`、6 类 Profile 与错误翻译表均按 `docs/_archive/info.md` §8 的方法表展开，见 [Adapter 契约](../contracts/adapter-contract.md)。
4. **补齐 glossary.md §2 的术语定义**：新增 `SDK` 与 `SOP` 两个词条，说明二者都是 native 模式的落地形态、契约义务相同，并链接到本 ADR。
5. **定义 Adapter 的下线路径**：为 `adapted` 模式补充"存量迁移完成后如何标记 Adapter 退役"的规则，至少覆盖"该 Agent 下所有部署均已迁为 native 后方可退役对应 Adapter"。
6. **为 Adapter 建立契约测试**：`docs/_archive/info.md` §22.3 要求"平台与每个 Adapter 之间跑契约测试"，需把该测试接入与 `verify-contracts.py` 同级的 CI 门禁，使 Adapter 与统一包络的偏离在合并前暴露。
7. **补充 adapted → native 迁移的操作手册**：按本决策第六节的五步路径写出可执行的迁移 SOP，包含灰度权重调整的检查项（确认 `agent_deployments` 中同环境多版本的权重之和）、凭证轮换时点（native 版本就绪后再轮换出向凭证）与回滚条件。
