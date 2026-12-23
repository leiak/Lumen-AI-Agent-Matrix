# 生命周期与漂移收敛

> 本文档描述一个智能体资产在 AgentVisor 中的**完整生命周期**（注册 → 上线 → 版本演进 → 废弃 → 下线 → 归档），
> 以及**期望态与观测态之间的漂移**（drift）如何被检测、分类、收敛。

## 相关

- [状态机](./state-machines.md) —— 期望态 / 观测态二分与全部迁移规则
- [领域模型](./domain-model.md) —— 实体、基数与聚合边界
- [健康与心跳契约](../contracts/health-heartbeat.md) —— 证据模型与 Health Evaluator
- [版本兼容](../contracts/version-compat.md) —— `schema_version`、SemVer、弃用窗口
- [Agent Manifest 契约](../contracts/agent-manifest.md) —— Manifest 字段语义与校验规则
- [编排契约](../contracts/orchestration.md) —— DSL 校验规则 O-01 ~ O-07
- [数据保留与脱敏](../security/data-retention-and-masking.md) —— 保留期矩阵 D1 ~ D14
- [告警规则](../platform/alert-rules.md) —— 漂移的告警联动
- [审计事件](../platform/audit-events.md) —— 生命周期动作的审计留痕

---

## 1. 生命周期的六个阶段

```mermaid
stateDiagram-v2
    [*] --> 登记: 注册（Manifest 校验通过）
    登记 --> 上线: 期望态 enabled + 健康检查通过
    上线 --> 版本演进: 发布新版本 / 灰度
    版本演进 --> 上线: 灰度收敛，旧版本 deprecated
    上线 --> 废弃: deprecate（版本，仍可调用 + 告警头）
    废弃 --> 下线: retire（拒绝调用 20010）
    下线 --> 归档: 部署置 deleted + 保留期到期
    归档 --> [*]
```

| 阶段           | 触发                                             | 数据状态                                                                                | 平台动作                                                  | 客户端可见                                              |
| -------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------- |
| **① 登记**     | `POST .../agents/register`                       | `agents` / `agent_versions` / `capabilities` / `agent_deployments(status=draft)` 已落库 | 生成双侧凭证；返回一次性明文                              | 拿到 `agent_id` / `version_id` / `X-Agent-Key`          |
| **② 上线**     | 健康检查通过                                     | 期望态 `registering → enabled`；`agent_instances` 登记                                  | 纳入路由候选；开启心跳与探测                              | 调用可用；`runtime_status` 由 `unknown` 收敛到 `online` |
| **③ 版本演进** | `POST .../agents/{aid}/versions`                 | 新 `agent_versions`（`status=active`）+ 新 deployment（`weight` 拆分）                  | 灰度分流；`call_records` 记录 `version_id` / `hit_weight` | 新旧版本共存                                            |
| **④ 废弃**     | `deprecateAgentVersion` / `deprecate_after` 到期 | `agent_versions.status = deprecated`                                                    | 响应加 `X-Agent-Version-Deprecated: true` 头              | **仍可调用**，带告警头                                  |
| **⑤ 下线**     | `retire_after` 到期 / 管理员手动                 | `agent_versions.status = retired`                                                       | 硬性拒绝调用                                              | `20010 VERSION_RETIRED`（409）                          |
| **⑥ 归档**     | 部署置 `deleted` + 保留期到期                    | 软删除行退出唯一索引；到期后物理清理                                                    | 按保留期矩阵清理（D1 ~ D14）                              | 不可见                                                  |

### 1.1 阶段的边界（不要混淆）

| 概念                                                       | 属于哪个阶段 | 由谁改            | 影响                 |
| ---------------------------------------------------------- | ------------ | ----------------- | -------------------- |
| `agent_versions.status`（`active`/`deprecated`/`retired`） | ③④⑤          | 管理员 / 平台自动 | 决定**是否拒绝调用** |
| `agent_deployments.status`（期望态）                       | ①②           | 管理员 / 平台自动 | 决定**是否参与路由** |
| `agent_instances.health_status`（观测态）                  | ②之后持续    | Health Evaluator  | 决定**是否报离线**   |
| `agent_deployments.runtime_status`（派生）                 | ②之后持续    | 派生计算          | 控制台展示           |

