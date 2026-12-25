/**
 * 适配运行时**应用层**测试：注册表、执行服务、流服务。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-contract.md` §3.2（注册表与注册函数）
 *   - §3.3（运行期拦截）
 *   - §3.4（多版本并存）
 *   - §7.1（调用阶段）
 *   - §7.2（超时动作）
 *   - §7.3（取消信号透传：`AbortError` 不得被包装成 `30004`）
 *
 * 用例编号：TC-ADAPTER-REG-1 ~ TC-ADAPTER-REG-2、TC-ADAPTER-EXEC-1 ~ TC-ADAPTER-EXEC-4、
 * TC-ADAPTER-STREAM-1 ~ TC-ADAPTER-STREAM-2。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  AdapterExecutionService,
  AdapterStreamService,
  createAdapterRegistry,
  registerAdapterProfile,
  type Adapter,
  type AdapterContext,
  type AdapterProfile,
  type AdapterRequest,
  type AdapterResponse,
  type AdapterStreamEvent,
} from "../src";

import { FakeAdapter, makeContext, makeRequest } from "./support/fakes";

/** 造一个能力齐备的 Profile。 */
function makeProfile(overrides: Partial<AdapterProfile> = {}): AdapterProfile {
  return {
    id: "demo-profile",
    version: "1.0.0",
    display_name: "演示 Profile",
    capabilities: {
      invoke: true,
      stream: true,
      async_task: true,
      cancel: true,
      health: true,
    },
    ...overrides,
  };
}

/** 造一个成功的响应。 */
function okResponse(ctx: AdapterContext): AdapterResponse {
  return {
    envelope: {
      code: ERROR_CODES.OK,
      message: "success",
      data: { answer: 42 },
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
      timestamp: "2026-12-25T00:00:00.000Z",
    },
    elapsed_ms: 3,
  };
}

/** 造一个"挂住直到被中止"的 Adapter。 */
function hangingAdapter(): Adapter {
  return new FakeAdapter((_req: AdapterRequest, ctx: AdapterContext) => {
    return new Promise<AdapterResponse>((_resolve, reject) => {
      ctx.signal?.addEventListener(
        "abort",
        () => {
          reject(new Error("aborted"));
        },
        { once: true },
      );
    });
  });
}

/** 造一个产出固定事件流的 Adapter。 */
function streamingAdapter(events: AdapterStreamEvent[]): Adapter {
  return {
    invoke: async (_req, ctx) => okResponse(ctx),
    invokeStream: () =>
      (async function* () {
        for (const event of events) {
          yield event;
        }
      })(),
    cancelTask: async () => {
      // 静默成功。
    },
    healthProbe: async () => ({ healthy: true }),
  };
}

