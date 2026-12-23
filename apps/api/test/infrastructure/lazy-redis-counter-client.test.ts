/**
 * 惰性 Redis 客户端的测试。
 *
 * 覆盖的契约：
 *   - `docs/security/rate-quota.md` RQ-09 / RQ-10（计数在 Redis；Redis 不可用
 *     时 **fail-closed**，打 `50002`）——fail-closed 的前提是**进程本身还能起来**，
 *     所以连接必须是惰性的；
 *   - `docs/engineering/engineering-standards.md` CF-02（配置缺失要在启动时炸，
 *     但**依赖服务暂时不可达**不是配置缺失）。
 *
 * ## 为什么连接必须**惰性**
 *
 * 如果模块初始化时就连 Redis，Redis 抖一下整个 api 进程就起不来——
 * 所有端点（包括不依赖限流的那部分）一起挂掉。而契约要求的是
 * "Redis 不可用时**请求**被拒（fail-closed）"，不是"进程死掉"。
 *
 * 用例编号：TC-COUNTER-LAZY-1 ~ TC-COUNTER-LAZY-3。
 */

import {
  LazyRedisCounterClient,
  type ClosableRawRedisClient,
  type RedisConnector,
} from "../../src/infrastructure/runtime/node-redis-counter.client";

/** 记录命令的假客户端。 */
class FakeRawClient implements ClosableRawRedisClient {
  readonly calls: string[] = [];

  async incr(key: string): Promise<number> {
    this.calls.push(`INCR ${key}`);
    return 1;
  }

  async incrBy(key: string, amount: number): Promise<number> {
    this.calls.push(`INCRBY ${key} ${amount}`);
    return amount;
  }

  async decr(key: string): Promise<number> {
    this.calls.push(`DECR ${key}`);
    return 0;
  }

  async expire(key: string, seconds: number): Promise<boolean> {
    this.calls.push(`EXPIRE ${key} ${seconds}`);
    return true;
  }

  async get(key: string): Promise<string | null> {
    this.calls.push(`GET ${key}`);
    return null;
  }

  async quit(): Promise<void> {
    this.calls.push("QUIT");
  }
}

describe("惰性 Redis 客户端", () => {
  describe("TC-COUNTER-LAZY-1 惰性连接", () => {
    it("构造时不连接；第一次命令时才连接", async () => {
      let connects = 0;
      const connector: RedisConnector = async () => {
        connects += 1;
        return new FakeRawClient();
      };
      const client = new LazyRedisCounterClient("redis://cache:6379/0", connector);

      expect(connects).toBe(0);

      await client.incr("k");

      expect(connects).toBe(1);
    });

    it("连接成功后复用同一个连接", async () => {
      let connects = 0;
      const connector: RedisConnector = async () => {
        connects += 1;
        return new FakeRawClient();
      };
      const client = new LazyRedisCounterClient("redis://cache:6379/0", connector);

      await client.incr("k");
      await client.incr("k");
      await client.get("k");

      expect(connects).toBe(1);
    });
  });

  describe("TC-COUNTER-LAZY-2 失败可重试", () => {
    it("连接失败时异常原样透传（由上层 fail-closed 包装成 50002）", async () => {
      const connector: RedisConnector = async () => {
        throw new Error("ECONNREFUSED");
      };
      const client = new LazyRedisCounterClient("redis://cache:6379/0", connector);

      await expect(client.incr("k")).rejects.toThrow("ECONNREFUSED");
    });

    it("连接失败后下一次命令会**重试**连接（不是把失败缓存住）", async () => {
      let connects = 0;
      const connector: RedisConnector = async () => {
        connects += 1;
        if (connects === 1) {
          throw new Error("ECONNREFUSED");
        }
        return new FakeRawClient();
      };
      const client = new LazyRedisCounterClient("redis://cache:6379/0", connector);

      await expect(client.incr("k")).rejects.toThrow("ECONNREFUSED");
      await expect(client.incr("k")).resolves.toBe(1);
      expect(connects).toBe(2);
    });
  });

  describe("TC-COUNTER-LAZY-3 关闭", () => {
    it("disconnect 关闭底层连接", async () => {
      const raw = new FakeRawClient();
      const client = new LazyRedisCounterClient("redis://cache:6379/0", async () => raw);

      await client.incr("k");
      await client.disconnect();

      expect(raw.calls).toContain("QUIT");
    });
  });
});