> **规则 LF-01**：版本状态与部署状态**互不推导**。
> `deprecated` 版本仍可被 `enabled` 部署引用并接流量；`retired` 版本即使被 `enabled` 部署引用，调用也会被 `20010` 拒绝。
> 部署引用与版本状态**不一致**是一种**漂移**（见 §3.5），必须被检出。

---

## 2. 阶段一：登记

### 2.1 动作序列

| 步  | 动作                                                                                                 | 失败处理                                                                   |
| --- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1   | `POST .../agents/validate` 预检（可选，纯只读）                                                      | `20001` / `20006` / `20017` / `20015` / `20016`                            |
| 2   | `POST .../agents/register` 提交                                                                      | 同上 + `20002` / `20005` / `10010`                                         |
| 3   | 平台按 `(project_id, name)` upsert 解析环境名 → `env_id`（C-07）                                     | 环境名非法 → `20001`                                                       |
| 4   | 平台生成 `agent_id` / `version_id` / `deployment_id`                                                 | —                                                                          |
| 5   | 平台生成**出向凭证**（信封加密）与**入向凭证**（只存 hash + prefix）                                 | KMS 不可用 → `50007`                                                       |
| 6   | 同事务写入 `agents` / `agent_versions` / `capabilities` / `agent_deployments` / `agent_dependencies` | 任一失败 → 整体回滚                                                        |
| 7   | 期望态 `draft → registering`                                                                         | —                                                                          |
| 8   | **同步**健康检查（`health_path`）                                                                    | 失败 → `registering → draft` 退回，返回 `20008`（503），**不返回凭证明文** |
| 9   | 健康检查通过 → `registering → enabled`，登记 `agent_instances`                                       | —                                                                          |
| 10  | 返回 201 + 一次性明文凭证 + `agent_id` / `version_id`                                                | —                                                                          |

### 2.2 登记后的初始状态

| 对象                               | 初始值                       | 说明                                     |
| ---------------------------------- | ---------------------------- | ---------------------------------------- |
| `agent_versions.status`            | `active`                     | 首次注册即当前推荐版本                   |
| `agent_deployments.status`         | `enabled`（健康检查通过后）  | 登记中为 `draft`/`registering`           |
| `agent_deployments.runtime_status` | `unknown`                    | 尚无实例心跳，`unknown` 而非 `online`    |
| `agent_deployments.weight`         | `100`                        | 单版本独占流量                           |
| `agent_instances.health_status`    | `unknown`                    | 等待首条心跳 / 首轮探测                  |
| `capabilities`                     | 由 Manifest 派生，同事务重建 | 真源是 `agent_versions.manifest`（C-49） |

### 2.3 登记阶段的强制校验（不可跳过）

| 校验                               | 规则        | 违反码            |
| ---------------------------------- | ----------- | ----------------- |
| Manifest JSON Schema               | R-01 ~ R-08 | `20001`           |
| Manifest 平台规则                  | R-09 ~ R-11 | `20005` / `20017` |
| `contract_mode` 与 Adapter Profile | R-06        | `20015`           |
| `schema_version` 兼容性            | —           | `20016`           |
| 环境名合法性                       | —           | `20001`           |
| 健康检查可达                       | —           | `20008`           |

---

## 3. 漂移：分类与收敛

### 3.1 漂移的定义

> **漂移（drift）= 平台的"记录状态"与"现实状态"之间的不一致。**

平台的职责不是阻止一切漂移，而是：

1. **能检出**（有明确的检测信号）；
2. **能分类**（知道是哪一类）；
3. **能收敛**（有明确的收敛路径与责任方）；
4. **不误伤**（观测漂移不改变期望态）。

