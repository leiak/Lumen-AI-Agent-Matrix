/**
 * 版本生命周期的**持久化端口**（Port）。
 *
 * 分层依据（工程规范 ES-10 ~ ES-12）：
 *   - `application` 层只认端口，**不认** PostgreSQL；
 *   - 端口的 PostgreSQL 实现在 `infrastructure/lifecycle/`；
 *   - 端口方法首参一律是 `ctx: RequestContext`（C-10 租户边界强制点）。
 *
 * 每个方法都带 `ctx` 的理由与注册链路一致：RLS 对不可见行是**静默过滤**，
 * 越权判定不能靠"影响行数 = 0"，必须在查询之前就拿到租户上下文。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { VersionStatus } from "../../domain/lifecycle/version-lifecycle";
import type { CapabilityProjection } from "../registration/registration.repository";

/** 版本概要（`agent_versions` 的只读投影）。 */
export interface VersionSummary {
  readonly version_id: string;
  readonly agent_id: string;
  readonly version: string;
  readonly status: VersionStatus;
  readonly manifest_hash: string;
  readonly changelog: string | undefined;
  readonly deprecate_after: string | undefined;
  readonly retire_after: string | undefined;
  readonly created_at: string;
}

/** 版本详情 = 概要 + Manifest 真源 + 能力派生索引。 */
export interface VersionDetail extends VersionSummary {
  readonly manifest: Record<string, unknown>;
  readonly capabilities: readonly CapabilityProjection[];
}

/** 分页结果。 */
export interface VersionPage {
  readonly items: readonly VersionSummary[];
  readonly total: number;
}

/** 版本生命周期的持久化端口。 */
export interface VersionLifecycleRepository {
  /** 目录条目是否存在（用于区分"没有版本"与"没有这个智能体"）。 */
  agentExists(ctx: RequestContext, agentId: string): Promise<boolean>;

  /** 列出某个智能体的版本（分页，按创建时间倒序）。 */
  listVersions(
    ctx: RequestContext,
    agentId: string,
    page: number,
    pageSize: number,
  ): Promise<VersionPage>;

  /** 按 `version_id` 查版本概要。 */
  findVersion(
    ctx: RequestContext,
    agentId: string,
    versionId: string,
  ): Promise<VersionSummary | null>;

  /** 按 `version_id` 查版本详情（含 Manifest 与能力）。 */
  findVersionDetail(
    ctx: RequestContext,
    agentId: string,
    versionId: string,
  ): Promise<VersionDetail | null>;

  /** 该版本是否仍被 `enabled` 部署引用（LF-09 的判定依据）。 */
  hasEnabledDeployment(ctx: RequestContext, versionId: string): Promise<boolean>;

  /** 落库状态迁移。 */
  updateVersionStatus(ctx: RequestContext, versionId: string, status: VersionStatus): Promise<void>;

  /**
   * 是否已经记录过"退役被部署引用阻塞"的审计事件。
   *
   * 用于**去重**：自动退役被阻塞时每次读都会重新判定，
   * 若不去重就会在审计表里刷出成千上万条同样的记录。
   */
  hasRetireBlockedAudit(ctx: RequestContext, versionId: string): Promise<boolean>;
}
