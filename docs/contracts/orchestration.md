# 编排 DSL 契约

> 编排定义语言（DSL）的语义、校验规则，以及平台与 Temporal 的职责边界。

**真源状态**：本文档解释 `orchestration.schema.json` 的真源；
DSL 的**结构**以该 schema 为准，DSL 的**语义与校验规则**以本文档为准。

## 相关

- [错误码](./error-codes.md) —— 编排相关错误码
- [Manifest 契约](./agent-manifest.md) —— 被编排调用的智能体契约
- [状态机](../domain/state-machines.md) —— 编排执行状态机
- [冲突台账](../conflict-ledger.md) —— C-23 / C-41 / C-116 / C-119 / C-120 裁决
- [ADR-0017 编排 DSL 版本演进与 Temporal workflow 版本固定](../adr/0017-orchestration-dsl-version-and-workflow-pinning.md) —— DSL 版本固定规则与 `patched()` 收敛口

---

## 1. DSL 总览

编排 DSL 是描述一次**有向无环业务流程意图**的 JSON 文档。结构真源为
[`orchestration.schema.json`](./orchestration.schema.json)（`schema_version = "1.0"`）。

| 字段             | 类型      | 必填 | 语义                                                                                                                                                                      |
| ---------------- | --------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema_version` | `string`  | 是   | DSL 版本，取值由 `orchestration.schema.json` 的枚举锁定（当前 `"1.0"`）。不在枚举内 → `10001`（`details.field='dsl.schema_version'`）。平台必须同时支持枚举内的全部取值。 |
| `name`           | `string`  | 是   | 编排名，模式 `^[a-z][a-z0-9_-]{1,63}$`；同项目内唯一（唯一键 `lower(name)`，大小写不敏感）。                                                                              |
| `description`    | `string`  | 否   | 人类可读说明，≤1024 字符；仅供展示，不参与执行。                                                                                                                          |
| `variables`      | `object`  | 否   | 编排级变量声明，每项是一个对象（类型/默认值）。运行时由 `inputs` 注入。                                                                                                   |
| `inputs`         | `object`  | 否   | 编排入口参数定义，每项是一个对象（类型/必填性/默认值）。`run` 请求体的 `inputs` 须与之匹配。                                                                              |
| `nodes`          | `array`   | 是   | 节点列表，**1 ~ 200** 个；每节点必须声明 `id` 与 `type`。                                                                                                                 |
| `edges`          | `array`   | 是   | 边列表，**≤ 500** 条；每条边必须声明 `from` 与 `to`。                                                                                                                     |
| `timeout_ms`     | `integer` | 否   | 整个编排的执行时限，1000 ~ 86400000（24h）；超时后执行置 `timeout`。                                                                                                      |
| `retry`          | `object`  | 否   | 编排级默认重试策略（§2.9）；节点级 `retry` 优先。                                                                                                                         |
| `metadata`       | `object`  | 否   | 自由元数据，不参与执行语义。                                                                                                                                              |

**封闭模型（`additionalProperties: false`）**：DSL 根对象、节点对象、边对象及节点内嵌对象
（`agent` / `transform` / `subflow` / `retry`）均拒绝未声明字段。含义是 **DSL 未声明的字段一律拒绝**，
不做"先接受再说"：保存时返回 `10001 INVALID_PARAM`。画布、SDK、CLI 不得塞入自造字段
（如 `cron`、`temporal_task_queue`）；需要新能力时走契约变更流程扩充 schema。
节点与边上限是**单次保存**的上限：规模越大，图算法校验（§5）与工作流规模越大；超大编排应拆成
`subflow` 引用子编排，而不是把所有节点塞进一份 DSL。

**DSL 版本与不可变性（ADR-0017 / C-116）**：`schema_version` 是**规范版本**，与
`orchestrations.version`（作者递增的**业务版本**）**互不推断**。平台按 `schema_version` 派生
workflow type `agentvisor_orchestration__v<major>_<minor>`——该命名是**平台内部约定**，
**不写进 DSL、不暴露给用户**（ADR-0004 决策 5 仍然成立），并**按 workflow type 分别注册**执行器：
发布新 DSL 版本 = **新代码 + 新 workflow type 一起上线**，**旧实现必须保留**。
**已保存的 DSL 不可修改**——要改就新建编排；该约束落为 §5 的 **O-07**。

## 2. 节点类型（8 种）

节点 `id` 模式 `^[a-z][a-z0-9_]{0,63}$`（小写开头，可含数字与下划线，**不含连字符**）。
所有节点通用可选字段：`label`（≤128 字符，仅展示）、`input_map`、`output_map`、`retry`、
`timeout_ms`、`compensate_with`、`allow_dangerous`。

### 2.1 `agent` —— 调用智能体能力：调用已部署智能体的某个能力

- **必填**：`agent.agent_name`、`agent.capability`（schema `required`）；目标能力标记 `dangerous` 时须显式 `allow_dangerous: true`（默认 `false`）。
- **可选**：`agent.agent_id`、`agent.version`、`input_map`、`output_map`、`retry`、`timeout_ms`、`compensate_with`。
- **执行语义**：平台先按 O-05 确认引用存在，再按**灰度权重**路由到当前环境的 `enabled` 部署（`weight` 归一化加权随机，C-21），命中结果写入 `call_records`（`call_kind='orchestration'`），随后发起能力调用。`agent_id`/`version` **留空即走灰度路由**；路由决策留在平台侧，引擎只按平台给出的目标调用。
- **常见误用**：① 缺 `capability` → O-04；② `agent_id` 与 `capability` 属不同智能体 → O-05；③ 危险能力未置 `allow_dangerous` → 被治理拦截；④ 用 `agent_name` 指代某个**版本** → 版本必须用 `agent_id`/`version` 指定。

### 2.2 `condition` —— 条件分支：按表达式结果选择流转路径

- **必填**：`expr`（条件表达式，≤4096 字符）。
- **可选**：`branches`（分支名 → 目标节点 `id` 映射）、`cases`（显式分支列表，每项含 `when` 与 `to`）。
- **执行语义**：求值 `expr`；命中 `cases` 中第一条 `when` 为真的分支即流转到其 `to`；未命中任何 `cases` 时回退到 `branches` 映射。**`cases` 优先于 `branches`**：只要 `cases` 非空，`branches` 不参与判定。
- **常见误用**：① 同时写 `cases` 与 `branches` 却期望后者生效 → `cases` 胜出；② `to` 指向不存在的节点 → O-02；③ 指望平台校验 `expr` 的类型/字段 → 见 §3.3。

### 2.3 `parallel` —— 并行分支：一次启动多条子图并发执行

- **必填**：`parallel_branches`：**2 ~ 20** 个分支，每分支含 `id`（必填）、`nodes`（分支内节点 `id` 列表）、`edges`（分支内边引用列表）。
- **可选**：`aggregation`：`all` / `any` / `collect`（缺省按 `all`）。
- **执行语义**：分支的 `nodes`/`edges` 是对**顶层节点与边的引用**，节点与边仍定义在顶层；聚合语义见 §4。
- **常见误用**：① 只写 1 个分支 → schema 拒绝（`minItems: 2`）；② 把节点重复定义在顶层与分支内 → `id` 冲突；③ 用 `parallel` 表达互斥分支 → 应使用 `condition`。

### 2.4 `human_approval` —— 人工审批：挂起流程等待人工确认

- **必填**：`assignee`（审批人 OIDC `sub`）。
- **可选**：`approval_timeout_ms`（1000 ~ 604800000，即 1s ~ 7d）。
- **执行语义**：节点进入等待态并**持久化等待**（对应引擎的 Signal + 持久化等待，§6）；等待超时按超时失败处理。
- **常见误用**：① 写邮箱/工号而非 OIDC `sub` → 审批人无法解析；② 期望平台代为通知 → 通知不在 DSL 语义内；③ 用审批节点做机器判断 → 应使用 `condition`。

### 2.5 `delay` —— 延时等待：挂起指定时长后自动继续

- **必填**：`delay_ms`（0 ~ 604800000，即 0 ~ 7d）。
- **可选**：`output_map`（延时后透传/重塑输入）。
- **执行语义**：纯等待，不调用任何智能体，不产生业务副作用。
- **常见误用**：① 用 `delay` 轮询外部系统 → 应由被调智能体自行处理；② 用 `delay` 表达重试节奏 → 应使用 `retry`。

### 2.6 `transform` —— 数据变换：对上游数据做提取/渲染/查询

- **必填**：`transform.op` ∈ `{jsonpath, template, jq}`。
- **可选**：`transform.expr`（`jsonpath`/`jq` 用）、`transform.template`（`template` 用）。
- **执行语义**：`op` 决定算子；结果写入节点自身输出，后续节点经 `nodes.<id>.output.<key>` 引用。
- **常见误用**：① `op=jsonpath` 却只给 `template` → 无可执行表达式；② 用 `transform` 做分支判断 → 应使用 `condition`；③ 在 `transform` 中发起外部调用 → `transform` 是纯算子。

### 2.7 `subflow` —— 子编排调用：复用另一份编排定义

- **必填**：`subflow.name`（被引用编排的名）。
- **可选**：`subflow.input_map`（键 → 表达式）。
- **执行语义**：以 `input_map` 组装子编排的 `inputs` 并调用子编排；子编排输出作为本节点输出。
- **常见误用**：① 引用不存在的编排名 → 提交时失败；② 循环引用自身 → 引擎侧拒绝；③ 子编排规模大却不拆 → 应拆分以控制单份 DSL 规模。

### 2.8 `end` —— 终止节点：标记一条路径的结束

- **必填**：无（`id` 与 `type` 除外）。
- **可选**：`output_map`（决定该路径的最终输出）。
- **执行语义**：到达 `end` 即该路径结束；整个编排的最终输出由实际到达的 `end` 节点的 `output_map` 决定。
- **常见误用**：① 编排无 `end` → O-03；② 期望 `end` 必须唯一 → 允许多个（多路径终点），但至少一个；③ 在 `end` 之后还连边 → `end` 是终点，不再流出。

### 2.9 通用节点字段语义

| 字段              | 语义                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `input_map`       | 输入映射。键为**能力入参名**（`agent` 节点）或下游期望的参数名，值为表达式（§3）。未列出的入参按能力 `input_schema` 的可选/默认处理。 |
| `output_map`      | 输出提取。键为**输出变量名**，值为表达式；表达式从节点产出对象取值，映射结果成为该节点 `output`，供 `nodes.<id>.output.<key>` 引用。  |
| `timeout_ms`      | 节点级超时，100 ~ 86400000。与目标能力 Manifest 的 `runtime.timeout_ms`（100 ~ 600000）**取更严格者**。                               |
| `compensate_with` | 失败时执行的**补偿节点 `id`**；失败后编排定位到该节点并执行（对应引擎侧的补偿 Workflow/Activity，§6）。补偿必须幂等。                 |
| `retry`           | 节点级重试策略；缺省时继承编排级 `retry`。                                                                                            |

节点级 `retry` 子字段：`max_attempts`（1 ~ 10，默认 1，最大尝试次数含首次）、
`backoff_ms`（0 ~ 600000，默认 1000，首次退避基数）、`backoff_multiplier`（1 ~ 10，默认 2，退避倍数）、
`max_backoff_ms`（0 ~ 3600000，单次退避上限）、`retry_on`（整数数组，可重试的**平台错误码白名单**，
空数组表示仅重试码表中 `retryable=true` 的码）。

编排级 `retry` 只有 `max_attempts`（1 ~ 10，默认 2）与 `backoff_ms`（0 ~ 600000，默认 1000）。

## 3. 边与表达式方言

### 3.1 边

| 字段        | 必填 | 语义                                       |
| ----------- | ---- | ------------------------------------------ |
| `from`      | 是   | 起始节点 `id`。                            |
| `to`        | 是   | 目标节点 `id`。                            |
| `condition` | 否   | 边上的条件表达式；**为空表示无条件流转**。 |
| `label`     | 否   | 边标签，≤64 字符，仅供画布展示。           |

边表达"从 `from` 完成后可能流转到 `to`"。多个出边且带 `condition` 时，按求值顺序取**第一条**
条件为真的边；出边条件全为假时该路径不再流转（不自动回落）。边不隐含执行顺序——
顺序由可达性与条件共同决定。

### 3.2 表达式方言

表达式是**字符串**，采用 `{{ ... }}` 插值语法：

- 插值：`"订单 {{ inputs.order_id }} 需要复核"`
- 变量引用：`inputs.<name>`（入口参数，由 `run` 请求体 `inputs` 注入）、`variables.<name>`（编排级变量）、`nodes.<node_id>.output.<key>`（上游节点输出）。
- `transform` 节点内：`op=jsonpath`/`jq` 用 `transform.expr` 表达变换本身；`op=template` 用 `transform.template`，其中仍可嵌 `{{ }}` 插值。

### 3.3 谁负责校验表达式

**表达式的语法与求值由执行引擎负责，schema 不校验表达式语法。** `orchestration.schema.json` 对
`expr` / `input_map` / `output_map` 的值只做**字符串类型**约束（`expr` 额外限长 4096），不解析、不做类型检查。

平台只做**静态可解析性检查**：① `{{ }}` 插值是否配对、是否为空；② `inputs.x` / `variables.x` /
`nodes.<id>.output.<key>` 引用的名字是否存在（`nodes.<id>` 必须在 `nodes` 中，`inputs.x` 必须在
`inputs` 中声明）；③ `jq` / `jsonpath` 表达式能否被解析器解析。

**语义**正确性（类型是否匹配、路径是否有数据、jq 过滤结果是否为空）**不在静态检查范围**，只在运行期暴露。
静态检查失败返回 `10001 INVALID_PARAM`（字段级）或 `20001 MANIFEST_INVALID`（平台规则语义）。

## 4. 并行与聚合

`parallel` 节点的 `aggregation` 决定聚合语义与失败行为：

| 策略      | 语义                           | 失败行为                                              | 结果形态                                  |
| --------- | ------------------------------ | ----------------------------------------------------- | ----------------------------------------- |
| `all`     | 等待**全部**分支完成           | 任一分支失败即整体失败，并触发 `compensate_with` 补偿 | 按分支 `id` 组成的对象                    |
| `any`     | 首个**成功**分支即继续流转     | 失败分支不阻断；全部分支失败才整体失败                | 首个成功分支的结果                        |
| `collect` | 等待**全部**分支完成并收集结果 | 同 `all`：任一失败即整体失败并补偿                    | 按 `parallel_branches` 声明顺序排列的数组 |

`all` 与 `collect` 的差别只在**结果形态**（对象 vs 数组）；`aggregation` 缺省按 `all` 处理。
分支内部节点有自己的 `retry` / `timeout_ms`，聚合层不再叠加重试。

### 4.1 示例 DSL

```json
{
  "schema_version": "1.0",
  "name": "risk-review",
  "description": "并行做规则检查与人工复核",
  "inputs": { "order_id": { "type": "string" } },
  "nodes": [
    {
      "id": "gate",
      "type": "condition",
      "expr": "{{ inputs.order_id != '' }}",
      "cases": [{ "when": "true", "to": "fork" }]
    },
    {
      "id": "fork",
      "type": "parallel",
      "aggregation": "collect",
      "parallel_branches": [
        { "id": "rule", "nodes": ["rule_check"], "edges": ["rule_edge"] },
        { "id": "human", "nodes": ["ask_clerk"], "edges": ["ask_edge"] }
      ]
    },
    {
      "id": "rule_check",
      "type": "agent",
      "agent": { "agent_name": "risk-rule-engine", "capability": "check" },
      "input_map": { "order_id": "{{ inputs.order_id }}" },
      "output_map": { "hit": "{{ result.hit }}" },
      "retry": { "max_attempts": 3, "backoff_ms": 500, "retry_on": [30001, 30006] }
    },
    { "id": "ask_clerk", "type": "human_approval", "assignee": "u_9f3c1a", "approval_timeout_ms": 86400000 },
    { "id": "rule_edge", "type": "transform", "transform": { "op": "jsonpath", "expr": "$.hit" } },
    { "id": "ask_edge", "type": "transform", "transform": { "op": "jsonpath", "expr": "$.approved" } },
    { "id": "done", "type": "end", "output_map": { "result": "{{ nodes.fork.output }}" } }
  ],
  "edges": [
    { "from": "gate", "to": "fork" },
    { "from": "fork", "to": "done" },
    { "from": "rule_check", "to": "rule_edge" },
    { "from": "ask_clerk", "to": "ask_edge" },
    { "from": "rule_edge", "to": "done" },
    { "from": "ask_edge", "to": "done" }
  ],
  "timeout_ms": 3600000
}
```

示例中 `rule_edge` / `ask_edge` 作为分支内 `edges` 的引用，其**定义仍在顶层 `edges`**——
顶层 `edges` 是唯一的边定义处，分支只做引用。

## 5. 平台规则 O-01 ~ O-07

七条规则登记在 `orchestration.schema.json` 的 `x-platform-rules` 中。
**JSON Schema 不校验这些规则**：图算法（环检测、入度计算、跨部署解析）超出 JSON Schema 的表达能力，
schema 自己写明"DAG 校验由平台编排服务执行，JSON Schema 不做图算法"。因此由**平台编排服务**在
**保存 DSL 时**与**提交 workflow 时**各执行一次，失败统一返回 `20001 MANIFEST_INVALID`。

> **O-07 除外**：O-07 是**操作层**错误（不是"DSL 内容不合法"，而是"这份 DSL 不能改已存档的那份"），
> 返回 `10001 INVALID_PARAM`——理由与边界见 §5.7。

> **`20001 MANIFEST_INVALID` 在编排语境下的含义是"DSL 校验失败"**。该码在码表中属注册与生命周期
> 分区（HTTP 400，`details.errors` 逐条给出 JSON Pointer 路径与平台错误码），编排 DSL 校验失败**复用**
> 该码位。schema `x-platform-rules` 中登记的码值就是 `20001`，以 schema 为准，不另立新码。

### 5.1 O-01 图中不得有环

| 触发条件                         | 表达式                           | 错误码                   | 修复示例                                          |
| -------------------------------- | -------------------------------- | ------------------------ | ------------------------------------------------- |
| 存在从某节点出发能回到自身的路径 | `graph_is_acyclic(nodes, edges)` | `20001 MANIFEST_INVALID` | 把 `a → b → a` 改为 `a → b → c`，并新增汇合点 `c` |

### 5.2 O-02 所有边的 from/to 必须指向存在的节点

| 触发条件                                            | 表达式                                        | 错误码                   | 修复示例                                                                  |
| --------------------------------------------------- | --------------------------------------------- | ------------------------ | ------------------------------------------------------------------------- |
| 任一边的 `from` 或 `to` 不在 `nodes` 的 `id` 集合中 | `all(e.from in node_ids && e.to in node_ids)` | `20001 MANIFEST_INVALID` | 把 `{"from":"rule_check","to":"rule_edg"}` 的笔误改为真实节点 `rule_edge` |

### 5.3 O-03 至少一个 `end` 节点

| 触发条件                                  | 表达式                                  | 错误码                   | 修复示例                                                |
| ----------------------------------------- | --------------------------------------- | ------------------------ | ------------------------------------------------------- |
| `nodes` 中 `type == 'end'` 的节点数量为 0 | `count(nodes where type == 'end') >= 1` | `20001 MANIFEST_INVALID` | 新增 `{"id": "done", "type": "end"}` 并从末节点连边到它 |

说明：允许多个 `end`（多路径终点），但**至少要有一个**。

### 5.4 O-04 `type=agent` 必须声明 `agent.agent_name` 与 `agent.capability`

| 触发条件                                                                 | 表达式                                                                    | 错误码                   | 修复示例                                                                |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------- |
| 存在 `type == 'agent'` 且 `agent` 为空，或 `agent.capability` 为空的节点 | `all(n.type == 'agent' => n.agent != null && n.agent.capability != null)` | `20001 MANIFEST_INVALID` | 补全 `agent: {"agent_name": "risk-rule-engine", "capability": "check"}` |

说明：`agent` 对象已在 schema 层用 `required` 声明两字段，但"仅 `type=agent` 才要求 `agent`"的
**跨类型条件必填**由本规则兜底。

### 5.5 O-05 `agent_name + capability` 必须存在于目标项目已部署的智能体中

| 触发条件                                                                                       | 表达式                                                         | 错误码                   | 修复示例                                                                                 |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------- |
| `type=agent` 节点的 `agent_name` + `capability` 在**目标项目、目标环境**的已部署智能体中查不到 | `resolve(n.agent) exists in deployments(project, environment)` | `20001 MANIFEST_INVALID` | 按 Manifest `capabilities[].name` 的准确拼写修正能力名；智能体未部署到该环境时先完成部署 |

说明：本规则需访问部署数据，属**跨资源校验**，JSON Schema 无从表达。

### 5.6 O-06 入口节点集合 = 入度为 0 的节点

| 触发条件                                                                      | 表达式                                   | 错误码                   | 修复示例                                                      |
| ----------------------------------------------------------------------------- | ---------------------------------------- | ------------------------ | ------------------------------------------------------------- |
| 平台计算出的入口节点集合与 DSL 声明的入口不一致，或存在多个互不相连的起始子图 | `entry_nodes = nodes with indegree == 0` | `20001 MANIFEST_INVALID` | 用一条汇合节点把孤立起点连起来，使全图只有一个入度为 0 的节点 |

规则错误以 `data.errors[]` 逐条返回，形如 `{"rule_id": "O-02", "node_id": "rule_edge", "message": "边的 to 指向不存在的节点 rule_edg"}`。

### 5.7 O-07 已保存的 DSL 不可修改

| 触发条件                                              | 表达式                       | 错误码                | 修复示例                                                             |
| ----------------------------------------------------- | ---------------------------- | --------------------- | -------------------------------------------------------------------- |
| 对**已保存**的编排提交一份与存档 `dsl` **不同**的 DSL | `saved_dsl == submitted_dsl` | `10001 INVALID_PARAM` | 新建一份编排提交修订；已保存的那份**保持原样**，平台**不**做自动迁移 |

**为什么是"拒绝"而不是"就地改"**（ADR-0017 决策 5）：平台按 `dsl.schema_version` 派生 workflow type
（§6），而 Temporal 的 workflow 代码**不可变**——重放历史事件时要求判定逻辑与当时一致。
就地修改一份已保存的 DSL，会让**同一 workflow type** 在不同时间点承载不同语义，
历史重放必然出现"当时判定为真、现在判定为假"的分歧。因此：

① **已保存的 DSL 不可修改**，要改就**新建编排**；
② 同一 `dsl.schema_version` 内的**行为**变更（不是 DSL 内容变更）**必须**包在 Temporal
`patched("<patch-id>")` 里，`patch-id` **全局唯一**且**一经发布不得改写**（ADR-0017 决策 4）；
③ 同一 DSL 版本内的新增行为**不得**改变既有分支的判定结果——PR 描述须显式声明这一点。

**规则错误码位**：`10001 INVALID_PARAM`，`details.field='dsl'`（缺省）或
`details.field='dsl.schema_version'` + `details.supported`（版本不在枚举内）。
O-07 与 O-01 ~ O-06 的 `20001 MANIFEST_INVALID` **不同**：后者是"这份 DSL 不合法"，
前者是"这份 DSL 不能覆盖已存档的那份"。

## 6. 与 Temporal 的映射边界（ADR-0004）

**平台只负责 DSL 的定义、校验与执行态展示；实际执行由 Temporal Workflow 承载。**
平台不实现自己的 DAG 调度引擎，也不做自研降级执行。

| DSL 概念          | Temporal 概念                                              | 说明                                                                                                                                                                                     |
| ----------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema_version`  | workflow type `agentvisor_orchestration__v<major>_<minor>` | **平台内部派生值**——由 `schema_version` 推导，**不写进 DSL、不暴露给用户**（ADR-0017 决策 2）；平台**按 workflow type 分别注册**执行器，发布新版本即发布新 workflow type，旧实现必须保留 |
| `nodes[]`         | Workflow Task / Activity                                   | 每节点是一次 Activity；节点编排逻辑在 Workflow 代码中确定性执行。                                                                                                                        |
| `edges[]`         | 信号 / 条件流转                                            | 边条件在 Workflow 内求值决定下一节点；不暴露为平台 API。                                                                                                                                 |
| `human_approval`  | Signal + 持久化等待                                        | 等待外部信号，等待状态由引擎事件历史持久化。                                                                                                                                             |
| `delay`           | Timer                                                      | 延时由引擎定时器实现，进程重启不丢。                                                                                                                                                     |
| `retry`           | RetryPolicy                                                | `max_attempts`/`backoff_ms`/`backoff_multiplier`/`max_backoff_ms` 翻译为引擎重试配置；`retry_on` 翻译为错误码白名单。                                                                    |
| `compensate_with` | 补偿 Workflow / Activity                                   | 失败后定位到补偿节点并触发；补偿必须幂等。                                                                                                                                               |
| `parallel`        | 并行 Activity / Child Workflow                             | `aggregation` 由平台的节点执行器实现为聚合语义。                                                                                                                                         |
| `subflow`         | Child Workflow                                             | 子编排作为子工作流调用。                                                                                                                                                                 |
| `transform`       | Activity（纯函数）                                         | 无外部副作用。                                                                                                                                                                           |
| `timeout_ms`      | Workflow / Activity 超时                                   | 与 Manifest `runtime.timeout_ms` 取更严格者。                                                                                                                                            |

