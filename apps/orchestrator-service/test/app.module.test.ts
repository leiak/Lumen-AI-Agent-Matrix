import { AppModule } from "../src/app.module";

/**
 * `agentvisor-orchestration-worker` 的模块装配冒烟测试。
 *
 * 该进程**不监听 HTTP**（用 `createApplicationContext`），
 * 因此这里只验证根模块可被 Nest 装配起来 —— 路由与用例逻辑在各应用层单测中覆盖。
 */
describe("agentvisor-orchestration-worker", () => {
  it("根模块可被装配", () => {
    expect(AppModule).toBeDefined();
  });

  it("模块元数据里没有注册 HTTP 控制器（worker 无对外接口）", () => {
    const controllers = Reflect.getMetadata("controllers", AppModule) as unknown[] | undefined;
    expect(controllers ?? []).toEqual([]);
  });
});
