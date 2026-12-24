/**
 * 出向凭证生命周期用例（创建 / 轮换 / 吊销 / 列表）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `createCredential` / `rotateCredential` /
 *     `revokeCredential` / `listCredentials`；
 *   - `docs/security/secrets-config.md` §4.2（信封加密）、§4.3（两张凭证表）、§5（轮换）；
 *   - `docs/security/auth-security.md` §8（轮换与双活窗口）、§9（明文可见边界）；
 *   - `docs/platform/audit-events.md` §5（动作枚举）、§6（`credential.*` 的 detail 允许键）。
 *
 * ## 两种形态
 *
 * | 形态     | 触发条件                | 明文从哪来           | 落库                | 响应带 `key` |
 * | -------- | ----------------------- | -------------------- | ------------------- | ------------ |
 * | **自持** | 调用方**不带** `secret_ref` | 平台生成          | `ciphertext` + `kek_id` | 是           |
 * | **托管** | 调用方带 `secret_ref`   | 密钥服务持有        | 只存 `secret_ref`   | **否**       |
 *
 * 托管形态下平台**从未持有过明文**，所以响应里自然没有 `key`——这不是"漏了"，
 * 而是"本来就没有"。平台在调用智能体时按 `secret_ref` 去密钥服务取。
 *
 * ## 三条硬规则
 *
 * ① **出向永不存明文**（SC-17）：落库的只有密文 + `kek_id`。
 * ② **明文只返回一次**（AS-22）：创建 / 轮换响应里给一次，之后永不再下发；
 *    列表只给 `key_prefix`。
 * ③ **轮换立即作废旧密文**（SC-22）：出向轮换**没有**双活窗口——
 *    平台自己持有密钥，不需要兼容"还在用旧版的智能体"。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import { createHash } from "node:crypto";
import { ERROR_CODES, newId, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import type { OutboundKeyIssuer } from "./outbound-key-issuer";
import type {
  OutboundCredentialRecord,
  OutboundCredentialRepository,
} from "./outbound-credential.repository";
import type { SecretCipher } from "@agentvisor/agent-runtime";
import {
  resolveOutboundCredentialTransition,
  type OutboundCredentialStatus,
  type OutboundCredentialType,
} from "../../domain/credentials/outbound-credential";
import { isValidSecretRef } from "../../domain/credentials/secret-ref";

/** 出向凭证类型闭集（AS-17：出向不含 `bootstrap`）。 */
const OUTBOUND_TYPES: readonly OutboundCredentialType[] = ["api_key", "oauth2", "mtls"];

/** 托管形态的展示前缀标记（`sk_ref_ab12`）——与自持形态的 `sk_xxx_ab12` 区分。 */
const MANAGED_PREFIX_MARK = "sk_ref_";

/** 用例的公共选项。 */
export interface OutboundCredentialOptions {
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
}

/** 出向凭证的对外视图（**不含**任何密钥材料）。 */
export interface OutboundCredentialView {
  /** 凭证 ID。字段名是 `id`——与 openapi `components.schemas.Credential` 恒定一致。 */
  readonly id: string;
  readonly agent_id: string;
  readonly direction: "outbound";
  readonly type: OutboundCredentialType;
  readonly key_prefix: string;
  readonly status: OutboundCredentialStatus;
  readonly expires_at: string | undefined;
  readonly last_used_at: string | undefined;
  readonly created_at: string;
}

/** 创建命令。 */
export interface CreateOutboundCredentialCommand {
  readonly agent_id: string;
  readonly direction: "inbound" | "outbound";
  readonly type: string;
  /** 不传 = 平台自持（生成密钥并信封加密）；传了 = 密钥服务托管。 */
  readonly secret_ref?: string | undefined;
  /** 出向请求头名（Manifest `auth.header` 才是权威，这里只做入参透传）。 */
  readonly header?: string | undefined;
  readonly expires_at?: string | undefined;
}

/** 创建结果。 */
export interface CreateOutboundCredentialResult {
  readonly credential: OutboundCredentialView;
  /** 明文，**仅此一次**；托管形态下为 `undefined`（平台从未持有明文）。 */
  readonly key: string | undefined;
}

