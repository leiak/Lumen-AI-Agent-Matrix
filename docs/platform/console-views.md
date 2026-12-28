# 控制台视图字段契约

> **文档编号**：PLAT-VIEW-001
> **版本**：v1.0
> **状态**：冻结（受 ADR-0002 契约冻结机制约束）
> **真源定位**：**视图层字段契约的真源**。凡"控制台上某个位置显示什么值、从哪里取"的问题，以本文为准。
> **依赖真源**：
>
> - 接口形状与响应结构 → [`docs/contracts/openapi.yaml`](../contracts/openapi.yaml)
> - 错误码 → [`docs/contracts/error-codes.yaml`](../contracts/error-codes.yaml)
> - 期望态 / 观测态定义 → [`docs/domain/state-machines.md`](../domain/state-machines.md)
> - 权限点与认证主体 → [`docs/security/roles-permissions.md`](../security/roles-permissions.md)
> - 端点清单 → [`docs/contracts/api-index.md`](../contracts/api-index.md)
> - 生命周期与漂移 → [`docs/domain/lifecycle-and-drift.md`](../domain/lifecycle-and-drift.md)
>
> **视觉层（配色 / 图表 / 栅格 / 空态 / 大屏 / a11y / i18n）** → [`console-visual-spec.md`](./console-visual-spec.md)

---

## 0. 本文解决什么问题

控制台最容易出的三类问题，本文逐条封死：

| 问题                                   | 本文的封死方式                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------ |
| 前端要画的字段，后端接口里根本没有     | 每张表都标 **来源端点 + 来源 schema 字段路径**；§14 给出**反向覆盖率**统计与核验脚本 |
| 前端自己"算"出了状态，与后端口径不一致 | §13 列出全部**派生字段**及其计算式，后端算、前端只渲染                               |
| 同一个概念在两个页面显示不同           | §2.5 规定**同一字段在全局只有一种呈现**，§2.6 规定**期望态/观测态必须分列**          |

**核心约束（规则 CV-01）**：**控制台不得持有业务口径**。凡是"求和 / 排序 / 状态判定 / 比例换算"的字段，一律由后端在响应里算好（`Overview.success_rate`、`AgentSummary.runtime_status`、`AgentSummary.weight` 都是后端字段）。前端允许做的只有：**格式呈现、排序请求、分页请求、筛选请求**。

---

## 1. 视图清单与路由

| 视图       | 编号  | 路由                                                              | 权限点                      | 主数据端点                                                             |
| ---------- | ----- | ----------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------- |
| 项目概览   | V-01  | `/projects/:projectId/overview`                                   | `project:overview_read`     | `GET /v1/projects/{project_id}/overview`                               |
| 智能体列表 | V-02  | `/projects/:projectId/agents`                                     | `agent:read`                | `GET /v1/projects/{project_id}/agents`                                 |
| 智能体详情 | V-03  | `/projects/:projectId/agents/:agentId`                            | `agent:read`                | `GET /v1/projects/{project_id}/agents/{agent_id}`                      |
| 拓扑视图   | V-04  | `/projects/:projectId/topology`                                   | `topology:read`             | `GET /v1/projects/{project_id}/topology`                               |
| 调用记录   | V-05  | `/projects/:projectId/calls`                                      | `call:read`                 | `GET /v1/projects/{project_id}/calls`                                  |
| 调用链路   | V-05b | `/projects/:projectId/calls/:traceId`                             | `call:trace_read`           | `GET /v1/calls/{trace_id}`                                             |
| 异步任务   | V-06  | `/projects/:projectId/tasks/:taskId`                              | `task:read`                 | `GET /v1/tasks/{task_id}`                                              |
| 告警中心   | V-07  | `/projects/:projectId/alerts`                                     | `alert:read`                | `GET /v1/projects/{project_id}/alerts`                                 |
| 告警规则   | V-07b | `/projects/:projectId/alert-rules`                                | `alert_rule:read`           | `GET /v1/projects/{project_id}/alert-rules`                            |
| 审计日志   | V-08  | `/projects/:projectId/audit-events`                               | `audit:read`                | `GET /v1/projects/{project_id}/audit-events`                           |
| 编排定义   | V-09  | `/projects/:projectId/orchestrations`                             | `orchestration:read`        | `GET /v1/projects/{project_id}/orchestrations`                         |
| 编排执行   | V-09b | `/projects/:projectId/orchestrations/:orchestrationId/executions` | `orchestration:read`        | `GET /v1/projects/{project_id}/orchestrations/{orc_id}/executions`     |
| 注册向导   | V-10  | `/projects/:projectId/agents/register`                            | `agent:register`            | `POST /v1/projects/{project_id}/agents/validate` → `POST .../register` |
| 项目设置   | V-11  | `/projects/:projectId/settings`                                   | `project:read`              | `GET /v1/projects/{project_id}`                                        |
| 环境设置   | V-11b | `/projects/:projectId/environments`                               | `env:read`                  | `GET /v1/projects/{project_id}/environments`                           |
| 成员管理   | V-11c | `/projects/:projectId/members`                                    | `member:read`               | `GET /v1/projects/{project_id}/members`                                |
| 实时事件流 | V-12  | `/projects/:projectId/events`                                     | `event:stream`              | `GET /v1/projects/{project_id}/events/stream`（SSE）                   |
| 自举凭证   | V-13  | `/projects/:projectId/bootstrap-credentials`                      | `bootstrap_credential:read` | `GET /v1/projects/{project_id}/bootstrap-credentials`                  |

> **规则 CV-02**：视图与端点**一对一**。本文 §14 给出完整对照，任何新增端点若没有对应视图（或不属于本文覆盖范围，如机器对机器端点）必须在 §14 的"非控制台端点"清单中显式列出。
>
> **编排的路由补充**：编排的**详情**与**执行记录**是**同一个页面**——
> `/projects/:projectId/orchestrations/:orchestrationId`；`/projects/:projectId/orchestrations/:orchestrationId/executions`
> 是同一页面的**执行记录区**深链（V-09b）。一个端点对一个视图的约束（CV-02）不受影响：
> 详情端点与执行记录端点各有各的视图，只是**画在同一张页面上**（详见 §11.2）。

---

## 2. 全局约定

### 2.1 响应包络与取值路径

所有控制台数据端点返回统一包络（[`response-envelope.md`](../contracts/response-envelope.md)）：

```
{ code, message, data, trace_id, request_id, timestamp, details? }
```

本文所有"来源 schema 字段路径"均以 **`data.`** 为根书写，例如：

- `data.id`
- `data.items[].id`
- `data.capabilities[].name`
- `data.data`（双层 data：错误包络里的 `data` 恒为 `null`，见 [`response-envelope.md`](../contracts/response-envelope.md)）

**字段路径记法**：

| 记法                         | 含义                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------- |
| `data.<字段>`                | 对象顶层字段                                                                     |
| `data.items[]`               | 数组的元素（下同，不再逐层展开数组下标）                                         |
| `data.items[].<字段>`        | 数组元素上的字段                                                                 |
| `data.<字段>{}`              | 自由形状对象（`additionalProperties: true`），其内部键**不固定**，字段路径止于此 |
| `data.<字段>[]` + 具名子字段 | 自由形状数组元素，其内部键按属性字典渲染                                         |

> **规则 CV-03**：**具名对象数组**（如 `data.capabilities[]`）的元素必须有**具名子字段**，前端可以逐字段写 TypeScript 类型。**自由形状对象数组**（如 `data.top_errors[]`、`data.series[]`、`data.spans[]`）的元素内部键不固定，前端**必须**按"至少含哪些键"的宽松类型处理，缺失键按 §2.4 的缺省规则处理。

### 2.2 全局错误处理（所有视图共用）

| 场景     | 触发                                       | 控制台行为                                                      |
| -------- | ------------------------------------------ | --------------------------------------------------------------- |
| 401      | `code=40100` / token 失效                  | 跳登录页，带 `return_to`；不弹 toast                            |
| 403      | `code=40300` / 权限不足                    | 视图进入"无权限"空态；**隐藏**具体资源名，不泄露存在性          |
| 404      | `code=40400`                               | 视图进入"资源不存在或已删除"空态                                |
| 409      | `code=40900` 族                            | 表单区保留用户输入，顶部横幅展示 `message` + `details`          |
| 429      | `code=10006`（速率）/ `code=40007`（配额） | 顶部横幅 + 倒计时；**禁用**提交按钮至 `Retry-After` 秒后        |
| 5xx      | `code=50000` 族                            | 全屏错误态 + `trace_id` 复制按钮 + "重试"                       |
| 网络中断 | 无响应                                     | 保留上一次成功数据，顶部黄条"连接已断开，显示的是 X 秒前的数据" |

> **规则 CV-04**：**任何错误态都必须展示 `trace_id`**（`data.trace_id`）。用户报障时凭 `trace_id` 定位，平台侧不得要求用户复述错误文案。

### 2.3 权限门控（字段级）

不同角色能看到**不同的视图**，但**同一个视图内不隐藏单个字段**（避免"半张表"的认知负担）。唯一例外是**凭证类字段**，永远只显示 `key_prefix`，任何角色都不显示明文（[`secrets-management.md`](../engineering/secrets-management.md)）。

| 角色            | 可达视图                                                                                                                                                                | 写动作                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `project_owner` | **全部 18 个视图**                                                                                                                                                      | 全部写动作（含 `project:delete`、`bootstrap_credential:*`）      |
| `project_admin` | 全部 18 个视图**除 V-13**（`bootstrap_credential:*` 只授予 `project_owner`，RP-14）                                                                                     | 全部写动作**除** `project:delete` 与 `bootstrap_credential:*`    |
| `operator`      | V-01 / V-02 / V-03 / V-04 / V-05 / V-05b / V-06 / V-07 / V-07b / V-08 / V-09 / V-09b / V-11 / V-11b / V-12                                                              | V-11 / V-11b **只读**（`project:update` / `env:*` 不在其权限内） |
| `developer`     | V-01 / V-02 / V-03 / V-04 / V-05 / V-05b / V-06 / V-09 / V-09b / V-10 / V-11 / V-11b / V-12                                                                             | V-10（`agent:register`）、V-11 / V-11b **只读**                  |
| `invoker`       | **仅** V-05 / V-05b / V-06，且 `data.items[]` 只含 `caller_id = ctx.subject` 的记录（服务端强制过滤，见 [`roles-permissions.md`](../security/roles-permissions.md) §4） | 无                                                               |
| `viewer`        | V-01 / V-02 / V-03 / V-04 / V-07 / V-09 / V-09b / V-11 / V-11b / V-12                                                                                                   | 无（全部只读）                                                   |

> **不可达 ≠ 隐藏**：上表说"可达"，指的是**服务端**会不会放行这个权限点
> （[`roles-permissions.md`](../security/roles-permissions.md) §6 的角色 × 权限点速查是唯一真源）。
> 前端**不**据此隐藏**单个字段**——那是 §2.3 的前半句；整页的可达性由服务端裁决，
> 前端只负责**不渲染无权项**（VS-16）。
>
> **为什么 `project_admin` 看不到 V-13**：`bootstrap_credential:read` / `:create` /
> `:revoke` 三个权限点**只授予 `project_owner`**（RP-14）——签发出去的是一把
> **租户级**、可转交他人的长期共享秘密，其授权面**大于**"在本项目里注册智能体"，
> 因此要求**项目最终责任人**签发。
>
> **为什么 `operator` 看不到 V-11c**：`member:read` / `:write` / `:delete` 三个权限点
> **只授予 `project_owner` 与 `project_admin`**——成员名册本身是敏感面。
>
> **当前实现的取舍**：侧导航**按权限过滤**（VS-16）依赖 JWT 里的角色 claim，而该
> claim 目前**还不存在**（后端未读、前端拿不到）。所以导航暂时只渲染**已实现**的
> 视图——这是"不渲染无权项"的一个保守子集，而不是"全部渲染再按权限置灰"。
>
> **批次 A ~ E 落地后的现状**：§1 的 **18 个视图已全部实现**，于是"已实现"这个集合
> 已经等于全部视图——侧栏的 **14 个入口全部可见**（其余 **4 个**是详情页：V-03 /
> V-05b / V-06 / V-09b，从各自的列表页**钻取**进入，不单独占导航位）。这是
> "**渲染全部 + 服务端裁决**"，**不是**"渲染全部 + 按权限置灰"；真正的按权限过滤
> 仍要等后端把角色 claim 放进 JWT。

> **规则 CV-05**：`invoker` 的数据范围过滤**必须由服务端完成**（`call_records.caller_id = ctx.subject`），前端**不得**拿到全量后再过滤——那会泄露他人调用数据。

### 2.4 缺省与空值呈现

| 字段缺失        | 呈现                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------- |
| 字段值为 `null` | 渲染为 `—`（em dash），不使用"null"字样、不使用空单元格                                        |
| 数值字段为 `0`  | 渲染 `0`，**不**渲染 `—`（0 是有效值，与缺失必须可区分）                                       |
| 数组为空        | 渲染空态组件（见 [`console-visual-spec.md`](./console-visual-spec.md) §5），**不**渲染空白容器 |
| 对象字段缺失    | 整块区块不渲染，并在控制台记录一条"字段缺失"埋点（字段名 + 端点 + trace_id）                   |

> **规则 CV-06**：**0 与缺失必须视觉可区分**。这直接决定了：`success_rate=0`（全失败）显示 `0%` 并标红；`success_rate` 缺失显示 `—` 并标灰。两者绝不混淆。

### 2.5 全局唯一呈现（同一字段只一种画法）

| 概念       | 全局呈现                                                               | 禁止                                                          |
| ---------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| 智能体名称 | `display_name`，为空时回落 `name`                                      | 不允许某些页面显示 `name`、另一些显示 `display_name`          |
| 智能体状态 | **两列并排**：`期望态`（`status`）+ `观测态`（`runtime_status`）       | 不允许合并成一个"状态"列（违反 LF-12）                        |
| 智能体 ID  | `id`，等宽字体，前 8 字符 + `…` + 后 4 字符，hover 显示全值，可复制    | 不允许只显示前缀                                              |
| 版本       | `version`（semver 串）                                                 | 不允许用 `version_id` 代替展示                                |
| 时间       | 本地时区 + `YYYY-MM-DD HH:mm:ss`，hover 显示 ISO-8601 原文             | 不允许只显示"3 分钟前"作为唯一形态（审计/调用页禁用相对时间） |
| 耗时       | `duration_ms` 毫秒，小于 1000 显示 `N ms`，大于等于 1000 显示 `N.NN s` | 不允许混用秒/毫秒单位                                         |
| 比例       | 百分比，两位小数                                                       | 不允许 0~1 与 0~100 两种画法                                  |
| 权重       | 整数原样（`weight`），展示为 `weight / 10000` 的百分比                 | 见 §13.4                                                      |

### 2.6 期望态 / 观测态双列（LF-12 的具体落地）

每个"智能体状态"位置**必须**渲染为两列：

| 列     | 字段                  | 取值域                                                     | 语义                                                                           |
| ------ | --------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 期望态 | `data.status`         | `active` / `archived` / `deleted`                          | 目录对象的**期望**存活状态（[state-machines §2](../domain/state-machines.md)） |
| 观测态 | `data.runtime_status` | `online` / `degraded` / `offline` / `disabled` / `unknown` | 由 `deployment.status` + `instance.health_status` 合成（§13.1）                |

> **规则 CV-07**：两列**必须使用不同色系**（具体色值见 `console-visual-spec.md` §3.3），**不得**用同一颜色的深浅表示。期望态是"人设置的"，观测态是"机器看到的"。

### 2.7 枚举取值（全局）

控制台展示的一切**枚举值**（徽章文案、筛选选项、状态映射）都必须**逐字**取自契约
（[`../contracts/openapi.yaml`](../contracts/openapi.yaml)）中对应属性的 `enum`：

