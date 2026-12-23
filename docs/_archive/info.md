下面把“可视化智能体管理平台”项目里**需要定义的全部规范、模型、接口、协议、治理规则**一次性完整输出，按可落地的交付物组织。你可以直接把这份文档拆成 `docs/` 下的多份规范文件，并作为开发契约。

---

# 0. 文档总览（建议拆分的规范文件）

```text
docs/
  00-glossary.md              术语与命名
  01-roles-permissions.md     角色权限
  02-domain-model.md          领域模型与状态机
  03-database-ddl.md          数据库 DDL
  04-agent-manifest.md        Agent Manifest 规范
  05-response-envelope.md     统一响应包络
  06-error-codes.md           错误码全表
  07-adapter-contract.md      适配器协议
  08-health-heartbeat.md      心跳与健康检查
  09-stream-async.md          流式与异步任务
  10-api-openapi.yaml         接口定义
  11-auth-security.md         认证鉴权与安全
  12-rate-quota.md            限流与配额
  13-audit-events.md          审计与事件总线
  14-observability.md         可观测性字段
  15-alert-rules.md           告警规则
  16-version-compat.md        版本与兼容策略
  17-config-secrets.md        配置与密钥
  18-orchestration.md         编排 DSL
  19-console-views.md         可视化视图字段
  20-engineering.md           工程结构与 SDK
  21-test-acceptance.md       测试与验收
```

---

# 1. 术语与命名规范

## 1.1 术语表

| 术语 | 英文 | 定义 |
|---|---|---|
| 项目 | Project | 管理边界，包含环境、成员、智能体、编排、观测 |
| 环境 | Environment | 项目下的隔离维度：dev/test/staging/prod |
| 智能体定义 | AgentDefinition | 智能体的逻辑定义，含类型、能力、Schema，跨版本稳定 |
| 智能体版本 | AgentVersion | 定义的具体版本，Manifest 快照 |
| 智能体实例 | AgentInstance | 运行时实例，含端点、健康、资源 |
| 部署绑定 | AgentDeployment | Definition/Version 与 Project+Environment+Instance 的绑定 |
| 能力 | Capability | 智能体可执行的动作，含输入输出 Schema |
| 注册凭证 | Credential | 智能体接入平台的凭证 |
| 调用记录 | CallRecord | 一次代理调用的记录 |
| 异步任务 | Task | 长耗时调用产生的任务 |
| 事件 | Event | 平台内部事件总线消息 |
| 审计事件 | AuditEvent | 用户/系统关键操作审计 |
| 编排 | Orchestration | 多智能体/节点的流程编排 |
| 适配器 | Adapter | 平台与异构智能体协议之间的转换层 |

## 1.2 ID 命名规范

统一 `前缀_ULID` 或 `前缀_雪花ID`，全局唯一、有序、不可枚举。

| 对象 | 前缀 | 示例 |
|---|---|---|
| 租户 | `tn_` | tn_01H... |
| 项目 | `prj_` | prj_01H... |
| 环境 | `env_` | env_01H... |
| 智能体定义 | `agt_` | agt_01H... |
| 智能体版本 | `agv_` | agv_01H... |
| 智能体实例 | `inst_` | inst_01H... |
| 部署绑定 | `dep_` | dep_01H... |
| 能力 | `cap_` | cap_01H... |
| 凭证 | `cred_` | cred_01H... |
| 调用记录 | `call_` | call_01H... |
| 任务 | `tsk_` | tsk_01H... |
| Trace | `tr_` | tr_01H... |
| Request | `req_` | req_01H... |
| 事件 | `evt_` | evt_01H... |
| 审计 | `aud_` | aud_01H... |
| 告警规则 | `alr_` | alr_01H... |
| 用户 | `usr_` | usr_01H... |
| 编排 | `orc_` | orc_01H... |

## 1.3 命名约定
- 字段名：`snake_case`
- JSON 字段：`snake_case`
- 枚举值：`lower_snake_case`
- 时间：ISO 8601 UTC，如 `2026-12-12T10:00:00Z`
- 时长：毫秒整数，字段后缀 `_ms`
- 版本号：SemVer `MAJOR.MINOR.PATCH`

---

# 2. 角色与权限定义

## 2.1 角色

| 角色 | 代码 | 说明 |
|---|---|---|
| 租户所有者 | `tenant_owner` | 租户级最高权限 |
| 项目所有者 | `project_owner` | 项目全部权限，含删除 |
| 项目管理员 | `project_admin` | 成员、环境、智能体管理 |
| 开发者 | `developer` | 注册智能体、调试、版本 |
| 运维 | `operator` | 上下线、灰度、告警处理 |
| 调用方 | `invoker` | 仅调用与查看自己调用记录 |
| 只读 | `viewer` | 只读查看 |

## 2.2 权限点（Action）

```text
project:create / project:read / project:update / project:delete
member:invite / member:remove / member:update_role
env:create / env:read / env:update / env:delete
agent:register / agent:read / agent:update / agent:delete
agent:version_create / agent:version_read / agent:version_deprecate
agent:enable / agent:disable / agent:offline / agent:online
agent:invoke / agent:debug
credential:create / credential:rotate / credential:revoke / credential:read
config:read / config:update
metric:read / log:read / trace:read
alert:create / alert:read / alert:update / alert:delete / alert:ack
audit:read
orchestration:create / orchestration:read / orchestration:update / orchestration:run
```

## 2.3 角色-权限矩阵（摘要）

| 权限 | owner | admin | developer | operator | invoker | viewer |
|---|---|---|---|---|---|---|
| project:read | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| member:* | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| agent:register | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| agent:enable/offline | ✅ | ✅ | ❌ | ✅ | ❌ | ❌ |
| agent:invoke | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ |
| credential:rotate | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| metric/log/trace:read | ✅ | ✅ | ✅ | ✅ | 仅自己 | ✅ |
| alert:* | ✅ | ✅ | ❌ | ✅ | ❌ | ❌ |
| audit:read | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |

---

# 3. 领域模型与状态机

## 3.1 实体关系

```text
Tenant 1─N Project 1─N Environment
Project 1─N ProjectMember
Project 1─N AgentDeployment
AgentDefinition 1─N AgentVersion
AgentDefinition 1─N AgentInstance
AgentDeployment N─1 AgentDefinition
AgentDeployment N─1 AgentVersion
AgentDeployment N─1 AgentInstance
AgentDeployment N─1 Environment
AgentVersion 1─N Capability
AgentInstance 1─N AgentCredential
AgentDeployment 1─N CallRecord
CallRecord 1─0..1 Task
Project 1─N AuditEvent
Project 1─N AlertRule
Project 1─N Orchestration
```

