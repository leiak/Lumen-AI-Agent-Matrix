/**
 * 拓扑图用例测试。
 *
 * 覆盖的契约：
 *   - C-142（拓扑节点与边的语义裁决）：
 *     ① `business_dep → depends_on`（声明依赖）、`runtime_dep → invokes`（观测依赖）；
 *     ② 两类依赖落在**不同的边类型**上，不得互相覆盖或合并（TC-TOPO-3）；
 *     ③ 依赖端点不在作用域内时按 `dependency` 节点渲染；
 *   - openapi `getTopology`：`environment` 与 `node_type` 两个过滤；
 *   - console-views CV-18：返回期望态 + 观测态的**合集**。
 *
 * 用例编号：TC-TOPO-APP-1 ~ TC-TOPO-APP-12。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  TopologyAgentRow,
  TopologyCapabilityRow,
  TopologyDependencyRow,
  TopologyDeploymentRow,
  TopologyEnvironmentRow,
  TopologyProjectRow,
  TopologyRepository,
} from "../../src/application/observability/topology.repository";
import { GetTopologyUseCase } from "../../src/application/observability/topology.usecase";
import { FIXTURE, requestContext } from "../support/fakes";

const ENV_DEV = "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const ENV_PROD = "env_2K8QF3M5T7X9B1C3D5F7H9J2M4";
const AGENT_A = "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const AGENT_B = "agt_2K8QF3M5T7X9B1C3D5F7H9J2M4";
const AGENT_C = "agt_3L9RG4N6V8X0B2D4F6H8J0K2M4";
const VERSION_A = "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const VERSION_B = "agv_2K8QF3M5T7X9B1C3D5F7H9J2M4";
const CAP_A = "cap_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const CAP_B = "cap_2K8QF3M5T7X9B1C3D5F7H9J2M4";

/** 拓扑仓储的假实现。 */
class StubTopologyRepository implements TopologyRepository {
  readonly seen: {
    environment?: string;
    versionIds?: readonly string[];
    agentIds?: readonly string[];
  }[] = [];

  constructor(
    private readonly project: TopologyProjectRow | null = {
      id: FIXTURE.project_id,
      name: "platform",
      display_name: "智能体平台",
    },
    private readonly environments: readonly TopologyEnvironmentRow[] = [
      { id: ENV_DEV, name: "dev", display_name: null },
      { id: ENV_PROD, name: "prod", display_name: "生产" },
    ],
    private readonly deployments: readonly TopologyDeploymentRow[] = [
      {
        deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        environment_id: ENV_DEV,
        agent_id: AGENT_A,
        version_id: VERSION_A,
        version: "1.0.0",
        runtime_status: "online",
        agent_name: "reviewer",
        agent_display_name: null,
      },
      {
        deployment_id: "dep_2K8QF3M5T7X9B1C3D5F7H9J2M4",
        environment_id: ENV_PROD,
        agent_id: AGENT_B,
        version_id: VERSION_B,
        version: "2.1.0",
        runtime_status: "offline",
        agent_name: "summarizer",
        agent_display_name: "摘要助手",
      },
    ],
    private readonly capabilities: readonly TopologyCapabilityRow[] = [
      {
        id: CAP_A,
        agent_version_id: VERSION_A,
        name: "review",
        supports_stream: true,
        supports_async: false,
        dangerous: false,
      },
      {
        id: CAP_B,
        agent_version_id: VERSION_B,
        name: "summarize",
        supports_stream: false,
        supports_async: true,
        dangerous: true,
      },
    ],
    private readonly dependencies: readonly TopologyDependencyRow[] = [
      {
        id: "adp_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        source_agent_id: AGENT_A,
        source_capability: "review",
        target_agent_id: AGENT_B,
        target_capability: "summarize",
        kind: "business_dep",
        source: "manifest",
      },
      {
        id: "adp_2K8QF3M5T7X9B1C3D5F7H9J2M4",
        source_agent_id: AGENT_A,
        source_capability: null,
        target_agent_id: AGENT_C,
        target_capability: null,
        kind: "runtime_dep",
        source: "observed",
      },
    ],
    private readonly agents: readonly TopologyAgentRow[] = [
      { id: AGENT_A, name: "reviewer", display_name: null },
      { id: AGENT_B, name: "summarizer", display_name: "摘要助手" },
      { id: AGENT_C, name: "notifier", display_name: null },
    ],
  ) {}

