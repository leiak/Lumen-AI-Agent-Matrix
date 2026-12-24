/**
 * 编排的 Temporal **Activity** 实现。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2.1（`agent` 节点的执行语义）、
 * §7（执行态镜像）、§8.2（`run` 只提交不等待）；`docs/adr/0004-temporal-as-orchestration-engine.md`
 * （平台只做定义 / 校验 / 存储 / 执行态镜像展示，执行由 Temporal 承载）。
 *
 * ## 为什么**有副作用**的活都落在 Activity 里
 *
 * Temporal 的分工是硬的：
 *
 *   - **Workflow**（`src/workflow/`）跑在受限沙箱里——只允许纯逻辑，
 *     任何一次 IO 都必须变成一次 Activity，否则历史重放会读到"今天的数据库"；
 *   - **Activity**（本文件）跑在普通 Node 进程里——可以查库、可以发 HTTP，
 *     它的**返回值**被写进事件历史，因此重放时读到的是**当时**的结果。
 *
 * 于是：`agent` 节点的能力调用、子编排的加载、执行态镜像的回写，
 * 全部是 Activity；节点调度、边点亮、表达式求值全部在 Workflow 里。
 *
 * ## Activity 的入参必须**可序列化**
 *
 * 所有入参都是**纯 JSON**（无 `Date`、无 `undefined`、无类实例）。
 * Temporal 默认的 payload 编解码器是 JSON——塞进一个 `Date` 会在
 * "调用方"与"被调方"之间静默变成字符串，两边的类型认知就此分叉。
 *
 * ## 谁建镜像行
 *
 *   - **顶层执行**：`apps/api` 在提交时建行（`run` 的响应里就要带 `execution_id`），
 *     worker 随后回写（`writeExecutionState` / `finishExecution`）；
 *   - **子编排执行**：没有 api 提交这一步——是父编排的 worker 发起子工作流，
 *     因此子执行的镜像行只能由子工作流建（`beginExecution`）。
 *
 * 顶层与子编排**走同一条** `beginExecution`：它是幂等 upsert，**不覆盖**任何
 * 已有列，所以"api 先建"与"worker 先建"两种竞态顺序收敛到同一张行。
 * 让两条路径分叉会换来一类"只在子编排场景下出现"的怪问题。
 */

import { newId } from "@agentvisor/protocol";

import type { AgentNodeService } from "../application/agent-node.service";
import type { OrchestrationExecutionMirrorRepository } from "../application/execution-mirror.repository";
import type { OrchestrationTargetRepository } from "../application/orchestration-target.repository";
import { toRequestContext } from "../application/run-scope";

import type {
  BeginExecutionInput,
  FinishExecutionInput,
  OrchestrationActivities,
  PrepareSubflowInput,
  PrepareSubflowResult,
  RunAgentNodeInput,
  RunAgentNodeResult,
  WriteExecutionStateInput,
} from "./orchestration-activity-types";

export type {
  BeginExecutionInput,
  FinishExecutionInput,
  OrchestrationActivities,
  OrchestrationAgentActivities,
  OrchestrationMirrorActivities,
  OrchestrationSubflowActivities,
  PrepareSubflowInput,
  PrepareSubflowResult,
  RunAgentNodeInput,
  RunAgentNodeResult,
  WriteExecutionStateInput,
} from "./orchestration-activity-types";

/** Activity 的依赖。 */
export interface OrchestrationActivityDependencies {
  readonly agentNodes: AgentNodeService;
  readonly mirror: OrchestrationExecutionMirrorRepository;
  readonly targets: OrchestrationTargetRepository;
}

/**
 * Activity 集合的**注入令牌**。
 *
 * `OrchestrationActivities` 是**接口**——TypeScript 的 `interface` 在编译期
 * 被擦除，不能直接当 NestJS 的注入令牌用（`@Inject(OrchestrationActivities)`
 * 会编译成 `undefined`）。所以给一个显式的字符串令牌。
 */