## 3.2 状态机

### AgentDeployment 状态
```text
draft → registering → online → degraded → offline → disabled → deprecated → deleted
                ↑         ↓         ↓          ↓
                └─────────┴─────────┴──────────┘ (恢复)
```

| 状态 | 含义 | 可执行动作 |
|---|---|---|
| `draft` | 已创建未提交 | 编辑、删除 |
| `registering` | 注册校验中 | 取消 |
| `online` | 健康可用 | 调用、下线、禁用 |
| `degraded` | 部分能力异常 | 调用、下线 |
| `offline` | 心跳超时/主动下线 | 重新上线、禁用 |
| `disabled` | 管理员禁用 | 启用、删除 |
| `deprecated` | 版本废弃 | 删除 |
| `deleted` | 软删除 | 恢复（管理员） |

### AgentInstance 健康状态
`unknown | healthy | unhealthy | unreachable`

### AgentVersion 状态
`active | deprecated | retired`

### Task 状态
`pending | running | succeeded | failed | canceled | timeout`

### CallRecord 结果
`success | biz_error | timeout | rejected | adapter_error | platform_error`

---

# 4. 数据库 DDL 草案（PostgreSQL）

```sql
-- 租户
CREATE TABLE tenants (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 项目
CREATE TABLE projects (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  name            TEXT NOT NULL,
  display_name    TEXT,
  description     TEXT,
  owner_id        TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active',
  settings        JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ
);

-- 环境
CREATE TABLE environments (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id),
  name            TEXT NOT NULL,             -- dev/test/staging/prod
  display_name    TEXT,
  is_default      BOOLEAN NOT NULL DEFAULT false,
  config          JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

-- 项目成员
CREATE TABLE project_members (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id),
  user_id         TEXT NOT NULL,
  role            TEXT NOT NULL,             -- project_owner/admin/developer/operator/invoker/viewer
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, user_id)
);

-- 智能体定义
CREATE TABLE agents (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  name            TEXT NOT NULL,
  display_name    TEXT,
  type            TEXT NOT NULL,             -- llm_agent/workflow_agent/api_agent/rpa_agent/human_agent
  vendor          TEXT,
  description     TEXT,
  tags            TEXT[] NOT NULL DEFAULT '{}',
  latest_version  TEXT,
  status          TEXT NOT NULL DEFAULT 'active',
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

-- 智能体版本
CREATE TABLE agent_versions (
  id              TEXT PRIMARY KEY,
  agent_id        TEXT NOT NULL REFERENCES agents(id),
  version         TEXT NOT NULL,             -- SemVer
  manifest        JSONB NOT NULL,
  manifest_hash   TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active',
  changelog       TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agent_id, version)
);

-- 能力
CREATE TABLE capabilities (
  id              TEXT PRIMARY KEY,
  agent_version_id TEXT NOT NULL REFERENCES agent_versions(id),
  name            TEXT NOT NULL,
  description     TEXT,
  input_schema    JSONB NOT NULL,
  output_schema   JSONB NOT NULL,
  supports_stream BOOLEAN NOT NULL DEFAULT false,
  supports_async  BOOLEAN NOT NULL DEFAULT false,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agent_version_id, name)
);

-- 智能体实例
CREATE TABLE agent_instances (
  id              TEXT PRIMARY KEY,
  agent_id        TEXT NOT NULL REFERENCES agents(id),
  runtime         JSONB NOT NULL,            -- protocol/base_url/invoke_path 等
  health_status   TEXT NOT NULL DEFAULT 'unknown',
  last_heartbeat_at TIMESTAMPTZ,
  resources       JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 部署绑定
CREATE TABLE agent_deployments (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id),
  environment_id  TEXT NOT NULL REFERENCES environments(id),
  agent_id        TEXT NOT NULL REFERENCES agents(id),
  version_id      TEXT NOT NULL REFERENCES agent_versions(id),
  instance_id     TEXT NOT NULL REFERENCES agent_instances(id),
  status          TEXT NOT NULL DEFAULT 'draft',
  weight          INT NOT NULL DEFAULT 100,  -- 灰度权重
  config          JSONB NOT NULL DEFAULT '{}',
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, environment_id, agent_id, version_id)
);

-- 凭证
CREATE TABLE agent_credentials (
  id              TEXT PRIMARY KEY,
  agent_id        TEXT NOT NULL REFERENCES agents(id),
  project_id      TEXT NOT NULL REFERENCES projects(id),
  type            TEXT NOT NULL,             -- api_key/oauth2/mtls
  key_hash        TEXT NOT NULL,             -- 哈希存储
  key_prefix      TEXT NOT NULL,             -- 展示用前缀
  status          TEXT NOT NULL DEFAULT 'active',
  expires_at      TIMESTAMPTZ,
  last_used_at    TIMESTAMPTZ,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 调用记录
CREATE TABLE call_records (
  id              TEXT PRIMARY KEY,
  trace_id        TEXT NOT NULL,
  request_id      TEXT NOT NULL,
  project_id      TEXT NOT NULL,
  environment_id  TEXT NOT NULL,
  deployment_id   TEXT NOT NULL,
  agent_id        TEXT NOT NULL,
  capability      TEXT NOT NULL,
  caller_id       TEXT,
  result          TEXT NOT NULL,
  biz_code        INT,
  http_status     INT,
  duration_ms     INT,
  input_size      INT,
  output_size     INT,
  error_message   TEXT,
  started_at      TIMESTAMPTZ NOT NULL,
  finished_at     TIMESTAMPTZ,
  meta            JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_call_trace ON call_records(trace_id);
CREATE INDEX idx_call_project_time ON call_records(project_id, started_at DESC);

-- 异步任务
CREATE TABLE tasks (
  id              TEXT PRIMARY KEY,
  call_id         TEXT REFERENCES call_records(id),
  project_id      TEXT NOT NULL,
  deployment_id   TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',
  progress        INT NOT NULL DEFAULT 0,
  result          JSONB,
  error_code      INT,
  error_message   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at     TIMESTAMPTZ
);

-- 审计事件
CREATE TABLE audit_events (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  project_id      TEXT,
  actor_id        TEXT NOT NULL,
  actor_type      TEXT NOT NULL,             -- user/system/agent
  action          TEXT NOT NULL,
  resource_type   TEXT NOT NULL,
  resource_id     TEXT,
  trace_id        TEXT,
  ip              TEXT,
  user_agent      TEXT,
  detail          JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_project_time ON audit_events(project_id, created_at DESC);

-- 告警规则
CREATE TABLE alert_rules (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL,
  name            TEXT NOT NULL,
  target_type     TEXT NOT NULL,             -- agent/deployment/project
  target_id       TEXT,
  metric          TEXT NOT NULL,             -- error_rate/p99_latency/heartbeat_lost/qps
  operator        TEXT NOT NULL,             -- gt/gte/lt/lte/eq
  threshold       NUMERIC NOT NULL,
  window_sec      INT NOT NULL,
  severity        TEXT NOT NULL,             -- info/warning/critical
  channels        JSONB NOT NULL DEFAULT '[]',
  enabled         BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 编排
CREATE TABLE orchestrations (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL,
  environment_id  TEXT NOT NULL,
  name            TEXT NOT NULL,
  version         TEXT NOT NULL,
  dsl             JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft',
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 事件总线 outbox（可选）
CREATE TABLE event_outbox (
  id              TEXT PRIMARY KEY,
  event_type      TEXT NOT NULL,
  aggregate_type  TEXT NOT NULL,
  aggregate_id    TEXT NOT NULL,
  payload         JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at    TIMESTAMPTZ
);
```