### 3.2 五类漂移

| 类型                  | 定义                                    | 检测信号                                    | 收敛方式                                             | 是否自动                                 |
| --------------------- | --------------------------------------- | ------------------------------------------- | ---------------------------------------------------- | ---------------------------------------- |
| **DR-1 观测态漂移**   | 期望态 `enabled`，但实际不可达          | 心跳超时 / 探测失败 → `health_status` 变化  | Health Evaluator 持续裁决；`runtime_status` 随之变化 | **是**（自动裁决，不改期望态）           |
| **DR-2 版本状态漂移** | 部署引用了 `retired` 版本               | 部署 `version_id` → 版本 `status='retired'` | 调用时 `20010` 拒绝；运营需换版本或回滚部署          | **否**（需人工决策）                     |
| **DR-3 能力漂移**     | 编排 / 依赖声明的能力在目标版本中不存在 | 编排校验 O-05；依赖校验 R-11                | 编排 `validate` 报出；需改 DSL 或发新版本            | **否**                                   |
| **DR-4 配置漂移**     | 实际生效配置 ≠ 期望配置                 | 配置合并结果与基线快照比对                  | 智能体拉配置时 `ETag` 不匹配 → 返回最新合并结果      | **半自动**（平台给正确值，智能体须拉取） |
| **DR-5 期望态漂移**   | 有人绕过平台直接改了数据库              | 期望态与操作日志不一致；审计事件缺失        | 只能靠数据库审计发现                                 | **否**                                   |

### 3.3 DR-1 观测态漂移（最常见）

这是**正常的**运行期现象，不是错误。平台的行为：

```mermaid
sequenceDiagram
    autonumber
    participant EVA as Health Evaluator
    participant RLS as Data Layer
    participant ALR as Alert Engine
    participant BUS as Event Bus

    EVA-)RLS: 读最新证据（source 优先级 status_report > heartbeat > probe）
    EVA->>EVA: 裁决 health_status
    EVA->>RLS: 写 agent_instances.health_status
    EVA->>RLS: 写 agent_deployments.runtime_status（派生）
    alt 观测态发生跃迁
        EVA->>BUS: INSERT event_outbox (agent.status_changed)
        BUS-->>ALR: 投递
        ALR->>RLS: INSERT alerts（去抖窗口内只记一次 firing）
        ALR->>BUS: INSERT event_outbox (alert.fired / alert.resolved)
    end
    Note over EVA,RLS: 期望态 agent_deployments.status **始终不变**
```

| 跃迁                             | 触发                                                      | `runtime_status` | 告警             |
| -------------------------------- | --------------------------------------------------------- | ---------------- | ---------------- |
| `unknown → healthy`              | 首条心跳自报 healthy                                      | `online`         | 无               |
| `unknown → degraded`             | 首条心跳自报 degraded                                     | `degraded`       | 按规则去抖后触发 |
| `unknown → unhealthy`            | 首条心跳自报 unhealthy                                    | `offline`        | 触发             |
| `healthy → degraded`             | 心跳 / 状态上报自报 degraded                              | `degraded`       | 按规则去抖后触发 |
| `degraded → healthy`             | 心跳 / 状态上报自报 healthy                               | `online`         | 告警恢复         |
| `healthy → unhealthy`            | 心跳自报 healthy 但探测连续失败 ≥ 5 次                    | `offline`        | 触发             |
| `healthy/degraded → unreachable` | 心跳超时 / 人工下线（规则 -1）                            | `offline`        | 触发             |
| `unreachable → healthy`          | 收到**新的**心跳（唯一恢复路径，I-5）                     | `online`         | 告警恢复         |
| `任意 → unknown`                 | 期望态被改为 `disabled` / `deleted`（规则 -2 / I-8 冻结） | `disabled`       | —                |

