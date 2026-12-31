# 部署拓扑

> AgentVisor 平台的部署形态、组件规格、网络暴露面、迁移作业、弹性策略与容灾目标的规范文档。从本地 docker compose 到生产 Kubernetes 的演进路径、每个组件的副本数与资源规格、Ingress 路由、数据库迁移 Job、HPA 阈值、配置与密钥注入方式、环境差异矩阵，全部在此定稿。

**真源状态**：本文档是**部署形态、组件清单与规格、副本数基线、Ingress 路由与网络策略意图、迁移 Job 规格、HPA 阈值、可用区与 RPO/RTO 目标、资源配额汇总、环境差异矩阵**的唯一真源。环境变量名以 [配置与环境变量清单](../operations/config-env.md) 为准；容量模型与性能红线以 [容量测试](./capacity-testing.md) 为准；发布与灰度以 [发布与灰度](./release-rollout.md) 为准；本地服务清单与端口以 [本地开发环境](./local-dev.md) 为准；本文档不另立这些口径。

| 项       | 值                                                                 |
| -------- | ------------------------------------------------------------------ |
| 文档编号 | ENG-TOPO-001                                                       |
| 版本     | v1.0.0                                                             |
| 状态     | 已定稿（随 M5-3 容量验收同步回填实测值）                           |
| 适用范围 | dev / staging / prod 三档环境                                      |
| 真源定位 | 部署形态与资源规格的唯一真源；不定义环境变量名、业务契约与告警语义 |

## 相关

- [本地开发环境](./local-dev.md) —— 本地 compose 服务清单与端口的唯一真源（本文本地形态与之逐项一致）；[容量测试](./capacity-testing.md) —— 容量模型、副本数推导与性能红线
- [SLO 与可观测性](./observability-slo.md) —— SLI/SLO 与告警口径；[发布与灰度](./release-rollout.md) —— 发布流程与回滚手册
- [密钥管理](./secrets-management.md) —— KMS / KEK / 轮换；[配置与环境变量清单](../operations/config-env.md) —— 全量变量名与敏感变量清单
- [数据库迁移指南](../data/migration.md) —— 迁移流程与回滚判定；[多租户隔离](../domain/tenancy-isolation.md) —— RLS 策略与应用角色约束；[工程规范](./engineering-standards.md) / [里程碑](../roadmap/milestones.md) —— 进程清单与 M5-3 / M5-4 验收目标
- [ADR-0003](../adr/0003-postgresql-over-neo4j.md) / [ADR-0004](../adr/0004-temporal-as-orchestration-engine.md) / [ADR-0010](../adr/0010-event-bus-and-outbox.md) / [ADR-0011](../adr/0011-observability-stack-otel-prometheus-loki.md) —— 拓扑所依赖的四项架构决策

## 0. 定位与演进路径总览

| 阶段          | 形态                                                                                                                                                                                                                   | 目的                                                    | 退出条件                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------- |
| **A —— 本地** | `docker compose`（[本地开发环境](./local-dev.md) 的 17 个服务：10 个有状态依赖 + 7 个平台进程 `api` / `adapter-runtime` / `worker-outbox` / `worker-health` / `worker-alert` / `orchestration-worker` / `agent-demo`） | 跑通注册—心跳—调用全链路；契约门禁与冒烟自检            | 20 条冒烟用例全 PASS，k6 脚本自检通过                     |
| **B —— 预发** | 单节点 K8s 或单机 compose                                                                                                                                                                                              | 承接 500 QPS 验收级压测；验证发布、迁移、回滚、密钥轮换 | 预发规格 ≥ 生产 70%（M5-4 阻塞项），回滚演练计时 ≤ 5 分钟 |
| **C —— 生产** | 3 AZ Kubernetes + 托管有状态依赖                                                                                                                                                                                       | 承接 2000 QPS 稳态；满足 SLO 与 RPO/RTO                 | M5-3 容量验收通过且 p99 劣化 ≤ 20%                        |

**为什么这样分阶段**：（1）**契约先行、部署后置**——接口、错误码、Manifest Schema、DDL 已在 M0 冻结，先在 compose 上把契约门禁跑绿，避免"部署问题与契约问题同时爆"的双重排障；（2）**容量结论必须来自 ≥70% 规格的环境**——[容量测试](./capacity-testing.md) §4 与 M5-4 都要求预发规格 ≥ 生产 70%，compose 上跑出的副本数无法外推，阶段 B 不可跳过；（3）**托管优先、自建兜底**——有状态依赖生产默认托管，自建只保留在确实需要控制的组件（Temporal、OTel Collector、Prometheus、Loki、NATS）；（4）**回滚时限倒逼形态**——M5-6 要求回滚 ≤ 5 分钟，这只有在"镜像按 digest 固定 + 滚动更新 + 迁移先行"的形态下才可能达成，阶段 A/B 必须先把这条路径演练出来。

**规则 DT-01**：本文档的**本地形态**必须与 [本地开发环境](./local-dev.md) §1 的服务清单与端口逐项一致，不得发明新服务名或新端口。本文新增的生产服务名**不自动获得本地一等公民地位**——进入本地 compose 需先修改 local-dev.md §1（compose 现有 17 个服务，本文只引用不改动）。

## 1. 组件清单

| 组件名                                                                   | 职责                                                                                                                                                                                                   | 本地形态                                                                                                                                             | 生产形态                                                                                               | 有状态     | 扩容维度                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------- | ---------------------------------------------------------- |
| `ingress-gateway`                                                        | TLS 终止、路由、WAF、连接级限流                                                                                                                                                                        | 无（本地直连 `8080`）                                                                                                                                | 集群级 Ingress Controller（3 副本）                                                                    | 否         | 水平，按入口 QPS                                           |
| `agentvisor-console`                                                     | 前端静态资源（SPA）                                                                                                                                                                                    | 无（开发服务器）                                                                                                                                     | Deployment + nginx 静态托管                                                                            | 否         | 水平                                                       |
| `agentvisor-api`                                                         | 核心 API（NestJS），**唯一业务入口**；内含 `agentvisor-metric-query` 模块（指标查询，强制注入 `tenant_id` 过滤）                                                                                       | compose 服务 `api`（`8080:8080`）                                                                                                                    | Deployment，12 副本                                                                                    | 否         | 水平（CPU + 平台 QPS）                                     |
| `agentvisor-worker-health` / `-alert` / `-outbox` / `-task` / `-cleanup` | 健康裁决（心跳定性、`runtime_status` 派生）、告警引擎（规则评估 → `alerts` 落库 → 通知）、`event_outbox` 分发（at-least-once）、异步任务轮询与回收（24h 上限）、保留期清理（`retention.default` 六项） | `worker-outbox` / `worker-health` / `worker-alert` 有独立服务（compose 服务 `worker-outbox` / `worker-health` / `worker-alert`），其余两个无独立服务 | 前四个各 2 副本的 Deployment；`cleanup` 为 **CronJob**（每日 02:00 一次，`concurrencyPolicy: Forbid`） | 否         | 水平；outbox 按积压量、alert 按评估积压、task 按在途任务数 |
| `agentvisor-orchestration-worker`                                        | Temporal workflow / activity 执行器                                                                                                                                                                    | compose 服务 `orchestration-worker`                                                                                                                  | Deployment，3 副本                                                                                     | 否         | 水平，队列积压驱动                                         |
| `agentvisor-adapter-runtime`                                             | `contract_mode=adapted` 的协议适配与归一化                                                                                                                                                             | compose 服务 `adapter-runtime`（**不映射宿主端口**，只走 compose 网络）                                                                              | Deployment，4 副本                                                                                     | 否         | 水平                                                       |
| `postgres`                                                               | 主存储（24 表，22 表启用 RLS）                                                                                                                                                                         | compose 服务 `postgres`（`5432:5432`）                                                                                                               | 托管主库 + 1 只读副本 + 异地灾备                                                                       | 是         | 垂直 + 只读副本水平                                        |
| `redis`                                                                  | 限流计数与缓存（fail-closed）                                                                                                                                                                          | compose 服务 `redis`（`6379:6379`）                                                                                                                  | 托管主从 + 自动故障切换                                                                                | 是（内存） | 垂直                                                       |
| `nats`                                                                   | 事件总线传输层（JetStream）；**契约层与 broker 实现解耦**——地址用通用的 `EVENT_BUS_URL`，换 broker 只改取值不改变量名（见 [配置清单 §13](../operations/config-env.md)）                                | compose 服务 `nats`（`4222:4222` / `8222:8222`）                                                                                                     | 托管 JetStream 集群 3 节点                                                                             | 是         | 水平                                                       |
| `temporal`                                                               | 编排引擎 Frontend（ADR-0004）                                                                                                                                                                          | compose 服务 `temporal`（`7233:7233`）、`temporal-ui`（`8233:8080`）                                                                                 | 托管或自建 3 副本 + 其 PG 持久化库                                                                     | 是         | 水平                                                       |
| `keycloak`                                                               | 外部 IdP（OIDC），平台不建 users 表                                                                                                                                                                    | compose 服务 `keycloak`（`8081:8080`）                                                                                                               | 外部托管 IdP（多区）                                                                                   | 是         | 由 IdP 承担                                                |
| `minio`                                                                  | 对象存储（大结果外置）                                                                                                                                                                                 | compose 服务 `minio`（`9000:9000` / `9001:9001`）                                                                                                    | 托管 S3 兼容服务                                                                                       | 是         | 托管                                                       |
| `otel-collector`                                                         | OTLP 接收与转发                                                                                                                                                                                        | compose 服务 `otel-collector`（`4317:4317` / `4318:4318` / `8888:8888`）                                                                             | DaemonSet（节点级）+ 3 副本网关                                                                        | 否         | 水平                                                       |
| `prometheus`                                                             | 指标存储（remote-write 落点）                                                                                                                                                                          | compose 服务 `prometheus`（`9090:9090`）                                                                                                             | 自建集群 2 副本 + 远端长期存储                                                                         | 是         | 水平                                                       |
| `loki`                                                                   | 日志存储                                                                                                                                                                                               | compose 服务 `loki`（`3100:3100`）                                                                                                                   | 自建集群 3 副本                                                                                        | 是         | 水平                                                       |
| `agent-demo`                                                             | 演示智能体                                                                                                                                                                                             | compose 服务 `agent-demo`（`9091:8080`）                                                                                                             | **不上生产**（仅 staging 可选）                                                                        | 否         | 不适用                                                     |

