/**
 * 调用链路的 PostgreSQL 仓储 —— SQL 纪律与分支逻辑。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - ES-54：禁止 `SELECT *`；
 *   - ES-10 / ES-12：应用层只认端口，实现在基础设施层；
 *   - C-107：路由候选集**按能力收窄**（状态过滤 + 能力过滤都在 SQL 里）；
 *   - C-109：按 `deployment_id` 取路由（异步任务锁定受理时的部署）；
 *   - 乐观锁：任务状态迁移带 `status = ANY(...)` 条件；
 *   - SC-11 / A-14：出向凭证解封的 AAD 绑定到 `{tenant_id}:{credential_id}`。
 *
 * 用例编号：TC-RUNTIME-REPO-1 ~ TC-RUNTIME-REPO-10。
 *
 * ## 为什么不连真库
 *
 * SQL 的**可执行性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真
 * PostgreSQL 16 上验证；这里负责的是"**这条 SQL 问对了没有**"——
 * 租户条件在不在、`SELECT *` 有没有、候选集有没有按能力收窄、
 * 乐观锁条件在不在。这些用假连接池断言最直接。
 */

import type { Pool } from "pg";

import { PostgresCallRecordRepository } from "../../src/infrastructure/runtime/postgres-call-record.repository";
import { PostgresInvocationTargetRepository } from "../../src/infrastructure/runtime/postgres-invocation-target.repository";
import { PostgresOutboundCredentialResolver } from "../../src/infrastructure/runtime/postgres-outbound-credential.resolver";
import {
  PostgresTaskRepository,
  PostgresTaskScopeResolver,
} from "../../src/infrastructure/runtime/postgres-task.repository";
import type { CallRecordEntry } from "../../src/application/runtime/call-record.repository";
import type { TaskRecord } from "../../src/application/runtime/task.repository";
import type { SecretCipher } from "../../src/application/credentials/secret-cipher";
import {
  FakePool,
  FIXTURE,
  requestContext,
  setConfigCalls,
  sqlPlaceholderIndices,
} from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/**
 * 数一条 `INSERT INTO <表> (<列…>)` 的**列数**。
 *
 * 与占位符个数、参数个数三者必须相等——少一个 PostgreSQL 报
 * `INSERT has more expressions than target columns`，多一个报
 * `INSERT has more target columns than expressions`。两种都**只有真库才暴露**。
 */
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

/** 造一条调用记录。 */
function callEntry(overrides: Partial<CallRecordEntry> = {}): CallRecordEntry {
  return {
    call_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    environment_id: FIXTURE.environment_id,
    deployment_id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    capability: "review",
    caller_id: FIXTURE.subject,
    call_kind: "invoke",
    result: "success",
    biz_code: undefined,
    http_status: 200,
    duration_ms: 31,
    hit_weight: 100,
    input_size: 12,
    output_size: 34,
    error_message: undefined,
    trace_id: CTX.trace_id,
    request_id: CTX.request_id,
    started_at: "2026-12-12T10:00:00.000Z",
    finished_at: "2026-12-12T10:00:00.031Z",
    meta: { instance_id: FIXTURE.instance_id, contract_mode: "native" },
    ...overrides,
  };
}

/** 造一条任务记录。 */
function taskRow(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    task_id: "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: FIXTURE.tenant_id,
    call_id: undefined,
    project_id: FIXTURE.project_id,
    deployment_id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    capability: "review",
    caller_id: FIXTURE.subject,
    status: "pending",
    progress: 0,
    result: null,
    error_code: undefined,
    error_message: undefined,
    cancel_failed: false,
    trace_id: CTX.trace_id,
    request_id: CTX.request_id,
    request_payload: { capability: "review", input: {} },
    created_at: "2026-12-12T10:00:00.000Z",
    updated_at: "2026-12-12T10:00:00.000Z",
    finished_at: undefined,
    ...overrides,
  };
}

/** 一条 `agent_deployments` 行的数据库形状。 */
function deploymentRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    environment_id: FIXTURE.environment_id,
    environment_name: "dev",
    weight: 100,
    config: {},
    status: "enabled",
    instance_id: FIXTURE.instance_id,
    manifest: {
      runtime: {
        base_url: "http://agent.internal.example.com",
        invoke_path: "/v1/invoke",
        contract_mode: "native",
        timeout_ms: 30000,
      },
      auth: { type: "api_key", header: "X-Agent-Key", secret_ref: "secret://project/p/reviewer" },
      resources: { max_concurrency: 16, rate_limit_qps: 50 },
    },
    ...overrides,
  };
}

