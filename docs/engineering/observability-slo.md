# SLO 与可观测性规范

> AgentVisor 平台的 SLI/SLO 定义、错误预算模型与告警口径落地文档。

**真源状态**：本文档是**SLI 定义、SLO 目标值、错误预算消耗模型、告警规则名与平台能力名的映射**的唯一真源；指标名与标签闭集解释 [观测性规范](../platform/observability.md) 的真源，能力名的 PromQL 语义解释 [告警规则与实例](../platform/alert-rules.md) 的真源。

## 相关

- [观测性规范](../platform/observability.md) —— 平台指标目录（8 个指标）、标签闭集、保留期、基数治理的唯一真源
- [告警规则与实例](../platform/alert-rules.md) —— 7 个平台能力名的 PromQL 语义、去抖与恢复策略
- [里程碑](../roadmap/milestones.md) —— M3-3 / M3-4 / M3-8 / M5-10 的硬指标来源
- [数据库 DDL](../data/database-ddl.sql) —— `call_records` / `tasks` / `agent_health_evidence` / `agent_deployments` 列名真源
- [错误码真源](../contracts/error-codes.yaml) —— `10006` / `40007` / `50002`~`50009` 等码语义
- [配置与环境变量清单](../operations/config-env.md) —— `PROMETHEUS_*` / `PLATFORM_METRIC_QUERY_ENABLED` 等变量真源
- [冲突裁决台账](../conflict-ledger.md) —— C-12 / C-21 / C-22 / C-29 / C-30 / C-56 / C-57 / C-60
- [容量测试](./capacity-testing.md) —— 压测场景与性能基线（本文档 SLI 的实测来源）

---

## 1. 口径总则

### 1.1 两类数据源，互不混用（O-02）

| 类别       | 载体                                                          | 语义               | 保留期                                                   | 本文档用途                |
| ---------- | ------------------------------------------------------------- | ------------------ | -------------------------------------------------------- | ------------------------- |
| **采样类** | Prometheus（remote-write 直连）/ Loki / Temporal              | 近似值，可采样丢失 | `retention.default` 的 `logs_days=14` / `traces_days=14` | 近实时（≤ 24h）观察与告警 |
| **流水类** | PostgreSQL `call_records` / `tasks` / `agent_health_evidence` | 业务事实，事务保证 | `call_records_days=30` / `tasks_days=7`                  | 30 天窗口的 SLO 权威口径  |

**规则 SLI-R-01**：**30 天滚动窗口的 SLO 判定一律以流水类 SQL 为准**。采样类 PromQL 只用于近实时观察与告警，原因是 `PROMETHEUS_QUERY_MAX_RANGE_SEC=86400`（单次查询最大跨度 24h），30 天窗口无法用单条 PromQL 表达。

**规则 SLI-R-02**：所有查询必须带 `tenant_id` 过滤。对外查询一律经平台 `metric_query` 服务，租户过滤由服务端强制注入（C-30、O-23），Prometheus 查询端点**不直接暴露**给租户。

**规则 SLI-R-03**：`call_kind='debug'` 的记录**必须**从错误率与时延分位数中排除（C-60 / O-21 / O-30）。`debug` 仍写 `call_records`（可追溯），但 `error_rate` / `p99_latency_ms` / `qps` 的聚合中一律 `call_kind!="debug"`。

**规则 SLI-R-04**：本文档中所有 SQL 均使用**占位 ID 字面量**（如 `'tn_00000000000000000000000000'`），实际执行时替换为真实 ID；所有 PromQL 中的 `$tenant_id` / `$project_id` / `$agent_id` 由告警引擎在执行前注入（alert-rules R-09）。

---

## 2. SLI 定义（9 条）

### 2.1 SLI 总表

