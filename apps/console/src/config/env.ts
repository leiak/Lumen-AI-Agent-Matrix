/**
 * 构建期注入的环境配置。
 *
 * 值来自 `deploy/compose/.env`（由 `apps/console/vite.config.ts` 的 `define`
 * 在构建期注入），**不是**运行期读 `process.env`——浏览器里没有 `process`
 * （ES-51 的前端例外写法见 `.eslintrc.cjs` 的 console 覆盖段）。
 *
 * 单一真源仍然是 `deploy/compose/.env`：
 * 换端口只改那一个文件，前后端一起跟着变。
 */
const ENV = import.meta.env as unknown as Record<string, string | undefined>;

/** Keycloak realm 的对外地址。 */
export const OIDC_ISSUER = ENV["VITE_OIDC_ISSUER"] ?? "http://localhost:8081/realms/agentvisor";

/** 公共客户端 ID（无 client secret）。 */
export const OIDC_CLIENT_ID = ENV["VITE_OIDC_CLIENT_ID"] ?? "agentvisor-console";

/**
 * 默认项目 ID。
 *
 * **为什么控制台要配置一个项目 ID**：契约里有 `GET /v1/projects`
 * （`listProjects`），但后端**尚未实现**该端点（`apps/api/src/interface/**`
 * 没有 project controller）。也就是说"当前用户能看哪些项目"这件事
 * 目前只能由控制台侧配置，而不是由接口发现。
 * 这是落地缺口，已登记在 VERIFICATION.md 的不一致清单里。
 */
export const DEFAULT_PROJECT_ID = ENV["VITE_PROJECT_ID"] ?? "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