---

# 5. Agent Manifest 规范

## 5.1 完整字段定义

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema_version` | string | ✅ | Manifest 版本，如 `1.0` |
| `agent.name` | string | ✅ | 唯一名，`^[a-z][a-z0-9-]{2,63}$` |
| `agent.display_name` | string | ✅ | 展示名 |
| `agent.type` | enum | ✅ | `llm_agent/workflow_agent/api_agent/rpa_agent/human_agent` |
| `agent.version` | string | ✅ | SemVer |
| `agent.description` | string | ✅ | 描述 |
| `agent.vendor` | string | ❌ | 厂商/团队 |
| `agent.tags` | string[] | ❌ | 标签 |
| `project.project_id` | string | ✅ | 注册目标项目 |
| `project.environment` | string | ✅ | 环境名 |
| `runtime.protocol` | enum | ✅ | `http/https/grpc/ws/mq` |
| `runtime.base_url` | string | ✅ | 基础地址 |
| `runtime.invoke_path` | string | ✅ | 调用路径 |
| `runtime.health_path` | string | ✅ | 健康检查路径 |
| `runtime.streaming` | bool | ✅ | 是否支持流式 |
| `runtime.async_task` | bool | ✅ | 是否支持异步任务 |
| `runtime.timeout_ms` | int | ✅ | 默认超时，100~600000 |
| `auth.type` | enum | ✅ | `api_key/oauth2/mtls/none` |
| `auth.header` | string | 条件 | api_key 时必填 |
| `auth.token_url` | string | 条件 | oauth2 时必填 |
| `capabilities[]` | object[] | ✅ | 至少 1 个 |
| `capabilities[].name` | string | ✅ | `^[a-z][a-z0-9_]{1,63}$` |
| `capabilities[].description` | string | ✅ | |
| `capabilities[].input_schema` | JSON Schema | ✅ | 对象类型 |
| `capabilities[].output_schema` | JSON Schema | ✅ | 对象类型 |
| `capabilities[].supports_stream` | bool | ✅ | |
| `capabilities[].supports_async` | bool | ✅ | |
| `resources.max_concurrency` | int | ✅ | ≥1 |
| `resources.rate_limit_qps` | int | ✅ | ≥0 |
| `resources.max_payload_bytes` | int | ❌ | 默认 1MB |
| `observability.log_report` | bool | ✅ | |
| `observability.metrics_report` | bool | ✅ | |
| `observability.trace_propagation` | bool | ✅ | |
| `health.heartbeat_interval_sec` | int | ✅ | 10~300 |
| `health.offline_timeout_sec` | int | ✅ | ≥ interval*2 |
| `lifecycle.deprecate_after` | string(date) | ❌ | 计划废弃日期 |
| `metadata` | object | ❌ | 扩展字段 |

## 5.2 JSON Schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://platform.example.com/schemas/agent-manifest-1.0.json",
  "title": "AgentManifest",
  "type": "object",
  "required": ["schema_version", "agent", "project", "runtime", "auth", "capabilities", "resources", "observability", "health"],
  "additionalProperties": false,
  "properties": {
    "schema_version": { "type": "string", "enum": ["1.0"] },
    "agent": {
      "type": "object",
      "required": ["name", "display_name", "type", "version", "description"],
      "additionalProperties": false,
      "properties": {
        "name": { "type": "string", "pattern": "^[a-z][a-z0-9-]{2,63}$" },
        "display_name": { "type": "string", "minLength": 1, "maxLength": 128 },
        "type": { "type": "string", "enum": ["llm_agent","workflow_agent","api_agent","rpa_agent","human_agent"] },
        "version": { "type": "string", "pattern": "^\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$" },
        "description": { "type": "string", "maxLength": 1024 },
        "vendor": { "type": "string", "maxLength": 128 },
        "tags": { "type": "array", "items": { "type": "string", "maxLength": 32 }, "maxItems": 20 }
      }
    },
    "project": {
      "type": "object",
      "required": ["project_id", "environment"],
      "additionalProperties": false,
      "properties": {
        "project_id": { "type": "string", "pattern": "^prj_[0-9A-Za-z]+$" },
        "environment": { "type": "string", "enum": ["dev","test","staging","prod"] }
      }
    },
    "runtime": {
      "type": "object",
      "required": ["protocol","base_url","invoke_path","health_path","streaming","async_task","timeout_ms"],
      "additionalProperties": false,
      "properties": {
        "protocol": { "type": "string", "enum": ["http","https","grpc","ws","mq"] },
        "base_url": { "type": "string", "format": "uri" },
        "invoke_path": { "type": "string", "pattern": "^/" },
        "health_path": { "type": "string", "pattern": "^/" },
        "streaming": { "type": "boolean" },
        "async_task": { "type": "boolean" },
        "timeout_ms": { "type": "integer", "minimum": 100, "maximum": 600000 }
      }
    },
    "auth": {
      "type": "object",
      "required": ["type"],
      "properties": {
        "type": { "type": "string", "enum": ["api_key","oauth2","mtls","none"] },
        "header": { "type": "string" },
        "token_url": { "type": "string", "format": "uri" },
        "scopes": { "type": "array", "items": { "type": "string" } }
      }
    },
    "capabilities": {
      "type": "array",
      "minItems": 1,
      "maxItems": 50,
      "items": {
        "type": "object",
        "required": ["name","description","input_schema","output_schema","supports_stream","supports_async"],
        "additionalProperties": false,
        "properties": {
          "name": { "type": "string", "pattern": "^[a-z][a-z0-9_]{1,63}$" },
          "description": { "type": "string", "maxLength": 512 },
          "input_schema": { "type": "object" },
          "output_schema": { "type": "object" },
          "supports_stream": { "type": "boolean" },
          "supports_async": { "type": "boolean" }
        }
      }
    },
    "resources": {
      "type": "object",
      "required": ["max_concurrency","rate_limit_qps"],
      "properties": {
        "max_concurrency": { "type": "integer", "minimum": 1 },
        "rate_limit_qps": { "type": "integer", "minimum": 0 },
        "max_payload_bytes": { "type": "integer", "minimum": 1024, "maximum": 10485760 }
      }
    },
    "observability": {
      "type": "object",
      "required": ["log_report","metrics_report","trace_propagation"],
      "properties": {
        "log_report": { "type": "boolean" },
        "metrics_report": { "type": "boolean" },
        "trace_propagation": { "type": "boolean" }
      }
    },
    "health": {
      "type": "object",
      "required": ["heartbeat_interval_sec","offline_timeout_sec"],
      "properties": {
        "heartbeat_interval_sec": { "type": "integer", "minimum": 10, "maximum": 300 },
        "offline_timeout_sec": { "type": "integer", "minimum": 20, "maximum": 900 }
      }
    },
    "lifecycle": {
      "type": "object",
      "properties": { "deprecate_after": { "type": "string", "format": "date" } }
    },
    "metadata": { "type": "object" }
  }
}
```

