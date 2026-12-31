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

| 变量                         | 说明                                                                                                                                              | 默认值                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `K6_BASE_URL`                | 平台基础地址                                                                                                                                      | `http://localhost:8080`               |
| `K6_PROJECT_ID`              | 压测项目 ID                                                                                                                                       | 占位 `prj_00000000000000000000000000` |
| `K6_AGENT_ID`                | 稳态调用使用的智能体 ID                                                                                                                           | 占位 `agt_00000000000000000000000000` |
| `K6_TOKEN`                   | 访问令牌（`Authorization: Bearer`）                                                                                                               | 空                                    |
| `K6_ENVIRONMENT`             | 注册时使用的环境名                                                                                                                                | `dev`                                 |
| `K6_CAPABILITY`              | 调用的能力名                                                                                                                                      | `review_contract`                     |
| `K6_AGENT_BASE_URL`          | 压测用 mock 智能体地址                                                                                                                            | `https://agents.internal.example.com` |
| `K6_SCENARIO`                | 场景选择：`m1_register` / `m1_manifest` / `m1_read` / `steady_read` / `steady_invoke` / `steady_baseline` / `steady_load` / `steady_pair` / `all` | `all`                                 |
| `K6_TENANTS`                 | **多租户数据集**（内联 JSON 数组，见 §6.4）                                                                                                       | 空（退化为单租户）                    |
| `K6_TENANTS_FILE`            | 多租户数据集的 JSON 文件路径（优先级高于 `K6_TENANTS`）                                                                                           | 空                                    |
| `K6_STEADY_RATE`             | 稳态段的**到达率**（每秒迭代数，非并发数）                                                                                                        | `50`                                  |
| `K6_STEADY_DURATION`         | 稳态段持续时长                                                                                                                                    | `15m`                                 |
| `K6_STEADY_PREALLOCATED_VUS` | 稳态段预分配的 VU 数                                                                                                                              | `50`                                  |
| `K6_STEADY_MAX_VUS`          | 稳态段 VU 池上限（决定客户端队列能堆多深）                                                                                                        | `200`                                 |
| `K6_BASELINE_RATE`           | 对照段到达率（劣化基线，见 §6.5）                                                                                                                 | `5`                                   |
| `K6_BASELINE_DURATION`       | 对照段持续时长                                                                                                                                    | `2m`                                  |
| `K6_LOAD_RATE`               | 负载段到达率                                                                                                                                      | 同 `K6_STEADY_RATE`                   |
| `K6_LOAD_DURATION`           | 负载段持续时长                                                                                                                                    | 同 `K6_STEADY_DURATION`               |
| `K6_LOAD_START`              | 负载段开始时刻（排在对照段之后）                                                                                                                  | `2m`                                  |
| `K6_MAX_DEGRADATION_PCT`     | p99 相对基线的**最大允许劣化**（M5-3 / RL-06）                                                                                                    | `20`                                  |
| `K6_SUMMARY_PATH`            | 报告落盘路径                                                                                                                                      | `results/summary.json`                |
| `K6_SUMMARY_TREND_STATS`     | Trend 指标的统计口径（**必须点名 `p(99)`**）                                                                                                      | `p(50),p(95),p(99),min,avg,max`       |

> **这些是 k6 脚本参数**，**不是**平台运行时环境变量。平台进程级环境变量名以
> [配置清单](../operations/config-env.md) 为准。

### 6.2 脚本（`capacity/k6-agentvisor.js`）

**脚本的真源是仓库里的文件**，不是本文档里的代码块——
本文档只说明"有哪些场景、每个场景量什么"；
实现细节（Manifest 构造、幂等键、W3C `traceparent` 注入、报告落盘）看脚本自己的注释，
运行方式见 [`capacity/README.md`](../../capacity/README.md)。

