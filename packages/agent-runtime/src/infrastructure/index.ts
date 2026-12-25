/**
 * 出向调用切片的**基础设施层**：端口的实现（ES-12）。
 *
 * | 模块                                     | 角色                                     |
 * | ---------------------------------------- | ---------------------------------------- |
 * | `local-envelope-cipher.ts`               | 本地主密钥文件实现（`KMS_PROVIDER=local`）|
 * | `vault-transit-envelope-cipher.ts`       | Vault Transit 实现                        |
 * | `postgres-outbound-credential.resolver.ts` | 出向凭证的 PostgreSQL 实现（信封解封）  |
 * | `http-outbound-agent.client.ts`          | 出向 HTTP 客户端实现（`native` 契约模式） |
 * | `adapter-runtime.client.ts`              | 内部 RPC 客户端实现（`adapted` 契约模式）  |
 * | `sse.ts`                                 | SSE 字节流解析（两个流式客户端共用）      |
 * | `postgres-invocation-target.repository.ts`| 调用目标的 PostgreSQL 实现               |
 * | `postgres-call-record.repository.ts`      | 调用记录的 PostgreSQL 实现                |
 * | `redis-invocation-counter.ts`            | 限流 / 水位计数的 Redis 实现              |
 * | `node-redis-counter.client.ts`           | `redis` 包的窄适配器                     |
 *
 * 这一层**可以**碰 KMS、数据库驱动与 HTTP 客户端。
 */

export { LocalEnvelopeCipher } from "./local-envelope-cipher";
export type { LocalEnvelopeCipherOptions } from "./local-envelope-cipher";
export { VaultTransitEnvelopeCipher } from "./vault-transit-envelope-cipher";
export type {
  VaultAuthMethod,
  VaultTransitEnvelopeCipherOptions,
} from "./vault-transit-envelope-cipher";
export { PostgresOutboundCredentialResolver } from "./postgres-outbound-credential.resolver";
export { HttpOutboundAgentClient, buildOutboundSignature } from "./http-outbound-agent.client";
export type {
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
  HttpOutboundAgentClientOptions,
} from "./http-outbound-agent.client";
export { PostgresInvocationTargetRepository } from "./postgres-invocation-target.repository";
export { AdapterRuntimeClient } from "./adapter-runtime.client";
export type { AdapterRuntimeClientOptions } from "./adapter-runtime.client";
export { parseSse } from "./sse";
export type { ByteStreamLike, ByteStreamReaderLike } from "./sse";
export {
  PostgresCallRecordRepository,
  PostgresCallTraceScopeResolver,
} from "./postgres-call-record.repository";
export { RedisInvocationCounter } from "./redis-invocation-counter";
export type { RedisCounterClient } from "./redis-invocation-counter";
export { LazyRedisCounterClient, NodeRedisCounterClient } from "./node-redis-counter.client";
export type {
  ClosableRawRedisClient,
  RawRedisClient,
  RedisConnector,
} from "./node-redis-counter.client";
