/**
 * 告警管理端点的**真实数据库联调**（VERIFICATION §23 的 **L-19**）。
 *
 * ## 为什么需要它
 *
 * 告警链路的仓储层此前只有 `FakePool` 桩件：它断言的是 **SQL 形状**
 * （参数顺序、列名、WHERE 条件），**不是** SQL 的实际可执行性。
 * DDL 冒烟证明了**表结构**没问题，但下面这几件事仍然只有人眼读代码才能判断：
 *
 *   ① `channels` 这列 JSONB 在真实 PostgreSQL 16 上能不能插进去（`::jsonb` 标注）；
 *   ② `threshold` 是 `NUMERIC`——回读时是不是字符串（会污染响应 JSON）；
 *   ③ `expr` 里的 `[5m]` 是不是真的被展开成了合法的时间字面量；
 *   ④ ack 的 `UPDATE ... AND status <> 'resolved'` 在真实库上会不会把终态告警改回 `acked`；
 *   ⑤ RLS 在 `alert_rules` / `alerts` 上是不是真的挡住了跨租户读写；
 *   ⑥ `ON DELETE CASCADE` 是不是真的把告警实例带走了。
 *
 * 本脚本把这件事变成**可复现的机器结论**。
 *
 * ## 跑什么
 *
 * 1. 用本机 Docker 起一个**真实** PostgreSQL 16 容器；
 * 2. 执行 `docs/data/database-ddl.sql`（真实 DDL，含 `FORCE ROW LEVEL SECURITY`
 *    与 `visor_app` 应用角色）；
 * 3. 播种两个租户的目录对象 + 告警规则 + 告警实例；
 * 4. 用**应用角色**（`NOSUPERUSER NOBYPASSRLS`）连库，把**真实仓储 + 真实审计落库
 *    + 真实 NestJS HTTP 表面**串起来，发真实 HTTP 请求；
 * 5. 逐条断言数据库里的**实际行状态**与**实际审计行**；
 * 6. 打印结论，失败即退出码非 0。
 *
 * ## 用法
 *
 * ```bash
 * pnpm exec tsx apps/api/test/live/alerting.live-check.ts
 * ```
 *
 * 需要本机 Docker 可用（`docker info` 通过）。
 *
 * ## 用例编号
 *
 * `TC-ALERT-LIVE-1` ~ `TC-ALERT-LIVE-14`。
 */

import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { Client } from "pg";
import type { Pool } from "pg";
import { createLogger } from "@agentvisor/logger";
import { createPool } from "@agentvisor/db";
import { ERROR_CODES, newId } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import {
  CreateAlertRuleUseCase,
  DeleteAlertRuleUseCase,
  ListAlertRulesUseCase,
  UpdateAlertRuleUseCase,
} from "../../src/application/alerting/alert-rule.usecase";
import { AckAlertUseCase, ListAlertsUseCase } from "../../src/application/alerting/alert.usecase";
import type { AuthorizationRepository } from "../../src/application/authorization/authorization.repository";
import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import {
  AlertAckController,
  AlertListController,
} from "../../src/interface/alerting/alert.controller";
import { AlertProjectScopeResolver } from "../../src/interface/alerting/alert-project-scope";
import { AlertRuleController } from "../../src/interface/alerting/alert-rule.controller";
import { AlertScopeRegistration } from "../../src/interface/alerting/alert-scope-registration";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { ProjectScopeResolverRegistry } from "../../src/interface/http/project-scope";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { PostgresAuditSink } from "../../src/infrastructure/audit/postgres-audit-sink";
import {
  PostgresAlertRepository,
  PostgresAlertScopeResolver,
} from "../../src/infrastructure/alerting/postgres-alert.repository";
import {
  PostgresAlertRuleRepository,
  PostgresAlertTargetResolver,
} from "../../src/infrastructure/alerting/postgres-alert-rule.repository";
import { FakeAuditSink } from "../support/fakes";

const logger = createLogger({ service: "live-check" });

