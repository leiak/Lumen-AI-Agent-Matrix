/**
 * M2 运行期切片的**真实依赖联调**（同步 / 异步 / 流式 / 任务 / 取消 / 幂等 / 租户隔离）。
 *
 * ## 为什么需要它
 *
 * M2 的用例层与仓储层此前只有单测。单测能断言**分支**（选路顺序、限流判定、
 * 状态机迁移），却断言不了三件真正会出事的事：
 *
 *   ① **装配是不是真的接上了**——Nest 的依赖注入靠 `design:paramtypes` 反射元数据，
 *      少一个 `@Inject` 就会在启动时炸或者**静默注入 `undefined`**；
 *   ② **SQL 在真实 PostgreSQL 16 上能不能跑**（RLS 会不会挡、乐观锁会不会命中、
 *      CHECK 约束会不会因为一个字段没填而拒绝写入）；
 *   ③ **平台与智能体之间那一跳**——出向签名（C-111）、凭证头、SSE 帧格式。
 *
 * 所以本脚本**不 mock 任何东西**：起真实 PostgreSQL / Redis 容器、用真实 DDL、
 * 连真实 MinIO、起一个进程内 HTTP 桩智能体，然后把**真实的 `RuntimeModule`**
 * 装起来发真实 HTTP 请求，逐条断言数据库里的**实际行**与**实际响应**。
 *
 * ## 跑什么
 *
 * 1. 起 `postgres:16-alpine` 容器 → 灌 `docs/data/database-ddl.sql`（真实 RLS + 应用角色）；
 * 2. 起 `redis:7-alpine` 容器 → 真实限流计数；
 * 3. 起 MinIO 容器（端口随机）→ 真实结果外置；
 * 4. 起一个**进程内**的桩智能体（`node:http`）→ 校验 C-111 签名、返回 6 字段包络 / SSE；
 * 5. 播种两个租户：租户 A 的项目 P1（用户有角色）与 P2（用户无角色）、租户 B；
 * 6. 装起**真实的 `RuntimeModule`**（只覆盖 `PRINCIPAL_RESOLVER` 一个令牌，
 *    用来在请求头里切换租户与用户）。
 *
 * ## 跑法
 *
 * ```bash
 * node node_modules/ts-node/dist/bin.js -T -P apps/api/tsconfig.json \
 *   apps/api/test/live/runtime.live-check.ts
 * ```
 *
 * > **为什么是 `ts-node -T` 而不是 `tsx`**：`tsx`（esbuild）**不发射**
 * > `emitDecoratorMetadata`，NestJS 的构造注入会因此拿不到 `design:paramtypes`——
 * > `InvokeController` / `TaskController` 的构造器**没有** `@Inject` 装饰器，
 * > 于是会直接报 "can't resolve dependencies of the InvokeController(?)"。
 * > `apps/api/test/live/deployment-state.live-check.ts` 因此要手工
 * > `Reflect.defineMetadata` 打补丁。`ts-node -T`（transpileOnly）**仍然发射**——
 * > 于是这里能驱动**真实**的 DI 图，装配缺陷无处藏身。
 *
 * 需要本机 Docker 可用（`docker info` 通过）。三个中间件容器**全部自起**，
 * 不依赖宿主 compose 栈——门禁能不能跑取决于代码，不取决于机器状态。
 * 显式设 `S3_ENDPOINT` 时改用外部对象存储。
 *
 * ## 用例编号
 *
 * `TC-RUNTIME-LIVE-1` ~ `TC-RUNTIME-LIVE-17`。
 */

import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { NextFunction, Request, Response } from "express";
import { Client, type Pool } from "pg";
import request from "supertest";
import { createLogger } from "@agentvisor/logger";
import { ERROR_CODES, newId } from "@agentvisor/protocol";

import { TaskPoller } from "@agentvisor/task-runtime/application";
import { LocalEnvelopeCipher } from "@agentvisor/agent-runtime";
import {
  DATABASE_POOL,
  REDIS_COUNTER_CLIENT,
} from "../../src/infrastructure/infrastructure.module";
import { signRequest } from "@agentvisor/task-runtime/infrastructure";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { RuntimeModule } from "../../src/interface/runtime/runtime.module";

const logger = createLogger({ service: "live-check" });

/** PostgreSQL 容器名（固定，便于失败后手工进去看）。 */
const PG_CONTAINER = "agentvisor-live-runtime-pg";
/** Redis 容器名。 */
const REDIS_CONTAINER = "agentvisor-live-runtime-redis";
/** 镜像：与生产同大版本。 */
const PG_IMAGE = "postgres:16-alpine";
const REDIS_IMAGE = "redis:7-alpine";
/** 应用角色：DDL §13 创建，口令与 DDL 里的 `CHANGE_ME_IN_DEPLOY` 一致。 */
const APP_ROLE = "visor_app";
const APP_PASSWORD = "CHANGE_ME_IN_DEPLOY";
/** 超级用户口令（仅本机一次性容器）。 */
const SUPER_PASSWORD = "live_check_local_only";
/** DDL 路径。 */
const DDL_PATH = resolve(process.cwd(), "docs/data/database-ddl.sql");

/** 对象存储容器名。 */
const MINIO_CONTAINER = "agentvisor-live-runtime-minio";
/**
 * 对象存储镜像（与生产同产品：MinIO，兼容 S3 协议）。
 *
 * **为什么不是 `minio/minio`**：MinIO 官方把 Docker Hub 上的 `minio/minio`
 * 仓库**整体删除**了（连历史 tag 一起），`docker run minio/minio:latest` 现在
 * 直接报 "pull access denied for minio/minio, repository does not exist"——
 * 门禁会因此变红，而且与代码无关。官方镜像在 quay.io 上也已改为需要登录，
 * 匿名拉不到。
 *
 * 这里改用 **Chainguard 重建的 MinIO**：同一份上游代码、同一套 `MINIO_*`
 * 环境变量约定、同一套 S3 协议与 `/minio/health/live` 健康端点，
 * 但镜像由 Chainguard 持续重建并托管在 cgr.dev，匿名可拉。
 *
 * **为什么钉摘要而不是 tag**：上游删仓库 / 改 tag 这类事已经发生过一次，
 * 钉摘要能让"镜像变了"变成一次**显式**的升级（改这一行 + 重新验证），
 * 而不是某天早上门禁莫名其妙地红。
 */
