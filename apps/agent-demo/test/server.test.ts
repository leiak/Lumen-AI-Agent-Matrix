import type { Server } from "node:http";
import { ERROR_CODES } from "@agentvisor/protocol";
import { SERVICE, createDemoServer, envelope } from "../src/server";

/**
 * 示例智能体的契约自检。
 *
 * 它实现的是**平台 Agent 契约**（`docs/contracts/agent-manifest.md` 与
 * `docs/contracts/response-envelope.md`），所以响应包络字段集必须恒定 6 项。
 *
 * ## 它实现的路径必须与 demo Manifest 一致
 *
 * 注册用的 Manifest（[local-dev.md §6.1](../../../docs/engineering/local-dev.md)）
 * 声明了 `runtime.health_path = "/healthz"`、`runtime.invoke_path = "/v1/invoke"`。
 * 平台在注册时**探测** `health_path`，调用时**打** `base_url + invoke_path`——
 * 两边路径只要有一处对不上，注册就会以 `20008 HEALTH_CHECK_FAILED` 失败，
 * 调用会 404。所以路径不是实现细节，而是**对外契约**。
 */
describe("agent-demo", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createDemoServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("监听地址不可用");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  it("TC-DEMO-PATH-1 GET /healthz 返回成功包络（Manifest 的 health_path）", async () => {
    const response = await fetch(`${baseUrl}/healthz`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.code).toBe(ERROR_CODES.OK);
    expect(Object.keys(body).sort()).toEqual([
      "code",
      "data",
      "message",
      "request_id",
      "timestamp",
      "trace_id",
    ]);
  });

  it("TC-DEMO-PATH-2 GET /heartbeat 返回成功包络", async () => {
    const response = await fetch(`${baseUrl}/heartbeat`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { code: number };
    expect(body.code).toBe(ERROR_CODES.OK);
  });

  it("TC-DEMO-PATH-3 POST /v1/invoke 回显请求体（Manifest 的 invoke_path）", async () => {
    const response = await fetch(`${baseUrl}/v1/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ q: "hello" }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      code: number;
      data: { service: string; echo: unknown };
    };
    expect(body.code).toBe(ERROR_CODES.OK);
    expect(body.data.service).toBe(SERVICE);
    expect(body.data.echo).toEqual({ q: "hello" });
  });

  it("TC-DEMO-CAP-1 POST /v1/invoke summarize_clause 返回符合 output_schema 的 result", async () => {
    const response = await fetch(`${baseUrl}/v1/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        capability: "summarize_clause",
        input: { text: "本合同自签署之日起生效，有效期三年。" },
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { code: number; data: { result: string } };
    expect(body.code).toBe(ERROR_CODES.OK);
    expect(typeof body.data.result).toBe("string");
    expect(body.data.result.length).toBeGreaterThan(0);
  });

  it("TC-DEMO-CAP-2 POST /v1/invoke review_contract 返回符合 output_schema 的 issues", async () => {
    const response = await fetch(`${baseUrl}/v1/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        capability: "review_contract",
        input: { text: "本合同自签署之日起生效，有效期三年。" },
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      code: number;
      data: { issues: Array<Record<string, unknown>> };
    };
    expect(body.code).toBe(ERROR_CODES.OK);
    expect(Array.isArray(body.data.issues)).toBe(true);
    for (const issue of body.data.issues) {
      expect(typeof issue).toBe("object");
      expect(issue).not.toBeNull();
      expect(Array.isArray(issue)).toBe(false);
    }
  });

  it("TC-DEMO-PATH-4 POST /v1/invoke 空体等价于空对象", async () => {
    const response = await fetch(`${baseUrl}/v1/invoke`, { method: "POST" });
    const body = (await response.json()) as { data: { echo: unknown } };
    expect(body.data.echo).toEqual({});
  });

  it("TC-DEMO-PATH-5 POST /v1/invoke 非法 JSON 返回 400 + INVALID_JSON（智能体侧允许 200+非 0 code，但这里用 400）", async () => {
    const response = await fetch(`${baseUrl}/v1/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: number; data: null };
    expect(body.code).toBe(ERROR_CODES.INVALID_JSON);
    expect(body.data).toBeNull();
  });

  it("TC-DEMO-PATH-6 只实现 Manifest 声明的路径：/health 与 /invoke 不再提供", async () => {
    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(404);
    const invoke = await fetch(`${baseUrl}/invoke`, { method: "POST" });
    expect(invoke.status).toBe(404);
  });

  it("TC-DEMO-PATH-7 未知路径返回 404 + NOT_FOUND", async () => {
    const response = await fetch(`${baseUrl}/nope`);
    expect(response.status).toBe(404);
    const body = (await response.json()) as { code: number };
    expect(body.code).toBe(ERROR_CODES.NOT_FOUND);
  });

  it("TC-DEMO-PATH-8 envelope() 产出恒定 6 字段", () => {
    const result = envelope(0, "success", { a: 1 });
    expect(Object.keys(result).sort()).toEqual([
      "code",
      "data",
      "message",
      "request_id",
      "timestamp",
      "trace_id",
    ]);
  });
});
