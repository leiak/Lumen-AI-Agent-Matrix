import {
  baseEnvSchema,
  loadConfig,
  requireEnv,
  resolveDatabaseConnection,
  resolveDatabaseUrl,
  resolveLogRedactFields,
  resolveRedisUrl,
  resolveS3Config,
} from "@agentvisor/config";

describe("baseEnvSchema", () => {
  it("缺省值可解析（NODE_ENV=development / LOG_LEVEL=info / HTTP_PORT=8080）", () => {
    const parsed = baseEnvSchema.parse({});
    expect(parsed.NODE_ENV).toBe("development");
    expect(parsed.LOG_LEVEL).toBe("info");
    expect(parsed.HTTP_PORT).toBe(8080);
  });

  it("HTTP_PORT 支持字符串数字（z.coerce）", () => {
    expect(baseEnvSchema.parse({ HTTP_PORT: "9090" }).HTTP_PORT).toBe(9090);
  });

  it("HTTP_PORT 必须是正整数", () => {
    expect(baseEnvSchema.safeParse({ HTTP_PORT: "0" }).success).toBe(false);
    expect(baseEnvSchema.safeParse({ HTTP_PORT: "-1" }).success).toBe(false);
    expect(baseEnvSchema.safeParse({ HTTP_PORT: "abc" }).success).toBe(false);
  });

  it("NODE_ENV 只能取枚举内的值", () => {
    expect(baseEnvSchema.safeParse({ NODE_ENV: "production" }).success).toBe(true);
    expect(baseEnvSchema.safeParse({ NODE_ENV: "prod" }).success).toBe(false);
  });

  it("LOG_LEVEL 只能取枚举内的值", () => {
    expect(baseEnvSchema.safeParse({ LOG_LEVEL: "warn" }).success).toBe(true);
    expect(baseEnvSchema.safeParse({ LOG_LEVEL: "verbose" }).success).toBe(false);
  });

  it("可选变量允许为空，但不允许空字符串", () => {
    expect(baseEnvSchema.parse({ DATABASE_URL: undefined }).DATABASE_URL).toBeUndefined();
    expect(baseEnvSchema.safeParse({ DATABASE_URL: "" }).success).toBe(false);
  });
});

describe("loadConfig", () => {
  it("source 覆盖 process.env", () => {
    const result = loadConfig({ source: { NODE_ENV: "test", HTTP_PORT: "1234" } });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.env.NODE_ENV).toBe("test");
      expect(result.env.HTTP_PORT).toBe(1234);
    }
  });

  it("校验失败时默认抛异常", () => {
    expect(() => loadConfig({ source: { HTTP_PORT: "not-a-number" } })).toThrow(/配置校验失败/);
  });

  it("strict=false 时返回错误列表而不是抛异常", () => {
    const result = loadConfig({ source: { HTTP_PORT: "not-a-number" }, strict: false });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.length).toBeGreaterThan(0);
      expect(result.issues.join("\n")).toContain("HTTP_PORT");
    }
  });

  it("EVENT_BUS_URL 是通用名（ADR-0010 不绑定 broker）", () => {
    const result = loadConfig({ source: { EVENT_BUS_URL: "nats://bus:4222" } });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.env.EVENT_BUS_URL).toBe("nats://bus:4222");
  });
});

describe("KMS 与凭证前缀配置", () => {
  it("AUTH_OUTBOUND_KEY_PREFIX 默认是 sk_", () => {
    expect(baseEnvSchema.parse({}).AUTH_OUTBOUND_KEY_PREFIX).toBe("sk_");
  });

  it("AUTH_OUTBOUND_KEY_PREFIX 可以覆盖", () => {
    expect(
      baseEnvSchema.parse({ AUTH_OUTBOUND_KEY_PREFIX: "sk_live" }).AUTH_OUTBOUND_KEY_PREFIX,
    ).toBe("sk_live");
  });

  it("KMS_VAULT_AUTH_METHOD 只能是 approle / token", () => {
    expect(baseEnvSchema.parse({}).KMS_VAULT_AUTH_METHOD).toBe("approle");
    expect(baseEnvSchema.safeParse({ KMS_VAULT_AUTH_METHOD: "token" }).success).toBe(true);
    expect(baseEnvSchema.safeParse({ KMS_VAULT_AUTH_METHOD: "ldap" }).success).toBe(false);
  });

  it("Vault 的凭证类变量可以缺省（是否必填由 KMS 提供方在装配时判定）", () => {
    const env = baseEnvSchema.parse({});

    expect(env.KMS_VAULT_ADDR).toBeUndefined();
    expect(env.KMS_VAULT_ROLE_ID).toBeUndefined();
    expect(env.KMS_VAULT_SECRET_ID).toBeUndefined();
    expect(env.KMS_VAULT_TOKEN).toBeUndefined();
  });
});

