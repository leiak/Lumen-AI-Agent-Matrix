/**
 * 探测周期用例测试（平台侧探测器 → 写 `source='probe'` 证据）。
 *
 * 覆盖的契约：
 *   - `docs/contracts/health-heartbeat.md` §2.4（`probe` 是**平台内部周期任务**，
 *     **无对外公开接口**；载荷 `AdapterHealthReport`）、
 *     §2.5（人工下线标记**不是**证据）、
 *     §6（探测周期 `min(heartbeat_interval_sec, 60)` 秒、探测超时 **3 秒**、
 *     探测重试 **1 次**即单次不重试、连续失败阈值 **5** 次）、
 *     §5.1（期望态 `disabled` / `deleted` 时**停止探测**，I-8）；
 *   - `docs/domain/state-machines.md` §4.1（证据模型）§4.3（裁决规则 4）；
 *   - `docs/conflict-ledger.md` 的 **C-08**（三条路径只写证据）、
 *     **C-84 / I-22**（人工下线标记的语义）、**C-88 / I-23**（探测不能认证实例）。
 *
 * 用例编号：TC-HEALTH-PROBE-1 ~ TC-HEALTH-PROBE-9。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { HealthProber, ProbeResult, ProbeTarget } from "../../src/application/health-prober";
import type {
  HealthEvidenceRepository,
  NewHealthEvidence,
} from "../../src/application/health-evidence.repository";
import type {
  ProbeTargetRecord,
  ProbeTargetRepository,
} from "../../src/application/probe-target.repository";
import type { TenantDirectoryRepository } from "../../src/application/tenant-directory.repository";
import { RunProbeCycleUseCase } from "../../src/application/probe-cycle.usecase";
import { FIXTURE } from "../support/fakes";

const NOW = new Date("2026-12-16T10:00:00.000Z");

/** 造一个探测目标。 */
function targetRecord(overrides: Partial<ProbeTargetRecord> = {}): ProbeTargetRecord {
  return {
    instance_id: FIXTURE.instance_id,
    agent_id: FIXTURE.agent_id,
    deployment_id: FIXTURE.deployment_id,
    deployment_status: "enabled",
    manually_offlined: false,
    base_url: "https://agent.example.com",
    health_path: "/health",
    heartbeat_interval_sec: 30,
    last_probe_at: null,
    consecutive_fail: 0,
    ...overrides,
  };
}

/** 租户目录的假实现。 */
class StubTenantDirectory implements TenantDirectoryRepository {
  constructor(
    private readonly tenantIds: readonly string[] = [],
    private readonly error: Error | null = null,
  ) {}

  async listTenantIds(): Promise<readonly string[]> {
    if (this.error !== null) {
      throw this.error;
    }
    return this.tenantIds;
  }
}

/** 探测目标仓储的假实现（按租户返回目标）。 */
class StubProbeTargetRepository implements ProbeTargetRepository {
  readonly contexts: RequestContext[] = [];
  /** 按租户 id 返回的目标。 */
  readonly byTenant = new Map<string, ProbeTargetRecord[]>();
  /** 抛错的租户。 */
  failingTenant: string | null = null;

  async listProbeTargets(ctx: RequestContext): Promise<ProbeTargetRecord[]> {
    this.contexts.push(ctx);
    if (this.failingTenant !== null && ctx.tenant_id === this.failingTenant) {
      throw new Error("目标查询失败");
    }
    return this.byTenant.get(ctx.tenant_id) ?? [];
  }
}

/** 探测器的假实现（可按次返回不同结果 / 抛错）。 */
class StubProber implements HealthProber {
  readonly targets: ProbeTarget[] = [];
  /** 按调用序返回的结果；用尽后重复最后一个。 */
  results: ProbeResult[] = [];
  /** 直接抛错的实例 id。 */
  throwingInstance: string | null = null;

  async probe(ctx: RequestContext, target: ProbeTarget): Promise<ProbeResult> {
    void ctx;
    this.targets.push(target);
    if (this.throwingInstance !== null && target.base_url.includes(this.throwingInstance)) {
      throw new Error("连接被拒绝");
    }
    const result = this.results[this.targets.length - 1] ?? this.results[0];
    return result ?? { healthy: true, status: 200, latency_ms: 5, detail: undefined };
  }
}

