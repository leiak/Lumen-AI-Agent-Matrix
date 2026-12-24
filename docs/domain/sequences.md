# 端到端时序图

> 本文档给出 AgentVisor 平台**九条主链路**的完整时序。
> 每条时序图中的每一个参与方都对应一个真实的服务或进程；
> 每一条消息都对应 OpenAPI 中的一个端点、一个内部服务调用或一条数据库写入。
> **§14 的对照表**给出"时序消息 → 实现落点"的逐条映射，供实现与评审逐条核对。

## 相关

- [API 索引](../contracts/api-index.md) —— 端点清单与横切语义
- [状态机](./state-machines.md) —— 期望态 / 观测态二分与迁移规则
- [健康与心跳契约](../contracts/health-heartbeat.md) —— Health Evaluator 裁决算法
- [流式与异步契约](../contracts/stream-async.md) —— SSE 事件机与任务状态机
- [编排契约](../contracts/orchestration.md) —— DSL 与 Temporal 映射边界
- [租户隔离](./tenancy-isolation.md) —— `RequestContext` 与 RLS 注入规则
- [适配器契约](../contracts/adapter-contract.md) —— 双 `contract_mode` 与 Profile
- [多租户 RLS](../adr/0009-multi-tenant-rls-isolation.md) —— ADR-0009

---

## 0. 参与方与记号

### 0.1 参与方

| 记号  | 参与方                | 说明                                           |
| ----- | --------------------- | ---------------------------------------------- |
| `CL`  | **Client**            | 智能体开发者（控制台前端 / CLI / SDK）         |
| `AG`  | **Agent Runtime**     | 被管理的智能体进程（不在平台内，见 ADR-0014）  |
| `GW`  | **API Gateway**       | NestJS 入口：认证、限流、包络、错误码映射      |
| `SVC` | **Domain Service**    | NestJS 领域服务（注册 / 调用 / 编排 / 配置 …） |
| `RLS` | **Data Layer**        | 仓储层 + PostgreSQL 16（RLS 兜底）             |
| `EVA` | **Health Evaluator**  | 后台任务（10s 周期）                           |
| `PRO` | **Prober**            | 健康探测器（后台任务）                         |
| `ADT` | **Adapter**           | 协议适配插件（仅 `contract_mode=adapted`）     |
| `TPL` | **Temporal**          | 编排执行引擎（ADR-0004）                       |
| `OBS` | **Observability**     | OTel Collector / Prometheus / Loki             |
| `BUS` | **Event Bus**         | NATS + `event_outbox`（ADR-0010）              |
| `S3`  | **Object Storage**    | MinIO / S3（异步结果外置，C-56）               |
| `KMS` | **KMS**               | 信封加密的 KEK 托管方                          |
| `IDP` | **Identity Provider** | OIDC（Keycloak / 企业 IdP）                    |

### 0.2 记号约定

| 记号                      | 含义                         |
| ------------------------- | ---------------------------- |
| `->`                      | 同步请求（HTTP）             |
| `-->>`                    | 同步响应（HTTP）             |
| `->>`                     | 异步消息（outbox → NATS）    |
| `-) `                     | 后台任务触发（非请求上下文） |
| `alt / else / opt / loop` | mermaid 的分支结构           |
| `Note over`               | 说明性注解，不产生消息       |

### 0.3 三条贯穿全篇的不变量

| 编号      | 不变量                                                                                                                                                                        | 依据                                                   |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| **SQ-01** | **每一次**进入 `SVC` / `RLS` 的调用都携带 `RequestContext { tenantId, subject, projectId?, roles, requestId, traceId }`。后台任务使用**系统主体**（`system`），不伪造用户身份 | [tenancy-isolation §3](../domain/tenancy-isolation.md) |
| **SQ-02** | `traceparent`（W3C Trace Context）**贯穿全部链路**，是链路的唯一权威标识；响应体的 `trace_id` 与 `X-Platform-Trace-Id` 只是它的镜像                                           | C-19                                                   |
| **SQ-03** | 平台侧失败**必有非 2xx**；`code → HTTP` 是函数（每个码唯一确定一个 HTTP 状态）。智能体侧的 `200 + 非 0 code` 由 Adapter 归一化                                                | C-12 / C-53                                            |

---

## 1. 时序 ①：智能体注册

**场景**：开发者首次接入一个智能体，提交 Manifest 完成注册。
**涉及端点**：`POST /v1/projects/{project_id}/agents/validate`（预检）、`POST /v1/projects/{project_id}/agents/register`（注册）
**核心裁决**：C-14（删除 `credential_id` 循环依赖）、C-16（按 `manifest_hash` 幂等）、C-69（注册响应只带**入向** Agent Key）、C-70（幂等键走请求头）、C-74（`dry_run` 的响应形态）

```mermaid
sequenceDiagram
    autonumber
    participant CL as Client
    participant GW as API Gateway
    participant SVC as Registration Service
    participant RLS as Data Layer
    participant PRO as Prober
    participant OBS as Observability

    CL->>GW: POST /v1/projects/{pid}/agents/validate {manifest}
    GW->>GW: 认证（JWT / bootstrap key）→ 限流 D1·D5·D6
    GW->>SVC: validate(manifest, ctx)
    SVC->>SVC: JSON Schema 校验（R-01..R-08）
    SVC->>SVC: 平台规则校验（R-09..R-11，跨对象）
    alt Schema 或规则不通过
        SVC-->>GW: 20001 MANIFEST_INVALID / 20006 / 20017
        GW-->>CL: 400 + code + details（不落库、不写审计）
    else 校验通过
        SVC-->>GW: {valid: true, errors: []}
        GW-->>CL: 200 + data
    end

    CL->>GW: POST /v1/projects/{pid}/agents/register {manifest} + Idempotency-Key 头
    GW->>GW: 认证 → 限流 → 解析 Idempotency-Key 头
    GW->>SVC: register(manifest, ctx, idempotency_key)
    SVC->>SVC: manifest_hash = sha256(canonical(manifest))
    SVC->>RLS: SELECT agent_versions WHERE agent+version
    alt 同 agent + 同 version + 同 hash
        RLS-->>SVC: 命中
        SVC-->>GW: 幂等成功 {idempotent: true, agent_id, version_id}
        GW-->>CL: 200（**不含** credential）
    else 同 agent + 同 version + 不同 hash
        SVC-->>GW: 20002 AGENT_VERSION_EXISTS
        GW-->>CL: 409
    else dry_run = true
        SVC-->>GW: {valid, errors[]}
        GW-->>CL: 200（不落库、不写审计、不签发凭证）
    else 全新
        SVC->>SVC: 签发入向 Agent Key（明文只在内存里）
        SVC->>RLS: BEGIN
        SVC->>RLS: INSERT agents (tenant 级目录对象)
        SVC->>RLS: INSERT agent_versions (manifest 真源)
        SVC->>RLS: INSERT capabilities (派生索引，同事务重建)
        SVC->>RLS: INSERT environments upsert (project_id, name) → env_id
        SVC->>RLS: INSERT agent_deployments (期望态 draft)
        SVC->>RLS: INSERT agent_dependencies (kind=business_dep)
        SVC->>RLS: INSERT agent_credentials_inbound (仅存 key_hash + key_lookup + key_prefix)
        SVC->>RLS: COMMIT
        SVC->>RLS: UPDATE agent_deployments SET status='registering'

        SVC->>PRO: 探测 health_path（同步等待，见下）
        alt 探测失败
            SVC->>RLS: 期望态 registering → draft（退回）
            SVC-->>GW: 20008 HEALTH_CHECK_FAILED (503)
            GW-->>CL: 503 + code
            Note over GW,CL: 本次响应**不含**凭证明文
        else 探测成功
            SVC->>RLS: 期望态 registering → enabled（首次）
            SVC->>RLS: INSERT agent_instances（实例登记）
            SVC->>OBS: span「agent.register」
            SVC-->>GW: {agent_id, version_id, deployment_id, instance_id, environment_id, status, credential{type,key,expires_at}, idempotent}
            GW-->>CL: 201 + data
            Note over CL: 入向 Agent Key 明文只在本次响应出现，平台不保留明文；出向凭证由 POST .../credentials 另行创建
        end
    end
```

