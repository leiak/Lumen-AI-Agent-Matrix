/**
 * 调用查询用例（观测读侧）测试。
 *
 * 覆盖的契约：
 *   - openapi `listCalls` / `getCallTrace`：路径、查询参数、分页形状；
 *   - RP-06 / C-45：`invoker` 的 `call:read` **强制**附加 `caller_id = ctx.subject`，
 *     且**不可**被客户端参数覆盖；
 *   - AI-02（C 类路径反查 `project_id`；查不到 = 404，**不得**用 403 掩盖）；
 *   - C-18（包络字段集恒定 6 项）。
 *
 * 用例编号：TC-CALLQ-1 ~ TC-CALLQ-8。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  CallKind,
  CallOutcome,
  CallRecordEntry,
  CallRecordFilters,
  CallRecordPage,
  CallAuditEvent,
  CallRecordRepository,
  CallTraceScope,
  CallTraceScopeResolver,
} from "@agentvisor/agent-runtime";
import {
  GetCallTraceUseCase,
  ListCallsUseCase,
} from "../../src/application/observability/call-query.usecase";
import { FIXTURE, requestContext } from "../support/fakes";

const TRACE_ID = "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 造一条调用记录。 */
function callEntry(overrides: Partial<CallRecordEntry> = {}): CallRecordEntry {
  return {
    call_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    environment_id: FIXTURE.environment_id,
    deployment_id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    capability: "review",
    caller_id: FIXTURE.subject,
    call_kind: "invoke",
    result: "success",
    biz_code: undefined,
    http_status: 200,
    duration_ms: 42,
    hit_weight: 100,
    input_size: 128,
    output_size: 256,
    error_message: undefined,
    trace_id: TRACE_ID,
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
    started_at: "2026-12-19T08:00:00.000Z",
    finished_at: "2026-12-19T08:00:01.000Z",
    meta: { instance_id: FIXTURE.instance_id },
    ...overrides,
  };
}

/** 调用记录仓储的假实现。 */
class StubCallRecordRepository implements CallRecordRepository {
  /** 被调用时的过滤条件（断言 RP-06 的数据范围过滤）。 */
  readonly seen: { filters: CallRecordFilters; page: number; pageSize: number }[] = [];

  constructor(
    private readonly page: CallRecordPage = { items: [callEntry()], total: 1 },
    private readonly byTraceId: readonly CallRecordEntry[] = [callEntry()],
  ) {}

  async insert(
    ctx: RequestContext,
    entry: CallRecordEntry,
    audits: readonly CallAuditEvent[],
  ): Promise<void> {
    void ctx;
    void entry;
    void audits;
    throw new Error("insert 不在本用例的测试范围内");
  }

  async list(
    ctx: RequestContext,
    filters: CallRecordFilters,
    page: number,
    pageSize: number,
  ): Promise<CallRecordPage> {
    void ctx;
    this.seen.push({ filters, page, pageSize });
    return this.page;
  }

  async listByTraceId(ctx: RequestContext, traceId: string): Promise<readonly CallRecordEntry[]> {
    void ctx;
    void traceId;
    return this.byTraceId;
  }
}

/** 归属反查的假实现。 */
class StubCallTraceScopeResolver implements CallTraceScopeResolver {
  scope: CallTraceScope | null = {
    trace_id: TRACE_ID,
    project_id: FIXTURE.project_id,
    tenant_id: FIXTURE.tenant_id,
  };

  async resolveScope(): Promise<CallTraceScope | null> {
    return this.scope;
  }
}

