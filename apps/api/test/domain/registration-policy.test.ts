/**
 * 注册判定（纯函数）的单元测试。
 *
 * 每个分支对应一条已登记的裁决或契约测试编号：
 *   ① 新建                    —— 首次注册
 *   ② 名称冲突                —— TC-REG-NAME-1（跨项目同名）
 *   ③ 复用目录条目建新版本    —— C-06（agents 是租户级目录对象）
 *   ④ 幂等命中                —— TC-REG-IDEM-1
 *   ⑤ 版本冲突                —— TC-REG-IDEM-2
 */

import { decideRegistration } from "../../src/domain/registration/registration-policy";

const AGENT = { agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8", name: "reviewer" };

describe("decideRegistration", () => {
  it("① 同名 agent 不存在 → 新建", () => {
    const decision = decideRegistration({
      name: "reviewer",
      version: "1.0.0",
      manifest_hash: "h1",
      existingAgent: null,
      deployedInProject: false,
      existingVersion: null,
    });
    expect(decision.kind).toBe("create_agent");
  });

  it("② 同名 agent 属于别的项目 → 名称冲突", () => {
    const decision = decideRegistration({
      name: "reviewer",
      version: "1.0.0",
      manifest_hash: "h1",
      existingAgent: AGENT,
      deployedInProject: false,
      existingVersion: null,
    });
    expect(decision.kind).toBe("name_conflict");
    if (decision.kind === "name_conflict") {
      expect(decision.name).toBe("reviewer");
      expect(decision.existing_agent_id).toBe(AGENT.agent_id);
    }
  });

  it("③ 同项目同名但版本是新的 → 复用目录条目，新建版本", () => {
    const decision = decideRegistration({
      name: "reviewer",
      version: "2.0.0",
      manifest_hash: "h2",
      existingAgent: AGENT,
      deployedInProject: true,
      existingVersion: null,
    });
    expect(decision.kind).toBe("create_version");
    if (decision.kind === "create_version") {
      expect(decision.agent_id).toBe(AGENT.agent_id);
    }
  });

  it("④ 同版本同 hash → 幂等命中，并带回既有 id", () => {
    const decision = decideRegistration({
      name: "reviewer",
      version: "1.0.0",
      manifest_hash: "h1",
      existingAgent: AGENT,
      deployedInProject: true,
      existingVersion: {
        version_id: "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        version: "1.0.0",
        manifest_hash: "h1",
        deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        instance_id: "inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        environment_id: "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      },
    });
    expect(decision.kind).toBe("idempotent");
    if (decision.kind === "idempotent") {
      expect(decision.agent_id).toBe(AGENT.agent_id);
      expect(decision.version_id).toBe("agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(decision.deployment_id).toBe("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(decision.instance_id).toBe("inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(decision.environment_id).toBe("env_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
    }
  });

  it("④ 幂等命中时缺少 deployment / instance 不影响判定", () => {
    const decision = decideRegistration({
      name: "reviewer",
      version: "1.0.0",
      manifest_hash: "h1",
      existingAgent: AGENT,
      deployedInProject: true,
      existingVersion: {
        version_id: "agv_x",
        version: "1.0.0",
        manifest_hash: "h1",
      },
    });
    expect(decision.kind).toBe("idempotent");
    if (decision.kind === "idempotent") {
      expect(decision.deployment_id).toBeUndefined();
      expect(decision.instance_id).toBeUndefined();
    }
  });

  it("⑤ 同版本不同 hash → 版本冲突", () => {
    const decision = decideRegistration({
      name: "reviewer",
      version: "1.0.0",
      manifest_hash: "h2",
      existingAgent: AGENT,
      deployedInProject: true,
      existingVersion: {
        version_id: "agv_x",
        version: "1.0.0",
        manifest_hash: "h1",
      },
    });
    expect(decision.kind).toBe("version_conflict");
    if (decision.kind === "version_conflict") {
      expect(decision.agent_id).toBe(AGENT.agent_id);
      expect(decision.version).toBe("1.0.0");
      expect(decision.manifest_hash).toBe("h2");
    }
  });
});
