# ADR-0003：主存储使用 PostgreSQL 16 而非图数据库 Neo4j

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：ADR-0009、ADR-0013、[../conflict-ledger.md](../conflict-ledger.md)、[../data/database-ddl.sql](../data/database-ddl.sql)

## 背景

AgentVisor 的核心对象天然带图结构：`项目 → 环境 → 智能体 → 能力 → 依赖`。控制台需要把它渲染成拓扑图，`docs/contracts/openapi.yaml` 的 `Topology` schema 已经把这种结构固化为契约——`TopologyNode.type` 枚举 `project / environment / agent / capability / dependency`，`TopologyEdge.kind` 枚举 `deploys / invokes / depends_on`。

因此选型问题不是"要不要存图"，而是"图的边要不要放在专门的图数据库里"。

`docs/_archive/keshihua.md` §3 早已把这个问题提出并给出了倾向性答案：「拓扑数据 | 初期 **PostgreSQL 递归 CTE**，二期 **Neo4j** | 项目-智能体-能力-依赖是图，但初期规模小，PG 够用」。`docs/_archive/luodijianyi.md` 的关键决策点表进一步收敛为：「阶段 3 | 拓扑存储 | 初期 PG，超千节点再评估 Neo4j」。落地路线阶段 3 的验收标准是「拓扑图 500 节点内流畅（≥30fps）」。

旧设计中还有两处未落地、必须由本决策一并解决：

1. **依赖边此前根本没有存储**。C-25 裁决新增了 `agent_dependencies` 表，`kind ∈ {runtime_dep, business_dep}`、`source ∈ {manifest, observed}`，来源分别是 Manifest 声明与调用链自动反填。若采用图数据库，边会落在图库里，而节点（智能体、部署、版本、凭证）落在关系库里，**同一份拓扑被劈成两处存储**。
2. **多租户隔离必须落在同一个引擎里**。C-10 裁决要求所有业务表带 `tenant_id` 并用 PostgreSQL RLS 兜底。RLS 是 PostgreSQL 的能力，不是"任何数据库都能照搬"的通用概念；若引入 Neo4j，图库侧需要另建一套租户过滤机制，两套隔离机制的行为差异会成为新的越权面。

因此本决策要回答的是：**在多租户 + 强约束 + 图展示这三重需求下，主存储选什么**。

## 决策

使用 **PostgreSQL 16** 作为 AgentVisor 的唯一主存储。**不引入 Neo4j 作为图存储**。拓扑图所需的节点与边全部由 PostgreSQL 承载，查询使用递归 CTE（`WITH RECURSIVE`）与关系表 JOIN 完成。

具体地：

| 关注点     | 落地方式                                                              | 依据                                                                                               |
| ---------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 主存储引擎 | PostgreSQL 16，单库承载全部业务数据                                   | [../data/database-ddl.sql](../data/database-ddl.sql) 头部「AgentVisor 数据库 DDL (PostgreSQL 16)」 |
| 拓扑边存储 | `agent_dependencies` 表，`id` 前缀 `adp_`                             | C-25、C-61                                                                                         |
| 拓扑边类型 | `kind ∈ {runtime_dep, business_dep}`，`source ∈ {manifest, observed}` | C-25                                                                                               |
| 多租户隔离 | 全表 `tenant_id` + PostgreSQL RLS                                     | C-10、ADR-0009                                                                                     |
| 拓扑查询   | 递归 CTE 从 `agent_deployments` / `agent_dependencies` 展开节点与边   | `docs/_archive/keshihua.md` §3                                                                     |

### 一、表达式唯一索引：大小写不敏感的唯一性

名称唯一性在平台上是**租户级**的，且必须大小写不敏感——否则 `Review-Agent` 与 `review-agent` 会被注册为两个目录对象，而用户在控制台上看不出区别。Manifest 规则 R-10 明确表达为 `unique(tenant_id, lower(agent.name))`，对应错误码 `20005 AGENT_NAME_CONFLICT`。

关键约束是：**表达式唯一索引不能用表约束声明**。`UNIQUE (tenant_id, lower(name))` 在 `CREATE TABLE` 的约束语法里无法表达，因为约束形式只接受列引用，不接受任意表达式。PostgreSQL 的解法是唯一索引：

