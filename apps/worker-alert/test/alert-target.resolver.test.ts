/**
 * 告警**目标解析**的测试。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §2.1（`target_type` 与 `target_id` 的三种组合）、
 *     R-04 / R-05（目标与 ID 前缀的耦合）、R-27（默认规则作用于项目内**全部**智能体）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 5 第 16 条（目标集合为空 → 本轮**不评估**）。
 *
 * ## 三种目标，三种错法
 *
 * | 目标       | 典型错法                                       | 后果                       |
 * | ---------- | ---------------------------------------------- | -------------------------- |
 * | `agent`    | 忘了"不带 `target_id`"也是合法形态（R-27）       | 默认规则**永远评估不到**   |
 * | `deployment`| 部署已软删除时当成"条件不满足"                    | 假恢复（一次抖动全平台）   |
 * | `project`  | 把项目里没有部署的 agent 也算进去                | 白查一次指标后端           |
 *
 * 用例编号：TC-ALERT-TGT-1 ~ TC-ALERT-TGT-11。
 */

import type { AlertEvaluationRule, AlertTenantScope } from "@agentvisor/alert/application";

import { PostgresAlertTargetResolver } from "../src/alert-target.resolver";
import { createFakePool, findQuery } from "./helpers/fake-pool";

const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const TENANT_ID = `tn_${ULID}`;
const PROJECT_ID = `prj_${ULID}`;
const AGENT_ID = `agt_${ULID}`;
const DEPLOYMENT_ID = `dep_${ULID}`;

const CTX: AlertTenantScope = { tenant_id: TENANT_ID };

function makeRule(overrides: Partial<AlertEvaluationRule> = {}): AlertEvaluationRule {
  return {
    id: `alr_${ULID}`,
    tenant_id: TENANT_ID,
    project_id: PROJECT_ID,
    name: "错误率超阈值",
    target_type: "agent",
    target_id: AGENT_ID,
    metric: "error_rate",
    operator: "gt",
    threshold: 0.5,
    window_sec: 300,
    severity: "critical",
    channels: ["console"],
    strike_count: 0,
    recovery_count: 0,
    ...overrides,
  };
}

describe("`agent` 目标", () => {
  it("TC-ALERT-TGT-1：带 `target_id` → 就这一个 agent，且**不查库**", async () => {
    const fake = createFakePool();
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    const binding = await resolver.resolve(CTX, makeRule());
    expect(binding.agent_ids).toEqual([AGENT_ID]);
    expect(binding.tenant_id).toBe(TENANT_ID);
    expect(binding.project_id).toBe(PROJECT_ID);
    expect(binding.deployment_id).toBeUndefined();
    expect(fake.businessQueries()).toHaveLength(0);
  });

  it("TC-ALERT-TGT-2：不带 `target_id` → 项目内**全部** agent（R-27 的默认规则形态）", async () => {
    const fake = createFakePool([
      { match: "SELECT DISTINCT agent_id", rows: [{ agent_id: AGENT_ID }] },
    ]);
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    const binding = await resolver.resolve(CTX, makeRule({ target_id: undefined }));
    expect(binding.agent_ids).toEqual([AGENT_ID]);
    expect(fake.businessQueries()).toHaveLength(1);
  });
});

