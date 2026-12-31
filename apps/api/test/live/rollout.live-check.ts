/**
 * 灰度回滚与应急吊销的**真实栈演练**（VERIFICATION 的 **L-21**）。
 *
 * ## 为什么需要它
 *
 * M5 有两条**只能靠演练证明**的硬指标：
 *
 * | 指标     | 口径                                                        |
 * | -------- | ----------------------------------------------------------- |
 * | **M5-6** | 灰度发布可回滚 **≤ 5 分钟**（改权重 + 停旧部署）             |
 * | **M5-9** | 应急吊销 **≤ 5 分钟**                                        |
 *
 * 这两条的验收方式在 `docs/roadmap/milestones.md` §6.3 里写得很直白：
 * "回滚 / 密钥轮换 / 吊销演练各执行一次并计时"。
 * 于是它们**不是**单元测试能证明的东西——单元测试只能证明
 * "调 `PATCH weight=0` 会把权重写成 0"，证明不了
 * "**停掉**这条部署之后，真实流量真的回到旧版本上"。
 *
 * 更要命的是：这两个动作的**顺序**本身就是失败模式。
 * 只改权重不停部署，路由候选集里还留着那条 `enabled` 的部署——
 * 它的权重是 0，但它**还在候选集里**；只停部署不改权重，
 * 权重表与期望态就对不上了，回滚的人事后查不出"当时流量到底怎么分的"。
 *
 * 本脚本把整条链**按发布手册的顺序**跑一遍，并**计时**。
 *
 * ## 跑什么（全部是生产实现，没有一处是复刻逻辑）
 *
 * 1. 本机 Docker 起**真实** PostgreSQL 16 容器，灌 `docs/data/database-ddl.sql`；
 * 2. 播种两个租户（租户 A 拿来演练，租户 B 用来证跨租户 fail-closed）；
 * 3. 用**应用角色**（`visor_app`，`NOSUPERUSER NOBYPASSRLS`）连库，串起
 *    **真实 NestJS HTTP 表面** + **真实仓储** + **真实审计落库** +
 *    **真实灰度选路内核**（`selectDeployment`）+ **真实 Agent Key 校验**
 *    （`AgentKeyPrincipalResolver` + argon2id）；
 * 4. 逐条断言**库里的实际行**、**实际审计行**与**实际耗时**。
 *
 * ## 计时口径（与 `docs/engineering/release-rollout.md` §7.4 对齐）
 *
 * §7.4 把 5 分钟拆成四步：宣布 + 关闭开关 + 镜像回滚 + **权重/部署回退**。
 * 其中**只有第 4 步是平台能自己做的**，也是 M5-6 括注里点名的
 * "改权重 + 停旧部署"。因此本脚本：
 *
 * - 断言**第 4 步两步调用之和 ≤ 60 秒**（§7.4 给第 4 步的目标耗时）；
 * - 断言**从宣布回滚到流量确认回到旧版本 ≤ 300 秒**（M5-6 的总时限）。
 *
 * 宣布（人）与镜像回滚（k8s）不在本脚本的射程内——把它们假装成"已测"
 * 才是真正的造假。脚本**只**测平台侧能测的那部分，并在结论里写明口径。
 *
 * ## 用法
 *
 * ```bash
 * pnpm exec tsx apps/api/test/live/rollout.live-check.ts
 * ```
 *
 * 需要本机 Docker 可用（`docker info` 通过）。
 *
 * ## 用例编号
 *
 * `TC-ROLLOUT-LIVE-1` ~ `TC-ROLLOUT-LIVE-9`。
 */

import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { Client } from "pg";
import type { Pool } from "pg";
import { createLogger } from "@agentvisor/logger";
import { createPool } from "@agentvisor/db";
import { ERROR_CODES, newId } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import type { AuditSink } from "../../src/application/audit/audit-sink";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import {
  CreateCredentialUseCase,
  ListCredentialsUseCase,
  RevokeCredentialUseCase,
  RotateCredentialUseCase,
} from "../../src/application/credentials/credential.usecase";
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
import {
  DisableDeploymentUseCase,
  EnableDeploymentUseCase,
} from "../../src/application/lifecycle/deployment-state.usecase";
import { UpdateDeploymentUseCase } from "../../src/application/lifecycle/update-deployment.usecase";
import { DeploymentController } from "../../src/interface/agents/deployment.controller";
import { DeploymentStateController } from "../../src/interface/agents/deployment-state.controller";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { CredentialController } from "../../src/interface/credentials/credential.controller";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { PostgresAuditSink } from "../../src/infrastructure/audit/postgres-audit-sink";
import { PostgresAuthorizationRepository } from "../../src/infrastructure/authorization/postgres-authorization.repository";
import { Argon2AgentKeyIssuer } from "../../src/infrastructure/credentials/agent-key-issuer";
import { LocalEnvelopeCipher, selectDeployment } from "@agentvisor/agent-runtime";
import { PostgresAgentHeartbeatSource } from "../../src/infrastructure/credentials/postgres-agent-heartbeat-source";
import { PostgresCredentialDirectory } from "../../src/infrastructure/credentials/postgres-credential-directory";
import { PostgresInboundCredentialRepository } from "../../src/infrastructure/credentials/postgres-inbound-credential.repository";
import { PostgresOutboundCredentialRepository } from "../../src/infrastructure/credentials/postgres-outbound-credential.repository";
import { RandomOutboundKeyIssuer } from "../../src/infrastructure/credentials/random-outbound-key-issuer";
import { PostgresDeploymentRepository } from "../../src/infrastructure/lifecycle/postgres-deployment.repository";
import { AgentKeyPrincipalResolver } from "../../src/infrastructure/identity/agent-key-principal.resolver";
import { PostgresInboundCredentialStore } from "../../src/infrastructure/identity/postgres-inbound-credential.store";

