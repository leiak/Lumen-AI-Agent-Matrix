/**
 * 智能体配置的仓储端口。
 *
 * **契约依据**：
 *   - `docs/security/secrets-config.md` §1（6 层配置继承）、§2（合并算法）、
 *     §6（ETag 与增量拉取）——**本切片的第一真源**；
 *   - `docs/conflict-ledger.md` **C-144**（配置视图的锚点与并发语义）；
 *   - `docs/data/database-ddl.sql` §6（`agent_config_items`）。
 *
 * 本文件属于 `application` 层：**不含** SQL、不含 NestJS 装饰器、
 * 不含数据库驱动（工程规范 ES-10 / ES-11 / ES-12）。
 *
 * ## 为什么配置是**逐键**存的一行一条
 *
 * `agent_config_items` 的唯一键是 `(tenant_id, scope_type, scope_id, key)`——
 * 一个作用域里一个键只有**一行**（SC-03）。这不是实现细节，而是**合并语义的前提**：
 * 合并算法按"层"聚合，同层多键先聚成一个对象再参与 deep-merge（SC-07）。
 * 若同层同键允许多行，"取哪一行"就变成了第二个真源。
 *
 * ## 为什么写入要**一次事务**里带上审计与事件
 *
 * ADR-0010 决策 1 与 A-03：业务写、审计写、事件写在**同一个事务**里完成。
 * 分成两次写就会出现"配置改了但没审计"或"审计写了但配置没改"——
 * 前者让合规对账缺行，后者让审计说谎。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditEvent } from "../audit/audit-sink";

/**
 * 配置作用域（与 `agent_config_items.scope_type` 的 CHECK 约束一致）。
 *
 * 顺序即优先级**从低到高**（SC-01）：
 * `platform → tenant → project → environment → deployment → instance`。
 */
export type ConfigScopeType =
  "platform" | "tenant" | "project" | "environment" | "deployment" | "instance";

/**
 * 平台层的作用域标识。
 *
 * 平台层是**全局默认参数**，不属于任何租户——但 `agent_config_items.tenant_id`
 * 是 `NOT NULL`，所以平台层的行仍然挂在某个租户名下，只是 `scope_id` 用这个常量。
 */
export const PLATFORM_SCOPE_ID = "platform";

/** 一个作用域（`scope_type` + `scope_id`）。 */
export interface ConfigScope {
  readonly scope_type: ConfigScopeType;
  readonly scope_id: string;
}

/** 一条配置项（`agent_config_items` 的一行）。 */
export interface ConfigItemRow {
  readonly scope_type: ConfigScopeType;
  readonly scope_id: string;
  readonly key: string;
  /** 键的值（JSONB）。`null` 是**合法取值**——它表示"删除该键"（SC-05）。 */
  readonly value_json: unknown;
  /** 该条记录的更新次数（SC-03：不是历史版本链）。 */
  readonly version: number;
  readonly updated_at: string;
}

/**
 * 部署引用——配置视图的**锚点**。
 *
 * 一个智能体可以被部署到多个项目 / 环境（`agent_deployments`），
 * 而部署层配置是**逐部署**的（SC-02），所以"这个智能体的配置"必须先锚定一条部署。
 */
export interface AgentDeploymentRef {
  readonly deployment_id: string;
  readonly project_id: string;
  readonly environment_id: string;
}

/**
 * 要写进 `event_outbox` 的事件（ADR-0010 决策 1 / 10）。
 *
 * **幂等键不在这里给出**——`dedupe_key` 的第四段是"作用域版本号"，
 * 而版本号只有**写完之后**才知道（在事务内才算得准，见
 * `DeploymentConfigWrite` 的说明）。所以由仓储在事务里构造：
 *
 * ```
 * dedupe_key = `${event_type}:${aggregate_type}:${aggregate_id}:${scope_version}`
 * ```
 *
 * 分隔符是**冒号**（A-27 规定的四段格式），这与 `apps/worker-alert` 与
 * 智能体上报事件的写法**逐字一致**——幂等键的格式必须全局只有一种，
 * 否则两处算出来的键对不上，去重就成了"各去各的"（C-145 裁决 ②）。
 */
