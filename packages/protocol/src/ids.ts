/**
 * ULID 生成与 ID 前缀。
 *
 * 平台所有实体 ID 都是 `<前缀><26 位 ULID>`（术语表 §7 的前缀表是唯一真源）：
 *   `agt_` 智能体 · `agv_` 版本 · `cap_` 能力 · `dep_` 部署 · `inst_` 实例 ·
 *   `cred_` 凭证 · `prj_` 项目 · `env_` 环境 · `tr_` 链路 · `req_` 请求 · `idr_` 幂等记录。
 *
 * 选 ULID 而不是 UUID/自增序列的理由有三个，且都直接对应平台约束：
 *   ① **单调递增的时间前缀**——按主键排序即近似按创建时间排序，运维查库不必额外排序；
 *   ② **大小写不敏感**——ULID 字母表去掉了 I / L / O / U，人工抄写与口述不会出错；
 *   ③ **无中心发号器**——多副本并发插入不会撞号，也不需要额外的 ID 分配服务。
 *
 * ULID 规范：26 位 Crockford Base32，前 10 位是 48 位毫秒时间戳，后 16 位是 80 位随机数。
 */

/**
 * 随机源：取 **Web Crypto** 的 `getRandomValues`。
 *
 * ## 为什么不用 `node:crypto` 的 `randomBytes`
 *
 * 本包是**契约层**，`apps/console`（浏览器）也要 import 它的错误码常量。
 * 静态 `import { randomBytes } from "node:crypto"` 会让浏览器构建直接失败
 * （Vite / Rollup 无法把 node 内建模块打进浏览器产物）。
 *
 * `globalThis.crypto.getRandomValues` 在 Node 22 与浏览器里都存在，
 * 且**都是 CSPRNG**（Node 侧底层同样是 OpenSSL 的熵源）——
 * 换掉它不降低任何密码学强度（ES-84：不为让门禁变绿而调弱密钥学参数）。
 */
function secureRandomBytes(size: number): Uint8Array {
  const source = globalThis.crypto;
  if (source === undefined || typeof source.getRandomValues !== "function") {
    throw new Error("当前运行时没有密码学安全的随机源（globalThis.crypto.getRandomValues）");
  }
  return source.getRandomValues(new Uint8Array(size));
}

/** Crockford Base32 字母表（去掉 I / L / O / U，避免与 1 / 0 混淆）。 */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** ID 前缀表（与 `docs/glossary.md` §7 同源）。 */
export const ID_PREFIX = {
  tenant: "tn_",
  project: "prj_",
  environment: "env_",
  member: "mb_",
  agent: "agt_",
  version: "agv_",
  capability: "cap_",
  deployment: "dep_",
  instance: "inst_",
  credential: "cred_",
  dependency: "adp_",
  config: "cfg_",
  call: "call_",
  task: "tsk_",
  audit: "aud_",
  event: "evt_",
  alert_rule: "alr_",
  alert: "alt_",
  orchestration: "orc_",
  execution: "exec_",
  trace: "tr_",
  span: "sp_",
  request: "req_",
  idempotency: "idr_",
} as const;

export type IdPrefixName = keyof typeof ID_PREFIX;

/** 生成 ULID 的可注入依赖——测试需要确定性。 */
export interface UlidOptions {
  /** 时间戳（毫秒）。缺省取当前时间。 */
  readonly now?: number;
  /** 10 字节随机源。缺省取 Web Crypto 的 `getRandomValues`。 */
  readonly random?: Uint8Array;
}

/**
 * 生成 26 位 ULID。
 *
 * 时间戳占高 10 位、随机数占低 16 位——这保证**同一毫秒内生成的多个 ULID
 * 在字典序上仍然是递增的**（只要随机部分不落在同一个桶里）。
 */
export function newUlid(options: UlidOptions = {}): string {
  const now = options.now ?? Date.now();
  if (!Number.isInteger(now) || now < 0) {
    throw new Error(`ULID 时间戳必须是非负整数毫秒，收到：${String(now)}`);
  }
  const random = options.random ?? secureRandomBytes(10);
  if (random.length !== 10) {
    throw new Error(`ULID 随机源必须是 10 字节，收到：${random.length}`);
  }

  let out = "";
  // 时间戳：48 位 → 10 个 Base32 字符
  let timestamp = now;
  for (let i = 9; i >= 0; i--) {
    out = CROCKFORD[timestamp % 32] + out;
    timestamp = Math.floor(timestamp / 32);
  }
  // 随机数：80 位 → 16 个 Base32 字符
  let bits = 0;
  let value = 0;
  for (const byte of random) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += CROCKFORD[(value << (5 - bits)) & 31];
  }
  return out;
}

/**
 * 生成带前缀的实体 ID。
 *
 * 前缀不在前缀表里时**抛错**——拼错前缀会绕过 DDL 的 `CHECK (id ~ '^xxx_...')`，
 * 让插入在数据库层才失败，错误信息离原因很远。
 */
export function newId(prefix: IdPrefixName, options: UlidOptions = {}): string {
  return `${ID_PREFIX[prefix]}${newUlid(options)}`;
}

/** 判断一个字符串是否是合法 ULID（26 位 Crockford Base32）。 */
export function isUlid(value: string): boolean {
  if (value.length !== 26) {
    return false;
  }
  for (const char of value) {
    if (!CROCKFORD.includes(char)) {
      return false;
    }
  }
  return true;
}
