/**
 * `@agentvisor/config` —— 配置加载与**必填校验**。
 *
 * 唯一真源是 `docs/operations/config-env.md`；本包只负责"怎么读、怎么校验"，
 * 不另立变量名（工程规范 ES-05）。
 *
 * 硬约束：业务代码**禁止**直读 `process.env`（ESLint `no-restricted-syntax` 已拦），
 * 一切读取都必须经过本包。
 */

import { z } from "zod";

/** 必填：服务端口。 */
const PORT = z.coerce.number().int().positive();

/** 数据库连接串（`DATABASE_URL` 或由分项变量拼装）。 */
export const DATABASE_SSL_VALUES = ["disable", "require", "verify-full"] as const;

/**
 * 布尔型环境变量。
 *
 * **不能用** `z.coerce.boolean()`：它对任意非空字符串都返回 `true`，
 * 于是 `AUTH_JWKS_REFRESH_FAILOPEN=false` 会被解析成 `true`——
 * 这类"默认值是安全值"的开关被反转是最难发现的一类配置事故。
 */
const BOOLEAN_ENV = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .optional()
  .transform((value) => value === true || value === "true" || value === "1");

/**
 * 基础环境配置。
 *
 * 说明：`EVENT_BUS_URL` 是**通用名**（ADR-0010 有意不绑定具体 MQ），
 * 换 broker 只改取值，不改变量名。
 */
