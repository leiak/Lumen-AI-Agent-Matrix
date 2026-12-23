import { Controller, Get } from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";

/**
 * 存活 / 就绪探针。
 *
 * 端点路径是**运维端点**，不属于 OpenAPI 业务契约
 * （见 deployment-topology §3 与规则 DT-09）：
 *   - `/healthz` —— 存活探针，只回答"进程还在不在"；
 *   - `/readyz`  —— 就绪探针，回答"现在能不能对外服务"。
 *
 * 二者**禁止**出现在公网 Ingress 路由表中（DT-09）。
 * 探针不返回业务包络之外的任何内容，也不暴露内部拓扑。
 */
interface HealthPayload {
  readonly status: "ok";
  readonly service: string;
}

const CONTEXT = {
  trace_id: "tr_00000000000000000000000000",
  request_id: "req_00000000000000000000000000",
};

@Controller("healthz")
export class HealthController {
  /** 存活探针：进程可响应即视为存活，不检查外部依赖。 */
  @Get()
  live(): Envelope<HealthPayload> {
    return successEnvelope<HealthPayload>({ status: "ok", service: "agentvisor-api" }, CONTEXT);
  }
}

@Controller("readyz")
export class ReadinessController {
  /**
   * 就绪探针。
   *
   * 当前只反映"进程能对外服务"；依赖健康（数据库 / Redis / Temporal / KMS）
   * 的判定在 M2 补齐（判据见 deployment-topology §3 的探针表）。
   */
  @Get()
  ready(): Envelope<HealthPayload> {
    return successEnvelope<HealthPayload>({ status: "ok", service: "agentvisor-api" }, CONTEXT);
  }
}
