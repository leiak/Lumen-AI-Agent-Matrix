/**
 * 存活 / 就绪探针。
 *
 * 契约依据：
 *   - `docs/contracts/adapter-runtime.md` §2（端点）、§8（健康与就绪的语义）；
 *   - `docs/engineering/deployment-topology.md` §3（运维端点不进公网 Ingress，DT-09）。
 *
 * ## 为什么 `/healthz` 与 `/readyz` **不鉴权**
 *
 * 契约 §2：「它们**不鉴权**——探针不持有内部令牌。」
 * 部署探针（k8s 的 httpGet probe）没有地方放 Bearer 令牌，
 * 给探针单独发一套凭据又会多出一份要轮换的秘密。
 *
 * ## 为什么"能力开关关闭"时 `/healthz` 仍然是 200
 *
 * 契约 §8：「第一种情形下宿主**仍然健康**——它只是**不服务**。
 * 把'主动关停'报成'不健康'会让运维把一次正常的开关操作当成事故处理。」
 */

import { Controller, Get } from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";

import { AdapterHostService } from "../application/adapter-host.service";

/** 探针响应体。 */
interface HealthPayload {
  readonly status: "ok";
  readonly service: string;
}

/**
 * 探针用的**固定**链路上下文。
 *
 * 探针不是业务请求，没有真实的链路；给一个固定的占位值，
 * 免得每次探针都生成一个 ULID（那会让探针的日志噪声压过业务日志）。
 */
const CONTEXT = {
  trace_id: "tr_00000000000000000000000000",
  request_id: "req_00000000000000000000000000",
};

/** 服务名（与 `apps/api` 的探针同形，便于统一抓取）。 */
const SERVICE = "agentvisor-adapter-runtime";

@Controller("healthz")
export class HealthController {
  /** 存活探针：进程可响应即视为存活，不检查外部依赖。 */
  @Get()
  live(): Envelope<HealthPayload> {
    return successEnvelope<HealthPayload>({ status: "ok", service: SERVICE }, CONTEXT);
  }
}

@Controller("readyz")
export class ReadinessController {
  constructor(private readonly host: AdapterHostService) {}

  /**
   * 就绪探针：**能服务调用**才算就绪（契约 §8）。
   *
   * 两种 503：能力开关关闭（**正常**，不是故障）、参考 Profile 装载失败（装配期出错）。
   */
  @Get()
  ready(): Envelope<HealthPayload> {
    const readiness = this.host.readiness();
    if (!readiness.ready) {
      throw new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "适配器宿主未就绪", {
        reason: readiness.reason ?? null,
      });
    }
    return successEnvelope<HealthPayload>({ status: "ok", service: SERVICE }, CONTEXT);
  }
}