| 层       | 规则                                                                                 |
| -------- | ------------------------------------------------------------------------------------ |
| 本文档   | 表格里列出的枚举值必须与契约**集合相等**（不多、不少、不改写）                       |
| 前端代码 | 枚举联合类型必须与契约**逐字相等**（不允许"契约有 6 个、前端只认 5 个"这种静默截断） |
| 前端文案 | i18n 的枚举文案键必须**覆盖每一个**契约枚举值（漏一个 = 该状态在界面上没有说法）     |

> **规则 CV-48**：**枚举值不得自造**。文档、前端代码、前端文案三处都必须与契约的 `enum` 对齐。
>
> 这条规则不是洁癖：契约把任务状态定为 `pending`，本文档曾写成 `queued`——一个契约里
> **根本不存在**的值。前端照抄文档实现，`pending` 状态的任务就会落进"未知状态"分支，
> 而 `pending` 恰恰是任务刚入队时**最常见**的状态。
>
> 机器校验落在 [`_check_console_coverage.py`](./_check_console_coverage.py) 的 **CE-1~CE-3**：
> CE-1 核对本文档的枚举声称，CE-2 核对前端代码的联合类型，CE-3 核对 i18n 文案键的覆盖。

### 2.8 列表的操作列（全局约定）

表格里编号为 `#` 的是**数据列**。当一个列表需要"跳到详情"的入口时，**统一**在最末追加一列「操作」：

| 列   | 列头   | 内容                                               | 说明                                      |
| ---- | ------ | -------------------------------------------------- | ----------------------------------------- |
| 操作 | `操作` | 只读视图放「查看详情」链接；可写视图放行内动作按钮 | 排在**全部**数据列之后，**不占** `#` 编号 |

> **规则 CV-52**：「操作」列是行级入口的**全局唯一位置**。不得把某个数据列本身做成链接来充当"跳到详情"的入口，也不得在数据列之间插入额外的列。操作列里动作的**可用性**由服务端 403 裁决，前端**不预判**（与 §4.2 同一口径）。
>
> **例外**：各列**自带**链接的只读列表**不追加**「操作」列——它们没有"跳到详情"的需求
> （如 V-05b 的链路列表、V-09b 的执行记录表）。

---

## 3. V-01 项目概览页

**路由**：`/projects/:projectId/overview`
**主端点**：`GET /v1/projects/{project_id}/overview` → `data` = `Overview`
**权限**：`project:overview_read`（端点级权限点，与 §1 一致）

**统计窗口**：九张卡共用**一个**窗口——UTC 自然日（C-143）。本端点**没有查询参数**，
前端**不得**自行换算窗口或比例。需要按时间范围看指标走指标 / SLO 读侧端点。

### 3.1 指标卡区

| 视图元素   | 字段路径                 | 类型                  | 呈现                                                                   |
| ---------- | ------------------------ | --------------------- | ---------------------------------------------------------------------- |
| 项目名     | `data.project_name`      | string                | 页面 H1                                                                |
| 环境数     | `data.environment_count` | integer               | 指标卡                                                                 |
| 智能体数   | `data.agent_count`       | integer               | 指标卡                                                                 |
| 在线数     | `data.online_count`      | integer               | 指标卡（绿）                                                           |
| 离线数     | `data.offline_count`     | integer               | 指标卡（红/灰）                                                        |
| 今日调用数 | `data.today_calls`       | integer               | 指标卡                                                                 |
| 成功率     | `data.success_rate`      | number（**可缺省**）  | 指标卡（**百分数**，两位小数）；字段缺失时显示 `—`（不是 `0%`，CV-06） |
| P99 时延   | `data.p99_latency_ms`    | integer（**可缺省**） | 指标卡（§2.5 耗时格式）；字段缺失时显示 `—`（不是 `0ms`，CV-06）       |
| 告警数     | `data.alert_count`       | integer               | 指标卡，未确认告警高亮                                                 |

### 3.2 Top 错误区

| 视图元素     | 字段路径                  | 类型                             | 呈现                                                                                 |
| ------------ | ------------------------- | -------------------------------- | ------------------------------------------------------------------------------------ |
| 错误条目列表 | `data.top_errors[]`       | object（具名：`code` / `count`） | 按 `count` 降序的条形图                                                              |
| 条目错误码   | `data.top_errors[].code`  | integer                          | **两样都给**：码表的 `name_zh` / `name_en`（文案）+ 原始码值（标识符，等宽不本地化） |
| 条目计数     | `data.top_errors[].count` | integer                          | 条长 + 数值                                                                          |

> **规则 CV-08**：`top_errors` 的元素是**具名对象**（`code` + `count`）。`code` 不在码表中的条目（历史遗留）显示原始数字并加"未知错误码"提示，**不得**白屏、**不得**丢弃该条。
>
> **文案从哪来**：码表 [`error-codes.yaml`](../contracts/error-codes.yaml) 每个码都带
> `name_zh` / `name_en`——那是码表**自带**的双语名，控制台按当前语言取一份即可，
> **不必**（也不该）在 i18n 字典里再抄一遍错误码文案：抄第二份就多一个会漂移的地方，
> 而错误码文案漂移的后果是"用户看到的中文与后端日志里的中文对不上"。
>
> **标识符为什么不本地化**：原始码值（`50001` / `INVALID_PARAM`）是**标识符**，
> 不是散文（VS-28）。运维要把它抄进工单、要在日志里 grep 它——
> 一旦本地化就没法对上了。所以文案与标识符**都给**，各司其职。

### 3.3 联动的子区块

| 区块     | 附加端点                                                  | 说明                     |
| -------- | --------------------------------------------------------- | ------------------------ |
| 最近告警 | `GET /v1/projects/{project_id}/alerts?page=1&page_size=5` | 列表字段见 §9            |
| 最近调用 | `GET /v1/projects/{project_id}/calls?page=1&page_size=5`  | 字段见 §7                |
| 拓扑缩略 | `GET /v1/projects/{project_id}/topology`                  | 字段见 §6，点击进入 V-04 |

---

## 4. V-02 智能体列表页

**主端点**：`GET /v1/projects/{project_id}/agents?page&page_size&keyword&status&runtime_status&environment&type&tag`
**响应**：`data.items[]` = `AgentSummary`，外层 `data.page / data.page_size / data.total / data.has_next`

> **参数名以 OpenAPI 为准**（`keyword` / `environment`）。未知参数一律 `10001`——
> 静默忽略会让调用方拿到**未过滤**的全量列表（C-99）。

### 4.1 列定义

| #   | 列标题         | 字段路径                                                | 类型                                                                                            | 排序 | 筛选             |
| --- | -------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---- | ---------------- |
| 1   | 名称           | `data.items[].display_name`（回落 `data.items[].name`） | string                                                                                          | —    | 关键字 `keyword` |
| 2   | 类型           | `data.items[].type`                                     | enum：`llm_agent` / `workflow_agent` / `api_agent` / `rpa_agent` / `human_agent` / `tool_agent` | ✓    | ✓                |
| 3   | 期望态         | `data.items[].status`                                   | enum：`active` / `archived` / `deleted`                                                         | ✓    | ✓                |
| 4   | 观测态         | `data.items[].runtime_status`                           | enum：`online` / `degraded` / `offline` / `disabled` / `unknown`                                | ✓    | ✓                |
| 5   | 当前版本       | `data.items[].latest_version`                           | string                                                                                          | —    | —                |
| 6   | 灰度权重       | `data.items[].weight`                                   | integer                                                                                         | ✓    | —                |
| 7   | QPS            | `data.items[].qps`                                      | number                                                                                          | ✓    | —                |
| 8   | 错误率         | `data.items[].error_rate`                               | number（百分比）                                                                                | ✓    | —                |
| 9   | P99 时延       | `data.items[].p99_latency_ms`                           | integer                                                                                         | ✓    | —                |
| 10  | 最近心跳       | `data.items[].last_heartbeat_at`                        | string(date-time)                                                                               | ✓    | —                |
| 11  | 负责团队       | `data.items[].owner_team`                               | string                                                                                          | —    | —                |
| 12  | 标签           | `data.items[].tags`                                     | array\<string\>                                                                                 | —    | ✓ `tag`          |
| 13  | 描述           | `data.items[].description`                              | string                                                                                          | —    | —                |
| 14  | 供应商         | `data.items[].vendor`                                   | string                                                                                          | —    | —                |
| 15  | 环境           | `data.items[].environment_id`                           | string                                                                                          | ✓    | ✓ `environment`  |
| 16  | 部署 ID        | `data.items[].deployment_id`                            | string                                                                                          | —    | —                |
| 17  | 版本 ID        | `data.items[].version_id`                               | string                                                                                          | —    | —                |
| 18  | 智能体 ID      | `data.items[].id`                                       | string                                                                                          | —    | —                |
| 19  | 名称（内部名） | `data.items[].name`                                     | string                                                                                          | ✓    | —                |

> **规则 CV-09**（**V-02 智能体列表**）：默认可见列为 **1~11**，因此 **12~19 共 8 列**为默认隐藏列，在"列设置"里可开启。**不得**把默认隐藏列全开——19 列的表在 1440px 下不可读。
>
> V-05 调用流水列表的默认可见列**另见 CV-09a**（不是 1~11）。

### 4.2 行操作（动作可用性由服务端 403 裁决，前端不预判）

| 动作         | 端点                                                                                  | 权限点                 | 所需请求体                  | 成功后的前端行为                              |
| ------------ | ------------------------------------------------------------------------------------- | ---------------------- | --------------------------- | --------------------------------------------- |
| 启用部署     | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/enable` | `agent:enable`         | —                           | 刷新列表（乐观更新**禁止**，见 CV-10）        |
| 禁用部署     | `POST .../deployments/{deployment_id}/disable`                                        | `agent:disable`        | —                           | 同上                                          |
| 置离线       | `POST .../offline`                                                                    | `agent:offline`        | —                           | 同上                                          |
| 置在线       | `POST .../online`                                                                     | `agent:online`         | —                           | 同上                                          |
| 调整灰度权重 | `PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}`       | `deployment:update`    | `DeploymentUpdate`          | 见 §13.4                                      |
| 新建版本     | `POST /v1/projects/{project_id}/agents/{agent_id}/versions`                           | `agent:version_create` | `AgentVersionCreateRequest` | 跳转 V-03 版本 Tab（**201 创建 / 200 幂等**） |
| 编辑元信息   | `PATCH /v1/projects/{project_id}/agents/{agent_id}`                                   | `agent:update`         | `AgentUpdate`               | 刷新列表                                      |
| 删除         | `DELETE /v1/projects/{project_id}/agents/{agent_id}`                                  | `agent:delete`         | —                           | 跳回列表                                      |

> **规则 CV-10**：**写操作一律不用乐观更新**。所有写操作成功后**必须重新拉取列表**。原因：观测态（`runtime_status`）由服务端 Health Evaluator 裁决（[`health-heartbeat.md`](../contracts/health-heartbeat.md)），前端乐观值必然与服务端不一致，会出现"点了启用但仍显示 disabled"。
>
> **规则 CV-11**：`DeploymentUpdate.weight` 的取值范围由 `openapi.yaml` 的 schema 约束（`minimum: 0`，`maximum: 10000`）决定，前端**必须**从 schema 读约束，**不得**硬编码常量。权重调整表单必须显示"当前生效分布"（同 agent 同环境下所有 enabled 部署的权重占比，见 §13.4）。
>
> **规则 CV-42**："启用 / 禁用部署"是**部署行**的动作，作用域是**单条 deployment**（灰度期同一智能体在同一环境下有多条部署，期望态落在部署粒度）。前端**不得**在智能体列表行上提供"一键启用/禁用整个智能体"——那会把同环境下所有部署一起停掉，与 LF-08（单一版本 weight=100，其余 disabled）的收敛语义冲突。智能体级的"置离线 / 置在线"（`offlineAgent` / `onlineAgent`）写的是**观测证据**，不改变期望态，语义不同，不要混用同一枚按钮。

---

## 5. V-03 智能体详情页

**主端点**：`GET /v1/projects/{project_id}/agents/{agent_id}` → `data` = `AgentDetail`（= `AgentSummary` + 明细扩展）

详情页分 6 个 Tab，Tab 之间**不重新请求主端点**，共享同一份 `AgentDetail`。

### 5.1 Tab-1 概览

| 视图元素  | 字段路径                          | 呈现                |
| --------- | --------------------------------- | ------------------- |
| 名称      | `data.display_name` / `data.name` | H1                  |
| 描述      | `data.description`                | 段落                |
| 类型      | `data.type`                       | 徽章                |
| 供应商    | `data.vendor`                     | 文本                |
| 标签      | `data.tags[]`                     | 标签组              |
| 负责团队  | `data.owner_team`                 | 文本                |
| 期望态    | `data.status`                     | 徽章（期望态色系）  |
| 观测态    | `data.runtime_status`             | 徽章（观测态色系）  |
| 最新版本  | `data.latest_version`             | 文本 + 链接到 Tab-3 |
| 当前部署  | `data.deployment_id`              | 等宽截断 ID         |
| 当前版本  | `data.version_id`                 | 等宽截断 ID         |
| 所属环境  | `data.environment_id`             | 链接到环境设置      |
| 灰度权重  | `data.weight`                     | 百分比 + "调整"按钮 |
| QPS       | `data.qps`                        | 数值                |
| 错误率    | `data.error_rate`                 | 百分比              |
| P99 时延  | `data.p99_latency_ms`             | 耗时格式            |
| 最近心跳  | `data.last_heartbeat_at`          | 时间格式            |
| 智能体 ID | `data.id`                         | 等宽截断 ID         |
| 内部名    | `data.name`                       | 文本                |
| 能力数    | `data.capabilities[]` 长度        | 数字（指向 Tab-2）  |
| 版本数    | `data.versions[]` 长度            | 数字（指向 Tab-3）  |
| 依赖数    | `data.dependencies[]` 长度        | 数字（指向 Tab-6）  |

### 5.1.1 Tab-1 内的两个扩展区块

**接入端点区块**（`data.endpoints`）

| 视图元素     | 字段路径                       | 呈现                                        |
| ------------ | ------------------------------ | ------------------------------------------- |
| 端点区块     | `data.endpoints`               | 区块容器                                    |
| 基础地址     | `data.endpoints.base_url`      | 文本（`https`/`http`；prod 下必须 `https`） |
| 调用路径     | `data.endpoints.invoke_path`   | 等宽文本                                    |
| 健康检查路径 | `data.endpoints.health_path`   | 等宽文本                                    |
| 契约模式     | `data.endpoints.contract_mode` | 徽章：`native` / `adapted`                  |
| 适配器       | `data.endpoints.adapter`       | 文本；`contract_mode = native` 时为 `—`     |

**凭证状态区块**（`data.credential_status`）

| 视图元素     | 字段路径                                | 呈现                            |
| ------------ | --------------------------------------- | ------------------------------- |
| 凭证状态区块 | `data.credential_status`                | 区块容器                        |
| 入向凭证数   | `data.credential_status.inbound_count`  | 整数                            |
| 出向凭证数   | `data.credential_status.outbound_count` | 整数                            |
| 最早过期时间 | `data.credential_status.expiring_at`    | 时间；空 → `—`；30 天内高亮提醒 |

### 5.2 Tab-2 能力（Capabilities）

| 视图元素    | 字段路径                              | 呈现                                    |
| ----------- | ------------------------------------- | --------------------------------------- |
| 能力列表    | `data.capabilities[]` = `Capability`  | 卡片或表格                              |
| 能力 ID     | `data.capabilities[].id`              | 等宽文本                                |
| 能力名      | `data.capabilities[].name`            | 主标题                                  |
| 能力描述    | `data.capabilities[].description`     | 副标题                                  |
| 入参 Schema | `data.capabilities[].input_schema{}`  | 代码块（JSON 格式化，可折叠；自由形状） |
| 出参 Schema | `data.capabilities[].output_schema{}` | 代码块（JSON 格式化，可折叠；自由形状） |
| 支持流式    | `data.capabilities[].supports_stream` | 是/否 徽章                              |
| 支持异步    | `data.capabilities[].supports_async`  | 是/否 徽章                              |
| 危险能力    | `data.capabilities[].dangerous`       | 红色警示徽章                            |
| 能力标签    | `data.capabilities[].tags[]`          | 标签组                                  |

> **规则 CV-12**：`dangerous = true` 的能力，在详情页与调用页都必须**额外**显示二次确认提示，且 `invoke` 请求默认不带该能力（需显式勾选）。前端**不得**隐藏 `dangerous` 徽章——这是安全信号，不是装饰。

### 5.3 Tab-3 版本与部署（Versions & Deployment）

**版本列表**：`data.versions[]` = `AgentVersion`

| 视图元素      | 字段路径                          | 呈现                                        |
| ------------- | --------------------------------- | ------------------------------------------- |
| 版本 ID       | `data.versions[].id`              | 等宽截断 ID                                 |
| 所属智能体    | `data.versions[].agent_id`        | 等宽截断 ID                                 |
| 版本号        | `data.versions[].version`         | semver 文本                                 |
| 版本状态      | `data.versions[].status`          | 徽章（`active` / `deprecated` / `retired`） |
| Manifest 哈希 | `data.versions[].manifest_hash`   | 等宽截断，hover 全值，复制按钮              |
| 变更说明      | `data.versions[].changelog`       | 段落（可为空）                              |
| 废弃时间      | `data.versions[].deprecate_after` | 时间；空 → `—`                              |
| 退役时间      | `data.versions[].retire_after`    | 时间；空 → `—`                              |
| 创建时间      | `data.versions[].created_at`      | 时间                                        |

**部署参数区**（灰度权重调整，依赖 `updateDeployment` 端点）

| 视图元素     | 字段路径                                        | 来源                                    | 呈现                      |
| ------------ | ----------------------------------------------- | --------------------------------------- | ------------------------- |
| 部署 ID      | `data.deployment_id`                            | `AgentDetail`                           | 等宽截断 ID               |
| 权重输入框   | 请求体 `DeploymentUpdate.weight`                | `PATCH .../deployments/{deployment_id}` | 整数输入，范围取自 schema |
| 展示名覆盖   | 请求体 `DeploymentUpdate.display_name_override` | 同上                                    | 文本输入                  |
| 部署层配置   | 请求体 `DeploymentUpdate.config`                | 同上                                    | JSON 编辑器               |
| 当前生效分布 | 派生                                            | §13.4                                   | 堆叠条                    |

**版本动作**

| 动作         | 端点                                                                               | 权限点                    |
| ------------ | ---------------------------------------------------------------------------------- | ------------------------- |
| 废弃版本     | `POST /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}/deprecate` | `agent:version_deprecate` |
| 新建版本     | `POST /v1/projects/{project_id}/agents/{agent_id}/versions`                        | `agent:version_create`    |
| 查看版本详情 | `GET /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}`            | `agent:version_read`      |

### 5.4 Tab-4 配置（Config）

**端点**：`GET /v1/agents/{agent_id}/config`（主体：Agent + User，见 [`api-index.md`](../contracts/api-index.md) §3）
**写端点**：`PUT /v1/agents/{agent_id}/config`（权限点 `config:write`）
**锚点**：同一智能体有**多条部署**时，请求必须带 `deployment_id`（否则服务端返回
`10001` + `details.field="deployment_id"`）——控制台要让人**选**要锚定的部署，
而不是替用户"取第一条"。

| 视图元素   | 字段路径          | 呈现                           |
| ---------- | ----------------- | ------------------------------ |
| 配置作用域 | `data.scope`      | 文本（`agent` / `deployment`） |
| 作用域 ID  | `data.scope_id`   | 等宽文本                       |
| 配置项     | `data.items`      | 自由形状对象 → 键值表          |
| 配置版本   | `data.version`    | 整数（乐观并发：`ETag`）       |
| 更新时间   | `data.updated_at` | 时间                           |

> **规则 CV-13**：配置区必须显示 **`data.version`** 与 **`data.updated_at`**。`data.scope` 只有 **`agent`**（该智能体还没有任何部署时的兜底视图）与 **`deployment`**（锚定在某条部署上）两个取值——**不是** `environment` / `project` / `global`。`data.updated_at` **可能缺席**（一个配置项都没有时）——缺席要显示"—"，**不是** `1970-01-01`，也**不是**当前时间。写入时必须回带 `ETag`（见 [`secrets-config.md`](../security/secrets-config.md)），服务端版本不匹配返回 409，前端提示"他人已修改，请刷新"。
>
> **规则 CV-14**：`data.items` 里的值可能包含 `secret://` 引用。**前端永远不解析 `secret://` 的真实值**，只显示引用串本身并加"密文引用"图标。

