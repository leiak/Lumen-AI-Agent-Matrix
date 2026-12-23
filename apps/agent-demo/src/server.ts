import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { ERROR_CODES } from "@agentvisor/protocol";

/**
 * 示例智能体（demo agent）的 HTTP 实现。
 *
 * 它是一个**智能体**，不是平台组件：对外实现平台 Agent 契约，
 * 用于本地联调（注册 → 心跳 → 调用）与契约自检。
 *
 * 契约要点：
 *   - 统一响应包络，字段集恒定 6 项（C-18）；
 *   - `code = 0` 表示成功；智能体侧允许 `200 + 非 0 code`（C-53）。
 *
 * 与平台进程一样，这里把**服务实现**与**进程入口**分开：
 * `server.ts` 可被单测直接驱动，`main.ts` 只负责监听端口。
 */

export const SERVICE = "agent-demo";

export interface DemoEnvelope {
  code: number;
  message: string;
  data: unknown;
  trace_id: string;
  request_id: string;
  timestamp: string;
}

/** 构造符合平台包络契约的响应体。 */
export function envelope(code: number, message: string, data: unknown): DemoEnvelope {
  return {
    code,
    message,
    data,
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
    timestamp: new Date().toISOString(),
  };
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    request.on("error", reject);
  });
}

/** 处理一次请求。 */
export async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = request.url ?? "/";

  // `/healthz` 与 `/v1/invoke` 是**注册用 Manifest 声明的路径**
  // （local-dev.md §6.1）：平台注册时探测 `runtime.health_path`，
  // 调用时打 `base_url + runtime.invoke_path`。路径对不上，
  // 注册会以 `20008 HEALTH_CHECK_FAILED` 失败、调用会 404。
  if (request.method === "GET" && path === "/healthz") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(envelope(ERROR_CODES.OK, "success", { status: "ok" })));
    return;
  }

  if (request.method === "GET" && path === "/heartbeat") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(envelope(ERROR_CODES.OK, "success", { status: "ok" })));
    return;
  }

  if (request.method === "POST" && path === "/v1/invoke") {
    const raw = await readBody(request);
    let payload: unknown = raw;
    try {
      payload = raw ? JSON.parse(raw) : {};
    } catch {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify(envelope(ERROR_CODES.INVALID_JSON, "invalid json", null)));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(envelope(ERROR_CODES.OK, "success", buildData(payload))));
    return;
  }

  response.writeHead(404, { "Content-Type": "application/json" });
  response.end(JSON.stringify(envelope(ERROR_CODES.NOT_FOUND, "not found", null)));
}

/**
 * 按 `capability` 构造调用结果。
 *
 * **为什么必须分能力**：演示 Manifest 为两个能力各声明了 `output_schema`
 * （`summarize_clause` → `{result: string}`、`review_contract` → `{issues: []}`），
 * 平台在调用后按 `output_schema` 校验智能体返回值（M2-5），不符即 `30013`。
 * 一个"什么都回显"的智能体过不了自己声明的契约。
 *
 * 未声明的能力一律回显——平台侧会先以 `30014 CAPABILITY_NOT_FOUND` 拦下，
 * 所以回显分支只在**直连**智能体时才会被用到。
 */
function buildData(payload: unknown): Record<string, unknown> {
  const request = isObject(payload) ? payload : {};
  const capability = typeof request["capability"] === "string" ? request["capability"] : "";
  const input = isObject(request["input"]) ? request["input"] : {};
  const base: Record<string, unknown> = { service: SERVICE, echo: payload };

  if (capability === "summarize_clause") {
    return { ...base, result: summarize(input) };
  }
  if (capability === "review_contract") {
    return { ...base, issues: review(input) };
  }
  return base;
}

/** `summarize_clause` 的结果：截断到 40 字。 */
function summarize(input: Record<string, unknown>): string {
  const text = readText(input);
  const head = text.slice(0, 40);
  return `摘要：${head}${text.length > 40 ? "…" : ""}`;
}

/** `review_contract` 的结果：一条占位风险项（演示智能体不做实质风险识别）。 */
function review(input: Record<string, unknown>): Array<Record<string, unknown>> {
  if (readText(input) === "") {
    return [];
  }
  return [{ clause: "全文", risk: "演示智能体只做占位审查，未做实质风险识别" }];
}

/** 从 `input` 里取文本（缺失或非字符串 → 空串）。 */
function readText(input: Record<string, unknown>): string {
  const value = input["text"];
  return typeof value === "string" ? value : "";
}

/** 是否是一个可读的对象（非数组、非 `null`）。 */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 创建示例智能体的 HTTP 服务（不监听端口，便于单测驱动）。 */
export function createDemoServer(): Server {
  return createServer((request, response) => {
    void handle(request, response).catch(() => {
      response.writeHead(500, { "Content-Type": "application/json" });
      response.end(JSON.stringify(envelope(ERROR_CODES.INTERNAL_ERROR, "internal error", null)));
    });
  });
}
