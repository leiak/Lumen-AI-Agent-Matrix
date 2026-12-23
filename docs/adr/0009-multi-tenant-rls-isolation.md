# ADR-0009：多租户隔离——全表 tenant_id 与 PostgreSQL RLS 兜底

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：ADR-0003、ADR-0013、[../conflict-ledger.md](../conflict-ledger.md)、[../data/database-ddl.sql](../data/database-ddl.sql)、[../data/ddl-smoke-test.sql](../data/ddl-smoke-test.sql)

## 背景

AgentVisor 是多租户 SaaS 形态的平台。租户是最高隔离边界（DDL 中 `tenants` 表注释：「租户。平台最高隔离边界。」），其下的 `projects`、`agents`、`agent_versions`、`agent_deployments`、`call_records`、`tasks`、`audit_events` 等数据都属于特定租户。

C-10 裁决之前的旧设计没有可执行的隔离规则：文档里写着"多租户"，但没有任何机制能证明跨租户访问会被拒绝，也没有说明隔离由谁负责、在哪一层负责。这在旧 `doc/`（现已归档至 [`docs/_archive/`](../_archive/README.md)）的多篇文档中表现为：有的地方按 `tenant_id` 过滤，有的地方按 `project_id` 过滤，还有的地方直接按资源 id 查询——后者在 id 泄漏时等于没有隔离。

隔离实现有三个层次，需要明确划分：

| 层     | 手段                                                                      | 强度                 | 失效后果               |
| ------ | ------------------------------------------------------------------------- | -------------------- | ---------------------- |
| 应用层 | 仓储方法首参强制 `ctx: RequestContext`，由数据访问层注入 `tenant_id` 条件 | 弱（依赖每处都写对） | 漏写即越权             |
| 数据层 | 全表 `tenant_id` + PostgreSQL RLS 策略                                    | 强（引擎级）         | 需要正确连接角色       |
| 存储层 | 单库多 schema / 单库分实例                                                | 中                   | 迁移成本高，租户数不定 |

本决策的关键点在于：**应用层与数据层的关系必须是"并联"而不是"串联"**。如果 RLS 只是应用层过滤之后的额外一层，应用层漏写时 RLS 仍能兜住；如果 RLS 依赖应用层先设置好上下文才生效，则 RLS 只是重复劳动。

同时必须处理一个 PostgreSQL 特有的、且极易被忽视的硬性事实：**RLS 对超级用户与带 `BYPASSRLS` 属性的角色完全无效**。这意味着隔离的有效性最终取决于"应用用什么角色连库"这一条运维配置，而不是取决于 DDL。

C-64 是本轮交叉核对时新发现的冲突：旧文档认为 RLS 对不可见行的 `UPDATE`/`DELETE` 会抛异常，因此冒烟测试原本断言"跨租户 UPDATE 报错"。实测结论是**静默过滤**——语句成功执行、影响 0 行、不报错。这个差异直接影响应用层的设计：不能靠"影响行数为 0"来推断越权。

## 决策

采用**双层隔离**：`tenant_id` 全表冗余 + PostgreSQL Row Level Security 作为强制兜底，应用层 `ctx` 作为第一道防线。两条防线**并联**，任何一条单独失效都不会导致跨租户泄漏。

### 一、全表 tenant_id 冗余

DDL 头部把这条列为设计约束第 1 条：

> 除 `tenants` 外，所有业务表必须带 `tenant_id TEXT NOT NULL`。冗余存储换取"隔离可判定"，不依赖 JOIN 反推。

"不依赖 JOIN 反推"是关键：如果只在 `projects` 上存 `tenant_id`，那么查 `agents` 时要么 JOIN 反推（漏 JOIN 即全表可见），要么不 JOIN（无隔离）。冗余一列换取"每张表都能独立判定归属"，代价是存储冗余与写入时的一致性维护——后者由外键保证：`projects.tenant_id REFERENCES tenants(id)`、`agents.tenant_id REFERENCES tenants(id)` 等。冒烟测试 T6 验证了跨租户的 `tenant_id` 外键会被拒绝（`foreign_key_violation`）。

设计约束第 5 条与之配套：**唯一索引一律以 `tenant_id` 打头**，保证租户内唯一。DDL 中所有唯一索引都是这个形态：`uq_projects_tenant_name (tenant_id, lower(name))`、`uq_agents_tenant_name (tenant_id, lower(name))`、`uq_agent_deployments_active (tenant_id, project_id, environment_id, agent_id, version_id) WHERE status <> 'deleted'`、`uq_agent_versions` 与 `uq_orchestrations_name_version` 亦然（后者由 `agent_id` / `orchestration_id` 间接限定租户）。

