/**
 * 告警规则端点（接口层）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listAlertRules` / `createAlertRule` /
 *     `updateAlertRule` / `deleteAlertRule` 与 `AlertRule` / `AlertRuleUpsert`；
 *   - `docs/contracts/api-index.md` §8 矩阵（告警相关行）；
 *   - `docs/platform/alert-rules.md` R-04 ~ R-08（目标耦合、`expr` 平台预置）；
 *   - `docs/security/roles-permissions.md` §8（`alert_rule:read` / `alert_rule:write`
 *     / `alert_rule:delete`）。
 *
 * ## 端点契约速览
 *
 * | operationId       | 路径                                                     | 权限点              |
 * | ----------------- | -------------------------------------------------------- | ------------------- |
 * | `listAlertRules`  | `GET    /v1/projects/{project_id}/alert-rules`            | `alert_rule:read`   |
 * | `createAlertRule` | `POST   /v1/projects/{project_id}/alert-rules`            | `alert_rule:write`  |
 * | `updateAlertRule` | `PATCH  /v1/projects/{project_id}/alert-rules/{rule_id}`  | `alert_rule:write`  |
 * | `deleteAlertRule` | `DELETE /v1/projects/{project_id}/alert-rules/{rule_id}`  | `alert_rule:delete` |
 *
 * 四个端点都是 **B 类**路径（自带 `project_id`），不需要反查归属项目。
 *
 * ## 这一层只做三件事
 *
 *   ① **解析与校验入参**（CT-31）：必填字段、类型、枚举、未知字段；
 *   ② **把领域对象映射成契约形状**（`AlertRule`）；
 *   ③ **决定 HTTP 状态码**（创建 201，其余 200）。
 *
 * ## 为什么 `expr` 不在请求体里
 *
 * R-07：`expr` 是**平台预置**的表达式，用户不可自定义。
 * `AlertRuleUpsert.additionalProperties: false` 且不含 `expr`——
 * 所以这里**显式**把它列进"未知字段"，传入即 `10001`。
 * 静默忽略它更糟：调用方会以为自己的表达式生效了。
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AlertRuleInput, AlertRuleView } from "../../application/alerting/alert-rule.usecase";
import {
  CreateAlertRuleUseCase,
  DeleteAlertRuleUseCase,
  ListAlertRulesUseCase,
  UpdateAlertRuleUseCase,
} from "../../application/alerting/alert-rule.usecase";
import {
  ALERT_METRICS,
  ALERT_OPERATORS,
  ALERT_SEVERITIES,
  ALERT_TARGET_TYPES,
} from "../../domain/alerting/alert-metric";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import {
  optionalStringValue,
  parseEnumValue,
  parsePositiveInt,
  rejectUnknownKeys,
} from "../http/query";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 分页默认值与上限（C-17）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** 列表端点允许的查询参数（其余一律拒）。 */
const LIST_QUERY_KEYS: readonly string[] = ["page", "page_size"];

/** 写入端点允许的请求体字段（**不含 `expr`**——R-07）。 */
const RULE_BODY_KEYS: readonly string[] = [
  "name",
  "target_type",
  "target_id",
  "metric",
  "operator",
  "threshold",
  "window_sec",
  "severity",
  "channels",
  "enabled",
];

/** 规则列表的 `data`。 */
export interface AlertRuleListPayload {
  readonly items: readonly AlertRuleView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 删除规则的 `data`。 */
export interface AlertRuleDeletePayload {
  readonly rule_id: string;
  /** 被级联删除的告警实例数。 */
  readonly cascade: number;
}

/** 取一个必填字段；缺失或为 `null` → `10001`。 */
function requireValue(record: Record<string, unknown>, field: string): unknown {
  const value = record[field];
  if (value === undefined || value === null) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `缺少 ${field}`, {
      field,
      reason: "必填字段缺失",
    });
  }
  return value;
}

/**
 * 解析规则写入请求体。
 *
 * ## 这一层只管**形状**
 *
 * 必填字段在不在、类型对不对、枚举值合不合法——这些在这里拒。
 * **语义**（阈值量纲、目标与前缀是否匹配、窗口是否合法）由领域层判：
 * `validateAlertRuleSemantics`。两层的分工是"接口层说清楚哪个字段不对，
 * 领域层说清楚为什么不对"。
 */