**要点**

| #   | 要点                                                                                                                                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `validate` 是**纯只读**端点，不落库、不写审计（A-13）。它的存在是为了让开发者在拿到真实凭证前先自查 Manifest                                                                                                                                               |
| 2   | 注册请求体**不含** `credential_id`（C-14）。凭证由平台生成，与 `agent_id` 不构成循环依赖                                                                                                                                                                   |
| 3   | 幂等由 `manifest_hash` 裁决，与 `Idempotency-Key` **正交**（C-16）。同 key 不同 body → `10010`                                                                                                                                                             |
| 4   | 出向凭证**信封加密**存储（`ciphertext` + `kek_id`），入向凭证**只存 hash + prefix**（C-15）                                                                                                                                                                |
| 5   | `capabilities` 表是**派生索引**，真源永远是 `agent_versions.manifest`（C-49），可随时重建                                                                                                                                                                  |
| 6   | 部署唯一键是**部分唯一索引** `UNIQUE(tenant_id, project_id, environment_id, agent_id, version_id) WHERE status<>'deleted'`。键中**含 `version_id`** 因而允许同环境多版本共存（灰度前提），谓词 `WHERE status<>'deleted'` 使软删除记录自动退出唯一性约束    |
| 7   | **健康检查在注册请求内同步完成**。失败 → 期望态 `registering → draft` 退回，返回 `20008`（503），且**本次响应不含任何凭证明文**；成功 → `registering → enabled` 并登记实例，返回 201 与一次性明文                                                          |
| 8   | **注册响应只带入向 Agent Key**（C-69）：出向凭证**不走注册响应**，由 `POST /v1/projects/{project_id}/agents/{agent_id}/credentials` 单独创建——否则接入方拿到的是"智能体用不上"的密钥，流程第一步就断掉                                                     |
| 9   | `Idempotency-Key` **走请求头**，不进请求体（C-70）：`RegisterRequest` 是 `additionalProperties: false` 的 `{manifest, dry_run?}`，把幂等键塞进请求体会被 schema 直接拒绝                                                                                   |
| 10  | `dry_run = true` 的响应是 **`{valid, errors[]}`**（C-74），**不是** `RegisterResponse`：不落库、不写审计、不签发凭证，因此没有资源字段；HTTP 状态恒为 **200**                                                                                              |
| 11  | **认证发生在租户已知之前**（C-76）：`agent` / `agent_bootstrap` 主体的租户靠"用出示的 key 反查凭证行"得到，而统一 RLS 策略要求 `app.tenant_id`——反查只能走那条**只对 SELECT 生效**的例外策略 `p_agent_credentials_inbound_lookup`（键 = 出示 key 的 HMAC） |

---

## 2. 时序 ②：心跳与健康裁决

**场景**：智能体周期性上报心跳，平台由 Health Evaluator 裁决观测态。
**涉及端点**：`POST /v1/agents/{agent_id}/heartbeat`、`POST /v1/agents/{agent_id}/status`
**核心裁决**：C-05（期望态 / 观测态二分）、C-08（单一裁决器 + 证据优先级）

```mermaid
sequenceDiagram
    autonumber
    participant AG as Agent Runtime
    participant GW as API Gateway
    participant SVC as Agent Service
    participant RLS as Data Layer
    participant PRO as Prober
    participant EVA as Health Evaluator
    participant BUS as Event Bus
    participant ALR as Alert Engine

    loop 每 heartbeat_interval（默认 30s）
        AG->>GW: POST /v1/agents/{agent_id}/heartbeat {status, metrics?}
        GW->>GW: 认证 X-Agent-Key → key 反查 agent_id
        alt key 无效
            GW-->>AG: 40008 AGENT_KEY_INVALID (401)
        else key 有效但与路径 agent_id 不符
            GW-->>AG: 40009 AGENT_KEY_MISMATCH (403)
        else 校验通过
            GW->>SVC: heartbeat(agent_id, ctx)
            SVC->>RLS: SET LOCAL app.tenant_id = ctx.tenantId
            SVC->>RLS: INSERT agent_health_evidence (source=heartbeat, status)
            SVC->>RLS: UPSERT agent_instances.last_heartbeat_at
            SVC-->>GW: 200 {ok: true}
            GW-->>AG: 200 + 包络
        end
    end

    Note over PRO,EVA: 以下是后台链路，与心跳请求无关

    PRO-)RLS: 每 probe_interval 探测 health_path
    alt 探测成功
        PRO->>RLS: INSERT agent_health_evidence (source=probe, status=healthy)
    else 探测失败（连续 < 5 次）
        PRO->>RLS: INSERT agent_health_evidence (source=probe, status=unhealthy, consecutive_failures++)
    else 探测连续失败 ≥ 5 次
        PRO->>RLS: INSERT agent_health_evidence (source=probe, status=unhealthy)
    end

    loop 每 10s
        EVA-)RLS: SELECT 最新证据（按 agent_id 聚合）
        EVA->>EVA: 优先级裁决 status_report > heartbeat > probe
        alt 从未收到心跳（无心跳基线）
            EVA->>RLS: UPSERT agent_instances.health_status = unknown
        else 心跳超时（last_heartbeat_at 超过 3 × heartbeat_interval）
            EVA->>RLS: UPSERT agent_instances.health_status = unreachable
        else 有更新的 status_report
            EVA->>RLS: UPSERT agent_instances.health_status = 该上报状态
        else 心跳自报非 healthy
            EVA->>RLS: UPSERT agent_instances.health_status = 心跳自报状态
        else 心跳新鲜 + 自报 healthy + 探测连续失败 ≥ 5
            EVA->>RLS: UPSERT agent_instances.health_status = unhealthy
        else 心跳新鲜 + 自报 healthy
            EVA->>RLS: UPSERT agent_instances.health_status = healthy
        end
        EVA->>RLS: UPSERT agent_deployments.runtime_status（派生列）
        alt 观测态发生跃迁
            EVA->>BUS: INSERT event_outbox (agent.status_changed)
            BUS-->>ALR: 投递事件
            ALR->>ALR: 匹配告警规则 → 生成 alerts 实例
        end
    end
```

