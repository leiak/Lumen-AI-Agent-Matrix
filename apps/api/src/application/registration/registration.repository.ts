/**
 * 注册链路的**端口**（Port）。
 *
 * 分层依据（工程规范 ES-10 ~ ES-12）：
 *   - `application` 层只认端口，**不认** PostgreSQL；
 *   - 端口的 PostgreSQL 实现在 `infrastructure/registration/`；
 *   - 端口方法首参一律是 `ctx: RequestContext`（C-10 租户边界强制点）。
 *
 * 为什么每个方法都带 `ctx`：RLS 对不可见行是**静默过滤**（C-64），
 * 越权判定不能靠"影响行数 = 0"，必须在**查询之前**就拿到租户上下文。
 * 这条约束由 ESLint 规则 `agentvisor/no-missing-request-context` 强制。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 租户级目录条目（`agents` 表的只读投影）。 */
export interface AgentDirectoryEntry {
  readonly agent_id: string;
  readonly name: string;
}

/** 一个版本在本项目下的部署绑定。 */
export interface VersionDeployment {
  readonly deployment_id: string;
  readonly environment_id: string;
  readonly instance_id: string | undefined;
}

/** 版本记录（`agent_versions` 的只读投影）。 */
export interface VersionRecord {
  readonly version_id: string;
  readonly version: string;
  readonly manifest_hash: string;
  /** 该版本在**本项目**下的部署绑定。 */
  readonly deployments: readonly VersionDeployment[];
}

/** 环境记录。 */
export interface EnvironmentRecord {
  readonly environment_id: string;
  readonly name: string;
}

/** 依赖目标（用于 R-11「依赖的能力必须存在」校验）。 */
export interface DependencyTarget {
  readonly agent_id: string;
  /** 已声明的能力名集合。 */
  readonly capabilities: readonly string[];
}

/**
 * 能力派生索引行（C-49）。
 *
 * 真源永远是 `agent_versions.manifest`；本表**同事务重建**，可随时从真源恢复。
 */
export interface CapabilityProjection {
  readonly capability_id: string;
  readonly name: string;
  readonly description: string | undefined;
  readonly input_schema: Record<string, unknown>;
  readonly output_schema: Record<string, unknown>;
  readonly supports_stream: boolean;
  readonly supports_async: boolean;
  readonly dangerous: boolean;
  readonly tags: readonly string[];
}

/** 依赖边行（`kind=business_dep`，来自 Manifest 声明）。 */
export interface DependencyProjection {
  readonly dependency_id: string;
  readonly target_agent_id: string;
  readonly target_capability: string;
  readonly source_capability: string | undefined;
}

/**
 * 入向凭证的**落库行**。
 *
 * 注意这里**没有**明文字段——明文只存在于请求内存里，
 * 由用例原样回传给智能体，**永不进库、永不进日志、永不进审计详情**。
 */
export interface InboundCredentialRow {
  readonly credential_id: string;
  readonly type: "api_key";
  /** argon2id（盐随机），**只用于校验**，不可用于等值反查（C-71）。 */
  readonly key_hash: string;
  /** HMAC-SHA256(pepper, key)，**确定性**，用于等值反查（C-71）。 */
  readonly key_lookup: string;
  /** 展示用前缀（如 `ak_live_ab12`），**不可用于反查**。 */
  readonly key_prefix: string;
  readonly expires_at: string | undefined;
}

/** 一次注册需要落库的全部内容。 */
export interface PersistRegistrationInput {
  /** true = 新建目录条目；false = 复用同租户已存在的目录条目。 */
  readonly create_agent: boolean;
  readonly agent: {
    readonly agent_id: string;
    readonly name: string;
    readonly display_name: string;
    readonly type: string;
    readonly description: string;
    readonly vendor: string | undefined;
    readonly tags: readonly string[];
    readonly owner_team: string | undefined;
  };
  readonly version: {
    readonly version_id: string;
    readonly version: string;
    readonly manifest: Record<string, unknown>;
    readonly manifest_hash: string;
    /**
     * 生命周期日期（Manifest `lifecycle` 段）。
     *
     * 语义是 `YYYY-MM-DD` **日历日**（UTC），到期当天**结束时**才生效：
     * `deprecate_after = 2026-06-30` 表示 06-30 当天仍可调用，07-01 起转 `deprecated`。
     *
     * `retire_after ≤ deprecate_after` 属于配置错误——平台按 `deprecate_after`
     * 生效并告警，**忽略** `retire_after`（详见 version-compat.md §5）。
     */
    readonly deprecate_after: string | undefined;
    readonly retire_after: string | undefined;
    /**
     * true = 版本行已存在（同 hash），只落部署。
     *
     * 此时**不得**再插入 `agent_versions`（唯一键 `(agent_id, version)` 会冲突）。
     */
    readonly reuse_version: boolean;
  };
  readonly capabilities: readonly CapabilityProjection[];
  readonly environment: {
    readonly environment_id: string;
    readonly name: string;
    /** true = 首次出现，需要插入；false = 已存在，只取 id。 */
    readonly create: boolean;
  };
  readonly deployment: {
    readonly deployment_id: string;
    readonly display_name_override: string | undefined;
  };
  readonly dependencies: readonly DependencyProjection[];
  readonly credential: InboundCredentialRow;
}

/** 落库结果。 */
export interface PersistRegistrationResult {
  readonly agent_id: string;
  readonly version_id: string;
  readonly deployment_id: string;
  readonly environment_id: string;
}

/** 部署的期望态（C-05：期望态与观测态二分）。 */
export type DeploymentStatus = "draft" | "registering" | "enabled";

/** 注册链路的持久化端口。 */
export interface RegistrationRepository {
  /** 按 `(tenant_id, lower(name))` 查目录条目（C-06：名称唯一性作用域是租户）。 */
  findAgentByName(ctx: RequestContext, name: string): Promise<AgentDirectoryEntry | null>;

  /** 该 agent 是否已经部署在**本项目**里。 */
  isDeployedInProject(ctx: RequestContext, agentId: string): Promise<boolean>;

  /** 查租户内该 agent 的同版本号记录（含本项目下的部署绑定）。 */
  findVersion(ctx: RequestContext, agentId: string, version: string): Promise<VersionRecord | null>;

  /** 按 `(project_id, name)` 查环境（C-07：Manifest 里恒为环境名）。 */
  findEnvironmentByName(ctx: RequestContext, name: string): Promise<EnvironmentRecord | null>;

  /** 查依赖目标及其已声明能力（R-11）。 */
  findDependencyTarget(ctx: RequestContext, name: string): Promise<DependencyTarget | null>;

  /**
   * 在**一个事务**里落库：agent / version / capabilities / environment /
   * deployment / dependencies / 入向凭证。
   *
   * 唯一约束冲突（同名 agent、同版本号）必须翻译成平台错误码
   * （`20005` / `20002`），不得把 PG 的原始错误抛给接口层。
   */
  persistRegistration(
    ctx: RequestContext,
    input: PersistRegistrationInput,
  ): Promise<PersistRegistrationResult>;

  /** 修改部署的期望态。 */
  setDeploymentStatus(
    ctx: RequestContext,
    deploymentId: string,
    status: DeploymentStatus,
  ): Promise<void>;

  /** 登记实例（健康检查通过后）。 */
  registerInstance(
    ctx: RequestContext,
    deploymentId: string,
    instanceId: string,
    runtime: Record<string, unknown>,
  ): Promise<void>;
}
