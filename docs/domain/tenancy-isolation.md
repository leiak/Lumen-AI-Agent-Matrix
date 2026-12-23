# 多租户隔离

> **本文档是多租户隔离强制规则的唯一真源。**
> 所有涉及"跨租户"的行为约束、数据访问约定、越权处置，必须与本文档一致。
>
> **真源状态**：DDL 是物理实现（RLS 策略）的唯一真源；本文档是**规则与用法**的唯一真源。

## 相关

- [领域模型](./domain-model.md) —— 实体与聚合
- [状态机](./state-machines.md) —— 状态语义
- [认证与安全](../security/auth-security.md) —— 认证主体
- [角色与权限](../security/roles-permissions.md) —— 权限点与数据范围
- [DDL](../data/database-ddl.sql) —— RLS 策略与应用角色
- [冒烟测试](../data/ddl-smoke-test.sql) —— RLS 隔离用例（RLS-1 ~ RLS-9）
- [冲突台账](../conflict-ledger.md) —— C-10 裁决

---

## 1. 隔离模型

AgentVisor 是**单库多租户**（shared database, shared schema）。

```
┌─────────────────────────────────────────────────────────────┐
│  PostgreSQL 16 单库                                          │
│  ┌───────────────┐  ┌───────────────┐  ┌───────────────┐   │
│  │ tenant A 的行 │  │ tenant B 的行 │  │ tenant C 的行 │   │
│  └───────────────┘  └───────────────┘  └───────────────┘   │
│         ▲                    ▲                    ▲          │
│         └────────────────────┴────────────────────┘          │
│              RLS: tenant_id = current_setting('app.tenant_id') │
└─────────────────────────────────────────────────────────────┘
```

**四道防线**，从上到下依次生效：

| 层          | 机制                                                                        | 失效后果                                   |
| ----------- | --------------------------------------------------------------------------- | ------------------------------------------ |
| L1 请求入口 | 网关解析 JWT → 得到 `tenant_id` + `roles`                                   | 拿不到租户上下文，请求直接 401             |
| L2 应用层   | 所有仓储方法首参强制 `ctx: RequestContext`；所有查询显式带 `tenant_id` 条件 | 代码审查可发现；编译期/ lint 可约束        |
| L3 数据库层 | RLS 策略 + `SET LOCAL app.tenant_id`                                        | **兜底**——即使应用层漏写条件，数据也不可见 |
| L4 审计     | 跨租户命中写 `audit_events`                                                 | 事后可发现                                 |

**设计原则**：L3 是**兜底而非唯一防线**。RLS 是最后一道闸门，不是第一道。

---

## 2. 强制规则

### R-01 所有业务表必须带 `tenant_id`

**22 张业务表**启用 RLS：

```
projects, environments, project_members, agents, agent_versions, capabilities,
agent_instances, agent_deployments, agent_credentials_inbound,
agent_credentials_outbound, agent_health_evidence, agent_dependencies,
agent_config_items, call_records, tasks, audit_events, event_outbox,
alert_rules, alerts, orchestrations, orchestration_executions
```

**不启用 RLS 的表**（共 2 张）：

| 表                  | 原因                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------- |
| `tenants`           | 租户表本身是隔离边界的起点。用 `id = current_setting('app.tenant_id')` 做自过滤即可   |
| `platform_settings` | **平台级**配置，不属于任何租户（限流默认值、默认告警规则、保留期）。无 `tenant_id` 列 |

> **新增表时**：如果它存储租户数据，**必须**带 `tenant_id` 并加入 RLS 列表。
> 迁移脚本中新增表后要同步更新 RLS 的 `FOREACH t IN ARRAY` 数组，否则新表**默默失去隔离**。
> 这条规则在 `docs/data/migration.md` 的迁移检查清单中重复。

### R-02 连接池借出后必须 `SET LOCAL app.tenant_id`

```typescript
// 数据访问层统一封装（伪代码示意，真实实现见数据访问层规范）
async function withTenant<T>(ctx: RequestContext, fn: (q: Queryable) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // 关键：SET LOCAL 只在当前事务内生效，事务结束自动失效
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.tenantId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
```

**为什么用 `SET LOCAL` 而不是 `SET`**：

