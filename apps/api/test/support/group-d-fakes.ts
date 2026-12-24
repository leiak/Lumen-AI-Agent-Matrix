/**
 * D 组（编排切片）测试用的**内存版假实现**与夹具。
 *
 * ## 为什么单独一个文件
 *
 * 编排切片的用例层（应用层 / 引擎 / 仓储）需要同一批假实现：编排仓储、
 * 能力目录、编排引擎、幂等存储。它们被四个测试文件共用，放在一处能保证
 * "端口一改，四个文件同时编译不过"——接口漂移立刻暴露，而不是等某个
 * 用例在断言里莫名其妙地失败。
 *
 * ## 命名纪律（为什么都不叫 `*Repository`）
 *
 * 仓库的 ESLint 规则 `agentvisor/no-missing-request-context` 会把
 * **类名以 `Repository` 结尾**的类当成仓储，要求它所有公开方法首参都是
 * `ctx: RequestContext`。这里统一用 `Store` / `Source` / `Engine` 收尾，
 * 既避开那条规则的误伤，也让"这是内存版假实现"一眼可辨。
 *
 * ## 纪律
 *
 * 假实现**不做业务判断**：它只回放预置答案，并记录收到的调用。
 * "什么时候该拒、什么时候该放行"由用例层的断言回答。
 */

import type { CapabilityResolver, OrchestrationDocument } from "@agentvisor/orchestration";
import type { RequestContext } from "@agentvisor/tenancy";

import type { OrchestrationCapabilitySource } from "../../src/application/orchestration/orchestration-validation";
import type {
  IdempotencyRecord,
  IdempotencyStore,
} from "../../src/application/registration/idempotency.store";
import type {
  OrchestrationEngine,
  OrchestrationStartRequest,
  OrchestrationStartResult,
} from "../../src/application/orchestration/orchestration-engine.port";
import type {
  OrchestrationEntry,
  OrchestrationExecutionEntry,
  OrchestrationExecutionInsert,
  OrchestrationExecutionPage,
  OrchestrationInsert,
  OrchestrationPage,
  OrchestrationRepository,
  OrchestrationTemporalBinding,
  OrchestrationUpdate,
} from "../../src/application/orchestration/orchestration.repository";

import { FIXTURE } from "./fakes";

/** 编排 id（`orc_` + 26 位 ULID）。 */
export const ORC_ID = "orc_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 执行 id（`exec_` + 26 位 ULID）。 */
export const EXECUTION_ID = "exec_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/**
 * 一份**通过全部校验**的 DSL。
 *
 * 覆盖 O-01（无环）、O-02（边端点存在）、O-03（有 end 节点）、
 * O-04（agent 节点声明了 agent_name / capability）、O-06（唯一入口节点）；
 * O-05 由假能力目录决定（缺省一律"存在"）。
 */
export function validDsl(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: "1.0",
    name: "demo",
    nodes: [
      { id: "start", type: "agent", agent: { agent_name: "demo", capability: "run" } },
      { id: "done", type: "end" },
    ],
    edges: [{ from: "start", to: "done" }],
    ...overrides,
  };
}

/** 一条编排记录。 */
export function orchestrationEntry(
  overrides: Partial<OrchestrationEntry> = {},
): OrchestrationEntry {
  return {
    id: ORC_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    environment_id: FIXTURE.environment_id,
    name: "demo",
    version: "1.0.0",
    dsl: validDsl() as unknown as OrchestrationDocument,
    status: "active",
    temporal_workflow_id: undefined,
    temporal_run_id: undefined,
    last_execution_id: undefined,
    last_execution_status: undefined,
    created_by: FIXTURE.subject,
    created_at: "2026-12-24T08:00:00.000Z",
    updated_at: "2026-12-24T08:00:00.000Z",
    ...overrides,
  };
}

/** 一条执行态镜像记录。 */
export function executionEntry(
  overrides: Partial<OrchestrationExecutionEntry> = {},
): OrchestrationExecutionEntry {
  return {
    id: EXECUTION_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    orchestration_id: ORC_ID,
    temporal_run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    status: "running",
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    inputs: {},
    outputs: undefined,
    error_code: undefined,
    error_message: undefined,
    node_states: [],
    started_at: "2026-12-24T08:00:00.000Z",
    finished_at: undefined,
    ...overrides,
  };
}

/**
 * 编排仓储的内存版假实现。
 *
 * 只回放预置答案，并记录收到的调用——"副作用有没有发生、参数对不对"
 * 由用例层的断言回答。
 */
export class FakeOrchestrationStore implements OrchestrationRepository {
  /** 列表页的内容。 */
  listResult: OrchestrationPage = { items: [], total: 0 };

  /** 按 id 查到的编排（`null` = 查不到）。 */
  entry: OrchestrationEntry | null = null;

  /** 插入时抛出的错误（用于模拟唯一键冲突）。 */
  insertError: Error | null = null;

  /** 插入后返回的记录（缺省回显入参）。 */
  inserted: OrchestrationEntry | null = null;

  /** 更新后返回的记录（`null` = 编排不存在）。 */
  updated: OrchestrationEntry | null = null;

  /**
   * `update` 的返回值**覆盖**。
   *
   * `undefined` = 走缺省行为（回显新的 `name` / `version`）；
   * `null` = 编排在更新瞬间已经不存在（用例层据此报 `10004`）。
   *
   * 为什么要有它：`updated` 用 `null` 表示"没预置"，于是**没法**表达
   * "仓储确实返回了 null"——用例层就测不到「更新期间编排被删」这条分支。
   */
  updateResult: OrchestrationEntry | null | undefined = undefined;

  /** 查环境的结果（`null` = 环境不在本租户视野里）。 */
  environment: { readonly name: string; readonly project_id: string } | null = {
    name: "dev",
    project_id: FIXTURE.project_id,
  };

