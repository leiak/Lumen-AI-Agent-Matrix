# 配置与环境变量清单

> AgentVisor 平台**全部环境变量与配置项**的唯一真源。任何代码、部署清单、文档中出现的环境变量名，必须与本文档一致；新增或改名必须先改本文档，再改代码。

**真源状态**：本文档是**平台环境变量名、类型、默认值、必填性、来源与生效范围**的唯一真源。运行时限流默认值与保留期的**业务可配值**另存于数据库 `platform_settings` 表（见 [DDL](../data/database-ddl.sql)），本文档只承载**进程级**配置。

## 相关

- [术语表与命名约定](../glossary.md) —— 术语、ID 前缀、枚举值的唯一真源
- [数据库 DDL](../data/database-ddl.sql) —— `platform_settings` 表（限流默认值 / 告警默认规则 / 保留期）
- [错误码真源](../contracts/error-codes.yaml) —— `10006` / `40007` / `50007` 等与配置相关的码
- [观测性规范](../platform/observability.md) —— 指标目录、标签闭集、保留期
- [密钥管理](../engineering/secrets-management.md) —— 敏感变量的来源与轮换
- [本地开发环境](../engineering/local-dev.md) —— docker compose 下的取值
- [部署拓扑](../engineering/deployment-topology.md) —— 生产形态下的注入方式

---

## 0. 通用约定

### 0.1 命名与分组

| 规则 | 说明                                                                                                                                                                                   |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 命名 | 全大写 + 下划线，前缀表示子系统                                                                                                                                                        |
| 分组 | `PLATFORM_` / `DATABASE_` / `REDIS_` / `TEMPORAL_` / `OTEL_` / `PROMETHEUS_` / `LOKI_` / `S3_` / `KMS_` / `AUTH_` / `RATE_LIMIT_` / `LOG_` / `EVENT_BUS_` / `EVENT_STREAM_` / `ALERT_` |
| 布尔 | 取值仅 `true` / `false`（小写），解析失败按 `false` 处理并打 WARN 日志                                                                                                                 |
| 数值 | 整数不加单位；时长统一 `_MS` / `_SEC` / `_DAYS` / `_HOURS` 后缀                                                                                                                        |
| 敏感 | 标 ⛔ 的变量**禁止**写入仓库、镜像、Helm values 明文、K8s ConfigMap                                                                                                                    |
| 长度 | 字符串超过 512 字符一律拒绝加载（防止误粘大段内容）                                                                                                                                    |

### 0.2 来源标注

| 标记         | 含义                                                  | 装载方式                                      |
| ------------ | ----------------------------------------------------- | --------------------------------------------- |
| **默认**     | 代码内置默认值，可省略                                | 无需注入                                      |
| **环境**     | 由部署环境注入（K8s Secret / 环境变量 / 本地 `.env`） | 部署系统                                      |
| **密钥服务** | 只从密钥服务（Vault / KMS）取得，不落配置文件         | Vault Agent / CSI Driver 注入为文件或环境变量 |
| **数据库**   | 值由 `platform_settings` 表承载，进程启动时读入快照   | PostgreSQL                                    |

> **规则 CF-01**：标 **密钥服务** 的变量，在本地开发环境允许用 `docker-compose` 的 `.env` 覆盖以降低门槛；staging / prod **禁止**，必须走密钥服务。
>
> **规则 CF-02**：进程启动时做**必填校验**。缺失任一必填变量 → 打印全部缺失项后 **fail fast 退出（退出码 2）**，不做"带病启动"。
>
> **规则 CF-03**：**敏感变量的值在任何日志、错误包络、审计事件、调用记录中都不得出现**；只允许记录 `key_prefix` 或引用 ID。
>
> **规则 CF-04**：配置变更走配置管理变更单，改动本文档后必须同步部署清单；CI 校验"代码中读取的变量名 ⊆ 本文档声明的变量名"。

### 0.3 生效范围取值

| 取值         | 含义                                                                   |
| ------------ | ---------------------------------------------------------------------- |
| `全进程`     | 所有进程共享（通常是启动即读、运行期不变）                             |
| `api`        | 仅 HTTP API 服务                                                       |
| `注册服务`   | 智能体注册 / 校验 / 生命周期                                           |
| `数据访问层` | 仓储与连接池                                                           |
| `调用服务`   | 智能体调用与转发                                                       |
| `适配器`     | `contract_mode=adapted` 的协议适配层                                   |
| `编排服务`   | DSL 校验与 Temporal 提交                                               |
| `任务服务`   | 异步任务轮询与回收                                                     |
| `可观测组件` | OTel Collector / Prometheus / Loki 侧代理                              |
| `事件发布`   | Outbox 投递器（`worker-outbox`）：读 `event_outbox` 表并转发到事件总线 |
| `告警引擎`   | 告警评估 worker（`worker-alert`）：规则求值、去抖、状态流转与通知      |

---

### 0.4 Node 运行时变量（**非平台前缀**）

这一组变量**不是平台自己定义的**，而是 **Node.js 运行时**读取的——
它们没有 `PLATFORM_` / `AUTH_` 之类的平台前缀，但**必须**由部署清单显式设置，
否则平台会带病运行（见规则 CF-17）。

| 变量名               | 类型 | 默认值           | 作用                                                                                    |
| -------------------- | ---- | ---------------- | --------------------------------------------------------------------------------------- |
| `UV_THREADPOOL_SIZE` | int  | `4`（Node 默认） | libuv 线程池大小。**argon2id 哈希在此线程池上执行**，调大它可显著降低并发哈希的排队时延 |

**规则 CF-17**：`UV_THREADPOOL_SIZE` 在 **staging / prod 必须 ≥ 16**（且与容器 CPU 配额匹配，
上限建议取 `min(4 × CPU核数, 64)`）。缺省值（4）会让 argon2id 的并发哈希排队——
本地实测 10 个并发 argon2id 哈希在默认线程池下墙钟 **593 ms**，
`UV_THREADPOOL_SIZE=16` 时降到 **404 ms**（-32%）。

**为什么这一条要单独立规则**：Agent Key 的哈希是注册链路的**必经步骤**，
而 argon2id 的成本参数是**固定的**（`m=64MiB, t=3, p=1`，OWASP 推荐区间，见
[安全与凭据](../security/auth-security.md)）——
**参数不能为了性能而调低**，所以唯一的余量就在线程池上。
这条规则因此是"密钥强度不可让步"与"注册时延 SLO"两个约束的**交点**，
必须显式写在清单里，否则部署时很容易漏掉（Node 不会为它发任何警告）。

