/**
 * 宿主进程的 **DI 令牌**。
 *
 * ## 为什么令牌住在 `interface` 层
 *
 * 令牌是**装配细节**：只有控制器与守卫需要按令牌注入（NestJS 的
 * `@Inject(TOKEN)` 必须拿到一个稳定的运行时标识）。
 * 应用层与基础设施层不认识它，也不该认识它——它们只接收普通对象。
 *
 * ## 为什么用字符串而不是 `Symbol`
 *
 * `Symbol` 更安全（不会与别人的令牌撞名），但它在**跨模块**时不好读：
 * 令牌会出现在 Nest 的依赖图日志里。字符串令牌配合 `@Inject()` 一样能用，
 * 而这里的名字已经足够独特（`AGENTVISOR_ADAPTER_*` 前缀）。
 */

/** 内部令牌（`AUTH_INTERNAL_TOKEN`）。 */
export const INTERNAL_TOKEN = "AGENTVISOR_ADAPTER_INTERNAL_TOKEN";

/**
 * 宿主配置（能力开关 + 内部令牌）。
 *
 * 为什么把它单独成一个令牌：`INTERNAL_TOKEN` 只承载**令牌字符串**，
 * 而能力开关是**布尔值**。两者混在一个令牌里，注入方就会拿字符串去当布尔值用。
 * 拆开之后，`INTERNAL_TOKEN` 保持单一职责，装配也只读一次配置。
 */
export const HOST_CONFIG = "AGENTVISOR_ADAPTER_HOST_CONFIG";

/**
 * 结构化 logger（供异常过滤器记录未分类异常）。
 *
 * ## 为什么这里**没有**"宿主用例服务"的令牌
 *
 * 服务（`AdapterHostService`）**用类本身当令牌**：NestJS 的 DI 允许直接
 * `constructor(private readonly host: AdapterHostService)`，
 * 控制器不必知道任何字符串。字符串令牌只留给**没有对应类**的值——
 * 这里是 `HOST_CONFIG`（一个普通对象）与 `INTERNAL_TOKEN`（一个字符串）。
 */
export const APP_LOGGER = "AGENTVISOR_ADAPTER_APP_LOGGER";