describe("`project` 目标", () => {
  it("TC-ALERT-TGT-3：列出项目内全部 agent", async () => {
    const fake = createFakePool([
      {
        match: "SELECT DISTINCT agent_id",
        rows: [{ agent_id: `agt_0${ULID}` }, { agent_id: `agt_1${ULID}` }],
      },
    ]);
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    const binding = await resolver.resolve(
      CTX,
      makeRule({ target_type: "project", target_id: undefined }),
    );
    expect(binding.agent_ids).toHaveLength(2);
    expect(binding.deployment_id).toBeUndefined();
  });

  it("TC-ALERT-TGT-4：项目内没有部署 → 目标集合为空（本轮**跳过**，不是失败）", async () => {
    const fake = createFakePool([{ match: "SELECT DISTINCT agent_id", rows: [] }]);
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    const binding = await resolver.resolve(
      CTX,
      makeRule({ target_type: "project", target_id: undefined }),
    );
    expect(binding.agent_ids).toEqual([]);
  });

  it("TC-ALERT-TGT-5：SQL 带 `tenant_id` 与 `project_id` 条件（ES-56 / C-10）", async () => {
    const fake = createFakePool([{ match: "SELECT DISTINCT agent_id", rows: [] }]);
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    await resolver.resolve(CTX, makeRule({ target_type: "project", target_id: undefined }));
    const query = findQuery(fake.queries, "SELECT DISTINCT agent_id");
    expect(query?.sql).toContain("tenant_id = $1");
    expect(query?.sql).toContain("project_id = $2");
    expect(query?.params).toEqual([TENANT_ID, PROJECT_ID]);
  });

  it("TC-ALERT-TGT-6：软删除的部署**不计入**目标集合", async () => {
    const fake = createFakePool([{ match: "SELECT DISTINCT agent_id", rows: [] }]);
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    await resolver.resolve(CTX, makeRule({ target_type: "project", target_id: undefined }));
    const query = findQuery(fake.queries, "SELECT DISTINCT agent_id");
    expect(query?.sql).toContain("status <> 'deleted'");
  });
});

describe("`deployment` 目标", () => {
  it("TC-ALERT-TGT-7：解析出部署所属的 agent，并带上 `deployment_id`", async () => {
    const fake = createFakePool([{ match: "SELECT agent_id", rows: [{ agent_id: AGENT_ID }] }]);
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    const binding = await resolver.resolve(
      CTX,
      makeRule({ target_type: "deployment", target_id: DEPLOYMENT_ID }),
    );
    expect(binding.agent_ids).toEqual([AGENT_ID]);
    expect(binding.deployment_id).toBe(DEPLOYMENT_ID);
  });

  it("TC-ALERT-TGT-8：部署已软删除 → 目标集合为空（**不是**失败）", async () => {
    const fake = createFakePool([{ match: "SELECT agent_id", rows: [] }]);
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    const binding = await resolver.resolve(
      CTX,
      makeRule({ target_type: "deployment", target_id: DEPLOYMENT_ID }),
    );
    expect(binding.agent_ids).toEqual([]);
    expect(binding.deployment_id).toBe(DEPLOYMENT_ID);
  });

  it("TC-ALERT-TGT-9：部署目标缺 `target_id` → 抛错（数据被写坏）", async () => {
    const fake = createFakePool();
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    await expect(
      resolver.resolve(CTX, makeRule({ target_type: "deployment", target_id: undefined })),
    ).rejects.toThrow("部署类型的告警规则缺少 target_id");
  });

  it("TC-ALERT-TGT-10：查部署的 SQL 排除已删除的部署", async () => {
    const fake = createFakePool([{ match: "SELECT agent_id", rows: [] }]);
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    await resolver.resolve(CTX, makeRule({ target_type: "deployment", target_id: DEPLOYMENT_ID }));
    const query = findQuery(fake.queries, "FROM agent_deployments");
    expect(query?.sql).toContain("status <> 'deleted'");
    expect(query?.params).toEqual([TENANT_ID, PROJECT_ID, DEPLOYMENT_ID]);
  });
});

describe("异常与事务", () => {
  it("TC-ALERT-TGT-11：未知的目标类型 → 抛错", async () => {
    const fake = createFakePool();
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    await expect(
      resolver.resolve(
        CTX,
        makeRule({ target_type: "unknown" as AlertEvaluationRule["target_type"] }),
      ),
    ).rejects.toThrow("未知的告警目标类型");
  });

  it("TC-ALERT-TGT-12：每次查询都在**带租户上下文的事务**里执行", async () => {
    const fake = createFakePool([{ match: "SELECT DISTINCT agent_id", rows: [] }]);
    const resolver = new PostgresAlertTargetResolver(fake.pool);
    await resolver.resolve(CTX, makeRule({ target_type: "project", target_id: undefined }));
    const setConfig = findQuery(fake.queries, "set_config('app.tenant_id'");
    expect(setConfig?.params).toEqual([TENANT_ID]);
    expect(fake.queries[0]?.sql).toBe("BEGIN");
    expect(fake.queries[fake.queries.length - 1]?.sql).toBe("COMMIT");
  });
});
