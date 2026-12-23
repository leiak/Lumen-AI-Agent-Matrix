# ADR-0013：数据库采用 SQL-first 版本化迁移与类型安全查询层

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：ADR-0003、ADR-0009、ADR-0012、[冲突裁决台账](../conflict-ledger.md)、[术语表](../glossary.md)、[DDL](../data/database-ddl.sql)、[DDL 冒烟测试](../data/ddl-smoke-test.sql)、[错误码唯一真源](../contracts/error-codes.yaml)

## 背景

AgentVisor 的数据模型已经在 [DDL](../data/database-ddl.sql) 中定型——PostgreSQL 16，22 张业务表加 `tenants` / `platform_settings`，每张表带 `tenant_id`、每张表启用 RLS、每个枚举列用 CHECK 约束、每个主键带 ID 前缀 CHECK。这份 DDL 不是"示意图"，它是**可以直接执行**的产物，并且已经配了可复现的冒烟测试 [ddl-smoke-test.sql](../data/ddl-smoke-test.sql)。

但 DDL 定型不等于"数据库访问方式"定型。这里有三类必须回答的问题：

**第一类：DDL 里出现了大量"不是通用 ORM 能表达"的东西。** 逐条核对现有 DDL：

| DDL 特征                                                       | 实例                                                                                                    | 通用 ORM 的表达力                       |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `DO $$ ... FOREACH t IN ARRAY ARRAY[...]` 动态块               | 第 11 节 RLS 段对 21 张表批量执行 `ENABLE` + `FORCE ROW LEVEL SECURITY` + `CREATE POLICY`               | 无法表达（需原始 SQL）                  |
| `ALTER DEFAULT PRIVILEGES`                                     | 第 12 节为 `visor_app` 授权未来新建表                                                                   | 无法表达（需原始 SQL）                  |
| `COMMENT ON TABLE/COLUMN`                                      | 几乎每张表都有，且承载裁决说明                                                                          | 部分 ORM 支持，但通常不与迁移同步       |
| `ALTER TABLE ... DROP CONSTRAINT IF EXISTS ... ADD CONSTRAINT` | `fk_agents_latest_version` 后置补外键（C-31 裁决）                                                      | Prisma 需手写 `@@` 迁移；TypeORM 需手写 |
| **表达式唯一索引**                                             | `CREATE UNIQUE INDEX uq_agents_tenant_name ON agents (tenant_id, lower(name));`                         | 多数 ORM 的 schema DSL 无法表达函数索引 |
| **部分唯一索引**                                               | `CREATE UNIQUE INDEX uq_agent_deployments_active ON agent_deployments (...) WHERE status <> 'deleted';` | Prisma 不支持；TypeORM 支持有限         |
| CHECK 约束（含复合 CHECK）                                     | 每个枚举列一条                                                                                          | Prisma 不支持；TypeORM 不支持           |
| RLS 策略                                                       | 21 张表各一条 policy                                                                                    | 均不支持                                |
| 三个扩展                                                       | `pgcrypto` / `btree_gin` / `pg_trgm`                                                                    | 需手工管理                              |

**第二类：RLS 与连接池之间存在一个硬性耦合。** DDL 第 11 节注释写明：策略基于 `current_setting('app.tenant_id', true)`，数据访问层在每次借出连接前执行 `SET LOCAL app.tenant_id = $1`；而 `SET LOCAL` **只在事务内生效**。这意味着连接归还池之前必须保证事务边界被正确收束，否则**下一个借用者会继承上一个租户的上下文**——这是跨租户数据泄露的最直接路径。C-10 把"超级用户与带 BYPASSRLS 属性的角色始终绕过 RLS"写成了硬性事实，应用角色必须是 `NOSUPERUSER NOBYPASSRLS`。

**第三类：派生索引要求写与重建同事务。** C-49 裁定 `agent_versions.manifest` 是唯一真源，`capabilities` 表是派生索引，可重建、**禁止直接写**，必须与 `agent_versions` 的写入**同事务**重建。任何提供"绕过事务直接写"或"自动级联写"能力的 ORM 都会破坏这条不变式。

此外还有一条策略层的裁决：**C-48 明确不使用 PG ENUM 类型**，理由是"加值需 `ALTER TYPE`，迁移成本高且锁表"。这条裁决本身就在说一件事——**枚举的演进必须由迁移文件显式表达**，而不是由某个 ORM 在运行时推断。这意味着"DDL 由 ORM 自动生成"这条路在本项目里被提前否决了。

