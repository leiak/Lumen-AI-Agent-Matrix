/**
 * 成员端点（接口层）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listMembers` / `upsertMember` /
 *     `removeMember` 与 `Member` / `MemberUpsert`；
 *   - `docs/contracts/api-index.md` §4 第 10 ~ 12 行（权限点、认证主体、分页）；
 *   - `docs/security/roles-permissions.md` §3 第 10 ~ 12 行与 §4.2 **RP-10**
 *     （角色只能往下派、`project_owner` 只能经平台运营通道授予）。
 *
 * ## 端点契约速览
 *
 * | operationId   | 路径                                                 | 权限点          |
 * | ------------- | ---------------------------------------------------- | --------------- |
 * | `listMembers` | `GET    /v1/projects/{project_id}/members`            | `member:read`   |
 * | `upsertMember`| `PUT    /v1/projects/{project_id}/members/{user_id}`  | `member:write`  |
 * | `removeMember`| `DELETE /v1/projects/{project_id}/members/{user_id}`  | `member:delete` |
 *
 * 三个端点都是 **A 类**路径（自带 `project_id`）。
 *
 * ## 为什么没有"邀请"这一步
 *
 * 成员由 IdP 侧同步后**直接写入**本表（openapi `upsertMember` 的描述：
 * "无邀请态"）。所以 `upsertMember` 是 PUT 语义——"有则改角色、无则建一条"，
 * 而不是"创建一条待接受的邀请"。
 *
 * ## 角色升级的边界在用例层，不在这里
 *
 * 接口层只判"角色取值合法吗"（闭集）；"这个角色**高不高于**操作者自身"
 * 是 **RP-10** 的业务规则，由 `UpsertMemberUseCase` 判——
 * 否则规则就会散落在接口层与用例层两处，迟早分叉。
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  ListMembersUseCase,
  RemoveMemberUseCase,
  UpsertMemberUseCase,
  type ListMembersResult,
  type MemberView,
  type RemoveMemberResult,
} from "../../application/projects/member.usecase";
import { ROLE_ORDER } from "../../domain/projects/member";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { parsePositiveInt, rejectUnknownKeys, requireEnumValue } from "../http/query";
import { requireObjectBody } from "./payload";

/** 分页默认值与上限（C-17）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** 成员列表允许的查询参数（其余一律拒）。 */
const LIST_QUERY_KEYS: readonly string[] = ["page", "page_size"];

/** 写入成员时请求体允许的字段（openapi `MemberUpsert`）。 */
const UPSERT_BODY_KEYS: readonly string[] = ["role"];

@Controller("v1/projects/:project_id/members")
export class MemberController {
  constructor(
    private readonly listUseCase: ListMembersUseCase,
    private readonly upsertUseCase: UpsertMemberUseCase,
    private readonly removeUseCase: RemoveMemberUseCase,
  ) {}

  /** 成员列表（分页）。 */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("member:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<ListMembersResult>> {
    rejectUnknownKeys(query, LIST_QUERY_KEYS, "未知查询参数");

    const page = parsePositiveInt(query["page"], "page", DEFAULT_PAGE);
    const pageSize = parsePositiveInt(
      query["page_size"],
      "page_size",
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );

    const result = await this.listUseCase.execute({ page, page_size: pageSize }, ctx);
    return successEnvelope<ListMembersResult>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 添加或更新成员角色（PUT 语义）。
   *
   * `user_id` 取自**路径**（OIDC `sub`，C-46），请求体里只有 `role`——
   * 这样调用方没有第二条路去改"改的是谁"。
   */
  @Put(":user_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("member:write")
  async upsert(
    @Ctx() ctx: RequestContext,
    @Param("user_id") userId: string,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<MemberView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    const record = requireObjectBody(body);
    rejectUnknownKeys(record, UPSERT_BODY_KEYS, "未知请求体字段");

    // `role` 是**必填**枚举（openapi `MemberUpsert.required: [role]`）——
    // 缺失即拒，不给默认值。
    const role = requireEnumValue(record["role"], "role", ROLE_ORDER);

    const result = await this.upsertUseCase.execute({ user_id: userId, role }, ctx);
    return successEnvelope<MemberView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 移除成员。
   *
   * 移除**最后一个 owner** → `10005 CONFLICT`（项目必须至少留一个 owner，
   * 否则没有人能删它，项目就成了谁都动不了的僵尸项目）。
   */
  @Delete(":user_id")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("member:delete")
  async remove(
    @Ctx() ctx: RequestContext,
    @Param("user_id") userId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<RemoveMemberResult>> {
    rejectUnknownKeys(query, [], "未知查询参数");

    const result = await this.removeUseCase.execute({ user_id: userId }, ctx);
    return successEnvelope<RemoveMemberResult>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}
