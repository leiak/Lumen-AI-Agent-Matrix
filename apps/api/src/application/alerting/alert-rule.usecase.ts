/**
 * 告警规则用例（规则 CRUD）。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` R-01（`alr_` 前缀）、R-03（`created_by` 非空）、
 *     R-04 / R-05（目标耦合与 ID 前缀）、R-06 / R-07（`expr` 平台预置）、
 *     R-08（窗口落库时展开）、R-11（阈值量纲）、R-12（能力名闭集）、R-32（渠道数组）；
 *   - `docs/contracts/openapi.yaml` 的 `listAlertRules` / `createAlertRule` /
 *     `updateAlertRule` / `deleteAlertRule` 与 `AlertRule` / `AlertRuleUpsert`；
 *   - `docs/platform/audit-events.md` §5 / §6（`alert_rule.*` 的动作名与 detail 键集合）。
 *
 * ## 三条贯穿全部用例的规则
 *
 * ① **租户与项目边界来自 `ctx`，不是入参**（C-10）。
 *    命令对象里**没有** `project_id` 字段——调用方无法把规则建到别的项目下。
 *
 * ② **`expr` 由平台算，不由用户给**（R-07）。
 *    输入里**没有** `expr` 字段；用例按 `metric` + `window_sec` 现算。
 *    这样"同名能力在不同租户里语义不一致"这件事在实现层就**不可能**发生。
 *
 * ③ **先校验后落库**（CT-31 的语义层对应物）。
 *    形状校验在接口层，语义校验在领域层，存在性校验在用例层——
 *    三道都在**写库之前**完成。规则一旦落库就是"看起来正常"的东西，
 *    写错了只能靠人去发现。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import {
  ALERT_CHANNELS,
  buildAlertExpr,
  type AlertMetric,
  type AlertOperator,
  type AlertSeverity,
  type AlertTargetType,
} from "../../domain/alerting/alert-metric";
import { validateAlertRuleSemantics } from "../../domain/alerting/alert-rule-policy";
import type {
  AlertRuleEntry,
  AlertRuleRepository,
  AlertTargetResolver,
} from "./alert-rule.repository";

/** 规则的响应视图（openapi `AlertRule`）。 */
export interface AlertRuleView {
  readonly id: string;
  readonly name: string;
  readonly target_type: AlertTargetType;
  readonly target_id?: string;
  readonly metric: AlertMetric;
  readonly operator: AlertOperator;
  readonly threshold: number;
  readonly window_sec: number;
  readonly severity: AlertSeverity;
  readonly channels: readonly string[];
  /** 平台预置的表达式（R-07 / R-08）；用户不可自定义。 */
  readonly expr?: string;
  readonly enabled: boolean;
  readonly created_at: string;
}

/** 规则列表结果（分页元数据与包络的 `PageMeta` 同形）。 */
export interface ListAlertRulesResult {
  readonly items: readonly AlertRuleView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/**
 * 规则的写入输入（openapi `AlertRuleUpsert`）。
 *
 * **没有** `expr` 字段——它由平台预置（R-07），API 层就拒绝用户传入。
 * `channels` / `enabled` 可选：创建时取默认值，更新时保留原值。
 */
export interface AlertRuleInput {
  readonly name: string;
  readonly target_type: AlertTargetType;
  readonly target_id?: string;
  readonly metric: AlertMetric;
  readonly operator: AlertOperator;
  readonly threshold: number;
  readonly window_sec: number;
  readonly severity: AlertSeverity;
  readonly channels?: readonly string[];
  readonly enabled?: boolean;
}

/** 落库记录 → 响应视图。 */
function toView(entry: AlertRuleEntry): AlertRuleView {
  return {
    id: entry.id,
    name: entry.name,
    target_type: entry.target_type,
    target_id: entry.target_id,
    metric: entry.metric,
    operator: entry.operator,
    threshold: entry.threshold,
    window_sec: entry.window_sec,
    severity: entry.severity,
    channels: entry.channels,
    expr: entry.expr,
    enabled: entry.enabled,
    created_at: entry.created_at,
  };
}

/**
 * 规则的**审计快照**（audit-events §6：`before` / `after`）。
 *
 * 快照只含**规则自身的字段**——不含租户 / 项目 id（它们在 `resource_id` 与
 * 审计上下文里已经有一份），也不含任何凭证相关字段。
 */
function toSnapshot(entry: AlertRuleEntry): Record<string, unknown> {
  return {
    name: entry.name,
    target_type: entry.target_type,
    target_id: entry.target_id ?? null,
    metric: entry.metric,
    operator: entry.operator,
    threshold: entry.threshold,
    window_sec: entry.window_sec,
    severity: entry.severity,
    channels: [...entry.channels],
    enabled: entry.enabled,
    expr: entry.expr ?? null,
  };
}

/** 渠道取值必须在闭集里（R-32）。 */
function assertChannels(channels: readonly string[] | undefined): readonly string[] {
  if (channels === undefined) {
    return [];
  }
  for (const channel of channels) {
    if (!ALERT_CHANNELS.includes(channel as (typeof ALERT_CHANNELS)[number])) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "channels 取值非法", {
        field: "channels",
        reason: `取值必须是 ${ALERT_CHANNELS.join(" / ")} 之一`,
      });
    }
  }
  return [...channels];
}