function parseRuleBody(body: unknown): AlertRuleInput {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体必须是 JSON 对象", {
      field: "body",
      reason: "请求体必须是 JSON 对象",
    });
  }
  const record = body as Record<string, unknown>;
  rejectUnknownKeys(record, RULE_BODY_KEYS, "未知请求体字段");

  const name = requireValue(record, "name");
  if (typeof name !== "string") {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "name 必须是字符串", {
      field: "name",
      reason: "name 必须是字符串",
    });
  }

  const targetType = parseEnumValue(
    requireValue(record, "target_type"),
    "target_type",
    ALERT_TARGET_TYPES,
  );
  if (targetType === undefined) {
    // `parseEnumValue` 只在"缺失或非法"时返回 `undefined`；
    // 缺失已经在 `requireValue` 里被拒，所以这里只可能是"非法"——
    // 但 `parseEnumValue` 对非法值会直接抛错，走不到这里。保险起见仍拒掉。
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "target_type 取值非法", {
      field: "target_type",
      reason: `取值必须是 ${ALERT_TARGET_TYPES.join(" / ")} 之一`,
    });
  }

  const metric = parseEnumValue(requireValue(record, "metric"), "metric", ALERT_METRICS);
  if (metric === undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "metric 取值非法", {
      field: "metric",
      reason: `取值必须是 ${ALERT_METRICS.join(" / ")} 之一`,
    });
  }

  const operator = parseEnumValue(requireValue(record, "operator"), "operator", ALERT_OPERATORS);
  if (operator === undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "operator 取值非法", {
      field: "operator",
      reason: `取值必须是 ${ALERT_OPERATORS.join(" / ")} 之一`,
    });
  }

  const severity = parseEnumValue(requireValue(record, "severity"), "severity", ALERT_SEVERITIES);
  if (severity === undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "severity 取值非法", {
      field: "severity",
      reason: `取值必须是 ${ALERT_SEVERITIES.join(" / ")} 之一`,
    });
  }

  const threshold = requireValue(record, "threshold");
  if (typeof threshold !== "number" || !Number.isFinite(threshold)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "threshold 必须是数字", {
      field: "threshold",
      reason: "threshold 必须是有限数值",
    });
  }

  const windowSec = requireValue(record, "window_sec");
  if (typeof windowSec !== "number" || !Number.isInteger(windowSec) || windowSec < 1) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "window_sec 必须是正整数", {
      field: "window_sec",
      reason: "取值必须是大于等于 1 的整数秒",
    });
  }

  const targetId = optionalStringValue(record["target_id"], "target_id");

  let channels: readonly string[] | undefined;
  if (record["channels"] !== undefined && record["channels"] !== null) {
    const raw = record["channels"];
    if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "channels 必须是字符串数组", {
        field: "channels",
        reason: "channels 必须是字符串数组",
      });
    }
    channels = raw as readonly string[];
  }

  let enabled: boolean | undefined;
  if (record["enabled"] !== undefined && record["enabled"] !== null) {
    const raw = record["enabled"];
    if (typeof raw !== "boolean") {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "enabled 必须是布尔值", {
        field: "enabled",
        reason: "enabled 只能是 true 或 false",
      });
    }
    enabled = raw;
  }

  return {
    name,
    target_type: targetType,
    ...(targetId === undefined ? {} : { target_id: targetId }),
    metric,
    operator,
    threshold,
    window_sec: windowSec,
    severity,
    ...(channels === undefined ? {} : { channels }),
    ...(enabled === undefined ? {} : { enabled }),
  };
}

@Controller("v1/projects/:project_id/alert-rules")
export class AlertRuleController {
  constructor(
    private readonly listUseCase: ListAlertRulesUseCase,
    private readonly createUseCase: CreateAlertRuleUseCase,
    private readonly updateUseCase: UpdateAlertRuleUseCase,
    private readonly deleteUseCase: DeleteAlertRuleUseCase,
  ) {}

  /** 告警规则列表。 */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("alert_rule:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<AlertRuleListPayload>> {
    rejectUnknownKeys(query, LIST_QUERY_KEYS, "未知查询参数");

    const page = parsePositiveInt(query["page"], "page", DEFAULT_PAGE);
    const pageSize = parsePositiveInt(
      query["page_size"],
      "page_size",
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );

    const result = await this.listUseCase.execute({ page, page_size: pageSize }, ctx);

    return successEnvelope<AlertRuleListPayload>(
      {
        items: result.items,
        page: result.page,
        page_size: result.page_size,
        total: result.total,
        has_next: result.has_next,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /**
   * 创建告警规则。
   *
   * `expr` 由平台按 `metric` 预置（R-07）——请求体里传它会被 `10001` 拒掉。
   */
  @Post()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("alert_rule:write")
  async create(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<AlertRuleView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    const input = parseRuleBody(body);

    const result = await this.createUseCase.execute(input, ctx);

    return successEnvelope<AlertRuleView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /** 更新告警规则（`expr` 随 `metric` / `window_sec` 重新预置）。 */
  @Patch(":rule_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("alert_rule:write")
  async update(
    @Ctx() ctx: RequestContext,
    @Param("rule_id") ruleId: string,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<AlertRuleView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    const input = parseRuleBody(body);

    const result = await this.updateUseCase.execute({ rule_id: ruleId, ...input }, ctx);

    return successEnvelope<AlertRuleView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 删除告警规则（告警实例随规则**级联删除**）。
   *
   * `data.cascade` 是被级联删除的告警实例数——级联是数据库行为，
   * 但调用方需要知道"我连带删掉了多少条告警"，所以应用层**先数**再删。
   */
  @Delete(":rule_id")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("alert_rule:delete")
  async remove(
    @Ctx() ctx: RequestContext,
    @Param("rule_id") ruleId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<AlertRuleDeletePayload>> {
    rejectUnknownKeys(query, [], "未知查询参数");

    const result = await this.deleteUseCase.execute({ rule_id: ruleId }, ctx);

    return successEnvelope<AlertRuleDeletePayload>(
      { rule_id: result.rule_id, cascade: result.cascade },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}