describe("requireEnv", () => {
  it("存在时返回值", () => {
    expect(requireEnv("DATABASE_URL", { DATABASE_URL: "postgres://x" })).toBe("postgres://x");
  });

  it("缺失时抛出可读错误", () => {
    expect(() => requireEnv("DATABASE_URL", {})).toThrow(/缺少必填配置项 DATABASE_URL/);
  });

  it("空字符串视同缺失", () => {
    expect(() => requireEnv("DATABASE_URL", { DATABASE_URL: "" })).toThrow(/缺少必填配置项/);
  });
});

describe("resolveDatabaseUrl", () => {
  it("DATABASE_URL 优先于分项变量（config-env.md §2）", () => {
    const env = baseEnvSchema.parse({
      DATABASE_URL: "postgresql://u:p@explicit:5432/db",
      DATABASE_HOST: "ignored",
    });
    expect(resolveDatabaseUrl(env)).toBe("postgresql://u:p@explicit:5432/db");
  });

  it("没有 DATABASE_URL 时用分项变量拼装", () => {
    const env = baseEnvSchema.parse({
      DATABASE_HOST: "pg",
      DATABASE_PORT: "6432",
      DATABASE_NAME: "av",
      DATABASE_USER: "visor_app",
      DATABASE_PASSWORD: "s3cret",
    });
    expect(resolveDatabaseUrl(env)).toBe("postgresql://visor_app:s3cret@pg:6432/av");
  });

  it("缺 DATABASE_PASSWORD 时抛错（该变量是必填项）", () => {
    const env = baseEnvSchema.parse({});
    expect(() => resolveDatabaseUrl(env)).toThrow(/DATABASE_PASSWORD/);
  });

  it("口令里的特殊字符被转义", () => {
    const env = baseEnvSchema.parse({ DATABASE_PASSWORD: "p@ss/word" });
    expect(resolveDatabaseUrl(env)).toContain("p%40ss%2Fword");
  });
});

describe("resolveDatabaseConnection", () => {
  it("返回连接串与 SSL 模式", () => {
    const env = baseEnvSchema.parse({
      DATABASE_URL: "postgresql://u:p@h:5432/d",
      DATABASE_SSL: "require",
    });
    expect(resolveDatabaseConnection(env)).toEqual({
      url: "postgresql://u:p@h:5432/d",
      ssl: "require",
    });
  });

  it("SSL 默认是 disable", () => {
    const env = baseEnvSchema.parse({ DATABASE_URL: "postgresql://u:p@h:5432/d" });
    expect(resolveDatabaseConnection(env).ssl).toBe("disable");
  });

  it("非法 SSL 取值被拒", () => {
    expect(baseEnvSchema.safeParse({ DATABASE_SSL: "yes" }).success).toBe(false);
  });
});

