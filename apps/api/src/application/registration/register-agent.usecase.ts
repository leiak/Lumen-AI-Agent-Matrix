/**
 * 注册智能体用例（`POST /v1/projects/{project_id}/agents/register`）。
 *
 * **裁决来源**：C-14（请求体不含 `credential_id`）、C-16（按 `manifest_hash` 幂等）、
 * C-69（注册响应里的 `credential` 是**入向** Agent Key，明文只返回一次）、
 * C-70（幂等键走请求头）、C-71（`key_lookup` 反查 + `key_hash` 校验）、
 * C-72（`idempotency_records` 承载 `Idempotency-Key` 语义）。
 *
 * **流程与时序 ① 一一对应**（`docs/domain/sequences.md` §1）：
 *   ① 校验 Manifest（失败 → `20001` 等，**不落库、不写审计**）
 *   ② 计算 `manifest_hash`
 *   ③ `Idempotency-Key` 判定（同 key 不同 body → `10010`）
 *   ④ 查目录条目 → 判定（新建 / 名称冲突 / 幂等命中 / 版本冲突）
 *   ⑤ 依赖能力存在性校验（R-11）
 *   ⑥ 解析环境 → 签发入向 Agent Key → **单事务**落库
 *   ⑦ 期望态 `draft → registering` → **同步健康检查**
 *      失败 → 退回 `draft` + `20008`（503），**响应不含凭证明文**
 *      成功 → `enabled` + 登记实例 → 返回 201 与一次性明文
 *
 * 本文件属于 `application` 层：**不含** SQL、不含 NestJS 装饰器、
 * 不含数据库驱动（工程规范 ES-10 / ES-11 / ES-12）。
 */

import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { parseLifecycleDates } from "../../domain/lifecycle/version-lifecycle";
import { computeManifestHash } from "../../domain/registration/canonical-json";
import {
  validateManifest,
  type ManifestValidationError,
} from "../../domain/registration/manifest-validator";
import {
  decideRegistration,
  type RegistrationDecision,
} from "../../domain/registration/registration-policy";
import type { AuditSink } from "../audit/audit-sink";
import type { InboundCredentialIssuer } from "../credentials/inbound-credential-issuer";
import { asRecord, optionalString, prop, stringArray, text } from "../shared/record";
import type { HealthProber } from "@agentvisor/health/application";
import type { IdempotencyStore } from "./idempotency.store";
import type {
  CapabilityProjection,
  DependencyProjection,
  RegistrationRepository,
  VersionRecord,
} from "./registration.repository";

/** 注册命令。 */
export interface RegisterAgentCommand {
  /** 待注册的 Manifest（原样传入，校验前不做任何加工）。 */
  readonly manifest: unknown;
  /** 仅校验不落库。 */
  readonly dry_run?: boolean;
  /** `Idempotency-Key` 请求头的值（C-70：走请求头，不进请求体）。 */
  readonly idempotency_key?: string;
}

/** 注册响应里的一次性入向凭证。 */
export interface RegisteredCredential {
  readonly type: "api_key";
  /** 明文——**只在本次响应里出现一次**。 */
  readonly key: string;
  readonly expires_at: string | undefined;
}

/** 注册成功的结果。 */
export interface RegisterAgentOutcome {
  /** 判别式字段：与 `DryRunOutcome` 区分。 */
  readonly kind: "registered";
  readonly agent_id: string;
  readonly version_id: string;
  readonly deployment_id: string;
  readonly instance_id: string;
  readonly environment_id: string;
  readonly status: "registering" | "enabled";
  /** 一次性入向 Agent Key；幂等命中时**不存在**（明文不重复下发）。 */
  readonly credential: RegisteredCredential | undefined;
  /** true = 幂等命中（未创建新版本）。 */
  readonly idempotent: boolean;
  /** 建议的 HTTP 状态码：201 创建成功 / 200 幂等命中。 */
  readonly http_status: 200 | 201;
}

/** `dry_run = true` 的结果：只报告，不落库。 */
export interface DryRunOutcome {
  readonly kind: "dry_run";
  readonly valid: boolean;
  readonly errors: readonly ManifestValidationError[];
}

/** 用例返回值。 */
export type RegisterAgentResult = DryRunOutcome | RegisterAgentOutcome;

