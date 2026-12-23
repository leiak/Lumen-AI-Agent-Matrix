/**
 * 版本生命周期用例。
 *
 * **契约依据**：`docs/contracts/version-compat.md` §5 §6、
 * `docs/domain/state-machines.md`（版本状态机）、
 * `docs/contracts/openapi.yaml` 的 `listAgentVersions` / `getAgentVersion` /
 * `deprecateAgentVersion`。
 *
 * ## 自动迁移在读取路径上求值
 *
 * `deprecate_after` / `retire_after` 到期后，版本应当自动转 `deprecated` / `retired`。
 * 平台目前没有调度器（M3 才有），因此本用例在**读到版本时**先求值一次生命周期：
 * 有迁移就落库 + 写审计，读到的就是**生效后**的状态。
 *
 * 这样做有两个好处：
 *   ① 不依赖后台任务，"列表里看到的"与"实际生效的"永远是同一个；
 *   ② 求值是**纯函数**（领域层），落库只在真的发生迁移时执行——
 *      一生只有 `active → deprecated → retired` 两次，审计不会被刷屏。
 *
 * ## LF-09：退役被部署引用阻塞
 *
 * `retire_after` 到期时若版本仍被 `enabled` 部署引用，**不自动退役**
 * （否则会硬下线仍在承载流量的版本），改为记一条"待处理"审计并等人工停用部署。
 * 为避免每次读都刷一条同样的审计，去重靠"是否已存在同版本的阻塞审计事件"。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  applyDeploymentGuard,
  canDeprecate,
  evaluateVersionLifecycle,
  type VersionStatus,
} from "../../domain/lifecycle/version-lifecycle";
import type { AuditSink } from "../audit/audit-sink";
import type {
  VersionDetail,
  VersionLifecycleRepository,
  VersionSummary,
} from "./version-lifecycle.repository";

/** 版本列表命令。 */
export interface ListVersionsCommand {
  readonly agent_id: string;
  readonly page: number;
  readonly page_size: number;
}

