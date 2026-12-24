/**
 * 编排端点（接口层）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listOrchestrations` / `createOrchestration` /
 *     `getOrchestration` / `updateOrchestration` / `validateOrchestration` /
 *     `runOrchestration` / `listOrchestrationExecutions` 与 `Orchestration` /
 *     `OrchestrationUpsert` / `OrchestrationRun` / `OrchestrationExecution` schema；
 *   - `docs/contracts/orchestration.md` §8.1（校验）、§8.2（提交）、§8.3（`50008`）；
 *   - `docs/security/roles-permissions.md` §8（`orchestration:read` / `write` /
 *     `validate` / `run` / `execution_read`）；
 *   - `docs/contracts/api-index.md` §4（端点矩阵，编号 59 ~ 65）。
 *
 * ## 端点契约速览
 *
 * | operationId                 | 路径                                     | 权限点                    | 状态码 |
 * | --------------------------- | ---------------------------------------- | ------------------------- | ------ |
 * | `listOrchestrations`        | `GET    .../orchestrations`               | `orchestration:read`      | 200    |
 * | `createOrchestration`       | `POST   .../orchestrations`               | `orchestration:write`     | 201    |
 * | `getOrchestration`          | `GET    .../orchestrations/{orc_id}`      | `orchestration:read`      | 200    |
 * | `updateOrchestration`       | `PATCH  .../orchestrations/{orc_id}`      | `orchestration:write`     | 200    |
 * | `validateOrchestration`     | `POST   .../orchestrations/{orc_id}/validate` | `orchestration:validate` | 200 |
 * | `runOrchestration`          | `POST   .../orchestrations/{orc_id}/run`  | `orchestration:run`       | 202    |
 * | `listOrchestrationExecutions` | `GET  .../orchestrations/{orc_id}/executions` | `orchestration:execution_read` | 200 |
 *
 * 七个端点都是 **B 类**路径（自带 `project_id`），不需要反查归属项目。
 *
 * ## 这一层只做三件事
 *
 *   ① **解析与校验入参**（CT-31）：必填字段、类型、格式、未知字段；
 *   ② **把领域对象映射成契约形状**；
 *   ③ **决定 HTTP 状态码**（创建 201、提交执行 202、其余 200）。
 *
 * ## 三条容易做错的地方
 *
 *   ① **校验端点的请求体只允许 `dsl` 一个键**——出现其它键 → `10001`
 *      且 `details.field = 'body'`（编排契约 §8.1 明文要求，不是指向那个未知键）；
 *   ② **提交执行返回 202**，且 `data` **恰好**是 `{workflow_id, run_id, execution_id}`
 *      三个字段（`TC-ORC-RUN-1`）——不多不少；
 *   ③ **未知字段一律拒**——静默忽略会让调用方以为自己的字段生效了。
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  ListOrchestrationsResult,
  OrchestrationView,
} from "../../application/orchestration/orchestration.usecase";
import {
  CreateOrchestrationUseCase,
  GetOrchestrationUseCase,
  ListOrchestrationsUseCase,
  UpdateOrchestrationUseCase,
} from "../../application/orchestration/orchestration.usecase";
import type {
  ListOrchestrationExecutionsResult,
  OrchestrationRunView,
  OrchestrationValidationView,
} from "../../application/orchestration/orchestration-run.usecase";
import {
  ListOrchestrationExecutionsUseCase,
  RunOrchestrationUseCase,
  ValidateOrchestrationUseCase,
} from "../../application/orchestration/orchestration-run.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { parsePositiveInt, rejectUnknownKeys } from "../http/query";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 分页默认值与上限（C-17）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** 列表端点允许的查询参数（其余一律拒）。 */
const LIST_QUERY_KEYS: readonly string[] = ["page", "page_size"];

/** 写入端点允许的请求体字段（**不含 `description`**——C-123）。 */
const UPSERT_BODY_KEYS: readonly string[] = ["name", "environment_id", "version", "dsl"];

/** 提交执行允许的请求体字段。 */
const RUN_BODY_KEYS: readonly string[] = ["inputs", "idempotency_key"];

/** 编排名模式（openapi `OrchestrationUpsert.name`）。 */
const ORCHESTRATION_NAME_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;

/** 环境 id 模式（openapi `OrchestrationUpsert.environment_id`）。 */
const ENVIRONMENT_ID_PATTERN = /^env_[0-9A-HJKMNP-TV-Z]{26}$/;

/** 业务版本的长度上限（DDL 是 `TEXT`，openapi 未约束长度——这里给一个防御性上限）。 */
const MAX_VERSION_LENGTH = 64;

/** 编排 id 模式（openapi 路径参数 `orc_id`）。 */
const ORCHESTRATION_ID_PATTERN = /^orc_[0-9A-HJKMNP-TV-Z]{26}$/;

