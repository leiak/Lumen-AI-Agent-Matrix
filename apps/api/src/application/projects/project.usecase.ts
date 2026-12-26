/**
 * 项目用例（创建 / 列表 / 详情 / 更新 / 删除）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `createProject` / `listProjects` /
 *     `getProject` / `updateProject` / `deleteProject` 与
 *     `Project` / `ProjectCreate` / `ProjectUpdate`；
 *   - `docs/security/roles-permissions.md` §3 第 1 ~ 5 行（权限点与数据范围）、
 *     §4.2 **RP-10**（角色等级）；
 *   - `docs/platform/audit-events.md` §5（`project.create` / `project.update` /
 *     `project.delete`）与 §6（`*.create` / `*.update` / `*.delete` 三组键集合）；
 *   - `docs/domain/tenancy-isolation.md`（C-10 租户边界）。
 *
 * ## 四条贯穿全部用例的规则
 *
 * ① **租户边界来自 `ctx`，项目边界来自路径**。
 *    `createProject` / `listProjects` 是**租户作用域**端点（路径里没有
 *    `project_id`），它们的 `ctx.project_id` 恒为空串 `""`（AI-25）；
 *    其余三个端点的 `ctx.project_id` 恒为路径里的项目 id。
 *
 * ② **`project_members` 才是 RBAC 的真源**（AS-11）。
 *    `projects.owner_id` **不是**权限输入——所以创建项目时必须**同时**写入
 *    创建者的成员行，否则新建的项目谁也管不了。
 *
 * ③ **写审计**（A-01）。每个写操作都写一条；**什么都没改**则不写
 *    （与 `deployment.update` 同口径）。
 *
 * ④ **先校验后落库**。名称格式在领域层判，名称唯一由数据库的唯一键兜底
 *    （`uq_projects_tenant_name`），冲突在基础设施层翻译成 `10005 CONFLICT`。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import {
  ALERT_METRIC_CLASSES,
  ALERT_METRICS,
  ALERT_OPERATORS,
  ALERT_SEVERITIES,
  buildAlertExpr,
  type AlertMetric,
  type AlertOperator,
  type AlertSeverity,
} from "@agentvisor/alert/domain";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import {
  BUILTIN_ENVIRONMENT_NAMES,
  DEFAULT_ENVIRONMENT_NAME,
  isProjectNameValid,
  type ProjectStatus,
} from "../../domain/projects/project";
import type {
  PlatformSettingsReader,
  ProjectEntry,
  ProjectPage,
  ProjectPatch,
  ProjectRepository,
} from "./project.repository";
import type {
  AlertRuleSeed,
  EnvironmentSeed,
  MemberSeed,
  ProjectProvisioner,
  ProjectProvisioning,
} from "./provisioning";

/** 平台默认告警规则在 `platform_settings` 里的键名。 */
export const DEFAULT_ALERT_RULES_SETTING_KEY = "alert_rules.default";

/** 项目的响应视图（openapi `Project`）。 */
export interface ProjectView {
  readonly id: string;
  readonly name: string;
  readonly display_name?: string;
  readonly description?: string;
  readonly owner_id: string;
  readonly status: ProjectStatus;
  readonly settings: Record<string, unknown>;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 项目列表结果（分页元数据与包络的 `PageMeta` 同形）。 */
export interface ListProjectsResult {
  readonly items: readonly ProjectView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 创建项目的入参（openapi `ProjectCreate`）。 */
export interface CreateProjectInput {
  readonly name: string;
  readonly display_name?: string;
  readonly description?: string;
}

/** 删除项目的结果（openapi `deleteProject` 的 `data`）。 */
export interface DeleteProjectResult {
  readonly project_id: string;
  /** 软删除后的项目状态。 */
  readonly status: ProjectStatus;
}

/** 落库记录 → 响应视图。 */
function toView(entry: ProjectEntry): ProjectView {
  return {
    id: entry.id,
    name: entry.name,
    display_name: entry.display_name ?? undefined,
    description: entry.description ?? undefined,
    owner_id: entry.owner_id,
    status: entry.status,
    settings: entry.settings,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
  };
}

/**
 * 项目的**审计快照**（audit-events §6：`before` / `after`）。
 *
 * 快照只含**项目自身的字段**——租户 id 不进快照（它在审计上下文里已经有一份），
 * 也不含任何凭证相关字段（A-16 / A-18）。
 */
function toSnapshot(entry: ProjectEntry): Record<string, unknown> {
  return {
    name: entry.name,
    display_name: entry.display_name,
    description: entry.description,
    owner_id: entry.owner_id,
    status: entry.status,
    settings: entry.settings,
  };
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

/**
 * 读平台默认告警规则并翻译成种子。
 *
 * ## 为什么这里**不**用 `validateAlertRuleSemantics`
 *
 * 那个函数校验的是**用户经 API 创建**的规则：R-04 要求 `target_type='agent'`
 * 必须带 `target_id`。
 *
 * 而平台预置的默认规则走的是 **R-27** 的形态：`target_type='agent'` +
 * `target_id=NULL`（作用于项目内**全部**智能体）。
 * 告警引擎的 `alert-target.resolver.ts` 已经同时支持这两种形态。
 *
 * 所以这里只校验**与目标耦合无关**的部分：能力名 / 比较符 / 严重级别的闭集，
 * 以及阈值的量纲（R-11）。
 */
function toAlertRuleSeeds(raw: unknown, createdBy: string): readonly AlertRuleSeed[] {
  if (!Array.isArray(raw)) {
    throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "平台默认告警规则配置损坏", {
      key: DEFAULT_ALERT_RULES_SETTING_KEY,
      reason: "平台设置里的默认告警规则不是数组",
    });
  }

  const seeds: AlertRuleSeed[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "平台默认告警规则配置损坏", {
        key: DEFAULT_ALERT_RULES_SETTING_KEY,
        reason: "默认告警规则的每一项都必须是对象",
      });
    }
    const record = item as Record<string, unknown>;
    const name = record["name"];
    const metric = record["metric"];
    const operator = record["operator"];
    const threshold = record["threshold"];
    const windowSec = record["window_sec"];
    const severity = record["severity"];