## 决策

我们采用 **SQL-first 的版本化迁移**（纯 `.sql` 迁移文件 + 迁移 runner），配合 **类型安全的 TS 查询层**（SQL-first 风格，schema 由 DDL 派生，不反向生成 DDL）。

### 1. DDL 是唯一真源，迁移工具不得反向生成

- `docs/data/database-ddl.sql` 是数据模型的**唯一真源**。任何 ORM 都**不得**用实体定义反向生成 DDL、**不得**用 `synchronize` / `db push` 之类的自动同步去改表结构。
- ORM 的定位严格限定为：**类型安全的查询构造 + 参数绑定 + 事务边界管理**。它不拥有 schema。
- 数据库访问层错误统一映射为 `50004 DB_ERROR`（HTTP 500）。

### 2. 迁移形态：纯 `.sql` + 版本化 runner

- 迁移文件为**不可变的纯 SQL**，命名带版本号，按版本号顺序执行。
- 迁移 runner **必须能执行任意 SQL**：包括 `DO $$` 动态块、`ALTER DEFAULT PRIVILEGES`、`COMMENT ON`、表达式索引、部分索引、RLS 策略语句。凡是 runner 无法原样执行的语句，就不能写进迁移。
- runner 记录已应用版本，**不允许修改已应用的迁移文件**——已发布的迁移是不可变历史；修正只能新增一个版本。
- 迁移的**每个版本在一个事务内执行**（PostgreSQL 支持事务性 DDL），失败则整体回滚；`CREATE INDEX CONCURRENTLY` 一类不能进事务的语句需要单独的无事务迁移标记。
- DDL 与迁移中**不得携带租户上下文**：RLS 策略依赖 `app.tenant_id`，而 DDL 执行发生在没有租户上下文的连接上（`current_setting('app.tenant_id', true)` 未设置时返回 `NULL`，策略不匹配任何行 → fail-closed，见 DDL 第 11 节注释）。迁移期间连接必须使用**非 RLS 生效**的角色（即 DDL 注释所说"迁移脚本与运维排障可用超级用户连接，但需自行保证不遗漏 tenant_id 条件"）。
- 现有的 `docs/data/database-ddl.sql` 作为 **baseline 快照**：首个版本迁移承载其全部内容，此后每个变更一个增量版本。

### 3. 幂等种子数据

- 平台级配置种子（`platform_settings`）沿用现有写法：`INSERT ... ON CONFLICT (key) DO NOTHING`。`rate_limits.default` / `alert_rules.default` / `retention.default` 三条种子必须幂等可重放。

### 4. 枚举演进

- **不使用 PG ENUM 类型**（C-48）。所有枚举列用 CHECK 约束表达。
- 新增一个枚举值 = 一条增量迁移（`ALTER TABLE ... DROP CONSTRAINT <ck> ; ALTER TABLE ... ADD CONSTRAINT <ck> CHECK (... IN (...新值...))`），并在同一迁移内更新引用该枚举的代码与契约。
- CHECK 约束的**命名必须稳定**，因为 `DROP CONSTRAINT` 需要按名字删；现有 DDL 中的命名（如 `ck_environments_name`、`uq_agent_deployments_active`）即为后续迁移所依赖的契约。

### 5. 索引演进

- 新增索引一律走增量迁移，并同时评估是否需要用 `CONCURRENTLY`（大表上避免长时间持锁）。
- 表达式唯一索引（`lower(name)`）、部分唯一索引（`WHERE status <> 'deleted'`）、部分普通索引（`WHERE status = 'enabled'` / `WHERE status = 'active'` / `WHERE status IN ('pending','failed')`）都是**一等公民**，不受 ORM 限制。
- `JSONB` 字段（`manifest` / `config` / `payload` / `detail` / `meta` / `dsl` / `node_states`）与 `TEXT[]` 字段（`agents.tags`，配 `USING gin` 索引）由 `btree_gin` / `pg_trgm` 扩展支撑，扩展的创建与升级也在迁移中管理。

### 6. 与 RLS 的协作（硬性要求）

这一节是选型时**不可让步**的条件：

