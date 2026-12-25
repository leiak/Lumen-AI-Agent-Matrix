/**
 * 适配器宿主的**用例层**：把一份内部 RPC 请求变成一次上游适配调用。
 *
 * 契约依据：
 *   - `docs/contracts/adapter-runtime.md` §4（响应）、§6（错误口径）、§6.1（流没能建立 vs 流内失败）、
 *     §8（健康与就绪）；
 *   - `docs/contracts/adapter-contract.md` §3.3（调用期拦截）、§7.2（超时）、§7.3（取消）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md` §四（能力闸门与失败口径）、
 *     §五（`call_records` 只由 api 写）、§九（可核对断言）。
 *
 * 本文件属于 `application` 层：**不含** NestJS 装饰器、不含 SQL、
 * 不含 HTTP 客户端（工程规范 ES-11 / ES-12）。
 *
 * ## 为什么宿主**不写** `call_records`
 *
 * 调用记录是**业务语义**（哪个租户的哪个能力被调了一次）。宿主只是协议转换器，
 * 它不碰数据库、不产生 `agt_` / `call_` 标识（ADR-0019 §五）。
 * 所以这个进程**不依赖** `packages/db`——这也是 ADR-0019 §九的可核对断言之一。
 *
 * ## 为什么"失败"是**抛错**而不是返回一个失败包络
 *
 * 契约 §4.1 要求同步端点的失败**必有非 2xx**，而 HTTP 状态由错误码推导
 * （C-12 / ADR-0008：`code → HTTP` 是函数）。若在这里返回失败包络，
 * 控制器就得自己判断"这个包络是不是失败的"再决定状态码——那就多了一份
 * "怎么算失败"的判断。抛 `PlatformError` 让**异常过滤器**统一落状态码，
 * 全过程只有一处判断。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type {
  AdapterEnvelope,
  AdapterRegistry,
  AdapterStreamEvent,
  AdapterExecutionService,
  AdapterStreamService,
} from "@agentvisor/adapter-sdk";

import { parseAdapterHostRequest } from "./adapter-host.request";

/** 宿主的运行期开关与装配结果。 */
export interface AdapterHostOptions {
  /**
   * 平台级开关（`PLATFORM_FEATURES_ADAPTER`）。
   *
   * 关闭时宿主**不装载**任何 Profile，一切调用一律 `20015`（ADR-0019 §四）。
   */
  readonly enabled: boolean;
  /**
   * 装配期的问题（参考 Profile 装载失败）。
   *
   * 非空时宿主**不服务任何调用**，`/readyz` 返回 503（契约 §8）。
   */
  readonly loadErrors: readonly string[];
}

/** 就绪判定结果。 */
export interface AdapterHostReadiness {
  readonly ready: boolean;
  /** 未就绪的原因（`adapter_feature_disabled` / `profiles_not_loaded`）。 */
  readonly reason: string | undefined;
}

/** 宿主的用例服务。 */
export class AdapterHostService {
  constructor(
    private readonly registry: AdapterRegistry,
    private readonly execution: AdapterExecutionService,
    private readonly stream: AdapterStreamService,
    private readonly options: AdapterHostOptions,
  ) {}

  /**
   * 就绪判定（`/readyz`）。
   *
   * "能力开关关闭"**不是故障**——宿主仍然健康，只是不服务（契约 §8）。
   * 把主动关停报成"不健康"会让运维把一次正常的开关操作当成事故处理。
   */
  readiness(): AdapterHostReadiness {
    if (!this.options.enabled) {
      return { ready: false, reason: "adapter_feature_disabled" };
    }
    if (this.options.loadErrors.length > 0) {
      return { ready: false, reason: "profiles_not_loaded" };
    }
    return { ready: true, reason: undefined };
  }

  /**
   * 同步调用。
   *
   * @returns 成功包络（`code = 0`）。
   * @throws PlatformError `20015`（能力开关关闭 / Profile 未注册）/ `10001`（请求体非法）/
   *   以及上游失败对应的平台码（`30004` / `30005` / `20003` / `30002` / `50002`）。
   */
  async invoke(body: unknown, signal?: AbortSignal): Promise<AdapterEnvelope> {
    this.assertEnabled();
    const parsed = parseAdapterHostRequest(body);
    this.assertProfileRegistered(parsed.profile_id, parsed.profile_version);

    const outcome = await this.execution.execute({
      profile_id: parsed.profile_id,
      request: parsed.request,
      context: { ...parsed.context, signal },
    });

    if (outcome.status === "canceled") {
      // 取消不是错误（契约 §7.3），所以**没有**包络。但同步端点仍必须给出一个
      // 合法的响应——调用方已经断开，没人读得到；落 `50002`（上游交互未完成）。
      throw new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "调用方已取消本次调用", {
        reason: "canceled",
      });
    }
    if (outcome.status === "failed") {
      throw new PlatformError(
        outcome.envelope.code,
        outcome.envelope.message,
        outcome.envelope.details,
      );
    }
    return outcome.envelope;
  }

  /**
   * 打开一条流式调用。
   *
   * **"流没能建立"与"流内失败"是两件事**（契约 §6.1）：
   * 前者在这里抛错（非 2xx + 包络），后者由事件流里的 `error` 事件表达。
   *
   * @throws PlatformError `20015` / `10001`——即"流没能建立"的情形。
   */
  async openStream(body: unknown, signal: AbortSignal): Promise<AsyncIterable<AdapterStreamEvent>> {
    this.assertEnabled();
    const parsed = parseAdapterHostRequest(body);
    if (parsed.request.options.stream !== true) {
      // 流式端点**要求** `options.stream = true`（契约 §3）。
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求参数不合法", {
        field: "options.stream",
        reason: "stream_required",
      });
    }
    this.assertProfileRegistered(parsed.profile_id, parsed.profile_version);

    const outcome = await this.stream.openStream({
      profile_id: parsed.profile_id,
      request: parsed.request,
      context: { ...parsed.context, signal },
    });
    return outcome.events;
  }

  /** 能力开关关闭时一律 `20015`（ADR-0019 §四）。 */
  private assertEnabled(): void {
    if (!this.options.enabled) {
      throw new PlatformError(ERROR_CODES.CONTRACT_MODE_UNSUPPORTED, "适配能力已关闭", {
        feature: "adapter",
      });
    }
  }

  /** Profile 未注册 / 版本不匹配 → `20015`（契约 §6）。 */
  private assertProfileRegistered(profileId: string, version: string | undefined): void {
    const profile =
      version === undefined
        ? this.registry.get(profileId)
        : this.registry.getVersion(profileId, version);
    if (profile === undefined) {
      throw new PlatformError(ERROR_CODES.CONTRACT_MODE_UNSUPPORTED, "适配器 Profile 未注册", {
        adapter: profileId,
        version: version ?? null,
      });
    }
  }
}
