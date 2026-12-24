/**
 * 清理目标：清理作业要处理哪些表、各自按什么条件过期。
 *
 * 契约依据：
 *   - `docs/security/data-retention-and-masking.md` §2（保留期矩阵 D1 ~ D14）、
 *     §4.2（各表的清理语句形态）、§4.1（通用规则）；
 *   - `docs/conflict-ledger.md`（DM-04 / DM-13 / DM-14）。
 *
 * ## 为什么把"清理什么"做成一张**代码里的表**
 *
 * 清理语句形态有八条，每条都带**不同的谓词**——有的按时间、有的按状态、
 * 有的按"作用域主体还在不在"。这些谓词一旦散落在八个 `if` 分支里，
 * 就会出现"某张表忘了带时间谓词"这种只在数据量涨起来之后才暴露的问题。
 *
 * 所以这里把八张表列成**一张可断言的清单**：
 * 门禁（`tools/contract-check/check_retention.py`）逐条比对
 * 这张清单与文档 §4.2 的表格，**清单与文档漂移即门禁失败**。
 *
 * ## 无独立保留期键的三张表
 *
 * DM-04：D7 ~ D14 没有独立保留期键。D7（健康证据）与 D13 / D14（已吊销凭证）
 * 用的是**文档写明的宽限期**——它们不是"平台配置"，改它们要走文档变更，
 * 因此它们在这里是**具名常量**而不是配置项；D12（配置项孤儿行）没有时间条件，
 * 它的保留条件是"作用域主体已不存在"。
 */

import {
  cutoffFromDays,
  retentionDays,
  type RetentionKey,
  type RetentionPolicy,
} from "./retention-policy";

/** 清理目标的标识（= 表名；两表两名不混用）。 */
export type CleanupTargetId =
  | "call_records"
  | "audit_events"
  | "tasks"
  | "event_outbox"
  | "agent_health_evidence"
  | "agent_config_items"
  | "agent_credentials_inbound"
  | "agent_credentials_outbound";

/** 一个清理目标。 */
export interface CleanupTarget {
  /** 目标标识（= 表名）。 */
  readonly id: CleanupTargetId;
  /** 该目标使用的保留期键；`null` = 无独立键（走宽限期或存在性谓词）。 */
  readonly retention_key: RetentionKey | null;
  /**
   * 无独立保留期键时的宽限期（天）。
   *
   * 只有 `retention_key === null` 且**按时间过期**的目标才有值；
   * 按存在性谓词过期的目标（`agent_config_items`）为 `undefined`。
   */
  readonly grace_days?: number;
  /** 该目标的过期判定方式。 */
  readonly expiry: "time" | "orphan";
}

/**
 * 已吊销凭证的宽限期（天）。
 *
 * D13 / D14：凭证吊销后保留可追溯期，之后物理删除。文档 §4.2 的清理条件
 * 写死的是 `interval '30 days'`，因此这里是一个**具名常量**——
 * 它不是平台配置（没有 `retention.default` 键），改它要走文档变更。
 */
export const REVOKED_CREDENTIAL_GRACE_DAYS = 30;

/**
 * 已下线实例的健康证据宽限期（天）。
 *
 * D7：实例下线后 N 天清理。文档 §4.2 写死的是 `interval '30 days'`。
 */
export const OFFLINE_INSTANCE_GRACE_DAYS = 30;

/**
 * 清理目标清单（八张表，顺序即执行顺序）。
 *
 * 执行顺序按"**先删大表、后删小表**"排列：大表（调用记录、审计事件）放在最前，
 * 因为它们最占空间也最容易撑爆长事务；孤儿配置项放在最后，
 * 因为它依赖前面几轮的删除结果之外的状态。
 */
export const CLEANUP_TARGETS: readonly CleanupTarget[] = [
  { id: "call_records", retention_key: "call_records_days", expiry: "time" },
  { id: "audit_events", retention_key: "audit_events_days", expiry: "time" },
  { id: "tasks", retention_key: "tasks_days", expiry: "time" },
  { id: "event_outbox", retention_key: "events_days", expiry: "time" },
  {
    id: "agent_health_evidence",
    retention_key: null,
    grace_days: OFFLINE_INSTANCE_GRACE_DAYS,
    expiry: "time",
  },
  { id: "agent_config_items", retention_key: null, expiry: "orphan" },
  {
    id: "agent_credentials_inbound",
    retention_key: null,
    grace_days: REVOKED_CREDENTIAL_GRACE_DAYS,
    expiry: "time",
  },
  {
    id: "agent_credentials_outbound",
    retention_key: null,
    grace_days: REVOKED_CREDENTIAL_GRACE_DAYS,
    expiry: "time",
  },
];

/** 按标识取清理目标。 */
export function findCleanupTarget(id: CleanupTargetId): CleanupTarget {
  const target = CLEANUP_TARGETS.find((item) => item.id === id);
  if (target === undefined) {
    throw new Error(`未知的清理目标：${String(id)}`);
  }
  return target;
}

/**
 * 算出某个目标在当前时刻的**过期截止线**。
 *
 * @throws Error 目标按存在性谓词过期（没有时间截止线）。
 */
export function resolveCutoff(target: CleanupTarget, policy: RetentionPolicy, now: Date): Date {
  if (target.expiry === "orphan") {
    throw new Error(`清理目标 ${target.id} 按存在性谓词过期，没有时间截止线`);
  }
  const days =
    target.retention_key === null
      ? (target.grace_days ?? 0)
      : retentionDays(policy, target.retention_key);
  return cutoffFromDays(days, now);
}
