# 事故响应手册（Incident Response Runbook）

> **文档编号**：ENG-IR-001
> **版本**：v1.0
> **状态**：冻结（受 [ADR-0002](../../adr/0002-contract-freeze-and-single-source-of-truth.md) 契约冻结机制约束）
> **真源定位**：**事故分级、止损手段清单、升级与沟通规范、恢复验证清单、复盘与演练清单**的唯一真源。错误码语义以 [`error-codes.yaml`](../../contracts/error-codes.yaml) 为准，API 路径以 [`openapi.yaml`](../../contracts/openapi.yaml) 为准，表结构以 [`database-ddl.sql`](../../data/database-ddl.sql) 为准，SLI/SLO 与错误预算以 [`observability-slo.md`](../observability-slo.md) 为准。
> **依赖真源**：错误码与 `code → HTTP` → [`error-codes.yaml`](../../contracts/error-codes.yaml)；平台 API 契约 → [`openapi.yaml`](../../contracts/openapi.yaml)；健康裁决 → [`health-heartbeat.md`](../../contracts/health-heartbeat.md)；SLI/SLO/错误预算 → [`observability-slo.md`](../observability-slo.md)；凭证轮换与应急吊销 → [`secrets-management.md`](../secrets-management.md)；租户隔离 → [`tenancy-isolation.md`](../../domain/tenancy-isolation.md)；生命周期与下线 → [`lifecycle-and-drift.md`](../../domain/lifecycle-and-drift.md)；STRIDE 与残余风险 → [`threat-model.md`](../../security/threat-model.md)；里程碑硬指标 → [`milestones.md`](../../roadmap/milestones.md)

## 相关

- [故障排查手册](./troubleshooting.md)（本文的上游分流点）｜[智能体接入手册](./onboarding-agent.md)｜[SLO 与可观测性](../observability-slo.md)｜[告警规则与告警实例](../../platform/alert-rules.md)｜[密钥管理](../secrets-management.md)｜[多租户隔离](../../domain/tenancy-isolation.md)｜[生命周期与漂移收敛](../../domain/lifecycle-and-drift.md)｜[威胁模型](../../security/threat-model.md)｜[错误码真源](../../contracts/error-codes.yaml)

## 0. 定位与适用范围

**本文只管"事故"，不管日常排障。** 单点症状（注册被拒、心跳不上、灰度不生效、告警误报）走 [故障排查手册](./troubleshooting.md)；平台 5xx 激增、大面积离线、凭证泄露、疑似跨租户泄漏走本文。

> **规则 IR-01**：**先分级，再排查。**任何被报上来的问题，第一步是给出 P0/P1/P2/P3 分级结论；分不清等级时**取更高的等级**并按其时限执行。排查细节交给 [故障排查手册](./troubleshooting.md)，本文不重复其症状索引。
> **规则 IR-02**：判定基准是**观测态与期望态的偏离**，不是单条错误码。平台不因"观测到不可用"自动改期望态（LF-03）；事故处置中任何期望态变更必须显式执行并写审计。

### 0.1 通用变量

所有命令在同一台终端执行，先导出变量：

```bash
export BASE_URL="http://localhost:8080" TENANT_ID="tn_HKJ6AZ058QXEZRJ6VZVHNK65B4"
export PROJECT_ID="prj_P55QGHHZHXQEWB8M5NDMZNRRF3" AGENT_ID="agt_1K2P91GHFKZVE0G9F31RQ3HABX"
export DEPLOYMENT_ID="dep_JB3R43RTP9VHBZJ828N041B2AH" USER_JWT="<OIDC JWT>" AGENT_KEY="<X-Agent-Key>"
```

> **规则 IR-03**：事故中的每一条写操作必须留下可追溯记录：平台 API 写操作自动写 `audit_events`；直接操作数据库的排障动作必须在复盘时补记 `actor_id`、时间与 SQL 原文。绕过平台的写操作按 DR-5 期望态漂移处理（LF-06）。

## 1. 事故分级

### 1.1 分级定义表

| 等级   | 影响面                                       | 判定标准（满足任一即入级）                                                                                             | 首次响应时限             | 升级路径                           | 对外沟通要求                                       |
| ------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------ | ---------------------------------- | -------------------------------------------------- |
| **P0** | 全部租户 / 生产核心链路不可用；数据泄露      | ① 跨租户数据可见或疑似泄露；② 凭证明文泄漏且仍可用；③ 平台整体不可调用；④ 错误预算消耗 ≥ 50% 且燃烧率 ≥ 14.4×（BR-01） | **5 分钟**内 IC 到位     | IC → 平台负责人 → CTO → 客户对接人 | **必须**发状态页公告，节奏 ≤ 30 分钟一次           |
| **P1** | 单租户核心能力不可用，或多租户非核心功能降级 | ① 某租户全部调用返回 5xx；② > 30% 实例被判离线；③ 灰度导致错误率超 SLO 且不可自愈；④ 编排引擎整体不可用                | **15 分钟**              | OPS → IC → 平台负责人              | 状态页公告 + 受影响租户定向通知，节奏 ≤ 1 小时一次 |
| **P2** | 单智能体 / 单能力退化，不阻断主要业务        | ① 单智能体错误率 > 5% 但 < 20%；② 单能力 p99 > 10000ms；③ 告警误报或抖动                                               | **2 小时**（工作时间内） | OPS → 值班负责人                   | 不对外公告；日报中说明                             |
| **P3** | 无用户可感知影响                             | 告警阈值不合理、内部作业延迟、单租户配置错误                                                                           | **下一个工作日**         | 值班负责人自处理                   | 不对外沟通                                         |

> **规则 IR-04**：**分级只看影响面，不看技术复杂度。**"一个分片挂但影响 30% 租户"是 P1；"全平台日志格式错乱但用户无感"是 P2/P3。事故进行中**只允许升级，不允许降级**；降级必须在 §7 恢复验证全部通过后由 IC 宣布。

### 1.2 熔断阈值（与错误预算对齐）

| 判定           | 阈值                                                      | 来源                                | 事故含义                 |
| -------------- | --------------------------------------------------------- | ----------------------------------- | ------------------------ |
| 错误预算消耗   | ≥ 50% → 冻结新发布                                        | SLI-R-06                            | 该租户进入"限流发布"状态 |
| 快速燃烧 BR-01 | 14.4× / 1h+5m                                             | [SLO §4.2](../observability-slo.md) | 立即按 P1 起评           |
| 依赖不可用占比 | `biz_code IN (50002,50003,50004,50005,50007,50008,50009)` | SLI-07                              | 平台级依赖故障按 P1 起评 |

## 2. 角色与职责

| 角色     | 代号       | 职责                                       | 不得做                               |
| -------- | ---------- | ------------------------------------------ | ------------------------------------ |
| 事故指挥 | **IC**     | 定级、拍板止损方案、决定升级与对外发布节奏 | 不亲自动手执行命令（避免无人记录）   |
| 处置执行 | **OPS**    | 执行止损与恢复动作、回报执行结果           | 不擅自改变止损方案（变更需 IC 批准） |
| 对外沟通 | **COMMS**  | 发布状态页公告、定向通知租户、同步口径     | 不发布未经 IC 确认的原因判断         |
| 记录     | **Scribe** | 记录时间线、命令原文、决策与依据           | 不参与止损执行                       |