> **探测失败在阈值前不产生跃迁**（I-23）：连续失败 1 ~ 4 次时观测态**完全不变**，
> 达到 5 次时也**只**能把**自报 `healthy`** 的实例拉低成 `unhealthy`——
> 心跳已自报 `degraded` / `unhealthy` 的实例不会被探测升级（C-89 / C-90）。

> **期望态下线时观测态冻结**（规则 -2 / I-8）：期望态被改为 `disabled` / `deleted` 后，
> 观测态**冻结**在 `unknown`——无论它冻结前是 `healthy` 还是 `unreachable`。
> 冻结的推论：期望态重新 `enable` 后，观测态由**下一次**裁决按当时的证据重新算出来
> （心跳还在发就是 `healthy`，心跳早就停了就是 `unreachable`）。

> **规则 LF-02**：**探测成功不能把 `offline` / `unreachable` 拉回 `online`**。
> 恢复必须由**新鲜心跳**（说明智能体进程活着）触发，而不是一次侥幸的探测成功。
> 这条规则防止"网络抖动 → 反复上下线"的告警风暴（[health-heartbeat §5.3](../contracts/health-heartbeat.md)）。

> **规则 LF-03**：平台**不自动**把期望态从 `enabled` 改成 `disabled`。
> 观测到不可用 ≠ 期望不可用。自动下线会破坏"短暂抖动后自动恢复"的行为，
> 也会让灰度期间的一个坏版本被永久摘除而无人知晓。自动摘流由**权重调整**（§4.3）实现。

### 3.4 DR-2 版本状态漂移

| 组合                               | 行为                                                                        | 码             |
| ---------------------------------- | --------------------------------------------------------------------------- | -------------- |
| 部署 `enabled` + 版本 `active`     | 正常                                                                        | —              |
| 部署 `enabled` + 版本 `deprecated` | **正常**（灰度期常见）。调用成功，响应带 `X-Agent-Version-Deprecated: true` | —              |
| 部署 `enabled` + 版本 `retired`    | **漂移**。调用被拒绝                                                        | `20010`（409） |
| 部署 `disabled` + 版本 `active`    | 正常（未启用）                                                              | —              |

**收敛路径**：

```mermaid
flowchart LR
    A[部署引用 retired 版本] --> B{有可回滚的<br/>非 retired 版本?}
    B -- 是 --> C[调整部署 version_id<br/>或调权重切回]
    B -- 否 --> D[发布新版本]
    D --> E[新 deployment enabled<br/>权重 100]
    C --> F[期望态收敛]
    E --> F
    F --> G[旧 deployment 置 deprecated/deleted]
```

**检测点**：`GET /v1/projects/{project_id}/agents/{agent_id}/versions` 返回时应附带
"该版本是否被 `enabled` 部署引用"的派生标记；`GET .../overview` 统计 `retired_but_enabled` 数量。

### 3.5 DR-3 能力漂移

| 漂移场景                                                            | 检测点                                           | 处置                              |
| ------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------- |
| 编排的 `agent` 节点声明的 `capability` 在目标版本中不存在           | `POST .../orchestrations/{oid}/validate`（O-05） | 阻塞 `run`；提示改 DSL 或发新版本 |
| Manifest `dependencies[].capability` 在目标智能体已声明能力中不存在 | 注册 / 建版本时（R-11）                          | `20017`                           |
| 编排引用了**未部署**的智能体                                        | O-05 的扩展校验                                  | 阻塞 `run`；提示先部署            |
| 智能体删除了某能力（软删除智能体）                                  | 依赖它的编排下次 `validate` 时报出               | 人工修复                          |

> **规则 LF-04**：能力漂移**不自动修复**。平台不知道"该改 DSL 还是该发新版本"，
> 这属于业务决策。但平台**必须在编排被 `run` 之前阻断**，而不是在运行时失败。

### 3.6 DR-4 配置漂移

配置有 6 层作用域（见 [secrets-config](../security/secrets-config.md)）：

