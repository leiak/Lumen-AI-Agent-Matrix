# 故障排查手册（按症状索引）

> 按"症状 → 可能原因 → 诊断命令 → 处置动作"组织的排障表；覆盖注册、心跳、调用、输出校验、灰度、告警六类高频症状。

**真源状态**：本文档解释**排障路径与症状索引**；错误码语义以 [错误码真源](../../contracts/error-codes.yaml) 为准，表结构与列名以 [数据库 DDL](../../data/database-ddl.sql) 为准，指标与 PromQL 语义以 [观测性规范](../../platform/observability.md) 与 [告警规则与实例](../../platform/alert-rules.md) 为准。

## 相关

- [智能体接入手册](./onboarding-agent.md) —— 接入流程与验收清单
- [事故响应手册](./incident-response.md) —— 升级路径、止损决策树与复盘模板
- [错误码真源](../../contracts/error-codes.yaml) —— `code → HTTP` 映射（是函数）
- [数据库 DDL](../../data/database-ddl.sql) —— `agent_deployments` / `agent_instances` / `agent_health_evidence` / `call_records` / `audit_events` / `alerts` 的列名与约束
- [观测性规范](../../platform/observability.md) —— 指标目录、标签闭集、SLA 口径（`debug` 排除）
- [告警规则与实例](../../platform/alert-rules.md) —— 7 个能力名的 PromQL 模板、去抖与恢复策略
- [状态机与健康裁决](../../domain/state-machines.md) —— Health Evaluator 裁决算法与灰度路由算法
- [租户隔离](../../domain/tenancy-isolation.md) —— RLS 策略与 `SET LOCAL` 约定
- [审计事件与事件总线](../../platform/audit-events.md) —— `action` 枚举表与 `resource_type` 枚举表
- [配置与环境变量清单](../../operations/config-env.md) —— 环境变量名唯一真源

---

## 0. 通用排障七步法

任何"调不通"的问题按顺序走这七步，**不要跳步**。先准备变量：

```bash
export BASE_URL="http://localhost:8080"
export PROJECT_ID="prj_P55QGHHZHXQEWB8M5NDMZNRRF3"
export TENANT_ID="tn_HKJ6AZ058QXEZRJ6VZVHNK65B4"
export AGENT_ID="agt_1K2P91GHFKZVE0G9F31RQ3HABX"
export DEPLOYMENT_ID="dep_JB3R43RTP9VHBZJ828N041B2AH"
```

**第一步：确认 trace_id。** 响应体与响应头都带（`X-Trace-Id` / `X-Request-Id`），格式 `tr_<26位ULID>`。没有 trace_id 就先复现一次并抓包。

```bash
curl -sS -D - -o /dev/null -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/invoke" \
  -H "Content-Type: application/json" -H "Authorization: Bearer $USER_JWT" \
  -d '{"capability":"review_contract","input":{"text":"ping"}}' | grep -i '^x-.*id'
```

**第二步：查 call_records（调用流水）。** 一次调用的结果、耗时、命中版本都在这里。

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT id, trace_id, request_id, version_id, capability, call_kind, result,
       biz_code, http_status, duration_ms, hit_weight, started_at
  FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND started_at > now() - interval '30 minutes'
 ORDER BY started_at DESC
 LIMIT 20;
SQL
```

**第三步：查 agent_health_evidence（健康证据）。** 三条来源路径只写证据，判定由 Health Evaluator 统一裁决（`status_report > heartbeat > probe`）。

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT instance_id, source, observed_status, observed_at, consecutive_fail, detail
  FROM agent_health_evidence
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
 ORDER BY observed_at DESC
 LIMIT 20;
SQL
```

**第四步：查 audit_events（谁做了什么）。** 所有写操作 100% 留痕，`action` 取值见审计事件文档的枚举表。

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT created_at, actor_type, actor_id, action, resource_type, resource_id, detail
  FROM audit_events
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND (resource_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
        OR resource_id = 'dep_JB3R43RTP9VHBZJ828N041B2AH'
        OR trace_id = 'tr_01HZY3K9MNPQRSTVWXYZ01234AB')
 ORDER BY created_at DESC
 LIMIT 20;
