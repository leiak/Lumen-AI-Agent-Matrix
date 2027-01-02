/**
 * 同步 / 异步调用用例（`POST /v1/projects/{project_id}/agents/{agent_id}/invoke`）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `invokeAgent`（请求体 `InvokeRequest`，
 *     异步受理体 `TaskAccepted`）；
 *   - `docs/contracts/stream-async.md` §1（触发条件）、§7.2（24h 上限）、
 *     §10.1（受理响应的 `data` 字段集恒为 `{task_id, status, poll_url}`）；
 *   - `docs/contracts/api-index.md` AI-06 ~ AI-11（幂等）、AI-21（轮询语义）、
 *     §7 D1 ~ D6（限流维度映射）；
 *   - `docs/security/rate-quota.md` §4（限流与配额算法）、RQ-16（多维度命中取
 *     D1 → D6 的第一个）、RQ-18（D2 的计数键用反查出的 agent_id）、RQ-19（D4 的占用与释放）；
 *   - `docs/conflict-ledger.md` C-56（结果外置）、C-105 / C-106。
 *
 * 本文件属于 `application` 层：**不含** SQL、不含 NestJS 装饰器、
 * 不含 HTTP 客户端（工程规范 ES-10 / ES-11 / ES-12）。
 *
 * ## 判定顺序就是契约
 *
 * RQ-16 规定"多个维度同时命中时，按 D1 → D6 取第一个"。这条规则把**体积检查
 * 放在了限流之后**——听起来反直觉（1MB 的请求体本该早拒），但 D2 的阈值依赖
 * 智能体自述的速率（RQ-04），要先选路才知道；而 D2 排在 D6 之前。
 * 顺序错了，客户端收到的错误码就会与契约不符。
 */

import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  computeRequestHash,
  decideIdempotency,
  idempotencyExpiresAt,
  type IdempotencySnapshot,
} from "../../domain/runtime/idempotency";
import {
  evaluateAgentConcurrency,
  evaluatePayloadSize,
  evaluateQuota,
  evaluateRateLimitCounted,
  effectiveAgentQps,
} from "../../domain/runtime/limits";
import { measureResultBytes } from "@agentvisor/task-runtime/domain";
import type {
  AgentInvocationService,
  CallKind,
  InvocationCounter,
} from "@agentvisor/agent-runtime";
import type { IdempotencyStore } from "../registration/idempotency.store";
import type { TaskDispatcher, TaskRepository } from "@agentvisor/task-runtime/application";

/** 能力名格式（OpenAPI `InvokeRequest.capability.pattern`）。 */
const CAPABILITY_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

/** 调用命令。 */
export interface InvokeAgentCommand {
  readonly agent_id: string;
  readonly capability: string;
  readonly input: Record<string, unknown>;
  readonly options?: {
    readonly stream?: boolean;
    readonly async?: boolean;
    readonly timeout_ms?: number;
  };
  /**
   * `Idempotency-Key`（C-70：走请求头）。
   *
   * 接口层取值的优先级：`Idempotency-Key` 请求头 > `options.idempotency_key`。
   */
  readonly idempotency_key?: string;
  /**
   * 调用类型（C-60）：缺省 `invoke`；调试端点传 `debug`。
   *
   * 它落进 `call_records.call_kind`，是**事后**可见的分类——
   * `debug` 的记录不计入 SLA 指标（DDL 表注释）。
   */
  readonly call_kind?: CallKind;
  /**
   * 环境闸门（C-141）。
   *
   * 非空时：解析出的部署所属环境必须落在名单内，否则 `40005 ENV_FORBIDDEN`。
   *
   * 为什么闸门**不能**放在用例入口：环境是**选路之后**才知道的——
   * 同一个智能体在不同环境下有不同部署，而"这次调试打到了哪个环境"正是
   * 要拦的东西。先解析再判，才不会出现"闸门查的是 A 部署、实际打的是 B 部署"。
   */
  readonly environments?: readonly string[];
}

