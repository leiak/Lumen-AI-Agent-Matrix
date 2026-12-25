/**
 * Redis 客户端的生命周期钩子。
 *
 * 与连接池同一条纪律：进程退出时必须**关掉**连接，否则容器停止会挂住
 * （`docker stop` 等 10s 超时）。
 *
 * ## 为什么是"有 `disconnect` 就调"
 *
 * 计数端口 `RedisCounterClient` 只有 5 个**命令**方法（`incr` / `incrby` /
 * `decr` / `expire` / `get`）——它描述的是**怎么计数**，不是**怎么连**。
 * 关闭连接是**实现**的事（`LazyRedisCounterClient.disconnect()`），
 * 所以端口上**没有**这个方法。
 *
 * 于是这里做一次**鸭子类型**检查：实现带了 `disconnect` 就调它。
 * 没带也没关系——那说明这个实现不需要关闭（比如测试替身）。
 */

import type { RedisCounterClient } from "@agentvisor/agent-runtime/infrastructure";

/** 可关闭的计数客户端（实现侧才有的方法）。 */
interface DisconnectableCounterClient {
  disconnect(): Promise<void>;
}

/** 客户端是否支持关闭。 */
function isDisconnectable(
  client: RedisCounterClient,
): client is RedisCounterClient & DisconnectableCounterClient {
  return typeof (client as Partial<DisconnectableCounterClient>).disconnect === "function";
}

export class RedisClientLifecycle {
  constructor(private readonly client: RedisCounterClient) {}

  /** 关闭 Redis 连接。 */
  onModuleDestroy(): void {
    if (!isDisconnectable(this.client)) {
      return;
    }
    void this.client.disconnect().catch(() => undefined);
  }
}