export const ORCHESTRATION_ACTIVITIES = "AGENTVISOR_ORCHESTRATION_ACTIVITIES";

/**
 * 装配 Activity 集合。
 *
 * Activity 是**普通函数**——Temporal 的 worker 直接调用它们，
 * 所以这里返回的是一个**对象**而不是一组导出函数：
 * worker 注册时传 `createOrchestrationActivities(deps)` 即可。
 */
export function createOrchestrationActivities(
  deps: OrchestrationActivityDependencies,
): OrchestrationActivities {
  return {
    async runAgentNode(input: RunAgentNodeInput): Promise<RunAgentNodeResult> {
      const ctx = toRequestContext(input);
      const outcome = await deps.agentNodes.execute(
        ctx,
        {
          node_id: input.node_id,
          agent_name: input.agent_name,
          agent_id: input.agent_id,
          version: input.version,
          capability: input.capability,
          input: input.input,
          allow_dangerous: input.allow_dangerous,
          timeout_ms: input.timeout_ms,
        },
        input.environment_id,
      );
      return {
        status: outcome.status,
        ...(outcome.output === undefined ? {} : { output: outcome.output }),
        ...(outcome.error_code === undefined ? {} : { error_code: outcome.error_code }),
        ...(outcome.error_message === undefined ? {} : { error_message: outcome.error_message }),
      };
    },

    async writeExecutionState(input: WriteExecutionStateInput): Promise<boolean> {
      const ctx = toRequestContext(input);
      return deps.mirror.writeNodeStates(ctx, input.execution_id, input.node_states);
    },

    async finishExecution(input: FinishExecutionInput): Promise<boolean> {
      const ctx = toRequestContext(input);
      return deps.mirror.finish(ctx, {
        execution_id: input.execution_id,
        orchestration_id: input.orchestration_id,
        status: input.status,
        ...(input.outputs === undefined ? {} : { outputs: input.outputs }),
        ...(input.error_code === undefined ? {} : { error_code: input.error_code }),
        ...(input.error_message === undefined ? {} : { error_message: input.error_message }),
        node_states: input.node_states,
        finished_at: input.finished_at,
      });
    },

    async beginExecution(input: BeginExecutionInput): Promise<void> {
      const ctx = toRequestContext(input);
      await deps.mirror.begin(ctx, {
        execution_id: input.execution_id,
        orchestration_id: input.orchestration_id,
        temporal_run_id: input.temporal_run_id,
        trace_id: input.trace_id,
        inputs: input.inputs,
        started_at: input.started_at,
      });
    },

    async prepareSubflow(input: PrepareSubflowInput): Promise<PrepareSubflowResult> {
      const ctx = toRequestContext(input);
      const definition = await deps.targets.findSubflow(ctx, input.name, input.environment_id);
      if (definition === null) {
        return { found: false };
      }
      const schemaVersion = readSchemaVersion(definition.dsl);
      return {
        found: true,
        orchestration_id: definition.id,
        version: definition.version,
        ...(schemaVersion === undefined ? {} : { schema_version: schemaVersion }),
        dsl: definition.dsl,
        // 子执行的镜像行 id 由**这里**生成：ULID 需要密码学随机源，
        // 而 workflow 沙箱里没有 `crypto`（且随机不可重放）。
        // Activity 的返回值会被写进事件历史，因此重放时读到的是同一个 id。
        execution_id: newId("execution"),
      };
    },
  };
}

/** 从 DSL 快照里读出 `schema_version`（读不到就是 `undefined`）。 */
function readSchemaVersion(dsl: unknown): string | undefined {
  if (dsl === null || typeof dsl !== "object" || Array.isArray(dsl)) {
    return undefined;
  }
  const value = (dsl as { schema_version?: unknown })["schema_version"];
  return typeof value === "string" ? value : undefined;
}
