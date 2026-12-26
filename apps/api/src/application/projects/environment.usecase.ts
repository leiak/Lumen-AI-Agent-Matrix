/**
 * 环境用例（列表 / 创建 / 更新 / 删除）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `listEnvironments` / `createEnvironment` /
 *     `updateEnvironment` / `deleteEnvironment` 与 `Environment` / `EnvironmentCreate`；
 *   - `docs/security/roles-permissions.md` §2.1（`env:read` / `env:create` /
 *     `env:update` / `env:delete`）与 §3.1 第 6 ~ 9 行；
 *   - `docs/platform/audit-events.md` §5（`environment.create` / `environment.update` /
 *     `environment.delete`）与 §6（`*.create` / `*.update` / `*.delete` 三组键集合）。
 *
 * ## 三条贯穿全部用例的规则
 *
 * ① **租户与项目边界来自 `ctx`，不来自入参**（C-10 / ES-56）。
 *    命令对象里**没有** `project_id` 字段——调用方无法把环境建到别的项目下。
 *
 * ② **删除前必须数清引用**（fail-closed）。
 *    `environments` 表**没有** `deleted_at`（不是软删除），而
 *    `agent_deployments` / `call_records` / `orchestrations` 三处外键都**没有**
 *    `ON DELETE`——只要有**任何**一行引用了它，物理删除就会被数据库拒掉。
 *    应用层先数，再拒，并把"为什么不能删"写进 `20012` 的 details，
 *    而不是让外键违例冒成一个调用方看不懂的 `50001`。
 *
 * ③ **写审计**（A-01）。`environment.delete` 是审计动作表里的**闭集**成员
 *    （A-12），detail 用 `*.delete` 组：`reason`（可选）+ `cascade`。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import { isEnvironmentNameValid } from "../../domain/projects/project";
import type {
  EnvironmentEntry,
  EnvironmentReferenceCounter,
  EnvironmentReferenceCounts,
  EnvironmentRepository,
} from "./environment.repository";

/** 环境的响应视图（openapi `Environment`）。 */
export interface EnvironmentView {
  readonly id: string;
  readonly project_id: string;
  readonly name: string;
  readonly display_name?: string;
  readonly is_default: boolean;
  readonly config: Record<string, unknown>;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 创建环境的入参（openapi `EnvironmentCreate`）。 */
export interface CreateEnvironmentInput {
  readonly name: string;
  readonly display_name?: string;
  readonly config?: Record<string, unknown>;
  /** 是否设为项目默认环境；缺省 `false`。 */
  readonly is_default?: boolean;
}

/** 更新环境的入参（openapi `EnvironmentUpdate`：`display_name` / `config`）。 */
export interface UpdateEnvironmentInput {
  readonly display_name?: string;
  readonly config?: Record<string, unknown>;
}

/** 删除环境的结果（openapi `deleteEnvironment` 的 `data`）。 */
export interface DeleteEnvironmentResult {
  readonly id: string;
  readonly project_id: string;
}

/** 落库记录 → 响应视图。 */
function toView(entry: EnvironmentEntry): EnvironmentView {
  return {
    id: entry.id,
    project_id: entry.project_id,
    name: entry.name,
    display_name: entry.display_name ?? undefined,
    is_default: entry.is_default,
    config: entry.config,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
  };
}

/**
 * 环境的**审计快照**（audit-events §6：`before` / `after`）。
 *
 * 只含**环境自身的字段**——租户 / 项目 id 不进快照（审计上下文里已经有一份）。
 */
function toSnapshot(entry: EnvironmentEntry): Record<string, unknown> {
  return {
    name: entry.name,
    display_name: entry.display_name,
    is_default: entry.is_default,
    config: entry.config,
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

/** 列出项目下的全部环境（**不分页**）。 */
export class ListEnvironmentsUseCase {
  constructor(private readonly environments: EnvironmentRepository) {}

  async execute(ctx: RequestContext): Promise<readonly EnvironmentView[]> {
    const entries = await this.environments.list(ctx, ctx.project_id);
    return entries.map(toView);
  }
}

/** 创建环境。 */
export class CreateEnvironmentUseCase {
  constructor(
    private readonly environments: EnvironmentRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(input: CreateEnvironmentInput, ctx: RequestContext): Promise<EnvironmentView> {
    if (!isEnvironmentNameValid(input.name)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "环境名不合法", {
        field: "name",
        reason:
          "环境名必须是小写字母开头、后接小写字母 / 数字 / 下划线 / 连字符，总长 2 ~ 32 个字符",
      });
    }

    const now = new Date().toISOString();
    const entry: EnvironmentEntry = {
      id: newId("environment"),
      tenant_id: ctx.tenant_id,
      project_id: ctx.project_id,
      name: input.name,
      display_name: input.display_name ?? null,
      is_default: input.is_default ?? false,
      config: input.config ?? {},
      created_at: now,
      updated_at: now,
    };

    // 名称在项目内唯一——由数据库的 `uq_environments_project_name` 兜底，
    // 唯一键违例在基础设施层翻译成 `10005 CONFLICT`。
    await this.environments.insert(ctx, entry);

    await this.audit.record(ctx, {
      action: "environment.create",
      resource_type: "environment",
      resource_id: entry.id,
      detail: {
        changed_fields: Object.keys(toSnapshot(entry)),
        after: toSnapshot(entry),
      },
    });

    return toView(entry);
  }
}

/** 更新环境。 */
export class UpdateEnvironmentUseCase {
  constructor(
    private readonly environments: EnvironmentRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: { readonly environment_id: string } & UpdateEnvironmentInput,
    ctx: RequestContext,
  ): Promise<EnvironmentView> {
    const existing = await this.environments.find(ctx, command.environment_id);
    if (existing === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "环境不存在", {
        environment_id: command.environment_id,
      });
    }

    // PATCH 语义：缺省的字段**保留原值**。
    const patch = {
      ...(command.display_name === undefined ? {} : { display_name: command.display_name }),
      ...(command.config === undefined ? {} : { config: command.config }),
    };

    const before = toSnapshot(existing);
    const after = {
      ...before,
      ...(patch.display_name === undefined ? {} : { display_name: patch.display_name }),
      ...(patch.config === undefined ? {} : { config: patch.config }),
    };
    const changed = changedFields(before, after);

    // 什么都没改 → 不写审计（与 `deployment.update` 同口径）。
    if (changed.length === 0) {
      return toView(existing);
    }

    const saved = await this.environments.update(ctx, command.environment_id, patch);
    if (saved === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "环境不存在", {
        environment_id: command.environment_id,
      });
    }

    await this.audit.record(ctx, {
      action: "environment.update",
      resource_type: "environment",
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

/**
 * 删除环境（**物理删除**）。
 *
 * ## 拒绝条件
 *
 * 三张表引用环境且外键都**没有** `ON DELETE`：
 *
 * | 引用方              | 阻止删除？ | `current_state`               |
 * | ------------------- | ---------- | ----------------------------- |
 * | `enabled` 的部署    | ✅         | `enabled_deployment_exists`  |
 * | 其它状态的部署      | ✅         | `deployment_exists`           |
 * | `call_records`      | ✅         | `call_records_exist`         |
 * | `orchestrations`    | ✅         | `orchestrations_exist`       |
 *
 * 契约点名的是第一种（openapi `deleteEnvironment` 的描述），
 * 其余三种同样会撞外键——一并拒绝，而不是让数据库抛错。
 */
export class DeleteEnvironmentUseCase {
  constructor(
    private readonly environments: EnvironmentRepository,
    private readonly references: EnvironmentReferenceCounter,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: { readonly environment_id: string },
    ctx: RequestContext,
  ): Promise<DeleteEnvironmentResult> {
    const existing = await this.environments.find(ctx, command.environment_id);
    if (existing === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "环境不存在", {
        environment_id: command.environment_id,
      });
    }

    const counts: EnvironmentReferenceCounts = await this.references.count(
      ctx,
      command.environment_id,
    );
    const blocked = describeBlockingReferences(counts);
    if (blocked !== null) {
      throw new PlatformError(ERROR_CODES.DEPLOYMENT_STATE_INVALID, "环境仍在被引用，不能删除", {
        current_state: blocked.current_state,
        attempted_action: "delete_environment",
        allowed_actions: blocked.allowed_actions,
      });
    }

    const deleted = await this.environments.delete(ctx, command.environment_id);
    if (deleted === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "环境不存在", {
        environment_id: command.environment_id,
      });
    }

    // 物理删除**不**级联删除任何东西（外键没有 `ON DELETE CASCADE`），
    // 所以级联计数是 0——写出来是为了让审计检索一眼看出"没有连带影响"。
    await this.audit.record(ctx, {
      action: "environment.delete",
      resource_type: "environment",
      resource_id: deleted,
      detail: { cascade: 0 },
    });

    return { id: deleted, project_id: existing.project_id };
  }
}

/** 引用阻断的描述（`current_state` + `allowed_actions`）。 */
function describeBlockingReferences(
  counts: EnvironmentReferenceCounts,
): { current_state: string; allowed_actions: readonly string[] } | null {
  if (counts.enabled_deployments > 0) {
    return {
      current_state: "enabled_deployment_exists",
      allowed_actions: ["disable_deployment", "delete_deployment"],
    };
  }
  if (counts.deployments > 0) {
    return {
      current_state: "deployment_exists",
      allowed_actions: ["delete_deployment"],
    };
  }
  if (counts.call_records > 0) {
    return {
      current_state: "call_records_exist",
      allowed_actions: [],
    };
  }
  if (counts.orchestrations > 0) {
    return {
      current_state: "orchestrations_exist",
      allowed_actions: [],
    };
  }
  return null;
}
