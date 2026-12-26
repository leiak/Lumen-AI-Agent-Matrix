/**
 * 项目与环境的**领域规则**（纯 TypeScript，ES-10）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `Project` / `ProjectCreate` / `Environment` /
 *     `EnvironmentCreate`（名称正则、长度上限）；
 *   - `docs/security/roles-permissions.md` §3 第 1 / 7 行（内置环境、名称唯一）；
 *   - `docs/data/database-ddl.sql` 的 `ck_environments_name` 与
 *     `uq_environments_project_name`（数据库层的同名约束）。
 *
 * ## 为什么正则放在领域层而不是接口层
 *
 * 正则**同时**出现在三处：openapi 的 `pattern`、数据库的 `CHECK` 约束、
 * 以及服务端的运行时校验。三者必须一致，否则会出现"契约说是合法的、
 * 数据库却拒收"的窗口期——那种错会以 `50001` 的形态冒出来，调用方完全看不懂。
 *
 * 领域层放一份**可执行的**正则，接口层拿它判"形状对不对"，
 * 数据库拿自己的约束兜底。三处一致时，最外层的那道门永远是最先响的。
 *
 * ## 为什么这里不抛 `PlatformError`
 *
 * 领域层是**纯 TypeScript**：不依赖 NestJS，也不依赖协议包的错误码常量
 * （那会让领域层依赖协议包，破坏分层）。所以这里只回答"名字合不合法"，
 * 由调用方（接口层 / 用例层）决定怎么报错。
 */

/** 项目名正则：小写字母开头，后接小写字母、数字与连字符，总长 2 ~ 64。 */
export const PROJECT_NAME_PATTERN = /^[a-z][a-z0-9-]{1,63}$/;

/** 环境名正则：小写字母开头，后接小写字母、数字、下划线与连字符，总长 2 ~ 32。 */
export const ENVIRONMENT_NAME_PATTERN = /^[a-z][a-z0-9_-]{1,31}$/;

/** 项目创建时自动创建的四个内置环境（R-11：环境名在项目内唯一）。 */
export const BUILTIN_ENVIRONMENT_NAMES = ["dev", "test", "staging", "prod"] as const;

/** 内置环境里的**默认环境**——它是项目建成时唯一带 `is_default` 的那个。 */
export const DEFAULT_ENVIRONMENT_NAME = "dev";

/** 项目状态。`deleted` 是软删除的终态（`projects.deleted_at` 非空）。 */
export type ProjectStatus = "active" | "archived" | "deleted";

/** 项目名是否合法。 */
export function isProjectNameValid(name: string): boolean {
  return PROJECT_NAME_PATTERN.test(name);
}

/** 环境名是否合法。 */
export function isEnvironmentNameValid(name: string): boolean {
  return ENVIRONMENT_NAME_PATTERN.test(name);
}

/** 是否是项目创建时自动落库的内置环境名。 */
export function isBuiltinEnvironmentName(name: string): boolean {
  return (BUILTIN_ENVIRONMENT_NAMES as readonly string[]).includes(name);
}
