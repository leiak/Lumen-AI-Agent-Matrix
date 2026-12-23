# 智能体接入手册（端到端操作手册）

> 从零把一个智能体接入 AgentVisor 平台：Manifest 编写 → 预校验 → 密钥准备 → 注册 → 心跳 → 调用 → 凭证轮换 → 灰度上线的全流程可复制操作。

**真源状态**：本文档是**智能体接入操作步骤与验收清单**的唯一真源；Manifest 结构、错误码、API 路径与响应字段分别以 [Manifest Schema](../../contracts/agent-manifest.schema.json)、[错误码真源](../../contracts/error-codes.yaml)、[平台 API 契约](../../contracts/openapi.yaml) 为准。

## 相关

- [故障排查手册](./troubleshooting.md) —— 接入过程中命中异常错误码时的按症状索引
- [事故响应手册](./incident-response.md) —— 接入完成后的运行期事故分级与止损
- [智能体注册清单 Schema](../../contracts/agent-manifest.schema.json) —— Manifest 字段与跨字段规则 R-01 ~ R-10
- [平台 API 契约](../../contracts/openapi.yaml) —— 本手册调用的全部端点与响应结构
- [错误码真源](../../contracts/error-codes.yaml) —— `code → HTTP` 映射（是函数）
- [统一响应包络](../../contracts/response-envelope.schema.json) —— 恒定 6 项字段
- [状态机与健康裁决](../../domain/state-machines.md) —— 期望态 / 观测态二分与 Health Evaluator
- [术语表与命名约定](../../glossary.md) —— ID 前缀与枚举值
- [配置与环境变量清单](../../operations/config-env.md) —— 环境变量名唯一真源
- [里程碑硬指标](../../roadmap/milestones.md) —— 本手册对应 M1 的验收口径

## 0. 通用约定

所有命令在**同一台终端**执行，先导出变量（`PROJECT_ID` 必须是 `prj_` + 26 位 Crockford Base32 字符；`ENVIRONMENT` 是**环境名**而非 id，C-07）：

```bash
export BASE_URL="http://localhost:8080"
export PROJECT_ID="prj_P55QGHHZHXQEWB8M5NDMZNRRF3"
export TENANT_ID="tn_HKJ6AZ058QXEZRJ6VZVHNK65B4"
export ENVIRONMENT="staging"
export BOOTSTRAP_KEY="ak_live_9f3c_1e9a5c2f8046b3d7e9c1a5f0b2d4e6a8"
```

### 0.1 取得租户级 bootstrap key（**只有第一个智能体需要**）

**前置**：你是该项目的 **`project_owner`**。签发权限点 `bootstrap_credential:create`
**只授予 `project_owner`**——`project_admin` 不具备（RP-14）。

**为什么需要它**：租户里**一个智能体都还没有**的时候，谁来注册第一个？
bootstrap key 就是那把"引导钥匙"：它**不绑定**任何智能体，作用面是**整个租户**的
注册 / 校验端点（AS-29）。注册成功后平台会签发该智能体自己的 **Agent Key**，
此后心跳 / 上报都用 Agent Key，bootstrap key 就退役了。

**操作**：

```bash
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/bootstrap-credentials" \
  -H "Authorization: Bearer $USER_JWT" \
  -H "Content-Type: application/json" \
  -d '{}' | tee bootstrap-response.json | jq .
```

