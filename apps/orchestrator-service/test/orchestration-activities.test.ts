/**
 * 编排 Activity 的单元测试（`createOrchestrationActivities`）。
 *
 * 覆盖的契约：
 *   - Activity 入参必须**可序列化**（纯 JSON），出参同理；
 *   - Activity 的返回值被写进事件历史，因此**可选字段缺省时不能出现 `undefined`**
 *     （展开成空对象，而不是显式塞 `undefined`）；
 *   - `prepareSubflow` 在子编排**不存在**时返回 `{found:false}`——不是抛错
 *     （子编排缺失是编排作者的问题，由工作流转成节点失败）；
 *   - 子执行的镜像行 id 由 Activity 生成（workflow 沙箱里没有 `crypto`）。
 *
 * 用例编号：TC-ORC-SVC-1 ~ TC-ORC-SVC-13。
 */

import type { AgentNodeOutcome, AgentNodeService } from "../src/application/agent-node.service";
import type { OrchestrationExecutionMirrorRepository } from "../src/application/execution-mirror.repository";
import type { OrchestrationTargetRepository } from "../src/application/orchestration-target.repository";
import { createOrchestrationActivities } from "../src/activities/orchestration-activities";
import type { OrchestrationActivityScope } from "../src/activities/orchestration-activity-types";
import { FIXTURE } from "./support/pg-fakes";

/** 一次执行的作用域（每个 Activity 都带它）。 */
const SCOPE: OrchestrationActivityScope = {
  tenant_id: FIXTURE.tenant_id,
  project_id: FIXTURE.project_id,
  environment_id: FIXTURE.environment_id,
  orchestration_id: FIXTURE.orchestration_id,
  execution_id: FIXTURE.execution_id,
  trace_id: FIXTURE.trace_id,
};

/** `agent` 节点调用的默认入参。 */
function agentInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...SCOPE,
    node_id: "n1",
    agent_name: "demo-agent",
    agent_id: undefined,
    version: undefined,
    capability: "run",
    input: { a: 1 },
    allow_dangerous: false,
    timeout_ms: undefined,
    ...overrides,
  };
}

/** 造一组 Activity 依赖（全部是行为可控的假实现）。 */
function buildDependencies(options: {
  readonly outcome?: AgentNodeOutcome;
  readonly subflow?: unknown;
  readonly subflowFound?: boolean;
}) {
  const agentCalls: unknown[] = [];
  const mirrorCalls: { method: string; args: unknown[] }[] = [];

  const agentNodes = {
    execute: async (_ctx: unknown, request: unknown, environmentId: string) => {
      agentCalls.push({ request, environmentId });
      return options.outcome ?? { status: "succeeded", output: { ok: true } };
    },
  } as unknown as AgentNodeService;

  const mirror = {
    writeNodeStates: async (...args: unknown[]) => {
      mirrorCalls.push({ method: "writeNodeStates", args });
      return true;
    },
    finish: async (...args: unknown[]) => {
      mirrorCalls.push({ method: "finish", args });
      return true;
    },
    begin: async (...args: unknown[]) => {
      mirrorCalls.push({ method: "begin", args });
    },
  } as unknown as OrchestrationExecutionMirrorRepository;

  const targets = {
    findSubflow: async () =>
      options.subflowFound === false
        ? null
        : {
            id: FIXTURE.orchestration_id,
            name: "child",
            version: "1.0.0",
            // `subflow` 显式给 `null` 也是一种"坏形状"，因此这里用 `in` 判断
            // 而不是 `??`——后者会把 `null` 当成"没给"而落回默认值。
            dsl:
              "subflow" in options
                ? options.subflow
                : { schema_version: "1.0", name: "child", nodes: [], edges: [] },
          },
  } as unknown as OrchestrationTargetRepository;

  return { deps: { agentNodes, mirror, targets }, agentCalls, mirrorCalls };
}

