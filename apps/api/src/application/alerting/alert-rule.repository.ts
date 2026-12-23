/**
 * 告警规则（`alert_rules`）的**持久化端口**（Port）。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `alert_rules` 表（列集与 CHECK 约束）；
 *   - `docs/platform/alert-rules.md` §2（字段规范）、R-01（`alr_` 前缀）、
 *     R-02（规则与实例不共享字段）、R-07 / R-08（`expr` 平台预置并展开窗口）、
 *     R-13（实例是规则值的快照）。
 *
 * ## 强制约束（与其它仓储一致）
 *
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 租户边界只来自 `ctx`——`AlertRuleEntry.tenant_id` 是**回显**，
 *      不是可写入的输入（C-10）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AlertMetric,
  AlertOperator,
  AlertSeverity,
  AlertTargetType,
} from "../../domain/alerting/alert-metric";

/** 一条告警规则。 */
export interface AlertRuleEntry {
  /** `alr_` + 26 位 ULID（R-01）。 */
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly name: string;
  readonly target_type: AlertTargetType;
  /** `target_type='project'` 时为 `undefined`（R-04）。 */
  readonly target_id: string | undefined;
  readonly metric: AlertMetric;
  readonly operator: AlertOperator;
  readonly threshold: number;
  readonly window_sec: number;
  readonly severity: AlertSeverity;
  /** 通知渠道标识数组（R-32）。 */
  readonly channels: readonly string[];
  /** 平台预置的 PromQL 语义（已展开窗口，R-07 / R-08）。 */
  readonly expr: string | undefined;
  readonly enabled: boolean;
  /** 创建者（OIDC `sub` / `system`）。 */
  readonly created_by: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 规则列表的分页结果。 */
export interface AlertRulePage {
  readonly items: readonly AlertRuleEntry[];
  readonly total: number;
}

/** 告警规则的持久化端口。 */
export interface AlertRuleRepository {
  /**
   * 列出规则（分页）。
   *
   * 租户与项目边界都在 SQL 里收口：`tenant_id` 取自 `ctx`，
   * `project_id` 取自 `ctx.project_id`——调用方不能自己传项目 id。
   */
  list(ctx: RequestContext, page: number, pageSize: number): Promise<AlertRulePage>;

  /** 按 id 查一条规则；本租户视野里查不到返回 `null`。 */
  find(ctx: RequestContext, ruleId: string): Promise<AlertRuleEntry | null>;

  /** 写入一条规则。 */
  insert(ctx: RequestContext, entry: AlertRuleEntry): Promise<void>;

  /**
   * 覆盖式更新一条规则（`UPDATE … RETURNING`）。
   *
   * 规则**不存在**（或不在本租户视野里）时返回 `null`——
   * 用例层据此回 `10004`，而不是"更新了 0 行却当成成功"。
   */
  update(
    ctx: RequestContext,
    ruleId: string,
    entry: AlertRuleEntry,
  ): Promise<AlertRuleEntry | null>;

  /**
   * 删除一条规则。
   *
   * 规则删除 → 告警实例**级联删除**（DDL 的 `ON DELETE CASCADE`）。
   *
   * @returns 被删除的规则 id；规则不存在时返回 `null`。
   */
  delete(ctx: RequestContext, ruleId: string): Promise<string | null>;

  /**
   * 统计某条规则下的告警实例数。
   *
   * 只为审计的 `cascade` 字段服务（audit-events §6：删除类动作要写
   * "被级联影响的对象计数"）——级联删除是数据库行为，应用层必须**先数**才能写准。
   */
  countAlerts(ctx: RequestContext, ruleId: string): Promise<number>;
}

/**
 * 告警目标的**存在性**校验端口。
 *
 * R-04 要求 `target_id` "必须非空且存在"：库里没有这个 id，规则就永远不触发。
 * 存在性只能查库判定，所以它是应用层的一个端口，而不是领域层的纯函数。
 */
export interface AlertTargetResolver {
  /**
   * 判断监控目标是否存在。
   *
   * 判定范围是**租户 + 项目**：
   *   - `agent`：该智能体在本项目下有部署；
   *   - `deployment`：该部署属于本租户（部署自带 `project_id`）。
   */
  exists(ctx: RequestContext, targetType: AlertTargetType, targetId: string): Promise<boolean>;
}
