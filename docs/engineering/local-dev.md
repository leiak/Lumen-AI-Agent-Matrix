# 本地开发环境

> 用一条 `docker compose up` 拉起 AgentVisor 平台所需的全部依赖（PostgreSQL / Redis / NATS / Temporal / Keycloak / MinIO / OTel / Prometheus / Loki），再按本文档跑通建库、冒烟与一个 demo 智能体的注册—心跳—调用全链路。

**真源状态**：本文档是**本地开发环境（docker compose）的服务清单、启动顺序、seed 步骤与 demo 接入步骤**的唯一真源；环境变量名以 [配置与环境变量清单](../operations/config-env.md) 为准（本文档不自造变量名）。

## 相关

- [配置与环境变量清单](../operations/config-env.md) —— 环境变量名、类型、默认值、必填性的唯一真源
- [术语表与命名约定](../glossary.md) —— ID 前缀、枚举值、命名规范
- [冲突裁决台账](../conflict-ledger.md) —— C-10 / C-12 / C-16 / C-41 / C-55 ~ C-57 / C-60 ~ C-62 的裁决
- [智能体注册清单 Schema](../contracts/agent-manifest.schema.json) —— Manifest 唯一真源
- [平台 API 契约](../contracts/openapi.yaml) —— 全部路径、请求体与响应体的唯一真源
- [错误码真源](../contracts/error-codes.yaml) —— `10006` / `10010` / `20001` / `30013` / `50008` 等
- [数据库 DDL](../data/database-ddl.sql) —— 建库基线（幂等）
- [DDL 冒烟测试](../data/ddl-smoke-test.sql) —— T1~T11 + RLS-1~RLS-9 共 20 条用例
- [数据库迁移指南](../data/migration.md) —— 迁移流程、兼容规则与 seed 规范
- [工程规范](./engineering-standards.md) —— 目录结构、分层、覆盖率门槛
- [CI/CD](./ci-cd.md) —— 本地必须跑通的同一套门禁
- [部署拓扑](./deployment-topology.md) —— 从本地 compose 到生产 K8s 的演进路径

---

## 0. 前置条件

Docker Engine ≥ 24.0 且 Compose V2 可用；可用内存 ≥ 6 GB、磁盘 ≥ 10 GB；端口 5432 / 6379 / 4222 / 8222 / 7233 / 8233 / 4317 / 4318 / 8888 / 9090 / 9091 / 3100 / 9000 / 9001 / 8081 / 8080 空闲；Node.js ≥ 20、Python ≥ 3.10（跑契约门禁脚本）。Keycloak 在宿主上映射到 **8081**，平台 API 占用 **8080**，两者不冲突。

---

## 1. 服务清单

| 服务名                 | 镜像                                                                                      | 端口（宿主:容器）                 | 用途                                                               | 健康检查                 |
| ---------------------- | ----------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------ | ------------------------ |
| `postgres`             | `postgres:16-alpine`                                                                      | 5432:5432                         | 业务库（PostgreSQL 16 + RLS 多租户）                               | 有：`pg_isready`         |
| `redis`                | `redis:7-alpine`                                                                          | 6379:6379                         | 限流计数、缓存（fail-closed）                                      | 有：`redis-cli ping`     |
| `nats`                 | `nats:2.10-alpine`                                                                        | 4222:4222 / 8222:8222             | 事件总线传输层（JetStream）                                        | 有：`/healthz`           |
| `temporal`             | `temporalio/auto-setup:1.25`                                                              | 7233:7233                         | 编排引擎 Frontend（ADR-0004）                                      | 有：TCP 7233 探活        |
| `temporal-ui`          | `temporalio/ui:2.26.2`                                                                    | 8233:8080                         | 编排执行可视化（UI Server 2.x，与 Server 1.25 配套）               | 无（只读页面）           |
| `keycloak`             | `quay.io/keycloak/keycloak:25.0.2`                                                        | 8081:8080                         | 外部 IdP（OIDC）；平台不建 users 表（C-46）                        | 有：TCP 8080 探活        |
| `minio`                | `cgr.dev/chainguard/minio`（锁定摘要，见 `.env`）                                         | 9000:9000 / 9001:9001             | 对象存储（大结果外置，C-56）                                       | 有：`/minio/health/live` |
| `otel-collector`       | `otel/opentelemetry-collector-contrib:0.104.0`                                            | 4317:4317 / 4318:4318 / 8888:8888 | OTLP 接收与转发                                                    | 无（镜像为 distroless）  |
| `prometheus`           | `prom/prometheus:v2.54.1`                                                                 | 9090:9090                         | 指标存储（remote-write 落点）                                      | 有：`/-/healthy`         |
| `loki`                 | `grafana/loki:3.1.1`                                                                      | 3100:3100                         | 日志存储                                                           | 有：`/ready`             |
| `api`                  | `agentvisor-api:dev`（本地构建，`apps/api/Dockerfile`）                                   | 8080:8080                         | 平台 API，唯一对外入口                                             | 有：`/healthz`           |
| `adapter-runtime`      | `agentvisor-adapter-runtime:dev`（本地构建，`apps/adapter-runtime/Dockerfile`）           | —                                 | 适配器宿主：`contract_mode=adapted` 的协议转换与归一化（ADR-0019） | 有：`/healthz`           |
| `worker-outbox`        | `agentvisor-worker-outbox:dev`（本地构建，`apps/worker-outbox/Dockerfile`）               | —                                 | `event_outbox` 投递（at-least-once，ES-74）                        | 无（无对外端口）         |
| `worker-health`        | `agentvisor-worker-health:dev`（本地构建，`apps/worker-health/Dockerfile`）               | —                                 | 健康裁决 + 主动探测（10 秒周期，C-08 单一裁决器）                  | 无（无对外端口）         |
| `worker-alert`         | `agentvisor-worker-alert:dev`（本地构建，`apps/worker-alert/Dockerfile`）                 | —                                 | 告警评估引擎：规则求值 → 去抖 → 实例落库 + 通知（ADR-0018）        | 无（无对外端口）         |
| `orchestration-worker` | `agentvisor-orchestration-worker:dev`（本地构建，`apps/orchestrator-service/Dockerfile`） | —                                 | Temporal workflow / activity 执行器（ADR-0004）                    | 无（无对外端口）         |
| `agent-demo`           | `agentvisor-agent-demo:dev`（本地构建，`apps/agent-demo/Dockerfile`）                     | 9091:8080                         | 演示智能体（demo agent）                                           | 有：`/healthz`           |

