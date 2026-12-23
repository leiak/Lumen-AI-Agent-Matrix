/**
 * 版本生命周期（领域内核，纯函数）。
 *
 * **契约依据**：`docs/contracts/version-compat.md` §5（弃用窗口）§6（状态机）、
 * `docs/domain/state-machines.md` §版本状态机、`docs/domain/lifecycle-and-drift.md` §4.4。
 *
 * ## 状态机
 *
 * ```text
 *   active ──deprecate──▶ deprecated ──retire──▶ retired
 *     ▲                       │                      │
 *     └────── 回滚（未下线前）─┘                      └── 终态，不可回退
 * ```
 *
 * `retired` 是**终态**：调用被拒绝（`20010 VERSION_RETIRED`），
 * 且版本状态本身不可再迁移（对 `retired` 版本执行废弃 → `20018 VERSION_STATE_INVALID`）。
 *
 * ## 为什么日期判定在领域层
 *
 * `deprecate_after` / `retire_after` 是**日历日**（`YYYY-MM-DD`），按 UTC 判定、
 * **当日结束时刻到期**。这条语义如果散落在用例层和仓储层各写一遍，
 * 迟早会出现"列表说已废弃、详情说仍可用"的分裂——所以它必须是**一个**纯函数。
 *
 * 本文件是纯 TypeScript：不引 NestJS、不引数据库驱动（工程规范 ES-10）。
 */

/** 版本状态机的三个状态。 */
export type VersionStatus = "active" | "deprecated" | "retired";

/** 一次状态迁移的语义名。 */
export type VersionTransition = "deprecate" | "retire";

/** 状态 → 允许迁入的状态。`retired` 为终态，映射为空数组。 */
export const VERSION_TRANSITIONS: Readonly<Record<VersionStatus, readonly VersionStatus[]>> = {
  active: ["deprecated"],
  deprecated: ["retired"],
  retired: [],
};

/** 允许对某个状态执行"废弃"（`active → deprecated`；`deprecated` 上是幂等空操作）。 */
export const DEPRECATABLE_STATES: readonly VersionStatus[] = ["active", "deprecated"];

/** Manifest 里的 `lifecycle` 字段（两个日期都可缺省）。 */
export interface LifecycleDates {
  readonly deprecate_after: string | undefined;
  readonly retire_after: string | undefined;
}

/** 判定后的生效日期。 */
export interface ResolvedLifecycleDates {
  /** 生效的废弃日期；缺省时**退化为** `retire_after`（只有下线日期时也必须先经过废弃态）。 */
  readonly deprecate_after: string | undefined;
  /** 生效的下线日期。 */
  readonly retire_after: string | undefined;
  /** true = `retire_after ≤ deprecate_after`（配置错误，`retire_after` 已被忽略）。 */
  readonly misconfigured: boolean;
}

/** 生命周期求值的输入。 */
export interface LifecycleSubject {
  /** 当前持久化状态。 */
  readonly status: VersionStatus;
  /** 版本行上的两个日期。 */
  readonly dates: LifecycleDates;
}

/** 生命周期求值的结果。 */
export interface LifecycleEvaluation {
  /** 求值后的状态（已应用本次的自动迁移）。 */
  readonly status: VersionStatus;
  /** 需要落库的迁移（按发生顺序）；无迁移时为空数组。 */
  readonly transitions: readonly VersionTransition[];
  /** 自动迁移被阻塞的原因（LF-09）；无阻塞时为 `undefined`。 */
  readonly blocked: "referenced_by_enabled_deployment" | undefined;
  /** 配置告警（不阻塞迁移，但需要人工处理）。 */
  readonly warnings: readonly string[];
}

/** `YYYY-MM-DD` 的形状。 */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 取 `now` 所在的 UTC 日历日（`YYYY-MM-DD`）。 */
function utcDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * 判断某个日历日是否**已到期**。
 *
 * 语义：**当日结束时刻到期**——`deprecate_after = 2026-06-30` 的版本，
 * 在 2026-06-30 当天仍为 `active`，自 2026-07-01 起才算到期。
 *
 * ISO 日期字符串的字典序与时间序一致，因此可以直接比字符串，
 * 免去时区与本地时间的干扰。
 */
export function isLifecycleDateExpired(date: string, now: Date): boolean {
  return utcDate(now) > date;
}

/**
 * 判定生效日期。
 *
 * **配置错误处理**：`retire_after ≤ deprecate_after` 视为配置错误
 * （version-compat §5），此时**忽略** `retire_after`——版本按 `deprecate_after`
 * 自动转 `deprecated` 并**不自动退役**，同时产出告警。
 *
 * 之所以"忽略"而不是"按 `deprecate_after` 退役"：退役是**硬下线**
 * （调用被拒），用一条配置错误的日期去触发硬下线，风险远大于不退役。
 * 宁可让版本多活一段时间等人处理，也不能让一次笔误切断线上流量。
 */