| 层  | 作用域                    | 谁写                |
| --- | ------------------------- | ------------------- |
| L1  | 平台默认                  | 平台管理员          |
| L2  | 租户默认                  | 租户管理员          |
| L3  | 项目默认                  | 项目管理员          |
| L4  | 环境                      | 项目管理员          |
| L5  | 部署                      | 项目管理员 / 开发者 |
| L6  | 智能体版本（Manifest 内） | 开发者（注册时）    |

**合并规则**：逐层 **deep-merge，数组整体替换**。结果带 `ETag`（内容哈希）。

**漂移检测**：智能体通过 `GET /v1/agents/{agent_id}/config` 拉取配置，
带 `If-None-Match`；平台比对 `ETag`：

| 情况      | 响应                             |
| --------- | -------------------------------- |
| ETag 相同 | `304 Not Modified`               |
| ETag 不同 | `200` + 完整合并结果 + 新 `ETag` |

**收敛**：配置漂移的收敛是**拉取驱动**的——平台永远持有正确值，智能体必须主动拉。
平台**不推送**配置变更（避免引入额外的推送通道与鉴权面）。

> **规则 LF-05**：配置变更**不自动**触发智能体重启或重新加载。
> 智能体自行决定何时拉取并应用（多数实现是定时轮询 + 监听 `ETag`）。

### 3.7 DR-5 期望态漂移（绕过平台的写操作）

| 发现手段                         | 覆盖度 |
| -------------------------------- | ------ |
| 数据库审计日志 / `pgAudit`       | 高     |
| 平台审计事件与状态变更记录的比对 | 中     |
| 定期一致性巡检作业               | 中     |

**处置**：这是**运维事故**而非产品功能。处置流程见
[incident-response](../engineering/runbooks/incident-response.md) §5。

> **规则 LF-06**：应用层所有仓储方法首参**强制** `ctx: RequestContext`，
> 且写操作必须写审计事件。绕过平台的写会同时破坏这两层，
> 因此 DR-5 一旦发生，必须按事故处理。

---

## 4. 阶段三：版本演进与灰度收敛

### 4.1 发布新版本

```mermaid
sequenceDiagram
    autonumber
    participant OP as Operator
    participant GW as API Gateway
    participant SVC as Agent Service
    participant RLS as Data Layer

    OP->>GW: POST .../agents/{aid}/versions {manifest, allow_breaking?}
    GW->>SVC: createVersion(agent_id, manifest, ctx)
    SVC->>SVC: Manifest 校验（schema + 平台规则）
    alt 破坏性变更且未 allow_breaking
        SVC-->>GW: 40005 / 20001（需 allow_breaking=true 且管理员角色）
        GW-->>OP: 400
    else 通过
        SVC->>RLS: INSERT agent_versions (status='active', manifest)
        SVC->>RLS: INSERT capabilities（派生索引重建）
        SVC->>RLS: INSERT agent_deployments (status='enabled', weight=小值)
        SVC->>RLS: UPDATE 旧 agent_versions SET status='deprecated'
        SVC-->>GW: 200 + {version_id}
        GW-->>OP: 200
    end
```

> **规则 LF-07**：发布新版本时，**旧版本自动转 `deprecated`**（不转 `retired`）。
> `deprecated` 仍可调用，只带告警头；`retired` 是**硬下线**，必须显式操作或等 `retire_after` 到期。

### 4.2 灰度期间的版本共存

| 时刻     | 旧版本                                   | 新版本                           | 流量        |
| -------- | ---------------------------------------- | -------------------------------- | ----------- |
| 发布瞬间 | `deprecated`（仍 `enabled` 部署）        | `active`（`enabled`，weight=10） | 90% / 10%   |
| 灰度推进 | `deprecated`                             | `active`（weight=50）            | 50% / 50%   |
| 灰度收敛 | `deprecated`（部署 `disabled` 或权重 0） | `active`（weight=100）           | 100% 新版本 |
| 下线     | `retired`（到期）                        | `active`                         | —           |

