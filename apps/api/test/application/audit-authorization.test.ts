/**
 * 越权 / 跨租户判定的审计留痕（OI-08 → C-146 裁决落地）。
 *
 * 覆盖的契约：
 *   - RP-12（`docs/security/roles-permissions.md` §5.2）：权限判定失败**必须**写
 *     `authorization.denied`，`detail` 带 `required_permission` / `role` /
 *     `target_resource_type` / `target_resource_id` / `error_code`；
 *   - AS-06（`docs/security/auth-security.md` §2）：租户边界判定**必须**写
 *     `tenant_boundary.violation`；
 *   - A-11 / A-12（`docs/platform/audit-events.md` §4 / §5）：`resource_type` 取自闭集；
 *   - A-42（新增）：取不到的值写 `null`，**不省略键**——键集合是闭的；
 *   - A-43（新增）：动作名只能来自 §5 闭集，**不得**在代码里临时拼接。
 *
 * 用例编号：TC-AUDIT-AUTH-1 ~ TC-AUDIT-AUTH-18。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import { ALL_PERMISSION_POINTS } from "@agentvisor/tenancy";

import {
  AUTHORIZATION_DENIED_ACTION,
  recordAuthorizationDenied,
  recordTenantBoundaryViolation,
  resolvePermissionTarget,
  TENANT_BOUNDARY_VIOLATION_ACTION,
} from "../../src/application/audit/authorization-audit";
import type { AuditEvent, AuditSink } from "../../src/application/audit/audit-sink";
import { auditContext } from "../support/fakes";

/** §4 的 `resource_type` 闭集（18 种资源类型 + `system`）。 */
const RESOURCE_TYPES: readonly string[] = [
  "tenant",
  "project",
  "environment",
  "member",
  "agent",
  "agent_version",
  "capability",
  "deployment",
  "instance",
  "credential",
  "dependency",
  "config",
  "call",
  "task",
  "alert_rule",
  "alert",
  "orchestration",
  "orchestration_execution",
  "system",
];

/** 收集审计事件的假 sink。 */
class CollectingSink implements AuditSink {
  readonly events: AuditEvent[] = [];

  async record(_ctx: unknown, event: AuditEvent): Promise<void> {
    this.events.push(event);
  }
}

/** 写审计时**必定失败**的 sink（用来验证"审计写失败不回吞"）。 */
class FailingSink implements AuditSink {
  async record(): Promise<void> {
    throw new Error("审计写入失败（模拟数据库不可用）");
  }
}

describe("权限点 → 目标资源的映射", () => {
  it("TC-AUDIT-AUTH-1 每个权限点都能解析出目标资源（映射表少一个键就编译不过）", () => {
    for (const permission of ALL_PERMISSION_POINTS) {
      const target = resolvePermissionTarget(permission, {});
      expect(target.target_resource_type.length).toBeGreaterThan(0);
    }
  });

  it("TC-AUDIT-AUTH-2 权限点集合本身无重复（新增权限点必须登记到映射表）", () => {
    const seen = new Set(ALL_PERMISSION_POINTS);
    expect(seen.size).toBe(ALL_PERMISSION_POINTS.length);
  });

  it("TC-AUDIT-AUTH-3 全部权限点解析出的资源类型都在 §4 闭集里", () => {
    for (const permission of ALL_PERMISSION_POINTS) {
      const target = resolvePermissionTarget(permission, {});
      expect(RESOURCE_TYPES).toContain(target.target_resource_type);
    }
  });

  it("TC-AUDIT-AUTH-4 拓扑 / 审计 / 事件流是项目级视图 → 折成 project", () => {
    expect(resolvePermissionTarget("topology:read", {}).target_resource_type).toBe("project");
    expect(resolvePermissionTarget("audit:read", {}).target_resource_type).toBe("project");
    expect(resolvePermissionTarget("event:stream", {}).target_resource_type).toBe("project");
  });

  it("TC-AUDIT-AUTH-5 启停作用在部署上（路径带 deployment_id）", () => {
    const target = resolvePermissionTarget("agent:enable", { deployment_id: "dep_1" });
    expect(target.target_resource_type).toBe("deployment");
    expect(target.target_resource_id).toBe("dep_1");
  });
});

