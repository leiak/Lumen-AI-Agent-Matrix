/**
 * 入向凭证的**持久化端口**（Port）。
 *
 * 契约依据：`docs/data/database-ddl.sql` 的 `agent_credentials_inbound`、
 * `docs/security/auth-security.md` §5（Agent Key 生命周期）、§8（轮换与双活窗口）、
 * `docs/security/secrets-config.md` §4.3（两张凭证表）。
 *
 * ## 方向（C-69）
 *
 * 入向 = 智能体 → 平台。**智能体持有明文**，平台侧只存：
 *
 * | 列            | 用途                                    | 能否反查 |
 * | ------------- | --------------------------------------- | -------- |
 * | `key_hash`    | argon2id(pepper ‖ 明文)，**盐随机**     | 否       |
 * | `key_lookup`  | HMAC-SHA256(pepper, 明文)，**确定性**   | 是       |
 * | `key_prefix`  | 展示用短前缀（如 `ak_live_ab12`）        | **否**   |
 *
 * 这张表**没有明文列**，也没有 `secret_ref` 列——入向凭证的本体在智能体手里。
 *
 * ## 强制约束（与其它仓储一致）
 *
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## 轮换与出向**语义相反**
 *
 * 出向轮换把旧凭证**立即作废**；入向轮换给旧凭证留一段**双活窗口**
 * （新旧均有效）。窗口的落点不是新状态，而是**缩短旧凭证的 `expires_at`**：
 *
 * ```text
 * 旧凭证.expires_at := min(原 expires_at, grace_until)
 * ```
 *
 * 窗口过后旧凭证按 `expires_at` **惰性收敛**为 `expired`——不需要后台作业。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  InboundCredentialStatus,
  InboundCredentialType,
} from "../../domain/credentials/inbound-credential";

/** 入向凭证行（`agent_credentials_inbound` 的只读投影）。 */
export interface InboundCredentialRecord {
  readonly credential_id: string;
  readonly agent_id: string;
  readonly type: InboundCredentialType;
  /**
   * 凭证作用域。
   *
   * - `agent` → 挂在某个智能体上（本端点创建的全部是这种）；
   * - `tenant` → 租户级（`bootstrap` 自举凭证，`agent_id` 为空）。
   */
  readonly scope: "agent" | "tenant";
  /** argon2id 哈希（盐随机，只用于校验）。 */
  readonly key_hash: string;
  /** HMAC-SHA256(pepper, 明文)，确定性反查值。 */
  readonly key_lookup: string;
  /** 展示用前缀。 */
  readonly key_prefix: string;
  readonly status: InboundCredentialStatus;
  readonly expires_at: string | undefined;
  readonly last_used_at: string | undefined;
  readonly revoked_at: string | undefined;
  /** 轮换来源（指向被轮换掉的上一把凭证）。 */
  readonly rotated_from: string | undefined;
  readonly created_at: string;
}

/** 轮换入参。 */
export interface InboundCredentialRotation {
  readonly agent_id: string;
  /** 被轮换掉的旧凭证。 */
  readonly credential_id: string;
  /** 顶替它的新凭证行。 */
  readonly replacement: InboundCredentialRecord;
  /**
   * 旧凭证在双活窗口内的**新到期时刻** = `min(原 expires_at, grace_until)`。
   *
   * 旧凭证的 `status` **保持 `active`**——窗口内新旧均有效；
   * 窗口过后按这个时刻惰性收敛为 `expired`。
   */
  readonly old_expires_at: string;
}

/** 入向凭证的持久化端口。 */
export interface InboundCredentialRepository {
  /** 按 `(agent_id, credential_id)` 查凭证；不命中返回 `null`（不得当成异常）。 */
  findById(
    ctx: RequestContext,
    agentId: string,
    credentialId: string,
  ): Promise<InboundCredentialRecord | null>;

  /** 插入一条入向凭证。 */
  insert(ctx: RequestContext, row: InboundCredentialRecord): Promise<void>;

  /**
   * 轮换：缩短旧凭证的 `expires_at` + 新凭证落库，**同一事务**。
   *
   * 乐观锁条件：旧凭证 `status = 'active'` 且尚未到期。
   * 两个人同时点轮换时，后一次不能覆盖前一次已经生效的轮换结果。
   *
   * @returns `true` = 轮换已落库；`false` = 旧凭证已不是 active（未命中乐观锁）。
   */
  rotate(ctx: RequestContext, rotation: InboundCredentialRotation): Promise<boolean>;

  /**
   * 吊销（立即生效，泄漏应急用；**不等**双活窗口）。
   *
   * @returns `true` = 已吊销；`false` = 凭证已不是 active（未命中乐观锁）。
   */
  revoke(
    ctx: RequestContext,
    agentId: string,
    credentialId: string,
    revokedAt: string,
  ): Promise<boolean>;
}