### 4.3 权重调整与摘流

| 动作              | 端点                                                             | 效果                                   | 注意                                                                     |
| ----------------- | ---------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------ |
| 调高新版本权重    | `updateDeployment`（`weight`）                                   | 立即生效，**无需重启**                 | 路由候选集 = 同 `(project, env, agent)` 下所有 `status='enabled'` 的部署 |
| 权重置 0          | `updateDeployment`（`weight=0`）                                 | 该版本**不再被命中**（但仍在候选集内） | 权重全为 0 时退化为"无候选" → `30001`                                    |
| 部署置 `disabled` | `disableDeployment`（`.../deployments/{deployment_id}/disable`） | 移出候选集                             | 期望态变更，走 RBAC 与审计；**部署粒度**，不影响同环境其他部署           |

> **规则 LF-08**：灰度收敛的**终态**必须是"单一版本 weight=100，其余 `disabled`"。
> 长期保留多个 `enabled` 部署会让"当前线上是哪个版本"变得不可回答。

### 4.4 `deprecate_after` 与 `retire_after`

| 字段              | 语义         | 到期行为                                     |
| ----------------- | ------------ | -------------------------------------------- |
| `deprecate_after` | 计划废弃时刻 | 版本自动转 `deprecated`（仍可调用 + 告警头） |
| `retire_after`    | 计划下线时刻 | 版本自动转 `retired`（拒绝调用 `20010`）     |

| 约束                                               | 值                                              | 依据                                                |
| -------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------- |
| `retire_after` 必须晚于 `deprecate_after`          | 至少留出一个弃用窗口                            | [version-compat §6](../contracts/version-compat.md) |
| 弃用窗口下限                                       | **≥ 30 天**                                     | 同上                                                |
| `retire_after` 到期时若版本仍被 `enabled` 部署引用 | **先不自动转 `retired`**，改为告警 + 标记待处理 | 规则 LF-09                                          |

> **规则 LF-09**：**不自动**把仍被 `enabled` 部署引用的版本转 `retired`。
> 那样会让线上流量瞬间 409。正确做法是：告警 → 运营调权重 / 摘流 → 再转 `retired`。

---

## 5. 阶段五：下线

### 5.1 下线的三种方式

| 方式             | 端点                                                               | 影响范围                                      | 是否可逆                  |
| ---------------- | ------------------------------------------------------------------ | --------------------------------------------- | ------------------------- |
| **软删除部署**   | `DELETE .../agents/{aid}/versions/{vid}` 或部署 `status='deleted'` | 该部署退出路由与唯一索引                      | 可（`deleted → enabled`） |
| **软删除智能体** | `DELETE .../agents/{aid}`                                          | 目录对象软删除；引用它的部署一并 `deprecated` | 可                        |
| **版本下线**     | `agent_versions.status = 'retired'`                                | 该版本拒绝调用                                | 不可（`retired` 是终态）  |

### 5.2 软删除的级联规则

| 对象                                      | 软删除后的处理                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------ |
| `agents`                                  | `deleted_at` 落库；引用它的 `agent_deployments` 置 `deprecated`（**不删除**）  |
| `agent_deployments`                       | `status='deleted'` + `deleted_at`；退出 `uq_agent_deployments_active` 唯一索引 |
| `agent_versions`                          | 保留（历史调用记录要能反查版本）                                               |
| `agent_instances`                         | 保留，直到健康证据清理期到期                                                   |
| `orchestrations`                          | 保留；引用已删智能体的编排在下次 `validate` 时报出                             |
| `projects`                                | 软删除；环境、成员、部署全部失效                                               |
| `call_records` / `tasks` / `audit_events` | **不级联删除**，按保留期矩阵独立清理                                           |

> **规则 LF-10**：**只有 `projects` 的软删除会级联到整个子树的"失效"**，
> 但仍**不物理删除**任何行。物理删除只由**保留期清理作业**执行，且按 D1 ~ D14 逐表独立进行。