**要点**

| #   | 要点                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **服务端一律以 key 反查的 `agent_id` 为准**，绝不信任 URL 里的 `agent_id`。二者不一致 → `40009`                                                   |
| 2   | 三条路径（`heartbeat` / `probe` / `status_report`）**只写证据**，不直接改状态。状态由 **Health Evaluator** 单点裁决（C-08）                       |
| 3   | 心跳超时 → `unreachable`，**无条件**。探测连续失败 ≥ 5 **且心跳自报 healthy** → `unhealthy`，**不置 offline**；探测在阈值前不翻转任何状态（I-23） |
| 4   | **探测成功不能把 `offline` / `unreachable` 拉回 `online`**（防抖动，见 health-heartbeat §5.3）                                                    |
| 5   | 期望态 `agent_deployments.status` **完全不被心跳影响**。心跳只影响观测态 `agent_instances.health_status` 与派生的 `runtime_status`（C-05）        |
| 6   | `offlineAgent` 端点写的是实例上的人工下线标记 `manually_offlined`（**不是**证据行，C-84），期望态不变——它既不是期望态迁移，也不是观测证据         |

---

## 3. 时序 ③：同步调用

**场景**：调用方同步调用智能体的某个能力。
**涉及端点**：`POST /v1/projects/{project_id}/agents/{agent_id}/invoke`
**核心裁决**：C-21（灰度加权随机）、C-12（`code → HTTP` 是函数）

```mermaid
sequenceDiagram
    autonumber
    participant CL as Client
    participant GW as API Gateway
    participant SVC as Invocation Service
    participant RLS as Data Layer
    participant ADT as Adapter
    participant AG as Agent Runtime
    participant OBS as Observability

    CL->>GW: POST /v1/projects/{pid}/agents/{aid}/invoke {capability, input, timeout_ms?}
    GW->>GW: 认证 → 限流 D1·D2·D4·D6 → 解析 Idempotency-Key
    GW->>SVC: invoke(agent_id, capability, input, ctx)
    SVC->>RLS: SELECT deployments WHERE project+env+agent AND status='enabled'
    alt 无 enabled 部署
        SVC-->>GW: 30001 AGENT_OFFLINE (503)
        GW-->>CL: 503
    else 有多版本（灰度）
        SVC->>SVC: 按 weight 归一化加权随机 → 命中 version_id
        SVC->>SVC: 记录 hit_weight
    end
    SVC->>RLS: SELECT 目标能力定义 (input_schema / output_schema)
    alt 能力不存在
        SVC-->>GW: 30014 CAPABILITY_NOT_FOUND (404)
        GW-->>CL: 404
    else 能力不支持流式/异步但请求了
        SVC-->>GW: 30007 STREAM_UNSUPPORTED / 30008 ASYNC_UNSUPPORTED
        GW-->>CL: 400
    end
    SVC->>SVC: 校验 input 对 input_schema
    alt 不匹配
        SVC-->>GW: 20007 SCHEMA_INVALID (400)
        GW-->>CL: 400 + details
    else 通过
        SVC->>RLS: 查出向凭证（解密）
        alt 凭证不可用
            SVC-->>GW: 20003 CREDENTIAL_INVALID / 20004 CREDENTIAL_EXPIRED
            GW-->>CL: 401 / 410
        end
        SVC->>ADT: invoke(上游请求, contract_mode)
        alt contract_mode = adapted
            ADT->>AG: 私有协议请求
            AG-->>ADT: 私有响应
            ADT->>ADT: 翻译为统一包络（HTTP + code 归一化）
        else contract_mode = native
            SVC->>AG: 统一包络请求
            AG-->>SVC: 统一包络响应
        end
        alt 上游超时
            ADT-->>SVC: 超时
            SVC-->>GW: 30002 AGENT_TIMEOUT (504)
            GW-->>CL: 504
        else 上游 5xx / 协议违规
            ADT-->>SVC: 异常
            SVC-->>GW: 30004 ADAPTER_ERROR / 30005 AGENT_BAD_RESPONSE (502)
            GW-->>CL: 502
        else 上游返回结果
            ADT-->>SVC: {code:0, data:{output}}
            SVC->>SVC: 校验 output 对 output_schema
            alt 不匹配
                SVC-->>GW: 30013 OUTPUT_SCHEMA_VIOLATION (502)
                GW-->>CL: 502
            else 匹配
                SVC->>RLS: INSERT call_records (version_id, hit_weight, caller_id, latency)
                SVC->>OBS: span「agent.invoke」+ 指标
                SVC-->>GW: 200 + {output, usage}
                GW-->>CL: 200 + 包络
            end
        end
    end
```

**要点**

| #   | 要点                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 灰度命中结果必须写入 `call_records.version_id` 与 `call_records.hit_weight`（C-21 / C-22），否则灰度无法复盘                         |
| 2   | `input_schema` 不匹配 → `20007`；`output_schema` 不匹配 → `30013`。**入参与出参都校验**，且出参校验失败是**平台侧**错误，故 HTTP 502 |
| 3   | 出向凭证解密失败不重试（`20003` / `20004` 的 `retryable = false`）                                                                   |
| 4   | `call_records.caller_id = ctx.subject` 是**强制**的（C-45），`invoker` 角色的数据范围依赖它                                          |
| 5   | `debugAgent` 走同一链路但打标 `call_kind='debug'`，**不计入 SLA** 指标，且非 dev/test 环境直接 `40005 ENV_FORBIDDEN`（C-60）         |

---

## 4. 时序 ④：流式调用（SSE）

**场景**：调用方以 SSE 方式订阅增量输出。
**涉及端点**：`POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream`
**核心裁决**：C-19（每个事件带 `trace_id` + `span_id`）、C-08（断流判定）