describe("TC-RUNTIME-REPO-1 SQL 纪律", () => {
  it("候选集查询带 tenant_id 条件，且不是 SELECT *", async () => {
    const pool = new FakePool();
    const repository = new PostgresInvocationTargetRepository(asPool(pool));

    await repository.listCandidates(CTX, FIXTURE.agent_id, "review");

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).not.toContain("SELECT *");
  });

  it("事务里设了租户上下文（FORCE ROW LEVEL SECURITY 下必需）", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.findById(CTX, "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8");

    const configs = setConfigCalls(pool);
    expect(configs.map((config) => config.name)).toContain("app.tenant_id");
    expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
      FIXTURE.tenant_id,
    );
  });
});

describe("TC-RUNTIME-REPO-2 路由候选集", () => {
  it("只把 enabled 且声明了该能力的部署放进 capable（C-107）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_deployments",
        rows: [
          deploymentRow({ capable: true }),
          deploymentRow({
            id: "dep_DISABLED",
            status: "disabled",
            capable: true,
            weight: 50,
          }),
          deploymentRow({
            id: "dep_NOCAP",
            status: "enabled",
            capable: false,
            weight: 50,
          }),
        ],
      },
    ]);
    const repository = new PostgresInvocationTargetRepository(asPool(pool));

    const candidates = await repository.listCandidates(CTX, FIXTURE.agent_id, "review");

    expect(candidates.capable).toHaveLength(1);
    expect(candidates.capable[0]?.deployment_id).toBe(FIXTURE.deployment_id);
    expect(candidates.enabled_count).toBe(2);
    expect(candidates.disabled_count).toBe(1);
  });

  it("候选集按项目与环境收窄（路由作用域是 project + environment + agent）", async () => {
    const pool = new FakePool();
    const repository = new PostgresInvocationTargetRepository(asPool(pool));

    await repository.listCandidates(CTX, FIXTURE.agent_id, "review");

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("d.project_id = $2");
    expect(sql).toContain("environments");
    expect(sql).toContain("capabilities");
  });

  it("路由行带上 Manifest 里的 base_url / invoke_path / 凭证类型", async () => {
    const pool = new FakePool([
      { contains: "FROM agent_deployments", rows: [deploymentRow({ capable: true })] },
    ]);
    const repository = new PostgresInvocationTargetRepository(asPool(pool));

    const candidates = await repository.listCandidates(CTX, FIXTURE.agent_id, "review");
    const route = candidates.capable[0];

    expect(route?.base_url).toBe("http://agent.internal.example.com");
    expect(route?.invoke_path).toBe("/v1/invoke");
    expect(route?.contract_mode).toBe("native");
    expect(route?.auth_type).toBe("api_key");
    expect(route?.auth_header).toBe("X-Agent-Key");
    expect(route?.timeout_ms).toBe(30000);
    expect(route?.max_concurrency).toBe(16);
    expect(route?.rate_limit_qps).toBe(50);
  });
});

describe("TC-RUNTIME-REPO-3 能力声明", () => {
  it("查到 → 返回声明；查不到 → null", async () => {
    const pool = new FakePool([
      {
        contains: "FROM capabilities",
        rows: [
          {
            name: "review",
            input_schema: { type: "object" },
            output_schema: { type: "object" },
            supports_stream: true,
            supports_async: false,
          },
        ],
      },
    ]);
    const repository = new PostgresInvocationTargetRepository(asPool(pool));

    const found = await repository.findCapability(CTX, FIXTURE.version_id, "review");
    expect(found?.name).toBe("review");
    expect(found?.supports_stream).toBe(true);

    const empty = new PostgresInvocationTargetRepository(asPool(new FakePool()));
    expect(await empty.findCapability(CTX, FIXTURE.version_id, "review")).toBeNull();
  });
});