export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  HTTP_PORT: PORT.default(8080),

  // ---- 平台通用（config-env.md §1）----
  /** 主动健康探测的超时上限（毫秒；health-heartbeat §5 的探测超时默认 3 秒）。 */
  PLATFORM_HEALTH_PROBE_TIMEOUT_MS: z.coerce.number().int().positive().default(3000),
  /** 请求体上限（字节）；超限返回 `10007`。 */
  PLATFORM_MAX_PAYLOAD_BYTES: z.coerce.number().int().positive().default(1048576),
  /** 异步任务最长执行时限（小时）；超过置 `timeout` 并返回 `30009`（C-56）。 */
  PLATFORM_TASK_MAX_HOURS: z.coerce.number().int().positive().default(24),
  /** 任务结果内联上限（字节）；超过落对象存储并写 `{"__ref":"s3://..."}`（C-56）。 */
  PLATFORM_RESULT_INLINE_MAX_BYTES: z.coerce.number().int().positive().default(262144),
  /**
   * 是否在 **api 进程内**轮询执行异步任务。
   *
   * 本地为 `true`（任务服务与 api 同进程）；生产由 `worker-task` 承担时，
   * api 侧置 `false`，否则长任务会把 api 的资源吃掉（部署拓扑 §1）。
   */
  PLATFORM_TASK_POLLER_ENABLED: BOOLEAN_ENV.default(true),
  /** 轮询器每轮**每个租户**最多取多少条 `pending` 任务。 */
  PLATFORM_TASK_POLL_BATCH_SIZE: z.coerce.number().int().positive().default(50),
  /**
   * 异步任务轮询周期（秒）。
   *
   * api 进程内轮询用的是**硬编码**的 1 秒（本地形态，任务量小）；
   * 生产由 `worker-task` 独立 Deployment 承担时，这个进程**没有别的旋钮**——
   * 周期直接决定"受理 → 执行"的延迟与数据库的轮询压力。
   */
  PLATFORM_TASK_POLL_INTERVAL_SEC: z.coerce.number().int().positive().default(1),
  /**
   * 保留期清理**每批**最多删除多少行。
   *
   * 一批一个事务（`docs/security/data-retention-and-masking.md` §4.1「事务」行）：
   * 批量太大会长事务撑爆 WAL 并锁住整张表，太小则往返次数过多。
   * 默认 10000，与文档 §4.3 的骨架一致。
   */
  PLATFORM_RETENTION_BATCH_SIZE: z.coerce.number().int().positive().default(10000),

  /**
   * 是否启用 `contract_mode=adapted`（ADR-0007 / ADR-0019）。
   *
   * 关闭后适配能力**整体**不可用：口径统一为 `20015 CONTRACT_MODE_UNSUPPORTED`，
   * 而不是"每条部署各报各的"（ADR-0019 §四）。
   */
  PLATFORM_FEATURES_ADAPTER: BOOLEAN_ENV.default(true),
  /**
   * 适配器宿主（`apps/adapter-runtime`）的**内部**地址。
   *
   * 平台侧（`apps/api` / `apps/worker-task`）用它把 adapted 调用转成内部 RPC。
   * 它是平台**内部**入口，租户永远看不到它（同 `PROMETHEUS_QUERY_URL` 的性质）。
   */
  PLATFORM_ADAPTER_RUNTIME_URL: z.string().min(1).default("http://adapter-runtime:8080"),

  // ---- 数据库（config-env.md §2）----
  /** 完整连接串；**优先于**分项变量。 */
  DATABASE_URL: z.string().min(1).optional(),
  DATABASE_HOST: z.string().min(1).default("postgres"),
  DATABASE_PORT: PORT.default(5432),
  DATABASE_NAME: z.string().min(1).default("agentvisor"),
  DATABASE_USER: z.string().min(1).default("visor_app"),
  DATABASE_PASSWORD: z.string().min(1).optional(),
  DATABASE_SSL: z.enum(DATABASE_SSL_VALUES).default("disable"),
  DATABASE_POOL_MIN: z.coerce.number().int().positive().default(2),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(20),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  DATABASE_LOCK_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  DATABASE_MIGRATION_LOCK_TIMEOUT_MS: z.coerce.number().int().positive().default(60000),
  DATABASE_MIGRATION_ADVISORY_LOCK_KEY: z.coerce.number().int().default(771122),

  // ---- 事件总线 / 可观测（config-env.md §13 / §5）----
  EVENT_BUS_URL: z.string().min(1).optional(),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().min(1).optional(),

  // ---- 指标查询后端（config-env.md §6）----
  /**
   * `metric_query` 的查询后端地址。
   *
   * **不是**对外暴露的地址——它是平台**内部**访问 Prometheus 的入口，
   * 租户永远看不到它（CF-09 / O-23）。
   */
  PROMETHEUS_QUERY_URL: z.string().min(1).default("http://prometheus:9090"),
  /** 指标查询超时（毫秒）。超时按"依赖不可用"处理（50002），不降级成空结果。 */
  PROMETHEUS_QUERY_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  /** 单次查询的最大时间跨度（秒）。超出的请求在**用例层**就被拒（10001）。 */
  PROMETHEUS_QUERY_MAX_RANGE_SEC: z.coerce.number().int().positive().default(86400),

  // ---- 日志查询后端（config-env.md §6）----
  /**
   * `getAgentLogs` 的查询后端地址（Loki）。
   *
   * 与 `PROMETHEUS_QUERY_URL` 同性质：**平台内部**入口，租户永远看不到它
   * （CF-09 / O-23 的日志侧对应项）。
   */
  LOKI_URL: z.string().min(1).default("http://loki:3100"),
  /**
   * Loki 的租户标识（`X-Scope-OrgID` 头）。
   *
   * 本地为**单租户**形态（`auth_enabled: false`），这个值主要用于把
   * "多租户 Loki 形态"的部署差异收敛到配置里，而不是散落在代码里。
   */
  LOKI_TENANT_ID: z.string().min(1).default("agentvisor"),
  /** 日志查询超时（毫秒）。超时按"依赖不可用"处理（50002），不降级成空结果。 */
  LOKI_QUERY_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  /**
   * 单次查询从后端取回的**最大条数**。
   *
   * Loki 的 `limit` 是**全局**的（跨所有 stream 合计），不是每条 stream 各取
   * N 条——所以这个值同时也是"翻页能翻多深"的上限：offset 分页靠
   * `limit = page × page_size` 模拟，翻太深会被这个上限截断。
   */
  LOKI_QUERY_MAX_LIMIT: z.coerce.number().int().positive().default(1000),
  /** 单次查询的最大时间跨度（秒）。超出的请求在**用例层**就被拒（10001）。 */
  LOKI_QUERY_MAX_RANGE_SEC: z.coerce.number().int().positive().default(86400),

  // ---- 告警引擎（config-env.md §12 / ADR-0018）----
  /**
   * 告警评估周期（秒）。
   *
   * 默认 60 秒，与告警规则 §6 的评估周期一致。它决定去抖窗口的**墙钟长度**：
   * N=2 意味着"连续两个周期满足条件"，周期翻倍则触发延迟也翻倍。
   *
   * 只被 `worker-alert` 读取——评估循环**不在** API 进程里（告警规则 R-43）。
   */
  ALERT_EVALUATION_INTERVAL_SEC: z.coerce.number().int().positive().default(60),
  /**
   * 单条规则内**并发**指标查询的上限。
   *
   * 一条规则的目标可能很多（项目级规则覆盖全项目智能体），
   * 目标数超过 `ALERT_ALTERNATION_MAX_ENTRIES` 时会**分批**，
   * 批与批之间也并发——这个值就是那个并发的天花板。
   */
  ALERT_QUERY_MAX_CONCURRENCY: z.coerce.number().int().positive().default(8),
  /**
   * 单次指标查询超时（毫秒）。
   *
   * 超时按**查询失败**处理（整轮该规则跳过，**不产生任何状态变更**），
   * **绝不**降级成"条件不满足"——那会让 M=3 的恢复去抖在一次抖动后
   * 把全平台的 `firing` 实例误判成 `resolved`（ADR-0018 决策 12）。
   */
  ALERT_QUERY_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  /**
   * 单个 `$agent_id` alternation 的**条目上限**。
   *
   * 超限时**分批查询**，**不得**截断——截断会让部分目标静默失去告警覆盖
   * （告警规则 R-47）。与 `ALERT_ALTERNATION_MAX_ENTRIES_DEFAULT` 保持一致。
   */
  ALERT_ALTERNATION_MAX_ENTRIES: z.coerce.number().int().positive().default(50),
  /**
   * `webhook` 通知渠道的投递地址。
   *
   * 未设置时该渠道**恒投递失败**（失败原因如实写进 `alerts.notify_state`），
   * 但**不影响**告警实例的状态流转（告警规则 R-34）。
   *
   * 含凭据时按**敏感变量**处理（config-env.md 规则 CF-21）。
   */
  ALERT_WEBHOOK_URL: z.string().min(1).optional(),

  // ---- 脱敏（config-env.md §14 / 脱敏字典 §3.2）----
  /**
   * 平台级默认脱敏字段名单（逗号分隔）。
   *
   * 名单**只增不减**（DM-10）：新增可能承载密钥的字段必须先加进这里再上线。
   * 缺省值与脱敏字典 §3.2 的默认值逐字一致。
   */
  LOG_REDACT_FIELDS: z
    .string()
    .min(1)
    .default("password,secret,token,authorization,x-agent-key,cookie"),

  // ---- Redis（config-env.md §3）----
  /** 完整连接串；**优先于**分项变量。 */
  REDIS_URL: z.string().min(1).optional(),
  REDIS_HOST: z.string().min(1).default("redis"),
  REDIS_PORT: PORT.default(6379),
  /** 口令。来源：密钥服务（config-env.md §14）。 */
  REDIS_PASSWORD: z.string().min(1).optional(),
  REDIS_DB: z.coerce.number().int().nonnegative().default(0),
  /** 键前缀；与其他环境共用实例时用于隔离。 */
  REDIS_KEY_PREFIX: z.string().min(1).default("visor:"),
  REDIS_TLS: BOOLEAN_ENV.default(false),
  REDIS_POOL_SIZE: z.coerce.number().int().positive().default(20),
  REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),

  // ---- 对象存储（config-env.md §7）----
  /** 对象存储端点（本地是 MinIO）。 */
  S3_ENDPOINT: z.string().min(1).default("http://minio:9000"),
  S3_REGION: z.string().min(1).default("us-east-1"),
  /** 大结果桶。 */
  S3_BUCKET: z.string().min(1).default("agentvisor-results"),
  /** 访问密钥 ID。来源：密钥服务（config-env.md §14）。 */
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  /** 访问密钥。来源：密钥服务（config-env.md §14）。 */
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  /** 使用路径风格寻址（MinIO 兼容）。 */
  S3_FORCE_PATH_STYLE: BOOLEAN_ENV.default(true),
  /** 校验服务端证书。 */
  S3_TLS_VERIFY: BOOLEAN_ENV.default(true),
  /** 预签名 URL 有效期（秒）。 */
  S3_PRESIGN_TTL_SEC: z.coerce.number().int().positive().default(900),
  /** 上传超时（毫秒）。 */
  S3_UPLOAD_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),

  // ---- 限流与配额（config-env.md §10）----
  /**
   * 限流总开关。
   *
   * 关掉之后**所有**限流维度都不生效——这是给压测与本地调试用的，
   * 生产环境必须保持开启（CF-13：进程级变量不覆盖 `platform_settings`）。
   */
  RATE_LIMIT_ENABLED: BOOLEAN_ENV.default(true),
  /** 速率窗口长度（秒）。 */
  RATE_LIMIT_WINDOW_SEC: z.coerce.number().int().positive().default(60),
  /** D1：项目级 QPS。 */
  RATE_LIMIT_PROJECT_QPS: z.coerce.number().int().positive().default(100),
  /** D2：智能体级 QPS。 */
  RATE_LIMIT_AGENT_QPS: z.coerce.number().int().positive().default(10),
  /** D3：项目级并发流连接数。 */
  RATE_LIMIT_STREAM_CONNECTIONS_PER_PROJECT: z.coerce.number().int().positive().default(50),
  /** D4：项目级在途异步任务数。 */
  RATE_LIMIT_ASYNC_TASKS_PER_PROJECT: z.coerce.number().int().positive().default(1000),
  /** D5：项目级每分钟注册次数。 */
  RATE_LIMIT_REGISTER_PER_MIN_PER_PROJECT: z.coerce.number().int().positive().default(10),
  /** 限流计数键前缀（与业务缓存的 `REDIS_KEY_PREFIX` 分开，便于单独清理）。 */
  RATE_LIMIT_REDIS_KEY_PREFIX: z.string().min(1).default("visor:rl:"),
  /** 信任的反向代理跳数（取真实客户端 IP 用）。 */
  RATE_LIMIT_TRUSTED_PROXY_HOPS: z.coerce.number().int().nonnegative().default(1),

  // ---- 实时事件流（config-env.md §14）----
  /**
   * 事件流的**轮询间隔**（毫秒）。
   *
   * 事件流的数据源是 `event_outbox`（事务发件箱），平台**没有**"把发件箱推给
   * SSE 连接"的那条管道，所以流是**按游标读库**的。这个数字直接决定
   * "事件 → 客户端"的延迟，也决定数据库的轮询压力。
   */
  EVENT_STREAM_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
  /**
   * 事件流**单批**最多取多少条。
   *
   * 一条连接一次轮询会取回这个数量的事件；剩下的留给下一轮。
   * 太大会在事件洪峰时把一整批塞进一帧，太小会让轮询次数暴涨。
   */
  EVENT_STREAM_BATCH_SIZE: z.coerce.number().int().positive().default(100),
  /**
   * 事件流的**心跳间隔**（毫秒）。
   *
   * 空闲超过这个时间就发一个 SSE 注释帧（`: ping`）。反向代理与负载均衡器
   * 通常有 30~60 秒的空闲超时，没有心跳的话一条安静的流会被悄悄掐掉，
   * 而客户端只看到"连接莫名断了"。
   */
  EVENT_STREAM_KEEPALIVE_MS: z.coerce.number().int().positive().default(15000),
  /**
   * 一条事件流**最长存活**（毫秒）。
   *
   * 长连接必须有上限：一条流要占一个连接、一个轮询协程与一个游标，
   * 无限期挂着会累积成"谁也关不掉的连接"。到期后客户端应带
   * `Last-Event-ID` 重连续传（至少一次，不是恰好一次）。
   */
  EVENT_STREAM_MAX_DURATION_MS: z.coerce.number().int().positive().default(1800000),

  // ---- KMS / 信封加密（config-env.md §8）----
  /** `vault` = 走 Vault Transit；`local` = 本地主密钥文件（**仅限** local/dev）。 */
  KMS_PROVIDER: z.enum(["vault", "local"]).default("vault"),
  KMS_VAULT_ADDR: z.string().min(1).optional(),
  /** Vault 认证方式：`approle`（生产）或 `token`（仅 local/dev）。 */
  KMS_VAULT_AUTH_METHOD: z.enum(["approle", "token"]).default("approle"),
  /** AppRole RoleID（`KMS_VAULT_AUTH_METHOD=approle` 时必填）。来源：密钥服务。 */
  KMS_VAULT_ROLE_ID: z.string().min(1).optional(),
  /** AppRole SecretID（`KMS_VAULT_AUTH_METHOD=approle` 时必填）。来源：密钥服务。 */
  KMS_VAULT_SECRET_ID: z.string().min(1).optional(),
  /** 直连 Token（`KMS_VAULT_AUTH_METHOD=token` 时必填；**仅限** local/dev）。 */
  KMS_VAULT_TOKEN: z.string().min(1).optional(),
  KMS_VAULT_TRANSIT_KEY: z.string().min(1).default("agentvisor-kek"),
  KMS_KEY_ROTATION_DAYS: z.coerce.number().int().positive().default(90),
  KMS_DEK_ROTATION_DAYS: z.coerce.number().int().positive().default(30),
  KMS_KEY_CACHE_TTL_SEC: z.coerce.number().int().positive().default(300),
  KMS_LOCAL_MASTER_KEY_FILE: z.string().min(1).optional(),

  // ---- 认证与凭据（config-env.md §9）----
  AUTH_OIDC_ISSUER: z.string().min(1).optional(),
  AUTH_OIDC_AUDIENCE: z.string().min(1).default("agentvisor"),
  AUTH_OIDC_JWKS_URL: z.string().min(1).optional(),
  AUTH_OIDC_CLIENT_ID: z.string().min(1).optional(),
  AUTH_JWKS_CACHE_SEC: z.coerce.number().int().positive().default(300),
  AUTH_JWKS_REFRESH_FAILOPEN: BOOLEAN_ENV.default(false),
  AUTH_SIGNATURE_WINDOW_SEC: z.coerce.number().int().positive().default(300),
  /** 入向 Agent Key 的前缀（如 `ak_`；生产建议设为 `ak_live`）。 */
  AUTH_AGENT_KEY_PREFIX: z.string().min(3).default("ak_"),
  /** 出向密钥的前缀（如 `sk_`；生产建议设为 `sk_live`）。 */
  AUTH_OUTBOUND_KEY_PREFIX: z.string().min(3).default("sk_"),
  /** argon2id pepper。**必填**（⛔），来源：密钥服务。 */
  AUTH_AGENT_KEY_PEPPER: z.string().min(32).optional(),
  /** 智能体级入向 Agent Key 的默认有效期（秒；默认 90 天）。 */
  AUTH_AGENT_KEY_TTL_SEC: z.coerce.number().int().positive().default(7776000),
  /** 租户级 bootstrap key 默认有效期（秒）。 */
  AUTH_BOOTSTRAP_KEY_TTL_SEC: z.coerce.number().int().positive().default(86400),
  /** 凭证轮换双活窗口倍数；窗口 = 倍数 × `heartbeat_interval_sec`。 */
  AUTH_CREDENTIAL_GRACE_MULTIPLIER: z.coerce.number().int().positive().default(2),
  /**
   * 平台**内部**服务间令牌（不透明 Bearer）。
   *
   * 用于内部 RPC（`apps/adapter-runtime` 的 `/internal/adapter-runtime/v1/**`）。
   * 它**不对外暴露**：不出现在 `openapi.yaml` 任何端点的 `security` 中（ADR-0014）。
   *
   * 缺省时**由使用方 fail fast**（配置层不强制，否则不调用宿主的进程也会被卡住）。
   */
  AUTH_INTERNAL_TOKEN: z.string().min(1).optional(),

  // ---- 编排引擎（config-env.md §4 / ADR-0004）----
  /**
   * Temporal Frontend 地址。
   *
   * 规则 CF-07：平台**只**通过 Temporal 提交与查询编排，自身不实现调度器；
   * Temporal 不可用时 `run` 返回 `50008`，**不降级**成自研执行路径。
   */
  TEMPORAL_ADDRESS: z.string().min(1).default("temporal:7233"),
  /** 命名空间。 */
  TEMPORAL_NAMESPACE: z.string().min(1).default("agentvisor"),
  /** Worker 任务队列名。 */
  TEMPORAL_TASK_QUEUE: z.string().min(1).default("agentvisor-orchestration"),
  /** 是否启用 TLS。 */
  TEMPORAL_TLS: BOOLEAN_ENV.default(false),
  /** 认证令牌。来源：密钥服务（config-env.md §14）。 */
  TEMPORAL_API_KEY: z.string().min(1).optional(),
  /** gRPC 客户端超时（毫秒）。 */
  TEMPORAL_CLIENT_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  /** 单次编排执行上限（毫秒；默认 24h，与任务上限对齐）。 */
  TEMPORAL_WORKFLOW_TIMEOUT_MS: z.coerce.number().int().positive().default(86400000),
  /** 提交 workflow 的等待上限（毫秒）；超时返回 `50008`。 */
  TEMPORAL_START_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  /** 轮询执行态镜像的间隔（毫秒）。 */
  TEMPORAL_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
  /** 单次执行保留的历史事件数。 */
  TEMPORAL_MAX_HISTORY_EVENTS: z.coerce.number().int().positive().default(5000),
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;