SQL
```

**第五步：查 alerts（告警实例）。** 规则用 `alr_` 前缀，实例用 `alt_` 前缀。

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT a.id, r.name, a.severity, a.status, a.metric_value, a.started_at, a.resolved_at, a.ack_by
  FROM alerts a JOIN alert_rules r ON r.id = a.rule_id
 WHERE a.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND a.project_id = 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3'
   AND a.target_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
 ORDER BY a.started_at DESC
 LIMIT 20;
SQL
```

**第六步：查日志。** 智能体日志由 OTel Collector / Loki 直连上报，平台只提供查询；返回内容已脱敏。

```bash
curl -sS -H "Authorization: Bearer $USER_JWT" \
  "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/logs?level=error&range_start=2026-12-12T09:00:00Z&range_end=2026-12-12T10:00:00Z" | jq '.data.items[]'
```

**第七步：查链路。** `traceparent` 是链路传播的唯一权威，`GET /v1/calls/{trace_id}` 返回 span 树。

```bash
curl -sS -H "Authorization: Bearer $USER_JWT" \
  "$BASE_URL/v1/calls/tr_01HZY3K9MNPQRSTVWXYZ01234AB" | jq '.data.spans[] | {name, service, status, duration_ms}'
```

### 0.1 数据库连接与 RLS 注意事项

| 连接方式                                          | RLS 行为                                              | 用法                                                  |
| ------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| 应用角色 `visor_app`（`NOSUPERUSER NOBYPASSRLS`） | **RLS 生效**，看不到其他租户的行                      | 必须在事务内先 `SET LOCAL app.tenant_id = '<tn_...>'` |
| 超级用户 `postgres`                               | **始终绕过 RLS**，即使表上 `FORCE ROW LEVEL SECURITY` | 排障可用，但**必须自行在 WHERE 中带 `tenant_id`**     |

```bash
# 应用角色：RLS 生效的写法
psql -h "$PGHOST" -U visor_app -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL app.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4';
SELECT id, status, runtime_status, weight FROM agent_deployments
 WHERE agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX';
COMMIT;
SQL
```

> `SET LOCAL` 只在事务内生效，连接池借出连接后必须开启事务；RLS 对不可见行的 UPDATE/DELETE 是**静默过滤**（影响 0 行）而不是报错，应用层不得用"影响行数为 0"推断越权。

---

## 1. 注册被拒

### 1.1 症状：注册返回 `20001 MANIFEST_INVALID`（HTTP 400）

**可能原因**：① Manifest 不满足 Schema 的必填 / 枚举 / pattern；② 违反跨字段规则 R-01 ~ R-10；③ `secret_ref` 路径格式不对；④ `prod` 环境用了 `http://` 或 `auth.type=none`。

**诊断命令**：

```bash
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/validate" \
  -H "Content-Type: application/json" -H "X-Agent-Key: $BOOTSTRAP_KEY" \
  --data @validate-request.json | jq '.data.errors[] | {path, keyword, message, code}'
```

**处置动作**：按 `details.errors[].path` 逐条修；`R-01` 要求 `offline_timeout_sec >= heartbeat_interval_sec * 2`；`R-08` 要求 `prod` 的 `base_url` 以 `https://` 开头；`R-02` 要求 `auth.type=none` 仅非 `prod`。修完必须重新 `validate` 通过再 `register`。

### 1.2 症状：注册返回 `20005 AGENT_NAME_CONFLICT`（HTTP 409）

**可能原因**：同租户内 `lower(agent.name)` 已存在（唯一性作用域是**租户**不是项目，C-06 / R-10）。

**诊断命令**：

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT id, name, status, created_at
  FROM agents
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND lower(name) = lower('contract-reviewer');
SQL
```

**处置动作**：换 `agent.name`（保留 `^[a-z][a-z0-9-]{1,63}$`）；跨租户同名是**允许**的，不要误判为 bug。

### 1.3 症状：注册返回 `20009 ENV_NOT_ALLOWED`（HTTP 409）

**可能原因**：① 环境名不存在且平台未开自动创建；② 环境名不满足 `^[a-z][a-z0-9_-]{1,31}$`；③ Manifest 写的是环境 id 而不是环境名。

**诊断命令**：

```bash
curl -sS -H "Authorization: Bearer $USER_JWT" \
  "$BASE_URL/v1/projects/$PROJECT_ID/environments" | jq '.data.items[] | {id, name}'
