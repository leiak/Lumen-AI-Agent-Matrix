# ADR-0017：编排 DSL 版本演进与 Temporal workflow 版本固定

- **状态**：Accepted
- **日期**：2026-12-23
- **决策者**：AgentVisor 架构组
- **相关**：[ADR-0002 契约冻结与单一真源](./0002-contract-freeze-and-single-source-of-truth.md)、[ADR-0004 Temporal 作为编排引擎](./0004-temporal-as-orchestration-engine.md)、[ADR-0009 多租户隔离与 RLS](./0009-multi-tenant-rls-isolation.md)、[ADR-0013 ORM 与迁移工具](./0013-orm-and-migration-tooling.md)、[ADR-0016 版本化迁移链与迁移 Runner](./0016-versioned-migration-chain-and-runner.md)、[冲突裁决台账](../conflict-ledger.md)（C-09 / C-21 / C-23 / C-41）、[编排 DSL 契约](../contracts/orchestration.md)、[编排 DSL Schema 真源](../contracts/orchestration.schema.json)、[版本与兼容性契约](../contracts/version-compat.md)

## 背景

[ADR-0004](./0004-temporal-as-orchestration-engine.md) 裁决了"编排的执行由 Temporal Workflow 承载，平台负责 DSL 的定义、校验、存储与执行态展示"。这条裁决落地的前提是**编排 DSL 能演进**，而 DSL 演进在 Temporal 上不是免费的——它带来一个 Manifest 侧不存在的新约束。

### Manifest 侧没有这个问题

[版本与兼容性契约](../contracts/version-compat.md) §2 已经把 Manifest `schema_version` 的兼容矩阵写清楚：平台**同时支持** `1.0` 与 `1.1`，提交方按提交的版本号走对应校验 profile，存储的 Manifest 保持提交原文，`manifest_hash` 基于提交原文计算。这套办法能成立，是因为 Manifest 的**校验**发生在平台内部——平台同时持有两套校验器，新旧 profile 并存即可，运行中的智能体不受影响。

编排 DSL 的处境不同：**校验**也在平台内部，但**执行**在 Temporal 里。Temporal 的 workflow 代码有一个 Manifest 侧完全不存在的约束——

> **workflow 代码不可变**：Temporal 在重放历史事件（replay）时，要求 workflow 代码给出的判定结果与当时**完全一致**，否则重放失败、workflow 报 `NonDeterministicException`。

于是 DSL 从 `1.0` 演进到 `1.1` 时，**已保存的 DSL**、**运行中的 workflow**、**新提交的 workflow** 三者如何共存，取决于一个当前没有答案的问题：

| 主体                                 | 约束                                                 |
| ------------------------------------ | ---------------------------------------------------- |
| 已保存的 DSL（`orchestrations.dsl`） | 平台存的是 JSONB，历史定义必须能原样重放             |
| 运行中的 workflow                    | 引擎在重放其历史事件，旧代码必须仍在，且行为必须一致 |
| 新提交的 workflow                    | 新 DSL 版本必须有一份**对应的新代码**                |

如果三者共用**同一个 workflow type**，那么 DSL 一升级，运行中的旧 workflow 在下一次重放时就会遇到"新代码 + 旧历史"，结果要么行为漂移、要么直接重放失败。

### 契约层当前的实际状态

| 事实                                                                                                           | 出处                                                    |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `orchestration.schema.json` 的 `schema_version` 枚举**只有 `"1.0"`**                                           | `orchestration.schema.json` `properties.schema_version` |
| `orchestrations` 表有 `version TEXT NOT NULL`                                                                  | DDL `orchestrations`                                    |
| `orchestrations` 的唯一索引是 `(tenant_id, project_id, environment_id, name, version)`                         | DDL `uq_orchestrations_name_version`                    |
| `orchestrations` 存 `temporal_workflow_id` / `temporal_run_id` / `last_execution_id` / `last_execution_status` | DDL `orchestrations`（C-23）                            |
| 平台规则 O-01 ~ O-06 全部挂在 `20001` 上                                                                       | `orchestration.schema.json` `x-platform-rules`          |
| ADR-0004 决策 5 写明"DSL schema 中不出现任何 Temporal 概念"                                                    | ADR-0004 决策 5                                         |

