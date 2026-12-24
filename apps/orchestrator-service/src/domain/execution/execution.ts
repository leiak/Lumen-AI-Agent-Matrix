/**
 * 编排的**节点执行模型**（纯 TypeScript，无 IO —— ES-10）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2（8 种节点）、§3（边与表达式方言）、
 * §4（并行与聚合）、§7（执行态镜像）；`docs/adr/0004-temporal-as-orchestration-engine.md`
 * （平台不自研 DAG 引擎，执行由 Temporal 承载）。
 *
 * ## 波（wave）调度
 *
 * 节点**就绪**的条件有三个，缺一不可：
 *
 *   ① 它的**全部**前驱都已经有结论（成功 / 失败 / 跳过）；
 *   ② 它**至少有一条入边被点亮**；
 *   ③ 它还没跑过。
 *
 * 条件 ① 是"汇合（join）"语义：只有所有前驱都落定，才知道有没有哪条边亮了。
 * 条件 ② 是"或"语义：多入边里只要有一条亮了，这个节点就该跑。
 *
 * 没有 ② 的节点永远不就绪——比如 `condition` 求值为假时它的出边不亮，
 * 下游节点就一直是 `pending`，最后被标成 `skipped`（编排契约 §7）。
 *
 * ## 边什么时候亮
 *
 * - **无条件出边**：源节点成功后**恒亮**；
 * - **带条件的出边**：按声明顺序求值，**第一条为真的亮**，其余不亮
 *   （编排契约 §3.1）；
 * - **`condition` 节点**：由 `cases` / `branches` 选出的目标节点决定，
 *   此时**不再看边上的 `condition`**——选择已经发生过一次了。
 *
 * ## 失败
 *
 * 第一个失败的节点决定整次执行的结果：执行其 `compensate_with` 指定的补偿节点，
 * 把还没跑的节点标成 `skipped`，整次执行 `failed`。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { isTruthy } from "../truthy";

import { planAllParallels, type ParallelBranchPlan, type ParallelPlan } from "./execution-graph";
import type {
  OrchestrationDocument,
  OrchestrationEdge,
  OrchestrationNode,
  OrchestrationNodeOutcome,
  OrchestrationNodeState,
  OrchestrationPorts,
  OrchestrationRunOptions,
  OrchestrationRunResult,
  OrchestrationScope,
} from "./execution-types";

/** 一个节点失败后的归并结果。 */
interface NodeFailure {
  readonly node_id: string;
  readonly error_code: number;
  readonly error_message: string;
}

/** 一个并行分支的执行结果。 */
interface BranchResult {
  readonly branch: ParallelBranchPlan;
  readonly failure: NodeFailure | undefined;
  readonly output: unknown;
}

/** 边是否带条件。 */
function hasCondition(edge: OrchestrationEdge): boolean {
  return typeof edge.condition === "string" && edge.condition.length > 0;
}

/**
 * 真值判定。
 *
 * 口径住在 `src/domain/truthy.ts`——条件节点、边条件、表达式求值
 * 三处共用同一份判定，不允许各写各的。
 */
export { isTruthy } from "../truthy";

/** 把异常转成一句人能看懂的描述（**不含**堆栈与敏感信息）。 */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * 执行一次编排。
 *
 * @param document DSL 快照（提交时钉进工作流入参的那一份）。
 * @param inputs   `run` 请求体里的入口参数取值。
 * @param ports    求值器 / 节点执行器 / 观察者。
 */
export async function runOrchestration(
  document: OrchestrationDocument,
  inputs: Record<string, unknown>,
  ports: OrchestrationPorts,
  options: OrchestrationRunOptions = {},
): Promise<OrchestrationRunResult> {
  const runner = new OrchestrationRunner(document, inputs, ports, options);
  return runner.run();
}

/** 编排执行器（一次运行一个实例）。 */
class OrchestrationRunner {
  private readonly states = new Map<string, OrchestrationNodeState>();
  private readonly outputs = new Map<string, unknown>();
  private readonly resolved = new Set<string>();
  private readonly activeEdges = new Set<OrchestrationEdge>();
  private readonly selectedTargets = new Map<string, string | undefined>();
  private readonly nodesById = new Map<string, OrchestrationNode>();
  private readonly parallelPlans: Map<string, ParallelPlan>;
  private readonly topNodeIds: readonly string[];
  private readonly topEdges: readonly OrchestrationEdge[];
  private readonly now: () => string;
  private finalOutputs: Record<string, unknown> | undefined;
  private failure: NodeFailure | undefined;

