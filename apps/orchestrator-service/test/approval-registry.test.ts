/**
 * 审批**登记簿**的单元测试。
 *
 * 这里测的是契约 §2.4 里那条最容易被忽略的语义：**审批是异步的**——
 * 人点"同意"的那一刻，编排可能还没走到审批节点。
 * 那份批准不能丢。
 *
 * `wait(nodeId, undefined)` 不带超时——带超时的路径要用引擎的定时器，
 * 只能在工作流上下文里跑（见 `workflow-support.ts` 的 `withTimeout`）。
 */

import { ApprovalRegistry } from "../src/workflow/approval-registry";

describe("审批登记簿", () => {
  it("TC-ORC-APPROVAL-4：节点已经在等时，信号立刻唤醒它", async () => {
    const registry = new ApprovalRegistry();
    const waiting = registry.wait("node-1", undefined);
    registry.deliver({ node_id: "node-1", approved: true });
    await expect(waiting).resolves.toBe(true);
  });

  it("TC-ORC-APPROVAL-5：信号先到、节点后到时，批准不丢（暂存后被取走）", async () => {
    const registry = new ApprovalRegistry();
    registry.deliver({ node_id: "node-1", approved: true });
    await expect(registry.wait("node-1", undefined)).resolves.toBe(true);
  });

  it("TC-ORC-APPROVAL-6：先到的拒绝同样被记住（拒绝不是失败，但要能被下游 condition 看到）", async () => {
    const registry = new ApprovalRegistry();
    registry.deliver({ node_id: "node-1", approved: false });
    await expect(registry.wait("node-1", undefined)).resolves.toBe(false);
  });

  it("TC-ORC-APPROVAL-7：暂存的结论只被取走一次", async () => {
    const registry = new ApprovalRegistry();
    registry.deliver({ node_id: "node-1", approved: true });
    await expect(registry.wait("node-1", undefined)).resolves.toBe(true);
    // 第二次等待没有暂存的结论了——它会一直挂着（这里不等它，用竞态断言）。
    const pending = registry.wait("node-1", undefined);
    const settled = await Promise.race([pending.then(() => "settled"), Promise.resolve("pending")]);
    expect(settled).toBe("pending");
  });

  it("TC-ORC-APPROVAL-8：不同节点的结论互不串台", async () => {
    const registry = new ApprovalRegistry();
    registry.deliver({ node_id: "node-1", approved: true });
    const waiting = registry.wait("node-2", undefined);
    registry.deliver({ node_id: "node-2", approved: false });
    await expect(waiting).resolves.toBe(false);
    await expect(registry.wait("node-1", undefined)).resolves.toBe(true);
  });
});