其中 **`orchestrations.version` 与 `dsl.schema_version` 是两套版本号**，这一点在当前契约里**没有任何文档点明**：

- `orchestrations.version` 是**编排定义的业务版本号**——用户在同一个 `name` 下创建多份编排时用它区分（`uq_orchestrations_name_version` 保证 `(name, version)` 唯一），语义上等同于 Manifest 里的 `agent.version`（作者递增、MAJOR 变更属破坏性）。
- `dsl.schema_version` 是**编排 DSL 规范版本号**——平台递增，决定这份 DSL 用哪套语义解释、翻译成哪种 workflow 执行。

两者递增主体不同（用户 vs 平台）、兼容性后果不同（业务变更 vs 规范换代），**不可互相推断**。把两者混为一谈，会得出"DSL 升级就等于编排升版本"这类错误结论。

### 与 ADR-0004 的边界

ADR-0004 已经把"平台做什么、引擎做什么"划清楚了，本 ADR **不重开这个议题**。它只回答 ADR-0004 遗留的一个具体问题：**DSL 版本与引擎侧代码版本怎么绑定**。

必须强调 ADR-0004 决策 5 的约束仍然有效：**DSL 里不得出现任何 Temporal 概念**。因此"workflow 版本"这件事**不能**写进 DSL schema 的字段——它只能由平台在**翻译层**派生。用户在 DSL 里看不到、也无需关心 workflow type 叫什么。

### 三条候选的分野

| 候选   | 核心主张                                                          | DSL 里要不要写 workflow 版本 |
| ------ | ----------------------------------------------------------------- | ---------------------------- |
| 候选 A | **DSL 版本即 workflow 版本**：`schema_version` 拼进 workflow type | 否（平台派生）               |
| 候选 B | **DSL 版本与 workflow 解耦**：workflow 只接受一个归一化中间表示   | 否（平台归一化）             |
| 候选 C | **不做版本化**：DSL 只允许 `"1.0"`，永不演进                      | 否                           |

候选 C 在字面上等于 OI-05 的保守默认（"DSL 只允许 `1.0`，禁改已保存 DSL"）。它确实最简单，但它是**冻结**而不是**裁决**——把"平台什么时候需要支持 DSL 1.1"这个问题永久地推给未来的某个人，而 OI-05 的截止时间恰恰是"M4 开工前"，说明**现在就要定**。冻结的代价是：DSL 一旦需要演进（例如新增节点类型或新增 `timeout_ms` 语义），届时仍然要面对同一个问题，而那时已经有一个在跑的编排集群，迁移成本更高。

---

## 决策

**编排 DSL 的 `schema_version` 与 Temporal 的 workflow type 一一绑定：一个 DSL 版本对应一个 workflow type，同一 workflow type 永远只承载一种 DSL 语义。**

具体地：

### 决策 1：DSL 版本取值由 Schema 枚举锁定，且**不得复用**

1. `orchestration.schema.json` 的 `properties.schema_version.enum` 是 DSL 规范版本的**唯一真源**。当前取值空间为 `["1.0"]`。
2. 新增 DSL 版本时，**必须**在枚举里追加一个新值（`"1.1"` / `"1.2"` …），**不得**修改或复用已发布的取值。已发布的取值一旦有编排在用，就**永久**受支持，直到按下文的废弃流程退役。
3. 提交的 `schema_version` 不在枚举内 → 拒绝，返回 `10001 INVALID_PARAM`（HTTP 400），`details` 含 `field='dsl.schema_version'` 与 `details.supported`（当前支持的取值列表）。
4. **平台必须同时支持枚举内的全部取值**——与 Manifest 的 `schema_version` 策略一致（[版本兼容 §2](../contracts/version-compat.md)）：旧版本提交方无需立即迁移。

