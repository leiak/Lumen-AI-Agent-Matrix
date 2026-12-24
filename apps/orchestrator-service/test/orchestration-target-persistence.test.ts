/**
 * 编排调用目标仓储（`PostgresOrchestrationTargetRepository`）的持久化测试。
 *
 * 覆盖的契约：
 *   - ES-54：禁止 `SELECT *`——每条 SQL 都断言**显式列清单**；
 *   - ES-56：每条 SQL 都带 `tenant_id` 条件；
 *   - C-107：候选集**按能力收窄**（`capable` 只收 `enabled` 且声明了该能力的部署）；
 *   - C-21 / C-112：路由按**当前环境**的灰度权重选路，`environment_id` 显式传参；
 *   - ADR-0009：每条语句都在带 `set_config('app.tenant_id', …, true)` 的事务里跑。
 *
 * 用例编号：TC-ORC-TGT-1 ~ TC-ORC-TGT-16。
 */

import { PostgresOrchestrationTargetRepository } from "../src/infrastructure/postgres-orchestration-target.repository";
import { asPool, FakePool, FIXTURE, requestContext, setConfigCalls } from "./support/pg-fakes";

/** 一条部署路由行（`agent_deployments` JOIN 出来的形状）。 */
function deploymentRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    environment_id: FIXTURE.environment_id,
    environment_name: "prod",
    weight: 100,
    config: { region: "cn" },
    status: "enabled",
    manifest: {
      runtime: {
        base_url: "http://agent.internal",
        invoke_path: "/v1/invoke",
        contract_mode: "native",
        timeout_ms: 5000,
      },
      auth: { type: "api_key", header: "X-Agent-Key", secret_ref: "ref://agent-key" },
      resources: { max_concurrency: 4, rate_limit_qps: 20 },
    },
    capable: true,
    instance_id: FIXTURE.instance_id,
    ...overrides,
  };
}

