/**
 * 编排**执行模型**的并行聚合、失败与补偿（契约 §4 / §7）。
 *
 * `execution-model.test.ts` 测的是调度与路由；这个文件测的是**另一组会分叉的地方**：
 *
 *   - 并行的**三种聚合口径**（`collect` / `any` / 其它 → 按分支 id 组成对象）；
 *   - 并行的**失败口径**（任一分支失败即整体失败；`any` 下首个成功即成功）；
 *   - 分支的**末端节点**判定（没有末端 → 分支产出为空）；
 *   - 失败的**归并与补偿**（第一个失败节点定结论；`compensate_with` 的三种失效）；
 *   - **死节点**的剪枝（前驱落定但没有入边点亮 ⇒ `skipped`，并迭代到不动点）。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  runOrchestration,
  type OrchestrationDocument,
  type OrchestrationNode,
  type OrchestrationRunResult,
} from "../src/domain/execution";
import {
  agentNode,
  conditionNode,
  doc,
  endNode,
  fakePorts,
  parallelNode,
  stateOf,
  type FakePorts,
} from "./support/execution-fakes";

/** 并行节点的聚合口径（缺省按 `all` 处理）。 */
type Aggregation = "all" | "any" | "collect";

/** 造一份"并行 → end"的 DSL：分支成员由 `members` 给出。 */
function forkDoc(
  aggregation: Aggregation | undefined,
  branches: readonly unknown[],
  members: readonly OrchestrationNode[],
): OrchestrationDocument {
  return doc(
    [
      parallelNode("fork", {
        ...(aggregation === undefined ? {} : { aggregation }),
        parallel_branches: branches as OrchestrationNode["parallel_branches"],
      }),
      ...members,
      endNode("done", { output_map: { result: "{{ nodes.fork.output }}" } }),
    ],
    [{ from: "fork", to: "done" }],
  );
}

/** 跑一次编排（时间固定，便于断言执行态上的时刻）。 */
async function runner(
  document: OrchestrationDocument,
  ports: FakePorts,
): Promise<OrchestrationRunResult> {
  return runOrchestration(document, {}, ports, { now: () => "2026-01-01T00:00:00.000Z" });
}

/** 让指定节点失败的执行器。 */
function failingOn(nodeIds: readonly string[], errorCode: number, errorMessage: string): FakePorts {
  return fakePorts({
    executor: {
      execute: (node) =>
        nodeIds.includes(node.id)
          ? { status: "failed", error_code: errorCode, error_message: errorMessage }
          : { status: "succeeded", output: { id: node.id } },
    },
  });
}