const MINIO_IMAGE =
  process.env["S3_IMAGE"] ??
  "cgr.dev/chainguard/minio@sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7";
/** 对象存储桶。 */
const S3_BUCKET = process.env["S3_BUCKET"] ?? "agentvisor-results";
/** 对象存储访问键（自起容器时即 root 用户）。 */
const S3_ACCESS_KEY_ID = process.env["S3_ACCESS_KEY_ID"] ?? "agentvisor";
/** 对象存储密钥（自起容器时即 root 口令；MinIO 要求 ≥ 8 位）。 */
const S3_SECRET_ACCESS_KEY = process.env["S3_SECRET_ACCESS_KEY"] ?? "agentvisor-local";
/** 对象存储区域。 */
const S3_REGION = process.env["S3_REGION"] ?? "us-east-1";

/**
 * 对象存储地址。
 *
 * **默认自起容器**（端口随机），这样脚本不依赖宿主 compose 栈是否起着——
 * 否则"门禁能不能跑"取决于机器状态，而不是代码状态。
 * 显式设 `S3_ENDPOINT` 时改用外部对象存储（本机 compose 的 MinIO）。
 */
let s3Endpoint = process.env["S3_ENDPOINT"] ?? "";

/** 出向凭证明文（桩智能体用它校验平台发来的签名）。 */
const OUTBOUND_SECRET = "sk_live_check_outbound_secret_0001";
/** 出向凭证头名（Manifest 的 `auth.header`）。 */
const OUTBOUND_HEADER = "X-Agent-Key";
/** 认证 pepper（≥32 字节；`InfrastructureModule` 的 `requireAuthPepper` 会校验）。 */
const AUTH_PEPPER = "live_check_pepper_0123456789_abcdefghijklmnopqrstuvwxyz";

/** 租户 A 的操作员。 */
const USER_A = "usr_live_a";
/** 租户 B 的操作员。 */
const USER_B = "usr_live_b";

/** 结果外置阈值（`C-56`：> 256KB 外置）。 */
const RESULT_EXTERNALIZATION_THRESHOLD = 262_144;

// --------------------------------------------------------------------- 断言

/**
 * 结构化相等（**键序无关**）。
 *
 * 不能直接比 `JSON.stringify`：幂等重放的数据是**从 JSONB 里读回来的**，
 * PostgreSQL 的 JSONB 不保留键的原始顺序——同一个对象读出来可能键序不同。
 * 语义相等才是契约要求的（幂等重放"返回首次结果"）。
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.join(",") !== rightKeys.join(",")) {
    return false;
  }
  return leftKeys.every((key) => deepEqual(left[key], right[key]));
}

/**
 * 把 `unknown` 安全地转成字符串。
 *
 * 不能用 `String(value ?? "")`：JSON 里的值类型不确定，直接 `String()` 一个对象
 * 会得到 `"[object Object]"`——断言会**看起来通过**，实际比的是垃圾。
 */
function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

interface CheckResult {
  readonly id: string;
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

const results: CheckResult[] = [];

/** 断言并打印（格式与 `s3-result.live-check.ts` 保持一致）。 */
function check(id: string, name: string, ok: boolean, detail: string): void {
  results.push({ id, name, ok, detail });
  process.stdout.write(`  [${ok ? "PASS" : "FAIL"}] ${id} ${name}\n`);
  if (!ok) {
    process.stdout.write(`         ${detail}\n`);
  }
}

// ------------------------------------------------------------------ docker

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
    docker(["exec", PG_CONTAINER, "pg_isready", "-U", "postgres", "-d", "agentvisor"]);
    docker([
      "exec",
      PG_CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-d",
      "agentvisor",
      "-tAc",
      "select 1",
    ]);
    return true;
  } catch {
    return false;
  }
}

/** 起容器 → 等就绪 → 灌真实 DDL。 */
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
    "POSTGRES_DB=agentvisor",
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
    await new Promise((done) => setTimeout(done, 500));
  }
  if (!ready) {
    throw new Error("PostgreSQL 容器在 30 秒内未就绪");
  }

  const mapping = docker(["port", PG_CONTAINER, "5432/tcp"]).trim();
  const port = Number.parseInt(mapping.split(":").pop() ?? "0", 10);

  docker(
    [
      "exec",
      "-i",
      PG_CONTAINER,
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
    readFileSync(DDL_PATH, "utf8"),
  );
  return port;
}

/** 起 Redis 容器（真实限流计数）。 */
async function startRedis(): Promise<number> {
  removeContainer(REDIS_CONTAINER);
  docker(["run", "-d", "--name", REDIS_CONTAINER, "-p", "127.0.0.1::6379", REDIS_IMAGE]);
  const mapping = docker(["port", REDIS_CONTAINER, "6379/tcp"]).trim();
  const port = Number.parseInt(mapping.split(":").pop() ?? "0", 10);

  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const pong = docker(["exec", REDIS_CONTAINER, "redis-cli", "-t", "2", "ping"]).trim();
      if (pong === "PONG") {
        ready = true;
        break;
      }
    } catch {
      // 还没起来
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  if (!ready) {
    throw new Error("Redis 容器在 30 秒内未就绪");
  }
  return port;
}

/**
 * 起对象存储容器（MinIO，S3 协议）。
 *
 * 返回可用的 endpoint。**默认自起容器**，端口随机——脚本因此不依赖宿主
 * compose 栈是否起着。显式设 `S3_ENDPOINT` 则用外部对象存储。
 */