> **规则 IR-05**：**P0/P1 必须双人操作**：一名 OPS 执行止损动作，另一名 Scribe 同步记录时间戳与命令。任何**破坏性**止损（吊销凭证、禁用部署、收紧限流、关闭告警规则）必须由 IC 口头确认后执行。
> **规则 IR-06**：**P0/P1 四角色必须全部到位**（IC 与 OPS 可由同一人兼任，但不得兼任 Scribe）；P2 至少需要 OPS 与 Scribe 两个角色。
> **规则 IR-07**：**代理规则**——值班表按周轮换，IC 由当周值班负责人担任，OPS 为第二值班人，COMMS 由客户对接人担任，Scribe 由工程效能岗担任。主角色 30 分钟未响应时由次席补位并记录代理事实；P0 的 IC 缺位超过 **15 分钟**即由平台负责人直接代行。值班表存于 `platform_settings` 的 `oncall.roster` 键（`SELECT key, value FROM platform_settings WHERE key LIKE 'oncall.%';`）。交接必须留下：事故编号、已执行止损、已知未闭环问题、下一次检查时间点；交接未完成前交班人**不得**离岗。

## 3. 响应流程总览

```mermaid
flowchart LR
  D["Detect 发现"] --> A["Assess 分级 P0~P3"]
  A --> M["Mitigate 止损<br/>摘流 / 吊销 / 限流 / 降级"]
  M --> C["Communicate 沟通"] --> R["Recover 恢复<br/>功能 / 数据 / 积压"]
  R --> V{"五项验证全部通过?"}
  V -- "否" --> M
  V -- "是" --> RV["Review 复盘"]
```

> **规则 IR-08**：**六步不可跳步，但可以并行。**`Detect → Assess` 必须串行（先定级再动手）；`Communicate` 与 `Mitigate` 可并行启动（P0 必须在首次响应后 **15 分钟内**发出第一条对外公告）；`Recover` 必须早于 `Review`。
> **规则 IR-09**：事故的**第一条证据**必须是 `trace_id`（`tr_` + 26 位 ULID）或告警实例 ID（`alt_` 前缀）。没有 ID 的问题先补一条可复现的调用再开始处置，否则复盘阶段无法定位。

## 4. 通用止损手段清单

> **规则 IR-10**：止损手段**按影响面从小到大**选择：先摘流（第 1~3 行），后禁用（第 4 行），最后才吊销凭证、收紧限流、关闭告警规则。**能少动就少动**——每一种手段都会消耗可观测性或可用性预算。

| #   | 手段           | 接口 / 命令                                                                                          | 影响面                                                                                   | 需要审批                            | 预计生效时间                       | 风险                                                                                           | 回滚方式                                                                  |
| --- | -------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 1   | 把智能体置离线 | `POST /v1/projects/{project_id}/agents/{agent_id}/offline`                                           | 单个智能体（写一条 `status_report` 证据，派生 `runtime_status=offline`，**期望态不变**） | 否（`operator` 及以上）             | **≤ 30 秒**                        | 误下线致该智能体全量调用返回 `30001 AGENT_OFFLINE`（HTTP 503）                                 | `POST .../online` 清除下线标记                                            |
| 2   | 调整灰度权重   | `PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}`（`weight`）          | 该环境下该智能体的**流量分配**                                                           | 否（`deployment:update`）           | **≤ 5 秒**（无需重启）             | 权重全为 0 → 无路由候选 → `30001 AGENT_OFFLINE`（HTTP 503）                                    | 改回原 `weight`；或 `POST .../deployments/{deployment_id}/disable` 旧部署 |
| 3   | 摘除路由单元   | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/disable`（仅停旧部署） | **该条部署**退出路由候选集，调用返回 `20014 AGENT_DISABLED`（HTTP 403）                  | 否（`agent:disable`）               | **≤ 30 秒**                        | 流量被硬切断，无灰度缓冲                                                                       | `POST .../deployments/{deployment_id}/enable` 恢复期望态                  |
| 4   | 全部环境禁用   | 对该智能体在**每个环境**的部署逐条 `POST .../deployments/{deployment_id}/disable`                    | 该智能体在**所有环境**的调用                                                             | 否（`agent:disable`）               | **≤ 30 秒**                        | 期望态变更需人工恢复；观测态冻结在 `unknown`                                                   | 逐条 `POST .../deployments/{deployment_id}/enable`                        |
| 5   | 吊销凭证       | `DELETE /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}`                           | 该凭证的全部请求（注册 / 心跳 / 状态 / 配置 / 事件上报 / 平台出向调用）                  | **是**：安全负责人 + 平台负责人会签 | **≤ 5 分钟**（M5-9）               | 智能体立即失联；**不可回滚**，只能签发新凭证                                                   | 无（只能 `POST .../credentials/{cred_id}/rotate` 或新建）                 |
| 6   | 收紧限流       | `UPDATE projects.settings` 的 `rate_limits`                                                          | 该项目的全部请求（`10006 RATE_LIMITED` / `40007 QUOTA_EXCEEDED`，均 HTTP 429）           | **是**：平台管理员                  | **≤ 30 秒**（阈值每次读取，RQ-09） | 过紧会直接拒绝正常流量；Redis 不可用时 fail-closed（`50002 DEPENDENCY_UNAVAILABLE`，HTTP 503） | 把 `settings.rate_limits` 还原为原值                                      |
| 7   | 关闭告警规则   | `PATCH /v1/projects/{project_id}/alert-rules/{rule_id}`（`enabled=false`）                           | 该规则的评估与通知                                                                       | 否（`alert_rule:write`）            | **≤ 60 秒**（下一评估周期）        | 已存在的 `firing` 实例**不会**自动 `resolved`（R-21），需人工 `ack`                            | `enabled=true` 恢复评估                                                   |

> **规则 IR-11**：**灰度回滚必须 ≤ 5 分钟**（M5-6）。路径是"改权重 + 停旧部署"两步，**先改权重把流量切回旧版本，再停新部署**，顺序颠倒会造成全量失败窗口。
> **规则 IR-12**：**应急吊销必须 ≤ 5 分钟**（M5-9）。计时从 `revokeCredential` 调用开始，到旧密钥**完全不可用**为止；吊销**不走**双活窗口（SM-08），双活窗口只适用于轮换。
> **规则 IR-13**：手段 5 ~ 7 属**破坏性止损**，执行时必须记录执行人、执行时刻（UTC）、依据、预期影响面、回滚方式；执行后 **5 分钟内**必须验证生效。

## 5. 专项处置手册

每个小节统一按 **症状 → 判定 → 止损 → 根因排查 → 恢复 → 验证** 六步展开。日常单点排障请改用 [故障排查手册](./troubleshooting.md)。

> **规则 IR-25**：事故记录中的错误码必须引用码表真实存在的 `code` 与 `const`，并核对 HTTP 状态与码表一致。
> **规则 IR-26**：平台内部错误与依赖错误按 `biz_code` 段位区分处置路径（§5.1）。
> **规则 IR-27**：观测态判定以 Health Evaluator 裁决为准，禁止手工改 `health_status`（§5.2）。
> **规则 IR-28**：所有成功率 / 错误率 / 灰度统计必须排除 `call_kind='debug'`（§5.3、§5.6、§5.12）。
> **规则 IR-29**：异步任务"堆积"与"24h 超时"是两类问题，处置路径不同（§5.5）。
> **规则 IR-30**：跨租户疑似泄露一律按 P0 起评，先隔离后取证（§5.11）。

### 5.1 平台 5xx 激增（`500xx` 平台码段）

**症状**：`agent_call_total{result="platform_error"}` 速率上升，5xx 占比 > 1%；`high_error_rate` 触发。**判定**：按 `biz_code` 拆解，区分平台自身错误与依赖错误（码段 `5xxxx`）——平台自身：`50001 INTERNAL_ERROR`(500)、`50004 DB_ERROR`(500)、`50006 SERIALIZATION_ERROR`(500)、`50009 STORAGE_ERROR`(500)；依赖类：`50002 DEPENDENCY_UNAVAILABLE`(503)、`50003 DEPENDENCY_TIMEOUT`(504)、`50005 MQ_UNAVAILABLE`(503)、`50007 SECRET_UNAVAILABLE`(503)、`50008 TEMPORAL_UNAVAILABLE`(503)。

```sql
SELECT biz_code, count(*) AS calls FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND result = 'platform_error'
   AND biz_code BETWEEN 50000 AND 50099 AND started_at > now() - interval '15 minutes'
 GROUP BY biz_code ORDER BY calls DESC;
