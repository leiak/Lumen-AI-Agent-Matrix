/**
 * 智能体目录用例：列表 / 详情 / 更新 / 删除 / 创建版本。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listProjectAgents` / `getAgent` /
 *     `updateAgent` / `deleteAgent` / `createAgentVersion`；
 *   - `docs/contracts/version-compat.md` §7（破坏性检测）、§8（`allow_breaking`
 *     的权限要求）、§10（版本号幂等与冲突）；
 *   - `docs/domain/state-machines.md`（目录对象与版本两台状态机）。
 *
 * ## 三条贯穿全部用例的规则
 *
 * ① **租户与项目边界来自 `ctx`，不是入参**（C-10）。
 *    命令对象里**没有** `project_id` 字段——调用方无法指定"看别的项目的智能体"。
 *    仓储层再把 `ctx.tenant_id` / `ctx.project_id` 落到 SQL 的 `WHERE` 上。
 *
 * ② **没有变化就没有副作用**。
 *    补丁与当前值一致时既不落库也不写审计——审计事件表达的是"状态变了"，
 *    不是"有人来过了"。删除同理：对已删除的对象再删一次是幂等空操作。
 *
 * ③ **破坏性变更是"声明 + 审批"两件事**（version-compat §8）。
 *    `allow_breaking=true` 只是调用方的**显式声明**，还必须由项目管理员角色
 *    背书；两者都缺时，平台**先报权限不足**——不向无权者泄露"这次变更到底
 *    破不破坏"的细节。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import {
  decideAgentDelete,
  decideAgentUpdate,
  validateAgentUpdate,
  type AgentCatalogStatus,
  type AgentCatalogValues,
} from "../../domain/catalog/agent-catalog";
import {
  detectBreakingChanges,
  hasBreakingChanges,
  type BreakingDiff,
} from "../../domain/catalog/breaking-change";
import { parseLifecycleDates } from "../../domain/lifecycle/version-lifecycle";
import { computeManifestHash } from "../../domain/registration/canonical-json";
import { validateManifest } from "../../domain/registration/manifest-validator";
import type { AuditSink } from "../audit/audit-sink";
import type { CapabilityProjection } from "../registration/registration.repository";
import { asRecord, optionalString, prop, stringArray, text } from "../shared/record";
import type {
  ActiveVersionSnapshot,
  AgentCatalogRecord,
  AgentCatalogRepository,
  AgentDetailRecord,
  AgentFieldPatch,
  AgentListFilters,
  AgentListRow,
  CatalogAuditEvent,
} from "./agent-catalog.repository";

/** 列表命令。 */
export interface ListProjectAgentsCommand {
  readonly filters: AgentListFilters;
  readonly page: number;
  readonly page_size: number;
}