## 5.3 校验规则
- `offline_timeout_sec >= heartbeat_interval_sec * 2`
- `capabilities` 名字不得重复
- `input_schema/output_schema` 必须 `type=object`
- `auth.type=none` 时仅允许 `dev` 环境
- `runtime.base_url` 协议必须与 `protocol` 一致
- `agent.version` 与同 agent 已存在版本冲突时返回 `20002`

---

# 6. 统一响应包络

## 6.1 成功
```json
{
  "code": 0,
  "message": "success",
  "data": {},
  "trace_id": "tr_01H...",
  "request_id": "req_01H...",
  "timestamp": "2026-12-12T10:00:00Z"
}
```

## 6.2 失败
```json
{
  "code": 30002,
  "message": "agent invocation timeout",
  "data": null,
  "trace_id": "tr_01H...",
  "request_id": "req_01H...",
  "timestamp": "2026-12-12T10:00:00Z",
  "details": { "agent_id": "agt_01H...", "timeout_ms": 60000 }
}
```

## 6.3 分页
```json
{
  "code": 0,
  "message": "success",
  "data": {
    "items": [],
    "page": 1,
    "page_size": 20,
    "total": 100,
    "has_next": true
  },
  "trace_id": "tr_01H...",
  "request_id": "req_01H...",
  "timestamp": "2026-12-12T10:00:00Z"
}
```

## 6.4 异步任务
```json
{
  "code": 0,
  "message": "accepted",
  "data": {
    "task_id": "tsk_01H...",
    "status": "pending",
    "poll_url": "/v1/tasks/tsk_01H..."
  },
  "trace_id": "tr_01H...",
  "request_id": "req_01H...",
  "timestamp": "2026-12-12T10:00:00Z"
}
```

## 6.5 字段约束
- `code`：int，0 成功，非 0 失败
- `message`：英文短描述，可被 i18n 映射
- `data`：成功时为业务对象，失败时为 `null`
- `trace_id`：必返回，32 位十六进制或 ULID
- `request_id`：网关生成，回传给调用方
- `timestamp`：UTC ISO8601
- `details`：可选，结构化错误上下文

---

# 7. 错误码全表

| 区间 | 类别 |
|---|---|
| 0 | 成功 |
| 1xxxx | 通用/参数/限流 |
| 2xxxx | 注册与生命周期 |
| 3xxxx | 调用与运行时 |
| 4xxxx | 权限/租户/项目 |
| 5xxxx | 平台内部/依赖 |

| code | HTTP | 常量 | 说明 |
|---|---|---|---|
| 0 | 200 | OK | 成功 |
| 10001 | 400 | INVALID_PARAM | 参数校验失败 |
| 10002 | 400 | INVALID_JSON | JSON 解析失败 |
| 10003 | 415 | UNSUPPORTED_CONTENT_TYPE | 不支持的内容类型 |
| 10004 | 404 | NOT_FOUND | 资源不存在 |
| 10005 | 409 | CONFLICT | 资源冲突 |
| 10006 | 429 | RATE_LIMITED | 触发限流 |
| 10007 | 413 | PAYLOAD_TOO_LARGE | 请求体过大 |
| 10008 | 400 | INVALID_CURSOR | 分页游标非法 |
| 20001 | 400 | MANIFEST_INVALID | Manifest 校验失败 |
| 20002 | 409 | AGENT_VERSION_EXISTS | 版本已存在 |
| 20003 | 401 | CREDENTIAL_INVALID | 凭证无效 |
| 20004 | 410 | CREDENTIAL_EXPIRED | 凭证过期 |
| 20005 | 409 | AGENT_NAME_CONFLICT | 智能体名冲突 |
| 20006 | 400 | CAPABILITY_DUPLICATE | 能力名重复 |
| 20007 | 400 | SCHEMA_INVALID | 输入输出 Schema 非法 |
| 20008 | 422 | HEALTH_CHECK_FAILED | 健康检查失败 |
| 20009 | 409 | ENV_NOT_ALLOWED | 环境不允许 |
| 20010 | 400 | VERSION_DEPRECATED | 版本已废弃 |
| 20011 | 404 | DEPLOYMENT_NOT_FOUND | 部署不存在 |
| 20012 | 409 | DEPLOYMENT_STATE_INVALID | 部署状态非法 |
| 30001 | 503 | AGENT_OFFLINE | 智能体离线 |
| 30002 | 504 | AGENT_TIMEOUT | 调用超时 |
| 30003 | 400 | CAPABILITY_UNSUPPORTED | 能力不支持 |
| 30004 | 502 | ADAPTER_ERROR | 适配器错误 |
| 30005 | 502 | AGENT_BAD_RESPONSE | 智能体返回非法 |
| 30006 | 503 | AGENT_OVERLOADED | 并发超限 |
| 30007 | 400 | STREAM_UNSUPPORTED | 不支持流式 |
| 30008 | 400 | ASYNC_UNSUPPORTED | 不支持异步 |
| 30009 | 504 | TASK_TIMEOUT | 任务超时 |
| 30010 | 500 | TASK_FAILED | 任务失败 |
| 30011 | 409 | TASK_CANCELED | 任务已取消 |
| 30012 | 404 | TASK_NOT_FOUND | 任务不存在 |
| 40001 | 403 | PROJECT_FORBIDDEN | 无项目权限 |
| 40002 | 401 | UNAUTHENTICATED | 未认证 |
| 40003 | 403 | TENANT_FORBIDDEN | 无租户权限 |
| 40004 | 403 | ROLE_FORBIDDEN | 角色权限不足 |
| 40005 | 403 | ENV_FORBIDDEN | 无环境权限 |
| 40006 | 401 | TOKEN_EXPIRED | 令牌过期 |
| 50001 | 500 | INTERNAL_ERROR | 平台内部错误 |
| 50002 | 503 | DEPENDENCY_UNAVAILABLE | 依赖不可用 |
| 50003 | 504 | DEPENDENCY_TIMEOUT | 依赖超时 |
| 50004 | 500 | DB_ERROR | 数据库错误 |
| 50005 | 503 | MQ_UNAVAILABLE | 消息队列不可用 |
| 50006 | 500 | SERIALIZATION_ERROR | 序列化错误 |