env | grep -E '^PLATFORM_AUTO_CREATE_ENVIRONMENT='
```

**处置动作**：Manifest 中恒用**环境名**；不存在就 `POST /v1/projects/{project_id}/environments` 建环境，或把 `PLATFORM_AUTO_CREATE_ENVIRONMENT` 置 `true`。

### 1.4 症状：注册返回 `20015` / `20016` / `20017`

**可能原因**：`20015` = `contract_mode` 非法或 `adapted` 缺 `adapter`（R-06）；`20016` = `schema_version` 不在 `1.0` / `1.1`；`20017` = `dependencies[]` 自依赖、指向不存在的 agent 或缺 capability（R-09）。

**诊断命令**：

```bash
jq '{schema_version, contract_mode: .runtime.contract_mode, adapter: .runtime.adapter,
     deps: .dependencies, agent_name: .agent.name}' manifest.json
```

**处置动作**：`schema_version` 改 `"1.1"`；新接入用 `contract_mode: "native"`；删除自依赖边（`dependencies[].agent_name == agent.name`）。

---

## 2. 心跳不上

### 2.1 症状：心跳返回 `40008 AGENT_KEY_INVALID`（HTTP 401）

**可能原因**：`X-Agent-Key` 不存在（`not_found`）、已吊销（`revoked`）、已过期（`expired`）或格式非法（`malformed`）；或仍在用旧 key 而轮换双活窗口已过。

**诊断命令**：

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT id, agent_id, type, key_prefix, scope, status, expires_at, last_used_at, rotated_from
  FROM agent_credentials_inbound
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
 ORDER BY created_at DESC;
SQL
```

**处置动作**：轮换或新建入向凭证（`POST .../credentials` / `.../rotate`），把新 key 下发给智能体；注意 `AUTH_CREDENTIAL_GRACE_MULTIPLIER`（默认 2）× `heartbeat_interval_sec` 的双活窗口。

### 2.2 症状：心跳返回 `40009 AGENT_KEY_MISMATCH`（HTTP 403）

**可能原因**：URL 中的 `agent_id` 与 Agent Key 反查出的 `agent_id` 不一致（服务端**一律以 key 反查结果为准**，不信任路径参数，C-39 / C-40）。

**诊断命令**：

```bash
curl -sS -X POST "$BASE_URL/v1/agents/agt_1K2P91GHFKZVE0G9F31RQ3HABX/heartbeat" \
  -H "Content-Type: application/json" -H "X-Agent-Key: $AGENT_KEY" \
  -d '{"instance_id":"inst_H928SGC2STR8RFAP12WRYDNJ7M","status":"healthy","timestamp":"2026-12-12T10:02:30Z"}' | jq
```

**处置动作**：把路径换成 key 反查出的 `agent_id`；不要用"改 key 让它对上"的方式绕过。

### 2.3 症状：心跳接口返回 200，但控制台显示离线 / `runtime_status=offline`

**可能原因**：① 心跳上报的 `instance_id` 与 `agent_instances` 不匹配；② 心跳中断超过 `offline_timeout_sec`；③ 期望态是 `disabled` / `deleted`（此时不再判定）；④ 期望态为 `draft` / `registering`（派生为 `unknown`）。

**诊断命令**：

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT id, agent_id, deployment_id, health_status, last_heartbeat_at, last_status_report_at
  FROM agent_instances
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX';
SELECT id, status, runtime_status, weight, environment_id
  FROM agent_deployments
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND status <> 'deleted';
SQL
```

**处置动作**：`unreachable` 的**唯一恢复路径是新心跳**（探测成功救不回来，防抖动）；先核对 `instance_id`，再确认智能体心跳进程在跑；期望态非 `enabled` 的先 `POST .../enable`。

---

## 3. 调用超时与调用失败

### 3.1 症状：调用返回 `30002 AGENT_TIMEOUT`（HTTP 504）

**可能原因**：① 智能体处理慢，超过 `min(manifest.timeout_ms, options.timeout_ms, 部署配置)`；② 智能体侧网络/依赖卡住；③ 平台到智能体的连接池耗尽。

**诊断命令**：

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT trace_id, capability, version_id, duration_ms, biz_code, http_status, error_message
  FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND result = 'timeout'
   AND started_at > now() - interval '1 hour'
 ORDER BY started_at DESC
 LIMIT 20;
SQL
```

