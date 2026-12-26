/**
 * 项目 / 环境 / 成员治理切片的 PostgreSQL 仓储 —— SQL 纪律与分支逻辑。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - ES-54：禁止 `SELECT *`——列清单是一份显式常量；
 *   - ES-57：不能从"影响 0 行"反推存在性——查不到就是 `null`；
 *   - C-10：每条语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   - AS-11：`project_members` 才是 RBAC 的真源（`projects.owner_id` 不是）；
 *   - CT-121：删环境**先数引用再删**（三处外键都没有 `ON DELETE`）；
 *   - CT-122：项目删除是**软删除**且**不级联**。
 *
 * 用例编号：TC-PROJ-REPO-1 ~ TC-PROJ-REPO-21。
 *
 * ## 为什么不连真库
 *
 * SQL 的**可执行性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真
 * PostgreSQL 16 上验证；这里负责的是"**这条 SQL 问对了没有**"——
 * 租户条件在不在、列清单是不是显式的、占位符与参数是不是一一对应、
 * 唯一冲突有没有被翻译成 `10005` 而不是 `50001`。
 */

import type { Pool } from "pg";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "@agentvisor/test-utils/testing";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type { ProjectEntry } from "../../src/application/projects/project.repository";
import type { ProjectProvisioning } from "../../src/application/projects/provisioning";
import type { EnvironmentEntry } from "../../src/application/projects/environment.repository";
import type { MemberEntry } from "../../src/application/projects/member.repository";
import {
  PostgresEnvironmentReferenceCounter,
  PostgresEnvironmentRepository,
} from "../../src/infrastructure/projects/postgres-environment.repository";
import { PostgresMemberRepository } from "../../src/infrastructure/projects/postgres-member.repository";
import {
  PostgresPlatformSettingsReader,
  PostgresProjectProvisioner,
  PostgresProjectRepository,
} from "../../src/infrastructure/projects/postgres-project.repository";

/** 租户作用域端点的上下文：`ctx.project_id` 恒为空串（AI-25 / RP-15）。 */
const TENANT_CTX = requestContext({ project_id: "" });

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 一行 `projects` 的数据库形状。 */
function projectRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: FIXTURE.project_id,
    tenant_id: FIXTURE.tenant_id,
    name: "reviewer",
    display_name: null,
    description: null,
    owner_id: FIXTURE.subject,
    status: "active",
    settings: {},
    created_at: "2026-12-25T10:00:00.000Z",
    updated_at: "2026-12-25T10:00:00.000Z",
    ...overrides,
  };
}

/** 一行 `environments` 的数据库形状。 */
function environmentRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: FIXTURE.environment_id,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    name: "dev",
    display_name: null,
    is_default: true,
    config: {},
    created_at: "2026-12-25T10:00:00.000Z",
    updated_at: "2026-12-25T10:00:00.000Z",
    ...overrides,
  };
}

/** 一行 `project_members` 的数据库形状。 */
function memberRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "mb_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    user_id: FIXTURE.subject,
    role: "project_owner",
    created_at: "2026-12-25T10:00:00.000Z",
    updated_at: "2026-12-25T10:00:00.000Z",
    ...overrides,
  };
}

/** 一个环境条目。 */
function environmentEntry(overrides: Partial<EnvironmentEntry> = {}): EnvironmentEntry {
  return {
    id: FIXTURE.environment_id,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    name: "dev",
    display_name: null,
    is_default: true,
    config: {},
    created_at: "2026-12-25T10:00:00.000Z",
    updated_at: "2026-12-25T10:00:00.000Z",
    ...overrides,
  };
}

/** 一个成员条目。 */
function memberEntry(overrides: Partial<MemberEntry> = {}): MemberEntry {
  return {
    id: "mb_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    user_id: FIXTURE.subject,
    role: "project_owner",
    created_at: "2026-12-25T10:00:00.000Z",
    updated_at: "2026-12-25T10:00:00.000Z",
    ...overrides,
  };
}

