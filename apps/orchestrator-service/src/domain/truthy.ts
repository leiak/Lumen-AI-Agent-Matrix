/**
 * **真值判定**（纯 TypeScript）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2.2（`cases[].when` 求值为真）、
 * §3.1（边条件为真才流转）、§4.1 示例（`cases: [{"when": "true", "to": "fork"}]`）。
 *
 * ## 为什么口径是**一张表**而不是各写各的
 *
 * "条件为真"在编排里出现在**三处**：条件节点的 `expr`、条件节点的 `cases[].when`、
 * 边上的 `condition`。三处必须用**同一套**判定——否则会出现
 * "条件节点走了 `yes` 分支，但边上的条件判定为假"这种自相矛盾。
 *
 * ## 判定口径
 *
 * | 值                                     | 真 |
 * | -------------------------------------- | -- |
 * | `undefined` / `null`                   | 假 |
 * | `false`                                | 假 |
 * | `0`                                    | 假 |
 * | `""`（空串）                            | 假 |
 * | 其它一切（`1`、`"false"`、`{}`、`[]`）   | 真 |
 *
 * **字符串 `"false"` 判为真**：表达式求值返回的是**布尔**，
 * 字符串 `"false"` 是用户数据里的一个字面量。把它当假会制造"看起来判反了"的怪现象——
 * 而这种错误在运行期只表现为"分支没走到"，极难排查。
 */

/**
 * 判断一个值是否"为真"。
 *
 * @param value 待判定的值（任何类型）。
 * @returns `true` 表示条件成立。
 */
export function isTruthy(value: unknown): boolean {
  if (value === undefined || value === null) {
    return false;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  if (typeof value === "string") {
    return value.length > 0;
  }
  return true;
}
