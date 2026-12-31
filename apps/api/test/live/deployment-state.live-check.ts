/**
 * 部署期望态迁移端点的**真实数据库联调**（VERIFICATION §19 的 **L-9**）。
 *
 * ## 为什么需要它
 *
 * 切片 A 的仓储层此前只有 `FakePool` 桩件：它断言的是 **SQL 形状**
 * （参数顺序、列名、WHERE 条件），**不是** SQL 的实际可执行性。
 * DDL 冒烟（T1~T11 / RLS-1~RLS-9）证明了**表结构**没问题，
 * 但"这条 UPDATE 在真实 PostgreSQL 16 上能不能跑、RLS 会不会挡、乐观锁会不会命中"
 * 仍然只有人眼读代码才能判断。本脚本把这件事变成**可复现的机器结论**。
 *
 * ## 跑什么
 *
 * 1. 用本机 Docker 起一个**真实** PostgreSQL 16 容器；
 * 2. 执行 `docs/data/database-ddl.sql`（真实 DDL，含 `FORCE ROW LEVEL SECURITY`
 *    与 `visor_app` 应用角色）；
 * 3. 播种两个租户的目录对象；
 * 4. 用**应用角色**（`NOSUPERUSER NOBYPASSRLS`）连库，把**真实仓储 + 真实审计落库
 *    + 真实 NestJS HTTP 表面**串起来，发真实 HTTP 请求；
 * 5. 逐条断言数据库里的**实际行状态**与**实际审计行**；
 * 6. 打印结论，失败即退出码非 0。
 *
 * ## 用法
 *
 * ```bash
 * pnpm exec tsx apps/api/test/live/deployment-state.live-check.ts
 * ```
 *
 * 需要本机 Docker 可用（`docker info` 通过）。
 *
 * ## 用例编号
 *
 * `TC-DEP-STATE-LIVE-1` ~ `TC-DEP-STATE-LIVE-9`。
 */

import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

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

import type { AuthorizationRepository } from "../../src/application/authorization/authorization.repository";
import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import {
  DisableDeploymentUseCase,
  EnableDeploymentUseCase,
} from "../../src/application/lifecycle/deployment-state.usecase";
import { DeploymentStateController } from "../../src/interface/agents/deployment-state.controller";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { PostgresAuditSink } from "../../src/infrastructure/audit/postgres-audit-sink";
import { PostgresDeploymentRepository } from "../../src/infrastructure/lifecycle/postgres-deployment.repository";
import { FakeAuditSink } from "../support/fakes";

const logger = createLogger({ service: "live-check" });

/** 容器名（固定，便于失败后手工进去看）。 */
const CONTAINER = "agentvisor-live-depstate";
/** 镜像：与生产同大版本（PostgreSQL 16）。 */
const IMAGE = "postgres:16-alpine";
/** 应用角色：DDL §9 创建，口令与 DDL 里的 `CHANGE_ME_IN_DEPLOY` 一致。 */
const APP_ROLE = "visor_app";
const APP_PASSWORD = "CHANGE_ME_IN_DEPLOY";
/** 超级用户口令（仅本机一次性容器）。 */
const SUPER_PASSWORD = "live_check_local_only";
/** DDL 路径。 */
const DDL_PATH = resolve(process.cwd(), "docs/data/database-ddl.sql");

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

  // 等 PostgreSQL 起来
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

  // 真实 DDL：表、CHECK、RLS 策略、应用角色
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
  readonly versionId: string;
  /** 期望态 draft 的部署：用于"启用"。 */
  readonly draftDeploymentId: string;
  /** 期望态 enabled 的部署：用于"禁用"。 */
  readonly enabledDeploymentId: string;
  /** 期望态 draft 的部署：用于"非法迁移"（draft 不能直接 disable）。 */
  readonly illegalDeploymentId: string;
}

