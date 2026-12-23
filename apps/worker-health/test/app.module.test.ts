import { AppModule, DATABASE_POOL } from "../src/app.module";
import { HealthEvaluatorScheduler } from "../src/health-evaluator.scheduler";
import { ProbeScheduler } from "../src/probe-scheduler";

/**
 * `agentvisor-worker-health` 的模块装配冒烟测试。
 *
 * 该进程**不监听 HTTP**（用 `createApplicationContext`），
 * 因此这里只验证根模块可被 Nest 装配起来 —— 路由与用例逻辑在各应用层单测中覆盖。
 */
describe("agentvisor-worker-health", () => {
  it("根模块可被装配", () => {
    expect(AppModule).toBeDefined();
  });

  it("模块元数据里没有注册 HTTP 控制器（worker 无对外接口）", () => {
    const controllers = Reflect.getMetadata("controllers", AppModule) as unknown[] | undefined;
    expect(controllers ?? []).toEqual([]);
  });

  it("装配里有调度器——没有它，worker 就是一个什么都不干的进程", () => {
    const providers = Reflect.getMetadata("providers", AppModule) as
      { provide: unknown }[] | undefined;
    const tokens = (providers ?? []).map((provider) => provider.provide);
    expect(tokens).toContain(HealthEvaluatorScheduler);
    expect(tokens).toContain(DATABASE_POOL);
  });

  it("装配里有探测调度器——没有它，第三条证据路径（probe）永远不会产生证据", () => {
    const providers = Reflect.getMetadata("providers", AppModule) as
      { provide: unknown }[] | undefined;
    const tokens = (providers ?? []).map((provider) => provider.provide);
    expect(tokens).toContain(ProbeScheduler);
  });
});
