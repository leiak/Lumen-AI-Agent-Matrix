/**
 * 项目用例测试（项目切片）。
 *
 * 覆盖的契约：
 *   - `docs/contracts/openapi.yaml` 的 `createProject` / `listProjects` /
 *     `getProject` / `updateProject` / `deleteProject`；
 *   - `docs/security/roles-permissions.md` §3 第 1 ~ 5 行（权限点与数据范围）、
 *     §4.2 **RP-10**（角色等级）、**RP-15**（租户作用域端点的授权）；
 *   - `docs/platform/audit-events.md` §5（`project.create` / `project.update` /
 *     `project.delete`）与 §6（`*.create` / `*.update` / `*.delete` 的键集合）；
 *   - `docs/platform/alert-rules.md` R-26 / R-27（默认规则由平台预置，
 *     `target_type='agent'` + `target_id=NULL`）；
 *   - C-10（租户边界只来自 `ctx`）、CT-31（入参非法一律 `10001`）。
 *
 * 用例编号：TC-PROJECT-1 ~ TC-PROJECT-15。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  PlatformSettingsReader,
  ProjectEntry,
  ProjectPage,
  ProjectPatch,
  ProjectRepository,
} from "../../src/application/projects/project.repository";
import type {
  ProjectProvisioner,
  ProjectProvisioning,
} from "../../src/application/projects/provisioning";
import {
  CreateProjectUseCase,
  DeleteProjectUseCase,
  GetProjectUseCase,
  ListProjectsUseCase,
  UpdateProjectUseCase,
} from "../../src/application/projects/project.usecase";
import { FakeAuditSink, FIXTURE, requestContext } from "../support/fakes";

const PROJECT_ID = "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** `platform_settings.alert_rules.default` 的种子值（与 DDL §14 一致）。 */
const DEFAULT_ALERT_RULES = [
  {
    name: "agent_offline",
    metric: "heartbeat_lost",
    operator: "gt",
    threshold: 0,
    window_sec: 300,
    severity: "critical",
  },
  {
    name: "high_error_rate",
    metric: "error_rate",
    operator: "gt",
    threshold: 0.05,
    window_sec: 300,
    severity: "warning",
  },
  {
    name: "p99_latency_high",
    metric: "p99_latency_ms",
    operator: "gt",
    threshold: 10000,
    window_sec: 300,
    severity: "warning",
  },
  {
    name: "concurrency_saturated",
    metric: "inflight",
    operator: "gte",
    threshold: 1,
    window_sec: 60,
    severity: "warning",
  },
  {
    name: "task_failure_rate",
    metric: "task_fail_rate",
    operator: "gt",
    threshold: 0.1,
    window_sec: 600,
    severity: "critical",
  },
];

