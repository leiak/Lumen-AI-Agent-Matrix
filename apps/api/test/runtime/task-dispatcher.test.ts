/**
 * 任务投递与取消投递的测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/stream-async.md` §6.2（取消传导**失败只告警不阻断**）、
 *     §7（24 小时上限）；
 *   - `docs/conflict-ledger.md` C-42（取消要传导到智能体，失败仅告警）。
 *
 * ## 为什么投递**不允许抛错**
 *
 * 受理（`options.async=true`）已经给调用方返回了 `task_id`——那是一次
 * **已经受理**的请求。此时把投递失败变成 5xx，调用方会看到"请求失败"，
 * 但任务行其实已经在库里了。契约要求：投递失败让任务停在 `pending`，
 * 由 24 小时上限兜底（I-14）。
 *
 * 用例编号：TC-DISPATCH-1 ~ TC-DISPATCH-2、TC-CANCEL-1 ~ TC-CANCEL-2。
 */

import { AgentTaskCancellationDispatcher } from "../../src/application/runtime/task-cancellation.dispatcher";
import { PollingTaskDispatcher } from "../../src/application/runtime/task-dispatcher";
import {
  FakeInvocationTargetRepository,
  FakeOutboundAgentClient,
  FakeOutboundCredentialResolver,
  FakeCallRecordRepository,
  capabilityDeclarations,
  invocationRoute,
} from "@agentvisor/agent-runtime/testing";
import { FakeTaskRepository, taskRecord } from "@agentvisor/task-runtime/testing";
import { AgentInvocationService } from "@agentvisor/agent-runtime";

describe("任务投递", () => {
  describe("TC-DISPATCH-1 唤醒轮询器", () => {
    it("投递即唤醒轮询器（不排队等待下一轮）", async () => {
      let woken = 0;
      const dispatcher = new PollingTaskDispatcher({
        wake: () => {
          woken += 1;
        },
      });

      await dispatcher.dispatch(
        {
          tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          subject: "user-1",
          principal_type: "user",
          roles: [],
          trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
        },
        "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      );

      expect(woken).toBe(1);
    });

    it("TC-DISPATCH-2 唤醒失败不抛错（任务停在 pending，由 24h 上限兜底）", async () => {
      const dispatcher = new PollingTaskDispatcher({
        wake: () => {
          throw new Error("轮询器不可用");
        },
      });

      await expect(
        dispatcher.dispatch(
          {
            tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            subject: "user-1",
            principal_type: "user",
            roles: [],
            trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
          },
          "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        ),
      ).resolves.toBeUndefined();
    });
  });
});

describe("任务取消投递", () => {
  function buildDispatcher(): {
    readonly dispatcher: AgentTaskCancellationDispatcher;
    readonly client: FakeOutboundAgentClient;
    readonly tasks: FakeTaskRepository;
  } {
    const tasks = new FakeTaskRepository();
    const client = new FakeOutboundAgentClient();
    const targets = new FakeInvocationTargetRepository();
    // 受理时选中的部署必须声明这个能力，否则解析部署会失败（`30014`）。
    targets.capabilities.set(invocationRoute().version_id, capabilityDeclarations());
    const invocation = new AgentInvocationService(
      targets,
      new FakeOutboundCredentialResolver(),
      client,
      new FakeCallRecordRepository(),
    );
    return {
      dispatcher: new AgentTaskCancellationDispatcher(tasks, invocation),
      client,
      tasks,
    };
  }

  const CTX = {
    tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    subject: "user-1",
    principal_type: "user" as const,
    roles: [],
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  };

  describe("TC-CANCEL-1 传导到智能体", () => {
    it("解析受理时的部署并投递取消", async () => {
      const { dispatcher, client, tasks } = buildDispatcher();
      await tasks.create(CTX, taskRecord({ status: "running" }));

      const delivered = await dispatcher.cancel(CTX, "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8");

      expect(delivered).toBe(true);
      expect(client.cancelRequests).toHaveLength(1);
      expect((client.cancelRequests[0] as { task_id: string }).task_id).toBe(
        "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      );
    });
  });

  describe("TC-CANCEL-2 失败只告警", () => {
    it("任务不存在 → 返回 false，不抛错", async () => {
      const { dispatcher } = buildDispatcher();

      await expect(dispatcher.cancel(CTX, "tsk_not_exists")).resolves.toBe(false);
    });

    it("上游拒绝 → 返回 false，不抛错", async () => {
      const { dispatcher, client, tasks } = buildDispatcher();
      await tasks.create(CTX, taskRecord({ status: "running" }));
      client.cancelResult = false;

      await expect(dispatcher.cancel(CTX, "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8")).resolves.toBe(false);
    });
  });
});
