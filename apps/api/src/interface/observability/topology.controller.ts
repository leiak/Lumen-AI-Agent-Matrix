/**
 * 拓扑图端点（观测读侧）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `getTopology`
 *     （`GET /v1/projects/{project_id}/topology`，两个查询参数）；
 *   - `docs/contracts/api-index.md` §4 第 46 行（权限点 `topology:read`）；
 *   - `docs/platform/console-views.md` §6（V-04 拓扑视图）；
 *   - `docs/conflict-ledger.md` C-142（节点与边的语义裁决）。
 *
 * ## 这一层只做三件事
 *
 *   ① **解析与校验入参**（CT-31）：未知参数、枚举越界、环境 id 格式；
 *   ② **把领域对象映射成契约形状**（`Topology` / `TopologyNode` / `TopologyEdge`）；
 *   ③ **决定 HTTP 状态码**（成功 200，校验失败 400，权限不足 403）。
 *
 * 拓扑的**语义**（哪些节点、哪些边）不在这一层——它在用例层
 * （`GetTopologyUseCase`），那里是 C-142 的落点。
 */

import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  GetTopologyUseCase,
  TOPOLOGY_NODE_TYPES,
  type TopologyView,
} from "../../application/observability/topology.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { optionalStringValue, parseEnumValue, rejectUnknownKeys } from "../http/query";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 拓扑端点允许的查询参数（其余一律拒）。 */
const TOPOLOGY_QUERY_KEYS: readonly string[] = ["environment", "node_type"];

/**
 * 环境 id 的形态。
 *
 * 取的是 **id**（`env_` 前缀）而不是环境名——环境名在项目内**可能重名**
 * （`uq_environments_project_name` 只保证同一项目内唯一，不同项目可以同名），
 * 而拓扑是**项目内**的图，用名字会指向别的项目的环境。
 */
const ENVIRONMENT_ID_PATTERN = /^env_[0-9A-HJKMNP-TV-Z]{26}$/;

@Controller("v1/projects/:project_id/topology")
export class TopologyController {
  constructor(private readonly topology: GetTopologyUseCase) {}

  /**
   * 拓扑图数据。
   *
   * 未知查询参数一律拒（`10001`）：静默忽略会让调用方以为过滤生效了，
   * 实际拿到的是**全量**拓扑——"图里多了一堆节点"比"请求被拒"难查得多。
   */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("topology:read")
  async getTopology(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<TopologyView>> {
    rejectUnknownKeys(query, TOPOLOGY_QUERY_KEYS, "未知查询参数");

    const environment = optionalStringValue(query["environment"], "environment");
    if (environment !== undefined && !ENVIRONMENT_ID_PATTERN.test(environment)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "environment 格式非法", {
        field: "environment",
        reason: "取值必须是 env_ 前缀 + 26 位 ULID（环境 id，不是环境名）",
      });
    }

    const nodeType = parseEnumValue(query["node_type"], "node_type", TOPOLOGY_NODE_TYPES);

    const topology = await this.topology.execute({ environment, node_type: nodeType }, ctx);

    return successEnvelope<TopologyView>(topology, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}
