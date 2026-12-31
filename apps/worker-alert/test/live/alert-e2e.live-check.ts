/**
 * 告警引擎的**实栈端到端闭环自检**（TC-ALERT-E2E-1 ~ TC-ALERT-E2E-17）。
 *
 * ## 它回答什么问题
 *
 * M3-6 的硬指标是「告警链路：规则触发 → `alerts` 实例落库 → 通知发出，p99 < 60s」，
 * 而 ADR-0018「后续需要做的」第 11 项把这件事明确记成**未完成**：
 * 单元与契约层覆盖了每一格降级矩阵，但**跨进程的端到端时延从未在实栈上验证过**。
 *
 * 本脚本就是那次"实栈验证"：它把**真实的** `apps/worker-alert` 进程拉起来，
 * 让它对着**真实的** Prometheus 评估一条**真实的**规则，然后逐条断言
 * 数据库里真的出现了 `alerts` 实例、真的写了审计与 outbox、真的发出了通知。
 *
 * ## 为什么不 mock 任何东西
 *
 * | 环节     | 用的是**真的**什么                                             |
 * | -------- | -------------------------------------------------------------- |
 * | 指标后端 | `prom/prometheus:v2.54.1` 容器（开 remote-write 接收）           |
 * | 指标写入 | `otel/opentelemetry-collector-contrib` 容器 + OTLP/HTTP JSON     |
 * | 数据库   | `postgres:16-alpine` 容器 + 真实 DDL（真实 RLS + 真实应用角色）   |
 * | 告警引擎 | **真实的 `apps/worker-alert` 子进程**（源文件直接跑，不是复刻）  |
 * | 通知对端 | 进程内 HTTP 接收器（webhook 真的被 POST 到）                     |
 *
 * 夹具走的是**和真实智能体完全一样的写入路径**（OTLP → collector → remote write
 * → Prometheus），**不**直接写 Prometheus——否则这个脚本就退化成了
 * "我在测我自己的假数据"。
 *
 * 引擎连的是**应用角色** `visor_app`（`NOSUPERUSER NOBYPASSRLS`），
 * 所以 RLS 在这条链路上是**真的**在起作用；而本脚本的断言则用超级用户连接读取
 * （超级用户绕过 RLS——这正是 DDL §12 末尾注释里说的那件事）。
 *
 * ## 为什么要测**两段**时延
 *
 * M3-6 写的是「p99 < 60s」，但"从哪儿算到哪儿"从来没被写死过。
 * 引擎的去抖参数是 N=2、周期 60s（R-15 / R-43），于是：
 *
 * ```text
 *   指标越限 ──(≤ 1 个周期)──▶ 首次判定命中 ──(1 个周期)──▶ 建实例
 * ```
 *
 * 从**指标越限**算到**实例出现**，理论下界是 `N × 60s = 120s`——
 * 这条路径**结构上**就不可能满足"p99 < 60s"。因此本脚本把时延拆成两段分别实测：
 *
 * | 段                        | 含义                                     | 判据             |
 * | ------------------------- | ---------------------------------------- | ---------------- |
 * | **端到端发现时延**        | 指标越限 → 实例落库                        | `≤ N × 周期`（设计界） |
 * | **触发后链路时延**        | 引擎做出建实例决策 → 实例落库 + 通知发出   | `< 60s`（M3-6 判据） |
 *
 * 两段的实测值都会打印出来，并写进 `docs/platform/alert-rules.md` §13.5。
 * 口径的裁决见 `docs/conflict-ledger.md` C-147。
 *
 * ## 跑法
 *
 * ```bash
 * pnpm exec tsx apps/worker-alert/test/live/alert-e2e.live-check.ts
 * ```
 *
 * 需要本机 Docker 可用（`docker info` 通过）。三个中间件容器**全部自起**，
 * 不依赖宿主 compose 栈——门禁能不能跑取决于代码，不取决于机器状态。
 *
 * > **耗时**：引擎按**真实的 60 秒周期**跑四轮（命中 → 建实例 → 更新 → 故障），
 * > 整轮约 **4~5 分钟**。周期不缩短是有意的：只有真实周期下测出来的
 * > 「端到端发现时延」才是生产可用的数字。
 *
 * ## 用例编号
 *
 * `TC-ALERT-E2E-1` ~ `TC-ALERT-E2E-17`。
 */

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Client } from "pg";
import { newId } from "@agentvisor/protocol";
import {
  ALERT_EVALUATION_INTERVAL_SEC,
  ALERT_STRIKE_THRESHOLD,
  buildAlertExpr,
} from "@agentvisor/alert/domain";
// `dedupe_key` 的分隔符是**平台常量**（ADR-0010 决策 3 第 8 条）：
// 自检里必须引用它，而不是把字面量抄一遍——抄一遍就等于在测"我抄对了没有"。
import { ALERT_EVENT_DEDUPE_SEPARATOR } from "@agentvisor/alert/infrastructure";

// ---------------------------------------------------------------- 常量

/** 仓库根目录（本文件在 `apps/worker-alert/test/live/` 下，往上四层）。 */
const REPO_ROOT = resolve(__dirname, "../../../..");

const PG_CONTAINER = "agentvisor-live-alert-pg";
const PROM_CONTAINER = "agentvisor-live-alert-prom";
const OTEL_CONTAINER = "agentvisor-live-alert-otel";
const NETWORK = "agentvisor-live-alert-net";

const PG_IMAGE = "postgres:16-alpine";
const PROM_IMAGE = "prom/prometheus:v2.54.1";
const OTEL_IMAGE = "otel/opentelemetry-collector-contrib:0.104.0";

const APP_ROLE = "visor_app";
const APP_PASSWORD = "CHANGE_ME_IN_DEPLOY";
const SUPER_PASSWORD = "live_check_local_only";
const DATABASE_NAME = "agentvisor";
const DDL_PATH = join(REPO_ROOT, "docs/data/database-ddl.sql");

