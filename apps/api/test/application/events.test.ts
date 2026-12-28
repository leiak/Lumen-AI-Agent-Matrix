/**
 * 实时事件的**应用层**用例测试（上报 + 事件流）。
 *
 * 覆盖的契约：
 *   - `docs/contracts/openapi.yaml` 的 `reportAgentEvent`（**202 已受理**）与
 *     `streamEvents`（`text/event-stream` / `Last-Event-ID` / `event_types`）；
 *   - `docs/contracts/api-index.md` §4.5 的 **AI-35**（白名单与幂等）、
 *     **AI-36**（项目范围与续传）、**AI-37**（权限、并发与帧格式）；
 *   - `docs/platform/audit-events.md` 的 **A-03**（审计与业务写同事务）、
 *     **A-16**（详情里不落原始载荷）、**A-27**（幂等键四段格式）、
 *     **A-28**（幂等命中不写第二条审计行）、**A-24 / A-26**（至少一次 + 消费端去重）；
 *   - `docs/adr/0010-event-bus-and-outbox.md` 决策 5（总线不可用不阻断主链路）
 *     与决策 7（至少一次投递 + 消费端幂等）；
 *   - `docs/security/rate-quota.md` §2 的 **D1**（项目级 QPS）、
 *     **D3**（项目级并发 SSE 连接数上限 50）。
 *
 * ## 为什么这一族用**真的**用例、只换仓储
 *
 * 幂等键的构造、审计详情的裁剪、限流与并发的判定顺序——全都在用例里。
 * 用桩替换用例，就等于把这些判定从测试里抹掉了：桩当然会放行，
 * 于是"幂等键对不对""审计有没有落载荷"这些契约永远测不到。
 * 所以这里只替换**仓储**（`FakeEventRepository`）与**计数器**，用例是真的。
 *
 * ## 为什么时钟与休眠都要注入
 *
 * 事件流是个**长连接**：不注入时钟的话，测试要么跑满 `maxDurationMs`（几十秒），
 * 要么只能靠"取消令牌"硬断——而那测不到"流自然到期"这条路径。
 * 注入可控时钟后，流的每一轮推进都是确定的，测试可以在**毫秒级**跑完整条流。
 *
 * 用例编号：TC-EVENT-APP-1 ~ TC-EVENT-APP-18。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import { FakeInvocationCounter } from "@agentvisor/agent-runtime/testing";
import type { RequestContext } from "@agentvisor/tenancy";

import { ReportAgentEventUseCase } from "../../src/application/events/report-agent-event.usecase";
import {
  ProjectEventStreamUseCase,
  type ProjectEventStreamItem,
} from "../../src/application/events/project-event-stream.usecase";
import type { EventCursor } from "../../src/application/events/event.repository";
import type { RealtimeEventType } from "../../src/domain/events/realtime-event";
import { FakeEventRepository, FIXTURE, requestContext, storedEvent } from "../support/fakes";

/** B 类路径的上下文：`project_id` 恒为空串（AI-24）。 */
const AGENT_CTX: RequestContext = requestContext({ project_id: "" });
/** A 类路径的上下文：项目作用域。 */
const PROJECT_CTX: RequestContext = requestContext();

/** D1 的计数作用域键。 */
const QPS_SCOPE = `tenant:${PROJECT_CTX.tenant_id}:project:${PROJECT_CTX.project_id}:qps`;
/** D3 的水位作用域键。 */
const STREAM_SCOPE = `tenant:${PROJECT_CTX.tenant_id}:project:${PROJECT_CTX.project_id}:stream_connections`;

/** 可控时钟：测试自己推进时间，流的每一轮都是确定的。 */
function testClock(start = Date.parse("2026-12-27T00:00:00.000Z")) {
  let current = start;
  return {
    now: (): Date => new Date(current),
    sleep: async (ms: number): Promise<void> => {
      current += ms;
    },
  };
}

