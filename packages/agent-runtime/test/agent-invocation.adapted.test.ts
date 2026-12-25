/**
 * `AgentInvocationService` 在 **`adapted` 契约模式**下的行为测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-runtime.md` §3（内部 RPC 请求体）、§4（响应）、
 *     §7（超时口径）；
 *   - `docs/contracts/adapter-contract.md` §4（双模式差异）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md` §六（分流点）、
 *     §七（超时归属）。
 *
 * 用例编号：TC-ADAPTER-SVC-1 ~ TC-ADAPTER-SVC-7。
 *
 * ## 为什么这一层还要单独测
 *
 * 客户端测的是"发出去的形状对不对"，这里测的是"**平台侧的超时与分流口径对不对**"：
 * 生效超时必须落在 `options.timeout_ms`（不是调用方的原始选项），
 * `adapted` 与 `native` 必须共用同一段归一化与落记录逻辑。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { AgentInvocationService } from "../src/application/agent-invocation.service";
import {
  FakeAdaptedAgentInvoker,
  FakeCallRecordRepository,
  FakeInvocationTargetRepository,
  FakeOutboundAgentClient,
  FakeOutboundCredentialResolver,
  adaptedRoute,
  capabilityDeclarations,
} from "./support/fakes";

/** 一条请求上下文。 */
const ctx: RequestContext = {
  tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  subject: "usr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  principal_type: "user",
  roles: ["invoker"],
  trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
};

const AGENT_ID = "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const VERSION_ID = "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 组装一个"adapted 路由 + 替身"的测试台。 */
function buildService(options: { readonly withInvoker?: boolean } = {}): {
  readonly service: AgentInvocationService;
  readonly invoker: FakeAdaptedAgentInvoker;
  readonly targets: FakeInvocationTargetRepository;
  readonly calls: FakeCallRecordRepository;
} {
  const targets = new FakeInvocationTargetRepository();
  targets.candidates = { capable: [adaptedRoute()], enabled_count: 1, disabled_count: 0 };
  targets.capabilities.set(VERSION_ID, capabilityDeclarations());

  const invoker = new FakeAdaptedAgentInvoker();
  const calls = new FakeCallRecordRepository();

  const service = new AgentInvocationService(
    targets,
    new FakeOutboundCredentialResolver(),
    new FakeOutboundAgentClient(),
    calls,
    options.withInvoker === false ? undefined : invoker,
  );

  return { service, invoker, targets, calls };
}

