/**
 * 异步任务的**轮询器**：把 `pending` 的任务跑完。
 *
 * 契约依据：
 *   - `docs/engineering/deployment-topology.md` §1（本地**只有** `worker-outbox`
 *     与 `worker-health` 两个独立服务；`worker-task` 在本地没有独立服务，
 *     异步任务由 **api 进程内**的轮询器执行；生产把它拆成独立 Deployment，
 *     api 侧用 `PLATFORM_TASK_POLLER_ENABLED=false` 关掉）；
 *   - `docs/contracts/stream-async.md` §7（任务 24 小时上限由轮询器兜底：
 *     轮询器每次取任务时都会重新判定是否过期）；
 *   - `docs/domain/tenancy-isolation.md` §3（跨租户的唯一合法姿势：
 *     先读**租户名录**，再逐租户建立上下文）；
 *   - `docs/conflict-ledger.md` C-109（执行目标锁定受理时的部署）。
 *
 * 本文件属于 `application` 层：**不含** SQL、不含 NestJS 装饰器、
 * 不含定时器（工程规范 ES-10 / ES-11 / ES-12）。
 *
 * ## 跨租户的正确姿势
 *
 * `tasks` 表按 `tenant_id` 隔离（ES-56），一条不带 `tenant_id` 的
 * `SELECT` 在 RLS 下只会返回空集。因此轮询器**不**写跨租户查询，
 * 而是：
 *
 *   ① 用 `internal` 主体读**租户名录**（`tenants` 表不在 RLS 列表内）；
 *   ② 对每个租户**单独**建立带 `app.tenant_id` 的上下文；
 *   ③ 在该上下文里取 `pending` 任务并执行。
 *
 * 每一处碰任务表的 SQL 都带着正确的 `tenant_id`——跨租户的是**编排**，
 * 不是**数据访问**。
 *
 * ## 失败隔离
 *
 * 一个租户取任务失败、一个任务执行失败，都**不能**拖垮整轮：
 * 前者换个租户继续，后者换下一个任务继续。只有"租户名录都读不出来"
 * （数据库整个不可用）才让整轮失败——那时没有任何事可做。
 */

import { newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";
import type { TenantDirectoryRepository } from "@agentvisor/health/application";

import type { TaskExecutor } from "./task-executor";
import type { TaskRecord, TaskRepository } from "./task.repository";

/** 轮询器的可调参数。 */
export interface TaskPollerOptions {
  /** 每轮**每个租户**最多取多少条 `pending` 任务。 */
  readonly batchSize: number;
}

/** 一轮轮询的结果。 */
export interface TaskPollerOutcome {
  /** 本轮枚举到的租户数。 */
  readonly tenants: number;
  /** 取到的 `pending` 任务数。 */
  readonly picked: number;
  /** 真正执行完的任务数。 */
  readonly executed: number;
  /** 跳过的任务数（乐观锁未命中：已被别人执行或已取消）。 */
  readonly skipped: number;
  /** 执行失败的任务数。 */
  readonly failed: number;
}

/** 轮询器的身份（写进 `trace_id` / `request_id` 与调用记录）。 */
const POLLER_SUBJECT = "task-poller";

export class TaskPoller {
  constructor(
    private readonly directory: TenantDirectoryRepository,
    private readonly tasks: TaskRepository,
    private readonly executor: TaskExecutor,
    private readonly options: TaskPollerOptions,
  ) {}

  /**
   * 跑一轮。
   *
   * @throws PlatformError 租户名录读不出来（数据库不可用）——整轮失败。
   */
  async pollOnce(): Promise<TaskPollerOutcome> {
    const traceId = newId("trace");
    const requestId = newId("request");

    // ① 租户名录（跨租户读，只允许 internal 主体）。
    const tenantIds = await this.directory.listTenantIds(internalContext("", traceId, requestId));

    let picked = 0;
    let executed = 0;
    let skipped = 0;
    let failed = 0;

    // ② 逐租户处理。
    for (const tenantId of tenantIds) {
      const tenantCtx = internalContext(tenantId, traceId, requestId);

      let pending: TaskRecord[];
      try {
        pending = await this.tasks.listPending(tenantCtx, { limit: this.options.batchSize });
      } catch {
        // 一个租户读不出来（连接池打满、该租户数据异常）不影响其它租户。
        continue;
      }

      for (const task of pending) {
        picked += 1;
        // ③ 执行时带上**任务自己的**项目——调用记录、限流键都要用项目维度。
        const taskCtx: RequestContext = {
          ...tenantCtx,
          project_id: task.project_id,
        };
        try {
          const outcome = await this.executor.execute(taskCtx, task.task_id);
          if (outcome.executed) {
            executed += 1;
          } else {
            skipped += 1;
          }
        } catch {
          failed += 1;
        }
      }
    }

    return { tenants: tenantIds.length, picked, executed, skipped, failed };
  }
}

/** 轮询器用的内部上下文。 */
function internalContext(tenantId: string, traceId: string, requestId: string): RequestContext {
  return {
    tenant_id: tenantId,
    project_id: "",
    subject: POLLER_SUBJECT,
    principal_type: "internal",
    roles: [],
    trace_id: traceId,
    request_id: requestId,
  };
}