```sql
CREATE UNIQUE INDEX uq_projects_tenant_name ON projects (tenant_id, lower(name));
CREATE UNIQUE INDEX uq_agents_tenant_name ON agents (tenant_id, lower(name));
```

DDL 中这两行上方都留有注释「名称唯一性作用域为租户，且大小写不敏感（表达式唯一索引不能用表约束声明）」。

这一条直接决定了选型：**Neo4j 的唯一性约束只能施加在节点属性上，无法对 `lower(name)` 这类表达式施加**。迁到图库后，"租户内名称大小写不敏感唯一"要么退化为应用层检查（并发下会破），要么退化为大小写敏感唯一（与 R-10 冲突）。PostgreSQL 用一条索引声明就精确表达了这个业务规则，且并发下的冲突由索引本身检测，不会出现两个请求同时通过检查。

### 二、部分唯一索引：软删除与灰度共存

平台有两条互相纠缠的唯一性需求：

1. **软删除**：`agents.deleted_at`、`projects.deleted_at`、`agent_deployments.deleted_at` 允许记录被"删除"，但历史数据必须保留（`call_records` 通过 `deployment_id` / `version_id` 外键指向它们）。
2. **灰度共存**：同一 `(project, environment, agent)` 下必须能同时存在多个 `enabled` 部署，各自 `weight` 不同，用于加权随机分流（C-21）。

需求 1 要求"已删除的记录不再参与唯一性"，需求 2 要求"同一版本在同环境不能被部署两次，但不同版本可以"：

```sql
CREATE UNIQUE INDEX uq_agent_deployments_active
  ON agent_deployments (tenant_id, project_id, environment_id, agent_id, version_id)
  WHERE status <> 'deleted';
```

这条**部分唯一索引**同时表达了两件事：键中包含 `version_id` 因而允许同环境多版本共存（灰度前提），谓词 `WHERE status <> 'deleted'` 因而让软删除的记录自动退出唯一性约束。

同类写法在 DDL 中大量出现：`idx_agent_deployments_route ... WHERE status = 'enabled'`（路由候选集）、`idx_cred_inbound_agent ... WHERE status = 'active'`、`idx_event_outbox_pending ... WHERE status IN ('pending','failed')`、`idx_projects_tenant ... WHERE deleted_at IS NULL`。

**图数据库没有部分索引这一等价物**。Neo4j 的唯一性约束是节点属性上的全量约束，不支持"仅对满足某谓词的节点生效"。迁过去要么保留所有软删除记录并把唯一性检查搬到应用层（并发不安全），要么物理删除记录（与"所有写操作 100% 审计"以及 `call_records` 的外键引用直接冲突）。

### 三、CHECK 约束：枚举取值域下沉到数据库

C-48 裁决：所有枚举列加 CHECK 约束，**不使用 PG ENUM 类型**——理由是 PG ENUM 加值需要 `ALTER TYPE`，迁移成本高且锁表。

DDL 中几乎每个枚举列都带 CHECK，且这些 CHECK 的取值域与 [../glossary.md](../glossary.md) §3 的状态表、Manifest 的枚举、契约的枚举**逐项对齐**：

| 列                                 | CHECK 取值                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `agent_deployments.status`         | `draft / registering / enabled / disabled / deprecated / deleted`（期望态）                             |
| `agent_instances.health_status`    | `unknown / healthy / degraded / unhealthy / unreachable`（观测态）                                      |
| `agent_deployments.runtime_status` | `online / degraded / offline / disabled / unknown`（派生态）                                            |
| `agents.status`                    | `active / archived / deleted`                                                                           |
| `agent_versions.status`            | `active / deprecated / retired`                                                                         |
| `agent_dependencies.kind`          | `runtime_dep / business_dep`                                                                            |
| `call_records.result`              | `success / biz_error / timeout / rejected / adapter_error / platform_error`                             |
| `tasks.status`                     | `pending / running / succeeded / failed / canceled / timeout`                                           |
| `alert_rules.metric`               | `error_rate / p99_latency_ms / qps / heartbeat_lost / offline_duration_sec / inflight / task_fail_rate` |

冒烟测试 T3、T5、T8 逐条验证了这些约束会真正拒绝脏值：T3 写入 `deployment.status = 'online'` 被拒（期望态不含 `online`），T8 写入 `instance.health_status = 'offline'` 被拒（观测态不含 `offline`），T5 写入 `alert_rules.metric = 'cpu_usage'` 被拒。

