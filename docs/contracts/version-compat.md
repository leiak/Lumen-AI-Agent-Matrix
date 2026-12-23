# 版本与兼容性契约

> Manifest 规范版本、API 版本、版本状态机与破坏性变更的判定规则。

**真源状态**：本文档是版本语义与兼容矩阵的**唯一真源**；
具体字段取值以 `agent-manifest.schema.json` 为准。

## 相关

- [Manifest 契约](./agent-manifest.md) —— `schema_version` / `agent.version` 字段语义
- [错误码](./error-codes.md) —— 版本相关错误码
- [状态机](../domain/state-machines.md) —— `agent_versions.status` 状态机
- [冲突台账](../conflict-ledger.md) —— C-02 / C-16 / C-28 / C-116 裁决
- [编排 DSL 契约](./orchestration.md) —— 编排 DSL 的结构与语义真源
- [ADR-0017 编排 DSL 版本演进与 Temporal workflow 版本固定](../adr/0017-orchestration-dsl-version-and-workflow-pinning.md) —— §12 的决策来源

---

## 1. 四套版本号：互不替代

平台上同时存在**四套彼此独立**的版本号：描述对象不同、递增主体不同、兼容性后果也不同，**四者不可互相推断**。

| 版本号                                 | 载体                        | 取值空间                                   | 谁递增               | 递增意味着什么                    | 破坏性后果                                                                  |
| -------------------------------------- | --------------------------- | ------------------------------------------ | -------------------- | --------------------------------- | --------------------------------------------------------------------------- |
| Manifest 规范版本 `schema_version`     | Manifest 顶层字段           | 枚举 `"1.0"` / `"1.1"`                     | 平台（契约层）       | 平台的 Manifest 校验 profile 换代 | 提交不在支持集合内的值 → `20016 MANIFEST_VERSION_UNSUPPORTED`               |
| 智能体版本 `agent.version`             | Manifest 内 `agent.version` | SemVer `^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$` | 智能体作者（业务侧） | 该智能体的**能力契约快照**换代    | MAJOR 变更属破坏性，必须 `allow_breaking=true`                              |
| API 路径版本 `/v1`                     | URL 路径前缀                | 固定 `v1`（未来 `v2`）                     | 平台（接口层）       | 平台 HTTP 接口的世代换代          | 破坏性变更只能在 `/v2` 引入，`/v1` 必须保持向后兼容                         |
| 编排 DSL 规范版本 `dsl.schema_version` | 编排 DSL 顶层字段           | 枚举 `"1.0"`（可扩展，见 §12）             | 平台（契约层）       | 平台的编排 DSL 校验 profile 换代  | 不在支持集合内 → `10001 INVALID_PARAM`；且**已保存的 DSL 不可修改**（O-07） |

**不可互相推断的三条禁令**：

1. `agent.version` 的 MAJOR 递增**不要求**平台提供 `/v2`；接口形状不变时，`/v1` 完全可以承载一个 MAJOR 升级过的智能体版本。
2. `schema_version` 升级**不要求** `agent.version` 递增；同一个 `agent.version` 也可以用新的 `schema_version` 重新注册（注意 §10 的 `manifest_hash` 冲突判定）。
3. `/v1` → `/v2` **不改变**任何智能体的 `agent.version`，也不改变 `schema_version`；它只描述平台自身 HTTP 契约的世代。
4. 编排 DSL 的 `dsl.schema_version` 与 Manifest 的 `schema_version` **同名不同域**——取值空间、递增主体、兼容性后果都不同，**不可互相推断**；它也**不改变** `orchestrations.version`（作者递增的业务版本）。三者的关系见 §12。

**`AgentSummary.latest_version` 的口径**：该字段是**智能体版本号字符串**（如 `1.2.0`），按注册时间序取最近一次注册成功的版本。它既不是 API 版本，也不是 `schema_version`，且与"当前推荐版本"不完全等价——推荐版本以 `agent_versions.status='active'` 为准。

**裁决溯源**：C-02（`20002` 语义收敛为版本冲突）、C-16（幂等按 `manifest_hash` 裁决）、C-28（`schema_version` 升 1.1，同时支持 1.0）、C-06（`agent.name` 租户级唯一）。

---

## 2. Manifest `schema_version` 1.0 与 1.1

平台**同时支持** `1.0` 与 `1.1`（见 `agent-manifest.schema.json` 中 `schema_version` 的枚举）。提交 `1.0` 时平台按 **1.0 语义**校验，**不做任何字段补全**：不注入 `runtime.contract_mode`、不补写 `auth.secret_ref`、不把缺失的 `dependencies[]` / `resources.capability_max_concurrency` 填成空对象。存储的 Manifest 保持提交原文，`manifest_hash` 也基于**提交原文**计算（§10）。

### 2.1 差异对照表

| 维度                                        | `schema_version: "1.0"`                                                                    | `schema_version: "1.1"`                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `runtime.contract_mode`                     | **不使用该字段**；语义上恒为 **native**（智能体原生实现平台契约）                          | 必填，枚举 `native` / `adapted`；`adapted` 时必须声明 `runtime.adapter`（R-06）                       |
| `auth.secret_ref`                           | **不使用 `secret_ref`**；`auth` 只表达出向认证的"类型 + 承载方式"（**承载式**，见 §2.1.1） | 必填（`api_key` / `oauth2` / `mtls` 三分支均要求），格式 `secret://<scope>/<id>/<name>`（**引用式**） |
| `dependencies[]`                            | **不存在该字段**                                                                           | 可选数组，声明业务依赖（拓扑 `depends_on` / `business_dep` 边）                                       |
| `resources.capability_max_concurrency`      | **不存在该字段**                                                                           | 可选对象，能力级并发上限覆盖，键为能力名                                                              |
| `supports_stream` / `supports_async` 的上界 | 由 `runtime.streaming` / `runtime.async_task` 单独决定                                     | **能力级为准，runtime 级为能力上界**（C-28 裁决，见 R-04 / R-05）                                     |
| 未知字段处理                                | 严格（`additionalProperties: false`），出现 1.1 专有字段按未知字段处理                     | 严格，出现未来版本专有字段同样按未知字段处理                                                          |

> **1.0 的 `auth` 语义**：1.0 提交方以 `auth.type` + `auth.header` / `auth.token_url` 等字段表达认证意图，**不引用平台密钥服务**，因此**不具备** `secret://` 引用能力，无法参与密钥轮换的自动编排——这正是 1.1 引入 `secret_ref` 的动因之一。

