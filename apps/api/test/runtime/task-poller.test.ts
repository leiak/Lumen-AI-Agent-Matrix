/**
 * 异步任务轮询器的测试。
 *
 * 覆盖的契约：
 *   - `docs/engineering/deployment-topology.md` §1（本地由 **api 进程内**的
 *     轮询器执行异步任务；生产由 `worker-task` 承担，api 侧关闭）；
 *   - `docs/contracts/stream-async.md` §7（24 小时上限由轮询器兜底）；
 *   - `docs/domain/tenancy-isolation.md` §3（跨租户只经由**租户名录**，
 *     逐租户建立上下文后再操作）；
 *   - `docs/conflict-ledger.md` C-109（执行目标锁定受理时的部署）。
 *
 * ## 为什么轮询器是**跨租户**的
 *
 * 任务表按 `tenant_id` 隔离（ES-56），一个只带单个 `app.tenant_id` 的连接
 * 看不见别的租户的行。要执行**所有**租户的任务，只能先读租户名录
 * （`tenants` 表不在 RLS 列表内），再**逐个租户**建立上下文去取任务——
 * 而不是一条不带 `tenant_id` 的 `SELECT`。
 *
 * 用例编号：TC-POLLER-1 ~ TC-POLLER-4。
 */

import { TaskPoller } from "../../src/application/runtime/task-poller";
import {
  FakeTaskExecutor,
  FakeTaskRepository,
  FakeTenantDirectory,
  taskRecord,
} from "../support/runtime-fakes";

const TENANT_A = "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const TENANT_B = "tnt_2K8QF3M5T7X9B1C3D5F7H9J2M4";

describe("异步任务轮询器", () => {
  let directory: FakeTenantDirectory;
  let tasks: FakeTaskRepository;
  let executor: FakeTaskExecutor;
  let poller: TaskPoller;

  beforeEach(() => {
    directory = new FakeTenantDirectory([TENANT_A, TENANT_B]);
    tasks = new FakeTaskRepository();
    executor = new FakeTaskExecutor();
    poller = new TaskPoller(directory, tasks, executor, { batchSize: 10 });
  });

  describe("TC-POLLER-1 跨租户枚举", () => {
    it("先读租户名录，再逐租户取 pending 任务", async () => {
      tasks.pendingByTenant.set(TENANT_A, [taskRecord({ task_id: "tsk_a1", tenant_id: TENANT_A })]);

      const outcome = await poller.pollOnce();

      expect(directory.seen).toHaveLength(1);
      // 枚举用的上下文必须是 internal 主体（租户名录只允许内部主体读）。
      expect(directory.seen[0]?.principal_type).toBe("internal");
      expect(outcome.tenants).toBe(2);
      expect(outcome.picked).toBe(1);
    });

    it("取任务时按租户过滤，不跨租户取", async () => {
      tasks.pendingByTenant.set(TENANT_A, [taskRecord({ task_id: "tsk_a1", tenant_id: TENANT_A })]);
      tasks.pendingByTenant.set(TENANT_B, [taskRecord({ task_id: "tsk_b1", tenant_id: TENANT_B })]);

      await poller.pollOnce();

      // 每个租户各查一次，且查询上下文带对应的 tenant_id。
      expect(tasks.listPendingCalls.map((call) => call.ctx.tenant_id)).toEqual([
        TENANT_A,
        TENANT_B,
      ]);
      expect(tasks.listPendingCalls.map((call) => call.limit)).toEqual([10, 10]);
    });
  });

  describe("TC-POLLER-2 执行上下文", () => {
    it("执行时的上下文带租户与**任务自己的**项目", async () => {
      tasks.pendingByTenant.set(TENANT_A, [
        taskRecord({
          task_id: "tsk_a1",
          tenant_id: TENANT_A,
          project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        }),
      ]);

      await poller.pollOnce();

      const call = executor.calls[0];
      expect(call?.ctx.tenant_id).toBe(TENANT_A);
      expect(call?.ctx.project_id).toBe("prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(call?.taskId).toBe("tsk_a1");
    });
  });

  describe("TC-POLLER-3 失败隔离", () => {
    it("一个租户取任务失败不影响其它租户", async () => {
      tasks.listPendingError.set(TENANT_A, new Error("租户 A 的连接断了"));
      tasks.pendingByTenant.set(TENANT_B, [taskRecord({ task_id: "tsk_b1", tenant_id: TENANT_B })]);

      const outcome = await poller.pollOnce();

      expect(outcome.picked).toBe(1);
      expect(outcome.executed).toBe(1);
      expect(outcome.failed).toBe(0);
    });

    it("单个任务执行失败不影响同批的其它任务", async () => {
      tasks.pendingByTenant.set(TENANT_A, [
        taskRecord({ task_id: "tsk_bad", tenant_id: TENANT_A }),
        taskRecord({ task_id: "tsk_ok", tenant_id: TENANT_A }),
      ]);
      executor.failures.set("tsk_bad", new Error("执行炸了"));

      const outcome = await poller.pollOnce();

      expect(outcome.picked).toBe(2);
      expect(outcome.failed).toBe(1);
      expect(outcome.executed).toBe(1);
    });
  });

  describe("TC-POLLER-4 统计口径", () => {
    it("乐观锁未命中（executed=false）算跳过，不算失败", async () => {
      tasks.pendingByTenant.set(TENANT_A, [taskRecord({ task_id: "tsk_a1", tenant_id: TENANT_A })]);
      executor.skipped.add("tsk_a1");

      const outcome = await poller.pollOnce();

      expect(outcome.picked).toBe(1);
      expect(outcome.executed).toBe(0);
      expect(outcome.skipped).toBe(1);
      expect(outcome.failed).toBe(0);
    });
  });
});