  constructor(
    private readonly document: OrchestrationDocument,
    private readonly inputs: Record<string, unknown>,
    private readonly ports: OrchestrationPorts,
    private readonly options: OrchestrationRunOptions,
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
    const nodes = document.nodes ?? [];
    const edges = document.edges ?? [];
    for (const node of nodes) {
      this.nodesById.set(node.id, node);
      this.states.set(node.id, { node_id: node.id, status: "pending" });
    }
    this.parallelPlans = planAllParallels(nodes, edges);
    const owned = new Set<string>();
    for (const plan of this.parallelPlans.values()) {
      for (const id of plan.ownedNodeIds) {
        owned.add(id);
      }
    }
    this.topNodeIds = nodes.map((node) => node.id).filter((id) => !owned.has(id));
    // 顶层子图的入边集合**包含**分支出口边（终点在顶层、起点在分支内）：
    // 汇合点必须等分支跑完才知道自己该不该跑。
    const topSet = new Set(this.topNodeIds);
    this.topEdges = edges.filter((edge) => topSet.has(edge.to));
  }

  /** 跑完整张图。 */
  async run(): Promise<OrchestrationRunResult> {
    const failure = await this.runSubgraph(this.topNodeIds, this.topEdges);
    if (failure !== undefined) {
      this.failure = failure;
      await this.runCompensation(failure.node_id);
    }
    this.markUnreachedSkipped();
    await this.publish();
    return this.buildResult();
  }

  /** 跑一张子图（顶层图或某个并行分支），返回让它停下来的那个失败。 */
  private async runSubgraph(
    nodeIds: readonly string[],
    edges: readonly OrchestrationEdge[],
  ): Promise<NodeFailure | undefined> {
    const pending = new Set(nodeIds.filter((id) => !this.resolved.has(id)));
    while (pending.size > 0) {
      const ready = this.selectReady(pending, edges);
      if (ready.length === 0) {
        break;
      }
      for (const id of ready) {
        pending.delete(id);
      }
      const failure = await this.runWave(ready);
      this.pruneDeadNodes(nodeIds, edges);
      if (failure !== undefined) {
        return failure;
      }
    }
    return undefined;
  }