/** 可调参数。 */
export interface RegisterAgentOptions {
  /** 入向 Agent Key 的有效期（秒）。 */
  readonly credentialTtlSeconds: number;
  /** 幂等窗口（秒）。 */
  readonly idempotencyTtlSeconds: number;
  /** 健康检查超时上限（毫秒）。 */
  readonly probeTimeoutMs: number;
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
}

/** 把一条冲突转成校验结果里可用的形状。 */
function conflictError(path: string, message: string, code: number): ManifestValidationError {
  return { path, keyword: "conflict", message, code };
}

export class RegisterAgentUseCase {
  constructor(
    private readonly repository: RegistrationRepository,
    private readonly idempotencyStore: IdempotencyStore,
    private readonly credentialIssuer: InboundCredentialIssuer,
    private readonly prober: HealthProber,
    private readonly audit: AuditSink,
    private readonly options: RegisterAgentOptions,
  ) {}

  /** 执行注册。 */
  async execute(command: RegisterAgentCommand, ctx: RequestContext): Promise<RegisterAgentResult> {
    const now = this.options.now?.() ?? new Date();

    // ① 校验 Manifest ------------------------------------------------------
    const validation = validateManifest(command.manifest);
    if (!validation.ok) {
      if (command.dry_run) {
        return { kind: "dry_run", valid: false, errors: validation.errors };
      }
      throw this.validationError(validation.errors);
    }
    const manifest = validation.manifest;

    const agentBlock = asRecord(prop(manifest, "agent"));
    const projectBlock = asRecord(prop(manifest, "project"));
    const runtimeBlock = asRecord(prop(manifest, "runtime"));
    const lifecycleDates = parseLifecycleDates(manifest);

    const name = text(agentBlock["name"]);
    const version = text(agentBlock["version"]);
    const environmentName = text(projectBlock["environment"]);

    // ② 计算 manifest_hash -------------------------------------------------
    const manifestHash = computeManifestHash(manifest);

    // ③ Idempotency-Key 判定 ----------------------------------------------
    const requestHash = computeManifestHash({
      manifest,
      dry_run: command.dry_run === true,
    });
    if (command.idempotency_key !== undefined) {
      const record = await this.idempotencyStore.find(ctx, command.idempotency_key);
      if (record !== null) {
        if (record.request_hash !== requestHash) {
          throw new PlatformError(ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT, "幂等键冲突", {
            idempotency_key: command.idempotency_key,
          });
        }
        // 命中：回放首次结果。**不回放凭证明文**（C-72 / TC-CRED-LEAK-1）。
        const replayed = record.response_data;
        if (replayed === null) {
          throw new PlatformError(ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT, "幂等键冲突", {
            idempotency_key: command.idempotency_key,
          });
        }
        return {
          kind: "registered",
          agent_id: text(replayed["agent_id"]),
          version_id: text(replayed["version_id"]),
          deployment_id: text(replayed["deployment_id"]),
          instance_id: text(replayed["instance_id"]),
          environment_id: text(replayed["environment_id"]),
          status: "enabled",
          credential: undefined,
          idempotent: true,
          http_status: 200,
        };
      }
    }

    // ④ 目录条目与判定 ------------------------------------------------------
    const existingAgent = await this.repository.findAgentByName(ctx, name);
    const deployedInProject =
      existingAgent === null
        ? false
        : await this.repository.isDeployedInProject(ctx, existingAgent.agent_id);
    const versionRecord =
      existingAgent === null
        ? null
        : await this.repository.findVersion(ctx, existingAgent.agent_id, version);

    const environment = await this.repository.findEnvironmentByName(ctx, environmentName);
    const environmentId = environment?.environment_id ?? newId("environment");

    const decision: RegistrationDecision = decideRegistration({
      name,
      version,
      manifest_hash: manifestHash,
      existingAgent,
      deployedInProject,
      existingVersion: this.toPolicyVersion(versionRecord, environmentId),
    });

    if (decision.kind === "name_conflict") {
      if (command.dry_run) {
        return {
          kind: "dry_run",
          valid: false,
          errors: [
            conflictError(
              "/agent/name",
              `同名智能体已存在于本租户（${decision.existing_agent_id}）`,
              ERROR_CODES.AGENT_NAME_CONFLICT,
            ),
          ],
        };
      }
      throw new PlatformError(ERROR_CODES.AGENT_NAME_CONFLICT, "智能体名称冲突", {
        name: decision.name,
        existing_agent_id: decision.existing_agent_id,
      });
    }

    if (decision.kind === "version_conflict") {
      if (command.dry_run) {
        return {
          kind: "dry_run",
          valid: false,
          errors: [
            conflictError(
              "/agent/version",
              `版本 ${decision.version} 已存在且内容不同`,
              ERROR_CODES.AGENT_VERSION_EXISTS,
            ),
          ],
        };
      }
      throw new PlatformError(ERROR_CODES.AGENT_VERSION_EXISTS, "智能体版本已存在", {
        agent_id: decision.agent_id,
        version: decision.version,
        manifest_hash: decision.manifest_hash,
      });
    }

    if (decision.kind === "idempotent" && this.hasDeployment(versionRecord, environmentId)) {
      // 幂等命中：版本与部署都在，**不重发凭证**（C-69 / TC-CRED-LEAK-1）。
      if (command.dry_run) {
        return { kind: "dry_run", valid: true, errors: [] };
      }
      const outcome = this.toOutcome(decision, environmentId, true);
      await this.saveIdempotency(ctx, command.idempotency_key, requestHash, outcome, now);
      return outcome;
    }

    // ⑤ 依赖能力存在性校验（R-11）-----------------------------------------
    const dependencyErrors = await this.checkDependencies(ctx, manifest);
    if (dependencyErrors.length > 0) {
      if (command.dry_run) {
        return { kind: "dry_run", valid: false, errors: dependencyErrors };
      }
      throw this.validationError(dependencyErrors);
    }

    if (command.dry_run) {
      return { kind: "dry_run", valid: true, errors: [] };
    }

    // ⑥ 签发入向 Agent Key（明文只在内存里）--------------------------------
    const agentId = decision.kind === "create_agent" ? newId("agent") : decision.agent_id;
    const credential = await this.credentialIssuer.issue(ctx, {
      agent_id: agentId,
      ttlSeconds: this.options.credentialTtlSeconds,
    });

    // ⑦ 单事务落库 ----------------------------------------------------------
    const reuseVersion = decision.kind === "idempotent";
    const versionId =
      reuseVersion && versionRecord !== null ? versionRecord.version_id : newId("version");
    const deploymentId = newId("deployment");
    const instanceId = newId("instance");

    const persisted = await this.repository.persistRegistration(ctx, {
      create_agent: decision.kind === "create_agent",
      agent: {
        agent_id: agentId,
        name,
        display_name: text(agentBlock["display_name"], name),
        type: text(agentBlock["type"], "llm_agent"),
        description: text(agentBlock["description"]),
        vendor: optionalString(agentBlock["vendor"]),
        tags: stringArray(agentBlock["tags"]),
        owner_team: optionalString(agentBlock["owner_team"]),
      },
      version: {
        version_id: versionId,
        version,
        manifest,
        manifest_hash: manifestHash,
        // 生命周期日期按**原始 Manifest 值**落库；生效判定（配置错误纠正、
        // 只给下线日期时的废弃日期退化）统一在读路径上做，
        // 避免"写时算一次、读时算一次"两套规则打架。
        deprecate_after: lifecycleDates.deprecate_after,
        retire_after: lifecycleDates.retire_after,
        reuse_version: reuseVersion,
      },
      capabilities: this.toCapabilityProjections(manifest),
      environment: {
        environment_id: environmentId,
        name: environmentName,
        create: environment === null,
      },
      deployment: {
        deployment_id: deploymentId,
        display_name_override: undefined,
      },
      dependencies: await this.toDependencyProjections(ctx, manifest),
      credential: {
        credential_id: credential.credential_id,
        type: credential.type,
        key_hash: credential.key_hash,
        key_lookup: credential.key_lookup,
        key_prefix: credential.key_prefix,
        expires_at: credential.expires_at,
      },
    });

    // ⑧ 期望态 draft → registering -----------------------------------------
    await this.repository.setDeploymentStatus(ctx, persisted.deployment_id, "registering");

    // ⑨ 同步健康检查 -------------------------------------------------------
    const baseUrl = text(runtimeBlock["base_url"]);
    const healthPath = text(runtimeBlock["health_path"], "/health");
    const probe = await this.prober.probe(ctx, {
      base_url: baseUrl,
      health_path: healthPath,
      timeout_ms: Math.min(
        this.options.probeTimeoutMs,
        typeof runtimeBlock["timeout_ms"] === "number"
          ? runtimeBlock["timeout_ms"]
          : this.options.probeTimeoutMs,
      ),
    });

    if (!probe.healthy) {
      await this.repository.setDeploymentStatus(ctx, persisted.deployment_id, "draft");
      await this.audit.record(ctx, {
        action: "agent.register_failed",
        resource_type: "agent",
        resource_id: persisted.agent_id,
        detail: {
          version,
          deployment_id: persisted.deployment_id,
          outcome: "failed",
          reason: "health_check_failed",
        },
      });
      throw new PlatformError(ERROR_CODES.HEALTH_CHECK_FAILED, "健康检查失败", {
        health_path: healthPath,
        upstream_status: probe.status ?? 0,
        reason: probe.detail ?? "health_check_failed",
      });
    }

    // ⑩ enabled + 登记实例 -------------------------------------------------
    await this.repository.setDeploymentStatus(ctx, persisted.deployment_id, "enabled");
    await this.repository.registerInstance(ctx, persisted.deployment_id, instanceId, {
      base_url: baseUrl,
      protocol: text(runtimeBlock["protocol"], "http"),
      contract_mode: text(runtimeBlock["contract_mode"], "native"),
      health_latency_ms: probe.latency_ms,
    });

    await this.audit.record(ctx, {
      action: "agent.register",
      resource_type: "agent",
      resource_id: persisted.agent_id,
      detail: {
        version,
        version_id: persisted.version_id,
        deployment_id: persisted.deployment_id,
        environment_id: persisted.environment_id,
        manifest_hash: manifestHash,
        outcome: "applied",
      },
    });

    const outcome: RegisterAgentOutcome = {
      kind: "registered",
      agent_id: persisted.agent_id,
      version_id: persisted.version_id,
      deployment_id: persisted.deployment_id,
      instance_id: instanceId,
      environment_id: persisted.environment_id,
      status: "enabled",
      credential: {
        type: credential.type,
        key: credential.key,
        expires_at: credential.expires_at,
      },
      idempotent: false,
      http_status: 201,
    };

    await this.saveIdempotency(ctx, command.idempotency_key, requestHash, outcome, now);

    return outcome;
  }

