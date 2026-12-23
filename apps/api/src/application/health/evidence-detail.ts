/**
 * 健康证据的**载荷构造**（心跳 / 状态上报共用）。
 *
 * **契约依据**：`docs/contracts/health-heartbeat.md` §2.3（证据字段口径）、
 * `docs/data/database-ddl.sql` 的 `agent_health_evidence.detail`（JSONB）。
 *
 * ## 为什么 `observed_at` 与 `created_at` 必须分开
 *
 * - `created_at` = **平台侧**落库时间——**新鲜度判定以它为准**；
 * - `observed_at` = **智能体自报**的产生时间——客户端时钟不可信，只作排障参考。
 *
 * 两者混用的后果是：一次时钟漂移就能让平台把"十分钟前的心跳"当成"刚收到的"，
 * 于是永远判不出超时。所以裁决器读的是 `created_at`（见
 * `domain/health/health-evaluator.ts` 的 `isFresh`）。
 */

/**
 * 解析请求体里的时间戳。
 *
 * 缺失或格式非法时返回 `undefined`，由调用方退化为**平台侧时间**——
 * 这里不做格式校验（那是接口层 schema 的职责），但也**不能**把非法值
 * 写进证据表（那会让排障时看到一个 1970 年的自报时间）。
 */
export function parseObservedAt(timestamp: string | undefined): Date | undefined {
  if (timestamp === undefined || timestamp.trim() === "") {
    return undefined;
  }
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  return parsed;
}

/**
 * 构造证据的 `detail`。
 *
 * 空则返回 `undefined`——DDL 里 `detail` 可空，没内容就不要写 `{}`，
 * 否则"没有附加信息"和"附加信息是空对象"在查询里长得一样却语义不同。
 */
export function buildEvidenceDetail(
  reason: string | undefined,
  metrics: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const detail: Record<string, unknown> = {};
  if (reason !== undefined && reason !== "") {
    detail.reason = reason;
  }
  if (metrics !== undefined && Object.keys(metrics).length > 0) {
    detail.metrics = metrics;
  }
  return Object.keys(detail).length > 0 ? detail : undefined;
}