```

**止损**：定位到具体服务时对其实例摘流（手段 1~3）；依赖类错误转对应专项；无法定位时先用手段 6 收紧限流保护下游。**根因排查**：取一条失败的 `trace_id` 看 span 树与日志——`curl -sS -H "Authorization: Bearer $USER_JWT" "$BASE_URL/v1/calls/tr_01HZY3K9MNPQRSTVWXYZ01234AB" | jq '.data.spans[] | {name, service, status}'`，再 `docker logs --tail 300 --since 10m $(docker ps -q --filter name=agentvisor-api | head -n 1) | grep 'trace_id=tr_01HZY3K9MNPQRSTVWXYZ01234AB'`。**恢复**：修复后 `50001 INTERNAL_ERROR` 速率回到基线（30 分钟窗口 < 0.05%）。**验证**：调用返回 HTTP 200 且 `code=0`——`curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/invoke" -H "Content-Type: application/json" -H "Authorization: Bearer $USER_JWT" -H "Idempotency-Key: ir-verify-$(date +%s)" -d '{"capability":"review_contract","input":{"text":"ping"}}' -w '\nHTTP %{http_code}\n'`。

### 5.2 大量智能体被判离线 / 观测态异常（健康裁决风暴）

**症状**：`agent_offline` 告警（`heartbeat_lost` / `offline_duration_sec`，critical）成片触发；控制台大量 `runtime_status=offline`。**判定**：先分清真离线与裁决误判——心跳超时是**无条件**判定（探测成功也救不回来，I-5 / I-6）。

```sql
SELECT i.id AS instance_id, i.health_status, i.last_heartbeat_at,
       EXTRACT(EPOCH FROM (now() - i.last_heartbeat_at))::int AS offline_sec
  FROM agent_instances i WHERE i.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND i.health_status IN ('unreachable','unhealthy') ORDER BY offline_sec DESC LIMIT 50;
```

**止损**：对受影响智能体执行手段 1（置离线）或手段 3（摘除路由单元），把流量切到健康版本；**不要**用 `online` 去"救"未恢复的实例。**根因排查**：按证据来源分类——心跳全部中断（`last_heartbeat_at` 陈旧）⇒ 真离线，查进程 / 网络与 `40008 AGENT_KEY_INVALID`(401) / `40009 AGENT_KEY_MISMATCH`(403)；心跳新鲜但探测连续失败 ≥ 5 ⇒ `unhealthy`（进程活着但业务不通）；最新 `status_report` 自称 `unreachable` ⇒ 自报下线，与平台无关；心跳 `instance_id` 与实例不匹配 ⇒ 多副本未各自独立 `instance_id`。**恢复**：**新心跳**是 `unreachable` 的唯一恢复路径，恢复后 `runtime_status` 由派生计算回落。**验证**：30 分钟内 `agent_online` 翻转次数归零且 `health_status` 回到 `healthy`；可手工打一次心跳确认上报链路——`curl -sS -X POST "$BASE_URL/v1/agents/$AGENT_ID/heartbeat" -H "Content-Type: application/json" -H "X-Agent-Key: $AGENT_KEY" -d '{"instance_id":"inst_H928SGC2STR8RFAP12WRYDNJ7M","status":"healthy","timestamp":"2026-12-12T10:02:30Z"}' | jq .`。

### 5.3 调用成功率下跌 / 错误率超 SLO

**症状**：`high_error_rate` 触发（`error_rate > 0.05` / 300s / warning）；或 BR-01 成立（14.4× / 1h+5m）。**判定**：按 `result` 与 `biz_code` 双维度拆解，**必须排除 `call_kind='debug'`**（SLI-R-03）。

```sql
SELECT result, biz_code, count(*) AS calls FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND call_kind <> 'debug'
   AND started_at > now() - interval '1 hour'
 GROUP BY result, biz_code ORDER BY calls DESC LIMIT 30;
```

**止损**：① 错误集中在**单一版本** → 手段 2 灰度权重回退，**≤ 5 分钟**（M5-6）；② 集中在**能力级** → 对该能力降 QPS（手段 6）；③ 来自**平台依赖** → 转 §5.8 / §5.9 / §5.10。**根因排查**：按 `version_id` 拆错误率，定位是否与新版本发布相关——`SELECT version_id, count(*) AS calls, count(*) FILTER (WHERE result <> 'success') AS failed FROM call_records WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX' AND call_kind <> 'debug' AND started_at > now() - interval '2 hours' GROUP BY version_id ORDER BY calls DESC;`。**恢复**：新版本 `weight` 归 0 或部署 `disabled`，确认旧版本承接 100% 流量。**验证**：错误率 ≤ 0.001（SLI-01）且复查错误预算消耗（SLI-R-05），≥ 50% 即进入"限流发布"状态——`sum(rate(agent_errors_total{tenant_id="tn_HKJ6AZ058QXEZRJ6VZVHNK65B4",project_id="prj_P55QGHHZHXQEWB8M5NDMZNRRF3",call_kind!="debug"}[30m])) / sum(rate(agent_call_total{tenant_id="tn_HKJ6AZ058QXEZRJ6VZVHNK65B4",project_id="prj_P55QGHHZHXQEWB8M5NDMZNRRF3",call_kind!="debug"}[30m]))`。

### 5.4 流式（SSE）连接异常与 seq 断裂

**症状**：客户端报 `30015 STREAM_PROTOCOL_VIOLATION`（HTTP 502），或 SSE 序列在 `delta` 中途断开、没有 `end`。**判定**：抓一条事件流核对序列（契约固定 `start → (delta|ping)* → end | error`，`seq` 单调递增，C-09 / O-05）。

```bash
curl -sS -N -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/invoke/stream" \
  -H "Content-Type: application/json" -H "Authorization: Bearer $USER_JWT" \
  -d '{"capability":"review_contract","input":{"text":"健康检查流式序列"},"options":{"stream":true}}' | tee sse.txt | grep -E '^event:'
grep -o '"seq":[0-9]*' sse.txt | sed 's/"seq"://' | awk 'NR>1 && $1<=prev {print "seq 回退 at line " NR; exit} {prev=$1}'
```

**止损**：关闭流式入口需**发新版本**（改 `supports_stream`），故更快的止损是**摘流该部署**（手段 2 / 3），让调用退回同步路径。**根因排查**：`30015 STREAM_PROTOCOL_VIOLATION` 的 `details` 给出 `capability` / `reason` / `expected_seq` / `actual_seq`——`SELECT trace_id, biz_code, http_status, error_message, meta FROM call_records WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX' AND biz_code = 30015 AND started_at > now() - interval '1 hour' ORDER BY started_at DESC LIMIT 20;`。**恢复**：由智能体侧修正序列（补 `start`、保证 `seq` 严格递增、务必发 `end` / `error`）；平台侧不代改智能体实现。**验证**：重放上面的 SSE 采样命令，事件序列完整且 `seq` 无回退，最近 30 分钟内 `biz_code=30015` 为 0 条。