### 2.1.1 出向凭证的解析规则（两种形态的落地点）

Manifest 版本决定 `auth` 的形态，形态决定**平台去哪把密钥取出来**：

| 形态              | 触发条件                      | 平台的解析动作                                                                                              | 解析不到时                             |
| ----------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| **承载式**（1.0） | Manifest 无 `auth.secret_ref` | 取**该智能体名下最新一条 `active` 出向凭证**（按 `auth.type` 过滤类型），用它的密文解密后注入 `auth.header` | `20003 CREDENTIAL_INVALID`（HTTP 401） |
| **引用式**（1.1） | Manifest 有 `auth.secret_ref` | 按引用**精确解析**（租户 + 智能体 + 引用 + 类型四重匹配），同样解密后注入                                   | `20003 CREDENTIAL_INVALID`（HTTP 401） |

两条路径共用同一个解析器（`PostgresOutboundCredentialResolver`），
区别只在于"匹配条件里的引用段是否参与筛选"：

- 承载式：引用段传 `NULL` ⇒ 命中该智能体该类型的**最新 active** 凭证；
- 引用式：引用段传具体值 ⇒ 只命中该引用。

> **为什么承载式不是"随便挑一把"**：解析器的 SQL 仍带 `tenant_id` + `agent_id` 约束，
> 只会取到**本租户本智能体**的凭证，不会跨租户、也不会取到别的智能体的密钥。
> 多条 `active` 凭证并存时取最新一条——轮换窗口内新旧两条同时 `active`
> （ADR-0006 §29 的双活约定）时，请求可能落到其中任一把，
> 因此**轮换期间必须容忍两种密钥都被接受**。

> **`auth.type = none` 例外**：不解析任何凭证，直接发起无认证调用。

### 2.2 迁移示例：`1.0` → `1.1`

迁移前（`"1.0"`，无 `contract_mode`、无 `secret_ref`、无 `dependencies[]`、无 `capability_max_concurrency`）：

```json
{
  "schema_version": "1.0",
  "agent": {
    "name": "contract-reviewer",
    "display_name": "Contract Reviewer",
    "type": "workflow_agent",
    "version": "1.2.0",
    "description": "Review contract clauses"
  },
  "auth": { "type": "api_key", "header": "X-Api-Key" },
  "runtime": {
    "protocol": "https",
    "base_url": "https://reviewer.example.com",
    "invoke_path": "/v1/review",
    "health_path": "/healthz",
    "streaming": false,
    "async_task": false,
    "timeout_ms": 30000
  }
}
```

迁移后（`"1.1"`，新增字段已标出）：

```json
{
  "schema_version": "1.1",
  "agent": {
    "name": "contract-reviewer",
    "display_name": "Contract Reviewer",
    "type": "workflow_agent",
    "version": "1.2.0",
    "description": "Review contract clauses"
  },
  "auth": {
    "type": "api_key",
    "header": "X-Api-Key",
    "secret_ref": "secret://project/prj_01HZY3K9MNPQRSTVWXYZ01234AB/openai_key"
  },
  "runtime": {
    "protocol": "https",
    "contract_mode": "native",
    "base_url": "https://reviewer.example.com",
    "invoke_path": "/v1/review",
    "health_path": "/healthz",
    "streaming": false,
    "async_task": false,
    "timeout_ms": 30000
  },
  "resources": {
    "max_concurrency": 20,
    "rate_limit_qps": 50,
    "capability_max_concurrency": { "review_contract": 5 }
  },
  "dependencies": [{ "agent_name": "clause-extractor", "capability": "extract_clauses", "optional": true }]
}
```

**迁移要点**：

| 步骤                                             | 说明                                                                                                            | 失败时错误码                                            |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 1. `schema_version` 升 `"1.1"`                   | 必须先升版本号，否则新字段按未知字段被拒                                                                        | `20001 MANIFEST_INVALID`                                |
| 2. 补 `runtime.contract_mode`                    | 原生实现填 `native`；存量系统填 `adapted` 并补 `runtime.adapter`                                                | `20001 MANIFEST_INVALID`                                |
| 3. 补 `auth.secret_ref`                          | 在平台密钥服务登记后按 `secret://<scope>/<id>/<name>` 填引用                                                    | `20001 MANIFEST_INVALID`                                |
| 4. 按需补 `dependencies[]`                       | 不得自依赖（R-09）                                                                                              | `20017`（平台校验器路径，属 Manifest 校验域其它错误码） |
| 5. 按需补 `resources.capability_max_concurrency` | 键必须是已声明的能力名                                                                                          | `20001 MANIFEST_INVALID`                                |
| 6. 决定是否递增 `agent.version`                  | 只换契约 profile、**不改能力面**时可不动；若改了 `input_schema` / `output_schema`，按 §3 判定 MAJOR/MINOR/PATCH | `20001 MANIFEST_INVALID`                                |

---

## 3. `agent.version` 的 SemVer 规则

`agent.version` 必须匹配 `^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`，即 `MAJOR.MINOR.PATCH` 三段十进制数字 + 可选一个 `-` 后缀（预发布标识）。**不含** build metadata（`+meta`），**不含** `v` 前缀（`v1.2.0` 非法）。

### 3.1 MAJOR / MINOR / PATCH 在 AgentVisor 的语义

| 段位  | 含义                   | 允许的变更                                                                                 | 破坏性 | 平台动作                             |
| ----- | ---------------------- | ------------------------------------------------------------------------------------------ | ------ | ------------------------------------ |
| MAJOR | 能力契约**不兼容**换代 | 删除字段、字段改名、类型收紧、必填项新增、语义改变                                         | **是** | 必须 `allow_breaking=true`；否则拒绝 |
| MINOR | **向后兼容**的功能扩展 | 新增可选字段、新增能力、新增枚举值（客户端须容忍未知值）、放宽约束                         | 否     | 正常注册；旧版本自动转 `deprecated`  |
| PATCH | 纯实现变更             | 只改实现逻辑、描述文案、性能、内部参数，不动 `input_schema` / `output_schema` 的可观察形状 | 否     | 正常注册                             |

**MAJOR 变更 = 破坏性**是硬规则：`agent-manifest.schema.json` 中 `agent.version` 的描述即为"MAJOR 变更必须为破坏性且需 `allow_breaking=true`"。**MINOR** 允许新增**可选**字段（下游不传也不报错）、新增能力，以及新增枚举取值（前提是客户端对未知枚举值有兜底分支）。**PATCH 只改实现**：意味着 `manifest_hash` 仍会变（Manifest 全文变了），但**破坏性检测的结论必须是"兼容"**；若 PATCH 版本被检测出破坏性差异，说明实际改动越界，应改用 MINOR / MAJOR 重新编号。

