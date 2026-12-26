/**
 * 项目成员用例（列表 / 写入或更新 / 移除）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `listMembers` / `upsertMember` /
 *     `removeMember` 与 `Member` / `MemberUpsert`；
 *   - `docs/security/roles-permissions.md` §2.1（`member:read` / `member:write` /
 *     `member:delete`）、§3.1 第 10 ~ 12 行与 §4.2 **RP-10**（角色提升限制）；
 *   - `docs/platform/audit-events.md` §5（`member.add` / `member.role_change` /
 *     `member.remove`）与 §6（`member.*` 的 detail 键集合）。
 *
 * ## 四条贯穿全部用例的规则
 *
 * ① **`project_members` 是 RBAC 的真源**（AS-11）。
 *    `projects.owner_id` **不是**权限输入；判定"谁能改角色"读的是成员表。
 *
 * ② **角色只能往下派**（RP-10）。
 *    目标角色不得高于操作者自身；且**任何**角色都不能经 `member:write`
 *    授予 `project_owner`——owner 的授予路径只有平台运营通道。
 *
 * ③ **项目至少要留一个 owner**。
 *    把最后一个 owner 降级或移除 → `10005 CONFLICT`。
 *    没有 owner 的项目**没法删**（`project:delete` 只授予 owner），
 *    也就成了谁都动不了的僵尸项目。
 *
 * ④ **写审计**（A-01）。新增写 `member.add`，改角色写 `member.role_change`，
 *    移除写 `member.remove`——三个动作在审计动作表里是**闭集**（A-12）。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import { canAssignRole, highestRole } from "../../domain/projects/member";
import type { MemberEntry, MemberPage, MemberRepository } from "./member.repository";

/** 成员的响应视图（openapi `Member`）。 */
export interface MemberView {
  readonly id: string;
  readonly project_id: string;
  /** 用户的 OIDC `sub`（C-46：不是平台自建 ID）。 */
  readonly user_id: string;
  readonly role: Role;
  readonly created_at: string;
}

/** 成员列表结果（分页元数据与包络的 `PageMeta` 同形）。 */
export interface ListMembersResult {
  readonly items: readonly MemberView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 写入 / 更新成员的入参（openapi `MemberUpsert`）。 */
export interface UpsertMemberInput {
  readonly user_id: string;
  readonly role: Role;
}

/** 移除成员的结果（openapi `removeMember` 的 `data`）。 */
export interface RemoveMemberResult {
  readonly id: string;
  readonly project_id: string;
  readonly user_id: string;
}

/** 落库记录 → 响应视图。 */
function toView(entry: MemberEntry): MemberView {
  return {
    id: entry.id,
    project_id: entry.project_id,
    user_id: entry.user_id,
    role: entry.role,
    created_at: entry.created_at,
  };
}

/** 列出项目成员。 */
export class ListMembersUseCase {
  constructor(private readonly members: MemberRepository) {}

  async execute(
    command: { readonly page: number; readonly page_size: number },
    ctx: RequestContext,
  ): Promise<ListMembersResult> {
    const result: MemberPage = await this.members.list(
      ctx,
      ctx.project_id,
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

/**
 * 写入或更新一个成员。
 *
 * 语义与 openapi 的 `upsertMember` 一致：成员由 IdP 侧同步后直接写入，
 * **没有邀请态**——所以这里是"有则改角色、无则建一条"。
 */
export class UpsertMemberUseCase {
  constructor(
    private readonly members: MemberRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(input: UpsertMemberInput, ctx: RequestContext): Promise<MemberView> {
    const existing = await this.members.find(ctx, ctx.project_id, input.user_id);

    // 什么都没改 → 不写审计、不写库（与 `project.update` / `environment.update` 同口径）。
    if (existing !== null && existing.role === input.role) {
      return toView(existing);
    }

    // 角色只能往下派（RP-10）。
    const actorRole = highestRole(ctx.roles);
    if (actorRole === undefined || !canAssignRole(actorRole, input.role)) {
      throw new PlatformError(ERROR_CODES.ROLE_FORBIDDEN, "不能把成员设为该角色", {
        required_action: "member:write",
        role: input.role,
        reason: "目标角色不得高于操作者自身，且 project_owner 只能经平台运营通道授予",
      });
    }

    // 最后一个 owner 不能被降级——否则项目**没有 owner**，也就没人能删它。
    if (existing !== null && existing.role === "project_owner") {
      const owners = await this.members.countOwners(ctx, ctx.project_id);
      if (owners <= 1) {
        throw new PlatformError(ERROR_CODES.CONFLICT, "不能移除项目最后一个 owner", {
          user_id: input.user_id,
          reason: "项目必须至少保留一个 project_owner",
        });
      }
    }

    const now = new Date().toISOString();
    const entry: MemberEntry = {
      id: existing?.id ?? newId("member"),
      tenant_id: ctx.tenant_id,
      project_id: ctx.project_id,
      user_id: input.user_id,
      role: input.role,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };

    const saved = await this.members.upsert(ctx, entry);

    if (existing === null) {
      await this.audit.record(ctx, {
        action: "member.add",
        resource_type: "member",
        resource_id: saved.id,
        detail: { user_id: saved.user_id, role: saved.role },
      });
    } else {
      await this.audit.record(ctx, {
        action: "member.role_change",
        resource_type: "member",
        resource_id: saved.id,
        detail: {
          user_id: saved.user_id,
          from_role: existing.role,
          to_role: saved.role,
        },
      });
    }

    return toView(saved);
  }
}

/** 移除一个成员。 */
export class RemoveMemberUseCase {
  constructor(
    private readonly members: MemberRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: { readonly user_id: string },
    ctx: RequestContext,
  ): Promise<RemoveMemberResult> {
    const existing = await this.members.find(ctx, ctx.project_id, command.user_id);
    if (existing === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "成员不存在", {
        user_id: command.user_id,
      });
    }

    // 最后一个 owner 不能被移除（同上）。
    if (existing.role === "project_owner") {
      const owners = await this.members.countOwners(ctx, ctx.project_id);
      if (owners <= 1) {
        throw new PlatformError(ERROR_CODES.CONFLICT, "不能移除项目最后一个 owner", {
          user_id: command.user_id,
          reason: "项目必须至少保留一个 project_owner",
        });
      }
    }

    const removed = await this.members.remove(ctx, ctx.project_id, command.user_id);
    if (removed === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "成员不存在", {
        user_id: command.user_id,
      });
    }

    await this.audit.record(ctx, {
      action: "member.remove",
      resource_type: "member",
      resource_id: removed,
      detail: { user_id: existing.user_id, role: existing.role },
    });

    return { id: removed, project_id: existing.project_id, user_id: existing.user_id };
  }
}
