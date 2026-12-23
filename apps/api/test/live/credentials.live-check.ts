/**
 * 凭证仓储的**真实数据库联调**（VERIFICATION §19 的 **L-15**）。
 *
 * ## 为什么需要它
 *
 * 凭证是本平台**最不能出错**的一类数据：出向落的是信封密文、入向落的是
 * argon2id 哈希，两边都受"明文永不落库"约束；轮换还各自带着**相反**的语义
 * （出向立即作废旧密文 / 入向保留双活窗口）。
 *
 * 此前这些行为只被 `FakePool` 桩件断言过**形状**（参数顺序、列名、WHERE 条件），
 * 并没有让 SQL 在真实 PostgreSQL 16 上跑过一次。于是有三个问题只有人眼读代码能回答：
 *
 *   ① 轮换的**原子性**是不是真的（替换行违反 CHECK 时，旧行会不会被一起改掉）；
 *   ② 乐观锁**影响 0 行**是不是真的不插入新行；
 *   ③ RLS 与"认证前置例外策略"在真实库里是不是真的 fail-closed。
 *
 * 本脚本把这三件事变成**可复现的机器结论**。
 *
 * ## 跑什么
 *
 * 1. 用本机 Docker 起一个**真实** PostgreSQL 16 容器；
 * 2. 执行 `docs/data/database-ddl.sql`（真实 DDL，含 `FORCE ROW LEVEL SECURITY`
 *    与 `visor_app` 应用角色）；
 * 3. 播种两个租户的目录对象；
 * 4. 用**应用角色**（`NOSUPERUSER NOBYPASSRLS`）连库，把**真实用例 + 真实仓储 +
 *    真实信封加密 + 真实 argon2id 签发 + 真实审计落库**串起来；
 * 5. 逐条断言数据库里的**实际行状态**、**实际密文**与**实际审计行**；
 * 6. 打印结论，失败即退出码非 0。
 *
 * ## 用法
 *
 * ```bash
 * pnpm exec tsx apps/api/test/live/credentials.live-check.ts
 * ```
 *
 * 需要本机 Docker 可用（`docker info` 通过）。
 *
 * ## 用例编号
 *
 * `TC-CRED-LIVE-1` ~ `TC-CRED-LIVE-14`。
 */

import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Client } from "pg";
import { createLogger } from "@agentvisor/logger";
import { createPool } from "@agentvisor/db";
import { newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../../src/application/audit/audit-sink";
import type { InboundCredentialRecord } from "../../src/application/credentials/inbound-credential.repository";
import type { OutboundCredentialRecord } from "../../src/application/credentials/outbound-credential.repository";
import {
  CreateInboundCredentialUseCase,
  RevokeInboundCredentialUseCase,
  RotateInboundCredentialUseCase,
} from "../../src/application/credentials/inbound-credential.usecase";
import {
  CreateOutboundCredentialUseCase,
  RevokeOutboundCredentialUseCase,
  RotateOutboundCredentialUseCase,
} from "../../src/application/credentials/outbound-credential.usecase";
import { PostgresAuditSink } from "../../src/infrastructure/audit/postgres-audit-sink";
import { Argon2AgentKeyIssuer } from "../../src/infrastructure/credentials/agent-key-issuer";
import { LocalEnvelopeCipher } from "../../src/infrastructure/credentials/local-envelope-cipher";
import { PostgresAgentHeartbeatSource } from "../../src/infrastructure/credentials/postgres-agent-heartbeat-source";
import { PostgresCredentialDirectory } from "../../src/infrastructure/credentials/postgres-credential-directory";
import { PostgresInboundCredentialRepository } from "../../src/infrastructure/credentials/postgres-inbound-credential.repository";
import { PostgresOutboundCredentialRepository } from "../../src/infrastructure/credentials/postgres-outbound-credential.repository";
import { RandomOutboundKeyIssuer } from "../../src/infrastructure/credentials/random-outbound-key-issuer";

const logger = createLogger({ service: "live-check" });

/** 容器名（固定，便于失败后手工进去看）。 */
const CONTAINER = "agentvisor-live-credentials";
/** 镜像：与生产同大版本（PostgreSQL 16）。 */
const IMAGE = "postgres:16-alpine";
/** 应用角色：DDL §9 创建，口令与 DDL 里的 `CHANGE_ME_IN_DEPLOY` 一致。 */
const APP_ROLE = "visor_app";
const APP_PASSWORD = "CHANGE_ME_IN_DEPLOY";
/** 超级用户口令（仅本机一次性容器）。 */
const SUPER_PASSWORD = "live_check_local_only";
/** DDL 路径。 */
const DDL_PATH = resolve(process.cwd(), "docs/data/database-ddl.sql");
/** 凭证目录读模型的实现路径（用于断言"读模型即白名单"）。 */
const DIRECTORY_SOURCE_PATH = resolve(
  process.cwd(),
  "apps/api/src/infrastructure/credentials/postgres-credential-directory.ts",
);
/** 本次联调用的 KEK 标识。 */
const KEK_ID = "agentvisor-live-kek";
/** 心跳间隔（秒）——写进种子版本的 Manifest，双活窗口 = 倍数 × 该值。 */
const HEARTBEAT_INTERVAL_SEC = 30;
/** 双活窗口倍数（对应 `AUTH_CREDENTIAL_GRACE_MULTIPLIER` 的默认口径）。 */
const GRACE_MULTIPLIER = 2;
/** 入向凭证的初始有效期（秒）——比窗口长，才能观察"被缩短"。 */
const INBOUND_TTL_SEC = 3600;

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

// ------------------------------------------------------------------ docker

function docker(args: string[], input?: string): string {
  return execFileSync("docker", args, {
    input,
    encoding: "utf8",
    stdio: input === undefined ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });
}

function containerExists(): boolean {
  try {
    docker(["inspect", "-f", "{{.State.Running}}", CONTAINER]);
    return true;
  } catch {
    return false;
  }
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
  try {
    docker(["exec", CONTAINER, "sh", "-c", 'test "$(cat /proc/1/comm)" = "postgres"']);
  } catch {
    return false;
  }
  try {
    docker(["exec", CONTAINER, "pg_isready", "-U", "postgres", "-d", "agentvisor"]);
    docker(["exec", CONTAINER, "psql", "-U", "postgres", "-d", "agentvisor", "-tAc", "select 1"]);
    return true;
  } catch {
    return false;
  }
}

/** 起容器 → 等就绪 → 灌真实 DDL（单次尝试）。 */
async function startDatabaseOnce(): Promise<number> {
  if (containerExists()) {
    docker(["rm", "-f", CONTAINER]);
  }
  docker([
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
    IMAGE,
  ]);

  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (postgresReady()) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) {
    throw new Error("PostgreSQL 容器在 30 秒内未就绪");
  }

  const mapping = docker(["port", CONTAINER, "5432/tcp"]).trim();
  const port = Number.parseInt(mapping.split(":").pop() ?? "0", 10);

  docker(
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
    readFileSync(DDL_PATH, "utf8"),
  );
  return port;
}

