/**
 * 智能体目录（`agents` 表）的领域规则测试。
 *
 * 被测对象：`apps/api/src/domain/catalog/agent-catalog.ts` 的**纯函数**——
 * 请求体校验（`AgentUpdate` 的 `additionalProperties: false` 与长度上限）
 * 与目录对象的状态迁移判定。
 *
 * 用例编号：TC-AGENT-DOM-1 ~ TC-AGENT-DOM-12。
 *
 * ## 为什么这些判定必须在领域层
 *
 * `agents` 是**租户级目录对象**（C-06），它的生命周期（`active` / `archived` / `deleted`）
 * 与**部署期望态**是两台状态机。把"软删除是终态""归档可回滚"这类判定写进 SQL 的
 * `WHERE` 子句，就只能靠"跑一次才知道对不对"；写成纯函数就可以逐条穷举。
 */

import {
  decideAgentDelete,
  decideAgentUpdate,
  readCatalogStatus,
  validateAgentUpdate,
  type AgentCatalogValues,
} from "../../src/domain/catalog/agent-catalog";

/** 当前目录对象的一个快照。 */
function current(overrides: Partial<AgentCatalogValues> = {}): AgentCatalogValues {
  return {
    display_name: "审查助手",
    description: "用于测试的样例智能体。",
    tags: ["review"],
    owner_team: "质量组",
    status: "active",
    ...overrides,
  };
}