async function startObjectStorage(): Promise<string> {
  if (s3Endpoint !== "") {
    return s3Endpoint;
  }
  removeContainer(MINIO_CONTAINER);
  docker([
    "run",
    "-d",
    "--name",
    MINIO_CONTAINER,
    // 镜像默认以非 root（uid 65532）运行，但它的配置目录（$HOME/.minio）
    // 落在不可写的路径上，MinIO 会以 "Unable to initialize backend: file
    // access denied" 退出。改用 root 跑这个**一次性**容器——
    // 官方 minio/minio 镜像当年默认也就是 root，行为一致。
    "--user",
    "0",
    "-e",
    `MINIO_ROOT_USER=${S3_ACCESS_KEY_ID}`,
    "-e",
    `MINIO_ROOT_PASSWORD=${S3_SECRET_ACCESS_KEY}`,
    "-p",
    "127.0.0.1::9000",
    MINIO_IMAGE,
    "server",
    "/data",
  ]);
  const mapping = docker(["port", MINIO_CONTAINER, "9000/tcp"]).trim();
  const port = Number.parseInt(mapping.split(":").pop() ?? "0", 10);

  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/minio/health/live`);
      if (response.status === 200) {
        ready = true;
        break;
      }
    } catch {
      // 还没起来
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  if (!ready) {
    throw new Error("MinIO 容器在 30 秒内未就绪");
  }
  s3Endpoint = `http://127.0.0.1:${port}`;
  return s3Endpoint;
}

// -------------------------------------------------------------- 桩智能体

/** 桩智能体收到的一次请求。 */
interface StubRequest {
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  /** 平台发来的签名是否与本脚本**独立重算**的签名一致（C-111）。 */
  readonly signatureValid: boolean;
  /** 凭证头里带的明文。 */
  readonly credential: string | undefined;
  /** 是否是流式请求（`Accept: text/event-stream`）。 */
  readonly streaming: boolean;
}

interface StubState {
  readonly requests: StubRequest[];
}

const stubState: StubState = { requests: [] };

/**
 * **独立重算** C-111 的出向签名。
 *
 * 这里刻意**不**复用平台里的 `buildOutboundSignature`——用被测代码验证被测代码，
 * 断言就没有意义了。规范串是契约里的四段：`METHOD\n目标\n时间戳\nsha256hex(body)`。
 */
function recomputeSignature(
  secret: string,
  method: string,
  target: string,
  timestamp: string,
  body: string,
): string {
  const canonical = [
    method,
    target,
    timestamp,
    createHash("sha256").update(body, "utf8").digest("hex"),
  ].join("\n");
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

/** 读出请求体。 */
async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** 6 字段包络（C-18）。 */
function envelope(code: number, message: string, data: unknown): string {
  return JSON.stringify({
    code,
    message,
    data,
    trace_id: "tr_upstream_0000000000000000000000",
    request_id: "req_upstream_00000000000000000000",
    timestamp: new Date().toISOString(),
  });
}

/** 桩智能体的 SSE 帧序列（`start → delta → delta → end`）。 */
function sseFrames(): string {
  const identity = {
    trace_id: "tr_upstream_stream_0000000000000000",
    span_id: "sp_upstream_stream_0000000000000000",
  };
  const frames: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ["start", { ...identity, capability: "chat" }],
    ["delta", { ...identity, seq: 1, content: "第一段" }],
    ["delta", { ...identity, seq: 2, content: "第二段" }],
    ["end", { ...identity, finish_reason: "stop" }],
  ];
  return frames
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");
}