/** 列出告警规则。 */
export class ListAlertRulesUseCase {
  constructor(private readonly rules: AlertRuleRepository) {}

  async execute(
    command: { readonly page: number; readonly page_size: number },
    ctx: RequestContext,
  ): Promise<ListAlertRulesResult> {
    const result = await this.rules.list(ctx, command.page, command.page_size);
    return {
      items: result.items.map(toView),
      page: command.page,
      page_size: command.page_size,
      total: result.total,
      has_next: command.page * command.page_size < result.total,
    };
  }
}

/** 创建告警规则。 */
export class CreateAlertRuleUseCase {
  constructor(
    private readonly rules: AlertRuleRepository,
    private readonly targets: AlertTargetResolver,
    private readonly audit: AuditSink,
  ) {}

  async execute(input: AlertRuleInput, ctx: RequestContext): Promise<AlertRuleView> {
    validateAlertRuleSemantics({
      name: input.name,
      target_type: input.target_type,
      target_id: input.target_id,
      metric: input.metric,
      operator: input.operator,
      threshold: input.threshold,
      window_sec: input.window_sec,
      severity: input.severity,
    });
    const channels = assertChannels(input.channels);
    await this.assertTargetExists(input, ctx);

    const now = new Date().toISOString();
    const entry: AlertRuleEntry = {
      id: newId("alert_rule"),
      tenant_id: ctx.tenant_id,
      project_id: ctx.project_id,
      name: input.name,
      target_type: input.target_type,
      target_id: input.target_id,
      metric: input.metric,
      operator: input.operator,
      threshold: input.threshold,
      window_sec: input.window_sec,
      severity: input.severity,
      channels,
      // `expr` 由平台预置：用户没有机会干预它（R-07 / R-08）。
      expr: buildAlertExpr(input.metric, input.window_sec),
      enabled: input.enabled ?? true,
      created_by: ctx.subject,
      created_at: now,
      updated_at: now,
    };

    await this.rules.insert(ctx, entry);
    await this.audit.record(ctx, {
      action: "alert_rule.create",
      resource_type: "alert_rule",
      resource_id: entry.id,
      detail: {
        changed_fields: Object.keys(toSnapshot(entry)),
        after: toSnapshot(entry),
      },
    });

    return toView(entry);
  }

  /** 监控目标必须存在（R-04）。 */
  private async assertTargetExists(input: AlertRuleInput, ctx: RequestContext): Promise<void> {
    if (input.target_type === "project" || input.target_id === undefined) {
      return;
    }
    const exists = await this.targets.exists(ctx, input.target_type, input.target_id);
    if (!exists) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "监控目标不存在", {
        field: "target_id",
        reason: `target_type=${input.target_type} 的目标 ${input.target_id} 在本项目下不存在`,
      });
    }
  }
}

