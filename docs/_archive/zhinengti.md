# 每个接入 AgentVisor 的智能体需要实现什么

核心一句话：**智能体内部可以任意异构，但对平台必须履行一份“接入契约”**。这份契约分为「必须」「按能力选做」「可选」三类。下面按智能体开发者视角完整列出。

---

## 1. 义务总览

| # | 义务 | 必须? | 说明 |
|---|---|---|---|
| 1 | 提供 Agent Manifest | ✅ 必须 | 声明身份、运行时、能力、Schema |
| 2 | 实现注册调用 | ✅ 必须 | 调平台注册接口，或由平台拉取 Manifest |
| 3 | 实现健康检查端点 | ✅ 必须 | `health_path` 返回 200 + status |
| 4 | 实现心跳上报 | ✅ 必须 | 周期调 heartbeat 接口 |
| 5 | 实现统一调用端点 | ✅ 必须 | 至少支持同步 invoke |
| 6 | 返回统一响应包络 | ✅ 必须 | `code/message/data` |
| 7 | 能力与 Schema 自描述 | ✅ 必须 | `input_schema/output_schema` 可校验 |
| 8 | 实现平台认证 | ✅ 必须 | 校验平台请求签名/凭证 |
| 9 | 传播 trace | ✅ 必须 | 接收并回传 trace 头 |
| 10 | 上报状态变更 | ✅ 必须 | 主动上报 degraded/offline |
| 11 | 错误码映射 | ✅ 必须 | 私有错误映射到平台错误码 |
| 12 | 实现流式调用 | 按能力 | Manifest `streaming=true` 时 |
| 13 | 实现异步任务 | 按能力 | `async_task=true` 时 |
| 14 | 日志上报 | 按声明 | `observability.log_report=true` |
| 15 | 指标上报 | 按声明 | `metrics_report=true` |
| 16 | 配置拉取 | 推荐 | 支持动态配置 |
| 17 | 事件上报 | 推荐 | 业务事件写入平台事件总线 |
| 18 | 安全要求 | ✅ 必须 | TLS、脱敏、凭证保护 |

---

## 2. 逐项说明

### 2.1 提供 Agent Manifest（必须）

智能体必须能产出一份符合 `agent-manifest-1.0` 的 JSON，包含：

- 身份：`name`、`display_name`、`type`、`version`、`description`、`vendor`、`tags`
- 归属：`project_id`、`environment`
- 运行时：`protocol`、`base_url`、`invoke_path`、`health_path`、`streaming`、`async_task`、`timeout_ms`
- 认证：`auth.type` 及参数
- 能力：至少 1 个 `capability`，含 `input_schema`/`output_schema`
- 资源：`max_concurrency`、`rate_limit_qps`
- 可观测：`log_report`、`metrics_report`、`trace_propagation`
- 健康：`heartbeat_interval_sec`、`offline_timeout_sec`

**验收**：能通过平台 `POST /agents/validate` 校验。

### 2.2 实现注册（必须）

两种模式任选其一：

- **推模式**：智能体启动时调用 `POST /v1/projects/{project_id}/agents/register` 提交 Manifest。
- **拉模式**：平台从约定地址拉取 `agent-manifest.json`。

注册要**幂等**：重复注册返回 `20002` 或视为更新，不得产生重复实例。

### 2.3 实现健康检查端点（必须）

`GET {base_url}{health_path}`，返回：

```json
{ "status": "ok", "version": "1.2.0", "uptime_sec": 3600 }
```

要求：
- 200 且 `status=ok` 视为健康
- 探测超时 ≤ 3s
- 不得依赖重资源（不能每次探测都调大模型）

### 2.4 实现心跳上报（必须）

按 `heartbeat_interval_sec` 周期调用：

```http
POST /v1/agents/{agent_id}/heartbeat
{
  "instance_id": "inst_...",
  "status": "healthy",
  "metrics": { "inflight": 3, "qps": 2.1 },
  "timestamp": "..."
}
```

要求：
- 带平台凭证
- 超 `offline_timeout_sec` 未上报 → 平台判离线
- 心跳失败要重试，不能静默

### 2.5 实现统一调用端点（必须）

`POST {base_url}{invoke_path}`，接收平台统一请求：

```json
{
  "capability": "review_contract",
  "input": {},
  "options": { "stream": false, "timeout_ms": 60000, "trace_id": "tr_..." }
}
```

要求：
- 按 `capability` 路由到具体能力
- `input` 必须按 `input_schema` 校验
- 超时遵守 `options.timeout_ms`
- 并发不超过 `max_concurrency`

### 2.6 返回统一响应包络（必须）

无论成功失败，返回：

```json
{
  "code": 0,
  "message": "success",
  "data": {},
  "trace_id": "tr_...",
  "request_id": "req_...",
  "timestamp": "..."
}
```

