# 容量测试规范

> AgentVisor 平台的容量模型、压测场景骨架与性能基线定义。

**真源状态**：本文档是**容量模型假设、容量档位推算、压测场景与性能基线、性能红线**的唯一真源；本文档解释 [里程碑 M5-3](../roadmap/milestones.md) 与 [SLO 与观测](./observability-slo.md) 的真源。

## 相关

- [SLO 与观测](./observability-slo.md) —— SLI/SLO 口径与告警规则名（压测结论回填到该文档的 SLI）
- [发布与灰度](./release-rollout.md) —— 性能红线即发布阻塞条件
- [里程碑](../roadmap/milestones.md) —— M1-1 / M1-2 / M2-1 / M2-2 / M2-3 / M3-4 / M5-3 的硬指标
- [配置与环境变量清单](../operations/config-env.md) —— `DATABASE_POOL_MAX` / `RATE_LIMIT_*` / `PROMETHEUS_*` 变量真源
- [观测性规范](../platform/observability.md) —— 指标目录、标签闭集、基数治理
- [数据库 DDL](../data/database-ddl.sql) —— `call_records` / `tasks` / `audit_events` / `event_outbox` 列名真源
- [数据模型说明](../data/data-model-notes.md) —— 分区候选与保留期
- [平台 API 契约](../contracts/openapi.yaml) —— 压测调用的接口路径与请求体

---

## 1. 目标与范围

| 项   | 内容                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------- |
| 目标 | 证明平台在 **100 租户 / 5000 智能体 / 2000 QPS** 稳态负载下可用，且 p99 不劣化超过 20%（M5-3） |
| 范围 | 平台接入层（API / 路由 / 记账 / 观测写入），**不含**智能体自身业务实现                         |
| 不含 | 编排长流程（Temporal 承载）、对象存储大结果吞吐（另行专项）                                    |
| 频次 | 每次里程碑验收 1 次；性能相关代码变更后 1 次；季度回归 1 次                                    |

---

## 2. 假设表

所有推算基于下表假设。标"建议值"的参数可在压测中用实测值回填，回填后必须同步更新本表并重新计算 §4 的推算。

| 参数                       | 取值                                          | 性质               | 说明                                                                        |
| -------------------------- | --------------------------------------------- | ------------------ | --------------------------------------------------------------------------- |
| 生产租户数                 | 100                                           | M5-3 硬指标        |                                                                             |
| 生产智能体数               | 5000                                          | M5-3 硬指标        |                                                                             |
| 生产稳态 QPS               | 2000                                          | M5-3 硬指标        | 平台侧受理的调用请求数                                                      |
| 每租户智能体数             | 50                                            | 推导（5000 / 100） | 均摊假设，实际允许倾斜                                                      |
| 每智能体实例数             | 1.5                                           | 建议值             | HA 冗余                                                                     |
| 总实例数                   | 7500                                          | 推导（5000 × 1.5） | `agent_instances` 规模                                                      |
| 每实例并发上限             | 200                                           | 建议值             | Manifest `resources.max_concurrency`                                        |
| 单请求平均响应时长         | 80 ms                                         | 建议值             | 含智能体自身处理                                                            |
| 平台路由开销（均值 / p99） | 25 ms / 50 ms                                 | M2-2（p99 硬指标） | 均值为建议值                                                                |
| 单请求平台侧 CPU 成本      | 8 ms/req                                      | 建议值             | 路由 + 鉴权 + 记账 + 观测写入                                               |
| 平均请求体 / 响应体        | 2 KB / 8 KB                                   | 建议值             | 用于带宽与内存估算                                                          |
| 每副本常驻内存             | 512 MB                                        | 建议值             | NestJS / Node.js 运行时                                                     |
| 每在途请求上下文内存       | 8 KB                                          | 建议值             |                                                                             |
| 每副本 CPU request         | 2 核                                          | 建议值             |                                                                             |
| CPU 余量                   | 30%                                           | 建议值             | 峰值吸收                                                                    |
| 每智能体能力数             | 10                                            | 建议值             | 单版本上限 50（O-16）                                                       |
| `call_kind` 取值数         | 5                                             | 观测性规范 §7      | `invoke`/`stream`/`async`/`debug`/`orchestration`                           |
| `result` 取值数            | 6                                             | DDL CHECK 约束     | `success`/`biz_error`/`timeout`/`rejected`/`adapter_error`/`platform_error` |
| 指标 series 上限公式       | 租户 × 智能体 × 能力 × `call_kind` × `result` | O-17               | 逐指标计算                                                                  |
| `call_records` 行宽        | 706 B                                         | 建议值             | 见 §5.1 逐列估算                                                            |
| 索引膨胀系数               | 1.6                                           | 建议值             | MVCC 死元组 + 页分裂                                                        |

