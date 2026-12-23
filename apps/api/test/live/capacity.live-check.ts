/**
 * M1 容量基线的**可复现实测**（VERIFICATION §19 的 **L-16**）。
 *
 * ## 为什么需要它
 *
 * 里程碑 **M1-1**（注册链路端到端 p99 < 300ms）与 **M1-2**（Manifest 校验 p99 < 50ms）
 * 此前只有**指标定义**，没有任何一次**真实测量**——于是这两个数字一直停留在
 * "写在文档里的期望"，无法回答"现在到底行不行"。
 *
 * 更麻烦的是：**口径不统一**。
 *   - M1-1 的口径是"**注册链路端到端**"——含认证、路由、落库、健康探测、**签发 Agent Key**；
 *   - M1-2 的口径是"**Manifest 校验耗时**"——只是**校验器**的耗时，
 *     不含认证与网络往返。
 * 两者用同一个 HTTP 端点测是不对的：HTTP 端点上的数字里混着认证与网络，
 * 根本不是 M1-2 说的那个东西。
 *
 * 所以本脚本**分两个口径**测：
 *   ① **进程内**测校验器（M1-2 的真口径）——直接调用 `validateManifest`；
 *   ② **端到端**测注册链路（M1-1 的真口径）——走 HTTP，k6 打点。
 *
 * ## 跑什么
 *
 * 1. 起一个**真实** PostgreSQL 16 容器，灌 `docs/data/database-ddl.sql`；
 * 2. 播种一个租户（项目 / 环境 / `project_owner` 成员）；
 * 3. 起一个**本地 JWKS 服务**（RS256）并签一枚真实 JWT；
 * 4. 起一个**本地 mock 智能体**（`GET /v1/health` → 200），让注册的健康探测能过；
 * 5. 把**构建产物** `apps/api/dist/main.js` 作为子进程拉起来（VR-03：`tsx` 不发
 *    `emitDecoratorMetadata`，NestJS 的 DI 在 tsx 下会坏，所以只能用构建产物）；
 * 6. 进程内测校验器耗时（M1-2）；
 * 7. 在 Docker 里跑 k6（`capacity/k6-agentvisor.js`），三个场景**各自单独跑**
 *    （并发跑会把注册场景的时延和读场景的负载搅在一起）；
 * 8. 逐条判定，产出 `capacity/results/` 下的报告，失败即退出码非 0。
 *
 * ## 基线从哪来
 *
 * **不在脚本里写死数字**：基线表从 `docs/engineering/capacity-testing.md` §7 **解析**。
 * 这样"文档改了、脚本没改"会直接变成一条**硬失败**（解析不出就报错退出），
 * 而不是一份**悄悄过期的**判定。文档是基线的真源（工程规范 ES-05）。
 *
 * ## 用法
 *
 * ```bash
 * pnpm exec tsx apps/api/test/live/capacity.live-check.ts
 * ```
 *
 * 需要：本机 Docker 可用、`grafana/k6:latest` 与 `postgres:16-alpine` 已在本地。
 * 脚本会**自己先构建一遍工作区**（`pnpm build`），保证测的是当前源码的产物——
 * 压测量的是二进制，量一份过期二进制等于量了一个不存在的版本。
 *
 * ## 用例编号
 *
 * `CAP-LIVE-1` ~ `CAP-LIVE-11`。
 */

import "reflect-metadata";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Client } from "pg";
import { createLogger } from "@agentvisor/logger";
import { newId } from "@agentvisor/protocol";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

import { validateManifest } from "../../src/domain/registration/manifest-validator";

const logger = createLogger({ service: "capacity-live-check" });

// --------------------------------------------------------------------- 常量

const CONTAINER = "agentvisor-live-capacity";
const PG_IMAGE = "postgres:16-alpine";
const K6_IMAGE = "grafana/k6:latest";
const APP_ROLE = "visor_app";
const APP_PASSWORD = "CHANGE_ME_IN_DEPLOY";
const SUPER_PASSWORD = "capacity_live_local_only";
const DDL_PATH = resolve(process.cwd(), "docs/data/database-ddl.sql");
const BASELINE_DOC = resolve(process.cwd(), "docs/engineering/capacity-testing.md");
const REPO_ROOT = resolve(process.cwd());
const CAPACITY_DIR = resolve(REPO_ROOT, "capacity");
const RESULTS_DIR = join(CAPACITY_DIR, "results");
const API_ENTRY = resolve(REPO_ROOT, "apps/api/dist/main.js");

/** 校验器基准的采样次数（预热另计）。 */
const VALIDATOR_ITERATIONS = 2000;
const VALIDATOR_WARMUP = 200;
/** 每个 k6 场景的规模（本地档，见 capacity-testing §9.2）。 */
const REGISTER_VUS = 10;
const REGISTER_DURATION = "30s";
const MANIFEST_VUS = 10;
const MANIFEST_DURATION = "20s";
const READ_VUS = 20;
const READ_DURATION = "20s";
/** 每个场景的**最小样本量**——低于这个数，p99 没有统计意义（硬断言）。 */
const MIN_SAMPLES = 50;

// --------------------------------------------------------------------- 断言

interface CheckResult {
  readonly id: string;
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

const results: CheckResult[] = [];

function check(id: string, name: string, ok: boolean, detail: string): void {
  results.push({ id, name, ok, detail });
  logger.info(
    { check: id, name, result: ok ? "PASS" : "FAIL", detail },
    ok ? "断言通过" : "断言失败",
  );
}

// --------------------------------------------------------------------- 工具

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function docker(args: string[], input?: string): string {
  return spawnSync("docker", args, {
    input,
    encoding: "utf8",
    stdio: input === undefined ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  }).stdout;
}

/** 镜像是否已经在本地（不触发网络拉取）。 */
function imagePresent(image: string): boolean {
  const result = spawnSync("docker", ["images", "-q", image], { encoding: "utf8" });
  return result.status === 0 && result.stdout.trim().length > 0;
}

/** 找一个空闲端口（监听 0 端口后立刻关闭）。 */
async function freePort(): Promise<number> {
  return new Promise<number>((res, rej) => {
    const probe = createNetServer();
    probe.unref();
    probe.on("error", rej);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => res(port));
    });
  });
}

/** 最近秩百分位（nearest-rank）。 */
function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return Number.NaN;
  }
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))] ?? Number.NaN;
}

