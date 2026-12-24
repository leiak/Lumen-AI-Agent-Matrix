/**
 * 编排用例（列表 / 详情 / 创建 / 更新）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `listOrchestrations` / `getOrchestration` /
 *     `createOrchestration` / `updateOrchestration` 与 `Orchestration` schema；
 *   - `docs/contracts/orchestration.md` §3.1（节点与边）、§5（平台规则）、§8.1（校验）；
 *   - `docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md`
 *     决策 1（版本支持性）、决策 5（已保存的 DSL 不可修改 = O-07）；
 *   - `docs/conflict-ledger.md` C-119（`environment_id` 必填且属于本项目）、C-120（草稿校验）。
 *
 * ## 四条贯穿全部用例的规则
 *
 * ① **租户与项目边界来自 `ctx`，不是入参**（C-10）。
 * ② **校验只有一条管线**——草稿、保存、提交前走的是**同一个**函数
 *    （`packages/orchestration` 的 `validateOrchestrationDsl`）。
 * ③ **已保存的 DSL 不可改**（O-07）——更新只改 `name` / `version`。
 * ④ **危险能力的放行是运行期判定**——保存时**不拦**（否则
 *    `TC-ORC-DANGER-1` 无法成立：那份 DSL 必须能存下来，才能在执行时失败）。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";
import {
  assertDslUnchanged,
  assertSupportedSchemaVersion,
  readSchemaVersion,
  type OrchestrationDocument,
} from "@agentvisor/orchestration";

import type { AuditSink } from "../audit/audit-sink";
import type {
  OrchestrationEntry,
  OrchestrationRepository,
  OrchestrationStatus,
} from "./orchestration.repository";
import {
  dslInvalid,
  validateDsl,
  type OrchestrationCapabilitySource,
} from "./orchestration-validation";

/** 编排的响应视图（openapi `Orchestration`）。 */
export interface OrchestrationView {
  readonly id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly name: string;
  readonly version: string;
  readonly dsl: OrchestrationDocument;
  readonly status: OrchestrationStatus;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 编排列表结果（AI-14 的分页形状）。 */
export interface ListOrchestrationsResult {
  readonly items: readonly OrchestrationView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 落库记录 → 响应视图。 */
function toView(entry: OrchestrationEntry): OrchestrationView {
  return {
    id: entry.id,
    project_id: entry.project_id,
    environment_id: entry.environment_id,
    name: entry.name,
    version: entry.version,
    dsl: entry.dsl,
    status: entry.status,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
  };
}

/**
 * 校验 `schema_version` 是否受支持。
 *
 * **"缺失"与"不支持"分开处理**：
 *
 *   - 缺失 → 交给结构校验报 `SCHEMA` 错误（`20001`，位置精确到字段）；
 *   - 不支持 → `10001` + `details.field='dsl.schema_version'` + `details.supported`
 *     （ADR-0017 决策 1）。
 */
function assertVersionSupported(dsl: unknown): void {
  if (readSchemaVersion(dsl) !== undefined) {
    assertSupportedSchemaVersion(dsl);
  }
}

/** 列出编排。 */
export class ListOrchestrationsUseCase {
  constructor(private readonly orchestrations: OrchestrationRepository) {}

  async execute(
    command: { readonly page: number; readonly page_size: number },
    ctx: RequestContext,
  ): Promise<ListOrchestrationsResult> {
    const result = await this.orchestrations.list(ctx, command.page, command.page_size);
    return {
      items: result.items.map(toView),
      page: command.page,
      page_size: command.page_size,
      total: result.total,
      has_next: command.page * command.page_size < result.total,
    };
  }
}

/** 读一条编排。 */
export class GetOrchestrationUseCase {
  constructor(private readonly orchestrations: OrchestrationRepository) {}

  async execute(
    command: { readonly orchestration_id: string },
    ctx: RequestContext,
  ): Promise<OrchestrationView> {
    const entry = await this.orchestrations.find(ctx, command.orchestration_id);
    if (entry === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "编排不存在", {
        orchestration_id: command.orchestration_id,
      });
    }
    return toView(entry);
  }
}

/** 创建编排的命令。 */
export interface CreateOrchestrationCommand {
  readonly name: string;
  readonly environment_id: string;
  readonly version: string;
  /** DSL 原文（**不加工**——校验之前不做任何改写）。 */
  readonly dsl: unknown;
}

/**
 * 创建编排。
 *
 * ## 顺序为什么是"环境 → 版本 → 校验 → 落库"
 *
 * ① **环境先判**：环境不存在时，后面所有判定都无从谈起（O-05 的作用域就是环境）；
 * ② **版本次之**：版本不支持是**请求级**错误（`10001`），比 DSL 内容错误更靠前——
 *    对着一个平台根本不认识的结构做内容校验，是在给调用方报一堆没用的信息；
 * ③ **再走全量校验**：结构 + O-01 ~ O-06 + 表达式静态检查 + O-05；
 * ④ **最后落库**。
 */
export class CreateOrchestrationUseCase {
  constructor(
    private readonly orchestrations: OrchestrationRepository,
    private readonly capabilities: OrchestrationCapabilitySource,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: CreateOrchestrationCommand,
    ctx: RequestContext,
  ): Promise<OrchestrationView> {
    // ① 环境必须存在且属于当前项目（C-119 ④）
    const environment = await this.orchestrations.findEnvironment(ctx, command.environment_id);
    if (environment === null || environment.project_id !== ctx.project_id) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "environment_id 不存在或不属于当前项目", {
        field: "environment_id",
      });
    }