**预期响应**（HTTP 201）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "id": "cred_7KQ2M9XR4TB6VH1JZD8N3P5CWF",
    "type": "bootstrap",
    "scope": "tenant",
    "status": "active",
    "key_prefix": "ak_live_9f3c",
    "expires_at": "2026-12-13T10:00:00Z",
    "created_at": "2026-12-12T10:00:00Z",
    "key": "ak_live_9f3c_1e9a5c2f8046b3d7e9c1a5f0b2d4e6a8"
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:00:00Z"
}
```

```bash
export BOOTSTRAP_KEY=$(jq -r '.data.key' bootstrap-response.json)
```

> **明文仅此一次**（AS-22）：`data.key` 之后**任何接口都拿不回**——
> 列表与吊销端点只给 `key_prefix`。立刻把它写进接入方密钥库；
> 平台侧只留 `key_hash` / `key_lookup` / `key_prefix`（AS-14）。
>
> **有效期由服务端定死**（AS-30）：默认 `AUTH_BOOTSTRAP_KEY_TTL_SEC` = 24h。
> 请求体可以指定**更早**的 `expires_at`（`-d '{"expires_at":"2026-12-12T18:00:00Z"}'`），
> **不得延长**——超上限 → `10001`，`details.field = "expires_at"`。
>
> **用完即弃**：第 5 步注册成功后立刻吊销（**立即生效**，AS-31），
> 或者等它自然过期。吊销**不**影响已经注册好的智能体（AS-32）。

**常见错误码与处置**：`40004` → 你的角色不是 `project_owner`（`project_admin` 也不够）；
`10001` → `expires_at` 超出了服务端允许的范围，去掉该字段用默认值；
`40001` → 不是该项目成员。

**列出现有 bootstrap 凭证**（只返回 `key_prefix`，永不返回明文）：

```bash
curl -sS -H "Authorization: Bearer $USER_JWT" \
  "$BASE_URL/v1/projects/$PROJECT_ID/bootstrap-credentials" | jq '.data.items[] | {id, status, key_prefix, expires_at}'
```

**吊销一把 bootstrap 凭证**（立即生效，幂等）：

```bash
curl -sS -X DELETE \
  "$BASE_URL/v1/projects/$PROJECT_ID/bootstrap-credentials/$CRED_ID" \
  -H "Authorization: Bearer $USER_JWT" | jq .
```

## 1. 准备环境

**前置**：拥有目标项目 `agent:register` 权限点（`developer` 及以上）；已拿到租户级 bootstrap key（`scope=tenant` 的入向凭证）。
**操作**：

```bash
curl -sS -H "Authorization: Bearer $USER_JWT" \
  "$BASE_URL/v1/projects/$PROJECT_ID" | jq '.data | {id, name, status}'
curl -sS -H "Authorization: Bearer $USER_JWT" \
  "$BASE_URL/v1/projects/$PROJECT_ID/environments" | jq '.data.items[] | {id, name, is_default}'
env | grep -E '^(PLATFORM_ENV|PLATFORM_AUTO_CREATE_ENVIRONMENT|PLATFORM_FEATURES_ADAPTER|PLATFORM_FEATURES_DEBUG|AUTH_BOOTSTRAP_KEY_TTL_SEC)='
```

**预期响应**（HTTP 200）：

```json
{
  "code": 0,
  "message": "success",
  "data": { "id": "prj_P55QGHHZHXQEWB8M5NDMZNRRF3", "name": "alpha", "status": "active" },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:00:00Z"
}
```

**规则核对**：`environment=prod` 时 `runtime.base_url` 必须 `https://` 开头（R-08）；`auth.type=none` 仅允许非 `prod`（R-02）；目标环境不存在且未开 `PLATFORM_AUTO_CREATE_ENVIRONMENT` → `20009`。
**常见错误码与处置**：`40001`（无项目权限）→ 加入 `project_members`；`40002`（未认证）→ 换有效 OIDC JWT；`40004`（角色权限不足）→ 角色升到 `developer` 及以上。

## 2. 编写 Manifest

**前置**：智能体在目标环境可达；出向密钥的 `secret_ref` 路径已规划。
**操作**（写入 `manifest.json`）：

