/**
 * 智能体目录用例层的测试。
 *
 * 被测对象：`apps/api/src/application/catalog/agent-catalog.usecase.ts`。
 *
 * 用例编号：TC-AGENT-APP-1 ~ TC-AGENT-APP-12。
 *
 * ## 这一层在守什么
 *
 * 用例层是**规则的编排者**：它把领域层的纯函数判定、仓储的持久化、
 * 审计的副作用按正确的顺序串起来，并把契约错误翻译成平台错误码。
 *
 * 值得单独断言的三件事：
 *
 * ① **租户/项目边界来自 `ctx`，不是入参**——命令里根本没有 `project_id` 字段，
 *    调用方无法指定"看别的项目的智能体"；
 * ② **没有变化就没有副作用**——补丁与当前值一致时既不落库也不写审计
 *    （事件语义：状态没变就没有事件）；
 * ③ **破坏性变更是"声明 + 审批"两件事**——`allow_breaking=true` 只是声明，
 *    还要项目管理员角色才作数；两者都缺时先报权限不足，不泄露破坏性细节。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  CreateAgentVersionUseCase,
  DeleteAgentUseCase,
  GetAgentUseCase,
  ListProjectAgentsUseCase,
  UpdateAgentUseCase,
} from "../../src/application/catalog/agent-catalog.usecase";
import { computeManifestHash } from "../../src/domain/registration/canonical-json";
import {
  FakeAgentCatalogRepository,
  FakeAuditSink,
  FIXTURE,
  agentCatalogRecord,
  agentDetailRecord,
  agentListRow,
  requestContext,
  validManifest,
  withAgentVersion,
} from "../support/fakes";

/** 取出一个用例抛出的平台异常（失败即说明没按预期抛错）。 */
async function catchPlatformError(run: () => Promise<unknown>): Promise<PlatformError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof PlatformError) {
      return error;
    }
    throw error;
  }
  throw new Error("期望抛出 PlatformError，但调用成功了");
}

/**
 * 造一个"破坏性"的新版本 Manifest：把能力入参的 `text` 从字符串改成整数。
 *
 * 这是一次**类型收紧**（`type_narrowed`）：旧版本能接受的字符串请求在新版本
 * 下会被拒——正是 version-compat §7.2 说的"下游被打断"。
 *
 * 注意不能拿"删掉全部能力"当破坏性样本：`capabilities` 非空是 Manifest schema
 * 的硬约束，那样造出来的 Manifest 连校验都过不了，测的就不是破坏性检测了。
 */
function breakingManifest(): Record<string, unknown> {
  const manifest = withAgentVersion(validManifest(), "2.0.0");
  const capabilities = manifest["capabilities"] as Record<string, unknown>[];
  const inputSchema = capabilities[0]?.["input_schema"] as Record<string, unknown>;
  const properties = inputSchema["properties"] as Record<string, unknown>;
  properties["text"] = { type: "integer" };
  return manifest;
}