> **不写进代码的原因**：`UV_THREADPOOL_SIZE` 必须在 **进程启动前**由环境设置，
> Node 只在初始化线程池时读一次——运行期再设无效。
> 因此它属于**部署清单**（compose / Helm values / K8s manifest）的职责，不进 `config` 模块。

---

## 1. `PLATFORM_` —— 平台通用

| 变量名                             | 类型   | 默认值                        | 必填                  | 作用                                                                                                                                                                                                                                                                                                                          | 生效范围          |
| ---------------------------------- | ------ | ----------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `PLATFORM_ENV`                     | string | `local`                       | 是                    | 运行环境：`local` / `dev` / `test` / `staging` / `prod`                                                                                                                                                                                                                                                                       | 全进程            |
| `PLATFORM_HOST`                    | string | `0.0.0.0`                     | 否                    | HTTP 监听地址                                                                                                                                                                                                                                                                                                                 | api               |
| `PLATFORM_PORT`                    | int    | `8080`                        | 否                    | HTTP 监听端口                                                                                                                                                                                                                                                                                                                 | api               |
| `PLATFORM_PUBLIC_URL`              | string | `http://localhost:8080`       | `staging`/`prod` 必填 | 平台对外基础地址，用于生成 `poll_url`、SSE 端点与回调                                                                                                                                                                                                                                                                         | api               |
| `PLATFORM_INSTANCE_ID`             | string | 容器 hostname                 | 否                    | 实例标识，写入 OTel resource 与日志 `service.instance.id`                                                                                                                                                                                                                                                                     | 全进程            |
| `PLATFORM_REQUEST_TIMEOUT_MS`      | int    | `30000`                       | 否                    | 平台自身处理请求的默认上限（**不含**智能体执行时间）                                                                                                                                                                                                                                                                          | api               |
| `PLATFORM_MAX_PAYLOAD_BYTES`       | int    | `1048576`                     | 否                    | 请求体上限，超限返回 `10007`；默认与 `platform_settings.rate_limits.default.max_payload_bytes` 一致                                                                                                                                                                                                                           | api               |
| `PLATFORM_RESULT_INLINE_MAX_BYTES` | int    | `262144`                      | 否                    | 任务结果内联上限，超过落对象存储并写 `{"__ref":"s3://..."}`（C-56）                                                                                                                                                                                                                                                           | 任务服务          |
| `PLATFORM_TASK_MAX_HOURS`          | int    | `24`                          | 否                    | 异步任务最长执行时限，超过置 `timeout` 并返回 `30009`（C-56）                                                                                                                                                                                                                                                                 | 任务服务          |
| `PLATFORM_TASK_POLLER_ENABLED`     | bool   | `true`                        | 否                    | 是否在 **api 进程内**轮询执行异步任务。本地为 `true`（任务服务与 api 同进程）；生产由 `worker-task` 承担时 api 侧置 `false`，否则长任务会占用 api 的资源（[部署拓扑 §1](../engineering/deployment-topology.md)）                                                                                                              | 任务服务          |
| `PLATFORM_TASK_POLL_BATCH_SIZE`    | int    | `50`                          | 否                    | 任务轮询器每轮**每个租户**最多取多少条 `pending` 任务；批量越大吞吐越高，但单轮占用连接池的时间也越长                                                                                                                                                                                                                         | 任务服务          |
| `PLATFORM_TASK_POLL_INTERVAL_SEC`  | int    | `1`                           | 否                    | 异步任务**轮询周期**（秒）。`api` 进程内的轮询是**硬编码**的 1 秒（本地形态，任务量小）；生产由 `worker-task` 独立 Deployment 承担时，这个进程**没有别的旋钮**——周期直接决定"受理 → 执行"的延迟与数据库的轮询压力。**只作用于 `worker-task`**：`PLATFORM_TASK_POLLER_ENABLED` 管不到它（那个开关只决定 api 进程内要不要轮询） | 任务服务          |
| `PLATFORM_RETENTION_BATCH_SIZE`    | int    | `10000`                       | 否                    | 保留期清理作业**每批**最多删除多少行（一批一个事务）。批量太大会长事务撑爆 WAL 并锁住整张表，太小则往返次数过多；默认 10000 与 [保留期与脱敏 §4.3](../security/data-retention-and-masking.md) 的骨架一致                                                                                                                      | 清理作业          |
| `PLATFORM_PAGE_SIZE_DEFAULT`       | int    | `20`                          | 否                    | 分页默认 `page_size`                                                                                                                                                                                                                                                                                                          | api               |
| `PLATFORM_PAGE_SIZE_MAX`           | int    | `200`                         | 否                    | 分页 `page_size` 上限                                                                                                                                                                                                                                                                                                         | api               |
| `PLATFORM_TENANT_SETTING`          | string | `app.tenant_id`               | 否                    | RLS 租户变量名，数据访问层借出连接后执行 `SELECT set_config('<该变量>', $1, true)`（C-10，事务内局部作用域）                                                                                                                                                                                                                  | 数据访问层        |
| `PLATFORM_DEFAULT_ENVIRONMENT`     | string | `dev`                         | 否                    | Manifest 未声明环境时的默认环境名                                                                                                                                                                                                                                                                                             | 注册服务          |
| `PLATFORM_AUTO_CREATE_ENVIRONMENT` | bool   | `true`                        | 否                    | 目标环境不存在时是否自动创建；关闭后返回 `20009`                                                                                                                                                                                                                                                                              | 注册服务          |
| `PLATFORM_SHUTDOWN_GRACE_MS`       | int    | `15000`                       | 否                    | 优雅停机等待时长，超时强制退出                                                                                                                                                                                                                                                                                                | 全进程            |
| `PLATFORM_FEATURES_ADAPTER`        | bool   | `true`                        | 否                    | 是否启用 `contract_mode=adapted`（ADR-0007）；关闭后注册 `adapted` 返回 `20015`                                                                                                                                                                                                                                               | 适配器            |
| `PLATFORM_ADAPTER_RUNTIME_URL`     | string | `http://adapter-runtime:8080` | 否                    | 适配器宿主的内部地址（ADR-0019）。平台侧（`api` / `worker-task`）用它发起内部 RPC；**不对外暴露**，也不进对外 OpenAPI（C-59）                                                                                                                                                                                                 | api / worker-task |
| `PLATFORM_FEATURES_ORCHESTRATION`  | bool   | `true`                        | 否                    | 是否启用编排定义与提交（ADR-0004）；关闭后 `run` 返回 `50008`                                                                                                                                                                                                                                                                 | 编排服务          |
| `PLATFORM_FEATURES_DEBUG`          | bool   | `true`                        | 否                    | 是否启用 debug 调用接口；**非** `dev`/`test` 环境恒返回 `40005`（C-60）                                                                                                                                                                                                                                                       | api               |
| `PLATFORM_METRIC_QUERY_ENABLED`    | bool   | `true`                        | 否                    | 是否启用 `metric_query` 服务（对外指标查询的唯一入口，C-30）                                                                                                                                                                                                                                                                  | 可观测组件        |
| `PLATFORM_HEALTH_PROBE_TIMEOUT_MS` | int    | `3000`                        | 否                    | 主动健康探测的超时上限（毫秒）；health-heartbeat §5 的探测超时默认 3 秒                                                                                                                                                                                                                                                       | 注册服务          |