### 5.5 Tab-5 凭证（Credentials）

**端点**：`GET /v1/projects/{project_id}/agents/{agent_id}/credentials` → `data.items[]` = `Credential`

列表是**跨方向合并**的——入向与出向凭证在**同一张列表**里，每条带自己的 `direction` 徽章；
排序与分页是**全局**的（`created_at DESC, id DESC`），不是"各方向各排各的再拼"。

| 视图元素   | 字段路径                    | 呈现                                        |
| ---------- | --------------------------- | ------------------------------------------- |
| 凭证 ID    | `data.items[].id`           | 等宽截断 ID                                 |
| 所属智能体 | `data.items[].agent_id`     | 等宽截断 ID                                 |
| 方向       | `data.items[].direction`    | 徽章：`inbound`（入向）/ `outbound`（出向） |
| 类型       | `data.items[].type`         | 文本（`api_key` / `oauth2` / `mtls`）       |
| 密钥前缀   | `data.items[].key_prefix`   | 等宽文本                                    |
| 状态       | `data.items[].status`       | 徽章：`active` / `revoked` / `expired`      |
| 过期时间   | `data.items[].expires_at`   | 时间；空 → `—`                              |
| 最近使用   | `data.items[].last_used_at` | 时间；空 → `—`                              |
| 创建时间   | `data.items[].created_at`   | 时间                                        |

**凭证动作**

| 动作     | 端点                                                                            | 权限点              | 备注                                           |
| -------- | ------------------------------------------------------------------------------- | ------------------- | ---------------------------------------------- |
| 新建凭证 | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials`                  | `credential:create` | 明文**只在创建响应返回一次**（入向与出向都是） |
| 轮换     | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}/rotate` | `credential:rotate` | 双活窗口语义见 §12.4——**只有入向有窗口**       |
| 吊销     | `DELETE /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}`      | `credential:revoke` | 立即生效（泄露应急），**不等双活窗口**         |

> **规则 CV-15**：凭证 Tab **永不显示明文**。轮换后的新明文只弹一次，关闭前必须提示"此明文仅显示一次"。这是硬性要求，不受权限影响。
>
> **规则 CV-43**：新建凭证时前端必须让用户**选方向**（入向 / 出向），因为请求体的 `direction`
> 决定走哪条路径：入向签发 Agent Key，出向是自持 / 托管两形态。
> 入向分支下**不提供** `secret_ref` 与 `header` 输入框（平台不接受，见 SC-29）。

### 5.6 Tab-6 依赖（Dependencies）

**端点**：复用主端点 `data.dependencies[]` = `AgentDependency`

| 视图元素   | 字段路径                                | 呈现                                 |
| ---------- | --------------------------------------- | ------------------------------------ |
| 上游智能体 | `data.dependencies[].source_agent_id`   | 链接到该智能体详情                   |
| 上游能力   | `data.dependencies[].source_capability` | 文本                                 |
| 下游智能体 | `data.dependencies[].target_agent_id`   | 链接到该智能体详情                   |
| 下游能力   | `data.dependencies[].target_capability` | 文本                                 |
| 依赖类型   | `data.dependencies[].kind`              | 徽章：`runtime_dep` / `business_dep` |
| 来源       | `data.dependencies[].source`            | 文本（`manifest` / `observed`）      |

> **规则 CV-16**：`kind = runtime_dep`（调用链自动反填）与 `kind = business_dep`（Manifest 声明）**必须用不同图标区分**，因为前者是观测态（可漂移），后者是期望态。

---

## 6. V-04 拓扑视图

**端点**：`GET /v1/projects/{project_id}/topology` → `data` = `Topology`
**权限**：`topology:read`（端点级权限点，与 §1 一致）

**服务端过滤**：端点接受两个查询参数（AI-30 / C-142）——

| 参数          | 取值                                                              | 语义                                                                        |
| ------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `environment` | **环境 id**（`env_` + 26 位 ULID，**不是环境名**）                | 只看某一个环境；**只收窄部署维度**（环境节点 + 部署边 + 智能体 / 能力节点） |
| `node_type`   | `project` / `environment` / `agent` / `capability` / `dependency` | 只保留这一类节点；端点已消失的边**连带去掉**                                |

依赖边**不受** `environment` 影响（依赖是项目级事实，按环境过滤会漏报）；
依赖端点不在作用域内时按 `dependency` 节点渲染。

### 6.1 节点

| 视图元素 | 字段路径                        | 呈现                                                                                                    |
| -------- | ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 节点集合 | `data.nodes[]` = `TopologyNode` | —                                                                                                       |
| 节点 ID  | `data.nodes[].id`               | 内部键                                                                                                  |
| 节点类型 | `data.nodes[].type`             | 决定图标（**取自契约枚举**：`project` / `environment` / `agent` / `capability` / `dependency`）         |
| 节点标签 | `data.nodes[].label`            | 画布文本（智能体名 / 能力名）                                                                           |
| 节点状态 | `data.nodes[].status`           | 节点徽章（观测态色系）                                                                                  |
| 节点指标 | `data.nodes[].metrics`          | 自由形状 → 悬浮卡片                                                                                     |
| 节点坐标 | `data.nodes[].position`         | **契约保留、端点不返回**（`topology.usecase` 不填这个字段）→ 画布坐标由前端按 §6.3 的确定性分层布局算出 |

> **节点坐标的现状**：`TopologyNode.position` 在 OpenAPI 里是可选对象（`docs/contracts/openapi.yaml`），
> 但**后端目前不填**它。所以控制台**不能**把 `position` 当作布局输入——
> 画布坐标一律由前端按 §6.3 的规则算。这样做还有一个好处：布局是**确定性的**
> （同样的图每次打开位置一样），符合 `console-visual-spec.md` §4.1「禁止力导向随机布局」的要求。

### 6.2 连线

| 视图元素 | 字段路径                        | 呈现                                                                                                                        |
| -------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 连线集合 | `data.edges[]` = `TopologyEdge` | —                                                                                                                           |
| 连线 ID  | `data.edges[].id`               | 内部键                                                                                                                      |
| 起点     | `data.edges[].source`           | 指向 `data.nodes[].id`                                                                                                      |
| 终点     | `data.edges[].target`           | 指向 `data.nodes[].id`                                                                                                      |
| 连线类型 | `data.edges[].kind`             | 决定线型（**取自契约枚举**：`deploys` / `invokes` / `depends_on`；实线 = 声明依赖 `depends_on`，虚线 = 观测依赖 `invokes`） |
| 连线标签 | `data.edges[].label`            | 线上文本                                                                                                                    |

### 6.3 交互契约

| 交互     | 前端行为                   | 数据来源                                                                                                                                                                                      |
| -------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 点击节点 | 跳该智能体详情             | `data.nodes[].id` → 智能体 ID                                                                                                                                                                 |
| 悬浮节点 | 显示 `metrics` 卡片        | `data.nodes[].metrics`                                                                                                                                                                        |
| 过滤     | 按节点类型 / 状态过滤      | **节点类型**走服务端（`node_type` 查询参数，AI-30）；**状态**是本地过滤（`status` 不在契约的过滤参数里），不重请求                                                                            |
| 自动布局 | 前端布局算法               | **确定性分层布局**：列 = 节点类型（`project` → `environment` → `agent` → `capability` / `dependency`），行内按 `label` + `id` 排序；**不**使用 `data.nodes[].position`（端点不返回，见 §6.1） |
| 点击连线 | 显示依赖详情（来源、类型） | `data.edges[]`                                                                                                                                                                                |
| 等价表格 | 画布之外再给两张表         | 「节点列表」「连线列表」逐行给出同一份数据（VS-15：精确读数不靠图形）                                                                                                                         |

> **规则 CV-17**：拓扑画布**不发起写操作**。所有拓扑变更（声明依赖）都在 Manifest 里做，拓扑图是 Manifest 与观测数据的**可视化**。前端**不得**提供"在这里连一条线"的写交互——那会造成拓扑与真源（`agent_versions.manifest`）不一致。
>
> **规则 CV-18**：拓扑接口返回的是**期望态（business_dep）+ 观测态（runtime_dep）的合集**。图例必须区分两类连线，与 §5.6 的 CV-16 一致。
>
> **可达性**：画布不是唯一入口。节点 / 连线都要有等价的表格视图（VS-15），
> 节点在画布上可聚焦（`tabIndex` + Enter / Space），否则键盘与读屏用户拿不到拓扑。

---

## 7. V-05 调用记录 / V-05b 调用链路

### 7.1 列表

**端点**：`GET /v1/projects/{project_id}/calls?page&page_size&agent_id&capability&result&call_kind&range_start&range_end`
**响应**：`data` = `PageMeta`，`data.items[]` = `CallRecord`

| #   | 列标题    | 字段路径                      | 说明                                                                                        |
| --- | --------- | ----------------------------- | ------------------------------------------------------------------------------------------- |
| 1   | 调用 ID   | `data.items[].id`             | 等宽截断                                                                                    |
| 2   | 追踪 ID   | `data.items[].trace_id`       | 可点击进 V-05b                                                                              |
| 3   | 请求 ID   | `data.items[].request_id`     | 等宽截断                                                                                    |
| 4   | 智能体    | `data.items[].agent_id`       | 链接                                                                                        |
| 5   | 版本      | `data.items[].version_id`     | 灰度命中的是哪个版本                                                                        |
| 6   | 部署      | `data.items[].deployment_id`  | 命中哪个部署                                                                                |
| 7   | 环境      | `data.items[].environment_id` | 文本                                                                                        |
| 8   | 项目      | `data.items[].project_id`     | 文本                                                                                        |
| 9   | 能力      | `data.items[].capability`     | 文本                                                                                        |
| 10  | 调用方    | `data.items[].caller_id`      | 文本                                                                                        |
| 11  | 调用类型  | `data.items[].call_kind`      | 徽章：`invoke` / `stream` / `async` / `debug` / `orchestration`                             |
| 12  | 结果      | `data.items[].result`         | 徽章：`success` / `biz_error` / `timeout` / `rejected` / `adapter_error` / `platform_error` |
| 13  | 业务码    | `data.items[].biz_code`       | 智能体侧业务码；`0` 表示成功                                                                |
| 14  | HTTP 状态 | `data.items[].http_status`    | 整数                                                                                        |
| 15  | 耗时      | `data.items[].duration_ms`    | 耗时格式                                                                                    |
| 16  | 命中权重  | `data.items[].hit_weight`     | 灰度命中的权重值                                                                            |
| 17  | 错误信息  | `data.items[].error_message`  | 可折叠；仅失败时显示                                                                        |
| 18  | 开始时间  | `data.items[].started_at`     | 时间                                                                                        |
| 19  | 结束时间  | `data.items[].finished_at`    | 时间                                                                                        |