/** 拼装后的数据库连接参数。 */
export interface DatabaseConnection {
  readonly url: string;
  readonly ssl: (typeof DATABASE_SSL_VALUES)[number];
}

export interface LoadOptions {
  /** 覆盖默认来源（测试用）。 */
  readonly source?: Record<string, string | undefined>;
  /** 校验失败时的行为：抛异常（默认）还是返回错误列表。 */
  readonly strict?: boolean;
}

export type LoadResult =
  | { readonly ok: true; readonly env: BaseEnv }
  | { readonly ok: false; readonly issues: readonly string[] };

/**
 * 取数据库连接串。
 *
 * 规则（config-env.md §2）：`DATABASE_URL` **优先于**分项变量；
 * 两者都没给时用分项变量拼装（口令缺失时抛错——`DATABASE_PASSWORD` 是必填项）。
 */
export function resolveDatabaseUrl(env: BaseEnv): string {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (!env.DATABASE_PASSWORD) {
    throw new Error(
      "缺少必填配置项 DATABASE_PASSWORD（与 DATABASE_URL 二选一；见 docs/operations/config-env.md §2）",
    );
  }
  const user = encodeURIComponent(env.DATABASE_USER);
  const password = encodeURIComponent(env.DATABASE_PASSWORD);
  const host = env.DATABASE_HOST;
  const port = env.DATABASE_PORT;
  const database = env.DATABASE_NAME;
  return `postgresql://${user}:${password}@${host}:${port}/${database}`;
}