describe("适配运行时应用层", () => {
  describe("TC-ADAPTER-REG-1 注册与查找（§3.2）", () => {
    it("注册后可按 id、精确版本与实现查找", () => {
      const registry = createAdapterRegistry();
      const profile = makeProfile();
      const adapter = new FakeAdapter((_req, ctx) => okResponse(ctx));
      const registration = registry.register(profile, adapter);

      expect(registry.get("demo-profile")).toEqual(profile);
      expect(registry.getVersion("demo-profile", "1.0.0")).toEqual(profile);
      expect(registry.getAdapter("demo-profile", "1.0.0")).toBe(adapter);
      expect(registry.list()).toHaveLength(1);
      expect(registration.profile).toEqual(profile);
    });

    it("未注册的标识查不到", () => {
      const registry = createAdapterRegistry();
      expect(registry.get("nope")).toBeUndefined();
      expect(registry.getVersion("nope", "1.0.0")).toBeUndefined();
      expect(registry.getAdapter("nope")).toBeUndefined();
    });

    it("注销后查不到", () => {
      const registry = createAdapterRegistry();
      const registration = registry.register(
        makeProfile(),
        new FakeAdapter((_r, ctx) => okResponse(ctx)),
      );
      registration.unregister();
      expect(registry.get("demo-profile")).toBeUndefined();
    });
  });

  describe("TC-ADAPTER-REG-2 注册约束（§3.2 / §3.4）", () => {
    it("重复注册同一 id@version 抛错", () => {
      const registry = createAdapterRegistry();
      registry.register(makeProfile(), new FakeAdapter((_r, ctx) => okResponse(ctx)));
      expect(() =>
        registry.register(makeProfile(), new FakeAdapter((_r, ctx) => okResponse(ctx))),
      ).toThrow(/重复注册/);
    });

    it("非法标识抛错", () => {
      const registry = createAdapterRegistry();
      expect(() =>
        registry.register(
          makeProfile({ id: "BAD" }),
          new FakeAdapter((_r, ctx) => okResponse(ctx)),
        ),
      ).toThrow(/非法 adapter profile 标识/);
    });

    it("未实现 invoke 的适配器抛错", () => {
      const registry = createAdapterRegistry();
      const broken = { cancelTask: async () => undefined } as unknown as Adapter;
      expect(() => registry.register(makeProfile(), broken)).toThrow(/必须实现 invoke/);
    });

    it("多版本并存时取版本号最高的那个", () => {
      const registry = createAdapterRegistry();
      const older = new FakeAdapter((_r, ctx) => okResponse(ctx));
      const newer = new FakeAdapter((_r, ctx) => okResponse(ctx));
      registry.register(makeProfile({ version: "1.2.0" }), older);
      registry.register(makeProfile({ version: "1.10.0" }), newer);
      expect(registry.get("demo-profile")?.version).toBe("1.10.0");
      expect(registry.getAdapter("demo-profile")).toBe(newer);
      expect(registry.getAdapter("demo-profile", "1.2.0")).toBe(older);
    });

    it("registerAdapterProfile 走默认注册表的同一套约束", () => {
      const registry = createAdapterRegistry();
      const adapter = new FakeAdapter((_r, ctx) => okResponse(ctx));
      registerAdapterProfile(makeProfile({ id: "explicit-profile" }), adapter, registry);
      expect(registry.get("explicit-profile")).toBeDefined();
      expect(() =>
        registerAdapterProfile(makeProfile({ id: "explicit-profile" }), adapter, registry),
      ).toThrow(/重复注册/);
    });
  });

  describe("TC-ADAPTER-EXEC-1 运行期拦截（§3.3）", () => {
    it("Profile 未注册时抛错", async () => {
      const service = new AdapterExecutionService(createAdapterRegistry());
      await expect(
        service.execute({
          profile_id: "missing",
          request: makeRequest(),
          context: makeContext(),
        }),
      ).rejects.toThrow(/未注册/);
    });

    it("能力闸门不通过时返回失败包络（30007）", async () => {
      const registry = createAdapterRegistry();
      registry.register(
        makeProfile({
          capabilities: {
            invoke: true,
            stream: false,
            async_task: true,
            cancel: true,
            health: true,
          },
        }),
        new FakeAdapter((_r, ctx) => okResponse(ctx)),
      );
      const service = new AdapterExecutionService(registry);
      const outcome = await service.execute({
        profile_id: "demo-profile",
        request: makeRequest({ options: { stream: true, async: false } }),
        context: makeContext(),
      });
      expect(outcome.status).toBe("failed");
      if (outcome.status === "failed") {
        expect(outcome.envelope.code).toBe(ERROR_CODES.STREAM_UNSUPPORTED);
        expect(outcome.envelope.data).toBeNull();
      }
    });
  });

  describe("TC-ADAPTER-EXEC-2 成功与失败归一化（§7.1）", () => {
    it("成功时返回 succeeded 与包络", async () => {
      const registry = createAdapterRegistry();
      registry.register(makeProfile(), new FakeAdapter((_r, ctx) => okResponse(ctx)));
      const service = new AdapterExecutionService(registry);
      const outcome = await service.execute({
        profile_id: "demo-profile",
        request: makeRequest(),
        context: makeContext(),
      });
      expect(outcome.status).toBe("succeeded");
      if (outcome.status === "succeeded") {
        expect(outcome.envelope.code).toBe(ERROR_CODES.OK);
        expect(outcome.envelope.data).toEqual({ answer: 42 });
        expect(outcome.elapsed_ms).toBe(3);
      }
    });

    it("适配器抛出的未分类异常收敛成 30004", async () => {
      const registry = createAdapterRegistry();
      registry.register(
        makeProfile(),
        new FakeAdapter(() => {
          throw new Error("boom");
        }),
      );
      const service = new AdapterExecutionService(registry);
      const outcome = await service.execute({
        profile_id: "demo-profile",
        request: makeRequest(),
        context: makeContext(),
      });
      expect(outcome.status).toBe("failed");
      if (outcome.status === "failed") {
        expect(outcome.envelope.code).toBe(ERROR_CODES.ADAPTER_ERROR);
        expect(outcome.envelope.details?.["reason"]).toBe("boom");
        expect(outcome.envelope.details?.["adapter_type"]).toBe("demo-profile");
      }
    });
  });

  describe("TC-ADAPTER-EXEC-3 超时（§7.2）", () => {
    it("超过生效超时后构造 30002", async () => {
      const registry = createAdapterRegistry();
      registry.register(makeProfile(), hangingAdapter());
      const service = new AdapterExecutionService(registry);
      const outcome = await service.execute({
        profile_id: "demo-profile",
        request: makeRequest(),
        context: makeContext({
          timeout_ms: 100,
          runtime: {
            protocol: "https",
            base_url: "https://upstream.example.com",
            invoke_path: "/invoke",
            health_path: "/healthz",
            streaming: false,
            async_task: false,
            timeout_ms: 100,
          },
        }),
      });
      expect(outcome.status).toBe("failed");
      if (outcome.status === "failed") {
        expect(outcome.envelope.code).toBe(ERROR_CODES.AGENT_TIMEOUT);
        expect(outcome.envelope.details?.["timeout_ms"]).toBe(100);
      }
    });
  });

  describe("TC-ADAPTER-EXEC-4 取消不是错误（§7.3）", () => {
    it("调用方取消时状态为 canceled，且不构造 30004 包络", async () => {
      const registry = createAdapterRegistry();
      registry.register(makeProfile(), hangingAdapter());
      const service = new AdapterExecutionService(registry);
      const controller = new AbortController();
      const context = makeContext({ signal: controller.signal });
      const pending = service.execute({
        profile_id: "demo-profile",
        request: makeRequest(),
        context,
      });
      controller.abort();
      const outcome = await pending;
      expect(outcome.status).toBe("canceled");
      expect("envelope" in outcome).toBe(false);
    });
  });

  describe("TC-ADAPTER-STREAM-1 能力闸门与序列", () => {
    it("闸门不通过时返回 start + error(30007) 的流", async () => {
      const registry = createAdapterRegistry();
      registry.register(
        makeProfile({
          capabilities: {
            invoke: true,
            stream: false,
            async_task: true,
            cancel: true,
            health: true,
          },
        }),
        streamingAdapter([]),
      );
      const service = new AdapterStreamService(registry);
      const outcome = await service.openStream({
        profile_id: "demo-profile",
        request: makeRequest(),
        context: makeContext(),
      });
      const events: AdapterStreamEvent[] = [];
      for await (const event of outcome.events) {
        events.push(event);
      }
      expect(events[0]?.event).toBe("start");
      expect(events[events.length - 1]?.event).toBe("error");
      expect(events[events.length - 1]?.data.code).toBe(ERROR_CODES.STREAM_UNSUPPORTED);
    });

    it("正常流被重排为 start → delta(seq 从 1) → end", async () => {
      const registry = createAdapterRegistry();
      registry.register(
        makeProfile(),
        streamingAdapter([
          { event: "delta", data: { trace_id: "tr_1", span_id: "sp_1", content: "a" } },
          { event: "delta", data: { trace_id: "tr_1", span_id: "sp_1", content: "b" } },
          { event: "end", data: { trace_id: "tr_1", span_id: "sp_1" } },
        ]),
      );
      const service = new AdapterStreamService(registry);
      const outcome = await service.openStream({
        profile_id: "demo-profile",
        request: makeRequest(),
        context: makeContext(),
      });
      const events: AdapterStreamEvent[] = [];
      for await (const event of outcome.events) {
        events.push(event);
      }
      expect(events.map((event) => event.event)).toEqual(["start", "delta", "delta", "end"]);
      expect(events[1]?.data.seq).toBe(1);
      expect(events[2]?.data.seq).toBe(2);
      expect(outcome.span_id.startsWith("sp_")).toBe(true);
    });
  });

  describe("TC-ADAPTER-STREAM-2 中止的收尾（§7.2 / §7.3）", () => {
    it("调用方取消时收尾为 end，不产生 30004", async () => {
      const registry = createAdapterRegistry();
      const aborting: Adapter = {
        invoke: async (_req, ctx) => okResponse(ctx),
        invokeStream: (_req, _ctx) =>
          (async function* () {
            yield { event: "delta", data: { trace_id: "tr_1", span_id: "sp_1", content: "a" } };
            // 挂住直到被中止——模拟一个"不响应 abort 的"上游。
            await new Promise<void>(() => {
              // 故意不 resolve：平台不能被它拖住。
            });
          })(),
        cancelTask: async () => undefined,
        healthProbe: async () => ({ healthy: true }),
      };
      registry.register(makeProfile(), aborting);
      const service = new AdapterStreamService(registry);
      const controller = new AbortController();
      const context = makeContext({ signal: controller.signal });
      const outcome = await service.openStream({
        profile_id: "demo-profile",
        request: makeRequest(),
        context,
      });
      const events: AdapterStreamEvent[] = [];
      for await (const event of outcome.events) {
        events.push(event);
        if (events.length === 1) {
          controller.abort();
        }
      }
      const last = events[events.length - 1];
      expect(last?.event).toBe("end");
      expect(events.some((event) => event.data.code === ERROR_CODES.ADAPTER_ERROR)).toBe(false);
    });

    it("超时收尾为 error(30002)", async () => {
      const registry = createAdapterRegistry();
      const hanging: Adapter = {
        invoke: async (_req, ctx) => okResponse(ctx),
        // 一个"永不产出任何事件、也永不结束"的上游：平台的超时必须自己生效。
        invokeStream: (_req, _ctx) => ({
          [Symbol.asyncIterator](): AsyncIterator<AdapterStreamEvent> {
            return {
              next: () =>
                new Promise<IteratorResult<AdapterStreamEvent>>(() => {
                  // 故意不 resolve。
                }),
            };
          },
        }),
        cancelTask: async () => undefined,
        healthProbe: async () => ({ healthy: true }),
      };
      registry.register(makeProfile(), hanging);
      const service = new AdapterStreamService(registry);
      const outcome = await service.openStream({
        profile_id: "demo-profile",
        request: makeRequest({ options: { stream: true, async: false, timeout_ms: 50 } }),
        context: makeContext({
          timeout_ms: 50,
          runtime: {
            protocol: "https",
            base_url: "https://upstream.example.com",
            invoke_path: "/invoke",
            health_path: "/healthz",
            streaming: true,
            async_task: false,
            timeout_ms: 50,
          },
        }),
      });
      const events: AdapterStreamEvent[] = [];
      for await (const event of outcome.events) {
        events.push(event);
      }
      const last = events[events.length - 1];
      expect(last?.event).toBe("error");
      expect(last?.data.code).toBe(ERROR_CODES.AGENT_TIMEOUT);
    });

    it("上游抛未分类异常时收尾为 error(30004)", async () => {
      const registry = createAdapterRegistry();
      const broken: Adapter = {
        invoke: async (_req, ctx) => okResponse(ctx),
        invokeStream: () =>
          (async function* () {
            yield { event: "delta", data: { trace_id: "tr_1", span_id: "sp_1", content: "a" } };
            throw new Error("upstream boom");
          })(),
        cancelTask: async () => undefined,
        healthProbe: async () => ({ healthy: true }),
      };
      registry.register(makeProfile(), broken);
      const service = new AdapterStreamService(registry);
      const outcome = await service.openStream({
        profile_id: "demo-profile",
        request: makeRequest(),
        context: makeContext(),
      });
      const events: AdapterStreamEvent[] = [];
      for await (const event of outcome.events) {
        events.push(event);
      }
      const last = events[events.length - 1];
      expect(last?.event).toBe("error");
      expect(last?.data.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });

    it("Profile 未注册时抛错", async () => {
      const service = new AdapterStreamService(createAdapterRegistry());
      await expect(
        service.openStream({
          profile_id: "missing",
          request: makeRequest(),
          context: makeContext(),
        }),
      ).rejects.toThrow(/未注册/);
    });
  });
});