/** 规则的告警能力与阈值（`error_rate` 是比率类，阈值必须落在 0~1）。 */
const RULE_METRIC = "error_rate";
const RULE_WINDOW_SEC = 300;
const RULE_THRESHOLD = 0.05;

/** 夹具的两次采样点之间隔（秒）——`rate()` 至少要两个点才成立。 */
const FIXTURE_SAMPLE_GAP_SEC = 10;

/**
 * 夹具采样点相对"现在"的**回溯**秒数。
 *
 * 两个采样点必须都落在**过去**：Prometheus 的 `rate()` 只看求值窗口
 * `[now - 窗口, now]` 里的点，落在未来的点会被排除在窗口外——那样就只剩
 * 一个点，没有斜率，`rate()` 直接返回空。
 */
const FIXTURE_SAMPLE_AGE_SEC = 20;

/** 端到端发现时延的**设计界**：`N × 周期`，再加一点时钟与入库的余量。 */
const DISCOVERY_LATENCY_BOUND_MS = ALERT_STRIKE_THRESHOLD * ALERT_EVALUATION_INTERVAL_SEC * 1000;

/** M3-6 的判据：触发后链路时延 < 60s。 */
const TRIGGER_PIPELINE_LATENCY_BOUND_MS = 60_000;

// ---------------------------------------------------------------- 检查结果

interface CheckResult {
  readonly id: string;
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

const results: CheckResult[] = [];

/** 断言并打印（格式与 `apps/api/test/live/*.live-check.ts` 保持一致）。 */
function check(id: string, name: string, ok: boolean, detail: string): void {
  results.push({ id, name, ok, detail });
  process.stdout.write(`  [${ok ? "PASS" : "FAIL"}] ${id} ${name}\n`);
  if (!ok) {
    process.stdout.write(`         ${detail}\n`);
  }
}

/** 打印一条进度（不是断言）。 */
function note(message: string): void {
  process.stdout.write(`  ---- ${message}\n`);
}

/** 把任意值安全地转成一段可读文本（用于失败详情）。 */
function asText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === null || value === undefined) {
    return "null";
  }
  return JSON.stringify(value);
}

/** 等待若干毫秒。 */
async function sleep(ms: number): Promise<void> {
  await new Promise((done) => setTimeout(done, ms));
}

// ---------------------------------------------------------------- docker

function docker(args: string[], input?: string): string {
  return execFileSync("docker", args, {
    input,
    encoding: "utf8",
    stdio: input === undefined ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });
}

function removeContainer(name: string): void {
  try {
    docker(["rm", "-f", name]);
  } catch {
    // 清理失败不影响结论
  }
}

/**
 * PostgreSQL 是否已经**最终**就绪。
 *
 * `pg_isready` **不够**：官方镜像在 initdb 阶段会起一个临时服务器，
 * 它只监听 unix socket、随后就被关掉——那个窗口里会误判就绪。
 * 判据是「容器的 PID 1 是 postgres」+ 一次**真查询**。
 */
function postgresReady(): boolean {
  try {
    docker(["exec", PG_CONTAINER, "sh", "-c", 'test "$(cat /proc/1/comm)" = "postgres"']);
    docker([
      "exec",
      PG_CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-d",
      DATABASE_NAME,
      "-tAc",
      "select 1",
    ]);
    return true;
  } catch {
    return false;
  }
}

/** 起数据库容器 → 等就绪 → 灌真实 DDL。返回宿主端口。 */
async function startDatabase(): Promise<number> {
  removeContainer(PG_CONTAINER);
  docker([
    "run",
    "-d",
    "--name",
    PG_CONTAINER,
    "-e",
    `POSTGRES_PASSWORD=${SUPER_PASSWORD}`,
    "-e",
    `POSTGRES_DB=${DATABASE_NAME}`,
    "-p",
    "127.0.0.1::5432",
    PG_IMAGE,
  ]);

  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (postgresReady()) {
      ready = true;
      break;
    }
    await sleep(500);
  }
  if (!ready) {
    throw new Error("PostgreSQL 容器在 30 秒内未就绪");
  }

  docker(
    [
      "exec",
      "-i",
      PG_CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-d",
      DATABASE_NAME,
      "-v",
      "ON_ERROR_STOP=1",
      "-f",
      "-",
    ],
    readFileSync(DDL_PATH, "utf8"),
  );

  return hostPort(PG_CONTAINER, "5432/tcp");
}

/** 取容器某个端口在宿主上的映射端口。 */
function hostPort(container: string, portSpec: string): number {
  const mapping = docker(["port", container, portSpec]).trim();
  const parsed = Number.parseInt(mapping.split(":").pop() ?? "0", 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`无法解析容器 ${container} 的端口映射：${mapping}`);
  }
  return parsed;
}

/**
 * 起 Prometheus 容器（开 remote-write 接收端）。
 *
 * 指标夹具是**写**进 Prometheus 的（collector 的 `prometheusremotewrite` 导出器），
 * 所以必须开 `--web.enable-remote-write-receiver`——平台的 Prometheus 是
 * "只查不写"（C-57），那个开关在生产形态里是关的，这里是自检专用的形态。
 *
 * 配置文件用镜像自带的默认文件（`/etc/prometheus/prometheus.yml`），
 * 不额外挂载——少一个跨宿主的路径翻译点。
 *
 * 注意 `--config.file` 必须**显式**给全：一旦自己传了参数，镜像的默认 CMD
 * 就被整体替换掉，而默认 CMD 里带着那个绝对路径（工作目录是 `/prometheus`，
 * 相对路径 `prometheus.yml` 在那里并不存在——踩过一次）。
 */
