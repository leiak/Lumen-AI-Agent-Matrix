/**
 * `redis` 客户端适配器的测试。
 *
 * 覆盖的契约：
 *   - `docs/security/rate-quota.md` RQ-09 / RQ-10（计数在 Redis，
 *     Redis 不可用时 fail-closed）；
 *   - `apps/api/src/infrastructure/runtime/redis-invocation-counter.ts`
 *     的 `RedisCounterClient` 窄端口（各版本 `redis` 包的返回值语义差异
 *     由这一层吸收，不外泄到业务代码）。
 *
 * 用例编号：TC-COUNTER-CLIENT-1 ~ TC-COUNTER-CLIENT-3。
 */

import {
  NodeRedisCounterClient,
  type ClosableRawRedisClient,
  type RedisConnector,
} from "../../src/infrastructure/runtime/node-redis-counter.client";

/** 假客户端：记录命令，回放预置答案。 */
class FakeRawClient implements ClosableRawRedisClient {
  readonly calls: { op: string; key: string; arg?: number }[] = [];
  readonly values = new Map<string, number>();
  failure: Error | null = null;
  /** 是否已关闭连接。 */
  closed = false;

  async incr(key: string): Promise<number> {
    return this.apply("INCR", key, 1);
  }

  async incrBy(key: string, amount: number): Promise<number> {
    return this.apply("INCRBY", key, amount);
  }

  async decr(key: string): Promise<number> {
    return this.apply("DECR", key, -1);
  }

  async expire(_key: string, _seconds: number): Promise<boolean> {
    this.calls.push({ op: "EXPIRE", key: _key, arg: _seconds });
    if (this.failure !== null) {
      throw this.failure;
    }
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

  async quit(): Promise<void> {
    this.closed = true;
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

describe("redis 客户端适配器", () => {
  let raw: FakeRawClient;
  let client: NodeRedisCounterClient;

  beforeEach(() => {
    raw = new FakeRawClient();
    client = new NodeRedisCounterClient(raw);
  });

  describe("TC-COUNTER-CLIENT-1 命令映射", () => {
    it("incr → INCR", async () => {
      expect(await client.incr("k")).toBe(1);
      expect(raw.calls[0]).toMatchObject({ op: "INCR", key: "k" });
    });

    it("incrby → INCRBY（带增量）", async () => {
      expect(await client.incrby("k", 3)).toBe(3);
      expect(raw.calls[0]).toMatchObject({ op: "INCRBY", key: "k", arg: 3 });
    });

    it("decr → DECR", async () => {
      await client.incr("k");
      expect(await client.decr("k")).toBe(0);
      expect(raw.calls[1]).toMatchObject({ op: "DECR", key: "k" });
    });

    it("expire → EXPIRE，返回布尔值", async () => {
      expect(await client.expire("k", 60)).toBe(true);
      expect(raw.calls[0]).toMatchObject({ op: "EXPIRE", key: "k", arg: 60 });
    });

    it("get → GET，键不存在返回 null", async () => {
      expect(await client.get("k")).toBeNull();
      raw.values.set("k", 7);
      expect(await client.get("k")).toBe("7");
    });
  });

  describe("TC-COUNTER-CLIENT-2 错误透传", () => {
    it("命令失败时把异常原样抛出去（由上层 fail-closed 包装）", async () => {
      raw.failure = new Error("ECONNREFUSED");
      await expect(client.incr("k")).rejects.toThrow("ECONNREFUSED");
    });
  });

  describe("TC-COUNTER-CLIENT-3 连接生命周期", () => {
    it("connect 建立连接并拿到客户端；disconnect 关闭连接", async () => {
      const connector: RedisConnector = async () => raw;
      const connected = await NodeRedisCounterClient.connect("redis://cache:6379/0", connector);

      expect(connected).toBeInstanceOf(NodeRedisCounterClient);
      expect(await connected.incr("k")).toBe(1);

      let closed = false;
      await connected.disconnect(async () => {
        closed = true;
      });
      expect(closed).toBe(true);
    });

    it("连接失败时把异常抛出去（启动即失败，不带病运行）", async () => {
      const connector: RedisConnector = async () => {
        throw new Error("redis 不可达");
      };
      await expect(
        NodeRedisCounterClient.connect("redis://cache:6379/0", connector),
      ).rejects.toThrow("redis 不可达");
    });
  });
});