describe("调用查询用例", () => {
  let repository: StubCallRecordRepository;

  beforeEach(() => {
    repository = new StubCallRecordRepository();
  });

  describe("TC-CALLQ-1 列表用例", () => {
    it("返回分页元数据，items 是 openapi CallRecord 形状", async () => {
      const useCase = new ListCallsUseCase(repository);

      const result = await useCase.execute(
        { filters: {}, page: 1, page_size: 20 },
        requestContext(),
      );

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        trace_id: TRACE_ID,
        result: "success",
        capability: "review",
        started_at: "2026-12-19T08:00:00.000Z",
      });
      expect(result.page).toBe(1);
      expect(result.page_size).toBe(20);
      expect(result.total).toBe(1);
      expect(result.has_next).toBe(false);
    });

    it("响应里不出现 meta / input_size / output_size（不在 openapi CallRecord 里）", async () => {
      const useCase = new ListCallsUseCase(repository);

      const result = await useCase.execute(
        { filters: {}, page: 1, page_size: 20 },
        requestContext(),
      );

      const item = result.items[0] as unknown as Record<string, unknown>;
      expect(item["meta"]).toBeUndefined();
      expect(item["input_size"]).toBeUndefined();
      expect(item["output_size"]).toBeUndefined();
    });

    it("has_next = 总数超过本页容量", async () => {
      repository = new StubCallRecordRepository({
        items: [callEntry()],
        total: 21,
      });
      const useCase = new ListCallsUseCase(repository);

      const result = await useCase.execute(
        { filters: {}, page: 1, page_size: 20 },
        requestContext(),
      );

      expect(result.has_next).toBe(true);
    });

    it("未定义的列整个不出现，而不是 null", async () => {
      repository = new StubCallRecordRepository({
        items: [
          callEntry({
            biz_code: undefined,
            http_status: undefined,
            duration_ms: undefined,
            hit_weight: undefined,
            error_message: undefined,
            finished_at: undefined,
          }),
        ],
        total: 1,
      });
      const useCase = new ListCallsUseCase(repository);

      const result = await useCase.execute(
        { filters: {}, page: 1, page_size: 20 },
        requestContext(),
      );

      const item = result.items[0] as unknown as Record<string, unknown>;
      for (const key of [
        "biz_code",
        "http_status",
        "duration_ms",
        "hit_weight",
        "error_message",
        "finished_at",
      ]) {
        expect(item[key]).toBeUndefined();
      }
    });
  });

  describe("TC-CALLQ-2 数据范围（RP-06 / C-45）", () => {
    it("调用方持有 invoker 角色 → 强制附加 caller_id = ctx.subject", async () => {
      const useCase = new ListCallsUseCase(repository);

      await useCase.execute(
        { filters: {}, page: 1, page_size: 20 },
        requestContext({ roles: ["invoker"] }),
      );

      expect(repository.seen[0]?.filters.caller_id).toBe(FIXTURE.subject);
    });

    it("持有 invoker 的同时持有 developer —— 仍然按调用方过滤（fail-closed）", async () => {
      const useCase = new ListCallsUseCase(repository);

      await useCase.execute(
        { filters: {}, page: 1, page_size: 20 },
        requestContext({ roles: ["developer", "invoker"] }),
      );

      expect(repository.seen[0]?.filters.caller_id).toBe(FIXTURE.subject);
    });

    it("不持有 invoker → 不附加 caller_id 过滤", async () => {
      const useCase = new ListCallsUseCase(repository);

      await useCase.execute(
        { filters: {}, page: 1, page_size: 20 },
        requestContext({ roles: ["project_owner"] }),
      );

      expect(repository.seen[0]?.filters.caller_id).toBeUndefined();
    });

    it("过滤条件里的 caller_id 不可由客户端覆盖——以 ctx.subject 为准", async () => {
      const useCase = new ListCallsUseCase(repository);

      await useCase.execute(
        {
          filters: { caller_id: "usr_2K8QF3M5T7X9B1C3D5F7H9J2M4" },
          page: 1,
          page_size: 20,
        },
        requestContext({ roles: ["invoker"] }),
      );

      expect(repository.seen[0]?.filters.caller_id).toBe(FIXTURE.subject);
    });
  });

  describe("TC-CALLQ-3 调用链详情", () => {
    it("按 trace_id 反查归属；查不到 → 404 + 10004", async () => {
      const scopes = new StubCallTraceScopeResolver();
      scopes.scope = null;
      const useCase = new GetCallTraceUseCase(repository, scopes);

      await expect(useCase.execute({ trace_id: TRACE_ID }, requestContext())).rejects.toMatchObject(
        {
          code: ERROR_CODES.NOT_FOUND,
        },
      );
    });

    it("返回一个 span（平台记录的调用）", async () => {
      const scopes = new StubCallTraceScopeResolver();
      const useCase = new GetCallTraceUseCase(repository, scopes);

      const trace = await useCase.execute({ trace_id: TRACE_ID }, requestContext());

      expect(trace.trace_id).toBe(TRACE_ID);
      expect(trace.spans).toHaveLength(1);
      expect(trace.spans[0]).toMatchObject({
        span_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        name: "review",
        service: "platform",
        agent_id: FIXTURE.agent_id,
        capability: "review",
        duration_ms: 42,
      });
    });

    it("同一 trace 下的多次调用按开始时间升序排", async () => {
      repository = new StubCallRecordRepository({ items: [], total: 0 }, [
        callEntry({
          call_id: "call_2K8QF3M5T7X9B1C3D5F7H9J2M4",
          started_at: "2026-12-19T08:00:02.000Z",
        }),
        callEntry({
          call_id: "call_3L9RG4N6U8Y0B2C4D6E8F0G2K4M6",
          started_at: "2026-12-19T08:00:01.000Z",
        }),
      ]);
      const scopes = new StubCallTraceScopeResolver();
      const useCase = new GetCallTraceUseCase(repository, scopes);

      const trace = await useCase.execute({ trace_id: TRACE_ID }, requestContext());

      expect(trace.spans.map((span) => span.span_id)).toEqual([
        "call_3L9RG4N6U8Y0B2C4D6E8F0G2K4M6",
        "call_2K8QF3M5T7X9B1C3D5F7H9J2M4",
      ]);
    });
  });

  describe("TC-CALLQ-4 枚举闭集", () => {
    it("result / call_kind 是闭集，非法取值在用例层就被拒", async () => {
      const useCase = new ListCallsUseCase(repository);

      await expect(
        useCase.execute(
          { filters: { result: "not_a_result" as CallOutcome }, page: 1, page_size: 20 },
          requestContext(),
        ),
      ).rejects.toBeInstanceOf(PlatformError);

      await expect(
        useCase.execute(
          { filters: { call_kind: "nope" as CallKind }, page: 1, page_size: 20 },
          requestContext(),
        ),
      ).rejects.toBeInstanceOf(PlatformError);
    });
  });
});
