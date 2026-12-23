/**
 * Health Evaluator（观测态裁决器，领域内核，纯函数）。
 *
 * **契约依据**：`docs/domain/state-machines.md` §3（观测态取值与不变量）与 §4.3（裁决算法）、
 * §4.4（判定表）、`docs/contracts/health-heartbeat.md` §3.2 / §4 / §5.1 ~ §5.3、
 * `docs/conflict-ledger.md` 的 **C-84 / C-88 / C-89 / C-90**。
 *
 * ## 为什么它住在 `packages/health` 而不是 `apps/api`
 *
 * 裁决器是**后台进程**的工作：本地它与 `api` 同进程（部署拓扑 §1），
 * 生产它是独立的 `agentvisor-worker-health` Deployment。而 `apps/` 之间
 * **禁止互相依赖**（ES-04）——裁决器要同时被 API（读观测态）与 worker（写观测态）使用，
 * 就必须**下沉到包**，否则会出现两份裁决实现，而"两份裁决器"等于"没有裁决器"
 * （C-08 的单裁决器铁律）。
 *
 * ## 它做什么
 *
 * 三条健康路径（`heartbeat` / `probe` / `status_report`）**只写证据**，不改状态；
 * 本函数是**唯一**把证据收敛成观测态的地方（C-08）。它是纯函数：不碰数据库、
 * 不碰时钟源（时间由 `now` 参数注入），因此判定表可以逐条穷举。
 *
 * ## 判定顺序（与 §4.3 伪代码逐条对应）
 *
 * ```text
 *   规则 -2  期望态 disabled/deleted → unknown（I-8 冻结，优先于人工下线）
 *   规则 -1  人工下线标记            → unreachable
 *   规则  0  没有心跳                → unknown
 *   规则  1  心跳超时                → unreachable
 *   规则  2  status_report 更新      → 取上报状态
 *   规则  3  心跳自报非 healthy      → 取心跳状态
 *   规则  4  探测连续失败 ≥ 5        → unhealthy
 *   规则  5  其余                    → healthy
 * ```
 *
 * **顺序变了结论就会变**，四条容易被搞反的次序在这里写死：
 *
 * 1. **规则 -2 最前**：期望态已经 `disabled` / `deleted` 时，观测态**冻结**在 `unknown`
 *    （I-8），既不看人工下线标记，也不看任何证据——"不该再对外服务"的实例
 *    既不在线也不离线。它同时**优先于**人工下线标记（判定表：I-8 冻结优先于人工下线）。
 * 2. **规则 -1 次之**：人工下线是运维的**显式指令**，不是观测结论；
 *    心跳与状态上报**无权**清除它（I-22）。
 * 3. **规则 3 先于规则 4**：心跳自报 `degraded` / `unhealthy` 时**直接采信**，探测不再升级
 *    （C-89）。探测解决的是"心跳说健康、业务却不通"这一**矛盾**，作用面只有
 *    "把 `healthy` 拉低成 `unhealthy`"。
 * 4. **规则 5 在最后**：探测成功**不改变**心跳结论——它更不能把 `unknown` 拉成 `healthy`
 *    （I-23 / C-88）。
 *
 * ## 为什么规则 0 的条件是"没有心跳"而不是"三条证据全无"
 *
 * "从未收到过心跳"与"收到了心跳但超时"是**两件不同的事**：前者是"还不知道"，
 * 后者才是"已确认失联"。若把"有探测证据但没心跳"也算成超时，刚注册的智能体会被
 * 立刻判成离线并触发离线告警（C-88）。心跳同时是规则 2 的比较基准——
 * 没有心跳就没有基准，`status_report` 的新旧也无从比较。
 *
 * 本文件是纯 TypeScript：不引 NestJS、不引数据库驱动（工程规范 ES-10）。
 */

import type { DeploymentStatus } from "./deployment-status";

/** 观测态取值集合（与 DDL `agent_instances.health_status` 的 CHECK 约束逐条对应）。 */
export type HealthStatus = "unknown" | "healthy" | "degraded" | "unhealthy" | "unreachable";

/**
 * 证据自报的观测状态。
 *
 * **不含 `unknown`**：证据是"某个时刻观察到了什么"，"没有任何证据"由裁决器判定，
 * 不是一个合法的自报状态（DDL 的 CHECK 约束同样没有它）。
 */
export type ObservedStatus = "healthy" | "degraded" | "unhealthy" | "unreachable";

/** 证据来源（与 DDL `agent_health_evidence.source` 的 CHECK 约束逐条对应）。 */
export type EvidenceSource = "heartbeat" | "probe" | "status_report" | "invoke";

/** 期望态：裁决器据此判断"该不该冻结"（I-8）与"该不该停探测"。 */
export type ExpectedDeploymentStatus = DeploymentStatus;

/** 观测态的取值集合（用于守卫与闭集断言）。 */
export const HEALTH_STATUSES: readonly HealthStatus[] = [
  "unknown",
  "healthy",
  "degraded",
  "unhealthy",
  "unreachable",
];

