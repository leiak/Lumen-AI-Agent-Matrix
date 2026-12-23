/**
 * 观测态用例层测试：心跳、状态上报、人工下线 / 重新上线。
 *
 * 覆盖的契约：
 *   - `docs/domain/state-machines.md` §3 / §4.3 / §4.4（观测态与裁决）；
 *   - `docs/contracts/health-heartbeat.md` §5.5（人工下线标记不受证据路径影响）；
 *   - `docs/contracts/openapi.yaml` 的 `heartbeat` / `reportStatus` / `offlineAgent` / `onlineAgent`；
 *   - `docs/engineering/testing/contract-testing.md` §11.7.2；
 *   - 规则 **CT-49**（观测态只有 Health Evaluator 能写）、**CT-50**（人工下线是状态位不是证据行）、
 *     **CT-51**（无项目上下文时 `project_id` 恒为空串）；
 *   - 冲突裁决 **C-84**（人工下线落在状态位上）、**C-88**（心跳是存活基线）、
 *     **C-93**（实例归属校验统一报 `40009`，不区分"不存在"与"不属于你"）。
 *
 * 用例编号：TC-HEALTH-APP-1 ~ TC-HEALTH-APP-8。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  ManualOfflineUseCase,
  ManualOnlineUseCase,
} from "../../src/application/health/manual-offline.usecase";
import { RecordHeartbeatUseCase } from "../../src/application/health/heartbeat.usecase";
import { RecordStatusReportUseCase } from "../../src/application/health/status-report.usecase";
import {
  FakeAgentInstanceRepository,
  FakeAuditSink,
  FakeHealthEvidenceRepository,
  FIXTURE,
  agentInstanceRecord,
  requestContext,
} from "../support/fakes";
import type { RequestContext } from "@agentvisor/tenancy";

/** agent 主体的心跳上下文（无项目上下文，`project_id` 恒为空串）。 */
const AGENT_CTX: RequestContext = requestContext({
  principal_type: "agent",
  subject: FIXTURE.agent_id,
  project_id: "",
  roles: [],
});