> **本表共 17 个服务**，与 §2 的 compose 定义**逐项一致**：10 个有状态依赖（`postgres` / `redis` / `nats` / `temporal` / `temporal-ui` / `keycloak` / `minio` / `otel-collector` / `prometheus` / `loki`）+ 7 个平台进程（`api` / `adapter-runtime` / `worker-outbox` / `worker-health` / `worker-alert` / `orchestration-worker` / `agent-demo`）。新增服务必须**先改本表**再改 compose（见 [部署拓扑](./deployment-topology.md) 的 DT-01）。

> **`minio` 的镜像为什么不是 `minio/minio`**：MinIO 官方已把 Docker Hub 上的
> `minio/minio` 仓库**整体删除**（历史 tag 一并没了），现在任何机器都拉不到；
> 官方镜像在 quay.io 上也已改成需要登录。因此编排层改用 **Chainguard 重建的
> MinIO**——同一份上游代码、同一套 `MINIO_*` 环境变量与 S3 协议——并锁定镜像
> 摘要（取值见 `deploy/compose/.env` 的 `MINIO_IMAGE`）。该镜像里没有 `curl` /
> `wget`，所以 `minio` 的健康检查改用 bash 的 `/dev/tcp` 直接发 HTTP 请求
> （与 `keycloak` 同一套写法）。

> **`worker-health` 为什么在本地就有独立服务**：它是平台**唯一的健康裁决器**（C-08），
> 每 10 秒跨租户跑一轮「枚举租户 → 裁决观测态 → 刷新派生态 `runtime_status` → 主动探测」。
> 它**必须**是独立进程——裁决逻辑落在 `@agentvisor/health` 包里（`apps/` 之间禁止互相依赖，ES-04），
> 而 `api` 只负责**写入证据**；如果裁决器与 API 同进程，API 一次重启就会让全平台的观测态停更。
> 该进程**不监听 HTTP**（`createApplicationContext` 启动，无对外接口）。

> **`worker-alert` 为什么在本地就有独立服务**：告警引擎是**跨进程**的评估循环
> （ADR-0018），它每 `ALERT_EVALUATION_INTERVAL_SEC` 秒自己跑一轮「枚举租户 →
> 求值 → 去抖 → 落库 + 通知」。它**必须**是独立进程——评估逻辑落在
> `@agentvisor/alert` 包里（`apps/` 之间禁止互相依赖，ES-04），而 `api` 只负责
> 规则 CRUD 与实例查询；如果引擎与 API 同进程，API 一重启就会让全平台的告警停更。
> 该进程**不监听 HTTP**，指标后端是 `prometheus`（compose 网络名），
> 查询入口见 `.env.example` 的 `PROMETHEUS_QUERY_URL`。
> 本地栈**不预置** webhook 接收器，所以 `ALERT_WEBHOOK_URL` 默认不配——
> 此时 `webhook` 渠道**显式失败**并写进 `notify_state`（R-32），而不是静默跳过。

> 端口取值依据：5432 / 6379 / 9000 / 9001 / 3100 / 9090 / 4317 / 4318 与 [config-env.md](../operations/config-env.md) 的默认值自洽。
>
> **端口冲突怎么办**：`docker compose` 的宿主端口全部可被 `.env` 覆盖
> （`API_PORT` / `AGENT_DEMO_PORT` / `MINIO_PORT` / `MINIO_CONSOLE_PORT` / `OTEL_GRPC_PORT` / `OTEL_HTTP_PORT` / `OTEL_HEALTH_PORT`）。
> **只改宿主侧**，容器内端口不动——服务之间一律走 compose 网络里的容器端口。
> `agent-demo` 的宿主端口是 **9091 而不是 9090**：`prometheus` 已经占了 9090，
> 同一个 compose 内自冲突会让第二个服务起不来。
> **事件总线地址**：`worker-outbox` 需要的总线地址已在 [config-env.md](../operations/config-env.md) §12 登记为 `EVENT_BUS_URL`（通用名，**不绑定** NATS / Kafka / Redis Stream 任一实现；scheme 由取值决定），本地 compose 取 `nats://nats:4222`。`worker-outbox` 仍然**只从数据库 `event_outbox` 表取事件**再转发（ES-74：禁止绕过 outbox 直接发布）；`EVENT_BUS_ENABLED=false` 表示只落表不投递，而不是改走直发。

---

## 2. `docker-compose.yml`

**文件位置**：`deploy/compose/docker-compose.yml` —— **唯一真源，可执行产物**。

> 本文档**不再内联复制** compose 与观测组件配置的内容。事实单一真源是本项目的硬约束（见 [VERIFICATION.md](../../VERIFICATION.md) 的"事实单源性"一项）：compose 文件、观测配置与环境变量样例都是**仓库内的可执行产物**，改动它们的正确方式是**改文件 → 跑门禁**，而不是改文档里的副本。

| 产物            | 路径                                            | 用途                                                                                                 |
| --------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| compose 编排    | `deploy/compose/docker-compose.yml`             | 17 个服务的编排定义（§1 服务清单逐项落地）                                                           |
| 环境变量样例    | `deploy/compose/.env.example`                   | 本地覆盖值（§3）                                                                                     |
| OTel 采集配置   | `deploy/compose/otel-collector-config.yaml`     | OTLP 接收 → Prometheus remote-write + Loki                                                           |
| Prometheus 配置 | `deploy/compose/prometheus.yml`                 | 抓取目标（prometheus / otel-collector）                                                              |
| Loki 配置       | `deploy/compose/loki.yaml`                      | 单体本地模式（文件系统存储，保留 336h）                                                              |
| Keycloak realm  | `deploy/compose/keycloak/agentvisor-realm.json` | 本地 realm / 客户端 / 演示用户（容器启动时自动导入，§2.3）                                           |
| 平台进程镜像    | `apps/<app>/Dockerfile`                         | 每个 `apps/` 目录一份（ES-01），compose 用 `build.dockerfile` 指向它                                 |
| 本地密钥材料    | `deploy/compose/secrets/`                       | `KMS_PROVIDER=local` 的 KEK 文件（**不入库**），只读挂载到 `/run/secrets`；生成方法见该目录的 README |

### 2.1 编排决策（为什么这么写）