---

## 2. `DATABASE_` —— PostgreSQL 16

| 变量名                                 | 类型   | 默认值       | 必填                     | 作用                                                                  | 生效范围   |
| -------------------------------------- | ------ | ------------ | ------------------------ | --------------------------------------------------------------------- | ---------- |
| `DATABASE_URL`                         | string | —            | 与分项变量二选一         | 完整连接串，优先级高于分项变量                                        | 数据访问层 |
| `DATABASE_HOST`                        | string | `postgres`   | 与 `DATABASE_URL` 二选一 | 数据库主机                                                            | 数据访问层 |
| `DATABASE_PORT`                        | int    | `5432`       | 否                       | 数据库端口                                                            | 数据访问层 |
| `DATABASE_NAME`                        | string | `agentvisor` | 否                       | 数据库名                                                              | 数据访问层 |
| `DATABASE_USER`                        | string | `visor_app`  | 否                       | 应用角色；**必须是 `NOSUPERUSER NOBYPASSRLS`**，否则 RLS 失效（C-10） | 数据访问层 |
| `DATABASE_PASSWORD`                    | string | —            | ⛔ 是                    | 应用角色口令。来源：**密钥服务**                                      | 数据访问层 |
| `DATABASE_POOL_MIN`                    | int    | `2`          | 否                       | 连接池最小连接数                                                      | 数据访问层 |
| `DATABASE_POOL_MAX`                    | int    | `20`         | 否                       | 连接池最大连接数；必须 ≤ PostgreSQL `max_connections` 的 60%          | 数据访问层 |
| `DATABASE_SSL`                         | string | `disable`    | `staging`/`prod` 必填    | `disable` / `require` / `verify-full`                                 | 数据访问层 |
| `DATABASE_STATEMENT_TIMEOUT_MS`        | int    | `5000`       | 否                       | 单条语句超时，超时映射为 `50004`                                      | 数据访问层 |
| `DATABASE_LOCK_TIMEOUT_MS`             | int    | `10000`      | 否                       | 锁等待超时                                                            | 数据访问层 |
| `DATABASE_MIGRATION_LOCK_TIMEOUT_MS`   | int    | `60000`      | 否                       | 迁移 Job 等待 advisory lock 的上限                                    | 迁移 Job   |
| `DATABASE_MIGRATION_ADVISORY_LOCK_KEY` | int    | `771122`     | 否                       | 迁移互斥锁键，保证多副本只跑一个迁移                                  | 迁移 Job   |

> **规则 CF-05**：应用连接角色**不得**是超级用户，也**不得**带 `BYPASSRLS`。PostgreSQL 规定超级用户始终绕过 RLS，即使表上 `FORCE ROW LEVEL SECURITY`。
>
> **规则 CF-06**：`DATABASE_POOL_MAX` 与连接池借出后的 `SET LOCAL` 事务边界必须同时成立——`SET LOCAL` 只在事务内生效，借出连接后必须开启事务。

---

## 3. `REDIS_` —— 限流 / 缓存 / 会话

| 变量名                     | 类型   | 默认值   | 必填                  | 作用                                 | 生效范围   |
| -------------------------- | ------ | -------- | --------------------- | ------------------------------------ | ---------- |
| `REDIS_URL`                | string | —        | 与分项变量二选一      | 完整连接串                           | 数据访问层 |
| `REDIS_HOST`               | string | `redis`  | 与 `REDIS_URL` 二选一 | 主机                                 | 数据访问层 |
| `REDIS_PORT`               | int    | `6379`   | 否                    | 端口                                 | 数据访问层 |
| `REDIS_PASSWORD`           | string | —        | ⛔ 条件               | 口令。来源：**密钥服务**             | 数据访问层 |
| `REDIS_DB`                 | int    | `0`      | 否                    | 逻辑库编号                           | 数据访问层 |
| `REDIS_KEY_PREFIX`         | string | `visor:` | 否                    | 键前缀，便于与其他环境共用实例时隔离 | 数据访问层 |
| `REDIS_TLS`                | bool   | `false`  | 否                    | 是否启用 TLS                         | 数据访问层 |
| `REDIS_POOL_SIZE`          | int    | `20`     | 否                    | 连接池大小                           | 数据访问层 |
| `REDIS_CONNECT_TIMEOUT_MS` | int    | `2000`   | 否                    | 建连超时                             | 数据访问层 |

> Redis 不可用时，限流判定降级为**拒绝**（fail-closed）并打 `50002` 告警；**不得**降级为放行。

---

## 4. `TEMPORAL_` —— 编排引擎（ADR-0004）

| 变量名                         | 类型   | 默认值                     | 必填    | 作用                                         | 生效范围 |
| ------------------------------ | ------ | -------------------------- | ------- | -------------------------------------------- | -------- |
| `TEMPORAL_ADDRESS`             | string | `temporal:7233`            | 是      | Temporal Frontend 地址                       | 编排服务 |
| `TEMPORAL_NAMESPACE`           | string | `agentvisor`               | 是      | 命名空间                                     | 编排服务 |
| `TEMPORAL_TASK_QUEUE`          | string | `agentvisor-orchestration` | 是      | Worker 任务队列名                            | 编排服务 |
| `TEMPORAL_TLS`                 | bool   | `false`                    | 否      | 是否启用 TLS                                 | 编排服务 |
| `TEMPORAL_API_KEY`             | string | —                          | ⛔ 条件 | 认证令牌。来源：**密钥服务**                 | 编排服务 |
| `TEMPORAL_CLIENT_TIMEOUT_MS`   | int    | `10000`                    | 否      | gRPC 客户端超时                              | 编排服务 |
| `TEMPORAL_WORKFLOW_TIMEOUT_MS` | int    | `86400000`                 | 否      | 单次编排执行上限（默认 24h，与任务上限对齐） | 编排服务 |
| `TEMPORAL_START_TIMEOUT_MS`    | int    | `10000`                    | 否      | 提交 workflow 的等待上限，超时返回 `50008`   | 编排服务 |
| `TEMPORAL_POLL_INTERVAL_MS`    | int    | `2000`                     | 否      | 轮询执行态镜像的间隔                         | 编排服务 |
| `TEMPORAL_MAX_HISTORY_EVENTS`  | int    | `5000`                     | 否      | 单次执行保留的历史事件数                     | 编排服务 |