```mermaid
sequenceDiagram
    autonumber
    participant CL as Client
    participant GW as API Gateway
    participant SVC as Invocation Service
    participant ADT as Adapter
    participant AG as Agent Runtime
    participant RLS as Data Layer

    CL->>GW: POST /v1/projects/{pid}/agents/{aid}/invoke/stream {capability, input}
    GW->>GW: 认证 → 限流 D1·D2·D3·D6
    GW->>SVC: invokeStream(agent_id, capability, input, ctx)
    SVC->>RLS: 选部署（灰度加权随机）
    SVC->>SVC: 建立 SSE 连接；写响应头 Content-Type: text/event-stream
    SVC-->>GW: 200 + text/event-stream
    GW-->>CL: SSE 连接建立

    AG-->>SVC: event: start {trace_id, span_id, capability, usage}
    SVC-->>GW: 转发
    GW-->>CL: event: start

    loop 增量输出
        AG-->>SVC: event: delta {trace_id, span_id, seq, content}
        SVC->>SVC: 校验 seq 单调递增
        SVC-->>GW: 转发
        GW-->>CL: event: delta
    end

    opt 空闲期
        AG-->>SVC: event: ping {trace_id, span_id}
        SVC-->>GW: 转发
        GW-->>CL: event: ping
    end

    alt 正常结束
        AG-->>SVC: event: end {trace_id, span_id, finish_reason, usage}
        SVC->>RLS: INSERT call_records
        SVC-->>GW: 转发 end
        GW-->>CL: event: end
        GW-->>CL: 关闭连接
    else 流内错误
        AG-->>SVC: event: error {trace_id, span_id, code, message}
        SVC->>RLS: INSERT call_records（error_code）
        SVC-->>GW: 转发 error
        GW-->>CL: event: error
        GW-->>CL: 关闭连接
    else 协议违规（缺 start / delta 缺 seq / seq 非单调）
        SVC->>SVC: 记 30015 STREAM_PROTOCOL_VIOLATION
        SVC-->>GW: event: error {code: 30015}
        GW-->>CL: event: error → 关闭连接
    else 客户端断开
        CL--xGW: TCP 断开
        GW->>SVC: 取消
        SVC->>ADT: cancel（幂等）
        SVC->>RLS: INSERT call_records（status=disconnected）
    end
```

**要点**

| #   | 要点                                                                                                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **所有事件**（含 `ping` / `error`）都必须带 `trace_id` 与 `span_id`，无例外（C-19）                                                                                                       |
| 2   | 第一个事件必须是 `start`，必须以 `end` 或 `error` 收尾，否则记 `30015`                                                                                                                    |
| 3   | `ping` **不携带 `seq`**，也不推进 `seq` 计数                                                                                                                                              |
| 4   | 平台**不保留**流式增量的持久化副本，因此 `Last-Event-ID` **不能**用于断点续传。需要续传请走异步 + 对象存储路线                                                                            |
| 5   | 流式建立后 HTTP 已是 200，后续错误只能通过 `event: error` 表达——**HTTP 状态不可回改**。这是 C-12「平台侧失败必有非 2xx」在流式通道上的**唯一例外**，其对等物是 `event: error` 中的 `code` |

---

## 5. 时序 ⑤：异步任务

**场景**：调用方提交一个长耗时任务，轮询结果。
**涉及端点**：`POST /v1/projects/{project_id}/agents/{agent_id}/invoke`（`async=true`）、`GET /v1/tasks/{task_id}`、`POST /v1/tasks/{task_id}/cancel`
**核心裁决**：C-42（取消传导）、C-56（结果 > 256KB 外置）

```mermaid
sequenceDiagram
    autonumber
    participant CL as Client
    participant GW as API Gateway
    participant SVC as Task Service
    participant RLS as Data Layer
    participant ADT as Adapter
    participant AG as Agent Runtime
    participant S3 as Object Storage
    participant BUS as Event Bus

    CL->>GW: POST /v1/projects/{pid}/agents/{aid}/invoke {capability, input, async: true}
    GW->>SVC: invokeAsync(...)
    SVC->>RLS: INSERT tasks (status=pending, tenant_id, caller_id)
    SVC-->>GW: 202 + {task_id, status: pending}
    GW-->>CL: 202 + {task_id, status: pending, poll_after_ms}

    SVC->>ADT: 提交异步执行
    ADT->>AG: 异步请求（携带 task_id）
    SVC->>RLS: UPDATE tasks SET status='running'
    BUS-->>SVC: 任务状态事件

    loop 轮询（建议按 poll_after_ms 退避）
        CL->>GW: GET /v1/tasks/{task_id}
        GW->>SVC: getTask(task_id, ctx)
        SVC->>RLS: SELECT task WHERE tenant_id = ctx.tenantId AND id = task_id
        alt 不存在或不属于本租户
            SVC-->>GW: 30012 TASK_NOT_FOUND (404)
            GW-->>CL: 404
        else invoker 角色且 caller_id != ctx.subject
            SVC-->>GW: 40003 TENANT_FORBIDDEN / 404
            GW-->>CL: 403 / 404
        else 成功
            SVC-->>GW: {status, result?, error_code?}
            GW-->>CL: 200 + 包络
        end
    end

    alt 任务成功
        SVC->>RLS: UPDATE tasks SET status='succeeded'
        SVC->>SVC: 结果大小判定
        alt 结果 > 256KB
            SVC->>S3: PUT 对象
            S3-->>SVC: s3://...
            SVC->>RLS: UPDATE tasks SET result = {"__ref":"s3://..."}
        else 结果 ≤ 256KB
            SVC->>RLS: UPDATE tasks SET result = <内联 JSON>
        end
    else 任务失败
        SVC->>RLS: UPDATE tasks SET status='failed', error_code = ...
    else 超过 24h 上限
        SVC->>RLS: UPDATE tasks SET status='timeout', error_code = 30009
    end

    opt 取消
        CL->>GW: POST /v1/tasks/{task_id}/cancel
        GW->>SVC: cancelTask(task_id, ctx)
        SVC->>RLS: UPDATE tasks SET status='canceled'
        SVC->>ADT: cancel（幂等，失败仅告警不阻断）
        SVC->>BUS: INSERT event_outbox (task.cancel_failed) ← 仅当取消失败
        SVC-->>GW: 200 {status: canceled}
        GW-->>CL: 200
    end
```

**要点**

| #   | 要点                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **受理返回 202**，不是 200。`data.status = pending`                                                                                                     |
| 2   | `GET /v1/tasks/{task_id}` **即使任务失败也返回 HTTP 200**（AI-21），失败体现在 `status` 与 `error_code`                                                 |
| 3   | 任务的两个"超时"必须区分：智能体侧超时 → `30002`；任务整体 24h 上限 → `30009 TASK_TIMEOUT`                                                              |
| 4   | 取消是**幂等**的：重复取消返回成功。取消传导失败（Adapter 调 `cancelTask` 失败）**不阻断**平台侧的 `canceled` 状态，只置 `cancel_failed` 并告警（C-42） |
| 5   | 结果 > 256KB 外置，`tasks.result` 存 `{"__ref":"s3://..."}`（C-56）。客户端需按 `__ref` 判定并回源对象存储                                              |
| 6   | `invoker` 角色查询任务时强制 `caller_id = ctx.subject`（C-45）                                                                                          |

---

## 6. 时序 ⑥：凭证轮换

**场景**：运营轮换某智能体的凭证（**入向或出向**——路径不带方向，方向由凭证目录判定）。
**涉及端点**：`POST /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}/rotate`
**核心裁决**：C-15（入向 / 出向拆分）、C-69（注册响应只给入向凭证）、SC-22（双活窗口只对入向有意义）