/** 列表结果（分页元数据与包络的 `PageMeta` 同形）。 */
export interface ListProjectAgentsResult {
  readonly items: readonly AgentListRow[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 详情命令。 */
export interface GetAgentCommand {
  readonly agent_id: string;
}

/** 更新命令。 */
export interface UpdateAgentCommand {
  readonly agent_id: string;
  /** 原始请求体（**未校验**——校验在本用例里做，好让错误码只在一个地方产生）。 */
  readonly body: unknown;
}

/** 更新结果。 */
export interface UpdateAgentResult {
  readonly agent_id: string;
  /** true = 真的改动了什么。 */
  readonly changed: boolean;
  /** 本次**实际**改动的字段名（审计 `detail.changed_fields`）。 */
  readonly changed_fields: readonly string[];
}

/** 删除命令。 */
export interface DeleteAgentCommand {
  readonly agent_id: string;
}

/** 删除结果。 */
export interface DeleteAgentResult {
  readonly agent_id: string;
  /** true = 本次真的执行了软删除。 */
  readonly changed: boolean;
  readonly status: AgentCatalogStatus;
}

/** 创建版本命令。 */
export interface CreateAgentVersionCommand {
  readonly agent_id: string;
  /** 待创建的 Manifest（原样传入，校验前不做任何加工）。 */
  readonly manifest: unknown;
  /** 调用方对"本次变更是破坏性的"的显式声明（version-compat §8）。 */
  readonly allow_breaking: boolean;
}

/** 创建版本结果。 */
export interface CreateAgentVersionResult {
  readonly agent_id: string;
  readonly version_id: string;
  readonly version: string;
  readonly status: "active";
  readonly created_at: string;
  /** true = 幂等命中（未创建新版本）。 */
  readonly idempotent: boolean;
  /** 建议的 HTTP 状态码：201 创建成功 / 200 幂等命中。 */
  readonly http_status: 200 | 201;
}

/** 可以为破坏性变更背书的角色（version-compat §8.1）。 */
const BREAKING_APPROVER_ROLES: readonly Role[] = ["project_owner", "project_admin"];

/** 目录对象 → 领域层的取值快照。 */
function toCatalogValues(record: AgentCatalogRecord): AgentCatalogValues {
  return {
    display_name: record.display_name,
    description: record.description,
    tags: record.tags,
    owner_team: record.owner_team,
    status: record.status,
  };
}

/**
 * 审计用的脱敏快照。
 *
 * `before` / `after` 只收录**目录元数据**（显示名、描述、标签、归属团队、状态）——
 * 这里**没有**凭证、没有密钥、没有 Manifest 全文（ADR-0006 §29）。
 */
function snapshot(values: AgentCatalogValues): Record<string, unknown> {
  return {
    status: values.status,
    display_name: values.display_name,
    description: values.description,
    tags: values.tags,
    owner_team: values.owner_team,
  };
}

/** 只保留**实际改动**的字段——落库的列与审计的 `changed_fields` 必须一致。 */
function pickChangedFields(patch: AgentFieldPatch, changed: readonly string[]): AgentFieldPatch {
  const picked: Record<string, unknown> = {};
  for (const field of changed) {
    const value = (patch as Record<string, unknown>)[field];
    if (value !== undefined) {
      picked[field] = value;
    }
  }
  return picked;
}

/** 破坏性差异清单（写进错误详情与审计详情）。 */
function breakingReasons(diffs: readonly BreakingDiff[]): Record<string, unknown>[] {
  return diffs
    .filter((diff) => diff.breaking)
    .map((diff) => ({
      kind: diff.kind,
      path: diff.path,
      detail: diff.detail ?? "",
    }));
}

/** 调用方是否具备为破坏性变更背书的角色。 */
function isBreakingApprover(roles: readonly Role[]): boolean {
  return roles.some((role) => BREAKING_APPROVER_ROLES.includes(role));
}

/**
 * 选破坏性检测的**基线**版本。
 *
 * 基线是"当前版本"——即 `agents.latest_active_version_id` 指向的那一个
 * （C-31）。找不到它时退回到最近的一个 `active` 版本：宁可拿一个略旧的
 * 基线，也不要因为基线缺失就放过破坏性变更。
 */
function pickBaseline(
  agent: AgentCatalogRecord,
  versions: readonly ActiveVersionSnapshot[],
): ActiveVersionSnapshot | undefined {
  if (agent.latest_active_version_id !== undefined) {
    const matched = versions.find(
      (version) => version.version_id === agent.latest_active_version_id,
    );
    if (matched !== undefined) {
      return matched;
    }
  }
  return versions[0];
}

/** 能力派生索引投影（C-49：与 manifest 同事务重建）。 */
function toCapabilityProjections(manifest: Record<string, unknown>): CapabilityProjection[] {
  const capabilities = prop(manifest, "capabilities");
  if (!Array.isArray(capabilities)) {
    return [];
  }
  return capabilities.map((capability) => {
    const block = asRecord(capability);
    return {
      capability_id: newId("capability"),
      name: text(block["name"]),
      description: optionalString(block["description"]),
      input_schema: asRecord(block["input_schema"]),
      output_schema: asRecord(block["output_schema"]),
      supports_stream: block["supports_stream"] === true,
      supports_async: block["supports_async"] === true,
      dangerous: block["dangerous"] === true,
      tags: stringArray(block["tags"]),
    };
  });
}

/**
 * 列出本项目下已部署的智能体。
 */
export class ListProjectAgentsUseCase {
  constructor(private readonly repository: AgentCatalogRepository) {}

  async execute(
    command: ListProjectAgentsCommand,
    ctx: RequestContext,
  ): Promise<ListProjectAgentsResult> {
    const page = await this.repository.listProjectAgents(
      ctx,
      command.filters,
      command.page,
      command.page_size,
    );
    return {
      items: page.items,
      page: command.page,
      page_size: command.page_size,
      total: page.total,
      has_next: command.page * command.page_size < page.total,
    };
  }
}

/**
 * 读取智能体详情。
 *
 * 软删除的智能体对调用方**不可见**：它还在表里（外键还指着它），
 * 但它已经不是目录里的一员了——按"不存在"处理（404 + `20013`）。
 */
export class GetAgentUseCase {
  constructor(private readonly repository: AgentCatalogRepository) {}

  async execute(command: GetAgentCommand, ctx: RequestContext): Promise<AgentDetailRecord> {
    const detail = await this.repository.findAgentDetail(ctx, command.agent_id);
    if (detail === null || detail.agent.status === "deleted") {
      throw new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在", {
        agent_id: command.agent_id,
      });
    }
    return detail;
  }
}