async function startPrometheus(): Promise<number> {
  removeContainer(PROM_CONTAINER);
  docker([
    "run",
    "-d",
    "--name",
    PROM_CONTAINER,
    "--network",
    NETWORK,
    "-p",
    "127.0.0.1::9090",
    PROM_IMAGE,
    "--config.file=/etc/prometheus/prometheus.yml",
    "--storage.tsdb.path=/prometheus",
    "--storage.tsdb.retention.time=1h",
    "--web.enable-remote-write-receiver",
  ]);

  const port = hostPort(PROM_CONTAINER, "9090/tcp");
  await waitForHttp(`http://127.0.0.1:${String(port)}/-/ready`, "Prometheus");
  return port;
}

/** 等某个 HTTP 端点就绪（宿主侧探测，不依赖镜像里有没有 wget / curl）。 */
async function waitForHttp(url: string, what: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return;
      }
    } catch {
      // 还没起来
    }
    await sleep(500);
  }
  throw new Error(`${what} 在 30 秒内未就绪（${url}）`);
}

/**
 * 起 OTel Collector 容器（OTLP/HTTP → remote write → Prometheus）。
 *
 * 采集器的配置必须把导出器指向 **Prometheus 容器名**（同一个 docker 网络里），
 * 而不是宿主端口——容器之间走网络名更稳（不依赖宿主端口映射）。
 *
 * 配置用 `docker cp` 送进去而不是 `-v` 挂载：挂载在 Windows 宿主上要做路径翻译，
 * `docker cp` 没有这个坑。
 */
async function startCollector(): Promise<number> {
  removeContainer(OTEL_CONTAINER);
  const configPath = join(tmpdir(), `agentvisor-live-alert-otel-${Date.now()}.yaml`);
  writeFileSync(
    configPath,
    [
      "receivers:",
      "  otlp:",
      "    protocols:",
      "      http:",
      "        endpoint: 0.0.0.0:4318",
      "processors:",
      "  batch: {}",
      "exporters:",
      "  prometheusremotewrite:",
      `    endpoint: http://${PROM_CONTAINER}:9090/api/v1/write`,
      "service:",
      "  pipelines:",
      "    metrics:",
      "      receivers: [otlp]",
      "      processors: [batch]",
      "      exporters: [prometheusremotewrite]",
      "",
    ].join("\n"),
    "utf8",
  );

  docker([
    "create",
    "--name",
    OTEL_CONTAINER,
    "--network",
    NETWORK,
    "-p",
    "127.0.0.1::4318",
    OTEL_IMAGE,
    "--config=/etc/otelcol-contrib/config.yaml",
  ]);
  docker(["cp", configPath, `${OTEL_CONTAINER}:/etc/otelcol-contrib/config.yaml`]);
  rmSync(configPath, { force: true });
  docker(["start", OTEL_CONTAINER]);

  const port = hostPort(OTEL_CONTAINER, "4318/tcp");
  await waitForOtlp(port);
  return port;
}

/**
 * 等 Collector 的 OTLP/HTTP 端点可连。
 *
 * 采集器镜像是**无 shell 的**（distroless），所以 readiness 只能在**宿主侧**
 * 探测——这也顺带避免了"镜像里有没有 wget"这种环境依赖。
 */
async function waitForOtlp(port: number): Promise<void> {
  const url = `http://127.0.0.1:${String(port)}/v1/metrics`;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      // 空载荷会被采集器判成 400——**状态码不重要**，连通才重要。
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      return;
    } catch {
      await sleep(500);
    }
  }
  let logs = "";
  try {
    logs = docker(["logs", OTEL_CONTAINER]).slice(-500);
  } catch {
    // 日志取不到也不影响结论
  }
  throw new Error(`OTel Collector 在 30 秒内未就绪；容器日志：${logs}`);
}

// ---------------------------------------------------------------- OTLP 夹具

interface OtlpSeries {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

function otlpAttribute(key: string, value: string): unknown {
  return { key, value: { stringValue: value } };
}

/**
 * 造一份 OTLP/HTTP JSON 的 `ExportMetricsServiceRequest`。
 *
 * 聚合语义用**累积**（`aggregationTemporality = 2`）：Prometheus 存的就是累积值，
 * `rate()` 才成立。**所有序列共用同一个时间戳**——这样 `sum(rate(分子))` 与
 * `sum(rate(分母))` 的外推系数完全相同，比值才是干净的。
 */
function buildOtlpPayload(
  series: readonly OtlpSeries[],
  timeUnixNano: bigint,
  startTimeUnixNano: bigint,
): unknown {
  return {
    resourceMetrics: [
      {
        resource: { attributes: [otlpAttribute("service.name", "agentvisor-live-check")] },
        scopeMetrics: [
          {
            scope: { name: "agentvisor.live-check" },
            metrics: series.map((item) => ({
              name: item.name,
              unit: "1",
              sum: {
                aggregationTemporality: 2,
                isMonotonic: true,
                dataPoints: [
                  {
                    attributes: Object.entries(item.labels).map(([key, value]) =>
                      otlpAttribute(key, value),
                    ),
                    startTimeUnixNano: startTimeUnixNano.toString(),
                    timeUnixNano: timeUnixNano.toString(),
                    asInt: String(item.value),
                  },
                ],
              },
            })),
          },
        ],
      },
    ],
  };
}

/** 把夹具推到 OTel Collector 的 OTLP/HTTP 端点（真实写入路径）。 */
async function pushMetrics(
  endpoint: string,
  series: readonly OtlpSeries[],
  timeUnixNano: bigint,
  startTimeUnixNano: bigint,
): Promise<number> {
  const response = await fetch(`${endpoint.replace(/\/+$/, "")}/v1/metrics`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildOtlpPayload(series, timeUnixNano, startTimeUnixNano)),
  });
  return response.status;
}

/** Prometheus 的即时查询结果。 */
interface PrometheusQueryResult {
  readonly status: string;
  readonly result: readonly {
    readonly metric?: Readonly<Record<string, string>>;
    readonly value?: readonly [string, string];
  }[];
}