### 5.5 异步任务堆积 / 24h 超时

**症状**：`task_failure_rate` 触发（`task_fail_rate > 0.10` / 600s / critical）；`tasks` 中 `pending` / `running` 持续增长。**判定**：区分"堆积"（并发在途数超限）与"超时"（单个任务超 **24h** 上限，`30009 TASK_TIMEOUT`，HTTP 504）。

```sql
SELECT status, count(*) AS cnt, min(created_at) AS oldest,
       max(EXTRACT(EPOCH FROM (now() - created_at))::int) AS max_age_sec
  FROM tasks WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' GROUP BY status;
SELECT id, status, progress, error_code, error_message FROM tasks
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND status IN ('pending','running')
   AND created_at < now() - interval '6 hours' LIMIT 20;
```

**止损**：在途数受 `RATE_LIMIT_ASYNC_TASKS_PER_PROJECT`（默认 1000）约束，逼近上限时用手段 6 收紧；僵死任务用取消接口清理（幂等）——`curl -sS -X POST -H "Authorization: Bearer $USER_JWT" "$BASE_URL/v1/tasks/tsk_7KQ2M9XR4TB6VH1JZD8N3P5CWF/cancel" | jq '.data | {id, status}'`。**根因排查**：`tasks.error_code` / `error_message` 给出失败原因——`30009 TASK_TIMEOUT`(504) 超 24h；`30010 TASK_FAILED`(500) 业务失败；`50009 STORAGE_ERROR`(500) 结果外置到对象存储失败；调用侧核对 `SELECT trace_id, capability, result, biz_code, duration_ms, error_message FROM call_records WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND call_kind = 'async' AND started_at > now() - interval '2 hours' AND result <> 'success' ORDER BY started_at DESC LIMIT 20;`。**恢复**：恢复下游依赖后由智能体侧重跑；平台侧不自动重放异步任务。**验证**：`tasks` 中 `pending`/`running` 计数回落到基线，`task_fail_rate` < 2%（SLI-05）。

### 5.6 灰度分流异常（命中分布偏移）

**症状**：实际命中占比与配置权重偏差 > ±2%（M2-3 / SLI-06），或某版本命中率为 0。**判定**：用 `call_records` 重算，**必须排除 `call_kind='debug'`** 且样本 ≥ 10000。

```sql
SELECT version_id, count(*) AS hits FROM call_records
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND call_kind <> 'debug'
   AND agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX' AND started_at > now() - interval '1 hour'
 GROUP BY version_id ORDER BY hits DESC;
SELECT d.id AS deployment_id, d.version_id, v.version, d.status, d.weight
  FROM agent_deployments d JOIN agent_versions v ON v.id = d.version_id
 WHERE d.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND d.status = 'enabled';
```

**止损**：把流量切回已知良好版本（手段 2，**≤ 5 分钟**，M5-6）——`curl -sS -X PATCH "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/deployments/$DEPLOYMENT_ID" -H "Content-Type: application/json" -H "Authorization: Bearer $USER_JWT" -d '{"weight": 0}' | jq .`。**根因排查**：候选集只取 `status='enabled'` 的部署；权重全为 0 会退化为"无候选" → `30001 AGENT_OFFLINE`（HTTP 503）；第三份 `enabled` 部署会摊薄比例；`weight` 调整**不影响已建立的连接**。**恢复**：把 `weight` 恢复为发布前记录值；灰度终态是"单一版本 `weight=100`，其余 `disabled`"（LF-08）。**验证**：重跑命中统计 SQL，偏差 ≤ ±2% 且样本 ≥ 10000。

### 5.7 凭证泄露（应急吊销 ≤ 5 分钟，M5-9）

**症状**：Agent Key / 出向凭证明文出现在日志、聊天记录、代码库、第三方系统或公开渠道；或 `last_used_at` 出现与业务不符的推进。**判定**：先确认泄漏范围与凭证方向（入向 = 智能体持有；出向 = 平台持有）。

```sql
SELECT id, agent_id, type, key_prefix, status, expires_at, last_used_at
  FROM agent_credentials_inbound WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND (key_prefix LIKE 'ak_live_lea%' OR last_used_at > now() - interval '2 hours')
 ORDER BY last_used_at DESC NULLS LAST;
SELECT id, agent_id, type, key_prefix, secret_ref, kek_id, status FROM agent_credentials_outbound
 WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND status = 'active';
```

**止损**（应急吊销，**≤ 5 分钟**，M5-9；吊销不走双活窗口，SM-08）：

```bash
export CRED_ID="cred_5RT8WQ2XKM9ZVB3ND6HF7JCS4A"
curl -sS -X DELETE "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/credentials/$CRED_ID" \
  -H "Authorization: Bearer $USER_JWT" -w '\nHTTP %{http_code}\n'
```

```mermaid
sequenceDiagram
  autonumber
  participant Owner as 智能体负责人
  participant IC as IC
  participant OPS as OPS
  participant API as 平台 API
  participant Agt as 智能体
  Owner->>IC: 报告密钥疑似泄漏（附 key_prefix）
  IC->>OPS: 定级 P0，派发吊销任务（cred_id + 方向）
  OPS->>API: DELETE .../credentials/{cred_id}
  API-->>OPS: HTTP 200，code=0（status=revoked）
  OPS->>Agt: 用旧 key 调心跳（验证拒绝）
  Agt-->>OPS: HTTP 401，code=40008，reason=revoked
  OPS-->>IC: 报告生效耗时（目标 ≤ 5 分钟，M5-9）
  IC->>Owner: 通知签发新凭证并重新接入
```

**根因排查**：泄漏面 = 明文出现过的全部渠道（日志、CI 输出、镜像层、聊天记录、工单）；查 `last_used_at` 判断是否被冒用。**恢复**：签发新凭证（`POST .../credentials` 或 `POST .../credentials/{cred_id}/rotate`，轮换双活窗口 = `AUTH_CREDENTIAL_GRACE_MULTIPLIER` × `heartbeat_interval_sec`）；若涉及 `AUTH_AGENT_KEY_PEPPER`，按 [密钥管理 §8](../secrets-management.md) 全量重发。**验证**（吊销后 5 分钟内必须完成）：

```bash
curl -sS -o /dev/null -w '旧 key 心跳期望 401，实际 %{http_code}\n' \
  -X POST "$BASE_URL/v1/agents/$AGENT_ID/heartbeat" -H "X-Agent-Key: $AGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"instance_id":"inst_H928SGC2STR8RFAP12WRYDNJ7M","status":"healthy","timestamp":"2026-12-12T00:00:00Z"}'
```

期望：`agent_credentials_*.status='revoked'`、`revoked_at` 非空；旧 key 调用返回 HTTP 401 + `code=40008` + `details.reason='revoked'`。

### 5.8 数据库故障与连接池耗尽

**症状**：`50004 DB_ERROR`（HTTP 500）上升，或 `30002 AGENT_TIMEOUT`（HTTP 504）伴随数据库不可达。**判定**：区分"数据库整体故障"与"连接池耗尽"。