1. **每次借出连接后、任何业务 SQL 之前**执行 `SET LOCAL app.tenant_id = $1`。
2. 因为 `SET LOCAL` 只在事务内生效，**连接归还池之前必须保证事务已结束**（提交或回滚）。任何"自动提交 + 不回滚事务就放回池"的连接池行为都是**不可接受的**，因为它会让租户上下文泄漏到下一次借用。
3. 应用连接角色固定为 DDL 第 12 节创建的 `visor_app`：`NOSUPERUSER NOBYPASSRLS`。**不得**在应用运行时使用超级用户或带 `BYPASSRLS` 属性的角色连接业务库——PostgreSQL 规定这类角色**始终绕过** RLS，即使表上已 `FORCE ROW LEVEL SECURITY`。
4. **应用层不得依赖"影响行数为 0"判断越权**：RLS 对不可见行的 UPDATE / DELETE 是**静默过滤**（影响 0 行）而非报错（C-64）。因此越权判定必须靠**查询前的归属校验**（先按 `tenant_id` / `project_id` 查存在性），不能靠捕获异常，也不能靠检查受影响行数。
5. `SET LOCAL` 与租户上下文由**数据访问层统一注入**（对应 C-10 的"应用层所有仓储方法首参强制 `ctx: RequestContext`"），业务代码不得自行拼接 `tenant_id` 条件——两层防护互为补充，但**主防护是 RLS**。

### 7. 派生索引的同事务重建

- `capabilities` 表的写入路径唯一：读 `agent_versions.manifest` → 在**同一事务内**重建该版本的 `capabilities` 行。
- 禁止任何绕过事务直接写 `capabilities` 的路径（DDL 表注释："能力派生索引。由 manifest 同步重建，禁止直接写"）。
- 派生索引的重建失败必须使 `agent_versions` 的整体写入回滚，不允许出现"版本已写入、能力未索引"的中间态。

### 8. 时间与类型约定

- 所有时间列使用 `TIMESTAMPTZ`（DDL 注释"存 UTC"），默认值 `now()`。
- 主键统一为 `TEXT`，值格式 `<前缀>_<26位ULID>`，由**应用侧生成**（ULID 的字典序优势便于主键顺序写入）。
- `agent_health_evidence.id` 是唯一的例外：`BIGSERIAL` 主键（纯追加的证据表，无需可排序 ID）。

### 9. 冒烟测试作为迁移后的必过校验

- `docs/data/ddl-smoke-test.sql` 保持现有形态：每个用例是独立 `DO $$` 块，块内捕获异常并输出 PASS/FAIL，单个用例失败不中断整份脚本。
- 迁移后必须在真实 PostgreSQL 16 上跑这份脚本，作为 CI 必过作业。
- RLS 用例必须**以 `NOSUPERUSER NOBYPASSRLS` 角色执行**（脚本通过 `SET ROLE visor_app` 在同一会话内降权）。RLS-3 断言跨租户 INSERT 被 RLS 拒绝；RLS-4 / RLS-5 断言跨租户 UPDATE / DELETE 是**静默过滤**——切回属主租户视角断言"目标行未被改动 / 目标行仍在"。
- 行为用例 T1~T11 覆盖灰度共存、部分唯一索引、CHECK 约束、ID 前缀、外键等不变式，每次迁移后必须全绿。

### 10. 派生索引的重建时机

- `capabilities` 表的重建发生在 `agent_versions` 写入的**同一事务**内，触发点只有两处：注册接口写入新版本、版本状态变更（`active` / `deprecated` / `retired`）时刷新能力可见性。
- 重建采用**全量替换**语义：先删除该 `agent_version_id` 名下的全部 `capabilities` 行，再按 `manifest.capabilities[]` 逐条插入。由于 `capabilities` 有 `UNIQUE (agent_version_id, name)` 约束，重复插入会在事务内失败并回滚，不会产生"半份能力索引"。
- **禁止**增量打补丁式的重建——那会让派生索引与 `manifest` 的偏离逐步累积，而派生索引的价值恰恰在于"永远等于真源的投影"。

## 备选方案

### 方案 A：SQL-first 版本化迁移 + 类型安全 TS 查询层（Drizzle / Kysely 一类）