/**
 * 构建工作区，让 `apps/api/dist` 一定是**当前源码**的产物。
 *
 * 为什么必须自己构建：压测量的是**二进制**，不是源码。
 * 拿一份过期二进制去测，测出来的数字既不能证明现在的实现行，
 * 也不能被引用——它测的是一个不存在的版本。
 *
 * 为什么不用 mtime 判断"新不新"：`turbo` 的缓存命中会把产物**原样还原**，
 * 还原出来的文件 mtime 是**缓存里那份**的时间戳（可能比源码旧）。
 * 用 mtime 判断会得出"构建过期"的**错误结论**。
 * 而 turbo 的缓存键是**内容哈希**——命中即意味着产物内容与当前源码一致，
 * 所以"自己构建一次"是唯一可靠的做法。
 */
function buildWorkspace(): { ok: boolean; detail: string } {
  if (process.env["CAPACITY_SKIP_BUILD"] === "1") {
    return { ok: existsSync(API_ENTRY), detail: "按 CAPACITY_SKIP_BUILD=1 跳过构建" };
  }
  const result = spawnSync("pnpm", ["build"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    shell: true,
  });
  const ok = result.status === 0 && existsSync(API_ENTRY);
  return {
    ok,
    detail: `exit=${String(result.status)} stderr=${(result.stderr ?? "").slice(-400)}`,
  };
}

// --------------------------------------------------------------------- 基线

interface Baseline {
  /** 场景名（§7 表第一列）。 */
  readonly scenario: string;
  /** 目标 p99（毫秒）。 */
  readonly p99Ms: number;
  /** 目标错误率（比例；无则 undefined）。 */
  readonly errorRate: number | undefined;
}

/**
 * 从 `capacity-testing.md` §7 **解析**基线。
 *
 * 解析不出来 → 抛错（调用方变成硬失败）。这是**故意的**：
 * 脚本里写死数字会让"文档改了、脚本没改"变成一份悄悄过期的判定；
 * 而解析失败至少会让这件事**显形**。
 */
