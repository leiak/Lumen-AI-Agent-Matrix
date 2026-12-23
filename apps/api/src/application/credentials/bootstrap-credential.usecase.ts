/**
 * 自举凭证（bootstrap credential）的三个用例：签发 / 列举 / 吊销。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §5.4（bootstrap key）、§5.4.1（发放流程）；
 *   - `docs/contracts/openapi.yaml` 的 `createBootstrapCredential` /
 *     `listBootstrapCredentials` / `revokeBootstrapCredential`；
 *   - `docs/platform/audit-events.md` §5（动作枚举）、§6（`credential.*` 的 detail 允许键）、
 *     §9（规则 A-40）；
 *   - 规则 AS-14 / AS-22 / AS-29 / AS-30 / AS-31 / AS-32、AI-23、I-19。
 *
 * ## 四条硬规则
 *
 * ① **作用面是租户**（AS-29）：落库 `type='bootstrap'`、`scope='tenant'`、`agent_id` 为空。
 *    路径里的 `project_id` 只决定**谁能签发**与**审计归属**。
 * ② **有效期由服务端定死**（AS-30）：上限 `AUTH_BOOTSTRAP_KEY_TTL_SEC`，
 *    调用方只能要**更早**的 `expires_at`；超上限 → `10001`。
 * ③ **明文只返回一次**（AS-22 / AS-14）：落库的只有哈希、反查值与前缀。
 * ④ **吊销立即生效且不级联**（AS-31 / AS-32）：没有双活窗口，也不连带吊销
 *    该租户下已签发的 Agent Key。
 *
 * ## 不提供幂等语义（AI-23）
 *
 * 幂等要求把"首次结果"存下来，而首次结果里**含明文密钥**——存它就等于
 * 平台持有了明文（与 AS-14 冲突）。因此签发是**一次性动作**：重复调用
 * 会得到**另一把**不同的 key，调用方必须把明文立即持久化。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import type {
  BootstrapCredentialIssuer,
  BootstrapCredentialIssueRequest,
} from "./bootstrap-credential-issuer";
import type {
  BootstrapCredentialRecord,
  BootstrapCredentialRepository,
} from "./bootstrap-credential.repository";
import {
  resolveBootstrapExpiry,
  resolveBootstrapRevokeTransition,
  type BootstrapCredentialStatus,
} from "../../domain/credentials/bootstrap-credential";

/** 用例的公共选项。 */
export interface BootstrapCredentialOptions {
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
  /**
   * 有效期上限（秒），来自 `AUTH_BOOTSTRAP_KEY_TTL_SEC`（默认 `86400`）。
   *
   * **不硬编码**：口径写在 AS-30，上限由配置承载。
   */
  readonly maxTtlSeconds: number;
}

/** 自举凭证的对外视图（**不含**任何密钥材料）。 */
export interface BootstrapCredentialView {
  readonly id: string;
  readonly type: "bootstrap";
  readonly scope: "tenant";
  readonly status: BootstrapCredentialStatus;
  readonly key_prefix: string;
  readonly expires_at: string;
  readonly last_used_at: string | undefined;
  readonly created_at: string;
}

/** 签发命令。 */
export interface CreateBootstrapCredentialCommand {
  /** 可选的**更早**到期时刻；不给则用服务端上限。 */
  readonly expires_at?: string | undefined;
}

/** 签发结果。 */
export interface CreateBootstrapCredentialResult {
  readonly credential: BootstrapCredentialView;
  /** 明文，**仅此一次**。 */
  readonly key: string;
}

/** 列举命令。 */
export interface ListBootstrapCredentialsCommand {
  readonly page: number;
  readonly page_size: number;
}

/** 列举结果。 */
export interface ListBootstrapCredentialsResult {
  readonly items: readonly BootstrapCredentialView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 吊销命令。 */
export interface RevokeBootstrapCredentialCommand {
  readonly credential_id: string;
}

/** 吊销结果。 */
export interface RevokeBootstrapCredentialResult {
  readonly credential_id: string;
  readonly status: BootstrapCredentialStatus;
  /** true = 本次真的发生了状态变更；false = 幂等命中（状态未变）。 */
  readonly changed: boolean;
}

/** 行 → 对外视图（**只取展示字段**，哈希 / 反查值一律不出现在视图里）。 */
function toView(row: BootstrapCredentialRecord): BootstrapCredentialView {
  return {
    id: row.credential_id,
    type: "bootstrap",
    scope: "tenant",
    status: row.status,
    key_prefix: row.key_prefix,
    expires_at: row.expires_at,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
  };
}

/**
 * 签发自举凭证。
 *
 * 平台签发一把**租户级**的 bootstrap key → 落哈希与前缀 → 响应给**一次**明文。
 */
export class CreateBootstrapCredentialUseCase {
  constructor(
    private readonly repository: BootstrapCredentialRepository,
    private readonly issuer: BootstrapCredentialIssuer,
    private readonly audit: AuditSink,
    private readonly options: BootstrapCredentialOptions,
  ) {}