  /** 校验失败 → 平台异常。错误码取**第一条**错误的码位。 */
  private validationError(errors: readonly ManifestValidationError[]): PlatformError {
    const first = errors[0];
    const code = first?.code ?? ERROR_CODES.MANIFEST_INVALID;
    if (code === ERROR_CODES.DEPENDENCY_INVALID) {
      // 20017 的 details 契约是 {index, reason}；额外带上 errors 便于定位。
      return new PlatformError(code, "依赖声明非法", {
        index: 0,
        reason: first?.message ?? "依赖声明非法",
        errors,
      });
    }
    return new PlatformError(code, "Manifest 校验失败", { errors });
  }

  /** 把仓储的版本记录适配成判定函数的输入形状。 */
  private toPolicyVersion(
    record: VersionRecord | null,
    environmentId: string,
  ): {
    version_id: string;
    version: string;
    manifest_hash: string;
    deployment_id?: string;
    instance_id?: string;
    environment_id?: string;
  } | null {
    if (record === null) {
      return null;
    }
    const deployment = record.deployments.find((item) => item.environment_id === environmentId);
    const base = {
      version_id: record.version_id,
      version: record.version,
      manifest_hash: record.manifest_hash,
    };
    if (deployment === undefined) {
      return base;
    }
    return {
      ...base,
      deployment_id: deployment.deployment_id,
      instance_id: deployment.instance_id,
      environment_id: deployment.environment_id,
    };
  }

