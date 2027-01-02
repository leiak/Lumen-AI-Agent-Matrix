/**
 * 认证 Guard。
 *
 * 职责：把"请求"变成"**已认证的调用方 + 请求上下文**"，并挂到 `req.auth`。
 *
 * ## 为什么 Guard 里就组装 `RequestContext`
 *
 * `RequestContext` 是**所有**仓储方法的首参（C-10 / R-06），是租户边界的载体。
 * 它必须在**任何**业务代码之前就绪——否则某个忘了带 `ctx` 的调用点
 * 就会在没有租户上下文的情况下触达数据库（RLS 会静默返回空集，
 * 症状是"数据莫名其妙不见了"而不是报错）。
 *
 * ## 失败一律抛 `PlatformError`
 *
 * 不能 `return false`——那会让 NestJS 抛一个框架的 `ForbiddenException`，
 * 响应体变成 `{statusCode: 403, message: "Forbidden resource"}`，
 * **不是**契约里的包络形态。抛 `PlatformError` 才能被统一过滤器翻成
 * 「非 2xx + 恒定 6 字段包络 + 正确错误码」。
 */

import {
  Inject,
  Injectable,
  Optional,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { PrincipalType, RequestContext } from "@agentvisor/tenancy";

import type { AuthenticatedPrincipal } from "../../application/auth/principal";
import { AUDIT_SINK, type AuditSink } from "../../application/audit/audit-sink";
import {
  recordAuthorizationDenied,
  recordTenantBoundaryViolation,
} from "../../application/audit/authorization-audit";
import { AuthorizationService } from "../../application/authorization/authorization.service";
import { readRequiredPermission } from "../http/permission";
import {
  PROJECT_SCOPE_RESOLVER_METADATA_KEY,
  ProjectScopeResolverRegistry,
} from "../http/project-scope";
import { isTenantScoped } from "../http/tenant-scope";
import type { RequestMeta } from "../http/request-meta";
import { PRINCIPAL_RESOLVER, type PrincipalResolver } from "./principal-resolver";

/** 允许的主体类型元数据的键。 */
export const PRINCIPAL_TYPES_METADATA_KEY = "agentvisor:allowed-principal-types";

/**
 * 声明某个端点**允许哪些认证主体**。
 *
 * ## 为什么需要它
 *
 * AS-01 §1.1 里 `X-Agent-Key` 一个头承载两种语义，靠凭证的 `type`/`scope` 分流；
 * AS-03 进一步规定二者**不得互相降级**——bootstrap key 不能用于心跳，
 * Agent Key 也不能用于注册。
 *
 * "降级"这件事在**解析层**是分不清的：解析层只知道"这是一个 agent 主体"，
 * 不知道"这个端点接不接受 agent 主体"。所以必须由**端点自己声明**。
 *
 * 真源是 auth-security §1.2 的逐接口认证矩阵（`scheme` 列），
 * 例如 `registerAgent` 的 scheme 是 `agentBootstrapKey | userJwt`，
 * 于是允许的主体就是 `agent_bootstrap` 与 `user`——**不含** `agent`。
 *
 * ## 未声明时
 *
 * 不声明 = **不限制**（任何已认证主体都放行）。这是有意的：
 * 绝大多数端点只接受 `user`，由 `PermissionGuard` 的 RBAC 判定兜住；
 * 只有"凭据形态本身就不该出现"的端点（注册、心跳）才需要显式声明。
 *
 * ## 违反时
 *
 * `40002 UNAUTHENTICATED`（401）——这是"凭据类型不适用于该接口"，
 * 正是 `40002` 在 auth-security §10 里的原义。
 */
export function AllowPrincipalTypes(...types: readonly PrincipalType[]): MethodDecorator {
  return SetMetadata(PRINCIPAL_TYPES_METADATA_KEY, types);
}

/** 带认证结果的请求。 */
export interface AuthenticatedRequest {
  readonly headers: Record<string, string | string[] | undefined>;
  readonly params?: Record<string, string | undefined>;
  readonly query?: Record<string, unknown>;
  readonly requestMeta?: RequestMeta;
  auth?: {
    readonly principal: AuthenticatedPrincipal;
    readonly ctx: RequestContext;
  };
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(PRINCIPAL_RESOLVER) private readonly resolver: PrincipalResolver,
    // 显式 `@Inject`：NestJS 依赖 `design:paramtypes` 反射元数据做注入，
    // 而**类型导入**（`import type`）会被 TypeScript 擦除，元数据里只剩 `Object`——
    // 那样 Nest 找不到依赖，启动时才报 "can't resolve dependencies of the AuthGuard"。
    // 显式给令牌既不依赖反射元数据，也让"注入了什么"在代码里看得见。
    @Inject(AuthorizationService) private readonly authorization: AuthorizationService,
    // 越权 / 跨租户判定失败要写审计（A-02 / RP-12 / AS-06）。
    @Inject(AUDIT_SINK) private readonly audit: AuditSink,
    // 可选：C 类路径（`/v1/tasks/{task_id}`）才需要反查归属项目。
    // 不注入时行为与从前完全一致——路径里有 `project_id` 的端点不受影响。
    @Optional()
    @Inject(ProjectScopeResolverRegistry)
    private readonly scopes?: ProjectScopeResolverRegistry,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest>();
    // 没有 `project_id` 的端点（心跳 / 状态上报，见 CT-51 / C-85）：
    // 项目上下文恒为空串 `""`，**不是**"缺参"。
    const pathProjectId = request.params?.["project_id"] ?? "";

    // 先解析主体：只有知道主体类型，才知道它到底需不需要项目上下文
    // （`user` 的角色从项目成员表读，没有项目就无从读起；其余主体走凭据鉴权）。
    const principal = await this.resolver.resolve(request.headers);

    // 主体类型是否被该端点接受（AS-03：禁止凭据互相降级）。
    // `getHandler()` 返回 `Function`，NestJS 的 `SetMetadata` 走 `Reflect.defineMetadata`，
    // 因此这里直接读反射元数据。
    const allowed = Reflect.getMetadata(PRINCIPAL_TYPES_METADATA_KEY, context.getHandler()) as
      readonly PrincipalType[] | undefined;
    if (allowed !== undefined && !allowed.includes(principal.principal_type)) {
      throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "凭据类型不适用于该接口");
    }

    // 链路标识由中间件生成并挂在 `req.requestMeta` 上——
    // **不能**从请求头反读（那是响应头，回读自己的响应没有意义）。
    const identity = {
      trace_id: request.requestMeta?.trace_id ?? "",
      request_id: request.requestMeta?.request_id ?? "",
      // W3C traceparent 是链路传播的唯一权威；中间件没带就不传（不伪造）。
      traceparent: request.requestMeta?.traceparent,
      // **网关入站时刻**：M2-2「平台路由开销」的测量起点（C-152 / OI-11）。
      // 中间件没带就不传——没有入站时刻就没有"网关入站 → 转发出去"这个窗口。
      received_at_ms: request.requestMeta?.received_at_ms,
    };

    // 租户作用域端点（`POST /v1/projects` / `GET /v1/projects`）：
    // 路径里**没有** `project_id`，而且也**反查不出来**——它们就是"租户下的项目集合"。
    // 它们的 `ctx.project_id` 恒为空串，角色集合按**租户作用域**取（RP-15）。
    const tenantScoped = isTenantScoped(context.getHandler());

    // C 类路径：路径里没有 `project_id`，但鉴权需要项目维度——
    // 反查资源归属，拿反查出来的项目去装配 ctx（AI-02）。
    const projectId =
      pathProjectId.length > 0
        ? pathProjectId
        : tenantScoped
          ? ""
          : await this.resolveProjectScope(context, request, principal, identity);

    if (projectId.length === 0 && principal.principal_type === "user" && !tenantScoped) {
      // `user` 主体必须带项目上下文：角色、权限点、数据范围都挂在项目上。
      // 租户作用域端点是**唯一**的例外（RP-15 ②）——它没有项目可校验。
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "缺少 project_id", {
        field: "project_id",
        reason: "路径参数缺失",
      });
    }

    const authorized =
      tenantScoped && projectId.length === 0
        ? await this.authorization.authorizeTenant(principal, identity)
        : await this.authorization
            .authorize(principal, projectId, identity)
            .catch((error: unknown) =>
              this.recordDenial(error, principal, identity, projectId, context),
            );
    request.auth = authorized;
    return true;
  }

  /**
   * 判定失败**先留痕再抛**（A-02 / RP-12 / AS-06）。
   *
   * | 判定失败         | 动作                        | 键集合                              |
   * | ---------------- | --------------------------- | ----------------------------------- |
   * | `40001` 无项目角色 | `authorization.denied`      | `required_permission` / `role` / …  |
   * | `40003` 跨租户     | `tenant_boundary.violation` | `expected_tenant_id` / `actual_…` / … |
   *
   * 其它错误（`10001` 缺参、`40002` 凭据类型不对）**不写审计**——
   * 那不是"越权尝试"，是"请求本身不合法"。
   *
   * 审计写失败**不回吞**：异常向上抛，请求失败（不放行）。
   */
  private async recordDenial(
    error: unknown,
    principal: AuthenticatedPrincipal,
    identity: { readonly trace_id: string },
    projectId: string,
    context: ExecutionContext,
  ): Promise<never> {
    if (!(error instanceof PlatformError)) {
      throw error;
    }

    const auditCtx = {
      tenant_id: principal.tenant_id,
      project_id: projectId,
      subject: principal.subject,
      principal_type: principal.principal_type,
      trace_id: identity.trace_id,
    };

    if (error.code === ERROR_CODES.PROJECT_FORBIDDEN) {
      // `40001`：调用方在这个项目里**一个角色都没有**。
      // 目标资源是**项目**（撞的是项目边界），不是某个子资源。
      const required = readRequiredPermission(context.getHandler());
      await recordAuthorizationDenied(this.audit, auditCtx, {
        required_permission: required ?? null,
        role: "",
        target: {
          target_resource_type: "project",
          target_resource_id: projectId.length === 0 ? null : projectId,
        },
        error_code: error.code,
      });
      throw error;
    }

    if (error.code === ERROR_CODES.TENANT_FORBIDDEN) {
      // `40003`：项目不属于本租户。归属查询带 `tenant_id` 条件 →
      // 别的租户的项目在这里**不可见** → `actual_tenant_id` 记 `null`
      // （平台不为了审计而放宽可见性，ES-57）。
      await recordTenantBoundaryViolation(this.audit, auditCtx, {
        expected_tenant_id: principal.tenant_id,
        actual_tenant_id: null,
        resource_type: "project",
        resource_id: projectId,
      });
      throw error;
    }

    throw error;
  }

  /**
   * 反查 C 类路径的资源归属项目。
   *
   * 端点没有声明 `@ResolveProjectScope`（或没装配注册表）→ 返回空串，
   * 交由调用方按"缺少 project_id"处理。
   */
  private async resolveProjectScope(
    context: ExecutionContext,
    request: AuthenticatedRequest,
    principal: AuthenticatedPrincipal,
    identity: {
      readonly trace_id: string;
      readonly request_id: string;
      readonly traceparent?: string;
    },
  ): Promise<string> {
    const token = Reflect.getMetadata(PROJECT_SCOPE_RESOLVER_METADATA_KEY, context.getHandler()) as
      string | undefined;
    if (token === undefined || this.scopes === undefined) {
      return "";
    }

    // 反查阶段的 `project_id` 恒为空串（B 类端点的 fail-closed 约定）。
    const bootstrap: RequestContext = {
      tenant_id: principal.tenant_id,
      project_id: "",
      subject: principal.subject,
      principal_type: principal.principal_type,
      roles: [],
      trace_id: identity.trace_id,
      request_id: identity.request_id,
      traceparent: identity.traceparent,
    };
    // 查询参数一并传下去：有些归属**只能**靠查询参数定位
    // （配置端点的 `deployment_id`——智能体可被部署到多个项目）。
    return this.scopes.resolve(token, bootstrap, request.params ?? {}, request.query ?? {});
  }
}