/** 取数据库连接参数（连接串 + SSL 模式）。 */
export function resolveDatabaseConnection(env: BaseEnv): DatabaseConnection {
  return { url: resolveDatabaseUrl(env), ssl: env.DATABASE_SSL };
}

/**
 * 取 Redis 连接串。
 *
 * 规则（config-env.md §3）：`REDIS_URL` **优先于**分项变量；
 * 两者都没给时用分项变量拼装。
 *
 * 口令**不是必填**——本地开发常常没有口令——但有口令时必须带上，
 * 否则连接会被拒（而且失败信息会是"NOAUTH"，很难一眼看出原因）。
 */
export function resolveRedisUrl(env: BaseEnv): string {
  if (env.REDIS_URL) return env.REDIS_URL;
  const scheme = env.REDIS_TLS ? "rediss" : "redis";
  const auth =
    env.REDIS_PASSWORD === undefined ? "" : `:${encodeURIComponent(env.REDIS_PASSWORD)}@`;
  return `${scheme}://${auth}${env.REDIS_HOST}:${env.REDIS_PORT}/${env.REDIS_DB}`;
}

/** 对象存储的连接参数。 */
export interface S3Connection {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
  readonly tlsVerify: boolean;
  readonly uploadTimeoutMs: number;
}

/**
 * 组装对象存储的连接参数。
 *
 * **fail fast（规则 CF-02）**：访问密钥缺失时**立刻**抛错，而不是等到第一次
 * 外置大结果时才失败——那时任务已经跑到一半，报错会让人误以为是业务问题。
 *
 * 密钥只在**这一个函数的栈上**存在：调用方把它塞进签名器，之后不再持有
 * （CF-03：敏感变量的值不进日志 / 错误包络 / 审计事件）。
 *
 * @throws Error 缺少 `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` / `S3_BUCKET`。
 */
