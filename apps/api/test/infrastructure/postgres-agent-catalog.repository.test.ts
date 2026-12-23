/**
 * 智能体目录仓储（PostgreSQL）的 SQL 契约测试。
 *
 * 被测对象：`apps/api/src/infrastructure/catalog/postgres-agent-catalog.repository.ts`。
 *
 * 用例编号：TC-AGENT-REPO-1 ~ TC-AGENT-REPO-10。
 *
 * ## 这个测试在守什么
 *
 * 仓储层不参与业务判断，它守的是**四条硬约束**：
 *
 *   ① 每条 SQL 都带 `tenant_id`（ES-56：RLS 是兜底，不是应用层校验）；
 *   ② 禁止 `SELECT *`（ES-54）——否则会把信封密文、审计列一起拉出来；
 *   ③ 需要原子性的写操作必须在**同一个事务**里（CT-56 / CT-57）；
 *   ④ `UPDATE` 只碰**白名单列**——调用方传什么都不能改到别的列上。
 *
 * 这些约束没法靠"跑一次看看对不对"来保证，但**可以**靠"生成的 SQL 长什么样"
 * 来保证——所以这里的断言对象是 SQL 文本，不是返回值。
 */

import type { Pool } from "pg";

import { PostgresAgentCatalogRepository } from "../../src/infrastructure/catalog/postgres-agent-catalog.repository";
import { FakePool, FIXTURE, requestContext } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

function repository(pool: FakePool): PostgresAgentCatalogRepository {
  return new PostgresAgentCatalogRepository(asPool(pool));
}

/** 目录对象的行形状。 */
const AGENT_ROW = {
  id: FIXTURE.agent_id,
  name: "reviewer",
  display_name: "审查助手",
  type: "api_agent",
  vendor: null,
  description: "用于测试的样例智能体。",
  tags: ["review"],
  owner_team: "质量组",
  status: "active",
  latest_active_version_id: FIXTURE.version_id,
  created_at: new Date("2026-01-01T00:00:00.000Z"),
  updated_at: new Date("2026-01-01T00:00:00.000Z"),
};

/** 列表行的行形状。 */
const LIST_ROW = {
  ...AGENT_ROW,
  deployment_id: FIXTURE.deployment_id,
  version_id: FIXTURE.version_id,
  version: "1.0.0",
  environment_id: FIXTURE.environment_id,
  runtime_status: "online",
  weight: 100,
  calls: 120,
  errors: 2,
  p99_latency_ms: 180,
  last_heartbeat_at: new Date("2026-01-01T00:00:00.000Z"),
};

/** 判断若干条 SQL 是否落在同一个 `BEGIN` / `COMMIT` 之间。 */
function inSameTransaction(pool: FakePool, markers: readonly string[]): boolean {
  const sqls = pool.recorded.map((query) => query.sql);
  const begin = sqls.findIndex((sql) => /^\s*BEGIN\s*$/i.test(sql));
  const commit = sqls.findIndex((sql) => /^\s*COMMIT\s*$/i.test(sql));
  if (begin < 0 || commit < 0) {
    return false;
  }
  return markers.every((marker) =>
    sqls.some((sql, index) => index > begin && index < commit && sql.includes(marker)),
  );
}

