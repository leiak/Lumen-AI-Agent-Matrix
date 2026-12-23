/**
 * PostgreSQL 仓储实现测试（用假连接池驱动）。
 *
 * ## 为什么不用真数据库
 *
 * 真 PostgreSQL 上的校验由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）负责；
 * 这里要验的是**代码层面的纪律**：
 *
 *   - 每条 SQL 都带 `tenant_id` 条件（ES-56）；
 *   - 没有 `SELECT *`（ES-54）；
 *   - 凭证反查**只设 `app.key_lookup`、绝不设 `app.tenant_id`**（RLS 例外策略的三条纪律）；
 *   - 唯一约束冲突翻译成平台错误码，而不是把 PG 原始错误抛给接口层。
 *
 * 假连接池会记录**全部**执行过的 SQL，因此这些断言和断言返回值一样直接。
 */

import type { Pool } from "pg";
import { ERROR_CODES } from "@agentvisor/protocol";

import type { PersistRegistrationInput } from "../../src/application/registration/registration.repository";
import {
  PostgresAuditSink,
  toStoredActorType,
} from "../../src/infrastructure/audit/postgres-audit-sink";
import { PostgresAuthorizationRepository } from "../../src/infrastructure/authorization/postgres-authorization.repository";
import { PostgresInboundCredentialStore } from "../../src/infrastructure/identity/postgres-inbound-credential.store";
import { PostgresIdempotencyStore } from "../../src/infrastructure/registration/postgres-idempotency.store";
import { PostgresRegistrationRepository } from "../../src/infrastructure/registration/postgres-registration.repository";
import {
  FakePool,
  FIXTURE,
  requestContext,
  setConfigCalls,
  type SqlScriptEntry,
} from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 所有业务 SQL 拼起来，便于统一断言"没有 SELECT \*"。 */
function allSql(pool: FakePool): string {
  return pool.recorded.map((query) => query.sql).join("\n");
}

// --------------------------------------------------------------------- 凭证反查

describe("PostgresInboundCredentialStore", () => {
  const PEPPER = "p".repeat(32);
  const KEY = "ak_test_ab12_00112233445566778899aabbccddeeff";

  it("查不到 → 返回 null", async () => {
    const pool = new FakePool();
    const store = new PostgresInboundCredentialStore(asPool(pool), PEPPER);

    const record = await store.findByPresentedKey(KEY);

    expect(record).toBeNull();
  });

  it("只设 app.key_lookup，**绝不设 app.tenant_id**（RLS 例外策略的三条纪律）", async () => {
    const pool = new FakePool();
    const store = new PostgresInboundCredentialStore(asPool(pool), PEPPER);

    await store.findByPresentedKey(KEY);

    const configs = setConfigCalls(pool);
    expect(configs).toHaveLength(1);
    expect(configs[0]?.name).toBe("app.key_lookup");
    expect(configs.map((config) => config.name)).not.toContain("app.tenant_id");
  });

  it("查询条件是 key_lookup 等值反查（不是哈希）", async () => {
    const pool = new FakePool();
    const store = new PostgresInboundCredentialStore(asPool(pool), PEPPER);

    await store.findByPresentedKey(KEY);

    const sql = allSql(pool);
    expect(sql).toContain("WHERE key_lookup = $1");
    expect(sql).not.toContain("SELECT *");
  });

  it("命中行 → 映射成只读投影，null 的 agent_id / expires_at 归一为 undefined", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_credentials_inbound",
        rows: [
          {
            id: FIXTURE.credential_id,
            tenant_id: FIXTURE.tenant_id,
            agent_id: null,
            type: "bootstrap",
            scope: "tenant",
            status: "active",
            key_hash: "hash",
            key_lookup: "lookup",
            key_prefix: "ak_test_ab12",
            expires_at: null,
          },
        ],
      },
    ]);
    const store = new PostgresInboundCredentialStore(asPool(pool), PEPPER);

    const record = await store.findByPresentedKey(KEY);

    expect(record).toEqual({
      id: FIXTURE.credential_id,
      tenant_id: FIXTURE.tenant_id,
      agent_id: undefined,
      type: "bootstrap",
      scope: "tenant",
      status: "active",
      key_hash: "hash",
      key_lookup: "lookup",
      key_prefix: "ak_test_ab12",
      expires_at: undefined,
    });
  });

  it("已吊销 / 已过期的行**照样返回**（原因判定交给调用方）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_credentials_inbound",
        rows: [
          {
            id: FIXTURE.credential_id,
            tenant_id: FIXTURE.tenant_id,
            agent_id: FIXTURE.agent_id,
            type: "api_key",
            scope: "agent",
            status: "revoked",
            key_hash: "hash",
            key_lookup: "lookup",
            key_prefix: "ak_test_ab12",
            expires_at: new Date("2000-01-01T00:00:00.000Z"),
          },
        ],
      },
    ]);
    const store = new PostgresInboundCredentialStore(asPool(pool), PEPPER);

    const record = await store.findByPresentedKey(KEY);

    expect(record?.status).toBe("revoked");
    expect(record?.expires_at).toBe("2000-01-01T00:00:00.000Z");
  });
});