```sql
SELECT state, count(*) AS cnt, max(EXTRACT(EPOCH FROM (now() - state_change))::int) AS longest_sec
  FROM pg_stat_activity WHERE datname = 'agentvisor' GROUP BY state;
```

**止损**：连接池耗尽时优先**回收僵死事务**（`idle in transaction` 长期占住连接），其次才是扩容；限流收紧（手段 6）作为兜底——`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'agentvisor' AND state = 'idle in transaction' AND state_change < now() - interval '30 minutes';`（确认业务已放弃后再执行）。**根因排查**：慢 SQL 与长事务是主因；检查 `agent_deployments` / `call_records` 的索引命中。连接池上限由 `DATABASE_POOL_MAX`（默认 20）控制，**必须 ≤ PostgreSQL `max_connections` 的 60%**。**恢复**：数据库恢复后确认 `call_records` 对账无缺口（§7 验证第 2 项）。**验证**：`pg_stat_activity` 中 `active` 回落、僵死事务为 0，`50004 DB_ERROR` 占比回到基线。

### 5.9 Temporal 不可用（`50008 TEMPORAL_UNAVAILABLE`）

**症状**：编排 `run` 返回 `50008 TEMPORAL_UNAVAILABLE`（HTTP 503），`details.operation` 给出失败操作。**判定**：先确认是 Temporal 不可用还是编排定义问题——**编排定义接口不受影响**（只读定义仍可用，M4-4）。

```bash
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/orchestrations/orc_01HZY3K9MNPQRSTVWXYZ01234AB/run" \
  -H "Content-Type: application/json" -H "Authorization: Bearer $USER_JWT" \
  -d '{"inputs":{"doc_id":"doc-1"}}' -w '\nHTTP %{http_code}\n'
curl -sS -H "Authorization: Bearer $USER_JWT" \
  "$BASE_URL/v1/projects/$PROJECT_ID/orchestrations/orc_01HZY3K9MNPQRSTVWXYZ01234AB" | jq '.data | {id, name, version}'
```

**止损**：暂停新的编排提交（手段 6，或按 §6 发布"编排降级"公告）；**已提交的 workflow 不取消**——执行态镜像与真实状态仅差 p95 < 3s（M4-3），贸然取消会丢失已完成工作。**根因排查**：检查 Temporal Frontend 可达性与 namespace 隔离；`TEMPORAL_START_TIMEOUT_MS`（默认 10000）超时即返回 `50008 TEMPORAL_UNAVAILABLE`——`docker exec -i agentvisor-temporal tctl --namespace agentvisor workflow list | head -20`。**恢复**：Temporal 恢复后核对执行态镜像——`SELECT id, orchestration_id, temporal_run_id, status, started_at FROM orchestration_executions WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND started_at > now() - interval '2 hours' LIMIT 20;`。**验证**：`run` 返回 **202** 且含 `{workflow_id, run_id, execution_id}`（恰好三项，C-129）；`orchestration_executions.node_states` 与 Temporal 真实状态一致（p95 延迟 < 3s）。

### 5.10 事件总线积压 / outbox 死信

**症状**：实时事件（`agent.online` / `alert.triggered` 等）延迟到达；`event_outbox` 中 `pending` / `failed` 持续增长；出现 `dead_lettered`。**判定**：

```sql
SELECT status, count(*) AS cnt, min(created_at) AS oldest, max(attempts) AS max_attempts
  FROM event_outbox WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' GROUP BY status;
SELECT id, event_type, aggregate_id, attempts, next_retry_at, last_error
  FROM event_outbox WHERE status IN ('failed','dead_lettered') ORDER BY attempts DESC LIMIT 20;
```

**止损**：**不删 `pending` 行**（业务写与 outbox 写同事务，删行会造成业务成功但事件丢失，A-25）；可暂停下游消费者以停止"取了就失败"的抖动；死信由人工处理。**根因排查**：`last_error` 给出失败原因；`attempts` 达 **10** 即置 `dead_lettered`（A-30）并产生一条 `system` 类型审计事件；重试退避为 `base=30s` × 2^(attempts-1)，封顶 1h（A-29）。**恢复**：修正下游问题后**人工触发重放**（A-31：死信不自动重放）；重放前确认下游按 `event_id` 幂等（A-26）。**验证**：`SELECT count(*) FROM event_outbox WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' AND status IN ('pending','failed','dead_lettered') AND created_at > now() - interval '24 hours';` 返回 0。

### 5.11 跨租户数据疑似泄露（安全事件）

**症状**：某租户看到了不属于它的数据；或审计中出现越权尝试；或指标查询返回了其他租户的标签值。**判定**：先查审计事件——跨租户命中必须写 `audit_events`（`action` ∈ `tenant_boundary.violation` / `authorization.denied`）。

```sql
SELECT created_at, actor_type, actor_id, action, resource_type, resource_id, detail, trace_id
  FROM audit_events WHERE action IN ('tenant_boundary.violation','authorization.denied')
   AND created_at > now() - interval '24 hours' ORDER BY created_at DESC LIMIT 50;
```

再用 RLS 断言验证隔离是否仍生效（`visor_app` 角色，非超级用户）：

```bash
psql -h "$PGHOST" -U visor_app -d agentvisor -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL app.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4';
SELECT count(*) AS visible_agents FROM agents;         -- 只应看到本租户
COMMIT;
SQL
```

**止损**：① **立即**收敛可疑项目——对受影响项目执行手段 3 / 4；② 若怀疑平台侧隔离失效，**立即**关闭跨租户维度的对外查询入口（停用 `PLATFORM_METRIC_QUERY_ENABLED` 需改平台配置并重启，属 P0 级动作）；③ 对疑似泄漏的智能体执行手段 5（吊销凭证），切断外部冒用通道。**根因排查**：对照 [多租户隔离](../../domain/tenancy-isolation.md) 的四道防线（L1 网关 / L2 应用层 / L3 RLS / L4 审计）逐层确认哪一层被绕过；重点检查应用连接是否误用超级用户或 `BYPASSRLS` 角色（残余风险 R-01）。**恢复**：确认隔离恢复后通知受影响租户与安全负责人；泄漏范围以审计事件与 `call_records.caller_id` 反查为准。**验证**：跨租户读断言返回 **0 行**（不是报错）；冒烟脚本 `docs/data/ddl-smoke-test.sql` 的 RLS-1 ~ RLS-9 全 PASS。

### 5.12 指标 / 日志 / 链路查询不可用（观测栈故障）

**症状**：告警不再产生；`GET .../metrics` / `.../logs` / `GET /v1/calls/{trace_id}` 超时或返回空。**判定**：区分"观测栈故障"与"平台真的没有数据"——先查平台自己的流水类数据（不依赖观测栈）。

```sql
SELECT count(*) AS calls_1h FROM call_records WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND call_kind <> 'debug' AND started_at > now() - interval '1 hour';
SELECT count(*) AS alerts_1h FROM alerts WHERE tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4'
   AND started_at > now() - interval '1 hour';
```