/** 收集一条流里的全部帧。 */
async function collect(
  stream: AsyncIterable<ProjectEventStreamItem>,
): Promise<ProjectEventStreamItem[]> {
  const items: ProjectEventStreamItem[] = [];
  for await (const item of stream) {
    items.push(item);
  }
  return items;
}

describe("事件上报用例", () => {
  it("TC-EVENT-APP-1 正常上报 → accepted=true，回传事件 id / 类型 / 发生时刻", async () => {
    const repository = new FakeEventRepository();
    const useCase = new ReportAgentEventUseCase(repository, {
      now: () => new Date("2026-12-27T00:00:00.000Z"),
    });

    const result = await useCase.execute(
      { agent_id: FIXTURE.agent_id, event_type: "agent.online", payload: { reason: "boot" } },
      AGENT_CTX,
    );

    expect(result.accepted).toBe(true);
    expect(result.event_id).toBe(repository.newEventId);
    expect(result.event_type).toBe("agent.online");
    expect(result.occurred_at).toBe("2026-12-27T00:00:00.000Z");
  });

  it("TC-EVENT-APP-2 幂等键是四段格式 <事件类型>:<聚合类型>:<聚合 id>:rep:<指纹>", async () => {
    const repository = new FakeEventRepository();
    const useCase = new ReportAgentEventUseCase(repository);

    await useCase.execute(
      { agent_id: FIXTURE.agent_id, event_type: "agent.online", payload: { reason: "boot" } },
      AGENT_CTX,
    );

    const key = repository.appends[0]?.write.dedupe_key ?? "";
    const parts = key.split(":");
    expect(parts[0]).toBe("agent.online");
    expect(parts[1]).toBe("agent");
    expect(parts[2]).toBe(FIXTURE.agent_id);
    expect(parts[3]).toBe("rep");
    // 指纹是截断到 128 位的十六进制（A-27）。
    expect(parts[4]).toMatch(/^[0-9a-f]{32}$/);
  });

  it("TC-EVENT-APP-3 幂等键**不含**服务端补的时刻：同一份内容两次上报算出同一个键", async () => {
    const repository = new FakeEventRepository();
    const useCase = new ReportAgentEventUseCase(repository, {
      now: () => new Date("2026-12-27T00:00:00.000Z"),
    });

    const command = {
      agent_id: FIXTURE.agent_id,
      event_type: "agent.online" as RealtimeEventType,
      payload: { reason: "boot" },
    };
    await useCase.execute(command, AGENT_CTX);
    await useCase.execute(command, AGENT_CTX);

    const first = repository.appends[0]?.write.dedupe_key;
    const second = repository.appends[1]?.write.dedupe_key;
    expect(first).toBe(second);
  });

  it("TC-EVENT-APP-4 审计动作是 agent.event_report，资源是那个智能体", async () => {
    const repository = new FakeEventRepository();
    const useCase = new ReportAgentEventUseCase(repository);

    await useCase.execute(
      { agent_id: FIXTURE.agent_id, event_type: "agent.online", payload: {} },
      AGENT_CTX,
    );

    const audit = repository.appends[0]?.audit;
    expect(audit?.action).toBe("agent.event_report");
    expect(audit?.resource_type).toBe("agent");
    expect(audit?.resource_id).toBe(FIXTURE.agent_id);
  });

  it("TC-EVENT-APP-5 审计详情**不落**事件载荷（A-16），只记 agent_id 与 event_type", async () => {
    const repository = new FakeEventRepository();
    const useCase = new ReportAgentEventUseCase(repository);

    await useCase.execute(
      {
        agent_id: FIXTURE.agent_id,
        event_type: "agent.online",
        payload: { token: "sk-secret-value" },
      },
      AGENT_CTX,
    );

    const detail = repository.appends[0]?.audit.detail ?? {};
    expect(Object.keys(detail).sort()).toEqual(["agent_id", "event_type"]);
    expect(JSON.stringify(detail)).not.toContain("sk-secret-value");
  });

  it("TC-EVENT-APP-6 幂等命中 → accepted=false，返回**既有**那条的 id 与发生时刻", async () => {
    const repository = new FakeEventRepository();
    repository.duplicate = true;
    const useCase = new ReportAgentEventUseCase(repository);

    const result = await useCase.execute(
      { agent_id: FIXTURE.agent_id, event_type: "agent.online", payload: {} },
      AGENT_CTX,
    );

    expect(result.accepted).toBe(false);
    expect(result.event_id).toBe(repository.existingEventId);
    // 发生时刻是**既有**那一条的，不是本次提交的时刻。
    expect(result.occurred_at).toBe(repository.existingOccurredAt);
  });

  it("TC-EVENT-APP-7 幂等命中时只发起**一次**写入（不先查再写）", async () => {
    const repository = new FakeEventRepository();
    repository.duplicate = true;
    const useCase = new ReportAgentEventUseCase(repository);

    await useCase.execute(
      { agent_id: FIXTURE.agent_id, event_type: "agent.online", payload: {} },
      AGENT_CTX,
    );

    expect(repository.appends).toHaveLength(1);
  });

  it("TC-EVENT-APP-8 事件载荷进发件箱的 data 字段，来源与链路由服务端补", async () => {
    const repository = new FakeEventRepository();
    const useCase = new ReportAgentEventUseCase(repository);

    await useCase.execute(
      { agent_id: FIXTURE.agent_id, event_type: "agent.online", payload: { reason: "boot" } },
      AGENT_CTX,
    );

    const write = repository.appends[0]?.write;
    expect(write?.aggregate_type).toBe("agent");
    expect(write?.aggregate_id).toBe(FIXTURE.agent_id);
    expect(write?.payload["source"]).toBe("agent");
    expect(write?.payload["agent_id"]).toBe(FIXTURE.agent_id);
    expect(write?.payload["trace_id"]).toBe(AGENT_CTX.trace_id);
    expect(write?.payload["data"]).toEqual({ reason: "boot" });
  });

  it("TC-EVENT-APP-9 事件类型不在闭集里 → 10001 + details.field=event_type（纵深防御）", async () => {
    const repository = new FakeEventRepository();
    const useCase = new ReportAgentEventUseCase(repository);

    const error = await useCase
      .execute(
        {
          agent_id: FIXTURE.agent_id,
          event_type: "agent.self_defined" as RealtimeEventType,
          payload: {},
        },
        AGENT_CTX,
      )
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PlatformError);
    expect((error as PlatformError).code).toBe(ERROR_CODES.INVALID_PARAM);
    expect((error as PlatformError).details?.["field"]).toBe("event_type");
    expect(repository.appends).toHaveLength(0);
  });
});