describe("TC-RUNTIME-REPO-4 按部署 ID 取路由", () => {
  it("命中 → 返回路由；未命中 → null", async () => {
    const pool = new FakePool([
      { contains: "FROM agent_deployments", rows: [deploymentRow({ capable: true })] },
    ]);
    const repository = new PostgresInvocationTargetRepository(asPool(pool));

    const route = await repository.findRoute(CTX, FIXTURE.deployment_id);
    expect(route?.deployment_id).toBe(FIXTURE.deployment_id);

    const empty = new PostgresInvocationTargetRepository(asPool(new FakePool()));
    expect(await empty.findRoute(CTX, FIXTURE.deployment_id)).toBeNull();
  });
});

describe("TC-RUNTIME-REPO-5 调用记录落库", () => {
  it("写入全部列，且显式带 tenant_id", async () => {
    const pool = new FakePool();
    const repository = new PostgresCallRecordRepository(asPool(pool));

    await repository.insert(CTX, callEntry());

    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("INSERT INTO call_records");
    expect(query?.sql).toContain("version_id");
    expect(query?.sql).toContain("hit_weight");
    expect(query?.params).toContain(FIXTURE.tenant_id);
    expect(query?.params).toContain(FIXTURE.version_id);
  });

  it("未定义的可空列落 NULL（不是字符串 'undefined'）", async () => {
    const pool = new FakePool();
    const repository = new PostgresCallRecordRepository(asPool(pool));

    await repository.insert(CTX, callEntry({ biz_code: undefined, error_message: undefined }));

    const params = pool.businessQueries()[0]?.params ?? [];
    expect(params).not.toContain("undefined");
    expect(params.filter((value) => value === null).length).toBeGreaterThan(0);
  });

  it("INSERT 的列数 === 占位符数 === 参数数（少写/多写占位符只有真库才炸）", async () => {
    const pool = new FakePool();
    const repository = new PostgresCallRecordRepository(asPool(pool));

    await repository.insert(CTX, callEntry());

    const query = pool.businessQueries()[0];
    const sql = query?.sql ?? "";
    const columns = countInsertColumns(sql);
    const placeholders = sqlPlaceholderIndices(sql).length;
    expect(columns).toBeGreaterThan(0);
    expect(columns).toBe(placeholders);
    expect(placeholders).toBe(query?.params.length ?? -1);
  });
});

describe("TC-RUNTIME-REPO-6 任务落库", () => {
  it("create 写入 tasks 行", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow());

    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("INSERT INTO tasks");
    expect(query?.params).toContain(FIXTURE.tenant_id);
    expect(query?.params).toContain("tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
  });

  it("INSERT 的列数 === 占位符数 === 参数数（少写/多写占位符只有真库才炸）", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow());

    const query = pool.businessQueries()[0];
    const sql = query?.sql ?? "";
    const columns = countInsertColumns(sql);
    const placeholders = sqlPlaceholderIndices(sql).length;
    expect(columns).toBeGreaterThan(0);
    expect(columns).toBe(placeholders);
    expect(placeholders).toBe(query?.params.length ?? -1);
  });
});

describe("TC-RUNTIME-REPO-7 任务读取", () => {
  it("按 id 取到任务并映射成领域记录", async () => {
    const pool = new FakePool([
      {
        contains: "FROM tasks",
        rows: [
          {
            id: "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            tenant_id: FIXTURE.tenant_id,
            call_id: null,
            project_id: FIXTURE.project_id,
            deployment_id: FIXTURE.deployment_id,
            agent_id: FIXTURE.agent_id,
            version_id: FIXTURE.version_id,
            capability: "review",
            caller_id: FIXTURE.subject,
            status: "running",
            progress: 45,
            result: null,
            error_code: null,
            error_message: null,
            cancel_failed: false,
            trace_id: CTX.trace_id,
            request_id: CTX.request_id,
            request_payload: { capability: "review", input: {} },
            created_at: "2026-12-12T10:00:00.000Z",
            updated_at: "2026-12-12T10:00:05.000Z",
            finished_at: null,
          },
        ],
      },
    ]);
    const repository = new PostgresTaskRepository(asPool(pool));

    const task = await repository.findById(CTX, "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8");

    expect(task?.status).toBe("running");
    expect(task?.progress).toBe(45);
    expect(task?.call_id).toBeUndefined();
    expect(task?.finished_at).toBeUndefined();
    expect(task?.request_payload).toEqual({ capability: "review", input: {} });
  });

  it("查不到 → null", async () => {
    const repository = new PostgresTaskRepository(asPool(new FakePool()));
    expect(await repository.findById(CTX, "tsk_missing")).toBeNull();
  });
});

