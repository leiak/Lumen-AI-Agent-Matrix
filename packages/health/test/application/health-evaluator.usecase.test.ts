/**
 * Health Evaluator 用例层测试（10s 周期的裁决循环）。
 *
 * 覆盖的契约：
 *   - `docs/domain/state-machines.md` §3 / §4.3 / §4.4（观测态与裁决顺序）；
 *   - `docs/contracts/health-heartbeat.md` §3 / §4（裁决器与判定表）；
 *   - `docs/conflict-ledger.md` 的 **C-08**（单一裁决器）、**C-84**（人工下线是状态位）、
 *     **C-88**（心跳是存活基线）、**C-89**（心跳自报优先于探测）、**C-90**（阈值前探测不翻转）、
 *     **C-92**（期望态 disabled/deleted → 观测态冻结 unknown，规则 -2）；
 *   - `docs/engineering/testing/contract-testing.md` 规则 **CT-49**（观测态只有裁决器能写）。
 *
 * 用例编号：TC-HEALTH-EVAL-1 ~ TC-HEALTH-EVAL-6。
 *
 * 领域层的纯函数裁决（规则 0~5 的取值）由 `apps/api/test/domain/health-evaluator.test.ts`
 * 逐条穷举；本文件只验证**编排层**的职责：
 *   ① 读证据快照 → 调纯函数 → 写观测态；
 *   ② 结论没变就**不写库**（10s 一轮，不能每轮都 UPDATE 一遍）；
 *   ③ 期望态缺失的实例不参与裁决。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import { HealthEvaluatorUseCase } from "../../src/application/health-evaluator.usecase";
import {
  FakeAgentInstanceRepository,
  FakeHealthEvidenceRepository,
  FIXTURE,
  agentInstanceRecord,
  requestContext,
} from "../support/fakes";
import type { HealthEvidenceRecord } from "../../src/application/health-evidence.repository";

const NOW = new Date("2026-12-16T10:00:00.000Z");
const CTX: RequestContext = requestContext();

/** 造一条证据记录（`created_at` 是平台侧时间）。 */
function evidence(overrides: Partial<HealthEvidenceRecord> = {}): HealthEvidenceRecord {
  return {
    source: "heartbeat",
    observed_status: "healthy",
    created_at: NOW,
    observed_at: NOW,
    consecutive_fail: 0,
    ...overrides,
  };
}

