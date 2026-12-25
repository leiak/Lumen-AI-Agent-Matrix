/**
 * 出向调用切片的**领域层**：纯 TypeScript（ES-10）。
 *
 * | 模块                  | 角色                                                   |
 * | --------------------- | ------------------------------------------------------ |
 * | `target.ts`           | 调用目标的形状 + Manifest → 路由的映射                 |
 * | `agent-response.ts`   | 智能体响应归一化（包络解析 + 输出 schema 校验）          |
 * | `call-timeout.ts`     | 单次调用超时的口径（取更严格者）                        |
 * | `deployment-router.ts`| 灰度加权随机选路（C-21）                                |
 *
 * 这一层**不含** HTTP 客户端、不含 KMS、不含数据库驱动。
 */

export type { OutboundAuthType } from "./outbound-auth";
export type {
  AgentInvocationScope,
  CapabilityDeclaration,
  InvocationCandidates,
  InvocationRoute,
  InvocationRouteSource,
} from "./target";
export { DEFAULT_ROUTE_TIMEOUT_MS, readInvocationRoute } from "./target";
export type { OutputValidationResult } from "./agent-response";
export { assertAgentOutput, parseAgentEnvelope, validateAgentOutput } from "./agent-response";
export {
  CALL_TIMEOUT_MAX_MS,
  CALL_TIMEOUT_MIN_MS,
  effectiveCallTimeoutMs,
  resolveCallTimeout,
} from "./call-timeout";
export type { CallTimeoutInput, CallTimeoutSource, ResolvedCallTimeout } from "./call-timeout";
export type { RouteContext, RouteSelection, RoutableDeployment } from "./deployment-router";
export { selectDeployment } from "./deployment-router";