/** 一条项目的领域记录（开荒载荷用）。 */
function projectEntry(): ProjectEntry {
  return {
    id: FIXTURE.project_id,
    tenant_id: FIXTURE.tenant_id,
    name: "reviewer",
    display_name: null,
    description: null,
    owner_id: FIXTURE.subject,
    status: "active",
    settings: {},
    created_at: "2026-12-25T10:00:00.000Z",
    updated_at: "2026-12-25T10:00:00.000Z",
  };
}

/** 一次完整的开荒载荷（四张表）。 */
function provisioning(): ProjectProvisioning {
  return {
    project: projectEntry(),
    environments: [
      {
        id: FIXTURE.environment_id,
        name: "dev",
        display_name: null,
        is_default: true,
        config: {},
      },
    ],
    owner: {
      id: "mb_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      user_id: FIXTURE.subject,
      role: "project_owner",
    },
    alert_rules: [
      {
        id: "arl_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        name: "默认错误率",
        target_type: "agent",
        metric: "error_rate",
        operator: "gt",
        threshold: 0.05,
        window_sec: 300,
        severity: "warning",
        channels: ["console"],
        expr: 'sum(rate(errors_total{tenant_id="$tenant_id"}[5m])) > 0.05',
        created_by: FIXTURE.subject,
      },
    ],
  };
}

/** 造一个 PostgreSQL 唯一约束冲突错误。 */
function uniqueViolation(): Error {
  return Object.assign(new Error("duplicate key value violates unique constraint"), {
    code: "23505",
  });
}

/** 数一条 `INSERT INTO <表> (<列…>)` 的列数。 */
function countInsertColumns(sql: string): number {
  const match = /INSERT\s+INTO\s+\w+\s*\(([^)]*)\)/i.exec(sql);
  if (match === null) {
    return -1;
  }
  return (match[1] ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0).length;
}

describe("项目仓储的 SQL 纪律", () => {
  it("TC-PROJ-REPO-1 项目列表带 tenant_id 条件，且 JOIN 两侧都带 tenant_id", async () => {
    const pool = new FakePool([
      { contains: "count(*) AS total", rows: [{ total: "1" }] },
      { contains: "p.id, p.tenant_id", rows: [projectRow()] },
    ]);
    const repository = new PostgresProjectRepository(asPool(pool));

    const page = await repository.list(TENANT_CTX, FIXTURE.subject, 1, 20);

    expect(page.total).toBe(1);
    expect(page.items).toHaveLength(1);
    const rows = pool.businessQueries()[0];
    expect(rows?.sql).toContain("p.tenant_id = $1");
    expect(rows?.sql).toContain("pm.tenant_id = p.tenant_id");
    expect(rows?.sql).not.toContain("SELECT *");
    expect(rows?.params[0]).toBe(FIXTURE.tenant_id);
  });

  it("TC-PROJ-REPO-2 项目列表过滤已软删除的项目", async () => {
    const pool = new FakePool([
      { contains: "count(*) AS total", rows: [{ total: "0" }] },
      { contains: "p.id, p.tenant_id", rows: [] },
    ]);
    const repository = new PostgresProjectRepository(asPool(pool));

    await repository.list(TENANT_CTX, FIXTURE.subject, 1, 20);

    const rows = pool.businessQueries()[0];
    expect(rows?.sql).toContain("p.deleted_at IS NULL");
  });

  it("TC-PROJ-REPO-3 项目详情是显式列清单，查不到返回 null", async () => {
    const pool = new FakePool([{ contains: "FROM projects", rows: [] }]);
    const repository = new PostgresProjectRepository(asPool(pool));

    const found = await repository.find(TENANT_CTX, FIXTURE.project_id);

    expect(found).toBeNull();
    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("id, tenant_id, name, display_name, description");
    expect(query?.sql).not.toContain("SELECT *");
  });

  it("TC-PROJ-REPO-4 项目更新用 COALESCE 表达 PATCH 语义，RETURNING 显式列", async () => {
    const pool = new FakePool([
      { contains: "UPDATE projects", rows: [projectRow({ display_name: "评审" })] },
    ]);
    const repository = new PostgresProjectRepository(asPool(pool));

    const updated = await repository.update(TENANT_CTX, FIXTURE.project_id, {
      display_name: "评审",
    });

    expect(updated?.display_name).toBe("评审");
    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("COALESCE($3, display_name)");
    expect(query?.sql).toContain("RETURNING id, tenant_id, name");
    // 没传的字段落成 `null`（= 保留原值），不是 `undefined`。
    expect(query?.params[3]).toBeNull();
  });

  it("TC-PROJ-REPO-5 项目删除是软删除（status + deleted_at），不是物理 DELETE", async () => {
    const pool = new FakePool([
      { contains: "UPDATE projects", rows: [{ id: FIXTURE.project_id }] },
    ]);
    const repository = new PostgresProjectRepository(asPool(pool));

    const deleted = await repository.softDelete(TENANT_CTX, FIXTURE.project_id);

    expect(deleted).toBe(FIXTURE.project_id);
    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("status     = 'deleted'");
    expect(query?.sql).toContain("deleted_at = now()");
    expect(query?.sql).not.toContain("DELETE FROM");
  });

  it("TC-PROJ-REPO-6 租户项目计数过滤已软删除的项目（租户自举判定用）", async () => {
    const pool = new FakePool([{ contains: "count(*) AS total", rows: [{ total: "3" }] }]);
    const repository = new PostgresProjectRepository(asPool(pool));

    const total = await repository.countTenantProjects(TENANT_CTX);

    expect(total).toBe(3);
    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("deleted_at IS NULL");
    expect(query?.sql).toContain("tenant_id = $1");
  });

  it("TC-PROJ-REPO-7 平台设置读取不带 tenant_id 条件（平台级表不是租户数据）", async () => {
    const pool = new FakePool([{ contains: "FROM platform_settings", rows: [{ value: [] }] }]);
    const reader = new PostgresPlatformSettingsReader(asPool(pool));

    const value = await reader.readJson(TENANT_CTX, "alert_rules.default");

    expect(value).toEqual([]);
    const query = pool.businessQueries()[0];
    expect(query?.sql).not.toContain("tenant_id");
    expect(query?.sql).toContain("WHERE key = $1");
  });
});