    if (
      typeof name !== "string" ||
      typeof metric !== "string" ||
      !ALERT_METRICS.includes(metric as AlertMetric) ||
      typeof operator !== "string" ||
      !ALERT_OPERATORS.includes(operator as AlertOperator) ||
      typeof severity !== "string" ||
      !ALERT_SEVERITIES.includes(severity as AlertSeverity) ||
      typeof threshold !== "number" ||
      !Number.isFinite(threshold) ||
      typeof windowSec !== "number" ||
      !Number.isInteger(windowSec) ||
      windowSec <= 0
    ) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "平台默认告警规则配置损坏", {
        key: DEFAULT_ALERT_RULES_SETTING_KEY,
        reason: "默认告警规则的字段缺失或取值非法",
      });
    }

    // R-11：阈值量纲必须与能力名相容（比率类 0 ~ 1，计数 / 时延类非负）。
    const metricClass = ALERT_METRIC_CLASSES[metric as AlertMetric];
    const dimensionOk = metricClass === "ratio" ? threshold >= 0 && threshold <= 1 : threshold >= 0;
    if (!dimensionOk) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "平台默认告警规则配置损坏", {
        key: DEFAULT_ALERT_RULES_SETTING_KEY,
        reason: `默认规则 ${name} 的阈值与能力 ${metric} 的量纲不符`,
      });
    }

    seeds.push({
      id: newId("alert_rule"),
      name,
      target_type: "agent",
      metric: metric as AlertMetric,
      operator: operator as AlertOperator,
      threshold,
      window_sec: windowSec,
      severity: severity as AlertSeverity,
      // 默认规则**不发通知**（R-32：空渠道数组 = 只观测不打扰）。
      channels: [],
      // 表达式由平台预置并展开窗口（R-07 / R-08）。
      expr: buildAlertExpr(metric as AlertMetric, windowSec),
      created_by: createdBy,
    });
  }
  return seeds;
}

/** 创建项目。 */
export class CreateProjectUseCase {
  constructor(
    private readonly provisioner: ProjectProvisioner,
    private readonly settings: PlatformSettingsReader,
    private readonly audit: AuditSink,
  ) {}

  async execute(input: CreateProjectInput, ctx: RequestContext): Promise<ProjectView> {
    if (!isProjectNameValid(input.name)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "项目名不合法", {
        field: "name",
        reason: "项目名必须是小写字母开头、后接小写字母 / 数字 / 连字符，总长 2 ~ 64 个字符",
      });
    }

    const now = new Date().toISOString();
    const projectId = newId("project");

    const project: ProjectEntry = {
      id: projectId,
      tenant_id: ctx.tenant_id,
      name: input.name,
      display_name: input.display_name ?? null,
      description: input.description ?? null,
      // `owner_id` 是**所有者标记**，不是 RBAC 输入（AS-11）。
      owner_id: ctx.subject,
      status: "active",
      settings: {},
      created_at: now,
      updated_at: now,
    };

    // 四个内置环境（openapi `createProject` 的描述）：dev / test / staging / prod，
    // 其中 `dev` 是默认环境。
    const environments: EnvironmentSeed[] = BUILTIN_ENVIRONMENT_NAMES.map((name) => ({
      id: newId("environment"),
      name,
      display_name: name,
      is_default: name === DEFAULT_ENVIRONMENT_NAME,
      config: {},
    }));

