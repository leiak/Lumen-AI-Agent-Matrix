/**
 * Guard 与装饰器测试。
 *
 * 覆盖的契约：
 *   - auth-security §2：认证 → 授权 7 步流水线的前两步在 Guard 里完成；
 *   - RP-03 / RP-11：`40004` 只表达 RBAC 判定失败，配额用 `40007`；
 *   - AS-03：凭据类型不得互相降级（`AllowPrincipalTypes`）；
 *   - C-10：`RequestContext` 必须在**任何业务代码之前**装配好。
 */

import { Controller, Get, INestApplication, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { ERROR_CODES } from "@agentvisor/protocol";
import type { ExecutionContext } from "@nestjs/common";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import { AllowPrincipalTypes, AuthGuard } from "../../src/interface/auth/auth.guard";
import { Ctx } from "../../src/interface/http/ctx.decorator";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { PermissionGuard, RequirePermission } from "../../src/interface/http/permission.guard";
import {
  FakeAuditSink,
  FakeAuthorizationRepository,
  principal,
  requestContext,
} from "../support/fakes";

/** 造一个只暴露 `getHandler` 与 `switchToHttp` 的 `ExecutionContext` 假实现。 */
function executionContext(handler: unknown, request: unknown): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
    }),
  } as unknown as ExecutionContext;
}

class PermissionProbe {
  @RequirePermission("agent:register")
  // `this: void` 声明"该方法不依赖 this"——测试里要把它当成普通函数值
  // 传给 `executionContext`，不声明的话 ESLint 的 unbound-method 会报错
  // （脱离对象后 `this` 会被重绑定）。
  handle(this: void): void {
    // 仅用于承载反射元数据。
  }
}

class PrincipalProbe {
  @AllowPrincipalTypes("agent_bootstrap", "user")
  handle(this: void): void {
    // 仅用于承载反射元数据。
  }
}

describe("PermissionGuard", () => {
  const audit = new FakeAuditSink();
  const guard = new PermissionGuard(audit);

  it("端点未声明权限点 → fail-closed（50001），不放行", async () => {
    const context = executionContext(() => undefined, { auth: { ctx: requestContext() } });
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ERROR_CODES.INTERNAL_ERROR,
    });
  });

  it("未认证 → 40002", async () => {
    const context = executionContext(PermissionProbe.prototype.handle, {});
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ERROR_CODES.UNAUTHENTICATED,
    });
  });

  it("角色具备权限点 → 放行", async () => {
    const context = executionContext(PermissionProbe.prototype.handle, {
      auth: { ctx: requestContext({ roles: ["project_owner"] }) },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it("角色不具备权限点 → 40004，且 details 带 required_action 与 role", async () => {
    const context = executionContext(PermissionProbe.prototype.handle, {
      auth: { ctx: requestContext({ roles: ["viewer"] }) },
    });
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ERROR_CODES.ROLE_FORBIDDEN,
      details: { required_action: "agent:register", role: "viewer" },
    });
  });

  it("判定失败先写审计再抛错（RP-12）：detail 恰好 5 个闭集键", async () => {
    const before = audit.events.length;
    const context = executionContext(PermissionProbe.prototype.handle, {
      auth: { ctx: requestContext({ roles: ["viewer"] }) },
      params: {},
    });
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ERROR_CODES.ROLE_FORBIDDEN,
    });
    expect(audit.events.length).toBe(before + 1);
    const event = audit.events[before]?.event;
    expect(event?.action).toBe("authorization.denied");
    expect(event?.resource_type).toBe("system");
    expect(Object.keys(event?.detail ?? {}).sort()).toEqual([
      "error_code",
      "required_permission",
      "role",
      "target_resource_id",
      "target_resource_type",
    ]);
    // `agent:register` 挂在智能体路径下 → 目标资源类型是 `agent`；
    // 该权限点不指向具体实例 → `target_resource_id` 为 `null`（闭集键不省略）。
    expect(event?.detail?.["target_resource_type"]).toBe("agent");
    expect(event?.detail?.["target_resource_id"]).toBeNull();
    expect(event?.detail?.["error_code"]).toBe(ERROR_CODES.ROLE_FORBIDDEN);
  });

  it("放行路径不写审计", async () => {
    const before = audit.events.length;
    const context = executionContext(PermissionProbe.prototype.handle, {
      auth: { ctx: requestContext({ roles: ["project_owner"] }) },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(audit.events.length).toBe(before);
  });
});

describe("AuthGuard", () => {
  function buildGuard(
    resolve: (
      headers: Record<string, string | string[] | undefined>,
    ) => Promise<ReturnType<typeof principal>>,
  ) {
    const resolver = { resolve };
    const authorization = new AuthorizationService(new FakeAuthorizationRepository());
    return new AuthGuard(resolver, authorization, new FakeAuditSink());
  }

  it("路径缺少 project_id → 10001", async () => {
    const guard = buildGuard(async () => principal());
    const context = executionContext(PrincipalProbe.prototype.handle, { headers: {}, params: {} });
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_PARAM,
    });
  });

  it("解析成功 → 装配 request.auth 与 ctx", async () => {
    const guard = buildGuard(async () => principal());
    const request: {
      headers: Record<string, string | string[] | undefined>;
      params?: Record<string, string | undefined>;
      requestMeta?: { trace_id: string; request_id: string };
      auth?: unknown;
    } = {
      headers: {},
      params: { project_id: "prj_x" },
      requestMeta: { trace_id: "tr_1", request_id: "req_1" },
    };
    const context = executionContext(PrincipalProbe.prototype.handle, request);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.auth).toBeDefined();
    const auth = request.auth as {
      ctx: { tenant_id: string; project_id: string; trace_id: string };
    };
    expect(auth.ctx.tenant_id).toBe("tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
    expect(auth.ctx.project_id).toBe("prj_x");
    expect(auth.ctx.trace_id).toBe("tr_1");
  });

  it("主体类型不被该端点接受 → 40002（禁止凭据互相降级）", async () => {
    const guard = buildGuard(async () => principal({ principal_type: "agent" }));
    const context = executionContext(PrincipalProbe.prototype.handle, {
      headers: {},
      params: { project_id: "prj_x" },
    });
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ERROR_CODES.UNAUTHENTICATED,
    });
  });

  it("没有 requestMeta 时 trace_id / request_id 为空串而不是 undefined", async () => {
    const guard = buildGuard(async () => principal());
    const request: {
      headers: Record<string, string | string[] | undefined>;
      params?: Record<string, string | undefined>;
      auth?: unknown;
    } = {
      headers: {},
      params: { project_id: "prj_x" },
    };
    const context = executionContext(PrincipalProbe.prototype.handle, request);
    await guard.canActivate(context);
    const auth = request.auth as { ctx: { trace_id: string; request_id: string } };
    expect(auth.ctx.trace_id).toBe("");
    expect(auth.ctx.request_id).toBe("");
  });
});

describe("@Ctx() 装饰器", () => {
  @Controller("probe")
  class ProbeController {
    @Get()
    handle(@Ctx() ctx: { tenant_id: string }): { tenant_id: string } {
      return ctx;
    }
  }

  @Module({ controllers: [ProbeController] })
  class ProbeModule {}

  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ProbeModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new PlatformExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("没有 AuthGuard 时取不到 ctx → 40002（不静默放行空上下文）", async () => {
    const response = await request(app.getHttpServer()).get("/probe").expect(401);
    expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    expect(response.body.data).toBeNull();
  });
});