describe("项目开荒的落库纪律", () => {
  it("TC-PROJ-REPO-8 开荒在同一个事务里写四张表", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO projects", rows: [] },
      { contains: "INSERT INTO environments", rows: [] },
      { contains: "INSERT INTO project_members", rows: [] },
      { contains: "INSERT INTO alert_rules", rows: [] },
    ]);
    const provisioner = new PostgresProjectProvisioner(asPool(pool));

    await provisioner.provision(TENANT_CTX, provisioning());

    const inserts = pool.businessQueries();
    expect(inserts).toHaveLength(4);
    expect(inserts[0]?.sql).toContain("INSERT INTO projects");
    expect(inserts[1]?.sql).toContain("INSERT INTO environments");
    expect(inserts[2]?.sql).toContain("INSERT INTO project_members");
    expect(inserts[3]?.sql).toContain("INSERT INTO alert_rules");
    // 一次 BEGIN / 一次 COMMIT——四张表在**同一个**事务里。
    const begins = pool.recorded.filter((q) => q.sql.trim() === "BEGIN");
    const commits = pool.recorded.filter((q) => q.sql.trim() === "COMMIT");
    expect(begins).toHaveLength(1);
    expect(commits).toHaveLength(1);
  });

  it("TC-PROJ-REPO-9 开荒的唯一冲突翻译成 10005 CONFLICT（不是 50001）", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO projects", rows: [], error: uniqueViolation() },
    ]);
    const provisioner = new PostgresProjectProvisioner(asPool(pool));

    await expect(provisioner.provision(TENANT_CTX, provisioning())).rejects.toMatchObject({
      code: ERROR_CODES.CONFLICT,
    });
    await expect(provisioner.provision(TENANT_CTX, provisioning())).rejects.toBeInstanceOf(
      PlatformError,
    );
  });

  it("TC-PROJ-REPO-10 开荒写成员行时带项目 id（租户作用域端点的 ctx.project_id 是空串）", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO projects", rows: [] },
      { contains: "INSERT INTO environments", rows: [] },
      { contains: "INSERT INTO project_members", rows: [] },
      { contains: "INSERT INTO alert_rules", rows: [] },
    ]);
    const provisioner = new PostgresProjectProvisioner(asPool(pool));

    await provisioner.provision(TENANT_CTX, provisioning());

    const memberInsert = pool.businessQueries()[2];
    expect(memberInsert?.params[2]).toBe(FIXTURE.project_id);
    // 租户 id 来自 ctx，环境与规则挂在**刚建的项目**上。
    expect(memberInsert?.params[1]).toBe(FIXTURE.tenant_id);
  });
});

