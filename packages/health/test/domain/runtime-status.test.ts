/**
 * 派生态 `runtime_status` 的派生与多实例聚合（领域内核纯函数）。
 *
 * 覆盖的契约：
 *   - `docs/domain/state-machines.md` §5（派生态 `runtime_status` 的合成表）；
 *   - `docs/contracts/health-heartbeat.md` §8.1（观测态 → `runtime_status` 映射）、
 *     §8.2（多实例聚合：最差值优先 worst-wins）；
 *   - `docs/conflict-ledger.md` 的 **C-91**（合成表的唯一真源在状态机 §5）、
 *     **C-92**（期望态冻结）。
 *
 * 用例编号：TC-HEALTH-RT-1 ~ TC-HEALTH-RT-5（`TC-HEALTH-RT-6` 保留未分配，不复用）。
 */

import {
  RUNTIME_STATUSES,
  aggregateInstanceHealth,
  deriveRuntimeStatus,
} from "../../src/domain/runtime-status";
import type { DeploymentStatus } from "../../src/domain/deployment-status";
import type { HealthStatus } from "../../src/domain/health-evaluator";

describe("派生态 runtime_status", () => {
  describe("TC-HEALTH-RT-1 期望态优先", () => {
    it("期望态 disabled / deleted → disabled（不论观测态如何）", () => {
      const observed: HealthStatus[] = [
        "healthy",
        "degraded",
        "unhealthy",
        "unreachable",
        "unknown",
      ];

      for (const expected of ["disabled", "deleted"] as DeploymentStatus[]) {
        for (const status of observed) {
          expect(deriveRuntimeStatus(expected, status)).toBe("disabled");
        }
      }
    });

    it("期望态 draft / registering → unknown（不论观测态如何）", () => {
      const observed: HealthStatus[] = [
        "healthy",
        "degraded",
        "unhealthy",
        "unreachable",
        "unknown",
      ];

      for (const expected of ["draft", "registering"] as DeploymentStatus[]) {
        for (const status of observed) {
          expect(deriveRuntimeStatus(expected, status)).toBe("unknown");
        }
      }
    });
  });

  describe("TC-HEALTH-RT-2 观测态映射", () => {
    it("enabled / deprecated → 观测态直译", () => {
      expect(deriveRuntimeStatus("enabled", "healthy")).toBe("online");
      expect(deriveRuntimeStatus("enabled", "degraded")).toBe("degraded");
      expect(deriveRuntimeStatus("enabled", "unhealthy")).toBe("offline");
      expect(deriveRuntimeStatus("enabled", "unreachable")).toBe("offline");
      expect(deriveRuntimeStatus("enabled", "unknown")).toBe("unknown");
    });

    it("deprecated 期望态参与该映射（仍可调用，带告警响应头）", () => {
      expect(deriveRuntimeStatus("deprecated", "healthy")).toBe("online");
      expect(deriveRuntimeStatus("deprecated", "degraded")).toBe("degraded");
      expect(deriveRuntimeStatus("deprecated", "unreachable")).toBe("offline");
      expect(deriveRuntimeStatus("deprecated", "unknown")).toBe("unknown");
    });
  });

  describe("TC-HEALTH-RT-3 取值闭集", () => {
    it("派生态只落在五个取值内", () => {
      expect(RUNTIME_STATUSES).toEqual(["online", "degraded", "offline", "disabled", "unknown"]);
    });
  });

  describe("TC-HEALTH-RT-4 多实例聚合（最差值优先）", () => {
    it("全部 healthy → healthy", () => {
      expect(aggregateInstanceHealth(["healthy", "healthy"])).toBe("healthy");
    });

    it("出现 degraded → degraded", () => {
      expect(aggregateInstanceHealth(["healthy", "degraded"])).toBe("degraded");
    });

    it("出现 unknown（且无更差）→ unknown", () => {
      expect(aggregateInstanceHealth(["healthy", "unknown"])).toBe("unknown");
    });

    it("出现 unreachable → unreachable（offline 层）", () => {
      expect(aggregateInstanceHealth(["healthy", "unreachable"])).toBe("unreachable");
      expect(aggregateInstanceHealth(["degraded", "unreachable"])).toBe("unreachable");
    });

    it("出现 unhealthy → unhealthy（offline 层）", () => {
      expect(aggregateInstanceHealth(["healthy", "unhealthy"])).toBe("unhealthy");
      expect(aggregateInstanceHealth(["degraded", "unhealthy"])).toBe("unhealthy");
    });

    it("unhealthy 与 unreachable 同级，优先 unreachable（进程不可达更硬）", () => {
      expect(aggregateInstanceHealth(["unhealthy", "unreachable"])).toBe("unreachable");
      expect(aggregateInstanceHealth(["unreachable", "unhealthy"])).toBe("unreachable");
    });

    it("没有实例 → unknown（不是 healthy）", () => {
      expect(aggregateInstanceHealth([])).toBe("unknown");
    });

    it("聚合与输入顺序无关", () => {
      expect(aggregateInstanceHealth(["healthy", "degraded", "unhealthy"])).toBe(
        aggregateInstanceHealth(["unhealthy", "degraded", "healthy"]),
      );
    });
  });

  describe("TC-HEALTH-RT-5 聚合结果可继续派生", () => {
    it("多实例聚合后的观测态可直接喂给派生函数", () => {
      const aggregated = aggregateInstanceHealth(["healthy", "unreachable"]);

      expect(deriveRuntimeStatus("enabled", aggregated)).toBe("offline");
      expect(deriveRuntimeStatus("disabled", aggregated)).toBe("disabled");
    });
  });
});
