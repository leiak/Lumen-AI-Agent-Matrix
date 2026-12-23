/**
 * 部署参数更新用例测试。
 *
 * 覆盖的契约：
 *   - C-21：灰度权重同组 `enabled` 部署按权重**归一化加权随机**；
 *   - openapi `updateDeployment`：本端点**不改期望态**，只改路由单元的可变参数；
 *   - SC-02：部署层配置落在 `agent_config_items`（`scope_type='deployment'`），
 *     **不是** `agent_deployments.config`；
 *   - audit-events §6：写 `deployment.update` 审计，detail 只带 `changed_fields`。
 *
 * 用例编号：TC-DEP-APP-1 ~ TC-DEP-APP-4。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { UpdateDeploymentUseCase } from "../../src/application/lifecycle/update-deployment.usecase";
import {
  deploymentRecord,
  FakeAuditSink,
  FakeDeploymentRepository,
  FIXTURE,
  requestContext,
} from "../support/fakes";

const CTX = requestContext();

describe("更新部署参数用例", () => {
  describe("TC-DEP-APP-1 部署不存在", () => {
    it("→ 20011 DEPLOYMENT_NOT_FOUND", async () => {
      const repository = new FakeDeploymentRepository();
      repository.deployment = null;
      const useCase = new UpdateDeploymentUseCase(repository, new FakeAuditSink());

      await expect(
        useCase.execute(
          { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id, weight: 50 },
          CTX,
        ),
      ).rejects.toMatchObject({ code: ERROR_CODES.DEPLOYMENT_NOT_FOUND });
    });
  });

  describe("TC-DEP-APP-2 灰度权重", () => {
    it("更新权重 → 落库并写审计", async () => {
      const repository = new FakeDeploymentRepository();
      const audit = new FakeAuditSink();
      const useCase = new UpdateDeploymentUseCase(repository, audit);

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id, weight: 30 },
        CTX,
      );

      expect(repository.patches).toEqual([
        { deployment_id: FIXTURE.deployment_id, patch: { weight: 30 } },
      ]);
      expect(result.weight).toBe(30);
      expect(result.changed_fields).toEqual(["weight"]);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("deployment.update");
      expect(audit.events[0]?.event.resource_type).toBe("deployment");
      expect(audit.events[0]?.event.detail).toEqual({ changed_fields: ["weight"] });
    });

    it("不传权重 → 不改权重，只回显当前值", async () => {
      const repository = new FakeDeploymentRepository();
      repository.deployment = deploymentRecord({ weight: 70 });
      const audit = new FakeAuditSink();
      const useCase = new UpdateDeploymentUseCase(repository, audit);

      const result = await useCase.execute(
        { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id },
        CTX,
      );

      expect(repository.patches).toHaveLength(0);
      expect(result.weight).toBe(70);
      expect(result.changed_fields).toEqual([]);
      // 什么都没改 → 不写审计。
      expect(audit.events).toHaveLength(0);
    });
  });

  describe("TC-DEP-APP-3 展示名覆盖", () => {
    it("设置展示名 → 落库", async () => {
      const repository = new FakeDeploymentRepository();
      const useCase = new UpdateDeploymentUseCase(repository, new FakeAuditSink());

      const result = await useCase.execute(
        {
          agent_id: FIXTURE.agent_id,
          deployment_id: FIXTURE.deployment_id,
          display_name_override: "灰度 10%",
        },
        CTX,
      );

      expect(repository.patches[0]?.patch).toEqual({ display_name_override: "灰度 10%" });
      expect(result.display_name_override).toBe("灰度 10%");
    });

    it("空字符串表示**清除覆盖**（落库写 NULL，不是空串）", async () => {
      const repository = new FakeDeploymentRepository();
      repository.deployment = deploymentRecord({ display_name_override: "旧名字" });
      const useCase = new UpdateDeploymentUseCase(repository, new FakeAuditSink());

      const result = await useCase.execute(
        {
          agent_id: FIXTURE.agent_id,
          deployment_id: FIXTURE.deployment_id,
          display_name_override: "",
        },
        CTX,
      );

      expect(repository.patches[0]?.patch).toEqual({ display_name_override: null });
      expect(result.display_name_override).toBeUndefined();
    });
  });

  describe("TC-DEP-APP-4 部署层配置", () => {
    it("配置项 upsert 到部署作用域（L5），并写审计", async () => {
      const repository = new FakeDeploymentRepository();
      const audit = new FakeAuditSink();
      const useCase = new UpdateDeploymentUseCase(repository, audit);

      const result = await useCase.execute(
        {
          agent_id: FIXTURE.agent_id,
          deployment_id: FIXTURE.deployment_id,
          config: { timeout_ms: 5000 },
        },
        CTX,
      );

      expect(repository.configs).toEqual([
        { deployment_id: FIXTURE.deployment_id, config: { timeout_ms: 5000 } },
      ]);
      expect(result.changed_fields).toEqual(["config"]);
      expect(audit.events[0]?.event.detail).toEqual({ changed_fields: ["config"] });
    });

    it("同时改多个字段 → changed_fields 按提交顺序列出", async () => {
      const repository = new FakeDeploymentRepository();
      const audit = new FakeAuditSink();
      const useCase = new UpdateDeploymentUseCase(repository, audit);

      const result = await useCase.execute(
        {
          agent_id: FIXTURE.agent_id,
          deployment_id: FIXTURE.deployment_id,
          weight: 10,
          display_name_override: "灰度",
          config: { a: 1 },
        },
        CTX,
      );

      expect(result.changed_fields).toEqual(["weight", "display_name_override", "config"]);
      expect(audit.events).toHaveLength(1);
    });
  });
});
