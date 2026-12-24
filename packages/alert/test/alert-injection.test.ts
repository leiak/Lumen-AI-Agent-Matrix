/**
 * 告警表达式的**变量注入**与**目标分批**测试。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §3（R-09 的四个变量来源）、R-10（强制注入租户过滤）、
 *     R-47（注入前校验**前缀**与**字符集**，校验不通过则本轮评估失败）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 5（变量注入的安全规则、分批**不截断**）、决策 12 第 40 条。
 *
 * ## 为什么这块要逐格断言
 *
 * 注入是**唯一**一处"用户数据进入查询表达式"的地方。三条坏路径各自有后果：
 *
 *   - **不校验 ID** → 用户能让非法字符进 PromQL（注入）；
 *   - **把"目标为空"当成"条件不满足"** → 规则静默失效；
 *   - **alternation 超长时截断** → 一批智能体**永远不被监控**，而规则看起来还在跑。
 *
 * 所以这里把三种结果（`ok` / `skip` / `error`）分别钉死，并断言分批**不丢 ID**。
 *
 * 用例编号：TC-ALERT-INJ-1 ~ TC-ALERT-INJ-16。
 */

import {
  ALERT_ALTERNATION_MAX_ENTRIES_DEFAULT,
  batchAgentIds,
  buildAlertExpressions,
  type AlertTargetBinding,
} from "@agentvisor/alert/domain";

/** 合法的 26 位 ULID（Crockford base32，不含 I / L / O / U）。 */
const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

const TENANT_ID = `tn_${ULID}`;
const PROJECT_ID = `prj_${ULID}`;
const DEPLOYMENT_ID = `dep_${ULID}`;

/** 生成第 `index` 个合法 agent ID（用十进制数字填充，仍在字符集内）。 */
function agentId(index: number): string {
  return `agt_${String(index).padStart(26, "0")}`;
}

/** 一个只用到四个变量的最小模板。 */
const TEMPLATE =
  'sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[5m]))';

function binding(overrides: Partial<AlertTargetBinding> = {}): AlertTargetBinding {
  return {
    tenant_id: TENANT_ID,
    project_id: PROJECT_ID,
    agent_ids: [agentId(1)],
    deployment_id: undefined,
    ...overrides,
  };
}

describe("平台 ID 的前缀与字符集校验（R-47）", () => {
  it("TC-ALERT-INJ-1：合法的四类 ID 都通过", () => {
    expect(buildAlertExpressions(TEMPLATE, binding()).kind).toBe("ok");
    expect(buildAlertExpressions(TEMPLATE, binding({ deployment_id: DEPLOYMENT_ID })).kind).toBe(
      "ok",
    );
  });

  it("TC-ALERT-INJ-2：tenant_id 前缀不对 → error（不是 skip）", () => {
    const outcome = buildAlertExpressions(TEMPLATE, binding({ tenant_id: `xx_${ULID}` }));
    expect(outcome.kind).toBe("error");
  });

  it("TC-ALERT-INJ-3：project_id 前缀不对 → error", () => {
    const outcome = buildAlertExpressions(TEMPLATE, binding({ project_id: `tn_${ULID}` }));
    expect(outcome.kind).toBe("error");
  });

  it("TC-ALERT-INJ-4：agent_id 前缀不对 → error", () => {
    const outcome = buildAlertExpressions(TEMPLATE, binding({ agent_ids: [`prj_${ULID}`] }));
    expect(outcome.kind).toBe("error");
  });

  it("TC-ALERT-INJ-5：agent_id 字符集非法（含 I / L / O / U）→ error", () => {
    // ULID 字符集是 Crockford base32：I / L / O / U 都不合法。
    const bad = `agt_${"I".repeat(26)}`;
    const outcome = buildAlertExpressions(TEMPLATE, binding({ agent_ids: [bad] }));
    expect(outcome.kind).toBe("error");
  });

  it("TC-ALERT-INJ-6：deployment_id 前缀不对 → error", () => {
    const outcome = buildAlertExpressions(TEMPLATE, binding({ deployment_id: `agt_${ULID}` }));
    expect(outcome.kind).toBe("error");
  });

  it("TC-ALERT-INJ-7：ID 长度不对 → error", () => {
    const outcome = buildAlertExpressions(TEMPLATE, binding({ agent_ids: ["agt_123"] }));
    expect(outcome.kind).toBe("error");
  });
});

describe("空目标集合是**跳过**，不是条件不满足（决策 5 第 16 条）", () => {
  it("TC-ALERT-INJ-8：目标集合为空 → skip", () => {
    const outcome = buildAlertExpressions(TEMPLATE, binding({ agent_ids: [] }));
    expect(outcome.kind).toBe("skip");
    if (outcome.kind === "skip") {
      expect(outcome.reason).toContain("没有可评估的目标");
    }
  });

  it("TC-ALERT-INJ-9：skip 与 error 是**两种**结果，不会互相退化", () => {
    const skipped = buildAlertExpressions(TEMPLATE, binding({ agent_ids: [] }));
    const errored = buildAlertExpressions(TEMPLATE, binding({ tenant_id: "nope" }));
    expect(skipped.kind).not.toBe(errored.kind);
  });
});