describe("Health Evaluator 用例层", () => {
  describe("TC-HEALTH-EVAL-1 裁决与写观测态", () => {
    it("心跳新鲜且自报 healthy → 观测态写成 healthy", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ health_status: "unknown" }),
      ]);
      const evidenceRepo = new FakeHealthEvidenceRepository();
      evidenceRepo.snapshot = {
        heartbeat: evidence(),
        status_report: null,
        probe: null,
      };
      const useCase = new HealthEvaluatorUseCase(instances, evidenceRepo);

      const summary = await useCase.evaluateAll(CTX, NOW);

      expect(summary.evaluated).toBe(1);
      expect(summary.changed).toBe(1);
      expect(instances.healthStatusWrites).toEqual([
        { instance_id: FIXTURE.instance_id, health_status: "healthy" },
      ]);
    });

    it("心跳超时 → 观测态写成 unreachable", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ health_status: "healthy", offline_timeout_sec: 60 }),
      ]);
      const evidenceRepo = new FakeHealthEvidenceRepository();
      evidenceRepo.snapshot = {
        heartbeat: evidence({ created_at: new Date("2026-12-16T09:58:00.000Z") }),
        status_report: null,
        probe: null,
      };
      const useCase = new HealthEvaluatorUseCase(instances, evidenceRepo);

      await useCase.evaluateAll(CTX, NOW);

      expect(instances.healthStatusWrites[0]?.health_status).toBe("unreachable");
    });

    it("人工下线标记 → 观测态写成 unreachable（证据无权清除它，I-22）", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ health_status: "healthy", manually_offlined: true }),
      ]);
      const evidenceRepo = new FakeHealthEvidenceRepository();
      evidenceRepo.snapshot = {
        heartbeat: evidence(),
        status_report: null,
        probe: null,
      };
      const useCase = new HealthEvaluatorUseCase(instances, evidenceRepo);

      await useCase.evaluateAll(CTX, NOW);

      expect(instances.healthStatusWrites[0]?.health_status).toBe("unreachable");
    });
  });

  describe("TC-HEALTH-EVAL-2 结论没变就不写库", () => {
    it("观测态已经是 healthy → 不写库、changed = 0", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ health_status: "healthy" }),
      ]);
      const evidenceRepo = new FakeHealthEvidenceRepository();
      evidenceRepo.snapshot = {
        heartbeat: evidence(),
        status_report: null,
        probe: null,
      };
      const useCase = new HealthEvaluatorUseCase(instances, evidenceRepo);

      const summary = await useCase.evaluateAll(CTX, NOW);

      expect(summary.evaluated).toBe(1);
      expect(summary.changed).toBe(0);
      expect(instances.healthStatusWrites).toHaveLength(0);
    });

    it("从 unknown 起步且从未收到心跳 → 结论仍是 unknown → 不写库", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ health_status: "unknown" }),
      ]);
      const evidenceRepo = new FakeHealthEvidenceRepository();
      evidenceRepo.snapshot = { heartbeat: null, status_report: null, probe: null };
      const useCase = new HealthEvaluatorUseCase(instances, evidenceRepo);

      const summary = await useCase.evaluateAll(CTX, NOW);

      expect(summary.evaluated).toBe(1);
      expect(summary.changed).toBe(0);
      expect(instances.healthStatusWrites).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-EVAL-3 期望态冻结", () => {
    it("期望态 disabled → 观测态写成 unknown（I-8）", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ health_status: "healthy", deployment_status: "disabled" }),
      ]);
      const evidenceRepo = new FakeHealthEvidenceRepository();
      evidenceRepo.snapshot = {
        heartbeat: evidence(),
        status_report: null,
        probe: null,
      };
      const useCase = new HealthEvaluatorUseCase(instances, evidenceRepo);

      await useCase.evaluateAll(CTX, NOW);

      expect(instances.healthStatusWrites[0]?.health_status).toBe("unknown");
    });

    it("期望态缺失的实例不参与裁决", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ health_status: "unknown", deployment_status: null }),
      ]);
      const evidenceRepo = new FakeHealthEvidenceRepository();
      const useCase = new HealthEvaluatorUseCase(instances, evidenceRepo);

      const summary = await useCase.evaluateAll(CTX, NOW);

      expect(summary.evaluated).toBe(0);
      expect(instances.healthStatusWrites).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-EVAL-4 探测补强", () => {
    it("心跳自报 healthy 且探测连续失败 5 次 → 写成 unhealthy（规则 4）", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ health_status: "healthy" }),
      ]);
      const evidenceRepo = new FakeHealthEvidenceRepository();
      evidenceRepo.snapshot = {
        heartbeat: evidence(),
        status_report: null,
        probe: evidence({ source: "probe", consecutive_fail: 5 }),
      };
      const useCase = new HealthEvaluatorUseCase(instances, evidenceRepo);

      await useCase.evaluateAll(CTX, NOW);

      expect(instances.healthStatusWrites[0]?.health_status).toBe("unhealthy");
    });
  });

  describe("TC-HEALTH-EVAL-5 只裁决本租户的实例", () => {
    it("仓储返回的实例集合就是裁决范围（租户过滤在仓储层完成，R-05）", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ instance_id: "inst_A", health_status: "unknown" }),
        agentInstanceRecord({ instance_id: "inst_B", health_status: "unknown" }),
      ]);
      const evidenceRepo = new FakeHealthEvidenceRepository();
      evidenceRepo.snapshot = {
        heartbeat: evidence(),
        status_report: null,
        probe: null,
      };
      const useCase = new HealthEvaluatorUseCase(instances, evidenceRepo);

      const summary = await useCase.evaluateAll(CTX, NOW);

      expect(summary.evaluated).toBe(2);
      expect(summary.changed).toBe(2);
      expect(instances.healthStatusWrites).toHaveLength(2);
    });
  });

  describe("TC-HEALTH-EVAL-6 裁决器不写审计", () => {
    it("裁决是机器行为——用例的依赖里没有审计端口", () => {
      const instances = new FakeAgentInstanceRepository();
      const evidenceRepo = new FakeHealthEvidenceRepository();
      // 审计端口的替身：裁决器**不得**依赖它（用例只有两个依赖）。
      const audit = { record: async (): Promise<void> => undefined };

      // 审计只记**人的动作**；裁决器每 10s 跑一次，写审计会把审计表变成心跳流水。
      // @ts-expect-error 裁决器不得依赖审计端口
      const deps: ConstructorParameters<typeof HealthEvaluatorUseCase> = [
        instances,
        evidenceRepo,
        audit,
      ];
      expect(deps).toHaveLength(3);
    });
  });
});
