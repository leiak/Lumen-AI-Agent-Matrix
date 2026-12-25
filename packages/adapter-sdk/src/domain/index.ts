/**
 * 适配运行时的**领域层**（纯 TypeScript）。
 *
 * 分层依据（工程规范 ES-10）：领域层不引 NestJS、不引数据库驱动、不引 HTTP 客户端。
 * 这一层是**契约的可执行形态**——[适配器契约](../../../../docs/contracts/adapter-contract.md)
 * §2 ~ §7 的每一条规则在这里都有对应实现。
 */

export {
  type Adapter,
  type AdapterCapabilities,
  type AdapterContext,
  type AdapterCredential,
  type AdapterEnvelope,
  type AdapterHealthReport,
  type AdapterProfile,
  type AdapterRequest,
  type AdapterResponse,
  type AdapterRuntimeFragment,
  type AdapterStreamEvent,
  type AdapterStreamEventType,
} from "./adapter-contract";

export {
  ADAPTER_ID_MAX_LENGTH,
  ADAPTER_ID_MIN_LENGTH,
  ADAPTER_ID_PATTERN,
  assertValidAdapterId,
  isValidAdapterId,
} from "./adapter-id";

export {
  ADAPTER_FAMILIES,
  FAMILY_CAPABILITY_BASELINE,
  isKnownAdapterFamily,
  type AdapterFamily,
  type FamilyCapabilityBaseline,
} from "./adapter-family";

export {
  RAW_EXCERPT_LIMIT,
  failureMessage,
  translateUpstreamFailure,
  type TranslatedFailure,
  type UpstreamFailure,
} from "./error-translation";

export {
  evaluateCapabilityGate,
  type CapabilityGateInput,
  type CapabilityGateResult,
} from "./capability-gate";

export {
  ADAPTER_TIMEOUT_MAX_MS,
  ADAPTER_TIMEOUT_MIN_MS,
  effectiveAdapterTimeoutMs,
  isTimeoutClamped,
  type EffectiveTimeoutInput,
} from "./timeout";

export { normalizeAdapterStream, type StreamNormalizationContext } from "./stream-sequence";

export { DEFAULT_API_KEY_HEADER, injectCredential, isCredentialUsable } from "./credential";

export { adapterFailureEnvelope, adapterSuccessEnvelope, type EnvelopeContext } from "./envelope";
