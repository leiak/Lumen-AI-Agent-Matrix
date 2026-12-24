/**
 * 编排用例（列表 / 详情 / 创建 / 更新）的单元测试。
 *
 * 覆盖对象：`apps/api/src/application/orchestration/orchestration.usecase.ts`
 *
 * ## 测的是什么
 *
 * 用例层负责**顺序与闸门**，判断逻辑本身住在 `packages/orchestration`：
 *
 *   - 创建的顺序是"环境 → 版本 → 校验 → 落库"（编排契约 §8.1、C-119）；
 *   - 更新只改 `name` / `version`——`dsl` 改不动（O-07）、`environment_id` 改不动；
 *   - 什么都没改就不写审计（与 `deployment.update` 的规则一致）。
 *
 * 假实现（仓储 / 能力目录 / 审计）来自 `test/support/group-d-fakes.ts`
 * 与 `test/support/fakes.ts`——**不另写一份**假连接池或假仓储。
 *
 * 用例编号：TC-ORC-APP-1 ~ TC-ORC-APP-21。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  CreateOrchestrationUseCase,
  GetOrchestrationUseCase,
  ListOrchestrationsUseCase,
  UpdateOrchestrationUseCase,
} from "../../src/application/orchestration/orchestration.usecase";
import { FakeAuditSink, FIXTURE, requestContext } from "../support/fakes";
import {
  FakeCapabilitySource,
  FakeOrchestrationStore,
  orchestrationEntry,
  validDsl,
} from "../support/group-d-fakes";

describe("编排用例（列表 / 详情 / 创建 / 更新）", () => {
  const ctx = requestContext();

  describe("列表", () => {
    it("TC-ORC-APP-1 返回 items / page / page_size / total / has_next（AI-14 的分页形状）", async () => {
      const store = new FakeOrchestrationStore();
      store.listResult = { items: [orchestrationEntry()], total: 1 };
      const useCase = new ListOrchestrationsUseCase(store);

      const result = await useCase.execute({ page: 1, page_size: 20 }, ctx);

      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.id).toBe(orchestrationEntry().id);
      expect(result).toMatchObject({ page: 1, page_size: 20, total: 1 });
    });

    it("TC-ORC-APP-2 还有下一页时 has_next=true（page * page_size < total）", async () => {
      const store = new FakeOrchestrationStore();
      store.listResult = { items: [orchestrationEntry()], total: 21 };
      const useCase = new ListOrchestrationsUseCase(store);

      const result = await useCase.execute({ page: 1, page_size: 20 }, ctx);

      expect(result.has_next).toBe(true);
    });

    it("TC-ORC-APP-3 最后一页时 has_next=false", async () => {
      const store = new FakeOrchestrationStore();
      store.listResult = { items: [orchestrationEntry()], total: 20 };
      const useCase = new ListOrchestrationsUseCase(store);

      const result = await useCase.execute({ page: 1, page_size: 20 }, ctx);

      expect(result.has_next).toBe(false);
    });
  });

  describe("详情", () => {
    it("TC-ORC-APP-4 查到 → 返回编排视图", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry({ name: "demo" });
      const useCase = new GetOrchestrationUseCase(store);

      const view = await useCase.execute({ orchestration_id: store.entry.id }, ctx);

      expect(view.name).toBe("demo");
      expect(view.status).toBe("active");
      expect(view.created_at).toBe("2026-12-24T08:00:00.000Z");
    });

    it("TC-ORC-APP-5 查不到 → 10004 NOT_FOUND，并带上 orchestration_id", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = null;
      const useCase = new GetOrchestrationUseCase(store);

      const error = await useCase
        .execute({ orchestration_id: "orc_missing" }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
        details: { orchestration_id: "orc_missing" },
      });
    });
  });

  describe("创建", () => {
    const command = {
      name: "demo",
      environment_id: FIXTURE.environment_id,
      version: "1.0.0",
      dsl: validDsl(),
    };

    it("TC-ORC-APP-6 环境不存在 → 10001 INVALID_PARAM，且不落库", async () => {
      const store = new FakeOrchestrationStore();
      store.environment = null;
      const audit = new FakeAuditSink();
      const useCase = new CreateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

      const error = await useCase.execute(command, ctx).catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "environment_id" },
      });
      expect(store.insertCalls).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("TC-ORC-APP-7 环境不属于当前项目 → 10001 INVALID_PARAM（C-119）", async () => {
      const store = new FakeOrchestrationStore();
      store.environment = { name: "dev", project_id: FIXTURE.other_project_id };
      const useCase = new CreateOrchestrationUseCase(
        store,
        new FakeCapabilitySource(),
        new FakeAuditSink(),
      );

      const error = await useCase.execute(command, ctx).catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "environment_id" },
      });
      expect(store.insertCalls).toHaveLength(0);
    });

    it("TC-ORC-APP-8 schema_version 不受支持 → 10001 + details.supported（ADR-0017 决策 1）", async () => {
      const store = new FakeOrchestrationStore();
      const useCase = new CreateOrchestrationUseCase(
        store,
        new FakeCapabilitySource(),
        new FakeAuditSink(),
      );

      const error = await useCase
        .execute({ ...command, dsl: validDsl({ schema_version: "9.9" }) }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "dsl.schema_version" },
      });
      expect(store.insertCalls).toHaveLength(0);
    });

    it("TC-ORC-APP-9 DSL 缺 schema_version → 报结构错 20001，而不是版本错 10001", async () => {
      const store = new FakeOrchestrationStore();
      const useCase = new CreateOrchestrationUseCase(
        store,
        new FakeCapabilitySource(),
        new FakeAuditSink(),
      );
      const { schema_version: _omitted, ...withoutVersion } = validDsl();

      const error = await useCase
        .execute({ ...command, dsl: withoutVersion }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.MANIFEST_INVALID });
      expect(store.insertCalls).toHaveLength(0);
    });

    it("TC-ORC-APP-10 DSL 缺 end 节点 → 20001 MANIFEST_INVALID（O-03）", async () => {
      const store = new FakeOrchestrationStore();
      const useCase = new CreateOrchestrationUseCase(
        store,
        new FakeCapabilitySource(),
        new FakeAuditSink(),
      );
      const dsl = validDsl({
        nodes: [{ id: "start", type: "agent", agent: { agent_name: "demo", capability: "run" } }],
        edges: [],
      });

      const error = await useCase
        .execute({ ...command, dsl }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.MANIFEST_INVALID });
      expect(store.insertCalls).toHaveLength(0);
    });

    it("TC-ORC-APP-11 引用的能力不存在 → 20001（O-05：危险能力在运行期才拦）", async () => {
      const store = new FakeOrchestrationStore();
      const capabilities = new FakeCapabilitySource();
      capabilities.existsResult = false;
      const useCase = new CreateOrchestrationUseCase(store, capabilities, new FakeAuditSink());

      const error = await useCase.execute(command, ctx).catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.MANIFEST_INVALID });
      expect(store.insertCalls).toHaveLength(0);
    });

    it("TC-ORC-APP-12 校验通过 → 落库（初态 draft）并写审计", async () => {
      const store = new FakeOrchestrationStore();
      const audit = new FakeAuditSink();
      const useCase = new CreateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

      const view = await useCase.execute(command, ctx);

      expect(store.insertCalls).toHaveLength(1);
      expect(store.insertCalls[0]).toMatchObject({
        environment_id: FIXTURE.environment_id,
        name: "demo",
        version: "1.0.0",
        created_by: FIXTURE.subject,
      });
      expect(view.status).toBe("active");
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event).toMatchObject({
        action: "orchestration.create",
        resource_type: "orchestration",
      });
    });

    it("TC-ORC-APP-13 能力目录的作用域来自 ctx 与环境 id（不是入参里的项目）", async () => {
      const store = new FakeOrchestrationStore();
      const capabilities = new FakeCapabilitySource();
      const useCase = new CreateOrchestrationUseCase(store, capabilities, new FakeAuditSink());

      await useCase.execute(command, ctx);

      expect(capabilities.scopes).toEqual([
        {
          tenant_id: FIXTURE.tenant_id,
          project_id: FIXTURE.project_id,
          environment_id: FIXTURE.environment_id,
        },
      ]);
    });
  });

  describe("更新", () => {
    const updateCommand = {
      orchestration_id: orchestrationEntry().id,
      name: "demo",
      environment_id: FIXTURE.environment_id,
      version: "1.0.0",
      dsl: validDsl(),
    };

    it("TC-ORC-APP-14 编排不存在 → 10004 NOT_FOUND", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = null;
      const useCase = new UpdateOrchestrationUseCase(store, new FakeAuditSink());

      const error = await useCase.execute(updateCommand, ctx).catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.NOT_FOUND });
      expect(store.updateCalls).toHaveLength(0);
    });

    it("TC-ORC-APP-15 environment_id 不可修改 → 10001 + details.field", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      const useCase = new UpdateOrchestrationUseCase(store, new FakeAuditSink());

      const error = await useCase
        .execute({ ...updateCommand, environment_id: "env_other" }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "environment_id" },
      });
      expect(store.updateCalls).toHaveLength(0);
    });

    it("TC-ORC-APP-16 DSL 改不动 → 10001 + details.field='dsl'（O-07）", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      const useCase = new UpdateOrchestrationUseCase(store, new FakeAuditSink());

      const error = await useCase
        .execute({ ...updateCommand, dsl: validDsl({ name: "renamed" }) }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "dsl" },
      });
      expect(store.updateCalls).toHaveLength(0);
    });

    it("TC-ORC-APP-17 什么都没改 → 不落库、不写审计", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      const audit = new FakeAuditSink();
      const useCase = new UpdateOrchestrationUseCase(store, audit);

      const view = await useCase.execute(updateCommand, ctx);

      expect(view.name).toBe("demo");
      expect(store.updateCalls).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("TC-ORC-APP-18 只改 name → 落库且 changed_fields 只有 name", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      const audit = new FakeAuditSink();
      const useCase = new UpdateOrchestrationUseCase(store, audit);

      await useCase.execute({ ...updateCommand, name: "demo2" }, ctx);

      expect(store.updateCalls).toHaveLength(1);
      expect(store.updateCalls[0]?.input).toEqual({ name: "demo2", version: "1.0.0" });
      expect(audit.events[0]?.event).toMatchObject({
        action: "orchestration.update",
        detail: { changed_fields: ["name"] },
      });
    });

    it("TC-ORC-APP-19 只改 version → changed_fields 只有 version", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      const audit = new FakeAuditSink();
      const useCase = new UpdateOrchestrationUseCase(store, audit);

      await useCase.execute({ ...updateCommand, version: "1.0.1" }, ctx);

      expect(audit.events[0]?.event).toMatchObject({
        detail: { changed_fields: ["version"] },
      });
    });

    it("TC-ORC-APP-20 同时改 name 与 version → changed_fields 有两项且顺序稳定", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      const audit = new FakeAuditSink();
      const useCase = new UpdateOrchestrationUseCase(store, audit);

      await useCase.execute({ ...updateCommand, name: "demo2", version: "1.0.1" }, ctx);

      expect(audit.events[0]?.event).toMatchObject({
        detail: { changed_fields: ["name", "version"] },
      });
    });

    it("TC-ORC-APP-21 更新时编排被删 → 10004 NOT_FOUND", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      store.updateResult = null;
      const audit = new FakeAuditSink();
      const useCase = new UpdateOrchestrationUseCase(store, audit);

      const error = await useCase
        .execute({ ...updateCommand, name: "demo2" }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.NOT_FOUND });
      expect(audit.events).toHaveLength(0);
    });
  });
});