> **规则 CV-19**：`call_kind = debug` 的记录**必须**带"调试"标记，且**默认不计入** SLA 指标（指标用独立 label，见 [`observability-slo.md`](../engineering/observability-slo.md)）。列表**默认排除** `debug`，可勾选"包含调试调用"。
>
> **规则 CV-19a**（排除由**服务端**执行，口径必须写出来）：`openapi.yaml` 的 `listCalls` 提供两个**独立维度**的查询参数——`call_kind`（**单值**，只能是 5 个平台调用类型之一）与 `exclude_call_kind`（**可重复**，表示"排除这些类型"）。二者共存时取 **AND**；取值集合**相交**时服务端返回 `10001 INVALID_PARAM`（`details.field='exclude_call_kind'`、`details.reason='conflicts_with_call_kind'`），**不静默返回空集**（C-117）。
>
> 由此产生两条**硬性**要求：
>
> 1. 页面**必须**显式标注该口径（例如"调试调用已排除（服务端过滤）"）——**不得**让人以为筛掉了全量。
> 2. `total` 由服务端在**过滤后**的结果集上给出，与分页**同源**；前端**不得**用"当前页行数"反推总数，更**不得**在页面上做**第二层**排除——页级排除会让 `total` 与页面显示再次分裂，正是 C-117 要消除的那种口径分裂。
>
> **待 [`OI-07`](../open-issues.md) 裁决**：服务端是否新增"排除式"查询参数（如 `exclude_call_kind`）。裁决前按上述保守默认执行；**不得**为了"看起来筛干净了"而在前端伪造 `total`（CV-01：前端不得持有业务口径）。
>
> **规则 CV-20**：`biz_code` 与 `http_status` **必须分列**。`biz_code` 是智能体侧业务码（`0` = 成功），`http_status` 是 HTTP 状态。二者语义不同，禁止合并为一列"状态码"。
>
> **规则 CV-20a**（数据范围由服务端强制）：调用流水列表的数据范围在**服务端**收口——
> 持有 `invoker` 角色时只返回 `caller_id = ctx.subject` 的记录，且该条件**不可**由客户端参数覆盖
> （[roles-permissions.md §4.1](../security/roles-permissions.md) 的 RP-06 / RP-06a；
> 与 §2.3 的 CV-05 同源）。因此前端**不提供**"按调用方筛选"的输入框——那个筛选在契约里不存在，
> 给了就是给出一个必然无效的控件。
>
> **规则 CV-09a**（**V-05 调用流水列表**的默认可见列）：§7.1 的 19 列里**默认可见 11 列**——
> 1 调用 ID、2 追踪 ID、4 智能体、9 能力、11 调用类型、12 结果、13 业务码、
> 14 HTTP 状态、15 耗时、17 错误信息、18 开始时间；
> **默认隐藏 8 列**——3 请求 ID、5 版本、6 部署、7 环境、8 项目、10 调用方、
> 16 命中权重、19 结束时间，在「列设置」里可开启。
>
> 为什么**不**照搬 §4.1 的"默认可见 1~11"：那是 §4.1 智能体列表的**具体**结论，
> 逐字套到调用流水上会把**结果（12）/ 业务码（13）/ HTTP 状态（14）/ 耗时（15）**
> 全部藏起来——而"这次调用成没成、快不快"恰恰是这一页存在的理由。
> CV-09 约束的是**可见列的规模**（19 列里可见 11 列），CV-09a 约束的是
> **具体是哪 11 列**；两者同时成立。
>
> 隐藏"结束时间（19）"是有意的：耗时（15）已经是它的等价物，而"什么时候**开始**的"
> 才是排障时更常问的那个。
>
> 列表响应的 `data` 是 `PageMeta`（`items` / `page` / `page_size` / `total` / `has_next`），
> 翻页按 `has_next` 判定，**不要**用 `items.length < page_size` 反推。

### 7.2 链路详情

**端点**：`GET /v1/calls/{trace_id}` → `data` = `CallTrace`

| 视图元素  | 字段路径                      | 呈现                       |
| --------- | ----------------------------- | -------------------------- |
| 追踪 ID   | `data.trace_id`               | 标题 + 复制按钮            |
| 跨度列表  | `data.spans[]`                | 甘特图（CV-21b）+ 等价表格 |
| 跨度 ID   | `data.spans[].span_id`        | 等宽截断                   |
| 父跨度 ID | `data.spans[].parent_span_id` | 等宽截断；根跨度为空 → `—` |
| 跨度名    | `data.spans[].name`           | 节点文本                   |
| 所属服务  | `data.spans[].service`        | 文本                       |
| 智能体    | `data.spans[].agent_id`       | 链接                       |
| 能力      | `data.spans[].capability`     | 文本                       |
| 开始时间  | `data.spans[].start_time`     | 时间                       |
| 耗时      | `data.spans[].duration_ms`    | 耗时格式                   |
| 跨度状态  | `data.spans[].status`         | 徽章                       |
| 跨度属性  | `data.spans[].attributes{}`   | 自由形状 → 折叠键值表      |

> **规则 CV-21**：`data.spans[]` 是**具名对象**，但**渲染必须降级安全**：缺 `name` 显示 `span`；缺 `start_time` 的跨度排在最后并标"时间缺失"；缺 `duration_ms` 显示 `—` 而非 `0 ms`。渲染**永不抛错**。
>
> **规则 CV-21a**（`span_id` 的语义边界）：本端点返回的 `span_id` 是**平台自己的调用记录 id**
> （`call_…` 形态），**不是** W3C 的 16 位十六进制 span id——平台进程当前**没有**接入
> OTel tracer provider，落库的调用记录里也就没有真实 span id。
>
> 因此链路图展示的是"**平台自己记录的调用序列**"，不是完整的分布式链路。
> 真正的 W3C 链路闭合依赖接入 trace 后端（Tempo / Jaeger）后另行补齐（M3-7）。
> 前端**不得**因为 `span_id` 不是 16 位十六进制就报错或丢弃该跨度。
>
> **规则 CV-21b**（链路图用**甘特图**，不用火焰图）：火焰图要求跨度**嵌套**——子跨度的时间区间落在父跨度之内。而本端点的 `spans[]` 只给 `parent_span_id`，**不保证**嵌套：平台一次调用里并发打了几个下游，它们的区间是**并列**而不是**包含**。把不嵌套的数据画成火焰图会**画错结构**（父条的宽度不再等于子树之和，读者会读出并不存在的"包含"关系）。
>
> 因此链路图**采用甘特图**：每条跨度画成"从 `start_time` 起、宽 `duration_ms`"的横条，只表达**什么时候开始、持续多久**——与数据一致。`parent_span_id` 的父子关系**不**用嵌套表达，而是在**等价表格**里用**层级缩进**表达。
>
> 两条配套约束：
>
> 1. **图旁永远有等价表格**（VS-15：精确读数必须用表格；VS-26：图表摘要由数据生成）。两者**行序完全一致**（同一份数据准备结果），图表**不得**是唯一的读数入口。
> 2. 缺 `start_time` 或缺 `duration_ms` 的跨度**画不出真实的条**（CV-21），此时**不画条**，但它**仍然出现在表格里**并按 CV-21 标注——**不得**因为"画不出来"就把它从结果里删掉。

---

## 8. V-06 异步任务

**端点**：`GET /v1/tasks/{task_id}` → `data` = `Task`
**动作**：`POST /v1/tasks/{task_id}/cancel`（权限点 `task:cancel`）——**仅在非终态（`pending` / `running`）提供取消入口**

| 视图元素 | 字段路径             | 呈现                                                                          |
| -------- | -------------------- | ----------------------------------------------------------------------------- |
| 任务 ID  | `data.task_id`       | 标题 + 复制按钮                                                               |
| 状态     | `data.status`        | 徽章：`pending` / `running` / `succeeded` / `failed` / `canceled` / `timeout` |
| 进度     | `data.progress`      | 进度条，0~100 整数；仅 `running` 时有意义                                     |
| 结果     | `data.result`        | 自由形状 → JSON 树（嵌套层级逐层展开）                                        |
| 错误码   | `data.error_code`    | 整数，关联码表；空 → `—`                                                      |
| 错误信息 | `data.error_message` | 文本；空 → `—`                                                                |
| 创建时间 | `data.created_at`    | 时间                                                                          |
| 更新时间 | `data.updated_at`    | 时间                                                                          |
| 结束时间 | `data.finished_at`   | 时间；空 → `—`                                                                |

> **规则 CV-22**：结果超过 256KB 时，后端把 `data.result` 置为 `{"__ref": "s3://..."}`（见 [`stream-async.md`](../contracts/stream-async.md)）。前端遇到 `__ref` 键时**渲染为"结果已外置"链接**，**不得**把 `__ref` 当普通字段展开显示 `{"__ref": ...}` 原文——那会误导用户以为是业务字段。
>
> **规则 CV-23**：任务页**不轮询**。优先用 `GET /v1/projects/{project_id}/events/stream`（SSE）接收任务状态变更事件（`event_type` 含 `task`），仅在 SSE 不可用时降级为 3 秒轮询，并在页面上标注"实时通道已断开，已降级为轮询"。
>
> **取消入口的可见性**：服务端取消语义（`apps/api/src/application/runtime/task.usecase.ts` §6）规定——终态 `succeeded` / `failed` / `timeout` 的取消一律返回 **`30011`（HTTP 409）**，`canceled` 的重复取消虽是**幂等成功**但没有任何事可做。因此前端**只在非终态渲染取消按钮**：终态任务上的按钮只可能换来一个用户无从处理的 409，或一次毫无意义的点击。**前端"能点"不等于"该让点"。**

---

## 9. V-07 告警中心 / V-07b 告警规则

### 9.1 告警列表

**端点**：`GET /v1/projects/{project_id}/alerts?page&page_size&status&severity`
**响应**：`data.items[]` = `Alert`

| #   | 列标题   | 字段路径                    | 说明                                  |
| --- | -------- | --------------------------- | ------------------------------------- |
| 1   | 告警 ID  | `data.items[].id`           | 等宽截断                              |
| 2   | 规则     | `data.items[].rule_id`      | 链接到规则                            |
| 3   | 目标类型 | `data.items[].target_type`  | 文本                                  |
| 4   | 目标     | `data.items[].target_id`    | 文本/链接                             |
| 5   | 严重级别 | `data.items[].severity`     | 徽章：`critical` / `warning` / `info` |
| 6   | 状态     | `data.items[].status`       | 徽章：`firing` / `resolved` / `acked` |
| 7   | 消息     | `data.items[].message`      | 主文本                                |
| 8   | 指标值   | `data.items[].metric_value` | 数值（触发时的值）                    |
| 9   | 触发时间 | `data.items[].started_at`   | 时间                                  |
| 10  | 恢复时间 | `data.items[].resolved_at`  | 时间；空 → `—`                        |
| 11  | 确认人   | `data.items[].ack_by`       | 文本；空 → `—`                        |
| 12  | 确认时间 | `data.items[].ack_at`       | 时间；空 → `—`                        |

**动作**：`POST /v1/alerts/{alert_id}/ack`（权限点 `alert:ack`）

### 9.2 告警规则

**端点**：`GET /v1/projects/{project_id}/alert-rules`、`POST`、`PATCH /{rule_id}`、`DELETE /{rule_id}`
**响应**：`data.items[]` = `AlertRule`

| #   | 列标题   | 字段路径                   | 说明                                   |
| --- | -------- | -------------------------- | -------------------------------------- |
| 1   | 规则 ID  | `data.items[].id`          | 等宽截断                               |
| 2   | 名称     | `data.items[].name`        | 文本                                   |
| 3   | 目标类型 | `data.items[].target_type` | 文本                                   |
| 4   | 目标     | `data.items[].target_id`   | 文本；空表示全局                       |
| 5   | 指标     | `data.items[].metric`      | 下拉，选项来自指标字典                 |
| 6   | 比较符   | `data.items[].operator`    | `gt` / `gte` / `lt` / `lte` / `eq`     |
| 7   | 阈值     | `data.items[].threshold`   | 数值输入                               |
| 8   | 窗口     | `data.items[].window_sec`  | 整数（秒）                             |
| 9   | 严重级别 | `data.items[].severity`    | 下拉                                   |
| 10  | 通知渠道 | `data.items[].channels[]`  | 标签组                                 |
| 11  | 表达式   | `data.items[].expr`        | 表达式；**只读**（平台预置，不可编辑） |
| 12  | 启用     | `data.items[].enabled`     | 开关                                   |
| 13  | 创建时间 | `data.items[].created_at`  | 时间                                   |

> **规则 CV-24**：`data.items[].expr` 是**平台按 `metric` 预置**的表达式（见 [`alert-rules.md`](./alert-rules.md) R-06 / R-07 与冲突台账 C-29）。用户在控制台**不能编辑**它——表单只提供"指标 + 比较符 + 阈值 + 窗口"的声明式组合；API 层同样拒绝传入 `expr`（`AlertRuleUpsert.additionalProperties: false`）。
>
> 列表的"表达式"列可以**只读展示**该值（排障时需要能直接复制到 Prometheus 验证），但它对**平台预置规则与用户自建规则一视同仁**——数据模型里不存在"只有平台预置规则才有 `expr`"这回事，**每一条**规则的 `expr` 都是平台算出来的。早期版本的本条规则写作"用户自建规则不暴露 `expr`"，那是把"用户不能**改**它"误写成了"用户**看不到**它"，已在本轮实现中纠正。
>
> **规则 CV-25**：指标下拉**必须**来自指标字典（[`alert-rules.md`](./alert-rules.md) §4「平台能力名 → PromQL 语义对照表」），且每个指标显示其 PromQL 语义。指标**不可自由输入**——否则用户会写出平台 Prometheus 里不存在的 metric，规则永远不触发（这正是 C-29 裁决要防的事）。
>
> 指标字典的**唯一实现**是 `packages/alert` 的 `ALERT_CAPABILITIES`（能力名 → 单位 / 默认窗口 / PromQL 模板）。
> 控制台**直接引用这个包**（`@agentvisor/alert/domain`），不另抄一份表——
> 手抄的表迟早会与告警引擎漂移，而漂移的后果是"控制台能选、引擎不认"，
> 规则永远不触发且**没有任何报错**。
>
> 单位是**字典之外**的一列：能力表里的 `unit` 是中文串，en-US 用户看到会露中文。
> 因此控制台把单位做成 `enum.alert.rule.unit.*` 的 i18n 条目（两种语言各一份），
> 而能力名 / PromQL 模板 / 默认窗口仍取自代码，保证不会漂移。

**三个写操作的形状**（控制台侧）：

| 操作 | 端点                                          | 请求体                             | 备注                                                            |
| ---- | --------------------------------------------- | ---------------------------------- | --------------------------------------------------------------- |
| 新建 | `POST   /v1/projects/{pid}/alert-rules`       | `AlertRuleUpsert`（**无 `expr`**） | `expr` 由服务端按 `metric` 预置                                 |
| 更新 | `PATCH  /v1/projects/{pid}/alert-rules/{rid}` | `AlertRuleUpsert`（**无 `expr`**） | 接口要求**全量**字段，所以"启停"也必须带整条规则回去            |
| 删除 | `DELETE /v1/projects/{pid}/alert-rules/{rid}` | —                                  | **级联**删除规则下的告警实例 → 必须二次确认，并把级联数告知用户 |

> **为什么"启停"也要带全量字段**：`PATCH` 的请求体是 `AlertRuleUpsert`（必填集），
> 不是 JSON Merge Patch。所以控制台不能只发 `{enabled: false}`——
> 它把当前规则的全量字段读出来、改掉 `enabled` 再发回去。
> 这也是为什么"启停"**不能**做成乐观更新（CV-10）：回包里没有别的字段可核对，
> 乐观更新等于拿客户端内存当真相。

---

## 10. V-08 审计日志

**端点**：`GET /v1/projects/{project_id}/audit-events?page&page_size&action&actor_id&resource_type&resource_id&range_start&range_end`
**响应**：`data` = `PageMeta`，`data.items[]` = `AuditEvent`

| #   | 列标题     | 字段路径                     | 说明                                                          |
| --- | ---------- | ---------------------------- | ------------------------------------------------------------- |
| 1   | 事件 ID    | `data.items[].id`            | 等宽截断                                                      |
| 2   | 时间       | `data.items[].created_at`    | 时间（**禁用相对时间**，审计要绝对时间）                      |
| 3   | 操作者     | `data.items[].actor_id`      | 文本                                                          |
| 4   | 操作者类型 | `data.items[].actor_type`    | 徽章：`user` / `agent` / `system`                             |
| 5   | 动作       | `data.items[].action`        | 代码标识（枚举，取自 [`audit-events.md`](./audit-events.md)） |
| 6   | 资源类型   | `data.items[].resource_type` | 文本                                                          |
| 7   | 资源 ID    | `data.items[].resource_id`   | 等宽截断                                                      |
| 8   | 追踪 ID    | `data.items[].trace_id`      | 可点击进链路页；空 → `—`                                      |
| 9   | IP         | `data.items[].ip`            | 文本                                                          |
| 10  | User-Agent | `data.items[].user_agent`    | 文本                                                          |
| 11  | 详情       | `data.items[].detail`        | 自由形状 → JSON 折叠树                                        |
| 12  | 租户       | `data.items[].tenant_id`     | 文本（当前租户恒定，列默认隐藏）                              |
| 13  | 项目       | `data.items[].project_id`    | 文本（默认隐藏列）                                            |

