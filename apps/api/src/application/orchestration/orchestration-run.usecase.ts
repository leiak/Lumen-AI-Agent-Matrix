/**
 * 编排用例（校验 / 提交执行 / 执行记录）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `validateOrchestration` / `runOrchestration` /
 *     `listOrchestrationExecutions` 与 `OrchestrationRun` / `OrchestrationExecution` schema；
 *   - `docs/contracts/orchestration.md` §7（执行态镜像）、§8.1（校验）、§8.2（提交）、
 *     §8.3（`50008` 引擎不可用）、§8.4（错误码速查）；
 *   - `docs/engineering/testing/contract-testing.md` §6
 *     （`TC-ORC-RUN-1`：`data` 恰好 `{workflow_id, run_id, execution_id}`）；
 *   - `docs/adr/0004-temporal-as-orchestration-engine.md`（提交即返回，不等待执行）。
 *
 * ## 三条贯穿全部用例的规则
 *
 * ① **`run` 只提交，不等待**（ADR-0004）——202 表示"已提交"，不表示"已完成"；
 * ② **平台不做自研降级执行**——引擎不可用就 `503`（`50008`），
 *    而不是悄悄用自己的调度器跑起来；
 * ③ **执行态镜像由 worker 回写**——api 只负责**创建**镜像行与回写 Temporal 关联，
 *    节点态（`node_states`）由 `apps/orchestrator-service` 写。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import {
  ERROR_CODES,
  PlatformError,
  deriveOrchestrationWorkflowType,
  newId,
} from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";
import { assertSupportedSchemaVersion, readSchemaVersion } from "@agentvisor/orchestration";

import {
  assertIdempotencyKeyLength,
  computeRequestHash,
  idempotencyConflictError,
  idempotencyExpiresAt,
} from "../../domain/runtime/idempotency";
import type { AuditSink } from "../audit/audit-sink";
import type { IdempotencyStore } from "../registration/idempotency.store";
import type { OrchestrationEngine, OrchestrationWorkflowInput } from "./orchestration-engine.port";
import type {
  OrchestrationExecutionEntry,
  OrchestrationRepository,
} from "./orchestration.repository";
import {
  dslInvalid,
  validateDsl,
  type OrchestrationCapabilitySource,
} from "./orchestration-validation";

/** 校验结果里的一条错误（编排契约 §8.1）。 */
export interface OrchestrationValidationErrorView {
  readonly rule_id: string;
  readonly node_id: string;
  readonly message: string;
}

/** 校验端点的 `data`（编排契约 §8.1）。 */
export interface OrchestrationValidationView {
  readonly valid: boolean;
  readonly errors: readonly OrchestrationValidationErrorView[];
}

/** 执行记录的响应视图（openapi `OrchestrationExecution`）。 */
export interface OrchestrationExecutionView {
  readonly id: string;
  readonly orchestration_id: string;
  readonly temporal_run_id: string;
  readonly status: string;
  readonly trace_id?: string;
  readonly inputs?: Record<string, unknown>;
  readonly outputs?: Record<string, unknown>;
  readonly error_code?: number;
  readonly error_message?: string;
  readonly node_states: OrchestrationExecutionEntry["node_states"];
  readonly started_at: string;
  readonly finished_at?: string;
}