---

# 8. 适配器协议（Adapter Contract）

平台与异构智能体之间必须实现统一契约。适配器负责把平台统一请求转换为智能体私有协议，并把返回转为统一包络。

## 8.1 适配器必须实现的方法

| 方法 | 说明 |
|---|---|
| `healthCheck(instance)` | 调用 `health_path`，返回健康状态 |
| `invoke(ctx, capability, input, options)` | 同步调用 |
| `invokeStream(ctx, capability, input, options)` | 流式调用，返回事件流 |
| `submitAsync(ctx, capability, input, options)` | 提交异步任务，返回 task_id |
| `pollTask(taskId)` | 查询任务状态 |
| `cancelTask(taskId)` | 取消任务 |
| `translateError(err)` | 私有错误转平台错误码 |
| `injectTrace(ctx)` | 注入 trace 头 |

## 8.2 平台→智能体调用请求头

```http
X-Platform-Request-Id: req_...
X-Platform-Trace-Id: tr_...
X-Platform-Agent-Id: agt_...
X-Platform-Project-Id: prj_...
X-Platform-Environment: dev
X-Platform-Capability: review_contract
X-Platform-Timestamp: 2026-12-12T10:00:00Z
X-Platform-Signature: hmac-sha256(...)
Authorization: Bearer <credential>
```

## 8.3 智能体→平台统一回调请求体

```json
{
  "capability": "review_contract",
  "input": {},
  "options": { "stream": false, "timeout_ms": 60000, "trace_id": "tr_..." }
}
```

## 8.4 智能体返回约束
- 必须返回 `code/message/data`
- 业务错误也走 200，`code` 非 0
- 传输错误用 HTTP 5xx
- `data` 必须符合 `output_schema`

## 8.5 适配器类型
| 类型 | 说明 |
|---|---|
| `http_json` | 通用 HTTP JSON |
| `openai_compatible` | OpenAI 兼容协议 |
| `mcp` | Model Context Protocol |
| `grpc` | gRPC |
| `mq` | 消息队列 |
| `custom` | 自定义脚本适配 |

---

# 9. 心跳与健康检查规范

## 9.1 心跳
- 智能体每 `heartbeat_interval_sec` 调用 `POST /v1/agents/{agent_id}/heartbeat`
- 请求体：
```json
{
  "instance_id": "inst_...",
  "status": "healthy",
  "metrics": { "inflight": 3, "qps": 2.1 },
  "timestamp": "2026-12-12T10:00:00Z"
}
```
- 平台超过 `offline_timeout_sec` 未收到心跳 → 标记 `offline`，触发告警事件 `agent.offline`

## 9.2 健康检查
- 平台主动探测 `health_path`，周期 30s
- 返回 200 且 body `{ "status": "ok" }` 视为健康
- 连续 3 次失败 → `degraded`；连续 5 次 → `offline`

## 9.3 状态上报
`POST /v1/agents/{agent_id}/status`
```json
{ "instance_id": "inst_...", "status": "degraded", "reason": "model_timeout" }
```

---

# 10. 流式与异步任务规范

## 10.1 流式 SSE 事件

```text
event: start
data: {"trace_id":"tr_...","capability":"review_contract"}

event: delta
data: {"seq":1,"content":"..."}

event: delta
data: {"seq":2,"content":"..."}

event: error
data: {"code":30002,"message":"timeout"}

event: end
data: {"finish_reason":"stop","usage":{"input_tokens":100,"output_tokens":200}}
```

规则：
- 必须 `start` 开头、`end` 或 `error` 结尾
- `delta.seq` 单调递增
- 心跳事件 `event: ping` 每 15s
- 客户端断开 → 平台调用适配器 `cancel`

## 10.2 异步任务

提交：
```json
POST /v1/projects/{project_id}/agents/{agent_id}/invoke
{ "capability": "long_task", "input": {}, "options": { "async": true } }
```
返回 `task_id` + `poll_url`。

查询：
```json
GET /v1/tasks/{task_id}
{
  "code": 0,
  "data": {
    "task_id": "tsk_...",
    "status": "running",
    "progress": 40,
    "result": null,
    "error_code": null,
    "created_at": "...",
    "updated_at": "..."
  }
}
```

取消：`POST /v1/tasks/{task_id}/cancel`

规则：
- 任务最长 24h，超时 `30009`
- `result` 必须符合 `output_schema`
- 任务事件写入事件总线：`task.created/updated/finished`

---

# 11. 完整 API 定义

统一前缀 `/v1`，全部返回统一包络。

