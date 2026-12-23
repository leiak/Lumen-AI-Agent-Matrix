/**
 * 入向凭证生命周期用例（创建 / 轮换 / 吊销）。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §5（Agent Key 生命周期）、§8（轮换与双活窗口）；
 *   - `docs/security/secrets-config.md` §4.3（两张凭证表）、§5（轮换与双活窗口）；
 *   - `docs/contracts/openapi.yaml` 的 `createCredential` / `rotateCredential` /
 *     `revokeCredential`；
 *   - `docs/platform/audit-events.md` §5（动作枚举）、§6（`credential.*` 的 detail 允许键）。
 *
 * ## 入向 vs 出向：一句话区别
 *
 * | 方向       | 明文持有方 | 平台存什么             | 轮换时旧凭证           |
 * | ---------- | ---------- | ---------------------- | ---------------------- |
 * | **入向**   | 智能体     | argon2id 哈希 + 前缀   | **保留双活窗口**（新旧均有效） |
 * | 出向       | 平台       | 信封密文 + kek_id      | **立即作废**           |
 *
 * ## 三条硬规则
 *
 * ① **入向永不存明文**（AS-14 / ADR-0006 §29）：落库的只有 `key_hash` /
 *    `key_lookup` / `key_prefix`，明文只在创建 / 轮换响应里出现**一次**。
 * ② **明文只返回一次**（AS-22）：列表只给 `key_prefix`。
 * ③ **轮换保留双活窗口**（AS-21）：窗口 = `AUTH_CREDENTIAL_GRACE_MULTIPLIER` ×
 *    `heartbeat_interval_sec`；窗口内新旧**均有效**，之后旧凭证自动失效。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import type { AgentHeartbeatSource } from "./agent-heartbeat-source";
import type {
  InboundCredentialIssueRequest,
  InboundCredentialIssuer,
} from "./inbound-credential-issuer";
import type {
  InboundCredentialRecord,
  InboundCredentialRepository,
} from "./inbound-credential.repository";
import {
  computeInboundGraceWindow,
  resolveInboundCredentialTransition,
  resolveInboundGraceExpiry,
  type InboundCredentialStatus,
  type InboundCredentialType,
} from "../../domain/credentials/inbound-credential";

/**
 * 入向凭证的**可签发类型闭集**（AS-27）。
 *
 * 只有 `api_key` 是平台自己能签发的入向凭证：
 *
 * - `mtls` —— 客户端证书由 **PKI 链路**签发，平台不生成证书，也就没有"明文密钥"
 *   可哈希；它的凭证模型是证书指纹，与本端点不是一回事；
 * - `bootstrap` —— **租户级**自举凭证（`scope='tenant'`、`agent_id` 为空），
 *   用途是注册该租户的**第一个**智能体，走自举链路；
 * - `oauth2` —— 出向凭证类型（平台持有、用来调智能体）。
 *
 * DDL 允许 `mtls` 落库（`type IN ('api_key','mtls','bootstrap')`），
 * 但"能存"不等于"这个端点能签发"——见冲突台账 C-82。
 */
const INBOUND_ISSUABLE_TYPES: readonly InboundCredentialType[] = ["api_key"];

/** 用例的公共选项。 */
export interface InboundCredentialOptions {
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
  /**
   * 双活窗口倍数（`AUTH_CREDENTIAL_GRACE_MULTIPLIER`，默认 `2`）。
   *
   * **不硬编码**：窗口长度的口径写在 AS-21，倍数由配置承载。
   */
  readonly graceMultiplier?: number;
}

/** 入向凭证的对外视图（**不含**任何密钥材料）。 */
export interface InboundCredentialView {
  /** 凭证 ID。字段名是 `id`——与 openapi `components.schemas.Credential` 恒定一致。 */
  readonly id: string;
  readonly agent_id: string;
  readonly direction: "inbound";
  readonly type: InboundCredentialType;
  readonly key_prefix: string;
  readonly status: InboundCredentialStatus;
  readonly expires_at: string | undefined;
  readonly last_used_at: string | undefined;
  readonly created_at: string;
}

/** 创建命令。 */
export interface CreateInboundCredentialCommand {
  readonly agent_id: string;
  readonly direction: "inbound" | "outbound";
  readonly type: string;
  /** 入向**不接受** `secret_ref`——凭证本体在智能体手里，平台不引用密钥服务。 */
  readonly secret_ref?: string | undefined;
  /** 入向**不接受** `header`——请求头名由 Manifest 的 `auth.header` 权威承载。 */
  readonly header?: string | undefined;
  readonly expires_at?: string | undefined;
}