---

## 6. 阶段六：归档与物理清理

### 6.1 归档触发

| 触发       | 条件                                                                     |
| ---------- | ------------------------------------------------------------------------ |
| 软删除     | 对象的 `deleted_at` 已落库                                               |
| 保留期到期 | `created_at` / `updated_at` 早于该表的保留期                             |
| 结果外置   | `tasks.result` 是 `{"__ref":"s3://..."}`，任务删除后对象由桶生命周期清理 |

### 6.2 保留期矩阵（摘要，完整见 data-retention-and-masking）

| #   | 数据                       | 默认保留期    | 归档策略                           |
| --- | -------------------------- | ------------- | ---------------------------------- |
| D1  | `call_records`             | 30 天         | 删除                               |
| D2  | `audit_events`             | 365 天        | 物理删除                           |
| D3  | `tasks`                    | 7 天          | 删除（已外置结果的只删元数据）     |
| D4  | `event_outbox`             | 30 天         | 删除 `published` / `dead_lettered` |
| D5  | 日志（Loki）               | 14 天         | 后端自动过期                       |
| D6  | Trace                      | 14 天         | 后端自动过期                       |
| D7  | `agent_health_evidence`    | 随实例        | 随实例清理                         |
| D8  | `orchestration_executions` | 随编排        | 级联删除                           |
| D9  | S3 大结果                  | 随任务        | 桶生命周期                         |
| D10 | 指标                       | —             | Prometheus 保留策略                |
| D11 | Manifest                   | 随智能体      | 级联删除                           |
| D12 | 配置项                     | 随作用域主体  | 级联 / 批量删除                    |
| D13 | 入向凭证哈希               | 吊销 + 宽限期 | 批量删除                           |
| D14 | 出向凭证密文               | 吊销 + 宽限期 | 批量删除                           |

### 6.3 清理作业的约束

| 约束               | 说明                                               |
| ------------------ | -------------------------------------------------- |
| **批次删除**       | 每批 ≤ N 行，避免长事务与锁膨胀                    |
| **不阻塞在线流量** | 按主键区间分片，跨夜执行                           |
| **幂等**           | 可随时重跑                                         |
| **有审计**         | 每次清理写一条审计事件（记录删除行数，不记录内容） |
| **不删活跃对象**   | `status` 非终态的行**永不**被清理作业选中          |

> **规则 LF-11**：清理作业**只删除终态数据**。任何 `status` 可能变化的对象
> （`tasks` 的 `running`、`event_outbox` 的 `pending`）都不在批量删除范围内。

---

## 7. 完整生命周期操作手册

### 7.1 首次接入

| 步  | 操作                                 | 端点 / 依据                                         |
| --- | ------------------------------------ | --------------------------------------------------- |
| 1   | 编写 Manifest                        | [agent-manifest.md](../contracts/agent-manifest.md) |
| 2   | 预检                                 | `POST .../agents/validate`                          |
| 3   | 注册                                 | `POST .../agents/register`                          |
| 4   | 保存一次性返回的 `X-Agent-Key`       | 明文仅此一次                                        |
| 5   | 智能体实现心跳                       | `POST /v1/agents/{aid}/heartbeat`                   |
| 6   | 智能体实现 `health_path`             | Manifest `health.health_path`                       |
| 7   | 控制台确认 `runtime_status = online` | `GET .../overview`                                  |

详见 [接入手册](../engineering/runbooks/onboarding-agent.md)。

### 7.2 常规版本发布

