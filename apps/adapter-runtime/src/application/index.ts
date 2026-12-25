/**
 * 适配器宿主的**应用层**：请求解析与用例。
 *
 * 分层依据（工程规范 ES-11）：应用层不含 NestJS 装饰器、不含 SQL、
 * 不含 HTTP 客户端——它只编排领域规则与端口。
 *
 * | 文件                            | 职责                                                     |
 * | ------------------------------- | -------------------------------------------------------- |
 * | `adapter-host.request.ts`       | 内部 RPC 请求体 → `AdapterContext` + `AdapterRequest`    |
 * | `adapter-host.service.ts`       | 用例：同步调用 / 流式调用 / 就绪判定                     |
 */

export { parseAdapterHostRequest, type AdapterHostRequest } from "./adapter-host.request";

export {
  AdapterHostService,
  type AdapterHostOptions,
  type AdapterHostReadiness,
} from "./adapter-host.service";