/** 直接问 Prometheus。 */
async function promQuery(prometheus: string, expr: string): Promise<PrometheusQueryResult> {
  const url = new URL(`${prometheus.replace(/\/+$/, "")}/api/v1/query`);
  url.searchParams.set("query", expr);
  const response = await fetch(url);
  const body = (await response.json()) as {
    status?: string;
    data?: { result?: PrometheusQueryResult["result"] };
  };
  return { status: body.status ?? "unknown", result: body.data?.result ?? [] };
}

// ---------------------------------------------------------------- 夹具播种

interface Fixture {
  readonly tenantId: string;
  readonly projectId: string;
  readonly agentId: string;
  readonly ruleId: string;
}

/** 播种一个租户 / 项目 / 环境 / 智能体 / 版本 / 部署 / 告警规则。 */
async function seedFixture(client: Client): Promise<Fixture> {
  const tenantId = newId("tenant");
  const projectId = newId("project");
  const environmentId = newId("environment");
  const agentId = newId("agent");
  const versionId = newId("version");
  const deploymentId = newId("deployment");
  const ruleId = newId("alert_rule");

  await client.query("INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'active')", [
    tenantId,
    "实栈闭环自检租户",
  ]);
  await client.query(
    `INSERT INTO projects (id, tenant_id, name, display_name, owner_id, status)
     VALUES ($1, $2, $3, $4, $5, 'active')`,
    [projectId, tenantId, "live-alert-project", "实栈闭环自检项目", "live-check-owner"],
  );
  await client.query(
    `INSERT INTO environments (id, tenant_id, project_id, name, is_default)
     VALUES ($1, $2, $3, 'default', true)`,
    [environmentId, tenantId, projectId],
  );
  await client.query(
    `INSERT INTO agents (id, tenant_id, name, display_name, type, status, created_by)
     VALUES ($1, $2, $3, $4, 'llm_agent', 'active', $5)`,
    [agentId, tenantId, "live-alert-agent", "实栈闭环自检智能体", "live-check-owner"],
  );
  await client.query(
    `INSERT INTO agent_versions (id, tenant_id, agent_id, version, manifest, manifest_hash,
                                 status, created_by)
     VALUES ($1, $2, $3, '1.0.0', '{}'::jsonb, $4, 'active', $5)`,
    [versionId, tenantId, agentId, "live-check-manifest-hash", "live-check-owner"],
  );
  await client.query(
    `INSERT INTO agent_deployments (id, tenant_id, project_id, environment_id, agent_id,
                                    version_id, status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, 'draft', $7)`,
    [deploymentId, tenantId, projectId, environmentId, agentId, versionId, "live-check-owner"],
  );

  // 规则的 `expr` 用**平台自己的**表达式生成器展开（R-07 / R-08）：
  // 这样落库的表达式与引擎求值用的表达式必然同源。
  const expr = buildAlertExpr(RULE_METRIC, RULE_WINDOW_SEC);
  await client.query(
    `INSERT INTO alert_rules (id, tenant_id, project_id, name, target_type, target_id, metric,
                              operator, threshold, window_sec, severity, channels, expr,
                              enabled, created_by)
     VALUES ($1, $2, $3, $4, 'agent', $5, $6, 'gt', $7, $8, 'critical',
             '["console","webhook"]'::jsonb, $9, true, $10)`,
    [
      ruleId,
      tenantId,
      projectId,
      "实栈闭环自检规则",
      agentId,
      RULE_METRIC,
      RULE_THRESHOLD,
      RULE_WINDOW_SEC,
      expr,
      "live-check-owner",
    ],
  );

  return { tenantId, projectId, agentId, ruleId };
}

// ---------------------------------------------------------------- 通知接收器

interface WebhookReceipt {
  readonly receivedAt: number;
  readonly body: Record<string, unknown>;
}

/**
 * 进程内的 webhook 接收器。
 *
 * 引擎跑在**宿主**上，所以接收器也开在宿主上（`127.0.0.1`）——
 * 于是"webhook 真的发出去了"可以被**真正地**断言成"对端真的收到了"，
 * 而不是"引擎说自己发出去了"。
 */
