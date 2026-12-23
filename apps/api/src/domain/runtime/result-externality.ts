/**
 * 结果外置阈值判定（领域内核）。
 *
 * **契约依据**：
 *   - `docs/contracts/stream-async.md` §8：阈值 **256KB = 262144 字节**，
 *     判定对象是**结果序列化后的 UTF-8 字节数**（不是字符数、不是字段数），
 *     超阈值时 `tasks.result` 存 `{"__ref":"s3://..."}`；
 *   - `docs/domain/state-machines.md` §8 不变量 I-16；
 *   - `docs/conflict-ledger.md` C-56。
 *
 * 本文件是**纯 TypeScript**：不引 NestJS、不引数据库驱动（ES-10）。
 */

/** 外置阈值：256KB = 262144 字节。 */
export const RESULT_EXTERNALIZATION_THRESHOLD_BYTES = 262_144;

/** 对象存储中结果对象的固定路径前缀。 */
export const RESULT_OBJECT_PREFIX = "agentvisor-results";

const encoder = new TextEncoder();

/**
 * 计算结果序列化后的 UTF-8 字节数。
 *
 * 判定口径是**字节**而非字符——一个中文字符占 3 字节，用 `length` 判会低估三倍。
 *
 * 不可序列化的值（如循环引用）返回 `0`：函数**永不抛错**，判定失败时按"未超阈值"
 * 处理，真正的写入失败会在 JSONB 落库环节以 `50009 STORAGE_ERROR` 暴露，
 * 而不是在这里抛一个不在契约里的异常。
 */
export function measureResultBytes(result: unknown): number {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(result);
  } catch {
    return 0;
  }
  if (serialized === undefined) {
    return 0;
  }
  return encoder.encode(serialized).length;
}

/**
 * 结果是否需要外置到对象存储。
 *
 * 判定时机是**任务成功、写入 `tasks.result` 之前**（§8）。
 * 恰好等于阈值时**内联**——只有**超过**阈值才外置。
 */
export function shouldExternalizeResult(result: unknown): boolean {
  return measureResultBytes(result) > RESULT_EXTERNALIZATION_THRESHOLD_BYTES;
}

/**
 * 构造外置结果的引用对象。
 *
 * 字段集恒为 `__ref` 一项（`additionalProperties: false` 语义）。
 */
export function buildResultRef(project_id: string, task_id: string): { __ref: string } {
  return {
    __ref: `s3://${RESULT_OBJECT_PREFIX}/${project_id}/${task_id}/result.json`,
  };
}