1. **平台进程不共用 Dockerfile**：`api` / `adapter-runtime` / `worker-outbox` / `worker-health` / `worker-alert` / `orchestration-worker` / `agent-demo` 各自有 `apps/<app>/Dockerfile`（ES-01：一个 `apps/` 目录 = 一个部署单元 = 一个镜像），compose 用仓库内固定路径构建：

   ```yaml
   build: { context: ../.., dockerfile: apps/api/Dockerfile }
   image: agentvisor-api:dev
   ```

   tag **不带 registry 前缀**——本地构建产物，不入镜像仓库（生产镜像的命名与推送规则见 [发布与灰度](./release-rollout.md)）。

2. **依赖用 `depends_on.condition: service_healthy`**：只有中间件健康后才起平台进程，避免启动期连不上数据库。

3. **健康检查复用平台的运维端点**：`/healthz`（存活）与 `/readyz`（就绪）是平台**唯一**的探针路径（[部署拓扑 §3](./deployment-topology.md)）。compose 与 K8s 用同一组路径，不允许出现第二套。

4. **有状态依赖全部挂具名卷**：数据在 `docker compose down` 后保留，`docker compose down -v` 才清空。

5. **Keycloak 的 realm 用「导入目录 + `--import-realm`」而不是手点 UI**：

   ```yaml
   command: ["start-dev", "--import-realm"]
   volumes: ["./keycloak:/opt/keycloak/data/import:ro"]
   ```

   Keycloak 25 **只挂目录不会导入**——必须显式给 `--import-realm`，启动日志里才会出现
   `Realm 'agentvisor' imported`。realm 不存在时，`.env` 里的 `AUTH_OIDC_ISSUER`
   指向的是一个 404 realm，平台拿不到 JWKS，**任何**用户令牌都验不过（40002）。
   导入策略是整 realm 导入（`IGNORE_EXISTING`），所以改了 realm 文件要
   `docker compose up -d --force-recreate keycloak` 才生效（容器重建 → 全新导入）。

   > `KC_HOSTNAME` 也在这里固定：`hostname-strict=false` 时 issuer 跟着**请求的 Host 头**走，
   > `localhost:8081` 与 `127.0.0.1:8081` 会签出**两个不同的 `iss`**；而平台对 `iss` 做
   > **精确匹配**，于是"用哪个 host 取令牌"决定了令牌能不能用——这不该由请求方决定。
   > 固定后无论从哪个 host 取令牌，`iss` 恒为 `http://localhost:8081/realms/agentvisor`。

### 2.2 校验与启动

```bash
cd deploy/compose
cp .env.example .env      # 本地覆盖值；至少改 DATABASE_PASSWORD
docker compose config      # 语法与变量插值校验（不启动容器）
docker compose up -d
docker compose ps
```

> 门禁里有一条**同源校验**：`tools/contract-check/check_compose_sync.py` 断言 §1 的服务清单与 compose 文件的服务集合**逐项一致**，杜绝"文档写了但编排里没有"或反之（DT-01）。

### 2.3 本地栈自检（六个脚本）

栈"起得来"与链路"通"是**两件事**，读侧、告警侧、指标侧与日志侧又各自有边界，
所以有六个自检脚本：

| 脚本                                               | 回答的问题           | 检查项                                                                                                                                                                                                    | 退出码                              |
| -------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `tools/contract-check/check_stack_up.py`           | 服务**活没活**       | 17 个容器的状态与健康（ST-2）、服务集合齐全（ST-3）、**从宿主**打 10 个端点探针（ST-4）                                                                                                                   | 0 通过 / 1 有失败 / 2 Docker 不可用 |
| `tools/contract-check/check_demo_flow.py`          | 链路**通不通**       | 取令牌 → claims → 列智能体 → 注册 → 建入向凭证 → 心跳 → 建出向凭证 → 同步调用 → 异步受理 → 任务终态（DF-1~DF-11）                                                                                         | 0 通过 / 1 有失败 / 2 环境不满足    |
| `tools/contract-check/check_observability_read.py` | 读侧**读不读得到**   | 取令牌 → 注册 → 建出向凭证 → 同步调用 → 调用流水 / 调用链 / 审计事件查询，含 `invoker` 数据范围与越权边界（OR-1~OR-26）                                                                                   | 0 通过 / 1 有失败 / 2 环境不满足    |
| `tools/contract-check/check_alerting.py`           | 告警侧**对不对**     | 取令牌 → 规则 CRUD → 实例列表 → ack（含幂等 / 终态 / 角色边界）→ 删除规则（AL-1~AL-23）                                                                                                                   | 0 通过 / 1 有失败 / 2 环境不满足    |
| `tools/contract-check/check_metrics_read.py`       | 指标侧**查不查得到** | 取令牌 → 注册 → **走真实写入路径**（OTLP/HTTP → OTel Collector → prometheusremotewrite → Prometheus）推入三条夹具序列 → 读指标 → 他租户 / 他智能体的序列**看不见**（MR-1~MR-21）                          | 0 通过 / 1 有失败 / 2 环境不满足    |
| `tools/contract-check/check_logs_read.py`          | 日志侧**查不查得到** | 取令牌 → 注册 → **走真实写入路径**（OTLP/HTTP → OTel Collector → otlphttp/loki → Loki）推入五条夹具 + 两条他方夹具 → 读日志 → 索引标签**闭集恰好 4 个** → 他租户 / 他智能体的日志**看不见**（LR-1~LR-20） | 0 通过 / 1 有失败 / 2 环境不满足    |

```bash
python tools/contract-check/check_stack_up.py
python tools/contract-check/check_demo_flow.py
python tools/contract-check/check_observability_read.py
python tools/contract-check/check_alerting.py
python tools/contract-check/check_metrics_read.py
python tools/contract-check/check_logs_read.py
```

> 为什么 `check_stack_up.py` 要**从宿主**打探针：容器"running"不等于"宿主可达"。
> 一个进程活着但端口只监听在**容器内的** 127.0.0.1，在 `docker compose ps` 里完全看不出来——
> 本栈真出过这种问题（Temporal 默认绑容器 IP，健康检查永远 unhealthy）。
>
> 这六项需要**整套栈已经起好**（§4 + §5），所以**不放进** `run_all_gates.sh` 的默认项；
> 需要时用 `AGENTVISOR_RUN_STACK=1 bash tools/contract-check/run_all_gates.sh` 显式打开。
>
> **另有一个自带的第七个脚本**：`apps/worker-alert/test/live/alert-e2e.live-check.ts`
> （告警链路的**实栈端到端闭环**，见 [契约测试 §11.29](./testing/contract-testing.md)）。
> 它与上面六项**性质不同**——**不依赖本地栈**，自己起 PostgreSQL / Prometheus /
> OTel Collector 三个容器，再拉起**真实的 `apps/worker-alert` 子进程**；
> 因此它**默认就在**一键门禁里（**L-20**，约 4~5 分钟），不需要先 `docker compose up -d`。