**不启用 RLS 的表**只有两张，理由各不相同：

| 表                  | 原因                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `tenants`           | 它是隔离边界的**定义者**，本身不属于任何租户                                                               |
| `platform_settings` | 平台级配置（限流默认值、告警默认规则、保留期），DDL 注释明确「不带 tenant_id：属于平台自身，不是租户数据」 |

### 二、RLS 策略的形式

DDL 第 11 节用一段 `DO $$` 动态循环，对 22 张业务表统一执行三步：

```sql
EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
EXECUTE format(
  'CREATE POLICY %I ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)) '
  'WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))',
  'p_' || t, t
);
```

覆盖的 21 张表：`projects`、`environments`、`project_members`、`agents`、`agent_versions`、`capabilities`、`agent_instances`、`agent_deployments`、`agent_credentials_inbound`、`agent_credentials_outbound`、`agent_health_evidence`、`agent_dependencies`、`agent_config_items`、`call_records`、`tasks`、`audit_events`、`event_outbox`、`alert_rules`、`alerts`、`orchestrations`、`orchestration_executions`。

三个设计细节：

1. **`ENABLE` + `FORCE` 同时启用**。`FORCE ROW LEVEL SECURITY` 的作用是让**表属主**也受策略约束——默认情况下表属主绕过自己的策略，`FORCE` 关闭这个后门。
2. **`USING` 与 `WITH CHECK` 使用同一表达式**。`USING` 控制"哪些行可见/可改"，`WITH CHECK` 控制"写入的行必须满足什么"。两者都基于 `tenant_id = current_setting('app.tenant_id', true)`，因此跨租户的 `INSERT` 会被 `WITH CHECK` 直接拒绝（冒烟测试 RLS-3 验证了这一点：报错信息包含 `row-level security`）。
3. **`current_setting` 的第二个参数为 `true`**。DDL 注释写明：这表示"未设置时返回 NULL，而不是抛错"。策略比较 `tenant_id = NULL` 结果为 NULL（不为真），因此**不匹配任何行** → 查询返回空集。这是 **fail-closed** 语义：忘记设置租户上下文的后果是"查不到数据"，而不是"查到全部数据"。

### 三、租户上下文的设置方式：必须用事务内局部作用域（SET LOCAL）

DDL 注释写明：

> 数据访问层在每次借出连接后执行：`SELECT set_config('app.tenant_id', $1, true);`
> 第三个参数 `true` 表示"仅当前事务"（等价于 `SET LOCAL`）。
> 注意它需在事务内生效，连接池借出后应保证事务边界。

**必须使用事务内局部作用域而不是会话级 `SET`。** 二者的差别在连接池下是决定性的：

| 写法                                     | 生命周期                     | 后果                                                                                                     |
| ---------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| `set_config('app.tenant_id', $1, true)`  | 仅当前事务，事务结束自动恢复 | 连接归还后上下文自动清除，可安全复用                                                                     |
| `set_config('app.tenant_id', $1, false)` | 整个会话，直到显式 RESET     | 连接归还后**上下文粘在连接上**，下一个租户借到这条连接时会继承上一个租户的可见范围——**静默的跨租户泄漏** |

> **实现注记（必读）**：PostgreSQL 的 `SET` 是 utility 语句，**不接受参数占位符**——
> 写成 `SET LOCAL app.tenant_id = $1` 会直接报语法错误。
> 因此**参数化**场景下必须用 `set_config(name, $1, true)`；
> 只有在**字面量**场景（运维手册里手写 SQL）才可以用 `SET LOCAL app.tenant_id = 'tn_XXXX';`。
> 两种写法的作用域语义完全一致。

因此平台强制两条运行期规则：

- 数据访问层在**事务内**借出连接后立即执行 `SELECT set_config('app.tenant_id', $1, true)`，事务边界由连接池的借还协议保证；
- 任何代码路径都**禁止**使用会话级（`is_local = false`）`set_config` 或 `SET` 设置 `app.tenant_id`。

`SET LOCAL` 必须在事务内才有意义，这意味着**每一次数据访问都必须发生在事务内**。这不是"最好有事务"，而是"隔离机制依赖事务"——没有事务就没有 `SET LOCAL`，没有 `SET LOCAL` 就没有租户上下文，没有上下文就是 fail-closed 的空结果。这条硬性依赖必须由数据访问层统一保证（ADR-0013 对 ORM/查询层的要求即源于此）。