/** 证据仓储的假实现。 */
class StubEvidenceRepository implements HealthEvidenceRepository {
  readonly inserted: NewHealthEvidence[] = [];
  /** 抛错开关。 */
  failNext = false;

  async insert(ctx: RequestContext, evidence: NewHealthEvidence): Promise<void> {
    void ctx;
    if (this.failNext) {
      this.failNext = false;
      throw new Error("证据写入失败");
    }
    this.inserted.push(evidence);
  }

  async findLatestPerSource(ctx: RequestContext): Promise<never> {
    void ctx;
    throw new Error("探测周期不读证据");
  }
}

describe("探测周期用例（平台内部周期任务）", () => {
  let tenants: StubTenantDirectory;
  let targets: StubProbeTargetRepository;
  let prober: StubProber;
  let evidence: StubEvidenceRepository;
  let useCase: RunProbeCycleUseCase;

  beforeEach(() => {
    tenants = new StubTenantDirectory(["tnt_A", "tnt_B"]);
    targets = new StubProbeTargetRepository();
    prober = new StubProber();
    evidence = new StubEvidenceRepository();
    useCase = new RunProbeCycleUseCase(tenants, targets, prober, evidence);
    prober.results = [{ healthy: true, status: 200, latency_ms: 5, detail: undefined }];
  });

  describe("TC-HEALTH-PROBE-1 跨租户逐个探测", () => {
    it("每个租户都列目标并探测", async () => {
      targets.byTenant.set("tnt_A", [targetRecord()]);
      targets.byTenant.set("tnt_B", [targetRecord({ instance_id: "inst_B" })]);

      const summary = await useCase.run(NOW);

      expect(targets.contexts.map((ctx) => ctx.tenant_id)).toEqual(["tnt_A", "tnt_B"]);
      expect(prober.targets).toHaveLength(2);
      expect(summary).toMatchObject({
        tenants: 2,
        due: 2,
        probed: 2,
        healthy: 2,
        failed: 0,
        failures: [],
      });
    });

    it("租户上下文是 internal 主体（worker 行为，不是用户行为）", async () => {
      targets.byTenant.set("tnt_A", [targetRecord()]);

      await useCase.run(NOW);

      const ctx = targets.contexts[0];
      expect(ctx?.principal_type).toBe("internal");
      expect(ctx?.project_id).toBe("");
      expect(ctx?.subject).toBe("worker-health");
    });
  });

  describe("TC-HEALTH-PROBE-2 探测只写证据，不改观测态", () => {
    it("写入一条 source='probe' 的证据", async () => {
      targets.byTenant.set("tnt_A", [targetRecord()]);

      await useCase.run(NOW);

      expect(evidence.inserted).toHaveLength(1);
      const written = evidence.inserted[0];
      expect(written?.source).toBe("probe");
      expect(written?.instance_id).toBe(FIXTURE.instance_id);
      expect(written?.agent_id).toBe(FIXTURE.agent_id);
      expect(written?.deployment_id).toBe(FIXTURE.deployment_id);
      expect(written?.observed_at).toEqual(NOW);
    });

    it("用例的依赖形状里**没有实例仓储**——想改观测态必须先把端口传进来（CT-49 / C-08）", () => {
      const dependencies = Object.getOwnPropertyNames(RunProbeCycleUseCase.prototype);
      expect(dependencies).toContain("run");
      // 构造函数的入参类型在编译期保证；这里断言运行期不持有实例仓储的任何方法。
      expect(Object.values(useCase)).not.toContainEqual(
        expect.objectContaining({ updateHealthStatus: expect.any(Function) }),
      );
    });
  });

  describe("TC-HEALTH-PROBE-3 探测周期 min(heartbeat_interval_sec, 60)", () => {
    it("心跳周期 30 秒 → 距上次探测不足 30 秒则不探测", async () => {
      targets.byTenant.set("tnt_A", [
        targetRecord({
          heartbeat_interval_sec: 30,
          last_probe_at: new Date(NOW.getTime() - 29 * 1000),
        }),
      ]);

      const summary = await useCase.run(NOW);

      expect(prober.targets).toHaveLength(0);
      expect(summary.due).toBe(0);
    });

    it("心跳周期 30 秒 → 距上次探测满 30 秒则探测", async () => {
      targets.byTenant.set("tnt_A", [
        targetRecord({
          heartbeat_interval_sec: 30,
          last_probe_at: new Date(NOW.getTime() - 30 * 1000),
        }),
      ]);

      const summary = await useCase.run(NOW);

      expect(prober.targets).toHaveLength(1);
      expect(summary.due).toBe(1);
    });

    it("心跳周期 300 秒 → 探测周期封顶 60 秒（不是 300 秒）", async () => {
      targets.byTenant.set("tnt_A", [
        targetRecord({
          heartbeat_interval_sec: 300,
          last_probe_at: new Date(NOW.getTime() - 61 * 1000),
        }),
      ]);

      const summary = await useCase.run(NOW);

      expect(summary.due).toBe(1);
      expect(prober.targets).toHaveLength(1);
    });

    it("心跳周期 300 秒 → 距上次探测 30 秒**不**探测（封顶后仍是 60 秒周期）", async () => {
      targets.byTenant.set("tnt_A", [
        targetRecord({
          heartbeat_interval_sec: 300,
          last_probe_at: new Date(NOW.getTime() - 30 * 1000),
        }),
      ]);

      const summary = await useCase.run(NOW);

      expect(summary.due).toBe(0);
      expect(prober.targets).toHaveLength(0);
    });

    it("从未探测过 → 立即到期", async () => {
      targets.byTenant.set("tnt_A", [targetRecord({ last_probe_at: null })]);

      const summary = await useCase.run(NOW);

      expect(summary.due).toBe(1);
    });
  });

  describe("TC-HEALTH-PROBE-4 探测参数与连续失败计数", () => {
    it("探测超时 3 秒（契约 §6）", async () => {
      targets.byTenant.set("tnt_A", [targetRecord()]);

      await useCase.run(NOW);

      expect(prober.targets[0]?.timeout_ms).toBe(3000);
    });

    it("探测地址 = Manifest 的 base_url + health_path", async () => {
      targets.byTenant.set("tnt_A", [
        targetRecord({ base_url: "https://agent.example.com", health_path: "/healthz" }),
      ]);

      await useCase.run(NOW);

      expect(prober.targets[0]?.base_url).toBe("https://agent.example.com");
      expect(prober.targets[0]?.health_path).toBe("/healthz");
    });

    it("探测成功 → 连续失败计数归零", async () => {
      targets.byTenant.set("tnt_A", [targetRecord({ consecutive_fail: 4 })]);
      prober.results = [{ healthy: true, status: 200, latency_ms: 5, detail: undefined }];

      await useCase.run(NOW);

      expect(evidence.inserted[0]?.consecutive_fail).toBe(0);
      expect(evidence.inserted[0]?.observed_status).toBe("healthy");
    });

    it("探测失败 → 连续失败计数 +1（累加，不覆盖）", async () => {
      targets.byTenant.set("tnt_A", [targetRecord({ consecutive_fail: 2 })]);
      prober.results = [
        { healthy: false, status: 503, latency_ms: 12, detail: "upstream_status_503" },
      ];

      await useCase.run(NOW);

      expect(evidence.inserted[0]?.consecutive_fail).toBe(3);
      expect(evidence.inserted[0]?.observed_status).toBe("unhealthy");
    });

    it("探测失败 → 证据 detail 记录 reason / 上游状态 / 耗时", async () => {
      targets.byTenant.set("tnt_A", [targetRecord()]);
      prober.results = [
        { healthy: false, status: 503, latency_ms: 12, detail: "upstream_status_503" },
      ];

      await useCase.run(NOW);

      expect(evidence.inserted[0]?.detail).toMatchObject({
        reason: "upstream_status_503",
        upstream_status: 503,
        elapsed_ms: 12,
      });
    });

    it("探测器抛异常 → 记为探测失败（不是崩溃），连续失败计数照常累加", async () => {
      targets.byTenant.set("tnt_A", [targetRecord({ consecutive_fail: 1 })]);
      prober.throwingInstance = "agent.example.com";

      const summary = await useCase.run(NOW);

      expect(summary.failed).toBe(1);
      expect(evidence.inserted).toHaveLength(1);
      expect(evidence.inserted[0]?.consecutive_fail).toBe(2);
      expect(evidence.inserted[0]?.observed_status).toBe("unhealthy");
    });
  });

  describe("TC-HEALTH-PROBE-5 期望态决定要不要探测", () => {
    it("期望态 disabled / deleted → 不探测（I-8：观测态已冻结）", async () => {
      targets.byTenant.set("tnt_A", [
        targetRecord({ deployment_status: "disabled" }),
        targetRecord({ instance_id: "inst_B", deployment_status: "deleted" }),
      ]);

      const summary = await useCase.run(NOW);

      expect(summary.due).toBe(0);
      expect(prober.targets).toHaveLength(0);
    });

    it("期望态 draft / registering → 不探测（还没对外服务）", async () => {
      targets.byTenant.set("tnt_A", [
        targetRecord({ deployment_status: "draft" }),
        targetRecord({ instance_id: "inst_B", deployment_status: "registering" }),
      ]);

      const summary = await useCase.run(NOW);

      expect(summary.due).toBe(0);
    });

    it("期望态 enabled / deprecated → 探测", async () => {
      targets.byTenant.set("tnt_A", [
        targetRecord({ deployment_status: "enabled" }),
        targetRecord({ instance_id: "inst_B", deployment_status: "deprecated" }),
      ]);

      const summary = await useCase.run(NOW);

      expect(summary.due).toBe(2);
    });

    it("期望态缺失（实例没挂部署）→ 不探测", async () => {
      targets.byTenant.set("tnt_A", [targetRecord({ deployment_status: null })]);

      const summary = await useCase.run(NOW);

      expect(summary.due).toBe(0);
    });
  });

  describe("TC-HEALTH-PROBE-6 人工下线 → 不探测", () => {
    it("人工下线标记置位 → 该目标被跳过", async () => {
      targets.byTenant.set("tnt_A", [
        targetRecord({ manually_offlined: true }),
        targetRecord({ instance_id: "inst_B" }),
      ]);

      const summary = await useCase.run(NOW);

      expect(summary.due).toBe(1);
      expect(prober.targets).toHaveLength(1);
    });
  });

  describe("TC-HEALTH-PROBE-7 故障隔离", () => {
    it("单个目标写证据失败 → 不影响其他目标", async () => {
      targets.byTenant.set("tnt_A", [targetRecord(), targetRecord({ instance_id: "inst_B" })]);
      evidence.failNext = true;

      const summary = await useCase.run(NOW);

      expect(summary.failures).toHaveLength(1);
      expect(summary.failures[0]?.tenant_id).toBe("tnt_A");
      expect(summary.probed).toBe(2);
    });

    it("一个租户列目标失败 → 记入 failures，其余租户照常探测", async () => {
      targets.byTenant.set("tnt_B", [targetRecord()]);
      targets.failingTenant = "tnt_A";

      const summary = await useCase.run(NOW);

      expect(summary.failures).toHaveLength(1);
      expect(summary.failures[0]?.tenant_id).toBe("tnt_A");
      expect(summary.probed).toBe(1);
    });

    it("枚举租户失败 → 整轮抛（不吞异常）", async () => {
      const failing = new StubTenantDirectory([], new Error("数据库不可用"));
      const cycle = new RunProbeCycleUseCase(failing, targets, prober, evidence);

      await expect(cycle.run(NOW)).rejects.toThrow("数据库不可用");
      expect(prober.targets).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-PROBE-8 没有目标", () => {
    it("空列表 → 什么都不做", async () => {
      const summary = await useCase.run(NOW);

      expect(summary).toMatchObject({ tenants: 2, due: 0, probed: 0, failures: [] });
      expect(prober.targets).toHaveLength(0);
      expect(evidence.inserted).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-PROBE-9 探测证据不带凭证明文", () => {
    it("证据 detail 里没有 base_url / token 之类的东西", async () => {
      targets.byTenant.set("tnt_A", [targetRecord()]);
      prober.results = [
        { healthy: false, status: 500, latency_ms: 3, detail: "upstream_status_500" },
      ];

      await useCase.run(NOW);

      const detail = JSON.stringify(evidence.inserted[0]?.detail ?? {});
      expect(detail).not.toContain("base_url");
      expect(detail).not.toContain("agent.example.com");
      expect(detail).not.toMatch(/key|secret|token|password/i);
    });
  });
});
