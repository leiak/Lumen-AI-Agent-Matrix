/**
 * 版本生命周期用例测试。
 *
 * 覆盖的契约：
 *   - version-compat §6：状态机 `active → deprecated → retired`，`retired` 是终态；
 *   - 废弃端点幂等：对已废弃的版本重复废弃**不重复写审计**；
 *   - 终态不可迁移：对 `retired` 版本废弃 → `20018 VERSION_STATE_INVALID`；
 *   - LF-09：退役被 `enabled` 部署引用时**不自动退役**，记一条"待处理"审计并去重；
 *   - 自动迁移在读取路径上求值：读到的就是**生效后**的状态。
 *
 * 用例编号：TC-VER-APP-1 ~ TC-VER-APP-6。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  DeprecateVersionUseCase,
  GetVersionUseCase,
  ListVersionsUseCase,
} from "../../src/application/lifecycle/version-lifecycle.usecase";
import {
  FakeAuditSink,
  FakeVersionLifecycleRepository,
  FIXTURE,
  requestContext,
  versionSummary,
} from "../support/fakes";

const CTX = requestContext();

/** 固定时钟：2026-07-01T00:00:00Z（此时 `2026-06-30` 已到期）。 */
const NOW = new Date("2026-07-01T00:00:00.000Z");