### 四、硬性前提：应用角色必须是 NOSUPERUSER NOBYPASSRLS

**这是本决策中最容易被忽略、后果最严重的一条。**

PostgreSQL 的硬性事实：**超级用户与带 `BYPASSRLS` 属性的角色始终绕过 RLS，即使表上已经启用了 `FORCE ROW LEVEL SECURITY`。**

DDL 在 RLS 段之后用醒目的注释记录了实测结论：

> !!! 关键前提：RLS 对超级用户无效 !!!
> PostgreSQL 规定超级用户与带 BYPASSRLS 属性的角色**始终绕过** RLS，即使表上启用了 FORCE ROW LEVEL SECURITY。
> 实测结论（见 VERIFICATION.md）：以 postgres（超级用户）连接时，跨租户查询仍能读到全部行 → 隔离形同虚设。
> 因此应用连接角色必须满足：NOSUPERUSER + NOBYPASSRLS。
> 迁移脚本与运维排障可用超级用户连接，但需自行保证不遗漏 tenant_id 条件。

因此 DDL 第 12 节创建了专用应用角色：

```sql
CREATE ROLE visor_app LOGIN PASSWORD 'CHANGE_ME_IN_DEPLOY' NOSUPERUSER NOBYPASSRLS;
```

并配套 `GRANT USAGE ON SCHEMA public`、表与序列的 `GRANT SELECT, INSERT, UPDATE, DELETE`、`ALTER DEFAULT PRIVILEGES`（使迁移脚本新建的表自动授权给 `visor_app`）。

**运维后果**：应用服务的连接串必须使用 `visor_app`（或其等价角色），**不得使用 `postgres` 或其他超级用户**。用超级用户跑应用，RLS 整套机制会静默失效——所有隔离测试仍然通过（因为测试用 `SET ROLE visor_app` 降权执行），但生产环境毫无保护。

DDL 同时划定了例外边界：迁移脚本与运维排障可以使用超级用户连接，但**必须自行保证不遗漏 `tenant_id` 条件**——也就是说，在超级用户会话里，应用层的第一道防线是唯一有效的防线。

### 五、UPDATE/DELETE 对不可见行是静默过滤，不是报错

C-64 裁决明确了这一 PostgreSQL 行为：

- **可见性过滤是"看不见"而非"看得见但被拒绝"**。RLS 的 `USING` 子句先把不可见行从结果集里去掉，再执行 `UPDATE`/`DELETE`。语句**成功执行、影响 0 行、不抛异常**。
- 只有 `INSERT`（以及 `UPDATE` 的新行值）会被 `WITH CHECK` **拒绝并报错**（冒烟测试 RLS-3 验证的就是这一条）。

因此冒烟测试的写法随之改变：

| 用例                | 旧写法（错误） | 现写法（正确）                                                                    |
| ------------------- | -------------- | --------------------------------------------------------------------------------- |
| RLS-4 跨租户 UPDATE | 断言抛出异常   | 执行 UPDATE 后**切回属主租户**，断言「目标行未被改动」（`display_name` 仍为原值） |
| RLS-5 跨租户 DELETE | 断言抛出异常   | 执行 DELETE 后**切回属主租户**，断言「目标行仍在」（`count = 1`）                 |

**应用层硬性规则：不得依赖"影响行数为 0"来推断越权。**

这条规则的理由很直接：影响 0 行至少有五种原因——目标不存在、目标属于其他租户、被软删除（`status = 'deleted'`）、被部分索引的谓词排除、或者确实没匹配到。把这五种情况混为一谈，会导致两种错误：把"别的租户的数据"当成"不存在"返回 `10004 NOT_FOUND`（掩盖了越权尝试，不写审计），或者把"确实不存在"当成"越权"返回 `40003 TENANT_FORBIDDEN`（误报并触发无谓的告警）。

因此平台要求：**跨租户访问的判定必须在查询之前完成归属校验**，而不是在写入之后看影响行数。归属校验的方式是：先按 `id` 查目标记录的 `tenant_id`（该查询本身受 RLS 约束，只能看到本租户的行），再与 `ctx.tenant_id` 比对。

### 六、应用层第一道防线：RequestContext

RLS 是兜底，应用层仍必须主动过滤。两层的关系是：

| 场景                         | 应用层 `ctx` 过滤 | RLS 兜底                             |
| ---------------------------- | ----------------- | ------------------------------------ |
| 正常路径                     | 生效              | 生效（结果一致）                     |
| 应用层漏写 `WHERE tenant_id` | 失效              | **仍然生效**，查询自动收敛到本租户   |
| 应用层忘记设置租户上下文     | 失效              | 生效但 fail-closed（返回空集）       |
| 应用层写错 `ctx.tenant_id`   | 过滤到错误租户    | 同步放行错误租户（**两者一致地错**） |
| 用超级用户连接               | 有效              | **失效**                             |