/** 轮换命令。 */
export interface RotateOutboundCredentialCommand {
  readonly agent_id: string;
  readonly credential_id: string;
}

/** 轮换结果。 */
export interface RotateOutboundCredentialResult {
  readonly credential: OutboundCredentialView;
  /** 新明文，**仅此一次**。 */
  readonly key: string;
  /**
   * 双活窗口截止时刻。
   *
   * 出向轮换**恒为 `undefined`**（SC-22：旧密文立即作废，没有双活窗口）。
   * 字段保留是为了让契约形状与入向一致——同一个 `rotate` 端点两个方向共用。
   */
  readonly grace_until: string | undefined;
}

/** 吊销命令。 */
export interface RevokeOutboundCredentialCommand {
  readonly agent_id: string;
  readonly credential_id: string;
}

/** 吊销结果。 */
export interface RevokeOutboundCredentialResult {
  readonly credential_id: string;
  readonly status: OutboundCredentialStatus;
  /** true = 本次真的发生了状态变更；false = 幂等命中（状态未变）。 */
  readonly changed: boolean;
}

/** 行 → 对外视图（**只取展示字段**，密文 / `secret_ref` 一律不出现在视图里）。 */
function toView(row: OutboundCredentialRecord): OutboundCredentialView {
  return {
    id: row.credential_id,
    agent_id: row.agent_id,
    direction: "outbound",
    type: row.type,
    key_prefix: row.key_prefix,
    status: row.status,
    expires_at: row.expires_at,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
  };
}

/** 托管形态的展示前缀：由 `secret_ref` 派生，**不含**密钥名本身（SC-11）。 */
function managedKeyPrefix(secretRef: string): string {
  return `${MANAGED_PREFIX_MARK}${createHash("sha256").update(secretRef, "utf8").digest("hex").slice(0, 4)}`;
}

/**
 * 自持形态的 `secret_ref`：指向平台自己托管的这条凭证。
 *
 * **必须**符合 `secret://<scope>/<id>/<name>` 三段式语法
 * （`docs/security/secrets-config.md` §3.1）——
 * `name` 段不允许出现 `/`，所以这里用 `credential_id` 直接作 `name`，
 * 而不是拼成 `credential/<id>` 那种四段形式（四段形式**过不了**自己的校验器）。
 */
function selfHostedSecretRef(tenantId: string, credentialId: string): string {
  return `secret://tenant/${tenantId}/${credentialId}`;
}

/** AAD：把密文钉在 `(tenant_id, credential_id)` 上。 */
function aadOf(tenantId: string, credentialId: string): string {
  return `${tenantId}:${credentialId}`;
}

/** 校验并归一化有效期。 */
function normalizeExpiresAt(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "有效期不是合法的时间戳", {
      field: "expires_at",
    });
  }
  return new Date(parsed).toISOString();
}

/**
 * 创建出向凭证。
 *
 * 自持形态：平台生成密钥 → 信封加密 → 落库 → 响应给一次明文。
 * 托管形态：只落 `secret_ref`，响应**不含**明文。
 */
export class CreateOutboundCredentialUseCase {
  constructor(
    private readonly repository: OutboundCredentialRepository,
    private readonly cipher: SecretCipher,
    private readonly issuer: OutboundKeyIssuer,
    private readonly audit: AuditSink,
    private readonly options: OutboundCredentialOptions = {},
  ) {}

  async execute(
    command: CreateOutboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<CreateOutboundCredentialResult> {
    if (command.direction !== "outbound") {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "本端点只支持出向凭证", {
        field: "direction",
        supported: ["outbound"],
      });
    }
    if (!OUTBOUND_TYPES.includes(command.type as OutboundCredentialType)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "出向凭证类型不在允许集合内", {
        field: "type",
        allowed: [...OUTBOUND_TYPES],
      });
    }
    const expiresAt = normalizeExpiresAt(command.expires_at);

    const credentialId = newId("credential");
    const now = this.options.now?.() ?? new Date();
    const createdAt = now.toISOString();

    let secretRef: string;
    let ciphertext: Buffer | null = null;
    let kekId: string | null = null;
    let keyPrefix: string;
    let key: string | undefined;