要求：
- 业务错误用 200 + 非 0 `code`（如 `30003` 能力不支持）
- 传输错误才用 HTTP 5xx
- `data` 必须符合该能力的 `output_schema`
- 必须回传 `trace_id`

### 2.7 能力与 Schema 自描述（必须）

每个能力必须：
- 有唯一 `name`（`^[a-z][a-z0-9_]{1,63}$`）
- `input_schema`/`output_schema` 为合法 JSON Schema（`type=object`）
- 实际返回严格符合 `output_schema`
- Schema 变更遵循 SemVer 兼容规则（破坏性变更升 MAJOR）

**这是平台做动态表单、调试台、编排的前提，不能糊弄。**

### 2.8 实现平台认证（必须）

智能体必须校验平台请求：
- 校验 `X-Platform-Signature`（HMAC-SHA256）与时间窗 ±300s
- 或校验 `Authorization: Bearer <credential>`
- 拒绝无效请求返回 `20003`
- 凭证轮换期间支持新旧双活

### 2.9 传播 trace（必须）

- 接收 `X-Platform-Trace-Id` / W3C `traceparent`
- 在内部调用中继续传播
- 返回体回传 `trace_id`
- 若声明 `trace_propagation=true`，需上报 span 到平台 OTel 端点

### 2.10 上报状态变更（必须）

状态非 healthy 时主动调：

```http
POST /v1/agents/{agent_id}/status
{ "instance_id": "inst_...", "status": "degraded", "reason": "model_timeout" }
```

不能只靠心跳“被动”表达异常。

### 2.11 错误码映射（必须）

智能体私有错误必须映射到平台错误码表，例如：

| 私有错误 | 平台码 |
|---|---|
| 参数非法 | `10001` |
| 能力不存在 | `30003` |
| 模型超时 | `30002` |
| 并发超限 | `30006` |
| 内部异常 | `50001` |

映射表随 Manifest 或文档提交，平台适配器据此翻译。

---

## 3. 按能力选做的义务

### 3.1 流式调用（`streaming=true` 时）

- 实现 `invoke_stream`，返回 SSE 事件：`start → delta(seq 递增) → end/error`
- 每 15s 发 `ping`
- 客户端断开要能感知并取消内部任务
- 返回 `30007` 若收到流式请求但不支持

### 3.2 异步任务（`async_task=true` 时）

- 实现 `submit`（返回 `task_id`）、`poll`、`cancel`
- 任务状态：`pending/running/succeeded/failed/canceled/timeout`
- 最长 24h，超时返回 `30009`
- 结果写入后通过事件 `task.finished` 通知平台

---

## 4. 可选但强烈推荐的义务

| 项 | 价值 |
|---|---|
| 配置拉取 `GET /agents/{id}/config` | 支持动态调参、灰度、密钥轮换 |
| 事件上报 `POST /agents/{id}/events` | 业务事件进入平台事件总线，可告警 |
| 日志上报 | 统一检索、脱敏、审计 |
| 指标上报 | 平台聚合 QPS/延迟/错误率 |
| OpenAPI 描述自身 HTTP 接口 | 便于适配器自动化 |

---

## 5. 安全与合规要求（必须）

- 全链路 TLS 1.2+
- 不接收明文密钥，用 `secret_ref` 引用
- 日志不落 token/key/手机号/身份证
- 凭证哈希存储、可轮换
- 拒绝未签名/过期请求
- 多租户场景按 `project_id` 隔离，不跨项目读数据

---

## 6. 智能体接入自检清单

```text
[ ] Manifest 通过 /agents/validate 校验
[ ] 注册幂等，重复注册不产生脏数据
[ ] health_path 200 且 ≤3s
[ ] 心跳按 interval 上报，失败重试
[ ] invoke 端点能按 capability 路由
[ ] 所有返回符合统一包络 + output_schema
[ ] 校验平台签名/凭证
[ ] trace_id 接收并回传
[ ] 私有错误已映射平台错误码
[ ] 状态异常主动上报
[ ] streaming=true → SSE 事件合规
[ ] async_task=true → submit/poll/cancel 可用
[ ] 日志脱敏、凭证不落盘
[ ] 通过平台契约测试（Manifest+健康+调用冒烟）
```

---

## 7. 最小可用智能体（MVP 只需做 7 件事）

如果只想最快接入，先实现：

1. 产出 Manifest
2. 调注册接口
3. `health_path`
4. 心跳
5. 同步 `invoke`
6. 统一包络返回
7. 校验平台凭证 + 回传 trace

其余（流式、异步、指标、事件、配置）可按 Manifest 声明逐步补齐。**但声明了什么就必须实现什么，不能 Manifest 说支持流式、实际返回 `30007`。**

---

**一句话总结**：每个智能体要做的 = **自描述（Manifest + Schema） + 可被发现（注册/心跳/健康） + 可被调用（统一端点 + 统一包络 + 认证 + trace） + 可被治理（状态/错误码/观测）**。平台负责适配异构，智能体负责守住契约。