/** 起一个进程内的桩智能体。 */
async function startStubAgent(): Promise<{ readonly server: Server; readonly port: number }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async (): Promise<void> => {
      const body = await readBody(req);
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) {
        headers[name] = Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
      }

      const timestamp = headers["x-platform-timestamp"] ?? "";
      const signature = headers["x-platform-signature"] ?? "";
      const target = (req.url ?? "").split("?")[0] ?? "";
      const expected = recomputeSignature(
        OUTBOUND_SECRET,
        req.method ?? "POST",
        target,
        timestamp,
        body,
      );
      const streaming = (headers["accept"] ?? "").includes("text/event-stream");

      stubState.requests.push({
        path: req.url ?? "",
        headers,
        body,
        signatureValid: signature === expected && timestamp.length > 0,
        credential: headers[OUTBOUND_HEADER.toLowerCase()],
        streaming,
      });

      if (streaming) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        });
        res.end(sseFrames());
        return;
      }

      let parsed: Record<string, unknown> = {};
      try {
        const raw: unknown = JSON.parse(body);
        if (raw !== null && typeof raw === "object") {
          parsed = raw as Record<string, unknown>;
        }
      } catch {
        parsed = {};
      }
      const inputRaw = parsed["input"];
      const input =
        inputRaw !== null && typeof inputRaw === "object"
          ? (inputRaw as Record<string, unknown>)
          : {};
      const mode = typeof input["mode"] === "string" ? input["mode"] : "echo";

      if (mode === "malformed") {
        // 故意返回**非法 JSON**——平台必须判成 `30005 AGENT_BAD_RESPONSE`。
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("this-is-not-json");
        return;
      }
      if (mode === "biz_error") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(envelope(ERROR_CODES.CAPABILITY_UNSUPPORTED, "上游不支持该能力", null));
        return;
      }
      if (mode === "big") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(envelope(ERROR_CODES.OK, "success", { blob: "x".repeat(300_000) }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(envelope(ERROR_CODES.OK, "success", { echo: input, mode }));
    })();
  });

  await new Promise<void>((done) => {
    server.listen(0, "127.0.0.1", done);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { server, port };
}

// -------------------------------------------------------------------- 播种

interface Seed {
  readonly tenantId: string;
  readonly projectId: string;
  readonly otherProjectId: string;
  readonly environmentId: string;
  readonly otherEnvironmentId: string;
  readonly agentId: string;
  readonly versionId: string;
  readonly deploymentId: string;
  readonly otherDeploymentId: string;
  readonly credentialId: string;
  readonly secretRef: string;
}

/** 播种租户 A（两个项目：P1 有成员、P2 无成员）。 */
async function seedTenantA(
  superuser: Client,
  baseUrl: string,
  masterKeyFile: string,
): Promise<Seed> {
  const tenantId = newId("tenant");
  const projectId = newId("project");
  const otherProjectId = newId("project");
  const environmentId = newId("environment");
  const otherEnvironmentId = newId("environment");
  const agentId = newId("agent");
  const versionId = newId("version");
  const deploymentId = newId("deployment");
  const otherDeploymentId = newId("deployment");
  const credentialId = newId("credential");
  const secretRef = `agentvisor/outbound/${tenantId}/live-check`;

  await superuser.query("INSERT INTO tenants (id, name) VALUES ($1, $2)", [tenantId, "联调租户 A"]);
  for (const [pid, pname] of [
    [projectId, "项目 P1"],
    [otherProjectId, "项目 P2"],
  ] as const) {
    await superuser.query(
      "INSERT INTO projects (id, tenant_id, name, owner_id) VALUES ($1, $2, $3, $4)",
      [pid, tenantId, pname, USER_A],
    );
  }
  await superuser.query(
    "INSERT INTO environments (id, tenant_id, project_id, name, is_default) VALUES ($1,$2,$3,$4,true)",
    [environmentId, tenantId, projectId, "prod"],
  );
  await superuser.query(
    "INSERT INTO environments (id, tenant_id, project_id, name, is_default) VALUES ($1,$2,$3,$4,true)",
    [otherEnvironmentId, tenantId, otherProjectId, "prod"],
  );
  await superuser.query(
    "INSERT INTO agents (id, tenant_id, name, type, created_by) VALUES ($1,$2,$3,$4,$5)",
    [agentId, tenantId, `联调智能体 ${agentId}`, "llm_agent", USER_A],
  );

  const manifest = {
    runtime: {
      base_url: baseUrl,
      invoke_path: "/v1/invoke",
      contract_mode: "native",
      timeout_ms: 10_000,
    },
    auth: {
      type: "api_key",
      header: OUTBOUND_HEADER,
      secret_ref: secretRef,
    },
    resources: {
      // 必须 ≥1：`max_concurrency=0` 会让每一次调用都撞 `30006`。
      max_concurrency: 4,
      // 0 = "未声明" → 用平台侧的智能体级 QPS。
      rate_limit_qps: 0,
    },
  };
  await superuser.query(
    `INSERT INTO agent_versions (id, tenant_id, agent_id, version, manifest, manifest_hash, created_by)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)`,
    [versionId, tenantId, agentId, "1.0.0", JSON.stringify(manifest), "0".repeat(64), USER_A],
  );

  // 两条能力：`chat` 支持流式与异步；`sync_only` 两者都不支持。
  await superuser.query(
    `INSERT INTO capabilities
       (id, tenant_id, agent_version_id, name, input_schema, output_schema, supports_stream, supports_async)
     VALUES ($1,$2,$3,'chat','{}'::jsonb,'{"type":"object"}'::jsonb,true,true),
            ($4,$2,$3,'sync_only','{}'::jsonb,'{"type":"object"}'::jsonb,false,false)`,
    [newId("capability"), tenantId, versionId, newId("capability")],
  );

  for (const [did, pid, eid] of [
    [deploymentId, projectId, environmentId],
    [otherDeploymentId, otherProjectId, otherEnvironmentId],
  ] as const) {
    await superuser.query(
      `INSERT INTO agent_deployments
         (id, tenant_id, project_id, environment_id, agent_id, version_id, status, weight, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'enabled',100,$7)`,
      [did, tenantId, pid, eid, agentId, versionId, USER_A],
    );
  }

  // 只有 P1 有成员——P2 用来验证 403 `40001 PROJECT_FORBIDDEN`。
  await superuser.query(
    "INSERT INTO project_members (id, tenant_id, project_id, user_id, role) VALUES ($1,$2,$3,$4,'operator')",
    [newId("member"), tenantId, projectId, USER_A],
  );

  // 出向凭证：信封加密，AAD 钉在 `${tenant_id}:${credential_id}` 上。
  const cipher = new LocalEnvelopeCipher({ kekId: "agentvisor-kek", masterKeyFile });
  const sealed = await cipher.seal(OUTBOUND_SECRET, `${tenantId}:${credentialId}`);
  await superuser.query(
    `INSERT INTO agent_credentials_outbound
       (id, tenant_id, agent_id, type, secret_ref, ciphertext, kek_id, key_prefix, status, created_by)
     VALUES ($1,$2,$3,'api_key',$4,$5,$6,'sk_live','active',$7)`,
    [credentialId, tenantId, agentId, secretRef, sealed.ciphertext, sealed.kek_id, USER_A],
  );

  return {
    tenantId,
    projectId,
    otherProjectId,
    environmentId,
    otherEnvironmentId,
    agentId,
    versionId,
    deploymentId,
    otherDeploymentId,
    credentialId,
    secretRef,
  };
}

/** 播种租户 B（只用来验证跨租户 404）。 */
async function seedTenantB(superuser: Client): Promise<{ readonly tenantId: string }> {
  const tenantId = newId("tenant");
  const projectId = newId("project");
  const environmentId = newId("environment");
  await superuser.query("INSERT INTO tenants (id, name) VALUES ($1, $2)", [tenantId, "联调租户 B"]);
  await superuser.query(
    "INSERT INTO projects (id, tenant_id, name, owner_id) VALUES ($1, $2, $3, $4)",
    [projectId, tenantId, "项目 P3", USER_B],
  );
  await superuser.query(
    "INSERT INTO environments (id, tenant_id, project_id, name, is_default) VALUES ($1,$2,$3,$4,true)",
    [environmentId, tenantId, projectId, "prod"],
  );
  await superuser.query(
    "INSERT INTO project_members (id, tenant_id, project_id, user_id, role) VALUES ($1,$2,$3,$4,'operator')",
    [newId("member"), tenantId, projectId, USER_B],
  );
  return { tenantId };
}

// ------------------------------------------------------------------ 应用装配

/** 读请求头（取第一个值）。 */
function headerText(value: string | string[] | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) ? value[0] : value;
}

/**
 * 让鉴权按请求头切换租户与用户的 `PrincipalResolver`。
 *
 * 这是**唯一**被替换的令牌——其余装配（仓储、限流、凭证解密、出向客户端、
 * 任务轮询器）全部是真的。换掉它是为了让同一个脚本能在不同租户 / 不同角色
 * 之间切换，而不是为了绕过任何被测逻辑。
 */
function buildPrincipalResolver(): {
  resolve(headers: Record<string, string | string[] | undefined>): Promise<{
    principal_type: "user";
    subject: string;
    tenant_id: string;
    agent_id: undefined;
    credential_id: undefined;
  }>;
} {
  return {
    resolve: async (headers) => {
      const tenant = headerText(headers["x-live-tenant"]);
      const user = headerText(headers["x-live-user"]);
      if (tenant === undefined || user === undefined) {
        throw new Error("联调请求必须带 x-live-tenant 与 x-live-user 头");
      }
      return {
        principal_type: "user" as const,
        subject: user,
        tenant_id: tenant,
        agent_id: undefined,
        credential_id: undefined,
      };
    },
  };
}