### 3.2 预发布后缀

允许 `-rc.1`、`-beta.2`、`-alpha` 形式的后缀（字符集 `[0-9A-Za-z.-]`）。

| 后缀                 | 语义                         | 平台处理                                                          |
| -------------------- | ---------------------------- | ----------------------------------------------------------------- |
| `-rc.N`              | 候选发布版，面向预发环境验证 | 与正式版同等对待：注册、校验、哈希计算规则完全一致                |
| `-beta.N` / `-alpha` | 早期验证                     | 同上；`alpha` 阶段的版本**不得**作为 `/v1` 编排节点的生产默认版本 |
| 无后缀               | 正式版                       | 同上                                                              |

**排序语义**：预发布版本视为"低于同 MAJOR/MINOR/PATCH 的正式版"，即 `1.2.0-rc.1 < 1.2.0`。平台在 `AgentSummary.latest_version` 的选取中按 **SemVer 排序 + 注册时间**综合判定，不采用字符串字典序。**关键提示**：预发布后缀**不影响** `manifest_hash` 的计算方式，也**不影响**破坏性判定规则；`1.1.0` → `1.1.0-rc.1` 是同版本号下的内容冲突，按 §10 走 `20002 AGENT_VERSION_EXISTS` 判定（若 hash 不同）。

---

## 4. API `/v1` 版本策略

| 规则                 | 内容                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 路径前缀不可变       | 已发布的 `/v1/...` 路径一经发布即不可删除、不可改名、不可改变语义                                                                    |
| 破坏性变更的引入方式 | **只能在 `/v2` 引入**；`/v1` 上的任何改动必须向后兼容（判定见 §6）                                                                   |
| 包络结构             | `/v1` 的 `Envelope` 字段集恒为 6 项（`code` / `message` / `data` / `trace_id` / `request_id` / `timestamp`），`details` 仅失败时可选 |
| 错误码映射           | `code → HTTP` 是函数（每个码唯一确定一个 HTTP 状态；同一状态可承载多个码），由 [错误码](./error-codes.md) 唯一真源锁定               |
| 并行期               | `/v2` 上线期间 `/v1` 与 `/v2` 并存；迁移期内可经网关双写 / 双读                                                                      |
| `/v1` 保留窗口       | `/v1` 至少保留 **N 个版本窗口**后才可下线（见下方建议）                                                                              |

**`/v1` 保留窗口（平台建议值，非真源）**：

> **建议**：`/v1` 在 `/v2` 发布后至少保留 **6 个月（即 2 个季度）**的兼容窗口，或至少保留 **2 个季度**的公告期，取较晚者；窗口内平台持续发布弃用公告。**该数字是平台运营建议值，不构成契约真源**；具体以每次版本发布的公告为准。

**与 Manifest 版本的关系**：`/v1` 的世代与 `schema_version` 相互独立。`schema_version` 从 `1.0` 升到 `1.1` **不要求** `/v2`；`/v2` 的引入也**不要求**任何智能体改用新的 `schema_version`。

---

## 5. 弃用窗口

`lifecycle` 是 Manifest 中的**可选**对象，其两个字段都是 `format: date` 的日期（不含时分秒）。

| 字段                        | 语义         | 到期后平台的自动动作                                                                   |
| --------------------------- | ------------ | -------------------------------------------------------------------------------------- |
| `lifecycle.deprecate_after` | 计划废弃日期 | 版本 `status` 自动转 `deprecated`：仍可调用，但响应带告警头                            |
| `lifecycle.retire_after`    | 计划下线日期 | 版本 `status` 自动转 `retired`：**拒绝调用**，返回 `20010 VERSION_RETIRED`（HTTP 409） |

**日期语义**：

- 取值是**日历日**（`YYYY-MM-DD`），按平台统一时区（UTC）判定，**当日结束时刻到期**：当日期的 `23:59:59 UTC` 之后生效。即 `deprecate_after = 2026-06-30` 的版本，在 2026-06-30 当天仍为 `active`，自 2026-07-01 起为 `deprecated`。
- `retire_after` 必须**晚于** `deprecate_after`；若 `retire_after ≤ deprecate_after`，视为**配置错误**——处置方式见下方「配置错误的处置」。
- `lifecycle` 缺省时**不产生任何自动迁移**，版本保持 `active` 直到人工操作。

**配置错误的处置（`retire_after ≤ deprecate_after`）**：

| 项           | 约定                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------- |
| 生效的日期   | **只按 `deprecate_after` 生效**；`retire_after` 被**忽略**（不写回、不参与判定）            |
| 自动迁移结果 | 版本自动转 `deprecated`，**不会**自动转 `retired`                                           |
| 告警         | 求值结果携带一条告警，写入 `agent_version.deprecate` 审计事件的 `detail.reason`             |
| 人工处置     | 管理员修正 Manifest 后重新注册（同版本号需 `manifest_hash` 变化，见 §10），或手工走下线流程 |

**为什么是「忽略」而不是「按 `deprecate_after` 退役」**：退役是**硬下线**——转 `retired` 后所有调用返回
`20010 VERSION_RETIRED`（HTTP 409）。用一条**配置错误**的日期去触发硬下线，风险远大于"暂时不退役"：
宁可让版本多活一段时间等人处理，也不能让一次笔误切断线上流量。判定式固定为
`retire_after ≤ deprecate_after` 即视为错误（含**相等**——同一天既废弃又下线没有告警窗口，违背弃用窗口的意图）。

**只给 `retire_after` 时**：`deprecate_after` **退化为** `retire_after`。状态机要求先废弃再下线，
否则版本会永远停在 `active` 而永远走不到 `retired`。

**自动迁移的求值时机**：平台当前**没有后台调度器**，因此自动迁移在**读取路径**上求值——
读到版本时先按上表判定一次，有迁移就落库并写审计，**读到的就是生效后的状态**。
这条约定保证「列表里看到的」与「实际生效的」永远是同一个，不会出现"列表说已废弃、详情说仍可用"的分裂。
一个版本一生最多两次迁移（`active → deprecated → retired`），审计量因此可控。

**LF-09：退役被部署引用阻塞**：`retire_after` 到期时，若该版本仍被某条 `status='enabled'` 的部署引用，
平台**不自动转 `retired`**（否则会硬下线仍在承载流量的版本），而是：

