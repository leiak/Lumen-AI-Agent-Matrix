/**
 * 连接池的生命周期钩子。
 *
 * 进程退出时必须**归还并关闭**连接池，否则容器停止会挂住（`docker stop` 等 10s 超时）。
 * Nest 在 `onModuleDestroy` 阶段调用它——`app.enableShutdownHooks()` 已开启。
 *
 * 与 `apps/worker-health` 的同名文件一致：`apps/` 之间**不得**互相依赖（ES-04），
 * 所以这份十几行的钩子各写一份。
 */

import type { Pool } from "pg";

export class DatabasePoolLifecycle {
  constructor(private readonly pool: Pool) {}

  /** 关闭连接池。 */
  onModuleDestroy(): void {
    void this.pool.end();
  }
}
