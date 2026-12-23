/**
 * 观测态切片的测试夹具与假实现。
 *
 * ## 纪律
 *
 * ① 假实现**必须实现真实端口**（`AgentInstanceRepository` 等），
 *    端口一改，测试就编译不过——接口漂移会被立刻发现；
 * ② 假实现**不做业务判断**：它只回放预置答案。
 *    业务判断属于领域层/用例层，由它们自己的测试负责；
 * ③ 假连接池记录**全部**执行过的 SQL，
 *    于是"这条查询带没带 `tenant_id` 条件"和断言返回值一样容易断言。
 *
 * ## 为什么这份夹具住在包里
 *
 * 观测态垂直切片被 `apps/api`（接收心跳/状态上报）与 `apps/worker-health`
 * （唯一的裁决器）**两个进程**消费，而 `apps/` 之间禁止互相依赖（ES-04）。
 * 假实现跟着端口走，所以它也住在包里，两边共用同一份——
 * 端口形状变了，两边的测试**同时**编译不过。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AgentInstanceRecord,
  AgentInstanceRepository,
} from "../../src/application/agent-instance.repository";
import type {
  HealthEvidenceRepository,
  HealthEvidenceSnapshot,
  NewHealthEvidence,
} from "../../src/application/health-evidence.repository";
import type { HealthProber, ProbeResult, ProbeTarget } from "../../src/application/health-prober";
import type { HealthStatus } from "../../src/domain/health-evaluator";

/** 固定租户 / 项目 / 用户 id（测试里必须稳定）。 */
export const FIXTURE = {
  tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  other_tenant_id: "tnt_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  version_id: "ver_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  instance_id: "inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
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
  /** 命中时返回的受影响行数；缺省等于 `rows.length`。 */
  readonly rowCount?: number;
}

/**
 * 假连接池。
 *
 * `withTenantTransaction` 只会用到 `connect()` / `query()` / `release()`，
 * 这里实现这三个并把**全部** SQL 记录下来。
 */
export class FakePool {
  /** 全部执行过的查询（含事务控制语句）。 */
  readonly recorded: RecordedQuery[] = [];
  /** 连接归还次数。 */
  released = 0;

  constructor(private readonly script: readonly SqlScriptEntry[] = []) {}

  async connect(): Promise<unknown> {
    const client = {
      query: async (
        sql: string,
        params: unknown[] = [],
      ): Promise<{ rows: unknown[]; rowCount: number }> => {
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
    return client;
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

/** 健康探测的假实现。 */
export class FakeHealthProber implements HealthProber {
  /** 探测次数（断言"健康检查失败时探测了几次"）。 */
  probeCount = 0;
  /** 最近一次探测的目标。 */
  lastTarget: ProbeTarget | undefined;

  constructor(
    private readonly result: ProbeResult = {
      healthy: true,
      status: 200,
      latency_ms: 5,
      detail: undefined,
    },
  ) {}

  async probe(ctx: RequestContext, target: ProbeTarget): Promise<ProbeResult> {
    void ctx;
    this.probeCount += 1;
    this.lastTarget = { ...target };
    return this.result;
  }
}

// ----------------------------------------------------------------- 端口假实现

/** 造一个运行实例记录。 */
export function agentInstanceRecord(
  overrides: Partial<AgentInstanceRecord> = {},
): AgentInstanceRecord {
  return {
    instance_id: FIXTURE.instance_id,
    tenant_id: FIXTURE.tenant_id,
    agent_id: FIXTURE.agent_id,
    deployment_id: FIXTURE.deployment_id,
    deployment_status: "enabled",
    health_status: "unknown",
    manually_offlined: false,
    last_heartbeat_at: null,
    last_status_report_at: null,
    heartbeat_interval_sec: 30,
    offline_timeout_sec: 90,
    ...overrides,
  };
}

/**
 * 健康证据仓储的假实现。
 *
 * 只回放预置答案 + 记录写入；**不做任何业务判断**（裁决在领域层）。
 */
export class FakeHealthEvidenceRepository implements HealthEvidenceRepository {
  /** 已写入的证据（按写入顺序）。 */
  readonly inserted: NewHealthEvidence[] = [];
  /** 预置的"每种来源最近一条"快照。 */
  snapshot: HealthEvidenceSnapshot = {
    heartbeat: null,
    status_report: null,
    probe: null,
  };

  async insert(ctx: RequestContext, evidence: NewHealthEvidence): Promise<void> {
    void ctx;
    this.inserted.push(evidence);
  }

  async findLatestPerSource(
    ctx: RequestContext,
    instanceId: string,
  ): Promise<HealthEvidenceSnapshot> {
    void ctx;
    void instanceId;
    return this.snapshot;
  }
}

/** 运行实例仓储的假实现。 */
export class FakeAgentInstanceRepository implements AgentInstanceRepository {
  /** 按实例 id 索引的实例表。 */
  readonly instances = new Map<string, AgentInstanceRecord>();
  /** 置位人工下线标记的调用记录（`{agent_id, offlined}`）。 */
  readonly manualOfflineCalls: { agent_id: string; offlined: boolean }[] = [];
  /** 观测态写入的调用记录（`{instance_id, health_status}`）。 */
  readonly healthStatusWrites: { instance_id: string; health_status: string }[] = [];

  constructor(records: AgentInstanceRecord[] = []) {
    for (const record of records) {
      this.instances.set(record.instance_id, record);
    }
  }

  async findByInstance(
    ctx: RequestContext,
    instanceId: string,
  ): Promise<AgentInstanceRecord | null> {
    void ctx;
    return this.instances.get(instanceId) ?? null;
  }

  async findByAgent(ctx: RequestContext, agentId: string): Promise<AgentInstanceRecord[]> {
    void ctx;
    return [...this.instances.values()].filter((record) => record.agent_id === agentId);
  }

  async listEvaluableInstances(ctx: RequestContext): Promise<AgentInstanceRecord[]> {
    void ctx;
    return [...this.instances.values()];
  }

  async touchHeartbeat(ctx: RequestContext, instanceId: string, at: Date): Promise<void> {
    void ctx;
    const record = this.instances.get(instanceId);
    if (record !== undefined) {
      this.instances.set(instanceId, { ...record, last_heartbeat_at: at });
    }
  }

  async touchStatusReport(ctx: RequestContext, instanceId: string, at: Date): Promise<void> {
    void ctx;
    const record = this.instances.get(instanceId);
    if (record !== undefined) {
      this.instances.set(instanceId, { ...record, last_status_report_at: at });
    }
  }

  async setManuallyOfflined(
    ctx: RequestContext,
    agentId: string,
    offlined: boolean,
  ): Promise<void> {
    void ctx;
    this.manualOfflineCalls.push({ agent_id: agentId, offlined });
    for (const [instanceId, record] of this.instances) {
      if (record.agent_id === agentId) {
        this.instances.set(instanceId, { ...record, manually_offlined: offlined });
      }
    }
  }

  async updateHealthStatus(
    ctx: RequestContext,
    instanceId: string,
    healthStatus: HealthStatus,
  ): Promise<void> {
    void ctx;
    this.healthStatusWrites.push({ instance_id: instanceId, health_status: healthStatus });
    const record = this.instances.get(instanceId);
    if (record !== undefined) {
      this.instances.set(instanceId, { ...record, health_status: healthStatus });
    }
  }
}