流水有数据而查询无结果 → **观测栈故障**；两者都无 → 平台数据面故障（转 §5.8 / §5.1）。**止损**：观测不可用期间**用 SQL 兜底做告警判定**（流水类是 30 天 SLO 的权威口径，SLI-R-01）；必要时用手段 7 关闭依赖采样类数据的告警规则，改由值班人工轮询 SQL——注意规则被禁用后已存在的 `firing` 实例**不会**自动 `resolved`（R-21），需人工 `ack`：`curl -sS -X POST "$BASE_URL/v1/alerts/alt_01HZY3K9MNPQRSTVWXYZ01234AB/ack" -H "Authorization: Bearer $USER_JWT" | jq '.data | {id, status, ack_by, ack_at}'`。**根因排查**：`PROMETHEUS_QUERY_URL` / `PROMETHEUS_REMOTE_WRITE_URL` 可达性、`PROMETHEUS_QUERY_MAX_RANGE_SEC=86400` 的跨度限制、`PLATFORM_METRIC_QUERY_ENABLED` 开关——`curl -sS -o /dev/null -w 'prometheus %{http_code}\n' "$PROMETHEUS_QUERY_URL/-/ready"`。**恢复**：观测栈恢复后用 SQL 回填告警判定，并把人工轮询期间的告警实例置 `resolved`。**验证**：9 条 SLI 查询语句逐条可执行（M5-10），且 `alerts` 在 5 条默认规则上重新有实例产生。

## 6. 升级与沟通

### 6.1 升级判据与路径

```mermaid
flowchart TD
  P3["P3"] -->|"超过 1 个工作日"| P2["P2"]
  P2 -->|"止损后 2 小时未恢复"| P1["P1"]
  P1 -->|"止损后 15 分钟未恢复"| P0["P0"]
  P0 -->|"30 分钟未恢复"| EXEC["上报平台负责人 / CTO"]
```

> **规则 IR-14**：**升级由时间驱动，不由情绪驱动。**P2 止损后 2 小时未恢复升 P1；P1 止损后 15 分钟未恢复升 P0；P0 止损后 30 分钟未恢复上报管理层。任何等级在**发现新的影响面**（如从单智能体扩散到多租户）时**立即**升级。
> **规则 IR-15**：**对外公告只描述"影响"与"进展"，不描述"原因"，直到根因确认。**未确认的原因不得写入公告；对外口径由 IC 确认、COMMS 发布。

### 6.2 时间节奏模板

| 阶段 | 首次更新                 | 后续节奏           | 结束                 |
| ---- | ------------------------ | ------------------ | -------------------- |
| P0   | 首次响应后 **≤ 15 分钟** | 每 **30 分钟**一次 | 恢复后立即发恢复公告 |
| P1   | 首次响应后 **≤ 1 小时**  | 每 **1 小时**一次  | 同上                 |
| P2   | —                        | 日报中说明         | 复盘会议说明         |

### 6.3 对外公告模板（状态页）

```
[2026-12-12T10:05:00Z] 状态：部分降级
影响范围：租户 X 的智能体调用成功率下降；异步任务受理延迟升高。
当前进展：已定位到智能体侧依赖超时，已切换流量至备用版本。
下一次更新：2026-12-12T10:35:00Z（或更早）
```

### 6.4 状态页措辞规范

| 禁止                       | 允许                                     |
| -------------------------- | ---------------------------------------- |
| "服务挂了"                 | "调用成功率下降至 97%，部分请求返回 503" |
| "数据库炸了"               | "部分请求返回错误，正在恢复"             |
| 承诺具体恢复时间（未确认） | "下一次更新 30 分钟内"                   |

> **规则 IR-16**：**状态页措辞必须与观测口径一致。**公告中的数字必须能在 `call_records` / `alerts` 中复现；口径含"排除 `call_kind='debug'`"。

## 7. 恢复与验证

> **规则 IR-17**：**"修好了"不等于"恢复了"。**必须逐项通过下列清单才能宣布恢复并关闭事故；任一项不通过即回到 §5 继续处置。

```mermaid
flowchart TD
  S["开始恢复验证"] --> F1{"1 功能：调用 200 且 code=0"}
  F1 -- "是" --> F2{"2 数据一致性：call_records 无缺口"}
  F2 -- "是" --> F3{"3 积压清空：tasks / event_outbox"}
  F3 -- "是" --> F4{"4 观测恢复：指标 / 日志 / 链路"}
  F4 -- "是" --> F5{"5 隔离复验：RLS 跨租户 0 行"}
  F5 -- "是" --> DONE["宣布恢复，关闭事故"]
  F5 -- "否" --> BACK["回到 §5 继续处置"]
  BACK --> S
```

### 7.1 恢复确认清单

| #   | 项               | 判据                                                                                      | 命令                                                                                                                   |
| --- | ---------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1   | **功能**         | 目标智能体核心能力返回 HTTP 200 且 `code=0`；流式序列完整；异步任务可受理                 | §5.1 验证命令                                                                                                          |
| 2   | **数据一致性**   | 请求数与落库数一致，无缺口（`call_records` 含 `version_id` / `hit_weight` / `tenant_id`） | `SELECT count(*) FROM call_records WHERE tenant_id = '...' AND started_at > now() - interval '1 hour';` 与网关计数比对 |
| 3   | **积压清空**     | `tasks` 无长期 `pending`/`running`；`event_outbox` 无 `pending`/`failed` 残留             | §5.5 / §5.10 验证 SQL                                                                                                  |
| 4   | **观测恢复**     | 9 条 SLI 查询逐条可执行；告警实例重新产生                                                 | §5.12 验证命令                                                                                                         |
| 5   | **租户隔离复验** | `visor_app` 角色跨租户读 **0 行**；冒烟脚本 RLS-1 ~ RLS-9 全 PASS                         | §5.11 验证命令                                                                                                         |

> **规则 IR-18**：清单第 2 项必须用**流水类 SQL** 判定（`call_records`），不得用 Prometheus 近似值代替（SLI-R-01）。第 5 项必须在 `visor_app` 角色下执行，用超级用户验证等于没验证（残余风险 R-01）。

## 8. 复盘

> **规则 IR-19**：**无责原则（blameless）**。复盘讨论的是**系统与流程**，不是个人。允许记录"某位同学执行了某动作"，不允许出现"因为某人粗心所以……"式的归因表述。人的失误是**系统设计缺陷的症状**。

### 8.1 Postmortem 模板

```markdown
# 事故复盘 <事故编号> <标题>

- 分级：P0 / P1 / P2 / P3
- 影响面：受影响租户 / 项目 / 智能体数量；持续时间（开始 ~ 恢复）
- 错误预算影响：错误率从 X 升至 Y，预算消耗从 A% 升至 B%（SLI-R-05）
- 时间线：T0 发现 → T1 定级 → T2 首次止损 → T3 恢复 → T4 复盘（逐条带 UTC 时刻）
- 决策记录：每次止损手段的选择、依据、预期生效时间、实际生效时间
- 根因：技术根因 + 流程根因（各一）；做得好的 / 做得不好的各 2~3 条
- 行动项：见 §8.3
```

### 8.2 五个为什么的用法

五个为什么用于**根因**追问，**不用于追责**。示例：① 为什么调用大面积失败？→ 平台返回 `50003 DEPENDENCY_TIMEOUT`；② 为什么依赖超时？→ 连接池被占满；③ 为什么连接池被占满？→ 慢查询持有连接 30 分钟以上；④ 为什么慢查询没有超时保护？→ 仓储层没设 statement timeout；⑤ 为什么没设？→ 数据访问层规范缺这条要求。**终点必须落在"可改的系统要素"上**（规范、告警、接口、配置、演练）；落在"人的疏忽"上的追问说明还没找到真根因。

### 8.3 行动项分级与跟踪时限

| 级别     | 定义                                   | 跟踪时限  | 验收方式                  |
| -------- | -------------------------------------- | --------- | ------------------------- |
| **A 级** | 止血类：本次事故中若再次发生可直接止损 | **7 天**  | 演练脚本跑通              |
| **B 级** | 预防类：告警缺失、监控盲区、隔离缺口   | **30 天** | 新告警规则 / 新检查项落地 |
| **C 级** | 流程类：手册、值班、评审流程           | **90 天** | 文档更新 + 团队评审记录   |

