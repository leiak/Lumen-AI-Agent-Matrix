/**
 * 编排**执行模型**的节点分派与入参/出参映射（契约 §2.7 `subflow`、§3.4 映射）。
 *
 * `execution-model.test.ts` 测调度与路由、`execution-model-parallel.test.ts`
 * 测并行与失败；这个文件补的是**节点这一层**的分叉：
 *
 *   - 有副作用的节点（`agent` / `subflow` / …）走**节点执行器端口**，
 *     `condition` / `transform` / `parallel` / `end` 不走；
 *   - 节点入参来自 `input_map`——但 `subflow` 节点用**自己的** `subflow.input_map`；
 *   - 节点出参经过 `output_map` 塑形。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  runOrchestration,
  type OrchestrationDocument,
  type OrchestrationRunResult,
} from "../src/domain/execution";
import {
  agentNode,
  doc,
  endNode,
  fakePorts,
  subflowNode,
  type FakePorts,
} from "./support/execution-fakes";

/** 跑一次编排（时间固定，便于断言执行态上的时刻）。 */
async function runner(
  document: OrchestrationDocument,
  ports: FakePorts,
  inputs: Record<string, unknown> = {},
): Promise<OrchestrationRunResult> {
  return runOrchestration(document, inputs, ports, { now: () => "2026-01-01T00:00:00.000Z" });
}

describe("编排执行模型 · 节点分派与映射", () => {
  it("TC-ORC-EXEC-77：`subflow` 节点用**自己的** `subflow.input_map` 组装入参", async () => {
    const ports = fakePorts();

    await runner(
      doc([subflowNode("child", { subflow: { name: "child-flow", input_map: { a: "1" } } })]),
      ports,
    );

    expect(ports.executedInputs).toEqual([{ a: "1" }]);
  });

  it("TC-ORC-EXEC-78：`subflow` 节点没有 `subflow.input_map` → 退回节点的 `input_map`", async () => {
    const ports = fakePorts();

    await runner(doc([subflowNode("child", { input_map: { b: "2" } })]), ports);

    expect(ports.executedInputs).toEqual([{ b: "2" }]);
  });

  it("TC-ORC-EXEC-79：普通节点用自己的 `input_map` 组装入参", async () => {
    const ports = fakePorts();

    await runner(doc([agentNode("worker", { input_map: { c: "3" } })]), ports);

    expect(ports.executedInputs).toEqual([{ c: "3" }]);
  });

  it("TC-ORC-EXEC-80：节点没有 `input_map` → 入参是空对象（不是 `undefined`）", async () => {
    const ports = fakePorts();

    await runner(doc([agentNode("worker")]), ports);

    expect(ports.executedInputs).toEqual([{}]);
  });

  it("TC-ORC-EXEC-81：执行器节点的 `output_map` 生效（出参被塑形）", async () => {
    const ports = fakePorts();

    const result = await runner(
      doc(
        [
          agentNode("worker", { output_map: { picked: "{{ inputs.orig }}" } }),
          endNode("done", { output_map: { value: "{{ nodes.worker.output.picked }}" } }),
        ],
        [{ from: "worker", to: "done" }],
      ),
      ports,
      { orig: "hello" },
    );

    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({ value: "hello" });
  });

  it("TC-ORC-EXEC-82：`condition` / `transform` / `end` 不经过节点执行器端口", async () => {
    const ports = fakePorts();

    const result = await runner(
      doc([
        {
          id: "gate",
          type: "condition",
          expr: "true",
          cases: [{ when: "true", to: "t" }],
        },
        { id: "t", type: "transform" },
        { id: "done", type: "end" },
      ]),
      ports,
    );

    // 只有"有副作用"的节点才会走到执行器端口——这里一个都没有。
    expect(ports.executed).toEqual([]);
    expect(result.status).toBe("completed");
  });

  it("TC-ORC-EXEC-83：节点执行器返回失败 → 整次执行失败，错误码原样带回", async () => {
    const ports = fakePorts({
      executor: {
        execute: () => ({
          status: "failed",
          error_code: ERROR_CODES.AGENT_OFFLINE,
          error_message: "智能体离线",
        }),
      },
    });

    const result = await runner(doc([agentNode("worker")]), ports);

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.AGENT_OFFLINE);
    expect(result.error_message).toBe("智能体离线");
  });
});