> **为什么不用 `20016 MANIFEST_VERSION_UNSUPPORTED`**：该码的 `const` 名与描述都绑定在 Manifest 域（"Manifest 规范版本"），编排 DSL 是另一个域。本裁决沿用 ADR-0004 决策 6 的做法——编排 DSL 校验失败复用 `20001 MANIFEST_INVALID` 语义的 `20001`；但**版本不在支持集合**是参数问题而非 DSL 内容问题，用 `10001` 更准确，且不需要为编排域新增码位（避免码表膨胀与 [版本兼容 §6 第 21 行](../contracts/version-compat.md) 禁止的"同码语义变更"）。

### 决策 2：workflow type 由 DSL 版本**派生**（平台侧翻译，DSL 侧不可见）

5. workflow type 的命名规则固定为：

   ```
   agentvisor_orchestration__v<major>_<minor>
   ```

   即 `schema_version = "1.0"` → workflow type `agentvisor_orchestration__v1_0`；`"1.1"` → `agentvisor_orchestration__v1_1`。

6. 该命名规则是**平台内部约定**，**不写进 DSL schema**，**不暴露给用户**。ADR-0004 决策 5 的"DSL 不出现 Temporal 概念"因此仍然成立——`schema_version` 是**编排 DSL 自己的**版本，不是 Temporal 的版本。
7. 编排的 `temporal_workflow_id` 字段存**该 workflow type 下的 workflow 实例 ID**；`temporal_run_id` 存 run ID。二者与 `orchestrations.dsl->>'schema_version'` 一起，构成本次执行的完整版本溯源。

### 决策 3：Temporal worker **按 workflow type 分别注册**

8. `apps/orchestrator-service` 的 worker 为**每个受支持的 DSL 版本**注册**一份独立的 workflow 实现**（一个 `workflowsByType` 映射：workflow type → 该版本的 workflow 函数）。
9. **发布新 DSL 版本 = 发布新代码 + 新 workflow type 一起上线**。旧 workflow type 的实现**必须保留**——至少保留到该版本下的所有编排均处于终态、且过了废弃公告期（决策 7）。
10. **删除一个 workflow type 的实现**是**破坏性操作**，必须与决策 7 的 DSL 版本废弃流程绑定，不得单独执行。

> **为什么是"多份实现"而不是"一份实现 + 版本分支"**：一份实现里写 `if (schemaVersion === '1.1') { ...新语义... } else { ...旧语义... }`，在 Temporal 重放旧 workflow 的历史事件时，会走进**新代码**的分支——只要新旧分支的判定结果不完全一致，重放就失败。分注册使"跑旧 workflow 的代码"与"跑新 workflow 的代码"在**物理上**就是两段互不相干的代码路径，重放时不会串味。

### 决策 4：同一 DSL 版本内的逻辑变更走 Temporal 的 `patched()` 机制

11. 在**同一个** DSL 版本内修改 workflow 的行为时，任何**会改变既有分支判定结果**的改动**必须**包在 Temporal 的 `patched("<patch-id>")` 守卫里。
12. `patch-id` 必须**全局唯一且语义稳定**（建议 `<dsl-version>-<变更摘要>`），并且**一经发布不得改写**——它会被写进 workflow 的历史事件里，改了等于换了一个补丁。
13. **未包在 `patched()` 里的改动**，只允许是"对所有历史事件都给出相同结果"的**纯实现变更**（日志措辞、性能优化、注释、等价重构）。判定标准是：**在重放任意一条历史事件时，新代码给出的判定结果必须与当时一致**。

> **这一条是本决策最容易踩坑的地方**。"我改了分支条件但忘了加 `patched()`"的后果不是编译错误、不是单测失败，而是**运行中的老 workflow 在某次重放时突然失败**——而且是在生产流量下、往往在几周后。缓解手段见「后续需要做的」第 6 / 7 条。