describe("PostgresAgentCatalogRepository", () => {
  describe("TC-AGENT-REPO-1 列表的租户与项目边界", () => {
    it("SQL 同时带 tenant_id 与 project_id，且不出现 SELECT *", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "1" }] },
        { contains: "FROM agent_deployments d", rows: [LIST_ROW] },
      ]);

      await repository(pool).listProjectAgents(CTX, {}, 1, 20);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("d.tenant_id = $1");
      expect(sql).toContain("d.project_id = $2");
      expect(sql).not.toContain("SELECT *");
      expect(sql).toContain("a.display_name");
      expect(sql).toContain("d.runtime_status");
    });

    it("过滤条件按需拼接，且都是参数化的", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "0" }] },
        { contains: "FROM agent_deployments d", rows: [] },
      ]);

      await repository(pool).listProjectAgents(
        CTX,
        {
          environment: FIXTURE.environment_id,
          type: "api_agent",
          runtime_status: "online",
          tag: "review",
          keyword: "审查",
          status: "active",
        },
        1,
        20,
      );

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("d.environment_id = $3");
      expect(sql).toContain("a.type = $4");
      expect(sql).toContain("d.runtime_status = $5");
      expect(sql).toContain("ANY(a.tags)");
      expect(sql).toContain("ILIKE");
      expect(sql).toContain("a.status = $8");
      // 过滤条件的值必须走占位符，不能拼进 SQL 文本。
      expect(sql).not.toContain(FIXTURE.environment_id);
    });

    it("返回的行被适配成列表行形状", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "1" }] },
        { contains: "FROM agent_deployments d", rows: [LIST_ROW] },
      ]);

      const page = await repository(pool).listProjectAgents(CTX, {}, 1, 20);

      expect(page.total).toBe(1);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]?.agent_id).toBe(FIXTURE.agent_id);
      expect(page.items[0]?.deployment_id).toBe(FIXTURE.deployment_id);
      expect(page.items[0]?.runtime_status).toBe("online");
      expect(page.items[0]?.last_heartbeat_at).toBe("2026-01-01T00:00:00.000Z");
    });
  });

  describe("TC-AGENT-REPO-2 列表排序", () => {
    it("按部署创建时间倒序，同一时间按 id 倒序", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "0" }] },
        { contains: "FROM agent_deployments d", rows: [] },
      ]);

      await repository(pool).listProjectAgents(CTX, {}, 1, 20);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("ORDER BY d.created_at DESC, d.id DESC");
    });
  });

  describe("TC-AGENT-REPO-3 跨租户不可见", () => {
    it("查不到行 → 空列表、total 0，不报错", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "0" }] },
        { contains: "FROM agent_deployments d", rows: [] },
      ]);

      const page = await repository(pool).listProjectAgents(CTX, {}, 1, 20);

      expect(page.items).toEqual([]);
      expect(page.total).toBe(0);
    });

    it("详情查不到 → null（RLS 静默过滤不是越权信号）", async () => {
      const pool = new FakePool();

      const detail = await repository(pool).findAgentDetail(CTX, FIXTURE.agent_id);

      expect(detail).toBeNull();
    });
  });

  describe("TC-AGENT-REPO-4 更新只碰白名单列", () => {
    it("UPDATE 只写白名单列，且带 tenant_id 条件", async () => {
      const pool = new FakePool();

      await repository(pool).updateAgentFields(CTX, FIXTURE.agent_id, {
        display_name: "新名字",
        owner_team: "平台组",
      });

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("UPDATE agents");
      expect(sql).toContain("tenant_id = $1");
      expect(sql).toContain("display_name = $3");
      expect(sql).toContain("owner_team = $4");
      // 非白名单列一个都不许出现。
      expect(sql).not.toMatch(/\bname\s*=\s*\$/);
      expect(sql).not.toContain("latest_active_version_id");
      expect(sql).not.toContain("created_by");
      expect(sql).not.toMatch(/\btype\s*=\s*\$/);
    });

    it("补丁为空 → 不发 UPDATE", async () => {
      const pool = new FakePool();

      await repository(pool).updateAgentFields(CTX, FIXTURE.agent_id, {});

      expect(pool.businessQueries()).toHaveLength(0);
    });
  });

  describe("TC-AGENT-REPO-5 软删除与部署废弃同事务", () => {
    it("目录对象置 deleted 与部署转 deprecated 在同一个事务里", async () => {
      const pool = new FakePool([{ contains: "UPDATE agent_deployments", rows: [], rowCount: 2 }]);

      const result = await repository(pool).softDeleteAgent(CTX, FIXTURE.agent_id);

      expect(result.deprecated_deployments).toBe(2);
      expect(inSameTransaction(pool, ["UPDATE agents", "UPDATE agent_deployments"])).toBe(true);
      const deploymentsSql =
        pool.businessQueries().find((query) => query.sql.includes("UPDATE agent_deployments"))
          ?.sql ?? "";
      expect(deploymentsSql).toContain("'deprecated'");
      expect(deploymentsSql).toContain("tenant_id = $1");
    });
  });

  describe("TC-AGENT-REPO-6 版本落库同事务", () => {
    it("版本 + 能力 + latest_active_version_id + 旧版本废弃 + 审计同事务", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_versions", rows: [{ id: FIXTURE.version_id }], rowCount: 1 },
      ]);

      const result = await repository(pool).persistVersion(CTX, {
        version_id: "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        agent_id: FIXTURE.agent_id,
        version: "2.0.0",
        manifest: { agent: { name: "reviewer", version: "2.0.0" } },
        manifest_hash: "a".repeat(64),
        deprecate_after: undefined,
        retire_after: undefined,
        capabilities: [
          {
            capability_id: "cap_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            name: "review",
            description: "审查文本。",
            input_schema: { type: "object" },
            output_schema: { type: "object" },
            supports_stream: false,
            supports_async: false,
            dangerous: false,
            tags: [],
          },
        ],
        deprecate_version_ids: [FIXTURE.version_id],
        created_by: FIXTURE.subject,
        audits: [
          {
            action: "agent_version.create",
            resource_type: "agent_version",
            resource_id: "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            detail: { version: "2.0.0" },
          },
          {
            action: "agent_version.deprecate",
            resource_type: "agent_version",
            resource_id: FIXTURE.version_id,
            detail: { version: "1.0.0" },
          },
        ],
      });

      expect(result.version_id).toBe("agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(result.deprecated_version_ids).toEqual([FIXTURE.version_id]);
      expect(
        inSameTransaction(pool, [
          "INSERT INTO agent_versions",
          "INSERT INTO capabilities",
          "UPDATE agents",
          "UPDATE agent_versions",
          "INSERT INTO audit_events",
        ]),
      ).toBe(true);

      const sqls = pool.businessQueries().map((query) => query.sql);
      expect(sqls.some((sql) => sql.includes("latest_active_version_id"))).toBe(true);
      expect(sqls.some((sql) => sql.includes("'deprecated'"))).toBe(true);
    });

    it("实际没被废弃的版本不写废弃审计", async () => {
      const pool = new FakePool([{ contains: "UPDATE agent_versions", rows: [], rowCount: 0 }]);

      await repository(pool).persistVersion(CTX, {
        version_id: "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        agent_id: FIXTURE.agent_id,
        version: "2.0.0",
        manifest: { agent: { name: "reviewer", version: "2.0.0" } },
        manifest_hash: "a".repeat(64),
        deprecate_after: undefined,
        retire_after: undefined,
        capabilities: [],
        deprecate_version_ids: [FIXTURE.version_id],
        created_by: FIXTURE.subject,
        audits: [
          {
            action: "agent_version.create",
            resource_type: "agent_version",
            resource_id: "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            detail: { version: "2.0.0" },
          },
          {
            action: "agent_version.deprecate",
            resource_type: "agent_version",
            resource_id: FIXTURE.version_id,
            detail: { version: "1.0.0" },
          },
        ],
      });

      const auditSqls = pool
        .businessQueries()
        .filter((query) => query.sql.includes("INSERT INTO audit_events"));
      expect(auditSqls).toHaveLength(1);
      expect(auditSqls[0]?.params).toContain("agent_version.create");
    });
  });

  describe("TC-AGENT-REPO-7 单对象查询", () => {
    it("查得到 → 适配成目录对象；查不到 → null", async () => {
      const pool = new FakePool([{ contains: "FROM agents a", rows: [AGENT_ROW] }]);

      const found = await repository(pool).findAgent(CTX, FIXTURE.agent_id);

      expect(found?.agent_id).toBe(FIXTURE.agent_id);
      expect(found?.name).toBe("reviewer");
      expect(found?.status).toBe("active");
      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("a.tenant_id = $1");
      expect(sql).toContain("a.id = $2");
      expect(sql).not.toContain("SELECT *");

      const empty = new FakePool();
      expect(await repository(empty).findAgent(CTX, FIXTURE.agent_id)).toBeNull();
    });

    it("库里的空值被归一成 undefined / 空数组，而不是 null", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agents a",
          rows: [
            {
              ...AGENT_ROW,
              display_name: null,
              vendor: null,
              description: null,
              tags: null,
              owner_team: null,
              latest_active_version_id: null,
            },
          ],
        },
      ]);

      const record = await repository(pool).findAgent(CTX, FIXTURE.agent_id);

      expect(record?.display_name).toBeUndefined();
      expect(record?.vendor).toBeUndefined();
      expect(record?.description).toBeUndefined();
      expect(record?.tags).toEqual([]);
      expect(record?.owner_team).toBeUndefined();
      expect(record?.latest_active_version_id).toBeUndefined();
    });
  });

  describe("TC-AGENT-REPO-8 详情装配", () => {
    const DEPLOYMENT_ROW = {
      id: FIXTURE.deployment_id,
      version_id: FIXTURE.version_id,
      version: "1.0.0",
      environment_id: FIXTURE.environment_id,
      runtime_status: "online",
      weight: 100,
      manifest: {
        runtime: {
          base_url: "http://agent.internal.example.com",
          invoke_path: "/v1/invoke",
          health_path: "/v1/health",
          contract_mode: "native",
        },
      },
    };

    const CAPABILITY_ROW = {
      id: "cap_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      name: "review",
      description: "审查文本。",
      input_schema: { type: "object" },
      output_schema: { type: "object" },
      supports_stream: false,
      supports_async: false,
      dangerous: false,
      tags: ["review"],
    };

    const VERSION_ROW = {
      id: FIXTURE.version_id,
      agent_id: FIXTURE.agent_id,
      version: "1.0.0",
      status: "active",
      manifest_hash: "a".repeat(64),
      changelog: null,
      deprecate_after: null,
      retire_after: null,
      created_at: new Date("2026-01-01T00:00:00.000Z"),
    };

    const CREDENTIAL_ROW = {
      inbound_count: "2",
      outbound_count: "1",
      expiring_at: new Date("2026-06-01T00:00:00.000Z"),
    };

    const DEPENDENCY_ROW = {
      source_agent_id: FIXTURE.agent_id,
      source_capability: "review",
      target_agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      target_capability: null,
      kind: "business_dep",
      source: "manifest",
    };

    it("目录对象、部署、能力、版本、凭证概览、依赖边一次装配齐", async () => {
      const pool = new FakePool([
        { contains: "FROM agents a", rows: [AGENT_ROW] },
        { contains: "FROM agent_deployments d", rows: [DEPLOYMENT_ROW] },
        { contains: "FROM capabilities", rows: [CAPABILITY_ROW] },
        { contains: "FROM agent_versions", rows: [VERSION_ROW] },
        { contains: "FROM agent_credentials_inbound", rows: [CREDENTIAL_ROW] },
        { contains: "FROM agent_dependencies", rows: [DEPENDENCY_ROW] },
      ]);

      const detail = await repository(pool).findAgentDetail(CTX, FIXTURE.agent_id);

      expect(detail).not.toBeNull();
      expect(detail?.agent.agent_id).toBe(FIXTURE.agent_id);
      expect(detail?.deployment?.deployment_id).toBe(FIXTURE.deployment_id);
      expect(detail?.deployment?.runtime_status).toBe("online");
      expect(detail?.capabilities).toHaveLength(1);
      expect(detail?.capabilities[0]?.capability_id).toBe(CAPABILITY_ROW.id);
      expect(detail?.versions).toHaveLength(1);
      expect(detail?.versions[0]?.version_id).toBe(FIXTURE.version_id);
      expect(detail?.credential_status.inbound_count).toBe(2);
      expect(detail?.credential_status.outbound_count).toBe(1);
      expect(detail?.credential_status.expiring_at).toBe("2026-06-01T00:00:00.000Z");
      expect(detail?.dependencies).toHaveLength(1);
      expect(detail?.dependencies[0]?.kind).toBe("business_dep");
      expect(detail?.dependencies[0]?.source).toBe("manifest");
      expect(detail?.dependencies[0]?.target_capability).toBeUndefined();
      expect(detail?.endpoints?.base_url).toBe("http://agent.internal.example.com");
      expect(detail?.endpoints?.contract_mode).toBe("native");
    });

    it("本项目下没有部署 → 部署与接入端点都是 undefined", async () => {
      const pool = new FakePool([
        { contains: "FROM agents a", rows: [AGENT_ROW] },
        { contains: "FROM agent_deployments d", rows: [] },
        { contains: "FROM capabilities", rows: [] },
        { contains: "FROM agent_versions", rows: [] },
        { contains: "FROM agent_credentials_inbound", rows: [] },
        { contains: "FROM agent_dependencies", rows: [] },
      ]);

      const detail = await repository(pool).findAgentDetail(CTX, FIXTURE.agent_id);

      expect(detail?.deployment).toBeUndefined();
      expect(detail?.endpoints).toBeUndefined();
      expect(detail?.capabilities).toEqual([]);
      expect(detail?.versions).toEqual([]);
      expect(detail?.dependencies).toEqual([]);
      expect(detail?.credential_status.inbound_count).toBe(0);
      expect(detail?.credential_status.expiring_at).toBeUndefined();
    });

    it("凭证概览只取计数与到期时刻，SQL 里不出现明文或密文列", async () => {
      const pool = new FakePool([
        { contains: "FROM agents a", rows: [AGENT_ROW] },
        { contains: "FROM agent_deployments d", rows: [] },
        { contains: "FROM capabilities", rows: [] },
        { contains: "FROM agent_versions", rows: [] },
        { contains: "FROM agent_credentials_inbound", rows: [CREDENTIAL_ROW] },
        { contains: "FROM agent_dependencies", rows: [] },
      ]);

      await repository(pool).findAgentDetail(CTX, FIXTURE.agent_id);

      const credentialSql =
        pool.businessQueries().find((query) => query.sql.includes("FROM agent_credentials_inbound"))
          ?.sql ?? "";
      expect(credentialSql).toContain("count(*)");
      expect(credentialSql).toContain("min(e.expires_at)");
      expect(credentialSql).not.toContain("ciphertext");
      expect(credentialSql).not.toContain("key_hash");
      expect(credentialSql).not.toContain("secret");
    });
  });

  describe("TC-AGENT-REPO-9 版本查询", () => {
    it("按版本号查版本 → 查得到时带出 manifest_hash 与状态", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_versions",
          rows: [
            {
              id: FIXTURE.version_id,
              version: "1.0.0",
              manifest_hash: "b".repeat(64),
              status: "active",
              created_at: new Date("2026-01-01T00:00:00.000Z"),
            },
          ],
        },
      ]);

      const existing = await repository(pool).findVersionByVersion(CTX, FIXTURE.agent_id, "1.0.0");

      expect(existing?.version_id).toBe(FIXTURE.version_id);
      expect(existing?.manifest_hash).toBe("b".repeat(64));
      expect(existing?.status).toBe("active");
      expect(existing?.created_at).toBe("2026-01-01T00:00:00.000Z");
      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("tenant_id = $1");
      expect(sql).toContain("agent_id = $2");
      expect(sql).toContain("version = $3");
    });

    it("按版本号查版本 → 查不到时是 null（不是抛错）", async () => {
      const pool = new FakePool();

      expect(
        await repository(pool).findVersionByVersion(CTX, FIXTURE.agent_id, "9.9.9"),
      ).toBeNull();
    });

    it("活跃版本列表 → 按创建时间倒序返回，空集合是空数组", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_versions",
          rows: [
            {
              id: FIXTURE.version_id,
              version: "1.0.0",
              manifest: { agent: { name: "reviewer" } },
              manifest_hash: "c".repeat(64),
              created_at: new Date("2026-01-01T00:00:00.000Z"),
            },
          ],
        },
      ]);

      const versions = await repository(pool).findActiveVersions(CTX, FIXTURE.agent_id);

      expect(versions).toHaveLength(1);
      expect(versions[0]?.version).toBe("1.0.0");
      expect(versions[0]?.manifest).toEqual({ agent: { name: "reviewer" } });
      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("status = 'active'");
      expect(sql).toContain("ORDER BY created_at DESC, id DESC");

      const empty = new FakePool();
      expect(await repository(empty).findActiveVersions(CTX, FIXTURE.agent_id)).toEqual([]);
    });
  });

  describe("TC-AGENT-REPO-10 列表行的取值收敛", () => {
    it("指标为空时 qps / error_rate 归零，p99 与心跳时间缺省", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "1" }] },
        {
          contains: "FROM agent_deployments d",
          rows: [
            {
              ...LIST_ROW,
              calls: null,
              errors: null,
              p99_latency_ms: null,
              last_heartbeat_at: null,
            },
          ],
        },
      ]);

      const page = await repository(pool).listProjectAgents(CTX, {}, 1, 20);

      expect(page.items[0]?.qps).toBe(0);
      expect(page.items[0]?.error_rate).toBe(0);
      expect(page.items[0]?.p99_latency_ms).toBeUndefined();
      expect(page.items[0]?.last_heartbeat_at).toBeUndefined();
    });

    it("脏数据收敛到闭集内：类型、目录状态、运行时状态", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "1" }] },
        {
          contains: "FROM agent_deployments d",
          rows: [
            {
              ...LIST_ROW,
              type: "unknown_type",
              status: "weird",
              runtime_status: "weird",
            },
          ],
        },
      ]);

      const page = await repository(pool).listProjectAgents(CTX, {}, 1, 20);

      expect(page.items[0]?.type).toBe("api_agent");
      expect(page.items[0]?.status).toBe("active");
      expect(page.items[0]?.runtime_status).toBe("unknown");
    });

    it("归档与已删除是目录状态的另外两个取值", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "2" }] },
        {
          contains: "FROM agent_deployments d",
          rows: [
            { ...LIST_ROW, status: "archived" },
            { ...LIST_ROW, status: "deleted" },
          ],
        },
      ]);

      const page = await repository(pool).listProjectAgents(CTX, {}, 1, 20);

      expect(page.items.map((item) => item.status)).toEqual(["archived", "deleted"]);
    });

    it("调用量换算成最近 5 分钟的 QPS，错误率按占比算", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "1" }] },
        {
          contains: "FROM agent_deployments d",
          rows: [{ ...LIST_ROW, calls: 300, errors: 6, p99_latency_ms: "180" }],
        },
      ]);

      const page = await repository(pool).listProjectAgents(CTX, {}, 1, 20);

      expect(page.items[0]?.qps).toBe(1);
      expect(page.items[0]?.error_rate).toBe(0.02);
      expect(page.items[0]?.p99_latency_ms).toBe(180);
    });
  });

  /**
   * TC-AGENT-REPO-11：分页占位符的编号。
   *
   * 这组用例是被一次**真实压测**逼出来的：
   * `GET /v1/projects/{pid}/agents` 在真实 PostgreSQL 上 100% 返回 500，
   * 错误是 `could not determine data type of parameter $3`——
   * 也就是说 SQL 引用了一个**没有被用到**的参数位（分页的 `LIMIT` / `OFFSET`
   * 编号整体后移了一位），PostgreSQL 因此无法推断它的类型，直接拒绝这条语句。
   *
   * 假连接池**不会**报这个错（它只按 `contains` 匹配、照单全收参数），
   * 所以这类缺陷在单元测试里是隐形的——只有断言"占位符编号必须连续覆盖
   * 1..参数个数"才拦得住它。
   */
  describe("TC-AGENT-REPO-11 分页占位符编号", () => {
    /** 取出一条查询里的占位符编号（去重、升序）。 */
    function placeholdersOf(sql: string): number[] {
      return [...new Set([...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])))].sort(
        (a, b) => a - b,
      );
    }

    it("无过滤条件时，占位符编号连续覆盖 1..参数个数", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "0" }] },
        { contains: "FROM agent_deployments d", rows: [] },
      ]);

      await repository(pool).listProjectAgents(CTX, {}, 2, 20);

      const query = pool.businessQueries()[0];
      const sql = query?.sql ?? "";
      const paramCount = query?.params.length ?? 0;
      expect(placeholdersOf(sql)).toEqual(
        Array.from({ length: paramCount }, (_value, index) => index + 1),
      );
      // 分页参数是最后两个：LIMIT 取 page_size，OFFSET 取 offset。
      expect(sql).toContain("LIMIT $3");
      expect(sql).toContain("OFFSET $4");
    });

    it("带过滤条件时，占位符编号同样连续（过滤条件会往后挪编号）", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "0" }] },
        { contains: "FROM agent_deployments d", rows: [] },
      ]);

      await repository(pool).listProjectAgents(CTX, { type: "api_agent" }, 1, 20);

      const query = pool.businessQueries()[0];
      const sql = query?.sql ?? "";
      const paramCount = query?.params.length ?? 0;
      expect(placeholdersOf(sql)).toEqual(
        Array.from({ length: paramCount }, (_value, index) => index + 1),
      );
      expect(sql).toContain("a.type = $3");
      expect(sql).toContain("LIMIT $4");
      expect(sql).toContain("OFFSET $5");
    });

    it("计数查询只带过滤参数，不带分页参数", async () => {
      const pool = new FakePool([
        { contains: "AS total", rows: [{ total: "0" }] },
        { contains: "FROM agent_deployments d", rows: [] },
      ]);

      await repository(pool).listProjectAgents(CTX, { type: "api_agent" }, 1, 20);

      const countQuery = pool.businessQueries().find((query) => query.sql.includes("AS total"));
      const sql = countQuery?.sql ?? "";
      const paramCount = countQuery?.params.length ?? 0;
      expect(placeholdersOf(sql)).toEqual(
        Array.from({ length: paramCount }, (_value, index) => index + 1),
      );
      expect(sql).not.toContain("LIMIT");
      expect(sql).not.toContain("OFFSET");
    });
  });
});