/** 同步调用结果。 */
export interface SyncInvocationResult {
  readonly kind: "sync";
  readonly data: Record<string, unknown> | null;
  /**
   * **平台路由开销**（毫秒）："网关入站 → 转发出去"的差值（M2-2 / C-152）。
   *
   * **可选**：没有入站请求的入口测不出这个数字，缺省是"未测量"而非 `0`。
   * 接口层把它写进响应头 `X-Platform-Route-Overhead-Ms`。
   *
   * **它不进幂等快照**——它是**本次请求**的测量值，重放时并没有发生新的转发，
   * 把首次的测量值存进快照再回放出来，等于报了一个**没有发生**的路由开销。
   */
  readonly route_overhead_ms?: number;
}

/** 异步受理结果（`data` 字段集恒为三项，§10.1）。 */
export interface AsyncInvocationResult {
  readonly kind: "async";
  readonly task_id: string;
  readonly status: "pending";
  readonly poll_url: string;
}

export type InvokeAgentResult = SyncInvocationResult | AsyncInvocationResult;

/** 可调参数（默认值来自 `docs/security/rate-quota.md` §2）。 */
export interface InvokeAgentOptions {
  /** D1 项目级 QPS（默认 100）。 */
  readonly projectQps: number;
  /** D2 平台级智能体 QPS（默认 10）。 */
  readonly agentQps: number;
  /** D3 项目级并发 SSE 连接数（默认 50）。 */
  readonly maxInflightStreams: number;
  /** D4 项目级在途异步任务数（默认 1000）。 */
  readonly maxInflightTasks: number;
  /** D6 请求体上限（默认 1MB）。 */
  readonly maxPayloadBytes: number;
  /** 速率窗口（秒）。 */
  readonly rateWindowSeconds: number;
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
}

/** 速率计数的作用域键（RQ-11：键必须含租户与作用域）。 */
function projectScope(ctx: RequestContext, kind: string): string {
  return `tenant:${ctx.tenant_id}:project:${ctx.project_id}:${kind}`;
}

/** 智能体级计数的作用域键（RQ-18：用**反查出的** agent_id）。 */
function agentScope(ctx: RequestContext, agentId: string, kind: string): string {
  return `tenant:${ctx.tenant_id}:agent:${agentId}:${kind}`;
}

export class InvokeAgentUseCase {
  constructor(
    private readonly invocation: AgentInvocationService,
    private readonly counters: InvocationCounter,
    private readonly tasks: TaskRepository,
    private readonly dispatcher: TaskDispatcher,
    private readonly idempotency: IdempotencyStore,
    private readonly options: InvokeAgentOptions,
  ) {}