```bash
cat > manifest.json <<'JSON'
{
  "schema_version": "1.1",
  "agent": { "name": "contract-reviewer", "display_name": "合同审阅智能体", "type": "llm_agent", "version": "1.0.0", "description": "对上传的合同文本做条款风险审阅并输出结构化结论。", "owner_team": "risk-platform", "tags": ["contract", "llm"] },
  "project": { "project_id": "prj_P55QGHHZHXQEWB8M5NDMZNRRF3", "environment": "staging" },
  "runtime": { "protocol": "https", "contract_mode": "native", "base_url": "https://agent.internal.example.com", "invoke_path": "/v1/invoke", "health_path": "/healthz", "streaming": true, "async_task": true, "timeout_ms": 30000 },
  "auth": { "type": "api_key", "header": "X-Api-Key", "secret_ref": "secret://project/prj_P55QGHHZHXQEWB8M5NDMZNRRF3/openai_key" },
  "capabilities": [
    {
      "name": "review_contract",
      "description": "审阅合同文本并返回条款级风险结论。",
      "input_schema": { "type": "object", "required": ["text"], "properties": { "text": { "type": "string" }, "language": { "type": "string", "enum": ["zh-CN", "en-US"] } } },
      "output_schema": { "type": "object", "required": ["summary", "risks"], "properties": { "summary": { "type": "string" }, "risks": { "type": "array", "items": { "type": "object", "required": ["clause", "level"], "properties": { "clause": { "type": "string" }, "level": { "type": "string", "enum": ["low", "medium", "high"] }, "suggestion": { "type": "string" } } } } } },
      "supports_stream": true,
      "supports_async": true,
      "tags": ["contract"]
    },
    {
      "name": "summarize_clause",
      "description": "对单个条款做摘要。",
      "input_schema": { "type": "object", "required": ["clause"], "properties": { "clause": { "type": "string" } } },
      "output_schema": { "type": "object", "required": ["text"], "properties": { "text": { "type": "string" } } },
      "supports_stream": false,
      "supports_async": false
    }
  ],
  "dependencies": [ { "agent_name": "document-parser", "capability": "parse_document", "optional": true } ],
  "resources": { "max_concurrency": 100, "rate_limit_qps": 50 },
  "observability": { "log_report": true, "metrics_report": true, "trace_propagation": true },
  "health": { "heartbeat_interval_sec": 30, "offline_timeout_sec": 90 }
}
JSON
```

**规则核对**：`offline_timeout_sec (90) >= heartbeat_interval_sec (30) × 2 = 60`（R-01 ✓）；`runtime.streaming/async_task=true` 允许能力级 `supports_stream/supports_async=true`（R-04/R-05 ✓）；`contract_mode=native` 无需 `adapter`（R-06 ✓）；`protocol=https` 与 `base_url` 一致（R-07 ✓）；`dependencies[].agent_name` 不等于自身 `agent.name`（R-09 ✓）。
**常见错误码与处置**：`20001` → 按 `details.errors` 的 JSON Pointer 逐条修；`20006`（能力名重复）→ 改 `capabilities[].name`；`20007`（Schema 非法）→ `input_schema` / `output_schema` 的 `type` 必须是 `object`。

## 3. 预校验（不落库）

**前置**：`manifest.json` 已生成。
**操作**：

```bash
jq -n --slurpfile m manifest.json '{manifest: $m[0]}' > validate-request.json
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/validate" \
  -H "Content-Type: application/json" -H "X-Agent-Key: $BOOTSTRAP_KEY" \
  --data @validate-request.json | jq .
```

**预期响应**（HTTP 200，`code=0`）：

```json
{
  "code": 0,
  "message": "success",
  "data": { "valid": true, "errors": [] },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:00:05Z"
}
```

**校验失败响应**（HTTP 400，`code=20001`）：

```json
{
  "code": 20001,
  "message": "manifest validation failed",
  "data": null,
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:00:05Z",
  "details": {
    "errors": [
      {
        "path": "/health/offline_timeout_sec",
        "keyword": "R-01",
        "message": "offline_timeout_sec must be >= heartbeat_interval_sec * 2",
        "code": 20001
      }
    ]
  }
}
```

**常见错误码与处置**：`20001` / `20006` / `20007` / `20015` / `20016` / `20017` 见文末对照表。

## 4. 准备密钥

**前置**：Vault 可达；`secret_ref` 的 scope 为 `project` 时路径第二段必须是项目 id。
**操作**：

```bash
export VAULT_ADDR="http://vault:8200"
vault kv put secret/project/$PROJECT_ID/openai_key value="sk-REPLACE_ME"
vault kv get -field=metadata secret/project/$PROJECT_ID/openai_key
```

**预期响应**：

```
==== data ====
metadata
----
created_time    2026-12-12T10:00:00Z
custom_metadata
----
```

**常见错误码与处置**：密钥服务不可用 → `50007 SECRET_UNAVAILABLE`（查 `KMS_VAULT_ADDR` / `KMS_VAULT_AUTH_METHOD` / `KMS_VAULT_ROLE_ID`）；`secret_ref` 路径写错 scope → 注册时 `20001`（不满足 `^secret://(platform|tenant|project|environment|deployment)/.../...$`）。

## 5. 注册

**前置**：第 3 步 `valid=true`；第 4 步密钥已存在。
**操作**：