> **规则 CV-26**：审计页**只读**，无任何写操作入口。`detail` 中的敏感字段由后端在写入时脱敏（[`data-retention-and-masking.md`](../security/data-retention-and-masking.md)），前端不做二次脱敏（避免两套规则不一致）。
>
> **规则 CV-26a**（本端点是**项目**作用域）：`audit_events.project_id` 允许为 `NULL`——
> 那是**租户级**事件（跨项目的系统动作）。本端点只返回 `project_id = ctx.project_id` 的事件，
> **租户级事件不在这里出现**。前端**不得**为"查不到租户级事件"单独开一个筛选——
> 那个端点当前不存在；混在一起会让"这个项目发生过什么"这个问题失去答案。
>
> **规则 CV-26b**（审计列表按 `created_at` 倒序）：审计页按时间**倒序**呈现
> （最新在前），与调用流水一致。审计的时间是**绝对时间**（禁用相对时间）。

---

## 11. V-09 编排定义 / V-09b 编排执行

### 11.1 定义列表

**端点**：`GET /v1/projects/{project_id}/orchestrations`
**响应**：`data.items[]` = `Orchestration`

| #   | 列标题   | 字段路径                      | 说明                                               |
| --- | -------- | ----------------------------- | -------------------------------------------------- |
| 1   | 编排 ID  | `data.items[].id`             | 等宽截断                                           |
| 2   | 名称     | `data.items[].name`           | 文本                                               |
| 3   | 版本     | `data.items[].version`        | 文本                                               |
| 4   | 状态     | `data.items[].status`         | 徽章：`draft` / `active` / `disabled` / `archived` |
| 5   | 环境     | `data.items[].environment_id` | 文本                                               |
| 6   | 项目     | `data.items[].project_id`     | 文本                                               |
| 7   | DSL      | `data.items[].dsl`            | 只读摘要（节点数 / 边数）；完整 DSL 在详情         |
| 8   | 创建时间 | `data.items[].created_at`     | 时间                                               |
| 9   | 更新时间 | `data.items[].updated_at`     | 时间                                               |
| —   | 操作     | `data.items[].id`             | 「查看详情」链接 → 详情页（见 §2.8）               |

> 「操作」列的全局口径见 §2.8（规则 CV-52）：它是全局唯一的行级入口位置，排在**全部**数据列之后且不占 `#` 编号。

### 11.2 详情与执行

**端点**：`GET /v1/projects/{project_id}/orchestrations/{orc_id}` → `Orchestration`（同上 schema）
**动作**：

- `POST /v1/projects/{project_id}/orchestrations/{orc_id}/validate`（`orchestration:validate`）
- `POST /v1/projects/{project_id}/orchestrations/{orc_id}/run`（`orchestration:run`）→ `data` = `OrchestrationRun`

| 视图元素  | 字段路径            | 呈现                             |
| --------- | ------------------- | -------------------------------- |
| 工作流 ID | `data.workflow_id`  | 等宽文本（Temporal workflow id） |
| 运行 ID   | `data.run_id`       | 等宽文本（Temporal run id）      |
| 执行 ID   | `data.execution_id` | 等宽文本（平台侧执行镜像 ID）    |

**路由**：详情与执行记录画在**同一个页面**——`/projects/:projectId/orchestrations/:orchestrationId`；
`/projects/:projectId/orchestrations/:orchestrationId/executions` 是同一页面的**执行记录区**深链（V-09b）。

**基本信息区块**

| 区块     | 字段     | 字段路径              | 呈现                                               |
| -------- | -------- | --------------------- | -------------------------------------------------- |
| 基本信息 | 编排 ID  | `data.id`             | 等宽截断                                           |
| 基本信息 | 名称     | `data.name`           | 文本                                               |
| 基本信息 | 版本     | `data.version`        | 文本                                               |
| 基本信息 | 状态     | `data.status`         | 徽章：`draft` / `active` / `disabled` / `archived` |
| 基本信息 | 环境     | `data.environment_id` | 文本                                               |
| 基本信息 | 项目     | `data.project_id`     | 文本                                               |
| 基本信息 | 创建时间 | `data.created_at`     | 时间                                               |
| 基本信息 | 更新时间 | `data.updated_at`     | 时间                                               |
| DSL      | DSL 文档 | `data.dsl`            | 只读 JSON 折叠树（自由形状，见 §2.1 的 `{}` 记法） |

**操作区块**

| 动作     | 端点                                        | 请求体                                   | 呈现                                              |
| -------- | ------------------------------------------- | ---------------------------------------- | ------------------------------------------------- |
| 校验 DSL | `POST .../orchestrations/{orc_id}/validate` | 无（校验**已保存**的那份 DSL）           | 不通过时**逐条**列出错误（CV-41），通过时给出结论 |
| 提交执行 | `POST .../orchestrations/{orc_id}/run`      | `inputs` / `idempotency_key`（均可缺省） | 展示 `workflow_id` / `run_id` / `execution_id`    |

> 校验端点的请求体**可选**携带 `dsl` 草稿（按草稿校验、**不落库**）；控制台校验的是**已保存**的那一份，所以**不传**请求体。
>
> 提交执行返回 `202`——"已提交"**不等于**"已完成"（CV-27）。页面**不**乐观插入执行行，而是等服务端确认成功后再重新拉执行记录（CV-10）。

**执行列表**：`GET /v1/projects/{project_id}/orchestrations/{orc_id}/executions` → `data.items[]` = `OrchestrationExecution`

| #   | 列标题        | 字段路径                        | 说明                                                                                     |
| --- | ------------- | ------------------------------- | ---------------------------------------------------------------------------------------- |
| 1   | 执行 ID       | `data.items[].id`               | 等宽截断                                                                                 |
| 2   | 编排          | `data.items[].orchestration_id` | 链接                                                                                     |
| 3   | Temporal 运行 | `data.items[].temporal_run_id`  | 等宽截断                                                                                 |
| 4   | 状态          | `data.items[].status`           | 徽章：`running` / `completed` / `failed` / `canceled` / `timeout`（Temporal 执行态镜像） |
| 5   | 追踪 ID       | `data.items[].trace_id`         | 链接到链路                                                                               |
| 6   | 输入          | `data.items[].inputs`           | 自由形状 → JSON 折叠树                                                                   |
| 7   | 输出          | `data.items[].outputs`          | 自由形状 → JSON 折叠树                                                                   |
| 8   | 错误码        | `data.items[].error_code`       | 整数；空 → `—`                                                                           |
| 9   | 错误信息      | `data.items[].error_message`    | 文本；空 → `—`                                                                           |
| 10  | 节点状态      | `data.items[].node_states[]`    | 节点状态时间线（见下）                                                                   |
| 11  | 开始时间      | `data.items[].started_at`       | 时间                                                                                     |
| 12  | 结束时间      | `data.items[].finished_at`      | 时间；空 → `—`                                                                           |

**节点状态明细**（`node_states[]` 的元素字段）

| 字段路径                                 | 呈现                                                                          |
| ---------------------------------------- | ----------------------------------------------------------------------------- |
| `data.items[].node_states[].node_id`     | 节点标识（对应 DSL 节点 ID）                                                  |
| `data.items[].node_states[].status`      | 徽章：`pending` / `running` / `succeeded` / `failed` / `skipped` / `canceled` |
| `data.items[].node_states[].started_at`  | 时间                                                                          |
| `data.items[].node_states[].finished_at` | 时间；空 → `—`                                                                |
| `data.items[].node_states[].error_code`  | 整数；空 → `—`                                                                |

> **规则 CV-27**：**平台不是执行引擎**（ADR-0014、ADR-0004）。`data.status` 是 **Temporal 执行态的镜像**，不是平台自己的状态机。控制台**不得**提供"重试执行"按钮（重试由 Temporal 侧或上游触发），**不得**把镜像状态当作权威态展示为"期望"。
>
> **规则 CV-28**：`node_states[]` 是具名数组，但**渲染必须容错**：缺 `node_id` 的节点显示"未知节点"；缺时间的节点不参与甘特定位。**不得**因单条异常丢弃整个数组。

---

## 12. V-10 注册向导

**端点序列**：

1. `POST /v1/projects/{project_id}/agents/validate`（`AgentManifest` → 校验结果）——**dry-run**
2. `POST /v1/projects/{project_id}/agents/register`（请求体 `RegisterRequest{manifest, dry_run?}`；幂等键走 **`Idempotency-Key` 请求头**，C-70）

**权限**：`agent:register`；主体为 Bootstrap + User（[`api-index.md`](../contracts/api-index.md) §3.1）

### 12.1 向导步骤与字段

向导共 **8 步**，每一步对应 `AgentManifest` 的一个或几个**顶层块**。步骤条常驻页顶，
可点着直接跳到任意一步。字段语义与取值范围见
[`agent-manifest.md`](../contracts/agent-manifest.md)；跨字段规则 R-01 ~ R-12 **全部**
由服务端裁决，前端**一条也不复刻**（CV-01）。

| 步骤              | 表单内容                                                      | Manifest 块                          | 校验端点   |
| ----------------- | ------------------------------------------------------------- | ------------------------------------ | ---------- |
| 1. 基本信息       | Manifest 版本、智能体身份与归属、注册环境                     | `schema_version`、`agent`、`project` | `validate` |
| 2. 能力定义       | 能力名、描述、输入 / 输出 Schema、流式 / 异步、危险标记、标签 | `capabilities[]`                     | `validate` |
| 3. 接入配置       | 协议、接入模式、适配器、地址与路径、超时、载荷上限            | `runtime`                            | `validate` |
| 4. 认证配置       | 认证方式 + 分支字段（见步骤 4）                               | `auth`                               | `validate` |
| 5. 健康与可观测   | 心跳间隔、离线超时、上报开关、OTel 端点                       | `health`、`observability`            | `validate` |
| 6. 依赖声明       | 依赖的智能体名、能力名、是否可选                              | `dependencies[]`                     | `validate` |
| 7. 资源与生命周期 | 并发上限、限流、单能力并发上限、载荷上限、废弃 / 下线时间     | `resources`、`lifecycle`             | `validate` |
| 8. 确认与提交     | Manifest 汇总预览、校验、提交                                 | —                                    | `register` |

#### 步骤 1 · 基本信息

| 表单项        | Manifest 字段         | 必填 | 说明                                                                                            |
| ------------- | --------------------- | ---- | ----------------------------------------------------------------------------------------------- |
| Manifest 版本 | `schema_version`      | 是   | 闭集：`1.0` / `1.1`；1.0 视为 native 模式且 `auth` 不使用 `secret_ref`                          |
| 智能体名      | `agent.name`          | 是   | 租户内唯一（大小写不敏感），小写开头                                                            |
| 展示名        | `agent.display_name`  | 是   | 1 ~ 128 字符                                                                                    |
| 智能体类型    | `agent.type`          | 是   | 闭集：`llm_agent` / `workflow_agent` / `api_agent` / `rpa_agent` / `human_agent` / `tool_agent` |
| 版本号        | `agent.version`       | 是   | SemVer；MAJOR 变更属破坏性变更                                                                  |
| 描述          | `agent.description`   | 是   | ≤ 1024 字符                                                                                     |
| 厂商          | `agent.vendor`        | 否   |                                                                                                 |
| 标签          | `agent.tags`          | 否   | 逗号分隔 → 字符串数组                                                                           |
| 负责团队      | `agent.owner_team`    | 否   | 告警路由与成本归集用                                                                            |
| 注册环境      | `project.environment` | 是   | 环境**名**（不是 id）；平台按 `(project_id, environment)` upsert 解析（CV-38）                  |
| 目标项目      | `project.project_id`  | 是   | 取自路由 `projectId`，**不可编辑**                                                              |

#### 步骤 2 · 能力定义

能力可增删，每条能力一组字段。

| 表单项      | Manifest 字段                    | 必填 | 说明                                                                  |
| ----------- | -------------------------------- | ---- | --------------------------------------------------------------------- |
| 能力名      | `capabilities[].name`            | 是   | 同一 Manifest 内唯一（R-03，服务端裁决）                              |
| 描述        | `capabilities[].description`     | 是   |                                                                       |
| 输入 Schema | `capabilities[].input_schema`    | 是   | JSON 对象文本；**非法 JSON 时不发请求**（本地格式检查拦下，见步骤 8） |
| 输出 Schema | `capabilities[].output_schema`   | 是   | 同上                                                                  |
| 支持流式    | `capabilities[].supports_stream` | 是   | `runtime.streaming = false` 时必须为 `false`（R-04，服务端裁决）      |
| 支持异步    | `capabilities[].supports_async`  | 是   | `runtime.async_task = false` 时必须为 `false`（R-05，服务端裁决）     |
| 危险能力    | `capabilities[].dangerous`       | 否   | 勾选后必须给出醒目提示（CV-12）                                       |
| 标签        | `capabilities[].tags`            | 否   | 逗号分隔                                                              |

#### 步骤 3 · 接入配置

| 表单项           | Manifest 字段               | 必填 | 说明                                                                         |
| ---------------- | --------------------------- | ---- | ---------------------------------------------------------------------------- |
| 接入协议         | `runtime.protocol`          | 是   | 闭集：`http` / `https` / `grpc` / `ws` / `mq`                                |
| 接入模式         | `runtime.contract_mode`     | 是   | 闭集：`native` / `adapted`；`adapted` 必须声明 `adapter`（R-06，服务端裁决） |
| 适配器           | `runtime.adapter`           | 否   | 仅 `adapted` 分支用                                                          |
| 适配器配置       | `runtime.adapter_config`    | 否   | 自由形状 JSON 对象；**非法 JSON 时不发请求**                                 |
| 基础地址         | `runtime.base_url`          | 是   | 协议须与 `runtime.protocol` 一致（R-07）；`prod` 强制 `https`（R-08）        |
| 调用路径         | `runtime.invoke_path`       | 是   |                                                                              |
| 健康路径         | `runtime.health_path`       | 是   |                                                                              |
| 支持流式         | `runtime.streaming`         | 是   | 开关本体；置 `false` 会连带约束能力声明（R-04）                              |
| 支持异步         | `runtime.async_task`        | 是   | 同上（R-05）                                                                 |
| 超时（毫秒）     | `runtime.timeout_ms`        | 是   | 整数；留空按 `0` 发出，范围由服务端按 schema 裁决                            |
| 载荷上限（字节） | `runtime.max_payload_bytes` | 否   | 整数                                                                         |

#### 步骤 4 · 认证配置

`auth` 是四分支 `oneOf`：**只提交当前分支用得上的字段**。

| 表单项   | Manifest 字段     | 适用分支                      | 说明                                                                             |
| -------- | ----------------- | ----------------------------- | -------------------------------------------------------------------------------- |
| 认证方式 | `auth.type`       | 全部                          | 闭集：`api_key` / `oauth2` / `mtls` / `none`                                     |
| 认证头   | `auth.header`     | `api_key`                     | 请求头名，如 `X-Agent-Key`                                                       |
| 密钥引用 | `auth.secret_ref` | `api_key` / `oauth2` / `mtls` | 只写**引用串**，不写真值（CV-14）；`schema_version = 1.1` 时出向认证必填（R-12） |
| 令牌地址 | `auth.token_url`  | `oauth2`                      |                                                                                  |
| 授权范围 | `auth.scopes`     | `oauth2`                      | 逗号分隔 → 字符串数组                                                            |
| CA 引用  | `auth.ca_ref`     | `mtls`                        | 只写引用串（CV-14）                                                              |

#### 步骤 5 · 健康与可观测