describe("智能体目录用例层", () => {
  describe("TC-AGENT-APP-1 列表只覆盖本项目的部署", () => {
    it("命令里没有项目字段，仓储收到的是请求上下文", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.rows = [agentListRow(), agentListRow({ deployment_id: "dep_2" })];
      const ctx = requestContext();

      const result = await new ListProjectAgentsUseCase(repository).execute(
        { filters: {}, page: 1, page_size: 20 },
        ctx,
      );

      expect(result.items).toHaveLength(2);
      expect(repository.lastCtx?.project_id).toBe(FIXTURE.project_id);
      expect(repository.lastCtx?.tenant_id).toBe(FIXTURE.tenant_id);
    });
  });

  describe("TC-AGENT-APP-2 过滤条件", () => {
    it("五个过滤条件原样传给仓储", async () => {
      const repository = new FakeAgentCatalogRepository();
      const filters = {
        environment: "env_1",
        type: "api_agent" as const,
        runtime_status: "online" as const,
        tag: "review",
        keyword: "审查",
      };

      await new ListProjectAgentsUseCase(repository).execute(
        { filters, page: 1, page_size: 20 },
        requestContext(),
      );

      expect(repository.lastFilters).toEqual(filters);
    });

    it("状态过滤只接受 active / archived", async () => {
      const repository = new FakeAgentCatalogRepository();

      await new ListProjectAgentsUseCase(repository).execute(
        { filters: { status: "archived" }, page: 1, page_size: 20 },
        requestContext(),
      );

      expect(repository.lastFilters?.status).toBe("archived");
    });
  });

  describe("TC-AGENT-APP-3 分页元数据", () => {
    it("has_next 按 page * page_size < total 判定", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.rows = Array.from({ length: 45 }, (_, index) =>
        agentListRow({ deployment_id: `dep_${index}` }),
      );

      const middle = await new ListProjectAgentsUseCase(repository).execute(
        { filters: {}, page: 2, page_size: 20 },
        requestContext(),
      );
      const last = await new ListProjectAgentsUseCase(repository).execute(
        { filters: {}, page: 3, page_size: 20 },
        requestContext(),
      );

      expect(middle.page).toBe(2);
      expect(middle.page_size).toBe(20);
      expect(middle.total).toBe(45);
      expect(middle.has_next).toBe(true);
      expect(middle.items).toHaveLength(20);
      expect(last.has_next).toBe(false);
      expect(last.items).toHaveLength(5);
    });
  });

  describe("TC-AGENT-APP-4 详情不存在", () => {
    it("查不到 → 20013 AGENT_NOT_FOUND（404）", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.detail = null;

      const error = await catchPlatformError(() =>
        new GetAgentUseCase(repository).execute({ agent_id: FIXTURE.agent_id }, requestContext()),
      );

      expect(error.code).toBe(ERROR_CODES.AGENT_NOT_FOUND);
      expect(error.httpStatus).toBe(404);
    });

    it("已软删除的智能体 → 同样按「不存在」处理", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.detail = agentDetailRecord({
        agent: agentCatalogRecord({ status: "deleted" }),
      });

      const error = await catchPlatformError(() =>
        new GetAgentUseCase(repository).execute({ agent_id: FIXTURE.agent_id }, requestContext()),
      );

      expect(error.code).toBe(ERROR_CODES.AGENT_NOT_FOUND);
    });
  });

  describe("TC-AGENT-APP-5 更新生效并写审计", () => {
    it("落库一次，审计记 action=agent.update 与 changed_fields", async () => {
      const repository = new FakeAgentCatalogRepository();
      const audit = new FakeAuditSink();

      const result = await new UpdateAgentUseCase(repository, audit).execute(
        { agent_id: FIXTURE.agent_id, body: { display_name: "新的名字", owner_team: "平台组" } },
        requestContext(),
      );

      expect(result.changed).toBe(true);
      expect(result.changed_fields).toEqual(["display_name", "owner_team"]);
      expect(repository.patches).toHaveLength(1);
      expect(repository.patches[0]?.patch).toEqual({
        display_name: "新的名字",
        owner_team: "平台组",
      });
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("agent.update");
      expect(audit.events[0]?.event.resource_id).toBe(FIXTURE.agent_id);
      expect(audit.events[0]?.event.detail?.["changed_fields"]).toEqual([
        "display_name",
        "owner_team",
      ]);
    });
  });

  describe("TC-AGENT-APP-6 无实际变化", () => {
    it("补丁与当前值一致 → 不落库、不写审计", async () => {
      const repository = new FakeAgentCatalogRepository();
      const audit = new FakeAuditSink();

      const result = await new UpdateAgentUseCase(repository, audit).execute(
        { agent_id: FIXTURE.agent_id, body: { display_name: "审查助手" } },
        requestContext(),
      );

      expect(result.changed).toBe(false);
      expect(result.changed_fields).toEqual([]);
      expect(repository.patches).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });
  });

  describe("TC-AGENT-APP-7 更新已删除对象", () => {
    it("当前状态 deleted → 20013，且不落库", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.agent = agentCatalogRecord({ status: "deleted" });
      const audit = new FakeAuditSink();

      const error = await catchPlatformError(() =>
        new UpdateAgentUseCase(repository, audit).execute(
          { agent_id: FIXTURE.agent_id, body: { display_name: "新的名字" } },
          requestContext(),
        ),
      );

      expect(error.code).toBe(ERROR_CODES.AGENT_NOT_FOUND);
      expect(repository.patches).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("请求体含未知字段 → 10001 并指出字段名", async () => {
      const repository = new FakeAgentCatalogRepository();
      const audit = new FakeAuditSink();

      const error = await catchPlatformError(() =>
        new UpdateAgentUseCase(repository, audit).execute(
          { agent_id: FIXTURE.agent_id, body: { nickname: "别名" } },
          requestContext(),
        ),
      );

      expect(error.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(error.httpStatus).toBe(400);
      expect(error.details?.["field"]).toBe("nickname");
    });
  });

  describe("TC-AGENT-APP-8 删除", () => {
    it("软删一次，部署一并废弃，审计记 action=agent.delete", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.deprecatedDeployments = 2;
      const audit = new FakeAuditSink();

      const result = await new DeleteAgentUseCase(repository, audit).execute(
        { agent_id: FIXTURE.agent_id },
        requestContext(),
      );

      expect(result.changed).toBe(true);
      expect(result.status).toBe("deleted");
      expect(repository.softDeleteCount).toBe(1);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("agent.delete");
      expect(audit.events[0]?.event.detail?.["cascade"]).toBe(2);
    });
  });

  describe("TC-AGENT-APP-9 删除幂等", () => {
    it("已删除的智能体再删一次 → 无副作用", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.agent = agentCatalogRecord({ status: "deleted" });
      const audit = new FakeAuditSink();

      const result = await new DeleteAgentUseCase(repository, audit).execute(
        { agent_id: FIXTURE.agent_id },
        requestContext(),
      );

      expect(result.changed).toBe(false);
      expect(repository.softDeleteCount).toBe(0);
      expect(audit.events).toHaveLength(0);
    });
  });

  describe("TC-AGENT-APP-10 非法 Manifest", () => {
    it("校验失败 → 20001，不落库", async () => {
      const repository = new FakeAgentCatalogRepository();
      const manifest = validManifest();
      delete manifest["capabilities"];

      const error = await catchPlatformError(() =>
        new CreateAgentVersionUseCase(repository).execute(
          { agent_id: FIXTURE.agent_id, manifest, allow_breaking: false },
          requestContext(),
        ),
      );

      expect(error.code).toBe(ERROR_CODES.MANIFEST_INVALID);
      expect(error.httpStatus).toBe(400);
      expect(repository.persistCount).toBe(0);
    });

    it("智能体不存在 → 20013", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.agent = null;

      const error = await catchPlatformError(() =>
        new CreateAgentVersionUseCase(repository).execute(
          { agent_id: FIXTURE.agent_id, manifest: validManifest(), allow_breaking: false },
          requestContext(),
        ),
      );

      expect(error.code).toBe(ERROR_CODES.AGENT_NOT_FOUND);
      expect(repository.persistCount).toBe(0);
    });
  });

  describe("TC-AGENT-APP-11 版本号幂等与冲突", () => {
    it("同版本号 + 同 hash → 200 幂等，不新建版本", async () => {
      const repository = new FakeAgentCatalogRepository();
      const manifest = validManifest();
      repository.existingVersion = {
        version_id: FIXTURE.version_id,
        version: "1.0.0",
        manifest_hash: computeManifestHash(manifest),
        status: "active",
        created_at: "2026-01-01T00:00:00.000Z",
      };

      const result = await new CreateAgentVersionUseCase(repository).execute(
        { agent_id: FIXTURE.agent_id, manifest, allow_breaking: false },
        requestContext(),
      );

      expect(result.idempotent).toBe(true);
      expect(result.http_status).toBe(200);
      expect(result.version_id).toBe(FIXTURE.version_id);
      expect(repository.persistCount).toBe(0);
    });

    it("同版本号 + 不同 hash → 20002 AGENT_VERSION_EXISTS（409）", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.existingVersion = {
        version_id: FIXTURE.version_id,
        version: "1.0.0",
        manifest_hash: "0".repeat(64),
        status: "active",
        created_at: "2026-01-01T00:00:00.000Z",
      };

      const error = await catchPlatformError(() =>
        new CreateAgentVersionUseCase(repository).execute(
          { agent_id: FIXTURE.agent_id, manifest: validManifest(), allow_breaking: false },
          requestContext(),
        ),
      );

      expect(error.code).toBe(ERROR_CODES.AGENT_VERSION_EXISTS);
      expect(error.httpStatus).toBe(409);
      expect(repository.persistCount).toBe(0);
    });
  });

  describe("TC-AGENT-APP-12 破坏性变更的声明与审批", () => {
    it("破坏性变更 + 未声明 allow_breaking → 10001 并给出 breaking_reasons", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.activeVersions = [
        {
          version_id: FIXTURE.version_id,
          version: "1.0.0",
          manifest: validManifest(),
          manifest_hash: computeManifestHash(validManifest()),
          created_at: "2026-01-01T00:00:00.000Z",
        },
      ];

      const error = await catchPlatformError(() =>
        new CreateAgentVersionUseCase(repository).execute(
          { agent_id: FIXTURE.agent_id, manifest: breakingManifest(), allow_breaking: false },
          requestContext({ roles: ["project_owner"] }),
        ),
      );

      expect(error.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(error.httpStatus).toBe(400);
      expect(error.details?.["field"]).toBe("allow_breaking");
      expect(Array.isArray(error.details?.["breaking_reasons"])).toBe(true);
      expect((error.details?.["breaking_reasons"] as unknown[]).length).toBeGreaterThan(0);
      expect(repository.persistCount).toBe(0);
    });

    it("破坏性变更 + developer 角色 → 40004 ROLE_FORBIDDEN（403），不泄露破坏性细节", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.activeVersions = [
        {
          version_id: FIXTURE.version_id,
          version: "1.0.0",
          manifest: validManifest(),
          manifest_hash: computeManifestHash(validManifest()),
          created_at: "2026-01-01T00:00:00.000Z",
        },
      ];

      const error = await catchPlatformError(() =>
        new CreateAgentVersionUseCase(repository).execute(
          { agent_id: FIXTURE.agent_id, manifest: breakingManifest(), allow_breaking: true },
          requestContext({ roles: ["developer"] }),
        ),
      );

      expect(error.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(error.httpStatus).toBe(403);
      expect(error.details?.["breaking_reasons"]).toBeUndefined();
      expect(repository.persistCount).toBe(0);
    });

    it("破坏性变更 + 管理员 + 已声明 → 落库，旧版本自动废弃并写审计", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.activeVersions = [
        {
          version_id: FIXTURE.version_id,
          version: "1.0.0",
          manifest: validManifest(),
          manifest_hash: computeManifestHash(validManifest()),
          created_at: "2026-01-01T00:00:00.000Z",
        },
      ];

      const result = await new CreateAgentVersionUseCase(repository).execute(
        { agent_id: FIXTURE.agent_id, manifest: breakingManifest(), allow_breaking: true },
        requestContext({ roles: ["project_admin"] }),
      );

      expect(result.http_status).toBe(201);
      expect(result.idempotent).toBe(false);
      expect(repository.persistCount).toBe(1);
      expect(repository.lastPersist?.deprecate_version_ids).toEqual([FIXTURE.version_id]);

      const actions = (repository.lastPersist?.audits ?? []).map((event) => event.action);
      expect(actions).toContain("agent_version.create");
      expect(actions).toContain("agent_version.deprecate");

      const create = repository.lastPersist?.audits.find(
        (event) => event.action === "agent_version.create",
      );
      expect(create?.detail["breaking"]).toBe(true);
      expect(create?.detail["allow_breaking"]).toBe(true);
      expect(create?.detail["old_manifest_hash"]).toBe(computeManifestHash(validManifest()));
      expect(create?.detail["new_manifest_hash"]).toBe(computeManifestHash(breakingManifest()));
    });

    it("兼容变更 → 不废弃旧版本，也不要求 allow_breaking", async () => {
      const repository = new FakeAgentCatalogRepository();
      repository.activeVersions = [
        {
          version_id: FIXTURE.version_id,
          version: "1.0.0",
          manifest: validManifest(),
          manifest_hash: computeManifestHash(validManifest()),
          created_at: "2026-01-01T00:00:00.000Z",
        },
      ];
      const compatible = withAgentVersion(validManifest(), "1.1.0");

      const result = await new CreateAgentVersionUseCase(repository).execute(
        { agent_id: FIXTURE.agent_id, manifest: compatible, allow_breaking: false },
        requestContext({ roles: ["developer"] }),
      );

      expect(result.http_status).toBe(201);
      expect(repository.lastPersist?.deprecate_version_ids).toEqual([]);
      const actions = (repository.lastPersist?.audits ?? []).map((event) => event.action);
      expect(actions).toContain("agent_version.create");
      expect(actions).not.toContain("agent_version.deprecate");
    });
  });
});
