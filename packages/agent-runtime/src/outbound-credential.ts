/**
 * 出向凭证的**端口**（平台 → 智能体方向）。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §6.1（出向凭证 = 信封加密）、§6.4（出向密钥格式）；
 *   - `docs/security/secrets-config.md` §4.2（信封加密流程）；
 *   - `docs/conflict-ledger.md` C-15（入向 / 出向拆两表）、C-27（`auth.type` 枚举）。
 *
 * ## 为什么这三个类型住在**包**里而不是某个 app 里
 *
 * 出向凭证解析有**两个消费者**：
 *
 *   - `apps/api` —— 直接调用智能体（`invokeAgent` / `streamInvokeAgent` / 异步任务）；
 *   - `apps/orchestrator-service` —— 编排里的 `agent` 节点调用被编排的智能体。
 *
 * ES-04 禁止 `apps/` 互相 import，所以"出向凭证"这份语义**只能**住在 `packages/`。
 * 它**进不了**已有的包：
 *
 *   - `packages/protocol` 是**契约层**——放"解封信封"会把协议与 KMS 实现耦合；
 *   - `packages/db` 是**数据访问层**——放加解密会把"取连接"与"用密钥"混在一起；
 *   - `packages/orchestration` 是**编排语义**——出向调用与编排无关。
 *
 * 因此它是**新的共享缝**（ES-14 论证见 `docs/engineering/engineering-standards.md` §2.2）。
 *
 * ## 明文的边界
 *
 * `secret` 只在**一次调用**的栈上存在：不进日志、不进审计、不进错误详情
 * （ES-61 / A-14 / SC-11）。实现方拿到它之后必须立刻用掉。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 出向认证类型（对应 Manifest `auth.type`，C-27）。 */
export type OutboundAuthType = "api_key" | "oauth2" | "mtls" | "none";

/** 解析后的出向凭证（**明文只在内存里**）。 */
export interface OutboundAuth {
  readonly type: OutboundAuthType;
  /** 自定义请求头名（`api_key` 且 Manifest 声明了 `auth.header`）。 */
  readonly header_name: string | undefined;
  /** 凭证明文；`none` 类型为 `undefined`。**禁止**进日志 / 审计 / 错误详情。 */
  readonly secret: string | undefined;
}

/** 出向凭证解析端口（信封解封 + `secret_ref` 解析，SC-10 / C-15）。 */
export interface OutboundCredentialResolver {
  /**
   * 解析出向凭证。
   *
   * @returns `null` = 该智能体没有可用的出向凭证（调用方据此判定 `20003`）。
   */
  resolve(
    ctx: RequestContext,
    request: {
      readonly agent_id: string;
      readonly auth_type: OutboundAuthType;
      readonly secret_ref: string | undefined;
    },
  ): Promise<OutboundAuth | null>;
}