/** 容器名（固定，便于失败后手工进去看）。 */
const CONTAINER = "agentvisor-live-alerting";
/** 镜像：与生产同大版本（PostgreSQL 16）。 */
const IMAGE = "postgres:16-alpine";
/** 应用角色：DDL §13 创建，口令与 DDL 里的 `CHANGE_ME_IN_DEPLOY` 一致。 */
const APP_ROLE = "visor_app";
const APP_PASSWORD = "CHANGE_ME_IN_DEPLOY";
/** 超级用户口令（仅本机一次性容器）。 */
const SUPER_PASSWORD = "live_check_local_only";
/** DDL 路径。 */
const DDL_PATH = resolve(process.cwd(), "docs/data/database-ddl.sql");
/** 联调主体。 */
const SUBJECT = "usr_live_alerting";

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
 * 但紧接着灌 DDL 会撞上 `the database system is shutting down`。
 *
 * 判据是「**容器的 PID 1 是 postgres**」+ 一次**真查询**（`select 1`）。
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
  /** 本项目下**有部署**的智能体（`target_type='agent'` 的合法目标）。 */
  readonly deployedAgentId: string;
  /** 本项目下**无部署**的智能体（`target_type='agent'` 的非法目标）。 */
  readonly orphanAgentId: string;
  readonly versionId: string;
  readonly deploymentId: string;
  /** 一条属于本租户的告警规则。 */
  readonly ruleId: string;
  /** `firing` 状态的告警实例（可 ack）。 */
  readonly firingAlertId: string;
  /** `acked` 状态的告警实例（ack 幂等用例）。 */
  readonly ackedAlertId: string;
  /** `resolved` 状态的告警实例（终态，ack 必须被拒）。 */
  readonly resolvedAlertId: string;
}