```mermaid
sequenceDiagram
    autonumber
    participant OP as Operator
    participant GW as API Gateway
    participant SVC as Credential Service
    participant RLS as Data Layer
    participant KMS as KMS
    participant AG as Agent Runtime
    participant BUS as Event Bus

    OP->>GW: POST /v1/projects/{pid}/agents/{aid}/credentials/{cred_id}/rotate
    GW->>GW: 认证 → RBAC(credential:rotate) → 限流 D1
    GW->>SVC: rotate(cred_id, ctx)
    SVC->>RLS: SELECT credential（跨方向目录）WHERE tenant_id = ctx.tenantId AND id = cred_id
    alt 凭证不存在
        SVC-->>GW: 10004 NOT_FOUND (404)
        GW-->>OP: 404
    else 方向为 inbound（智能体持有）
        SVC->>SVC: 取当前活跃版本的 heartbeat_interval_sec（取不到 → 窗口 0，fail-closed）
        SVC->>SVC: 生成新 key，明文仅此一次返回
        SVC->>RLS: INSERT 新凭证 (status='active', rotated_from=旧 id, expires_at=继承旧值)
        SVC->>RLS: 缩短旧凭证 expires_at = min(原值, grace_until)（status **不变**）
        SVC->>BUS: INSERT event_outbox (credential.rotated)
        SVC-->>GW: {key, key_prefix, grace_until}
        GW-->>OP: 200 + 明文
        Note over OP,AG: 操作者须把新 key 下发给智能体
        alt 窗口内：新旧 key 均可认证
            AG->>GW: POST /v1/agents/{agent_id}/heartbeat（新 key 或旧 key）
            GW->>SVC: 认证通过
            SVC->>RLS: 推进 last_used_at
        else 窗口后：旧凭证按 expires_at 惰性收敛为 expired
            AG->>GW: POST /v1/agents/{agent_id}/heartbeat（旧 key）
            GW-->>AG: 40008 AGENT_KEY_INVALID (401, details.reason='expired')
        end
    else 方向为 outbound（平台持有）
        SVC->>KMS: 生成新 DEK，加密上游密钥
        KMS-->>SVC: ciphertext + kek_id
        SVC->>RLS: INSERT 新凭证 (ciphertext, kek_id, rotated_from=旧 id)
        SVC->>RLS: 旧凭证**立即** status='revoked' + revoked_at（与新凭证同一事务）
        SVC->>BUS: INSERT event_outbox (credential.rotated)
        SVC-->>GW: {key, key_prefix}（**无** grace_until）
        GW-->>OP: 200 + 明文（仅此一次）
    end
```

**要点**

| #   | 要点                                                                                                                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **入向与出向凭证的轮换语义不同**：入向保留双活窗口、出向旧密文**立即作废**（SC-22）                                                                                                                                                         |
| 2   | 轮换路径必须带 `cred_id`（C-37），不能是 `POST .../credentials/rotate`——后者无法表达"轮换哪一个"                                                                                                                                            |
| 3   | **双活窗口只对入向存在** = `AUTH_CREDENTIAL_GRACE_MULTIPLIER` × `heartbeat_interval_sec`。窗口内新旧凭证**都保持 `status='active'`**；窗口结束后旧凭证按 `expires_at` **惰性收敛**为 `expired`（**不**写 `revoked_at`，**不是** `revoked`） |
| 4   | 新凭证的 `rotated_from` 指向旧凭证 id，形成**血缘链**；响应含 `grace_until`（= 轮换时刻 + 窗口长度）——**仅入向**                                                                                                                            |
| 5   | 出向凭证**信封加密**：只存 `ciphertext` + `kek_id`，KEK 由 KMS 托管（[secrets-management](../engineering/secrets-management.md)）                                                                                                           |
| 6   | 轮换写审计 `credential.rotate`（**不含明文**，A-14）                                                                                                                                                                                        |
| 7   | **轮换 ≠ 吊销**：吊销（`revokeCredential`）立即单边失效，不经过双活窗口（规则 SM-12）                                                                                                                                                       |
| 8   | 轮换响应里的明文**两个方向都返回一次**（AS-22）：入向是下发给智能体的 Agent Key，出向是平台自己要用的调用密钥                                                                                                                               |
| 9   | 入向轮换**不得**改变凭证寿命——新凭证继承旧凭证的 `expires_at`（SC-31）                                                                                                                                                                      |
| 10  | 双活窗口的输入取不到时**窗口退化为 0**（旧凭证立即失效，fail-closed，SC-30）                                                                                                                                                                |

---

## 7. 时序 ⑦：编排执行

**场景**：平台向 Temporal 提交一份编排，返回执行态镜像。
**涉及端点**：`POST /v1/projects/{project_id}/orchestrations/{orc_id}/validate`、`POST /v1/projects/{project_id}/orchestrations/{orc_id}/run`、`GET /v1/projects/{project_id}/orchestrations/{orc_id}/executions`
**核心裁决**：C-41（`run` 只提交不执行）、C-23（执行态镜像）

```mermaid
sequenceDiagram
    autonumber
    participant CL as Client
    participant GW as API Gateway
    participant SVC as Orchestration Service
    participant RLS as Data Layer
    participant TPL as Temporal
    participant BUS as Event Bus
    participant OBS as Observability

    CL->>GW: POST /v1/projects/{pid}/orchestrations/{orc_id}/validate
    GW->>SVC: validate(orc_id, ctx)
    SVC->>SVC: DSL Schema 校验
    SVC->>SVC: 平台规则 O-01..O-06
    alt 不通过
        SVC-->>GW: 20001 MANIFEST_INVALID + details（指明 O-0x）
        GW-->>CL: 400
    else 通过
        SVC-->>GW: {valid: true, warnings}
        GW-->>CL: 200
    end

    CL->>GW: POST /v1/projects/{pid}/orchestrations/{orc_id}/run {input}
    GW->>SVC: run(orc_id, input, ctx)
    SVC->>RLS: SELECT orchestration（校验归属）
    alt 不存在
        SVC-->>GW: 10004 NOT_FOUND (404)
        GW-->>CL: 404
    end
    SVC->>SVC: 解析 DSL → 构造 workflow 规格
    SVC->>TPL: StartWorkflow(workflow, {input, traceparent})
    alt Temporal 不可用
        TPL-->>SVC: 连接失败
        SVC-->>GW: 50008 TEMPORAL_UNAVAILABLE (503)
        GW-->>CL: 503
    else 提交成功
        TPL-->>SVC: {workflow_id, run_id, execution_id}
        SVC->>RLS: INSERT orchestration_executions (temporal_workflow_id, temporal_run_id, status=running)
        SVC->>RLS: UPDATE orchestrations SET last_execution_id / last_execution_status
        SVC->>OBS: span「orchestration.run」+ traceparent 续接
        SVC-->>GW: 202 + {workflow_id, run_id, execution_id}
        GW-->>CL: 202
    end

    Note over TPL,BUS: 以下由 Temporal 驱动，平台只读镜像

    TPL->>TPL: 执行 workflow（平台不解释业务逻辑）
    TPL->>BUS: 事件（Activity 完成 / Workflow 状态变化）
    BUS-->>SVC: 消费（幂等，dedupe_key 去重）
    SVC->>RLS: UPDATE orchestration_executions SET status, payload, timestamps
    SVC->>BUS: INSERT event_outbox (orchestration.execution_updated)

    CL->>GW: GET /v1/projects/{pid}/orchestrations/{orc_id}/executions?page=1
    GW->>SVC: listExecutions(orc_id, ctx)
    SVC->>RLS: SELECT executions WHERE orchestration_id AND tenant_id
    SVC-->>GW: {items, page, page_size, total, has_next}
    GW-->>CL: 200
```