const logger = createLogger({ service: "live-check" });

/** 容器名（固定，便于失败后手工进去看）。 */
const CONTAINER = "agentvisor-live-rollout";
/** 镜像：与生产同大版本（PostgreSQL 16）。 */
const IMAGE = "postgres:16-alpine";
/** 应用角色：DDL §9 创建，口令与 DDL 里的 `CHANGE_ME_IN_DEPLOY` 一致。 */
const APP_ROLE = "visor_app";
const APP_PASSWORD = "CHANGE_ME_IN_DEPLOY";
/** 超级用户口令（仅本机一次性容器）。 */
const SUPER_PASSWORD = "live_check_local_only";
/** DDL 路径。 */
const DDL_PATH = resolve(process.cwd(), "docs/data/database-ddl.sql");
/** 本次联调用的 KEK 标识。 */
const KEK_ID = "agentvisor-live-kek";
/** pepper（≥32 字节）：签发与校验必须用**同一份**，否则连"吊销前可用"都证不了。 */
const PEPPER = "live_rollout_pepper_at_least_32_bytes_long!!";
/** Agent Key 前缀。 */
const KEY_PREFIX = "ak_roll";
/** 心跳间隔（秒）——写进种子版本的 Manifest，双活窗口 = 倍数 × 该值。 */
const HEARTBEAT_INTERVAL_SEC = 30;
/** 双活窗口倍数（对应 `AUTH_CREDENTIAL_GRACE_MULTIPLIER` 的默认口径）。 */
const GRACE_MULTIPLIER = 2;

/** 演练主体（租户 A / 租户 B）。 */
const SUBJECT_A = "usr_live_rollout_a";
const SUBJECT_B = "usr_live_rollout_b";

/** M5-6：回滚总时限（秒）。 */
const ROLLBACK_BUDGET_SEC = 300;
/** release-rollout §7.4：第 4 步「权重 / 部署回退」的目标耗时（秒）。 */
const ROLLBACK_STEP_BUDGET_SEC = 60;
/** M5-9：应急吊销时限（秒）。 */
const REVOKE_BUDGET_SEC = 300;
/** 灰度分流偏差上限（M2-3 / RL-08）：±2%（绝对百分点）。 */
const GRAY_DEVIATION_LIMIT = 0.02;
/** 分流采样数（M2-3 / RL-08 要求样本 ≥ 10000）。 */
const GRAY_SAMPLE_SIZE = 10_000;
/** 灰度权重（0 ~ 100，100 = 满额）：稳定版 90 / 灰度版 10 → 期望命中 10%。 */
const STABLE_WEIGHT = 90;
const CANARY_WEIGHT = 10;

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
 * 但紧接着灌 DDL 会撞上 "the database system is shutting down"。
 *
 * 判据是「**容器的 PID 1 是 postgres**」（入口脚本最终 `exec postgres`，
 * initdb 阶段 PID 1 还是 `bash`），再加一次**真查询**确认它确实能应答。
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

/** 起容器 → 等就绪 → 灌真实 DDL。 */
async function startDatabase(): Promise<number> {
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
  readonly agentId: string;
  /** 稳定版部署（回滚后的承载体）。 */
  readonly stableDeploymentId: string;
  /** 灰度版部署（开闸后被回滚掉的那条）。 */
  readonly canaryDeploymentId: string;
}

/**
 * 播种一个租户的完整目录对象链（租户 → 项目 → 环境 → 智能体 → 版本 → 部署）。
 *
 * 两条部署落在**两个不同版本**上：`uq_agent_deployments_active` 的唯一键含
 * `version_id`（同环境多版本共存是灰度前提），同版本再插第二条会被唯一索引挡下。
 */