describe("编排 Activity", () => {
  describe("TC-ORC-SVC-1 agent 节点调用", () => {
    it("TC-ORC-SVC-1：成功时把输出原样带回（可选字段缺省时不出现在结果里）", async () => {
      const { deps, agentCalls } = buildDependencies({
        outcome: { status: "succeeded", output: { ok: true } },
      });
      const activities = createOrchestrationActivities(deps);

      const result = await activities.runAgentNode(
        agentInput() as unknown as Parameters<typeof activities.runAgentNode>[0],
      );

      expect(result).toEqual({ status: "succeeded", output: { ok: true } });
      expect(agentCalls).toHaveLength(1);
      expect((agentCalls[0] as { environmentId: string }).environmentId).toBe(
        FIXTURE.environment_id,
      );
    });

    it("TC-ORC-SVC-2：失败时带回 error_code 与 error_message", async () => {
      const { deps } = buildDependencies({
        outcome: { status: "failed", error_code: 30014, error_message: "能力未声明" },
      });
      const activities = createOrchestrationActivities(deps);

      const result = await activities.runAgentNode(
        agentInput() as unknown as Parameters<typeof activities.runAgentNode>[0],
      );

      expect(result).toEqual({
        status: "failed",
        error_code: 30014,
        error_message: "能力未声明",
      });
    });

    it("TC-ORC-SVC-3：失败但没有错误码/错误信息时，结果里不出现这两个键", async () => {
      const { deps } = buildDependencies({ outcome: { status: "failed" } });
      const activities = createOrchestrationActivities(deps);

      const result = await activities.runAgentNode(
        agentInput() as unknown as Parameters<typeof activities.runAgentNode>[0],
      );

      expect(Object.keys(result).sort()).toEqual(["status"]);
    });

    it("TC-ORC-SVC-4：成功的调用不带错误码/错误信息", async () => {
      const { deps } = buildDependencies({ outcome: { status: "succeeded", output: 1 } });
      const activities = createOrchestrationActivities(deps);

      const result = await activities.runAgentNode(
        agentInput() as unknown as Parameters<typeof activities.runAgentNode>[0],
      );

      expect(Object.keys(result).sort()).toEqual(["output", "status"]);
    });

    it("TC-ORC-SVC-5：DSL 显式指定智能体/版本/超时都透传给应用服务", async () => {
      const { deps, agentCalls } = buildDependencies({});
      const activities = createOrchestrationActivities(deps);

      await activities.runAgentNode(
        agentInput({
          agent_id: FIXTURE.agent_id,
          version: "1.0.0",
          timeout_ms: 5000,
        }) as unknown as Parameters<typeof activities.runAgentNode>[0],
      );

      expect((agentCalls[0] as { request: Record<string, unknown> }).request).toMatchObject({
        node_id: "n1",
        agent_name: "demo-agent",
        agent_id: FIXTURE.agent_id,
        version: "1.0.0",
        capability: "run",
        allow_dangerous: false,
        timeout_ms: 5000,
      });
    });
  });

  describe("TC-ORC-SVC-6 执行态镜像", () => {
    it("TC-ORC-SVC-6：节点态回写透传给镜像仓储", async () => {
      const { deps, mirrorCalls } = buildDependencies({});
      const activities = createOrchestrationActivities(deps);
      const nodeStates = [{ node_id: "n1", status: "succeeded" as const }];

      const written = await activities.writeExecutionState({
        ...SCOPE,
        node_states: nodeStates,
      });

      expect(written).toBe(true);
      expect(mirrorCalls[0]?.method).toBe("writeNodeStates");
      expect(mirrorCalls[0]?.args[1]).toBe(FIXTURE.execution_id);
    });

    it("TC-ORC-SVC-7：终态回写带上输出与错误信息", async () => {
      const { deps, mirrorCalls } = buildDependencies({});
      const activities = createOrchestrationActivities(deps);

      await activities.finishExecution({
        ...SCOPE,
        status: "failed",
        outputs: { partial: 1 },
        error_code: 30017,
        error_message: "节点超时",
        node_states: [],
        finished_at: "2026-12-24T08:00:05.000Z",
      });

      expect(mirrorCalls[0]?.method).toBe("finish");
      const payload = mirrorCalls[0]?.args[1] as Record<string, unknown>;
      expect(payload["outputs"]).toEqual({ partial: 1 });
      expect(payload["error_code"]).toBe(30017);
      expect(payload["error_message"]).toBe("节点超时");
    });

    it("TC-ORC-SVC-8：终态回写缺省输出/错误信息时不出现在载荷里", async () => {
      const { deps, mirrorCalls } = buildDependencies({});
      const activities = createOrchestrationActivities(deps);

      await activities.finishExecution({
        ...SCOPE,
        status: "completed",
        node_states: [],
        finished_at: "2026-12-24T08:00:05.000Z",
      });

      const payload = mirrorCalls[0]?.args[1] as Record<string, unknown>;
      expect(Object.keys(payload).sort()).toEqual([
        "execution_id",
        "finished_at",
        "node_states",
        "orchestration_id",
        "status",
      ]);
      expect(payload["outputs"]).toBeUndefined();
    });

    it("TC-ORC-SVC-9：建行走幂等 upsert", async () => {
      const { deps, mirrorCalls } = buildDependencies({});
      const activities = createOrchestrationActivities(deps);

      await activities.beginExecution({
        ...SCOPE,
        temporal_run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        inputs: { a: 1 },
        started_at: "2026-12-24T08:00:00.000Z",
      });

      expect(mirrorCalls[0]?.method).toBe("begin");
      expect(mirrorCalls[0]?.args[1]).toMatchObject({
        execution_id: FIXTURE.execution_id,
        orchestration_id: FIXTURE.orchestration_id,
        temporal_run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        inputs: { a: 1 },
      });
    });
  });

  describe("TC-ORC-SVC-10 子编排加载", () => {
    it("TC-ORC-SVC-10：子编排存在 → 带回 id / 版本 / schema_version / DSL / 子执行 id", async () => {
      const { deps } = buildDependencies({});
      const activities = createOrchestrationActivities(deps);

      const result = await activities.prepareSubflow({ ...SCOPE, name: "child" });

      expect(result.found).toBe(true);
      expect(result.orchestration_id).toBe(FIXTURE.orchestration_id);
      expect(result.version).toBe("1.0.0");
      expect(result.schema_version).toBe("1.0");
      expect(result.execution_id).toMatch(/^exec_[0-9A-HJKMNP-TV-Z]{26}$/);
    });

    it("TC-ORC-SVC-11：子编排不存在 → 返回 found=false（不抛错）", async () => {
      const { deps } = buildDependencies({ subflowFound: false });
      const activities = createOrchestrationActivities(deps);

      const result = await activities.prepareSubflow({ ...SCOPE, name: "child" });

      expect(result).toEqual({ found: false });
    });

    it("TC-ORC-SVC-12：DSL 里读不出 schema_version → 结果里不带这个键", async () => {
      const { deps } = buildDependencies({ subflow: { name: "child" } });
      const activities = createOrchestrationActivities(deps);

      const result = await activities.prepareSubflow({ ...SCOPE, name: "child" });

      expect(result.found).toBe(true);
      expect(result.schema_version).toBeUndefined();
      expect(Object.keys(result)).not.toContain("schema_version");
    });

    it("TC-ORC-SVC-13：DSL 根本不是对象（null / 数组 / 字符串）→ 读不出 schema_version", async () => {
      for (const dsl of [null, [], "1.0"]) {
        const { deps } = buildDependencies({ subflow: dsl });
        const activities = createOrchestrationActivities(deps);

        const result = await activities.prepareSubflow({ ...SCOPE, name: "child" });

        expect(result.found).toBe(true);
        expect(result.schema_version).toBeUndefined();
      }
    });
  });
});