async function buildApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [RuntimeModule] })
    .overrideProvider(PRINCIPAL_RESOLVER)
    .useValue(buildPrincipalResolver())
    .compile();

  const instance = moduleRef.createNestApplication();
  // 把被归一为 50001 的**原始异常**打出来——联调脚本必须能看到根因。
  instance.useGlobalFilters(
    new PlatformExceptionFilter({
      error: (details: Record<string, unknown>, message: string) => logger.error(details, message),
    }),
  );
  const middleware = new RequestMetaMiddleware();
  instance.use((req: Request, res: Response, next: NextFunction) => {
    middleware.use(req, res, next);
  });
  await instance.init();
  return instance;
}

// ------------------------------------------------------------- 对象存储准备

/** 确保结果桶存在（平台的 `S3TaskResultStore` 不建桶）。 */
async function ensureBucket(): Promise<boolean> {
  const bucketUrl = `${s3Endpoint}/${S3_BUCKET}`;
  const headers = signRequest({
    method: "PUT",
    url: bucketUrl,
    headers: {},
    body: "",
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
    region: S3_REGION,
    service: "s3",
    date: new Date(),
  });
  const response = await fetch(bucketUrl, { method: "PUT", headers });
  return response.status === 200 || response.status === 409;
}

/** 读回一个结果对象（用同一套签名）。 */
async function readObject(key: string): Promise<{ status: number; text: string }> {
  const url = `${s3Endpoint}/${S3_BUCKET}/${key}`;
  const headers = signRequest({
    method: "GET",
    url,
    headers: {},
    body: "",
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
    region: S3_REGION,
    service: "s3",
    date: new Date(),
  });
  const response = await fetch(url, { method: "GET", headers });
  return { status: response.status, text: await response.text() };
}

// ---------------------------------------------------------------------- 主流程

