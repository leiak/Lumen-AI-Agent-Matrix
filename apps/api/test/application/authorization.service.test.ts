/**
 * 授权服务（请求上下文装配）测试。
 *
 * 覆盖的契约：
 *   - RP-03：只有 `user` 主体走 RBAC，其余主体走凭据鉴权路径；
 *   - AS-11：角色从 `project_members` 读（表是真源），不从 JWT claim 读；
 *   - auth-security §2 Step 6：项目不属于本租户 → `40003 TENANT_FORBIDDEN`；
 *   - auth-security §2 Step 4：不是项目成员 → `40001 PROJECT_FORBIDDEN`。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import { FakeAuthorizationRepository, FIXTURE, principal, requestContext } from "../support/fakes";

const IDENTITY = { trace_id: "tr_1", request_id: "req_1" };

describe("AuthorizationService.authorize —— user 主体", () => {
  it("成员 → ctx 带角色集合", async () => {
    const service = new AuthorizationService(
      new FakeAuthorizationRepository(["developer", "viewer"]),
    );
    const result = await service.authorize(principal(), FIXTURE.project_id, IDENTITY);
    expect(result.ctx.roles).toEqual(["developer", "viewer"]);
    expect(result.ctx.tenant_id).toBe(FIXTURE.tenant_id);
    expect(result.ctx.project_id).toBe(FIXTURE.project_id);
    expect(result.ctx.subject).toBe(FIXTURE.subject);
    expect(result.ctx.principal_type).toBe("user");
    expect(result.ctx.trace_id).toBe("tr_1");
    expect(result.ctx.request_id).toBe("req_1");
    expect(result.principal.subject).toBe(FIXTURE.subject);
  });

  it("不是项目成员 → 40001 PROJECT_FORBIDDEN", async () => {
    const service = new AuthorizationService(new FakeAuthorizationRepository([]));
    await expect(
      service.authorize(principal(), FIXTURE.project_id, IDENTITY),
    ).rejects.toMatchObject({
      code: ERROR_CODES.PROJECT_FORBIDDEN,
    });
  });
});

describe("AuthorizationService.authorize —— 凭据鉴权路径", () => {
  it("agent_bootstrap 主体：项目属于本租户 → 放行且不做 RBAC", async () => {
    const service = new AuthorizationService(
      new FakeAuthorizationRepository([], FIXTURE.tenant_id),
    );
    const result = await service.authorize(
      principal({ principal_type: "agent_bootstrap", subject: FIXTURE.credential_id }),
      FIXTURE.project_id,
      IDENTITY,
    );
    expect(result.ctx.roles).toEqual([]);
    expect(result.ctx.principal_type).toBe("agent_bootstrap");
  });

  it("项目不存在或属于别的租户 → 40003 TENANT_FORBIDDEN", async () => {
    const service = new AuthorizationService(
      new FakeAuthorizationRepository([], FIXTURE.other_tenant_id),
    );
    await expect(
      service.authorize(
        principal({ principal_type: "agent_bootstrap" }),
        FIXTURE.project_id,
        IDENTITY,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.TENANT_FORBIDDEN });
  });

  it("项目归属查不到（RLS 隐藏）→ 40003", async () => {
    const service = new AuthorizationService(new FakeAuthorizationRepository([], null));
    await expect(
      service.authorize(principal({ principal_type: "agent" }), FIXTURE.project_id, IDENTITY),
    ).rejects.toMatchObject({ code: ERROR_CODES.TENANT_FORBIDDEN });
  });
});

describe("AuthorizationService.hasPermission", () => {
  it("非 user 主体一律放行（权限来自持有的凭证，不做 RBAC）", () => {
    expect(
      AuthorizationService.hasPermission(
        requestContext({ principal_type: "agent", roles: [] }),
        "agent:register",
      ),
    ).toBe(true);
  });

  it("user 主体按角色矩阵判定", () => {
    expect(
      AuthorizationService.hasPermission(
        requestContext({ roles: ["project_owner"] }),
        "agent:register",
      ),
    ).toBe(true);
    expect(
      AuthorizationService.hasPermission(requestContext({ roles: ["viewer"] }), "agent:register"),
    ).toBe(false);
  });
});