describe("变量注入（R-09 / R-10）", () => {
  it("TC-ALERT-INJ-10：四个变量都被替换，表达式里不再有 `$` 占位符", () => {
    const outcome = buildAlertExpressions(
      'm{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",deployment_id="$deployment_id"}',
      binding({ agent_ids: [agentId(1), agentId(2)], deployment_id: DEPLOYMENT_ID }),
    );
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") {
      const expr = outcome.expressions[0] ?? "";
      expect(expr).toContain(`tenant_id="${TENANT_ID}"`);
      expect(expr).toContain(`project_id="${PROJECT_ID}"`);
      expect(expr).toContain(`deployment_id="${DEPLOYMENT_ID}"`);
      expect(expr).toContain(`agent_id=~"${agentId(1)}|${agentId(2)}"`);
      expect(expr).not.toContain("$");
    }
  });

  it("TC-ALERT-INJ-11：模板要 `$deployment_id` 但本轮没有部署目标 → error", () => {
    const outcome = buildAlertExpressions(
      'm{deployment_id="$deployment_id"}',
      binding({ deployment_id: undefined }),
    );
    expect(outcome.kind).toBe("error");
  });

  it("TC-ALERT-INJ-12：模板里有**未注入**的占位符 → error（不把 `$` 送进 PromQL）", () => {
    const outcome = buildAlertExpressions('m{other="$other"}', binding());
    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") {
      expect(outcome.reason).toContain("未注入");
    }
  });

  it("TC-ALERT-INJ-13：注入的字符集是封闭的——不含引号 / 逗号 / 括号", () => {
    const outcome = buildAlertExpressions(TEMPLATE, binding());
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") {
      const expr = outcome.expressions[0] ?? "";
      // 除模板本身自带的引号外，注入进来的只有平台 ID：
      // 小写前缀 + Crockford base32 的 ULID（不含 I / L / O / U）。
      const injected = expr.split('"')[1] ?? "";
      expect(injected).toMatch(/^(tn|prj|agt|dep)_[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(injected).not.toMatch(/["'`,(){}\s]/);
    }
  });
});

describe("alternation 超长要**分批**而不是截断（R-47 / 决策 5 脚注）", () => {
  it("TC-ALERT-INJ-14：120 个目标、上限 50 → 分成 3 批，且**一个 ID 都不丢**", () => {
    const ids = Array.from({ length: 120 }, (_unused, index) => agentId(index + 1));
    const outcome = buildAlertExpressions(TEMPLATE, binding({ agent_ids: ids }), 50);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") {
      return;
    }
    expect(outcome.expressions).toHaveLength(3);

    const covered = new Set<string>();
    for (const expr of outcome.expressions) {
      const alternation = /agent_id=~"([^"]*)"/.exec(expr)?.[1] ?? "";
      const entries = alternation.split("|");
      expect(entries.length).toBeLessThanOrEqual(50);
      for (const entry of entries) {
        expect(covered.has(entry)).toBe(false);
        covered.add(entry);
      }
    }
    expect(covered.size).toBe(120);
  });

  it("TC-ALERT-INJ-15：分批的每一批都是**完整**的表达式（各自带全租户与项目过滤）", () => {
    const ids = Array.from({ length: 51 }, (_unused, index) => agentId(index + 1));
    const outcome = buildAlertExpressions(TEMPLATE, binding({ agent_ids: ids }), 50);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") {
      return;
    }
    for (const expr of outcome.expressions) {
      expect(expr).toContain(`tenant_id="${TENANT_ID}"`);
      expect(expr).toContain(`project_id="${PROJECT_ID}"`);
    }
  });

  it("TC-ALERT-INJ-16：分批上限非法 → 抛错（不是静默截断）", () => {
    expect(() => batchAgentIds([agentId(1)], 0)).toThrow();
    expect(() => batchAgentIds([agentId(1)], -1)).toThrow();
    expect(() => batchAgentIds([agentId(1)], 1.5)).toThrow();
  });

  it("默认上限是 50（与 `ALERT_ALTERNATION_MAX_ENTRIES` 的缺省一致）", () => {
    expect(ALERT_ALTERNATION_MAX_ENTRIES_DEFAULT).toBe(50);
  });

  it("分批不丢 ID：批次数 = ceil(n / 上限)", () => {
    expect(batchAgentIds([], 50)).toEqual([]);
    expect(batchAgentIds([agentId(1)], 50)).toHaveLength(1);
    expect(
      batchAgentIds(
        Array.from({ length: 100 }, (_u, i) => agentId(i + 1)),
        50,
      ),
    ).toHaveLength(2);
  });
});
