/**
 * 日志查询用例（应用层）测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/openapi.yaml` 的 `getAgentLogs`
 *     （`GET /v1/projects/{project_id}/agents/{agent_id}/logs`）；
 *   - `docs/platform/observability.md` §8（O-24 强制注入租户过滤、O-27 结果侧
 *     剔除跨租户数据、O-29 返回内容已脱敏）、§5（O-12 能力白名单裁剪）；
 *   - `docs/security/data-retention-and-masking.md` §3（M-11 / DM-08 / DM-09）；
 *   - C-10（作用域来自 `ctx`，不是入参）、C-17（offset 分页：page 从 1 起）。
 *
 * ## 为什么隔离要测**两段**
 *
 * 注入（选择器里带租户 / 项目 / 智能体）保证"我**请求**的是我的数据"；
 * 但**后端返回什么**是后端说了算。所以结果回来之后还要再剔一遍——
 * 否则后端只要有一条路径返回了别人的数据，注入就形同虚设，
 * 而这类问题在只测注入的单测里是**绿的**。
 *
 * 用例编号：TC-LOG-APP-1 ~ TC-LOG-APP-7。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  GetAgentLogsUseCase,
  type AgentCapabilityScopeRepository,
  type LogCountQuery,
  type LogQueryPort,
  type LogRangeQuery,
  type RawLogEntry,
} from "../../src/application/observability/log-query.usecase";
import type { AgentProjectScopeRepository } from "../../src/application/health/agent-project-scope.repository";
import { FIXTURE, requestContext } from "../support/fakes";

const OPTIONS = {
  maxRangeSec: 86400,
  maxLimit: 1000,
  redactFields: ["password", "secret", "token", "authorization", "x-agent-key", "cookie"],
} as const;

const RANGE_START = "2026-12-20T08:00:00.000Z";
const RANGE_END = "2026-12-20T09:00:00.000Z";

/** 假日志后端：回放预置条目，并记录发出的查询。 */
class StubLogQuery implements LogQueryPort {
  readonly rangeQueries: LogRangeQuery[] = [];
  readonly countQueries: LogCountQuery[] = [];
  entries: RawLogEntry[] = [];
  total = 0;

  async queryRange(query: LogRangeQuery): Promise<readonly RawLogEntry[]> {
    this.rangeQueries.push(query);
    return this.entries.slice(0, query.limit);
  }

  async countEntries(query: LogCountQuery): Promise<number> {
    this.countQueries.push(query);
    return this.total;
  }
}

/** 假归属仓储：默认"在本项目里"。 */
class StubProjectScope implements AgentProjectScopeRepository {
  exists = true;

  async existsInProject(
    _ctx: RequestContext,
    _agentId: string,
    _projectId: string,
  ): Promise<boolean> {
    return this.exists;
  }
}

/** 假能力白名单仓储。 */
class StubCapabilityScope implements AgentCapabilityScopeRepository {
  declared: string[] = ["echo", "review"];

  async listDeclaredCapabilities(
    _ctx: RequestContext,
    _agentId: string,
    _projectId: string,
  ): Promise<readonly string[]> {
    return this.declared;
  }
}

/** 造一条日志条目。 */
function entry(overrides: Partial<RawLogEntry> = {}): RawLogEntry {
  return {
    timestamp: "2026-12-20T08:30:00.000Z",
    line: "处理请求完成",
    labels: {
      agentvisor_tenant_id: FIXTURE.tenant_id,
      agentvisor_project_id: FIXTURE.project_id,
      agentvisor_agent_id: FIXTURE.agent_id,
      service_name: "agentvisor-demo",
    },
    attributes: {},
    ...overrides,
  };
}