/**
 * 起容器（带**有限重试**）。
 *
 * 为什么要重试：Docker 的**瞬时故障**（镜像解压竞争、宿主机端口代理分配竞争、守护进程短暂抖动）
 * 与本脚本要验证的**业务行为**无关。但这个脚本是**阻塞合并的门禁**——一次宿主机抖动就报红，
 * 会让门禁失去可信度（"红了但不是代码的错"和"红了就是代码的错"必须可区分）。
 *
 * 重试**只覆盖"起容器 + 灌 DDL"这一段**，**不覆盖任何断言**——断言失败一次就是失败，
 * 绝不重试（重试断言等于把红变绿，等于没有断言）。
 */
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
        logger.warn(
          { attempt, maxAttempts, err: error instanceof Error ? error.message : String(error) },
          "容器启动失败，重试",
        );
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("PostgreSQL 容器启动失败（已达最大重试次数）");
}

function stopDatabase(): void {
  try {
    docker(["rm", "-f", CONTAINER]);
  } catch {
    // 清理失败不影响结论
  }
}

// -------------------------------------------------------------------- 播种

interface Seed {
  readonly tenantId: string;
  readonly projectId: string;
  readonly environmentId: string;
  /** 承载凭证生命周期用例的智能体。 */
  readonly agentId: string;
  /** 承载目录分页用例的智能体（行由脚本显式插入，时间戳受控）。 */
  readonly pagingAgentId: string;
}

/** 播种一个租户的目录对象链（租户 → 项目 → 环境 → 智能体 → 版本）。 */
async function seedTenant(superuser: Client, subject: string): Promise<Seed> {
  const tenantId = newId("tenant");
  const projectId = newId("project");
  const environmentId = newId("environment");
  const agentId = newId("agent");
  const pagingAgentId = newId("agent");
  const versionId = newId("version");

  await superuser.query("INSERT INTO tenants (id, name) VALUES ($1, $2)", [
    tenantId,
    `租户 ${tenantId}`,
  ]);
  await superuser.query(
    "INSERT INTO projects (id, tenant_id, name, owner_id) VALUES ($1, $2, $3, $4)",
    [projectId, tenantId, `项目 ${projectId}`, subject],
  );
  await superuser.query(
    "INSERT INTO environments (id, tenant_id, project_id, name) VALUES ($1, $2, $3, $4)",
    [environmentId, tenantId, projectId, "prod"],
  );
  await superuser.query(
    "INSERT INTO agents (id, tenant_id, name, type, created_by) VALUES ($1, $2, $3, $4, $5)",
    [agentId, tenantId, `智能体 ${agentId}`, "llm_agent", subject],
  );
  await superuser.query(
    "INSERT INTO agents (id, tenant_id, name, type, created_by) VALUES ($1, $2, $3, $4, $5)",
    [pagingAgentId, tenantId, `分页智能体 ${pagingAgentId}`, "llm_agent", subject],
  );

  // 活跃版本：Manifest 里带心跳间隔——双活窗口就是从这里算出来的（AS-21）。
  await superuser.query(
    `INSERT INTO agent_versions (id, tenant_id, agent_id, version, manifest, manifest_hash, created_by)
     VALUES ($1, $2, $3, '1.0.0', $4::jsonb, $5, $6)`,
    [
      versionId,
      tenantId,
      agentId,
      JSON.stringify({ health: { heartbeat_interval_sec: HEARTBEAT_INTERVAL_SEC } }),
      "0".repeat(64),
      subject,
    ],
  );
  await superuser.query("UPDATE agents SET latest_active_version_id = $1 WHERE id = $2", [
    versionId,
    agentId,
  ]);

  return { tenantId, projectId, environmentId, agentId, pagingAgentId };
}

/** 构造一个租户内的请求上下文。 */
function ctxOf(seed: Seed, subject: string): RequestContext {
  return {
    tenant_id: seed.tenantId,
    project_id: seed.projectId,
    subject,
    principal_type: "user",
    roles: ["operator"],
    trace_id: "tr_live_check",
    request_id: "req_live_check",
  };
}

// -------------------------------------------------------------------- 工具

/** 去掉注释，只留可执行代码——用于断言"SQL 里根本没有敏感列"。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** 取错误上的 SQLSTATE（PostgreSQL 的 `code`）。 */
function sqlStateOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      return code;
    }
  }
  return "";
}

/** ISO 时间戳（当前时刻）。 */
function nowIso(): string {
  return new Date().toISOString();
}

// ------------------------------------------------------------------ 主流程

