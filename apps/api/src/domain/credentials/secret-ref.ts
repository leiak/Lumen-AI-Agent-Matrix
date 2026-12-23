/**
 * `secret_ref` 语法（SC-09 / SC-10）。
 *
 * 契约依据：`docs/security/secrets-config.md` §3.1（格式）、§3.2（解析与授权）。
 *
 * ```text
 * secret://<scope>/<id>/<name>
 * ```
 *
 * `scope` 只有 5 个取值——**不含** `instance`（SC-09）：实例级密钥通过
 * `deployment` 作用域间接定位。
 *
 * `secret_ref` 是**引用**不是密钥本体（SC-10）：Manifest 与配置项里只允许出现
 * `secret_ref`，不允许出现密钥明文。
 */

/** `secret_ref` 的作用域闭集（SC-09）。 */
export const SECRET_REF_SCOPES = [
  "platform",
  "tenant",
  "project",
  "environment",
  "deployment",
] as const;

export type SecretRefScope = (typeof SECRET_REF_SCOPES)[number];

/** `secret_ref` 的完整正则（secrets-config §3.3 与 §3.1 一致）。 */
export const SECRET_REF_PATTERN =
  /^secret:\/\/(platform|tenant|project|environment|deployment)\/[A-Za-z0-9_.:-]+\/[A-Za-z0-9_.:-]+$/;

/** 解析出来的 `secret_ref`。 */
export interface ParsedSecretRef {
  readonly scope: SecretRefScope;
  readonly id: string;
  readonly name: string;
}

/** 判断一个字符串是否是合法的 `secret_ref`。 */
export function isValidSecretRef(value: string): boolean {
  return SECRET_REF_PATTERN.test(value);
}

/**
 * 解析 `secret_ref`；语法非法时返回 `null`。
 *
 * 解析失败**不抛异常**——调用方按"入参非法"处理（`10001 INVALID_PARAM`），
 * 而不是按"密钥服务不可用"处理（`50007`）：语法错误是调用方的错，
 * 密钥服务不可用是平台的错，两者的 HTTP 状态与重试语义完全不同。
 */
export function parseSecretRef(value: string): ParsedSecretRef | null {
  const matched = /^secret:\/\/([a-z]+)\/([^/]+)\/([^/]+)$/.exec(value);
  if (matched === null) {
    return null;
  }
  const [, scope, id, name] = matched;
  if (scope === undefined || id === undefined || name === undefined) {
    return null;
  }
  if (!isValidSecretRef(value)) {
    return null;
  }
  return { scope: scope as SecretRefScope, id, name };
}