/** 创建结果。 */
export interface CreateInboundCredentialResult {
  readonly credential: InboundCredentialView;
  /** 明文，**仅此一次**。 */
  readonly key: string;
}

/** 轮换命令。 */
export interface RotateInboundCredentialCommand {
  readonly agent_id: string;
  readonly credential_id: string;
}

/** 轮换结果。 */
export interface RotateInboundCredentialResult {
  readonly credential: InboundCredentialView;
  /** 新明文，**仅此一次**。 */
  readonly key: string;
  /** 双活窗口截止时刻（入向**有**窗口，出向恒为 `undefined`）。 */
  readonly grace_until: string;
}

/** 吊销命令。 */
export interface RevokeInboundCredentialCommand {
  readonly agent_id: string;
  readonly credential_id: string;
}

/** 吊销结果。 */
export interface RevokeInboundCredentialResult {
  readonly credential_id: string;
  readonly status: InboundCredentialStatus;
  /** true = 本次真的发生了状态变更；false = 幂等命中（状态未变）。 */
  readonly changed: boolean;
}

/** 行 → 对外视图（**只取展示字段**，哈希 / 反查值一律不出现在视图里）。 */
function toView(row: InboundCredentialRecord): InboundCredentialView {
  return {
    id: row.credential_id,
    agent_id: row.agent_id,
    direction: "inbound",
    type: row.type,
    key_prefix: row.key_prefix,
    status: row.status,
    expires_at: row.expires_at,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
  };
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
 * 创建入向凭证。
 *
 * 平台签发一把新的 Agent Key → 落哈希与前缀 → 响应给**一次**明文。
 */
export class CreateInboundCredentialUseCase {
  constructor(
    private readonly repository: InboundCredentialRepository,
    private readonly issuer: InboundCredentialIssuer,
    private readonly audit: AuditSink,
    private readonly options: InboundCredentialOptions = {},
  ) {}

  async execute(
    command: CreateInboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<CreateInboundCredentialResult> {
    if (command.direction !== "inbound") {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "本端点只签发入向凭证", {
        field: "direction",
        supported: ["inbound"],
      });
    }
    if (!INBOUND_ISSUABLE_TYPES.includes(command.type as InboundCredentialType)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "入向凭证类型不在可签发集合内", {
        field: "type",
        allowed: [...INBOUND_ISSUABLE_TYPES],
        reason: inboundTypeReason(command.type),
      });
    }
    // 入向凭证的本体在智能体手里，平台不引用密钥服务、不存请求头名。
    if (command.secret_ref !== undefined) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "入向凭证不接受 secret_ref", {
        field: "secret_ref",
      });
    }
    if (command.header !== undefined) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "入向凭证不接受 header", {
        field: "header",
      });
    }

    const expiresAt = normalizeExpiresAt(command.expires_at);
    const now = this.options.now?.() ?? new Date();

    const issueRequest: InboundCredentialIssueRequest = {
      agent_id: command.agent_id,
      ttlSeconds: 0,
      ...(expiresAt === undefined ? {} : { expires_at: expiresAt }),
    };
    const issued = await this.issuer.issue(ctx, issueRequest);

    const row: InboundCredentialRecord = {
      credential_id: issued.credential_id,
      agent_id: command.agent_id,
      type: issued.type,
      scope: "agent",
      key_hash: issued.key_hash,
      key_lookup: issued.key_lookup,
      key_prefix: issued.key_prefix,
      status: "active",
      expires_at: expiresAt ?? issued.expires_at,
      last_used_at: undefined,
      revoked_at: undefined,
      rotated_from: undefined,
      created_at: now.toISOString(),
    };

    await this.repository.insert(ctx, row);

    // 审计详情只允许 `credential_type` / `direction` / `key_prefix` / `rotated_from`（A-14）。
    await this.audit.record(ctx, {
      action: "credential.create",
      resource_type: "credential",
      resource_id: row.credential_id,
      detail: {
        credential_type: row.type,
        direction: "inbound",
        key_prefix: row.key_prefix,
      },
    });

    return { credential: toView(row), key: issued.key };
  }
}

/**
 * 轮换入向凭证。
 *
 * 旧凭证在**双活窗口内保持 `active`**（新旧均有效），窗口过后按
 * `expires_at` 惰性收敛为 `expired`；新凭证的 `rotated_from` 指向旧凭证，
 * 且**继承**旧凭证的有效期（轮换不延长也不缩短寿命）。
 */
export class RotateInboundCredentialUseCase {
  constructor(
    private readonly repository: InboundCredentialRepository,
    private readonly issuer: InboundCredentialIssuer,
    private readonly heartbeat: AgentHeartbeatSource,
    private readonly audit: AuditSink,
    private readonly options: InboundCredentialOptions = {},
  ) {}

