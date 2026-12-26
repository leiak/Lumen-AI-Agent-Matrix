/**
 * 环境用例测试（项目切片）。
 *
 * 覆盖的契约：
 *   - `docs/contracts/openapi.yaml` 的 `listEnvironments` / `createEnvironment` /
 *     `updateEnvironment` / `deleteEnvironment`；
 *   - `docs/security/roles-permissions.md` §3 第 6 ~ 9 行（`env:*` 权限点）；
 *   - `docs/platform/audit-events.md` §5（`environment.create` / `environment.update` /
 *     `environment.delete`）与 §6（`*.create` / `*.update` / `*.delete` 的键集合）；
 *   - `docs/data/database-ddl.sql` 的 `environments` 表（**没有 `deleted_at`** →
 *     物理删除）与三处**没有 `ON DELETE`** 的外键（`agent_deployments` /
 *     `call_records` / `orchestrations`）。
 *
 * 用例编号：TC-ENV-1 ~ TC-ENV-12。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  EnvironmentEntry,
  EnvironmentReferenceCounter,
  EnvironmentReferenceCounts,
  EnvironmentRepository,
} from "../../src/application/projects/environment.repository";
import {
  CreateEnvironmentUseCase,
  DeleteEnvironmentUseCase,
  ListEnvironmentsUseCase,
  UpdateEnvironmentUseCase,
} from "../../src/application/projects/environment.usecase";
import { FakeAuditSink, FIXTURE, requestContext } from "../support/fakes";

const ENVIRONMENT_ID = "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 造一个环境记录。 */
function environmentEntry(overrides: Partial<EnvironmentEntry> = {}): EnvironmentEntry {
  return {
    id: ENVIRONMENT_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    name: "staging",
    display_name: "预发",
    is_default: false,
    config: {},
    created_at: "2026-12-19T08:00:00.000Z",
    updated_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

/** 环境仓储的假实现。 */
class StubEnvironmentRepository implements EnvironmentRepository {
  readonly inserted: EnvironmentEntry[] = [];
  readonly updated: { environmentId: string; patch: Record<string, unknown> }[] = [];
  readonly deleted: string[] = [];
  /** 列表被查询过的项目 id（断言"项目边界来自 ctx"）。 */
  readonly listedProjectIds: string[] = [];

  constructor(
    private readonly entries: readonly EnvironmentEntry[] = [environmentEntry()],
    private readonly existing: EnvironmentEntry | null = environmentEntry(),
  ) {}

  async list(ctx: RequestContext, projectId: string): Promise<readonly EnvironmentEntry[]> {
    void ctx;
    this.listedProjectIds.push(projectId);
    return this.entries;
  }

  async find(ctx: RequestContext, environmentId: string): Promise<EnvironmentEntry | null> {
    void ctx;
    return this.existing?.id === environmentId ? this.existing : null;
  }

  async findByName(
    ctx: RequestContext,
    projectId: string,
    name: string,
  ): Promise<EnvironmentEntry | null> {
    void ctx;
    void projectId;
    void name;
    return null;
  }

  async insert(ctx: RequestContext, entry: EnvironmentEntry): Promise<void> {
    void ctx;
    this.inserted.push(entry);
  }

  async update(
    ctx: RequestContext,
    environmentId: string,
    patch: { readonly display_name?: string | null; readonly config?: Record<string, unknown> },
  ): Promise<EnvironmentEntry | null> {
    void ctx;
    this.updated.push({ environmentId, patch });
    if (this.existing === null || this.existing.id !== environmentId) {
      return null;
    }
    return {
      ...this.existing,
      display_name: patch.display_name ?? this.existing.display_name,
      config: patch.config ?? this.existing.config,
    };
  }

  async delete(ctx: RequestContext, environmentId: string): Promise<string | null> {
    void ctx;
    if (this.existing === null || this.existing.id !== environmentId) {
      return null;
    }
    this.deleted.push(environmentId);
    return environmentId;
  }
}

/** 引用计数的假实现。 */
class StubReferenceCounter implements EnvironmentReferenceCounter {
  constructor(
    private readonly counts: EnvironmentReferenceCounts = {
      deployments: 0,
      enabled_deployments: 0,
      call_records: 0,
      orchestrations: 0,
    },
  ) {}

  async count(ctx: RequestContext, environmentId: string): Promise<EnvironmentReferenceCounts> {
    void ctx;
    void environmentId;
    return this.counts;
  }
}

describe("环境用例", () => {
  const ctx = requestContext();

  describe("TC-ENV-1 ~ 2 环境列表", () => {
    it("TC-ENV-1 返回项目下的全部环境（不分页）", async () => {
      const useCase = new ListEnvironmentsUseCase(new StubEnvironmentRepository());

      const items = await useCase.execute(ctx);

      expect(items).toHaveLength(1);
      expect(items[0]!.id).toBe(ENVIRONMENT_ID);
      expect(items[0]!.project_id).toBe(FIXTURE.project_id);
    });

    it("TC-ENV-2 项目边界来自 ctx——列表只查 ctx.project_id", async () => {
      const repository = new StubEnvironmentRepository();
      const useCase = new ListEnvironmentsUseCase(repository);

      await useCase.execute(ctx);

      expect(repository.listedProjectIds).toEqual([FIXTURE.project_id]);
    });
  });

  describe("TC-ENV-3 ~ 5 创建环境", () => {
    it("TC-ENV-3 写入并写 environment.create 审计", async () => {
      const repository = new StubEnvironmentRepository();
      const audit = new FakeAuditSink();
      const useCase = new CreateEnvironmentUseCase(repository, audit);

      const result = await useCase.execute({ name: "qa", is_default: true }, ctx);

      expect(result.name).toBe("qa");
      expect(result.is_default).toBe(true);
      expect(result.project_id).toBe(FIXTURE.project_id);
      expect(repository.inserted).toHaveLength(1);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("environment.create");
      expect(audit.events[0]!.event.resource_type).toBe("environment");
    });

    it("TC-ENV-4 环境名不合法 → 10001，且不写库", async () => {
      const repository = new StubEnvironmentRepository();
      const useCase = new CreateEnvironmentUseCase(repository, new FakeAuditSink());

      await expect(useCase.execute({ name: "QA" }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
      });
      expect(repository.inserted).toHaveLength(0);
    });

    it("TC-ENV-5 环境名超过 32 个字符 → 10001", async () => {
      const repository = new StubEnvironmentRepository();
      const useCase = new CreateEnvironmentUseCase(repository, new FakeAuditSink());

      await expect(useCase.execute({ name: `a${"b".repeat(32)}` }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
      });
    });
  });

  describe("TC-ENV-6 ~ 7 更新环境", () => {
    it("TC-ENV-6 什么都没改 → 不写库、不写审计", async () => {
      const repository = new StubEnvironmentRepository();
      const audit = new FakeAuditSink();
      const useCase = new UpdateEnvironmentUseCase(repository, audit);

      await useCase.execute({ environment_id: ENVIRONMENT_ID, display_name: "预发" }, ctx);

      expect(repository.updated).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("TC-ENV-7 有变化 → 写 environment.update 审计", async () => {
      const repository = new StubEnvironmentRepository();
      const audit = new FakeAuditSink();
      const useCase = new UpdateEnvironmentUseCase(repository, audit);

      await useCase.execute({ environment_id: ENVIRONMENT_ID, config: { a: 1 } }, ctx);

      expect(repository.updated).toHaveLength(1);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("environment.update");
      const detail = audit.events[0]!.event.detail as Record<string, unknown>;
      expect(detail["changed_fields"]).toEqual(["config"]);
      expect(detail["before"]).toBeDefined();
      expect(detail["after"]).toBeDefined();
    });
  });

  describe("TC-ENV-8 ~ 12 删除环境", () => {
    it("TC-ENV-8 有 enabled 部署 → 20012，details 带 current_state / attempted_action / allowed_actions", async () => {
      const repository = new StubEnvironmentRepository();
      const useCase = new DeleteEnvironmentUseCase(
        repository,
        new StubReferenceCounter({
          deployments: 2,
          enabled_deployments: 1,
          call_records: 0,
          orchestrations: 0,
        }),
        new FakeAuditSink(),
      );

      await expect(useCase.execute({ environment_id: ENVIRONMENT_ID }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.DEPLOYMENT_STATE_INVALID,
        details: {
          current_state: "enabled_deployment_exists",
          attempted_action: "delete_environment",
          allowed_actions: ["disable_deployment", "delete_deployment"],
        },
      });
      expect(repository.deleted).toHaveLength(0);
    });

    it("TC-ENV-9 只有已停用的部署 → 20012（current_state = deployment_exists）", async () => {
      const useCase = new DeleteEnvironmentUseCase(
        new StubEnvironmentRepository(),
        new StubReferenceCounter({
          deployments: 3,
          enabled_deployments: 0,
          call_records: 0,
          orchestrations: 0,
        }),
        new FakeAuditSink(),
      );

      await expect(useCase.execute({ environment_id: ENVIRONMENT_ID }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.DEPLOYMENT_STATE_INVALID,
        details: { current_state: "deployment_exists" },
      });
    });

    it("TC-ENV-10 有调用记录 → 20012（current_state = call_records_exist）", async () => {
      const useCase = new DeleteEnvironmentUseCase(
        new StubEnvironmentRepository(),
        new StubReferenceCounter({
          deployments: 0,
          enabled_deployments: 0,
          call_records: 7,
          orchestrations: 0,
        }),
        new FakeAuditSink(),
      );

      await expect(useCase.execute({ environment_id: ENVIRONMENT_ID }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.DEPLOYMENT_STATE_INVALID,
        details: { current_state: "call_records_exist" },
      });
    });

    it("TC-ENV-11 有编排 → 20012（current_state = orchestrations_exist）", async () => {
      const useCase = new DeleteEnvironmentUseCase(
        new StubEnvironmentRepository(),
        new StubReferenceCounter({
          deployments: 0,
          enabled_deployments: 0,
          call_records: 0,
          orchestrations: 1,
        }),
        new FakeAuditSink(),
      );

      await expect(useCase.execute({ environment_id: ENVIRONMENT_ID }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.DEPLOYMENT_STATE_INVALID,
        details: { current_state: "orchestrations_exist" },
      });
    });

    it("TC-ENV-12 没有引用 → 物理删除并写 environment.delete 审计（cascade = 0）", async () => {
      const repository = new StubEnvironmentRepository();
      const audit = new FakeAuditSink();
      const useCase = new DeleteEnvironmentUseCase(repository, new StubReferenceCounter(), audit);

      const result = await useCase.execute({ environment_id: ENVIRONMENT_ID }, ctx);

      expect(result.id).toBe(ENVIRONMENT_ID);
      expect(result.project_id).toBe(FIXTURE.project_id);
      expect(repository.deleted).toEqual([ENVIRONMENT_ID]);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("environment.delete");
      expect(audit.events[0]!.event.detail).toEqual({ cascade: 0 });
    });
  });
});
