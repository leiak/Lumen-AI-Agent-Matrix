import { AppModule } from "../src/app.module";
import { RetentionCleanupRunner } from "../src/retention-cleanup.runner";

/**
 * `agentvisor-worker-cleanup` 的模块装配用例（`TC-RET-MOD-*`）。
 *
 * 该进程**不监听 HTTP**（用 `createApplicationContext`），
 * 因此这里只验证根模块可被 Nest 装配起来，以及**该装的东西都装了**——
 * 路由与用例逻辑在各应用层单测中覆盖。
 */

/** 取出根模块注册的 provider 令牌。 */
function providerTokens(): unknown[] {
  const providers = Reflect.getMetadata("providers", AppModule) as unknown[] | undefined;
  return (providers ?? []).map((provider) => {
    const record = provider as { provide?: unknown };
    return record.provide;
  });
}

describe("agentvisor-worker-cleanup", () => {
  it("TC-RET-MOD-1 根模块可被装配", () => {
    expect(AppModule).toBeDefined();
  });

  it("TC-RET-MOD-2 模块元数据里没有注册 HTTP 控制器（worker 无对外接口）", () => {
    const controllers = Reflect.getMetadata("controllers", AppModule) as unknown[] | undefined;
    expect(controllers ?? []).toEqual([]);
  });

  it("TC-RET-MOD-3 装配了保留期清理用例与运行器", () => {
    const tokens = providerTokens();
    const names = tokens.map((token) => (typeof token === "function" ? token.name : String(token)));
    expect(names).toContain("PostgresRetentionSettingsRepository");
    expect(names).toContain("PostgresRetentionCleanupRepository");
    expect(names).toContain("PostgresRetentionAuditWriter");
    expect(names).toContain("PostgresTenantDirectoryRepository");
    expect(names).toContain("RunRetentionCleanupUseCase");
    expect(names).toContain(RetentionCleanupRunner.name);
  });
});
