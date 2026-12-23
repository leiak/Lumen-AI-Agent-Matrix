/**
 * `@Ctx()` —— 从请求里取出已装配好的 `RequestContext`。
 *
 * ## 为什么用参数装饰器而不是让控制器自己拼
 *
 * `RequestContext` 是**租户边界的载体**（C-10 / R-06）：
 * 所有仓储方法的首参都是它。它由 `AuthGuard` 在**任何业务代码之前**装配好，
 * 挂在 `req.auth.ctx` 上。
 *
 * 如果让控制器自己从 `req` 里翻出 `tenant_id` 拼一个 ctx，
 * 就等于把"租户上下文从哪来"这件事**摊派给了每个控制器**——
 * 总会有一个端点拼错，而拼错的后果是**静默读到空集**（RLS fail-closed），
 * 症状是"数据莫名其妙不见了"，而不是报错。
 *
 * 用装饰器把"取 ctx"这件事收敛成**一个**入口，缺失时立刻抛错，
 * 就不会出现"ctx 拼错"这种形态。
 *
 * ## 用法
 *
 * ```typescript
 * @Post("register")
 * async register(@Ctx() ctx: RequestContext, @Body() body: RegisterRequestBody) {}
 * ```
 */

import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuthenticatedRequest } from "../auth/auth.guard";

/**
 * 取出请求上下文。
 *
 * 取不到说明 `AuthGuard` 没挂在这个路由上（或顺序错了）——这是**开发错误**，
 * 直接抛 `40002`，不能退化成"空 ctx 继续跑"。
 */
export const Ctx = createParamDecorator(
  (_data: unknown, context: ExecutionContext): RequestContext => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const auth = request.auth;
    if (auth === undefined) {
      throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证");
    }
    return auth.ctx;
  },
);