> **规则 CF-07**：平台**只**通过 Temporal 提交与查询编排，自身不实现调度器（ADR-0004）。Temporal 不可用时 `run` 返回 `50008`，查询接口返回只读镜像。

---

## 5. `OTEL_` —— 链路与遥测

| 变量名                          | 类型   | 默认值                       | 必填    | 作用                                                          | 生效范围   |
| ------------------------------- | ------ | ---------------------------- | ------- | ------------------------------------------------------------- | ---------- |
| `OTEL_SERVICE_NAME`             | string | `agentvisor-platform`        | 是      | OTel service.name                                             | 全进程     |
| `OTEL_EXPORTER_OTLP_ENDPOINT`   | string | `http://otel-collector:4317` | 是      | OTLP 上报端点                                                 | 可观测组件 |
| `OTEL_EXPORTER_OTLP_PROTOCOL`   | string | `grpc`                       | 否      | `grpc` / `http/protobuf`                                      | 可观测组件 |
| `OTEL_EXPORTER_OTLP_HEADERS`    | string | —                            | ⛔ 条件 | OTLP 认证头。来源：**密钥服务**                               | 可观测组件 |
| `OTEL_EXPORTER_OTLP_TIMEOUT_MS` | int    | `10000`                      | 否      | 上报超时                                                      | 可观测组件 |
| `OTEL_TRACES_SAMPLER`           | string | `parentbased_traceidratio`   | 否      | 采样器类型                                                    | 可观测组件 |
| `OTEL_TRACES_SAMPLER_ARG`       | string | `1.0`                        | 否      | 采样率，`prod` 建议 ≤ `0.1`                                   | 可观测组件 |
| `OTEL_PROPAGATORS`              | string | `tracecontext,baggage`       | 否      | 传播器；**必须包含 `tracecontext`**（C-09）                   | 全进程     |
| `OTEL_RESOURCE_ATTRIBUTES`      | string | —                            | 否      | 资源属性，含 `service.version`、`deployment.environment.name` | 全进程     |
| `OTEL_LOG_LEVEL`                | string | `info`                       | 否      | OTel 自身日志级别                                             | 可观测组件 |

> **规则 CF-08**：W3C `traceparent` 是链路传播的唯一权威。`OTEL_PROPAGATORS` 中缺少 `tracecontext` 时进程启动失败。

---

## 6. `PROMETHEUS_` —— 指标存储（remote-write）

| 变量名                               | 类型   | 默认值                                | 必填 | 作用                             | 生效范围   |
| ------------------------------------ | ------ | ------------------------------------- | ---- | -------------------------------- | ---------- |
| `PROMETHEUS_REMOTE_WRITE_URL`        | string | `http://prometheus:9090/api/v1/write` | 是   | 平台自身指标的 remote-write 地址 | 可观测组件 |
| `PROMETHEUS_QUERY_URL`               | string | `http://prometheus:9090`              | 是   | `metric_query` 的查询后端        | 可观测组件 |
| `PROMETHEUS_TENANT_HEADER`           | string | `X-Scope-OrgID`                       | 否   | 多租户后端的租户头名             | 可观测组件 |
| `PROMETHEUS_REMOTE_WRITE_BATCH_SIZE` | int    | `1000`                                | 否   | 批量条数                         | 可观测组件 |
| `PROMETHEUS_QUERY_TIMEOUT_MS`        | int    | `5000`                                | 否   | 查询超时                         | 可观测组件 |
| `PROMETHEUS_QUERY_MAX_RANGE_SEC`     | int    | `86400`                               | 否   | 单次查询最大时间跨度             | 可观测组件 |

> **规则 CF-09**：Prometheus 查询端点**不直接对租户暴露**。对外一律经 `metric_query` 服务并强制注入 `tenant_id` 过滤（C-30）。

---

## 7. `S3_` —— 对象存储

| 变量名                 | 类型   | 默认值               | 必填  | 作用                            | 生效范围 |
| ---------------------- | ------ | -------------------- | ----- | ------------------------------- | -------- |
| `S3_ENDPOINT`          | string | `http://minio:9000`  | 是    | 对象存储端点                    | 任务服务 |
| `S3_REGION`            | string | `us-east-1`          | 否    | 区域                            | 任务服务 |
| `S3_BUCKET`            | string | `agentvisor-results` | 是    | 大结果桶                        | 任务服务 |
| `S3_ACCESS_KEY_ID`     | string | —                    | ⛔ 是 | 访问密钥 ID。来源：**密钥服务** | 任务服务 |
| `S3_SECRET_ACCESS_KEY` | string | —                    | ⛔ 是 | 访问密钥。来源：**密钥服务**    | 任务服务 |
| `S3_FORCE_PATH_STYLE`  | bool   | `true`               | 否    | 使用路径风格寻址（MinIO 兼容）  | 任务服务 |
| `S3_TLS_VERIFY`        | bool   | `true`               | 否    | 校验服务端证书                  | 任务服务 |
| `S3_PRESIGN_TTL_SEC`   | int    | `900`                | 否    | 预签名 URL 有效期               | 任务服务 |
| `S3_UPLOAD_TIMEOUT_MS` | int    | `30000`              | 否    | 上传超时                        | 任务服务 |

---

## 8. `KMS_` —— 密钥服务（信封加密）

| 变量名                      | 类型   | 默认值              | 必填         | 作用                                                        | 生效范围 |
| --------------------------- | ------ | ------------------- | ------------ | ----------------------------------------------------------- | -------- |
| `KMS_PROVIDER`              | string | `vault`             | 是           | `vault` / `local`（`local` **仅限** `local`/`dev`）         | 全进程   |
| `KMS_VAULT_ADDR`            | string | `http://vault:8200` | `vault` 必填 | Vault 地址                                                  | 全进程   |
| `KMS_VAULT_AUTH_METHOD`     | string | `approle`           | `vault` 必填 | `approle` / `token`                                         | 全进程   |
| `KMS_VAULT_ROLE_ID`         | string | —                   | ⛔ 条件      | AppRole RoleID。来源：**密钥服务**                          | 全进程   |
| `KMS_VAULT_SECRET_ID`       | string | —                   | ⛔ 条件      | AppRole SecretID。来源：**密钥服务**                        | 全进程   |
| `KMS_VAULT_TOKEN`           | string | —                   | ⛔ 条件      | 直连 Token（仅 `local`/`dev`）。来源：**密钥服务**          | 全进程   |
| `KMS_VAULT_TRANSIT_KEY`     | string | `agentvisor-kek`    | 是           | 信封加密的 KEK 名称                                         | 全进程   |
| `KMS_KEY_ROTATION_DAYS`     | int    | `90`                | 是           | KEK 轮换周期（天）                                          | 全进程   |
| `KMS_DEK_ROTATION_DAYS`     | int    | `30`                | 是           | DEK 轮换周期（天）                                          | 全进程   |
| `KMS_KEY_CACHE_TTL_SEC`     | int    | `300`               | 否           | 解密结果缓存时长                                            | 全进程   |
| `KMS_LOCAL_MASTER_KEY_FILE` | string | —                   | ⛔ 条件      | `KMS_PROVIDER=local` 时的主密钥文件路径。来源：**密钥服务** | 全进程   |