| 场景键            | executor                | 依赖端点                                      | 对应基线    | 量什么                                     |
| ----------------- | ----------------------- | --------------------------------------------- | ----------- | ------------------------------------------ |
| `m1_register`     | `ramping-vus`           | `POST .../agents/register`                    | **M1-1**    | 注册链路端到端时延与错误率                 |
| `m1_manifest`     | `ramping-vus`           | `POST .../agents/register`（`dry_run=true`）  | M1-2 端到端 | HTTP 层的校验成本（含认证与网络往返）      |
| `m1_read`         | `ramping-vus`           | `GET .../agents`、`GET .../agents/{agent_id}` | §7 建议值   | 智能体目录读（列表 / 详情）                |
| `steady_read`     | `constant-arrival-rate` | `GET .../calls`                               | §7 稳态读   | 调用记录列表的读侧稳态时延                 |
| `steady_invoke`   | `constant-arrival-rate` | `POST .../agents/{agent_id}/invoke`           | **M2-1**    | 同步调用端到端稳态时延与错误率             |
| `steady_baseline` | `constant-arrival-rate` | `POST .../agents/{agent_id}/invoke`           | **M5-3**    | 稳态**对照段**（低到达率），劣化基线       |
| `steady_load`     | `constant-arrival-rate` | `POST .../agents/{agent_id}/invoke`           | **M5-3**    | 稳态**负载段**（目标到达率），劣化被测对象 |

`K6_SCENARIO` 的取值：`m1_register` / `m1_manifest` / `m1_read` / `steady_read` /
`steady_invoke` / `steady_baseline` / `steady_load` / `steady_pair` / `all`。
其中 `steady_pair` 是**组合值**（一次跑完对照段 + 负载段，见 §6.5），不是独立场景。

**为什么稳态场景用 `constant-arrival-rate` 而不是 `ramping-vus`**：
稳态的定义是"**恒定到达率**"。`ramping-vus` 逼近的是一个**并发数**，
后端一变慢，每个 VU 的迭代周期就变长，**实际到达率跟着塌下去**——
测出来的是"并发受限"而不是"稳态负载"，队列行为完全测不到。
`constant-arrival-rate` 无论后端多慢都按设定速率发请求，
积压堆在客户端侧，延迟曲线才是稳态该有的形状。

**M1-2 的口径必须分清**：里程碑说的"Manifest 校验耗时"是**校验器**的耗时，
不含认证与网络往返。端到端的 `m1_manifest` 数字里混着认证与网络，
所以 M1-2 的判定取**进程内**测量（`apps/api/test/live/capacity.live-check.ts`），
`m1_manifest` 只作参考（它的基线在 §7 里单列为"端到端口径"）。

**报告落盘**：`handleSummary` 把归一化指标行与 k6 原始指标（`raw_metrics`）一起写进
`K6_SUMMARY_PATH`（默认 `results/summary.json`）。

> **k6 的三个统计口径坑**（改脚本前先看 [`capacity/README.md`](../../capacity/README.md) §5）：
> Trend 的 `values` 里**没有 `count`**、中位数的键是 **`med`** 不是 `p(50)`、
> 默认统计里**没有 `p(99)`**——p99 必须显式点名 `K6_SUMMARY_TREND_STATS`，
> 否则"基线判定口径"永远拿不到数。

### 6.3 压测前置条件

| 编号    | 前置条件                                                                                                                                                                  | 原因                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| CT-P-01 | 项目级限流必须放开：进程级 `RATE_LIMIT_PROJECT_QPS` / `RATE_LIMIT_AGENT_QPS` 调到远高于目标 QPS，或用 `projects.settings.rate_limits` 按项目覆盖（CF-11：项目级覆盖优先） | 否则 2000 QPS 会被 `10006` 限流截断——测出来的是限流器的节流曲线，不是平台的时延曲线                 |
| CT-P-02 | 压测环境部署 mock 智能体，`health_path` 可达                                                                                                                              | 注册时平台做连通性探测，不可达返回 `20008 HEALTH_CHECK_FAILED`                                      |
| CT-P-03 | `PLATFORM_MAX_PAYLOAD_BYTES` ≥ 请求体大小                                                                                                                                 | 超限返回 `10007`                                                                                    |
| CT-P-04 | 关闭 `PLATFORM_FEATURES_DEBUG` 或不发起 debug 调用                                                                                                                        | debug 不计入 SLA，且非 dev/test 环境返回 `40005`                                                    |
| CT-P-05 | `DATABASE_POOL_MAX`、`REDIS_POOL_SIZE` 按 §5.4 设置                                                                                                                       | 防止连接打满                                                                                        |
| CT-P-06 | 采样类指标保留期足够覆盖压测窗口                                                                                                                                          | 压测后需用 PromQL 回看曲线                                                                          |
| CT-P-07 | **Redis 必须真实可达**（`REDIS_URL` 指向一个真实实例）                                                                                                                    | 调用链路的速率计数走 Redis；Redis 不可用时计数**抛错**，于是**每一次调用都失败**——不是"降级",是全灭 |

