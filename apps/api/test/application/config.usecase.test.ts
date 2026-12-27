/**
 * 配置作用域解析与配置读写用例 —— **应用层**（不含 SQL、不含 NestJS 装饰器）。
 *
 * 覆盖的契约：
 *   - `docs/conflict-ledger.md` **C-144**（配置视图锚定在部署上；多部署必须显式指定；
 *     写侧用 `If-Match` 做乐观并发闸门）；
 *   - `docs/security/secrets-config.md` §1 / §2（6 层继承与合并）、§6（ETag 与增量拉取）；
 *   - `docs/contracts/api-index.md` AI-02 / AI-24 / AI-32（归属反查、B 类空串语义）；
 *   - `docs/platform/audit-events.md` §5（`config.update` 是闭集内的动作名）。
 *
 * ## 这一族测的是"**哪个部署**"，不是"**哪一层**"
 *
 * 合并算法本身是纯函数（另一族 `TC-CONFIG-DOM-*`）。这一族测的是两件更容易出错的事：
 *   ① **锚点**：同一个智能体在 dev 与 prod 各有一条部署，两条部署的部署层配置**互不相同**，
 *      路径里又没有部署——"这个智能体的配置"必须有唯一的答案（C-144）；
 *   ② **可见范围**：智能体是租户级目录对象（C-06），一个只在 A 项目有权限的用户
 *      绝不能通过这个端点读到 B 项目的部署层配置。
 *
 * 用例编号：TC-CONFIG-APP-1 ~ TC-CONFIG-APP-23。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { AgentConfigScopeResolver } from "../../src/application/config/config-scope";
import { GetAgentConfigUseCase } from "../../src/application/config/config-view.usecase";
import { PutAgentConfigUseCase } from "../../src/application/config/config-write.usecase";
import {
  FakeConfigRepository,
  FIXTURE,
  configDeployment,
  configRow,
  requestContext,
} from "../support/fakes";

/** 用户主体（有项目上下文）。 */
const USER_CTX: RequestContext = requestContext();

/** 机器主体（智能体自己；B 类路径没有项目上下文，AI-24）。 */
const AGENT_CTX: RequestContext = requestContext({
  principal_type: "agent",
  project_id: "",
  roles: [],
});

/** 装配一套仓储 + 解析器 + 用例。 */
function build(): {
  repository: FakeConfigRepository;
  scopes: AgentConfigScopeResolver;
  view: GetAgentConfigUseCase;
  put: PutAgentConfigUseCase;
} {
  const repository = new FakeConfigRepository();
  const scopes = new AgentConfigScopeResolver(repository);
  const view = new GetAgentConfigUseCase(repository, scopes);
  const put = new PutAgentConfigUseCase(repository, scopes, view);
  return { repository, scopes, view, put };
}

