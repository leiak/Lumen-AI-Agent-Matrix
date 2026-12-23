/**
 * 智能体目录（`agents` 表）链路的**持久化端口**（Port）。
 *
 * 分层依据（工程规范 ES-10 ~ ES-12）：
 *   - `application` 层只认端口，**不认** PostgreSQL；
 *   - 端口的 PostgreSQL 实现在 `infrastructure/catalog/`；
 *   - 端口方法首参一律是 `ctx: RequestContext`（C-10 租户边界强制点）。
 *
 * ## 为什么这个端口的形状和注册链路不一样
 *
 * 注册链路一次事务落 7 张表，所以它的端口是"**一个大方法** + 若干查询"。
 * 而目录 CRUD 每次只动一两张表，端口按**能力**拆开，调用方自己组合。
 *
 * ## 审计为什么走 `audits` 参数而不是 `AuditSink`
 *
 * `version-compat.md` §8.4 明确要求：**破坏性版本创建的审计事件与版本记录
 * 同一事务内写入**。审计表和版本表要原子落库，就只能由**持有事务的人**
 * （也就是仓储实现）代写——应用层无法在两个独立事务之间保证原子性。
 *
 * 所以 `persistVersion` 带一个 `audits` 数组：仓储实现会在**同一个事务**里
 * 先写版本与派生索引，再写这些审计事件。审计详情在写入前照常过
 * `sanitizeAuditDetail`（脱敏发生在落库之前，不是读出来再看）。
 *
 * 反过来，`updateAgent` / `deleteAgent` 的审计**没有**同事务的契约要求，
 * 它们走普通的 `AuditSink`——保持"没有特殊要求就不搞特殊机制"的一致性。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AgentCatalogStatus,
  AgentType,
  RuntimeStatus,
} from "../../domain/catalog/agent-catalog";
import type { VersionSummary } from "../lifecycle/version-lifecycle.repository";
import type { CapabilityProjection } from "../registration/registration.repository";

/** 目录对象（`agents` 表）的只读投影。 */
export interface AgentCatalogRecord {
  readonly agent_id: string;
  readonly name: string;
  readonly display_name: string | undefined;
  readonly type: AgentType;
  readonly vendor: string | undefined;
  readonly description: string | undefined;
  readonly tags: readonly string[];
  readonly owner_team: string | undefined;
  /** 目录对象生命周期状态（C-06：与部署期望态是两台状态机）。 */
  readonly status: AgentCatalogStatus;
  /** 当前推荐版本（`agents.latest_active_version_id`，C-31）。 */
  readonly latest_active_version_id: string | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * 列表行 = 目录对象 + **本项目下**的部署绑定。
 *
 * 一行对应一条部署绑定（不是一行一个智能体）：同一个智能体在不同环境
 * 部署两次就是两行，因为 `environment_id` / `deployment_id` / `version_id`
 * 都是控制台列表要展示的列（`docs/platform/console-views.md` §4 V-02）。
 */
export interface AgentListRow extends AgentCatalogRecord {
  readonly deployment_id: string;
  readonly version_id: string;
  /** 部署所绑定的版本号（如 `1.2.0`）。 */
  readonly version: string;
  readonly environment_id: string;
  /** 派生态（C-91）：由裁决器写入缓存列，读路径直接取。 */
  readonly runtime_status: RuntimeStatus;
  readonly weight: number;
  /** 最近 5 分钟的调用指标（来自 `call_records` 聚合）。 */
  readonly qps: number | undefined;
  readonly error_rate: number | undefined;
  readonly p99_latency_ms: number | undefined;
  /** 最近一次心跳时刻（来自 `agent_instances`）。 */
  readonly last_heartbeat_at: string | undefined;
}

/** 列表过滤条件（`listProjectAgents` 的查询参数）。 */
export interface AgentListFilters {
  /** 环境 id。 */
  readonly environment?: string;
  readonly type?: AgentType;
  readonly runtime_status?: RuntimeStatus;
  readonly tag?: string;
  /** 关键字：匹配 `name` / `display_name`。 */
  readonly keyword?: string;
  /** 目录对象状态（只允许 `active` / `archived`）。 */
  readonly status?: "active" | "archived";
}

/** 分页结果。 */
export interface AgentListPage {
  readonly items: readonly AgentListRow[];
  readonly total: number;
}

/** 部署绑定摘要。 */
export interface AgentDeploymentRef {
  readonly deployment_id: string;
  readonly version_id: string;
  readonly version: string;
  readonly environment_id: string;
  readonly runtime_status: RuntimeStatus;
  readonly weight: number;
}

/** 接入端点（来自当前版本的 Manifest `runtime` 段）。 */
export interface AgentEndpoints {
  readonly base_url: string | undefined;
  readonly invoke_path: string | undefined;
  readonly health_path: string | undefined;
  readonly contract_mode: string | undefined;
  readonly adapter: string | undefined;
}

/**
 * 凭证概览。
 *
 * 这里**只有计数与到期时刻**——没有明文、没有密文、没有哈希。
 * 凭证的明细走 `credential.*` 端点，不在目录详情里回显（A-14）。
 */
export interface AgentCredentialStatus {
  readonly inbound_count: number;
  readonly outbound_count: number;
  /** 最近一个将要过期的凭证的到期时刻。 */
  readonly expiring_at: string | undefined;
}

/** 依赖边（`agent_dependencies`）。 */
export interface AgentDependencyRow {
  readonly source_agent_id: string;
  readonly source_capability: string | undefined;
  readonly target_agent_id: string;
  readonly target_capability: string | undefined;
  readonly kind: "runtime_dep" | "business_dep";
  readonly source: "manifest" | "observed";
}

/** 目录详情（对应 OpenAPI 的 `AgentDetail`）。 */
export interface AgentDetailRecord {
  readonly agent: AgentCatalogRecord;
  /** 本项目下的部署绑定；未部署时为 `undefined`。 */
  readonly deployment: AgentDeploymentRef | undefined;
  readonly capabilities: readonly CapabilityProjection[];
  readonly versions: readonly VersionSummary[];
  readonly endpoints: AgentEndpoints | undefined;
  readonly credential_status: AgentCredentialStatus;
  readonly dependencies: readonly AgentDependencyRow[];
}

/**
 * 目录对象的可写字段白名单。
 *
 * 白名单是**封闭**的：仓储层的 `UPDATE` 只拼这张表里的列，
 * 拼不上的字段永远到不了 SQL（ES-54：SQL 里的列名必须是白名单常量）。
 */
export interface AgentFieldPatch {
  readonly display_name?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly owner_team?: string;
  readonly status?: "active" | "archived";
}

/** 一个 `active` 版本的快照（破坏性检测的基线候选）。 */
export interface ActiveVersionSnapshot {
  readonly version_id: string;
  readonly version: string;
  readonly manifest: Record<string, unknown>;
  readonly manifest_hash: string;
  readonly created_at: string;
}

/** 版本号占用情况（幂等判定用）。 */
export interface ExistingVersion {
  readonly version_id: string;
  readonly version: string;
  readonly manifest_hash: string;
  readonly status: string;
  readonly created_at: string;
}

/** 与版本记录同事务写入的审计事件。 */
export interface CatalogAuditEvent {
  readonly action: string;
  readonly resource_type: string;
  readonly resource_id: string | undefined;
  readonly detail: Record<string, unknown>;
}

/** 一次版本创建的落库输入。 */
export interface PersistVersionInput {
  readonly version_id: string;
  readonly agent_id: string;
  readonly version: string;
  readonly manifest: Record<string, unknown>;
  readonly manifest_hash: string;
  readonly deprecate_after: string | undefined;
  readonly retire_after: string | undefined;
  /** 能力派生索引（C-49：与 manifest 同事务重建）。 */
  readonly capabilities: readonly CapabilityProjection[];
  /**
   * 需要一并废弃的旧版本 id。
   *
   * 只有**破坏性**变更才会带上这批 id；兼容变更不动旧版本
   * （多个版本可以同时 `active`，见 `agents.latest_active_version_id`）。
   */
  readonly deprecate_version_ids: readonly string[];
  readonly created_by: string;
  /** 与版本记录同事务写入的审计事件（version-compat §8.4）。 */
  readonly audits: readonly CatalogAuditEvent[];
}

/** 版本落库结果。 */
export interface PersistVersionResult {
  readonly version_id: string;
  readonly created_at: string;
  /** **实际**发生 `active → deprecated` 的旧版本 id。 */
  readonly deprecated_version_ids: readonly string[];
}

/** 目录链路的持久化端口。 */
export interface AgentCatalogRepository {
  /**
   * 列出**本项目**下已部署的智能体。
   *
   * 租户边界与项目边界都在 SQL 里收口：`tenant_id` 来自 `ctx`，
   * `project_id` 来自 `ctx.project_id`——调用方不能自己传项目 id。
   */
  listProjectAgents(
    ctx: RequestContext,
    filters: AgentListFilters,
    page: number,
    pageSize: number,
  ): Promise<AgentListPage>;