export interface ConfigOutboxEvent {
  readonly event_type: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  /**
   * 事件载荷。
   *
   * 仓储会补上 `version`（写入后的作用域版本号），其余字段由应用层给定。
   */
  readonly payload: Record<string, unknown>;
}

/** 一次部署层配置写入（配置 + 审计 + 事件，**同一个事务**）。 */
export interface DeploymentConfigWrite {
  readonly deployment_id: string;
  /** 要写入的键值对（顶层键 → 值）。`null` 表示删除该键（SC-05）。 */
  readonly items: Readonly<Record<string, unknown>>;
  /**
   * 审计事件（写库前脱敏）。
   *
   * 仓储会补上 `detail.version`（写入后的作用域版本号）。
   */
  readonly audit: AuditEvent;
  /**
   * 发件箱事件。
   *
   * 仓储会补上 `payload.version`（写入后的作用域版本号），
   * 并按 ADR-0010 决策 10 构造 `dedupe_key`。
   */
  readonly outbox: ConfigOutboxEvent;
}

/** 写入结果：落库后的配置项（含新的 `version`）。 */
export interface DeploymentConfigWriteResult {
  /** 写入后该作用域的**版本合计**（各行 `version` 之和），单调递增。 */
  readonly scope_version: number;
  /** 写入的行。 */
  readonly items: readonly ConfigItemRow[];
}

/** 配置仓储端口。 */
export interface AgentConfigRepository {
  /**
   * 读一组作用域的全部配置项。
   *
   * **一次查询**读回所有层，而不是每层一次——6 层就是 6 次往返，
   * 而智能体的配置拉取是**高频**路径（心跳节奏轮询，SC-06 的兜底通道）。
   *
   * 同一作用域内的多行**按键升序**返回（SC-07：先聚合成一个对象再参与合并）。
   */
  listItems(ctx: RequestContext, scopes: readonly ConfigScope[]): Promise<readonly ConfigItemRow[]>;

  /**
   * 列出某个智能体的部署。
   *
   * @param projectId **显式**的项目过滤；`undefined` = 不按项目过滤
   *   （机器主体没有项目上下文，B 类约定 AI-24）。
   *   这里**不**用空串表示"不过滤"——空串是 fail-closed 的"命中 0 行"，
   *   把它解释成"全部"会把两个语义搅在一起。
   */
  listAgentDeployments(
    ctx: RequestContext,
    agentId: string,
    projectId?: string,
  ): Promise<readonly AgentDeploymentRef[]>;

  /**
   * 列出某个智能体在**调用方作为成员的项目**里的部署。
   *
   * 这是**用户主体**的可见范围：智能体是租户级目录对象（C-06），
   * 可以被部署到多个项目，而一个用户只对自己有成员身份的项目负责。
   * 少了这个过滤，用户就能读到别的项目的部署层配置——那是越权读。
   */
  listAgentDeploymentsForMember(
    ctx: RequestContext,
    agentId: string,
    userId: string,
  ): Promise<readonly AgentDeploymentRef[]>;

  /** 找一条**属于该智能体**的部署；不属于或不存在 → `null`。 */
  findDeployment(
    ctx: RequestContext,
    agentId: string,
    deploymentId: string,
  ): Promise<AgentDeploymentRef | null>;

  /** 列出某条部署下的实例 id（**升序**）——实例层配置的合并顺序。 */
  listInstanceIds(ctx: RequestContext, deploymentId: string): Promise<readonly string[]>;

  /**
   * 写部署层配置项，并**在同一事务**里写审计与发件箱事件。
   *
   * **版本号必须在事务内算**：并发写入时，"先读版本再写"会算出同一个
   * 版本号，于是两个写者拼出**同一个 `dedupe_key`**——`event_outbox.dedupe_key`
   * 是全局唯一的，第二个写者会撞唯一约束、整笔写入回滚。
   * 所以仓储在事务内写完配置后**立刻**汇总该作用域的版本合计，
   * 用它同时驱动审计详情、发件箱载荷与幂等键。
   *
   * @returns 写入后的作用域版本合计与落库行
   */
  applyDeploymentConfig(
    ctx: RequestContext,
    write: DeploymentConfigWrite,
  ): Promise<DeploymentConfigWriteResult>;
}
