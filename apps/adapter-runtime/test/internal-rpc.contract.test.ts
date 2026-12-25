import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { ERROR_CODES } from "@agentvisor/protocol";

import { AppModule } from "../src/app.module";
import { createJsonBodyParser, createUrlencodedBodyParser } from "../src/interface/body-parser";

/**
 * 内部 RPC 的**契约测试**（HTTP 层）。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-runtime.md` §2（端点）、§3（请求体）、§4（响应）、
 *     §5（认证）、§6（错误口径）、§6.1（流没能建立 vs 流内失败）、§8（健康与就绪）；
 *   - C-18（包络恒定 6 字段）、C-12 / ADR-0008（`code → HTTP` 是函数）；
 *   - ES-61（凭证明文不进响应体 / 日志 / `details`）。
 *
 * 用例编号：TC-ADAPTER-RPC-1 ~ TC-ADAPTER-RPC-11。
 *
 * ## 为什么这一层用**真实 HTTP**而不是直接调控制器
 *
 * 契约里有好几条断言是**只有经过框架才成立**的：
 *   - 失败必有**非 2xx**（Nest 的 `@Res` / 过滤器行为）；
 *   - 请求体不是合法 JSON → `10002`（body-parser 抛的 `SyntaxError`）；
 *   - SSE 的响应头与帧格式（`text/event-stream` + `event:` / `data:`）。
 * 直接调控制器只能测到"函数返回了什么"，测不到"HTTP 上看到了什么"。
 *
 * ## 为什么起一个**本地假上游**
 *
 * 宿主是协议转换器：它的正确性完全由"上游返回了什么"决定。
 * 用真网络打 `upstream.example.com` 会引入 DNS、代理与网络抖动——
 * 那些都不是被测逻辑，却会让门禁偶发变红。本地假上游让每个用例精确控制上游。
 */

/** 内部令牌。 */
const TOKEN = "test-internal-token";

/** 假上游的地址（`beforeAll` 里填）。 */
let upstreamUrl = "";

/** 假上游收到的请求（用于断言链路透传与凭证注入）。 */
interface Received {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

const received: Received[] = [];

/** 起一个本地假上游：`POST /review` 返回成功包络；`POST /review/stream` 返回 NDJSON。 */
function startUpstream(): Promise<Server> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      received.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if ((req.url ?? "").includes("/stream")) {
        res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        res.write(`${JSON.stringify({ content: "审阅结果：条款 3 与条款 7 存在冲突。" })}\n`);
        res.write(`${JSON.stringify({ content: "建议修订条款 3。" })}\n`);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { summary: "审阅通过" } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      upstreamUrl = `http://127.0.0.1:${address.port}`;
      resolve(server);
    });
  });
}

/** 一份**合法**的请求体。 */
function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    adapter: "legacy-rest",
    version: "1.0.0",
    capability: "review_contract",
    input: { document_id: "doc_1" },
    options: { stream: false, async: false, timeout_ms: 30_000 },
    runtime: {
      protocol: "http",
      base_url: upstreamUrl,
      invoke_path: "/invoke",
      health_path: "/healthz",
      streaming: true,
      async_task: false,
      timeout_ms: 30_000,
    },
    adapter_config: {
      routes: [
        { capability: "review_contract", path: "/review" },
        { capability: "review_contract_stream", path: "/review/stream" },
      ],
    },
    trace: {
      trace_id: "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
      request_id: "req_01HZY3K9MNPQRSTVWXYZ01234AB",
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    },
    scope: {
      tenant_id: "tnt_01HZY3K9MNPQRSTVWXYZ01234AB",
      project_id: "prj_01HZY3K9MNPQRSTVWXYZ01234AB",
      environment: "dev",
      agent_name: "demo-agent",
      agent_version: "1.0.0",
    },
    ...overrides,
  };
}

/** 起一个宿主应用（并按需关掉能力开关）。 */
async function startHost(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  // `bodyParser: false`：与 `main.ts` 保持一致——请求体解析器由我们自己挂，
  // 上限来自配置（`PLATFORM_MAX_PAYLOAD_BYTES`），而不是框架硬编码的 100KB。
  const instance = moduleRef.createNestApplication({ bodyParser: false });
  const limit = 1_048_576;
  instance.use(createJsonBodyParser(limit));
  instance.use(createUrlencodedBodyParser(limit));
  await instance.init();
  return instance;
}