- 记一条 `agent_version.retire` 审计事件，`detail.outcome = "blocked"`、`detail.reason = "referenced_by_enabled_deployment"`；
- 该事件**同一版本只记一次**（自动迁移每次读都会重新判定，不去重会刷屏）；
- 版本停在 `deprecated`，等管理员先停用相关部署（走 `disable`），此后下一次读取即自动完成退役。

人工停用部署后再读一次版本，即可完成 `deprecated → retired` 的推进——这是 LF-09 的完整闭环。

**建议窗口（平台建议值，非真源）**：

> **建议**：`deprecate_after` 与 `retire_after` 之间保留 **≥ 60 天**的迁移窗口；对外接口依赖强的智能体建议 **≥ 90 天**。**这些天数为平台运营建议值，不构成契约真源**；字段本身的语义以 `agent-manifest.schema.json` 为准。

**`deprecated → retired` 的推进流程**：

1. **触发废弃**：`deprecate_after` 到期自动转 `deprecated`，或管理员调用 `POST /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}/deprecate`，或发布新版本时平台自动把旧版本转 `deprecated`。
2. **告警期**：版本处于 `deprecated` 期间**仍接流量**。调用成功，响应头带 `X-Agent-Version-Deprecated: true`，并提示迁移目标版本（见 §9）。
3. **人工 / 自动下线 + 硬拒绝**：`retire_after` 到期自动转 `retired`，或管理员手动下线；转 `retired` 后所有调用返回 `20010 VERSION_RETIRED`（HTTP 409）。
4. **终态**：`retired` 是终态，不可回滚到 `active`（`deprecated → active` 的回滚仅在未下线前可用）。

---

## 6. 兼容矩阵

下表判定**每一类变更**是否属于破坏性。"需要的动作"给出平台侧与调用方侧的处理要求。

| #   | 变更类型                                                       | 判定                   | 需要的动作                                                                                                                                |
| --- | -------------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 新增**必填**字段（顶层或嵌套对象）                             | **破坏性**             | 调用方必须补齐新字段；需 `allow_breaking=true`；建议同时提升 MAJOR                                                                        |
| 2   | 删除字段                                                       | **破坏性**             | `allow_breaking=true`；必须提升 MAJOR；旧版本应先转 `deprecated`                                                                          |
| 3   | 字段改名                                                       | **破坏性**             | 等价于"删除旧字段 + 新增必填字段"；`allow_breaking=true`；提升 MAJOR。**不得**用 `metadata` 做别名兼容（`metadata` 原样存储、不参与校验） |
| 4   | 枚举**新增**取值                                               | **兼容**（**有条件**） | 调用方必须对未知枚举值有兜底分支；`agent.type` / `runtime.protocol` / `auth.type` / `runtime.contract_mode` 等枚举新增时需平台公告        |
| 5   | 枚举**删除**取值                                               | **破坏性**             | `allow_breaking=true`；提升 MAJOR                                                                                                         |
| 6   | 类型收紧（`integer` → `string`，`number` → `integer`）         | **破坏性**             | `allow_breaking=true`；提升 MAJOR                                                                                                         |
| 7   | 类型放宽（`string` → `string\|null`，新增可空） / 值域放宽     | **兼容**               | 无需 `allow_breaking`；建议以 MINOR 发布                                                                                                  |
| 8   | 值域收紧（`maxLength` 64 → 32、`maximum` 降低）                | **破坏性**             | `allow_breaking=true`；提升 MAJOR                                                                                                         |
| 9   | 必填项**新增**（JSON Schema `required` 追加）                  | **破坏性**             | `allow_breaking=true`；提升 MAJOR                                                                                                         |
| 10  | 必填项**移除**                                                 | **兼容**               | 无需 `allow_breaking`；建议以 MINOR 发布                                                                                                  |
| 11  | `input_schema` **新增必填属性**                                | **破坏性**             | `allow_breaking=true`；提升 MAJOR（下游不传该属性将被拒）                                                                                 |
| 12  | `input_schema` 新增**可选**属性                                | **兼容**               | 无需 `allow_breaking`；MINOR 即可                                                                                                         |
| 13  | `input_schema` 删除属性                                        | **破坏性**             | `allow_breaking=true`；提升 MAJOR                                                                                                         |
| 14  | `output_schema` **新增属性**                                   | **兼容**               | 无需 `allow_breaking`；下游须容忍未知字段（不得对 `data` 做严格全字段校验）                                                               |
| 15  | `output_schema` 删除属性                                       | **破坏性**             | `allow_breaking=true`；提升 MAJOR                                                                                                         |
| 16  | `output_schema` 属性**类型收紧**                               | **破坏性**             | `allow_breaking=true`；提升 MAJOR                                                                                                         |
| 17  | 新增能力（`capabilities[]` 追加）                              | **兼容**               | 无需 `allow_breaking`；MINOR；旧调用方不感知                                                                                              |
| 18  | 删除能力                                                       | **破坏性**             | `allow_breaking=true`；提升 MAJOR                                                                                                         |
| 19  | 能力 `supports_stream` / `supports_async` 由 `true` 改 `false` | **破坏性**             | `allow_breaking=true`；下游流式 / 异步调用将失败                                                                                          |
| 20  | 能力 `supports_stream` / `supports_async` 由 `false` 改 `true` | **兼容**               | 无需 `allow_breaking`                                                                                                                     |
| 21  | 错误码**语义**变更（同一 code 表示不同含义）                   | **破坏性**             | **禁止**。`code → HTTP` 映射与 `const` 名一经发布不可变（ADR-0002 / ADR-0008）；语义变更必须新增码位                                      |
| 22  | HTTP 状态码变更（同一 code 映射到不同 HTTP 状态）              | **破坏性**             | **禁止**。`code → HTTP` 是函数，只能在 `/v2` 引入新映射                                                                                   |
| 23  | 新增错误码                                                     | **兼容**（**有条件**） | 调用方须对未知 `code` 有兜底分支，不得因未识别 code 而崩溃                                                                                |
| 24  | `code → HTTP` 映射变更                                         | **破坏性**             | **禁止**在 `/v1` 上变更；只能在 `/v2` 引入                                                                                                |
| 25  | Manifest `schema_version` 升级（1.0 → 1.1）                    | **兼容**（平台侧）     | 平台**同时支持** 1.0 与 1.1，1.0 提交方无需立即迁移；但若新版引入新必填项，则对该提交方构成**破坏性**，需 `allow_breaking=true`           |
| 26  | 提交不在支持集合内的 `schema_version`                          | **兼容**               | 返回 `20016 MANIFEST_VERSION_UNSUPPORTED`（HTTP 400），`details` 含 `schema_version` 与 `supported`                                       |
| 27  | API 路径前缀 `/v1` → `/v2`                                     | **破坏性**             | `/v1` 必须保持可用至保留窗口结束；客户端需显式切换 base URL                                                                               |
| 28  | 响应包络字段集变更（增删 `Envelope` 必填字段）                 | **破坏性**             | 包络字段集恒为 6 项；`/v1` 上不得增删必填字段                                                                                             |
| 29  | `metadata` 内任意内容变化                                      | **兼容**               | `metadata` 原样存储、不参与校验；不影响破坏性判定结论                                                                                     |