## 11.1 项目与环境

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/v1/projects` | tenant_owner | 创建项目 |
| GET | `/v1/projects` | 认证 | 项目列表 |
| GET | `/v1/projects/{project_id}` | project:read | 项目详情 |
| PATCH | `/v1/projects/{project_id}` | project:update | 更新项目 |
| DELETE | `/v1/projects/{project_id}` | project:delete | 删除项目 |
| POST | `/v1/projects/{project_id}/environments` | project:admin | 创建环境 |
| GET | `/v1/projects/{project_id}/environments` | project:read | 环境列表 |
| PATCH | `/v1/projects/{project_id}/environments/{env_id}` | project:admin | 更新环境 |
| DELETE | `/v1/projects/{project_id}/environments/{env_id}` | project:admin | 删除环境 |
| POST | `/v1/projects/{project_id}/members` | member:invite | 邀请成员 |
| GET | `/v1/projects/{project_id}/members` | project:read | 成员列表 |
| PATCH | `/v1/projects/{project_id}/members/{user_id}` | member:update_role | 修改角色 |
| DELETE | `/v1/projects/{project_id}/members/{user_id}` | member:remove | 移除成员 |

## 11.2 注册与生命周期

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/projects/{project_id}/agents/register` | 注册/更新 Manifest |
| POST | `/v1/projects/{project_id}/agents/validate` | 仅校验 Manifest |
| GET | `/v1/projects/{project_id}/agents` | 列表（筛选：type/status/env/tag/keyword） |
| GET | `/v1/agents/{agent_id}` | 详情 |
| PATCH | `/v1/agents/{agent_id}` | 更新定义 |
| DELETE | `/v1/agents/{agent_id}` | 软删除 |
| POST | `/v1/agents/{agent_id}/versions` | 新增版本 |
| GET | `/v1/agents/{agent_id}/versions` | 版本列表 |
| GET | `/v1/agents/{agent_id}/versions/{version}` | 版本详情 |
| POST | `/v1/agents/{agent_id}/versions/{version}/deprecate` | 废弃版本 |
| POST | `/v1/agents/{agent_id}/heartbeat` | 心跳 |
| POST | `/v1/agents/{agent_id}/status` | 状态上报 |
| POST | `/v1/agents/{agent_id}/offline` | 主动下线 |
| POST | `/v1/agents/{agent_id}/online` | 重新上线 |
| POST | `/v1/agents/{agent_id}/enable` | 启用 |
| POST | `/v1/agents/{agent_id}/disable` | 禁用 |
| GET | `/v1/agents/{agent_id}/credentials` | 凭证列表 |
| POST | `/v1/agents/{agent_id}/credentials` | 新建凭证 |
| POST | `/v1/agents/{agent_id}/credentials/{cred_id}/rotate` | 轮换 |
| DELETE | `/v1/agents/{agent_id}/credentials/{cred_id}` | 吊销 |

### 注册请求示例
```json
POST /v1/projects/prj_01H/agents/register
{
  "manifest": { ... },
  "credential_id": "cred_01H...",
  "dry_run": false
}
```
响应 `data`：
```json
{
  "agent_id": "agt_01H...",
  "version_id": "agv_01H...",
  "deployment_id": "dep_01H...",
  "instance_id": "inst_01H...",
  "status": "registering",
  "credential": { "type": "api_key", "key": "ak_xxx", "expires_at": "..." }
}
```

## 11.3 调用与调试

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/projects/{project_id}/agents/{agent_id}/invoke` | 同步/异步调用 |
| POST | `/v1/projects/{project_id}/agents/{agent_id}/invoke/stream` | 流式调用 |
| POST | `/v1/agents/{agent_id}/debug` | 调试（仅 dev/test） |
| GET | `/v1/tasks/{task_id}` | 任务查询 |
| POST | `/v1/tasks/{task_id}/cancel` | 任务取消 |

### 调用请求
```json
{
  "capability": "review_contract",
  "input": { "contract_text": "..." },
  "options": {
    "stream": false,
    "async": false,
    "timeout_ms": 60000,
    "trace_id": "tr_..."
  }
}
```

## 11.4 观测与治理

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/agents/{agent_id}/metrics` | 指标查询（时间范围/步长） |
| GET | `/v1/agents/{agent_id}/logs` | 日志查询 |
| GET | `/v1/calls` | 调用记录列表 |
| GET | `/v1/calls/{trace_id}` | 调用链详情 |
| GET | `/v1/projects/{project_id}/topology` | 拓扑 |
| GET | `/v1/projects/{project_id}/overview` | 项目概览 |
| POST | `/v1/projects/{project_id}/alert-rules` | 创建告警规则 |
| GET | `/v1/projects/{project_id}/alert-rules` | 规则列表 |
| PATCH | `/v1/alert-rules/{rule_id}` | 更新规则 |
| DELETE | `/v1/alert-rules/{rule_id}` | 删除规则 |
| GET | `/v1/projects/{project_id}/alerts` | 告警列表 |
| POST | `/v1/alerts/{alert_id}/ack` | 确认告警 |
| GET | `/v1/projects/{project_id}/audit-events` | 审计列表 |

## 11.5 配置与事件

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/agents/{agent_id}/config` | 拉取配置 |
| PUT | `/v1/agents/{agent_id}/config` | 更新配置 |
| POST | `/v1/agents/{agent_id}/events` | 智能体上报事件 |
| WS | `/v1/ws/events` | 实时事件推送 |
| GET | `/v1/events/stream` | SSE 事件流 |

## 11.6 编排

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/projects/{project_id}/orchestrations` | 创建编排 |
| GET | `/v1/projects/{project_id}/orchestrations` | 列表 |
| GET | `/v1/orchestrations/{orc_id}` | 详情 |
| PATCH | `/v1/orchestrations/{orc_id}` | 更新 |
| POST | `/v1/orchestrations/{orc_id}/run` | 执行 |
| POST | `/v1/orchestrations/{orc_id}/validate` | 校验 DSL |

---

# 12. 认证鉴权与安全

## 12.1 调用方认证
- 控制台：OIDC/OAuth2 登录，JWT Bearer
- 智能体注册与心跳：`X-Agent-Key` 或 mTLS
- 平台→智能体：签名 + 凭证

## 12.2 JWT Claims
```json
{
  "sub": "usr_...",
  "tenant_id": "tn_...",
  "roles": ["developer"],
  "projects": [{ "id": "prj_...", "role": "developer" }],
  "exp": 1730000000,
  "iat": 1729996400,
  "jti": "jwt_..."
}
```

## 12.3 请求签名
```text
signature = HMAC-SHA256(secret, method + path + timestamp + body_sha256)
```
头：`X-Platform-Signature`, `X-Platform-Timestamp`，时间窗 ±300s。

## 12.4 安全要求
- 凭证哈希存储（bcrypt/argon2），展示仅一次
- 密钥不进 Manifest 明文，引用 `secret_ref`
- 日志脱敏：手机号、身份证、token、key
- 项目隔离：所有查询强制 `project_id` 过滤
- 传输强制 TLS 1.2+
- 高危操作二次确认 + 审计

---

# 13. 限流与配额