**处置动作**：先区分"平台超时"还是"智能体慢"——对比 `call_records.duration_ms` 与智能体自报耗时；再核对 Manifest 的 `runtime.timeout_ms` 与 `options.timeout_ms` 生效值。

### 3.2 症状：调用返回 `30005 AGENT_BAD_RESPONSE`（HTTP 502）

**可能原因**：① 智能体返回的不是合法 JSON；② 返回体不符合统一包络 6 项字段；③ `contract_mode=adapted` 时 Adapter 转换失败（`30004`）。

**诊断命令**：

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT trace_id, result, biz_code, http_status, error_message, meta
  FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND result IN ('adapter_error', 'platform_error', 'rejected')
   AND started_at > now() - interval '1 hour'
 ORDER BY started_at DESC
 LIMIT 20;
SQL
```

**处置动作**：让智能体侧按 [统一响应包络](../../contracts/response-envelope.schema.json) 返回；注意智能体侧允许 `HTTP 200 + 非 0 code`，由 Adapter 归一化（ADR-0008 / C-53）——不要在智能体里把业务失败伪装成 200 空包络。

### 3.3 症状：调用返回 `30003` / `30007` / `30008`（能力相关 400）

**可能原因**：`30003` = 该能力未声明或智能体明确拒绝；`30007` = 请求了 `stream=true` 但能力 `supports_stream=false`；`30008` = 请求了 `async=true` 但能力 `supports_async=false`。能力级是准，runtime 级只是上界（C-28）。

**诊断命令**：

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT c.name, c.supports_stream, c.supports_async
  FROM capabilities c
 WHERE c.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND c.agent_version_id = 'agv_XSM4XRNB3Y3W75YNKM3RHZHZ70'
 ORDER BY c.name;
SQL
```

**处置动作**：`capabilities` 表是**派生索引**，真源在 `agent_versions.manifest`——改 Manifest 重新注册版本，不要直接写 `capabilities` 表。

### 3.4 症状：调用返回 `30006 AGENT_OVERLOADED` / `50002` / `50003`

**可能原因**：`30006` = 达到 `max_concurrency` 或能力级并发上限；`50002` = 依赖（Redis / MQ / 智能体上游）不可用；`50003` = 依赖调用超时。

**诊断命令**：

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT started_at, capability, duration_ms, biz_code, http_status, error_message
  FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND biz_code IN (30006, 50002, 50003)
   AND started_at > now() - interval '1 hour'
 ORDER BY started_at DESC
 LIMIT 20;
SQL
docker logs --tail 200 --since 15m $(docker ps -q --filter name=agentvisor | head -n 1) | grep -i -E 'overload|dependency|timeout'
```

**处置动作**：`30006` 降 QPS 或扩实例 / 调 `resources.max_concurrency`；`50002` / `50003` 查对应依赖存活与网络策略，Redis 不可用时限流**降级为拒绝**（fail-closed），不得放行。

---

## 4. 输出 schema 校验失败（`30013`）

### 4.1 症状：调用返回 `30013 OUTPUT_SCHEMA_VIOLATION`（HTTP 502）

**可能原因**：① 智能体返回的 `data` 不符合该能力声明的 `output_schema`；② Manifest 的 `output_schema` 写得比实际实现严格（最常见）；③ 字段类型漂移（如本该数组返回了对象）；④ 必填字段缺失。

**诊断命令**：

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT trace_id, capability, version_id, biz_code, error_message
  FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND biz_code = 30013
   AND started_at > now() - interval '1 hour'
 ORDER BY started_at DESC
 LIMIT 20;
SQL
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT name, output_schema
  FROM capabilities
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_version_id = 'agv_XSM4XRNB3Y3W75YNKM3RHZHZ70'
   AND name = 'review_contract';
SQL
```