---

## 3. 容量模型（公式）

以下公式可直接复算。记 `Q` = 稳态 QPS。

### 3.1 并发数

```
在途请求数 C_total = Q × T_avg
  C_total = 2000 × 0.080 s = 160

平台侧在途 C_platform = Q × T_platform_avg
  C_platform = 2000 × 0.025 s = 50

智能体侧并发槽位需求 = C_total / 每实例并发上限
  = 160 / 200 = 0.8 槽 / 实例
```

**结论**：7500 实例提供 `7500 × 200 = 1,500,000` 个并发槽位，需求 160 —— **瓶颈在平台接入层，不在智能体**。压测重点是平台路由与记账。

### 3.2 CPU

```
所需核数 N_cpu = (Q × c_cpu) / (1 - h)
  = (2000 × 0.008 s) / 0.7 = 22.86 → 取 24 核
副本数 = ceil(N_cpu / 每副本核数) = ceil(24 / 2) = 12
```

### 3.3 内存

```
每副本内存 = 常驻 + (C_platform / 副本数) × 每请求上下文
  = 512 MB + (50 / 12) × 8 KB ≈ 512 MB
副本数 × limit = 12 × 1 GiB = 12 GiB
```

### 3.4 存储（见 §5 的完整推导）

```
总磁盘 ≈ call_records(30d) + audit_events(365d) + event_outbox(30d) + tasks(7d) + 索引 + WAL/临时余量
```

### 3.5 连接数

```
数据库连接 = 副本数 × DATABASE_POOL_MAX
  = 12 × 20 = 240
约束：DATABASE_POOL_MAX ≤ PostgreSQL max_connections 的 60%
  → max_connections ≥ 240 / 0.6 = 400 → 建议 500

Redis 连接 = 副本数 × REDIS_POOL_SIZE = 12 × 20 = 240 → 建议 maxclients 1000
```

---

## 4. 三档容量档位

副本数取"负载推导值"与"规格下限值"的较大者：

```
副本数 = max( ceil(N_cpu / 每副本核数), ceil(0.70 × 生产副本数) )
```

规格下限来自 M5-4 的阻塞项"预发规格 ≥ 生产的 70%"。

| 参数                               | 开发         | 预发         | 生产                                           |
| ---------------------------------- | ------------ | ------------ | ---------------------------------------------- |
| 租户数                             | 3            | 20           | **100**                                        |
| 智能体数                           | 20           | 500          | **5000**                                       |
| 稳态 QPS                           | 50           | 500          | **2000**                                       |
| 实例数（×1.5）                     | 30           | 750          | 7500                                           |
| 副本数                             | 2            | 9            | 12                                             |
| CPU 核/副本                        | 1            | 2            | 2                                              |
| CPU 合计                           | 2 核（100%） | 18 核（75%） | 24 核（100%）                                  |
| 内存/副本                          | 512 MB       | 1 GiB        | 1 GiB                                          |
| 内存合计                           | 1 GiB        | 9 GiB        | 12 GiB                                         |
| `DATABASE_POOL_MAX`                | 5            | 20           | 20                                             |
| 数据库连接合计                     | 10           | 180          | 240                                            |
| `max_connections` 建议             | 50           | 300          | 500                                            |
| 连接占比校验（≤60%）               | 20%          | 60%          | 48%                                            |
| `call_records` 保留期              | 7 天         | 7 天         | 30 天（`retention.default.call_records_days`） |
| 存储（含索引）                     | 50 GB        | 300 GB       | **10 TB**（见 §5）                             |
| 指标 series 理论上限/指标          | 6,300        | 150,000      | 1,500,000                                      |
| 指标 series 合计（×8 指标）        | 50,400       | 1,200,000    | 12,000,000                                     |
| 单租户 series 上限（配额，建议值） | 1,000        | 20,000       | 50,000                                         |