只有最后一行是真正危险的组合，其余各行都有至少一道防线拦截。这正是"并联优于串联"的含义。

DDL 注释明确要求：「应用层：Repository 方法首参强制 `ctx: RequestContext`，由数据访问层统一注入 `tenant_id` 条件。」**首参强制**意味着调用方无法遗漏——忘记传上下文在编译期就是错误，而不是运行时的隐蔽 bug。

### 七、跨租户命中的审计

C-10 裁决要求「跨租户命中写审计」。对应的错误码是 `40003 TENANT_FORBIDDEN`（HTTP 403），其 description 明确写：「跨租户访问被拒绝。触发时写审计事件 `action=permission.change`。」

审计写入 `audit_events` 表，该表本身也在 RLS 覆盖列表内（同样带 `tenant_id`）。这意味着跨租户审计事件必须写入**被访问的租户**还是**发起方租户**，需要明确约定。本决策规定：写入发起方租户（`ctx.tenant_id`），因为审计事件记录的是"某主体做了一次越权尝试"，其归属是行为主体而非被访问对象。

## 备选方案

### 方案 A：仅应用层过滤（WHERE tenant_id = ?）

- **优点**：实现简单，无数据库角色管理；无 RLS 的性能开销（RLS 会给每行加谓词判断）。
- **缺点**：**隔离强度等于代码正确率**。任意一处漏写 `WHERE` 即跨租户泄漏，且这类缺陷不会报错、不会崩溃，只表现为"数据串了"，极难在测试中发现。旧设计正是这一状态（C-10 裁决的对象）。
- **否决原因**：无法提供"关不掉"的保证，而多租户 SaaS 的隔离必须是默认安全而非默认不安全。

### 方案 B：每租户独立数据库 / 独立 schema（硬隔离）

- **优点**：隔离强度最高，备份与恢复可按租户粒度；单租户故障不影响其他租户；删租户即删库。
- **缺点**：租户数量不定，schema/库的生命周期管理、连接路由、迁移执行（必须对 N 个库跑一遍）都成为运维负担；跨租户查询（平台运营视图、跨租户告警路由）需要额外的汇总通道；`platform_settings` 这类平台级数据无处安放；租户数上千后迁移耗时会失控。
- **否决原因**：与"平台侧统一限流、统一告警、统一审计"的运营需求冲突，且迁移成本随租户数线性增长。本项目的租户是**逻辑隔离单元**，不需要物理隔离。

### 方案 C：仅数据库层隔离（不写应用层过滤）

- **优点**：应用层代码简洁，不存在"漏写"。
- **缺点**：RLS 只在正确的连接角色下生效（超级用户绕过）；应用层无法给出"这条记录属于别的租户"这类业务判断（例如需要在注册时判断名称冲突是否来自他租户）；复杂的查询（多表 JOIN、聚合）在缺少显式租户条件时更难排查性能问题；且当应用层需要"先查归属再判断"时（如第五节所述）仍需显式租户条件。
- **否决原因**：与 C-10 裁决明确要求的"应用层所有仓储方法首参强制 `ctx: RequestContext`"直接冲突——两套并联优于只留一套。

### 方案 D：改用「视图 + 授权」隔离

- **优点**：不修改基表，可在视图上做过滤与列裁剪。
- **缺点**：每个租户一套视图或视图参数，连接池需要按租户切换视图或设置参数；视图上的写操作需要 `INSTEAD OF` 触发器或 `updatable view` 支持，复杂且易漏；`WITH CHECK` 语义在视图上不可用，跨租户 `INSERT` 无法被拒绝。
- **否决原因**：写路径的隔离能力弱于 RLS，且管理复杂度更高。

### 方案 E：把隔离下沉到应用框架的 ORM 多租户特性

- **优点**：开箱即用，无需手写策略。
- **缺点**：不同 ORM 的多租户实现语义不同（有的自动加过滤、有的只提供 scope），是否覆盖**所有**查询（包括原生 SQL、聚合、批量操作、JOIN）取决于具体 ORM 与使用方式；一旦有人绕过 ORM 直接写 SQL，隔离即失效——而本项目的 SQL 复杂度（表达式唯一索引、部分索引、递归 CTE、RLS 策略）注定会有绕过 ORM 的场景。
- **否决原因**：隔离的强度不应取决于"所有人都不写原生 SQL"。RLS 的兜底与 ORM 的便利不冲突，但兜底必须是引擎级的。

