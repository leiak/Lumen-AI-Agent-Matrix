/**
 * 适配器宿主的**接口层**：路由、鉴权、异常出口、探针。
 *
 * 分层依据（工程规范 ES-10）：接口层只做路由与鉴权；
 * 用例在 `../application`，出网口在 `../infrastructure`。
 */

export { AdapterRuntimeController } from "./adapter-runtime.controller";
export { HealthController, ReadinessController } from "./health.controller";
export { InternalTokenGuard } from "./internal-token.guard";
export { PlatformExceptionFilter, sanitizeErrorDetails } from "./platform-exception.filter";
export { APP_LOGGER, HOST_CONFIG, INTERNAL_TOKEN } from "./tokens";
