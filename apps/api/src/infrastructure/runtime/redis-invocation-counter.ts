/**
 * Redis 实现的限流 / 配额计数器。
 *
 * 契约依据：
 *   - `docs/security/rate-quota.md` RQ-09 / RQ-10（配置在 PostgreSQL、
 *     计数在 Redis；**Redis 不可用时 fail-closed**，打 `50002`）；
 *   - RQ-11（计数键必须含租户与作用域）；
 *   - RQ-19（在途任务的水位在终态释放）。
 *
 * ## 为什么 Redis 不可用要**拒绝**而不是放行
 *
 * 限流器的失效方向决定它是"保险丝"还是"加速器"：
 *
 *   - 放行（fail-open）→ Redis 挂掉时平台变成**不限流**的，
 *     一个死循环的调用方就能把上游智能体打垮，而且**没有任何告警**；
 *   - 拒绝（fail-closed）→ Redis 挂掉时平台变成"暂时不可用"，
 *     调用方收到 `50002`（可重试），流量自然退潮。
 *
 * 代价是 Redis 抖动会变成平台抖动——这是**故意**的：
 * 宁可短暂拒绝，也不要无声地拆掉限流器。
 *
 * ## 计数口径
 *
 * `countInWindow` 走 `INCR`，返回**计入之后**的计数——
 * 与领域层 `evaluateRateLimitCounted`（`counted > limit → 拒绝`）一一对应。
 * 过期时间只在窗口的**第一次**计数时设置（`INCR` 返回 1 时），
 * 之后不再重置——否则窗口会被无限延长。
 *
 * ## 水位不得为负
 *
 * `decrementGauge` 之后如果值变成负数，就把它拉回 0：
 * 负水位等于"凭空造出并发额度"，会让 D3 的并发上限失效。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type { InvocationCounter } from "../../application/runtime/invocation.repository";

/**
 * 计数用到的 Redis 命令子集。
 *
 * 之所以自己声明这个窄接口（而不是直接依赖 `redis` 包的客户端类型）：
 *   ① 单元测试可以回放预置答案，不需要真的 Redis；
 *   ② `redis` 包的返回值语义在各版本间有差异（`EXPIRE` 在 v4 返回数字、
 *      v5 返回布尔），这一层差异由适配器吸收，不外泄到业务代码。
 */
export interface RedisCounterClient {
  /** 键值加一，返回加一后的值。 */
  incr(key: string): Promise<number>;
  /** 键值加 `amount`，返回加完后的值。 */
  incrby(key: string, amount: number): Promise<number>;
  /** 键值减一，返回减一后的值。 */
  decr(key: string): Promise<number>;
  /** 设置过期时间（秒）；返回是否设置成功。 */
  expire(key: string, seconds: number): Promise<boolean>;
  /** 读取键值；键不存在返回 `null`。 */
  get(key: string): Promise<string | null>;
}

/** Redis 计数器。 */
export class RedisInvocationCounter implements InvocationCounter {
  constructor(
    private readonly client: RedisCounterClient,
    /** 键前缀（`RATE_LIMIT_REDIS_KEY_PREFIX`）。 */
    private readonly keyPrefix: string,
  ) {}

  /**
   * 窗口计数：`INCR` → 首次时 `EXPIRE`。
   *
   * @throws PlatformError `50002`（Redis 不可用）。
   */
  async countInWindow(scope: string, windowSeconds: number, _now: Date): Promise<number> {
    const key = this.key(scope);
    try {
      const counted = await this.client.incr(key);
      if (counted === 1) {
        await this.client.expire(key, windowSeconds);
      }
      return counted;
    } catch (error) {
      throw dependencyUnavailable(error);
    }
  }

  /**
   * 读取水位。
   *
   * @throws PlatformError `50002`（Redis 不可用）。
   */
  async readGauge(scope: string): Promise<number> {
    try {
      const raw = await this.client.get(this.key(scope));
      if (raw === null) {
        return 0;
      }
      const parsed = Number.parseInt(raw, 10);
      return Number.isFinite(parsed) ? parsed : 0;
    } catch (error) {
      throw dependencyUnavailable(error);
    }
  }

  /**
   * 水位 +1。
   *
   * @throws PlatformError `50002`（Redis 不可用）。
   */
  async incrementGauge(scope: string): Promise<number> {
    try {
      return await this.client.incr(this.key(scope));
    } catch (error) {
      throw dependencyUnavailable(error);
    }
  }

  /**
   * 水位 -1，且**不允许降到负数**。
   *
   * @throws PlatformError `50002`（Redis 不可用）。
   */
  async decrementGauge(scope: string): Promise<void> {
    const key = this.key(scope);
    try {
      const value = await this.client.decr(key);
      if (value < 0) {
        // 水位已经欠了（并发释放多于占用）——拉回 0，
        // 否则负水位等于凭空放行并发额度。
        await this.client.incrby(key, -value);
      }
    } catch (error) {
      throw dependencyUnavailable(error);
    }
  }

  /** 拼键：前缀 + 作用域（作用域本身已含租户与对象，RQ-11）。 */
  private key(scope: string): string {
    return `${this.keyPrefix}${scope}`;
  }
}

/**
 * Redis 不可用 → `50002 DEPENDENCY_UNAVAILABLE`。
 *
 * 原始异常**不进 `details`**：连接串里可能带口令（ES-61）。
 * 原始信息交给日志系统，调用方只拿到一个码和一句人话。
 */
function dependencyUnavailable(error: unknown): PlatformError {
  void error;
  return new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "限流计数服务不可用", {
    dependency: "redis",
  });
}