> **规则 IR-20**：**行动项必须有编号、负责人、截止日期和验收方式**，缺任一项视为未立项，统一登记在 `platform_settings` 的 `action_items` 键下；到期未关闭的项在周会上强制回顾。
> **规则 IR-21**：**时间线必须用真实时刻，不写"大概"**。Scribe 记录的时刻与 `audit_events.created_at`、告警实例 `started_at` / `resolved_at` 对齐。

## 9. 演练

> **规则 IR-22**：**演练按季度执行，每次必须计时。**演练环境可用预发环境，但**跨租户隔离恢复演练**必须在预发环境用两个真实租户的数据副本执行。

| 演练                   | 目标时限     | 计时起点 → 终点                                                                                       | 关联硬指标 |
| ---------------------- | ------------ | ----------------------------------------------------------------------------------------------------- | ---------- |
| **凭证吊销演练**       | **≤ 5 分钟** | `revokeCredential` 调用 → 旧 key 完全不可用（`40008 AGENT_KEY_INVALID`，HTTP 401 + `reason=revoked`） | **M5-9**   |
| **灰度回滚演练**       | **≤ 5 分钟** | 决定回滚 → 新版本 `weight=0` 且旧版本承接 100% 流量                                                   | **M5-6**   |
| **跨租户隔离恢复演练** | ≤ 60 分钟    | 备份恢复完成 → RLS 断言全部通过（RLS-1 ~ RLS-9）                                                      | M5-1       |
| **数据库故障切换演练** | ≤ 30 分钟    | 故障注入 → 新主库接管且写入恢复                                                                       | M5-7       |

### 9.1 演练执行步骤

准备（预发构造场景：测试智能体 / 测试凭证 / 两个租户的数据副本）→ Scribe 记录计时开始 UTC 时刻 → 按本手册对应小节的止损命令执行 → Scribe 记录计时结束时刻并计算耗时 → **耗时达标且验证项全部通过**才算成功 → 演练报告归档，失败项转为 A 级行动项（7 天）。

```bash
export T0=$(date -u +%s)
curl -sS -X DELETE "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/credentials/$CRED_ID" \
  -H "Authorization: Bearer $USER_JWT" -o /dev/null -w 'revoke HTTP %{http_code}\n'
curl -sS -o /dev/null -w 'old-key HTTP %{http_code}（期望 401）\n' -X POST "$BASE_URL/v1/agents/$AGENT_ID/heartbeat" \
  -H "X-Agent-Key: $AGENT_KEY" -H "Content-Type: application/json" \
  -d '{"instance_id":"inst_H928SGC2STR8RFAP12WRYDNJ7M","status":"healthy","timestamp":"2026-12-12T00:00:00Z"}'
export T1=$(date -u +%s); echo "吊销生效耗时 $((T1 - T0)) 秒（目标 ≤ 300 秒，M5-9）"
```

**灰度回滚计时演练**（M5-6，计时口径：**决定回滚 → 新版本 `weight=0` 且旧版本承接 100% 流量**）：

```bash
# 灰度回滚计时演练（M5-6）
export T0=$(date -u +%s)

# 1) 新版本权重归零（必须走 updateDeployment 端点：写审计、校验 ETag）
curl -sS -X PATCH "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/deployments/$NEW_DEPLOYMENT_ID" \
  -H "Authorization: Bearer $USER_JWT" -H "Content-Type: application/json" \
  -d '{"weight": 0}' -w '\nweight=0 HTTP %{http_code}\n'

# 2) 停用故障部署（**部署**粒度，不是智能体粒度；幂等，可重跑）
curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/deployments/$NEW_DEPLOYMENT_ID/disable" \
  -H "Authorization: Bearer $USER_JWT" -H "Content-Type: application/json" \
  -w '\ndisable HTTP %{http_code}\n'

export T1=$(date -u +%s); echo "回滚执行耗时 $((T1 - T0)) 秒（目标 ≤ 300 秒，M5-6）"

# 3) 验证旧版本承接 100%：连打 N 次调用，逐条查命中的 deployment_id
for i in $(seq 1 20); do
  curl -sS -X POST "$BASE_URL/v1/projects/$PROJECT_ID/agents/$AGENT_ID/invoke" \
    -H "Authorization: Bearer $USER_JWT" -H "Content-Type: application/json" \
    -H "Idempotency-Key: drill-rollback-$i-$(date -u +%s%N)" \
    -d '{"capability":"review_contract","input":{}}' -o /dev/null
done
# 按 deployment_id 统计命中：旧部署应为 100%
```

```sql
SELECT deployment_id, count(*) AS hits
  FROM call_records
 WHERE project_id = '$PROJECT_ID'
   AND started_at >= now() - interval '5 minutes'
 GROUP BY deployment_id
 ORDER BY hits DESC;
```

> **回滚的粒度是「部署」**：路由单元是 `agent_deployments`，
> 同一智能体下可能同时存在新旧两个部署；停用**某一个部署**才不会连带停掉别的版本。
> 停用整个智能体在灰度收敛时不可接受。
> 端点定义见 [发布与灰度 §7.2](./../../engineering/release-rollout.md)。

> **自动化版本**：上面这套计时与验证已被固化为实栈自检
> `apps/api/test/live/rollout.live-check.ts`（TC-ROLLOUT-LIVE-4 ~ TC-ROLLOUT-LIVE-6，
> 门禁 L-21），每次发布前跑一次即可，无需人工计时。
> 该自检同时覆盖跨租户改权重被拒（403 / `40001`）。

> **规则 IR-23**：演练**不得**使用生产凭证。演练中产生的吊销、禁用、权重变更必须全部回滚，并留下审计事件。

### 9.2 实测计时记录（2026-12-31，L-21 演练）

| 演练             | 计时口径                                    | 实测耗时    | 目标    | 结论 |
| ---------------- | ------------------------------------------- | ----------- | ------- | ---- |
| **灰度回滚**     | 宣布回滚 → 新版本 `weight=0` → 流量回旧版本 | **527 ms**  | ≤ 300 s | 达标 |
| **应急吊销**     | `revokeCredential` 调用 → 旧 key 完全不可用 | **1463 ms** | ≤ 300 s | 达标 |
| **灰度分流偏差** | 10000 次选路命中灰度版的分布偏差            | **0.420%**  | ≤ ±2%   | 达标 |

> **口径边界（不粉饰）**：上表覆盖的是**平台侧的第 4 步**（命令执行 → 生效验证），
> **不含**人工的前 1 ~ 3 步（发现异常 → 决策 → 集结）。完整事故处置的端到端耗时
> 还包含值班响应时间，**不能**用 527 ms 反推。
>
> **另一个边界**：演练在**本地档**自起的 PostgreSQL 16 容器上跑，真实选路内核、
> 真实 HTTP 表面、真实 argon2id 校验都在，但**没有**生产规格的流量与并发。
> 正式结论仍须在**预发**复跑并归档（见 [发布与灰度 §7.4.2](../release-rollout.md)）。

## 10. 与其它文档的衔接