| 编号   | 名称                       | 公式                                                          | 数据源（类别）                                                                | 统计窗口                        | 目标值                                                          |
| ------ | -------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------- |
| SLI-01 | 可用性（成功率）           | `count(result='success') / count(*)`                          | 流水类 `call_records`（镜像：采样类 `agent_call_total`）                      | 30 天滚动                       | **≥ 99.9%**（M3-3）                                             |
| SLI-02 | p99 时延                   | `percentile_cont(0.99)(duration_ms)`                          | 流水类 `call_records`（镜像：采样类 `agent_call_duration_ms`）                | 30 天滚动                       | **< 1000ms**（M3-4）                                            |
| SLI-03 | 错误率（按 `result` 归类） | `count(result<>'success') / count(*)`，并按 `result` 拆解     | 流水类 `call_records`（镜像：采样类 `agent_errors_total`）                    | 30 天滚动                       | **< 0.1%**（与 SLI-01 同源）                                    |
| SLI-04 | 心跳丢失率 / 离线时长      | `丢失实例数 / 实例数`；离线时长 = `now() - last_heartbeat_at` | 流水类 `agent_instances` + `agent_deployments`（镜像：采样类 `agent_online`） | 1 小时 / 持续                   | 丢失率 **< 0.1%**；离线时长告警阈值 **300s**（`agent_offline`） |
| SLI-05 | 任务失败率                 | `count(status IN ('failed','timeout','canceled')) / count(*)` | 流水类 `tasks`（镜像：采样类 `task_total`）                                   | 7 天（流水类）/ 30 天（采样类） | **< 2%**（建议值）                                              |
| SLI-06 | 灰度命中分布偏差           | `\|实际命中占比 - 配置 weight 占比\|`                         | 流水类 `call_records.hit_weight` + `agent_deployments.weight`                 | 1 小时，样本 ≥ 10000            | **≤ ±2%**（M2-3）                                               |
| SLI-07 | 平台依赖可用性             | `1 - count(biz_code IN 5xxxx) / count(*)`                     | 流水类 `call_records.biz_code`                                                | 30 天滚动                       | **≥ 99.9%**（与 SLI-01 同源）                                   |
| SLI-08 | 注册链路时延               | `percentile_cont(0.99)(首次健康证据时刻 - 部署创建时刻)`      | 流水类 `agent_health_evidence` + `agent_deployments`                          | 30 天滚动                       | **< 300ms**（M1-1）                                             |
| SLI-09 | 告警链路时延               | `percentile_cont(0.99)(通知发出时刻 - 告警起始时刻)`          | 流水类 `alerts.notify_state`                                                  | 30 天滚动                       | **< 60s**（M3-6 的**触发后链路时延**，C-148）                   |

> `duration_ms`、`hit_weight`、`biz_code`、`http_status` 等列定义见 [DDL](../data/database-ddl.sql) 的 `call_records`。

### 2.2 SLI-01 可用性

采样类（近实时，≤ 24h）：

```promql
sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug",result="success"}[1h]))
/
sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[1h]))
```

流水类（30 天权威口径）：

```sql
SELECT
    count(*) FILTER (WHERE result = 'success')::numeric / NULLIF(count(*), 0) AS availability
FROM call_records
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND call_kind <> 'debug'
  AND started_at >= now() - interval '30 days';
```

### 2.3 SLI-02 p99 时延

采样类：

```promql
histogram_quantile(0.99,
  sum by (le) (rate(agent_call_duration_ms_bucket{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[1h]))
)
```

流水类：

```sql
SELECT
    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_latency_ms
FROM call_records
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND call_kind <> 'debug'
  AND duration_ms IS NOT NULL
  AND started_at >= now() - interval '30 days';
```

> `agent_call_duration_ms` 为直方图，Prometheus 侧桶名为 `agent_call_duration_ms_bucket`（与 alert-rules §4 一致）。

### 2.4 SLI-03 错误率（按 `result` 归类）

`call_records.result` 的取值域为 `success` / `biz_error` / `timeout` / `rejected` / `adapter_error` / `platform_error`（DDL CHECK 约束）。

```sql
SELECT
    result,
    count(*) AS calls,
    round(100.0 * count(*) / sum(count(*)) OVER (), 4) AS pct,
    count(*) FILTER (WHERE biz_code IS NOT NULL) AS with_biz_code
FROM call_records
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND call_kind <> 'debug'
  AND started_at >= now() - interval '30 days'
GROUP BY result
ORDER BY calls DESC;
```

错误率总览（同一口径的第二个查询）：

```sql
SELECT
    1 - count(*) FILTER (WHERE result = 'success')::numeric / NULLIF(count(*), 0) AS error_rate
FROM call_records
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND call_kind <> 'debug'
  AND started_at >= now() - interval '30 days';
```

按 HTTP 状态归类（传输层失败与业务失败分离）：

```sql
SELECT http_status, result, count(*) AS calls
FROM call_records
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND call_kind <> 'debug'
  AND started_at >= now() - interval '30 days'
GROUP BY http_status, result
ORDER BY calls DESC;
```

采样类镜像：

```promql
sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[1h]))
/
sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[1h]))
```

### 2.5 SLI-04 心跳丢失率 / 离线时长

采样类（在线标志，`agent_online` 为 1/0 gauge）：

```promql
1 - avg(agent_online{tenant_id="$tenant_id",project_id="$project_id"})
```

离线时长（与 alert-rules §4 `offline_duration_sec` 语义一致）：

```promql
(time() - timestamp(agent_online{tenant_id="$tenant_id",project_id="$project_id"}))
unless on(agent_id) (agent_online{tenant_id="$tenant_id",project_id="$project_id"} == 1)
```