> 密钥服务不可用时，出向凭证解密失败 → `50007 SECRET_UNAVAILABLE`；不得降级为"用旧缓存硬解"。

### 8.1 两个提供方的行为差异

| 项               | `vault`（生产默认）                                                                   | `local`（仅 `local`/`dev`）                                   |
| ---------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| KEK 存放位置     | Vault Transit（`KMS_VAULT_TRANSIT_KEY`），**永不离开 KMS**                            | 主密钥文件（`KMS_LOCAL_MASTER_KEY_FILE`），**永不离开本进程** |
| 主密钥材料格式   | —                                                                                     | **64 位十六进制**或 **base64**，解码后必须恰好 32 字节        |
| 每次操作读主密钥 | 否（Vault 侧持有）                                                                    | **是**——文件被换掉 / 删掉时行为立刻跟着变（SC-15）            |
| 轮换 KEK         | 在 Vault 侧轮换 Transit key，旧密文用 `kek_id` 指路仍可解                             | 换掉主密钥文件并保留旧文件副本，否则旧密文不可解              |
| 封装格式         | 与 `local` **完全一致**（见 [secrets-config.md §4.2](../security/secrets-config.md)） | 同左                                                          |

> `local` 提供方在**装配期**（不是首个请求）校验配置：缺 `KMS_LOCAL_MASTER_KEY_FILE` 或缺 `KMS_VAULT_ADDR` 会直接让进程启动失败（CF-02）。

---

## 9. `AUTH_` —— 认证与凭据

| 变量名                             | 类型   | 默认值       | 必填  | 作用                                                                                                                                                                                                                                                          | 生效范围 |
| ---------------------------------- | ------ | ------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `AUTH_OIDC_ISSUER`                 | string | —            | 是    | OIDC Issuer                                                                                                                                                                                                                                                   | api      |
| `AUTH_OIDC_AUDIENCE`               | string | `agentvisor` | 是    | JWT audience                                                                                                                                                                                                                                                  | api      |
| `AUTH_OIDC_JWKS_URL`               | string | —            | 是    | JWKS 地址（验签公钥来源）。**与 `AUTH_OIDC_ISSUER` 不必同源**：issuer 校验的是令牌里的 `iss`（对外地址），JWKS 拉取用的是**平台进程所在网络**能到达的地址——平台跑在容器里时要写服务名，如 `http://keycloak:8080/realms/<realm>/protocol/openid-connect/certs` | api      |
| `AUTH_OIDC_CLIENT_ID`              | string | —            | 否    | 控制台（浏览器）使用的 client id                                                                                                                                                                                                                              | api      |
| `AUTH_JWKS_CACHE_SEC`              | int    | `300`        | 否    | JWKS 缓存时长                                                                                                                                                                                                                                                 | api      |
| `AUTH_JWKS_REFRESH_FAILOPEN`       | bool   | `false`      | 否    | JWKS 拉取失败时是否放行旧缓存；`prod` **必须** `false`                                                                                                                                                                                                        | api      |
| `AUTH_SIGNATURE_WINDOW_SEC`        | int    | `300`        | 否    | 平台签名时间窗（±N 秒），超出返回 `40011`                                                                                                                                                                                                                     | 全进程   |
| `AUTH_INTERNAL_TOKEN`              | string | —            | ⛔ 是 | 平台内部服务间令牌。来源：**密钥服务**                                                                                                                                                                                                                        | 全进程   |
| `AUTH_AGENT_KEY_PREFIX`            | string | `ak_`        | 否    | 入向 Agent Key 前缀                                                                                                                                                                                                                                           | 全进程   |
| `AUTH_OUTBOUND_KEY_PREFIX`         | string | `sk_`        | 否    | 出向密钥前缀（平台签发、**平台调用智能体**时携带）                                                                                                                                                                                                            | 全进程   |
| `AUTH_AGENT_KEY_PEPPER`            | string | —            | ⛔ 是 | Agent Key 哈希 pepper（argon2id）。来源：**密钥服务**                                                                                                                                                                                                         | 全进程   |
| `AUTH_AGENT_KEY_TTL_SEC`           | int    | `7776000`    | 否    | 智能体级入向 Agent Key 的默认有效期（秒；默认 90 天）                                                                                                                                                                                                         | 注册服务 |
| `AUTH_BOOTSTRAP_KEY_TTL_SEC`       | int    | `86400`      | 否    | 租户级 bootstrap key 默认有效期                                                                                                                                                                                                                               | 注册服务 |
| `AUTH_CREDENTIAL_GRACE_MULTIPLIER` | int    | `2`          | 否    | **入向**凭证轮换双活窗口倍数；窗口 = 倍数 × `heartbeat_interval_sec`。必须 ≥ 1，否则**进程启动失败**                                                                                                                                                          | 凭证服务 |

> **规则 CF-10**：平台**不建 users 表**（C-46），用户身份一律来自外部 IdP 的 OIDC `sub`；JWT 必须含 `sub` / `tenant_id` / `roles` / `projects`。

---

## 10. `RATE_LIMIT_` —— 限流与配额

