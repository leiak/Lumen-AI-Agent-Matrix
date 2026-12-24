/**
 * 编排**执行模型**的调度与路由语义（波调度 / 边点亮 / 条件 / 变换 / 终止）。
 *
 * `execution.test.ts` 覆盖的是"读起来没歧义"的主路径；
 * 这个文件补的是**每一种会分叉的地方**——契约 §2（8 种节点）、§3（边与表达式）：
 *
 *   - 节点就绪的**三个条件**（全部前驱落定 / 至少一条入边点亮 / 没跑过）；
 *   - 边点亮的**三种口径**（无条件恒亮 / 带条件取第一条为真 / 条件节点按选中目标）；
 *   - 条件节点的**选目标口径**（`cases` 优先、全不命中不回落、`branches` 走 key）；
 *   - 变换节点的**数据源三态**（一个前驱 / 多个前驱 / 没有前驱）。
 *
 * 求值器与节点执行器都是**假的**（见 `support/execution-fakes.ts`）——
 * 本文件只测编排语义，不测表达式方言。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  runOrchestration,
  type OrchestrationDocument,
  type OrchestrationNodeState,
  type OrchestrationRunResult,
} from "../src/domain/execution";
import {
  agentNode,
  conditionNode,
  doc,
  endNode,
  fakePorts,
  stateOf,
  transformNode,
  type FakePorts,
} from "./support/execution-fakes";

/** 观察者端口（记录每一次推送的执行态）。 */
interface RecordingObserver {
  readonly published: OrchestrationNodeState[][];
  publish(states: readonly OrchestrationNodeState[]): Promise<void>;
}

/** 造一个记录型观察者。 */
function recordingObserver(): RecordingObserver {
  const published: OrchestrationNodeState[][] = [];
  return {
    published,
    publish: async (states: readonly OrchestrationNodeState[]): Promise<void> => {
      published.push([...states]);
    },
  };
}

/** 跑一次编排（时间固定，便于断言执行态上的时刻）。 */
async function runner(
  document: OrchestrationDocument,
  ports: FakePorts,
  inputs: Record<string, unknown> = {},
  observer?: RecordingObserver,
): Promise<OrchestrationRunResult> {
  return runOrchestration(document, inputs, ports, {
    now: () => "2026-01-01T00:00:00.000Z",
    ...(observer === undefined ? {} : { observer }),
  });
}