  /**
   * 把**永远跑不到**的节点标成 `skipped` 并视为已落定。
   *
   * ## 为什么需要这一步
   *
   * 汇合点要等"全部前驱落定"才敢跑。但前驱里可能有**永远不会被点亮**的边
   * （比如 `condition` 选了另一条分支）。那个前驱不会跑、也不会落定，
   * 汇合点就会永远等下去——一次本该成功的执行被拖成死路。
   *
   * 判定很直接：**入边的来源全部落定，且没有一条入边被点亮** ⇒ 这个节点
   * 不可能被激活 ⇒ 它是死的。
   *
   * 这个判定要**迭代**到不动点：死节点会让它的下游也变成死节点。
   */
  private pruneDeadNodes(nodeIds: readonly string[], edges: readonly OrchestrationEdge[]): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const id of nodeIds) {
        if (this.resolved.has(id)) {
          continue;
        }
        const incoming = edges.filter((edge) => edge.to === id);
        if (incoming.length === 0) {
          continue;
        }
        const allSettled = incoming.every((edge) => this.resolved.has(edge.from));
        if (!allSettled) {
          continue;
        }
        if (incoming.some((edge) => this.activeEdges.has(edge))) {
          continue;
        }
        this.states.set(id, { node_id: id, status: "skipped", finished_at: this.now() });
        this.resolved.add(id);
        changed = true;
      }
    }
  }

  /** 挑出本批可以跑的节点。 */
  private selectReady(pending: ReadonlySet<string>, edges: readonly OrchestrationEdge[]): string[] {
    const ready: string[] = [];
    for (const id of pending) {
      const incoming = edges.filter((edge) => edge.to === id);
      if (incoming.length === 0) {
        ready.push(id);
        continue;
      }
      const allSettled = incoming.every((edge) => this.resolved.has(edge.from));
      if (!allSettled) {
        continue;
      }
      if (incoming.some((edge) => this.activeEdges.has(edge))) {
        ready.push(id);
      }
    }
    return ready;
  }

  /** 跑一批节点（同批并发），返回本批的第一个失败。 */
  private async runWave(ready: readonly string[]): Promise<NodeFailure | undefined> {
    const startedAt = this.now();
    for (const id of ready) {
      this.states.set(id, { node_id: id, status: "running", started_at: startedAt });
    }
    await this.publish();

    const outcomes = await Promise.all(ready.map((id) => this.executeNode(id)));
    await this.settle(ready, outcomes);
    await this.publish();

    for (let index = 0; index < ready.length; index += 1) {
      const outcome = outcomes[index];
      if (outcome !== undefined && outcome.status === "failed") {
        return this.toFailure(ready[index] ?? "", outcome);
      }
    }
    return undefined;
  }

  /** 落定一批节点的状态，并点亮它们的出边。 */
  private async settle(
    ids: readonly string[],
    outcomes: readonly OrchestrationNodeOutcome[],
  ): Promise<void> {
    const finishedAt = this.now();
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index];
      const outcome = outcomes[index];
      if (id === undefined || outcome === undefined) {
        continue;
      }
      const previous = this.states.get(id);
      this.states.set(id, {
        node_id: id,
        status: outcome.status,
        ...(previous?.started_at === undefined ? {} : { started_at: previous.started_at }),
        finished_at: finishedAt,
        ...(outcome.error_code === undefined ? {} : { error_code: outcome.error_code }),
      });
      this.outputs.set(id, outcome.output);
      this.resolved.add(id);
    }
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index];
      const outcome = outcomes[index];
      if (id === undefined || outcome === undefined || outcome.status !== "succeeded") {
        continue;
      }
      await this.activateOutgoing(id);
    }
  }

  /** 执行单个节点。 */
  private async executeNode(id: string): Promise<OrchestrationNodeOutcome> {
    const node = this.nodesById.get(id);
    if (node === undefined) {
      return {
        status: "failed",
        error_code: ERROR_CODES.INTERNAL_ERROR,
        error_message: `节点 ${id} 不在 DSL 里`,
      };
    }
    try {
      return await this.runNode(node);
    } catch (error) {
      return {
        status: "failed",
        error_code: ERROR_CODES.INTERNAL_ERROR,
        error_message: describeError(error),
      };
    }
  }

  /** 按节点类型分派。 */
  private async runNode(node: OrchestrationNode): Promise<OrchestrationNodeOutcome> {
    switch (node.type) {
      case "condition":
        return this.runCondition(node);
      case "transform":
        return this.runTransform(node);
      case "parallel":
        return this.runParallel(node);
      case "end":
        return this.runEnd(node);
      default:
        return this.runExecutorNode(node);
    }
  }

  /** 需要副作用的节点：交给节点执行器。 */
  private async runExecutorNode(node: OrchestrationNode): Promise<OrchestrationNodeOutcome> {
    const scope = this.scope();
    const inputs = await this.resolveMap(this.nodeInputMap(node), scope);
    const outcome = await this.ports.executor.execute({ node, scope, inputs });
    if (outcome.status !== "succeeded") {
      return outcome;
    }
    const output = await this.applyOutputMap(node, outcome.output, scope);
    return { ...outcome, output };
  }

  /** 条件节点：求值 → 选目标。 */
  private async runCondition(node: OrchestrationNode): Promise<OrchestrationNodeOutcome> {
    const scope = this.scope();
    const value = await this.ports.evaluator.evaluate(node.expr ?? "", scope);
    if (!isTruthy(value)) {
      return { status: "skipped" };
    }
    const target = await this.selectConditionTarget(node, scope, value);
    this.selectedTargets.set(node.id, target);
    return { status: "succeeded", output: value };
  }

  /**
   * 选条件分支的目标节点。
   *
   * `cases` **优先于** `branches`：只要 `cases` 非空，`branches` 不参与判定
   * （编排契约 §2.2）。`cases` 全不命中时**不回落**——与 §3.1
   * 「出边条件全为假时该路径不再流转（不自动回落）」同一条原则。
   */
  private async selectConditionTarget(
    node: OrchestrationNode,
    scope: OrchestrationScope,
    value: unknown,
  ): Promise<string | undefined> {
    const cases = node.cases ?? [];
    if (cases.length > 0) {
      for (const item of cases) {
        const hit = await this.ports.evaluator.evaluate(item.when, scope);
        if (isTruthy(hit)) {
          return item.to;
        }
      }
      return undefined;
    }
    const branches = node.branches ?? {};
    const key = typeof value === "string" ? value : String(value);
    return branches[key];
  }

  /** 变换节点：执行算子 → 应用 `output_map`。 */
  private async runTransform(node: OrchestrationNode): Promise<OrchestrationNodeOutcome> {
    const scope = this.scope();
    const raw = await this.ports.evaluator.applyTransform(
      node,
      scope,
      this.transformDocument(node, scope),
    );
    const output = await this.applyOutputMap(node, raw, scope);
    return { status: "succeeded", output };
  }

  /**
   * 变换节点的**数据源**。
   *
   * 契约 §2.6 说变换节点"对上游数据做提取"——"上游"就是它的**前驱节点**。
   * 契约 §4.1 的示例给了确切的形状：`rule_edge` 的 `expr` 是 `$.hit`，
   * 而 `hit` 是 `rule_check`（它的前驱）经 `output_map` 塑形后的键。
   *
   * 所以：
   *
   *   - **一个前驱** → 数据源 = 前驱的输出；
   *   - **多个前驱** → 数据源 = `{<前驱 id>: 输出}`（按 id 取，不猜顺序）；
   *   - **没有前驱** → 数据源 = 入口参数。
   */
  private transformDocument(node: OrchestrationNode, scope: OrchestrationScope): unknown {
    const incoming = (this.document.edges ?? []).filter((edge) => edge.to === node.id);
    if (incoming.length === 1) {
      const source = incoming[0]?.from;
      if (source !== undefined) {
        return this.outputs.get(source);
      }
    }
    if (incoming.length > 1) {
      const merged: Record<string, unknown> = {};
      for (const edge of incoming) {
        merged[edge.from] = this.outputs.get(edge.from);
      }
      return merged;
    }
    return scope.inputs;
  }

  /** 终止节点：产出最终输出。 */
  private async runEnd(node: OrchestrationNode): Promise<OrchestrationNodeOutcome> {
    const scope = this.scope();
    const output =
      node.output_map === undefined ? {} : await this.resolveMap(node.output_map, scope);
    if (this.finalOutputs === undefined) {
      this.finalOutputs = output;
    }
    return { status: "succeeded", output };
  }

  /** 并行节点：并发跑各分支 → 聚合。 */
  private async runParallel(node: OrchestrationNode): Promise<OrchestrationNodeOutcome> {
    const plan = this.parallelPlans.get(node.id);
    if (plan === undefined) {
      return {
        status: "failed",
        error_code: ERROR_CODES.MANIFEST_INVALID,
        error_message: `parallel 节点 ${node.id} 没有可执行的分支`,
      };
    }
    const results = await Promise.all(plan.branches.map((branch) => this.runBranch(branch)));
    return this.aggregate(node, results);
  }

  /** 跑一个并行分支（分支自己是一张子图）。 */
  private async runBranch(branch: ParallelBranchPlan): Promise<BranchResult> {
    const failure = await this.runSubgraph(branch.memberNodeIds, branch.internalEdges);
    return { branch, failure, output: this.branchOutput(branch) };
  }

  /** 分支的产出 = 分支**末端节点**的输出。 */
  private branchOutput(branch: ParallelBranchPlan): unknown {
    const terminal = this.branchTerminal(branch);
    return terminal === undefined ? undefined : this.outputs.get(terminal);
  }

  /** 分支末端 = 没有分支内出边的成员里，声明序最靠后的那个。 */
  private branchTerminal(branch: ParallelBranchPlan): string | undefined {
    const hasInternalOut = new Set(branch.internalEdges.map((edge) => edge.from));
    const terminals = branch.memberNodeIds.filter((id) => !hasInternalOut.has(id));
    return terminals.length === 0 ? undefined : terminals[terminals.length - 1];
  }

  /** 聚合各分支的结果（编排契约 §4）。 */
  private aggregate(
    node: OrchestrationNode,
    results: readonly BranchResult[],
  ): OrchestrationNodeOutcome {
    const failed = results.filter((result) => result.failure !== undefined);
    if (node.aggregation === "any") {
      const winner = results.find((result) => result.failure === undefined);
      if (winner !== undefined) {
        return { status: "succeeded", output: winner.output };
      }
      return this.parallelFailure(failed);
    }
    if (failed.length > 0) {
      return this.parallelFailure(failed);
    }
    const output =
      node.aggregation === "collect"
        ? results.map((result) => result.output)
        : Object.fromEntries(results.map((result) => [result.branch.id, result.output]));
    return { status: "succeeded", output };
  }

  /** 把分支失败归并成并行节点的失败。 */
  private parallelFailure(failed: readonly BranchResult[]): OrchestrationNodeOutcome {
    const first = failed[0]?.failure;
    return {
      status: "failed",
      error_code: first?.error_code ?? ERROR_CODES.INTERNAL_ERROR,
      error_message: first?.error_message ?? "并行分支全部失败",
    };
  }

  /** 点亮一个节点的全部出边。 */
  private async activateOutgoing(id: string): Promise<void> {
    const node = this.nodesById.get(id);
    if (node === undefined) {
      return;
    }
    const outgoing = (this.document.edges ?? []).filter((edge) => edge.from === id);
    if (node.type === "condition") {
      const target = this.selectedTargets.get(id);
      if (target === undefined) {
        return;
      }
      for (const edge of outgoing) {
        if (edge.to === target) {
          this.activeEdges.add(edge);
        }
      }
      return;
    }
    for (const edge of outgoing) {
      if (!hasCondition(edge)) {
        this.activeEdges.add(edge);
      }
    }
    const scope = this.scope();
    for (const edge of outgoing) {
      const condition = edge.condition;
      if (condition === undefined || condition.length === 0) {
        continue;
      }
      const hit = await this.ports.evaluator.evaluate(condition, scope);
      if (isTruthy(hit)) {
        this.activeEdges.add(edge);
        break;
      }
    }
  }

  /** 节点自己的入参映射（`subflow` 用它自己的 `subflow.input_map`）。 */
  private nodeInputMap(node: OrchestrationNode): Record<string, string> | undefined {
    if (node.type === "subflow") {
      return node.subflow?.input_map ?? node.input_map;
    }
    return node.input_map;
  }

  /** 应用节点的 `output_map`。 */
  private async applyOutputMap(
    node: OrchestrationNode,
    raw: unknown,
    scope: OrchestrationScope,
  ): Promise<unknown> {
    if (node.output_map === undefined) {
      return raw;
    }
    return this.resolveMap(node.output_map, { ...scope, result: raw });
  }

  /** 求值一个映射（键 → 表达式）。 */
  private async resolveMap(
    map: Record<string, string> | undefined,
    scope: OrchestrationScope,
  ): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = {};
    if (map === undefined) {
      return result;
    }
    for (const [key, text] of Object.entries(map)) {
      result[key] = await this.ports.evaluator.render(text, scope);
    }
    return result;
  }

  /**
   * 当前作用域。
   *
   * `variables` 取 DSL 的**编排级变量**（契约 §3.2），
   * `inputs` 取 `run` 请求体注入的**入口参数**——两者是不同的域，不能混用。
   */
  private scope(): OrchestrationScope {
    const nodes: Record<string, { output: unknown }> = {};
    for (const [id, output] of this.outputs) {
      nodes[id] = { output };
    }
    return { inputs: this.inputs, variables: this.document.variables ?? {}, nodes };
  }

  /** 执行失败节点的补偿。 */
  private async runCompensation(nodeId: string): Promise<void> {
    const node = this.nodesById.get(nodeId);
    const target = node?.compensate_with;
    if (target === undefined || target === nodeId) {
      return;
    }
    if (!this.nodesById.has(target)) {
      return;
    }
    const outcome = await this.executeNode(target);
    await this.settle([target], [outcome]);
    await this.publish();
  }

  /** 还没跑到的节点标成 `skipped`（编排契约 §7）。 */
  private markUnreachedSkipped(): void {
    for (const [id, state] of this.states) {
      if (state.status === "pending") {
        this.states.set(id, { ...state, status: "skipped" });
      }
    }
  }

  /** 推送一次执行态。 */
  private async publish(): Promise<void> {
    const observer = this.options.observer;
    if (observer === undefined) {
      return;
    }
    await observer.publish([...this.states.values()]);
  }

  /** 把节点结果归并成失败。 */
  private toFailure(nodeId: string, outcome: OrchestrationNodeOutcome): NodeFailure {
    return {
      node_id: nodeId,
      error_code: outcome.error_code ?? ERROR_CODES.INTERNAL_ERROR,
      error_message: outcome.error_message ?? "节点执行失败",
    };
  }

  /** 汇总最终结果。 */
  private buildResult(): OrchestrationRunResult {
    const states = [...this.states.values()];
    const failure = this.failure;
    if (failure !== undefined) {
      return {
        status: "failed",
        outputs: {},
        node_states: states,
        error_code: failure.error_code,
        error_message: failure.error_message,
      };
    }
    if (this.finalOutputs === undefined) {
      return {
        status: "failed",
        outputs: {},
        node_states: states,
        error_code: ERROR_CODES.MANIFEST_INVALID,
        error_message: "编排未到达任何终止节点（end）",
      };
    }
    return { status: "completed", outputs: this.finalOutputs, node_states: states };
  }
}