- `SET LOCAL` 作用域限于当前事务，**连接归还池中时自动清除**，不会把上一个租户的租户 ID 泄漏给下一个租户。
- `SET` 会持久化在会话上，连接复用时若忘记清理就是**跨租户数据泄漏**。
- `set_config('app.tenant_id', $1, true)` 的第三个参数 `true` 等价于 `SET LOCAL`。

### R-03 `current_setting` 未设置时必须 fail-closed

策略写作：

```sql
tenant_id = current_setting('app.tenant_id', true)
```

第二个参数 `true` 表示"未设置时返回 `NULL` 而不是抛错"。
`tenant_id = NULL` 求值为 `NULL`（非 true），策略**不匹配任何行** → 查询返回空集。

**这是刻意的 fail-closed 设计**：
忘记设置租户上下文时，宁可查不到数据，也不能查到所有数据。

> **反模式**：写成 `current_setting('app.tenant_id')`（不带 `true`）。
> 未设置时直接抛错，会把"配置错误"变成"用户可见的 500"，掩盖真正的问题。
> 同时也不能写成 `current_setting('app.tenant_id', true) IS NULL OR tenant_id = ...`，
> 那会让未设置上下文时看到全部数据（fail-open）。

### R-04 应用角色必须是 `NOSUPERUSER NOBYPASSRLS`

**这是 PostgreSQL 的硬性事实，不是可选项**：

> PostgreSQL 规定超级用户与带 `BYPASSRLS` 属性的角色**始终绕过** RLS，
> **即使表上已经 `FORCE ROW LEVEL SECURITY`**。

`FORCE ROW LEVEL SECURITY` 只让**表属主**也受策略约束，它**不能**约束超级用户。

**实测证据**（见 [冒烟测试](../data/ddl-smoke-test.sql) 与 `VERIFICATION.md`）：

| 连接角色                                 | 跨租户读 `agents` | 结果         |
| ---------------------------------------- | ----------------- | ------------ |
| `postgres`（超级用户）                   | 读到 1 行         | **隔离失效** |
| `visor_app`（`NOSUPERUSER NOBYPASSRLS`） | 读到 0 行         | 隔离生效     |

DDL 中已内置应用角色：

```sql
CREATE ROLE visor_app LOGIN PASSWORD 'CHANGE_ME_IN_DEPLOY' NOSUPERUSER NOBYPASSRLS;
```

**部署要求**：

- 应用运行时**必须**用 `visor_app` 或等价角色连接。
- 生产环境的密码由密钥服务注入，**不写在代码或配置文件里**（见 [secrets-management](../engineering/secrets-management.md)）。
- 迁移脚本与运维排障**可以**用超级用户连接，但必须自行保证不遗漏 `tenant_id` 条件。

### R-05 应用层查询必须显式带 `tenant_id` 条件

RLS 是兜底，不是替代。应用层显式带条件有三重收益：

1. **性能**：让 PostgreSQL 用上以 `tenant_id` 为前导的索引，而不是靠 RLS 逐行过滤。
2. **可读性**：代码里能直接看出数据范围。
3. **可测试**：不依赖数据库会话状态就能断言。

### R-06 仓储方法首参强制 `ctx: RequestContext`

真源是代码侧的 [`packages/tenancy/src/index.ts`](../../packages/tenancy/src/index.ts)（`RequestContext`）——
字段名**一律 snake_case**，与 `tenant_id` / `project_id` 这类数据库列名对齐：

```typescript
interface RequestContext {
  tenant_id: string; // 来自 JWT 的 tenant_id claim，或凭证反查结果
  project_id: string; // 路径里的 project_id；无项目上下文的端点恒为空串 ""
  subject: string; // 用户 OIDC sub / 智能体 agent_id / 凭证 id
  principal_type: "user" | "agent" | "agent_bootstrap" | "internal" | "platform";
  roles: readonly Role[]; // 项目角色（仅 user 主体非空）
  trace_id: string; // tr_<ULID26>
  request_id: string; // req_<ULID26>
}
```

**所有**仓储方法第一个参数必须是 `ctx`，且**不允许**可选。目的是让"忘记加租户条件"变成**编译错误**而不是运行期漏洞。

> **唯一例外**：`InboundCredentialStore.findByPresentedKey`（凭证反查）**没有** `ctx`——
> 因为它的用途就是"在租户未知时反查租户"，租户正是它要查出来的东西。
> 详见 R-08。

### R-06.1 无项目上下文时 `project_id` 恒为空串（C-85 / 规则 AS-33）