/** 执行记录列表结果（AI-14 的分页形状）。 */
export interface ListOrchestrationExecutionsResult {
  readonly items: readonly OrchestrationExecutionView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 提交执行的响应（openapi `OrchestrationRun`）。 */
export interface OrchestrationRunView {
  readonly workflow_id: string;
  readonly run_id: string;
  readonly execution_id: string;
}

/**
 * 从幂等记录里取一个**字符串**字段。
 *
 * 幂等记录里的 `response_data` 是 JSONB，读出来是 `unknown`——
 * 直接 `String(value)` 会把对象变成 `"[object Object]"`，
 * 让回放出一个**看起来合法、其实是垃圾**的 `workflow_id`。
 *
 * 取不到字符串就当成"记录不可用" → `10010`（键冲突），
 * 而不是回放一个空 id——空 id 会让调用方以为"已提交"，但其实无从查起。
 */
function readStringField(record: Record<string, unknown>, field: string, key: string): string {
  const value = record[field];
  if (typeof value !== "string" || value.length === 0) {
    throw idempotencyConflictError(key);
  }
  return value;
}

/** 落库记录 → 响应视图。 */
function toExecutionView(entry: OrchestrationExecutionEntry): OrchestrationExecutionView {
  return {
    id: entry.id,
    orchestration_id: entry.orchestration_id,
    temporal_run_id: entry.temporal_run_id,
    status: entry.status,
    trace_id: entry.trace_id,
    inputs: entry.inputs,
    outputs: entry.outputs,
    error_code: entry.error_code,
    error_message: entry.error_message,
    node_states: entry.node_states,
    started_at: entry.started_at,
    finished_at: entry.finished_at,
  };
}

/**
 * 校验编排（草稿或已保存版本）。
 *
 * ## 草稿与已保存版本走**同一条**校验管线
 *
 * C-120 明确禁止"草稿能过、保存不过"的双实现——所以这里**不**另写一份
 * 草稿校验逻辑，而是把草稿喂给**保存路径用的同一个** `validateDsl`。
 *
 * ## 校验**不产生业务副作用**
 *
 * 不落库、不改编排、不改状态（编排契约 §8.1）。
 *
 * 但它**写一条审计**：`orchestration.validate`（审计规则 **A-13**）。
 * 这是"**有人校验过这份编排**"这件事的留痕——不落业务数据 ≠ 不留痕。
 * 审计的 `detail` **不记录输入内容**（A-13），所以这一行是
 * "编排 `orc_x` 在 `tr_y` 这条链路上被校验过"，**不含**校验输入。
 *
 * > 智能体清单校验（`agents/validate`）是**纯只读**操作，**不写审计表**（A-13）。
 */
export class ValidateOrchestrationUseCase {
  constructor(
    private readonly orchestrations: OrchestrationRepository,
    private readonly capabilities: OrchestrationCapabilitySource,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: { readonly orchestration_id: string; readonly draft?: unknown },
    ctx: RequestContext,
  ): Promise<OrchestrationValidationView> {
    const entry = await this.orchestrations.find(ctx, command.orchestration_id);
    if (entry === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "编排不存在", {
        orchestration_id: command.orchestration_id,
      });
    }

    const dsl = command.draft !== undefined ? command.draft : entry.dsl;
    const environment = await this.orchestrations.findEnvironment(ctx, entry.environment_id);
    const outcome = await validateDsl(
      dsl,
      {
        project_id: ctx.project_id,
        environment_id: entry.environment_id,
        environment_name: environment?.name,
      },
      this.capabilities.forScope(ctx, entry.environment_id),
    );

    // A-13：`orchestration.validate` 的 `detail` **不记录输入内容** → 空对象。
    // 校验**通过与否**都记：两种结果都是"校验发生过"。
    await this.audit.record(ctx, {
      action: "orchestration.validate",
      resource_type: "orchestration",
      resource_id: entry.id,
      detail: {},
    });

    return {
      valid: outcome.valid,
      errors: outcome.errors.map((error) => ({
        rule_id: error.rule_id,
        node_id: error.node_id,
        message: error.message,
      })),
    };
  }
}

/** 提交执行的命令。 */
export interface RunOrchestrationCommand {
  readonly orchestration_id: string;
  readonly inputs?: Record<string, unknown>;
  /** 请求体里的幂等键（编排契约 §8.2）。 */
  readonly idempotency_key?: string;
}

/** 提交执行的可调参数。 */
export interface RunOrchestrationOptions {
  /** 幂等窗口（秒）；缺省 24 小时（AI-10）。 */
  readonly idempotencyTtlSeconds?: number;
}

