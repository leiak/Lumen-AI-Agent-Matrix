/**
 * 告警两表的**共享 SQL 片段常量**。
 *
 * **契约依据**：
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 14 第 49 条：**"同一张表的两套实现必须共用同一套 SQL 片段常量，
 *     否则两边会漂移"**。
 *   - 工程规范 ES-54（禁止 `SELECT *`）、ES-56（每条 SQL 都要带 `tenant_id`）。
 *
 * ## 为什么常量住在**包里**而不是各自的应用里
 *
 * `apps/api`（规则 CRUD、实例列表、ack）与 `apps/worker-alert`（评估循环）
 * 都要读写 `alert_rules` 与 `alerts`。两边各写一份列清单，迟早会漂移——
 * 而漂移的表现是**某一边少读一列**，于是去抖计数在引擎侧永远是 `0`
 * （或者 API 侧读到了 `NULL`）。这类 bug **不会报错**，只会让告警永远不触发。
 *
 * 所以列清单**只有一份**，两边都从这里取。
 */

/** `alert_rules` 的显式列清单（ES-54：禁止 `SELECT *`）。 */
export const ALERT_RULE_COLUMNS = `id, tenant_id, project_id, name, target_type, target_id, metric,
                             operator, threshold, window_sec, severity, channels, expr, enabled,
                             strike_count, recovery_count, created_by, created_at, updated_at`;

/** `alerts` 的显式列清单（ES-54：禁止 `SELECT *`）。 */
export const ALERT_COLUMNS = `id, tenant_id, project_id, rule_id, target_type, target_id, severity,
                        status, message, metric_value, started_at, resolved_at, ack_by, ack_at,
                        notify_state, created_at`;

/**
 * `alerts` 的**插入**列清单（与占位符**逐字**一一对应，CT-66）。
 *
 * 单独列出来是因为插入语句的列数必须**恰好**等于占位符数——
 * 少一个就插不进去，多一个就报错，而报错信息离原因很远。
 */
export const ALERT_INSERT_COLUMNS = `id, tenant_id, project_id, rule_id, target_type, target_id,
                             severity, status, message, metric_value, started_at, resolved_at,
                             ack_by, ack_at, notify_state`;

/** `audit_events` 的显式列清单。 */
export const AUDIT_EVENT_COLUMNS = `id, tenant_id, project_id, actor_id, actor_type, action,
                             resource_type, resource_id, trace_id, ip, user_agent, detail`;

/** `event_outbox` 的显式列清单。 */
export const EVENT_OUTBOX_COLUMNS = `id, tenant_id, project_id, event_type, aggregate_type,
                             aggregate_id, payload, dedupe_key, status, attempts, next_retry_at`;

/**
 * 告警事件的 `dedupe_key` 分隔符。
 *
 * ADR-0010 决策 3 第 8 条要求 `dedupe_key` 由
 * `event_type` + `aggregate_type` + `aggregate_id` + 业务侧单调标识
 * **四段**用**固定分隔符**连接。告警类事件的单调标识是
 * "告警实例 ID `alt_…` + **目标状态**"（同 ADR 第 10 条）。
 */
export const ALERT_EVENT_DEDUPE_SEPARATOR = ":";