describe("编排执行模型 · 并行与失败", () => {
  it("TC-ORC-EXEC-58：`collect` 聚合 → 输出是按分支声明顺序排列的数组", async () => {
    const ports = fakePorts();

    const result = await runner(
      forkDoc(
        "collect",
        [
          { id: "b1", nodes: ["m1"] },
          { id: "b2", nodes: ["m2"] },
        ],
        [agentNode("m1"), agentNode("m2")],
      ),
      ports,
    );

    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({ result: [{ id: "m1" }, { id: "m2" }] });
    // 分支成员只被并行节点跑过一次（顶层调度看不见它们）。
    expect(ports.executed).toEqual(["m1", "m2"]);
  });

  it("TC-ORC-EXEC-59：聚合缺省（按 `all`）→ 输出是按分支 id 组成的对象", async () => {
    const ports = fakePorts();

    const result = await runner(
      forkDoc(
        undefined,
        [
          { id: "b1", nodes: ["m1"] },
          { id: "b2", nodes: ["m2"] },
        ],
        [agentNode("m1"), agentNode("m2")],
      ),
      ports,
    );

    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({ result: { b1: { id: "m1" }, b2: { id: "m2" } } });
  });

  it("TC-ORC-EXEC-60：`any` 聚合 → 首个成功分支的结果就是并行节点的产出", async () => {
    const ports = failingOn(["m1"], ERROR_CODES.AGENT_OFFLINE, "智能体离线");

    const result = await runner(
      forkDoc(
        "any",
        [
          { id: "b1", nodes: ["m1"] },
          { id: "b2", nodes: ["m2"] },
        ],
        [agentNode("m1"), agentNode("m2")],
      ),
      ports,
    );

    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({ result: { id: "m2" } });
  });

  it("TC-ORC-EXEC-61：`any` 聚合但全部分支失败 → 整体失败（错误码取第一个失败分支）", async () => {
    const ports = failingOn(["m1", "m2"], ERROR_CODES.AGENT_OFFLINE, "智能体离线");

    const result = await runner(
      forkDoc(
        "any",
        [
          { id: "b1", nodes: ["m1"] },
          { id: "b2", nodes: ["m2"] },
        ],
        [agentNode("m1"), agentNode("m2")],
      ),
      ports,
    );

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.AGENT_OFFLINE);
    expect(result.error_message).toBe("智能体离线");
  });

  it("TC-ORC-EXEC-62：`collect` 聚合下任一分支失败 → 并行节点整体失败", async () => {
    const ports = failingOn(["m2"], ERROR_CODES.AGENT_OFFLINE, "智能体离线");

    const result = await runner(
      forkDoc(
        "collect",
        [
          { id: "b1", nodes: ["m1"] },
          { id: "b2", nodes: ["m2"] },
        ],
        [agentNode("m1"), agentNode("m2")],
      ),
      ports,
    );

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.AGENT_OFFLINE);
  });

  it("TC-ORC-EXEC-63：并行节点没有 `parallel_branches` → 没有分支可跑（`collect` 得到空数组）", async () => {
    const ports = fakePorts();

    const result = await runner(forkDoc("collect", [], []), ports);

    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({ result: [] });
  });

  it("TC-ORC-EXEC-64：`any` 聚合但**一个分支都没有** → 错误信息回落成「并行分支全部失败」", async () => {
    const ports = fakePorts();

    const result = await runner(forkDoc("any", [], []), ports);

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.INTERNAL_ERROR);
    expect(result.error_message).toBe("并行分支全部失败");
  });

  it("TC-ORC-EXEC-65：分支内部成环 → 分支没有末端节点 → 分支产出为空", async () => {
    const ports = fakePorts();

    const result = await runner(
      doc(
        [
          parallelNode("fork", {
            aggregation: "collect",
            parallel_branches: [{ id: "b1", nodes: ["m1"], edges: ["m2"] }],
          }),
          agentNode("m1"),
          agentNode("m2"),
          endNode("done", { output_map: { result: "{{ nodes.fork.output }}" } }),
        ],
        [
          { from: "m1", to: "m2" },
          { from: "m2", to: "m1" },
          { from: "fork", to: "done" },
        ],
      ),
      ports,
    );

    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({ result: [undefined] });
    // 环里的节点谁都没跑成。
    expect(stateOf(result.node_states, "m1")).toBe("skipped");
    expect(stateOf(result.node_states, "m2")).toBe("skipped");
  });

  it("TC-ORC-EXEC-66：同一批里的第一个失败节点决定整次执行的结果", async () => {
    const ports = fakePorts({
      executor: {
        execute: (node) =>
          node.id === "f1"
            ? {
                status: "failed",
                error_code: ERROR_CODES.AGENT_OFFLINE,
                error_message: "第一个失败",
              }
            : {
                status: "failed",
                error_code: ERROR_CODES.INTERNAL_ERROR,
                error_message: "第二个失败",
              },
      },
    });

    const result = await runner(doc([agentNode("f1"), agentNode("f2")]), ports);

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.AGENT_OFFLINE);
    expect(result.error_message).toBe("第一个失败");
  });

  it("TC-ORC-EXEC-67：失败节点有 `compensate_with` → 补偿节点被正常执行", async () => {
    const ports = failingOn(["boom"], ERROR_CODES.AGENT_OFFLINE, "智能体离线");

    const result = await runner(
      doc(
        [agentNode("boom", { compensate_with: "undo" }), agentNode("undo")],
        [{ from: "boom", to: "undo" }],
      ),
      ports,
    );

    expect(ports.executed).toEqual(["boom", "undo"]);
    expect(stateOf(result.node_states, "undo")).toBe("succeeded");
    expect(result.status).toBe("failed");
  });

  it("TC-ORC-EXEC-68：`compensate_with` 指向自己 → 不执行补偿", async () => {
    const ports = failingOn(["boom"], ERROR_CODES.AGENT_OFFLINE, "智能体离线");

    await runner(
      doc([agentNode("boom", { compensate_with: "boom" })], [{ from: "boom", to: "done" }]),
      ports,
    );

    expect(ports.executed).toEqual(["boom"]);
  });

  it("TC-ORC-EXEC-69：`compensate_with` 指向不存在的节点 → 不执行补偿", async () => {
    const ports = failingOn(["boom"], ERROR_CODES.AGENT_OFFLINE, "智能体离线");

    await runner(
      doc([agentNode("boom", { compensate_with: "ghost" })], [{ from: "boom", to: "done" }]),
      ports,
    );

    expect(ports.executed).toEqual(["boom"]);
  });

  it("TC-ORC-EXEC-70：失败节点没有 `compensate_with` → 不执行补偿", async () => {
    const ports = failingOn(["boom"], ERROR_CODES.AGENT_OFFLINE, "智能体离线");

    await runner(doc([agentNode("boom")]), ports);

    expect(ports.executed).toEqual(["boom"]);
  });

  it("TC-ORC-EXEC-71：失败后还没跑到的节点被标成 `skipped`", async () => {
    const ports = failingOn(["boom"], ERROR_CODES.AGENT_OFFLINE, "智能体离线");

    const result = await runner(
      doc([agentNode("boom"), agentNode("later")], [{ from: "boom", to: "later" }]),
      ports,
    );

    expect(stateOf(result.node_states, "later")).toBe("skipped");
    expect(ports.executed).toEqual(["boom"]);
  });

  it("TC-ORC-EXEC-72：执行器返回失败但**没带错误码** → 兜底 `INTERNAL_ERROR`", async () => {
    const ports = fakePorts({
      executor: { execute: () => ({ status: "failed" }) },
    });

    const result = await runner(doc([agentNode("boom")]), ports);

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.INTERNAL_ERROR);
  });

  it("TC-ORC-EXEC-73：执行器返回失败但**没带错误消息** → 兜底一句能读懂的话", async () => {
    const ports = fakePorts({
      executor: { execute: () => ({ status: "failed", error_code: ERROR_CODES.AGENT_OFFLINE }) },
    });

    const result = await runner(doc([agentNode("boom")]), ports);

    expect(result.error_code).toBe(ERROR_CODES.AGENT_OFFLINE);
    expect(result.error_message).toBe("节点执行失败");
  });

  it("TC-ORC-EXEC-74：执行器抛出 Error → 失败结论带上错误消息", async () => {
    const ports = fakePorts({
      executor: {
        execute: () => {
          throw new Error("连接池炸了");
        },
      },
    });

    const result = await runner(doc([agentNode("boom")]), ports);

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.INTERNAL_ERROR);
    expect(result.error_message).toBe("连接池炸了");
  });

  it("TC-ORC-EXEC-75：执行器抛出的不是 Error → 失败结论用字符串化的描述", async () => {
    const ports = fakePorts({
      executor: {
        execute: () => {
          // 这里故意抛**非 Error** 的值：执行模型要把异常描述成字符串，
          // 只抛 Error 的话这条分支永远走不到。
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw "裸字符串";
        },
      },
    });

    const result = await runner(doc([agentNode("boom")]), ports);

    expect(result.error_code).toBe(ERROR_CODES.INTERNAL_ERROR);
    expect(result.error_message).toBe("裸字符串");
  });

  it("TC-ORC-EXEC-76：前驱落定但没有一条入边点亮 → 节点被剪成 `skipped`", async () => {
    const ports = fakePorts({
      // 条件本身为真，且 `cases` 命中"hit" → 选中了一个图里并不存在的目标。
      evaluator: {
        evaluate: (expression) =>
          expression === "gate-expr" || expression === "hit" ? true : undefined,
      },
    });

    const result = await runner(
      doc(
        [
          // 选中了一个图里并不存在的目标 → 它的出边**一条都不亮**。
          conditionNode("gate", { expr: "gate-expr", cases: [{ when: "hit", to: "elsewhere" }] }),
          agentNode("b"),
          agentNode("c"),
        ],
        [
          { from: "gate", to: "b" },
          { from: "b", to: "c" },
        ],
      ),
      ports,
    );

    expect(stateOf(result.node_states, "b")).toBe("skipped");
    // 剪枝要迭代到不动点：死节点的下游也变死。
    expect(stateOf(result.node_states, "c")).toBe("skipped");
    expect(ports.executed).toEqual([]);
  });
});