**平台不暴露的能力**：不提供 signal / query / terminate / 重放等 Temporal 内部操作 API；
`run` 语义收窄为**向 Temporal 提交 workflow**，返回 `{workflow_id, run_id}`（C-41），不等待执行完成，
也不在请求内执行任何节点；对外只暴露只读 `GET /v1/projects/{project_id}/orchestrations/{orc_id}/executions`，
返回从 Temporal 读回的执行态镜像；DSL 中**不出现任何 Temporal 概念**（schema `description` 明文约束），
翻译规则不写进 DSL；灰度路由决策留在平台侧（§2.1）；编排内链路以 W3C `traceparent` 续接 workflow span（C-09）。

**workflow type 是平台内部派生值，不属于"DSL 概念面"**（ADR-0017 决策 2）——
ADR-0004 决策 5（DSL 中不出现任何 Temporal 概念）仍然成立：`schema_version` 是平台自己的规范版本，
把它映射成 workflow type 是平台的内部实现细节，用户写 DSL 时既不需要知道、也不能指定。

## 7. 执行态镜像字段说明

平台在 `orchestration_executions` 中保存**执行态镜像**（C-23）。镜像**最终一致**，
**权威状态在 Temporal**；平台库不是执行的真相来源。

| 字段                         | 类型        | 说明                                                                                                         |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------ |
| `id`                         | `string`    | 执行记录 ID，前缀 `exec_`（见 [术语表](../glossary.md)）。                                                   |
| `orchestration_id`           | `string`    | 所属编排 ID，前缀 `orc_`。                                                                                   |
| `temporal_run_id`            | `string`    | Temporal 运行 ID，平台与引擎状态的关联键。                                                                   |
| `status`                     | `enum`      | `running` / `completed` / `failed` / `canceled` / `timeout`（见 [状态机 §9](../domain/state-machines.md)）。 |
| `trace_id`                   | `string`    | 关联的 `tr_<ULID26>`，与编排内 span 续接（C-09）。                                                           |
| `inputs`                     | `object`    | 本次执行实际注入的入口参数。                                                                                 |
| `outputs`                    | `object`    | 最终输出（由到达的 `end` 节点 `output_map` 决定）。                                                          |
| `error_code`                 | `integer`   | 失败时的平台错误码；成功时为空。                                                                             |
| `error_message`              | `string`    | 失败时的可读原因。                                                                                           |
| `node_states[]`              | `array`     | 逐节点执行态（见下）。                                                                                       |
| `started_at` / `finished_at` | `date-time` | 起止时间；未结束时 `finished_at` 为空。                                                                      |