### 决策 5：已保存的 DSL **不可修改**

14. 编排一经保存，其 `dsl` **不可编辑**。平台在编排的更新端点上**拒绝**任何改动 `dsl` 的请求 → `10001 INVALID_PARAM`（HTTP 400），`details.field='dsl'`。
15. 要改 DSL 内容，只能**新建**一份编排（新的 `name` 或新的 `version`，由 `uq_orchestrations_name_version` 保证唯一）。这与 Manifest 侧"新版本 = 新记录"的模型一致。
16. 该约束作为编排 DSL 的**平台规则 O-07** 落到 `orchestration.schema.json` 的 `x-platform-rules`，与 O-01 ~ O-06 同级：

    ```json
    {
      "id": "O-07",
      "title": "已保存的 DSL 不可修改",
      "expression": "immutable_after_save(dsl)",
      "error_code": 10001,
      "reason": "编排 DSL 一经保存即不可变；修改需新建编排。这是 Temporal workflow 代码不可变约束在平台侧的对称要求。"
    }
    ```

    > **注意 O-07 的错误码是 `10001` 而不是 `20001`**：O-01 ~ O-06 都是"这份 DSL 本身不合法"，而 O-07 是"这次**操作**试图改一份已冻结的定义"——是操作层面的参数错误。两者混用会让调用方无法区分"写错了"与"不能改"。

17. **可改的字段**仅限编排的元数据（`name` / `status` / 展示用属性）；`dsl` 与 `schema_version` 均在冻结之列。

### 决策 6：两套版本号的分界写进契约

18. `orchestrations.version`（编排业务版本）与 `dsl.schema_version`（DSL 规范版本）是**两套独立**的版本号，**不可互相推断**：

| 版本号                             | 载体                     | 谁递增             | 兼容性后果                                                            |
| ---------------------------------- | ------------------------ | ------------------ | --------------------------------------------------------------------- |
| 编排 DSL 规范版本 `schema_version` | `dsl.schema_version`     | 平台（契约层）     | 决定 workflow type；不在支持集合 → `10001`（决策 1 第 3 条）          |
| 编排定义版本 `version`             | `orchestrations.version` | 编排作者（业务侧） | 同一 `name` 下区分多份定义；`uq_orchestrations_name_version` 保证唯一 |

19. 该分界写入 [版本与兼容性契约](../contracts/version-compat.md)（新增「编排 DSL 的版本兼容」一节），并与该文档 §1 的"三套版本号"扩展为**四套**——编排 DSL 版本是第四套，与 Manifest `schema_version` **同名不同域**，必须显式区分。

### 决策 7：DSL 版本的废弃流程

20. 一个 DSL 版本从 `orchestration.schema.json` 的枚举里**移除**（宣布废弃）之前，必须**同时**满足三条：

    - ① 该版本的 workflow type **仍有已注册的 worker 实现**；
    - ② 该版本下的**所有编排**均为终态（无 `running` 的 execution），且无待提交的执行；
    - ③ 已经过**公告期**（公告期长度与 [版本兼容 §4](../contracts/version-compat.md) 的 `/v1` 保留窗口同源，由公告确定）。

21. 废弃后的行为：
    - 该版本下的编排**仍可读**（定义、校验、执行态镜像全部照常）；
    - 该版本下的编排**不可再 `run`** → `10001 INVALID_PARAM`（HTTP 400），`details.field='dsl.schema_version'`，`details.supported` 列出当前支持的取值；
    - 该版本**不得**从 `orchestration.schema.json` 里**彻底删除**枚举值——删除会让"这份 DSL 到底合不合法"变得无法判定，历史编排会突然变成非法定义。枚举值**保留**，另设一个**独立的废弃标记**（见决策 8）。