describe("编排执行模型 · 调度与路由", () => {
  it("TC-ORC-EXEC-36：没有入边的节点就是入口——它不需要被任何边点亮", async () => {
    const ports = fakePorts();

    const result = await runner(doc([agentNode("a"), agentNode("b")]), ports);

    // 两个入口节点在同一批里并发跑完。
    expect([...ports.executed].sort()).toEqual(["a", "b"]);
    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.MANIFEST_INVALID);
  });

  it("TC-ORC-EXEC-37：线性图按波推进——下一批要等上一批落定", async () => {
    const ports = fakePorts();

    await runner(
      doc(
        [agentNode("a"), agentNode("b"), agentNode("c")],
        [
          { from: "a", to: "b" },
          { from: "b", to: "c" },
        ],
      ),
      ports,
    );

    expect(ports.executed).toEqual(["a", "b", "c"]);
  });

  it("TC-ORC-EXEC-38：汇合点要等**全部**前驱落定才跑（join 语义）", async () => {
    const ports = fakePorts();

    await runner(
      doc(
        [agentNode("a"), agentNode("b"), agentNode("join")],
        [
          { from: "a", to: "join" },
          { from: "b", to: "join" },
        ],
      ),
      ports,
    );

    // a、b 同一批；join 必须等到第三批。
    expect(ports.executed.indexOf("join")).toBeGreaterThan(
      Math.max(ports.executed.indexOf("a"), ports.executed.indexOf("b")),
    );
  });

  it("TC-ORC-EXEC-39：带条件的出边按声明顺序求值，第一条为真即亮并停下", async () => {
    const ports = fakePorts({
      evaluator: {
        evaluate: (expression) => {
          if (expression === "c-false") {
            return false;
          }
          if (expression === "c-true") {
            return true;
          }
          return undefined;
        },
      },
    });

    await runner(
      doc(
        [agentNode("start"), agentNode("left"), agentNode("right"), agentNode("extra")],
        [
          { from: "start", to: "left", condition: "c-false" },
          { from: "start", to: "right", condition: "c-true" },
          { from: "start", to: "extra", condition: "c-later" },
        ],
      ),
      ports,
    );

    expect(ports.executed).toEqual(["start", "right"]);
    // 第一条为真就 break：后面的边**根本没有被求值**。
    expect(ports.evaluated).not.toContain("c-later");
  });

  it("TC-ORC-EXEC-40：无条件的出边恒亮（源节点成功就往下游流）", async () => {
    const ports = fakePorts({
      evaluator: { evaluate: () => false },
    });

    await runner(
      doc(
        [agentNode("start"), agentNode("left"), agentNode("right")],
        [
          { from: "start", to: "left" },
          { from: "start", to: "right", condition: "c-false" },
        ],
      ),
      ports,
    );

    expect(ports.executed).toEqual(["start", "left"]);
  });

  it("TC-ORC-EXEC-41：condition 节点按**选中的目标**亮边，不再看边上的条件", async () => {
    const ports = fakePorts({
      evaluator: {
        evaluate: (expression) => {
          if (expression === "hit" || expression === "gate-expr") {
            return true;
          }
          if (expression === "edge-false") {
            return false;
          }
          return undefined;
        },
      },
    });

    await runner(
      doc(
        [
          conditionNode("gate", { expr: "gate-expr", cases: [{ when: "hit", to: "yes" }] }),
          agentNode("yes"),
          agentNode("no"),
        ],
        [
          { from: "gate", to: "yes", condition: "edge-false" },
          { from: "gate", to: "no" },
        ],
      ),
      ports,
    );

    // 边上的条件是假的，但选择已经发生过了——"yes" 依然该跑。
    expect(ports.executed).toEqual(["yes"]);
  });

  it("TC-ORC-EXEC-42：`cases` 优先于 `branches`——只看 cases 的命中结果", async () => {
    const ports = fakePorts({
      evaluator: {
        evaluate: (expression) => {
          if (expression === "gate-expr") {
            return "k";
          }
          if (expression === "hit") {
            return true;
          }
          return undefined;
        },
      },
    });

    await runner(
      doc(
        [
          conditionNode("gate", {
            expr: "gate-expr",
            cases: [{ when: "hit", to: "yes" }],
            branches: { k: "no" },
          }),
          agentNode("yes"),
          agentNode("no"),
        ],
        [
          { from: "gate", to: "yes" },
          { from: "gate", to: "no" },
        ],
      ),
      ports,
    );

    // 若 `branches` 参与了判定，选中的会是 "no"。
    expect(ports.executed).toEqual(["yes"]);
  });

  it("TC-ORC-EXEC-43：`cases` 全不命中**不回落**到 `branches`", async () => {
    const ports = fakePorts({
      evaluator: {
        evaluate: (expression) => {
          if (expression === "gate-expr") {
            return "k";
          }
          if (expression === "miss") {
            return false;
          }
          return undefined;
        },
      },
    });

    const result = await runner(
      doc(
        [
          conditionNode("gate", {
            expr: "gate-expr",
            cases: [{ when: "miss", to: "yes" }],
            branches: { k: "no" },
          }),
          agentNode("yes"),
          agentNode("no"),
        ],
        [
          { from: "gate", to: "yes" },
          { from: "gate", to: "no" },
        ],
      ),
      ports,
    );

    // 契约 §3.1：出边条件全为假时该路径不再流转（不自动回落）。
    expect(ports.executed).toEqual([]);
    expect(stateOf(result.node_states, "yes")).toBe("skipped");
    expect(stateOf(result.node_states, "no")).toBe("skipped");
  });

  it("TC-ORC-EXEC-44：condition 的求值为假 → 节点自身被跳过", async () => {
    const ports = fakePorts({
      evaluator: { evaluate: () => false },
    });

    const result = await runner(
      doc(
        [conditionNode("gate", { expr: "gate-expr" }), agentNode("yes")],
        [{ from: "gate", to: "yes" }],
      ),
      ports,
    );

    expect(stateOf(result.node_states, "gate")).toBe("skipped");
    expect(stateOf(result.node_states, "yes")).toBe("skipped");
  });

  it("TC-ORC-EXEC-45：`branches` 按 key 匹配目标节点", async () => {
    const ports = fakePorts({
      evaluator: { evaluate: (expression) => (expression === "gate-expr" ? "yes" : undefined) },
    });

    await runner(
      doc(
        [
          conditionNode("gate", { expr: "gate-expr", branches: { yes: "target" } }),
          agentNode("target"),
        ],
        [{ from: "gate", to: "target" }],
      ),
      ports,
    );

    expect(ports.executed).toEqual(["target"]);
  });

  it("TC-ORC-EXEC-46：`branches` 的 key 由取值的字符串形式得到（非字符串也能匹配）", async () => {
    const ports = fakePorts({
      evaluator: { evaluate: (expression) => (expression === "gate-expr" ? 42 : undefined) },
    });

    await runner(
      doc(
        [
          conditionNode("gate", { expr: "gate-expr", branches: { 42: "target" } }),
          agentNode("target"),
        ],
        [{ from: "gate", to: "target" }],
      ),
      ports,
    );

    expect(ports.executed).toEqual(["target"]);
  });

  it("TC-ORC-EXEC-47：condition 既没有 `cases` 也没有 `branches` → 不点亮任何边", async () => {
    const ports = fakePorts({
      evaluator: { evaluate: () => true },
    });

    const result = await runner(
      doc(
        [conditionNode("gate", { expr: "gate-expr" }), agentNode("yes")],
        [{ from: "gate", to: "yes" }],
      ),
      ports,
    );

    expect(ports.executed).toEqual([]);
    expect(stateOf(result.node_states, "gate")).toBe("succeeded");
    expect(stateOf(result.node_states, "yes")).toBe("skipped");
  });

  it("TC-ORC-EXEC-48：transform 只有一个前驱 → 数据源是**那个前驱的输出**", async () => {
    const ports = fakePorts();

    await runner(doc([agentNode("p"), transformNode("t")], [{ from: "p", to: "t" }]), ports);

    expect(ports.transformed).toEqual([{ id: "p" }]);
  });

  it("TC-ORC-EXEC-49：transform 有多个前驱 → 数据源是 `{前驱id: 输出}`", async () => {
    const ports = fakePorts();

    await runner(
      doc(
        [agentNode("p1"), agentNode("p2"), transformNode("t")],
        [
          { from: "p1", to: "t" },
          { from: "p2", to: "t" },
        ],
      ),
      ports,
    );

    expect(ports.transformed).toEqual([{ p1: { id: "p1" }, p2: { id: "p2" } }]);
  });

  it("TC-ORC-EXEC-50：transform 没有前驱 → 数据源是**入口参数**", async () => {
    const ports = fakePorts();

    await runner(doc([transformNode("t")]), ports, { order_id: "A-1" });

    expect(ports.transformed).toEqual([{ order_id: "A-1" }]);
  });

  it("TC-ORC-EXEC-51：transform 的 `output_map` 生效（键由渲染结果给出）", async () => {
    const ports = fakePorts();

    await runner(
      doc(
        [agentNode("p"), transformNode("t", { output_map: { picked: "{{ nodes.p.output.id }}" } })],
        [{ from: "p", to: "t" }],
      ),
      ports,
    );

    expect(ports.rendered).toEqual(["{{ nodes.p.output.id }}"]);
  });

  it("TC-ORC-EXEC-52：`end` 没有 `output_map` → 最终输出是空对象", async () => {
    const ports = fakePorts();

    const result = await runner(doc([endNode("done")]), ports);

    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({});
  });

  it("TC-ORC-EXEC-53：多个 `end` 时，**第一个**执行的 `end` 决定最终输出", async () => {
    const ports = fakePorts();

    const result = await runner(
      doc([
        endNode("e1", { output_map: { a: "1" } }),
        // 第二个 end 的映射更多 → 渲染耗时更长，顺序不会被它抢走。
        endNode("e2", { output_map: { b: "2", c: "3" } }),
      ]),
      ports,
    );

    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({ a: "1" });
  });

  it("TC-ORC-EXEC-54：整次执行没到任何 `end` → `MANIFEST_INVALID`", async () => {
    const ports = fakePorts();

    const result = await runner(doc([agentNode("only")]), ports);

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.MANIFEST_INVALID);
    expect(result.error_message).toContain("end");
  });

  it("TC-ORC-EXEC-55：观察者能拿到每个批次的执行态镜像", async () => {
    const observer = recordingObserver();
    const ports = fakePorts();

    await runner(
      doc([agentNode("a"), endNode("done")], [{ from: "a", to: "done" }]),
      ports,
      {},
      observer,
    );

    expect(observer.published.length).toBeGreaterThan(0);
    const last = observer.published[observer.published.length - 1] ?? [];
    expect(stateOf(last, "a")).toBe("succeeded");
    expect(stateOf(last, "done")).toBe("succeeded");
  });

  it("TC-ORC-EXEC-56：文档里既没有节点也没有边 → 不炸，判为没到终止节点", async () => {
    const ports = fakePorts();
    const empty = { schema_version: "1.0", name: "test" } as unknown as OrchestrationDocument;

    const result = await runner(empty, ports);

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.MANIFEST_INVALID);
    expect(ports.executed).toEqual([]);
  });

  it("TC-ORC-EXEC-57：文档没有边 → 节点的出边集合为空（不炸）", async () => {
    const ports = fakePorts();
    const withoutEdges = {
      schema_version: "1.0",
      name: "test",
      nodes: [agentNode("solo")],
    } as unknown as OrchestrationDocument;

    const result = await runner(withoutEdges, ports);

    expect(ports.executed).toEqual(["solo"]);
    expect(stateOf(result.node_states, "solo")).toBe("succeeded");
  });
});