    // ② DSL 规范版本必须受支持（ADR-0017 决策 1）
    assertVersionSupported(command.dsl);

    // ③ 全量校验：结构 + O-01 ~ O-06 + 表达式 + O-05
    const outcome = await validateDsl(
      command.dsl,
      {
        project_id: ctx.project_id,
        environment_id: command.environment_id,
        environment_name: environment.name,
      },
      this.capabilities.forScope(ctx, command.environment_id),
    );
    if (!outcome.valid) {
      throw dslInvalid(outcome);
    }

    // ④ 落库（初态恒为 `draft`——见下）
    const entry = await this.orchestrations.insert(ctx, {
      environment_id: command.environment_id,
      name: command.name,
      version: command.version,
      dsl: command.dsl as OrchestrationDocument,
      created_by: ctx.subject,
    });

    await this.audit.record(ctx, {
      action: "orchestration.create",
      resource_type: "orchestration",
      resource_id: entry.id,
      detail: {
        orchestration_name: entry.name,
        version: entry.version,
        changed_fields: ["name", "version", "environment_id", "dsl"],
      },
    });

    return toView(entry);
  }
}

/** 更新编排的命令。 */
export interface UpdateOrchestrationCommand {
  readonly orchestration_id: string;
  readonly name: string;
  readonly environment_id: string;
  readonly version: string;
  readonly dsl: unknown;
}

/**
 * 更新编排。
 *
 * ## 只改 `name` / `version`——另外两样改不动
 *
 *   - **`dsl` 改不动**（O-07）：Temporal 的 workflow 代码不可变，历史重放要求
 *     判定逻辑与当时一致。要改语义就**新建一份编排**；
 *   - **`environment_id` 改不动**：编排的运行环境是它与能力目录的**作用域锚点**
 *     （O-05 在这个环境里解析能力），搬家会让历史执行的语义与新执行对不上。
 *
 * ## 为什么更新**不**重跑 O-05
 *
 * O-05 的判定输入是"（项目, 环境, 能力是否存在）"——更新既不改环境也不改 DSL，
 * 所以重跑得到的答案与保存时**相同**，或因为"能力在此期间被下线"而给出一个
 * **与本次改动无关**的失败。能力是否仍然可用，由 `run`（提交执行）那一步把关。
 */
export class UpdateOrchestrationUseCase {
  constructor(
    private readonly orchestrations: OrchestrationRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: UpdateOrchestrationCommand,
    ctx: RequestContext,
  ): Promise<OrchestrationView> {
    const existing = await this.orchestrations.find(ctx, command.orchestration_id);
    if (existing === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "编排不存在", {
        orchestration_id: command.orchestration_id,
      });
    }

    if (command.environment_id !== existing.environment_id) {
      throw new PlatformError(
        ERROR_CODES.INVALID_PARAM,
        "environment_id 不可修改：换环境等价于新建编排",
        { field: "environment_id" },
      );
    }

    // O-07：已保存的 DSL 不可修改（"结构相同"判定走规范化 JSON）。
    assertDslUnchanged(existing.dsl, command.dsl);

    const changed: string[] = [];
    if (command.name !== existing.name) {
      changed.push("name");
    }
    if (command.version !== existing.version) {
      changed.push("version");
    }
    // 什么都没改 → 不写审计（与 `deployment.update` 的规则一致）。
    if (changed.length === 0) {
      return toView(existing);
    }

    const updated = await this.orchestrations.update(ctx, existing.id, {
      name: command.name,
      version: command.version,
    });
    if (updated === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "编排不存在", {
        orchestration_id: command.orchestration_id,
      });
    }

    await this.audit.record(ctx, {
      action: "orchestration.update",
      resource_type: "orchestration",
      resource_id: updated.id,
      detail: {
        orchestration_name: updated.name,
        version: updated.version,
        changed_fields: changed,
      },
    });

    return toView(updated);
  }
}
