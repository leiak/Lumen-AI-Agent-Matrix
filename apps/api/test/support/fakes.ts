/**
 * 测试夹具与假实现。
 *
 * ## 为什么不用真数据库
 *
 * 仓储层的 SQL 正确性由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在
 * **真 PostgreSQL 16** 上验证；单元测试负责的是**分支逻辑**——
 * "什么时候返回 `null`、什么时候抛 `10010`、什么时候翻译成 `20005`"。
 *
 * 所以这里用一个**假连接池**：它只回放"这次查询该返回什么行"，
 * 同时记录所有执行过的 SQL —— 断言"这条查询带没带 `tenant_id` 条件"
 * 因此变得和断言返回值一样容易。
 *
 * ## 纪律
 *
 * ① 假实现**必须实现真实端口**（`RegistrationRepository` 等），
 *    这样端口一改，测试就编译不过——接口漂移会被立刻发现。
 * ② 假实现**不做业务判断**：它只回放预置答案。
 *    业务判断属于领域层/用例层，由它们自己的测试负责。
 */

import type { PoolClient } from "pg";
import type { PrincipalType, RequestContext, Role } from "@agentvisor/tenancy";

import type {
  AuditActorContext,
  AuditEvent,
  AuditSink,
} from "../../src/application/audit/audit-sink";
import type { AuthenticatedPrincipal } from "../../src/application/auth/principal";
import type { AuthorizationRepository } from "../../src/application/authorization/authorization.repository";
import type {
  InboundCredentialRecord,
  InboundCredentialStore,
} from "../../src/application/auth/inbound-credential.store";
import type {
  InboundCredentialIssueRequest,
  InboundCredentialIssuer,
  IssuedInboundCredential,
} from "../../src/application/credentials/inbound-credential-issuer";
import type {
  IdempotencyRecord,
  IdempotencyStore,
} from "../../src/application/registration/idempotency.store";
import type {
  AgentDirectoryEntry,
  DependencyTarget,
  EnvironmentRecord,
  PersistRegistrationInput,
  PersistRegistrationResult,
  RegistrationRepository,
  VersionRecord,
} from "../../src/application/registration/registration.repository";
import type {
  ActiveVersionSnapshot,
  AgentCatalogRecord,
  AgentCatalogRepository,
  AgentDetailRecord,
  AgentFieldPatch,
  AgentListFilters,
  AgentListPage,
  AgentListRow,
  ExistingVersion,
  PersistVersionInput,
  PersistVersionResult,
} from "../../src/application/catalog/agent-catalog.repository";
import type {
  VersionDetail,
  VersionLifecycleRepository,
  VersionSummary,
} from "../../src/application/lifecycle/version-lifecycle.repository";
import type {
  DeploymentRecord,
  DeploymentRepository,
  DeploymentStatusTransition,
} from "../../src/application/lifecycle/deployment.repository";
import type { VersionStatus } from "../../src/domain/lifecycle/version-lifecycle";

/**
 * 观测态（切片 D）的夹具与假实现住在 `@agentvisor/health` 包里——
 * 端口在那里，假实现就跟着端口走。
 *
 * 这里**再导出**一遍，是为了让 `apps/api` 的既有引用路径不用改。
 */
export {
  FakeAgentInstanceRepository,
  FakeHealthEvidenceRepository,
  FakeHealthProber,
  agentInstanceRecord,
} from "@agentvisor/health/testing";

/** 固定租户 / 项目 / 用户 id（测试里必须稳定）。 */
export const FIXTURE = {
  tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  other_tenant_id: "tnt_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  other_project_id: "prj_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  version_id: "ver_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  instance_id: "inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  environment_id: "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  credential_id: "cred_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  subject: "usr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
} as const;

/** 造一个请求上下文。 */
export function requestContext(overrides: Partial<RequestContext> = {}): RequestContext {
  return {
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    subject: FIXTURE.subject,
    principal_type: "user",
    roles: ["project_owner"],
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
    ...overrides,
  };
}

/** 造一个审计上下文。 */
export function auditContext(overrides: Partial<AuditActorContext> = {}): AuditActorContext {
  return {
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    subject: FIXTURE.subject,
    principal_type: "user",
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    ...overrides,
  };
}

