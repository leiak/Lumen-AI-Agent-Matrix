/**
 * `redis` 包的**窄适配器**：把客户端收敛成计数端口需要的 5 个命令。
 *
 * 契约依据：
 *   - `docs/security/rate-quota.md` RQ-09 / RQ-10（计数在 Redis；
 *     Redis 不可用时 **fail-closed**，打 `50002`）；
 *   - RQ-11（计数键必须含租户与作用域）。
 *
 * ## 为什么要包一层
 *
 * `redis` 包的命令在**各版本之间语义不同**（`EXPIRE` 在 v4 返回布尔、
 * 在 v5 也返回布尔，但 `INCR` 的类型标注在不同版本里时而是 `number`、
 * 时而是 `string`）。这些差异一旦外泄到业务代码，换个版本就要改一堆地方。
 *
 * 这一层把差异**吸收在基础设施内部**：
 *
 *   - 业务侧只依赖 `RedisCounterClient`（5 个方法，语义固定）；
 *   - `redis` 包的具体类型只出现在本文件里；
 *   - 测试可以回放预置答案，不需要真的 Redis。
 *
 * ## 错误**原样透传**
 *
 * 本层**不吞异常**：失败必须由上层（`RedisInvocationCounter`）统一翻译成
 * `50002 DEPENDENCY_UNAVAILABLE`。若在这里吞掉，调用方就分不清"计数是 0"
 * 与"Redis 挂了"——前者放行、后者拒绝，方向完全相反。
 */

import type { RedisCounterClient } from "./redis-invocation-counter";

/** 本适配器用到的 `redis` 命令子集。 */
export interface RawRedisClient {
  /** 键值加一，返回加一后的值。 */
  incr(key: string): Promise<number>;
  /** 键值加 `amount`。 */
  incrBy(key: string, amount: number): Promise<number>;
  /** 键值减一。 */
  decr(key: string): Promise<number>;
  /** 设置过期时间（秒）；返回是否设置成功。 */
  expire(key: string, seconds: number): Promise<boolean>;
  /** 读取键值；键不存在返回 `null`。 */
  get(key: string): Promise<string | null>;
}

/** 可关闭的原始客户端。 */
export interface ClosableRawRedisClient extends RawRedisClient {
  /** 关闭连接。 */
  quit(): Promise<void>;
}

/** 建立连接的函数（测试可替换）。 */
export type RedisConnector = (url: string) => Promise<ClosableRawRedisClient>;

/**
 * 默认连接器：用 `redis` 包建立连接。
 *
 * 依赖**动态导入**：`redis` 是可选依赖（没装 Redis 的部署形态不需要它），
 * 且动态导入让本文件在单元测试里不必加载原生模块。
 */
const defaultConnector: RedisConnector = async (url: string) => {
  const { createClient } = await import("redis");
  const client = createClient({ url });
  // `redis` 包默认会在连接错误时**不断重连并打印未捕获的异常**，
  // 那会让进程的日志被刷爆；这里把错误交给上层（fail-closed）处理。
  client.on("error", () => {
    // 忽略：真正的失败会在下一次命令调用时以异常形式暴露。
  });
  await client.connect();
  return client as unknown as ClosableRawRedisClient;
};

/** `redis` 客户端的窄适配器。 */
export class NodeRedisCounterClient implements RedisCounterClient {
  constructor(private readonly raw: RawRedisClient) {}

  /**
   * 建立连接并返回适配器。
   *
   * @throws 连接失败时把异常抛出去——启动阶段就该失败（CF-02：fail fast），
   *   而不是让每个请求在计数时才发现 Redis 不通。
   */
  static async connect(
    url: string,
    connector: RedisConnector = defaultConnector,
  ): Promise<NodeRedisCounterClient> {
    const raw = await connector(url);
    return new NodeRedisCounterClient(raw);
  }

  async incr(key: string): Promise<number> {
    return this.raw.incr(key);
  }

  async incrby(key: string, amount: number): Promise<number> {
    return this.raw.incrBy(key, amount);
  }

  async decr(key: string): Promise<number> {
    return this.raw.decr(key);
  }

  async expire(key: string, seconds: number): Promise<boolean> {
    return this.raw.expire(key, seconds);
  }

  async get(key: string): Promise<string | null> {
    return this.raw.get(key);
  }

  /** 关闭连接（进程退出时调用）。 */
  async disconnect(quit: () => Promise<void> = () => this.quitRaw()): Promise<void> {
    await quit();
  }

  /** 关闭底层连接。 */
  private async quitRaw(): Promise<void> {
    const closable = this.raw as Partial<ClosableRawRedisClient>;
    if (typeof closable.quit === "function") {
      await closable.quit();
    }
  }
}

/**
 * **惰性**连接的 Redis 客户端。
 *
 * ## 为什么连接必须是惰性的
 *
 * RQ-10 要求 Redis 不可用时 **fail-closed**（打 `50002`）——但 fail-closed 说的
 * 是"**请求**被拒"，不是"进程死掉"。如果模块初始化时就连 Redis，Redis 抖一下
 * 整个 api 进程就起不来，连不依赖限流的端点一起挂掉。
 *
 * 惰性连接把这件事分成两层：
 *
 *   - **进程启动**：不碰 Redis，因此 Redis 不可达**不会**阻止 api 起来；
 *   - **第一次计数**：这时才连接；连不上就把异常抛给上层
 *     （`RedisInvocationCounter` 统一翻译成 `50002`）。
 *
 * ## 连接失败**不缓存**
 *
 * 连接失败后下一次命令会**重试**连接。缓存失败等于把一次网络抖动放大成
 * "Redis 永远不可用"——而 Redis 恢复之后平台本该自己缓过来。
 */
export class LazyRedisCounterClient implements RedisCounterClient {
  /** 正在建立（或已建立）的连接。 */
  private pending: Promise<ClosableRawRedisClient> | null = null;

  constructor(
    private readonly url: string,
    private readonly connector: RedisConnector = defaultConnector,
  ) {}

  async incr(key: string): Promise<number> {
    return (await this.client()).incr(key);
  }

  async incrby(key: string, amount: number): Promise<number> {
    return (await this.client()).incrBy(key, amount);
  }

  async decr(key: string): Promise<number> {
    return (await this.client()).decr(key);
  }

  async expire(key: string, seconds: number): Promise<boolean> {
    return (await this.client()).expire(key, seconds);
  }

  async get(key: string): Promise<string | null> {
    return (await this.client()).get(key);
  }

  /** 关闭连接（进程退出时调用）。 */
  async disconnect(): Promise<void> {
    const pending = this.pending;
    this.pending = null;
    if (pending === null) {
      return;
    }
    const raw = await pending.catch(() => undefined);
    if (raw !== undefined) {
      await raw.quit();
    }
  }

  /** 拿到连接（必要时建立）。 */
  private async client(): Promise<ClosableRawRedisClient> {
    if (this.pending === null) {
      this.pending = this.connector(this.url).catch((error: unknown) => {
        // 连接失败不缓存：下一次命令重试。
        this.pending = null;
        throw error;
      });
    }
    return this.pending;
  }
}