> **CT-P-07 踩过的坑**：调用链路的限流计数用的是 `LazyRedisCounterClient`——
> 它**懒连接**，进程启动时不报错，直到第一次调用才去连。
> 于是"Redis 没起"这件事在**启动阶段完全看不出来**，只在压测中表现为
> "错误率 100%"，很容易被误判成"平台逻辑有问题"。
> 压测前先 `redis-cli -u "$REDIS_URL" ping` 确认一把。

> **CT-P-01 的取值要按目标 QPS 反推**，不能拍脑袋：
> 限流是 **60 秒固定窗口**（`RATE_LIMIT_WINDOW_SEC`），判定条件是 `counted > limit`。
> 本地档的 25/s 落在 3 个租户上 ≈ 每项目 8.3 次/秒 ≈ **每分钟 500 次**，
> 默认的项目级 100 次/分钟**必然**在负载段被 `10006` 顶回来。
> 预发档的 500/s 同理需要把上限抬到六位数。

### 6.4 多租户数据集

**为什么必须有**：单租户压测**测不出 M5-1（租户隔离）**，也**够不到 M5-3 的验收级规模**——
§9.2 的预发档要求"20 租户 / 500 智能体 / 10 能力"，单租户脚本根本到不了那个形状。
此前脚本只有一个 `K6_PROJECT_ID` / `K6_TOKEN` / `K6_AGENT_ID`，
所有请求都打同一个项目——那不是"容量测试"，是"单点功能压测"。

数据集用 JSON 数组表达，每个元素是一个租户上下文：

| 字段             | 说明                       | 缺省时回落到        |
| ---------------- | -------------------------- | ------------------- |
| `project_id`     | 该租户的项目 ID            | `K6_PROJECT_ID`     |
| `agent_id`       | 该租户下被调用的智能体 ID  | `K6_AGENT_ID`       |
| `token`          | 该租户的访问令牌           | `K6_TOKEN`          |
| `capability`     | 该租户下被调用的能力名     | `K6_CAPABILITY`     |
| `agent_base_url` | 该租户下 mock 智能体的地址 | `K6_AGENT_BASE_URL` |

```json
[
  {
    "project_id": "prj_...",
    "agent_id": "agt_...",
    "token": "eyJ...",
    "capability": "review_contract"
  }
]
```

传入方式二选一：`K6_TENANTS`（内联 JSON）或 `K6_TENANTS_FILE`（JSON 文件路径，
**优先级更高**——容器内跑时用文件更省事：把文件挂进容器即可，不必在命令行里转义 JSON）。

**轮转规则**：按**迭代号取模**（`__ITER % 租户数`），每个 VU 都会按序轮完全部租户，
因此各租户承载的流量是等分的，且**不依赖** VU 数与租户数是否整除。

> **规则 CP-12**：多租户压测的每个租户必须**持有自己的令牌**。
> 共用一枚令牌会让"跨租户隔离"这条结论完全失去意义——
> 平台按令牌解析主体，主体只有一个时，隔离路径根本没被走到。

> **文件形式的三个坑（`K6_TENANTS_FILE`）**：
>
> 1. **`k6/fs` 在官方镜像里没有**——`grafana/k6:latest`（k6 v2.4.0）不带这个扩展，
>    脚本里 `import { open } from "k6/fs"` 会直接以
>    `unknown dependency : k6/fs` 退出（**exit code 107**），
>    一个请求都还没发出去。可用的是 **`k6/experimental/fs`**。
> 2. **`k6/experimental/fs` 是异步的、且只能在 Init 上下文用**：
>    `open(path)` 返回的是 **Promise**，不能直接当字符串用，
>    必须 `await` 之后拿到 **File 对象**，再 `await file.stat()` / `await file.read(buffer)`，
>    最后自己用 `TextDecoder` 解码。脚本里的 `readTextFile()` 就是干这个的。
> 3. 因此读数据集必须放在 **顶层 `await`** 里（`const TENANTS = await resolveTenants();`），
>    不能塞进 VU 函数。