流水类（丢失率；5 分钟判定阈值与 `agent_offline` 的 `window_sec=300` 对齐）：

```sql
SELECT
    count(*) FILTER (
        WHERE i.last_heartbeat_at IS NULL
           OR i.last_heartbeat_at < now() - interval '5 minutes'
    )::numeric / NULLIF(count(*), 0) AS heartbeat_lost_ratio,
    count(*) AS instance_total
FROM agent_instances i
JOIN agent_deployments d ON d.id = i.deployment_id
WHERE i.tenant_id = 'tn_00000000000000000000000000'
  AND d.project_id = 'prj_00000000000000000000000000'
  AND d.status = 'enabled';
```

流水类（离线时长明细）：

```sql
SELECT
    i.id AS instance_id,
    i.health_status,
    i.last_heartbeat_at,
    EXTRACT(EPOCH FROM (now() - i.last_heartbeat_at))::int AS offline_duration_sec
FROM agent_instances i
JOIN agent_deployments d ON d.id = i.deployment_id
WHERE i.tenant_id = 'tn_00000000000000000000000000'
  AND d.project_id = 'prj_00000000000000000000000000'
  AND d.status = 'enabled'
  AND i.last_heartbeat_at IS NOT NULL
  AND i.last_heartbeat_at < now() - interval '5 minutes'
ORDER BY offline_duration_sec DESC;
```

### 2.6 SLI-05 任务失败率

采样类：

```promql
sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",status=~"failed|timeout|canceled"}[1h]))
/
sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id"}[1h]))
```

流水类（受 `retention.default.tasks_days=7` 限制，可用窗口 ≤ 7 天）：

```sql
SELECT
    count(*) FILTER (WHERE status IN ('failed', 'timeout', 'canceled'))::numeric
        / NULLIF(count(*), 0) AS task_fail_rate
FROM tasks
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND created_at >= now() - interval '7 days';
```

> **口径提示**：`tasks` 表不区分 `call_kind`（DDL 中无该列），异步任务天然全部计入 SLA，无需排除 `debug`。

### 2.7 SLI-06 灰度命中分布偏差

配置权重来自 `agent_deployments.weight`（C-21：同 `(project_id, environment_id, agent_id)` 下 `status='enabled'` 的部署按 `weight` 归一化加权随机），实际命中记录在 `call_records.hit_weight` 与 `call_records.version_id`。

```sql
WITH hit AS (
    SELECT version_id, count(*)::numeric AS c
    FROM call_records
    WHERE tenant_id = 'tn_00000000000000000000000000'
      AND project_id = 'prj_00000000000000000000000000'
      AND deployment_id IN ('dep_00000000000000000000000000')
      AND call_kind <> 'debug'
      AND started_at >= now() - interval '1 hour'
    GROUP BY version_id
),
cfg AS (
    SELECT version_id, weight::numeric AS w
    FROM agent_deployments
    WHERE tenant_id = 'tn_00000000000000000000000000'
      AND project_id = 'prj_00000000000000000000000000'
      AND id IN ('dep_00000000000000000000000000')
      AND status = 'enabled'
)
SELECT
    cfg.version_id,
    cfg.w AS configured_weight,
    round(100.0 * hit.c / sum(hit.c) OVER (), 2) AS actual_pct,
    round(100.0 * hit.c / sum(hit.c) OVER () - cfg.w, 2) AS deviation_pct
FROM cfg
JOIN hit USING (version_id)
ORDER BY cfg.w DESC;
```

判定：`|deviation_pct| ≤ 2`（M2-3），且样本量 `sum(hit.c) ≥ 10000`。

### 2.8 SLI-07 平台依赖可用性

平台依赖与其错误码的对应关系（错误码真源见 [error-codes.yaml](../contracts/error-codes.yaml)）：

| 依赖                           | 环境变量           | 相关错误码                                                  |
| ------------------------------ | ------------------ | ----------------------------------------------------------- |
| PostgreSQL 16                  | `DATABASE_URL`     | `50004 DB_ERROR`                                            |
| Redis（限流 / 缓存）           | `REDIS_URL`        | `50002 DEPENDENCY_UNAVAILABLE` / `50003 DEPENDENCY_TIMEOUT` |
| 消息队列（MQ，服务间事件总线） | 由部署清单注入     | `50005 MQ_UNAVAILABLE`                                      |
| Temporal（编排引擎，ADR-0004） | `TEMPORAL_ADDRESS` | `50008 TEMPORAL_UNAVAILABLE`                                |
| KMS / Vault（信封加密）        | `KMS_VAULT_ADDR`   | `50007 SECRET_UNAVAILABLE`                                  |
| 对象存储（大结果外置）         | `S3_ENDPOINT`      | `50009 STORAGE_ERROR`                                       |