    if (command.secret_ref !== undefined) {
      // 托管形态：密钥本体在密钥服务里，平台**不生成也不落**密文。
      if (!isValidSecretRef(command.secret_ref)) {
        throw new PlatformError(ERROR_CODES.INVALID_PARAM, "secret_ref 语法非法", {
          field: "secret_ref",
        });
      }
      secretRef = command.secret_ref;
      keyPrefix = managedKeyPrefix(secretRef);
    } else {
      // 自持形态：平台生成密钥并信封加密（SC-17：出向永不存明文）。
      const issued = await this.issuer.issue();
      const sealed = await this.cipher.seal(issued.key, aadOf(ctx.tenant_id, credentialId));
      secretRef = selfHostedSecretRef(ctx.tenant_id, credentialId);
      ciphertext = sealed.ciphertext;
      kekId = sealed.kek_id;
      keyPrefix = issued.key_prefix;
      key = issued.key;
    }

    const row: OutboundCredentialRecord = {
      credential_id: credentialId,
      agent_id: command.agent_id,
      type: command.type as OutboundCredentialType,
      secret_ref: secretRef,
      ciphertext,
      kek_id: kekId,
      key_prefix: keyPrefix,
      status: "active",
      expires_at: expiresAt,
      last_used_at: undefined,
      revoked_at: undefined,
      rotated_from: undefined,
      created_at: createdAt,
    };

    await this.repository.insert(ctx, row);

    // 审计详情只允许 `credential_type` / `direction` / `key_prefix` / `rotated_from`（A-14）。
    await this.audit.record(ctx, {
      action: "credential.create",
      resource_type: "credential",
      resource_id: credentialId,
      detail: {
        credential_type: row.type,
        direction: "outbound",
        key_prefix: row.key_prefix,
      },
    });

    return { credential: toView(row), key };
  }
}

/**
 * 轮换出向凭证。
 *
 * 旧凭证**立即**作废（SC-22），新凭证的 `rotated_from` 指向旧凭证。
 * 托管形态的凭证无法由平台轮换（密钥本体不在平台手里）→ `20003`。
 */
export class RotateOutboundCredentialUseCase {
  constructor(
    private readonly repository: OutboundCredentialRepository,
    private readonly cipher: SecretCipher,
    private readonly issuer: OutboundKeyIssuer,
    private readonly audit: AuditSink,
    private readonly options: OutboundCredentialOptions = {},
  ) {}

  async execute(
    command: RotateOutboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<RotateOutboundCredentialResult> {
    const now = this.options.now?.() ?? new Date();
    const current = await this.repository.findById(ctx, command.agent_id, command.credential_id);
    if (current === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");
    }

    const transition = resolveOutboundCredentialTransition(
      { status: current.status, expires_at: current.expires_at },
      "rotate",
      now,
    );
    if (!transition.allowed) {
      throw credentialStateError(
        transition.current_status,
        current.expires_at,
        transition.allowed_actions,
      );
    }

    // 托管形态：密钥本体在密钥服务里，平台无法代为轮换——
    // 更不能悄悄把一把托管凭证换成自持凭证（那会改变它的托管语义）。
    if (current.ciphertext === null) {
      throw new PlatformError(ERROR_CODES.CREDENTIAL_INVALID, "托管凭证无法由平台轮换", {
        direction: "outbound",
        reason: "secret_managed_credential_rotation_not_supported",
        current_status: transition.current_status,
        allowed_actions: transition.allowed_actions,
      });
    }

    const replacementId = newId("credential");
    const issued = await this.issuer.issue();
    const sealed = await this.cipher.seal(issued.key, aadOf(ctx.tenant_id, replacementId));

    const replacement: OutboundCredentialRecord = {
      credential_id: replacementId,
      agent_id: current.agent_id,
      type: current.type,
      secret_ref: selfHostedSecretRef(ctx.tenant_id, replacementId),
      ciphertext: sealed.ciphertext,
      kek_id: sealed.kek_id,
      key_prefix: issued.key_prefix,
      status: "active",
      // 轮换**不延长**有效期：新凭证继承旧凭证的到期时刻。
      expires_at: current.expires_at,
      last_used_at: undefined,
      revoked_at: undefined,
      rotated_from: current.credential_id,
      created_at: now.toISOString(),
    };

    const applied = await this.repository.rotate(ctx, {
      agent_id: command.agent_id,
      credential_id: current.credential_id,
      replacement,
    });
    if (!applied) {
      // 乐观锁未命中 = 凭证在"读"与"写"之间被别人改过——按**当前**状态报错。
      const latest = await this.repository.findById(ctx, command.agent_id, command.credential_id);
      if (latest === null) {
        throw new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");
      }
      const latestTransition = resolveOutboundCredentialTransition(
        { status: latest.status, expires_at: latest.expires_at },
        "rotate",
        now,
      );
      throw credentialStateError(
        latestTransition.current_status,
        latest.expires_at,
        latestTransition.allowed_actions,
      );
    }

    await this.audit.record(ctx, {
      action: "credential.rotate",
      resource_type: "credential",
      resource_id: replacementId,
      detail: {
        credential_type: replacement.type,
        direction: "outbound",
        key_prefix: replacement.key_prefix,
        rotated_from: current.credential_id,
      },
    });

    return { credential: toView(replacement), key: issued.key, grace_until: undefined };
  }
}

/**
 * 吊销出向凭证（立即生效，泄漏应急用）。
 *
 * 幂等：已吊销 / 已过期 → `changed = false`，**不写库、不写审计**（I-19）。
 */
export class RevokeOutboundCredentialUseCase {
  constructor(
    private readonly repository: OutboundCredentialRepository,
    private readonly audit: AuditSink,
    private readonly options: OutboundCredentialOptions = {},
  ) {}