**系列数推导（生产）**：

```
series_max = 租户数 × 每租户智能体数 × 每智能体能力数 × call_kind 数 × result 数
  = 100 × 50 × 10 × 5 × 6 = 1,500,000（每指标）
实际活跃 series ≈ series_max × 活跃率（建议按 10% 估算）= 150,000
```

> **规则 CP-01**：单租户 series 数超配额时**拒绝新的标签组合并告警**，返回 `40007 QUOTA_EXCEEDED`（O-17 / O-18）。禁止通过提高保留期或存储配额掩盖基数问题（O-20）。
>
> **规则 CP-02**：预发档的 CPU / 内存规格必须 ≥ 生产的 70%（M5-4 阻塞项），否则 M5-3 的数据不可信。

---

## 5. 数据库容量推算

### 5.1 `call_records` 行宽估算

| 列                                 | 类型        | 估算字节  |
| ---------------------------------- | ----------- | --------- |
| `id`                               | TEXT        | 30        |
| `tenant_id`                        | TEXT        | 30        |
| `trace_id`                         | TEXT        | 28        |
| `request_id`                       | TEXT        | 28        |
| `project_id`                       | TEXT        | 30        |
| `environment_id`                   | TEXT        | 30        |
| `deployment_id`                    | TEXT        | 30        |
| `agent_id`                         | TEXT        | 30        |
| `version_id`                       | TEXT        | 30        |
| `capability`                       | TEXT        | 32        |
| `caller_id`                        | TEXT        | 64        |
| `call_kind`                        | TEXT        | 11        |
| `result`                           | TEXT        | 13        |
| `biz_code`                         | INT         | 4         |
| `http_status`                      | INT         | 4         |
| `duration_ms`                      | INT         | 4         |
| `hit_weight`                       | INT         | 4         |
| `input_size`                       | INT         | 4         |
| `output_size`                      | INT         | 4         |
| `error_message`                    | TEXT        | 128       |
| `started_at`                       | TIMESTAMPTZ | 8         |
| `finished_at`                      | TIMESTAMPTZ | 8         |
| `meta`                             | JSONB       | 128       |
| 行头（tuple header + null bitmap） | —           | 24        |
| **合计**                           | —           | **706 B** |

> `error_message` 与 `meta` 为变长列，超长部分进入 TOAST；上表按"均值"估算。压测须用实测 `pg_column_size()` 校准：

```sql
SELECT
    pg_column_size(id) + pg_column_size(tenant_id) + pg_column_size(trace_id)
  + pg_column_size(request_id) + pg_column_size(project_id) + pg_column_size(environment_id)
  + pg_column_size(deployment_id) + pg_column_size(agent_id) + pg_column_size(version_id)
  + pg_column_size(capability) + pg_column_size(call_kind) + pg_column_size(result)
  + pg_column_size(biz_code) + pg_column_size(http_status) + pg_column_size(duration_ms)
  + pg_column_size(hit_weight) + pg_column_size(input_size) + pg_column_size(output_size)
  + pg_column_size(error_message) + pg_column_size(started_at) + pg_column_size(finished_at)
  + pg_column_size(meta) + 24 AS approx_row_bytes
FROM call_records
WHERE tenant_id = 'tn_00000000000000000000000000'
LIMIT 10000;
```

### 5.2 行数与磁盘占用

```
行数 = Q × 86400 × 保留天数
堆表大小 = 行数 × 706 B
索引大小 ≈ 堆表大小 × 0.45（4 个索引合计占比）× 1.6（膨胀系数）
```

