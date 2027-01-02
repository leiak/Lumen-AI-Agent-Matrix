# 契约测试规范

> AgentVisor 平台契约（Contract）的层次界定、断言规则、用例编号体系与执行门禁。

**文档编号**：`ENG-CT-001`　**版本**：`v1.0.0`　**状态**：已生效　**最后更新**：2026-12-12

**真源定位**：本文档是**契约测试的层次划分、规则编号（`CT-01` ~ `CT-40`）、用例编号（`TC-*`）、断言判据与门禁级别**的唯一真源。契约**本身**（端点形状、错误码、Manifest、编排 DSL、流式与异步、Adapter）的真源在 `docs/contracts/`；本文档只规定**如何把它们断言成可执行的检查**，不重复定义任何契约内容。

**依赖真源**：[错误码真源](../../contracts/error-codes.yaml) · [OpenAPI 契约](../../contracts/openapi.yaml) · [Manifest Schema](../../contracts/agent-manifest.schema.json) · [编排 Schema](../../contracts/orchestration.schema.json) · [响应包络 Schema](../../contracts/response-envelope.schema.json) · [契约一致性校验器](../../contracts/verify-contracts.py)

**相关**：[CI/CD 流水线](../ci-cd.md) · [工程规范](../engineering-standards.md) · [里程碑](../../roadmap/milestones.md) · [错误码真源](../../contracts/error-codes.yaml) · [OpenAPI 契约](../../contracts/openapi.yaml) · [API 索引](../../contracts/api-index.md) · [角色与权限](../../security/roles-permissions.md) · [认证与安全](../../security/auth-security.md) · [流式与异步](../../contracts/stream-async.md) · [Adapter 接入契约](../../contracts/adapter-contract.md) · [编排 DSL 契约](../../contracts/orchestration.md) · [Manifest 样例语料](../../contracts/samples/README.md) · [冲突裁决台账](../../conflict-ledger.md)

---

## 0. 定位与四层"契约"概念界定

"契约"在本项目里指四件不同的事。混淆它们是契约测试最常见的失败根因——**测了一条错误层的契约，测试通过，真源却已漂移**。

| 层     | 名称     | 契约对象                           | 典型断言                                                     | 真源载体                                                   | 失败时后果                       |
| ------ | -------- | ---------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------- | -------------------------------- |
| **L1** | 文档契约 | 文档之间的**引用关系与编号体系**   | 相对链接可解析、ADR 编号连续、旧路径字面量清零、台账落点存在 | `docs/**/*.md`                                             | 读者按文档操作会走到不存在的路径 |
| **L2** | API 契约 | 对外 HTTP 接口的**形状与横切语义** | 端点集合、包络 6 字段、`code → HTTP`、幂等、分页、认证与授权 | `openapi.yaml` + `error-codes.yaml` + `api-index.md`       | 客户端与服务端对不上，无法集成   |
| **L3** | 数据契约 | **进入平台或离开平台的数据结构**   | Manifest JSON Schema、编排 DSL JSON Schema、样例语料正反绑定 | `agent-manifest.schema.json` + `orchestration.schema.json` | 脏数据入库，或合法数据被误拒     |
| **L4** | 行为契约 | **运行时的动作序列与状态迁移**     | SSE 事件序列、异步 24h 上限、灰度路由、Adapter 归一化        | `stream-async.md` + `adapter-contract.md` + C-21           | 运行时行为漂移，最难在事后发现   |

```mermaid
flowchart TD
    subgraph L1["L1 文档契约"]
        L1a["相对链接解析"] --> L1b["ADR 编号连续"] --> L1c["旧路径字面量清零"] --> L1d["台账落点存在"]
    end
    subgraph L2["L2 API 契约"]
        L2a["openapi-spec-validator"] --> L2b["operationId 三方一致"] --> L2c["包络 6 字段恒定"] --> L2d["code → HTTP 是函数"]
    end
    subgraph L3["L3 数据契约"]
        L3a["Manifest JSON Schema"] --> L3b["样例语料正反绑定"] --> L3c["x-platform-rules"] --> L3d["编排 O-01 ~ O-06"]
    end
    subgraph L4["L4 行为契约"]
        L4a["SSE 序列与 seq"] --> L4b["异步 24h 与结果外置"] --> L4c["灰度加权随机与 hit_weight"] --> L4d["Adapter 归一化"]
    end
    L1 --> L2 --> L3 --> L4
    L4 -.漂移反馈.-> L1
```

> **规则 CT-01**：每条契约测试用例必须**明确标注它断言的是 L1 / L2 / L3 / L4 哪一层**。跨层断言视为用例设计缺陷，需拆成两条。

---

## 1. 契约测试与 `verify-contracts.py` 的分工

`docs/contracts/verify-contracts.py` 是**静态真源校验器**：它读契约文件本身，验证"文件之间不矛盾"。它**不启动服务、不发请求**，因此**测不到运行时行为**。契约测试套件是它的补集：启动被测系统，验证"实现遵守契约"。二者**互补**而非重复。

| 检查项                                              | 判据（脚本实际实现）                                                                                                                                                  | 当前实际结果                                                                            | 失败含义                                                 | 层      |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------- |
| **V1** 码表无重复 code / 无同码双义                 | `error-codes.yaml` 中 `code` 不重复；`const` 不同时挂在两个 `code` 上；每条目有 `const`                                                                               | PASS —— **64 个码全部唯一**                                                             | 两个语义共用一个码，或一个语义挂两个码                   | L2      |
| **V2** `code → HTTP` 是函数                         | 每个码条目都有非空 `http` 字段                                                                                                                                        | PASS —— **全部 64 个码均已定义 http**                                                   | 同一语义在不同接口返回不同 HTTP，网关无法静态路由        | L2      |
| **V3a** OpenAPI 引用的码均存在                      | 扫描 `openapi.yaml` 的 `description` 中 4~5 位数字与 `examples` 中的 `code` 整数值，逐个比对码表                                                                      | PASS —— **OpenAPI 引用 63 个码，全部存在**                                              | 文档承诺了码表里没有的错误码                             | L2      |
| **V3b** OpenAPI 使用的错误 HTTP 状态有码对应        | 收集 `paths` 中所有 `>= 400` 的 response 状态码，每个必须在码表里至少有一个码用它                                                                                     | PASS —— **已用 13 个 HTTP 状态，全部有码对应**                                          | 接口声明了 `403` 却没有任何码对应它                      | L2      |
| **V3c** 码表 HTTP 状态被 OpenAPI 覆盖（**信息项**） | 恒为 PASS，只统计"仅在码表中的码"                                                                                                                                     | PASS —— 已使用 **63** 个；仅在码表中的 **1** 个：`0`（`0 OK` 无 HTTP 失败语义，属正常） | 码已定义但没有任何接口会用它                             | L2      |
| **V4** Schema 规则码合法                            | `agent-manifest.schema.json` 与 `orchestration.schema.json` 的 `x-platform-rules[].error_code` 必须存在于码表                                                         | PASS —— **全部规则码存在于码表**                                                        | 平台规则指向了不存在的错误码                             | L2 / L3 |
| **V5** 内嵌 schema 镜像零漂移                       | `openapi.yaml` 的 `components.schemas.AgentManifest` / `OrchestrationDsl` 与独立真源文件**逐字段相等**                                                                | PASS —— **AgentManifest / OrchestrationDsl 逐字段一致**                                 | 同一份 Schema 有两个副本且已分叉，离线与在线校验结论不同 | L3      |
| **V6** Manifest 样例语料（**仅 `--samples`**）      | `valid/` 下每份必须通过 JSON Schema；`invalid/` 下每份必须被拒绝，且文件名标注的码在码表中                                                                            | PASS —— **7 正 / 30 反，全部样例与期望一致**                                            | Schema 既漏拒非法 Manifest，又误拒合法 Manifest          | L3      |
| **V7** 平台规则与样例双向绑定（**仅 `--samples`**） | 每条 `x-platform-rule` 必须绑定 `sample`（可加 `extra_samples`），样例文件名标注的码 == 规则的 `error_code`；`invalid-platform-rules/` 下每个文件都必须被某条规则引用 | PASS —— **12 条规则**每条都绑定了码号一致的反例样例                                     | 跨字段规则没有反例，或反例与规则码对不上                 | L3      |
| **V8** 端点清单三方一致                             | `openapi.yaml` 的 `operationId` 集合 == `roles-permissions.md` §3 矩阵 == `api-index.md` §4 总表，**三者完全相等且各自无重复**                                        | PASS —— **三方各 65 个 operationId，集合完全相等**                                      | 有孤儿端点，或权限矩阵漏了一行                           | L2      |

> **规则 CT-02**：`verify-contracts.py` **只做静态真源校验**。凡是"要启动服务才能判定的"，一律不写进该脚本，而写进契约测试套件。V6 / V7 是样例语料校验，仅在传入 `--samples` 时执行。

> **规则 CT-03**：校验器输出为 **10 项**（V1、V2、V3a、V3b、V3c、V4、V5、V6、V7、V8）。CI 判据是"**共 10 项，失败 0 项**"，不是"退出码为 0"——缺少 `jsonschema` 依赖时脚本也会以 V6 FAIL 的形式体现，必须看具体项。

实测输出（仓库根目录执行 `python docs/contracts/verify-contracts.py --samples`，节选）：

```text
AgentVisor 契约一致性校验
[PASS] V1 码表无重复 code / 无同码双义        64 个码全部唯一
[PASS] V2 每个 code 唯一确定一个 HTTP 状态     全部 64 个码均已定义 http
[PASS] V3a OpenAPI 引用的错误码均存在于码表    OpenAPI 引用 63 个码，全部存在
[PASS] V3b OpenAPI 使用的错误 HTTP 状态有对应码 已用 13 个 HTTP 状态，全部有码对应
[PASS] V3c 码表 HTTP 状态均被 OpenAPI 覆盖（信息项）已被使用 63 个；仅在码表中的 1 个：[0]
[PASS] V4 Schema x-platform-rules 引用码合法   全部规则码存在于码表
[PASS] V5 openapi.yaml 内嵌 schema 镜像与真源一致  AgentManifest / OrchestrationDsl 逐字段一致
[PASS] V6 Manifest 样例语料（7 正 / 30 反）    全部样例与期望一致
[PASS] V7 平台规则与样例双向绑定（12 条规则）    每条 x-platform-rule 都绑定了码号一致的反例样例
[PASS] V8 端点清单三方一致（openapi == roles-permissions == api-index）
                                           三方各 65 个 operationId，集合完全相等
------------------------------------------------------------------------
共 10 项，失败 0 项
```

---

## 2. 被测契约清单

| 契约                                           | 真源文件                                            | 校验手段                                       | 门禁级别        |
| ---------------------------------------------- | --------------------------------------------------- | ---------------------------------------------- | --------------- |
| 端点形状（49 路径 / 65 operation / 54 schema） | `openapi.yaml`                                      | `openapi-spec-validator` 离线校验 + V8         | **P0** 阻塞合并 |
| 错误码表（64 个码）                            | `error-codes.yaml`                                  | V1 / V2 / V3a / V3b                            | **P0** 阻塞合并 |
| 错误码语义与处置建议                           | `error-codes.md`                                    | 引用格式检查（§4.1）+ 人工评审                 | P1 阻塞发布     |
| 统一响应包络（6 字段恒定）                     | `response-envelope.schema.json`                     | 内嵌 `Envelope` / `ErrorEnvelope` + 运行时断言 | **P0** 阻塞合并 |
| Manifest 结构 + 跨字段平台规则（R-01 ~ R-12）  | `agent-manifest.schema.json`                        | V6 正例语料（7 份）+ V7 双向绑定 + V4 码合法性 | **P0** 阻塞合并 |
| 编排 DSL 结构 + 图规则 O-01 ~ O-07             | `orchestration.schema.json` + `orchestration.md` §5 | JSON Schema 校验 + V5 镜像零漂移 + 保存前校验  | **P0** 阻塞合并 |
| 认证主体矩阵（5 类主体）                       | `auth-security.md` §1.2                             | 运行时 401 断言 + V8                           | **P0** 阻塞合并 |
| 权限矩阵（65 行）                              | `roles-permissions.md` §3                           | V8 行数与集合一致 + 逐行断言                   | **P0** 阻塞合并 |
| 端点清单与横切语义                             | `api-index.md` §4 / §5 / §6                         | V8 + AI-C4 ~ AI-C9 断言                        | **P0** 阻塞合并 |
| SSE 事件序列与 `seq` 规则                      | `stream-async.md` §2 ~ §4                           | 运行时协议违规注入                             | **P0** 阻塞合并 |
| 异步任务状态机与 24h 上限                      | `stream-async.md` §7 ~ §9                           | 运行时 + 故障注入                              | **P0** 阻塞合并 |
| Adapter 双模式                                 | `adapter-contract.md` §4 / §6                       | 契约测试套件两套（native / adapted）           | **P0** 阻塞合并 |
| 灰度归一化加权随机                             | C-21 裁决 + DDL `agent_deployments.weight`          | `hit_weight` 记账对账                          | P1 阻塞发布     |
| DDL 与冒烟                                     | `database-ddl.sql` / `ddl-smoke-test.sql`           | `psql` 执行 + 20 条冒烟用例                    | **P0** 阻塞合并 |
| 跨文档一致性                                   | `docs/**/*.md`                                      | §12 脚本                                       | **P0** 阻塞合并 |

> **规则 CT-04**：门禁级别只有三档——**P0**（阻塞合并）、**P1**（阻塞发布）、**P2**（仅告警）。契约门禁**不得**出现 `continue-on-error` / `allow_failure`（M0-11 / CI-01）。

---

## 3. OpenAPI 契约测试

`openapi.yaml` 是端点形状的唯一真源：**49 个 path**、**65 个 operation**、**54 个 schema**。

| 编号                  | 场景                   | 前置                                                     | 步骤                                                                | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                            | 层级 |
| --------------------- | ---------------------- | -------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-API-OPENAPI-1`    | OpenAPI 离线合法性     | 已装 `openapi-spec-validator`                            | 执行 `python -m openapi_spec_validator docs/contracts/openapi.yaml` | 退出码 0，输出 `docs/contracts/openapi.yaml: OK`；**不得**出现指向外部 URL 的 `$ref`（C-62）                                                                                                                                                                                                        | L2   |
| `TC-API-OPENAPI-2`    | `operationId` 全局唯一 | `openapi.yaml`                                           | 遍历 `paths` × 方法，收集全部 `operationId`                         | 收集到 **65** 个，集合大小 = 65（**无重复**）；每个形如 `^[a-z][A-Za-z0-9]*$`                                                                                                                                                                                                                       | L2   |
| `TC-API-OPENAPI-3`    | `operationId` 三方一致 | `openapi.yaml` + `roles-permissions.md` + `api-index.md` | 取三处 `operationId` 集合求差                                       | 三个差集**均为空**：openapi − roles = ∅，openapi − index = ∅，roles − index = ∅；三方各 **65** 个（V8）                                                                                                                                                                                             | L2   |
| `TC-API-OPENAPI-4`    | 路径形态分类           | `openapi.yaml`                                           | 按前缀归类 operation                                                | A 类（`/v1/projects/{project_id}/...`）**56** 个、B 类（`/v1/agents/{agent_id}/...`）**5** 个、C 类（`/v1/<资源>/{id}[/...]`）**4** 个，合计 **65**                                                                                                                                                 | L2   |
| `TC-API-OPENAPI-5`    | 错误响应与码表闭环     | `openapi.yaml` + `error-codes.yaml`                      | 遍历每个 operation 的 `responses` 中 `>= 400` 的状态码              | 每个错误状态在码表中**至少有一个码**映射到它（V3b 已用 **13** 个 HTTP 状态）；`description` 中出现的码号在码表内（V3a **63** 个）                                                                                                                                                                   | L2   |
| `TC-API-PAGED-1`      | 分页端点归属           | `openapi.yaml`                                           | 找出带 `page` / `page_size` 参数的 operation                        | 恰好 **12** 个，且**全部是 GET**；`listEnvironments` **不在**其中（环境数天然有界）                                                                                                                                                                                                                 | L2   |
| `TC-API-IDEMPOTENT-1` | 幂等端点归属           | `openapi.yaml`                                           | 找出声明 `Idempotency-Key` 请求头的 operation                       | 集合**恰好** = `{registerAgent, invokeAgent}`；其余端点**忽略**该头（不报错）                                                                                                                                                                                                                       | L2   |
| `TC-API-ENVELOPE-1`   | 统一包络 6 字段恒定    | 被测平台实例                                             | 对成功响应与失败响应各取一次                                        | 顶层字段集**恒为** `{code, message, data, trace_id, request_id, timestamp}`，**不多不少**；失败时 `data` **恒为 `null`**（不是 `{}`、不是省略）；`trace_id` 匹配 `^tr_[0-9A-HJKMNP-TV-Z]{26}$`，`request_id` 匹配 `^req_[0-9A-HJKMNP-TV-Z]{26}$`；成功时 `code == 0`，失败时 `code != 0` 且取自码表 | L2   |

> **规则 CT-05**：`openapi.yaml` 必须能被 `openapi-spec-validator` **离线**校验。指向外部文件/URL 的 `$ref` 一律不允许（C-62），Schema 真源以独立文件 + 内嵌镜像 + 同步脚本 + 漂移校验的"四件套"落地。

> **规则 CT-06**：`operationId` 是端点在三份文档中的**唯一连接键**。新增端点必须**先改 `openapi.yaml`**，再改 `api-index.md` §4，最后改 `roles-permissions.md` §3——三处缺一即失败。

---

## 4. 错误码契约测试

### 4.1 唯一性、双向映射与 `details`

| 编号                | 场景                 | 前置                                | 步骤                                                          | 断言（具体到字段与码值）                                                                                                                                                                               | 层级 |
| ------------------- | -------------------- | ----------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `TC-CODE-UNIQUE-1`  | 码表唯一性           | `error-codes.yaml`                  | 遍历 `codes[]`                                                | `code` 无重复（当前 **64** 个）；`const` 无重复；无条目缺 `const`（V1）                                                                                                                                | L2   |
| `TC-CODE-HTTP-1`    | `code → HTTP` 是函数 | `error-codes.yaml`                  | 检查每个码条目的 `http`                                       | 每个码**有且仅有一个** `http`；当前 **64** 个全部已定义（V2）。反例：`20002 AGENT_VERSION_EXISTS` 恒为 `409`                                                                                           | L2   |
| `TC-CODE-REF-1`     | OpenAPI ↔ 码表闭环   | `openapi.yaml` + `error-codes.yaml` | 双向比对                                                      | OpenAPI 侧引用 **63** 个码，全部存在；码表侧 HTTP 状态被全部覆盖（V3a / V3b / V3c）                                                                                                                    | L2   |
| `TC-CODE-DETAILS-1` | `details` 字段闭集   | `error-codes.yaml` + 运行时失败响应 | 对每个失败响应取 `details` 的键，与码表 `details.fields` 比对 | `details` 的键**只能**取自该码的 `fields`；`details.required` 中的键**不得缺失**。例：`30015 STREAM_PROTOCOL_VIOLATION` 的 `details` 必带 `capability` 与 `reason`，`expected_seq` / `actual_seq` 可选 | L2   |

> **规则 CT-07**：文档中引用错误码**必须**写成 `20002 AGENT_VERSION_EXISTS` 形式（数字 + 常量名），数字与 `error-codes.yaml` 的 `code` 字段逐字一致。禁止只写数字、禁止只写常量名、禁止使用码表中不存在的常量名。禁止在任何文档中**复制整张码表**——需要总览时只给"码 → 含义 → 是否可重试"摘要并注明真源链接。

> **规则 CT-08**：**作废码位保留不复用**（`10008 RETIRED_INVALID_CURSOR`）、**预留码位不可使用**（`10009 RESERVED`）。已发布码的语义**冻结**，语义变化必须新增码。

### 4.2 新增错误码的三步流程

| 步骤           | 动作                                                                                                                                                                                                  | 落地文件                                                                | 触发的校验                           |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------ |
| **① 登记**     | 在 `codes[]` 中新增条目：`code`（分区内下一个未使用的 5 位数，**不复用作废码位**）、`http`、`const`、`name_zh`、`name_en`、`category`、`retryable`、`fatal`、`details`（无则省略该键）、`description` | `error-codes.yaml`                                                      | V1（唯一性）、V2（`http` 存在）      |
| **② 引用**     | 在 `openapi.yaml` 中**至少一处**使用该码——在 `description` 里同时写出数字与常量名，或在 `examples` 的 `code` 字段写整数值                                                                             | `openapi.yaml`                                                          | V3a（引用闭环）、V3c（覆盖统计）     |
| **③ 登记规则** | 若该码对应某条 JSON Schema 之外的平台规则，在 `x-platform-rules[].error_code` 中引用它，并绑定码号一致的反例样例                                                                                      | `agent-manifest.schema.json` / `orchestration.schema.json` / `samples/` | V4（规则码合法）、V7（样例双向绑定） |

```mermaid
flowchart TD
    A["提出新错误码需求"] --> B{"能否复用既有码?"}
    B -- 是 --> Z["复用，流程结束"]
    B -- 否 --> C["① 登记 error-codes.yaml"]
    C --> D{"const 全表唯一?"}
    D -- 否 --> C
    D -- 是 --> E["② 在 openapi.yaml 至少引用一次"]
    E --> F{"是否属于平台规则?"}
    F -- 否 --> I["跑 verify-contracts.py --samples"]
    F -- 是 --> G["③ x-platform-rules.error_code 引用<br/>并绑定 invalid-场景-码.json"]
    G --> I
    I --> J{"共 10 项全 PASS?"}
    J -- 否 --> K["CI 阻塞合并<br/>按 FAIL 项回到上一步"]
    K --> C
    J -- 是 --> L["重新生成 SDK 常量表<br/>更新 version / updated_at"]
```

| 编号            | 场景               | 前置           | 步骤                                                                                  | 断言（具体到字段与码值）                                                                                                                                                                    | 层级 |
| --------------- | ------------------ | -------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-CODE-NEW-1` | 新增错误码三步流程 | 一个待新增的码 | 按 §4.2 的 ① ② ③ 依次执行，再跑 `python docs/contracts/verify-contracts.py --samples` | 校验器输出 **共 10 项，失败 0 项**；新码的 `const` 在全表唯一；新码的 `http` 只对应一个状态；OpenAPI 中至少一处出现该码数字与常量名；`error-codes.yaml` 的 `version` 与 `updated_at` 已更新 | L2   |

---

## 5. Manifest 契约测试

Manifest 的结构真源是 `agent-manifest.schema.json`（`schema_version` 支持 `1.0` 与 `1.1`），分两层：

| 层             | 内容                                                                                                         | 判定手段    | 样例目录                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------- |
| **结构层**     | `required` / `pattern` / `enum` / `minItems` / `maxItems` / `additionalProperties: false` / `allOf` 内建条件 | JSON Schema | `samples/agent-manifest/valid/`（**7** 份）、`samples/agent-manifest/invalid/`（**30** 份） |
| **平台规则层** | 跨字段比较、唯一性、跨对象解析（`x-platform-rules` 的 R-01 ~ R-12）                                          | 平台校验器  | `samples/agent-manifest/invalid-platform-rules/`（**7** 份）                                |

> **关键区别**：`invalid/` 下的样例**必须被 JSON Schema 拒绝**；`invalid-platform-rules/` 下的样例**必须通过 JSON Schema**（结构合法）但**必须被平台规则拒绝**。两个目录**不得混放**，否则 `--samples` 会出现假失败。

| 编号                    | 场景                             | 前置                         | 步骤                                                                                          | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                             | 层级 |
| ----------------------- | -------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `TC-MANIFEST-VALID-1`   | 正例语料全部通过                 | `jsonschema` 已安装          | 对 `valid/` 下 **7** 份样例逐一 `Draft202012Validator.iter_errors`                            | 每个样例 **0 错误**。7 份分别覆盖：`valid-minimal`（native + api_key + 单能力）、`valid-full`（全字段）、`valid-adapter-mode`（adapted + adapter）、`valid-streaming-async`、`valid-native-oauth2`、`valid-prerelease-version`（`1.2.0-rc.1`）、`valid-schema-1.0-auth-without-secret-ref`（**1.0 承载式**：`auth` 无 `secret_ref`） | L3   |
| `TC-MANIFEST-INVALID-1` | 反例语料全部被拒且码号一致       | 同上                         | 对 `invalid/` 下 **30** 份样例逐一校验，并解析文件名中的码号                                  | 每份样例**至少 1 个** schema 错误；文件名标注的码在码表中存在。码号分布：`20001` **26** 份、`20007` **1** 份、`20015` **2** 份、`20016` **1** 份                                                                                                                                                                                     | L3   |
| `TC-MANIFEST-RULE-1`    | 平台规则与样例双向绑定           | `agent-manifest.schema.json` | 遍历 `x-platform-rules` 的 `sample` 与 `extra_samples`，再遍历 `invalid-platform-rules/` 目录 | **12** 条规则每条都有 `sample`；样例文件名标注的码 == 规则的 `error_code`（R-01→`20001`、R-03→`20006`、R-06→`20015`、R-09/R-11→`20017`、R-10→`20005`、R-12→`20001`）；目录下 **7** 个文件全部被某条规则引用，无孤儿（V7）                                                                                                            | L3   |
| `TC-MANIFEST-AUTH-1`    | 1.0 承载式：Manifest 不引用密钥  | 已注册的 1.0 智能体          | 校验 `valid/valid-schema-1.0-auth-without-secret-ref.json`                                    | `ok = true`；`auth` 只需 `type` + `header`，**没有** `secret_ref`（1.0 = 承载式，C-113）                                                                                                                                                                                                                                             | L2   |
| `TC-MANIFEST-AUTH-2`    | 1.1 引用式：缺 `secret_ref` 被拒 | 同上                         | 校验 `invalid/invalid-schema-1.1-auth-missing-secret-ref-20001.json`                          | `ok = false`；错误里存在 `rule_id = "R-12"` 且 `code = 20001 MANIFEST_INVALID`（不是笼统的 20001 之外的码，也不放行）                                                                                                                                                                                                                | L2   |
| `TC-MANIFEST-AUTH-3`    | 1.1 引用式：带 `secret_ref` 通过 | 同上                         | 在 AUTH-2 的样例上补回合法的 `secret_ref` 后重新校验                                          | `ok = true`；说明被拒的原因**只**是缺 `secret_ref`，而不是 1.1 全盘不可用                                                                                                                                                                                                                                                            | L2   |
| `TC-MANIFEST-NAME-1`    | 样例命名规范                     | `samples/agent-manifest/`    | 对全部样例文件名匹配"前缀（`valid` 或 `invalid`）+ `-` + 场景 + `-` + 5 位纯数字码 + `.json`" | 全部命中；错误码部分为**纯数字**（不带下划线、不带常量名）；场景部分为小写连字符，描述**被破坏的那一条约束**                                                                                                                                                                                                                         | L3   |
| `TC-REG-MANIFEST-1`     | 注册端点校验判定准确率 100%      | 预发环境                     | 对每份反例调用 `POST /v1/projects/{project_id}/agents/validate`                               | 每条违规**至少命中一个预期错误码**，判定准确率 **100%**（M1-7）。允许的码集合：`20001 MANIFEST_INVALID` / `20006 CAPABILITY_DUPLICATE` / `20007 SCHEMA_INVALID` / `20015 CONTRACT_MODE_UNSUPPORTED` / `20016 MANIFEST_VERSION_UNSUPPORTED` / `20017 DEPENDENCY_INVALID`                                                              | L3   |
| `TC-REG-NAME-1`         | 同租户重名被拒                   | 两个同租户项目               | 在**同一租户**的两个项目下注册同名 `agent.name`                                               | 第二次注册返回 **HTTP 409** + `code = 20005 AGENT_NAME_CONFLICT`，`details.name` 为该名称、`details.existing_agent_id` 指向先注册者（C-06：唯一性作用域是租户，键为 `lower(name)`）                                                                                                                                                  | L3   |
| `TC-REG-NAME-2`         | 跨租户同名允许                   | 两个不同租户                 | 在租户 A 与租户 B 各注册同名 `agent.name`                                                     | 两次注册**均成功**（HTTP 200，`code = 0`），**不返回** `20005`；`agents` 表唯一键为 `UNIQUE(tenant_id, lower(name))`                                                                                                                                                                                                                 | L3   |

> **规则 CT-09**：反例样例统一命名为 **`invalid-<场景>-<码>.json`**。`<码>` 为**纯数字**且必须等于该样例**实际预期**的语义码；`<场景>` 用小写连字符描述**被破坏的那一条约束**（不是笼统的"invalid"）。正例统一命名为 `valid-<场景>.json`，不加码号。

> **规则 CT-10**：平台规则样例**单独放在 `invalid-platform-rules/`** 目录，不得混入 `invalid/`。该目录的样例**不参与** `verify-contracts.py --samples` 的 `invalid/` 判定（它们的判定方向是"必须通过 schema"）。

平台规则样例的独立验证命令（确认它们**结构合法**、只由平台规则拒绝）：

```bash
python - <<'PY'
import json, os
from jsonschema import Draft202012Validator
v = Draft202012Validator(json.load(open("docs/contracts/agent-manifest.schema.json", encoding="utf-8")))
BASE = "docs/contracts/samples/agent-manifest/invalid-platform-rules"
for f in sorted(os.listdir(BASE)):
    if f.endswith(".json"):
        errs = list(v.iter_errors(json.load(open(os.path.join(BASE, f), encoding="utf-8"))))
        assert not errs, (f, errs[0].message)
        print(f, "-> 结构合法（由平台校验器拒绝）")
PY
```

实测输出（**7** 个文件，全部 `结构合法（由平台校验器拒绝）`）：`invalid-agent-name-conflict-20005.json`、`invalid-agent-name-conflict-peer-20005.json`、`invalid-dependency-capability-missing-20017.json`、`invalid-duplicate-capability-name-20006.json`、`invalid-offline-timeout-too-small-20001.json`、`invalid-protocol-mismatch-20001.json`、`invalid-self-dependency-20017.json`。

### 5.1 注册端点 HTTP 表面契约测试（`TC-REG-HTTP-*`）

`TC-REG-*` 的前四条（`IDEM-1/2`、`NAME-1/2`）断言的是**业务判定结果**；本小节的六条断言的是**HTTP 表面**——请求体怎么收、状态码怎么定、包络长什么样、失败怎么映射、链路标识怎么贯通、认证授权怎么前置。

**实现位置**：`apps/api/test/agents/register-agent.controller.test.ts`（`TC-REG-HTTP-1 ~ TC-REG-HTTP-6`）与 `apps/api/test/agents/register-agent.controller.test.ts` 的 `TC-CRED-LEAK-2` 段落；用例编排用例见 `apps/api/test/application/register-agent.usecase.test.ts`。

| 编号            | 场景                     | 前置 | 步骤                                                                                                                                                                                                       | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                                                                                                                       | 层级 |
| --------------- | ------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `TC-REG-HTTP-1` | 请求体解析与未知字段拒绝 | —    | 向 `POST /v1/projects/{project_id}/agents/register` 分别发送：非 JSON 对象数组、含未知字段 `idempotency_key` 的对象、缺 `manifest` 的对象、`dry_run` 非布尔值的对象、`Idempotency-Key` 长度 **129** 的请求 | 五种情形均返回 **HTTP 400** + `code = 10001 INVALID_PARAM`，`data == null`；`details.field` 依次为 `body` / `idempotency_key` / `manifest` / `dry_run` / `Idempotency-Key`；**用例不被调用**（请求在 Controller 层即被拒）。未知字段被拒依据 openapi `registerAgent` 请求体的 `additionalProperties: false`                                                                                                                    | L2   |
| `TC-REG-HTTP-2` | 状态码与包络字段集恒定   | —    | 让注册用例分别返回「新建成功」「幂等命中」「dry_run 校验通过」「dry_run 校验失败」四种结果                                                                                                                 | 新建成功 → **HTTP 201** + `code = 0`；幂等命中 → **HTTP 200** + `data.idempotent == true`，且 `data` **不含 `credential` 键**（字段**不存在**，不是 `null`——`null` 会被误读成"凭证为空"）；dry_run → **HTTP 200** + `data` 形如 `{valid, errors}`，校验失败时 `data.valid == false` 且 `data.errors[].path` / `.code` 存在。四种响应的包络字段集**恒为 6 项** `{code, message, data, trace_id, request_id, timestamp}`（C-18） | L2   |
| `TC-REG-HTTP-3` | 幂等键走请求头（C-70）   | —    | 分别带 / 不带 `Idempotency-Key` 请求头发起注册，并额外在请求体里塞 `idempotency_key`                                                                                                                       | 带请求头 → 用例收到的 `command.idempotency_key` 等于头值；不带 → 为 `undefined`；请求体里的 `idempotency_key` **不被采信**（按未知字段拒绝，用例不被调用）。幂等键**只走请求头**，不进请求体                                                                                                                                                                                                                                   | L2   |
| `TC-REG-HTTP-4` | 失败码 → HTTP 映射       | —    | 让用例分别抛 `20005 AGENT_NAME_CONFLICT`、`20008 HEALTH_CHECK_FAILED`、未知异常                                                                                                                            | `20005` → **HTTP 409**；`20008` → **HTTP 503**（C-11：依赖侧不健康，不是 422）；未知异常 → **HTTP 500** + `code = 50001 INTERNAL_ERROR`，且响应体**不含原始异常信息**（连接串等不得泄漏）；两种失败响应的 `data` 恒为 `null`，包络仍带 `timestamp`                                                                                                                                                                             | L2   |
| `TC-REG-HTTP-5` | 链路标识贯通             | —    | 发起一次成功注册与一次失败注册                                                                                                                                                                             | 响应头恒带 `X-Platform-Trace-Id`（`tr_` + 26 位 ULID）与 `X-Request-Id`（`req_` + 26 位 ULID）；包络里的 `trace_id` / `request_id` 与响应头**逐字相等**；**失败**响应的 `trace_id` 同样来自中间件，**不因抛异常而丢失**（C-19：`traceparent` 为唯一权威，头是镜像）                                                                                                                                                            | L2   |
| `TC-REG-HTTP-6` | 认证与授权前置           | —    | 以 `agent` 主体类型发起注册；以 `viewer` 角色的用户主体发起注册                                                                                                                                            | `agent` 主体 → **HTTP 401** + `code = 40002 UNAUTHENTICATED`（注册端点只接受用户主体，RP-03：机器主体不走 RBAC）；`viewer` 角色 → **HTTP 403** + `code = 40004 ROLE_FORBIDDEN` + `details.required_action == "agent:register"`；两种情形用例**均不被调用**                                                                                                                                                                     | L2   |

> **规则 CT-31**：注册端点的**入参校验必须发生在 Controller 层**，且**先于**用例调用——非法请求不得进入业务层（否则会产生"校验失败但副作用已发生"的空洞幂等语义）。同理，`Idempotency-Key` 的长度校验与未知字段拒绝都在 Controller 完成。

> **规则 CT-32**：**幂等命中（HTTP 200）的响应里 `credential` 字段必须整个不存在**，不能返回 `null`、不能返回空对象。`null` 与"字段缺失"在 JSON 里长得一样，但客户端据此分支的写法不同——把"没有凭证"表达成"没有这个字段"是唯一无歧义的做法。

### 5.2 版本生命周期契约测试（`TC-VER-*`）

版本生命周期是**行为契约（L4）**：状态机、日期语义、部署引用守卫都不是"形状"问题，而是"运行时该发生什么"的问题。领域内核是**纯函数**（`apps/api/src/domain/lifecycle/version-lifecycle.ts`），不依赖数据库与时钟，因此日期语义可以被确定性地断言。

**实现位置**：`apps/api/test/domain/version-lifecycle.test.ts`（`TC-VER-DOM-1 ~ TC-VER-DOM-6`）、`apps/api/test/application/version-lifecycle.usecase.test.ts`（`TC-VER-APP-1 ~ TC-VER-APP-6`）、`apps/api/test/agents/version-lifecycle.controller.test.ts`（`TC-VER-HTTP-1 ~ TC-VER-HTTP-5`）。

**契约依据**：[版本兼容 §5（日期语义）](../../contracts/version-compat.md) · [版本兼容 §6（状态机）](../../contracts/version-compat.md) · [版本兼容 §9.5（废弃端点迁移语义）](../../contracts/version-compat.md) · [API 索引 §8（端点矩阵）](../../contracts/api-index.md) · [冲突裁决台账 C-78](../../conflict-ledger.md)。

| 编号            | 场景                     | 前置 | 步骤                                                                                                                                              | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                        | 层级 |
| --------------- | ------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-VER-DOM-1`  | 生命周期日期的到期语义   | —    | 对 `deprecate_after = 2026-06-30` 分别取 `2026-06-30T00:00:00Z` / `2026-06-30T23:59:59Z` / `2026-07-01T00:00:00Z` 求值                            | 日期是 **UTC 日历日**，**当日结束时刻才到期**：前两者为 `false`、第三者为 `true`。`2026-06-30T23:30:00Z` 在 UTC+08:00 已是次日，但判定结果**不受本地时区影响**（否则同一份数据在不同机器上会得到不同结论）                                                                                      | L4   |
| `TC-VER-DOM-2`  | 生效日期与配置错误       | —    | 对 `resolveEffectiveDates` 分别喂：两日期齐全且顺序正确、只有 `retire_after`、`retire_after == deprecate_after`、`retire_after < deprecate_after` | 齐全且顺序正确 → 原样生效；只有 `retire_after` → `deprecate_after` **退化为**它（状态机要求先废弃再下线）；`retire_after ≤ deprecate_after` → 判为**配置错误**（`misconfigured = true`），**忽略** `retire_after`（结果中为 `undefined`）并保留 `deprecate_after`——**不**按更早的日期把版本下线 | L4   |
| `TC-VER-DOM-3`  | 状态机求值               | —    | 对状态 × 日期组合求值：`active` 未到期 / `active` 废弃日期到期 / `deprecated` 下线日期到期 / `active` 两日期都到期 / 配置错误                     | 迁移序列依次为 `[]` / `["deprecate"]` / `["retire"]` / `["deprecate","retire"]`；最终状态依次为 `active` / `deprecated` / `retired` / `retired` / `deprecated`；配置错误时产出 **1 条 warning** 且**不会自动退役**（只废弃、不下线）                                                            | L4   |
| `TC-VER-DOM-4`  | LF-09 部署引用守卫       | —    | 对已算出 `["retire"]` 的求值结果，分别以"仍被 `enabled` 部署引用"与"无引用"调用 `applyDeploymentGuard`                                            | 有引用 → 状态保持 `deprecated`、迁移序列清空、`blocked = "referenced_by_enabled_deployment"`；无引用 → 正常退役为 `retired`；**没有退役迁移时守卫不做任何事**（返回同一对象，不触发部署引用查询）                                                                                               | L4   |
| `TC-VER-DOM-5`  | 状态机定义与废弃许可     | —    | 读取 `VERSION_TRANSITIONS` 与 `canDeprecate`                                                                                                      | `retired` 的迁移集合为 `[]`（**终态**）；`active → ["deprecated"]`、`deprecated → ["retired"]`；`canDeprecate`：`active` / `deprecated` 为 `true`，`retired` 为 `false`                                                                                                                         | L4   |
| `TC-VER-DOM-6`  | Manifest 生命周期取值    | —    | 对 `parseLifecycleDates` 分别喂：合法 `lifecycle` 段、缺 `lifecycle` 段、`deprecate_after` 形状不对、Manifest 不是对象                            | 合法 → 两个日期原样取出；缺段 → 两个都是 `undefined`；**形状不对 → 整个忽略**（防御性取值，不信任上游，也不因此让注册失败）；Manifest 不是对象 → 两个都是 `undefined`                                                                                                                           | L3   |
| `TC-VER-APP-1`  | 版本列表                 | —    | 智能体不存在 / 智能体存在且有 3 个版本                                                                                                            | 不存在 → `20013 AGENT_NOT_FOUND`（404）；存在 → 按页返回 `items` + `total` + `has_next`，`has_next` 在还有后续页时为 `true`                                                                                                                                                                     | L4   |
| `TC-VER-APP-2`  | 读取路径上求值自动迁移   | —    | 一个 `deprecate_after` 已到期、当前仍为 `active` 的版本                                                                                           | 读取时**先求值、再落库**：读到的状态就是 `deprecated`，并写一条 `agent_version.deprecate` 审计（`from_status = active`、`to_status = deprecated`、`trigger = lifecycle_date`）；**还没到期 → 不落库、不写审计**（状态变更次数与审计条数保持为 0）                                               | L4   |
| `TC-VER-APP-3`  | LF-09 退役被部署引用阻塞 | —    | 一个 `retire_after` 已到期、仍被 `enabled` 部署引用的 `deprecated` 版本                                                                           | **不退役**，状态保持 `deprecated`；写一条 `agent_version.retire` 审计，`outcome = "blocked"`、`reason = "referenced_by_enabled_deployment"`；**同样的阻塞审计只记一次**（去重键命中时不重复写）；解除引用后再次读取 → 正常退役                                                                  | L4   |
| `TC-VER-APP-4`  | 版本详情                 | —    | 版本不存在 / 版本存在                                                                                                                             | 不存在 → `10004 NOT_FOUND`（404）；存在 → 详情带 `manifest`（能力的**唯一真源**，C-49）与 `capabilities` 派生索引                                                                                                                                                                               | L2   |
| `TC-VER-APP-5`  | 手工废弃                 | —    | 对 `active` 版本废弃 / 对已是 `deprecated` 的版本再废弃 / 版本不存在                                                                              | `active → deprecated` 并写审计；**幂等**：对已废弃版本再次废弃**不重复写审计**（`changed = false`）；版本不存在 → `10004 NOT_FOUND`                                                                                                                                                             | L4   |
| `TC-VER-APP-6`  | 终态不可迁移             | —    | 对 `retired` 版本调用废弃                                                                                                                         | `20018 VERSION_STATE_INVALID`（409），`details` 含 `current_state = "retired"`、`attempted_action = "deprecate"`、`allowed_states = ["active", "deprecated"]`                                                                                                                                   | L2   |
| `TC-VER-HTTP-1` | 版本列表响应             | —    | `GET /v1/projects/{project_id}/agents/{agent_id}/versions`                                                                                        | **HTTP 200** + `code = 0`；包络字段集**恒为 6 项**（C-18）；`data.items[].id` 取自 `version_id`；**未定义的字段（`changelog` / `deprecate_after` / `retire_after`）整个不出现**，而不是 `null`（与 CT-32 同一原则）                                                                             | L2   |
| `TC-VER-HTTP-2` | 分页参数校验（CT-31）    | —    | 分别传 `page = 0`、`page = "abc"`、`page_size = 201`、合法的 `page = 2 & page_size = 50`、不传分页参数                                            | 前三种 → **HTTP 400** + `10001 INVALID_PARAM`，`details.field` 依次为 `page` / `page` / `page_size`，且**用例不被调用**（校验在 Controller 层完成）；合法值被原样透传给用例；不传 → 用默认 `1` / `20`                                                                                           | L2   |
| `TC-VER-HTTP-3` | 版本详情                 | —    | `GET .../versions/{version_id}`                                                                                                                   | **HTTP 200**，`data` 含 `id` / `agent_id` / `version` / `status` / `created_at` + `manifest` + `capabilities`；版本不存在 → **HTTP 404** + `10004 NOT_FOUND`，`data == null`                                                                                                                    | L2   |
| `TC-VER-HTTP-4` | 废弃端点                 | —    | `POST .../versions/{version_id}/deprecate`                                                                                                        | 成功 → **HTTP 200**（**不是** NestJS `@Post` 的默认 201）+ `data.changed = true`；幂等命中 → 200 且 `changed = false`；终态 → **HTTP 409** + `20018 VERSION_STATE_INVALID`，`data == null`，`details.allowed_states == ["active", "deprecated"]`                                                | L2   |
| `TC-VER-HTTP-5` | 认证与授权               | —    | 以 `agent` 主体请求；再以 `viewer` 角色分别请求读与废弃                                                                                           | `agent` 主体 → **HTTP 401** + `40002 UNAUTHENTICATED`（端点只接受用户主体），用例不被调用；`viewer` **能读**（六个角色**都**有 `agent:version_read`）→ 200；`viewer` **不能废弃** → **HTTP 403** + `40004 ROLE_FORBIDDEN` + `details.required_action == "agent:version_deprecate"`              | L2   |

> **规则 CT-33**：版本生命周期的自动迁移**在读取路径上求值并落库**，不依赖调度器。**"列表里看到的"必须等于"实际生效的"**——若迁移只在后台任务里发生，读取方就会看到一个"已经过期却仍是 `active`"的版本。代价是同一时刻可能有多个读取方同时触发求值，因此状态变更与审计必须**幂等**（LF-09 的阻塞审计按去重键只记一次）。

> **规则 CT-34**：版本与部署的响应体里，**未定义 / 未提供**的字段**整个不出现**，不能返回 `null`；`PATCH` 请求中"**字段缺席 = 不改**"与"**空值 = 清除**"必须可区分。`null` 与"字段缺失"在 JSON 里长得一样，客户端据此分支的写法不同——把"没有这个值"表达成"没有这个字段"是唯一无歧义的做法（与 CT-32 同一原则）。

---

## 6. 编排 DSL 契约测试

结构真源是 `orchestration.schema.json`（`schema_version = "1.0"`）；语义与图规则真源是 `orchestration.md` §5。**JSON Schema 不做图算法**——环检测、入度计算、跨部署解析由平台编排服务在**保存 DSL 时**与**提交 workflow 时**各执行一次，失败统一返回 `20001 MANIFEST_INVALID`（HTTP 400）。

本节的用例落在**三个互不替代的层**上：

| 层            | 落点                                    | 测什么                                                       | 不测什么        |
| ------------- | --------------------------------------- | ------------------------------------------------------------ | --------------- |
| **静态校验**  | `packages/orchestration`                | 输入 DSL → 输出错误列表（`rule_id` + `node_id` + `message`） | 图能不能跑通    |
| **执行模型**  | `apps/orchestrator-service/src/domain/` | 图算法、表达式求值、节点状态迁移                             | HTTP 形状、鉴权 |
| **HTTP 表面** | `apps/api`                              | 入参形状、响应形状、错误码映射                               | DSL 语义        |

**静态校验通过不代表图能跑通，HTTP 层通过不代表语义正确**——三层各有用例，缺一层就是盲区。

### 6.1 图规则（`O-01` ~ `O-06`）

| 规则     | 触发条件                                                                   | 错误码                   |
| -------- | -------------------------------------------------------------------------- | ------------------------ |
| **O-01** | 图中不得有环（存在从某节点出发能回到自身的路径）                           | `20001 MANIFEST_INVALID` |
| **O-02** | 所有边的 `from` / `to` 必须指向存在的节点                                  | `20001 MANIFEST_INVALID` |
| **O-03** | 至少一个 `end` 节点（允许多个，但至少一个）                                | `20001 MANIFEST_INVALID` |
| **O-04** | `type=agent` 的节点必须声明 `agent.agent_name` 与 `agent.capability`       | `20001 MANIFEST_INVALID` |
| **O-05** | `agent_name + capability` 必须存在于目标项目、目标环境的**已部署**智能体中 | `20001 MANIFEST_INVALID` |
| **O-06** | 入口节点集合 = 入度为 0 的节点（不存在多个互不相连的起始子图）             | `20001 MANIFEST_INVALID` |

### 6.2 静态校验用例

| 编号                  | 场景                         | 前置                                                 | 步骤                                                              | 断言（具体到字段与码值）                                                                                                                               | 层级 |
| --------------------- | ---------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `TC-ORC-O01-1`        | 图中有环                     | 一份含 `a → b → a` 的 DSL                            | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/validate` | `data.valid == false`；`data.errors[]` 含 `{rule_id: "O-01", node_id: "a", message: ...}`；若走 `createOrchestration` 则返回 HTTP 400 + `code = 20001` | L3   |
| `TC-ORC-O02-1`        | 悬空边                       | 边 `to` 指向不存在的节点 `rule_edg`                  | 同上                                                              | `errors[]` 含 `rule_id == "O-02"`，`node_id == "rule_edge"`，`message` 指明 `rule_edg` 不存在                                                          | L3   |
| `TC-ORC-O03-1`        | 无 `end` 节点                | `nodes` 中无 `type == "end"`                         | 同上                                                              | `errors[]` 含 `rule_id == "O-03"`，`node_id` 为空串（错误与具体节点无关）                                                                              | L3   |
| `TC-ORC-O04-1`        | `agent` 节点缺 `capability`  | `nodes[].type == "agent"` 但 `agent.capability` 缺失 | 同上                                                              | `errors[]` 含 `rule_id == "O-04"`；JSON Schema 层同时报 `required` 错误（`errors[].rule_id == "SCHEMA"`）                                              | L3   |
| `TC-ORC-O05-1`        | 引用不存在的智能体/能力      | `agent.agent_name` 在目标项目该环境中未部署          | 同上                                                              | `errors[]` 含 `rule_id == "O-05"`，`message` 指明项目与环境                                                                                            | L3   |
| `TC-ORC-O06-1`        | 多个互不相连的起始子图       | 两个入度为 0 的节点                                  | 同上                                                              | `errors[]` 含 `rule_id == "O-06"`                                                                                                                      | L3   |
| `TC-ORC-RULE-1`       | 规则编号与错误码对齐         | `orchestration.md` §5 的规则表                       | 逐条比对真源登记的规则编号                                        | 每个已登记的 `O-0x` 都**能**取到错误码（无 `undefined`）；未登记的编号被**拒绝**（抛错），不是静默返回 `undefined`                                     | L3   |
| `TC-ORC-EXPR-VALID-1` | 未声明的 `inputs` 引用       | 一份引用了不存在入口参数的 DSL                       | 调用静态校验器                                                    | `errors[]` 含 `rule_id == "EXPR"`，并指明未声明的引用名                                                                                                | L3   |
| `TC-ORC-EXPR-VALID-2` | 未配对的插值                 | 一份含 `{{` 但没有 `}}` 的 DSL                       | 同上                                                              | `errors[]` 含 `rule_id == "EXPR"`（C-121：静态检查只做**结构级**——定界符配平）                                                                         | L3   |
| `TC-ORC-EXPR-VALID-3` | jsonpath 表达式不以 `$` 开头 | 一份 `expr` 为 `.a.b` 的 DSL                         | 同上                                                              | `errors[]` 含 `rule_id == "EXPR"`，并指明 jsonpath 必须以 `$` 开头                                                                                     | L3   |
| `TC-ORC-EXPR-VALID-4` | `output_map` 里的未声明变量  | 一份 `output_map` 引用未声明变量的 DSL               | 同上                                                              | `errors[]` 含 `rule_id == "EXPR"`，并指明变量名                                                                                                        | L3   |
| `TC-ORC-EXPR-VALID-5` | `condition` 节点参与检查     | 一份 `cases[].when` 有问题的 DSL                     | 同上                                                              | `errors[]` 含 `rule_id == "EXPR"`——**`condition` 节点的表达式同样进静态检查**（否则分支条件要到运行期才炸）                                            | L3   |
| `TC-ORC-EXPR-VALID-6` | `transform` 参与检查         | 一份 `transform.template` 有问题的 DSL               | 同上                                                              | `errors[]` 含 `rule_id == "EXPR"`                                                                                                                      | L3   |
| `TC-ORC-EXPR-VALID-7` | `subflow` 参与检查           | 一份 `subflow.input_map` 有问题的 DSL                | 同上                                                              | `errors[]` 含 `rule_id == "EXPR"`                                                                                                                      | L3   |
| `TC-ORC-EXPR-VALID-8` | 边上的 `condition` 参与检查  | 一份边 `condition` 有问题的 DSL                      | 同上                                                              | `errors[]` 含 `rule_id == "EXPR"`                                                                                                                      | L3   |
| `TC-ORC-EXPR-VALID-9` | jq 表达式不配平              | 一份 `expr` 定界符不配平的 jq                        | 同上                                                              | `errors[]` 含 `rule_id == "EXPR"`（C-121：不引入 jq / jsonpath 解析器依赖，静态检查只做结构级）                                                        | L3   |

### 6.3 执行模型：分支、并行、补偿

| 编号              | 场景                                  | 前置                                           | 步骤                 | 断言（具体到字段与码值）                                                                                                                | 层级 |
| ----------------- | ------------------------------------- | ---------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-ORC-EXEC-1`   | 线性流程                              | `first → done` 两个节点                        | 执行整张图           | `status == "completed"`；`outputs == {answer: "first"}`；执行顺序 `["first"]`；`node_states` 依次为 `first:succeeded`、`done:succeeded` | L4   |
| `TC-ORC-EXEC-2`   | `condition` 命中 `cases`              | 一个 `condition` 节点带两条 `cases`            | 执行整张图           | 只点亮**命中**的那条边（执行序列只含被选中的分支）；未命中的分支在 `node_states` 里 `status == "skipped"`；整体 `completed`             | L4   |
| `TC-ORC-EXEC-3`   | `condition` 为假                      | `condition` 的表达式求值为假                   | 执行整张图           | 分支节点**不被执行**（执行序列为空）；下游节点 `skipped`；整体 `failed` + `error_code == 20001`（没有走到 `end` 就是死路）              | L4   |
| `TC-ORC-EXEC-4`   | 边上的条件按声明顺序                  | `start` 有两条带 `condition` 的出边            | 执行整张图           | 取**第一条为真**的边（执行序列 `["start", "right"]`）——不是随机挑一条，也不是全挑                                                       | L4   |
| `TC-ORC-EXEC-5`   | 并行分支的归属                        | 一个 `parallel` 节点带两条 `parallel_branches` | 执行整张图           | 分支成员由**分支自己**跑，不被顶层入口提前拉起；每个成员**只跑一次**；`fork` 节点 `status == "succeeded"`；整体 `completed`             | L4   |
| `TC-ORC-EXEC-6`   | 失败补偿                              | 失败节点声明了 `compensate_with`               | 执行整张图           | 补偿节点**被执行**（执行序列含补偿节点）；整体 `failed` + `error_code == 30001`；补偿之后的节点 `skipped`                               | L4   |
| `TC-ORC-EXEC-7`   | 没走到任何 `end` 节点                 | 只有入口节点、无 `end`                         | 执行整张图           | `status == "failed"` + `error_code == 20001`                                                                                            | L4   |
| `TC-ORC-EXEC-8`   | 作用域里 `variables` 与 `inputs` 分家 | 编排带 `variables`，入口参数另有               | 执行整张图           | 节点看到的 `scope.variables` == **编排级变量**，`scope.inputs` == **入口参数**——两者不混                                                | L4   |
| `TC-ORC-TRUTHY-1` | 真值判定                              | —                                              | 直接调用真值判定函数 | 空串 / `0` / `false` / `null` / `undefined` 判为**假**；字符串 `"false"` 判为**真**（非空即真，**不**做字符串真值转换）                 | L4   |

### 6.4 节点执行与重试

| 编号              | 场景                        | 前置                                            | 步骤           | 断言（具体到字段与码值）                                                                                                         | 层级 |
| ----------------- | --------------------------- | ----------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-ORC-EXEC-9`   | `agent` 节点缺 `agent` 定义 | 一个 `type == "agent"` 但没有 `agent` 的节点    | 执行该节点     | `status == "failed"` + `error_code == 20001 MANIFEST_INVALID`；**一次调用都不发**（没有目标可调）                                | L4   |
| `TC-ORC-EXEC-10`  | 节点作用域透传              | 一个作用域齐备的执行                            | 执行该节点     | Activity 收到的 `tenant_id` / `environment_id` / `execution_id` / `node_id` / `input` 与作用域**逐字相同**                       | L4   |
| `TC-ORC-RETRY-1`  | 失败且错误码可重试          | `retry.max_attempts = 3`，目标先失败后成功      | 执行该节点     | 按 `max_attempts` **重试**并最终 `succeeded`；调用次数 == 3                                                                      | L4   |
| `TC-ORC-RETRY-2`  | 错误码不可重试              | 目标失败于 `30016`（真源里 `retryable: false`） | 执行该节点     | **不重试**（调用 1 次）；`error_code == 30016` 原样返回                                                                          | L4   |
| `TC-ORC-RETRY-3`  | `retry_on` 白名单命中       | `retry_on` 显式列出 `30016`                     | 执行该节点     | **重试**（调用 2 次）——白名单命中时**不**看真源元数据（CT-92）                                                                   | L4   |
| `TC-ORC-RETRY-4`  | `max_attempts` 缺省         | 节点未声明 `retry`                              | 执行该节点     | `max_attempts` 缺省为 **1**（不重试，调用 1 次）                                                                                 | L4   |
| `TC-ORC-RETRY-5`  | `max_attempts` 缺省值       | —                                               | 读归一化函数   | `readMaxAttempts(undefined) == 1`                                                                                                | L4   |
| `TC-ORC-RETRY-6`  | `max_attempts` 收敛区间     | —                                               | 读归一化函数   | `0` / `-3` → **1**；`5` → 5；`99` → **10**（收敛到 1~10，越界不能让 worker 崩）                                                  | L4   |
| `TC-ORC-RETRY-7`  | `backoff_ms` 收敛区间       | —                                               | 读归一化函数   | 缺省 **1000**；`-1` → 0；`700000` → **600000**（收敛到 0~600000）                                                                | L4   |
| `TC-ORC-RETRY-8`  | `backoff_multiplier` 收敛   | —                                               | 读归一化函数   | 缺省 **2**；`0` → 1；`11` → **10**（收敛到 1~10）                                                                                | L4   |
| `TC-ORC-RETRY-9`  | `max_backoff_ms` 缺省       | —                                               | 读归一化函数   | 缺省 == **不限**（`undefined`）；`-5` → 0；`4000000` → **3600000**                                                               | L4   |
| `TC-ORC-RETRY-10` | 下一次退避                  | —                                               | 读退避计算函数 | `nextBackoffMs(1000, 2, undefined) == 2000`；`(1000, 3, undefined) == 3000`；`(1000, 2, 1500) == 1500`（被上限**截断**，不放大） | L4   |
| `TC-ORC-RETRY-11` | 没有错误码不重试            | —                                               | 读重试判据函数 | `isRetryableCode(undefined, undefined) == false`；`isRetryableCode(undefined, [30002]) == false`（无错误码就没有重试依据）       | L4   |
| `TC-ORC-RETRY-12` | `retry_on` 是白名单         | —                                               | 读重试判据函数 | 列了就**只**重试列出来的：`30002` 在名单里 → true；`30001` 不在名单里 → false                                                    | L4   |
| `TC-ORC-RETRY-13` | 白名单优先于元数据          | —                                               | 读重试判据函数 | `30016` 在真源里 `retryable: false`，但显式列入 `retry_on` → **true**（用户显式列出的码就是要重试的）                            | L4   |
| `TC-ORC-RETRY-14` | 缺省按真源元数据判定        | —                                               | 读重试判据函数 | `retry_on` 缺省或为空数组时：`30001`（真源 `retryable: true`）→ true；`30016`（真源 `retryable: false`）→ false                  | L4   |

### 6.5 危险能力闸门

| 编号              | 场景                       | 前置                                          | 步骤                                                           | 断言（具体到字段与码值）                                                                                                                                                                                                                                                    | 层级 |
| ----------------- | -------------------------- | --------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-ORC-DANGER-1` | 危险能力必须显式放行       | 目标能力的 `capabilities[].dangerous == true` | 提交一个**未**置 `allow_dangerous: true` 的 `agent` 节点并执行 | 节点**失败**且 `error_code == 30016 DANGEROUS_CAPABILITY_FORBIDDEN`（HTTP 403）；**闸门在发起调用之前——一次 HTTP 都不发**；但**仍要落调用记录**（`result == "rejected"`、`call_kind == "orchestration"`、`error_message` 含 `allow_dangerous`），否则这次治理拒绝就"消失"了 | L4   |
| `TC-ORC-DANGER-4` | 显式放行后成功             | 同上                                          | 置 `allow_dangerous: true` 后执行同一节点                      | 节点**执行成功**（`status == "succeeded"`）；调用记录 `result == "success"`、`call_kind == "orchestration"`                                                                                                                                                                 | L4   |
| `TC-ORC-DANGER-2` | `allow_dangerous` 缺省     | 普通能力                                      | 执行该节点                                                     | Activity 收到的 `allow_dangerous == false`（缺省即**不放行**，不靠"字段缺席"表达）                                                                                                                                                                                          | L4   |
| `TC-ORC-DANGER-3` | `allow_dangerous` 原样透传 | 普通能力                                      | 置 `allow_dangerous: true` 后执行                              | Activity 收到的 `allow_dangerous == true`——workflow 侧**不**替平台做判断（闸门在 Activity 那一侧）                                                                                                                                                                          | L4   |

### 6.6 人工审批

| 编号                | 场景                 | 前置                                             | 步骤                               | 断言（具体到字段与码值）                                                                                                                        | 层级 |
| ------------------- | -------------------- | ------------------------------------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-ORC-APPROVAL-1` | 审批通过             | 一个 `human_approval` 节点                       | 投递 `approved: true` 后执行       | 节点 `status == "succeeded"`；`output == {approved: true}`（C-126：批准是成功）                                                                 | L4   |
| `TC-ORC-APPROVAL-2` | 审批被拒             | 同上                                             | 投递 `approved: false` 后执行      | 节点**仍算成功**；`output == {approved: false}`——拒绝**不是**失败，路由交给下游 `condition`（C-126）                                            | L4   |
| `TC-ORC-APPROVAL-3` | 审批等待超时         | 节点声明 `approval_timeout_ms`，**没人**投递结论 | 执行该节点                         | 节点 `status == "failed"` + `error_code == 30017 ORCHESTRATION_NODE_TIMEOUT`——**不是默认批准**（C-126）；`details` 带 `node_id` 与 `timeout_ms` | L4   |
| `TC-ORC-APPROVAL-4` | 信号在等时到达       | —                                                | 先 `wait(node_id)` 再投递          | 结论**立刻**唤醒等待者，`wait` 兑现为 `true`                                                                                                    | L4   |
| `TC-ORC-APPROVAL-5` | 信号先到             | —                                                | 先投递再 `wait(node_id)`           | 结论**不丢**：暂存后被取走，`wait` 兑现为 `true`（审批是异步的——人点同意时编排可能还没走到该节点）                                              | L4   |
| `TC-ORC-APPROVAL-6` | 先到的拒绝同样被记住 | —                                                | 先投递 `approved: false` 再 `wait` | `wait` 兑现为 `false`——拒绝不是失败，但要能被下游 `condition` 看到                                                                              | L4   |
| `TC-ORC-APPROVAL-7` | 暂存结论只取一次     | —                                                | 投递一次后 `wait` 两次             | 第一次兑现为 `true`；第二次**不再**有暂存结论（挂着等新信号，不复用旧结论）                                                                     | L4   |
| `TC-ORC-APPROVAL-8` | 节点之间互不串台     | —                                                | 分别向两个节点投递不同结论         | 两个节点各自拿到**自己的**结论（`true` / `false`），互不影响                                                                                    | L4   |

### 6.7 表达式方言与数据变换

| 编号                 | 场景                     | 前置                          | 步骤                                                            | 断言（具体到字段与码值）                                                                                              | 层级 |
| -------------------- | ------------------------ | ----------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-ORC-EXPR-1`      | 求值入口参数引用         | 作用域 `inputs.order_id`      | 求值 `{{ inputs.order_id }}`                                    | 结果 == `"ORD-1"`（原值，**不**被字符串化）                                                                           | L4   |
| `TC-ORC-EXPR-2`      | 求值编排级变量引用       | 作用域 `variables`            | 求值 `{{ variables.threshold.value }}`                          | 结果 == `10`（数字，**不**是字符串 `"10"`）                                                                           | L4   |
| `TC-ORC-EXPR-3`      | 求值上游节点输出引用     | 作用域 `nodes`                | 求值 `{{ nodes.first.output.id }}` / `{{ nodes.first.output }}` | 前者 == `"A-1"`；后者 == 整个对象 `{id: "A-1", hit: true}`（引用对象时**不**拆成 JSON 文本）                          | L4   |
| `TC-ORC-EXPR-4`      | 求值当前节点产出         | 作用域带 `result`             | 求值 `{{ result.hit }}`                                         | 结果 == `true`                                                                                                        | L4   |
| `TC-ORC-EXPR-5`      | 引用不存在的名字         | —                             | 求值 `{{ inputs.missing }}`                                     | 结果 == `undefined`——**不抛错**（缺失引用按"取不到"处理，不是失败）                                                   | L4   |
| `TC-ORC-EXPR-6`      | 比较运算                 | —                             | 求值 `==` / `!=` / `>` / `>=` / `<`                             | 六种比较符各自给出布尔结果；`>=` 含等号（`30 >= 30` 为真）                                                            | L4   |
| `TC-ORC-EXPR-7`      | 逻辑运算与括号           | —                             | 求值 `&&` / `\|\|` / `!` 与括号                                 | 短路与取反给出正确的布尔结果（`!(a > 100)` 为真）                                                                     | L4   |
| `TC-ORC-EXPR-8`      | 裸表达式                 | —                             | 直接求值 `true`                                                 | 结果 == `true`——**不**要求必须用 `{{ }}` 包裹                                                                         | L4   |
| `TC-ORC-EXPR-9`      | 语法错误                 | —                             | 求值 `{{ inputs. }}`                                            | **抛错**（`ExpressionError`），**不**返回 `undefined`（语法错与"取不到"是两回事）                                     | L4   |
| `TC-ORC-EXPR-10`     | 整体是一个插值           | —                             | 渲染 `{{ nodes.first.output.hit }}`                             | 结果 == `true`（**原值**，不拼字符串）                                                                                | L4   |
| `TC-ORC-EXPR-11`     | 混排时拼成字符串         | —                             | 渲染 `订单 {{ inputs.order_id }} 需要复核`                      | 结果 == `"订单 ORD-1 需要复核"`（**只**把插值段换成求值结果，其余原样）                                               | L4   |
| `TC-ORC-EXPR-12`     | 切分字面量与表达式       | —                             | 切分 `a{{ b }}c`                                                | 结果**恰好**三段：`{kind: "literal", text: "a"}` / `{kind: "expression", text: "b"}` / `{kind: "literal", text: "c"}` | L3   |
| `TC-ORC-EXPR-13`     | 插值没闭合               | —                             | 切分 `a{{ b`                                                    | **抛错**（不配平的定界符必须报错，不能静默当字面量）                                                                  | L3   |
| `TC-ORC-EXPR-14`     | 插值内容为空             | —                             | 切分 `a{{}}b`                                                   | **抛错**（空表达式不是合法的插值）                                                                                    | L3   |
| `TC-ORC-EXPR-15`     | jsonpath 取字段          | 一份文档 `{hit, a:{b:{c:7}}}` | 求值 `$.hit` / `$.a.b.c`                                        | 分别 == `true` / `7`                                                                                                  | L3   |
| `TC-ORC-EXPR-16`     | jsonpath 取数组下标      | 一份带 `items` 的文档         | 求值 `$.items[0].id`                                            | == `1`                                                                                                                | L3   |
| `TC-ORC-EXPR-17`     | jsonpath 通配符          | 一份带 2 个元素的 `items`     | 求值 `$.items[*].id`                                            | == `[1, 2]`（通配符**收集成数组**，不取第一个）                                                                       | L3   |
| `TC-ORC-EXPR-18`     | jsonpath 取不到          | —                             | 求值 `$.nope`                                                   | == `undefined`                                                                                                        | L3   |
| `TC-ORC-EXPR-19`     | jsonpath 必须以 `$` 开头 | —                             | 求值 `.hit`                                                     | **抛错**（根为 `$` 是 jsonpath 子集的硬要求）                                                                         | L3   |
| `TC-ORC-EXPR-20`     | jq 取字段                | 一份带 `a: {b: 2}` 的文档     | 求值 `.a.b`                                                     | == `2`                                                                                                                | L3   |
| `TC-ORC-EXPR-21`     | jq 字段缺失              | —                             | 求值 `.nope`                                                    | == `null`（jq 子集里缺失是 `null`，**不**是 `undefined`——与 jsonpath 子集**刻意不同**）                               | L3   |
| `TC-ORC-EXPR-22`     | jq 取数组下标            | 一份带 `items` 的文档         | 求值 `.items[0].id`                                             | == `1`                                                                                                                | L3   |
| `TC-ORC-EXPR-23`     | jq 迭代数组              | 一份带 2 个元素的 `items`     | 求值 `.items[]`                                                 | == 元素数组本身（`[{id: 1, ok: true}, {id: 2, ok: false}]`），**不**是最后一个元素                                    | L3   |
| `TC-ORC-EXPR-24`     | jq `select` 过滤         | 一份带 `ok` 标记的 `items`    | 求值 `.items[] \| select(.ok)`                                  | == 只剩命中的那一个元素                                                                                               | L3   |
| `TC-ORC-EXPR-25`     | jq 管道                  | 同上                          | 求值 `.items[] \| select(.ok) \| .id`                           | == `[1]`（上一级的输出**喂给**下一级，不是各算各的）                                                                  | L3   |
| `TC-ORC-EXPR-26`     | 解析出引用节点           | —                             | 解析 `inputs.order_id`                                          | AST 的 `kind == "reference"`（引用与字面量在解析期就分开）                                                            | L3   |
| `TC-ORC-TRANSFORM-1` | jsonpath 变换            | 一个 `transform` 节点         | 对数据源执行变换                                                | 结果 == 数据源里 `$.hit` 取到的值                                                                                     | L4   |
| `TC-ORC-TRANSFORM-2` | jq 变换                  | 一个 `transform` 节点         | 对数据源执行变换                                                | 结果 == 过滤后的数组（`[1]`）                                                                                         | L4   |
| `TC-ORC-TRANSFORM-3` | template 变换            | 一个 `transform` 节点         | 对数据源执行变换                                                | 结果 == 渲染出的字符串（`"订单 ORD-1"`）                                                                              | L4   |

### 6.8 工作流注册表与 Temporal 打包门禁

| 编号                 | 场景                       | 前置                                      | 步骤               | 断言（具体到字段与码值）                                                                                                                                               | 层级 |
| -------------------- | -------------------------- | ----------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-ORC-REGISTRY-1`  | 默认注册表通过守卫         | 仓库默认注册表                            | 跑启动期守卫       | **不抛错**（默认态必须自洽）                                                                                                                                           | L3   |
| `TC-ORC-REGISTRY-2`  | 版本覆盖完整               | `supportedOrchestrationSchemaVersions()`  | 比对注册表         | 注册表的 `schema_version` 集合 **==** 平台支持的版本集合（ADR-0017 决策 1 第 4 条：枚举内的**全部**版本都必须有实现）                                                  | L3   |
| `TC-ORC-REGISTRY-3`  | 导出名 == workflow type    | 入口模块                                  | 比对导出名与注册表 | 入口模块的导出名集合 **==** 注册表里的 `workflow_type` 集合——Temporal 按 `mod[workflowType]` 找实现，导出名错了就**永远跑不起来**                                      | L3   |
| `TC-ORC-REGISTRY-4`  | 不导出 `default`           | 入口模块                                  | 检查导出名         | 导出名**不含** `default`（否则任何 workflow type 都会跑起来）                                                                                                          | L3   |
| `TC-ORC-REGISTRY-5`  | 注册与导出一致时通过       | 一条注册（版本 `1.0`）+ 对应导出名        | 跑守卫             | **不抛错**                                                                                                                                                             | L3   |
| `TC-ORC-REGISTRY-6`  | 受支持的版本缺实现         | 空注册表                                  | 跑守卫             | 抛 `OrchestrationWorkflowRegistryError`，且消息里**指明缺哪个版本**（不能只说"不一致"）                                                                                | L3   |
| `TC-ORC-REGISTRY-7`  | 注册了不支持的版本         | 注册了 `1.0` 与 `9.9`                     | 跑守卫             | 抛 `OrchestrationWorkflowRegistryError`（`9.9` 不在支持枚举里）                                                                                                        | L3   |
| `TC-ORC-REGISTRY-8`  | 同一版本注册两次           | 注册了两次 `1.0`                          | 跑守卫             | 抛 `OrchestrationWorkflowRegistryError`（重复注册会静默覆盖实现）                                                                                                      | L3   |
| `TC-ORC-REGISTRY-9`  | workflow type 与版本对不上 | 注册 `1.0` 但 `workflow_type` 写成 `v2_0` | 跑守卫             | 抛 `OrchestrationWorkflowRegistryError`（类型名必须由版本**推导**出来）                                                                                                | L3   |
| `TC-ORC-REGISTRY-10` | 入口少导出某个类型         | 注册 `1.0`，导出名列表为空                | 跑守卫             | 抛 `OrchestrationWorkflowRegistryError`                                                                                                                                | L3   |
| `TC-ORC-REGISTRY-11` | 入口多导出某个类型         | 注册 `1.0`，导出名多一个 `v9_9`           | 跑守卫             | 抛 `OrchestrationWorkflowRegistryError`                                                                                                                                | L3   |
| `TC-ORC-BUNDLE-1`    | 自检脚本存在               | —                                         | 检查文件           | `scripts/check-workflow-bundle.ts` 与 `tsx` CLI **都存在**（门禁脚本本身不能被删掉）                                                                                   | L3   |
| `TC-ORC-BUNDLE-2`    | 能被 Temporal 打成包       | 编排工作流代码                            | 跑打包自检脚本     | 脚本**成功退出**并输出"工作流打包通过"——证明依赖的**形状**合规（没踩 `node:fs` / `pg` / `axios` 这些沙箱黑名单）；注意：打包成功**只**说明形状合规，**不**说明行为正确 | L4   |

### 6.9 HTTP 表面

| 编号            | 场景           | 前置                 | 步骤                                                               | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                                    | 层级 |
| --------------- | -------------- | -------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-ORC-RUN-1`  | `run` 语义收窄 | Temporal 可用        | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/run`       | 返回 **HTTP 202**，`data` 字段集**恰好** = `{workflow_id, run_id, execution_id}`；平台**不执行**编排、不等待完成；结果只经 `GET /v1/projects/{project_id}/orchestrations/{orc_id}/executions` 读取                                                                                                                                          | L2   |
| `TC-ORC-HTTP-1` | 编排列表       | 6 个角色的有效 JWT   | `GET /v1/projects/{project_id}/orchestrations`                     | **HTTP 200**；包络字段集**恰好** 6 项（`code` / `data` / `message` / `request_id` / `timestamp` / `trace_id`，C-18）；分页缺省 `page = 1` / `page_size = 20`；未知查询参数 → **400** + `10001` + `details.field` 指该参数，且**用例不被调用**                                                                                               | L2   |
| `TC-ORC-HTTP-2` | 创建编排       | 一个项目与环境       | `POST /v1/projects/{project_id}/orchestrations`                    | **HTTP 201**；请求体只认 `name` / `environment_id` / `version` / `dsl` 四个键——顶层 `description` 被**拒**（**400** + `10001` + `details.field == "description"`，C-123）、未知键被拒（`details.field` 指该键）、缺必填键被拒（`details.field` 指该键），三种情况**用例都不被调用**；同名同版本已存在 → **409** + `10005 CONFLICT`（C-122） | L2   |
| `TC-ORC-HTTP-3` | 更新编排       | 一个已存在的编排     | `PATCH /v1/projects/{project_id}/orchestrations/{orc_id}`          | **HTTP 200**；`orc_id` **原样透传**给用例；`orc_id` 格式非法 → **400** + `10001` + `details.field == "orc_id"`，且**用例不被调用**                                                                                                                                                                                                          | L2   |
| `TC-ORC-HTTP-4` | 校验编排       | 一个已存在的编排     | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/validate`  | **HTTP 200**；缺省请求体时校验**已保存的**编排（`orchestration_id` 透传）；带 `dsl` 时按**草稿**校验（C-120）；请求体含 `dsl` 以外的键 → **400** + `10001` + `details.field == "body"`（**不**指向那个未知键——整体请求体非法），且**用例不被调用**；**校验失败也是 200** + `data.valid == false`（校验端点是纯只读，不改状态）              | L2   |
| `TC-ORC-HTTP-5` | 提交执行       | 一个 `active` 的编排 | `POST /v1/projects/{project_id}/orchestrations/{orc_id}/run`       | **HTTP 202** + `data` 恰好三字段（TC-ORC-RUN-1）；编排已停用 / 已归档 → **409** + `10005 CONFLICT`（C-122）；引擎不可用 → **503** + `50008 TEMPORAL_UNAVAILABLE`（编排契约 §8.3）；未知请求体字段 → **400** + `10001`，且**用例不被调用**                                                                                                   | L2   |
| `TC-ORC-HTTP-6` | 执行记录列表   | 一个已存在的编排     | `GET /v1/projects/{project_id}/orchestrations/{orc_id}/executions` | **HTTP 200**；`data` 是分页结构（`items` / `page` / `page_size` / `total` / `has_next`，CT-`PAGE-META-1`）；`orchestration_id` 透传给用例                                                                                                                                                                                                   | L2   |
| `TC-ORC-HTTP-7` | 编排端点的授权 | 6 个角色的有效 JWT   | 以 `viewer` 角色分别请求读与写                                     | `viewer` **能读**（`orchestration:read` 是**全部 6 个角色**都有）→ **200**；`viewer` **不能写** → **403** + `40004 ROLE_FORBIDDEN` + `details.required_action == "orchestration:write"`，且**用例不被调用**                                                                                                                                 | L2   |

> **规则 CT-11**：编排 DSL 校验失败**统一复用** `20001 MANIFEST_INVALID`（HTTP 400），**不另立新码**。`data.errors[].rule_id` 取值为 `SCHEMA`（JSON Schema 错误）、`EXPR`（表达式静态检查）或 `O-01` ~ `O-06`（平台规则错误）。

### 6.10 M4 编排闭环切片的分层回归用例

§6.1 ~ §6.9 是按**契约语义**分组的用例族；本节按**落地文件**分组，回答两个问题：改这一层要跑哪一组用例、这组用例守住哪条纪律。

本节的用例**不引入新的契约语义**——它们把 §6.1 ~ §6.9 已经写死的约定**钉到具体代码行**上（SQL 形状、装配形状、错误码来源）。因此它们使用**新的编号系列**（`TC-ORC-TGT-*` / `TC-ORC-MIR-*` / `TC-ORC-SVC-*` / `TC-ORC-REPO-*` / `TC-ORC-APP-*`），**不与** §6.1 ~ §6.9 的编号复用（规则 CT-18：编号一经分配不得改号）。

| 编号系列                               | 被测文件（落点）                                                                                                               | 测试文件                                              | 条数 | 守住什么                                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-TGT-1` ~ `17`                  | `apps/orchestrator-service/src/infrastructure/postgres-orchestration-target.repository.ts`                                     | `orchestration-target-persistence.test.ts`            | 17   | 编排**读侧**仓储 SQL：显式列清单、每条 SQL 带 `tenant_id`、语句跑在带租户上下文的事务里、候选集按能力收窄                    |
| `TC-ORC-MIR-1` ~ `11`                  | `apps/orchestrator-service/src/infrastructure/postgres-call-record.repository.ts`、`…/postgres-execution-mirror.repository.ts` | `orchestration-write-persistence.test.ts`             | 11   | 编排**写侧**仓储 SQL：租户 id 取自 `ctx`、可空列落 `NULL`、节点态**全量覆盖**、镜像行不存在 ⇒ 静默跳过                       |
| `TC-ORC-SVC-1` ~ `13`                  | `apps/orchestrator-service/src/activities/orchestration-activities.ts`                                                         | `orchestration-activities.test.ts`                    | 13   | Activity 装配：入参出参**可序列化**、可选字段缺省时**不出现在结果里**、子编排缺失返回 `{found:false}` 而不抛错               |
| `TC-ORC-EXEC-11` ~ `35`                | `apps/orchestrator-service/src/workflow/workflow-node-executor.ts`                                                             | `workflow-node-executor-branches.test.ts`             | 25   | 节点执行器的**错误码翻译**：超时 → `30017`、清单非法 → `20001`、子编排缺失 → `10004`、版本不明 → `10001`、其余异常 → `50001` |
| `TC-ORC-EXPR-27` ~ `94`                | `apps/orchestrator-service/src/domain/expressions/`                                                                            | `expressions-branches.test.ts`                        | 68   | 表达式方言的**词法 / 语法 / 求值**三层逐分支钉住；jsonpath 与 jq 的「取不到」口径不能混（CT-99）                             |
| `TC-ORC-EXEC-36` ~ `57`                | `apps/orchestrator-service/src/domain/execution/execution.ts`                                                                  | `execution-model.test.ts`                             | 22   | 执行模型的**调度与路由**：波推进 / join 语义 / `condition` 选边 / `transform` 数据源 / 终态判定                              |
| `TC-ORC-EXEC-58` ~ `76`                | `apps/orchestrator-service/src/domain/execution/execution.ts`                                                                  | `execution-model-parallel.test.ts`                    | 19   | **并行聚合**（`collect` / `all` / `any`）与失败传播、补偿、剪枝                                                              |
| `TC-ORC-EXEC-77` ~ `83`                | `apps/orchestrator-service/src/domain/execution/execution.ts`                                                                  | `execution-model-nodes.test.ts`                       | 7    | **节点分派**与入参 / 出参映射；`condition` / `transform` / `end` 不走节点执行器端口                                          |
| `TC-ORC-EXEC-84` ~ `95`、`104` ~ `105` | `apps/orchestrator-service/src/domain/execution/execution-graph.ts`                                                            | `execution-graph.test.ts`                             | 14   | **并行分支规划**：成员集合 / 链式引用迭代 / 内部边与出口边 / **嵌套归属** / 子图入口                                         |
| `TC-ORC-EXEC-96` ~ `103`               | `apps/orchestrator-service/src/workflow/orchestration-v1.workflow.ts`                                                          | `orchestration-v1.workflow.test.ts`                   | 8    | Temporal 工作流的**结论形状**、审批登记时机、引擎级重试关闭、回写失败不崩                                                    |
| `TC-ORC-APP-1` ~ `21`                  | `apps/api/src/application/orchestration/orchestration.usecase.ts`                                                              | `orchestration.usecase.test.ts`                       | 21   | 编排 **CRUD 用例层**：列表分页形状、创建前的环境 / 版本 / DSL 闸门、更新时的可改字段                                         |
| `TC-ORC-APP-22` ~ `53`                 | `apps/api/src/application/orchestration/orchestration-run.usecase.ts`                                                          | `orchestration-run.usecase.test.ts`                   | 32   | 编排 **提交执行**：存在性与状态闸门、提交前复校 DSL、幂等（回放 / 冲突 / 窗口）、副作用与响应三字段                          |
| `TC-ORC-APP-54` ~ `74`                 | `apps/api/src/infrastructure/orchestration/temporal-orchestration-engine.ts`                                                   | `temporal-orchestration-engine.test.ts`               | 21   | **Temporal 引擎适配**：提交失败一律 `50008`、连接惰性与单飞、连接参数与提交参数透传                                          |
| `TC-ORC-REPO-1` ~ `22`                 | `apps/api/src/infrastructure/orchestration/postgres-orchestration.repository.ts`                                               | `postgres-orchestration-repository.test.ts`           | 22   | 编排仓储 SQL：租户 / 项目条件与显式列、分页走占位符、唯一键冲突 → `10005`、其他数据库错误原样抛出                            |
| `TC-ORC-REPO-23` ~ `34`                | `apps/api/src/infrastructure/orchestration/postgres-orchestration.repository.ts`（执行态镜像部分）                             | `postgres-orchestration-execution-repository.test.ts` | 12   | 执行态镜像仓储 SQL：列表与计数、空列映射成 `undefined`、建行 upsert、回写 Temporal 关联                                      |

#### 6.10.1 编排读侧仓储（`TC-ORC-TGT-1` ~ `17`）

| 编号                   | 场景           | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TC-ORC-TGT-1` ~ `3`   | 智能体归属反查 | 命中行时返回归属四元组；SQL 带 `tenant_id = $1` 且**不用 `SELECT *`**；查不到行返回 `null`（**不抛错**）；每条语句都在带租户上下文的事务里执行（ADR-0009）                                                                                                                                                                                                         |
| `TC-ORC-TGT-4` ~ `9`   | 路由候选集     | `enabled` 且声明了该能力 → 进 `capable`；`enabled` 但**不**具备能力 → 只影响 `enabled_count`；`disabled` 部署只计入 `disabled_count`；**其他状态两个计数都不进**（C-107：状态过滤在 SQL 里做，不在应用层过滤）；Manifest 缺字段按 `readInvocationRoute` 的**共享缺省**补齐（不在仓储里另定一套缺省）；`environment_id` **显式传参**，不走项目默认环境回落（C-112） |
| `TC-ORC-TGT-10` ~ `12` | 能力声明       | 命中行时布尔列归一、`output_schema` 缺省为空对象；可空布尔列为 `NULL` → 归一成 `false`（**不是 `undefined`**）；查不到行返回 `null`                                                                                                                                                                                                                                |
| `TC-ORC-TGT-13` ~ `15` | 钉死部署       | 带 `version` → 命中该版本，版本号作为第 5 个占位符传入；不带 `version` → 版本参数落 `NULL`（走 `$5::text IS NULL` 分支）；查不到行返回 `null`                                                                                                                                                                                                                      |
| `TC-ORC-TGT-16` ~ `17` | 子编排快照     | 命中时返回 `id` / `name` / `version` / `dsl` 快照；查不到返回 `null`                                                                                                                                                                                                                                                                                               |

#### 6.10.2 编排写侧仓储（`TC-ORC-MIR-1` ~ `11`）

| 编号                  | 场景           | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                                                                           |
| --------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-MIR-1` ~ `4`  | 调用记录写入   | 租户 id **取自 `ctx`** 而不是入参（入参里的租户 id 是不可信输入）；可空列落 `NULL` 而不是字符串（`NULL` 与空串在统计口径上必须可区分）；有值的可空列原样写入；SQL 显式带 `tenant_id` 条件且**列数 === 占位符数 === 参数数**（CT-66）                                                                                                                                               |
| `TC-ORC-MIR-5` ~ `11` | 执行态镜像回写 | `begin` 走幂等 upsert 且**不覆盖**已有列；节点态回写是**全量覆盖**（按 `node_id`）；镜像行不存在 ⇒ **静默跳过**并返回 `false`；终态回写成功 ⇒ 同步编排行（`last_execution_id` / `last_execution_status`）；终态回写时 `outputs` 缺省落 `NULL`、错误字段落 `NULL`；终态回写时行不存在 ⇒ **不改编排行**，返回 `false`；驱动返回 `rowCount` 为 `NULL` 时按 `0` 处理（**不当作命中**） |

#### 6.10.3 Activity 装配（`TC-ORC-SVC-1` ~ `13`）

| 编号                   | 场景             | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                             |
| ---------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-SVC-1` ~ `5`   | `agent` 节点调用 | 成功时把输出**原样**带回；失败时带回 `error_code` 与 `error_message`；失败但**没有**错误码 / 错误信息时，结果里**不出现**这两个键；成功的调用**不带**错误码 / 错误信息；DSL 显式指定的智能体 / 版本 / 超时**原样透传**给应用服务                                                                     |
| `TC-ORC-SVC-6` ~ `9`   | 执行态镜像回写   | 节点态回写透传给镜像仓储；终态回写带上输出与错误信息；终态回写缺省输出 / 错误信息时**不出现在载荷里**；建行走幂等 upsert                                                                                                                                                                             |
| `TC-ORC-SVC-10` ~ `13` | 子编排加载       | 子编排存在 → 带回 `id` / 版本 / `schema_version` / DSL / 子执行 id；子编排**不存在** → 返回 `{found:false}`（**不抛错**——缺失是编排作者的问题，由工作流转成节点失败）；DSL 里读不出 `schema_version` → 结果里**不带**这个键；DSL 根本不是对象（`null` / 数组 / 字符串）→ 同样读不出 `schema_version` |

> **规则 CT-98**：Activity 的返回值会进 Temporal 的**事件历史**，因此**可选字段缺省时整个键不能出现**——要么不出现，要么给一个有业务意义的缺省值。装配层用 `...(x === undefined ? {} : {x})` 展开，而不是显式塞 `undefined`：`JSON.stringify` 会把 `undefined` 的值丢掉，但**键的存在性**会污染断言与排障现场。子编排的 DSL 快照同理——判"DSL 坏形状"要用 `in` 判断而不是 `??`（后者把显式的 `null` 当成"没给"而落回默认值）。

#### 6.10.4 表达式方言实现的分支覆盖（`TC-ORC-EXPR-27` ~ `94`）

§6.7 的 `TC-ORC-EXPR-1` ~ `26` 是**面向语义**的用例（引用取到什么值、比较符给什么结果）；本组是**面向实现**的分支覆盖用例，把 §6.7 背后的词法 / 语法 / 求值三层**逐个分支**钉住——方言是闭集子集（CT-97），任何一个「多认一种写法」的分支都可能让平台开始接受契约外的表达式。

落点：`apps/orchestrator-service/test/expressions-branches.test.ts`，被测 `apps/orchestrator-service/src/domain/expressions/`。

| 编号             | 子系统                          | 断言（具体到字段与码值）                                       |
| ---------------- | ------------------------------- | -------------------------------------------------------------- |
| `TC-ORC-EXPR-27` | 词法：tokenize                  | 把源码切成词法单元（各类单元）                                 |
| `TC-ORC-EXPR-28` | 词法：tokenize                  | 数字字面量带小数部分                                           |
| `TC-ORC-EXPR-29` | 词法：tokenize                  | 数字后面跟孤立小数点时，小数点单独成标点                       |
| `TC-ORC-EXPR-30` | 词法：tokenize                  | 字符串字面量里的转义序列                                       |
| `TC-ORC-EXPR-31` | 词法：tokenize                  | 字符串没有闭合时报错（双引号、行尾反斜杠同样是未闭合）         |
| `TC-ORC-EXPR-32` | 词法：tokenize                  | 无法识别的字符报错；空白字符被跳过                             |
| `TC-ORC-EXPR-33` | 语法分析：parseExpression       | 比较运算的 AST 形状                                            |
| `TC-ORC-EXPR-34` | 语法分析：parseExpression       | 六种比较运算符都能解析                                         |
| `TC-ORC-EXPR-35` | 语法分析：parseExpression       | 五种字面量都能解析                                             |
| `TC-ORC-EXPR-36` | 语法分析：parseExpression       | 逻辑与与逻辑或的 AST                                           |
| `TC-ORC-EXPR-37` | 语法分析：parseExpression       | 取反与括号的 AST                                               |
| `TC-ORC-EXPR-38` | 语法分析：parseExpression       | 相对引用与下标段的 AST                                         |
| `TC-ORC-EXPR-39` | 语法分析：parseExpression       | 尾部有多余内容时报错                                           |
| `TC-ORC-EXPR-40` | 语法分析：parseExpression       | 需要值的位置遇到运算符时报错                                   |
| `TC-ORC-EXPR-41` | 语法分析：parseExpression       | 引用了未知的根名时报错                                         |
| `TC-ORC-EXPR-42` | 语法分析：parseExpression       | 点后面必须跟一个名字                                           |
| `TC-ORC-EXPR-43` | 语法分析：parseExpression       | 下标必须是一个数字、且后面必须跟 `]`                           |
| `TC-ORC-EXPR-44` | 语法分析：parseExpression       | 缺少右括号时报错                                               |
| `TC-ORC-EXPR-45` | 语法分析：parseExpression       | 空表达式时报错                                                 |
| `TC-ORC-EXPR-46` | 求值：evaluateExpression        | 五种字面量的求值结果                                           |
| `TC-ORC-EXPR-47` | 求值：evaluateExpression        | 相对引用以 current 为根                                        |
| `TC-ORC-EXPR-48` | 求值：evaluateExpression        | 数组下标引用；越界得到 undefined                               |
| `TC-ORC-EXPR-49` | 求值：evaluateExpression        | 下标作用在非数组上得到 undefined                               |
| `TC-ORC-EXPR-50` | 求值：evaluateExpression        | 字段作用在非对象上得到 undefined                               |
| `TC-ORC-EXPR-51` | 求值：evaluateExpression        | 完全相同的值相等                                               |
| `TC-ORC-EXPR-52` | 求值：evaluateExpression        | null 与 undefined 参与比较时不相等                             |
| `TC-ORC-EXPR-53` | 求值：evaluateExpression        | 类型不同的两个值不相等                                         |
| `TC-ORC-EXPR-54` | 求值：evaluateExpression        | 非对象的两个不同值不相等                                       |
| `TC-ORC-EXPR-55` | 求值：evaluateExpression        | 对象按结构比较（键序无关）                                     |
| `TC-ORC-EXPR-56` | 求值：evaluateExpression        | 结构不同的对象不相等                                           |
| `TC-ORC-EXPR-57` | 求值：evaluateExpression        | 数组与嵌套结构按结构比较                                       |
| `TC-ORC-EXPR-58` | 求值：evaluateExpression        | 对象里的 undefined 值参与结构比较                              |
| `TC-ORC-EXPR-59` | 求值：evaluateExpression        | 两个字符串之间的有序比较                                       |
| `TC-ORC-EXPR-60` | 求值：evaluateExpression        | 类型不一致时有序比较判为假                                     |
| `TC-ORC-EXPR-61` | 求值：evaluateExpression        | 逻辑与左侧为假时短路（右侧不被求值）                           |
| `TC-ORC-EXPR-62` | 求值：evaluateExpression        | 逻辑或左侧为真时短路（右侧不被求值）                           |
| `TC-ORC-EXPR-63` | 求值：evaluateExpression        | 未知节点类型返回 undefined（防御性兜底）                       |
| `TC-ORC-EXPR-64` | 求值：evaluateExpression        | 未知运算符返回 undefined（防御性兜底）                         |
| `TC-ORC-EXPR-65` | 求值：evaluateExpression        | 未知的根名、非法根段、空根段都返回 undefined                   |
| `TC-ORC-EXPR-66` | 运行期求值器：RuntimeEvaluator  | 语法错误表现为 reject 而不是同步抛出                           |
| `TC-ORC-EXPR-67` | 运行期求值器：RuntimeEvaluator  | 渲染时的语法错误同样表现为 reject                              |
| `TC-ORC-EXPR-68` | 运行期求值器：RuntimeEvaluator  | 节点没有 transform 时原样返回数据源                            |
| `TC-ORC-EXPR-69` | 运行期求值器：RuntimeEvaluator  | template 的产物一定是字符串（整体是插值也一样）                |
| `TC-ORC-EXPR-70` | 运行期求值器：RuntimeEvaluator  | template 缺省时渲染成空串                                      |
| `TC-ORC-EXPR-71` | 运行期求值器：RuntimeEvaluator  | 非 template 算子缺 expr 时报空表达式                           |
| `TC-ORC-EXPR-72` | 运行期求值器：RuntimeEvaluator  | null 与 undefined 渲染成空串，数字与布尔渲染成字符串           |
| `TC-ORC-EXPR-73` | 运行期求值器：RuntimeEvaluator  | 对象渲染成 JSON；无法序列化的值渲染成空串                      |
| `TC-ORC-EXPR-74` | 路径表达式：applyPathExpression | 空表达式报错                                                   |
| `TC-ORC-EXPR-75` | 路径表达式：applyPathExpression | jsonpath 通配符收集普通对象的全部字段值                        |
| `TC-ORC-EXPR-76` | 路径表达式：applyPathExpression | jsonpath 通配符作用在数组上得到元素                            |
| `TC-ORC-EXPR-77` | 路径表达式：applyPathExpression | jsonpath 通配符作用在标量上没有匹配                            |
| `TC-ORC-EXPR-78` | 路径表达式：applyPathExpression | jsonpath 下标没闭合、下标不是数字或星号时报错                  |
| `TC-ORC-EXPR-79` | 路径表达式：applyPathExpression | jsonpath 出现无法解析的字符、字段后面没有名字时报错            |
| `TC-ORC-EXPR-80` | 路径表达式：applyPathExpression | jsonpath 下标越界、下标作用在非数组上都得到 undefined          |
| `TC-ORC-EXPR-81` | 路径表达式：applyPathExpression | jq 的 select 没有闭合时报错                                    |
| `TC-ORC-EXPR-82` | 路径表达式：applyPathExpression | jq 的其余语法错误都有明确报错                                  |
| `TC-ORC-EXPR-83` | 路径表达式：applyPathExpression | jq 的字段路径作用在数组上时逐元素取字段                        |
| `TC-ORC-EXPR-84` | 路径表达式：applyPathExpression | jq 字段缺失、字段值是 undefined、字段作用在非对象上都得到 null |
| `TC-ORC-EXPR-85` | 路径表达式：applyPathExpression | jq 下标作用在非数组上得到 null；数组上的下标段不走逐元素映射   |
| `TC-ORC-EXPR-86` | 路径表达式：applyPathExpression | jq 迭代段作用在非数组上得到 null                               |
| `TC-ORC-EXPR-87` | 路径表达式：applyPathExpression | jq 的 select 作用在非数组上按条件返回原值或 null               |
| `TC-ORC-EXPR-88` | 路径表达式：applyPathExpression | jq 路径没有任何段时返回数据源本身                              |
| `TC-ORC-EXPR-89` | 路径表达式：applyPathExpression | jq 管道里的括号把 `\|` 圈在里面不切分                          |
| `TC-ORC-EXPR-90` | 路径表达式：applyPathExpression | 同一份作用域重复求值结果一致（重放一致性）                     |
| `TC-ORC-EXPR-91` | 路径表达式：applyPathExpression | jsonpath 缺失是 undefined、jq 缺失是 null——两套口径不能混      |
| `TC-ORC-EXPR-92` | 插值切分                        | 空串返回一个空字面量段                                         |
| `TC-ORC-EXPR-93` | 插值切分                        | soleInterpolation 只在整体是一个插值时返回内部表达式           |
| `TC-ORC-EXPR-94` | 真值判定                        | 真值判定的口径表                                               |

> **规则 CT-99**：表达式方言的**两套「取不到」口径不能混**：jsonpath 取不到是 `undefined`，jq 取不到是 `null`（`TC-ORC-EXPR-91`）。这不是实现细节而是契约的一部分——调用方要用 `=== null` 判 jq 的缺失、用 `=== undefined` 判 jsonpath 的缺失；混了就会把「字段存在但值是 null」误判成「字段不存在」。

#### 6.10.5 节点执行器的分支覆盖（`TC-ORC-EXEC-11` ~ `35`）

落点：`apps/orchestrator-service/test/workflow-node-executor-branches.test.ts`，被测 `apps/orchestrator-service/src/workflow/workflow-node-executor.ts`。

这一组钉住的是**节点执行器把各种异常翻译成错误码**的那一层——同一段"调用失败"，超时、清单非法、子编排缺失、版本不明必须落到**四个不同的码**上，混了会让客户端无法区分"重试有用"和"重试没用"。

| 编号                    | 场景                 | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-EXEC-11` ~ `12` | 不该走执行器的节点   | `condition` / `end` 节点判为清单非法 `20001`——它们没有副作用，不该走节点执行器端口                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `TC-ORC-EXEC-13` ~ `17` | `delay` 节点         | `delay_ms` 缺省等 0 毫秒；节点超时比延时**短** → `30017`（不是等到点才算成功）；节点超时比延时**长** → 正常等到点成功；延时过程中抛非超时异常 → `50001`（不被误译成 `30017`）                                                                                                                                                                                                                                                                                                                       |
| `TC-ORC-EXEC-18` ~ `23` | 能力调用的超时       | 节点超时先到 → `30017`；调用先完成 → 成功返回（超时不误伤）；Activity 抛非超时异常 → `50001`；异常**不是 `Error` 对象**时也给出可读描述；DSL 钉死的 `agent_id` / `version` 原样透传给 Activity；重试退避按 `backoff_ms` **递增**（第二次等更久）                                                                                                                                                                                                                                                    |
| `TC-ORC-EXEC-24`        | 审批节点的非超时异常 | 审批登记簿抛非超时异常 → `50001`（不当成审批超时——审批超时是 `30017`）                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `TC-ORC-EXEC-25` ~ `35` | 子编排节点           | 缺 `subflow.name` → `20001`；`subflow.name` 是**空串** → 同样 `20001`（空名字不是名字）；子编排不存在 → `10004`；子执行 id 缺失 → `10004`（快照不完整就不能起子工作流）；DSL 快照缺失 → `10004`；`schema_version` 缺省 → `10001`（版本不明就派生不出子工作流类型）；`schema_version` 不受支持 → `10001`；子工作流跑完 → 节点成功且输出即子编排的 outputs；子工作流失败 → 节点失败且错误码**原样带回**；失败但没带错误码 → 兜底 `50001` + 一句能读懂的消息；子工作流的入参带上作用域、快照与入口参数 |

#### 6.10.6 执行模型 · 调度与路由（`TC-ORC-EXEC-36` ~ `57`）

落点：`apps/orchestrator-service/test/execution-model.test.ts`，被测 `apps/orchestrator-service/src/domain/execution/execution.ts`。

| 编号                    | 场景               | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-EXEC-36` ~ `40` | 入口与推进         | 没有入边的节点**就是入口**（不需要被任何边点亮）；线性图按**波**推进（下一批要等上一批落定）；汇合点要等**全部**前驱落定才跑（join 语义）；带条件的出边按**声明顺序**求值、第一条为真即亮并停下；无条件的出边恒亮（源节点成功就往下游流）                                                      |
| `TC-ORC-EXEC-41` ~ `47` | `condition` 路由   | condition 节点按**选中的目标**亮边（不再看边上的条件）；`cases` **优先于** `branches`；`cases` 全不命中**不回落**到 `branches`；求值为假 → 节点自身被跳过；`branches` 按 key 匹配目标节点；key 由取值的**字符串形式**得到（非字符串也能匹配）；既没有 `cases` 也没有 `branches` → 不点亮任何边 |
| `TC-ORC-EXEC-48` ~ `51` | `transform` 数据源 | 只有一个前驱 → 数据源是**那个前驱的输出**；多个前驱 → 数据源是 `{前驱id: 输出}`；没有前驱 → 数据源是**入口参数**；`output_map` 生效（键由渲染结果给出）                                                                                                                                        |
| `TC-ORC-EXEC-52` ~ `54` | 终态               | `end` 没有 `output_map` → 最终输出是空对象；多个 `end` 时**第一个执行的** `end` 决定最终输出；整次执行没到任何 `end` → `20001`（不是"跑完了但没输出"）                                                                                                                                         |
| `TC-ORC-EXEC-55` ~ `57` | 观察者与空文档     | 观察者能拿到**每个批次**的执行态镜像；文档里既没有节点也没有边 → 不炸，判为没到终止节点；文档没有边 → 节点的出边集合为空（不炸）                                                                                                                                                               |

#### 6.10.7 执行模型 · 并行与失败（`TC-ORC-EXEC-58` ~ `76`）

落点：`apps/orchestrator-service/test/execution-model-parallel.test.ts`，被测 `apps/orchestrator-service/src/domain/execution/execution.ts`。

| 编号                    | 场景           | 断言（具体到字段与码值）                                                                                                                                                                                                                                        |
| ----------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-EXEC-58` ~ `59` | 聚合的两种形状 | `collect` → 输出是按分支**声明顺序**排列的数组；聚合缺省（按 `all`）→ 输出是按分支 id 组成的对象                                                                                                                                                                |
| `TC-ORC-EXEC-60` ~ `62` | 聚合的失败语义 | `any` → **首个成功**分支的结果就是并行节点的产出；`any` 但全部分支失败 → 整体失败（错误码取**第一个失败分支**的）；`collect` 下任一分支失败 → 并行节点整体失败                                                                                                  |
| `TC-ORC-EXEC-63` ~ `65` | 分支缺失与成环 | 没有 `parallel_branches` → 没有分支可跑（`collect` 得到空数组）；`any` 但**一个分支都没有** → 错误信息回落成「并行分支全部失败」；分支内部成环 → 分支没有末端节点 → 分支产出为空                                                                                |
| `TC-ORC-EXEC-66`        | 波内失败       | 同一批里的**第一个**失败节点决定整次执行的结果                                                                                                                                                                                                                  |
| `TC-ORC-EXEC-67` ~ `70` | 补偿           | 失败节点有 `compensate_with` → 补偿节点被正常执行；指向**自己** → 不执行补偿；指向**不存在的节点** → 不执行补偿；没有 `compensate_with` → 不执行补偿（不是所有失败都有补偿）                                                                                    |
| `TC-ORC-EXEC-71` ~ `76` | 剪枝与错误兜底 | 失败后还没跑到的节点被标成 `skipped`；执行器返回失败但**没带错误码** → 兜底 `50001`；没带错误消息 → 兜底一句能读懂的话；执行器抛出 `Error` → 失败结论带上错误消息；抛出的**不是** `Error` → 用字符串化的描述；前驱落定但没有一条入边点亮 → 节点被剪成 `skipped` |

#### 6.10.8 执行模型 · 节点分派与映射（`TC-ORC-EXEC-77` ~ `83`）

落点：`apps/orchestrator-service/test/execution-model-nodes.test.ts`，被测 `apps/orchestrator-service/src/domain/execution/execution.ts`。

| 编号                    | 场景       | 断言（具体到字段与码值）                                                                                   |
| ----------------------- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| `TC-ORC-EXEC-77` ~ `78` | 子编排入参 | `subflow` 节点用**自己的** `subflow.input_map` 组装入参；没有 `subflow.input_map` → 退回节点的 `input_map` |
| `TC-ORC-EXEC-79` ~ `80` | 节点入参   | 普通节点用自己的 `input_map` 组装入参；没有 `input_map` → 入参是**空对象**（不是 `undefined`）             |
| `TC-ORC-EXEC-81`        | 出参塑形   | 执行器节点的 `output_map` 生效（出参被塑形）                                                               |
| `TC-ORC-EXEC-82`        | 端口边界   | `condition` / `transform` / `end` **不经过**节点执行器端口（它们由执行模型自己处理）                       |
| `TC-ORC-EXEC-83`        | 失败传播   | 节点执行器返回失败 → 整次执行失败，错误码**原样带回**（不在执行模型里二次翻译）                            |

#### 6.10.9 编排图结构解析（`TC-ORC-EXEC-84` ~ `95`、`104` ~ `105`）

落点：`apps/orchestrator-service/test/execution-graph.test.ts`，被测 `apps/orchestrator-service/src/domain/execution/execution-graph.ts`。

| 编号                      | 场景           | 断言（具体到字段与码值）                                                                                                                                                                                        |
| ------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-EXEC-84` ~ `87`   | 分支成员与引用 | 分支只声明 `nodes` → 成员就是声明的那些节点；没有 `nodes` → 没有成员（被引用的终点也得有成员做来源）；没有 `edges` → 引用集合为空；没有 `id` → 分支 id 是空串（不是 `undefined`）                               |
| `TC-ORC-EXEC-88` ~ `89`   | 链式引用与边   | 链式引用要**迭代到不动点**（`a → b → c` 里的 c 也要进成员）；两端都在分支里的边是**内部边**，只有一端在的是出口边                                                                                               |
| `TC-ORC-EXEC-90` ~ `93`   | 并行计划       | 并行节点没有 `parallel_branches` → 没有分支，也没有被占有的节点；`planParallel` 汇总所有分支的成员作为被占有的节点；`planAllParallels` 只给 `parallel` 节点建计划；嵌套并行时内层分支的成员与边保持完整         |
| `TC-ORC-EXEC-104` ~ `105` | 嵌套归属       | 外层分支**重复声明**了内层成员 → 成员归**内层**，外层摘掉（契约 §9.7 的方向：外层摘内层，反了就是外层抢内层的成员跑）；三层嵌套时外层摘的是**内层子树**占有的节点——只摘直接内层的话，孙层占有的节点仍会被跑两遍 |
| `TC-ORC-EXEC-94` ~ `95`   | 子图入口       | 子图入口是**内部入度为 0** 的成员；子图没有边 → 所有成员都是入口                                                                                                                                                |

#### 6.10.10 编排工作流 v1（`TC-ORC-EXEC-96` ~ `103`）

落点：`apps/orchestrator-service/test/orchestration-v1.workflow.test.ts`，被测 `apps/orchestrator-service/src/workflow/orchestration-v1.workflow.ts`。

| 编号                      | 场景         | 断言（具体到字段与码值）                                                                                                                                                                                      |
| ------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-EXEC-96` ~ `98`   | 工作流结论   | 正常跑完 → 返回 `completed` 并把执行态回写到镜像；建行时带上作用域、Temporal 运行 id 与入口参数；节点失败 → 工作流**正常返回**失败结论（**不是抛异常**——Temporal 里抛异常会变成 WorkflowTask 失败并无限重试） |
| `TC-ORC-EXEC-99`          | 审批登记时机 | 审批处理器在**第一个 await 之前**就登记好（Temporal 的确定性要求：信号处理器必须在可能挂起之前注册）                                                                                                          |
| `TC-ORC-EXEC-100`         | 重试归属     | 能力调用 Activity 的**引擎级重试是关掉的**（重试由节点执行器按 DSL 负责；两处都重试 = 重试次数翻倍）                                                                                                          |
| `TC-ORC-EXEC-101` ~ `103` | 回写与信号   | 回写节点态时带上作用域与**全部**节点态；回写镜像时炸了 → 工作流把它**翻译成失败结论**（不崩）；登记好的审批信号处理器把批准送进登记簿（先到的批准不丢）                                                       |

#### 6.10.11 编排用例层 · CRUD 与提交执行（`TC-ORC-APP-1` ~ `53`）

落点：`apps/api/test/orchestration/orchestration.usecase.test.ts`（APP-1 ~ 21）与 `apps/api/test/orchestration/orchestration-run.usecase.test.ts`（APP-22 ~ 53），被测 `apps/api/src/application/orchestration/orchestration.usecase.ts` 与 `orchestration-run.usecase.ts`。

这一层守的是**「提交执行」这道闸门**：编排定义保存得下来，不代表**此刻**还能提交——能力可能被下线、`schema_version` 可能不受支持、编排可能已被停用。提交前必须**复校**，失败要落到具体错误码而不是 500。

| 编号                   | 场景                   | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-APP-1` ~ `3`   | 列表                   | 返回 `items` / `page` / `page_size` / `total` / `has_next`（AI-14 的分页形状）；还有下一页时 `has_next=true`（`page * page_size < total`）；最后一页时 `has_next=false`                                                                                                                                                                                                                                    |
| `TC-ORC-APP-4` ~ `5`   | 详情                   | 查到 → 返回编排视图；查不到 → `10004 NOT_FOUND` 并带上 `orchestration_id`                                                                                                                                                                                                                                                                                                                                  |
| `TC-ORC-APP-6` ~ `11`  | 创建前的闸门           | 环境不存在 → `10001` 且**不落库**；环境不属于当前项目 → `10001`（C-119）；`schema_version` 不受支持 → `10001` + `details.supported`（ADR-0017 决策 1）；DSL 缺 `schema_version` → 报**结构错** `20001` 而不是版本错 `10001`；DSL 缺 `end` 节点 → `20001`（O-03）；引用的能力不存在 → `20001`（O-05：危险能力在**运行期**才拦）                                                                             |
| `TC-ORC-APP-12` ~ `13` | 创建成功               | 校验通过 → 落库（初态 `draft`）并写审计；能力目录的作用域来自 **ctx 与环境 id**，不是入参里的项目（不能靠入参越权）                                                                                                                                                                                                                                                                                        |
| `TC-ORC-APP-14` ~ `21` | 更新                   | 编排不存在 → `10004`；`environment_id` 不可修改 → `10001` + `details.field`；DSL 改不动 → `10001` + `details.field=`；什么都没改 → 不落库、不写审计；只改 `name` → 落库且 `changed_fields` 只有 `name`；只改 `version` → 同理；两者同改 → `changed_fields` 有两项且**顺序稳定**；更新时编排被删 → `10004`                                                                                                  |
| `TC-ORC-APP-22` ~ `26` | 校验                   | 编排不存在 → `10004`；校验已保存的编排 → `valid=true` 且**不产生任何副作用**；带草稿 → 校验**草稿**而不是已保存的那份（C-120：同一条管线）；校验失败 → **HTTP 200** 且 `valid=false`，错误项形状是 `{rule_id, node_id, message}`；环境查不到 → 环境名为空但判定照常给出结论                                                                                                                                |
| `TC-ORC-APP-27` ~ `31` | 提交的存在性与状态闸门 | 编排不存在 → `10004` 且**不提交引擎**；已停用（`disabled`）→ `10005 CONFLICT` 并带上状态；已归档（`archived`）→ `10005`；`draft` **可以**提交执行；`active` 可以提交执行                                                                                                                                                                                                                                   |
| `TC-ORC-APP-32` ~ `34` | 提交前复校 DSL         | 能力在保存后被下线 → `20001 MANIFEST_INVALID` 且不提交引擎；`schema_version` 不受支持 → `10001` + `details.field=`；DSL 结构非法 → `20001`                                                                                                                                                                                                                                                                 |
| `TC-ORC-APP-35` ~ `43` | 幂等                   | 命中幂等 → 回放首次结果且**不产生第二次执行**；同 key 不同 body → `10010` 且不执行；幂等窗口已过 → key 可被复用并重新执行；幂等记录没有响应数据 → `10010`（**不能回放出一个空 id**）；响应数据缺字段 → `10010`；幂等键超长（> 128）→ `10001`；带幂等键 → 落一条幂等记录（202 + 三个 id）；不带幂等键 → 不写记录；空串幂等键 → 视为没带                                                                     |
| `TC-ORC-APP-44` ~ `51` | 副作用与响应           | 成功 → 返回 `workflow_id` / `run_id` / `execution_id` **三个字段**（C-129）；`workflow_id` 含 `execution_id` → 同一编排的多次执行**互不排队**；`workflow_type` 由 DSL 的 `schema_version` 派生（ADR-0017 决策 2）；落镜像行 + 回写编排行的 Temporal 关联；写审计 `orchestration.run` 并带上执行标识；引擎不可用 → `50008` 冒泡且**不落镜像行**；幂等窗口缺省 24 小时（AI-10）；构造时给了 TTL → 用那个窗口 |
| `TC-ORC-APP-52` ~ `53` | 执行记录列表           | 编排不存在 → `10004`；返回执行记录与分页形状（`has_next` 按总数算）                                                                                                                                                                                                                                                                                                                                        |

#### 6.10.12 编排仓储 SQL（`TC-ORC-REPO-1` ~ `34`）

落点：`apps/api/test/orchestration/postgres-orchestration-repository.test.ts`（REPO-1 ~ 22）与 `apps/api/test/orchestration/postgres-orchestration-execution-repository.test.ts`（REPO-23 ~ 34），被测 `apps/api/src/infrastructure/orchestration/postgres-orchestration.repository.ts`。

| 编号                    | 场景               | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                                                    |
| ----------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-REPO-1` ~ `4`   | 列表               | 返回条目与总数（`count` 列是**字符串**，按 `Number` 归一）；`count` 查询没有行 → 总数兜底为 **0**（不是 `NaN`）；每条 SQL 都带 `tenant_id` / `project_id` 条件，且在**事务里设置租户上下文**；分页参数被推进参数数组（`LIMIT` / `OFFSET` 靠占位符，不是字符串拼接）                                                                                         |
| `TC-ORC-REPO-5` ~ `8`   | 详情               | 查到 → 空列映射成 `undefined`（**不是 `null`**）；有值的列原样透传（Temporal 关联 / 上次执行态）；查不到 → 返回 `null`（**不是抛错**）；时间戳是 `Date` 时归一成 ISO 字符串                                                                                                                                                                                 |
| `TC-ORC-REPO-9` ~ `15`  | 创建               | 插入成功 → 返回映射后的记录；新生成的 id 满足 DDL 的 CHECK 约束形状；唯一键冲突（`23505`）→ `10005 CONFLICT` 并带上冲突的键；插入后读不到行 → `50001 INTERNAL_ERROR`（**不是静默返回空**）；非唯一键的数据库错误**原样抛出**（不被翻译成 `10005`）；抛出的**不是对象**时也原样透传（不误判成唯一键冲突）；抛出 `null` 时也原样透传（`null` 不是唯一键冲突） |
| `TC-ORC-REPO-16` ~ `19` | 更新               | 更新成功 → 只改 `name` / `version`，**DSL 原样不动**；编排不存在 → 返回 `null`；唯一键冲突（`23505`）→ `10005`；非唯一键的数据库错误原样抛出                                                                                                                                                                                                                |
| `TC-ORC-REPO-20` ~ `22` | 环境               | 查到 → 返回环境名与归属项目；查不到 → 返回 `null`（调用方据此判定「环境不在本租户视野里」）；环境查询按 `tenant_id` + `id` 定位（**不按项目**）                                                                                                                                                                                                             |
| `TC-ORC-REPO-23` ~ `28` | 执行记录列表       | 返回条目与总数（`count` 列按 `Number` 归一）；`count` 查询没有行 → 总数兜底为 0；空列映射成 `undefined` / 空集合（**不是 `null`**）；有值的列原样透传（终态执行记录）；每条 SQL 都带 `tenant_id` / `project_id` / `orchestration_id` 条件；分页参数被推进参数数组                                                                                           |
| `TC-ORC-REPO-29` ~ `32` | 创建执行镜像行     | 插入成功 → 返回映射后的记录；建行走 **upsert** 语义（冲突时不覆盖已有的执行事实）；入参被原样写进行里（`trace_id` 缺省写 `NULL`、`inputs` 缺省写**空对象**——两者口径不同）；插入后读不到行 → `50001`（不是静默返回空）                                                                                                                                      |
| `TC-ORC-REPO-33` ~ `34` | 回写 Temporal 关联 | 回写编排行上的 workflow / run / 上次执行态；回写按 `tenant_id` + `project_id` + `id` 定位（**不写执行镜像表**）                                                                                                                                                                                                                                             |

#### 6.10.13 Temporal 引擎适配（`TC-ORC-APP-54` ~ `74`）

落点：`apps/api/test/orchestration/temporal-orchestration-engine.test.ts`，被测 `apps/api/src/infrastructure/orchestration/temporal-orchestration-engine.ts`。

| 编号                   | 场景               | 断言（具体到字段与码值）                                                                                                                                                                                                                      |
| ---------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ORC-APP-54` ~ `57` | 提交               | 提交成功 → 返回 `workflow_id` / `run_id`（取自 Temporal 的句柄）；建连失败 → `50008` 且**不发出提交**；Temporal 拒绝这次提交 → `50008`（**失败一律同一句话**——不把底层错误透给租户）；迟迟拿不到回执 → 超时也报 `50008`（底层提交**不取消**） |
| `TC-ORC-APP-58` ~ `62` | 连接的惰性与单飞   | 第二次提交复用同一个连接（不重复建连）；并发提交共享同一次建连（挡住「连接风暴」）；`close()` 关掉连接并清空客户端；从未连过就 `close()` → 空操作；`close()` 之后再提交 → **重新建连**（进程复用场景）                                        |
| `TC-ORC-APP-63` ~ `67` | 连接参数           | 开了 TLS → 连接参数带 `tls: true`；没开 TLS → **不带** `tls`（不传 `false`）；配了 API Key → 带 `apiKey`（云托管 Temporal）；没配 → 不带；地址与建连超时按配置传给 SDK                                                                        |
| `TC-ORC-APP-68` ~ `69` | 提交参数           | 工作流类型 / `workflowId` / 任务队列 / 入参原样传给 Temporal；命名空间传给 Client（决定 workflow 落在哪个 namespace）                                                                                                                         |
| `TC-ORC-APP-70` ~ `72` | 从配置构造         | 显式的三个超时值原样生效；三个超时都缺省 → 兜底成默认值；其余环境变量原样透传（地址 / 命名空间 / 队列 / TLS / API Key）                                                                                                                       |
| `TC-ORC-APP-73` ~ `74` | 异常环境下的定时器 | 定时器建不出来且提交没有回执 → 引擎不可用（**内部异常不泄漏**）；定时器句柄没有 `unref` → 照样提交成功（可选调用不炸）                                                                                                                        |

---

## 7. 认证与权限契约测试

平台有 **5 类认证主体**：User（OIDC JWT）、Agent（入向 Agent Key）、Agent-bootstrap（租户级 bootstrap key）、Internal（服务间令牌）、Platform→Agent（出向凭证）。**用户主体走 RBAC，机器主体不走 RBAC**（RP-03）。

| 编号                | 场景                                  | 前置                                        | 步骤                                                                                                                                                     | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                                                                                                 | 层级 |
| ------------------- | ------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-AUTH-SUBJECT-1` | 5 类主体分流                          | 有效的 JWT / Agent Key / bootstrap key      | 对 `heartbeat`、`reportStatus`、`reportAgentEvent` 用 Agent Key；对 `registerAgent`、`validateManifest` 用 bootstrap key；对 `getAgentConfig` 分别用两者 | Agent 主体端点用 bootstrap key → **HTTP 401** + `code = 40008 AGENT_KEY_INVALID`；bootstrap key 用于心跳 → **HTTP 401** + `40008`（不互相降级，AS-03）；`Authorization` 与 `X-Agent-Key` 同时出现 → **HTTP 403** + `40001 PROJECT_FORBIDDEN`                                                                                                                                                             | L2   |
| `TC-AUTH-403-1`     | 403 语义细分                          | 6 个角色的有效 JWT                          | 逐条制造 403 场景                                                                                                                                        | 非项目成员 → `40001 PROJECT_FORBIDDEN`（`details.project_id` 必带）；跨租户 → `40003 TENANT_FORBIDDEN`（`details.tenant_id`）；角色权限点不足 → `40004 ROLE_FORBIDDEN`（`details.required_action` 必带）；非 dev/test 环境调 `debugAgent` → `40005 ENV_FORBIDDEN`（`details.environment`）；Agent Key 与路径 `agent_id` 不符 → `40009 AGENT_KEY_MISMATCH`。**配额超限不得用 `40004`**，用 `40007`（429） | L2   |
| `TC-RL-MATRIX-1`    | 权限矩阵逐行断言                      | `roles-permissions.md` §3 + `openapi.yaml`  | 解析矩阵 **65** 行，逐行比对 `operationId` 与 OpenAPI                                                                                                    | 矩阵行数 == OpenAPI operation 数 == **65**；每行的 `operationId` 在 OpenAPI 中**恰好出现一次**；`—` 行（`heartbeat`、`reportStatus`、`reportAgentEvent`）不声明用户主体认证（RP-03）                                                                                                                                                                                                                     | L2   |
| `TC-RL-ROLE-1`      | 角色 × 权限点闭集一致                 | `roles-permissions.md` §6 速查表 + §3 矩阵  | 交叉比对两个表                                                                                                                                           | 速查表中每个权限点的勾选集合 == §3 矩阵中该权限点允许的角色集合；`viewer` **不出现在任何写操作行**（RP-05）；`invoker` **没有** `call:trace_read`（RP-07）                                                                                                                                                                                                                                               | L2   |
| `TC-RL-INVOKER-1`   | invoker 数据范围                      | 以 `invoker` 身份发起调用                   | `GET /v1/projects/{project_id}/calls` 与 `GET /v1/tasks/{task_id}`                                                                                       | 返回结果**只含** `caller_id = ctx.subject` 的记录；**服务端强制**过滤，客户端传入的 `caller_id` 参数**不生效**；过滤条件与租户/项目边界以 `AND` 并存（RP-06 / RP-08）                                                                                                                                                                                                                                    | L2   |
| `TC-TEN-CROSS-1`    | 跨租户越权                            | 租户 A 的 JWT                               | 访问租户 B 的 `agent_id` / `task_id` / `trace_id`                                                                                                        | 返回 **HTTP 403** + `code = 40003 TENANT_FORBIDDEN`，`details.tenant_id` 为目标租户；**并写审计事件 `action = permission.change`**；**不得**因为"查不到"而返回 `10004`（AI-02）                                                                                                                                                                                                                          | L2   |
| `TC-CRED-LEAK-1`    | 入向 Agent Key 明文只出现一次（C-69） | 一次注册                                    | `POST /v1/projects/{project_id}/agents/register` 后再 `GET /v1/projects/{project_id}/agents/{agent_id}/credentials`                                      | 注册响应中 `data.credential.key`（**入向** Agent Key）**可见一次**；`listCredentials` 返回的每条 `Credential` **不含** `key`、**不含**哈希字段，只含 `key_prefix`；`Credential` 字段集恒为 `{id, agent_id, type, status, key_prefix, created_at}`（+ 可选 `direction` / `expires_at` / `last_used_at`）；审计 `credential.create` 的 `detail` 中**无**明文；注册响应**不含**任何出向凭证明文             | L2   |
| `TC-SEC-ROTATE-1`   | 凭证轮换双活窗口                      | 一个 `heartbeat_interval_sec = 30` 的智能体 | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}/rotate`                                                                          | 响应含新凭证明文 `key` 与 `grace_until`；窗口 = **2 × `heartbeat_interval_sec` = 60s**（倍数取 `AUTH_CREDENTIAL_GRACE_MULTIPLIER`，不硬编码）；窗口内新旧凭证**均有效**；窗口结束后旧凭证 `status` 收敛为 `expired`；`rotateCredential` 写审计 `credential.rotate`                                                                                                                                       | L2   |
| `TC-CRED-LEAK-2`    | 凭证明文只出现在 201 响应里（C-69）   | 一次注册                                    | `POST /v1/projects/{project_id}/agents/register` 成功后检查响应体                                                                                        | `data.credential.key` 在 **201** 响应中可见一次；**除 `data` 外的包络部分**（`code` / `message` / `trace_id` / `request_id` / `timestamp`）**不含**该明文片段——明文不得出现在链路标识、消息文本等任何其它字段中（CT-32）                                                                                                                                                                                 | L2   |

> **规则 CT-12**：`40004 ROLE_FORBIDDEN` 的语义**严格限定为 RBAC 判定失败**（C-01 / RP-11）。短窗口速率超限用 `10006 RATE_LIMITED`（429，可重试），长窗口配额超限用 `40007 QUOTA_EXCEEDED`（429，不可重试），智能体并发超限用 `30006 AGENT_OVERLOADED`（**503**，不是 429）。三者互不混用。

---

## 8. 幂等与分页契约测试

只有 `registerAgent` 与 `invokeAgent` 接受 `Idempotency-Key`；幂等窗口 **24 小时**；键长 ≤ **128** 字符。

| 编号              | 场景                                       | 前置                           | 步骤                                                                 | 断言（具体到字段与码值）                                                                                                                                                                                                       | 层级 |
| ----------------- | ------------------------------------------ | ------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `TC-REG-IDEM-1`   | 同 agent + 同 version + 同 `manifest_hash` | 已注册过 `agent` 的 `version`  | 再次 `POST /v1/projects/{project_id}/agents/register`，body 完全相同 | 返回 **HTTP 200** + `code = 0`；`data.idempotent == true`；**不返回** `20002`；`data.agent_id` / `version_id` / `deployment_id` / `instance_id` 与首次一致；**不新建**版本与部署                                               | L2   |
| `TC-REG-IDEM-2`   | 同 version 不同 hash                       | 已注册过 `agent` 的 `version`  | 再次注册，Manifest 内容改动一处                                      | 返回 **HTTP 409** + `code = 20002 AGENT_VERSION_EXISTS`；`details.agent_id`、`details.version` 必带，`details.manifest_hash` 给出冲突哈希                                                                                      | L2   |
| `TC-IDEM-KEY-1`   | 同 key 不同 body                           | 一个已用过的 `Idempotency-Key` | 用**相同**的 `Idempotency-Key` 发**不同**的请求体                    | 返回 **HTTP 409** + `code = 10010 IDEMPOTENCY_KEY_CONFLICT`；`details.idempotency_key` 必带；**第二次请求未被执行**（副作用计数不变）                                                                                          | L2   |
| `TC-IDEM-KEY-2`   | 幂等键长度越界                             | —                              | 发送长度 **129** 的 `Idempotency-Key`                                | 返回 **HTTP 400** + `code = 10001 INVALID_PARAM`；`details.field` 指明 `Idempotency-Key`                                                                                                                                       | L2   |
| `TC-PAGE-BOUND-1` | 分页参数越界                               | 一个列表端点（如 `listCalls`） | 分别传 `page=0`、`page_size=0`、`page_size=201`                      | 三者均返回 **HTTP 400** + `code = 10001 INVALID_PARAM`；`page=1` 与 `page_size=200` **合法**（`page_size` 上限 200）                                                                                                           | L2   |
| `TC-PAGE-META-1`  | 分页响应体结构                             | —                              | 任意分页端点                                                         | `data` 字段集**恰好** = `{items, page, page_size, total, has_next}`；`page >= 1`、`1 <= page_size <= 200`、`total >= 0`；`total` 是**全量计数**而非本页条数；**无游标字段**（`next_cursor` 等一律不存在），旧码 `10008` 不复用 | L2   |

> **规则 CT-13**：`registerAgent` 的幂等**由 `manifest_hash` 裁决**，与 `Idempotency-Key` **正交**：前者判内容冲突（`20002`），后者判请求体冲突（`10010`）。二者不得互相替代。

---

## 9. 流式与异步契约测试

SSE 事件类型恒为 5 种：`start` / `delta` / `ping` / `error` / `end`，序列固定为 `start → (delta | ping)* → end | error`。

| 编号             | 场景                         | 前置                                       | 步骤                                                                              | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                  | 层级 |
| ---------------- | ---------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-STREAM-1`    | 首个事件必须是 `start`       | 一个声明 `supports_stream` 的能力          | 注入一个**以 `delta` 开头**的事件序列                                             | 平台记 `30015 STREAM_PROTOCOL_VIOLATION`（HTTP **502**），`details` 必带 `capability` 与 `reason`（I-S1）                                                                                                                                                                                                 | L4   |
| `TC-STREAM-2`    | `seq` 单调递增               | 同上                                       | 注入 `delta(seq=1) → delta(seq=2) → delta(seq=2)`（回退）                         | 平台记 `30015`；`details.expected_seq == 3`、`details.actual_seq == 2`；`details.reason` 指明 `seq` 非单调递增。可**跳号**（`1 → 5`）不算违规                                                                                                                                                             | L4   |
| `TC-STREAM-3`    | 必须以 `end` 或 `error` 收尾 | 同上                                       | 注入 `start → delta → `（连接断开，无收尾事件）；另测 `delta` **缺 `seq`**        | 两种情形均记 `30015`；缺 `seq` 时 `details.reason == "delta event missing seq"` 且 `actual_seq` 为 `null`（I-S2）                                                                                                                                                                                         | L4   |
| `TC-ASYNC-1`     | 异步受理返回句柄             | 一个声明 `supports_async` 的能力           | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`，`options.async = true` | 返回 HTTP 200 + `code = 0`；`data` 字段集**恰好** = `{task_id, status, poll_url}`；`task_id` 匹配 `^tsk_[0-9A-HJKMNP-TV-Z]{26}$`；`status ∈ {pending, running}`（**不可能**是终态）；`poll_url == "/v1/tasks/{task_id}"`                                                                                  | L4   |
| `TC-ASYNC-2`     | 24 小时上限                  | 一个被拖住的异步任务                       | 把 `tasks.created_at` 回拨至 24 小时前，令任务仍为 `pending` / `running`          | 平台置 `tasks.status == "timeout"`（终态）并写 `finished_at`；`GET /v1/tasks/{task_id}` 仍返回 **HTTP 200** + `code = 0`，`data.status == "timeout"`、`data.error_code == 30009 TASK_TIMEOUT`（HTTP 语义为 504）、`details.timeout_ms == 86400000`；此后调 `cancelTask` 返回 `30011 TASK_CANCELED`（409） | L4   |
| `TC-ASYNC-REF-1` | 大结果外置                   | 一个结果 > **256KB（262144 字节）** 的任务 | 任务成功落结果                                                                    | `tasks.result` **不等于**内联内容，而是**恰好** `{"__ref": "s3://..."}`（单键对象，值为 `s3://` 开头的 URI）；结果 ≤ 256KB 时 `tasks.result` **内联**且**不含** `__ref`；外置失败时 `tasks.status == "failed"`、`error_code == 50009 STORAGE_ERROR`（HTTP 500）                                           | L4   |

> **规则 CT-14**：**所有** SSE 事件都必须携带 `trace_id` 与 `span_id`（含 `ping` 与 `error`）。缺失任一即按 `30015` 处理。`traceparent` 是链路传播的**唯一权威**，`X-Platform-Trace-Id` 仅为镜像头。

---

## 10. Adapter 双模式契约测试

`runtime.contract_mode` 取 `native` / `adapted`。**对外包络永远统一**，差异只在"谁来干活"。两套契约测试**必须都存在**（M2-4）。

| 编号                  | 场景                   | 前置                                                     | 步骤                                                                        | 断言（具体到字段与码值）                                                                                                                                                                                 | 层级 |
| --------------------- | ---------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-ADAPT-NATIVE-1`   | native 模式错误归一化  | 一个 `contract_mode = native` 的智能体                   | 让智能体返回 `HTTP 200` + `code = 30003 CAPABILITY_UNSUPPORTED`             | 平台**不接受**智能体侧的 200 + 非 0 code：平台对外返回 **HTTP 400** + `code = 30003`（`code → HTTP` 是函数，**不新增码**）。native 模式下智能体**必须**自己返回平台包络与平台码                          | L4   |
| `TC-ADAPT-ADAPTED-1`  | adapted 模式错误归一化 | 一个 `contract_mode = adapted` 的智能体 + 已注册 Profile | 让上游返回 `HTTP 200` + 私有业务码（`adapter_config.error_map` 未声明该码） | 未声明的私有码落到 **HTTP 502** + `code = 30004 ADAPTER_ERROR`，`details.adapter_type` 必带、`details.reason` 必带；已声明的私有码按映射表翻译为平台码；**不得**把失败码改成 `0`                         | L4   |
| `TC-ADAPT-OUTPUT-1`   | 输出 Schema 校验       | 一个声明了 `output_schema` 的能力                        | 让智能体返回**不符合** `output_schema` 的 `data`                            | 返回 **HTTP 502** + `code = 30013 OUTPUT_SCHEMA_VIOLATION`；`details.capability` 与 `details.reason` 必带；`details.path` 指明不匹配的字段路径；**误判率 0**（合规结果**不得**被误拒）                   | L4   |
| `TC-ADAPT-ENVELOPE-1` | 包络 6 字段恒定        | 上述两套模式各跑一轮                                     | 对 Adapter 构造的每个包络取顶层字段集                                       | 字段集**恒为** `{code, message, data, trace_id, request_id, timestamp}`；失败时 `data == null`；`details` **仅在失败时**出现；`message` 取码表 `name_en`（英文短描述），上游原文放 `details.raw_excerpt` | L4   |

> **规则 CT-15**：**只有智能体 → 平台方向**允许 `HTTP 200 + 非 0 code`（C-53）。平台对外 API 的失败**必有非 2xx**（C-12）。Adapter 的 `invoke` **不保证幂等**，调用方必须自带 `Idempotency-Key`。

---

## 11. 灰度与路由契约测试

灰度裁决为 **C-21**：同 `(project, env, agent)` 下 `status = 'enabled'` 的部署按 `weight` **归一化加权随机**命中；单条部署时 100% 命中。命中结果必须写入 `call_records.version_id` 与 `call_records.hit_weight`（C-22）。

| 编号                  | 场景                              | 前置                                               | 步骤                                                       | 断言（具体到字段与码值）                                                                                                                                                                              | 层级 |
| --------------------- | --------------------------------- | -------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-GRAY-WEIGHT-1`    | 归一化加权随机                    | 同环境两个 `enabled` 部署，`weight` 分别为 80 / 20 | 发起 **≥ 10000** 次调用                                    | 命中比例落在 **78% ~ 22%** 区间内（配置 80/20，偏差 ≤ ±2%，M2-3）；仅有一条 `enabled` 部署时命中率 **100%**                                                                                           | L4   |
| `TC-GRAY-HIT-1`       | `hit_weight` 记账                 | 同上                                               | 查 `GET /v1/projects/{project_id}/calls` 与 `call_records` | 每条调用记录**都有** `version_id` 与 `hit_weight`；`hit_weight` 等于命中部署的 `weight`；`call_records` 落库条数 == 请求数（完整率 100%，M2-9）                                                       | L4   |
| `TC-GRAY-DEVIATION-1` | 偏差自动判定                      | 采样 ≥ 10000 次                                    | 跑灰度对账脚本                                             | 脚本自动输出每条部署的命中率与偏差，并给出**通过 / 不通过**结论；偏差 > **2%** 即判不通过                                                                                                             | L4   |
| `TC-TOPO-1`           | `business_dep` 来自 Manifest 声明 | 一个在 `dependencies[]` 中声明了依赖的智能体       | `GET /v1/projects/{project_id}/topology`                   | `agent_dependencies` 中存在 `kind = 'business_dep'`、`source = 'manifest'` 的边；对应拓扑边 `kind = 'depends_on'`                                                                                     | L4   |
| `TC-TOPO-2`           | `runtime_dep` 来自调用链反填      | 一次实际发生的 A → B 调用                          | 同上                                                       | `agent_dependencies` 中存在 `kind = 'runtime_dep'`、`source = 'observed'` 的边；该边**不要求**在 Manifest 中声明                                                                                      | L4   |
| `TC-TOPO-3`           | 两类边不混淆                      | 同时具备声明依赖与实际调用的智能体                 | 同上                                                       | `kind` 恒 ∈ `{runtime_dep, business_dep}`（DDL `CHECK` 约束）；`source` 恒 ∈ `{manifest, observed}`；二者**不得**互相覆盖或合并；拓扑边的 `kind` 枚举在 OpenAPI 中为 `{deploys, invokes, depends_on}` | L4   |

> **规则 CT-16**：灰度路由决策**在平台侧**。编排 DSL 节点未指定 `agent_id` 时平台按 C-21 解析出目标部署与版本，**引擎只按平台给出的目标调用**。权重调整经 `PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}` 立即生效，**不改期望态**（`DeploymentUpdate.weight` 范围 0 ~ 10000，置 0 表示不再被命中）。

### 11.1 部署参数更新契约测试（`TC-DEP-*`）

C-65 指出：灰度裁决（C-21）定义了加权随机路由算法、DDL 也有 `agent_deployments.weight` 列，但**接口层没有任何端点能改它**——灰度与回滚在接口上不可执行。`PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}`（`updateDeployment`）补上了这个缺口，它改的是**部署（路由单元）上的可变参数**，**不改变期望态**。

**实现位置**：`apps/api/test/application/update-deployment.usecase.test.ts`（`TC-DEP-APP-1 ~ TC-DEP-APP-4`）、`apps/api/test/agents/deployment.controller.test.ts`（`TC-DEP-HTTP-1 ~ TC-DEP-HTTP-4`）。

**契约依据**：[OpenAPI `updateDeployment`](../../contracts/openapi.yaml) 与 `DeploymentUpdate` schema（`additionalProperties: false`、`minProperties: 1`、`weight ∈ [0, 10000]`、`display_name_override` ≤ 128 字符）· [API 索引 §8](../../contracts/api-index.md) · [密钥与配置 §（作用域 L5）](../../security/secrets-config.md) · [冲突裁决台账 C-65 / C-21](../../conflict-ledger.md)。

| 编号            | 场景                | 前置 | 步骤                                                                                                                                                  | 断言（具体到字段与码值）                                                                                                                                                                                                                                                           | 层级 |
| --------------- | ------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-DEP-APP-1`  | 部署不存在          | —    | 对一个不存在的 `deployment_id` 更新参数                                                                                                               | `20011 DEPLOYMENT_NOT_FOUND`（404）；**不落库、不写审计**（失败路径不得留下半截副作用）                                                                                                                                                                                            | L2   |
| `TC-DEP-APP-2`  | 灰度权重            | —    | 只传 `weight`；再传一个**不含** `weight` 的请求                                                                                                       | 只传权重 → `agent_deployments.weight` 更新并写一条 `deployment.update` 审计（`changed_fields = ["weight"]`）；**不传权重 → 不改权重**，响应只回显当前值——"未提供"与"置 0"必须可区分（C-34）                                                                                        | L4   |
| `TC-DEP-APP-3`  | 展示名覆盖          | —    | 设置 `display_name_override`；再传空字符串                                                                                                            | 设置 → 落库；**空字符串表示"清除覆盖"**，落库写 **NULL**，不是空串、也不是"不写"。两种情况在响应里可区分（清除后回显为空/null 而非原值）                                                                                                                                           | L4   |
| `TC-DEP-APP-4`  | 部署层配置          | —    | 传 `config` 对象；同时修改多个字段                                                                                                                    | `config` upsert 到 `agent_config_items`（`scope_type = 'deployment'`，即配置作用域 **L5** 的真源），`version` 自增；**同时改多个字段 → 审计 `changed_fields` 按提交顺序列出**（顺序是契约的一部分，便于调用方核对）                                                                | L4   |
| `TC-DEP-HTTP-1` | 请求体校验（CT-31） | —    | 请求体不是 JSON 对象 / 空对象 `{}` / 含未知字段 / `weight` 为负数、超过 10000、非整数 / `display_name_override` 超 128 字符 / `config` 不是 JSON 对象 | 全部 → **HTTP 400** + `10001 INVALID_PARAM`，且**用例不被调用**（校验在 Controller 层完成，CT-31）；空对象被拒，因为 `DeploymentUpdate` 写了 `minProperties: 1`——"什么都没改"必须报错而不是静默成功；`weight` 越界**不得静默截断到边界**（那会让调用方以为自己把权重设成了 10000） | L2   |
| `TC-DEP-HTTP-2` | 成功响应            | —    | `PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}`                                                                       | **HTTP 200** + `data.changed_fields`；`display_name_override` 传空串时**透传空串**给用例（由用例翻译成"清除"，Controller 不擅自改成 `null`）；**未提供的字段不出现于命令对象里**（区分"不改"与"清除"，CT-34）                                                                      | L2   |
| `TC-DEP-HTTP-3` | 失败映射            | —    | 部署不存在 / 用例抛未知异常                                                                                                                           | 部署不存在 → **HTTP 404** + `20011 DEPLOYMENT_NOT_FOUND`；未知异常 → **HTTP 500** + `50001 INTERNAL_ERROR`，响应体**不含原始异常信息**（连接串等不得泄漏）；两种失败的 `data` 恒为 `null`                                                                                          | L2   |
| `TC-DEP-HTTP-4` | 授权                | —    | 以 `viewer` 角色 / 以 `operator` 角色调用                                                                                                             | `viewer` → **HTTP 403** + `40004 ROLE_FORBIDDEN` + `details.required_action == "deployment:update"`；`operator` → **HTTP 200**（运维角色**有** `deployment:update`——CT-16 的权重调整靠它落地，不是靠 owner 手工改库）                                                              | L2   |

> **规则 CT-35**：灰度权重的调整**必须经由 `updateDeployment` 端点**，不得直接改库。直接改库会绕过审计（`deployment.update`）、绕过乐观锁与 `agent_config_items.version` 自增，并且让"控制台上看到的权重"与"路由实际用的权重"产生漂移。`weight` 越界必须**报错**而不是截断——截断会让调用方以为自己设成了 10000，而实际生效的是 10000 以外的数，灰度比例从此对不上。

### 11.2 部署期望态迁移契约测试（`TC-DEP-STATE-*`）

**C-80** 把期望态迁移端点的作用域从**智能体**粒度下沉到**部署**粒度：`POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/enable`（`enableDeployment`）与 `.../disable`（`disableDeployment`）。期望态是**部署**的属性——`agent_deployments` 在同一 `(project, environment, agent)` 下允许**多条**非 `deleted` 部署（灰度前提，C-21），智能体粒度的端点无法表达"仅停旧部署"，LF-08 的灰度收敛终态因此不可达。

四层实现与本节用例的对应：

| 层              | 实现位置                                                                  | 用例编号                       |
| --------------- | ------------------------------------------------------------------------- | ------------------------------ |
| L4 域（纯函数） | `apps/api/src/domain/lifecycle/deployment-state-machine.ts`               | `TC-DEP-STATE-DOM-1 ~ DOM-4`   |
| L3 应用（用例） | `apps/api/src/application/lifecycle/deployment-state.usecase.ts`          | `TC-DEP-STATE-APP-1 ~ APP-6`   |
| L4 仓储         | `apps/api/src/infrastructure/lifecycle/postgres-deployment.repository.ts` | `TC-DEP-STATE-REPO-1 ~ REPO-3` |
| L2 HTTP 表面    | `apps/api/src/interface/agents/deployment-state.controller.ts`            | `TC-DEP-STATE-HTTP-1 ~ HTTP-5` |

**契约依据**：[OpenAPI `enableDeployment` / `disableDeployment`](../../contracts/openapi.yaml) · [状态机 §2.1](../../domain/state-machines.md)（I-18 ~ I-21）· [API 索引 §5.2](../../contracts/api-index.md) · [冲突裁决台账 C-80](../../conflict-ledger.md)。

| 编号                  | 场景                  | 前置                | 步骤                                                          | 断言（具体到字段与码值）                                                                                                                                                                                                                   | 层级 |
| --------------------- | --------------------- | ------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `TC-DEP-STATE-DOM-1`  | 合法迁移矩阵          | —                   | 对每个来源态调用 `resolveDeploymentTransition`                | `enabled → disable` 合法；`draft` / `registering` / `disabled` / `deprecated → enable` 合法；`draft → disable` / `deleted → *` **不合法**（`allowed = false`）；`allowed_actions` 与 §2.1.3 的取值表**逐格相等**                           | L4   |
| `TC-DEP-STATE-DOM-2`  | 目标态幂等            | —                   | 对**已处于目标态**的来源态再请求一次                          | `allowed = true` 且 `idempotent = true`——不是 `allowed = false`（这是"合法但无副作用"，与"非法迁移"必须可区分）                                                                                                                            | L4   |
| `TC-DEP-STATE-DOM-3`  | `runtime_status` 派生 | —                   | 对每个目标态调用 `runtimeStatusAfterTransition`               | `disabled → "disabled"`；`enabled → "unknown"`（观测冻结，等 Health Evaluator 刷新，I-8）                                                                                                                                                  | L4   |
| `TC-DEP-STATE-DOM-4`  | 未知来源态            | —                   | 传入枚举外的来源态字符串                                      | `allowed = false`、`allowed_actions = []`，**不得抛异常**（脏数据要被挡住，不是让进程崩）                                                                                                                                                  | L4   |
| `TC-DEP-STATE-APP-1`  | 部署不存在            | —                   | 对不存在的 `deployment_id` 发起迁移                           | `20011 DEPLOYMENT_NOT_FOUND`（404）；**不写库、不写审计**                                                                                                                                                                                  | L3   |
| `TC-DEP-STATE-APP-2`  | 成功迁移并写审计      | 部署处于合法来源态  | 调用启用 / 禁用用例                                           | `agent_deployments.status` 更新为目标态；写**一条**审计，action 为 `deployment.enable` / `deployment.disable`，`resource_type = deployment`、`resource_id = deployment_id`（**不是** `agent_id`），`detail` 含 `from_status` / `to_status` | L3   |
| `TC-DEP-STATE-APP-3`  | 幂等命中              | 部署已处于目标态    | 再次调用同一动作                                              | 返回 `changed = false`；**不写库、不写审计**（I-19：状态没变就没有状态变更事件）                                                                                                                                                           | L3   |
| `TC-DEP-STATE-APP-4`  | 非法迁移              | 部署处于非法来源态  | 调用迁移用例                                                  | `20012 DEPLOYMENT_STATE_INVALID`（409），`details` 含 `current_state` / `attempted_action` / `allowed_actions`；`details` 的键**全部**在该码登记的 `fields` 内（CT-23）                                                                    | L3   |
| `TC-DEP-STATE-APP-5`  | 乐观锁未命中          | 读后被并发改掉状态  | 仓储返回"未命中"                                              | 用例**重读**部署并按**真实态**报 `20012`（`current_state` 是重读到的值），**不得**用陈旧的 `current_state` 报错，更**不得**覆盖并发方的意图（I-21）                                                                                        | L3   |
| `TC-DEP-STATE-APP-6`  | 期望态与观测态不混    | —                   | 迁移到 `disabled`                                             | 只写 `status` 与 `runtime_status` 缓存列；**不得**写 `agent_instances.health_status`（观测态只能由 Health Evaluator 写）                                                                                                                   | L3   |
| `TC-DEP-STATE-REPO-1` | 迁移 SQL              | —                   | 执行 `transitionDeploymentStatus`                             | `UPDATE agent_deployments SET status = $4, runtime_status = $5 ... WHERE tenant_id = $1 AND id = $2 AND status = $3`——**必须**带 `tenant_id` 条件（ES-56）、**必须**带 `status = $3` 乐观锁条件、**不得** `SELECT *`（ES-54）              | L4   |
| `TC-DEP-STATE-REPO-2` | 命中 / 未命中         | —                   | 分别模拟影响 1 行与 0 行                                      | 影响 1 行 → 返回 `true`；影响 0 行 → 返回 `false`（**不得**当成成功）                                                                                                                                                                      | L4   |
| `TC-DEP-STATE-REPO-3` | 租户隔离              | 另一个租户的部署 ID | 对该部署发起迁移                                              | 影响 0 行（RLS + `tenant_id` 条件双重过滤）→ `false`；**不得**跨租户改写（ADR-0009）                                                                                                                                                       | L4   |
| `TC-DEP-STATE-HTTP-1` | 端点路径与响应        | —                   | `POST .../deployments/{deployment_id}/enable` / `.../disable` | **HTTP 200** + 包络 **6 键**（C-18）；`data` 含 `deployment_id` / `agent_id` / `version_id` / `status` / `changed`；`status` 为 `enabled` / `disabled`                                                                                     | L2   |
| `TC-DEP-STATE-HTTP-2` | 无请求体              | —                   | 带任意 body 调用                                              | 语义不变（期望态迁移没有可变参数）；`changed` 不受影响                                                                                                                                                                                     | L2   |
| `TC-DEP-STATE-HTTP-3` | 失败映射              | —                   | 部署不存在 / 非法迁移 / 未知异常                              | 分别 → **404** + `20011`、**409** + `20012`（`details` 透传）、**500** + `50001`（**不含**原始异常信息，连接串不得泄漏）；失败时 `data` 恒为 `null`                                                                                        | L2   |
| `TC-DEP-STATE-HTTP-4` | 授权                  | —                   | 以 `viewer` / `operator` 角色调用                             | `viewer` → **403** + `40004 ROLE_FORBIDDEN` + `details.required_action` 为 `agent:enable` / `agent:disable`；`operator` → **200**（运维角色**有**这两个权限点）                                                                            | L2   |
| `TC-DEP-STATE-HTTP-5` | 端点互不串扰          | —                   | 分别调用启用与禁用端点                                        | 启用端点**只**触发启用用例，禁用端点**只**触发禁用用例；一个端点的请求**不得**影响另一个端点的用例（CT-08 编号不复用的同类断言）                                                                                                           | L2   |

> **规则 CT-36**：期望态迁移**必须**按部署粒度实施（路径带 `deployment_id`），**不得**提供"智能体级一键启用/禁用"端点——那会在灰度期把同环境的所有部署一起停掉，与 LF-08 的终态直接冲突。迁移**必须**用乐观锁实现且冲突时**重读**后按真实态报错，**绝不覆盖**并发方的意图。目标态幂等命中时**不写审计**——审计记的是"发生了什么"，不是"请求了什么"。

### 11.3 部署期望态迁移的真实库联调（`TC-DEP-STATE-LIVE-*`）

§11.2 的四层用例断言的是**形状**（参数顺序、列名、状态机取值）与**表面**（HTTP 码与包络）。
它们用 `FakePool` 桩件，**没有**让 SQL 在真实 PostgreSQL 上跑过一次。

本节补上这一层：**真实数据库联调**。实现位置 `apps/api/test/live/deployment-state.live-check.ts`，
由 `tools/contract-check/run_all_gates.sh` 的 **L-9** 项执行（需要 Docker）。

脚本做什么：自起 **PostgreSQL 16** 容器 → 执行**真实 DDL**（`docs/data/database-ddl.sql`，
含 `FORCE ROW LEVEL SECURITY` 与 `visor_app` 应用角色）→ 播种两个租户的目录对象 →
用**应用角色**（`NOSUPERUSER NOBYPASSRLS`）连库，把**真实仓储 + 真实审计落库 + 真实 NestJS
HTTP 表面**串起来发真实 HTTP 请求 → 逐条断言**数据库里的实际行状态与实际审计行**。

| 层         | 实现位置                                            | 用例编号                       |
| ---------- | --------------------------------------------------- | ------------------------------ |
| 端到端联调 | `apps/api/test/live/deployment-state.live-check.ts` | `TC-DEP-STATE-LIVE-1 ~ LIVE-9` |

| 编号                  | 场景                 | 断言（具体到字段与码值）                                                                                                                                                                |
| --------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-DEP-STATE-LIVE-1` | 应用角色属性         | `pg_roles.rolsuper = false` 且 `rolbypassrls = false`——**必须**是 `NOSUPERUSER NOBYPASSRLS`，否则 RLS 对它形同虚设（ADR-0009）                                                          |
| `TC-DEP-STATE-LIVE-2` | 启用落库             | `POST .../enable` → **200**、`data.changed = true`、`data.status = "enabled"`；库内 `status = 'enabled'`、`runtime_status = 'unknown'`（观测冻结，I-8）                                 |
| `TC-DEP-STATE-LIVE-3` | 审计真落库           | `audit_events` 存在**一条** `action = 'deployment.enable'`、`resource_type = 'deployment'`、`resource_id = deployment_id` 的行，`detail` 含 `from_status` / `to_status`                 |
| `TC-DEP-STATE-LIVE-4` | 幂等命中无副作用     | 再次 `POST .../enable` → **200**、`data.changed = false`；`audit_events` 条数**不变**、`agent_deployments.updated_at` **不变**（I-19：不写库、不写审计）                                |
| `TC-DEP-STATE-LIVE-5` | 禁用落库             | `POST .../disable` → **200**、`data.changed = true`；库内 `status = 'disabled'`、`runtime_status = 'disabled'`；`audit_events` 有 `deployment.disable` 一条                             |
| `TC-DEP-STATE-LIVE-6` | 非法迁移不改状态     | 对 `draft` 部署 `POST .../disable` → **409** + `20012`，`details.current_state = 'draft'`、`attempted_action = 'disable'`、`allowed_actions = ["enable"]`；库内状态与审计条数**均不变** |
| `TC-DEP-STATE-LIVE-7` | 跨租户不可见         | 用租户 A 的主体访问租户 B 的部署 → **404** + `20011 DEPLOYMENT_NOT_FOUND`；租户 B 的那一行**状态未变**（RLS + `tenant_id` 双重过滤，fail-closed）                                       |
| `TC-DEP-STATE-LIVE-8` | RLS 兜底             | 应用角色**不带** `tenant_id` 条件直接 `UPDATE` 别的租户的行 → 影响 **0 行**（设了 `app.tenant_id` 与没设**都是** 0 行）                                                                 |
| `TC-DEP-STATE-LIVE-9` | 乐观锁不覆盖并发意图 | 用过期 `from_status` 调 `transitionDeploymentStatus` → 返回 `false`；库内状态**保持**并发方写入的值（I-21）                                                                             |

> **规则 CT-37**：期望态迁移的仓储 SQL **必须**在真实 PostgreSQL 16 上跑过一次才算"实现完成"——
> 桩件只能证明**形状**，不能证明**可执行**，更不能证明 RLS 与乐观锁在真实库里行为正确。
> 联调脚本**必须**用**应用角色**（`NOSUPERUSER NOBYPASSRLS`）连接：超级用户**绕过** RLS，
> 用超级用户验证租户隔离等于什么都没验证。

### 11.4 出向凭证生命周期契约测试（`TC-CRED-OUT-*`）

出向凭证（平台 → 智能体方向）是**切片 B** 的落地：C-15 拆表之后，平台必须真的能
"持有一把可用的密钥去调用智能体"。这要求四件事同时成立——
**签发**一把格式合规的密钥、**信封加密**后落库、**轮换**时原子地换掉旧密文、
以及**全程不泄漏**密钥材料。任一环节缺失，"出向凭证"就只是表结构而不是能力。

四层实现与本节用例的对应：

| 层              | 实现位置                                                                              | 用例编号                                                              |
| --------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| L4 域（状态机） | `apps/api/src/domain/credentials/outbound-credential.ts` + `secret-ref.ts`            | `TC-CRED-OUT-DOM-1 ~ DOM-7`                                           |
| L3 应用（用例） | `apps/api/src/application/credentials/outbound-credential.usecase.ts`                 | `TC-CRED-OUT-APP-1 ~ APP-6`（APP-7 已废弃 → `TC-CRED-DIR-APP-1`）     |
| L4 仓储         | `apps/api/src/infrastructure/credentials/postgres-outbound-credential.repository.ts`  | `TC-CRED-OUT-REPO-1 ~ REPO-6`（REPO-3 已废弃 → `TC-CRED-DIR-REPO-2`） |
| L4 KMS 提供方   | `apps/api/src/infrastructure/credentials/local-envelope-cipher.ts`（`local`）         | `TC-CRED-OUT-KMS-1 ~ KMS-8`                                           |
| L4 KMS 提供方   | `apps/api/src/infrastructure/credentials/vault-transit-envelope-cipher.ts`（`vault`） | `TC-CRED-OUT-VAULT-1 ~ VAULT-6`                                       |
| L4 密钥签发     | `apps/api/src/infrastructure/credentials/random-outbound-key-issuer.ts`               | `TC-CRED-OUT-KEY-1 ~ KEY-5`                                           |
| L3 审计脱敏     | `apps/api/src/application/audit/audit-sink.ts`                                        | `TC-CRED-AUDIT-SAN-1 ~ SAN-3`                                         |
| L2 HTTP 表面    | `apps/api/src/interface/credentials/credential.controller.ts`                         | `TC-CRED-OUT-HTTP-1 ~ HTTP-7`                                         |

**契约依据**：[OpenAPI `createCredential` / `rotateCredential` / `revokeCredential` / `listCredentials`](../../contracts/openapi.yaml) · [密钥与配置 §4.4 / §4.5 / §5](../../security/secrets-config.md) · [认证与凭据 §6.4 / §6.5 / §8](../../security/auth-security.md) · [冲突裁决台账 C-69 / C-81](../../conflict-ledger.md)。

| 编号                     | 场景                                                             | 前置                       | 步骤                                                          | 断言（具体到字段与码值）                                                                                                                                                                                                                                                       | 层级 |
| ------------------------ | ---------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `TC-CRED-OUT-DOM-1`      | 生效状态                                                         | —                          | 对每个 `(status, expires_at)` 组合算生效态                    | `active` 且未到期 → `active`；`active` 但已过期 → `expired`（**惰性收敛**，不依赖后台作业）；`revoked` 恒为 `revoked`；无 `expires_at` 的 `active` 永不自动过期                                                                                                                | L4   |
| `TC-CRED-OUT-DOM-2`      | 可用动作                                                         | —                          | 算当前可用动作                                                | `active` → `["rotate", "revoke"]`；`expired` / `revoked` → `[]`                                                                                                                                                                                                                | L4   |
| `TC-CRED-OUT-DOM-3`      | 轮换迁移                                                         | —                          | 对各来源态求轮换迁移                                          | `active` 上轮换 `allowed = true`、`target_status = "revoked"`（**立即作废**，SC-22）；已过期 / 已吊销 → `allowed = false`                                                                                                                                                      | L4   |
| `TC-CRED-OUT-DOM-4`      | 吊销迁移                                                         | —                          | 对各来源态求吊销迁移                                          | `active` 上吊销 → `allowed = true`、`target_status = "revoked"`；已吊销再吊销 → `idempotent = true`；已过期再吊销 → 幂等 no-op                                                                                                                                                 | L4   |
| `TC-CRED-OUT-DOM-5`      | 非法迁移自解释                                                   | —                          | 对非法来源态求迁移                                            | 结果带 `current_status` / `attempted_action` / `allowed_actions`，调用方不必再查文档                                                                                                                                                                                           | L4   |
| `TC-CRED-OUT-DOM-6`      | 过期判定边界                                                     | —                          | `expires_at` 恰等于当前时刻 / 非法日期串                      | 边界**含在过期侧**（等于当前时刻即已过期）；非法日期串按**已过期**处理（fail-closed：宁可不许用，不误放行）                                                                                                                                                                    | L4   |
| `TC-CRED-OUT-DOM-7`      | `secret_ref` 语法                                                | —                          | 解析各种 `secret_ref`                                         | 三段式 `secret://<scope>/<id>/<name>` 合法；`name` 段**含 `/` 的四段式非法**（平台自己生成的引用也不得是四段式）；作用域闭集 5 个取值、**不含** `instance`（SC-09）；语法非法 → `null`（**不抛异常**，调用方按入参非法报 `10001` 而不是 `50007`）                              | L4   |
| `TC-CRED-OUT-APP-1`      | 自持模式创建                                                     | —                          | 创建出向凭证（不传 `secret_ref`）                             | 签发 `key`（明文**仅本次**返回）；落库行含 `ciphertext` + `kek_id`；`secret_ref` 指向本凭证 ID 且**过自己的语法校验**；审计 `credential.create` 的 `detail` 含 `credential_type` / `direction` / `key_prefix`，**不含**明文                                                    | L3   |
| `TC-CRED-OUT-APP-2`      | 托管模式创建                                                     | —                          | 创建出向凭证（传 `secret_ref`）                               | **不签发密钥**（签发器调用次数为 0）；`ciphertext` 与 `kek_id` 均为 `null`；`secret_ref` 原样落库；响应**无** `key`；`key_prefix` 形如 `sk_ref_<4hex>` 且**不含** `secret_ref` 里的密钥名（SC-27）                                                                             | L3   |
| `TC-CRED-OUT-APP-3`      | 入参校验不落库                                                   | —                          | 传 `direction=inbound` / `type=bootstrap` / 非法 `secret_ref` | 一律 `10001 INVALID_PARAM`，`details.field` 指明是哪个字段（`direction` / `type` / `secret_ref`）；**不落库、不写审计**                                                                                                                                                        | L3   |
| `TC-CRED-OUT-APP-4`      | 轮换                                                             | 存在 active 凭证           | 轮换出向凭证                                                  | 新凭证 `status='active'`、`rotated_from` 指向旧凭证；旧凭证 `status='revoked'`；`grace_until` **恒为空**（出向无双活窗口，SC-22）；审计 `credential.rotate` 的 `detail` 含 `rotated_from`；凭证不存在 → `10004`                                                                | L3   |
| `TC-CRED-OUT-APP-5`      | 非法轮换                                                         | 已吊销 / 已过期 / 托管形态 | 轮换出向凭证                                                  | 已吊销 → `20003 CREDENTIAL_INVALID`（`details.current_status` / `details.direction`）；已过期 → `20004 CREDENTIAL_EXPIRED`；托管形态 → `20003`（`reason = secret_managed_credential_rotation_not_supported`，**不签发新密钥、不落库、不写审计**）                              | L3   |
| `TC-CRED-OUT-APP-6`      | 吊销与幂等                                                       | 凭证存在 / 已吊销          | 吊销出向凭证 / 再次吊销                                       | 首次 → `changed = true`、`status='revoked'`、审计 `credential.revoke`；再次 → `changed = false`、**不写库、不写审计**（I-19）；凭证不存在 → `10004`                                                                                                                            | L3   |
| ~~`TC-CRED-OUT-APP-7`~~  | ~~列表~~ **已废弃** → 替代编号 **`TC-CRED-DIR-APP-1`**           | —                          | —                                                             | **原用例已废弃**：出向凭证**不再有独立的列表用例**。凭证列表改为**跨方向合并**（C-82 的同源读模型），由门面层 `ListCredentialsUseCase` 统一承担，见 `TC-CRED-DIR-APP-1`。废弃理由：两个方向各做一遍列表必然漂移（排序、分页、脱敏口径三处都要改）。**编号保留不改**（CT-18）。 | —    |
| `TC-CRED-OUT-REPO-1`     | 租户隔离与 SQL 纪律                                              | —                          | 检查全部 SQL                                                  | 每条 `SELECT` / `UPDATE` **必须**带 `tenant_id = $n` 条件；`INSERT` 的列清单含 `tenant_id` 且取值来自请求上下文；**禁止** `SELECT *`（ES-54 / ES-56）                                                                                                                          | L4   |
| `TC-CRED-OUT-REPO-2`     | `findById`                                                       | 存在凭证                   | 按 `(tenant_id, agent_id, id)` 查询                           | 命中返回该行；**不命中返回 `null`**（不得当成异常）；列清单为显式枚举，**不得** `SELECT *`                                                                                                                                                                                     | L4   |
| ~~`TC-CRED-OUT-REPO-3`~~ | ~~`listByAgent`~~ **已废弃** → 替代编号 **`TC-CRED-DIR-REPO-2`** | —                          | —                                                             | **原用例已废弃**：出向仓储**不再提供** `listByAgent`（端口方法已删除）。跨方向列表改由凭证目录（`UNION ALL` 读模型）承担，见 `TC-CRED-DIR-REPO-2`。废弃理由：分页/排序/脱敏口径若在两个方向各实现一遍必然漂移。**编号保留不改**（CT-18）。                                     | —    |
| `TC-CRED-OUT-REPO-4`     | `insert`                                                         | —                          | 插入一行出向凭证                                              | 写入 `created_by = ctx.subject`；**不写**明文列（DDL 无明文列，SC-17）                                                                                                                                                                                                         | L4   |
| `TC-CRED-OUT-REPO-5`     | `rotate` 原子性                                                  | 旧凭证 active              | 轮换                                                          | **一个事务**内：先 `UPDATE … SET status='revoked', revoked_at=now() WHERE … AND status='active'`（乐观锁），影响 1 行才 `INSERT` 新凭证；影响 0 行 → **不插入**、返回 `false`                                                                                                  | L4   |
| `TC-CRED-OUT-REPO-6`     | `revoke` 乐观锁                                                  | 凭证 active                | 吊销                                                          | `UPDATE … WHERE tenant_id=$1 AND agent_id=$2 AND id=$3 AND status='active'`；影响 1 行 → `true`，影响 0 行 → `false`（**不得**当成成功）                                                                                                                                       | L4   |
| `TC-CRED-OUT-KMS-1`      | 本地信封往返                                                     | 有主密钥文件               | `seal` 后 `open`                                              | 还原出原明文；AAD 参与认证                                                                                                                                                                                                                                                     | L4   |
| `TC-CRED-OUT-KMS-2`      | 随机性                                                           | —                          | 同一明文 `seal` 两次                                          | 两次 `ciphertext` **不相同**（DEK 与 nonce 每次都新生成）                                                                                                                                                                                                                      | L4   |
| `TC-CRED-OUT-KMS-3`      | AAD 绑定                                                         | —                          | 用不同 AAD `open`                                             | 认证标签不匹配 → `50001 INTERNAL_ERROR`（**不是** `50007`：这是完整性问题，重试无意义）                                                                                                                                                                                        | L4   |
| `TC-CRED-OUT-KMS-4`      | 篡改检测                                                         | —                          | 改一个密文字节后 `open`                                       | → `50001`；不得返回明文                                                                                                                                                                                                                                                        | L4   |
| `TC-CRED-OUT-KMS-5`      | KEK 不可用                                                       | 主密钥文件缺失             | `seal` / `open`                                               | → `50007 SECRET_UNAVAILABLE`（503，`retryable = true`）；**不得**降级为"用内存里的旧 KEK 硬解"（SC-15）                                                                                                                                                                        | L4   |
| `TC-CRED-OUT-KMS-6`      | 密钥材料长度                                                     | 主密钥文件长度不对         | `seal`                                                        | → `50007`；错误信息**不含**密钥材料                                                                                                                                                                                                                                            | L4   |
| `TC-CRED-OUT-KMS-7`      | base64 主密钥                                                    | 主密钥为 base64            | `seal` → `open`                                               | 正常往返（hex 与 base64 两种写法都接受）                                                                                                                                                                                                                                       | L4   |
| `TC-CRED-OUT-KMS-8`      | 密钥不落日志                                                     | —                          | 触发各类失败                                                  | 错误消息与异常文本里**不含**密钥材料；`local` 提供方**每次操作都重新读**主密钥文件（文件被换掉后行为立刻跟着变）                                                                                                                                                               | L4   |
| `TC-CRED-OUT-VAULT-1`    | 明文不出进程                                                     | —                          | `seal`                                                        | 发给 Vault Transit 的**只有 DEK**（base64），**不是**业务明文；落库密文里不含业务明文                                                                                                                                                                                          | L4   |
| `TC-CRED-OUT-VAULT-2`    | 往返                                                             | —                          | `seal` → `open`                                               | 还原出原明文（Vault 存住 DEK 再送回来）                                                                                                                                                                                                                                        | L4   |
| `TC-CRED-OUT-VAULT-3`    | AAD 绑定                                                         | —                          | 用不同 AAD `open`                                             | → `50001`（完整性问题，不是密钥服务不可用）                                                                                                                                                                                                                                    | L4   |
| `TC-CRED-OUT-VAULT-4`    | 密钥服务不可用                                                   | —                          | 网络异常 / 5xx / 响应体形状不对                               | 一律 → `50007 SECRET_UNAVAILABLE`；**不降级、不硬解**（SC-15）；错误信息里不含密钥材料                                                                                                                                                                                         | L4   |
| `TC-CRED-OUT-VAULT-5`    | 认证                                                             | —                          | `token` / `approle` 两种方式各调一次                          | `token` → 请求带 `X-Vault-Token`；`approle` → **先**登录换 token 再调 Transit；登录失败 → `50007`                                                                                                                                                                              | L4   |
| `TC-CRED-OUT-VAULT-6`    | 封装格式                                                         | —                          | 改版本号 / 截断密文后 `open`                                  | → `50001`；`local` 与 `vault` 的封装格式**字节级同构**（生产换 KEK 时本地跑出来的密文仍可解）                                                                                                                                                                                  | L4   |
| `TC-CRED-OUT-KEY-1`      | 出向密钥格式                                                     | —                          | 签发一把密钥                                                  | `key` 形如 `<前缀>_<4 位十六进制>_<32 位十六进制>`；`key_prefix` 是**前两段**；前缀来自 `AUTH_OUTBOUND_KEY_PREFIX`                                                                                                                                                             | L4   |
| `TC-CRED-OUT-KEY-2`      | 前缀段与随机段的关系                                             | —                          | 签发多把密钥                                                  | `key_prefix` 恒等于 `key` 去掉最后一段；前缀段**不参与任何反查**（真正的强度来自 32 位随机段 = 128 bit）                                                                                                                                                                       | L4   |
| `TC-CRED-OUT-KEY-3`      | 随机性                                                           | —                          | 签发多把密钥                                                  | 随机段互不相同；不得出现可预测的时间种子                                                                                                                                                                                                                                       | L4   |
| `TC-CRED-OUT-KEY-4`      | 前缀归一                                                         | —                          | 前缀配置为 `sk_` / `sk` / `sk__`                              | 末尾下划线被去掉，**不得**拼出 `sk__ab12` 这种双下划线                                                                                                                                                                                                                         | L4   |
| `TC-CRED-OUT-KEY-5`      | 空前缀兜底                                                       | —                          | 前缀配置为空串                                                | `key` 退化为 `<4hex>_<32hex>`，**不产生前导下划线**                                                                                                                                                                                                                            | L4   |
| `TC-CRED-AUDIT-SAN-1`    | 敏感字段整体删除                                                 | —                          | 写入含敏感键的 `detail`                                       | `key` / `key_hash` / `key_lookup` / `plaintext` / `secret` / `secret_ref` / `ciphertext` / `token` / `password` 及其**嵌套**位置的值**整体删除**（不保留原键）                                                                                                                 | L3   |
| `TC-CRED-AUDIT-SAN-2`    | `key_prefix` 是允许的                                            | —                          | 写入 `detail.key_prefix`                                      | **保留**——A-14 与 audit-events §6 明确允许写进 `credential.*` 详情；剥离它会让审计详情变成空对象（C-81）                                                                                                                                                                       | L3   |
| `TC-CRED-AUDIT-SAN-3`    | 只放行精确的 `key_prefix`                                        | —                          | 写入 `api_key` / `my_key` / `key_hash_prefix` 等              | 放行名单**按精确键名**匹配：只有 `key_prefix` 放行，其余含 `key` 的键名一律剥离                                                                                                                                                                                                | L3   |
| `TC-CRED-OUT-HTTP-1`     | 列表端点                                                         | —                          | `GET .../credentials?page=1&page_size=20`                     | **HTTP 200** + 包络 **6 键**（C-18）；`data` 含 `items` / `page` / `page_size` / `total` / `has_next`；`items` 里**无** `key` / `ciphertext` / `secret_ref`                                                                                                                    | L2   |
| `TC-CRED-OUT-HTTP-2`     | 创建端点                                                         | —                          | `POST .../credentials`                                        | **HTTP 201** + `data` 为 `Credential`（字段名是 **`id`** 不是 `credential_id`）+ **一次** `key`；托管形态（带 `secret_ref`）**无** `key`                                                                                                                                       | L2   |
| `TC-CRED-OUT-HTTP-3`     | 轮换端点                                                         | —                          | `POST .../credentials/{cred_id}/rotate`                       | **HTTP 200**；`data.key` 为新明文；`data.grace_until` **不存在**（出向无窗口）                                                                                                                                                                                                 | L2   |
| `TC-CRED-OUT-HTTP-4`     | 吊销端点                                                         | —                          | `DELETE .../credentials/{cred_id}`                            | **HTTP 200**；`data` 为 `{credential_id, status, changed}`；重复吊销 → `changed = false` 且 **200**（**不是** 404 / 409）                                                                                                                                                      | L2   |
| `TC-CRED-OUT-HTTP-5`     | 授权                                                             | —                          | 以 `viewer` / `invoker` 调用四个端点                          | → **403** + `40004 ROLE_FORBIDDEN`，`details.required_action` 为对应的 `credential:*` 权限点；`project_owner` / `project_admin` → **200**                                                                                                                                      | L2   |
| `TC-CRED-OUT-HTTP-6`     | 错误映射                                                         | —                          | 凭证不存在 / 非法入参 / KMS 不可用                            | 分别 → **404** + `10004`、**400** + `10001`（`details.field` 透传）、**503** + `50007`；失败时 `data` 恒为 `null`                                                                                                                                                              | L2   |
| `TC-CRED-OUT-HTTP-7`     | 路径解析                                                         | —                          | 带 `project_id` / `agent_id` / `cred_id` 调用                 | 三个路径参数都被解析并透传到用例；`cred_id` 不合法格式 → `10001`；**不得**用 URL 里的 `agent_id` 反查租户（服务端一律以 `ctx.tenant_id` 为准）                                                                                                                                 | L2   |

> **规则 CT-38**：出向凭证的**明文可见点只有两处**——创建响应与轮换响应，且各只出现一次。
> 列表端点、审计详情、日志、指标标签、调用记录里**一律不得**出现明文或密文。
>
> **规则 CT-39**：出向轮换**必须**是"旧凭证作废 + 新凭证落库"的**单事务**操作；
> 旧凭证**立即**作废（无双活窗口，SC-22）。乐观锁未命中时**不得**插入新凭证，
> 也**不得**覆盖并发方的意图——必须重读后按真实态报错。
>
> **规则 CT-40**：审计详情的脱敏是**按精确键名放行**的——只有 `key_prefix` 一个白名单键，
> 其余任何含 `key` / `secret` / `ciphertext` / `token` 的键名一律剥离（C-81）。
> 白名单必须用**精确匹配**而不是"包含 `key_prefix`"——否则 `my_key_prefix` 这类键会被误放行。

### 11.5 入向凭证生命周期与跨方向统一门面契约测试（`TC-CRED-IN-*` / `TC-CRED-DIR-*` / `TC-CRED-HB-*` / `TC-KEY-ISS-1` / `TC-CRED-IN-HTTP-*`）

入向凭证（智能体 → 平台方向）是**切片 B2** 的落地：C-69 裁决"注册响应里的凭证是**入向** Agent Key，
出向凭证不走注册响应"之后，平台必须真的能"签发一把 Agent Key 并在轮换时给出双活窗口"。

**两个方向的差异是这一节的主线**，它不是"出向的镜像"：

| 维度                   | 入向（inbound）                                            | 出向（outbound）                    |
| ---------------------- | ---------------------------------------------------------- | ----------------------------------- |
| 平台存什么             | `key_hash`（argon2id）+ `key_lookup`（HMAC）+ `key_prefix` | `ciphertext` + `kek_id`（信封加密） |
| 平台有明文吗           | **永远没有**                                               | 有（但只在创建/轮换响应里返回一次） |
| 轮换旧凭证             | **双活窗口内仍然有效**                                     | **立即作废**                        |
| 轮换响应 `grace_until` | **有**                                                     | **恒不返回**                        |
| 轮换是否改寿命         | **继承**旧凭证 `expires_at`                                | 不适用                              |

四层实现与本节用例的对应：

| 层              | 实现位置                                                                            | 用例编号                      |
| --------------- | ----------------------------------------------------------------------------------- | ----------------------------- |
| L4 域（状态机） | `apps/api/src/domain/credentials/inbound-credential.ts`                             | `TC-CRED-IN-DOM-1 ~ DOM-7`    |
| L3 应用（用例） | `apps/api/src/application/credentials/inbound-credential.usecase.ts`                | `TC-CRED-IN-APP-1 ~ APP-7`    |
| L3 门面（分派） | `apps/api/src/application/credentials/credential.usecase.ts`                        | `TC-CRED-DIR-APP-1 ~ APP-5`   |
| L4 仓储         | `apps/api/src/infrastructure/credentials/postgres-inbound-credential.repository.ts` | `TC-CRED-IN-REPO-1 ~ REPO-6`  |
| L4 读模型       | `apps/api/src/infrastructure/credentials/postgres-credential-directory.ts`          | `TC-CRED-DIR-REPO-1 ~ REPO-3` |
| L4 心跳源       | `apps/api/src/infrastructure/credentials/postgres-agent-heartbeat-source.ts`        | `TC-CRED-HB-1 ~ HB-3`         |
| L4 密钥签发     | `apps/api/src/infrastructure/credentials/agent-key-issuer.ts`                       | `TC-KEY-ISS-1`                |
| L2 HTTP 表面    | `apps/api/src/interface/credentials/credential.controller.ts`                       | `TC-CRED-IN-HTTP-1 ~ HTTP-6`  |

**契约依据**：[OpenAPI `createCredential` / `rotateCredential` / `listCredentials`](../../contracts/openapi.yaml) · [密钥与配置 §4.3 / §4.4 / §5.1](../../security/secrets-config.md) · [认证与凭据 §5.3 / §6.5 / §8](../../security/auth-security.md) · [冲突裁决台账 C-69 / C-71 / C-82](../../conflict-ledger.md)。

**① 入向状态机与双活窗口计算（`TC-CRED-IN-DOM-*`，L4）**

| 编号               | 场景                 | 前置 | 步骤                               | 断言（具体到字段与码值）                                                                                                                                                                                                          | 层级 |
| ------------------ | -------------------- | ---- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-CRED-IN-DOM-1` | 生效状态             | —    | 对每个 `(status, expires_at)` 组合 | `active` 且未到期 → `active`；`active` 但已过 `expires_at` → `expired`（**惰性收敛**，不依赖后台作业）；`revoked` 恒为 `revoked`；无 `expires_at` 的 `active` **永不**自动过期                                                    | L4   |
| `TC-CRED-IN-DOM-2` | 可用动作             | —    | 算当前可用动作                     | `active` → `["rotate", "revoke"]`；`expired` / `revoked` → `[]`                                                                                                                                                                   | L4   |
| `TC-CRED-IN-DOM-3` | 轮换迁移             | —    | 对各来源态求轮换迁移               | `active` 上轮换 → `allowed = true`，且旧凭证**保持 `active`**（**与出向立即作废相反**）；已过期 / 已吊销 → `allowed = false`；轮换**永不幂等命中**（每次都产生一把新密钥）                                                        | L4   |
| `TC-CRED-IN-DOM-4` | 吊销迁移             | —    | 对各来源态求吊销迁移               | `active` 上吊销 → `allowed = true`、`target_status = "revoked"`（**立即**生效，不等双活窗口）；已吊销再吊销 → `idempotent = true`；已过期再吊销 → 幂等 no-op                                                                      | L4   |
| `TC-CRED-IN-DOM-5` | 非法迁移自解释       | —    | 对非法来源态求迁移                 | 结果带 `current_status` / `attempted_action` / `allowed_actions`，调用方不必再查文档                                                                                                                                              | L4   |
| `TC-CRED-IN-DOM-6` | 双活窗口计算         | —    | 算窗口长度                         | 窗口 = **倍数 × 心跳间隔**（默认 `2 × 30 = 60` 秒）；倍数由配置驱动（改成 3 就是 3 倍）；**没有活跃版本** → 窗口为 `0`（fail-closed）；倍数 `< 1` → **抛错**（配置错误必须显式失败，不许悄悄退化成 0）；心跳间隔非正数 → **抛错** | L4   |
| `TC-CRED-IN-DOM-7` | 窗口后的旧凭证有效期 | —    | 算旧凭证的新 `expires_at`          | 原本**没有**有效期 → 取窗口截止时刻；原本的有效期**早于**窗口截止 → 取更早的那个（**不得延长**旧凭证寿命）；原本的有效期**晚于**窗口截止 → 截到窗口截止（旧凭证不得活过窗口）；有效期**无法解析** → 按窗口截止处理（fail-closed） | L4   |

**② 入向应用用例（`TC-CRED-IN-APP-*`，L3）**

| 编号               | 场景           | 前置                 | 步骤                   | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                          | 层级 |
| ------------------ | -------------- | -------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-CRED-IN-APP-1` | 创建入向凭证   | —                    | 创建入向凭证           | 落库行**只含** `key_hash` / `key_lookup` / `key_prefix`，**不落明文**；响应带**一次**明文 `key`（AS-22）；审计 `credential.create` 的 `detail` **只含**允许键（`credential_type` / `direction` / `key_prefix`），**不含**明文与哈希（A-14）；调用方指定 `expires_at` → 按指定时刻落库                             | L3   |
| `TC-CRED-IN-APP-2` | 入参校验不落库 | —                    | 逐个传非法入参         | `type` 不是 `api_key` → `10001`，`details.field = "type"`（**只签发 `api_key`**，AS-27）；传 `secret_ref` → `10001`、`details.field = "secret_ref"`（SC-29）；传 `header` → `10001`、`details.field = "header"`；`direction` 不是 `inbound` → `10001`（纵深防御）；以上**一律不签发、不落库、不写审计**           | L3   |
| `TC-CRED-IN-APP-3` | 轮换与双活窗口 | 存在 active 入向凭证 | 轮换                   | 新凭证 `rotated_from` 指向旧凭证；旧凭证的 `expires_at` **缩短**到 `grace_until`（`status` 不变）；新凭证**继承**旧凭证的 `expires_at`（轮换既不延长也不缩短寿命，SC-31）；旧凭证原本**没有**有效期 → 新凭证也不设有效期；审计 `detail` 含 `rotated_from` 且**不含**明文；凭证不存在 → `10004` 且**不签发**新密钥 | L3   |
| `TC-CRED-IN-APP-4` | 非法轮换       | 已吊销 / 已过期      | 轮换                   | 已吊销 → `20003 CREDENTIAL_INVALID`，`details` 带 `current_status`；已过期 → `20004 CREDENTIAL_EXPIRED`                                                                                                                                                                                                           | L3   |
| `TC-CRED-IN-APP-5` | 吊销与幂等     | 凭证存在 / 已吊销    | 吊销 / 再次吊销        | 首次 → `changed = true`、审计 `credential.revoke`；再次 → `changed = false`、**不写库、不写审计**（I-19）；凭证不存在 → `10004`                                                                                                                                                                                   | L3   |
| `TC-CRED-IN-APP-6` | 心跳间隔与窗口 | —                    | 变更心跳来源 / 配置    | 窗口倍数取自配置（改成 3 就是 3 倍）；**没有活跃版本** → 窗口 `0`、旧凭证**立即**失效（fail-closed，SC-30）；旧凭证原本的有效期更早 → 取更早的那个                                                                                                                                                                | L3   |
| `TC-CRED-IN-APP-7` | 明文边界       | —                    | 检查对外视图与轮换响应 | 对外视图里**没有**明文 / `key_hash` / `key_lookup`；轮换响应里的 `key` 是**新**明文且**只出现一次**                                                                                                                                                                                                               | L3   |

**③ 跨方向统一门面（`TC-CRED-DIR-APP-*`，L3）**

凭证的**四个端点在 URL 上不带方向**（路径只有 `credentials`），方向由**请求体**（创建）或
**目录查询结果**（轮换 / 吊销）决定。门面的职责就是这次分派——它保证"两条实现路径不会各走各的"。

| 编号                | 场景           | 前置                 | 步骤                | 断言（具体到字段与码值）                                                                                                                                                                              | 层级 |
| ------------------- | -------------- | -------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-CRED-DIR-APP-1` | 统一列表       | 入向与出向各有凭证   | 列出全部凭证        | **跨方向合并**成一份；全局排序 `created_at DESC, id DESC`（**不是**各方向各排各的再拼）；分页元信息 `page` / `page_size` / `total` / `has_next` 与实际条数一致（C-17）；最后一页 → `has_next = false` | L3   |
| `TC-CRED-DIR-APP-2` | 创建按方向分派 | —                    | 按 `direction` 创建 | `direction = "inbound"` → **只**走入向用例（出向用例**不被调用**）；`direction = "outbound"` → **只**走出向用例；`direction` 非法 → `10001`、`details.field = "direction"`，**两个用例都不调用**      | L3   |
| `TC-CRED-DIR-APP-3` | 轮换按方向分派 | 两种方向的凭证各一把 | 轮换                | 目录查到**入向** → 走入向轮换用例（**有**双活窗口）；目录查到**出向** → 走出向轮换用例（**无**双活窗口）；凭证不存在 → `10004`，两个用例都不调用                                                      | L3   |
| `TC-CRED-DIR-APP-4` | 吊销按方向分派 | 两种方向的凭证各一把 | 吊销                | 目录查到**入向** → 走入向吊销用例；目录查到**出向** → 走出向吊销用例；凭证不存在 → `10004`，两个用例都不调用                                                                                          | L3   |
| `TC-CRED-DIR-APP-5` | 明文边界       | —                    | 检查列表结果        | 列表结果里**只有**展示字段，**没有**明文 / 密文 / 哈希 / `secret_ref`                                                                                                                                 | L3   |

**④ 入向仓储（`TC-CRED-IN-REPO-*`，L4）**

| 编号                | 场景                | 前置            | 步骤         | 断言（具体到字段与码值）                                                                                                                                                                                          | 层级 |
| ------------------- | ------------------- | --------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-CRED-IN-REPO-1` | 租户隔离与 SQL 纪律 | —               | 检查全部 SQL | 每条 `SELECT` / `UPDATE` **必须**带 `tenant_id = $n`；`INSERT` 的列清单含 `tenant_id` 且取值来自请求上下文；**禁止** `SELECT *`（ES-54 / ES-56）                                                                  | L4   |
| `TC-CRED-IN-REPO-2` | `findById`          | 存在凭证        | 按 ID 查询   | 命中行 → 只读投影，`NULL` 时间列归一为 `undefined`；**不命中返回 `null`**（不得当成异常）；查询**同时**按 `agent_id` 限定（凭证不能跨智能体取）                                                                   | L4   |
| `TC-CRED-IN-REPO-3` | `insert`            | —               | 插入一行     | 落 `key_hash` 与 `key_lookup`，**不落明文**（表里根本没有明文列，SC-17）；`created_by` 取自请求上下文的 `subject`                                                                                                 | L4   |
| `TC-CRED-IN-REPO-4` | `rotate` 的双活窗口 | 旧凭证 `active` | 轮换         | 旧凭证只**缩短 `expires_at`**，**不改** `status`（窗口内仍有效）；旧凭证的 `UPDATE` 带 `status='active'` 乐观锁条件；缩短与插入新凭证在**同一事务**里；乐观锁未命中（影响 0 行）→ 返回 `false` 且**不插入**新凭证 | L4   |
| `TC-CRED-IN-REPO-5` | `revoke` 乐观锁     | 凭证 `active`   | 吊销         | 影响 1 行 → `true`；影响 0 行 → `false`（幂等命中由**用例层**判定，不得当成成功）；`UPDATE` 带 `tenant_id` 与 `agent_id` 条件                                                                                     | L4   |
| `TC-CRED-IN-REPO-6` | 反查路径的租户例外  | —               | 检查全部 SQL | 仓储的**每条**查询都带 `tenant_id`——"按 `key_lookup` 反查"的例外只属于**认证链路的专用端口**，不得在业务仓储里开这个口子                                                                                          | L4   |

**⑤ 跨方向读模型（`TC-CRED-DIR-REPO-*`，L4）**

| 编号                 | 场景           | 前置           | 步骤          | 断言（具体到字段与码值）                                                                                                                                                              | 层级 |
| -------------------- | -------------- | -------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-CRED-DIR-REPO-1` | 跨方向合并     | 两张表各有凭证 | 查单条 / 列表 | **一条**查询同时覆盖两张表（`UNION ALL`）；命中行 → 返回带 `direction` 的视图，`NULL` 时间列归一为 `undefined`；查不到 → `null`                                                       | L4   |
| `TC-CRED-DIR-REPO-2` | 全局排序与分页 | 凭证数 > 一页  | 分页列出      | `COUNT(*)` 与分页查询覆盖**同一份 UNION**，且在**同一事务**里；`LIMIT` / `OFFSET` 与 `page` / `page_size` 对得上（第 3 页、每页 20 → `OFFSET 40`）；每条查询都带 `tenant_id`（ES-56） | L4   |
| `TC-CRED-DIR-REPO-3` | 读模型即白名单 | —              | 检查 SQL 文本 | SQL 里**不出现**任何密钥材料列（`key_hash` / `key_lookup` / `ciphertext` / `kek_id` / 明文）——白名单靠**投影列**保证，不靠调用方自觉                                                  | L4   |

**⑥ 心跳来源（`TC-CRED-HB-*`，L4）**

| 编号           | 场景         | 前置       | 步骤       | 断言（具体到字段与码值）                                                                                                                              | 层级 |
| -------------- | ------------ | ---------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-CRED-HB-1` | 取值         | 有活跃版本 | 取心跳间隔 | 从**当前活跃版本**的 Manifest `health.heartbeat_interval_sec` 取（真源，C-49）；取不到行（没有活跃版本）→ `null`；Manifest 里该字段为 `NULL` → `null` | L4   |
| `TC-CRED-HB-2` | 非法值不硬解 | —          | 喂非法值   | 值不是合法整数 → `null`；值是非正整数 → `null`。**fail-closed**：窗口退化为 `0`，而不是崩掉轮换                                                       | L4   |
| `TC-CRED-HB-3` | SQL 纪律     | —          | 检查 SQL   | 查询带 `tenant_id` 条件（ES-56），且走的是 `agents` → `agent_versions` 的关联                                                                         | L4   |

**⑦ 密钥签发（`TC-KEY-ISS-1`，L4）**

| 编号           | 场景         | 前置         | 步骤     | 断言（具体到字段与码值）                                                                                                                                                       | 层级 |
| -------------- | ------------ | ------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `TC-KEY-ISS-1` | 显式到期时刻 | 合法构造参数 | 签发三组 | 显式给出 `expires_at` → **原样采用**，不受 `ttlSeconds` 影响；`expires_at = null` → **永不过期**（结果为 `undefined`）；`expires_at` 缺省 → 仍按 `ttlSeconds` 推导（向后兼容） | L4   |

**⑧ HTTP 表面（`TC-CRED-IN-HTTP-*`，L2）**

| 编号                | 场景                    | 前置                  | 步骤                        | 断言（具体到字段与码值）                                                                                                                                                                            | 层级 |
| ------------------- | ----------------------- | --------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-CRED-IN-HTTP-1` | 入向创建                | —                     | `POST .../credentials`      | `direction = "inbound"` → **HTTP 201**，`data` 里带**一次**明文 `key`；入向响应**不**含 `ciphertext` / `secret_ref` / `key_hash` 等材料；入向类型非法 → **400** + `10001`，`details.field = "type"` | L2   |
| `TC-CRED-IN-HTTP-2` | 入向轮换的双活窗口      | 入向 / 出向凭证各一把 | `POST .../{cred_id}/rotate` | 入向轮换响应**带** `grace_until`（AS-21）；出向轮换响应**没有** `grace_until`（SC-22）——**同一端点、两种响应形状**                                                                                  | L2   |
| `TC-CRED-IN-HTTP-3` | 入向吊销                | 入向凭证              | `DELETE .../{cred_id}`      | **HTTP 200**，`data.changed = true`                                                                                                                                                                 | L2   |
| `TC-CRED-IN-HTTP-4` | 跨方向列表              | 入向与出向凭证各一把  | `GET .../credentials`       | 列表**同时**包含入向与出向凭证，每条都带 `direction`                                                                                                                                                | L2   |
| `TC-CRED-IN-HTTP-5` | 授权对两个方向一致      | —                     | 以 `developer` 创建入向凭证 | → **403** + `40004 ROLE_FORBIDDEN`，`details.required_action = "credential:create"`（**不是** `credential:write`）                                                                                  | L2   |
| `TC-CRED-IN-HTTP-6` | 失败时 `data` 恒为 null | —                     | 让轮换失败                  | 包络里 `data = null`，`details` 只带允许字段                                                                                                                                                        | L2   |

> **规则 CT-41**：**双活窗口只对入向凭证存在**。轮换端点按凭证的**方向**给出不同的响应形状：
> 入向 → 响应带 `grace_until`；出向 → 响应**恒不带** `grace_until`，旧密文**立即作废**（SC-22）。
> 任何"出向也有宽限期"的实现都是把"平台自己持密钥"当成了"智能体持密钥"——直接删掉。
>
> **规则 CT-42**：双活窗口的输入取不到时（没有活跃版本、Manifest 字段缺失或非法），窗口一律**退化为 `0`**——
> 旧凭证**立即**失效。**绝不**给一个"状态不明"的智能体留活路（SC-30 / AS-28）。
> 但**配置错误**（倍数 `< 1`、心跳间隔非正数）必须**显式抛错**，不许悄悄退化成 `0`——
> 配置错了就该让进程起不来，而不是让所有凭证的窗口莫名变成 0。
>
> **规则 CT-43**：入向轮换**不得**改变凭证寿命——新凭证**继承**旧凭证的 `expires_at`（SC-31）。
> 否则"轮换一次续命一年"会成为绕过 TTL 的后门。
>
> **规则 CT-44**：凭证列表是**跨方向合并**的**一条**读模型（`UNION ALL`），排序与分页是**全局**的。
> 不得在两个方向各实现一遍列表再拼接——排序口径、分页口径、脱敏口径三处必然漂移。
> 同理，跨方向的读写**必须**经由门面层按方向分派，不得在接口层直接拼两条实现路径。

**⑨ 密钥材料派生（`TC-KEY-MAT-*`，L4）**

`key-material.ts` 是**入向密钥材料的唯一实现**——智能体级 Agent Key 与租户级 bootstrap key
共用它（CT-45）。共用带来的是"漂移是静默的"风险，所以这一层的契约必须被**直接断言**，
而不是靠签发器用例间接覆盖。

这一层同时回答一个**工程问题**：**测试跑得快**与**生产强度不打折**怎么同时成立。
答案是把两边的成本**分开**，并且**两侧都留断言**：

| 编号           | 场景                       | 前置 | 步骤               | 断言（具体到字段与码值）                                                                                                                         | 层级 |
| -------------- | -------------------------- | ---- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `TC-KEY-MAT-1` | **生产成本不回退**         | —    | 派生一次           | `key_hash` 以 `$argon2id$v=19$m=65536,t=3,p=1$` 开头——**argon2id + OWASP 成本参数**（`m=65536 KiB, t=3, p=1`）；生产参数被调小 → 这条立刻红      | L4   |
| `TC-KEY-MAT-2` | 盐随机                     | —    | 同一把密钥派生两次 | 两次 `key_hash` **不同**（随机盐，因此哈希**不可反查**）；两次 `key_lookup` **相同**（确定性，可反查）                                           | L4   |
| `TC-KEY-MAT-3` | 反查列是 HMAC              | —    | 派生一次           | `key_lookup` == `HMAC-SHA256(pepper, 明文)` 的十六进制；换 pepper → `key_lookup` 变（pepper 参与反查）                                           | L4   |
| `TC-KEY-MAT-4` | 校验成败                   | —    | 三组输入           | 明文对 → 通过；明文错 → 拒绝；**pepper 错 → 拒绝**（pepper 丢失等于全部已签发凭证作废，这是设计而非缺陷）                                        | L4   |
| `TC-KEY-MAT-5` | **测试夹具与生产校验兼容** | —    | 用便宜参数造夹具   | 生产 `verifyKeyMaterial` **能**验过便宜夹具的哈希——argon2 的成本参数写在**哈希串里**，校验方按串里的参数走；因此认证语义测试可以用便宜参数跑得快 | L4   |
| `TC-KEY-MAT-6` | 明文格式                   | —    | 生成两把           | 形如 `<prefix>_<4 hex>_<32 hex>`；展示前缀是密钥的**前缀**；前缀末尾多余的下划线被去掉（不拼出 `ak__ab12`）                                      | L4   |

> **规则 CT-64**：**测试成本与生产成本必须分离，而且两侧都要有断言。**
> 认证语义测试守的是**分流表与失败原因码**，不是密钥学强度——这类测试**必须**用
> **便宜参数**的 argon2 夹具（`apps/api/test/support/argon2-fixture.ts`）。
> 否则生产强度的一次哈希（`m=64 MiB`）会让用例在**满载机器**上越过 jest 默认的 5s 门槛，
> 变成与被测行为无关的红（本轮实测就撞上过一次，见 VERIFICATION §17.17.4 D10）。
>
> 但**便宜不等于可以偷懒**：生产参数（`ARGON2_OPTIONS`）必须被 `TC-KEY-MAT-1` 断言**锁住**，
> 且生产校验路径必须能验过便宜夹具（`TC-KEY-MAT-5`）。两条合起来才是
> 「测试跑得快」与「生产强度不打折」互不干扰。
>
> **禁止**为了让门禁变绿而调小生产参数——那是把安全强度换成一个绿色对勾。

### 11.6 自举凭证（bootstrap key）发放契约测试（`TC-BOOT-*`）

自举凭证是**切片 C** 的落地。它回答一个具体问题：**租户里一个智能体都还没有的时候，
第一把钥匙从哪来？**

C-69 之后平台的入向凭证分两种：智能体级的 Agent Key（`scope='agent'`）与租户级的
bootstrap key（`scope='tenant'`）。bootstrap key 的**授权面是整个租户**的注册 / 校验端点，
它解决的是"鸡生蛋"——没有已注册的智能体，就拿不到 Agent Key。

**它不是"入向凭证"的变体**，五条性质各不相同，且每条都与入向凭证**相反或缺失**：

| 维度     | 自举凭证（bootstrap）                                    | 入向 Agent Key                              |
| -------- | -------------------------------------------------------- | ------------------------------------------- |
| 作用域   | **租户**（`scope='tenant'`，`agent_id` 为空，AS-29）     | 智能体（`scope='agent'`）                   |
| 有效期   | **服务端定死**（`AUTH_BOOTSTRAP_KEY_TTL_SEC`，默认 24h） | 由签发方指定，可永不过期                    |
| 双活窗口 | **没有**（AS-31）                                        | 有（`倍数 × 心跳间隔`，AS-21）              |
| 吊销     | **立即生效**，**不**级联到已签发的 Agent Key（AS-32）    | 立即生效；轮换旧凭证走双活窗口              |
| 幂等语义 | **不提供**（AI-23）                                      | 提供（`manifest_hash` / `Idempotency-Key`） |
| 签发权限 | **只给 `project_owner`**（RP-14）                        | `developer` 即可                            |

四层实现与本节用例的对应：

| 层              | 实现位置                                                                              | 用例编号                  |
| --------------- | ------------------------------------------------------------------------------------- | ------------------------- |
| L4 域（规则）   | `apps/api/src/domain/credentials/bootstrap-credential.ts`                             | `TC-BOOT-DOM-1 ~ DOM-4`   |
| L3 应用（用例） | `apps/api/src/application/credentials/bootstrap-credential.usecase.ts`                | `TC-BOOT-APP-1 ~ APP-6`   |
| L4 密钥签发     | `apps/api/src/infrastructure/credentials/bootstrap-key-issuer.ts`                     | `TC-BOOT-ISS-1 ~ ISS-4`   |
| L4 仓储         | `apps/api/src/infrastructure/credentials/postgres-bootstrap-credential.repository.ts` | `TC-BOOT-REPO-1 ~ REPO-5` |
| L2 HTTP 表面    | `apps/api/src/interface/credentials/bootstrap-credential.controller.ts`               | `TC-BOOT-HTTP-1 ~ HTTP-5` |

**契约依据**：[OpenAPI `createBootstrapCredential` / `listBootstrapCredentials` / `revokeBootstrapCredential`](../../contracts/openapi.yaml) · [认证与凭据 §5.4 / §5.4.1](../../security/auth-security.md) · [角色与权限 §2.3 / RP-14](../../security/roles-permissions.md) · [审计事件 §6 / A-40](../../platform/audit-events.md) · [威胁模型 R-13 / ASF-16](../../security/threat-model.md) · [冲突裁决台账 C-69 / C-71 / C-82 / C-83](../../conflict-ledger.md)。

**① 领域规则（`TC-BOOT-DOM-*`，L4）**

| 编号            | 场景               | 前置 | 步骤                 | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                               | 层级 |
| --------------- | ------------------ | ---- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-BOOT-DOM-1` | 作用域与类型       | —    | 读常量               | `BOOTSTRAP_CREDENTIAL_TYPE` 恒为 `"bootstrap"`；`BOOTSTRAP_CREDENTIAL_SCOPE` 恒为 `"tenant"`——二者是**常量**，不是可配置项                                                                                                                                                                                             | L4   |
| `TC-BOOT-DOM-2` | 有效期由服务端定死 | —    | 逐个传 `expires_at`  | 不给 → `now + AUTH_BOOTSTRAP_KEY_TTL_SEC`；给的**更早** → **采用调用方的值**；给的**更晚** → 拒绝，`reason = "exceeds_max_ttl"`；**恰好等于上限** → **允许**（边界是"不得超过"）；非法时间戳 → `reason = "invalid_timestamp"`；上限本身 `≤ 0` → **抛错**（配置错误必须显式失败）；带时区偏移的输入 → 归一化成 ISO 8601 | L4   |
| `TC-BOOT-DOM-3` | 生效状态惰性判定   | —    | 对各状态组合求生效态 | `active` 且未到期 → `active`；`active` 但已过 `expires_at` → `expired`（**惰性收敛**，不依赖后台作业）；`expires_at` **解析失败** → `expired`（fail-closed）；`revoked` 恒为 `revoked`（不因到期被改写）                                                                                                               | L4   |
| `TC-BOOT-DOM-4` | 吊销迁移           | —    | 对各来源态求吊销迁移 | `active` → `idempotent = false`、`target_status = "revoked"`（**立即**生效，无双活窗口）；已吊销 → `idempotent = true`、`current_status = "revoked"`；已过期 → `idempotent = true`、**状态保持 `expired`**（不被改写成 `revoked`）                                                                                     | L4   |

**② 应用用例（`TC-BOOT-APP-*`，L3）**

| 编号            | 场景         | 前置                       | 步骤                | 断言（具体到字段与码值）                                                                                                                                                                                                                                                             | 层级 |
| --------------- | ------------ | -------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `TC-BOOT-APP-1` | 签发         | —                          | 签发一把            | 落库行 `type = "bootstrap"`、`scope = "tenant"`、`status = "active"`，**没有 `agent_id`**（AS-29）；落库**只含** `key_hash` / `key_lookup` / `key_prefix`，**不落明文**（AS-14）；响应带**一次**明文 `key`（AS-22）；有效期 = 签发时刻 + TTL；对外视图里**没有**明文 / 哈希 / 反查值 | L3   |
| `TC-BOOT-APP-2` | 有效期判定   | —                          | 逐个传 `expires_at` | 更晚 → `10001 INVALID_PARAM`，`details` 带 `field = "expires_at"`、`reason = "exceeds_max_ttl"`，且**不签发、不落库、不写审计**；非法时间戳 → `reason = "invalid_timestamp"`，同样**不签发**；更早 → **采用调用方的值**                                                              | L3   |
| `TC-BOOT-APP-3` | 审计         | —                          | 签发 + 吊销         | 动作**复用** `credential.create` / `credential.revoke`（A-40，**不新增动作**）；`detail` **只含**允许键 `credential_type` / `direction` / `key_prefix`，其中 `credential_type = "bootstrap"`、`direction = "inbound"`；`detail` **不含**明文（A-14 / A-39）                          | L3   |
| `TC-BOOT-APP-4` | 列表         | —                          | 分页列出            | 返回 `page` / `page_size` / `total` / `has_next`；`has_next` 按 `(page-1)*page_size + items.length < total` 计算，最后一页 → `false`（C-17）；列表项**不含**明文 / 哈希 / 反查值                                                                                                     | L3   |
| `TC-BOOT-APP-5` | 吊销         | 凭证存在 / 已吊销 / 已过期 | 吊销                | 首次 → `changed = true`、审计 `credential.revoke`；再次 → `changed = false`、**不写库、不写审计**（I-19）；已过期 → `changed = false` 且状态**保持 `expired`**；凭证不存在 → `10004`；吊销**只**作用在自举凭证本身，**不**连带吊销已签发的 Agent Key（AS-32）                        | L3   |
| `TC-BOOT-APP-6` | 幂等语义缺席 | —                          | 连续签发两次        | 签发器被调用 **2** 次，落库 **2** 行，凭证 ID **各不相同**——**没有**幂等短路（AI-23）。重复调用得到的是**另一把** key，调用方必须立刻持久化明文                                                                                                                                      | L3   |

**③ 密钥签发（`TC-BOOT-ISS-*`，L4）**

| 编号            | 场景                 | 前置     | 步骤     | 断言（具体到字段与码值）                                                                                                                                                                                               | 层级 |
| --------------- | -------------------- | -------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-BOOT-ISS-1` | 明文格式             | 合法构造 | 签发一把 | 明文匹配 `<prefix>_<4 hex>_<32 hex>`；`key_prefix` = `<prefix>_<4 hex>`；`key` 以 `key_prefix` + `_` 开头；`credential_id` 匹配 `cred_` + ULID26；两次签发的明文与哈希**都不同**（随机段有熵）                         | L4   |
| `TC-BOOT-ISS-2` | 两列各司其职         | 合法构造 | 签发一把 | `key_hash` 以 `$argon2id$` 开头；`key_lookup` 恰等于 `HMAC-SHA256(pepper, key)`（确定性、可反查）；两者**不相等**；argon2id 的输入材料是 `pepper ‖ key`（**不含** pepper 自身时校验失败，pepper 不入库，C-71 / AS-14） | L4   |
| `TC-BOOT-ISS-3` | 有效期不由签发器决定 | 合法构造 | 签发一把 | 请求里给的 `expires_at` **原样回传**——签发器**不参与**有效期决策（决策在用例层，AS-30）                                                                                                                                | L4   |
| `TC-BOOT-ISS-4` | 明文边界             | 合法构造 | 签发一把 | 返回对象里的 `key` 是**唯一**一处明文；`key_hash` / `key_lookup` 都**不含**明文；把 `key` 置空后整个返回对象**不再出现**明文                                                                                           | L4   |

> **规则 CT-45**：自举凭证的**密钥材料派生必须与 Agent Key 共用同一份实现**
> （`apps/api/src/infrastructure/credentials/key-material.ts`）。这一层漂移是**静默**的——
> 只改了一侧的 pepper 拼接方式，另一侧**编译照过**却再也校验不了对方的凭证。
> 任何"再写一份 argon2id + HMAC"的做法都必须被拒绝。

**④ 仓储（`TC-BOOT-REPO-*`，L4）**

| 编号             | 场景                | 前置          | 步骤         | 断言（具体到字段与码值）                                                                                                                                                                                                                       | 层级 |
| ---------------- | ------------------- | ------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-BOOT-REPO-1` | 租户隔离与 SQL 纪律 | —             | 检查全部 SQL | 每条 `SELECT` / `UPDATE` **必须**带 `tenant_id = $n`（ES-56）；**禁止** `SELECT *`（ES-54）；仓储查询**不走**反查例外路径（`app.key_lookup` 只属于认证链路的专用端口）                                                                         | L4   |
| `TC-BOOT-REPO-2` | `findById`          | 有凭证        | 按 ID 查询   | 命中 → 只读投影，`NULL` 时间列归一为 `undefined`；查询**同时**限定 `type = 'bootstrap'` 与 `scope = 'tenant'`（不误取智能体级凭证）；查不到 → `null`（不得当成异常）                                                                           | L4   |
| `TC-BOOT-REPO-3` | `insert`            | —             | 插入一行     | 落 `key_hash` 与 `key_lookup`，**不落明文**（表里根本没有明文列）；`agent_id` 写 **NULL**（DDL CHECK 要求 bootstrap 的 `agent_id` 为空）；`type` / `scope` 写死为 `'bootstrap'` / `'tenant'`；`created_by` 取自请求上下文的 `subject`（ES-56） | L4   |
| `TC-BOOT-REPO-4` | `list`              | 凭证数 > 一页 | 分页列出     | 按**租户**列出（**不带** `project_id` 条件——作用面是租户，AS-29）；分页按 offset 换算（第 3 页 / 每页 20 → `LIMIT 20 OFFSET 40`，C-17）；SQL **只 SELECT 展示字段**——`key_hash` / `key_lookup` **不出现在 SQL 里**                             | L4   |
| `TC-BOOT-REPO-5` | `revoke`            | 凭证 active   | 吊销         | 直接置 `status = 'revoked'`（**不等双活窗口**——bootstrap 没有双活窗口，AS-31），`WHERE` 带 `status = 'active'` 乐观锁；影响 1 行 → `true`；影响 0 行 → `false`（幂等命中由**用例层**判定，不得当成成功）                                       | L4   |

**⑤ HTTP 表面（`TC-BOOT-HTTP-*`，L2）**

| 编号             | 场景           | 前置     | 步骤                             | 断言（具体到字段与码值）                                                                                                                                                                                                                 | 层级 |
| ---------------- | -------------- | -------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-BOOT-HTTP-1` | 列表           | —        | `GET .../bootstrap-credentials`  | **HTTP 200**，包络字段集恒定 **6** 项（C-18）；默认分页 `page = 1` / `page_size = 20`；`page` / `page_size` 原样透传给用例；`page = 0` → **400** + `10001`；`page_size` 超上限（200）→ **400** + `10001`；列表**永不**返回明文（AS-22）  | L2   |
| `TC-BOOT-HTTP-2` | 签发           | —        | `POST .../bootstrap-credentials` | **HTTP 201**，`data` 里带**一次**明文 `key`，并带 `scope = "tenant"`；请求体的 `expires_at` 原样透传给用例（判定在用例层）；有效期超上限 → **400** + `10001`，`details` 带 `field = "expires_at"`、`reason = "exceeds_max_ttl"`（AS-30） | L2   |
| `TC-BOOT-HTTP-3` | 吊销           | 凭证存在 | `DELETE .../{cred_id}`           | **HTTP 200**，`data` 带 `credential_id` / `status` / `changed`；幂等命中 → `changed = false`，**仍是 200**（I-19）；凭证不存在 → **404** + `10004`                                                                                       | L2   |
| `TC-BOOT-HTTP-4` | 权限点         | —        | 以各角色访问三个端点             | `project_owner` → 三个端点**都放行**；`project_admin` → **403** + `40004 ROLE_FORBIDDEN`，`details.required_action` 分别为 `bootstrap_credential:create` / `:read` / `:revoke`——**三个权限点只授予 `project_owner`**（RP-14）            | L2   |
| `TC-BOOT-HTTP-5` | 主体类型不匹配 | —        | 以 `agent` 主体调用              | **401** + `40002 UNAUTHENTICATED`——主体类型不匹配是**认证**阶段的形态非法，**不是** RBAC 判定失败（403），两者重试含义不同；用例**未被调用**                                                                                             | L2   |

> **规则 CT-46**：自举凭证**没有双活窗口**。吊销**立即**生效（AS-31），且**不**连带吊销
> 该租户下已签发的 Agent Key（AS-32）。任何"给 bootstrap 也算一个宽限期"或"吊销 bootstrap
> 就把该租户的 Agent Key 一起废掉"的实现都是把"租户级引导钥匙"错当成了"智能体级凭证"。
>
> **规则 CT-47**：自举凭证的**签发端点不提供幂等语义**（AI-23）。幂等要求把"首次结果"
> 存下来，而首次结果里含明文——存它等于平台持有了明文（与 AS-14 冲突）。因此签发是
> **一次性动作**：重复调用得到**另一把** key，调用方必须把明文**立即**持久化。
>
> **规则 CT-48**：自举凭证的**有效期上限由服务端定死**（AS-30），请求体只能要**更早**的
> `expires_at`——**更早**（含早于当前时刻）一律接受，**更晚** → `10001`、
> `details.field = "expires_at"`。签发器（基础设施层）**不参与**有效期决策，
> 到期时刻由用例层算好后原样传入。

### 11.7 观测态契约测试（`TC-HEALTH-*`）

观测态是**唯一**由「证据 → 裁决」两步组成的机制：三条证据路径**只写证据**，
由 Health Evaluator（10 秒周期）**单独裁决**。这组用例要同时锁住三件事：
证据路径**不改状态**、裁决算法**逐条对应**伪代码、人工下线**是状态位不是证据**。

**实现位置**：观测态是**一个垂直切片**，它同时被两个进程消费——
`apps/api` 负责**写入证据**（心跳 / 状态上报），`apps/worker-health` 负责**唯一裁决**与**主动探测**。
`apps/` 之间**禁止互相依赖**（ES-04），所以裁决器与探测器下沉到 **`packages/health` 包**：
两份裁决器等于没有裁决器（C-08）。

| 层             | 文件                                                                                 | 用例编号                                  |
| -------------- | ------------------------------------------------------------------------------------ | ----------------------------------------- |
| 领域（纯函数） | `packages/health/test/domain/health-evaluator.test.ts`                               | `TC-HEALTH-DOM-1 ~ TC-HEALTH-DOM-18`      |
| 领域（纯函数） | `packages/health/test/domain/runtime-status.test.ts`                                 | `TC-HEALTH-RT-1 ~ TC-HEALTH-RT-5`         |
| 应用           | `apps/api/test/application/health-observation.usecase.test.ts`                       | `TC-HEALTH-APP-1 ~ TC-HEALTH-APP-8`       |
| 应用           | `packages/health/test/application/health-evaluator.usecase.test.ts`                  | `TC-HEALTH-EVAL-1 ~ TC-HEALTH-EVAL-6`     |
| 应用           | `packages/health/test/application/runtime-status-refresh.usecase.test.ts`            | `TC-HEALTH-RT-7 ~ TC-HEALTH-RT-11`        |
| 应用           | `packages/health/test/application/health-cycle.usecase.test.ts`                      | `TC-HEALTH-CYCLE-1 ~ TC-HEALTH-CYCLE-4`   |
| 应用           | `packages/health/test/application/probe-cycle.usecase.test.ts`                       | `TC-HEALTH-PROBE-1 ~ TC-HEALTH-PROBE-9`   |
| 基础设施       | `packages/health/test/infrastructure/postgres-health.repository.test.ts`             | `TC-HEALTH-REPO-1 ~ TC-HEALTH-REPO-6`     |
| 基础设施       | `apps/api/test/infrastructure/postgres-registration.repository.test.ts`              | `TC-HEALTH-REPO-7`                        |
| 基础设施       | `packages/health/test/infrastructure/postgres-probe-target.repository.test.ts`       | `TC-HEALTH-REPO-8 ~ TC-HEALTH-REPO-10`    |
| 基础设施       | `packages/health/test/infrastructure/postgres-deployment-runtime.repository.test.ts` | `TC-HEALTH-RT-12 ~ TC-HEALTH-RT-15`       |
| 基础设施       | `packages/health/test/infrastructure/postgres-tenant-directory.repository.test.ts`   | `TC-HEALTH-TENANT-1 ~ TC-HEALTH-TENANT-3` |
| 基础设施       | `packages/health/test/infrastructure/http-health-prober.test.ts`                     | `TC-HEALTH-PROBE-10 ~ TC-HEALTH-PROBE-21` |
| 端点表面       | `apps/api/test/health/agent-observation.controller.test.ts`                          | `TC-HEALTH-HTTP-1 ~ TC-HEALTH-HTTP-6`     |
| 端点表面       | `apps/api/test/health/agent-visibility.controller.test.ts`                           | `TC-HEALTH-HTTP-7 ~ TC-HEALTH-HTTP-11`    |
| 调度           | `apps/worker-health/test/health-evaluator.scheduler.test.ts`                         | `TC-HEALTH-SCHED-1 ~ TC-HEALTH-SCHED-4`   |
| 调度           | `apps/worker-health/test/probe-scheduler.test.ts`                                    | `TC-HEALTH-SCHED-5 ~ TC-HEALTH-SCHED-8`   |

> `TC-HEALTH-RT-6` **保留未分配**（编号一经分配不得改名、不得复用，规则 CT-18）——
> 它在派生态合成用例拆分时被跳过，**不复用**。

#### 11.7.1 裁决器纯函数（`TC-HEALTH-DOM-*`，L3 单元）

被测对象是 `domain/health/health-evaluator.ts` 的**纯函数**——不碰数据库、不碰时钟源
（时间由参数注入），因此可以逐条穷举。

| 编号               | 场景                           | 前置                                                              | 断言（具体到返回值）                                                                                            |
| ------------------ | ------------------------------ | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `TC-HEALTH-DOM-1`  | 尚无心跳证据                   | 无心跳（**即便**有 status_report / 探测证据）                     | 返回 `unknown`（规则 0）——心跳是**存活基线**，「从来没上线过」与「上线后失联」是两件事（C-88）                  |
| `TC-HEALTH-DOM-2`  | 心跳超时                       | 心跳 `created_at` 距今 > `offline_timeout_sec`，探测成功          | 返回 `unreachable`（规则 1，**无条件**）——探测成功救不回来（I-5 / I-6）                                         |
| `TC-HEALTH-DOM-3`  | 期望态已下线（**规则 -2**）    | `expected_status ∈ {disabled, deleted}`，心跳**超时**             | 返回 `unknown`（规则 -2 / I-8 冻结）——不该再对外服务的实例既不在线也不离线                                      |
| `TC-HEALTH-DOM-4`  | 状态上报更新                   | `status_report.created_at ≥ 心跳.created_at`，报 `degraded`       | 返回 `degraded`（规则 2）——`status_report` 优先级高于心跳                                                       |
| `TC-HEALTH-DOM-5`  | 状态上报更旧                   | `status_report.created_at < 心跳.created_at`，心跳报 `healthy`    | 返回 `healthy`（规则 2 反例）——过期自报不得覆盖更新的心跳                                                       |
| `TC-HEALTH-DOM-6`  | 探测连续失败 ≥5                | 心跳新鲜且自报 `healthy`，探测连续失败 **5** 次                   | 返回 `unhealthy`（规则 4），**不是** `unreachable`（I-7）——进程活着但业务不通                                   |
| `TC-HEALTH-DOM-7`  | 探测连续失败 <5                | 心跳新鲜且自报 `healthy`，探测连续失败 **4** 次                   | 返回 `healthy`（规则 5）——未达阈值**不动**心跳结论（I-23 / C-90）                                               |
| `TC-HEALTH-DOM-8`  | 心跳自报降级                   | 心跳新鲜且报 `degraded`，无 status_report                         | 返回 `degraded`（规则 3）                                                                                       |
| `TC-HEALTH-DOM-9`  | 全绿                           | 心跳新鲜且报 `healthy`，探测成功                                  | 返回 `healthy`（规则 5）                                                                                        |
| `TC-HEALTH-DOM-10` | **人工下线**                   | `manually_offlined = true`，心跳新鲜且报 `healthy`                | 返回 `unreachable`（规则 -1）——人工下线**优先于**一切自动判定，即使心跳新鲜                                     |
| `TC-HEALTH-DOM-11` | 人工下线 + 已下线              | `manually_offlined = true`，`expected_status = disabled`          | 返回 `unknown`（I-8 冻结**优先于**人工下线）                                                                    |
| `TC-HEALTH-DOM-12` | 探测成功救不回                 | 当前证据判定为 `unreachable`，探测成功                            | 返回**仍是** `unreachable`（I-5 防抖动）——探测**不得**把实例拉回 `healthy`                                      |
| `TC-HEALTH-DOM-13` | 新鲜度看平台侧时间             | 心跳 `observed_at` 很旧但 `created_at` 很新                       | 返回 `healthy`——新鲜度以 `created_at` 判定，**不用**智能体自报的 `observed_at`（时钟不可信）                    |
| `TC-HEALTH-DOM-14` | 取值闭集                       | 任意输入组合                                                      | 返回值必然 ∈ {`unknown`,`healthy`,`degraded`,`unhealthy`,`unreachable`}（I-9 / DDL CHECK）                      |
| `TC-HEALTH-DOM-15` | 探测**不升级**降级实例         | 心跳新鲜且自报 `degraded`，探测连续失败 **5** 次                  | 返回 `degraded`（规则 3 先于规则 4）——探测只解决「自报健康却业务不通」的矛盾，不升级已自报不健康的实例（C-89）  |
| `TC-HEALTH-DOM-16` | 探测失败**不产生** `degraded`  | 心跳新鲜且自报 `healthy`，探测连续失败 **1~4** 次                 | 返回 `healthy`，**不是** `degraded`（I-23 / C-90）——阈值前探测不翻转任何状态                                    |
| `TC-HEALTH-DOM-17` | 探测**不能**认证从未心跳的实例 | 无心跳，探测成功                                                  | 返回 `unknown`（规则 0）——探测成功不能把 `unknown` 拉成 `healthy`（I-23 / C-88）                                |
| `TC-HEALTH-DOM-18` | 期望态已下线 + 心跳**新鲜**    | `expected_status ∈ {disabled, deleted}`，心跳新鲜且自报 `healthy` | 返回 `unknown`（**规则 -2**：冻结**优先于一切证据**，也优先于人工下线标记，C-92）——期望态下线后观测态不再有意义 |

#### 11.7.2 用例层（`TC-HEALTH-APP-*`）

| 编号              | 场景                           | 前置                                                  | 断言（具体到副作用）                                                                                  |
| ----------------- | ------------------------------ | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `TC-HEALTH-APP-1` | 心跳**只写证据**               | 收到一次合法心跳                                      | 写入 **1** 条 `source='heartbeat'` 的证据；**`agent_instances.health_status` 不变**；**不**写审计     |
| `TC-HEALTH-APP-2` | 状态上报**只写证据**           | 收到一次合法状态上报                                  | 写入 **1** 条 `source='status_report'` 的证据；**`agent_instances.health_status` 不变**；**不**写审计 |
| `TC-HEALTH-APP-3` | 证据时间戳口径                 | 心跳请求体带 `timestamp`                              | 证据的 `observed_at` = 请求体时间戳；`created_at` = **平台侧**时间（两者**不得**混用）                |
| `TC-HEALTH-APP-4` | 主体不一致                     | key 反查的 `agent_id` ≠ 路径 `agent_id`，或实例不存在 | 抛 `40009 AGENT_KEY_MISMATCH`（**不区分**"实例不存在"与"不属于你"，C-93）；一条证据都不写             |
| `TC-HEALTH-APP-5` | 人工下线置位                   | 该 agent 名下有 2 个实例                              | 2 个实例的 `manually_offlined` 全部置 `true`；写审计 `agent.offline`；**不**直接改 `health_status`    |
| `TC-HEALTH-APP-6` | 人工下线幂等                   | 标记已置位                                            | 返回 `changed = false`，**不重复**写审计、**不重复**写库（目标态幂等 I-19）                           |
| `TC-HEALTH-APP-7` | 重新上线清标记                 | 标记已置位                                            | 标记清 `false`；写审计 `agent.online`；**不**直接改 `health_status`（由裁决器重算，I-5）              |
| `TC-HEALTH-APP-8` | 人工下线**不写证据**是结构保证 | 构造人工下线 / 上线用例                               | 用例的依赖形状 = `(实例仓储, 审计)`——**没有证据仓储**；想写证据必须先把端口传进来（CT-50 / C-84）     |

#### 11.7.2b 裁决编排层（`TC-HEALTH-EVAL-*`）

裁决器用例**不含判定逻辑**（判定全在纯函数里），它只负责"取输入 → 调纯函数 → 写输出"。
这组用例锁住的是**编排职责**与**写放大**。

| 编号               | 场景                  | 前置                                                   | 断言（具体到副作用）                                                                            |
| ------------------ | --------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `TC-HEALTH-EVAL-1` | 裁决并写观测态        | 实例 `health_status = unknown`，心跳新鲜自报 `healthy` | 写入 `health_status = 'healthy'`；`evaluated = 1`、`changed = 1`                                |
| `TC-HEALTH-EVAL-2` | **结论没变不写库**    | 实例 `health_status = healthy`，心跳新鲜自报 `healthy` | **不**写 `health_status`（10s 一轮，不能每轮都 UPDATE）；`changed = 0`                          |
| `TC-HEALTH-EVAL-3` | 期望态冻结（规则 -2） | 实例 `health_status = healthy`，期望态 `disabled`      | 写入 `health_status = 'unknown'`（I-8 冻结，C-92）                                              |
| `TC-HEALTH-EVAL-4` | 期望态缺失不裁决      | 实例 `deployment_status = null`                        | 不参与裁决（`evaluated` 不计它）；**不**写 `health_status`                                      |
| `TC-HEALTH-EVAL-5` | 探测补强              | 心跳新鲜自报 `healthy`，探测连续失败 **5** 次          | 写入 `health_status = 'unhealthy'`（规则 4 / I-7）                                              |
| `TC-HEALTH-EVAL-6` | 裁决器**不写审计**    | 构造裁决器用例                                         | 用例的依赖形状 = `(实例仓储, 证据仓储)`——**没有审计端口**；审计记的是**人的动作**，不是机器判定 |

#### 11.7.2c 派生态合成与刷新（`TC-HEALTH-RT-*`）

派生态 `runtime_status` 是**由观测态派生**的只读缓存列（合成表的唯一真源在
[状态机 §5](../../domain/state-machines.md)，C-91）。这组用例锁住两件事：
**合成规则**（领域纯函数）与**写库纪律**（结论没变就不写库）。

| 编号              | 场景                   | 断言                                                                                                                                                                |
| ----------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-HEALTH-RT-1`  | 期望态优先             | 期望态 `disabled` / `deleted` → `disabled`；`draft` / `registering` → `unknown`——**不论观测态如何**                                                                 |
| `TC-HEALTH-RT-2`  | 观测态映射             | 期望态 `enabled` / `deprecated` → 观测态直译（`healthy → online`、`degraded → degraded`、`unreachable` / `unhealthy → offline`）                                    |
| `TC-HEALTH-RT-3`  | 取值闭集               | 派生态只落在 `online` / `degraded` / `offline` / `disabled` / `unknown` 五个取值内（DDL 的 CHECK 约束）                                                             |
| `TC-HEALTH-RT-4`  | 多实例聚合（最差优先） | `unreachable` > `unhealthy` > `degraded` > `unknown` > `healthy`；**没有实例 → `unknown`**（不是 `healthy`）；聚合结果与输入顺序无关                                |
| `TC-HEALTH-RT-5`  | 聚合结果可继续派生     | 多实例聚合后的观测态可直接喂给派生函数（两段式派生不重复实现同一条规则）                                                                                            |
| `TC-HEALTH-RT-7`  | 刷新用例的观测态映射   | 期望态 `enabled` + 全部实例 `healthy` → 写 `online`；有 `degraded` → `degraded`；有 `unreachable` → `offline`（多实例最差值）                                       |
| `TC-HEALTH-RT-8`  | 刷新用例的期望态优先   | 期望态 `disabled` → 写 `disabled`；`draft` → 写 `unknown`（**不论观测态**）                                                                                         |
| `TC-HEALTH-RT-9`  | **结论没变就不写库**   | 缓存值已是 `online` → **不**写、`changed=0`；缓存值与派生值不同 → 写一次（I-19：10 秒一轮，不能每轮都 UPDATE）                                                      |
| `TC-HEALTH-RT-10` | 没有部署               | 空列表 → `deployments=0` / `changed=0`，不写库                                                                                                                      |
| `TC-HEALTH-RT-11` | 无实例的部署           | 没有任何实例 → 派生为 `unknown`（**不是** `online`）                                                                                                                |
| `TC-HEALTH-RT-12` | 派生态读路径带租户条件 | 查部署的 SQL 带 `tenant_id = $1`；join 出实例观测态数组；事务里设了 `app.tenant_id`；**不得**出现 `SELECT *`（ES-54）                                               |
| `TC-HEALTH-RT-13` | 多实例聚合的读形状     | 实例观测态数组**原样**返回（聚合在领域层做，不在 SQL 里做）；没有实例的部署 → 空数组（不能漏掉这个部署）                                                            |
| `TC-HEALTH-RT-14` | 派生态写路径带租户条件 | `UPDATE agent_deployments` 的 `WHERE` **同时**含 `tenant_id` 与 `id`；`SET` 子句**只**含 `runtime_status`——不得出现裸 `status` 列（期望态不可被派生态刷新顺手改掉） |
| `TC-HEALTH-RT-15` | 派生态取值守卫         | 派生态取值不在闭集内 → **拒绝写入**（`10001 INVALID_PARAM`），不把脏值灌进缓存列；跨租户命中 0 行 → 静默不报错（C-64）                                              |

#### 11.7.2d 跨租户一轮编排（`TC-HEALTH-CYCLE-*`）

一轮裁决的形状是「枚举租户 → 逐租户：裁决观测态 → 刷新派生态」（顺序**不能反**：
派生态由观测态派生，先刷新派生态会用到**上一轮**的观测态）。
这组用例锁住**故障隔离的边界**：哪些失败该吞、哪些该抛。

| 编号                | 场景                 | 断言                                                                                                                               |
| ------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `TC-HEALTH-CYCLE-1` | 跨租户逐个裁决       | 每个租户都裁决 + 刷新派生态；租户上下文是 `internal` 主体、`project_id` 为空串；枚举租户时用**跨租户**上下文（`tenant_id` 为空串） |
| `TC-HEALTH-CYCLE-2` | 单租户失败不影响其他 | 一个租户抛错 → 记入 `failures`，其余租户照常裁决（一个租户的脏数据不得拖垮全平台的观测态）                                         |
| `TC-HEALTH-CYCLE-3` | 枚举失败             | 枚举租户抛错 → 整轮失败（**向上抛，不吞异常**）——吞掉只会让 worker 静默地什么都不干                                                |
| `TC-HEALTH-CYCLE-4` | 没有租户             | 空列表 → 什么都不做（`evaluated=0` / `changed=0`）                                                                                 |

#### 11.7.2e 探测周期（`TC-HEALTH-PROBE-*`）

探测是**第三条证据路径**，也是权限最低的一条：它只能证明"端点可达"，
**不能**把实例拉回 `healthy`，也不能把 `unknown` 变成 `healthy`（I-23 / C-88）。
契约 §2.4 明确它是**平台内部周期任务，无对外公开接口**——这组用例就是这条约束的实现形态。

| 编号                      | 场景                 | 断言                                                                                                                                                                                                                                                                          |
| ------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-HEALTH-PROBE-1`       | 跨租户逐个探测       | 每个租户都列目标并探测；租户上下文是 `internal` 主体（worker 行为，不是用户行为）                                                                                                                                                                                             |
| `TC-HEALTH-PROBE-2`       | 探测**只写证据**     | 写入 **1** 条 `source='probe'` 的证据；用例的依赖形状里**没有实例仓储**——想改观测态必须先把端口传进来（CT-49 / C-08）                                                                                                                                                         |
| `TC-HEALTH-PROBE-3`       | 探测周期             | 探测周期 = `min(heartbeat_interval_sec, 60)` 秒：心跳周期 30 秒 → 满 30 秒才探；心跳周期 300 秒 → **封顶 60 秒**（不是 300 秒）；从未探测过 → 立即到期                                                                                                                        |
| `TC-HEALTH-PROBE-4`       | 探测参数与失败计数   | 超时 **3 秒**（契约 §6）；地址 = Manifest 的 `base_url` + `health_path`；成功 → `consecutive_fail` 归零；失败 → **+1**（累加，不覆盖）；`detail` 记 `reason` / `upstream_status` / `elapsed_ms`；探测器抛异常 → 记为探测失败（不是崩溃）                                      |
| `TC-HEALTH-PROBE-5`       | 期望态决定要不要探测 | 期望态 `disabled` / `deleted` → **不探**（I-8：观测态已冻结，"停止探测与心跳处理"）；`draft` / `registering` → 不探（还没对外服务）；`enabled` / `deprecated` → 探；期望态缺失 → 不探                                                                                         |
| `TC-HEALTH-PROBE-6`       | 人工下线 → 不探测    | 人工下线标记置位的目标被跳过（不该对外服务，探测没有裁决价值）                                                                                                                                                                                                                |
| `TC-HEALTH-PROBE-7`       | 故障隔离             | 单个目标写证据失败 → 记入 `failures`，其余目标照常；一个租户列目标失败 → 记入 `failures`，其余租户照常；枚举租户失败 → 整轮抛                                                                                                                                                 |
| `TC-HEALTH-PROBE-8`       | 没有目标             | 空列表 → 不探测、不写证据                                                                                                                                                                                                                                                     |
| `TC-HEALTH-PROBE-9`       | 探测证据不带凭证明文 | 证据 `detail` 里没有 `base_url` / token / secret 之类的东西（ES-61 / SC-11）                                                                                                                                                                                                  |
| `TC-HEALTH-PROBE-10 ~ 13` | URL 拼接             | `base_url` 末尾斜杠不产生双斜杠；多斜杠全部去掉；`health_path` 缺前导斜杠则补一个；查询串原样保留                                                                                                                                                                             |
| `TC-HEALTH-PROBE-14 ~ 21` | HTTP 判定            | 2xx → `healthy=true`；3xx 也算健康（重定向后仍可达）；5xx / 404 → `healthy=false` 且 `detail=upstream_status_<码>`；网络异常 → `status=undefined`；非 `Error` 异常 → `detail=unknown_error`；读响应体失败不影响判定；**出向探测不带 `X-Agent-Key`**（此时智能体还没拿到凭证） |

#### 11.7.3 仓储 SQL（`TC-HEALTH-REPO-*`）

| 编号                | 场景                 | 断言（具体到 SQL 文本与参数）                                                                                                                                                                                                                                                                                                                  |
| ------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-HEALTH-REPO-1`  | 证据插入带租户条件   | `INSERT INTO agent_health_evidence` 的参数列表**含** `tenant_id`，且取自 `ctx.tenant_id`（R-05）                                                                                                                                                                                                                                               |
| `TC-HEALTH-REPO-2`  | 证据状态闭集         | 写入的 `observed_status` ∈ {`healthy`,`degraded`,`unhealthy`,`unreachable`}——**不含** `unknown`；越界值在**入库前**被拒（`10001`），不把 PG 的 CHECK 报错抛给接口层                                                                                                                                                                            |
| `TC-HEALTH-REPO-3`  | 观测态更新带租户条件 | `UPDATE agent_instances` 的 `WHERE` **同时**含 `tenant_id` 与 `instance_id`（R-05）；刷新心跳 / 状态上报时间戳的 SQL **不含** `health_status`（CT-49）                                                                                                                                                                                         |
| `TC-HEALTH-REPO-4`  | 人工下线更新带条件   | `UPDATE agent_instances ... SET manually_offlined` 的 `WHERE` **同时**含 `tenant_id` 与 `agent_id`；跨租户时**影响 0 行**（C-64 静默过滤）                                                                                                                                                                                                     |
| `TC-HEALTH-REPO-5`  | 证据快照读路径       | `SELECT DISTINCT ON (source) ... FROM agent_health_evidence` 的 `WHERE` 带 `tenant_id` 与 `instance_id`；三种来源各取最近一条，缺来源映射为 `null`                                                                                                                                                                                             |
| `TC-HEALTH-REPO-6`  | 实例读路径带期望态   | 查实例 / 查 agent 名下实例 / 列待裁决实例的 SQL 都带 `tenant_id`；`LEFT JOIN agent_deployments` 取回**期望态**，`LEFT JOIN agent_versions` 取回 Manifest 的 `health` 参数；期望态缺失映射为 `null`                                                                                                                                             |
| `TC-HEALTH-REPO-7`  | 新实例继承人工下线   | `registerInstance` 的 `INSERT` 从同 agent 的既有实例继承 `manually_offlined`——人工下线是**agent 级**语义，新副本不得绕过它                                                                                                                                                                                                                     |
| `TC-HEALTH-REPO-8`  | 探测目标读路径       | 查实例的 SQL 带 `tenant_id = $1`；join 出**期望态**与**人工下线标记**；`manifest->'runtime'->>'base_url'` / `->>'health_path'` 与 `manifest->'health'->>'heartbeat_interval_sec'` 取自 Manifest（C-49）；取回最近一条 `source='probe'` 证据的 `created_at` 与 `consecutive_fail`；读路径**不得**出现 `UPDATE` / `INSERT`（探测只写证据，C-08） |
| `TC-HEALTH-REPO-9`  | 探测目标的空值       | 从未探测过 → `last_probe_at` 为 `null`、`consecutive_fail` 为 0；期望态缺失 → `deployment_status` 为 `null`；Manifest 参数缺失 → `base_url` / `health_path` 为空串、心跳周期为 `null`                                                                                                                                                          |
| `TC-HEALTH-REPO-10` | 探测目标的租户边界   | 跨租户 → 空列表（**不是**抛错）；证据子查询**也**带 `tenant_id`（join 目标不带租户条件仍会漏出跨租户行）                                                                                                                                                                                                                                       |

#### 11.7.3b 跨租户枚举仓储（`TC-HEALTH-TENANT-*`）

worker 进程要跨租户裁决，第一步是**枚举租户**。`tenants` 表**不在** RLS 列表内
（[租户隔离](../../domain/tenancy-isolation.md)），所以枚举走**跨租户事务**——
但这条口子由**主体校验**把住：只允许 `internal` 主体调用。

| 编号                 | 场景     | 断言                                                                                                                         |
| -------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `TC-HEALTH-TENANT-1` | 读路径   | 查 `tenants` 表返回租户 id 列表；**不得**出现 `SELECT *`（ES-54）；**跨租户事务不设 `app.tenant_id`**（该表不在 RLS 列表内） |
| `TC-HEALTH-TENANT-2` | 主体校验 | 非 `internal` 主体 → 拒绝枚举（`40004 ROLE_FORBIDDEN`），且**不发任何 SQL**                                                  |
| `TC-HEALTH-TENANT-3` | 空表     | 空表 → 空数组（**不是**抛错）                                                                                                |

#### 11.7.4 端点表面（`TC-HEALTH-HTTP-*`）

| 编号                | 场景             | 前置                            | 断言（具体到 HTTP 码与错误码）                                                                                                                                             |
| ------------------- | ---------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-HEALTH-HTTP-1`  | 缺凭据           | 无 `X-Agent-Key`                | **401** + `40002 UNAUTHENTICATED`                                                                                                                                          |
| `TC-HEALTH-HTTP-2`  | 无效凭据         | `X-Agent-Key` 格式非法 / 不存在 | **401** + `40008 AGENT_KEY_INVALID`，`details.reason ∈ {not_found, malformed, revoked, expired}`                                                                           |
| `TC-HEALTH-HTTP-3`  | 主体不一致       | key 有效但路径 `agent_id` 不同  | **403** + `40009 AGENT_KEY_MISMATCH`                                                                                                                                       |
| `TC-HEALTH-HTTP-4`  | 心跳成功         | 合法心跳                        | **200**，`data` 含 `instance_id` / `next_heartbeat_in_sec` / `server_time`；路径**不含** `project_id`（AS-08 / C-39）                                                      |
| `TC-HEALTH-HTTP-5`  | 状态上报成功     | 合法状态上报                    | **200**，`data` 含 `instance_id` 与 `server_time`（**不是** `null`——成功响应的 `data` 承载业务值，C-18 / C-96）；OpenAPI 为该 operation 声明 **429**（与心跳同口径，C-86） |
| `TC-HEALTH-HTTP-6`  | 无项目上下文     | 以 `agent` 主体调用             | 请求**通过**项目边界校验——`ctx.project_id` 恒为空串 `""`，**不得**被当成"缺参"拒绝（AS-33 / AS-34 / C-85）                                                                 |
| `TC-HEALTH-HTTP-7`  | 人工下线成功     | 有 `agent:offline` 权限的用户   | **200**，`data` 含 `agent_id` / `offline=true` / `changed=true` / `affected_instances`；**期望态不变**、**不写证据行**（CT-50 / C-84）                                     |
| `TC-HEALTH-HTTP-8`  | 人工下线幂等     | 标记已置位                      | **200**，`data.changed == false`（目标态幂等 I-19）——重复下线**不重复写审计**                                                                                              |
| `TC-HEALTH-HTTP-9`  | 重新上线         | 有 `agent:online` 权限的用户    | **200**，`data` 含 `agent_id` / `offline=false` / `changed=true`；**期望态不变**——观测态由下一轮裁决重算（C-95）                                                           |
| `TC-HEALTH-HTTP-10` | agent 不在本项目 | 路径 `agent_id` 不属于该项目    | **404** + `20013 AGENT_NOT_FOUND`，且**用例不被调用**（先做项目归属校验，再做下线）                                                                                        |
| `TC-HEALTH-HTTP-11` | 权限点不足       | 以 `viewer` 调用                | **403** + `40004 ROLE_FORBIDDEN`，且**用例不被调用**                                                                                                                       |

#### 11.7.5 调度器（`TC-HEALTH-SCHED-*`）

`apps/worker-health` 进程里有两类周期任务：**裁决**（10 秒一轮）与**探测**（10 秒一轮触发，
每个实例的实际探测周期由 `min(heartbeat_interval_sec, 60)` 决定）。
两者共用同一套节奏纪律：**不重叠**、**失败不中断**、**可停止**。

| 编号                | 场景           | 断言                                                                                       |
| ------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| `TC-HEALTH-SCHED-1` | 裁决周期       | 周期是 **10 秒**（心跳契约 §3）；启动后每 10 秒跑一轮                                      |
| `TC-HEALTH-SCHED-2` | 不重叠         | 上一轮还没跑完 → **跳过**这一轮（不排队、不并发）                                          |
| `TC-HEALTH-SCHED-3` | 失败不影响后续 | 一轮抛错 → 被捕获，下一轮照常执行（否则一次抖动就让观测态永久停更）                        |
| `TC-HEALTH-SCHED-4` | 停止           | 销毁后不再触发（进程退出不留悬挂句柄）                                                     |
| `TC-HEALTH-SCHED-5` | 探测调度周期   | 调度周期 **10 秒**——不小于 Manifest 允许的**最小**探测周期；探测调度器与裁决调度器行为一致 |
| `TC-HEALTH-SCHED-6` | 不重叠         | 同 `TC-HEALTH-SCHED-2`                                                                     |
| `TC-HEALTH-SCHED-7` | 失败不影响后续 | 同 `TC-HEALTH-SCHED-3`                                                                     |
| `TC-HEALTH-SCHED-8` | 停止           | 同 `TC-HEALTH-SCHED-4`                                                                     |

> **规则 CT-49**：观测态**只有 Health Evaluator 能写**。心跳、状态上报、探测三条路径**只写证据**——
> 用例层**不得**写 `agent_instances.health_status`，也不得因收到心跳而"顺手"刷新它。
> 否则裁决器会在下一个 10 秒周期把状态判回去，产生**状态抖动**（心跳 → healthy → 裁决 → unknown）。
>
> **规则 CT-50**：人工下线是**实例上的状态位**（`agent_instances.manually_offlined`），**不是**证据行。
> `offlineAgent` / `onlineAgent` **不得**写 `agent_health_evidence`；该标记的**唯一**清除路径是
> `onlineAgent`——心跳与状态上报**不得**清除它（I-22 / C-84）。
>
> **规则 CT-51**：无 `project_id` 的端点上 `ctx.project_id` **恒为空串 `""`**（C-85 / AS-33），
> 且空串必须 **fail-closed**：任何按 `project_id` 过滤的查询命中 **0 行**，
> **不得**把空串解释为「不过滤」或「任意项目」。
>
> **规则 CT-52**：裁决的**新鲜度**一律以平台侧 `created_at` 判定，**不得**用智能体自报的 `observed_at`——
> 后者来自**客户端时钟**，不可信。
>
> **规则 CT-53**：裁决器的实现必须与 [状态机 §4.3](../../domain/state-machines.md) 的伪代码
> **逐条对应**：规则 **-2** / -1 / 0 / 1 / 2 / 3 / 4 / 5 的**顺序**与**返回取值**都要被用例断言——
> 顺序变了结论就会变（例如把规则 -1 挪到规则 2 之后，人工下线就会被新鲜心跳覆盖）。
>
> **规则 CT-54**：探测的**唯一**作用是把**自报 `healthy`** 的实例拉低成 `unhealthy`，
> 且只在连续失败 ≥5 时生效。它**不得**升级已自报 `degraded` / `unhealthy` 的实例（C-89 / 规则 3 先于规则 4），
> **不得**在阈值前翻转任何状态（C-90 / I-23），
> **不得**把 `unknown` 拉成 `healthy`（C-88 / 规则 0）。
> 断言这三条的用例分别是 `TC-HEALTH-DOM-15` / `TC-HEALTH-DOM-16` / `TC-HEALTH-DOM-17`。
>
> **规则 CT-55**：期望态为 `disabled` / `deleted` 时，观测态**冻结**在 `unknown`
> （裁决**规则 -2**，C-92 / I-8）。它**优先于人工下线标记**，也**不看任何证据**——
> 心跳新鲜、自报 `healthy`、探测全绿都不能把冻结的实例判成在线。
> 冻结的推论同样要断言：期望态重新 `enable` 后，观测态由**下一次**裁决按当时的证据重新算出。
> 断言用例：`TC-HEALTH-DOM-3` / `TC-HEALTH-DOM-11` / `TC-HEALTH-DOM-18` / `TC-HEALTH-EVAL-3`。

### 11.8 智能体目录 CRUD 与版本创建契约测试（`TC-AGENT-*`）

`agents` 是**租户级目录对象**（C-06），`agent_deployments` 才是**项目级绑定**。
这组用例锁住这条分界：

- 列表**只**返回**部署在当前项目**里的智能体（不是租户目录的全量）；
- 删除是**软删除**，且引用它的部署**一并** `deprecated`；
- 创建版本**只**产生版本（不产生部署、不产生凭证、不签发 Agent Key）。

**实现位置**：`apps/api` 内部的一个垂直切片（`domain/catalog` → `application/catalog` →
`infrastructure/catalog` → `interface/agents`）。它**不**下沉到 `packages/`——
ES-04 的"下沉"规则只在**多个 app** 需要复用同一份实现时才触发；这里只有 `apps/api` 消费它。

| 层             | 文件                                                                     | 用例编号                               |
| -------------- | ------------------------------------------------------------------------ | -------------------------------------- |
| 领域（纯函数） | `apps/api/test/domain/agent-catalog.test.ts`                             | `TC-AGENT-DOM-1 ~ TC-AGENT-DOM-12`     |
| 领域（纯函数） | `apps/api/test/domain/breaking-change.test.ts`                           | `TC-AGENT-BREAK-1 ~ TC-AGENT-BREAK-17` |
| 应用           | `apps/api/test/application/agent-catalog.usecase.test.ts`                | `TC-AGENT-APP-1 ~ TC-AGENT-APP-12`     |
| 基础设施       | `apps/api/test/infrastructure/postgres-agent-catalog.repository.test.ts` | `TC-AGENT-REPO-1 ~ TC-AGENT-REPO-11`   |
| 端点表面       | `apps/api/test/agents/agent-catalog.controller.test.ts`                  | `TC-AGENT-HTTP-1 ~ TC-AGENT-HTTP-12`   |

#### 11.8.1 目录对象领域规则（`TC-AGENT-DOM-*`，L3 单元）

被测对象是 `domain/catalog/agent-catalog.ts` 的**纯函数**：请求体校验 + 状态迁移判定，
不碰数据库、不碰时钟源。

| 编号              | 场景                       | 前置                                      | 断言（具体到返回值）                                                                                   |
| ----------------- | -------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `TC-AGENT-DOM-1`  | 请求体含未知字段           | `{"display_name": "x", "nickname": "y"}`  | 校验**失败**，`field = "nickname"`——`additionalProperties: false` 是契约，服务端必须真的拒绝           |
| `TC-AGENT-DOM-2`  | 字段长度越界               | `display_name` 129 字符 / `tags` 21 条    | 校验**失败**，分别指向 `display_name` / `tags`；边界值（128 / 20 条）**通过**                          |
| `TC-AGENT-DOM-3`  | `status` 取值越界          | `status = "deleted"`                      | 校验**失败**，`field = "status"`——`deleted` 是终态，只能由删除端点进入（`AgentUpdate` 枚举只有两个值） |
| `TC-AGENT-DOM-4`  | 归档与取消归档             | 当前 `active`，补丁 `status = "archived"` | 判定为 `apply`，`changed_fields` 含 `status`；反向（`archived → active`）同样**允许**                  |
| `TC-AGENT-DOM-5`  | 已删除对象不可修改         | 当前 `deleted`                            | 判定为 `invalid`——软删除是**终态**，不复活                                                             |
| `TC-AGENT-DOM-6`  | 无实际变化                 | 当前 `display_name = "A"`，补丁同值       | 判定为 `noop`，`changed_fields` 为**空**——不落库、不写审计（I-19 的同类约束）                          |
| `TC-AGENT-DOM-7`  | 删除幂等                   | 当前 `deleted`                            | 判定为 `noop`——重复删除**不**产生第二次副作用，**不**重复写审计                                        |
| `TC-AGENT-DOM-8`  | 删除判定                   | 当前 `active` / `archived`                | 判定为 `delete`——软删除并把引用它的部署一并 `deprecated`                                               |
| `TC-AGENT-DOM-9`  | 字段类型非法               | `display_name` 传数字 / `tags` 传字符串   | 校验**失败**，`field` 指向该字段——"能 JSON 解析"**不等于**"类型对"（`tags` 的元素也必须是字符串）      |
| `TC-AGENT-DOM-10` | 标签数组的比较是顺序敏感的 | 当前 `["review"]`，补丁 `["audit"]`       | 判定为 `apply`——`tags` 是**数组**不是集合，顺序变化**也是**改动（不做集合化比较）                      |
| `TC-AGENT-DOM-11` | 改动后的取值快照           | 当前 `active`，补丁改 `display_name`      | `next` 带上新值，且**入参 `before` 对象不被就地改写**——审计里的 before 快照必须还是原值                |
| `TC-AGENT-DOM-12` | 仓储行到领域形状的适配     | 行里的 `status` 是闭集外取值 / `null`     | 读出 `undefined`（**不猜一个值**）；传入的不是对象时返回 `undefined` 而**不抛错**                      |

#### 11.8.2 破坏性变更检测（`TC-AGENT-BREAK-*`，L3 单元）

被测对象是 `domain/catalog/breaking-change.ts` 的**纯函数**，实现
[version-compat §7](../../contracts/version-compat.md) 的判定算法。

| 编号                | 场景                         | 差异                                                                                   | 断言（具体到结论与差异类型）                                                                                                                            |
| ------------------- | ---------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-AGENT-BREAK-1`  | 删除字段                     | 旧有 `runtime.invoke_path`                                                             | 结论**破坏性**，`kind = "field_removed"`                                                                                                                |
| `TC-AGENT-BREAK-2`  | 新增可选字段                 | 新增 `agent.tier`                                                                      | 结论**兼容**，`kind = "field_added_optional"`                                                                                                           |
| `TC-AGENT-BREAK-3`  | input 新增**必填**属性       | `required` 追加 `tenant`                                                               | 结论**破坏性**，`kind = "required_prop_added"`                                                                                                          |
| `TC-AGENT-BREAK-4`  | input 新增**可选**属性       | `properties` 追加 `locale`                                                             | 结论**兼容**，`kind = "property_added"`                                                                                                                 |
| `TC-AGENT-BREAK-5`  | output 新增属性              | `properties` 追加 `score`                                                              | 结论**兼容**——下游按"容忍未知字段"读取（version-compat §7.3）                                                                                           |
| `TC-AGENT-BREAK-6`  | 删除 / 新增能力              | 能力集合增减                                                                           | 删除 → **破坏性**（`capability_removed`）；新增 → **兼容**（`capability_added`），按**能力名**对齐                                                      |
| `TC-AGENT-BREAK-7`  | 流式能力被关闭               | `supports_stream: true → false`                                                        | 结论**破坏性**，`kind = "stream_or_async_disabled"`                                                                                                     |
| `TC-AGENT-BREAK-8`  | 枚举取值删除 / metadata 变化 | `enum` 移除取值 / `metadata` 内容变                                                    | 前者**破坏性**（`enum_value_removed`）；后者**兼容**（`metadata_changed`）——`metadata` 不参与校验                                                       |
| `TC-AGENT-BREAK-9`  | 类型的可空性                 | `["string","null"] → ["string"]`                                                       | 前者**放宽**（兼容）、后者**收紧**（破坏性）——去掉 `null` 是收紧，接受 `null` 是放宽                                                                    |
| `TC-AGENT-BREAK-10` | 类型的取值集合               | `enum` 缩小 / 扩大 / 互不包含                                                          | 缩小 → **破坏性**；扩大 → **兼容**；互不包含 → 按**收紧**处理（破坏性）                                                                                 |
| `TC-AGENT-BREAK-11` | 值域约束                     | `maxLength` / `minLength` / `minimum` / `exclusiveMaximum`                             | `maxLength` 变小、`minLength` 变大、`exclusiveMaximum` 变小 → **破坏性**；反之**兼容**；值域**不是数字**时**不判定宽窄**                                |
| `TC-AGENT-BREAK-12` | Schema 关键词的增删          | 删除未处理关键词 / 新增未处理关键词 / `pattern` 变化                                   | 删除 → `field_removed`（破坏性）；新增 → `field_added_optional`（兼容）；`pattern` 变化 → 按**收紧**处理                                                |
| `TC-AGENT-BREAK-13` | Schema 结构块的整体增删      | `properties` 整体删除 / 新增 / `required` 移除某项 / `items` 递归                      | 删除 → `property_removed`（破坏性）；新增 → `property_added`（兼容）；`required` 移除 → `required_prop_removed`（**放宽**，兼容）；`items` **递归**比对 |
| `TC-AGENT-BREAK-14` | 枚举约束的增删               | `enum` 新增取值 / `enum` 被整体删除                                                    | 新增 → `enum_value_added`（兼容）；整体删除 → 按**取值删除**处理（破坏性）                                                                              |
| `TC-AGENT-BREAK-15` | Manifest 体里的值类型变化    | `null → string` / `string → null` / `array → number` / 同类型不同值 / 嵌套对象字段删除 | 放宽 → **兼容**；收紧 → **破坏性**；**同类型不同值不产生差异**（字段值变化不是破坏性变更）；嵌套字段删除 → `field_removed`                              |
| `TC-AGENT-BREAK-16` | 没有可比对的基线             | 基线不是对象                                                                           | 差异列表为**空** `[]`——首次发布没有"破坏性"可言                                                                                                         |
| `TC-AGENT-BREAK-17` | 能力集合的畸形输入           | `capabilities` 不是数组 / 能力项不是对象或没有名字                                     | 前者视为**空集合**；后者**跳过**该项，不产出差异——畸形输入不得让检测器自己崩掉                                                                          |

#### 11.8.3 用例层（`TC-AGENT-APP-*`）

| 编号              | 场景                         | 前置                                 | 断言（具体到副作用）                                                                                                      |
| ----------------- | ---------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `TC-AGENT-APP-1`  | 列表只列本项目已部署的智能体 | 仓储里有别项目的部署                 | 只返回**本项目**的行；查询条件带 `project_id`                                                                             |
| `TC-AGENT-APP-2`  | 过滤条件透传                 | 五个过滤条件同时给                   | 五个条件**全部**落到仓储入参（过滤与分页同时生效，先过滤后分页）                                                          |
| `TC-AGENT-APP-3`  | 分页元数据                   | 仓储返回 25 条、`page_size = 20`     | `total = 25`、`has_next = true`、`page` / `page_size` 原样回填                                                            |
| `TC-AGENT-APP-4`  | 详情不存在                   | 仓储返回 `null`                      | 抛 `20013 AGENT_NOT_FOUND`（HTTP 404），`data` 为 `null`                                                                  |
| `TC-AGENT-APP-5`  | 更新成功                     | 当前 `active`，补丁改 `display_name` | 落库 1 次；写审计 `agent.update`，`detail.changed_fields` **只列实际改动的字段**                                          |
| `TC-AGENT-APP-6`  | 更新无变化                   | 补丁与当前值**完全相同**             | **不**落库、**不**写审计；返回 `changed = false`                                                                          |
| `TC-AGENT-APP-7`  | 更新已删除对象               | 当前 `deleted`                       | 抛 `20013 AGENT_NOT_FOUND`（HTTP 404）——软删除是终态                                                                      |
| `TC-AGENT-APP-8`  | 删除成功                     | 当前 `active`                        | 软删除落库 + **引用它的部署一并 `deprecated`**（同一事务）；写审计 `agent.delete`                                         |
| `TC-AGENT-APP-9`  | 删除幂等                     | 当前 `deleted`                       | **不**重复落库、**不**重复写审计；返回 `changed = false`                                                                  |
| `TC-AGENT-APP-10` | 创建版本 —— Manifest 非法    | Manifest 校验失败                    | 抛 `20001 MANIFEST_INVALID`（HTTP 400），`details.errors` 逐条给出路径；**不**落库                                        |
| `TC-AGENT-APP-11` | 创建版本 —— 版本号冲突       | 同 `version` 同 hash / 不同 hash     | 同 hash → **200 幂等成功**（不创建新版本）；不同 hash → `20002 AGENT_VERSION_EXISTS`（HTTP 409）                          |
| `TC-AGENT-APP-12` | 创建版本 —— 破坏性变更       | 新版本删了必填能力                   | 未声明 `allow_breaking` → 拒绝（`10001`，`details.breaking_reasons` 非空）；声明后 → 旧版本**自动** `deprecated` + 写审计 |

#### 11.8.4 仓储 SQL（`TC-AGENT-REPO-*`）

| 编号               | 场景               | 断言（具体到 SQL 与副作用）                                                                                                                                                                                                                                                                               |
| ------------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-AGENT-REPO-1`  | 列表查询的租户边界 | SQL 带 `tenant_id` 与 `project_id`；**不用** `SELECT *`（ES-54 / ES-56）                                                                                                                                                                                                                                  |
| `TC-AGENT-REPO-2`  | 列表排序稳定       | `ORDER BY d.created_at DESC, d.id DESC`（AI-16）——分页不漏不重                                                                                                                                                                                                                                            |
| `TC-AGENT-REPO-3`  | 详情查询的租户边界 | SQL 带 `tenant_id`；跨租户命中 **0 行**（RLS 静默过滤，C-64），不抛错                                                                                                                                                                                                                                     |
| `TC-AGENT-REPO-4`  | 更新只写白名单列   | `UPDATE` 只写 `display_name` / `description` / `tags` / `owner_team` / `status` / `updated_at`，**不**碰 `name` / `created_by`                                                                                                                                                                            |
| `TC-AGENT-REPO-5`  | 软删除连带部署     | **同一事务**内：目录对象置 `deleted` + 引用它的部署置 `deprecated`（`status <> 'deleted'` 的那些）                                                                                                                                                                                                        |
| `TC-AGENT-REPO-6`  | 版本落库同事务     | 版本行 + 能力派生索引 + `agents.latest_active_version_id` 在**同一事务**内写入（C-49 / C-31）                                                                                                                                                                                                             |
| `TC-AGENT-REPO-7`  | 单对象查询         | `findAgent` 命中 / 未命中 / 行里有 `NULL`                                                                                                                                                                                                                                                                 | 命中 → 适配成目录对象；未命中 → `null`（**不抛错**）；SQL 带 `tenant_id = $1` 与 `id = $2`，**不用** `SELECT *`；库里的 `NULL` 归一成 `undefined` / **空数组**（不是 `null`）                                                                                                                |
| `TC-AGENT-REPO-8`  | 详情装配           | 目录对象 + 部署 + 能力 + 版本 + 凭证概览 + 依赖边                                                                                                                                                                                                                                                         | 一次装配齐；本项目下**没有部署** → `deployment` 与 `endpoints` 都是 `undefined`；凭证概览**只**取计数与到期时刻，SQL 里**不出现** `ciphertext` / `key_hash` / `secret`（ES-61 / ADR-0006 §29）                                                                                               |
| `TC-AGENT-REPO-9`  | 版本查询           | 按版本号查版本 / 活跃版本列表                                                                                                                                                                                                                                                                             | 按版本号查：命中 → 带出 `manifest_hash` 与状态；未命中 → `null`；SQL 参数位是 `$1`/`$2`/`$3`；活跃版本列表 SQL 含 `status = 'active'` 与 `ORDER BY created_at DESC, id DESC`，空集合返回**空数组**                                                                                           |
| `TC-AGENT-REPO-11` | **分页占位符编号** | 列表 SQL 的 `LIMIT` / `OFFSET` 占位符编号**紧贴**参数位置，且编号**连续覆盖** `1..参数个数`；计数查询**不带**分页参数。**这条守的是一个真实缺陷**：编号整体后移一位会让 PostgreSQL 报 `could not determine data type of parameter $N`，列表端点 100% 报 500——而**假 Pool 不做类型推断，桩件测试测不出来** |
| `TC-AGENT-REPO-10` | 列表行的取值收敛   | 指标为空 / 脏数据 / 归档与已删除 / 调用量换算                                                                                                                                                                                                                                                             | 指标为空 → `qps` / `error_rate` **归零**、`p99` 与心跳时间**缺省**；脏数据收敛到闭集（`type → api_agent`、`status → active`、`runtime_status → unknown`）；`archived` / `deleted` 是目录状态的另外两个取值；300 次调用 / 6 次错误 / 5 分钟窗口 → `qps = 1`、`error_rate = 0.02`、`p99 = 180` |

#### 11.8.5 端点表面（`TC-AGENT-HTTP-*`）

| 编号               | 场景                  | 断言（具体到 HTTP 与包络）                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-AGENT-HTTP-1`  | 列表                  | 200；包络**恒为 6 字段**；`data` = `{items, page, page_size, total, has_next}`；列表项是 `AgentSummary` 形状（`id` / `name` / `latest_version` / `runtime_status` / `deployment_id` / `weight` / `tags`）；**未定义的字段整个不出现**，而不是 `null`                                                                                                                 |
| `TC-AGENT-HTTP-2`  | 过滤参数校验（CT-31） | 非法 `type` / `runtime_status` / `status` / `page_size > 200` → 400 + `10001`，`details.field` 指向该参数，**用例不被调用**；**未知参数不静默忽略**（否则调用方拿到的是未过滤的结果）；合法过滤条件原样透传；不传 → 空对象，**不带 `undefined` 键**                                                                                                                  |
| `TC-AGENT-HTTP-3`  | 详情                  | 200；`data` 含 `capabilities` / `versions` / `endpoints` / `credential_status` / `dependencies`；不存在 → 404 + `20013 AGENT_NOT_FOUND`，`data` 为 `null`                                                                                                                                                                                                            |
| `TC-AGENT-HTTP-4`  | 更新                  | 成功 → 200，`data` 带 `changed` 与 `changed_fields`；请求体含未知字段 → 400 + `10001` + `details.field`；请求体**不是 JSON 对象** → `details.field = "body"`；两种非法情形都**用例不被调用**                                                                                                                                                                         |
| `TC-AGENT-HTTP-5`  | 删除                  | 200；`data` 带 `changed` 与 `status`；幂等命中 → `changed = false`                                                                                                                                                                                                                                                                                                   |
| `TC-AGENT-HTTP-6`  | 创建版本              | 新建 → **201**，`data` 是 `AgentVersion`（`id` / `agent_id` / `version` / `status` / `created_at`）；**幂等命中 → 200**（状态码**动态**，不是永远 201）；缺 `manifest` → 400 + `details.field = "manifest"`；含 `dry_run` → `details.field = "dry_run"`（C-104）；`allow_breaking` 缺省 → `false`，显式 `true` → 透传，非法取值 → `details.field = "allow_breaking"` |
| `TC-AGENT-HTTP-7`  | 认证与授权            | `viewer` 列表 **200** / 更新 **403**（`required_action = agent:update`）/ 删除 **403**（`agent:delete`）/ 创建版本 **403**（`agent:version_create`）；`agent` 主体 → **401**                                                                                                                                                                                         |
| `TC-AGENT-HTTP-8`  | 路径参数              | 详情与更新的 `agent_id` 取自**路径**，不来自请求体                                                                                                                                                                                                                                                                                                                   |
| `TC-AGENT-HTTP-9`  | 详情的完整字段装配    | 能力 / 版本 / 依赖 / 端点 / 凭证到期时刻**逐字段**映射（含 `manifest_hash` / `deprecate_after` / `retire_after` / `changelog` / `adapter` / `contract_mode`）；没有部署绑定与接入端点 → `endpoints` / `deployment_id` / `latest_version` **整个不出现**；目录对象上未定义的字段同样**整个不出现**                                                                    |
| `TC-AGENT-HTTP-10` | 列表行的完整字段装配  | 指标齐备 → `qps` / `error_rate` / `p99_latency_ms` / `last_heartbeat_at` **四个都在**；指标缺备 → **四个都不出现**（不是 `null`）                                                                                                                                                                                                                                    |
| `TC-AGENT-HTTP-11` | 删除的幂等返回        | 重复删除 → 200，`data` **恰好**是 `{agent_id, changed: false, status: "deleted"}`                                                                                                                                                                                                                                                                                    |
| `TC-AGENT-HTTP-12` | 入参解析的边界        | 同一参数传两次 → 400 + `details.field`（过滤条件只接受单值）；`page` 非整数 / 小于 1 / 传两次 → 400 + `details.field = "page"`（**不静默纠正成 1**）；`allow_breaking=false` → 透传 `false`（不是"没传"）；请求体不是 JSON 对象 → `details.field = "body"`                                                                                                           |

> **规则 CT-56**：智能体目录的**删除是软删除**，且**必须**与"把引用它的部署置 `deprecated`"
> 在**同一个事务**里完成——只软删目录对象而让部署继续 `enabled`，会留下一个指向
> 已删除智能体的**活路由**。断言用例：`TC-AGENT-APP-8` / `TC-AGENT-REPO-5`。
>
> **规则 CT-57**：创建版本**只**产生版本。它**不得**创建部署、**不得**签发 Agent Key、
> **不得**做健康检查——那三件事是 `registerAgent` 的职责。断言用例：`TC-AGENT-APP-10 ~ APP-12`。
>
> **规则 CT-58**：`allow_breaking=true` **不是**绕过检测的开关，而是调用方对"我确认这是破坏性的"
> 的**显式声明**。平台在检测到破坏性差异而调用方未声明时**拒绝**该次提交；
> 调用方**无权**的 `developer` 角色即使声明了 `allow_breaking=true` 也**不得**放行
> （version-compat §8.2）。断言用例：`TC-AGENT-APP-12` / `TC-AGENT-HTTP-7`。
>
> **规则 CT-59**：创建版本的**成功状态码是动态的**——新建 **201**，幂等命中 **200**。
> 幂等由 `manifest_hash` 裁决（C-16 / C-98）：同 `agent` + 同 `version` + **同 hash**
> → 幂等成功（**不**新建版本）；同 `version` **不同 hash** → `20002 AGENT_VERSION_EXISTS`
> （HTTP 409）。契约**不得**把它写成"永远 201"。断言用例：`TC-AGENT-APP-11` /
> `TC-AGENT-HTTP-6`。
>
> **规则 CT-60**：**未定义的字段整个不出现**，而不是出现为 `null`。
> 这条对**响应**与**请求体**同时成立：请求体带未知字段 → `10001`（**不**静默忽略，
> 否则调用方以为自己传进去了）；响应里没值 → 该键**不出现**。断言用例：
> `TC-AGENT-HTTP-1` / `TC-AGENT-HTTP-4` / `TC-AGENT-HTTP-6` / `TC-AGENT-HTTP-9` /
> `TC-AGENT-HTTP-10` / `TC-AGENT-HTTP-12`。

### 11.9 凭证仓储的真实库联调（`TC-CRED-LIVE-*`）

§11.4 / §11.5 的四层用例断言的是**形状**（参数顺序、列名、状态机取值）。
它们用 `FakePool` 桩件，**没有**让 SQL 在真实 PostgreSQL 上跑过一次。

凭证是本平台**最不能出错**的一类数据：出向落的是信封密文、入向落的是 argon2id 哈希，
两边都受"明文永不落库"约束；轮换还各自带着**相反**的语义（出向立即作废旧密文 /
入向保留双活窗口）。于是有三个问题只有人眼读代码能回答：

① 轮换的**原子性**是不是真的（替换行违反 CHECK 时，旧行会不会被一起改掉）；
② 乐观锁**影响 0 行**是不是真的不插入新行；
③ RLS 与"认证前置例外策略"在真实库里是不是真的 fail-closed。

本节补上这一层：**真实数据库联调**。实现位置 `apps/api/test/live/credentials.live-check.ts`，
由 `tools/contract-check/run_all_gates.sh` 的 **L-15** 项执行（需要 Docker）。

脚本做什么：自起 **PostgreSQL 16** 容器 → 执行**真实 DDL**（`docs/data/database-ddl.sql`）→
播种两个租户的目录对象 → 用**应用角色**（`NOSUPERUSER NOBYPASSRLS`）连库，把
**真实用例 + 真实仓储 + 真实信封加密（`LocalEnvelopeCipher`）+ 真实 argon2id 签发
（`Argon2AgentKeyIssuer`）+ 真实审计落库**串起来 → 逐条断言**数据库里的实际行状态、
实际密文与实际审计行**。

| 层         | 实现位置                                       | 用例编号                   |
| ---------- | ---------------------------------------------- | -------------------------- |
| 端到端联调 | `apps/api/test/live/credentials.live-check.ts` | `TC-CRED-LIVE-1 ~ LIVE-14` |

| 编号              | 场景             | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-CRED-LIVE-1`  | 角色与 RLS 开关  | `pg_roles.rolsuper = false` 且 `rolbypassrls = false`；`pg_class.relrowsecurity = true` 且 `relforcerowsecurity = true`——两张凭证表都成立（ADR-0009）                                                                                                                                                                                                                        |
| `TC-CRED-LIVE-2`  | 出向创建落库     | `agent_credentials_outbound` 有一行：`ciphertext` 非空 BYTEA 且能按 AAD `tenant_id:credential_id` **解回明文**、`kek_id` 与配置一致、`secret_ref` 为 `secret://tenant/<tenant_id>/<credential_id>` 三段式；`audit_events` 恰一条 `credential.create`，`detail` 键集**恰好** `{credential_type, direction, key_prefix}`，且**全表**审计 JSON 里**不含**该明文（ADR-0006 §29） |
| `TC-CRED-LIVE-3`  | 出向轮换         | 旧行 `status = 'revoked'` 且 `revoked_at` 非空；新行 `status = 'active'`、`rotated_from` 指向旧行、`key_prefix` 为新前缀；返回的 `grace_until` 恒 `undefined`（SC-22）                                                                                                                                                                                                       |
| `TC-CRED-LIVE-4`  | 出向轮换原子性   | 替换行 `type` 违反 DDL CHECK → SQLSTATE `23514`；旧行**回滚后仍是 `active`**；替换行**不存在**                                                                                                                                                                                                                                                                               |
| `TC-CRED-LIVE-5`  | 出向轮换乐观锁   | 对已 `revoked` 的行轮换 → 仓储返回 `false`；该智能体的出向行数**不变**（不插入新行）                                                                                                                                                                                                                                                                                         |
| `TC-CRED-LIVE-6`  | 出向吊销         | `active` → `changed = true`；再次吊销 → `changed = false`；**直接调仓储**吊销已 `revoked` 的行 → 返回 `false`（影响 0 行 ≠ 成功，C-64）                                                                                                                                                                                                                                      |
| `TC-CRED-LIVE-7`  | 入向创建 + 轮换  | 行落库且 `scope = 'agent'`、`key_hash` / `key_lookup` 非空；审计 `detail` 键集**恰好** `{credential_type, direction, key_prefix}` 且**不含**明文；轮换后**旧行 `status` 仍是 `active`**、`expires_at` 被**缩短**到 `grace_until`；**新行继承**旧行的原到期时刻（轮换不延长也不缩短寿命）、`rotated_from` 指向旧行                                                            |
| `TC-CRED-LIVE-8`  | 入向轮换原子性   | 替换行违反 DDL 的**组合 CHECK**（`api_key` + `scope='tenant'` + `agent_id` 非空）→ `23514`；旧行 `expires_at` **未被缩短**；替换行**不存在**                                                                                                                                                                                                                                 |
| `TC-CRED-LIVE-9`  | 入向轮换乐观锁   | 对已吊销的行轮换 → 仓储返回 `false`；入向行数**不变**；替换行**不存在**                                                                                                                                                                                                                                                                                                      |
| `TC-CRED-LIVE-10` | 入向吊销         | 同 LIVE-6：两次用例调用 `true` / `false`；仓储对已吊销行返回 `false`                                                                                                                                                                                                                                                                                                         |
| `TC-CRED-LIVE-11` | 目录**全局**分页 | 两方向共 7 行、时间戳交错 → `total = 7`；三页切片**恰好**等于应用层**独立重算**的全局 `created_at DESC` 顺序；**第 1 页同时含两个方向**（若按方向各自分页，第 1 页只可能是 3 条出向）                                                                                                                                                                                        |
| `TC-CRED-LIVE-12` | 读模型即白名单   | 视图字段集**恒定**为 9 个展示字段；读模型实现里（**去掉注释后**）**不出现** `key_hash` / `key_lookup` / `ciphertext` / `secret_ref` / `kek_id`；应用角色带租户上下文直查**别的租户** → **0 行**                                                                                                                                                                              |
| `TC-CRED-LIVE-13` | 组合约束下沉到库 | 非法组合直接 INSERT → `23514`；合法组合（`bootstrap` + `scope='tenant'` + `agent_id` 为空）**可**落库                                                                                                                                                                                                                                                                        |
| `TC-CRED-LIVE-14` | 认证前置例外策略 | 未设 `app.tenant_id` / `app.key_lookup` 时按 `key_lookup` 反查 → **0 行**（fail-closed）；设成**正确**值 → **恰好 1 行**；设成**错误**值 → **0 行**                                                                                                                                                                                                                          |

> **规则 CT-61**：凭证仓储的 SQL **必须**在真实 PostgreSQL 16 上跑过一次才算"实现完成"——
> 桩件只能证明**形状**，不能证明**可执行**，更不能证明**原子性 / 乐观锁 / RLS / CHECK 约束**
> 在真实库里行为正确。联调脚本**必须**用**应用角色**（`NOSUPERUSER NOBYPASSRLS`）连接：
> 超级用户**绕过** RLS，用超级用户验证租户隔离等于什么都没验证。
>
> 断言本身也必须**做过变异检查**：改动被断言的那段生产代码，对应用例**必须变红**。
> 否则断言只是在复述实现——实现错了，断言会跟着一起错。
> 断言用例：`TC-CRED-LIVE-1` / `TC-CRED-LIVE-4` / `TC-CRED-LIVE-5` / `TC-CRED-LIVE-8` /
> `TC-CRED-LIVE-9` / `TC-CRED-LIVE-12` / `TC-CRED-LIVE-14`。

### 11.10 常驻进程保活与演示智能体契约测试（`TC-IDLE-WORKER-*` / `TC-DEMO-PATH-*`）

M1 的八条切片覆盖了「目录 + 凭证 + 观测态」，但 compose 里还有**两个常驻进程**与**一个演示智能体**。
它们的"契约"容易被忽略，而忽略的代价落在**运维判读**上：

① `worker-outbox` 与 `orchestration-worker` 的业务循环属于 **M4**
（[roadmap §5](../../roadmap/roadmap.md) 的「事件总线（outbox + at-least-once + 消费端幂等，C-58）」
与「Temporal 执行器」）。M1 不实现它们，但这两个进程是 compose 里**声明的常驻服务**：
启动完就退出的话，`docker compose ps` 显示的是 `exited (0)`，运维读到的是"服务自己退了"，
真相却是"业务循环还没写"。**空转保活**把这个区别显形：进程活着、日志里明说
"业务循环尚未实现"、心跳载荷只有白名单字段、不投递任何事件。

② 演示智能体（`agent-demo`）是**智能体**，不是平台组件：它对外实现平台 Agent 契约，
路径必须与注册用 Manifest 声明的**完全一致**（`runtime.health_path` / `runtime.invoke_path`）。
路径对不上，注册会以 `20008 HEALTH_CHECK_FAILED` 失败、调用会 404——
这不是实现细节，是**对外契约**。

| 层         | 实现位置                                                                                            | 用例编号                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 空转保活   | `apps/worker-outbox/test/idle-worker.test.ts`、`apps/orchestrator-service/test/idle-worker.test.ts` | `TC-IDLE-WORKER-1 ~ 5`（两个进程**同一组**编号：组件相同、待办事项不同） |
| 演示智能体 | `apps/agent-demo/test/server.test.ts`                                                               | `TC-DEMO-PATH-1 ~ 8`、`TC-DEMO-CAP-1 ~ 2`                                |

| 编号               | 场景                    | 断言                                                                                                                        |
| ------------------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `TC-IDLE-WORKER-1` | 进程不自己退出          | `onModuleInit()` 后 `jest.getTimerCount() === 1`（事件循环有活干）——进程不会以 exit 0 结束                                  |
| `TC-IDLE-WORKER-2` | 明说"没实现"            | 启动时**恰好一条** `warn`，载荷含 `pendingWork`（待办事项）与 `milestone`（归属里程碑）                                     |
| `TC-IDLE-WORKER-3` | 心跳载荷白名单          | 每 `heartbeatMs` 一条 `debug`；载荷键集**恰好** `{milestone, pendingWork}`——不含环境信息、连接串、密钥材料（ES-61）         |
| `TC-IDLE-WORKER-4` | 退出不留句柄            | `onModuleDestroy()` 后 `jest.getTimerCount() === 0`                                                                         |
| `TC-IDLE-WORKER-5` | 装配即注册              | 根模块的 `providers` 里**含** `IdleWorker`——否则装配起来仍是一个会立刻退出的空进程                                          |
| `TC-DEMO-PATH-1`   | 健康路径                | `GET /healthz` → 200，响应包络字段集**恒定 6 项**（C-18）                                                                   |
| `TC-DEMO-PATH-2`   | 心跳路径                | `GET /heartbeat` → 200，`code = 0`                                                                                          |
| `TC-DEMO-PATH-3`   | 调用路径                | `POST /v1/invoke` → 200，`data.echo` 等于请求体                                                                             |
| `TC-DEMO-PATH-4`   | 空体                    | `POST /v1/invoke` 无体 → 等价于空对象                                                                                       |
| `TC-DEMO-PATH-5`   | 非法 JSON               | → 400 + `INVALID_JSON`                                                                                                      |
| `TC-DEMO-PATH-6`   | 旧路径已下线            | `/health` 与 `/invoke` → **404**（Manifest 声明的是 `/healthz` 与 `runtime.invoke_path`）                                   |
| `TC-DEMO-PATH-7`   | 未知路径                | → 404 + `NOT_FOUND`                                                                                                         |
| `TC-DEMO-PATH-8`   | 包络常量                | `envelope()` 产出的键集**恰好** 6 项                                                                                        |
| `TC-DEMO-CAP-1`    | 能力 `summarize_clause` | `POST /v1/invoke` 带 `capability=summarize_clause` → `data.result` 是**非空字符串**（符合 Manifest 声明的 `output_schema`） |
| `TC-DEMO-CAP-2`    | 能力 `review_contract`  | `POST /v1/invoke` 带 `capability=review_contract` → `data.issues` 是**对象数组**（符合 Manifest 声明的 `output_schema`）    |

> **规则 CT-62**：compose 里**声明的常驻服务**必须**活着**，且在业务循环未实现时**明说**未实现。
> "进程活着但什么都不做"与"进程启动完就退出"都是**运维误判源**：前者靠显式告警 + 白名单心跳消除，
> 后者靠装配即注册（`TC-IDLE-WORKER-5`）消除。
>
> **规则 CT-63**：演示智能体必须实现 Manifest 声明的路径（`runtime.health_path` / `runtime.invoke_path`）
> **加**平台约定的心跳探测路径，且**契约改版后旧路径必须不再提供**。
> 留着旧路径（`/health`）会让"平台探的是哪个路径"退化成口头约定，路径漂移无法被发现——
> 注册会以 `20008 HEALTH_CHECK_FAILED` 失败、调用会 404，两处症状指向同一个根因。
>
> **规则 CT-67**：演示智能体必须**实现它自己声明的 `output_schema`**。
> 平台在调用后按能力声明的 `output_schema` 校验智能体返回值，不符即
> `30013 OUTPUT_SCHEMA_VIOLATION`（HTTP 502）——一个"什么都回显"的智能体
> 过不了自己声明的契约；这类缺陷**只有真链路调用才会暴露**，
> 因此 `TC-DEMO-CAP-1/2` 必须与真链路联调（`check_demo_flow.py`）一起看。
>
> **注**：`runtime.invoke_path` 的**取值**由智能体自定（官方 Manifest 样例见
> `docs/contracts/samples/agent-manifest/valid/`），它属于**智能体侧**命名空间，
> 与迁移表里的**平台侧**旧端点不是一回事。
> 所以本节一律用**字段名**引用该路径——否则"旧路径清零"门禁（AI-C7，按反引号字面量扫描）
> 会把智能体侧的路径误判成平台侧旧端点。

另外两项**栈级**自检（`ST-*` / `DF-*`）不在 `TC-` 命名空间里（它们是门禁规则编号，与 `CS-1~6` / `ID-1~5` 同级）：
`tools/contract-check/check_stack_up.py`（`ST-1~ST-9`：容器态 + **宿主侧**端点探针）与
`tools/contract-check/check_demo_flow.py`（`DF-1~DF-11`：取令牌 → 列智能体 → 注册 → 建入向凭证 →
心跳 → **建出向凭证 → 同步调用 → 异步受理 → 轮询到终态**）。
两者都需要**整套栈已经起好**，用 `AGENTVISOR_RUN_STACK=1` 显式打开。

| 编号    | 场景       | 断言（实测结论）                                                                                           |
| ------- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| `DF-1`  | 取令牌     | HTTP 200，拿到 `access_token`                                                                              |
| `DF-2`  | 令牌 claim | `iss` / `aud` 与 `.env` 的 `AUTH_OIDC_ISSUER` / `AUTH_OIDC_AUDIENCE` 一致                                  |
| `DF-3`  | 租户 claim | `tenant_id` claim 与库里租户一致（否则权限判定处拿不到项目 → `40001`）                                     |
| `DF-4`  | 列智能体   | HTTP 200，`data.total` 可读                                                                                |
| `DF-5`  | 注册智能体 | HTTP 201（首次）或 200 + `idempotent=true`（重跑），`data.agent_id` 非空                                   |
| `DF-6`  | 建入向凭证 | HTTP 201，`key` 前缀 `ak_`（智能体 → 平台方向的 Agent Key）                                                |
| `DF-7`  | 心跳       | HTTP 200，`data.next_heartbeat_in_sec` 非空                                                                |
| `DF-8`  | 建出向凭证 | HTTP 201，`key` 前缀 `sk_`（平台 → 智能体方向）——**调用前必须先建好**，否则调用是 `401 / 20003`            |
| `DF-9`  | 同步调用   | HTTP 200 + `code=0`，`data.result` 是**非空字符串**（符合 Manifest 声明的 `output_schema`）                |
| `DF-10` | 异步受理   | HTTP 200，`data.task_id` 非空（`TaskAccepted`）                                                            |
| `DF-11` | 异步终态   | 轮询 `GET /v1/tasks/{task_id}` 至终态 `succeeded`，`data.result.issues` 是**数组**（符合 `output_schema`） |

> **规则 CT-68**：**开发库的 schema 必须与基线快照一致**，否则真链路会在真库上炸。
> 本轮实测抓到过一个真实漂移：基线在"再生成窗口"内（N-42）被重新生成，
> 新增了 `tasks` 的 C-108 列（`agent_id` / `version_id` / `capability` / `caller_id` /
> `trace_id` / `request_id` / `request_payload`），
> 而**已存在的开发库**仍是旧结构——异步受理当场报
> `column "agent_id" of relation "tasks" does not exist`（HTTP 500）。
> 因此：① 基线变更后**必须重建开发库**（[本地开发 §5](./../local-dev.md) 的重建步骤），
> ② 重建后跑 `ddl-smoke-test.sql`（20 条全 PASS）再跑本节的 `DF-1~DF-11`。

---

### 11.11 运行期切片的真实依赖联调（`TC-RUNTIME-LIVE-*`）

M2 的用例层与仓储层此前只有单测。单测能断言**分支**（选路顺序、状态机迁移、
错误归一化），却断言不了三件真正会出事的事：

① **装配是不是真的接上了**——Nest 的依赖注入靠 `design:paramtypes` 反射元数据，
少一个 `@Inject` 就会在启动时炸，或者更糟：**静默注入 `undefined`**，启动成功、
调用时才崩；
② **SQL 在真实 PostgreSQL 16 上能不能跑**——RLS 会不会挡、CHECK 会不会因为一个
字段没填而拒绝写入、**占位符个数对不对**（少一个 `$n` 只有真库会炸）；
③ **平台与智能体之间那一跳**——出向签名（C-111）、凭证头、SSE 帧格式。

本节补上这一层：**真实依赖联调**。实现位置 `apps/api/test/live/runtime.live-check.ts`，
由 `tools/contract-check/run_all_gates.sh` 的 **L-18** 项执行（需要 Docker）。

脚本做什么：自起 **PostgreSQL 16** + **Redis 7** + **MinIO** 三个容器（端口全随机，
**不依赖宿主 compose 栈**）→ 执行**真实 DDL**（`docs/data/database-ddl.sql`）→
播种两个租户（租户 A 的项目 P1 有角色、P2 无角色；租户 B 独立）→ 起一个**进程内**
HTTP 桩智能体 → 装起**真实的 `RuntimeModule`**（只覆盖 `PRINCIPAL_RESOLVER` 一个令牌，
用来在请求头里切换租户与用户）→ 发**真实 HTTP 请求** → 逐条断言**数据库里的实际行**
与**实际响应体**。

| 层         | 实现位置                                   | 用例编号                      |
| ---------- | ------------------------------------------ | ----------------------------- |
| 端到端联调 | `apps/api/test/live/runtime.live-check.ts` | `TC-RUNTIME-LIVE-1 ~ LIVE-17` |

| 编号                 | 场景             | 断言（具体到字段与码值）                                                                                                                                                                        |
| -------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-RUNTIME-LIVE-1`  | 同步调用         | HTTP 200；包络键集**恰好** 6 项 `{code,data,message,request_id,timestamp,trace_id}`（C-18）；`data` 为业务结果；`call_records` 落一行 `result = 'success'`、`call_kind = 'sync'`                |
| `TC-RUNTIME-LIVE-2`  | 出向签名与凭证   | 桩智能体**独立重算** C-111 签名（`METHOD\n目标\n时间戳\nsha256hex(body)`）与平台发出的**一致**；出向凭证头带正确明文；平台标识头（`traceparent` / `X-Platform-Trace-Id` / `X-Agent-Key`）齐备   |
| `TC-RUNTIME-LIVE-3`  | 智能体业务错误   | 智能体返回 200 + 非 0 code → 平台侧 **非 2xx** + **同一码位**（C-53 / C-12）；`call_records` 落 `result = 'biz_error'`                                                                          |
| `TC-RUNTIME-LIVE-4`  | 智能体返回非法体 | 非法 JSON → **502** + `30005 AGENT_BAD_RESPONSE`；`call_records` 落 `result = 'platform_error'`                                                                                                 |
| `TC-RUNTIME-LIVE-5`  | 未声明的能力     | 调用未在 Manifest 声明的能力 → **404** + `30014 CAPABILITY_NOT_FOUND`                                                                                                                           |
| `TC-RUNTIME-LIVE-6`  | 不支持流式       | 对 `supports_stream = false` 的能力开流 → **400** + `30007 STREAM_UNSUPPORTED`                                                                                                                  |
| `TC-RUNTIME-LIVE-7`  | 异步受理         | HTTP 200；`data` 键集**恰好** `{poll_url,status,task_id}`；`tasks` 行落库且 `status = 'pending'`                                                                                                |
| `TC-RUNTIME-LIVE-8`  | 轮询器执行       | `pollOnce()` 后任务 `succeeded` / `progress = 100` / 结果**内联**在 `tasks.result`；`call_records` 落一行 `call_kind = 'async'`、`result = 'success'`                                           |
| `TC-RUNTIME-LIVE-9`  | 结果外置         | 结果 > 256KB → `tasks.result = {"__ref":"s3://<bucket>/<project>/<task>/result.json"}`（C-56）；该对象**能读回**且字节数 > 256KB                                                                |
| `TC-RUNTIME-LIVE-10` | 失败任务查询     | 任务失败 → `GET /v1/tasks/{id}` **仍返回 HTTP 200**；失败信息在 `data.status = 'failed'` / `data.error_code`（AI-21 / I-17）                                                                    |
| `TC-RUNTIME-LIVE-11` | 取消与重复取消   | 取消 `pending` 任务 → `canceled`；**重复取消** → 幂等 200 且 `finished_at` **不变**（§6.1 / I-15）                                                                                              |
| `TC-RUNTIME-LIVE-12` | 取消终态任务     | 取消已 `succeeded` 的任务 → **409** + `30011 TASK_CANCELED`                                                                                                                                     |
| `TC-RUNTIME-LIVE-13` | 同租户越权       | 同租户但**无该项目角色** → **403** + `40001 PROJECT_FORBIDDEN`（不得用 404 掩盖 403）                                                                                                           |
| `TC-RUNTIME-LIVE-14` | 跨租户访问       | 租户 B 访问租户 A 的任务 → **404** + `30012 TASK_NOT_FOUND`（RLS 视野外即"不存在"）                                                                                                             |
| `TC-RUNTIME-LIVE-15` | 幂等             | 同 `Idempotency-Key` + 同 body 重放 → 返回**同一结果**（键序无关的结构相等）且**不产生**新的 `call_records` 行；同键**不同** body → **409** + `10010 IDEMPOTENCY_KEY_CONFLICT`                  |
| `TC-RUNTIME-LIVE-16` | 流式调用         | SSE 帧序列**恰好** `start` → `delta` → `delta` → `end`；每帧带 `span_id`，`trace_id` 被平台**改写为平台自己的**（与上游的不同）；`call_records` 落 `call_kind = 'stream'`、`result = 'success'` |
| `TC-RUNTIME-LIVE-17` | RLS 兜底         | 应用角色（`NOSUPERUSER NOBYPASSRLS`）跨租户 `UPDATE` → **影响 0 行**；带 `app.tenant_id` 与不带**都是** 0 行（ADR-0009）                                                                        |

> **规则 CT-65**：运行期切片的**装配与 SQL**必须**在真实 PostgreSQL 16 上跑过**才算"实现完成"。
> 桩件只能证明**形状**，不能证明**可执行**。特别是 **SQL 占位符个数**——
> `INSERT` 的列数、占位符数、参数数三者必须相等，少写一个 `$n` 在桩件里**不会**报错，
> 只有真库会报 `INSERT has more expressions than target columns`。
> 联调**必须**用**应用角色**（`NOSUPERUSER NOBYPASSRLS`）连接：超级用户**绕过** RLS，
> 用超级用户验证租户隔离等于什么都没验证。
>
> **配套守卫**：`apps/api/test/support/fakes.ts` 的 `FakePool` 在**每一条** SQL 上
> 断言"占位符数 === 参数数"。这条守卫是**通用网**——它对**所有**被单测覆盖的仓储生效，
> 于是"少写一个 `$n`"这类缺陷在**单测层**就会变红，不必等到真库。
> 用例：`TC-RUNTIME-REPO-5` / `TC-RUNTIME-REPO-6`（列数 === 占位符数 === 参数数）。
>
> **断言本身也必须**做过**变异检查**：改动被断言的那段生产代码，对应用例**必须变红**。
> 用例：`TC-RUNTIME-LIVE-1` / `TC-RUNTIME-LIVE-4` / `TC-RUNTIME-LIVE-7` / `TC-RUNTIME-LIVE-9` /
> `TC-RUNTIME-LIVE-13` / `TC-RUNTIME-LIVE-15` / `TC-RUNTIME-LIVE-17`。

> **执行方式（与 L-9 / L-15 的差别）**：本脚本用 `ts-node -T` 而**不是** `pnpm exec tsx`。
> `tsx`（esbuild）**不发射** `emitDecoratorMetadata`，NestJS 的构造注入因此拿不到
> `design:paramtypes`——`InvokeController` / `TaskController` 的构造器**没有** `@Inject`，
> 会直接报 "can't resolve dependencies of the InvokeController(?)"。
> `ts-node -T`（transpileOnly）**仍然发射**，于是这里能驱动**真实**的 DI 图，装配缺陷无处藏身。
> `apps/api/test/live/deployment-state.live-check.ts` 因此要手工 `Reflect.defineMetadata` 打补丁。
>
> ```bash
> node node_modules/ts-node/dist/bin.js -T -P apps/api/tsconfig.json \
>   apps/api/test/live/runtime.live-check.ts
> ```

> **工作区包必须先构建**：live-check 脚本 import 的是**工作区包**（`@agentvisor/*`），
> 而这些包的 `exports` 指向 `dist/index.js`——`dist/` 被 `.gitignore` 排除，
> **全新 clone 的工作区里并不存在**。因此门禁脚本在跑 live-check **之前**先执行
> `pnpm --filter "./packages/*" build`：不构建的话，L-18 用 ts-node 解析裸模块名
> （`@agentvisor/logger`）会落到 `node_modules → exports → dist/index.js`，
> 直接报 `MODULE_NOT_FOUND`。
> （L-9 / L-15 / L-19 用 `tsx`，`tsx` 会读根 `tsconfig.json` 的 `paths`
> 把 `@agentvisor/*` 映射到 `packages/*/src`，所以它们直接跑源码，不受影响。）

> **已发现的真实缺陷**（本节第一次运行时即命中，现已修复）：
> `PostgresTaskRepository.create` 的 `INSERT` 写了 **21** 列、传 **21** 个参数，
> 却列了 **22** 个占位符（`$1 ~ $22`）——真实 PostgreSQL 直接拒绝
> （`INSERT has more expressions than target columns`，SQLSTATE `50001`），
> 于是**整条异步链路**（受理 / 轮询 / 取消 / 查询）都是坏的。
> 单测之所以没抓到：原有断言只检查了 SQL **包含** `INSERT INTO tasks` 与若干参数，
> **没有**检查**个数**。修复后补了两条防线——生产代码改对，`FakePool` 的通用守卫补上。

---

### 11.12 M2 运行期切片的分层用例（`TC-INVOKE-APP-*` / `TC-TASK-APP-*` / `TC-STREAM-APP-*` / `TC-*-DOM-*` / `TC-RUNTIME-REPO-*`）

M2 的运行期切片按**分层**铺开：领域层（纯 TS，无 I/O）→ 应用层（用例，
依赖桩端口）→ 基础设施层（真实 SQL / Redis / S3 / HTTP）。每个系列对应
**一个**实现文件，一一对应，便于"哪条契约由哪段代码保证"反查。

| 系列                 | 实现位置                                                             | 条数 | 覆盖内容                                                                                                                                                                                                                                                                                                   |
| -------------------- | -------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-RL-DOM-*`        | `apps/api/test/domain/runtime-limits.test.ts`                        | 9    | 速率判定（D1/D2/D5 → `10006`）、details 与响应头口径（RQ-12）、长窗口配额与并发额度（→ `40007`）、请求体体积（D6 → `10007`）、智能体自身并发（→ `30006`）、有效阈值计算（RQ-04/RQ-08）、六种拒绝的码互不混用（RQ-14）、计数端口 `INCR` 口径                                                                |
| `TC-GRAY-DOM-*`      | `apps/api/test/domain/runtime-router.test.ts`                        | 6    | 单条候选 100% 命中、按 `weight` 归一化加权随机、权重为 0 不接流量、无可接流量部署、只在 `enabled` 部署间选路、权重区间与 DDL 一致（C-21）                                                                                                                                                                  |
| `TC-ADAPT-DOM-*`     | `apps/api/test/domain/runtime-agent-response.test.ts`                | 6    | 合法成功包络、智能体侧 200 + 非 0 code 被归一化、非法响应体判为 `malformed`、输出 schema 校验、包络字段集恒定（C-18）、`malformed` → `30005`                                                                                                                                                               |
| `TC-IDEM-DOM-*`      | `apps/api/test/domain/runtime-idempotency.test.ts`                   | 6    | 哪些端点认幂等键（AI-06）、键长校验（AI-07）、同键同体重放（AI-08）、同键不同体冲突（AI-09）、幂等窗口 24 小时（AI-10）、请求体摘要                                                                                                                                                                        |
| `TC-STREAM-DOM-*`    | `apps/api/test/domain/runtime-stream-protocol.test.ts`               | 9    | 首个事件必须是 `start`（I-S1）、不得二次 `start`（I-S3）、`delta.seq` 严格递增、缺 `seq` 视为断流、每事件带 `trace_id`+`span_id`、必须以 `end`/`error` 收尾（I-S2）、`ping` 不带 `seq`（I-S4）、收尾后不得再有事件、事件必填字段                                                                           |
| `TC-ASYNC-DOM-*`     | `apps/api/test/domain/runtime-task-lifecycle.test.ts`                | 6    | 终态判定、状态转移表、取消决策（§6.1）、`30011` 的 HTTP 语义、任务 24 小时上限（I-14）、任务标识在错误详情中可追溯                                                                                                                                                                                         |
| `TC-ASYNC-EXT-*`     | `apps/api/test/domain/runtime-result-externality.test.ts`            | 5    | 外置阈值常量、按 **UTF-8 字节数**判定（不是字符数）、阈值边界、引用格式、不可序列化的结果不炸掉判定（C-56）                                                                                                                                                                                                |
| `TC-TIMEOUT-DOM-*`   | `apps/api/test/domain/runtime-call-timeout.test.ts`                  | 4    | 三者取最小（Manifest / 部署 / 平台上限）、缺省值、非法值被忽略、结果被夹在合法区间内                                                                                                                                                                                                                       |
| `TC-INVOKE-APP-*`    | `apps/api/test/application/runtime-invoke.test.ts`                   | 15   | 同步调用成功、能力开关、参数校验、D1 项目级 QPS 超限 → `10006`、D2 计数键用反查出的 `agent_id`（RQ-18）、D4 在途异步任务数超限 → `40007`、智能体自身并发超限 → `30006`、D6 请求体超限 → `10007`、异步受理、幂等、选路失败的四种分流、智能体业务错误、上游响应非法、出向凭证缺失、凭证请求头名来自 Manifest |
| `TC-TASK-APP-*`      | `apps/api/test/application/runtime-task.test.ts`                     | 14   | 查询任务、任务不存在、任务失败时仍返回 200 语义的视图（AI-21）、取消 `pending`、取消幂等、取消终态（→ `30011`）、取消投递失败不阻断（C-42）、执行器成功路径、大结果外置、执行器失败路径、终态任务不重复执行、24 小时上限、释放 D4 在途额度、锁定受理时的部署（C-109）                                      |
| `TC-STREAM-APP-*`    | `apps/api/test/application/runtime-stream.test.ts`                   | 11   | 能力不支持流式（→ `30007`）、D3 项目级并发流连接数、正常流转发、上游协议违规、上游断流、流结束后的副作用、D2 计数键、客户端断开、参数校验、D6 请求体体积、上游流打开失败                                                                                                                                   |
| `TC-HTTP-CLIENT-*`   | `apps/api/test/infrastructure/http-outbound-agent.client.test.ts`    | 8    | 同步调用、非 2xx 由应用层归一化、传输失败、超时、流式调用、取消在途请求、出向签名（C-111）、凭证注入                                                                                                                                                                                                       |
| `TC-RUNTIME-REPO-*`  | `apps/api/test/infrastructure/postgres-runtime.repositories.test.ts` | 10   | SQL 纪律（无 `SELECT *`、每条带 `tenant_id`）、路由候选集、能力声明、按部署 ID 取路由、调用记录落库、任务落库、任务读取、任务状态迁移的乐观锁、任务归属反查、出向凭证解析                                                                                                                                  |
| `TC-COUNTER-REDIS-*` | `apps/api/test/infrastructure/redis-invocation-counter.test.ts`      | 5    | 窗口计数、计数键带前缀、水位（gauge）、键隔离、**fail-closed**                                                                                                                                                                                                                                             |
| `TC-STORAGE-S3-*`    | `apps/api/test/infrastructure/s3-task-result.store.test.ts`          | 4    | 目标地址、签名、返回引用、失败映射（C-56）                                                                                                                                                                                                                                                                 |
| `TC-SCHED-*`         | `apps/api/test/infrastructure/task-poller.scheduler.test.ts`         | 5    | 定时轮询、不重叠、失败不中断、唤醒、可关闭                                                                                                                                                                                                                                                                 |

> **说明**：`TC-RUNTIME-REPO-5` / `TC-RUNTIME-REPO-6` 除业务断言外，还额外断言
> **「INSERT 的列数 === 占位符数 === 参数数」**——这是 `FakePool` 的**通用守卫**
> （`apps/api/test/support/fakes.ts` 的 `assertPlaceholderCount`）在运行期仓储上的落点。
> 该守卫对**所有**被单测覆盖的仓储生效，"少写一个 `$n`" 在单测层就会变红。

---

### 11.13 M3 观测读侧的切片用例（`TC-CALLQ-*` / `TC-CALLQ-HTTP-*` / `TC-CALLTRACE-SCOPE-*` / `TC-AUDQ-HTTP-*` / `TC-OBS-REPO-*`）

M3 的第一个垂直切片是**观测读侧**的三个端点：

| operationId       | 路径                                         | 权限点            | 路径类别 |
| ----------------- | -------------------------------------------- | ----------------- | -------- |
| `listCalls`       | `GET /v1/projects/{project_id}/calls`        | `call:read`       | B 类     |
| `getCallTrace`    | `GET /v1/calls/{trace_id}`                   | `call:trace_read` | C 类     |
| `listAuditEvents` | `GET /v1/projects/{project_id}/audit-events` | `audit:read`      | B 类     |

同样按**分层**铺开：应用层（用例，依赖桩端口）→ 接口层（端点表面 + 归属反查）→
基础设施层（真实 SQL 的形状）。

| 系列                   | 实现位置                                                                   | 条数 | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-CALLQ-*`           | `apps/api/test/application/call-query.usecase.test.ts`                     | 12   | 列表视图形状（契约键 `id`，**不含** `meta` / `input_size` / `output_size`）、分页元数据与 `has_next`、未定义的列落 `undefined` 而非 `null`、RP-06 数据范围（`invoker` → 强制 `caller_id = ctx.subject`）、角色叠加时取**收紧**的一侧（RP-06a）、客户端传入的 `caller_id` 不可覆盖、调用链反查与 404、span 按 `started_at` 升序、闭集枚举校验                                                                            |
| `TC-CALLQ-HTTP-*`      | `apps/api/test/observability/call-query.controller.test.ts`                | 14   | 包络恒定 6 字段、列表项形状、分页与过滤参数透传、CT-31（非法枚举 / 越界分页 / 未知参数 / 非法时间戳 → `10001` + `details.field` 且**用例不被调用**）、`call:read` 缺权 → `403 40004`、C 类路径的反查归属与鉴权顺序、`trace_id` 格式 → `10001`、`call:trace_read` 缺权 → `403 40004`                                                                                                                                     |
| `TC-CALLTRACE-SCOPE-*` | `apps/api/test/observability/call-trace-scope.test.ts`                     | 7    | 反查到归属项目、反查阶段 `ctx.project_id` 恒为空串（CT-51）、查不到 → `10004`（404，**不是** 403）、`trace_id` 格式非法 → `10001` 且**不查库**、缺参 → `10001`、格式常量与 openapi 的 pattern 一致                                                                                                                                                                                                                      |
| `TC-AUDQ-HTTP-*`       | `apps/api/test/observability/audit-query.controller.test.ts`               | 8    | 包络恒定 6 字段、审计项形状、过滤与分页参数透传、未知参数 → `10001`、`page_size` 越界 → `10001`、`developer` 无 `audit:read` → `403`、`operator` → `200`                                                                                                                                                                                                                                                                |
| `TC-OBS-REPO-*`        | `apps/api/test/infrastructure/postgres-observability.repositories.test.ts` | 14   | 调用流水列表：SQL 带 `tenant_id` + `project_id`、**不是** `SELECT *`、事务里设 `app.tenant_id`、`caller_id` 过滤落到 `WHERE`、各过滤条件都落到 SQL、无空 `AND`、总条数与行、可空列落 `undefined`；调用链：按 `trace_id` 查且按开始时间升序、归属反查按 `tenant_id` 收口、命中 / 未命中；审计事件：同样的 SQL 纪律、过滤条件落到 SQL、租户级事件（`project_id` 为 `NULL`）原样映射、`detail` 是对象、`created_at` 是 ISO |

> **规则 CT-69**（读侧也守 SQL 纪律）：**写侧**守了 `tenant_id` 条件与显式列清单，
> **不代表读侧可以省**——读侧漏掉租户条件就是**跨租户数据泄露**，比写错一行严重得多。
> 读侧仓储同样适用 ES-56（每条 SQL 带 `tenant_id`）与 ES-54（禁止 `SELECT *`）。

> **规则 CT-70**（读侧不再做二次脱敏）：脱敏发生在**写入之前**
> （`sanitizeAuditDetail`，ADR-0006 §29）。落库的 `detail` 已经是干净的；
> 读侧再脱一次会把"漏写"变成"读不到"，反而更难排查。
> 读侧只做**字段投影**，不做值级改写。

> **规则 CT-71**（`span_id` 的语义边界）：`getCallTrace` 返回的 `span_id`
> 是**平台自己的调用记录 id**（`call_…`），**不是** W3C 的 16 位十六进制 span id——
> 平台进程当前**没有**接入 OTel SDK（没有 tracer provider），落库的调用记录里
> 也就没有真实 span id。
>
> 所以本端点返回的是"**平台自己记录的调用**"，不是完整的分布式链路。
> 真正的 W3C 链路闭合（M3-7）依赖接入 trace 后端（Tempo / Jaeger）后另行补齐。
> 控制台渲染链路图用现在的形态已经够用。

> **规则 CT-72**（C 类路径的三步顺序）：`/v1/calls/{trace_id}` 的处理顺序**不能换**：
> **格式校验**（`10001`，在任何数据库访问之前）→ **反查归属**（查不到 → `10004`）→
> **鉴权**（没权限 → `40004`）。把后两步的结果混在一起，就等于用 404 掩盖越权探测——
> 调用方无法区分"链路不存在"与"链路存在但我无权"。

### 11.14 观测读侧的实栈联调（`OR-*`）

单测只能证明"过滤参数传对了"，证明不了"**别人的记录真的看不见**"。
M3 读侧因此配一份**实栈**脚本：`tools/contract-check/check_observability_read.py`——
跑在 `docker compose up -d` 起的整套栈上（真 PostgreSQL、真 Keycloak、真鉴权链、
真 `ObservabilityModule` 装配），由 `AGENTVISOR_RUN_STACK=1` 的门禁节触发。

| 编号       | 场景                           | 步骤                                                                        | 断言（具体到字段与码值）                                                                                                                                 |
| ---------- | ------------------------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OR-1~4`   | 取令牌与造数据                 | 取令牌 → 注册演示智能体 → 建出向凭证 → 同步调用                             | 令牌 HTTP 200；注册 200/201 且有 `agent_id`；出向凭证 201 且前缀 `sk_`；调用 200 且包络带 `trace_id`（`tr_` + 26 位 ULID）                               |
| `OR-5~7`   | 调用流水列表                   | `GET /v1/projects/{project_id}/calls`                                       | HTTP 200；包络恒定 6 字段；`items` 命中刚才那条 `trace_id`；`page`/`page_size`/`total`/`has_next` 齐备；列表项含 `id`/`capability`/`result`/`started_at` |
| `OR-8~9`   | 入参校验（CT-31）              | 传未知参数 `whoami` / 传非法枚举 `result=not_a_result`                      | HTTP 400 + `10001`；未知参数的 `details.field == "whoami"`                                                                                               |
| `OR-10`    | 分页                           | `?page=1&page_size=1`                                                       | `items` 长度 == 1；`has_next == (total > 1)`                                                                                                             |
| `OR-11~12` | 调用链详情                     | `GET /v1/calls/{trace_id}`                                                  | HTTP 200；`data.trace_id` 与请求一致；`spans` 非空；`span_id` 以 `call_` 开头（平台自己的记录 id，CT-71）且带 `capability`                               |
| `OR-13~14` | 404 / 403 不互相掩盖（CT-72）  | 传格式非法的 `trace_id` / 传格式合法但不存在的 `trace_id`                   | 格式非法 → 400 + `10001` + `details.field == "trace_id"`；不存在 → 404 + `10004`（**不是** 403）                                                         |
| `OR-15`    | 未认证                         | 不带 `Authorization` 头                                                     | HTTP 401 + `40002`                                                                                                                                       |
| `OR-16~20` | 审计事件列表与过滤             | `GET .../audit-events` + 按 `action` / `resource_id` 过滤                   | HTTP 200；`items` 非空且含 `action`/`resource_type`/`actor_id`/`created_at`；按 `created_at` 倒序；过滤后每一项都命中过滤条件                            |
| `OR-21~23` | **RP-06 数据范围**（真库夹具） | 插入一条 `caller_id` 属于他人的调用记录 → 把成员角色改成 `invoker` → 读列表 | 他人的记录**一条都看不到**；自己的记录可见；可见项的 `caller_id` 全部等于 `ctx.subject`                                                                  |
| `OR-24~25` | **RP-07 角色边界**             | 以 `invoker` 身份读调用链 / 读审计                                          | 两条都 HTTP 403 + `40004`（`invoker` 没有 `call:trace_read`，也没有 `audit:read`）                                                                       |
| `OR-26`    | 非成员项目                     | 用另一个 `project_id` 读列表                                                | HTTP 403 + `40001`（**不是** 404，也不是 200）                                                                                                           |

> **副作用与还原**：脚本会临时把演示成员的 `project_members.role` 改成 `invoker`，
> 并插入一条夹具调用记录；两者都在 `finally` 里**还原**（角色改回 `project_owner`、
> 夹具行删除）。角色是**表里的真源**（AS-11），所以改完立刻生效——
> 这也顺带证明了"权限判定不缓存"。

> **规则 CT-73**（门禁解析必须容忍脚注标记）：权限矩阵的单元格里可能带脚注
> （`✓※` = 有条件授予，见 §6 表下注释）。**带标记也算授予**——
> 否则脚注会把权限点从矩阵里悄悄抹掉，门禁就再也发现不了
> "文档有、代码没有"的漂移。
>
> 这不是假想问题：`✓※` 曾经把 `invoker` 的 `call:read` 抹掉，于是代码里
> 少了 `call:read` 也能"通过"门禁，而 RP-06 的数据范围过滤
> （`ListCallsUseCase.applyCallerScope`）实际上**永远不会被触发**——
> 实栈自检 `OR-23` 一跑就露馅。

> **规则 CT-74**（过滤类契约必须在真栈上被断言）：凡是"**按主体过滤**"
> 的契约（数据范围、角色边界、租户边界），单测只能证明参数正确，
> 证明不了"真的过滤了"。这类契约必须有一份**实栈**脚本，
> 在真数据库 + 真鉴权链上断言"**别人的记录一条都看不见**"。
> 单测的桩仓储会**配合**实现写错——桩里没有真实数据，过滤条件写反了也照样绿。

### 11.15 M3 告警管理的切片用例（`TC-ALERTRULE-*` / `TC-ALERT-*` / `TC-ALERT-REPO-*` / `TC-ALERT-HTTP-*` / `TC-ALERT-ASM-*`）

M3 的第二个垂直切片是**告警管理**：告警规则 CRUD + 告警实例列表 + 确认（ack）。
六个端点里**只有一个是 C 类路径**（`POST /v1/alerts/{alert_id}/ack`），
所以本切片同时覆盖 B 类（路径带 `project_id`）与 C 类（路径**不带** `project_id`、
**服务端反查归属**）两种路径类别。

| operationId       | 路径                                                     | 权限点              | 路径类别 |
| ----------------- | -------------------------------------------------------- | ------------------- | -------- |
| `listAlertRules`  | `GET /v1/projects/{project_id}/alert-rules`              | `alert_rule:read`   | B 类     |
| `createAlertRule` | `POST /v1/projects/{project_id}/alert-rules`             | `alert_rule:write`  | B 类     |
| `updateAlertRule` | `PATCH /v1/projects/{project_id}/alert-rules/{rule_id}`  | `alert_rule:write`  | B 类     |
| `deleteAlertRule` | `DELETE /v1/projects/{project_id}/alert-rules/{rule_id}` | `alert_rule:delete` | B 类     |
| `listAlerts`      | `GET /v1/projects/{project_id}/alerts`                   | `alert:read`        | B 类     |
| `ackAlert`        | `POST /v1/alerts/{alert_id}/ack`                         | `alert:ack`         | C 类     |

同样按**分层**铺开：应用层（用例，依赖桩端口）→ 接口层（端点表面 + 归属反查）→
基础设施层（真实 SQL 的形状）→ 装配层（依赖图闭合）。

| 系列              | 实现位置                                                              | 条数 | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------- | --------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ALERTRULE-*`  | `apps/api/test/application/alert-rule.usecase.test.ts`                | 17   | 规则列表的分页元数据与 `has_next` 计算、落库 id 是 `alr_` 前缀、`expr` 由平台按 `metric` + `window_sec` **预置**并展开窗口、`created_by` 取自 `ctx.subject`（R-03）、省略 `channels` / `enabled` 时的默认值、监控目标不存在 → `10001`（`details.field=target_id`）、非法渠道 → `10001`、比率类阈值越界时**用例不被调用**、三个动作各写一条审计（`alert_rule.create` / `.update` / `.delete`）                                                                                                                                                                                                                                                                                                           |
| `TC-ALERT-*`      | `apps/api/test/application/alert.usecase.test.ts`                     | 10   | 告警实例列表的视图形状与分页、过滤条件原样透传、`firing` → `acked` 的状态转移与 `ack_by` / `ack_at`、ack **不**改 `started_at`（R-24）、审计 `alert.ack` 的 detail 键（`rule_id` / `severity` / `metric` / `threshold`）、**重复 ack 幂等且不重复写审计**（R-23 / R-41）、终态 `resolved` 再 ack → `10005`（409）、不存在 → `10004`（404）、并发窗口里"已被别人 ack"与"已被恢复"两种走向                                                                                                                                                                                                                                                                                                                |
| `TC-ALERT-REPO-*` | `apps/api/test/infrastructure/postgres-alerting.repositories.test.ts` | 24   | 规则仓储：SQL 带 `tenant_id` + `project_id` 条件、**不是** `SELECT *`、按创建时间倒序 + offset 分页、`NUMERIC` 阈值**转成 number**、渠道序列化成 JSONB、插入的列数与参数数一一对应、更新用 `RETURNING`（未命中返回 `null` 而不是"更新 0 行却当成功"）、删除带租户 + 项目条件、级联计数按租户 + 项目 + `rule_id` 收口、事务里设了租户上下文；目标存在性：`agent` 按本项目部署判定、`deployment` 按部署 id 判定、`project` 恒存在不查库；实例仓储：过滤条件落到 SQL、没有过滤条件时**不出现空的 `AND`**、可空列落 `undefined`、ack 的 `UPDATE` **排除已终结实例**并用 `COALESCE` 保留首个确认人；归属反查：按 `tenant_id` + `id` 反查（反查阶段**没有**项目上下文）、查不到返回 `null`（= 404，不是 403） |
| `TC-ALERT-HTTP-*` | `apps/api/test/alerting/alerting.controller.test.ts`                  | 23   | 包络恒定 6 键、分页默认值 `page=1` / `page_size=20`、未知查询参数 → `400 10001` 且**用例不被调用**、`page_size` 超上限（> 200）→ `400 10001`、创建 → `201`、**请求体带 `expr` 被拒**（R-07）、未知请求体字段 / 缺必填 / 非法枚举 / 非数字 `threshold` → `400 10001`、更新 → `200` 且 `rule_id` 透传、删除 → `200` 且带级联计数、规则不存在 → `404 10004`、告警实例列表 → `200`、非法 `status` → `400 10001`、ack → `200`、终态 ack → `409 10005`、未知告警 → `404 10004`、角色边界（`viewer` 无写 / 无 ack；`operator` 有 ack 但**无** `alert_rule:delete`）                                                                                                                                            |
| `TC-ALERT-ASM-*`  | `apps/api/test/alerting/alerting.module.test.ts`                      | 9    | 模块能编译并启动（缺一个 provider 就在这里炸）、反查注册表是**共享单例**、六个端点已挂载在路由表里（含 C 类的 `/v1/alerts/{alert_id}/ack`）、注册表里有 `alert` 反查器（AI-02 / R-25）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

> **规则 CT-75**（表达式由平台预置，用户**不可**传入）：`expr` 在 API 层是**只读**字段，
> 请求体里带上 `expr` 直接 `10001`（`details.field = "expr"`）。
> 平台按 `metric` + `window_sec` 预置表达式，并在**写入时**把窗口占位符展开成
> `[5m]` 这样的具体区间——库里**不允许**残留 `[WINDOW]`。
> 这样"用户改坏了表达式"这件事在源头就不可能发生。

> **规则 CT-76**（ack 的幂等是"**不写第二条审计**"）：重复确认返回 **200**，
> 但**不新增** `alert.ack` 审计行，也**不覆盖**第一个接手人
> （SQL 侧用 `COALESCE(ack_by, …)`）。
> 审计行的语义是"**有人接手了这条告警**"，第二个人点确认**没有产生新事实**，
> 写一条新审计只会让"这个告警被几个人点过"变成噪音。
> 相应地，对**终态**（`resolved`）实例再 ack 必须回 `10005`（409），
> 而不是"静默成功"——终态不可复活（R-22）。

> **规则 CT-77**（告警实例**不存规则副本**）：`alerts` 表**没有** `metric` /
> `threshold` / `expr` 列。审计详情里的 `metric` 与 `threshold` 是在 ack 的**那一刻**
> 从规则读出来写进审计的（R-02）。规则改了，历史告警的指标口径不会跟着漂。

> **规则 CT-78**（告警管理的 SQL 与装配必须在**真实库**上跑过）：联调**必须**用
> 应用角色（`NOSUPERUSER NOBYPASSRLS`），断言**必须**在真库上做过变异检查；
> "重复 ack 只写一条审计"这类**跨请求状态**契约，单测证明不了，
> 必须在实栈脚本里断言。

### 11.16 告警管理的真实库联调（`TC-ALERT-LIVE-*`）与实栈自检（`AL-*`）

单测证明不了"`NUMERIC` 阈值回读成字符串"这类**只在真库上出现**的坑，
也证明不了"重复 ack 只写一条审计"这种**跨请求状态**。
所以本切片配两套脚本：

| 编号                 | 脚本                                        | 跑在哪                                                     | 条数 |
| -------------------- | ------------------------------------------- | ---------------------------------------------------------- | ---- |
| `TC-ALERT-LIVE-1~14` | `apps/api/test/live/alerting.live-check.ts` | 脚本**自起** PostgreSQL 16 容器 + 应用角色（不走 compose） | 14   |
| `AL-1~23`            | `tools/contract-check/check_alerting.py`    | **已 up 的整套栈**（真 Keycloak + 真鉴权链）               | 23   |

#### 真实库联调（`TC-ALERT-LIVE-*`）

| 编号               | 场景                 | 断言（具体到字段与码值）                                                                                                                                                                                |
| ------------------ | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ALERT-LIVE-1`  | 应用角色属性         | `pg_roles.rolsuper = false` 且 `rolbypassrls = false`                                                                                                                                                   |
| `TC-ALERT-LIVE-2`  | 创建规则的落库形态   | HTTP **201**；id 以 `alr_` 开头；库里 `expr` 含 `[5m]` 且**不含** `[WINDOW]`；`channels` 是 JSONB 数组 `["console","email"]`；`threshold = 0.05`                                                        |
| `TC-ALERT-LIVE-3`  | 阈值回读是**数字**   | 列表 HTTP 200；`items[].threshold` 是 `number`（**不是** NUMERIC 字符串）；`total ≥ 1`                                                                                                                  |
| `TC-ALERT-LIVE-4`  | 更新后 `expr` 重预置 | HTTP 200；响应 `severity = critical`；库里 `expr` 含 `[1m]` 与 `agent_call_total` 且**不含** `[WINDOW]`；库里 `severity` 同步                                                                           |
| `TC-ALERT-LIVE-5`  | 目标存在性（放行）   | `target_type = agent` 且目标在本项目**有部署** → HTTP **201**                                                                                                                                           |
| `TC-ALERT-LIVE-6`  | 目标存在性（拒绝）   | `target_type = agent` 但目标在本项目**无部署** → HTTP **400** + `10001` + `details.field = "target_id"`                                                                                                 |
| `TC-ALERT-LIVE-7`  | 告警实例列表与过滤   | `?status=firing` → HTTP 200；`total = 1`；`items[0].id` 是夹具里那条；`items[0].status = "firing"`                                                                                                      |
| `TC-ALERT-LIVE-8`  | ack 的落库与审计     | HTTP 200；库里 `status = 'acked'`、`ack_by` 与 `ack_at` 非空；**`started_at` 未变**；有 **1** 条 `alert.ack` 审计，`resource_type = 'alert'`，detail 带 `rule_id` / `severity` / `metric` / `threshold` |
| `TC-ALERT-LIVE-9`  | 重复 ack 幂等        | HTTP 200；`ack_by` **不变**；`alert.ack` 审计行数**仍为 1**（R-41）                                                                                                                                     |
| `TC-ALERT-LIVE-10` | 终态 ack             | `resolved` 实例 → HTTP **409** + `10005`；该行内容**未被改动**                                                                                                                                          |
| `TC-ALERT-LIVE-11` | 跨租户 ack           | HTTP **404** + `10004`；**目标行未被改动**（"看不见"不等于"当成功"）                                                                                                                                    |
| `TC-ALERT-LIVE-12` | 删除规则与级联       | HTTP 200 + `cascade = 3`；告警实例随之删除；审计 `alert_rule.delete`                                                                                                                                    |
| `TC-ALERT-LIVE-13` | RLS 兜底             | 跨租户 `UPDATE` 影响 **0** 行                                                                                                                                                                           |
| `TC-ALERT-LIVE-14` | 写入端拒 `expr`      | 请求体带 `expr` → HTTP **400** + `10001` + `details.field = "expr"`                                                                                                                                     |

#### 实栈自检（`AL-*`）

跑在 `docker compose up -d` 起的整套栈上，由 `AGENTVISOR_RUN_STACK=1` 的门禁节触发。

| 编号    | 场景                     | 步骤                                                | 断言（具体到字段与码值）                                          |
| ------- | ------------------------ | --------------------------------------------------- | ----------------------------------------------------------------- |
| `AL-1`  | 取令牌                   | 用演示账号换令牌                                    | HTTP 200；拿到 `access_token`                                     |
| `AL-2`  | 创建规则（201）          | `POST .../alert-rules`                              | HTTP 201；`data.id` 以 `alr_` 开头；`created_by` 是演示用户 `sub` |
| `AL-3`  | `expr` 平台预置（R-07）  | 读回刚建的规则                                      | `expr` 含 `[5m]` 且**不含** `[WINDOW]`                            |
| `AL-4`  | 请求体带 `expr` → 400    | 在创建体里塞 `expr`                                 | HTTP 400 + `10001` + `details.field = "expr"`                     |
| `AL-5`  | 未知请求体字段 → 400     | 在创建体里塞 `whoami`                               | HTTP 400 + `10001` + `details.field = "whoami"`                   |
| `AL-6`  | 非法枚举 → 400           | `metric = "not_a_metric"`                           | HTTP 400 + `10001` + `details.field = "metric"`                   |
| `AL-7`  | 规则列表（200）          | `GET .../alert-rules`                               | HTTP 200；`items` 含刚建的那条；包络恒定 6 字段                   |
| `AL-8`  | 分页元数据               | 读 `data.page` / `page_size` / `total` / `has_next` | 四项齐备；`page = 1`、`page_size = 20`                            |
| `AL-9`  | 未知查询参数 → 400       | `GET .../alert-rules?whoami=1`                      | HTTP 400 + `10001` + `details.field = "whoami"`                   |
| `AL-10` | 更新规则（200）          | `PATCH .../alert-rules/{id}`                        | HTTP 200；`expr` 换成新 `metric` 的模板                           |
| `AL-11` | 告警实例夹具             | 直接 `psql` 插两条实例（`firing` / `resolved`）     | 两条夹具插入成功（引擎尚未实现，这里**只造数据、不造结论**）      |
| `AL-12` | 告警实例列表（200）      | `GET .../alerts`                                    | HTTP 200；`items` 命中两条夹具                                    |
| `AL-13` | 列表过滤                 | `GET .../alerts?status=firing`                      | HTTP 200；只剩 `firing` 那一条                                    |
| `AL-14` | 非法枚举 → 400           | `GET .../alerts?status=not_a_status`                | HTTP 400 + `10001` + `details.field = "status"`                   |
| `AL-15` | ack（200）               | `POST /v1/alerts/{id}/ack`                          | HTTP 200；`status = "acked"`；`ack_by` 是演示用户 `sub`           |
| `AL-16` | ack 幂等（R-23）         | 再 ack 一次                                         | HTTP 200；`ack_by` **仍是第一个**接手的人（没被覆盖）             |
| `AL-17` | ack 只写一条审计（R-41） | 查 `audit_events`                                   | `alert.ack` 行数 **== 1**                                         |
| `AL-18` | 终态不可复活             | 对 `resolved` 那条 ack                              | HTTP 409 + `10005`                                                |
| `AL-19` | 未知告警 → 404           | ack 一个不存在的 id                                 | HTTP 404 + `10004`（**不是** 403）                                |
| `AL-20` | 角色边界                 | 临时把成员角色改成 `viewer` 再 ack                  | HTTP 403 + `40004`；`details.required_action == "alert:ack"`      |
| `AL-21` | 删除规则（200）          | `DELETE .../alert-rules/{id}`                       | HTTP 200；`data.cascade` 是整数                                   |
| `AL-22` | 无令牌 → 401             | 不带 `Authorization`                                | HTTP 401 + `40002`                                                |
| `AL-23` | 删除不存在的规则 → 404   | `DELETE .../alert-rules/{不存在的 id}`              | HTTP 404 + `10004`                                                |

> **副作用与还原**：脚本会临时把演示成员的 `project_members.role` 改成 `viewer`，
> 并插入两条告警实例夹具。
>
> - **角色还原在 AL-20 本条之内完成**：`try/except/finally` —— 降级为 `viewer` →
>   发请求 → 算断言 → **立刻还原回 `project_owner`**，然后才写这一条的结果。
>   还原放在本条内而不是脚本最外层，是因为 **AL-21 要删规则**，用的是
>   `alert_rule:delete` 权限点，而 `viewer` **没有**这个权限点——角色泄漏到下一条，
>   AL-21 会以 403 收场，把一个**权限矩阵的假象**留给下一个读结果的人。
> - **夹具删除在脚本最外层的 `finally` 里完成**（两条告警实例 + 规则）。
>
> 角色是**表里的真源**（AS-11），所以改完立刻生效。
>
> 夹具之所以是 `psql` 直插而不是调接口：**告警引擎（评估循环）还没实现**，
> 平台不会自己产生告警实例。这份脚本只证明"**给定一条告警实例，端点的行为是对的**"，
> 不证明"**引擎会产生这条告警**"——后者是 OI-06 的范围。

### 11.17 M3 指标读侧的切片用例与实栈自检（`TC-METRIC-*` / `MR-*`）

指标读侧是平台**唯一**一条"数据在平台之外"的读路径：调用流水在 PostgreSQL 里，
读错了还能在库里翻出来；指标在 Prometheus 里，读错了只能对着一个**空数组**发愁。
所以它比其它读侧多一层要求——**"推得进去"必须同时证明"查得出来"**。

四层落点：

| 层         | 落点                                                                              | 说明                                                                                      |
| ---------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 领域层     | `apps/api/src/domain/observability/metric-catalog.ts`                             | 8 个指标的闭集、逐指标的标签集、量纲分类、PromQL 生成（强制注入租户、直方图取 p99）       |
| 应用层     | `apps/api/src/application/observability/metric-query.usecase.ts`                  | 作用域只来自 `ctx`、时间范围与步长限幅、智能体项目归属校验、**两段式**隔离（注入 + 剔除） |
| 基础设施层 | `packages/metrics/src/prometheus-metric-query.ts`                                 | `query_range` / `queryInstant` 翻译、**响应体 `status` 检查**、采样点归一化               |
| 接口层     | `apps/api/src/metric-query/metric-query.controller.ts` / `metric-query.module.ts` | Controller（CT-31 入参校验）+ 装配（限幅值来自**配置**而非硬编码）                        |

#### 分层用例（5 个系列 / **55** 条）

| 系列               | 条数 | 覆盖                                                                                                                                                                                                                                                                   |
| ------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-METRIC-DOM-*`  | 13   | 指标名闭集恰好 8 个且与 openapi 枚举逐字一致、心跳内嵌指标不外露（O-09）、量纲分类、标签集闭集与高基数黑名单（O-11）、闭集外标签被拒、PromQL 强制注入三元组、直方图走 `histogram_quantile` 且 `sum by` 恰是闭集标签                                                    |
| `TC-METRIC-ASM-*`  | 7    | 智能体不在本项目 → `10004` 且**不查后端**、表达式强制注入租户（O-24）、跨租户序列在结果中被剔除（O-27）、闭集外标签不出现在出参、时间跨度超限 → `10001`、起点不早于终点 → `10001`                                                                                      |
| `TC-METRIC-PROM-*` | 6    | `query_range` 的四个参数、matrix 结果解析、非 2xx → `50002`、**HTTP 200 但 `status != success` → `50002`**（不当成空结果）、网络异常 → `50002` 且错误详情不含表达式原文、非数字采样值被丢弃                                                                            |
| `TC-METRIC-INST-*` | 14   | 瞬时查询（**告警取数的唯一出口**）：请求打到 `/api/v1/query`、`scalar` 与 `vector` 的解析、空结果 → `null`、`NaN` / 空串 / 非数组 → `null`、`status != success` → **抛错**（不当成无结果）、非 2xx / 网络异常 / 非法 JSON → 抛错、基地址末尾斜杠被去掉、请求带超时信号 |
| `TC-METRIC-HTTP-*` | 15   | 包络恒定 6 字段、`MetricsResponse` 形状、`agent_id` 透传、租户与项目**来自 ctx**、`step_sec` 缺省 60 与显式值、四类入参校验（缺 `metric` / 近似名 / 缺时间戳 / 非法时间戳 / 步长越界 / 步长非整数 / 未知参数 / 调用方自带 `tenant_id`）、`viewer` 角色 → `403 40004`   |

> **为什么瞬时查询与区间查询要分两个系列**：`query_range` 面向**控制台**（要看曲线），
> `queryInstant` 面向**告警**（要的是能力级聚合值）。两者对"后端不可用"的处置**必须不同**：
> 控制台可以显示"查询失败"，而告警把"查不到"读成"没超标"会让 M=3 的恢复去抖
> 在三轮后把全平台 `firing` 实例误判为 `resolved`（ADR-0018 决策 12 / R-46）。
> 所以 `queryInstant` 的契约是：**`null` = 无结果（业务分支）、抛错 = 故障分支**，
> 两者在用例里逐条分开断言。

> **规则 CT-79**（指标名是闭集，**近似名也不放行**）：`metric` 只接受目录内的 8 个指标名。
> `agent_call_total_v2` 这种**近似名**必须 `10001` + `details.field = "metric"`——
> 闭集就是闭集，大小写归一与前缀匹配都会让调用方以为自己查到了"带 v2 语义"的指标。
>
> **规则 CT-80**（租户过滤是**两段**的：请求侧注入 + 结果侧剔除）：平台在 PromQL 里强制注入
> `tenant_id` / `project_id` / `agent_id`（O-24），并对返回的序列再剔一次（O-27）——
> 后端返回什么是后端说了算，只注入不足以保证"出参里没有别人的数据"。
> 调用方**不可**自带 `tenant_id`（那是未知查询参数 → `10001`）。
>
> **规则 CT-81**（指标标签集是闭集）：出参的 `labels` 只能是该指标的标签集；
> Prometheus 自带的 `__name__` / `job` / `instance` 必须在**出参前**剔除，
> 否则调用方会拿到一个**契约里没有**的标签。
>
> **规则 CT-82**（直方图类指标对外是 **p99**，不是原始桶）：`agent_call_duration_ms` 与
> `task_duration_ms` 是 histogram 量纲，对外取 `histogram_quantile(0.99, …)`——
> 原始桶带 `le` 标签会**破坏标签闭集**，且 p99 与平台自身的 `p99_latency_ms` 能力
> **语义必须一致**（C-29：同名语义在所有租户里是同一套）。
>
> **规则 CT-83**（指标读侧必须在**真指标后端**上断言，且断言要**两段式**）：
> 夹具必须走**真实写入路径**（OTLP/HTTP → OTel Collector → `prometheusremotewrite` → Prometheus），
> 不 mock 指标后端；"他租户看不见"的断言必须先证明"那条序列**确实在** Prometheus 里"，
> 再证明"平台**没有返回**它"——少了前一段，夹具没推成功时"看不见"同样成立，
> 但它**证明不了任何隔离**。

#### 实栈自检（`MR-1 ~ MR-21`）

新脚本 `tools/contract-check/check_metrics_read.py` 跑在真栈上（真 Prometheus、真 Collector、
真 Keycloak、真鉴权链）。断言摘录：

| 编号    | 场景                         | 断言（具体到字段与码值）                                                                       |
| ------- | ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `MR-1`  | 取令牌                       | HTTP 200；拿到 `access_token`                                                                  |
| `MR-2`  | 注册演示智能体               | HTTP 200；拿到 `agent_id`                                                                      |
| `MR-3`  | 推送自有租户夹具             | OTLP/HTTP JSON → `/v1/metrics` 返回 **200**                                                    |
| `MR-4`  | 推送他租户夹具               | 同上；`tenant_id` 是**另一个**租户                                                             |
| `MR-5`  | 推送同租户他智能体夹具       | 同上；`agent_id` 是**另一个**智能体                                                            |
| `MR-6`  | 序列名落库                   | Prometheus 里该序列的 `__name__` **恰好**是 `agent_call_total`（collector 的名字归一化没跑偏） |
| `MR-7`  | 读指标（200）                | HTTP 200；包络恒定 6 字段；`series` 非空                                                       |
| `MR-8`  | 出参形状                     | `data.step_sec` / `data.range_start` / `data.range_end` 三项齐备                               |
| `MR-9`  | 值回来了                     | 返回的采样点里含夹具值 `42`                                                                    |
| `MR-10` | 标签是**闭集**               | 返回的 `labels` 里**没有** `job` / `instance` / `__name__`                                     |
| `MR-11` | 他租户**看不见**（两段式）   | Prometheus 里**确实有** 1 条他租户序列 **且** 平台返回的 `tenant_id` 只有演示租户              |
| `MR-12` | 他智能体**看不见**（两段式） | Prometheus 里**确实有** 1 条同租户他智能体序列 **且** 平台返回的 `agent_id` 只有被查的那个     |
| `MR-13` | 近似指标名 → 400             | HTTP 400 + `10001` + `details.field = "metric"`                                                |
| `MR-14` | 缺 `metric` → 400            | HTTP 400 + `10001` + `details.field = "metric"`                                                |
| `MR-15` | `step_sec` 越界 → 400        | HTTP 400 + `10001` + `details.field = "step_sec"`                                              |
| `MR-16` | 未知查询参数 → 400           | HTTP 400 + `10001` + `details.field = "labels"`                                                |
| `MR-17` | 自带 `tenant_id` → 400       | HTTP 400 + `10001` + `details.field = "tenant_id"`                                             |
| `MR-18` | 无令牌 → 401                 | HTTP 401 + `40002`                                                                             |
| `MR-19` | 智能体不属于本项目 → 404     | HTTP 404 + `10004`                                                                             |
| `MR-20` | 时间范围非法 → 400           | HTTP 400 + `10001`                                                                             |
| `MR-21` | 角色边界                     | `viewer` 读指标 → HTTP 403 + `40004`；`details.required_action == "agent:metric_read"`         |

> **副作用与还原**：脚本向 Prometheus 写入**三条**夹具序列（自有租户 / 他租户 / 同租户他智能体），
> 它们是普通的 Prometheus 序列，**不会**被平台读到（除第一条），留在 Prometheus 里也不影响任何业务逻辑。
> `MR-21` 会临时把演示成员的 `project_members.role` 改成 `viewer`，
> 并在**本条之内**（`try/except/finally`）还原回 `project_owner`——
> 理由与 `AL-20` 相同：角色泄漏到下一条，下一条就会以一个**看似合理的错**收场。
>
> **为什么夹具不走后门**：直接调 Prometheus 的写入接口或 mock 指标后端，
> 都只能证明"我写的和我的 mock 对得上"。走真实写入路径才能证明
> "**collector 的名字映射与标签映射没跑偏**"——而这恰恰是这条链路上最容易被忽略、
> 且**永不报错**的一类错。

---

### 11.18 M3 日志读侧的切片用例与实栈自检（`TC-LOG-*` / `LR-*`）

日志读侧比指标读侧**多两个坑**，而这两个坑都不报错：

1. **Loki 只有 `limit`，没有 `offset`**——平台对外却是 offset 分页（C-17）。
   于是平台的翻页是**在内存里模拟**的：取回 `page × page_size + 1` 条 → 按时间**全局**排序
   → 按 offset 切窗。**全局**而不是按 stream 分组，因为"最新一条"必须是所有 stream 里最新的那条。
2. **Loki 的 `detected_level` 是它自己猜的**——实测优先级是
   「记录里的 `level` 属性 > **正文里的 level 关键词** > severity」。
   于是 `"handled error response"` 这样一条正常日志会被判成 `error`。
   平台因此**只认**智能体显式声明的 `agentvisor.level`（O-12a）。

四层落点：

| 层         | 落点                                                                                      | 说明                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 领域层     | `apps/api/src/domain/observability/log-catalog.ts`                                        | 级别闭集、LogQL 生成（强制注入三元组 + 管道过滤）、正文与属性脱敏                          |
| 应用层     | `apps/api/src/application/observability/log-query.usecase.ts`                             | 作用域只来自 `ctx`、入参与限幅、项目归属校验、**两段式**隔离、offset 分页模拟、能力白名单  |
| 基础设施层 | `apps/api/src/infrastructure/observability/loki-log-query.ts`                             | `query_range` 翻译、**`status != success` 检查**、ns 时间戳转 ISO、元数据与索引标签分离    |
|            | `apps/api/src/infrastructure/observability/postgres-agent-capability-scope.repository.ts` | 能力白名单的 SQL（C-49：`capabilities` 表是**派生索引**）                                  |
| 接口层     | `apps/api/src/interface/observability/log-query.controller.ts`                            | Controller（CT-31 入参校验）+ `observability.module.ts` 装配（限幅与脱敏名单来自**配置**） |

#### 分层用例（5 个系列 / **86** 条）

| 系列              | 条数 | 覆盖                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-LOG-DOMAIN-*` | 25   | 级别闭集恰好四个且闭集外**不近似匹配**、选择器强制注入三元组、过滤条件走管道语法（level / trace_id / 两者同时 / 都无）、引号与反斜杠被转义（不构成 LogQL 注入）、属性键名与 Loki 落库键逐字一致、正文脱敏（`secret_ref` 部分打码 + `key=value` 完全替换 + JSON 形态 + 大小写不敏感 + 名单可扩展）、属性脱敏（字段名命中 / `secret_ref` 走部分打码 / 值里嵌了也打码 / 空名单仍做部分打码）                                                                                                                                        |
| `TC-LOG-APP-*`    | 27   | 正常路径与分页体形状、可选字段缺失时**省略**而非塞 `null`、选择器强制注入租户 / 项目 / 智能体、过滤走管道、**归属校验**（不在本项目 → `10004` 且**不查后端**）、入参与限幅（`range_start` / `range_end`）、**两段隔离**（他租户 / 他项目 / 他智能体 / 缺租户标签 → 整条丢弃）、分页（取回条数 `page × page_size + 1`、受后端上限约束、跨 stream 全局排序、`total` 来自计数查询且用同一选择器）、能力白名单（已声明透出 / 未声明降级 `unknown` / 无能力字段时省略）、脱敏（正文 `secret_ref` / `token=` / 属性里的 `secret_ref`） |
| `TC-LOG-INFRA-*`  | 14   | `query_range` 的四个参数与 `direction=backward`、请求头带 `X-Scope-OrgID` 与 `X-Loki-Response-Encoding-Flags: categorize-labels`、计数查询用 `sum(count_over_time(…))`、索引标签与结构化元数据分开取、ns 时间戳转 ISO、元数据被合并进 `stream` 时仍能取到、空结果按空数组处理、向量数值解析、非 2xx → `50002`、**HTTP 200 但 `status != success` → `50002`**、非法 JSON → `50002`、网络异常 → `50002`、错误详情**不含**租户 / 项目 / 智能体 id                                                                                   |
| `TC-CAP-REPO-*`   | 6    | 能力白名单仓储 SQL：显式带 `tenant_id` / `project_id` / `agent_id`、不用 `SELECT *`、在带租户上下文的事务里执行（RLS 兜底）、租户 id 来自 `ctx`、返回能力名清单、无声明时返回空清单                                                                                                                                                                                                                                                                                                                                              |
| `TC-LOG-HTTP-*`   | 14   | 包络恒定 6 字段、`data` 是分页体、路径里的 `agent_id` 透传、租户与项目来自 `ctx`、`page` / `page_size` 缺省 1 / 20、九类入参校验（缺 `range_start` / 缺 `range_end` / 非法时间戳 / `level` 近似名 / `page` 非正整数 / `page_size` 超 200 / 未知参数 / 调用方自带 `tenant_id`）、无 `agent:log_read` → `403` + `40004`                                                                                                                                                                                                            |

> **规则 CT-84**（过滤条件**只能**走管道）：结构化元数据**不能**写进 `{…}` 选择器。
> 实测把 `agentvisor_level="info"` 写进 `{…}` 会**匹配不到任何 stream**——
> 不是"匹配到 0 条日志"，而是**静默的空结果**，是排障时最难查的那一类。
> 正确写法是 `{…} | agentvisor_level="info"`。
>
> **规则 CT-85**（隔离必须**两段**）：请求侧注入三元组（O-35）+ 结果侧再剔一次（O-37）。
> 只注入不足以保证"出参里没有别人的数据"——**后端返回什么是后端说了算**；
> 而只测注入的用例是**绿的**，因为它压根没构造"后端返回了别人的数据"这个场景。
> 结果侧剔除必须是**整条丢弃**，且缺标签的条目也要丢（没有标签就没有归属证明）。
>
> **规则 CT-86**（日志级别只认 `agentvisor.level`）：**不取** Loki 的 `detected_level`——
> 那是后端从正文里**猜**的，会把正常日志判成 `error`（O-12a）。
> 未声明级别的日志**不显示级别徽标**，也不进入按级别过滤的视图；这是**已知边界**，
> 不是"平台把它当成 `info`"。
>
> **规则 CT-87**（offset 分页是在内存里**模拟**的）：Loki 只有 `limit`。
> 平台取回 `page × page_size + 1` 条（多一条用来判 `has_next`），
> 按时间**全局**倒序排序，时间相同时按服务名与正文做**确定性 tiebreak**，
> 再按 offset 切窗。tiebreak 不是洁癖：Loki 的跨 stream 顺序**不确定且不稳定**，
> 不做确定性 tiebreak 就会让同一条日志在相邻两页里**各出现一次**。
> 翻页深度受 `LOKI_QUERY_MAX_LIMIT` 约束，超出返回**空页**而不是报错——
> 这是该形状的固有边界，写在文档里而不是假装它不存在。
>
> **规则 CT-88**（脱敏在**出参前**完成）：正文与结构化元数据都要过脱敏管线，
> 且**在映射成出参之前**完成（O-29 / DM-07）——
> "查出来再脱敏"和"脱敏后再查出来"在实现上差一个环节，在**泄漏**上差一个事故。
> `secret_ref` 走**部分打码**（保留 `scope` + `id`，打码 `name`；M-11 / DM-09 / SC-11），
> `key=value` 形态走**完全替换**且**不留明文前后缀**（DM-08）。

#### 实栈自检（`LR-1 ~ LR-20`）

新脚本 `tools/contract-check/check_logs_read.py` 跑在真栈上（真 Loki、真 Collector、
真 Keycloak、真鉴权链）。断言摘录：

| 编号    | 场景                       | 断言（具体到字段与码值）                                                              |
| ------- | -------------------------- | ------------------------------------------------------------------------------------- |
| `LR-1`  | 取令牌                     | HTTP 200；拿到 `access_token`                                                         |
| `LR-2`  | 注册演示智能体             | HTTP 200；拿到 `agent_id`                                                             |
| `LR-3`  | 推送自有租户日志夹具       | OTLP/HTTP JSON → Collector 的日志管道返回 **200**                                     |
| `LR-4`  | 推送他租户日志夹具         | 同上；`tenant_id` 是**另一个**租户                                                    |
| `LR-5`  | 推送同租户他智能体夹具     | 同上；`agent_id` 是**另一个**智能体                                                   |
| `LR-6`  | 夹具**确实在** Loki 里     | 直接查 Loki：该夹具**存在**（否则"看不见"证明不了任何隔离）                           |
| `LR-7`  | 读日志（200）              | HTTP 200；包络恒定 6 字段；`items` 非空                                               |
| `LR-8`  | 出参形状                   | `data` 含 `items` / `page` / `page_size` / `total` / `has_next`                       |
| `LR-9`  | 值回来了                   | 返回项里含夹具正文                                                                    |
| `LR-10` | 他租户**看不见**（两段式） | Loki 里**确实有**他租户夹具 **且** 平台返回项的 `agent_id` 只有被查的那个             |
| `LR-11` | 他智能体**看不见**         | 同上（`agent_id` 维度）                                                               |
| `LR-12` | 级别取自声明               | 返回项的 `level` 等于夹具声明的 `agentvisor.level`，**不是** Loki 的 `detected_level` |
| `LR-13` | 按级别过滤                 | `level=info` 只返回 `info` 的条目                                                     |
| `LR-14` | 能力白名单裁剪             | 未声明的能力降级为 `unknown`                                                          |
| `LR-15` | 正文已脱敏                 | 返回正文里**没有**密钥明文；`secret_ref` 只剩 `scope` + `id`                          |
| `LR-16` | 分页                       | 第 2 页与第 1 页**不重复**；`has_next` 正确                                           |
| `LR-17` | 缺 `range_start` → 400     | HTTP 400 + `10001` + `details.field = "range_start"`                                  |
| `LR-18` | `level` 非法 → 400         | HTTP 400 + `10001` + `details.field = "level"`                                        |
| `LR-19` | 自带 `tenant_id` → 400     | HTTP 400 + `10001`（租户边界只能由服务端注入）                                        |
| `LR-20` | 角色边界                   | `viewer` 读日志 → HTTP 403 + `40004`；`details.required_action == "agent:log_read"`   |

> **副作用与还原**：脚本向 Loki 写入**三条**夹具（自有租户 / 他租户 / 同租户他智能体），
> 它们是普通的 Loki 日志流，**不会**被平台读到（除第一条），留在 Loki 里也不影响任何业务逻辑。
> `LR-20` 临时把演示成员的 `project_members.role` 改成 `viewer`，并在**本条之内**
> （`try/except/finally`）还原回 `project_owner`——理由与 `AL-20` 相同：
> 角色泄漏到下一条，下一条就会以一个**看似合理的错**收场。
>
> **为什么夹具不走后门**：直接调 Loki 的写入接口或 mock 日志后端，
> 都只能证明"我写的和我的 mock 对得上"。走真实写入路径才能证明
> "**Collector 的标签映射没跑偏**"——而这恰恰是这条链路上最容易被忽略、
> 且**永不报错**的一类错（标签名差一个下划线，查询就静默地返回空）。

### 11.19 M3 告警评估引擎的切片用例（`TC-ALERT-INJ-*` / `TC-ALERT-EVAL-*` / `TC-ALERT-UC-*` / `TC-ALERT-NOTIFY-*` / `TC-ALERT-CYCLE-*` / `TC-ALERT-CONC-*` / `TC-ALERT-PKG-*` / `TC-ALERT-TGT-*` / `TC-ALERT-DIR-*` / `TC-ALERT-CH-*` / `TC-ALERT-SCHED-*` / `TC-ALERT-STORE-*` / `TC-ALERT-MOD-*`）

M3 的第三个垂直切片是**告警评估引擎**（[ADR-0018](../../adr/0018-alert-engine-evaluation-loop-and-metric-source.md)）。
它**没有 HTTP 端点**——引擎跑在独立进程 `apps/worker-alert` 里，60 秒一轮（规则 R-43）。
所以这一节的断言**不落在 HTTP 表面**上，而落在**状态迁移与副作用**上：
哪条规则被评估、实例状态怎么变、去抖计数加没加、通知发没发、审计与 outbox 写没写。

分层与前几个切片一致：领域（纯函数）→ 应用（用例 + 端口）→ 基础设施（真实 SQL 的形状 / 渠道实现）→ 装配（依赖图闭合）。
**领域与应用层住在 `packages/alert/`**（两个 app 共用同一份口径，ADR-0018 决策 14），
**依赖数据库的部分住在 `apps/worker-alert/`**。

| 系列                | 实现位置                                                   | 条数 | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ---------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ALERT-INJ-*`    | `packages/alert/test/alert-injection.test.ts`              | 16   | 四类平台 ID 的**前缀与字符集**校验（R-47）、注入后表达式里**不再有 `$` 占位符**、模板要 `$deployment_id` 而本轮无部署目标 → error、未注入的占位符 → error、**空目标集合是 `skip` 而不是"条件不满足"**（决策 5 第 16 条）、alternation 超长**分批且一个 ID 都不丢**（120 个目标 / 上限 50 → 3 批）、每一批都是**完整**表达式（各自带全租户与项目过滤）、分批上限非法 → 抛错而不是静默截断                                                                                                                                                                               |
| `TC-ALERT-EVAL-*`   | `packages/alert/test/alert-evaluation.test.ts`             | 20   | 去抖与生命周期的**纯函数**判定：N=2 / M=3 / 周期 60s、第 1 次满足只加计数、第 2 次满足建实例、既有 `firing` 实例**更新而不新建**、`acked` 连续再满足 N 次 → 回到 `firing` 并重新通知、第 3 次不满足 → `resolved`、两个计数在每次迁移后归零、五个比较符方向自洽、未知比较符按"不满足"处理（不抛错）、`null` 归一成 0 且 `gt 0` 不误触发                                                                                                                                                                                                                                 |
| `TC-ALERT-UC-*`     | `packages/alert/test/alert-evaluation.usecase.test.ts`     | 20   | 评估用例的**降级矩阵**（见下表）、目标 ID 非法 → 本轮失败（不静默跳过）、120 个目标 → 3 批且每批都查、**任一批**满足即视为满足、上报的 `metric_value` 取**最严重**的那个、`channels` 为空 → 评估照常只是不通知、通知幂等键是 `(alert_id, 状态迁移)`、投递结果**回写** `notify_state`、投递失败**不**影响状态流转、载荷带齐 R-38 的字段、**一条规则失败不影响另一条**、汇总计数与实际一致、既有实例**更新不新建**、`acked` 回到 `firing`                                                                                                                                |
| `TC-ALERT-NOTIFY-*` | `packages/alert/test/notification-dispatcher.test.ts`      | 12   | 投递器：一次成功 → `sent` 且尝试 1 次、载荷原样送达（含幂等键）、连续失败一共尝试 **3** 次、退避是**指数**的（1000ms → 2000ms）、最后一次失败后**不再等待**、第 2 次成功 → `sent`、失败原因进 `last_error`、失败时 `sent_at` 为 `null`、一个渠道失败其它照常、渠道**按顺序**投递、空渠道列表 → 没有投递也没有失败、`sent_at` 来自**注入的时钟**                                                                                                                                                                                                                        |
| `TC-ALERT-CYCLE-*`  | `packages/alert/test/alert-cycle.usecase.test.ts`          | 10   | 一轮评估的编排：跨租户枚举（每个租户评估一次）、枚举失败**向上抛**（整轮做不了）、没有租户 → 汇总全零、**单租户失败被隔离**、失败租户不影响其它租户的统计、**所有租户都失败仍正常返回**（引擎不退出）、规则级失败的 `scope` 是 `租户/规则`、租户级与规则级失败**分得清**、评估时刻被**注入**并传给每个租户                                                                                                                                                                                                                                                             |
| `TC-ALERT-CONC-*`   | `packages/alert/test/concurrency.test.ts`                  | 14   | 批内并发：空输入 → 空结果、**并发上限不被超过**、结果**顺序**与输入一致、**一个**失败不影响其它（不是 `Promise.all` 语义）、失败原因被压成字符串、上限非法 → 抛错（不静默退化）、上限大于任务数时不多开 worker、全部失败时每个结果都是 rejected、超时抛出带**指定文案**的错误、底层失败原样抛出、超时后**不留**挂起的定时器、超时值非法 → 抛错                                                                                                                                                                                                                         |
| `TC-ALERT-PKG-*`    | `packages/alert/test/index.test.ts`                        | 6    | `packages/alert` 的**公开表面**：能力模板表、去抖阈值、注入与状态机、平台 ID 校验、规则语义校验（`apps/api` 用的那份）、outbox 去重键分隔符**都从包根导出**——两个 app 共用同一份口径，导出面少一个就会有人各自实现一份                                                                                                                                                                                                                                                                                                                                                 |
| `TC-ALERT-TGT-*`    | `apps/worker-alert/test/alert-target.resolver.test.ts`     | 12   | 目标解析：三类目标（`agent` / `project` / `deployment`）、SQL 带 `tenant_id` 与 `project_id`、**不是** `SELECT *`、`status <> 'deleted'`、部署 → 智能体、部署已删 → 空、部署无 `target_id` → 抛错、未知目标类型 → 抛错、事务里设了租户上下文                                                                                                                                                                                                                                                                                                                           |
| `TC-ALERT-DIR-*`    | `apps/worker-alert/test/alert-tenant.directory.test.ts`    | 6    | 跨租户**只读**枚举：SQL **不设** `app.tenant_id`（设了会被 RLS 过滤成空集）、`ORDER BY id ASC`、没有租户 → `[]`、事务边界是 `BEGIN` / `COMMIT`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `TC-ALERT-CH-*`     | `apps/worker-alert/test/notification-channels.test.ts`     | 13   | 四个渠道各自的现实：`console` **永远可达**且日志带齐 R-38 的字段与幂等键、`webhook` 未设置 / 空串 → 显式失败、非 2xx → 失败且带**状态码**、请求体是**载荷本身**、请求打向配置的地址、`email` / `im` 恒失败且原因写明"**未接入**"、渠道**名字**如实保留（`notify_state` 的键）、四个渠道齐全且顺序固定                                                                                                                                                                                                                                                                  |
| `TC-ALERT-SCHED-*`  | `apps/worker-alert/test/alert-evaluator.scheduler.test.ts` | 10   | 评估轮次：完成日志与汇总数字、失败明细逐条记下、轮次抛错被记录且**下一轮照常**、**轮次不重叠**（上一轮没跑完就跳过本轮）、定时器可关闭、**定时器里的异常不逃逸**（不会让进程崩）                                                                                                                                                                                                                                                                                                                                                                                       |
| `TC-ALERT-STORE-*`  | `apps/worker-alert/test/alert-evaluation.store.test.ts`    | 25   | 落库形状：读规则（租户过滤 + `enabled` + **不是** `SELECT *` + `NUMERIC` → number + 坏 `channels` → 空数组）、找活跃实例（`firing` / `acked`）、**单事务**提交（计数 → 实例 → 审计 → outbox 的顺序）、审计 `alert.trigger` / `alert.resolve` 且 detail 键集合**恰好**是 `metric` / `metric_value` / `rule_id` / `severity` / `threshold`、事件**只写 outbox**（不直发 broker，ES-74）、去重键 `alert.triggered:alert:<id>:firing`、无状态迁移时只写计数、实例迁移（`retrigger` 清 ack 参数 / `update` 保留 / `resolve` 写 `resolved_at`）、通知结果回写 `notify_state` |
| `TC-ALERT-MOD-*`    | `apps/worker-alert/test/app.module.test.ts`                | 10   | 装配：全部 provider **可实例化**（缺一个就在这里炸）、`PrometheusMetricQuery` 的地址**来自配置**、评估周期 `intervalMs === 60000`（`ALERT_EVALUATION_INTERVAL_SEC` 缺省 60）、注入令牌稳定、`imports` / `controllers` 为空（引擎**不监听** HTTP）、连接池在 `onModuleDestroy` 关闭                                                                                                                                                                                                                                                                                     |

#### 降级矩阵：每一格都要有一个断言

决策 12 的全部要害就在这张表里——**"查不到"和"没超标"是两件事**。
把它们混成一种结果，M=3 的恢复去抖会在三轮后把全平台的 `firing` 实例判成 `resolved`。

| 指标查询的结果                      | 本轮对规则的处理                                   | 落库副作用                                    | 用例                                 |
| ----------------------------------- | -------------------------------------------------- | --------------------------------------------- | ------------------------------------ |
| 有值且超过阈值                      | 参与条件判定，满足则推进去抖计数                   | 未达 N 时只加计数；达 N 时建实例并写审计/事件 | `TC-ALERT-UC-1` / `TC-ALERT-UC-2`    |
| **查询成功但无结果**（`null`）      | 按 **0** 参与比较（R-40）——是**正常业务状态**      | 按判定结果照常推进                            | `TC-ALERT-UC-3`                      |
| **查询抛错**（语法错 / 后端不可用） | **本轮失败**：不创建、不修改、不加任何计数（R-46） | **零提交**（无实例 / 无审计 / 无 outbox）     | `TC-ALERT-UC-4` / `TC-ALERT-UC-5`    |
| 目标集合为空                        | **跳过**——没有对象可看 ≠ 对象都没超标              | 不写                                          | `TC-ALERT-UC-6`                      |
| 目标 ID 未通过前缀 / 字符集校验     | **本轮失败**（R-47），按单租户失败隔离             | 零提交                                        | `TC-ALERT-UC-7` / `TC-ALERT-INJ-2~7` |

> **规则 CT-100**（引擎的失败必须**零副作用**）：查询抛错、目标 ID 校验失败、落库失败——
> 这三种失败里，本轮**不得**留下任何痕迹：不建实例、不改实例、不加去抖计数、不写审计、
> 不写 outbox、不发通知。判据不是"没报错"，而是**落库的那一次调用里没有第二次写**。
>
> **规则 CT-101**（通知只投递给**规则点名**的渠道）：`alert_rules.channels` 是规则的**唯一**投递清单。
> 规则说"只发 console"就不能顺手把 webhook / email / im 也敲一遍——那是**通知外溢**。
> `notify_state` 的键集合 = **实际尝试过**的渠道，不是平台配置里的渠道全集。
>
> **规则 CT-102**（引擎**只写** outbox，**绝不**直发 broker）：状态迁移写 `audit_events`
> （`alert.trigger` / `alert.resolve`），事件写 `event_outbox`（`alert.triggered` / `alert.resolved`）。
> `event_outbox` 的去重键是 `event_type` + `aggregate_type` + `aggregate_id` + 告警实例 ID + 目标状态
> （ADR-0010 决策 3，分隔符从 `packages/alert` 导出）。引擎**不**调 broker（ES-74）。
>
> **规则 CT-103**（跨租户枚举是**只读**且**不设**租户上下文）：枚举 `tenants` 的那次事务
> **不得**执行 `set_config('app.tenant_id', …)`——`tenants` 不在 RLS 覆盖内，
> 设了上下文虽然不报错，但会让"枚举结果恒为空"这件事被误读成"平台没有租户"。
> 逐租户评估时的每一次事务**必须**设（否则 RLS 会把该租户的行全部过滤掉）。
>
> **规则 CT-104**（去抖计数与状态迁移在**同一个事务**里）：`alert_rules.strike_count` /
> `recovery_count` 与实例状态迁移**同事务**更新——只写计数不写实例会让下一轮读到
> "已经触发过"却找不到实例；只写实例不写计数会让去抖在重启后从头开始。
> 平台**不另建**计数表：计数挂在规则自己身上。

### 11.20 M5 保留期清理切片的分层用例（`TC-RET-POLICY-*` / `TC-RET-TGT-*` / `TC-RET-APP-*` / `TC-RET-REPO-*` / `TC-RET-SET-*` / `TC-RET-AUDIT-*` / `TC-RET-RUN-*` / `TC-RET-MOD-*`）

M5 的第一个垂直切片是**保留期清理**（[保留期与脱敏 §4](../../security/data-retention-and-masking.md)）。
它**同样没有 HTTP 端点**——清理作业跑在独立进程 `apps/worker-cleanup` 里（生产上是 CronJob）。
所以这一节的断言**不落在 HTTP 表面**上，而落在**落库了哪些行、写了哪些审计、退出码是多少**上。

分层与前几个切片一致：领域（纯 TS）→ 应用（用例 + 端口）→ 基础设施（真实 SQL 的形状）→ 装配（依赖图闭合）。
**领域与应用层住在 `packages/retention/`**（ES-14：垂直切片**不互相依赖**，所以本包自己声明
`RetentionTenantDirectory` 端口），**依赖数据库的部分住在 `apps/worker-cleanup/`**。

| 系列              | 实现位置                                                                  | 条数 | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-RET-POLICY-*` | `packages/retention/test/retention-policy.test.ts`                        | 11   | 保留期策略（纯 TS）：合法的六项被完整解析、键**恰好六项**且顺序固定、缺项 / 非整数 / 小于 1 天 / 值不是对象 → **报错而不是退回默认值**、多余的键被忽略、按键取天数、截止时刻 = 基准时刻减去 N 天、天数非法时**拒绝**算截止时刻                                                                                                                                                                                                                                                            |
| `TC-RET-TGT-*`    | `packages/retention/test/cleanup-target.test.ts`                          | 9    | 清理目标：目标**恰好八张表**、前四张表按 `retention.default` 的键过期、后四张表**没有独立保留期键**（DM-04）、已吊销凭证与已下线实例的健康证据宽限期是 30 天、配置项孤儿行按**存在性谓词**过期（**没有**时间截止线）、按保留期键算出的截止时刻正确、未知的目标标识**被拒绝**                                                                                                                                                                                                              |
| `TC-RET-APP-*`    | `packages/retention/test/run-retention-cleanup.test.ts`                   | 20   | 清理用例：保留期从配置表读且**每轮只读一次**、每个（租户, 表）都被清理一次、截止时刻按键算好传给仓储、存在性谓词的目标**不传**截止时刻、不足一批即停止 / 满一批继续、删除行数按批累加、**零行也写审计**（DM-15）、审计按（租户, 表）各一条、**一个租户的一张表失败不影响其它表**、策略或租户名录读不出来 → **整轮失败且不删任何数据**、内部上下文的租户随目标切换、批量大小非法时**拒绝构造**、默认批量大小是 10000                                                                       |
| `TC-RET-REPO-*`   | `packages/retention/test/postgres-retention-cleanup.repository.test.ts`   | 14   | 清理仓储（真实 SQL 的形状）：删除语句**显式带 `tenant_id`**、带**显式时间谓词**、**不是** `SELECT *`、分批用子查询 `LIMIT`（**不使用** PostgreSQL 不支持的 `DELETE ... LIMIT`）、删除在**带租户上下文**的事务里执行、返回本批实际删除的行数、任务只清理终态行、发件箱只清理已发布与已死信的行、健康证据只清理已下线实例的行、配置项只清理作用域主体已不存在的孤儿行（含**软删除**的部署）、已吊销凭证按 `revoked_at` 判定、缺少截止线的时间型目标**被拒绝**、每张表都有一条对应的删除语句 |
| `TC-RET-SET-*`    | `packages/retention/test/postgres-retention-settings.repository.test.ts`  | 5    | 策略仓储：从 `platform_settings` 读 `retention.default`、读平台级配置时**不设**租户上下文（表不在 RLS 列表内）、配置缺失 / 不合法 → **报错而不是退回默认值**、非 `internal` 主体**在发 SQL 之前**就被拒绝                                                                                                                                                                                                                                                                                 |
| `TC-RET-AUDIT-*`  | `packages/retention/test/postgres-retention-audit.repository.test.ts`     | 6    | 清理审计：写入的 action 是 `system.retention.cleanup`、执行身份是 `system` / `retention-job` / `system`、`detail` **只含** `table` 与 `deleted` 两个键（白名单）、零行也写成一条审计（`deleted = 0`）、写在**带租户上下文**的事务里（`audit_events` 在 RLS 列表内）、审计 id 使用 `aud_` 前缀                                                                                                                                                                                             |
| `TC-RET-RUN-*`    | `apps/worker-cleanup/test/retention-cleanup.runner.test.ts`               | 5    | 作业运行器：跑一轮并把汇总写进日志、**每个失败项各写一条**告警、用例抛出的异常**不被吞掉**、全成功时退出码为 `0`、有失败项时退出码为 `1`                                                                                                                                                                                                                                                                                                                                                  |
| `TC-RET-MOD-*`    | `apps/worker-cleanup/test/app.module.test.ts` + `app.module.boot.test.ts` | 5    | 装配：根模块可被装配、模块元数据里**没有注册 HTTP 控制器**（worker 无对外接口）、装配了保留期清理用例与运行器、应用上下文**可启动**并解析出清理用例、关闭时**不抛异常**（连接池被归还）                                                                                                                                                                                                                                                                                                   |

#### 保留期清理矩阵：每一格都要有一个断言

这一族的要害是**"删了哪些行"与"写了哪些审计"必须能对上**——两者只要有一处对不上，
就分不清"跑过了但没删"和"根本没跑"。

| 情况                             | 本轮对数据的处理             | 落库副作用                                     | 用例                                              |
| -------------------------------- | ---------------------------- | ---------------------------------------------- | ------------------------------------------------- |
| 有超过期限的行                   | 按批删掉，直到不足一批       | 每批一个事务；`deleted` 累加                   | `TC-RET-APP-5` / `TC-RET-APP-6`                   |
| **没有**超过期限的行             | **零行**也走完整个流程       | **照样写审计**（`deleted = 0`）                | `TC-RET-APP-8` / `TC-RET-AUDIT-4`                 |
| 保留期策略**读不出来**           | **整轮失败**：一个字节都不删 | 零提交（无删除、无审计）                       | `TC-RET-APP-12` / `TC-RET-SET-3`                  |
| 租户名录**读不出来**             | **整轮失败**：一个字节都不删 | 零提交                                         | `TC-RET-APP-13`                                   |
| **一个**（租户, 表）清理**失败** | **只影响这一个**（租户, 表） | 其它（租户, 表）照常；失败项进汇总；退出码 `1` | `TC-RET-APP-11` / `TC-RET-RUN-2` / `TC-RET-RUN-5` |

> **规则 CT-105**（保留期天数**只**来自配置表）：六个键（`call_records_days` /
> `audit_events_days` / `tasks_days` / `events_days` / `logs_days` / `traces_days`）
> **不得出现在代码里**——删除的时间线一律由读到的策略算出。缺项 / 非整数 / 小于 1 天 →
> **报错并让整轮失败**，绝不退回内置默认值。
>
> **规则 CT-106**（每条清理 SQL 都带**显式** `tenant_id` 与**显式**时间谓词）：不允许
> 依赖 RLS 兜底（ES-54 / ES-56）。时间型目标必须带时间谓词；**存在性谓词**的目标
> （配置项孤儿行）显式声明"没有时间截止线"，而不是偷偷复用别的键。
>
> **规则 CT-107**（分批删除用子查询 `LIMIT`）：PostgreSQL 的 `DELETE` **不支持** `LIMIT`，
> 分批必须写成 `DELETE ... WHERE id IN (SELECT ... LIMIT $n)`，且**每批一个事务**。
>
> **规则 CT-108**（逐（租户, 表）写审计，**零行也写**）：清理动作 `system.retention.cleanup`
> 的 `detail` **只**含 `table` 与 `deleted` 两个键；删了 0 行也要写（`deleted = 0`）。
>
> **规则 CT-109**（失败**按（租户, 表）隔离**）：一张表清理失败只影响这一个（租户, 表），
> 其它（租户, 表）照常清理；汇总里记下失败项；运行器为**每个**失败项写一条告警，
> 且**退出码为 `1`**——让 CronJob 能看出这轮没干完。

### 11.21 M5 异步任务执行切片的分层用例（`TC-TASK-MOD-*` / `TC-TASK-PKG-*` / `TC-POLLER-*` / `TC-COUNTER-CLIENT-*` / `TC-COUNTER-LAZY-*` / `TC-DISPATCH-*` / `TC-CANCEL-*`）

异步任务此前**只有受理、没有执行者**：受理在 `apps/api`（落 `tasks` 行、返回 `task_id` 与 `poll_url`），
但仓库里**没有任何进程会去把 `pending` 的任务取出来执行**——任务停在 `pending`，
直到 24 小时上限把它置成 `timeout`（`30009`）。这一轮把执行侧补齐，落成两个新单元：

| 单元           | 位置                    | 承担什么                                                    |
| -------------- | ----------------------- | ----------------------------------------------------------- |
| **独立进程**   | `apps/worker-task`      | 装配、轮询、触发执行、回收（生产是独立 Deployment，2 副本） |
| **共享领域包** | `packages/task-runtime` | 任务状态机、轮询器、执行器、结果外置的规则                  |

**两个进程、一份规则**：受理在 `apps/api`，执行在 `apps/worker-task`，
而状态机**只有一份**（`packages/task-runtime`，ES-95）——两份状态机等于没有状态机：
受理侧认为"任务是 `pending`"，执行侧却按另一套判定改写状态，任务就会永远停在中间态。

**这一族没有 HTTP 表面**：`worker-task` 用 `createApplicationContext` 启动，**不监听 HTTP**，
所以断言落在**状态迁移与副作用**上——任务落到哪个状态、结果内联还是外置、水位减没减掉。

#### 新增的七个系列

| 系列                  | 实现位置                                                             | 条数 | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-POLLER-*`         | `packages/task-runtime/test/task-poller.test.ts`                     | 4    | 轮询器：先读**跨租户**名录再**逐租户**取 `pending` 任务；取任务时按租户过滤，**不跨租户取**；执行上下文带租户与**任务自己的**项目（不是轮询器自己的上下文）；**一个租户取任务失败不影响其它租户**、**单个任务执行失败不影响同批的其它任务**；乐观锁未命中（`executed=false`）算**跳过**不算失败                                                                                                   |
| `TC-COUNTER-CLIENT-*` | `packages/agent-runtime/test/node-redis-counter.client.test.ts`      | 3    | Redis 命令映射（`incr`→`INCR` / `incrby`→`INCRBY` / `decr`→`DECR` / `expire`→`EXPIRE` / `get`→`GET` 且键不存在返回 `null`）；命令失败**原样透传**（由上层 fail-closed 包装）；连接**建立与关闭**；连接失败**启动即失败**（不带病运行）                                                                                                                                                            |
| `TC-COUNTER-LAZY-*`   | `packages/agent-runtime/test/node-redis-counter.client.lazy.test.ts` | 3    | 惰性连接：**构造时不连**，第一次命令才连；连上后**复用同一个**连接；连接失败**原样透传**（上层包装成 `50002`）；连接失败后**下一次命令会重试**（不是把失败缓存住）；`disconnect` 关闭底层连接                                                                                                                                                                                                     |
| `TC-DISPATCH-*`       | `apps/api/test/runtime/task-dispatcher.test.ts`                      | 2    | 受理后**立即唤醒**轮询器（不排队等下一轮）；**唤醒失败不抛错**——任务停在 `pending`，由 24 小时上限兜底                                                                                                                                                                                                                                                                                            |
| `TC-CANCEL-*`         | `apps/api/test/runtime/task-dispatcher.test.ts`                      | 2    | 取消**传导到智能体**（解析**受理时**的部署再投递）；任务不存在 → 返回 `false` **不抛错**；上游拒绝 → 返回 `false` **不抛错**                                                                                                                                                                                                                                                                      |
| `TC-TASK-MOD-*`       | `apps/worker-task/test/app.module.test.ts`                           | 12   | 装配：根模块可被装配；模块元数据里**没有注册 HTTP 控制器**；轮询批量来自 `PLATFORM_TASK_POLL_BATCH_SIZE`；轮询周期来自 `PLATFORM_TASK_POLL_INTERVAL_SEC`（秒 → 毫秒）；轮询器**总是启用**（api 侧的开关管不到 worker）；水位计的键前缀与 api 侧**逐字一致**；出向调用的应用服务与任务仓储被装配；注入令牌**稳定**；进程退出时**关闭连接池**；客户端支持关闭时退出**关掉连接**、不支持时**不报错** |
| `TC-TASK-PKG-*`       | `packages/task-runtime/test/index.test.ts`                           | 6    | **包的公开出口**：状态机原语（`canTransition` / `decideCancel` / `evaluateTaskExpiry` / `isTerminalStatus`）与终态集合从**根入口**导出；24 小时上限常量 `TASK_MAX_LIFETIME_MS` 从根入口导出；结果外置门槛与对象前缀从根入口导出；轮询器与执行器从根入口导出；根入口**不导出**基础设施实现（纯调用方不加载 `pg`）；`domain` / `application` / `infrastructure` 三个**子路径入口**各自可用          |

#### 迁移到 `packages/*` 的既有系列

这一轮把运行期的用例**跟着代码一起搬进 `packages/`**——编号**一个没改**（规则 CT-18）：

| 系列                           | 现在的位置                                                            | 原来在                          |
| ------------------------------ | --------------------------------------------------------------------- | ------------------------------- |
| `TC-ASYNC-DOM-*`               | `packages/task-runtime/test/task-lifecycle.test.ts`                   | `apps/api/test/domain/`         |
| `TC-ASYNC-EXT-*`               | `packages/task-runtime/test/result-externality.test.ts`               | `apps/api/test/`                |
| `TC-STORAGE-S3-*`              | `packages/task-runtime/test/s3-task-result.store.test.ts`             | `apps/api/test/infrastructure/` |
| `TC-SCHED-*`                   | `packages/task-runtime/test/task-poller.scheduler.test.ts`            | `apps/api/test/infrastructure/` |
| `TC-RUNTIME-REPO-*`（1~5、10） | `packages/agent-runtime/test/postgres-runtime.repositories.test.ts`   | `apps/api/test/infrastructure/` |
| `TC-RUNTIME-REPO-*`（6~9）     | `packages/task-runtime/test/postgres-task.repository.test.ts`         | `apps/api/test/infrastructure/` |
| `TC-COUNTER-REDIS-*`           | `packages/agent-runtime/test/redis-invocation-counter.test.ts`        | `apps/api/test/infrastructure/` |
| `TC-OBS-REPO-1` / `-2`         | `packages/agent-runtime/test/postgres-call-record.repository.test.ts` | `apps/api/test/infrastructure/` |

#### 矩阵：受理侧与执行侧必须对得上

| 情况               | 受理侧（`apps/api`）                              | 执行侧（`apps/worker-task`）                          | 用例                                   |
| ------------------ | ------------------------------------------------- | ----------------------------------------------------- | -------------------------------------- |
| 正常受理           | 落 `tasks` 行（`status='pending'`）+ **锁定部署** | 按 `tasks.deployment_id` **反查**路由，**不重走灰度** | `TC-RUNTIME-REPO-6` / `TC-TASK-APP-14` |
| 部署在受理后被下线 | 受理**照常**返回 `task_id`                        | 按"部署不存在"失败，**不重新选路**                    | `TC-TASK-APP-14`                       |
| 智能体返回大结果   | —                                                 | 结果 **> 256KB** 外置为 `{"__ref":"s3://…"}`          | `TC-ASYNC-EXT-*` / `TC-STORAGE-S3-3`   |
| 智能体失败         | —                                                 | 任务落终态并记错误码，查询端点**仍返回 200**          | `TC-ASYNC-DOM-*` / `TC-TASK-APP-3`     |
| 24 小时未完成      | —                                                 | 置终态 `timeout` 并记 `30009`                         | `TC-ASYNC-DOM-*` / `TC-TASK-APP-12`    |
| 在途任务水位       | 加一（键 `tenant:…:project:…:inflight_tasks`）    | **减一**（**同一个键**）                              | `TC-TASK-APP-13` / `TC-TASK-MOD-6`     |

> **规则 CT-110**（受理与执行**锁同一个部署**）：执行时按 `tasks.deployment_id` 反查路由，
> **不重走灰度**；部署已下线 / 删除时按"部署不存在"（`20011`）失败，**不重新选路**——
> 否则任务的结果取决于执行时刻的权重分布，不可复现（C-109）。
>
> **规则 CT-111**（水位计的键**两侧逐字一致**）：受理侧加与执行侧减必须是**同一个**
> Redis 键（`tenant:{tenant_id}:project:{project_id}:inflight_tasks`），前缀取
> `RATE_LIMIT_REDIS_KEY_PREFIX`（默认 `visor:rl:`）。键不一致 → 在途任务数**只增不减**，
> 限流会在跑了一段时间之后把整个租户拒之门外（RQ-19）。
>
> **规则 CT-112**（`worker-task` **没有 HTTP 表面**）：根模块**不注册任何 controller**；
> 轮询周期**只**来自 `PLATFORM_TASK_POLL_INTERVAL_SEC`（秒 → 毫秒）；
> `PLATFORM_TASK_POLLER_ENABLED` **管不到它**——那个开关只决定 api 进程内要不要轮询，
> worker 存在的意义就是轮询。
>
> **规则 CT-113**（垂直切片的端口用**结构化类型**满足，**零包间依赖**）：
> `TaskInvocationGateway` 由 `packages/agent-runtime` 的 `AgentInvocationService.invokeLocked()`
> **结构化满足**，`TaskGaugeCounter` 由 `RedisInvocationCounter.decrementGauge(scope)` 结构化满足。
> `packages/task-runtime` **不得** import `packages/agent-runtime`（ES-14 / ES-95）——
> 端口是**形状**而不是引用。

---

### 11.22 M2 适配器宿主切片的分层用例（`TC-ADAPTER-*`）

`adapted` 模式的适配逻辑此前住在 `packages/adapter-sdk` 里、由 `apps/api` **同进程**调用。
[ADR-0019](../../adr/0019-adapter-host-process-and-internal-rpc.md) 把宿主**独立成一个进程**
`apps/adapter-runtime`，平台与宿主之间走**内部 RPC**（内部令牌 + 平台包络），
并把适配领域内核补齐成一条完整的运行时切片。

这一族有 **17 个系列 / 140 条编号**，分布在**三个单元**上：

| 单元           | 位置                     | 承担什么                                                                        |
| -------------- | ------------------------ | ------------------------------------------------------------------------------- |
| **共享领域包** | `packages/adapter-sdk`   | 适配领域内核、注册表、执行服务、流服务、出站 HTTP、两个参考 Profile             |
| **独立进程**   | `apps/adapter-runtime`   | 内部 RPC 端点、请求体校验、宿主用例、内部令牌守卫、异常过滤器（**无对外端口**） |
| **平台侧出向** | `packages/agent-runtime` | 内部 RPC 客户端、`adapted` 分流、生效超时取值、调用记录落库                     |

#### 17 个系列

| 系列                                                             | 条数      | 落点                                                                                | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-ADAPTER-RPC-*`                                               | 11        | `apps/adapter-runtime/test/internal-rpc.contract.test.ts`                           | 宿主端点表面：令牌缺失 / 不匹配 → `401` + `40002`；Profile 未注册 → `20015`；同步成功 → `200` + 恒定 6 字段包络；失败必有非 2xx 且 `data` 恒为 `null`；请求体不是合法 JSON → `400` + `10002`；流式 → SSE 且 `seq` 从 1 递增；流没能建立 → 非 2xx + 包络；`/healthz` 200 / `/readyz` 200；凭证明文不进响应体与 `details`；能力开关关闭 → `20015` 且 `/healthz` 仍 200、`/readyz` 503 |
| `TC-ADAPTER-REQ-*`                                               | 18        | `apps/adapter-runtime/test/adapter-host.request.test.ts`                            | 请求体逐字段校验：缺省 `version` / `stream` / `async` 的默认值；`options.timeout_ms` **优先于** `runtime.timeout_ms`；凭证明文被带进上下文（宿主负责注入上游）；`adapter_config` 与 `traceparent` 原样透传；非对象 / 缺 `capability` / 缺 `scope` / `scope` 缺字段 / 枚举越界 / 非有限数字 / 类型不对 → `10001`；**错误详情里只有字段路径，没有收到的值**                           |
| `TC-ADAPTER-HOST-*`                                              | 16        | `apps/adapter-runtime/test/adapter-host.service.test.ts`                            | 宿主就绪判定（开关开启 / 关闭 / Profile 装载失败三种形态）；同步调用（成功 / 能力开关关闭 / Profile 未注册 / 请求体非法 / 上游失败 **码原样透传** / 上游被取消 → `50002`）；流式调用（能力闸门不通过 → `30008`；`options.stream` 不为 true → `10001`；正常开流以 `start` 开头；**流内失败以 `error` 事件收尾而不是抛错**；上游没吐完 → 补一个 `error(30015)`）                      |
| `TC-ADAPTER-AUTH-*`                                              | 11        | `apps/adapter-runtime/test/internal-token.guard.test.ts`                            | 内部令牌守卫：Bearer 正确放行；scheme 大小写不敏感（RFC 6750）；头名大小写不敏感；令牌**逐字**比对（大小写不同即拒）；不带 / 不匹配 / scheme 不是 Bearer / 没有空格分隔 → `401`；**不区分**「没带」与「带错了」                                                                                                                                                                     |
| `TC-ADAPTER-FILTER-*`                                            | 17        | `apps/adapter-runtime/test/platform-exception.filter.test.ts`                       | 统一异常过滤器：包络恒定 6 字段、失败时 `data` 恒为 `null`；`code → HTTP` 是**函数**（400 / 401 / 404 / 405 / 413 / 415 各自落到对应的码）；请求体不是合法 JSON → `10002`（**不是** `10001`）；未知异常 → `50001` 且原始信息**只进日志**；敏感键**整体删除**（含嵌套对象与数组）；链路上下文优先取平台侧传来的标识                                                                  |
| `TC-ADAPTER-ASM-*`                                               | 6         | `apps/adapter-runtime/test/adapter-host.assembly.test.ts`                           | 装配层：开关关闭 → **不装载**任何 Profile；装载失败**不让宿主起不来**（失败被记进 `loadErrors`，成功的那些仍然注册上了）；装载错误带 `id@version`；两次装配得到**互不影响**的注册表                                                                                                                                                                                                 |
| `TC-ADAPTER-MOD-*`                                               | 8         | `apps/adapter-runtime/test/app.module.test.ts`                                      | 装配：根模块可被装配；注册了三个控制器（内部 RPC + 两个探针）；宿主用例服务被装配；鉴权守卫与异常过滤器被装配；内部令牌来自配置且**逐字**取自 `AUTH_INTERNAL_TOKEN`；注入令牌**稳定**；能力开关关闭时装配**不装载**任何 Profile，开启时**装载**参考 Profile                                                                                                                         |
| `TC-ADAPTER-CLI-*`                                               | 8         | `packages/agent-runtime/test/adapter-runtime.client.test.ts`                        | 平台侧客户端：同步打到 `/internal/adapter-runtime/v1/invoke`、流式打到 `.../invoke/stream`；请求体**逐字**等于契约 §3；带内部令牌与平台链路标识头；同步失败**不抛错**（由应用层归一化）；流没能建立 → 抛 `PlatformError` 且**宿主包络里的码原样带出**；非包络体归为 `50002`；流内事件按 SSE 帧解析；传输层失败抛错而**不是**平台包络；超时中止；`baseUrl` 末尾斜杠被规整            |
| `TC-ADAPTER-SVC-*`                                               | 7         | `packages/agent-runtime/test/agent-invocation.adapted.test.ts`                      | 平台侧分流：请求体携带 `scope` / `runtime` 快照 / `trace`；**`options.timeout_ms` 是平台侧算好的生效超时**（不是调用方的原始选项）；未接入宿主 → 一律 `20015`；未声明 Profile → `20015`；出向凭证缺失 → `20003`（**不被翻译成 `50002`**）；宿主业务错误**码原样抛出**且记为 `biz_error`；流式事件原样透出；`adapted` 模式同样写 `call_records`（`meta.contract_mode = "adapted"`）  |
| `TC-ADAPTER-DOM-*`                                               | 8         | `packages/adapter-sdk/test/adapter-domain.test.ts`                                  | 适配领域内核：Profile 标识规则、包络构造（6 字段恒定）、凭证注入、超时语义、能力闸门、错误翻译、流式序列重排、家族能力上界                                                                                                                                                                                                                                                          |
| `TC-ADAPTER-BASE-*` / `TC-ADAPTER-HTTP-*`                        | 3 / 6     | `packages/adapter-sdk/test/adapter-infrastructure.test.ts`                          | 适配基类默认行为（默认流式不支持 / 默认取消静默成功 / 默认健康探测不健康）；出站 HTTP 客户端（一次性调用 / 超时 / 调用方取消 / 流式调用 / URL 拼接 / 行读取与 SSE 解析）                                                                                                                                                                                                            |
| `TC-ADAPTER-REF-*` / `TC-ADAPTER-ROBUST-*`                       | 7 / 6     | `packages/adapter-sdk/test/adapter-reference.test.ts`、`adapter-robustness.test.ts` | 两个参考 Profile（`legacy-rest` / `openai-compat`）的标识、调用与映射、错误翻译、SSE 流式；畸形上游的鲁棒性（畸形响应 / 畸形 `adapter_config` / 畸形流 / 畸形消息输入 → `30004`）                                                                                                                                                                                                   |
| `TC-ADAPTER-REG-*` / `TC-ADAPTER-EXEC-*` / `TC-ADAPTER-STREAM-*` | 2 / 4 / 2 | `packages/adapter-sdk/test/adapter-runtime.test.ts`                                 | 注册表（注册与查找、注册约束）；执行服务（运行期拦截、成功与失败归一化、超时、**取消不是错误**）；流服务（能力闸门与序列、中止的收尾）                                                                                                                                                                                                                                              |

#### 矩阵一：超时**只算一次**（ADR-0019 §七）

| 位置              | 做什么                                                                                                                                   | 用例                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **平台侧**        | `effectiveCallTimeoutMs(manifest, options, deployment)` 夹取到 `[100, 600000]`，写进 `options.timeout_ms`                                | `TC-TIMEOUT-DOM-*` / `TC-ADAPTER-SVC-1`  |
| **内部 RPC 边界** | `options.timeout_ms` 是**请求体字段**，宿主原样收到                                                                                      | `TC-ADAPTER-REQ-4` / `TC-ADAPTER-REQ-5`  |
| **宿主侧**        | **直接采用** `options.timeout_ms`；**不再**与 `runtime.timeout_ms` 取 min；缺失时才回退到 `runtime.timeout_ms`                           | `TC-ADAPTER-REQ-4` / `TC-ADAPTER-REQ-5`  |
| **SDK 内部**      | 仍按 [适配器契约 §7.2](../../contracts/adapter-contract.md) 取 min——但平台算出的值已经 **≤** 另外两个候选，再取一次 min 结果**逐字相同** | `TC-ADAPTER-DOM-4` / `TC-ADAPTER-HTTP-2` |

> **为什么"算两遍"是缺陷**：若宿主再与 `runtime.timeout_ms` 取一次 min，就可能出现
> "平台说 100 ms、实际 50 ms 就断了"的偏差——用户看到的生效超时与平台记的不一致。
> 反过来（宿主取更宽松的那个）同样错：**平台侧记的**超时才是对调用方生效的那个。

#### 矩阵二：凭证明文**去哪**

| 位置            | 允许出现                               | 禁止出现                       |
| --------------- | -------------------------------------- | ------------------------------ |
| 内部 RPC 请求体 | `credential.value`（宿主负责注入上游） | —                              |
| 宿主上下文      | `context.credential`                   | —                              |
| 响应体          | —                                      | 凭证明文（**任何**形态）       |
| `details`       | 字段**路径**（如 `"scope.tenant_id"`） | **收到的值**（回显值等于泄漏） |
| 日志            | —                                      | 凭证明文（ES-61）              |

用例：`TC-ADAPTER-REQ-18`（详情里只有路径）/ `TC-ADAPTER-RPC-9`（明文不进响应体与 details）。

#### 矩阵三：能力开关关闭时的**宿主形态**

| 观察点     | 期望                    | 用例                                      |
| ---------- | ----------------------- | ----------------------------------------- |
| `/healthz` | **200**（进程活着）     | `TC-ADAPTER-RPC-11`                       |
| `/readyz`  | **503**（不服务调用）   | `TC-ADAPTER-RPC-11`                       |
| 同步调用   | `20015`（非 2xx）       | `TC-ADAPTER-RPC-10` / `TC-ADAPTER-HOST-5` |
| 流式调用   | `20015`（非 2xx，包络） | `TC-ADAPTER-HOST-13`                      |
| 装配       | **不装载**任何 Profile  | `TC-ADAPTER-MOD-7`                        |

> **规则 CT-114**（`scope` 必填）：内部 RPC 的请求体**必带** `scope`——租户 / 项目 / 环境 /
> 智能体身份五项缺一即 `10001`，且 `details` 只回显**字段路径**。宿主**不查库**、**不反查租户**、
> **不猜**——猜出来的租户比没有租户更危险。
>
> **规则 CT-115**（生效超时只算一次）：平台侧算出的生效超时写进内部 RPC 的 `options.timeout_ms`，
> 宿主**直接采用**，**不再**与 `runtime.timeout_ms` 取 min；`options.timeout_ms` 缺失时才回退到
> `runtime.timeout_ms`（ADR-0019 §七）。
>
> **规则 CT-116**（内部 RPC 不进对外 OpenAPI）：内部 RPC 的端点**只经内部令牌可达**，**不进**
> 对外 OpenAPI 契约（C-59）；「没带令牌」与「令牌不匹配」对外**同口径**（`401` + `40002`），
> 不泄露"令牌存不存在"。
>
> **规则 CT-117**（凭证明文不回显）：宿主的入参校验错误只回显**字段路径**，不回显**收到的值**；
> 凭证明文**不进**响应体、`details` 与日志（ES-61）。
>
> **规则 CT-118**（能力开关关闭是"正常停用"）：调用一律 `20015`，而 `/healthz` 仍 `200`、
> `/readyz` `503`——把主动关停报成不健康，会让运维把一次开关操作当成事故处理
> （ADR-0019 §四 / [内部 RPC 契约 §8](../../contracts/adapter-runtime.md)）。

### 11.23 项目 / 环境 / 成员切片的分层用例（`TC-PROJECT-*` / `TC-ENV-*` / `TC-MEMBER-*` / `TC-PROJDOMAIN-*` / `TC-PROJ-HTTP-*` / `TC-PROJ-REPO-*`）

这一族是 `apps/api` 里**第一个完全自足**的纵向切片：项目、环境、成员三张表都在 `apps/api` 自己的
`domain → application → infrastructure → interface` 四层里闭环——不跨应用（ES-1），
也不碰事件总线 / 编排 / 智能体配置那些**尚未落地**的模块。

它同时是 [API 索引 §2.1](../../contracts/api-index.md) 里 **A 类路径**的第一次真实落地：A 类路径有**两种落点**——
**集合根**（租户作用域）与**项目内**（带 `project_id`），两者的 `ctx.project_id` 与授权口径**完全不同**
（[角色与权限 RP-15](../../security/roles-permissions.md)）。

这一族有 **6 个系列 / 99 条编号**，分布在**四个单元**上：

| 单元                       | 位置                                    | 承担什么                                             |
| -------------------------- | --------------------------------------- | ---------------------------------------------------- |
| **领域（纯 TS）**          | `apps/api/src/domain/projects/`         | 项目名 / 环境名校验、角色等级序与授予方向判定        |
| **应用（用例 + 端口）**    | `apps/api/src/application/projects/`    | 十二个操作的开荒、审计写入、删除前置判定、成员增删改 |
| **基础设施（PostgreSQL）** | `apps/api/src/infrastructure/projects/` | 四个仓储的 SQL 与行映射（RLS 兜底）                  |
| **接口（HTTP 表面）**      | `apps/api/src/interface/projects/`      | 三个控制器、入参校验、租户作用域守卫                 |

#### 6 个系列

| 系列              | 条数 | 落点                                                                            | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | ---- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TC-PROJECT-*`    | 15   | `apps/api/test/projects/project.usecase.test.ts`                                | 一次开荒写四张表（项目 + 四个内置环境 + owner 成员行 + 默认告警规则）；只写一条 `project.create` 审计；项目名非法 → `10001` 且不开荒；平台默认告警规则**缺失 / 阈值量纲与能力不符 / 能力名不在闭集** → `50001`；租户边界只来自 `ctx`；创建**不依赖** `ctx.project_id`；列表条目与分页元数据、`has_next` 由 `total` 与分页算出；项目不存在 → `10004`；**什么都没改 → 不写库、不写审计**；有变化 → 写 `project.update` 审计（`changed_fields` / `before` / `after`）；软删除并写 `project.delete` 审计（`cascade = 0`）                                                                                                                                                                                                                                                                                                                                                                      |
| `TC-ENV-*`        | 12   | `apps/api/test/projects/environment.usecase.test.ts`                            | 列出项目下的全部环境（**不分页**）；项目边界来自 `ctx`；写入并写 `environment.create` 审计；环境名非法 / 超 32 字符 → `10001` 且不写库；什么都没改 → 不写库、不写审计；有变化 → 写 `environment.update` 审计；**四类引用**（enabled 部署 / 已停用部署 / 调用记录 / 编排）任一存在 → `20012` 且 `details` 带 `current_state` / `attempted_action` / `allowed_actions`；无引用 → **物理删除**并写 `environment.delete` 审计（`cascade = 0`）                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `TC-MEMBER-*`     | 12   | `apps/api/test/projects/member.usecase.test.ts`                                 | 成员列表条目与分页元数据、`has_next`；新增 → `member.add` 审计；改角色 → `member.role_change` 审计（`from_role` / `to_role`）；**角色没变 → 不写库、不写审计**；授予 `project_owner` → `40004`；赋比操作者更高的角色 → `40004`（RP-10：角色只能往下派）；**降级最后一个 owner → `10005`**；移除成员 → `member.remove` 审计；成员不存在 → `10004`；移除最后一个 owner → `10005`；角色集合为空 → `40004`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `TC-PROJDOMAIN-*` | 18   | `apps/api/test/domain/project-rules.test.ts`                                    | 项目名：合法 / 大写开头非法 / 总长 2 ~ 64 / 含下划线·点·空格非法；环境名：合法（含下划线）/ 大写开头非法 / 总长 2 ~ 32；内置环境名与默认环境；角色等级序与文档一致、`rank` 越小越强、`highestRole` 取集合里最强的一个（单值同样成立）；授予方向：不能授予高于操作者的角色 / **不能授予 `project_owner`——即使操作者自己就是 owner** / 降级方向允许（owner → admin 是移交）/ 同级允许 / **owner 是唯一不能经 `member:write` 授予的角色** / 更弱的角色不能授予更强的角色                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `TC-PROJ-HTTP-*`  | 21   | `apps/api/test/projects/projects.controller.test.ts`                            | 包络恒定 6 键；`POST /v1/projects` → `201`；未知字段 / `name` 不是字符串 → `10001` 且**用例不被调用**；`GET /v1/projects` → `200` 带分页元数据；`GET` / `PATCH` / `DELETE /v1/projects/{id}` 的响应形状；**租户零项目时无角色的用户也能创建首个项目**；**租户已有项目时 → `403` / `40004`**；**租户零项目时能看到空列表而不是 403**；环境的列表 / 创建 / 更新 / 删除的响应形状与入参校验；成员的列表 / `PUT` / `DELETE` 的响应形状（`PUT` 缺 `role` 或角色不在闭集 → `10001`）；**`viewer` 不能删项目 → `403` / `40004`**                                                                                                                                                                                                                                                                                                                                                                  |
| `TC-PROJ-REPO-*`  | 21   | `apps/api/test/infrastructure/postgres-project-governance.repositories.test.ts` | 三个 PostgreSQL 仓储的 **SQL 纪律**：查询恒带 `tenant_id` 条件、跨表 JOIN 带 `tenant_id`（ES-56）、**没有 `SELECT *`**（ES-54）、行映射只取**显式列清单**；软删除写 `status = 'deleted'` + `deleted_at = now()` 而**不是** `DELETE FROM`；`platform_settings` 是**全局表**、不带 `tenant_id`；开荒**一个事务四张表**、只有一次 `BEGIN` / 一次 `COMMIT`；唯一键冲突（`23505`）翻译成 `10005 CONFLICT`；环境 `is_default` 让位时**先 `UPDATE` 再 `INSERT`**（同一事务）；删环境是**物理删除**（`DELETE FROM environments` + `RETURNING id`）、**不写** `deleted_at`；引用计数**四类**齐发且各带 `tenant_id`、enabled 部署额外带 `status = 'enabled'`；成员写入是 `ON CONFLICT (project_id, user_id) DO UPDATE` 的 **upsert**、读不回结果 → `50001`；owner 计数**只数** `role = 'project_owner'` 的行；三个仓储的每条语句都在**带 `set_config('app.tenant_id', …)` 的事务**里且连接**已归还** |

#### 矩阵一：A 类路径的**两种落点**

| 落点                          | operation                        | `ctx.project_id`    | 角色来源                                          | 越权时  |
| ----------------------------- | -------------------------------- | ------------------- | ------------------------------------------------- | ------- |
| **集合根**（租户作用域）      | `createProject` / `listProjects` | 恒为**空串 `""`**   | 本租户下**全部项目**的成员行角色**并集**（RP-15） | `40004` |
| **项目内**（带 `project_id`） | 其余 **10** 个                   | 恒为路径里的项目 id | 该项目内的成员行角色                              | `40001` |

> 集合根的端点**不做** `40001` 项目边界校验——路径里根本没有项目可校验；
> 它的数据范围改由**仓储**收紧：`listProjects` 只返回当前用户**作为成员**的项目。

#### 矩阵二：租户自举（零项目 → 首个项目）

| 租户内项目数 | `createProject`                                    | `listProjects`                       |
| ------------ | -------------------------------------------------- | ------------------------------------ |
| **0**        | **放行**——创建者自动成为首个项目的 `project_owner` | **放行**，返回**空数组**（不是 403） |
| **≥ 1**      | 回到常规 RBAC 判定                                 | 回到常规 RBAC 判定                   |

> 少了这一条，新租户的**第一个**用户会卡死在"没有任何项目 → 拿不到任何角色 → `project:create` 永远 403"的死结里。

#### 矩阵三：删环境的**四类引用**（先数引用再删）

| 引用来源                                                   | `current_state`             | 结果                                                      |
| ---------------------------------------------------------- | --------------------------- | --------------------------------------------------------- |
| `agent_deployments.environment_id`（`status = 'enabled'`） | `enabled_deployment_exists` | `20012`（HTTP 409）                                       |
| `agent_deployments.environment_id`（已停用）               | `deployment_exists`         | `20012`                                                   |
| `call_records.environment_id`                              | `call_records_exist`        | `20012`                                                   |
| `orchestrations.environment_id`                            | `orchestrations_exist`      | `20012`                                                   |
| **无引用**                                                 | —                           | **物理删除** + `environment.delete` 审计（`cascade = 0`） |

> `environments` **没有** `deleted_at`，而三张引用表的外键**都没有** `ON DELETE`——
> 所以删除前**必须先数引用**，不能靠数据库报错兜底（ES-57：不能从"0 行受影响"反推授权或存在性）。

> **规则 CT-119**（**租户作用域端点的授权与自举**）：落在集合根的 A 类端点（`createProject` / `listProjects`）
> 的 `ctx.project_id` **恒为空串** `""`，角色取**本租户下全部项目的成员行角色并集**（RP-15）；
> 本租户**尚无任何项目**时 `project:create` 与 `project:read` **不要求角色**——创建者自动成为首个项目的
> `project_owner`，列表返回**空数组而不是 403**；一旦租户有了项目就**立刻**回到常规 RBAC 判定。
>
> **规则 CT-120**（**项目至少留一个 owner**）：降级或移除**最后一个** `project_owner` 必须 `10005 CONFLICT`；
> `member:write` **绝对不能**授予 `project_owner`——哪怕操作者自己就是 owner，owner 只能经平台运营通道产生。
>
> **规则 CT-121**（**删环境先数引用再删**）：`environments` **没有** `deleted_at`，三张引用表的外键**都没有**
> `ON DELETE`——删除前**必须先数引用**，四类引用任一存在即 `20012` 并带 `current_state` / `attempted_action` /
> `allowed_actions`；无引用才物理删除，`detail.cascade` **恒为 0**。
>
> **规则 CT-122**（**项目删除是软删除且不级联**）：`projects` 有 `deleted_at`，删除只置软删位；
> 环境 / 成员 / 部署各自是独立实体，**不随项目连带删除**，因此 `project.delete` 的 `detail.cascade`
> **恒为 0**——写出来是为了让审计检索能一眼看出"没有连带影响"。

> **规则 CT-123**（**仓储层的 SQL 纪律**）：项目 / 环境 / 成员三个仓储的每一条语句都必须在
> **带 `tenant_id` 条件**的**显式列清单**下书写——**不写** `SELECT *`（ES-54）、跨表 JOIN **必须**带
> `tenant_id`（ES-56）、占位符与参数**一一对应**（`$1..$n` 连续不跳号）；唯一键冲突（`23505`）翻译成
> `10005 CONFLICT`、读不回结果翻译成 `50001`；软删除与物理删除**分开写**（`projects` 走
> `status = 'deleted'` + `deleted_at = now()`，`environments` 走 `DELETE FROM`）；开荒**一个事务四张表**；
> 每个仓储的所有语句都在**设了 `app.tenant_id` 的事务**里执行且连接**归还**。

### 11.24 调试调用切片的分层用例（`TC-DEBUG-APP-*` / `TC-DEBUG-HTTP-*`）

`debugAgent`（`POST /v1/projects/{project_id}/agents/{agent_id}/debug`）在协议层与 `invokeAgent`
是**同一种东西**——同样的能力名、同样的入参、同样的选路、同样的出向凭证解析、同样的调用记录落库；
差别只有**权限点**、**环境闸门**与**审计动作**三处（[api-index §4.2](../../contracts/api-index.md) AI-26 ~ AI-28）。

因此这一族的测试重点**不在**"调试能不能调通"，而在**那三处差别**——
以及一个容易被忽略的前提：**被闸门拦下的调试必须什么副作用都不产生**。

这一族有 **2 个系列 / 11 条编号**，分布在**三个单元**上：

| 单元                   | 位置                                                                | 承担什么                                                 |
| ---------------------- | ------------------------------------------------------------------- | -------------------------------------------------------- |
| **应用（调试用例）**   | `apps/api/test/application/debug-agent.usecase.test.ts`             | 环境闸门、异步拒绝、不落幂等键、闸门位置（不占 D2 额度） |
| **接口（HTTP 表面）**  | `apps/api/test/runtime/debug.controller.test.ts`                    | 包络、入参校验、角色矩阵、`40005` → HTTP 403 的错误映射  |
| **仓储（PostgreSQL）** | `packages/agent-runtime/test/postgres-runtime.repositories.test.ts` | 审计与调用记录**同事务**、审计详情按 A-15 白名单裁剪     |

#### 2 个系列

| 系列              | 条数 | 落点                                                    | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------- | ---- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TC-DEBUG-APP-*`  | 5    | `apps/api/test/application/debug-agent.usecase.test.ts` | ① dev 环境调用成功，调用记录 `call_kind='debug'`、`result='success'`，**出向请求恰好 1 次**，配套审计动作是 `agent.debug_invoke`、`resource_type='call'`、`resource_id` **等于**调用记录的 `call_id`，`detail` 的键集合**恰好** `call_kind` / `duration_ms` / `result`；test 环境**同样放行**；② prod / staging 环境 → `40005 ENV_FORBIDDEN`、`httpStatus === 403`、`details.environment` 是**环境名**，且**零**出向请求、**零**调用记录、**零**审计；③ `options.async=true` → `10001`，**不触达上游**；④ **不落幂等记录**（`saveCount === 0`）；⑤ 闸门在 **D2 之前**——被拒的调试**不**占用智能体级速率额度（`countedScopes` 里没有 `:agent:` 作用域） |
| `TC-DEBUG-HTTP-*` | 6    | `apps/api/test/runtime/debug.controller.test.ts`        | ① `POST .../debug` → `200`，包络**恒定 6 键**（`code` / `data` / `message` / `request_id` / `timestamp` / `trace_id`），`data` 是智能体返回的业务数据，路径里的 `agent_id` 与请求体一起透传给用例；② `options.async=true` → `400` / `10001`，且**用例不被调用**（CT-31 的校验在 Controller 层）；③ 缺 `capability` / 未知字段 / `options.stream=true` → `400` / `10001`，**用例不被调用**；④ `viewer` → `403` / `40004` 且 `details.required_action === 'agent:debug'`，`operator` 同样被拒；⑤ `developer` → `200`；⑥ 用例抛 `40005` → HTTP `403`，`details.environment` 透出                                                                          |

#### 矩阵：环境闸门的**每一格**都要有一个断言

| 选路命中的环境 | 结果                                                      | 出向请求 | 调用记录 | 审计  | 速率额度（D2） |
| -------------- | --------------------------------------------------------- | -------- | -------- | ----- | -------------- |
| `dev`          | **放行**，`call_kind='debug'`                             | 1        | 1        | 1     | 占用           |
| `test`         | **放行**，`call_kind='debug'`                             | 1        | 1        | 1     | 占用           |
| `staging`      | `40005`（HTTP 403）                                       | **0**    | **0**    | **0** | **不占用**     |
| `prod`         | `40005`（HTTP 403）                                       | **0**    | **0**    | **0** | **不占用**     |
| 选路失败       | `20013` / `20014` / `30001` / `30014`（**不是** `40005`） | **0**    | **0**    | **0** | **不占用**     |

> 最后一行的"**不是** `40005`"是 [C-141](../../conflict-ledger.md) 的裁决：**选路失败时压根没有 environment**，
> `details.environment` 无从填写，`40005` **不得抢先**。

> **规则 CT-124**（**调试端点的环境闸门与调用族审计**）：
> ① 闸门落在**选路之后、调用之前**（C-141 / AI-27 / RP-16）——被拒的调试**不**消耗 D2 额度、
> **不**做出向请求、**不**落 `call_records`、**不**写审计；② 选路失败时**优先**返回选路错误码，
> `40005` **不得抢先**；③ `detail.environment` **必填**且取**环境名**；
> ④ 调试**不接受** `Idempotency-Key`、**不接受** `options.async=true`（AI-26）；
> ⑤ 调用族的审计与 `call_records` **同事务**（A-41），动作名由 `call_kind` **映射**得到
> （`debug` → `agent.debug_invoke`，其余 → `agent.invoke`），**不得**在调用点拼接动作名（A-12）；
> ⑥ 审计 `detail` 按 A-15 的四个键（`call_kind` / `result` / `duration_ms` / `biz_code`）**白名单裁剪**，
> 白名单外的键**进不去**。

### 11.25 拓扑与概览读模型的切片用例（`TC-TOPO-APP-*` / `TC-TOPO-HTTP-*` / `TC-PROJVIEW-REPO-*` / `TC-OVERVIEW-APP-*` / `TC-OVERVIEW-HTTP-*`）

`getTopology`（`GET /v1/projects/{project_id}/topology`）与 `getProjectOverview`
（`GET /v1/projects/{project_id}/overview`）是观测读侧的两个**纯读**端点：没有请求体、
没有副作用、没有幂等键、**不写审计**。

这一族的测试重点**不在**"能不能取到数"，而在**两处被裁决过的口径**——

- **拓扑**（[C-142](../../conflict-ledger.md)）：两类依赖必须落在**不同的边类型**上；
  依赖边落在**智能体层**；`environment` 只收窄**部署维度**、**不裁**依赖边；
  `node_type` **连带**去掉端点已消失的边；项目不存在 → `10004`（**不**返回空图）。
- **概览**（[C-143](../../conflict-ledger.md)）：窗口是 **UTC 自然日**；
  `success_rate` 是**百分数**；**0 与缺失必须可区分**；在线 / 离线与 `agent_count`
  **同底**；九张卡是**同一时刻**的快照。

这一族有 **5 个系列 / 60 条编号**，分布在**四个单元**上：

| 单元                   | 位置                                                                                                                         | 承担什么                                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **应用（拓扑用例）**   | `apps/api/test/application/topology.usecase.test.ts`                                                                         | 五类节点齐全、两类依赖的边类型映射、过滤语义、状态取最坏、项目不存在 → `10004`                           |
| **应用（概览用例）**   | `apps/api/test/application/project-overview.usecase.test.ts`                                                                 | 比例 → 百分数、缺失 vs 0、UTC 自然日窗口、同底计数、字段集与 openapi `Overview` 一致                     |
| **接口（HTTP 表面）**  | `apps/api/test/observability/topology.controller.test.ts`、`apps/api/test/observability/project-overview.controller.test.ts` | 包络恒定 6 键、CT-31 入参校验、权限点元数据、角色矩阵、失败映射                                          |
| **仓储（PostgreSQL）** | `apps/api/test/infrastructure/postgres-project-view.repositories.test.ts`                                                    | ES-56 租户纪律（含 JOIN **两侧**）、ES-54 无 `SELECT *`、统计口径落在 SQL 上、**一次 load 只开一个事务** |

#### 5 个系列

| 系列                 | 条数 | 落点                                                                      | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ---- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-TOPO-APP-*`      | 12   | `apps/api/test/application/topology.usecase.test.ts`                      | ① 五类节点（`project` / `environment` / `agent` / `capability` / `dependency`）齐全，项目节点的显示名优先于内部名；② `business_dep` → `depends_on`、`runtime_dep` → `invokes`，两者 `kind` **不同**、**不合并**（TC-TOPO-3）；③ 部署边是三段 `deploys`（项目 → 环境 → 智能体 → 能力），环境 → 智能体那条的 `label` 是**版本号**；④ `node_type` 过滤只留该类节点，并**连带**去掉端点已消失的边（智能体 ↔ 智能体的依赖边两端都在，**保留**）；⑤ `environment` 过滤收窄部署但**不裁**依赖边，不在该环境部署的依赖端点退化成 `dependency` 节点；⑥ 作用域外的依赖端点渲染成 `dependency` 节点（`label` 是智能体名）；⑦ 智能体节点的 `status` 取作用域内**最坏**的运行态（`online` + `degraded` → `degraded`）；⑧ 项目不存在 → `10004`（**不**返回空图）；⑨ 能力节点的 `metrics` 带 `supports_stream` / `supports_async` / `dangerous`；⑩ 同一版本上的**多个能力**都挂到该版本的部署上（每个能力各一条部署边）；⑪ 同一智能体同一版本在**两个环境**各部署一次 →「智能体 → 能力」的部署边**只出现一次**（边 id 去重）；⑫ 运行态**不在闭集**内 → 状态落到 `unknown`（既不冒充 `online`，也不冒充 `offline`）                                                                                                                                                                                                                                                                                                                             |
| `TC-TOPO-HTTP-*`     | 12   | `apps/api/test/observability/topology.controller.test.ts`                 | ① `GET .../topology` → `200`，包络**恒定 6 键**；② `data` 是 `{ nodes, edges }` 两个数组，节点 / 边的形状与 openapi `Topology` 一致；③ `environment` 与 `node_type` **原样**透传给用例；④ 不给参数时用例收到**两个** `undefined`；⑤ 非法 `node_type` → `400` / `10001` + `details.field = "node_type"`，**用例不被调用**；⑥ `environment` 格式非法（非 `env_` 前缀）→ `400` / `10001` + `details.field = "environment"`；⑦ 未知查询参数 → `400` / `10001`（**不**静默忽略）；⑧ 端点声明的权限点元数据是 `topology:read`；⑨ 不是项目成员（角色集合为空）→ `403` / `40001` 且**用例不被调用**；⑩ 最低权限角色 `viewer` → `200`（`topology:read` 授予**全部 6 角色**）；⑪ 项目上下文取自**路径**（不是查询参数）；⑫ 用例抛 `10004` → `404` / `10004`，包络**仍是 6 键**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `TC-PROJVIEW-REPO-*` | 19   | `apps/api/test/infrastructure/postgres-project-view.repositories.test.ts` | 拓扑侧：① 六条 SQL **全部**带 `tenant_id = $1` 且**无** `SELECT *`；② 事务里设了 `app.tenant_id`；③ JOIN 的**两侧**都带 `tenant_id`（`a.tenant_id = d.tenant_id` / `v.tenant_id = d.tenant_id`，ES-56）；④ 部署查询排除 `d.status <> 'deleted'` 与 `d.deleted_at IS NULL`；⑤ 环境过滤落到 `$3`，不给过滤时**不带** `$3` 且参数只有两个；⑥ `kind` / `source` 归一到闭集（DDL 之外的取值**回落**）。概览侧：⑦ 六条 SQL **全部**带 `tenant_id = $1` 且**无** `SELECT *`；⑧ 两条 `call_records` 查询都带 `cr.call_kind <> 'debug'`；⑨ 在线 / 离线用 CTE **按智能体**聚合（`GROUP BY d.agent_id` + `bool_or(...)` + `count(*) FILTER (WHERE has_online)`）；⑩ 成功率用 `NULLIF(count(*), 0)`、P99 是 `percentile_cont(0.99) WITHIN GROUP (ORDER BY cr.duration_ms)`；⑪ Top 错误只取 `cr.result <> 'success'` 且 `cr.biz_code IS NOT NULL`，`LIMIT $4` 且参数是 `[tenant, project, windowStart, 10]`；⑫ **一次 `load` 只开一个事务**（`BEGIN` / `COMMIT` 各一次，连接只归还一次）——九张卡必须是**同一时刻**的快照；⑬ 告警只数 `al.status = 'firing'`；⑭ 项目查询命中 → 返回项目行（显示名可为 `null`）；⑮ 环境过滤落到 SQL 上（`$3`），不给过滤时**不带**该占位符；⑯ 空的 id 集合**直接返回空数组**、**不发 SQL**（省一次往返）；⑰ 六组聚合映射成一张快照（显示名优先、Top 错误按 `biz_code`）；⑱ 项目显示名为空时**回落内部名**；项目行缺失时项目名为**空**（**不是空串**）；⑲ 四张表的**行映射**（显式列 → 领域行，列名对不上就崩） |
| `TC-OVERVIEW-APP-*`  | 9    | `apps/api/test/application/project-overview.usecase.test.ts`              | ① 成功率从**比例**换算成**百分数**（`0.9975` → `99.75`）；② 没有调用时 `success_rate` **不返回**（不是 `0`）——序列化到 JSON 后该字段**整个消失**（CV-06）；③ P99 取整到整数毫秒（`812.4` → `812`），没有样本时**不返回**；④ 统计窗口起点是 **UTC 自然日零点**（`2026-12-27T00:00:00.000Z`）；⑤ `top_errors` **原样透传**（按次数降序）；⑥ 项目名缺失时**不返回空串**；⑦ 在线 / 离线与 `agent_count` **同底**（在线占比不会超过 100%）；⑧ 视图字段集与 openapi `Overview` **一致**（10 个键）；⑨ `success_rate` **不是数字** → 按**缺失**处理（字段不返回，**不是 `NaN`**）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `TC-OVERVIEW-HTTP-*` | 8    | `apps/api/test/observability/project-overview.controller.test.ts`         | ① `GET .../overview` → `200`，包络**恒定 6 键**；② `data` 是 openapi `Overview` 的九张指标卡；③ 项目上下文取自**路径**；④ 端点**没有查询参数**——附加参数被**忽略**而不是改变口径（不报 400，但也不改窗口）；⑤ 端点声明的权限点元数据是 `project:overview_read`；⑥ 不是项目成员 → `403` / `40001` 且**不调用用例**；⑦ `viewer` → `200`（`project:overview_read` 授予**全部 6 角色**）；⑧ 用例失败 → `500` / `50001`，包络**仍是 6 键**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

#### 矩阵一：两类依赖 → 边类型（C-142 / TC-TOPO-3）

| `agent_dependencies.kind` | `source`                 | 拓扑边的 `kind` | 线型（控制台） | 边的 `label`        |
| ------------------------- | ------------------------ | --------------- | -------------- | ------------------- |
| `business_dep`            | `manifest`（声明）       | `depends_on`    | **实线**       | `源能力 → 目标能力` |
| `runtime_dep`             | `observed`（调用链反填） | `invokes`       | **虚线**       | `源能力 → 目标能力` |

> 二者**不得**互相覆盖或合并。DDL 里另两个取值（`kind` / `source` 的闭集之外的值）
> 一律**回落**到 `runtime_dep` / `manifest`——枚举外的值不得原样透出。

#### 矩阵二：拓扑的三个过滤组合

| 过滤                    | 保留的节点                                                  | 保留的边                                                  | 端点已消失的边 |
| ----------------------- | ----------------------------------------------------------- | --------------------------------------------------------- | -------------- |
| 不给                    | 全部五类                                                    | 全部                                                      | —              |
| `node_type = "agent"`   | 只有 `agent`                                                | 只剩**两端都还在**的边（智能体 ↔ 智能体的依赖边**保留**） | **去掉**       |
| `environment = env_xxx` | 环境 + 该环境的智能体 / 能力（其余端点退化成 `dependency`） | 依赖边**不裁**（依赖是项目级事实）                        | **去掉**       |

#### 矩阵三：概览九张卡的口径（C-143）

| 卡片                | 口径                                             | 没有数据时           |
| ------------------- | ------------------------------------------------ | -------------------- |
| `project_name`      | `display_name` 优先，回落 `name`                 | **省略**（不是空串） |
| `environment_count` | 项目下的环境数                                   | `0`                  |
| `agent_count`       | 项目内**有部署**的智能体数（去重到智能体）       | `0`                  |
| `online_count`      | 其中**至少一个部署在线**的智能体数（**同底**）   | `0`                  |
| `offline_count`     | 其中**无在线部署**、但**存在离线部署**的智能体数 | `0`                  |
| `today_calls`       | UTC 自然日内的调用数（**排除** `debug`）         | `0`                  |
| `success_rate`      | 同期成功率，**百分数**（两位小数）               | **省略**（不是 `0`） |
| `p99_latency_ms`    | 同期 `duration_ms` 的 p99（整数毫秒）            | **省略**（不是 `0`） |
| `alert_count`       | `alerts.status='firing'` 的条数                  | `0`                  |
| `top_errors[]`      | 按 `biz_code` 聚合、按次数降序、**限 10 条**     | **空数组**           |

> **规则 CT-125**（**拓扑与概览的口径不得各写各的**）：
> ① 拓扑的两类依赖必须落在**不同的**边类型上（`business_dep` → `depends_on`、
> `runtime_dep` → `invokes`），**不得**互相覆盖或合并（TC-TOPO-3 / C-142）；
> ② 依赖边落在**智能体层**，能力名写进 `label`（`agent_dependencies` 是**项目级**的，
> 而能力挂在**版本**上，能力级边在一智能体多版本时**一对多**、端点无从唯一确定）；
> ③ `environment` 只收窄**部署维度**、**不裁**依赖边；`node_type` 必须**连带**去掉
> 端点已消失的边（**不留悬空边**）；④ 拓扑项目不存在 → `10004`，**不**返回空图；
> ⑤ 概览的窗口是 **UTC 自然日**，`success_rate` 是**百分数**，没有调用时
> **不返回**该字段（**不是 0**，CV-06）；三个调用类指标**排除** `call_kind='debug'`；
> ⑥ 在线 / 离线**按智能体**计数，与 `agent_count` **同底**；
> ⑦ 九张卡在**同一个事务**里读出，是**同一时刻**的快照；
> ⑧ 概览**没有查询参数**——九张卡共用一个窗口，开放「自定义时间范围」会出现
> 「今日调用数」配「上周成功率」这种自相矛盾的画面。

### 11.26 配置读写的切片用例（`TC-CONFIG-DOM-*` / `TC-CONFIG-APP-*` / `TC-CONFIG-REPO-*` / `TC-CONFIG-HTTP-*`）

`getAgentConfig`（`GET /v1/agents/{agent_id}/config`）与 `putAgentConfig`
（`PUT /v1/agents/{agent_id}/config`）是 B 类路径里的**两个配置端点**：
路径里**没有**部署，而部署层配置是**逐部署**的——"这个智能体的配置"必须有唯一的答案。

这一族的测试重点**不在**"能不能取到数"，而在**三处被裁决过的口径**：

- **锚点**（[C-144](../../conflict-ledger.md) / AI-32 / SC-32）：配置视图锚定在部署上；
  可见部署 **≥ 2 条**时必须显式 `deployment_id`，否则 `10001`
  - `details.field="deployment_id"`——**不**"随便挑一条"。
- **归属反查**（AI-32 / AI-24 的例外）：Guard **之前**反查归属项目并填充 `ctx.project_id`；
  用户主体按**项目**收紧可见范围，机器主体**不按项目过滤**。
- **写侧**（SC-35 ~ SC-37）：**部分覆盖**（没出现的键不动 / 显式 `null` 删除）、
  `If-Match` 不匹配 → **409** 且**零写入**、配置 + 审计 + 事件**同事务**。

这一族有 **4 个系列 / 80 条编号**，分布在**四个单元**上：

| 单元                   | 位置                                                              | 承担什么                                                                                                                                                                                               |
| ---------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **领域（纯函数）**     | `apps/api/test/application/config-merge.test.ts`                  | deep-merge、数组整体替换、`null` 删除键、同层聚合、层序优先级、版本合计、最新更新时刻、ETag 规范化与条件头比对                                                                                         |
| **应用（用例）**       | `apps/api/test/application/config.usecase.test.ts`                | 锚点解析（显式 / 唯一 / 零条 / 多条）、可见范围按项目收紧、视图口径、写入的部分覆盖与 `null` 删除、`If-Match` 的 409 与零写入                                                                          |
| **仓储（PostgreSQL）** | `apps/api/test/infrastructure/postgres-config.repository.test.ts` | ES-56 租户纪律、ES-54 无 `SELECT *`、作用域用 `unnest` 展开、upsert 的冲突四元组、`null` 写成 JSON `null`、版本合计在事务内、审计只写键名、发件箱幂等键、任一语句失败整笔回滚                          |
| **接口（HTTP 表面）**  | `apps/api/test/interface/config.controller.test.ts`               | 包络恒定 6 键、`ETag` 与 304、`deployment_id` 透传、未知查询参数 / 请求体字段 → 400、`items` 至少一键、`If-Match` 的 409 / 200 / 缺省、权限点元数据与角色矩阵、智能体主体以 key 反查为准、多部署 → 400 |

#### 4 个系列

| 系列               | 条数 | 落点                                                              | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------ | ---- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-CONFIG-DOM-*`  | 14   | `apps/api/test/application/config-merge.test.ts`                  | ① 两侧都是对象时递归合并（SC-06）；② 数组**整体替换**，不按下标合并（SC-04）；③ 高层是标量时整体替换底层对象（不做类型混合）；④ 高层的 `null` 删除该键（SC-05）；⑤ 中间层为空时高层的 `null` 仍能删除低层的键（SC-05 / SC-08）；⑥ 同层的多条记录先聚合成**一个对象**再参与合并（SC-07）；⑦ 同层记录里的 `null` 值被**保留**（它是"删除该键"的表达，不能丢）；⑧ 层序决定优先级（SC-01）；⑨ 空层参与合并且不改变结果（SC-08）；⑩ 版本合计是各参与行 `version` 之和（单调递增）；⑪ 最近更新时间是各行 `updated_at` 的最大值，**没有行则不返回**；⑫ 同一份配置的不同键序得到同一个 ETag（SC-24）；⑬ 指纹对象是**合并结果**（SC-23）；⑭ 条件头比对：未给 / 空串不命中，`*` 命中，多候选取任一命中                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `TC-CONFIG-APP-*`  | 23   | `apps/api/test/application/config.usecase.test.ts`                | ① 显式给出 `deployment_id` → 锚定到那一条部署；② 指定的部署不存在 → `10004`；③ 有多条部署且未指定 → `10001` + `details.field="deployment_id"`；④ 该智能体没有任何部署 → `scope="agent"`，**只**合并 platform + tenant 两层；⑤ 六层作用域在**一次**读取里取回，实例层按 id **升序**（否则同一份配置会算出两个 ETag）；⑥ 视图的 `version` 是参与行的版本合计、`updated_at` 取最近一次；⑦ 没有任何配置项时**不返回** `updated_at`；⑧ 用户主体按项目过滤部署（不得看到别的项目的部署）；⑨ 机器主体**不做**项目过滤（`undefined` = 不过滤，**不用空串**）；⑩ 显式指定了别的项目的部署 → `40001`；⑪ 用户主体 → 可见部署所在的项目 id；⑫ 机器主体 → 空串；⑬ 智能体存在但我不是它所在项目的成员 → `40001`（**不得**用 404 掩盖越权）；⑭ 智能体压根没有部署 → `10004`；⑮ 智能体分布在多个项目 → `10001`；⑯ 指定部署但不是它的 → `10004`，存在但无成员身份 → `40001`；⑰ 写入的是**部署层**，且只写**提交上来的键**；⑱ 审计详情只写键名不写值；⑲ 写入同时产生 `config.updated` 事件（聚合到部署）；⑳ `If-Match` 与当前 ETag 不符 → `10005` + `details.current_etag` 且**不写**任何东西；㉑ `If-Match` 相符 → 写入成功，返回**写后**的真实视图；㉒ 该智能体没有可写配置的部署 → `10004`；㉓ 显式写 `null` = 删除该键（SC-05）                                                                                                                                                                                                                                                                                                                                                                                                   |
| `TC-CONFIG-REPO-*` | 13   | `apps/api/test/infrastructure/postgres-config.repository.test.ts` | ① 每条 SQL 都带 `tenant_id` 且**不是** `SELECT *`；② 事务里设了租户上下文（`app.tenant_id`）；③ 一次读回全部层：作用域对用 `unnest` 展开，**不**拼一串 `OR`；④ 部署查询排除已删除的部署，项目过滤落到 `$3`，不给时**不带**该占位符；⑤ 成员可见范围的 JOIN **两侧**都带 `tenant_id`（ES-56）；⑥ 找部署与列实例都排除已删除部署，实例按 id **升序**；⑦ 一次写入只开**一个**事务（`BEGIN` / `COMMIT` 各一次）；⑧ 每个键一条 upsert：作用域固定为 `deployment`，冲突键是 `(tenant_id, scope_type, scope_id, key)`，版本 **+1**；⑨ 写 `null` 时序列化成 **JSON `null`**（**不是** SQL `NULL`）；⑩ 版本合计在事务内汇总（upsert → 汇总 → 审计 → 发件箱的**语句顺序**）；⑪ 审计行写 `config.update`，`detail` 里**没有**配置值；⑫ 发件箱的幂等键是 `事件类型:聚合类型:聚合 id:作用域版本`，载荷里补上写入后的版本；⑬ 事务里任何一条语句失败 → 整笔回滚（配置、审计、事件**都不落**）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `TC-CONFIG-HTTP-*` | 30   | `apps/api/test/interface/config.controller.test.ts`               | ① `GET` → `200`，包络**恒定 6 字段**，且带回 `ETag` 头；② `data` 是 6 层合并后的结果，带 `scope` / `scope_id` / `version`；③ 没有任何配置项时 `updated_at` **整个不出现**（不是空串）；④ `If-None-Match` 命中 → `304`，**无正文**，但 `ETag` 头**仍要回**；⑤ `If-None-Match` 不命中 → `200` + 完整正文；⑥ 客户端回传不带弱校验前缀也算命中（SC-25）；⑦ `deployment_id` 原样透传到用例；⑧ `deployment_id` 指向别的部署 → `404`；⑨ 未知查询参数 → `10001` + `details.field`，且**不**落到仓储；⑩ `deployment_id` 传多次 → `10001`（该参数只接受单值）；⑪ `PUT` → `200`，写入落到部署层，且回带新的 `ETag`；⑫ 没提交的键**不动**（配置是共享的，不能整替换）；⑬ 显式 `null` 的键被记录成**删除**；⑭ 缺 `items` → `10001` + `details.field="items"`，且**不写**；⑮ `items` 不是对象 → `10001`；⑯ `items` 是空对象 → `10001`（空对象不构成一次配置写入）；⑰ 顶层未知字段 → `10001` + `details.field` 指向该字段；⑱ `If-Match` 不匹配 → `409` + `10005` + `details.current_etag`，且**不写**；⑲ `If-Match` 匹配 → 写入照常发生；⑳ 不带 `If-Match` → 无条件覆盖（last-write-wins）；㉑ `GET` 声明的权限点是 `config:read`，`PUT` 是 `config:write`；㉒ `GET` 接受 user + agent 双通道，`PUT` 只接受 user；㉓ `operator` 有 `config:read` → `200`；㉔ `viewer` 没有 `config:read` → `403` + `40004`；㉕ 非项目成员（无角色）→ `403` + `40001`；㉖ agent 主体读自己的配置 → `200`；㉗ agent 主体与路径 `agent_id` 不一致 → `403` + `40009`；㉘ agent 主体**不能**写配置 → `401` + `40002`；㉙ 智能体不存在 → `404` + `10004`，包络**仍是 6 字段**；㉚ 该智能体有多条部署 → `400` + `10001` + `details.field="deployment_id"` |

#### 矩阵：锚点解析的四种结果（C-144 / SC-32）

| 可见部署条数         | 结果                                                                         |
| -------------------- | ---------------------------------------------------------------------------- |
| 给了 `deployment_id` | 锚定那一条；不存在或不属于该智能体 → `10004`                                 |
| **0 条**             | 兜底视图：`scope="agent"`、`scope_id=agent_id`，**只**合并 platform + tenant |
| **1 条**             | 用它：`scope="deployment"`、`scope_id=deployment_id`                         |
| **≥ 2 条**           | `10001 INVALID_PARAM` + `details.field="deployment_id"`——**不得**挑一条      |

#### 矩阵：写入的四种形态（SC-35 ~ SC-37）

| 请求体                           | 结果                                      |
| -------------------------------- | ----------------------------------------- |
| `{"items": {"a": 1}}`            | 写入 `a`；**没出现的键不动**              |
| `{"items": {"a": null}}`         | `a` 被**删除**（以 JSON `null` 墓碑落库） |
| `{"items": {}}`                  | `10001`——空对象不构成一次写入             |
| `{"items": {"a": 1}, "未知": 2}` | `10001` + `details.field` 指向该未知字段  |

> **规则 CT-126**（**配置视图必须有唯一的锚，写入不得静默覆盖**）：
> ① 锚点：可选 `deployment_id`；缺省时可见部署 **0 条** → `scope="agent"`、
> **1 条** → 用它、**≥ 2 条** → `10001` + `details.field="deployment_id"`，
> **不得**"随便挑一条"（C-144 / AI-32 / SC-32）；
> ② 视图口径：`scope` 闭集只有 **`agent` / `deployment`**；
> `version` 是各参与行 `version` 之和；`updated_at` 在**没有任何配置行时缺席**
> （不是空串、不是当前时间）（SC-33）；
> ③ 写入是**部分覆盖**（没出现的键不动、显式 `null` 删除），`items` 至少一个键，
> 顶层不接受未知字段（SC-35）；
> ④ `If-Match` 不匹配 → **409** 且**零写入**（配置 / 审计 / 事件都不落）（SC-36）；
> ⑤ 配置 + 审计 `config.update` + 发件箱 `config.updated` **同事务**，
> 审计详情**只有键名**没有值（SC-37 / A-39）。
> | `CT-127` | **实时事件的闭集、幂等与范围口径**：① 事件类型闭集**恰好 19 种**，与 `openapi.yaml` 的枚举**逐字且逐序**一致（A-33）；非法值在接口层与用例层**各拦一道**（`10001` + `details.field="event_type"`）——漏进发件箱的类型在控制台的表现是**静默丢弃**，不是报错；② 幂等键是四段格式 `<事件类型>:<聚合类型>:<聚合 id>:rep:<指纹>`（A-27），指纹**只覆盖客户端提交的字段**；命中 → `accepted=false`、返回**既有**那条的 id 与发生时刻、**不写第二条审计行**（A-28）；③ 事件写与审计写**同事务**（A-03），审计详情**只有** `agent_id` / `event_type` / `event_id`，**不落载荷**（A-16）；④ 项目范围是**两支**：本项目的事件 **加上** `project_id IS NULL` 且聚合根是**部署在本项目**的智能体的事件（AI-36）；游标翻页用**行式比较**而非偏移量；⑤ 判定顺序固定：**非法游标 `10001` → D1 QPS `10006` → D3 并发 `40007`**，前两者**不占**并发额度，D3 超限时**立刻归还**刚占用的额度；新连接的水位线取**数据库时钟**减 1 秒安全余量，带 `Last-Event-ID` 的连接**从它之后**翻页且不带水位线；⑥ 帧格式是 `id:` + `data:` + 空行（**没有** `event:` 字段），`data` 里是**裸事件**而不是统一包络；心跳是 `: ping` 注释帧；投递语义是 **at-least-once**，客户端按 `event_id` 去重（A-24 / A-26） |

### 11.27 实时事件切片的分层用例（`TC-EVENT-DOM-*` / `TC-EVENT-APP-*` / `TC-EVENT-REPO-*` / `TC-EVENT-HTTP-*`）

`reportAgentEvent`（`POST /v1/agents/{agent_id}/events`）与 `streamEvents`
（`GET /v1/projects/{project_id}/events/stream`）是实时事件这条链路的**两端**：
一头是智能体**往上报**，一头是控制台**往下读**。两者共用同一个数据源
——`event_outbox`（事务发件箱）。

这一族的测试重点**不在**"能不能收到一条事件"，而在**五处被裁决过的口径**：

- **闭集**（A-33）：事件类型是一个**恰好 19 种**的闭集。接口层拦一道（非法值 →
  `10001` + `details.field="event_type"`），用例层**再拦一道**（纵深防御）——
  一旦漏进发件箱，控制台的表现是**静默丢弃**，而不是报错。
- **幂等**（A-27 / A-28）：幂等键是四段格式 `rep:<指纹>`，指纹**只覆盖客户端提交的字段**
  （服务端补的时刻**不参与**）；命中 → `accepted=false`、返回**既有**那条的 id 与发生时刻、
  **不写第二条审计行**。
- **审计**（A-03 / A-16）：动作 `agent.event_report`，详情只有 `agent_id` / `event_type` /
  `event_id`，**不落事件载荷**。
- **项目范围是两支**（AI-36）：本项目的事件 **加上** 部署在本项目的智能体上报的事件
  ——B 类路径落库时 `project_id` 是 `NULL`，所以"本项目"这一支必须靠**反查部署**兜住。
- **水位线**：新连接从「**数据库时钟**减 1 秒安全余量」开始；带 `Last-Event-ID` 的连接
  从它**之后**翻页且**不带**水位线。

这一族有 **4 个系列 / 70 条编号**，分布在**四个单元**上：

| 单元                   | 位置                                                             | 承担什么                                                                                                                     |
| ---------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **领域（纯函数）**     | `apps/api/test/domain/events.test.ts`                            | 事件类型闭集的大小与逐序一致、类型过滤解析（去重 / 空白 / 非法 / 非字符串）、载荷指纹与四段幂等键                            |
| **应用（用例）**       | `apps/api/test/application/events.test.ts`                       | 上报用例的幂等与审计语义、事件流的游标 / 水位线 / 限流 / 并发额度、帧产出的顺序与心跳                                        |
| **仓储（PostgreSQL）** | `apps/api/test/infrastructure/postgres-event.repository.test.ts` | ES-56 租户纪律、ES-54 无 `SELECT *`、幂等靠唯一索引、事件与审计同事务、项目范围的两支条件、行式游标翻页                      |
| **接口（HTTP 表面）**  | `apps/api/test/interface/events.controller.test.ts`              | 上报端点的包络与入参校验、B 类路径的主体口径、SSE 响应头与帧格式、`Last-Event-ID` 续传、`event_types` 过滤、权限点与角色矩阵 |

#### 4 个系列

| 系列              | 条数 | 落点                                                             | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | ---- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-EVENT-DOM-*`  | 12   | `apps/api/test/domain/events.test.ts`                            | ① 闭集**恰好 19 种**（不多不少）；② 闭集与 `openapi.yaml` 的枚举**逐字且逐序**一致（A-33）；③ 闭集之外的取值一律不被接受；④ 缺省 / 空串 → `undefined`（**不过滤**，订阅全部类型）；⑤ 重复的类型去重；⑥ 空片段与首尾空白被忽略；⑦ 闭集外的类型 → `10001` + `details.field="event_types"`，`reason` 列出**允许的取值**；⑧ 非字符串取值 → `10001`（该参数只接受单值）；⑨ 键序不同、内容相同的载荷 → **指纹相同**；⑩ 内容不同 → 指纹不同，指纹是 32 位十六进制（截断到 128 位）；⑪ 幂等键是 `<事件类型>:<聚合类型>:<聚合 id>:rep:<指纹>`；⑫ 指纹**只覆盖客户端提交的字段**（服务端补的时间戳不参与）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `TC-EVENT-APP-*`  | 18   | `apps/api/test/application/events.test.ts`                       | ① 正常上报 → `accepted=true`，回传事件 id / 类型 / 发生时刻；② 幂等键是四段格式；③ 幂等键**不含**服务端补的时刻（同一份内容两次上报算出同一个键）；④ 审计动作是 `agent.event_report`，资源是那个智能体；⑤ 审计详情**不落**事件载荷（A-16）；⑥ 幂等命中 → `accepted=false`，返回**既有**那条的 id 与发生时刻；⑦ 幂等命中时只发起**一次**写入（**不先查再写**）；⑧ 事件载荷进发件箱的 `data` 字段，来源与链路由**服务端补**；⑨ 事件类型不在闭集 → `10001` + `details.field="event_type"`（纵深防御）；⑩ 非法游标 → `10001` + `details.field="Last-Event-ID"`；⑪ 合法游标 → 从**它之后**开始翻页，且**不带**水位线；⑫ 新连接 → 水位线取**数据库时钟**减 1 秒安全余量；⑬ D1 项目级 QPS 超限 → `10006`，且**不**占用 D3 并发额度；⑭ D3 并发超限 → `40007`，且刚占用的额度被**立刻**归还；⑮ 事件帧按 `(created_at, id)` 顺序产出，字段与存储行一一对应；⑯ 空闲超过心跳间隔 → 产出 keepalive 帧（**不**产出事件帧）；⑰ 事件类型过滤透传给仓储；⑱ 流结束 → 并发额度被归还，且 `release` 是**幂等**的                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `TC-EVENT-REPO-*` | 14   | `apps/api/test/infrastructure/postgres-event.repository.test.ts` | ① 每条 SQL 都带 `tenant_id` 且**不是** `SELECT *`（`SELECT now()` 读的是数据库时钟，**不碰任何表**，因此豁免）；② 事务里设了租户上下文（`app.tenant_id`）；③ 幂等靠唯一索引：写入是 `ON CONFLICT (dedupe_key) DO NOTHING`；④ 幂等命中（INSERT 影响 0 行）→ 读回既有行并**原样回报**；⑤ 幂等命中时**不写第二条审计行**；⑥ 冲突了却读不回既有行 → **响亮地失败**（不假装幂等成功）；⑦ 事件写与审计写在**同一个事务**里，顺序是**先事件后审计**（A-03）；⑧ 审计详情被补上 `event_id`，且**不含**事件载荷（A-16）；⑨ B 类路径落库时 `project_id` 是 `NULL`（AI-24）；⑩ 项目范围是**两支**：本项目的事件 + 部署在本项目的智能体上报的事件；⑪ JOIN 的**两侧**都带 `tenant_id`（ES-56）；⑫ 游标翻页用**行式比较**，**不是**偏移量；⑬ 事件类型过滤用 `ANY` 展开，缺省是**全部 19 种**；⑭ 游标查询的项目范围判定与列表**完全一致**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `TC-EVENT-HTTP-*` | 26   | `apps/api/test/interface/events.controller.test.ts`              | ① `POST` → `202`，包络**恒定 6 键**（C-18）；② `data` 恒为 `{event_id, event_type, accepted, occurred_at}` **四项**；③ 幂等命中 → `202` + `accepted=false` + `event_id` 是既有那条；④ 上报端点是 **B 类路径**（路径里没有 `project_id`）；⑤ 未知顶层字段 → `400` + `10001` + `details.field` 指向它；⑥ 缺 `event_type` → `400` + `details.field="event_type"`；⑦ `event_type` 不在闭集 → `400` + `details.field="event_type"`；⑧ 缺 `payload` → `400` + `details.field="payload"`；⑨ `payload` 是数组 → `400`（载荷必须是 JSON 对象）；⑩ `payload` 是标量 → `400`；⑪ 请求体不是对象 → `400` + `details.field="body"`；⑫ `occurred_at` 不是 ISO-8601 → `400` + `details.field="occurred_at"`；⑬ `occurred_at` 合法 → **原样透传**到事件；⑭ user 主体**不能**上报事件 → `401`（凭据类型不适用于该接口）；⑮ 路径里的 `agent_id` 与 key 反查的不一致 → `403` + `40009`；⑯ 响应头是 `text/event-stream`，且关掉代理缓冲（`X-Accel-Buffering: no`）；⑰ 事件帧是 `id:` + `data:` + 空行，**没有** `event:` 字段；⑱ `data` 里是**裸事件**（顶层字段），**不是**统一包络；⑲ 空闲时的心跳是 `: ping` 注释帧（**不**产生事件）；⑳ `Last-Event-ID` 请求头**透传**给用例；㉑ 非法游标 → `400` + `10001` + `details.field="Last-Event-ID"`；㉒ `event_types` 过滤透传给仓储；㉓ `event_types` 取值非法 → `400` + `details.field="event_types"`；㉔ 未知查询参数 → `400` + `10001`；㉕ `invoker` 角色没有 `event:stream` → `403` + `40004`；㉖ 客户端断开 → **归还** D3 的并发额度 |

#### 矩阵：事件流的判定顺序（**先判错，再占额度**）

| 序  | 条件                        | 结果                                    | 是否占用 D3 并发额度   |
| --- | --------------------------- | --------------------------------------- | ---------------------- |
| ①   | 游标非法（`Last-Event-ID`） | `10001 INVALID_PARAM` + `details.field` | **否**（还没占）       |
| ②   | D1 项目级 QPS 超限          | `10006 RATE_LIMITED`（`429`）           | **否**（还没占）       |
| ③   | D3 项目级并发连接超限       | `40007 QUOTA_EXCEEDED`（`429`）         | **是**，但**立刻归还** |

> 顺序**不能换**：先占额度再判错的话，一个带着坏游标的客户端会**白占**一个名额，
> 而名额是**按项目**计的——一次误报就能把整个项目的并发额度吃光。

#### 矩阵：项目范围的**两支**（AI-36）

| 事件来源                                    | 落库时 `project_id` | 是否出现在本项目的事件流里   |
| ------------------------------------------- | ------------------- | ---------------------------- |
| 项目自身产生的事件（如 `config.updated`）   | 该项目 id           | **是**                       |
| 部署在本项目的智能体上报的事件（`agent.*`） | `NULL`（B 类路径）  | **是**（靠**反查部署**兜住） |
| 部署在**别的**项目的智能体上报的事件        | `NULL`（B 类路径）  | **否**                       |

> **规则 CT-127**（**实时事件的闭集、幂等与范围口径**）：
> ① 事件类型闭集**恰好 19 种**，与 `openapi.yaml` 的枚举**逐字且逐序**一致（A-33）；
> 非法值在接口层与用例层**各拦一道**（`10001` + `details.field="event_type"`）——
> 漏进发件箱的类型在控制台的表现是**静默丢弃**，不是报错；
> ② 幂等键是四段格式 `<事件类型>:<聚合类型>:<聚合 id>:rep:<指纹>`（A-27），指纹**只覆盖
> 客户端提交的字段**；命中 → `accepted=false`、返回**既有**那条的 id 与发生时刻、
> **不写第二条审计行**（A-28）；
> ③ 事件写与审计写**同事务**（A-03），审计详情**只有** `agent_id` / `event_type` /
> `event_id`，**不落载荷**（A-16）；
> ④ 项目范围是**两支**：本项目的事件 **加上** `project_id IS NULL` 且聚合根是
> **部署在本项目**的智能体的事件（AI-36）；游标翻页用**行式比较**而非偏移量；
> ⑤ 判定顺序固定：**非法游标 `10001` → D1 QPS `10006` → D3 并发 `40007`**，
> 前两者**不占**并发额度，D3 超限时**立刻归还**刚占用的额度；新连接的水位线取
> **数据库时钟**减 1 秒安全余量，带 `Last-Event-ID` 的连接**从它之后**翻页且不带水位线；
> ⑥ 帧格式是 `id:` + `data:` + 空行（**没有** `event:` 字段），`data` 里是**裸事件**
> 而不是统一包络；心跳是 `: ping` 注释帧；投递语义是 **at-least-once**，客户端按
> `event_id` 去重（A-24 / A-26）。

---

### 11.28 审计动作闭集与落地对账的切片用例（`TC-AUDIT-AUTH-*` / `TC-AUDIT-TASK-*` / `TC-AUDIT-CRED-*` / `TC-AUDIT-ORC-*`）

这一族是 [OI-08](../../open-issues.md) → [C-146](../../conflict-ledger.md) 与
[OI-09](../../open-issues.md) → [C-151](../../conflict-ledger.md) 裁决的**落地断言**。
它回答的不是"审计写没写"，而是四个更具体的问题：

- **动作名在不在闭集里**（A-12 / A-43）：写出去的 `action` 必须逐字取自
  [审计事件 §5](../../platform/audit-events.md) 的 **52** 个动作；`resource_type` 必须落在 §4 的
  **19** 个取值里（含 `system`）。
- **detail 的键集合是不是闭的**（§6）：**不多不少**，**取不到的值写 `null` 而不是省略键**
  （A-42）——省略键会让检索方分不清"这个值没有"与"这个字段没记"。
- **审计与业务写是不是同一个事务**（A-03）：审计写失败 → 业务写一起回滚。
- **"没发生的事"是不是真的没留痕**：解封失败不写 `credential.used`（取过 ≠ 用过）、
  乐观锁未命中不写 `task.cancel`（没有变更就没有事件）、乐观锁未命中不写 `task.finish`
  （取消与自然完成抢写时**只有一方成功**，没迁移成的那一方什么也没发生）、编排不存在不写
  `orchestration.validate`（没校验过就没痕迹）。

这一族有 **4 个系列 / 35 个编号**（其中两个系列是"编号 = 组"，组内还有多条断言），
分布在**四个单元**上：

| 单元                   | 位置                                                                     | 承担什么                                                                               |
| ---------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| **应用（用例）**       | `apps/api/test/application/audit-authorization.test.ts`                  | 越权 / 跨租户判定的审计：权限点 → 目标资源映射、两个动作的 detail 键闭集、写失败不回吞 |
| **应用（用例）**       | `apps/api/test/orchestration/orchestration-validate-audit.test.ts`       | 编排校验的审计：写不写、detail 空不空、失败记不记                                      |
| **仓储（PostgreSQL）** | `packages/task-runtime/test/postgres-task-audit.test.ts`                 | 任务创建 / 取消的审计：同事务、动作与详情、"没变更就没有事件"                          |
| **仓储（PostgreSQL）** | `packages/agent-runtime/test/postgres-outbound-credential-audit.test.ts` | 出向凭证被使用的审计：同事务、detail 闭集、明文绝不入审计、"用过"的口径                |

#### 4 个系列

| 系列              | 编号                 | 条数             | 落点                                                                     | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | -------------------- | ---------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TC-AUDIT-AUTH-*` | `AUTH-1` ~ `AUTH-18` | 18               | `apps/api/test/application/audit-authorization.test.ts`                  | ① 每个权限点都能解析出目标资源（映射表少一个键就**编译不过**）；② 权限点集合本身无重复（新增权限点必须登记到映射表）；③ 全部权限点解析出的资源类型都在 §4 闭集里；④ 拓扑 / 审计 / 事件流是项目级视图 → 折成 `project`；⑤ 启停作用在部署上（路径带 `deployment_id`）；⑥ 端点没声明权限点 → target 是 `project` + 路径里的 `project_id`；⑦ 没有路径参数 → `target_resource_id` 为 `null`（**键不省略**）；⑧ 权限点不指向实例（`agent:register`）→ id 为 `null`；⑨ 路径里没有该参数 → id 为 `null`；⑩ 空串视同取不到 → `null`；⑪ `authorization.denied` 的 detail 键集合**不多不少**（§6 闭集，五个）；⑫ 动作名取自 §5 闭集（A-12）；⑬ 资源类型是 `system`（被拒资源的类型写在 detail 里）；⑭ 端点没声明权限点时 `required_permission` 为 `null`（键不省略）；⑮ `tenant_boundary.violation` 的 detail 键集合**不多不少**（§6 闭集，四个）；⑯ 动作名取自 §5 闭集；⑰ 跨租户命中时 `actual_tenant_id` 为 `null`（**不可见即查不到**，ES-57）；⑱ 写失败 → 异常继续往外抛（请求不放行，监控看得见）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `TC-AUDIT-TASK-*` | `TASK-1` ~ `TASK-8`  | 8 组 / 29 条断言 | `packages/task-runtime/test/postgres-task-audit.test.ts`                 | **TASK-1** `task.create` 与任务行同事务：① `create` 之后既有 `tasks` 行、也有 `audit_events` 行；② 两条 INSERT 在**同一个事务**里（BEGIN / COMMIT 之间）；③ 审计写失败 → 任务行一起回滚（A-03）。**TASK-2** `task.create` 的动作与详情：④ 动作是 `task.create`，资源类型是 `task`，资源 id 是任务 id；⑤ detail 恰好两个键：`task_status` / `error_code`（§6 闭集）；⑥ 没有错误码时写 `null` 而不是省略键（A-42）；⑦ 带错误码时按原值写。**TASK-3** `task.cancel` 只在真的迁到 canceled 时写：⑧ 迁移成功 → 写 `task.cancel`；⑨ 乐观锁未命中 → **不写**审计（没有状态变更就没有事件）；⑩ 迁到 `running`（不是 canceled）→ 不写 `task.cancel`。**TASK-4** `task.cancel` 的详情：⑪ detail 恰好两个键，`task_status` 是 `canceled`，`error_code` 为 `null`；⑫ 资源 id 是被取消的任务 id，资源类型是 `task`。**TASK-5** 审计行的租户与执行者：⑬ 租户取自 `ctx`，执行者类型按审计表的取值域映射。**TASK-6** `task.finish` 只在真的迁到执行侧终态时写（C-151 / OI-09）：⑭ 迁到 `succeeded` → 写 `task.finish`；⑮ 迁到 `failed` → 写 `task.finish`；⑯ 迁到 `timeout` → 写 `task.finish`；⑰ 乐观锁未命中 → **不写**审计（没迁移成的那一方**没有发生任何事**）；⑱ 迁到 `running`（非终态）→ 不写 `task.finish`；⑲ 迁到 `canceled` → 写的是 `task.cancel`，**不是** `task.finish`（两个动作**不重叠**）；⑳ 只改 `progress`（不带 `status`）→ 不写任何审计。**TASK-7** `task.finish` 的详情：㉑ detail 恰好两个键：`task_status` / `error_code`（§6 闭集，**不引入新键**）；㉒ 成功终态没有错误码 → 写 `null` 而不是省略键（A-42）；㉓ 失败终态按原值写错误码；㉔ 超时终态写 `30009`；㉕ 资源类型是 `task`、资源 id 是任务 id。**TASK-8** `task.finish` 与任务行同事务、执行者是系统：㉖ 状态更新与审计 INSERT 在同一个事务里；㉗ 审计写失败 → 回滚（A-03）；㉘ 执行者是平台内部服务 → `actor_type = system`；㉙ 租户与项目取自执行上下文 |
| `TC-AUDIT-CRED-*` | `CRED-1` ~ `CRED-4`  | 4 组 / 12 条断言 | `packages/agent-runtime/test/postgres-outbound-credential-audit.test.ts` | **CRED-1** 凭证被真的用掉时留痕：① 解封成功后写 `credential.used`；② 资源类型是 `credential`，资源 id 是那把凭证；③ 刷新 `last_used_at` 与写审计在**同一个事务**里。**CRED-2** detail 的键集合与内容：④ detail 恰好四个键（§6 的 `credential.*` 闭集）；⑤ `direction` 恒为 `outbound`，`credential_type` 取库里的类型；⑥ `key_prefix` 写进 detail（A-14 明确允许的准敏感键）；⑦ 没有轮换来源时写 `null` 而不是省略键（A-42）；⑧ 轮换来源有值时按原值写。**CRED-3** 明文与密文绝不入审计：⑨ detail 里没有明文密钥 / `secret_ref` / `ciphertext`。**CRED-4**「用过」的口径：⑩ 解封失败 → 不写 `credential.used`（取过 ≠ 用过）；⑪ 没有可用凭证 → 不写；⑫ 托管形态（明文在密钥服务里）→ 不写                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `TC-AUDIT-ORC-*`  | `ORC-1` ~ `ORC-5`    | 5                | `apps/api/test/orchestration/orchestration-validate-audit.test.ts`       | ① 校验通过 → 写 `orchestration.validate`，detail 是空对象；② detail 里**一个键都没有**（A-13：不记录输入内容）；③ 校验**不通过**也记（两种结果都是「校验发生过」）；④ 编排不存在 → `10004`，且**不写**审计（没校验过就没痕迹）；⑤ 审计写失败 → 校验请求失败（A-03 的同构要求：留痕失败就不能算通过）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

#### 矩阵：五个动作的 detail 键闭集（§6 / A-42）

| 动作                          | detail 键集合（**不多不少**）                                                                 | 取不到时写什么                                                |
| ----------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `authorization.denied`        | `required_permission` / `role` / `target_resource_type` / `target_resource_id` / `error_code` | `required_permission` → `null`；`target_resource_id` → `null` |
| `tenant_boundary.violation`   | `expected_tenant_id` / `actual_tenant_id` / `resource_type` / `resource_id`                   | `actual_tenant_id` → `null`（**不可见即查不到**，ES-57）      |
| `task.create` / `task.cancel` | `task_status` / `error_code`                                                                  | `error_code` → `null`                                         |
| `credential.used`             | `credential_type` / `direction` / `key_prefix` / `rotated_from`                               | `rotated_from` → `null`                                       |
| `orchestration.validate`      | **空对象**（A-13：不记录输入内容）                                                            | ——                                                            |

> **取不到的值一律写 `null`，不省略键**（规则 **A-42**）：键集合因此是**闭的**，
> 检索方不必同时处理"键不存在"与"值为空"两种情况。省略键会让"这个值没有"与
> "这个字段没记"这两件事**变得无法区分**。

#### 矩阵："没发生的事"是不是真的没留痕

| 场景                                     | 留痕                              | 为什么                                            |
| ---------------------------------------- | --------------------------------- | ------------------------------------------------- |
| 出向凭证**解封失败**                     | **不写** `credential.used`        | 「取过」≠「用过」——记了就是把没发生的事说成发生了 |
| 出向凭证**托管形态**（明文在密钥服务里） | **不写** `credential.used`        | 平台**没有**解封这个动作，也就没有"用过"          |
| 任务取消**乐观锁未命中**                 | **不写** `task.cancel`            | 没有状态变更就没有事件                            |
| 任务迁到 `running`（不是 canceled）      | **不写** `task.cancel`            | 同上                                              |
| 编排**不存在**                           | **不写** `orchestration.validate` | 没校验过就没痕迹                                  |

#### 规则 CT-128

> **规则 CT-128**（**审计动作闭集、detail 键闭集与"没发生就不留痕"**）：
> ① 写出去的 `action` 必须逐字取自 [审计事件 §5](../../platform/audit-events.md) 的闭集
> （**52** 个动作），`resource_type` 必须落在 §4 的闭集内（**19** 个取值，含 `system`）——
> **不得**在代码里临时拼接动作名（A-12 / A-43）；
> ② `detail` 的键集合是**闭的**：**不多不少**，**取不到的值写 `null`，不省略键**（A-42）；
> ③ 审计与业务写**同事务**（A-03）——审计写失败 → 业务写一起回滚；
> 拒绝路径上的审计写失败**不回吞**（请求不放行，异常继续往外抛）；
> ④ **没发生的事不留痕**：解封失败 / 托管形态的凭证不写 `credential.used`，
> 乐观锁未命中不写 `task.cancel` / `task.finish`，编排不存在不写 `orchestration.validate`；
> ⑤ 明文密钥 / `secret_ref` / `ciphertext` **绝不进** detail——只有 `key_prefix` 是
> 被放行的准敏感键（A-14 / A-16 / A-39）；
> ⑥ 落地状态**由机检给出**：`tools/contract-check/check_audit_coverage.py`（AC-1 ~ AC-8）
> 逐行对账 §5 与后端源码的**审计写入位**，文档里的「是否已落地」列**不得**与代码漂移（C-146）。

### 11.29 告警引擎的实栈端到端闭环（`TC-ALERT-E2E-*`）

这一族是 [ADR-0018](../../adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
「后续需要做的」第 **11** 项的**落地断言**，也是 **M3-6** 硬指标判据的**唯一**落点。

§11.19 的用例证明的是"引擎**会**写库"；这一族证明的是
"**真实指标越限之后**，实例真的出现了、通知真的发出去了"。
两件事之间隔着**一整条跨进程链路**：智能体的指标写入 → OTel Collector →
Prometheus → 引擎的评估轮次 → PostgreSQL → 通知投递。
这条链路**任何一环**换成桩件，"端到端"这个词就不成立了。

#### 它测的是什么、怎么测的

| 环节     | 用的是**真的**什么                                              |
| -------- | --------------------------------------------------------------- |
| 指标后端 | `prom/prometheus:v2.54.1` 容器（开 remote-write 接收）          |
| 指标写入 | `otel/opentelemetry-collector-contrib` 容器 + OTLP/HTTP JSON    |
| 数据库   | `postgres:16-alpine` 容器 + 真实 DDL（真实 RLS + 真实应用角色） |
| 告警引擎 | **真实的 `apps/worker-alert` 子进程**（跑源文件，不是复刻）     |
| 通知对端 | 进程内 HTTP 接收器（webhook 真的被 POST 到）                    |

夹具走的是**和真实智能体完全一样的写入路径**（OTLP → collector → remote write
→ Prometheus），**不**直接写 Prometheus——否则这个脚本就退化成了
"我在测我自己的假数据"。

引擎连的是**应用角色** `visor_app`（`NOSUPERUSER NOBYPASSRLS`），
所以 RLS 在这条链路上是**真的**在起作用；而本族断言用超级用户连接读取
（超级用户绕过 RLS——这正是 DDL §12 末尾注释里说的那件事）。

落点：`apps/worker-alert/test/live/alert-e2e.live-check.ts`，
并入一键门禁的 **L-20** 项（Docker 块，默认开启，耗时约 4~5 分钟）。

#### 17 条断言

| 编号              | 断言什么                                                                                                           | 依据                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `TC-ALERT-E2E-1`  | 落库表达式由**平台生成器**展开（窗口占位符已替换）：`expr` 含 `[5m]`、**不含** `[WINDOW]`                          | CT-75 / R-15                     |
| `TC-ALERT-E2E-2`  | 夹具**确实入库**（OTLP → collector → remote write → Prometheus）：两条序列都在                                     | 写路径与真实智能体一致           |
| `TC-ALERT-E2E-3`  | 规则表达式在**真实 Prometheus** 上求值成功且**越过阈值**                                                           | O-26 / R-15                      |
| `TC-ALERT-E2E-4`  | **去抖静默期生效**：首轮命中**只加计数**、**不建实例**                                                             | N=2 / R-43                       |
| `TC-ALERT-E2E-5`  | 告警实例**真的落库**（`alerts` 出现 `firing` 实例，`metric_value` > 阈值）                                         | M3-6                             |
| `TC-ALERT-E2E-6`  | 实例消息含 R-38 要求的字段（规则 / 能力 / 阈值 / 窗口 / 级别）                                                     | R-38                             |
| `TC-ALERT-E2E-7`  | 审计写入 `alert.trigger`（`actor_type=system`、`actor_id=system`、`resource_type=alert`、`resource_id` = 实例 id） | CT-128 / A-12                    |
| `TC-ALERT-E2E-8`  | 事件写入 `event_outbox`（`alert.triggered`、`status=pending`、**幂等键齐备**）                                     | CT-102 / ADR-0010 决策 3 第 8 条 |
| `TC-ALERT-E2E-9`  | `notify_state` 结构正确（`console` / `webhook` 均 `sent`、`attempts=1`、`last_error` 为 `null`）                   | R-32                             |
| `TC-ALERT-E2E-10` | webhook 通知**真的被对端收到**，且载荷含 R-38 全字段（不是"我以为发出去了"）                                       | R-38 / M3-6                      |
| `TC-ALERT-E2E-11` | 通知幂等键为（告警实例 id，状态迁移）：`idempotency_key` = `<alert_id>:firing`                                     | CT-102                           |
| `TC-ALERT-E2E-12` | **端到端发现时延** ≤ `N × 周期`（结构界，见下）                                                                    | C-148                            |
| `TC-ALERT-E2E-13` | **触发后链路时延** < 60s（M3-6 判据，见下）                                                                        | C-148 / M3-6                     |
| `TC-ALERT-E2E-14` | 去抖计数在**建实例时归零**（`strike_count` 与 `recovery_count` 都回到 0）                                          | ADR-0018 决策 8                  |
| `TC-ALERT-E2E-15` | R-36：条件仍满足时**更新既有实例**，**不新建第二条**（实例数恒为 1、触发事件数恒为 1）                             | R-36                             |
| `TC-ALERT-E2E-16` | R-46：查询失败**不等于**条件不满足（本轮失败、**零提交**：计数不动、实例数不变）                                   | R-46 / CT-100                    |
| `TC-ALERT-E2E-17` | 引擎进程**全程存活**，且失败被**显式隔离到规则级**（日志里出现"已隔离"）                                           | R-46 / CT-100                    |

> 脚本另有一个**兜底哨兵** `TC-ALERT-E2E-ZZ`：它**不是**编号用例，
> 只在脚本自身抛异常（环境或装配问题）时触发，用来把"脚本没跑起来"
> 与"断言没过"**区分开**——两者混在一起就成了"红，但不知道为什么红"。

#### 两段时延：为什么不是一个数

M3-6 写的是「p99 < 60s」，但"从哪儿算到哪儿"从来没被写死过。
引擎的去抖参数是 N=2、周期 60s（R-15 / R-43），于是：

```text
  指标越限 ──(≤ 1 个周期)──▶ 首次判定命中 ──(1 个周期)──▶ 建实例
```

从**指标越限**算到**实例出现**，理论下界是 `N × 60s = 120s`——
这条路径**结构上**就不可能满足"p99 < 60s"。
因此时延口径按 [C-148](../../conflict-ledger.md) 拆成**两段**分别实测：

| 段                 | 含义                                     | 判据                   | 用例              |
| ------------------ | ---------------------------------------- | ---------------------- | ----------------- |
| **端到端发现时延** | 指标越限 → 实例落库                      | `≤ N × 周期`（设计界） | `TC-ALERT-E2E-12` |
| **触发后链路时延** | 引擎做出建实例决策 → 实例落库 + 通知发出 | **< 60s**（M3-6 判据） | `TC-ALERT-E2E-13` |

2026-12-31 的实测值：**端到端发现时延 122660ms**（结构界 `120s`）、**触发后链路时延 30ms**。

> **实测值随运行波动**：同一轮共跑了 **4** 次（独立跑 1 次 + 一键门禁 3 次），端到端发现时延落在
> **122331ms ~ 122938ms**、触发后链路时延落在 **26ms ~ 55ms**——**都是单次样本，不是 p99**。
> 两段都必须**实测**——结构界只是"理论上不可能更快"，不是"实测就这么快"。

#### 规则 CT-129

> **规则 CT-129**（**告警链路的实栈端到端闭环与两段时延**）：
> ① M3-6 的告警链路判据必须由**实栈**验证：真指标后端 + 真采集 + 真数据库 +
> **真实的 `apps/worker-alert` 子进程**；夹具走**真实写入路径**，
> **不得**直接写 Prometheus 或直接 INSERT `alerts`；
> ② 时延**必须拆成两段**分别实测——**端到端发现时延**（指标越限 → 实例落库）
> 的判据是 `≤ N × 周期`（结构界），**触发后链路时延**（决策 → 落库 + 通知发出）
> 的判据是 **< 60s**；两段都**必须实测**，结构界**不得**当作实测值引用（C-148）；
> ③ 引擎连的必须是**应用角色**（`NOSUPERUSER NOBYPASSRLS`），
> 让 RLS 在这条链路上**真的**起作用；断言可用超级用户读（超级用户绕过 RLS）；
> ④ 去抖静默期**必须**被断言到（首轮命中只加计数、不建实例）——
> 只断言"实例出现了"会漏掉"N 退化成 1"这类缺陷；
> ⑤ **查询失败 ≠ 条件不满足**：查询抛错时本轮**零提交**
> （计数不动、实例数不变），且失败被**隔离到规则级**、引擎进程**不退出**（R-46）；
> ⑥ 通知的"发出"以**对端真的收到**为准，不以"调用了投递函数"为准（R-38 / M3-6）；
> ⑦ 幂等键、去重分隔符等**平台常量**在自检里必须**引用**而非**抄写**——
> 抄一遍就等于在测"我抄对了没有"。

---

### 11.30 M5 灰度演练与容量稳态的实栈自检（`TC-ROLLOUT-LIVE-*` / `CAP-LIVE-*`）

M5 有两个硬指标**不是**单元测试能证明的：

- **M5-6（灰度发布可回滚 ≤ 5 分钟）**：单元测试只能证明"调用 PATCH `weight=0` 会把权重写成 0"，
  证明不了"停掉那条部署之后，**真实流量**真的回到旧版本上"。
- **M5-3（稳态下 p99 不劣化超过 20%）**：劣化是**相对**指标，必须有**同机同时段**的对照段；
  而且要成立的前提是"对照段本身是健康的"。

这两条各落一个实栈自检：

| 落点             | 文件                                        | 门禁项             | 断言编号              |
| ---------------- | ------------------------------------------- | ------------------ | --------------------- |
| 灰度回滚与吊销   | `apps/api/test/live/rollout.live-check.ts`  | **L-21**（默认开） | `TC-ROLLOUT-LIVE-1~9` |
| 容量稳态与多租户 | `apps/api/test/live/capacity.live-check.ts` | **L-16**（显式开） | `CAP-LIVE-1~19`       |

#### 11.30.1 灰度回滚与应急吊销（`TC-ROLLOUT-LIVE-1~9`，L-21）

用**生产实现**：真实 PostgreSQL 16 + 真实 DDL + 真实 NestJS HTTP 表面 +
真实仓储 + 真实审计落库 + 真实灰度选路内核（`selectDeployment`）+ 真实 Agent Key 校验（argon2id）。

| 编号                | 断言什么                                                                                                    | 依据             |
| ------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------- |
| `TC-ROLLOUT-LIVE-1` | 应用角色 `NOSUPERUSER NOBYPASSRLS`；部署表 / 凭证表 `ENABLE` + `FORCE ROW LEVEL SECURITY`                   | C-64 / RLS       |
| `TC-ROLLOUT-LIVE-2` | 灰度开闸 `PATCH weight=10` → 200 / `changed_fields=[weight]` / 库内立即生效 / 写审计 `deployment.update`    | RO-17 / C-21     |
| `TC-ROLLOUT-LIVE-3` | 灰度分流偏差 ≤ ±2%（权重 90/10 → 期望命中 10%，样本 **10000**）                                             | **M2-3 / RL-08** |
| `TC-ROLLOUT-LIVE-4` | **M5-6 回滚演练**：改权重 + 停旧部署 ≤ 60 秒；宣布回滚 → 流量回到旧版本 ≤ 300 秒                            | **M5-6**         |
| `TC-ROLLOUT-LIVE-5` | 回滚终态：灰度版 `weight=0` + `status=disabled` + `runtime_status=disabled`；稳定版仍 `enabled`；审计齐备   | M5-6 / A-42      |
| `TC-ROLLOUT-LIVE-6` | 跨租户改权重 → 403 / `40001`，目标行未被改动；本租户改自己的 → 200                                          | C-64 / M5-1      |
| `TC-ROLLOUT-LIVE-7` | **M5-9 吊销演练**：吊销前 key 可用；`DELETE` 后 ≤ 300 秒内旧 key 失效（`40008` / `reason=revoked`）         | **M5-9**         |
| `TC-ROLLOUT-LIVE-8` | 吊销终态：库内 `status=revoked` / `revoked_at` 非空 / 审计 `credential.revoke` / 明文与哈希都不在审计详情里 | M5-9 / A-42      |
| `TC-ROLLOUT-LIVE-9` | 吊销幂等：再次 `DELETE` → 200 / `changed=false` / 不重复写审计                                              | 幂等语义         |

> **回滚的粒度是「部署」**：路由单元是 `agent_deployments`，
> 同一智能体下可能同时存在新旧两个部署；停用**某一个部署**才不会连带停掉别的版本。
> 停用整个智能体在灰度收敛时不可接受。

#### 11.30.2 容量稳态与多租户（`CAP-LIVE-1~19`，L-16）

| 编号          | 断言什么                                                                                                | 依据                                           |
| ------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `CAP-LIVE-1`  | 前置：Docker 可用 / `postgres:16-alpine` 在本地 / `grafana/k6:latest` 在本地 / 构建产物是当前源码的产物 | —                                              |
| `CAP-LIVE-2`  | 从 `capacity-testing.md` §7 解析出 M1-1 / M1-2 基线                                                     | 口径从文档来，不抄写                           |
| `CAP-LIVE-3`  | 播种链完整：3 个租户各自的项目 / 环境 `dev` / `project_owner` 成员                                      | M5-1                                           |
| `CAP-LIVE-4`  | API 子进程（**构建产物**）启动且 `/healthz` 返回 200                                                    | VR-03                                          |
| `CAP-LIVE-5`  | 认证链路：无 token → 401/`40002`；带 JWT → 200 且 `dry_run` 校验通过                                    | §7                                             |
| `CAP-LIVE-6`  | 真实注册一次 → 201，`agent_id` / `version_id` / `deployment_id` 非空，响应含一次性明文凭证              | M1-1                                           |
| `CAP-LIVE-7`  | M1-2：校验器**进程内** p99 达标（§7 基线，硬断言）                                                      | M1-2                                           |
| `CAP-LIVE-8`  | k6 三个场景都产出了 `summary.json`，且样本量达标（≥ 50）；**且是本轮产出**（`generated_at` 新鲜）       | 假绿防线                                       |
| `CAP-LIVE-9`  | 三个场景的错误率都 < 0.1%（平台错误占比基线）                                                           | M1-10                                          |
| `CAP-LIVE-10` | 报告落盘：`capacity/results/verdict.json` 与 `report.md`                                                | §9.3                                           |
| `CAP-LIVE-11` | 目录读端点直连：列表与详情都返回 200 且包络 `code=0`                                                    | §7                                             |
| `CAP-LIVE-12` | 多租户数据集就位：3 租户 × 5 智能体，每租户**独立令牌**，每智能体一条自持出向凭证                       | CP-12（见 [容量测试](../capacity-testing.md)） |
| `CAP-LIVE-13` | 跨租户隔离：租户 A 的令牌读租户 B 的项目 → 403/`40001`；租户 B 读自己的 → 200                           | M5-1                                           |
| `CAP-LIVE-14` | 稳态两段式跑完：对照段 / 负载段样本都 ≥ 50；劣化结论非空                                                | M5-3                                           |
| `CAP-LIVE-15` | M5-3 / RL-06：负载段 p99 相对对照段劣化 ≤ 20%                                                           | **M5-3 / RL-06**                               |
| `CAP-LIVE-16` | 稳态两段式的错误率都 < 1%                                                                               | RL-03                                          |
| `CAP-LIVE-17` | 流水完整率 100%：成功请求全部落库、无**平台**提前拒绝、每个租户都有记录                                 | **M2-9 / RL-09**                               |
| `CAP-LIVE-18` | 预热：逐个智能体预热调用成功（冷启动开销不计入测量窗口）                                                | 口径前提                                       |
| `CAP-LIVE-19` | 压测**主机**有余量：空闲内存与 CPU 采样占用达标（否则时延结论不作数）                                   | **CT-P-08**                                    |

> **三条口径纪律**（都是踩出来的）：
>
> 1. **断言有三态**：`PASS` / `FAIL` / `SKIP`。
>    `SKIP` 只由**显式前置条件**（`CAP-LIVE-19` 主机余量）触发，
>    含义是"**这一轮判不出结论**"，不是"平台不达标"。
>    主机没有余量时，时延数字反映的是主机；写成 FAIL 是冤枉平台，写成 PASS 是自欺欺人。
> 2. **流水对账要比"成功数"**：`落库数 == 成功数`，且**平台提前拒绝 == 0**。
>    **传输层失败**（`status === 0`，请求**没到平台**）单独计数——
>    它属于**可用性**（RL-03 / RL-07），不属于**流水完整率**（RL-09）。
>    把两者混在一起，会把一个网络问题报成平台的数据完整性缺陷。
> 3. **对照段之前必须预热**：冷启动开销会把对照段的 p99 抬高，
>    于是负载段反而"更快"，劣化算成**负数**，RL-06 的判定变成**假绿**。

#### 规则 CT-130

> **规则 CT-130**（**M5 的两个硬指标必须由实栈验证**）：
> ① **M5-6**（回滚 ≤ 5 分钟）与 **M5-9**（吊销 ≤ 5 分钟）必须由
> `apps/api/test/live/rollout.live-check.ts` 实栈验证——真数据库 + 真 HTTP 表面 +
> 真审计落库 + 真选路内核；**单元测试不得**作为这两条的验收证据；
> ② **M5-3**（p99 相对劣化 ≤ 20%）必须由
> `apps/api/test/live/capacity.live-check.ts` 实栈验证，且必须包含
> **同机同时段的对照段**、**对照段之前的预热**、以及**主机的余量检查**；
> 缺任何一条，劣化结论都不成立；
> ③ 实栈自检的断言**允许三态**（`PASS` / `FAIL` / `SKIP`），
> 但 `SKIP` **只允许**由显式前置条件触发，且必须在报告里**显眼**地写明
> "哪些结论不作数"；
> ④ 实栈自检里**禁止**抄写平台常量（码值、阈值、路径）——
> 必须**引用**真源（`error-codes.yaml` / `openapi.yaml` / 文档基线表），
> 抄一遍就等于在测"我抄对了没有"。

### 11.31 平台路由开销的测量载体（`TC-ROUTE-OVH-1~12`）

**M2-2**（平台路由开销 p99 < 50ms）的口径是「**网关入站到转发出去的差值**」。
在 [C-152](../../conflict-ledger.md) 裁决之前，这条指标**没有任何一处**能产出这个差值——
k6 里没有对应场景、调用链上没有两个时间戳、验收标准里它的「关联用例」是空的。
C-152 裁决后，载体分成两半：

| 半边           | 落点                                                                 | 断言编号            |
| -------------- | -------------------------------------------------------------------- | ------------------- |
| **口径**（算） | `packages/agent-runtime/src/application/agent-invocation.service.ts` | `TC-ROUTE-OVH-1~3`  |
| **载体**（传） | `apps/api/src/interface/runtime/invoke.controller.ts` 等             | `TC-ROUTE-OVH-4~12` |

#### 11.31.1 口径：差值怎么算（`TC-ROUTE-OVH-1~3`）

| 编号             | 断言什么                                                                  | 依据             |
| ---------------- | ------------------------------------------------------------------------- | ---------------- |
| `TC-ROUTE-OVH-1` | `route_overhead_ms` = **转发出去**的时刻 − **网关入站**的时刻             | **M2-2 / C-152** |
| `TC-ROUTE-OVH-2` | 上下文**没有**入站时刻 → `route_overhead_ms` 是 `undefined`，**不是 `0`** | **M2-2 / C-152** |
| `TC-ROUTE-OVH-3` | 智能体再慢也不影响这个数字——取点在**转发之前**                            | **M2-2 / C-152** |

#### 11.31.2 载体：测量值怎么走到压测脚本手里（`TC-ROUTE-OVH-4~12`）

| 编号              | 断言什么                                                                     | 依据             |
| ----------------- | ---------------------------------------------------------------------------- | ---------------- |
| `TC-ROUTE-OVH-4`  | `buildRequestMeta` 的 `received_at_ms` 就是注入的时钟（**入站**那一刻）      | **C-152**        |
| `TC-ROUTE-OVH-5`  | `RequestMetaMiddleware` 把入站时刻挂到 `req.requestMeta`                     | **C-152**        |
| `TC-ROUTE-OVH-6`  | `AuthGuard` 把 `requestMeta.received_at_ms` **透传**进 `ctx`                 | **C-152**        |
| `TC-ROUTE-OVH-7`  | `AuthorizationService.authorizeTenant`（租户作用域端点）同样写进 `ctx`       | **C-152**        |
| `TC-ROUTE-OVH-8`  | 同步调用 200 → 响应带 `X-Platform-Route-Overhead-Ms`，值与用例返回值**一致** | **C-152 / §8.2** |
| `TC-ROUTE-OVH-9`  | 异步受理 → **不带**这个头（请求内**还没转发**）                              | **C-152**        |
| `TC-ROUTE-OVH-10` | 没有测量值 → **不带**这个头（**不是 `0`**）                                  | **C-152**        |
| `TC-ROUTE-OVH-11` | 幂等快照里**只有业务结果**；重放**不返回**测量值（重放没有发生转发）         | **C-152**        |
| `TC-ROUTE-OVH-12` | 流式端点**不带**这个头（响应头在转发前就发出去了）                           | **C-152**        |

> **为什么"缺头"不能写成 `0`**：
> M2-2 的统计口径是 p99。如果把"没测"当成 `0` 写进 `Trend`，
> 那批 0 会把 p99 **拉低**——指标看上去达标了，实际上**一条都没测过**。
> 所以载体只有两种状态：**带着一个真实测量值**，或者**不带头**。

#### 规则 CT-131

> **规则 CT-131**（**M2-2 的测量载体必须存在，且不得把"未测量"写成 `0`**）：
> ① 「网关入站 → 转发出去」的差值必须能被**算出来**（`TC-ROUTE-OVH-1~3`）：
> 起点取在 HTTP 中间件（请求进网关的第一站），终点取在**转发出去之前**；
> ② 该差值必须能被**取到**（`TC-ROUTE-OVH-4~12`）：
> 经 `RequestContext` 透传到接口层，最终以响应头 `X-Platform-Route-Overhead-Ms` 交出；
> ③ **未测量 ≠ 0**：没有入站时刻的入口（后台任务执行器、编排里的 agent 节点）
> **一律不产出**这个数字，缺省是 `undefined`；
> ④ 异步受理、幂等重放、流式端点**一律不带**这个响应头——
> 它们在响应发出时**都还没有发生转发**；
> ⑤ 幂等快照**只存业务结果**，测量值不进快照（重放不得回放出一个"没有发生的开销"）；
> ⑥ **载体存在 ≠ 指标已验收**——M2-2 的 p99 结论**只能**出自**验收档位**的实栈运行，
> 在此之前它在 [里程碑 §3.6](../../roadmap/milestones.md) 记 **⚠️ 部分**，**不得**记达标。

---

## 12. 跨文档一致性测试

跨文档一致性是 **L1 文档契约**的核心，也是最容易在文档变多后悄悄腐化的一层。以下四个检查**全部可本地复现**，不依赖任何外部服务。

| 编号              | 场景               | 前置                          | 步骤                                                                                                | 断言（具体到字段与码值）                                                                                                                                                                                                                                                                                          | 层级 |
| ----------------- | ------------------ | ----------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `TC-DOC-LINK-1`   | 相对链接解析       | `docs/**/*.md` 已存在         | 运行 §12 脚本的 ①，扫描所有 `.md` 中的 `](target)` 形式的链接                                       | 断链数 == **0**；本文件引入的 **105** 条相对链接（指向 **39** 个不同目标）全部指向存在的目标（逐条核验）                                                                                                                                                                                                          | L1   |
| `TC-DOC-ADR-1`    | ADR 编号连续       | `docs/adr/`                   | 运行 §12 脚本的 ②，列出 `^\d{4}-` 开头的文件并取前 4 位                                             | ADR 文件数 == **19**，编号区间 **0001 ~ 0019**，**连续 == True**，`docs/adr/README.md` 存在 == True                                                                                                                                                                                                               | L1   |
| `TC-DOC-LEGACY-1` | 旧路径字面量清零   | `docs/contracts/api-index.md` | 运行 §12 脚本的 ③：从 `api-index.md` §10 / §10.2 提取旧路径，对 `docs/` 下所有 `.md` 做**边界匹配** | 旧路径 == **29** 条（本脚本从 `api-index.md` §10.2 独立提取；**权威门禁** `docs/contracts/_check_legacy_paths.py` 固定 **26** 条并同样要求命中 == **0**）；`api-index.md` 自身必须排除，`_archive/` 排除                                                                                                          | L1   |
| `TC-DOC-LEDGER-1` | 冲突台账无悬空引用 | `docs/conflict-ledger.md`     | 运行 §12 脚本的 ④：取首列以 `C-` 开头的行，解析编号与落点列中的文件路径                             | 台账行数 == **146**（编号范围 `C-01 ~ C-152`，**允许缺号不允许重复**）；编号重复 == False；**权威门禁** `tools/contract-check/check_ledger_entry.py` 的「悬空引用编号」== **0**（本节这段临时脚本按**字面路径**核对落点文件，会把历史条目里指向**重构前目录**的旧路径算成缺失，故它的计数比权威门禁**多**——见下） | L1   |

实测（2026-12-31 复跑）：①全仓断链 **0**；②ADR **19** 个 / **0001 ~ 0019** / 连续 = True；③旧路径 **29** 条 / 命中 **4**（**权威门禁** `_check_legacy_paths.py` 命中 **0**——这 4 条命中**全部落在本文件内**：§11 的用例里把 `POST /v1/invoke` 当作**旧路径的形状**举出来当反例，是**有意引用**，不是遗留引用）；④台账 **146** 行 / 无重复 / 权威门禁悬空引用 **0**（临时脚本按字面路径核对时另有 **14** 条**历史条目**的旧位置短路径——C-105 ~ C-145 指向的是重构前的目录，不影响权威门禁的判定）。

四个检查合并为一个可执行脚本（仓库根目录执行）：

```bash
python - <<'PY'
import os, re

def md_files():
    for dp, dn, fns in os.walk("docs"):
        dn[:] = [d for d in dn if d not in ("_archive", "__pycache__")]
        for fn in fns:
            if fn.endswith(".md"):
                p = os.path.join(dp, fn)
                yield p, open(p, encoding="utf-8").read().splitlines()

# ---------- ① 相对链接解析 ----------
LINK = re.compile(r"\[[^\]]*\]\(([^)\s]+)\)")
bad = []
for p, lines in md_files():
    for i, line in enumerate(lines, 1):
        for m in LINK.finditer(line):
            t = m.group(1)
            if t.startswith(("http://", "https://", "#", "mailto:")):
                continue
            t = t.split("#")[0]
            if t and not os.path.exists(os.path.normpath(os.path.join(os.path.dirname(p), t))):
                bad.append("%s:%d -> %s" % (os.path.relpath(p), i, m.group(1)))
print("[1] 断链数：%d" % len(bad))
for b in bad:
    print("     ", b)

# ---------- ② ADR 编号连续 ----------
files = sorted(f for f in os.listdir("docs/adr") if re.match(r"^\d{4}-", f))
nums = [int(f[:4]) for f in files]
print("[2] ADR 文件数：%d，区间 %04d ~ %04d，连续：%s，README 存在：%s"
      % (len(files), nums[0], nums[-1],
         nums == list(range(nums[0], nums[0] + len(nums))),
         os.path.exists("docs/adr/README.md")))

# ---------- ③ 旧路径字面量清零 ----------
src = open("docs/contracts/api-index.md", encoding="utf-8").read()
def sec(a, b):
    return src[src.index(a):src.index(b)]
mig = sec("## 10. 旧 → 新路径迁移表", "### 10.1")
dele = sec("### 10.2 旧文档中**被废弃**的路径", "### 10.3")
legacy = set(re.findall(r"^\|\s*\d+\s*\|\s*`([^`]+)`\s*\|", mig, re.M))          # §10 迁移表
legacy |= set(re.findall(r"^\|\s*`([^`]+)`\s*\|\s*\*\*删除\*\*", dele, re.M))  # §10.2 删除表
BOUND = re.compile(r"[A-Za-z0-9{/_-]")
hits = []
for p, lines in md_files():
    if os.path.normpath(p) == os.path.normpath("docs/contracts/api-index.md"):
        continue
    for i, line in enumerate(lines, 1):
        for lit in legacy:
            k = line.find(lit)
            while k >= 0:
                tail = line[k + len(lit):]
                if not tail or not BOUND.match(tail[0]):
                    hits.append("%s:%d  %s" % (p, i, lit))
                k = line.find(lit, k + 1)
print("[3] 旧路径字面量命中数（排除 api-index.md）：%d（旧路径 %d 条）" % (len(hits), len(legacy)))
for h in hits:
    print("     ", h)

# ---------- ④ 冲突台账无悬空引用 ----------
rows = [l for l in open("docs/conflict-ledger.md", encoding="utf-8").read().splitlines() if l.startswith("| C-")]
ids, missing = [], []
for l in rows:
    cid = re.match(r"^\|\s*(C-\d+)\s*\|", l).group(1)
    ids.append(cid)
    for ref in re.findall(r"`([^`]*?\.(?:md|yaml|json|sql|py|ts))`", l.split("|")[-2]):
        if not any(os.path.exists(c) for c in (ref, os.path.join("docs", ref))):
            missing.append("%s -> %s" % (cid, ref))
print("[4] 台账行数：%d，编号重复：%s，落点文件缺失：%d" % (len(rows), len(ids) != len(set(ids)), len(missing)))
for x in missing:
    print("     ", x)
PY
```

> **边界说明**：③ 必须做**边界匹配**（旧路径后面不跟 `/`、`{` 或字母数字），否则旧的"调用列表"路径会误命中合法的"按 `trace_id` 查询调用"新路径；`api-index.md` §10 / §10.2 是旧路径的**唯一登记处**，必须排除。

> 相对链接检查当前全仓断链数 **0**（`VERIFICATION.md` 落地后）。本文件自身引入的 **92** 条相对链接（指向 **37** 个不同目标）**全部指向存在的目标**（已逐条用脚本核验，断链数 = 0）。全仓口径以 `python docs/_lint_docs.py` 的 **L1** 为准（当前 **2049** 条链接、0 断链）。

> **规则 CT-17**：`docs/` 下**不得**出现旧路径字面量（C-32 ~ C-37）。平台尚未发布 v1，**不提供**旧路径兼容层；旧路径在网关直接返回 `404`（`10004 NOT_FOUND`）。

---

## 13. 用例命名与目录约定

### 13.1 编号格式

`TC-<域>-<场景>-<序号>`

| 段   | 取值                                                                                                                                                                                                                                                                                                                                                                                                                                 | 说明                                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| 域   | `REG` `IDEM` `CRED` `SEC` `KEY` `AUTH` `RL` `TEN` `API` `CODE` `MANIFEST` `ORC` `ADAPT` `ASYNC` `STREAM` `GRAY` `TOPO` `PAGE` `DOC` `VER` `DEP` `BOOT` `HEALTH` `IDLE` `DEMO` `RUNTIME` `INVOKE` `RET` `TASK` `TIMEOUT` `HTTP` `COUNTER` `STORAGE` `SCHED` `AGENT` `CALLQ` `AUDQ` `AUDIT` `OBS` `METRIC` `LOG` `CAP` `ALERT` `ALERTRULE` `POLLER` `DISPATCH` `CANCEL` `ADAPTER` `PROJ` `PROJECT` `ENV` `MEMBER` `PROJDOMAIN` `EVENT` | 大写字母，**全域唯一**                                  |
| 场景 | 小写连字符，如 `IDEM` `NAME` `HTTP` `O01` `INVALID`                                                                                                                                                                                                                                                                                                                                                                                  | 单一场景域下**可省略**（如 `TC-TOPO-1`、`TC-STREAM-2`） |
| 序号 | 1 起，域内连续                                                                                                                                                                                                                                                                                                                                                                                                                       | **一经分配不得改名、不得改号**                          |

> **规则 CT-18**：用例编号**永久稳定**。已被 [里程碑](../../roadmap/milestones.md) 引用的编号（`TC-REG-IDEM-1/2`、`TC-IDEM-KEY-1`、`TC-CRED-LEAK-1`、`TC-REG-NAME-1/2`、`TC-ADAPT-OUTPUT-1`、`TC-ASYNC-1/2`、`TC-STREAM-1~3`、`TC-TOPO-1~3`、`TC-SEC-ROTATE-1`）**不得改号、不得删除**。用例废弃时**保留编号**并标注"已废弃"及替代编号。

### 13.2 新增系列的编号表

| 系列                                                                         | 编号                                                                                                                                                                                                                        | 覆盖内容                                                                                                                                                                                                                                                                                  | 章节            |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `TC-REG-*`                                                                   | `IDEM-1/2`、`NAME-1/2`、`MANIFEST-1`、`HTTP-1~6`                                                                                                                                                                            | 注册幂等、名称唯一、Manifest 判定准确率、注册端点 HTTP 表面                                                                                                                                                                                                                               | §5 / §5.1 / §8  |
| `TC-IDEM-*`                                                                  | `KEY-1/2`                                                                                                                                                                                                                   | 幂等键语义                                                                                                                                                                                                                                                                                | §8              |
| `TC-CRED-*` / `TC-SEC-*`                                                     | `CRED-LEAK-1`、`CRED-LEAK-2`、`SEC-ROTATE-1`                                                                                                                                                                                | 凭证明文边界、轮换双活                                                                                                                                                                                                                                                                    | §7              |
| `TC-API-*`                                                                   | `OPENAPI-1~5`、`PAGED-1`、`IDEMPOTENT-1`、`ENVELOPE-1`                                                                                                                                                                      | OpenAPI 形状、包络、分页/幂等归属                                                                                                                                                                                                                                                         | §3              |
| `TC-CODE-*`                                                                  | `UNIQUE-1`、`HTTP-1`、`REF-1`、`DETAILS-1`、`NEW-1`                                                                                                                                                                         | 错误码唯一性、映射、引用、details                                                                                                                                                                                                                                                         | §4              |
| `TC-MANIFEST-*`                                                              | `VALID-1`、`INVALID-1`、`RULE-1`、`NAME-1`、`AUTH-1~3`                                                                                                                                                                      | Manifest 语料与命名规范；出向认证的两种形态（1.0 承载式 / 1.1 引用式，R-12）                                                                                                                                                                                                              | §5              |
| `TC-ORC-*`（静态校验）                                                       | `O01-1` ~ `O06-1`、`RULE-1`、`EXPR-VALID-1` ~ `EXPR-VALID-9`                                                                                                                                                                | 编排 DSL 的**静态校验**：图规则（O-01 ~ O-06）、表达式字面量合法                                                                                                                                                                                                                          | §6.1 / §6.2     |
| `TC-ORC-*`（执行模型）                                                       | `EXEC-1` ~ `EXEC-105`、`TRUTHY-1`、`RETRY-1` ~ `RETRY-14`、`DANGER-1` ~ `DANGER-4`、`APPROVAL-1` ~ `APPROVAL-8`、`EXPR-1` ~ `EXPR-94`、`TRANSFORM-1` ~ `TRANSFORM-3`、`REGISTRY-1` ~ `REGISTRY-11`、`BUNDLE-1` ~ `BUNDLE-2` | 编排的**执行模型**：波推进与路由、分支 / 并行 / 补偿 / 重试 / 审批 / 危险闸门、表达式方言、工作流注册表与 Temporal 打包                                                                                                                                                                   | §6.3 ~ §6.8     |
| `TC-ORC-*`（分层回归）                                                       | `TGT-1` ~ `TGT-17`、`MIR-1` ~ `MIR-11`、`SVC-1` ~ `SVC-13`、`APP-1` ~ `APP-74`、`REPO-1` ~ `REPO-34`                                                                                                                        | M4 编排闭环切片的**分层回归**：仓储 SQL、Activity 装配、用例层、Temporal 引擎适配                                                                                                                                                                                                         | §6.10           |
| `TC-ORC-*`（HTTP 表面）                                                      | `RUN-1`、`HTTP-1` ~ `HTTP-7`                                                                                                                                                                                                | 编排的**HTTP 表面**：端点形状、权限与 `run` 的响应字段集                                                                                                                                                                                                                                  | §6.9            |
| `TC-AUTH-*` / `TC-RL-*` / `TC-TEN-*`                                         | `SUBJECT-1`、`403-1`、`MATRIX-1`、`ROLE-1`、`INVOKER-1`、`CROSS-1`                                                                                                                                                          | 认证主体、403 语义、权限矩阵、数据范围、跨租户                                                                                                                                                                                                                                            | §7              |
| `TC-PAGE-*`                                                                  | `BOUND-1`、`META-1`                                                                                                                                                                                                         | 分页边界与响应结构                                                                                                                                                                                                                                                                        | §8              |
| `TC-STREAM-*` / `TC-ASYNC-*`                                                 | `STREAM-1~3`、`ASYNC-1/2`、`ASYNC-REF-1`                                                                                                                                                                                    | SSE 序列、异步上限、结果外置                                                                                                                                                                                                                                                              | §9              |
| `TC-ADAPT-*`                                                                 | `NATIVE-1`、`ADAPTED-1`、`OUTPUT-1`、`ENVELOPE-1`                                                                                                                                                                           | 双模式归一化、输出校验、包络                                                                                                                                                                                                                                                              | §10             |
| `TC-GRAY-*`                                                                  | `WEIGHT-1`、`HIT-1`、`DEVIATION-1`                                                                                                                                                                                          | 灰度路由的加权随机、命中记账与偏差判定                                                                                                                                                                                                                                                    | §11             |
| `TC-TOPO-1~3`（契约级）                                                      | `TOPO-1~3`                                                                                                                                                                                                                  | 拓扑边的**契约级**断言：两类依赖各自来自哪里、为什么不得互相覆盖或合并                                                                                                                                                                                                                    | §11             |
| `TC-TOPO-APP-*` / `TC-TOPO-HTTP-*`                                           | `APP-1~12` / `HTTP-1~12`                                                                                                                                                                                                    | 拓扑切片的用例层与 HTTP 表面：节点 / 边语义、两类依赖的边类型映射、过滤、CT-31、权限点与角色矩阵                                                                                                                                                                                          | §11.25          |
| `TC-PROJVIEW-REPO-*`                                                         | `REPO-1~19`                                                                                                                                                                                                                 | 拓扑 / 概览读模型的 SQL 纪律（租户、列清单、JOIN 两侧、同一事务）与统计口径                                                                                                                                                                                                               | §11.25          |
| `TC-OVERVIEW-APP-*` / `TC-OVERVIEW-HTTP-*`                                   | `APP-1~9` / `HTTP-1~8`                                                                                                                                                                                                      | 概览切片的用例层与 HTTP 表面：百分数、缺失 vs 0、UTC 自然日窗口、同底计数、无查询参数                                                                                                                                                                                                     | §11.25          |
| `TC-DOC-*`                                                                   | `LINK-1`、`ADR-1`、`LEGACY-1`、`LEDGER-1`                                                                                                                                                                                   | 跨文档一致性                                                                                                                                                                                                                                                                              | §12             |
| `TC-VER-*`                                                                   | `DOM-1~6`、`APP-1~6`、`HTTP-1~5`                                                                                                                                                                                            | 版本生命周期：日期语义、状态机、LF-09 守卫、端点 HTTP 表面                                                                                                                                                                                                                                | §5.2            |
| `TC-DEP-STATE-*`                                                             | `DOM-1~4`、`APP-1~6`、`REPO-1~3`、`HTTP-1~5`、`LIVE-1~9`                                                                                                                                                                    | 部署期望态迁移：状态机、用例、仓储 SQL、端点表面、真实库联调                                                                                                                                                                                                                              | §11.2 / §11.3   |
| `TC-DEP-*`                                                                   | `APP-1~4`、`HTTP-1~4`                                                                                                                                                                                                       | 部署参数：灰度权重、展示名覆盖、部署层配置                                                                                                                                                                                                                                                | §11.1           |
| `TC-CRED-OUT-*` / `TC-CRED-AUDIT-SAN-*`                                      | `DOM-1~7`、`APP-1~6`（`APP-7` 已废弃）、`REPO-1~2`+`REPO-4~6`（`REPO-3` 已废弃）、`KMS-1~8`、`VAULT-1~6`、`KEY-1~5`、`HTTP-1~7`、`SAN-1~3`                                                                                  | 出向凭证生命周期：状态机、用例、仓储 SQL、信封加密、密钥签发、端点表面、审计脱敏                                                                                                                                                                                                          | §11.4           |
| `TC-CRED-IN-*`                                                               | `DOM-1~7`、`APP-1~7`、`REPO-1~6`、`HTTP-1~6`                                                                                                                                                                                | 入向凭证生命周期：状态机与双活窗口计算、用例、仓储 SQL、端点 HTTP 表面                                                                                                                                                                                                                    | §11.5 ②④⑧       |
| `TC-CRED-DIR-*`                                                              | `APP-1~5`、`REPO-1~3`                                                                                                                                                                                                       | 跨方向统一门面：列表合并、方向分派、UNION 读模型                                                                                                                                                                                                                                          | §11.5 ③⑤        |
| `TC-CRED-HB-*` / `TC-KEY-ISS-1`                                              | `HB-1~3`、`KEY-ISS-1`                                                                                                                                                                                                       | 心跳间隔来源与非法值处理；Agent Key 签发的显式到期时刻                                                                                                                                                                                                                                    | §11.5 ⑥⑦        |
| `TC-KEY-MAT-*`                                                               | `MAT-1~6`                                                                                                                                                                                                                   | 密钥材料派生：生产成本不回退、盐随机、反查列是 HMAC、校验成败、测试夹具与生产校验路径兼容、明文格式                                                                                                                                                                                       | §11.5 ⑨         |
| `TC-BOOT-*`                                                                  | `DOM-1~4`、`APP-1~6`、`ISS-1~4`、`REPO-1~5`、`HTTP-1~5`                                                                                                                                                                     | 自举凭证：租户级作用域、服务端定死的有效期、密钥材料派生、仓储 SQL、端点表面                                                                                                                                                                                                              | §11.6           |
| `TC-HEALTH-*`                                                                | `DOM-1~18`、`APP-1~8`、`EVAL-1~6`、`RT-1~5`、`RT-7~11`、`RT-12~15`、`CYCLE-1~4`、`PROBE-1~21`、`REPO-1~10`、`TENANT-1~3`、`SCHED-1~8`、`HTTP-1~11`                                                                          | 观测态：裁决器逐条对应伪代码、证据路径只写证据、人工下线是状态位、裁决编排、派生态合成与刷新、跨租户一轮编排、探测周期、仓储 SQL、跨租户枚举、调度器、端点表面                                                                                                                            | §11.7           |
| `TC-AGENT-*`                                                                 | `DOM-1~12`、`BREAK-1~17`、`APP-1~12`、`REPO-1~10`、`HTTP-1~12`                                                                                                                                                              | 智能体目录：目录对象生命周期与请求体校验、破坏性变更检测、CRUD 与版本创建用例、仓储 SQL、端点表面                                                                                                                                                                                         | §11.8           |
| `TC-CRED-LIVE-*`                                                             | `LIVE-1~14`                                                                                                                                                                                                                 | 凭证仓储的真实库联调：角色与 RLS、落库与密文可解、出向轮换即作废、入向轮换双活窗口、轮换原子性与乐观锁、吊销 0 行、全局分页、读模型白名单、CHECK 约束下沉、认证前置例外                                                                                                                   | §11.9           |
| `TC-IDLE-WORKER-*` / `TC-DEMO-PATH-*`                                        | `WORKER-1~5`、`PATH-1~8`、`CAP-1~2`                                                                                                                                                                                         | 常驻进程的空转保活（进程不退出、明说未实现、心跳载荷白名单、装配即注册）；演示智能体的路径与包络契约（Manifest 声明路径、旧路径下线、包络恒定 6 字段）、能力实现自己的 `output_schema`                                                                                                    | §11.10          |
| `TC-RL-DOM-*`                                                                | `DOM-1~9`                                                                                                                                                                                                                   | 运行期限额判定：D1/D2/D5 速率 → `10006`、details 与响应头口径、长窗口配额与 D3/D4 并发额度 → `40007`、D6 请求体 → `10007`、智能体自身并发 → `30006`、有效阈值计算、六种拒绝的码互不混用                                                                                                   | §11.12          |
| `TC-GRAY-DOM-*`                                                              | `DOM-1~6`                                                                                                                                                                                                                   | 灰度选路：单条候选 100% 命中、按 `weight` 归一化加权随机、权重为 0 不接流量、无可接流量部署、只在 `enabled` 部署间选路、权重区间与 DDL 一致                                                                                                                                               | §11.12          |
| `TC-ADAPT-DOM-*`                                                             | `DOM-1~6`                                                                                                                                                                                                                   | 智能体响应归一化：合法包络、智能体侧 200 + 非 0 code 归一化、非法体判 `malformed`、输出 schema 校验、包络字段集恒定、`malformed` → `30005`                                                                                                                                                | §11.12          |
| `TC-IDEM-DOM-*`                                                              | `DOM-1~6`                                                                                                                                                                                                                   | 幂等语义：端点范围、键长校验、同键同体重放、同键不同体冲突、24 小时窗口、请求体摘要                                                                                                                                                                                                       | §11.12          |
| `TC-STREAM-DOM-*` / `TC-STREAM-APP-*`                                        | `DOM-1~9`、`APP-1~11`                                                                                                                                                                                                       | 流式协议（`start`/`delta`/`end`/`ping` 的 `seq` 与标识字段规则）与流式用例（不支持流式、D3 并发、转发、协议违规、断流、断开、体积）                                                                                                                                                       | §11.12          |
| `TC-ASYNC-DOM-*` / `TC-ASYNC-EXT-*`                                          | `DOM-1~6`、`EXT-1~5`                                                                                                                                                                                                        | 任务生命周期（终态判定、状态转移、取消决策、`30011`、24 小时上限、标识可追溯）与结果外置（阈值、UTF-8 字节口径、边界、引用格式、不可序列化）                                                                                                                                              | §11.12 / §11.21 |
| `TC-TIMEOUT-DOM-*`                                                           | `DOM-1~4`                                                                                                                                                                                                                   | 超时取值：三者取最小、缺省值、非法值被忽略、区间夹取                                                                                                                                                                                                                                      | §11.12          |
| `TC-INVOKE-APP-*`                                                            | `APP-1~15`                                                                                                                                                                                                                  | 同步/异步调用用例：能力开关、参数校验、D1~D6 限额、异步受理、幂等、选路失败分流、业务错误、非法上游响应、出向凭证缺失与请求头名来自 Manifest                                                                                                                                              | §11.12          |
| `TC-TASK-APP-*`                                                              | `APP-1~14`                                                                                                                                                                                                                  | 任务用例：查询与 404、失败仍 200、取消与幂等与终态冲突、取消投递失败不阻断、执行器成功/外置/失败/去重/24h/额度释放/锁定受理时部署                                                                                                                                                         | §11.12          |
| `TC-HTTP-CLIENT-*`                                                           | `CLIENT-1~8`                                                                                                                                                                                                                | 出向 HTTP 客户端：同步、非 2xx 归一化、传输失败、超时、流式、取消在途请求、C-111 出向签名、凭证注入                                                                                                                                                                                       | §11.12          |
| `TC-RUNTIME-REPO-*`                                                          | `REPO-1~10`                                                                                                                                                                                                                 | 运行期仓储 SQL：纪律、路由候选集、能力声明、按部署取路由、调用记录落库、任务落库/读取/乐观锁/归属反查、出向凭证解析（含**列数 === 占位符数 === 参数数**）                                                                                                                                 | §11.12 / §11.21 |
| `TC-COUNTER-REDIS-*`                                                         | `REDIS-1~6`                                                                                                                                                                                                                 | Redis 计数：窗口计数、键前缀、水位、键隔离、fail-closed                                                                                                                                                                                                                                   | §11.12 / §11.21 |
| `TC-STORAGE-S3-*`                                                            | `S3-1~4`                                                                                                                                                                                                                    | 结果外置存储：目标地址、签名、返回引用、失败映射                                                                                                                                                                                                                                          | §11.12 / §11.21 |
| `TC-SCHED-*`                                                                 | `SCHED-1~5`                                                                                                                                                                                                                 | 任务轮询调度器：定时轮询、不重叠、失败不中断、唤醒、可关闭                                                                                                                                                                                                                                | §11.12 / §11.21 |
| `TC-POLLER-*`                                                                | `POLLER-1~4`                                                                                                                                                                                                                | 任务轮询器：跨租户枚举后**逐租户**取 `pending`、按租户过滤不跨租户取、执行上下文带**任务自己的**项目、单租户与单任务**失败隔离**、乐观锁未命中算**跳过**不算失败                                                                                                                          | §11.21          |
| `TC-COUNTER-CLIENT-*`                                                        | `CLIENT-1~3`                                                                                                                                                                                                                | Redis 命令适配器：五条命令的**映射**、错误**原样透传**（上层 fail-closed）、连接的建立与关闭、连接失败**启动即失败**                                                                                                                                                                      | §11.21          |
| `TC-COUNTER-LAZY-*`                                                          | `LAZY-1~3`                                                                                                                                                                                                                  | 惰性 Redis 客户端：**构造时不连**、连上后复用、连接失败**可重试**（不缓存失败）、`disconnect` 关闭底层连接                                                                                                                                                                                | §11.21          |
| `TC-DISPATCH-*`                                                              | `DISPATCH-1~2`                                                                                                                                                                                                              | 任务投递：受理后**立即唤醒**轮询器（不排队等下一轮）、唤醒失败**不抛错**（任务停在 `pending`，由 24h 上限兜底）                                                                                                                                                                           | §11.21          |
| `TC-CANCEL-*`                                                                | `CANCEL-1~2`                                                                                                                                                                                                                | 取消投递：解析**受理时**的部署并**传导到智能体**、任务不存在与上游拒绝都**只返回 `false` 不抛错**                                                                                                                                                                                         | §11.21          |
| `TC-TASK-MOD-*`                                                              | `MOD-1~12`                                                                                                                                                                                                                  | `worker-task` 装配：**没有 HTTP 控制器**、批量与周期**只**来自配置、轮询器**总是启用**、水位键前缀与 api 侧**逐字一致**、注入令牌**稳定**、退出时**关闭连接池**与 Redis 连接                                                                                                              | §11.21          |
| `TC-TASK-PKG-*`                                                              | `PKG-1~6`                                                                                                                                                                                                                   | `packages/task-runtime` 的**公开出口**：状态机原语与终态集合、24 小时上限常量、结果外置门槛与对象前缀、轮询器与执行器**从根入口**导出；根入口**不**导出基础设施实现；`domain` / `application` / `infrastructure` 三个子路径入口各自可用                                                   | §11.21          |
| `TC-RUNTIME-LIVE-*`                                                          | `LIVE-1~17`                                                                                                                                                                                                                 | 运行期真实依赖联调：包络与同步调用、C-111 出向签名、智能体业务错误与非法体、能力与流式开关、异步受理与执行、结果外置、失败任务查询、取消语义、403 与跨租户 404、幂等、SSE 序列、RLS 兜底                                                                                                  | §11.11          |
| `TC-CALLQ-*`                                                                 | `TC-CALLQ-1~12`                                                                                                                                                                                                             |
| `TC-ROUTE-OVH-*`                                                             | `OVH-1~12`                                                                                                                                                                                                                  | 调用查询用例：列表视图形状（不含 `meta` / 体积字段）、分页元数据与 `has_next`、未定义列落 `undefined`、RP-06 数据范围、RP-06a 角色叠加取收紧的一侧、客户端 `caller_id` 不可覆盖、调用链反查与 404、span 升序、闭集枚举                                                                    | §11.13          |
| `TC-CALLQ-HTTP-*`                                                            | `TC-CALLQ-HTTP-1~14`                                                                                                                                                                                                        | 调用查询端点表面：包络恒定 6 字段、列表项形状、分页与过滤透传、CT-31 入参校验（用例不被调用）、`call:read` 缺权、C 类路径的反查与鉴权顺序、`trace_id` 格式、`call:trace_read` 缺权                                                                                                        | §11.13          |
| `TC-CALLTRACE-SCOPE-*`                                                       | `TC-CALLTRACE-SCOPE-1~7`                                                                                                                                                                                                    | 调用链归属反查：反查到归属项目、反查阶段空串项目上下文、查不到 → `10004`、`trace_id` 格式非法 → `10001` 且不查库、缺参 → `10001`、格式常量与 openapi 一致                                                                                                                                 | §11.13          |
| `TC-AUDQ-HTTP-*`                                                             | `TC-AUDQ-HTTP-1~8`                                                                                                                                                                                                          | 审计事件端点表面：包络恒定 6 字段、审计项形状、过滤与分页透传、未知参数 → `10001`、`page_size` 越界 → `10001`、`audit:read` 的角色差异                                                                                                                                                    | §11.13          |
| `TC-OBS-REPO-*`                                                              | `TC-OBS-REPO-1~3`                                                                                                                                                                                                           | 观测读侧仓储 SQL：调用流水列表的租户 / 项目条件与显式列、`caller_id` 过滤落到 `WHERE`、各过滤条件落到 SQL、无空 `AND`、总条数与行、可空列落 `undefined`；调用链按 `trace_id` 升序与归属反查；审计事件同样的 SQL 纪律与租户级事件映射                                                      | §11.13 / §11.21 |
| `OR-*`（实栈）                                                               | `OR-1~26`                                                                                                                                                                                                                   | 观测读侧实栈联调：列表与包络形状、入参校验、分页、调用链详情的 span 语义、404/403 不互相掩盖、审计列表与过滤、**RP-06 数据范围**（真库夹具）、**RP-07 角色边界**、非成员项目                                                                                                              | §11.14          |
| `TC-ALERTRULE-*`                                                             | `TC-ALERTRULE-1~17`                                                                                                                                                                                                         | 告警规则用例：列表分页与 `has_next`、规则 id 前缀、`expr` 平台预置与窗口展开、`created_by` 取自 `ctx.subject`、默认值、监控目标存在性、非法渠道、阈值语义校验、三个动作各写一条审计                                                                                                       | §11.15          |
| `TC-ALERT-*`                                                                 | `TC-ALERT-1~10`                                                                                                                                                                                                             | 告警实例用例：列表视图与分页、过滤透传、ack 的状态转移与 `ack_by` / `ack_at`、ack 不改 `started_at`、审计 `alert.ack`、重复 ack 幂等且不写第二条审计、终态 ack → `10005`、不存在 → `10004`、并发窗口两种走向                                                                              | §11.15          |
| `TC-ALERT-REPO-*`                                                            | `TC-ALERT-REPO-1~4`（24 条断言）                                                                                                                                                                                            | 告警仓储 SQL：租户 / 项目条件与显式列、倒序 + offset 分页、`NUMERIC` 阈值转 number、渠道 JSONB、`RETURNING`、级联计数收口、事务内设租户上下文；三种目标类型的存在性判定；ack 的 `COALESCE` 与终态排除；归属反查                                                                           | §11.15          |
| `TC-ALERT-HTTP-*`                                                            | `TC-ALERT-HTTP-1~6`（23 条断言）                                                                                                                                                                                            | 告警端点表面：包络 6 键、分页默认值、未知参数 → `10001` 且用例不被调用、`page_size` 上限、创建 201、请求体带 `expr` 被拒、未知字段 / 缺必填 / 非法枚举 / 非数字阈值 → `10001`、更新 200、删除 200 带级联计数、404、ack 200 / 409 / 404、三类角色的权限差异                                | §11.15          |
| `TC-ALERT-ASM-*`                                                             | `TC-ALERT-ASM-1~3`（9 条断言）                                                                                                                                                                                              | 告警装配：模块可编译并启动、反查注册表是共享单例、六个端点已挂载（含 C 类 ack 路径）、`alert` 反查器已注册                                                                                                                                                                                | §11.15          |
| `TC-ALERT-LIVE-*`                                                            | `LIVE-1~14`                                                                                                                                                                                                                 | 告警管理的真实库联调：应用角色属性、创建规则的落库形态、阈值回读是数字、更新后 `expr` 重预置、目标存在性两种走向、列表过滤、ack 的库内状态与审计、重复 ack 幂等、终态 ack 409、跨租户 ack 404、删除级联、RLS 兜底、写入端拒 `expr`                                                        | §11.16          |
| `AL-*`（实栈）                                                               | `AL-1~23`                                                                                                                                                                                                                   | 告警管理实栈自检：令牌与造数、创建规则与 `expr` 预置、四类入参校验、列表与分页、更新、告警实例夹具与列表过滤、ack 的三态（首次 / 重复 / 终态）、审计只写一条、404 / 401 / 403 的边界、删除的级联计数                                                                                      | §11.16          |
| `TC-METRIC-DOM-*`                                                            | `DOM-1~13`                                                                                                                                                                                                                  | 指标目录领域规则：闭集恰好 8 个且与 openapi 枚举逐字一致、心跳内嵌指标不外露、量纲分类、标签集闭集与高基数黑名单、闭集外标签被拒、PromQL 强制注入三元组、直方图取 p99 且 `sum by` 恰是闭集标签                                                                                            | §11.17          |
| `TC-METRIC-ASM-*`                                                            | `ASM-1~7`                                                                                                                                                                                                                   | 指标查询用例：智能体不在本项目 → `10004` 且不查后端、表达式强制注入租户（O-24）、跨租户序列在结果中被剔除（O-27）、闭集外标签不出现在出参、时间跨度限幅（O-26）、起点不早于终点                                                                                                           | §11.17          |
| `TC-METRIC-PROM-*`                                                           | `PROM-1~6`                                                                                                                                                                                                                  | Prometheus 客户端：`query_range` 四参数、matrix 结果解析、非 2xx → `50002`、**HTTP 200 但 `status != success` → `50002`**、网络异常 → `50002` 且错误详情不含表达式、非数字采样值被丢弃                                                                                                    | §11.17          |
| `TC-METRIC-HTTP-*`                                                           | `HTTP-1~12`（15 条断言）                                                                                                                                                                                                    | 指标端点表面：包络恒定 6 字段、`MetricsResponse` 形状、`agent_id` 透传、租户与项目来自 ctx、`step_sec` 缺省 60 与显式值、四类入参校验（用例不被调用）、`viewer` 角色 → `403 40004`                                                                                                        | §11.17          |
| `MR-*`（实栈）                                                               | `MR-1~21`                                                                                                                                                                                                                   | 指标读侧实栈自检：OTLP 夹具经 Collector 落入 Prometheus、序列名落库、值回读、标签闭集、**他租户 / 他智能体看不见（两段式）**、四类入参校验、404 / 401 / 403 边界、角色边界                                                                                                                | §11.17          |
| `TC-LOG-DOMAIN-*`                                                            | `DOMAIN-1~9`                                                                                                                                                                                                                | 日志领域规则：级别闭集四值且闭集外不近似匹配、选择器强制注入三元组、过滤走管道语法、取值转义不构成 LogQL 注入、属性键名与 Loki 落库键逐字一致、正文与属性脱敏（`secret_ref` 部分打码 / `key=value` 完全替换 / 名单只增不减）                                                              | §11.18          |
| `TC-LOG-APP-*`                                                               | `APP-1~7`                                                                                                                                                                                                                   | 日志查询用例：分页体形状、可选字段缺失时省略、归属校验（`10004` 且不查后端）、入参与限幅、**两段隔离**、offset 分页模拟、能力白名单裁剪、脱敏                                                                                                                                             | §11.18          |
| `TC-LOG-INFRA-*`                                                             | `INFRA-1~4`                                                                                                                                                                                                                 | Loki 客户端：`query_range` 四参数与 `direction`、`X-Scope-OrgID` 与 `categorize-labels` 头、计数查询用 `count_over_time`、索引标签与结构化元数据分离、ns 时间戳转 ISO、`status != success` → `50002`、错误详情不含租户 id                                                                 | §11.18          |
| `TC-CAP-REPO-*`                                                              | `REPO-1~2`                                                                                                                                                                                                                  | 能力白名单仓储 SQL：显式三元组条件、不用 `SELECT *`、带租户上下文的事务、租户 id 来自 `ctx`、空声明返回空清单                                                                                                                                                                             | §11.18          |
| `TC-LOG-HTTP-*`                                                              | `HTTP-1~3`                                                                                                                                                                                                                  | 日志端点表面：包络恒定 6 字段、分页体形状、路径 `agent_id` 透传、租户与项目来自 ctx、九类入参校验、缺权 → `403 40004`                                                                                                                                                                     | §11.18          |
| `LR-*`（实栈）                                                               | `LR-1~20`                                                                                                                                                                                                                   | 日志读侧实栈自检：OTLP 夹具经 Collector 落入 Loki、夹具确实在 Loki 里、值回读、**他租户 / 他智能体看不见（两段式）**、级别取自声明而非 `detected_level`、能力裁剪、脱敏、分页不重复、入参校验、角色边界                                                                                   | §11.18          |
| `TC-ALERT-INJ-*`                                                             | `INJ-1~16`                                                                                                                                                                                                                  | 变量注入的安全规则：四类平台 ID 的前缀与字符集校验、占位符全部被替换、未注入的占位符 → error、**空目标是 skip**、alternation 超长**分批不截断**（120 → 3 批，一个 ID 都不丢）、分批上限非法 → 抛错                                                                                        | §11.19          |
| `TC-ALERT-EVAL-*`                                                            | `EVAL-1~20`                                                                                                                                                                                                                 | 去抖与生命周期的纯函数判定：N=2 / M=3、第 1 次只加计数、第 2 次建实例、既有实例更新不新建、`acked → firing` 回退、M 次不满足 → `resolved`、计数归零、比较符方向自洽、`null` 归一为 0                                                                                                      | §11.19          |
| `TC-ALERT-UC-*`                                                              | `UC-1~20`                                                                                                                                                                                                                   | 评估用例：**降级矩阵每一格**（有值 / `null` / 抛错 / 空目标 / 非法 ID）、分批查询、任一批满足即满足、上报取最严重值、`channels` 为空仍评估、通知幂等键、投递结果回写、投递失败不阻塞流转、规则级失败隔离、汇总计数                                                                        | §11.19          |
| `TC-ALERT-NOTIFY-*`                                                          | `NOTIFY-1~12`                                                                                                                                                                                                               | 通知投递：尝试次数 **3**、指数退避（1s / 2s）、失败置 `failed` 并保留 `last_error`、`sent_at` 为 `null`、渠道之间互不影响、按顺序投递、空渠道列表、时钟注入                                                                                                                               | §11.19          |
| `TC-ALERT-CYCLE-*`                                                           | `CYCLE-1~10`                                                                                                                                                                                                                | 一轮评估的编排：跨租户枚举、枚举失败向上抛、无租户 → 全零、**单租户失败隔离**、全失败仍正常返回、`scope` 是 `租户/规则`、租户级与规则级失败分得清、评估时刻注入                                                                                                                           | §11.19          |
| `TC-ALERT-CONC-*`                                                            | `CONC-1~14`                                                                                                                                                                                                                 | 批内并发：并发上限、结果顺序、单个失败不影响其它、非法上限 / 超时抛错、超时后不留挂起定时器                                                                                                                                                                                               | §11.19          |
| `TC-ALERT-PKG-*`                                                             | `PKG-1~6`                                                                                                                                                                                                                   | `packages/alert` 的公开表面：能力模板表、去抖阈值、注入与状态机、平台 ID 校验、规则语义校验、outbox 去重键分隔符**都从包根导出**（两个 app 共用同一份口径）                                                                                                                               | §11.19          |
| `TC-ALERT-TGT-*`                                                             | `TGT-1~12`                                                                                                                                                                                                                  | 目标解析：三类目标、SQL 带 `tenant_id` 与 `project_id`、非 `SELECT *`、`status <> 'deleted'`、部署 → 智能体、部署已删 → 空、部署无 `target_id` → 抛错、事务里设租户上下文                                                                                                                 | §11.19          |
| `TC-ALERT-DIR-*`                                                             | `DIR-1~6`                                                                                                                                                                                                                   | 跨租户**只读**枚举：SQL **不设** `app.tenant_id`、`ORDER BY id ASC`、空 → `[]`、事务边界                                                                                                                                                                                                  | §11.19          |
| `TC-ALERT-CH-*`                                                              | `CH-1~13`                                                                                                                                                                                                                   | 四个通知渠道：`console` 永远可达且带齐 R-38 字段与幂等键、`webhook` 未配置 / 非 2xx → 显式失败、请求体是载荷本身、`email` / `im` 恒失败且写明"未接入"、渠道名字如实保留、装配顺序固定                                                                                                     | §11.19          |
| `TC-ALERT-SCHED-*`                                                           | `SCHED-1~10`                                                                                                                                                                                                                | 评估轮次：完成日志与汇总数字、失败明细、轮次抛错后下一轮照常、**轮次不重叠**、定时器可关闭、定时器里的异常不逃逸                                                                                                                                                                          | §11.19          |
| `TC-ALERT-STORE-*`                                                           | `STORE-1~25`                                                                                                                                                                                                                | 落库形状：读规则（租户过滤 + `enabled` + 非 `SELECT *` + `NUMERIC` → number）、找活跃实例、**单事务**提交（计数 → 实例 → 审计 → outbox）、审计 detail 键集合**恰好**五个、事件**只写 outbox**、去重键、实例迁移、通知结果回写                                                             | §11.19          |
| `TC-ALERT-MOD-*`                                                             | `MOD-1~10`                                                                                                                                                                                                                  | 装配：provider 可实例化、指标客户端地址来自配置、评估周期 60s、注入令牌稳定、`imports` / `controllers` 为空、连接池随模块销毁关闭                                                                                                                                                         | §11.19          |
| `TC-ALERT-E2E-*`                                                             | `E2E-1~17`                                                                                                                                                                                                                  | 告警链路的**实栈端到端闭环**：夹具走真实写入路径入库、表达式在真 Prometheus 上求值越过阈值、去抖静默期只加计数、实例落库、审计与 outbox 的动作与幂等键、`notify_state` 形状、webhook 被对端**真的收到**、**两段时延**分别实测、去抖计数归零、查询失败零提交、失败隔离到规则级且引擎不退出 | §11.29          |
| `TC-ADAPTER-RPC-*`                                                           | `RPC-1~11`                                                                                                                                                                                                                  | 宿主端点表面：令牌、Profile 未注册、同步成功、失败必有非 2xx、非法 JSON、SSE 序列、流没能建立、两个探针、凭证明文不进响应体、能力开关关闭                                                                                                                                                 | §11.22          |
| `TC-ADAPTER-REQ-*`                                                           | `REQ-1~18`                                                                                                                                                                                                                  | 内部 RPC 请求体逐字段校验：缺省值、`scope` 必填、枚举越界、类型不对、**错误详情只回显字段路径不回显值**                                                                                                                                                                                   | §11.22          |
| `TC-ADAPTER-HOST-*`                                                          | `HOST-1~16`                                                                                                                                                                                                                 | 宿主就绪判定（开关 / Profile 装载失败）、同步调用、流式调用与**流内失败以 error 事件收尾**                                                                                                                                                                                                | §11.22          |
| `TC-ADAPTER-AUTH-*`                                                          | `AUTH-1~11`                                                                                                                                                                                                                 | 内部令牌守卫：scheme 与头名大小写不敏感、令牌逐字比对、「没带」与「带错」对外同口径                                                                                                                                                                                                       | §11.22          |
| `TC-ADAPTER-FILTER-*`                                                        | `FILTER-1~17`                                                                                                                                                                                                               | 统一异常过滤器：分类（`PlatformError` / 非法 JSON / `HttpException` 各个状态 / 未知异常）、脱敏（敏感键整体删除，含嵌套与数组）、链路上下文取值、包络恒定 6 字段                                                                                                                          | §11.22          |
| `TC-ADAPTER-ASM-*`                                                           | `ASM-1~6`                                                                                                                                                                                                                   | 宿主装配层：开关关闭不装载任何 Profile、装载失败**不让宿主起不来**（记进 `loadErrors`）、错误带 `id@version`、两次装配互不影响                                                                                                                                                            | §11.22          |
| `TC-ADAPTER-MOD-*`                                                           | `MOD-1~8`                                                                                                                                                                                                                   | 宿主装配：三个控制器、守卫与过滤器、内部令牌取自配置、能力开关决定是否装载 Profile                                                                                                                                                                                                        | §11.22          |
| `TC-ADAPTER-CLI-*`                                                           | `CLI-1~8`                                                                                                                                                                                                                   | 平台侧内部 RPC 客户端：端点、请求体逐字等于契约 §3、链路头、失败分类、超时、地址规整                                                                                                                                                                                                      | §11.22          |
| `TC-ADAPTER-SVC-*`                                                           | `SVC-1~7`                                                                                                                                                                                                                   | 平台侧 `adapted` 分流：`scope` / `runtime` / `trace` 随行、生效超时落在 `options.timeout_ms`、凭证缺失 → `20003`、业务错误码原样透出、`call_records` 对称                                                                                                                                 | §11.22          |
| `TC-ADAPTER-DOM-*`                                                           | `DOM-1~8`                                                                                                                                                                                                                   | 适配领域内核：Profile 标识、包络构造、凭证注入、超时语义、能力闸门、错误翻译、流式序列重排                                                                                                                                                                                                | §11.22          |
| `TC-ADAPTER-BASE-*` / `TC-ADAPTER-HTTP-*`                                    | `BASE-1~3` / `HTTP-1~6`                                                                                                                                                                                                     | 适配基类默认行为与出站 HTTP 客户端：一次性调用、超时、调用方取消、流式、URL 拼接、SSE 解析                                                                                                                                                                                                | §11.22          |
| `TC-ADAPTER-REF-*` / `TC-ADAPTER-ROBUST-*`                                   | `REF-1~7` / `ROBUST-1~6`                                                                                                                                                                                                    | 两个参考 Profile（`legacy-rest` / `openai-compat`）的映射与错误翻译；畸形上游输入的鲁棒性                                                                                                                                                                                                 | §11.22          |
| `TC-ADAPTER-REG-*` / `TC-ADAPTER-EXEC-*` / `TC-ADAPTER-STREAM-*`             | `REG-1~2` / `EXEC-1~4` / `STREAM-1~2`                                                                                                                                                                                       | 注册表、执行服务与流服务：注册约束、运行期拦截、成功与失败归一化、超时、取消不是错误、能力闸门与序列                                                                                                                                                                                      | §11.22          |
| `TC-PROJECT-*` / `TC-ENV-*` / `TC-MEMBER-*`                                  | `PROJECT-1~15`、`ENV-1~12`、`MEMBER-1~12`                                                                                                                                                                                   | 项目 / 环境 / 成员的用例：开荒写哪几张表、审计写没写、名称校验、删环境的四类引用、成员增删改与 owner 保护                                                                                                                                                                                 | §11.23          |
| `TC-PROJDOMAIN-*` / `TC-PROJ-HTTP-*`                                         | `PROJDOMAIN-1~18`、`PROJ-HTTP-1~21`                                                                                                                                                                                         | 项目 / 环境 / 成员的领域规则（名称格式、角色等级序、授予方向）与端点表面（包络、入参校验、租户自举、角色边界）                                                                                                                                                                            | §11.23          |
| `TC-PROJ-REPO-*`                                                             | `PROJ-REPO-1~21`                                                                                                                                                                                                            | 三个 PostgreSQL 仓储的 SQL 纪律：显式列清单、`tenant_id` 条件、占位符与参数一一对应、开荒四表一事务、唯一冲突翻译成 `10005`、软删与物理删分开、删环境先数四类引用、成员 upsert、owner 计数                                                                                                | §11.23          |
| `TC-METRIC-INST-*`                                                           | `INST-1~14`                                                                                                                                                                                                                 | 瞬时查询客户端（**告警取数的唯一出口**）：URL 与 `time` 参数、`scalar` / `vector` 解析、空结果 → `null`、`NaN` / 空串 → `null`、`status != success` → **抛错**（不当成无结果）、非 2xx / 网络异常 / 非法 JSON → 抛错、基地址末尾斜杠、超时信号                                            | §11.17 / §11.19 |
| `TC-DEBUG-APP-*`                                                             | `APP-1~5`                                                                                                                                                                                                                   | 调试用例：环境闸门（放行 / 拒绝 / 无副作用）、异步被拒、不落幂等键、闸门不占 D2 额度、配套审计动作与 `detail` 键集合                                                                                                                                                                      | §11.24          |
| `TC-DEBUG-HTTP-*`                                                            | `HTTP-1~6`                                                                                                                                                                                                                  | 调试端点表面：包络 6 键、入参校验（缺字段 / 未知字段 / `stream=true`）、角色矩阵（viewer / operator 被拒、developer 放行）、`40005` → HTTP 403                                                                                                                                            | §11.24          |
| `TC-CONFIG-DOM-*` / `TC-CONFIG-APP-*`                                        | `DOM-1~14` / `APP-1~23`                                                                                                                                                                                                     | 配置合并与锚点解析（领域 / 应用）                                                                                                                                                                                                                                                         | §11.26          |
| `TC-CONFIG-REPO-*` / `TC-CONFIG-HTTP-*`                                      | `REPO-1~13` / `HTTP-1~30`                                                                                                                                                                                                   | 配置仓储事务与 HTTP 表面                                                                                                                                                                                                                                                                  | §11.26          |
| `TC-EVENT-DOM-*` / `TC-EVENT-APP-*`                                          | `DOM-1~12` / `APP-1~18`                                                                                                                                                                                                     | 事件类型闭集、过滤解析、载荷指纹与幂等键；上报用例与事件流的游标 / 水位线 / 限流口径                                                                                                                                                                                                      | §11.27          |
| `TC-EVENT-REPO-*` / `TC-EVENT-HTTP-*`                                        | `REPO-1~14` / `HTTP-1~26`                                                                                                                                                                                                   | 事件仓储的事务、幂等与项目范围两支；实时事件的 HTTP 表面、SSE 帧格式与权限矩阵                                                                                                                                                                                                            | §11.27          |
| `TC-AUDIT-AUTH-*` / `TC-AUDIT-TASK-*` / `TC-AUDIT-CRED-*` / `TC-AUDIT-ORC-*` | `AUTH-1~18`、`TASK-1~8`、`CRED-1~4`、`ORC-1~5`                                                                                                                                                                              | 审计动作闭集与落地对账：动作名取自 §5 闭集、`resource_type` 取自 §4 闭集、detail 键闭集（取不到写 `null`）、审计与业务写同事务、"没发生的事不留痕"（OI-08 → C-146；任务终态 `task.finish` 由 OI-09 → C-151 补齐）                                                                         |
| `TC-ROLLOUT-LIVE-*`                                                          | `ROLLOUT-LIVE-1~9`                                                                                                                                                                                                          | 灰度演练实栈自检：RLS 前提、灰度开闸、分流偏差 ≤ ±2%、**回滚 ≤ 5 分钟（M5-6）**、回滚终态、跨租户改权重 403、**吊销 ≤ 5 分钟（M5-9）**、吊销终态、吊销幂等                                                                                                                                | §11.30          |
| `CAP-LIVE-*`                                                                 | `CAP-LIVE-1~19`                                                                                                                                                                                                             | 容量实栈自检：前置与基线解析、播种链、构建产物启动、认证链路、真实注册、目录读、多租户数据集、跨租户隔离、校验器 p99、k6 产出新鲜度、平台错误占比、报告落盘、稳态两段式、**p99 劣化 ≤ 20%（M5-3）**、错误率、**流水完整率 100%**、预热、**主机余量**                                      | §11.30          |

### 13.3 文件位置

契约测试套件放在**两个约定位置**之一，二选一，同一契约**不得**同时存在于两处：

```
packages/contract-tests/            # 首选：与被测包同仓，pnpm workspace 内可直接引用类型
├── src/
│   ├── openapi/       # TC-API-*       operation-id.spec.ts / envelope.spec.ts
│   ├── error-codes/   # TC-CODE-*      uniqueness.spec.ts / details.spec.ts
│   ├── manifest/      # TC-MANIFEST-*  samples.spec.ts
│   ├── orchestration/ # TC-ORC-*       rules.spec.ts
│   ├── auth/          # TC-AUTH-* / TC-RL-* / TC-TEN-*
│   ├── runtime/       # TC-STREAM-* / TC-ASYNC-* / TC-GRAY-* / TC-TOPO-*
│   ├── health/        # TC-HEALTH-*    health-evaluator.spec.ts / evidence.spec.ts
│   ├── adapter/       # TC-ADAPT-*     native.contract.spec.ts / adapted.contract.spec.ts
│   └── docs/          # TC-DOC-*       纯静态，无需服务
└── fixtures/
    ├── manifests/     # 复用 docs/contracts/samples/agent-manifest/（不复制）
    └── upstream/      # 模拟智能体的桩服务

tests/contract/                    # 备选：Python / 跨语言契约测试
├── test_error_codes.py            # TC-CODE-*      ├── test_openapi_shape.py       # TC-API-*
├── test_manifest_samples.py       # TC-MANIFEST-* ├── test_orchestration_rules.py # TC-ORC-*
├── test_permissions_matrix.py     # TC-RL-*       └── test_docs_consistency.py    # TC-DOC-*
```

> **编排用例的落点（§6）**：编排的三层用例**不在**上面那两个约定位置里——它们住在**被测代码旁边**，因为每一层都要贴着那一层自己的类型走：
>
> | 层                         | 落点                              | 文件与用例                                                                                                                                                                                                                                                                                                                                |
> | -------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
> | **静态校验**               | `packages/orchestration/test/`    | `validator.test.ts`——`TC-ORC-O01-1` ~ `O06-1`、`TC-ORC-RULE-1`、`TC-ORC-EXPR-VALID-1` ~ `EXPR-VALID-9`                                                                                                                                                                                                                                    |
> | **执行模型**               | `apps/orchestrator-service/test/` | `execution.test.ts`、`expressions.test.ts`、`workflow-node-executor.test.ts`、`workflow-support.test.ts`、`approval-registry.test.ts`、`workflow-registry.test.ts`、`workflow-bundle.test.ts`                                                                                                                                             |
> | **执行模型（分层回归）**   | `apps/orchestrator-service/test/` | `execution-model.test.ts`、`execution-model-nodes.test.ts`、`execution-model-parallel.test.ts`、`execution-graph.test.ts`、`workflow-node-executor-branches.test.ts`、`orchestration-v1.workflow.test.ts`——`TC-ORC-EXEC-36` ~ `105`；`expressions-branches.test.ts`——`TC-ORC-EXPR-27` ~ `94`                                              |
> | **编排仓储（分层回归）**   | `apps/orchestrator-service/test/` | `orchestration-target-persistence.test.ts`——`TC-ORC-TGT-1` ~ `17`；`orchestration-write-persistence.test.ts`——`TC-ORC-MIR-1` ~ `11`；`orchestration-activities.test.ts`——`TC-ORC-SVC-1` ~ `13`                                                                                                                                            |
> | **编排用例层（分层回归）** | `apps/api/test/orchestration/`    | `orchestration.usecase.test.ts`——`TC-ORC-APP-1` ~ `21`；`orchestration-run.usecase.test.ts`——`TC-ORC-APP-22` ~ `53`；`temporal-orchestration-engine.test.ts`——`TC-ORC-APP-54` ~ `74`；`postgres-orchestration-repository.test.ts`——`TC-ORC-REPO-1` ~ `22`；`postgres-orchestration-execution-repository.test.ts`——`TC-ORC-REPO-23` ~ `34` |
> | **HTTP 表面**              | `apps/api/test/orchestration/`    | `orchestration.controller.test.ts`——`TC-ORC-HTTP-1` ~ `HTTP-7`                                                                                                                                                                                                                                                                            |
>
> **为什么不在 `packages/contract-tests/`**：编排用例断言的是**行为**（图怎么走、重试几次、审批超时算不算失败、危险闸门拦不拦），不是纯数据形状——它们必须能构造内部状态并调用内部函数，做成"外部黑盒"会丢掉一半语义。静态校验那一层是纯函数，已经与被测包同仓，**同一契约仍然只有一处**（规则 CT-19 的实质）。

> **规则 CT-19**：契约测试的**夹具（fixture）不得复制** `docs/contracts/samples/` 里的样例文件。测试必须**直接读取**真源目录中的样例，否则样例与真源会各自漂移。Adapter 的 native / adapted **必须各写一套** spec 文件，不允许用参数把两套合并成一套（两者的错误来源方向相反）。

> **运行期切片的落点（§11.12 / §11.21）**：异步任务与出向调用这两条切片的用例**同样不住**在上面那两个约定位置——它们**贴着被测的那一层**：
>
> | 层                            | 落点                                                           | 文件与用例                                                                                                                                                                                                                                                                                                                                                                                              |
> | ----------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
> | **领域（纯 TS）**             | `packages/task-runtime/test/`                                  | `task-lifecycle.test.ts`——`TC-ASYNC-DOM-1` ~ `6`；`result-externality.test.ts`——`TC-ASYNC-EXT-1` ~ `5`                                                                                                                                                                                                                                                                                                  |
> | **应用（用例 + 端口）**       | `packages/task-runtime/test/`                                  | `task-poller.test.ts`——`TC-POLLER-1` ~ `4`；`task-poller.scheduler.test.ts`——`TC-SCHED-1` ~ `5`                                                                                                                                                                                                                                                                                                         |
> | **基础设施（真实 SQL 形状）** | `packages/agent-runtime/test/` + `packages/task-runtime/test/` | `postgres-runtime.repositories.test.ts`——`TC-RUNTIME-REPO-1` ~ `5`、`10`；`postgres-task.repository.test.ts`——`TC-RUNTIME-REPO-6` ~ `9`；`redis-invocation-counter.test.ts`——`TC-COUNTER-REDIS-1` ~ `6`；`node-redis-counter.client.test.ts`——`TC-COUNTER-CLIENT-1` ~ `3`；`node-redis-counter.client.lazy.test.ts`——`TC-COUNTER-LAZY-1` ~ `3`；`s3-task-result.store.test.ts`——`TC-STORAGE-S3-1` ~ `4` |
> | **装配（依赖图闭合）**        | `apps/worker-task/test/`                                       | `app.module.test.ts`——`TC-TASK-MOD-1` ~ `12`                                                                                                                                                                                                                                                                                                                                                            |
> | **公开出口（包承诺了什么）**  | `packages/task-runtime/test/`                                  | `index.test.ts`——`TC-TASK-PKG-1` ~ `6`（根入口 + 三个子路径入口；与 `packages/alert/test/index.test.ts` 同构）                                                                                                                                                                                                                                                                                          |
>
> **为什么不住在 `packages/contract-tests/`**：这些用例断言的是**行为**（轮询器一轮取几条、失败隔不隔离、水位减没减掉），不是纯数据形状——它们必须能构造内部状态并调用内部函数，做成"外部黑盒"会丢掉一半语义。与编排用例同理（见上面的说明）。

> **适配器宿主切片的落点（§11.22）**：这一族的用例**贴着被测的那一层**——宿主端点的断言要**真的起一个 HTTP 端点**，
> 平台侧客户端的断言要**真的构造并逐字比对请求体**，SDK 侧的断言要**真的打一次出站 socket**：
>
> | 层                       | 落点                           | 文件与用例                                                                                                  |
> | ------------------------ | ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
> | **宿主端点表面**         | `apps/adapter-runtime/test/`   | `internal-rpc.contract.test.ts`——`TC-ADAPTER-RPC-1` ~ `11`                                                  |
> | **宿主请求体校验**       | `apps/adapter-runtime/test/`   | `adapter-host.request.test.ts`——`TC-ADAPTER-REQ-1` ~ `18`                                                   |
> | **宿主用例与收尾**       | `apps/adapter-runtime/test/`   | `adapter-host.service.test.ts`——`TC-ADAPTER-HOST-1` ~ `16`                                                  |
> | **内部令牌守卫**         | `apps/adapter-runtime/test/`   | `internal-token.guard.test.ts`——`TC-ADAPTER-AUTH-1` ~ `9`                                                   |
> | **宿主装配**             | `apps/adapter-runtime/test/`   | `app.module.test.ts`——`TC-ADAPTER-MOD-1` ~ `8`                                                              |
> | **平台侧客户端**         | `packages/agent-runtime/test/` | `adapter-runtime.client.test.ts`——`TC-ADAPTER-CLI-1` ~ `8`                                                  |
> | **平台侧 adapted 分流**  | `packages/agent-runtime/test/` | `agent-invocation.adapted.test.ts`——`TC-ADAPTER-SVC-1` ~ `7`                                                |
> | **适配领域内核**         | `packages/adapter-sdk/test/`   | `adapter-domain.test.ts`——`TC-ADAPTER-DOM-1` ~ `8`                                                          |
> | **适配基类与出站 HTTP**  | `packages/adapter-sdk/test/`   | `adapter-infrastructure.test.ts`——`TC-ADAPTER-BASE-1` ~ `3`、`TC-ADAPTER-HTTP-1` ~ `6`                      |
> | **参考 Profile**         | `packages/adapter-sdk/test/`   | `adapter-reference.test.ts`——`TC-ADAPTER-REF-1` ~ `7`                                                       |
> | **畸形上游的鲁棒性**     | `packages/adapter-sdk/test/`   | `adapter-robustness.test.ts`——`TC-ADAPTER-ROBUST-1` ~ `6`                                                   |
> | **注册 / 执行 / 流服务** | `packages/adapter-sdk/test/`   | `adapter-runtime.test.ts`——`TC-ADAPTER-REG-1` ~ `2`、`TC-ADAPTER-EXEC-1` ~ `4`、`TC-ADAPTER-STREAM-1` ~ `2` |
> | **统一异常过滤器**       | `apps/adapter-runtime/test/`   | `platform-exception.filter.test.ts`——`TC-ADAPTER-FILTER-1` ~ `17`                                           |
> | **宿主装配层**           | `apps/adapter-runtime/test/`   | `adapter-host.assembly.test.ts`——`TC-ADAPTER-ASM-1` ~ `6`                                                   |
>
> **为什么不住在 `packages/contract-tests/`**：宿主端点的断言要**真的起一个 HTTP 端点**，
> 平台侧客户端的断言要**真的构造并比对请求体**，SDK 侧的断言要**真的打一次出站 socket**——
> 做成"外部黑盒"会把**协议转换与归一化**这两段最要紧的逻辑从断言里抹掉。

> **项目 / 环境 / 成员切片的落点（§11.23）**：这一族的用例同样**贴着被测的那一层**——
> 领域规则是纯函数，用例层要**真的组装审计 sink 与仓储桩**，HTTP 表面要**真的起一个 Nest 应用**：
>
> | 层                         | 落点                            | 文件与用例                                                                                                                                         |
> | -------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
> | **领域（纯 TS）**          | `apps/api/test/domain/`         | `project-rules.test.ts`——`TC-PROJDOMAIN-1` ~ `18`                                                                                                  |
> | **应用（用例 + 端口）**    | `apps/api/test/projects/`       | `project.usecase.test.ts`——`TC-PROJECT-1` ~ `15`；`environment.usecase.test.ts`——`TC-ENV-1` ~ `12`；`member.usecase.test.ts`——`TC-MEMBER-1` ~ `12` |
> | **HTTP 表面**              | `apps/api/test/projects/`       | `projects.controller.test.ts`——`TC-PROJ-HTTP-1` ~ `21`                                                                                             |
> | **基础设施（PostgreSQL）** | `apps/api/test/infrastructure/` | `postgres-project-governance.repositories.test.ts`——`TC-PROJ-REPO-1` ~ `21`                                                                        |
>
> **为什么不住在 `packages/contract-tests/`**：用例层断言的是**行为**（开荒写了哪几张表、审计写了没有、
> 删环境前数没数引用），不是纯数据形状——必须能构造内部状态并调用内部用例，做成"外部黑盒"会丢掉一半语义。

---

## 14. 本地与 CI 执行方式

### 14.1 本地一键执行

在**仓库根目录**执行（依赖：`pip install pyyaml jsonschema openapi-spec-validator`）：

```bash
# 1) 契约一致性（含 Manifest 样例语料）—— 判据：共 10 项，失败 0 项
python docs/contracts/verify-contracts.py --samples
# 2) 内嵌 schema 镜像零漂移 —— 判据：OK，退出码 0
python docs/contracts/sync-openapi-schemas.py --check
# 3) OpenAPI 离线合法性 —— 判据：OK，退出码 0
python -m openapi_spec_validator docs/contracts/openapi.yaml
# 4) 控制台字段覆盖率 —— 判据：反向覆盖率 ≥ 95%，无悬空引用
python docs/platform/_check_console_coverage.py
```

实测输出（节选）：

```text
# 2)
OK: openapi.yaml 内嵌 schema 镜像与真源一致
# 3)
docs/contracts/openapi.yaml: OK
# 4)
响应可达 schema 数：29 / 响应可达叶字段数：140 / 已在 console-views.md 中出现：140
反向覆盖率：100.00%（阈值 95%）
文档引用但后端不存在的字段（0）：无
结论：PASS
```

### 14.2 CI 门禁

契约门禁位于流水线的 **Stage 4**，**不可跳过、不可 `continue-on-error`、不可 `allow_failure`**（CI-01 / M0-11）。

```mermaid
flowchart LR
    A["Stage 3 构建与单测"] --> B["Stage 4 契约门禁"]
    B --> C1["verify-contracts.py --samples"] --> D{"全部通过?"}
    B --> C2["sync-openapi-schemas.py --check"] --> D
    B --> C3["openapi_spec_validator"] --> D
    B --> C4["契约测试套件 packages/contract-tests"] --> D
    B --> C5["跨文档一致性脚本"] --> D
    D -- 否 --> E["阻塞合并<br/>按 FAIL 项回滚到对应真源"]
    D -- 是 --> F["Stage 5 集成与 E2E"]
```

> **规则 CT-20**：CI 门禁的**具体流水线配置、制品与发布策略**在 [CI/CD 流水线](../ci-cd.md) 中定义，本文档只定义**断言内容**。二者冲突时以 CI/CD 文档为准，但**不得**降低本文档定义的断言强度。

---

## 15. 规则汇总表（`CT-01` ~ `CT-129`）

| 编号     | 规则                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 章节            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `CT-01`  | 每条用例必须标注断言的是 L1 / L2 / L3 / L4 哪一层；跨层断言需拆分                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | §0              |
| `CT-02`  | `verify-contracts.py` 只做静态真源校验，需启动服务才能判定的写进契约测试套件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §1              |
| `CT-03`  | 校验器输出为 **10 项**（V1~V8），判据是"失败 0 项"而非仅看退出码                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §1              |
| `CT-04`  | 门禁级别只有 P0 / P1 / P2 三档；契约门禁不得 `allow_failure`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §2              |
| `CT-05`  | `openapi.yaml` 必须可**离线**校验，不允许指向外部 URL 的 `$ref`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §3              |
| `CT-06`  | 新增端点必须按 `openapi.yaml` → `api-index.md` → `roles-permissions.md` 顺序同步三处                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §3              |
| `CT-07`  | 错误码引用必须写成"数字 + 常量名"；禁止复制整张码表                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §4.1            |
| `CT-08`  | 作废码位（`10008`）与预留码位（`10009`）不复用；已发布码语义冻结                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §4.1            |
| `CT-09`  | 反例样例统一命名 `invalid-<场景>-<码>.json`，码为纯数字且等于实际预期码                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §5              |
| `CT-10`  | 平台规则样例单独放 `invalid-platform-rules/`，不参与 `invalid/` 的判定                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | §5              |
| `CT-11`  | 编排 DSL 校验失败统一复用 `20001 MANIFEST_INVALID`，不另立新码                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | §6              |
| `CT-12`  | `40004` 严格限定为 RBAC 失败；速率 / 配额 / 并发分别用 `10006` / `40007` / `30006`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | §7              |
| `CT-13`  | `manifest_hash` 幂等（`20002`）与 `Idempotency-Key` 幂等（`10010`）正交，不得互相替代                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | §8              |
| `CT-14`  | 所有 SSE 事件必带 `trace_id` 与 `span_id`；`traceparent` 是唯一权威                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §9              |
| `CT-15`  | 只有智能体 → 平台方向允许 `200 + 非 0 code`；平台对外失败必有非 2xx                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §10             |
| `CT-16`  | 灰度路由决策在平台侧；权重调整立即生效且不改期望态                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | §11             |
| `CT-17`  | `docs/` 下不得出现旧路径字面量；`_archive/` 是唯一豁免区                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §12             |
| `CT-18`  | 用例编号永久稳定；已被里程碑引用的编号不得改名或改号                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §13.1           |
| `CT-19`  | 契约测试夹具不得复制 `docs/contracts/samples/` 的样例；Adapter 必须 native / adapted 各一套                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §13.3           |
| `CT-20`  | 流水线配置以 CI/CD 文档为准，但不得降低本文档定义的断言强度                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §14.2           |
| `CT-21`  | 错误码表是 `code` / `http` / `const` / `details` 的唯一定义处，测试只能引用不得复制                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §2              |
| `CT-22`  | `code → HTTP` 是函数：一个码只对应一个 HTTP 状态                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §4.1            |
| `CT-23`  | `details` 的键只能取自该码的 `fields`；`required` 中的键不得缺失                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §4.1            |
| `CT-24`  | 新增错误码必须走"① 登记 → ② 引用 → ③ 登记规则"三步，顺序不可颠倒                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §4.2            |
| `CT-25`  | JSON Schema 表达不了的跨字段规则必须在 `x-platform-rules` 登记，并绑定码号一致的反例样例                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §5              |
| `CT-26`  | 权限矩阵行数必须等于 OpenAPI operation 数，且 `operationId` 三方集合完全相等                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §7              |
| `CT-27`  | `invoker` 的 `caller_id` 过滤必须在服务端强制，且与租户/项目边界以 `AND` 并存                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | §7              |
| `CT-28`  | 分页只用 offset：`page >= 1`、`1 <= page_size <= 200`，响应恒为 5 字段 `page_meta`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | §8              |
| `CT-29`  | 异步任务 24h 上限为终态；结果 > 256KB 必须外置为 `{"__ref":"s3://..."}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §9              |
| `CT-30`  | 失败响应的包络字段集恒为 6 项且 `data` 恒为 `null`；`details` 仅失败时可出现                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §3 / §10        |
| `CT-31`  | 注册端点入参校验在 Controller 层完成且先于用例调用；非法请求不得进入业务层                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | §5.1            |
| `CT-32`  | 幂等命中（HTTP 200）的响应里 `credential` 字段整个不存在，不返回 `null` 或空对象                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §5.1            |
| `CT-33`  | 版本生命周期的自动迁移在**读取路径**上求值并落库；状态变更与审计必须幂等                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §5.2            |
| `CT-34`  | 未定义 / 未提供的字段整个不出现；`PATCH` 的"字段缺席 = 不改"与"空值 = 清除"必须可区分                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | §5.2            |
| `CT-35`  | 灰度权重必须经 `updateDeployment` 端点调整，不得直接改库；越界报错而不是截断                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §11.1           |
| `CT-36`  | 期望态迁移按**部署粒度**实施；乐观锁冲突时重读报错而非覆盖；目标态幂等命中不写审计                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | §11.2           |
| `CT-37`  | 期望态迁移的仓储 SQL **必须**在真实 PostgreSQL 16 上跑过一次；联调**必须**用应用角色连接（超级用户绕过 RLS）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §11.3           |
| `CT-38`  | 出向凭证明文的可见点只有创建响应与轮换响应两处，各只出现一次；列表 / 审计 / 日志 / 指标 / 调用记录里一律没有                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §11.4           |
| `CT-39`  | 出向轮换必须是"旧凭证作废 + 新凭证落库"的单事务操作；旧凭证立即作废（无双活窗口）；乐观锁未命中时不插入、不覆盖                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §11.4           |
| `CT-40`  | 审计详情脱敏按**精确键名**放行：白名单只有 `key_prefix` 一个，其余含 `key` / `secret` / `ciphertext` / `token` 的键名一律剥离                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | §11.4           |
| `CT-41`  | 双活窗口只对入向凭证存在；轮换端点按凭证方向给出不同响应形状（入向带 `grace_until`，出向恒不带且旧密文立即作废）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §11.5           |
| `CT-42`  | 双活窗口输入取不到 → 窗口退化为 `0`（旧凭证立即失效）；但**配置错误**必须显式抛错，不许悄悄退化成 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §11.5           |
| `CT-43`  | 入向轮换不得改变凭证寿命——新凭证继承旧凭证的 `expires_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §11.5           |
| `CT-44`  | 凭证列表是跨方向合并的**一条**读模型（`UNION ALL`），排序与分页全局；跨方向读写必经门面层按方向分派                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §11.5           |
| `CT-45`  | 自举凭证的密钥材料派生**必须**与 Agent Key 共用同一份实现；这一层漂移是静默的，编译期不会报错                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | §11.6           |
| `CT-46`  | 自举凭证**没有双活窗口**：吊销立即生效，且不连带吊销该租户下已签发的 Agent Key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | §11.6           |
| `CT-47`  | 自举凭证的签发端点**不提供幂等语义**——存首次结果等于平台持有明文；重复调用得到另一把 key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §11.6           |
| `CT-48`  | 自举凭证的有效期上限由服务端定死：只接受**更早**的 `expires_at`，更晚 → `10001`；签发器不参与有效期决策                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §11.6           |
| `CT-49`  | 观测态**只有 Health Evaluator 能写**：三条证据路径只写证据，用例层不得写 `agent_instances.health_status`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §11.7           |
| `CT-50`  | 人工下线是**状态位**不是证据行；标记的唯一清除路径是 `onlineAgent`，心跳与状态上报不得清除它                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §11.7           |
| `CT-51`  | 无 `project_id` 的端点上 `ctx.project_id` 恒为空串，且空串必须 fail-closed（按 `project_id` 过滤命中 0 行）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §11.7           |
| `CT-52`  | 裁决的新鲜度以平台侧 `created_at` 判定，不得使用智能体自报的 `observed_at`（客户端时钟不可信）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | §11.7           |
| `CT-53`  | 裁决器实现必须与状态机 §4.3 伪代码**逐条对应**：规则 -2 / -1 / 0~5 的顺序与返回取值都要被断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | §11.7           |
| `CT-54`  | 探测的**唯一**作用是把自报 `healthy` 拉低成 `unhealthy`：不升级已自报不健康的实例、阈值前不翻转、不把 `unknown` 拉成 `healthy`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | §11.7           |
| `CT-55`  | 期望态 `disabled` / `deleted` 时观测态**冻结**在 `unknown`（规则 -2）：优先于人工下线标记，也不看任何证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §11.7           |
| `CT-56`  | 智能体目录的**删除是软删除**，且**必须**与"把引用它的部署置 `deprecated`"成对出现；删除后目录列表不再返回该对象                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §11.8           |
| `CT-57`  | 创建版本**只**产生版本：不创建部署、不签发 Agent Key、不改 `latest_active_version_id`；这些是**独立**动作                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §11.8           |
| `CT-58`  | `allow_breaking=true` 是调用方的**显式声明**而非绕过开关；未声明却检出破坏性差异 → 拒绝；无权的 `developer` 角色**不得**放行                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §11.8           |
| `CT-59`  | 创建版本的**成功状态码是动态的**：新建 **201**、幂等命中 **200**；幂等由 `manifest_hash` 裁决，同版本不同 hash → `20002`（409）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §11.8           |
| `CT-60`  | **未定义的字段整个不出现**，而不是出现为 `null`；请求体带未知字段 → `10001`，不静默忽略                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §11.8           |
| `CT-61`  | 凭证仓储 SQL **必须**在真实 PostgreSQL 16 上跑过；联调**必须**用应用角色（`NOSUPERUSER NOBYPASSRLS`）；断言**必须**做过变异检查                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §11.9           |
| `CT-62`  | compose 里**声明的常驻服务**必须**活着**，且在业务循环未实现时**明说**未实现（心跳载荷只放白名单字段）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | §11.10          |
| `CT-63`  | 演示智能体必须实现 Manifest 声明的路径**加**平台约定的心跳探测路径，且契约改版后**旧路径必须不再提供**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | §11.10          |
| `CT-64`  | **测试成本与生产成本必须分离且两侧都有断言**：测试用便宜 argon2 参数；生产参数被断言锁住；生产校验路径必须能验过便宜夹具                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §11.5 ⑨         |
| `CT-65`  | 运行期切片的**装配与 SQL**必须在**真实 PostgreSQL 16** 上跑过；联调**必须**用应用角色（`NOSUPERUSER NOBYPASSRLS`）；断言**必须**做过变异检查                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §11.11          |
| `CT-66`  | **每条 SQL 的占位符数必须等于参数数**（`INSERT` 还必须等于列数）：`FakePool` 的**通用守卫**在单测层拦截，真实库联调做二次确认                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | §11.11 / §11.12 |
| `CT-67`  | 演示智能体必须**实现自己声明的 `output_schema`**：平台按能力声明校验返回值，不符即 `30013 OUTPUT_SCHEMA_VIOLATION`（HTTP 502）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | §11.10          |
| `CT-68`  | **开发库的 schema 必须与基线快照一致**：基线在"再生成窗口"内变更后**必须重建开发库**，重建后跑 DDL 冒烟（20 条）+ `DF-1~DF-11`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | §11.10          |
| `CT-69`  | **读侧仓储同样守 SQL 纪律**：每条 SQL 带 `tenant_id` 条件（ES-56）、显式列清单（ES-54）；写侧守纪律不代表读侧可以省——读侧漏掉租户条件就是跨租户数据泄露                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §11.13          |
| `CT-70`  | **读侧不做二次脱敏**：脱敏发生在写入之前（ADR-0006 §29），落库的 `detail` 已经是干净的；读侧只做字段投影，不做值级改写                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | §11.13          |
| `CT-71`  | **`span_id` 的语义边界**：`getCallTrace` 的 `span_id` 是平台自己的调用记录 id（`call_…`），**不是** W3C span id；平台尚未接入 OTel tracer provider，真正的分布式链路闭合依赖 M3-7 接入 trace 后端                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | §11.13          |
| `CT-72`  | **C 类路径的三步顺序不可换**：格式校验（`10001`，先于任何数据库访问）→ 反查归属（查不到 → `10004`）→ 鉴权（没权限 → `40004`）；混用后两步等于用 404 掩盖越权探测                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §11.13          |
| `CT-73`  | **门禁解析必须容忍脚注标记**：矩阵单元格里的 `✓※`（有条件授予）**也算授予**；否则脚注会把权限点从矩阵里抹掉，门禁就发现不了"文档有、代码没有"的漂移                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §11.14          |
| `CT-74`  | **过滤类契约必须在真栈上被断言**：凡是"按主体过滤"的契约（数据范围 / 角色边界 / 租户边界），单测只证明参数正确，证明不了"真的过滤了"——必须有实栈脚本在真库 + 真鉴权链上断言"别人的记录一条都看不见"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | §11.14          |
| `CT-75`  | **表达式由平台预置，用户不可传入**：`expr` 是只读字段，请求体带上就 `10001`（`details.field = "expr"`）；平台按 `metric` + `window_sec` 预置，写入时把窗口展开成 `[5m]` 这类具体区间，库里**不残留** `[WINDOW]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §11.15          |
| `CT-76`  | **ack 的幂等是"不写第二条审计"**：重复 ack 返回 200，但**不新增** `alert.ack` 审计行、**不覆盖**第一个接手人（`COALESCE`）；对**终态**（`resolved`）ack 必须 `10005`（409），不是静默成功                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §11.15          |
| `CT-77`  | **告警实例不存规则副本**：`alerts` 表**没有** `metric` / `threshold` / `expr` 列；审计详情里的 `metric` 与 `threshold` 在 ack 那一刻从规则读出写入，用完即弃（R-02）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §11.15          |
| `CT-78`  | **告警管理的 SQL 与装配必须在真实 PostgreSQL 16 上跑过**：联调**必须**用应用角色（`NOSUPERUSER NOBYPASSRLS`）；"重复 ack 只写一条审计"这类**跨请求状态**契约必须在实栈脚本上断言                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §11.16          |
| `CT-79`  | **指标名是闭集，近似名也不放行**：`metric` 只接受目录内的 8 个指标名；`agent_call_total_v2` 这类近似名必须 `10001` + `details.field = "metric"`——大小写归一与前缀匹配都会让调用方误以为查到了"带 v2 语义"的指标                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §11.17          |
| `CT-80`  | **租户过滤是两段的：请求侧注入 + 结果侧剔除**：平台在 PromQL 里强制注入 `tenant_id` / `project_id` / `agent_id`（O-24），并对返回的序列再剔一次（O-27）；调用方**不可**自带 `tenant_id`（未知查询参数 → `10001`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | §11.17          |
| `CT-81`  | **指标标签集是闭集**：出参的 `labels` 只能是该指标的标签集；Prometheus 自带的 `__name__` / `job` / `instance` 必须在出参前剔除，否则调用方会拿到契约里没有的标签                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §11.17          |
| `CT-82`  | **直方图类指标对外是 p99，不是原始桶**：`agent_call_duration_ms` / `task_duration_ms` 取 `histogram_quantile(0.99, …)`——原始桶带 `le` 会破坏标签闭集，且 p99 与平台的 `p99_latency_ms` 语义必须一致（C-29）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §11.17          |
| `CT-83`  | **指标读侧必须在真指标后端上断言，且断言要两段式**：夹具走真实写入路径（OTLP → Collector → `prometheusremotewrite` → Prometheus），不 mock 后端；"看不见"必须先证明序列**确实在**后端里，再证明平台**没返回**它                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §11.17          |
| `CT-84`  | **日志过滤条件只能走 LogQL 管道**：结构化元数据**不能**写进 `{…}` 选择器（写进去会**匹配不到任何 stream**，是静默的空结果）；正确写法是 `{…} \| agentvisor_level="info"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §11.18          |
| `CT-85`  | **日志的租户隔离必须两段**：请求侧注入 `tenant_id` / `project_id` / `agent_id`（O-35）+ 结果侧再剔一次（O-37）；缺标签的条目也**整条丢弃**；调用方**不可**自带 `tenant_id`（未知查询参数 → `10001`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §11.18          |
| `CT-86`  | **日志级别只认智能体声明的 `agentvisor.level`**（闭集四值），**不取** Loki 的 `detected_level`（那是后端从正文里猜的，会把正常日志判成 `error`）；未声明级别的日志**不显示徽标**也不进入按级别过滤的视图（O-12a）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | §11.18          |
| `CT-87`  | **offset 分页是在内存里模拟的**：Loki 只有 `limit`；平台取回 `page × page_size + 1` 条 → 按时间**全局**倒序 → 确定性 tiebreak → 按 offset 切窗；翻页深度受 `LOKI_QUERY_MAX_LIMIT` 约束，超出返回空页而非报错                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §11.18          |
| `CT-88`  | **脱敏在出参前完成**：正文与结构化元数据都过脱敏管线，且在**映射成出参之前**完成（O-29 / DM-07）；`secret_ref` 走部分打码（保留 `scope` + `id`，M-11 / DM-09），`key=value` 走完全替换且不留明文前后缀（DM-08）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §11.18          |
| `CT-89`  | **编排的 `run` 是"提交"不是"执行"**：`POST .../run` 返回 **202**，`data` **恰好**是 `{workflow_id, run_id, execution_id}` 三个字段；平台**不执行**编排、不等待完成，结果只经执行记录端点读取（ADR-0004）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §6.9            |
| `CT-90`  | **危险能力闸门在运行期、且在发起调用之前**：未置 `allow_dangerous` 时节点失败 `30016`（HTTP 403），**一次 HTTP 都不发**；但**必须**落一条调用记录（`result = 'rejected'`、`call_kind = 'orchestration'`）——否则这次治理拒绝就"消失"了（C-125）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | §6.5            |
| `CT-91`  | **审批的三态必须分清**：批准 = 成功 `{approved: true}`；**拒绝 = 成功** `{approved: false}`（路由交给下游 `condition`）；**超时 = 失败** `30017`（HTTP 504）。平台**不**代为通知、**不**默认批准（C-126）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §6.6            |
| `CT-92`  | **重试判据是白名单优先，且参数越界必须归一化**：`retry_on` 显式列出的码**优先于**错误码真源的 `retryable` 元数据；`max_attempts` / `backoff_ms` / `backoff_multiplier` / `max_backoff_ms` 越界一律**收敛**到区间内，**不得**让 worker 崩                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §6.4            |
| `CT-93`  | **编排的执行模型必须能被 Temporal 打成包**：Temporal 不是 `require` 工作流文件，而是 webpack 打成一个包再放进 V8 沙箱——`node:fs` / `pg` / `axios` 一个都不许进。所以"工作流代码是纯的"**不能靠嘴说**，必须真能被 `bundleWorkflowCode` 打成包（ES-93 / C-127）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | §6.8            |
| `CT-94`  | **`schema_version` ↔ workflow type 的对应由启动期守卫把守**：少一个实现、多一个实现、workflow type 拼错、入口模块导出名与注册表对不上，都必须在**启动时**炸出来——ADR-0017 决策 1 第 4 条不能靠"人记得"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | §6.8            |
| `CT-95`  | **编排端点的 `409` 必须在 OpenAPI 声明**：`create` / `update` / `run` 都会返回 `10005 CONFLICT`（409），契约里**不声明**就是客户端看不见；`410` **只归** `20004 CREDENTIAL_EXPIRED`，编排侧**不出现** `410`（C-100 / C-122）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §6.9            |
| `CT-96`  | **编排的写入体没有 `description`**：说明文字写在 **DSL 自己的** `description` 里（随 `dsl` 落库）；顶层 `description` **无存储落点**，接口层拒收 → `10001` + `details.field = 'description'`（C-123）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | §6.9            |
| `CT-97`  | **表达式方言是闭集子集**：字面量 / 引用（`inputs.*`、`variables.*`、`nodes.*`、`result.*`）/ 比较 / 逻辑与括号，**没有**函数调用、算术、字符串拼接、正则；静态检查只做**结构级**（定界符配平、引号闭合、jsonpath 根为 `$`），完整语法由**运行期**解析——平台**不引入** jq / jsonpath 解析器依赖（C-121 / C-128）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §6.2 / §6.7     |
| `CT-98`  | **Activity 返回值里的可选字段缺省时整个键不能出现**：Activity 的返回值会进 Temporal 的**事件历史**，装配层用 `...(x === undefined ? {} : {x})` 展开而不是显式塞 `undefined`；子编排的 DSL 快照判"坏形状"用 `in` 而不是 `??`（`??` 会把显式的 `null` 当成"没给"而落回默认值）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | §6.10           |
| `CT-99`  | **表达式方言的两套「取不到」口径不能混**：jsonpath 取不到是 `undefined`，jq 取不到是 `null`；调用方要用 `=== null` 判 jq 的缺失、用 `=== undefined` 判 jsonpath 的缺失，否则会把「字段存在但值是 null」误判成「字段不存在」                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §6.10.4         |
| `CT-100` | **告警引擎的失败必须零副作用**：查询抛错 / 目标 ID 校验失败 / 落库失败时，本轮**不得**留下任何痕迹——不建实例、不改实例、不加去抖计数、不写审计、不写 outbox、不发通知。判据不是"没报错"，而是**落库的那一次调用里没有第二次写**（ADR-0018 决策 12 / R-46）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | §11.19          |
| `CT-101` | **通知只投递给规则点名的渠道**：`alert_rules.channels` 是规则的唯一投递清单，平台**不得**顺手把别的渠道也敲一遍；`notify_state` 的键集合 = **实际尝试过**的渠道，不是平台配置里的渠道全集（R-32）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | §11.19          |
| `CT-102` | **引擎只写 outbox，绝不直发 broker**：状态迁移写 `audit_events`（`alert.trigger` / `alert.resolve`），事件写 `event_outbox`（`alert.triggered` / `alert.resolved`）；去重键 = `event_type` + `aggregate_type` + `aggregate_id` + 告警实例 ID + 目标状态（ADR-0010 决策 3 / ES-74）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | §11.19          |
| `CT-103` | **跨租户枚举是只读且不设租户上下文**：枚举 `tenants` 的那次事务**不得**执行 `set_config('app.tenant_id', …)`——否则"枚举恒空"会被误读成"平台没有租户"；逐租户评估的每次事务**必须**设（R-44 / ES-63）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §11.19          |
| `CT-104` | **去抖计数与状态迁移在同一事务里更新**：`alert_rules.strike_count` / `recovery_count` 与实例状态迁移同事务落库——只写计数不写实例会让下一轮找不到实例，只写实例不写计数会让去抖在重启后从头开始；平台**不另建**计数表（ADR-0018 决策 8）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | §11.19          |
| `CT-105` | **保留期天数只来自配置表**：六个键不得出现在代码里；缺项 / 非整数 / 小于 1 天 → **报错并让整轮失败**，绝不退回内置默认值                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §11.20          |
| `CT-106` | **每条清理 SQL 都带显式 `tenant_id` 与显式时间谓词**：不允许依赖 RLS 兜底（ES-54 / ES-56）；存在性谓词的目标显式声明"没有时间截止线"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §11.20          |
| `CT-107` | **分批删除用子查询 `LIMIT`**：PostgreSQL 的 `DELETE` **不支持** `LIMIT`，必须写成 `DELETE ... WHERE id IN (SELECT ... LIMIT $n)`，且**每批一个事务**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §11.20          |
| `CT-108` | **逐（租户, 表）写审计，零行也写**：动作 `system.retention.cleanup` 的 `detail` **只**含 `table` 与 `deleted` 两个键；删了 0 行也要写（`deleted = 0`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | §11.20          |
| `CT-109` | **失败按（租户, 表）隔离**：一张表清理失败只影响这一个（租户, 表），其它照常；汇总里记下失败项；运行器为**每个**失败项写一条告警，且**退出码为 `1`**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | §11.20          |
| `CT-110` | **受理与执行锁同一个部署**：执行时按 `tasks.deployment_id` 反查路由，**不重走灰度**；部署已下线 / 删除时按"部署不存在"（`20011`）失败，**不重新选路**（C-109）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | §11.21          |
| `CT-111` | **水位计的键两侧逐字一致**：受理侧加与执行侧减必须是**同一个** Redis 键（`tenant:{tenant_id}:project:{project_id}:inflight_tasks`）+ `RATE_LIMIT_REDIS_KEY_PREFIX`——键不一致则在途任务数只增不减（RQ-19）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | §11.21          |
| `CT-112` | **`worker-task` 没有 HTTP 表面**：根模块**不注册任何 controller**；轮询周期**只**来自 `PLATFORM_TASK_POLL_INTERVAL_SEC`（秒 → 毫秒）；`PLATFORM_TASK_POLLER_ENABLED` **管不到它**（那个开关只决定 api 进程内要不要轮询）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §11.21          |
| `CT-113` | **垂直切片的端口用结构化类型满足，零包间依赖**：`TaskInvocationGateway` 由 `AgentInvocationService.invokeLocked()` 结构化满足、`TaskGaugeCounter` 由 `RedisInvocationCounter.decrementGauge(scope)` 结构化满足；`packages/task-runtime` **不得** import `packages/agent-runtime`（ES-14 / ES-95）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | §11.21          |
| `CT-114` | **内部 RPC 的请求体必带 `scope`**：租户 / 项目 / 环境 / 智能体身份五项缺一即 `10001`，`details` 只回显**字段路径**；宿主**不查库**、**不反查租户**、**不猜**——猜出来的租户比没有租户更危险（ADR-0019 §五）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | §11.22          |
| `CT-115` | **生效超时只算一次**：平台侧算出的生效超时写进内部 RPC 的 `options.timeout_ms`，宿主**直接采用**、**不再**与 `runtime.timeout_ms` 取 min；缺失时才回退到 `runtime.timeout_ms`（ADR-0019 §七）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | §11.22          |
| `CT-116` | **内部 RPC 的端点不进对外 OpenAPI**：它**只经内部令牌可达**；「没带令牌」与「令牌不匹配」对外**同口径**（`401` + `40002`），不泄露"令牌存不存在"（C-59）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | §11.22          |
| `CT-117` | **凭证明文不回显**：宿主的入参校验错误只回显**字段路径**，不回显**收到的值**；凭证明文**不进**响应体、`details` 与日志（ES-61）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §11.22          |
| `CT-118` | **能力开关关闭是"正常停用"不是"故障"**：调用一律 `20015`，而 `/healthz` 仍 `200`、`/readyz` `503`——把主动关停报成不健康，会让运维把一次开关操作当成事故处理（ADR-0019 §四）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §11.22          |
| `CT-119` | **租户作用域端点的授权与自举**：落在集合根的 A 类端点（`createProject` / `listProjects`）的 `ctx.project_id` **恒为空串** `""`，角色取**本租户下全部项目的成员行角色并集**（RP-15）；本租户**尚无任何项目**时 `project:create` 与 `project:read` **不要求角色**——创建者自动成为首个项目的 `project_owner`，列表返回**空数组而不是 403**；一旦租户有了项目就**立刻**回到常规 RBAC 判定                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | §11.23          |
| `CT-120` | **项目至少留一个 owner**：降级或移除**最后一个** `project_owner` 必须 `10005 CONFLICT`；`member:write` **绝对不能**授予 `project_owner`——哪怕操作者自己就是 owner，owner 只能经平台运营通道产生                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §11.23          |
| `CT-121` | **删环境先数引用再删**：`environments` **没有** `deleted_at`，三张引用表的外键**都没有** `ON DELETE`——删除前**必须先数引用**，四类引用任一存在即 `20012` 并带 `current_state` / `attempted_action` / `allowed_actions`；无引用才物理删除，`detail.cascade` **恒为 0**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | §11.23          |
| `CT-122` | **项目删除是软删除且不级联**：`projects` 有 `deleted_at`，删除只置软删位；环境 / 成员 / 部署各自是独立实体，**不随项目连带删除**，因此 `project.delete` 的 `detail.cascade` **恒为 0**——写出来是为了让审计检索能一眼看出"没有连带影响"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | §11.23          |
| `CT-123` | **仓储层的 SQL 纪律**：项目 / 环境 / 成员三个仓储的每一条语句都必须在**带 `tenant_id` 条件**的**显式列清单**下书写——**不写** `SELECT *`（ES-54）、跨表 JOIN **必须**带 `tenant_id`（ES-56）、占位符与参数**一一对应**（`$1..$n` 连续不跳号）；唯一键冲突（`23505`）翻译成 `10005 CONFLICT`、读不回结果翻译成 `50001`；软删除与物理删除**分开写**（`projects` 走 `status = 'deleted'` + `deleted_at = now()`，`environments` 走 `DELETE FROM`）；开荒**一个事务四张表**；每个仓储的所有语句都在**设了 `app.tenant_id` 的事务**里执行且连接**归还**                                                                                                                                                                                                                                                                                                                                                       | §11.23          |
| `CT-124` | **调试端点的环境闸门与调用族审计**：闸门落在**选路之后、调用之前**——被拒的调试**不**消耗 D2 额度、**不**发出向请求、**不**落 `call_records`、**不**写审计；选路失败时**优先**返回选路错误码（`40005` 不得抢先），`details.environment` **必填**且取**环境名**；调试**不接受** `Idempotency-Key`、**不接受** `options.async=true`；调用族的审计与 `call_records` **同事务**（A-41），动作名由 `call_kind` **映射**得到、`detail` 按 A-15 四键白名单裁剪（C-141 / AI-26 ~ AI-28 / RP-16）                                                                                                                                                                                                                                                                                                                                                                                                                 | §11.24          |
| `CT-125` | **拓扑与概览的口径不得各写各的**：拓扑的两类依赖必须落在**不同的**边类型上（`business_dep` → `depends_on`、`runtime_dep` → `invokes`），**不得**互相覆盖或合并；依赖边落在**智能体层**、能力名写进 `label`；`environment` 只收窄**部署维度**、**不裁**依赖边；`node_type` 必须**连带**去掉端点已消失的边；拓扑项目不存在 → `10004`（**不**返回空图）；概览窗口是 **UTC 自然日**、`success_rate` 是**百分数**且没有调用时**不返回**该字段（**不是 0**）、三个调用类指标**排除** `call_kind='debug'`；在线 / 离线**按智能体**计数与 `agent_count` **同底**；九张卡在**同一个事务**里读出；概览**没有查询参数**                                                                                                                                                                                                                                                                                            | §11.25          |
| `CT-126` | **配置视图必须有唯一的锚，写入不得静默覆盖**：① 锚点：可选 `deployment_id`；缺省时可见部署 **0 条** → `scope="agent"`、**1 条** → 用它、**≥ 2 条** → `10001` + `details.field="deployment_id"`，**不得**"随便挑一条"（C-144 / AI-32 / SC-32）；② 视图口径：`scope` 闭集只有 **`agent` / `deployment`**；`version` 是各参与行 `version` 之和；`updated_at` 在**没有任何配置行时缺席**（不是空串、不是当前时间）（SC-33）；③ 写入是**部分覆盖**（没出现的键不动、显式 `null` 删除），`items` 至少一个键，顶层不接受未知字段（SC-35）；④ `If-Match` 不匹配 → **409** 且**零写入**（配置 / 审计 / 事件都不落）（SC-36）；⑤ 配置 + 审计 `config.update` + 发件箱 `config.updated` **同事务**，审计详情**只有键名**没有值（SC-37 / A-39）                                                                                                                                                                     | §11.26          |
| `CT-127` | **实时事件的闭集、幂等与范围口径**：① 事件类型闭集**恰好 19 种**，与 `openapi.yaml` 的枚举**逐字且逐序**一致（A-33），非法值在接口层与用例层**各拦一道**；② 幂等键是四段格式 `<事件类型>:<聚合类型>:<聚合 id>:rep:<指纹>`（A-27），指纹**只覆盖客户端提交的字段**，命中 → `accepted=false` 且**不写第二条审计行**（A-28）；③ 事件写与审计写**同事务**（A-03），审计详情**不落载荷**（A-16）；④ 项目范围是**两支**（AI-36），游标翻页用**行式比较**而非偏移量；⑤ 判定顺序固定：**非法游标 `10001` → D1 QPS `10006` → D3 并发 `40007`**，前两者**不占**并发额度；⑥ 帧格式是 `id:` + `data:`（**没有** `event:` 字段），心跳是 `: ping`，投递语义是 **at-least-once**（A-24 / A-26）                                                                                                                                                                                                                       | §11.27          |
| `CT-128` | **审计动作闭集、detail 键闭集与"没发生就不留痕"**：① 写出去的 `action` 必须逐字取自 [审计事件 §5](../../platform/audit-events.md) 的闭集（**51** 个动作），`resource_type` 必须落在 §4 的闭集内（**19** 个取值，含 `system`）——**不得**在代码里临时拼接动作名（A-12 / A-43）；② `detail` 的键集合是**闭的**：**不多不少**，**取不到的值写 `null`，不省略键**（A-42）；③ 审计与业务写**同事务**（A-03），审计写失败 → 业务写一起回滚，拒绝路径上的写失败**不回吞**；④ **没发生的事不留痕**：解封失败 / 托管形态的凭证不写 `credential.used`，乐观锁未命中不写 `task.cancel`，编排不存在不写 `orchestration.validate`；⑤ 明文密钥 / `secret_ref` / `ciphertext` **绝不进** detail，只有 `key_prefix` 被放行（A-14 / A-16 / A-39）；⑥ 落地状态**由机检给出**——`tools/contract-check/check_audit_coverage.py`（AC-1 ~ AC-8）逐行对账 §5 与后端源码的审计写入位，「是否已落地」列**不得**与代码漂移（C-146） | §11.28          |
| `CT-129` | **告警链路的实栈端到端闭环与两段时延**：① M3-6 的告警链路判据必须由**实栈**验证（真指标后端 + 真采集 + 真数据库 + **真实的 `apps/worker-alert` 子进程**），夹具走**真实写入路径**，**不得**直接写 Prometheus 或直接 INSERT `alerts`；② 时延**必须拆成两段**分别实测——**端到端发现时延**（指标越限 → 实例落库）的判据是 `≤ N × 周期`（结构界），**触发后链路时延**（决策 → 落库 + 通知发出）的判据是 **< 60s**，两段都**必须实测**，结构界**不得**当作实测值引用（C-148）；③ 引擎连的必须是**应用角色**（`NOSUPERUSER NOBYPASSRLS`），让 RLS **真的**起作用；④ 去抖静默期**必须**被断言到（首轮命中只加计数、不建实例）；⑤ **查询失败 ≠ 条件不满足**：查询抛错时本轮**零提交**且失败被**隔离到规则级**、引擎**不退出**（R-46）；⑥ 通知的"发出"以**对端真的收到**为准（R-38）；⑦ 幂等键、去重分隔符等**平台常量**在自检里必须**引用**而非**抄写**                                                         | §11.29          |

---

## 16. 自检清单

新增或修改任一契约真源时，逐条确认：

- [ ] `python docs/contracts/verify-contracts.py --samples` 输出 **共 10 项，失败 0 项**
- [ ] `python docs/contracts/sync-openapi-schemas.py --check` 输出 `OK`，退出码 0
- [ ] `python -m openapi_spec_validator docs/contracts/openapi.yaml` 输出 `OK`，退出码 0
- [ ] 新增/修改的 operation 已同时出现在 `openapi.yaml`、`api-index.md` §4、`roles-permissions.md` §3（顺序：openapi → index → roles），且 `operationId` 全局唯一、与权限矩阵行一一对应
- [ ] 新增错误码已按"① 登记 → ② 引用 → ③ 登记规则"走完三步，`const` 全表唯一，引用写成"数字 + 常量名"且数字与 `error-codes.yaml` 的 `code` 逐字一致
- [ ] `details` 的字段全部登记在该码的 `fields` 中，`required` 字段齐备
- [ ] 新增的反例样例命名为 `invalid-<场景>-<码>.json`，码为纯数字且等于实际预期码；平台规则样例放在 `invalid-platform-rules/` 且被某条 `x-platform-rule` 引用
- [ ] 编排新规则已登记进 `orchestration.schema.json` 的 `x-platform-rules`，错误码用 `20001`
- [ ] 本次涉及的用例编号未被改名 / 改号；新编号在 §13.2 的编号表中登记
- [ ] 版本生命周期的自动迁移在**读取路径**上求值并落库（CT-33）；LF-09 的阻塞审计按去重键只记一次
- [ ] 版本 / 部署响应体中未定义的字段**整个不出现**（CT-34）；`PATCH` 的"未提供"与"清除"可区分
- [ ] 灰度权重经 `updateDeployment` 调整并落 `deployment.update` 审计；越界报错而不是截断（CT-35）
- [ ] 期望态迁移端点路径带 `deployment_id`，权限点为 `agent:enable` / `agent:disable`；乐观锁冲突时重读报错而非覆盖；目标态幂等命中**不写审计**（CT-36）
- [ ] 期望态迁移的仓储 SQL 已在**真实 PostgreSQL 16** 上跑过一次（L-9 联调），且联调连接用的是应用角色而非超级用户（CT-37）
- [ ] 契约测试夹具直接读取 `docs/contracts/samples/`，未复制样例；Adapter 用例 native / adapted 各写一套
- [ ] 心跳 / 状态上报用例**只写证据**、不改 `agent_instances.health_status`（CT-49）
- [ ] 人工下线走 `manually_offlined` **状态位**，`offlineAgent` / `onlineAgent` 不写证据行（CT-50）
- [ ] 无 `project_id` 的端点上 `ctx.project_id` 恒为空串且 fail-closed（CT-51）；新鲜度按 `created_at` 判定（CT-52）
- [ ] 裁决器与状态机 §4.3 伪代码逐条对应，规则 -1 排在最前（CT-53）
- [ ] 探测不升级已自报 `degraded` / `unhealthy` 的实例、阈值前不翻转任何状态、不把 `unknown` 拉成 `healthy`（CT-54）
- [ ] 期望态 `disabled` / `deleted` 时观测态冻结在 `unknown`（规则 -2）：优先于人工下线标记，也不看任何证据（CT-55）
- [ ] 文档相对链接全部可解析（§12 脚本断链数 == 0），未引入旧路径字面量（命中数 == 0）
- [ ] 冲突台账新增行有唯一编号，落点文件存在（§12 脚本缺失数 == 0）
- [ ] 契约门禁在 CI 中**没有** `continue-on-error` / `allow_failure`
- [ ] 运行期切片的改动已在**真实 PostgreSQL 16** 上跑过一次（L-18 联调），联调连接用的是**应用角色**而非超级用户（CT-65）
- [ ] 每条 SQL 的**占位符数 === 参数数**（`INSERT` 还必须 === 列数）；`FakePool` 的通用守卫对**所有**被单测覆盖的仓储生效（CT-66）
- [ ] 新增的运行期用例编号已登记进 §13.2 的编号表，且**未**与既有系列重号
- [ ] 指标名只接受目录闭集内的取值，近似名（`agent_call_total_v2`）被拒且**未**做大小写归一 / 前缀匹配（CT-79）
- [ ] 指标查询的租户过滤是**两段**的：PromQL 里强制注入三元组 **且** 结果侧再剔一次；调用方自带 `tenant_id` 被拒（CT-80）
- [ ] 指标出参的 `labels` 是**闭集**，`__name__` / `job` / `instance` 已被剔除（CT-81）
- [ ] 直方图类指标对外取 p99，不返回带 `le` 的原始桶（CT-82）
- [ ] 指标读侧已在**真指标后端**上断言，且"看不见"是两段式断言（先证明序列在后端里，再证明平台没返回）（CT-83）
- [ ] 日志的过滤条件走 LogQL **管道**语法，未把结构化元数据写进 `{…}` 选择器（CT-84）
- [ ] 日志的租户隔离是**两段**的：选择器强制注入三元组 **且** 结果侧再剔一次；缺标签的条目也被丢弃；调用方自带 `tenant_id` 被拒（CT-85）
- [ ] 日志级别取自 `agentvisor.level`，**未**使用 Loki 的 `detected_level`（CT-86）
- [ ] offset 分页按 `page × page_size + 1` 取回 → 时间**全局**倒序 + 确定性 tiebreak → 按 offset 切窗；翻页深度上限已在文档里写明（CT-87）
- [ ] 日志正文与结构化元数据在**出参前**已脱敏；`secret_ref` 只保留 `scope` + `id`（CT-88）
- [ ] 新增的日志读侧脚本已登记进 [文档索引 §4.2](../../README.md#42-脚本清单)
- [ ] 调试端点的环境闸门落在**选路之后、调用之前**，被拒的调试**零副作用**（CT-124）
- [ ] 调用族的审计与 `call_records` **同事务**，动作名由 `call_kind` 映射、`detail` 按 A-15 四键裁剪（CT-124 / A-41）
- [ ] 配置视图的锚点唯一：多部署时 `10001` + `details.field="deployment_id"`，不"挑一条"（CT-126 / C-144）
- [ ] 配置写入是**部分覆盖**，显式 `null` 删除键，空 `items` 被拒（CT-126 / SC-35）
- [ ] `If-Match` 不匹配 → 409 且**零写入**；配置 + 审计 + 事件**同事务**（CT-126 / SC-36 / SC-37）
- [ ] 事件类型闭集**恰好 19 种**且与 `openapi.yaml` 的枚举**逐字且逐序**一致；接口层与用例层**各拦一道**（CT-127 / A-33）
- [ ] 幂等键是四段格式、指纹**只覆盖客户端提交的字段**；命中 → `accepted=false` 且**不写第二条审计行**（CT-127 / A-27 / A-28）
- [ ] 项目事件流的项目范围是**两支**（本项目 + 部署在本项目的智能体），游标翻页用**行式比较**（CT-127 / AI-36）
- [ ] 事件流的判定顺序是「非法游标 → D1 QPS → D3 并发」，前两者**不占**并发额度，D3 超限时**立刻归还**额度；水位线取**数据库时钟**减安全余量（CT-127）
- [ ] SSE 帧是 `id:` + `data:`（**无** `event:`），`data` 里是**裸事件**；心跳是 `: ping`；客户端按 `event_id` 去重（CT-127 / A-24）
- [ ] 写出去的 `action` 逐字取自 [审计事件 §5](../../platform/audit-events.md) 的闭集，`resource_type` 落在 §4 闭集内；**不得**在代码里临时拼接动作名（CT-128 / A-12 / A-43）
- [ ] `detail` 的键集合**不多不少**，取不到的值写 `null` 而**不省略键**（CT-128 / A-42）
- [ ] 审计与业务写**同事务**；拒绝路径上的审计写失败**不回吞**（CT-128 / A-03）
- [ ] **没发生的事不留痕**：解封失败不写 `credential.used`、乐观锁未命中不写 `task.cancel` / `task.finish`、编排不存在不写 `orchestration.validate`（CT-128）
- [ ] 明文密钥 / `secret_ref` / `ciphertext` **绝不进** detail，只有 `key_prefix` 被放行（CT-128 / A-14 / A-16 / A-39）
- [ ] §5 的「是否已落地」列与后端源码**一致**——`python tools/contract-check/check_audit_coverage.py` 输出 `结论：PASS`（CT-128 / C-146 / AC-1~AC-8）
- [ ] 新增的用例系列已登记进 §13.2 编号表，编号**未**与既有系列重号
- [ ] 告警链路的闭环已在**实栈**验证：真指标后端 + 真采集 + 真数据库 + **真实的 `apps/worker-alert` 子进程**；夹具走**真实写入路径**，**未**直接写 Prometheus 或直接 INSERT `alerts`（CT-129）
- [ ] 告警时延**拆成两段**分别实测：**端到端发现时延** ≤ `N × 周期`（结构界）、**触发后链路时延** < 60s；结构界**不得**当作实测值引用（CT-129 / C-148）
- [ ] 去抖静默期被断言到：首轮命中**只加计数**、**不建实例**（CT-129）
- [ ] 查询失败时本轮**零提交**（计数不动、实例数不变），失败被**隔离到规则级**且引擎**不退出**（CT-129 / R-46）
- [ ] 通知的"发出"以**对端真的收到**为准，不以"调用了投递函数"为准（CT-129 / R-38）
- [ ] 幂等键、去重分隔符等**平台常量**在自检里是**引用**而非**抄写**（CT-129）
- [ ] 「网关入站 → 转发出去」的差值**算得出来**：起点在中间件、终点在**转发之前**（CT-131 / M2-2）
- [ ] 入站时刻经 `RequestContext` **透传**到接口层，最终以 `X-Platform-Route-Overhead-Ms` 交出（CT-131 / C-152）
- [ ] **未测量 ≠ 0**：没有入站时刻的入口**一律不产出**这个数字；异步受理 / 幂等重放 / 流式端点**一律不带**这个头（CT-131）
- [ ] 幂等快照**只存业务结果**，测量值不进快照；**载体存在 ≠ 指标已验收**——M2-2 记 ⚠️ 部分，**不得**记达标（CT-131）

---

## 17. 相关文档

- [CI/CD 流水线](../ci-cd.md) —— 契约门禁所在的 Stage 4、阻塞级别与流水线阶段定义
- [工程规范](../engineering-standards.md) —— Monorepo 目录结构、覆盖率门槛与静态门禁
- [里程碑](../../roadmap/milestones.md) —— M0-1 ~ M5-10 硬指标与本文用例编号的对应
- [错误码真源](../../contracts/error-codes.yaml) —— `code` / `http` / `const` / `details` 的唯一定义处
- [错误码契约](../../contracts/error-codes.md) —— 分区、命名规则、`retryable` / `fatal` 语义与新增流程
- [OpenAPI 契约](../../contracts/openapi.yaml) —— 49 路径 / 65 operation / 54 schema
- [API 索引](../../contracts/api-index.md) —— 端点清单、5 类认证主体、幂等、分页、限流
- [统一响应包络](../../contracts/response-envelope.md) · [响应包络 Schema](../../contracts/response-envelope.schema.json) —— 恒定 6 字段与失败形态
- [Manifest 契约](../../contracts/agent-manifest.md) · [Manifest Schema](../../contracts/agent-manifest.schema.json) · [样例语料](../../contracts/samples/README.md) —— 字段语义、R-01 ~ R-12、正反例语料
- [编排 DSL 契约](../../contracts/orchestration.md) · [编排 Schema](../../contracts/orchestration.schema.json) —— O-01 ~ O-07 图规则与结构真源
- [流式与异步](../../contracts/stream-async.md) —— SSE 事件序列、`seq` 规则、任务状态机、结果外置
- [Adapter 接入契约](../../contracts/adapter-contract.md) —— 双 `contract_mode` 行为差异与错误翻译表
- [角色与权限](../../security/roles-permissions.md) —— 65 行权限矩阵与 RBAC 求值算法
- [认证与安全](../../security/auth-security.md) · [限流与配额](../../security/rate-quota.md) —— 5 类认证主体、凭据生命周期、`10006` / `40007` 边界
- [冲突裁决台账](../../conflict-ledger.md) —— C-01 ~ C-152 裁决与落点
- [审计与平台事件](../../platform/audit-events.md) —— A-01 ~ A-41 事件 / 审计的闭集、事务与幂等口径
- [术语表](../../glossary.md) · [数据库 DDL](../../data/database-ddl.sql) —— ID 前缀与 `hit_weight` / `agent_dependencies.kind` 等列真源
- [契约一致性校验器](../../contracts/verify-contracts.py) · [Schema 同步脚本](../../contracts/sync-openapi-schemas.py) —— V1 ~ V8 的实现与真源 → 镜像同步环节