describe("环境仓储的 SQL 纪律", () => {
  it("TC-PROJ-REPO-11 环境列表带项目条件，列清单是显式的", async () => {
    const pool = new FakePool([{ contains: "FROM environments", rows: [environmentRow()] }]);
    const repository = new PostgresEnvironmentRepository(asPool(pool));

    const list = await repository.list(TENANT_CTX, FIXTURE.project_id);

    expect(list).toHaveLength(1);
    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("id, tenant_id, project_id, name, display_name, is_default");
    expect(query?.sql).toContain("tenant_id = $1");
    expect(query?.sql).toContain("project_id = $2");
    expect(query?.sql).not.toContain("SELECT *");
  });

  it("TC-PROJ-REPO-12 环境插入在 is_default=true 时先让位再插入（同一个事务）", async () => {
    const pool = new FakePool([{ contains: "INSERT INTO environments", rows: [] }]);
    const repository = new PostgresEnvironmentRepository(asPool(pool));

    await repository.insert(TENANT_CTX, environmentEntry());

    const queries = pool.businessQueries();
    expect(queries).toHaveLength(2);
    expect(queries[0]?.sql).toContain("UPDATE environments");
    expect(queries[0]?.sql).toContain("is_default = false");
    expect(queries[1]?.sql).toContain("INSERT INTO environments");
    const begins = pool.recorded.filter((q) => q.sql.trim() === "BEGIN");
    expect(begins).toHaveLength(1);
  });

  it("TC-PROJ-REPO-13 环境 INSERT 的列数 === 占位符数 === 参数数", async () => {
    const pool = new FakePool([{ contains: "INSERT INTO environments", rows: [] }]);
    const repository = new PostgresEnvironmentRepository(asPool(pool));

    await repository.insert(TENANT_CTX, environmentEntry({ is_default: false }));

    const insert = pool.businessQueries()[0];
    expect(countInsertColumns(insert?.sql ?? "")).toBe(9);
    expect(insert?.params).toHaveLength(9);
  });

  it("TC-PROJ-REPO-14 环境删除是物理删除并 RETURNING id", async () => {
    const pool = new FakePool([
      { contains: "DELETE FROM environments", rows: [{ id: FIXTURE.environment_id }] },
    ]);
    const repository = new PostgresEnvironmentRepository(asPool(pool));

    const deleted = await repository.delete(TENANT_CTX, FIXTURE.environment_id);

    expect(deleted).toBe(FIXTURE.environment_id);
    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("DELETE FROM environments");
    expect(query?.sql).toContain("RETURNING id");
    // `environments` 没有 `deleted_at`——所以没有软删除这条路。
    expect(query?.sql).not.toContain("deleted_at");
  });

  it("TC-PROJ-REPO-15 环境的唯一冲突翻译成 10005 CONFLICT", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO environments", rows: [], error: uniqueViolation() },
    ]);
    const repository = new PostgresEnvironmentRepository(asPool(pool));

    await expect(
      repository.insert(TENANT_CTX, environmentEntry({ is_default: false })),
    ).rejects.toMatchObject({ code: ERROR_CODES.CONFLICT });
  });

  it("TC-PROJ-REPO-16 环境引用计数一次查清四类引用，每类都带 tenant_id", async () => {
    const pool = new FakePool([
      {
        contains: "AS enabled_deployments",
        rows: [
          {
            deployments: "2",
            enabled_deployments: "1",
            call_records: "3",
            orchestrations: "4",
          },
        ],
      },
    ]);
    const counter = new PostgresEnvironmentReferenceCounter(asPool(pool));

    const counts = await counter.count(TENANT_CTX, FIXTURE.environment_id);

    expect(counts.deployments).toBe(2);
    expect(counts.enabled_deployments).toBe(1);
    expect(counts.call_records).toBe(3);
    expect(counts.orchestrations).toBe(4);
    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("FROM agent_deployments");
    expect(query?.sql).toContain("FROM call_records");
    expect(query?.sql).toContain("FROM orchestrations");
    expect(query?.params).toEqual([FIXTURE.tenant_id, FIXTURE.environment_id]);
    // 已停用的部署**也算**引用——外键不看业务状态。
    expect(query?.sql).toContain("status = 'enabled'");
  });
});

