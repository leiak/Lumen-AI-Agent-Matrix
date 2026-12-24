/**
 * 保留期策略：把 `platform_settings.retention.default` 的 JSON 变成**可用的天数**。
 *
 * 契约依据：
 *   - `docs/security/data-retention-and-masking.md` §1（保留期来源）、
 *     §2（保留期矩阵 D1 ~ D14）、§6（自检清单）；
 *   - `docs/adr/0011-observability-stack-otel-prometheus-loki.md` §6（种子值）；
 *   - `docs/conflict-ledger.md`（DM-01 / DM-04 / DM-06）。
 *
 * ## 为什么保留期**不能**硬编码
 *
 * DM-01：保留期存在 `platform_settings` 表里，清理作业**读表**执行。
 * 把天数写进代码，等于给"配置表里的值"和"代码里的值"造了两个真源——
 * 管理员改了表里的 30 天，代码还按 30 天删，数据就永远删不掉；
 * 反过来代码改了而表没改，保留期就在两个数之间漂移。
 *
 * 所以本模块**只负责解析**，不负责"默认成多少"。解析失败必须**抛错**，
 * 而不是"退回默认值继续跑"——静默退回默认值等于又一次把天数写死在代码里，
 * 只是换了个地方。
 *
 * ## 六项的来源与去向
 *
 * | 键                | 数据类型 | 清理作业管不管                     |
 * | ----------------- | -------- | ---------------------------------- |
 * | `call_records_days` | 调用记录   | 管（`call_records`）              |
 * | `audit_events_days` | 审计事件   | 管（`audit_events`）              |
 * | `tasks_days`        | 异步任务   | 管（`tasks`）                     |
 * | `events_days`       | 事件发件箱 | 管（`event_outbox`）              |
 * | `logs_days`         | 日志       | **不管**（Loki，不在平台库，DM-06） |
 * | `traces_days`       | 链路       | **不管**（Trace 后端，同上）        |
 *
 * 后两项由各自后端的保留策略执行（DM-06），平台**不提供写接口**，
 * 清理作业**不**操作这两个后端。
 */

/** 保留期键的**全集**（D1 ~ D6，六项）。顺序与文档 §1 的 JSON 一致。 */
export const RETENTION_KEYS = [
  "call_records_days",
  "audit_events_days",
  "tasks_days",
  "events_days",
  "logs_days",
  "traces_days",
] as const;

/** 保留期键名。 */
export type RetentionKey = (typeof RETENTION_KEYS)[number];

/** 保留期策略（六项天数）。 */
export interface RetentionPolicy {
  readonly call_records_days: number;
  readonly audit_events_days: number;
  readonly tasks_days: number;
  readonly events_days: number;
  readonly logs_days: number;
  readonly traces_days: number;
}

/**
 * 由**后端保留策略**承担的键：日志与链路。
 *
 * 它们不在平台库里（DM-06），清理作业**不**碰这两个后端。
 * 把它们列出来，是为了让人一眼看出"六项里有两项不是清理作业管的"。
 */
export const BACKEND_MANAGED_KEYS = ["logs_days", "traces_days"] as const;

/** 保留期配置不可用时抛出的错误。 */
export class RetentionPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetentionPolicyError";
  }
}

/**
 * 解析 `platform_settings.retention.default` 的值。
 *
 * @throws RetentionPolicyError 值缺项、不是整数、或小于 1 天。
 */
export function parseRetentionPolicy(raw: unknown): RetentionPolicy {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RetentionPolicyError(`retention.default 必须是 JSON 对象，实际是：${describe(raw)}`);
  }

  const source = raw as Record<string, unknown>;
  const values: Record<string, number> = {};
  for (const key of RETENTION_KEYS) {
    const value = source[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw new RetentionPolicyError(
        `retention.default.${key} 必须是 ≥ 1 的整数天，实际是：${describe(value)}`,
      );
    }
    values[key] = value;
  }

  // 逐项显式装配：新增键时 TypeScript 会在这里报错，逼着人补上真源。
  return {
    call_records_days: values["call_records_days"] as number,
    audit_events_days: values["audit_events_days"] as number,
    tasks_days: values["tasks_days"] as number,
    events_days: values["events_days"] as number,
    logs_days: values["logs_days"] as number,
    traces_days: values["traces_days"] as number,
  };
}

/**
 * 某键对应的天数。
 *
 * @throws RetentionPolicyError 键不在六项之内。
 */
export function retentionDays(policy: RetentionPolicy, key: RetentionKey): number {
  const value = policy[key];
  if (typeof value !== "number") {
    throw new RetentionPolicyError(`未知的保留期键：${String(key)}`);
  }
  return value;
}

/**
 * 把"保留 N 天"翻译成一个**截止时刻**。
 *
 * 保留期判定用的是"数据比截止时刻更老"，而不是"数据比现在更老 N 天"——
 * 两者在跨批次执行时不等价：一次清理跑十分钟，用 `now()` 现算会让
 * 同一批数据在两批里得到不同的截止时刻。
 *
 * @param days 保留天数（≥ 1）。
 * @param now 基准时刻（注入，便于测试）。
 */
export function cutoffFromDays(days: number, now: Date): Date {
  if (!Number.isInteger(days) || days < 1) {
    throw new RetentionPolicyError(`保留期天数必须是 ≥ 1 的整数，实际是：${String(days)}`);
  }
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/** 把一个值描述成人类可读的一小段（用于错误信息）。 */
function describe(value: unknown): string {
  if (value === undefined) {
    return "缺失";
  }
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return Object.prototype.toString.call(value);
}