| 变量名                                      | 类型   | 默认值      | 必填 | 作用                                    | 生效范围 |
| ------------------------------------------- | ------ | ----------- | ---- | --------------------------------------- | -------- |
| `RATE_LIMIT_ENABLED`                        | bool   | `true`      | 否   | 是否启用限流                            | api      |
| `RATE_LIMIT_WINDOW_SEC`                     | int    | `60`        | 否   | 短窗口长度（滑动窗口）                  | api      |
| `RATE_LIMIT_PROJECT_QPS`                    | int    | `100`       | 否   | 项目级 QPS                              | api      |
| `RATE_LIMIT_AGENT_QPS`                      | int    | `10`        | 否   | 智能体级 QPS                            | api      |
| `RATE_LIMIT_STREAM_CONNECTIONS_PER_PROJECT` | int    | `50`        | 否   | 项目级并发流连接数                      | api      |
| `RATE_LIMIT_ASYNC_TASKS_PER_PROJECT`        | int    | `1000`      | 否   | 项目级在途异步任务数                    | api      |
| `RATE_LIMIT_REGISTER_PER_MIN_PER_PROJECT`   | int    | `10`        | 否   | 项目级每分钟注册次数                    | 注册服务 |
| `RATE_LIMIT_REDIS_KEY_PREFIX`               | string | `visor:rl:` | 否   | 限流计数键前缀                          | api      |
| `RATE_LIMIT_TRUSTED_PROXY_HOPS`             | int    | `1`         | 否   | 信任的反向代理跳数，用于取真实客户端 IP | api      |

> **规则 CF-11**：上表默认值与 `platform_settings.rate_limits.default` 一致；**项目级覆盖优先于本表**（C-55）。
>
> **规则 CF-12**：短窗口超限返回 `10006`（必须带 `X-RateLimit-*` 与 `Retry-After` 头）；长窗口配额超限返回 `40007`。二者不得互换。

---

## 11. `LOG_` / `LOKI_` —— 日志与日志后端

| 变量名                     | 类型   | 默认值                                                   | 必填 | 作用                                                                  | 生效范围   |
| -------------------------- | ------ | -------------------------------------------------------- | ---- | --------------------------------------------------------------------- | ---------- |
| `LOG_LEVEL`                | string | `info`                                                   | 否   | 日志级别：`debug`/`info`/`warn`/`error`                               | 全进程     |
| `LOG_FORMAT`               | string | `json`                                                   | 否   | `json` / `pretty`（`pretty` 仅本地）                                  | 全进程     |
| `LOG_SILENT_PATHS`         | string | `/v1/agents/*/heartbeat,/v1/agents/*/status`             | 否   | 静默路径，避免高频心跳刷屏                                            | api        |
| `LOG_REDACT_FIELDS`        | string | `password,secret,token,authorization,x-agent-key,cookie` | 否   | 脱敏字段名（逗号分隔）                                                | 全进程     |
| `LOG_SAMPLE_DEBUG_RATE`    | float  | `0`                                                      | 否   | `debug` 级日志采样率                                                  | 全进程     |
| `LOG_RETENTION_DAYS`       | int    | `14`                                                     | 否   | 日志保留天数，与 `platform_settings.retention.default.logs_days` 一致 | 可观测组件 |
| `LOKI_URL`                 | string | `http://loki:3100`                                       | 是   | Loki 查询地址                                                         | 可观测组件 |
| `LOKI_TENANT_ID`           | string | `agentvisor`                                             | 否   | Loki 租户标识（`X-Scope-OrgID`）                                      | 可观测组件 |
| `LOKI_QUERY_TIMEOUT_MS`    | int    | `5000`                                                   | 否   | 查询超时                                                              | 可观测组件 |
| `LOKI_QUERY_MAX_LIMIT`     | int    | `1000`                                                   | 否   | 单次查询最大返回行数（同时是**翻页深度**上限）                        | 可观测组件 |
| `LOKI_QUERY_MAX_RANGE_SEC` | int    | `86400`                                                  | 否   | 单次查询最大时间跨度（秒），超出 → `10001`                            | 可观测组件 |

> **规则 CF-18**：Loki 的查询端点**不直接对租户暴露**。对外一律经 `getAgentLogs`，并强制注入 `tenant_id` / `project_id` / `agent_id` 三个索引标签（O-34 / O-35）。`LOKI_QUERY_MAX_RANGE_SEC` 与 `LOKI_QUERY_MAX_LIMIT` 是**限幅值**（O-26 精神），不得为省事调大到失去保护意义。

> **说明**：`LOG_REDACT_FIELDS` 同时作用于**平台自身日志**与**日志查询出参**（DM-07）；`secret_ref` 走部分打码（M-11 / DM-09），名单只增不减（DM-10）。

---

## 12. `ALERT_` —— 告警引擎（ADR-0018）

> 本组由 [ADR-0018](../adr/0018-alert-engine-evaluation-loop-and-metric-source.md) 产生。
> 告警引擎跑在**独立进程** `apps/worker-alert` 里（告警规则 R-43）——
> **不是** API 进程内的定时器，因此这些变量只被 worker 读取。

| 变量名                          | 类型   | 默认值       | 必填 | 作用                                                                                                             | 生效范围 |
| ------------------------------- | ------ | ------------ | ---- | ---------------------------------------------------------------------------------------------------------------- | -------- |
| `ALERT_EVALUATION_INTERVAL_SEC` | int    | `60`         | 否   | 告警评估周期（秒）。默认 60 秒与告警规则 §6 的评估周期一致                                                       | 告警引擎 |
| `ALERT_QUERY_MAX_CONCURRENCY`   | int    | `8`          | 否   | 单条规则内**并发**指标查询的上限。一条规则被分成若干批（见下），批内并发不得超过此值                             | 告警引擎 |
| `ALERT_QUERY_TIMEOUT_MS`        | int    | `5000`       | 否   | 单次指标查询超时（毫秒）。超时按**查询失败**处理（整轮跳过），**不得**降级成"条件不满足"                         | 告警引擎 |
| `ALERT_ALTERNATION_MAX_ENTRIES` | int    | `50`         | 否   | 单个 `$agent_id` alternation 的**条目上限**。超限时**分批查询**，**不得**截断（规则 CF-20）                      | 告警引擎 |
| `ALERT_WEBHOOK_URL`             | string | 无（未设置） | 否   | `webhook` 通知渠道的投递地址。未设置时该渠道**恒投递失败**（`notify_state.last_error` 如实记录），不影响状态流转 | 告警引擎 |