/** 造一个已认证主体。 */
export function principal(overrides: Partial<AuthenticatedPrincipal> = {}): AuthenticatedPrincipal {
  return {
    principal_type: "user",
    subject: FIXTURE.subject,
    tenant_id: FIXTURE.tenant_id,
    agent_id: undefined,
    credential_id: undefined,
    ...overrides,
  };
}

// --------------------------------------------------------------------- 假连接池

/** 一次被执行的查询。 */
export interface RecordedQuery {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** 脚本条目：命中 `contains` 子串时返回 `rows`（或抛出 `error`，模拟 PG 报错）。 */
export interface SqlScriptEntry {
  readonly contains: string;
  readonly rows: unknown[];
  /** 命中时抛出的错误（用于模拟唯一约束冲突等）。 */
  readonly error?: Error;
  /** 命中时返回的受影响行数；缺省等于 `rows.length`（UPDATE 场景用来模拟"命中 / 未命中"）。 */
  readonly rowCount?: number;
}

/**
 * 取出一条 SQL 里用到的**全部占位符序号**（去重、升序）。
 *
 * 用于断言"占位符与参数一一对应"——两者不等时，PostgreSQL 会在**执行期**才报错：
 * `bind message supplies N parameters, but prepared statement requires M`，
 * 或者（列数与占位符数不等时）`INSERT has more expressions than target columns`。
 *
 * 这类错误**只有真库才暴露**。本仓库就踩过一次：`tasks` 的 INSERT 有 21 列 /
 * 21 个参数，却写了 22 个占位符——单测只断言了 `toContain("INSERT INTO tasks")`，
 * 于是一路绿灯到联调才炸（`test/live/runtime.live-check.ts` 的 TC-RUNTIME-LIVE-7）。
 * 所以假连接池现在**自己数一遍**。
 */
export function sqlPlaceholderIndices(sql: string): number[] {
  const found = new Set<number>();
  for (const match of sql.matchAll(/\$(\d+)/g)) {
    found.add(Number.parseInt(match[1] ?? "0", 10));
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * 核对一条 SQL 的占位符序号与参数个数是否一一对应。
 *
 * @throws Error 占位符不是 `1..n` 连续序号，或个数与参数个数不等。
 */
export function assertPlaceholderCount(sql: string, params: readonly unknown[]): void {
  const indices = sqlPlaceholderIndices(sql);
  const expected = params.map((_, index) => index + 1);
  const same =
    indices.length === expected.length &&
    indices.every((value, index) => value === expected[index]);
  if (same) {
    return;
  }
  throw new Error(
    `SQL 占位符与参数个数不一致：SQL 用到 $${indices.join(",$") || "（无）"}，` +
      `但传了 ${params.length} 个参数（应为 $1..$${params.length}）。\n${sql}`,
  );
}

/**
 * 假连接池。
 *
 * `withTenantTransaction` 只会用到 `connect()` / `query()` / `release()`，
 * 这里实现这三个并把**全部** SQL 记录下来，便于断言"带没带租户条件"。
 *
 * ## 它同时是一个 SQL 形状校验器
 *
 * 每条 SQL 都会核对"占位符序号 === 参数下标"（`1..n` 连续）。
 * 不一致时**立刻抛错**，而不是等到真库执行期才炸——见 `sqlPlaceholderIndices`
 * 的注释：这个坑本仓库真踩过。
 */
export class FakePool {
  /** 全部执行过的查询（含事务控制语句）。 */
  readonly recorded: RecordedQuery[] = [];
  /** 连接归还次数。 */
  released = 0;

  constructor(private readonly script: readonly SqlScriptEntry[] = []) {}

  async connect(): Promise<PoolClient> {
    const client = {
      query: async (
        sql: string,
        params: unknown[] = [],
      ): Promise<{ rows: unknown[]; rowCount: number }> => {
        assertPlaceholderCount(sql, params);
        this.recorded.push({ sql, params });
        const hit = this.script.find((entry) => sql.includes(entry.contains));
        if (hit?.error !== undefined) {
          throw hit.error;
        }
        const rows = hit === undefined ? [] : hit.rows;
        return { rows, rowCount: hit?.rowCount ?? rows.length };
      },
      release: (): void => {
        this.released += 1;
      },
    };
    return client as unknown as PoolClient;
  }

  /** 业务 SQL（剔除 `BEGIN` / `COMMIT` / `ROLLBACK` / `set_config`）。 */
  businessQueries(): RecordedQuery[] {
    return this.recorded.filter(
      (query) =>
        !/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/i.test(query.sql) && !query.sql.includes("set_config"),
    );
  }
}

/** 取出所有 `set_config` 调用（用于断言租户上下文设置）。 */
export function setConfigCalls(pool: FakePool): { name: string; value: string }[] {
  return pool.recorded
    .filter((query) => query.sql.includes("set_config"))
    .map((query) => ({
      name: /set_config\('([^']+)'/.exec(query.sql)?.[1] ?? "",
      // 租户 id 一定是字符串；参数类型是 `unknown`，不能直接 `String(...)`
      // （非字符串会走 Object 的默认字符串化，产出 "[object Object]"）。
      value: typeof query.params[0] === "string" ? query.params[0] : "",
    }));
}

// ----------------------------------------------------------------- 端口假实现

/** 入向凭证反查的假实现。 */
export class FakeInboundCredentialStore implements InboundCredentialStore {
  /** 被查询过的明文 key（断言"反查只按出示的 key 定位"）。 */
  readonly presented: string[] = [];

  constructor(private readonly record: InboundCredentialRecord | null = null) {}

  async findByPresentedKey(plaintext: string): Promise<InboundCredentialRecord | null> {
    this.presented.push(plaintext);
    return this.record;
  }
}

/** 授权查询的假实现。 */
export class FakeAuthorizationRepository implements AuthorizationRepository {
  constructor(
    private readonly roles: readonly Role[] = ["project_owner"],
    private readonly tenantId: string | null = FIXTURE.tenant_id,
  ) {}

  async findProjectRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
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

/** 幂等存储的假实现（内存版）。 */
export class FakeIdempotencyStore implements IdempotencyStore {
  /** 已保存的记录，key = `${tenant}/${project}/${key}`。 */
  readonly saved = new Map<string, IdempotencyRecord>();
  /** `save` 的调用次数（断言"副作用只发生一次"）。 */
  saveCount = 0;

  private static keyOf(ctx: RequestContext, idempotencyKey: string): string {
    return `${ctx.tenant_id}/${ctx.project_id}/${idempotencyKey}`;
  }

  async find(ctx: RequestContext, idempotencyKey: string): Promise<IdempotencyRecord | null> {
    return this.saved.get(FakeIdempotencyStore.keyOf(ctx, idempotencyKey)) ?? null;
  }

  async save(
    ctx: RequestContext,
    input: {
      readonly idempotency_key: string;
      readonly request_hash: string;
      readonly response_status: number;
      readonly response_data: Record<string, unknown> | null;
      readonly expires_at: string;
    },
  ): Promise<void> {
    this.saveCount += 1;
    this.saved.set(FakeIdempotencyStore.keyOf(ctx, input.idempotency_key), {
      idempotency_key: input.idempotency_key,
      request_hash: input.request_hash,
      response_status: input.response_status,
      response_data: input.response_data,
      expires_at: input.expires_at,
    });
  }
}

/** 假实现签发的**明文** Agent Key（测试里用它断言"明文不外泄"）。 */
export const FAKE_PLAINTEXT_KEY = "ak_test_ab12_00112233445566778899aabbccddeeff";

/** 凭证签发的假实现。 */
export class FakeCredentialIssuer implements InboundCredentialIssuer {
  /** 签发次数（断言"幂等命中不再签发"）。 */
  issueCount = 0;
  /** 最近一次签发使用的 agent_id。 */
  lastAgentId: string | undefined;
  /** 最近一次签发请求里的显式到期时刻（`null` = 永不过期）。 */
  lastExpiresAt: string | null | undefined;

  async issue(
    ctx: RequestContext,
    input: InboundCredentialIssueRequest,
  ): Promise<IssuedInboundCredential> {
    void ctx;
    this.issueCount += 1;
    this.lastAgentId = input.agent_id;
    this.lastExpiresAt = input.expires_at;
    return {
      credential_id: FIXTURE.credential_id,
      type: "api_key",
      key: FAKE_PLAINTEXT_KEY,
      key_prefix: "ak_test_ab12",
      key_hash: "$argon2id$v=19$m=65536,t=3,p=1$fake$fake",
      key_lookup: "0".repeat(64),
      // `null` → 永不过期；显式时刻 → 原样；缺省 → 一个很远的将来。
      expires_at:
        input.expires_at === null ? undefined : (input.expires_at ?? "2099-01-01T00:00:00.000Z"),
    };
  }
}

/** 审计写入的假实现。 */
export class FakeAuditSink implements AuditSink {
  readonly events: { ctx: AuditActorContext; event: AuditEvent }[] = [];

  async record(ctx: AuditActorContext, event: AuditEvent): Promise<void> {
    this.events.push({ ctx, event });
  }
}

/** 注册仓储的假实现。 */
export class FakeRegistrationRepository implements RegistrationRepository {
  /** 已存在的同名目录条目。 */
  agent: AgentDirectoryEntry | null = null;
  /** 该 agent 是否已部署在本项目。 */
  deployed = false;
  /** 已存在的版本记录。 */
  version: VersionRecord | null = null;
  /** 已存在的环境。 */
  environment: EnvironmentRecord | null = null;
  /** 依赖目标（按名称索引）。 */
  readonly dependencyTargets = new Map<string, DependencyTarget>();
  /** `persistRegistration` 的调用次数（断言"副作用只发生一次"）。 */
  persistCount = 0;
  /** 最近一次 `persistRegistration` 的入参。 */
  lastPersist: PersistRegistrationInput | undefined;
  /** 部署期望态变更历史。 */
  readonly statusHistory: string[] = [];
  /** 登记实例的调用次数。 */
  registerInstanceCount = 0;

  async findAgentByName(ctx: RequestContext, name: string): Promise<AgentDirectoryEntry | null> {
    void ctx;
    void name;
    return this.agent;
  }

  async isDeployedInProject(ctx: RequestContext, agentId: string): Promise<boolean> {
    void ctx;
    void agentId;
    return this.deployed;
  }

  async findVersion(
    ctx: RequestContext,
    agentId: string,
    version: string,
  ): Promise<VersionRecord | null> {
    void ctx;
    void agentId;
    void version;
    return this.version;
  }

  async findEnvironmentByName(
    ctx: RequestContext,
    name: string,
  ): Promise<EnvironmentRecord | null> {
    void ctx;
    void name;
    return this.environment;
  }

  async findDependencyTarget(ctx: RequestContext, name: string): Promise<DependencyTarget | null> {
    void ctx;
    return this.dependencyTargets.get(name) ?? null;
  }

  async persistRegistration(
    ctx: RequestContext,
    input: PersistRegistrationInput,
  ): Promise<PersistRegistrationResult> {
    void ctx;
    this.persistCount += 1;
    this.lastPersist = input;
    return {
      agent_id: input.agent.agent_id,
      version_id: input.version.version_id,
      deployment_id: input.deployment.deployment_id,
      environment_id: input.environment.environment_id,
    };
  }

  async setDeploymentStatus(
    ctx: RequestContext,
    deploymentId: string,
    status: "draft" | "registering" | "enabled",
  ): Promise<void> {
    void ctx;
    void deploymentId;
    this.statusHistory.push(status);
  }

  async registerInstance(
    ctx: RequestContext,
    deploymentId: string,
    instanceId: string,
    runtime: Record<string, unknown>,
  ): Promise<void> {
    void ctx;
    void deploymentId;
    void instanceId;
    void runtime;
    this.registerInstanceCount += 1;
  }
}

// ------------------------------------------------------------------ 生命周期

/** 造一个版本概要。 */
export function versionSummary(overrides: Partial<VersionSummary> = {}): VersionSummary {
  return {
    version_id: FIXTURE.version_id,
    agent_id: FIXTURE.agent_id,
    version: "1.0.0",
    status: "active",
    manifest_hash: "hash-1",
    changelog: undefined,
    deprecate_after: undefined,
    retire_after: undefined,
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** 版本生命周期的假实现（内存版）。 */
export class FakeVersionLifecycleRepository implements VersionLifecycleRepository {
  /** 目录条目是否存在。 */
  agentExistsResult = true;
  /** 版本列表（按返回顺序原样透传）。 */
  versions: VersionSummary[] = [];
  /** 版本详情。 */
  detail: VersionDetail | null = null;
  /** 该版本是否仍被 `enabled` 部署引用（LF-09）。 */
  enabledDeployment = false;
  /** 是否已存在"退役被阻塞"的审计事件（用于去重断言）。 */
  retireBlockedAudit = false;

  /** 落库的状态迁移历史（`version_id -> 状态`）。 */
  readonly statusChanges: { version_id: string; status: VersionStatus }[] = [];
  /** `hasEnabledDeployment` 的调用次数（断言"只在真的要退役时才查库"）。 */
  enabledDeploymentQueries = 0;

  async agentExists(ctx: RequestContext, agentId: string): Promise<boolean> {
    void ctx;
    void agentId;
    return this.agentExistsResult;
  }

  async listVersions(
    ctx: RequestContext,
    agentId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: VersionSummary[]; total: number }> {
    void ctx;
    void agentId;
    const start = (page - 1) * pageSize;
    return { items: this.versions.slice(start, start + pageSize), total: this.versions.length };
  }

  async findVersion(
    ctx: RequestContext,
    agentId: string,
    versionId: string,
  ): Promise<VersionSummary | null> {
    void ctx;
    void agentId;
    return this.versions.find((item) => item.version_id === versionId) ?? null;
  }

  async findVersionDetail(
    ctx: RequestContext,
    agentId: string,
    versionId: string,
  ): Promise<VersionDetail | null> {
    void ctx;
    void agentId;
    if (this.detail !== null && this.detail.version_id === versionId) {
      return this.detail;
    }
    const found = await this.findVersion(ctx, agentId, versionId);
    if (found === null) {
      return null;
    }
    return { ...found, manifest: {}, capabilities: [] };
  }

  async hasEnabledDeployment(ctx: RequestContext, versionId: string): Promise<boolean> {
    void ctx;
    void versionId;
    this.enabledDeploymentQueries += 1;
    return this.enabledDeployment;
  }

  async updateVersionStatus(
    ctx: RequestContext,
    versionId: string,
    status: VersionStatus,
  ): Promise<void> {
    void ctx;
    this.statusChanges.push({ version_id: versionId, status });
    const index = this.versions.findIndex((item) => item.version_id === versionId);
    const found = index >= 0 ? this.versions[index] : undefined;
    if (found !== undefined) {
      // `VersionSummary` 的字段是 readonly——替换整条而不是原地改。
      this.versions[index] = { ...found, status };
    }
  }

  async hasRetireBlockedAudit(ctx: RequestContext, versionId: string): Promise<boolean> {
    void ctx;
    void versionId;
    return this.retireBlockedAudit;
  }
}

/** 造一个部署记录。 */
export function deploymentRecord(overrides: Partial<DeploymentRecord> = {}): DeploymentRecord {
  return {
    deployment_id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    environment_id: FIXTURE.environment_id,
    project_id: FIXTURE.project_id,
    status: "enabled",
    weight: 100,
    display_name_override: undefined,
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** 部署参数的假实现（内存版）。 */
export class FakeDeploymentRepository implements DeploymentRepository {
  /** 目标部署。 */
  deployment: DeploymentRecord | null = deploymentRecord();
  /** 收到的参数补丁历史。 */
  readonly patches: { deployment_id: string; patch: Record<string, unknown> }[] = [];
  /** 收到的部署层配置。 */
  readonly configs: { deployment_id: string; config: Record<string, unknown> }[] = [];
  /** 收到的期望态迁移历史。 */
  readonly transitions: {
    deployment_id: string;
    transition: DeploymentStatusTransition;
  }[] = [];
  /** 乐观锁是否命中；`false` = 模拟"状态已被并发改动"。 */
  optimisticLockHit = true;

  async findDeployment(
    ctx: RequestContext,
    agentId: string,
    deploymentId: string,
  ): Promise<DeploymentRecord | null> {
    void ctx;
    if (this.deployment === null) {
      return null;
    }
    if (this.deployment.deployment_id !== deploymentId) {
      return null;
    }
    void agentId;
    return this.deployment;
  }

  async updateDeployment(
    ctx: RequestContext,
    deploymentId: string,
    patch: { weight?: number; display_name_override?: string | null },
  ): Promise<void> {
    void ctx;
    this.patches.push({ deployment_id: deploymentId, patch: { ...patch } });
    if (this.deployment !== null) {
      if (patch.weight !== undefined) {
        this.deployment = { ...this.deployment, weight: patch.weight };
      }
      if (patch.display_name_override !== undefined) {
        this.deployment = {
          ...this.deployment,
          display_name_override: patch.display_name_override ?? undefined,
        };
      }
    }
  }

  async transitionDeploymentStatus(
    ctx: RequestContext,
    deploymentId: string,
    transition: DeploymentStatusTransition,
  ): Promise<boolean> {
    void ctx;
    this.transitions.push({ deployment_id: deploymentId, transition: { ...transition } });
    if (!this.optimisticLockHit) {
      return false;
    }
    if (this.deployment !== null) {
      this.deployment = { ...this.deployment, status: transition.to_status };
    }
    return true;
  }

  async upsertDeploymentConfig(
    ctx: RequestContext,
    deploymentId: string,
    config: Record<string, unknown>,
  ): Promise<void> {
    void ctx;
    this.configs.push({ deployment_id: deploymentId, config });
  }
}

// ------------------------------------------------------------------ 智能体目录

/** 造一个目录对象。 */
export function agentCatalogRecord(
  overrides: Partial<AgentCatalogRecord> = {},
): AgentCatalogRecord {
  return {
    agent_id: FIXTURE.agent_id,
    name: "reviewer",
    display_name: "审查助手",
    type: "api_agent",
    vendor: undefined,
    description: "用于测试的样例智能体。",
    tags: ["review"],
    owner_team: "质量组",
    status: "active",
    latest_active_version_id: FIXTURE.version_id,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** 造一条列表行（目录对象 + 部署绑定）。 */
export function agentListRow(overrides: Partial<AgentListRow> = {}): AgentListRow {
  return {
    ...agentCatalogRecord(),
    deployment_id: FIXTURE.deployment_id,
    version_id: FIXTURE.version_id,
    version: "1.0.0",
    environment_id: FIXTURE.environment_id,
    runtime_status: "online",
    weight: 100,
    qps: 12.5,
    error_rate: 0.01,
    p99_latency_ms: 180,
    last_heartbeat_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** 造一份目录详情。 */
export function agentDetailRecord(overrides: Partial<AgentDetailRecord> = {}): AgentDetailRecord {
  return {
    agent: agentCatalogRecord(),
    deployment: {
      deployment_id: FIXTURE.deployment_id,
      version_id: FIXTURE.version_id,
      version: "1.0.0",
      environment_id: FIXTURE.environment_id,
      runtime_status: "online",
      weight: 100,
    },
    capabilities: [],
    versions: [],
    endpoints: {
      base_url: "http://agent.internal.example.com",
      invoke_path: "/v1/invoke",
      health_path: "/v1/health",
      contract_mode: "native",
      adapter: undefined,
    },
    credential_status: { inbound_count: 1, outbound_count: 0, expiring_at: undefined },
    dependencies: [],
    ...overrides,
  };
}

/**
 * 智能体目录仓储的假实现（内存版）。
 *
 * 假实现**不做业务判断**：它只回放预置答案，并记录收到的调用——
 * "副作用有没有发生""发生的顺序对不对"由用例层的断言来回答。
 */
export class FakeAgentCatalogRepository implements AgentCatalogRepository {
  /** 目录对象。 */
  agent: AgentCatalogRecord | null = agentCatalogRecord();
  /** 目录详情。 */
  detail: AgentDetailRecord | null = agentDetailRecord();
  /** 列表行。 */
  rows: AgentListRow[] = [];
  /** `active` 版本快照（破坏性检测的基线候选）。 */
  activeVersions: ActiveVersionSnapshot[] = [];
  /** 已存在的同版本号记录。 */
  existingVersion: ExistingVersion | null = null;

  /** 收到的过滤条件（断言"过滤条件被原样传下去"）。 */
  lastFilters: AgentListFilters | undefined;
  /** 收到的分页参数。 */
  lastPage: { page: number; pageSize: number } | undefined;
  /** 最近一次调用收到的请求上下文（断言"租户/项目边界来自 ctx，不是入参"）。 */
  lastCtx: RequestContext | undefined;
  /** 收到的字段补丁历史。 */
  readonly patches: { agent_id: string; patch: AgentFieldPatch }[] = [];
  /** 软删除的调用次数。 */
  softDeleteCount = 0;
  /** 软删除时级联废弃的部署条数。 */
  deprecatedDeployments = 0;
  /** 版本落库的调用次数。 */
  persistCount = 0;
  /** 最近一次版本落库的入参。 */
  lastPersist: PersistVersionInput | undefined;
  /** 版本落库返回的 id 序列（测试可指定，用来断言返回值）。 */
  nextVersionId = "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

  async listProjectAgents(
    ctx: RequestContext,
    filters: AgentListFilters,
    page: number,
    pageSize: number,
  ): Promise<AgentListPage> {
    this.lastCtx = ctx;
    this.lastFilters = filters;
    this.lastPage = { page, pageSize };
    const start = (page - 1) * pageSize;
    return { items: this.rows.slice(start, start + pageSize), total: this.rows.length };
  }

  async findAgent(ctx: RequestContext, agentId: string): Promise<AgentCatalogRecord | null> {
    void ctx;
    void agentId;
    return this.agent;
  }

  async findAgentDetail(ctx: RequestContext, agentId: string): Promise<AgentDetailRecord | null> {
    void ctx;
    void agentId;
    return this.detail;
  }

  async updateAgentFields(
    ctx: RequestContext,
    agentId: string,
    patch: AgentFieldPatch,
  ): Promise<void> {
    void ctx;
    this.patches.push({ agent_id: agentId, patch: { ...patch } });
  }

  async softDeleteAgent(
    ctx: RequestContext,
    agentId: string,
  ): Promise<{ readonly deprecated_deployments: number }> {
    void ctx;
    void agentId;
    this.softDeleteCount += 1;
    return { deprecated_deployments: this.deprecatedDeployments };
  }

  async findVersionByVersion(
    ctx: RequestContext,
    agentId: string,
    version: string,
  ): Promise<ExistingVersion | null> {
    void ctx;
    void agentId;
    void version;
    return this.existingVersion;
  }

  async findActiveVersions(
    ctx: RequestContext,
    agentId: string,
  ): Promise<readonly ActiveVersionSnapshot[]> {
    void ctx;
    void agentId;
    return this.activeVersions;
  }

  async persistVersion(
    ctx: RequestContext,
    input: PersistVersionInput,
  ): Promise<PersistVersionResult> {
    void ctx;
    this.persistCount += 1;
    this.lastPersist = input;
    return {
      version_id: input.version_id,
      created_at: "2026-01-02T00:00:00.000Z",
      deprecated_version_ids: input.deprecate_version_ids,
    };
  }
}

// -------------------------------------------------------------------- Manifest

/** 一份合法的 Manifest（`contract_mode = native`）。 */
export function validManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: "1.1",
    agent: {
      name: "reviewer",
      display_name: "审查助手",
      type: "api_agent",
      version: "1.0.0",
      description: "用于契约测试的样例智能体。",
    },
    project: {
      project_id: FIXTURE.project_id,
      environment: "dev",
    },
    runtime: {
      protocol: "http",
      contract_mode: "native",
      base_url: "http://agent.internal.example.com",
      invoke_path: "/v1/invoke",
      health_path: "/v1/health",
      streaming: false,
      async_task: false,
      timeout_ms: 30000,
    },
    auth: {
      type: "api_key",
      header: "X-Agent-Key",
      secret_ref: `secret://project/${FIXTURE.project_id}/reviewer_key`,
    },
    capabilities: [
      {
        name: "review",
        description: "审查文本。",
        input_schema: { type: "object", properties: { text: { type: "string" } } },
        output_schema: { type: "object", properties: { ok: { type: "boolean" } } },
        supports_stream: false,
        supports_async: false,
      },
    ],
    resources: { max_concurrency: 16, rate_limit_qps: 50 },
    observability: { log_report: false, metrics_report: false, trace_propagation: false },
    health: { heartbeat_interval_sec: 30, offline_timeout_sec: 90 },
    ...overrides,
  };
}

/** 改一个 Manifest 里的深层字段（用于制造"内容不同但结构合法"的对照样本）。 */
export function withAgentVersion(
  manifest: Record<string, unknown>,
  version: string,
): Record<string, unknown> {
  const agent = manifest["agent"] as Record<string, unknown>;
  return { ...manifest, agent: { ...agent, version } };
}

/** 主体类型枚举（测试里避免直接写字面量）。 */
export const PRINCIPAL_TYPES: readonly PrincipalType[] = [
  "user",
  "agent",
  "agent_bootstrap",
  "internal",
  "platform",
];