/** 播种一个租户的完整目录对象链（租户 → 项目 → 环境 → 智能体 → 版本 → 部署）。 */
async function seedTenant(superuser: Client, subject: string): Promise<Seed> {
  const tenantId = newId("tenant");
  const projectId = newId("project");
  const environmentId = newId("environment");
  const agentId = newId("agent");
  const draftDeploymentId = newId("deployment");
  const enabledDeploymentId = newId("deployment");
  const illegalDeploymentId = newId("deployment");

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

  // 三条部署必须落在**三个不同版本**上：`uq_agent_deployments_active` 的唯一键含
  // `version_id`（同环境多版本共存是灰度前提），同版本再插第二条会被唯一索引挡下。
  const versionNumbers = ["1.0.0", "1.1.0", "1.2.0"];
  const versions = versionNumbers.map(() => newId("version"));
  for (const [index, versionId] of versions.entries()) {
    await superuser.query(
      `INSERT INTO agent_versions (id, tenant_id, agent_id, version, manifest, manifest_hash, created_by)
       VALUES ($1, $2, $3, $4, '{}'::jsonb, $5, $6)`,
      [versionId, tenantId, agentId, versionNumbers[index] ?? "1.0.0", "0".repeat(64), subject],
    );
  }

  const deployments: readonly (readonly [string, string, string])[] = [
    [draftDeploymentId, versions[0] ?? "", "draft"],
    [enabledDeploymentId, versions[1] ?? "", "enabled"],
    [illegalDeploymentId, versions[2] ?? "", "draft"],
  ];
  for (const [deploymentId, versionId, status] of deployments) {
    await superuser.query(
      `INSERT INTO agent_deployments (id, tenant_id, project_id, environment_id, agent_id, version_id, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [deploymentId, tenantId, projectId, environmentId, agentId, versionId, status, subject],
    );
  }

  return {
    tenantId,
    projectId,
    environmentId,
    agentId,
    versionId: versions[0] ?? "",
    draftDeploymentId,
    enabledDeploymentId,
    illegalDeploymentId,
  };
}

// ------------------------------------------------------------ HTTP 测试应用

/** 只返回固定角色的授权仓储（真实库联调不测 RBAC 表读取，那由契约测试覆盖）。 */
class LiveAuthorizationRepository implements AuthorizationRepository {
  constructor(
    private readonly roles: readonly Role[],
    private readonly tenantId: string,
  ) {}

  async findProjectRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
    void ctx;
    void userId;
    return this.roles;
  }

  async findTenantRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
    void ctx;
    void userId;
    return this.roles;
  }

  async findProjectTenant(ctx: RequestContext, projectId: string): Promise<string | null> {
    void ctx;
    void projectId;
    return this.tenantId;
  }
}

async function buildApp(appPool: Pool, tenantId: string): Promise<INestApplication> {
  const repository = new PostgresDeploymentRepository(appPool);
  const audit = new PostgresAuditSink(appPool);

  // **运行时事实补丁**：`tsx`（esbuild）**不发射** `emitDecoratorMetadata`，
  // 而 NestJS 的构造注入依赖 `design:paramtypes`——缺了它，控制器会被 `new` 成
  // 无参实例，依赖全是 `undefined`。生产构建走 `tsc`（有元数据），契约测试走
  // `ts-jest`（也是 tsc），所以只有本脚本需要补这一行。
  // **不改产品代码**：这里补的是"运行时事实"，不是业务逻辑。
  Reflect.defineMetadata(
    "design:paramtypes",
    [EnableDeploymentUseCase, DisableDeploymentUseCase],
    DeploymentStateController,
  );

  const moduleRef = await Test.createTestingModule({
    controllers: [DeploymentStateController],
    providers: [
      {
        provide: PRINCIPAL_RESOLVER,
        useValue: {
          resolve: async () => ({
            principal_type: "user" as const,
            subject: "usr_live_check",
            tenant_id: tenantId,
            agent_id: undefined,
            credential_id: undefined,
          }),
        },
      },
      {
        provide: AuthorizationService,
        useValue: new AuthorizationService(new LiveAuthorizationRepository(["operator"], tenantId)),
      },
      {
        provide: EnableDeploymentUseCase,
        useValue: new EnableDeploymentUseCase(repository, audit),
      },
      {
        provide: DisableDeploymentUseCase,
        useValue: new DisableDeploymentUseCase(repository, audit),
      },
      AuthGuard,
      PermissionGuard,
      { provide: AUDIT_SINK, useValue: new FakeAuditSink() },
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

// ---------------------------------------------------------------------- 主流程

async function main(): Promise<number> {
  logger.info({ container: CONTAINER, image: IMAGE }, "启动真实 PostgreSQL 16 容器");
  const port = await startDatabase();
  const superUrl = `postgres://postgres:${SUPER_PASSWORD}@127.0.0.1:${port}/agentvisor`;
  const appUrl = `postgres://${APP_ROLE}:${APP_PASSWORD}@127.0.0.1:${port}/agentvisor`;
  logger.info({ port }, "容器就绪，DDL 已灌入");

  const superuser = new Client({ connectionString: superUrl });
  await superuser.connect();
  const seeds = {
    a: await seedTenant(superuser, "usr_live_check"),
    b: await seedTenant(superuser, "usr_live_check_b"),
  };

  const appPool = createPool({
    connectionString: appUrl,
    applicationName: "agentvisor-live-check",
  });
  const app = await buildApp(appPool, seeds.a.tenantId);
  const server = app.getHttpServer();

  const base = (seed: Seed, deploymentId: string): string =>
    `/v1/projects/${seed.projectId}/agents/${seed.agentId}/deployments/${deploymentId}`;

  try {
    // L9-1 应用角色属性
    const roleRow = await superuser.query(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
      [APP_ROLE],
    );
    check(
      "TC-DEP-STATE-LIVE-1",
      "应用角色是 NOSUPERUSER NOBYPASSRLS",
      roleRow.rows[0]?.rolsuper === false && roleRow.rows[0]?.rolbypassrls === false,
      `rolsuper=${roleRow.rows[0]?.rolsuper} rolbypassrls=${roleRow.rows[0]?.rolbypassrls}`,
    );

    // L9-2 启用 draft 部署
    const enableResponse = await request(server).post(
      base(seeds.a, seeds.a.draftDeploymentId) + "/enable",
    );
    const rowAfterEnable = await superuser.query(
      "SELECT status, runtime_status FROM agent_deployments WHERE id = $1",
      [seeds.a.draftDeploymentId],
    );
    check(
      "TC-DEP-STATE-LIVE-2",
      "启用 draft 部署 → 200 / changed=true / 库内 status=enabled、runtime_status=unknown",
      enableResponse.status === 200 &&
        enableResponse.body.data?.changed === true &&
        enableResponse.body.data?.status === "enabled" &&
        rowAfterEnable.rows[0]?.status === "enabled" &&
        rowAfterEnable.rows[0]?.runtime_status === "unknown",
      `HTTP=${enableResponse.status} body=${JSON.stringify(enableResponse.body.data)} row=${JSON.stringify(rowAfterEnable.rows[0])}`,
    );

    // L9-3 审计落库
    const auditRows = await superuser.query(
      `SELECT action, resource_type, resource_id, detail
         FROM audit_events
        WHERE tenant_id = $1 AND resource_id = $2
        ORDER BY created_at`,
      [seeds.a.tenantId, seeds.a.draftDeploymentId],
    );
    const enableAudit = auditRows.rows.find((r) => r.action === "deployment.enable");
    check(
      "TC-DEP-STATE-LIVE-3",
      "写审计 deployment.enable（resource_type=deployment，detail 带 from/to）",
      enableAudit !== undefined &&
        enableAudit.resource_type === "deployment" &&
        enableAudit.detail?.from_status === "draft" &&
        enableAudit.detail?.to_status === "enabled",
      `audit=${JSON.stringify(auditRows.rows)}`,
    );

    // L9-4 幂等命中：不写库、不写审计
    const updatedAtBefore = await superuser.query(
      "SELECT updated_at FROM agent_deployments WHERE id = $1",
      [seeds.a.draftDeploymentId],
    );
    const idempotentResponse = await request(server).post(
      base(seeds.a, seeds.a.draftDeploymentId) + "/enable",
    );
    const auditCountAfter = await superuser.query(
      "SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND resource_id = $2",
      [seeds.a.tenantId, seeds.a.draftDeploymentId],
    );
    const updatedAtAfter = await superuser.query(
      "SELECT updated_at FROM agent_deployments WHERE id = $1",
      [seeds.a.draftDeploymentId],
    );
    check(
      "TC-DEP-STATE-LIVE-4",
      "幂等命中 → 200 / changed=false / 不写审计 / 不动 updated_at",
      idempotentResponse.status === 200 &&
        idempotentResponse.body.data?.changed === false &&
        auditCountAfter.rows[0]?.n === 1 &&
        String(updatedAtBefore.rows[0]?.updated_at) === String(updatedAtAfter.rows[0]?.updated_at),
      `HTTP=${idempotentResponse.status} body=${JSON.stringify(idempotentResponse.body.data)} auditCount=${auditCountAfter.rows[0]?.n}`,
    );

    // L9-5 禁用 enabled 部署
    const disableResponse = await request(server).post(
      base(seeds.a, seeds.a.enabledDeploymentId) + "/disable",
    );
    const rowAfterDisable = await superuser.query(
      "SELECT status, runtime_status FROM agent_deployments WHERE id = $1",
      [seeds.a.enabledDeploymentId],
    );
    const disableAudit = await superuser.query(
      "SELECT action, detail FROM audit_events WHERE tenant_id = $1 AND resource_id = $2 AND action = 'deployment.disable'",
      [seeds.a.tenantId, seeds.a.enabledDeploymentId],
    );
    check(
      "TC-DEP-STATE-LIVE-5",
      "禁用 enabled 部署 → 200 / changed=true / 库内 status=disabled、runtime_status=disabled / 写审计",
      disableResponse.status === 200 &&
        disableResponse.body.data?.changed === true &&
        disableResponse.body.data?.status === "disabled" &&
        rowAfterDisable.rows[0]?.status === "disabled" &&
        rowAfterDisable.rows[0]?.runtime_status === "disabled" &&
        disableAudit.rows.length === 1,
      `HTTP=${disableResponse.status} body=${JSON.stringify(disableResponse.body.data)} row=${JSON.stringify(rowAfterDisable.rows[0])} audit=${JSON.stringify(disableAudit.rows)}`,
    );

    // L9-6 非法迁移：draft 部署调 disable（draft 只允许 enable）
    const illegalResponse = await request(server).post(
      base(seeds.a, seeds.a.illegalDeploymentId) + "/disable",
    );
    const rowAfterIllegal = await superuser.query(
      "SELECT status FROM agent_deployments WHERE id = $1",
      [seeds.a.illegalDeploymentId],
    );
    const auditAfterIllegal = await superuser.query(
      "SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND resource_id = $2",
      [seeds.a.tenantId, seeds.a.illegalDeploymentId],
    );
    check(
      "TC-DEP-STATE-LIVE-6",
      "非法迁移 → 409 / 20012 / details 自解释 / 不写库不写审计",
      illegalResponse.status === 409 &&
        illegalResponse.body.code === ERROR_CODES.DEPLOYMENT_STATE_INVALID &&
        illegalResponse.body.details?.current_state === "draft" &&
        illegalResponse.body.details?.attempted_action === "disable" &&
        JSON.stringify(illegalResponse.body.details?.allowed_actions) ===
          JSON.stringify(["enable"]) &&
        rowAfterIllegal.rows[0]?.status === "draft" &&
        auditAfterIllegal.rows[0]?.n === 0,
      `HTTP=${illegalResponse.status} body=${JSON.stringify(illegalResponse.body)}`,
    );

    // L9-7 跨租户：租户 A 的主体去动租户 B 的部署
    const crossResponse = await request(server).post(
      base(seeds.b, seeds.b.draftDeploymentId) + "/enable",
    );
    const rowAfterCross = await superuser.query(
      "SELECT status FROM agent_deployments WHERE id = $1",
      [seeds.b.draftDeploymentId],
    );
    check(
      "TC-DEP-STATE-LIVE-7",
      "跨租户访问 → 404 / 20011 / 目标行未被改动",
      crossResponse.status === 404 &&
        crossResponse.body.code === ERROR_CODES.DEPLOYMENT_NOT_FOUND &&
        rowAfterCross.rows[0]?.status === "draft",
      `HTTP=${crossResponse.status} body=${JSON.stringify(crossResponse.body)}`,
    );

    // L9-8 RLS 兜底：应用角色直连 UPDATE 别的租户的行
    const rlsClient = await appPool.connect();
    let rlsAffected = -1;
    let rlsWithoutTenantAffected = -1;
    try {
      await rlsClient.query("BEGIN");
      await rlsClient.query("SELECT set_config('app.tenant_id', $1, true)", [seeds.a.tenantId]);
      const rlsResult = await rlsClient.query(
        "UPDATE agent_deployments SET status = 'enabled' WHERE id = $1",
        [seeds.b.draftDeploymentId],
      );
      rlsAffected = rlsResult.rowCount ?? 0;
      await rlsClient.query("ROLLBACK");

      await rlsClient.query("BEGIN");
      const noTenantResult = await rlsClient.query(
        "UPDATE agent_deployments SET status = 'enabled' WHERE id = $1",
        [seeds.b.draftDeploymentId],
      );
      rlsWithoutTenantAffected = noTenantResult.rowCount ?? 0;
      await rlsClient.query("ROLLBACK");
    } finally {
      rlsClient.release();
    }
    check(
      "TC-DEP-STATE-LIVE-8",
      "RLS 兜底：应用角色跨租户 UPDATE 影响 0 行（设了租户 / 没设租户都是 0）",
      rlsAffected === 0 && rlsWithoutTenantAffected === 0,
      `withTenant=${rlsAffected} withoutTenant=${rlsWithoutTenantAffected}`,
    );

    // L9-9 乐观锁：过期 from_status → 未命中，且不覆盖别人的状态
    const repository = new PostgresDeploymentRepository(appPool);
    const lockCtx: RequestContext = {
      tenant_id: seeds.a.tenantId,
      project_id: seeds.a.projectId,
      subject: "usr_live_check",
      principal_type: "user",
      roles: ["operator"],
      trace_id: "tr_live_check",
      request_id: "req_live_check",
    };
    const lockApplied = await repository.transitionDeploymentStatus(
      lockCtx,
      seeds.a.enabledDeploymentId,
      {
        from_status: "enabled",
        to_status: "disabled",
        runtime_status: "disabled",
      },
    );
    const rowAfterLock = await superuser.query(
      "SELECT status FROM agent_deployments WHERE id = $1",
      [seeds.a.enabledDeploymentId],
    );
    check(
      "TC-DEP-STATE-LIVE-9",
      "乐观锁未命中 → 返回 false，且不覆盖并发写入的状态",
      lockApplied === false && rowAfterLock.rows[0]?.status === "disabled",
      `applied=${lockApplied} row=${JSON.stringify(rowAfterLock.rows[0])}`,
    );
  } finally {
    await app.close();
    await appPool.end();
    await superuser.end();
    stopDatabase();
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