- **优点**：
  - **迁移能表达 DDL 里的全部东西**。`.sql` 文件是纯 SQL，runner 原样执行，`DO $$` 块、`ALTER DEFAULT PRIVILEGES`、`COMMENT ON`、表达式索引、部分索引、RLS 策略全部无损。
  - **真源唯一**。DDL 是真源，查询层只做类型安全与参数绑定，两边不争 schema，不存在"ORM 认为的表结构"与"数据库实际结构"两套事实。
  - **与 C-48 一致**。枚举用 CHECK、由迁移显式演进，与"不使用 PG ENUM"的裁决同向；ORM 的 `synchronize` 会试图用 ENUM 或应用层校验替换数据库约束，正是 C-48 要避免的。
  - **RLS 兼容性可控**。查询层不做任何隐式 schema 变更，`SET LOCAL app.tenant_id` 与事务边界的控制权完整保留在数据访问层手里。
  - **派生索引可同事务重建**。`capabilities` 的重建就是一段事务内的普通写操作，不存在 ORM 自动级联或延迟提交的风险。
  - 保留了手写 SQL 的全部表达力（CTE 用于拓扑查询、部分索引用于灰度路由），同时获得编译期字段名与类型的检查。
- **缺点**：
  - 表结构的类型定义需要**从 DDL 派生**并保持同步，多一道"DDL → TS 类型"的生成步骤（本仓库已有代码生成基础设施，见 ADR-0012，可复用）。
  - 查询层的抽象能力弱于全特性 ORM，复杂关联查询要手写 SQL 或手写查询构造。
  - 迁移 runner、类型生成、事务边界三件事都要自己接好，前期工程量比"装个 ORM"大。
- **否决原因**：不否决——这是本 ADR 的选定方案。

### 方案 B：TypeORM

- **优点**：
  - 装饰器 + 实体类的写法对 TypeScript 团队友好。
  - 迁移机制支持手写 SQL 迁移文件，与方案 A 的迁移部分诉求一致。
  - 生态成熟，文档与社区方案多。
- **缺点**：
  - **`synchronize` 是明确的陷阱**。TypeORM 的自动同步会依据实体定义反推 DDL，一旦有人误开，与手写 DDL 真源立刻冲突——而本项目的 DDL 里有 CHECK、表达式索引、部分索引、RLS，实体定义**根本无法完整表达**，同步的结果只会是"删掉了不该删的约束"。
  - **CHECK 约束与 RLS 策略不在实体定义里**，实体定义与数据库实际结构的差异永远存在，需要额外的一致性检查工具。
  - 装饰器实体与"真源是 DDL"的模型在心智上冲突：读代码时看到的是实体，不是数据库。
  - 事务与连接池的交互行为不够透明，`SET LOCAL` 的失效场景排查成本高。
- **否决原因**：`synchronize` 的存在本身就是一个持续踩坑的入口，而本项目对 DDL 真源的要求是绝对的。

### 方案 C：Prisma

- **优点**：
  - schema DSL 可读性好，类型生成体验好，`prisma migrate` 的工作流成熟。
  - 客户端 API 简洁，迁移产物（Prisma Migrate）可审计。
- **缺点**：
  - **schema DSL 表达不了本项目最关键的那些约束**：CHECK 约束、表达式唯一索引（`(tenant_id, lower(name))`）、部分唯一索引（`WHERE status <> 'deleted'`）、RLS 策略、四值 `source` / `observed_status` 的枚举 CHECK、21 张表逐一的 `tenant_id` CHECK 前缀规则。这些必须写成**手写迁移**，于是形成"Prisma schema（部分真源）+ 手写迁移（另一部分真源）"的双轨结构。
  - 迁移流程会把 DDL **反推**回 schema，两向转换在有上述约束时无法收敛。
  - RLS 策略与连接池的 `SET LOCAL` 配合需要在 Prisma 的扩展点里手写，对使用者是隐性成本。
  - 派生索引（`capabilities`）的同事务重建在 Prisma 的关系写入语义下表达别扭。
- **否决原因**：schema DSL 的表达能力缺口太大，会让 DDL 真源分裂成两套，直接违反 ADR-0002 的单一真源原则。

### 方案 D：手写 `pg` 驱动 + 全手写 SQL，不引入任何查询层

- **优点**：
  - 零抽象，控制力最强，运行时依赖最少。
  - 迁移与查询都是纯 SQL，与本项目的 DDL 风格完全一致。