> **为什么不自动降级到新版本执行**：自动降级意味着"用户写的编排"与"实际跑的编排"不是同一件事——节点集合、边、重试语义都可能不同，结果不可预期。一个跑不通的编排应当**明确地跑不通**，而不是以另一种语义"成功地"跑出另一个结果。

### 决策 8：废弃标记与执行态镜像的分工

22. DSL 版本的**废弃状态**由 `orchestration.schema.json` 之外的**独立标记**承载，不写进 DSL 本身（DSL 是用户内容，平台不应在其中夹带平台状态）。
23. **执行态镜像不冗余 DSL 版本**：`orchestration_executions` 的字段集**保持不变**（C-23 定的 `temporal_run_id` / `status` / `node_states` 等）。排障时"这次执行用的是哪个 DSL 版本"通过 `orchestration_executions.orchestration_id` → `orchestrations.dsl->>'schema_version'` **一次连接**即可查到，不在镜像里冗余一份可能与定义不一致的副本。

> **为什么不冗余**：镜像的定位是"从 Temporal Query 读回的执行态"，不是"定义的快照"。冗余一份 DSL 版本会产生第二份事实，而第二份事实迟早会与第一份不一致——这正是 C-23 "平台只存执行态镜像"要避免的东西。

---

## 备选方案

### 方案 A：DSL 版本即 workflow 版本（选定）

- **做法**：`schema_version` 拼进 workflow type（`agentvisor_orchestration__v1_0`），一个 DSL 版本对应一份独立的 workflow 实现；同版本内的逻辑变更走 `patched()`。
- **优点**：
  - **重放安全性是物理保证**：跑旧 workflow 的代码与跑新 workflow 的代码是两段互不相干的代码路径，不存在"新代码被拿来重放旧历史"的可能。这正是 Temporal 的核心约束，方案 A 是对它的正面回应。
  - **版本溯源是自解释的**：`temporal_workflow_id` 的类型部分直接说明这份执行跑的是哪个 DSL 版本，排查时不必额外查表。
  - **新版本上线是纯增量**：新代码 + 新 workflow type 一起发，旧的不动；回滚等于把新 workflow type 从注册表里摘掉。
  - **不污染 DSL**：workflow type 只存在于平台内部翻译层，ADR-0004 决策 5 的"DSL 不出现 Temporal 概念"完整成立。
- **缺点**：
  - **代码存在重复**：两个 DSL 版本各自一份 workflow 实现，起步阶段是实打实的重复代码。
  - **worker 注册表变长**：每支持一个 DSL 版本就多一份注册项与一份要维护的实现。
  - **同版本内改逻辑仍然要用 `patched()`**：方案 A 解决的是**跨版本**的隔离，不解决**同版本内**的行为变更——后者仍必须遵守决策 4。
- **否决原因**：**不否决，即选定方案。** 它是唯一把 Temporal 的不可变约束正面编码进平台结构的做法；方案 B 在这一点上有结构性缺口（见下）。

### 方案 B：DSL 版本与 workflow 解耦（归一化中间表示）

- **做法**：workflow 代码只接受一个"归一化中间表示"（IR）；DSL 版本差异在**提交时**由翻译层归一化掉，翻译层自身的输出格式需要版本化。
- **优点**：
  - **workflow 代码只有一份**，没有重复实现，worker 注册表恒定。
  - **DSL 演进时，翻译层是唯一需要改的地方**，workflow 侧不动。
  - **DSL 语义与执行语义解耦**：DSL 可以自由演进出"引擎表达不了"的新特性，只要翻译层能把它压进 IR。
- **缺点**：
  - **归一化是有损的**。DSL 1.1 若新增了 1.0 没有的语义（哪怕是新增一个可选字段的**默认值**），把它压进 1.0 的 IR 就意味着**语义丢失**；要保真就得让 IR 也跟着长，那 IR 就退化成了"另一个 DSL"——只是换了个名字。真正的解耦要求 DSL 的每一次演进都**恰好**能被 IR 表达，这不是平台能强制的。
  - **IR 自身要有版本**，于是"版本"这件事被推后了一层而不是消除——IR 的版本与 DSL 的版本如何对应，仍是同一个问题的换皮。
  - **丢失的信息无法在执行期补回**：DSL 里被归一化掉的差异（哪怕只是一个超时默认值），执行期不再可见，事后排障时"这份 DSL 到底想表达什么"就不可知了。
