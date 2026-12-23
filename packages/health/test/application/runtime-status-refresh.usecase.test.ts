/**
 * 派生态 `runtime_status` 刷新用例（应用层）。
 *
 * 覆盖的契约：
 *   - `docs/domain/state-machines.md` §5（派生态合成表）；
 *   - `docs/contracts/health-heartbeat.md` §8.1 / §8.2 / §8.3
 *     （观测态映射、多实例最差值聚合、缓存列最终一致）；
 *   - `docs/conflict-ledger.md` 的 **C-91**（合成表真源在状态机 §5）。
 *
 * 用例编号：TC-HEALTH-RT-7 ~ TC-HEALTH-RT-11。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  DeploymentRuntimeRecord,
  DeploymentRuntimeRepository,
} from "../../src/application/deployment-runtime.repository";
import { RefreshRuntimeStatusUseCase } from "../../src/application/runtime-status-refresh.usecase";
import type { RuntimeStatus } from "../../src/domain/runtime-status";

const CTX: RequestContext = {
  tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  project_id: "",
  subject: "worker-health",
  principal_type: "internal",
  roles: [],
  trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
};

interface Write {
  readonly deployment_id: string;
  readonly runtime_status: RuntimeStatus;
}

/** 派生态仓储的假实现。 */
class StubDeploymentRuntimeRepository implements DeploymentRuntimeRepository {
  readonly records: DeploymentRuntimeRecord[] = [];
  readonly writes: Write[] = [];

  async listWithInstanceHealth(ctx: RequestContext): Promise<DeploymentRuntimeRecord[]> {
    void ctx;
    return this.records;
  }

  async updateRuntimeStatus(
    ctx: RequestContext,
    deploymentId: string,
    runtimeStatus: RuntimeStatus,
  ): Promise<void> {
    void ctx;
    this.writes.push({ deployment_id: deploymentId, runtime_status: runtimeStatus });
  }
}

function record(overrides: Partial<DeploymentRuntimeRecord> = {}): DeploymentRuntimeRecord {
  return {
    deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    expected_status: "enabled",
    runtime_status: "unknown",
    instance_health_statuses: ["healthy"],
    ...overrides,
  };
}

describe("派生态 runtime_status 刷新用例", () => {
  let repo: StubDeploymentRuntimeRepository;
  let useCase: RefreshRuntimeStatusUseCase;

  beforeEach(() => {
    repo = new StubDeploymentRuntimeRepository();
    useCase = new RefreshRuntimeStatusUseCase(repo);
  });

  describe("TC-HEALTH-RT-7 观测态映射", () => {
    it("期望态 enabled + 全部实例 healthy → 写 online", async () => {
      repo.records.push(record());

      const summary = await useCase.refresh(CTX);

      expect(summary).toEqual({ deployments: 1, changed: 1 });
      expect(repo.writes).toEqual([
        { deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8", runtime_status: "online" },
      ]);
    });

    it("期望态 enabled + 有实例 degraded → 写 degraded", async () => {
      repo.records.push(record({ instance_health_statuses: ["healthy", "degraded"] }));

      await useCase.refresh(CTX);

      expect(repo.writes[0]?.runtime_status).toBe("degraded");
    });

    it("期望态 enabled + 有实例 unreachable → 写 offline（多实例最差值）", async () => {
      repo.records.push(record({ instance_health_statuses: ["healthy", "unreachable"] }));

      await useCase.refresh(CTX);

      expect(repo.writes[0]?.runtime_status).toBe("offline");
    });
  });

  describe("TC-HEALTH-RT-8 期望态优先", () => {
    it("期望态 disabled → 写 disabled（不论观测态）", async () => {
      repo.records.push(
        record({ expected_status: "disabled", instance_health_statuses: ["healthy"] }),
      );

      await useCase.refresh(CTX);

      expect(repo.writes[0]?.runtime_status).toBe("disabled");
    });

    it("期望态 draft → 写 unknown（不论观测态）", async () => {
      repo.records.push(
        record({
          expected_status: "draft",
          runtime_status: "online",
          instance_health_statuses: ["healthy"],
        }),
      );

      await useCase.refresh(CTX);

      expect(repo.writes[0]?.runtime_status).toBe("unknown");
    });
  });

  describe("TC-HEALTH-RT-9 结论没变就不写库", () => {
    it("缓存值已是 online → 不写、changed=0", async () => {
      repo.records.push(record({ runtime_status: "online" }));

      const summary = await useCase.refresh(CTX);

      expect(summary).toEqual({ deployments: 1, changed: 0 });
      expect(repo.writes).toHaveLength(0);
    });

    it("缓存值与派生值不同 → 写一次", async () => {
      repo.records.push(record({ runtime_status: "offline" }));

      const summary = await useCase.refresh(CTX);

      expect(summary).toEqual({ deployments: 1, changed: 1 });
      expect(repo.writes).toHaveLength(1);
    });
  });

  describe("TC-HEALTH-RT-10 没有部署", () => {
    it("空列表 → deployments=0 / changed=0，不写库", async () => {
      const summary = await useCase.refresh(CTX);

      expect(summary).toEqual({ deployments: 0, changed: 0 });
      expect(repo.writes).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-RT-11 无实例的部署", () => {
    it("没有任何实例 → 派生为 unknown", async () => {
      repo.records.push(record({ runtime_status: "online", instance_health_statuses: [] }));

      await useCase.refresh(CTX);

      expect(repo.writes[0]?.runtime_status).toBe("unknown");
    });
  });
});
