/**
 * 调试端点：`POST /v1/projects/{project_id}/agents/{agent_id}/debug`。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `debugAgent`（请求体 `InvokeRequest`，
 *     响应 200 + 包络；`400` / `403` / `413` / `415` / `500` / `410`）；
 *   - `docs/contracts/api-index.md` §2 第 39 行（权限点 `agent:debug`，
 *     主体 `User`，限流维度 D1 · D2 · D6）；
 *   - `docs/security/roles-permissions.md` §3 第 39 行（**仅 dev / test**，
 *     其他环境 → `40005 ENV_FORBIDDEN`；`call_kind='debug'` 不计入 SLA）。
 *
 * ## 与 `invoke` 的差别只有三处
 *
 *   ① **权限点**是 `agent:debug` 而不是 `agent:invoke`——调试不是业务调用，
 *      角色更严（`project_owner` / `project_admin` / `developer`）；
 *   ② **不接受** `Idempotency-Key`（AI-06：只有 `registerAgent` 与
 *      `invokeAgent` 接受该头）；
 *   ③ **不接受** `options.async=true`——调试是同步探针（`parseInvokeRequest`
 *      的 `debug` 模式）。
 *
 * 其余（选路、限流、出向凭证、调用记录落库）**全部复用**调用用例，
 * 详见 `application/runtime/debug-agent.usecase.ts` 的说明。
 */

import { Body, Controller, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { DebugAgentUseCase } from "../../application/runtime/debug-agent.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { parseInvokeRequest } from "./invoke-request";

@Controller("v1/projects/:project_id/agents/:agent_id")
export class DebugController {
  constructor(private readonly debug: DebugAgentUseCase) {}

  /**
   * 调试调用。
   *
   * 响应 `data` 与 `invokeAgent` 的同步形态一致（业务结果对象）。
   */
  @Post("debug")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:debug")
  async debugAgent(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Body() body: unknown,
  ): Promise<Envelope<Record<string, unknown>>> {
    // CT-31：入参校验在 Controller 层——`async=true` / `stream=true` 在这里
    // 就被拒，用例**不会**被调用。
    const request = parseInvokeRequest(body, "debug");

    const result = await this.debug.execute(
      {
        agent_id: agentId,
        capability: request.capability,
        input: request.input,
        options: { timeout_ms: request.options?.timeout_ms },
      },
      ctx,
    );

    const data: Record<string, unknown> =
      result.kind === "async" ? { task_id: result.task_id } : (result.data ?? {});

    return successEnvelope<Record<string, unknown>>(data, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}
