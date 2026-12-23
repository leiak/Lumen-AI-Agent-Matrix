/**
 * 调用链归属反查器 —— 把应用层的 `CallTraceScopeResolver` 适配成接口层的
 * `ProjectScopeResolver`（C 类路径的归属解析机制，见 `../http/project-scope.ts`）。
 *
 * 契约依据：`docs/contracts/api-index.md` AI-02、C-32。
 *
 * ## 顺序：格式校验 → 反查 → 鉴权
 *
 * `/v1/calls/{trace_id}` 的处理顺序是：
 *
 *   ① **格式校验**（本文件）：`trace_id` 不是 `tr_` + 26 位 ULID → `10001`（400）。
 *      这一步在**任何数据库访问之前**，格式非法的请求不应该打到库上；
 *   ② **反查归属**（`CallTraceScopeResolver`）：本租户视野里查不到 → `10004`（404）；
 *   ③ **鉴权**（`PermissionGuard`）：调用方在归属项目里没有 `call:trace_read`
 *      → `40004`（403）。
 *
 * 三步的顺序不能换：把 ② 和 ③ 的结果混在一起，就等于用 404 掩盖越权探测——
 * 调用方无法区分"链路不存在"与"链路存在但我无权"。
 *
 * ## 为什么 404 而不是 403
 *
 * 反查查不到 = 这条链路**在本租户视野里不存在**（要么真的没有，
 * 要么属于别的租户——对调用方是同一件事：与你无关）。
 * 反查到了但调用方在归属项目里没有角色 → `403 40001`，由鉴权链路判定。
 *
 * 同理，"查不到"也**不能**用来回答"这个 id 格式对不对"——格式问题要在
 * 第 ① 步就答掉，否则"打错了一个字符"会收到 404（像资源不存在），
 * 而不是 400（像参数写错）。前者会让人以为链路真的没了。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { CallTraceScopeResolver } from "../../application/runtime/call-record.repository";
import type { ProjectScopeResolver } from "../http/project-scope";

/**
 * `trace_id` 的格式（与 `docs/contracts/openapi.yaml` 的 pattern 一致）。
 *
 * 导出给控制器复用——同一个格式只有**一处**定义，
 * 两处校验（反查前、控制器内）引同一个常量，不会各写一份然后漂移。
 */
export const TRACE_ID_PATTERN = /^tr_[0-9A-HJKMNP-TV-Z]{26}$/;

/** 调用链归属反查器。 */
export class CallTraceProjectScopeResolver implements ProjectScopeResolver {
  constructor(private readonly scopes: CallTraceScopeResolver) {}

  /**
   * 反查调用链归属项目。
   *
   * @throws PlatformError `10001`（`trace_id` 缺失 / 格式非法）/ `10004`（链路不存在）。
   */
  async resolve(
    ctx: RequestContext,
    params: Readonly<Record<string, string | undefined>>,
  ): Promise<string> {
    const traceId = params["trace_id"];
    if (traceId === undefined || traceId.length === 0) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "缺少 trace_id", {
        field: "trace_id",
        reason: "路径参数缺失",
      });
    }
    if (!TRACE_ID_PATTERN.test(traceId)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "trace_id 格式非法", {
        field: "trace_id",
        reason: "取值必须是 tr_ 前缀 + 26 位 ULID",
      });
    }

    const scope = await this.scopes.resolveScope(ctx, traceId);
    if (scope === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "调用链不存在", { trace_id: traceId });
    }
    return scope.project_id;
  }
}
