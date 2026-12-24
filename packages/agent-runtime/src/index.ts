/**
 * `@agentvisor/agent-runtime` —— 平台 → 智能体 的**出向调用缝**。
 *
 * ## 这个包装什么
 *
 * | 模块                | 内容                                                          |
 * | ------------------- | ------------------------------------------------------------- |
 * | `secret-cipher.ts`  | 信封加密端口（`seal` / `open`）                                |
 * | `local-envelope-cipher.ts` | 本地主密钥文件实现（`KMS_PROVIDER=local`）              |
 * | `vault-transit-envelope-cipher.ts` | Vault Transit 实现（`KMS_PROVIDER=vault`）         |
 * | `outbound-credential.ts` | 出向凭证端口（`OutboundAuth` / `OutboundCredentialResolver`） |
 * | `postgres-outbound-credential.resolver.ts` | 出向凭证的 PostgreSQL 实现（信封解封）      |
 * | `outbound-agent.client.ts` | 出向 HTTP 客户端端口                              |
 * | `http-outbound-agent.client.ts` | 出向 HTTP 客户端实现（`native` 契约模式）        |
 * | `target.ts` | 调用目标的形状 + Manifest → 路由的映射          |
 * | `agent-response.ts` | 智能体响应归一化（包络 / 输出 schema）         |
 * | `call-timeout.ts` | 单次调用超时的口径（取更严格者）               |
 * | `deployment-router.ts` | 灰度加权随机选路（C-21）                     |
 *
 * ## 为什么它是**一个包**而不是两个 app 各写一份（ES-04 / ES-14）
 *
 * ES-04 禁止 `apps/` 互相 import。编排里的 `agent` 节点要调用被编排的智能体，
 * 而"怎么解析出向凭证、怎么算签名、怎么发这个 HTTP 请求"**只有一份正确实现**：
 *
 *   - 签名规范串（C-111）改一次，两边必须同时改——否则平台直调能通、编排调不通，
 *     而且这种漂移**不会编译报错**；
 *   - 信封格式改一次，两边必须同时改——否则旧密文在一处可解、在另一处解不开。
 *
 * 所以它下沉成包。ES-14 要求"新增公共工具包必须先论证不能放进已有包"，
 * 论证见 `docs/engineering/engineering-standards.md` §2.2 的依赖表。
 *
 * ## 分层
 *
 * 本包同时持有**端口**（`secret-cipher` / `outbound-credential` / `outbound-agent.client`）
 * 与**基础设施实现**（KMS、PostgreSQL、HTTP）。这是刻意的：端口与实现**必须同包**，
 * 否则消费方要同时依赖两个包，而这两个包的版本会各自漂移。
 *
 * 对 `apps/` 而言，本包整体处于 `infrastructure` 位置——
 * 只有它可以碰 KMS 与数据库驱动（ES-12）。
 */

export type { SealedSecret, SecretCipher } from "./secret-cipher";
export { LocalEnvelopeCipher } from "./local-envelope-cipher";
export type { LocalEnvelopeCipherOptions } from "./local-envelope-cipher";
export { VaultTransitEnvelopeCipher } from "./vault-transit-envelope-cipher";
export type {
  VaultAuthMethod,
  VaultTransitEnvelopeCipherOptions,
} from "./vault-transit-envelope-cipher";
export type {
  OutboundAuth,
  OutboundAuthType,
  OutboundCredentialResolver,
} from "./outbound-credential";
export { PostgresOutboundCredentialResolver } from "./postgres-outbound-credential.resolver";
export type {
  OutboundAgentClient,
  OutboundInvokeRequest,
  OutboundInvokeResponse,
  OutboundStreamEvent,
} from "./outbound-agent.client";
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
export { HttpOutboundAgentClient, buildOutboundSignature } from "./http-outbound-agent.client";
export type {
  ByteStreamLike,
  ByteStreamReaderLike,
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
  HttpOutboundAgentClientOptions,
} from "./http-outbound-agent.client";