```bash
jq '{manifest: ., dry_run: false}' manifest.json > register-request.json
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/register" \
  -H "Content-Type: application/json" -H "X-Agent-Key: $BOOTSTRAP_KEY" \
  -H "Idempotency-Key: reg-contract-reviewer-1.0.0" \
  --data @register-request.json | tee register-response.json | jq .
```

**预期响应**（HTTP 201）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "agent_id": "agt_1K2P91GHFKZVE0G9F31RQ3HABX",
    "version_id": "agv_XSM4XRNB3Y3W75YNKM3RHZHZ70",
    "deployment_id": "dep_JB3R43RTP9VHBZJ828N041B2AH",
    "instance_id": "inst_H928SGC2STR8RFAP12WRYDNJ7M",
    "environment_id": "env_1QKDMEV5GRQADMGDJDYSCXJYMZ",
    "status": "registering",
    "credential": {
      "type": "api_key",
      "key": "ak_live_7c1b_9a2f4e6d8b30c3f1a7b5e9d2c8f4a6b8",
      "secret_ref": "secret://project/prj_P55QGHHZHXQEWB8M5NDMZNRRF3/openai_key",
      "expires_at": null
    },
    "idempotent": false
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:01:00Z"
}
```

**立刻取出 ID**：

```bash
export AGENT_ID=$(jq -r '.data.agent_id' register-response.json)
export VERSION_ID=$(jq -r '.data.version_id' register-response.json)
export DEPLOYMENT_ID=$(jq -r '.data.deployment_id' register-response.json)
export INSTANCE_ID=$(jq -r '.data.instance_id' register-response.json)
export AGENT_KEY=$(jq -r '.data.credential.key' register-response.json)
```

> **`credential.key` 明文仅此一次返回，永不重复下发**（C-14 / M1-6）。立即写入接入方密钥库；`GET .../credentials` 永远只返回 `key_prefix`。
> **常见错误码与处置**：`20005`（名称冲突）→ 租户内同名（大小写不敏感）；`20002` → 见第 6 步；`20008`（健康检查失败）→ 检查 `runtime.health_path` 可达性；`10010` → 换 `Idempotency-Key` 或保持 body 一致。

## 6. 幂等复注册（验证幂等语义）

**前置**：第 5 步成功。
**操作**：

```bash
# 6a) 同 body 再注册一次 → 期望 200 且 idempotent=true
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/register" \
  -H "Content-Type: application/json" -H "X-Agent-Key: $BOOTSTRAP_KEY" \
  --data @register-request.json -w '\nHTTP %{http_code}\n'
# 6b) 改一个字段再注册 → 期望 409 / 20002
jq '.agent.description = "合同条款风险审阅（v2 文案）。"' manifest.json > register-request-v2.json
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/register" \
  -H "Content-Type: application/json" -H "X-Agent-Key: $BOOTSTRAP_KEY" \
  --data @register-request-v2.json -w '\nHTTP %{http_code}\n'
```

**预期响应**（6a，HTTP 200）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "agent_id": "agt_1K2P91GHFKZVE0G9F31RQ3HABX",
    "version_id": "agv_XSM4XRNB3Y3W75YNKM3RHZHZ70",
    "idempotent": true
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:01:30Z"
}
```

**预期响应**（6b，HTTP 409）：

```json
{
  "code": 20002,
  "message": "agent version already exists",
  "data": null,
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:01:40Z",
  "details": {
    "agent_id": "agt_1K2P91GHFKZVE0G9F31RQ3HABX",
    "version": "1.0.0",
    "manifest_hash": "9f2c1d7e5b2a4c8e0f3a6b9d1e7c4a80"
  }
}
```

**常见错误码与处置**：`20002` → 同版本内容已变，**提升版本号**（如 `1.0.1`）再注册；`10010` → 同一 `Idempotency-Key` 配了不同 body。

## 7. 启用部署

**前置**：注册完成，部署期望态为 `registering` 或 `draft`。
**部署 ID 从哪来**：`GET /v1/projects/{project_id}/agents/{agent_id}` 的响应里有
`data.deployment_id`（同环境多版本共存时可能有多条，按环境与版本挑对应那条）。

**操作**（期望态按**部署**粒度迁移，路径上带 `deployment_id`）：

```bash
curl -sS -X POST \
  "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/deployments/$DEPLOYMENT_ID/enable" \
  -H "Authorization: Bearer $USER_JWT" | jq .
```