describe("内部 RPC 契约", () => {
  let upstream: Server;
  let app: INestApplication;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.AUTH_INTERNAL_TOKEN = TOKEN;
    upstream = await startUpstream();
    app = await startHost();
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve) => {
      upstream.close(() => {
        resolve();
      });
    });
  });

  it("TC-ADAPTER-RPC-1：令牌缺失 / 不匹配 → 401 + 40002", async () => {
    const missing = await request(app.getHttpServer())
      .post("/internal/adapter-runtime/v1/invoke")
      .send(validBody());
    expect(missing.status).toBe(401);
    expect(missing.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    expect(missing.body.data).toBeNull();

    const wrong = await request(app.getHttpServer())
      .post("/internal/adapter-runtime/v1/invoke")
      .set("Authorization", "Bearer wrong-token")
      .send(validBody());
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
  });

  it("TC-ADAPTER-RPC-2：Profile 未注册 → 20015（非 2xx）", async () => {
    const response = await request(app.getHttpServer())
      .post("/internal/adapter-runtime/v1/invoke")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send(validBody({ adapter: "not-registered" }));
    expect(response.status).toBe(400);
    expect(response.body.code).toBe(ERROR_CODES.CONTRACT_MODE_UNSUPPORTED);
  });

  it("TC-ADAPTER-RPC-3：同步端点成功 → 200 + 恒定 6 字段包络", async () => {
    const response = await request(app.getHttpServer())
      .post("/internal/adapter-runtime/v1/invoke")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send(validBody());
    expect(response.status).toBe(200);
    expect(response.body.code).toBe(ERROR_CODES.OK);
    expect(response.body.data).toEqual({ summary: "审阅通过" });
    expect(Object.keys(response.body).sort()).toEqual([
      "code",
      "data",
      "message",
      "request_id",
      "timestamp",
      "trace_id",
    ]);
  });

  it("TC-ADAPTER-RPC-4：失败必有非 2xx + `data` 恒为 null", async () => {
    const response = await request(app.getHttpServer())
      .post("/internal/adapter-runtime/v1/invoke")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ adapter: "legacy-rest" });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    expect(response.body.data).toBeNull();
    expect(Object.keys(response.body).sort()).toEqual([
      "code",
      "data",
      "details",
      "message",
      "request_id",
      "timestamp",
      "trace_id",
    ]);
  });

  it("TC-ADAPTER-RPC-5：请求体不是合法 JSON → 400 + 10002", async () => {
    const response = await request(app.getHttpServer())
      .post("/internal/adapter-runtime/v1/invoke")
      .set("Authorization", `Bearer ${TOKEN}`)
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(response.status).toBe(400);
    expect(response.body.code).toBe(ERROR_CODES.INVALID_JSON);
  });

  it("TC-ADAPTER-RPC-6：流式端点 → SSE，事件序列 start → delta* → end，seq 从 1 递增", async () => {
    const response = await request(app.getHttpServer())
      .post("/internal/adapter-runtime/v1/invoke/stream")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send(
        validBody({
          capability: "review_contract_stream",
          options: { stream: true, async: false, timeout_ms: 30_000 },
        }),
      );
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/event-stream");

    const frames = response.text
      .split("\n\n")
      .map((frame) => frame.trim())
      .filter((frame) => frame.length > 0);
    const events = frames.map((frame) => {
      const eventLine = frame.split("\n").find((line) => line.startsWith("event: "));
      const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
      return {
        event: eventLine?.slice("event: ".length),
        data: JSON.parse(dataLine?.slice("data: ".length) ?? "{}") as Record<string, unknown>,
      };
    });

    expect(events.map((item) => item.event)).toEqual(["start", "delta", "delta", "end"]);
    expect(events[1]?.data["seq"]).toBe(1);
    expect(events[2]?.data["seq"]).toBe(2);
  });

  it("TC-ADAPTER-RPC-7：流没能建立 → 非 2xx + 包络（options.stream 必须为 true）", async () => {
    const response = await request(app.getHttpServer())
      .post("/internal/adapter-runtime/v1/invoke/stream")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send(validBody());
    expect(response.status).toBe(400);
    expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    expect(response.body.details?.["reason"]).toBe("stream_required");
  });

  it("TC-ADAPTER-RPC-8：/healthz 200；/readyz 在能力开关开启时 200", async () => {
    const live = await request(app.getHttpServer()).get("/healthz");
    expect(live.status).toBe(200);
    expect(live.body.code).toBe(ERROR_CODES.OK);
    expect(live.body.data).toEqual({ status: "ok", service: "agentvisor-adapter-runtime" });

    const ready = await request(app.getHttpServer()).get("/readyz");
    expect(ready.status).toBe(200);
    expect(ready.body.data.status).toBe("ok");
  });

  it("TC-ADAPTER-RPC-9：凭证明文**不进**响应体与 details（ES-61）", async () => {
    const response = await request(app.getHttpServer())
      .post("/internal/adapter-runtime/v1/invoke")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send(
        validBody({
          credential: { type: "api_key", header: "X-Api-Key", value: "sk-super-secret" },
        }),
      );
    // 上游收到了凭证（宿主负责注入），但响应体里**不得**出现明文。
    expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toContain("sk-super-secret");
    // 取**最后一次**调用：`received` 是模块级的，前面几个用例也打过上游。
    const upstreamCalls = received.filter((item) => item.url === "/review");
    const upstreamCall = upstreamCalls[upstreamCalls.length - 1];
    expect(upstreamCall?.headers["x-api-key"]).toBe("sk-super-secret");
  });
});

describe("能力开关关闭时的宿主形态", () => {
  let app: INestApplication;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.AUTH_INTERNAL_TOKEN = TOKEN;
    process.env.PLATFORM_FEATURES_ADAPTER = "false";
    app = await startHost();
  });

  afterAll(async () => {
    await app.close();
    delete process.env.PLATFORM_FEATURES_ADAPTER;
  });

  it("TC-ADAPTER-RPC-10：能力开关关闭 → 调用一律 20015（ADR-0019 §四）", async () => {
    const response = await request(app.getHttpServer())
      .post("/internal/adapter-runtime/v1/invoke")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send(validBody());
    expect(response.status).toBe(400);
    expect(response.body.code).toBe(ERROR_CODES.CONTRACT_MODE_UNSUPPORTED);
  });

  it("TC-ADAPTER-RPC-11：能力开关关闭 → /healthz 仍然 200，/readyz 503（契约 §8）", async () => {
    const live = await request(app.getHttpServer()).get("/healthz");
    expect(live.status).toBe(200);

    const ready = await request(app.getHttpServer()).get("/readyz");
    expect(ready.status).toBe(503);
    expect(ready.body.code).toBe(ERROR_CODES.DEPENDENCY_UNAVAILABLE);
  });
});