function loadBaselines(): Map<string, Baseline> {
  const doc = readFileSync(BASELINE_DOC, "utf8");
  const start = doc.indexOf("## 7");
  const end = doc.indexOf("## 8", start);
  if (start < 0 || end < 0) {
    throw new Error("capacity-testing.md 里找不到 §7 性能基线表");
  }
  const table = doc.slice(start, end);
  const baselines = new Map<string, Baseline>();
  for (const line of table.split("\n")) {
    if (!line.trim().startsWith("|")) {
      continue;
    }
    const cells = line.split("|").map((cell) => cell.trim());
    // cells: ['', 场景, 并发, p50, p95, p99, 错误率, 判定依据, '']
    if (cells.length < 9) {
      continue;
    }
    // 判定依据列里带 Markdown 强调标记（`**M1-1**`），先剥掉再比对。
    const marker = (cells[7] ?? "").replace(/[*`]/g, "").trim();
    const p99Match = /(\d+(?:\.\d+)?)\s*ms/.exec(cells[5] ?? "");
    const rateMatch = /(\d+(?:\.\d+)?)\s*%/.exec(cells[6] ?? "");
    if (marker === "M1-1") {
      if (p99Match === null) {
        throw new Error("§7 的 M1-1 行解析不出 p99");
      }
      baselines.set("M1-1", {
        scenario: cells[1] ?? "",
        p99Ms: Number(p99Match[1]),
        errorRate: rateMatch === null ? undefined : Number(rateMatch[1]) / 100,
      });
    }
    if (marker === "M1-2") {
      if (p99Match === null) {
        throw new Error("§7 的 M1-2 行解析不出 p99");
      }
      baselines.set("M1-2", {
        scenario: cells[1] ?? "",
        p99Ms: Number(p99Match[1]),
        errorRate: rateMatch === null ? undefined : Number(rateMatch[1]) / 100,
      });
    }
  }
  for (const key of ["M1-1", "M1-2"]) {
    if (!baselines.has(key)) {
      throw new Error(`§7 里找不到 ${key} 的基线行（判定依据列没写 ${key}？）`);
    }
  }
  return baselines;
}

// ------------------------------------------------------------------ postgres

function containerExists(): boolean {
  const result = spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", CONTAINER], {
    encoding: "utf8",
  });
  return result.status === 0;
}

/**
 * PostgreSQL 是否已经**最终**就绪。
 *
 * `pg_isready` **不够**：官方镜像在 initdb 阶段会起一个**临时服务器**，
 * 它只监听 unix socket、随后就被关掉。那个窗口里 `pg_isready` 会返回成功，
 * 但紧接着灌 DDL 会撞上 `the database system is shutting down`——
 * 本轮实测就是这么红的一次（L-15 门禁）。
 *
 * 判据是「**容器的 PID 1 是 postgres**」：入口脚本最终 `exec postgres`，
 * 所以最终服务器就是容器的 init 进程；init 阶段 PID 1 还是 `bash`。
 * 再加一次**真查询**（`select 1`）确认它确实能应答。
 */
function postgresReady(): boolean {
  const pid1 = spawnSync(
    "docker",
    ["exec", CONTAINER, "sh", "-c", 'test "$(cat /proc/1/comm)" = "postgres"'],
    { encoding: "utf8" },
  );
  if (pid1.status !== 0) {
    return false;
  }
  const probe = spawnSync(
    "docker",
    ["exec", CONTAINER, "pg_isready", "-U", "postgres", "-d", "agentvisor"],
    { encoding: "utf8" },
  );
  if (probe.status !== 0) {
    return false;
  }
  const query = spawnSync(
    "docker",
    ["exec", CONTAINER, "psql", "-U", "postgres", "-d", "agentvisor", "-tAc", "select 1"],
    { encoding: "utf8" },
  );
  return query.status === 0;
}

async function startDatabaseOnce(): Promise<number> {
  if (containerExists()) {
    spawnSync("docker", ["rm", "-f", CONTAINER], { encoding: "utf8" });
  }
  const run = spawnSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      CONTAINER,
      "-e",
      `POSTGRES_PASSWORD=${SUPER_PASSWORD}`,
      "-e",
      "POSTGRES_DB=agentvisor",
      "-p",
      "127.0.0.1::5432",
      PG_IMAGE,
    ],
    { encoding: "utf8" },
  );
  if (run.status !== 0) {
    throw new Error(`启动 PostgreSQL 容器失败：${run.stderr}`);
  }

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

  const mapping = docker(["port", CONTAINER, "5432/tcp"]).trim();
  const port = Number.parseInt(mapping.split(":").pop() ?? "0", 10);

  const ddl = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-d",
      "agentvisor",
      "-v",
      "ON_ERROR_STOP=1",
      "-f",
      "-",
    ],
    { input: readFileSync(DDL_PATH, "utf8"), encoding: "utf8" },
  );
  if (ddl.status !== 0) {
    throw new Error(`DDL 执行失败：${ddl.stderr}`);
  }
  return port;
}

/** 起容器（带有限重试；重试**只覆盖起容器**，不覆盖任何断言）。 */
async function startDatabase(): Promise<number> {
  const maxAttempts = 3;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await startDatabaseOnce();
    } catch (error) {
      lastError = error;
      stopDatabase();
      if (attempt < maxAttempts) {
        logger.warn({ attempt, maxAttempts }, "容器启动失败，重试");
        await sleep(2000);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("PostgreSQL 容器启动失败");
}

function stopDatabase(): void {
  spawnSync("docker", ["rm", "-f", CONTAINER], { encoding: "utf8" });
}

// -------------------------------------------------------------------- 播种

interface Seed {
  readonly tenantId: string;
  readonly projectId: string;
  readonly environmentId: string;
  readonly userId: string;
}

async function seed(superuser: Client): Promise<Seed> {
  const tenantId = newId("tenant");
  const projectId = newId("project");
  const environmentId = newId("environment");
  const userId = "usr_capacity_live";

  await superuser.query("INSERT INTO tenants (id, name) VALUES ($1, $2)", [
    tenantId,
    "容量压测租户",
  ]);
  await superuser.query(
    "INSERT INTO projects (id, tenant_id, name, owner_id) VALUES ($1, $2, $3, $4)",
    [projectId, tenantId, "容量压测项目", userId],
  );
  await superuser.query(
    "INSERT INTO environments (id, tenant_id, project_id, name, is_default) VALUES ($1, $2, $3, 'dev', true)",
    [environmentId, tenantId, projectId],
  );
  await superuser.query(
    "INSERT INTO project_members (id, tenant_id, project_id, user_id, role) VALUES ($1, $2, $3, $4, 'project_owner')",
    [newId("member"), tenantId, projectId, userId],
  );
  return { tenantId, projectId, environmentId, userId };
}

// ------------------------------------------------------------------ 本地服务

/** mock 智能体：`GET /v1/health` → 200，让注册链路的健康探测能过。 */
async function startMockAgent(): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    if ((req.url ?? "").startsWith("/v1/health")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "not_found" }));
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    port,
    close: () => new Promise<void>((res) => server.close(() => res())),
  };
}

/** 本地 JWKS 服务 + 一枚签好的 JWT。 */
async function startJwks(
  tenantId: string,
  userId: string,
): Promise<{ issuer: string; jwksUrl: string; token: string; close: () => Promise<void> }> {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  const jwk = await exportJWK(publicKey);
  jwk.kid = "capacity-live-1";
  jwk.alg = "RS256";
  jwk.use = "sig";

  const server: Server = createServer((req, res) => {
    if ((req.url ?? "").startsWith("/jwks.json")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const issuer = `http://127.0.0.1:${port}`;
  const jwksUrl = `${issuer}/jwks.json`;

  const token = await new SignJWT({ tenant_id: tenantId })
    .setProtectedHeader({ alg: "RS256", kid: "capacity-live-1" })
    .setSubject(userId)
    .setIssuer(issuer)
    .setAudience("agentvisor")
    .setIssuedAt()
    .setExpirationTime("2h")
    .sign(privateKey);

  return {
    issuer,
    jwksUrl,
    token,
    close: () => new Promise<void>((res) => server.close(() => res())),
  };
}

// ---------------------------------------------------------------- API 子进程

interface ApiProcess {
  readonly port: number;
  readonly child: ChildProcess;
  readonly output: () => string;
  stop: () => void;
}

/** 拉起构建产物 `apps/api/dist/main.js`（VR-03：不能用 tsx 起 NestJS）。 */
async function startApi(env: Record<string, string>): Promise<ApiProcess> {
  const port = await freePort();
  const child = spawn(process.execPath, [API_ENTRY], {
    env: { ...process.env, ...env, HTTP_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const chunks: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
  child.stderr?.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));

  const output = (): string => chunks.join("");
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`API 子进程已退出（code=${child.exitCode}）：\n${output().slice(-2000)}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (response.ok) {
        return { port, child, output, stop: () => child.kill() };
      }
    } catch {
      // 还没起来，继续等。
    }
    await sleep(500);
  }
  child.kill();
  throw new Error(`API 子进程在 60 秒内未就绪：\n${output().slice(-2000)}`);
}

// ------------------------------------------------------------------ Manifest

/** 造一份合法的 Manifest（与 k6 脚本同构）。 */
function buildManifest(
  agentName: string,
  projectId: string,
  baseUrl: string,
): Record<string, unknown> {
  return {
    schema_version: "1.1",
    agent: {
      name: agentName,
      display_name: "容量压测智能体",
      type: "llm_agent",
      version: "1.0.0",
      description: "容量压测用智能体。",
    },
    project: { project_id: projectId, environment: "dev" },
    runtime: {
      protocol: baseUrl.startsWith("https://") ? "https" : "http",
      contract_mode: "native",
      base_url: baseUrl,
      invoke_path: "/v1/invoke",
      health_path: "/v1/health",
      streaming: false,
      async_task: false,
      timeout_ms: 30000,
    },
    auth: {
      type: "api_key",
      header: "X-Agent-Key",
      secret_ref: `secret://project/${projectId}/capacity_agent_key`,
    },
    capabilities: [
      {
        name: "review_contract",
        description: "压测用能力。",
        input_schema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
          additionalProperties: false,
        },
        output_schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
          additionalProperties: false,
        },
        supports_stream: false,
        supports_async: false,
      },
    ],
    resources: { max_concurrency: 200, rate_limit_qps: 2000 },
    observability: { log_report: false, metrics_report: false, trace_propagation: true },
    health: { heartbeat_interval_sec: 30, offline_timeout_sec: 90 },
  };
}

// ------------------------------------------------------------------ 校验器基准
interface Latency {
  readonly count: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly avg: number;
}

function summarize(samples: readonly number[]): Latency {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length === 0 ? Number.NaN : (sorted[sorted.length - 1] ?? Number.NaN),
    avg: sorted.length === 0 ? Number.NaN : sum / sorted.length,
  };
}

