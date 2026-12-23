/**
 * `@agentvisor/test-utils` —— 测试夹具与契约断言助手。
 *
 * 只依赖 `@agentvisor/protocol`（ES-13 / ES-14）。
 */

import { ERROR_CODES, type Envelope } from "@agentvisor/protocol";

/** 固定 ULID 片段（测试里必须稳定，不能用随机值）。 */
export const FIXED_TRACE_ID = "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
export const FIXED_REQUEST_ID = "req_2K8QF3M5T7X9B1C3D5F7H9J2M4";

export interface TenantFixture {
  readonly tenant_id: string;
  readonly project_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly deployment_id: string;
  readonly subject: string;
}

/** 造一份稳定的租户夹具。 */
export function tenantFixture(overrides: Partial<TenantFixture> = {}): TenantFixture {
  return {
    tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    version_id: "ver_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    subject: "usr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    ...overrides,
  };
}

/** 断言一个包络是成功包络。 */
export function expectSuccess<T>(envelope: Envelope<T>): void {
  if (envelope.code !== ERROR_CODES.OK) {
    throw new Error(`期望成功包络，实际 code=${envelope.code} message=${envelope.message}`);
  }
}

/** 断言一个包络是失败包络，且 `data` 恒为 `null`。 */
export function expectFailure<T>(envelope: Envelope<T>, expectedCode?: number): void {
  if (envelope.code === ERROR_CODES.OK) {
    throw new Error("期望失败包络，实际是成功包络");
  }
  if (expectedCode !== undefined && envelope.code !== expectedCode) {
    throw new Error(`期望错误码 ${expectedCode}，实际 ${envelope.code}`);
  }
  if (envelope.data !== null) {
    throw new Error("失败包络的 data 必须恒为 null");
  }
}