  /** 执行记录页。 */
  executions: OrchestrationExecutionPage = { items: [], total: 0 };

  /** 创建执行记录后返回的行（`null` = 插入后没读到行）。 */
  insertedExecution: OrchestrationExecutionEntry | null = null;

  /** 收到的调用记录。 */
  readonly listCalls: { page: number; page_size: number }[] = [];
  readonly insertCalls: OrchestrationInsert[] = [];
  readonly updateCalls: { id: string; input: OrchestrationUpdate }[] = [];
  readonly insertExecutionCalls: OrchestrationExecutionInsert[] = [];
  readonly bindCalls: { id: string; binding: OrchestrationTemporalBinding }[] = [];
  readonly listExecutionCalls: { id: string; page: number; page_size: number }[] = [];

  async list(ctx: RequestContext, page: number, pageSize: number): Promise<OrchestrationPage> {
    void ctx;
    this.listCalls.push({ page, page_size: pageSize });
    return this.listResult;
  }

  async find(ctx: RequestContext, orchestrationId: string): Promise<OrchestrationEntry | null> {
    void ctx;
    void orchestrationId;
    return this.entry;
  }

  async insert(ctx: RequestContext, input: OrchestrationInsert): Promise<OrchestrationEntry> {
    void ctx;
    this.insertCalls.push(input);
    if (this.insertError !== null) {
      throw this.insertError;
    }
    if (this.inserted !== null) {
      return this.inserted;
    }
    return orchestrationEntry({
      environment_id: input.environment_id,
      name: input.name,
      version: input.version,
      dsl: input.dsl,
      created_by: input.created_by,
    });
  }

  async update(
    ctx: RequestContext,
    orchestrationId: string,
    input: OrchestrationUpdate,
  ): Promise<OrchestrationEntry | null> {
    void ctx;
    this.updateCalls.push({ id: orchestrationId, input });
    if (this.updateResult !== undefined) {
      return this.updateResult;
    }
    if (this.updated !== null) {
      return this.updated;
    }
    return orchestrationEntry({ name: input.name, version: input.version });
  }

  async listExecutions(
    ctx: RequestContext,
    orchestrationId: string,
    page: number,
    pageSize: number,
  ): Promise<OrchestrationExecutionPage> {
    void ctx;
    this.listExecutionCalls.push({ id: orchestrationId, page, page_size: pageSize });
    return this.executions;
  }

  async insertExecution(
    ctx: RequestContext,
    input: OrchestrationExecutionInsert,
  ): Promise<OrchestrationExecutionEntry> {
    void ctx;
    this.insertExecutionCalls.push(input);
    if (this.insertedExecution !== null) {
      return this.insertedExecution;
    }
    return executionEntry({
      id: input.id,
      orchestration_id: input.orchestration_id,
      temporal_run_id: input.temporal_run_id,
      trace_id: input.trace_id,
      inputs: input.inputs,
    });
  }

  async bindTemporalRun(
    ctx: RequestContext,
    orchestrationId: string,
    binding: OrchestrationTemporalBinding,
  ): Promise<void> {
    void ctx;
    this.bindCalls.push({ id: orchestrationId, binding });
  }

  async findEnvironment(
    ctx: RequestContext,
    environmentId: string,
  ): Promise<{ readonly name: string; readonly project_id: string } | null> {
    void ctx;
    void environmentId;
    return this.environment;
  }
}

/** 能力目录的假实现：缺省"能力都存在"，可整体切换。 */
export class FakeCapabilitySource implements OrchestrationCapabilitySource {
  /** 能力是否存在（缺省 `true`）。 */
  existsResult = true;

  /** 收到的存在性查询（断言"O-05 只查真正引用的能力"）。 */
  readonly queries: { agent_name: string; capability: string }[] = [];

  /** 收到的作用域（断言"作用域来自 ctx，不是入参"）。 */
  readonly scopes: { tenant_id: string; project_id: string; environment_id: string }[] = [];

  forScope(ctx: RequestContext, environmentId: string): CapabilityResolver {
    this.scopes.push({
      tenant_id: ctx.tenant_id,
      project_id: ctx.project_id,
      environment_id: environmentId,
    });
    return {
      exists: async (agentName: string, capability: string): Promise<boolean> => {
        this.queries.push({ agent_name: agentName, capability });
        return this.existsResult;
      },
    };
  }
}

/** 编排引擎的假实现：回放一次提交结果（或一次失败）。 */
export class FakeEngine implements OrchestrationEngine {
  /** 提交成功时返回的结果。 */
  result: OrchestrationStartResult = {
    workflow_id: "demo__1.0.0__exec_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  };

  /** 提交时抛出的错误（模拟引擎不可用）。 */
  error: Error | null = null;

  /** 收到的提交请求。 */
  readonly requests: OrchestrationStartRequest[] = [];

  async start(request: OrchestrationStartRequest): Promise<OrchestrationStartResult> {
    this.requests.push(request);
    if (this.error !== null) {
      throw this.error;
    }
    return this.result;
  }
}

/** 幂等存储的假实现：可预置记录，并记录写入。 */
export class StubIdempotencyStore implements IdempotencyStore {
  /** `find` 返回的记录（`null` = 没有历史）。 */
  record: IdempotencyRecord | null = null;

  /** 收到的写入。 */
  readonly saves: {
    idempotency_key: string;
    request_hash: string;
    response_status: number;
    response_data: Record<string, unknown> | null;
    expires_at: string;
  }[] = [];

  async find(ctx: RequestContext, idempotencyKey: string): Promise<IdempotencyRecord | null> {
    void ctx;
    void idempotencyKey;
    return this.record;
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
    void ctx;
    this.saves.push(input);
  }
}