**这一条是选型的决定性因素之一**。Neo4j 的节点属性同样没有 CHECK 约束能力——脏值只能靠应用层拦截。一旦应用层漏了一处，脏枚举就会进入图库，并且由于图库通常不做租户级行级隔离，脏数据的影响面更大。PostgreSQL 的 CHECK 约束是最后一道防线，与 C-48 的裁决完全一致。

### 四、RLS：租户隔离必须是"关不掉"的

C-10 裁决要求：所有业务表强制带 `tenant_id`；RLS 兜底策略为 `tenant_id = current_setting('app.tenant_id', true)`；应用层所有仓储方法首参强制 `ctx: RequestContext`。

DDL 第 11 节用一段 `DO $$ ... FOREACH t IN ARRAY ARRAY[...]` 动态循环，对 22 张业务表统一执行：

```sql
EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
EXECUTE format(
  'CREATE POLICY %I ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)) '
  'WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))',
  'p_' || t, t
);
```

`current_setting` 的第二个参数为 `true` 表示"未设置时返回 NULL 而不是抛错"，策略不匹配任何行 → 查询返回空集（**fail-closed**）。

**RLS 是 PostgreSQL 的引擎级能力**。Neo4j 没有等价的行级安全机制，多租户隔离必须完全依赖应用层的 Cypher 查询前缀，一旦漏写就是跨租户泄漏，而且图遍历（`MATCH (a)-[:DEPENDS_ON]->(b)`）极容易在某个变体里丢掉过滤条件——图查询的写法组合空间远大于单表 SQL。

引入第二个存储引擎还意味着**第二套租户模型**：PostgreSQL 侧的 `tenant_id` 与图库侧的租户标签或节点属性必须保持一致，而跨引擎没有事务，两者的更新无法原子完成。详见"双写一致性问题"一节。

### 五、行锁：并发注册与灰度切换的正确性

平台的两个关键写路径都是"读-判-写"，必须依赖数据库的并发控制：

1. **并发注册同一智能体名**：两个请求同时注册 `review-agent`。正确行为是一个成功、另一个返回 `20005 AGENT_NAME_CONFLICT`。这依赖唯一索引在插入时对索引条目加锁并让第二个插入者等待后失败，而不是两个都通过应用层的"先查后插"。
2. **灰度权重切换**：`agent_deployments.weight` 的调整必须是一致的一组变更。同一 `(project, environment, agent)` 下多条 `enabled` 部署的权重需要同时生效，否则路由会命中一个权重之和不为 100% 的中间态。

PostgreSQL 提供 `SELECT ... FOR UPDATE` 行级排他锁与 `SELECT ... FOR UPDATE NOWAIT` / `SKIP LOCKED` 的非阻塞变体，足以在事务内锁住目标行完成读-判-写。同时，`agent_deployments` 的唯一索引与 `uq_agent_deployments_active` 在并发插入时提供索引级冲突检测，冒烟测试 T2 验证了"同版本重复部署被唯一索引拒绝"。

**Neo4j 提供的是节点级锁与事务隔离，但不提供 PostgreSQL 那种"同一租户内按业务键串行化"的能力**——因为图的键是节点身份，不是"租户 + 名称"这样的逻辑唯一键。若把智能体注册搬进图库，唯一性检查必须回到应用层的"先查后插"，并发窗口即刻出现。

### 六、JSONB + GIN：半结构化数据不另开存储

平台有大量半结构化数据需要存储与查询，且它们的**查询方式是可预测的**：

| 位置                                          | 用途                                 |
| --------------------------------------------- | ------------------------------------ |
| `agent_versions.manifest`                     | Manifest 全文，**唯一真源**（C-49）  |
| `capabilities.input_schema` / `output_schema` | 能力的 JSON Schema                   |
| `agent_deployments.config`                    | 部署配置                             |
| `agent_config_items.value_json`               | 6 层配置继承中的单层配置值           |
| `call_records.meta`                           | 调用元数据                           |
| `audit_events.detail`                         | 审计详情                             |
| `event_outbox.payload`                        | 事件负载                             |
| `orchestrations.dsl`                          | 编排 DSL                             |
| `orchestration_executions.node_states`        | 执行态镜像（从 Temporal Query 读回） |
| `agent_health_evidence.detail`                | 健康证据详情                         |