部分端点的路径**不含** `project_id`——心跳、状态上报、事件上报、配置拉取（规则 AS-08 / C-39）。
这些端点上 `ctx.project_id` **恒为空串 `""`**，而不是 `undefined` 或 `null`。

**空串是 fail-closed 的**：合法的 `project_id` 形如 `prj_<ULID26>`，空串永远不是其中之一。
因此任何 `WHERE project_id = $n` 的查询在空串下必然命中 **0 行**——
它不会"意外变成租户级查询"，也不会"意外跨项目"。

三条必须同时成立的性质：

| #   | 性质                               | 落地方式                                                                     |
| --- | ---------------------------------- | ---------------------------------------------------------------------------- |
| ①   | 空串**不放行**                     | 拼进 `WHERE project_id = $n` → 0 行；仓储**不得**把空串解释为"不过滤"        |
| ②   | 需要项目维度的仓储**显式拒绝**空串 | 返回 `10001 INVALID_PARAM`（`details.field = "project_id"`），**不静默降级** |
| ③   | 空串**不是**"任意项目"的同义词     | 任何以 `ctx.project_id` 为范围的写操作在空串下必须影响 0 行                  |

> **为什么不用可选字段**：`project_id?: string` 会让每一个仓储都多出一条
> "这一列到底有没有项目范围"的分支，而漏判一处就是一次跨项目泄漏。
> 空串把这条分支收敛成一条**恒定安全**的默认值。

**必填性按主体判定**：`user` 主体在任何端点都必须有项目上下文（缺失 → `10001`）；
`agent` 主体在**不含** `project_id` 的端点上允许缺失。
这与认证流水线的顺序一致：**先认证再校验项目边界**（[认证与安全 §2](../security/auth-security.md)）。

### R-07 跨租户命中必须写审计

以下情形必须写 `audit_events`：

| 情形                                    | `action`                           | 说明                                                   |
| --------------------------------------- | ---------------------------------- | ------------------------------------------------------ |
| 请求的 `tenant_id` 与资源归属租户不一致 | `tenant.violation.detected`        | 记 `resource_id` / `expected_tenant` / `actual_tenant` |
| 尝试访问其他租户的项目                  | `tenant.violation.project_access`  |                                                        |
| 尝试用 Agent Key 访问不属于自己的智能体 | `tenant.violation.agent_key_scope` |                                                        |

**注意**：绝大多数跨租户请求在到达数据层之前就被 L1/L2 拦下（403 `40004`），
根本不会触达数据库。审计记录的是**被拦下的尝试**，不是"成功泄漏"。

### R-08 凭证反查是唯一一条 RLS 例外，且**只对 SELECT 生效**（C-76）

`agent` / `agent_bootstrap` 主体的租户**只能**靠"用出示的 key 反查凭证行"得到——
而反查发生在**租户已知之前**，统一策略 `tenant_id = current_setting('app.tenant_id', true)`
此时匹配不到任何行（R-03 fail-closed）。这不是"应该放宽 RLS"，而是认证顺序的必然结果。

解法是一条**只对 SELECT 生效**的例外策略：

```sql
CREATE POLICY p_agent_credentials_inbound_lookup ON agent_credentials_inbound
  FOR SELECT USING (key_lookup = current_setting('app.key_lookup', true));
```

三条必须同时成立的性质：

| #   | 性质                                                | 落地方式                                                                                      |
| --- | --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| ①   | **可见性由"持有什么"决定**，不是"想查什么"          | `key_lookup` 是出示 key 的 HMAC-SHA256(pepper, key)；没有 key 就构造不出匹配的 `key_lookup`   |
| ②   | **只读**：写操作完全不受影响                        | 策略是 `FOR SELECT`；INSERT/UPDATE/DELETE 仍走租户策略，没有 `app.tenant_id` 就一条都写不进去 |
| ③   | **fail-closed**：`app.key_lookup` 未设置时命中 0 行 | `current_setting(..., true)` 未设置时返回 `NULL`，`key_lookup = NULL` 不为真 → 行不可见       |

配套的库内约束：bootstrap 凭证的 `agent_id` **可空**（它的用途就是注册该租户的**第一个**智能体，
那时还不存在 `agent` 可挂），并由表级 CHECK 钉死合法组合——"非法组合"**在库里就存不进去**：

