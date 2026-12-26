/**
 * 项目成员的**领域规则**（纯 TypeScript，ES-10）。
 *
 * 契约依据：`docs/security/roles-permissions.md` §4.2 的 **RP-10**
 * （`member:write` 只能设不高于操作者自身的角色；`project_owner` 的授予只走
 * 平台运营通道）与角色等级序
 * `project_owner > project_admin > developer > operator > invoker > viewer`。
 *
 * ## 为什么等级序在这里而不是散落在用例里
 *
 * "能不能把别人提成 owner"这条规则**只有一个真源**才有意义。
 * 复制一份等级序到用例层，迟早会出现"用例层说可以、领域层说不可以"的分裂——
 * 而这种分裂的代价是**权限提升漏洞**。
 *
 * 所以等级序写在这里，用例层只调 `canAssignRole`。
 *
 * ## 为什么 `roleRank` 越小越强
 *
 * 与文档里的书写顺序一致（`project_owner` 在最前），
 * 这样 `roleRank(a) < roleRank(b)` 就等价于"a 比 b 强"。
 */

import type { Role } from "@agentvisor/tenancy";

/** 角色等级序（从高到低）。 */
export const ROLE_ORDER: readonly Role[] = [
  "project_owner",
  "project_admin",
  "developer",
  "operator",
  "invoker",
  "viewer",
];

/** 角色的等级序号——**越小越强**。 */
export function roleRank(role: Role): number {
  return ROLE_ORDER.indexOf(role);
}

/**
 * 取一组角色里**最强**的那个。
 *
 * 用来判定"操作者在本项目里的最高权限"——RP-10 说的是
 * 「不高于操作者自身」，而操作者可能同时持有多个角色。
 */
export function highestRole(roles: readonly Role[]): Role | undefined {
  let best: Role | undefined;
  for (const role of roles) {
    if (best === undefined || roleRank(role) < roleRank(best)) {
      best = role;
    }
  }
  return best;
}

/**
 * 操作者能否把目标角色授予他人（RP-10）。
 *
 * 规则：
 *   ① 目标角色不得**高于**操作者（等级序更靠前 = 更强）；
 *   ② **任何**角色都不能经 `member:write` 授予 `project_owner`
 *      ——owner 的授予路径只有平台运营通道（`internal` 主体 + 全量审计）。
 *
 * 第 ② 条不是第 ① 条的推论（`project_owner` 给自己授 owner 并不"高于自己"），
 * 所以必须**显式**判——安全规则不该只依赖"读懂等级序才能发现"的隐含推论。
 *
 * 降级方向是允许的（owner → admin 是"移交"），但把**最后一个** owner 降掉
 * 会让项目**没有 owner**——那条不变量由用例层用 `10005 CONFLICT` 把关。
 */
export function canAssignRole(actorRole: Role, targetRole: Role): boolean {
  if (targetRole === "project_owner") {
    return false;
  }
  return roleRank(targetRole) >= roleRank(actorRole);
}