describe("版本生命周期用例", () => {
  describe("TC-VER-APP-1 版本列表", () => {
    it("智能体不存在 → 20013", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.agentExistsResult = false;
      const useCase = new ListVersionsUseCase(repository, new FakeAuditSink(), { now: () => NOW });

      await expect(
        useCase.execute({ agent_id: FIXTURE.agent_id, page: 1, page_size: 20 }, CTX),
      ).rejects.toMatchObject({ code: ERROR_CODES.AGENT_NOT_FOUND });
    });

    it("列表按页返回并带上分页元数据", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [versionSummary({ version_id: "agv_1", version: "1.0.0" })];
      const useCase = new ListVersionsUseCase(repository, new FakeAuditSink(), { now: () => NOW });

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, page: 1, page_size: 20 },
        CTX,
      );

      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
      expect(result.page_size).toBe(20);
      expect(result.has_next).toBe(false);
      expect(result.items[0]?.version_id).toBe("agv_1");
    });

    it("has_next 在还有后续页时为 true", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [
        versionSummary({ version_id: "agv_1" }),
        versionSummary({ version_id: "agv_2" }),
        versionSummary({ version_id: "agv_3" }),
      ];
      const useCase = new ListVersionsUseCase(repository, new FakeAuditSink(), { now: () => NOW });

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, page: 1, page_size: 2 },
        CTX,
      );

      expect(result.total).toBe(3);
      expect(result.items).toHaveLength(2);
      expect(result.has_next).toBe(true);
    });
  });

  describe("TC-VER-APP-2 读取路径上求值自动迁移", () => {
    it("废弃日期到期 → 读到的就是 deprecated，并落库 + 写审计", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [versionSummary({ deprecate_after: "2026-06-30" })];
      const audit = new FakeAuditSink();
      const useCase = new ListVersionsUseCase(repository, audit, { now: () => NOW });

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, page: 1, page_size: 20 },
        CTX,
      );

      expect(result.items[0]?.status).toBe("deprecated");
      expect(repository.statusChanges).toEqual([
        { version_id: FIXTURE.version_id, status: "deprecated" },
      ]);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("agent_version.deprecate");
      expect(audit.events[0]?.event.detail).toMatchObject({
        from_status: "active",
        to_status: "deprecated",
        trigger: "lifecycle_date",
        outcome: "applied",
      });
    });

    it("还没到期 → 不落库、不写审计", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [versionSummary({ deprecate_after: "2026-12-31" })];
      const audit = new FakeAuditSink();
      const useCase = new ListVersionsUseCase(repository, audit, { now: () => NOW });

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, page: 1, page_size: 20 },
        CTX,
      );

      expect(result.items[0]?.status).toBe("active");
      expect(repository.statusChanges).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
      // 不会算退役迁移 → 就不查部署引用（省一次库查询）。
      expect(repository.enabledDeploymentQueries).toBe(0);
    });
  });

  describe("TC-VER-APP-3 LF-09 退役被部署引用阻塞", () => {
    it("仍被 enabled 部署引用 → 不退役，记一条 blocked 审计", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [
        versionSummary({
          status: "deprecated",
          deprecate_after: "2026-01-01",
          retire_after: "2026-06-30",
        }),
      ];
      repository.enabledDeployment = true;
      const audit = new FakeAuditSink();
      const useCase = new ListVersionsUseCase(repository, audit, { now: () => NOW });

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, page: 1, page_size: 20 },
        CTX,
      );

      expect(result.items[0]?.status).toBe("deprecated");
      expect(repository.statusChanges).toHaveLength(0);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("agent_version.retire");
      expect(audit.events[0]?.event.detail).toMatchObject({
        outcome: "blocked",
        reason: "referenced_by_enabled_deployment",
      });
    });

    it("同样的阻塞审计只记一次（去重）", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [
        versionSummary({
          status: "deprecated",
          deprecate_after: "2026-01-01",
          retire_after: "2026-06-30",
        }),
      ];
      repository.enabledDeployment = true;
      repository.retireBlockedAudit = true;
      const audit = new FakeAuditSink();
      const useCase = new ListVersionsUseCase(repository, audit, { now: () => NOW });

      await useCase.execute({ agent_id: FIXTURE.agent_id, page: 1, page_size: 20 }, CTX);

      expect(audit.events).toHaveLength(0);
    });
  });

  describe("TC-VER-APP-4 版本详情", () => {
    it("版本不存在 → 10004", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [];
      const useCase = new GetVersionUseCase(repository, new FakeAuditSink(), { now: () => NOW });

      await expect(
        useCase.execute({ agent_id: FIXTURE.agent_id, version_id: FIXTURE.version_id }, CTX),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    });

    it("详情带 Manifest 与能力派生索引", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.detail = {
        ...versionSummary(),
        manifest: { schema_version: "1.1" },
        capabilities: [
          {
            capability_id: "cap_1",
            name: "review",
            description: undefined,
            input_schema: {},
            output_schema: {},
            supports_stream: false,
            supports_async: false,
            dangerous: false,
            tags: [],
          },
        ],
      };
      const useCase = new GetVersionUseCase(repository, new FakeAuditSink(), { now: () => NOW });

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, version_id: FIXTURE.version_id },
        CTX,
      );

      expect(result.version.manifest).toEqual({ schema_version: "1.1" });
      expect(result.version.capabilities).toHaveLength(1);
      expect(result.version.capabilities[0]?.name).toBe("review");
    });
  });

  describe("TC-VER-APP-5 手工废弃", () => {
    it("active → deprecated，并写审计", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [versionSummary({ status: "active" })];
      const audit = new FakeAuditSink();
      const useCase = new DeprecateVersionUseCase(repository, audit, { now: () => NOW });

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, version_id: FIXTURE.version_id },
        CTX,
      );

      expect(result.status).toBe("deprecated");
      expect(result.changed).toBe(true);
      expect(repository.statusChanges).toEqual([
        { version_id: FIXTURE.version_id, status: "deprecated" },
      ]);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("agent_version.deprecate");
      expect(audit.events[0]?.event.detail).toMatchObject({
        from_status: "active",
        to_status: "deprecated",
        trigger: "manual",
        outcome: "applied",
      });
    });

    it("对已废弃的版本再废弃 → 幂等，不重复写审计", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [versionSummary({ status: "deprecated" })];
      const audit = new FakeAuditSink();
      const useCase = new DeprecateVersionUseCase(repository, audit, { now: () => NOW });

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, version_id: FIXTURE.version_id },
        CTX,
      );

      expect(result.status).toBe("deprecated");
      expect(result.changed).toBe(false);
      expect(repository.statusChanges).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("版本不存在 → 10004", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [];
      const useCase = new DeprecateVersionUseCase(repository, new FakeAuditSink(), {
        now: () => NOW,
      });

      await expect(
        useCase.execute({ agent_id: FIXTURE.agent_id, version_id: FIXTURE.version_id }, CTX),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    });
  });

  describe("TC-VER-APP-6 终态不可迁移", () => {
    it("对 retired 版本废弃 → 20018，details 带当前状态与允许状态", async () => {
      const repository = new FakeVersionLifecycleRepository();
      repository.versions = [versionSummary({ status: "retired" })];
      const audit = new FakeAuditSink();
      const useCase = new DeprecateVersionUseCase(repository, audit, { now: () => NOW });

      await expect(
        useCase.execute({ agent_id: FIXTURE.agent_id, version_id: FIXTURE.version_id }, CTX),
      ).rejects.toMatchObject({
        code: ERROR_CODES.VERSION_STATE_INVALID,
        details: {
          current_state: "retired",
          attempted_action: "deprecate",
          allowed_states: ["active", "deprecated"],
        },
      });
      expect(repository.statusChanges).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });
  });
});