---

## 7. 破坏性变更检测算法

平台在 `POST /v1/projects/{project_id}/agents/{agent_id}/versions`（以及 `registerAgent`）上对**新版本 Manifest** 与**该智能体的当前版本 Manifest** 做差异分析，得出"是否破坏性"的结论。`allow_breaking=true` 是调用方对"我确认这次变更是破坏性的"的**显式声明**，不是绕过检测的开关：平台在检测到破坏性差异而未声明时**拒绝**该次提交。

### 7.1 伪代码

```
function detect_breaking(old_manifest, new_manifest, request):
    # 步骤 1：全文比较 —— 首个版本无可比对基线
    if old_manifest is null: return {breaking:false, reasons:[], diff:[]}
    # 步骤 2：计算 manifest_hash
    old_hash = SHA256(canonical_json(old_manifest)); new_hash = SHA256(canonical_json(new_manifest))
    if old_hash == new_hash: return {breaking:false, reasons:[], diff:[]}
    # 步骤 3：结构化 diff
    diffs = diff_objects(old_manifest, new_manifest)          # 字段级差异
    diffs += diff_enums(old_manifest, new_manifest)            # 枚举增删
    old_caps = index_by(old_manifest.capabilities, "name")     # 按能力名对齐（非数组下标）
    new_caps = index_by(new_manifest.capabilities, "name")
    for name in (old_caps ∩ new_caps):
        diffs += diff_input_schema(old_caps[name].input_schema,  new_caps[name].input_schema,  "/capabilities/{name}/input_schema")
        diffs += diff_output_schema(old_caps[name].output_schema, new_caps[name].output_schema, "/capabilities/{name}/output_schema")
    for name in (old_caps - new_caps): diffs += {kind:"capability_removed"}   # 破坏性
    for name in (new_caps - old_caps): diffs += {kind:"capability_added"}     # 兼容
    # 步骤 4：判定（BREAKING_KINDS 是 §7.2 判定表在代码里的唯一镜像）
    reasons = [d for d in diffs if BREAKING_KINDS.contains(d.kind)]
    breaking = reasons.length > 0
    # 步骤 5：破坏性变更的两道闸门——**先判权限，再判声明**
    if breaking:
        # 5a 权限：调用方必须能"为破坏性变更背书"（project_owner / project_admin）
        if not caller.has_role(project_owner, project_admin):
            # 只报权限不足，**不**附带 reasons——不向无权者泄露"这次变更到底破不破坏"
            reject(403, "40004 ROLE_FORBIDDEN", required_role="project_owner / project_admin")
        # 5b 声明：权限齐了，还要显式声明
        if request.allow_breaking != true:
            reject(400, "10001 INVALID_PARAM",
                   field="allow_breaking", breaking_reasons=reasons)
    return {breaking:breaking, reasons:reasons, diff:diffs}
```