聚合口径（依赖故障导致的失败占全部调用的比例）：

```sql
SELECT
    count(*) FILTER (
        WHERE biz_code IN (50002, 50003, 50004, 50005, 50007, 50008, 50009)
    )::numeric / NULLIF(count(*), 0) AS dependency_error_ratio
FROM call_records
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND call_kind <> 'debug'
  AND started_at >= now() - interval '30 days';
```

按依赖码拆解（用于定位是哪一个依赖在拖后腿）：

```sql
SELECT
    biz_code,
    count(*) AS calls,
    round(100.0 * count(*) / sum(count(*)) OVER (), 2) AS pct
FROM call_records
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND result = 'platform_error'
  AND biz_code BETWEEN 50000 AND 50099
  AND started_at >= now() - interval '30 days'
GROUP BY biz_code
ORDER BY calls DESC;
```

### 2.9 SLI-08 注册链路时延

注册链路的**权威压测口径**见 M1-1（预发连续 1000 次注册压测的 p99 端到端时延）。流水类长期趋势口径用"部署创建 → 首次健康证据"：

```sql
SELECT
    percentile_cont(0.99) WITHIN GROUP (ORDER BY register_to_ready_ms) AS p99_register_ms
FROM (
    SELECT
        EXTRACT(EPOCH FROM (e.observed_at - d.created_at)) * 1000 AS register_to_ready_ms
    FROM agent_health_evidence e
    JOIN agent_deployments d ON d.id = e.deployment_id
    WHERE e.tenant_id = 'tn_00000000000000000000000000'
      AND e.source = 'probe'
      AND e.observed_status = 'healthy'
      AND d.project_id = 'prj_00000000000000000000000000'
      AND e.observed_at >= now() - interval '30 days'
      AND e.observed_at = (
          SELECT min(e2.observed_at)
          FROM agent_health_evidence e2
          WHERE e2.instance_id = e.instance_id
            AND e2.source = 'probe'
            AND e2.observed_status = 'healthy'
      )
) t;
```

Manifest 校验自身耗时（M1-2，p99 < 50ms）由注册服务的直方图打点承载，不在平台指标目录内，随压测报告单独记录。

#### 2.9.1 首次实测值（2026-12-17，本地档）

由 `apps/api/test/live/capacity.live-check.ts` 实测（真实 PostgreSQL 16 + 真实构建产物 + Docker 内 k6），
完整报告见 `capacity/results/report.md`。

| 口径                                   | 样本 | p50      | p95      | p99          | 错误率 | 目标                   | 判定               |
| -------------------------------------- | ---- | -------- | -------- | ------------ | ------ | ---------------------- | ------------------ |
| **注册链路端到端**（SLI-08 / SLO-REG） | 801  | 293 ms   | 401 ms   | **576 ms**   | 0      | p99 < 300 ms           | **超标（本地档）** |
| **Manifest 校验（进程内）**（M1-2）    | 2000 | 0.008 ms | 0.011 ms | **0.031 ms** | 0      | p99 < 50 ms            | **达标**           |
| 智能体目录读（列表）                   | 2506 | 20 ms    | 31 ms    | 39 ms        | 0      | p99 < 100 ms（建议值） | 达标               |
| 智能体目录读（详情）                   | 2506 | 17 ms    | 25 ms    | 32 ms        | 0      | p99 < 100 ms（建议值） | 达标               |

> **数字会漂**：同一台机器的多次运行之间 p99 波动可达 **±20%**（argon2id 是纯 CPU 负载）。
> 表里记录的是**最后一次运行**的数字；结论依赖的是"瓶颈在 argon2id"的**归因**，不是某一个具体数字。

**注册链路超标的口径拆解（不计入 SLO-REG 的达标结论）**：

| 成分                              | 实测                                 | 是否属于 SLO-REG 口径                            |
| --------------------------------- | ------------------------------------ | ------------------------------------------------ |
| **Agent Key 哈希（argon2id）**    | 单次 135 ms；10 并发 550 ms          | **属于**——注册一次签发一枚密钥，是链路的必经步骤 |
| 同一批（`UV_THREADPOOL_SIZE=16`） | 271 ms（-51%）                       | **属于**——纯 CPU 排队，不是逻辑耗时              |
| Manifest 校验                     | 0.031 ms                             | 属于（但**不是**瓶颈）                           |
| 落库 + 健康探测 + 响应签发        | 数十 ms 量级（由端到端减去哈希估得） | 属于                                             |

**结论与后续**：

1. SLO-REG（p99 < 300 ms）**在本地档未达标**（576 ms）。
   瓶颈已定位到 **argon2id 的 CPU 成本**（`m=64MiB, t=3, p=1`）+ **libuv 线程池默认只有 4 线程**。