// --------------------------------------------------------------------- 授权查询

describe("PostgresAuthorizationRepository", () => {
  it("findProjectRoles → 映射角色集合，且查询带 tenant_id 与 project_id", async () => {
    const pool = new FakePool([
      { contains: "FROM project_members", rows: [{ role: "project_owner" }, { role: "viewer" }] },
    ]);
    const repository = new PostgresAuthorizationRepository(asPool(pool));

    const roles = await repository.findProjectRoles(CTX, FIXTURE.subject);

    expect(roles).toEqual(["project_owner", "viewer"]);
    const sql = allSql(pool);
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
    expect(sql).not.toContain("SELECT *");
  });

  it("findProjectTenant → 返回归属租户", async () => {
    const pool = new FakePool([
      { contains: "FROM projects", rows: [{ tenant_id: FIXTURE.tenant_id }] },
    ]);
    const repository = new PostgresAuthorizationRepository(asPool(pool));

    await expect(repository.findProjectTenant(CTX, FIXTURE.project_id)).resolves.toBe(
      FIXTURE.tenant_id,
    );
  });

  it("findProjectTenant → 查不到（RLS 隐藏）返回 null，而不是抛错", async () => {
    const pool = new FakePool([{ contains: "FROM projects", rows: [] }]);
    const repository = new PostgresAuthorizationRepository(asPool(pool));

    await expect(repository.findProjectTenant(CTX, FIXTURE.project_id)).resolves.toBeNull();
  });
});

// --------------------------------------------------------------------- 审计写入

describe("toStoredActorType", () => {
  it("五类认证主体收敛成审计表允许的三类取值", () => {
    expect(toStoredActorType("user")).toBe("user");
    expect(toStoredActorType("agent")).toBe("agent");
    expect(toStoredActorType("agent_bootstrap")).toBe("agent");
    expect(toStoredActorType("internal")).toBe("system");
    expect(toStoredActorType("platform")).toBe("system");
  });
});