async function startWebhookReceiver(): Promise<{
  readonly server: Server;
  readonly port: number;
  readonly receipts: WebhookReceipt[];
}> {
  const receipts: WebhookReceipt[] = [];
  const server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = { __raw: raw };
      }
      receipts.push({ receivedAt: Date.now(), body });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });

  await new Promise<void>((done) => {
    server.listen(0, "127.0.0.1", done);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { server, port, receipts };
}

// ---------------------------------------------------------------- 引擎子进程

interface EngineProcess {
  readonly child: ChildProcess;
  readonly output: () => string;
  readonly exited: () => boolean;
}

/**
 * 拉起**真实的** `apps/worker-alert` 进程。
 *
 * 用 `tsx` 直接跑**源文件**（不是复刻逻辑、也不是编译产物）：
 * `AppModule` 的每个 provider 都是 `useFactory` + `inject`，
 * 不依赖 `design:paramtypes` 反射元数据——所以 esbuild（tsx）不发射
 * `emitDecoratorMetadata` 也**不影响**它装配起来。
 */
function startEngine(env: NodeJS.ProcessEnv): EngineProcess {
  const child = spawn(
    process.execPath,
    [
      join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs"),
      join(REPO_ROOT, "apps", "worker-alert", "src", "main.ts"),
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let buffer = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
  });

  return {
    child,
    output: () => buffer,
    exited: () => child.exitCode !== null || child.signalCode !== null,
  };
}

/** 数一数引擎日志里出现了多少轮「告警评估轮次完成」。 */
function countCycles(output: string): number {
  return output.split("告警评估轮次完成").length - 1;
}

// ---------------------------------------------------------------- 数据库读取

interface AlertRow {
  readonly id: string;
  readonly status: string;
  readonly metric_value: string | null;
  readonly message: string;
  readonly started_at: Date;
  readonly notify_state: Record<string, unknown>;
}

interface RuleRow {
  readonly strike_count: number;
  readonly recovery_count: number;
  readonly updated_at: Date;
  readonly expr: string | null;
}

async function readAlerts(client: Client, tenantId: string): Promise<readonly AlertRow[]> {
  const result = await client.query<AlertRow>(
    `SELECT id, status, metric_value::text AS metric_value, message, started_at, notify_state
       FROM alerts
      WHERE tenant_id = $1
      ORDER BY started_at ASC`,
    [tenantId],
  );
  return result.rows;
}

/**
 * 等通知投递结果**回写**到 `notify_state`。
 *
 * 投递在状态事务**之外**（R-34）：实例行先落库（`notify_state` 还是 `pending`），
 * 投递完成后才把渠道级结果合并回去。所以"实例出现了"不等于"通知发出去了"——
 * 直接读会读到中间态。这里等到两个渠道都进了终态（`sent` / `failed`）再断言。
 *
 * 顺带把 webhook 接收器里的那条回执也等到了：投递发生在回写**之前**，
 * 所以 `notify_state` 变成 `sent` 的那一刻，回执一定已经在接收器手里了。
 */
async function waitForNotifySettled(
  client: Client,
  tenantId: string,
  alertId: string,
): Promise<AlertRow | undefined> {
  const deadline = Date.now() + 30_000;
  let last: AlertRow | undefined;
  while (Date.now() < deadline) {
    const rows = await readAlerts(client, tenantId);
    const row = rows.find((item) => item.id === alertId);
    if (row !== undefined) {
      last = row;
      const states = Object.values(row.notify_state).map((item) => {
        const channel = item as { state?: string };
        return channel.state;
      });
      if (states.length >= 2 && states.every((state) => state === "sent" || state === "failed")) {
        return row;
      }
    }
    await sleep(500);
  }
  return last;
}

async function readRule(
  client: Client,
  tenantId: string,
  ruleId: string,
): Promise<RuleRow | undefined> {
  const result = await client.query<RuleRow>(
    `SELECT strike_count, recovery_count, updated_at, expr
       FROM alert_rules
      WHERE tenant_id = $1 AND id = $2`,
    [tenantId, ruleId],
  );
  return result.rows[0];
}

async function countAudit(client: Client, tenantId: string, action: string): Promise<number> {
  const result = await client.query<{ readonly count: string }>(
    "SELECT count(*)::text AS count FROM audit_events WHERE tenant_id = $1 AND action = $2",
    [tenantId, action],
  );
  return Number(result.rows[0]?.count ?? "0");
}

/** 审计行的结构化视图（断言 actor / resource 的**具体取值**）。 */
interface AuditRow {
  readonly action: string;
  readonly actor_id: string;
  readonly actor_type: string;
  readonly resource_type: string;
  readonly resource_id: string | null;
}

async function readAudit(
  client: Client,
  tenantId: string,
  action: string,
): Promise<readonly AuditRow[]> {
  const result = await client.query<AuditRow>(
    `SELECT action, actor_id, actor_type, resource_type, resource_id
       FROM audit_events
      WHERE tenant_id = $1 AND action = $2
      ORDER BY created_at ASC`,
    [tenantId, action],
  );
  return result.rows;
}

async function countOutbox(client: Client, tenantId: string, eventType: string): Promise<number> {
  const result = await client.query<{ readonly count: string }>(
    "SELECT count(*)::text AS count FROM event_outbox WHERE tenant_id = $1 AND event_type = $2",
    [tenantId, eventType],
  );
  return Number(result.rows[0]?.count ?? "0");
}

interface OutboxRow {
  readonly id: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly dedupe_key: string;
  readonly status: string;
  readonly payload: Record<string, unknown>;
}

async function readOutbox(
  client: Client,
  tenantId: string,
  eventType: string,
): Promise<readonly OutboxRow[]> {
  const result = await client.query<OutboxRow>(
    `SELECT id, aggregate_type, aggregate_id, dedupe_key, status, payload
       FROM event_outbox
      WHERE tenant_id = $1 AND event_type = $2`,
    [tenantId, eventType],
  );
  return result.rows;
}

// ---------------------------------------------------------------- 主流程

async function main(): Promise<number> {
  const startedAt = Date.now();
  process.stdout.write("告警引擎实栈端到端闭环自检（TC-ALERT-E2E-1 ~ TC-ALERT-E2E-17）\n");
  process.stdout.write(
    `  评估周期 ${String(ALERT_EVALUATION_INTERVAL_SEC)}s · 去抖 N=${String(ALERT_STRIKE_THRESHOLD)}\n`,
  );

  let client: Client | undefined;
  let engine: EngineProcess | undefined;
  let webhook: { readonly server: Server } | undefined;

  try {
    // ---------------------------------------------------------- 依赖
    try {
      docker(["network", "create", NETWORK]);
    } catch {
      // 网络已存在（上次跑崩了）——复用即可
    }

    note("起 PostgreSQL 16 容器并灌真实 DDL…");
    const pgPort = await startDatabase();
    note("起 Prometheus 容器（开 remote-write 接收）…");
    const promPort = await startPrometheus();
    note("起 OTel Collector 容器…");
    const otelPort = await startCollector();

    const prometheusUrl = `http://127.0.0.1:${String(promPort)}`;
    const otelUrl = `http://127.0.0.1:${String(otelPort)}`;

    client = new Client({
      host: "127.0.0.1",
      port: pgPort,
      user: "postgres",
      password: SUPER_PASSWORD,
      database: DATABASE_NAME,
    });
    await client.connect();

    note("播种夹具（租户 / 项目 / 智能体 / 部署 / 告警规则）…");
    const fixture = await seedFixture(client);

    const ruleRow = await readRule(client, fixture.tenantId, fixture.ruleId);
    check(
      "TC-ALERT-E2E-1",
      "落库表达式由平台生成器展开（窗口占位符已替换）",
      ruleRow !== undefined &&
        typeof ruleRow.expr === "string" &&
        ruleRow.expr.includes("[5m]") &&
        !ruleRow.expr.includes("[WINDOW]"),
      `expr=${String(ruleRow?.expr ?? "null")}`,
    );

    // ---------------------------------------------------------- 通知接收器
    const receiver = await startWebhookReceiver();
    webhook = receiver;

    // ---------------------------------------------------------- 引擎
    note("拉起真实的 apps/worker-alert 进程…");
    engine = startEngine({
      DATABASE_URL: `postgresql://${APP_ROLE}:${APP_PASSWORD}@127.0.0.1:${String(pgPort)}/${DATABASE_NAME}`,
      PROMETHEUS_QUERY_URL: prometheusUrl,
      ALERT_EVALUATION_INTERVAL_SEC: String(ALERT_EVALUATION_INTERVAL_SEC),
      ALERT_WEBHOOK_URL: `http://127.0.0.1:${String(receiver.port)}/hook`,
      ALERT_QUERY_TIMEOUT_MS: "5000",
      LOG_LEVEL: "info",
    });

    // 引擎起来之前先把夹具推进去——第一轮评估时指标必须**已经**越限。
    const labels: Record<string, string> = {
      tenant_id: fixture.tenantId,
      project_id: fixture.projectId,
      agent_id: fixture.agentId,
      call_kind: "sync",
    };
    const startNs = BigInt(Date.now() - FIXTURE_SAMPLE_AGE_SEC * 1000) * 1_000_000n;
    const firstNs = startNs;
    const secondNs = startNs + BigInt(FIXTURE_SAMPLE_GAP_SEC) * 1_000_000_000n;

    const firstStatus = await pushMetrics(
      otelUrl,
      [
        { name: "agent_call_total", labels, value: 100 },
        { name: "agent_errors_total", labels, value: 50 },
      ],
      firstNs,
      startNs,
    );
    const secondStatus = await pushMetrics(
      otelUrl,
      [
        { name: "agent_call_total", labels, value: 200 },
        { name: "agent_errors_total", labels, value: 100 },
      ],
      secondNs,
      startNs,
    );

    // ---------------------------------------------------------- 夹具入库
    const seriesNames = new Set<string>();
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const query = await promQuery(
        prometheusUrl,
        `{tenant_id="${fixture.tenantId}",project_id="${fixture.projectId}"}`,
      );
      for (const item of query.result) {
        const name = item.metric?.["__name__"];
        if (name !== undefined) {
          seriesNames.add(name);
        }
      }
      if (seriesNames.has("agent_call_total") && seriesNames.has("agent_errors_total")) {
        break;
      }
      await sleep(1000);
    }
    check(
      "TC-ALERT-E2E-2",
      "夹具已入库（OTLP → collector → remote write → Prometheus）",
      firstStatus === 200 &&
        secondStatus === 200 &&
        seriesNames.has("agent_call_total") &&
        seriesNames.has("agent_errors_total"),
      `推送 HTTP ${String(firstStatus)}/${String(secondStatus)}，序列名=${[...seriesNames].sort().join("、")}`,
    );

    // 规则表达式求值出来的值必须**真的**越过阈值——否则后面全是空转。
    const breachExpr = buildAlertExpr(RULE_METRIC, RULE_WINDOW_SEC)
      .replace(/\$tenant_id/g, fixture.tenantId)
      .replace(/\$project_id/g, fixture.projectId)
      .replace(/\$agent_id/g, fixture.agentId);
    let observedRate = 0;
    let breachAt: number | undefined;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const query = await promQuery(prometheusUrl, breachExpr);
      const first = query.result[0];
      const value = first?.value?.[1];
      observedRate = value === undefined ? 0 : Number(value);
      if (observedRate > RULE_THRESHOLD) {
        breachAt = Date.now();
        break;
      }
      await sleep(1000);
    }
    check(
      "TC-ALERT-E2E-3",
      "规则表达式在真实 Prometheus 上求值成功且越过阈值",
      observedRate > RULE_THRESHOLD,
      `error_rate=${observedRate.toFixed(4)}，阈值=${String(RULE_THRESHOLD)}`,
    );

    // ---------------------------------------------------------- 等实例出现
    note("等待引擎评估（真实 60s 周期）…");
    const deadline = Date.now() + ALERT_EVALUATION_INTERVAL_SEC * 1000 * 3;
    let instance: AlertRow | undefined;
    let silenceObserved = false;
    let silenceDetail = "";
    while (Date.now() < deadline) {
      if (engine.exited()) {
        break;
      }
      const alerts = await readAlerts(client, fixture.tenantId);
      const rule = await readRule(client, fixture.tenantId, fixture.ruleId);
      if (!silenceObserved && rule !== undefined && rule.strike_count >= 1 && alerts.length === 0) {
        silenceObserved = true;
        silenceDetail = `strike_count=${String(rule.strike_count)}，alerts 行数=0`;
        check("TC-ALERT-E2E-4", "去抖静默期生效：首轮命中只加计数、不建实例", true, silenceDetail);
      }
      const created = alerts[0];
      if (created !== undefined) {
        instance = created;
        break;
      }
      await sleep(2000);
    }

    if (instance === undefined) {
      check(
        "TC-ALERT-E2E-5",
        "告警实例落库（alerts 出现 firing 实例）",
        false,
        `超时未出现实例；引擎输出末尾：${engine.output().slice(-800)}`,
      );
      return finish();
    }
    if (!silenceObserved) {
      check(
        "TC-ALERT-E2E-4",
        "去抖静默期生效：首轮命中只加计数、不建实例",
        false,
        "未观测到 strike_count≥1 且 alerts 为空的中间态（轮询间隔可能错过）",
      );
    }

    const metricValue = Number(instance.metric_value ?? "0");
    check(
      "TC-ALERT-E2E-5",
      "告警实例落库（alerts 出现 firing 实例）",
      instance.status === "firing" && metricValue > RULE_THRESHOLD,
      `status=${instance.status}，metric_value=${metricValue.toFixed(4)}，message=${instance.message}`,
    );
    check(
      "TC-ALERT-E2E-6",
      "实例消息含 R-38 要求的字段（规则 / 能力 / 阈值 / 窗口 / 级别）",
      instance.message.includes("实栈闭环自检规则") &&
        instance.message.includes(RULE_METRIC) &&
        instance.message.includes("窗口") &&
        instance.message.includes("critical"),
      instance.message,
    );

    // ---------------------------------------------------------- 审计与事件
    const triggerAudits = await countAudit(client, fixture.tenantId, "alert.trigger");
    const triggerAuditRows = await readAudit(client, fixture.tenantId, "alert.trigger");
    const triggerEvents = await readOutbox(client, fixture.tenantId, "alert.triggered");
    const expectedDedupeKey = ["alert.triggered", "alert", instance.id, "firing"].join(
      ALERT_EVENT_DEDUPE_SEPARATOR,
    );
    const triggerAudit = triggerAuditRows[0];
    check(
      "TC-ALERT-E2E-7",
      "审计写入 alert.trigger（actor_type=system、resource_type=alert）",
      triggerAudits === 1 &&
        triggerAudit !== undefined &&
        triggerAudit.actor_type === "system" &&
        triggerAudit.actor_id === "system" &&
        triggerAudit.resource_type === "alert" &&
        triggerAudit.resource_id === instance.id,
      `alert.trigger 审计行数=${String(triggerAudits)}，actor=${String(triggerAudit?.actor_type ?? "null")}/${String(triggerAudit?.actor_id ?? "null")}，resource=${String(triggerAudit?.resource_type ?? "null")}:${String(triggerAudit?.resource_id ?? "null")}`,
    );
    check(
      "TC-ALERT-E2E-8",
      "事件写入 event_outbox（alert.triggered、pending、幂等键齐备）",
      triggerEvents.length === 1 &&
        triggerEvents[0]?.aggregate_type === "alert" &&
        triggerEvents[0]?.aggregate_id === instance.id &&
        triggerEvents[0]?.status === "pending" &&
        triggerEvents[0]?.dedupe_key === expectedDedupeKey,
      `事件数=${String(triggerEvents.length)}，dedupe_key=${String(triggerEvents[0]?.dedupe_key ?? "null")}`,
    );

    // ---------------------------------------------------------- 通知
    // 投递在事务之外（R-34）：实例行先落库，渠道结果后回写。
    // 必须等回写落定，否则读到的是 `pending` 的中间态。
    const settled = await waitForNotifySettled(client, fixture.tenantId, instance.id);
    if (settled !== undefined) {
      instance = settled;
    }
    const notifyState = instance.notify_state;
    const consoleState = notifyState["console"] as
      | { state?: string; attempts?: number; last_error?: string | null; sent_at?: string | null }
      | undefined;
    const webhookState = notifyState["webhook"] as
      | { state?: string; attempts?: number; last_error?: string | null; sent_at?: string | null }
      | undefined;
    check(
      "TC-ALERT-E2E-9",
      "notify_state 结构正确（console / webhook 均 sent、attempts=1）",
      consoleState?.state === "sent" &&
        consoleState.attempts === 1 &&
        consoleState.last_error === null &&
        typeof consoleState.sent_at === "string" &&
        webhookState?.state === "sent" &&
        webhookState.attempts === 1 &&
        webhookState.last_error === null &&
        typeof webhookState.sent_at === "string",
      `notify_state=${JSON.stringify(notifyState)}`,
    );

    const receipt = receiver.receipts[0];
    const payload = receipt?.body ?? {};
    const requiredFields = [
      "idempotency_key",
      "alert_id",
      "rule_id",
      "rule_name",
      "target_type",
      "target_id",
      "metric",
      "metric_value",
      "threshold",
      "window_sec",
      "severity",
      "transition",
    ];
    const missingFields = requiredFields.filter((field) => !(field in payload));
    check(
      "TC-ALERT-E2E-10",
      "webhook 通知**真的被对端收到**，且载荷含 R-38 全字段",
      receipt !== undefined && missingFields.length === 0,
      `收到 ${String(receiver.receipts.length)} 次，缺失字段=${missingFields.join("、") || "无"}`,
    );
    check(
      "TC-ALERT-E2E-11",
      "通知幂等键为 (alert_id, 状态迁移)",
      payload["idempotency_key"] === `${instance.id}:firing` &&
        payload["transition"] === "firing" &&
        payload["alert_id"] === instance.id,
      `idempotency_key=${asText(payload["idempotency_key"])}`,
    );

    // ---------------------------------------------------------- 两段时延
    const startedAtMs = instance.started_at.getTime();
    const discoveryLatency = breachAt === undefined ? Number.NaN : startedAtMs - breachAt;
    check(
      "TC-ALERT-E2E-12",
      `端到端发现时延 ≤ N × 周期（${String(DISCOVERY_LATENCY_BOUND_MS)}ms）`,
      Number.isFinite(discoveryLatency) &&
        discoveryLatency > 0 &&
        discoveryLatency <= DISCOVERY_LATENCY_BOUND_MS + 30_000,
      `实测 ${String(Math.round(discoveryLatency))}ms（指标越限 → 实例落库）`,
    );
    const pipelineLatency = receipt === undefined ? Number.NaN : receipt.receivedAt - startedAtMs;
    check(
      "TC-ALERT-E2E-13",
      "触发后链路时延 < 60s（M3-6 判据：决策 → 实例落库 + 通知发出）",
      Number.isFinite(pipelineLatency) &&
        pipelineLatency >= 0 &&
        pipelineLatency < TRIGGER_PIPELINE_LATENCY_BOUND_MS,
      `实测 ${String(Math.round(pipelineLatency))}ms（实例落库 → 通知发出）`,
    );
    note(
      `两段时延：端到端发现 ${String(Math.round(discoveryLatency))}ms · 触发后链路 ${String(Math.round(pipelineLatency))}ms`,
    );

    const ruleAfterCreate = await readRule(client, fixture.tenantId, fixture.ruleId);
    check(
      "TC-ALERT-E2E-14",
      "去抖计数在建实例时归零（决策 8）",
      ruleAfterCreate?.strike_count === 0 && ruleAfterCreate?.recovery_count === 0,
      `strike_count=${String(ruleAfterCreate?.strike_count)}，recovery_count=${String(ruleAfterCreate?.recovery_count)}`,
    );

    // ---------------------------------------------------------- R-36：不再新建
    note("等待下一轮评估（验证 R-36：条件仍满足也不新建实例）…");
    const updatedAtAfterCreate = ruleAfterCreate?.updated_at.getTime() ?? 0;
    let updatedAfterRecycle = false;
    const recycleDeadline = Date.now() + ALERT_EVALUATION_INTERVAL_SEC * 1000 * 2;
    while (Date.now() < recycleDeadline) {
      const rule = await readRule(client, fixture.tenantId, fixture.ruleId);
      if (rule !== undefined && rule.updated_at.getTime() > updatedAtAfterCreate) {
        updatedAfterRecycle = true;
        break;
      }
      await sleep(2000);
    }
    const alertsAfterRecycle = await readAlerts(client, fixture.tenantId);
    const triggerEventsAfterRecycle = await countOutbox(
      client,
      fixture.tenantId,
      "alert.triggered",
    );
    check(
      "TC-ALERT-E2E-15",
      "R-36：条件仍满足时更新既有实例，不新建第二条",
      updatedAfterRecycle &&
        alertsAfterRecycle.length === 1 &&
        alertsAfterRecycle[0]?.status === "firing" &&
        triggerEventsAfterRecycle === 1,
      `实例数=${String(alertsAfterRecycle.length)}，状态=${String(alertsAfterRecycle[0]?.status ?? "null")}，alert.triggered 事件数=${String(triggerEventsAfterRecycle)}`,
    );

    // ---------------------------------------------------------- R-46：负向
    note("停掉 Prometheus 容器，制造「指标后端不可用」…");
    const ruleBeforeFailure = await readRule(client, fixture.tenantId, fixture.ruleId);
    const updatedAtBeforeFailure = ruleBeforeFailure?.updated_at.getTime() ?? 0;
    docker(["stop", PROM_CONTAINER]);

    const failureDeadline = Date.now() + ALERT_EVALUATION_INTERVAL_SEC * 1000 * 2;
    while (Date.now() < failureDeadline && countCycles(engine.output()) < 4) {
      await sleep(2000);
    }
    const cyclesAfterFailure = countCycles(engine.output());
    const ruleAfterFailure = await readRule(client, fixture.tenantId, fixture.ruleId);
    const alertsAfterFailure = await readAlerts(client, fixture.tenantId);
    const resolveAudits = await countAudit(client, fixture.tenantId, "alert.resolve");
    const resolvedEvents = await countOutbox(client, fixture.tenantId, "alert.resolved");

    check(
      "TC-ALERT-E2E-16",
      "R-46：查询失败 ≠ 条件不满足（本轮失败、零提交）",
      cyclesAfterFailure >= 4 &&
        ruleAfterFailure?.updated_at.getTime() === updatedAtBeforeFailure &&
        ruleAfterFailure?.recovery_count === 0 &&
        alertsAfterFailure.length === 1 &&
        alertsAfterFailure[0]?.status === "firing" &&
        resolveAudits === 0 &&
        resolvedEvents === 0,
      `轮次=${String(cyclesAfterFailure)}，recovery_count=${String(ruleAfterFailure?.recovery_count)}，实例状态=${String(alertsAfterFailure[0]?.status ?? "null")}，alert.resolve 审计=${String(resolveAudits)}`,
    );
    check(
      "TC-ALERT-E2E-17",
      "引擎进程全程存活，且失败被显式隔离到规则级",
      !engine.exited() && engine.output().includes("已隔离"),
      `退出=${String(engine.child.exitCode)}，日志尾部：${engine.output().slice(-400)}`,
    );

    note(`整轮耗时 ${String(Math.round((Date.now() - startedAt) / 1000))}s`);
    return finish();
  } catch (error) {
    check(
      "TC-ALERT-E2E-ZZ",
      "自检脚本自身未抛异常（环境或装配问题）",
      false,
      error instanceof Error ? error.message : String(error),
    );
    return 1;
  } finally {
    if (engine !== undefined) {
      engine.child.kill("SIGTERM");
    }
    if (client !== undefined) {
      await client.end().catch(() => undefined);
    }
    if (webhook !== undefined) {
      await new Promise<void>((done) => {
        webhook?.server.close(() => done());
      });
    }
    removeContainer(OTEL_CONTAINER);
    removeContainer(PROM_CONTAINER);
    removeContainer(PG_CONTAINER);
    try {
      docker(["network", "rm", NETWORK]);
    } catch {
      // 清理失败不影响结论
    }
  }
}

/** 打印汇总并返回退出码。 */
function finish(): number {
  const failures = results.filter((item) => !item.ok);
  process.stdout.write("\n");
  if (failures.length > 0) {
    process.stdout.write(
      `告警引擎实栈闭环自检：${String(failures.length)} 项失败（检查 ${String(results.length)} 项）\n`,
    );
    for (const item of failures) {
      process.stdout.write(`  FAIL  ${item.id} ${item.name}\n`);
    }
    return 1;
  }
  process.stdout.write(`告警引擎实栈闭环自检：全部通过（${String(results.length)} 项）\n`);
  return 0;
}

void main().then((code) => {
  process.exitCode = code;
});