/** 取一个必填字段；缺失或为 `null` → `10001`。 */
function requireValue(record: Record<string, unknown>, field: string): unknown {
  const value = record[field];
  if (value === undefined || value === null) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `缺少 ${field}`, {
      field,
      reason: "必填字段缺失",
    });
  }
  return value;
}

/** 校验路径参数 `orc_id` 的形状。 */
function assertOrchestrationId(orcId: string): void {
  if (!ORCHESTRATION_ID_PATTERN.test(orcId)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "orc_id 格式非法", {
      field: "orc_id",
      reason: "取值必须是 orc_ + 26 位 ULID",
    });
  }
}

/**
 * 解析编排写入请求体（`create` / `update` 共用）。
 *
 * **只管形状**：字段在不在、类型对不对、格式合不合法。
 * 语义（DSL 内容是否合法、编排能不能执行）由领域层与应用层判。
 */
function parseUpsertBody(body: unknown): {
  readonly name: string;
  readonly environment_id: string;
  readonly version: string;
  readonly dsl: unknown;
} {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体必须是 JSON 对象", {
      field: "body",
      reason: "请求体必须是 JSON 对象",
    });
  }
  const record = body as Record<string, unknown>;
  rejectUnknownKeys(record, UPSERT_BODY_KEYS, "未知请求体字段");

  const name = requireValue(record, "name");
  if (typeof name !== "string" || !ORCHESTRATION_NAME_PATTERN.test(name)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "name 格式非法", {
      field: "name",
      reason: "取值必须匹配 ^[a-z][a-z0-9_-]{1,63}$",
    });
  }

  const environmentId = requireValue(record, "environment_id");
  if (typeof environmentId !== "string" || !ENVIRONMENT_ID_PATTERN.test(environmentId)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "environment_id 格式非法", {
      field: "environment_id",
      reason: "取值必须是 env_ + 26 位 ULID",
    });
  }

  const version = requireValue(record, "version");
  if (typeof version !== "string" || version.length === 0 || version.length > MAX_VERSION_LENGTH) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "version 非法", {
      field: "version",
      reason: `取值必须是非空字符串且不超过 ${MAX_VERSION_LENGTH} 个字符`,
    });
  }

  const dsl = requireValue(record, "dsl");
  if (dsl === null || typeof dsl !== "object" || Array.isArray(dsl)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "dsl 必须是 JSON 对象", {
      field: "dsl",
      reason: "dsl 必须是 JSON 对象",
    });
  }

  return { name, environment_id: environmentId, version, dsl };
}

/**
 * 解析校验端点的请求体。
 *
 * **请求体可选**，且**只允许 `dsl` 一个键**（编排契约 §8.1）。
 * 出现其它键 → `10001`，且 `details.field = 'body'`——契约明文要求指向
 * `body` 而不是那个具体的未知键。
 */
function parseValidateBody(body: unknown): { readonly draft?: unknown } {
  if (body === undefined || body === null) {
    return {};
  }
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体必须是 JSON 对象", {
      field: "body",
      reason: "请求体必须是 JSON 对象",
    });
  }
  const record = body as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter((key) => key !== "dsl");
  if (unknownKeys.length > 0) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体只允许 dsl 一个键", {
      field: "body",
      reason: `未知键：${unknownKeys.join("、")}`,
    });
  }
  const draft = record["dsl"];
  if (draft === undefined) {
    return {};
  }
  if (draft === null || typeof draft !== "object" || Array.isArray(draft)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "dsl 必须是 JSON 对象", {
      field: "dsl",
      reason: "dsl 必须是 JSON 对象",
    });
  }
  return { draft };
}

/**
 * 解析提交执行的请求体。
 *
 * `inputs` 必须是**对象**（业务入参）；`idempotency_key` 是**字符串**。
 * 两者都可选——不传 `idempotency_key` 就**没有**幂等保护（每次提交都是新执行）。
 */
function parseRunBody(body: unknown): {
  readonly inputs?: Record<string, unknown>;
  readonly idempotency_key?: string;
} {
  if (body === undefined || body === null) {
    return {};
  }
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体必须是 JSON 对象", {
      field: "body",
      reason: "请求体必须是 JSON 对象",
    });
  }
  const record = body as Record<string, unknown>;
  rejectUnknownKeys(record, RUN_BODY_KEYS, "未知请求体字段");

  let inputs: Record<string, unknown> | undefined;
  const rawInputs = record["inputs"];
  if (rawInputs !== undefined && rawInputs !== null) {
    if (typeof rawInputs !== "object" || Array.isArray(rawInputs)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "inputs 必须是 JSON 对象", {
        field: "inputs",
        reason: "inputs 必须是 JSON 对象",
      });
    }
    inputs = rawInputs as Record<string, unknown>;
  }

  let idempotencyKey: string | undefined;
  const rawKey = record["idempotency_key"];
  if (rawKey !== undefined && rawKey !== null) {
    if (typeof rawKey !== "string") {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "idempotency_key 必须是字符串", {
        field: "idempotency_key",
        reason: "idempotency_key 必须是字符串",
      });
    }
    idempotencyKey = rawKey;
  }

  return {
    ...(inputs === undefined ? {} : { inputs }),
    ...(idempotencyKey === undefined ? {} : { idempotency_key: idempotencyKey }),
  };
}

