/**
 * 项目创建的**一次性开荒载荷**（种子）与落库端口。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` `createProject` 的描述
 *     （「创建项目时自动创建内置环境 dev/test/staging/prod，
 *     并按 platform_settings.alert_rules.default 创建默认告警规则」）；
 *   - `docs/platform/alert-rules.md` R-26 / R-27（默认规则由平台预置，
 *     `target_type='agent'` + `target_id=NULL` 作用于项目内全部智能体）。
 *
 * ## 为什么这四张表必须在**同一个事务**里写
 *
 * 一次 `createProject` 要落四张表：`projects` / `environments` /
 * `project_members` / `alert_rules`。
 *
 * 如果分四次事务写，中途失败会留下一个**没有成员的空项目**——
 * 而 RBAC 的真源是 `project_members`（AS-11），
 * 那个项目从此谁也管不了，只能手工进数据库收拾。
 *
 * 所以这里有一个**专门的端口**（`ProjectProvisioner`），
 * 它的实现保证"要么四张表全在，要么全不在"。
 *
 * ## 默认告警规则的 `target_id` 为什么是 `NULL`
 *
 * R-04 说 `target_type='agent'` 必须带 `target_id`；R-27 说平台默认规则用的正是
 * `target_type='agent'` + `target_id=NULL`（作用于项目内**全部**智能体）。
 *
 * 两者不冲突：R-04 约束的是**用户经 API 创建**的规则（必须绑定到具体目标），
 * R-27 描述的是**平台预置**的默认规则。
 * 告警引擎的 `alert-target.resolver.ts` 已经同时支持这两种形态。
 */

import type { AlertMetric, AlertOperator, AlertSeverity } from "@agentvisor/alert/domain";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import type { ProjectEntry } from "./project.repository";

/** 内置环境的种子。 */
export interface EnvironmentSeed {
  readonly id: string;
  readonly name: string;
  readonly display_name: string | null;
  readonly is_default: boolean;
  readonly config: Record<string, unknown>;
}

/** 创建者的成员行种子。 */
export interface MemberSeed {
  readonly id: string;
  readonly user_id: string;
  readonly role: Role;
}

/** 默认告警规则的种子（R-26 / R-27）。 */
export interface AlertRuleSeed {
  readonly id: string;
  readonly name: string;
  /** 恒为 `"agent"`：默认规则作用于项目内全部智能体（R-27）。 */
  readonly target_type: "agent";
  readonly metric: AlertMetric;
  readonly operator: AlertOperator;
  readonly threshold: number;
  readonly window_sec: number;
  readonly severity: AlertSeverity;
  readonly channels: readonly string[];
  /** 平台预置并已展开窗口的 PromQL 表达式（R-07 / R-08）。 */
  readonly expr: string;
  readonly created_by: string;
}

/** 一次项目创建的完整载荷。 */
export interface ProjectProvisioning {
  readonly project: ProjectEntry;
  readonly environments: readonly EnvironmentSeed[];
  /** 创建者的成员行——`role` 恒为 `project_owner`。 */
  readonly owner: MemberSeed;
  readonly alert_rules: readonly AlertRuleSeed[];
}

/** 项目开荒的落库端口。 */
export interface ProjectProvisioner {
  /**
   * 在**同一个事务**里写入项目、四个内置环境、创建者的成员行与默认告警规则。
   *
   * 任何一步失败 → 整体回滚，不留半成品。
   */
  provision(ctx: RequestContext, payload: ProjectProvisioning): Promise<void>;
}