2. **动作项 A（配置）**：生产与预发部署把 `UV_THREADPOOL_SIZE` 调到 **≥ 16**（与 CPU 核数匹配），
   并登记进 [配置清单](../operations/config-env.md) §0.4（规则 **CF-17**）。
   本地实测该调整可把 10 并发哈希的墙钟从 550 ms 降到 271 ms。
3. **动作项 B（验收）**：SLO-REG 的**验收仍在预发档做**——
   [里程碑](../roadmap/milestones.md) 写的是"预发环境连续 1000 次注册压测"，
   本地档数字只作为**基线锚点与瓶颈定位**，不作为验收结论。
4. **动作项 C（观测）**：Agent Key 哈希的 CPU 时间要单独打点
   （建议指标名 `visor_credential_hash_duration`，labels 只带 `direction`，**不带任何密钥材料**——
   见 [数据保留与脱敏](../security/data-retention-and-masking.md) 与 ES-61），
   否则 SLO-REG 再超标时仍要靠人工拆解。

> 本地档数字**不得**直接引用为 SLO 达标结论（本地档的验收环境是 `staging`，
> 且 argon2 参数与机器核数都不同于生产）。SLI 观测值仍以线上 Prometheus 数据为准。

### 2.10 SLI-09 告警链路时延

`alerts.notify_state` 结构由 alert-rules R-14 / R-33 固定为 `{"<channel>": {"state": ..., "sent_at": ...}}`。

```sql
SELECT
    percentile_cont(0.99) WITHIN GROUP (
        ORDER BY EXTRACT(EPOCH FROM ((notify_state -> 'console' ->> 'sent_at')::timestamptz - started_at))
    ) AS p99_alert_chain_sec
FROM alerts
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND started_at >= now() - interval '30 days';
```

> **口径对齐（C-148）**：M3-6 的时延判据被拆成**两段**——**端到端发现时延**
> （指标越限 → 实例落库，判据 `≤ N × 周期`，是去抖参数决定的**结构界**）与
> **触发后链路时延**（引擎决策 → 实例落库 + 通知发出，判据 **< 60s**）。
> 本 SLI 量的是**触发后**那一段：`alerts.started_at` 是**实例落库时刻**，
> 也是数据库里最接近「引擎做出建实例决策」的锚点，因此 `started_at → sent_at`
> 是**触发后链路时延的子集**——它**不含**「决策 → 落库」那一小段（该段在实栈
> 自检里实测 **30ms**，见 [VERIFICATION.md](../../VERIFICATION.md) §48.4）。
>
> **端到端发现时延不在本 SLI 内**：它需要「**指标越限时刻**」这个锚点，而
> Prometheus 侧没有与 `alerts` 行一一对应的记录（采样点与规则求值周期不同步），
> 要量它得另设采样口径——属 M3 的**出口判定**范畴，见 §16 的自检清单与
> [VERIFICATION.md](../../VERIFICATION.md) §19 的 **L-25**。

---

## 3. SLO 表

| SLO 名称               | 目标                          | 窗口                            | SLI 依赖 | 当前预算消耗（计算式）                                        |
| ---------------------- | ----------------------------- | ------------------------------- | -------- | ------------------------------------------------------------- |
| SLO-AVAIL 可用性       | ≥ 99.9%                       | 30 天滚动                       | SLI-01   | `error_rate / 0.001 × 100%`，查询见 §2.4；M3-3 要求 **< 50%** |
| SLO-LATENCY 调用时延   | p99 < 1000ms                  | 30 天滚动                       | SLI-02   | 时延类 SLO 的预算按"慢请求占比 < 0.1%"折算，见 §4.3           |
| SLO-TASK 任务成功率    | 失败率 < 2%                   | 7 天（流水类）/ 30 天（采样类） | SLI-05   | `task_fail_rate / 0.02 × 100%`                                |
| SLO-GRAY 灰度命中偏差  | ≤ ±2%                         | 1 小时滚动（样本 ≥ 10000）      | SLI-06   | 不适用（非错误预算类）                                        |
| SLO-REG 注册链路时延   | p99 < 300ms                   | 30 天滚动                       | SLI-08   | 不适用（非错误预算类）                                        |
| SLO-ALERT 告警链路时延 | 触发后链路 p99 < 60s（C-148） | 30 天滚动                       | SLI-09   | 不适用（非错误预算类）                                        |

**规则 SLI-R-05**：错误预算消耗 = `(实际错误率 / 允许错误率) × 100%`。SLO-AVAIL 允许错误率 = `1 - 0.999 = 0.001`。首个 30 天窗口结束前记为 **N/A（未进入完整观测期）**，不得据此宣称达标。