### 6.5 劣化口径（M5-3 / RL-06）

M5-3 的判据是"稳态下 **p99 不劣化超过 20%**"，RL-06 是它的红线形态。
"劣化"是**相对**概念，必须先有"基线"。基线的取法有三种，选错哪一种，
结论就没有意义：

| 取法           | 做法                                                                                 | 结论可信？                     |
| -------------- | ------------------------------------------------------------------------------------ | ------------------------------ |
| 跨机器         | 拿预发机今天的数字当基线                                                             | **不可信**（机器规格不同）     |
| 跨时段         | 拿上周的基线当今天的基线                                                             | **不可信**（配置与数据都变了） |
| **同机同时段** | 同一台机器、同一批租户、同一段脚本，先跑低到达率的对照段，紧接着跑目标到达率的负载段 | **可信**                       |

因此脚本提供**两段式**：`steady_baseline`（对照段）与 `steady_load`（负载段）。
用 `K6_SCENARIO=steady_pair` 一次跑完两段，负载段用 `startTime` 排在对照段之后；
两段各自打进**独立的 Trend 指标**（`visor_steady_baseline_duration` /
`visor_steady_load_duration`），`handleSummary` 据此算出：

```
degradation_pct = (负载段 p99 − 对照段 p99) / 对照段 p99 × 100%
```

判定线是 `K6_MAX_DEGRADATION_PCT`（默认 `20`）。

> **k6 的 threshold 表达不了相对劣化**——阈值只能跟绝对值比。
> 所以脚本把劣化**算出来**写进 `summary.json` 的 `steady_degradation`，
> 由 `apps/api/test/live/capacity.live-check.ts`（L-16）读出来断言 ≤ 20%。
> 单独用 `k6 run` 跑时，`stdout` 末行也会打印劣化百分比与 PASS / FAIL。

**对照段与负载段的绝对上限仍然各自受 RL-01 约束**（p99 < 500 ms）——
劣化合格但绝对值超标，同样是阻塞发布。

#### 对照段之前必须先预热（否则劣化结论是假绿）

**没有预热的对照段会把冷启动开销算进基线**，于是负载段的 p99 反而比对照段**低**，
劣化算出来是**负数**，判定"≤ 20%"自然通过——这是**假绿**，不是结论。

本轮实测就撞上了这个坑：第一轮对照段 600 次请求里有 **19 次失败（3.17%）**，
全部集中在开头几秒（首启连接池建立、JIT、连接预热），
对照段 p99 被拉到 **2647 ms**，负载段 p99 只有 **1285 ms**，
劣化算出 **−51.44%**——一个毫无意义的"通过"。

**冷启动开销必须被排除在测量窗口之外**，落法有两条：

| 落法                 | 做法                                                      | 评价                                     |
| -------------------- | --------------------------------------------------------- | ---------------------------------------- |
| **测量窗口外的预热** | 在 k6 启动**之前**先发一轮预热调用（每个智能体至少 1 次） | **推荐**：与 k6 完全解耦，预热不污染指标 |
| 段内预热             | 对照段开头丢弃前 N 秒                                     | 可行但要在分析侧做截断，容易忘           |

`apps/api/test/live/capacity.live-check.ts`（L-16）采用**第一条**：
预热阶段（CAP-LIVE-18）逐个智能体发一次调用，**用各自的幂等键**，
预热结束后才取"落库基线快照"并启动 k6。预热调用**不计入**任何测量口径。

> **预热失败要单独记数**：预热阶段每租户至少要成功 1 次，
> 否则说明该租户的智能体链路本身就是坏的（例如凭据不可达），
> 此时的压测数字没有意义——**先修环境，再压**。

---

## 7. 性能基线表

