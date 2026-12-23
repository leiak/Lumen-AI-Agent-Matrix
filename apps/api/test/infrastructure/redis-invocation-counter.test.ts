/**
 * Redis 计数器的测试。
 *
 * 覆盖的契约：
 *   - `docs/security/rate-quota.md` RQ-09 / RQ-10（Redis 不可用时 **fail-closed**，
 *     打 `50002 DEPENDENCY_UNAVAILABLE`）；
 *   - RQ-11（计数键必须含租户与作用域）；
 *   - RQ-19（D4 的水位在终态释放，水位不得为负）；
 *   - `docs/contracts/api-index.md` §7 D1 / D2 的计数口径（**计入之后**的窗口计数）。
 *
 * 用例编号：TC-COUNTER-REDIS-1 ~ TC-COUNTER-REDIS-6。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  RedisInvocationCounter,
  type RedisCounterClient,
} from "../../src/infrastructure/runtime/redis-invocation-counter";

/** 假 Redis 客户端：回放预置答案，并记录执行过的命令。 */
class FakeRedisClient implements RedisCounterClient {
  readonly calls: { op: string; key: string; arg?: number }[] = [];
  /** 键 → 整数值。 */
  readonly values = new Map<string, number>();
  /** 已设置过期时间的键。 */
  readonly expiry = new Map<string, number>();
  /** 让所有命令抛错（模拟 Redis 不可用）。 */
  failure: Error | null = null;

  async incr(key: string): Promise<number> {
    return this.apply("INCR", key, 1);
  }

  async incrby(key: string, amount: number): Promise<number> {
    return this.apply("INCRBY", key, amount);
  }

  async decr(key: string): Promise<number> {
    return this.apply("DECR", key, -1);
  }

  async expire(key: string, seconds: number): Promise<boolean> {
    this.calls.push({ op: "EXPIRE", key, arg: seconds });
    this.expiry.set(key, seconds);
    return true;
  }

  async get(key: string): Promise<string | null> {
    this.calls.push({ op: "GET", key });
    if (this.failure !== null) {
      throw this.failure;
    }
    const value = this.values.get(key);
    return value === undefined ? null : String(value);
  }

  private async apply(op: string, key: string, delta: number): Promise<number> {
    this.calls.push({ op, key, arg: delta });
    if (this.failure !== null) {
      throw this.failure;
    }
    const next = (this.values.get(key) ?? 0) + delta;
    this.values.set(key, next);
    return next;
  }
}

const SCOPE = "tenant:tnt_1:project:prj_1:qps";

describe("Redis 计数器", () => {
  let client: FakeRedisClient;
  let counter: RedisInvocationCounter;

  beforeEach(() => {
    client = new FakeRedisClient();
    counter = new RedisInvocationCounter(client, "visor:rl:");
  });

  describe("TC-COUNTER-REDIS-1 窗口计数", () => {
    it("首次计数 = 1，并给键设置窗口过期时间", async () => {
      const counted = await counter.countInWindow(SCOPE, 60, new Date());

      expect(counted).toBe(1);
      expect(client.calls[0]).toMatchObject({
        op: "INCR",
        key: "visor:rl:tenant:tnt_1:project:prj_1:qps",
      });
      expect(client.expiry.get("visor:rl:tenant:tnt_1:project:prj_1:qps")).toBe(60);
    });

    it("窗口内第二次计数 = 2，**不重复**设置过期时间", async () => {
      await counter.countInWindow(SCOPE, 60, new Date());
      const counted = await counter.countInWindow(SCOPE, 60, new Date());

      expect(counted).toBe(2);
      // 只在窗口的第一次计数时设置过期时间。
      expect(client.calls.filter((call) => call.op === "EXPIRE")).toHaveLength(1);
    });
  });

  describe("TC-COUNTER-REDIS-2 计数键带前缀", () => {
    it("键前缀来自配置（RATE_LIMIT_REDIS_KEY_PREFIX）", async () => {
      await counter.countInWindow(SCOPE, 60, new Date());

      expect(client.calls[0]?.key.startsWith("visor:rl:")).toBe(true);
    });
  });

  describe("TC-COUNTER-REDIS-3 水位（gauge）", () => {
    it("键不存在 → 读出来是 0", async () => {
      expect(await counter.readGauge(SCOPE)).toBe(0);
    });

    it("加一返回加一后的值", async () => {
      expect(await counter.incrementGauge(SCOPE)).toBe(1);
      expect(await counter.incrementGauge(SCOPE)).toBe(2);
      expect(await counter.readGauge(SCOPE)).toBe(2);
    });

    it("减一不会把水位压到负数", async () => {
      await counter.incrementGauge(SCOPE);
      await counter.decrementGauge(SCOPE);
      expect(await counter.readGauge(SCOPE)).toBe(0);

      // 再减一次仍然是 0——水位不得为负，否则并发额度会被"凭空造出来"。
      await counter.decrementGauge(SCOPE);
      expect(await counter.readGauge(SCOPE)).toBe(0);
    });
  });

  describe("TC-COUNTER-REDIS-4 键隔离", () => {
    it("不同作用域的计数互不影响", async () => {
      await counter.countInWindow("tenant:tnt_1:project:prj_1:qps", 60, new Date());
      const other = await counter.countInWindow("tenant:tnt_1:project:prj_2:qps", 60, new Date());

      expect(other).toBe(1);
    });
  });

  describe("TC-COUNTER-REDIS-5 fail-closed", () => {
    it("Redis 不可用 → 50002 DEPENDENCY_UNAVAILABLE（不放行）", async () => {
      client.failure = new Error("ECONNREFUSED 127.0.0.1:6379");

      await expect(counter.countInWindow(SCOPE, 60, new Date())).rejects.toThrow(PlatformError);
      await expect(counter.countInWindow(SCOPE, 60, new Date())).rejects.toMatchObject({
        code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
      });
    });

    it("水位读取失败同样 fail-closed", async () => {
      client.failure = new Error("Redis 超时");

      await expect(counter.readGauge(SCOPE)).rejects.toMatchObject({
        code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
      });
    });

    it("错误详情里不带原始异常（可能含地址与口令）", async () => {
      client.failure = new Error("connect redis://user:secret@host:6379 failed");

      const error = await counter.countInWindow(SCOPE, 60, new Date()).then(
        () => undefined,
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(PlatformError);
      expect(JSON.stringify(error)).not.toContain("secret");
      expect(JSON.stringify(error)).not.toContain("redis://");
    });
  });
});
