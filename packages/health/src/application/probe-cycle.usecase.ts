/**
 * 探测周期用例（平台 → 智能体方向的**主动**探测）。
 *
 * **契约依据**：`docs/contracts/health-heartbeat.md` §2.4（`probe` 来源：
 * 平台内部周期任务，**无对外公开接口**）、§5.1（I-8：期望态下线后**停止探测**）、
 * §5.2（探测连续失败 ≥ 5 次 → `unhealthy`）、§6（探测参数）、
 * `docs/domain/state-machines.md` §4.1（证据模型）§4.3（裁决规则 4）、
 * `docs/conflict-ledger.md` 的 **C-08**（三条路径只写证据）/
 * **C-84 / I-22**（人工下线标记）/ **C-88 / I-23**（探测不能认证实例）。
 *
 * ## 它是"第三条路径"，但权限最低
 *
 * 心跳与状态上报是**智能体自报**（能表达业务语义），探测是**平台视角**
 * （只能证明"端点可达"）。因此：
 *
 *   - 探测**只写证据**，**不改**观测态——裁决永远由 Health Evaluator 独家完成（C-08）；
 *   - 探测**不能**把实例拉回 `healthy`，也不能把 `unknown` 变成 `healthy`
 *     （I-23 / C-88）：它的唯一作用是"心跳说健康、业务却不通"时把结论拉低（规则 4）；
 *   - 探测**不能**认证一个从未心跳过的实例（规则 0 优先）。
 *
 * ## 探测周期 = `min(heartbeat_interval_sec, 60)` 秒
 *
 * 规则来自契约 §6，取值来自 Manifest（`health.heartbeat_interval_sec`，10~300 秒）。
 * 封顶 60 秒是为了让"业务卡死但进程还活着"的故障在**一分钟内**暴露——
 * 心跳周期可以到 300 秒，但探测周期不该跟着心跳走（探测是兜底，兜底必须更快）。
 *
 * ## 故障隔离
 *
 * 三层隔离，从外到内：
 *
 *   ① **枚举租户失败** → 整轮抛（数据库层面的问题，吞掉只会让 worker 静默不干活）；
 *   ② **某租户列目标失败** → 记入 `failures`，其余租户照常；
 *   ③ **单个目标探测 / 写证据失败** → 记入 `failures`，该租户其余目标照常。
 *
 * 探测失败本身**不是**故障：探测失败是一条**业务事实**，要写成证据
 * （`consecutive_fail` 累加），只有"写不进去"才是故障。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { HealthEvidenceRepository } from "./health-evidence.repository";
import type { HealthProber, ProbeResult } from "./health-prober";
import type { ProbeTargetRecord, ProbeTargetRepository } from "./probe-target.repository";
import type { TenantDirectoryRepository } from "./tenant-directory.repository";
import { internalWorkerContext } from "./health-cycle.usecase";
import type { TenantFailure } from "./health-cycle.usecase";

/** 探测超时（毫秒）——契约 §6：**3 秒**。 */
export const PROBE_TIMEOUT_MS = 3_000;

/** 探测周期上限（秒）——契约 §6：`min(heartbeat_interval_sec, 60)`。 */
export const PROBE_INTERVAL_MAX_SEC = 60;

/** 心跳周期缺失时的探测周期兜底（秒）。 */
export const PROBE_DEFAULT_INTERVAL_SEC = 60;

/** 期望态在闭集内、且**对外服务**的部署状态——只有它们值得探测。 */
const PROBED_DEPLOYMENT_STATUSES = ["enabled", "deprecated"] as const;

/** 一轮探测的端口（`RunProbeCycleUseCase` 满足它）。 */
export interface ProbeCyclePort {
  run(now?: Date): Promise<ProbeCycleSummary>;
}

/** 一轮探测的统计。 */
export interface ProbeCycleSummary {
  /** 本轮覆盖的租户数。 */
  readonly tenants: number;
  /** 本轮**到期**需要探测的目标数。 */
  readonly due: number;
  /** 本轮实际探测的目标数。 */
  readonly probed: number;
  /** 探测成功（可达）的目标数。 */
  readonly healthy: number;
  /** 探测失败（不可达）的目标数。 */
  readonly failed: number;
  /** 故障（不算"探测失败"）记录。 */
  readonly failures: readonly TenantFailure[];
}

/** 可调参数。 */
export interface ProbeCycleOptions {
  /** 探测超时（毫秒）；缺省 3 秒（契约 §6）。 */
  readonly timeoutMs?: number;
}

/** 把异常压成一句人类可读的话（不泄漏堆栈与敏感信息）。 */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * 探测周期（秒）。
 *
 * `min(heartbeat_interval_sec, 60)`；心跳周期缺失或非法时用 60 秒兜底。
 */
export function probeIntervalSec(heartbeatIntervalSec: number | null): number {
  if (
    heartbeatIntervalSec === null ||
    !Number.isFinite(heartbeatIntervalSec) ||
    heartbeatIntervalSec <= 0
  ) {
    return PROBE_DEFAULT_INTERVAL_SEC;
  }
  return Math.min(heartbeatIntervalSec, PROBE_INTERVAL_MAX_SEC);
}

