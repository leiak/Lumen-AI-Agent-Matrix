/**
 * Health Evaluator（观测态裁决器）领域内核测试。
 *
 * 覆盖的契约：
 *   - `docs/domain/state-machines.md` §3（观测态取值与不变量 I-5 / I-6 / I-7 / I-8 / I-9 / I-22 / I-23）；
 *   - `docs/domain/state-machines.md` §4.3（裁决算法伪代码：规则 -2 / -1 / 0 / 1 / 2 / 3 / 4 / 5）；
 *   - `docs/domain/state-machines.md` §4.4（判定表，18 行）；
 *   - `docs/contracts/health-heartbeat.md` §3.2 / §4 / §5.1 ~ §5.3；
 *   - 冲突裁决台账 **C-88**（规则 0 的条件是"没有心跳"）、
 *     **C-89**（心跳自报优先于探测）、**C-90**（阈值前探测不翻转任何状态）、
 *     **C-92**（期望态 disabled/deleted → 观测态冻结 unknown，规则 -2）。
 *
 * 被测对象是**纯函数**：不碰数据库、不碰时钟源（时间由 `now` 参数注入），
 * 因此可以逐条穷举判定表。
 *
 * 用例编号：TC-HEALTH-DOM-1 ~ TC-HEALTH-DOM-18。
 */

import {
  HEALTH_STATUSES,
  PROBE_FAILURE_THRESHOLD,
  evaluateHealth,
  type ExpectedDeploymentStatus,
  type HealthEvaluationInput,
  type HealthEvidence,
  type ObservedStatus,
} from "../../src/domain/health-evaluator";

/** 固定"现在"，全部用例以它为基准推算年龄，避免用例受墙钟影响。 */
const NOW = new Date("2026-12-16T10:00:00.000Z");

/** 心跳超时窗口（秒）。与 Manifest 的 `offline_timeout_sec` 同量纲。 */
const OFFLINE_TIMEOUT_SEC = 60;

/** 造一条证据。`ageSec` 是相对 `NOW` 的年龄（秒）。 */
function evidence(
  source: HealthEvidence["source"],
  observed_status: ObservedStatus,
  ageSec: number,
  consecutive_fail = 0,
): HealthEvidence {
  const created_at = new Date(NOW.getTime() - ageSec * 1000);
  return {
    source,
    observed_status,
    created_at,
    observed_at: created_at,
    consecutive_fail,
  };
}

/** 造一条心跳证据（`consecutive_fail` 恒为 0）。 */
function heartbeat(status: ObservedStatus, ageSec: number): HealthEvidence {
  return evidence("heartbeat", status, ageSec);
}

/** 造一条探测证据。 */
function probe(consecutive_fail: number, ageSec = 1): HealthEvidence {
  return evidence(
    "probe",
    consecutive_fail > 0 ? "unhealthy" : "healthy",
    ageSec,
    consecutive_fail,
  );
}

/** 造一条状态上报证据。 */
function statusReport(status: ObservedStatus, ageSec: number): HealthEvidence {
  return evidence("status_report", status, ageSec);
}

/** 造一份评测输入，默认是一切正常（心跳新鲜且自报 healthy）的实例。 */
function input(overrides: Partial<HealthEvaluationInput> = {}): HealthEvaluationInput {
  return {
    expected_status: "enabled",
    manually_offlined: false,
    latest_heartbeat: heartbeat("healthy", 5),
    latest_status_report: null,
    latest_probe: null,
    offline_timeout_sec: OFFLINE_TIMEOUT_SEC,
    now: NOW,
    ...overrides,
  };
}

