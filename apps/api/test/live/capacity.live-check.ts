/**
 * M1 容量基线与 **M5 稳态劣化**的**可复现实测**（VERIFICATION §19 的 **L-16**）。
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
 * ## 为什么还要跑稳态两段式（M5-3 / RL-06）
 *
 * M5-3 的硬指标是"**稳态下 p99 相对基线劣化不超过 20%**"——它是**相对**指标，
 * 必须先有一份基线才有意义（capacity-testing §6.5）。本脚本因此在 M1 三场景之外
 * 再跑一段 `K6_SCENARIO=steady_pair`：**对照段**（低到达率）与**负载段**（高到达率）
 * 同机同时段、同一批租户、同一份脚本，两段各自记进独立的 Trend，
 * 由脚本的 `handleSummary` 算出 `steady_degradation`，再由本脚本断言。
 *
 * 三条不能省的细节：
 *   ① **多租户**：单租户压测**测不出 M5-1（租户隔离）**——隔离路径根本没被走到。
 *      数据集按 §9.2 本地档播种：**3 租户 / 15 智能体**，每个租户持有**自己的令牌**（CP-12）。
 *   ② **限流要放开**（§6.3 CT-P-01）：项目级 100 次 / 60 秒窗口的默认限流会在
 *      负载段把请求打成 `10006`，测出来的是限流器而不是平台。
 *   ③ **要真 Redis**：调用链路的速率计数走 Redis，Redis 不可用时计数抛错、
 *      每次调用都失败——这不是没有 Redis 也能跑的降级路径。
 *
 * ## 跑什么
 *
 * 1. 起一个**真实** PostgreSQL 16 容器，灌 `docs/data/database-ddl.sql`；
 * 2. 起一个**真实** Redis 7 容器（调用链路的速率计数依赖它）；
 * 3. 播种**多租户**（每个租户：项目 / 环境 `dev` / `project_owner` 成员）；
 * 4. 起一个**本地 JWKS 服务**（RS256），**按租户**签真实 JWT；
 * 5. 起一个**本地 mock 智能体**（`GET /v1/health` → 200、`POST /v1/invoke` → 6 字段包络）；
 * 6. 把**构建产物** `apps/api/dist/main.js` 作为子进程拉起来（VR-03：`tsx` 不发
 *    `emitDecoratorMetadata`，NestJS 的 DI 在 tsx 下会坏，所以只能用构建产物）；
 * 7. **真实注册**每个租户下的智能体，并为其签发**出向凭证**（否则调用链路报 `20003`）；
 * 8. 进程内测校验器耗时（M1-2）；
 * 9. 在 Docker 里跑 k6（`capacity/k6-agentvisor.js`）：M1 三场景**各自单独跑**
 *    （并发跑会把注册场景的时延和读场景的负载搅在一起），再跑**稳态两段式**；
 * 10. 逐条判定，产出 `capacity/results/` 下的报告，失败即退出码非 0。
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
 * 需要：本机 Docker 可用，且 `grafana/k6:latest` / `postgres:16-alpine` / `redis:7-alpine`
 * **已在本地**。脚本会**自己先构建一遍工作区**（`pnpm build`），保证测的是当前源码的产物——
 * 压测量的是二进制，量一份过期二进制等于量了一个不存在的版本。
 *
 * ## 用例编号
 *
 * `CAP-LIVE-1` ~ `CAP-LIVE-17`。
 */

import "reflect-metadata";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { cpus, freemem, tmpdir, totalmem } from "node:os";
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
const REDIS_CONTAINER = "agentvisor-live-capacity-redis";
const REDIS_IMAGE = "redis:7-alpine";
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

/**
 * 多租户数据集规模（§9.2 本地档：3 租户 / 15 智能体 / 1 能力）。
 *
 * 租户数取 3 是**故意的**：脚本按 `__ITER % 租户数` 轮转，
 * 租户数 ≥ 2 才能覆盖到轮转路径，取 3 则同时覆盖"整除"与"不整除"两种情形。
 */
const TENANT_COUNT = 3;
const AGENTS_PER_TENANT = 5;

/**
 * 稳态两段式的规模（§9.2 本地档 + §6.5 劣化口径）。
 *
 * **负载段速率必须高于对照段**：两段速率相同时，劣化百分比量的是**噪声**
 * （同一速率跑两遍，第二遍通常不比第一遍慢），RL-06 的判定会变成**假绿**。
 * 本地档取 5/s → 25/s（5 倍台阶）：足以让劣化口径真正被检验，
 * 又不至于把笔记本压垮（验收级的 500/s 在预发档，见 §9.2）。
 *
 * 这几个值可以用环境变量覆盖（**诊断旋钮**，不是验收口径）：
 * `CAPACITY_STEADY_BASELINE_RATE` / `CAPACITY_STEADY_BASELINE_DURATION` /
 * `CAPACITY_STEADY_LOAD_RATE` / `CAPACITY_STEADY_LOAD_DURATION` /
 * `CAPACITY_STEADY_LOAD_START`。
 * 缩短时长是为了**快速迭代**（例如只调一条断言时不必等满 5 分钟），
 * 但样本量必须仍 ≥ `MIN_SAMPLES`，否则 CAP-LIVE-14 会判失败。
 */
const STEADY_BASELINE_RATE = Number(process.env["CAPACITY_STEADY_BASELINE_RATE"] ?? "5");
const STEADY_BASELINE_DURATION = process.env["CAPACITY_STEADY_BASELINE_DURATION"] ?? "2m";
const STEADY_LOAD_RATE = Number(process.env["CAPACITY_STEADY_LOAD_RATE"] ?? "25");
const STEADY_LOAD_DURATION = process.env["CAPACITY_STEADY_LOAD_DURATION"] ?? "3m";
/** 负载段在对照段**结束之后**才开始（k6 的 `startTime`）。 */
const STEADY_LOAD_START = process.env["CAPACITY_STEADY_LOAD_START"] ?? "2m";
/** 稳态两段式的 k6 产物文件名（落在 `capacity/results/` 下）。 */
const STEADY_SUMMARY_FILE = "summary-steady.json";
/** 多租户数据集文件（写在 `capacity/results/` 下，容器内挂到 `/scripts/results/`）。 */
const TENANTS_FILE = "tenants.json";

/**
 * 压测期间放开的限流上限（§6.3 CT-P-01）。
 *
 * 默认的项目级限流是 100 次 / 60 秒窗口——本地档的 25/s 在 3 个租户上
 * 折合每个项目约 8.3 次/秒，也就是每分钟 500 次，**必然**被 `10006` 顶回来。
 * 测出来的那就变成"限流器的节流曲线"，而不是平台的时延曲线。
 */
const RATE_LIMIT_PROJECT_QPS = "100000";
const RATE_LIMIT_AGENT_QPS = "100000";

// --------------------------------------------------------------------- 断言

/**
 * 断言的**三态**。
 *
 * 为什么不是布尔值：布尔值只有"通过 / 不通过"两种，
 * 但有一类断言在本地档是**判不出来**的——
 * 压测**主机**本身没有余量时（内存吃紧、CPU 被占满），
 * 测出来的时延反映的是**主机**的状态而不是**平台**的状态，
 * 这时候把结果写成 FAIL 是冤枉平台，写成 PASS 是自欺欺人。
 *
 * | 状态  | 含义                                   | 计入失败数 |
 * | ----- | -------------------------------------- | ---------- |
 * | PASS  | 断言成立                               | 否         |
 * | FAIL  | 断言不成立                             | **是**     |
 * | SKIP  | **前提不成立**，判不出来，结论不作数   | 否（但必须在报告里显眼） |
 *
 * SKIP 只允许由**显式的前置条件**（CAP-LIVE-0 主机余量）触发，
 * 不允许由"跑不动"之类的原因触发。
 */
type CheckStatus = "PASS" | "FAIL" | "SKIP";

interface CheckResult {
  readonly id: string;
  readonly name: string;
  readonly status: CheckStatus;
  readonly detail: string;
}

const results: CheckResult[] = [];

function check(id: string, name: string, ok: boolean, detail: string): void {
  pushResult(id, name, ok ? "PASS" : "FAIL", detail);
}

