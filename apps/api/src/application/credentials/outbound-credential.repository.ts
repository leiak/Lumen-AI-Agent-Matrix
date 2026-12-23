/**
 * 出向凭证的**持久化端口**（Port）。
 *
 * 契约依据：`docs/data/database-ddl.sql` 的 `agent_credentials_outbound`、
 * `docs/security/secrets-config.md` §4.3（两张凭证表）、§5（轮换）、
 * `docs/security/auth-security.md` §8（轮换链）。
 *
 * ## 强制约束（与其它仓储一致）
 *
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## 轮换必须是**一个事务**
 *
 * 轮换 = 旧凭证立即作废 + 新凭证落库。这两件事**必须原子**：
 * 只作废不新建 = 凭证全丢；只新建不作废 = 同一把密钥同时可用两次。
 * 所以仓储暴露的是 `rotate`（一次事务里干完两件事），而不是两个独立方法。
 *
 * ## 这里**没有**列表方法
 *
 * 列表走**凭证目录**（`credential-directory.ts`）——一条跨方向的 UNION 读模型。
 * 出向仓储只管"按 ID 取 / 写 / 轮换 / 吊销"这四件事，
 * 跨方向的合并排序与分页不在这里做（两处各做一遍必然漂移）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  OutboundCredentialStatus,
  OutboundCredentialType,
} from "../../domain/credentials/outbound-credential";

/** 出向凭证行（`agent_credentials_outbound` 的只读投影）。 */
export interface OutboundCredentialRecord {
  readonly credential_id: string;
  readonly agent_id: string;
  readonly type: OutboundCredentialType;
  /** 指向密钥服务的引用（SC-10：只存引用，不存本体）。 */
  readonly secret_ref: string;
  /** 信封密文；托管模式（调用方自带 `secret_ref`）下为 `null`。 */
  readonly ciphertext: Buffer | null;
  /** KEK 标识；托管模式下为 `null`。 */
  readonly kek_id: string | null;
  /** 展示用前缀。 */
  readonly key_prefix: string;
  readonly status: OutboundCredentialStatus;
  readonly expires_at: string | undefined;
  readonly last_used_at: string | undefined;
  readonly revoked_at: string | undefined;
  /** 轮换来源（指向被轮换掉的上一把凭证）。 */
  readonly rotated_from: string | undefined;
  readonly created_at: string;
}

/** 轮换入参。 */
export interface OutboundCredentialRotation {
  readonly agent_id: string;
  /** 被轮换掉的旧凭证。 */
  readonly credential_id: string;
  /** 顶替它的新凭证行。 */
  readonly replacement: OutboundCredentialRecord;
}

/** 出向凭证的持久化端口。 */
export interface OutboundCredentialRepository {
  /** 按 `(agent_id, credential_id)` 查凭证。 */
  findById(
    ctx: RequestContext,
    agentId: string,
    credentialId: string,
  ): Promise<OutboundCredentialRecord | null>;

  /** 插入一条出向凭证。 */
  insert(ctx: RequestContext, row: OutboundCredentialRecord): Promise<void>;

  /**
   * 轮换：旧凭证立即作废（`status='revoked'`）+ 新凭证落库，**同一事务**。
   *
   * 实现必须带**乐观锁条件**（旧凭证 `status='active'`）：
   * 两个人同时点"轮换"时，后一次不能覆盖前一次已经生效的轮换结果。
   *
   * @returns `true` = 轮换已落库；`false` = 旧凭证已不是 active（未命中乐观锁）。
   */
  rotate(ctx: RequestContext, rotation: OutboundCredentialRotation): Promise<boolean>;

  /**
   * 吊销（立即生效，泄漏应急用）。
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