/** 更新告警规则。 */
export class UpdateAlertRuleUseCase {
  constructor(
    private readonly rules: AlertRuleRepository,
    private readonly targets: AlertTargetResolver,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: { readonly rule_id: string } & AlertRuleInput,
    ctx: RequestContext,
  ): Promise<AlertRuleView> {
    const existing = await this.rules.find(ctx, command.rule_id);
    if (existing === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "告警规则不存在", {
        rule_id: command.rule_id,
      });
    }

    validateAlertRuleSemantics({
      name: command.name,
      target_type: command.target_type,
      target_id: command.target_id,
      metric: command.metric,
      operator: command.operator,
      threshold: command.threshold,
      window_sec: command.window_sec,
      severity: command.severity,
    });
    // 可选字段缺省时**保留原值**（PATCH 语义）——`enabled` 被意外重置成 `true`
    // 会让一条被人刻意关掉的规则重新开始评估。
    const channels =
      command.channels === undefined ? existing.channels : assertChannels(command.channels);
    const enabled = command.enabled ?? existing.enabled;

    if (command.target_type !== "project" && command.target_id !== undefined) {
      const exists = await this.targets.exists(ctx, command.target_type, command.target_id);
      if (!exists) {
        throw new PlatformError(ERROR_CODES.INVALID_PARAM, "监控目标不存在", {
          field: "target_id",
          reason: `target_type=${command.target_type} 的目标 ${command.target_id} 在本项目下不存在`,
        });
      }
    }

    const updated: AlertRuleEntry = {
      ...existing,
      name: command.name,
      target_type: command.target_type,
      target_id: command.target_id,
      metric: command.metric,
      operator: command.operator,
      threshold: command.threshold,
      window_sec: command.window_sec,
      severity: command.severity,
      channels,
      enabled,
      // `expr` 始终由 `metric` + `window_sec` 现算：改了指标或改了窗口，
      // 表达式必须跟着变——留着旧的表达式会让规则按旧语义求值。
      expr: buildAlertExpr(command.metric, command.window_sec),
      updated_at: new Date().toISOString(),
    };

    const saved = await this.rules.update(ctx, command.rule_id, updated);
    if (saved === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "告警规则不存在", {
        rule_id: command.rule_id,
      });
    }

    const before = toSnapshot(existing);
    const after = toSnapshot(saved);
    await this.audit.record(ctx, {
      action: "alert_rule.update",
      resource_type: "alert_rule",
      resource_id: saved.id,
      detail: {
        changed_fields: changedFields(before, after),
        before,
        after,
      },
    });

    return toView(saved);
  }
}

/** 删除规则的结果。 */
export interface DeleteAlertRuleResult {
  readonly rule_id: string;
  /** 被级联删除的告警实例数（数据库的 `ON DELETE CASCADE` 行为）。 */
  readonly cascade: number;
}

/** 删除告警规则。 */
export class DeleteAlertRuleUseCase {
  constructor(
    private readonly rules: AlertRuleRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: { readonly rule_id: string },
    ctx: RequestContext,
  ): Promise<DeleteAlertRuleResult> {
    const existing = await this.rules.find(ctx, command.rule_id);
    if (existing === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "告警规则不存在", {
        rule_id: command.rule_id,
      });
    }

    // 级联删除是**数据库**行为（`ON DELETE CASCADE`），应用层必须**先数**
    // 才能在审计里写准"被级联影响的对象计数"（audit-events §6）。
    const cascade = await this.rules.countAlerts(ctx, command.rule_id);

    const deleted = await this.rules.delete(ctx, command.rule_id);
    if (deleted === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "告警规则不存在", {
        rule_id: command.rule_id,
      });
    }

    await this.audit.record(ctx, {
      action: "alert_rule.delete",
      resource_type: "alert_rule",
      resource_id: deleted,
      detail: { cascade },
    });

    return { rule_id: deleted, cascade };
  }
}

/** 计算两个快照之间发生变化的字段名（有序）。 */
function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const changed: string[] = [];
  for (const key of Object.keys(after)) {
    const left = before[key];
    const right = after[key];
    if (JSON.stringify(left ?? null) !== JSON.stringify(right ?? null)) {
      changed.push(key);
    }
  }
  return changed;
}