/**
 * 记一条**不判**的断言（前提不成立）。
 *
 * 它和 FAIL 的区别不是"宽松"，而是**结论不同**：
 * FAIL 说"平台不达标"，SKIP 说"这一轮测不出平台的结论"。
 */
function skip(id: string, name: string, detail: string): void {
  pushResult(id, name, "SKIP", detail);
}

function pushResult(id: string, name: string, status: CheckStatus, detail: string): void {
  results.push({ id, name, status, detail });
  logger.info(
    { check: id, name, result: status, detail },
    status === "PASS" ? "断言通过" : status === "SKIP" ? "断言跳过（前提不成立）" : "断言失败",
  );
}

// --------------------------------------------------------------------- 工具

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 压测**主机**的余量（本地档的前置条件，见 CAP-LIVE-19）。
 *
 * 为什么必须量：本地档跑在开发机上，机器上同时开着 IDE、浏览器、其它容器……
 * 主机一旦吃紧，测出来的时延反映的是**主机**而不是**平台**——
 * 同一份代码在有余量的机器上和在换页的机器上，p99 能差好几倍。
 * 这时候把结论写成"平台不达标"是冤枉平台，写成"达标"是自欺欺人。
 *
 * 量两项：
 * - **空闲物理内存占比**：低于阈值说明系统已经在换页，
 *   纯 CPU 操作（argon2id）会慢到原来的数倍。
 * - **CPU 采样占用**：跨一个采样窗口算 busy 占比，接近满载说明没有余量。
 */
export interface HostReadiness {
  readonly freeMemoryRatio: number;
  readonly cpuBusyRatio: number;
  readonly ready: boolean;
  readonly reasons: readonly string[];
}

/** 空闲物理内存占比的下限：低于此值说明系统已在换页。 */
const HOST_MIN_FREE_MEMORY_RATIO = 0.15;
/** CPU 采样占用的上限：高于此值说明主机没有余量。 */
const HOST_MAX_CPU_BUSY_RATIO = 0.75;