- **否决原因**：它把"版本固定"这个难题从 workflow 侧挪到了 IR 侧，而 IR 侧并没有更容易——**IR 要么跟着长（等于方案 A 多了一层间接），要么有损（等于悄悄改变了用户写的东西）**。相比之下，方案 A 把版本边界放在**用户可见的 DSL 版本**上，边界与用户的认知一致，且 Temporal 的不可变约束天然落在边界上。

### 方案 C：不做版本化，DSL 只允许 `"1.0"`

- **做法**：把 OI-05 的保守默认正式化——DSL 永不演进，`schema_version` 永远是 `"1.0"`。
- **优点**：
  - **最简单**：只有一个 workflow type，一份实现，零版本管理。
  - **零重放风险**：不存在"新旧 DSL 共存"这个场景。
  - **DSL 演进这件事被推迟**，推迟期间不用付任何版本管理的成本。
- **缺点**：
  - **它没有回答 OI-05，只是把 OI-05 换了个问法**：OI-05 问的是"DSL 从 1.0 演进到 1.1 时三者如何共存"，方案 C 的答案是"不会有 1.1"。但 DSL 需要演进是**可预见的**——新增节点类型、新增 `retry_on` 语义、新增并行聚合方式，每一项都会要求 DSL 变化。到那时平台面对的是**同一个问题加上一个在跑的编排集群**。
  - **把"什么时候必须支持新版本"的风险留给未来**：OI-05 的截止时间是"M4 开工前"，方案 C 等于宣布"M4 之后再说"。
  - **不可审计**：决策台账上写"不演进"与写"演进时按 A 方案"，对读者的信息量完全不同——后者至少给出了未来该怎么做的指引。
- **否决原因**：它**回避**了决策而不是做出决策。OI-05 的治理规则（OQ-02）明确禁止"待定""以后再说"这类无主表述；方案 C 实质上就是"以后再说"的一种包装。本 ADR 采纳方案 A，正是因为它把这件事**一次性定死**并给出可执行的废弃流程（决策 7）。

---

## 影响与后果

### 正面

- **Temporal 的不可变约束被正面编码进平台结构**，而不是靠"大家记得别改旧代码"这种约定来维持。跨版本的隔离是**物理**的。
- **DSL 演进路径可预期**：新增一个 DSL 版本的动作被定义为"加枚举值 + 加一份 workflow 实现 + 注册"，三件事，不含隐式步骤。
- **重放事故的成因被收敛到一个可控点**：同版本内的行为变更只剩 `patched()` 一个口子，且它有明确的命名与评审要求。
- **版本溯源可回答**："这次执行跑的是哪个 DSL 版本"有确定的查法，且不依赖镜像里的冗余字段。
- **废弃流程是可执行的**：决策 7 的三条前置条件与三条后置行为，把"什么时候能删"从"看情况"变成"满足这三条就能删"。

### 负面 / 代价

- **重复实现**：每个 DSL 版本一份 workflow 实现。DSL 1.0 与 1.1 若只有小差异，也要写两份代码。缓解手段是**共享纯函数**（DSL 解析、图算法、节点语义），让差异只存在于"如何解释 DSL"这一层。
- **worker 注册表与发布流程变复杂**：新增一个 DSL 版本要同时改代码、注册表、Schema 枚举与文档，四处同步，漏一处就会出现"Schema 认了这个版本但 worker 没有实现"的空洞。
- **`patched()` 的评审负担**：它要求评审者判断"这次改动会不会改变既有分支判定结果"。这个判断在改动很小的时候很难一眼看出，漏加 `patched()` 的后果是生产环境的重放失败。
- **多版本并存期的排障成本**：一个集群里同时跑着 1.0 与 1.1 的 workflow，看到的日志与状态需要按版本区分，否则排障时会误判。
- **决策 5 的不可变性有代价**：用户改一行 DSL 就得新建一份编排，`uq_orchestrations_name_version` 下的编排数量会增长。这是有意的代价——**编排定义应当像代码提交一样被版本化**，而不是像配置一样被就地改写。