**处置动作**：`details` 给出 `capability` / `path` / `reason` 三项。先比对本条 `version_id` 的 `output_schema` 与实际返回体；**要么改智能体实现，要么发布新版本放宽/修正 `output_schema`**（同版本号内容变更会返回 `20002`，必须提升版本号）。该错误 `retryable=false`，重试无意义。

---

## 5. 灰度不生效

### 5.1 症状：改了 `weight` 但实际命中比例不变

**可能原因**：① 被改的部署 `status` 不是 `enabled`（路由候选只取 `status='enabled'` 的部署，`disabled` / `deleted` 不接流量）；② 改的不是当前环境下的那条部署；③ 新版本没有独立的 `agent_deployments` 记录（同版本不能重复部署）；④ 改的权重全为 0。

**诊断命令**：

```bash
docker exec -i agentvisor-postgres psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
SELECT d.id, d.version_id, d.status, d.weight, d.runtime_status, e.name AS env_name, v.version
  FROM agent_deployments d
  JOIN environments e ON e.id = d.environment_id
  JOIN agent_versions v ON v.id = d.version_id
 WHERE d.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND d.project_id = 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3'
   AND d.agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND d.status <> 'deleted'
 ORDER BY d.weight DESC;
SQL
```

**处置动作**：把目标版本置 `enabled` 且 `weight>0`（`weight=0` 表示完全不接流量）。版本状态与路由是两回事：被 `POST /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}/deprecate` 标记为 `deprecated` 的版本**仍可调用**（仅返回告警头），只有 `retired` 才拒绝调用（`20010`）；是否接流量只看 `agent_deployments.status='enabled'`。

### 5.2 症状：命中比例与配置偏差超过 ±2%（M2-3）

**可能原因**：① 采样量不足（口径要求 ≥ 10000 次）；② `call_kind='debug'` 的调用混入了统计；③ 多个 `enabled` 部署共同参与路由，实际比例被第三份权重摊薄；④ 灰度只影响**新发起**的调用，已建立的连接不切换。

**诊断命令**：

```sql
SELECT version_id, count(*) AS hits,
       round(100.0 * count(*) / sum(count(*)) OVER (), 2) AS pct
  FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND started_at > now() - interval '1 hour'
   AND call_kind <> 'debug'
 GROUP BY version_id
 ORDER BY hits DESC;
```

**处置动作**：用上面的口径重算（**必须排除 `call_kind='debug'`**，否则 SLA 与灰度统计都被污染，C-60 / O-21）；确认候选集合内所有 `enabled` 部署的权重总和，再按目标比例重设。PromQL 侧核对（排除 debug）：

```promql
sum(rate(agent_call_total{tenant_id="tn_HKJ6AZ058QXEZRJ6VZVHNK65B4",project_id="prj_P55QGHHZHXQEWB8M5NDMZNRRF3",agent_id="agt_1K2P91GHFKZVE0G9F31RQ3HABX",call_kind!="debug"}[10m]))
```

---

## 6. 告警误报

### 6.1 症状：`high_error_rate` 频繁误报（`error_rate > 0.05` / 300s / warning）

**可能原因**：① `call_kind='debug'` 的调试调用混进了错误率（平台预置 PromQL 已排除 debug，**自建看板常常漏排除**）；② 样本量太小导致比率抖动；③ 智能体侧把业务失败返回成 `HTTP 200 + 非 0 code` 且未在包络内正确落 `biz_code`。

**诊断命令**：

```sql
SELECT call_kind, result, biz_code, count(*)
  FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND started_at > now() - interval '30 minutes'
 GROUP BY call_kind, result, biz_code
 ORDER BY count(*) DESC;
```

```promql
sum(rate(agent_errors_total{tenant_id="tn_HKJ6AZ058QXEZRJ6VZVHNK65B4",project_id="prj_P55QGHHZHXQEWB8M5NDMZNRRF3",agent_id="agt_1K2P91GHFKZVE0G9F31RQ3HABX",call_kind!="debug"}[5m])) / sum(rate(agent_call_total{tenant_id="tn_HKJ6AZ058QXEZRJ6VZVHNK65B4",project_id="prj_P55QGHHZHXQEWB8M5NDMZNRRF3",agent_id="agt_1K2P91GHFKZVE0G9F31RQ3HABX",call_kind!="debug"}[5m]))
```

