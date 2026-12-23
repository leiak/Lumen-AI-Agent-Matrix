import { createDemoServer } from "./server";

/**
 * 示例智能体的进程入口。
 *
 * 端口由容器编排注入（compose 里是 `PORT: "8080"`，宿主映射 9091 → 8080）。
 * 示例智能体不是平台进程，因此允许直读环境变量（见 .eslintrc.cjs 的 apps/agent-demo 例外）。
 */
const PORT = Number(process.env["PORT"] ?? 9090);

const server = createDemoServer();

server.listen(PORT, "0.0.0.0", () => {
  process.stdout.write(`agent-demo listening on ${PORT}\n`);
});