**规则 SLI-R-06**：任一 SLO 的预算消耗 **≥ 50%** 时进入"限流发布"状态：冻结新功能发布，只允许修复与回滚（见 [发布与灰度](./release-rollout.md)）。

---

## 4. 错误预算策略

### 4.1 预算与燃烧率的基本量

- 30 天窗口长度 `T = 720h`。
- SLO-AVAIL 的错误预算 = 允许错误率 `0.001` × 总请求数。
- **燃烧率（burn rate）** = `实际错误率 / 允许错误率`，表示"预算被消耗的速度相对计划的倍数"。
- 消耗公式：`预算消耗百分比 = 燃烧率 × (观测时长 / 720h) × 100%`。
  - 14.4 × (1h / 720h) = **2%**
  - 6 × (6h / 720h) = **5%**
  - 3 × (3d / 30d) = **30%**
  - 1 × (30d / 30d) = **100%**

### 4.2 可用性 SLO 的多窗口多燃烧率告警

采用 Google SRE 常用的**多窗口多燃烧率**模型：长窗口判定"是否真的在烧"，短窗口判定"是否正在烧"，两者同时满足才告警（长窗口负责抑制瞬时抖动，短窗口负责快速止损）。

| 编号  | 燃烧率 | 长窗口 | 短窗口 | 预算消耗速率 | 告警级别                | 对应告警规则名    |
| ----- | ------ | ------ | ------ | ------------ | ----------------------- | ----------------- |
| BR-01 | 14.4×  | 1h     | 5m     | 2% / 1h      | critical（呼叫值班）    | `high_error_rate` |
| BR-02 | 6×     | 6h     | 30m    | 5% / 6h      | warning（工单）         | `high_error_rate` |
| BR-03 | 3×     | 3d     | 6h     | 30% / 3d     | warning（工单）         | `high_error_rate` |
| BR-04 | 1×     | 30d    | 6h     | 100% / 30d   | info（日报 / 预算耗尽） | `high_error_rate` |

BR-01 的 PromQL（其余三行同构，仅替换窗口与倍数）：

```promql
(
  sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[1h]))
  / sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[1h]))
) > (14.4 * 0.001)
and
(
  sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[5m]))
  / sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[5m]))
) > (14.4 * 0.001)
```

BR-02（6× / 6h / 30m）：

```promql
(
  sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[6h]))
  / sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[6h]))
) > (6 * 0.001)
and
(
  sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[30m]))
  / sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[30m]))
) > (6 * 0.001)
```

BR-03（3× / 3d / 6h）：

```promql
(
  sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[3d]))
  / sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[3d]))
) > (3 * 0.001)
and
(
  sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[6h]))
  / sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[6h]))
) > (3 * 0.001)
```

BR-04（1× / 30d / 6h）：

```promql
(
  sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[30d]))
  / sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[30d]))
) > (1 * 0.001)
and
(
  sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[6h]))
  / sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[6h]))
) > (1 * 0.001)
```

### 4.3 时延 SLO 的燃烧率口径

时延 SLO（p99 < 1000ms）不是"比例型"目标，无法直接用错误率除以允许错误率。折算方式：把"慢请求"定义为 `duration_ms > 1000` 的请求，允许慢请求占比 `0.001`，则燃烧率 = 慢请求率 / 0.001。

慢请求率（采样类）：

```promql
1 - (
  sum(rate(agent_call_duration_ms_bucket{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug",le="1000"}[1h]))
  /
  sum(rate(agent_call_duration_ms_count{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[1h]))
)
```

慢请求率（流水类）：

```sql
SELECT
    count(*) FILTER (WHERE duration_ms > 1000)::numeric / NULLIF(count(*), 0) AS slow_request_ratio
FROM call_records
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND call_kind <> 'debug'
  AND started_at >= now() - interval '30 days';
```

| 编号  | 燃烧率 | 长窗口 | 短窗口 | 预算消耗速率 | 告警级别 | 对应告警规则名     |
| ----- | ------ | ------ | ------ | ------------ | -------- | ------------------ |
| BR-05 | 14.4×  | 1h     | 5m     | 2% / 1h      | critical | `p99_latency_high` |
| BR-06 | 6×     | 6h     | 30m    | 5% / 6h      | warning  | `p99_latency_high` |
| BR-07 | 3×     | 3d     | 6h     | 30% / 3d     | warning  | `p99_latency_high` |

BR-05 的 PromQL：

```promql
(
  1 - (
    sum(rate(agent_call_duration_ms_bucket{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug",le="1000"}[1h]))
    / sum(rate(agent_call_duration_ms_count{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[1h]))
  )
) > (14.4 * 0.001)
and
(
  1 - (
    sum(rate(agent_call_duration_ms_bucket{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug",le="1000"}[5m]))
    / sum(rate(agent_call_duration_ms_count{tenant_id="$tenant_id",project_id="$project_id",call_kind!="debug"}[5m]))
  )
) > (14.4 * 0.001)
```

