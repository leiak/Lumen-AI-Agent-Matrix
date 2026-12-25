/**
 * 宿主的**装配层**：把参考 Profile 装进注册表。
 *
 * 契约依据：
 *   - `docs/contracts/adapter-contract.md` §3.2（注册表是进程内单例）、§3.4（多版本并存）；
 *   - `docs/contracts/adapter-runtime.md` §8（`/readyz` 在参考 Profile 装载失败时返回 503）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md` §八（参考 Profile 的落点）、
 *     §九（可核对断言）。
 *
 * ## 为什么装配在这里而不是在模块定义里
 *
 * 工程规范 ES-12：只有基础设施层可以碰外部系统（这里是出站 HTTP 客户端）。
 * 模块定义（`app.module.ts`）只负责"把 provider 串起来"，它**不该**知道
 * 参考 Profile 有哪几个、出站客户端怎么构造。
 *
 * ## 为什么装载失败**不**让进程起不来
 *
 * 契约 §8 写明「参考 Profile 装载失败 → `/readyz` 503」。这意味着宿主
 * **要能起来**——否则就没有 `/readyz` 可探，只能靠"进程不存在"来判断，
 * 运维分不清"配置错了"与"Pod 还没起来"。
 *
 * 所以这里**收集**装载错误而不是抛出：进程照常启动、照常健康（`/healthz` 200），
 * 但**不服务**任何调用（`/readyz` 503 + 调用一律 `20015`）。
 *
 * 这与 `PLATFORM_FEATURES_ADAPTER = false` 是**同一类**状态：
 * "我知道自己不服务"，而不是"我坏了"。
 */

import {
  AdapterExecutionService,
  AdapterStreamService,
  createAdapterRegistry,
  type Adapter,
  type AdapterProfile,
  type AdapterRegistry,
} from "@agentvisor/adapter-sdk";
import {
  FetchOutboundHttpClient,
  createReferenceAdapters,
} from "@agentvisor/adapter-sdk/infrastructure";

/** 一条待注册的 Profile 及其实现。 */
export interface ReferenceAdapterEntry {
  readonly profile: AdapterProfile;
  readonly adapter: Adapter;
}

/** 装配产物。 */
export interface AdapterHostRuntime {
  /** Profile 注册表。 */
  readonly registry: AdapterRegistry;
  /** 同步执行服务。 */
  readonly execution: AdapterExecutionService;
  /** 流式执行服务。 */
  readonly stream: AdapterStreamService;
  /** 装载期的问题（为空表示装载成功）。 */
  readonly loadErrors: readonly string[];
}

/**
 * 装配宿主运行时。
 *
 * @param enabled 平台级开关（`PLATFORM_FEATURES_ADAPTER`）。
 *   关闭时**不装载**任何 Profile——这样"未注册"与"能力关闭"在实现上**同构**，
 *   调用一律落 `20015`（ADR-0019 §四）。
 */
export function assembleAdapterHost(
  enabled: boolean,
  adapters?: readonly ReferenceAdapterEntry[],
): AdapterHostRuntime {
  const registry = createAdapterRegistry();
  const loadErrors: string[] = [];

  if (enabled) {
    const entries = adapters ?? createReferenceAdapters(new FetchOutboundHttpClient());
    for (const { profile, adapter } of entries) {
      try {
        registry.register(profile, adapter);
      } catch (error) {
        // 注册失败**不**让整个宿主起不来（契约 §8）：记下来，由 `/readyz` 暴露。
        loadErrors.push(
          `${profile.id}@${profile.version}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  return {
    registry,
    execution: new AdapterExecutionService(registry),
    stream: new AdapterStreamService(registry),
    loadErrors,
  };
}