---

## 3. `.env.example`

**文件位置**：`deploy/compose/.env.example` —— **唯一真源**。只列**必填项与本地覆盖项**，其余变量沿用 [config-env.md](../operations/config-env.md) 的内置默认值，不必重复书写。

| 分组             | 变量                                                                                                                                                                                                                  | 说明                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 平台             | `PLATFORM_ENV` / `PLATFORM_PUBLIC_URL` / `LOG_FORMAT`                                                                                                                                                                 | 环境标识、对外地址与日志格式                                                                                   |
| 数据库           | `DATABASE_HOST` … `DATABASE_MIGRATION_ADVISORY_LOCK_KEY`                                                                                                                                                              | 与 config-env.md §2 **同名同义**；应用角色必须是 `NOSUPERUSER NOBYPASSRLS`（C-10）                             |
| Redis / Temporal | `REDIS_*` / `TEMPORAL_ADDRESS` / `TEMPORAL_NAMESPACE` / `TEMPORAL_TASK_QUEUE`                                                                                                                                         | 编排引擎连接（ADR-0004）                                                                                       |
| 事件总线         | `EVENT_BUS_URL` / `EVENT_BUS_ENABLED`                                                                                                                                                                                 | **通用名**，scheme 决定 broker 实现；`false` = 只落 outbox 不投递（ES-74）                                     |
| 可观测           | `OTEL_*` / `PROMETHEUS_*` / `LOKI_*`                                                                                                                                                                                  | OTLP / remote-write / 日志落点                                                                                 |
| 对象存储与密钥   | `S3_*` / `KMS_*`                                                                                                                                                                                                      | 大结果外置（C-56）与信封加密的 KEK                                                                             |
| 认证             | `AUTH_OIDC_*` / `AUTH_INTERNAL_TOKEN` / `AUTH_AGENT_KEY_PEPPER` / `AUTH_AGENT_KEY_PREFIX` / `AUTH_OUTBOUND_KEY_PREFIX` / `AUTH_AGENT_KEY_TTL_SEC` / `AUTH_BOOTSTRAP_KEY_TTL_SEC` / `AUTH_CREDENTIAL_GRACE_MULTIPLIER` | OIDC issuer / 服务令牌 / Agent Key pepper / 入向与自举凭证**共用**的前缀 / 两类凭证的默认有效期 / 双活窗口倍数 |
| 限流             | `RATE_LIMIT_*`                                                                                                                                                                                                        | fail-closed（[限流与配额](../security/rate-quota.md)）                                                         |
| 编排层           | `POSTGRES_PASSWORD` / `MINIO_ROOT_*` / `KEYCLOAK_ADMIN_*` / `*_PORT` / `MINIO_IMAGE`                                                                                                                                  | **不属于平台进程变量清单**，是容器镜像自身的约定；`*_PORT` 覆盖**宿主**端口，`MINIO_IMAGE` 覆盖镜像 tag        |

> 平台进程读取的变量名一律以 [config-env.md](../operations/config-env.md) 为准；本地样例**不得自造新变量名**（ES-05）。

> **两处"启动即失败"的硬约束**（本地样例必须满足，否则 api 进程**起不来**）：
>
> | 变量                               | 约束            | 违反后果                                                                                |
> | ---------------------------------- | --------------- | --------------------------------------------------------------------------------------- |
> | `AUTH_AGENT_KEY_PEPPER`            | **≥ 32 字节**   | 配置校验失败 → **进程启动失败**（弱 pepper 等于弱哈希，刻意不接受）                     |
> | `AUTH_CREDENTIAL_GRACE_MULTIPLIER` | **≥ 1**（整数） | 配置校验失败 → **进程启动失败**（窗口倍数配错会让所有凭证的宽限期莫名消失，刻意不接受） |
>
> 前缀说明：`AUTH_AGENT_KEY_PREFIX` 与 `AUTH_OUTBOUND_KEY_PREFIX` **不是**"入向 / 自举"与"出向"的区分手段——**自举凭证与入向 Agent Key 共用 `AUTH_AGENT_KEY_PREFIX`**，两者由 `type` × `scope` 组合区分（见 [认证与安全 §5.4](../security/auth-security.md)）。

---

## 4. 启动顺序

依赖关系：`PostgreSQL → Temporal → 应用`；`Keycloak → 应用`；`OTel Collector → Prometheus / Loki`；应用启动还需要 Redis。

```bash
cd deploy/compose && cp .env.example .env
docker compose up -d postgres
docker compose exec -T postgres pg_isready -U postgres -d postgres
docker compose up -d redis nats temporal temporal-ui minio keycloak
docker compose up -d --wait otel-collector prometheus loki
docker compose up -d api adapter-runtime worker-outbox worker-health worker-alert orchestration-worker agent-demo
docker compose logs -f api
```