| 表             | 写入速率（生产）       | 保留期                        | 行数          | 堆表    | 索引    | 合计         |
| -------------- | ---------------------- | ----------------------------- | ------------- | ------- | ------- | ------------ |
| `call_records` | 2000 /s                | 30 天（`call_records_days`）  | 5,184,000,000 | 3.66 TB | 2.64 TB | **6.30 TB**  |
| `audit_events` | 100 /s（调用量的 5%）  | 365 天（`audit_events_days`） | 3,153,600,000 | 1.26 TB | 0.91 TB | **2.17 TB**  |
| `event_outbox` | 400 /s（调用量的 20%） | 30 天（`events_days`）        | 1,036,800,000 | 0.31 TB | 0.22 TB | **0.53 TB**  |
| `tasks`        | 200 /s（异步占比 10%） | 7 天（`tasks_days`）          | 120,960,000   | 0.04 TB | 0.03 TB | **0.07 TB**  |
| 合计           |                        |                               |               |         |         | **≈ 9.1 TB** |

> **结论（生产档）**：磁盘必须按 **≥ 10 TB SSD** 规划（含 WAL、临时文件、膨胀余量）。
>
> **规则 CP-03**：`call_records` 在生产档必须按 `started_at` 做 **RANGE 分区**（月分区），保留期到期用 `DROP PARTITION` 代替 `DELETE`。分区候选与限制见 [数据模型说明 §7](../data/data-model-notes.md)；DDL 当前**没有** `PARTITION BY` 声明，需按 [迁移指南](../data/migration.md) 落地。
>
> **规则 CP-04**：`event_outbox` **不做分区**（`dedupe_key` 全局唯一约束无法在分区父表上表达），改用保留期批量 `DELETE` 归档。
>
> **规则 CP-05**：`audit_events` 保留 365 天且增长最快，必须做分区或归档到对象存储（`S3_ENDPOINT`），否则 1 年后不可运维。

### 5.3 索引膨胀系数

| 因子                   | 取值 | 说明                                                                                                        |
| ---------------------- | ---- | ----------------------------------------------------------------------------------------------------------- |
| 索引条目合计占堆表比例 | 0.45 | 4 个索引（`idx_call_records_trace` / `_project_time` / `_agent_time` / `_capability`）在 706 B 行宽上的合计 |
| MVCC 膨胀系数          | 1.6  | 死元组 + HOT 更新 + 页分裂；压测期间大量 `UPDATE` 会推高该值                                                |
| 建议预留               | 2.0  | 生产磁盘规划时用"堆表 × 1.72"再乘 1.15 的安全系数                                                           |

### 5.4 连接池与 `max_connections`

```
约束（config-env §2）：DATABASE_POOL_MAX ≤ PostgreSQL max_connections 的 60%
推导：max_connections ≥ (副本数 × DATABASE_POOL_MAX) / 0.6
```

| 档位 | 副本数 | `DATABASE_POOL_MAX` | 应用连接合计 | `max_connections` 建议 | 占比 | 非应用预留                 |
| ---- | ------ | ------------------- | ------------ | ---------------------- | ---- | -------------------------- |
| 开发 | 2      | 5                   | 10           | 50                     | 20%  | 40（迁移 Job、运维、监控） |
| 预发 | 9      | 20                  | 180          | 300                    | 60%  | 120                        |
| 生产 | 12     | 20                  | 240          | 500                    | 48%  | 260                        |

**规则 CP-06**：`DATABASE_POOL_MIN=2` 与 `DATABASE_POOL_MAX` 之差是连接池的伸缩区间；生产建议 `DATABASE_POOL_MIN=5`（避免冷启动连接风暴），但**不得超过** `DATABASE_POOL_MAX`。

**规则 CP-07**：应用连接角色必须是 `NOSUPERUSER NOBYPASSRLS`（`DATABASE_USER=visor_app`），否则 RLS 隔离失效（C-10）。

---

## 6. k6 场景骨架

### 6.1 运行参数

> 下表是 **k6 脚本参数**，**不是**平台运行时环境变量。平台进程级环境变量名以 [配置清单](../operations/config-env.md) 为准。

