/**
 * 项目切片的**领域规则**测试（纯 TypeScript，ES-10）。
 *
 * 覆盖的契约：
 *   - `docs/security/roles-permissions.md` §4.2 **RP-10**（角色等级序、
 *     角色只能往下派、`project_owner` 只能经平台运营通道授予）；
 *   - `docs/contracts/openapi.yaml` 的 `ProjectCreate.name` /
 *     `EnvironmentCreate.name` 的正则，以及 `docs/data/database-ddl.sql` 的
 *     `ck_environments_name`（三处正则必须一致）。
 *
 * 用例编号：TC-PROJDOMAIN-1 ~ TC-PROJDOMAIN-18。
 */

import { canAssignRole, highestRole, roleRank, ROLE_ORDER } from "../../src/domain/projects/member";
import {
  BUILTIN_ENVIRONMENT_NAMES,
  DEFAULT_ENVIRONMENT_NAME,
  isBuiltinEnvironmentName,
  isEnvironmentNameValid,
  isProjectNameValid,
} from "../../src/domain/projects/project";
import type { Role } from "@agentvisor/tenancy";

describe("项目切片领域规则", () => {
  describe("TC-PROJDOMAIN-1 ~ 4 项目名正则", () => {
    it("TC-PROJDOMAIN-1 合法的项目名", () => {
      expect(isProjectNameValid("demo")).toBe(true);
      expect(isProjectNameValid("a-b")).toBe(true);
      expect(isProjectNameValid("project-01")).toBe(true);
      expect(isProjectNameValid(`a${"b".repeat(63)}`)).toBe(true);
    });

    it("TC-PROJDOMAIN-2 大写开头的项目名非法", () => {
      expect(isProjectNameValid("Demo")).toBe(false);
    });

    it("TC-PROJDOMAIN-3 只有一个字符的项目名非法（总长 2 ~ 64）", () => {
      expect(isProjectNameValid("a")).toBe(false);
    });

    it("TC-PROJDOMAIN-4 含下划线 / 点 / 空格的非法", () => {
      expect(isProjectNameValid("a_b")).toBe(false);
      expect(isProjectNameValid("a.b")).toBe(false);
      expect(isProjectNameValid("a b")).toBe(false);
      expect(isProjectNameValid("")).toBe(false);
    });
  });

  describe("TC-PROJDOMAIN-5 ~ 8 环境名正则", () => {
    it("TC-PROJDOMAIN-5 合法的环境名（含下划线）", () => {
      expect(isEnvironmentNameValid("dev")).toBe(true);
      expect(isEnvironmentNameValid("qa_1")).toBe(true);
      expect(isEnvironmentNameValid("pre-prod")).toBe(true);
    });

    it("TC-PROJDOMAIN-6 大写开头非法", () => {
      expect(isEnvironmentNameValid("QA")).toBe(false);
    });

    it("TC-PROJDOMAIN-7 总长 2 ~ 32", () => {
      expect(isEnvironmentNameValid("a")).toBe(false);
      expect(isEnvironmentNameValid(`a${"b".repeat(31)}`)).toBe(true);
      expect(isEnvironmentNameValid(`a${"b".repeat(32)}`)).toBe(false);
    });

    it("TC-PROJDOMAIN-8 内置环境名与默认环境", () => {
      expect(BUILTIN_ENVIRONMENT_NAMES).toEqual(["dev", "test", "staging", "prod"]);
      expect(DEFAULT_ENVIRONMENT_NAME).toBe("dev");
      expect(isBuiltinEnvironmentName("dev")).toBe(true);
      expect(isBuiltinEnvironmentName("custom")).toBe(false);
    });
  });

  describe("TC-PROJDOMAIN-9 ~ 12 角色等级序", () => {
    it("TC-PROJDOMAIN-9 等级序与文档一致", () => {
      expect(ROLE_ORDER).toEqual([
        "project_owner",
        "project_admin",
        "developer",
        "operator",
        "invoker",
        "viewer",
      ]);
    });

    it("TC-PROJDOMAIN-10 rank 越小越强", () => {
      expect(roleRank("project_owner")).toBeLessThan(roleRank("project_admin"));
      expect(roleRank("project_admin")).toBeLessThan(roleRank("developer"));
      expect(roleRank("developer")).toBeLessThan(roleRank("operator"));
      expect(roleRank("operator")).toBeLessThan(roleRank("invoker"));
      expect(roleRank("invoker")).toBeLessThan(roleRank("viewer"));
    });

    it("TC-PROJDOMAIN-11 highestRole 取集合里最强的那个", () => {
      expect(highestRole(["viewer", "developer", "operator"])).toBe("developer");
      expect(highestRole([])).toBeUndefined();
    });

    it("TC-PROJDOMAIN-12 highestRole 对单值同样成立", () => {
      expect(highestRole(["operator"])).toBe("operator");
    });
  });

  describe("TC-PROJDOMAIN-13 ~ 18 角色授予（RP-10）", () => {
    it("TC-PROJDOMAIN-13 不能授予高于操作者的角色", () => {
      expect(canAssignRole("project_admin", "developer")).toBe(true);
      expect(canAssignRole("project_admin", "project_admin")).toBe(true);
      expect(canAssignRole("developer", "project_admin")).toBe(false);
      expect(canAssignRole("viewer", "developer")).toBe(false);
    });

    it("TC-PROJDOMAIN-14 不能授予 project_owner——即使操作者自己就是 owner", () => {
      expect(canAssignRole("project_owner", "project_owner")).toBe(false);
      expect(canAssignRole("project_admin", "project_owner")).toBe(false);
      expect(canAssignRole("developer", "project_owner")).toBe(false);
    });

    it("TC-PROJDOMAIN-15 降级方向允许（owner → admin 是移交）", () => {
      expect(canAssignRole("project_owner", "project_admin")).toBe(true);
      expect(canAssignRole("project_owner", "viewer")).toBe(true);
    });

    it("TC-PROJDOMAIN-16 同级允许", () => {
      const roles: readonly Role[] = ROLE_ORDER;
      for (const role of roles) {
        expect(canAssignRole(role, role)).toBe(role === "project_owner" ? false : true);
      }
    });

    it("TC-PROJDOMAIN-17 owner 是唯一不能经 member:write 授予的角色", () => {
      // 除 owner 之外，其余五个角色都能被同级授予。
      const grantable = ROLE_ORDER.filter((role) => role !== "project_owner");
      expect(grantable).toHaveLength(5);
      for (const role of grantable) {
        expect(canAssignRole(role, role)).toBe(true);
      }
    });

    it("TC-PROJDOMAIN-18 更弱的角色不能授予更强的角色", () => {
      const weaker = (role: Role): Role | undefined => {
        const index = ROLE_ORDER.indexOf(role);
        return index >= 0 ? ROLE_ORDER[index + 1] : undefined;
      };
      for (const role of ROLE_ORDER) {
        const next = weaker(role);
        if (next !== undefined && next !== "project_owner") {
          expect(canAssignRole(next, role)).toBe(false);
        }
      }
    });
  });
});