> **规则 CF-19**：触发去抖 **N=2**、恢复去抖 **M=3**、通知重试 **3 次**是**平台级常量**，
> **不提供**环境变量。理由与 [告警规则 R-20](../platform/alert-rules.md) 相同：
> 把它们变成可调项只会多出一个没人调、但**调错了就静默丢告警**的旋钮。
> 本组只暴露**不影响告警语义**的运行时参数（周期、并发、超时、分批大小、投递地址）。
>
> **规则 CF-20**：`ALERT_ALTERNATION_MAX_ENTRIES` 超限时**分批查询**，**不得**截断
> （告警规则 R-47）。截断会让部分目标**静默失去告警覆盖**——
> 规则看起来还在跑，实际上有一批智能体永远不会被监控。
>
> **规则 CF-21**：`ALERT_WEBHOOK_URL` **含凭据时按敏感变量处理**——
> 与 `EVENT_BUS_URL` 同口径（规则 CF-16），登记进 [§16 敏感变量清单](#16-敏感变量清单速查)。

---

## 13. `EVENT_BUS_` —— 事件总线（Outbox 投递）

> 本组由 [OI-03](../open-issues.md) 的裁决产生。变量名**不绑定具体 broker 实现**——[ADR-0010](../adr/0010-event-bus-and-outbox.md) 刻意不选型 MQ（Kafka / NATS / Redis Stream 的事务与去重语义差异大，跨 MQ 可移植性优先），因此地址用**协议无关**的通用名 `EVENT_BUS_URL`，协议由取值的 scheme 决定。

| 变量名                           | 类型   | 默认值                                  | 必填                            | 作用                                                                                                                                                           | 生效范围 |
| -------------------------------- | ------ | --------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `EVENT_BUS_URL`                  | string | `nats://nats:4222`（本地 compose 取值） | `EVENT_BUS_ENABLED=true` 时必填 | 事件总线连接地址。scheme 决定协议（`nats://` / `kafka://` / `redis://`）；**不依赖任何 broker 的事务能力**（ADR-0010 决策 4）                                  | 事件发布 |
| `EVENT_BUS_ENABLED`              | bool   | `true`                                  | 否                              | 是否把 `event_outbox` 中的事件转发到总线。置 `false` 时**只落表不投递**（事件滞留 `status='pending'`）；**不等于**业务链路直发 broker（ES-74 禁止绕过 outbox） | 事件发布 |
| `EVENT_BUS_SUBJECT_PREFIX`       | string | `agentvisor.`                           | 否                              | 事件 subject / topic 命名空间前缀，避免与同 broker 上的其它系统串扰                                                                                            | 事件发布 |
| `EVENT_BUS_PUBLISH_MAX_ATTEMPTS` | int    | `5`                                     | 否                              | 单条事件的最大投递尝试次数，超过置 `status='dead_lettered'`（对应 DDL 的 `attempts` / `dead_lettered_at`）                                                     | 事件发布 |
| `EVENT_BUS_PUBLISH_TIMEOUT_MS`   | int    | `3000`                                  | 否                              | 单次投递超时上限                                                                                                                                               | 事件发布 |
| `EVENT_BUS_PUBLISH_BATCH_SIZE`   | int    | `100`                                   | 否                              | 单批投递条数，对应 DDL 部分索引 `idx_event_outbox_pending` 的扫描窗口                                                                                          | 事件发布 |

> **规则 CF-14**：变量名**不得**写成 `NATS_URL` / `KAFKA_BOOTSTRAP_SERVERS` 这类**绑定实现**的名字。broker 换型时**只改取值**，不改变量名、不改代码读取处（与 [ADR-0010](../adr/0010-event-bus-and-outbox.md) 的"跨 MQ 可移植"取舍一致）。
>
> **规则 CF-15**：**总线不可用不阻断主链路**。投递失败按 ADR-0010 决策 4 退避重试，超过 `EVENT_BUS_PUBLISH_MAX_ATTEMPTS` 置 `dead_lettered`；业务写**始终成功**，积压量以 `event_outbox` 待投递行数暴露为指标（告警口径见 [告警规则](../platform/alert-rules.md)）。
>
> **规则 CF-16**：`EVENT_BUS_URL` **含账号口令时按敏感变量处理**——禁止写入 ConfigMap、镜像层与 Helm values 明文，须由密钥服务注入（CF-01 / DT-22），并登记进 [§16 敏感变量清单](#16-敏感变量清单速查)。

---

## 14. `EVENT_STREAM_` —— 实时事件流（项目事件流）

> 本组服务于 `GET /v1/projects/{project_id}/events/stream`（项目事件流）。
> 事件流的数据源是 `event_outbox`（事务发件箱），平台**没有**「把发件箱推给 SSE 连接」
> 的那条管道——流是**按游标读库**的，所以本组四个变量调的就是这条轮询回路。
> 帧格式、断线续传与项目范围的完整口径见 [流式契约 §13](../contracts/stream-async.md)。

| 变量名                          | 类型 | 默认值    | 必填 | 作用                                                                                  | 生效范围 |
| ------------------------------- | ---- | --------- | ---- | ------------------------------------------------------------------------------------- | -------- |
| `EVENT_STREAM_POLL_INTERVAL_MS` | int  | `1000`    | 否   | 事件流的**轮询间隔**（毫秒）。直接决定「事件 → 客户端」的延迟，也决定数据库的轮询压力 | api      |
| `EVENT_STREAM_BATCH_SIZE`       | int  | `100`     | 否   | 一条连接**单批**最多取回多少条事件。剩下的留给下一轮                                  | api      |
| `EVENT_STREAM_KEEPALIVE_MS`     | int  | `15000`   | 否   | **心跳间隔**（毫秒）。空闲超过这个时间就发一个 SSE 注释帧（`: ping`）                 | api      |
| `EVENT_STREAM_MAX_DURATION_MS`  | int  | `1800000` | 否   | 一条事件流**最长存活**（毫秒）。到期后客户端应带 `Last-Event-ID` 重连续传             | api      |

> **规则 CF-22**：`EVENT_STREAM_POLL_INTERVAL_MS` 与 `EVENT_STREAM_BATCH_SIZE` 是
> **同一个旋钮的两端**——调小间隔降延迟但抬数据库压力，调大批量抬吞吐但拉长单帧。
> **不得**为了「看起来更实时」把间隔调到百毫秒以下：事件流是**按游标读库**的，
> 轮询频率直接乘进数据库的读放大。
>
> **规则 CF-23**：`EVENT_STREAM_KEEPALIVE_MS` 必须**小于**反向代理 / 负载均衡器的空闲超时
> （通常 30 ~ 60 秒），默认 15 秒留了余量。没有心跳的话，一条**安静**的流会被代理悄悄掐掉，
> 而客户端只看到「连接莫名断了」——它不会知道是代理超时。
>
> **规则 CF-24**：长连接**必须有上限**。`EVENT_STREAM_MAX_DURATION_MS` 到期后连接**主动关闭**，
> 客户端应带 `Last-Event-ID` 重连续传——事件流是 **at-least-once** 投递（**不是** exactly-once），
> 客户端须按 `event_id` 去重（[审计事件 A-24 / A-26](../platform/audit-events.md)）。

> **并发上限不归本组**：每项目的并发 SSE 连接数上限（**50**）是**业务可配值**，
> 见 [§15 业务可配值](#15-业务可配值数据库承载) 的 `rate_limits.default.stream_connections_per_project`
> （优先级链见规则 CF-13），环境变量侧的对应项是 §10 的 `RATE_LIMIT_STREAM_CONNECTIONS_PER_PROJECT`。
> 超限返回 `40007 QUOTA_EXCEEDED`（HTTP 429）。

---

## 15. 业务可配值（数据库承载）

以下**不是**环境变量，而是 `platform_settings` 表中的键值对，运行时由进程读入快照。列出以避免与进程级配置混淆。

| 键                    | 内容                             | 默认值                                                                                                                                                                 |
| --------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rate_limits.default` | 平台级限流默认值                 | `project_qps=100`、`agent_qps=10`、`stream_connections_per_project=50`、`async_tasks_per_project=1000`、`register_per_min_per_project=10`、`max_payload_bytes=1048576` |
| `alert_rules.default` | 项目创建时自动创建的默认告警规则 | 5 条：`agent_offline` / `high_error_rate` / `p99_latency_high` / `concurrency_saturated` / `task_failure_rate`                                                         |
| `retention.default`   | 数据保留期默认值                 | `call_records_days=30`、`audit_events_days=365`、`tasks_days=7`、`events_days=30`、`logs_days=14`、`traces_days=14`                                                    |

> **规则 CF-13**：进程级环境变量**不覆盖** `platform_settings` 中的业务可配值；两者是不同层。限流的优先级链为：**项目 `settings.rate_limits` > `platform_settings.rate_limits.default` > `RATE_LIMIT_*` 环境变量**。

---

## 16. 敏感变量清单（速查）

| 变量                                  | 密钥服务路径                                     | 轮换周期 | 泄露影响                         |
| ------------------------------------- | ------------------------------------------------ | -------- | -------------------------------- |
| `DATABASE_PASSWORD`                   | `secret://platform/database/agentvisor#password` | 90 天    | 需重置应用角色口令               |
| `REDIS_PASSWORD`                      | `secret://platform/redis/agentvisor#password`    | 90 天    | 限流状态可被篡改                 |
| `AUTH_INTERNAL_TOKEN`                 | `secret://platform/internal/service-token`       | 90 天    | 平台内部接口可被越权调用         |
| `AUTH_AGENT_KEY_PEPPER`               | `secret://platform/agent-key/pepper`             | 180 天   | 已有 Agent Key 全部需重发        |
| `KMS_VAULT_SECRET_ID`                 | `secret://platform/vault/approle`                | 90 天    | KEK 可被解密                     |
| `S3_SECRET_ACCESS_KEY`                | `secret://platform/s3/results`                   | 90 天    | 大结果可被读写                   |
| `OTEL_EXPORTER_OTLP_HEADERS`          | `secret://platform/otel/auth-header`             | 90 天    | 遥测数据可被伪造/污染            |
| `TEMPORAL_API_KEY`                    | `secret://platform/temporal/api-key`             | 90 天    | 编排执行可被劫持                 |
| `EVENT_BUS_URL`（**仅含凭据时**）     | `secret://platform/event-bus/url`                | 90 天    | 事件可被伪造投递；跨租户事件泄露 |
| `ALERT_WEBHOOK_URL`（**仅含凭据时**） | `secret://platform/alert/webhook-url`            | 90 天    | 告警通知可被伪造或劫持           |

> 完整轮换与吊销流程见 [密钥管理](../engineering/secrets-management.md)。
>
> `EVENT_BUS_URL` 是**条件性敏感变量**：不含凭据时（如本地 `nats://nats:4222`）按普通 ConfigMap 注入；含账号口令时必须整条走密钥服务，不得只把口令拼在 ConfigMap 里（规则 CF-16）。
>
> `ALERT_WEBHOOK_URL` 同理：不含凭据时按普通 ConfigMap 注入；含签名密钥时整条走密钥服务（规则 CF-21）。

---

## 17. 变更流程

1. 提 PR 修改本文档（新增 / 改名 / 改默认值 / 改必填性）。
2. 同步修改代码读取处与部署清单（`docker-compose.yml`、K8s Deployment、Helm values）。
3. 跑 CI 契约门禁：`python docs/contracts/verify-contracts.py --samples` 与 `python docs/contracts/sync-openapi-schemas.py --check` 必须通过。
4. 由平台负责人评审；涉及敏感变量的变更需安全负责人会签。
5. 合并后本文档的"变更记录"追加一行。

### 变更记录

| 日期       | 变更                                                                                                                                                                     | 变更人       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| 2026-12-12 | 首版：建立全量环境变量清单（11 个分组 + 业务可配值 + 敏感速查）                                                                                                          | 平台工程效能 |
| 2026-12-13 | 新增 `EVENT_BUS_` 分组（§12，6 个变量），登记事件总线地址 `EVENT_BUS_URL` 并新增规则 CF-14 ~ CF-16；关闭 [OI-03](../open-issues.md)                                      | 平台架构组   |
| 2026-12-18 | 新增 `PLATFORM_TASK_POLLER_ENABLED`（§1）：本地由 api 进程轮询执行异步任务，生产改由 `worker-task` 承担（部署拓扑 §1）                                                   | 平台架构组   |
| 2026-12-18 | 新增 `PLATFORM_TASK_POLL_BATCH_SIZE`（§1）：任务轮询器每轮每租户的取任务批量                                                                                             | 平台架构组   |
| 2026-12-20 | §11 补登记 `LOKI_QUERY_MAX_RANGE_SEC`；`LOKI_*` 单列分组（§0.1）；新增规则 CF-18（Loki 端点不对租户暴露）                                                                | 平台架构组   |
| 2026-12-24 | 新增 `ALERT_` 分组（§12，5 个变量）：告警评估周期、查询并发 / 超时、alternation 分批上限与 webhook 投递地址；新增规则 CF-19 ~ CF-21；原 §12 ~ §15 顺延为 §13 ~ §16       | 平台架构组   |
| 2026-12-24 | 新增 `PLATFORM_RETENTION_BATCH_SIZE`（§1）：保留期清理作业每批删除的行数上限（`worker-cleanup` 使用）                                                                    | 平台架构组   |
| 2026-12-24 | 新增 `PLATFORM_TASK_POLL_INTERVAL_SEC`（§1）：`worker-task` 的轮询周期（秒）；`worker-task` 落地后它是该进程唯一的节奏旋钮（`PLATFORM_TASK_POLLER_ENABLED` 只管 api 侧） | 平台架构组   |
| 2026-12-28 | 新增 `EVENT_STREAM_` 分组（§14，4 个变量）：项目事件流的轮询间隔 / 单批大小 / 心跳间隔 / 单流最长存活；新增规则 CF-22 ~ CF-24；原 §14 ~ §16 顺延为 §15 ~ §17             | 平台架构组   |