- **缺点**：
  - **类型安全全靠人**：字段名拼错、类型写错，只有在运行时才暴露。`call_records` 的列跨度覆盖租户、项目、环境、部署、智能体、版本、能力、调用者、耗时、权重与结果分类，`agent_deployments` 同时承载期望态、派生态与灰度权重，手写 SQL 的错误面很大。
  - **参数绑定容易漏**：漏写参数化会直接变成 SQL 注入。
  - **行到对象的映射手写**，每次查询都要写一遍字段列表，与 ADR-0012 要求的"从契约生成类型"相悖——等于把类型从真源里手抄了一遍。
  - 与"SDK 先行、契约单一真源"的整体策略背道而驰：类型漂移会重新出现。
- **否决原因**：放弃了已经在契约层解决的类型漂移问题，把成本转嫁到每一次手写查询上。

## 影响与后果

### 正面

- **DDL 真源地位不可动摇**：所有涉及 schema 的变更都必须落成 `.sql` 迁移，评审者看得到真实语句；不存在"ORM 认为的结构"与"实际结构"的分歧。
- **现有 DDL 的全部特性被保留**：表达式唯一索引、部分唯一索引、CHECK 约束、RLS 策略、`DO $$` 动态块、`ALTER DEFAULT PRIVILEGES`、`COMMENT ON` 都能原样表达，不需要为迁就工具而降级。
- **迁移可审计、可重放**：版本号顺序 + 事务性 DDL 让"库结构如何演化到今天"是一条可读的历史，而不是一团自动生成的 SQL。
- **RLS 的三条硬性事实被工程化固定**：`NOSUPERUSER NOBYPASSRLS` 角色、连接归还前的事务收束、越权判定不依赖受影响行数——这三条写进了选型约束，而不是留给实现者临场发挥。
- **派生索引的一致性可保证**：`capabilities` 与 `agent_versions.manifest` 同事务重建，中间态不可达。
- **灰度语义由索引而非代码保证**：C-21 的加权随机分流依赖"同环境多版本共存 + 同版本不可重复部署"，后者由 `WHERE status <> 'deleted'` 的部分唯一索引强制，任何绕开索引的写入路径都会立刻被数据库拒绝。
- **冒烟测试成为迁移的门禁**：T1~T11 与 RLS-1~RLS-9 在每次迁移后必须全绿，任何破坏不变式的迁移都会当场被拦下。

### 负面 / 代价

- **没有 ORM 的"开发速度红利"**：实体类、关联查询、级联写入这些便利全部要自己用 SQL 或查询构造器表达。
- **类型定义需要额外同步步骤**：DDL → TS 类型的生成器要维护，且必须纳入 CI 漂移检查（否则会出现"数据库多了一列、TS 类型没跟"的错位）。
- **迁移 runner 要自己实现并加固**：版本记录、事务边界、`CONCURRENTLY` 的特殊处理、失败回滚、重入安全，每一项都要有测试。
- **约束演进成本显性化**：新增一个枚举值需要一条迁移（`DROP CONSTRAINT` + `ADD CONSTRAINT`），比"改个 TypeScript 联合类型"慢，但这是 C-48 刻意接受的代价。
- **CHECK 约束的命名成为隐式契约**：因为 `DROP CONSTRAINT` 依赖约束名，现有 DDL 中的约束名（`ck_environments_name`、`uq_agent_deployments_active`、`fk_agents_latest_version` 等）从此不能随意重命名，重命名等于一次需要同步改代码与迁移的破坏性变更。
- **RLS 的三层防护需要同时正确才安全**：应用层 WHERE、数据层 RLS、查询前的归属校验，任何一层单独失效都不至于立刻出事，但"某一层被误认为存在"会直接导致越权。写规范时必须把三层各自的职责与失效后果写清楚。
- **手写 SQL 仍是主要错误来源**：即便有类型层，复杂查询（拓扑递归 CTE、灰度加权路由）仍需手写 SQL 并仔细复核。
- **事务与连接池的纪律必须被强制**：一旦有人绕过数据访问层直接拿连接（比如在某个后台任务里自己开 `pg.Client`），`SET LOCAL` 就会缺失，租户隔离出现缺口。需要在代码评审与 lint 层面拦截。
- **错误码的归口纪律**：所有数据库异常统一映射为 `50004 DB_ERROR`，不得把原始驱动错误码透传给调用方，否则 `code → HTTP` 是函数这条不变量（ADR-0008）就会被破坏。

### 后续需要做的

