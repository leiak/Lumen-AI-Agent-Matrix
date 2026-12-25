/**
 * `@agentvisor/task-runtime` 的**公开出口**测试。
 *
 * ## 为什么单独测一个 barrel
 *
 * 这个包有**两个**使用方：`apps/api`（**受理**侧）与 `apps/worker-task`（**执行**侧）。
 * 两边走的是**同一个** barrel——如果某个导出被改名或漏掉，两个 app 会在**编译期**才炸，
 * 而它们各自单独跑测试时是绿的。
 *
 * 更要紧的是：**包的根入口此前从未被任何用例加载过**。所有用例都从子路径
 * （`@agentvisor/task-runtime/domain` / `.../application`）导入，根 barrel 成了
 * 一条**没人走过的路**——它坏掉了，测试也是绿的。所以这里把"这个包对外承诺了什么"
 * 变成一条可断言的事实（ES-82 / ES-83 要求 `exports` 与 `typesVersions` 都存在且对应，
 * 根入口的**运行时**导出面同样需要被钉住）。
 *
 * 契约依据：
 *   - [流式与异步契约 §12](../../../docs/contracts/stream-async.md)（实现落点）；
 *   - [工程规范 §2.2 / ES-95](../../../docs/engineering/engineering-standards.md)；
 *   - `docs/conflict-ledger.md` C-132。
 *
 * 用例编号：TC-TASK-PKG-1 ~ TC-TASK-PKG-6。
 */

import * as taskRuntime from "@agentvisor/task-runtime";
import * as taskRuntimeApplication from "@agentvisor/task-runtime/application";
import * as taskRuntimeDomain from "@agentvisor/task-runtime/domain";
import * as taskRuntimeInfrastructure from "@agentvisor/task-runtime/infrastructure";

describe("`@agentvisor/task-runtime` 的公开出口", () => {
  it("TC-TASK-PKG-1：状态机原语从包根导出（受理侧与执行侧共用同一份）", () => {
    expect(typeof taskRuntime.canTransition).toBe("function");
    expect(typeof taskRuntime.decideCancel).toBe("function");
    expect(typeof taskRuntime.evaluateTaskExpiry).toBe("function");
    expect(typeof taskRuntime.isTerminalStatus).toBe("function");
    expect([...taskRuntime.TERMINAL_TASK_STATUSES]).toEqual([
      "succeeded",
      "failed",
      "canceled",
      "timeout",
    ]);
  });

  it("TC-TASK-PKG-2：24 小时生命周期上限从包根导出（I-14）", () => {
    expect(taskRuntime.TASK_MAX_LIFETIME_MS).toBe(86_400_000);
  });

  it("TC-TASK-PKG-3：结果外置门槛与对象前缀从包根导出（C-56）", () => {
    expect(taskRuntime.RESULT_EXTERNALIZATION_THRESHOLD_BYTES).toBe(262_144);
    expect(taskRuntime.RESULT_OBJECT_PREFIX).toBe("agentvisor-results");
    expect(typeof taskRuntime.shouldExternalizeResult).toBe("function");
  });

  it("TC-TASK-PKG-4：应用层用例从包根导出（轮询器与执行器）", () => {
    expect(typeof taskRuntime.TaskPoller).toBe("function");
    expect(typeof taskRuntime.TaskExecutionService).toBe("function");
  });

  it("TC-TASK-PKG-5：根出口**不**含基础设施实现（纯调用方不加载 pg）", () => {
    const rootExports = Object.keys(taskRuntime);
    expect(rootExports).not.toContain("PostgresTaskRepository");
    expect(rootExports).not.toContain("S3TaskResultStore");
    expect(rootExports).not.toContain("TaskPollerScheduler");
  });

  it("TC-TASK-PKG-6：子路径入口各自可用（domain / application / infrastructure）", () => {
    expect(Object.keys(taskRuntimeDomain)).toContain("canTransition");
    expect(Object.keys(taskRuntimeApplication)).toContain("TaskPoller");
    expect(Object.keys(taskRuntimeInfrastructure)).toContain("PostgresTaskRepository");
    expect(Object.keys(taskRuntimeInfrastructure)).toContain("S3TaskResultStore");
    expect(Object.keys(taskRuntimeInfrastructure)).toContain("TaskPollerScheduler");
  });
});
