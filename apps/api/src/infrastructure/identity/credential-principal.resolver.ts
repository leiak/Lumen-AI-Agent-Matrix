/**
 * 凭据组合解析器：决定"这次请求用的是哪把凭据"。
 *
 * ## 互斥性（裁决 C-74）
 *
 * `Authorization` 与 `X-Agent-Key` **不得同时出现**。
 *
 * 两份文档在这里曾经不一致：
 *
 * | 来源                                             | 裁决前的说法              |
 * | ------------------------------------------------ | ------------------------- |
 * | `docs/contracts/api-index.md` §8.1               | 同时出现 → `40001`        |
 * | `docs/security/auth-security.md` §10             | 凭据类型不适用 → `40002`  |
 *
 * **本实现取 `40002 UNAUTHENTICATED`（401）**，理由：
 *
 *   ① `40001 PROJECT_FORBIDDEN` 的语义在 auth-security §2 流水线第 4 步
 *      被严格限定为"**主体不是目标项目成员**"——那是**授权**失败，403；
 *      而"同时出示两种凭据"是**认证**阶段的形态非法，401。
 *   ② 401 与 403 对调用方的意义不同：401 = "你的凭据本身有问题，重发也没用
 *      （除非你换一把）"；403 = "凭据有效，但你对这个资源没权限"。
 *      混用会让 SDK 的重试策略判断错方向。
 *   ③ 认证失败发生在**反查主体之前**（流水线第 1 步），
 *      此时平台还不知道主体是谁，无从判断"是不是项目成员"——
 *      换句话说，`40001` 在这个时点**语义上不可判定**。
 *
 * `docs/contracts/api-index.md` §8.1 已同步改成 `40002`。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type { AuthenticatedPrincipal } from "../../application/auth/principal";
import type { PrincipalResolver } from "../../interface/auth/principal-resolver";
import { readAgentKey, readBearerToken } from "../../interface/http/request-headers";
import type { AgentKeyPrincipalResolver } from "./agent-key-principal.resolver";
import type { JwtPrincipalResolver } from "./jwt-principal.resolver";

export class CredentialPrincipalResolver implements PrincipalResolver {
  constructor(
    private readonly jwt: JwtPrincipalResolver,
    private readonly agentKey: AgentKeyPrincipalResolver,
  ) {}

  async resolve(
    headers: Record<string, string | string[] | undefined>,
  ): Promise<AuthenticatedPrincipal> {
    const bearer = readBearerToken(headers);
    const agentKey = readAgentKey(headers);

    if (bearer !== undefined && agentKey !== undefined) {
      throw new PlatformError(
        ERROR_CODES.UNAUTHENTICATED,
        "Authorization 与 X-Agent-Key 互斥，不能同时出现",
      );
    }
    if (bearer !== undefined) {
      return this.jwt.resolve(headers);
    }
    if (agentKey !== undefined) {
      return this.agentKey.resolve(headers);
    }
    throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "缺少凭据");
  }
}