describe("PostgresAuditSink", () => {
  it("写入前脱敏：key_hash / ciphertext 一律**整体删除**（ADR-0006 §29）；key_prefix 保留", async () => {
    const pool = new FakePool();
    const sink = new PostgresAuditSink(asPool(pool));

    await sink.record(
      {
        tenant_id: FIXTURE.tenant_id,
        project_id: FIXTURE.project_id,
        subject: FIXTURE.subject,
        principal_type: "user",
        trace_id: "tr_1",
      },
      {
        action: "credential.create",
        resource_type: "credential",
        resource_id: FIXTURE.credential_id,
        detail: {
          key_hash: "$argon2id$secret",
          ciphertext: "enc",
          version: "1.0.0",
          nested: { key_prefix: "ak_test_ab12" },
        },
      },
    );

    const insert = pool.recorded.find((query) => query.sql.includes("INSERT INTO audit_events"));
    expect(insert).toBeDefined();
    const detail = JSON.parse(String(insert?.params[9])) as Record<string, unknown>;
    expect(detail).not.toHaveProperty("key_hash");
    expect(detail).not.toHaveProperty("ciphertext");
    expect(detail["version"]).toBe("1.0.0");
    // `key_prefix` 是 audit-events §6 明确允许写进 `credential.*` detail 的字段（C-81）。
    expect(detail["nested"]).toEqual({ key_prefix: "ak_test_ab12" });
  });

  it("actor_type 写进第 6 个参数，且 resource_id 为 undefined 时写 null", async () => {
    const pool = new FakePool();
    const sink = new PostgresAuditSink(asPool(pool));

    await sink.record(
      {
        tenant_id: FIXTURE.tenant_id,
        project_id: FIXTURE.project_id,
        subject: FIXTURE.subject,
        principal_type: "agent_bootstrap",
        trace_id: "tr_1",
      },
      {
        action: "agent.register",
        resource_type: "agent",
        resource_id: undefined,
      },
    );

    const insert = pool.recorded.find((query) => query.sql.includes("INSERT INTO audit_events"));
    expect(insert?.params[4]).toBe("agent");
    expect(insert?.params[7]).toBeNull();
    // 没有 detail 时写空对象而不是 null。
    expect(insert?.params[9]).toBe("{}");
  });

  it("租户上下文必带（audit_events 开了 FORCE ROW LEVEL SECURITY）", async () => {
    const pool = new FakePool();
    const sink = new PostgresAuditSink(asPool(pool));

    await sink.record(
      {
        tenant_id: FIXTURE.tenant_id,
        project_id: FIXTURE.project_id,
        subject: FIXTURE.subject,
        principal_type: "user",
        trace_id: "tr_1",
      },
      { action: "agent.register", resource_type: "agent", resource_id: FIXTURE.agent_id },
    );

    expect(setConfigCalls(pool)).toEqual([{ name: "app.tenant_id", value: FIXTURE.tenant_id }]);
  });
});

// --------------------------------------------------------------------- 幂等记录

describe("PostgresIdempotencyStore", () => {
  it("find → 查不到返回 null", async () => {
    const pool = new FakePool([{ contains: "FROM idempotency_records", rows: [] }]);
    const store = new PostgresIdempotencyStore(asPool(pool));

    await expect(store.find(CTX, "k-1")).resolves.toBeNull();
  });

  it("find → 映射成记录，expires_at 转 ISO 字符串", async () => {
    const pool = new FakePool([
      {
        contains: "FROM idempotency_records",
        rows: [
          {
            idempotency_key: "k-1",
            request_hash: "hash-1",
            response_status: 201,
            response_data: { agent_id: FIXTURE.agent_id },
            expires_at: new Date("2026-01-02T00:00:00.000Z"),
          },
        ],
      },
    ]);
    const store = new PostgresIdempotencyStore(asPool(pool));

    const record = await store.find(CTX, "k-1");

    expect(record).toEqual({
      idempotency_key: "k-1",
      request_hash: "hash-1",
      response_status: 201,
      response_data: { agent_id: FIXTURE.agent_id },
      expires_at: "2026-01-02T00:00:00.000Z",
    });
  });

  it("find → 查询带 tenant_id 与 project_id", async () => {
    const pool = new FakePool([{ contains: "FROM idempotency_records", rows: [] }]);
    const store = new PostgresIdempotencyStore(asPool(pool));

    await store.find(CTX, "k-1");

    const sql = allSql(pool);
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
  });

  it("save → 插入成功即返回（首个写入者胜出）", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO idempotency_records", rows: [{ id: "x" }] },
    ]);
    const store = new PostgresIdempotencyStore(asPool(pool));

    await store.save(CTX, {
      idempotency_key: "k-1",
      request_hash: "hash-1",
      response_status: 201,
      response_data: { agent_id: FIXTURE.agent_id },
      expires_at: "2026-01-02T00:00:00.000Z",
    });

    const insert = pool.recorded.find((query) =>
      query.sql.includes("INSERT INTO idempotency_records"),
    );
    expect(insert?.sql).toContain(
      "ON CONFLICT (tenant_id, project_id, idempotency_key) DO NOTHING",
    );
    expect(insert?.params[3]).toBe("k-1");
  });

  it("save → response_data 里的敏感键不落库", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO idempotency_records", rows: [{ id: "x" }] },
    ]);
    const store = new PostgresIdempotencyStore(asPool(pool));

    await store.save(CTX, {
      idempotency_key: "k-1",
      request_hash: "hash-1",
      response_status: 201,
      response_data: { agent_id: FIXTURE.agent_id, credential: { key: "ak_secret" }, token: "t" },
      expires_at: "2026-01-02T00:00:00.000Z",
    });

    const insert = pool.recorded.find((query) =>
      query.sql.includes("INSERT INTO idempotency_records"),
    );
    const data = JSON.parse(String(insert?.params[6])) as Record<string, unknown>;
    expect(data["agent_id"]).toBe(FIXTURE.agent_id);
    expect(data).not.toHaveProperty("credential");
    expect(data).not.toHaveProperty("token");
  });

  it("save → 并发冲突且请求摘要不同 → 10010", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO idempotency_records", rows: [] },
      { contains: "SELECT request_hash", rows: [{ request_hash: "another-hash" }] },
    ]);
    const store = new PostgresIdempotencyStore(asPool(pool));

    await expect(
      store.save(CTX, {
        idempotency_key: "k-1",
        request_hash: "hash-1",
        response_status: 201,
        response_data: null,
        expires_at: "2026-01-02T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT });
  });

  it("save → 并发冲突但请求摘要相同 → 静默忽略（同一请求的并发副本）", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO idempotency_records", rows: [] },
      { contains: "SELECT request_hash", rows: [{ request_hash: "hash-1" }] },
    ]);
    const store = new PostgresIdempotencyStore(asPool(pool));

    await expect(
      store.save(CTX, {
        idempotency_key: "k-1",
        request_hash: "hash-1",
        response_status: 201,
        response_data: null,
        expires_at: "2026-01-02T00:00:00.000Z",
      }),
    ).resolves.toBeUndefined();
  });
});

