/**
 * 编排 DSL 的**钉扎守卫**（版本 + 不可变性）。
 *
 * 契约依据：
 *   - [ADR-0017](../../../docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md)
 *     决策 1（`schema_version` 是唯一真源；不支持的版本 → `10001` +
 *     `details.field='dsl.schema_version'` + `details.supported`）、
 *     决策 5（已保存的 DSL 不可修改 = O-07 → `10001`，`details.field='dsl'`）；
 *   - `docs/contracts/orchestration.md` §5.7 与 §8.4。
 *
 * 这两个守卫都是**纯函数**——不查库、不碰 IO，因此住在 `packages/orchestration`，
 * 由 `apps/api`（保存/提交路径）与 `apps/orchestrator-service`（执行路径）共用。
 */

import {
  ERROR_CODES,
  PlatformError,
  canonicalJson,
  supportedOrchestrationSchemaVersions,
} from "@agentvisor/protocol";

/**
 * 断言 DSL 的 `schema_version` 是平台**支持**的版本。
 *
 * 不支持的版本**不做降级、不做猜测**——直接告诉调用方支持哪些版本。
 *
 * ## "缺失"与"不支持"是**两件事**
 *
 * 本函数对两者**一视同仁**地抛 `10001`——但调用方通常需要区分：
 *
 *   - `schema_version` **缺失** → 这是**结构问题**，由校验管线报
 *     `SCHEMA` 错误（`20001` + `details.errors[]`），位置精确到字段；
 *   - `schema_version` **取值不支持** → 这是**版本问题**，必须报
 *     `10001` + `details.field='dsl.schema_version'` + `details.supported`
 *     （ADR-0017 决策 1）。
 *
 * 因此调用方应先读 {@link readSchemaVersion}：**有值**再调用本函数，
 * **无值**留给校验管线。
 */
export function assertSupportedSchemaVersion(dsl: unknown): void {
  const version = readSchemaVersion(dsl);
  const supported = supportedOrchestrationSchemaVersions();
  if (version !== undefined && supported.includes(version)) {
    return;
  }
  throw new PlatformError(
    ERROR_CODES.INVALID_PARAM,
    `不支持的 dsl.schema_version：${version ?? "<缺失>"}`,
    { field: "dsl.schema_version", supported: [...supported] },
  );
}

/** 读 DSL 的 `schema_version`（非字符串 → `undefined`）。 */
export function readSchemaVersion(dsl: unknown): string | undefined {
  if (dsl === null || typeof dsl !== "object" || Array.isArray(dsl)) {
    return undefined;
  }
  const version = (dsl as { schema_version?: unknown }).schema_version;
  return typeof version === "string" ? version : undefined;
}

/**
 * 规范化 JSON：对象键按字典序排序，数组保持原序。
 *
 * 用于**结构相等**比较——存档的 DSL 从 JSONB 取回来时键序已被数据库重排，
 * 直接 `JSON.stringify` 比字符串会误判"内容变了"。
 *
 * 实现住在 `packages/protocol`（ES-14 允许的唯一公共底座），
 * 与 `apps/api` 的 `manifest_hash` / `request_hash` 走**同一套**规则。
 */
export { canonicalJson } from "@agentvisor/protocol";

/**
 * 断言提交的 DSL 与**已存档**的那份**结构相同**（O-07）。
 *
 * ADR-0017 决策 5：Temporal 的 workflow 代码不可变，重放历史事件要求
 * 判定逻辑与当时一致。就地修改一份已保存的 DSL，会让**同一 workflow type**
 * 在不同时间点承载不同语义——历史重放必然出现分歧。
 *
 * 因此已保存的 DSL **只能整体新建**，不能就地改。
 */
export function assertDslUnchanged(saved: unknown, submitted: unknown): void {
  if (canonicalJson(saved) === canonicalJson(submitted)) {
    return;
  }
  throw new PlatformError(
    ERROR_CODES.INVALID_PARAM,
    "已保存的 DSL 不可修改：请新建一份编排提交修订，已存档的那份保持原样。",
    { field: "dsl" },
  );
}