/** 版本列表结果（分页元数据与 `PageMeta` 同形）。 */
export interface ListVersionsResult {
  readonly items: readonly VersionSummary[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 版本详情结果。 */
export interface GetVersionResult {
  readonly version: VersionDetail;
}

/** 废弃命令。 */
export interface DeprecateVersionCommand {
  readonly agent_id: string;
  readonly version_id: string;
}

/** 废弃结果。 */
export interface DeprecateVersionResult {
  readonly version_id: string;
  readonly agent_id: string;
  readonly version: string;
  readonly status: VersionStatus;
  /** true = 本次真的发生了 `active → deprecated`。 */
  readonly changed: boolean;
}

/** 可调参数。 */
export interface VersionLifecycleOptions {
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
}

/** 迁移触发源。 */
const TRIGGER_MANUAL = "manual";
const TRIGGER_LIFECYCLE_DATE = "lifecycle_date";

/**
 * 求值并落库一次生命周期迁移。
 *
 * 返回**生效后**的版本概要。
 */
async function materializeLifecycle(
  repository: VersionLifecycleRepository,
  audit: AuditSink,
  ctx: RequestContext,
  version: VersionSummary,
  now: Date,
): Promise<VersionSummary> {
  const evaluation = evaluateVersionLifecycle(
    {
      status: version.status,
      dates: {
        deprecate_after: version.deprecate_after,
        retire_after: version.retire_after,
      },
    },
    now,
  );

  // 只有真的算出 `retire` 才需要查库确认部署引用（LF-09）。
  const guarded = evaluation.transitions.includes("retire")
    ? applyDeploymentGuard(
        evaluation,
        await repository.hasEnabledDeployment(ctx, version.version_id),
      )
    : evaluation;

  if (guarded.transitions.length === 0) {
    if (guarded.blocked !== undefined) {
      await recordRetireBlocked(repository, audit, ctx, version);
    }
    return version;
  }

  let status = version.status;
  for (const transition of guarded.transitions) {
    const target: VersionStatus = transition === "deprecate" ? "deprecated" : "retired";
    await repository.updateVersionStatus(ctx, version.version_id, target);
    await audit.record(ctx, {
      action: transition === "deprecate" ? "agent_version.deprecate" : "agent_version.retire",
      resource_type: "agent_version",
      resource_id: version.version_id,
      detail: {
        agent_id: version.agent_id,
        version: version.version,
        from_status: status,
        to_status: target,
        trigger: TRIGGER_LIFECYCLE_DATE,
        outcome: "applied",
      },
    });
    status = target;
  }

  return { ...version, status };
}

/** 记一条"退役被部署引用阻塞"的待处理审计（同一版本只记一次）。 */
async function recordRetireBlocked(
  repository: VersionLifecycleRepository,
  audit: AuditSink,
  ctx: RequestContext,
  version: VersionSummary,
): Promise<void> {
  if (await repository.hasRetireBlockedAudit(ctx, version.version_id)) {
    return;
  }
  await audit.record(ctx, {
    action: "agent_version.retire",
    resource_type: "agent_version",
    resource_id: version.version_id,
    detail: {
      agent_id: version.agent_id,
      version: version.version,
      from_status: version.status,
      to_status: version.status,
      trigger: TRIGGER_LIFECYCLE_DATE,
      outcome: "blocked",
      reason: "referenced_by_enabled_deployment",
    },
  });
}

/** 列出智能体的版本列表。 */
export class ListVersionsUseCase {
  constructor(
    private readonly repository: VersionLifecycleRepository,
    private readonly audit: AuditSink,
    private readonly options: VersionLifecycleOptions = {},
  ) {}

  async execute(command: ListVersionsCommand, ctx: RequestContext): Promise<ListVersionsResult> {
    if (!(await this.repository.agentExists(ctx, command.agent_id))) {
      throw new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在");
    }
    const now = this.options.now?.() ?? new Date();
    const page = await this.repository.listVersions(
      ctx,
      command.agent_id,
      command.page,
      command.page_size,
    );

    const items: VersionSummary[] = [];
    for (const version of page.items) {
      items.push(await materializeLifecycle(this.repository, this.audit, ctx, version, now));
    }

    return {
      items,
      page: command.page,
      page_size: command.page_size,
      total: page.total,
      has_next: command.page * command.page_size < page.total,
    };
  }
}

/** 读取版本详情。 */
export class GetVersionUseCase {
  constructor(
    private readonly repository: VersionLifecycleRepository,
    private readonly audit: AuditSink,
    private readonly options: VersionLifecycleOptions = {},
  ) {}

  async execute(
    command: { readonly agent_id: string; readonly version_id: string },
    ctx: RequestContext,
  ): Promise<GetVersionResult> {
    const detail = await this.repository.findVersionDetail(
      ctx,
      command.agent_id,
      command.version_id,
    );
    if (detail === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "版本不存在");
    }
    const now = this.options.now?.() ?? new Date();
    const materialized = await materializeLifecycle(this.repository, this.audit, ctx, detail, now);
    return { version: { ...detail, status: materialized.status } };
  }
}

/** 废弃版本（`active → deprecated`）。 */
export class DeprecateVersionUseCase {
  constructor(
    private readonly repository: VersionLifecycleRepository,
    private readonly audit: AuditSink,
    private readonly options: VersionLifecycleOptions = {},
  ) {}

  async execute(
    command: DeprecateVersionCommand,
    ctx: RequestContext,
  ): Promise<DeprecateVersionResult> {
    const version = await this.repository.findVersion(ctx, command.agent_id, command.version_id);
    if (version === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "版本不存在");
    }

    // 先结算自动迁移：若版本已因 `retire_after` 到期被退役，
    // 那么"废弃"就是非法迁移（终态不可回退）。
    const now = this.options.now?.() ?? new Date();
    const materialized = await materializeLifecycle(this.repository, this.audit, ctx, version, now);

    if (!canDeprecate(materialized.status)) {
      throw new PlatformError(ERROR_CODES.VERSION_STATE_INVALID, "版本状态非法，无法废弃", {
        current_state: materialized.status,
        attempted_action: "deprecate",
        allowed_states: ["active", "deprecated"],
      });
    }

    if (materialized.status === "deprecated") {
      // 幂等：对已废弃的版本再废弃一次，状态不变，**不重复写审计**。
      return {
        version_id: materialized.version_id,
        agent_id: materialized.agent_id,
        version: materialized.version,
        status: "deprecated",
        changed: false,
      };
    }

    await this.repository.updateVersionStatus(ctx, materialized.version_id, "deprecated");
    await this.audit.record(ctx, {
      action: "agent_version.deprecate",
      resource_type: "agent_version",
      resource_id: materialized.version_id,
      detail: {
        agent_id: materialized.agent_id,
        version: materialized.version,
        from_status: materialized.status,
        to_status: "deprecated",
        trigger: TRIGGER_MANUAL,
        outcome: "applied",
      },
    });

    return {
      version_id: materialized.version_id,
      agent_id: materialized.agent_id,
      version: materialized.version,
      status: "deprecated",
      changed: true,
    };
  }
}