| 变量                | 说明                                                                 | 默认值                                |
| ------------------- | -------------------------------------------------------------------- | ------------------------------------- |
| `K6_BASE_URL`       | 平台基础地址                                                         | `http://localhost:8080`               |
| `K6_PROJECT_ID`     | 压测项目 ID                                                          | 占位 `prj_00000000000000000000000000` |
| `K6_AGENT_ID`       | 稳态调用使用的智能体 ID                                              | 占位 `agt_00000000000000000000000000` |
| `K6_TOKEN`          | 访问令牌（`Authorization: Bearer`）                                  | 空                                    |
| `K6_ENVIRONMENT`    | 注册时使用的环境名                                                   | `dev`                                 |
| `K6_CAPABILITY`     | 调用的能力名                                                         | `review_contract`                     |
| `K6_AGENT_BASE_URL` | 压测用 mock 智能体地址                                               | `https://agents.internal.example.com` |
| `K6_SCENARIO`       | 场景选择：`steady_read` / `steady_invoke` / `register_burst` / `all` | `all`                                 |

### 6.2 脚本（`capacity/k6-agentvisor.js`）

**脚本的真源是仓库里的文件**，不是本文档里的代码块——
本文档只说明"有哪些场景、每个场景量什么"；
实现细节（Manifest 构造、幂等键、W3C `traceparent` 注入、报告落盘）看脚本自己的注释，
运行方式见 [`capacity/README.md`](../../capacity/README.md)。

| 场景键          | 依赖端点                                      | 对应基线    | 量什么                                |
| --------------- | --------------------------------------------- | ----------- | ------------------------------------- |
| `m1_register`   | `POST .../agents/register`                    | **M1-1**    | 注册链路端到端时延与错误率            |
| `m1_manifest`   | `POST .../agents/register`（`dry_run=true`）  | M1-2 端到端 | HTTP 层的校验成本（含认证与网络往返） |
| `m1_read`       | `GET .../agents`、`GET .../agents/{agent_id}` | §7 建议值   | 智能体目录读（列表 / 详情）           |
| `steady_invoke` | `POST .../agents/{agent_id}/invoke`           | **M2-1**    | **M2 端点未落地**，默认不启用         |

**M1-2 的口径必须分清**：里程碑说的"Manifest 校验耗时"是**校验器**的耗时，
不含认证与网络往返。端到端的 `m1_manifest` 数字里混着认证与网络，
所以 M1-2 的判定取**进程内**测量（`apps/api/test/live/capacity.live-check.ts`），
`m1_manifest` 只作参考。

**报告落盘**：`handleSummary` 把归一化指标行与 k6 原始指标（`raw_metrics`）一起写进
`K6_SUMMARY_PATH`（默认 `results/summary.json`）。

> **k6 的三个统计口径坑**（改脚本前先看 [`capacity/README.md`](../../capacity/README.md) §5）：
> Trend 的 `values` 里**没有 `count`**、中位数的键是 **`med`** 不是 `p(50)`、
> 默认统计里**没有 `p(99)`**——p99 必须显式点名 `K6_SUMMARY_TREND_STATS`，
> 否则"基线判定口径"永远拿不到数。

### 6.3 压测前置条件

| 编号    | 前置条件                                                                                                          | 原因                                                           |
| ------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| CT-P-01 | 项目级限流必须放开：`projects.settings.rate_limits` 覆盖 `RATE_LIMIT_PROJECT_QPS=100` / `RATE_LIMIT_AGENT_QPS=10` | 否则 2000 QPS 会被 `10006` 限流截断（CF-11：项目级覆盖优先）   |
| CT-P-02 | 压测环境部署 mock 智能体，`health_path` 可达                                                                      | 注册时平台做连通性探测，不可达返回 `20008 HEALTH_CHECK_FAILED` |
| CT-P-03 | `PLATFORM_MAX_PAYLOAD_BYTES` ≥ 请求体大小                                                                         | 超限返回 `10007`                                               |
| CT-P-04 | 关闭 `PLATFORM_FEATURES_DEBUG` 或不发起 debug 调用                                                                | debug 不计入 SLA，且非 dev/test 环境返回 `40005`               |
| CT-P-05 | `DATABASE_POOL_MAX`、`REDIS_POOL_SIZE` 按 §5.4 设置                                                               | 防止连接打满                                                   |
| CT-P-06 | 采样类指标保留期足够覆盖压测窗口                                                                                  | 压测后需用 PromQL 回看曲线                                     |

---

## 7. 性能基线表