describe("AgentInvocationService（adapted 模式）", () => {
  describe("TC-ADAPTER-SVC-1 内部 RPC 请求体", () => {
    it("携带 scope、runtime 快照与生效超时", async () => {
      const { service, invoker } = buildService();

      const resolved = await service.resolve(ctx, AGENT_ID, "review");
      await service.execute(ctx, resolved, {
        capability: "review",
        input: { text: "审阅" },
        call_kind: "invoke",
      });

      expect(invoker.requests).toHaveLength(1);
      const request = invoker.requests[0]!;
      expect(request.adapter).toBe("openai-compatible");
      expect(request.capability).toBe("review");
      expect(request.scope).toEqual({
        tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        environment: "dev",
        agent_name: "reviewer",
        agent_version: "1.0.0",
      });
      expect(request.runtime.base_url).toBe("http://agent.internal.example.com");
      expect(request.trace.trace_id).toBe(ctx.trace_id);
      expect(request.trace.traceparent).toBe(ctx.traceparent);
    });

    it("options.timeout_ms 是**平台侧算好的生效超时**，不是调用方的原始选项", async () => {
      const { service, invoker } = buildService();

      const resolved = await service.resolve(ctx, AGENT_ID, "review", { timeout_ms: 5_000 });
      await service.execute(ctx, resolved, {
        capability: "review",
        input: { text: "审阅" },
        // 调用方给的更小值——生效超时应当取 min 后的 5000。
        timeout_ms: 5_000,
        call_kind: "invoke",
      });

      expect(invoker.requests[0]!.options.timeout_ms).toBe(5_000);
      expect(invoker.requests[0]!.runtime.timeout_ms).toBe(30_000);
    });
  });

  describe("TC-ADAPTER-SVC-2 未接入宿主", () => {
    it("没有装配 adapted 端口时一律 20015", async () => {
      const { service } = buildService({ withInvoker: false });

      const resolved = await service.resolve(ctx, AGENT_ID, "review");
      const error = await service
        .execute(ctx, resolved, { capability: "review", input: {}, call_kind: "invoke" })
        .then(
          () => null,
          (reason: unknown) => reason,
        );

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.CONTRACT_MODE_UNSUPPORTED);
    });
  });

  describe("TC-ADAPTER-SVC-3 未声明 Profile", () => {
    it("adapted 部署缺少 runtime.adapter 时报 20015", async () => {
      const { service, targets } = buildService();
      targets.candidates = {
        capable: [adaptedRoute({ adapter_id: "" })],
        enabled_count: 1,
        disabled_count: 0,
      };

      const resolved = await service.resolve(ctx, AGENT_ID, "review");
      const error = await service
        .execute(ctx, resolved, { capability: "review", input: {}, call_kind: "invoke" })
        .then(
          () => null,
          (reason: unknown) => reason,
        );

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.CONTRACT_MODE_UNSUPPORTED);
    });
  });

  describe("TC-ADAPTER-SVC-4 凭证不可用", () => {
    it("出向凭证缺失时抛 20003（不被翻译成 50002）", async () => {
      const targets = new FakeInvocationTargetRepository();
      targets.candidates = {
        capable: [adaptedRoute({ auth_type: "api_key" })],
        enabled_count: 1,
        disabled_count: 0,
      };
      targets.capabilities.set(VERSION_ID, capabilityDeclarations());

      const credentials = new FakeOutboundCredentialResolver();
      credentials.auth = null;

      const service = new AgentInvocationService(
        targets,
        credentials,
        new FakeOutboundAgentClient(),
        new FakeCallRecordRepository(),
        new FakeAdaptedAgentInvoker(),
      );

      const resolved = await service.resolve(ctx, AGENT_ID, "review");
      const error = await service
        .execute(ctx, resolved, { capability: "review", input: {}, call_kind: "invoke" })
        .then(
          () => null,
          (reason: unknown) => reason,
        );

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
    });
  });

  describe("TC-ADAPTER-SVC-5 宿主业务错误", () => {
    it("宿主包络里的业务码原样抛出，且记为 biz_error", async () => {
      const { service, invoker, calls } = buildService();
      invoker.response = {
        status: 400,
        body: JSON.stringify({
          code: ERROR_CODES.INVALID_PARAM,
          message: "入参不合法",
          data: null,
          trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
          timestamp: "2026-12-25T10:00:00Z",
        }),
        elapsed_ms: 5,
      };

      const resolved = await service.resolve(ctx, AGENT_ID, "review");
      const error = await service
        .execute(ctx, resolved, { capability: "review", input: {}, call_kind: "invoke" })
        .then(
          () => null,
          (reason: unknown) => reason,
        );

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(calls.entries).toHaveLength(1);
      expect(calls.entries[0]!.result).toBe("biz_error");
    });
  });

  describe("TC-ADAPTER-SVC-6 流式调用", () => {
    it("adapted 路由走宿主的 openStream，事件原样透出", async () => {
      const { service, invoker } = buildService();
      invoker.streamEvents = [
        { event: "start", data: { seq: 1 } },
        { event: "delta", data: { seq: 2, text: "审" } },
      ];

      const resolved = await service.resolve(ctx, AGENT_ID, "review");
      const stream = await service.openStream(ctx, resolved, {
        capability: "review",
        input: {},
        call_kind: "invoke",
      });

      const events: { event: string; data: Record<string, unknown> }[] = [];
      for await (const event of stream) {
        events.push(event);
      }

      expect(events.map((event) => event.event)).toEqual(["start", "delta"]);
      expect(invoker.requests[0]!.options.stream).toBe(true);
    });
  });

  describe("TC-ADAPTER-SVC-7 调用记录", () => {
    it("adapted 模式同样写 call_records（与 native 对称）", async () => {
      const { service, calls } = buildService();

      const resolved = await service.resolve(ctx, AGENT_ID, "review");
      const outcome = await service.execute(ctx, resolved, {
        capability: "review",
        input: { text: "审阅" },
        call_kind: "invoke",
      });

      expect(calls.entries).toHaveLength(1);
      expect(calls.entries[0]!.result).toBe("success");
      expect(calls.entries[0]!.meta["contract_mode"]).toBe("adapted");
      expect(outcome.data).toEqual({ ok: true });
    });
  });
});
