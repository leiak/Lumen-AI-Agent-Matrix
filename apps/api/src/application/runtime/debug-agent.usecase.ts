/**
 * 调试调用用例（`POST /v1/projects/{project_id}/agents/{agent_id}/debug`）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `debugAgent`（请求体复用 `InvokeRequest`，
 *     响应 200 + 包络）；
 *   - `docs/contracts/api-index.md` §2 第 39 行（权限点 `agent:debug`，
 *     限流维度 D1 · D2 · D6）；
 *   - `docs/security/roles-permissions.md` §3 第 39 行（**仅 dev / test**，
 *     其他环境 → `40005 ENV_FORBIDDEN`；`call_kind='debug'` 不计入 SLA）；
 *   - `docs/contracts/error-codes.yaml` `40005 ENV_FORBIDDEN`
 *     （`details.environment` 必填）；
 *   - `docs/data/database-ddl.sql` `call_records.call_kind`
 *     （CHECK 含 `debug`；表注释「`call_kind=debug` 的记录不计入 SLA 指标」）；
 *   - `docs/conflict-ledger.md` C-60（调用类型闭集）、C-141（调试闸门的落点）。
 *
 * 本文件属于 `application` 层：**不含** SQL、不含 NestJS 装饰器、
 * 不含 HTTP 客户端（工程规范 ES-10 / ES-11 / ES-12）。
 *
 * ## 为什么调试**复用**调用用例，而不是自己实现一遍
 *
 * 调试调用与普通调用在协议层是**同一种东西**：同样的能力名、同样的入参、
 * 同样的选路、同样的出向凭证解析、同样的调用记录落库。差别只有两处：
 *
 *   ① `call_kind='debug'`（写进 `call_records`，让 SLA 指标能把它排除掉）；
 *   ② **环境闸门**（只允许 dev / test）。
 *
 * 把这两点做成调用命令上的两个可选字段，而不是把整条调用链**抄一遍**——
 * 抄一遍就会立刻出现两种"出向凭证怎么解析""调用记录怎么写"，
 * 而这种漂移**不会编译报错**（C-141）。
 *
 * ## 环境闸门为什么不在用例入口
 *
 * 环境是**选路之后**才知道的：同一个智能体在 dev 与 prod 各有部署，
 * 而"这次调试会打到哪个环境"正是闸门要拦的东西。
 * 所以闸门必须落在「选路 → 调用」之间——这正是调用用例里
 * `environments` 字段被检查的位置。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { InvokeAgentUseCase, InvokeAgentResult } from "./invoke-agent.usecase";

/**
 * 允许调试的环境名。
 *
 * 取的是 `environments.name`（`dev` / `test` / `staging` / `prod`），
 * 不是 `environments.id`——环境名是**开荒时写死的四个内置值**
 * （`project.usecase.ts` 的 `DEFAULT_ENVIRONMENTS`），而 id 是 ULID。
 * 用名字判定，运维在控制台上一眼就能对上"我是不是在 prod 上乱点"。
 */
export const DEBUG_ENVIRONMENTS: readonly string[] = ["dev", "test"];

/** 调试命令。 */
export interface DebugAgentCommand {
  readonly agent_id: string;
  readonly capability: string;
  readonly input: Record<string, unknown>;
  readonly options?: {
    readonly timeout_ms?: number;
    /**
     * 异步开关——**只用于被判为非法**，永远不会被执行。
     *
     * 保留这个字段是为了让用例层能自己判"调用方是不是想要异步"，
     * 而不是依赖接口层已经拒过——用例层也可能被别的适配器直接调用。
     */
    readonly async?: boolean;
  };
}

/**
 * 调试调用用例。
 *
 * 幂等：**不接受** `Idempotency-Key`（AI-06：只有 `registerAgent` 与
 * `invokeAgent` 接受该头）。调试是**探针**——同一个探针跑两次就该跑两次，
 * 缓存住第一次的结果反而会让"改了配置再试一次"看不到变化。
 */
export class DebugAgentUseCase {
  constructor(private readonly invoke: InvokeAgentUseCase) {}

  /**
   * 执行一次调试调用。
   *
   * @throws PlatformError `10001`（异步不被接受）/ `10006` / `10007` /
   *   `20013` / `20014` / `30001` / `30006` / `30014` / `40005`。
   */
  async execute(command: DebugAgentCommand, ctx: RequestContext): Promise<InvokeAgentResult> {
    // 兜底：接口层（`parseInvokeRequest` 的 `debug` 模式）已经拒掉
    // `options.async=true`，这里再挡一次是为了让**用例层单独调用**也安全。
    if (command.options?.async === true) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "调试调用不支持异步", {
        field: "options.async",
        reason: "调试调用是同步探针",
      });
    }

    return this.invoke.execute(
      {
        agent_id: command.agent_id,
        capability: command.capability,
        input: command.input,
        options: { timeout_ms: command.options?.timeout_ms },
        call_kind: "debug",
        environments: DEBUG_ENVIRONMENTS,
      },
      ctx,
    );
  }
}
