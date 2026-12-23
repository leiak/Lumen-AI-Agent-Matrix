/**
 * 自举凭证的**持久化端口**（Port）。
 *
 * 契约依据：`docs/data/database-ddl.sql` 的 `agent_credentials_inbound`、
 * `docs/security/auth-security.md` §5.4.1（发放流程）、
 * `docs/security/secrets-config.md` §4.3（两张凭证表）。
 *
 * ## 复用同一张表，但**不是**同一类凭证
 *
 * 自举凭证与智能体级入向凭证都落在 `agent_credentials_inbound`——区别在
 * DDL 那条 CHECK 上：
 *
 * ```text
 * (type = 'bootstrap' AND scope = 'tenant' AND agent_id IS NULL)
 * OR (type IN ('api_key','mtls') AND scope = 'agent' AND agent_id IS NOT NULL)
 * ```
 *
 * 因此本端口的记录类型里**没有** `agent_id` 字段——它在库里恒为 `NULL`，
 * 在类型层面也不给它位置。
 *
 * ## 强制约束（与其它仓储一致）
 *
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ **表里没有明文列**——仓储层**没有任何一条 SQL** 会写入密钥本体。
 *
 * ## 列表按**租户**而不是项目
 *
 * 路径里的 `project_id` 只决定"谁能看"（`bootstrap_credential:read` 权限点）与
 * 审计归属；凭证的作用面是租户（AS-29），所以列表也是租户级的。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { BootstrapCredentialStatus } from "../../domain/credentials/bootstrap-credential";

/** 自举凭证行（`agent_credentials_inbound` 中 `type='bootstrap'` 的只读投影）。 */
export interface BootstrapCredentialRecord {
  readonly credential_id: string;
  /** 恒为 `bootstrap`。 */
  readonly type: "bootstrap";
  /** 恒为 `tenant`（AS-29）。 */
  readonly scope: "tenant";
  /** argon2id 哈希（盐随机，只用于校验）。 */
  readonly key_hash: string;
  /** HMAC-SHA256(pepper, 明文)，确定性反查值。 */
  readonly key_lookup: string;
  /** 展示用前缀。 */
  readonly key_prefix: string;
  readonly status: BootstrapCredentialStatus;
  /** 有效期（ISO 8601）。自举凭证**恒有**有效期（AS-30 服务端定死）。 */
  readonly expires_at: string;
  readonly last_used_at: string | undefined;
  readonly revoked_at: string | undefined;
  readonly created_at: string;
}

/** 自举凭证的持久化端口。 */
export interface BootstrapCredentialRepository {
  /** 插入一条自举凭证。 */
  insert(ctx: RequestContext, row: BootstrapCredentialRecord): Promise<void>;

  /** 按 `credential_id` 查自举凭证；不命中返回 `null`（不得当成异常）。 */
  findById(ctx: RequestContext, credentialId: string): Promise<BootstrapCredentialRecord | null>;

  /**
   * 按**租户**列出自举凭证（分页）。
   *
   * 排序 `created_at DESC, id DESC`（与 openapi 的描述一致）。
   */
  list(
    ctx: RequestContext,
    page: number,
    pageSize: number,
  ): Promise<{ items: BootstrapCredentialRecord[]; total: number }>;

  /**
   * 吊销（立即生效，AS-31；**不等**双活窗口——bootstrap 没有双活窗口）。
   *
   * @returns `true` = 已吊销；`false` = 凭证已不是 active（未命中乐观锁）。
   */
  revoke(ctx: RequestContext, credentialId: string, revokedAt: string): Promise<boolean>;
}
