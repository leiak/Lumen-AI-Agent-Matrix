/**
 * 部署期望态迁移用例（enable / disable）测试。
 *
 * 覆盖的契约：
 *   - `docs/domain/state-machines.md` §2：期望态迁移表与 I-1 ~ I-4；
 *   - `docs/contracts/error-codes.yaml`：`20011 DEPLOYMENT_NOT_FOUND`（404）、
 *     `20012 DEPLOYMENT_STATE_INVALID`（409，details 必含
 *     `current_state` / `attempted_action`，可选 `allowed_actions`）；
 *   - `docs/platform/audit-events.md` §5 / §6：动作名 `deployment.enable` /
 *     `deployment.disable`，资源类型 `deployment`；
 *   - I-3：期望态的任何变更都必须写审计。
 *
 * 用例编号：TC-DEP-STATE-APP-1 ~ TC-DEP-STATE-APP-6。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  DisableDeploymentUseCase,
  EnableDeploymentUseCase,
} from "../../src/application/lifecycle/deployment-state.usecase";
import {
  FakeAuditSink,
  FakeDeploymentRepository,
  FIXTURE,
  deploymentRecord,
  requestContext,
} from "../support/fakes";

describe("部署期望态迁移用例", () => {
  let repository: FakeDeploymentRepository;
  let audit: FakeAuditSink;
  const ctx = requestContext();

  beforeEach(() => {
    repository = new FakeDeploymentRepository();
    audit = new FakeAuditSink();
  });

  describe("TC-DEP-STATE-APP-1 部署不存在", () => {
    it("查不到部署 → 20011 DEPLOYMENT_NOT_FOUND", async () => {
      repository.deployment = null;
      const useCase = new EnableDeploymentUseCase(repository, audit);

      await expect(
        useCase.execute({ agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.DEPLOYMENT_NOT_FOUND });
    });

    it("部署不存在时不写审计、不写库", async () => {
      repository.deployment = null;
      const useCase = new DisableDeploymentUseCase(repository, audit);

      await expect(
        useCase.execute({ agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id }, ctx),
      ).rejects.toBeInstanceOf(PlatformError);

      expect(audit.events).toHaveLength(0);
      expect(repository.transitions).toHaveLength(0);
    });
  });

  describe("TC-DEP-STATE-APP-2 非法迁移 → 20012", () => {
    it("在 draft 部署上禁用 → 20012，details 含当前态 / 尝试动作 / 可用动作", async () => {
      repository.deployment = deploymentRecord({ status: "draft" });
      const useCase = new DisableDeploymentUseCase(repository, audit);

      const error = await useCase
        .execute({ agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.DEPLOYMENT_STATE_INVALID);
      expect((error as PlatformError).details).toMatchObject({
        current_state: "draft",
        attempted_action: "disable",
        allowed_actions: ["enable"],
      });
    });

    it("在 deleted（终态）部署上启用 → 20012，allowed_actions 为空", async () => {
      repository.deployment = deploymentRecord({ status: "deleted" });
      const useCase = new EnableDeploymentUseCase(repository, audit);

      const error = await useCase
        .execute({ agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id }, ctx)
        .catch((caught: unknown) => caught);

      expect((error as PlatformError).code).toBe(ERROR_CODES.DEPLOYMENT_STATE_INVALID);
      expect((error as PlatformError).details).toMatchObject({
        current_state: "deleted",
        attempted_action: "enable",
        allowed_actions: [],
      });
    });

    it("非法迁移不写库、不写审计", async () => {
      repository.deployment = deploymentRecord({ status: "draft" });
      const useCase = new DisableDeploymentUseCase(repository, audit);

      await useCase
        .execute({ agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id }, ctx)
        .catch(() => undefined);

      expect(repository.transitions).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });
  });

  describe("TC-DEP-STATE-APP-3 启用：写库 + 写审计", () => {
    it("draft → enabled：落库并写 `deployment.enable` 审计", async () => {
      repository.deployment = deploymentRecord({ status: "draft" });
      const useCase = new EnableDeploymentUseCase(repository, audit);

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id },
        ctx,
      );

      expect(result.status).toBe("enabled");
      expect(result.changed).toBe(true);
      expect(result.deployment_id).toBe(FIXTURE.deployment_id);
      expect(result.agent_id).toBe(FIXTURE.agent_id);
      expect(result.version_id).toBe(FIXTURE.version_id);

      expect(repository.transitions).toEqual([
        {
          deployment_id: FIXTURE.deployment_id,
          transition: {
            from_status: "draft",
            to_status: "enabled",
            runtime_status: "unknown",
          },
        },
      ]);
    });

    it("审计事件的动作名 / 资源类型 / 详情符合审计契约", async () => {
      repository.deployment = deploymentRecord({ status: "draft" });
      const useCase = new EnableDeploymentUseCase(repository, audit);

      await useCase.execute(
        { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id },
        ctx,
      );

      expect(audit.events).toHaveLength(1);
      const event = audit.events[0]?.event;
      expect(event?.action).toBe("deployment.enable");
      expect(event?.resource_type).toBe("deployment");
      expect(event?.resource_id).toBe(FIXTURE.deployment_id);
      expect(event?.detail).toMatchObject({ from_status: "draft", to_status: "enabled" });
    });
  });

  describe("TC-DEP-STATE-APP-4 禁用：写库 + 写审计", () => {
    it("enabled → disabled：派生态落 `disabled`", async () => {
      repository.deployment = deploymentRecord({ status: "enabled" });
      const useCase = new DisableDeploymentUseCase(repository, audit);

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id },
        ctx,
      );

      expect(result.status).toBe("disabled");
      expect(result.changed).toBe(true);
      expect(repository.transitions[0]?.transition).toEqual({
        from_status: "enabled",
        to_status: "disabled",
        runtime_status: "disabled",
      });
    });

    it("审计动作是 `deployment.disable`", async () => {
      repository.deployment = deploymentRecord({ status: "enabled" });
      const useCase = new DisableDeploymentUseCase(repository, audit);

      await useCase.execute(
        { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id },
        ctx,
      );

      expect(audit.events[0]?.event.action).toBe("deployment.disable");
      expect(audit.events[0]?.event.detail).toMatchObject({
        from_status: "enabled",
        to_status: "disabled",
      });
    });
  });

  describe("TC-DEP-STATE-APP-5 幂等命中", () => {
    it("已是 enabled 再启用 → 状态不变、不写库、不写审计", async () => {
      repository.deployment = deploymentRecord({ status: "enabled" });
      const useCase = new EnableDeploymentUseCase(repository, audit);

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id },
        ctx,
      );

      expect(result.status).toBe("enabled");
      expect(result.changed).toBe(false);
      expect(repository.transitions).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("已是 disabled 再禁用 → 状态不变、不写库、不写审计", async () => {
      repository.deployment = deploymentRecord({ status: "disabled" });
      const useCase = new DisableDeploymentUseCase(repository, audit);

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id },
        ctx,
      );

      expect(result.status).toBe("disabled");
      expect(result.changed).toBe(false);
      expect(repository.transitions).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });
  });

  describe("TC-DEP-STATE-APP-6 并发改动（乐观锁未命中）", () => {
    it("迁移未命中时按**实际**当前态报 20012，不覆盖别人的意图", async () => {
      repository.deployment = deploymentRecord({ status: "draft" });
      repository.optimisticLockHit = false;
      const useCase = new EnableDeploymentUseCase(repository, audit);

      const error = await useCase
        .execute({ agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id }, ctx)
        .catch((caught: unknown) => caught);

      expect((error as PlatformError).code).toBe(ERROR_CODES.DEPLOYMENT_STATE_INVALID);
      expect(audit.events).toHaveLength(0);
    });

    it("迁移未命中且部署已被删除 → 20011 DEPLOYMENT_NOT_FOUND", async () => {
      repository.deployment = deploymentRecord({ status: "draft" });
      repository.optimisticLockHit = false;
      const useCase = new EnableDeploymentUseCase(repository, audit);

      // 模拟"迁移期间这条部署被软删除"：乐观锁未命中后重新读取已查不到。
      repository.findDeployment = async () => null;

      const error = await useCase
        .execute({ agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id }, ctx)
        .catch((caught: unknown) => caught);

      expect((error as PlatformError).code).toBe(ERROR_CODES.DEPLOYMENT_NOT_FOUND);
    });
  });
});