describe("配置作用域的解析", () => {
  it("TC-CONFIG-APP-1 显式给出 deployment_id → 锚定到那一条部署", async () => {
    const { repository, view } = build();
    repository.deployments = [configDeployment()];

    const result = await view.execute(
      { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id },
      USER_CTX,
    );

    expect(result.view.scope).toBe("deployment");
    expect(result.view.scope_id).toBe(FIXTURE.deployment_id);
  });

  it("TC-CONFIG-APP-2 指定的部署不存在 → 404（10004）", async () => {
    const { repository, view } = build();
    repository.deployments = [];

    await expect(
      view.execute({ agent_id: FIXTURE.agent_id, deployment_id: "dep_missing" }, USER_CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
  });

  it("TC-CONFIG-APP-3 有多条部署且未指定 → 10001 + details.field = deployment_id", async () => {
    const { repository, view } = build();
    repository.deployments = [
      configDeployment(),
      configDeployment({ deployment_id: "dep_second", environment_id: "env_second" }),
    ];

    await expect(view.execute({ agent_id: FIXTURE.agent_id }, USER_CTX)).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_PARAM,
      details: { field: "deployment_id" },
    });
  });

  it("TC-CONFIG-APP-4 该智能体没有任何部署 → scope = agent，且只合并 platform + tenant 两层", async () => {
    const { repository, view } = build();
    repository.deployments = [];
    repository.items = [
      configRow("platform", "platform", "mode", "fast"),
      configRow("tenant", FIXTURE.tenant_id, "mode", "normal"),
    ];

    const result = await view.execute({ agent_id: FIXTURE.agent_id }, USER_CTX);

    expect(result.view.scope).toBe("agent");
    expect(result.view.scope_id).toBe(FIXTURE.agent_id);
    // 两层都在，其余四层**根本没有参与**（没有部署就没有项目 / 环境 / 部署 / 实例层）。
    expect(result.view.items).toEqual({ mode: "normal" });
    expect(repository.listCalls[0]).toHaveLength(2);
  });

  it("TC-CONFIG-APP-5 六层作用域在**一次**读取里取回，实例层按 id 升序", async () => {
    const { repository, view } = build();
    repository.deployments = [configDeployment()];
    repository.instances = ["inst_b", "inst_a"];

    await view.execute({ agent_id: FIXTURE.agent_id }, USER_CTX);

    const scopes = repository.listCalls[0] ?? [];
    expect(scopes.map((scope) => scope.scope_type)).toEqual([
      "platform",
      "tenant",
      "project",
      "environment",
      "deployment",
      "instance",
      "instance",
    ]);
    // 实例层顺序固定（升序），否则同一份配置会算出两个不同的 ETag。
    expect(scopes[5]?.scope_id).toBe("inst_a");
    expect(scopes[6]?.scope_id).toBe("inst_b");
    expect(repository.listCalls).toHaveLength(1);
  });

  it("TC-CONFIG-APP-6 视图的 version 是参与行的版本合计，updated_at 取最近一次", async () => {
    const { repository, view } = build();
    repository.deployments = [configDeployment()];
    repository.items = [
      configRow("platform", "platform", "a", 1, 2),
      configRow("deployment", FIXTURE.deployment_id, "b", 2, 3),
    ];

    const result = await view.execute({ agent_id: FIXTURE.agent_id }, USER_CTX);

    expect(result.view.version).toBe(5);
    expect(result.view.updated_at).toBe("2026-12-27T00:00:00.000Z");
  });

  it("TC-CONFIG-APP-7 没有任何配置项时不返回 updated_at（不是空串，也不是现在）", async () => {
    const { repository, view } = build();
    repository.deployments = [configDeployment()];

    const result = await view.execute({ agent_id: FIXTURE.agent_id }, USER_CTX);

    expect(result.view.items).toEqual({});
    expect(result.view.version).toBe(0);
    expect(result.view.updated_at).toBeUndefined();
  });

  it("TC-CONFIG-APP-8 用户主体按项目过滤部署（不得看到别的项目的部署）", async () => {
    const { repository, view } = build();
    repository.deployments = [
      configDeployment(),
      configDeployment({ deployment_id: "dep_other", project_id: FIXTURE.other_project_id }),
    ];

    await view.execute({ agent_id: FIXTURE.agent_id }, USER_CTX);

    expect(repository.projectFilters).toEqual([FIXTURE.project_id]);
  });

  it("TC-CONFIG-APP-9 机器主体不做项目过滤（它没有项目上下文，AI-24）", async () => {
    const { repository, view } = build();
    repository.deployments = [configDeployment()];

    await view.execute({ agent_id: FIXTURE.agent_id }, AGENT_CTX);

    // `undefined` = 不过滤；**不用空串**表示"不过滤"（空串是 fail-closed 的"命中 0 行"）。
    expect(repository.projectFilters).toEqual([undefined]);
  });

  it("TC-CONFIG-APP-10 显式指定了别的项目的部署 → 403（40001）", async () => {
    const { repository, view } = build();
    repository.deployments = [
      configDeployment({ deployment_id: "dep_other", project_id: FIXTURE.other_project_id }),
    ];

    await expect(
      view.execute({ agent_id: FIXTURE.agent_id, deployment_id: "dep_other" }, USER_CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.PROJECT_FORBIDDEN });
  });
});

