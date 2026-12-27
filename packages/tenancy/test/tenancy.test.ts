import {
  ALL_PERMISSION_POINTS,
  ALL_ROLES,
  ROLE_PERMISSIONS,
  hasPermission,
  isWithinDataScope,
  toAuditActorType,
  type RequestContext,
  type Role,
} from "@agentvisor/tenancy";

function ctx(roles: readonly Role[], subject = "usr_1"): RequestContext {
  return {
    tenant_id: "tnt_1",
    project_id: "prj_1",
    subject,
    principal_type: "user",
    roles,
    trace_id: "tr_1",
    request_id: "req_1",
  };
}

describe("ROLE_PERMISSIONS", () => {
  it("六个内置角色都有定义（与 DDL 的 role CHECK 一致）", () => {
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([
      "developer",
      "invoker",
      "operator",
      "project_admin",
      "project_owner",
      "viewer",
    ]);
    expect([...ALL_ROLES].sort()).toEqual(Object.keys(ROLE_PERMISSIONS).sort());
  });

  it("project_owner 拥有全部权限点", () => {
    for (const permission of ALL_PERMISSION_POINTS) {
      expect(ROLE_PERMISSIONS.project_owner).toContain(permission);
    }
  });

  it("project_admin 是 project_owner 的真子集（差别是删项目 + 自举凭证签发）", () => {
    const owner = new Set(ROLE_PERMISSIONS.project_owner);
    const admin = new Set(ROLE_PERMISSIONS.project_admin);
    expect([...owner].filter((p) => !admin.has(p)).sort()).toEqual([
      "bootstrap_credential:create",
      "bootstrap_credential:read",
      "bootstrap_credential:revoke",
      "project:delete",
    ]);
  });

  it("自举凭证三个权限点只授予 project_owner（RP-14）", () => {
    for (const role of ALL_ROLES) {
      const granted = ROLE_PERMISSIONS[role].filter((p) => p.startsWith("bootstrap_credential:"));
      if (role === "project_owner") {
        expect(granted.sort()).toEqual([
          "bootstrap_credential:create",
          "bootstrap_credential:read",
          "bootstrap_credential:revoke",
        ]);
      } else {
        expect(granted).toEqual([]);
      }
    }
  });

  it("权限点集合在角色之间单调（operator ⊆ project_admin ⊆ project_owner）", () => {
    for (const permission of ROLE_PERMISSIONS.operator) {
      expect(ROLE_PERMISSIONS.project_admin).toContain(permission);
    }
    for (const permission of ROLE_PERMISSIONS.project_admin) {
      expect(ROLE_PERMISSIONS.project_owner).toContain(permission);
    }
  });

  it("developer 可以注册智能体（AGENT-REG-1 依赖这条）", () => {
    expect(hasPermission(ctx(["developer"]), "agent:register")).toBe(true);
    expect(hasPermission(ctx(["developer"]), "agent:validate")).toBe(true);
  });

  it("operator 不能注册智能体", () => {
    expect(hasPermission(ctx(["operator"]), "agent:register")).toBe(false);
  });

  it("viewer 是只读角色：没有任何写权限点", () => {
    const writeish = ROLE_PERMISSIONS.viewer.filter((permission) =>
      /:(write|update|create|delete|rotate|revoke|cancel|ack|register|validate|invoke|run|enable|disable|offline|online|deprecate)$/.test(
        permission,
      ),
    );
    expect(writeish).toEqual([]);
  });

  it("invoker 只有调用与任务读权限", () => {
    expect([...ROLE_PERMISSIONS.invoker].sort()).toEqual([
      "agent:invoke",
      "agent:invoke_stream",
      "agent:read",
      "agent:version_read",
      "call:read",
      "env:read",
      "orchestration:read",
      "project:overview_read",
      "project:read",
      "task:read",
      "topology:read",
    ]);
  });

  // RP-06 / RP-07：invoker 的 `call:read` 带**强制数据范围**（只看自己发起的），
  // 因此权限点必须在；`call:trace_read` 必须在**不在**——
  // 链路里可能有别人的片段，不按 caller_id 过滤就是越权。
  it("invoker 有 call:read 但没有 call:trace_read（RP-06 / RP-07）", () => {
    expect(ROLE_PERMISSIONS.invoker).toContain("call:read");
    expect(ROLE_PERMISSIONS.invoker).not.toContain("call:trace_read");
  });

  it("每个权限点都至少属于一个角色", () => {
    const assigned = new Set(Object.values(ROLE_PERMISSIONS).flat());
    for (const permission of ALL_PERMISSION_POINTS) {
      expect(assigned.has(permission)).toBe(true);
    }
    expect(assigned.size).toBe(ALL_PERMISSION_POINTS.length);
  });
});

describe("hasPermission", () => {
  it("命中角色即通过", () => {
    expect(hasPermission(ctx(["viewer"]), "agent:read")).toBe(true);
    expect(hasPermission(ctx(["viewer"]), "agent:update")).toBe(false);
  });

  it("多角色是并集", () => {
    expect(hasPermission(ctx(["viewer", "operator"]), "deployment:update")).toBe(true);
  });

  it("没有任何角色时一律拒绝", () => {
    expect(hasPermission(ctx([]), "agent:read")).toBe(false);
  });
});

describe("isWithinDataScope", () => {
  it("project_owner / project_admin 不受限", () => {
    expect(isWithinDataScope(ctx(["project_owner"]), { caller_id: "usr_other" })).toBe(true);
    expect(isWithinDataScope(ctx(["project_admin"]), { caller_id: "usr_other" })).toBe(true);
  });

  it("invoker 只能看自己发起的调用", () => {
    expect(isWithinDataScope(ctx(["invoker"], "usr_1"), { caller_id: "usr_1" })).toBe(true);
    expect(isWithinDataScope(ctx(["invoker"], "usr_1"), { caller_id: "usr_2" })).toBe(false);
  });

  it("invoker 遇到没有 caller_id 的记录时拒绝", () => {
    expect(isWithinDataScope(ctx(["invoker"], "usr_1"), {})).toBe(false);
  });

  it("viewer / operator 默认在范围内", () => {
    expect(isWithinDataScope(ctx(["viewer"]), { caller_id: "usr_other" })).toBe(true);
    expect(isWithinDataScope(ctx(["operator"]), { caller_id: "usr_other" })).toBe(true);
  });

  it("invoker 与 project_admin 同时存在时，project_admin 的范围更大", () => {
    expect(
      isWithinDataScope(ctx(["invoker", "project_admin"], "usr_1"), { caller_id: "usr_2" }),
    ).toBe(true);
  });
});

describe("toAuditActorType", () => {
  it("user 原样映射成 user", () => {
    expect(toAuditActorType("user")).toBe("user");
  });

  it("agent 与 agent_bootstrap 都收敛成 agent（审计表只有三类取值）", () => {
    expect(toAuditActorType("agent")).toBe("agent");
    expect(toAuditActorType("agent_bootstrap")).toBe("agent");
  });

  it("internal 与 platform 都收敛成 system", () => {
    expect(toAuditActorType("internal")).toBe("system");
    expect(toAuditActorType("platform")).toBe("system");
  });

  it("映射的取值永远落在 DDL 的 actor_type CHECK 之内（user / system / agent）", () => {
    const allowed = ["user", "system", "agent"];
    for (const principalType of [
      "user",
      "agent",
      "agent_bootstrap",
      "internal",
      "platform",
    ] as const) {
      expect(allowed).toContain(toAuditActorType(principalType));
    }
  });
});