  async execute(
    command: RotateInboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<RotateInboundCredentialResult> {
    const now = this.options.now?.() ?? new Date();
    const current = await this.repository.findById(ctx, command.agent_id, command.credential_id);
    if (current === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");
    }

    const transition = resolveInboundCredentialTransition(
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

    // 窗口长度 = 倍数 × 心跳间隔（AS-21）。心跳间隔取自**当前活跃版本**的
    // Manifest；没有活跃版本 → `null` → 窗口 0 → 旧凭证立即失效（fail-closed）。
    const heartbeatIntervalSec = await this.heartbeat.resolveHeartbeatIntervalSec(
      ctx,
      command.agent_id,
    );
    const window = computeInboundGraceWindow({
      now,
      heartbeatIntervalSec,
      multiplier: this.options.graceMultiplier ?? 2,
    });

    // 新凭证**继承**旧凭证的有效期：原本有到期时刻就继承那个时刻；
    // 原本"永不过期"就继续永不过期（不得因为轮换而凭空多出一个到期时间）。
    const inheritedExpiresAt = current.expires_at;
    const issued = await this.issuer.issue(ctx, {
      agent_id: current.agent_id,
      ttlSeconds: 0,
      expires_at: inheritedExpiresAt ?? null,
    });

    const replacement: InboundCredentialRecord = {
      credential_id: issued.credential_id,
      agent_id: current.agent_id,
      type: current.type,
      scope: current.scope,
      key_hash: issued.key_hash,
      key_lookup: issued.key_lookup,
      key_prefix: issued.key_prefix,
      status: "active",
      expires_at: inheritedExpiresAt,
      last_used_at: undefined,
      revoked_at: undefined,
      rotated_from: current.credential_id,
      created_at: now.toISOString(),
    };

    const applied = await this.repository.rotate(ctx, {
      agent_id: command.agent_id,
      credential_id: current.credential_id,
      replacement,
      old_expires_at: resolveInboundGraceExpiry(current.expires_at, window.grace_until),
    });
    if (!applied) {
      // 乐观锁未命中 = 凭证在"读"与"写"之间被别人改过——按**当前**状态报错。
      const latest = await this.repository.findById(ctx, command.agent_id, command.credential_id);
      if (latest === null) {
        throw new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");
      }
      const latestTransition = resolveInboundCredentialTransition(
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
      resource_id: replacement.credential_id,
      detail: {
        credential_type: replacement.type,
        direction: "inbound",
        key_prefix: replacement.key_prefix,
        rotated_from: current.credential_id,
      },
    });

    return { credential: toView(replacement), key: issued.key, grace_until: window.grace_until };
  }
}

/**
 * 吊销入向凭证（**立即**生效，泄漏应急用；不等双活窗口）。
 *
 * 幂等：已吊销 / 已过期 → `changed = false`，**不写库、不写审计**（I-19）。
 */
export class RevokeInboundCredentialUseCase {
  constructor(
    private readonly repository: InboundCredentialRepository,
    private readonly audit: AuditSink,
    private readonly options: InboundCredentialOptions = {},
  ) {}

  async execute(
    command: RevokeInboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<RevokeInboundCredentialResult> {
    const now = this.options.now?.() ?? new Date();
    const current = await this.repository.findById(ctx, command.agent_id, command.credential_id);
    if (current === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");
    }

    const transition = resolveInboundCredentialTransition(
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
      const latestTransition = resolveInboundCredentialTransition(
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
        direction: "inbound",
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
  currentStatus: InboundCredentialStatus,
  expiresAt: string | undefined,
  allowedActions: readonly string[],
): PlatformError {
  if (currentStatus === "expired") {
    return new PlatformError(ERROR_CODES.CREDENTIAL_EXPIRED, "凭证已过期", {
      direction: "inbound",
      expired_at: expiresAt,
      allowed_actions: allowedActions,
    });
  }
  return new PlatformError(ERROR_CODES.CREDENTIAL_INVALID, "凭证已失效", {
    direction: "inbound",
    current_status: currentStatus,
    allowed_actions: allowedActions,
  });
}

/** 入向类型被拒时的**自解释**原因（AS-27）。 */
function inboundTypeReason(type: string): string {
  switch (type) {
    case "mtls":
      return "mTLS 客户端证书由 PKI 链路签发，不经本端点";
    case "bootstrap":
      return "bootstrap 是租户级自举凭证，由自举链路签发";
    case "oauth2":
      return "oauth2 是出向凭证类型（平台持有、用来调用智能体）";
    default:
      return "入向凭证只支持 api_key";
  }
}