| 维度 | 默认 | 说明 |
|---|---|---|
| 项目级 QPS | 100 | 可配置 |
| 智能体级 QPS | 10 | 来自 Manifest |
| 能力级并发 | 来自 `max_concurrency` | |
| 单请求体 | 1MB | 可配置 |
| 流式连接数/项目 | 50 | |
| 异步任务数/项目 | 1000 | |
| 注册频率 | 10/min/项目 | |

限流返回 `10006`，头：
```http
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1730000060
Retry-After: 30
```

配额超额返回 `40004` + `details.quota`。

---

# 14. 审计事件与事件总线

## 14.1 审计动作枚举

```text
project.create / project.update / project.delete
member.invite / member.remove / member.update_role
env.create / env.update / env.delete
agent.register / agent.update / agent.delete
agent.version_create / agent.version_deprecate
agent.enable / agent.disable / agent.online / agent.offline
credential.create / credential.rotate / credential.revoke
config.update
call.invoke / call.stream / call.async
task.cancel
alert.create / alert.update / alert.delete / alert.ack
orchestration.create / orchestration.update / orchestration.run
permission.change
```

## 14.2 审计事件结构
```json
{
  "id": "aud_...",
  "tenant_id": "tn_...",
  "project_id": "prj_...",
  "actor_id": "usr_...",
  "actor_type": "user",
  "action": "agent.register",
  "resource_type": "agent",
  "resource_id": "agt_...",
  "trace_id": "tr_...",
  "ip": "1.2.3.4",
  "user_agent": "...",
  "detail": { "version": "1.2.0" },
  "created_at": "..."
}
```

## 14.3 事件总线事件类型

```text
agent.registered
agent.updated
agent.version_created
agent.online
agent.offline
agent.degraded
agent.disabled
credential.rotated
credential.revoked
call.started
call.finished
call.failed
task.created
task.updated
task.finished
alert.triggered
alert.resolved
config.updated
orchestration.started
orchestration.finished
```

事件信封：
```json
{
  "event_id": "evt_...",
  "event_type": "agent.offline",
  "occurred_at": "...",
  "trace_id": "tr_...",
  "aggregate": { "type": "agent", "id": "agt_..." },
  "payload": {}
}
```

---

# 15. 可观测性字段定义

## 15.1 指标（Prometheus 命名）

| 指标 | 类型 | 标签 |
|---|---|---|
| `agent_call_total` | counter | project, agent, capability, result |
| `agent_call_duration_ms` | histogram | project, agent, capability |
| `agent_errors_total` | counter | project, agent, biz_code |
| `agent_inflight` | gauge | project, agent |
| `agent_heartbeat_missed_total` | counter | project, agent |
| `agent_online` | gauge | project, agent |
| `agent_qps` | gauge | project, agent |
| `task_total` | counter | project, status |
| `task_duration_ms` | histogram | project |
| `adapter_errors_total` | counter | adapter_type |

## 15.2 日志结构
```json
{
  "timestamp": "...",
  "level": "info",
  "service": "runtime-proxy",
  "trace_id": "tr_...",
  "span_id": "sp_...",
  "request_id": "req_...",
  "tenant_id": "tn_...",
  "project_id": "prj_...",
  "agent_id": "agt_...",
  "deployment_id": "dep_...",
  "capability": "review_contract",
  "event": "call.finished",
  "duration_ms": 1234,
  "http_status": 200,
  "biz_code": 0,
  "user_id": "usr_...",
  "message": "..."
}
```

## 15.3 Trace 字段
```text
trace_id, span_id, parent_span_id, name, service,
agent_id, capability, start_time, duration_ms, status, attributes
```
传播：W3C `traceparent` + 平台头 `X-Platform-Trace-Id`。

---

# 16. 告警规则定义

## 16.1 规则结构
```json
{
  "name": "agent_high_error_rate",
  "target_type": "agent",
  "target_id": "agt_...",
  "metric": "error_rate",
  "operator": "gt",
  "threshold": 0.05,
  "window_sec": 300,
  "severity": "critical",
  "channels": ["webhook", "email"],
  "enabled": true
}
```

## 16.2 支持指标
`error_rate | p99_latency_ms | qps | heartbeat_lost | offline_duration_sec | inflight | task_fail_rate`

## 16.3 默认规则
| 名称 | 条件 | 级别 |
|---|---|---|
| 智能体离线 | heartbeat_lost > 0 | critical |
| 错误率高 | error_rate > 5% 5min | warning |
| P99 超时 | p99_latency_ms > 10000 5min | warning |
| 并发打满 | inflight >= max_concurrency 1min | warning |
| 任务失败率 | task_fail_rate > 10% 10min | critical |

## 16.4 告警结构
```json
{
  "id": "alr_...",
  "rule_id": "alr_...",
  "project_id": "prj_...",
  "target_type": "agent",
  "target_id": "agt_...",
  "severity": "critical",
  "status": "firing",
  "message": "agent offline",
  "started_at": "...",
  "resolved_at": null,
  "ack_by": null
}
```

---

# 17. 版本与兼容策略

## 17.1 版本规则
- `agent.version` 遵循 SemVer
- `MAJOR`：破坏性变更（Schema 不兼容）
- `MINOR`：新增能力/可选字段
- `PATCH`：修复
- `schema_version` 独立演进，平台同时支持 `1.0`

## 17.2 兼容性校验
- 新增版本时对比旧版本 `input_schema/output_schema`
- 删除必填字段、改类型 → 破坏性，需显式 `allow_breaking=true` + 管理员权限
- 破坏性变更自动标记旧版本 `deprecated`

## 17.3 废弃流程
`active → deprecated → retired`
- `deprecated`：仍可调用，告警提示
- `retired`：拒绝调用，返回 `20010`
- 废弃期默认 90 天

## 17.4 API 版本
- URL `/v1`
- 重大变更升 `/v2`，`/v1` 至少保留 12 个月
- 弃用头：`Deprecation: true`, `Sunset: <date>`

---

# 18. 配置与密钥规范

## 18.1 配置层级
`平台默认 → 租户 → 项目 → 环境 → 部署 → 实例`

## 18.2 配置结构
```json
{
  "scope": "deployment",
  "scope_id": "dep_...",
  "items": {
    "timeout_ms": 60000,
    "model": "gpt-x",
    "secret_ref": "secret://project/prj_.../openai_key"
  },
  "version": 3,
  "updated_at": "..."
}
```

## 18.3 密钥引用
- 格式 `secret://<scope>/<id>/<name>`
- 平台 Secret 服务统一托管
- 下发时短时令牌，不落盘明文
- 轮换不改变引用