  /** 查目录对象。 */
  findAgent(ctx: RequestContext, agentId: string): Promise<AgentCatalogRecord | null>;

  /** 查目录详情（部署、能力、版本、端点、凭证概览、依赖）。 */
  findAgentDetail(ctx: RequestContext, agentId: string): Promise<AgentDetailRecord | null>;

  /** 改写目录对象字段（白名单列）。 */
  updateAgentFields(ctx: RequestContext, agentId: string, patch: AgentFieldPatch): Promise<void>;

  /**
   * 软删除目录对象，并把它的部署绑定一并转 `deprecated`（**同一事务**，CT-56）。
   *
   * 返回被级联影响的部署条数（写进审计的 `detail.cascade`）。
   */
  softDeleteAgent(
    ctx: RequestContext,
    agentId: string,
  ): Promise<{ readonly deprecated_deployments: number }>;

  /** 按版本号查已有版本（不分状态——废弃/退役的版本同样占用版本号）。 */
  findVersionByVersion(
    ctx: RequestContext,
    agentId: string,
    version: string,
  ): Promise<ExistingVersion | null>;

  /** 列出该智能体当前 `active` 的版本。 */
  findActiveVersions(
    ctx: RequestContext,
    agentId: string,
  ): Promise<readonly ActiveVersionSnapshot[]>;

  /**
   * 在**一个事务**里落库：版本行 + 能力派生索引 + `latest_active_version_id`
   * + 旧版本废弃 + 审计事件（CT-57）。
   */
  persistVersion(ctx: RequestContext, input: PersistVersionInput): Promise<PersistVersionResult>;
}