describe("编排调用目标仓储", () => {
  const ctx = requestContext();

  describe("TC-ORC-TGT-1 智能体归属反查", () => {
    it("TC-ORC-TGT-1：查到行 → 返回归属四元组，SQL 带 tenant_id 与显式列", async () => {
      const pool = new FakePool([
        {
          contains: "LEFT JOIN LATERAL",
          rows: [
            {
              id: FIXTURE.agent_id,
              tenant_id: FIXTURE.tenant_id,
              status: "active",
              project_id: FIXTURE.project_id,
            },
          ],
        },
      ]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const scope = await repository.findAgent(ctx, "demo-agent", FIXTURE.environment_id);

      expect(scope).toEqual({
        agent_id: FIXTURE.agent_id,
        project_id: FIXTURE.project_id,
        tenant_id: FIXTURE.tenant_id,
        status: "active",
      });

      const sql = pool.businessQueries()[0];
      expect(sql?.sql).toContain("tenant_id = $1");
      expect(sql?.sql).not.toMatch(/SELECT\s+\*/i);
      expect(sql?.params).toEqual([
        FIXTURE.tenant_id,
        "demo-agent",
        FIXTURE.project_id,
        FIXTURE.environment_id,
      ]);
    });

    it("TC-ORC-TGT-2：查不到行 → 返回 null（不是抛错）", async () => {
      const pool = new FakePool([]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const scope = await repository.findAgent(ctx, "demo-agent", FIXTURE.environment_id);

      expect(scope).toBeNull();
    });

    it("TC-ORC-TGT-3：每条语句都在带租户上下文的事务里执行（ADR-0009）", async () => {
      const pool = new FakePool([]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      await repository.findAgent(ctx, "demo-agent", FIXTURE.environment_id);

      expect(setConfigCalls(pool)).toEqual([{ name: "app.tenant_id", value: FIXTURE.tenant_id }]);
      expect(pool.recorded.some((q) => q.sql.trim() === "BEGIN")).toBe(true);
      expect(pool.recorded.some((q) => q.sql.trim() === "COMMIT")).toBe(true);
      expect(pool.released).toBe(1);
    });
  });

  describe("TC-ORC-TGT-4 路由候选集", () => {
    it("TC-ORC-TGT-4：enabled 且具备能力 → 进 capable，enabled_count=1", async () => {
      const pool = new FakePool([
        { contains: "JOIN agents a ON a.id = d.agent_id", rows: [deploymentRow()] },
      ]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const candidates = await repository.listCandidates(
        ctx,
        "demo-agent",
        "run",
        FIXTURE.environment_id,
      );

      expect(candidates.enabled_count).toBe(1);
      expect(candidates.disabled_count).toBe(0);
      expect(candidates.capable).toHaveLength(1);
      expect(candidates.capable[0]?.base_url).toBe("http://agent.internal");
      expect(candidates.capable[0]?.invoke_path).toBe("/v1/invoke");
      expect(candidates.capable[0]?.contract_mode).toBe("native");
      expect(candidates.capable[0]?.timeout_ms).toBe(5000);
      expect(candidates.capable[0]?.max_concurrency).toBe(4);
      expect(candidates.capable[0]?.rate_limit_qps).toBe(20);
      expect(candidates.capable[0]?.auth_type).toBe("api_key");
      expect(candidates.capable[0]?.auth_header).toBe("X-Agent-Key");
      expect(candidates.capable[0]?.secret_ref).toBe("ref://agent-key");
      expect(candidates.capable[0]?.instance_id).toBe(FIXTURE.instance_id);
      expect(candidates.capable[0]?.config).toEqual({ region: "cn" });
    });

    it("TC-ORC-TGT-5：enabled 但**不**具备能力 → 不进 capable（只影响 enabled_count）", async () => {
      const pool = new FakePool([
        {
          contains: "JOIN agents a ON a.id = d.agent_id",
          rows: [deploymentRow({ capable: false })],
        },
      ]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const candidates = await repository.listCandidates(
        ctx,
        "demo-agent",
        "run",
        FIXTURE.environment_id,
      );

      expect(candidates.enabled_count).toBe(1);
      expect(candidates.capable).toHaveLength(0);
    });

    it("TC-ORC-TGT-6：disabled 部署只计入 disabled_count，不进 capable", async () => {
      const pool = new FakePool([
        {
          contains: "JOIN agents a ON a.id = d.agent_id",
          rows: [deploymentRow({ status: "disabled" })],
        },
      ]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const candidates = await repository.listCandidates(
        ctx,
        "demo-agent",
        "run",
        FIXTURE.environment_id,
      );

      expect(candidates.enabled_count).toBe(0);
      expect(candidates.disabled_count).toBe(1);
      expect(candidates.capable).toHaveLength(0);
    });

    it("TC-ORC-TGT-7：既非 enabled 也非 disabled 的部署两个计数都不进（C-107：状态过滤在 SQL 里）", async () => {
      const pool = new FakePool([
        {
          contains: "JOIN agents a ON a.id = d.agent_id",
          rows: [deploymentRow({ status: "draft" })],
        },
      ]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const candidates = await repository.listCandidates(
        ctx,
        "demo-agent",
        "run",
        FIXTURE.environment_id,
      );

      expect(candidates.enabled_count).toBe(0);
      expect(candidates.disabled_count).toBe(0);
      expect(candidates.capable).toHaveLength(0);
    });

    it("TC-ORC-TGT-8：Manifest 缺字段时按共享缺省补齐（readInvocationRoute 是唯一缺省语义）", async () => {
      const pool = new FakePool([
        {
          contains: "JOIN agents a ON a.id = d.agent_id",
          rows: [deploymentRow({ manifest: null, config: null, instance_id: null })],
        },
      ]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const candidates = await repository.listCandidates(
        ctx,
        "demo-agent",
        "run",
        FIXTURE.environment_id,
      );

      const route = candidates.capable[0];
      expect(route?.base_url).toBe("");
      expect(route?.invoke_path).toBe("/v1/invoke");
      expect(route?.contract_mode).toBe("native");
      expect(route?.timeout_ms).toBe(30000);
      expect(route?.max_concurrency).toBe(0);
      expect(route?.rate_limit_qps).toBe(0);
      expect(route?.auth_type).toBe("none");
      expect(route?.auth_header).toBeUndefined();
      expect(route?.secret_ref).toBeUndefined();
      expect(route?.config).toEqual({});
      expect(route?.instance_id).toBeUndefined();
    });

    it("TC-ORC-TGT-9：环境 id 显式传参，不走项目默认环境回落（C-112）", async () => {
      const pool = new FakePool([
        { contains: "JOIN agents a ON a.id = d.agent_id", rows: [deploymentRow()] },
      ]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      await repository.listCandidates(ctx, "demo-agent", "run", "env_OTHER");

      expect(pool.businessQueries()[0]?.params).toEqual([
        FIXTURE.tenant_id,
        FIXTURE.project_id,
        "env_OTHER",
        "run",
        "demo-agent",
      ]);
    });
  });

  describe("TC-ORC-TGT-10 能力声明", () => {
    it("TC-ORC-TGT-10：查到行 → 布尔列归一、schema 缺省为空对象", async () => {
      const pool = new FakePool([
        {
          contains: "FROM capabilities",
          rows: [
            {
              name: "run",
              input_schema: { type: "object" },
              output_schema: null,
              supports_stream: true,
              supports_async: null,
              dangerous: false,
            },
          ],
        },
      ]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const capability = await repository.findCapability(ctx, FIXTURE.version_id, "run");

      expect(capability).toEqual({
        name: "run",
        input_schema: { type: "object" },
        output_schema: {},
        supports_stream: true,
        supports_async: false,
        dangerous: false,
      });
    });

    it("TC-ORC-TGT-11：可空布尔列为 NULL → 归一成 false（不是 undefined）", async () => {
      const pool = new FakePool([
        {
          contains: "FROM capabilities",
          rows: [
            {
              name: "run",
              input_schema: null,
              output_schema: null,
              supports_stream: null,
              supports_async: null,
              dangerous: null,
            },
          ],
        },
      ]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const capability = await repository.findCapability(ctx, FIXTURE.version_id, "run");

      expect(capability?.supports_stream).toBe(false);
      expect(capability?.supports_async).toBe(false);
      expect(capability?.dangerous).toBe(false);
      expect(capability?.input_schema).toEqual({});
    });

    it("TC-ORC-TGT-12：查不到行 → 返回 null", async () => {
      const pool = new FakePool([]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const capability = await repository.findCapability(ctx, FIXTURE.version_id, "run");

      expect(capability).toBeNull();
    });
  });

  describe("TC-ORC-TGT-13 钉死部署", () => {
    it("TC-ORC-TGT-13：带 version → 命中该版本，SQL 用 $5 传版本号", async () => {
      const pool = new FakePool([{ contains: "AND d.agent_id = $4", rows: [deploymentRow()] }]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const route = await repository.findPinnedDeployment(
        ctx,
        FIXTURE.agent_id,
        "1.0.0",
        FIXTURE.environment_id,
      );

      expect(route?.deployment_id).toBe(FIXTURE.deployment_id);
      expect(pool.businessQueries()[0]?.params).toEqual([
        FIXTURE.tenant_id,
        FIXTURE.project_id,
        FIXTURE.environment_id,
        FIXTURE.agent_id,
        "1.0.0",
      ]);
    });

    it("TC-ORC-TGT-14：不带 version → 版本参数落 NULL（$5::text IS NULL 分支）", async () => {
      const pool = new FakePool([{ contains: "AND d.agent_id = $4", rows: [deploymentRow()] }]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const route = await repository.findPinnedDeployment(
        ctx,
        FIXTURE.agent_id,
        undefined,
        FIXTURE.environment_id,
      );

      expect(route).not.toBeNull();
      expect(pool.businessQueries()[0]?.params[4]).toBeNull();
    });

    it("TC-ORC-TGT-15：查不到行 → 返回 null", async () => {
      const pool = new FakePool([]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const route = await repository.findPinnedDeployment(
        ctx,
        FIXTURE.agent_id,
        "1.0.0",
        FIXTURE.environment_id,
      );

      expect(route).toBeNull();
    });
  });

  describe("TC-ORC-TGT-16 子编排", () => {
    it("TC-ORC-TGT-16：查到 → 返回 id / name / version / dsl 快照", async () => {
      const dsl = { schema_version: "1.0", name: "child", nodes: [], edges: [] };
      const pool = new FakePool([
        {
          contains: "FROM orchestrations",
          rows: [
            {
              id: FIXTURE.orchestration_id,
              name: "child",
              version: "1.0.0",
              dsl,
            },
          ],
        },
      ]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const subflow = await repository.findSubflow(ctx, "child", FIXTURE.environment_id);

      expect(subflow).toEqual({
        id: FIXTURE.orchestration_id,
        name: "child",
        version: "1.0.0",
        dsl,
      });
    });

    it("TC-ORC-TGT-17：查不到 → 返回 null", async () => {
      const pool = new FakePool([]);
      const repository = new PostgresOrchestrationTargetRepository(asPool(pool));

      const subflow = await repository.findSubflow(ctx, "child", FIXTURE.environment_id);

      expect(subflow).toBeNull();
    });
  });
});
