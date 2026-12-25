import type { Adapter, AdapterProfile } from "@agentvisor/adapter-sdk";

import { assembleAdapterHost } from "../src/infrastructure/adapter-host.assembly";

/**
 * 宿主**装配层**的测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-runtime.md` §8（能力开关关闭 → `/healthz` 200 + `/readyz` 503；
 *     参考 Profile 装载失败 → `/readyz` 503）；
 *   - `docs/contracts/adapter-contract.md` §3.2（注册表是进程内单例、重复注册**抛错**）；
 *   - ADR-0019 §四（能力开关关闭时**不装载**任何 Profile）、§八（参考 Profile 的落点）。
 *
 * 用例编号：TC-ADAPTER-ASM-1 ~ TC-ADAPTER-ASM-6。
 *
 * ## 为什么"装载失败"值得单独测
 *
 * 参考 Profile 装载失败**不让进程起不来**（契约 §8）——否则就没有 `/readyz` 可探，
 * 运维分不清"配置错了"与"Pod 还没起来"。代价是：**装载失败必须被记下来**，
 * 否则宿主会变成"活着但不服务、且没人知道为什么"的进程。
 * 所以这里断言两件事：失败被记进 `loadErrors`，且**成功的那些仍然注册上了**。
 */

/** 一份最小可用的 Profile。 */
function profileOf(id: string, version = "1.0.0"): AdapterProfile {
  return {
    id,
    version,
    display_name: `测试 Profile ${id}`,
    capabilities: {
      invoke: true,
      stream: false,
      async_task: false,
      cancel: false,
      health: false,
    },
  };
}

/** 一份最小可用的 Adapter 实现。 */
function adapterOf(): Adapter {
  return {
    invoke: async () => ({
      envelope: {
        code: 0,
        message: "success",
        data: { summary: "ok" },
        trace_id: "tr_00000000000000000000000000",
        request_id: "req_00000000000000000000000000",
        timestamp: new Date().toISOString(),
      },
    }),
    invokeStream: async function* () {
      // 不产出事件：装配层不关心流的形状。
    },
    cancelTask: async () => undefined,
    healthProbe: async () => ({ healthy: true }),
  };
}

describe("宿主装配层", () => {
  it("TC-ADAPTER-ASM-1：能力开关关闭 → 不装载任何 Profile，且没有装载错误", () => {
    const runtime = assembleAdapterHost(false);
    expect(runtime.registry.list()).toEqual([]);
    expect(runtime.loadErrors).toEqual([]);
  });

  it("TC-ADAPTER-ASM-2：能力开关开启 → 装载两个参考 Profile", () => {
    const runtime = assembleAdapterHost(true);
    expect(
      runtime.registry
        .list()
        .map((item) => item.id)
        .sort(),
    ).toEqual(["legacy-rest", "openai-compat"]);
    expect(runtime.loadErrors).toEqual([]);
  });

  it("TC-ADAPTER-ASM-3：装载失败**不让宿主起不来**——失败被记下，成功的仍注册上了", () => {
    const runtime = assembleAdapterHost(true, [
      { profile: profileOf("good-adapter"), adapter: adapterOf() },
      { profile: profileOf("bad-adapter"), adapter: adapterOf() },
      { profile: profileOf("bad-adapter"), adapter: adapterOf() },
    ]);
    expect(
      runtime.registry
        .list()
        .map((item) => item.id)
        .sort(),
    ).toEqual(["bad-adapter", "good-adapter"]);
    expect(runtime.loadErrors.length).toBe(1);
  });

  it("TC-ADAPTER-ASM-4：装载错误里带 profile 的 id@version（排障时能直接定位到哪一条）", () => {
    const runtime = assembleAdapterHost(true, [
      { profile: profileOf("bad-adapter", "2.1.0"), adapter: adapterOf() },
      { profile: profileOf("bad-adapter", "2.1.0"), adapter: adapterOf() },
    ]);
    expect(runtime.loadErrors.length).toBe(1);
    expect(runtime.loadErrors[0]).toContain("bad-adapter@2.1.0");
  });

  it("TC-ADAPTER-ASM-5：Profile 标识非法同样被记成装载错误（而不是让宿主崩）", () => {
    const runtime = assembleAdapterHost(true, [
      { profile: profileOf("非法 标识"), adapter: adapterOf() },
    ]);
    expect(runtime.registry.list()).toEqual([]);
    expect(runtime.loadErrors.length).toBe(1);
    expect(runtime.loadErrors[0]).toContain("非法 标识@1.0.0");
  });

  it("TC-ADAPTER-ASM-6：两次装配得到**互不影响**的注册表（进程内单例不是全局单例）", () => {
    const first = assembleAdapterHost(true);
    const second = assembleAdapterHost(false);
    expect(first.registry.list().length).toBeGreaterThan(0);
    expect(second.registry.list()).toEqual([]);
  });
});