`node_states[]` 元素：`node_id`（对应 DSL 节点 `id`）、`status`
（`pending` / `running` / `succeeded` / `failed` / `skipped` / `canceled`）、
`started_at` / `finished_at`（节点起止时间）、`error_code`（节点失败时的平台错误码）。

**`node_states` 必须能定位失败原因**：失败节点必须带 `error_code`，未执行的节点标 `skipped`，
从而能回答"在哪个节点、因何而失败"。

### 7.1 `GET .../executions` 响应示例

```http
GET /v1/projects/proj_x/orchestrations/orc_01HZY8QK5M3N7P2R4T6V8X0B2D/executions?page=1&page_size=20
```

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "items": [
      {
        "id": "exec_01HZY9M4R6T8V0X2Z4A6C8E0G2",
        "orchestration_id": "orc_01HZY8QK5M3N7P2R4T6V8X0B2D",
        "temporal_run_id": "b3a1c8f2-9d47-4e15-8c0a-2f6b71d9e4aa",
        "status": "failed",
        "trace_id": "tr_01HZY9M3Q5R7T9V1X3Z5B7D9F1H",
        "inputs": { "order_id": "ORD-2026-000123" },
        "outputs": {},
        "error_code": 30001,
        "error_message": "智能体 risk-rule-engine 离线（心跳超时）",
        "node_states": [
          {
            "node_id": "gate",
            "status": "succeeded",
            "started_at": "2026-12-12T10:00:00Z",
            "finished_at": "2026-12-12T10:00:00Z"
          },
          {
            "node_id": "fork",
            "status": "succeeded",
            "started_at": "2026-12-12T10:00:01Z",
            "finished_at": "2026-12-12T10:00:01Z"
          },
          {
            "node_id": "rule_check",
            "status": "failed",
            "started_at": "2026-12-12T10:00:01Z",
            "finished_at": "2026-12-12T10:00:16Z",
            "error_code": 30001
          },
          { "node_id": "rule_edge", "status": "skipped" },
          { "node_id": "ask_clerk", "status": "running", "started_at": "2026-12-12T10:00:01Z" },
          { "node_id": "done", "status": "skipped" }
        ],
        "started_at": "2026-12-12T10:00:00Z",
        "finished_at": "2026-12-12T10:00:16Z"
      }
    ]
  }
}
```

> 镜像最终一致：上例中 `ask_clerk` 仍为 `running`、`done` 为 `skipped`，但 `status` 已是 `failed`——权威状态以 Temporal 为准，平台读数可能短暂滞后。

## 8. DSL 校验 API 用法

### 8.1 `POST /v1/projects/{project_id}/orchestrations/{orc_id}/validate`

编排画布**保存前必须通过此校验**。请求体可选携带待校验的 DSL 草稿；不携带时校验已保存版本。

请求体形如 `{"dsl": { ... }}`——**只有 `dsl` 一个键**，出现其它键 → `10001 INVALID_PARAM`
（`details.field='body'`）。携带 `dsl` 时按**草稿**校验：**不落库**、不改编排、不写审计、不改状态；
草稿走**与保存路径完全相同**的校验管线（O-01 ~ O-07），不存在"草稿能过、保存不过"的双实现（C-120）。

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "valid": false,
    "errors": [
      { "rule_id": "O-02", "node_id": "rule_edge", "message": "边的 to 指向不存在的节点 rule_edg" },
      {
        "rule_id": "O-05",
        "node_id": "rule_check",
        "message": "项目 proj_x 环境 dev 中不存在 agent_name=risk-rule-engine 的 capability=check"
      }
    ]
  }
}
```