/** M1-2 的真口径：**进程内**测校验器（不含认证与网络）。 */
function benchmarkValidator(manifest: Record<string, unknown>): Latency {
  for (let i = 0; i < VALIDATOR_WARMUP; i += 1) {
    validateManifest(manifest);
  }
  const samples: number[] = [];
  for (let i = 0; i < VALIDATOR_ITERATIONS; i += 1) {
    const startedAt = process.hrtime.bigint();
    const result = validateManifest(manifest);
    const elapsed = Number(process.hrtime.bigint() - startedAt) / 1e6;
    if (!result.ok) {
      throw new Error(`校验器对合法 Manifest 报错了：${JSON.stringify(result.errors)}`);
    }
    samples.push(elapsed);
  }
  return summarize(samples);
}

// -------------------------------------------------------------- argon2id 成本

/**
 * argon2id 哈希成本——**注册链路时延的主要来源**。
 *
 * 注册一次要签发一枚 Agent Key，代价是一次 argon2id 哈希
 * （参数见 `apps/api/src/infrastructure/credentials/key-material.ts`：
 * `m=64MiB, t=3, p=1`，OWASP 推荐档）。
 * 一次哈希是**纯 CPU**、约 100~150ms 量级——比注册链路里其它所有环节加起来还大。
 *
 * 所以 M1-1 的端到端 p99 到底卡在哪，光看端到端数字**猜不出来**：
 * 必须把哈希成本单独量出来，报告里才有一句能落到行动上的结论
 * （"调线程池 / 调参数 / 换验收环境"），而不是一句"超时了"。
 *
 * 为什么在**子进程**里测：`UV_THREADPOOL_SIZE` 只在进程启动时生效，
 * 同一进程里改不了；而 node-argon2 走的是 libuv 线程池，
 * 线程池大小直接决定并发哈希能不能并行。
 */
interface Argon2Cost {
  /** 单次哈希的 p50（毫秒）。 */
  readonly singleP50Ms: number;
  /** 10 次并发哈希的墙钟（毫秒）。 */
  readonly parallel10Ms: number;
  /** 生效的线程池大小（未设置时为 null = libuv 默认 4）。 */
  readonly threadpoolSize: number | null;
}

const ARGON2_BENCH_SCRIPT = `
const argon2 = require("argon2");
const OPTS = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 };
(async () => {
  const single = [];
  for (let i = 0; i < 5; i += 1) {
    const t0 = process.hrtime.bigint();
    await argon2.hash("pepper" + "ak_bench_" + i, OPTS);
    single.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  single.sort((a, b) => a - b);
  const t1 = process.hrtime.bigint();
  await Promise.all(
    Array.from({ length: 10 }, (_, i) => argon2.hash("pepper" + "ak_par_" + i, OPTS)),
  );
  const parallel10Ms = Number(process.hrtime.bigint() - t1) / 1e6;
  process.stdout.write(JSON.stringify({
    singleP50Ms: single[Math.floor(single.length / 2)],
    parallel10Ms: parallel10Ms,
    threadpoolSize: process.env.UV_THREADPOOL_SIZE === undefined ? null : Number(process.env.UV_THREADPOOL_SIZE),
  }));
})();
`;

async function measureArgon2(threadpoolSize: number | null): Promise<Argon2Cost> {
  const env = { ...process.env };
  if (threadpoolSize === null) {
    delete env["UV_THREADPOOL_SIZE"];
  } else {
    env["UV_THREADPOOL_SIZE"] = String(threadpoolSize);
  }
  const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (res) => {
      const child = spawn(process.execPath, ["-e", ARGON2_BENCH_SCRIPT], {
        cwd: resolve(REPO_ROOT, "apps/api"),
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("close", (code) => {
        res({ code, stdout, stderr });
      });
    },
  );
  if (result.code !== 0) {
    throw new Error(
      `argon2 基准子进程失败（code=${String(result.code)}）：${result.stderr.slice(-500)}`,
    );
  }
  return JSON.parse(result.stdout) as Argon2Cost;
}

// ---------------------------------------------------------------------- k6

interface K6Result {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface K6Summary {
  readonly metrics: readonly {
    readonly metric: string;
    readonly label: string;
    readonly count: number | null;
    readonly p50: number | null;
    readonly p95: number | null;
    readonly p99: number | null;
    readonly max: number | null;
    readonly avg: number | null;
    readonly rate: number | null;
  }[];
  readonly checks: readonly { name: string; passes: number; fails: number }[];
}

/**
 * 跑一个 k6 场景（**异步**）。
 *
 * 为什么必须异步：`spawnSync` 会**阻塞本进程的事件循环**，
 * 而本进程正是 mock 智能体与 JWKS 服务的宿主——
 * 一旦被阻塞，注册链路里的健康探测就**打不通**（探测超时 → `20008` → 503），
 * 于是压测采到的全是失败样本。
 *
 * 这个坑很隐蔽：报错是"健康检查失败"，看起来像业务问题，其实是压测工具把自己
 * 的依赖掐死了。所以这里用 `spawn` + 事件，不阻塞事件循环。
 */
async function runK6(env: Record<string, string>): Promise<K6Result> {
  const args = [
    "run",
    "--rm",
    "-v",
    `${CAPACITY_DIR.replace(/\\/g, "/")}:/scripts`,
    "-w",
    "/scripts",
  ];
  for (const [key, value] of Object.entries(env)) {
    args.push("-e", `${key}=${value}`);
  }
  args.push(K6_IMAGE, "run", "/scripts/k6-agentvisor.js");
  return new Promise<K6Result>((res) => {
    const child = spawn("docker", args, { cwd: CAPACITY_DIR });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => {
      res({ code: code ?? -1, stdout, stderr });
    });
    child.on("error", (error: Error) => {
      res({ code: -1, stdout, stderr: `${stderr}\n${error.message}` });
    });
  });
}

function readSummary(fileName: string): K6Summary | null {
  const path = join(RESULTS_DIR, fileName);
  if (!existsSync(path)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, "utf8")) as K6Summary;
  } catch {
    return null;
  }
}

function metricOf(summary: K6Summary, metric: string): K6Summary["metrics"][number] | undefined {
  return summary.metrics.find((item) => item.metric === metric);
}

// -------------------------------------------------------------------- 主流程

interface Measurement {
  readonly name: string;
  readonly source: string;
  readonly latency: Latency;
  readonly errorRate: number | undefined;
  readonly baselineP99Ms: number | undefined;
  readonly verdict: "PASS" | "FAIL" | "N/A";
  readonly note: string;
}