### 4.4 阈值型（非预算型）能力名的燃烧口径

`heartbeat_lost` / `inflight` / `task_fail_rate` 三个能力名是**阈值型**判定，不做多窗口预算折算，直接使用平台默认规则：

| 能力名                 | 告警规则名              | 判定 PromQL（默认窗口已展开）                                                                                                                                                                                                               | 阈值 / 窗口      | 级别     |
| ---------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | -------- |
| `heartbeat_lost`       | `agent_offline`         | `sum(changes(agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[5m]))`                                                                                                                                     | `gt 0` / 300s    | critical |
| `offline_duration_sec` | `agent_offline`         | `(time() - timestamp(agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"})) unless on(agent_id) (agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"} == 1)`                  | `gt 0` / 300s    | critical |
| `inflight`             | `concurrency_saturated` | `max_over_time(agent_inflight{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[1m])`                                                                                                                                  | `gte 1` / 60s    | warning  |
| `task_fail_rate`       | `task_failure_rate`     | `sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",status=~"failed\|timeout\|canceled"}[10m])) / sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[10m]))` | `gt 0.10` / 600s | critical |

**规则 SLI-R-07**：BR-01~BR-07 是**在既有 5 条平台默认规则之上的 SLO 视图**，**不新增** `alert_rules.name`（C-29：能力名的 PromQL 语义由平台预置且唯一）。用户可见的规则名仍为 `agent_offline` / `high_error_rate` / `p99_latency_high` / `concurrency_saturated` / `task_failure_rate` 五条。

---

## 5. 平台能力名 → PromQL 唯一语义

7 个能力名与 [告警规则 §4](../platform/alert-rules.md) 完全一致（本文档不重复定义，只给出可复制的展开形式；`[WINDOW]` 在落库时替换为 `alert_rules.window_sec`）。

| 能力名                 | 派生指标                                  | 展开后的 PromQL（`window_sec=300`，`task_fail_rate` 为 600）                                                                                                                                                                                              |
| ---------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `error_rate`           | `agent_errors_total` / `agent_call_total` | `sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[5m])) / sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[5m]))` |
| `p99_latency_ms`       | `agent_call_duration_ms`                  | `histogram_quantile(0.99, sum by (le) (rate(agent_call_duration_ms_bucket{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[5m])))`                                                                               |
| `qps`                  | `agent_call_total`                        | `sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[5m]))`                                                                                                                               |
| `inflight`             | `agent_inflight`                          | `max_over_time(agent_inflight{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[5m])`                                                                                                                                                |
| `heartbeat_lost`       | `agent_online`                            | `sum(changes(agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[5m]))`                                                                                                                                                   |
| `offline_duration_sec` | `agent_online`                            | `(time() - timestamp(agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"})) unless on(agent_id) (agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"} == 1)`                                |
| `task_fail_rate`       | `task_total`                              | `sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",status=~"failed\|timeout\|canceled"}[10m])) / sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[10m]))`               |

**规则 SLI-R-08**：`error_rate` / `p99_latency_ms` / `qps` 三个能力的聚合**必须**排除 `call_kind='debug'`（O-30、C-60、M3-8）。`inflight` / `heartbeat_lost` / `offline_duration_sec` 的标签集中**没有** `call_kind`，因此天然不受 debug 影响。

**规则 SLI-R-09**：`alert_rules.expr` 由平台预置、用户不可自定义（C-29）；`AlertRuleUpsert` 不接受 `expr` 字段。变更能力名语义必须先改 [告警规则](../platform/alert-rules.md) 与 [观测性规范](../platform/observability.md)，再走契约冻结流程。

---

## 6. 告警规则名与 SLI 的映射

| 告警规则名              | metric           | operator | threshold | window_sec | severity | 关联 SLI                 | 处置动作                                                                                |
| ----------------------- | ---------------- | -------- | --------- | ---------- | -------- | ------------------------ | --------------------------------------------------------------------------------------- |
| `agent_offline`         | `heartbeat_lost` | `gt`     | 0         | 300        | critical | SLI-04                   | 立即排查实例心跳；必要时 `POST /v1/projects/{project_id}/agents/{agent_id}/online` 恢复 |
| `high_error_rate`       | `error_rate`     | `gt`     | 0.05      | 300        | warning  | SLI-01 / SLI-03 / SLI-07 | 按 `result` 与 `biz_code` 拆解定位；连续触发即启动 BR-01 判定                           |
| `p99_latency_high`      | `p99_latency_ms` | `gt`     | 10000     | 300        | warning  | SLI-02                   | 检查慢请求集中的 `capability` 与下游依赖                                                |
| `concurrency_saturated` | `inflight`       | `gte`    | 1         | 60         | warning  | SLI-01（间接）           | 检查实例并发上限与限流命中（`10006` / `40007`）                                         |
| `task_failure_rate`     | `task_fail_rate` | `gt`     | 0.10      | 600        | critical | SLI-05                   | 检查任务超时（`30009`）与下游失败                                                       |