async function seedTenant(superuser: Client, subject: string): Promise<Seed> {
  const tenantId = newId("tenant");
  const projectId = newId("project");
  const environmentId = newId("environment");
  const agentId = newId("agent");
  const stableDeploymentId = newId("deployment");
  const canaryDeploymentId = newId("deployment");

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
    `INSERT INTO project_members (id, tenant_id, project_id, user_id, role)
     VALUES ($1, $2, $3, $4, 'project_admin')`,
    [newId("member"), tenantId, projectId, subject],
  );

  const versions = ["1.0.0", "1.1.0"];
  const versionIds = versions.map(() => newId("version"));
  for (const [index, versionId] of versionIds.entries()) {
    await superuser.query(
      `INSERT INTO agent_versions (id, tenant_id, agent_id, version, manifest, manifest_hash, created_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [
        versionId,
        tenantId,
        agentId,
        versions[index] ?? "1.0.0",
        JSON.stringify({
          schema_version: "1.0",
          runtime: { heartbeat_interval_sec: HEARTBEAT_INTERVAL_SEC },
        }),
        "0".repeat(64),
        subject,
      ],
    );
  }

  // 两条部署都是 `enabled`（都进路由候选集），靠 **weight** 分配流量：
  // 稳定版 90 / 灰度版 10 —— 这正是灰度开闸前的形态。
  const deployments: readonly (readonly [string, string, number])[] = [
    [stableDeploymentId, versionIds[0] ?? "", STABLE_WEIGHT],
    [canaryDeploymentId, versionIds[1] ?? "", CANARY_WEIGHT],
  ];
  for (const [deploymentId, versionId, weight] of deployments) {
    await superuser.query(
      `INSERT INTO agent_deployments
         (id, tenant_id, project_id, environment_id, agent_id, version_id,
          status, runtime_status, weight, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'enabled', 'online', $7, $8)`,
      [deploymentId, tenantId, projectId, environmentId, agentId, versionId, weight, subject],
    );
  }

  return {
    tenantId,
    projectId,
    environmentId,
    agentId,
    stableDeploymentId,
    canaryDeploymentId,
  };
}

// ------------------------------------------------------------ HTTP 测试应用

/**
 * 按请求头里的 `x-live-subject` 解析主体。
 *
 * **为什么需要它**：跨租户用例要求"**同一个 HTTP 表面**上换主体"——
 * 如果主体是写死的，就只能靠"另一个进程/另一个 app 实例"来换，
 * 那条路径就不再是"平台的认证表面"了。
 *
 * 主体到租户的映射来自**种子数据**（不是硬编码），因此它不会与库里
 * 的租户关系漂移。JWT 验签不在本脚本的射程内（那是 OIDC 侧的职责），
 * 这里替代的是"请求头 → 主体"这一步。
 */
class LivePrincipalResolver {
  constructor(
    private readonly tenantsBySubject: ReadonlyMap<string, string>,
    private readonly roles: readonly Role[],
  ) {}

  async resolve(headers: Record<string, string | string[] | undefined>): Promise<{
    principal_type: "user";
    subject: string;
    tenant_id: string;
    agent_id: undefined;
    credential_id: undefined;
  }> {
    const raw = headers["x-live-subject"];
    const subject = Array.isArray(raw) ? raw[0] : raw;
    if (subject === undefined || subject.length === 0) {
      throw new Error("缺少 x-live-subject");
    }
    const tenantId = this.tenantsBySubject.get(subject);
    if (tenantId === undefined) {
      throw new Error(`未知主体：${subject}`);
    }
    void this.roles;
    return {
      principal_type: "user",
      subject,
      tenant_id: tenantId,
      agent_id: undefined,
      credential_id: undefined,
    };
  }
}

async function buildApp(
  appPool: Pool,
  tenantsBySubject: ReadonlyMap<string, string>,
): Promise<INestApplication> {
  const deploymentRepository = new PostgresDeploymentRepository(appPool);
  const audit: AuditSink = new PostgresAuditSink(appPool);
  const directory = new PostgresCredentialDirectory(appPool);
  const inboundRepository = new PostgresInboundCredentialRepository(appPool);
  const outboundRepository = new PostgresOutboundCredentialRepository(appPool);
  const heartbeatSource = new PostgresAgentHeartbeatSource(appPool);

  // 出向凭证需要信封加密；本演练只走**入向**吊销，出向一侧装配真实实现
  // 只是为了让 `CredentialController` 的四个依赖都是生产件。
  const keyDir = mkdtempSync(join(tmpdir(), "agentvisor-live-rollout-kek-"));
  const masterKeyFile = join(keyDir, "master.key");
  writeFileSync(masterKeyFile, "a".repeat(64), "utf8");
  const cipher = new LocalEnvelopeCipher({ kekId: KEK_ID, masterKeyFile });
  const outboundIssuer = new RandomOutboundKeyIssuer("sk_roll");
  const agentKeyIssuer = new Argon2AgentKeyIssuer({
    pepper: PEPPER,
    keyPrefix: KEY_PREFIX,
    defaultTtlSeconds: 3600,
  });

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

  // **运行时事实补丁**：`tsx`（esbuild）**不发射** `emitDecoratorMetadata`，
  // 而 NestJS 的构造注入依赖 `design:paramtypes`——缺了它，控制器会被 `new` 成
  // 无参实例，依赖全是 `undefined`。生产构建走 `tsc`（有元数据），契约测试走
  // `ts-jest`（也是 tsc），所以只有本脚本需要补这一行。
  // **不改产品代码**：这里补的是"运行时事实"，不是业务逻辑。
  Reflect.defineMetadata("design:paramtypes", [UpdateDeploymentUseCase], DeploymentController);
  Reflect.defineMetadata(
    "design:paramtypes",
    [EnableDeploymentUseCase, DisableDeploymentUseCase],
    DeploymentStateController,
  );
  Reflect.defineMetadata(
    "design:paramtypes",
    [
      ListCredentialsUseCase,
      CreateCredentialUseCase,
      RotateCredentialUseCase,
      RevokeCredentialUseCase,
    ],
    CredentialController,
  );

  const moduleRef = await Test.createTestingModule({
    controllers: [DeploymentController, DeploymentStateController, CredentialController],
    providers: [
      {
        provide: PRINCIPAL_RESOLVER,
        useValue: new LivePrincipalResolver(tenantsBySubject, ["project_admin"]),
      },
      {
        provide: AuthorizationService,
        useValue: new AuthorizationService(new PostgresAuthorizationRepository(appPool)),
      },
      {
        provide: UpdateDeploymentUseCase,
        useValue: new UpdateDeploymentUseCase(deploymentRepository, audit),
      },
      {
        provide: EnableDeploymentUseCase,
        useValue: new EnableDeploymentUseCase(deploymentRepository, audit),
      },
      {
        provide: DisableDeploymentUseCase,
        useValue: new DisableDeploymentUseCase(deploymentRepository, audit),
      },
      {
        provide: ListCredentialsUseCase,
        useValue: new ListCredentialsUseCase(directory),
      },
      {
        provide: CreateCredentialUseCase,
        useValue: new CreateCredentialUseCase(createInbound, createOutbound),
      },
      {
        provide: RotateCredentialUseCase,
        useValue: new RotateCredentialUseCase(directory, rotateInbound, rotateOutbound),
      },
      {
        provide: RevokeCredentialUseCase,
        useValue: new RevokeCredentialUseCase(directory, revokeInbound, revokeOutbound),
      },
      AuthGuard,
      PermissionGuard,
      { provide: AUDIT_SINK, useValue: audit },
    ],
  }).compile();

  const instance = moduleRef.createNestApplication();
  // 把被归一为 50001 的**原始异常**打出来——联调脚本必须能看到根因，
  // 否则只会得到一句"平台内部错误"。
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

// ------------------------------------------------------------------ 路由采样

/**
 * 从真实库里取该 agent 的**路由候选集**（`status='enabled'`）。
 *
 * 候选集的口径由 DDL 的路由索引 `idx_agent_deployments_route` 决定：
 * `(tenant_id, project_id, environment_id, agent_id) WHERE status = 'enabled'`。
 * 状态过滤是**仓储层**的责任，领域内核 `selectDeployment` 不重复过滤——
 * 这里的查询就是那次过滤。
 */
async function readRoutableDeployments(
  pool: Pool,
  ctx: RequestContext,
  agentId: string,
): Promise<readonly { deployment_id: string; version_id: string; weight: number }[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.tenant_id]);
    const result = await client.query<{ id: string; version_id: string; weight: number }>(
      `SELECT id, version_id, weight
         FROM agent_deployments
        WHERE tenant_id = $1
          AND agent_id = $2
          AND status = 'enabled'
        ORDER BY id`,
      [ctx.tenant_id, agentId],
    );
    await client.query("COMMIT");
    return result.rows.map((row) => ({
      deployment_id: row.id,
      version_id: row.version_id,
      weight: row.weight,
    }));
  } finally {
    client.release();
  }
}

/** 按真实内核抽 `sampleSize` 次，记录命中分布。 */
function sampleRouting(
  candidates: readonly { deployment_id: string; version_id: string; weight: number }[],
  agentId: string,
  sampleSize: number,
): Map<string, number> {
  const hits = new Map<string, number>();
  for (let index = 0; index < sampleSize; index += 1) {
    const selection = selectDeployment(candidates, { agent_id: agentId });
    hits.set(selection.deployment_id, (hits.get(selection.deployment_id) ?? 0) + 1);
  }
  return hits;
}

// ---------------------------------------------------------------------- 主流程

async function main(): Promise<number> {
  logger.info({ container: CONTAINER, image: IMAGE }, "启动真实 PostgreSQL 16 容器");
  const port = await startDatabase();
  const superUrl = `postgres://postgres:${SUPER_PASSWORD}@127.0.0.1:${port}/agentvisor`;
  const appUrl = `postgres://${APP_ROLE}:${APP_PASSWORD}@127.0.0.1:${port}/agentvisor`;
  logger.info({ port }, "容器就绪，DDL 已灌入");

  const superuser = new Client({ connectionString: superUrl });
  await superuser.connect();
  const seedA = await seedTenant(superuser, SUBJECT_A);
  const seedB = await seedTenant(superuser, SUBJECT_B);

  const appPool = createPool({
    connectionString: appUrl,
    applicationName: "agentvisor-live-rollout",
  });

  const keyDir = mkdtempSync(join(tmpdir(), "agentvisor-live-rollout-kek-"));
  const masterKeyFile = join(keyDir, "master.key");
  writeFileSync(masterKeyFile, "a".repeat(64), "utf8");
  void masterKeyFile;

  const tenantsBySubject = new Map<string, string>([
    [SUBJECT_A, seedA.tenantId],
    [SUBJECT_B, seedB.tenantId],
  ]);

  const app = await buildApp(appPool, tenantsBySubject);
  const server = app.getHttpServer();

  const ctxA: RequestContext = {
    tenant_id: seedA.tenantId,
    project_id: seedA.projectId,
    subject: SUBJECT_A,
    principal_type: "user",
    roles: ["project_admin"],
    trace_id: "tr_live_rollout",
    request_id: "req_live_rollout",
  };
  const headersA = { "x-live-subject": SUBJECT_A };
  const headersB = { "x-live-subject": SUBJECT_B };

  const deploymentBase = (seed: Seed, deploymentId: string): string =>
    `/v1/projects/${seed.projectId}/agents/${seed.agentId}/deployments/${deploymentId}`;

  try {
    // ------------------------------------------------------------- LIVE-1
    // 应用角色属性 + 两张表的 RLS 开关。
    const roleRow = await superuser.query(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
      [APP_ROLE],
    );
    const rlsRows = await superuser.query(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('agent_deployments', 'agent_credentials_inbound')
        ORDER BY c.relname`,
    );
    const rlsByName = new Map(rlsRows.rows.map((row) => [row.relname as string, row]));
    const deploymentsRls = rlsByName.get("agent_deployments");
    const inboundRls = rlsByName.get("agent_credentials_inbound");
    check(
      "TC-ROLLOUT-LIVE-1",
      "应用角色 NOSUPERUSER NOBYPASSRLS + 部署表/凭证表 ENABLE/FORCE ROW LEVEL SECURITY",
      roleRow.rows[0]?.rolsuper === false &&
        roleRow.rows[0]?.rolbypassrls === false &&
        deploymentsRls?.relrowsecurity === true &&
        deploymentsRls?.relforcerowsecurity === true &&
        inboundRls?.relrowsecurity === true &&
        inboundRls?.relforcerowsecurity === true,
      `rolsuper=${roleRow.rows[0]?.rolsuper} rolbypassrls=${roleRow.rows[0]?.rolbypassrls} rls=${JSON.stringify(rlsRows.rows)}`,
    );

    // ------------------------------------------------------------- LIVE-2
    // 灰度开闸：PATCH weight。立即生效、不改期望态、写审计。
    const openResponse = await request(server)
      .patch(deploymentBase(seedA, seedA.canaryDeploymentId))
      .set(headersA)
      .send({ weight: CANARY_WEIGHT });
    const rowAfterOpen = await superuser.query(
      "SELECT weight, status FROM agent_deployments WHERE id = $1",
      [seedA.canaryDeploymentId],
    );
    const openAudit = await superuser.query(
      `SELECT action, resource_type, resource_id, detail
         FROM audit_events
        WHERE tenant_id = $1 AND resource_id = $2 AND action = 'deployment.update'`,
      [seedA.tenantId, seedA.canaryDeploymentId],
    );
    const openDetail = (openAudit.rows[0]?.detail ?? {}) as { changed_fields?: unknown };
    check(
      "TC-ROLLOUT-LIVE-2",
      "灰度开闸 PATCH weight=10 → 200 / changed_fields=[weight] / 库内 weight 立即生效 / 写审计 deployment.update",
      openResponse.status === 200 &&
        Array.isArray(openResponse.body.data?.changed_fields) &&
        openResponse.body.data?.changed_fields.length === 1 &&
        openResponse.body.data?.changed_fields[0] === "weight" &&
        openResponse.body.data?.weight === CANARY_WEIGHT &&
        rowAfterOpen.rows[0]?.weight === CANARY_WEIGHT &&
        rowAfterOpen.rows[0]?.status === "enabled" &&
        openAudit.rows.length === 1 &&
        openAudit.rows[0]?.resource_type === "deployment" &&
        Array.isArray(openDetail.changed_fields) &&
        openDetail.changed_fields.includes("weight"),
      `HTTP=${openResponse.status} body=${JSON.stringify(openResponse.body.data)} row=${JSON.stringify(rowAfterOpen.rows[0])} audit=${JSON.stringify(openAudit.rows)}`,
    );

    // ------------------------------------------------------------- LIVE-3
    // 灰度分流偏差（M2-3 / RL-08）：真实内核 + 真实候选集 + 10000 次采样。
    const candidates = await readRoutableDeployments(appPool, ctxA, seedA.agentId);
    const hits = sampleRouting(candidates, seedA.agentId, GRAY_SAMPLE_SIZE);
    const canaryHits = hits.get(seedA.canaryDeploymentId) ?? 0;
    const stableHits = hits.get(seedA.stableDeploymentId) ?? 0;
    const canaryRate = canaryHits / GRAY_SAMPLE_SIZE;
    const deviation = Math.abs(canaryRate - CANARY_WEIGHT / 100);
    check(
      "TC-ROLLOUT-LIVE-3",
      "灰度分流偏差 ≤ ±2%（权重 90/10 → 期望命中 10%，样本 10000，M2-3 / RL-08）",
      candidates.length === 2 &&
        GRAY_SAMPLE_SIZE >= 10_000 &&
        stableHits + canaryHits === GRAY_SAMPLE_SIZE &&
        deviation <= GRAY_DEVIATION_LIMIT,
      `候选=${candidates.length} 命中灰度版=${canaryHits} 命中稳定版=${stableHits} 实际=${(canaryRate * 100).toFixed(3)}% 期望=10% 偏差=${(deviation * 100).toFixed(3)}%`,
    );

    // ------------------------------------------------------------- LIVE-4
    // **M5-6 回滚演练（计时）**：按 release-rollout §7.2 步骤 4 的顺序，
    // 先「改权重」再「停旧部署」，最后确认流量真的回到旧版本。
    const rollbackStarted = Date.now();
    const weightResponse = await request(server)
      .patch(deploymentBase(seedA, seedA.canaryDeploymentId))
      .set(headersA)
      .send({ weight: 0 });
    const disableResponse = await request(server)
      .post(deploymentBase(seedA, seedA.canaryDeploymentId) + "/disable")
      .set(headersA);
    const rollbackStepMs = Date.now() - rollbackStarted;

    // 回滚后：灰度版不再是候选；稳定版独占 100% 流量。
    const candidatesAfterRollback = await readRoutableDeployments(appPool, ctxA, seedA.agentId);
    const hitsAfterRollback = sampleRouting(
      candidatesAfterRollback,
      seedA.agentId,
      GRAY_SAMPLE_SIZE,
    );
    const stableAfterRollback = hitsAfterRollback.get(seedA.stableDeploymentId) ?? 0;
    const canaryAfterRollback = hitsAfterRollback.get(seedA.canaryDeploymentId) ?? 0;
    const rollbackTotalMs = Date.now() - rollbackStarted;

    check(
      "TC-ROLLOUT-LIVE-4",
      "M5-6 回滚演练：改权重 + 停旧部署 ≤ 60 秒；宣布回滚 → 流量回到旧版本 ≤ 300 秒",
      weightResponse.status === 200 &&
        weightResponse.body.data?.weight === 0 &&
        disableResponse.status === 200 &&
        disableResponse.body.data?.changed === true &&
        disableResponse.body.data?.status === "disabled" &&
        rollbackStepMs <= ROLLBACK_STEP_BUDGET_SEC * 1000 &&
        rollbackTotalMs <= ROLLBACK_BUDGET_SEC * 1000 &&
        candidatesAfterRollback.length === 1 &&
        stableAfterRollback === GRAY_SAMPLE_SIZE &&
        canaryAfterRollback === 0,
      `weight HTTP=${weightResponse.status} body=${JSON.stringify(weightResponse.body.data)} disable HTTP=${disableResponse.status} body=${JSON.stringify(disableResponse.body.data)} 第4步=${rollbackStepMs}ms 总耗时=${rollbackTotalMs}ms 回滚后命中 稳定版=${stableAfterRollback} 灰度版=${canaryAfterRollback}`,
    );

    // ------------------------------------------------------------- LIVE-5
    // 回滚终态：期望态、权重与审计三者一致。
    const rowsAfterRollback = await superuser.query(
      "SELECT id, status, runtime_status, weight FROM agent_deployments WHERE tenant_id = $1 ORDER BY id",
      [seedA.tenantId],
    );
    const rowById = new Map(rowsAfterRollback.rows.map((row) => [row.id as string, row]));
    const stableRow = rowById.get(seedA.stableDeploymentId);
    const canaryRow = rowById.get(seedA.canaryDeploymentId);
    const rollbackAudit = await superuser.query(
      `SELECT action, resource_type, resource_id, detail FROM audit_events
        WHERE tenant_id = $1
          AND resource_id IN ($2, $3)
          AND action IN ('deployment.update', 'deployment.disable')
        ORDER BY created_at, id`,
      [seedA.tenantId, seedA.canaryDeploymentId, seedA.stableDeploymentId],
    );
    const updateActions = rollbackAudit.rows.filter((row) => row.action === "deployment.update");
    const disableActions = rollbackAudit.rows.filter((row) => row.action === "deployment.disable");
    check(
      "TC-ROLLOUT-LIVE-5",
      "回滚终态：灰度版 weight=0 + status=disabled + runtime_status=disabled；稳定版仍 enabled；审计有 deployment.update 与 deployment.disable",
      canaryRow?.weight === 0 &&
        canaryRow?.status === "disabled" &&
        canaryRow?.runtime_status === "disabled" &&
        stableRow?.status === "enabled" &&
        updateActions.length >= 2 &&
        disableActions.length === 1 &&
        disableActions[0]?.resource_id === seedA.canaryDeploymentId,
      `灰度版=${JSON.stringify(canaryRow)} 稳定版=${JSON.stringify(stableRow)} 审计=${JSON.stringify(rollbackAudit.rows)}`,
    );

    // ------------------------------------------------------------- LIVE-6
    // 跨租户 fail-closed：租户 A 的主体去改租户 B 的部署。
    //
    // **必须配一条阳性对照**：如果租户 B 主体改**自己的**部署也被拒，
    // 那就只证明了"这个端点坏了"，没证明"租户边界在起作用"。
    const crossResponse = await request(server)
      .patch(deploymentBase(seedB, seedB.canaryDeploymentId))
      .set(headersA)
      .send({ weight: 5 });
    const rowAfterCross = await superuser.query(
      "SELECT weight FROM agent_deployments WHERE id = $1",
      [seedB.canaryDeploymentId],
    );
    const ownResponse = await request(server)
      .patch(deploymentBase(seedB, seedB.canaryDeploymentId))
      .set(headersB)
      .send({ weight: 5 });
    const rowAfterOwn = await superuser.query(
      "SELECT weight FROM agent_deployments WHERE id = $1",
      [seedB.canaryDeploymentId],
    );
    check(
      "TC-ROLLOUT-LIVE-6",
      "跨租户改权重 → 403 / 40001（RLS 查不到对方项目成员）/ 目标行未被改动；租户 B 改自己的 → 200",
      crossResponse.status === 403 &&
        crossResponse.body.code === ERROR_CODES.PROJECT_FORBIDDEN &&
        rowAfterCross.rows[0]?.weight === CANARY_WEIGHT &&
        ownResponse.status === 200 &&
        ownResponse.body.data?.weight === 5 &&
        rowAfterOwn.rows[0]?.weight === 5,
      `跨租户 HTTP=${crossResponse.status} body=${JSON.stringify(crossResponse.body)} row=${JSON.stringify(rowAfterCross.rows[0])} 本租户 HTTP=${ownResponse.status} body=${JSON.stringify(ownResponse.body.data)} row=${JSON.stringify(rowAfterOwn.rows[0])}`,
    );

    // ------------------------------------------------------------- LIVE-7
    // 应急吊销演练（M5-9，计时）。
    //
    // 先用**真实**的 Agent Key 校验器证明"吊销前这把 key 是能用的"——
    // 不证这一条，"吊销后不能用"可能只是"它从来就不能用"。
    const inboundRepository = new PostgresInboundCredentialRepository(appPool);
    const agentKeyIssuer = new Argon2AgentKeyIssuer({
      pepper: PEPPER,
      keyPrefix: KEY_PREFIX,
      defaultTtlSeconds: 3600,
    });
    const createInbound = new CreateInboundCredentialUseCase(
      inboundRepository,
      agentKeyIssuer,
      new PostgresAuditSink(appPool),
    );
    const issued = await createInbound.execute(
      { agent_id: seedA.agentId, direction: "inbound", type: "api_key" },
      ctxA,
    );
    const credentialId = issued.credential.id;
    const plaintextKey = issued.key;

    const resolver = new AgentKeyPrincipalResolver(
      new PostgresInboundCredentialStore(appPool, PEPPER),
      { pepper: PEPPER },
    );

    let resolvedBefore = false;
    try {
      const principal = await resolver.resolve({ "x-agent-key": plaintextKey });
      resolvedBefore = principal.principal_type === "agent";
    } catch {
      resolvedBefore = false;
    }

    const revokeStarted = Date.now();
    const revokeResponse = await request(server)
      .delete(`/v1/projects/${seedA.projectId}/agents/${seedA.agentId}/credentials/${credentialId}`)
      .set(headersA);
    let revokeReason = "";
    let revokeCode = 0;
    try {
      await resolver.resolve({ "x-agent-key": plaintextKey });
    } catch (error: unknown) {
      const details = (error as { details?: { reason?: string } }).details;
      revokeCode = (error as { code?: number }).code ?? 0;
      revokeReason = details?.reason ?? "";
    }
    const revokeTotalMs = Date.now() - revokeStarted;

    check(
      "TC-ROLLOUT-LIVE-7",
      "M5-9 吊销演练：吊销前 key 可用；DELETE 后 ≤ 300 秒内旧 key 失效（40008 / reason=revoked）",
      resolvedBefore === true &&
        revokeResponse.status === 200 &&
        revokeResponse.body.data?.changed === true &&
        revokeResponse.body.data?.status === "revoked" &&
        revokeTotalMs <= REVOKE_BUDGET_SEC * 1000 &&
        revokeCode === ERROR_CODES.AGENT_KEY_INVALID &&
        revokeReason === "revoked",
      `吊销前可用=${resolvedBefore} HTTP=${revokeResponse.status} body=${JSON.stringify(revokeResponse.body.data)} 校验结果 code=${revokeCode} reason=${revokeReason} 耗时=${revokeTotalMs}ms`,
    );

    // ------------------------------------------------------------- LIVE-8
    // 吊销终态：库内状态 + 审计。
    const credentialRow = await superuser.query(
      "SELECT status, revoked_at, key_hash, key_lookup FROM agent_credentials_inbound WHERE id = $1",
      [credentialId],
    );
    const revokeAudit = await superuser.query(
      `SELECT action, resource_type, resource_id, detail
         FROM audit_events
        WHERE tenant_id = $1 AND resource_id = $2 AND action = 'credential.revoke'`,
      [seedA.tenantId, credentialId],
    );
    const revokeDetail = (revokeAudit.rows[0]?.detail ?? {}) as Record<string, unknown>;
    check(
      "TC-ROLLOUT-LIVE-8",
      "吊销终态：库内 status=revoked / revoked_at 非空 / 审计 credential.revoke / 明文与哈希都不在审计详情里",
      credentialRow.rows[0]?.status === "revoked" &&
        credentialRow.rows[0]?.revoked_at !== null &&
        revokeAudit.rows.length === 1 &&
        revokeAudit.rows[0]?.resource_type === "credential" &&
        revokeDetail["direction"] === "inbound" &&
        !("key_hash" in revokeDetail) &&
        !("key_lookup" in revokeDetail) &&
        !("key" in revokeDetail),
      `row=${JSON.stringify(credentialRow.rows[0])} audit=${JSON.stringify(revokeAudit.rows)}`,
    );

    // ------------------------------------------------------------- LIVE-9
    // 吊销幂等：再次吊销 → changed=false，且**不重复**写审计。
    const revokeAgain = await request(server)
      .delete(`/v1/projects/${seedA.projectId}/agents/${seedA.agentId}/credentials/${credentialId}`)
      .set(headersA);
    const auditAfterAgain = await superuser.query(
      `SELECT count(*)::int AS n FROM audit_events
        WHERE tenant_id = $1 AND resource_id = $2 AND action = 'credential.revoke'`,
      [seedA.tenantId, credentialId],
    );
    check(
      "TC-ROLLOUT-LIVE-9",
      "吊销幂等：再次 DELETE → 200 / changed=false / 不重复写审计",
      revokeAgain.status === 200 &&
        revokeAgain.body.data?.changed === false &&
        revokeAgain.body.data?.status === "revoked" &&
        auditAfterAgain.rows[0]?.n === 1,
      `HTTP=${revokeAgain.status} body=${JSON.stringify(revokeAgain.body.data)} auditCount=${auditAfterAgain.rows[0]?.n}`,
    );
  } finally {
    await app.close();
    await appPool.end();
    await superuser.end();
    stopDatabase();
    rmSync(keyDir, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok);
  logger.info(
    { total: results.length, failed: failed.length, cases: results.map((r) => r.id) },
    "灰度回滚与吊销演练结论",
  );
  return failed.length === 0 ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, "演练失败");
    stopDatabase();
    process.exitCode = 1;
  });