async function main(): Promise<number> {
  mkdirSync(RESULTS_DIR, { recursive: true });

  // ---- CAP-LIVE-1：前置 ----
  const dockerOk = spawnSync("docker", ["info"], { encoding: "utf8" }).status === 0;
  const pgImageOk = imagePresent(PG_IMAGE);
  const k6ImageOk = imagePresent(K6_IMAGE);
  const build = buildWorkspace();
  check(
    "CAP-LIVE-1",
    "前置：Docker 可用 / postgres:16-alpine 在本地 / grafana/k6:latest 在本地 / 构建产物是当前源码的产物",
    dockerOk && pgImageOk && k6ImageOk && build.ok,
    `docker=${dockerOk} pg=${pgImageOk} k6=${k6ImageOk} build=${build.detail}`,
  );
  if (!(dockerOk && pgImageOk && k6ImageOk && build.ok)) {
    logger.error({}, "前置不满足，容量实测无法进行");
    return 1;
  }

  // ---- 基线（解析失败 = 硬失败）----
  let baselines: Map<string, Baseline>;
  try {
    baselines = loadBaselines();
  } catch (error) {
    check(
      "CAP-LIVE-2",
      "从 capacity-testing.md §7 解析出 M1-1 / M1-2 基线",
      false,
      error instanceof Error ? error.message : String(error),
    );
    return 1;
  }
  const baseline11 = baselines.get("M1-1");
  const baseline12 = baselines.get("M1-2");
  check(
    "CAP-LIVE-2",
    "从 capacity-testing.md §7 解析出 M1-1 / M1-2 基线",
    baseline11 !== undefined && baseline12 !== undefined,
    `M1-1=${JSON.stringify(baseline11)} M1-2=${JSON.stringify(baseline12)}`,
  );

  let pgPort = 0;
  let superuser: Client | null = null;
  let mockAgent: { port: number; close: () => Promise<void> } | null = null;
  let jwks: { issuer: string; jwksUrl: string; token: string; close: () => Promise<void> } | null =
    null;
  let api: ApiProcess | null = null;
  let keyDir: string | null = null;
  const measurements: Measurement[] = [];

  try {
    // ---- 起数据库 ----
    pgPort = await startDatabase();
    const superUrl = `postgres://postgres:${SUPER_PASSWORD}@127.0.0.1:${pgPort}/agentvisor`;
    superuser = new Client({ connectionString: superUrl });
    await superuser.connect();
    const seedData = await seed(superuser);
    logger.info({ projectId: seedData.projectId }, "播种完成");

    const memberRow = await superuser.query(
      "SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2",
      [seedData.projectId, seedData.userId],
    );
    check(
      "CAP-LIVE-3",
      "播种链完整：租户 / 项目 / 环境 dev / project_owner 成员",
      memberRow.rows.length === 1 && memberRow.rows[0]?.role === "project_owner",
      `members=${JSON.stringify(memberRow.rows)}`,
    );

    // ---- 本地 JWKS + mock 智能体 ----
    jwks = await startJwks(seedData.tenantId, seedData.userId);
    mockAgent = await startMockAgent();
    const agentBaseUrl = `http://127.0.0.1:${mockAgent.port}`;

    // ---- 拉起 API ----
    keyDir = mkdtempSync(join(tmpdir(), "agentvisor-capacity-kek-"));
    const masterKeyFile = join(keyDir, "master.key");
    writeFileSync(masterKeyFile, "b".repeat(64), "utf8");

    api = await startApi({
      NODE_ENV: "development",
      LOG_LEVEL: "warn",
      DATABASE_URL: `postgres://${APP_ROLE}:${APP_PASSWORD}@127.0.0.1:${pgPort}/agentvisor`,
      DATABASE_SSL: "disable",
      KMS_PROVIDER: "local",
      KMS_LOCAL_MASTER_KEY_FILE: masterKeyFile,
      AUTH_OIDC_ISSUER: jwks.issuer,
      AUTH_OIDC_AUDIENCE: "agentvisor",
      AUTH_OIDC_JWKS_URL: jwks.jwksUrl,
      AUTH_AGENT_KEY_PEPPER: "capacity_live_pepper_at_least_32_bytes_long",
      AUTH_AGENT_KEY_PREFIX: "ak_cap",
      AUTH_OUTBOUND_KEY_PREFIX: "sk_cap",
      AUTH_AGENT_KEY_TTL_SEC: "3600",
      // S3（对象存储）配置：**M2 运行期切片把 `S3TaskResultStore` 挂进了 DI 图**，
      // 缺这三个变量 API 进程**起不来**（`resolveS3Config` 在构造期就抛）。
      // 本脚本的三个场景（注册 / 校验 / 目录读）**都不会触发结果外置**
      // （外置阈值 256KB，C-56），所以这里给一份**不会真的被调用**的占位配置即可——
      // 真对象存储的验证在 `runtime.live-check.ts`（L-18）与 `s3-result.live-check.ts` 里做。
      S3_ENDPOINT: "http://127.0.0.1:9000",
      S3_ACCESS_KEY_ID: "capacity-live",
      S3_SECRET_ACCESS_KEY: "capacity-live-secret",
      S3_BUCKET: "agentvisor-capacity-results",
    });
    const healthz = await fetch(`http://127.0.0.1:${api.port}/healthz`);
    check(
      "CAP-LIVE-4",
      "API 子进程（构建产物）启动且 /healthz 返回 200",
      healthz.status === 200,
      `status=${healthz.status}`,
    );

    // ---- 认证与授权链路 ----
    const registerUrl = `http://127.0.0.1:${api.port}/v1/projects/${seedData.projectId}/agents/register`;
    const manifestForProbe = buildManifest(
      `cap-probe-${Date.now()}`,
      seedData.projectId,
      agentBaseUrl,
    );
    const unauth = await fetch(registerUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: manifestForProbe, dry_run: true }),
    });
    const unauthBody = (await unauth.json().catch(() => null)) as { code?: number } | null;
    const authed = await fetch(registerUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${jwks.token}`,
      },
      body: JSON.stringify({ manifest: manifestForProbe, dry_run: true }),
    });
    const authedBody = (await authed.json().catch(() => null)) as {
      code?: number;
      data?: { valid?: boolean };
    } | null;
    check(
      "CAP-LIVE-5",
      "认证链路：无 token → 401/40002；带 JWT → 200 且 dry_run 校验通过",
      unauth.status === 401 &&
        unauthBody?.code === 40002 &&
        authed.status === 200 &&
        authedBody?.data?.valid === true,
      `unauth=${unauth.status}/${String(unauthBody?.code)} authed=${authed.status}/${String(authedBody?.code)} valid=${String(authedBody?.data?.valid)}`,
    );

    // ---- 真实注册一次（证明注册链路整体可用）----
    const registerManifest = buildManifest(
      `cap-reg-${Date.now()}`,
      seedData.projectId,
      agentBaseUrl,
    );
    const registered = await fetch(registerUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${jwks.token}`,
        "idempotency-key": `cap-live-${Date.now()}`,
      },
      body: JSON.stringify({ manifest: registerManifest }),
    });
    const registeredBody = (await registered.json().catch(() => null)) as {
      code?: number;
      data?: {
        agent_id?: string;
        version_id?: string;
        deployment_id?: string;
        credential?: { key?: string };
      };
    } | null;
    check(
      "CAP-LIVE-6",
      "真实注册一次 → 201，agent_id / version_id / deployment_id 非空，响应含一次性明文凭证",
      registered.status === 201 &&
        registeredBody?.code === 0 &&
        typeof registeredBody?.data?.agent_id === "string" &&
        typeof registeredBody?.data?.version_id === "string" &&
        typeof registeredBody?.data?.deployment_id === "string" &&
        typeof registeredBody?.data?.credential?.key === "string",
      `status=${registered.status} code=${String(registeredBody?.code)} agent=${String(registeredBody?.data?.agent_id)}`,
    );

    // ---- 目录读端点直连诊断 ----
    //
    // 为什么要有这一步：k6 的 `http_req_failed` 只告诉你"有一半请求失败了"，
    // 不告诉你是**哪个端点**失败。压测报告里"50% 失败"是不可行动的结论——
    // 必须先把它落到"列表挂了"还是"详情挂了"，再谈修不修。
    // 所以这里在跑 k6 **之前**先直连一次，把状态码与响应体原样打出来。
    const listUrl = `http://127.0.0.1:${api.port}/v1/projects/${seedData.projectId}/agents?page=1&page_size=20`;
    const listResponse = await fetch(listUrl, {
      headers: { authorization: `Bearer ${jwks.token}` },
    });
    const listText = await listResponse.text();
    const detailUrl = `http://127.0.0.1:${api.port}/v1/projects/${seedData.projectId}/agents/${String(registeredBody?.data?.agent_id ?? "")}`;
    const detailResponse = await fetch(detailUrl, {
      headers: { authorization: `Bearer ${jwks.token}` },
    });
    const detailText = await detailResponse.text();
    const listEnvelope = safeEnvelopeCode(listText);
    const detailEnvelope = safeEnvelopeCode(detailText);
    check(
      "CAP-LIVE-11",
      "目录读端点直连：列表与详情都返回 200 且包络 code=0",
      listResponse.status === 200 &&
        listEnvelope === 0 &&
        detailResponse.status === 200 &&
        detailEnvelope === 0,
      `list=${listResponse.status}/code=${String(listEnvelope)} body=${listText.slice(0, 240)} | detail=${detailResponse.status}/code=${String(detailEnvelope)} body=${detailText.slice(0, 240)}`,
    );

    // ---- M1-2：进程内校验器基准 ----
    const validatorLatency = benchmarkValidator(
      buildManifest("cap-validator-bench", seedData.projectId, agentBaseUrl),
    );
    const baseline12p99 = baseline12?.p99Ms ?? Number.NaN;
    measurements.push({
      name: "Manifest 校验（进程内，M1-2 真口径）",
      source: "进程内 validateManifest",
      latency: validatorLatency,
      errorRate: 0,
      baselineP99Ms: baseline12?.p99Ms,
      verdict: validatorLatency.p99 < baseline12p99 ? "PASS" : "FAIL",
      note: `基线 §7 M1-2：p99 < ${baseline12p99}ms（里程碑口径：校验器耗时）`,
    });
    check(
      "CAP-LIVE-7",
      "M1-2：校验器进程内 p99 达标（§7 基线，硬断言）",
      validatorLatency.p99 < baseline12p99,
      `p99=${validatorLatency.p99.toFixed(3)}ms 基线=${baseline12p99}ms count=${validatorLatency.count}`,
    );

    // ---- k6：三个场景各自单独跑 ----
    const k6Base = {
      K6_BASE_URL: `http://host.docker.internal:${api.port}`,
      K6_PROJECT_ID: seedData.projectId,
      K6_TOKEN: jwks.token,
      K6_ENVIRONMENT: "dev",
      K6_AGENT_BASE_URL: agentBaseUrl,
      // k6 默认的 Trend 统计只有 `p(90)` / `p(95)`——**没有 p99**。
      // 而 M1-1 / M1-2 的基线判定口径就是 p99，所以必须显式点名，
      // 否则 report 里的 p99 永远是 null（第一轮实测就踩了这个坑）。
      K6_SUMMARY_TREND_STATS: "p(50),p(95),p(99),min,avg,max",
    };
    const scenarios = [
      {
        key: "m1_register",
        file: "summary-register.json",
        env: {
          ...k6Base,
          K6_SCENARIO: "m1_register",
          K6_REGISTER_VUS: String(REGISTER_VUS),
          K6_REGISTER_DURATION: REGISTER_DURATION,
          K6_SUMMARY_PATH: "results/summary-register.json",
        },
      },
      {
        key: "m1_manifest",
        file: "summary-manifest.json",
        env: {
          ...k6Base,
          K6_SCENARIO: "m1_manifest",
          K6_MANIFEST_VUS: String(MANIFEST_VUS),
          K6_MANIFEST_DURATION: MANIFEST_DURATION,
          K6_SUMMARY_PATH: "results/summary-manifest.json",
        },
      },
      {
        key: "m1_read",
        file: "summary-read.json",
        env: {
          ...k6Base,
          K6_SCENARIO: "m1_read",
          K6_READ_VUS: String(READ_VUS),
          K6_READ_DURATION: READ_DURATION,
          K6_SUMMARY_PATH: "results/summary-read.json",
        },
      },
    ];

    const summaries = new Map<string, K6Summary>();
    const k6Logs = new Map<string, string>();
    let k6Failures = 0;
    for (const scenario of scenarios) {
      const result = await runK6(scenario.env);
      const summary = readSummary(scenario.file);
      logger.info(
        { scenario: scenario.key, exitCode: result.code, hasSummary: summary !== null },
        "k6 场景执行完毕",
      );
      k6Logs.set(scenario.key, `${result.stdout}\n${result.stderr}`.slice(-4000));
      if (summary === null) {
        k6Failures += 1;
        logger.error(
          { scenario: scenario.key, stderr: result.stderr.slice(-1500) },
          "k6 未产出 summary.json",
        );
        continue;
      }
      const sampled = summary.metrics.some((item) => (item.count ?? 0) > 0);
      if (!sampled) {
        // 脚本在 setup 阶段就炸了的话，summary 里一条样本都没有——
        // 这时**必须**把 k6 的原始输出打出来，否则"零样本"是个没有线索的谜。
        logger.error({ scenario: scenario.key, k6: k6Logs.get(scenario.key) }, "k6 没采到任何样本");
      }
      summaries.set(scenario.key, summary);
      if (result.code !== 0) {
        // k6 的 threshold 没过 → 退出码非 0。这是**测量结论**，不是脚本崩溃。
        k6Failures += 1;
      }
    }

    // ---- 判定 k6 结果 ----
    const registerSummary = summaries.get("m1_register");
    const manifestSummary = summaries.get("m1_manifest");
    const readSummaryValue = summaries.get("m1_read");

    const registerMetric = registerSummary
      ? metricOf(registerSummary, "visor_register_duration")
      : undefined;
    const registerErrorMetric = registerSummary
      ? metricOf(registerSummary, "visor_register_errors")
      : undefined;
    const manifestMetric = manifestSummary
      ? metricOf(manifestSummary, "visor_manifest_duration")
      : undefined;
    const manifestErrorMetric = manifestSummary
      ? metricOf(manifestSummary, "visor_manifest_errors")
      : undefined;
    const listMetric = readSummaryValue
      ? metricOf(readSummaryValue, "visor_read_list_duration")
      : undefined;
    const detailMetric = readSummaryValue
      ? metricOf(readSummaryValue, "visor_read_detail_duration")
      : undefined;
    const readErrorMetric = readSummaryValue
      ? metricOf(readSummaryValue, "visor_read_errors")
      : undefined;
    const readListErrorCount = readSummaryValue
      ? (metricOf(readSummaryValue, "visor_read_list_errors")?.count ?? 0)
      : 0;
    const readDetailErrorCount = readSummaryValue
      ? (metricOf(readSummaryValue, "visor_read_detail_errors")?.count ?? 0)
      : 0;

    const toLatency = (metric: K6Summary["metrics"][number] | undefined): Latency => ({
      count: metric?.count ?? 0,
      p50: metric?.p50 ?? Number.NaN,
      p95: metric?.p95 ?? Number.NaN,
      p99: metric?.p99 ?? Number.NaN,
      max: metric?.max ?? Number.NaN,
      avg: metric?.avg ?? Number.NaN,
    });

    check(
      "CAP-LIVE-8",
      "k6 三个场景都产出了 summary.json，且样本量达标（≥50）",
      registerSummary !== undefined &&
        manifestSummary !== undefined &&
        readSummaryValue !== undefined &&
        (registerMetric?.count ?? 0) >= MIN_SAMPLES &&
        (manifestMetric?.count ?? 0) >= MIN_SAMPLES &&
        (listMetric?.count ?? 0) >= MIN_SAMPLES &&
        (detailMetric?.count ?? 0) >= MIN_SAMPLES,
      `register=${registerMetric?.count} manifest=${manifestMetric?.count} list=${listMetric?.count} detail=${detailMetric?.count}`,
    );

    const registerErrorRate = registerErrorMetric?.rate ?? Number.NaN;
    const manifestErrorRate = manifestErrorMetric?.rate ?? Number.NaN;
    const readErrorRate = readErrorMetric?.rate ?? Number.NaN;
    check(
      "CAP-LIVE-9",
      "三个场景的错误率都 < 0.1%（平台错误占比基线）",
      registerErrorRate < 0.001 && manifestErrorRate < 0.001 && readErrorRate < 0.001,
      `register=${registerErrorRate} manifest=${manifestErrorRate} read=${readErrorRate}`,
    );

    // ---- 判定项（记录，不阻塞：§7 基线的验收环境是预发，本地档是"脚本自检"）----
    const baseline11p99 = baseline11?.p99Ms ?? Number.NaN;
    const registerLatency = toLatency(registerMetric);

    // argon2id 成本：用来解释 M1-1 的时延构成。
    const argon2Default = await measureArgon2(null);
    const argon2Wide = await measureArgon2(16);
    measurements.push({
      name: "Agent Key 哈希（argon2id，注册链路的 CPU 主项）",
      source: "进程内 argon2.hash（m=64MiB,t=3,p=1）",
      latency: {
        count: 5,
        p50: argon2Default.singleP50Ms,
        p95: Number.NaN,
        p99: Number.NaN,
        max: Number.NaN,
        avg: argon2Default.singleP50Ms,
      },
      errorRate: 0,
      baselineP99Ms: undefined,
      verdict: "N/A",
      note:
        `单次哈希 p50 ≈ ${argon2Default.singleP50Ms.toFixed(1)}ms；` +
        `10 并发：默认线程池 ${argon2Default.parallel10Ms.toFixed(0)}ms → ` +
        `UV_THREADPOOL_SIZE=16 时 ${argon2Wide.parallel10Ms.toFixed(0)}ms` +
        "（注册一次要签发一枚 Agent Key，这一步的 CPU 成本高于其余环节之和）",
    });

    measurements.push({
      name: "注册链路端到端（M1-1）",
      source: "k6 / m1_register",
      latency: registerLatency,
      errorRate: registerErrorRate,
      baselineP99Ms: baseline11?.p99Ms,
      verdict: registerLatency.p99 < baseline11p99 ? "PASS" : "FAIL",
      note:
        `基线 §7 M1-1：p99 < ${baseline11p99}ms（验收环境=预发，本地档只作脚本自检）；` +
        `本地档时延主因是 argon2id 哈希（单次 ≈ ${argon2Default.singleP50Ms.toFixed(0)}ms，` +
        `10 并发 ≈ ${argon2Default.parallel10Ms.toFixed(0)}ms），把线程池开到 16 后 10 并发 ≈ ${argon2Wide.parallel10Ms.toFixed(0)}ms` +
        `——平台自身的校验（${validatorLatency.p99.toFixed(3)}ms）与落库不是瓶颈`,
    });

    const manifestLatency = toLatency(manifestMetric);
    measurements.push({
      name: "Manifest 校验（端到端口径）",
      source: "k6 / m1_manifest",
      latency: manifestLatency,
      errorRate: manifestErrorRate,
      baselineP99Ms: undefined,
      verdict: "N/A",
      note: "端到端数字含认证与网络往返，**不是** M1-2 的口径；M1-2 看进程内那一行",
    });

    const listLatency = toLatency(listMetric);
    const detailLatency = toLatency(detailMetric);
    measurements.push({
      name: "智能体目录读（列表）",
      source: "k6 / m1_read",
      latency: listLatency,
      errorRate: readErrorRate,
      baselineP99Ms: undefined,
      verdict: "N/A",
      note: "§7 基线表暂无「智能体目录读」行——本轮是**首次实测**，用于回填建议值",
    });
    measurements.push({
      name: "智能体目录读（详情）",
      source: "k6 / m1_read",
      latency: detailLatency,
      errorRate: readErrorRate,
      baselineP99Ms: undefined,
      verdict: "N/A",
      note: "同上",
    });

    // ---- CAP-LIVE-10：报告落盘 ----
    const report = {
      generated_at: new Date().toISOString(),
      environment: {
        tier: "local",
        acceptance_env: "staging",
        node: process.version,
        platform: process.platform,
        cpu_count: cpus().length,
      },
      baselines: {
        "M1-1": baseline11,
        "M1-2": baseline12,
      },
      measurements,
      cases: results,
      k6_exit_failures: k6Failures,
      // 目录读失败**按端点**拆开：只报"目录读 50% 失败"是不可行动的结论。
      diagnostics: {
        read_list_failures: readListErrorCount,
        read_detail_failures: readDetailErrorCount,
      },
      // 诊断尾巴：API 子进程的日志 + 每个 k6 场景的 stdout 尾段。
      // "压测失败"本身不是结论，**失败现场**才是——所以它们必须进报告。
      api_log_tail: api.output().slice(-3000),
      k6_log_tails: Object.fromEntries(k6Logs),
    };
    writeFileSync(join(RESULTS_DIR, "verdict.json"), JSON.stringify(report, null, 2), "utf8");
    writeFileSync(join(RESULTS_DIR, "report.md"), renderReport(report), "utf8");

    check(
      "CAP-LIVE-10",
      "报告落盘：capacity/results/verdict.json 与 report.md",
      existsSync(join(RESULTS_DIR, "verdict.json")) && existsSync(join(RESULTS_DIR, "report.md")),
      `results=${RESULTS_DIR}`,
    );
    // CAP-LIVE-10 自己也是一条用例——报告必须**包含它自己**，
    // 所以在断言之后把报告再写一遍（用例集才是最终结论）。
    report.cases = results.slice();
    writeFileSync(join(RESULTS_DIR, "verdict.json"), JSON.stringify(report, null, 2), "utf8");
    writeFileSync(join(RESULTS_DIR, "report.md"), renderReport(report), "utf8");
  } finally {
    api?.stop();
    await jwks?.close();
    await mockAgent?.close();
    await superuser?.end();
    stopDatabase();
    if (keyDir !== null) {
      rmSync(keyDir, { recursive: true, force: true });
    }
  }

  const failed = results.filter((r) => !r.ok);
  logger.info(
    {
      total: results.length,
      failed: failed.length,
      cases: results.map((r) => `${r.id}:${r.ok ? "PASS" : "FAIL"}`),
    },
    "容量实测结论",
  );
  console.log(renderReport(JSON.parse(readFileSync(join(RESULTS_DIR, "verdict.json"), "utf8"))));
  return failed.length === 0 ? 0 : 1;
}