**要点**

| #   | 要点                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 平台**不解释业务逻辑**。DSL 只描述意图，映射成 workflow 的细节属于 Temporal（ADR-0004）                                                      |
| 2   | `run` 的语义被收窄为**提交 workflow**，返回 `{workflow_id, run_id, execution_id}`，HTTP **202**（C-41 / C-129）                              |
| 3   | 执行态是**镜像**，真源在 Temporal。平台存 `temporal_workflow_id` / `temporal_run_id` / `last_execution_id` / `last_execution_status`（C-23） |
| 4   | 事件消费是 **at-least-once**，消费端按 `dedupe_key` 幂等（ADR-0010 / C-58）                                                                  |
| 5   | `traceparent` 在提交 workflow 时**续接**为 workflow span，从而把编排内的每个 Activity 串进同一条链路（C-19）                                 |

---

## 8. 时序 ⑧：灰度路由

**场景**：同一项目同一环境下部署了同一智能体的两个版本，按权重分流。
**核心裁决**：C-21（归一化加权随机）、C-06（部分唯一索引）

```mermaid
sequenceDiagram
    autonumber
    participant CL as Client
    participant GW as API Gateway
    participant SVC as Invocation Service
    participant RLS as Data Layer

    Note over RLS: agent_deployments（同 project + env + agent）<br/>version A: status=enabled, weight=90<br/>version B: status=enabled, weight=10

    CL->>GW: POST /v1/projects/{pid}/agents/{aid}/invoke
    GW->>SVC: invoke(...)
    SVC->>RLS: SELECT id, version_id, weight FROM deployments<br/>WHERE project_id AND environment_id AND agent_id AND status='enabled'
    RLS-->>SVC: [(A, 90), (B, 10)]
    SVC->>SVC: 总权重 = 100；r = rand() × 100
    alt r < 90
        SVC->>SVC: 命中 version A（hit_weight = 90）
    else
        SVC->>SVC: 命中 version B（hit_weight = 10）
    end
    SVC->>RLS: SELECT 出向凭证、input_schema
    SVC->>SVC: 校验 input（按命中版本的 schema）
    SVC-->>GW: 调用结果
    SVC->>RLS: INSERT call_records (version_id, hit_weight, caller_id)
    GW-->>CL: 200 + 包络

    Note over SVC: 运维把 B 的 weight 从 10 调到 100
    SVC->>RLS: UPDATE deployments SET weight=100 WHERE version=B
    Note over RLS: 唯一索引 UNIQUE(tenant_id, project_id, environment_id, agent_id, version_id)<br/>WHERE status <> 'deleted'<br/>——键含 version_id，允许同环境多版本共存

    Note over SVC,RLS: 收敛动作（不是路由的一部分）
    SVC-)RLS: 达到 sunset_at 且权重归零 → 期望态置 deprecated
```

**要点**

| #   | 要点                                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 灰度是**同一 (project, environment, agent) 下多个 `enabled` 部署**按 `weight` 加权随机（C-21）                                     |
| 2   | **单条部署**时权重 100，恒命中——这就是普通（非灰度）状态                                                                           |
| 3   | 命中结果必须写 `call_records.version_id` 与 `call_records.hit_weight`，否则无法复盘灰度效果（C-22）                                |
| 4   | 允许同环境多版本共存，靠的是唯一键**含 `version_id`** 的部分唯一索引 `uq_agent_deployments_active`；同一版本不可重复部署到同一环境 |
| 5   | `input_schema` 校验用的是**命中版本**的 schema——两个版本的入参契约可以不同                                                         |
| 6   | 权重调整为**立即生效**，不需要重启或重新注册                                                                                       |

---

## 9. 时序 ⑨：降级、离线与故障切换

**场景**：智能体不可用，平台如何降级并通知调用方。
**涉及端点**：`POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/disable`、`POST /v1/projects/{project_id}/agents/{agent_id}/offline`、`POST /v1/projects/{project_id}/agents/{agent_id}/online`
**核心裁决**：C-05（期望态 / 观测态分离）、C-08（防抖动）

```mermaid
sequenceDiagram
    autonumber
    participant EVA as Health Evaluator
    participant RLS as Data Layer
    participant BUS as Event Bus
    participant ALR as Alert Engine
    participant OP as Operator
    participant GW as API Gateway
    participant SVC as Invocation Service
    participant CL as Client

    EVA-)RLS: 心跳超时 → health_status = unreachable
    EVA->>RLS: runtime_status = offline
    EVA->>BUS: event_outbox (agent.status_changed: unreachable)
    BUS-->>ALR: 投递
    ALR->>RLS: INSERT alerts (alt_, rule=heartbeat_timeout, status=firing)
    ALR->>BUS: event_outbox (alert.fired)

    CL->>GW: POST /v1/projects/{pid}/agents/{aid}/invoke
    GW->>SVC: invoke(...)
    SVC->>RLS: SELECT enabled deployments
    SVC->>RLS: 查 agent_instances.health_status
    SVC->>SVC: 无可用候选（全部 unreachable）
    SVC-->>GW: 30001 AGENT_OFFLINE (503, retryable=true)
    GW-->>CL: 503 + {code: 30001}
    Note over CL: retryable=true → 客户端可退避重试

    OP->>GW: POST /v1/projects/{pid}/agents/{aid}/deployments/{did}/disable
    GW->>SVC: disable(agent_id, deployment_id, ctx)
    SVC->>RLS: 期望态 enabled → disabled（写审计 deployment.disable）
    SVC-->>GW: 200
    GW-->>OP: 200

    CL->>GW: POST /v1/projects/{pid}/agents/{aid}/invoke
    GW->>SVC: invoke(...)
    SVC->>RLS: SELECT deployments WHERE status='enabled'
    SVC-->>GW: 20014 AGENT_DISABLED (403)
    GW-->>CL: 403
    Note over CL: 与 30001 区分：30001 = 观测不可用；20014 = 期望被禁用

    OP->>GW: POST /v1/projects/{pid}/agents/{aid}/online
    GW->>SVC: online(agent_id, ctx)
    SVC->>RLS: 写一条 status_report 证据（期望态不变）
    SVC-->>GW: 200
    GW-->>OP: 200
    Note over SVC: online 不改期望态，也不直接置 online<br/>——恢复由 Health Evaluator 在探测成功后裁决

    EVA-)RLS: 探测成功
    EVA->>RLS: health_status = healthy → runtime_status = online
```

