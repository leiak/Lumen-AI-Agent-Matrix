/**
 * 平台 ID 的**前缀与字符集**校验（告警侧）。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` R-09（变量值只来自平台生成的 ID）、
 *     R-47（注入前必须校验**前缀**与**字符集**，校验不通过则本轮评估失败）、
 *     §2.1（`target_id` 的取值范围）；
 *   - `docs/data/database-ddl.sql` 的各表 `CHECK (id ~ '^xxx_[0-9A-HJKMNP-TV-Z]{26}$')`；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 5 第 13 / 14 条。
 *
 * ## 为什么"校验前缀 + 字符集"就是**注入防护**的全部
 *
 * PromQL 的变量位置是**结构化替换**（不是字符串拼接），模板本身是平台代码里的常量。
 * 那么"用户能不能通过 ID 注入 PromQL"就等价于"用户能不能让一个**非法 ID**
 * 混进替换位置"。
 *
 * 校验通过之后，替换进去的字符集是**封闭**的：`[0-9A-HJKMNP-TV-Z_]`——
 * 不含引号、不含反斜杠、不含逗号、不含括号、不含正则元字符。
 * 所以即使 `$agent_id` 这个位置在模板里是**正则 alternation**（`agent_id=~"$agent_id"`），
 * 注入进来的也只是一串平台自己发出来的 ID。
 *
 * ## 为什么校验失败是**错误**而不是"跳过"
 *
 * 校验失败说明**库里存了不该存的 ID**——这是一个数据问题，必须暴露出来。
 * 把它当成"条件不满足"会让引擎误判（ADR-0018 决策 12 的同类事故），
 * 把它当成"没有目标"会让规则**静默失效**。所以：区分 `error` 与 `skip`。
 */

/** 平台 ID 的前缀与字符集（与 DDL 的 CHECK 约束逐字一致）。 */
export const ALERT_ID_PATTERNS = {
  tenant: /^tn_[0-9A-HJKMNP-TV-Z]{26}$/,
  project: /^prj_[0-9A-HJKMNP-TV-Z]{26}$/,
  agent: /^agt_[0-9A-HJKMNP-TV-Z]{26}$/,
  deployment: /^dep_[0-9A-HJKMNP-TV-Z]{26}$/,
} as const;

/** 平台 ID 的种类。 */
export type PlatformIdKind = keyof typeof ALERT_ID_PATTERNS;

/** 智能体 ID 的格式（`agt_` + 26 位 ULID）——告警规则的 `target_id` 校验用。 */
export const ALERT_AGENT_ID_PATTERN = ALERT_ID_PATTERNS.agent;

/** 部署 ID 的格式（`dep_` + 26 位 ULID）——告警规则的 `target_id` 校验用。 */
export const ALERT_DEPLOYMENT_ID_PATTERN = ALERT_ID_PATTERNS.deployment;

/**
 * 判断一个字符串是不是**合法**的平台 ID。
 *
 * @param kind ID 种类（决定前缀）。
 * @param value 待校验的 ID。
 */
export function isPlatformId(kind: PlatformIdKind, value: string): boolean {
  if (typeof value !== "string") {
    return false;
  }
  return ALERT_ID_PATTERNS[kind].test(value);
}
