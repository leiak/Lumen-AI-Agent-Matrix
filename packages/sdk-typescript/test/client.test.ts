import { AgentVisorClient, AgentVisorError } from "@agentvisor/sdk-typescript";

interface Captured {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(handler: (captured: Captured) => { status?: number; body: unknown }): {
  impl: typeof fetch;
  captured: Captured[];
} {
  const captured: Captured[] = [];
  const impl = (async (input: unknown, init?: RequestInit) => {
    const record: Captured = { url: String(input), init };
    captured.push(record);
    const { body } = handler(record);
    return {
      ok: true,
      status: 200,
      json: async () => body,
    } as Response;
  }) as unknown as typeof fetch;
  return { impl, captured };
}

const SUCCESS_BODY = {
  code: 0,
  message: "success",
  data: { answer: "hi" },
  trace_id: "tr_1",
  request_id: "req_1",
  timestamp: "2026-01-01T00:00:00.000Z",
};

describe("AgentVisorClient", () => {
  it("baseUrl 末尾的斜杠被去掉", async () => {
    const { impl, captured } = fakeFetch(() => ({ body: SUCCESS_BODY }));
    const client = new AgentVisorClient({ baseUrl: "https://api.example.com///", fetchImpl: impl });
    await client.invoke({ agent_id: "agt_1", input: {} });
    expect(captured[0]?.url).toBe(
      "https://api.example.com/v1/projects/{project_id}/agents/agt_1/invocations",
    );
  });

  it("成功时返回 data", async () => {
    const { impl } = fakeFetch(() => ({ body: SUCCESS_BODY }));
    const client = new AgentVisorClient({ baseUrl: "https://api.example.com", fetchImpl: impl });
    await expect(client.invoke({ agent_id: "agt_1", input: { q: 1 } })).resolves.toEqual({
      answer: "hi",
    });
  });

  it("带 token 时注入 Authorization 头", async () => {
    const { impl, captured } = fakeFetch(() => ({ body: SUCCESS_BODY }));
    const client = new AgentVisorClient({
      baseUrl: "https://api.example.com",
      token: "tok_1",
      fetchImpl: impl,
    });
    await client.invoke({ agent_id: "agt_1", input: {} });
    const headers = captured[0]?.init?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer tok_1");
  });

  it("无 token 时不注入 Authorization 头", async () => {
    const { impl, captured } = fakeFetch(() => ({ body: SUCCESS_BODY }));
    const client = new AgentVisorClient({ baseUrl: "https://api.example.com", fetchImpl: impl });
    await client.invoke({ agent_id: "agt_1", input: {} });
    const headers = captured[0]?.init?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBeUndefined();
  });

  it("带 idempotency_key 时注入 Idempotency-Key 头", async () => {
    const { impl, captured } = fakeFetch(() => ({ body: SUCCESS_BODY }));
    const client = new AgentVisorClient({ baseUrl: "https://api.example.com", fetchImpl: impl });
    await client.invoke({ agent_id: "agt_1", input: {}, idempotency_key: "idem_1" });
    const headers = captured[0]?.init?.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe("idem_1");
  });

  it("失败包络抛 AgentVisorError，并带上 code 与 details", async () => {
    const { impl } = fakeFetch(() => ({
      body: {
        code: 20013,
        message: "智能体不存在",
        data: null,
        trace_id: "tr_1",
        request_id: "req_1",
        timestamp: "2026-01-01T00:00:00.000Z",
        details: { agent_id: "agt_1" },
      },
    }));
    const client = new AgentVisorClient({ baseUrl: "https://api.example.com", fetchImpl: impl });
    await expect(client.invoke({ agent_id: "agt_1", input: {} })).rejects.toBeInstanceOf(
      AgentVisorError,
    );
    await client.invoke({ agent_id: "agt_1", input: {} }).catch((error: unknown) => {
      expect(error).toBeInstanceOf(AgentVisorError);
      const typed = error as AgentVisorError;
      expect(typed.code).toBe(20013);
      expect(typed.message).toBe("智能体不存在");
      expect(typed.details).toEqual({ agent_id: "agt_1" });
    });
  });

  it("请求体只带 input，幂等键走请求头", async () => {
    const { impl, captured } = fakeFetch(() => ({ body: SUCCESS_BODY }));
    const client = new AgentVisorClient({ baseUrl: "https://api.example.com", fetchImpl: impl });
    await client.invoke({ agent_id: "agt_1", input: { q: 1 }, idempotency_key: "idem_1" });
    const body = captured[0]?.init?.body as string;
    expect(JSON.parse(body)).toEqual({ input: { q: 1 } });
  });
});