describe("TC-RUNTIME-REPO-8 任务状态迁移的乐观锁", () => {
  it("UPDATE 带 status = ANY(...) 条件", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8", ["pending"], {
      status: "running",
    });

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("UPDATE tasks");
    expect(sql).toContain("status = ANY");
  });

  it("命中一行 → true；未命中 → false", async () => {
    const hit = new PostgresTaskRepository(
      asPool(new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }])),
    );
    expect(await hit.transition(CTX, "tsk_1", ["pending"], { status: "running" })).toBe(true);

    const miss = new PostgresTaskRepository(
      asPool(new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 0 }])),
    );
    expect(await miss.transition(CTX, "tsk_1", ["pending"], { status: "running" })).toBe(false);
  });
});

describe("TC-RUNTIME-REPO-9 任务归属反查", () => {
  it("查到 → 返回 project_id；查不到 → null", async () => {
    const pool = new FakePool([
      {
        contains: "FROM tasks",
        rows: [{ id: "tsk_1", project_id: FIXTURE.project_id, tenant_id: FIXTURE.tenant_id }],
      },
    ]);
    const resolver = new PostgresTaskScopeResolver(asPool(pool));

    const scope = await resolver.resolveScope(CTX, "tsk_1");
    expect(scope?.project_id).toBe(FIXTURE.project_id);

    const empty = new PostgresTaskScopeResolver(asPool(new FakePool()));
    expect(await empty.resolveScope(CTX, "tsk_1")).toBeNull();
  });
});

describe("TC-RUNTIME-REPO-10 出向凭证解析", () => {
  /** 记录解封调用的假信封。 */
  class RecordingCipher implements SecretCipher {
    readonly opened: { ciphertext: Buffer; kek_id: string; aad: string }[] = [];

    async seal(plaintext: string, _aad: string): Promise<{ ciphertext: Buffer; kek_id: string }> {
      return { ciphertext: Buffer.from(plaintext), kek_id: "kek-1" };
    }

    async open(sealed: { ciphertext: Buffer; kek_id: string }, aad: string): Promise<string> {
      this.opened.push({ ciphertext: sealed.ciphertext, kek_id: sealed.kek_id, aad });
      return sealed.ciphertext.toString("utf8");
    }
  }

  it("解封时 AAD 绑定 {tenant_id}:{credential_id}（SC-11）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_credentials_outbound",
        rows: [
          {
            id: FIXTURE.credential_id,
            type: "api_key",
            secret_ref: "secret://project/p/reviewer",
            ciphertext: Buffer.from("sk_live_ab12_secret"),
            kek_id: "kek-1",
          },
        ],
      },
    ]);
    const cipher = new RecordingCipher();
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), cipher);

    const auth = await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    expect(auth?.secret).toBe("sk_live_ab12_secret");
    expect(cipher.opened[0]?.aad).toBe(`${FIXTURE.tenant_id}:${FIXTURE.credential_id}`);
  });

  it("没有可用凭证 → null（调用方据此判 20003）", async () => {
    const resolver = new PostgresOutboundCredentialResolver(
      asPool(new FakePool()),
      new RecordingCipher(),
    );

    const auth = await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    expect(auth).toBeNull();
  });

  it("托管形态（只有 secret_ref、没有密文）→ null（明文在密钥服务里，尚未接入）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_credentials_outbound",
        rows: [
          {
            id: FIXTURE.credential_id,
            type: "api_key",
            secret_ref: "secret://project/p/reviewer",
            ciphertext: null,
            kek_id: null,
          },
        ],
      },
    ]);
    const resolver = new PostgresOutboundCredentialResolver(asPool(pool), new RecordingCipher());

    const auth = await resolver.resolve(CTX, {
      agent_id: FIXTURE.agent_id,
      auth_type: "api_key",
      secret_ref: "secret://project/p/reviewer",
    });

    expect(auth).toBeNull();
  });
});