  /**
   * 执行一次调用（同步或异步受理）。
   *
   * @throws PlatformError `10001` / `10006` / `10007` / `10010` / `20013` /
   *   `20014` / `30001` / `30006` / `30007` / `30008` / `30014` / `40007`。
   */
  async execute(command: InvokeAgentCommand, ctx: RequestContext): Promise<InvokeAgentResult> {
    const now = this.options.now?.() ?? new Date();

    // ① 参数校验（10001）---------------------------------------------------
    this.validateCommand(command);

    // 幂等摘要与任务载荷用**同一个** body：`options` 必须参与摘要——
    // 同一个幂等键配 `async=true` 与 `async=false` 是两次**不同的**请求
    // （受理响应与同步响应的形态不同），判成"同 body"会重放出错误的结果。
    const body = {
      capability: command.capability,
      input: command.input,
      options: normalizeOptions(command.options),
    };
    const requestBytes = measureResultBytes(body);

    // ② 幂等判定（AI-06 ~ AI-10）------------------------------------------
    const replay = await this.checkIdempotency(command, body, ctx, now);
    if (replay !== null) {
      return replay;
    }

    // ③ D1 项目级 QPS（10006）---------------------------------------------
    await this.assertProjectRate(ctx, now);

    // ④ 选路 + 能力开关 ---------------------------------------------------
    const resolved = await this.invocation.resolve(ctx, command.agent_id, command.capability, {
      timeout_ms: command.options?.timeout_ms,
    });

    // ④' 环境闸门（C-141）：调试只允许落在 dev / test 环境。
    //
    // 位置在**选路之后、调用之前**——环境是选路才知道的，而闸门要拦的正是
    // "这次调用会打到哪个环境"。放在 D2 / D6 之前，被拒的调试**不会**占用
    // 智能体级速率额度，也不会先做体积检查。
    if (command.environments !== undefined) {
      const environment = resolved.route.environment_name;
      if (!command.environments.includes(environment)) {
        throw new PlatformError(ERROR_CODES.ENV_FORBIDDEN, "当前环境不允许该操作", {
          environment,
        });
      }
    }

    const asyncRequested = command.options?.async === true;

    // C-110：流式由**独立端点** `/invoke/stream` 承载，能力是否支持流式在那里判定
    // （`30007`）。同步端点收到 `options.stream=true` 属于"用错了端点"，
    // 在 ① 参数校验阶段就以 `10001` 拒绝——所以这里**不**判 `supports_stream`。
    if (asyncRequested && !resolved.capability.supports_async) {
      throw new PlatformError(ERROR_CODES.ASYNC_UNSUPPORTED, "能力不支持异步", {
        capability: command.capability,
      });
    }

    // ⑤ D2 智能体级 QPS（10006）------------------------------------------
    // RQ-18：计数键用**反查出的** agent_id（选路结果的 agent_id），不用路径参数。
    await this.assertAgentRate(ctx, resolved.route.agent_id, resolved.route.rate_limit_qps, now);

    // ⑥ D4 在途异步任务数（40007）----------------------------------------
    if (asyncRequested) {
      await this.assertInflightTasks(ctx, now);
    }

    // ⑦ 智能体自身并发上限（30006，**不是 429**）---------------------------
    await this.assertAgentConcurrency(ctx, resolved.route.agent_id, resolved.route.max_concurrency);

    // ⑧ D6 请求体体积（10007）---------------------------------------------
    // 放在最后是为了守住 RQ-16 的维度顺序（D2/D4 先于 D6 命中）。
    const size = evaluatePayloadSize(requestBytes, this.options.maxPayloadBytes);
    if (!size.allowed && size.error !== undefined) {
      throw size.error;
    }

    // ⑨ 执行 ---------------------------------------------------------------
    if (asyncRequested) {
      return this.acceptAsync(command, ctx, resolved, body, now);
    }
    return this.invokeSync(command, ctx, resolved, body, now);
  }

  /** 同步调用。 */
  private async invokeSync(
    command: InvokeAgentCommand,
    ctx: RequestContext,
    resolved: Awaited<ReturnType<AgentInvocationService["resolve"]>>,
    body: Record<string, unknown>,
    now: Date,
  ): Promise<InvokeAgentResult> {
    const outcome = await this.invocation.execute(ctx, resolved, {
      capability: command.capability,
      input: command.input,
      timeout_ms: command.options?.timeout_ms,
      call_kind: command.call_kind ?? "invoke",
    });

    const result: SyncInvocationResult = {
      kind: "sync",
      data: outcome.data,
      route_overhead_ms: outcome.route_overhead_ms,
    };
    await this.saveIdempotency(command, body, result, ctx, now);
    return result;
  }