| 表单项         | Manifest 字段                     | 必填 | 说明                                        |
| -------------- | --------------------------------- | ---- | ------------------------------------------- |
| 心跳间隔（秒） | `health.heartbeat_interval_sec`   | 是   | 整数                                        |
| 离线超时（秒） | `health.offline_timeout_sec`      | 是   | 整数；须 ≥ 心跳间隔 × 2（R-01，服务端裁决） |
| 日志上报       | `observability.log_report`        | 是   |                                             |
| 指标上报       | `observability.metrics_report`    | 是   |                                             |
| Trace 传播     | `observability.trace_propagation` | 是   |                                             |
| OTel 端点      | `observability.otel_endpoint`     | 否   |                                             |

#### 步骤 6 · 依赖声明

| 表单项     | Manifest 字段               | 必填 | 说明                                                  |
| ---------- | --------------------------- | ---- | ----------------------------------------------------- |
| 目标智能体 | `dependencies[].agent_name` | 是   | 不得自依赖（R-09，服务端裁决）                        |
| 目标能力   | `dependencies[].capability` | 是   | 须存在于目标智能体已声明的能力中（R-11，服务端裁决）  |
| 可选依赖   | `dependencies[].optional`   | 否   | 一条都不填时整个 `dependencies` 键**不出现**（CV-06） |

#### 步骤 7 · 资源与生命周期

| 表单项           | Manifest 字段                          | 必填 | 说明                       |
| ---------------- | -------------------------------------- | ---- | -------------------------- |
| 并发上限         | `resources.max_concurrency`            | 是   | 整数                       |
| 限流（QPS）      | `resources.rate_limit_qps`             | 是   | 整数；`0` 表示不限流       |
| 单能力并发上限   | `resources.capability_max_concurrency` | 否   | JSON 对象：`能力名 → 整数` |
| 载荷上限（字节） | `resources.max_payload_bytes`          | 否   | 整数                       |
| 废弃时间         | `lifecycle.deprecate_after`            | 否   | 时间字符串                 |
| 下线时间         | `lifecycle.retire_after`               | 否   | 时间字符串                 |

> `lifecycle` 整块**可选**：两项都留空时**整个键不出现**（CV-06）。
>
> **没有"变更说明"字段**：`AgentManifest` 是 `additionalProperties: false`，契约里**不存在**
> 变更说明 / changelog 字段。版本语义由 `agent.version`（SemVer）承载，退役语义由
> `lifecycle` 承载。表单**不得**擅自往请求体里塞一个 `changelog` 键——多送一个键就会被
> schema 直接拒绝（422）。

#### 步骤 8 · 确认与提交

页面在此汇总将要提交的 Manifest 全文，并给出两个写操作。

| 动作           | 端点                                             | 请求体       | 幂等                         | 呈现           |
| -------------- | ------------------------------------------------ | ------------ | ---------------------------- | -------------- |
| 校验（不落库） | `POST /v1/projects/{project_id}/agents/validate` | `{manifest}` | —                            | §12.3 校验结果 |
| 提交注册       | `POST /v1/projects/{project_id}/agents/register` | `{manifest}` | `Idempotency-Key` **请求头** | §12.2 注册响应 |

两个请求体都**只有** `manifest` 一个键：`RegisterRequest` 是 `additionalProperties: false`，
多送一个键就会被 schema 拒绝（422）。幂等键**走请求头**（C-70），**不进请求体**。

> **本地格式检查**：JSON 语法错、整数格式错、"能力名 → 整数"映射形状不对时，表单**根本
> 组装不出请求体**——这时**不发请求**，直接在页面上指出是哪一项填错了。范围、必填、
> 跨字段规则一律**不在前端复刻**（CV-01）。
>
> **规则 CV-53**：幂等键的粒度是"**这一份 Manifest**"。Manifest 一改就换一把新键
> （同一把键配不同的 body 会被服务端判成冲突），同一份 Manifest 重复提交才是幂等命中。

### 12.2 注册响应

**`data` = `RegisterResponse`**

| 视图元素  | 字段路径              | 呈现                                                |
| --------- | --------------------- | --------------------------------------------------- |
| 智能体 ID | `data.agent_id`       | 等宽文本 + 复制                                     |
| 版本 ID   | `data.version_id`     | 等宽文本 + 复制                                     |
| 部署 ID   | `data.deployment_id`  | 等宽文本 + 复制                                     |
| 实例 ID   | `data.instance_id`    | 等宽文本 + 复制                                     |
| 环境 ID   | `data.environment_id` | 文本（与表单里的环境**名**成对出现，CV-38）         |
| 注册状态  | `data.status`         | 徽章：`enabled` / `registering`                     |
| 入向凭证  | `data.credential`     | **明文只显示一次**（字段见下）                      |
| 幂等命中  | `data.idempotent`     | `true` 时显示"该 Manifest 已注册，返回既有资源"横幅 |

> 注册状态是**闭集**（契约 `RegisterResponse.status.enum`），只有 `registering` 与
> `enabled` 两个取值——**没有** `draft`。前端不得自造第三个状态。

**注册响应中的凭证字段**（`data.credential`）

| 字段路径                     | 呈现                                  |
| ---------------------------- | ------------------------------------- |
| `data.credential.type`       | 徽章：`api_key` / `mtls`              |
| `data.credential.key`        | 入向 Agent Key 明文（**只显示一次**） |
| `data.credential.expires_at` | 过期时间；空 → `—`                    |

> **规则 CV-29**：`data.credential` 的明文在注册成功页**只渲染一次**，页面关闭或刷新后不可再取。必须在显眼位置写明"仅显示一次，请立即交给智能体运行环境"。这是因为入向凭证平台侧**只存哈希**（[`secrets-management.md`](../engineering/secrets-management.md) §3），平台无法二次取回。
> 幂等命中（`data.idempotent = true`）的响应**不含** `credential`——明文不重复下发。
>
> **规则 CV-30**：注册失败时错误响应走 `ErrorEnvelope`（`data` 恒为 `null`），响应里
> **不含任何明文凭证**。前端**不得**在失败路径上读取凭证字段——失败响应里根本没有
> `credential` 这个键，读它既拿不到值，也不得靠"读不到"来自我安慰式地显示一个空凭证框。

### 12.3 校验结果（dry-run）

`dry_run = true` 时**不落库、不写审计、不签发凭证**，响应的 `data` 形如 `ValidationResult`（与 `validateManifest` 的响应同形）——**没有**资源字段。

| 视图元素 | 字段路径                | 呈现                                                                                          |
| -------- | ----------------------- | --------------------------------------------------------------------------------------------- |
| 校验结论 | `data.valid`            | `true` → 绿色"通过"；`false` → 红色"未通过"，并展开错误列表                                   |
| 错误条数 | `data.errors`           | 列表长度；`valid = true` 时为空数组                                                           |
| 出错字段 | `data.errors[].path`    | JSON Pointer（如 `/agent/name`）——渲染为可点击的**字段定位**，点击跳到向导对应步骤的表单项    |
| 触发规则 | `data.errors[].keyword` | JSON Schema 关键字（如 `pattern`）或平台规则编号（如 `R-11`）——渲染为等宽标签                 |
| 错误说明 | `data.errors[].message` | 人类可读的原因                                                                                |
| 错误码   | `data.errors[].code`    | 数字码；前端**只展示**不解释，解释文案以 [`error-codes.md`](../contracts/error-codes.md) 为准 |

> **规则 CV-41**：`dry_run` 的错误列表是**逐条**呈现的，**不得**只显示第一条——一次注册可能有多个字段同时违规（`x-platform-rules` 的 R-01 ~ R-12 各自独立命中）。折叠展开的默认状态：第 1 条展开，其余折叠。

### 12.4 凭证轮换的双活窗口（**按方向分叉**）

轮换响应按**方向**给出不同字段，前端**必须**先看被轮换凭证的 `direction` 再决定渲染。

| 视图元素   | 来源                                         | 呈现                                            |
| ---------- | -------------------------------------------- | ----------------------------------------------- |
| 新凭证     | `POST .../credentials/{cred_id}/rotate` 响应 | 明文只显示一次（CV-15 同款提示）                |
| 双活截止   | 响应中的 `grace_until`（**仅入向存在**）     | 绝对时间 + 倒计时；出向时**整行不渲染**         |
| 旧凭证状态 | `data.items[].status`                        | 入向：窗口内仍为 `active`；出向：立即 `revoked` |

**两个方向的轮换语义完全不同**（SC-17 / SC-19 / SC-22）：

| 维度               | 入向（inbound）                                          | 出向（outbound）       |
| ------------------ | -------------------------------------------------------- | ---------------------- |
| 旧密文             | 窗口内**仍然有效**（双活）                               | **立即作废**，不等窗口 |
| 响应 `grace_until` | **有**（`now + 2 × heartbeat_interval_sec`）             | **恒不返回**           |
| 轮换后明文         | 返回一次（Agent Key）                                    | 返回一次（调用密钥）   |
| 轮换是否改寿命     | **继承**旧凭证的 `expires_at`——既不延长也不缩短（SC-31） | 同上（出向无寿命字段） |

> **规则 CV-31**（**仅入向**）：轮换**不是**立即吊销。双活窗口内新旧凭证**同时有效**（[`secrets-management.md`](../engineering/secrets-management.md) §6）。前端必须把"旧凭证在 X 时刻失效"讲清楚，**不得**显示"已吊销"。
>
> **规则 CV-44**（**仅出向**）：出向凭证轮换后**旧密文立即作废**，响应里**没有** `grace_until`。
> 前端**不得**对出向凭证显示任何"双活 / 宽限期 / 倒计时"文案，也**不得**把 `grace_until`
> 缺失渲染成"—"或"无限期"——那会让运维误以为旧密钥还能用。正确文案是"旧密钥已立即失效"。
> 同理，**规则 CV-31 对出向不成立**，前端不得对出向显示"已吊销"以外的过渡态描述。

### 12.5 设置类视图（V-11 / V-11b / V-11c）

#### V-11 项目设置

**路由**：`/projects/:projectId/settings`
**端点**：`GET /v1/projects/{project_id}` → `data` = `Project`
**写端点**：`PATCH /v1/projects/{project_id}`（`ProjectUpdate`）

| 视图元素 | 字段路径            | 呈现                                                                                        |
| -------- | ------------------- | ------------------------------------------------------------------------------------------- |
| 项目 ID  | `data.id`           | 等宽截断 ID                                                                                 |
| 内部名   | `data.name`         | 文本（不可改）                                                                              |
| 展示名   | `data.display_name` | 可编辑输入                                                                                  |
| 描述     | `data.description`  | 多行输入                                                                                    |
| 拥有者   | `data.owner_id`     | 文本（OIDC `sub`），不可编辑                                                                |
| 项目状态 | `data.status`       | 徽章：`active` / `archived` / `deleted`                                                     |
| 项目配置 | `data.settings`     | 自由形状 → JSON 编辑器（含 `rate_limits`，见 [`rate-quota.md`](../security/rate-quota.md)） |
| 创建时间 | `data.created_at`   | 时间                                                                                        |
| 更新时间 | `data.updated_at`   | 时间                                                                                        |

**写动作**

| 动作 | 端点                              | 请求体          | 权限点           | 成功后的前端行为                      |
| ---- | --------------------------------- | --------------- | ---------------- | ------------------------------------- |
| 保存 | `PATCH /v1/projects/{project_id}` | `ProjectUpdate` | `project:update` | 重新拉取项目详情（不乐观更新，CV-10） |

> **只读边界**：`ProjectUpdate.additionalProperties: false`——只允许 `display_name` /
> `description` / `settings` 三个键。`name`（内部名）、`owner_id`（OIDC `sub`）与
> `status` **不可改**：内部名改了会让既有数据全部对不上，所有者只能经平台运营通道变更，
> 项目状态由软删除驱动而不是编辑出来的。页面把这三项**只读展示**并说明原因，
> **不**提供"改内部名 / 改所有者 / 改状态"的动作（CV-01）。
>
> **CV-10**：保存**不做乐观更新**——成功后重新 `GET` 项目详情，表单回到服务端给的值。
>
> **CV-08**：`settings` 是自由形状对象（契约 `type: object`，无 `properties`），键由数据
> 决定。控制台给一个 JSON 编辑器但**不解析语义**；JSON 不合法（或不是对象）时在本地
> 拦下并说明，**不发请求**。

#### V-11b 环境设置

**路由**：`/projects/:projectId/environments`
**端点**：`GET /v1/projects/{project_id}/environments` → `data.items[]` = `Environment`
**写端点**：`POST /v1/projects/{project_id}/environments`、`PATCH /v1/projects/{project_id}/environments/{env_id}`、`DELETE /v1/projects/{project_id}/environments/{env_id}`

| 视图元素 | 字段路径                    | 呈现                                       |
| -------- | --------------------------- | ------------------------------------------ |
| 环境 ID  | `data.items[].id`           | 等宽截断 ID                                |
| 所属项目 | `data.items[].project_id`   | 文本                                       |
| 环境名   | `data.items[].name`         | 文本（Manifest 里用的**环境名**，见 C-07） |
| 展示名   | `data.items[].display_name` | 文本                                       |
| 默认环境 | `data.items[].is_default`   | 布尔；一个项目至多一个默认环境             |
| 环境配置 | `data.items[].config`       | 自由形状 → JSON 编辑器                     |
| 创建时间 | `data.items[].created_at`   | 时间                                       |
| 更新时间 | `data.items[].updated_at`   | 时间                                       |
| 操作     | —                           | 行内动作：编辑 / 删除（CV-52）             |

**写动作**

| 动作 | 端点                                                     | 请求体              | 权限点       | 备注                                                                         |
| ---- | -------------------------------------------------------- | ------------------- | ------------ | ---------------------------------------------------------------------------- |
| 新建 | `POST /v1/projects/{project_id}/environments`            | `EnvironmentCreate` | `env:create` | 请求体只有 `name` / `display_name` / `is_default`                            |
| 编辑 | `PATCH /v1/projects/{project_id}/environments/{env_id}`  | `EnvironmentUpdate` | `env:update` | 请求体只有 `display_name` / `config`——**没有** `name`、**没有** `is_default` |
| 删除 | `DELETE /v1/projects/{project_id}/environments/{env_id}` | —                   | `env:delete` | 物理删除；仍被引用时服务端回 `20012` 并说明被什么挡住                        |

> **列表没有分页**：契约的 `data` **只有** `items`，没有 `page` / `page_size` /
> `total` / `has_next`。因此本页**不渲染**分页控件——套一层假分页元数据会让用户
> 以为能翻页，而服务端根本没有这个能力。
>
> **创建体与更新体不一样**：`EnvironmentCreate` 收 `name` / `display_name` /
> `is_default`；`updateEnvironment` 只收 `display_name` / `config`——环境名是 Manifest
> 里用的标识，改了会让既有部署对不上。因此控制台**不提供**"把已有环境设为默认 /
> 取消默认"的按钮：契约里**没有**这个动作，前端自造一个就等于凭空造语义（CV-01）。
> `is_default` **只在创建时**可设。
>
> **删除被拒时原样展示服务端的消息**：仍被部署 / 调用记录 / 编排引用时服务端回
> `20012`（HTTP 409）并说明 `current_state`。控制台**不**在前端复刻引用关系
> （CV-01）。

#### V-11c 成员管理

**路由**：`/projects/:projectId/members`
**端点**：`GET /v1/projects/{project_id}/members` → `data.items[]` = `Member`
**写端点**：`PUT /v1/projects/{project_id}/members/{user_id}`（`MemberUpsert`）、`DELETE /v1/projects/{project_id}/members/{user_id}`

| 视图元素    | 字段路径                  | 呈现                                                                                      |
| ----------- | ------------------------- | ----------------------------------------------------------------------------------------- |
| 成员记录 ID | `data.items[].id`         | 等宽截断 ID                                                                               |
| 所属项目    | `data.items[].project_id` | 文本                                                                                      |
| 用户 ID     | `data.items[].user_id`    | 文本（OIDC `sub`）                                                                        |
| 角色        | `data.items[].role`       | 徽章：`project_owner` / `project_admin` / `developer` / `operator` / `invoker` / `viewer` |
| 加入时间    | `data.items[].created_at` | 时间                                                                                      |
| 操作        | —                         | 行内动作：修改角色 / 移除（CV-52）                                                        |