/**
 * 探测连续失败阈值：达到该值才把**自报 `healthy`** 的实例拉低成 `unhealthy`。
 *
 * 取值来源是**平台配置**（心跳契约 §6），不写进 Manifest——阈值太小会抖动，
 * 太大则延迟故障暴露（ADR-0005「负面 / 代价」）。
 */
export const PROBE_FAILURE_THRESHOLD = 5;

/** 一条健康证据（对应 `agent_health_evidence` 的一行）。 */
export interface HealthEvidence {
  /** 证据来源。 */
  readonly source: EvidenceSource;
  /** 该证据**声称**的状态（不含 `unknown`）。 */
  readonly observed_status: ObservedStatus;
  /** 平台**收到 / 落库**的时间——新鲜度判定以本字段为准（不是 `observed_at`）。 */
  readonly created_at: Date;
  /** 智能体**自报**的产生时间——客户端时钟不可信，只作排障参考。 */
  readonly observed_at: Date;
  /** 截至该条证据的连续失败计数（探测路径使用，其余路径恒为 0）。 */
  readonly consecutive_fail: number;
}

/** 一次裁决的全部输入。 */
export interface HealthEvaluationInput {
  /** 期望态（`agent_deployments.status`）。 */
  readonly expected_status: ExpectedDeploymentStatus;
  /** 人工下线标记（`agent_instances.manually_offlined`）——**状态位**，不是证据。 */
  readonly manually_offlined: boolean;
  /** 最近一条心跳证据（没有则 `null`）。 */
  readonly latest_heartbeat: HealthEvidence | null;
  /** 最近一条状态上报证据（没有则 `null`）。 */
  readonly latest_status_report: HealthEvidence | null;
  /** 最近一次探测结果（没有则 `null`；其 `consecutive_fail` 即连续失败计数）。 */
  readonly latest_probe: HealthEvidence | null;
  /** 心跳超时窗口（秒）——来自 Manifest 的 `health.offline_timeout_sec`。 */
  readonly offline_timeout_sec: number;
  /** 裁决时刻（注入时钟，便于穷举与测试）。 */
  readonly now: Date;
}

/** 心跳是否仍然新鲜（`now - created_at <= offline_timeout_sec`）。 */
function isFresh(evidence: HealthEvidence, now: Date, offline_timeout_sec: number): boolean {
  const age_sec = (now.getTime() - evidence.created_at.getTime()) / 1000;
  return age_sec <= offline_timeout_sec;
}

/**
 * 裁决一个实例的观测态。
 *
 * 返回值恒在 `HEALTH_STATUSES` 闭集内（I-9 / DDL CHECK）。
 */
export function evaluateHealth(input: HealthEvaluationInput): HealthStatus {
  const {
    expected_status,
    manually_offlined,
    latest_heartbeat,
    latest_status_report,
    latest_probe,
    offline_timeout_sec,
    now,
  } = input;

  // 规则 -2：期望态已 disabled / deleted → unknown（I-8 冻结）。
  // 优先于人工下线标记，也**不看任何证据**："不该再对外服务"的实例既不在线也不离线，
  // 判成 healthy / degraded / unreachable 都是在描述一个平台已经不再关心的状态。
  // 冻结的含义是"观测态不再有意义"，所以期望态重新变回 enabled 时，
  // 观测态会由**下一次**裁决按当时的证据重新推出来。
  if (expected_status === "disabled" || expected_status === "deleted") {
    return "unknown";
  }

  // 规则 -1：人工下线标记 → unreachable，无条件。
  // 它是**运维指令**而非**观测结论**：证据能证明"进程还活着"，却证明不了
  // "运维希望它被路由"（C-84 / I-22）。
  if (manually_offlined) {
    return "unreachable";
  }

  // 规则 0：没有心跳 → unknown。
  // "从来没上线过"与"上线后失联"是两件事；心跳同时是规则 2 的比较基准（C-88）。
  if (latest_heartbeat === null) {
    return "unknown";
  }

  // 规则 1：心跳超时 → unreachable，无条件（探测成功也救不回来，I-5 / I-6）。
  if (!isFresh(latest_heartbeat, now, offline_timeout_sec)) {
    return "unreachable";
  }

  // 规则 2：status_report 优先——只有比心跳更新（或同时刻）才采信，
  // 避免过期自报覆盖更新的心跳。
  if (
    latest_status_report !== null &&
    latest_status_report.created_at.getTime() >= latest_heartbeat.created_at.getTime()
  ) {
    return latest_status_report.observed_status;
  }

  // 规则 3：心跳自报非 healthy 时直接采信——心跳是业务语义的第一手来源，
  // 探测的优先级更低，不再升级（C-89）。
  if (latest_heartbeat.observed_status !== "healthy") {
    return latest_heartbeat.observed_status;
  }

  // 规则 4：探测补强——心跳说健康、业务却不通（进程活着但业务不通，I-7）。
  // 阈值之前探测**不翻转**任何状态（I-23 / C-90）。
  const consecutive_probe_failures = latest_probe?.consecutive_fail ?? 0;
  if (consecutive_probe_failures >= PROBE_FAILURE_THRESHOLD) {
    return "unhealthy";
  }

  // 规则 5：探测成功不改变心跳结论（也不能把 unknown 拉成 healthy，I-23）。
  return "healthy";
}
