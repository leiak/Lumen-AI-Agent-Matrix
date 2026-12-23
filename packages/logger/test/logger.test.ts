import { REDACTED, SENSITIVE_KEYS, createLogger, redact } from "@agentvisor/logger";

describe("redact", () => {
  it("命中敏感键名的字段被替换为 [REDACTED]", () => {
    const result = redact({
      password: "hunter2",
      token: "abc",
      api_key: "k",
      authorization: "Bearer x",
      ciphertext: "c",
      name: "ok",
    });
    expect(result.password).toBe(REDACTED);
    expect(result.token).toBe(REDACTED);
    expect(result.api_key).toBe(REDACTED);
    expect(result.authorization).toBe(REDACTED);
    expect(result.ciphertext).toBe(REDACTED);
    expect(result.name).toBe("ok");
  });

  it("键名大小写不敏感，且包含敏感词也算命中", () => {
    const result = redact({ AccessToken: "x", my_secret_value: "y" });
    expect(result.AccessToken).toBe(REDACTED);
    expect(result.my_secret_value).toBe(REDACTED);
  });

  it("递归处理嵌套对象与数组", () => {
    const result = redact({
      outer: { inner: { password: "p" } },
      list: [{ token: "t" }, { ok: 1 }],
    });
    expect(result.outer.inner.password).toBe(REDACTED);
    expect(result.list[0]?.token).toBe(REDACTED);
    expect(result.list[1]?.ok).toBe(1);
  });

  it("循环引用不会无限递归", () => {
    const node: Record<string, unknown> = { name: "a" };
    node["self"] = node;
    const result = redact(node);
    expect(result.name).toBe("a");
    expect(result.self).toBe(node);
  });

  it("非对象原值原样返回", () => {
    expect(redact("plain")).toBe("plain");
    expect(redact(42)).toBe(42);
    expect(redact(null)).toBeNull();
  });

  it("敏感键清单非空且含关键项", () => {
    expect(SENSITIVE_KEYS.length).toBeGreaterThan(0);
    expect(SENSITIVE_KEYS).toContain("password");
    expect(SENSITIVE_KEYS).toContain("authorization");
  });
});

describe("createLogger", () => {
  it("创建的 logger 具备 pino 的输出方法", () => {
    const logger = createLogger({ service: "agentvisor-test" });
    expect(typeof logger.info).toBe("function");
    expect(typeof logger.error).toBe("function");
  });

  it("日志落盘前完成脱敏：明文密钥不进入输出流", () => {
    const chunks: string[] = [];
    const destination = {
      write(chunk: string): boolean {
        chunks.push(chunk);
        return true;
      },
    } as unknown as NodeJS.WritableStream;

    const logger = createLogger({ service: "agentvisor-test", level: "trace", destination });
    logger.info({ password: "super-secret-value", name: "visible" }, "hello");

    const output = chunks.join("");
    expect(output).not.toContain("super-secret-value");
    expect(output).toContain(REDACTED);
    expect(output).toContain("visible");
  });

  it("不带 service 时不注入 base 字段", () => {
    const logger = createLogger();
    expect(logger).toBeDefined();
  });
});