  async findProject(ctx: RequestContext, projectId: string): Promise<TopologyProjectRow | null> {
    void ctx;
    void projectId;
    return this.project;
  }

  async listEnvironments(
    ctx: RequestContext,
    projectId: string,
    environmentId?: string,
  ): Promise<readonly TopologyEnvironmentRow[]> {
    void ctx;
    void projectId;
    this.seen.push({ environment: environmentId });
    if (environmentId === undefined) {
      return this.environments;
    }
    return this.environments.filter((environment) => environment.id === environmentId);
  }

  async listDeployments(
    ctx: RequestContext,
    projectId: string,
    environmentId?: string,
  ): Promise<readonly TopologyDeploymentRow[]> {
    void ctx;
    void projectId;
    this.seen.push({ environment: environmentId });
    if (environmentId === undefined) {
      return this.deployments;
    }
    return this.deployments.filter((deployment) => deployment.environment_id === environmentId);
  }

  async listCapabilities(
    ctx: RequestContext,
    versionIds: readonly string[],
  ): Promise<readonly TopologyCapabilityRow[]> {
    void ctx;
    this.seen.push({ versionIds });
    return this.capabilities.filter((capability) =>
      versionIds.includes(capability.agent_version_id),
    );
  }

  async listDependencies(
    ctx: RequestContext,
    projectId: string,
  ): Promise<readonly TopologyDependencyRow[]> {
    void ctx;
    void projectId;
    return this.dependencies;
  }

  async listAgents(
    ctx: RequestContext,
    agentIds: readonly string[],
  ): Promise<readonly TopologyAgentRow[]> {
    void ctx;
    this.seen.push({ agentIds });
    return this.agents.filter((agent) => agentIds.includes(agent.id));
  }
}

