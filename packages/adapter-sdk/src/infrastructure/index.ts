/**
 * 适配运行时的**基础设施层**：出网口与具体 Profile 实现。
 *
 * **分层依据**（工程规范 ES-12）：**只有**基础设施层可以碰外部系统
 * （这里是 HTTP 客户端）。领域层与应用层不认识 `fetch`。
 *
 * 显式通过子路径 `@agentvisor/adapter-sdk/infrastructure` 引入——
 * 根导出不暴露本层，避免纯调用方进程被动加载 Node 的 `fetch` 实现。
 */

export {
  FetchOutboundHttpClient,
  joinUrl,
  type OutboundHttpClient,
  type OutboundHttpRequest,
  type OutboundHttpResponse,
} from "./outbound-http.client";

export { parseSseData, readLines } from "./line-reader";

export {
  LegacyRestAdapter,
  type LegacyRestAdapterConfig,
  type LegacyRestRoute,
} from "./legacy-rest.adapter";

export {
  OpenAiCompatAdapter,
  type OpenAiCompatAdapterConfig,
  type OpenAiCompatResult,
  type OpenAiMessagesMap,
} from "./openai-compat.adapter";

export {
  LEGACY_REST_PROFILE,
  OPENAI_COMPAT_PROFILE,
  REFERENCE_PROFILES,
  createReferenceAdapters,
  type ReferenceAdapter,
} from "./reference-profiles";
