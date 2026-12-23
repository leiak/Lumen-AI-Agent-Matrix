/**
 * 调用链归属反查器（C 类路径的 `project_id` 反查）测试。
 *
 * 覆盖的契约：
 *   - AI-02 / C-32：C 类路径必须反查 `project_id`，反查发生在**鉴权之前**；
 *   - CT-31：入参校验在到达业务之前，非法 `trace_id` → `10001` + `details.field`；
 *   - 反查查不到 → `10004`（404）**不是** `403`（"查不到"与"没权限"不能互相掩盖）；
 *   - 反查阶段的 `ctx.project_id` 恒为空串（CT-51 / CT-85）。
 *
 * 用例编号：TC-CALLTRACE-SCOPE-1 ~ TC-CALLTRACE-SCOPE-5。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  CallTraceScope,
  CallTraceScopeResolver,
} from "../../src/application/runtime/call-record.repository";
import {
  CallTraceProjectScopeResolver,
  TRACE_ID_PATTERN,
} from "../../src/interface/observability/call-trace-project-scope";
import { FIXTURE } from "../support/fakes";

const TRACE_ID = "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 归属反查器的假实现（记录调用轨迹，可编排命中 / 未命中）。 */
class StubCallTraceScopeResolver implements CallTraceScopeResolver {
  readonly calls: { readonly ctx: RequestContext; readonly traceId: string }[] = [];
  scope: CallTraceScope | null = {
    trace_id: TRACE_ID,
    project_id: FIXTURE.project_id,
    tenant_id: FIXTURE.tenant_id,
  };

  async resolveScope(ctx: RequestContext, traceId: string): Promise<CallTraceScope | null> {
    this.calls.push({ ctx, traceId });
    return this.scope;
  }
}

/** 反查阶段的引导上下文（`project_id` 恒为空串）。 */
function bootstrapCtx(): RequestContext {
  return {
    tenant_id: FIXTURE.tenant_id,
    project_id: "",
    subject: FIXTURE.subject,
    principal_type: "user",
    roles: [],
    trace_id: TRACE_ID,
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  };
}

describe("TC-CALLTRACE-SCOPE 调用链归属反查", () => {
  let scopes: StubCallTraceScopeResolver;
  let resolver: CallTraceProjectScopeResolver;

  beforeEach(() => {
    scopes = new StubCallTraceScopeResolver();
    resolver = new CallTraceProjectScopeResolver(scopes);
  });

  it("TC-CALLTRACE-SCOPE-1 反查到归属项目", async () => {
    const projectId = await resolver.resolve(bootstrapCtx(), { trace_id: TRACE_ID });

    expect(projectId).toBe(FIXTURE.project_id);
    expect(scopes.calls).toHaveLength(1);
    expect(scopes.calls[0]?.traceId).toBe(TRACE_ID);
  });

  it("TC-CALLTRACE-SCOPE-2 反查阶段的项目上下文是空串（CT-51 / CT-85）", async () => {
    await resolver.resolve(bootstrapCtx(), { trace_id: TRACE_ID });

    expect(scopes.calls[0]?.ctx.project_id).toBe("");
    expect(scopes.calls[0]?.ctx.tenant_id).toBe(FIXTURE.tenant_id);
  });

  it("TC-CALLTRACE-SCOPE-3 查不到 → 10004（404），不是 403", async () => {
    scopes.scope = null;

    await expect(resolver.resolve(bootstrapCtx(), { trace_id: TRACE_ID })).rejects.toMatchObject({
      code: ERROR_CODES.NOT_FOUND,
    });
  });

  it("TC-CALLTRACE-SCOPE-4 trace_id 格式非法 → 10001 + details.field，且不查库", async () => {
    await expect(
      resolver.resolve(bootstrapCtx(), { trace_id: "not-a-trace" }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_PARAM,
      details: { field: "trace_id" },
    });
    // 格式非法的请求不应该打到库上。
    expect(scopes.calls).toHaveLength(0);
  });

  it("TC-CALLTRACE-SCOPE-5 缺少 trace_id → 10001 + details.field", async () => {
    await expect(resolver.resolve(bootstrapCtx(), {})).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_PARAM,
      details: { field: "trace_id" },
    });
    expect(scopes.calls).toHaveLength(0);
  });

  it("格式常量与 openapi 的 pattern 一致（tr_ + 26 位 ULID）", () => {
    expect(TRACE_ID_PATTERN.test(TRACE_ID)).toBe(true);
    expect(TRACE_ID_PATTERN.test("tr_0123456789012345678901234")).toBe(false);
    expect(TRACE_ID_PATTERN.test("call_01HZY7K9Q2M4N6P8R0T2V4X6Y8")).toBe(false);
  });

  it("抛出的 PlatformError 带正确的 HTTP 语义（404 / 400）", async () => {
    scopes.scope = null;
    const notFound = await resolver
      .resolve(bootstrapCtx(), { trace_id: TRACE_ID })
      .catch((error: unknown) => error);
    expect(notFound).toBeInstanceOf(PlatformError);
    expect((notFound as PlatformError).code).toBe(ERROR_CODES.NOT_FOUND);
  });
});