// --------------------------------------------------------------------- 注册仓储

/** 一份完整的落库输入。 */
function persistInput(overrides: Partial<PersistRegistrationInput> = {}): PersistRegistrationInput {
  return {
    create_agent: true,
    agent: {
      agent_id: FIXTURE.agent_id,
      name: "reviewer",
      display_name: "审查助手",
      type: "api_agent",
      description: "样例",
      vendor: undefined,
      tags: [],
      owner_team: undefined,
    },
    version: {
      version_id: FIXTURE.version_id,
      version: "1.0.0",
      manifest: { schema_version: "1.1" },
      manifest_hash: "hash-1",
      deprecate_after: undefined,
      retire_after: undefined,
      reuse_version: false,
    },
    capabilities: [
      {
        capability_id: "cap_1",
        name: "review",
        description: "审查",
        input_schema: { type: "object" },
        output_schema: { type: "object" },
        supports_stream: false,
        supports_async: false,
        dangerous: false,
        tags: [],
      },
    ],
    environment: {
      environment_id: FIXTURE.environment_id,
      name: "dev",
      create: true,
    },
    deployment: { deployment_id: FIXTURE.deployment_id, display_name_override: undefined },
    dependencies: [],
    credential: {
      credential_id: FIXTURE.credential_id,
      type: "api_key",
      key_hash: "hash",
      key_lookup: "lookup",
      key_prefix: "ak_test_ab12",
      expires_at: undefined,
    },
    ...overrides,
  };
}

/** 落库链路的成功脚本。 */
function persistScript(extra: SqlScriptEntry[] = []): SqlScriptEntry[] {
  return [
    ...extra,
    { contains: "INSERT INTO agent_versions", rows: [] },
    { contains: "INSERT INTO capabilities", rows: [] },
    { contains: "INSERT INTO environments", rows: [{ id: FIXTURE.environment_id }] },
    { contains: "INSERT INTO agent_deployments", rows: [] },
    { contains: "INSERT INTO agent_dependencies", rows: [] },
    { contains: "INSERT INTO agent_credentials_inbound", rows: [] },
    { contains: "UPDATE agents", rows: [] },
    { contains: "INSERT INTO agents", rows: [] },
  ];
}