```sql
CHECK (
  (type = 'bootstrap' AND scope = 'tenant' AND agent_id IS NULL)
  OR (type IN ('api_key','mtls') AND scope = 'agent' AND agent_id IS NOT NULL)
)
```

> **不要**把它扩成 `FOR ALL` 或加 `WITH CHECK`——那等于给"知道别人 key 的人"开了一条写通道。
> 例外只解决"读不到自己那把凭证"，不多给一个字节的写权限。

---

## 3. 认证主体与租户上下文的来源

| 主体              | `ctx.tenantId` 来源                                           | `ctx.subject` 来源 |
| ----------------- | ------------------------------------------------------------- | ------------------ |
| `user`            | JWT 的 `tenant_id` claim                                      | JWT 的 `sub`       |
| `agent`           | **由 Agent Key 反查出的 `agent_id` 所属租户**（不信路径参数） | `agent_id`         |
| `agent-bootstrap` | bootstrap key 所属租户                                        | 租户标识           |
| `internal`        | 调用方声明 + 内部令牌校验                                     | 服务名             |

**Agent Key 的处理是重点**（C-40）：

```
1. 从请求头取 X-Agent-Key
2. 对 key 做哈希，在 agent_credentials_inbound 中按 key_hash 查
3. 查到 → 得到 agent_id、tenant_id、project scope
4. 与 URL 路径中的 agent_id 比对
5. 不一致 → 40009 AGENT_KEY_MISMATCH
```

**绝不允许**用路径里的 `agent_id` 去查租户——否则伪造的路径参数就能决定数据范围。

---

## 4. RLS 的真实行为（实测）

以下行为已在 PostgreSQL 16 上实测（`docs/data/ddl-smoke-test.sql`，RLS-1 ~ RLS-9 全部通过）。

### 4.1 SELECT：不可见即不可见

| 场景                             | 结果                      |
| -------------------------------- | ------------------------- |
| 以空租户身份读 `agents`          | 0 行                      |
| 以 tenant-a 身份读 `agents`      | 1 行，且全部属于 tenant-a |
| 以 tenant-a 身份读 tenant-b 的行 | 0 行（不是报错，是空集）  |

### 4.2 INSERT：跨租户被 WITH CHECK 拒绝

```sql
-- 当前 app.tenant_id = tenant-a，尝试插入 tenant_id = tenant-b 的行
INSERT INTO agents (id, tenant_id, name, type, created_by)
VALUES ('agt_...', 'tn_tenant_b', 'intruder', 'llm_agent', 'attacker');
```

→ `ERROR: new row violates row-level security policy for table "agents"`

**注意**：这是**报错**，不是静默忽略。INSERT 受 WITH CHECK 约束，违反即抛错。

### 4.3 UPDATE / DELETE：**静默过滤，不报错**

这是最容易踩坑的一点：

```sql
-- 当前 app.tenant_id = tenant-a
UPDATE agents SET display_name = 'pwned' WHERE id = '<tenant-b 的 agent>';
-- → UPDATE 0，不报错

DELETE FROM agents WHERE id = '<tenant-b 的 agent>';
-- → DELETE 0，不报错
```

**推论（必须写进应用层）**：

> 应用层**不得**依赖"影响行数为 0"来判断越权。
> 正确做法是**在查询前做归属校验**（显式 `WHERE tenant_id = $ctx.tenantId AND id = $id`），
> 命中 0 行时返回 `404`，而不是 `403`。

否则会出现语义错误：跨租户访问返回 `404`（看起来像"不存在"）而不是 `403`（"你无权"），
这两种语义对调用方的处置完全不同。

### 4.4 为什么 UPDATE/DELETE 不报错

RLS 的 `USING` 子句决定**哪些行可见/可操作**。不可见的行直接被过滤出结果集，
所以 UPDATE/DELETE 的目标集里根本没有那些行——没有"违反策略"这回事，只有"没匹配到"。

`WITH CHECK` 只在**写出的新行**上校验，因此 INSERT 会报错，UPDATE 也会报错
（如果把 A 租户的行改成 B 租户的 `tenant_id`）。但"更新不可见行"根本不进入写入阶段。

---

## 5. 隔离覆盖矩阵