> **步骤 5 的顺序不可交换**（[§8.2](#82-需要的权限点与判定顺序)）：
> 两者都缺时返回 **403 权限不足**——平台不向无权者泄露"这次变更是否破坏性"的细节；
> 只有**已经有权**提交破坏性变更的人，才看得到 `breaking_reasons`。
>
> **拒绝用的是 `10001`（400）而不是 `40004`（403）**：
> "没带 `allow_breaking=true`"是**请求参数**不合法（参数缺失/未确认），
> 不是权限问题——权限问题有它自己的码 `40004`。两者的区别见
> [error-codes.md §7](./error-codes.md)。

### 7.2 破坏性差异的判定细则

| 差异 `kind`                                | 结论           | 说明                                                                                               |
| ------------------------------------------ | -------------- | -------------------------------------------------------------------------------------------------- |
| `field_added_required`                     | **破坏性**     | 新增必填字段，下游不提供即失败                                                                     |
| `field_removed`                            | **破坏性**     | 删除字段                                                                                           |
| `field_renamed`                            | **破坏性**     | 等价于 removed + added_required。**检测器不单独产出该 kind**——重命名在结构 diff 里表现为"一删一增" |
| `type_narrowed`                            | **破坏性**     | 类型收紧**或值域收紧**（`maxLength` / `minimum` / `pattern` 变严）                                 |
| `enum_value_removed`                       | **破坏性**     | 枚举取值删除                                                                                       |
| `required_prop_added`                      | **破坏性**     | **能力 `input_schema` 新增必填属性**——最典型的破坏性变更                                           |
| `property_removed`                         | **破坏性**     | Schema 属性删除                                                                                    |
| `capability_removed`                       | **破坏性**     | 删除能力                                                                                           |
| `stream_or_async_disabled`                 | **破坏性**     | `supports_stream` / `supports_async` 由 `true` 改 `false`                                          |
| `field_added_optional`                     | 兼容           | 新增可选字段                                                                                       |
| `enum_value_added`                         | 兼容（有条件） | 枚举新增值；调用方须容忍未知值                                                                     |
| `type_widened`                             | 兼容           | 类型放宽                                                                                           |
| `required_prop_removed`                    | 兼容           | 必填项移除                                                                                         |
| `property_added`（**output_schema**）      | 兼容           | **能力 `output_schema` 新增属性是兼容的**——下游按"容忍未知字段"原则处理                            |
| `property_added`（**input_schema**，可选） | 兼容           | input 新增可选属性同理兼容                                                                         |
| `capability_added`                         | 兼容           | 新增能力                                                                                           |
| `metadata_changed`                         | 兼容           | `metadata` 不参与校验                                                                              |

### 7.3 两条必须记住的细节

**能力 `input_schema` 新增必填属性 = 破坏性**（旧版本能接受的请求在新版本下会被拒，属于典型的"下游被打断"）；
**能力 `output_schema` 新增属性 = 兼容**（下游对 `data` 采用**容忍未知字段**的读取约定：只取自己认识的键，多出来的键不报错，前提是下游**没有**对 `data` 做 `additionalProperties: false` 式的严格校验）。同一对称性也适用于 `output_schema` 的属性**删除**——那是破坏性的（下游读不到期望的键）。

> `manifest_hash` 的输入规范化（canonical JSON）规则见 §10.2：键按字典序、无多余空白、UTF-8、保留数组顺序。

---

## 8. `allow_breaking=true` 的权限要求

`allow_breaking=true` 是**版本创建**请求上的显式查询参数（`POST /v1/projects/{project_id}/agents/{agent_id}/versions?allow_breaking=true`）。它**不改变**调用方原本的权限判定，只在原本就允许创建版本的前提下追加一道"破坏性确认"。

### 8.1 谁能用

| 角色            | 可否使用 `allow_breaking=true` | 说明                                                                                     |
| --------------- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| `project_owner` | **可以**                       | 项目最终负责人                                                                           |
| `project_admin` | **可以**                       | 与 owner 同等，平台默认的破坏性变更审批人                                                |
| `developer`     | **不可以**                     | 仅能创建兼容变更（MINOR / PATCH）。提交破坏性变更返回 `40004 ROLE_FORBIDDEN`（HTTP 403） |
| `operator`      | **不可以**                     | 运维角色，不涉及版本定义                                                                 |
| `invoker`       | **不可以**                     | 调用方角色                                                                               |
| `viewer`        | **不可以**                     | 只读角色                                                                                 |

> **角色枚举以 [术语表 §5](../glossary.md) 为准**，角色 → 权限点的映射以 `security/roles-permissions.md` 为唯一真源。

### 8.2 需要的权限点与判定顺序

| 权限点                 | 是否必需 | 说明                               |
| ---------------------- | -------- | ---------------------------------- |
| `agent:version_create` | **必需** | 创建版本的基础权限点               |
| 项目管理员角色         | **必需** | `project_owner` 或 `project_admin` |
| `allow_breaking=true`  | **必需** | 显式声明本次变更是破坏性的         |

**判定顺序**：先判权限（`40004 ROLE_FORBIDDEN`），再判破坏性声明；两者都缺一时返回**权限不足**，因为平台不向无权限者泄露"这次变更是否破坏性"的细节。

### 8.3 二次确认

**需要二次确认**：

- 控制台（人机交互路径）：弹出确认对话框，明细列出平台检测出的破坏性差异清单（路径 + 差异类型），操作者显式勾选"我确认这是破坏性变更"后才提交 `allow_breaking=true`。
- API（程序化路径）：**无交互确认**，由调用方在请求上显式带上 `allow_breaking=true` 承担确认责任。不带该参数且检测出破坏性差异时，平台拒绝该次提交。
- 编排 / 自动化路径：允许 `allow_breaking=true`，但建议在 changelog 中记录差异清单与审批人，以便审计追溯。

### 8.4 审计事件

**写审计事件**。平台在破坏性版本创建成功时写入 `audit_events` 一条记录：`actor_id`（操作者，用户 `sub` 或智能体主体 id）、`actor_type`（`user` / `agent` / `system`）、`action`（版本创建 + 破坏性标记）、`resource_type`（智能体版本）、`resource_id`（`agv_` 前缀的版本 id）、`detail`（旧 `manifest_hash`、新 `manifest_hash`、破坏性差异清单、`allow_breaking=true` 标记）。

审计事件与版本记录**同一事务内写入**，保证一致性。

---

## 9. 版本状态机：`agent_versions.status`

```mermaid
stateDiagram-v2
    [*] --> active: 注册成功
    active --> deprecated: deprecate 接口 / 新版本发布 / deprecate_after 到期
    deprecated --> active: 回滚（未退役前）
    deprecated --> retired: retire_after 到期 / 管理员手动下线
    retired --> [*]
```

### 9.1 状态表

| 状态         | 含义             | 调用行为                                                                            | 进入方式                                                                            |
| ------------ | ---------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `active`     | 当前推荐版本     | 正常调用                                                                            | 注册时默认；或从 `deprecated` 回滚                                                  |
| `deprecated` | 已废弃，计划下线 | **仍可调用**；响应带告警头 `X-Agent-Version-Deprecated: true`，并提示迁移到哪个版本 | 管理员调用 deprecate 接口 / 新版本发布时平台自动 / `lifecycle.deprecate_after` 到期 |
| `retired`    | 已下线           | **拒绝调用**，返回 `20010 VERSION_RETIRED`（HTTP 409）                              | `lifecycle.retire_after` 到期自动，或管理员手动下线                                 |

### 9.2 `deprecated` 的告警响应头

| 响应头                             | 值                | 说明                                                    |
| ---------------------------------- | ----------------- | ------------------------------------------------------- |
| `X-Agent-Version-Deprecated`       | `true`            | 命中已废弃版本                                          |
| `X-Agent-Version-Sunset-At`        | ISO 8601 日期时间 | 计划下线时刻（`lifecycle.retire_after` 的当日结束时刻） |
| `X-Agent-Version-Replacement`      | 版本号字符串      | **建议迁移到的版本**（该智能体当前的 `active` 版本号）  |
| `X-Agent-Version-Deprecated-Since` | ISO 8601 日期时间 | 进入 `deprecated` 的时刻                                |

调用本身**成功**，HTTP 状态不变、业务结果不变；告警只体现在响应头上，调用方应据此记录告警指标并在控制台 / 日志中提示迁移。

### 9.3 `retired` 的拒绝行为

| 项        | 值                                                                           |
| --------- | ---------------------------------------------------------------------------- |
| 错误码    | `20010 VERSION_RETIRED`                                                      |
| HTTP 状态 | **409**                                                                      |
| 响应包络  | `code=20010`，`data=null`，`details` 含 `agent_id` / `version` / `sunset_at` |
| 可重试性  | 不可重试（`retryable=false`）                                                |
| 致命性    | 是（`fatal=true`）——编排节点遇到后默认失败并触发补偿                         |

> **常量名说明**：`error-codes.yaml` 中 `20010` 的 `const` 为 **`VERSION_RETIRED`**，其 `description` 覆盖"版本状态为 retired 时禁止调用"；本文档严格沿用该 const 名。
> `deprecated` **不拒绝调用**，因此**不产生错误码**（只返回告警头 `X-Agent-Version-Deprecated: true`）。
> 任何文档都不得为"版本下线"另造常量名。

### 9.4 与部署状态的关系

版本状态与部署期望态**正交**：一个 `deprecated` 版本如果仍被部署为 `enabled`，它**仍然接流量**（灰度期的常见状态）；只有版本转 `retired` 才硬性拒绝调用；部署被禁用（`disabled`）是另一条独立的拒绝路径，与版本状态无关。

### 9.5 废弃端点的迁移语义

`POST /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}/deprecate`
（`deprecateAgentVersion`，权限点 `agent:version_deprecate`）：

| 当前状态     | 结果                                               | HTTP | 说明                          |
| ------------ | -------------------------------------------------- | ---- | ----------------------------- |
| `active`     | 转 `deprecated`，写 `agent_version.deprecate` 审计 | 200  | `data.changed = true`         |
| `deprecated` | **幂等**：状态不变，**不重复写审计**               | 200  | `data.changed = false`        |
| `retired`    | **非法迁移**（终态不可回退）                       | 409  | `20018 VERSION_STATE_INVALID` |

`20018 VERSION_STATE_INVALID` 的 `details`：

| 键                 | 值                                                  | 必填 |
| ------------------ | --------------------------------------------------- | ---- |
| `current_state`    | 当前持久化状态（`retired`）                         | 是   |
| `attempted_action` | 尝试的动作（`deprecate`）                           | 是   |
| `allowed_states`   | 允许执行该动作的状态集合（`active` / `deprecated`） | 否   |

**与 `20012 DEPLOYMENT_STATE_INVALID` 的分工**：两者分属**两台**状态机
（版本状态机 vs 部署期望态状态机），语义不得互相替代、不得复用同一常量名。

**调用顺序**：该端点会先结算一次自动迁移（§5），再判断能否废弃。
因此一个已因 `retire_after` 到期被自动退役的版本，废弃请求返回 `20018` 而不是"废弃成功"——
这保证"读到的状态"与"可执行的动作"始终一致。

---

## 10. 注册幂等与版本冲突

注册接口（`POST /v1/projects/{project_id}/agents/register`）与新增版本接口（`POST /v1/projects/{project_id}/agents/{agent_id}/versions`）共享同一套幂等语义。

### 10.1 判定规则

| 情形                                             | HTTP    | 业务码                               | 说明                                                                  |
| ------------------------------------------------ | ------- | ------------------------------------ | --------------------------------------------------------------------- |
| 同 agent + 同 version + **同 `manifest_hash`**   | **200** | `0`                                  | **幂等成功**，返回既有 id，`data.idempotent = true`，**不创建新资源** |
| 同 agent + 同 version + **不同 `manifest_hash`** | **409** | `20002 AGENT_VERSION_EXISTS`         | 版本号已被占用，`details` 含 `agent_id` / `version` / `manifest_hash` |
| 新 version                                       | 201     | `0`                                  | 正常创建                                                              |
| 同 `Idempotency-Key` + 不同请求体                | 409     | `10010 IDEMPOTENCY_KEY_CONFLICT`     | 平台不会执行第二次请求                                                |
| 同 `Idempotency-Key` + 相同请求体                | 200     | `0`                                  | 返回首次结果（幂等键层面的幂等）                                      |
| `agent.name` 在租户内已被占用                    | 409     | `20005 AGENT_NAME_CONFLICT`          | 唯一性作用域为租户，大小写不敏感                                      |
| `schema_version` 不在支持集合内                  | 400     | `20016 MANIFEST_VERSION_UNSUPPORTED` | `details` 含 `schema_version` 与 `supported`                          |
| Manifest 不符合 schema 或跨字段规则              | 400     | `20001 MANIFEST_INVALID`             | `details.errors` 逐条给出 JSON Pointer 路径与平台错误码               |
| 查询参数非法                                     | 400     | `10001 INVALID_PARAM`                | `details` 含 `field` 与 `reason`                                      |

**`20002` 的语义边界**：它**只**在"同版本号 + 内容不同"时触发；内容完全一致时返回 **HTTP 200 幂等成功**，**不返回** `20002`（C-16 裁决）。

### 10.2 `manifest_hash` 的定义与 canonical JSON 规则

```
manifest_hash = SHA-256(canonical_json(manifest))
```

计算对象是**Manifest 全文**（注册请求中的 `manifest` 字段），不是某个子集；输出为**小写十六进制**字符串，长度 64；存储在 `agent_versions.manifest_hash`，并在 `20002` 的 `details.manifest_hash` 中回显。

| canonical JSON 规则 | 说明                                                                       |
| ------------------- | -------------------------------------------------------------------------- |
| 键排序              | 对象的键按 **Unicode 码点字典序升序**排列，递归应用于每一层对象            |
| 无多余空白          | 分隔符固定为 `,` 与 `:`，不含空格、换行、制表符                            |
| 数组顺序            | **保留原始顺序**，不排序、不去重                                           |
| 编码                | **UTF-8**，不做 BOM                                                        |
| 字符串转义          | 按 JSON 标准转义控制字符与引号；非 ASCII 字符**不转义**，直接以 UTF-8 输出 |
| 数字                | 输出 JSON 数值字面量；整数不带小数点，不使用指数形式                       |
| 布尔 / null         | 字面量 `true` / `false` / `null`                                           |

### 10.3 计算示例

取 §2.2 迁移后的 Manifest（`schema_version: "1.1"`）：

**第 1 步：按键字典序重排**。顶层：`agent` → `auth` → `runtime` → `schema_version`；`agent` 内：`description` → `display_name` → `name` → `type` → `version`；`auth` 内：`header` → `secret_ref` → `type`；`runtime` 内：`async_task` → `base_url` → `contract_mode` → `health_path` → `invoke_path` → `protocol` → `streaming` → `timeout_ms`。

**第 2 步：序列化为无多余空白的 canonical JSON**（单行，506 字节）：

```json
{
  "agent": {
    "description": "Review contract clauses",
    "display_name": "Contract Reviewer",
    "name": "contract-reviewer",
    "type": "workflow_agent",
    "version": "1.2.0"
  },
  "auth": {
    "header": "X-Api-Key",
    "secret_ref": "secret://project/prj_01HZY3K9MNPQRSTVWXYZ01234AB/openai_key",
    "type": "api_key"
  },
  "runtime": {
    "async_task": false,
    "base_url": "https://reviewer.example.com",
    "contract_mode": "native",
    "health_path": "/healthz",
    "invoke_path": "/v1/review",
    "protocol": "https",
    "streaming": false,
    "timeout_ms": 30000
  },
  "schema_version": "1.1"
}
```

**第 3 步：计算 SHA-256**（UTF-8 编码后取摘要，小写十六进制）：

```
e99d596812cbbf4b721bf13efabae2f6cd66b79c3e35aa52169994052712f7c3
```

**第 4 步：比对**：已存在版本的 `manifest_hash` 相同 → HTTP 200，`data.idempotent = true`；不同 → HTTP 409，`20002 AGENT_VERSION_EXISTS`。

> **注意**：只改动 `metadata` 的内容**也会**改变 `manifest_hash`（哈希覆盖全文），但**不改变**破坏性判定结论（§6 第 29 行）——二者是**正交**的两套判定。

---

## 11. 版本相关错误码索引

以下错误码是本文档涉及的版本相关错误码。**完整码表以 [错误码](./error-codes.md) / `error-codes.yaml` 为唯一真源**。

| 码      | 常量                           | HTTP | 触发场景                                                                                     |
| ------- | ------------------------------ | ---- | -------------------------------------------------------------------------------------------- |
| `20001` | `MANIFEST_INVALID`             | 400  | Manifest 不符合 schema 或跨字段规则；`details.errors` 逐条给出 JSON Pointer 路径与平台错误码 |
| `20002` | `AGENT_VERSION_EXISTS`         | 409  | 同 agent + 同 version + **不同** `manifest_hash`（C-02 / C-16 裁决）                         |
| `20005` | `AGENT_NAME_CONFLICT`          | 409  | 同租户内 `agent.name` 已存在（大小写不敏感，C-06 裁决）                                      |
| `20010` | `VERSION_RETIRED`              | 409  | 版本状态为 `retired`，禁止调用；`deprecated` 仍可调用，仅返回告警头                          |
| `20016` | `MANIFEST_VERSION_UNSUPPORTED` | 400  | `schema_version` 不在平台当前支持的版本集合内；`details` 含 `schema_version` 与 `supported`  |
| `10001` | `INVALID_PARAM`                | 400  | 请求参数不合法；`details` 含 `field` 与 `reason`，取值受枚举约束时含 `supported`             |
| `10010` | `IDEMPOTENCY_KEY_CONFLICT`     | 409  | 相同 `Idempotency-Key` 被用于不同的请求体；相同 key + 相同 body 返回首次结果（HTTP 200）     |

> **命名约束**：版本下线语义在码表中**只有一个**常量名 —— `20010 VERSION_RETIRED`；任何文档都不得为"版本退役"另造常量名，`retired` 状态的调用拒绝一律使用 `20010`。

---

## 12. 编排 DSL 的版本兼容

> 本节只覆盖**编排 DSL** 的 `dsl.schema_version`（编排契约见 [编排 DSL](./orchestration.md)）。
> Manifest 的 `schema_version` 语义见 §2——两者**同名不同域**（§1 禁令 4），**不可互相推断**。

### 12.1 编排 DSL 的版本矩阵

| `dsl.schema_version` | 状态   | 平台行为                                                                | 落点                               |
| -------------------- | ------ | ----------------------------------------------------------------------- | ---------------------------------- |
| `"1.0"`              | 支持中 | 可保存、可提交执行；派生 workflow type `agentvisor_orchestration__v1_0` | `orchestration.schema.json` 的枚举 |

**规则 VC-01**（枚举即支持集）：`dsl.schema_version` 的取值**由 `orchestration.schema.json` 的枚举锁定**。
平台**必须同时支持枚举内的全部取值**；提交不在枚举内的值 → `10001 INVALID_PARAM`，
`details.field='dsl.schema_version'`、`details.supported` 给出当前支持集。

**规则 VC-02**（版本即执行器）：平台按 `dsl.schema_version` 派生 workflow type
`agentvisor_orchestration__v<major>_<minor>`，并**按 workflow type 分别注册**执行器。
发布新 DSL 版本 = **新代码 + 新 workflow type 一起上线**，**旧实现必须保留**——
删除某个 workflow type 的实现属**破坏性操作**（ADR-0017 决策 3）。

**规则 VC-03**（同版本内的行为变更）：同一 `dsl.schema_version` 内的**行为**变更**必须**包在
Temporal `patched("<patch-id>")` 里；`patch-id` **全局唯一**且**一经发布不得改写**
（ADR-0017 决策 4）。**DSL 内容**的变更不走这条路——它由 O-07 拒绝（见 §12.3）。

**规则 VC-04**（两套版本号不可互推）：`dsl.schema_version`（平台递增的**规范版本**）与
`orchestrations.version`（作者递增的**业务版本**）**不可互相推断**：
`orchestrations.version` 递增**不要求** `dsl.schema_version` 递增，反之亦然。

### 12.2 废弃流程

**规则 VC-05**：废弃某个 `dsl.schema_version` 须**同时**满足三个前置——
① worker **仍注册**该 workflow type；② 该版本的**全部编排**进入终态；③ 已过**公告期**。

**规则 VC-06**：废弃后的行为是**可读、不可跑**——历史编排与执行态仍可查，
但 `run` **拒绝**：`10001 INVALID_PARAM` + `details.supported`。
**绝不自动降级**到其它版本（自动降级会让同一份 DSL 在不同时间点跑出不同语义）。

**规则 VC-07**：废弃标记**独立承载**，**不写进 DSL**；执行态镜像也**不冗余** DSL 版本——
经 `orchestration_executions.orchestration_id` → `orchestrations.dsl->>'schema_version'`
**一次连接**即可查得。

**规则 VC-08**（枚举值保留）：废弃的版本**保留在枚举中**（另设废弃标记），
因此 `details.supported` 仍会列出它；拒绝发生在 `run` / 保存路径的**显式判定**上，
而不是靠"枚举里没有"来隐式拒绝。

### 12.3 与编排契约的分工

| 关注点                          | 落点                                                                        |
| ------------------------------- | --------------------------------------------------------------------------- |
| DSL **内容**不合法              | O-01 ~ O-06 → `20001 MANIFEST_INVALID`（[编排契约 §5](./orchestration.md)） |
| 已保存的 DSL **不能被改**       | O-07 → `10001 INVALID_PARAM`（[编排契约 §5.7](./orchestration.md)）         |
| `dsl.schema_version` **取值域** | VC-01（本文档 §12.1）                                                       |
| DSL 版本**废弃**                | VC-05 ~ VC-08（本文档 §12.2）                                               |

> **为什么 O-07 用 `10001` 而不是 `20001`**：O-07 表达的是"这份 DSL 不能覆盖已存档的那份"——
> 一条**操作层**的约束，而不是"这份 DSL 内容不合法"。两者混用会让客户端把"请新建编排"
> 误当成"请修 DSL"，重试永远不会成功。
