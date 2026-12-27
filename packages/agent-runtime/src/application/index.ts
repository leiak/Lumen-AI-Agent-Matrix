/**
 * 出向调用切片的**应用层**：端口（Port）与应用服务。
 *
 * | 模块                          | 角色                                                     |
 * | ----------------------------- | -------------------------------------------------------- |
 * | `secret-cipher.ts`            | 信封加密端口（`seal` / `open`）                          |
 * | `outbound-credential.ts`      | 出向凭证端口（`OutboundAuth` / 解析器）                  |
 * | `outbound-agent.client.ts`    | 出向 HTTP 客户端端口                                     |
| `adapted-agent-invoker.ts`    | `adapted` 模式的出向端口（平台 → 适配器宿主）            |
 * | `invocation.repository.ts`    | 调用目标的读模型端口 + 计数口径端口                       |
 * | `call-record.repository.ts`   | 调用记录的持久化端口                                     |
 * | `agent-invocation.service.ts` | 选路 → 组装 → 调用 → 归一化 → 落记录（同步 / 异步 / 流式共用） |
 *
 * 本层**不含** SQL、不含 NestJS 装饰器、不含 HTTP 客户端（ES-10 / ES-11 / ES-12）。
 */

export type { SealedSecret, SecretCipher } from "./secret-cipher";
export type { OutboundAuth, OutboundCredentialResolver } from "./outbound-credential";
export type {
  AdaptedAgentInvoker,
  AdaptedCredential,
  AdaptedInvokeRequest,
  AdaptedInvokeResponse,
  AdaptedRuntimeFragment,
  AdaptedScope,
} from "./adapted-agent-invoker";
export type {
  OutboundAgentClient,
  OutboundInvokeRequest,
  OutboundInvokeResponse,
  OutboundStreamEvent,
} from "./outbound-agent.client";
export type {
  CounterScopeKind,
  InvocationCounter,
  InvocationTargetRepository,
} from "./invocation.repository";
export type {
  CallAuditAction,
  CallAuditEvent,
  CallKind,
  CallOutcome,
  CallRecordEntry,
  CallRecordFilters,
  CallRecordPage,
  CallRecordRepository,
  CallTraceScope,
  CallTraceScopeResolver,
} from "./call-record.repository";
export { CALL_KINDS, CALL_OUTCOMES, callAuditAction } from "./call-record.repository";
export {
  AgentInvocationService,
  type InvocationInput,
  type InvocationOutcome,
  type LockedInvocationCommand,
  type LockedInvocationOutcome,
  type ResolvedInvocation,
} from "./agent-invocation.service";