| 场景                                                    | 并发（VU） | 目标 p50 | 目标 p95 | 目标 p99      | 目标错误率 | 判定依据                          |
| ------------------------------------------------------- | ---------- | -------- | -------- | ------------- | ---------- | --------------------------------- |
| 稳态读 `listCalls`                                      | 20         | < 80 ms  | < 150 ms | < 200 ms      | < 0.5%     | 建议值                            |
| 稳态调用 `invokeAgent`                                  | 50         | < 200 ms | < 400 ms | **< 500 ms**  | < 1%       | **M2-1**（同步调用端到端 p99）    |
| 平台路由开销（平台侧 `duration_ms` 扣减智能体自报耗时） | —          | —        | —        | **< 50 ms**   | —          | **M2-2**                          |
| `p99_latency_ms` SLO                                    | —          | —        | —        | **< 1000 ms** | —          | **M3-4**                          |
| 注册链路端到端                                          | 10         | < 120 ms | < 200 ms | **< 300 ms**  | < 0.1%     | **M1-1**                          |
| Manifest 校验                                           | —          | —        | —        | **< 50 ms**   | —          | **M1-2**                          |
| 灰度分流偏差                                            | —          | —        | —        | —             | —          | **≤ ±2%**（M2-3，样本 ≥ 10000）   |
| 告警链路时延                                            | —          | —        | —        | —             | —          | **< 60 s**（M3-6）                |
| 平台错误（`result='platform_error'`）占比               | —          | —        | —        | —             | **< 0.1%** | M1-10                             |
| 智能体目录读（列表 `listProjectAgents`）                | 20         | < 30 ms  | < 60 ms  | **< 100 ms**  | < 0.1%     | 建议值（2026-12-17 首次实测回填） |
| 智能体目录读（详情 `getAgent`）                         | 20         | < 30 ms  | < 60 ms  | **< 100 ms**  | < 0.1%     | 建议值（2026-12-17 首次实测回填） |

**规则 CP-08**：性能基线是**发布的准入条件**，与 [发布与灰度](./release-rollout.md) 的红线一一对应；压测结论须回填到 [SLO 与观测](./observability-slo.md) 的 SLI 实测值。

**规则 CP-11（本轮新增）**：**目录读**两行是**建议值**——
它们来自 2026-12-17 的**首次真实实测**（本地档），此前 §7 里根本没有"智能体目录读"这一行，
控制台列表页的性能**没有任何基线可对**。建议值**不小于实测值的 2 倍**留余量
（实测 p99 39 ms → 建议 p99 100 ms ≈ 2.5 倍），
并在预发档复测一次后转正。

### 7.1 本地档实测记录（2026-12-17）

由 `apps/api/test/live/capacity.live-check.ts` 实测（真实 PostgreSQL 16 + 真实构建产物 + Docker 内 k6），
完整报告见 `capacity/results/report.md`（该目录是**产物目录**，不入版本库；
需要留档时随发布单编号归档，见 §9.3）。

| 指标                    | 口径来源                      | 样本 | p50      | p95      | p99          | 错误率 | §7 基线 p99           | 判定     |
| ----------------------- | ----------------------------- | ---- | -------- | -------- | ------------ | ------ | --------------------- | -------- |
| Manifest 校验           | **进程内** `validateManifest` | 2000 | 0.008 ms | 0.011 ms | **0.031 ms** | 0      | < 50 ms（M1-2）       | **PASS** |
| 注册链路端到端          | k6 `m1_register`              | 801  | 293 ms   | 401 ms   | **576 ms**   | 0      | < 300 ms（M1-1）      | **FAIL** |
| Manifest 校验（端到端） | k6 `m1_manifest`              | 1368 | 18 ms    | 28 ms    | 33 ms        | 0      | —（不是 M1-2 的口径） | N/A      |
| 智能体目录读（列表）    | k6 `m1_read`                  | 2506 | 20 ms    | 31 ms    | 39 ms        | 0      | < 100 ms（建议值）    | PASS     |
| 智能体目录读（详情）    | k6 `m1_read`                  | 2506 | 17 ms    | 25 ms    | 32 ms        | 0      | < 100 ms（建议值）    | PASS     |