| 步  | 操作                                | 端点                                                                                      |
| --- | ----------------------------------- | ----------------------------------------------------------------------------------------- |
| 1   | 改 Manifest，升版本号               | —                                                                                         |
| 2   | 建新版本                            | `POST .../agents/{aid}/versions`                                                          |
| 3   | 调权重开始灰度                      | `PATCH /v1/projects/{pid}/agents/{aid}/deployments/{deployment_id}`（`updateDeployment`） |
| 4   | 观察 `call_records.hit_weight` 分布 | `GET .../calls`                                                                           |
| 5   | 权重切 100，旧部署 `disabled`       | 同 3；`POST .../deployments/{deployment_id}/disable`（`disableDeployment`）               |
| 6   | 旧版本转 `deprecated`（自动）       | —                                                                                         |
| 7   | 到 `retire_after` 后转 `retired`    | —                                                                                         |

### 7.3 故障处置

| 症状                              | 首选动作                                                             | 兜底             |
| --------------------------------- | -------------------------------------------------------------------- | ---------------- |
| 智能体 `runtime_status = offline` | 查 `agent_health_evidence` 判断是心跳还是探测失败                    | 切权重到健康版本 |
| 新版本引发错误率上升              | 权重回退                                                             | 部署 `disabled`  |
| 凭证泄漏                          | **立即吊销**（不走双活窗口）                                         | 发新凭证         |
| 编排 `run` 报 `20001`             | 修 DSL（能力漂移 DR-3）                                              | 发新版本补能力   |
| 平台侧 5xx 激增                   | 见 [incident-response](../engineering/runbooks/incident-response.md) | —                |

---

## 8. 漂移汇总表（控制台与巡检用）

| 漂移类型      | 巡检 SQL 口径                                                                                               | 控制台展示位置       | 告警                                |
| ------------- | ----------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------- |
| DR-1 观测态   | `agent_deployments.runtime_status <> 'online' AND status = 'enabled'`                                       | 概览页"异常部署"卡片 | 默认规则 `agent_unhealthy`          |
| DR-2 版本状态 | `agent_deployments.version_id → agent_versions.status = 'retired' AND agent_deployments.status = 'enabled'` | 智能体详情"版本"页签 | 默认规则 `retired_version_deployed` |
| DR-3 能力     | 编排 `validate` 的 O-05 失败集合                                                                            | 编排详情"校验"页签   | 提交时即阻断                        |
| DR-4 配置     | 智能体上报的 `config_hash` ≠ 平台合并结果哈希                                                               | 智能体详情"配置"页签 | 可选规则                            |
| DR-5 期望态   | 期望态变更与 `audit_events` 不匹配                                                                          | 不可见（运维巡检）   | 走事故流程                          |

> **规则 LF-12**：控制台**必须**同时展示期望态与观测态，且二者**不得**用同一个颜色表达。
> 期望态是"人设置的意图"，观测态是"系统看到的事实"。混淆二者是运维事故的常见来源。

---

## 9. 规则汇总

| 编号      | 规则                                                                         |
| --------- | ---------------------------------------------------------------------------- |
| **LF-01** | 版本状态与部署状态互不推导；二者不一致即 DR-2 漂移                           |
| **LF-02** | 探测成功不能把 `offline` / `unreachable` 拉回 `online`；恢复须由新鲜心跳触发 |
| **LF-03** | 平台不因观测不可用自动改期望态；自动摘流用权重调整实现                       |
| **LF-04** | 能力漂移不自动修复，但必须在 `run` 之前阻断                                  |
| **LF-05** | 配置漂移靠智能体主动拉取收敛；平台不推送配置变更                             |
| **LF-06** | 期望态写操作必须走平台并写审计；绕过平台的写按事故处理                       |
| **LF-07** | 发布新版本时旧版本自动转 `deprecated`（不转 `retired`）                      |
| **LF-08** | 灰度终态必须是"单一版本 weight=100，其余 disabled"                           |
| **LF-09** | 仍被 `enabled` 部署引用的版本**不自动**转 `retired`；先告警再摘流            |
| **LF-10** | 软删除只级联"失效"，不物理删除；物理删除只由保留期作业执行                   |
| **LF-11** | 清理作业只删除终态数据                                                       |
| **LF-12** | 期望态与观测态必须分别展示、分别着色                                         |