### 后续需要做的

1. **在 `docs/contracts/orchestration.schema.json` 追加平台规则 O-07**（决策 5 第 16 条），错误码 `10001`；并在 `docs/contracts/orchestration.md` §5 的标题（现为「平台规则 O-01 ~ O-06」）与正文补 O-07 条目。
2. **在 `docs/contracts/orchestration.md` §6 的映射表补一行**「`schema_version` → workflow type」，取值规则见决策 2 第 5 条；并在同节说明 ADR-0004 决策 5 的"DSL 不出现 Temporal 概念"仍然成立（workflow type 是平台内部派生值）。
3. **在 `docs/contracts/version-compat.md` 新增「编排 DSL 的版本兼容」一节**，内容为决策 6 的两套版本号分界表 + 决策 1 的支持集合语义 + 决策 7 的废弃流程；并把该文档 §1 的"三套版本号"扩展为四套、补一条"编排 DSL `schema_version` 与 Manifest `schema_version` **同名不同域**、不可互相推断"的禁令。
4. **在 `docs/conflict-ledger.md` 新增 C-116**，裁决内容为本 ADR 的九条决策，落点指向本 ADR、`orchestration.schema.json` 的 O-07、`orchestration.md` §5 / §6 与 `version-compat.md` 的新增章节。
5. **在 `docs/open-issues.md` 关闭 OI-05**（保留条目并标记"已裁决"，按规则 OQ-07 / OQ-10），填写「裁决 / 落地位置 / 当前状态」三行。
6. **在 `apps/orchestrator-service` 实现按 workflow type 的注册表**（决策 3 第 8 / 9 条），并为该注册表补单元测试：断言"每个 `schema_version` 都有且只有一个已注册实现"——这是防止"Schema 认了但 worker 没实现"的**唯一**有效守卫。
7. **在 `apps/orchestrator-service` 实现 DSL 版本的冻结校验**（决策 5），并补一条 lint 级别的守卫：编排更新路径上出现对 `dsl` 字段的写入即失败。
8. **为 `patched()` 的使用补一条评审清单条目**（决策 4）：凡改动 `apps/orchestrator-service` 的 workflow 实现，必须在 PR 描述中声明"本次改动是否影响既有分支判定结果"；影响则必须给出 `patch-id`。
9. **在 `docs/contracts/error-codes.yaml` 核对 `10001` 的 `details` 允许键**：`dsl.schema_version` 与 `dsl` 两个 `details.field` 取值需在允许集合内；不在则同步补齐（走 [ADR-0002](./0002-contract-freeze-and-single-source-of-truth.md) 的四步流程）。

---

## 修订记录

| 日期       | 修订内容                                                                                                                                                                                      | 依据                           |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| 2026-12-23 | 「相关」一行中 ADR-0009 的链接文件名修正为 `./0009-multi-tenant-rls-isolation.md`（原文误写 `0009-multi-tenant-rls-and-rls.md`，指向不存在的文件，触发链接门禁 L1）。**决策与备选方案未动**。 | 链接门禁 L1                    |
| 2026-12-23 | 「后续需要做的」第 3 条的"三套版本号扩展为四套"已按实际落地执行（`version-compat.md` §1 四行表 + 第四条禁令），第 4 / 5 条（C-116、OI-05 关闭）已完成，第 6 / 7 条仍是 M4 的实现工作。        | [C-116](../conflict-ledger.md) |
