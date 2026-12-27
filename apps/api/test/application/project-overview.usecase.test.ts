/**
 * 项目概览用例测试。
 *
 * 覆盖的契约：
 *   - C-143（概览口径的裁决）：UTC 自然日窗口、成功率是**百分数**、
 *     「0 与缺失必须可区分」、在线/离线与智能体数同底；
 *   - openapi `Overview` schema 的字段形状。
 *
 * 用例编号：TC-OVERVIEW-APP-1 ~ TC-OVERVIEW-APP-9。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  ProjectOverviewRepository,
  ProjectOverviewSnapshot,
} from "../../src/application/observability/project-overview.repository";
import {
  GetProjectOverviewUseCase,
  utcDayStart,
} from "../../src/application/observability/project-overview.usecase";
import { requestContext } from "../support/fakes";

/** 概览仓储的假实现。 */
class StubOverviewRepository implements ProjectOverviewRepository {
  /** 收到的统计窗口起点（断言 UTC 自然日零点）。 */
  windowStart: string | undefined;

  constructor(private readonly snapshot: ProjectOverviewSnapshot) {}

  async load(
    ctx: RequestContext,
    projectId: string,
    windowStart: string,
  ): Promise<ProjectOverviewSnapshot> {
    void ctx;
    void projectId;
    this.windowStart = windowStart;
    return this.snapshot;
  }
}

/** 一份「有数据」的快照。 */
function snapshot(overrides: Partial<ProjectOverviewSnapshot> = {}): ProjectOverviewSnapshot {
  return {
    project_name: "智能体平台",
    environment_count: 2,
    agent_count: 5,
    online_count: 3,
    offline_count: 1,
    today_calls: 1200,
    success_rate: "0.9975",
    p99_latency_ms: 812.4,
    alert_count: 2,
    top_errors: [{ code: 50001, count: 7 }],
    ...overrides,
  };
}

describe("项目概览用例", () => {
  const ctx = requestContext();

  it("TC-OVERVIEW-APP-1 成功率从比例换算成百分数（0.9975 → 99.75）", async () => {
    const useCase = new GetProjectOverviewUseCase(
      new StubOverviewRepository(snapshot({ success_rate: "0.9975" })),
    );

    const overview = await useCase.execute(ctx);

    expect(overview.success_rate).toBe(99.75);
  });

  it("TC-OVERVIEW-APP-2 没有调用时成功率**不返回**（不是 0）", async () => {
    const useCase = new GetProjectOverviewUseCase(
      new StubOverviewRepository(snapshot({ today_calls: 0, success_rate: null })),
    );

    const overview = await useCase.execute(ctx);

    expect(overview.today_calls).toBe(0);
    expect(overview.success_rate).toBeUndefined();
    // 序列化到 HTTP 响应时这个字段**整个消失**——前端据此区分
    // 「成功率 0%」与「今天还没有调用」（CV-06）。
    expect(JSON.stringify(overview)).not.toContain("success_rate");
  });

  it("TC-OVERVIEW-APP-3 P99 取整到整数毫秒；没有样本时不返回", async () => {
    const repository = new StubOverviewRepository(snapshot({ p99_latency_ms: 812.4 }));
    const useCase = new GetProjectOverviewUseCase(repository);

    const overview = await useCase.execute(ctx);

    expect(overview.p99_latency_ms).toBe(812);

    const empty = new GetProjectOverviewUseCase(
      new StubOverviewRepository(snapshot({ p99_latency_ms: null })),
    );
    const emptyOverview = await empty.execute(ctx);
    expect(emptyOverview.p99_latency_ms).toBeUndefined();
  });

  it("TC-OVERVIEW-APP-4 统计窗口起点是 UTC 自然日零点", async () => {
    const repository = new StubOverviewRepository(snapshot());
    const useCase = new GetProjectOverviewUseCase(
      repository,
      () => new Date("2026-12-27T09:30:00.000Z"),
    );

    await useCase.execute(ctx);

    expect(repository.windowStart).toBe("2026-12-27T00:00:00.000Z");
    expect(utcDayStart(new Date("2026-12-27T23:59:59.999Z"))).toBe("2026-12-27T00:00:00.000Z");
  });

  it("TC-OVERVIEW-APP-5 top_errors 原样透传（按次数降序）", async () => {
    const useCase = new GetProjectOverviewUseCase(
      new StubOverviewRepository(
        snapshot({
          top_errors: [
            { code: 50001, count: 7 },
            { code: 50002, count: 3 },
          ],
        }),
      ),
    );

    const overview = await useCase.execute(ctx);

    expect(overview.top_errors).toEqual([
      { code: 50001, count: 7 },
      { code: 50002, count: 3 },
    ]);
  });

  it("TC-OVERVIEW-APP-6 项目名缺失时不返回空串", async () => {
    const useCase = new GetProjectOverviewUseCase(
      new StubOverviewRepository(snapshot({ project_name: null })),
    );

    const overview = await useCase.execute(ctx);

    expect(overview.project_name).toBeUndefined();
  });

  it("TC-OVERVIEW-APP-7 在线 / 离线与智能体数同底（在线占比不会超过 100%）", async () => {
    const useCase = new GetProjectOverviewUseCase(
      new StubOverviewRepository(snapshot({ agent_count: 3, online_count: 2, offline_count: 1 })),
    );

    const overview = await useCase.execute(ctx);

    expect(overview.online_count).toBe(2);
    expect(overview.offline_count).toBe(1);
    expect(overview.online_count + overview.offline_count).toBeLessThanOrEqual(
      overview.agent_count,
    );
  });

  it("TC-OVERVIEW-APP-8 视图字段与 openapi `Overview` 一致", async () => {
    const useCase = new GetProjectOverviewUseCase(new StubOverviewRepository(snapshot()));

    const overview = await useCase.execute(ctx);

    expect(Object.keys(overview).sort()).toEqual([
      "agent_count",
      "alert_count",
      "environment_count",
      "offline_count",
      "online_count",
      "p99_latency_ms",
      "project_name",
      "success_rate",
      "today_calls",
      "top_errors",
    ]);
  });
  it("TC-OVERVIEW-APP-9 success_rate 不是数字 → 当作缺失（字段不返回）", async () => {
    const useCase = new GetProjectOverviewUseCase(
      new StubOverviewRepository(snapshot({ success_rate: "not-a-number" })),
    );

    const overview = await useCase.execute(ctx);

    // 比例解析不出来（NaN）时不能变成 NaN 透出——按缺失处理。
    expect(overview.success_rate).toBeUndefined();
  });
});