  /** 目标环境里是否已有该版本的部署。 */
  private hasDeployment(record: VersionRecord | null, environmentId: string): boolean {
    if (record === null) {
      return false;
    }
    return record.deployments.some((item) => item.environment_id === environmentId);
  }

  /** 把幂等命中分支组装成结果。 */
  private toOutcome(
    decision: Extract<RegistrationDecision, { kind: "idempotent" }>,
    environmentId: string,
    idempotent: boolean,
  ): RegisterAgentOutcome {
    return {
      kind: "registered",
      agent_id: decision.agent_id,
      version_id: decision.version_id,
      deployment_id: decision.deployment_id ?? "",
      instance_id: decision.instance_id ?? "",
      environment_id: decision.environment_id ?? environmentId,
      status: "enabled",
      credential: undefined,
      idempotent,
      http_status: 200,
    };
  }

  /** 幂等记录里保存的响应数据：**剔除凭证明文**（C-72）。 */
  private toStoredData(outcome: RegisterAgentOutcome): Record<string, unknown> {
    return {
      agent_id: outcome.agent_id,
      version_id: outcome.version_id,
      deployment_id: outcome.deployment_id,
      instance_id: outcome.instance_id,
      environment_id: outcome.environment_id,
      status: outcome.status,
      idempotent: outcome.idempotent,
    };
  }