**处置动作**：看板 PromQL **必须**带 `call_kind!="debug"`（O-21 / O-30）；分母为 0 时按 0 处理不触发（R-40）；把误报归因到 debug 的，回到 [接入手册](./onboarding-agent.md) 第 9 步改用正式 invoke 而不是 debug 接口。

### 6.2 症状：`agent_offline` 告警抖动（`heartbeat_lost > 0` / 300s / critical）

**可能原因**：① 心跳间隔大于 `heartbeat_interval_sec`，抖动一次就翻转 `agent_online`；② 心跳请求偶发 `40008` / `40009`；③ 智能体多副本上报时 `instance_id` 混用。

**诊断命令**：

```sql
SELECT instance_id, source, observed_status, observed_at, consecutive_fail
  FROM agent_health_evidence
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND observed_at > now() - interval '30 minutes'
 ORDER BY observed_at DESC
 LIMIT 50;
```

**处置动作**：心跳间隔应 ≥ `health.heartbeat_interval_sec` 且远小于 `offline_timeout_sec`；`offline_timeout_sec >= heartbeat_interval_sec * 2`（R-01）留足余量；多副本场景用**各自独立的 `instance_id`** 上报。

### 6.3 症状：告警一直是 `firing`，条件已恢复却不 `resolved`

**可能原因**：① 恢复去抖要求**连续 M=3 个评估周期**不满足（评估周期 60s，即约 3 分钟）；② 条件仍在小幅波动；③ 规则被禁用（`enabled=false`）导致不再评估，**已存在的 `firing` 实例不会自动 `resolved`**（R-21）。

**诊断命令**：

```bash
curl -sS -H "Authorization: Bearer $USER_JWT" \
  "$BASE_URL/v1/projects/$PROJECT_ID/alerts?status=firing" | jq '.data.items[] | {id, rule_id, severity, metric_value, started_at}'
curl -sS -H "Authorization: Bearer $USER_JWT" \
  "$BASE_URL/v1/projects/$PROJECT_ID/alert-rules" | jq '.data.items[] | {id, name, metric, threshold, window_sec, severity, enabled}'
```

**处置动作**：确认规则 `enabled=true`；连续 3 个评估周期不满足后自动置 `resolved`；`resolved` 是终态，再次满足会**新建**一条实例（R-22）；需要人工接手时用 `POST /v1/alerts/{alert_id}/ack`（幂等，ack 不改变 `started_at`）。

### 6.4 症状：`concurrency_saturated`（`inflight >= 1` / 60s）或 `p99_latency_high`（`p99_latency_ms > 10000` / 300s）常驻

**可能原因**：① `concurrency_saturated` 的默认阈值是 **1**，任何并发都会被触发；② 阈值量纲与能力名不匹配（R-11）；③ `inflight` 是 gauge 类，PromQL 用 `max_over_time` 而非 `rate`。

**诊断命令**：

```promql
max_over_time(agent_inflight{tenant_id="tn_HKJ6AZ058QXEZRJ6VZVHNK65B4",project_id="prj_P55QGHHZHXQEWB8M5NDMZNRRF3",agent_id="agt_1K2P91GHFKZVE0G9F31RQ3HABX"}[5m])
```

```promql
histogram_quantile(0.99, sum by (le) (rate(agent_call_duration_ms_bucket{tenant_id="tn_HKJ6AZ058QXEZRJ6VZVHNK65B4",project_id="prj_P55QGHHZHXQEWB8M5NDMZNRRF3",agent_id="agt_1K2P91GHFKZVE0G9F31RQ3HABX",call_kind!="debug"}[5m])))
```

**处置动作**：按 `PATCH /v1/projects/{project_id}/alert-rules/{rule_id}` 调整 `threshold` / `window_sec`（`expr` 由平台预置，**用户不可自定义**，C-29）；比率类阈值取值域 0~1、计数类为绝对值、时延类单位毫秒、时长类单位秒（R-11）。