/** 播种一个租户的完整目录对象链 + 告警数据。 */
async function seedTenant(superuser: Client, subject: string): Promise<Seed> {
  const tenantId = newId("tenant");
  const projectId = newId("project");
  const environmentId = newId("environment");
  const deployedAgentId = newId("agent");
  const orphanAgentId = newId("agent");
  const versionId = newId("version");
  const deploymentId = newId("deployment");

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
    [deployedAgentId, tenantId, `智能体 ${deployedAgentId}`, "llm_agent", subject],
  );
  await superuser.query(
    "INSERT INTO agents (id, tenant_id, name, type, created_by) VALUES ($1, $2, $3, $4, $5)",
    [orphanAgentId, tenantId, `智能体 ${orphanAgentId}`, "llm_agent", subject],
  );
  await superuser.query(
    `INSERT INTO agent_versions (id, tenant_id, agent_id, version, manifest, manifest_hash, created_by)
     VALUES ($1, $2, $3, $4, '{}'::jsonb, $5, $6)`,
    [versionId, tenantId, deployedAgentId, "1.0.0", "0".repeat(64), subject],
  );
  await superuser.query(
    `INSERT INTO agent_deployments (id, tenant_id, project_id, environment_id, agent_id, version_id, status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, 'enabled', $7)`,
    [deploymentId, tenantId, projectId, environmentId, deployedAgentId, versionId, subject],
  );

  // ---- 告警规则与实例 ------------------------------------------------
  const ruleId = newId("alert_rule");
  await superuser.query(
    `INSERT INTO alert_rules
       (id, tenant_id, project_id, name, target_type, target_id, metric, operator,
        threshold, window_sec, severity, channels, expr, enabled, created_by)
     VALUES ($1, $2, $3, '错误率告警', 'project', NULL, 'error_rate', 'gt',
             0.05, 300, 'warning', '["console"]'::jsonb, 'seed-expr', true, $4)`,
    [ruleId, tenantId, projectId, subject],
  );

  const firingAlertId = newId("alert");
  const ackedAlertId = newId("alert");
  const resolvedAlertId = newId("alert");
  const alerts: readonly (readonly [string, string])[] = [
    [firingAlertId, "firing"],
    [ackedAlertId, "acked"],
    [resolvedAlertId, "resolved"],
  ];
  for (const [alertId, status] of alerts) {
    await superuser.query(
      `INSERT INTO alerts
         (id, tenant_id, project_id, rule_id, target_type, target_id, severity, status,
          message, metric_value, started_at, resolved_at, ack_by, ack_at)
       VALUES ($1, $2, $3, $4, 'project', NULL, 'warning', $5,
               '错误率超过阈值', 0.09, now(), CASE WHEN $5 = 'resolved' THEN now() ELSE NULL END,
               CASE WHEN $5 = 'acked' THEN $6 ELSE NULL END,
               CASE WHEN $5 = 'acked' THEN now() ELSE NULL END)`,
      [alertId, tenantId, projectId, ruleId, status, subject],
    );
  }

  return {
    tenantId,
    projectId,
    environmentId,
    deployedAgentId,
    orphanAgentId,
    versionId,
    deploymentId,
    ruleId,
    firingAlertId,
    ackedAlertId,
    resolvedAlertId,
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
  const rules = new PostgresAlertRuleRepository(appPool);
  const targets = new PostgresAlertTargetResolver(appPool);
  const alerts = new PostgresAlertRepository(appPool);
  const scopes = new PostgresAlertScopeResolver(appPool);
  const audit = new PostgresAuditSink(appPool);

  // **运行时事实补丁**：`tsx`（esbuild）**不发射** `emitDecoratorMetadata`，
  // 而 NestJS 的构造注入依赖 `design:paramtypes`——缺了它，控制器会被 `new` 成
  // 无参实例，依赖全是 `undefined`。生产构建走 `tsc`（有元数据），契约测试走
  // `ts-jest`（也是 tsc），所以只有本脚本需要补这一行。
  // **不改产品代码**：这里补的是"运行时事实"，不是业务逻辑。
  Reflect.defineMetadata(
    "design:paramtypes",
    [ListAlertRulesUseCase, CreateAlertRuleUseCase, UpdateAlertRuleUseCase, DeleteAlertRuleUseCase],
    AlertRuleController,
  );
  Reflect.defineMetadata("design:paramtypes", [ListAlertsUseCase], AlertListController);
  Reflect.defineMetadata("design:paramtypes", [AckAlertUseCase], AlertAckController);

  // 反查注册表：走**真实的** `AlertScopeRegistration`，不手写 `register` 调用——
  // 这样"注册名对得上"这件事也在联调范围内。
  const registry = new ProjectScopeResolverRegistry();
  const registration = new AlertScopeRegistration(registry, new AlertProjectScopeResolver(scopes));
  registration.onModuleInit();

  const moduleRef = await Test.createTestingModule({
    controllers: [AlertRuleController, AlertListController, AlertAckController],
    providers: [
      {
        provide: PRINCIPAL_RESOLVER,
        useValue: {
          resolve: async () => ({
            principal_type: "user" as const,
            subject: SUBJECT,
            tenant_id: tenantId,
            agent_id: undefined,
            credential_id: undefined,
          }),
        },
      },
      {
        provide: AuthorizationService,
        useValue: new AuthorizationService(
          new LiveAuthorizationRepository(["project_owner"], tenantId),
        ),
      },
      { provide: ProjectScopeResolverRegistry, useValue: registry },
      { provide: ListAlertRulesUseCase, useValue: new ListAlertRulesUseCase(rules) },
      {
        provide: CreateAlertRuleUseCase,
        useValue: new CreateAlertRuleUseCase(rules, targets, audit),
      },
      {
        provide: UpdateAlertRuleUseCase,
        useValue: new UpdateAlertRuleUseCase(rules, targets, audit),
      },
      { provide: DeleteAlertRuleUseCase, useValue: new DeleteAlertRuleUseCase(rules, audit) },
      { provide: ListAlertsUseCase, useValue: new ListAlertsUseCase(alerts) },
      { provide: AckAlertUseCase, useValue: new AckAlertUseCase(alerts, rules, audit) },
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
    a: await seedTenant(superuser, SUBJECT),
    b: await seedTenant(superuser, "usr_live_alerting_b"),
  };

  const appPool = createPool({
    connectionString: appUrl,
    applicationName: "agentvisor-live-check",
  });
  const app = await buildApp(appPool, seeds.a.tenantId);
  const server = app.getHttpServer();

  const rulesBase = `/v1/projects/${seeds.a.projectId}/alert-rules`;
  const alertsBase = `/v1/projects/${seeds.a.projectId}/alerts`;

  try {
    // L10-1 应用角色属性
    const roleRow = await superuser.query(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
      [APP_ROLE],
    );
    check(
      "TC-ALERT-LIVE-1",
      "应用角色是 NOSUPERUSER NOBYPASSRLS",
      roleRow.rows[0]?.rolsuper === false && roleRow.rows[0]?.rolbypassrls === false,
      `rolsuper=${roleRow.rows[0]?.rolsuper} rolbypassrls=${roleRow.rows[0]?.rolbypassrls}`,
    );

    // L10-2 创建规则：201 + expr 预置 + 窗口展开 + JSONB 渠道落库
    const createResponse = await request(server)
      .post(rulesBase)
      .send({
        name: "高错误率",
        target_type: "project",
        metric: "error_rate",
        operator: "gt",
        threshold: 0.05,
        window_sec: 300,
        severity: "warning",
        channels: ["console", "email"],
      });
    const createdRuleId = createResponse.body.data?.id as string | undefined;
    const createdRow = await superuser.query(
      "SELECT expr, threshold, channels, window_sec FROM alert_rules WHERE id = $1",
      [createdRuleId],
    );
    const createdExpr = String(createdRow.rows[0]?.expr ?? "");
    check(
      "TC-ALERT-LIVE-2",
      "创建规则 → 201 / expr 预置 / 窗口展开成 [5m] / 渠道 JSONB 落库",
      createResponse.status === 201 &&
        typeof createdRuleId === "string" &&
        createdRuleId.startsWith("alr_") &&
        createdExpr.includes("[5m]") &&
        !createdExpr.includes("[WINDOW]") &&
        JSON.stringify(createdRow.rows[0]?.channels) === JSON.stringify(["console", "email"]) &&
        Number(createdRow.rows[0]?.threshold) === 0.05,
      `HTTP=${createResponse.status} rule=${createdRuleId} row=${JSON.stringify(createdRow.rows[0])}`,
    );

    // L10-3 阈值回读是**数字**而不是字符串（NUMERIC 的坑）
    const listResponse = await request(server).get(rulesBase);
    const listedRule = (listResponse.body.data?.items ?? []).find(
      (item: { id: string }) => item.id === createdRuleId,
    );
    check(
      "TC-ALERT-LIVE-3",
      "规则列表 → 200 / threshold 是数字 / total 正确",
      listResponse.status === 200 &&
        typeof listedRule?.threshold === "number" &&
        listResponse.body.data?.total >= 1,
      `HTTP=${listResponse.status} rule=${JSON.stringify(listedRule)} total=${listResponse.body.data?.total}`,
    );

    // L10-4 更新规则：expr 随 metric / window 重新预置
    const updateResponse = await request(server).patch(`${rulesBase}/${createdRuleId}`).send({
      name: "高错误率",
      target_type: "project",
      metric: "qps",
      operator: "gt",
      threshold: 100,
      window_sec: 60,
      severity: "critical",
    });
    const updatedRow = await superuser.query(
      "SELECT expr, severity, window_sec FROM alert_rules WHERE id = $1",
      [createdRuleId],
    );
    const updatedExpr = String(updatedRow.rows[0]?.expr ?? "");
    check(
      "TC-ALERT-LIVE-4",
      "更新规则 → 200 / expr 换成 qps 模板 / 窗口展开成 [1m] / 严重级别同步",
      updateResponse.status === 200 &&
        updateResponse.body.data?.severity === "critical" &&
        updatedExpr.includes("[1m]") &&
        updatedExpr.includes("agent_call_total") &&
        !updatedExpr.includes("[WINDOW]") &&
        updatedRow.rows[0]?.severity === "critical",
      `HTTP=${updateResponse.status} row=${JSON.stringify(updatedRow.rows[0])}`,
    );

    // L10-5 目标存在性：agent 类型且本项目有部署 → 201
    const agentRuleResponse = await request(server).post(rulesBase).send({
      name: "智能体 QPS",
      target_type: "agent",
      target_id: seeds.a.deployedAgentId,
      metric: "qps",
      operator: "gt",
      threshold: 100,
      window_sec: 300,
      severity: "warning",
    });
    check(
      "TC-ALERT-LIVE-5",
      "target_type=agent 且本项目有部署 → 201",
      agentRuleResponse.status === 201,
      `HTTP=${agentRuleResponse.status} body=${JSON.stringify(agentRuleResponse.body)}`,
    );

    // L10-6 目标存在性：agent 类型但本项目**无部署** → 400 + details.field=target_id
    const orphanRuleResponse = await request(server).post(rulesBase).send({
      name: "孤儿智能体",
      target_type: "agent",
      target_id: seeds.a.orphanAgentId,
      metric: "qps",
      operator: "gt",
      threshold: 100,
      window_sec: 300,
      severity: "warning",
    });
    check(
      "TC-ALERT-LIVE-6",
      "target_type=agent 但目标在本项目无部署 → 400 / 10001 / details.field=target_id",
      orphanRuleResponse.status === 400 &&
        orphanRuleResponse.body.code === ERROR_CODES.INVALID_PARAM &&
        orphanRuleResponse.body.details?.field === "target_id",
      `HTTP=${orphanRuleResponse.status} body=${JSON.stringify(orphanRuleResponse.body)}`,
    );

    // L10-7 告警实例列表 + 过滤
    const alertListResponse = await request(server).get(`${alertsBase}?status=firing`);
    check(
      "TC-ALERT-LIVE-7",
      "告警实例列表 → 200 / status=firing 过滤生效 / total=1",
      alertListResponse.status === 200 &&
        alertListResponse.body.data?.total === 1 &&
        alertListResponse.body.data?.items?.[0]?.id === seeds.a.firingAlertId &&
        alertListResponse.body.data?.items?.[0]?.status === "firing",
      `HTTP=${alertListResponse.status} body=${JSON.stringify(alertListResponse.body.data)}`,
    );

    // L10-8 ack：状态 / ack_by / ack_at / started_at 不动 / 审计落库
    const startedAtBefore = await superuser.query("SELECT started_at FROM alerts WHERE id = $1", [
      seeds.a.firingAlertId,
    ]);
    const ackResponse = await request(server).post(`/v1/alerts/${seeds.a.firingAlertId}/ack`);
    const ackedRow = await superuser.query(
      "SELECT status, ack_by, ack_at, started_at FROM alerts WHERE id = $1",
      [seeds.a.firingAlertId],
    );
    const ackAudit = await superuser.query(
      `SELECT action, resource_type, resource_id, detail
         FROM audit_events
        WHERE tenant_id = $1 AND resource_id = $2 AND action = 'alert.ack'`,
      [seeds.a.tenantId, seeds.a.firingAlertId],
    );
    const ackDetail = ackAudit.rows[0]?.detail ?? {};
    check(
      "TC-ALERT-LIVE-8",
      "ack → 200 / 库内 status=acked、ack_by、ack_at / started_at 不动 / 写审计 alert.ack",
      ackResponse.status === 200 &&
        ackResponse.body.data?.status === "acked" &&
        ackedRow.rows[0]?.status === "acked" &&
        ackedRow.rows[0]?.ack_by === SUBJECT &&
        ackedRow.rows[0]?.ack_at !== null &&
        String(ackedRow.rows[0]?.started_at) === String(startedAtBefore.rows[0]?.started_at) &&
        ackAudit.rows.length === 1 &&
        ackAudit.rows[0]?.resource_type === "alert" &&
        ackDetail.rule_id === seeds.a.ruleId &&
        ackDetail.metric === "error_rate" &&
        Number(ackDetail.threshold) === 0.05 &&
        Number(ackDetail.metric_value) === 0.09,
      `HTTP=${ackResponse.status} row=${JSON.stringify(ackedRow.rows[0])} audit=${JSON.stringify(ackAudit.rows)}`,
    );

    // L10-9 ack 幂等：不改 ack_by、不重复写审计（R-23 / R-41）
    const idempotentResponse = await request(server).post(
      `/v1/alerts/${seeds.a.firingAlertId}/ack`,
    );
    const idempotentRow = await superuser.query("SELECT ack_by, ack_at FROM alerts WHERE id = $1", [
      seeds.a.firingAlertId,
    ]);
    const auditCountAfter = await superuser.query(
      "SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND resource_id = $2 AND action = 'alert.ack'",
      [seeds.a.tenantId, seeds.a.firingAlertId],
    );
    check(
      "TC-ALERT-LIVE-9",
      "重复 ack → 200 / 幂等（ack_by 不变、不重复写审计）",
      idempotentResponse.status === 200 &&
        idempotentResponse.body.data?.status === "acked" &&
        idempotentRow.rows[0]?.ack_by === SUBJECT &&
        auditCountAfter.rows[0]?.n === 1,
      `HTTP=${idempotentResponse.status} row=${JSON.stringify(idempotentRow.rows[0])} auditCount=${auditCountAfter.rows[0]?.n}`,
    );

    // L10-10 对**已终结**的告警 ack → 409（终态不可复活）
    const resolvedResponse = await request(server).post(
      `/v1/alerts/${seeds.a.resolvedAlertId}/ack`,
    );
    const resolvedRow = await superuser.query("SELECT status FROM alerts WHERE id = $1", [
      seeds.a.resolvedAlertId,
    ]);
    check(
      "TC-ALERT-LIVE-10",
      "对 resolved 告警 ack → 409 / 10005 / 库内状态不变",
      resolvedResponse.status === 409 &&
        resolvedResponse.body.code === ERROR_CODES.CONFLICT &&
        resolvedRow.rows[0]?.status === "resolved",
      `HTTP=${resolvedResponse.status} body=${JSON.stringify(resolvedResponse.body)} row=${JSON.stringify(resolvedRow.rows[0])}`,
    );

    // L10-11 跨租户 ack（C 类路径的反查按租户过滤）→ 404
    const crossTenantResponse = await request(server).post(
      `/v1/alerts/${seeds.b.firingAlertId}/ack`,
    );
    const crossTenantRow = await superuser.query(
      "SELECT status, ack_by FROM alerts WHERE id = $1",
      [seeds.b.firingAlertId],
    );
    check(
      "TC-ALERT-LIVE-11",
      "跨租户 ack → 404 / 10004 / 目标行未被改动",
      crossTenantResponse.status === 404 &&
        crossTenantResponse.body.code === ERROR_CODES.NOT_FOUND &&
        crossTenantRow.rows[0]?.status === "firing" &&
        crossTenantRow.rows[0]?.ack_by === null,
      `HTTP=${crossTenantResponse.status} body=${JSON.stringify(crossTenantResponse.body)} row=${JSON.stringify(crossTenantRow.rows[0])}`,
    );

    // L10-12 删除规则：级联删掉告警实例 + 返回级联计数 + 写审计
    const deleteResponse = await request(server).delete(`${rulesBase}/${seeds.a.ruleId}`);
    const alertsAfterDelete = await superuser.query(
      "SELECT count(*)::int AS n FROM alerts WHERE rule_id = $1",
      [seeds.a.ruleId],
    );
    const deleteAudit = await superuser.query(
      "SELECT action, detail FROM audit_events WHERE tenant_id = $1 AND resource_id = $2 AND action = 'alert_rule.delete'",
      [seeds.a.tenantId, seeds.a.ruleId],
    );
    check(
      "TC-ALERT-LIVE-12",
      "删除规则 → 200 / cascade=3 / 告警实例被级联删除 / 写审计 alert_rule.delete",
      deleteResponse.status === 200 &&
        deleteResponse.body.data?.rule_id === seeds.a.ruleId &&
        deleteResponse.body.data?.cascade === 3 &&
        alertsAfterDelete.rows[0]?.n === 0 &&
        deleteAudit.rows.length === 1,
      `HTTP=${deleteResponse.status} body=${JSON.stringify(deleteResponse.body.data)} alertsLeft=${alertsAfterDelete.rows[0]?.n} audit=${JSON.stringify(deleteAudit.rows)}`,
    );

    // L10-13 RLS 兜底：应用角色跨租户 UPDATE 影响 0 行
    const rlsClient = await appPool.connect();
    let rlsAffected = -1;
    let rlsWithoutTenantAffected = -1;
    try {
      await rlsClient.query("BEGIN");
      await rlsClient.query("SELECT set_config('app.tenant_id', $1, true)", [seeds.a.tenantId]);
      const rlsResult = await rlsClient.query("UPDATE alerts SET status = 'acked' WHERE id = $1", [
        seeds.b.firingAlertId,
      ]);
      rlsAffected = rlsResult.rowCount ?? 0;
      await rlsClient.query("ROLLBACK");

      await rlsClient.query("BEGIN");
      const noTenantResult = await rlsClient.query(
        "UPDATE alerts SET status = 'acked' WHERE id = $1",
        [seeds.b.firingAlertId],
      );
      rlsWithoutTenantAffected = noTenantResult.rowCount ?? 0;
      await rlsClient.query("ROLLBACK");
    } finally {
      rlsClient.release();
    }
    check(
      "TC-ALERT-LIVE-13",
      "RLS 兜底：应用角色跨租户 UPDATE alerts 影响 0 行（设了租户 / 没设租户都是 0）",
      rlsAffected === 0 && rlsWithoutTenantAffected === 0,
      `withTenant=${rlsAffected} withoutTenant=${rlsWithoutTenantAffected}`,
    );

    // L10-14 用户不能自定义 expr（请求体带 expr → 400 + details.field='expr'）
    const exprResponse = await request(server).post(rulesBase).send({
      name: "自定义表达式",
      target_type: "project",
      metric: "error_rate",
      operator: "gt",
      threshold: 0.05,
      window_sec: 300,
      severity: "warning",
      expr: 'up{job="x"}',
    });
    check(
      "TC-ALERT-LIVE-14",
      "请求体带 `expr` → 400 / 10001 / details.field=expr（表达式只能平台预置）",
      exprResponse.status === 400 &&
        exprResponse.body.code === ERROR_CODES.INVALID_PARAM &&
        exprResponse.body.details?.field === "expr",
      `HTTP=${exprResponse.status} body=${JSON.stringify(exprResponse.body)}`,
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