  /** 保存幂等记录（没带 `Idempotency-Key` 就什么都不做）。 */
  private async saveIdempotency(
    ctx: RequestContext,
    idempotencyKey: string | undefined,
    requestHash: string,
    outcome: RegisterAgentOutcome,
    now: Date,
  ): Promise<void> {
    if (idempotencyKey === undefined) {
      return;
    }
    await this.idempotencyStore.save(ctx, {
      idempotency_key: idempotencyKey,
      request_hash: requestHash,
      response_status: outcome.http_status,
      response_data: this.toStoredData(outcome),
      expires_at: this.expiry(now, this.options.idempotencyTtlSeconds),
    });
  }

  /** 计算到期时刻。 */
  private expiry(now: Date, ttlSeconds: number): string {
    return new Date(now.getTime() + ttlSeconds * 1000).toISOString();
  }

  /** R-11：依赖的能力必须存在于目标智能体已声明的能力中。 */
  private async checkDependencies(
    ctx: RequestContext,
    manifest: Record<string, unknown>,
  ): Promise<ManifestValidationError[]> {
    const dependencies = prop(manifest, "dependencies");
    if (!Array.isArray(dependencies)) {
      return [];
    }
    const errors: ManifestValidationError[] = [];
    for (const dependency of dependencies) {
      const targetName = text(prop(dependency, "agent_name"));
      const capability = text(prop(dependency, "capability"));
      const target = await this.repository.findDependencyTarget(ctx, targetName);
      if (target === null) {
        errors.push({
          path: `/dependencies/${targetName}`,
          keyword: "R-11",
          message: `R-11：依赖的智能体「${targetName}」尚未注册`,
          code: ERROR_CODES.DEPENDENCY_INVALID,
          rule_id: "R-11",
        });
        continue;
      }
      if (!target.capabilities.includes(capability)) {
        errors.push({
          path: `/dependencies/${targetName}/${capability}`,
          keyword: "R-11",
          message: `R-11：智能体「${targetName}」未声明能力「${capability}」`,
          code: ERROR_CODES.DEPENDENCY_INVALID,
          rule_id: "R-11",
        });
      }
    }
    return errors;
  }

  /** 能力派生索引投影（C-49：与 manifest 同事务重建）。 */
  private toCapabilityProjections(manifest: Record<string, unknown>): CapabilityProjection[] {
    const capabilities = prop(manifest, "capabilities");
    if (!Array.isArray(capabilities)) {
      return [];
    }
    return capabilities.map((capability) => {
      const block = asRecord(capability);
      return {
        capability_id: newId("capability"),
        name: text(block["name"]),
        description: optionalString(block["description"]),
        input_schema: asRecord(block["input_schema"]),
        output_schema: asRecord(block["output_schema"]),
        supports_stream: block["supports_stream"] === true,
        supports_async: block["supports_async"] === true,
        dangerous: block["dangerous"] === true,
        tags: stringArray(block["tags"]),
      };
    });
  }

  /** 依赖边投影（`kind=business_dep`）。 */
  private async toDependencyProjections(
    ctx: RequestContext,
    manifest: Record<string, unknown>,
  ): Promise<DependencyProjection[]> {
    const dependencies = prop(manifest, "dependencies");
    if (!Array.isArray(dependencies)) {
      return [];
    }
    const projections: DependencyProjection[] = [];
    for (const dependency of dependencies) {
      const targetName = text(prop(dependency, "agent_name"));
      const target = await this.repository.findDependencyTarget(ctx, targetName);
      if (target === null) {
        // 依赖校验已在 checkDependencies 里报错并中止；这里只是兜底。
        continue;
      }
      projections.push({
        dependency_id: newId("dependency"),
        target_agent_id: target.agent_id,
        target_capability: text(prop(dependency, "capability")),
        source_capability: undefined,
      });
    }
    return projections;
  }
}
