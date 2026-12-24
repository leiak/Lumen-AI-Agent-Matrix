import { NestFactory } from "@nestjs/core";
import type { INestApplicationContext } from "@nestjs/common";
import { RunRetentionCleanupUseCase } from "@agentvisor/retention/application";

import { AppModule } from "../src/app.module";
import { RetentionCleanupRunner } from "../src/retention-cleanup.runner";

/**
 * `worker-cleanup` 的**装配冒烟**用例（`TC-RET-MOD-*`）。
 *
 * ## 为什么这个测试不连数据库
 *
 * `pg` 的连接池是**惰性**的：创建 Pool 不会建立连接，只有第一条查询才会。
 * 所以这里可以在没有数据库的环境里把整个 Nest 上下文起起来——
 * 验证的是**依赖装配图**（令牌能解析、类型对得上），
 * 而不是数据通路（那是 `packages/retention` 的单测与集成测试负责的）。
 */

/** 连接串只在**建池**时被读一次；不会真的建立连接。 */
process.env.DATABASE_URL ??= "postgres://agentvisor:agentvisor@127.0.0.1:5432/agentvisor";

/** 起一个应用上下文。 */
async function bootstrap(): Promise<INestApplicationContext> {
  return NestFactory.createApplicationContext(AppModule, { logger: false });
}

describe("worker-cleanup 装配冒烟", () => {
  it("TC-RET-MOD-4 应用上下文可启动并解析出清理用例", async () => {
    const app = await bootstrap();
    try {
      expect(app.get(RunRetentionCleanupUseCase)).toBeInstanceOf(RunRetentionCleanupUseCase);
      expect(app.get(RetentionCleanupRunner)).toBeInstanceOf(RetentionCleanupRunner);
    } finally {
      await app.close();
    }
  });

  it("TC-RET-MOD-5 应用上下文关闭时不抛异常（连接池被归还）", async () => {
    const app = await bootstrap();
    await expect(app.close()).resolves.toBeUndefined();
  });
});