PostgreSQL 用 `JSONB` 存储它们，并配合索引扩展：

```sql
CREATE EXTENSION IF NOT EXISTS btree_gin;   -- JSONB 索引
CREATE EXTENSION IF NOT EXISTS pg_trgm;     -- 名称模糊搜索
CREATE INDEX idx_agents_tags ON agents USING gin (tags);
```

`btree_gin` 让 `jsonb` 与标量类型可以共用一个 GIN 索引，使"按 JSONB 内部键值 + 其他列"组合条件可用 GIN/B-tree 组合索引命中；`pg_trgm` 支持名称的模糊匹配与三元组索引。

**关键点**：`agent_versions.manifest` 是 Manifest 的唯一真源，`capabilities` 表只是**派生索引**（同事务重建，表注释写明"可由 agent_versions.manifest 重建，禁止直接写"，见 C-49）。这意味着同一份数据在库中有两种物理形态，但**只有一种是真源**。这种"一份真源 + 可重建派生索引"的模式，天然要求两种形态处在**同一个事务、同一套约束、同一套租户策略**之下。如果真源在 PostgreSQL 而派生索引在图库，重建就变成跨引擎同步，派生索引随时可能落后于真源。

图数据库擅长的是"属性之间没有固定形状、需要沿边自由遍历"的场景。本平台的半结构化数据形状是**固定的**——Manifest 的字段由 JSON Schema 约束，编排 DSL 由 `orchestration.schema.json` 约束，它们的结构是契约的一部分而非自由演化。

### 七、拓扑图为什么不自己做图存储

这是本决策最需要论证的部分。拓扑图**看起来**是最适合图数据库的场景，但三个具体事实否掉了它：

**事实一：拓扑边的量级小。** 拓扑的边来自两个来源：

- `business_dep`：Manifest 的 `dependencies[]` 声明，最多 50 条（`agent-manifest.schema.json` 中 `dependencies` 的 `maxItems` 为 50）；
- `runtime_dep`：调用链自动反填，来源于 `call_records` 中已发生的实际调用。

而节点侧，落地路线阶段 3 的验收标准是「拓扑图 500 节点内流畅（≥30fps）」，`docs/_archive/luodijianyi.md` 明确把 Neo4j 的引入阈值设为「超千节点再评估」。在千级节点、十万级边的规模上，PostgreSQL 的递归 CTE 完全可以支撑——拓扑查询是一次性的只读展开，而不是高 QPS 的图遍历服务。

**事实二：拓扑的读放大已被 PostgreSQL 覆盖。** 拓扑图的节点需要携带状态（`online / degraded / offline`）、QPS、错误率、P99 延迟（`AgentSummary` 的字段），这些数据来自 `agent_deployments.runtime_status`、`agent_instances.health_status` 以及指标查询。图数据库无法自己拥有这些状态——它必须从关系库同步过去。而同步是一次写放大（每次状态变化都要写图库），换来的是读时少几次 JOIN。用一次写放大换几次 JOIN，在千级节点规模上是明确的负收益。

更关键的是：**状态的权威在 PostgreSQL**。期望态在 `agent_deployments.status`，观测态在 `agent_instances.health_status`，派生态 `runtime_status` 由两者合成（详见 ADR-0005）。若图库也要维护一份节点状态，就出现了两个状态权威——这与 C-05 裁决的"期望态/观测态二分"是同一类问题，只是搬到了图上。

**事实三：双写一致性问题无法回避。** 引入图库后，`agents`（节点）与 `agent_dependencies`（边）分散在两个引擎，任何一次"新增依赖"都是跨引擎写：PostgreSQL 提交成功后，图库写失败怎么办？图库写成功后、PostgreSQL 回滚怎么办？跨引擎没有分布式事务，只能靠补偿 + 对账。而拓扑边的语义还依赖 `agent_dependencies.kind ∈ {runtime_dep, business_dep}` 与 `source ∈ {manifest, observed}` 的区分——`runtime_dep` 是从调用记录反填出来的，本身就带有"最终一致"的语义；把它与 `business_dep` 放进同一个跨引擎一致性模型，会把"可容忍延迟"和"不可容忍不一致"混为一谈。

