/**
 * 异步任务的**执行器**：受理后的任务在这里被真正跑完。
 *
 * 契约依据：
 *   - `docs/contracts/stream-async.md` §7（24 小时上限）、§8（结果 > 256KB 外置）、
 *     §9.1（任务状态表）；
 *   - `docs/domain/state-machines.md` §8（I-14 ~ I-17）与裁决 C-105
 *     （`pending → timeout` 允许）；
 *   - `docs/security/rate-quota.md` RQ-19（D4 的占用在受理时、释放在进入终态时）；
 *   - `docs/conflict-ledger.md` C-56（结果外置）、C-108（`tasks` 表补列）、
 *     C-109（执行目标锁定受理时的部署）。
 *
 * 本文件属于 `application` 层：**不含** SQL、不含 NestJS 装饰器、
 * 不含 HTTP 客户端（工程规范 ES-10 / ES-11 / ES-12）。
 *
 * ## 三条不变量
 *
 *   ① **终态不可转出**：状态迁移用乐观锁（`transition` 带 `from` 集合），
 *      取消与自然完成互相抢写时只有一方成功。
 *   ② **额度只释放一次**：D4 的水位在任务进入终态时释放。谁把任务写进终态
 *      谁释放——乐观锁保证只有一方成功，所以不会重复释放。
 *   ③ **执行目标不漂移**：执行时用任务里记下的 `deployment_id` 重新解析路由，
 *      **不重新灰度**（C-109）。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { shouldExternalizeResult } from "../../domain/runtime/result-externality";
import {
  evaluateTaskExpiry,
  isTerminalStatus,
  type TaskStatus,
} from "../../domain/runtime/task-lifecycle";
import type { AgentInvocationService } from "./agent-invocation.service";
import type { InvocationCounter } from "./invocation.repository";
import type { TaskExecutionOutcome, TaskExecutor } from "./task-executor";
import type { TaskRecord, TaskRepository, TaskResultStore } from "./task.repository";

export type { TaskExecutionOutcome };

/** 可调参数。 */
export interface TaskExecutionOptions {
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
}

export class TaskExecutionService implements TaskExecutor {
  constructor(
    private readonly invocation: AgentInvocationService,
    private readonly tasks: TaskRepository,
    private readonly counters: InvocationCounter,
    private readonly results: TaskResultStore,
    private readonly options: TaskExecutionOptions = {},
  ) {}

  /**
   * 执行一个任务。
   *
   * @throws PlatformError `30012`（任务不存在）。
   */
  async execute(ctx: RequestContext, taskId: string): Promise<TaskExecutionOutcome> {
    const now = this.options.now?.() ?? new Date();

    const task = await this.tasks.findById(ctx, taskId);
    if (task === null) {
      throw new PlatformError(ERROR_CODES.TASK_NOT_FOUND, "任务不存在", { task_id: taskId });
    }

    // ① 终态任务不再执行（幂等：worker 可能重复投递）。
    if (isTerminalStatus(task.status)) {
      return { status: task.status, executed: false, call_id: task.call_id };
    }

    // ② 24 小时上限（C-105：`pending` 也可转 `timeout`）。
    const expiry = evaluateTaskExpiry({
      created_at: new Date(task.created_at),
      status: task.status,
      now,
    });
    if (expiry.expired) {
      await this.finish(ctx, task, {
        status: "timeout",
        error_code: ERROR_CODES.TASK_TIMEOUT,
        error_message: "任务超过 24 小时生命周期上限",
        now,
      });
      return { status: "timeout", executed: false, call_id: task.call_id };
    }

    // ③ 抢占执行权：`pending → running`（乐观锁）。
    const started = await this.tasks.transition(ctx, taskId, ["pending"], {
      status: "running",
      updated_at: now.toISOString(),
    });
    if (!started) {
      // 别的 worker 已经抢到了（或者任务刚被取消）——不重复执行。
      const current = await this.tasks.findById(ctx, taskId);
      return {
        status: current?.status ?? task.status,
        executed: false,
        call_id: current?.call_id,
      };
    }

    // ④ 按受理时选中的部署执行（**不重新灰度**，C-109）。
    try {
      const resolved = await this.invocation.resolveDeployment(
        ctx,
        task.deployment_id,
        task.capability,
        { timeout_ms: readTimeoutMs(task) },
      );

      const outcome = await this.invocation.execute(ctx, resolved, {
        capability: task.capability,
        input: readInput(task),
        timeout_ms: readTimeoutMs(task),
        call_kind: "async",
        // 取消关联键 = task_id：任务取消时按它中止在途请求（C-42）。
        cancel_key: task.task_id,
      });

      const payload = outcome.data ?? {};
      const result = shouldExternalizeResult(payload)
        ? await this.results.put(ctx, {
            project_id: task.project_id,
            task_id: task.task_id,
            payload,
          })
        : payload;

      await this.finish(ctx, task, {
        status: "succeeded",
        progress: 100,
        result,
        call_id: outcome.call_id,
        now,
      });

      return { status: "succeeded", executed: true, call_id: outcome.call_id };
    } catch (error) {
      const platformError = toPlatformError(error);
      await this.finish(ctx, task, {
        status: "failed",
        error_code: platformError.code,
        error_message: platformError.message,
        now,
      });
      return {
        status: "failed",
        executed: true,
        call_id: undefined,
      };
    }
  }

  /**
   * 写入终态并释放 D4 额度。
   *
   * 只有**迁移成功**才释放额度——迁移失败说明别人已经抢先把它写进终态了，
   * 额度由那一方释放。
   */
  private async finish(
    ctx: RequestContext,
    task: TaskRecord,
    patch: {
      readonly status: TaskStatus;
      readonly progress?: number;
      readonly result?: Record<string, unknown> | null;
      readonly error_code?: number;
      readonly error_message?: string;
      readonly call_id?: string;
      readonly now: Date;
    },
  ): Promise<void> {
    const moved = await this.tasks.transition(ctx, task.task_id, ["pending", "running"], {
      status: patch.status,
      progress: patch.progress ?? task.progress,
      result: patch.result,
      error_code: patch.error_code,
      error_message: patch.error_message,
      call_id: patch.call_id,
      updated_at: patch.now.toISOString(),
      finished_at: patch.now.toISOString(),
    });

    if (!moved) {
      return;
    }

    // RQ-19：进入终态 → 释放 D4 的在途额度。
    await this.counters.decrementGauge(
      `tenant:${ctx.tenant_id}:project:${task.project_id}:inflight_tasks`,
    );
  }
}

/** 从受理载荷里读出 `input`。 */
function readInput(task: TaskRecord): Record<string, unknown> {
  const raw = task.request_payload["input"];
  return raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/** 从受理载荷里读出 `options.timeout_ms`（受理时的调用方声明）。 */
function readTimeoutMs(task: TaskRecord): number | undefined {
  const options = task.request_payload["options"];
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    return undefined;
  }
  const raw = (options as Record<string, unknown>)["timeout_ms"];
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

/** 把任意异常翻译成平台错误。 */
function toPlatformError(error: unknown): PlatformError {
  if (error instanceof PlatformError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new PlatformError(ERROR_CODES.INTERNAL_ERROR, "任务执行失败", { reason: message });
}