## 影响与后果

### 正面

- **隔离默认安全**：22 张业务表全部启用 `ENABLE` + `FORCE` RLS，策略基于 `current_setting('app.tenant_id', true)`，未设置上下文时 fail-closed。
- **越权写入被硬拒绝**：跨租户 `INSERT` 被 `WITH CHECK` 拒绝并报错（RLS-3），冒烟测试逐条验证。
- **越权修改不留痕迹**：跨租户 `UPDATE`/`DELETE` 被静默过滤，目标行不被改动（RLS-4、RLS-5）。
- **归属可判定**：全表冗余 `tenant_id`，任何一行都能独立判定归属，不依赖 JOIN 反推。
- **租户内唯一性有索引保证**：所有唯一索引以 `tenant_id` 打头，`uq_agents_tenant_name` 用 `lower(name)` 做到大小写不敏感且租户内唯一（C-06、R-10）。
- **隔离有可复现的验证**：冒烟测试 RLS-1 ~ RLS-9 在真实 PostgreSQL 上以应用角色执行，每条都是可执行断言而非文档描述。

### 负面 / 代价

- **RLS 有性能开销**：每行都要过一遍策略谓词，策略表达式中含 `current_setting` 函数调用，在高 QPS 的 `call_records` 这类大表上需要实测；缓解手段是所有业务索引都以 `tenant_id` 打头，使谓词能先由索引收敛。
- **必须用事务**：隔离机制依赖 `SET LOCAL`，`SET LOCAL` 依赖事务。任何"自动提交的单条查询"路径都会失去租户上下文（表现为查不到数据，而不是越权——方向是安全的，但功能是坏的）。
- **连接池行为成为安全属性**：会话级 `SET` 会导致上下文泄漏到后续借用者。连接池的重置策略（是否回滚事务、是否 RESET）从"性能调优项"升级为"安全项"。
- **超级用户是后门**：任何一条误配为超级用户的连接串都会让整套 RLS 静默失效，且不会有任何报错——这类故障只能靠连接串配置审查与冒烟测试（RLS-1 ~ RLS-9 必须以 `visor_app` 执行）来发现。
- **静默过滤的语义代价**：RLS-4/RLS-5 的行为让"跨租户 UPDATE 影响 0 行"与"目标不存在"不可区分，必须额外做归属校验才能给出正确错误码（`40003 TENANT_FORBIDDEN` vs `10004 NOT_FOUND`），这增加了每个写路径的代码量。
- **表属主也受约束**：`FORCE ROW LEVEL SECURITY` 使 DDL 属主无法"用特权绕开策略"，排障时不能临时切回属主视角查全量数据——必须显式切换 `app.tenant_id` 或使用超级用户连接并自行承担风险。

### 后续需要做的

1. **在部署配置中固定应用连接角色**：把应用服务的数据库连接串主体限定为 `visor_app`，并在启动自检中查询 `current_user` 与 `rolsuper` / `rolbypassrls`，发现为超级用户时**拒绝启动**而不是静默运行。
2. **在数据访问层封装唯一的租户上下文入口**：提供 `withTenant(ctx, fn)` 形式的唯一入口，内部负责"事务开始 → `SET LOCAL app.tenant_id` → 回调 → 事务提交/回滚"，并禁止在其他位置直接调用 `SET`（会话级）。
3. **在连接池回收路径上强制回滚**：连接归还前必须回滚未提交事务，确保 `SET LOCAL` 随事务结束失效；并在连接池的连接健康检查中断言 `current_setting('app.tenant_id', true) IS NULL`。
4. **为写路径补归属校验的统一实现**：提供 `assertOwned(ctx, resourceId)` 一类的公共断言，在返回 `40003 TENANT_FORBIDDEN` 之前完成归属判定，并写入 `audit_events`（`action = 'permission.change'`）；禁止以"影响行数为 0"作为越权判据。
5. **把 RLS-1 ~ RLS-9 纳入 CI 必过作业**：`docs/data/ddl-smoke-test.sql` 必须以 `SET ROLE visor_app` 执行（脚本已内置该切换），CI 中不得改用超级用户身份运行，否则测试会全部"通过"但毫无意义。
6. **用 `EXPLAIN` 校核 RLS 谓词与索引的匹配度**：对 `call_records`、`event_outbox` 一类大表验证 `tenant_id` 打头的索引能否在策略谓词下被有效利用；若出现全表扫描，需要补充覆盖索引而不是放宽策略。