**预期响应**（HTTP 200）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "deployment_id": "dep_01HZY3K9MNPQRSTVWXYZ01234AB",
    "agent_id": "agt_01HZY3K9MNPQRSTVWXYZ01234AB",
    "version_id": "ver_01HZY3K9MNPQRSTVWXYZ01234AB",
    "status": "enabled",
    "changed": true
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:02:00Z"
}
```

> `changed = true` 表示这次**真的**迁移了期望态。目标态已经达成时返回 HTTP 200 且
> `changed = false`，**不写库、不写审计**——重复调用是安全的（I-19）。

**常见错误码与处置**：`20012`（部署状态非法）→ 期望态不在 `draft/registering/disabled/deprecated`，`details.allowed_actions` 告诉你当前态能做什么；`20011`（部署不存在）→ 该部署不属于此 project + agent（或已软删除）；`40004` → 需 `agent:enable` 权限点。

> **禁用**用同构端点：`POST .../deployments/{deployment_id}/disable`（权限点 `agent:disable`），
> 允许的来源态只有 `enabled`。详见 [状态机 §2.1](../../domain/state-machines.md)。

## 8. 心跳上报

**前置**：已拿到 `AGENT_KEY`；智能体进程已启动。
**操作**（智能体侧周期调用，`heartbeat_interval_sec=30`）：

```bash
curl -sS -X POST "$BASE_URL/v1/agents/$AGENT_ID/heartbeat" \
  -H "Content-Type: application/json" -H "X-Agent-Key: $AGENT_KEY" \
  -d '{"instance_id":"inst_H928SGC2STR8RFAP12WRYDNJ7M","status":"healthy","reason":"all capabilities ready","metrics":{"inflight":0,"qps":0,"memory_mb":256,"queue_depth":0},"timestamp":"2026-12-12T10:02:30Z"}' | jq .
```

**预期响应**（HTTP 200）：

```json
{
  "code": 0,
  "message": "success",
  "data": { "next_heartbeat_in_sec": 30, "server_time": "2026-12-12T10:02:30Z" },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:02:30Z"
}
```

**关键语义**：服务端**以 Agent Key 反查出的 `agent_id` 为准**，路径中的 `agent_id` 只作一致性校验，不一致返回 `40009`（C-39 / C-40）。心跳只写 `agent_health_evidence`（`source='heartbeat'`），观测态由 Health Evaluator 按 `status_report > heartbeat > probe` 裁决（C-08）。
**常见错误码与处置**：`40008`（Agent Key 无效）→ `reason` ∈ `not_found|revoked|expired|malformed`；`40009` → 用 key 反查出的 id；`40002` → 该端点用 `X-Agent-Key` 而非 Bearer JWT。

## 9. 首次同步调用

**前置**：部署已 `enabled`，且已有新鲜心跳（否则 `30001`）。
**操作**：

```bash
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/invoke" \
  -H "Content-Type: application/json" -H "Authorization: Bearer $USER_JWT" \
  -H "Idempotency-Key: inv-20261212-0001" \
  -H "traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" \
  -d '{"capability":"review_contract","input":{"text":"本合同自签署之日起生效，乙方承担无限连带责任。","language":"zh-CN"},"options":{"timeout_ms":30000}}' | jq .
```

**预期响应**（HTTP 200）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "summary": "合同存在无限连带责任条款，风险偏高。",
    "risks": [{ "clause": "连带责任", "level": "high", "suggestion": "限定为按份责任并设置责任上限。" }]
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:03:00Z"
}
```

**常见错误码与处置**：`30001`（离线）→ 见 [故障排查](./troubleshooting.md) §2；`30003` / `30014`（能力不支持 / 未声明）→ 检查 Manifest `capabilities[].name`；`30006`（并发超限）→ 扩容或降 QPS；`10010` → 换 `Idempotency-Key` 或保持 body 一致。

## 10. 流式调用（SSE）

**前置**：目标能力 `supports_stream=true` 且 `runtime.streaming=true`。
**操作**：

```bash
curl -sS -N -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/invoke/stream" \
  -H "Content-Type: application/json" -H "Authorization: Bearer $USER_JWT" \
  -H "traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b8-01" \
  -d '{"capability":"review_contract","input":{"text":"本合同自签署之日起生效。"},"options":{"stream":true}}'
```

**预期响应**（`Content-Type: text/event-stream`）：