平台启动时按 config-env.md 的规则 CF-02 做必填校验：缺失任一必填变量会打印全部缺失项并以退出码 2 退出，**不做带病启动**。运维端点：`curl -fsS ${API}/healthz` 与 `curl -fsS ${API}/readyz`（探针端点，不属于 openapi 业务契约；`${API}` 见 [§5.2](#52-取访问令牌)）；`docker compose ps` 查看健康状态；`docker compose down` 停止并保留数据卷，`docker compose down -v` 连数据卷一起删除。

---

## 5. 建库与种子（seed）

`docs/data/database-ddl.sql` 是**基线快照**：全表 `CREATE TABLE IF NOT EXISTS`，`platform_settings` 种子用 `ON CONFLICT (key) DO NOTHING`，因此可重复执行（幂等）。

```bash
# 在仓库根目录执行
docker compose -f deploy/compose/docker-compose.yml exec -T postgres createdb -U postgres agentvisor
docker compose -f deploy/compose/docker-compose.yml exec -T postgres \
  psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 -f - < docs/data/database-ddl.sql
# DDL 中 visor_app 的初始口令是 CHANGE_ME_IN_DEPLOY，按 .env 里的 DATABASE_PASSWORD 改齐
docker compose -f deploy/compose/docker-compose.yml exec -T postgres \
  psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 \
  -c "ALTER ROLE visor_app WITH LOGIN PASSWORD 'local-dev-password';"
```

> **基线变更后必须重建开发库**（[迁移指南 N-42](../data/migration.md) 的"基线再生成窗口"）。
> 在首次生产部署之前，`0001_baseline.sql` 与 `database-ddl.sql` 是**按需重新生成**的，
> 已经建好的开发库**不会**自动跟着变——两者的结构会悄悄漂移。
> 本轮就实测到过一次：`tasks` 表新增了 C-108 的列（`agent_id` / `version_id` / `capability` /
> `caller_id` / `trace_id` / `request_id` / `request_payload`），
> 而旧开发库仍是老结构，**异步受理当场报**
> `column "agent_id" of relation "tasks" does not exist`（HTTP 500）。
>
> 重建步骤（会**清空**本地开发数据，演示数据由 §5.1 的种子与 `check_demo_flow.py` 重建）：
>
> ```bash
> # 先停掉连着库的服务，否则 DROP DATABASE 会被连接挡住
> docker compose -f deploy/compose/docker-compose.yml stop api agent-demo worker-outbox orchestration-worker worker-health
> docker compose -f deploy/compose/docker-compose.yml exec -T postgres \
>   psql -U postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS agentvisor;" -c "CREATE DATABASE agentvisor;"
> # 然后重跑上面三条建库命令 + §5.1 的种子 + 下面的冒烟
> docker compose -f deploy/compose/docker-compose.yml up -d
> ```
>
> 重建后**必须**跑两轮验证：DDL 冒烟（20 条全 PASS）→ `check_demo_flow.py`（DF-1~DF-11 全 PASS）。

冒烟测试用例构成：**行为用例 T1~T11 共 11 条 + RLS 隔离用例 RLS-1~RLS-9 共 9 条 = 20 条**。单例失败不中断脚本，必须解析输出判定（与 [迁移指南](../data/migration.md) 规则 N-33 一致）：

```bash
docker compose -f deploy/compose/docker-compose.yml exec -T postgres \
  psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 -f - < docs/data/ddl-smoke-test.sql \
  | grep -E '(PASS|FAIL)' | sort | uniq -c
```

期望输出 20 条 `PASS`、0 条 `FAIL`。

> **RLS 用例必须以 `visor_app` 角色执行**：PostgreSQL 规定超级用户与带 `BYPASSRLS` 属性的角色**始终绕过** RLS，即使表上已 `FORCE ROW LEVEL SECURITY`（C-10）。冒烟脚本内部通过 `SET ROLE visor_app` 降权来验证 RLS 真实生效；**手工复现 RLS 用例时也必须用 `visor_app` 身份连接**，否则会得到"隔离形同虚设"的假象。
>
> RLS 对不可见行的 UPDATE / DELETE 是**静默过滤**（影响 0 行）而非报错，因此 RLS-4 / RLS-5 的断言方式是"切回属主租户视角，检查目标行未被改动"（C-64）。应用层不得依赖"影响行数为 0"来推断越权。

### 5.1 演示租户 / 项目 / 成员种子

平台**不建 users 表**（C-46，外部 IdP 负责用户），但"项目成员"关系落在平台自己的库里。
不种这一段，演示令牌能通过认证（验签通过、claims 齐全），却会在权限判定处拿到
`40001 无权访问该项目`——因为库里根本没有这个项目、没有这个成员。

```bash
docker compose -f deploy/compose/docker-compose.yml exec -T postgres   psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 -f - < docs/data/local-dev-seed.sql
```

种子里的三个固定标识必须与 Keycloak realm 对齐（[realm 定义](../../deploy/compose/keycloak/agentvisor-realm.json)）：

| 标识 | 值                                     | 对应 realm 里的什么                          |
| ---- | -------------------------------------- | -------------------------------------------- |
| 租户 | `tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8`        | 硬编码 claim `tenant_id`（令牌里的租户边界） |
| 用户 | `9f1c0d7a-4b2e-4a6c-8d3f-5e7a9b1c2d3e` | demo 用户的固定 id（Keycloak 的 `sub`）      |
| 项目 | `prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8`       | §6 演示命令用的项目 id                       |

> `project_members.user_id` 存的就是 OIDC `sub`——所以 realm 里 demo 用户的 id 必须是**固定值**，
> 否则每次重建 realm 都要重种成员关系。

### 5.2 取访问令牌

realm 里内置了演示用户 `demo`（口令 `demo`，**仅本地开发**），client `agentvisor-console`
开了 `directAccessGrants`，可以直接用密码模式取令牌：

```bash
ACCESS_TOKEN=$(curl -sS -X POST   "http://localhost:8081/realms/agentvisor/protocol/openid-connect/token"   -H "Content-Type: application/x-www-form-urlencoded"   -d "client_id=agentvisor-console" -d "username=demo" -d "password=demo"   -d "grant_type=password"   | python -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
```

平台 API 的**宿主**地址也要先取出来——端口以 `deploy/compose/.env` 的 `API_PORT` 为准
（`.env.example` 的默认值是 `8080`；本机若这个端口被别的栈占了，就在 `.env` 里改成别的，例如 `18080`）：

```bash
API=http://localhost:$(grep -E '^API_PORT=' deploy/compose/.env | cut -d= -f2)
echo "$API"   # 例：http://localhost:18080
```

> 下面 §6 的所有命令都用 `${API}`，**不要**把它写死成 `8080`——
> 宿主端口是**本机覆盖**出来的，容器内端口恒为 `8080`。

令牌里有三个 claim 平台会逐个校验（[认证与安全 §3.1](../security/auth-security.md)）：

| claim       | 校验方式                                                                     |
| ----------- | ---------------------------------------------------------------------------- |
| `iss`       | **精确匹配** `AUTH_OIDC_ISSUER`（`http://localhost:8081/realms/agentvisor`） |
| `aud`       | 必须**包含** `AUTH_OIDC_AUDIENCE`（`agentvisor`）                            |
| `tenant_id` | 租户边界，必须来自**签名背书**的令牌，不能由调用方在请求里指定               |

> `roles` claim **不参与授权**（AS-11：claim 是缓存，DB 表才是真源），平台只取 `sub` 与 `tenant_id`。

---

## 6. Demo 智能体接入

> **当前可测范围（M1 / M2 已落地）**
>
> 本节是**上手手册**，全部步骤**现在都能跑**（实测于真实 compose 栈：
> 令牌可取、演示智能体可达、调用返回符合 `output_schema` 的结果）。
>
> | 小节 | 步骤          | 现在能用吗 | 怎么验                                |
> | ---- | ------------- | ---------- | ------------------------------------- |
> | §6.1 | 准备 Manifest | ✅ 能      | 抄 JSON 即可，无副作用                |
> | §6.2 | 注册智能体    | ✅ 能      | `DF-5`（幂等命中，`idempotent=true`） |
> | §6.3 | 心跳上报      | ✅ 能      | `DF-7`（`next_heartbeat_in_sec=30`）  |
> | §6.4 | 创建出向凭证  | ✅ 能      | `DF-8`（明文仅此一次返回）            |
> | §6.5 | 调用能力      | ✅ 能      | `DF-9` 同步 / `DF-10` 异步受理        |
> | §6.6 | 轮询任务结果  | ✅ 能      | `DF-11`（轮询到 `succeeded`）         |
>
> **一条命令跑通全链路（推荐先跑这个）**：
>
> ```bash
> python tools/contract-check/check_demo_flow.py   # DF-1 ~ DF-11：取令牌 → 列智能体 → 注册 → 建凭证 → 心跳 → 出向凭证 → 同步调用 → 异步受理 → 任务终态
> ```
>
> 平台侧**已注册**的接口：智能体目录 CRUD、版本生命周期、部署启停与参数、
> 凭证（创建 / 轮换 / 吊销 / 目录）、bootstrap 凭证、注册、心跳与状态上报、
> 运维探针、**调用 / 流式 / 异步任务**。
> **编排、告警、拓扑**属 M3 ~ M4，见 [路线图](../roadmap/roadmap.md)。

### 6.1 准备 Manifest

保存为 `demo-agent-manifest.json`。内容符合 [agent-manifest.schema.json](../contracts/agent-manifest.schema.json)：
`schema_version=1.0`，`contract_mode=native`，`auth.type=api_key` 且**不带** `secret_ref`，
2 个 capability，`observability` 三位为 `true`，`health` 满足 R-01（`90 >= 30 * 2`）。

> **为什么是 `1.0` 而不是 `1.1`**：`1.0` 的 `auth` 是**承载式**——只声明"用哪种认证、
> 密钥放在哪个请求头"，**不引用**密钥服务；平台调用时取该智能体名下**最新一条
> `active` 出向凭证**（§6.4 创建的那把）注入 `X-Agent-Key`。
> `1.1` 是**引用式**：`auth.secret_ref` 必填，而平台自持出向凭证的引用
> **刻意不暴露**给调用方（安全约定），本地演示拿不到它。
> 两条路径的裁决见 [C-113](../conflict-ledger.md) 与
> [版本兼容 §2.1.1](../contracts/version-compat.md)。

```json
{
  "schema_version": "1.0",
  "agent": {
    "name": "demo-agent",
    "display_name": "本地演示智能体",
    "type": "api_agent",
    "version": "1.0.0",
    "description": "本地开发用的演示智能体，用于打通注册、心跳、调用与异步任务链路。"
  },
  "project": { "project_id": "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8", "environment": "dev" },
  "runtime": {
    "protocol": "http",
    "contract_mode": "native",
    "base_url": "http://agent-demo:8080",
    "invoke_path": "/v1/invoke",
    "health_path": "/healthz",
    "streaming": false,
    "async_task": true,
    "timeout_ms": 30000
  },
  "auth": {
    "type": "api_key",
    "header": "X-Agent-Key"
  },
  "capabilities": [
    {
      "name": "review_contract",
      "description": "审查合同文本并返回风险项。",
      "input_schema": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] },
      "output_schema": {
        "type": "object",
        "properties": { "issues": { "type": "array", "items": { "type": "object" } } },
        "required": ["issues"]
      },
      "supports_stream": false,
      "supports_async": true
    },
    {
      "name": "summarize_clause",
      "description": "对单个条款做摘要。",
      "input_schema": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] },
      "output_schema": { "type": "object", "properties": { "result": { "type": "string" } }, "required": ["result"] },
      "supports_stream": false,
      "supports_async": false
    }
  ],
  "resources": { "max_concurrency": 8, "rate_limit_qps": 20 },
  "observability": { "log_report": true, "metrics_report": true, "trace_propagation": true },
  "health": { "heartbeat_interval_sec": 30, "offline_timeout_sec": 90 }
}
```

> **`base_url` 取决于"平台跑在哪"**：它指的是**平台发起探测的那一端**。
>
> - 平台跑在 compose 里（§4 的默认形态）→ 平台容器里的 `localhost` 是**它自己**，
>   必须写 compose 服务名 `http://agent-demo:8080`；
> - 平台跑在宿主机上（`node` 直接起）→ 写 `http://localhost:9091`。
>
> 写错的症状很明确：注册会以 `20008 HEALTH_CHECK_FAILED` 失败——
> 平台要探测 `runtime.health_path`（`/healthz`）拿 200，`localhost:9091` 在容器里指向容器自己。
>
> 自检脚本 `check_demo_flow.py` 会自动把这一字段改写成 `--base-url` 指定的值，
> 默认就是 `http://agent-demo:8080`。

### 6.2 注册智能体

```bash
curl -sS -X POST "${API}/v1/projects/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/agents/register" \
  -H "Content-Type: application/json" -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d "{\"manifest\": $(cat demo-agent-manifest.json)}"
```

预期响应：**HTTP 201**，`code=0`，`data` 含 `agent_id` / `version_id` / `deployment_id` / `instance_id` / `status` / `credential`（包络其余字段 `trace_id` / `request_id` / `timestamp` 略）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "agent_id": "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    "version_id": "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    "deployment_id": "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    "instance_id": "inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    "environment_id": "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    "status": "enabled",
    "credential": {
      "type": "api_key",
      "key": "ak_8f39_9a2f4e6d8b30c3f1a7b5e9d2c8f4a6b8",
      "expires_at": null
    }
  }
}
```

> `credential.key` 是**入向 Agent Key** 明文（智能体 → 平台方向，用作 `X-Agent-Key`），**仅在本次响应返回一次**，后续任何接口都不再返回（C-14 / C-15 / C-69）。请立刻保存到安全位置。
>
> 出向凭证（平台 → 智能体方向）**不在本响应里**，需另调 `POST /v1/projects/{project_id}/agents/{agent_id}/credentials`（`direction=outbound`）创建，其明文同样只返回一次（C-69）。**调用前必须先建好它**，见 [§6.4](#64-创建出向凭证平台--智能体方向)。
>
> 幂等语义按 `manifest_hash` 裁决（C-16）：同 agent + 同 version + **同 hash** → HTTP 200 且 `idempotent=true`；同 version **不同 hash** → `20002 AGENT_VERSION_EXISTS`（HTTP 409）；同 `Idempotency-Key` 但 body 不同 → `10010 IDEMPOTENCY_KEY_CONFLICT`（HTTP 409）。
>
> 密钥前缀由 `AUTH_AGENT_KEY_PREFIX` 决定（本地 `.env` 为 `ak_`，生产默认 `ak_live_`），
> 格式是 `<前缀><4 位短前缀>_<32 位十六进制>`，完整明文**只在这一条响应里出现一次**。
>
> **注意**：`POST .../agents/{agent_id}/versions`（新建版本）**只产生版本**——
> 不写部署、不签发 Agent Key、不改 `latest_active_version_id`（规则 **CT-57**）。
> 所以**新建的版本在重新注册之前不可路由**，调用命中的仍是旧版本对应的部署。
> 要让新版本接流量，目前**唯一**的路径是用新 Manifest **重新走一遍上面的注册流程**——
> 注册会同时写出该版本对应的部署（部署接口只有启用 / 停用 / 改参数，没有"新建部署"这一动作）。

### 6.3 心跳上报

心跳路径**不带** `project_id`；服务端以 Agent Key 反查出的 `agent_id` 为准，与路径不一致返回 `40009 AGENT_KEY_MISMATCH`（C-39 / C-40）。

```bash
curl -sS -X POST "${API}/v1/agents/agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8/heartbeat" \
  -H "Content-Type: application/json" -H "X-Agent-Key: ${AGENT_KEY}" \
  -d '{ "instance_id": "inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8", "status": "healthy", "timestamp": "2026-12-12T10:00:00Z", "metrics": { "inflight": 0, "qps": 0, "memory_mb": 128, "queue_depth": 0 } }'