/** 造一个项目记录。 */
function projectEntry(overrides: Partial<ProjectEntry> = {}): ProjectEntry {
  return {
    id: PROJECT_ID,
    tenant_id: FIXTURE.tenant_id,
    name: "demo",
    display_name: "演示项目",
    description: null,
    owner_id: FIXTURE.subject,
    status: "active",
    settings: {},
    created_at: "2026-12-19T08:00:00.000Z",
    updated_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

/** 项目仓储的假实现。 */
class StubProjectRepository implements ProjectRepository {
  readonly updated: { projectId: string; patch: ProjectPatch }[] = [];
  readonly softDeleted: string[] = [];
  tenantProjectCount = 1;

  constructor(
    private readonly page: ProjectPage = { items: [projectEntry()], total: 1 },
    private readonly existing: ProjectEntry | null = projectEntry(),
  ) {}

  async list(
    ctx: RequestContext,
    userId: string,
    page: number,
    pageSize: number,
  ): Promise<ProjectPage> {
    void ctx;
    void userId;
    void page;
    void pageSize;
    return this.page;
  }

  async find(ctx: RequestContext, projectId: string): Promise<ProjectEntry | null> {
    void ctx;
    return this.existing?.id === projectId ? this.existing : null;
  }

  async update(
    ctx: RequestContext,
    projectId: string,
    patch: ProjectPatch,
  ): Promise<ProjectEntry | null> {
    void ctx;
    this.updated.push({ projectId, patch });
    if (this.existing === null || this.existing.id !== projectId) {
      return null;
    }
    return {
      ...this.existing,
      display_name: patch.display_name ?? this.existing.display_name,
      description: patch.description ?? this.existing.description,
      settings: patch.settings ?? this.existing.settings,
    };
  }

  async softDelete(ctx: RequestContext, projectId: string): Promise<string | null> {
    void ctx;
    if (this.existing === null || this.existing.id !== projectId) {
      return null;
    }
    this.softDeleted.push(projectId);
    return projectId;
  }

  async countTenantProjects(ctx: RequestContext): Promise<number> {
    void ctx;
    return this.tenantProjectCount;
  }
}

/** 平台设置的假实现。 */
class StubPlatformSettingsReader implements PlatformSettingsReader {
  constructor(private readonly value: unknown = DEFAULT_ALERT_RULES) {}

  async readJson(ctx: RequestContext, key: string): Promise<unknown> {
    void ctx;
    void key;
    return this.value;
  }
}

/** 项目开荒的假实现。 */
class StubProjectProvisioner implements ProjectProvisioner {
  readonly payloads: ProjectProvisioning[] = [];

  async provision(ctx: RequestContext, payload: ProjectProvisioning): Promise<void> {
    void ctx;
    this.payloads.push(payload);
  }
}

describe("项目用例", () => {
  const ctx = requestContext({ project_id: "" });

  describe("TC-PROJECT-1 ~ 8 创建项目", () => {
    it("TC-PROJECT-1 一次开荒写四张表：项目 + 四个内置环境 + owner 成员行 + 默认告警规则", async () => {
      const provisioner = new StubProjectProvisioner();
      const audit = new FakeAuditSink();
      const useCase = new CreateProjectUseCase(
        provisioner,
        new StubPlatformSettingsReader(),
        audit,
      );

      const result = await useCase.execute({ name: "demo" }, ctx);

      expect(result.name).toBe("demo");
      expect(result.status).toBe("active");
      expect(result.owner_id).toBe(FIXTURE.subject);
      expect(result.id.startsWith("prj_")).toBe(true);

      expect(provisioner.payloads).toHaveLength(1);
      const payload = provisioner.payloads[0]!;
      // 四个内置环境，dev 是默认环境。
      expect(payload.environments.map((env) => env.name)).toEqual([
        "dev",
        "test",
        "staging",
        "prod",
      ]);
      expect(payload.environments.filter((env) => env.is_default)).toHaveLength(1);
      expect(payload.environments.find((env) => env.is_default)?.name).toBe("dev");
      // 创建者的成员行——没有它，新项目谁也管不了（AS-11）。
      expect(payload.owner.user_id).toBe(FIXTURE.subject);
      expect(payload.owner.role).toBe("project_owner");
      // 默认告警规则来自平台设置（R-26 / R-27）。
      expect(payload.alert_rules).toHaveLength(5);
      expect(payload.alert_rules.every((rule) => rule.target_type === "agent")).toBe(true);
      expect(payload.alert_rules.every((rule) => rule.channels.length === 0)).toBe(true);
      // 表达式由平台预置并**展开窗口**：300 秒折成 PromQL 的 "5m"（R-07 / R-08）。
      expect(payload.alert_rules[0]!.expr).toContain("5m");
    });

    it("TC-PROJECT-2 只写一条 project.create 审计事件", async () => {
      const audit = new FakeAuditSink();
      const useCase = new CreateProjectUseCase(
        new StubProjectProvisioner(),
        new StubPlatformSettingsReader(),
        audit,
      );

      await useCase.execute({ name: "demo" }, ctx);

      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("project.create");
      expect(audit.events[0]!.event.resource_type).toBe("project");
      const detail = audit.events[0]!.event.detail as Record<string, unknown>;
      expect(Array.isArray(detail["changed_fields"])).toBe(true);
      expect(detail["after"]).toBeDefined();
      expect(detail["before"]).toBeUndefined();
    });

    it("TC-PROJECT-3 项目名不合法 → 10001，且不开荒", async () => {
      const provisioner = new StubProjectProvisioner();
      const useCase = new CreateProjectUseCase(
        provisioner,
        new StubPlatformSettingsReader(),
        new FakeAuditSink(),
      );

      await expect(useCase.execute({ name: "Demo" }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
      });
      expect(provisioner.payloads).toHaveLength(0);
    });

    it("TC-PROJECT-4 平台默认告警规则缺失 → 50001", async () => {
      const provisioner = new StubProjectProvisioner();
      const useCase = new CreateProjectUseCase(
        provisioner,
        new StubPlatformSettingsReader(null),
        new FakeAuditSink(),
      );

      await expect(useCase.execute({ name: "demo" }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.INTERNAL_ERROR,
      });
      expect(provisioner.payloads).toHaveLength(0);
    });

    it("TC-PROJECT-5 默认规则的阈值量纲与能力不符 → 50001", async () => {
      const provisioner = new StubProjectProvisioner();
      const useCase = new CreateProjectUseCase(
        provisioner,
        new StubPlatformSettingsReader([
          {
            name: "broken",
            metric: "error_rate",
            operator: "gt",
            // 比率类能力的阈值必须落在 0 ~ 1（R-11）。
            threshold: 5,
            window_sec: 300,
            severity: "warning",
          },
        ]),
        new FakeAuditSink(),
      );

      await expect(useCase.execute({ name: "demo" }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.INTERNAL_ERROR,
      });
      expect(provisioner.payloads).toHaveLength(0);
    });

    it("TC-PROJECT-6 默认规则的能力名不在闭集里 → 50001", async () => {
      const provisioner = new StubProjectProvisioner();
      const useCase = new CreateProjectUseCase(
        provisioner,
        new StubPlatformSettingsReader([
          {
            name: "broken",
            metric: "not_a_metric",
            operator: "gt",
            threshold: 1,
            window_sec: 300,
            severity: "warning",
          },
        ]),
        new FakeAuditSink(),
      );

      await expect(useCase.execute({ name: "demo" }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.INTERNAL_ERROR,
      });
    });

    it("TC-PROJECT-7 租户边界只来自 ctx——项目行的 tenant_id 恒等于 ctx.tenant_id", async () => {
      const provisioner = new StubProjectProvisioner();
      const useCase = new CreateProjectUseCase(
        provisioner,
        new StubPlatformSettingsReader(),
        new FakeAuditSink(),
      );

      await useCase.execute({ name: "demo" }, ctx);

      expect(provisioner.payloads[0]!.project.tenant_id).toBe(ctx.tenant_id);
    });

    it("TC-PROJECT-8 创建项目不依赖 ctx.project_id——开荒载荷里的项目 id 是新生成的", async () => {
      const provisioner = new StubProjectProvisioner();
      const useCase = new CreateProjectUseCase(
        provisioner,
        new StubPlatformSettingsReader(),
        new FakeAuditSink(),
      );

      await useCase.execute({ name: "demo" }, requestContext({ project_id: "" }));

      // 租户作用域端点的 `ctx.project_id` 恒为空串（RP-15 ②），
      // 所以载荷里的项目 id 只能是**新生成**的，不能来自 ctx。
      expect(provisioner.payloads[0]!.project.id.startsWith("prj_")).toBe(true);
      expect(provisioner.payloads[0]!.project.id).not.toBe("");
    });
  });

  describe("TC-PROJECT-9 ~ 10 项目列表", () => {
    it("TC-PROJECT-9 返回条目与分页元数据", async () => {
      const repository = new StubProjectRepository();
      const useCase = new ListProjectsUseCase(repository);

      const result = await useCase.execute({ page: 1, page_size: 20 }, ctx);

      expect(result.items).toHaveLength(1);
      expect(result.items[0]!.id).toBe(PROJECT_ID);
      expect(result.page).toBe(1);
      expect(result.page_size).toBe(20);
      expect(result.total).toBe(1);
      expect(result.has_next).toBe(false);
    });

    it("TC-PROJECT-10 has_next 由 total 与分页算出", async () => {
      const repository = new StubProjectRepository({
        items: [projectEntry()],
        total: 21,
      });
      const useCase = new ListProjectsUseCase(repository);

      const result = await useCase.execute({ page: 1, page_size: 20 }, ctx);

      expect(result.has_next).toBe(true);
    });
  });

  describe("TC-PROJECT-11 项目详情", () => {
    it("TC-PROJECT-11 项目不存在 → 10004", async () => {
      const useCase = new GetProjectUseCase(
        new StubProjectRepository({ items: [], total: 0 }, null),
      );

      await expect(useCase.execute({ project_id: PROJECT_ID }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
      });
    });
  });

  describe("TC-PROJECT-12 ~ 13 更新项目", () => {
    it("TC-PROJECT-12 什么都没改 → 不写库、不写审计", async () => {
      const repository = new StubProjectRepository();
      const audit = new FakeAuditSink();
      const useCase = new UpdateProjectUseCase(repository, audit);

      const result = await useCase.execute(
        { project_id: PROJECT_ID, display_name: "演示项目" },
        ctx,
      );

      expect(result.display_name).toBe("演示项目");
      expect(repository.updated).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("TC-PROJECT-13 有变化 → 写 project.update 审计（changed_fields / before / after）", async () => {
      const repository = new StubProjectRepository();
      const audit = new FakeAuditSink();
      const useCase = new UpdateProjectUseCase(repository, audit);

      await useCase.execute({ project_id: PROJECT_ID, description: "新的描述" }, ctx);

      expect(repository.updated).toHaveLength(1);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("project.update");
      const detail = audit.events[0]!.event.detail as Record<string, unknown>;
      expect(detail["changed_fields"]).toEqual(["description"]);
      expect(detail["before"]).toBeDefined();
      expect(detail["after"]).toBeDefined();
    });
  });

  describe("TC-PROJECT-14 删除项目", () => {
    it("TC-PROJECT-14 软删除并写 project.delete 审计（cascade = 0）", async () => {
      const repository = new StubProjectRepository();
      const audit = new FakeAuditSink();
      const useCase = new DeleteProjectUseCase(repository, audit);

      const result = await useCase.execute({ project_id: PROJECT_ID }, ctx);

      expect(result.project_id).toBe(PROJECT_ID);
      expect(result.status).toBe("deleted");
      expect(repository.softDeleted).toEqual([PROJECT_ID]);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]!.event.action).toBe("project.delete");
      expect(audit.events[0]!.event.detail).toEqual({ cascade: 0 });
    });

    it("TC-PROJECT-15 项目不存在 → 10004", async () => {
      const useCase = new DeleteProjectUseCase(
        new StubProjectRepository({ items: [], total: 0 }, null),
        new FakeAuditSink(),
      );

      await expect(useCase.execute({ project_id: PROJECT_ID }, ctx)).rejects.toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
      });
    });
  });
});