describe("Health Evaluator 裁决器", () => {
  describe("TC-HEALTH-DOM-1 尚无心跳证据 → unknown（规则 0）", () => {
    it("三条证据全无 → unknown", () => {
      expect(
        evaluateHealth(
          input({
            latest_heartbeat: null,
            latest_status_report: null,
            latest_probe: null,
          }),
        ),
      ).toBe("unknown");
    });

    it("只有 status_report、没有心跳 → 仍是 unknown（心跳是存活基线，C-88）", () => {
      expect(
        evaluateHealth(
          input({
            latest_heartbeat: null,
            latest_status_report: statusReport("healthy", 1),
          }),
        ),
      ).toBe("unknown");
    });

    it("只有探测证据、没有心跳 → 仍是 unknown", () => {
      expect(evaluateHealth(input({ latest_heartbeat: null, latest_probe: probe(5) }))).toBe(
        "unknown",
      );
    });
  });

  describe("TC-HEALTH-DOM-2 心跳超时 → unreachable（规则 1，无条件）", () => {
    it("心跳年龄超过超时窗口 → unreachable", () => {
      expect(
        evaluateHealth(input({ latest_heartbeat: heartbeat("healthy", OFFLINE_TIMEOUT_SEC + 1) })),
      ).toBe("unreachable");
    });

    it("探测成功也救不回来（I-5 / I-6）", () => {
      expect(
        evaluateHealth(
          input({
            latest_heartbeat: heartbeat("healthy", OFFLINE_TIMEOUT_SEC + 30),
            latest_probe: probe(0),
          }),
        ),
      ).toBe("unreachable");
    });

    it("心跳年龄恰好等于超时窗口 → 仍算新鲜（边界取闭区间）", () => {
      expect(
        evaluateHealth(input({ latest_heartbeat: heartbeat("healthy", OFFLINE_TIMEOUT_SEC) })),
      ).toBe("healthy");
    });
  });

  describe("TC-HEALTH-DOM-3 期望态已下线 → unknown（I-8 冻结）", () => {
    it.each(["disabled", "deleted"] as const)("期望态 %s 且心跳超时 → unknown", (expected) => {
      expect(
        evaluateHealth(
          input({
            expected_status: expected,
            latest_heartbeat: heartbeat("healthy", OFFLINE_TIMEOUT_SEC + 1),
          }),
        ),
      ).toBe("unknown");
    });

    it("期望态 disabled 且心跳新鲜 → 仍冻结在 unknown（I-8：冻结优先于证据）", () => {
      expect(
        evaluateHealth(
          input({ expected_status: "disabled", latest_heartbeat: heartbeat("healthy", 5) }),
        ),
      ).toBe("unknown");
    });

    it("期望态 deleted 且心跳自报 degraded → 仍冻结在 unknown", () => {
      expect(
        evaluateHealth(
          input({ expected_status: "deleted", latest_heartbeat: heartbeat("degraded", 5) }),
        ),
      ).toBe("unknown");
    });

    it("期望态 disabled 且状态上报更新 → 仍冻结在 unknown", () => {
      expect(
        evaluateHealth(
          input({
            expected_status: "disabled",
            latest_heartbeat: heartbeat("healthy", 10),
            latest_status_report: statusReport("healthy", 5),
          }),
        ),
      ).toBe("unknown");
    });
  });

  describe("TC-HEALTH-DOM-4 状态上报更新 → 取上报状态（规则 2）", () => {
    it("status_report 不比心跳旧 → 取上报状态", () => {
      expect(
        evaluateHealth(
          input({
            latest_heartbeat: heartbeat("healthy", 10),
            latest_status_report: statusReport("degraded", 5),
          }),
        ),
      ).toBe("degraded");
    });

    it("status_report 与心跳同时刻 → 仍然取上报状态（>= 判据）", () => {
      expect(
        evaluateHealth(
          input({
            latest_heartbeat: heartbeat("healthy", 10),
            latest_status_report: statusReport("unhealthy", 10),
          }),
        ),
      ).toBe("unhealthy");
    });
  });

  describe("TC-HEALTH-DOM-5 状态上报更旧 → 以心跳为准（规则 2 反例）", () => {
    it("status_report 比心跳旧 → 不采信", () => {
      expect(
        evaluateHealth(
          input({
            latest_heartbeat: heartbeat("healthy", 5),
            latest_status_report: statusReport("degraded", 30),
          }),
        ),
      ).toBe("healthy");
    });
  });

  describe("TC-HEALTH-DOM-6 探测连续失败 ≥5 且心跳自报 healthy → unhealthy（规则 4）", () => {
    it("连续失败恰好 5 次 → unhealthy", () => {
      expect(evaluateHealth(input({ latest_probe: probe(5) }))).toBe("unhealthy");
    });

    it("连续失败 6 次 → 仍是 unhealthy", () => {
      expect(evaluateHealth(input({ latest_probe: probe(6) }))).toBe("unhealthy");
    });

    it("判定的是 unhealthy 而不是 unreachable（进程活着但业务不通，I-7）", () => {
      const result = evaluateHealth(input({ latest_probe: probe(5) }));

      expect(result).not.toBe("unreachable");
    });
  });

  describe("TC-HEALTH-DOM-7 探测连续失败 <5 → 不动心跳结论（规则 5 / I-23）", () => {
    it("连续失败 4 次 → healthy", () => {
      expect(evaluateHealth(input({ latest_probe: probe(4) }))).toBe("healthy");
    });

    it("探测阈值的取值与文档一致（5 次）", () => {
      expect(PROBE_FAILURE_THRESHOLD).toBe(5);
    });
  });

  describe("TC-HEALTH-DOM-8 心跳自报降级 → degraded（规则 3）", () => {
    it.each(["degraded", "unhealthy"] as const)("心跳自报 %s → 同值", (status) => {
      expect(evaluateHealth(input({ latest_heartbeat: heartbeat(status, 5) }))).toBe(status);
    });
  });

  describe("TC-HEALTH-DOM-9 全绿 → healthy（规则 5）", () => {
    it("心跳新鲜自报 healthy 且探测成功 → healthy", () => {
      expect(evaluateHealth(input({ latest_probe: probe(0) }))).toBe("healthy");
    });
  });

  describe("TC-HEALTH-DOM-10 人工下线 → unreachable（规则 -1）", () => {
    it("人工下线标记置位 → unreachable，即使心跳新鲜", () => {
      expect(
        evaluateHealth(
          input({ manually_offlined: true, latest_heartbeat: heartbeat("healthy", 1) }),
        ),
      ).toBe("unreachable");
    });

    it("人工下线优先于状态上报", () => {
      expect(
        evaluateHealth(
          input({
            manually_offlined: true,
            latest_heartbeat: heartbeat("healthy", 1),
            latest_status_report: statusReport("healthy", 0),
          }),
        ),
      ).toBe("unreachable");
    });
  });

  describe("TC-HEALTH-DOM-11 人工下线 + 期望态已下线 → unknown（I-8 优先）", () => {
    it.each(["disabled", "deleted"] as const)("期望态 %s → unknown", (expected) => {
      expect(
        evaluateHealth(
          input({
            expected_status: expected,
            manually_offlined: true,
            latest_heartbeat: heartbeat("healthy", 1),
          }),
        ),
      ).toBe("unknown");
    });
  });

  describe("TC-HEALTH-DOM-12 探测成功救不回 unreachable（I-5 防抖动）", () => {
    it("心跳超时 + 状态上报报 healthy + 探测成功 → 仍是 unreachable", () => {
      expect(
        evaluateHealth(
          input({
            latest_heartbeat: heartbeat("healthy", OFFLINE_TIMEOUT_SEC + 1),
            latest_status_report: statusReport("healthy", 0),
            latest_probe: probe(0),
          }),
        ),
      ).toBe("unreachable");
    });
  });

  describe("TC-HEALTH-DOM-13 新鲜度看平台侧 created_at", () => {
    it("智能体自报的 observed_at 很旧但平台 received 的 created_at 很新 → healthy", () => {
      const stale_claim: HealthEvidence = {
        source: "heartbeat",
        observed_status: "healthy",
        created_at: new Date(NOW.getTime() - 1000),
        observed_at: new Date(NOW.getTime() - 3600_000),
        consecutive_fail: 0,
      };

      expect(evaluateHealth(input({ latest_heartbeat: stale_claim }))).toBe("healthy");
    });

    it("平台侧 created_at 很旧 → 判 unreachable（不看 observed_at）", () => {
      const stale_claim: HealthEvidence = {
        source: "heartbeat",
        observed_status: "healthy",
        created_at: new Date(NOW.getTime() - (OFFLINE_TIMEOUT_SEC + 1) * 1000),
        observed_at: new Date(NOW.getTime() - 1000),
        consecutive_fail: 0,
      };

      expect(evaluateHealth(input({ latest_heartbeat: stale_claim }))).toBe("unreachable");
    });
  });

  describe("TC-HEALTH-DOM-14 取值闭集（I-9 / DDL CHECK）", () => {
    it("任意输入组合的返回值都在闭集内", () => {
      const statuses: ObservedStatus[] = ["healthy", "degraded", "unhealthy", "unreachable"];
      const expectedStates: ExpectedDeploymentStatus[] = [
        "draft",
        "registering",
        "enabled",
        "disabled",
        "deprecated",
        "deleted",
      ];

      for (const expected of expectedStates) {
        for (const offlined of [false, true]) {
          for (const beat of [null, ...statuses.map((s) => heartbeat(s, 5))]) {
            for (const report of [null, ...statuses.map((s) => statusReport(s, 1))]) {
              for (const consecutive of [0, 3, 5, 9]) {
                const result = evaluateHealth(
                  input({
                    expected_status: expected,
                    manually_offlined: offlined,
                    latest_heartbeat: beat,
                    latest_status_report: report,
                    latest_probe: probe(consecutive),
                  }),
                );

                expect(HEALTH_STATUSES).toContain(result);
              }
            }
          }
        }
      }
    });

    it("闭集恰好是五个取值", () => {
      expect([...HEALTH_STATUSES].sort()).toEqual([
        "degraded",
        "healthy",
        "unhealthy",
        "unknown",
        "unreachable",
      ]);
    });
  });

  describe("TC-HEALTH-DOM-15 探测不升级已自报降级的实例（C-89）", () => {
    it("心跳自报 degraded + 探测连续失败 5 次 → 仍是 degraded", () => {
      expect(
        evaluateHealth(
          input({ latest_heartbeat: heartbeat("degraded", 5), latest_probe: probe(5) }),
        ),
      ).toBe("degraded");
    });

    it("心跳自报 unhealthy + 探测连续失败 5 次 → 仍是 unhealthy", () => {
      expect(
        evaluateHealth(
          input({ latest_heartbeat: heartbeat("unhealthy", 5), latest_probe: probe(5) }),
        ),
      ).toBe("unhealthy");
    });
  });

  describe("TC-HEALTH-DOM-16 探测永远不产出 degraded（C-90 / I-23）", () => {
    it("心跳自报 healthy 时，探测失败次数 0~10 的结果只会是 healthy 或 unhealthy", () => {
      for (let consecutive = 0; consecutive <= 10; consecutive += 1) {
        const result = evaluateHealth(input({ latest_probe: probe(consecutive) }));

        expect(result).not.toBe("degraded");
        expect(result).toBe(consecutive >= PROBE_FAILURE_THRESHOLD ? "unhealthy" : "healthy");
      }
    });
  });

  describe("TC-HEALTH-DOM-17 探测成功不能认证从未心跳的实例（C-88）", () => {
    it("无心跳 + 探测成功 → unknown", () => {
      expect(evaluateHealth(input({ latest_heartbeat: null, latest_probe: probe(0) }))).toBe(
        "unknown",
      );
    });

    it("无心跳 + 探测连续失败 5 次 → unknown（不是 unhealthy）", () => {
      expect(evaluateHealth(input({ latest_heartbeat: null, latest_probe: probe(5) }))).toBe(
        "unknown",
      );
    });
  });
});