| 场景                                                        | 去哪份文档                                                                                                                   |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 单点症状排障（注册被拒 / 心跳不上 / 灰度不生效 / 告警误报） | [故障排查手册](./troubleshooting.md) —— 本文不重复其症状索引                                                                 |
| 智能体下线与版本退役                                        | [生命周期与漂移收敛](../../domain/lifecycle-and-drift.md) §5、§7；LF-09：**仍被 `enabled` 部署引用的版本不自动转 `retired`** |
| 凭证轮换双活窗口与吊销细节                                  | [密钥管理](../secrets-management.md) §5（应急吊销）、§6（双活窗口 = 2 × `heartbeat_interval_sec`）                           |
| 错误预算与熔断                                              | [SLO 与可观测性](../observability-slo.md) §3、§4（BR-01 ~ BR-07）                                                            |
| 告警规则与实例语义                                          | [告警规则与告警实例](../../platform/alert-rules.md) —— `alr_` 规则 / `alt_` 实例、去抖 N=2 / M=3、评估周期 60s               |
| 跨租户处置与恢复演练                                        | [多租户隔离](../../domain/tenancy-isolation.md) §6、§7                                                                       |
| 安全事件判定                                                | [威胁模型](../../security/threat-model.md) §3（STRIDE）、§6（残余风险）                                                      |

> **规则 IR-24**：**期望态的终态**由 [生命周期与漂移收敛](../../domain/lifecycle-and-drift.md) §5 规定（`deleted`），**观测态**由 Health Evaluator 裁决。事故处置中"把智能体下线"是**期望态**动作（`disable` / `offline`），"智能体实际离线"是**观测态**事实——两者在事故记录里必须分开写。

## 11. 规则汇总表

| 编号      | 规则                                                           | 所在章节   |
| --------- | -------------------------------------------------------------- | ---------- |
| **IR-01** | 先分级再排查；分不清时取更高等级                               | §0         |
| **IR-02** | 判定基准是观测态与期望态的偏离，不是单条错误码                 | §0         |
| **IR-03** | 每条写操作必须留痕；绕过平台的写按 DR-5 处理                   | §0         |
| **IR-04** | 分级只看影响面；进行中只允许升级不允许降级                     | §1         |
| **IR-05** | P0/P1 必须双人操作；破坏性止损需 IC 确认                       | §2         |
| **IR-06** | P0/P1 四角色全部到位；Scribe 不得兼任                          | §2         |
| **IR-07** | 代理规则与 30 分钟补位；P0 IC 缺位 15 分钟由平台负责人代行     | §2         |
| **IR-08** | 六步不可跳步，但可并行                                         | §3         |
| **IR-09** | 第一条证据必须是 `trace_id` 或 `alt_` 实例 ID                  | §3         |
| **IR-10** | 止损按影响面从小到大选择                                       | §4         |
| **IR-11** | 灰度回滚 ≤ 5 分钟（M5-6），先改权重再停部署                    | §4         |
| **IR-12** | 应急吊销 ≤ 5 分钟（M5-9），不走双活窗口                        | §4         |
| **IR-13** | 破坏性止损执行后 5 分钟内必须验证生效                          | §4         |
| **IR-14** | 升级由时间驱动，不由情绪驱动；影响面扩大立即升级               | §6         |
| **IR-15** | 对外只说影响与进展，未确认的原因不发布                         | §6         |
| **IR-16** | 公告数字必须与观测口径一致（含排除 `debug`）                   | §6         |
| **IR-17** | 恢复必须逐项通过五项验证清单                                   | §7         |
| **IR-18** | 数据一致性用流水类 SQL；隔离复验用 `visor_app` 角色            | §7         |
| **IR-19** | 无责原则；根因必须落在可改的系统要素上                         | §8         |
| **IR-20** | 行动项必须有编号、负责人、截止日期与验收方式                   | §8         |
| **IR-21** | 时间线用真实时刻，与审计与告警实例对齐                         | §8         |
| **IR-22** | 演练按季度执行并计时，四项演练的目标时限明确                   | §9         |
| **IR-23** | 演练不得使用生产凭证，事后全部回滚                             | §9         |
| **IR-24** | 期望态与观测态在事故记录中必须分开写                           | §10        |
| **IR-25** | 错误码必须引用码表真实存在的 `code` 与 `const`，HTTP 一致      | §5         |
| **IR-26** | 平台内部错误与依赖错误按 `biz_code` 段位区分处置路径           | §5.1       |
| **IR-27** | 观测态以 Health Evaluator 裁决为准，禁止手工改 `health_status` | §5.2       |
| **IR-28** | 成功率 / 错误率 / 灰度统计必须排除 `call_kind='debug'`         | §5.3、§5.6 |
| **IR-29** | 异步任务堆积与 24h 超时是两类问题，处置路径不同                | §5.5       |
| **IR-30** | 跨租户疑似泄露一律按 P0 起评，先隔离后取证                     | §5.11      |

## 12. 自检清单

- [ ] 每个事故在处置前都有**明确分级结论**，分不清时取了更高等级（IR-01、IR-04）
- [ ] P0/P1 有 IC / OPS / COMMS / Scribe 四角色与代理安排（IR-06、IR-07）
- [ ] 时间线由 Scribe 记录真实 UTC 时刻，与 `audit_events` / `alerts` 对齐（IR-21）
- [ ] 止损手段按影响面从小到大选择，破坏性手段经 IC 确认（IR-05、IR-10）
- [ ] 灰度回滚演练计时 **≤ 5 分钟**（M5-6），凭证吊销演练计时 **≤ 5 分钟**（M5-9）（IR-11、IR-12、IR-22）
- [ ] 灰度回滚与凭证吊销演练的**计时记录已归档**（`apps/api/test/live/rollout.live-check.ts` 的实栈自检输出，随发布单编号留档）
- [ ] 恢复前五项验证全部通过，数据一致性用流水类 SQL 判定（IR-17、IR-18）
- [ ] 跨租户隔离复验在 `visor_app` 角色下执行并得到 0 行（IR-18、IR-30）
- [ ] 所有引用的错误码存在于 `docs/contracts/error-codes.yaml`，`code` 与 `const` 一一对应（IR-25）
- [ ] 所有 API 路径与 `docs/contracts/openapi.yaml` 一致，所有 SQL 表名与 `docs/data/database-ddl.sql` 一致
- [ ] 行动项有编号、负责人、截止日期与验收方式（IR-20）；复盘符合无责原则（IR-19）

## 13. 相关文档

- [故障排查手册](./troubleshooting.md) —— 日常排障的按症状索引（本文的上游分流点）
- [SLO 与可观测性规范](../observability-slo.md) —— SLI / SLO / 错误预算 / BR-01 ~ BR-07
- [告警规则与告警实例](../../platform/alert-rules.md) —— `alr_` 规则 / `alt_` 实例 / 去抖与恢复
- [密钥管理](../secrets-management.md) —— 轮换双活窗口与应急吊销 SOP
- [多租户隔离](../../domain/tenancy-isolation.md) —— RLS、越权审计与恢复演练
- [生命周期与漂移收敛](../../domain/lifecycle-and-drift.md) —— 下线流程与漂移分类
- [心跳与健康裁决契约](../../contracts/health-heartbeat.md) —— 证据模型与裁决算法
- [威胁模型](../../security/threat-model.md) —— STRIDE 与残余风险；[里程碑](../../roadmap/milestones.md) —— M5-6 / M5-9 / M5-10 硬指标
- [错误码真源](../../contracts/error-codes.yaml) —— `code → HTTP` 映射（是函数）
- [平台 API 契约](../../contracts/openapi.yaml) —— 全部止损接口的路径与参数
- [数据库 DDL](../../data/database-ddl.sql) —— 本手册全部 SQL 的表与列定义