> **新增生产组件的理由**（相对 local-dev.md 新增的名称均为 `agentvisor-*` 前缀）：`worker-task` / `worker-cleanup` 两类后台任务在本地没有独立服务，原因是本地数据量小且与 `api` 共用连接池与事务边界；`worker-health` **例外**——它已经在本地有独立服务（compose 服务 `worker-health`），因为它是平台**唯一的健康裁决器**（C-08），与 `api` 同进程会让 API 一次重启就停更全平台观测态；`worker-alert` **例外**——它同样有本地独立服务（compose 服务 `worker-alert`），因为评估循环**必须**跑在独立进程（[告警规则 R-43](./../platform/alert-rules.md) / ADR-0018 决策 6），且 `apps/` 之间禁止互相依赖（ES-04），评估逻辑无法并进 `api` 进程（C-147）；生产把这一类后台任务拆开是为了**独立扩缩容与独立故障域**——尤其 `worker-cleanup` 会执行大表批量 `DELETE`，与在线写入同进程会造成锁竞争（§6.2）。`adapter-runtime` **同样有本地服务**（compose 服务 `adapter-runtime`）：它的适配层做 JSON Schema 校验与响应归一化（CPU 密集），与 api 同进程会直接吃掉路由 p99 的 50 ms 预算（M2-2），必须隔离——本地也独立出来，才能在本地就验出"宿主不可达 → `50002`"这类**跨进程**故障。`metric-query` **不作为独立 Deployment**：它与 api 共用认证与租户上下文，Prometheus 查询是同步 IO，同生命周期便于与 `RATE_LIMIT_PROJECT_QPS` 对齐；拆分条件为 Prometheus 查询 p99 连续 10 分钟超过 api 的 25 ms 预算。

**规则 DT-02**：生产命名空间按环境隔离（`agentvisor-staging` / `agentvisor-prod`），**每个环境使用独立的数据库实例与独立的密钥路径**，禁止跨环境共用。

## 2. 生产拓扑总图

```mermaid
flowchart TB
  EXT["外部调用方：租户应用 / SDK / 浏览器"] --> ING["ingress-gateway x3：TLS 终止 + 路由 + WAF"]
  ING --> CONSOLE["agentvisor-console x3：前端静态资源"] & API["agentvisor-api x12：NestJS 核心服务（含 metric_query 模块）"]
  API --> W["worker-health / alert / outbox / task 各 x2；worker-cleanup = CronJob"]
  API --> ORCH["agentvisor-orchestration-worker x3"] & ADAPT["agentvisor-adapter-runtime x4"]
  API --> AGENT["智能体运行时（客户内网）"]
  API --> PG[("postgres 16：24 表 / 22 表 RLS")] & RD[("redis 7：限流 fail-closed")]
  API --> NATS[("nats 2.10：JetStream")] & TEMP[("temporal 1.25：编排引擎")]
  API --> S3[("对象存储：大结果外置")] & KC[("keycloak 25：外部 IdP")]
  API --> VAULT[("Vault：KMS / Transit")] & OTEL["otel-collector：OTLP 4317 / 4318"]
  W --> PG & NATS & PROM[("prometheus")]
  ORCH --> TEMP & PG
  ADAPT --> AGENT
  OTEL --> PROM & LOKI[("loki")]
```

> 图中分层：**边缘层**（外部调用方、`ingress-gateway`、`agentvisor-console`）、**平台应用层**（`agentvisor-api`、四类 worker + cleanup、编排执行器、适配运行时，均无状态）、**有状态依赖层**（PostgreSQL、Redis、NATS、Temporal、对象存储、Keycloak、Vault）、**可观测层**（`otel-collector`、Prometheus、Loki），以及位于客户内网的**智能体运行时**。

**规则 DT-03**：图中**除 Ingress 外没有任何组件直接暴露到集群外**。`postgres` / `redis` / `nats` / `temporal` / `prometheus` / `loki` / `minio` / `otel-collector` 的服务端口一律只在集群内部可达（§5.3）。

## 3. 逐组件规格

**3.1 资源与副本基线**（下表是逐组件规格；生产档按组件族的汇总见 §10.1，两张表的数值必须逐项一致）

| 组件                                                    | 副本           | requests (cpu / mem)              | limits (cpu / mem)                | Node 参数                                      |
| ------------------------------------------------------- | -------------- | --------------------------------- | --------------------------------- | ---------------------------------------------- |
| `ingress-gateway` / `agentvisor-console`                | 各 3           | `500m` / `512Mi`；`100m` / `64Mi` | `1000m` / `1Gi`；`500m` / `128Mi` | —（控制器探针自带；console 为 nginx 静态托管） |
| `agentvisor-api`（含 metric_query 模块）                | 12             | `2000m` / `1Gi`                   | `4000m` / `1Gi`                   | `NODE_OPTIONS=--max-old-space-size=768`        |
| `agentvisor-worker-*`（health / alert / outbox / task） | 各 2           | `1000m` / `512Mi`                 | `2000m` / `512Mi`                 | `NODE_OPTIONS=--max-old-space-size=384`        |
| `agentvisor-worker-cleanup`                             | CronJob 每次 1 | `500m` / `512Mi`                  | `1000m` / `1Gi`                   | 同上                                           |
| `agentvisor-orchestration-worker`                       | 3              | `1000m` / `1Gi`                   | `2000m` / `1Gi`                   | `NODE_OPTIONS=--max-old-space-size=768`        |
| `agentvisor-adapter-runtime`                            | 4              | `1000m` / `512Mi`                 | `2000m` / `1Gi`                   | `NODE_OPTIONS=--max-old-space-size=384`        |

**3.2 探针、优雅停机与扩缩容维度**

| 组件                                                    | 启动探针                                                                                        | 就绪探针                                                                                                            | 存活探针                                                                     | 优雅停机                                                                                      | 扩缩容维度                                                 |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `ingress-gateway` / `agentvisor-console`                | ingress 探针由控制器自带；console 为 `GET /` 期望 200，`periodSeconds=10`、`failureThreshold=3` | 同启动                                                                                                              | 同就绪                                                                       | ingress 15 秒；console `terminationGracePeriodSeconds=15`                                     | 水平（按入口 QPS / 静态吞吐）                              |
| `agentvisor-api`（含 metric_query 模块）                | `GET /healthz`，`periodSeconds=5`、`timeoutSeconds=3`、`failureThreshold=30`（150 秒窗口）      | `GET /readyz`，`periodSeconds=5`、`timeoutSeconds=3`、`failureThreshold=3`；判据含数据库、Redis、Temporal、KMS 可达 | `GET /healthz`，`periodSeconds=10`、`timeoutSeconds=3`、`failureThreshold=3` | `preStop` 排空 10 秒 + `PLATFORM_SHUTDOWN_GRACE_MS=15000`；`terminationGracePeriodSeconds=45` | 水平；HPA 取 CPU 与平台 QPS 双条件 max                     |
| `agentvisor-worker-*`（health / alert / outbox / task） | `GET /healthz`，`periodSeconds=5`、`failureThreshold=24`（120 秒窗口）                          | `GET /readyz`；判据含数据库与 KMS（**不依赖 Redis**）；`worker-outbox` 额外含 NATS                                  | `GET /healthz`，`periodSeconds=10`、`failureThreshold=3`                     | 排空 10 秒 + `terminationGracePeriodSeconds=30`                                               | 水平；outbox 按积压量、alert 按评估积压、task 按在途任务数 |
| `agentvisor-worker-cleanup`                             | 任务型，无常驻探针                                                                              | 同左                                                                                                                | 同左                                                                         | `activeDeadlineSeconds=3600`                                                                  | 不适用                                                     |
| `agentvisor-orchestration-worker`                       | `GET /healthz`，`failureThreshold=24`                                                           | `GET /readyz`（含 Temporal 可达）                                                                                   | `GET /healthz`，`failureThreshold=3`                                         | 排空 **20 秒** + `terminationGracePeriodSeconds=60`                                           | 水平，按 Temporal 任务队列积压深度                         |
| `agentvisor-adapter-runtime`                            | `GET /healthz`，`failureThreshold=24`                                                           | `GET /readyz`                                                                                                       | `GET /healthz`，`failureThreshold=3`                                         | 排空 10 秒 + `terminationGracePeriodSeconds=30`                                               | 水平，按 adapted 调用在途数                                |

> `/healthz` 与 `/readyz` 是**运维端点**，不属于 [OpenAPI 契约](../contracts/openapi.yaml) 的业务契约，与 [本地开发环境](./local-dev.md) §4 保持一致。另：CPU limit 取 request 的 2 倍，避免 CPU throttling 直接转化为 p99 劣化（红线 RL-01）；内存 limit 与 request 相等，超限即异常重启；`--max-old-space-size` 按 limit 减去 256 MB 的原生内存与 OTel 缓冲余量取值。

**3.3 控制台 BFF、编排执行器与适配运行时**：控制台的"后端"角色由 `agentvisor-api` 承担，**不设独立 BFF 进程**——控制台直接调用 `/v1` 业务端点，理由是 [控制台视图规范](../platform/console-views.md) 的 CV-01 / CV-05 要求"求和、排序、状态判定"一律由后端算好，独立 BFF 会复制一套业务口径并造成双份口径漂移（CV-10 已因此禁止前端乐观更新）；`agentvisor-console` 只承担静态资源：hashed assets 缓存 1 年并 `immutable`，`index.html` **不缓存**（保证发布后 5 秒内拿到新版本入口），`/projects/...` 前端路由回落 `index.html`，控制台的 SSE / WebSocket 通道复用 §5.1 的 `/v1` 与 `/ws` 路由。`agentvisor-orchestration-worker` 使用任务队列 `TEMPORAL_TASK_QUEUE=agentvisor-orchestration`、命名空间 `TEMPORAL_NAMESPACE=agentvisor`，关键变量 `TEMPORAL_CLIENT_TIMEOUT_MS=10000`、`TEMPORAL_WORKFLOW_TIMEOUT_MS=86400000`、`TEMPORAL_MAX_HISTORY_EVENTS=5000`；`agentvisor-adapter-runtime` 负责 `contract_mode=adapted` 的协议适配、输出 Schema 校验与归一化（M2-4 / M2-5），开关 `PLATFORM_FEATURES_ADAPTER=true`，关闭后注册 `adapted` 返回 `20015`。

**规则 DT-04**：`agentvisor-orchestration-worker` 的优雅停机窗口必须**长于** api（20 秒 vs 10 秒）。Temporal worker 收到 SIGTERM 后需完成当前 activity 的 heartbeat 与让出，否则 workflow 被判超时并重试，直接放大执行态镜像滞后（M4-3 要求镜像延迟 p95 < 3 s）。

**3.4 异步任务执行进程（`agentvisor-worker-task`）**：这是**纯后台进程**——它用 `createApplicationContext` 启动，**不监听 HTTP**，因此**没有业务端点**（`/healthz` / `/readyz` 属运维端点，见 3.2）。它有三个旋钮，全部来自环境变量（[配置清单 §1](../operations/config-env.md)）：

| 旋钮                   | 变量                              | 默认值 | 作用                                                              |
| ---------------------- | --------------------------------- | ------ | ----------------------------------------------------------------- |
| 轮询周期               | `PLATFORM_TASK_POLL_INTERVAL_SEC` | `1`    | 每轮之间的间隔；**直接决定"受理 → 执行"的延迟**与数据库的轮询压力 |
| 每轮每租户的取任务批量 | `PLATFORM_TASK_POLL_BATCH_SIZE`   | `50`   | 批量越大吞吐越高，但单轮占用连接池的时间也越长                    |
| 24 小时上限            | `PLATFORM_TASK_MAX_HOURS`         | `24`   | 超过未完成的置终态 `timeout` 并记 `30009`                         |