```
event: start
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234CD","capability":"review_contract"}

event: delta
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234CD","seq":1,"content":"合同"}

event: delta
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234CD","seq":2,"content":"存在无限连带"}

event: end
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234CD","finish_reason":"stop"}
```

**契约要点**：序列固定 `start → (delta | ping)* → end | error`；**每个事件**都带 `trace_id` 与 `span_id`；`delta` 的 `seq` 单调递增（C-09 / O-05）。
**常见错误码与处置**：`30007`（不支持流式）→ 该能力 `supports_stream=false`；`30015`（流式协议违规）→ 智能体侧序列不合规（缺 `start`、`seq` 回退、缺 `end`）。

## 11. 异步调用

**前置**：目标能力 `supports_async=true` 且 `runtime.async_task=true`。
**操作**：

```bash
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/invoke" \
  -H "Content-Type: application/json" -H "Authorization: Bearer $USER_JWT" \
  -H "Idempotency-Key: task-20261212-0001" \
  -d '{"capability":"review_contract","input":{"text":"长合同全文……"},"options":{"async":true}}' \
  | tee async-response.json | jq .
export TASK_ID=$(jq -r '.data.task_id' async-response.json)
export POLL_URL=$(jq -r '.data.poll_url' async-response.json)
curl -sS -H "Authorization: Bearer $USER_JWT" "$BASE_URL/v1/tasks/$TASK_ID" | jq .
curl -sS -X POST -H "Authorization: Bearer $USER_JWT" "$BASE_URL/v1/tasks/$TASK_ID/cancel" | jq .
```

**预期响应**（受理，HTTP 200）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "task_id": "tsk_7KQ2M9XR4TB6VH1JZD8N3P5CWF",
    "status": "pending",
    "poll_url": "/v1/tasks/tsk_7KQ2M9XR4TB6VH1JZD8N3P5CWF"
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:04:00Z"
}
```

**预期响应**（轮询中，HTTP 200；任务失败时仍为 200）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "task_id": "tsk_7KQ2M9XR4TB6VH1JZD8N3P5CWF",
    "status": "running",
    "progress": 40,
    "created_at": "2026-12-12T10:04:00Z",
    "updated_at": "2026-12-12T10:04:12Z"
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:04:12Z"
}
```

**契约要点**：任务最长 **24h**，超时置 `timeout` 并返回 `30009`；结果 > **256KB** 时 `result` 为 `{"__ref":"s3://..."}`（C-56）。取消幂等；向智能体下发取消失败只记 `cancel_failed` 并告警（C-42）。
**常见错误码与处置**：`30008`（不支持异步）→ 能力 `supports_async=false`；`30012`（任务不存在）→ `task_id` 拼错或跨租户；`30011`（任务已取消）→ 重复取消已结束任务。

## 12. 凭证轮换

**前置**：已存在一条入向凭证（`agent_credentials_inbound`，`cred_` 前缀）。
**操作**：

```bash
export CRED_ID=$(curl -sS -H "Authorization: Bearer $USER_JWT" \
  "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/credentials" \
  | jq -r '.data.items[] | select(.direction=="inbound") | .id' | head -n 1)
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/credentials/$CRED_ID/rotate" \
  -H "Authorization: Bearer $USER_JWT" | tee rotate-response.json | jq .
```

**预期响应**（HTTP 200）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "id": "cred_5RT8WQ2XKM9ZVB3ND6HF7JCS4A",
    "agent_id": "agt_1K2P91GHFKZVE0G9F31RQ3HABX",
    "direction": "inbound",
    "type": "api_key",
    "key_prefix": "ak_live_3b7d",
    "status": "active",
    "created_at": "2026-12-12T10:05:00Z",
    "key": "ak_live_3b7d_1e9a5c2f8046b3d7e9c1a5f0b2d4e6a8",
    "grace_until": "2026-12-12T10:06:00Z"
  },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-12T10:05:00Z"
}
```

**双活窗口** = `AUTH_CREDENTIAL_GRACE_MULTIPLIER`（默认 2）× `heartbeat_interval_sec`（30s）= **60 秒**，即 `grace_until` 相对轮换时刻的偏移。窗口内新旧 key 均有效，之后旧 key 自动失效（M5-8）。
**常见错误码与处置**：`20004`（凭证已过期）→ 立即轮换；`40008` → 旧 key 已过双活窗口；`20003`（凭证无效）→ 智能体侧拒绝新 key，检查接入方是否已加载新 key。

## 13. 上线（灰度）

**前置**：新版本已注册且 `enabled`；旧版本仍在 `enabled` 且 `weight>0`。
**操作**：灰度按 `weight` **归一化加权随机**（C-21）。`weight` 是**部署参数**，通过
`updateDeployment` 端点调整（`deployment:update` 权限点），**立即生效**，无需重启智能体：

```bash
# 新版本提到目标比例 10%（旧版本保持 90）
curl -sS -X PATCH \
  "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/deployments/$NEW_DEPLOYMENT_ID" \
  -H "Authorization: Bearer $USER_JWT" \
  -H "Content-Type: application/json" \
  -d '{"weight": 10}' | jq .
