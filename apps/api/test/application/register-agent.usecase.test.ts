/**
 * 注册用例测试。
 *
 * ## 覆盖的契约测试编号
 *
 * | 编号            | 断言                                                        |
 * | --------------- | ----------------------------------------------------------- |
 * | `TC-REG-IDEM-1` | 同 agent + 同 version + 同 `manifest_hash` → 200 且 `idempotent=true`，不重发凭证明文 |
 * | `TC-REG-IDEM-2` | 同 version 不同 `manifest_hash` → `20002`（HTTP 409）        |
 * | `TC-IDEM-KEY-1` | 同 `Idempotency-Key` 不同 body → `10010`，且第二次未被执行   |
 * | `TC-REG-NAME-1` | 同租户重名（同名 agent 属于别的项目）→ `20005`               |
 * | `TC-REG-NAME-2` | 跨租户同名**允许**                                           |
 * | `TC-CRED-LEAK-1`| 凭证明文只回一次，幂等记录里**不含**凭证明文                |
 *
 * 规则 TS-20：用例编号与文件名一一对应，`it()` 标题必须含完整编号。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { RegisterAgentUseCase } from "../../src/application/registration/register-agent.usecase";
import { computeManifestHash } from "../../src/domain/registration/canonical-json";
import {
  FAKE_PLAINTEXT_KEY as PLAINTEXT_KEY,
  FakeAuditSink,
  FakeCredentialIssuer,
  FakeHealthProber,
  FakeIdempotencyStore,
  FakeRegistrationRepository,
  FIXTURE,
  requestContext,
  validManifest,
  withAgentVersion,
} from "../support/fakes";

const OPTIONS = {
  credentialTtlSeconds: 7776000,
  idempotencyTtlSeconds: 86400,
  probeTimeoutMs: 3000,
};

interface Harness {
  readonly useCase: RegisterAgentUseCase;
  readonly repository: FakeRegistrationRepository;
  readonly idempotency: FakeIdempotencyStore;
  readonly issuer: FakeCredentialIssuer;
  readonly prober: FakeHealthProber;
  readonly audit: FakeAuditSink;
}

function harness(options: Partial<typeof OPTIONS> = {}): Harness {
  const repository = new FakeRegistrationRepository();
  const idempotency = new FakeIdempotencyStore();
  const issuer = new FakeCredentialIssuer();
  const prober = new FakeHealthProber();
  const audit = new FakeAuditSink();
  const useCase = new RegisterAgentUseCase(repository, idempotency, issuer, prober, audit, {
    ...OPTIONS,
    ...options,
  });
  return { useCase, repository, idempotency, issuer, prober, audit };
}

const CTX = requestContext();

describe("TC-REG-IDEM-1 同 agent + 同 version + 同 manifest_hash → 幂等命中", () => {
  it("返回 200 语义（http_status=200）、idempotent=true，且不重发凭证明文", async () => {
    const h = harness();
    const manifest = validManifest();
    const manifestHash = computeManifestHash(manifest);

    h.repository.agent = { agent_id: FIXTURE.agent_id, name: "reviewer" };
    h.repository.deployed = true;
    h.repository.environment = { environment_id: FIXTURE.environment_id, name: "dev" };
    h.repository.version = {
      version_id: FIXTURE.version_id,
      version: "1.0.0",
      manifest_hash: manifestHash,
      deployments: [
        {
          deployment_id: FIXTURE.deployment_id,
          environment_id: FIXTURE.environment_id,
          instance_id: FIXTURE.instance_id,
        },
      ],
    };

    const result = await h.useCase.execute({ manifest }, CTX);

    expect(result.kind).toBe("registered");
    if (result.kind !== "registered") {
      return;
    }
    expect(result.http_status).toBe(200);
    expect(result.idempotent).toBe(true);
    expect(result.agent_id).toBe(FIXTURE.agent_id);
    expect(result.version_id).toBe(FIXTURE.version_id);
    expect(result.deployment_id).toBe(FIXTURE.deployment_id);
    expect(result.instance_id).toBe(FIXTURE.instance_id);
    // 幂等命中**不再签发**凭证（明文不重复下发）。
    expect(result.credential).toBeUndefined();
    expect(h.issuer.issueCount).toBe(0);
    expect(h.repository.persistCount).toBe(0);
  });
});

describe("TC-REG-IDEM-2 同 version 不同 manifest_hash → 20002", () => {
  it("抛 20002 AGENT_VERSION_EXISTS，details 带 agent_id / version / manifest_hash", async () => {
    const h = harness();
    const manifest = validManifest();
    h.repository.agent = { agent_id: FIXTURE.agent_id, name: "reviewer" };
    h.repository.deployed = true;
    h.repository.environment = { environment_id: FIXTURE.environment_id, name: "dev" };
    h.repository.version = {
      version_id: FIXTURE.version_id,
      version: "1.0.0",
      manifest_hash: "a-different-hash",
      deployments: [
        {
          deployment_id: FIXTURE.deployment_id,
          environment_id: FIXTURE.environment_id,
          instance_id: FIXTURE.instance_id,
        },
      ],
    };

    try {
      await h.useCase.execute({ manifest }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; details: Record<string, unknown> };
      expect(platformError.code).toBe(ERROR_CODES.AGENT_VERSION_EXISTS);
      expect(platformError.details["agent_id"]).toBe(FIXTURE.agent_id);
      expect(platformError.details["version"]).toBe("1.0.0");
      expect(platformError.details["manifest_hash"]).toBe(computeManifestHash(manifest));
    }
    expect(h.repository.persistCount).toBe(0);
  });
});

describe("TC-REG-NAME-1 同租户重名 → 20005", () => {
  it("同名 agent 属于别的项目 → 20005，details 带 name 与 existing_agent_id", async () => {
    const h = harness();
    h.repository.agent = { agent_id: FIXTURE.agent_id, name: "reviewer" };
    h.repository.deployed = false;

    try {
      await h.useCase.execute({ manifest: validManifest() }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; details: Record<string, unknown> };
      expect(platformError.code).toBe(ERROR_CODES.AGENT_NAME_CONFLICT);
      expect(platformError.details["name"]).toBe("reviewer");
      expect(platformError.details["existing_agent_id"]).toBe(FIXTURE.agent_id);
    }
    expect(h.repository.persistCount).toBe(0);
  });
});

describe("TC-REG-NAME-2 跨租户同名 → 允许", () => {
  it("别的租户的同名 agent 不可见（RLS 隐藏）→ 正常创建", async () => {
    const h = harness();
    // 仓储查不到同名条目 —— 这正是"跨租户不可见"的语义。
    h.repository.agent = null;

    const result = await h.useCase.execute({ manifest: validManifest() }, CTX);

    expect(result.kind).toBe("registered");
    if (result.kind !== "registered") {
      return;
    }
    expect(result.http_status).toBe(201);
    expect(result.idempotent).toBe(false);
    expect(h.repository.persistCount).toBe(1);
  });
});

describe("TC-IDEM-KEY-1 同 Idempotency-Key 不同 body → 10010", () => {
  it("抛 10010，details 带 idempotency_key，且第二次请求未被执行", async () => {
    const h = harness();
    await h.idempotency.save(CTX, {
      idempotency_key: "k-1",
      request_hash: "hash-of-another-body",
      response_status: 201,
      response_data: { agent_id: FIXTURE.agent_id },
      expires_at: "2099-01-01T00:00:00.000Z",
    });

    try {
      await h.useCase.execute({ manifest: validManifest(), idempotency_key: "k-1" }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; details: Record<string, unknown> };
      expect(platformError.code).toBe(ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT);
      expect(platformError.details["idempotency_key"]).toBe("k-1");
    }
    // 副作用计数不变：第二次请求**未被执行**。
    expect(h.repository.persistCount).toBe(0);
    expect(h.issuer.issueCount).toBe(0);
  });
});

describe("TC-CRED-LEAK-1 凭证明文只回一次", () => {
  it("首次注册返回一次性明文；幂等记录里不含凭证明文", async () => {
    const h = harness();
    const result = await h.useCase.execute(
      { manifest: validManifest(), idempotency_key: "k-1" },
      CTX,
    );

    expect(result.kind).toBe("registered");
    if (result.kind !== "registered") {
      return;
    }
    expect(result.credential?.key).toBeDefined();
    expect(result.http_status).toBe(201);

    const saved = h.idempotency.saved.get(`${CTX.tenant_id}/${CTX.project_id}/k-1`);
    expect(saved).toBeDefined();
    expect(JSON.stringify(saved?.response_data)).not.toContain(PLAINTEXT_KEY);
    expect(saved?.response_data).not.toHaveProperty("credential");
  });

  it("带同一 Idempotency-Key 重放 → 回放首次结果但**不重发**明文", async () => {
    const h = harness();
    const first = await h.useCase.execute(
      { manifest: validManifest(), idempotency_key: "k-1" },
      CTX,
    );
    expect(first.kind).toBe("registered");

    const replay = await h.useCase.execute(
      { manifest: validManifest(), idempotency_key: "k-1" },
      CTX,
    );

    expect(replay.kind).toBe("registered");
    if (replay.kind !== "registered") {
      return;
    }
    expect(replay.credential).toBeUndefined();
    expect(replay.http_status).toBe(200);
    expect(replay.idempotent).toBe(true);
    // 第二次没有再落库、没有再签发。
    expect(h.repository.persistCount).toBe(1);
    expect(h.issuer.issueCount).toBe(1);
  });

  it("幂等记录里 response_data 为 null → 视为冲突（不返回半截结果）", async () => {
    const h = harness();
    await h.idempotency.save(CTX, {
      idempotency_key: "k-2",
      request_hash: computeManifestHash({
        manifest: validManifest(),
        dry_run: false,
      }),
      response_status: 201,
      response_data: null,
      expires_at: "2099-01-01T00:00:00.000Z",
    });
    await expect(
      h.useCase.execute({ manifest: validManifest(), idempotency_key: "k-2" }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT });
  });
});

describe("注册主流程", () => {
  it("首次注册：落库 → registering → 健康检查 → enabled → 登记实例 → 写审计", async () => {
    const h = harness();
    const result = await h.useCase.execute({ manifest: validManifest() }, CTX);

    expect(result.kind).toBe("registered");
    if (result.kind !== "registered") {
      return;
    }
    expect(result.http_status).toBe(201);
    expect(result.status).toBe("enabled");
    expect(result.idempotent).toBe(false);
    expect(result.credential?.type).toBe("api_key");

    expect(h.repository.statusHistory).toEqual(["registering", "enabled"]);
    expect(h.repository.registerInstanceCount).toBe(1);
    expect(h.prober.probeCount).toBe(1);
    expect(h.prober.lastTarget?.base_url).toBe("http://agent.internal.example.com");
    expect(h.prober.lastTarget?.health_path).toBe("/v1/health");
    expect(h.audit.events).toHaveLength(1);
    expect(h.audit.events[0]?.event.action).toBe("agent.register");
    // 没带 Idempotency-Key 就不落幂等记录。
    expect(h.idempotency.saveCount).toBe(0);
  });

  it("落库内容：能力派生索引、依赖边、入向凭证（只存指纹）", async () => {
    const h = harness();
    await h.useCase.execute({ manifest: validManifest() }, CTX);
    const persisted = h.repository.lastPersist;
    expect(persisted).toBeDefined();
    expect(persisted?.capabilities).toHaveLength(1);
    expect(persisted?.capabilities[0]?.name).toBe("review");
    expect(persisted?.credential.key_hash).toBeDefined();
    expect(persisted?.credential.key_lookup).toBeDefined();
    // 落库行里**没有**明文（`key_prefix` 是展示用前缀，允许存）。
    expect(JSON.stringify(persisted)).not.toContain(PLAINTEXT_KEY);
    expect(persisted?.credential.key_prefix).toBe("ak_test_ab12");
  });

  it("健康检查失败 → 退回 draft + 20008，响应不含凭证明文", async () => {
    const h = harness();
    const prober = new FakeHealthProber({
      healthy: false,
      status: 503,
      latency_ms: 12,
      detail: "upstream_status_503",
    });
    const useCase = new RegisterAgentUseCase(
      h.repository,
      h.idempotency,
      h.issuer,
      prober,
      h.audit,
      OPTIONS,
    );

    try {
      await useCase.execute({ manifest: validManifest() }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; details: Record<string, unknown> };
      expect(platformError.code).toBe(ERROR_CODES.HEALTH_CHECK_FAILED);
      expect(platformError.details["health_path"]).toBe("/v1/health");
      expect(platformError.details["upstream_status"]).toBe(503);
      expect(platformError.details["reason"]).toBe("upstream_status_503");
    }
    expect(h.repository.statusHistory).toEqual(["registering", "draft"]);
    expect(h.repository.registerInstanceCount).toBe(0);
    expect(h.audit.events[0]?.event.action).toBe("agent.register_failed");
  });

  it("Manifest 非法 → 20001，不落库", async () => {
    const h = harness();
    const manifest = validManifest();
    (manifest["agent"] as Record<string, unknown>)["name"] = "";
    await expect(h.useCase.execute({ manifest }, CTX)).rejects.toMatchObject({
      code: ERROR_CODES.MANIFEST_INVALID,
    });
    expect(h.repository.persistCount).toBe(0);
  });

  it("依赖的智能体未注册 → 20017", async () => {
    const h = harness();
    const manifest = validManifest({
      dependencies: [{ agent_name: "upstream", capability: "fetch" }],
    });
    try {
      await h.useCase.execute({ manifest }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; details: Record<string, unknown> };
      expect(platformError.code).toBe(ERROR_CODES.DEPENDENCY_INVALID);
      expect(platformError.details["index"]).toBe(0);
      expect(Array.isArray(platformError.details["errors"])).toBe(true);
    }
    expect(h.repository.persistCount).toBe(0);
  });

  it("依赖的智能体未声明该能力 → 20017", async () => {
    const h = harness();
    h.repository.dependencyTargets.set("upstream", {
      agent_id: FIXTURE.agent_id,
      capabilities: ["other"],
    });
    const manifest = validManifest({
      dependencies: [{ agent_name: "upstream", capability: "fetch" }],
    });
    await expect(h.useCase.execute({ manifest }, CTX)).rejects.toMatchObject({
      code: ERROR_CODES.DEPENDENCY_INVALID,
    });
  });

  it("依赖校验通过 → 依赖边落库", async () => {
    const h = harness();
    h.repository.dependencyTargets.set("upstream", {
      agent_id: FIXTURE.agent_id,
      capabilities: ["fetch"],
    });
    const manifest = validManifest({
      dependencies: [{ agent_name: "upstream", capability: "fetch" }],
    });
    await h.useCase.execute({ manifest }, CTX);
    expect(h.repository.lastPersist?.dependencies).toHaveLength(1);
    expect(h.repository.lastPersist?.dependencies[0]?.target_capability).toBe("fetch");
  });
});

describe("dry_run", () => {
  it("合法 Manifest → valid=true 且不落库", async () => {
    const h = harness();
    const result = await h.useCase.execute({ manifest: validManifest(), dry_run: true }, CTX);
    expect(result.kind).toBe("dry_run");
    if (result.kind !== "dry_run") {
      return;
    }
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(h.repository.persistCount).toBe(0);
    expect(h.prober.probeCount).toBe(0);
  });

  it("非法 Manifest → valid=false + errors[]", async () => {
    const h = harness();
    const result = await h.useCase.execute(
      { manifest: { schema_version: "9.9" }, dry_run: true },
      CTX,
    );
    expect(result.kind).toBe("dry_run");
    if (result.kind !== "dry_run") {
      return;
    }
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("名称冲突 → valid=false + 冲突错误（20005）", async () => {
    const h = harness();
    h.repository.agent = { agent_id: FIXTURE.agent_id, name: "reviewer" };
    h.repository.deployed = false;
    const result = await h.useCase.execute({ manifest: validManifest(), dry_run: true }, CTX);
    expect(result.kind).toBe("dry_run");
    if (result.kind !== "dry_run") {
      return;
    }
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.code).toBe(ERROR_CODES.AGENT_NAME_CONFLICT);
  });

  it("版本冲突 → valid=false + 冲突错误（20002）", async () => {
    const h = harness();
    h.repository.agent = { agent_id: FIXTURE.agent_id, name: "reviewer" };
    h.repository.deployed = true;
    h.repository.environment = { environment_id: FIXTURE.environment_id, name: "dev" };
    h.repository.version = {
      version_id: FIXTURE.version_id,
      version: "1.0.0",
      manifest_hash: "different",
      deployments: [
        {
          deployment_id: FIXTURE.deployment_id,
          environment_id: FIXTURE.environment_id,
          instance_id: FIXTURE.instance_id,
        },
      ],
    };
    const result = await h.useCase.execute({ manifest: validManifest(), dry_run: true }, CTX);
    expect(result.kind).toBe("dry_run");
    if (result.kind !== "dry_run") {
      return;
    }
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.code).toBe(ERROR_CODES.AGENT_VERSION_EXISTS);
  });

  it("依赖缺失 → valid=false + 20017", async () => {
    const h = harness();
    const manifest = validManifest({
      dependencies: [{ agent_name: "upstream", capability: "fetch" }],
    });
    const result = await h.useCase.execute({ manifest, dry_run: true }, CTX);
    expect(result.kind).toBe("dry_run");
    if (result.kind !== "dry_run") {
      return;
    }
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.code).toBe(ERROR_CODES.DEPENDENCY_INVALID);
  });

  it("幂等命中（版本与部署都在）→ valid=true", async () => {
    const h = harness();
    const manifest = validManifest();
    h.repository.agent = { agent_id: FIXTURE.agent_id, name: "reviewer" };
    h.repository.deployed = true;
    h.repository.environment = { environment_id: FIXTURE.environment_id, name: "dev" };
    h.repository.version = {
      version_id: FIXTURE.version_id,
      version: "1.0.0",
      manifest_hash: computeManifestHash(manifest),
      deployments: [
        {
          deployment_id: FIXTURE.deployment_id,
          environment_id: FIXTURE.environment_id,
          instance_id: FIXTURE.instance_id,
        },
      ],
    };
    const result = await h.useCase.execute({ manifest, dry_run: true }, CTX);
    expect(result.kind).toBe("dry_run");
    if (result.kind !== "dry_run") {
      return;
    }
    expect(result.valid).toBe(true);
  });
});

describe("版本复用（幂等命中但目标环境还没有部署）", () => {
  it("同版本同 hash 但环境不同 → 复用版本行，只新建部署", async () => {
    const h = harness();
    const manifest = validManifest();
    h.repository.agent = { agent_id: FIXTURE.agent_id, name: "reviewer" };
    h.repository.deployed = true;
    h.repository.environment = { environment_id: FIXTURE.environment_id, name: "dev" };
    h.repository.version = {
      version_id: FIXTURE.version_id,
      version: "1.0.0",
      manifest_hash: computeManifestHash(manifest),
      deployments: [
        {
          deployment_id: FIXTURE.deployment_id,
          environment_id: FIXTURE.other_project_id,
          instance_id: FIXTURE.instance_id,
        },
      ],
    };

    const result = await h.useCase.execute({ manifest }, CTX);
    expect(result.kind).toBe("registered");
    expect(h.repository.lastPersist?.version.reuse_version).toBe(true);
    expect(h.repository.lastPersist?.version.version_id).toBe(FIXTURE.version_id);
  });

  it("版本号变了 → 复用目录条目，新建版本行", async () => {
    const h = harness();
    h.repository.agent = { agent_id: FIXTURE.agent_id, name: "reviewer" };
    h.repository.deployed = true;
    const manifest = withAgentVersion(validManifest(), "2.0.0");
    const result = await h.useCase.execute({ manifest }, CTX);
    expect(result.kind).toBe("registered");
    expect(h.repository.lastPersist?.create_agent).toBe(false);
    expect(h.repository.lastPersist?.version.reuse_version).toBe(false);
    expect(h.repository.lastPersist?.version.version).toBe("2.0.0");
  });
});