/**
 * 提交一次编排执行。
 *
 * ## 时序（每一步都有理由）
 *
 * ① 读编排 → 不存在 → `404`；
 * ② 状态闸门 → `disabled` / `archived` → `10005`（409）；
 * ③ 版本 + 全量校验 → 不合法 → `20001`；
 * ④ 幂等判定 → 命中则**回放**首次结果，**不产生第二次执行**；
 * ⑤ 生成 `execution_id` → 提交 Temporal → 引擎不可用 → `50008`（503）；
 * ⑥ 落镜像行 + 回写编排行的 Temporal 关联；
 * ⑦ 写幂等记录（仅在带了幂等键时）；
 * ⑧ 返回 `{workflow_id, run_id, execution_id}`。
 */
export class RunOrchestrationUseCase {
  constructor(
    private readonly orchestrations: OrchestrationRepository,
    private readonly capabilities: OrchestrationCapabilitySource,
    private readonly engine: OrchestrationEngine,
    private readonly idempotency: IdempotencyStore,
    private readonly audit: AuditSink,
    private readonly options: RunOrchestrationOptions = {},
  ) {}

  async execute(
    command: RunOrchestrationCommand,
    ctx: RequestContext,
  ): Promise<OrchestrationRunView> {
    const entry = await this.orchestrations.find(ctx, command.orchestration_id);
    if (entry === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "编排不存在", {
        orchestration_id: command.orchestration_id,
      });
    }

    this.assertRunnable(entry.status, entry.id);
    await this.assertDslStillValid(entry.dsl, entry.environment_id, ctx);

    const inputs = command.inputs ?? {};
    const key = command.idempotency_key;
    const replay = await this.replayIfAny(ctx, key, entry.id, inputs);
    if (replay !== undefined) {
      return replay;
    }

    const started = await this.submit(entry, inputs, ctx);

    if (key !== undefined && key.length > 0) {
      await this.idempotency.save(ctx, {
        idempotency_key: key,
        request_hash: computeRequestHash({ orchestration_id: entry.id, inputs }),
        response_status: 202,
        response_data: { ...started },
        expires_at: this.expiresAt(),
      });
    }

    await this.audit.record(ctx, {
      action: "orchestration.run",
      resource_type: "orchestration",
      resource_id: entry.id,
      detail: {
        orchestration_name: entry.name,
        version: entry.version,
        execution_id: started.execution_id,
        temporal_run_id: started.run_id,
      },
    });