  async execute(
    command: RevokeOutboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<RevokeOutboundCredentialResult> {
    const now = this.options.now?.() ?? new Date();
    const current = await this.repository.findById(ctx, command.agent_id, command.credential_id);
    if (current === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");
    }

    const transition = resolveOutboundCredentialTransition(
      { status: current.status, expires_at: current.expires_at },
      "revoke",
      now,
    );
    if (transition.idempotent) {
      return {
        credential_id: current.credential_id,
        status: transition.current_status,
        changed: false,
      };
    }

    const applied = await this.repository.revoke(
      ctx,
      command.agent_id,
      command.credential_id,
      now.toISOString(),
    );
    if (!applied) {
      const latest = await this.repository.findById(ctx, command.agent_id, command.credential_id);
      if (latest === null) {
        throw new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");
      }
      const latestTransition = resolveOutboundCredentialTransition(
        { status: latest.status, expires_at: latest.expires_at },
        "revoke",
        now,
      );
      if (latestTransition.idempotent) {
        return {
          credential_id: latest.credential_id,
          status: latestTransition.current_status,
          changed: false,
        };
      }
      throw credentialStateError(
        latestTransition.current_status,
        latest.expires_at,
        latestTransition.allowed_actions,
      );
    }

    await this.audit.record(ctx, {
      action: "credential.revoke",
      resource_type: "credential",
      resource_id: current.credential_id,
      detail: {
        credential_type: current.type,
        direction: "outbound",
        key_prefix: current.key_prefix,
      },
    });

    return { credential_id: current.credential_id, status: "revoked", changed: true };
  }
}

/**
 * 凭证状态非法时的错误。
 *
 * `expired` → `20004 CREDENTIAL_EXPIRED`（410）；其余 → `20003 CREDENTIAL_INVALID`（401）。
 * 两者都是**针对目标凭证**的判定，不是对调用方的判定（`40004` 才是 RBAC，AS-24）。
 */
function credentialStateError(
  currentStatus: OutboundCredentialStatus,
  expiresAt: string | undefined,
  allowedActions: readonly string[],
): PlatformError {
  if (currentStatus === "expired") {
    return new PlatformError(ERROR_CODES.CREDENTIAL_EXPIRED, "凭证已过期", {
      direction: "outbound",
      expired_at: expiresAt,
      allowed_actions: allowedActions,
    });
  }
  return new PlatformError(ERROR_CODES.CREDENTIAL_INVALID, "凭证已失效", {
    direction: "outbound",
    current_status: currentStatus,
    allowed_actions: allowedActions,
  });
}