**要点**

| #   | 要点                                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **`30001` 与 `20014` 是两件事**：前者是观测态不可用（503，`retryable=true`），后者是期望态被禁用（403，`fatal=true`，重试无意义）              |
| 2   | `disable` 改**期望态**（**部署粒度**——只停这一条部署，同环境其它部署不受影响）；`offline` 只写一条证据、期望态不变。二者都不是"把健康状态改掉" |
| 3   | `online` **不直接置 `online`**。恢复必须由 Health Evaluator 在探测成功后裁决（C-08 防抖动规则）                                                |
| 4   | 告警实例 `alt_` 与规则 `alr_` 前缀区分（C-24）。规则由 Alert Engine 从平台 `metric_series` 求值，不直查 Prometheus（C-29）                     |
| 5   | `unreachable` → `unhealthy` 的跃迁会触发告警**恢复**（去抖窗口见 [alert-rules](../platform/alert-rules.md)）                                   |

---

## 10. 时序 ⑩：跨租户越权尝试（安全负路径）

**场景**：调用方用 A 租户的 JWT 访问 B 租户的资源。
**核心裁决**：C-10（RLS 兜底 + 应用层强制 + 审计）

```mermaid
sequenceDiagram
    autonumber
    participant CL as Client（租户 A）
    participant GW as API Gateway
    participant SVC as Domain Service
    participant RLS as Data Layer
    participant AUD as Audit Writer
    participant BUS as Event Bus

    CL->>GW: GET /v1/projects/prj_B/agents
    GW->>GW: 认证 → JWT 解出 tenant_id = A
    GW->>SVC: listAgents(project_id=prj_B, ctx{tenantId=A})
    SVC->>SVC: 校验 project_id 属于 ctx.tenantId
    alt 不属于
        SVC->>AUD: 写审计 event（actor=A, target=prj_B, result=denied）
        AUD->>BUS: INSERT event_outbox (audit.tenant_cross_attempt)
        SVC-->>GW: 40001 PROJECT_FORBIDDEN (403)
        GW-->>CL: 403
    else 属于
        SVC->>RLS: SELECT ... WHERE tenant_id = current_setting('app.tenant_id')
        RLS-->>SVC: 行
        SVC-->>GW: 200
        GW-->>CL: 200
    end

    Note over RLS: 若应用层漏了校验，RLS 会把行**静默过滤掉**<br/>（UPDATE / DELETE 影响 0 行且不报错）<br/>——这正是必须双层防御的原因
```

**要点**

| #   | 要点                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------- |
| 1   | **应用层 + RLS 双层防御**。RLS 兜底，但 RLS 在 UPDATE / DELETE 上是**静默过滤**（0 行不报错），不构成可靠的业务反馈 |
| 2   | 跨租户命中必须写**审计**（C-10）                                                                                    |
| 3   | 归属校验返回 `403`（`40001 PROJECT_FORBIDDEN`）而不是 `404`——资源存在与否与权限无关，403 更准确                     |
| 4   | 应用层所有仓储方法首参**强制** `ctx: RequestContext`（[tenancy-isolation §3](../domain/tenancy-isolation.md)）      |

---

## 11. 统一包络在时序中的位置

无论时序图里有几个参与方，**客户端看到的响应永远只有一种形状**：

```json
{
  "code": 0,
  "message": "ok",
  "data": { "...": "业务数据" },
  "trace_id": "tr_01J8Z9K2M3N4P5Q6R7S8T9V0W1",
  "request_id": "req_01J8Z9K2M3N4P5Q6R7S8T9V0W2",
  "timestamp": "2026-01-15T08:30:00.000Z"
}
```

- 失败时 `data` **恒为 `null`**，`message` 是**可直接展示给用户**的中文文案，`details` 可选。
- `code` 与 HTTP 状态**一一对应**（C-12）。`code = 0` ⟺ HTTP 2xx。
- `trace_id` 与 `X-Platform-Trace-Id` 一致，但**权威是 `traceparent`**（C-19）。

详见 [统一响应包络](../contracts/response-envelope.md)。

---

## 12. 异步任务（长耗时调用）的完成通知

`POST /v1/projects/{pid}/agents/{aid}/invoke` 返回 `202` + `task_id` 后，调用方有三种完成感知方式：

| 方式         | 端点                                          | 延迟                   | 适用                                             |
| ------------ | --------------------------------------------- | ---------------------- | ------------------------------------------------ |
| **轮询**     | `GET /v1/tasks/{task_id}`                     | 取决于 `poll_after_ms` | 通用，最简单                                     |
| **SSE 订阅** | `GET /v1/projects/{project_id}/events/stream` | 近实时                 | 控制台需实时看到任务状态变化                     |
| **Webhook**  | 不在本契约范围                                | —                      | 平台**不主动回调**；如需推送，由调用方自建轮询器 |

> **规则 SQ-04**：平台**不提供**任务完成回调 / Webhook。理由：回调需要平台持有调用方的可达地址与鉴权凭证，引入新的信任边界与安全面；且回调在网络分区下的可靠性问题应由调用方承担。轮询 + SSE 已足够。

---

## 13. 时序图与实现的对应关系总表

| 时序       | 触发端点                                                                                              | 平台内部主要服务                            | 主要数据写入                                                                                            | 关键错误码                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| ① 注册     | `POST .../agents/validate`、`POST .../agents/register`                                                | RegistrationService、Prober                 | `agents` `agent_versions` `capabilities` `agent_deployments` `agent_credentials_*` `agent_dependencies` | `20001` `20002` `20005` `20006` `20008` `20015` `20016` `20017` `10010`                                 |
| ② 心跳     | `POST /v1/agents/{aid}/heartbeat`、`POST .../status`                                                  | AgentService、Health Evaluator、Prober      | `agent_health_evidence` `agent_instances` `agent_deployments.runtime_status`                            | `40008` `40009`                                                                                         |
| ③ 同步调用 | `POST .../agents/{aid}/invoke`                                                                        | InvocationService、Adapter                  | `call_records`                                                                                          | `30001` `30002` `30003` `30004` `30005` `30006` `30007` `30008` `30013` `30014` `20007` `20003` `20004` |
| ④ 流式调用 | `POST .../agents/{aid}/invoke/stream`                                                                 | InvocationService(流)、Adapter              | `call_records`                                                                                          | `30015` `30007` `30001`                                                                                 |
| ⑤ 异步任务 | `POST .../agents/{aid}/invoke`、`GET /v1/tasks/{tid}`、`POST /v1/tasks/{tid}/cancel`                  | TaskService、Adapter                        | `tasks` `call_records`                                                                                  | `30012` `30009` `30010` `30011` `30008`                                                                 |
| ⑥ 凭证轮换 | `POST .../credentials/{cid}/rotate`                                                                   | CredentialService                           | `agent_credentials_inbound` `agent_credentials_outbound`                                                | `10004` `20003` `20004`                                                                                 |
| ⑦ 编排执行 | `POST .../orchestrations/{oid}/run`、`GET .../executions`                                             | OrchestrationService                        | `orchestrations` `orchestration_executions` `event_outbox`                                              | `50008` `10004` `20001`                                                                                 |
| ⑧ 灰度路由 | `POST .../agents/{aid}/invoke`                                                                        | InvocationService                           | `call_records`（`version_id` / `hit_weight`）                                                           | `30014` `30001`                                                                                         |
| ⑨ 降级离线 | `POST .../deployments/{did}/disable`、`POST .../agents/{aid}/offline`、`POST .../agents/{aid}/online` | AgentService、Health Evaluator、AlertEngine | `agent_deployments.status` `agent_instances.health_status` `alerts`                                     | `30001` `20014` `20012` `20011`                                                                         |
| ⑩ 跨租户   | 任意                                                                                                  | DomainService                               | `audit_events` `event_outbox`                                                                           | `40001` `40003`                                                                                         |

