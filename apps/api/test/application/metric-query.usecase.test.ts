/**
 * 指标查询用例（应用层）的测试。
 *
 * 契约依据：
 *   - `docs/platform/observability.md` §8（查询与租户隔离 C-30）：
 *     O-24 强制注入租户过滤、O-25 只接受目录内指标名、O-26 时间范围与步长限幅、
 *     O-27 跨租户标签值在结果中被剔除；
 *   - `docs/contracts/openapi.yaml` 的 `getAgentMetrics`；
 *   - C-10（租户与项目边界来自 `ctx`，不是入参）。
 *
 * ## 这个用例最容易写错的地方
 *
 * **注入**和**剔除**是两件事，缺一不可：
 *   - 注入：查询表达式里带上 `tenant_id` / `project_id` / `agent_id`——
 *     让后端**根本查不到**别人的数据；
 *   - 剔除：结果回来之后再按标签剔一遍（O-27）——
 *     因为"后端只按我给的标签查"这件事本身**不构成隔离保证**：
 *     只要后端有任何一条路径返回了别的租户的序列，注入就形同虚设。
 *
 * 只做注入的实现在测试里是**绿的**，在真实后端上会漏数据——
 * 所以这里两条都测。
 *
 * 用例编号：TC-METRIC-ASM-1 ~ TC-METRIC-ASM-7。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentProjectScopeRepository } from "../../src/application/health/agent-project-scope.repository";
import type { MetricQueryPort, MetricRangeQuery, MetricSeries } from "@agentvisor/metrics";

import { GetAgentMetricsUseCase } from "../../src/application/observability/metric-query.usecase";
import type { PlatformMetric } from "../../src/domain/observability/metric-catalog";
import { FIXTURE } from "../support/fakes";

const TENANT = FIXTURE.tenant_id;
const PROJECT = FIXTURE.project_id;
const AGENT = FIXTURE.agent_id;

/** 记录查询表达式的假后端。 */
class StubMetricQuery implements MetricQueryPort {
  readonly queries: MetricRangeQuery[] = [];
  series: readonly MetricSeries[] = [];

  async queryRange(query: MetricRangeQuery): Promise<readonly MetricSeries[]> {
    this.queries.push(query);
    return this.series;
  }

  /** 区间查询用例不碰瞬时查询；这里只是满足端口契约。 */
  async queryInstant(): Promise<number | null> {
    return null;
  }
}

/** 归属判定可配置的假仓储。 */
class StubScope implements AgentProjectScopeRepository {
  exists = true;
  readonly calls: { agentId: string; projectId: string }[] = [];

  async existsInProject(
    _ctx: RequestContext,
    agentId: string,
    projectId: string,
  ): Promise<boolean> {
    this.calls.push({ agentId, projectId });
    return this.exists;
  }
}

function ctx(): RequestContext {
  return {
    tenant_id: TENANT,
    project_id: PROJECT,
    subject: FIXTURE.subject,
    principal_type: "user",
    roles: ["project_admin"],
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    request_id: "req_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  };
}

const COMMAND = {
  metric: "agent_call_total" as PlatformMetric,
  agent_id: AGENT,
  range_start: "2026-12-20T08:00:00.000Z",
  range_end: "2026-12-20T09:00:00.000Z",
  step_sec: 60,
};

describe("指标查询用例", () => {
  let query: StubMetricQuery;
  let scope: StubScope;
  let useCase: GetAgentMetricsUseCase;

  beforeEach(() => {
    query = new StubMetricQuery();
    scope = new StubScope();
    useCase = new GetAgentMetricsUseCase(query, scope, 86400);
  });

  it("TC-METRIC-ASM-1：智能体不在本项目 → 404，且**不查后端**", async () => {
    scope.exists = false;
    await expect(useCase.execute(COMMAND, ctx())).rejects.toMatchObject({
      code: ERROR_CODES.NOT_FOUND,
    });
    expect(query.queries).toHaveLength(0);
  });

  it("TC-METRIC-ASM-2：查询表达式强制注入租户 / 项目 / 智能体（O-24）", async () => {
    await useCase.execute(COMMAND, ctx());
    expect(query.queries).toHaveLength(1);
    const expr = query.queries[0]?.expr ?? "";
    expect(expr).toContain(`tenant_id="${TENANT}"`);
    expect(expr).toContain(`project_id="${PROJECT}"`);
    expect(expr).toContain(`agent_id="${AGENT}"`);
  });

  it("TC-METRIC-ASM-3：跨租户的序列在结果中被剔除（O-27）", async () => {
    query.series = [
      {
        metric: "agent_call_total",
        labels: { tenant_id: TENANT, project_id: PROJECT, agent_id: AGENT },
        points: [{ ts: "2026-12-20T08:00:00.000Z", value: 3 }],
      },
      {
        metric: "agent_call_total",
        labels: {
          tenant_id: "tn_00000000000000000000000000",
          project_id: PROJECT,
          agent_id: AGENT,
        },
        points: [{ ts: "2026-12-20T08:00:00.000Z", value: 999 }],
      },
    ];
    const result = await useCase.execute(COMMAND, ctx());
    expect(result.series).toHaveLength(1);
    expect(result.series[0]?.points[0]?.value).toBe(3);
  });

  it("TC-METRIC-ASM-4：闭集外的标签（`__name__` / `job`）不出现在出参里", async () => {
    query.series = [
      {
        metric: "agent_call_total",
        labels: {
          __name__: "agent_call_total",
          job: "otel-collector",
          instance: "otel-collector:8888",
          tenant_id: TENANT,
          agent_id: AGENT,
        },
        points: [{ ts: "2026-12-20T08:00:00.000Z", value: 7 }],
      },
    ];
    const result = await useCase.execute(COMMAND, ctx());
    const labels = result.series[0]?.labels ?? {};
    expect(labels["__name__"]).toBeUndefined();
    expect(labels["job"]).toBeUndefined();
    expect(labels["instance"]).toBeUndefined();
    expect(labels["tenant_id"]).toBe(TENANT);
  });

  it("TC-METRIC-ASM-5：跨租户标签值的序列被剔除后，**整条**都不返回", async () => {
    query.series = [
      {
        metric: "agent_call_total",
        labels: { tenant_id: "tn_00000000000000000000000000", agent_id: AGENT },
        points: [{ ts: "2026-12-20T08:00:00.000Z", value: 1 }],
      },
    ];
    const result = await useCase.execute(COMMAND, ctx());
    expect(result.series).toHaveLength(0);
  });

  it("TC-METRIC-ASM-6：时间范围超过平台上限 → 10001，且不查后端（O-26）", async () => {
    const tooWide = {
      ...COMMAND,
      range_start: "2026-12-01T00:00:00.000Z",
      range_end: "2026-12-20T00:00:00.000Z",
    };
    await expect(useCase.execute(tooWide, ctx())).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_PARAM,
    });
    expect(query.queries).toHaveLength(0);
  });

  it("TC-METRIC-ASM-7：起点不早于终点 → 10001（空区间没有意义）", async () => {
    const inverted = { ...COMMAND, range_start: COMMAND.range_end, range_end: COMMAND.range_start };
    await expect(useCase.execute(inverted, ctx())).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_PARAM,
    });
    expect(query.queries).toHaveLength(0);
  });
});