## 18.4 配置推送
- 智能体启动拉取 `GET /v1/agents/{agent_id}/config`
- 变更通过事件 `config.updated` 推送
- 支持 `If-None-Match` ETag

---

# 19. 编排 DSL 定义（二期但先定 Schema）

```json
{
  "schema_version": "1.0",
  "name": "contract_review_flow",
  "nodes": [
    { "id": "n1", "type": "agent", "agent_id": "agt_...", "capability": "extract", "input_map": { "text": "$.input.text" } },
    { "id": "n2", "type": "agent", "agent_id": "agt_...", "capability": "review", "input_map": { "doc": "$.n1.output" } },
    { "id": "n3", "type": "condition", "expr": "$.n2.output.score > 0.8" },
    { "id": "n4", "type": "human_approval", "assignee": "usr_..." },
    { "id": "n5", "type": "end" }
  ],
  "edges": [
    { "from": "n1", "to": "n2" },
    { "from": "n2", "to": "n3" },
    { "from": "n3", "to": "n4", "condition": "true" },
    { "from": "n3", "to": "n5", "condition": "false" }
  ],
  "variables": {},
  "timeout_ms": 300000,
  "retry": { "max_attempts": 2, "backoff_ms": 1000 }
}
```

节点类型：`agent | condition | parallel | human_approval | delay | end | subflow`

---

# 20. 可视化控制台视图字段定义

## 20.1 项目概览
`项目名、环境数、智能体数、在线数、离线数、今日调用量、成功率、P99、告警数、Top 错误码`

## 20.2 智能体列表列
`名称、类型、版本、环境、状态、健康、QPS、错误率、P99、最后心跳、标签、操作`

## 20.3 智能体详情 Tab
- 概览：状态、版本、端点、凭证、健康
- 能力：能力名、Schema、流式/异步
- 版本：版本、状态、变更日志
- 指标：调用量、延迟、错误
- 日志：最近调用
- 配置：当前配置
- 拓扑：上下游
- 审计：相关操作

## 20.4 拓扑图节点/边
节点：`project/env/agent/capability/dependency`
边：`deploys/invokes/depends_on`
字段：`id, type, label, status, metrics, position`

## 20.5 注册向导步骤
1. 基本信息（名称/类型/版本）
2. 运行时（协议/地址/超时）
3. 认证
4. 能力与 Schema
5. 资源与健康
6. 校验与提交

---

# 21. 工程结构与 SDK 规范

## 21.1 目录
```text
agent-visual-platform/
  apps/
    web-console/
    api-gateway/
  services/
    identity/
    registry/
    runtime-proxy/
    orchestrator/
    observability/
    alerting/
  adapters/
    http-json/
    openai-compatible/
    mcp/
    grpc/
    mq/
  packages/
    protocol/        # Manifest/Envelope/ErrorCode/Schema 类型
    sdk-python/
    sdk-java/
    sdk-ts/
  docs/
  deploy/
    docker-compose.yml
    k8s/
```

## 21.2 SDK 必须提供
- Manifest 构建器与校验
- 统一 Envelope 编解码
- 错误码常量
- 心跳注册器
- 调用客户端（同步/流式/异步）
- trace 注入
- 配置拉取

## 21.3 SDK 示例（Python）
```python
from platform_sdk import AgentClient, Manifest

client = AgentClient(base_url="https://platform", api_key="...")
resp = client.invoke(
    project_id="prj_...", agent_id="agt_...",
    capability="review_contract", input={"contract_text": "..."}
)
```

## 21.4 环境变量

| 变量 | 说明 |
|---|---|
| `PLATFORM_API_BASE` | 平台地址 |
| `PLATFORM_AGENT_KEY` | 凭证 |
| `PLATFORM_PROJECT_ID` | 项目 |
| `PLATFORM_ENV` | 环境 |
| `PLATFORM_TRACE_ENDPOINT` | trace 上报 |
| `PLATFORM_LOG_LEVEL` | 日志级别 |

---

# 22. 测试与验收

## 22.1 必测项
- Manifest 校验：合法/非法/边界
- 注册幂等：重复注册返回 `20002`
- 心跳超时判定 `offline`
- 统一包络：所有接口 `code/message/data/trace_id`
- 错误码一致性
- 权限越权返回 `40001/40004`
- 流式事件顺序
- 异步任务状态流转
- 限流触发 `10006`
- 审计写入完整性

## 22.2 验收标准
| 项 | 标准 |
|---|---|
| 注册成功率 | 合法 Manifest 100% |
| 包络一致性 | 100% 接口 |
| trace 覆盖 | 100% 调用有 trace_id |
| 离线判定 | ≤ `offline_timeout_sec + 10s` |
| 权限隔离 | 跨项目访问 100% 拒绝 |
| 审计覆盖 | 所有写操作 100% 审计 |
| 文档覆盖 | 每接口有 OpenAPI + 示例 |

## 22.3 契约测试
- 平台与每个 Adapter 之间跑契约测试
- 智能体接入前跑 Manifest + 健康 + 调用冒烟
- CI 中校验 OpenAPI 与实现一致

---

# 23. 交付物清单（Checklist）

```text
[ ] 00-glossary.md
[ ] 01-roles-permissions.md
[ ] 02-domain-model.md
[ ] 03-database-ddl.sql
[ ] 04-agent-manifest.schema.json
[ ] 04-agent-manifest.md
[ ] 05-response-envelope.md
[ ] 06-error-codes.md
[ ] 07-adapter-contract.md
[ ] 08-health-heartbeat.md
[ ] 09-stream-async.md
[ ] 10-openapi.yaml
[ ] 11-auth-security.md
[ ] 12-rate-quota.md
[ ] 13-audit-events.md
[ ] 14-observability.md
[ ] 15-alert-rules.md
[ ] 16-version-compat.md
[ ] 17-config-secrets.md
[ ] 18-orchestration.schema.json
[ ] 19-console-views.md
[ ] 20-engineering.md
[ ] 21-test-acceptance.md
[ ] SDK: python/java/ts
[ ] Adapter: http-json 参考实现
[ ] 契约测试用例
```

---

以上即为该项目**需要定义的全部内容**：术语、角色权限、领域模型、状态机、数据库 DDL、Manifest 规范与 JSON Schema、统一响应包络、错误码全表、适配器契约、心跳健康、流式异步、完整 API 清单、认证安全、限流配额、审计与事件、可观测字段、告警规则、版本兼容、配置密钥、编排 DSL、控制台视图、工程结构与 SDK、测试验收。
