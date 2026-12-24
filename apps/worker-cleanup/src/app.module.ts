import { Module } from "@nestjs/common";
import type { Pool } from "pg";
import { createPoolFromEnv } from "@agentvisor/db";
import { loadConfig } from "@agentvisor/config";
import { createLogger } from "@agentvisor/logger";
import { RunRetentionCleanupUseCase } from "@agentvisor/retention/application";
import {
  PostgresRetentionAuditWriter,
  PostgresRetentionCleanupRepository,
  PostgresRetentionSettingsRepository,
} from "@agentvisor/retention/infrastructure";
import { PostgresTenantDirectoryRepository } from "@agentvisor/health/infrastructure";

import { DatabasePoolLifecycle } from "./database-pool.lifecycle";
import { RetentionCleanupRunner } from "./retention-cleanup.runner";

/**
 * `worker-cleanup` 的根模块。
 *
 * 分层约束（工程规范 §2）：接口层只做路由与鉴权，用例在应用层，
 * 领域规则在 domain 层（纯 TS），外部客户端在 infrastructure 层。
 *
 * ## 这个进程是干什么的
 *
 * 它执行**平台的保留期清理作业**（`docs/security/data-retention-and-masking.md`
 * §4）：把超过保留期的数据按租户分批删掉，并为每一张被清理的表写一条审计。
 *
 * ```text
 *   读保留期策略 → 枚举租户
 *     → 逐租户：逐目标表：分批删除 → 写一条清理审计
 * ```
 *
 * ## 四条纪律落在哪
 *
 * | 纪律                                | 落点                                        |
 * | ----------------------------------- | ------------------------------------------- |
 * | **保留期不硬编码**（DM-01）          | `PostgresRetentionSettingsRepository`       |
 * | **逐租户分批 + 显式时间谓词**（DM-13/14） | `PostgresRetentionCleanupRepository`    |
 * | **零行也写审计**（DM-15）             | `RunRetentionCleanupUseCase`               |
 * | **跨租户只读租户名录**                | `PostgresTenantDirectoryRepository`         |
 *
 * ## 领域逻辑**不在**这个进程里
 *
 * 它在 `@agentvisor/retention` 包里（`apps/` 之间禁止互相依赖，ES-04；
 * 两份清理规则等于没有规则）。这个进程只负责**装配**与**触发一轮**。
 *
 * ## 它不监听 HTTP
 *
 * worker 没有对外接口：`main.ts` 用 `createApplicationContext` 起进程，
 * 生产上是 CronJob（见 `docs/engineering/deployment-topology.md`）。
 */

/** 连接池的注入令牌。 */
export const DATABASE_POOL = "AGENTVISOR_DATABASE_POOL";

/** 运行器日志的注入令牌。 */
export const RETENTION_LOGGER = "AGENTVISOR_WORKER_CLEANUP_LOGGER";

@Module({
  imports: [],
  controllers: [],
  providers: [
    // ---- 基础设施 ----
    {
      provide: DATABASE_POOL,
      useFactory: (): Pool => createPoolFromEnv("agentvisor-worker-cleanup"),
    },
    {
      provide: RETENTION_LOGGER,
      useFactory: () => createLogger({ service: "agentvisor-worker-cleanup" }),
    },

    // ---- 端口实现 ----
    {
      provide: PostgresRetentionSettingsRepository,
      useFactory: (pool: Pool): PostgresRetentionSettingsRepository =>
        new PostgresRetentionSettingsRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresRetentionCleanupRepository,
      useFactory: (pool: Pool): PostgresRetentionCleanupRepository =>
        new PostgresRetentionCleanupRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresRetentionAuditWriter,
      useFactory: (pool: Pool): PostgresRetentionAuditWriter =>
        new PostgresRetentionAuditWriter(pool),
      inject: [DATABASE_POOL],
    },
    {
      // 租户名录：跨租户只读（`tenants` 表不在 RLS 列表内）。
      // 它实现的是 `@agentvisor/retention` 的 `RetentionTenantDirectory` 端口——
      // 端口由**包**声明、实现由**应用**提供（ES-14：垂直切片之间不互相依赖）。
      provide: PostgresTenantDirectoryRepository,
      useFactory: (pool: Pool): PostgresTenantDirectoryRepository =>
        new PostgresTenantDirectoryRepository(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 用例 ----
    {
      provide: RunRetentionCleanupUseCase,
      useFactory: (
        settings: PostgresRetentionSettingsRepository,
        tenants: PostgresTenantDirectoryRepository,
        cleanup: PostgresRetentionCleanupRepository,
        audit: PostgresRetentionAuditWriter,
      ): RunRetentionCleanupUseCase => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new RunRetentionCleanupUseCase(settings, tenants, cleanup, audit, {
          batchSize: config.env.PLATFORM_RETENTION_BATCH_SIZE,
        });
      },
      inject: [
        PostgresRetentionSettingsRepository,
        PostgresTenantDirectoryRepository,
        PostgresRetentionCleanupRepository,
        PostgresRetentionAuditWriter,
      ],
    },
    {
      provide: RetentionCleanupRunner,
      useFactory: (
        cleanup: RunRetentionCleanupUseCase,
        logger: ReturnType<typeof createLogger>,
      ): RetentionCleanupRunner => new RetentionCleanupRunner(cleanup, logger),
      inject: [RunRetentionCleanupUseCase, RETENTION_LOGGER],
    },

    // ---- 生命周期 ----
    {
      provide: DatabasePoolLifecycle,
      useFactory: (pool: Pool): DatabasePoolLifecycle => new DatabasePoolLifecycle(pool),
      inject: [DATABASE_POOL],
    },
  ],
})
export class AppModule {}