/**
 * 更新智能体目录属性。
 */
export class UpdateAgentUseCase {
  constructor(
    private readonly repository: AgentCatalogRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(command: UpdateAgentCommand, ctx: RequestContext): Promise<UpdateAgentResult> {
    // ① 请求体校验（`AgentUpdate` 的 `additionalProperties: false` 与长度上限）
    const validation = validateAgentUpdate(command.body);
    if (!validation.ok) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求参数非法", {
        field: validation.field,
        reason: validation.reason,
      });
    }

    // ② 取当前值
    const current = await this.repository.findAgent(ctx, command.agent_id);
    if (current === null) {
      throw new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在", {
        agent_id: command.agent_id,
      });
    }

    // ③ 判定
    const decision = decideAgentUpdate(toCatalogValues(current), validation.patch);
    if (decision.kind === "invalid") {
      // 终态（已删除）不可修改——同样按"不存在"处理。
      throw new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在", {
        agent_id: command.agent_id,
        status: current.status,
      });
    }
    if (decision.kind === "noop") {
      // 没变化就没有事件：不落库、不写审计。
      return { agent_id: command.agent_id, changed: false, changed_fields: [] };
    }

    // ④ 落库 + 审计
    await this.repository.updateAgentFields(
      ctx,
      command.agent_id,
      pickChangedFields(validation.patch, decision.changed_fields),
    );
    await this.audit.record(ctx, {
      action: "agent.update",
      resource_type: "agent",
      resource_id: command.agent_id,
      detail: {
        changed_fields: decision.changed_fields,
        before: snapshot(toCatalogValues(current)),
        after: snapshot(decision.next),
      },
    });

    return {
      agent_id: command.agent_id,
      changed: true,
      changed_fields: decision.changed_fields,
    };
  }
}

/**
 * 删除智能体目录对象（软删除 + 部署绑定一并废弃）。
 */
export class DeleteAgentUseCase {
  constructor(
    private readonly repository: AgentCatalogRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(command: DeleteAgentCommand, ctx: RequestContext): Promise<DeleteAgentResult> {
    const current = await this.repository.findAgent(ctx, command.agent_id);
    if (current === null) {
      throw new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在", {
        agent_id: command.agent_id,
      });
    }

    const decision = decideAgentDelete(toCatalogValues(current));
    if (decision.kind === "noop") {
      // 幂等：对已删除的对象再删一次，不重复产生副作用。
      return { agent_id: command.agent_id, changed: false, status: current.status };
    }

    const result = await this.repository.softDeleteAgent(ctx, command.agent_id);
    await this.audit.record(ctx, {
      action: "agent.delete",
      resource_type: "agent",
      resource_id: command.agent_id,
      detail: {
        cascade: result.deprecated_deployments,
      },
    });

    return { agent_id: command.agent_id, changed: true, status: "deleted" };
  }
}

/**
 * 创建智能体的新版本。
 *
 * **流程**（version-compat §7 §8 §10）：
 *   ① 校验 Manifest（失败 → `20001`，**不落库**）
 *   ② 查目录对象（不存在或已删除 → `20013`）
 *   ③ 校验 Manifest 里的 `agent.name` 与路径中的智能体一致
 *   ④ 版本号幂等判定（同 hash → 200 幂等；不同 hash → `20002`）
 *   ⑤ 破坏性检测 → 权限与声明的双重判定（`40004` / `10001`）
 *   ⑥ 单事务落库：版本 + 能力派生索引 + `latest_active_version_id`
 *      +（破坏性时）旧版本废弃 + 审计事件（§8.4 同事务）
 */
export class CreateAgentVersionUseCase {
  constructor(private readonly repository: AgentCatalogRepository) {}

