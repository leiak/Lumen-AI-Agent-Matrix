/**
 * 成员用例测试（项目切片）。
 *
 * 覆盖的契约：
 *   - `docs/contracts/openapi.yaml` 的 `listMembers` / `upsertMember` /
 *     `removeMember` 与 `Member` / `MemberUpsert`；
 *   - `docs/security/roles-permissions.md` §3 第 10 ~ 12 行（`member:*` 权限点）、
 *     §4.2 **RP-10**（角色只能往下派、`project_owner` 只能经平台运营通道授予）；
 *   - `docs/platform/audit-events.md` §5（`member.add` / `member.role_change` /
 *     `member.remove`）与 §6（`member.*` 的 detail 键集合）；
 *   - AS-11：`project_members` 是 RBAC 的真源。
 *
 * 用例编号：TC-MEMBER-1 ~ TC-MEMBER-12。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import type {
  MemberEntry,
  MemberPage,
  MemberRepository,
} from "../../src/application/projects/member.repository";
import {
  ListMembersUseCase,
  RemoveMemberUseCase,
  UpsertMemberUseCase,
} from "../../src/application/projects/member.usecase";
import { FakeAuditSink, FIXTURE, requestContext } from "../support/fakes";

const MEMBER_ID = "mb_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const OTHER_USER_ID = "usr_2K8QF3M5T7X9B1C3D5F7H9J2M4";

/** 造一个成员记录。 */
function memberEntry(overrides: Partial<MemberEntry> = {}): MemberEntry {
  return {
    id: MEMBER_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    user_id: FIXTURE.subject,
    role: "viewer",
    created_at: "2026-12-19T08:00:00.000Z",
    updated_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

/** 成员仓储的假实现。 */
class StubMemberRepository implements MemberRepository {
  readonly upserted: MemberEntry[] = [];
  readonly removed: string[] = [];
  ownerCount = 2;

  constructor(
    private readonly page: MemberPage = { items: [memberEntry()], total: 1 },
    private readonly existing: MemberEntry | null = memberEntry(),
  ) {}

  async list(
    ctx: RequestContext,
    projectId: string,
    page: number,
    pageSize: number,
  ): Promise<MemberPage> {
    void ctx;
    void projectId;
    void page;
    void pageSize;
    return this.page;
  }

  async find(ctx: RequestContext, projectId: string, userId: string): Promise<MemberEntry | null> {
    void ctx;
    void projectId;
    return this.existing?.user_id === userId ? this.existing : null;
  }

  async upsert(ctx: RequestContext, entry: MemberEntry): Promise<MemberEntry> {
    void ctx;
    this.upserted.push(entry);
    return entry;
  }

  async remove(ctx: RequestContext, projectId: string, userId: string): Promise<string | null> {
    void ctx;
    void projectId;
    if (this.existing === null || this.existing.user_id !== userId) {
      return null;
    }
    this.removed.push(userId);
    return this.existing.id;
  }

  async countOwners(ctx: RequestContext, projectId: string): Promise<number> {
    void ctx;
    void projectId;
    return this.ownerCount;
  }
}

describe("成员用例", () => {
  const ctx = requestContext({ roles: ["project_admin"] });

  describe("TC-MEMBER-1 ~ 2 成员列表", () => {
    it("TC-MEMBER-1 返回条目与分页元数据", async () => {
      const useCase = new ListMembersUseCase(new StubMemberRepository());

      const result = await useCase.execute({ page: 1, page_size: 20 }, ctx);

      expect(result.items).toHaveLength(1);
      expect(result.items[0]!.user_id).toBe(FIXTURE.subject);
      expect(result.total).toBe(1);
      expect(result.has_next).toBe(false);
    });

    it("TC-MEMBER-2 has_next 由 total 与分页算出", async () => {
      const useCase = new ListMembersUseCase(
        new StubMemberRepository({ items: [memberEntry()], total: 3 }),
      );

      const result = await useCase.execute({ page: 1, page_size: 2 }, ctx);

      expect(result.has_next).toBe(true);
    });
  });

  describe("TC-MEMBER-3 ~ 8 写入成员", () => {
    it("TC-MEMBER-3 新增成员 → 写 member.add 审计", async () => {
      const repository = new StubMemberRepository({ items: [], total: 0 }, null);
      const audit = new FakeAuditSink();
      const useCase = new UpsertMemberUseCase(repository, audit);

      const result = await useCase.execute({ user_id: OTHER_USER_ID, role: "developer" }, ctx);

      expect(result.user_id).toBe(OTHER_USER_ID);
      expect(result.role).toBe("developer");
      expect(repository.upserted).toHaveLength(1);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("member.add");
      expect(audit.events[0]!.event.detail).toEqual({
        user_id: OTHER_USER_ID,
        role: "developer",
      });
    });

    it("TC-MEMBER-4 改角色 → 写 member.role_change 审计（from_role / to_role）", async () => {
      const repository = new StubMemberRepository();
      const audit = new FakeAuditSink();
      const useCase = new UpsertMemberUseCase(repository, audit);

      await useCase.execute({ user_id: FIXTURE.subject, role: "operator" }, ctx);

      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("member.role_change");
      expect(audit.events[0]!.event.detail).toEqual({
        user_id: FIXTURE.subject,
        from_role: "viewer",
        to_role: "operator",
      });
    });

    it("TC-MEMBER-5 角色没变 → 不写库、不写审计", async () => {
      const repository = new StubMemberRepository();
      const audit = new FakeAuditSink();
      const useCase = new UpsertMemberUseCase(repository, audit);

      const result = await useCase.execute({ user_id: FIXTURE.subject, role: "viewer" }, ctx);

      expect(result.role).toBe("viewer");
      expect(repository.upserted).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("TC-MEMBER-6 授予 project_owner → 40004（owner 只能经平台运营通道）", async () => {
      const repository = new StubMemberRepository({ items: [], total: 0 }, null);
      const audit = new FakeAuditSink();
      const useCase = new UpsertMemberUseCase(repository, audit);

      await expect(
        useCase.execute({ user_id: OTHER_USER_ID, role: "project_owner" }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.ROLE_FORBIDDEN });
      expect(repository.upserted).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("TC-MEMBER-7 赋比操作者更高的角色 → 40004（RP-10：角色只能往下派）", async () => {
      const repository = new StubMemberRepository({ items: [], total: 0 }, null);
      const useCase = new UpsertMemberUseCase(repository, new FakeAuditSink());
      // 操作者自己是 `project_admin`，不能把别人提成 `project_owner`。
      const ownerCtx = requestContext({ roles: ["project_admin"] });

      await expect(
        useCase.execute({ user_id: OTHER_USER_ID, role: "project_owner" }, ownerCtx),
      ).rejects.toMatchObject({ code: ERROR_CODES.ROLE_FORBIDDEN });
      expect(repository.upserted).toHaveLength(0);
    });

    it("TC-MEMBER-8 降级最后一个 owner → 10005（项目必须至少留一个 owner）", async () => {
      const repository = new StubMemberRepository(
        { items: [], total: 0 },
        memberEntry({ role: "project_owner" }),
      );
      repository.ownerCount = 1;
      const audit = new FakeAuditSink();
      const useCase = new UpsertMemberUseCase(repository, audit);
      const ownerCtx = requestContext({ roles: ["project_owner"] });

      await expect(
        useCase.execute({ user_id: FIXTURE.subject, role: "viewer" }, ownerCtx),
      ).rejects.toMatchObject({ code: ERROR_CODES.CONFLICT });
      expect(repository.upserted).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });
  });

  describe("TC-MEMBER-9 ~ 12 移除成员", () => {
    it("TC-MEMBER-9 移除成员 → 写 member.remove 审计", async () => {
      const repository = new StubMemberRepository();
      const audit = new FakeAuditSink();
      const useCase = new RemoveMemberUseCase(repository, audit);

      const result = await useCase.execute({ user_id: FIXTURE.subject }, ctx);

      expect(result.user_id).toBe(FIXTURE.subject);
      expect(result.id).toBe(MEMBER_ID);
      expect(repository.removed).toEqual([FIXTURE.subject]);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("member.remove");
      expect(audit.events[0]!.event.detail).toEqual({
        user_id: FIXTURE.subject,
        role: "viewer",
      });
    });

    it("TC-MEMBER-10 成员不存在 → 10004", async () => {
      const useCase = new RemoveMemberUseCase(
        new StubMemberRepository({ items: [], total: 0 }, null),
        new FakeAuditSink(),
      );

      await expect(useCase.execute({ user_id: FIXTURE.subject }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
      });
    });

    it("TC-MEMBER-11 移除最后一个 owner → 10005", async () => {
      const repository = new StubMemberRepository(
        { items: [], total: 0 },
        memberEntry({ role: "project_owner" }),
      );
      repository.ownerCount = 1;
      const audit = new FakeAuditSink();
      const useCase = new RemoveMemberUseCase(repository, audit);
      const ownerCtx = requestContext({ roles: ["project_owner"] });

      await expect(useCase.execute({ user_id: FIXTURE.subject }, ownerCtx)).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
      });
      expect(repository.removed).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("TC-MEMBER-12 角色集合为空 → 40004（没有身份就没有授权）", async () => {
      const useCase = new UpsertMemberUseCase(
        new StubMemberRepository({ items: [], total: 0 }, null),
        new FakeAuditSink(),
      );
      const noRoleCtx = requestContext({ roles: [] as readonly Role[] });

      await expect(
        useCase.execute({ user_id: OTHER_USER_ID, role: "developer" }, noRoleCtx),
      ).rejects.toMatchObject({ code: ERROR_CODES.ROLE_FORBIDDEN });
    });
  });
});