**写动作**

| 动作     | 端点                                                 | 请求体         | 权限点          | 备注                                           |
| -------- | ---------------------------------------------------- | -------------- | --------------- | ---------------------------------------------- |
| 添加成员 | `PUT /v1/projects/{project_id}/members/{user_id}`    | `MemberUpsert` | `member:write`  | 有则改角色、无则建一条——**同一个端点**做两件事 |
| 修改角色 | `PUT /v1/projects/{project_id}/members/{user_id}`    | `MemberUpsert` | `member:write`  | 同上；`user_id` 是 OIDC `sub`，**不可改**      |
| 移除成员 | `DELETE /v1/projects/{project_id}/members/{user_id}` | —              | `member:delete` | 移除最后一个 owner 时服务端回 `10005`          |

> **分页**：成员列表**有**分页字段（`data.page` / `data.page_size` / `data.total` /
> `data.has_next`），翻页是**服务端 offset 分页**——前端**不得**在本地切片。
>
> **前端不预判角色高低**（CV-01）：服务端的三条硬约束（目标角色**不得高于**操作者、
> **不得**授予 `project_owner`、**不得**降级 / 移除最后一个 owner）由服务端裁决。
> 控制台**不**在表单里复刻这些规则——角色只是一个下拉，失败时**原样展示服务端的消息**。
> 注意下拉里的 `project_owner` **不禁用**：它是契约闭集里的一员，能不能给由服务端说了算。

> **规则 CV-38**：环境列表的"默认环境"标记与环境名必须**同时可见**——Manifest 用**环境名**（C-07），而调用与部署用**环境 ID**。控制台必须让用户同时看到二者（ID 与名称并列），否则用户无法判断 Manifest 里该填哪个。
>
> **规则 CV-39**：成员角色下拉的**可选项**来自 [`roles-permissions.md`](../security/roles-permissions.md) §2 的角色枚举，前端**不得**自行增删角色名。

### 12.6 V-13 自举凭证（Bootstrap Credentials）

**端点**：`GET /v1/projects/{project_id}/bootstrap-credentials` → `data.items[]` = `BootstrapCredential`
**写端点**：`POST /v1/projects/{project_id}/bootstrap-credentials`（签发）、`DELETE /v1/projects/{project_id}/bootstrap-credentials/{cred_id}`（吊销）

**这是一个租户级资源**。路径里的 `project_id` 只决定**谁能看 / 谁能签发**与审计归属；
凭证本身的作用面是**整个租户**（AS-29）。因此列表**不按项目过滤**——同一租户下换到
另一个项目打开本页，看到的是**同一份**列表。前端**不得**加一个"项目过滤"控件。

| 视图元素 | 字段路径                    | 呈现                                   |
| -------- | --------------------------- | -------------------------------------- |
| 凭证 ID  | `data.items[].id`           | 等宽截断 ID                            |
| 类型     | `data.items[].type`         | 文本（恒为 `bootstrap`）               |
| 作用域   | `data.items[].scope`        | 徽章（恒为 `tenant`）                  |
| 状态     | `data.items[].status`       | 徽章：`active` / `revoked` / `expired` |
| 密钥前缀 | `data.items[].key_prefix`   | 等宽文本                               |
| 过期时间 | `data.items[].expires_at`   | 时间                                   |
| 最近使用 | `data.items[].last_used_at` | 时间；空 → `—`                         |
| 创建时间 | `data.items[].created_at`   | 时间                                   |
| 操作     | —                           | 行内动作：吊销（CV-52）                |

> **分页**：自举凭证列表**有**分页字段（`data.page` / `data.page_size` /
> `data.total` / `data.has_next`），翻页是**服务端 offset 分页**——前端**不得**在
> 本地切片。

**动作**

| 动作 | 端点                                                               | 权限点                        | 备注                                                           |
| ---- | ------------------------------------------------------------------ | ----------------------------- | -------------------------------------------------------------- |
| 签发 | `POST /v1/projects/{project_id}/bootstrap-credentials`             | `bootstrap_credential:create` | 明文**只在签发响应返回一次**（AS-22），响应字段 `data.key`     |
| 吊销 | `DELETE /v1/projects/{project_id}/bootstrap-credentials/{cred_id}` | `bootstrap_credential:revoke` | **立即生效**（AS-31）；**不**级联到已签发的 Agent Key（AS-32） |

> **规则 CV-45**：自举凭证的明文与凭证 Tab 的明文一样**只显示一次**（AS-22 / CV-15），
> 但它的后果更重：吊销一把 bootstrap **不会**让已注册的智能体失效——
> 泄露一把 bootstrap key 的爆炸半径是**整个租户的注册端点**。
> 控制台必须在签发前把这句话明确摆出来。
>
> **规则 CV-46**：自举凭证**没有双活窗口**。吊销立即生效（AS-31），
> 前端**不得**渲染任何"宽限期 / grace_until"文案，也**不得**提供"轮换"按钮——
> bootstrap 没有轮换语义，重新签发一把新的才是唯一的"换钥"方式。
>
> **规则 CV-47**：自举凭证的**有效期由服务端定死**（`AUTH_BOOTSTRAP_KEY_TTL_SEC`）。
> 服务端只接受**不晚于**自身 TTL 的到期时刻，超限时后端返回 `10001`。
> 前端**不知道**这个 TTL 的具体数值，所以**不得**静默截断用户填的 `expires_at`
> ——那是"猜"一个上限并悄悄改掉用户的输入。正确做法是**原样提交**，让服务端裁决，
> 再**原样展示**服务端的拒绝消息（CT-31）。

---

## 13. 派生字段与计算规则（后端算，前端只渲染）

### 13.1 `runtime_status`（观测态）

**真源**：[`state-machines.md`](../domain/state-machines.md) §3。合成规则：

```
if deployment.status in ('disabled',) → 'disabled'
else if instance.health_status == 'unknown'  → 'unknown'
else if instance.health_status == 'healthy' → 'online'
else if instance.health_status == 'degraded' → 'degraded'
else if instance.health_status in ('unhealthy', 'unreachable') → 'offline'
```

前端**不做**这一步计算——它只读 `data.runtime_status`。

### 13.2 `status`（期望态）

目录对象期望态：`active` / `archived` / `deleted`。与 `runtime_status` **分列显示**（CV-07）。

### 13.3 `success_rate` / `error_rate`

后端计算，口径见 [`observability-slo.md`](../engineering/observability-slo.md)。前端只做百分比格式化（§2.5）。

### 13.4 灰度权重分布

`AgentSummary.weight` 是**单条 deployment 的权重值**。当前生效分布由前端基于**同 agent + 同环境 + `status = enabled`** 的多条 deployment 聚合计算：

```
占比_i = weight_i / Σ(weight_j) × 100%
```

> **规则 CV-32**：分布是**前端聚合展示**，因为列表接口一次返回同 agent 的多个 deployment 行。但**单条 weight 的写入必须走 `PATCH .../deployments/{deployment_id}`**，前端**不得**自行归一化后再写回原始权重（那会破坏后端的归一化基准）。写入时送原始 `weight` 值。
>
> **规则 CV-33**：当 Σweight = 0（所有部署权重为 0）时，展示"当前无流量分配"，**不**显示 `NaN%` 或除零错误。

### 13.5 派生只读字段汇总

| 派生项                        | 计算方式                          | 是否落库       |
| ----------------------------- | --------------------------------- | -------------- |
| `runtime_status`              | 后端合成（§13.1）                 | 否，响应时计算 |
| `success_rate` / `error_rate` | 后端聚合                          | 否             |
| `qps` / `p99_latency_ms`      | 后端按时间窗聚合                  | 否             |
| `Overview.*_count`            | 后端计数                          | 否             |
| 灰度占比                      | 前端聚合（§13.4）                 | 否             |
| 在线/离线占比                 | 后端 `online_count / agent_count` | 否             |

---

## 14. 字段来源覆盖率

### 14.1 正向覆盖（本文 → 后端）

本文引用的**每一个**字段路径都能在 `openapi.yaml` 的响应 schema 中找到。核验脚本：

```bash
python docs/platform/_check_console_coverage.py
```

脚本逻辑：

1. 从 `openapi.yaml` 的 `paths.*.*.responses` 出发，沿 `$ref` 传递闭包收集**全部响应可达 schema**；
2. 展开 `allOf`，抽取每个 schema 的**叶字段**（含嵌套具名对象的字段）；
3. 扫描 `console-views.md` 全文，检查每个叶字段名是否在文中出现；
4. 输出 **正向覆盖率**（文中出现过的叶字段 / 全部叶字段）与**反向覆盖率**（文中引用但后端不存在的字段）。

### 14.2 反向覆盖（后端 → 本文）

**判据**：反向覆盖率 = （在控制台中有展示位置的响应叶字段数）/（全部响应可达 schema 叶字段数）≥ **95%**。

未覆盖的字段**必须**在 §14.3 显式列出并说明原因（无展示需求 / 属于机器对机器场景 / 属于安全敏感字段）。

### 14.3 未在控制台展示的响应字段（白名单）

| 字段                                                                                                      | 原因                                                                                |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `Envelope.code` / `Envelope.message` / `Envelope.trace_id` / `Envelope.request_id` / `Envelope.timestamp` | 由 HTTP 客户端层统一处理（错误提示、trace_id 复制），不进入视图层字段表             |
| `Envelope.data`（错误包络）                                                                               | 失败时恒为 `null`（见 [`response-envelope.md`](../contracts/response-envelope.md)） |
| `ErrorEnvelope.*`                                                                                         | 同 `Envelope.*`                                                                     |
| `RegisterResponse.credential.*` 的**再次展示**                                                            | 明文只显示一次（CV-29），不做二次展示入口                                           |
| 自举凭证签发响应 `key` 的**再次展示**                                                                     | 明文只显示一次（AS-22 / CV-45），列表与详情**永不**带明文                           |
| `AuditEvent.tenant_id`                                                                                    | 恒等于当前租户，列默认隐藏但字段已在 §10 列出                                       |

> **规则 CV-34**：白名单**只允许缩小**，不允许新增接口时"顺手"把字段塞进白名单逃避覆盖率。新增响应字段若确实无展示需求，须在本文 §14.3 增加一行并写明原因。

### 14.4 非控制台端点（不产出视图）

以下端点**不面向控制台**，故不在 §1 视图清单中：

| 端点                                                             | 主体  | 用途                                               |
| ---------------------------------------------------------------- | ----- | -------------------------------------------------- |
| `POST /v1/agents/{agent_id}/heartbeat`                           | Agent | 智能体心跳                                         |
| `POST /v1/agents/{agent_id}/status`                              | Agent | 智能体状态上报                                     |
| `POST /v1/agents/{agent_id}/events`                              | Agent | 智能体事件上报                                     |
| `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`        | User  | 机器调用（非视图）                                 |
| `POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream` | User  | SSE 流式调用                                       |
| `POST /v1/projects/{project_id}/agents/{agent_id}/debug`         | User  | 调试调用                                           |
| `GET /v1/projects/{project_id}/agents/{agent_id}/metrics`        | User  | 指标查询（控制台经由 V-03 图表区消费，字段见 §16） |
| `GET /v1/projects/{project_id}/agents/{agent_id}/logs`           | User  | 日志查询（同上，字段见 §16）                       |

> **规则 CV-35**：视图与端点一对一的原则（CV-02）只对**控制台驱动**的端点成立。上表端点由**智能体或调用方**驱动，其响应字段在 §16 中单独列出。

---

## 15. 非视图数据区（指标 / 日志 / 事件流）

### 15.1 指标与日志

| 端点                                | 字段路径                       | 呈现                              |
| ----------------------------------- | ------------------------------ | --------------------------------- |
| `GET .../agents/{agent_id}/metrics` | `data.series[]`                | 折线图，每个序列一条线            |
| 同上                                | `data.series[].metric`         | 指标名（图例）                    |
| 同上                                | `data.series[].labels{}`       | 自由形状 → 图例后缀（`k=v` 拼接） |
| 同上                                | `data.series[].points[]`       | 数据点数组                        |
| 同上                                | `data.series[].points[].ts`    | X 轴时间点                        |
| 同上                                | `data.series[].points[].value` | Y 轴数值                          |
| 同上                                | `data.step_sec`                | 采样步长（秒），用于 X 轴刻度     |
| 同上                                | `data.range_start`             | 区间起点                          |
| 同上                                | `data.range_end`               | 区间终点                          |
| `GET .../agents/{agent_id}/logs`    | `data.items[]` = `LogEntry`    | 日志表（见下）                    |

**`LogEntry` 字段**

| 字段路径                  | 呈现                                  |
| ------------------------- | ------------------------------------- |
| `data.items[].timestamp`  | 时间（绝对）                          |
| `data.items[].level`      | 徽章（`debug`/`info`/`warn`/`error`） |
| `data.items[].service`    | 文本                                  |
| `data.items[].trace_id`   | 链接                                  |
| `data.items[].span_id`    | 等宽截断                              |
| `data.items[].agent_id`   | 链接                                  |
| `data.items[].capability` | 文本                                  |
| `data.items[].event`      | 代码标识                              |
| `data.items[].message`    | 文本（已由后端脱敏）                  |

### 15.2 实时事件流（SSE）

平台有**两条** SSE 通道，**帧格式不同**，消费方别混：