    // 创建者的成员行——没有它，新项目**谁也管不了**（RBAC 真源是成员表）。
    const owner: MemberSeed = {
      id: newId("member"),
      user_id: ctx.subject,
      role: "project_owner",
    };

    // 默认告警规则：按 `platform_settings.alert_rules.default` 播种。
    const rawDefaults = await this.settings.readJson(ctx, DEFAULT_ALERT_RULES_SETTING_KEY);
    if (rawDefaults === null) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "平台默认告警规则缺失", {
        key: DEFAULT_ALERT_RULES_SETTING_KEY,
        reason: "平台设置里没有该键，默认告警规则无法播种",
      });
    }
    const alertRules = toAlertRuleSeeds(rawDefaults, ctx.subject);

    const payload: ProjectProvisioning = {
      project,
      environments,
      owner,
      alert_rules: alertRules,
    };

    // 四张表在**同一个事务**里写（provision 端口的契约）。
    await this.provisioner.provision(ctx, payload);

    // 一个 `project.create` 事件就够：四个内置环境、创建者的成员行与默认告警规则
    // 都是**这次创建的组成部分**，不是四次独立操作（C-136）。
    await this.audit.record(ctx, {
      action: "project.create",
      resource_type: "project",
      resource_id: project.id,
      detail: {
        changed_fields: Object.keys(toSnapshot(project)),
        after: toSnapshot(project),
      },
    });

    return toView(project);
  }
}

/** 列出**当前用户作为成员**的项目。 */
export class ListProjectsUseCase {
  constructor(private readonly projects: ProjectRepository) {}

  async execute(
    command: { readonly page: number; readonly page_size: number },
    ctx: RequestContext,
  ): Promise<ListProjectsResult> {
    const result: ProjectPage = await this.projects.list(
      ctx,
      ctx.subject,
      command.page,
      command.page_size,
    );
    return {
      items: result.items.map(toView),
      page: command.page,
      page_size: command.page_size,
      total: result.total,
      has_next: command.page * command.page_size < result.total,
    };
  }
}

/** 读项目详情。 */
export class GetProjectUseCase {
  constructor(private readonly projects: ProjectRepository) {}

  async execute(
    command: { readonly project_id: string },
    ctx: RequestContext,
  ): Promise<ProjectView> {
    const entry = await this.projects.find(ctx, command.project_id);
    if (entry === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "项目不存在", {
        project_id: command.project_id,
      });
    }
    return toView(entry);
  }
}

/** 更新项目。 */
export class UpdateProjectUseCase {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: { readonly project_id: string } & ProjectPatch,
    ctx: RequestContext,
  ): Promise<ProjectView> {
    const existing = await this.projects.find(ctx, command.project_id);
    if (existing === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "项目不存在", {
        project_id: command.project_id,
      });
    }

    // PATCH 语义：缺省的字段**保留原值**。
    const patch: ProjectPatch = {
      ...(command.display_name === undefined ? {} : { display_name: command.display_name }),
      ...(command.description === undefined ? {} : { description: command.description }),
      ...(command.settings === undefined ? {} : { settings: command.settings }),
    };

    const before = toSnapshot(existing);
    const after = {
      ...before,
      ...(patch.display_name === undefined ? {} : { display_name: patch.display_name }),
      ...(patch.description === undefined ? {} : { description: patch.description }),
      ...(patch.settings === undefined ? {} : { settings: patch.settings }),
    };
    const changed = changedFields(before, after);

    // 什么都没改 → 不写审计（与 `deployment.update` 同口径）。
    if (changed.length === 0) {
      return toView(existing);
    }

    const saved = await this.projects.update(ctx, command.project_id, patch);
    if (saved === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "项目不存在", {
        project_id: command.project_id,
      });
    }

    await this.audit.record(ctx, {
      action: "project.update",
      resource_type: "project",
      resource_id: saved.id,
      detail: {
        changed_fields: changed,
        before,
        after: toSnapshot(saved),
      },
    });

    return toView(saved);
  }
}

/** 删除项目（软删除）。 */
export class DeleteProjectUseCase {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: { readonly project_id: string },
    ctx: RequestContext,
  ): Promise<DeleteProjectResult> {
    const existing = await this.projects.find(ctx, command.project_id);
    if (existing === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "项目不存在", {
        project_id: command.project_id,
      });
    }

    const deleted = await this.projects.softDelete(ctx, command.project_id);
    if (deleted === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "项目不存在", {
        project_id: command.project_id,
      });
    }

    // 软删除**不**级联删除子资源（环境 / 成员 / 部署各自是独立实体），
    // 所以级联计数是 0——写出来是为了让审计检索能一眼看出"没有连带影响"。
    await this.audit.record(ctx, {
      action: "project.delete",
      resource_type: "project",
      resource_id: deleted,
      detail: { cascade: 0 },
    });

    return { project_id: deleted, status: "deleted" };
  }
}