  /** 异步受理：落 `pending` 任务并交给执行器。 */
  private async acceptAsync(
    command: InvokeAgentCommand,
    ctx: RequestContext,
    resolved: Awaited<ReturnType<AgentInvocationService["resolve"]>>,
    body: Record<string, unknown>,
    now: Date,
  ): Promise<InvokeAgentResult> {
    const taskId = newId("task");
    const createdAt = now.toISOString();

    await this.tasks.create(ctx, {
      task_id: taskId,
      tenant_id: ctx.tenant_id,
      call_id: undefined,
      project_id: ctx.project_id,
      deployment_id: resolved.route.deployment_id,
      agent_id: resolved.route.agent_id,
      version_id: resolved.route.version_id,
      capability: command.capability,
      caller_id: ctx.subject,
      status: "pending",
      progress: 0,
      result: null,
      error_code: undefined,
      error_message: undefined,
      cancel_failed: false,
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
      request_payload: body,
      created_at: createdAt,
      updated_at: createdAt,
      finished_at: undefined,
    });

    // RQ-19：D4 的额度在**创建任务时**占用；任务进入终态时由执行器释放。
    await this.counters.incrementGauge(projectScope(ctx, "inflight_tasks"));

    await this.dispatcher.dispatch(ctx, taskId);

    const result: AsyncInvocationResult = {
      kind: "async",
      task_id: taskId,
      status: "pending",
      poll_url: `/v1/tasks/${taskId}`,
    };
    await this.saveIdempotency(command, body, result, ctx, now);
    return result;
  }

  /** 命令校验（10001）。 */
  private validateCommand(command: InvokeAgentCommand): void {
    if (!CAPABILITY_PATTERN.test(command.capability)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "能力名不合法", {
        field: "capability",
        reason: "必须匹配 ^[a-z][a-z0-9_]{1,63}$",
      });
    }
    const options = command.options;
    if (options?.stream === true && options.async === true) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "流式与异步不能同时开启", {
        field: "options",
        reason: "stream 与 async 互斥",
      });
    }
    if (options?.stream === true) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "流式调用请使用 /invoke/stream 端点", {
        field: "options.stream",
        reason: "同步端点不接受 stream=true",
      });
    }
    if (options?.timeout_ms !== undefined) {
      const timeout = options.timeout_ms;
      if (!Number.isInteger(timeout) || timeout < 100 || timeout > 600_000) {
        throw new PlatformError(ERROR_CODES.INVALID_PARAM, "timeout_ms 不合法", {
          field: "options.timeout_ms",
          reason: "必须是 100 ~ 600000 之间的整数",
        });
      }
    }
  }

  /** 幂等判定：命中则返回首次结果；冲突抛 `10010`。 */
  private async checkIdempotency(
    command: InvokeAgentCommand,
    body: Record<string, unknown>,
    ctx: RequestContext,
    now: Date,
  ): Promise<InvokeAgentResult | null> {
    const key = command.idempotency_key;
    if (key === undefined || key.length === 0) {
      return null;
    }
    const record = await this.idempotency.find(ctx, key);
    const snapshot: IdempotencySnapshot | undefined =
      record === null
        ? undefined
        : {
            idempotency_key: record.idempotency_key,
            request_hash: record.request_hash,
            response_status: record.response_status,
            response_data: record.response_data,
            expires_at: record.expires_at,
          };

    const decision = decideIdempotency({
      operation: "invokeAgent",
      key,
      body,
      snapshot,
      now,
    });

    if (decision.kind === "conflict") {
      throw new PlatformError(ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT, "幂等键冲突", {
        idempotency_key: key,
      });
    }
    if (decision.kind === "replay") {
      return replayResult(decision.snapshot.response_data);
    }
    return null;
  }

  /** 保存幂等记录（AI-08 / AI-10）。 */
  private async saveIdempotency(
    command: InvokeAgentCommand,
    body: Record<string, unknown>,
    result: InvokeAgentResult,
    ctx: RequestContext,
    now: Date,
  ): Promise<void> {
    const key = command.idempotency_key;
    if (key === undefined || key.length === 0) {
      return;
    }
    await this.idempotency.save(ctx, {
      idempotency_key: key,
      request_hash: computeRequestHash(body),
      response_status: 200,
      // **只存业务结果**：`route_overhead_ms` 是**本次请求**的测量值，
      // 存进快照就会在重放时把**首次**的测量值当成这次的报出去——
      // 而重放根本没有发生转发（C-152 / OI-11）。
      response_data: persistableResult(result),
      expires_at: idempotencyExpiresAt(now),
    });
  }

  /** D1 项目级 QPS。 */
  private async assertProjectRate(ctx: RequestContext, now: Date): Promise<void> {
    const scope = projectScope(ctx, "qps");
    const counted = await this.counters.countInWindow(scope, this.options.rateWindowSeconds, now);
    const decision = evaluateRateLimitCounted({
      scope,
      limit: this.options.projectQps,
      counted,
      now,
      window_seconds: this.options.rateWindowSeconds,
    });
    if (!decision.allowed && decision.error !== undefined) {
      throw decision.error;
    }
  }

  /** D2 智能体级 QPS（RQ-04：智能体自述速率只能收紧）。 */
  private async assertAgentRate(
    ctx: RequestContext,
    agentId: string,
    manifestQps: number,
    now: Date,
  ): Promise<void> {
    const scope = agentScope(ctx, agentId, "qps");
    const limit = effectiveAgentQps(this.options.agentQps, manifestQps);
    const counted = await this.counters.countInWindow(scope, this.options.rateWindowSeconds, now);
    const decision = evaluateRateLimitCounted({
      scope,
      limit,
      counted,
      now,
      window_seconds: this.options.rateWindowSeconds,
    });
    if (!decision.allowed && decision.error !== undefined) {
      throw decision.error;
    }
  }

  /** D4 项目级在途异步任务数（40007）。 */
  private async assertInflightTasks(ctx: RequestContext, now: Date): Promise<void> {
    const scope = projectScope(ctx, "inflight_tasks");
    const used = await this.counters.readGauge(scope);
    const decision = evaluateQuota({
      scope,
      limit: this.options.maxInflightTasks,
      used,
      window: "in_flight",
      reset_at: now,
      now,
    });
    if (!decision.allowed && decision.error !== undefined) {
      throw decision.error;
    }
  }

  /** 智能体自身并发上限（30006）。 */
  private async assertAgentConcurrency(
    ctx: RequestContext,
    agentId: string,
    maxConcurrency: number,
  ): Promise<void> {
    const scope = agentScope(ctx, agentId, "inflight");
    const inflight = await this.counters.readGauge(scope);
    const decision = evaluateAgentConcurrency({
      agent_id: agentId,
      max_concurrency: maxConcurrency,
      inflight,
    });
    if (!decision.allowed && decision.error !== undefined) {
      throw decision.error;
    }
  }
}

