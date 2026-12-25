/**
 * 适配器宿主的**基础设施层**：参考 Profile 的装载。
 *
 * 分层依据（工程规范 ES-12）：只有基础设施层可以碰外部系统
 * （这里是出站 HTTP 客户端）。领域层与应用层不认识 `fetch`。
 */

export { assembleAdapterHost, type AdapterHostRuntime } from "./adapter-host.assembly";