> **数字会漂**：同一台机器的**多次运行**之间，p99 的波动可达 **±20%**
> （argon2id 是纯 CPU 负载，与当时机器上的其它负载直接相关）。
> 表里记录的是**最后一次运行**的数字；**结论不依赖某一个具体数字**——
> 依赖的是"瓶颈在 argon2id 而不在平台逻辑"这个**归因**。
> 任何一次运行都以 `capacity/results/report.md` 为准。

**M1-1 在本地档超标，原因已定位到一处可行动的项**：

| 成分                                      | 实测                                | 说明                                                                                                             |
| ----------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Agent Key 哈希（argon2id）**            | 单次 **135 ms**；10 并发 **550 ms** | 注册一次要签发一枚 Agent Key；参数 `m=64MiB, t=3, p=1`（OWASP 档）。**这是纯 CPU**，比注册链路其它环节加起来还大 |
| 同一批 10 并发（`UV_THREADPOOL_SIZE=16`） | **271 ms**（-51%）                  | node-argon2 走 libuv 线程池，**默认只有 4 个线程**——10 个并发哈希排队等 CPU。把线程池开大能省掉约一半的墙钟      |
| Manifest 校验（M1-2 真口径）              | **0.031 ms**                        | 平台自身的校验**不是**瓶颈                                                                                       |
| 落库 + 健康探测 + 签发响应                | 余量（≈ 数十 ms 量级）              | 由端到端 p50（293 ms）减去哈希成本估得                                                                           |

**结论**：M1-1 的 300 ms 基线在**本地档**达不到，**但这不是平台逻辑慢**——
是 argon2id 的 CPU 成本 + libuv 线程池默认 4 线程。落地动作有两条：

1. **生产部署把 `UV_THREADPOOL_SIZE` 调到 ≥ 16**（与 CPU 核数匹配），
   并登记进 [配置清单](../operations/config-env.md) §0.4（规则 **CF-17**）；
2. **M1-1 的验收仍在预发档做**（[里程碑](../roadmap/milestones.md) 写的是"预发环境连续 1000 次注册压测"），
   预发规格（≥ 生产 70%）与线程池配置定下来后复测。

> **本地档的数字不能直接当验收结论**：本地档的验收环境是 `staging`（见报告头），
> 这里的 FAIL 只说明"脚本跑通了、并且把超标原因定位到了 argon2"，
> 不等于 M1-1 在预发档不达标。

---

## 8. 性能红线（红线即阻塞发布）

| 编号  | 指标                      | 触发阈值     | 判定窗口     | 动作                               |
| ----- | ------------------------- | ------------ | ------------ | ---------------------------------- |
| RL-01 | 同步调用端到端 p99        | > 500 ms     | 连续 5 分钟  | **阻塞发布**，回滚或降载           |
| RL-02 | 平台路由开销 p99          | > 50 ms      | 连续 5 分钟  | **阻塞发布**                       |
| RL-03 | 调用错误率                | > 1%         | 连续 5 分钟  | **阻塞发布**                       |
| RL-04 | 平台 CPU 使用率           | > 75%        | 持续 10 分钟 | **阻塞发布**（扩容或降载）         |
| RL-05 | 数据库连接池占用          | > 95%        | 连续 2 分钟  | **阻塞发布**（检查慢查询与池配置） |
| RL-06 | p99 相对基线劣化          | > 20%        | 本次压测     | **阻塞发布**（M5-3）               |
| RL-07 | 5xx 比例                  | > 0.1%       | 连续 5 分钟  | **阻塞发布**                       |
| RL-08 | 灰度命中偏差              | > ±2%        | 样本 ≥ 10000 | **阻塞发布**（M2-3）               |
| RL-09 | `call_records` 落库完整率 | < 100%       | 对账窗口     | **阻塞发布**（M2-9）               |
| RL-10 | 指标 series 数            | 超过租户配额 | 即时         | **阻塞发布**（触发 `40007`，O-18） |

**规则 CP-09**：红线的判定一律以 [SLO 与观测](./observability-slo.md) 的查询语句为准；k6 的 threshold 只是**早期拦截**，不能替代发布期的 SLO 复核。

