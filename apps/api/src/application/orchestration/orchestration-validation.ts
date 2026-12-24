/**
 * 编排 DSL 校验在**应用层**的公共外壳。
 *
 * 契约依据：
 *   - `docs/contracts/orchestration.md` §8.1（校验结果形状）、§8.4（错误码速查）；
 *   - `docs/contracts/error-codes.yaml` 的 `20001 MANIFEST_INVALID`
 *     （`details.errors[]` 的元素形状是 `{path, keyword, message, code}`）；
 *   - `docs/engineering/testing/contract-testing.md` CT-11（校验失败统一复用 `20001`）。
 *
 * ## 为什么校验只有**一条**管线
 *
 * 草稿校验、保存校验、提交前校验——三处都必须给出**同一个答案**。
 * 如果保存路径和提交路径各写一份，"保存能过、提交不过"就是必然的故障源
 * （C-120 明确禁止"草稿能过、保存不过"的双实现）。
 *
 * 所以本文件只做一件事：把 `packages/orchestration` 的**纯函数**校验管线
 * 接到应用层需要的**上下文**（租户、项目、环境、能力目录）上。
 * 判定逻辑本身**不在**这里——它住在 `packages/orchestration`。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";
import {
  toErrorDetails,
  validateOrchestrationDsl,
  type CapabilityResolver,
  type DslValidationOutcome,
} from "@agentvisor/orchestration";

/**
 * 能力目录端口：按作用域给出能力解析器。
 *
 * ## 为什么要"按作用域取"而不是"注入一个解析器"
 *
 * `CapabilityResolver.exists(agentName, capability)` 的判定**依赖作用域**：
 * 同一个能力名在不同项目、不同环境下可能存在也可能不存在（O-05）。
 *
 * 用例是**单例**（NestJS 默认），不能把 `ctx` 烤进解析器里——
 * 那是典型的并发串味：一个请求的租户上下文泄漏到另一个请求的判定里。
 * 所以解析器**按调用现取**：作用域由入参决定，实例不持有状态。
 */
export interface OrchestrationCapabilitySource {
  /** 取出"在给定租户 / 项目 / 环境作用域下"的能力解析器。 */
  forScope(ctx: RequestContext, environmentId: string): CapabilityResolver;
}

/**
 * 把校验结果转成 `20001 MANIFEST_INVALID` 异常。
 *
 * `details.errors[]` 的形状由码表 `20001` 规定：
 * `{path, keyword, message, code}`——`keyword` 放规则编号
 * （`SCHEMA` / `O-01` ~ `O-07` / `EXPR`），`path` 是 JSON Pointer。
 *
 * 注意与**校验端点的 200 响应**区分：那里返回的是
 * `{rule_id, node_id, message}`（编排契约 §8.1），不带 `path` / `code`。
 */
export function dslInvalid(outcome: DslValidationOutcome): PlatformError {
  return new PlatformError(ERROR_CODES.MANIFEST_INVALID, "DSL 校验失败", {
    errors: toErrorDetails(outcome.errors),
  });
}

/**
 * 校验 DSL（结构 + 平台规则 + 表达式静态检查）。
 *
 * @param dsl 待校验的 DSL 原文（**不加工**）。
 * @param scope 判定作用域：项目 / 环境 / 环境名（环境名只进错误消息）。
 * @param capabilities 能力解析器；缺省时**跳过 O-05**（纯结构校验）。
 */
export async function validateDsl(
  dsl: unknown,
  scope: {
    readonly project_id: string;
    readonly environment_id: string;
    readonly environment_name: string | undefined;
  },
  capabilities?: CapabilityResolver,
): Promise<DslValidationOutcome> {
  return validateOrchestrationDsl(dsl, {
    scope: {
      project_id: scope.project_id,
      environment_id: scope.environment_id,
      environment_name: scope.environment_name,
    },
    ...(capabilities === undefined ? {} : { capabilities }),
  });
}