describe("目标资源的解析口径", () => {
  it("TC-AUDIT-AUTH-6 没声明权限点 → target 是 project + 路径里的 project_id", () => {
    const target = resolvePermissionTarget(undefined, { project_id: "prj_1" });
    expect(target.target_resource_type).toBe("project");
    expect(target.target_resource_id).toBe("prj_1");
  });

  it("TC-AUDIT-AUTH-7 没有路径参数 → target_resource_id 为 null（键不省略）", () => {
    const target = resolvePermissionTarget(undefined, undefined);
    expect(target.target_resource_id).toBeNull();
  });

  it("TC-AUDIT-AUTH-8 权限点不指向实例（agent:register）→ id 为 null", () => {
    const target = resolvePermissionTarget("agent:register", { agent_id: "agt_1" });
    expect(target.target_resource_type).toBe("agent");
    expect(target.target_resource_id).toBeNull();
  });

  it("TC-AUDIT-AUTH-9 路径里没有该参数 → id 为 null", () => {
    const target = resolvePermissionTarget("agent:read", {});
    expect(target.target_resource_id).toBeNull();
  });

  it("TC-AUDIT-AUTH-10 空串视同取不到 → null", () => {
    const target = resolvePermissionTarget("agent:read", { agent_id: "" });
    expect(target.target_resource_id).toBeNull();
  });
});

describe("authorization.denied 的 detail 键集合", () => {
  it("TC-AUDIT-AUTH-11 键集合不多不少（§6 闭集，五个）", async () => {
    const sink = new CollectingSink();

    await recordAuthorizationDenied(sink, auditContext(), {
      required_permission: "agent:register",
      role: "viewer",
      target: { target_resource_type: "agent", target_resource_id: null },
      error_code: ERROR_CODES.ROLE_FORBIDDEN,
    });

    const event = sink.events[0];
    expect(event?.action).toBe(AUTHORIZATION_DENIED_ACTION);
    expect(Object.keys(event?.detail ?? {}).sort()).toEqual([
      "error_code",
      "required_permission",
      "role",
      "target_resource_id",
      "target_resource_type",
    ]);
  });

  it("TC-AUDIT-AUTH-12 动作名取自 §5 闭集（A-12：不得临时拼接）", () => {
    expect(AUTHORIZATION_DENIED_ACTION).toBe("authorization.denied");
  });

  it("TC-AUDIT-AUTH-13 资源类型是 system（被拒资源的类型写在 detail 里）", async () => {
    const sink = new CollectingSink();

    await recordAuthorizationDenied(sink, auditContext(), {
      required_permission: "agent:read",
      role: "viewer",
      target: { target_resource_type: "agent", target_resource_id: "agt_1" },
      error_code: ERROR_CODES.ROLE_FORBIDDEN,
    });

    expect(sink.events[0]?.resource_type).toBe("system");
  });

  it("TC-AUDIT-AUTH-14 端点没声明权限点时 required_permission 为 null（键不省略）", async () => {
    const sink = new CollectingSink();

    await recordAuthorizationDenied(sink, auditContext(), {
      required_permission: null,
      role: "",
      target: { target_resource_type: "project", target_resource_id: "prj_1" },
      error_code: ERROR_CODES.PROJECT_FORBIDDEN,
    });

    expect(sink.events[0]?.detail?.["required_permission"]).toBeNull();
    expect(sink.events[0]?.detail?.["role"]).toBe("");
  });
});

describe("tenant_boundary.violation 的 detail 键集合", () => {
  it("TC-AUDIT-AUTH-15 键集合不多不少（§6 闭集，四个）", async () => {
    const sink = new CollectingSink();

    await recordTenantBoundaryViolation(sink, auditContext(), {
      expected_tenant_id: "tnt_1",
      actual_tenant_id: null,
      resource_type: "project",
      resource_id: "prj_1",
    });

    const event = sink.events[0];
    expect(event?.action).toBe(TENANT_BOUNDARY_VIOLATION_ACTION);
    expect(Object.keys(event?.detail ?? {}).sort()).toEqual([
      "actual_tenant_id",
      "expected_tenant_id",
      "resource_id",
      "resource_type",
    ]);
  });

  it("TC-AUDIT-AUTH-16 动作名取自 §5 闭集（A-12）", () => {
    expect(TENANT_BOUNDARY_VIOLATION_ACTION).toBe("tenant_boundary.violation");
  });

  it("TC-AUDIT-AUTH-17 跨租户命中时 actual_tenant_id 为 null（不可见即查不到）", async () => {
    const sink = new CollectingSink();

    await recordTenantBoundaryViolation(sink, auditContext(), {
      expected_tenant_id: "tnt_1",
      actual_tenant_id: null,
      resource_type: "project",
      resource_id: "prj_1",
    });

    expect(sink.events[0]?.detail?.["actual_tenant_id"]).toBeNull();
  });
});

describe("审计写失败的处理", () => {
  it("TC-AUDIT-AUTH-18 写失败 → 异常继续往外抛（请求不放行，监控看得见）", async () => {
    const sink = new FailingSink();

    await expect(
      recordAuthorizationDenied(sink, auditContext(), {
        required_permission: "agent:register",
        role: "viewer",
        target: { target_resource_type: "agent", target_resource_id: null },
        error_code: ERROR_CODES.ROLE_FORBIDDEN,
      }),
    ).rejects.toThrow("审计写入失败");
  });
});