**规则 CP-10**：任何一条红线被触发时，必须在发布单中记录"触发时间 / 观测值 / 处置动作 / 复测结果"，并作为后续发布的回归项。

---

## 9. 执行方式与工具

### 9.1 命令行

```bash
# 单场景执行（本地）
k6 run --env K6_BASE_URL=http://localhost:8080 \
       --env K6_PROJECT_ID=prj_00000000000000000000000000 \
       --env K6_AGENT_ID=agt_00000000000000000000000000 \
       --env K6_TOKEN="$TOKEN" \
       --env K6_SCENARIO=steady_invoke \
       capacity/k6-agentvisor.js

# 全量场景 + 产出 JSON 报告（预发）
k6 run --env K6_BASE_URL=http://staging.agentvisor.internal:8080 \
       --env K6_PROJECT_ID="$PROJECT_ID" \
       --env K6_TOKEN="$TOKEN" \
       --env K6_SCENARIO=all \
       --out json=results/raw.json \
       capacity/k6-agentvisor.js

# 阈值失败即非零退出码（可直接用作 CI 门禁）
k6 run --env K6_BASE_URL="$BASE_URL" \
       --env K6_PROJECT_ID="$PROJECT_ID" \
       --env K6_TOKEN="$TOKEN" \
       --env K6_SCENARIO=steady_invoke \
       capacity/k6-agentvisor.js
```

### 9.2 三档执行环境

| 档位 | 环境                                   | 负载                                              | 数据集规模                     | 目的                     | 产物                                                 |
| ---- | -------------------------------------- | ------------------------------------------------- | ------------------------------ | ------------------------ | ---------------------------------------------------- |
| 本地 | docker compose（`PLATFORM_ENV=local`） | `K6_SCENARIO=steady_invoke`，10 VU，3 分钟        | 1 租户 / 5 智能体 / 1 能力     | 脚本自检，阈值失败即报错 | `results/summary.json`                               |
| CI   | CI 容器                                | `steady_read` + `steady_invoke`，各 10 VU，2 分钟 | 1 租户 / 5 智能体 / 1 能力     | 每次 PR 的性能冒烟       | 作业日志 + `results/summary.json`                    |
| 预发 | 预发集群（规格 ≥ 生产 70%）            | `all`，按 §4 预发档（500 QPS）                    | 20 租户 / 500 智能体 / 10 能力 | **验收级**压测，留档     | `results/raw.json` + `results/summary.json` + 结论表 |

### 9.3 报告产物

| 产物                   | 内容                                    | 存放                                    |
| ---------------------- | --------------------------------------- | --------------------------------------- |
| `results/raw.json`     | k6 逐请求明细                           | 发布归档目录，随发布单编号命名          |
| `results/summary.json` | 指标聚合（p50/p95/p99、错误率、checks） | 同上                                    |
| 性能基线回填表         | §7 各行实测值与判定                     | 本文档 §7（版本化更新）                 |
| SLI 回填值             | SLI-01 / SLI-02 的压测期实测            | [SLO 与观测](./observability-slo.md) §3 |
| 对账结果               | 请求数 vs `call_records` 落库数（M2-9） | 发布归档目录                            |

### 9.4 对账脚本

```sql
SELECT
    count(*) AS rows_in_window,
    count(*) FILTER (WHERE result = 'success') AS success_rows,
    count(*) FILTER (WHERE call_kind = 'debug') AS debug_rows
FROM call_records
WHERE tenant_id = 'tn_00000000000000000000000000'
  AND project_id = 'prj_00000000000000000000000000'
  AND started_at >= now() - interval '30 minutes';
```

---

## 10. 落地检查清单

- [ ] 假设表中的"建议值"已用实测值回填，或已记录保留理由。
- [ ] 压测前限流已放开（`projects.settings.rate_limits`），未出现 `10006` 截断。
- [ ] 预发规格 ≥ 生产 70%（M5-4 阻塞项）。
- [ ] 三个场景全部执行，阈值全部通过。
- [ ] §7 性能基线表逐行判定通过，§8 红线**零触发**。
- [ ] 流水完整率 100%（M2-9）。
- [ ] 指标 series 数在租户配额内（O-18）。
- [ ] 压测报告已归档，发布单引用其编号。