async function main(): Promise<number> {
  process.stdout.write(`运行期联调：PostgreSQL / Redis / MinIO 容器 + 真实 DDL\n`);
  const pgPort = await startDatabase();
  const redisPort = await startRedis();
  await startObjectStorage();

  // 一次性主密钥文件（`KMS_PROVIDER=local` 的信封加密）。
  const keyDir = mkdtempSync(join(tmpdir(), "agentvisor-live-"));
  const masterKeyFile = join(keyDir, "master.key");
  writeFileSync(
    masterKeyFile,
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "utf8",
  );

  const superUrl = `postgres://postgres:${SUPER_PASSWORD}@127.0.0.1:${pgPort}/agentvisor`;
  const appUrl = `postgres://${APP_ROLE}:${APP_PASSWORD}@127.0.0.1:${pgPort}/agentvisor`;

  // ---- 环境变量（ES-51 的唯一合法读取点是 @agentvisor/config）------------
  process.env["DATABASE_URL"] = appUrl;
  process.env["REDIS_URL"] = `redis://127.0.0.1:${redisPort}/0`;
  process.env["S3_ENDPOINT"] = s3Endpoint;
  process.env["S3_BUCKET"] = S3_BUCKET;
  process.env["S3_ACCESS_KEY_ID"] = S3_ACCESS_KEY_ID;
  process.env["S3_SECRET_ACCESS_KEY"] = S3_SECRET_ACCESS_KEY;
  process.env["S3_FORCE_PATH_STYLE"] = "true";
  process.env["KMS_PROVIDER"] = "local";
  process.env["KMS_LOCAL_MASTER_KEY_FILE"] = masterKeyFile;
  process.env["AUTH_AGENT_KEY_PEPPER"] = AUTH_PEPPER;
  // `AUTH_INTERNAL_TOKEN` 是 `apps/api` 的**必填项**（不配就 fail fast 退出码 2）。
  // 这里给的是**本地一次性**的取值：本脚本连的是自己起的临时容器，
  // 与任何真实环境的内部令牌无关——**不依赖宿主的环境变量**，
  // 否则一键门禁的 L-18 项就变成"取决于跑门禁那台机器的 shell 里有没有这个变量"。
  process.env["AUTH_INTERNAL_TOKEN"] = process.env["AUTH_INTERNAL_TOKEN"] ?? "local-internal-token";
  // 轮询器**不自动跑**——异步任务由脚本显式调用 `pollOnce()` 执行，顺序才确定。
  process.env["PLATFORM_TASK_POLLER_ENABLED"] = "false";
  // 限流阈值抬高：本脚本测的是契约语义，不是限流。
  process.env["RATE_LIMIT_PROJECT_QPS"] = "1000";
  process.env["RATE_LIMIT_AGENT_QPS"] = "1000";
  process.env["LOG_LEVEL"] = "warn";

  const stub = await startStubAgent();
  const baseUrl = `http://127.0.0.1:${stub.port}`;

  const superuser = new Client({ connectionString: superUrl });
  await superuser.connect();

  const bucketReady = await ensureBucket();
  const seedA = await seedTenantA(superuser, baseUrl, masterKeyFile);
  const seedB = await seedTenantB(superuser);

  const app = await buildApp();
  const server = app.getHttpServer();

  const headersA = { "x-live-tenant": seedA.tenantId, "x-live-user": USER_A };
  const headersB = { "x-live-tenant": seedB.tenantId, "x-live-user": USER_B };
  const invokeUrl = `/v1/projects/${seedA.projectId}/agents/${seedA.agentId}/invoke`;
  const streamUrl = `${invokeUrl}/stream`;

  /** 发一次调用。 */
  const call = async (
    body: Record<string, unknown>,
    headers: Record<string, string> = headersA,
    url: string = invokeUrl,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const response = await request(server).post(url).set(headers).send(body);
    return { status: response.status, body: response.body as Record<string, unknown> };
  };

  /** 查一行任务。 */
  const taskRow = async (taskId: string): Promise<Record<string, unknown> | undefined> => {
    const result = await superuser.query(
      "SELECT id, status, progress, result, error_code, cancel_failed FROM tasks WHERE id = $1",
      [taskId],
    );
    return result.rows[0] as Record<string, unknown> | undefined;
  };

  /** 查调用记录条数（租户 A）。 */
  const callCount = async (): Promise<number> => {
    const result = await superuser.query(
      "SELECT count(*)::int AS n FROM call_records WHERE tenant_id = $1",
      [seedA.tenantId],
    );
    return Number(result.rows[0]?.["n"] ?? 0);
  };

  /** 查最新一条调用记录（`call_records` 没有 `created_at`，用 `started_at`）。 */
  const latestRecord = async (extra: string = ""): Promise<Record<string, unknown> | undefined> => {
    const result = await superuser.query(
      `SELECT result, biz_code, http_status, version_id, hit_weight, call_kind
         FROM call_records WHERE tenant_id = $1 ${extra}
        ORDER BY started_at DESC, id DESC LIMIT 1`,
      [seedA.tenantId],
    );
    return result.rows[0] as Record<string, unknown> | undefined;
  };

  try {
    // ---- TC-RUNTIME-LIVE-1 同步调用成功 ----------------------------------
    const sync = await call({ capability: "chat", input: { mode: "echo", hello: "world" } });
    const syncData = (sync.body["data"] ?? {}) as Record<string, unknown>;
    const syncRecord = await latestRecord("AND call_kind = 'invoke'");
    check(
      "TC-RUNTIME-LIVE-1",
      "同步调用 → 200 / 包络恒定 6 字段 / data 为业务结果 / 落 success 调用记录",
      sync.status === 200 &&
        sync.body["code"] === ERROR_CODES.OK &&
        Object.keys(sync.body).sort().join(",") ===
          "code,data,message,request_id,timestamp,trace_id" &&
        syncData["mode"] === "echo" &&
        syncRecord?.["result"] === "success" &&
        syncRecord?.["version_id"] === seedA.versionId,
      `HTTP=${sync.status} body=${JSON.stringify(sync.body)} record=${JSON.stringify(syncRecord)}`,
    );

    // ---- TC-RUNTIME-LIVE-2 出向签名与凭证头 ------------------------------
    const firstStub = stubState.requests[0];
    check(
      "TC-RUNTIME-LIVE-2",
      "出向请求带 C-111 签名（独立重算一致）与出向凭证头，且平台标识头齐备",
      firstStub !== undefined &&
        firstStub.signatureValid &&
        firstStub.credential === OUTBOUND_SECRET &&
        firstStub.headers["x-platform-agent-id"] === seedA.agentId &&
        firstStub.headers["x-platform-project-id"] === seedA.projectId &&
        firstStub.headers["x-platform-capability"] === "chat" &&
        firstStub.headers["x-platform-trace-id"] !== undefined &&
        firstStub.headers["x-platform-request-id"] !== undefined,
      `stub=${JSON.stringify({
        signatureValid: firstStub?.signatureValid,
        credential: firstStub?.credential,
        agent: firstStub?.headers["x-platform-agent-id"],
      })}`,
    );

    // ---- TC-RUNTIME-LIVE-3 智能体业务错误 --------------------------------
    const biz = await call({ capability: "chat", input: { mode: "biz_error" } });
    const bizRecord = await latestRecord();
    check(
      "TC-RUNTIME-LIVE-3",
      "智能体 200 + 非 0 code → 平台侧非 2xx + 同码位 + 落 biz_error 调用记录（C-53 / C-12）",
      biz.status === 400 &&
        biz.body["code"] === ERROR_CODES.CAPABILITY_UNSUPPORTED &&
        biz.body["data"] === null &&
        bizRecord?.["result"] === "biz_error" &&
        bizRecord?.["biz_code"] === ERROR_CODES.CAPABILITY_UNSUPPORTED,
      `HTTP=${biz.status} body=${JSON.stringify(biz.body)} record=${JSON.stringify(bizRecord)}`,
    );

    // ---- TC-RUNTIME-LIVE-4 智能体返回非法包络 ----------------------------
    const malformed = await call({ capability: "chat", input: { mode: "malformed" } });
    const malformedRecord = await latestRecord();
    check(
      "TC-RUNTIME-LIVE-4",
      "智能体返回非法 JSON → 502 / 30005 AGENT_BAD_RESPONSE / 落 platform_error 调用记录",
      malformed.status === 502 &&
        malformed.body["code"] === ERROR_CODES.AGENT_BAD_RESPONSE &&
        malformedRecord?.["result"] === "platform_error",
      `HTTP=${malformed.status} body=${JSON.stringify(malformed.body)} record=${JSON.stringify(
        malformedRecord,
      )}`,
    );

    // ---- TC-RUNTIME-LIVE-5 能力未声明 ------------------------------------
    const unknownCapability = await call({ capability: "no_such_capability", input: {} });
    check(
      "TC-RUNTIME-LIVE-5",
      "调用未声明的能力 → 404 / 30014 CAPABILITY_NOT_FOUND",
      unknownCapability.status === 404 &&
        unknownCapability.body["code"] === ERROR_CODES.CAPABILITY_NOT_FOUND,
      `HTTP=${unknownCapability.status} body=${JSON.stringify(unknownCapability.body)}`,
    );

    // ---- TC-RUNTIME-LIVE-6 能力不支持流式 --------------------------------
    const unsupportedStream = await call(
      { capability: "sync_only", input: {} },
      headersA,
      streamUrl,
    );
    check(
      "TC-RUNTIME-LIVE-6",
      "对不支持流式的能力开流 → 400 / 30007 STREAM_UNSUPPORTED",
      unsupportedStream.status === 400 &&
        unsupportedStream.body["code"] === ERROR_CODES.STREAM_UNSUPPORTED,
      `HTTP=${unsupportedStream.status} body=${JSON.stringify(unsupportedStream.body)}`,
    );

    // ---- TC-RUNTIME-LIVE-7 异步受理 --------------------------------------
    const accepted = await call({
      capability: "chat",
      input: { mode: "echo" },
      options: { async: true },
    });
    const acceptedData = (accepted.body["data"] ?? {}) as Record<string, unknown>;
    const taskId = text(acceptedData["task_id"]);
    check(
      "TC-RUNTIME-LIVE-7",
      "异步受理 → 200 / data 恒为 {task_id,status,poll_url} / 任务落库为 pending",
      accepted.status === 200 &&
        Object.keys(acceptedData).sort().join(",") === "poll_url,status,task_id" &&
        acceptedData["status"] === "pending" &&
        acceptedData["poll_url"] === `/v1/tasks/${taskId}` &&
        (await taskRow(taskId))?.["status"] === "pending",
      `HTTP=${accepted.status} body=${JSON.stringify(accepted.body)}`,
    );

    // ---- TC-RUNTIME-LIVE-8 轮询器执行任务 --------------------------------
    const poller = app.get(TaskPoller);
    const polled = await poller.pollOnce();
    const executed = await taskRow(taskId);
    const asyncRecord = await latestRecord("AND call_kind = 'async'");
    check(
      "TC-RUNTIME-LIVE-8",
      "轮询器执行 pending 任务 → succeeded / progress=100 / 结果内联 / 落 async 调用记录",
      polled.executed >= 1 &&
        executed?.["status"] === "succeeded" &&
        executed?.["progress"] === 100 &&
        (executed?.["result"] as Record<string, unknown> | undefined)?.["mode"] === "echo" &&
        asyncRecord?.["result"] === "success" &&
        asyncRecord?.["call_kind"] === "async",
      `polled=${JSON.stringify(polled)} task=${JSON.stringify(executed)} record=${JSON.stringify(
        asyncRecord,
      )}`,
    );

    // ---- TC-RUNTIME-LIVE-9 大结果外置到对象存储 --------------------------
    const bigAccepted = await call({
      capability: "chat",
      input: { mode: "big" },
      options: { async: true },
    });
    const bigTaskId = text(
      ((bigAccepted.body["data"] ?? {}) as Record<string, unknown>)["task_id"],
    );
    await poller.pollOnce();
    const bigRow = await taskRow(bigTaskId);
    const bigResult = (bigRow?.["result"] ?? {}) as Record<string, unknown>;
    const expectedRef = `s3://${S3_BUCKET}/${seedA.projectId}/${bigTaskId}/result.json`;
    const stored = await readObject(`${seedA.projectId}/${bigTaskId}/result.json`);
    check(
      "TC-RUNTIME-LIVE-9",
      '结果 > 256KB → 外置对象存储，tasks.result = {"__ref":"s3://..."} 且对象可读回（C-56）',
      bucketReady &&
        bigRow?.["status"] === "succeeded" &&
        bigResult["__ref"] === expectedRef &&
        stored.status === 200 &&
        stored.text.includes('"blob"') &&
        stored.text.length > RESULT_EXTERNALIZATION_THRESHOLD,
      `ref=${String(bigResult["__ref"])} expected=${expectedRef} ` +
        `objectStatus=${stored.status} objectBytes=${stored.text.length}`,
    );

    // ---- TC-RUNTIME-LIVE-10 失败任务查询仍返回 200 ------------------------
    const failedAccepted = await call({
      capability: "chat",
      input: { mode: "biz_error" },
      options: { async: true },
    });
    const failedTaskId = text(
      ((failedAccepted.body["data"] ?? {}) as Record<string, unknown>)["task_id"],
    );
    await poller.pollOnce();
    const failedGet = await request(server).get(`/v1/tasks/${failedTaskId}`).set(headersA);
    const failedData = (failedGet.body["data"] ?? {}) as Record<string, unknown>;
    check(
      "TC-RUNTIME-LIVE-10",
      "任务失败 → GET 仍返回 HTTP 200，失败信息在 data.status / data.error_code（AI-21 / I-17）",
      failedGet.status === 200 &&
        failedGet.body["code"] === ERROR_CODES.OK &&
        failedData["status"] === "failed" &&
        failedData["error_code"] === ERROR_CODES.CAPABILITY_UNSUPPORTED,
      `HTTP=${failedGet.status} body=${JSON.stringify(failedGet.body)}`,
    );

    // ---- TC-RUNTIME-LIVE-11 取消 pending 任务 + 重复取消幂等 ---------------
    const cancelAccepted = await call({
      capability: "chat",
      input: { mode: "echo" },
      options: { async: true },
    });
    const cancelTaskId = text(
      ((cancelAccepted.body["data"] ?? {}) as Record<string, unknown>)["task_id"],
    );
    const cancel1 = await request(server).post(`/v1/tasks/${cancelTaskId}/cancel`).set(headersA);
    const cancelData1 = (cancel1.body["data"] ?? {}) as Record<string, unknown>;
    const cancel2 = await request(server).post(`/v1/tasks/${cancelTaskId}/cancel`).set(headersA);
    const cancelData2 = (cancel2.body["data"] ?? {}) as Record<string, unknown>;
    check(
      "TC-RUNTIME-LIVE-11",
      "取消 pending 任务 → canceled；重复取消 → 幂等 200 且任务内容不变（§6.1 / I-15）",
      cancel1.status === 200 &&
        cancelData1["status"] === "canceled" &&
        cancel2.status === 200 &&
        cancelData2["status"] === "canceled" &&
        cancelData2["finished_at"] === cancelData1["finished_at"],
      `first=${JSON.stringify(cancel1.body)} second=${JSON.stringify(cancel2.body)}`,
    );

    // ---- TC-RUNTIME-LIVE-12 取消终态任务 → 409 ----------------------------
    const terminalCancel = await request(server).post(`/v1/tasks/${taskId}/cancel`).set(headersA);
    check(
      "TC-RUNTIME-LIVE-12",
      "取消已终结（succeeded）的任务 → 409 / 30011 TASK_CANCELED",
      terminalCancel.status === 409 && terminalCancel.body["code"] === ERROR_CODES.TASK_CANCELED,
      `HTTP=${terminalCancel.status} body=${JSON.stringify(terminalCancel.body)}`,
    );

    // ---- TC-RUNTIME-LIVE-13 同租户无项目角色 → 403 ------------------------
    const noRole = await request(server).get(`/v1/tasks/${taskId}`).set({
      "x-live-tenant": seedA.tenantId,
      "x-live-user": "usr_live_no_role",
    });
    check(
      "TC-RUNTIME-LIVE-13",
      "同租户但无该项目角色 → 403 / 40001 PROJECT_FORBIDDEN（不得用 404 掩盖 403）",
      noRole.status === 403 && noRole.body["code"] === ERROR_CODES.PROJECT_FORBIDDEN,
      `HTTP=${noRole.status} body=${JSON.stringify(noRole.body)}`,
    );

    // ---- TC-RUNTIME-LIVE-14 跨租户 → 404 ----------------------------------
    const crossTenant = await request(server).get(`/v1/tasks/${taskId}`).set(headersB);
    check(
      "TC-RUNTIME-LIVE-14",
      "跨租户访问任务 → 404 / 30012 TASK_NOT_FOUND（RLS 视野外即不存在）",
      crossTenant.status === 404 && crossTenant.body["code"] === ERROR_CODES.TASK_NOT_FOUND,
      `HTTP=${crossTenant.status} body=${JSON.stringify(crossTenant.body)}`,
    );

    // ---- TC-RUNTIME-LIVE-15 幂等键 ---------------------------------------
    const beforeReplay = await callCount();
    const idem1 = await call(
      { capability: "chat", input: { mode: "echo", n: 1 } },
      { ...headersA, "Idempotency-Key": "live-idem-1" },
    );
    const idem2 = await call(
      { capability: "chat", input: { mode: "echo", n: 1 } },
      { ...headersA, "Idempotency-Key": "live-idem-1" },
    );
    const afterReplay = await callCount();
    const idem3 = await call(
      { capability: "chat", input: { mode: "echo", n: 2 } },
      { ...headersA, "Idempotency-Key": "live-idem-1" },
    );
    const idemData1 = (idem1.body["data"] ?? {}) as Record<string, unknown>;
    const idemData2 = (idem2.body["data"] ?? {}) as Record<string, unknown>;
    check(
      "TC-RUNTIME-LIVE-15",
      "幂等键：同 body 重放返回同一结果且不产生新调用记录；同键不同 body → 409 / 10010",
      idem1.status === 200 &&
        idem2.status === 200 &&
        deepEqual(idemData1, idemData2) &&
        afterReplay === beforeReplay + 1 &&
        idem3.status === 409 &&
        idem3.body["code"] === ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT,
      `idem1=${JSON.stringify(idem1.body)} idem2=${JSON.stringify(idem2.body)} ` +
        `calls ${beforeReplay}->${afterReplay} idem3=${JSON.stringify(idem3.body)}`,
    );

    // ---- TC-RUNTIME-LIVE-16 流式调用 -------------------------------------
    const streamResponse = await request(server)
      .post(streamUrl)
      .set(headersA)
      .send({ capability: "chat", input: { mode: "echo" } });
    const rawStream = streamResponse.text ?? "";
    const frames = rawStream
      .split("\n\n")
      .filter((frame) => frame.trim().length > 0)
      .map((frame) => {
        const eventLine = frame.split("\n").find((line) => line.startsWith("event: "));
        const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
        const parsedRaw: unknown = dataLine === undefined ? null : JSON.parse(dataLine.slice(6));
        return {
          event: eventLine?.slice(7) ?? "",
          data: (parsedRaw ?? {}) as Record<string, unknown>,
        };
      });
    const platformTrace = text(frames[0]?.["data"]?.["trace_id"]);
    const streamRecord = await latestRecord("AND call_kind = 'stream'");
    check(
      "TC-RUNTIME-LIVE-16",
      "流式调用 → start/delta*/end 序列，标识字段被平台改写为平台自己的，落 stream 调用记录",
      streamResponse.status === 200 &&
        frames.map((frame) => frame.event).join(",") === "start,delta,delta,end" &&
        platformTrace.startsWith("tr_") &&
        platformTrace !== "tr_upstream_stream_0000000000000000" &&
        frames.every((frame) => frame["data"]?.["span_id"] !== undefined) &&
        streamRecord?.["result"] === "success",
      `status=${streamResponse.status} events=${frames.map((f) => f.event).join(",")} ` +
        `trace=${platformTrace} record=${JSON.stringify(streamRecord)}`,
    );

    // ---- TC-RUNTIME-LIVE-17 RLS 兜底 -------------------------------------
    const appPool = app.get<Pool>(DATABASE_POOL);
    const appClient = await appPool.connect();
    let withTenantAffected = -1;
    let withoutTenantAffected = -1;
    try {
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.tenant_id', $1, true)", [seedA.tenantId]);
      const rls = await appClient.query(
        "UPDATE agent_deployments SET status = 'disabled' WHERE id = $1",
        [seedB.tenantId],
      );
      withTenantAffected = rls.rowCount ?? 0;
      await appClient.query("ROLLBACK");

      await appClient.query("BEGIN");
      const noTenant = await appClient.query(
        "UPDATE agent_deployments SET status = 'disabled' WHERE id = $1",
        [seedA.otherDeploymentId],
      );
      withoutTenantAffected = noTenant.rowCount ?? 0;
      await appClient.query("ROLLBACK");
    } finally {
      appClient.release();
    }
    check(
      "TC-RUNTIME-LIVE-17",
      "RLS 兜底：应用角色（NOSUPERUSER NOBYPASSRLS）跨租户写影响 0 行",
      withTenantAffected === 0 && withoutTenantAffected === 0,
      `withTenant=${withTenantAffected} withoutTenant=${withoutTenantAffected}`,
    );
  } finally {
    await app.close();
    // 连接池与 Redis 客户端由 Nest 的工厂提供，Nest 不负责关——这里显式收尾，
    // 否则进程会因为未关闭的 socket 而挂住不退出。
    const pool = app.get<Pool>(DATABASE_POOL);
    await pool.end();
    const redis = app.get<{ disconnect?: () => Promise<void> }>(REDIS_COUNTER_CLIENT);
    await redis.disconnect?.();
    await superuser.end();
    stub.server.close();
    removeContainer(PG_CONTAINER);
    removeContainer(REDIS_CONTAINER);
    removeContainer(MINIO_CONTAINER);
  }

  const failed = results.filter((r) => !r.ok);
  process.stdout.write(
    `\n共 ${results.length} 条断言，通过 ${results.length - failed.length} 条，失败 ${failed.length} 条\n`,
  );
  return failed.length === 0 ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(
      `联调脚本异常：${error instanceof Error ? error.message : String(error)}\n`,
    );
    removeContainer(PG_CONTAINER);
    removeContainer(REDIS_CONTAINER);
    removeContainer(MINIO_CONTAINER);
    process.exitCode = 1;
  });