describe("REDIS_ 配置（config-env.md §3）", () => {
  it("缺省值与文档一致", () => {
    const parsed = baseEnvSchema.parse({});
    expect(parsed.REDIS_HOST).toBe("redis");
    expect(parsed.REDIS_PORT).toBe(6379);
    expect(parsed.REDIS_DB).toBe(0);
    expect(parsed.REDIS_KEY_PREFIX).toBe("visor:");
    expect(parsed.REDIS_TLS).toBe(false);
    expect(parsed.REDIS_POOL_SIZE).toBe(20);
    expect(parsed.REDIS_CONNECT_TIMEOUT_MS).toBe(2000);
  });

  it("REDIS_URL 优先于分项变量", () => {
    const env = baseEnvSchema.parse({ REDIS_URL: "redis://cache:6379/3" });
    expect(resolveRedisUrl(env)).toBe("redis://cache:6379/3");
  });

  it("没有 REDIS_URL 时用分项变量拼装", () => {
    const env = baseEnvSchema.parse({
      REDIS_HOST: "cache",
      REDIS_PORT: "6380",
      REDIS_DB: "2",
      REDIS_PASSWORD: "s3cret",
    });
    expect(resolveRedisUrl(env)).toBe("redis://:s3cret@cache:6380/2");
  });

  it("没有口令时不带认证段", () => {
    const env = baseEnvSchema.parse({ REDIS_HOST: "cache" });
    expect(resolveRedisUrl(env)).toBe("redis://cache:6379/0");
  });

  it("REDIS_TLS 打开时用 rediss://", () => {
    const env = baseEnvSchema.parse({ REDIS_TLS: "true" });
    expect(resolveRedisUrl(env)).toMatch(/^rediss:\/\//);
  });
});

describe("RATE_LIMIT_ 配置（config-env.md §10）", () => {
  it("缺省值与 rate-quota.md §2 的维度默认值一致", () => {
    const parsed = baseEnvSchema.parse({});
    expect(parsed.RATE_LIMIT_ENABLED).toBe(true);
    expect(parsed.RATE_LIMIT_WINDOW_SEC).toBe(60);
    expect(parsed.RATE_LIMIT_PROJECT_QPS).toBe(100);
    expect(parsed.RATE_LIMIT_AGENT_QPS).toBe(10);
    expect(parsed.RATE_LIMIT_STREAM_CONNECTIONS_PER_PROJECT).toBe(50);
    expect(parsed.RATE_LIMIT_ASYNC_TASKS_PER_PROJECT).toBe(1000);
    expect(parsed.RATE_LIMIT_REGISTER_PER_MIN_PER_PROJECT).toBe(10);
    expect(parsed.RATE_LIMIT_REDIS_KEY_PREFIX).toBe("visor:rl:");
    expect(parsed.RATE_LIMIT_TRUSTED_PROXY_HOPS).toBe(1);
  });

  it("RATE_LIMIT_ENABLED 支持字符串布尔值（'false' 不是 true）", () => {
    expect(baseEnvSchema.parse({ RATE_LIMIT_ENABLED: "false" }).RATE_LIMIT_ENABLED).toBe(false);
    expect(baseEnvSchema.parse({ RATE_LIMIT_ENABLED: "0" }).RATE_LIMIT_ENABLED).toBe(false);
    expect(baseEnvSchema.parse({ RATE_LIMIT_ENABLED: "true" }).RATE_LIMIT_ENABLED).toBe(true);
  });

  it("限额必须为正整数", () => {
    expect(baseEnvSchema.safeParse({ RATE_LIMIT_PROJECT_QPS: "0" }).success).toBe(false);
    expect(baseEnvSchema.safeParse({ RATE_LIMIT_AGENT_QPS: "-1" }).success).toBe(false);
  });
});

describe("任务相关配置（config-env.md §1）", () => {
  it("PLATFORM_TASK_MAX_HOURS 默认 24（C-56 的 24 小时上限）", () => {
    expect(baseEnvSchema.parse({}).PLATFORM_TASK_MAX_HOURS).toBe(24);
  });

  it("PLATFORM_RESULT_INLINE_MAX_BYTES 默认 262144（256KB，C-56 的外置阈值）", () => {
    expect(baseEnvSchema.parse({}).PLATFORM_RESULT_INLINE_MAX_BYTES).toBe(262_144);
  });

  it("PLATFORM_TASK_POLLER_ENABLED 默认 true（本地由 api 进程轮询执行）", () => {
    expect(baseEnvSchema.parse({}).PLATFORM_TASK_POLLER_ENABLED).toBe(true);
  });

  it("PLATFORM_TASK_POLLER_ENABLED 支持字符串布尔值（'false' 不是 true）", () => {
    expect(
      baseEnvSchema.parse({ PLATFORM_TASK_POLLER_ENABLED: "false" }).PLATFORM_TASK_POLLER_ENABLED,
    ).toBe(false);
    expect(
      baseEnvSchema.parse({ PLATFORM_TASK_POLLER_ENABLED: "0" }).PLATFORM_TASK_POLLER_ENABLED,
    ).toBe(false);
  });

  it("小时数与字节数必须是正整数", () => {
    expect(baseEnvSchema.safeParse({ PLATFORM_TASK_MAX_HOURS: "0" }).success).toBe(false);
    expect(baseEnvSchema.safeParse({ PLATFORM_RESULT_INLINE_MAX_BYTES: "-1" }).success).toBe(false);
  });

  it("PLATFORM_TASK_POLL_BATCH_SIZE 默认 50（轮询器每租户每轮的批量）", () => {
    expect(baseEnvSchema.parse({}).PLATFORM_TASK_POLL_BATCH_SIZE).toBe(50);
  });

  it("PLATFORM_TASK_POLL_BATCH_SIZE 必须是正整数", () => {
    expect(baseEnvSchema.safeParse({ PLATFORM_TASK_POLL_BATCH_SIZE: "0" }).success).toBe(false);
    expect(baseEnvSchema.safeParse({ PLATFORM_TASK_POLL_BATCH_SIZE: "-5" }).success).toBe(false);
    expect(
      baseEnvSchema.parse({ PLATFORM_TASK_POLL_BATCH_SIZE: "10" }).PLATFORM_TASK_POLL_BATCH_SIZE,
    ).toBe(10);
  });

  it("PLATFORM_TASK_POLL_INTERVAL_SEC 默认 1（worker-task 的轮询节奏）", () => {
    expect(baseEnvSchema.parse({}).PLATFORM_TASK_POLL_INTERVAL_SEC).toBe(1);
  });

  it("PLATFORM_TASK_POLL_INTERVAL_SEC 必须是正整数", () => {
    expect(baseEnvSchema.safeParse({ PLATFORM_TASK_POLL_INTERVAL_SEC: "0" }).success).toBe(false);
    expect(baseEnvSchema.safeParse({ PLATFORM_TASK_POLL_INTERVAL_SEC: "-5" }).success).toBe(false);
    expect(
      baseEnvSchema.parse({ PLATFORM_TASK_POLL_INTERVAL_SEC: "10" })
        .PLATFORM_TASK_POLL_INTERVAL_SEC,
    ).toBe(10);
  });
});

describe("S3_ 配置（config-env.md §7）", () => {
  it("缺省值与文档一致", () => {
    const parsed = baseEnvSchema.parse({});
    expect(parsed.S3_ENDPOINT).toBe("http://minio:9000");
    expect(parsed.S3_REGION).toBe("us-east-1");
    expect(parsed.S3_BUCKET).toBe("agentvisor-results");
    expect(parsed.S3_FORCE_PATH_STYLE).toBe(true);
    expect(parsed.S3_TLS_VERIFY).toBe(true);
    expect(parsed.S3_PRESIGN_TTL_SEC).toBe(900);
    expect(parsed.S3_UPLOAD_TIMEOUT_MS).toBe(30_000);
  });

  it("访问密钥缺省为 undefined（是否必填由装配时的 fail fast 判定）", () => {
    const parsed = baseEnvSchema.parse({});
    expect(parsed.S3_ACCESS_KEY_ID).toBeUndefined();
    expect(parsed.S3_SECRET_ACCESS_KEY).toBeUndefined();
  });

  it("resolveS3Config 组装出完整配置", () => {
    const env = baseEnvSchema.parse({
      S3_ENDPOINT: "http://minio:9000",
      S3_BUCKET: "agentvisor-results",
      S3_ACCESS_KEY_ID: "agentvisor",
      S3_SECRET_ACCESS_KEY: "agentvisor-local",
    });

    const s3 = resolveS3Config(env);
    expect(s3.endpoint).toBe("http://minio:9000");
    expect(s3.region).toBe("us-east-1");
    expect(s3.bucket).toBe("agentvisor-results");
    expect(s3.accessKeyId).toBe("agentvisor");
    expect(s3.secretAccessKey).toBe("agentvisor-local");
    expect(s3.forcePathStyle).toBe(true);
    expect(s3.tlsVerify).toBe(true);
    expect(s3.uploadTimeoutMs).toBe(30_000);
  });

  it("缺访问密钥时 resolveS3Config 抛错（fail fast，CF-02）", () => {
    const env = baseEnvSchema.parse({ S3_ENDPOINT: "http://minio:9000" });
    expect(() => resolveS3Config(env)).toThrow(/S3_ACCESS_KEY_ID/);
  });

  it("空桶名在 schema 层就被拒（不会带着空桶名去连对象存储）", () => {
    const parsed = baseEnvSchema.safeParse({
      S3_ENDPOINT: "http://minio:9000",
      S3_ACCESS_KEY_ID: "agentvisor",
      S3_SECRET_ACCESS_KEY: "secret",
      S3_BUCKET: "",
    });
    expect(parsed.success).toBe(false);
  });
});

describe("日志查询后端配置（LOKI_*）", () => {
  it("缺省值指向本地 Loki，限幅值有平台默认", () => {
    const env = baseEnvSchema.parse({});
    expect(env.LOKI_URL).toBe("http://loki:3100");
    expect(env.LOKI_TENANT_ID).toBe("agentvisor");
    expect(env.LOKI_QUERY_TIMEOUT_MS).toBe(5000);
    expect(env.LOKI_QUERY_MAX_LIMIT).toBe(1000);
    expect(env.LOKI_QUERY_MAX_RANGE_SEC).toBe(86400);
  });

  it("支持字符串数字（z.coerce）", () => {
    const env = baseEnvSchema.parse({
      LOKI_QUERY_TIMEOUT_MS: "1500",
      LOKI_QUERY_MAX_LIMIT: "200",
    });
    expect(env.LOKI_QUERY_TIMEOUT_MS).toBe(1500);
    expect(env.LOKI_QUERY_MAX_LIMIT).toBe(200);
  });

  it("超时与上限必须是正整数（0 / 负数 / 非数字一律拒）", () => {
    expect(baseEnvSchema.safeParse({ LOKI_QUERY_TIMEOUT_MS: "0" }).success).toBe(false);
    expect(baseEnvSchema.safeParse({ LOKI_QUERY_TIMEOUT_MS: "-1" }).success).toBe(false);
    expect(baseEnvSchema.safeParse({ LOKI_QUERY_TIMEOUT_MS: "abc" }).success).toBe(false);
    expect(baseEnvSchema.safeParse({ LOKI_QUERY_MAX_LIMIT: "0" }).success).toBe(false);
    expect(baseEnvSchema.safeParse({ LOKI_QUERY_MAX_RANGE_SEC: "-5" }).success).toBe(false);
  });

  it("loadConfig 从环境里读 LOKI_*", () => {
    const result = loadConfig({
      source: { LOKI_URL: "http://loki.internal:3100", LOKI_TENANT_ID: "tenant-a" },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.env.LOKI_URL).toBe("http://loki.internal:3100");
      expect(result.env.LOKI_TENANT_ID).toBe("tenant-a");
    }
  });
});

describe("脱敏名单配置（LOG_REDACT_FIELDS）", () => {
  it("缺省名单与脱敏字典 §3.2 的默认值逐字一致", () => {
    const env = baseEnvSchema.parse({});
    expect(resolveLogRedactFields(env)).toEqual([
      "password",
      "secret",
      "token",
      "authorization",
      "x-agent-key",
      "cookie",
    ]);
  });

  it("按逗号切分并去掉空白项", () => {
    const env = baseEnvSchema.parse({ LOG_REDACT_FIELDS: " password , secret ,, token " });
    expect(resolveLogRedactFields(env)).toEqual(["password", "secret", "token"]);
  });

  it("名单只增不减：显式配置的名单可扩展默认名单", () => {
    const env = baseEnvSchema.parse({
      LOG_REDACT_FIELDS: "password,secret,token,authorization,x-agent-key,cookie,api_key",
    });
    expect(resolveLogRedactFields(env)).toContain("api_key");
    expect(resolveLogRedactFields(env)).toHaveLength(7);
  });

  it("空串在 schema 层就被拒（不会带着空名单上线）", () => {
    expect(baseEnvSchema.safeParse({ LOG_REDACT_FIELDS: "" }).success).toBe(false);
  });
});