| 场景                                                    | 并发（VU） | 目标 p50 | 目标 p95 | 目标 p99      | 目标错误率 | 判定依据                                    |
| ------------------------------------------------------- | ---------- | -------- | -------- | ------------- | ---------- | ------------------------------------------- |
| 稳态读 `listCalls`                                      | 20         | < 80 ms  | < 150 ms | < 200 ms      | < 0.5%     | 建议值                                      |
| 稳态调用 `invokeAgent`                                  | 50         | < 200 ms | < 400 ms | **< 500 ms**  | < 1%       | **M2-1**（同步调用端到端 p99）              |
| 稳态 p99 劣化（负载段 vs 对照段）                       | —          | —        | —        | **≤ +20%**    | —          | **M5-3**（RL-06，相对指标）                 |
| 平台路由开销（平台侧 `duration_ms` 扣减智能体自报耗时） | —          | —        | —        | **< 50 ms**   | —          | **M2-2**                                    |
| `p99_latency_ms` SLO                                    | —          | —        | —        | **< 1000 ms** | —          | **M3-4**                                    |
| 注册链路端到端                                          | 10         | < 120 ms | < 200 ms | **< 300 ms**  | < 0.1%     | **M1-1**                                    |
| Manifest 校验                                           | —          | —        | —        | **< 50 ms**   | —          | **M1-2**（校验器口径）                      |
| Manifest 校验（端到端口径）                             | 10         | —        | < 50 ms  | **< 100 ms**  | < 0.1%     | 建议值（HTTP 层校验成本，含认证与网络往返） |
| 灰度分流偏差                                            | —          | —        | —        | —             | —          | **≤ ±2%**（M2-3，样本 ≥ 10000）             |
| 告警链路时延                                            | —          | —        | —        | —             | —          | **< 60 s**（M3-6）                          |
| 平台错误（`result='platform_error'`）占比               | —          | —        | —        | —             | **< 0.1%** | M1-10                                       |
| 智能体目录读（列表 `listProjectAgents`）                | 20         | < 30 ms  | < 60 ms  | **< 100 ms**  | < 0.1%     | 建议值（2026-12-17 首次实测回填）           |
| 智能体目录读（详情 `getAgent`）                         | 20         | < 30 ms  | < 60 ms  | **< 100 ms**  | < 0.1%     | 建议值（2026-12-17 首次实测回填）           |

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

### 7.2 稳态两段式实测记录（M5-3 / RL-06，2026-12-31）

由 `apps/api/test/live/capacity.live-check.ts` 在**本地档**跑出（3 租户 / 15 智能体 /
对照 5/s × 2 分钟 + 负载 25/s × 3 分钟）。完整报告见 `capacity/results/report.md`。

| 段     | 速率 | 时长  | 样本 | p50    | p95     | p99         | 错误率 |
| ------ | ---- | ----- | ---- | ------ | ------- | ----------- | ------ |
| 对照段 | 5/s  | 2 min | 601  | 215 ms | 642 ms  | **765 ms**  | 2.00%  |
| 负载段 | 25/s | 3 min | 4479 | 459 ms | 1726 ms | **2472 ms** | 0      |

| 判定项               | 口径                        | 实测                                                            | 结论                   |
| -------------------- | --------------------------- | --------------------------------------------------------------- | ---------------------- |
| **p99 相对劣化**     | 负载段 vs 对照段，上限 +20% | **+223.38%**（765 → 2472 ms）                                   | **SKIP**（本轮不作数） |
| 错误率（RL-03）      | 两段都 < 1%                 | 对照段 2.00%（12 次传输失败）/ 负载段 0%                        | **SKIP**（同上）       |
| **流水完整率**       | 落库 == 成功，平台拒绝 == 0 | 落库 **5068** == 成功 **5068**，平台拒绝 **0**，传输失败 **12** | **PASS**               |
| 每租户都有记录       | 每个租户 > 0                | 0:1799 / 1:1734 / 2:1535                                        | **PASS**               |
| 压测主机余量（前置） | 空闲内存 ≥ 15%、CPU ≤ 75%   | 空闲内存 **13.9%**、CPU 36.6%                                   | **SKIP**（前提不成立） |