export function resolveEffectiveDates(dates: LifecycleDates): ResolvedLifecycleDates {
  const deprecateAfter = dates.deprecate_after;
  const retireAfter = dates.retire_after;
  if (deprecateAfter !== undefined && retireAfter !== undefined && retireAfter <= deprecateAfter) {
    return { deprecate_after: deprecateAfter, retire_after: undefined, misconfigured: true };
  }
  return {
    // 只给下线日期时，废弃日期退化为它：状态机要求先废弃再下线，
    // 否则版本会永远停在 active。
    deprecate_after: deprecateAfter ?? retireAfter,
    retire_after: retireAfter,
    misconfigured: false,
  };
}

/**
 * 求值一次生命周期迁移（**不考虑**部署引用）。
 *
 * 自动迁移在**读取路径**上求值（读到的就是生效后的状态），
 * 落库由应用层负责——领域层只回答"该变成什么"。
 *
 * 本函数是**纯**的、不查库，因此调用方可以先算一遍，
 * 只在结果里真的出现 `retire` 迁移时才去查"是否仍被 enabled 部署引用"
 * （见 `applyDeploymentGuard`）——避免每次读版本列表都多打一次库。
 */
export function evaluateVersionLifecycle(
  subject: LifecycleSubject,
  now: Date,
): LifecycleEvaluation {
  const resolved = resolveEffectiveDates(subject.dates);
  const warnings: string[] = [];
  if (resolved.misconfigured) {
    warnings.push(
      "lifecycle.retire_after 早于或等于 lifecycle.deprecate_after（配置错误）：" +
        "retire_after 已被忽略，版本只会自动转 deprecated，不会自动退役。",
    );
  }

  const transitions: VersionTransition[] = [];
  let status = subject.status;

  if (status === "active") {
    const deprecateAfter = resolved.deprecate_after;
    if (deprecateAfter !== undefined && isLifecycleDateExpired(deprecateAfter, now)) {
      status = "deprecated";
      transitions.push("deprecate");
    }
  }

  if (status === "deprecated") {
    const retireAfter = resolved.retire_after;
    if (retireAfter !== undefined && isLifecycleDateExpired(retireAfter, now)) {
      status = "retired";
      transitions.push("retire");
    }
  }

  return { status, transitions, blocked: undefined, warnings };
}

/**
 * 应用 **LF-09** 的部署引用守卫。
 *
 * `retire_after` 到期时若版本仍被 `enabled` 部署引用，
 * **不自动转 `retired`**（否则会切断仍在承载流量的版本），
 * 而是记为 `blocked`，交由人工先停用部署。
 *
 * 拆成两步的原因：只有真的算出 `retire` 迁移时，调用方才需要查库确认引用情况。
 */
export function applyDeploymentGuard(
  evaluation: LifecycleEvaluation,
  referencedByEnabledDeployment: boolean,
): LifecycleEvaluation {
  if (!evaluation.transitions.includes("retire") || !referencedByEnabledDeployment) {
    return evaluation;
  }
  // 去掉 `retire` 后，剩下的迁移终点必然是 `deprecated`
  // （要么本来就已废弃，要么这一步刚废弃）。
  return {
    status: "deprecated",
    transitions: evaluation.transitions.filter((item) => item !== "retire"),
    blocked: "referenced_by_enabled_deployment",
    warnings: evaluation.warnings,
  };
}

/**
 * 判断能否对当前状态执行"废弃"。
 *
 * `deprecated` 上再废弃是**幂等空操作**（状态不变），
 * `retired` 是终态 → 非法迁移（`20018 VERSION_STATE_INVALID`）。
 */
export function canDeprecate(status: VersionStatus): boolean {
  return DEPRECATABLE_STATES.includes(status);
}

/**
 * 从 Manifest 里读出 `lifecycle` 的两个日期。
 *
 * 只接受 `YYYY-MM-DD` 字符串；结构合法性由 Manifest 校验器负责（真源是
 * `agent-manifest.schema.json`），这里只做**防御性取值**——
 * 领域层不应该假设上游已经校验过。
 */
export function parseLifecycleDates(manifest: unknown): LifecycleDates {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { deprecate_after: undefined, retire_after: undefined };
  }
  const lifecycle = (manifest as Record<string, unknown>)["lifecycle"];
  if (lifecycle === null || typeof lifecycle !== "object" || Array.isArray(lifecycle)) {
    return { deprecate_after: undefined, retire_after: undefined };
  }
  const record = lifecycle as Record<string, unknown>;
  const deprecateAfter = record["deprecate_after"];
  const retireAfter = record["retire_after"];
  return {
    deprecate_after:
      typeof deprecateAfter === "string" && ISO_DATE.test(deprecateAfter)
        ? deprecateAfter
        : undefined,
    retire_after:
      typeof retireAfter === "string" && ISO_DATE.test(retireAfter) ? retireAfter : undefined,
  };
}