| 通道           | 端点                                                             | 帧                                       | `data:` 载荷                     |
| -------------- | ---------------------------------------------------------------- | ---------------------------------------- | -------------------------------- |
| 调用流         | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream` | `event: <类型>` + `data: <JSON>` + 空行  | `SseMessage.data`（见下表）      |
| **项目事件流** | `GET /v1/projects/{project_id}/events/stream`                    | `id: <event_id>` + `data: <JSON>` + 空行 | **裸 `RealtimeEvent`**（见下表） |

> **最容易误解的一条**：两条通道的 `data:` 里都**不是**统一包络——
> 没有 `code` / `data` / `message` / `request_id` / `timestamp` / `trace_id` 六个包络字段。
> 包络只出现在**普通 JSON 响应**里；SSE 是长连接，HTTP 响应头早已发出，包络既无处安放也无意义。
>
> 因此下面两张表的路径都只有**一层** `data` 前缀（形如 `data.event_id`），**不是**两层 `data` 嵌套。
> 控制台源码正是这么解析的：`apps/console/src/api/events.ts` 的 `parseRealtimeEvent()`
> 在顶层读 `event_id` / `event_type` / `aggregate.id`。

**调用流的 `data:` 字段**（`SseMessage.data`）

| 字段路径             | 呈现                                |
| -------------------- | ----------------------------------- |
| `data.trace_id`      | 链路链接                            |
| `data.span_id`       | 等宽截断                            |
| `data.seq`           | 序号（用于检测丢帧）                |
| `data.content`       | 文本增量（流式调用场景）            |
| `data.code`          | 业务码                              |
| `data.message`       | 消息文本                            |
| `data.finish_reason` | 结束原因                            |
| `data.usage{}`       | 自由形状 → 用量（token 等），键不定 |

**项目事件流的 `data:` 字段**（裸 `RealtimeEvent`）

| 字段路径              | 呈现                                         |
| --------------------- | -------------------------------------------- |
| `data.event_id`       | 事件去重键（前端按此去重）                   |
| `data.event_type`     | 事件类型（决定图标与刷新目标）               |
| `data.occurred_at`    | 时间                                         |
| `data.trace_id`       | 链接                                         |
| `data.aggregate.type` | 变更对象类型（`agent` / `alert` / `task` …） |
| `data.aggregate.id`   | 变更对象标识                                 |
| `data.payload{}`      | 自由形状 → 变更详情                          |

> **规则 CV-36**：SSE 事件是 **at-least-once** 投递（[`audit-events.md`](./audit-events.md)），前端**必须**按 `data.event_id` 做**幂等去重**——同一事件重复到达时只应用一次（否则计数会漂移）。
>
> **规则 CV-37**：前端**不得**在 SSE 事件里假定字段一定存在。事件负载按"至少含 `event_id` / `event_type` / `occurred_at`"处理，其余按可选处理。
>
> **规则 CV-40**：`data.seq` 用于**检测丢帧**。前端发现序号不连续时，必须提示"实时流可能丢失事件"，并触发一次全量刷新——**不得**静默继续。

### 15.3 上报受理响应（`AgentEventAccepted`）

`POST /v1/agents/{agent_id}/events`（智能体侧上报）返回的是**受理结果**，不是事件本体。
控制台**不展示**它，但它的字段决定了控制台**会看到什么**，所以在此登记：

| 字段路径           | 含义与控制台的关系                                               |
| ------------------ | ---------------------------------------------------------------- |
| `data.event_id`    | 事件 id（`evt_` 前缀）。**幂等命中**时是**既有**那一条的 id      |
| `data.event_type`  | 事件类型（19 种闭集之一）                                        |
| `data.accepted`    | 是否**新建**了事件。`false` = **幂等命中**（同一上报此前已入队） |
| `data.occurred_at` | 事件**发生**的时刻（不是入库时刻）                               |

> **规则 CV-51**：`data.accepted` 为 `false` 表示这次上报**没有**新建事件，**也没有**产生第二条审计行（A-28）。
> 因此控制台的**事件流**与**审计列表**都**不会**因为一次重试而多出一条——前端**不得**再按上报次数自行补计数。

---

## 16. 规则汇总

| 编号       | 规则                                                                                                                               |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **CV-01**  | 控制台不得持有业务口径；求和/状态判定/比例换算一律后端算                                                                           |
| **CV-02**  | 视图与端点一对一；非控制台端点须在 §14.4 显式列出                                                                                  |
| **CV-03**  | 具名对象数组必须有具名子字段；自由形状数组按宽松类型处理                                                                           |
| **CV-04**  | 任何错误态必须展示 `trace_id`                                                                                                      |
| **CV-05**  | `invoker` 的调用记录数据范围由服务端强制，前端不提供"按调用方筛选"                                                                 |
| **CV-06**  | `0` 与缺失必须视觉可区分（`0` 显示 `0`，缺失显示 `—`）                                                                             |
| **CV-07**  | 期望态与观测态必须分两列、不同色系（LF-12）                                                                                        |
| **CV-08**  | `top_errors` 自由形状，降级渲染不得白屏                                                                                            |
| **CV-09**  | V-02 列表默认可见列固定为 1~11（12~19 默认隐藏），其余在「列设置」开启                                                             |
| **CV-09a** | V-05 列表默认可见 11 列（1/2/4/9/11/12/13/14/15/17/18），其余 8 列默认隐藏                                                         |
| **CV-10**  | 写操作不用乐观更新，成功后重新拉取                                                                                                 |
| **CV-11**  | 权重取值范围从 schema 读，不得硬编码；调整时显示当前生效分布                                                                       |
| **CV-12**  | `dangerous` 徽章必须可见，危险能力调用需二次确认                                                                                   |
| **CV-13**  | 配置区显示 `version` 与 `updated_at`，写入回带 `ETag`                                                                              |
| **CV-14**  | `secret://` 只显示引用串，前端不解析真实值                                                                                         |
| **CV-15**  | 凭证永不显示明文；新明文只显示一次并明确提示                                                                                       |
| **CV-16**  | `runtime_dep` 与 `business_dep` 必须用不同图标区分                                                                                 |
| **CV-17**  | 拓扑画布不提供写交互                                                                                                               |
| **CV-18**  | 拓扑图例区分声明依赖与观测依赖                                                                                                     |
| **CV-19**  | `call_kind = debug` 必须标记且默认排除于 SLA 指标                                                                                  |
| **CV-19a** | 调试调用的排除只在当前页生效，页面必须标注该口径，`total` 不得由前端反推                                                           |
| **CV-20**  | `biz_code` 与 `http_status` 必须分列                                                                                               |
| **CV-20a** | 调用流水的数据范围由服务端强制，前端不提供"按调用方筛选"控件                                                                       |
| **CV-21**  | `spans[]` 降级安全渲染，永不抛错                                                                                                   |
| **CV-21a** | `span_id` 是平台自己的 `call_…` id，不得因非 W3C 形态而丢弃跨度                                                                    |
| **CV-21b** | 链路图用甘特图（不保证嵌套的数据不画火焰图），旁有等价表格                                                                         |
| **CV-22**  | `result.__ref` 渲染为"结果已外置"链接，不展开原文字段                                                                              |
| **CV-23**  | 任务页优先 SSE，降级轮询需显式提示                                                                                                 |
| **CV-24**  | `expr` 平台预置、用户不可编辑；列表可只读展示，预置与自建规则一视同仁                                                              |
| **CV-25**  | 告警指标下拉来自指标字典，不可自由输入                                                                                             |
| **CV-26**  | 审计页只读，脱敏在后端完成                                                                                                         |
| **CV-26a** | 审计是**项目**作用域，租户级事件（`project_id = NULL`）不在本端点出现                                                              |
| **CV-26b** | 审计列表按 `created_at` 倒序，时间用绝对时间                                                                                       |
| **CV-27**  | 编排执行态是 Temporal 镜像，不提供"重试执行"按钮                                                                                   |
| **CV-28**  | `node_states[]` 缺字段按未知渲染，不丢弃数组                                                                                       |
| **CV-29**  | 注册凭证明文只显示一次，失败路径不读凭证                                                                                           |
| **CV-30**  | 注册失败响应不含明文凭证，前端不读凭证字段                                                                                         |
| **CV-31**  | 轮换是双活窗口，不是立即吊销；必须展示 `grace_until`                                                                               |
| **CV-32**  | 灰度占比前端聚合展示，但写入送原始 `weight`                                                                                        |
| **CV-33**  | Σweight = 0 时显示"当前无流量分配"，不显示 `NaN`                                                                                   |
| **CV-34**  | 白名单只允许缩小，不允许新增逃避覆盖率                                                                                             |
| **CV-35**  | 视图-端点一对一原则只对控制台驱动的端点成立                                                                                        |
| **CV-36**  | SSE 按 `event_id` 幂等去重                                                                                                         |
| **CV-37**  | SSE 事件负载按"至少三字段"处理，其余可选                                                                                           |
| **CV-38**  | 环境 ID 与环境名必须同时可见（Manifest 用环境名，调用用环境 ID）                                                                   |
| **CV-39**  | 成员角色可选项来自角色枚举，前端不得自行增删                                                                                       |
| **CV-40**  | `seq` 不连续时提示丢帧并触发全量刷新，不得静默继续                                                                                 |
| **CV-41**  | dry-run 错误列表逐条呈现，不得只显示第一条                                                                                         |
| **CV-42**  | 启用/禁用是**部署行**动作，不得提供"智能体级一键停用"                                                                              |
| **CV-43**  | 新建凭证必须让用户选方向；入向分支不提供 `secret_ref` / `header` 输入                                                              |
| **CV-44**  | 出向轮换**无双活窗口**、无 `grace_until`，不得渲染任何宽限期文案                                                                   |
| **CV-45**  | 自举凭证明文只显示一次，且签发前必须提示"泄露影响整个租户的注册端点"                                                               |
| **CV-46**  | 自举凭证**无双活窗口**、无轮换语义，不得渲染宽限期文案或提供轮换按钮                                                               |
| **CV-47**  | 自举凭证有效期由服务端定死；`expires_at` 超限时不得静默截断                                                                        |
| **CV-48**  | 枚举值必须逐字取自契约（文档 / 前端代码 / i18n 三处对齐，CE-1~CE-3 机检）                                                          |
| **CV-49**  | 概览九张卡共用**一个** UTC 自然日窗口；`success_rate` 是**百分数**，字段缺失时显示 `—` 而不是 `0%`；前端**不得**自行换算窗口或比例 |
| **CV-50**  | 拓扑的节点类型 / 边类型图标与线型必须取自契约枚举；两类依赖必须用**不同**线型（实线 `depends_on` / 虚线 `invokes`），不得合并      |
| **CV-51**  | 上报幂等命中（`accepted=false`）不产生第二条事件与第二条审计行；前端不得按上报次数自行补计数                                       |
| **CV-52**  | 行级入口统一走最末的「操作」列；不得把数据列本身做成链接充当详情入口，也不占 `#` 编号                                              |
| **CV-53**  | 幂等键的粒度是"这一份 Manifest"：Manifest 一改就换新键；同键配不同 body 会被服务端判成冲突                                         |

---

## 17. 自检清单（实现期逐项打勾）

> **清单已全部勾选（2026-12-28）**：本文 §1 的 **18 个视图已全部落地**
> （[验证记录](../../VERIFICATION.md) §40 ~ §44，批次 A ~ E）。
> 下面每一项的核对结果都在那五节里——**机检**部分（字段绑定、反向覆盖率、
> 枚举闭集三处对齐）见 §14.1 / §14.2 与 `_check_console_coverage.py` 的
> **CE-1 ~ CE-3**；**行为**部分（去重、降级渲染、只读边界、明文一次性……）
> 见控制台的 **Vitest 用例**（`apps/console/test/`，26 个文件 / 250 条）。
>
> 清单保留成**可重勾**的形态：下次改动若碰了其中任何一条，就把它**改回未勾选**，
> 改完再勾上——这样"勾选"始终表示"最近一次核对时成立"，而不是"曾经成立过"。

- [x] 18 个视图的路由与 §1 一致
- [x] 每个字段绑定到正确的端点与 schema 路径（§3~§15 全部表格逐行核对）
- [x] `python docs/platform/_check_console_coverage.py` 反向覆盖率 ≥ 95%
- [x] 期望态与观测态分列且异色（CV-07）
- [x] `0` 与 `—` 视觉可区分（CV-06）
- [x] 所有错误态展示 `trace_id`（CV-04）
- [x] 写操作后重新拉取，无乐观更新（CV-10）
- [x] 凭证明文只显示一次（CV-15 / CV-29 / CV-31）
- [x] 权重调整走 `PATCH .../deployments/{deployment_id}`，范围取自 schema（CV-11）
- [x] `invoker` 的调用记录由服务端过滤（CV-05 安全侧）
- [x] SSE 按 `event_id` 去重（CV-36）
- [x] 告警指标下拉来自字典（CV-25）
- [x] 拓扑无写交互（CV-17）
- [x] 自由形状字段全部有降级渲染路径（CV-03 / CV-08 / CV-21 / CV-28）
- [x] V-05 列表默认可见列与 CV-09a 一致（11 列；其余 8 列在「列设置」开启）
- [x] 调试调用的排除口径已标注，`total` 不由前端反推（CV-19a）
- [x] 链路图是**甘特图**，旁有等价表格且行序一致（CV-21b / VS-15）
- [x] 缺 `name` / `start_time` / `duration_ms` 的跨度按 CV-21 降级渲染，一个都不丢（CV-21a）
- [x] 所有枚举值逐字取自契约：文档 / 前端代码 / i18n 三处对齐（CV-48；`_check_console_coverage.py` 的 CE-1~CE-3 全绿）
- [x] 概览九张卡的口径与 §3 一致：`success_rate` 是百分数、缺失显示 `—`、不按本地时区换算窗口（CV-49）
- [x] 拓扑的节点 / 边图标与线型取自契约枚举，两类依赖线型不同（CV-50）
- [x] 上报幂等命中不产生第二条事件与审计行，前端不自行补计数（CV-51）
- [x] 列表的行级入口统一在最末的「操作」列，且不占 `#` 编号（CV-52）
- [x] 编排的三个枚举闭集（编排状态 / 执行状态 / 节点状态）在文档、前端代码、i18n 三处逐字对齐（CV-48；CE-1.12~CE-1.15）
- [x] 编排执行态只读：页面**没有**「重试执行」入口，`node_states[]` 缺字段逐条兜底且不丢数组（CV-27 / CV-28）
- [x] 写动作的请求体**只**含契约允许的键（四个 schema 都是 `additionalProperties: false`）——多送一个键就是 422
- [x] `is_default` **只在创建时**可设：编辑对话框里**根本没有**「设为默认环境」控件（契约的更新体不含它，CV-01）
- [x] 成员角色下拉**恰好 6 个**选项且**不禁用** `project_owner`——角色高低由服务端裁决，前端不预判（CV-01 / CV-39）
- [x] 自举凭证：明文**只**显示一次（AS-22）、**没有**「轮换」按钮、**没有**「宽限」文案（CV-45 / CV-46）
- [x] 自举凭证的 `expires_at` **原样提交**——前端不知道服务端 TTL，**不**静默截断（CV-47）
- [x] 环境列表**不渲染**分页控件（契约的 `data` 里没有分页字段），成员 / 自举凭证翻页走**服务端** offset 分页（VS-22）
- [x] 三个新枚举闭集（项目状态 / 成员角色 / 自举凭证状态）在文档、前端代码、i18n 三处逐字对齐（CV-48；CE-1.16~CE-1.18）
- [x] V-10 注册向导共 **8 步**，每一步覆盖 §12.1 列出的全部 Manifest 块（含 `resources`、`observability`、`lifecycle`）
- [x] V-10 的请求体**只有** `manifest` 一个键，幂等键走 `Idempotency-Key` **请求头**（C-70）
- [x] V-10 改任何一处 Manifest 就换一把幂等键；同一份 Manifest 重复提交才是幂等命中（CV-53）
- [x] V-10 的 dry-run 错误**逐条**呈现，第 1 条展开、其余折叠，错误路径可点着跳到对应步骤（CV-41）
- [x] V-10 的入向凭证明文**只显示一次**，关闭后从页面上消失；幂等命中的响应**不含** `credential`（CV-29）
- [x] V-10 的失败路径**不读**凭证字段，失败响应的 `data` 恒为 `null`（CV-30）
- [x] V-10 的七个枚举闭集（schema_version / agent.type / protocol / contract_mode / auth.type / status / credential.type）在文档、前端代码、i18n 三处逐字对齐（CV-48；CE-1.19~CE-1.20 / CE-2h~CE-2n / CE-3h~CE-3n）

---

## 18. 相关文档

| 文档                                                                                     | 关系                                                        |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| [`console-visual-spec.md`](./console-visual-spec.md)                                     | 本文的视觉层配套（配色 / 图表 / 栅格 / 空态 / a11y / i18n） |
| [`../contracts/openapi.yaml`](../contracts/openapi.yaml)                                 | 接口与响应 schema 真源                                      |
| [`../contracts/api-index.md`](../contracts/api-index.md)                                 | 端点清单 / 认证主体 / 权限点                                |
| [`../contracts/agent-manifest.md`](../contracts/agent-manifest.md)                       | 注册向导的字段来源                                          |
| [`../contracts/stream-async.md`](../contracts/stream-async.md)                           | 任务 / 结果外置 / SSE 语义                                  |
| [`../domain/state-machines.md`](../domain/state-machines.md)                             | 期望态 / 观测态定义                                         |
| [`../domain/lifecycle-and-drift.md`](../domain/lifecycle-and-drift.md)                   | LF-12（期望态/观测态双显）                                  |
| [`../domain/sequences.md`](../domain/sequences.md)                                       | 时序与实现对应关系                                          |
| [`../security/roles-permissions.md`](../security/roles-permissions.md)                   | 权限点与数据范围                                            |
| [`../security/data-retention-and-masking.md`](../security/data-retention-and-masking.md) | 脱敏字典                                                    |
| [`./observability.md`](./observability.md)                                               | 指标 / 日志 / Trace 属性字典                                |
| [`./alert-rules.md`](./alert-rules.md)                                                   | 告警规则模型（C-29 裁决）                                   |
| [`./audit-events.md`](./audit-events.md)                                                 | 审计动作枚举与投递语义                                      |
| [`../engineering/secrets-management.md`](../engineering/secrets-management.md)           | 凭证轮换双活窗口                                            |
| [`../conflict-ledger.md`](../conflict-ledger.md)                                         | 冲突台账                                                    |