1. **拆分 baseline 与版本化迁移**：把 `docs/data/database-ddl.sql` 的内容迁入 `migrations/0001_baseline.sql`（内容逐字保留，不做任何"顺手优化"），原 `docs/data/database-ddl.sql` 改为指向 baseline 的说明或保持为快照并标注"已冻结，见 migrations/"；之后每次 schema 变更新增 `migrations/<NNNN>_<描述>.sql`，**已发布的迁移文件不可修改**。
2. **实现迁移 runner 并固定三条规则**：① 每个版本在单事务内执行（`CREATE INDEX CONCURRENTLY` 走无事务标记）；② 迁移执行使用**不启用 RLS 生效**的连接（超级用户或专门的无 RLS 角色），并**禁止**在迁移脚本中出现 `SET LOCAL app.tenant_id`；③ 迁移前校验当前库版本与目标版本连续，缺号即中止。
3. **把 `docs/data/ddl-smoke-test.sql` 接进 CI 必过作业**：在 PostgreSQL 16 容器中先跑迁移、再跑冒烟测试，脚本以 `SET ROLE visor_app` 执行 RLS 用例；CI 必须解析输出中的 `FAIL` 关键字并据此判定失败，而不只是看 psql 退出码（因为脚本用 `DO $$` 捕获异常，失败不中断）。
4. **新增"DDL → TS 类型"的生成步骤**：生成 `agent_deployments` / `call_records` / `agent_health_evidence` 等表的行类型定义，并在 CI 中加漂移检查（生成后 `git diff --exit-code`），避免类型与 DDL 错位。
5. **在数据访问层封装唯一的事务入口**：提供一个"借出连接 → `SET LOCAL app.tenant_id` → 事务体 → 提交/回滚 → 归还连接"的唯一入口函数，禁止业务代码直接使用连接池的 `connect()`；同时加 lint 规则拦截绕过该入口的调用。
6. **把"越权判定不依赖受影响行数"写进仓储层规范**：所有按 id 的 UPDATE / DELETE 仓储方法必须先做归属查询（`SELECT ... WHERE id = $1 AND tenant_id = $2`）并据此返回 `40013 AGENT_NOT_FOUND` / `40003 TENANT_FORBIDDEN` 等既有错误码，而不是把"影响 0 行"当异常抛出；该规范已在 `docs/domain/tenancy-isolation.md` 的 R-05 / R-07 与 §4.3「UPDATE / DELETE 静默过滤」中与 ADR-0009 一致地落地（归属查询前置、命中 0 行返回 `404` 而非 `403`）。
7. **为枚举演进建立检查清单**：新增枚举值的迁移必须同时更新 ① DDL CHECK 约束、② 相关 JSON Schema 的枚举（如 `agent-manifest.schema.json` 的 `agent.type`、`health` 相关字段）、③ 引用该值的代码类型、④ `docs/glossary.md` 的状态枚举表（若属于对外状态值），四项缺一不可。
8. **核对 `agent_health_evidence.id` 的例外并写进迁移规范**：该表是 21 张受 RLS 保护的表中唯一使用 `BIGSERIAL` 主键的（其余主键均为 `TEXT` + 前缀 CHECK），需要在迁移规范中显式记录这条例外及其理由（纯追加证据表，无需可排序业务 ID），避免后续有人"顺手统一"成 TEXT 主键而破坏增量写入语义。
9. **为 `uq_agent_deployments_active` 这类部分唯一索引的重建建立演练**：C-21 的灰度语义依赖"同 (project, env, agent) 下可有多条 `enabled` 部署、但同一 version_id 不可重复部署"，该不变式由 `WHERE status <> 'deleted'` 的部分唯一索引保证；任何涉及 `agent_deployments.status` 的迁移（尤其是把 `deleted` 改成别的值）都必须先在预发环境演练，并跑 T1 / T2 两个冒烟用例确认灰度共存与重复部署拒绝仍然成立。
10. **为迁移 runner 补齐重入安全测试**：同一套迁移在"全新库"与"已应用过前 N 个版本"的库上都必须得到一致结果；runner 需要处理"迁移文件在事务提交后、版本记录写入前崩溃"的窗口（幂等重入），并为该场景写自动化用例。
11. **在 `docs/data/data-model-notes.md` 中登记 C-49 的派生索引纪律**：明确 `capabilities` 表"可重建、禁止直接写"，并写清重建的事务边界与全量替换语义，与本 ADR 第 7 / 10 节保持一致。