**结论**：拓扑图不是"图数据库问题"，而是"一次只读展开 + 状态来自关系库"的读模型问题。PostgreSQL 的递归 CTE 正是为此设计的。图数据库在这里提供的是**写放大与一致性成本**，而没有提供实际收益。

### 八、不引入第二存储引擎的连带影响

本决策同时确定：AgentVisor 的持久化层**只有 PostgreSQL**。缓存、限流计数、消息队列等属于运行时中间件，不属于"存储引擎"，其选型在各自 ADR 中讨论，不在本决策范围内。

## 备选方案

### 方案 A：PostgreSQL 16 单一主存储（选定）

- **优点**：表达式唯一索引、部分唯一索引、CHECK 约束、RLS、行锁、JSONB + GIN、递归 CTE 全部原生可用，一套租户策略覆盖全部数据；节点与边同库同事务，拓扑无一致性问题；`manifest` 真源与 `capabilities` 派生索引同事务重建；运维面小（一个引擎、一套备份、一套权限模型）。
- **缺点**：拓扑多层展开依赖递归 CTE，深层图上的查询写法比 Cypher 冗长；没有内置的图算法库（最短路径、中心度等），需要手写或用 SQL 递归实现；`JSONB` 深层路径查询在超大数据量下不如图属性访问直观。
- **否决原因**：无（选定）。

### 方案 B：PostgreSQL + Neo4j 双存储

- **优点**：复杂图查询（多跳路径、最短路径、影响面分析）表达力强；节点属性访问直观；图算法库开箱可用。
- **缺点**：**双写一致性无法保证**——节点与边分属两库，无跨引擎事务，失败后需要补偿与对账；**租户隔离要实现两遍**——PostgreSQL 侧有 RLS，图库侧没有任何等价物，只能靠应用层在 Cypher 中过滤，而图遍历写法组合空间大，漏写即越权；**枚举约束要实现两遍**——图库无 CHECK 约束；**唯一性规则要实现两遍**——表达式唯一索引 `lower(name)` 与部分唯一索引 `WHERE status <> 'deleted'` 在图库无等价物；**状态权威分裂**——`runtime_status` 的合成结果需要复制到图库；**写放大**——每次状态变化、每次调用反填都要写两处。
- **否决原因**：把一套完整且已验证的隔离与约束体系（RLS + CHECK + 部分/表达式唯一索引，冒烟测试 T2/T3/T4/T5/T8 与 RLS-1 ~ RLS-9 逐条覆盖）换成两套需要从零实现的弱化版本，换来的图查询能力在千级节点规模上用不到。`docs/_archive/keshihua.md` §3 自己给出的分期结论是"初期 PG，二期 Neo4j"，而二期的前置条件（超千节点）在本决策的规模目标下并未成立。

### 方案 C：Neo4j 作为唯一主存储

- **优点**：拓扑查询是原生能力，图表达力最强；节点属性无 JOIN 开销。
- **缺点**：**放弃 PostgreSQL 的全部约束能力**——CHECK、部分唯一索引、表达式唯一索引、RLS 全部需要自行实现并落到应用层，隔离强度显著下降；`manifest` 的 JSON Schema 校验与存库的原子性需要额外设计；`call_records` 这类高写入量的时序数据放在图库并不合适；团队需要同时维护 Cypher 与 SQL 两套心智模型，而平台契约（Manifest / DSL）是 JSON Schema 描述的，映射到图模型是额外的翻译层。
- **否决原因**：与本项目"契约优先、约束下沉、强租户隔离"的核心取向正面冲突。平台的卖点是治理与合规，图数据库在这些维度上提供的是更弱的保证。

### 方案 D：PostgreSQL + 独立的拓扑缓存库（图友好的内存/图存储）

- **优点**：保留 PostgreSQL 作为唯一真源，同时把拓扑读模型单独物化，读性能与查询表达力都不牺牲。
- **缺点**：引入第二个真源之外的存储，需要定义刷新时机与失效策略；拓扑数据本身派生自 `agents` / `agent_deployments` / `agent_dependencies` / `agent_instances`，物化后必然存在滞后，而拓扑图上的状态灯要求实时（`docs/_archive/luodijianyi.md` 阶段 3 验收要求「智能体上下线 ≤ 5s 反映到控制台」）；运维与排障复杂度上升。
- **否决原因**：在千级节点规模下，"刷新滞后 5 秒"这个代价换来的读性能收益不足以覆盖其复杂度；阶段 3 的实时性验收标准恰恰与物化缓存相冲突。