/** 人读的报告。 */
function renderReport(report: {
  generated_at: string;
  environment: Record<string, unknown>;
  baselines: Record<string, Baseline | undefined>;
  measurements: readonly Measurement[];
  cases: readonly CheckResult[];
  diagnostics?: { read_list_failures: number; read_detail_failures: number };
  api_log_tail?: string;
  k6_log_tails?: Record<string, string>;
}): string {
  const lines: string[] = [];
  lines.push("# M1 容量基线实测报告");
  lines.push("");
  lines.push(`- 生成时间：${report.generated_at}`);
  lines.push(
    `- 执行档位：**${String(report.environment["tier"])}**（验收环境：${String(report.environment["acceptance_env"])}）`,
  );
  lines.push(
    `- 运行环境：Node ${String(report.environment["node"])} / ${String(report.environment["platform"])} / ${String(report.environment["cpu_count"])} 核`,
  );
  lines.push("");
  lines.push("## 判定项");
  lines.push("");
  lines.push("| 指标 | 口径来源 | 样本 | p50 | p95 | p99 | 错误率 | 基线 p99 | 判定 |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const item of report.measurements) {
    lines.push(
      `| ${item.name} | ${item.source} | ${item.latency.count} | ${fmt(item.latency.p50)} | ${fmt(item.latency.p95)} | ${fmt(item.latency.p99)} | ${item.errorRate === undefined ? "—" : item.errorRate.toFixed(4)} | ${item.baselineP99Ms === undefined ? "—" : `${item.baselineP99Ms} ms`} | **${item.verdict}** |`,
    );
  }
  lines.push("");
  for (const item of report.measurements) {
    lines.push(`- ${item.name}：${item.note}`);
  }
  if (report.diagnostics !== undefined) {
    lines.push("");
    lines.push(
      `- 目录读失败按端点拆分：列表 **${report.diagnostics.read_list_failures}** 次 / 详情 **${report.diagnostics.read_detail_failures}** 次`,
    );
  }
  lines.push("");
  lines.push("## 用例");
  lines.push("");
  lines.push("| 编号 | 用例 | 结论 | 明细 |");
  lines.push("| --- | --- | --- | --- |");
  for (const item of report.cases) {
    lines.push(
      `| ${item.id} | ${item.name} | ${item.ok ? "PASS" : "FAIL"} | ${item.detail.replace(/\|/g, "\\|")} |`,
    );
  }
  if (report.api_log_tail !== undefined && report.api_log_tail.trim().length > 0) {
    lines.push("");
    lines.push("## 失败现场：API 子进程日志（尾部）");
    lines.push("");
    lines.push("```");
    lines.push(report.api_log_tail.trim());
    lines.push("```");
  }
  for (const [scenario, tail] of Object.entries(report.k6_log_tails ?? {})) {
    if (tail.trim().length === 0) {
      continue;
    }
    lines.push("");
    lines.push(`## 失败现场：k6 \`${scenario}\` 输出（尾部）`);
    lines.push("");
    lines.push("```");
    lines.push(tail.trim());
    lines.push("```");
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

function fmt(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : "—";
}

/** 尽力从一段响应体里取出包络 `code`（非 JSON 时返回 undefined，不抛）。 */
function safeEnvelopeCode(text: string): number | undefined {
  try {
    const parsed = JSON.parse(text) as { code?: number } | null;
    return parsed === null ? undefined : parsed.code;
  } catch {
    return undefined;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, "容量实测失败");
    stopDatabase();
    process.exitCode = 1;
  });