/** 同步睡一会儿（`Atomics.wait` 是唯一不依赖事件循环的跨平台同步等待）。 */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function measureHostReadiness(sampleMs = 1000): HostReadiness {
  const totalMem = totalmem();
  const freeMem = freemem();
  const freeMemoryRatio = totalMem > 0 ? freeMem / totalMem : 0;

  const before = cpus().map((cpu) => ({ ...cpu.times }));
  sleepSync(sampleMs);
  const after = cpus().map((cpu) => ({ ...cpu.times }));
  let busy = 0;
  let idle = 0;
  for (let index = 0; index < before.length; index += 1) {
    const b = before[index];
    const a = after[index];
    if (b === undefined || a === undefined) {
      continue;
    }
    busy += a.user - b.user + (a.nice - b.nice) + (a.sys - b.sys) + (a.irq - b.irq);
    idle += a.idle - b.idle;
  }
  const totalTime = busy + idle;
  const cpuBusyRatio = totalTime > 0 ? busy / totalTime : 0;

  const reasons: string[] = [];
  if (freeMemoryRatio < HOST_MIN_FREE_MEMORY_RATIO) {
    reasons.push(
      `空闲物理内存 ${(freeMemoryRatio * 100).toFixed(1)}% < ${(HOST_MIN_FREE_MEMORY_RATIO * 100).toFixed(0)}%（系统已在换页）`,
    );
  }
  if (cpuBusyRatio > HOST_MAX_CPU_BUSY_RATIO) {
    reasons.push(
      `CPU 采样占用 ${(cpuBusyRatio * 100).toFixed(1)}% > ${(HOST_MAX_CPU_BUSY_RATIO * 100).toFixed(0)}%（主机已被占满）`,
    );
  }
  return {
    freeMemoryRatio,
    cpuBusyRatio,
    ready: reasons.length === 0,
    reasons,
  };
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

/** §7 基线表的一行（按列拆好）。 */
interface BaselineRow {
  /** 场景名（第一列）。 */
  readonly scenario: string;
  /** 目标 p99 列原文（如 `**< 300 ms**` / `**≤ +20%**`）。 */
  readonly p99Cell: string;
  /** 目标错误率列原文。 */
  readonly errorRateCell: string;
  /** 判定依据列里的里程碑编号（`M1-1` / `M5-3` …）。 */
  readonly marker: string;
}

/**
 * 解析 §7 的**基线表**（不含 §7.1 的实测记录表）。
 *
 * 两个坑都在这里踩过：
 *   ① **只切到 §7.1**：§7.1 是"本地档实测记录"，它也是一张表、
 *      列数还不一样。把它一起切进来，实测行的数字会**覆盖**基线行的数字
 *      （实测行的判定依据列里也带 `M1-2`）——基线会悄悄变成 0.011 ms。
 *   ② **编号取前缀而不是整串相等**：判定依据列常常带括号说明
 *      （`**M1-2**（校验器口径）`）。整串相等会在有人补一句说明时
 *      把整张表判成"找不到基线"——L-16 就这么红过一次。
 */
function parseBaselineRows(): BaselineRow[] {
  const doc = readFileSync(BASELINE_DOC, "utf8");
  const section = /^## 7\b[\s\S]*?(?=^### 7\.1\b|^## 8\b)/m.exec(doc);
  if (section === null) {
    throw new Error("capacity-testing.md 里找不到 §7 性能基线表");
  }
  const rows: BaselineRow[] = [];
  for (const line of section[0].split("\n")) {
    if (!line.trim().startsWith("|")) {
      continue;
    }
    const cells = line.split("|").map((cell) => cell.trim());
    // cells: ['', 场景, 并发, p50, p95, p99, 错误率, 判定依据, '']
    if (cells.length !== 9) {
      continue;
    }
    const marker = /M\d+-\d+/.exec((cells[7] ?? "").replace(/[*`]/g, ""))?.[0] ?? "";
    rows.push({
      scenario: cells[1] ?? "",
      p99Cell: cells[5] ?? "",
      errorRateCell: cells[6] ?? "",
      marker,
    });
  }
  return rows;
}

/**
 * 从 `capacity-testing.md` §7 **解析**基线。
 *
 * 解析不出来 → 抛错（调用方变成硬失败）。这是**故意的**：
 * 脚本里写死数字会让"文档改了、脚本没改"变成一份悄悄过期的判定；
 * 而解析失败至少会让这件事**显形**。
 */
function loadBaselines(): Map<string, Baseline> {
  const baselines = new Map<string, Baseline>();
  for (const row of parseBaselineRows()) {
    if (row.marker !== "M1-1" && row.marker !== "M1-2") {
      continue;
    }
    const p99Match = /(\d+(?:\.\d+)?)\s*ms/.exec(row.p99Cell);
    if (p99Match === null) {
      throw new Error(`§7 的 ${row.marker} 行解析不出 p99：${row.p99Cell}`);
    }
    const rateMatch = /(\d+(?:\.\d+)?)\s*%/.exec(row.errorRateCell);
    baselines.set(row.marker, {
      scenario: row.scenario,
      p99Ms: Number(p99Match[1]),
      errorRate: rateMatch === null ? undefined : Number(rateMatch[1]) / 100,
    });
  }
  for (const key of ["M1-1", "M1-2"]) {
    if (!baselines.has(key)) {
      throw new Error(`§7 里找不到 ${key} 的基线行（判定依据列没写 ${key}？）`);
    }
  }
  return baselines;
}

/**
 * 从 §7 解析 **M5-3 的劣化上限**（p99 相对基线最多劣化多少个百分点）。
 *
 * 这条是**相对**指标，格式是 `≤ +20%` 而不是 `ms`——它没有落在
 * `loadBaselines` 的 p99 口径里，所以单独解析一行。
 */
function loadDegradationLimit(): number {
  const row = parseBaselineRows().find((item) => item.marker === "M5-3");
  if (row === undefined) {
    throw new Error("§7 里找不到 M5-3 的基线行（劣化上限没登记在性能基线表里？）");
  }
  const match = /≤\s*\+?(\d+(?:\.\d+)?)\s*%/.exec(row.p99Cell);
  if (match === null) {
    throw new Error(`§7 的 M5-3 行解析不出劣化上限：${row.p99Cell}`);
  }
  return Number(match[1]);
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

// --------------------------------------------------------------------- redis

/**
 * Redis 是否就绪（`PING` → `PONG`）。
 *
 * 为什么要真 Redis：调用链路的**速率计数**走 Redis（`RedisInvocationCounter`），
 * 客户端是**懒连接**的——Redis 没起来时 API 进程照样启动成功，
 * 但第一次计数会抛错，于是**每一次调用都失败**。
 * 那种失败看起来像"平台不支持调用"，根因却在依赖里。
 */
function redisReady(): boolean {
  const probe = spawnSync("docker", ["exec", REDIS_CONTAINER, "redis-cli", "ping"], {
    encoding: "utf8",
  });
  return probe.status === 0 && probe.stdout.trim().toUpperCase() === "PONG";
}

/** 起一个 Redis 容器，返回宿主端口。 */
async function startRedis(): Promise<number> {
  spawnSync("docker", ["rm", "-f", REDIS_CONTAINER], { encoding: "utf8" });
  const run = spawnSync(
    "docker",
    ["run", "-d", "--name", REDIS_CONTAINER, "-p", "127.0.0.1::6379", REDIS_IMAGE],
    { encoding: "utf8" },
  );
  if (run.status !== 0) {
    throw new Error(`启动 Redis 容器失败：${run.stderr}`);
  }
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (redisReady()) {
      break;
    }
    await sleep(500);
  }
  if (!redisReady()) {
    throw new Error("Redis 容器在 30 秒内未就绪");
  }
  const mapping = docker(["port", REDIS_CONTAINER, "6379/tcp"]).trim();
  return Number.parseInt(mapping.split(":").pop() ?? "0", 10);
}

function stopRedis(): void {
  spawnSync("docker", ["rm", "-f", REDIS_CONTAINER], { encoding: "utf8" });
}

// -------------------------------------------------------------------- 播种

interface TenantSeed {
  /** 租户序号（数据集里的第几个）。 */
  readonly index: number;
  readonly tenantId: string;
  readonly projectId: string;
  readonly environmentId: string;
  readonly userId: string;
}

/**
 * 播种一个租户（项目 / 环境 `dev` / `project_owner` 成员）。
 *
 * **每个租户一个独立的用户**：如果所有租户共用一个用户，
 * "这个用户属于哪些租户"就成了隔离判据里唯一的那条线索；
 * 用户也分开之后，隔离要靠"令牌里的 `tenant_id` + 成员表"共同成立——
 * 那才是平台真正的跨租户拒绝路径（M5-1）。
 */
async function seedTenant(superuser: Client, index: number): Promise<TenantSeed> {
  const tenantId = newId("tenant");
  const projectId = newId("project");
  const environmentId = newId("environment");
  const userId = `usr_capacity_live_t${index}`;

  await superuser.query("INSERT INTO tenants (id, name) VALUES ($1, $2)", [
    tenantId,
    `容量压测租户 ${index}`,
  ]);
  await superuser.query(
    "INSERT INTO projects (id, tenant_id, name, owner_id) VALUES ($1, $2, $3, $4)",
    [projectId, tenantId, `容量压测项目 ${index}`, userId],
  );
  await superuser.query(
    "INSERT INTO environments (id, tenant_id, project_id, name, is_default) VALUES ($1, $2, $3, 'dev', true)",
    [environmentId, tenantId, projectId],
  );
  await superuser.query(
    "INSERT INTO project_members (id, tenant_id, project_id, user_id, role) VALUES ($1, $2, $3, $4, 'project_owner')",
    [newId("member"), tenantId, projectId, userId],
  );
  return { index, tenantId, projectId, environmentId, userId };
}

// ------------------------------------------------------------------ 本地服务

/**
 * mock 智能体：`GET /v1/health` → 200（注册链路的健康探测），
 * `POST /v1/invoke` → 6 字段包络（稳态调用链路的被调端）。
 *
 * **必须真的回一个合法包络**：平台的响应归一化先校验 6 个字段齐不齐、
 * `code` 是不是平台真源里登记过的码，再校验 `data` 符合能力的 `output_schema`。
 * 回一个 `{"ok":true}` 之类的裸对象，平台会判成 `30005 AGENT_BAD_RESPONSE`——
 * 那时压测采到的全是"平台行为异常"，测的就不是时延而是归一化逻辑了。
 */
async function startMockAgent(): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    const target = (req.url ?? "").split("?")[0] ?? "";
    if (target.startsWith("/v1/health")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (target.startsWith("/v1/invoke")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          code: 0,
          message: "success",
          // 能力声明的 output_schema 是 `{ok: boolean}`（additionalProperties=false）。
          data: { ok: true },
          trace_id: "tr_mock_00000000000000000000000",
          request_id: "req_mock_0000000000000000000000",
          timestamp: new Date().toISOString(),
        }),
      );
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

/**
 * 本地 JWKS 服务 + **按租户**签 JWT 的能力。
 *
 * 为什么是"按租户签"而不是"签一枚通用的"：多租户压测的**每个租户必须持有
 * 自己的令牌**（CP-12）。共用一枚令牌时，平台的租户隔离路径**根本没被走到**——
 * 压测再热闹，也证明不了 M5-1。
 *
 * 租户身份在令牌里由两处承载：`tenant_id` 声明（平台据此确定租户边界）
 * 与 `sub`（主体）。两者都按租户分开，隔离才成立。
 */
async function startJwks(): Promise<{
  issuer: string;
  jwksUrl: string;
  sign: (tenantId: string, userId: string) => Promise<string>;
  close: () => Promise<void>;
}> {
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

  const sign = async (tenantId: string, userId: string): Promise<string> =>
    new SignJWT({ tenant_id: tenantId })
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
    sign,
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

/**
 * 按租户统计这批稳态智能体的调用流水条数。
 *
 * 返回 `Map<tenant_id, 条数>`——**没有记录的租户不会出现在 Map 里**，
 * 所以取值时一律用 `?? 0`（"没有"与"零条"在判定上等价，但不必区分）。
 */
async function countCallsByTenant(
  client: Client,
  agentIds: readonly string[],
): Promise<Map<string, number>> {
  const result = await client.query(
    "SELECT tenant_id, count(*)::int AS calls FROM call_records WHERE agent_id = ANY($1::text[]) GROUP BY tenant_id",
    [agentIds],
  );
  const counts = new Map<string, number>();
  for (const row of result.rows as { tenant_id: string; calls: number }[]) {
    counts.set(row.tenant_id, Number(row.calls));
  }
  return counts;
}

/** Map 求和（空 Map 得 0）。 */
function sumCalls(counts: ReadonlyMap<string, number>): number {
  let total = 0;
  for (const value of counts.values()) {
    total += value;
  }
  return total;
}

// ------------------------------------------------------------------ Manifest

/**
 * 造一份合法的 Manifest（与 k6 脚本同构）。
 *
 * `schemaVersion` 决定 `auth` 怎么写，两种写法的**用途**不同：
 *
 *   - **`1.1`（引用式）**：`auth.secret_ref` 必填——Manifest 只引用密钥，
 *     密钥本体在密钥服务里。这份 Manifest **不能**直接用于调用链路：
 *     托管形态的出向凭证没有密文，解析器会返回"没有可用凭证"（`20003`）。
 *   - **`1.0`（承载式）**：不写 `secret_ref`，由**平台自己的出向凭证**兜底
 *     （协议真源 R-12 的原话："1.0 是承载式，可省略，由平台用自己的出向凭证"）。
 *     解析器此时按 `(租户, 智能体, 类型)` 取该智能体**最新一条 active** 凭证，
 *     所以给智能体签发一条**自持**出向凭证（平台生成密钥 + 信封加密）即可打通。
 *
 * 稳态调用链路用后者——它走的是**真实**的凭证解析路径（查库 + 解封），
 * 而不是绕开凭证的空转。
 */
function buildManifest(
  agentName: string,
  projectId: string,
  baseUrl: string,
  options: {
    readonly schemaVersion?: "1.0" | "1.1";
    readonly capability?: string;
    readonly secretRef?: string;
  } = {},
): Record<string, unknown> {
  const schemaVersion = options.schemaVersion ?? "1.1";
  const capability = options.capability ?? "review_contract";
  const secretRef = options.secretRef ?? `secret://project/${projectId}/capacity_agent_key`;
  return {
    schema_version: schemaVersion,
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
      // `1.0` 不带 `secret_ref`（R-12）；`1.1` 必须带。
      ...(schemaVersion === "1.1" ? { secret_ref: secretRef } : {}),
    },
    capabilities: [
      {
        name: capability,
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

// ------------------------------------------------------------ 稳态数据集

/** 数据集里的一条：某个租户下的某个智能体。 */
interface SteadyAgent {
  /** 租户序号（对应 `TenantSeed.index`）。 */
  readonly tenantIndex: number;
  readonly projectId: string;
  readonly agentId: string;
  readonly capability: string;
  /** 出向凭证 ID（自持形态，平台生成密钥并信封加密）。 */
  readonly credentialId: string;
}

/**
 * 预热调用链路：每个稳态智能体各打一次 invoke。
 *
 * 目的是把懒初始化（Redis 连接 / 连接池建连 / 凭证解封缓存）的开销
 * **挡在测量窗口之外**——不预热的话，这些开销会落在对照段的头几秒，
 * 把对照段的 p99 顶高，让"负载段比对照段快"，劣化变成负数，
 * M5-3 的判定就成了**假绿**。
 *
 * 预热调用带自己的幂等键，且发生在 k6 启动之前，**不计入任何统计**。
 */
async function warmUpSteadyAgents(input: {
  readonly apiBaseUrl: string;
  readonly agents: readonly SteadyAgent[];
  readonly tokens: readonly (string | undefined)[];
}): Promise<{ attempts: number; ok: number; firstFailure: string | undefined }> {
  let attempts = 0;
  let ok = 0;
  let firstFailure: string | undefined;
  for (const agent of input.agents) {
    const token = input.tokens[agent.tenantIndex] ?? "";
    attempts += 1;
    try {
      const response = await fetch(
        `${input.apiBaseUrl}/v1/projects/${agent.projectId}/agents/${agent.agentId}/invoke`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "idempotency-key": `cap-live-warmup-${agent.agentId}`,
          },
          body: JSON.stringify({
            capability: agent.capability,
            input: { text: "warmup" },
          }),
        },
      );
      if (response.status === 200) {
        ok += 1;
      } else if (firstFailure === undefined) {
        firstFailure = `${agent.agentId} HTTP ${response.status} ${(await response.text()).slice(0, 200)}`;
      }
    } catch (error) {
      if (firstFailure === undefined) {
        firstFailure = `${agent.agentId} ${String(error)}`;
      }
    }
  }
  return { attempts, ok, firstFailure };
}

/**
 * **真实注册**一个智能体，并为其签发**自持**出向凭证。
 *
 * 走真实 HTTP（而不是直接写库）是有意的：只有平台自己建的版本 / 能力 /
 * 部署行，才和真实运行时的形状一致。直接 INSERT 绕过注册链路，
 * 测出来的时延**证明不了**注册链路之外的任何东西。
 *
 * 凭证这一步更不能省：调用链路解析出向凭证，**解析不到就直接 `20003`**。
 * 而且托管形态（只给 `secret_ref`）**没有密文**、解析器会判定"凭证不可用"——
 * 必须用**自持**形态（平台生成密钥 + 信封加密）。
 */
async function registerAgent(params: {
  readonly apiBaseUrl: string;
  readonly token: string;
  readonly tenantIndex: number;
  readonly projectId: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly capability: string;
}): Promise<SteadyAgent> {
  const { apiBaseUrl, token, tenantIndex, projectId, name, baseUrl, capability } = params;

  const manifest = buildManifest(name, projectId, baseUrl, {
    schemaVersion: "1.0",
    capability,
  });
  const registerResponse = await fetch(`${apiBaseUrl}/v1/projects/${projectId}/agents/register`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "idempotency-key": `cap-live-reg-${tenantIndex}-${name}`,
    },
    body: JSON.stringify({ manifest }),
  });
  const registerBody = (await registerResponse.json().catch(() => null)) as {
    code?: number;
    data?: { agent_id?: string };
    message?: string;
  } | null;
  const agentId = registerBody?.data?.agent_id;
  if (registerResponse.status !== 201 || typeof agentId !== "string") {
    throw new Error(
      `注册智能体 ${name} 失败：HTTP ${registerResponse.status} body=${JSON.stringify(registerBody).slice(0, 300)}`,
    );
  }

  // 出向凭证：**自持**形态——不传 `secret_ref`，平台自己生成密钥并信封加密。
  const credentialResponse = await fetch(
    `${apiBaseUrl}/v1/projects/${projectId}/agents/${agentId}/credentials`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ direction: "outbound", type: "api_key" }),
    },
  );
  const credentialBody = (await credentialResponse.json().catch(() => null)) as {
    code?: number;
    data?: { id?: string; key?: string };
    message?: string;
  } | null;
  const credentialId = credentialBody?.data?.id;
  if (credentialResponse.status !== 201 || typeof credentialId !== "string") {
    throw new Error(
      `创建出向凭证失败（agent=${agentId}）：HTTP ${credentialResponse.status} body=${JSON.stringify(credentialBody).slice(0, 300)}`,
    );
  }
  if (typeof credentialBody?.data?.key !== "string") {
    throw new Error(`出向凭证 ${credentialId} 没有返回明文（自持形态应当返回一次）`);
  }

  return { tenantIndex, projectId, agentId, capability, credentialId };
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
  /** 报告的生成时刻（ISO 8601）——用来判定"这份 summary 是不是本轮跑出来的"。 */
  readonly generated_at: string;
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
  /** 稳态两段式的劣化对比（M5-3 / RL-06）；只跑了一段时为 `null`。 */
  readonly steady_degradation: {
    readonly baseline_p99_ms: number;
    readonly load_p99_ms: number;
    readonly degradation_pct: number;
    readonly max_degradation_pct: number;
    readonly passed: boolean;
  } | null;
  /** 数据集里的租户条目数（多租户压测的"租户数"）。 */
  readonly tenant_count: number | undefined;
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
  let redisPort = 0;
  let superuser: Client | null = null;
  let mockAgent: { port: number; close: () => Promise<void> } | null = null;
  let jwks: {
    issuer: string;
    jwksUrl: string;
    sign: (tenantId: string, userId: string) => Promise<string>;
    close: () => Promise<void>;
  } | null = null;
  let api: ApiProcess | null = null;
  let keyDir: string | null = null;
  const measurements: Measurement[] = [];

  try {
    // ---- 起数据库 ----
    pgPort = await startDatabase();
    const superUrl = `postgres://postgres:${SUPER_PASSWORD}@127.0.0.1:${pgPort}/agentvisor`;
    superuser = new Client({ connectionString: superUrl });
    await superuser.connect();

    // ---- 起 Redis（调用链路的速率计数依赖它）----
    redisPort = await startRedis();

    // ---- 播种**多租户**（§9.2 本地档：3 租户 / 15 智能体）----
    const tenants: TenantSeed[] = [];
    for (let index = 0; index < TENANT_COUNT; index += 1) {
      tenants.push(await seedTenant(superuser, index));
    }
    const primary = tenants[0];
    if (primary === undefined) {
      throw new Error("播种失败：没有拿到任何租户");
    }
    logger.info({ tenants: tenants.map((t) => t.projectId) }, "多租户播种完成");

    const memberRows = await superuser.query(
      "SELECT tenant_id, role FROM project_members WHERE user_id LIKE 'usr_capacity_live_t%'",
    );
    const memberOk = tenants.every((tenant) =>
      memberRows.rows.some(
        (row: { tenant_id: string; role: string }) =>
          row.tenant_id === tenant.tenantId && row.role === "project_owner",
      ),
    );
    check(
      "CAP-LIVE-3",
      `播种链完整：${TENANT_COUNT} 个租户各自的项目 / 环境 dev / project_owner 成员`,
      memberOk && memberRows.rows.length === TENANT_COUNT,
      `members=${JSON.stringify(memberRows.rows)}`,
    );

    // ---- 本地 JWKS + mock 智能体 ----
    jwks = await startJwks();
    mockAgent = await startMockAgent();
    const agentBaseUrl = `http://127.0.0.1:${mockAgent.port}`;

    // ---- **按租户**签令牌（CP-12：每个租户必须持有自己的令牌）----
    const tenantTokens: string[] = [];
    for (const tenant of tenants) {
      tenantTokens.push(await jwks.sign(tenant.tenantId, tenant.userId));
    }
    const primaryToken = tenantTokens[0] ?? "";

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
      // 速率计数走 Redis：调用链路的 D1 / D2 限流与并发水位都在这里计数。
      // 没有它，**每一次**调用都会失败（计数抛错）。
      REDIS_URL: `redis://127.0.0.1:${redisPort}/0`,
      // §6.3 CT-P-01：压测期间放开限流，否则测的是限流器而不是平台。
      RATE_LIMIT_PROJECT_QPS: RATE_LIMIT_PROJECT_QPS,
      RATE_LIMIT_AGENT_QPS: RATE_LIMIT_AGENT_QPS,
      AUTH_OIDC_ISSUER: jwks.issuer,
      AUTH_OIDC_AUDIENCE: "agentvisor",
      AUTH_OIDC_JWKS_URL: jwks.jwksUrl,
      // 平台内部服务之间的令牌：**必填**（CF-02 fail fast）。
      // 缺了它，API 进程在装配"适配器宿主客户端"时直接退出——
      // 报错是"缺少必填配置项 AUTH_INTERNAL_TOKEN"，与压测毫无关系，
      // 但会让整轮实测停在起服务这一步。
      AUTH_INTERNAL_TOKEN: "capacity-live-internal-token",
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
    const registerUrl = `http://127.0.0.1:${api.port}/v1/projects/${primary.projectId}/agents/register`;
    const manifestForProbe = buildManifest(
      `cap-probe-${Date.now()}`,
      primary.projectId,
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
        authorization: `Bearer ${primaryToken}`,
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
      primary.projectId,
      agentBaseUrl,
    );
    const registered = await fetch(registerUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${primaryToken}`,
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

    // ---- 多租户稳态数据集：真实注册 + 出向凭证 ----
    //
    // 每条记录都走**真实 HTTP**：平台自己建版本 / 能力 / 部署行，
    // 再由真实接口签发自持出向凭证（否则调用链路解析不到凭证 → `20003`）。
    const steadyAgents: SteadyAgent[] = [];
    const capabilityName = "review_contract";
    for (const tenant of tenants) {
      const token = tenantTokens[tenant.index] ?? "";
      for (let slot = 0; slot < AGENTS_PER_TENANT; slot += 1) {
        steadyAgents.push(
          await registerAgent({
            apiBaseUrl: `http://127.0.0.1:${api.port}`,
            token,
            tenantIndex: tenant.index,
            projectId: tenant.projectId,
            name: `cap-steady-t${tenant.index}-a${slot}-${Date.now()}`,
            baseUrl: agentBaseUrl,
            capability: capabilityName,
          }),
        );
      }
    }
    const steadyAgentIds = steadyAgents.map((item) => item.agentId);
    const credentials = await superuser.query(
      "SELECT tenant_id, agent_id, status, ciphertext IS NOT NULL AS has_ciphertext FROM agent_credentials_outbound WHERE agent_id = ANY($1::text[])",
      [steadyAgentIds],
    );
    check(
      "CAP-LIVE-12",
      `多租户数据集就位：${TENANT_COUNT} 租户 × ${AGENTS_PER_TENANT} 智能体，每租户独立令牌，每智能体一条自持出向凭证`,
      steadyAgents.length === TENANT_COUNT * AGENTS_PER_TENANT &&
        credentials.rows.length === steadyAgents.length &&
        credentials.rows.every((row: { has_ciphertext: boolean }) => row.has_ciphertext === true),
      `agents=${steadyAgents.length} credentials=${credentials.rows.length} tenants=${new Set(steadyAgents.map((item) => item.tenantIndex)).size}`,
    );

    // ---- 预热：把"冷启动"挡在测量窗口之外 ----
    //
    // 调用链路上有三处是**懒初始化**的：
    //   ① 速率计数的 Redis 连接（`LazyRedisCounterClient` 要等第一次 INCR 才连）；
    //   ② 数据库连接池的首次建连与语句准备；
    //   ③ 出向凭证解封的密钥材料缓存。
    //
    // 这三处的开销全部落在**最早的那几次**调用上。不预热的话，
    // 它们会落在对照段的头几秒里，把对照段的 p99 顶起来——
    // 于是出现"负载段比对照段还快"，劣化算成**负数**，
    // M5-3 变成**假绿**（负劣化永远 ≤ 20%）。
    //
    // 预热流量发生在 k6 启动**之前**，不计入任何统计。
    const warmup = await warmUpSteadyAgents({
      apiBaseUrl: `http://127.0.0.1:${api.port}`,
      agents: steadyAgents,
      tokens: tenantTokens,
    });
    check(
      "CAP-LIVE-18",
      `预热：${warmup.ok}/${warmup.attempts} 次预热调用成功（冷启动开销不计入测量窗口）`,
      warmup.ok === warmup.attempts,
      warmup.attempts === 0
        ? "未配置预热"
        : `ok=${warmup.ok}/${warmup.attempts} 首次失败=${warmup.firstFailure ?? "无"}`,
    );

    // 流水对账的**基线快照**：预热之后、k6 之前。
    //
    // 预热调用**也会落库**，所以对账必须用**增量**（k6 之后的计数 − 这一份计数），
    // 否则预热的 15 条会被算进压测流量里，对账必然对不上。
    const callsBefore = await countCallsByTenant(superuser, steadyAgentIds);

    // ---- 跨租户隔离（M5-1）----
    //
    // 租户 A 的令牌访问租户 B 的项目 → 必须被拒（403 `40001 PROJECT_FORBIDDEN`）；
    // 租户 B 的令牌访问自己的项目 → 必须通（200）。
    // 只做前者不做后者，"拒绝"可能只是"端点坏了"。
    const otherTenant = tenants[1];
    const otherToken = tenantTokens[otherTenant?.index ?? 0] ?? "";
    const crossTenantResponse = await fetch(
      `http://127.0.0.1:${api.port}/v1/projects/${otherTenant?.projectId ?? ""}/agents?page=1&page_size=20`,
      { headers: { authorization: `Bearer ${primaryToken}` } },
    );
    const crossTenantBody = (await crossTenantResponse.json().catch(() => null)) as {
      code?: number;
    } | null;
    const ownTenantResponse = await fetch(
      `http://127.0.0.1:${api.port}/v1/projects/${otherTenant?.projectId ?? ""}/agents?page=1&page_size=20`,
      { headers: { authorization: `Bearer ${otherToken}` } },
    );
    check(
      "CAP-LIVE-13",
      "跨租户隔离：租户 A 的令牌读租户 B 的项目 → 403/40001；租户 B 读自己的 → 200",
      crossTenantResponse.status === 403 &&
        crossTenantBody?.code === 40001 &&
        ownTenantResponse.status === 200,
      `cross=${crossTenantResponse.status}/${String(crossTenantBody?.code)} own=${ownTenantResponse.status}`,
    );

    // ---- 目录读端点直连诊断 ----
    //
    // 为什么要有这一步：k6 的 `http_req_failed` 只告诉你"有一半请求失败了"，
    // 不告诉你是**哪个端点**失败。压测报告里"50% 失败"是不可行动的结论——
    // 必须先把它落到"列表挂了"还是"详情挂了"，再谈修不修。
    // 所以这里在跑 k6 **之前**先直连一次，把状态码与响应体原样打出来。
    const listUrl = `http://127.0.0.1:${api.port}/v1/projects/${primary.projectId}/agents?page=1&page_size=20`;
    const listResponse = await fetch(listUrl, {
      headers: { authorization: `Bearer ${primaryToken}` },
    });
    const listText = await listResponse.text();
    const detailUrl = `http://127.0.0.1:${api.port}/v1/projects/${primary.projectId}/agents/${String(registeredBody?.data?.agent_id ?? "")}`;
    const detailResponse = await fetch(detailUrl, {
      headers: { authorization: `Bearer ${primaryToken}` },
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
      buildManifest("cap-validator-bench", primary.projectId, agentBaseUrl),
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

    // ---- k6：三个 M1 场景各自单独跑 + 稳态两段式 ----
    const k6Base = {
      K6_BASE_URL: `http://host.docker.internal:${api.port}`,
      K6_PROJECT_ID: primary.projectId,
      K6_TOKEN: primaryToken,
      K6_ENVIRONMENT: "dev",
      K6_AGENT_BASE_URL: agentBaseUrl,
      // k6 默认的 Trend 统计只有 `p(90)` / `p(95)`——**没有 p99**。
      // 而 M1-1 / M1-2 的基线判定口径就是 p99，所以必须显式点名，
      // 否则 report 里的 p99 永远是 null（第一轮实测就踩了这个坑）。
      K6_SUMMARY_TREND_STATS: "p(50),p(95),p(99),min,avg,max",
    };

    // 多租户数据集：15 条（3 租户 × 5 智能体），**每条带自己租户的令牌**。
    //
    // 写成**文件**而不是环境变量：数据集里有 15 枚 JWT，
    // 塞进 `-e KEY=VALUE` 的命令行既难读又容易在引号上翻车。
    // 容器里挂的是 `capacity/` → `/scripts`，所以路径是确定的。
    const tenantsDataset = steadyAgents.map((item) => ({
      project_id: item.projectId,
      agent_id: item.agentId,
      token: tenantTokens[item.tenantIndex] ?? "",
      capability: item.capability,
    }));
    writeFileSync(join(RESULTS_DIR, TENANTS_FILE), JSON.stringify(tenantsDataset, null, 2), "utf8");

    /** 稳态两段式的劣化上限（从 §7 的 M5-3 行解析；解析不出 = 硬失败）。 */
    let degradationLimit = Number.NaN;
    try {
      degradationLimit = loadDegradationLimit();
    } catch (error) {
      check(
        "CAP-LIVE-14",
        "从 capacity-testing.md §7 解析出 M5-3 的劣化上限（RL-06）",
        false,
        error instanceof Error ? error.message : String(error),
      );
    }

    // ---- CAP-LIVE-19：压测**主机**的余量（本地档的前置条件）----
    //
    // 这一条**必须在负载压测之前**量：它是 CAP-LIVE-15 / CAP-LIVE-16 的前提。
    // 主机没余量时，那两条断言的结论反映的是**主机**而不是**平台**，
    // 于是它们被记为 SKIP（"这一轮判不出结论"），而不是 FAIL（"平台不达标"）。
    const hostReadiness = measureHostReadiness();
    const readinessDetail =
      `空闲内存=${(hostReadiness.freeMemoryRatio * 100).toFixed(1)}%（下限 ${(HOST_MIN_FREE_MEMORY_RATIO * 100).toFixed(0)}%）` +
      ` CPU占用=${(hostReadiness.cpuBusyRatio * 100).toFixed(1)}%（上限 ${(HOST_MAX_CPU_BUSY_RATIO * 100).toFixed(0)}%）` +
      (hostReadiness.reasons.length > 0 ? ` 不达标：${hostReadiness.reasons.join("；")}` : "");
    if (hostReadiness.ready) {
      check(
        "CAP-LIVE-19",
        "压测主机有余量：空闲内存与 CPU 采样占用达标（否则时延结论不作数）",
        true,
        readinessDetail,
      );
    } else {
      // **SKIP 而不是 FAIL**：这一条判的是**主机**的状态，不是平台的状态。
      // 主机没余量不是平台的缺陷，所以不计入失败；但它必须显眼——
      // 报告首行会写明"本轮性能结论不作数"。
      skip(
        "CAP-LIVE-19",
        "压测主机有余量：空闲内存与 CPU 采样占用达标（否则时延结论不作数）",
        readinessDetail,
      );
    }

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
      {
        key: "steady_pair",
        file: STEADY_SUMMARY_FILE,
        env: {
          ...k6Base,
          K6_SCENARIO: "steady_pair",
          // 多租户数据集（每个租户自己的令牌）。
          K6_TENANTS_FILE: `/scripts/results/${TENANTS_FILE}`,
          K6_BASELINE_RATE: String(STEADY_BASELINE_RATE),
          K6_BASELINE_DURATION: STEADY_BASELINE_DURATION,
          K6_LOAD_RATE: String(STEADY_LOAD_RATE),
          K6_LOAD_DURATION: STEADY_LOAD_DURATION,
          K6_LOAD_START: STEADY_LOAD_START,
          K6_MAX_DEGRADATION_PCT: Number.isFinite(degradationLimit)
            ? String(degradationLimit)
            : "20",
          K6_SUMMARY_PATH: `results/${STEADY_SUMMARY_FILE}`,
        },
      },
    ];

    const summaries = new Map<string, K6Summary>();
    const k6Logs = new Map<string, string>();
    let k6Failures = 0;
    for (const scenario of scenarios) {
      // **先把上一轮的 summary 删掉**。
      //
      // 不删的话，上一次跑成功的 summary 会留在磁盘上；这一轮 k6 若在 setup 阶段就
      // 崩了（比如脚本 import 了一个镜像里没有的扩展），summary 文件**原封不动**，
      // 于是"文件存在"被误判成"这一轮跑过了"——这是一次**假绿**。
      // （真踩过：k6 v2.4.0 的镜像不带 `k6/fs`，脚本在 import 时就退出，
      //   但旧 summary 还在，`hasSummary=true` 让 CAP-LIVE-8 报了 PASS。）
      rmSync(join(RESULTS_DIR, scenario.file), { force: true });
      const startedAt = Date.now();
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
      // 二次防线：summary 必须是**这一轮**写出来的（`generated_at` 不早于本轮起点）。
      const generatedAt = Date.parse(summary.generated_at ?? "");
      if (!Number.isFinite(generatedAt) || generatedAt < startedAt - 1000) {
        k6Failures += 1;
        logger.error(
          { scenario: scenario.key, generatedAt: summary.generated_at, startedAt },
          "summary.json 不是本轮产出（陈旧文件），判定失败",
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

    // ---- 稳态两段式（M5-3 / RL-06）----
    const steadySummary = summaries.get("steady_pair");
    const baselineMetric = steadySummary
      ? metricOf(steadySummary, "visor_steady_baseline_duration")
      : undefined;
    const loadMetric = steadySummary
      ? metricOf(steadySummary, "visor_steady_load_duration")
      : undefined;
    const baselineErrorMetric = steadySummary
      ? metricOf(steadySummary, "visor_steady_baseline_errors")
      : undefined;
    const loadErrorMetric = steadySummary
      ? metricOf(steadySummary, "visor_steady_load_errors")
      : undefined;
    const degradation = steadySummary?.steady_degradation ?? null;

    const baselineCount = baselineMetric?.count ?? 0;
    const loadCount = loadMetric?.count ?? 0;
    // **成功**次数单独计数：流水对账要的是"成功了多少"，不是"失败了多少"。
    // 从错误率反推会引入浮点误差（`count × (1 - rate)` 可能差 1 条），
    // 对账这种"必须严丝合缝"的判定不能带浮点。
    const baselineSuccessCount =
      (steadySummary
        ? metricOf(steadySummary, "visor_steady_baseline_success_calls")?.count
        : undefined) ?? 0;
    const loadSuccessCount =
      (steadySummary
        ? metricOf(steadySummary, "visor_steady_load_success_calls")?.count
        : undefined) ?? 0;
    check(
      "CAP-LIVE-14",
      `稳态两段式跑完：对照段 ${baselineCount} / 负载段 ${loadCount} 条样本，且都 ≥ ${MIN_SAMPLES}；劣化结论非空`,
      steadySummary !== undefined &&
        degradation !== null &&
        baselineCount >= MIN_SAMPLES &&
        loadCount >= MIN_SAMPLES,
      `tenants=${String(steadySummary?.tenant_count ?? "-")} baseline=${baselineCount} load=${loadCount} degradation=${degradation === null ? "null" : String(degradation.degradation_pct)}`,
    );

    const degradationDetail =
      degradation === null
        ? "本次运行没有同时包含对照段与负载段，无劣化结论"
        : `对照段 p99=${degradation.baseline_p99_ms}ms 负载段 p99=${degradation.load_p99_ms}ms 劣化=${degradation.degradation_pct}%（上限 ${degradationLimit}%）`;
    if (!hostReadiness.ready) {
      // 主机没余量 → 这一轮的时延数字反映的是**主机**，不是平台。
      // 记 SKIP（"判不出结论"），不记 FAIL（"平台不达标"）。
      skip(
        "CAP-LIVE-15",
        `M5-3 / RL-06：负载段 p99 相对对照段劣化 ≤ ${degradationLimit}%`,
        `${degradationDetail}；但主机无余量（${hostReadiness.reasons.join("；")}），本轮结论不作数`,
      );
    } else {
      check(
        "CAP-LIVE-15",
        `M5-3 / RL-06：负载段 p99 相对对照段劣化 ≤ ${degradationLimit}%`,
        degradation !== null && degradation.degradation_pct <= degradationLimit,
        degradationDetail,
      );
    }

    const baselineErrorRate = baselineErrorMetric?.rate ?? Number.NaN;
    const loadErrorRate = loadErrorMetric?.rate ?? Number.NaN;
    // **传输层**失败单独数（`status === 0`）：请求**根本没到平台**。
    // 它属于**可用性**（RL-03 / RL-07），不属于**流水完整率**（RL-09 / M2-9）。
    const baselineTransportCount =
      (steadySummary
        ? metricOf(steadySummary, "visor_steady_baseline_transport_errors")?.count
        : undefined) ?? 0;
    const loadTransportCount =
      (steadySummary
        ? metricOf(steadySummary, "visor_steady_load_transport_errors")?.count
        : undefined) ?? 0;
    const transportTotal = baselineTransportCount + loadTransportCount;
    const errorRateDetail =
      `baseline=${baselineErrorRate} load=${loadErrorRate} ` +
      `（其中传输层失败 baseline=${baselineTransportCount} load=${loadTransportCount}）`;
    if (!hostReadiness.ready) {
      skip(
        "CAP-LIVE-16",
        "稳态两段式的错误率都 < 1%（RL-03）",
        `${errorRateDetail}；但主机无余量（${hostReadiness.reasons.join("；")}），本轮结论不作数`,
      );
    } else {
      check(
        "CAP-LIVE-16",
        "稳态两段式的错误率都 < 1%（RL-03）",
        baselineErrorRate < 0.01 && loadErrorRate < 0.01,
        errorRateDetail,
      );
    }

    // ---- 流水完整率（M2-9）：按租户对账 ----
    //
    // 对账口径（**三条**，缺一条就查不出真问题）：
    //
    //   ① **成功的请求全部落库，且一条不多**：`recorded == successful`。
    //      成功的请求没落库 = 有请求无流水（M2-9 的核心）；
    //      落库比成功数还多 = 平台**重复落库**或**重复计数**。
    //   ② **平台没有提前拒绝**：`platformRejected == 0`。
    //      提前拒绝 = 在进入调用链路**之前**就被拒（限流 `10006`、
    //      智能体离线 `30001`、鉴权失败……）——这类请求**本来就不该有流水**。
    //      压测前限流是放开的（CT-P-01），所以这里必须为 0；
    //      不为 0 就说明"测出来的是限流器，不是平台"。
    //   ③ **每个租户都有记录**：总数对上但某个租户为 0，说明**那个租户的流量
    //      根本没进来**（轮转错了 / 令牌不对）——总数仍可能"看起来对"，
    //      因为别的租户多跑了。这种假绿必须被拆开才看得见。
    //
    // **传输层失败不进这个口径**：`requested - recorded` 里混着两类完全不同的东西——
    //   - **传输层失败**（`status === 0`）：请求**没到平台**，平台压根不知道它存在，
    //     没有流水是**正确**的。这是**可用性**问题（RL-03 / RL-07）。
    //   - **平台拒绝**：平台明确拒了，没流水也是**正确**的，但这是**策略**问题。
    // 把两者一起算成"流水不完整"，会把一个网络问题报成平台的数据完整性缺陷。
    // 所以：`requested == successful + transport + platformRejected`，
    // 而流水完整率只看 `recorded == successful`。
    //
    // 为什么用**增量**而不是绝对值：预热流量也落库，
    // 绝对值会把预热的 15 条算进去，对账必然对不上。
    const perTenant = await countCallsByTenant(superuser, steadyAgentIds);
    const recordedTotal = sumCalls(perTenant) - sumCalls(callsBefore);
    const requestedTotal = baselineCount + loadCount;
    const successfulTotal = baselineSuccessCount + loadSuccessCount;
    const platformRejected = requestedTotal - successfulTotal - transportTotal;
    const perTenantCalls = tenants.map(
      (tenant) =>
        `${tenant.index}:${String(
          (perTenant.get(tenant.tenantId) ?? 0) - (callsBefore.get(tenant.tenantId) ?? 0),
        )}`,
    );
    const everyTenantHasCalls = tenants.every((tenant) => {
      const delta = (perTenant.get(tenant.tenantId) ?? 0) - (callsBefore.get(tenant.tenantId) ?? 0);
      return delta > 0;
    });
    check(
      "CAP-LIVE-17",
      "流水完整率 100%：成功请求全部落库、无平台提前拒绝、每个租户都有记录",
      recordedTotal === successfulTotal && platformRejected === 0 && everyTenantHasCalls,
      `落库=${recordedTotal} 成功=${successfulTotal} 请求=${requestedTotal} 传输失败=${transportTotal} 平台拒绝=${platformRejected} 每租户=${perTenantCalls.join(" ")}`,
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
      errorRate: finiteOrUndefined(registerErrorRate),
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
      errorRate: finiteOrUndefined(manifestErrorRate),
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
      errorRate: finiteOrUndefined(readErrorRate),
      baselineP99Ms: undefined,
      verdict: "N/A",
      note: "§7 基线表暂无「智能体目录读」行——本轮是**首次实测**，用于回填建议值",
    });
    measurements.push({
      name: "智能体目录读（详情）",
      source: "k6 / m1_read",
      latency: detailLatency,
      errorRate: finiteOrUndefined(readErrorRate),
      baselineP99Ms: undefined,
      verdict: "N/A",
      note: "同上",
    });

    // ---- 稳态两段式的测量项 ----
    const baselineLatency = toLatency(baselineMetric);
    const loadLatency = toLatency(loadMetric);
    measurements.push({
      name: "稳态对照段（steady_baseline）",
      source: `k6 / steady_pair（对照 ${STEADY_BASELINE_RATE}/s × ${STEADY_BASELINE_DURATION}）`,
      latency: baselineLatency,
      errorRate: finiteOrUndefined(baselineErrorRate),
      baselineP99Ms: undefined,
      verdict: "N/A",
      note: "对照段是**基线**：负载段的 p99 要跟它比，不是跟某个绝对值比",
    });
    measurements.push({
      name: "稳态负载段（steady_load）",
      source: `k6 / steady_pair（负载 ${STEADY_LOAD_RATE}/s × ${STEADY_LOAD_DURATION}）`,
      latency: loadLatency,
      errorRate: finiteOrUndefined(loadErrorRate),
      baselineP99Ms: undefined,
      verdict: "N/A",
      note: "负载段的 p99 与对照段 p99 之比就是 M5-3 的劣化",
    });
    measurements.push({
      name: "稳态 p99 劣化（M5-3 / RL-06）",
      source: "k6 / steady_pair → steady_degradation",
      latency: {
        count: baselineCount + loadCount,
        p50: Number.NaN,
        p95: Number.NaN,
        p99: loadLatency.p99,
        max: Number.NaN,
        avg: Number.NaN,
      },
      errorRate: undefined,
      baselineP99Ms: baselineLatency.p99,
      verdict:
        degradation === null || !hostReadiness.ready
          ? "N/A"
          : degradation.degradation_pct <= degradationLimit
            ? "PASS"
            : "FAIL",
      note:
        degradation === null
          ? "本次运行没有同时包含对照段与负载段，无劣化结论"
          : `对照段 p99=${degradation.baseline_p99_ms}ms → 负载段 p99=${degradation.load_p99_ms}ms，` +
            `劣化 ${degradation.degradation_pct}%（上限 ${degradationLimit}%）` +
            (hostReadiness.ready ? "" : "；但主机无余量，本轮结论不作数"),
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
      steady: {
        tenant_count: tenants.length,
        agent_count: steadyAgents.length,
        baseline_rate: STEADY_BASELINE_RATE,
        baseline_duration: STEADY_BASELINE_DURATION,
        load_rate: STEADY_LOAD_RATE,
        load_duration: STEADY_LOAD_DURATION,
        degradation_limit_pct: degradationLimit,
        degradation,
        baseline_samples: baselineCount,
        load_samples: loadCount,
        recorded_calls: recordedTotal,
        requested_calls: requestedTotal,
        successful_calls: successfulTotal,
        transport_failures: transportTotal,
        platform_rejected: platformRejected,
        per_tenant_calls: perTenantCalls,
      },
      host_readiness: {
        free_memory_ratio: hostReadiness.freeMemoryRatio,
        cpu_busy_ratio: hostReadiness.cpuBusyRatio,
        ready: hostReadiness.ready,
        reasons: hostReadiness.reasons,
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
    stopRedis();
    stopDatabase();
    if (keyDir !== null) {
      rmSync(keyDir, { recursive: true, force: true });
    }
  }

  const failed = results.filter((r) => r.status === "FAIL");
  const skipped = results.filter((r) => r.status === "SKIP");
  logger.info(
    {
      total: results.length,
      failed: failed.length,
      skipped: skipped.length,
      cases: results.map((r) => `${r.id}:${r.status}`),
    },
    "容量实测结论",
  );
  console.log(renderReport(JSON.parse(readFileSync(join(RESULTS_DIR, "verdict.json"), "utf8"))));
  // SKIP **不计入失败**：它的含义是"这一轮判不出结论"，不是"平台不达标"。
  // 但只要存在 SKIP，报告里必须写明"哪些结论不作数"——见 renderReport。
  return failed.length === 0 ? 0 : 1;
}

/** 人读的报告。 */
function renderReport(report: {
  generated_at: string;
  environment: Record<string, unknown>;
  baselines: Record<string, Baseline | undefined>;
  steady?: {
    tenant_count: number;
    agent_count: number;
    baseline_rate: number;
    baseline_duration: string;
    load_rate: number;
    load_duration: string;
    degradation_limit_pct: number;
    degradation: {
      baseline_p99_ms: number;
      load_p99_ms: number;
      degradation_pct: number;
      max_degradation_pct: number;
      passed: boolean;
    } | null;
    baseline_samples: number;
    load_samples: number;
    recorded_calls: number;
    requested_calls: number;
    successful_calls: number;
    transport_failures: number;
    platform_rejected: number;
    per_tenant_calls: readonly string[];
  };
  measurements: readonly Measurement[];
  cases: readonly CheckResult[];
  host_readiness?: {
    free_memory_ratio: number;
    cpu_busy_ratio: number;
    ready: boolean;
    reasons: readonly string[];
  };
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
  // **结论不作数**的横幅必须放在最前面——读报告的人先看这一行。
  const skippedCases = report.cases.filter((item) => item.status === "SKIP");
  if (skippedCases.length > 0) {
    lines.push("");
    lines.push(
      `> **⚠ 本轮有 ${skippedCases.length} 条断言判不出结论（SKIP）：${skippedCases.map((item) => item.id).join("、")}**`,
    );
    lines.push(">");
    if (report.host_readiness !== undefined && !report.host_readiness.ready) {
      lines.push(
        "> **压测主机无余量**（下详），本轮的时延与错误率反映的是**主机**而不是**平台**；",
      );
      lines.push("> 这些数字**不得**作为平台性能结论，也**不得**作为 M5-3 / RL-06 的验收证据。");
    }
    lines.push(">");
    lines.push(
      "> 复测方式：换一台有余量的机器（或关掉占资源的进程）后重跑 `capacity.live-check.ts`。",
    );
  }
  lines.push("");
  lines.push("## 判定项");
  lines.push("");
  lines.push("| 指标 | 口径来源 | 样本 | p50 | p95 | p99 | 错误率 | 基线 p99 | 判定 |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const item of report.measurements) {
    lines.push(
      `| ${item.name} | ${item.source} | ${item.latency.count} | ${fmt(item.latency.p50)} | ${fmt(item.latency.p95)} | ${fmt(item.latency.p99)} | ${item.errorRate == null ? "—" : item.errorRate.toFixed(4)} | ${item.baselineP99Ms == null ? "—" : `${item.baselineP99Ms} ms`} | **${item.verdict}** |`,
    );
  }
  lines.push("");
  for (const item of report.measurements) {
    lines.push(`- ${item.name}：${item.note}`);
  }
  if (report.steady !== undefined) {
    const steady = report.steady;
    lines.push("");
    lines.push("## 稳态劣化（M5-3 / RL-06）");
    lines.push("");
    lines.push(
      `- 数据集：**${steady.tenant_count} 租户 / ${steady.agent_count} 智能体**（每租户独立令牌）`,
    );
    lines.push(
      `- 对照段：${steady.baseline_rate}/s × ${steady.baseline_duration}（${steady.baseline_samples} 条样本）` +
        ` → 负载段：${steady.load_rate}/s × ${steady.load_duration}（${steady.load_samples} 条样本）`,
    );
    if (steady.degradation === null) {
      lines.push("- 劣化：**本次运行不构成劣化结论**（没有同时跑对照段与负载段）");
    } else {
      lines.push(
        `- 劣化：p99 ${steady.degradation.baseline_p99_ms}ms → ${steady.degradation.load_p99_ms}ms = ` +
          `**${steady.degradation.degradation_pct}%**（上限 ${steady.degradation_limit_pct}%，` +
          `${steady.degradation.passed ? "PASS" : "FAIL"}）`,
      );
    }
    lines.push(
      `- 流水对账：落库 ${steady.recorded_calls} 条 / 成功 ${steady.successful_calls} 条 / k6 请求 ${steady.requested_calls} 条` +
        `（传输层失败 ${steady.transport_failures} 条 = 请求没到平台；平台拒绝 ${steady.platform_rejected} 条 = 平台明确拒了）`,
    );
    lines.push(`- 每租户落库：${steady.per_tenant_calls.join(" ")}`);
  }
  if (report.host_readiness !== undefined) {
    const readiness = report.host_readiness;
    lines.push("");
    lines.push("## 压测主机余量（CAP-LIVE-19）");
    lines.push("");
    lines.push(
      `- 空闲物理内存：**${(readiness.free_memory_ratio * 100).toFixed(1)}%**（下限 ${(HOST_MIN_FREE_MEMORY_RATIO * 100).toFixed(0)}%）`,
    );
    lines.push(
      `- CPU 采样占用：**${(readiness.cpu_busy_ratio * 100).toFixed(1)}%**（上限 ${(HOST_MAX_CPU_BUSY_RATIO * 100).toFixed(0)}%）`,
    );
    lines.push(
      `- 结论：**${readiness.ready ? "主机有余量，本轮时延结论成立" : "主机无余量，本轮时延结论不作数"}**` +
        (readiness.reasons.length > 0 ? `（${readiness.reasons.join("；")}）` : ""),
    );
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
      `| ${item.id} | ${item.name} | ${item.status} | ${item.detail.replace(/\|/g, "\\|")} |`,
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

/**
 * 把 NaN 归一成 undefined。
 *
 * 为什么需要它：`JSON.stringify` 把 NaN 序列化成 **null**（不是 `undefined`），
 * 于是写进 `verdict.json` 的错误率会变成 `null`，渲染报告时
 * `item.errorRate.toFixed(4)` 就会在 `null` 上炸掉——
 * 报错点在**最后一步渲染**，把前面所有的实测数字都拖没了。
 */
function finiteOrUndefined(value: number): number | undefined {
  return Number.isFinite(value) ? value : undefined;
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