## 影响与后果

### 正面

- **唯一隔离体系**：RLS 覆盖 22 张业务表，策略形式统一，fail-closed（未设置 `app.tenant_id` 时查询返回空集），冒烟测试 RLS-1 ~ RLS-9 逐条验证。
- **唯一性规则落在索引上**：租户内名称大小写不敏感唯一（C-06、R-10）、同环境多版本共存且软删除自动退出约束（C-21）——两条都是并发正确性的基础。
- **枚举取值域有数据库兜底**：C-48 的裁决可以真正执行，冒烟测试 T3/T5/T8 证明脏值写不进去。
- **拓扑无一致性问题**：节点与边同库同事务，`agent_dependencies` 与 `agents` / `agent_deployments` 的 JOIN 不存在跨引擎延迟；`runtime_dep` 的反填与 `business_dep` 的声明可以共存于同一张表、同一套约束。
- **派生索引可安全重建**：`capabilities` 表与 `agent_versions.manifest` 同事务重建（C-49），因为两者在同一事务边界内。
- **运维面收敛**：一个引擎对应一套备份、一套权限模型、一套 RLS 策略；排障时"数据在哪"永远只有一个答案。

### 负面 / 代价

- **递归 CTE 的表达力有限**：多层拓扑展开、环路检测、最短路径这类查询要用 SQL 写，比 Cypher 冗长且需要手工优化。编排 DSL 的 DAG 校验（O-01「图中不得有环」）在平台侧实现时必须显式做环检测，而不是交给图库。
- **索引是"有成本的资产"**：21 张表 × (主键 + 租户索引 + 业务索引 + 可能的唯一/部分索引) 的索引总量可观，写入放大随之而来。`call_records` 这种高写入表上挂了 4 个索引（`trace` / `project_time` / `agent_time` / `capability`），需要关注写入吞吐。
- **JSONB 的深度查询需要规划**：`manifest` / `dsl` 这类大 JSONB 的深层路径过滤在没有合适 GIN 索引时会退化为全表扫描，`btree_gin` 只能覆盖部分场景。
- **规模上限是显式的**：本决策默认拓扑规模在千级节点以内。超过该量级时，递归 CTE 的展开成本会显著上升，届时必须重新评估——但那是一个新的 ADR，而不是本 ADR 的隐含承诺。
- **放弃了图算法能力**：最短路径、中心度、影响面分析等需要在 SQL 中手工实现或预计算，短期不会出现在平台能力清单里。

### 后续需要做的

1. **在 `agent_dependencies` 上确认双向索引覆盖拓扑展开路径**：`idx_agent_dependencies_src` 与 `idx_agent_dependencies_tgt` 已存在（均以 `tenant_id, project_id` 打头），需用 `EXPLAIN ANALYZE` 在 1000 节点 / 10 万边的构造数据集上验证递归 CTE 展开耗时，并把这个耗时写进拓扑接口的验收标准。
2. **实现拓扑展开的单一仓储方法**：拓扑节点与边的组装必须收敛到一个仓储方法内（统一带 `ctx: RequestContext` 首参，由数据访问层注入 `SET LOCAL app.tenant_id`），避免多处手写 JOIN 时漏掉租户条件——RLS 是兜底而非唯一防线。
3. **为 `agent_dependencies` 补一条自环与重复边的防御**：`source_agent_id = target_agent_id` 与 `kind = 'business_dep'` 的组合应在写入侧拒绝（Manifest 侧已有 R-09 禁止自依赖，错误码 `20017 DEPENDENCY_INVALID`），数据库侧需补一条 CHECK 约束对齐。
4. **把"拓扑规模千级"写入容量基线**：在 `docs/data/database-ddl.sql` 的注释或数据字典中明确记录当前设计的规模假设与对应的重新评估阈值（`docs/_archive/luodijianyi.md` 的"超千节点再评估 Neo4j"），避免该判断随时间失去依据。
5. **建立拓扑展开的回归数据集**：构造包含 `runtime_dep` 与 `business_dep` 混合、跨项目边、软删除部署的固定数据集，纳入冒烟测试，防止拓扑查询在后续改动中漏掉 `status <> 'deleted'` 或 `kind` 过滤。