```

> `weight` 的取值范围由 `openapi.yaml` 的 `DeploymentUpdate.weight` schema 约束决定
> （`minimum: 0`、`maximum: 10000`），**前端 / 脚本不得硬编码**。
> 权重是**相对值**：写 10 与写 10000 的效果一样——平台按同 `(project, env, agent)` 下
> 所有 `enabled` 部署的权重和**归一化**。

<details>
<summary>等价 SQL（仅在批量/初始化场景使用；应用连接须遵守 RLS 约定：借出连接后先 <code>SET LOCAL app.tenant_id</code>）</summary>

```bash
export PGHOST="postgres" PGPORT="5432" PGDATABASE="agentvisor" PGUSER="visor_app"
psql -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL app.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4';
-- 新版本提到目标比例 10%（旧版本保持 90）
UPDATE agent_deployments
   SET weight = CASE WHEN version_id = 'agv_1HGHZWCSH06EM2ECWTE1RX6QQV' THEN 10 ELSE 90 END,
       updated_at = now()
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND project_id = 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND version_id IN ('agv_1HGHZWCSH06EM2ECWTE1RX6QQV', 'agv_XSM4XRNB3Y3W75YNKM3RHZHZ70');
COMMIT;
SQL
```

</details>

**命中验证**（采样 ≥ 10000 次）：

```sql
SELECT version_id, count(*) AS hits,
       round(100.0 * count(*) / sum(count(*)) OVER (), 2) AS pct
  FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX'
   AND started_at > now() - interval '1 hour'
   AND call_kind <> 'debug'
 GROUP BY version_id;
```

**预期响应**：单条候选 100% 命中；两条 10/90 时命中偏差 ≤ ±2%（M2-3）。每次调用把 `deployment_id` / `version_id` / `hit_weight` 记入 `call_records`。
**回滚**（≤ 5 分钟，M5-6）：旧版本 `weight` 恢复、新版本 `weight` 置 0，或对旧版本执行 `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/disable`（**部署粒度**——只停这一条部署，不影响新版本）。
**常见错误码与处置**：`20012` → 目标部署不在 `enabled`；`40001` / `40004` → 无发布权限；权重改了无变化 → 见 [故障排查](./troubleshooting.md) §5。

## 14. 验收自查清单

- [ ] `PROJECT_ID` 形如 `prj_` + 26 位 Base32 字符；`ENVIRONMENT` 用环境名而非 id
- [ ] bootstrap key 已由 `project_owner` 签发（§0.1），明文已落接入方密钥库；注册成功后已吊销或接受它自然过期
- [ ] Manifest `schema_version=1.1`、`contract_mode=native`、`auth.type=api_key` 且带 `secret_ref`
- [ ] `offline_timeout_sec >= heartbeat_interval_sec * 2`（本例 90 ≥ 60）
- [ ] 2 个能力均声明 `input_schema` / `output_schema` 且 `type=object`
- [ ] `observability` 三个声明位均为 `true`，且智能体侧已直连 OTel Collector / Prometheus
- [ ] `POST /agents/validate` 返回 `valid=true`、`errors=[]`
- [ ] 密钥已创建，`secret://project/<project_id>/openai_key` 可解析
- [ ] 注册返回 201，`data` 含 `agent_id` / `version_id` / `deployment_id` / `instance_id`
- [ ] `credential.key` 明文已落接入方密钥库（平台侧不再可读）
- [ ] 同 body 复注册返回 200 且 `idempotent=true`；改字段复注册返回 409 `20002`
- [ ] 部署已 `enable`，`POST /agents/{agent_id}/deployments/{deployment_id}/enable` 返回 `code=0` 且 `data.changed=true`
- [ ] 心跳返回 200 且含 `data.next_heartbeat_in_sec` / `data.server_time`
- [ ] 首次同步调用返回 200、`code=0`、`data` 符合 `output_schema`
- [ ] 流式序列为 `start → delta(seq 单调递增) → end`，每事件带 `trace_id` + `span_id`
- [ ] 异步返回 `task_id` + `poll_url`，`GET /v1/tasks/{task_id}` 可轮询，取消幂等
- [ ] 轮换返回 `data.key` + `data.grace_until`，双活窗口 = 2 × `heartbeat_interval_sec`
- [ ] 灰度权重已按目标比例调整，`call_records.hit_weight` 实测偏差 ≤ ±2%
- [ ] 回滚路径已演练（改权重 / `POST .../deployments/{deployment_id}/disable`），耗时 ≤ 5 分钟