describe("日志查询用例", () => {
  let query: StubLogQuery;
  let scope: StubProjectScope;
  let capabilities: StubCapabilityScope;
  let useCase: GetAgentLogsUseCase;

  beforeEach(() => {
    query = new StubLogQuery();
    scope = new StubProjectScope();
    capabilities = new StubCapabilityScope();
    useCase = new GetAgentLogsUseCase(query, scope, capabilities, OPTIONS);
  });

  const command = (overrides: Record<string, unknown> = {}) => ({
    agent_id: FIXTURE.agent_id,
    range_start: RANGE_START,
    range_end: RANGE_END,
    page: 1,
    page_size: 20,
    ...overrides,
  });

  describe("TC-LOG-APP-1 正常路径", () => {
    it("返回分页体（items / page / page_size / total / has_next）", async () => {
      query.entries = [entry()];
      query.total = 1;

      const result = await useCase.execute(command(), requestContext());

      expect(result.page).toBe(1);
      expect(result.page_size).toBe(20);
      expect(result.total).toBe(1);
      expect(result.has_next).toBe(false);
      expect(result.items).toHaveLength(1);
    });

    it("LogEntry 字段从索引标签与结构化元数据里取", async () => {
      query.entries = [
        entry({
          timestamp: "2026-12-20T08:30:00.000Z",
          line: "处理请求完成",
          attributes: {
            agentvisor_level: "info",
            agentvisor_event: "agent.invoke.start",
            agentvisor_trace_id: "tr_AAA000000000000000000000000",
            agentvisor_span_id: "sp_BBB000000000000000000000000",
            agentvisor_capability: "echo",
          },
        }),
      ];

      const result = await useCase.execute(command(), requestContext());

      expect(result.items[0]).toEqual({
        timestamp: "2026-12-20T08:30:00.000Z",
        level: "info",
        service: "agentvisor-demo",
        trace_id: "tr_AAA000000000000000000000000",
        span_id: "sp_BBB000000000000000000000000",
        agent_id: FIXTURE.agent_id,
        capability: "echo",
        event: "agent.invoke.start",
        message: "处理请求完成",
      });
    });

    it("缺失的可选字段被**省略**，不塞 null", async () => {
      query.entries = [entry({ attributes: {} })];

      const result = await useCase.execute(command(), requestContext());

      const keys = Object.keys(result.items[0] ?? {});
      expect(keys).not.toContain("level");
      expect(keys).not.toContain("trace_id");
      expect(keys).not.toContain("capability");
      expect(keys).not.toContain("event");
      expect(result.items[0]?.message).toBe("处理请求完成");
    });

    it("选择器强制注入租户 / 项目 / 智能体（作用域来自 ctx，不是入参）", async () => {
      await useCase.execute(command(), requestContext());

      const selector = query.rangeQueries[0]?.selector ?? "";
      expect(selector).toContain(`agentvisor_tenant_id="${FIXTURE.tenant_id}"`);
      expect(selector).toContain(`agentvisor_project_id="${FIXTURE.project_id}"`);
      expect(selector).toContain(`agentvisor_agent_id="${FIXTURE.agent_id}"`);
    });

    it("按 level 过滤时过滤条件走管道语法", async () => {
      await useCase.execute(command({ level: "error" }), requestContext());

      expect(query.rangeQueries[0]?.selector).toContain('| agentvisor_level="error"');
    });

    it("按 trace_id 过滤时过滤条件走管道语法", async () => {
      await useCase.execute(command({ trace_id: "tr_AAA" }), requestContext());

      expect(query.rangeQueries[0]?.selector).toContain('| agentvisor_trace_id="tr_AAA"');
    });
  });

  describe("TC-LOG-APP-2 归属校验（路径参数不构成授权）", () => {
    it("智能体不属于本项目 → 10004，且不查后端", async () => {
      scope.exists = false;

      await expect(useCase.execute(command(), requestContext())).rejects.toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
      });
      expect(query.rangeQueries).toHaveLength(0);
      expect(query.countQueries).toHaveLength(0);
    });

    it("错误详情带上资源类型与资源 id", async () => {
      scope.exists = false;

      const error = await useCase.execute(command(), requestContext()).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).details).toMatchObject({
        resource_type: "agent",
        resource_id: FIXTURE.agent_id,
      });
    });
  });

  describe("TC-LOG-APP-3 入参与限幅", () => {
    it("range_start 不早于 range_end → 10001 + field=range_start", async () => {
      const error = await useCase
        .execute(command({ range_start: RANGE_END, range_end: RANGE_START }), requestContext())
        .catch((e: unknown) => e);
      expect((error as PlatformError).code).toBe(ERROR_CODES.INVALID_PARAM);
      expect((error as PlatformError).details).toMatchObject({ field: "range_start" });
      expect(query.rangeQueries).toHaveLength(0);
    });

    it("时间跨度超过上限 → 10001 + field=range_end", async () => {
      const error = await useCase
        .execute(
          command({ range_start: "2026-12-18T08:00:00.000Z", range_end: RANGE_END }),
          requestContext(),
        )
        .catch((e: unknown) => e);
      expect((error as PlatformError).code).toBe(ERROR_CODES.INVALID_PARAM);
      expect((error as PlatformError).details).toMatchObject({ field: "range_end" });
      expect(query.rangeQueries).toHaveLength(0);
    });

    it("时间戳不是合法 ISO → 10001 + field=range_start", async () => {
      const error = await useCase
        .execute(command({ range_start: "not-a-date" }), requestContext())
        .catch((e: unknown) => e);
      expect((error as PlatformError).code).toBe(ERROR_CODES.INVALID_PARAM);
      expect((error as PlatformError).details).toMatchObject({ field: "range_start" });
    });
  });

  describe("TC-LOG-APP-4 两段隔离（O-27）", () => {
    it("返回里混进别的租户 → 整条丢弃", async () => {
      query.entries = [
        entry(),
        entry({
          labels: {
            agentvisor_tenant_id: FIXTURE.other_tenant_id,
            agentvisor_project_id: FIXTURE.project_id,
            agentvisor_agent_id: FIXTURE.agent_id,
            service_name: "agentvisor-demo",
          },
        }),
      ];

      const result = await useCase.execute(command(), requestContext());

      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.agent_id).toBe(FIXTURE.agent_id);
    });

    it("返回里混进别的项目 → 整条丢弃", async () => {
      query.entries = [
        entry({
          labels: {
            agentvisor_tenant_id: FIXTURE.tenant_id,
            agentvisor_project_id: FIXTURE.other_project_id,
            agentvisor_agent_id: FIXTURE.agent_id,
            service_name: "agentvisor-demo",
          },
        }),
      ];

      const result = await useCase.execute(command(), requestContext());

      expect(result.items).toHaveLength(0);
    });

    it("返回里混进别的智能体 → 整条丢弃", async () => {
      query.entries = [
        entry({
          labels: {
            agentvisor_tenant_id: FIXTURE.tenant_id,
            agentvisor_project_id: FIXTURE.project_id,
            agentvisor_agent_id: "agt_OTHER000000000000000000000000",
            service_name: "agentvisor-demo",
          },
        }),
      ];

      const result = await useCase.execute(command(), requestContext());

      expect(result.items).toHaveLength(0);
    });

    it("缺租户标签的条目 → 整条丢弃（没有标签就没有归属证明）", async () => {
      query.entries = [
        entry({
          labels: {
            agentvisor_project_id: FIXTURE.project_id,
            agentvisor_agent_id: FIXTURE.agent_id,
            service_name: "agentvisor-demo",
          },
        }),
      ];

      const result = await useCase.execute(command(), requestContext());

      expect(result.items).toHaveLength(0);
    });
  });

  describe("TC-LOG-APP-5 分页（C-17 offset 分页）", () => {
    it("取回条数 = page × page_size + 1（多取一条用来判断 has_next）", async () => {
      await useCase.execute(command({ page: 2, page_size: 10 }), requestContext());

      expect(query.rangeQueries[0]?.limit).toBe(21);
    });

    it("取回条数受后端上限约束（不会把后端打爆）", async () => {
      await useCase.execute(command({ page: 100, page_size: 100 }), requestContext());

      expect(query.rangeQueries[0]?.limit).toBe(1000);
    });

    it("第 1 页返回最新的一段", async () => {
      query.entries = [
        entry({ timestamp: "2026-12-20T08:30:00.000Z", line: "newest" }),
        entry({ timestamp: "2026-12-20T08:20:00.000Z", line: "older" }),
      ];

      const result = await useCase.execute(command({ page: 1, page_size: 1 }), requestContext());

      expect(result.items[0]?.message).toBe("newest");
      expect(result.has_next).toBe(true);
    });

    it("跨 stream 的条目按时间全局排序（不是按 stream 分组）", async () => {
      query.entries = [
        entry({ timestamp: "2026-12-20T08:10:00.000Z", line: "older" }),
        entry({ timestamp: "2026-12-20T08:40:00.000Z", line: "newest" }),
      ];

      const result = await useCase.execute(command({ page_size: 2 }), requestContext());

      expect(result.items.map((item) => item.message)).toEqual(["newest", "older"]);
    });

    it("total 来自计数查询，且用的是同一个选择器", async () => {
      query.total = 42;

      const result = await useCase.execute(command(), requestContext());

      expect(result.total).toBe(42);
      expect(query.countQueries[0]?.selector).toBe(query.rangeQueries[0]?.selector);
      expect(query.countQueries[0]?.range_start).toBe(RANGE_START);
      expect(query.countQueries[0]?.range_end).toBe(RANGE_END);
    });

    it("末页 has_next 为 false", async () => {
      query.entries = [entry()];

      const result = await useCase.execute(command({ page: 1, page_size: 20 }), requestContext());

      expect(result.has_next).toBe(false);
    });
  });

  describe("TC-LOG-APP-6 能力白名单（O-12）", () => {
    it("已声明的能力原样透出", async () => {
      query.entries = [entry({ attributes: { agentvisor_capability: "echo" } })];

      const result = await useCase.execute(command(), requestContext());

      expect(result.items[0]?.capability).toBe("echo");
    });

    it("未声明的能力降级为 unknown", async () => {
      query.entries = [entry({ attributes: { agentvisor_capability: "rm_rf" } })];

      const result = await useCase.execute(command(), requestContext());

      expect(result.items[0]?.capability).toBe("unknown");
    });

    it("没有能力属性时字段省略（不是 unknown）", async () => {
      query.entries = [entry({ attributes: {} })];

      const result = await useCase.execute(command(), requestContext());

      expect(Object.keys(result.items[0] ?? {})).not.toContain("capability");
    });
  });

  describe("TC-LOG-APP-7 脱敏（O-29）", () => {
    it("正文里的 secret_ref 只保留 scope 与 id", async () => {
      query.entries = [entry({ line: "读取 secret://project/prj_X/openai_prod_key 失败" })];

      const result = await useCase.execute(command(), requestContext());

      expect(result.items[0]?.message).toContain("secret://project/prj_X/[REDACTED]");
      expect(result.items[0]?.message).not.toContain("openai_prod_key");
    });

    it("正文里的 token=xxx 被完全替换", async () => {
      query.entries = [entry({ line: "调用失败 token=abcdef123456" })];

      const result = await useCase.execute(command(), requestContext());

      expect(result.items[0]?.message).not.toContain("abcdef123456");
      expect(result.items[0]?.message).toContain("token=[REDACTED]");
    });

    it("属性里的 secret_ref 走部分打码", async () => {
      query.entries = [
        entry({ attributes: { secret_ref: "secret://platform/kek_1/openai_prod_key" } }),
      ];

      const result = await useCase.execute(command(), requestContext());

      expect(result.items[0]?.message).toBe("处理请求完成");
      // secret_ref 不是 LogEntry 的字段，但它必须已经被脱敏后才允许出参。
      expect(JSON.stringify(result)).not.toContain("openai_prod_key");
    });
  });
});