describe("智能体目录领域规则", () => {
  describe("TC-AGENT-DOM-1 未知字段", () => {
    it("含未知字段 → 校验失败并指出具体字段名", () => {
      const result = validateAgentUpdate({ display_name: "x", nickname: "y" });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("nickname");
      expect(result.reason).toContain("nickname");
    });

    it("请求体不是 JSON 对象 → 校验失败，field = body", () => {
      const result = validateAgentUpdate(["not", "an", "object"]);

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("body");
    });

    it("只有已知字段 → 校验通过", () => {
      const result = validateAgentUpdate({
        display_name: "x",
        description: "y",
        tags: ["a"],
        owner_team: "b",
        status: "archived",
      });

      expect(result.ok).toBe(true);
    });
  });

  describe("TC-AGENT-DOM-2 字段长度上限", () => {
    it("display_name 超过 128 字符 → 失败", () => {
      const result = validateAgentUpdate({ display_name: "a".repeat(129) });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("display_name");
    });

    it("display_name 恰好 128 字符 → 通过", () => {
      expect(validateAgentUpdate({ display_name: "a".repeat(128) }).ok).toBe(true);
    });

    it("description 超过 1024 字符 → 失败，指向 description", () => {
      const result = validateAgentUpdate({ description: "a".repeat(1025) });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("description");
    });

    it("owner_team 超过 64 字符 → 失败，指向 owner_team", () => {
      const result = validateAgentUpdate({ owner_team: "a".repeat(65) });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("owner_team");
    });

    it("tags 超过 20 条 → 失败，指向 tags", () => {
      const result = validateAgentUpdate({ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("tags");
    });

    it("tags 恰好 20 条 → 通过", () => {
      expect(validateAgentUpdate({ tags: Array.from({ length: 20 }, (_, i) => `t${i}`) }).ok).toBe(
        true,
      );
    });

    it("单个 tag 超过 32 字符 → 失败，指向 tags", () => {
      const result = validateAgentUpdate({ tags: ["a".repeat(33)] });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("tags");
    });

    it("tags 不是字符串数组 → 失败", () => {
      const result = validateAgentUpdate({ tags: [1, 2] });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("tags");
    });
  });

  describe("TC-AGENT-DOM-3 status 取值闭集", () => {
    it("status = deleted → 失败（deleted 是终态，只能由删除端点进入）", () => {
      const result = validateAgentUpdate({ status: "deleted" });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("status");
    });

    it("status = active / archived → 通过", () => {
      expect(validateAgentUpdate({ status: "active" }).ok).toBe(true);
      expect(validateAgentUpdate({ status: "archived" }).ok).toBe(true);
    });
  });

  describe("TC-AGENT-DOM-4 归档与取消归档", () => {
    it("active → archived 允许，changed_fields 含 status", () => {
      const decision = decideAgentUpdate(current(), { status: "archived" });

      expect(decision.kind).toBe("apply");
      if (decision.kind !== "apply") {
        throw new Error("期望 apply");
      }
      expect(decision.changed_fields).toContain("status");
      expect(decision.next.status).toBe("archived");
    });

    it("archived → active 允许（回滚）", () => {
      const decision = decideAgentUpdate(current({ status: "archived" }), { status: "active" });

      expect(decision.kind).toBe("apply");
      if (decision.kind !== "apply") {
        throw new Error("期望 apply");
      }
      expect(decision.next.status).toBe("active");
    });
  });

  describe("TC-AGENT-DOM-5 已删除对象不可修改", () => {
    it("当前状态 deleted → 判定为 invalid", () => {
      const decision = decideAgentUpdate(current({ status: "deleted" }), {
        display_name: "新名字",
      });

      expect(decision.kind).toBe("invalid");
    });
  });

  describe("TC-AGENT-DOM-6 无实际变化", () => {
    it("补丁与当前值完全相同 → noop 且 changed_fields 为空", () => {
      const decision = decideAgentUpdate(current(), { display_name: "审查助手" });

      expect(decision.kind).toBe("noop");
      if (decision.kind !== "noop") {
        throw new Error("期望 noop");
      }
      expect(decision.changed_fields).toEqual([]);
    });

    it("部分字段相同、部分不同 → 只列实际改动的字段", () => {
      const decision = decideAgentUpdate(current(), {
        display_name: "审查助手",
        owner_team: "平台组",
      });

      expect(decision.kind).toBe("apply");
      if (decision.kind !== "apply") {
        throw new Error("期望 apply");
      }
      expect(decision.changed_fields).toEqual(["owner_team"]);
    });
  });

  describe("TC-AGENT-DOM-7 / DOM-8 删除判定", () => {
    it("当前状态 deleted → noop（幂等，不产生第二次副作用）", () => {
      expect(decideAgentDelete(current({ status: "deleted" })).kind).toBe("noop");
    });

    it("当前状态 active → delete", () => {
      expect(decideAgentDelete(current()).kind).toBe("delete");
    });

    it("当前状态 archived → delete", () => {
      expect(decideAgentDelete(current({ status: "archived" })).kind).toBe("delete");
    });
  });

  describe("TC-AGENT-DOM-9 字段类型非法", () => {
    it("display_name 不是字符串 → 失败，field = display_name", () => {
      const result = validateAgentUpdate({ display_name: 42 });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("display_name");
      expect(result.reason).toContain("字符串");
    });

    it("description 不是字符串 → 失败，field = description", () => {
      const result = validateAgentUpdate({ description: { text: "x" } });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("description");
    });

    it("owner_team 不是字符串 → 失败，field = owner_team", () => {
      const result = validateAgentUpdate({ owner_team: ["平台组"] });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("owner_team");
    });

    it("tags 不是数组 → 失败，field = tags", () => {
      const result = validateAgentUpdate({ tags: "review" });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("tags");
    });

    it("tags 的元素不是字符串 → 失败，field = tags", () => {
      const result = validateAgentUpdate({ tags: ["review", 7] });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("期望校验失败");
      }
      expect(result.field).toBe("tags");
      expect(result.reason).toContain("每一项");
    });
  });

  describe("TC-AGENT-DOM-10 标签数组的比较是顺序敏感的", () => {
    it("长度不同 → 判定为改动", () => {
      const decision = decideAgentUpdate(current(), { tags: ["review", "audit"] });

      expect(decision.kind).toBe("apply");
      if (decision.kind !== "apply") {
        throw new Error("期望 apply");
      }
      expect(decision.changed_fields).toEqual(["tags"]);
    });

    it("长度相同但内容不同 → 判定为改动", () => {
      const decision = decideAgentUpdate(current(), { tags: ["audit"] });

      expect(decision.kind).toBe("apply");
      if (decision.kind !== "apply") {
        throw new Error("期望 apply");
      }
      expect(decision.changed_fields).toEqual(["tags"]);
    });
  });

  describe("TC-AGENT-DOM-11 改动后的取值快照", () => {
    it("改 display_name → next 带上新值，且不污染入参", () => {
      const before = current();
      const decision = decideAgentUpdate(before, { display_name: "新名字" });

      expect(decision.kind).toBe("apply");
      if (decision.kind !== "apply") {
        throw new Error("期望 apply");
      }
      expect(decision.next.display_name).toBe("新名字");
      // `before` 是调用方的对象——就地改它会污染审计里的 before 快照。
      expect(before.display_name).toBe("审查助手");
    });

    it("改 description → next 带上新值，且不污染入参", () => {
      const before = current();
      const decision = decideAgentUpdate(before, { description: "新的描述" });

      expect(decision.kind).toBe("apply");
      if (decision.kind !== "apply") {
        throw new Error("期望 apply");
      }
      expect(decision.next.description).toBe("新的描述");
      expect(before.description).toBe("用于测试的样例智能体。");
    });
  });

  describe("TC-AGENT-DOM-12 仓储行到领域形状的适配", () => {
    it("status 是闭集内的取值 → 原样读出", () => {
      expect(readCatalogStatus({ status: "active" })).toBe("active");
      expect(readCatalogStatus({ status: "archived" })).toBe("archived");
      expect(readCatalogStatus({ status: "deleted" })).toBe("deleted");
    });

    it("status 不在闭集内 → undefined（不是猜一个值）", () => {
      expect(readCatalogStatus({ status: "unknown" })).toBeUndefined();
      expect(readCatalogStatus({ status: null })).toBeUndefined();
      expect(readCatalogStatus({})).toBeUndefined();
    });

    it("传入的不是对象 → undefined（不得抛错）", () => {
      expect(readCatalogStatus(null)).toBeUndefined();
      expect(readCatalogStatus("active")).toBeUndefined();
      expect(readCatalogStatus(["active"])).toBeUndefined();
    });
  });
});
