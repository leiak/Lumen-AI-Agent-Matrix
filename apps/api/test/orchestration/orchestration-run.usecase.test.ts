/**
 * 编排用例（校验 / 提交执行 / 执行记录）的单元测试。
 *
 * 覆盖对象：`apps/api/src/application/orchestration/orchestration-run.usecase.ts`
 *
 * ## 三条贯穿全部用例的规则（编排契约 §8、ADR-0004）
 *
 *   - `run` **只提交，不等待**——202 表示"已提交"，不表示"已完成"；
 *   - 引擎不可用就 `503`（`50008`），**不做自研降级执行**；
 *   - 幂等命中时**回放**首次结果，**不产生第二次执行**。
 *
 * ## 为什么幂等要单独一大组用例
 *
 * 幂等是这个端点上**唯一会产生"第二次副作用"风险**的地方：
 * 命中时必须回放、摘要不同时必须报 `10010`、窗口过期时必须放行重跑。
 * 三条判定各有各的分支，漏掉一条就是一次重复扣费或一次重复执行。
 *
 * 用例编号：TC-ORC-APP-22 ~ TC-ORC-APP-53。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  ListOrchestrationExecutionsUseCase,
  ValidateOrchestrationUseCase,
} from "../../src/application/orchestration/orchestration-run.usecase";
import { temporalUnavailable } from "../../src/application/orchestration/orchestration-engine.port";
import { FakeAuditSink, requestContext } from "../support/fakes";
import {
  EXECUTION_ID,
  executionEntry,
  FakeCapabilitySource,
  FakeOrchestrationStore,
  orchestrationEntry,
  validDsl,
} from "../support/group-d-fakes";
import {
  buildRunUseCase,
  idempotencyRecord,
  IDEMPOTENCY_KEY,
  ORC_ID,
} from "../support/run-usecase-fixtures";
import type { OrchestrationEntry } from "../../src/application/orchestration/orchestration.repository";

describe("编排用例（校验 / 提交执行 / 执行记录）", () => {
  const ctx = requestContext();

  describe("校验编排", () => {
    // 校验要写一条 `orchestration.validate` 审计（A-13）——用假 sink 收集断言。
    const audit = new FakeAuditSink();

    it("TC-ORC-APP-22 编排不存在 → 10004 NOT_FOUND", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = null;
      const useCase = new ValidateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

      const error = await useCase
        .execute({ orchestration_id: ORC_ID }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
        details: { orchestration_id: ORC_ID },
      });
    });

    it("TC-ORC-APP-23 校验已保存的编排 → valid=true 且不产生任何副作用", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      audit.events.length = 0;
      const useCase = new ValidateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

      const result = await useCase.execute({ orchestration_id: ORC_ID }, ctx);

      expect(result).toEqual({ valid: true, errors: [] });
      expect(store.insertCalls).toHaveLength(0);
      expect(store.updateCalls).toHaveLength(0);
      // A-13：校验**写一条审计**，但 detail **不记录输入内容** → 空对象。
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event).toMatchObject({
        action: "orchestration.validate",
        resource_type: "orchestration",
        resource_id: ORC_ID,
        detail: {},
      });
    });

    it("TC-ORC-APP-24 带草稿 → 校验草稿而不是已保存的那份（C-120：同一条管线）", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      const useCase = new ValidateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

      const result = await useCase.execute(
        { orchestration_id: ORC_ID, draft: validDsl({ name: "renamed" }) },
        ctx,
      );

      expect(result.valid).toBe(true);
    });

    it("TC-ORC-APP-25 校验失败 → 200 的 valid=false，错误项形状是 {rule_id, node_id, message}", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      const useCase = new ValidateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);
      const dsl = validDsl({
        nodes: [{ id: "start", type: "agent", agent: { agent_name: "demo", capability: "run" } }],
        edges: [],
      });

      const result = await useCase.execute({ orchestration_id: ORC_ID, draft: dsl }, ctx);

      expect(result.valid).toBe(false);
      expect(result.errors[0]).toMatchObject({ rule_id: "O-03", node_id: "" });
      expect(Object.keys(result.errors[0] ?? {}).sort()).toEqual(["message", "node_id", "rule_id"]);
    });

    it("TC-ORC-APP-26 环境查不到 → 环境名为空，但判定照常给出结论", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      store.environment = null;
      const useCase = new ValidateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

      const result = await useCase.execute({ orchestration_id: ORC_ID }, ctx);

      expect(result.valid).toBe(true);
    });
  });

  describe("提交执行：存在性与状态闸门", () => {
    it("TC-ORC-APP-27 编排不存在 → 10004 NOT_FOUND，且不提交引擎", async () => {
      const { useCase, engine, store } = buildRunUseCase();
      store.entry = null;

      const error = await useCase
        .execute({ orchestration_id: ORC_ID }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.NOT_FOUND });
      expect(engine.requests).toHaveLength(0);
    });

    it("TC-ORC-APP-28 已停用（disabled）→ 10005 CONFLICT，并带上状态", async () => {
      const { useCase, engine } = buildRunUseCase({ status: "disabled" });

      const error = await useCase
        .execute({ orchestration_id: ORC_ID }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: { orchestration_id: ORC_ID, status: "disabled" },
      });
      expect(engine.requests).toHaveLength(0);
    });

    it("TC-ORC-APP-29 已归档（archived）→ 10005 CONFLICT", async () => {
      const { useCase, engine } = buildRunUseCase({ status: "archived" });

      const error = await useCase
        .execute({ orchestration_id: ORC_ID }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.CONFLICT });
      expect(engine.requests).toHaveLength(0);
    });

    it("TC-ORC-APP-30 草稿（draft）可以提交执行", async () => {
      const { useCase, engine } = buildRunUseCase({ status: "draft" });

      const result = await useCase.execute({ orchestration_id: ORC_ID }, ctx);

      expect(result.execution_id).toMatch(/^exec_/);
      expect(engine.requests).toHaveLength(1);
    });

    it("TC-ORC-APP-31 已启用（active）可以提交执行", async () => {
      const { useCase, engine } = buildRunUseCase({ status: "active" });

      const result = await useCase.execute({ orchestration_id: ORC_ID }, ctx);

      expect(result.run_id).toBe("run_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(engine.requests).toHaveLength(1);
    });
  });

  describe("提交执行：提交前复校 DSL", () => {
    it("TC-ORC-APP-32 能力在保存后被下线 → 20001 MANIFEST_INVALID，且不提交引擎", async () => {
      const { useCase, engine, capabilities } = buildRunUseCase();
      capabilities.existsResult = false;

      const error = await useCase
        .execute({ orchestration_id: ORC_ID }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.MANIFEST_INVALID });
      expect(engine.requests).toHaveLength(0);
    });

    it("TC-ORC-APP-33 schema_version 不受支持 → 10001 + details.field='dsl.schema_version'", async () => {
      const { useCase, engine, store } = buildRunUseCase();
      store.entry = orchestrationEntry({
        dsl: validDsl({ schema_version: "9.9" }) as unknown as OrchestrationEntry["dsl"],
      });

      const error = await useCase
        .execute({ orchestration_id: ORC_ID }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "dsl.schema_version" },
      });
      expect(engine.requests).toHaveLength(0);
    });

    it("TC-ORC-APP-34 DSL 结构非法 → 20001 MANIFEST_INVALID", async () => {
      const { useCase, engine, store } = buildRunUseCase();
      store.entry = orchestrationEntry({
        dsl: validDsl({
          nodes: [{ id: "start", type: "agent", agent: { agent_name: "demo", capability: "run" } }],
          edges: [],
        }) as unknown as OrchestrationEntry["dsl"],
      });

      const error = await useCase
        .execute({ orchestration_id: ORC_ID }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.MANIFEST_INVALID });
      expect(engine.requests).toHaveLength(0);
    });
  });

  describe("提交执行：幂等", () => {
    it("TC-ORC-APP-35 命中幂等 → 回放首次结果，且**不产生第二次执行**", async () => {
      const { useCase, engine, idempotency, store } = buildRunUseCase();
      idempotency.record = idempotencyRecord();

      const result = await useCase.execute(
        { orchestration_id: ORC_ID, idempotency_key: IDEMPOTENCY_KEY },
        ctx,
      );

      expect(result).toEqual({
        workflow_id: "demo__1.0.0__exec_first",
        run_id: "run_first",
        execution_id: "exec_first",
      });
      expect(engine.requests).toHaveLength(0);
      expect(store.insertExecutionCalls).toHaveLength(0);
    });

    it("TC-ORC-APP-36 同 key 不同 body → 10010 IDEMPOTENCY_KEY_CONFLICT，且不执行", async () => {
      const { useCase, engine, idempotency } = buildRunUseCase();
      idempotency.record = idempotencyRecord({ request_hash: "另一个摘要" });

      const error = await useCase
        .execute({ orchestration_id: ORC_ID, idempotency_key: IDEMPOTENCY_KEY }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT });
      expect(engine.requests).toHaveLength(0);
    });

    it("TC-ORC-APP-37 幂等窗口已过 → key 可被复用，重新执行", async () => {
      const { useCase, engine, idempotency } = buildRunUseCase();
      idempotency.record = idempotencyRecord({
        expires_at: new Date(Date.now() - 1000).toISOString(),
      });

      await useCase.execute({ orchestration_id: ORC_ID, idempotency_key: IDEMPOTENCY_KEY }, ctx);

      expect(engine.requests).toHaveLength(1);
    });

    it("TC-ORC-APP-38 幂等记录没有响应数据 → 10010（不能回放出一个空 id）", async () => {
      const { useCase, engine, idempotency } = buildRunUseCase();
      idempotency.record = idempotencyRecord({ response_data: null });

      const error = await useCase
        .execute({ orchestration_id: ORC_ID, idempotency_key: IDEMPOTENCY_KEY }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT });
      expect(engine.requests).toHaveLength(0);
    });

    it("TC-ORC-APP-39 幂等记录的响应数据缺字段 → 10010", async () => {
      const { useCase, engine, idempotency } = buildRunUseCase();
      idempotency.record = idempotencyRecord({ response_data: { workflow_id: "w" } });

      const error = await useCase
        .execute({ orchestration_id: ORC_ID, idempotency_key: IDEMPOTENCY_KEY }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT });
      expect(engine.requests).toHaveLength(0);
    });

    it("TC-ORC-APP-40 幂等键超长（> 128）→ 10001 INVALID_PARAM", async () => {
      const { useCase, engine } = buildRunUseCase();
      const longKey = "k".repeat(129);

      const error = await useCase
        .execute({ orchestration_id: ORC_ID, idempotency_key: longKey }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.INVALID_PARAM });
      expect(engine.requests).toHaveLength(0);
    });

    it("TC-ORC-APP-41 带幂等键 → 落一条幂等记录（状态码 202 + 三个 id）", async () => {
      const { useCase, idempotency } = buildRunUseCase();

      const result = await useCase.execute(
        { orchestration_id: ORC_ID, idempotency_key: IDEMPOTENCY_KEY },
        ctx,
      );

      expect(idempotency.saves).toHaveLength(1);
      expect(idempotency.saves[0]).toMatchObject({
        idempotency_key: IDEMPOTENCY_KEY,
        response_status: 202,
        response_data: {
          workflow_id: result.workflow_id,
          run_id: result.run_id,
          execution_id: result.execution_id,
        },
      });
    });

    it("TC-ORC-APP-42 不带幂等键 → 不写幂等记录", async () => {
      const { useCase, idempotency } = buildRunUseCase();

      await useCase.execute({ orchestration_id: ORC_ID }, ctx);

      expect(idempotency.saves).toHaveLength(0);
    });

    it("TC-ORC-APP-43 空串幂等键 → 视为没带，不写幂等记录", async () => {
      const { useCase, idempotency } = buildRunUseCase();

      await useCase.execute({ orchestration_id: ORC_ID, idempotency_key: "" }, ctx);

      expect(idempotency.saves).toHaveLength(0);
    });
  });

  describe("提交执行：副作用与响应", () => {
    it("TC-ORC-APP-44 成功 → 返回 workflow_id / run_id / execution_id 三个字段", async () => {
      const { useCase } = buildRunUseCase();

      const result = await useCase.execute({ orchestration_id: ORC_ID }, ctx);

      expect(Object.keys(result).sort()).toEqual(["execution_id", "run_id", "workflow_id"]);
      expect(result.execution_id).toMatch(/^exec_[0-9A-HJKMNP-TV-Z]{26}$/);
    });

    it("TC-ORC-APP-45 workflow_id 含 execution_id → 同一编排的多次执行互不排队", async () => {
      const { useCase, engine } = buildRunUseCase();

      const first = await useCase.execute({ orchestration_id: ORC_ID }, ctx);
      const second = await useCase.execute({ orchestration_id: ORC_ID }, ctx);

      expect(engine.requests[0]?.workflow_id).toBe(`demo__1.0.0__${first.execution_id}`);
      expect(engine.requests[1]?.workflow_id).toBe(`demo__1.0.0__${second.execution_id}`);
      expect(first.execution_id).not.toBe(second.execution_id);
    });

    it("TC-ORC-APP-46 workflow_type 由 DSL 的 schema_version 派生（ADR-0017 决策 2）", async () => {
      const { useCase, engine } = buildRunUseCase();

      await useCase.execute({ orchestration_id: ORC_ID }, ctx);

      expect(engine.requests[0]?.workflow_type).toBe("agentvisor_orchestration__v1_0");
    });

    it("TC-ORC-APP-47 落镜像行 + 回写编排行的 Temporal 关联", async () => {
      const { useCase, store } = buildRunUseCase();

      const result = await useCase.execute({ orchestration_id: ORC_ID, inputs: { a: 1 } }, ctx);

      expect(store.insertExecutionCalls).toHaveLength(1);
      expect(store.insertExecutionCalls[0]).toMatchObject({
        id: result.execution_id,
        orchestration_id: ORC_ID,
        temporal_run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        trace_id: ctx.trace_id,
        inputs: { a: 1 },
      });
      expect(store.bindCalls).toHaveLength(1);
      expect(store.bindCalls[0]?.binding).toEqual({
        workflow_id: result.workflow_id,
        run_id: result.run_id,
        execution_id: result.execution_id,
      });
    });

    it("TC-ORC-APP-48 写审计 orchestration.run，并带上执行标识", async () => {
      const { useCase, audit } = buildRunUseCase();

      const result = await useCase.execute({ orchestration_id: ORC_ID }, ctx);

      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event).toMatchObject({
        action: "orchestration.run",
        resource_type: "orchestration",
        resource_id: ORC_ID,
      });
      expect(audit.events[0]?.event.detail).toMatchObject({
        execution_id: result.execution_id,
        temporal_run_id: result.run_id,
      });
    });

    it("TC-ORC-APP-49 引擎不可用 → 50008 冒泡，且**不落镜像行**", async () => {
      const { useCase, engine, store } = buildRunUseCase();
      engine.error = temporalUnavailable("start_workflow");

      const error = await useCase
        .execute({ orchestration_id: ORC_ID }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.TEMPORAL_UNAVAILABLE,
        details: { operation: "start_workflow" },
      });
      expect(store.insertExecutionCalls).toHaveLength(0);
      expect(store.bindCalls).toHaveLength(0);
    });

    it("TC-ORC-APP-50 幂等窗口缺省是 24 小时（AI-10）", async () => {
      const { useCase, idempotency } = buildRunUseCase();
      const before = Date.now();

      await useCase.execute({ orchestration_id: ORC_ID, idempotency_key: IDEMPOTENCY_KEY }, ctx);

      const expiresAt = Date.parse(idempotency.saves[0]?.expires_at ?? "");
      expect(expiresAt).toBeGreaterThan(before + 86_000_000);
      expect(expiresAt).toBeLessThanOrEqual(before + 87_000_000);
    });

    it("TC-ORC-APP-51 构造时给了 TTL → 用那个窗口而不是 24 小时", async () => {
      const { useCase, idempotency } = buildRunUseCase({ ttlSeconds: 60 });
      const before = Date.now();

      await useCase.execute({ orchestration_id: ORC_ID, idempotency_key: IDEMPOTENCY_KEY }, ctx);

      const expiresAt = Date.parse(idempotency.saves[0]?.expires_at ?? "");
      expect(expiresAt).toBeGreaterThan(before + 59_000);
      expect(expiresAt).toBeLessThanOrEqual(before + 61_000);
    });
  });

  describe("执行记录列表", () => {
    it("TC-ORC-APP-52 编排不存在 → 10004 NOT_FOUND", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = null;
      const useCase = new ListOrchestrationExecutionsUseCase(store);

      const error = await useCase
        .execute({ orchestration_id: ORC_ID, page: 1, page_size: 20 }, ctx)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    });

    it("TC-ORC-APP-53 返回执行记录与分页形状（has_next 按总数算）", async () => {
      const store = new FakeOrchestrationStore();
      store.entry = orchestrationEntry();
      store.executions = { items: [executionEntry()], total: 21 };
      const useCase = new ListOrchestrationExecutionsUseCase(store);

      const result = await useCase.execute(
        { orchestration_id: ORC_ID, page: 1, page_size: 20 },
        ctx,
      );

      expect(result).toMatchObject({ page: 1, page_size: 20, total: 21, has_next: true });
      expect(result.items[0]).toMatchObject({
        id: EXECUTION_ID,
        orchestration_id: ORC_ID,
        status: "running",
      });
      expect(store.listExecutionCalls).toEqual([{ id: ORC_ID, page: 1, page_size: 20 }]);
    });
  });
});