async function main(): Promise<number> {
  logger.info({ container: CONTAINER, image: IMAGE }, "启动真实 PostgreSQL 16 容器");
  const port = await startDatabase();
  const superUrl = `postgres://postgres:${SUPER_PASSWORD}@127.0.0.1:${port}/agentvisor`;
  const appUrl = `postgres://${APP_ROLE}:${APP_PASSWORD}@127.0.0.1:${port}/agentvisor`;
  logger.info({ port }, "容器就绪，DDL 已灌入");

  // 本机一次性主密钥文件（KEK 从不离开本进程）。
  const keyDir = mkdtempSync(join(tmpdir(), "agentvisor-live-kek-"));
  const masterKeyFile = join(keyDir, "master.key");
  writeFileSync(masterKeyFile, "a".repeat(64), "utf8");

  const superuser = new Client({ connectionString: superUrl });
  await superuser.connect();
  const seedA = await seedTenant(superuser, "usr_live_check");
  const seedB = await seedTenant(superuser, "usr_live_check_b");
  const ctxA = ctxOf(seedA, "usr_live_check");

  const appPool = createPool({
    connectionString: appUrl,
    applicationName: "agentvisor-live-check",
  });

  // ---- 真实实现装配（**全部**是生产实现，不是桩件） ----
  const cipher = new LocalEnvelopeCipher({ kekId: KEK_ID, masterKeyFile });
  const outboundIssuer = new RandomOutboundKeyIssuer("sk_live");
  const agentKeyIssuer = new Argon2AgentKeyIssuer({
    pepper: "live_check_pepper_at_least_32_bytes_long!!",
    keyPrefix: "ak_live",
    defaultTtlSeconds: INBOUND_TTL_SEC,
  });
  const audit: AuditSink = new PostgresAuditSink(appPool);
  const outboundRepository = new PostgresOutboundCredentialRepository(appPool);
  const inboundRepository = new PostgresInboundCredentialRepository(appPool);
  const directory = new PostgresCredentialDirectory(appPool);
  const heartbeatSource = new PostgresAgentHeartbeatSource(appPool);

  const createOutbound = new CreateOutboundCredentialUseCase(
    outboundRepository,
    cipher,
    outboundIssuer,
    audit,
  );
  const rotateOutbound = new RotateOutboundCredentialUseCase(
    outboundRepository,
    cipher,
    outboundIssuer,
    audit,
  );
  const revokeOutbound = new RevokeOutboundCredentialUseCase(outboundRepository, audit);
  const createInbound = new CreateInboundCredentialUseCase(
    inboundRepository,
    agentKeyIssuer,
    audit,
  );
  const rotateInbound = new RotateInboundCredentialUseCase(
    inboundRepository,
    agentKeyIssuer,
    heartbeatSource,
    audit,
    { graceMultiplier: GRACE_MULTIPLIER },
  );
  const revokeInbound = new RevokeInboundCredentialUseCase(inboundRepository, audit);

  try {
    // ------------------------------------------------------------- LIVE-1
    // 应用角色属性 + 两张凭证表的 RLS 开关。
    const roleRow = await superuser.query(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
      [APP_ROLE],
    );
    const rlsRows = await superuser.query(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('agent_credentials_inbound', 'agent_credentials_outbound')
        ORDER BY c.relname`,
    );
    const rlsByName = new Map(rlsRows.rows.map((row) => [row.relname as string, row]));
    const inboundRls = rlsByName.get("agent_credentials_inbound");
    const outboundRls = rlsByName.get("agent_credentials_outbound");
    check(
      "TC-CRED-LIVE-1",
      "应用角色 NOSUPERUSER NOBYPASSRLS + 两张凭证表 ENABLE/FORCE ROW LEVEL SECURITY",
      roleRow.rows[0]?.rolsuper === false &&
        roleRow.rows[0]?.rolbypassrls === false &&
        inboundRls?.relrowsecurity === true &&
        inboundRls?.relforcerowsecurity === true &&
        outboundRls?.relrowsecurity === true &&
        outboundRls?.relforcerowsecurity === true,
      `rolsuper=${roleRow.rows[0]?.rolsuper} rolbypassrls=${roleRow.rows[0]?.rolbypassrls} rls=${JSON.stringify(rlsRows.rows)}`,
    );

    // ------------------------------------------------------------- LIVE-2
    // 出向创建（自持形态）：真信封加密 → 落库 → 明文只返回一次。
    const outboundCreated = await createOutbound.execute(
      { agent_id: seedA.agentId, direction: "outbound", type: "api_key" },
      ctxA,
    );
    const outboundRow = await superuser.query(
      `SELECT id, type, secret_ref, ciphertext, kek_id, key_prefix, status, rotated_from
         FROM agent_credentials_outbound
        WHERE id = $1`,
      [outboundCreated.credential.id],
    );
    const outboundDb = outboundRow.rows[0];
    const ciphertext = outboundDb?.ciphertext as Buffer | undefined;
    // 只有拿到合法的 BYTEA 才尝试解密——密文缺失时**断言失败**，
    // 而不是让 `open(null)` 抛异常把整条用例变成"脚本崩溃"。
    const openedKey =
      ciphertext instanceof Buffer
        ? await cipher.open(
            { ciphertext, kek_id: outboundDb?.kek_id as string },
            `${seedA.tenantId}:${outboundCreated.credential.id}`,
          )
        : undefined;
    const auditAfterCreate = await superuser.query(
      `SELECT action, detail FROM audit_events
        WHERE tenant_id = $1 AND resource_id = $2`,
      [seedA.tenantId, outboundCreated.credential.id],
    );
    const createDetail = (auditAfterCreate.rows[0]?.detail ?? {}) as Record<string, unknown>;
    const auditDetailKeys = Object.keys(createDetail).sort();
    const allAuditJson = (
      await superuser.query(
        "SELECT detail::text AS detail FROM audit_events WHERE tenant_id = $1",
        [seedA.tenantId],
      )
    ).rows.map((row) => String(row.detail));
    check(
      "TC-CRED-LIVE-2",
      "出向创建 → 行落库 / ciphertext 非空且可解密 / 审计 detail 只留 key_prefix，不含明文",
      outboundDb !== undefined &&
        ciphertext !== undefined &&
        Buffer.isBuffer(ciphertext) &&
        ciphertext.length > 0 &&
        outboundDb.status === "active" &&
        outboundDb.kek_id === KEK_ID &&
        outboundDb.secret_ref ===
          `secret://tenant/${seedA.tenantId}/${outboundCreated.credential.id}` &&
        openedKey === outboundCreated.key &&
        ciphertext.toString("utf8").includes(outboundCreated.key ?? "") === false &&
        auditAfterCreate.rows.length === 1 &&
        auditAfterCreate.rows[0]?.action === "credential.create" &&
        JSON.stringify(auditDetailKeys) ===
          JSON.stringify(["credential_type", "direction", "key_prefix"]) &&
        allAuditJson.every((text) => !text.includes(outboundCreated.key ?? "")),
      `row=${JSON.stringify({ ...outboundDb, ciphertext: ciphertext?.length })} auditDetail=${JSON.stringify(createDetail)} opened=${openedKey === outboundCreated.key}`,
    );

    // ------------------------------------------------------------- LIVE-3
    // 出向轮换：旧密文**立即作废**，新行 `rotated_from` 指向旧行，无双活窗口。
    const outboundRotated = await rotateOutbound.execute(
      { agent_id: seedA.agentId, credential_id: outboundCreated.credential.id },
      ctxA,
    );
    const oldAfterRotate = await superuser.query(
      "SELECT status, revoked_at FROM agent_credentials_outbound WHERE id = $1",
      [outboundCreated.credential.id],
    );
    const newAfterRotate = await superuser.query(
      "SELECT status, rotated_from, key_prefix FROM agent_credentials_outbound WHERE id = $1",
      [outboundRotated.credential.id],
    );
    check(
      "TC-CRED-LIVE-3",
      "出向轮换 → 旧行 revoked + revoked_at 非空 / 新行 rotated_from 指向旧行 / grace_until 恒 undefined",
      oldAfterRotate.rows[0]?.status === "revoked" &&
        oldAfterRotate.rows[0]?.revoked_at !== null &&
        newAfterRotate.rows[0]?.status === "active" &&
        newAfterRotate.rows[0]?.rotated_from === outboundCreated.credential.id &&
        newAfterRotate.rows[0]?.key_prefix === outboundRotated.credential.key_prefix &&
        outboundRotated.grace_until === undefined &&
        outboundRotated.key !== outboundCreated.key,
      `old=${JSON.stringify(oldAfterRotate.rows[0])} new=${JSON.stringify(newAfterRotate.rows[0])} grace_until=${String(outboundRotated.grace_until)}`,
    );

    // ------------------------------------------------------------- LIVE-4
    // 出向轮换的**原子性**：替换行违反 CHECK 时整笔事务回滚，旧行必须仍是 active。
    const illegalOutboundReplacement: OutboundCredentialRecord = {
      credential_id: newId("credential"),
      agent_id: seedA.agentId,
      // `bootstrap` 不在出向类型闭集内 → 违反 DDL 的 type CHECK。
      type: "bootstrap" as OutboundCredentialRecord["type"],
      secret_ref: `secret://tenant/${seedA.tenantId}/illegal`,
      ciphertext: Buffer.from("illegal", "utf8"),
      kek_id: KEK_ID,
      key_prefix: "sk_live_aaaa",
      status: "active",
      expires_at: undefined,
      last_used_at: undefined,
      revoked_at: undefined,
      rotated_from: outboundRotated.credential.id,
      created_at: nowIso(),
    };
    const beforeIllegal = await superuser.query(
      "SELECT status FROM agent_credentials_outbound WHERE id = $1",
      [outboundRotated.credential.id],
    );
    let outboundAtomicError = "";
    try {
      await outboundRepository.rotate(ctxA, {
        agent_id: seedA.agentId,
        credential_id: outboundRotated.credential.id,
        replacement: illegalOutboundReplacement,
      });
    } catch (error: unknown) {
      outboundAtomicError = sqlStateOf(error);
    }
    const afterIllegal = await superuser.query(
      "SELECT status FROM agent_credentials_outbound WHERE id = $1",
      [outboundRotated.credential.id],
    );
    const illegalRowCount = await superuser.query(
      "SELECT count(*)::int AS n FROM agent_credentials_outbound WHERE id = $1",
      [illegalOutboundReplacement.credential_id],
    );
    check(
      "TC-CRED-LIVE-4",
      "出向轮换原子性 → 替换行违反 CHECK 抛错 / 旧行回滚后仍是 active / 新行不存在",
      outboundAtomicError !== "" &&
        beforeIllegal.rows[0]?.status === "active" &&
        afterIllegal.rows[0]?.status === "active" &&
        illegalRowCount.rows[0]?.n === 0,
      `sqlstate=${outboundAtomicError} before=${JSON.stringify(beforeIllegal.rows[0])} after=${JSON.stringify(afterIllegal.rows[0])} newRows=${illegalRowCount.rows[0]?.n}`,
    );

    // ------------------------------------------------------------- LIVE-5
    // 出向轮换的**乐观锁**：对已 revoked 的行再轮换 → 影响 0 行 → 不插入新行。
    const outboundCountBefore = await superuser.query(
      "SELECT count(*)::int AS n FROM agent_credentials_outbound WHERE tenant_id = $1 AND agent_id = $2",
      [seedA.tenantId, seedA.agentId],
    );
    const lockReplacement: OutboundCredentialRecord = {
      ...illegalOutboundReplacement,
      credential_id: newId("credential"),
      type: "api_key",
      rotated_from: outboundCreated.credential.id,
    };
    const lockApplied = await outboundRepository.rotate(ctxA, {
      agent_id: seedA.agentId,
      credential_id: outboundCreated.credential.id,
      replacement: lockReplacement,
    });
    const outboundCountAfter = await superuser.query(
      "SELECT count(*)::int AS n FROM agent_credentials_outbound WHERE tenant_id = $1 AND agent_id = $2",
      [seedA.tenantId, seedA.agentId],
    );
    check(
      "TC-CRED-LIVE-5",
      "出向轮换乐观锁 → 对已 revoked 行轮换返回 false，且不插入新行",
      lockApplied === false && outboundCountBefore.rows[0]?.n === outboundCountAfter.rows[0]?.n,
      `applied=${lockApplied} before=${outboundCountBefore.rows[0]?.n} after=${outboundCountAfter.rows[0]?.n}`,
    );

    // ------------------------------------------------------------- LIVE-6
    // 出向吊销的 0 行判定：active → true；已 revoked → false（幂等命中）。
    const revokeApplied = await revokeOutbound.execute(
      { agent_id: seedA.agentId, credential_id: outboundRotated.credential.id },
      ctxA,
    );
    const revokeAgain = await revokeOutbound.execute(
      { agent_id: seedA.agentId, credential_id: outboundRotated.credential.id },
      ctxA,
    );
    // 用例层的第二次吊销是**幂等命中**：它在读出 `status='revoked'` 后就返回了，
    // 根本没碰仓储。所以仓储自己的"影响 0 行 ≠ 成功"必须**单独**验一次——
    // 直接调仓储吊销一条已 revoked 的行，必须返回 false（0 行）。
    const repoRevokeOnRevoked = await outboundRepository.revoke(
      ctxA,
      seedA.agentId,
      outboundRotated.credential.id,
      nowIso(),
    );
    const revokedRow = await superuser.query(
      "SELECT status, revoked_at FROM agent_credentials_outbound WHERE id = $1",
      [outboundRotated.credential.id],
    );
    check(
      "TC-CRED-LIVE-6",
      "出向吊销 → active 时 changed=true / 再次吊销 changed=false / 仓储对已 revoked 行影响 0 行",
      revokeApplied.changed === true &&
        revokeApplied.status === "revoked" &&
        revokeAgain.changed === false &&
        repoRevokeOnRevoked === false &&
        revokedRow.rows[0]?.status === "revoked" &&
        revokedRow.rows[0]?.revoked_at !== null,
      `first=${JSON.stringify(revokeApplied)} second=${JSON.stringify(revokeAgain)} repoOnRevoked=${repoRevokeOnRevoked} row=${JSON.stringify(revokedRow.rows[0])}`,
    );

    // ------------------------------------------------------------- LIVE-7
    // 入向创建 + 轮换：旧行**保持 active**、到期时刻被**缩短**到窗口截止；
    // 新行**继承**旧行的有效期（轮换既不延长也不缩短寿命）。
    const inboundExpiresAt = new Date(Date.now() + INBOUND_TTL_SEC * 1000).toISOString();
    const inboundCreated = await createInbound.execute(
      {
        agent_id: seedA.agentId,
        direction: "inbound",
        type: "api_key",
        expires_at: inboundExpiresAt,
      },
      ctxA,
    );
    const inboundRow = await superuser.query(
      `SELECT id, scope, key_hash, key_lookup, key_prefix, status, expires_at, rotated_from
         FROM agent_credentials_inbound
        WHERE id = $1`,
      [inboundCreated.credential.id],
    );
    const inboundDb = inboundRow.rows[0];
    const inboundAudit = await superuser.query(
      "SELECT detail FROM audit_events WHERE tenant_id = $1 AND resource_id = $2",
      [seedA.tenantId, inboundCreated.credential.id],
    );
    const inboundAuditDetail = (inboundAudit.rows[0]?.detail ?? {}) as Record<string, unknown>;
    const inboundRotated = await rotateInbound.execute(
      { agent_id: seedA.agentId, credential_id: inboundCreated.credential.id },
      ctxA,
    );
    const inboundOldAfter = await superuser.query(
      "SELECT status, expires_at FROM agent_credentials_inbound WHERE id = $1",
      [inboundCreated.credential.id],
    );
    const inboundNewAfter = await superuser.query(
      "SELECT status, expires_at, rotated_from FROM agent_credentials_inbound WHERE id = $1",
      [inboundRotated.credential.id],
    );
    const oldExpires = new Date(inboundOldAfter.rows[0]?.expires_at as string).toISOString();
    const newExpires = new Date(inboundNewAfter.rows[0]?.expires_at as string).toISOString();
    check(
      "TC-CRED-LIVE-7",
      "入向创建+轮换 → 旧行 status 仍 active 且 expires_at 被缩短到窗口截止 / 新行继承寿命 / 审计无明文",
      inboundDb !== undefined &&
        inboundDb.scope === "agent" &&
        typeof inboundDb.key_hash === "string" &&
        inboundDb.key_hash.length > 0 &&
        typeof inboundDb.key_lookup === "string" &&
        inboundDb.key_lookup.length > 0 &&
        inboundDb.key_prefix === inboundCreated.credential.key_prefix &&
        JSON.stringify(Object.keys(inboundAuditDetail).sort()) ===
          JSON.stringify(["credential_type", "direction", "key_prefix"]) &&
        JSON.stringify(inboundAuditDetail).includes(inboundCreated.key) === false &&
        inboundOldAfter.rows[0]?.status === "active" &&
        oldExpires === inboundRotated.grace_until &&
        oldExpires < inboundExpiresAt &&
        inboundNewAfter.rows[0]?.status === "active" &&
        newExpires === inboundExpiresAt &&
        inboundNewAfter.rows[0]?.rotated_from === inboundCreated.credential.id,
      `row=${JSON.stringify({ ...inboundDb, key_hash: "<hash>" })} oldExpires=${oldExpires} newExpires=${newExpires} grace_until=${inboundRotated.grace_until}`,
    );

    // ------------------------------------------------------------- LIVE-8
    // 入向轮换的**原子性**：替换行违反组合 CHECK 时抛错，旧行 `expires_at` 不被缩短。
    const illegalInboundReplacement: InboundCredentialRecord = {
      credential_id: newId("credential"),
      agent_id: seedA.agentId,
      type: "api_key",
      // `api_key` + `scope='tenant'` + `agent_id` 非空 → 违反 DDL 的组合 CHECK。
      scope: "tenant",
      key_hash: "illegal-hash",
      key_lookup: "illegal-lookup",
      key_prefix: "ak_live_aaaa",
      status: "active",
      expires_at: undefined,
      last_used_at: undefined,
      revoked_at: undefined,
      rotated_from: inboundRotated.credential.id,
      created_at: nowIso(),
    };
    const inboundExpiresBefore = await superuser.query(
      "SELECT expires_at FROM agent_credentials_inbound WHERE id = $1",
      [inboundRotated.credential.id],
    );
    let inboundAtomicError = "";
    try {
      await inboundRepository.rotate(ctxA, {
        agent_id: seedA.agentId,
        credential_id: inboundRotated.credential.id,
        replacement: illegalInboundReplacement,
        old_expires_at: new Date(Date.now() + 1000).toISOString(),
      });
    } catch (error: unknown) {
      inboundAtomicError = sqlStateOf(error);
    }
    const inboundExpiresAfter = await superuser.query(
      "SELECT expires_at FROM agent_credentials_inbound WHERE id = $1",
      [inboundRotated.credential.id],
    );
    const illegalInboundRowCount = await superuser.query(
      "SELECT count(*)::int AS n FROM agent_credentials_inbound WHERE id = $1",
      [illegalInboundReplacement.credential_id],
    );
    check(
      "TC-CRED-LIVE-8",
      "入向轮换原子性 → 替换行违反组合 CHECK 抛错 / 旧行 expires_at 未被缩短 / 新行不存在",
      inboundAtomicError !== "" &&
        String(inboundExpiresBefore.rows[0]?.expires_at) ===
          String(inboundExpiresAfter.rows[0]?.expires_at) &&
        illegalInboundRowCount.rows[0]?.n === 0,
      `sqlstate=${inboundAtomicError} before=${String(inboundExpiresBefore.rows[0]?.expires_at)} after=${String(inboundExpiresAfter.rows[0]?.expires_at)} newRows=${illegalInboundRowCount.rows[0]?.n}`,
    );

    // ------------------------------------------------------------- LIVE-9
    // 入向轮换的**乐观锁**：对已吊销的行再轮换 → 影响 0 行 → 返回 false、不插入新行。
    // 用一条**专门创建**的凭证做这件事，避免与 LIVE-10 的吊销用例抢状态。
    const lockInbound = await createInbound.execute(
      {
        agent_id: seedA.agentId,
        direction: "inbound",
        type: "api_key",
        expires_at: new Date(Date.now() + INBOUND_TTL_SEC * 1000).toISOString(),
      },
      ctxA,
    );
    await inboundRepository.revoke(ctxA, seedA.agentId, lockInbound.credential.id, nowIso());
    const inboundCountBefore = await superuser.query(
      "SELECT count(*)::int AS n FROM agent_credentials_inbound WHERE tenant_id = $1 AND agent_id = $2",
      [seedA.tenantId, seedA.agentId],
    );
    const inboundLockReplacement: InboundCredentialRecord = {
      credential_id: newId("credential"),
      agent_id: seedA.agentId,
      type: "api_key",
      scope: "agent",
      key_hash: "lock-hash",
      key_lookup: "lock-lookup",
      key_prefix: "ak_live_cccc",
      status: "active",
      expires_at: undefined,
      last_used_at: undefined,
      revoked_at: undefined,
      rotated_from: lockInbound.credential.id,
      created_at: nowIso(),
    };
    const inboundLockApplied = await inboundRepository.rotate(ctxA, {
      agent_id: seedA.agentId,
      credential_id: lockInbound.credential.id,
      replacement: inboundLockReplacement,
      old_expires_at: nowIso(),
    });
    const inboundCountAfter = await superuser.query(
      "SELECT count(*)::int AS n FROM agent_credentials_inbound WHERE tenant_id = $1 AND agent_id = $2",
      [seedA.tenantId, seedA.agentId],
    );
    const inboundLockRowCount = await superuser.query(
      "SELECT count(*)::int AS n FROM agent_credentials_inbound WHERE id = $1",
      [inboundLockReplacement.credential_id],
    );
    check(
      "TC-CRED-LIVE-9",
      "入向轮换乐观锁 → 对已吊销行轮换返回 false，且不插入新行",
      inboundLockApplied === false &&
        inboundCountBefore.rows[0]?.n === inboundCountAfter.rows[0]?.n &&
        inboundLockRowCount.rows[0]?.n === 0,
      `applied=${inboundLockApplied} before=${inboundCountBefore.rows[0]?.n} after=${inboundCountAfter.rows[0]?.n} newRows=${inboundLockRowCount.rows[0]?.n}`,
    );

    // ------------------------------------------------------------ LIVE-10
    // 入向吊销的 0 行判定（同样要单独验仓储层：见 LIVE-6 的说明）。
    const inboundRevokeApplied = await revokeInbound.execute(
      { agent_id: seedA.agentId, credential_id: inboundRotated.credential.id },
      ctxA,
    );
    const inboundRevokeAgain = await revokeInbound.execute(
      { agent_id: seedA.agentId, credential_id: inboundRotated.credential.id },
      ctxA,
    );
    const inboundRepoRevokeOnRevoked = await inboundRepository.revoke(
      ctxA,
      seedA.agentId,
      inboundRotated.credential.id,
      nowIso(),
    );
    const inboundRevokedRow = await superuser.query(
      "SELECT status, revoked_at FROM agent_credentials_inbound WHERE id = $1",
      [inboundRotated.credential.id],
    );
    check(
      "TC-CRED-LIVE-10",
      "入向吊销 → active 时 changed=true / 再次吊销 changed=false / 仓储对已 revoked 行影响 0 行",
      inboundRevokeApplied.changed === true &&
        inboundRevokeApplied.status === "revoked" &&
        inboundRevokeAgain.changed === false &&
        inboundRepoRevokeOnRevoked === false &&
        inboundRevokedRow.rows[0]?.status === "revoked" &&
        inboundRevokedRow.rows[0]?.revoked_at !== null,
      `first=${JSON.stringify(inboundRevokeApplied)} second=${JSON.stringify(inboundRevokeAgain)} repoOnRevoked=${inboundRepoRevokeOnRevoked} row=${JSON.stringify(inboundRevokedRow.rows[0])}`,
    );

    // ------------------------------------------------------------ LIVE-10
    // 目录读模型的**全局分页**：两张表各自排序分页再合并 ≠ 全局分页。
    // 这里给**另一个**智能体插入受控时间戳的 7 行（3 出向 + 4 入向，交错），
    // 然后断言分页结果是**全局** `created_at DESC` 顺序的切片。
    const base = Date.parse("2026-01-01T00:00:00.000Z");
    const stampAt = (index: number): string => new Date(base + index * 1000).toISOString();
    const outboundStamps = [0, 3, 5].map(stampAt);
    const inboundStamps = [1, 2, 4, 6].map(stampAt);
    for (const [index, createdAt] of outboundStamps.entries()) {
      await outboundRepository.insert(ctxA, {
        credential_id: newId("credential"),
        agent_id: seedA.pagingAgentId,
        type: "api_key",
        secret_ref: `secret://tenant/${seedA.tenantId}/paging-${index}`,
        ciphertext: Buffer.from(`paging-${index}`, "utf8"),
        kek_id: KEK_ID,
        key_prefix: `sk_live_000${index}`,
        status: "active",
        expires_at: undefined,
        last_used_at: undefined,
        revoked_at: undefined,
        rotated_from: undefined,
        created_at: createdAt,
      });
    }
    for (const [index, createdAt] of inboundStamps.entries()) {
      await inboundRepository.insert(ctxA, {
        credential_id: newId("credential"),
        agent_id: seedA.pagingAgentId,
        type: "api_key",
        scope: "agent",
        key_hash: `hash-${index}`,
        key_lookup: `lookup-${index}`,
        key_prefix: `ak_live_000${index}`,
        status: "active",
        expires_at: undefined,
        last_used_at: undefined,
        revoked_at: undefined,
        rotated_from: undefined,
        created_at: createdAt,
      });
    }

    // 期望顺序：两表分别取出后**在应用层**按 (created_at DESC, id DESC) 排序——
    // 这是一个独立于目录实现的重算，用来证明它确实是全局排序。
    const pagingOutboundRows = await superuser.query(
      "SELECT id, created_at FROM agent_credentials_outbound WHERE tenant_id = $1 AND agent_id = $2",
      [seedA.tenantId, seedA.pagingAgentId],
    );
    const pagingInboundRows = await superuser.query(
      "SELECT id, created_at FROM agent_credentials_inbound WHERE tenant_id = $1 AND agent_id = $2",
      [seedA.tenantId, seedA.pagingAgentId],
    );
    const expectedOrder = [...pagingOutboundRows.rows, ...pagingInboundRows.rows]
      .map((row) => ({
        id: row.id as string,
        created_at: new Date(row.created_at as string).getTime(),
      }))
      .sort((left, right) =>
        left.created_at === right.created_at
          ? right.id.localeCompare(left.id)
          : right.created_at - left.created_at,
      )
      .map((row) => row.id);

    const pageSize = 3;
    const page1 = await directory.listByAgent(ctxA, seedA.pagingAgentId, 1, pageSize);
    const page2 = await directory.listByAgent(ctxA, seedA.pagingAgentId, 2, pageSize);
    const page3 = await directory.listByAgent(ctxA, seedA.pagingAgentId, 3, pageSize);
    const actualIds = [...page1.items, ...page2.items, ...page3.items].map((item) => item.id);
    check(
      "TC-CRED-LIVE-11",
      "目录列表是**全局**分页：两方向合并后按 created_at DESC 排序，总数与各页切片一致",
      page1.total === 7 &&
        page2.total === 7 &&
        page3.total === 7 &&
        page1.items.length === pageSize &&
        page2.items.length === pageSize &&
        page3.items.length === 1 &&
        JSON.stringify(actualIds) === JSON.stringify(expectedOrder) &&
        // 全局分页的判别特征：**同一页里混着两个方向**。
        // 若按方向各自分页再合并，第 1 页只可能是 3 条出向（出向恰好只有 3 条）。
        page1.items.some((item) => item.direction === "inbound") &&
        page1.items.some((item) => item.direction === "outbound"),
      `total=${page1.total} expected=${JSON.stringify(expectedOrder)} actual=${JSON.stringify(actualIds)} directions=${JSON.stringify(page1.items.map((item) => item.direction))}`,
    );

    // ------------------------------------------------------------ LIVE-11
    // 读模型**不泄漏密钥列** + 应用角色跨租户直查 → 0 行。
    const viewKeySet = new Set(Object.keys(page1.items[0] ?? {}));
    const expectedViewKeys = [
      "agent_id",
      "created_at",
      "direction",
      "expires_at",
      "id",
      "key_prefix",
      "last_used_at",
      "status",
      "type",
    ];
    const directorySource = stripComments(readFileSync(DIRECTORY_SOURCE_PATH, "utf8"));
    const leakedColumns = ["key_hash", "key_lookup", "ciphertext", "secret_ref", "kek_id"].filter(
      (column) => new RegExp(`\\b${column}\\b`).test(directorySource),
    );

    const rlsClient = await appPool.connect();
    let crossTenantOutbound = -1;
    let crossTenantInbound = -1;
    try {
      await rlsClient.query("BEGIN");
      await rlsClient.query("SELECT set_config('app.tenant_id', $1, true)", [seedA.tenantId]);
      crossTenantOutbound =
        (
          await rlsClient.query(
            "SELECT count(*)::int AS n FROM agent_credentials_outbound WHERE tenant_id = $1",
            [seedB.tenantId],
          )
        ).rows[0]?.n ?? -1;
      crossTenantInbound =
        (
          await rlsClient.query(
            "SELECT count(*)::int AS n FROM agent_credentials_inbound WHERE tenant_id = $1",
            [seedB.tenantId],
          )
        ).rows[0]?.n ?? -1;
      await rlsClient.query("ROLLBACK");
    } finally {
      rlsClient.release();
    }
    check(
      "TC-CRED-LIVE-12",
      "读模型即白名单：视图字段集恒定 / SQL 里没有密钥列 / 应用角色跨租户直查 0 行",
      JSON.stringify([...viewKeySet].sort()) === JSON.stringify(expectedViewKeys) &&
        leakedColumns.length === 0 &&
        crossTenantOutbound === 0 &&
        crossTenantInbound === 0,
      `viewKeys=${JSON.stringify([...viewKeySet].sort())} leaked=${JSON.stringify(leakedColumns)} crossOutbound=${crossTenantOutbound} crossInbound=${crossTenantInbound}`,
    );

    // ------------------------------------------------------------ LIVE-12
    // 合法组合约束**下沉到库**：非法组合直接 INSERT 被 CHECK 拒绝（23514），
    // 合法组合（bootstrap + tenant + agent_id 为空）可以落库。
    const illegalInboundId = newId("credential");
    let illegalInsertState = "";
    try {
      await superuser.query(
        `INSERT INTO agent_credentials_inbound
           (id, tenant_id, agent_id, type, key_hash, key_lookup, key_prefix, scope, created_by)
         VALUES ($1, $2, $3, 'api_key', 'h', 'l', 'ak_live_aaaa', 'tenant', $4)`,
        [illegalInboundId, seedA.tenantId, seedA.agentId, "usr_live_check"],
      );
    } catch (error: unknown) {
      illegalInsertState = sqlStateOf(error);
    }
    const bootstrapId = newId("credential");
    let bootstrapAccepted = false;
    try {
      await superuser.query(
        `INSERT INTO agent_credentials_inbound
           (id, tenant_id, agent_id, type, key_hash, key_lookup, key_prefix, scope, created_by)
         VALUES ($1, $2, NULL, 'bootstrap', 'h', 'l', 'ak_live_bbbb', 'tenant', $3)`,
        [bootstrapId, seedA.tenantId, "usr_live_check"],
      );
      bootstrapAccepted = true;
    } catch {
      bootstrapAccepted = false;
    }
    const illegalRowExists = await superuser.query(
      "SELECT count(*)::int AS n FROM agent_credentials_inbound WHERE id = $1",
      [illegalInboundId],
    );
    check(
      "TC-CRED-LIVE-13",
      "组合约束下沉到库：非法组合被 CHECK 拒绝（23514）/ 合法 bootstrap 组合可落库",
      illegalInsertState === "23514" && illegalRowExists.rows[0]?.n === 0 && bootstrapAccepted,
      `sqlstate=${illegalInsertState} illegalRows=${illegalRowExists.rows[0]?.n} bootstrapAccepted=${bootstrapAccepted}`,
    );

    // ------------------------------------------------------------ LIVE-13
    // 认证前置例外策略：未设 `app.key_lookup` 时按 key 反查 0 行（fail-closed）；
    // 设成正确的 `key_lookup` → 恰好 1 行；设错 → 0 行。
    const lookupRow = await superuser.query(
      "SELECT key_lookup FROM agent_credentials_inbound WHERE id = $1",
      [inboundCreated.credential.id],
    );
    const keyLookup = String(lookupRow.rows[0]?.key_lookup);
    const freshApp = new Client({ connectionString: appUrl });
    await freshApp.connect();
    let unsetRows = -1;
    let unsetTenant: string | null = "unset";
    let unsetLookup: string | null = "unset";
    let hitRows = -1;
    let missRows = -1;
    try {
      const unsetState = await freshApp.query(
        "SELECT current_setting('app.tenant_id', true) AS t, current_setting('app.key_lookup', true) AS k",
      );
      unsetTenant = (unsetState.rows[0]?.t ?? null) as string | null;
      unsetLookup = (unsetState.rows[0]?.k ?? null) as string | null;
      unsetRows =
        (
          await freshApp.query(
            "SELECT count(*)::int AS n FROM agent_credentials_inbound WHERE key_lookup = $1",
            [keyLookup],
          )
        ).rows[0]?.n ?? -1;

      await freshApp.query("BEGIN");
      await freshApp.query("SELECT set_config('app.key_lookup', $1, true)", [keyLookup]);
      hitRows =
        (
          await freshApp.query(
            "SELECT count(*)::int AS n FROM agent_credentials_inbound WHERE key_lookup = $1",
            [keyLookup],
          )
        ).rows[0]?.n ?? -1;
      await freshApp.query("ROLLBACK");

      await freshApp.query("BEGIN");
      await freshApp.query("SELECT set_config('app.key_lookup', $1, true)", ["wrong-lookup"]);
      missRows =
        (
          await freshApp.query(
            "SELECT count(*)::int AS n FROM agent_credentials_inbound WHERE key_lookup = $1",
            [keyLookup],
          )
        ).rows[0]?.n ?? -1;
      await freshApp.query("ROLLBACK");
    } finally {
      await freshApp.end();
    }
    check(
      "TC-CRED-LIVE-14",
      "认证前置例外：未设 key_lookup → 0 行（fail-closed）/ 设对 → 恰好 1 行 / 设错 → 0 行",
      unsetTenant === null &&
        unsetLookup === null &&
        unsetRows === 0 &&
        hitRows === 1 &&
        missRows === 0,
      `unsetTenant=${String(unsetTenant)} unsetLookup=${String(unsetLookup)} unset=${unsetRows} hit=${hitRows} miss=${missRows}`,
    );
  } finally {
    await appPool.end();
    await superuser.end();
    stopDatabase();
    rmSync(keyDir, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok);
  logger.info(
    { total: results.length, failed: failed.length, cases: results.map((r) => r.id) },
    "真实数据库联调结论",
  );
  return failed.length === 0 ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, "联调失败");
    stopDatabase();
    process.exitCode = 1;
  });