@Controller("v1/projects/:project_id/orchestrations")
export class OrchestrationController {
  constructor(
    private readonly listUseCase: ListOrchestrationsUseCase,
    private readonly getUseCase: GetOrchestrationUseCase,
    private readonly createUseCase: CreateOrchestrationUseCase,
    private readonly updateUseCase: UpdateOrchestrationUseCase,
    private readonly validateUseCase: ValidateOrchestrationUseCase,
    private readonly runUseCase: RunOrchestrationUseCase,
    private readonly listExecutionsUseCase: ListOrchestrationExecutionsUseCase,
  ) {}

  /** 编排列表。 */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("orchestration:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<ListOrchestrationsResult>> {
    rejectUnknownKeys(query, LIST_QUERY_KEYS, "未知查询参数");
    const page = parsePositiveInt(query["page"], "page", DEFAULT_PAGE);
    const pageSize = parsePositiveInt(
      query["page_size"],
      "page_size",
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );

    const result = await this.listUseCase.execute({ page, page_size: pageSize }, ctx);

    return successEnvelope<ListOrchestrationsResult>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /** 编排详情。 */
  @Get(":orc_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("orchestration:read")
  async get(
    @Ctx() ctx: RequestContext,
    @Param("orc_id") orcId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<OrchestrationView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    assertOrchestrationId(orcId);

    const result = await this.getUseCase.execute({ orchestration_id: orcId }, ctx);

    return successEnvelope<OrchestrationView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /** 创建编排（201）。 */
  @Post()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("orchestration:write")
  async create(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<OrchestrationView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    const input = parseUpsertBody(body);

    const result = await this.createUseCase.execute(input, ctx);

    return successEnvelope<OrchestrationView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /** 更新编排（只改 `name` / `version`；DSL 不可改——O-07）。 */
  @Patch(":orc_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("orchestration:write")
  async update(
    @Ctx() ctx: RequestContext,
    @Param("orc_id") orcId: string,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<OrchestrationView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    assertOrchestrationId(orcId);
    const input = parseUpsertBody(body);

    const result = await this.updateUseCase.execute({ orchestration_id: orcId, ...input }, ctx);

    return successEnvelope<OrchestrationView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 校验 DSL（**纯只读**）。
   *
   * 不落库、不改编排、不写审计、不改状态（编排契约 §8.1、审计规则 A-13）。
   */
  @Post(":orc_id/validate")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("orchestration:validate")
  async validate(
    @Ctx() ctx: RequestContext,
    @Param("orc_id") orcId: string,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<OrchestrationValidationView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    assertOrchestrationId(orcId);
    const { draft } = parseValidateBody(body);

    const result = await this.validateUseCase.execute(
      draft === undefined ? { orchestration_id: orcId } : { orchestration_id: orcId, draft },
      ctx,
    );

    return successEnvelope<OrchestrationValidationView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 提交编排执行（202）。
   *
   * `data` **恰好**是 `{workflow_id, run_id, execution_id}`（`TC-ORC-RUN-1`）。
   * 引擎不可用 → `50008` / HTTP 503（编排契约 §8.3）。
   */
  @Post(":orc_id/run")
  @HttpCode(202)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("orchestration:run")
  async run(
    @Ctx() ctx: RequestContext,
    @Param("orc_id") orcId: string,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<OrchestrationRunView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    assertOrchestrationId(orcId);
    const input = parseRunBody(body);

    const result = await this.runUseCase.execute({ orchestration_id: orcId, ...input }, ctx);

    return successEnvelope<OrchestrationRunView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /** 编排执行记录与执行态镜像。 */
  @Get(":orc_id/executions")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("orchestration:execution_read")
  async listExecutions(
    @Ctx() ctx: RequestContext,
    @Param("orc_id") orcId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<ListOrchestrationExecutionsResult>> {
    rejectUnknownKeys(query, LIST_QUERY_KEYS, "未知查询参数");
    assertOrchestrationId(orcId);
    const page = parsePositiveInt(query["page"], "page", DEFAULT_PAGE);
    const pageSize = parsePositiveInt(
      query["page_size"],
      "page_size",
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );

    const result = await this.listExecutionsUseCase.execute(
      { orchestration_id: orcId, page, page_size: pageSize },
      ctx,
    );

    return successEnvelope<ListOrchestrationExecutionsResult>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}