| 数据                | 隔离维度                     | 强制点                                                                |
| ------------------- | ---------------------------- | --------------------------------------------------------------------- |
| 项目 / 环境 / 成员  | tenant                       | `tenant_id` + RLS                                                     |
| 智能体目录          | tenant                       | `tenant_id` + RLS（**跨项目共享**，见 C-06）                          |
| 版本 / 能力         | tenant                       | `tenant_id` + RLS                                                     |
| 部署                | tenant + project             | `tenant_id` + RLS + 应用层 `project_id` 校验                          |
| 实例 / 健康证据     | tenant                       | `tenant_id` + RLS                                                     |
| 凭证                | tenant                       | `tenant_id` + RLS                                                     |
| 依赖                | tenant + project             | `tenant_id` + RLS                                                     |
| 配置                | tenant（按 scope_type 分层） | `tenant_id` + RLS + 应用层 scope 校验                                 |
| 调用记录 / 任务     | tenant                       | `tenant_id` + RLS + **invoker 数据范围**（`caller_id = ctx.subject`） |
| 审计                | tenant                       | `tenant_id` + RLS                                                     |
| 事件总线            | tenant                       | `tenant_id` + RLS                                                     |
| 告警规则 / 告警实例 | tenant + project             | `tenant_id` + RLS                                                     |
| 编排 / 编排执行     | tenant + project             | `tenant_id` + RLS                                                     |

**项目级隔离**在 RLS 之上再叠一层：`project_members` 决定"谁能看哪个项目"，
应用层在项目上下文的查询里附加 `project_id IN (ctx.projectIds)`。

---

## 6. 多租户运维

### 6.1 超级用户操作

迁移、备份恢复、排障时用超级用户连接。此时**必须**显式带 `tenant_id` 条件：

```sql
-- 超级用户会话中查特定租户
SET LOCAL app.tenant_id = 'tn_XXXX';
SELECT * FROM agents;
-- 无 SET 时会看到全部行 —— 这是超级用户的预期行为，不是漏洞
```

### 6.2 跨租户运营（平台运营人员）

平台自身需要"看所有租户"的运营视图（如计费、全局健康）。**不得**用超级用户连接去实现，
应走一条**独立的运营通道**：

- 用平台服务账号 + `INTERNAL` 认证主体；
- 走独立的管理 API 路径；
- 全量写审计。

### 6.3 备份与恢复

- 备份按**整库**做（单库多租户无法按租户备份）。
- 恢复后**必须**验证 `visor_app` 的 RLS 生效（跑一次跨租户读断言）。
- 恢复演练的检查清单见 [runbooks](../engineering/runbooks/incident-response.md)。

---

## 7. 自检清单

新增功能时逐条确认：

- [ ] 新表带 `tenant_id`，并加入 DDL 的 RLS `FOREACH` 数组
- [ ] 仓储方法首参是 `ctx: RequestContext`（不是可选）
- [ ] 查询显式带 `tenant_id` 条件（不只依赖 RLS）
- [ ] 写操作走 `withTenant()` 封装，连接归还前 `SET LOCAL` 已随事务结束失效
- [ ] 应用连接用 `visor_app` 或等价 `NOSUPERUSER NOBYPASSRLS` 角色
- [ ] 跨租户尝试写 `audit_events`
- [ ] 资源归属校验在**查询前**完成（不能靠"影响行数为 0"判断越权）
- [ ] `invoker` 角色的查询带 `caller_id = ctx.subject`
- [ ] 指标查询走平台 `metric_query` 服务并强制注入 tenant 过滤（C-30）
- [ ] 冒烟测试 `docs/data/ddl-smoke-test.sql` 在迁移后跑通（RLS-1 ~ RLS-9）

---

## 8. 已知局限

| 局限                   | 说明                 | 缓解                                                                        |
| ---------------------- | -------------------- | --------------------------------------------------------------------------- |
| RLS 不约束超级用户     | PostgreSQL 硬性规定  | 应用角色禁用超级用户属性；CI 中用 `SET ROLE visor_app` 验证（冒烟测试做法） |
| UPDATE/DELETE 静默过滤 | 不可见行不进入目标集 | 应用层前置归属校验；禁止以"影响 0 行"推断越权                               |
| 单库无法按租户备份     | 物理隔离粒度是库     | 整库备份 + 恢复演练 + 跨租户读断言                                          |
| 租户上下文依赖连接状态 | 连接池复用可能串味   | `SET LOCAL` + 事务边界；集成测试断言连接归还后上下文已清空                  |
| `tenants` 表未启用 RLS | 它是边界起点         | 应用层只按 `id = ctx.tenantId` 查询该表                                     |