| 字段                    | 说明                                                          |
| ----------------------- | ------------------------------------------------------------- |
| `data.valid`            | 布尔。为 `true` 时 `errors` 为空。                            |
| `data.errors[].rule_id` | JSON Schema 错误记为 `SCHEMA`，平台规则记为 `O-01` ~ `O-07`。 |
| `data.errors[].node_id` | 出错节点 `id`；与节点无关的错误（如整体缺 `end`）为空串。     |
| `data.errors[].message` | 人类可读说明。                                                |

**保存前必须满足的约束**：① JSON Schema 全部通过（结构、类型、`required`、取值域、封闭模型）；
② O-01 ~ O-07 全部通过；③ 表达式静态可解析性检查通过（§3.3）；④ `agent` 节点引用的能力存在
（O-05），且危险能力已显式 `allow_dangerous: true`。校验接口**不落库**，只有
`createOrchestration` / `updateOrchestration` 才会写入 DSL。

### 8.2 `POST /v1/projects/{project_id}/orchestrations/{orc_id}/run`

```http
POST /v1/projects/proj_x/orchestrations/orc_01HZY8QK5M3N7P2R4T6V8X0B2D/run
Content-Type: application/json

{ "inputs": { "order_id": "ORD-2026-000123" }, "idempotency_key": "run-20261212-0001" }
```