describe("观测态用例层", () => {
  describe("TC-HEALTH-APP-1 心跳只写证据", () => {
    it("写入一条 source='heartbeat' 的证据，且观测态不变、不写审计", async () => {
      const instances = new FakeAgentInstanceRepository([agentInstanceRecord()]);
      const evidence = new FakeHealthEvidenceRepository();
      const audit = new FakeAuditSink();
      const useCase = new RecordHeartbeatUseCase(instances, evidence);

      const result = await useCase.execute(
        {
          agent_id: FIXTURE.agent_id,
          instance_id: FIXTURE.instance_id,
          status: "healthy",
          timestamp: "2026-12-16T10:00:00.000Z",
        },
        AGENT_CTX,
      );

      expect(evidence.inserted).toHaveLength(1);
      expect(evidence.inserted[0]?.source).toBe("heartbeat");
      expect(evidence.inserted[0]?.observed_status).toBe("healthy");
      expect(evidence.inserted[0]?.instance_id).toBe(FIXTURE.instance_id);

      // 观测态**不得**被心跳改写（CT-49）
      expect(instances.healthStatusWrites).toHaveLength(0);
      expect(instances.instances.get(FIXTURE.instance_id)?.health_status).toBe("unknown");
      expect(audit.events).toHaveLength(0);

      expect(result.next_heartbeat_in_sec).toBe(30);
    });

    it("心跳会刷新 last_heartbeat_at（时间戳不是观测态）", async () => {
      const instances = new FakeAgentInstanceRepository([agentInstanceRecord()]);
      const evidence = new FakeHealthEvidenceRepository();
      const useCase = new RecordHeartbeatUseCase(instances, evidence);

      await useCase.execute(
        {
          agent_id: FIXTURE.agent_id,
          instance_id: FIXTURE.instance_id,
          status: "healthy",
        },
        AGENT_CTX,
      );

      expect(instances.instances.get(FIXTURE.instance_id)?.last_heartbeat_at).not.toBeNull();
    });
  });

  describe("TC-HEALTH-APP-2 状态上报只写证据", () => {
    it("写入一条 source='status_report' 的证据，且观测态不变、不写审计", async () => {
      const instances = new FakeAgentInstanceRepository([agentInstanceRecord()]);
      const evidence = new FakeHealthEvidenceRepository();
      const audit = new FakeAuditSink();
      const useCase = new RecordStatusReportUseCase(instances, evidence);

      await useCase.execute(
        {
          agent_id: FIXTURE.agent_id,
          instance_id: FIXTURE.instance_id,
          status: "degraded",
        },
        AGENT_CTX,
      );

      expect(evidence.inserted).toHaveLength(1);
      expect(evidence.inserted[0]?.source).toBe("status_report");
      expect(evidence.inserted[0]?.observed_status).toBe("degraded");

      expect(instances.healthStatusWrites).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-APP-3 证据时间戳口径", () => {
    it("observed_at 取请求体时间戳，created_at 是平台侧时间（两者不得混用）", async () => {
      const instances = new FakeAgentInstanceRepository([agentInstanceRecord()]);
      const evidence = new FakeHealthEvidenceRepository();
      const useCase = new RecordHeartbeatUseCase(instances, evidence);

      await useCase.execute(
        {
          agent_id: FIXTURE.agent_id,
          instance_id: FIXTURE.instance_id,
          status: "healthy",
          timestamp: "2026-01-01T00:00:00.000Z",
        },
        AGENT_CTX,
      );

      expect(evidence.inserted[0]?.observed_at.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    });

    it("请求体没有时间戳时 observed_at 退化为平台侧时间", async () => {
      const instances = new FakeAgentInstanceRepository([agentInstanceRecord()]);
      const evidence = new FakeHealthEvidenceRepository();
      const useCase = new RecordHeartbeatUseCase(instances, evidence);

      await useCase.execute(
        { agent_id: FIXTURE.agent_id, instance_id: FIXTURE.instance_id, status: "healthy" },
        AGENT_CTX,
      );

      expect(evidence.inserted[0]?.observed_at).toBeInstanceOf(Date);
    });
  });

  describe("TC-HEALTH-APP-4 主体不一致", () => {
    it("实例不属于该 agent → 40009 AGENT_KEY_MISMATCH，且一条证据都不写", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ agent_id: "agt_OTHEROWNER0000000000000000" }),
      ]);
      const evidence = new FakeHealthEvidenceRepository();
      const useCase = new RecordHeartbeatUseCase(instances, evidence);

      await expect(
        useCase.execute(
          {
            agent_id: FIXTURE.agent_id,
            instance_id: FIXTURE.instance_id,
            status: "healthy",
          },
          AGENT_CTX,
        ),
      ).rejects.toBeInstanceOf(PlatformError);

      expect(evidence.inserted).toHaveLength(0);
    });

    it("实例不存在 → 同样是 40009（不泄露实例是否存在）", async () => {
      const instances = new FakeAgentInstanceRepository([]);
      const evidence = new FakeHealthEvidenceRepository();
      const useCase = new RecordHeartbeatUseCase(instances, evidence);

      const error = await useCase
        .execute(
          { agent_id: FIXTURE.agent_id, instance_id: FIXTURE.instance_id, status: "healthy" },
          AGENT_CTX,
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.AGENT_KEY_MISMATCH);
      expect(evidence.inserted).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-APP-5 人工下线置位", () => {
    it("该 agent 名下全部实例的标记都置位，并写审计 agent.offline", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ instance_id: FIXTURE.instance_id }),
        agentInstanceRecord({ instance_id: "inst_2K8QF3M5T7X9B1C3D5F7H9J2M4" }),
      ]);
      const audit = new FakeAuditSink();
      const useCase = new ManualOfflineUseCase(instances, audit);

      const result = await useCase.execute({ agent_id: FIXTURE.agent_id }, requestContext());

      expect(result.changed).toBe(true);
      expect(result.affected_instances).toBe(2);
      for (const record of instances.instances.values()) {
        expect(record.manually_offlined).toBe(true);
      }
      expect(instances.manualOfflineCalls).toEqual([
        { agent_id: FIXTURE.agent_id, offlined: true },
      ]);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("agent.offline");
      expect(audit.events[0]?.event.resource_type).toBe("agent");
      expect(audit.events[0]?.event.resource_id).toBe(FIXTURE.agent_id);
    });
  });

  describe("TC-HEALTH-APP-6 人工下线幂等", () => {
    it("标记已置位 → changed = false，不重复写审计，也不重复写库", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ manually_offlined: true }),
      ]);
      const audit = new FakeAuditSink();
      const useCase = new ManualOfflineUseCase(instances, audit);

      const result = await useCase.execute({ agent_id: FIXTURE.agent_id }, requestContext());

      expect(result.changed).toBe(false);
      expect(result.affected_instances).toBe(1);
      expect(instances.manualOfflineCalls).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-APP-7 重新上线清标记", () => {
    it("清标记、写审计 agent.online、且不直接改观测态", async () => {
      const instances = new FakeAgentInstanceRepository([
        agentInstanceRecord({ manually_offlined: true }),
      ]);
      const audit = new FakeAuditSink();
      const useCase = new ManualOnlineUseCase(instances, audit);

      const result = await useCase.execute({ agent_id: FIXTURE.agent_id }, requestContext());

      expect(result.changed).toBe(true);
      expect(instances.instances.get(FIXTURE.instance_id)?.manually_offlined).toBe(false);
      expect(instances.manualOfflineCalls).toEqual([
        { agent_id: FIXTURE.agent_id, offlined: false },
      ]);
      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.event.action).toBe("agent.online");

      // 观测态由裁决器重算，用例**不得**直接改（CT-49）
      expect(instances.healthStatusWrites).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-APP-8 人工下线不写证据行是结构保证", () => {
    it("用例的依赖里没有证据仓储（CT-50 / C-84）", () => {
      const instances = new FakeAgentInstanceRepository([agentInstanceRecord()]);
      const evidence = new FakeHealthEvidenceRepository();
      const audit = new FakeAuditSink();

      // 依赖形状：(实例仓储, 审计)。**没有**证据仓储——想写证据就得先把端口传进来，
      // 而这里根本没有这个口子。
      // @ts-expect-error 证据仓储不得进入人工下线的依赖
      const deps: ConstructorParameters<typeof ManualOfflineUseCase> = [instances, audit, evidence];
      expect(deps).toHaveLength(3);

      expect(new ManualOfflineUseCase(instances, audit)).toBeInstanceOf(ManualOfflineUseCase);
      expect(new ManualOnlineUseCase(instances, audit)).toBeInstanceOf(ManualOnlineUseCase);
    });
  });
});