  async execute(
    command: CreateAgentVersionCommand,
    ctx: RequestContext,
  ): Promise<CreateAgentVersionResult> {
    // ① Manifest 校验 --------------------------------------------------------
    const validation = validateManifest(command.manifest);
    if (!validation.ok) {
      throw new PlatformError(ERROR_CODES.MANIFEST_INVALID, "Manifest 校验失败", {
        errors: validation.errors,
      });
    }
    const manifest = validation.manifest;

    // ② 目录对象 --------------------------------------------------------------
    const agent = await this.repository.findAgent(ctx, command.agent_id);
    if (agent === null || agent.status === "deleted") {
      throw new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在", {
        agent_id: command.agent_id,
      });
    }

    // ③ 名称一致性 ------------------------------------------------------------
    const agentBlock = asRecord(prop(manifest, "agent"));
    const name = text(agentBlock["name"]);
    if (name !== agent.name) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求参数非法", {
        field: "agent.name",
        reason: `Manifest 中的 agent.name（${name}）与路径中的智能体（${agent.name}）不一致`,
      });
    }
    const version = text(agentBlock["version"]);

    // ④ 版本号幂等 ------------------------------------------------------------
    const manifestHash = computeManifestHash(manifest);
    const existing = await this.repository.findVersionByVersion(ctx, command.agent_id, version);
    if (existing !== null) {
      if (existing.manifest_hash === manifestHash) {
        // 幂等命中：内容一模一样 → 200，**不创建新资源**、不重发任何东西。
        return {
          agent_id: command.agent_id,
          version_id: existing.version_id,
          version: existing.version,
          status: "active",
          created_at: existing.created_at,
          idempotent: true,
          http_status: 200,
        };
      }
      throw new PlatformError(ERROR_CODES.AGENT_VERSION_EXISTS, "智能体版本已存在", {
        agent_id: command.agent_id,
        version,
        manifest_hash: manifestHash,
      });
    }

    // ⑤ 破坏性检测 ------------------------------------------------------------
    const activeVersions = await this.repository.findActiveVersions(ctx, command.agent_id);
    const baseline = pickBaseline(agent, activeVersions);
    const diffs = baseline === undefined ? [] : detectBreakingChanges(baseline.manifest, manifest);
    const breaking = hasBreakingChanges(diffs);

    if (breaking) {
      // 先判权限，再判声明：两者都缺时返回权限不足，不泄露破坏性细节（§8.2）。
      if (!isBreakingApprover(ctx.roles)) {
        throw new PlatformError(ERROR_CODES.ROLE_FORBIDDEN, "无权提交破坏性变更", {
          required_role: BREAKING_APPROVER_ROLES.join(" / "),
        });
      }
      if (!command.allow_breaking) {
        throw new PlatformError(
          ERROR_CODES.INVALID_PARAM,
          "破坏性变更需要显式声明 allow_breaking=true",
          {
            field: "allow_breaking",
            reason: "本次变更包含破坏性差异，需由项目管理员显式确认",
            breaking_reasons: breakingReasons(diffs),
          },
        );
      }
    }

    // ⑥ 落库 ------------------------------------------------------------------
    const versionId = newId("version");
    const lifecycle = parseLifecycleDates(manifest);
    const deprecated = breaking ? activeVersions.map((item) => item.version_id) : [];

    const audits: CatalogAuditEvent[] = [
      {
        action: "agent_version.create",
        resource_type: "agent_version",
        resource_id: versionId,
        detail: {
          agent_id: command.agent_id,
          version,
          version_id: versionId,
          old_manifest_hash: baseline?.manifest_hash ?? null,
          new_manifest_hash: manifestHash,
          breaking,
          allow_breaking: command.allow_breaking,
          breaking_reasons: breakingReasons(diffs),
        },
      },
      ...deprecated.map((old) => ({
        action: "agent_version.deprecate",
        resource_type: "agent_version",
        resource_id: old,
        detail: {
          agent_id: command.agent_id,
          version: activeVersions.find((item) => item.version_id === old)?.version ?? "",
          from_status: "active",
          to_status: "deprecated",
          trigger: "new_version",
          outcome: "applied",
        },
      })),
    ];

    const persisted = await this.repository.persistVersion(ctx, {
      version_id: versionId,
      agent_id: command.agent_id,
      version,
      manifest,
      manifest_hash: manifestHash,
      deprecate_after: lifecycle.deprecate_after,
      retire_after: lifecycle.retire_after,
      capabilities: toCapabilityProjections(manifest),
      deprecate_version_ids: deprecated,
      created_by: ctx.subject,
      audits,
    });

    return {
      agent_id: command.agent_id,
      version_id: persisted.version_id,
      version,
      status: "active",
      created_at: persisted.created_at,
      idempotent: false,
      http_status: 201,
    };
  }
}