> **这一轮的主机没有余量**（空闲物理内存 13.9%，系统已在换页），
> 所以 `CAP-LIVE-19` 判 **SKIP**，连带 `CAP-LIVE-15` / `CAP-LIVE-16` 也判 **SKIP**——
> 含义是"**这一轮判不出结论**"，**不是**"平台不达标"。
>
> 主机在换页时，时延数字反映的是**主机**而不是平台：
> 同一份代码在有余量的机器上和在换页的机器上，p99 能差好几倍。
> 把这种情况写成 FAIL 是冤枉平台，写成 PASS 是自欺欺人。
>
> **流水完整率那一行是 PASS**，因为它比的是**计数**不是**时延**，
> 主机再忙也不会改变"成功请求有没有落库"这个事实。

> **传输层失败 12 次**：全部是对照段里的 `status === 0`（请求**没到平台**，
> `dial: i/o timeout`），发生在 k6 容器 → Windows 宿主的 NAT 路径上。
> 它属于**可用性**（RL-03 / RL-07），**不属于流水完整率**（RL-09）——
> 这两件事混在一起，就会把一个网络问题报成平台的数据完整性缺陷。
>
> 对照段的错误率 2.00% **全部**来自这 12 次传输失败，平台侧错误为 **0**。

> **本地档跑不出 M5-3 的结论**，这是设计如此：本地档的验收环境是 `staging`，
> 而 §6.4 的阻塞项"压测环境与生产规格不一致"仍然成立。
> M5-3 的正式结论必须在**预发**（规格 ≥ 生产的 70%）跑出，见 §9.2。
> 该缺口已按规则 OQ-01 登记为 **[OI-10](../open-issues.md)**（未裁决）：
> 预发档 / 生产规格等价环境 / 分级结论三选一——**裁决前，本地档的数字只作脚本自检记录**。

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

# 多租户数据集（文件形式；容器内跑时把文件挂进去即可）
k6 run --env K6_BASE_URL=http://localhost:8080 \
       --env K6_TENANTS_FILE=./capacity/tenants.json \
       --env K6_SCENARIO=steady_read \
       capacity/k6-agentvisor.js

# 稳态两段式：对照段 + 负载段（一次跑完，产出劣化结论）
# 注意：负载段速率必须高于对照段（本地档取 5 倍台阶：5/s → 25/s），
# 否则两段速率相同、量到的只是噪声，RL-06 的判定会变成假绿。
k6 run --env K6_BASE_URL="$BASE_URL" \
       --env K6_TENANTS_FILE=./capacity/tenants.json \
       --env K6_BASELINE_RATE=5 --env K6_BASELINE_DURATION=2m \
       --env K6_LOAD_RATE=25   --env K6_LOAD_DURATION=3m --env K6_LOAD_START=2m \
       --env K6_SUMMARY_TREND_STATS="p(50),p(95),p(99),min,avg,max" \
       --env K6_SCENARIO=steady_pair \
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

> `K6_SUMMARY_TREND_STATS="p(50),p(95),p(99),min,avg,max"` **必须显式点名**——
> k6 的默认统计里没有 `p(99)`，而 §7 的判定口径就是 p99。
> 容器内跑的写法见 [`capacity/README.md`](../../capacity/README.md)。

### 9.2 三档执行环境

| 档位 | 环境                                   | 负载                                                                                                                                                          | 数据集规模                     | 目的                                    | 产物                                                 |
| ---- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------- | ---------------------------------------------------- |
| 本地 | docker compose（`PLATFORM_ENV=local`） | `K6_SCENARIO=steady_pair`：对照 5/s × 2 分钟 + 负载 **25/s** × 3 分钟                                                                                         | 3 租户 / 15 智能体 / 1 能力    | 脚本自检 + 劣化口径自检，阈值失败即报错 | `results/summary.json`                               |
| CI   | CI 容器                                | 默认只跑 **k6 脚本静态自检**（KT-1~KT-8，见 `tools/contract-check/check_k6_script.py`）；完整容量实测需预发环境，由发布流水线触发 `AGENTVISOR_RUN_CAPACITY=1` | —                              | 每次 PR 的**脚本形状**守卫              | 作业日志                                             |
| 预发 | 预发集群（规格 ≥ 生产 70%）            | `all`（M1 三场景 + 稳态读/稳态调用）+ `steady_pair`，到达率按 §4 预发档 500/s                                                                                 | 20 租户 / 500 智能体 / 10 能力 | **验收级**压测，留档                    | `results/raw.json` + `results/summary.json` + 结论表 |

