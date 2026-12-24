/**
 * ULID 与 ID 前缀的单元测试。
 *
 * 断言的重点是**格式必须匹配 DDL 的 CHECK 约束**（`^agt_[0-9A-HJKMNP-TV-Z]{26}$`）——
 * ID 生成错了要到插入数据库时才报错，离原因太远。
 */

import { ID_PREFIX, isUlid, newId, newUlid } from "../src/ids";

describe("newUlid", () => {
  it("长度为 26", () => {
    expect(newUlid()).toHaveLength(26);
  });

  it("只使用 Crockford Base32 字母表（不含 I / L / O / U）", () => {
    for (let i = 0; i < 50; i++) {
      expect(newUlid()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    }
  });

  it("时间戳占高 10 位且可解码回毫秒数", () => {
    const now = 1_700_000_000_000;
    const ulid = newUlid({ now, random: new Uint8Array(10) });
    // 前 10 个字符是 48 位时间戳的大端编码
    let decoded = 0;
    for (const char of ulid.slice(0, 10)) {
      decoded = decoded * 32 + "0123456789ABCDEFGHJKMNPQRSTVWXYZ".indexOf(char);
    }
    expect(decoded).toBe(now);
  });

  it("同一毫秒内不同随机源得到不同 ULID", () => {
    const now = 1_700_000_000_000;
    const a = newUlid({ now, random: new Uint8Array(10) });
    const b = newUlid({ now, random: new Uint8Array(10).fill(255) });
    expect(a).not.toBe(b);
  });

  it("时间戳递增时 ULID 字典序递增", () => {
    const a = newUlid({ now: 1_700_000_000_000, random: new Uint8Array(10) });
    const b = newUlid({ now: 1_700_000_000_001, random: new Uint8Array(10) });
    expect(a < b).toBe(true);
  });

  it("非法时间戳被拒绝", () => {
    expect(() => newUlid({ now: -1 })).toThrow(/非负整数/);
    expect(() => newUlid({ now: 1.5 })).toThrow(/非负整数/);
  });

  it("随机源长度必须是 10 字节", () => {
    expect(() => newUlid({ random: new Uint8Array(8) })).toThrow(/10 字节/);
  });

  it("运行时没有密码学安全的随机源时**直接报错**（不静默降级）", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      expect(() => newUlid()).toThrow(/密码学安全的随机源/);
    } finally {
      if (descriptor !== undefined) {
        Object.defineProperty(globalThis, "crypto", descriptor);
      }
    }
  });

  it("随机源存在但没有 getRandomValues 时同样报错", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      value: {},
      configurable: true,
      writable: true,
    });
    try {
      expect(() => newUlid()).toThrow(/密码学安全的随机源/);
    } finally {
      if (descriptor !== undefined) {
        Object.defineProperty(globalThis, "crypto", descriptor);
      }
    }
  });
});

describe("newId", () => {
  it("拼接前缀与 ULID", () => {
    const id = newId("agent", { now: 1_700_000_000_000, random: new Uint8Array(10) });
    expect(id).toMatch(/^agt_[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("前缀表覆盖术语表 §7 的全部实体前缀", () => {
    expect(Object.keys(ID_PREFIX).length).toBeGreaterThan(15);
    expect(ID_PREFIX.agent).toBe("agt_");
    expect(ID_PREFIX.version).toBe("agv_");
    expect(ID_PREFIX.capability).toBe("cap_");
    expect(ID_PREFIX.deployment).toBe("dep_");
    expect(ID_PREFIX.instance).toBe("inst_");
    expect(ID_PREFIX.credential).toBe("cred_");
    expect(ID_PREFIX.alert_rule).toBe("alr_");
    expect(ID_PREFIX.alert).toBe("alt_");
  });

  it("不给 options 也能生成（时间戳与随机源都走缺省）", () => {
    expect(newId("agent")).toMatch(/^agt_[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});

describe("isUlid", () => {
  it("接受合法 ULID", () => {
    expect(isUlid(newUlid())).toBe(true);
  });

  it("拒绝长度不对或含非法字符的串", () => {
    expect(isUlid("")).toBe(false);
    expect(isUlid("abc")).toBe(false);
    expect(isUlid(`${"0".repeat(25)}I`)).toBe(false);
  });
});