---

## 14. 实现对照表（评审用）

> **规则 SQ-05**：本表中的每一行都必须在实现中**有对应的处理分支**。
> 实现评审时逐行核对；缺失任一行视为契约未落地。

| #   | 时序 | 消息 / 动作                           | 实现落点（建议）                                                     | 验证手段                                                                         |
| --- | ---- | ------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1   | ①    | Manifest JSON Schema 校验             | `ValidationService.validateManifestSchema()`                         | `samples/agent-manifest/invalid/*` 全部命中预期码                                |
| 2   | ①    | Manifest 平台规则校验（R-01..R-11）   | `ValidationService.validatePlatformRules()`                          | `samples/agent-manifest/invalid-platform-rules/*` 全部命中预期码                 |
| 3   | ①    | `manifest_hash` 计算                  | `canonicalJson()` + `sha256`                                         | 同 Manifest 两次注册 → `idempotent: true`                                        |
| 4   | ①    | 凭证生成与信封加密                    | `CredentialService.issue()` + `KmsEnvelope.encrypt()`                | DB 中 `agent_credentials_outbound` 只有 `ciphertext` + `kek_id`                  |
| 5   | ①    | 部署创建（部分唯一索引含 version_id） | `DeploymentRepository.create()`                                      | 同环境注册同 agent 第二版本 → 允许；同版本重复部署 → 被索引拒绝                  |
| 6   | ②    | Agent Key 反查绑定                    | `AgentKeyService.resolve()`                                          | key 与 URL `agent_id` 不符 → `40009`                                             |
| 7   | ②    | 证据写入                              | `HealthEvidenceRepository.insert()`                                  | 三类 `source` 都能落库                                                           |
| 8   | ②    | Health Evaluator 裁决                 | `HealthEvaluator.evaluate()`                                         | 判定表 4 行全部有单测                                                            |
| 9   | ②    | `runtime_status` 派生                 | `RuntimeStatusResolver.resolve()`                                    | 多实例聚合规则有单测                                                             |
| 10  | ③    | 加权随机路由                          | `WeightedRouter.select()`                                            | 权重 [90,10] 跑 10000 次 → 比例落在 ±3%                                          |
| 11  | ③    | `input_schema` 校验                   | `SchemaValidator.assertInput()`                                      | 不匹配 → `20007`                                                                 |
| 12  | ③    | `output_schema` 校验                  | `SchemaValidator.assertOutput()`                                     | 不匹配 → `30013`                                                                 |
| 13  | ③    | Adapter 错误归一化                    | `AdapterRegistry.invoke()`                                           | 私有 500 → `30004`（502）                                                        |
| 14  | ③    | `call_records` 写入                   | `CallRecordRepository.insert()`                                      | `caller_id` / `version_id` / `hit_weight` 非空                                   |
| 15  | ④    | SSE `start` / `delta` / `end` 校验    | `StreamProtocolGuard`                                                | 缺 `start` → `30015`                                                             |
| 16  | ④    | `seq` 单调性校验                      | `StreamProtocolGuard.checkSeq()`                                     | `seq` 回退 → `30015`                                                             |
| 17  | ⑤    | 任务创建与 202 受理                   | `TaskService.accept()`                                               | 受理响应 `status=pending`                                                        |
| 18  | ⑤    | 结果 256KB 外置                       | `TaskResultStore.put()`                                              | 大结果落 `{"__ref":"s3://..."}`                                                  |
| 19  | ⑤    | 取消传导（失败不阻断）                | `TaskCanceller.cancel()`                                             | Adapter 取消失败 → 任务仍 `canceled` + `cancel_failed`                           |
| 20  | ⑥    | 轮换双活窗口（**仅入向**）            | `RotateInboundCredentialUseCase` / `RotateOutboundCredentialUseCase` | 入向：窗口 = 倍数 × 心跳间隔，响应带 `grace_until`；出向：无窗口，旧密文立即作废 |
| 21  | ⑦    | DSL 校验（O-01..O-06）                | `OrchestrationValidator.validate()`                                  | 环 / 悬空边 / 无 end 均有反例                                                    |
| 22  | ⑦    | Temporal 提交                         | `TemporalClient.startWorkflow()`                                     | Temporal 停机 → `50008`                                                          |
| 23  | ⑦    | 执行态镜像更新                        | `ExecutionMirrorService.applyEvent()`                                | 事件重投 → 镜像不重复累加（幂等）                                                |
| 24  | ⑧    | 权重调整立即生效                      | `DeploymentRepository.setWeight()`                                   | 调整后立即按新权重分流                                                           |
| 25  | ⑨    | 部署期望态迁移（部署粒度）            | `DeploymentStateService.transition()`                                | 目标态幂等 → `changed=false` 且无审计；非法迁移 → `20012`                        |
| 26  | ⑨    | 告警去抖与恢复                        | `AlertEngine.debounce()`                                             | 抖动不产生重复告警实例                                                           |
| 27  | ⑩    | 跨租户审计                            | `AuditWriter.write()`                                                | 越权尝试产生 `audit` 事件                                                        |

---

## 15. 规则汇总

| 编号      | 规则                                                                                               |
| --------- | -------------------------------------------------------------------------------------------------- |
| **SQ-01** | 每次进入服务层 / 数据层都携带 `RequestContext`；后台任务使用系统主体                               |
| **SQ-02** | `traceparent` 贯穿全链路，是唯一权威标识                                                           |
| **SQ-03** | 平台侧失败必有非 2xx；`code → HTTP` 是函数（流式通道以 `event: error` 为等价物）                   |
| **SQ-04** | 平台不提供任务完成回调；完成感知靠轮询或 SSE                                                       |
| **SQ-05** | §14 的每一行都必须在实现中有对应分支与验证手段                                                     |
| **SQ-06** | 任何时序中出现的错误码都必须存在于 `error-codes.yaml`，且 HTTP 状态一致                            |
| **SQ-07** | 时序图**不引入** OpenAPI 之外的端点。图中出现的每个 HTTP 交互都必须在 `api-index.md` §4 中有对应行 |
