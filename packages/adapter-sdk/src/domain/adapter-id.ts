/**
 * Profile 标识的命名规则与校验。
 *
 * **契约依据**：[适配器契约 §3.1](../../../../docs/contracts/adapter-contract.md)：
 *
 * | 规则     | 值                                                 |
 * | -------- | -------------------------------------------------- |
 * | 首字符   | 小写字母                                           |
 * | 后续字符 | 小写字母 / 数字 / 下划线 / 连字符                  |
 * | 总长度   | 2 ~ 64（含）                                       |
 * | 大小写   | 全部小写，平台按精确串匹配（**不**做大小写不敏感） |
 * | 唯一性   | 进程内全局唯一；重复注册抛错                       |
 *
 * 标识是 **Manifest `runtime.adapter` ↔ 已注册 Profile** 之间的**唯一**连线
 * （§3.3：Manifest 写什么，平台就调哪个 Profile；平台不按 `agent.type` 猜测）。
 * 所以它的校验必须**逐字**与 §8 检查清单第 1 条一致。
 */

/** Profile 标识的正则（契约 §2 末尾的 `ADAPTER_ID_PATTERN`）。 */
export const ADAPTER_ID_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;

/** 标识的最小长度（首字符 + 至少 1 个后续字符）。 */
export const ADAPTER_ID_MIN_LENGTH = 2;

/** 标识的最大长度。 */
export const ADAPTER_ID_MAX_LENGTH = 64;

/** 标识是否合法。 */
export function isValidAdapterId(id: string): boolean {
  return ADAPTER_ID_PATTERN.test(id);
}

/**
 * 校验标识，不合法时抛出可读的错误。
 *
 * 注册期就炸（契约 §7.1「初始化」：注册失败则该 Profile 不可用），
 * 比运行期拿着一个坏标识去调上游再报错**便宜得多**。
 */
export function assertValidAdapterId(id: string): void {
  if (isValidAdapterId(id)) {
    return;
  }
  throw new Error(
    `非法 adapter profile 标识：${id}（须匹配 ${ADAPTER_ID_PATTERN.source}，` +
      `长度 ${ADAPTER_ID_MIN_LENGTH} ~ ${ADAPTER_ID_MAX_LENGTH}）`,
  );
}