## 附：常见错误码与处置对照表

| 错误码  | HTTP | 含义                   | 典型原因                                                 | 处置动作                                                                 |
| ------- | ---- | ---------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------ |
| `20001` | 400  | Manifest 校验失败      | 违反 Schema 或 R-01 ~ R-10                               | 按 `details.errors[].path` 逐条修正                                      |
| `20002` | 409  | 版本已存在             | 同 agent + 同 version + 不同 `manifest_hash`             | 提升版本号后重新注册                                                     |
| `20003` | 401  | 凭证无效               | 智能体拒绝平台凭证 / Agent Key                           | 检查接入方是否已加载新 key；轮换凭证                                     |
| `20004` | 410  | 凭证已过期             | 超过 `expires_at`                                        | 立即轮换凭证                                                             |
| `20005` | 409  | 名称冲突               | 租户内 `lower(name)` 已存在                              | 换 `agent.name`（租户级唯一）                                            |
| `20006` | 400  | 能力名重复             | `capabilities[].name` 重复                               | 改能力名                                                                 |
| `20007` | 400  | Schema 非法            | `input_schema` / `output_schema` 的 `type` 不是 `object` | 修正 JSON Schema                                                         |
| `20008` | 503  | 健康检查失败           | `health_path` 不可达                                     | 确认智能体存活与路径；修好后重试                                         |
| `20009` | 409  | 环境不允许             | 环境不存在且未开自动创建 / 环境名非法                    | 建环境或开 `PLATFORM_AUTO_CREATE_ENVIRONMENT`                            |
| `20015` | 400  | 接入模式不支持         | `contract_mode` 非法或缺 `adapter`                       | 改 `contract_mode=native` 或补 `adapter`                                 |
| `20016` | 400  | Manifest 版本不支持    | `schema_version` 不在 `1.0` / `1.1`                      | 改为 `"1.1"`                                                             |
| `20017` | 400  | 依赖声明非法           | 自依赖 / 指向不存在 agent / 缺 capability                | 修 `dependencies[]`                                                      |
| `10010` | 409  | 幂等键冲突             | 同 `Idempotency-Key` 配了不同 body                       | 换 key 或保持 body 完全一致                                              |
| `10006` | 429  | 触发速率限制           | 短窗口速率超限                                           | 按 `Retry-After` 退避；核对 `RATE_LIMIT_*` 与 `resources.rate_limit_qps` |
| `40007` | 429  | 配额超限               | 长窗口配额耗尽                                           | 提配额或等待 `reset_at`                                                  |
| `40001` | 403  | 无项目权限             | 非项目成员 / RLS 拒绝                                    | 加入 `project_members`                                                   |
| `40002` | 401  | 未认证                 | 缺凭据或凭据类型不适用                                   | 按接口认证矩阵选 `X-Agent-Key` 或 Bearer JWT                             |
| `40004` | 403  | 角色权限不足           | 角色缺所需权限点                                         | 升级角色（配额问题请用 `40007`）                                         |
| `40005` | 403  | 无环境权限             | debug 接口限 dev/test                                    | 换环境或申请对应权限                                                     |
| `40008` | 401  | Agent Key 无效         | key 不存在 / 已吊销 / 已过期 / 格式非法                  | 查 `agent_credentials_inbound.status`                                    |
| `40009` | 403  | Agent Key 与资源不匹配 | 路径 `agent_id` 与 key 反查结果不一致                    | 改用 key 反查出的 `agent_id`                                             |
