/**
 * 编排校验的审计留痕（OI-08 → C-146 裁决落地）。
 *
 * 覆盖的契约：
 *   - A-13（`docs/platform/audit-events.md` §5）：编排校验记为
 *     `orchestration.validate`，且 **`detail` 不记录输入内容**；
 *   - A-01：校验**通过与否都记**——两种结果都是"校验发生过"；
 *   - §6：`orchestration.*` 的 detail 键集合；本动作的 detail 是**空对象**，
 *     因为输入内容不得进审计（`orchestration.validate` 是 §5 里唯一
 *     「记录 detail = 否」的动作）。
 *
 * 用例编号：TC-AUDIT-ORC-1 ~ TC-AUDIT-ORC-5。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { ValidateOrchestrationUseCase } from "../../src/application/orchestration/orchestration-run.usecase";
import { FakeAuditSink, requestContext } from "../support/fakes";
import {
  FakeCapabilitySource,
  FakeOrchestrationStore,
  orchestrationEntry,
} from "../support/group-d-fakes";
import { ORC_ID } from "../support/run-usecase-fixtures";

const CTX = requestContext();

describe("编排校验的审计", () => {
  it("TC-AUDIT-ORC-1 校验通过 → 写 orchestration.validate，detail 是空对象", async () => {
    const store = new FakeOrchestrationStore();
    store.entry = orchestrationEntry();
    const audit = new FakeAuditSink();
    const useCase = new ValidateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

    const result = await useCase.execute({ orchestration_id: ORC_ID }, CTX);

    expect(result.valid).toBe(true);
    expect(audit.events).toHaveLength(1);
    expect(audit.events[0]?.event).toMatchObject({
      action: "orchestration.validate",
      resource_type: "orchestration",
      resource_id: ORC_ID,
      detail: {},
    });
  });

  it("TC-AUDIT-ORC-2 detail 里**一个键都没有**（A-13：不记录输入内容）", async () => {
    const store = new FakeOrchestrationStore();
    store.entry = orchestrationEntry();
    const audit = new FakeAuditSink();
    const useCase = new ValidateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

    await useCase.execute({ orchestration_id: ORC_ID, draft: { nodes: [], edges: [] } }, CTX);

    expect(Object.keys(audit.events[0]?.event.detail ?? {})).toHaveLength(0);
  });

  it("TC-AUDIT-ORC-3 校验**不通过**也记（两种结果都是「校验发生过」）", async () => {
    const store = new FakeOrchestrationStore();
    store.entry = orchestrationEntry();
    const audit = new FakeAuditSink();
    const useCase = new ValidateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

    const result = await useCase.execute(
      {
        orchestration_id: ORC_ID,
        draft: {
          nodes: [{ id: "start", type: "agent", agent: { agent_name: "demo" } }],
          edges: [],
        },
      },
      CTX,
    );

    expect(result.valid).toBe(false);
    expect(audit.events).toHaveLength(1);
    expect(audit.events[0]?.event.action).toBe("orchestration.validate");
  });

  it("TC-AUDIT-ORC-4 编排不存在 → 10004，且**不写**审计（没校验过就没痕迹）", async () => {
    const store = new FakeOrchestrationStore();
    store.entry = null;
    const audit = new FakeAuditSink();
    const useCase = new ValidateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

    const error = await useCase
      .execute({ orchestration_id: ORC_ID }, CTX)
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    expect(audit.events).toHaveLength(0);
  });

  it("TC-AUDIT-ORC-5 审计写失败 → 校验请求失败（A-03 的同构要求：留痕失败就不能算通过）", async () => {
    const store = new FakeOrchestrationStore();
    store.entry = orchestrationEntry();
    const audit = new FakeAuditSink();
    // 让假 sink 在写的时候抛错，模拟审计落库失败。
    jest.spyOn(audit, "record").mockRejectedValue(new Error("审计写入失败"));
    const useCase = new ValidateOrchestrationUseCase(store, new FakeCapabilitySource(), audit);

    await expect(useCase.execute({ orchestration_id: ORC_ID }, CTX)).rejects.toThrow(
      "审计写入失败",
    );
  });
});