```

预期响应：**HTTP 200**，`data` 含 `next_heartbeat_in_sec` 与 `server_time`：

```json
{ "code": 0, "message": "success", "data": { "next_heartbeat_in_sec": 30, "server_time": "2026-12-12T10:00:01Z" } }
```

### 6.4 创建出向凭证（平台 → 智能体方向）

**调用前必须先建好这把钥匙**，否则调用会以 `401 / 20003 CREDENTIAL_INVALID` 失败：
平台要注入 `auth.header`（本例 `X-Agent-Key`），但**该智能体名下没有任何出向凭证**。

```bash
curl -sS -X POST "${API}/v1/projects/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/agents/agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8/credentials" \
  -H "Content-Type: application/json" -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -d '{ "direction": "outbound", "type": "api_key" }'
```

预期响应：**HTTP 201**，`data` 含**明文** `key`（**仅此一次返回**）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "id": "cred_01MA69C1XA6M43E9A814K1XS7B",
    "agent_id": "agt_01MA697780Z152RPN6JWAD6BVV",
    "direction": "outbound",
    "type": "api_key",
    "key_prefix": "sk_780e",
    "status": "active",
    "created_at": "2026-12-19T04:36:12.330Z",
    "key": "sk_780e_08d5fcc88dd717bc2fa7d14e040b0a15"
  }
}
```