> **本地档的租户数为什么是 3**：§4 的开发档就是"3 租户 / 20 智能体"。
> 脚本的多租户轮转按迭代取模，**租户数 ≥ 2** 才能覆盖到轮转路径；
> 取 3 是为了同时验证"轮转"与"不整除"两种情形。

> **本地档的负载为什么是 25/s 而不是 5/s**：§6.5 说"负载段速率必须高于对照段"，
> 否则量到的只是噪声。取 **5 倍台阶**（5/s → 25/s）既能真正检验劣化口径，
> 又不至于把笔记本压垮——验收级的 500/s 在预发档（§4 预发档）。
> 与此同时，**限流上限必须按这个速率反推**（§6.3 CT-P-01）：
> 25/s 落在 3 个租户上 ≈ 每项目 8.3 次/秒 ≈ **每分钟 500 次**，
> 默认的项目级 100 次/分钟**必然**触发 `10006`，
> 测出来的那就变成"限流器的节流曲线"而不是"平台的时延曲线"。
> L-16 因此把 `RATE_LIMIT_PROJECT_QPS` / `RATE_LIMIT_AGENT_QPS` 都抬到 `100000`。

> **本地档的耗时预期**：两段式合计约 **5 分钟**（对照 2m + 负载 3m），
> 加上 M1 三个场景、预热、以及建数与收尾，单次完整实测约 **12 分钟**。
> 跑之前先把 `capacity/results/` 里的旧 `summary-*.json` 清掉——
> 陈旧产物会被误读成"这次跑出来的结论"（见 §9.3）。
>
> **跑之前先看主机余量**：`CAP-LIVE-19` 会在开跑前采样空闲物理内存与 CPU 占用。
> 主机在换页时，时延数字反映的是**主机**而不是平台——
> 这种情况下的劣化结论**不作数**（判 `SKIP`）。
> 想拿一个有意义的时延结论，先把机器上的其它负载腾干净（见 §7.2 的实测记录）。

> **CI 档为什么只跑静态自检**：完整容量实测需要**被压的真实平台栈**（API + PG + Redis + MinIO）
> 和 `grafana/k6` 镜像，CI 的常规作业不具备这些前置；
> 把一次"跑不起来必然红"的作业写进 CI 是自欺欺人。
> 因此 CI 守的是**脚本形状与基线一致性**（静态、秒级、每次 PR 都跑），
> 真实负载由预发档承担。

### 9.3 报告产物

| 产物                   | 内容                                                                      | 存放                                    |
| ---------------------- | ------------------------------------------------------------------------- | --------------------------------------- |
| `results/raw.json`     | k6 逐请求明细                                                             | 发布归档目录，随发布单编号命名          |
| `results/summary.json` | 指标聚合（p50/p95/p99、错误率、checks）+ `steady_degradation`（劣化对比） | 同上                                    |
| 性能基线回填表         | §7 各行实测值与判定                                                       | 本文档 §7（版本化更新）                 |
| SLI 回填值             | SLI-01 / SLI-02 的压测期实测                                              | [SLO 与观测](./observability-slo.md) §3 |
| 对账结果               | 请求数 vs `call_records` 落库数（M2-9）                                   | 发布归档目录                            |

> **产物必须带"新鲜度"，否则旧结论会被当成新结论**：k6 每次运行都会在
> `summary-*.json` 里写一个 `generated_at` 时间戳。
> L-16 在跑之前**先删掉**对应的旧 `summary-*.json`，跑完之后再断言
> `generated_at` **晚于**本次启动时刻——不满足就直接判 FAIL。
> 没有这一步，一次跑挂了的场景会**沿用上一轮的 summary**，
> 于是"跑挂了"被报成"跑通了"（假绿）。

> **对账要比"成功数"，不是"请求数"**：调用链路上有若干**在落库之前**就被拒的分支
> （限流 `10006`、超配额 `40007`、并发超限 `30006`、参数非法 `10001`……），
> 这些请求**不会**产生 `call_records`。所以正确的对账口径是：
> **成功数 ⊆ 落库数**，且**没有"请求发出但没落库"的提前拒绝**；
> 拿"请求总数 == 落库数"去比，限流一开就会误报流水不完整。
> L-16 因此让 k6 单独计数**成功次数**（`visor_steady_*_success_calls`），
> 并按**租户分组**统计落库增量（见 §9.4）。