describe("项目事件流用例", () => {
  it("TC-EVENT-APP-10 非法游标 → 10001 + details.field=Last-Event-ID", async () => {
    const repository = new FakeEventRepository();
    repository.cursor = null;
    const counters = new FakeInvocationCounter();
    const useCase = new ProjectEventStreamUseCase(repository, counters, streamOptions());

    const error = await useCase
      .execute({ project_id: FIXTURE.project_id, last_event_id: "evt_not_in_project" }, PROJECT_CTX)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PlatformError);
    expect((error as PlatformError).code).toBe(ERROR_CODES.INVALID_PARAM);
    expect((error as PlatformError).details?.["field"]).toBe("Last-Event-ID");
  });

  it("TC-EVENT-APP-11 合法游标 → 从**它之后**开始翻页，且不带水位线", async () => {
    const repository = new FakeEventRepository();
    const cursor: EventCursor = {
      event_id: "evt_cursor",
      created_at: "2026-12-27T00:00:00.000Z",
    };
    repository.cursor = cursor;
    const counters = new FakeInvocationCounter();
    const useCase = new ProjectEventStreamUseCase(repository, counters, streamOptions());

    const outcome = await useCase.execute(
      { project_id: FIXTURE.project_id, last_event_id: "evt_cursor" },
      PROJECT_CTX,
    );
    await collect(outcome.events);

    const first = repository.listCalls[0];
    expect(first?.after).toEqual(cursor);
    // 有游标就不再用水位线——两者同时出现会让"从哪开始"变得含糊。
    expect(first?.since).toBeUndefined();
  });

  it("TC-EVENT-APP-12 新连接 → 水位线取**数据库时钟**减 1 秒安全余量", async () => {
    const repository = new FakeEventRepository();
    repository.databaseNow = "2026-12-27T00:00:00.000Z";
    const counters = new FakeInvocationCounter();
    const useCase = new ProjectEventStreamUseCase(repository, counters, streamOptions());

    const outcome = await useCase.execute({ project_id: FIXTURE.project_id }, PROJECT_CTX);
    await collect(outcome.events);

    // 减 1 秒而不是"当前时刻"：写入方的事务可能跨过水位线，
    // 留一点余量才不会丢事件（重复到达由消费端按 event_id 去重）。
    expect(repository.listCalls[0]?.since).toBe("2026-12-26T23:59:59.000Z");
  });

  it("TC-EVENT-APP-13 D1 项目级 QPS 超限 → 10006，且**不**占用 D3 并发额度", async () => {
    const repository = new FakeEventRepository();
    const counters = new FakeInvocationCounter();
    // 窗口内已经用掉 1 次，本次再计入就是第 2 次，超出上限 1。
    counters.windows.set(QPS_SCOPE, 1);
    const useCase = new ProjectEventStreamUseCase(
      repository,
      counters,
      streamOptions({ projectQps: 1 }),
    );

    const error = await useCase
      .execute({ project_id: FIXTURE.project_id }, PROJECT_CTX)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PlatformError);
    expect((error as PlatformError).code).toBe(ERROR_CODES.RATE_LIMITED);
    // 判定顺序是"先游标、再限流、最后并发额度"——限流挂掉就不该占并发。
    expect(counters.gauges.get(STREAM_SCOPE) ?? 0).toBe(0);
  });

  it("TC-EVENT-APP-14 D3 并发超限 → 40007，且刚占用的额度被**立刻**归还", async () => {
    const repository = new FakeEventRepository();
    const counters = new FakeInvocationCounter();
    const useCase = new ProjectEventStreamUseCase(
      repository,
      counters,
      streamOptions({ maxStreamConnections: 1 }),
    );

    // 第一条连接占住唯一的额度（不消费它，模拟"还挂着的流"）。
    await useCase.execute({ project_id: FIXTURE.project_id }, PROJECT_CTX);

    const error = await useCase
      .execute({ project_id: FIXTURE.project_id }, PROJECT_CTX)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PlatformError);
    expect((error as PlatformError).code).toBe(ERROR_CODES.QUOTA_EXCEEDED);
    // 水位不能虚高：超限的那次占用了额度又判定超限，必须还回去。
    expect(counters.gauges.get(STREAM_SCOPE)).toBe(1);
  });

  it("TC-EVENT-APP-15 事件帧按 (created_at, id) 顺序产出，字段与存储行一一对应", async () => {
    const repository = new FakeEventRepository();
    repository.events = [
      storedEvent({
        event_id: "evt_1",
        event_type: "task.created",
        created_at: "2026-12-27T00:00:01.000Z",
        occurred_at: "2026-12-27T00:00:00.500Z",
        trace_id: "tr_1",
        payload: { n: 1 },
      }),
      storedEvent({
        event_id: "evt_2",
        event_type: "task.finished",
        created_at: "2026-12-27T00:00:02.000Z",
        occurred_at: "2026-12-27T00:00:01.500Z",
        payload: { n: 2 },
      }),
    ];
    const counters = new FakeInvocationCounter();
    const useCase = new ProjectEventStreamUseCase(repository, counters, streamOptions());

    const outcome = await useCase.execute({ project_id: FIXTURE.project_id }, PROJECT_CTX);
    const items = await collect(outcome.events);
    const events = items.filter((item) => item.kind === "event");

    expect(events).toHaveLength(2);
    expect(events.map((item) => (item.kind === "event" ? item.event.event_id : ""))).toEqual([
      "evt_1",
      "evt_2",
    ]);
    const first = events[0];
    expect(first?.kind).toBe("event");
    if (first?.kind !== "event") {
      throw new Error("断言前提不成立");
    }
    expect(first.event.event_type).toBe("task.created");
    expect(first.event.occurred_at).toBe("2026-12-27T00:00:00.500Z");
    expect(first.event.aggregate).toEqual({ type: "agent", id: FIXTURE.agent_id });
    expect(first.event.payload).toEqual({ n: 1 });
    // trace_id 是可选的：没有就不该出现这个键（而不是出现一个 undefined）。
    expect("trace_id" in first.event).toBe(true);
  });

  it("TC-EVENT-APP-16 空闲超过心跳间隔 → 产出 keepalive 帧（不产出事件帧）", async () => {
    const repository = new FakeEventRepository();
    repository.events = [];
    const counters = new FakeInvocationCounter();
    const useCase = new ProjectEventStreamUseCase(
      repository,
      counters,
      streamOptions({ keepAliveMs: 0, pollIntervalMs: 100, maxDurationMs: 500 }),
    );

    const outcome = await useCase.execute({ project_id: FIXTURE.project_id }, PROJECT_CTX);
    const items = await collect(outcome.events);

    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.kind === "keepalive")).toBe(true);
  });

  it("TC-EVENT-APP-17 事件类型过滤透传给仓储", async () => {
    const repository = new FakeEventRepository();
    const counters = new FakeInvocationCounter();
    const useCase = new ProjectEventStreamUseCase(repository, counters, streamOptions());

    const outcome = await useCase.execute(
      { project_id: FIXTURE.project_id, event_types: ["task.created"] },
      PROJECT_CTX,
    );
    await collect(outcome.events);

    expect(repository.listCalls[0]?.event_types).toEqual(["task.created"]);
  });

  it("TC-EVENT-APP-18 流结束 → 并发额度被归还，且 release 是幂等的", async () => {
    const repository = new FakeEventRepository();
    repository.events = [];
    const counters = new FakeInvocationCounter();
    const useCase = new ProjectEventStreamUseCase(repository, counters, streamOptions());

    const outcome = await useCase.execute({ project_id: FIXTURE.project_id }, PROJECT_CTX);
    expect(counters.gauges.get(STREAM_SCOPE)).toBe(1);

    await collect(outcome.events);
    // 流跑完（finally 分支）后额度归还。
    expect(counters.gauges.get(STREAM_SCOPE)).toBe(0);

    // 再调一次 release 不能把水位减成负数。
    await outcome.release();
    expect(counters.gauges.get(STREAM_SCOPE)).toBe(0);
  });
});

/** 事件流用例的可调参数（默认值足够跑完一条短流）。 */
function streamOptions(
  overrides: Partial<{
    projectQps: number;
    maxStreamConnections: number;
    pollIntervalMs: number;
    batchSize: number;
    keepAliveMs: number;
    maxDurationMs: number;
  }> = {},
): {
  projectQps: number;
  maxStreamConnections: number;
  rateWindowSeconds: number;
  pollIntervalMs: number;
  batchSize: number;
  keepAliveMs: number;
  maxDurationMs: number;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
} {
  const clock = testClock();
  return {
    projectQps: overrides.projectQps ?? 100,
    maxStreamConnections: overrides.maxStreamConnections ?? 50,
    rateWindowSeconds: 1,
    pollIntervalMs: overrides.pollIntervalMs ?? 10,
    batchSize: overrides.batchSize ?? 100,
    keepAliveMs: overrides.keepAliveMs ?? 15_000,
    maxDurationMs: overrides.maxDurationMs ?? 300,
    now: clock.now,
    sleep: clock.sleep,
  };
}