成功返回 `202 Accepted`：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "workflow_id": "risk-review",
    "run_id": "b3a1c8f2-9d47-4e15-8c0a-2f6b71d9e4aa",
    "execution_id": "exec_01HZY9M4R6T8V0X2Z4A6C8E0G2"
  }
}
```

| 字段           | 说明                                                                      |
| -------------- | ------------------------------------------------------------------------- |
| `workflow_id`  | Temporal 工作流标识（对应 `orchestrations.temporal_workflow_id`）。       |
| `run_id`       | 本次运行的 Temporal 运行 ID（对应 `orchestrations.temporal_run_id`）。    |
| `execution_id` | 平台侧执行态镜像记录 ID（`exec_` 前缀），用于 `GET .../executions` 查询。 |

`202` 表示"已提交"，**不表示执行完成**；结果通过 `GET .../executions` 轮询读取。
重复提交同一 `idempotency_key` 不得产生第二次执行。

### 8.3 引擎不可用：`50008 TEMPORAL_UNAVAILABLE`

Temporal 服务不可用或提交 workflow 失败时，`run` 返回 HTTP `503`：

```json
{
  "code": 50008,
  "message": "orchestration engine unavailable",
  "details": { "operation": "start_workflow" }
}
```

| 项          | 值                                                                           |
| ----------- | ---------------------------------------------------------------------------- |
| 错误码      | `50008 TEMPORAL_UNAVAILABLE`                                                 |
| HTTP        | `503`                                                                        |
| 分区        | `platform`                                                                   |
| `retryable` | `true`（客户端可在熔断阈值内重试）                                           |
| `fatal`     | `true`（编排无法开始）                                                       |
| `details`   | 字段 `operation`，标识失败的操作（如 `start_workflow`、`query_execution`）。 |

**平台不做自研降级执行**：引擎不可用时返回 `503`，而不是悄悄用自研调度器跑起来——
两条执行路径的语义不一致是编排系统最经典的故障源。

### 8.4 相关错误码速查

| 码      | 常量                     | 场景                                                                         |
| ------- | ------------------------ | ---------------------------------------------------------------------------- |
| `20001` | `MANIFEST_INVALID`       | DSL 校验失败（JSON Schema 或 O-01 ~ O-06）；编排语境下含义为"DSL 校验失败"。 |
| `10001` | `INVALID_PARAM`          | 请求参数不合法（如 `inputs` 不符合 `inputs` 声明）。                         |
| `50008` | `TEMPORAL_UNAVAILABLE`   | 编排引擎不可用，编排无法提交或查询执行态。                                   |
| `50001` | `INTERNAL_ERROR`         | 未分类的平台内部异常，须记录 `trace_id` 与堆栈。                             |
| `20014` | `AGENT_DISABLED`         | 目标部署处于 `disabled` 期望态，调用被拒。                                   |
| `30001` | `AGENT_OFFLINE`          | 目标部署运行态离线。                                                         |
| `30002` | `AGENT_TIMEOUT`          | 能力调用超时。                                                               |
| `30003` | `CAPABILITY_UNSUPPORTED` | 智能体不具备该能力。                                                         |
| `30006` | `AGENT_OVERLOADED`       | 达到并发上限。                                                               |
| `30009` | `TASK_TIMEOUT`           | 异步任务超过最长执行时限。                                                   |

完整码表见 [错误码真源](./error-codes.yaml)。