> **视图里没有 `secret_ref`**——这是**刻意的**（C-113）：平台自持凭证的引用不暴露给调用方，
> 调用方**不需要**知道它。演示 Manifest 因此用 `schema_version=1.0`（**承载式**）：
> 平台按"该智能体名下**最新一条 active** 出向凭证"取密钥，不看 Manifest 里的引用。
>
> 每次运行 `check_demo_flow.py` 都会**再建一把**（明文只返回一次，幂等重放不会重发）。
> 轮换用 `POST .../credentials/{cred_id}/rotate`，双活窗口内新旧两把同时有效。

### 6.5 调用能力

```bash
curl -sS -X POST "${API}/v1/projects/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/agents/agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8/invoke" \
  -H "Content-Type: application/json" -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{ "capability": "summarize_clause", "input": { "text": "本合同自签署之日起生效，有效期三年。" } }'
```

**同步**调用预期：**HTTP 200**，`code=0`，`data` 直接是能力输出：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "service": "agent-demo",
    "echo": { "capability": "summarize_clause", "input": { "text": "本合同自签署之日起生效，有效期三年。" } },
    "result": "摘要：本合同自签署之日起生效，有效期三年。"
  }
}
```

> `data.result` 的形状由 Manifest 的 `output_schema` 决定——平台**按声明校验**智能体返回值，
> 不符即 `30013 OUTPUT_SCHEMA_VIOLATION`（HTTP 502）。

**异步**调用（`options.async=true`，能力须声明 `supports_async=true`）预期：
**HTTP 200**，`data` 为 `TaskAccepted`（`task_id` / `status` / `poll_url`）：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "task_id": "tsk_01MA69AK04W26NWCPS6HJKXBT4",
    "status": "pending",
    "poll_url": "/v1/tasks/tsk_01MA69AK04W26NWCPS6HJKXBT4"
  }
}
```

> `poll_url` 是**相对路径**（相对平台 API 的基地址），不是绝对 URL。

> 常见失败码：`30014 CAPABILITY_NOT_FOUND`（能力未声明，HTTP 404）、`30006 AGENT_OVERLOADED`（HTTP 503）、`30001 AGENT_OFFLINE`（HTTP 503）、`30013 OUTPUT_SCHEMA_VIOLATION`（HTTP 502，智能体返回值不符合 `output_schema`）、`20003 CREDENTIAL_INVALID`（HTTP 401，**没建出向凭证**或凭证不可解析）。

### 6.6 轮询任务结果

```bash
curl -sS "${API}/v1/tasks/tsk_01MA69AK04W26NWCPS6HJKXBT4" -H "Authorization: Bearer ${ACCESS_TOKEN}"
```