describe("配置的归属反查（Guard 之前）", () => {
  it("TC-CONFIG-APP-11 用户主体 → 可见部署所在的项目 id", async () => {
    const { repository, scopes } = build();
    repository.memberDeployments = [configDeployment()];

    await expect(scopes.resolveProject(USER_CTX, FIXTURE.agent_id)).resolves.toBe(
      FIXTURE.project_id,
    );
  });

  it("TC-CONFIG-APP-12 机器主体 → 空串（它没有项目上下文，也跳过 RBAC）", async () => {
    const { scopes } = build();

    await expect(scopes.resolveProject(AGENT_CTX, FIXTURE.agent_id)).resolves.toBe("");
  });

  it("TC-CONFIG-APP-13 智能体存在但我不是它所在项目的成员 → 403（不得用 404 掩盖越权）", async () => {
    const { repository, scopes } = build();
    repository.memberDeployments = [];
    repository.deployments = [configDeployment()];

    await expect(scopes.resolveProject(USER_CTX, FIXTURE.agent_id)).rejects.toMatchObject({
      code: ERROR_CODES.PROJECT_FORBIDDEN,
    });
  });

  it("TC-CONFIG-APP-14 智能体压根没有部署 → 404（10004）", async () => {
    const { repository, scopes } = build();
    repository.memberDeployments = [];
    repository.deployments = [];

    await expect(scopes.resolveProject(USER_CTX, FIXTURE.agent_id)).rejects.toMatchObject({
      code: ERROR_CODES.NOT_FOUND,
    });
  });

  it("TC-CONFIG-APP-15 智能体分布在多个项目 → 10001（项目上下文定不下来）", async () => {
    const { repository, scopes } = build();
    repository.memberDeployments = [
      configDeployment(),
      configDeployment({ deployment_id: "dep_second", project_id: FIXTURE.other_project_id }),
    ];

    await expect(scopes.resolveProject(USER_CTX, FIXTURE.agent_id)).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_PARAM,
      details: { field: "deployment_id" },
    });
  });

  it("TC-CONFIG-APP-16 显式指定部署但不是它 → 404；存在但无成员身份 → 403", async () => {
    const { repository, scopes } = build();
    repository.memberDeployments = [];
    repository.deployments = [configDeployment()];

    // 部署存在，但我不是成员 → 403（不是 404）。
    await expect(
      scopes.resolveProject(USER_CTX, FIXTURE.agent_id, FIXTURE.deployment_id),
    ).rejects.toMatchObject({ code: ERROR_CODES.PROJECT_FORBIDDEN });

    // 部署压根不存在 → 404。
    await expect(
      scopes.resolveProject(USER_CTX, FIXTURE.agent_id, "dep_missing"),
    ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
  });
});