describe("PostgresRegistrationRepository —— 读路径", () => {
  it("findAgentByName → 命中返回目录条目，且查询按 (tenant_id, lower(name)) 定位", async () => {
    const pool = new FakePool([
      { contains: "FROM agents", rows: [{ id: FIXTURE.agent_id, name: "reviewer" }] },
    ]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    const entry = await repository.findAgentByName(CTX, "reviewer");

    expect(entry).toEqual({ agent_id: FIXTURE.agent_id, name: "reviewer" });
    const sql = allSql(pool);
    expect(sql).toContain("lower(name) = lower($2)");
    expect(sql).toContain("tenant_id = $1");
    expect(sql).not.toContain("SELECT *");
  });

  it("findAgentByName → 查不到返回 null", async () => {
    const pool = new FakePool([{ contains: "FROM agents", rows: [] }]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(repository.findAgentByName(CTX, "reviewer")).resolves.toBeNull();
  });

  it("isDeployedInProject → 有行即 true", async () => {
    const pool = new FakePool([{ contains: "FROM agent_deployments", rows: [{ id: "dep_1" }] }]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(repository.isDeployedInProject(CTX, FIXTURE.agent_id)).resolves.toBe(true);
  });

  it("isDeployedInProject → 无行即 false（不抛错）", async () => {
    const pool = new FakePool([{ contains: "FROM agent_deployments", rows: [] }]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(repository.isDeployedInProject(CTX, FIXTURE.agent_id)).resolves.toBe(false);
  });

  it("findVersion → 版本不存在返回 null", async () => {
    const pool = new FakePool([{ contains: "FROM agent_versions", rows: [] }]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(repository.findVersion(CTX, FIXTURE.agent_id, "1.0.0")).resolves.toBeNull();
  });

  it("findVersion → 映射版本与部署绑定（instance_id 为 null 时归一为 undefined）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_versions",
        rows: [{ id: FIXTURE.version_id, version: "1.0.0", manifest_hash: "hash-1" }],
      },
      {
        contains: "FROM agent_deployments d",
        rows: [
          {
            deployment_id: FIXTURE.deployment_id,
            environment_id: FIXTURE.environment_id,
            instance_id: null,
          },
        ],
      },
    ]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    const record = await repository.findVersion(CTX, FIXTURE.agent_id, "1.0.0");

    expect(record?.version_id).toBe(FIXTURE.version_id);
    expect(record?.manifest_hash).toBe("hash-1");
    expect(record?.deployments).toEqual([
      {
        deployment_id: FIXTURE.deployment_id,
        environment_id: FIXTURE.environment_id,
        instance_id: undefined,
      },
    ]);
  });

  it("findEnvironmentByName → 按 (project_id, name) 定位", async () => {
    const pool = new FakePool([
      {
        contains: "FROM environments",
        rows: [{ id: FIXTURE.environment_id, name: "dev" }],
      },
    ]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    const environment = await repository.findEnvironmentByName(CTX, "dev");

    expect(environment).toEqual({
      environment_id: FIXTURE.environment_id,
      name: "dev",
    });
    const sql = allSql(pool);
    expect(sql).toContain("project_id = $2");
    expect(sql).toContain("name = $3");
  });

  it("findDependencyTarget → 智能体不存在返回 null", async () => {
    const pool = new FakePool([{ contains: "FROM agents", rows: [] }]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(repository.findDependencyTarget(CTX, "upstream")).resolves.toBeNull();
  });

  it("findDependencyTarget → 返回已声明的能力名集合", async () => {
    const pool = new FakePool([
      { contains: "FROM agents", rows: [{ id: "agt_up" }] },
      { contains: "FROM capabilities c", rows: [{ name: "fetch" }, { name: "push" }] },
    ]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    const target = await repository.findDependencyTarget(CTX, "upstream");

    expect(target).toEqual({ agent_id: "agt_up", capabilities: ["fetch", "push"] });
  });
});

describe("PostgresRegistrationRepository —— 落库", () => {
  it("persistRegistration → 一个事务里写齐全部内容", async () => {
    const pool = new FakePool(persistScript());
    const repository = new PostgresRegistrationRepository(asPool(pool));

    const result = await repository.persistRegistration(CTX, persistInput());

    expect(result).toEqual({
      agent_id: FIXTURE.agent_id,
      version_id: FIXTURE.version_id,
      deployment_id: FIXTURE.deployment_id,
      environment_id: FIXTURE.environment_id,
    });
    const sql = allSql(pool);
    expect(sql).toContain("INSERT INTO agents");
    expect(sql).toContain("INSERT INTO agent_versions");
    expect(sql).toContain("INSERT INTO capabilities");
    expect(sql).toContain("INSERT INTO environments");
    expect(sql).toContain("INSERT INTO agent_deployments");
    expect(sql).toContain("INSERT INTO agent_credentials_inbound");
    expect(sql).toContain("UPDATE agents");
    expect(sql).not.toContain("SELECT *");
  });

  it("persistRegistration → 凭证明文不落库，只写哈希与前缀", async () => {
    const pool = new FakePool(persistScript());
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await repository.persistRegistration(CTX, persistInput());

    const insert = pool.recorded.find((query) =>
      query.sql.includes("INSERT INTO agent_credentials_inbound"),
    );
    const params = insert?.params ?? [];
    expect(params).not.toContain("ak_test_ab12_00112233445566778899aabbccddeeff");
    expect(params).toContain("hash");
    expect(params).toContain("lookup");
  });

  it("persistRegistration → 同名 agent 唯一冲突 → 20005", async () => {
    const uniqueError = Object.assign(new Error("duplicate key value"), { code: "23505" });
    const pool = new FakePool(
      persistScript([{ contains: "INSERT INTO agents", rows: [], error: uniqueError }]),
    );
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(repository.persistRegistration(CTX, persistInput())).rejects.toMatchObject({
      code: ERROR_CODES.AGENT_NAME_CONFLICT,
    });
  });

  it("persistRegistration → 同版本号唯一冲突 → 20002", async () => {
    const uniqueError = Object.assign(new Error("duplicate key value"), { code: "23505" });
    const pool = new FakePool(
      persistScript([{ contains: "INSERT INTO agent_versions", rows: [], error: uniqueError }]),
    );
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(repository.persistRegistration(CTX, persistInput())).rejects.toMatchObject({
      code: ERROR_CODES.AGENT_VERSION_EXISTS,
    });
  });

  it("persistRegistration → 部署唯一冲突 → 10005 CONFLICT", async () => {
    const uniqueError = Object.assign(new Error("duplicate key value"), { code: "23505" });
    const pool = new FakePool(
      persistScript([{ contains: "INSERT INTO agent_deployments", rows: [], error: uniqueError }]),
    );
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(repository.persistRegistration(CTX, persistInput())).rejects.toMatchObject({
      code: ERROR_CODES.CONFLICT,
    });
  });

  it("persistRegistration → 非唯一约束错误**原样抛出**（不吞异常）", async () => {
    const otherError = Object.assign(new Error("connection terminated"), { code: "08006" });
    const pool = new FakePool(
      persistScript([{ contains: "INSERT INTO agents", rows: [], error: otherError }]),
    );
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(repository.persistRegistration(CTX, persistInput())).rejects.toThrow(
      "connection terminated",
    );
  });

  it("persistRegistration → 复用版本行时不重复插入版本与能力索引", async () => {
    const pool = new FakePool(
      persistScript([
        {
          contains: "SELECT id, manifest_hash",
          rows: [{ id: FIXTURE.version_id, manifest_hash: "hash-1" }],
        },
      ]),
    );
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await repository.persistRegistration(
      CTX,
      persistInput({
        version: {
          version_id: FIXTURE.version_id,
          version: "1.0.0",
          manifest: { schema_version: "1.1" },
          manifest_hash: "hash-1",
          deprecate_after: undefined,
          retire_after: undefined,
          reuse_version: true,
        },
      }),
    );

    const sql = allSql(pool);
    expect(sql).toContain("FOR UPDATE");
    expect(sql).not.toContain("INSERT INTO agent_versions");
    expect(sql).not.toContain("INSERT INTO capabilities");
  });

  it("persistRegistration → 复用版本行但摘要不一致 → 20002", async () => {
    const pool = new FakePool(
      persistScript([
        {
          contains: "SELECT id, manifest_hash",
          rows: [{ id: FIXTURE.version_id, manifest_hash: "other-hash" }],
        },
      ]),
    );
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(
      repository.persistRegistration(
        CTX,
        persistInput({
          version: {
            version_id: FIXTURE.version_id,
            version: "1.0.0",
            manifest: { schema_version: "1.1" },
            manifest_hash: "hash-1",
            deprecate_after: undefined,
            retire_after: undefined,
            reuse_version: true,
          },
        }),
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.AGENT_VERSION_EXISTS });
  });

  it("persistRegistration → 复用版本行但版本行不存在 → 20002", async () => {
    const pool = new FakePool(persistScript([{ contains: "SELECT id, manifest_hash", rows: [] }]));
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(
      repository.persistRegistration(
        CTX,
        persistInput({
          version: {
            version_id: FIXTURE.version_id,
            version: "1.0.0",
            manifest: { schema_version: "1.1" },
            manifest_hash: "hash-1",
            deprecate_after: undefined,
            retire_after: undefined,
            reuse_version: true,
          },
        }),
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.AGENT_VERSION_EXISTS });
  });

  it("persistRegistration → 依赖边在应用层去重（NULL 列的唯一索引不生效）", async () => {
    const pool = new FakePool(persistScript());
    const repository = new PostgresRegistrationRepository(asPool(pool));

    const dependency = {
      dependency_id: "adp_1",
      target_agent_id: "agt_up",
      target_capability: "fetch",
      source_capability: undefined,
    };
    await repository.persistRegistration(
      CTX,
      persistInput({ dependencies: [dependency, { ...dependency, dependency_id: "adp_2" }] }),
    );

    const inserts = pool.recorded.filter((query) =>
      query.sql.includes("INSERT INTO agent_dependencies"),
    );
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.params[5]).toBe("agt_up");
    expect(inserts[0]?.params[6]).toBe("fetch");
  });

  it("persistRegistration → 环境 upsert 未返回 id → 抛错（不静默）", async () => {
    const pool = new FakePool(persistScript([{ contains: "INSERT INTO environments", rows: [] }]));
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(repository.persistRegistration(CTX, persistInput())).rejects.toThrow(
      /environments/,
    );
  });
});

describe("PostgresRegistrationRepository —— 状态与实例", () => {
  it("setDeploymentStatus → UPDATE 带 tenant_id 与 id", async () => {
    const pool = new FakePool();
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await repository.setDeploymentStatus(CTX, FIXTURE.deployment_id, "enabled");

    const update = pool.recorded.find((query) => query.sql.includes("UPDATE agent_deployments"));
    expect(update).toBeDefined();
    expect(update?.params[0]).toBe(FIXTURE.tenant_id);
    expect(update?.params[1]).toBe(FIXTURE.deployment_id);
    expect(update?.params[2]).toBe("enabled");
  });

  it("registerInstance → 部署行存在 → 登记成功", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO agent_instances", rows: [{ id: "inst_1" }] },
    ]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await repository.registerInstance(CTX, FIXTURE.deployment_id, FIXTURE.instance_id, {
      base_url: "http://agent.internal.example.com",
    });

    const insert = pool.recorded.find((query) => query.sql.includes("INSERT INTO agent_instances"));
    expect(insert?.params[0]).toBe(FIXTURE.instance_id);
    expect(insert?.params[1]).toBe(FIXTURE.tenant_id);
    expect(String(insert?.params[3])).toContain("agent.internal.example.com");
  });

  it("registerInstance → 部署行不存在 → 抛错（不静默假装登记成功）", async () => {
    const pool = new FakePool([{ contains: "INSERT INTO agent_instances", rows: [] }]);
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await expect(
      repository.registerInstance(CTX, FIXTURE.deployment_id, FIXTURE.instance_id, {}),
    ).rejects.toThrow(/不存在/);
  });

  it("所有仓储方法都在带租户上下文的事务里执行", async () => {
    const pool = new FakePool();
    const repository = new PostgresRegistrationRepository(asPool(pool));

    await repository.setDeploymentStatus(CTX, FIXTURE.deployment_id, "registering");

    expect(pool.recorded[0]?.sql).toBe("BEGIN");
    expect(setConfigCalls(pool)).toEqual([{ name: "app.tenant_id", value: FIXTURE.tenant_id }]);
    expect(pool.recorded.some((query) => query.sql === "COMMIT")).toBe(true);
    expect(pool.released).toBe(1);
  });
});