预期响应：**HTTP 200**，`data.status` ∈ `pending` / `running` / `succeeded` / `failed` / `canceled` / `timeout`：

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "task_id": "tsk_01MA69AK04W26NWCPS6HJKXBT4",
    "status": "succeeded",
    "progress": 100,
    "result": {
      "service": "agent-demo",
      "echo": { "capability": "review_contract", "input": { "text": "本合同自签署之日起生效，有效期三年。" } },
      "issues": [{ "clause": "全文", "risk": "演示智能体只做占位审查，未做实质风险识别" }]
    },
    "created_at": "2026-12-19T04:35:24.278Z",
    "updated_at": "2026-12-19T04:35:24.300Z",
    "finished_at": "2026-12-19T04:35:24.300Z"
  }
}
```

> 本地由 api 进程内的**任务轮询器**执行（`PLATFORM_TASK_POLLER_ENABLED=true`，1 秒一轮），
> 生产改由 `worker-task` 承担（[部署拓扑 §1](./deployment-topology.md)）。
>
> 任务失败时本接口**仍返回 HTTP 200**，失败信息体现在 `data.status='failed'` 与 `data.error_code`（如 `30010 TASK_FAILED`）。结果超过 256 KB 时 `data.result` 变为 `{"__ref":"s3://agentvisor-results/..."}`，原值落对象存储（C-56）。

---

## 7. 常见问题排查

| 问题                                                        | 原因                                                                   | 解决                                                                                                                                                                                                                                               |
| ----------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bind: address already in use`                              | 宿主端口被占用                                                         | `netstat -ano \| findstr :5432` 找到占用进程；或在 `.env` 中改 `POSTGRES_PORT` / `REDIS_PORT` 等端口映射                                                                                                                                           |
| 应用启动报 `ECONNREFUSED 127.0.0.1:5432`                    | 应用在宿主机直连而数据库在容器网络内                                   | 容器内运行时确认 `.env` 中 `DATABASE_HOST=postgres`；宿主机直连用 `localhost`                                                                                                                                                                      |
| 应用启动即退出，退出码 2                                    | 必填环境变量缺失（规则 CF-02）                                         | 按日志列出的缺失项在 `.env` 补齐后重启                                                                                                                                                                                                             |
| 应用启动即退出，日志提到 `AUTH_AGENT_KEY_PEPPER`            | pepper **少于 32 字节**（配置 schema：`z.string().min(32)`）           | 把 `.env` 里的 `AUTH_AGENT_KEY_PEPPER` 换成长度 ≥ 32 的值（本地可用 `openssl rand -base64 48`）；这是**刻意的硬失败**，弱 pepper 等于弱哈希                                                                                                        |
| 应用启动即退出，日志提到 `AUTH_CREDENTIAL_GRACE_MULTIPLIER` | 倍数 **小于 1**（或非整数）                                            | 改成 ≥ 1 的整数（默认 2）；这是**刻意的硬失败**——倍数配错会让所有凭证的双活窗口莫名消失                                                                                                                                                            |
| 创建出向凭证时报 `50007 SECRET_UNAVAILABLE`                 | `KMS_PROVIDER=local` 但主密钥文件不存在（`secrets/kms-master-key`）    | 按 [deploy/compose/secrets/README.md](../../deploy/compose/secrets/README.md) 生成主密钥；**不会**降级硬解（规则 SC-15），只在**用的时候**失败                                                                                                     |
| RLS 下查不到任何数据                                        | 以超级用户连接时 RLS 被绕过，或未 `SET app.tenant_id`                  | 确认连接角色为 `visor_app`（`NOSUPERUSER NOBYPASSRLS`）；手工验证时先 `SET app.tenant_id = '<tn_...>';`                                                                                                                                            |
| 提交 workflow 失败，返回 `50008 TEMPORAL_UNAVAILABLE`       | Temporal 未就绪或 `TEMPORAL_ADDRESS` 不对                              | `docker compose ps temporal` 看健康状态；确认 `TEMPORAL_ADDRESS=temporal:7233`                                                                                                                                                                     |
| OTel Collector 收不到数据                                   | `OTEL_EXPORTER_OTLP_ENDPOINT` 指向错误或 Collector 未启动              | `docker compose logs otel-collector`；核对 `OTEL_EXPORTER_OTLP_PROTOCOL=grpc` 与端口 4317                                                                                                                                                          |
| Loki 查询结果为空                                           | 时间范围 / 租户不匹配，或 Loki 未 ready                                | `curl http://localhost:3100/ready`；查询带 `X-Scope-OrgID: agentvisor` 并核对时间范围                                                                                                                                                              |
| MinIO 访问被拒（S3 错误）                                   | `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` 与容器口令不一致，或桶未建 | 核对 `.env` 与 compose 的 `MINIO_ROOT_*`；确认 `agentvisor-results` 桶存在                                                                                                                                                                         |
| Keycloak 取 token 失败（`40002` / `40006`）                 | realm / client / audience 不匹配，或 JWKS 不可达                       | 确认 realm 为 `agentvisor`、`AUTH_OIDC_AUDIENCE=agentvisor`、`AUTH_OIDC_JWKS_URL` 指向**容器网络名** `http://keycloak:8080/realms/agentvisor/protocol/openid-connect/certs`（平台在容器里跑时，容器内的 `localhost` 是它自己，指向宿主一定连不上） |
| `.../realms/agentvisor` 打不开（404）                       | realm 没被导入：只挂了导入目录、没给 `--import-realm`                  | 看 `docker compose logs keycloak` 有没有 `Realm 'agentvisor' imported`；没有就 `docker compose up -d --force-recreate keycloak`（整 realm 导入，需重建容器才生效）                                                                                 |
| 令牌取得到，但接口一律 `40002`（验签失败）                  | 平台拉不到 JWKS：`AUTH_OIDC_JWKS_URL` 写成了宿主地址                   | 平台在容器里跑时必须用 `http://keycloak:8080/...`；自查：`docker compose exec api node -e "fetch(process.env.AUTH_OIDC_JWKS_URL).then(r=>console.log(r.status))"`                                                                                  |
| 演示接口返回 `40001 无权访问该项目`                         | 库里没有演示项目 / 成员（§5.1 的种子没执行）                           | 执行 `docs/data/local-dev-seed.sql`；并确认令牌里的 `tenant_id` 与种子里的租户 id 一致                                                                                                                                                             |
| NATS 连接断开                                               | 客户端未启用 JetStream 或地址写错                                      | `curl http://localhost:8222/varz` 看 JetStream 状态；总线地址须与 config-env.md 登记的变量一致                                                                                                                                                     |
| 注册返回 `20001 MANIFEST_INVALID`                           | Manifest 不符合 Schema 或违反 `x-platform-rules`                       | 看 `details.errors[].path` 定位；常见：R-01 `offline_timeout_sec >= heartbeat_interval_sec * 2`、R-08 prod 强制 https                                                                                                                              |
| 冒烟测试出现 FAIL                                           | 基线 DDL 未执行，或 RLS 用例未降权执行                                 | 先执行 `database-ddl.sql`；RLS 用例必须以 `visor_app` 身份（脚本内已 `SET ROLE visor_app`）                                                                                                                                                        |
| 心跳返回 `40009 AGENT_KEY_MISMATCH`                         | 路径 `agent_id` 与 Agent Key 反查结果不一致                            | 以 key 反查结果为准，改用注册响应里的 `agent_id`                                                                                                                                                                                                   |