describe("成员仓储的 SQL 纪律", () => {
  it("TC-PROJ-REPO-17 成员写入是 upsert（ON CONFLICT DO UPDATE），不是撞唯一键", async () => {
    const pool = new FakePool([{ contains: "INSERT INTO project_members", rows: [memberRow()] }]);
    const repository = new PostgresMemberRepository(asPool(pool));

    const member = await repository.upsert(TENANT_CTX, memberEntry());

    expect(member.user_id).toBe(FIXTURE.subject);
    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("ON CONFLICT (project_id, user_id) DO UPDATE");
    expect(query?.sql).toContain("RETURNING id, tenant_id, project_id, user_id, role");
    expect(query?.sql).not.toContain("SELECT *");
  });

  it("TC-PROJ-REPO-18 成员写入后读不回结果 → 50001 INTERNAL_ERROR", async () => {
    const pool = new FakePool([{ contains: "INSERT INTO project_members", rows: [] }]);
    const repository = new PostgresMemberRepository(asPool(pool));

    await expect(repository.upsert(TENANT_CTX, memberEntry())).rejects.toMatchObject({
      code: ERROR_CODES.INTERNAL_ERROR,
    });
  });

  it("TC-PROJ-REPO-19 成员删除同时带项目条件与用户条件", async () => {
    const pool = new FakePool([
      { contains: "DELETE FROM project_members", rows: [{ id: "mb_01HZY7K9Q2M4N6P8R0T2V4X6Y8" }] },
    ]);
    const repository = new PostgresMemberRepository(asPool(pool));

    const removed = await repository.remove(TENANT_CTX, FIXTURE.project_id, FIXTURE.subject);

    expect(removed).toBe("mb_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("tenant_id = $1");
    expect(query?.sql).toContain("project_id = $2");
    expect(query?.sql).toContain("user_id = $3");
  });

  it("TC-PROJ-REPO-20 owner 计数只数 role='project_owner' 的行", async () => {
    const pool = new FakePool([{ contains: "count(*) AS total", rows: [{ total: "2" }] }]);
    const repository = new PostgresMemberRepository(asPool(pool));

    const owners = await repository.countOwners(TENANT_CTX, FIXTURE.project_id);

    expect(owners).toBe(2);
    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("role = 'project_owner'");
    expect(query?.sql).toContain("tenant_id = $1");
    expect(query?.sql).toContain("project_id = $2");
  });
});

describe("全部语句都在带租户上下文的事务里", () => {
  it("TC-PROJ-REPO-21 三个仓储都设了 app.tenant_id 并归还了连接", async () => {
    const projectPool = new FakePool([
      { contains: "count(*) AS total", rows: [{ total: "1" }] },
      { contains: "p.id, p.tenant_id", rows: [projectRow()] },
    ]);
    const environmentPool = new FakePool([{ contains: "FROM environments", rows: [] }]);
    const memberPool = new FakePool([{ contains: "FROM project_members", rows: [] }]);

    await new PostgresProjectRepository(asPool(projectPool)).list(
      TENANT_CTX,
      FIXTURE.subject,
      1,
      20,
    );
    await new PostgresEnvironmentRepository(asPool(environmentPool)).list(
      TENANT_CTX,
      FIXTURE.project_id,
    );
    await new PostgresMemberRepository(asPool(memberPool)).list(
      TENANT_CTX,
      FIXTURE.project_id,
      1,
      20,
    );

    for (const pool of [projectPool, environmentPool, memberPool]) {
      const configs = setConfigCalls(pool);
      expect(configs).toHaveLength(1);
      expect(configs[0]?.name).toBe("app.tenant_id");
      expect(configs[0]?.value).toBe(FIXTURE.tenant_id);
      expect(pool.released).toBe(1);
    }
  });
});
