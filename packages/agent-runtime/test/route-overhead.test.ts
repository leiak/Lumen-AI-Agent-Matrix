/**
 * **平台路由开销**（M2-2 / C-152 / OI-11）的测量口径测试。
 *
 * 覆盖的契约：
 *   - `docs/roadmap/milestones.md` §3.2 的 **M2-2**：平台路由开销 p99 < 50ms，
 *     口径是「**网关入站到转发出去的差值**」；
 *   - `docs/conflict-ledger.md` **C-152**：测量窗口的起点、终点与「缺省即未测量」；
 *   - `docs/open-issues.md` **OI-11**（已裁决）：候选 A 的落地细则。
 *
 * 用例编号：TC-ROUTE-OVH-1 ~ TC-ROUTE-OVH-3。
 *
 * ## 为什么这一层单独测
 *
 * 「差值算得对不对」与「差值带不带进响应」是两件事：
 * 前者是**口径**问题（算错口径，后面的压测数字全是错的），
 * 后者是**载体**问题（HTTP 层，见 `apps/api/test/runtime/route-overhead.test.ts`）。
 *
 * 这一层盯的是三条口径：
 *
 *   ① 差值 = **转发出去**的时刻 − **网关入站**的时刻；
 *   ② 这个窗口**不含**智能体自身耗时——所以数字**不随**智能体慢而变大；
 *   ③ 没有入站时刻的入口（内部发起）**不产出**这个数字，缺省**不是 `0`**。
 *
 * 第 ③ 条尤其重要：把"没测"当成"测出 0"会让 M2-2 的 p99 **凭空多出一批 0**，
 * 数字反而更好看——指标看上去达标了，实际上**一条都没测过**。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import { AgentInvocationService } from "../src/application/agent-invocation.service";
import {
  FakeCallRecordRepository,
  FakeInvocationTargetRepository,
  FakeOutboundAgentClient,
  FakeOutboundCredentialResolver,
  capabilityDeclarations,
  invocationRoute,
} from "./support/fakes";

const AGENT_ID = "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const VERSION_ID = "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 一条请求上下文（**不带** `received_at_ms` 的是"内部发起"的那种）。 */
const baseCtx: RequestContext = {
  tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  subject: "usr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  principal_type: "user",
  roles: ["invoker"],
  trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
};

/** 组装一个"原生路由 + 替身"的测试台；`now` 决定"转发出去"的时刻。 */
function buildService(now: () => number): {
  readonly service: AgentInvocationService;
  readonly client: FakeOutboundAgentClient;
} {
  const targets = new FakeInvocationTargetRepository();
  targets.candidates = { capable: [invocationRoute()], enabled_count: 1, disabled_count: 0 };
  targets.capabilities.set(VERSION_ID, capabilityDeclarations());

  const client = new FakeOutboundAgentClient();
  const service = new AgentInvocationService(
    targets,
    new FakeOutboundCredentialResolver(),
    client,
    new FakeCallRecordRepository(),
    // 第 5 个参数是 `adapted` 端口（可选）——这里用原生契约模式，传 `undefined`。
    undefined,
    now,
  );
  return { service, client };
}

describe("平台路由开销（M2-2 / C-152）", () => {
  describe("TC-ROUTE-OVH-1 差值口径", () => {
    it("route_overhead_ms = 转发出去的时刻 − 网关入站的时刻", async () => {
      const { service } = buildService(() => 1_000_050);
      const ctx: RequestContext = { ...baseCtx, received_at_ms: 1_000_000 };

      const resolved = await service.resolve(ctx, AGENT_ID, "review");
      const outcome = await service.execute(ctx, resolved, {
        capability: "review",
        input: { text: "审阅" },
        call_kind: "invoke",
      });

      expect(outcome.route_overhead_ms).toBe(50);
    });
  });

  describe("TC-ROUTE-OVH-2 未测量 ≠ 0", () => {
    it("上下文没有入站时刻 → route_overhead_ms 是 undefined，**不是 0**", async () => {
      const { service } = buildService(() => 1_000_050);
      // `baseCtx` 不带 `received_at_ms`——内部发起的入口（worker-task / 编排节点）
      // 就是这种形状：它们**没有**"网关入站"这个时刻。

      const resolved = await service.resolve(baseCtx, AGENT_ID, "review");
      const outcome = await service.execute(baseCtx, resolved, {
        capability: "review",
        input: { text: "审阅" },
        call_kind: "invoke",
      });

      expect(outcome.route_overhead_ms).toBeUndefined();
    });
  });

  describe("TC-ROUTE-OVH-3 不含智能体耗时", () => {
    it("智能体再慢，路由开销也只反映平台自己这一段", async () => {
      const { service, client } = buildService(() => 1_000_050);
      // 智能体侧耗时 5000ms。
      client.response = { ...client.response, elapsed_ms: 5_000 };
      const ctx: RequestContext = { ...baseCtx, received_at_ms: 1_000_000 };

      const resolved = await service.resolve(ctx, AGENT_ID, "review");
      const outcome = await service.execute(ctx, resolved, {
        capability: "review",
        input: { text: "审阅" },
        call_kind: "invoke",
      });

      // 取点在**转发之前**：智能体慢不改变这个数字。
      expect(outcome.route_overhead_ms).toBe(50);
      // 而端到端耗时确实把智能体那 5 秒算了进去——两个口径互不干扰。
      expect(outcome.elapsed_ms).toBeGreaterThanOrEqual(5_000);
    });
  });
});
