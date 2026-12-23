/**
 * 部署参数更新端点（灰度权重 / 展示名 / 部署层配置）。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `updateDeployment`、
 * `docs/contracts/api-index.md` §8（端点矩阵第 27 行）、
 * `docs/domain/lifecycle-and-drift.md` §4.3、
 * `docs/contracts/secrets-config.md` SC-02（部署层配置 L5 的真源）。
 *
 * ## 端点契约速览
 *
 * | operationId      | 路径                                                              | 权限点            |
 * | ---------------- | ----------------------------------------------------------------- | ----------------- |
 * | `updateDeployment` | `PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}` | `deployment:update` |
 *
 * 只接受 `user` 主体（api-index §8 矩阵）。
 *
 * ## 本端点**不改期望态**
 *
 * 期望态迁移走 `enable` / `disable` / `offline` / `online`；
 * 这里只改路由单元上的可变参数。权重调整**立即生效**，
 * 不需要重启智能体或重新注册（C-21）。
 *
 * ## 灰度收敛的终态约定**不这里强制**
 *
 * 同一 `(project_id, environment_id, agent_id)` 下最终应当只剩一条 `enabled`
 * 部署且 `weight` 满额，其余为 `disabled`。契约把这件事分给了两个端点，
 * 在这里强制不变量会在"调权重"与"停用部署"之间制造顺序耦合。
 *
 * ## 部署层配置落在 `agent_config_items`（不是 `agent_deployments.config`）
 *
 * `agent_config_items`（`scope_type='deployment'`）才是配置合并算法的唯一真源
 * （SC-02）；`agent_deployments.config` 这一列**不参与合并**，
 * 往里写只会造成"两边都有值、读出来是另一份"的分裂。
 */

import { Body, Controller, Param, Patch, UseGuards } from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { UpdateDeploymentUseCase } from "../../application/lifecycle/update-deployment.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 灰度权重的取值范围（openapi `DeploymentUpdate.weight`）。 */
const WEIGHT_MIN = 0;
const WEIGHT_MAX = 10_000;

/** 展示名覆盖的长度上限（openapi `DeploymentUpdate.display_name_override`）。 */
const DISPLAY_NAME_MAX_LENGTH = 128;

/** 请求体（openapi `DeploymentUpdate`）。 */
export interface DeploymentUpdateBody {
  readonly weight?: number;
  readonly display_name_override?: string;
  readonly config?: Record<string, unknown>;
}

/** 响应 `data`。 */
export interface DeploymentUpdatePayload {
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly weight: number;
  readonly display_name_override?: string;
  /** 本次实际改动的字段名（写进审计详情）。 */
  readonly changed_fields: readonly string[];
}

/**
 * 解析并校验请求体。
 *
 * `additionalProperties: false` 与 `minProperties: 1` 是 OpenAPI 里写死的约束，
 * 服务端**必须**真的执行——否则调用方传了个空对象也拿到 200，
 * "这次什么都没改"这件事就被藏起来了。
 */
function parseDeploymentUpdate(body: unknown): DeploymentUpdateBody {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体必须是 JSON 对象", {
      field: "body",
      reason: "请求体必须是 JSON 对象",
    });
  }
  const record = body as Record<string, unknown>;

  const allowed = new Set(["weight", "display_name_override", "config"]);
  const unknownKeys = Object.keys(record).filter((key) => !allowed.has(key));
  const unknownKey = unknownKeys[0];
  if (unknownKey !== undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体含未知字段", {
      field: unknownKey,
      reason: `未知字段：${unknownKeys.join("、")}`,
    });
  }

  if (Object.keys(record).length === 0) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体至少要有一个可更新字段", {
      field: "body",
      reason: "minProperties = 1，请求体不能为空对象",
    });
  }

  const patch: {
    weight?: number;
    display_name_override?: string;
    config?: Record<string, unknown>;
  } = {};

  const weight = record["weight"];
  if (weight !== undefined) {
    if (typeof weight !== "number" || !Number.isInteger(weight)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "weight 必须是整数", {
        field: "weight",
        reason: "类型不合法",
      });
    }
    if (weight < WEIGHT_MIN || weight > WEIGHT_MAX) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "weight 超出取值范围", {
        field: "weight",
        reason: `取值范围为 ${WEIGHT_MIN} ~ ${WEIGHT_MAX}`,
      });
    }
    patch.weight = weight;
  }

  const displayName = record["display_name_override"];
  if (displayName !== undefined) {
    if (typeof displayName !== "string") {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "display_name_override 必须是字符串", {
        field: "display_name_override",
        reason: "类型不合法",
      });
    }
    if (displayName.length > DISPLAY_NAME_MAX_LENGTH) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "display_name_override 超出长度上限", {
        field: "display_name_override",
        reason: `长度不得超过 ${DISPLAY_NAME_MAX_LENGTH}`,
      });
    }
    patch.display_name_override = displayName;
  }

  const config = record["config"];
  if (config !== undefined) {
    if (config === null || typeof config !== "object" || Array.isArray(config)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "config 必须是 JSON 对象", {
        field: "config",
        reason: "类型不合法",
      });
    }
    patch.config = config as Record<string, unknown>;
  }

  return patch;
}

@Controller("v1/projects/:project_id/agents/:agent_id/deployments")
export class DeploymentController {
  constructor(private readonly useCase: UpdateDeploymentUseCase) {}

  /** 更新部署参数。 */
  @Patch(":deployment_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("deployment:update")
  async update(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Param("deployment_id") deploymentId: string,
    @Body() body: unknown,
  ): Promise<Envelope<DeploymentUpdatePayload>> {
    const patch = parseDeploymentUpdate(body);

    const result = await this.useCase.execute(
      {
        agent_id: agentId,
        deployment_id: deploymentId,
        weight: patch.weight,
        display_name_override: patch.display_name_override,
        config: patch.config,
      },
      ctx,
    );

    return successEnvelope<DeploymentUpdatePayload>(
      {
        deployment_id: result.deployment_id,
        agent_id: result.agent_id,
        version_id: result.version_id,
        weight: result.weight,
        ...(result.display_name_override === undefined
          ? {}
          : { display_name_override: result.display_name_override }),
        changed_fields: result.changed_fields,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}