/**
 * 该目标**值不值得探**。
 *
 * ① 期望态必须是 `enabled` / `deprecated`：
 *    - `disabled` / `deleted` → 观测态已冻结（I-8），"停止探测与心跳处理"；
 *    - `draft` / `registering` → 还没对外服务，探了也只是自欺欺人；
 *    - 缺失（实例没挂部署）→ 没有期望态，谈不上该不该探；
 * ② 人工下线 → 不该对外服务，探测纯属浪费（且产出的证据没有裁决价值）；
 * ③ 没有探测地址 → 无从探测（Manifest 缺 `runtime.base_url`）。
 */
export function isProbeEligible(target: ProbeTargetRecord): boolean {
  if (target.deployment_status === null) {
    return false;
  }
  if (
    !PROBED_DEPLOYMENT_STATUSES.includes(
      target.deployment_status as (typeof PROBED_DEPLOYMENT_STATUSES)[number],
    )
  ) {
    return false;
  }
  if (target.manually_offlined) {
    return false;
  }
  return target.base_url.length > 0;
}

/** 该目标**到没到期**（距上次探测是否已满一个探测周期）。 */
export function isProbeDue(target: ProbeTargetRecord, now: Date): boolean {
  if (target.last_probe_at === null) {
    return true;
  }
  const periodMs = probeIntervalSec(target.heartbeat_interval_sec) * 1000;
  return now.getTime() - target.last_probe_at.getTime() >= periodMs;
}

/** 一轮探测的编排器。 */
export class RunProbeCycleUseCase implements ProbeCyclePort {
  constructor(
    private readonly tenants: TenantDirectoryRepository,
    private readonly targets: ProbeTargetRepository,
    private readonly prober: HealthProber,
    private readonly evidence: HealthEvidenceRepository,
    private readonly options: ProbeCycleOptions = {},
  ) {}

  /**
   * 跑一轮：跨租户探测到期目标，并把结果写成 `source='probe'` 的证据。
   *
   * @param now 探测时刻（注入时钟，便于测试与回放）；默认取平台当前时间。
   */
  async run(now: Date = new Date()): Promise<ProbeCycleSummary> {
    // 枚举租户失败 = 整轮做不了 → 向上抛（不吞）。
    const tenantIds = await this.tenants.listTenantIds(internalWorkerContext(""));

    let due = 0;
    let probed = 0;
    let healthy = 0;
    let failed = 0;
    const failures: TenantFailure[] = [];

    for (const tenantId of tenantIds) {
      const ctx = internalWorkerContext(tenantId);

      let records: ProbeTargetRecord[];
      try {
        records = await this.targets.listProbeTargets(ctx);
      } catch (error) {
        failures.push({ tenant_id: tenantId, message: describeError(error) });
        continue;
      }

      for (const record of records) {
        if (!isProbeEligible(record) || !isProbeDue(record, now)) {
          continue;
        }
        due += 1;
        probed += 1;

        // 探测失败是**业务事实**，不是故障：写证据、累加连续失败计数。
        const result = await this.probe(ctx, record);
        if (result.healthy) {
          healthy += 1;
        } else {
          failed += 1;
        }

        try {
          await this.evidence.insert(ctx, this.toEvidence(record, result, now));
        } catch (error) {
          // 写不进去才是故障——记下来，继续探测该租户的其余目标。
          failures.push({ tenant_id: tenantId, message: describeError(error) });
        }
      }
    }

    return {
      tenants: tenantIds.length,
      due,
      probed,
      healthy,
      failed,
      failures,
    };
  }

  // ------------------------------------------------------------------ 内部

  /**
   * 探测一个目标。
   *
   * 探测器抛异常也算**探测失败**（不可达）——连接被拒绝与返回 503 是同一件事，
   * 不该让一次网络抖动把整轮探测打断。
   */
  private async probe(ctx: RequestContext, record: ProbeTargetRecord): Promise<ProbeResult> {
    try {
      return await this.prober.probe(ctx, {
        base_url: record.base_url,
        health_path: record.health_path.length > 0 ? record.health_path : "/health",
        timeout_ms: this.options.timeoutMs ?? PROBE_TIMEOUT_MS,
      });
    } catch (error) {
      return {
        healthy: false,
        status: undefined,
        latency_ms: 0,
        detail: describeError(error),
      };
    }
  }

  /**
   * 把探测结果转成一条证据。
   *
   * `detail` 只放**排障需要**的三样东西：失败原因、上游状态码、耗时——
   * **不放**探测地址与任何凭证明文（ES-61 / SC-11 / A-14）。
   */
  private toEvidence(
    record: ProbeTargetRecord,
    result: ProbeResult,
    now: Date,
  ): {
    agent_id: string;
    instance_id: string;
    deployment_id: string | undefined;
    source: "probe";
    observed_status: "healthy" | "unhealthy";
    observed_at: Date;
    consecutive_fail: number;
    detail: Record<string, unknown>;
  } {
    return {
      agent_id: record.agent_id,
      instance_id: record.instance_id,
      deployment_id: record.deployment_id,
      source: "probe",
      observed_status: result.healthy ? "healthy" : "unhealthy",
      observed_at: now,
      consecutive_fail: result.healthy ? 0 : record.consecutive_fail + 1,
      detail: {
        reason: result.detail ?? (result.healthy ? "ok" : "probe_failed"),
        upstream_status: result.status ?? 0,
        elapsed_ms: result.latency_ms,
      },
    };
  }
}
