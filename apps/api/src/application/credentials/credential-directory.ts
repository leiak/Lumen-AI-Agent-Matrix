/**
 * **凭证目录**（读模型端口）。
 *
 * 契约依据：`docs/data/database-ddl.sql` 的 `agent_credentials_inbound` /
 * `agent_credentials_outbound`、`docs/platform/console-views.md` §4
 * （凭证 Tab 同时要 `inbound_count` 与 `outbound_count`）与 §5.5（凭证列表端点）、
 * `docs/contracts/openapi.yaml` 的 `listCredentials`。
 *
 * ## 为什么需要它
 *
 * 凭证分存两张表，但**端点的路径不带方向**（`.../agents/{agent_id}/credentials`）：
 * 调用方只看到一个"凭证"概念。于是必须有一处能把两张表**当成一个集合**来回答：
 *
 *   ① "这个智能体有哪些凭证？"（列表，含全局排序与全局分页）；
 *   ② "这条 `cred_id` 是哪个方向的？"（轮换 / 吊销前的分派）。
 *
 * ## 为什么合并在**数据层**做
 *
 * 两张表各自排序、各自分页，**合起来**的"第 N 页"不是"各自第 N 页"的并集。
 * 若在应用层拼两页，深分页（第 1000 页）就要把两个方向各拉
 * `offset + page_size` 行——数据量被无谓放大一个数量级。
 * 所以合并是一条 **UNION 查询**，在数据库里一次算完：
 * 全局排序 `created_at DESC, id DESC`、全局 `LIMIT/OFFSET`、全局 `COUNT`。
 *
 * ## 读模型即白名单
 *
 * 目录**只 SELECT 展示字段**——`key_hash` / `key_lookup` / `ciphertext` /
 * `kek_id` / `secret_ref` 这些列根本不出现在它的 SQL 里。
 * 也就是说，"列表泄漏密钥"这件事在这个端口上**结构上不可能**发生，
 * 而不是靠调用方自觉不取。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { CredentialView } from "./credential-view";

/** 凭证目录端口。 */
export interface CredentialDirectory {
  /**
   * 按 `(agent_id, credential_id)` **跨方向**查找凭证。
   *
   * @returns 命中的凭证视图（含 `direction`）；不命中返回 `null`。
   */
  findById(
    ctx: RequestContext,
    agentId: string,
    credentialId: string,
  ): Promise<CredentialView | null>;

  /**
   * 跨方向列出某智能体的**全部**凭证（offset 分页，C-17）。
   *
   * 排序固定为 `created_at DESC, id DESC`——两张表用同一套比较器，
   * 合并后的全局顺序才是确定的。
   */
  listByAgent(
    ctx: RequestContext,
    agentId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: CredentialView[]; total: number }>;
}