describe("配置写入", () => {
  it("TC-CONFIG-APP-17 写入的是**部署层**，且只写**提交上来的键**", async () => {
    const { repository, put } = build();
    repository.deployments = [configDeployment()];
    repository.items = [configRow("deployment", FIXTURE.deployment_id, "keep_me", "原值", 1)];

    await put.execute(
      {
        agent_id: FIXTURE.agent_id,
        items: { timeout_ms: 5000 },
      },
      USER_CTX,
    );

    expect(repository.writes).toHaveLength(1);
    expect(repository.writes[0]?.deployment_id).toBe(FIXTURE.deployment_id);
    expect(repository.writes[0]?.items).toEqual({ timeout_ms: 5000 });
    // 没提交的键**不动**——配置是共享的，整替换会抹掉别人刚写的键。
    expect(repository.items.find((row) => row.key === "keep_me")?.value_json).toBe("原值");
  });

  it("TC-CONFIG-APP-18 审计详情只写键名，不写值（值里可能有 secret:// 引用）", async () => {
    const { repository, put } = build();
    repository.deployments = [configDeployment()];

    await put.execute(
      {
        agent_id: FIXTURE.agent_id,
        items: { token: "secret://tenant/k1", timeout_ms: 5000 },
      },
      USER_CTX,
    );

    const audit = repository.writes[0]?.audit;
    expect(audit?.action).toBe("config.update");
    expect(audit?.resource_type).toBe("config");
    expect(audit?.resource_id).toBe(FIXTURE.deployment_id);
    expect(audit?.detail?.["changed_fields"]).toEqual(["timeout_ms", "token"]);
    // **值**一个字都不许进审计详情。
    expect(JSON.stringify(audit?.detail)).not.toContain("secret://");
  });

  it("TC-CONFIG-APP-19 写入同时产生 config.updated 事件（聚合到部署）", async () => {
    const { repository, put } = build();
    repository.deployments = [configDeployment()];

    await put.execute({ agent_id: FIXTURE.agent_id, items: { timeout_ms: 5000 } }, USER_CTX);

    const outbox = repository.writes[0]?.outbox;
    expect(outbox?.event_type).toBe("config.updated");
    expect(outbox?.aggregate_type).toBe("deployment");
    expect(outbox?.aggregate_id).toBe(FIXTURE.deployment_id);
    expect(outbox?.payload["changed_fields"]).toEqual(["timeout_ms"]);
  });

  it("TC-CONFIG-APP-20 If-Match 与当前 ETag 不符 → 409（10005），且**不写**任何东西", async () => {
    const { repository, put } = build();
    repository.deployments = [configDeployment()];

    await expect(
      put.execute(
        {
          agent_id: FIXTURE.agent_id,
          items: { timeout_ms: 5000 },
          if_match: "W/stale",
        },
        USER_CTX,
      ),
    ).rejects.toMatchObject({
      code: ERROR_CODES.CONFLICT,
      details: { current_etag: expect.any(String) },
    });
    expect(repository.writes).toHaveLength(0);
  });

  it("TC-CONFIG-APP-21 If-Match 与当前 ETag 相符 → 写入成功，返回写后的真实视图", async () => {
    const { repository, view, put } = build();
    repository.deployments = [configDeployment()];

    const before = await view.execute({ agent_id: FIXTURE.agent_id }, USER_CTX);

    const after = await put.execute(
      {
        agent_id: FIXTURE.agent_id,
        items: { timeout_ms: 5000 },
        if_match: before.etag,
      },
      USER_CTX,
    );

    expect(repository.writes).toHaveLength(1);
    expect(after.view.items).toEqual({ timeout_ms: 5000 });
    // 写后重新读出的视图：版本已经涨了。
    expect(after.view.version).toBeGreaterThan(before.view.version);
  });

  it("TC-CONFIG-APP-22 该智能体没有可写配置的部署 → 404", async () => {
    const { repository, put } = build();
    repository.deployments = [];

    await expect(
      put.execute({ agent_id: FIXTURE.agent_id, items: { timeout_ms: 5000 } }, USER_CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
  });

  it("TC-CONFIG-APP-23 显式写 null = 删除该键（SC-05）", async () => {
    const { repository, put } = build();
    repository.deployments = [configDeployment()];
    repository.items = [
      configRow("platform", "platform", "retry", { max: 3 }),
      configRow("deployment", FIXTURE.deployment_id, "retry", { max: 9 }),
    ];

    const result = await put.execute(
      { agent_id: FIXTURE.agent_id, items: { retry: null } },
      USER_CTX,
    );

    // 部署层写了 null → 该键在合并结果里**消失**（低层的值也不复活）。
    expect(result.view.items).toEqual({});
  });
});
