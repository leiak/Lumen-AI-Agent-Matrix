/**
 * 出向凭证的注入（契约 §1 职责 ② / §4）。
 *
 * **契约依据**：[适配器契约 §1](../../../../docs/contracts/adapter-contract.md)：
 * Adapter 的职责之一是「**出向凭证注入**」；§4 的对照表写明——`adapted` 模式下
 * 「**谁**负责凭证注入」= **Adapter**：「Adapter 按 `auth` 把凭证注入上游请求头」。
 *
 * ## 为什么不放在平台侧（`packages/agent-runtime`）
 *
 * `native` 模式下平台**不注入**凭证——智能体自己校验（§4 对照表第一行）。
 * `adapted` 模式下凭证必须出现在**上游私有协议**的请求里，而"私有协议长什么样"
 * 只有 Adapter 知道。所以凭证注入是 **Adapter 的职责**，不是平台的。
 *
 * ## `mtls` 的特殊处理
 *
 * `mtls` 的材料是**客户端证书**，不是请求头——它由传输层（TLS 握手）使用。
 * 所以这里**不加任何头**，只保证不会把证书内容误当 bearer token 塞进去。
 */

import type { AdapterCredential } from "./adapter-contract";

/** `api_key` 缺省承载头（Manifest `auth.header` 缺省时）。 */
export const DEFAULT_API_KEY_HEADER = "Authorization";

/**
 * 把凭证注入请求头。
 *
 * 返回**新的**头对象——不修改入参，避免把调用方的头对象改脏。
 */
export function injectCredential(
  headers: Readonly<Record<string, string>>,
  credential: AdapterCredential | undefined,
): Record<string, string> {
  const result: Record<string, string> = { ...headers };

  if (credential === undefined || credential.type === "none") {
    return result;
  }

  if (credential.value === undefined || credential.value === "") {
    // 凭证声明了类型却没有值：这是**平台侧**的问题（解析失败），
    // 不在这里伪造一个空头——空头会被上游当成"凭证为空"，
    // 报出一个与真实原因不符的错误。调用方应当在进入本函数前就拦住。
    return result;
  }

  switch (credential.type) {
    case "api_key":
      result[credential.header ?? DEFAULT_API_KEY_HEADER] = credential.value;
      return result;
    case "oauth2":
      result[DEFAULT_API_KEY_HEADER] = `Bearer ${credential.value}`;
      return result;
    case "mtls":
      // 客户端证书由传输层使用，不落请求头。
      return result;
    default:
      return result;
  }
}

/**
 * 凭证是否**可用**（有值且类型受支持）。
 *
 * `none` 视为可用（不需要凭证也是一种合法声明）。
 */
export function isCredentialUsable(credential: AdapterCredential | undefined): boolean {
  if (credential === undefined) {
    return false;
  }
  if (credential.type === "none") {
    return true;
  }
  if (credential.type === "mtls") {
    return credential.ca_ref !== undefined || credential.value !== undefined;
  }
  return credential.value !== undefined && credential.value !== "";
}