> **为什么轮询周期要单列一个变量**：api 进程内的轮询是**硬编码**的 1 秒（本地形态，任务量小）；生产上由 `worker-task` 独立 Deployment 承担时，这个进程**没有别的旋钮**——周期就是它唯一的调节手段。`PLATFORM_TASK_POLLER_ENABLED` **管不到它**：那个开关只决定 api 进程内要不要轮询（本地形态），worker 存在的意义**就是**轮询。
>
> **扩缩容维度**按在途任务数（见 3.2）；受理侧（api）加的水位与执行侧（worker）减的水位**必须是同一个 Redis 键**（`tenant:{tenant_id}:project:{project_id}:inflight_tasks` + `RATE_LIMIT_REDIS_KEY_PREFIX`）——键不一致则在途任务数只增不减，限流会在跑了一段时间之后把整个租户拒之门外（CT-111 / RQ-19）。

## 4. 有状态依赖

| 依赖              | 本地端口                 | 生产形态                                    | 高可用方式                                     | 备份与恢复                                                             | 故障时的降级行为                                                                                                                                                                                                          |
| ----------------- | ------------------------ | ------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres`        | `5432`                   | 托管主库 + 1 只读副本 + 异地灾备副本        | 自动故障切换（≤ 60 秒）；`max_connections=500` | 每日全量逻辑备份 + WAL 连续归档（PITR，保留 7 天）；恢复演练每季度一次 | **不降级**。连接失败按 `50004 DB_ERROR` 返回；连接池重试 3 次（间隔 200 ms）后快速失败。**禁止**切到只读副本继续写，避免流水缺口破坏 M2-9 的完整率口径                                                                    |
| `redis`           | `6379`                   | 托管主从 + 自动故障切换                     | 自动 failover；`maxclients=1000`               | AOF + RDB；限流计数可重建，备份仅用于加速冷启动                        | **fail-closed**（[配置清单](../operations/config-env.md) §3）。不可用时限流判定为"拒绝"，返回 `10006` 并记录 `50002 DEPENDENCY_UNAVAILABLE`；**禁止**降级为放行                                                           |
| `nats`            | `4222` / `8222`          | 托管 JetStream 集群 3 节点                  | 3 副本 + 副本间复制                            | 文件卷 + 对象存储快照；保留期按 `events_days=30` 对齐                  | **不阻断主链路**（ADR-0010 决策 6）。业务写成功，事件滞留 `event_outbox`；对外返回 `50005 MQ_UNAVAILABLE` 仅表示事件发布受阻；超过重试上限转 `dead_lettered`                                                              |
| `temporal`        | `7233`（UI `8233`）      | 托管，或自建 3 副本 + 其专属 PG 库          | 3 副本 Frontend/Worker + 持久化库多 AZ         | 持久化由其 PG 库承担，纳入同一备份策略与 RPO 口径                      | `run` 返回 `50008 TEMPORAL_UNAVAILABLE`（HTTP 503）；编排定义接口不受影响；执行态镜像退化为最后一次已知值并标记"镜像滞后"。**禁止**自研降级执行路径（[ADR-0004](../adr/0004-temporal-as-orchestration-engine.md) 决策 7） |
| 对象存储（MinIO） | `9000` / `9001`          | 托管 S3 兼容服务（多区 + 版本化）           | 由托管方承担                                   | 版本化 + 跨区复制；生命周期按 `call_records_days=30` 归档              | 上传失败返回 `50009 STORAGE_ERROR`；结果超过 `PLATFORM_RESULT_INLINE_MAX_BYTES=262144` 且外置失败时任务置 `failed`（`30010 TASK_FAILED`），**禁止**静默截断或把大结果塞回响应体                                           |
| `otel-collector`  | `4317` / `4318` / `8888` | DaemonSet（每节点 1 个）+ 3 副本网关        | 节点级冗余 + 网关 3 副本跨 AZ                  | 无状态（配置走 Git），不备份                                           | 队列满时丢弃并计数（暴露为基础设施指标）；上报丢失**不影响业务链路**，但会拉低 M3-7 的链路闭合率，须由基础设施告警单独覆盖                                                                                                |
| `prometheus`      | `9090`                   | 自建集群 2 副本 + remote-write 远端长期存储 | 2 副本 + 远端存储双写                          | 本地 TSDB 保留 15 天（与本地 compose 一致）；远端存储承担长周期回溯    | 查询不可用时 `metric_query` 返回错误，采样类 SLI 判定降级并注明。**不直接暴露给租户**                                                                                                                                     |
| `loki`            | `3100`                   | 自建集群 3 副本（chunk 落对象存储）         | 3 副本跨 AZ                                    | chunk 存储对象存储化；保留期 `logs_days=14`                            | 查询不可用时日志接口报错；**不影响调用链路**；排障窗口退化为 14 天                                                                                                                                                        |
| `keycloak`        | `8081`                   | 外部托管 IdP（多区部署）                    | 由 IdP 承担                                    | 平台**不备份**用户数据（平台不建 users 表，C-46）                      | JWKS 缓存 `AUTH_JWKS_CACHE_SEC=300`；`AUTH_JWKS_REFRESH_FAILOPEN` 在 prod **必须为 `false`**，拉取失败即拒绝新令牌，不放行旧缓存                                                                                          |

**故障降级路径**（单个依赖失效时的对外行为）：

```mermaid
flowchart TD
  AUTH{"入站请求：JWT 有效?"} -->|否| E401["401 · 40002 / 40006"]
  AUTH -->|是| RD{"Redis 可用?"}
  RD -->|否| E10006["10006 限流拒绝 · fail-closed + 50002"]
  RD -->|是| PG{"PostgreSQL 可用?"}
  PG -->|否| E50004["50004 DB_ERROR"]
  PG -->|是| KMS{"KMS 可用?"}
  KMS -->|否| E50007["50007 SECRET_UNAVAILABLE"]
  KMS -->|是| TMP{"编排提交?"}
  TMP -->|不可用| E50008["50008 TEMPORAL_UNAVAILABLE"]
  TMP -->|可用| AGENT["调用智能体"] --> S3{"结果需外置?"}
  S3 -->|上传失败| E50009["50009 STORAGE_ERROR"]
  S3 -->|成功| OK["2xx + call_records 落库"] --> OB["event_outbox 落库（同事务）"] --> NT{"NATS 可用?"}
  NT -->|否| E50005["50005 MQ_UNAVAILABLE · 主链路仍成功"]
  NT -->|是| PUSH["SSE / WebSocket 推送"]
