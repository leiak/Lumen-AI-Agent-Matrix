/**
 * 健康裁决**一轮**的编排用例（worker 的 10 秒周期跑一次）。
 *
 * **契约依据**：`docs/contracts/health-heartbeat.md` §3（Health Evaluator）、
 * §8.1 / §8.2 / §8.3（观测态与派生态）、`docs/domain/state-machines.md` §5、
 * `docs/conflict-ledger.md` 的 **C-08**（单一裁决器）/ **C-91**。
 *
 * ## 一轮里发生了什么
 *
 * ```text
 *   枚举租户 → 逐租户：裁决观测态 → 刷新派生态 runtime_status
 * ```
 *
 * 顺序**不能反**：派生态是由观测态派生的，先刷新派生态会用到**上一轮**的观测态。
 *
 * ## 为什么"一个租户失败不影响其他租户"
 *
 * 裁决器是后台进程，它的一轮失败**不该**让其他租户的观测态停止更新——
 * 否则一个租户的脏数据会拖垮整个平台的观测态。
 * 所以失败被**记进汇总**（`failures`），由 worker 记日志与告警，而不是中断整轮。
 *
 * 但**枚举租户失败**不一样：那是数据库/连接层面的问题，整轮都做不了，
 * 异常**向上抛**——吞掉它只会让 worker 静默地什么都不干。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { TenantDirectoryRepository } from "./tenant-directory.repository";

/** 裁决器端口（`HealthEvaluatorUseCase` 满足它）。 */
export interface HealthEvaluatorPort {
  evaluateAll(ctx: RequestContext, now?: Date): Promise<{ evaluated: number; changed: number }>;
}

/** 一轮裁决的端口（`RunHealthCycleUseCase` 满足它）。 */
export interface HealthCyclePort {
  run(now?: Date): Promise<HealthCycleSummary>;
}

/** 派生态刷新器端口（`RefreshRuntimeStatusUseCase` 满足它）。 */
export interface RuntimeStatusRefresherPort {
  refresh(ctx: RequestContext): Promise<{ deployments: number; changed: number }>;
}

/** 单个租户的失败记录。 */
export interface TenantFailure {
  /** 失败的租户。 */
  readonly tenant_id: string;
  /** 失败原因（人类可读，不含敏感信息）。 */
  readonly message: string;
}

/** 一轮裁决的统计。 */
export interface HealthCycleSummary {
  /** 本轮覆盖的租户数。 */
  readonly tenants: number;
  /** 本轮参与裁决的实例数。 */
  readonly evaluated: number;
  /** 本轮**实际改写**了观测态的实例数。 */
  readonly changed: number;
  /** 本轮参与派生的部署数。 */
  readonly deployments: number;
  /** 本轮**实际改写**了派生态缓存值的部署数。 */
  readonly runtime_changed: number;
  /** 失败的租户（其余租户不受影响）。 */
  readonly failures: readonly TenantFailure[];
}

/** worker 的主体标识（审计与日志里用它区分"机器行为"）。 */
export const WORKER_SUBJECT = "worker-health";

/**
 * 造一个 worker 用的请求上下文。
 *
 * `principal_type` 恒为 `internal`——它没有用户、没有角色，
 * 权限靠"它只能被进程内部调用"保证，而不是靠权限点。
 *
 * @param tenantId 目标租户；枚举租户时传空串（跨租户）。
 */
export function internalWorkerContext(tenantId: string): RequestContext {
  return {
    tenant_id: tenantId,
    project_id: "",
    subject: WORKER_SUBJECT,
    principal_type: "internal",
    roles: [],
    trace_id: "tr_worker_health",
    request_id: "req_worker_health",
  };
}

/** 一轮健康裁决的编排器。 */
export class RunHealthCycleUseCase {
  constructor(
    private readonly tenants: TenantDirectoryRepository,
    private readonly evaluator: HealthEvaluatorPort,
    private readonly runtime: RuntimeStatusRefresherPort,
  ) {}

  /**
   * 跑一轮：跨租户裁决观测态，并刷新派生态缓存值。
   *
   * @param now 裁决时刻（注入时钟，便于测试与回放）；默认取平台当前时间。
   */
  async run(now: Date = new Date()): Promise<HealthCycleSummary> {
    // 枚举租户失败 = 整轮做不了 → 向上抛（不吞）。
    const tenantIds = await this.tenants.listTenantIds(internalWorkerContext(""));

    let evaluated = 0;
    let changed = 0;
    let deployments = 0;
    let runtimeChanged = 0;
    const failures: TenantFailure[] = [];

    for (const tenantId of tenantIds) {
      const ctx = internalWorkerContext(tenantId);
      try {
        // 先裁决观测态，再刷新派生态——派生态是由观测态派生的。
        const evaluation = await this.evaluator.evaluateAll(ctx, now);
        const refresh = await this.runtime.refresh(ctx);
        evaluated += evaluation.evaluated;
        changed += evaluation.changed;
        deployments += refresh.deployments;
        runtimeChanged += refresh.changed;
      } catch (error) {
        // 一个租户失败不影响其他租户；失败被记进汇总，由 worker 记日志。
        failures.push({ tenant_id: tenantId, message: describeError(error) });
      }
    }

    return {
      tenants: tenantIds.length,
      evaluated,
      changed,
      deployments,
      runtime_changed: runtimeChanged,
      failures,
    };
  }
}

/** 把异常压成一句人类可读的话（不泄漏堆栈与敏感信息）。 */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
