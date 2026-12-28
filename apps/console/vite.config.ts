import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * 控制台构建配置。
 *
 * 前端与后端同仓（ADR-0012）；开发时通过 `/v1` 代理到本地 api。
 *
 * **代理目标不写死端口**：宿主端口由 `deploy/compose/.env` 的 `API_PORT`
 * 决定（本机 8080 常被别的栈占用 → 覆盖成 18080），
 * 写死 8080 会让代理静默打到别的服务上。
 */
function resolveApiTarget(): string {
  const envPath = resolve(__dirname, "../../deploy/compose/.env");
  try {
    const content = readFileSync(envPath, "utf-8");
    const matched = /^API_PORT=(\d+)$/m.exec(content);
    if (matched?.[1]) {
      return `http://127.0.0.1:${matched[1]}`;
    }
  } catch {
    // `.env` 不存在时退回 compose 的默认值。
  }
  return "http://127.0.0.1:8080";
}

/**
 * 从 `deploy/compose/.env` 读取 OIDC 相关变量。
 *
 * ## 为什么控制台要读 compose 的 `.env`
 *
 * 浏览器里的控制台**没有后端进程**替它转发——它必须自己知道 Keycloak 在哪。
 * 而"Keycloak 在哪"这件事的真源是 `deploy/compose/.env` 的 `AUTH_OIDC_ISSUER`
 * （不是控制台自己造一个）。这里在**构建期**把它读出来注进前端，
 * 于是换端口只需改 compose 的 `.env`，前后端一起跟着变。
 *
 * 注意取的是**对外地址**（`http://localhost:8081/...`）而不是容器内地址
 * （`http://keycloak:8080/...`）——浏览器够不到 compose 网络里的服务。
 */
function readComposeEnv(): Record<string, string> {
  const envPath = resolve(__dirname, "../../deploy/compose/.env");
  const values: Record<string, string> = {};
  let content = "";
  try {
    content = readFileSync(envPath, "utf-8");
  } catch {
    return values;
  }
  for (const line of content.split(/\r?\n/)) {
    const matched = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (matched?.[1] !== undefined && matched[2] !== undefined) {
      values[matched[1]] = matched[2];
    }
  }
  return values;
}

const composeEnv = readComposeEnv();

const apiTarget = resolveApiTarget();

/** 缺省值与 `deploy/compose/.env.example` 对齐。 */
const oidcIssuer = composeEnv["AUTH_OIDC_ISSUER"] ?? "http://localhost:8081/realms/agentvisor";
const oidcClientId = composeEnv["AUTH_OIDC_CLIENT_ID"] ?? "agentvisor-console";

export default defineConfig({
  plugins: [react()],
  define: {
    // `import.meta.env` 在浏览器里是**编译期常量**（Vite 的 define 替换），
    // 不是运行期读环境变量——所以这几个值在 `vite build` 时就被定死。
    "import.meta.env.VITE_OIDC_ISSUER": JSON.stringify(oidcIssuer),
    "import.meta.env.VITE_OIDC_CLIENT_ID": JSON.stringify(oidcClientId),
  },
  resolve: {
    alias: {
      // 错误码常量必须与后端**同源**（DS-01）：控制台从 `@agentvisor/protocol`
      // 的生成产物里取 `ERROR_CODES` / `ERROR_CODE_META`，不手写任何数字。
      // 指向 **源码**而不是 `dist`——避免"改了协议包但没重新构建"时
      // 前端悄悄用着旧常量。
      "@agentvisor/protocol": resolve(__dirname, "../../packages/protocol/src/index.ts"),
      // 告警能力表（`ALERT_CAPABILITIES` 等）是**平台能力名的唯一真源**，
      // `apps/api`（规则 CRUD）与 `apps/worker-alert`（评估循环）共用同一份。
      // 控制台也直接引它，而不是抄一份——抄一份就多一个会漂移的地方，
      // 而漂移的代价是用户写出平台 Prometheus 里不存在的 metric，规则永远不触发
      // （正是 C-29 / 规则 CV-25 要防的事）。
      // 同样指向**源码**，理由与 `@agentvisor/protocol` 一致。
      "@agentvisor/alert/domain": resolve(__dirname, "../../packages/alert/src/domain/index.ts"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      // 业务接口。
      "/v1": { target: apiTarget, changeOrigin: true },
      // 运维探针（不属于 openapi 业务契约，但骨架页要用它判断平台是否可达）。
      "/healthz": { target: apiTarget, changeOrigin: true },
      "/readyz": { target: apiTarget, changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