```

**规则 DT-05**：上表中**所有**"降级行为"都必须与 [SLO 与可观测性](./observability-slo.md) §2.8 的依赖错误码集合（`50002` / `50003` / `50004` / `50005` / `50007` / `50008` / `50009`）一一对应；新增依赖必须同步登记错误码。

**规则 DT-06**：PostgreSQL 应用连接角色必须是 `NOSUPERUSER NOBYPASSRLS`（`DATABASE_USER=visor_app`）。超级用户始终绕过 RLS，即使表已 `FORCE ROW LEVEL SECURITY`（[多租户隔离](../domain/tenancy-isolation.md) R-04；[容量测试](./capacity-testing.md) CT-07）。

**规则 DT-07**：`max_connections` 必须 ≥ `ceil(副本数 × DATABASE_POOL_MAX ÷ 0.6)`。生产档：`12 × 20 ÷ 0.6 = 400` → 取 **500**（应用连接 240，占比 48%），预留 260 给迁移 Job、运维与监控。

## 5. 网络与暴露面

**5.1 Ingress 路由表**

| 路径前缀                                  | 后端                 | 端口   | 说明                                                                                                                                       |
| ----------------------------------------- | -------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `/`                                       | `agentvisor-console` | `8080` | 前端 SPA；`/projects/...` 路由回落 `index.html`                                                                                            |
| `/v1`                                     | `agentvisor-api`     | `8080` | 全部业务 API（[OpenAPI 契约](../contracts/openapi.yaml) 的路径前缀）                                                                       |
| `/v1/projects/{project_id}/events/stream` | `agentvisor-api`     | `8080` | SSE 兜底通道：**关闭响应缓冲**，读超时 ≥ 3600 秒                                                                                           |
| `/ws`                                     | `agentvisor-api`     | `8080` | WebSocket 通道（与 SSE 推送同一批事件；[OpenAPI 契约](../contracts/openapi.yaml) 的 `events/stream` 描述中以文字约定，未固化为 REST 路径） |
| `/healthz` `/readyz`                      | `agentvisor-api`     | `8080` | **仅集群内 + 运维白名单网段**，不经公网 Ingress                                                                                            |

**规则 DT-08**：SSE 路径必须在 Ingress 上单独关闭代理缓冲并延长读超时。缓冲未关闭时 `Last-Event-ID` 断线续传与"智能体上下线 ≤ 5 秒反映到控制台"两个目标都会失效。

**规则 DT-09**：`/healthz` 与 `/readyz` **禁止**出现在公网 Ingress 路由表中。探针端点暴露等于泄露内部拓扑与依赖状态。

**5.2 内外网边界**

| 边界                     | 规则                                                                                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 公网 → Ingress → 应用    | 只允许公网访问 `443`（`80` 仅做跳转，TLS 在 Ingress 终止）；Ingress 只允许其 Controller 命名空间的 Pod 访问 `agentvisor-api` / `agentvisor-console` 的 `8080`；Manifest 的 R-08 规则要求 prod 的智能体 `base_url` 必须为 https |
| 应用 → 有状态依赖        | 只允许集群内 Service DNS；出集群的流量一律经 egress 网关                                                                                                                                                                       |
| 应用 → 智能体            | 智能体通常在**客户内网**。出网必须经 egress 网关做目标白名单校验（SSRF 防护），允许目标来自 Manifest `runtime.base_url` 的登记值，**禁止**进程内直接解析任意目标地址                                                           |
| 租户 → Prometheus / Loki | **禁止**。二者只在集群内；对租户的指标查询一律经平台 `metric_query`（[ADR-0011](../adr/0011-observability-stack-otel-prometheus-loki.md) 决策 7）                                                                              |

**5.3 NetworkPolicy 意图**（命名空间默认 **deny-all ingress + deny-all egress**，再按下列意图放行）

| Policy                                                      | 作用对象                               | 允许来源                              | 允许目的                                                                                                                                    |
| ----------------------------------------------------------- | -------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `np-allow-ingress-to-api` / `np-allow-ingress-to-console`   | `agentvisor-api`、`agentvisor-console` | Ingress Controller 命名空间（`8080`） | —                                                                                                                                           |
| `np-allow-api-to-deps`                                      | `agentvisor-api`                       | —                                     | `postgres:5432`、`redis:6379`、`temporal:7233`、`nats:4222`、`minio:9000`、`otel-collector:4317`、Vault `8200`、Keycloak `443`、egress 网关 |
| `np-allow-workers-to-pg`                                    | 全部 `agentvisor-worker-*`             | —                                     | `postgres:5432`；`worker-outbox` 额外允许 `nats:4222`；`worker-alert` 额外允许 `prometheus:9090`                                            |
| `np-allow-metric-query-to-prometheus`                       | `agentvisor-api`（metric_query 模块）  | —                                     | `prometheus:9090`；**其余 Pod 一律拒绝**                                                                                                    |
| `np-allow-otel-to-backends` + `np-deny-external-prometheus` | `otel-collector` / 全部                | —                                     | `otel-collector` 放行 `prometheus:9090`、`loki:3100`、远端长期存储；其余 Pod 显式拒绝直连 `prometheus:9090` / `loki:3100`                   |

**规则 DT-10**：NetworkPolicy 的默认动作必须是 deny-all。任何放行条目必须能对应到 §5.2 的某条边界意图，不得出现"先放行后收紧"的临时规则。

**规则 DT-11**：egress 规则必须显式列出目的 CIDR 或 Service，不得出现 `0.0.0.0/0` 的出网放行。智能体出网目标以登记白名单为准，未登记目标一律拒绝并记 `audit_events`。

## 6. 数据库迁移 Job

**6.1 Job 规格与迁移顺序**（顺序固定为 ① 备份（逻辑备份 + 快照）→ ② 迁移 Job 逐个执行 → ③ 冒烟测试 → ④ 同步 `docs/data/database-ddl.sql` 基线）

| 项                     | 值                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 名称 / 镜像 / 连接角色 | `agentvisor-migrate`（每次发布一个新 Job，按发布单编号命名）；镜像 `registry.internal/agentvisor-migrate:<git-short-sha>`，内含 `psql`（PostgreSQL 16 client）与 `docs/data/migrations/*.sql`，生产引用 **digest**（`image@sha256:...`），禁止 `latest`；迁移与建表阶段可用超级用户，运行期应用连接必须 `visor_app`     |
| 命令                   | `psql -v ON_ERROR_STOP=1 -f /migrations/<NNNN>_<name>.sql`，逐个按四位数升序执行                                                                                                                                                                                                                                        |
| 互斥与超时             | 执行前 `pg_advisory_lock(<DATABASE_MIGRATION_LOCK_TIMEOUT_MS>, <DATABASE_MIGRATION_ADVISORY_LOCK_KEY>)`，默认 `pg_advisory_lock(60000, 771122)`；`DATABASE_MIGRATION_LOCK_TIMEOUT_MS=60000`，拿不到锁即失败退出，**不无限排队**；语句超时 `DATABASE_STATEMENT_TIMEOUT_MS=5000`，锁超时 `DATABASE_LOCK_TIMEOUT_MS=10000` |
| 资源 / 并发 / 网络     | `requests: 500m / 256Mi`，`limits: 1000m / 512Mi`，`restartPolicy: Never`，`backoffLimit: 0`；同一环境**同时只允许一个**迁移 Job（流水线串行化 + advisory lock 双重保证）；NetworkPolicy 只放行 `postgres:5432` 与密钥服务                                                                                              |
| 失败处置               | ① 备份失败 → **不执行迁移**，中止发布；② 任一迁移文件失败 → Job 失败退出，**不执行后续文件**，不自动重试；③ 执行 `docs/data/ddl-smoke-test.sql` 要求 **20 条全 PASS、0 FAIL**，有 FAIL → 中止发布，**不得**跳过继续；④ 基线不同步 → CI 的 DDL 漂移校验失败，阻塞下一次发布                                              |

**6.2 锁风险控制**

| 风险                               | 判定                                                                                   | 控制手段                                                                                                                                                                |
| ---------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 大表 DDL 阻塞写入 / 加可空列的长锁 | 触及 `call_records` / `audit_events` / `event_outbox`，或 `ALTER TABLE ... ADD COLUMN` | 索引一律 `CREATE INDEX CONCURRENTLY`；需要 `CONCURRENTLY` 的语句**单独提交**，不包在显式事务里；`ACCESS EXCLUSIVE` 为瞬时锁，配合 `DATABASE_LOCK_TIMEOUT_MS=10000` 兜底 |
| 改类型 / `SET NOT NULL` / 大表回填 | 长持锁或与在线写竞争，视为高风险                                                       | 必须拆成**独立迁移**；`SET NOT NULL` 不得与加列同文件；回填必须分批（每批带 `LIMIT`）、可中断可续跑，不与结构变更同迁移                                                 |
| 收紧 CHECK 约束                    | 新值无法还原                                                                           | 标记"可回滚（受限）"；回滚前必须先清理违规数据                                                                                                                          |
| `event_outbox` 分区                | `dedupe_key` 全局唯一约束无法在分区父表表达                                            | **不做分区**（CT-04），改用保留期批量归档                                                                                                                               |

**6.3 向后兼容与迁移-发布的时间关系**（三步走 expand → migrate → contract）

```text
版本 N（发布前）    迁移 A：ADD COLUMN <col> NULL / 带 DEFAULT   ← 迁移先行
版本 N（发布中）    代码 A：开始双写新列，旧列仍权威            ← 迁移后行
版本 N+1 / N+2      迁移 B：独立收紧约束（可选）；迁移 C：DROP COLUMN（删列跨两版）
```

**规则 DT-12**：迁移 Job 必须在**应用滚动开始之前**完成并通过冒烟（发布拓扑见 §11）。迁移先行保证新代码上线时新列已存在，旧代码上线期间旧列仍可读。

**规则 DT-13**：应用回滚与数据库回滚**解耦**。回滚应用时默认**不回滚 DDL**（[发布与灰度](./release-rollout.md) RO-12）；只有在"迁移已执行但新应用尚未发布"且迁移标注为"可回滚"时才执行 `.down.sql`，且需双人确认并在执行后立即跑冒烟。

**规则 DT-14**：清理作业（`agentvisor-worker-cleanup`）与迁移 Job **禁止**在同一窗口并发执行。清理会批量 `DELETE` 大表，与 DDL 叠加会放大锁等待。调度上：清理固定每日 02:00，迁移只允许在低峰窗口（建议 03:00 ~ 05:00）执行。

## 7. 弹性与 HPA

| 组件                                            | 指标                                                                                                                                                                           | 目标值     | min | max | 扩容窗口 | 缩容窗口 | 稳定窗口              | 缩容策略        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | --- | --- | -------- | -------- | --------------------- | --------------- |
| `agentvisor-api`                                | CPU 使用率（占 request 的比例）**70%**；平台 QPS（`agent_call_total` 1 分钟速率，带 `call_kind!="debug"` 过滤）**120 req/s 每副本**；在途请求数 `agent_inflight` **40 每副本** | 三者取 max | 12  | 36  | 60 s     | 300 s    | 扩容 0 s / 缩容 300 s | 每轮最多 +4 Pod |
| `agentvisor-worker-outbox` / `-alert` / `-task` | outbox 待投递积压行数（`status IN ('pending','failed')`）**10000 行**；alert 规则评估积压 **200 条**；task 在途异步任务数 **200 条**                                           | 见左       | 2   | 8   | 60 s     | 300 s    | 缩容 300 s            | 每轮最多 +2 Pod |
| `agentvisor-orchestration-worker`               | Temporal 任务队列积压深度                                                                                                                                                      | 200        | 3   | 12  | 120 s    | 600 s    | 缩容 600 s            | 每轮最多 +3 Pod |
| `agentvisor-adapter-runtime`                    | adapted 调用的在途数                                                                                                                                                           | 50 每副本  | 4   | 16  | 60 s     | 300 s    | 缩容 300 s            | 每轮最多 +4 Pod |

**规则 DT-15**：HPA 的 `minReplicas` **不得低于** [容量测试](./capacity-testing.md) §4 的规格下限（生产 12、预发 9、开发 2）。HPA 只能向上扩，不能把副本数缩到容量模型推导值以下——否则 30 天窗口的容量结论立即失效。

**规则 DT-16**：缩容稳定窗口**不得低于 300 秒**（`agentvisor-orchestration-worker` 为 600 秒）。滚动发布、批处理、定时任务都会造成短时负载尖峰，稳定窗口过短会导致副本数反复抖动。

**规则 DT-17**：HPA 的扩容上限（`max`）必须让集群在**单 AZ 故障**时仍能承载目标负载：生产 `api` 的 `max=36`，单 AZ 故障后剩余 2 AZ 承载 24 副本 ≥ 12 基线。

**规则 DT-18**：HPA 指标必须与 [SLO 与可观测性](./observability-slo.md) 的指标名一致。CPU 使用率以 `requests` 为分母；QPS 使用 `agent_call_total` 且**必须**带 `call_kind!="debug"` 过滤（SLI-R-03 / SLI-R-08），否则调试流量会误触发扩容。

**规则 DT-19**：staging 与 prod 使用**独立的 HPA 配置**。staging 的 `min`/`max` 按 §13 的 70% 规格独立设定，禁止共用同一份 values。

## 8. 多可用区与容灾

**8.1 AZ 分布**：**3** 个可用区（`az-a` / `az-b` / `az-c`）。无状态组件用 `topologySpreadConstraints`（`maxSkew=1`、`topologyKey=topology.kubernetes.io/zone`、`whenUnsatisfiable=ScheduleAnyway`）；托管 PostgreSQL 主库 + 只读副本跨 2 个 AZ，托管 Redis 主从跨 2 个 AZ，自建 Prometheus / Loki / Temporal / NATS 副本按 `maxSkew=1` 分布在 3 个 AZ。故障域要求：单 AZ 整体不可用时，剩余 2 AZ 必须能承载**全部基线负载**（api 单 AZ 上不超过 8 副本）。PodDisruptionBudget：`agentvisor-api` `minAvailable=9`（基线 12 的 75%）、`agentvisor-worker-*` `minAvailable=1`、`agentvisor-console` `minAvailable=2`。

**8.2 RPO / RTO**

| 对象                         | RPO                    | RTO           | 说明                                                                          |
| ---------------------------- | ---------------------- | ------------- | ----------------------------------------------------------------------------- |
| PostgreSQL                   | **≤ 5 分钟**           | **≤ 30 分钟** | WAL 连续归档到异地存储；主库故障自动切换（≤ 60 秒）后，从归档追平需 ≤ 20 分钟 |
| 对象存储                     | ≤ 15 分钟              | ≤ 60 分钟     | 跨区复制延迟；大结果丢失只影响 `__ref` 引用的历史结果，不影响调用事实         |
| Prometheus（远端存储）/ Loki | ≤ 5 分钟               | ≤ 2 小时      | 本地 TSDB 保留 15 天、Loki chunk 落对象存储；远端承担长周期回溯               |
| 密钥服务（Vault）            | 0（多副本 + 复制因子） | ≤ 15 分钟     | 密钥丢失不可接受；恢复后需按 [密钥管理](./secrets-management.md) 抽样验证解密 |
| 平台应用层                   | 0（有状态在数据库）    | ≤ 5 分钟      | 镜像按 digest 固定，回滚 ≤ 5 分钟（M5-6）                                     |

**8.3 与事故响应的衔接**：**判定**用 [发布与灰度](./release-rollout.md) §7.1 的 RB-01 ~ RB-08（任一满足即可宣布回滚，不等趋势确认）；**止损**优先回滚镜像 digest（≤ 2 分钟），再回退灰度权重或停用故障部署（≤ 1 分钟）；**隔离**按 §4 的降级行为执行，跨租户命中写 `audit_events`（[多租户隔离](../domain/tenancy-isolation.md) R-07）；**排障**按 [故障排查手册](./runbooks/troubleshooting.md) 的定位路径，用指标—日志—链路三段式还原；**恢复验证**必须在数据库恢复后以 `visor_app` 身份跑一次跨租户读断言（RLS-1 ~ RLS-9，[数据库迁移指南](../data/migration.md) §8）。

**规则 DT-20**：数据库恢复演练后，**必须**重新执行 `docs/data/ddl-smoke-test.sql` 的 20 条用例（尤其 RLS-1 ~ RLS-9）。恢复后的库可能因角色属性被改（如误用超级用户）而使 RLS 静默失效（[多租户隔离](../domain/tenancy-isolation.md) §4.1 的实测证据）。

**规则 DT-21**：单 AZ 故障演练每半年一次，验证剩余 2 AZ 承载全量负载的能力；演练期间禁止同时进行发布。

## 9. 配置与密钥注入

**9.1 注入方式**

| 类别           | 载体                                                   | 装载方式                                                                                                         | 规则                                                                                                                                |
| -------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 非敏感变量     | **ConfigMap**                                          | `envFrom.configMapRef` 或逐项 `env.valueFrom.configMapKeyRef`                                                    | 变更走配置管理变更单；ConfigMap 变更**不触发**滚动（进程启动即读，运行期不变）                                                      |
| 敏感变量（⛔） | **Secret**（由 Vault CSI Driver 同步）+ `secretKeyRef` | 环境变量注入；文件型密钥用 **Secret 投影卷**（`volumes[].secret`，仅 `KMS_LOCAL_MASTER_KEY_FILE`，仅 local/dev） | **禁止**写入 ConfigMap、镜像层、Helm values 明文（CF-01 / SM-13）                                                                   |
| 业务可配值     | 数据库 `platform_settings`                             | 进程启动时读入快照                                                                                               | **不受**环境变量覆盖（CF-13）。限流优先级链：项目 `settings.rate_limits` > `platform_settings.rate_limits.default` > `RATE_LIMIT_*` |

**9.2 变量归类**（全部变量名以 [配置清单](../operations/config-env.md) 为准，本文不自造变量名）

| 注入层                               | 变量                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ConfigMap · 平台                     | `PLATFORM_ENV`、`PLATFORM_PUBLIC_URL`、`PLATFORM_HOST`、`PLATFORM_PORT`、`PLATFORM_REQUEST_TIMEOUT_MS`、`PLATFORM_MAX_PAYLOAD_BYTES`、`PLATFORM_RESULT_INLINE_MAX_BYTES`、`PLATFORM_TASK_MAX_HOURS`、`PLATFORM_SHUTDOWN_GRACE_MS`、`PLATFORM_FEATURES_ADAPTER`、`PLATFORM_FEATURES_ORCHESTRATION`、`PLATFORM_FEATURES_DEBUG`、`PLATFORM_METRIC_QUERY_ENABLED`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ConfigMap · 数据库                   | `DATABASE_HOST`、`DATABASE_PORT`、`DATABASE_NAME`、`DATABASE_USER`、`DATABASE_POOL_MIN`、`DATABASE_POOL_MAX`、`DATABASE_SSL`、`DATABASE_STATEMENT_TIMEOUT_MS`、`DATABASE_LOCK_TIMEOUT_MS`、`DATABASE_MIGRATION_LOCK_TIMEOUT_MS`、`DATABASE_MIGRATION_ADVISORY_LOCK_KEY`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ConfigMap · 依赖中间件 / 认证 / 限流 | `REDIS_*`（`REDIS_HOST` / `REDIS_PORT` / `REDIS_DB` / `REDIS_KEY_PREFIX` / `REDIS_TLS` / `REDIS_POOL_SIZE` / `REDIS_CONNECT_TIMEOUT_MS`）；`TEMPORAL_*`（`TEMPORAL_ADDRESS` / `TEMPORAL_NAMESPACE` / `TEMPORAL_TASK_QUEUE` / `TEMPORAL_TLS` / `TEMPORAL_CLIENT_TIMEOUT_MS` / `TEMPORAL_WORKFLOW_TIMEOUT_MS` / `TEMPORAL_START_TIMEOUT_MS` / `TEMPORAL_POLL_INTERVAL_MS` / `TEMPORAL_MAX_HISTORY_EVENTS`）；`S3_*`（`S3_ENDPOINT` / `S3_REGION` / `S3_BUCKET` / `S3_FORCE_PATH_STYLE` / `S3_TLS_VERIFY` / `S3_PRESIGN_TTL_SEC` / `S3_UPLOAD_TIMEOUT_MS`）；`KMS_*`（`KMS_PROVIDER` / `KMS_VAULT_ADDR` / `KMS_VAULT_AUTH_METHOD` / `KMS_VAULT_TRANSIT_KEY` / `KMS_KEY_ROTATION_DAYS` / `KMS_DEK_ROTATION_DAYS` / `KMS_KEY_CACHE_TTL_SEC`）；`AUTH_OIDC_ISSUER`、`AUTH_OIDC_AUDIENCE`、`AUTH_OIDC_JWKS_URL`、`AUTH_OIDC_CLIENT_ID`、`AUTH_JWKS_CACHE_SEC`、`AUTH_JWKS_REFRESH_FAILOPEN`、`AUTH_SIGNATURE_WINDOW_SEC`、`AUTH_AGENT_KEY_PREFIX`；`RATE_LIMIT_ENABLED`、`RATE_LIMIT_WINDOW_SEC`、`RATE_LIMIT_PROJECT_QPS`、`RATE_LIMIT_AGENT_QPS`、`RATE_LIMIT_STREAM_CONNECTIONS_PER_PROJECT`、`RATE_LIMIT_ASYNC_TASKS_PER_PROJECT`、`RATE_LIMIT_REGISTER_PER_MIN_PER_PROJECT`、`RATE_LIMIT_REDIS_KEY_PREFIX`、`RATE_LIMIT_TRUSTED_PROXY_HOPS` |
| ConfigMap · 可观测                   | `OTEL_*`（`OTEL_SERVICE_NAME` / `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_PROTOCOL` / `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` / `OTEL_PROPAGATORS` / `OTEL_RESOURCE_ATTRIBUTES`）；`PROMETHEUS_*`（`PROMETHEUS_REMOTE_WRITE_URL` / `PROMETHEUS_QUERY_URL` / `PROMETHEUS_TENANT_HEADER` / `PROMETHEUS_REMOTE_WRITE_BATCH_SIZE` / `PROMETHEUS_QUERY_TIMEOUT_MS` / `PROMETHEUS_QUERY_MAX_RANGE_SEC`）；`LOG_*`、`LOKI_*`（`LOKI_URL` / `LOKI_TENANT_ID` / `LOKI_QUERY_TIMEOUT_MS` / `LOKI_QUERY_MAX_LIMIT`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ConfigMap · 事件总线                 | `EVENT_BUS_URL`（**含凭据时改由 Secret 注入**，规则 CF-16）、`EVENT_BUS_ENABLED`、`EVENT_BUS_SUBJECT_PREFIX`、`EVENT_BUS_PUBLISH_MAX_ATTEMPTS`、`EVENT_BUS_PUBLISH_TIMEOUT_MS`、`EVENT_BUS_PUBLISH_BATCH_SIZE`——仅 `agentvisor-worker-outbox` 消费                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Secret**（⛔）                     | `DATABASE_PASSWORD`、`REDIS_PASSWORD`、`AUTH_INTERNAL_TOKEN`、`AUTH_AGENT_KEY_PEPPER`、`KMS_VAULT_ROLE_ID`、`KMS_VAULT_SECRET_ID`、`KMS_VAULT_TOKEN`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY`、`OTEL_EXPORTER_OTLP_HEADERS`、`TEMPORAL_API_KEY`、`EVENT_BUS_URL`（含凭据时）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

> staging/prod 的 `KMS_PROVIDER` 固定为 `vault`（SM-01）；`KMS_VAULT_TRANSIT_KEY` 默认 `agentvisor-kek`，KEK 轮换周期 `KMS_KEY_ROTATION_DAYS=90` 天，DEK `KMS_DEK_ROTATION_DAYS=30` 天。

**9.3 启动时读取行为**：（1）**必填校验先行**（CF-02）——缺失任一必填变量则打印**全部**缺失项并以**退出码 2** 退出，不带病启动；（2）**环境一致性校验**——`KMS_PROVIDER=local` 且 `PLATFORM_ENV ∈ {staging, prod}`、`LOG_FORMAT=pretty` 在非 local 环境、`AUTH_JWKS_REFRESH_FAILOPEN=true` 在 prod，三者任一命中即启动失败；（3）**快照加载**——启动时读入 `platform_settings` 的 `rate_limits.default` / `alert_rules.default` / `retention.default` 快照，业务级开关（`feat.*`）按需读取、无需重启；（4）**优雅停机**——`SIGTERM` 后停止接受新请求，等待在途请求完成（上限 `PLATFORM_SHUTDOWN_GRACE_MS=15000`），超时强制退出。

**规则 DT-22**：staging 与 prod 的**全部** ⛔ 变量只能来自密钥服务。用 `.env` 覆盖 ⛔ 变量在 staging/prod 视为部署事故，必须在发布单记录并立即纠正。

## 10. 资源配额与成本

**10.1 requests / limits 汇总（生产档，按组件族）**

| 组件族                                                      | 副本           | cpu req     | cpu limit   | mem req      | mem limit    | Node 参数                  |
| ----------------------------------------------------------- | -------------- | ----------- | ----------- | ------------ | ------------ | -------------------------- |
| `agentvisor-api`（含 metric_query 模块）                    | 12             | 24000m      | 48000m      | 12Gi         | 12Gi         | `--max-old-space-size=768` |
| `agentvisor-worker-health` / `-alert` / `-outbox` / `-task` | 各 2（合计 8） | 8000m       | 16000m      | 4Gi          | 4Gi          | `--max-old-space-size=384` |
| `agentvisor-orchestration-worker`                           | 3              | 3000m       | 6000m       | 3Gi          | 3Gi          | `--max-old-space-size=768` |
| `agentvisor-adapter-runtime`                                | 4              | 4000m       | 8000m       | 2Gi          | 4Gi          | `--max-old-space-size=384` |
| `agentvisor-console`                                        | 3              | 300m        | 1500m       | 192Mi        | 384Mi        | —（nginx）                 |
| `otel-collector`                                            | 3              | 1500m       | 3000m       | 1536Mi       | 3Gi          | —（Go）                    |
| `agentvisor-worker-cleanup`（CronJob，临时）                | 1              | 500m        | 1000m       | 512Mi        | 1Gi          | `--max-old-space-size=384` |
| `agentvisor-migrate`（Job，临时）                           | 1              | 500m        | 1000m       | 256Mi        | 512Mi        | —                          |
| **合计（含两个临时单元）**                                  | —              | **41.8 核** | **84.5 核** | **23.4 GiB** | **27.9 GiB** | —                          |

> 常驻部分（剔除 `worker-cleanup` 与 `agentvisor-migrate` 两个临时单元）为 **40.8 核 / 22.7 GiB**，与 §10.3 的配额口径一致。

**10.2 容量换算：2000 QPS → 副本数**

```text
CPU 需求     N_cpu = (Q × c_cpu) / (1 - h) = (2000 × 0.008) / 0.7 = 22.86 → 24 核
副本数       每副本 2 核（容量测试 §2 假设表）→ ceil(24 / 2) = 12 副本
单副本负载   实际 2000 / 12 = 166.7 req/s；理论上限 2 核 × 1000 ms / 8 ms = 250 req/s，含 30% 余量后 175 req/s；校验 12 × 175 = 2100 req/s ≥ 2000（余量 5%）
内存/连接    内存 12 × 1 GiB = 12 GiB（常驻 512 MB + 在途上下文 8 KB/请求）；数据库连接 12 × DATABASE_POOL_MAX(20) = 240，max_connections 500 占比 48%；Redis 连接 240，maxclients 1000
```

> 结论：**瓶颈在平台接入层，不在智能体**（容量测试 §3.1）。7500 个实例提供 150 万并发槽位，而需求仅 160。扩容维度因此只有一个——api 副本数。

**10.3 配额与成本**

| 项                                               | 数值                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 平台应用层 CPU / 内存 requests 合计              | **40.8 核 / 22.7 GiB**（api 24 + worker 8 + orchestration 3 + adapter 4 + console 0.3 + otel 1.5；**不含** ingress、otel DaemonSet 与两个临时单元）                                                                                                                                  |
| ingress / otel DaemonSet requests                | ingress-gateway **1.5 核 / 1.5 GiB**（3 × `500m` / `512Mi`）；otel DaemonSet **每节点 `100m` / `128Mi`**（§4 的每节点 1 个形态，按节点数 N 计入）                                                                                                                                    |
| 临时单元 requests                                | `worker-cleanup` + `agentvisor-migrate` 合计 **1.0 核 / 0.75 GiB**                                                                                                                                                                                                                   |
| 有状态依赖（若全部自建）CPU / 内存 requests 合计 | **28 核 / 92 GiB**（postgres 8 / 32、redis 2 / 8、nats 2 / 4、temporal 4 / 8、keycloak 2 / 4、minio 2 / 4、prometheus 4 / 16、loki 4 / 16）——**容量规划取值**，非实测；以 [容量测试](./capacity-testing.md) §5 的实测数据回填                                                        |
| 单节点可分配                                     | 8 vCPU / 32 GiB 节点扣除 kube-system、kubelet、OS 与 CNI 预留后 ≈ **6.7 核 / 28 GiB**                                                                                                                                                                                                |
| 总节点数                                         | 见下方「节点数推导」：**自建全部依赖 12 台**；**有状态依赖托管 8 台**；**节点池上限 27 台**（= otel DaemonSet 的 Pod 数上限，见 DT-31）                                                                                                                                              |
| Namespace ResourceQuota / LimitRange             | ResourceQuota：`requests.cpu=140`、`requests.memory=84Gi`、`limits.cpu=285`、`limits.memory=100Gi`、`pods=140`（口径见 DT-23：**覆盖 HPA 满配包络**，非基线）；LimitRange 默认值：`requests.cpu=500m`、`requests.memory=256Mi`、`limits.memory=1Gi`（下限保护，防止无规格 Pod 挤占） |
| 存储（生产档）                                   | **≥ 10 TB SSD**（容量测试 §5.2：堆表 + 索引 ≈ 9.1 TB，另留 WAL / 临时文件 / 膨胀余量）                                                                                                                                                                                               |

**10.3.1 节点数推导**（单节点 8 vCPU / 32 GiB，可分配 6.7 核 / 28 GiB；节点数取满足「核数余量 ≥ 10%」的最小整数）

```text
场景 A：全部依赖自建
  需求核数 = 40.8（应用层）+ 1.5（ingress）+ 1.0（临时单元）+ 28（有状态）+ 0.1 × N（otel DaemonSet）
  N = 11  →  可分配 73.7 核  ≥  71.3 + 1.1 = 72.4 核   余量  1.8%  ✗（不满足 10%）
  N = 12  →  可分配 80.4 核  ≥  71.3 + 1.2 = 72.5 核   余量 10.9%  ✓  →  取 12 台
  内存校验  可分配 12 × 28 = 336 GiB  ≥  22.7 + 1.5 + 0.75 + 1.5（DS）+ 92（有状态）= 118.45 GiB  ✓

场景 B：有状态依赖托管
  需求核数 = 40.8 + 1.5 + 1.0 + 0.1 × N
  N = 7   →  可分配 46.9 核  ≥  43.3 + 0.7 = 44.0 核   余量  6.6%  ✗
  N = 8   →  可分配 53.6 核  ≥  43.3 + 0.8 = 44.1 核   余量 21.6%  ✓  →  取 8 台
  内存校验  可分配 8 × 28 = 224 GiB  ≥  22.7 + 1.5 + 0.75 + 0.8（DS）= 25.75 GiB  ✓
```

> 节点数是**基线**口径：HPA 满配包络（133.0 核 / 76.3 GiB）超过基线节点池容量时，由 cluster autoscaler 按需扩容节点，节点池**上限 27 台**（见 DT-31）。**不要求**基线节点池静态满足 HPA 满配。
>
> **节点池上限怎么来的**（otel DaemonSet 每节点 1 个，Pod 数随节点数增长，故必须先定上限再算配额）：
>
> ```text
> 场景 A（全部依赖自建）满配：需求 = 130.3（平台满配，不含 DS）+ 28（有状态）+ 0.1 × N
>   6.7N ≥ 1.1 × (158.3 + 0.1N)  →  N ≥ 26.4  →  取 27 台（可分配 180.9 核 vs 需求 161.0 核，余量 12.4%）
> 场景 B（有状态依赖托管）满配：需求 = 130.3 + 0.1 × N
>   6.7N ≥ 1.1 × (130.3 + 0.1N)  →  N ≥ 21.8  →  取 22 台（可分配 147.4 核 vs 需求 132.5 核，余量 11.2%）
> 取两者较大者 → 节点池上限 27 台
> ```
>
> 27 台是**硬上限**：`pods=140` 的配额同时把节点数卡在 39 台（140 − 非 DS 的 101 Pod），所以 27 台不会撞配额。

**10.3.2 HPA 满配包络与 ResourceQuota 覆盖校验**

```text
HPA 满配（§7 的 max 同时打满；worker-health 未在 §7 表中，固定 2 副本）
  api            36 × 2000m / 4000m / 1Gi    = 72 核 req / 144 核 limit / 36 GiB
  worker         26 × 1000m / 2000m / 512Mi  = 26 核 req /  52 核 limit / 13 GiB
                 （health 2 固定 + outbox / alert / task 各 8）
  orchestration  12 × 1000m / 2000m / 1Gi    = 12 核 req /  24 核 limit / 12 GiB
  adapter        16 × 1000m / 2000m / 512Mi  = 16 核 req /  32 核 limit /  8 GiB req / 16 GiB limit
  console 3 × 100m / 500m / 64Mi             =  0.3 核 req /  1.5 核 limit / 0.19 GiB
  otel 网关 3 × 500m / 1000m / 512Mi         =  1.5 核 req /  3.0 核 limit / 1.5 GiB
  ingress 3 × 500m / 1000m / 512Mi           =  1.5 核 req /  3.0 核 limit / 1.5 GiB
  otel DaemonSet 27 × 100m / 500m / 128Mi     =  2.7 核 req / 13.5 核 limit / 3.4 GiB
  临时单元（cleanup / migrate 各 1）           =  1.0 核 req /  2.0 核 limit / 0.75 GiB
  ────────────────────────────────────────────────────────────────
  合计                                          = 133.0 核 req / 275.0 核 limit / 76.3 GiB req / 91.7 GiB limit
  Pod 数上限                                    = 36+26+12+16+3+3+3+27+2 = 128

ResourceQuota 现值 vs 满配包络
  requests.cpu   140 ≥ 133.0 ✓    limits.cpu    285 ≥ 275.0 ✓
  requests.memory 84Gi ≥ 76.3 ✓   limits.memory 100Gi ≥ 91.7 ✓
  pods            140 ≥ 128 ✓
```

> 本节的数值由 `tools/contract-check/check_resource_model.py` 从 §3.1、§7、§10.1 三张表**重新计算并比对**，任何组件规格或 HPA 上限变更后必须重跑该脚本（CI-27 的门禁之一）。

**规则 DT-23**：Namespace 的 `ResourceQuota` 必须覆盖 **HPA 满配包络**（§10.3.2），而**不是**仅覆盖基线 requests 合计（40.8 核）。只按基线设置配额时，HPA 扩容会在 `max` 之前就被静默拒绝——Pod 停在 `Pending` 且报 `FailedScheduling: exceeded quota`，而副本数不达标本身没有告警，表现为"平台莫名其妙扛不住流量"。任何组件的 `requests` 变更必须**同步更新 §3.1、§10.1 两张汇总表与 §10.3 配额**。

**规则 DT-31**：生产集群的**节点数必须按 §10.3.1 的推导式计算**（可分配 6.7 核 / 节点，核数余量 ≥ 10%），禁止用"基线 requests ÷ 节点规格"直接取整——那样算出的节点数会低估 otel DaemonSet、ingress 与临时单元，且没有任何余量。节点池**上限固定为 27 台**（= 满配口径下 cluster autoscaler 的扩容目标，含 otel DaemonSet 每节点 1 个的连带增长；`pods=140` 的配额把物理上限进一步卡在 39 台），由 cluster autoscaler 在基线与上限之间伸缩；节点数随任何组件 `requests` 变更必须同步复核 §10.3.1 与 §10.3.2 两张表。

## 11. 发布拓扑

**11.1 滚动策略**

| 组件                                                                                     | 策略          | maxSurge             | maxUnavailable | `minReadySeconds` | `progressDeadlineSeconds` |
| ---------------------------------------------------------------------------------------- | ------------- | -------------------- | -------------- | ----------------- | ------------------------- |
| `agentvisor-api`                                                                         | RollingUpdate | 25%（12 副本时 = 3） | **0**          | 10                | 600                       |
| `agentvisor-console`                                                                     | RollingUpdate | 25%（3 副本时 = 1）  | 0              | 5                 | 300                       |
| `agentvisor-worker-*` / `agentvisor-orchestration-worker` / `agentvisor-adapter-runtime` | RollingUpdate | 25%                  | 1              | 10                | 600                       |

**规则 DT-24**：`agentvisor-api` 的 `maxUnavailable` 必须为 **0**，且就绪门槛为 `minReadySeconds=10` 且就绪探针连续成功。`maxUnavailable=0` 意味着任一时刻至少有 12 个副本在服务，滚动期间容量不降级（红线 RL-04 是"平台 CPU > 75% 持续 10 分钟"，滚动期临时峰值不得触发）；新 Pod 在 `minReadySeconds` 内被摘出 Service 的观察期未结束前，不计入"就绪副本"，也不参与 PDB 的 `minAvailable` 计算。

**11.2 迁移先行的发布顺序**：① 备份 → ② 迁移 Job（expand）→ ③ 冒烟 20 条 → ④ api 滚动 → ⑤ worker 滚动 → ⑥ 观察窗 15 分钟。

| 步  | 动作                                                                 | 验证点                                                                | 回滚                                                         |
| --- | -------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------ |
| ①②  | 逻辑备份 + 存储快照 → 迁移 Job 执行                                  | 备份 ID 已记录；迁移 Job 退出码 0                                     | 备份失败或迁移失败 → 停止发布；不回滚 DDL（RO-12），前滚修复 |
| ③   | 冒烟测试                                                             | 20 条全 PASS                                                          | 中止发布                                                     |
| ④⑤  | `agentvisor-api` 滚动 → worker / orchestration-worker / adapter 滚动 | `rollout status` 成功；无 5xx                                         | `kubectl rollout undo`（≤ 2 分钟）                           |
| ⑥   | 15 分钟观察窗                                                        | SLI-01 / SLI-02 达标、5xx 为 0、无新增 `firing` 告警、流水完整率 100% | 按 RB-01 ~ RB-08 判定回滚                                    |

**规则 DT-25**：发布顺序固定为 **迁移 → api → worker**。worker 的新版本可能依赖新的列或新的事件结构，先滚 api 会让新 worker 对旧 api 产生不兼容假设。

**规则 DT-26**：生产部署清单必须写 `image@sha256:<digest>`，禁止使用 `latest` 或语义化标签直接引用；回滚同样通过 digest 精确指向上一制品。任一版本回滚 **≤ 5 分钟**（M5-6），回滚路径必须与 §11.2 的顺序镜像对应（先回滚应用，不默认回滚 DDL）。

## 12. 观测与告警拓扑

**12.1 上报与落点**

| 数据            | 上报方                                                                                                    | 通道                                                     | 落点                               | 查询入口                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------- |
| 指标            | `agentvisor-api` / `worker-*` / `orchestration-worker` / `adapter-runtime`；智能体侧**直连** remote-write | Prometheus remote-write（`PROMETHEUS_REMOTE_WRITE_URL`） | `prometheus` + 远端长期存储        | 平台 `metric_query`（`GET /v1/projects/{project_id}/agents/{agent_id}/metrics`） |
| 日志            | 平台进程（`LOG_FORMAT=json`）+ 智能体直连                                                                 | OTLP HTTP（`OTEL_EXPORTER_OTLP_ENDPOINT`）               | `otel-collector` → `loki`          | 平台 `GET /v1/projects/{project_id}/agents/{agent_id}/logs`                      |
| 链路            | 平台进程 + 智能体（`traceparent` 续接）                                                                   | OTLP gRPC（`OTEL_EXPORTER_OTLP_PROTOCOL=grpc`）          | `otel-collector` → 平台 trace 后端 | 平台 `GET /v1/calls/{trace_id}`                                                  |
| 调用事实 / 事件 | 平台内部写 → outbox                                                                                       | 数据库事务 / `event_outbox` → `nats`                     | `call_records` / `tasks`、`nats`   | 平台流水查询接口；SSE / WebSocket 通道                                           |

**规则 DT-27**：平台**不新增**日志或指标的写接口。智能体侧上报一律直连（[ADR-0011](../adr/0011-observability-stack-otel-prometheus-loki.md) 决策 4）；`OTEL_EXPORTER_OTLP_HEADERS` 是唯一的上报认证凭据，走密钥服务注入。

**12.2 告警落点与只读实例**

| 告警类型                                                                                                                 | 评估者                    | 落点                                   | 通知通道                                                               |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------- | -------------------------------------- | ---------------------------------------------------------------------- |
| 智能体侧告警（`agent_offline` / `high_error_rate` / `p99_latency_high` / `concurrency_saturated` / `task_failure_rate`） | `agentvisor-worker-alert` | `alerts` 表（`notify_state` 结构固定） | 控制台 + 平台通知渠道；告警链路**两段时延**（C-148）：触发后链路 < 60s |
| 平台基础设施告警（Prometheus 存储占用 / Loki 索引大小 / Collector 丢弃计数 / 数据库连接池占用）                          | Prometheus 侧独立规则     | **不写入** `alert_rules` / `alerts`    | 独立值班通道                                                           |
| 发布期影子流量告警                                                                                                       | 发布流水线                | 不进入平台告警表                       | 发布流水线通道（[发布与灰度](./release-rollout.md) SH-A-04）           |

> 基础设施告警独立配置的原因：`alert_rules.metric` 的 CHECK 约束限定为 7 个能力名，基础设施指标不在其中，且 `alert_rules.expr` 由平台预置、用户不可自定义（C-29 / SLI-R-09）。运维大屏使用只读副本：PostgreSQL 只读副本（跨 AZ）、Prometheus 与 Loki 的只读查询端点，只读账号 + `metric_query` 的服务端租户注入（SLI-R-02 / C-30）；运维排障**禁止**直连 Prometheus / Loki（ADR-0011 决策 7 第 1 条），排障走平台接口 + 平台侧运维通道并留审计痕迹。

## 13. 环境拓扑

| 项                                       | dev（本地 compose）                                                                                               | staging                                              | prod                                           |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------- |
| 部署形态 / `PLATFORM_ENV` / 可用区       | `deploy/compose/docker-compose.yml` / `local` / 单机                                                              | K8s 命名空间 `agentvisor-staging` / `staging` / 3 AZ | K8s 命名空间 `agentvisor-prod` / `prod` / 3 AZ |
| 数据库 / `DATABASE_SSL`                  | compose `postgres`（`5432`），单实例 / `disable`                                                                  | 托管单主 + 1 只读副本 / `require`                    | 托管主 + 1 只读副本 + 异地灾备 / `verify-full` |
| `api` 副本 / 每副本 CPU·内存             | **2**（= [容量测试](./capacity-testing.md) §4 开发档基线，DT-15 的下限；compose 本地单机可只起 1）/ 1 核 · 512 MB | **9**（= 12 × 75%）/ 2 核 · 1 GiB                    | **12** / 2 核 · 1 GiB                          |
| `DATABASE_POOL_MAX` / `max_connections`  | 5 / 50                                                                                                            | 20 / 300                                             | 20 / 500                                       |
| 租户 / 智能体 / QPS                      | 3 / 20 / 50                                                                                                       | 20 / 500 / 500                                       | 100 / 5000 / 2000                              |
| 存储 / `call_records` 保留期             | 50 GB / 7 天                                                                                                      | 300 GB / 7 天                                        | ≥ 10 TB SSD / 30 天                            |
| `KMS_PROVIDER`                           | `local`（`KMS_LOCAL_MASTER_KEY_FILE`）                                                                            | `vault`（AppRole）                                   | `vault`（AppRole）                             |
| `LOG_FORMAT` / `PLATFORM_FEATURES_DEBUG` | `pretty` / `true`                                                                                                 | `json` / `false`                                     | `json` / `false`                               |
| `OTEL_TRACES_SAMPLER_ARG`                | 1.0                                                                                                               | 1.0                                                  | **≤ 0.1**                                      |
| `AUTH_JWKS_REFRESH_FAILOPEN`             | `false`                                                                                                           | `false`                                              | **必须 `false`**                               |

> **规则 DT-28**：staging 的 api 副本数、CPU 与内存规格**必须 ≥ 生产的 70%**（本表为 75%）。这是 [里程碑](../roadmap/milestones.md) M5-4 的阻塞项，也是 [容量测试](./capacity-testing.md) CT-02 的规则；不满足时 M5-3 的容量数据不可信，发布被阻塞。
>
> **规则 DT-29**：staging 与 prod 的差异**只允许**在"规模、可用区数、采样率、保留期"四类参数上；**禁止**在 prod 关闭而在 staging 开启任何功能开关（包括 `PLATFORM_FEATURES_*` 与 `feat.*` 业务开关）。

## 14. 从 compose 到 K8s 的迁移步骤

```mermaid
flowchart TD
  S0["步骤 0 · 冻结本地基线 + 构建制品<br/>以 local-dev.md 的 17 个服务（10 依赖 + 7 平台进程）与端口为准；api / worker-health / orchestration-worker 的 sha 标签镜像"] --> S2["步骤 2 · 有状态依赖<br/>托管 PG / Redis / S3 / IdP"]
  S2 --> S3["步骤 3 · 观测栈<br/>otel-collector / prometheus / loki"]
  S3 --> S4["步骤 4 · 迁移 Job<br/>基线 + 迁移链 + 冒烟 20 条"]
  S4 --> S5["步骤 5 · 应用层<br/>api / workers / adapter / console"]
  S5 --> S6["步骤 6 · 暴露面收敛<br/>Ingress + NetworkPolicy"]
  S6 --> S7["步骤 7 · staging 全链路验收<br/>压测 + 回滚演练 + 密钥轮换演练"]
  S7 --> S8["步骤 8 · 生产部署<br/>双人审批 + 迁移先行"]
```

| #   | 步骤                | 动作                                                                                                                                                                                                                       | 验收标准                                                                                                                               | 回滚                                                            |
| --- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 01  | 冻结基线 + 构建制品 | 以 [本地开发环境](./local-dev.md) 的 17 个服务（§1 表 10 个有状态依赖 + 7 个平台进程）与端口为准确认 compose 可一键拉起；为 `api` / `worker-health` / `orchestration-worker` 构建 sha 标签镜像，镜像内**不含**明文敏感变量 | `docker compose up -d --wait` 全部 healthy、20 条冒烟全 PASS；镜像 tag = git short sha、`docker history` 无明文口令、digest 记入发布单 | 不涉及（不改本地形态）；废弃该 digest，不被任何环境引用         |
| 2   | 有状态依赖          | 开通托管 PostgreSQL / Redis / 对象存储 / 外部 IdP；创建 `visor_app`（`NOSUPERUSER NOBYPASSRLS`）                                                                                                                           | `max_connections` 符合 §4 的计算；`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='visor_app'` 两列为 `f`                   | 释放托管实例，费用按周期结算                                    |
| 3   | 观测栈              | 部署 `otel-collector`（DaemonSet + 网关）、`prometheus`、`loki`；配置 remote-write 与 OTLP 转发                                                                                                                            | 平台进程指标出现在 Prometheus；日志出现在 Loki；链路闭合率 ≥ 99%（M3-7）                                                               | 关闭 remote-write 与 OTLP exporter，回退到只查数据库            |
| 4   | 迁移 Job            | 部署 `agentvisor-migrate`，执行 `0001_baseline.sql` → 后续迁移 → `ddl-smoke-test.sql`                                                                                                                                      | 20 条全 PASS；advisory lock 生效（同环境第二个 Job 拿不到锁即退出）                                                                    | 销毁 Job；空库场景直接重建                                      |
| 5   | 应用层              | 部署 `agentvisor-api`（12 副本）、5 个 worker、`agentvisor-orchestration-worker`、`agentvisor-adapter-runtime`、`agentvisor-console`                                                                                       | 全部 Pod `Running` 且就绪探针通过；`/healthz`、`/readyz` 返回 200                                                                      | `kubectl delete deployment`，回到"只有依赖 + 迁移完成"的状态    |
| 6   | 暴露面              | 配置 Ingress 路由表与 NetworkPolicy（deny-all + 放行）                                                                                                                                                                     | 外部只能访问 `/` 与 `/v1`；`/healthz` 不可从公网访问；`prometheus:9090` 不可从任何 Pod 直连（除 `agentvisor-api`）                     | 摘掉 Ingress 路由，平台转为内网直连                             |
| 7   | staging 验收        | 全链路冒烟 → k6 三场景压测 → 回滚演练计时 → 密钥轮换演练 → 吊销演练                                                                                                                                                        | 压测零红线触发；回滚 ≤ 5 分钟；staging 规格 ≥ 生产 70%                                                                                 | 回退到 compose 形态（staging 与 prod 不共享资源，回退互不影响） |
| 8   | 生产部署            | 双人审批 → 迁移先行 → api 滚动 → worker 滚动 → 15 分钟观察窗                                                                                                                                                               | SLI-01 / SLI-02 达标、5xx 为 0、无新增 `firing`、流水完整率 100%                                                                       | 按 §11.2 与 RB-01 ~ RB-08 判定回滚（≤ 5 分钟）                  |

**规则 DT-30**：步骤 7（staging 全链路验收）**不可跳过**。步骤 8 的审批材料必须包含步骤 7 的验收记录、k6 报告编号与回滚演练计时（[发布与灰度](./release-rollout.md) §2.1）。

## 15. 规则汇总表

| 编号  | 规则                                                                                                                                   |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------- |
| DT-01 | 本地形态必须与 [本地开发环境](./local-dev.md) §1 逐项一致；新增生产服务不自动获得本地一等公民地位                                      |
| DT-02 | 环境按命名空间隔离，且各自使用独立的数据库实例与密钥路径，禁止跨环境共用                                                               |
| DT-03 | 除 Ingress 外，任何组件不得直接暴露到集群外                                                                                            |
| DT-04 | `agentvisor-orchestration-worker` 的优雅停机窗口必须长于 api（20 秒 vs 10 秒）                                                         |
| DT-05 | 每个有状态依赖的降级行为必须与依赖错误码集合一一对应                                                                                   |
| DT-06 | 应用连接角色必须 `NOSUPERUSER NOBYPASSRLS`（`DATABASE_USER=visor_app`）                                                                |
| DT-07 | `max_connections` ≥ `ceil(副本数 × DATABASE_POOL_MAX ÷ 0.6)`，生产取 500                                                               |
| DT-08 | SSE 路径必须在 Ingress 上单独关闭代理缓冲并延长读超时                                                                                  |
| DT-09 | `/healthz` 与 `/readyz` 禁止出现在公网 Ingress 路由表                                                                                  |
| DT-10 | NetworkPolicy 默认动作为 deny-all，放行条目必须可对应到明确边界意图                                                                    |
| DT-11 | egress 规则必须显式列出目的，不得出现 `0.0.0.0/0` 出网放行                                                                             |
| DT-12 | 迁移 Job 必须在应用滚动开始之前完成并通过冒烟                                                                                          |
| DT-13 | 应用回滚与数据库回滚解耦；DDL 默认不回滚                                                                                               |
| DT-14 | 清理作业与迁移 Job 禁止在同一窗口并发执行                                                                                              |
| DT-15 | HPA 的 `minReplicas` 不得低于容量模型的规格下限                                                                                        |
| DT-16 | 缩容稳定窗口不得低于 300 秒（编排 worker 为 600 秒）                                                                                   |
| DT-17 | HPA 扩容上限必须保证单 AZ 故障后仍能承载全部基线负载                                                                                   |
| DT-18 | HPA 指标必须带 `call_kind!="debug"` 过滤，且分母为 `requests`                                                                          |
| DT-19 | staging 与 prod 使用独立的 HPA 配置，禁止共用同一份 values                                                                             |
| DT-20 | 数据库恢复演练后必须重跑 20 条冒烟用例（含 RLS-1 ~ RLS-9）                                                                             |
| DT-21 | 单 AZ 故障演练每半年一次，演练期间禁止发布                                                                                             |
| DT-22 | staging/prod 的 ⛔ 变量只能来自密钥服务                                                                                                |
| DT-23 | Namespace ResourceQuota 必须覆盖 HPA 满配包络（§10.3.2）而非仅基线；任何 requests 变更必须同步更新 §3.1、§10.1 两张汇总表与 §10.3 配额 |
| DT-24 | `agentvisor-api` 的 `maxUnavailable` 必须为 0，且就绪门槛为 `minReadySeconds=10` 且就绪探针连续成功                                    |
| DT-25 | 发布顺序固定为 迁移 → api → worker                                                                                                     |
| DT-26 | 生产部署清单必须写 `image@sha256:<digest>`（禁止 `latest`），且任一版本回滚 ≤ 5 分钟（M5-6）                                           |
| DT-27 | 平台不新增日志或指标写接口；上报一律直连                                                                                               |
| DT-28 | staging 的 api 副本数、CPU 与内存规格必须 ≥ 生产的 70%（M5-4 阻塞项）                                                                  |
| DT-29 | staging 与 prod 的差异只允许出现在规模、AZ 数、采样率、保留期四类参数上                                                                |
| DT-30 | 步骤 7（staging 全链路验收）不可跳过，其产物是生产审批的必备材料                                                                       |
| DT-31 | 节点数必须按 §10.3.1 推导式计算（可分配 6.7 核 / 节点，余量 ≥ 10%），节点池上限 ≥ 20 台                                                |

## 16. 自检清单

- **形态与清单**：[ ] 生产组件清单与 §1 一致，新增的生产服务名已在 §1 注明理由；[ ] 本地形态与 [本地开发环境](./local-dev.md) 的 17 个服务（§1 表 10 个有状态依赖 + 7 个平台进程）与端口逐项一致，无新增本地服务；[ ] 环境变量名全部来自 [配置与环境变量清单](../operations/config-env.md)，本文未自造变量名；[ ] §3.1 / §10.1 的 requests/limits 与实际部署清单逐项一致。
- **容量与弹性**：[ ] api 生产副本数 = 12，单副本 166.7 QPS，`12 × 175 ≥ 2000` 校验通过；[ ] `max_connections=500`，应用连接 240，占比 ≤ 60%；[ ] HPA 的 `min` / `max` / 稳定窗口与 §7 一致且 staging 独立配置；[ ] staging 规格 ≥ 生产 70%（api 9 副本 / 18 核 / 9 GiB）；[ ] `DATABASE_POOL_MAX=20`、`REDIS_POOL_SIZE=20` 与 [容量测试](./capacity-testing.md) §5.4 一致；[ ] 节点数按 §10.3.1 推导式复算通过（自建全部依赖 12 台 / 有状态依赖托管 8 台，核数余量 ≥ 10%）；[ ] ResourceQuota 按 §10.3.2 复算覆盖 HPA 满配包络（requests.cpu 140 ≥ 133.0、limits.cpu 285 ≥ 275.0、requests.memory 84Gi ≥ 76.3Gi、limits.memory 100Gi ≥ 91.7Gi、pods 140 ≥ 128）；[ ] 节点池上限 27 台与 otel DaemonSet 的 Pod 数（27）一致。
- **探针与生命周期**：[ ] 每个常驻 Pod 均有启动 / 就绪 / 存活三个探针，端点为 `/healthz` 与 `/readyz`；[ ] `preStop` 排空时长 + `terminationGracePeriodSeconds` 覆盖 `PLATFORM_SHUTDOWN_GRACE_MS=15000`；[ ] `agentvisor-orchestration-worker` 的停机窗口 ≥ 20 秒。
- **迁移与发布**：[ ] 迁移 Job 使用 digest 引用镜像，持 advisory lock（`DATABASE_MIGRATION_ADVISORY_LOCK_KEY=771122`）；[ ] 迁移顺序为 备份 → 迁移 → 冒烟 → 基线同步，冒烟 20 条全 PASS 才推进；[ ] 大表 DDL 使用 `CREATE INDEX CONCURRENTLY` 且单独提交；[ ] 发布顺序为 迁移 → api → worker，api 的 `maxUnavailable=0`；[ ] 回滚演练计时 ≤ 5 分钟（M5-6），且**未**回滚 DDL。
- **安全与隔离**：[ ] 全部 ⛔ 变量来自密钥服务，ConfigMap 与镜像层无明文敏感变量；[ ] NetworkPolicy 默认 deny-all，`prometheus:9090` 与 `loki:3100` 仅 `agentvisor-api` 可达；[ ] `/healthz` 与 `/readyz` 不在公网 Ingress 路由表中；[ ] egress 无 `0.0.0.0/0` 放行，智能体出网走白名单；[ ] 应用连接角色为 `visor_app`（`NOSUPERUSER NOBYPASSRLS`）。
- **容灾**：[ ] 单 AZ 故障后剩余 2 AZ 可承载全部基线负载（api 单 AZ ≤ 8 副本）；[ ] PDB 已配置（api `minAvailable=9`）；[ ] 数据库恢复演练后已重跑 RLS-1 ~ RLS-9；[ ] RPO ≤ 5 分钟、RTO ≤ 30 分钟的实测值已归档。

## 17. 相关文档

- [本地开发环境](./local-dev.md) —— 本地 compose 服务清单、端口与启动顺序的唯一真源；[容量测试](./capacity-testing.md) —— 容量模型、三档容量档位与性能红线
- [SLO 与可观测性](./observability-slo.md) —— SLI/SLO、错误预算与告警规则名映射；[发布与灰度](./release-rollout.md) —— 发布流程、灰度开关、影子流量与回滚手册
- [密钥管理](./secrets-management.md) —— KMS 选型、KEK/DEK 分层、轮换与吊销；[配置与环境变量清单](../operations/config-env.md) —— 全量环境变量名与敏感变量清单
- [数据库迁移指南](../data/migration.md) —— 迁移流程、向后兼容三铁律与回滚判定；[数据库 DDL](../data/database-ddl.sql) / [DDL 冒烟测试](../data/ddl-smoke-test.sql) —— 24 张表结构与 T1~T11 + RLS-1~RLS-9 共 20 条用例
- [多租户隔离](../domain/tenancy-isolation.md) —— 四道防线、RLS 策略与连接池约束；[控制台视图规范](../platform/console-views.md) —— 控制台视图、派生字段与后端计算边界（CV-01 / CV-05）
- [工程规范](./engineering-standards.md) —— `apps/` 可部署进程清单与分层依赖规则；[故障排查手册](./runbooks/troubleshooting.md) —— 常见故障的定位路径与处置动作
- [里程碑](../roadmap/milestones.md) —— M5-3 容量目标与 M5-4 阻塞项
- [ADR-0003](../adr/0003-postgresql-over-neo4j.md) / [ADR-0004](../adr/0004-temporal-as-orchestration-engine.md) / [ADR-0010](../adr/0010-event-bus-and-outbox.md) / [ADR-0011](../adr/0011-observability-stack-otel-prometheus-loki.md) —— 拓扑所依赖的四项架构决策
