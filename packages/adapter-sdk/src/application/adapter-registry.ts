/**
 * Profile 注册表（契约 §3.2）。
 *
 * **契约依据**：[适配器契约 §3.2](../../../../docs/contracts/adapter-contract.md)：
 *
 * - 注册表是**进程内单例**，由平台在启动时装载；
 * - 注册顺序不影响调用；
 * - 标识非法或未实现 `invoke` 时**抛错**，平台在启动期捕获并跳过该 Profile；
 * - 幂等键为 `profile.id` + `profile.version`。
 *
 * ## 为什么"重复注册"是**抛错**而不是"覆盖"
 *
 * 覆盖会让"某个 Profile 没装上"这件事**悄无声息**——进程跑得好好的，
 * 只是调出来的包络全是另一个实现造的。抛错让装配期就炸（fail fast，CF-02），
 * 部署时立刻看得见。
 *
 * ## 多版本并存（§3.4）
 *
 * 契约 §3.4 允许同一 Profile 的多版本并存（MAJOR 变更要分批切流）。
 * 所以注册表按 `id@version` 存，`get(id)` 取**版本号最高**的那一个
 * （SemVer 比较），`getVersion(id, version)` 取精确版本。
 */

import { assertValidAdapterId } from "../domain/adapter-id";
import type { Adapter, AdapterProfile } from "../domain/adapter-contract";

/** 插件注册函数返回的句柄。 */
export interface AdapterRegistration {
  readonly profile: AdapterProfile;
  /** 该 Profile 绑定的适配器实现。 */
  readonly adapter: Adapter;
  /** 注销句柄。 */
  unregister(): void;
}

/** 平台内部的 Profile 注册表。 */
export interface AdapterRegistry {
  /** 取 Profile；未注册返回 `undefined`。 */
  get(id: string): AdapterProfile | undefined;
  /** 取**精确版本**的 Profile；未注册返回 `undefined`。 */
  getVersion(id: string, version: string): AdapterProfile | undefined;
  /**
   * 取 Profile 绑定的**适配器实现**；未注册返回 `undefined`。
   *
   * > 契约 §2 的 `AdapterRegistry` 只列了 `get` / `list` / `register`——
   * > 但**执行**一条调用必须拿到实现本身（`register` 的返回值里带着 `adapter`，
   * > 注册表若不保留它就无从执行）。本方法是该接口的必要补齐，
   * > 在 `docs/contracts/adapter-contract.md` §12 登记为实现层扩展。
   */
  getAdapter(id: string, version?: string): Adapter | undefined;
  /** 列出全部 Profile（按注册顺序）。 */
  list(): AdapterProfile[];
  /** 注册一个 Profile。 */
  register(profile: AdapterProfile, adapter: Adapter): AdapterRegistration;
}

/** 比较两个 SemVer 版本串。 */
function compareSemver(left: string, right: string): number {
  const parse = (value: string): number[] =>
    value.split(".").map((part) => {
      const parsed = Number.parseInt(part, 10);
      return Number.isFinite(parsed) ? parsed : 0;
    });
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a[index] ?? 0;
    const rightPart = b[index] ?? 0;
    if (leftPart !== rightPart) {
      return leftPart - rightPart;
    }
  }
  return 0;
}

/** 注册表的键：`id@version`。 */
function keyOf(profile: AdapterProfile): string {
  return `${profile.id}@${profile.version}`;
}

/**
 * 创建一份注册表。
 *
 * 默认导出的是**进程内单例**（`defaultAdapterRegistry`），
 * 但本函数也可用于测试——每个测试一份，互不干扰。
 */
export function createAdapterRegistry(): AdapterRegistry {
  const entries = new Map<string, { profile: AdapterProfile; adapter: Adapter }>();

  const register = (profile: AdapterProfile, adapter: Adapter): AdapterRegistration => {
    assertValidAdapterId(profile.id);
    if (typeof adapter.invoke !== "function") {
      throw new Error(`adapter profile ${profile.id} 必须实现 invoke`);
    }
    const key = keyOf(profile);
    if (entries.has(key)) {
      throw new Error(`adapter profile ${key} 重复注册`);
    }
    entries.set(key, { profile, adapter });
    return {
      profile,
      adapter,
      unregister(): void {
        entries.delete(key);
      },
    };
  };

  return {
    get(id: string): AdapterProfile | undefined {
      let best: AdapterProfile | undefined;
      for (const entry of entries.values()) {
        if (entry.profile.id !== id) {
          continue;
        }
        if (best === undefined || compareSemver(entry.profile.version, best.version) > 0) {
          best = entry.profile;
        }
      }
      return best;
    },
    getVersion(id: string, version: string): AdapterProfile | undefined {
      return entries.get(`${id}@${version}`)?.profile;
    },
    getAdapter(id: string, version?: string): Adapter | undefined {
      if (version !== undefined) {
        return entries.get(`${id}@${version}`)?.adapter;
      }
      let best: { profile: AdapterProfile; adapter: Adapter } | undefined;
      for (const entry of entries.values()) {
        if (entry.profile.id !== id) {
          continue;
        }
        if (best === undefined || compareSemver(entry.profile.version, best.profile.version) > 0) {
          best = entry;
        }
      }
      return best?.adapter;
    },
    list(): AdapterProfile[] {
      return [...entries.values()].map((entry) => entry.profile);
    },
    register,
  };
}

/** 进程内单例注册表（契约 §3.2）。 */
export const defaultAdapterRegistry: AdapterRegistry = createAdapterRegistry();

/**
 * 注册一个 Adapter Profile（契约 §3.2 的 `registerAdapterProfile`）。
 *
 * 幂等键为 `profile.id` + `profile.version`。
 * 标识非法或未实现 `invoke` 时抛错，平台在启动期捕获并跳过该 Profile。
 */
export function registerAdapterProfile(
  profile: AdapterProfile,
  adapter: Adapter,
  registry: AdapterRegistry = defaultAdapterRegistry,
): AdapterRegistration {
  return registry.register(profile, adapter);
}