export function resolveS3Config(env: BaseEnv): S3Connection {
  const accessKeyId = env.S3_ACCESS_KEY_ID;
  if (accessKeyId === undefined) {
    throw new Error(
      "缺少必填配置项 S3_ACCESS_KEY_ID（来源：密钥服务，见 docs/operations/config-env.md §7）",
    );
  }
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY;
  if (secretAccessKey === undefined) {
    throw new Error(
      "缺少必填配置项 S3_SECRET_ACCESS_KEY（来源：密钥服务，见 docs/operations/config-env.md §7）",
    );
  }
  return {
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId,
    secretAccessKey,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    tlsVerify: env.S3_TLS_VERIFY,
    uploadTimeoutMs: env.S3_UPLOAD_TIMEOUT_MS,
  };
}

/**
 * 取脱敏字段名单。
 *
 * 逗号分隔，**去掉空白项**（`"a, ,b"` → `["a","b"]`）——配置里多打一个逗号
 * 不该让脱敏名单里出现一个空串（空串会让"字段名为空"的判断恒真）。
 *
 * 大小写归一交给脱敏管线自己做（匹配是大小写不敏感的，规则 DM-01 ~ M-06）；
 * 这里保留原始写法，方便日志里回显"当前生效的名单"。
 */
export function resolveLogRedactFields(env: BaseEnv): readonly string[] {
  return env.LOG_REDACT_FIELDS.split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** 从环境读取并校验配置。 */
export function loadConfig(options: LoadOptions = {}): LoadResult {
  const source = options.source ?? process.env;
  const parsed = baseEnvSchema.safeParse({
    NODE_ENV: source["NODE_ENV"],
    LOG_LEVEL: source["LOG_LEVEL"],
    HTTP_PORT: source["HTTP_PORT"],

    PLATFORM_HEALTH_PROBE_TIMEOUT_MS: source["PLATFORM_HEALTH_PROBE_TIMEOUT_MS"],
    PLATFORM_MAX_PAYLOAD_BYTES: source["PLATFORM_MAX_PAYLOAD_BYTES"],
    PLATFORM_TASK_MAX_HOURS: source["PLATFORM_TASK_MAX_HOURS"],
    PLATFORM_RESULT_INLINE_MAX_BYTES: source["PLATFORM_RESULT_INLINE_MAX_BYTES"],
    PLATFORM_TASK_POLLER_ENABLED: source["PLATFORM_TASK_POLLER_ENABLED"],
    PLATFORM_TASK_POLL_BATCH_SIZE: source["PLATFORM_TASK_POLL_BATCH_SIZE"],
    PLATFORM_TASK_POLL_INTERVAL_SEC: source["PLATFORM_TASK_POLL_INTERVAL_SEC"],
    PLATFORM_RETENTION_BATCH_SIZE: source["PLATFORM_RETENTION_BATCH_SIZE"],
    PLATFORM_FEATURES_ADAPTER: source["PLATFORM_FEATURES_ADAPTER"],
    PLATFORM_ADAPTER_RUNTIME_URL: source["PLATFORM_ADAPTER_RUNTIME_URL"],

    DATABASE_URL: source["DATABASE_URL"],
    DATABASE_HOST: source["DATABASE_HOST"],
    DATABASE_PORT: source["DATABASE_PORT"],
    DATABASE_NAME: source["DATABASE_NAME"],
    DATABASE_USER: source["DATABASE_USER"],
    DATABASE_PASSWORD: source["DATABASE_PASSWORD"],
    DATABASE_SSL: source["DATABASE_SSL"],
    DATABASE_POOL_MIN: source["DATABASE_POOL_MIN"],
    DATABASE_POOL_MAX: source["DATABASE_POOL_MAX"],
    DATABASE_STATEMENT_TIMEOUT_MS: source["DATABASE_STATEMENT_TIMEOUT_MS"],
    DATABASE_LOCK_TIMEOUT_MS: source["DATABASE_LOCK_TIMEOUT_MS"],
    DATABASE_MIGRATION_LOCK_TIMEOUT_MS: source["DATABASE_MIGRATION_LOCK_TIMEOUT_MS"],
    DATABASE_MIGRATION_ADVISORY_LOCK_KEY: source["DATABASE_MIGRATION_ADVISORY_LOCK_KEY"],

    EVENT_BUS_URL: source["EVENT_BUS_URL"],
    OTEL_EXPORTER_OTLP_ENDPOINT: source["OTEL_EXPORTER_OTLP_ENDPOINT"],

    PROMETHEUS_QUERY_URL: source["PROMETHEUS_QUERY_URL"],
    PROMETHEUS_QUERY_TIMEOUT_MS: source["PROMETHEUS_QUERY_TIMEOUT_MS"],
    PROMETHEUS_QUERY_MAX_RANGE_SEC: source["PROMETHEUS_QUERY_MAX_RANGE_SEC"],

    LOKI_URL: source["LOKI_URL"],
    LOKI_TENANT_ID: source["LOKI_TENANT_ID"],
    LOKI_QUERY_TIMEOUT_MS: source["LOKI_QUERY_TIMEOUT_MS"],
    LOKI_QUERY_MAX_LIMIT: source["LOKI_QUERY_MAX_LIMIT"],
    LOKI_QUERY_MAX_RANGE_SEC: source["LOKI_QUERY_MAX_RANGE_SEC"],

    ALERT_EVALUATION_INTERVAL_SEC: source["ALERT_EVALUATION_INTERVAL_SEC"],
    ALERT_QUERY_MAX_CONCURRENCY: source["ALERT_QUERY_MAX_CONCURRENCY"],
    ALERT_QUERY_TIMEOUT_MS: source["ALERT_QUERY_TIMEOUT_MS"],
    ALERT_ALTERNATION_MAX_ENTRIES: source["ALERT_ALTERNATION_MAX_ENTRIES"],
    ALERT_WEBHOOK_URL: source["ALERT_WEBHOOK_URL"],

    LOG_REDACT_FIELDS: source["LOG_REDACT_FIELDS"],

    REDIS_URL: source["REDIS_URL"],
    REDIS_HOST: source["REDIS_HOST"],
    REDIS_PORT: source["REDIS_PORT"],
    REDIS_PASSWORD: source["REDIS_PASSWORD"],
    REDIS_DB: source["REDIS_DB"],
    REDIS_KEY_PREFIX: source["REDIS_KEY_PREFIX"],
    REDIS_TLS: source["REDIS_TLS"],
    REDIS_POOL_SIZE: source["REDIS_POOL_SIZE"],
    REDIS_CONNECT_TIMEOUT_MS: source["REDIS_CONNECT_TIMEOUT_MS"],

    S3_ENDPOINT: source["S3_ENDPOINT"],
    S3_REGION: source["S3_REGION"],
    S3_BUCKET: source["S3_BUCKET"],
    S3_ACCESS_KEY_ID: source["S3_ACCESS_KEY_ID"],
    S3_SECRET_ACCESS_KEY: source["S3_SECRET_ACCESS_KEY"],
    S3_FORCE_PATH_STYLE: source["S3_FORCE_PATH_STYLE"],
    S3_TLS_VERIFY: source["S3_TLS_VERIFY"],
    S3_PRESIGN_TTL_SEC: source["S3_PRESIGN_TTL_SEC"],
    S3_UPLOAD_TIMEOUT_MS: source["S3_UPLOAD_TIMEOUT_MS"],

    RATE_LIMIT_ENABLED: source["RATE_LIMIT_ENABLED"],
    RATE_LIMIT_WINDOW_SEC: source["RATE_LIMIT_WINDOW_SEC"],
    RATE_LIMIT_PROJECT_QPS: source["RATE_LIMIT_PROJECT_QPS"],
    RATE_LIMIT_AGENT_QPS: source["RATE_LIMIT_AGENT_QPS"],
    RATE_LIMIT_STREAM_CONNECTIONS_PER_PROJECT: source["RATE_LIMIT_STREAM_CONNECTIONS_PER_PROJECT"],
    RATE_LIMIT_ASYNC_TASKS_PER_PROJECT: source["RATE_LIMIT_ASYNC_TASKS_PER_PROJECT"],
    RATE_LIMIT_REGISTER_PER_MIN_PER_PROJECT: source["RATE_LIMIT_REGISTER_PER_MIN_PER_PROJECT"],
    RATE_LIMIT_REDIS_KEY_PREFIX: source["RATE_LIMIT_REDIS_KEY_PREFIX"],
    RATE_LIMIT_TRUSTED_PROXY_HOPS: source["RATE_LIMIT_TRUSTED_PROXY_HOPS"],

    EVENT_STREAM_POLL_INTERVAL_MS: source["EVENT_STREAM_POLL_INTERVAL_MS"],
    EVENT_STREAM_BATCH_SIZE: source["EVENT_STREAM_BATCH_SIZE"],
    EVENT_STREAM_KEEPALIVE_MS: source["EVENT_STREAM_KEEPALIVE_MS"],
    EVENT_STREAM_MAX_DURATION_MS: source["EVENT_STREAM_MAX_DURATION_MS"],

    KMS_PROVIDER: source["KMS_PROVIDER"],
    KMS_VAULT_ADDR: source["KMS_VAULT_ADDR"],
    KMS_VAULT_AUTH_METHOD: source["KMS_VAULT_AUTH_METHOD"],
    KMS_VAULT_ROLE_ID: source["KMS_VAULT_ROLE_ID"],
    KMS_VAULT_SECRET_ID: source["KMS_VAULT_SECRET_ID"],
    KMS_VAULT_TOKEN: source["KMS_VAULT_TOKEN"],
    KMS_VAULT_TRANSIT_KEY: source["KMS_VAULT_TRANSIT_KEY"],
    KMS_KEY_ROTATION_DAYS: source["KMS_KEY_ROTATION_DAYS"],
    KMS_DEK_ROTATION_DAYS: source["KMS_DEK_ROTATION_DAYS"],
    KMS_KEY_CACHE_TTL_SEC: source["KMS_KEY_CACHE_TTL_SEC"],
    KMS_LOCAL_MASTER_KEY_FILE: source["KMS_LOCAL_MASTER_KEY_FILE"],

    AUTH_OIDC_ISSUER: source["AUTH_OIDC_ISSUER"],
    AUTH_OIDC_AUDIENCE: source["AUTH_OIDC_AUDIENCE"],
    AUTH_OIDC_JWKS_URL: source["AUTH_OIDC_JWKS_URL"],
    AUTH_OIDC_CLIENT_ID: source["AUTH_OIDC_CLIENT_ID"],
    AUTH_JWKS_CACHE_SEC: source["AUTH_JWKS_CACHE_SEC"],
    AUTH_JWKS_REFRESH_FAILOPEN: source["AUTH_JWKS_REFRESH_FAILOPEN"],
    AUTH_SIGNATURE_WINDOW_SEC: source["AUTH_SIGNATURE_WINDOW_SEC"],
    AUTH_AGENT_KEY_PREFIX: source["AUTH_AGENT_KEY_PREFIX"],
    AUTH_OUTBOUND_KEY_PREFIX: source["AUTH_OUTBOUND_KEY_PREFIX"],
    AUTH_AGENT_KEY_PEPPER: source["AUTH_AGENT_KEY_PEPPER"],
    AUTH_AGENT_KEY_TTL_SEC: source["AUTH_AGENT_KEY_TTL_SEC"],
    AUTH_BOOTSTRAP_KEY_TTL_SEC: source["AUTH_BOOTSTRAP_KEY_TTL_SEC"],
    AUTH_CREDENTIAL_GRACE_MULTIPLIER: source["AUTH_CREDENTIAL_GRACE_MULTIPLIER"],
    AUTH_INTERNAL_TOKEN: source["AUTH_INTERNAL_TOKEN"],
  });
  if (parsed.success) {
    return { ok: true, env: parsed.data };
  }
  const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  if (options.strict !== false) {
    throw new Error(`配置校验失败：\n${issues.join("\n")}`);
  }
  return { ok: false, issues };
}

/** 取单个必填配置项；缺失时抛出可读错误。 */
export function requireEnv(
  name: string,
  source: Record<string, string | undefined> = process.env,
): string {
  const value = source[name];
  if (value === undefined || value === "") {
    throw new Error(`缺少必填配置项 ${name}（见 docs/operations/config-env.md）`);
  }
  return value;
}