**规则 SLI-R-10**：本表 5 条规则名与 `platform_settings.alert_rules.default` 种子中的 `name` **逐字一致**（DDL §14）。新增规则允许自定义 `name`，但 `metric` 必须取自 7 个能力名，`expr` 仍由平台预置。

---

## 7. 保留期与观测窗口的约束

保留期默认值来自 `platform_settings.retention.default`（观测性规范 §5.1）：

| 数据           | 键                  | 默认保留期 | 对 SLI 的影响                                             |
| -------------- | ------------------- | ---------- | --------------------------------------------------------- |
| 调用记录       | `call_records_days` | 30 天      | 与 30 天 SLO 窗口**正好对齐**，流水类 SLI 可用满窗口      |
| 异步任务       | `tasks_days`        | 7 天       | SLI-05 的流水类窗口**只有 7 天**，30 天口径必须用采样类   |
| 审计事件       | `audit_events_days` | 365 天     | 覆盖全部 SLO 窗口，发布与权限审计可长期回溯               |
| 事件（outbox） | `events_days`       | 30 天      | 与调用记录同窗口，便于事件与流水对账                      |
| 日志           | `logs_days`         | 14 天      | **短于** 30 天窗口，排障窗口为 14 天                      |
| 链路           | `traces_days`       | 14 天      | **短于** 30 天窗口；O-13 禁止链路保留期超过调用记录保留期 |

**规则 SLI-R-11**：指标（Prometheus）的保留期**不在** `retention.default` 中承载，采样类存储的保留策略由部署清单中的 Prometheus 存储配置定义；本文档不为其设定新的环境变量。

**规则 SLI-R-12**：租户可在平台上限内**下调**保留期（O-32），不得上调。下调后 30 天 SLO 的流水类口径会出现"数据不足"，此时该窗口的 SLI 判定必须降级为采样类并注明。

---

## 8. 指标基数治理要点

| 编号     | 要点                                                                                                                               | 落地动作                             |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| SLI-C-01 | 标签集是**闭集**（O-10），禁止在既有指标上追加标签                                                                                 | CI 校验上报样本的标签集合 ⊆ §4.1     |
| SLI-C-02 | 高基数属性（`trace_id` / `span_id` / `request_id`）**禁止**作为指标标签（O-11、O-15）                                              | 标签白名单校验器，违规即拒收         |
| SLI-C-03 | `capability` 取值必须是 Manifest 声明集（O-12、O-16）                                                                              | 未声明值降级为 `unknown`             |
| SLI-C-04 | 单租户单指标 series 数受配额约束，超限**拒绝新的标签组合并告警**，不静默丢弃（O-18）                                               | 超限触发 `40007 QUOTA_EXCEEDED`      |
| SLI-C-05 | 基数问题**只能用"减少标签维度"解决**，禁止用"提高保留期 / 提高存储配额"掩盖（O-20）                                                | 评审卡点                             |
| SLI-C-06 | 本文档所有 PromQL 的标签**只用** `tenant_id` / `project_id` / `agent_id` / `capability` / `call_kind` / `result` / `status` / `le` | 语法统一，避免引入未登记标签         |
| SLI-C-07 | 跨租户标签值在查询结果中**被剔除**，不依赖上游 RLS 兜底（O-26）                                                                    | `metric_query` 越权用例全绿（M3-10） |

---

## 9. 落地检查清单

- [ ] 9 条 SLI 的查询语句在预发环境**逐条执行成功**（M5-10：可观测性完备率 100%）。
- [ ] 所有错误率与时延聚合均带 `call_kind!="debug"`（M3-8）。
- [ ] 30 天窗口用流水类 SQL 判定，采样类仅用于近实时观察（`PROMETHEUS_QUERY_MAX_RANGE_SEC=86400`）。
- [ ] BR-01~BR-07 的 PromQL 已在 Prometheus 验证可执行，且不新增告警规则名（C-29）。
- [ ] 7 个能力名的 PromQL 与 [告警规则 §4](../platform/alert-rules.md) 逐字一致（M3-5）。
- [ ] 5 条默认告警规则名与 `platform_settings.alert_rules.default` 一致。
- [ ] `alerts` 实例落库 → 通知发出的 p99 < 60s（M3-6 的**触发后链路时延**，C-148）。
- [ ] 跨租户指标越权 0 次（M3-10）。
