/**
 * 能力维度闸门（契约 §3.3）。
 *
 * **契约依据**：[适配器契约 §3.3](../../../../docs/contracts/adapter-contract.md)：
 *
 * | 场景                                     | 行为       | 失败码                                                   |
 * | ---------------------------------------- | ---------- | -------------------------------------------------------- |
 * | `adapted` 且 Profile 不支持该能力维度    | 调用期拦截 | `30003` / `30007` / `30008`                             |
 *
 * 三个码位各管一件事，**不能混用**：
 *   - `30003 CAPABILITY_UNSUPPORTED`：这个 Profile 根本不提供 `invoke`；
 *   - `30007 STREAM_UNSUPPORTED`：请求了 `stream=true`，但 Profile 不支持流式；
 *   - `30008 ASYNC_UNSUPPORTED`：请求了 `async=true`，但 Profile 不支持异步。
 *
 * 拦截发生在**调用期**而不是注册期——注册期只校验"Profile 存在"与
 * `adapter_config`（§3.3），因为"这次调用要不要流式"是**调用**才知道的事。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import type { AdapterProfile } from "./adapter-contract";

/** 闸门的输入。 */
export interface CapabilityGateInput {
  readonly profile: AdapterProfile;
  /** 被调用的能力名（写进 `details.capability`）。 */
  readonly capability: string;
  /** 请求是否要求流式。 */
  readonly stream: boolean;
  /** 请求是否要求异步。 */
  readonly async: boolean;
}

/** 闸门的结果。 */
export type CapabilityGateResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: number;
      readonly details: Readonly<Record<string, unknown>>;
    };

/**
 * 判定一次调用是否落在 Profile 的能力范围内。
 *
 * 判定顺序：`invoke` → `stream` → `async`。顺序固定，
 * 这样"两个维度都不支持"时返回的码**永远一样**（可断言的事实）。
 */
export function evaluateCapabilityGate(input: CapabilityGateInput): CapabilityGateResult {
  const { profile, capability } = input;

  if (!profile.capabilities.invoke) {
    return {
      ok: false,
      code: ERROR_CODES.CAPABILITY_UNSUPPORTED,
      details: { capability, adapter_type: profile.id },
    };
  }

  if (input.stream && !profile.capabilities.stream) {
    return {
      ok: false,
      code: ERROR_CODES.STREAM_UNSUPPORTED,
      details: { capability, adapter_type: profile.id },
    };
  }

  if (input.async && !profile.capabilities.async_task) {
    return {
      ok: false,
      code: ERROR_CODES.ASYNC_UNSUPPORTED,
      details: { capability, adapter_type: profile.id },
    };
  }

  return { ok: true };
}