  async execute(
    command: CreateBootstrapCredentialCommand,
    ctx: RequestContext,
  ): Promise<CreateBootstrapCredentialResult> {
    const now = this.options.now?.() ?? new Date();

    // 有效期由服务端定死（AS-30）：调用方只能要更早的。
    const expiry = resolveBootstrapExpiry({
      now,
      requestedExpiresAt: command.expires_at,
      maxTtlSeconds: this.options.maxTtlSeconds,
    });
    if (!expiry.ok) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "有效期超出服务端允许的范围", {
        field: "expires_at",
        reason: expiry.reason,
      });
    }

    const issueRequest: BootstrapCredentialIssueRequest = { expires_at: expiry.expires_at };
    const issued = await this.issuer.issue(ctx, issueRequest);

    const row: BootstrapCredentialRecord = {
      credential_id: issued.credential_id,
      type: "bootstrap",
      scope: "tenant",
      key_hash: issued.key_hash,
      key_lookup: issued.key_lookup,
      key_prefix: issued.key_prefix,
      status: "active",
      expires_at: issued.expires_at,
      last_used_at: undefined,
      revoked_at: undefined,
      created_at: now.toISOString(),
    };

    await this.repository.insert(ctx, row);

    // 审计复用 `credential.create`，靠 `credential_type` 区分（A-40）。
    // detail 只允许 `credential_type` / `direction` / `key_prefix`（A-14 / A-39）。
    await this.audit.record(ctx, {
      action: "credential.create",
      resource_type: "credential",
      resource_id: row.credential_id,
      detail: {
        credential_type: "bootstrap",
        direction: "inbound",
        key_prefix: row.key_prefix,
      },
    });

    return { credential: toView(row), key: issued.key };
  }
}

/**
 * 列出自举凭证（**按租户**，AS-29）。
 *
 * 只返回 `key_prefix`——明文、哈希与反查值一律不出现在视图里（AS-22）。
 */
export class ListBootstrapCredentialsUseCase {
  constructor(private readonly repository: BootstrapCredentialRepository) {}

  async execute(
    command: ListBootstrapCredentialsCommand,
    ctx: RequestContext,
  ): Promise<ListBootstrapCredentialsResult> {
    const { items, total } = await this.repository.list(ctx, command.page, command.page_size);
    const consumed = (command.page - 1) * command.page_size + items.length;
    return {
      items: items.map(toView),
      page: command.page,
      page_size: command.page_size,
      total,
      has_next: consumed < total,
    };
  }
}

/**
 * 吊销自举凭证（**立即**生效，AS-31；**不**级联到已签发的 Agent Key，AS-32）。
 *
 * 幂等：已吊销 / 已过期 → `changed = false`，**不写库、不写审计**（I-19）。
 */
export class RevokeBootstrapCredentialUseCase {
  constructor(
    private readonly repository: BootstrapCredentialRepository,
    private readonly audit: AuditSink,
    private readonly options: Pick<BootstrapCredentialOptions, "now"> = {},
  ) {}

  async execute(
    command: RevokeBootstrapCredentialCommand,
    ctx: RequestContext,
  ): Promise<RevokeBootstrapCredentialResult> {
    const now = this.options.now?.() ?? new Date();
    const current = await this.repository.findById(ctx, command.credential_id);
    if (current === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "自举凭证不存在");
    }

    const transition = resolveBootstrapRevokeTransition(
      { status: current.status, expires_at: current.expires_at },
      now,
    );
    if (transition.idempotent) {
      return {
        credential_id: current.credential_id,
        status: transition.current_status,
        changed: false,
      };
    }

    const applied = await this.repository.revoke(ctx, current.credential_id, now.toISOString());
    if (!applied) {
      // 乐观锁未命中 = 凭证在"读"与"写"之间被别人改过——按**当前**状态报错。
      const latest = await this.repository.findById(ctx, command.credential_id);
      if (latest === null) {
        throw new PlatformError(ERROR_CODES.NOT_FOUND, "自举凭证不存在");
      }
      const latestTransition = resolveBootstrapRevokeTransition(
        { status: latest.status, expires_at: latest.expires_at },
        now,
      );
      if (latestTransition.idempotent) {
        return {
          credential_id: latest.credential_id,
          status: latestTransition.current_status,
          changed: false,
        };
      }
      throw new PlatformError(ERROR_CODES.CREDENTIAL_INVALID, "凭证已失效", {
        direction: "inbound",
        current_status: latestTransition.current_status,
      });
    }

    await this.audit.record(ctx, {
      action: "credential.revoke",
      resource_type: "credential",
      resource_id: current.credential_id,
      detail: {
        credential_type: "bootstrap",
        direction: "inbound",
        key_prefix: current.key_prefix,
      },
    });

    return { credential_id: current.credential_id, status: "revoked", changed: true };
  }
}