    return started;
  }

  /** 状态闸门：只有 `draft` / `active` 可以提交执行。 */
  private assertRunnable(status: string, orchestrationId: string): void {
    if (status === "disabled" || status === "archived") {
      throw new PlatformError(ERROR_CODES.CONFLICT, "编排已停用或已归档，不能提交执行", {
        orchestration_id: orchestrationId,
        status,
      });
    }
  }

  /**
   * 幂等记录的失效时刻。
   *
   * 缺省走 AI-10 规定的 24 小时窗口；构造时显式给了 TTL 就用那个值。
   */
  private expiresAt(): string {
    const ttlSeconds = this.options.idempotencyTtlSeconds;
    if (ttlSeconds === undefined) {
      return idempotencyExpiresAt(new Date());
    }
    return new Date(Date.now() + ttlSeconds * 1000).toISOString();
  }

  /**
   * 提交前再校验一次 DSL。
   *
   * **为什么要重跑**：保存时的校验是"**当时**的能力目录"下的结论。
   * 能力可能在此期间被下线——那时的"有效"不再有效。`run` 是执行闸门，
   * 它必须用**当下**的目录再判一次。
   */
  private async assertDslStillValid(
    dsl: unknown,
    environmentId: string,
    ctx: RequestContext,
  ): Promise<void> {
    if (readSchemaVersion(dsl) !== undefined) {
      assertSupportedSchemaVersion(dsl);
    }
    const environment = await this.orchestrations.findEnvironment(ctx, environmentId);
    const outcome = await validateDsl(
      dsl,
      {
        project_id: ctx.project_id,
        environment_id: environmentId,
        environment_name: environment?.name,
      },
      this.capabilities.forScope(ctx, environmentId),
    );
    if (!outcome.valid) {
      throw dslInvalid(outcome);
    }
  }

  /**
   * 幂等判定：命中则回放首次结果。
   *
   * **请求体里的 `idempotency_key` 与请求头 `Idempotency-Key` 是两套机制**
   * （前者是编排契约 §8.2 声明的，后者由 AI-06 限定在 `registerAgent` /
   * `invokeAgent`）。它们**正交**：本端点只认请求体里那一个。
   *
   * @returns 命中时返回首次结果；未命中返回 `undefined`。
   */
  private async replayIfAny(
    ctx: RequestContext,
    key: string | undefined,
    orchestrationId: string,
    inputs: Record<string, unknown>,
  ): Promise<OrchestrationRunView | undefined> {
    if (key === undefined || key.length === 0) {
      return undefined;
    }
    assertIdempotencyKeyLength(key);

    const record = await this.idempotency.find(ctx, key);
    if (record === null) {
      return undefined;
    }
    const expiresAt = Date.parse(record.expires_at);
    if (Number.isFinite(expiresAt) && Date.now() >= expiresAt) {
      // 窗口过期 → key 可被复用（AI-10）。
      return undefined;
    }
    const requestHash = computeRequestHash({ orchestration_id: orchestrationId, inputs });
    if (record.request_hash !== requestHash) {
      throw idempotencyConflictError(key);
    }
    const replayed = record.response_data;
    if (replayed === null) {
      throw idempotencyConflictError(key);
    }
    return {
      workflow_id: readStringField(replayed, "workflow_id", key),
      run_id: readStringField(replayed, "run_id", key),
      execution_id: readStringField(replayed, "execution_id", key),
    };
  }

  /** 提交 Temporal 并落镜像行。 */
  private async submit(
    entry: {
      readonly id: string;
      readonly name: string;
      readonly version: string;
      readonly environment_id: string;
      readonly dsl: unknown;
    },
    inputs: Record<string, unknown>,
    ctx: RequestContext,
  ): Promise<OrchestrationRunView> {
    const executionId = newId("execution");
    const schemaVersion = readSchemaVersion(entry.dsl) ?? "1.0";
    const workflowType = deriveOrchestrationWorkflowType(schemaVersion);
    // workflow id **每次提交唯一**：同一编排的多次执行互不排队，
    // 也不会因为"上一轮还在跑"而被 Temporal 拒绝（`WorkflowExecutionAlreadyStarted`）。
    const workflowId = `${entry.name}__${entry.version}__${executionId}`;

    const input: OrchestrationWorkflowInput = {
      execution_id: executionId,
      tenant_id: ctx.tenant_id,
      project_id: ctx.project_id,
      environment_id: entry.environment_id,
      orchestration_id: entry.id,
      dsl: entry.dsl as OrchestrationWorkflowInput["dsl"],
      inputs,
      trace_id: ctx.trace_id,
    };

    const started = await this.engine.start({
      workflow_type: workflowType,
      workflow_id: workflowId,
      input,
    });

    await this.orchestrations.insertExecution(ctx, {
      id: executionId,
      orchestration_id: entry.id,
      temporal_run_id: started.run_id,
      trace_id: ctx.trace_id,
      inputs,
      started_at: new Date().toISOString(),
    });
    await this.orchestrations.bindTemporalRun(ctx, entry.id, {
      workflow_id: started.workflow_id,
      run_id: started.run_id,
      execution_id: executionId,
    });

    return {
      workflow_id: started.workflow_id,
      run_id: started.run_id,
      execution_id: executionId,
    };
  }
}

/** 列出编排的执行记录。 */
export class ListOrchestrationExecutionsUseCase {
  constructor(private readonly orchestrations: OrchestrationRepository) {}

  async execute(
    command: {
      readonly orchestration_id: string;
      readonly page: number;
      readonly page_size: number;
    },
    ctx: RequestContext,
  ): Promise<ListOrchestrationExecutionsResult> {
    const entry = await this.orchestrations.find(ctx, command.orchestration_id);
    if (entry === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "编排不存在", {
        orchestration_id: command.orchestration_id,
      });
    }
    const result = await this.orchestrations.listExecutions(
      ctx,
      command.orchestration_id,
      command.page,
      command.page_size,
    );
    return {
      items: result.items.map(toExecutionView),
      page: command.page,
      page_size: command.page_size,
      total: result.total,
      has_next: command.page * command.page_size < result.total,
    };
  }
}