### 9.4 对账查询

> **标题更正**：本节此前叫"对账脚本"，但它是一段**内联 SQL**，不是脚本文件。
> 叫"脚本"会让读者以为存在一个可执行文件并去找它——找不到就以为对账没有实现。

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

**这条查询查不出什么**（避免误读）：它只数了**落库侧**的行，
`rows_in_window` 是分母而不是"请求数"——请求数在 k6 侧，
两边**没有自动比对**。要判 M2-9（流水完整率 100%）必须把 k6 的请求总数
与这里的 `rows_in_window` 拉平了比，跨两份产物做对账。

**多租户压测的对账必须按租户分组**：单租户口径的总数会把"某个租户一条都没落库"
这种情况平均掉。按租户分组的流水计数：

```sql
SELECT
    tenant_id,
    project_id,
    count(*) AS rows_in_window,
    count(*) FILTER (WHERE result = 'success') AS success_rows
FROM call_records
WHERE tenant_id IN ('tn_00000000000000000000000000')
  AND call_kind <> 'debug'
  AND started_at >= now() - interval '30 minutes'
GROUP BY tenant_id, project_id
ORDER BY tenant_id;
```

**对账要用"增量"而不是"窗口绝对值"**：压测开始前先拍一张**基线快照**
（同一套 SQL 跑一次，记下每租户的条数），压测结束后再拍一张，
**两者的差**才是这次压测落库的条数。直接用窗口绝对值去比，
会把"压测之前就有的流水"算进来。

> **每个租户都要 > 0**：只要有一个租户的增量是 0，就说明**它的路由路径没被走到**
> （令牌没生效、智能体没注册上、轮转把流量分给了别人），
> 此时"整体流水完整率 100%"没有意义——分母是错的。
> L-16 的 CAP-LIVE-17 因此逐租户断言"增量 > 0"。

灰度命中分布的**另一个**分组口径（按 `version_id` 统计权重命中）见
[SLO 与观测 §2.7 的 SLI-06](./observability-slo.md)——两者查的是不同的东西，不要混用。

---

## 10. 落地检查清单

- [ ] 假设表中的"建议值"已用实测值回填，或已记录保留理由。
- [ ] 压测前限流已放开（`projects.settings.rate_limits`），未出现 `10006` 截断。
- [ ] 压测前 Redis **真实可达**（`redis-cli ping` 通过），否则限流计数会抛错导致全灭（CT-P-07）。
- [ ] **对照段之前已做预热**，预热不计入测量窗口（见 §6.5）；否则劣化可能是假绿。
- [ ] 预发规格 ≥ 生产 70%（M5-4 阻塞项）。
- [ ] 多租户数据集已就位（`K6_TENANTS_FILE` 或 `K6_TENANTS`），且**每个租户持有自己的令牌**（CP-12）。
- [ ] 负载段速率 **> 对照段**速率（本地档 5/s → 25/s），否则劣化口径形同虚设。
- [ ] 稳态两段式已执行：`summary.json` 里有 `steady_degradation` 对象，劣化 ≤ 20%（M5-3 / RL-06）。
- [ ] **压测主机有余量**（`CAP-LIVE-19`：空闲内存 ≥ 15%、CPU ≤ 75%）；否则时延类结论只能判 **SKIP**（本轮不作数），**不得**当成 FAIL，也**不得**当成 PASS。
- [ ] 报告里**显眼**地列出了本轮判不出结论的断言编号与原因（AC-26 / AC-27）。
- [ ] `K6_SUMMARY_TREND_STATS` 已显式点名 `p(99)`（否则拿不到判定口径）。
- [ ] `summary-*.json` 已确认是**本次**产物（`generated_at` 新鲜），不是上一轮的残留。
- [ ] §6.2 的七个场景全部执行，阈值全部通过。
- [ ] §7 性能基线表逐行判定通过，§8 红线**零触发**。
- [ ] 流水完整率 100%（M2-9），且**按租户分组**对账过（见 §9.4），**每个租户增量 > 0**。
- [ ] 指标 series 数在租户配额内（O-18）。
- [ ] 压测报告已归档，发布单引用其编号。
