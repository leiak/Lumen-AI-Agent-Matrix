/**
 * 部署期望态状态机（领域内核）测试。
 *
 * 覆盖的契约：
 *   - `docs/domain/state-machines.md` §2：期望态状态机与迁移表；
 *   - I-1：`deleted` 是终态，不可回退；
 *   - I-2：只有 `enabled` 参与路由；
 *   - `docs/contracts/error-codes.yaml` `20012 DEPLOYMENT_STATE_INVALID` 的
 *     `details`：必含 `current_state` / `attempted_action`，可选 `allowed_actions`。
 *
 * 用例编号：TC-DEP-STATE-DOM-1 ~ TC-DEP-STATE-DOM-4。
 */

import {
  DEPLOYMENT_TRANSITIONS,
  canDisable,
  canEnable,
  isDeploymentStatus,
  resolveDeploymentTransition,
  runtimeStatusAfterTransition,
} from "../../src/domain/lifecycle/deployment-state-machine";

describe("部署期望态状态机", () => {
  describe("TC-DEP-STATE-DOM-1 迁移表与 state-machines §2 一致", () => {
    it("各状态的允许迁入状态与文档迁移表逐条相等", () => {
      expect(DEPLOYMENT_TRANSITIONS).toEqual({
        draft: ["registering", "enabled", "deleted"],
        registering: ["enabled", "draft", "deleted"],
        enabled: ["disabled", "deprecated", "deleted"],
        disabled: ["enabled", "deleted"],
        deprecated: ["deleted", "enabled"],
        deleted: [],
      });
    });

    it("`deleted` 是终态（I-1）", () => {
      expect(DEPLOYMENT_TRANSITIONS.deleted).toEqual([]);
    });

    it("`deprecated` 不参与路由（I-2）：它迁不到 `enabled` 之外的路由态", () => {
      // `deprecated` 自身不接流量，但允许回滚到 `enabled`。
      expect(DEPLOYMENT_TRANSITIONS.deprecated).toContain("enabled");
      expect(DEPLOYMENT_TRANSITIONS.enabled).toContain("deprecated");
    });
  });

  describe("TC-DEP-STATE-DOM-2 enable 动作", () => {
    it.each(["draft", "registering", "disabled", "deprecated"] as const)(
      "从 %s 启用是合法迁移（目标态 enabled）",
      (status) => {
        const transition = resolveDeploymentTransition(status, "enable");

        expect(transition.allowed).toBe(true);
        expect(transition.target_status).toBe("enabled");
        expect(transition.idempotent).toBe(false);
      },
    );

    it("已是 enabled 时是幂等命中（状态不变）", () => {
      const transition = resolveDeploymentTransition("enabled", "enable");

      expect(transition.allowed).toBe(true);
      expect(transition.idempotent).toBe(true);
      expect(transition.target_status).toBe("enabled");
    });

    it("从 deleted（终态）启用是非法迁移", () => {
      const transition = resolveDeploymentTransition("deleted", "enable");

      expect(transition.allowed).toBe(false);
      expect(transition.idempotent).toBe(false);
      expect(transition.allowed_actions).toEqual([]);
    });

    it("canEnable 与迁移表结论一致", () => {
      expect(canEnable("draft")).toBe(true);
      expect(canEnable("registering")).toBe(true);
      expect(canEnable("disabled")).toBe(true);
      expect(canEnable("deprecated")).toBe(true);
      expect(canEnable("enabled")).toBe(true);
      expect(canEnable("deleted")).toBe(false);
    });
  });

  describe("TC-DEP-STATE-DOM-3 disable 动作", () => {
    it("从 enabled 禁用是合法迁移（目标态 disabled）", () => {
      const transition = resolveDeploymentTransition("enabled", "disable");

      expect(transition.allowed).toBe(true);
      expect(transition.target_status).toBe("disabled");
      expect(transition.idempotent).toBe(false);
    });

    it("已是 disabled 时是幂等命中（状态不变）", () => {
      const transition = resolveDeploymentTransition("disabled", "disable");

      expect(transition.allowed).toBe(true);
      expect(transition.idempotent).toBe(true);
    });

    it.each(["draft", "registering", "deprecated", "deleted"] as const)(
      "从 %s 禁用是非法迁移",
      (status) => {
        const transition = resolveDeploymentTransition(status, "disable");

        expect(transition.allowed).toBe(false);
        expect(transition.idempotent).toBe(false);
      },
    );

    it("canDisable 只在 enabled / disabled 上为真", () => {
      expect(canDisable("enabled")).toBe(true);
      expect(canDisable("disabled")).toBe(true);
      expect(canDisable("draft")).toBe(false);
      expect(canDisable("registering")).toBe(false);
      expect(canDisable("deprecated")).toBe(false);
      expect(canDisable("deleted")).toBe(false);
    });
  });

  describe("TC-DEP-STATE-DOM-4 非法迁移的诊断信息（20012 的 details）", () => {
    it("allowed_actions 列出当前态下可用的端点动作", () => {
      expect(resolveDeploymentTransition("enabled", "enable").allowed_actions).toEqual(["disable"]);
      expect(resolveDeploymentTransition("draft", "disable").allowed_actions).toEqual(["enable"]);
      expect(resolveDeploymentTransition("disabled", "disable").allowed_actions).toEqual([
        "enable",
      ]);
      expect(resolveDeploymentTransition("deprecated", "disable").allowed_actions).toEqual([
        "enable",
      ]);
    });

    it("current_status 原样回显持久化的值", () => {
      const transition = resolveDeploymentTransition("draft", "disable");

      expect(transition.current_status).toBe("draft");
      expect(transition.attempted_action).toBe("disable");
      expect(transition.target_status).toBe("disabled");
    });

    it("非法迁移时目标态仍给出意图（便于调用方自行判断）", () => {
      expect(resolveDeploymentTransition("deleted", "enable").target_status).toBe("enabled");
      expect(resolveDeploymentTransition("deleted", "disable").target_status).toBe("disabled");
    });
  });

  describe("派生态 runtime_status 的取值（state-machines §5）", () => {
    it("期望态 disabled / deleted → runtime_status = disabled（期望态优先）", () => {
      expect(runtimeStatusAfterTransition("disabled")).toBe("disabled");
      expect(runtimeStatusAfterTransition("deleted")).toBe("disabled");
    });

    it("期望态 draft / registering → runtime_status = unknown", () => {
      expect(runtimeStatusAfterTransition("draft")).toBe("unknown");
      expect(runtimeStatusAfterTransition("registering")).toBe("unknown");
    });

    it("期望态回到 enabled / deprecated → unknown（观测证据尚未重新评估，I-8）", () => {
      expect(runtimeStatusAfterTransition("enabled")).toBe("unknown");
      expect(runtimeStatusAfterTransition("deprecated")).toBe("unknown");
    });
  });

  describe("状态取值守卫", () => {
    it("isDeploymentStatus 识别六个期望态取值", () => {
      expect(isDeploymentStatus("draft")).toBe(true);
      expect(isDeploymentStatus("registering")).toBe(true);
      expect(isDeploymentStatus("enabled")).toBe(true);
      expect(isDeploymentStatus("disabled")).toBe(true);
      expect(isDeploymentStatus("deprecated")).toBe(true);
      expect(isDeploymentStatus("deleted")).toBe(true);
    });

    it("观测态取值不是期望态（期望态不得含 online/offline/degraded/healthy，I-4）", () => {
      expect(isDeploymentStatus("online")).toBe(false);
      expect(isDeploymentStatus("offline")).toBe(false);
      expect(isDeploymentStatus("degraded")).toBe(false);
      expect(isDeploymentStatus("healthy")).toBe(false);
      expect(isDeploymentStatus(undefined)).toBe(false);
    });

    it("未知取值不会让状态机崩溃（视为不可迁移）", () => {
      const transition = resolveDeploymentTransition("bogus", "enable");

      expect(transition.allowed).toBe(false);
      expect(transition.current_status).toBe("bogus");
      expect(transition.allowed_actions).toEqual([]);
    });
  });
});
