/**
 * 适配运行时的**应用层**：端口与用例。
 *
 * 分层依据（工程规范 ES-11）：应用层**不含** SQL、**不含** NestJS 装饰器、
 * **不含** HTTP 客户端——它只编排领域规则与端口。
 */

export {
  createAdapterRegistry,
  defaultAdapterRegistry,
  registerAdapterProfile,
  type AdapterRegistration,
  type AdapterRegistry,
} from "./adapter-registry";

export { BaseAdapter } from "./base-adapter";

export {
  ABORT_REASON_CANCELED,
  ABORT_REASON_TIMEOUT,
  AdapterExecutionService,
  type AdapterExecutionInput,
  type AdapterExecutionOutcome,
} from "./adapter-execution.service";

export {
  AdapterStreamService,
  type AdapterStreamInput,
  type AdapterStreamOutcome,
} from "./adapter-stream.service";