describe("拓扑图用例", () => {
  const ctx = requestContext();

  it("TC-TOPO-APP-1 节点覆盖 project / environment / agent / capability / dependency 五类", async () => {
    const useCase = new GetTopologyUseCase(new StubTopologyRepository());

    const topology = await useCase.execute({}, ctx);

    const types = new Set(topology.nodes.map((node) => node.type));
    expect(types).toEqual(new Set(["project", "environment", "agent", "capability", "dependency"]));
    expect(topology.nodes.find((node) => node.type === "project")?.label).toBe("智能体平台");
    expect(topology.nodes.find((node) => node.id === AGENT_B)?.label).toBe("摘要助手");
  });

  it("TC-TOPO-APP-2 business_dep → depends_on，runtime_dep → invokes（两类依赖不合并）", async () => {
    const useCase = new GetTopologyUseCase(new StubTopologyRepository());

    const topology = await useCase.execute({}, ctx);

    const declared = topology.edges.find((edge) => edge.id.includes("adp_01HZY"));
    const observed = topology.edges.find((edge) => edge.id.includes("adp_2K8Q"));
    expect(declared?.kind).toBe("depends_on");
    expect(declared?.source).toBe(AGENT_A);
    expect(declared?.target).toBe(AGENT_B);
    expect(declared?.label).toBe("review → summarize");
    expect(observed?.kind).toBe("invokes");
    expect(observed?.target).toBe(AGENT_C);
    // 两类依赖落在不同的边类型上——TC-TOPO-3 的「不得互相覆盖或合并」。
    expect(declared?.kind).not.toBe(observed?.kind);
  });

  it("TC-TOPO-APP-3 部署边是 deploys：项目→环境→智能体→能力", async () => {
    const useCase = new GetTopologyUseCase(new StubTopologyRepository());

    const topology = await useCase.execute({}, ctx);

    const projectToEnv = topology.edges.find(
      (edge) => edge.source === FIXTURE.project_id && edge.target === ENV_DEV,
    );
    const envToAgent = topology.edges.find(
      (edge) => edge.source === ENV_DEV && edge.target === AGENT_A,
    );
    const agentToCapability = topology.edges.find(
      (edge) => edge.source === AGENT_A && edge.target === CAP_A,
    );
    expect(projectToEnv?.kind).toBe("deploys");
    expect(envToAgent?.kind).toBe("deploys");
    expect(envToAgent?.label).toBe("1.0.0");
    expect(agentToCapability?.kind).toBe("deploys");
  });

  it("TC-TOPO-APP-4 node_type 过滤只留该类节点，并去掉端点已消失的边", async () => {
    const useCase = new GetTopologyUseCase(new StubTopologyRepository());

    const topology = await useCase.execute({ node_type: "agent" }, ctx);

    expect(topology.nodes.every((node) => node.type === "agent")).toBe(true);
    expect(topology.nodes.map((node) => node.id)).toEqual([AGENT_A, AGENT_B]);
    // 智能体 → 智能体的依赖边两端都还在，得以保留；
    // 指向环境 / 能力 / 外部依赖的边端点已消失，必须一起去掉（不能留悬空边）。
    expect(topology.edges.map((edge) => edge.kind)).toEqual(["depends_on"]);
    expect(topology.edges[0]?.source).toBe(AGENT_A);
    expect(topology.edges[0]?.target).toBe(AGENT_B);
  });

  it("TC-TOPO-APP-5 environment 过滤收窄部署，但不裁掉依赖边", async () => {
    const useCase = new GetTopologyUseCase(new StubTopologyRepository());

    const topology = await useCase.execute({ environment: ENV_DEV }, ctx);

    const agentNodes = topology.nodes.filter((node) => node.type === "agent");
    expect(agentNodes.map((node) => node.id)).toEqual([AGENT_A]);
    // 依赖是项目级事实：过滤环境不得让依赖消失。
    expect(topology.edges.some((edge) => edge.kind === "depends_on")).toBe(true);
    // 但不在该环境部署的依赖端点会退化成 dependency 节点。
    expect(topology.nodes.find((node) => node.id === AGENT_B)?.type).toBe("dependency");
  });

  it("TC-TOPO-APP-6 依赖端点不在作用域内 → 渲染成 dependency 节点", async () => {
    const useCase = new GetTopologyUseCase(new StubTopologyRepository());

    const topology = await useCase.execute({}, ctx);

    const external = topology.nodes.find((node) => node.id === AGENT_C);
    expect(external?.type).toBe("dependency");
    expect(external?.label).toBe("notifier");
  });

  it("TC-TOPO-APP-7 智能体节点的状态取作用域内最坏的运行态", async () => {
    const repository = new StubTopologyRepository(
      { id: FIXTURE.project_id, name: "platform", display_name: null },
      [{ id: ENV_DEV, name: "dev", display_name: null }],
      [
        {
          deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          environment_id: ENV_DEV,
          agent_id: AGENT_A,
          version_id: VERSION_A,
          version: "1.0.0",
          runtime_status: "online",
          agent_name: "reviewer",
          agent_display_name: null,
        },
        {
          deployment_id: "dep_2K8QF3M5T7X9B1C3D5F7H9J2M4",
          environment_id: ENV_DEV,
          agent_id: AGENT_A,
          version_id: VERSION_A,
          version: "1.0.0",
          runtime_status: "degraded",
          agent_name: "reviewer",
          agent_display_name: null,
        },
      ],
      [],
      [],
      [],
    );
    const useCase = new GetTopologyUseCase(repository);

    const topology = await useCase.execute({}, ctx);

    expect(topology.nodes.find((node) => node.id === AGENT_A)?.status).toBe("degraded");
  });

  it("TC-TOPO-APP-8 项目不存在 → 10004（不是静默返回空图）", async () => {
    const useCase = new GetTopologyUseCase(new StubTopologyRepository(null));

    await expect(useCase.execute({}, ctx)).rejects.toMatchObject({
      code: ERROR_CODES.NOT_FOUND,
    });
  });

  it("TC-TOPO-APP-9 能力节点带上能力标记（悬浮卡片的内容）", async () => {
    const useCase = new GetTopologyUseCase(new StubTopologyRepository());

    const topology = await useCase.execute({}, ctx);

    const capability = topology.nodes.find((node) => node.id === CAP_B);
    expect(capability?.metrics).toMatchObject({
      supports_stream: false,
      supports_async: true,
      dangerous: true,
    });
  });
  it("TC-TOPO-APP-10 同一版本上的多个能力都挂到该版本的部署上", async () => {
    const capabilityB = {
      id: "cap_4M6P8R0T2V4X6Y8Z0A2B4C6D8E",
      agent_version_id: VERSION_A,
      name: "explain",
      supports_stream: false,
      supports_async: false,
      dangerous: false,
    };
    const repository = new StubTopologyRepository(
      { id: FIXTURE.project_id, name: "platform", display_name: null },
      [{ id: ENV_DEV, name: "dev", display_name: null }],
      [
        {
          deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          environment_id: ENV_DEV,
          agent_id: AGENT_A,
          version_id: VERSION_A,
          version: "1.0.0",
          runtime_status: "online",
          agent_name: "reviewer",
          agent_display_name: null,
        },
      ],
      [
        {
          id: CAP_A,
          agent_version_id: VERSION_A,
          name: "review",
          supports_stream: true,
          supports_async: false,
          dangerous: false,
        },
        capabilityB,
      ],
      [],
      [],
    );
    const useCase = new GetTopologyUseCase(repository);

    const topology = await useCase.execute({}, ctx);

    // 一个版本挂多个能力 → 每个能力各有一条「智能体 → 能力」的部署边。
    const capabilityEdges = topology.edges.filter(
      (edge) => edge.kind === "deploys" && edge.source === AGENT_A,
    );
    expect(capabilityEdges.map((edge) => edge.target).sort()).toEqual(
      [CAP_A, capabilityB.id].sort(),
    );
  });

  it("TC-TOPO-APP-11 同一智能体同一版本在两个环境各部署一次 → 部署边只出现一次", async () => {
    const repository = new StubTopologyRepository(
      { id: FIXTURE.project_id, name: "platform", display_name: null },
      [
        { id: ENV_DEV, name: "dev", display_name: null },
        { id: ENV_PROD, name: "prod", display_name: "生产" },
      ],
      [
        {
          deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          environment_id: ENV_DEV,
          agent_id: AGENT_A,
          version_id: VERSION_A,
          version: "1.0.0",
          runtime_status: "online",
          agent_name: "reviewer",
          agent_display_name: null,
        },
        {
          deployment_id: "dep_2K8QF3M5T7X9B1C3D5F7H9J2M4",
          environment_id: ENV_PROD,
          agent_id: AGENT_A,
          version_id: VERSION_A,
          version: "1.0.0",
          runtime_status: "online",
          agent_name: "reviewer",
          agent_display_name: null,
        },
      ],
      [
        {
          id: CAP_A,
          agent_version_id: VERSION_A,
          name: "review",
          supports_stream: true,
          supports_async: false,
          dangerous: false,
        },
      ],
      [],
      [],
    );
    const useCase = new GetTopologyUseCase(repository);

    const topology = await useCase.execute({}, ctx);

    // 两条部署指向同一个「智能体 + 能力」——边 id 相同，只能有一条。
    const capabilityEdges = topology.edges.filter(
      (edge) => edge.source === AGENT_A && edge.target === CAP_A,
    );
    expect(capabilityEdges).toHaveLength(1);
  });

  it("TC-TOPO-APP-12 运行态不在闭集内 → 按 unknown 处理（不冒充 online）", async () => {
    const repository = new StubTopologyRepository(
      { id: FIXTURE.project_id, name: "platform", display_name: null },
      [{ id: ENV_DEV, name: "dev", display_name: null }],
      [
        {
          deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          environment_id: ENV_DEV,
          agent_id: AGENT_A,
          version_id: VERSION_A,
          version: "1.0.0",
          runtime_status: "broken",
          agent_name: "reviewer",
          agent_display_name: null,
        },
      ],
      [],
      [],
      [],
    );
    const useCase = new GetTopologyUseCase(repository);

    const topology = await useCase.execute({}, ctx);

    // 运行态是闭集外的值时既不能当成 online，也不能当成 offline——
    // 只能落到 unknown（「最坏」在没有可比值时是「不知道」）。
    expect(topology.nodes.find((node) => node.id === AGENT_A)?.status).toBe("unknown");
  });
});
