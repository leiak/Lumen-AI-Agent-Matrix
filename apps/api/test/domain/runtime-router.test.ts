/**
 * 灰度路由选路（领域内核）测试。
 *
 * 覆盖的契约：
 *   - `docs/conflict-ledger.md` C-21：同 (project, env, agent) 下 `status='enabled'`
 *     的 deployment 按 `weight` **归一化加权随机**；单条 100% 命中；
 *     命中结果记 `call_records.version_id` + `hit_weight`；
 *   - `docs/domain/state-machines.md` §2 I-2：只有 `enabled` 参与路由；
 *   - `docs/domain/state-machines.md` §6 路由算法：候选集合为空 →
 *     `30001 AGENT_OFFLINE`（HTTP 503），`weight = 0` 表示完全不接流量。
 *
 * 用例编号：TC-GRAY-DOM-1 ~ TC-GRAY-DOM-6。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  selectDeployment,
  type RoutableDeployment,
} from "../../src/domain/runtime/deployment-router";

const AGENT_ID = "agt_01MA39SW39HB8SJ76QN14NKDG2";

/** 构造一条可路由的部署。 */
function deployment(
  deployment_id: string,
  weight: number,
  version_id = `agv_${deployment_id.slice(4)}`,
): RoutableDeployment {
  return { deployment_id, version_id, weight };
}

/** 固定随机源。 */
function fixedRandom(value: number): () => number {
  return () => value;
}

/** 选路（固定随机源 + 固定 agent_id）。 */
function route(
  deployments: readonly RoutableDeployment[],
  point: number,
): ReturnType<typeof selectDeployment> {
  return selectDeployment(deployments, { agent_id: AGENT_ID, random: fixedRandom(point) });
}

describe("灰度路由选路", () => {
  describe("TC-GRAY-DOM-1 单条候选 100% 命中", () => {
    it("只有一条 enabled 部署时，无论随机源取什么值都命中它", () => {
      const only = deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8", 100);

      for (const point of [0, 0.5, 0.999999]) {
        const selection = route([only], point);

        expect(selection.deployment_id).toBe(only.deployment_id);
        expect(selection.version_id).toBe(only.version_id);
      }
    });

    it("单条候选的 hit_weight 是它自己的权重（不是归一化后的比例）", () => {
      const only = deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8", 30);

      expect(route([only], 0).hit_weight).toBe(30);
    });
  });

  describe("TC-GRAY-DOM-2 按 weight 归一化加权随机", () => {
    const a = deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8", 30);
    const b = deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y9", 70);

    it.each([
      [0, a.deployment_id],
      [0.29, a.deployment_id],
      [0.3, b.deployment_id],
      [0.99, b.deployment_id],
    ])("random=%s 命中 %s", (point, expected) => {
      expect(route([a, b], point).deployment_id).toBe(expected);
    });

    it("命中结果带上被命中部署的 version_id（C-21 要求记 version_id）", () => {
      const selection = route([a, b], 0.5);

      expect(selection.version_id).toBe(
        selection.deployment_id === a.deployment_id ? a.version_id : b.version_id,
      );
    });

    it("hit_weight 是被命中部署的原始权重", () => {
      expect(route([a, b], 0.1).hit_weight).toBe(30);
      expect(route([a, b], 0.5).hit_weight).toBe(70);
    });
  });

  describe("TC-GRAY-DOM-3 权重为 0 的部署不接流量", () => {
    it("weight=0 的部署永不被选中", () => {
      const zero = deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8", 0);
      const real = deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y9", 100);

      for (const point of [0, 0.5, 0.999999]) {
        expect(route([zero, real], point).deployment_id).toBe(real.deployment_id);
      }
    });
  });

  describe("TC-GRAY-DOM-4 没有可接流量的部署", () => {
    it("候选为空时抛 30001 AGENT_OFFLINE（HTTP 503）", () => {
      expect(() => route([], 0)).toThrow(PlatformError);

      try {
        route([], 0);
      } catch (error) {
        expect((error as PlatformError).code).toBe(ERROR_CODES.AGENT_OFFLINE);
        expect((error as PlatformError).httpStatus).toBe(503);
        expect((error as PlatformError).details).toMatchObject({ agent_id: AGENT_ID });
      }
    });

    it("全部候选 weight=0 时同样抛 30001（没有一条能接流量）", () => {
      const zeroed = [
        deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8", 0),
        deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y9", 0),
      ];

      try {
        route(zeroed, 0);
        throw new Error("应当抛错");
      } catch (error) {
        expect((error as PlatformError).code).toBe(ERROR_CODES.AGENT_OFFLINE);
      }
    });
  });

  describe("TC-GRAY-DOM-5 只在 enabled 部署之间选路", () => {
    it("调用方只应传入 enabled 部署；本函数不做状态过滤", () => {
      // 状态过滤是仓储层的事（SQL 里 `status = 'enabled'`）。
      // 领域函数只认"给进来的都是可路由的"这个前提——
      // 越权过滤会让"漏传一条"变成静默丢流量，而不是可见的错。
      const only = deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8", 100);

      expect(route([only], 0).deployment_id).toBe(only.deployment_id);
    });
  });

  describe("TC-GRAY-DOM-6 权重区间与 DDL 一致", () => {
    it("weight 上限 10000（DDL CHECK），归一化后仍按比例分配", () => {
      const small = deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8", 1);
      const large = deployment("dep_01HZY7K9Q2M4N6P8R0T2V4X6Y9", 10000);

      expect(route([small, large], 0.00005).deployment_id).toBe(small.deployment_id);
      expect(route([small, large], 0.001).deployment_id).toBe(large.deployment_id);
    });
  });
});
