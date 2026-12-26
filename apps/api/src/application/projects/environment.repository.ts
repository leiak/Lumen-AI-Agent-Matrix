/**
 * 环境（`environments`）的**持久化端口**（Port）。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `environments` 表
 *     （`ck_environments_name`、`uq_environments_project_name`、
 *     **没有 `deleted_at` 列**——所以删除是**物理删除**）；
 *   - `docs/contracts/openapi.yaml` 的 `Environment` / `EnvironmentCreate`；
 *   - `docs/platform/alert-rules.md`（环境与部署的关系）。
 *
 * ## 为什么删除是物理删除
 *
 * `environments` 表**没有 `deleted_at`**——它与 `projects` 的软删除策略不同。
 * 更关键的是：`agent_deployments.environment_id` / `call_records.environment_id` /
 * `orchestrations.environment_id` 三处外键**都没有 `ON DELETE`**，
 * 所以只要有**任何**一行引用了这个环境，物理删除就会被数据库拒掉。
 *
 * 应用层因此必须在删除**之前**把引用数清楚（`EnvironmentReferenceCounter`），
 * 走 `20012 DEPLOYMENT_STATE_INVALID` 说清楚"为什么不能删"，
 * 而不是让外键违例冒成一个调用方看不懂的 `50001`。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 一个环境。 */
export interface EnvironmentEntry {
  /** `env_` + 26 位 ULID。 */
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  /** 机器名（项目内唯一）。 */
  readonly name: string;
  readonly display_name: string | null;
  /** 是否是项目的默认环境（一个项目最多一个）。 */
  readonly is_default: boolean;
  /** 环境级配置（JSONB）。 */
  readonly config: Record<string, unknown>;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 环境的持久化端口。 */
export interface EnvironmentRepository {
  /** 列出项目下的全部环境（**不分页**——api-index §6.2：环境天然有界）。 */
  list(ctx: RequestContext, projectId: string): Promise<readonly EnvironmentEntry[]>;

  /** 按 id 查一个环境；查不到返回 `null`。 */
  find(ctx: RequestContext, environmentId: string): Promise<EnvironmentEntry | null>;

  /** 按名字查一个环境（项目内唯一）；查不到返回 `null`。 */
  findByName(
    ctx: RequestContext,
    projectId: string,
    name: string,
  ): Promise<EnvironmentEntry | null>;

  /**
   * 写入一个环境。
   *
   * `entry.is_default` 为 `true` 时，实现必须把「把项目下其它环境的
   * `is_default` 置 `false`」与「插入本环境」放在**同一个事务**里。
   *
   * 拆成两步会留下两种坏中间态：
   *
   *   - 先清后插：插入撞上名称唯一键失败 → 项目**一个默认环境都没有**；
   *   - 先插后清：清理失败 → 项目**同时有两个默认环境**。
   *
   * 一个项目最多一个默认环境——这是"新建智能体时不指定环境用哪个"的那条规则。
   */
  insert(ctx: RequestContext, entry: EnvironmentEntry): Promise<void>;

  /**
   * 打补丁式更新一个环境（`UPDATE … RETURNING`）。
   *
   * 环境不存在时返回 `null`——用例层据此回 `10004`（ES-57）。
   */
  update(
    ctx: RequestContext,
    environmentId: string,
    patch: { readonly display_name?: string | null; readonly config?: Record<string, unknown> },
  ): Promise<EnvironmentEntry | null>;

  /**
   * 物理删除一个环境。
   *
   * @returns 被删除的环境 id；环境不存在时返回 `null`。
   */
  delete(ctx: RequestContext, environmentId: string): Promise<string | null>;
}

/** 一个环境被引用的次数明细。 */
export interface EnvironmentReferenceCounts {
  /** 引用该环境的部署数（**含**已停用 / 已软删除的部署）。 */
  readonly deployments: number;
  /** 其中处于 `enabled` 的部署数——契约点名要拒的那一种。 */
  readonly enabled_deployments: number;
  /** 引用该环境的调用记录数。 */
  readonly call_records: number;
  /** 引用该环境的编排数。 */
  readonly orchestrations: number;
}

/** 环境的**引用计数**端口。 */
export interface EnvironmentReferenceCounter {
  /**
   * 数清一个环境被引用的次数。
   *
   * 三张表都要数：`agent_deployments` / `call_records` / `orchestrations`
   * 的外键都**没有** `ON DELETE`，任何一行都会挡住物理删除。
   */
  count(ctx: RequestContext, environmentId: string): Promise<EnvironmentReferenceCounts>;
}