/** 归一化 `options`：剔除 `idempotency_key`（它就是键本身），丢掉未设置的字段。 */
function normalizeOptions(options: InvokeAgentCommand["options"]): Record<string, unknown> {
  if (options === undefined) {
    return {};
  }
  const normalized: Record<string, unknown> = {};
  if (options.stream !== undefined) {
    normalized["stream"] = options.stream;
  }
  if (options.async !== undefined) {
    normalized["async"] = options.async;
  }
  if (options.timeout_ms !== undefined) {
    normalized["timeout_ms"] = options.timeout_ms;
  }
  return normalized;
}

/**
 * 幂等快照里**只存业务结果**。
 *
 * 同步结果里的 `route_overhead_ms` 是**本次请求**的路由开销测量值，
 * 它**不是**业务结果——存进快照再重放出来，等于报了一个**没有发生**的测量。
 */
function persistableResult(result: InvokeAgentResult): Record<string, unknown> {
  if (result.kind === "async") {
    return {
      kind: result.kind,
      task_id: result.task_id,
      status: result.status,
      poll_url: result.poll_url,
    };
  }
  return { kind: result.kind, data: result.data };
}

/** 幂等重放：把首次结果还原成用例结果。 */
function replayResult(data: Record<string, unknown> | null): InvokeAgentResult {
  if (data !== null && data["kind"] === "async") {
    return {
      kind: "async",
      task_id: String(data["task_id"]),
      status: "pending",
      poll_url: String(data["poll_url"]),
    };
  }
  const payload = data !== null ? data["data"] : null;
  return {
    kind: "sync",
    data:
      payload !== null && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : null,
  };
}
