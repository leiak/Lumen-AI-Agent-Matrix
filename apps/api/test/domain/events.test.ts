/**
 * 实时事件的**类型闭集**与**幂等键构造** —— 纯函数层（无 IO、无装饰器、无数据库）。
 *
 * 覆盖的契约：
 *   - `docs/platform/audit-events.md` §8.3 与规则 **A-33**（19 种事件类型的闭集；
 *     新增类型必须同步改 `openapi.yaml` 的枚举与该表）；
 *   - `docs/contracts/openapi.yaml` 的 `RealtimeEvent.event_type` 枚举；
 *   - 规则 **A-27**（`dedupe_key` 的四段格式）与 **A-28**（同一动作 + 同一判别串
 *     不得产生第二条记录）。
 *
 * ## 为什么"闭集"值得单独测
 *
 * 事件类型会同时出现在 `event_outbox.event_type`、`openapi` 的枚举、以及控制台
 * 按类型分派处理器的依据里。任何一处多出一个值，另外两处就"不认识"它——
 * 而**不认识**的表现不是报错，是事件被**静默丢弃**（控制台不刷新）。
 *
 * 所以这一族把 `openapi.yaml` 的枚举**逐字抄进测试**（`OPENAPI_EVENT_TYPES`），
 * 与代码里的常量做**逐字 + 逐序**比对：两边一旦漂移立刻红（A-33）。
 *
 * ## 为什么指纹要**规范化**后再哈希
 *
 * 键序不同的两个等价载荷是**同一件事**。若直接对 `JSON.stringify` 取哈希，
 * `{"a":1,"b":2}` 与 `{"b":2,"a":1}` 会算出两个不同的指纹——
 * 于是"重试"变成"上报了两次"，幂等直接失效。
 *
 * 用例编号：TC-EVENT-DOM-1 ~ TC-EVENT-DOM-12。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  REALTIME_EVENT_TYPES,
  isRealtimeEventType,
  parseEventTypesFilter,
} from "../../src/domain/events/realtime-event";
import {
  DEDUPE_SEPARATOR,
  REPORTED_DISCRIMINATOR_PREFIX,
  buildEventFingerprint,
  buildReportedEventDedupeKey,
} from "../../src/application/events/event-dedupe";

/**
 * `openapi.yaml` 的 `RealtimeEvent.event_type` 枚举（**逐字抄写**，A-33）。
 *
 * 这份抄写是本族最有价值的一行断言：它把"代码 ↔ 契约"的漂移变成一次失败，
 * 而不是等到联调时"事件被静默丢弃"。
 */
const OPENAPI_EVENT_TYPES: readonly string[] = [
  "agent.online",
  "agent.offline",
  "agent.degraded",
  "agent.disabled",
  "agent.registered",
  "agent.updated",
  "credential.rotated",
  "credential.revoked",
  "call.started",
  "call.finished",
  "call.failed",
  "task.created",
  "task.updated",
  "task.finished",
  "alert.triggered",
  "alert.resolved",
  "config.updated",
  "orchestration.started",
  "orchestration.finished",
];

describe("实时事件类型的闭集", () => {
  it("TC-EVENT-DOM-1 闭集恰好 19 种（不多不少）", () => {
    expect(REALTIME_EVENT_TYPES).toHaveLength(19);
    // 闭集里不许有重复项——重复会让"19 种"这个说法失去意义。
    expect(new Set(REALTIME_EVENT_TYPES).size).toBe(19);
  });

  it("TC-EVENT-DOM-2 闭集与 openapi 枚举逐字且逐序一致（A-33）", () => {
    expect([...REALTIME_EVENT_TYPES]).toEqual([...OPENAPI_EVENT_TYPES]);
    // 逐个点名确认：任何一个类型漏了或多了一个都会在这里露出来。
    for (const type of OPENAPI_EVENT_TYPES) {
      expect(REALTIME_EVENT_TYPES).toContain(type);
    }
  });

  it("TC-EVENT-DOM-3 闭集之外的取值一律不被接受", () => {
    expect(isRealtimeEventType("task.created")).toBe(true);
    // 拼错、多了空格、换了前缀——都**不是**闭集成员。
    expect(isRealtimeEventType("task.created ")).toBe(false);
    expect(isRealtimeEventType("agent.unknown")).toBe(false);
    expect(isRealtimeEventType("Task.Created")).toBe(false);
    expect(isRealtimeEventType("")).toBe(false);
  });
});

describe("event_types 过滤参数的解析", () => {
  it("TC-EVENT-DOM-4 缺省 / 空串 → undefined（不过滤，订阅全部类型）", () => {
    expect(parseEventTypesFilter(undefined)).toBeUndefined();
    expect(parseEventTypesFilter(null)).toBeUndefined();
    expect(parseEventTypesFilter("")).toBeUndefined();
    // 全是空片段（",,"）同样等于"没给"。
    expect(parseEventTypesFilter(",,")).toBeUndefined();
  });

  it("TC-EVENT-DOM-5 重复的类型去重（task.created,task.created ≡ task.created）", () => {
    expect(parseEventTypesFilter("task.created,task.created")).toEqual(["task.created"]);
    expect(parseEventTypesFilter("task.created,alert.triggered,task.created")).toEqual([
      "task.created",
      "alert.triggered",
    ]);
  });

  it("TC-EVENT-DOM-6 空片段与首尾空白被忽略", () => {
    expect(parseEventTypesFilter("task.created,,alert.triggered")).toEqual([
      "task.created",
      "alert.triggered",
    ]);
    expect(parseEventTypesFilter("  task.updated  ")).toEqual(["task.updated"]);
  });

  it("TC-EVENT-DOM-7 闭集外的类型 → 10001 + details.field=event_types，reason 列出允许取值", () => {
    // 调用方不必翻文档就知道该传什么——允许取值被列进了 reason。
    expect(() => parseEventTypesFilter("alert.trigged")).toThrow(
      expect.objectContaining({
        code: ERROR_CODES.INVALID_PARAM,
        details: expect.objectContaining({
          field: "event_types",
          reason: expect.stringMatching(
            /agent\.online.*alert\.triggered.*orchestration\.finished/s,
          ),
        }),
      }),
    );
  });

  it("TC-EVENT-DOM-8 非字符串取值 → 10001（该参数只接受单值）", () => {
    expect(() => parseEventTypesFilter(123)).toThrow(
      expect.objectContaining({
        code: ERROR_CODES.INVALID_PARAM,
        details: expect.objectContaining({ field: "event_types" }),
      }),
    );
    // 数组也不行——`?event_types=a&event_types=b` 会被 Express 收成数组。
    expect(() => parseEventTypesFilter(["task.created"])).toThrow(
      expect.objectContaining({ code: ERROR_CODES.INVALID_PARAM }),
    );
  });
});

describe("上报事件的指纹与幂等键", () => {
  it("TC-EVENT-DOM-9 键序不同、内容相同的载荷 → 指纹相同", () => {
    const left = buildEventFingerprint({
      event_type: "task.updated",
      payload: { a: 1, b: { c: 2, d: 3 } },
    });
    const right = buildEventFingerprint({
      event_type: "task.updated",
      payload: { b: { d: 3, c: 2 }, a: 1 },
    });

    expect(left).toBe(right);
  });

  it("TC-EVENT-DOM-10 内容不同 → 指纹不同；指纹是 32 位十六进制（截断到 128 位）", () => {
    const base = buildEventFingerprint({
      event_type: "task.updated",
      payload: { a: 1 },
    });
    const changed = buildEventFingerprint({
      event_type: "task.updated",
      payload: { a: 2 },
    });

    expect(base).not.toBe(changed);
    expect(base).toMatch(/^[0-9a-f]{32}$/);
    // 事件类型变了，指纹也必须变——否则"换类型重放"会被误判成重试。
    expect(buildEventFingerprint({ event_type: "task.finished", payload: { a: 1 } })).not.toBe(
      base,
    );
  });

  it("TC-EVENT-DOM-11 dedupe_key 是 <事件类型>:<聚合类型>:<聚合 id>:rep:<指纹>", () => {
    const fingerprint = buildEventFingerprint({
      event_type: "task.updated",
      payload: { a: 1 },
    });
    const key = buildReportedEventDedupeKey({
      event_type: "task.updated",
      aggregate_type: "agent",
      aggregate_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      payload: { a: 1 },
    });

    expect(key).toBe(
      `task.updated${DEDUPE_SEPARATOR}agent${DEDUPE_SEPARATOR}agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8${DEDUPE_SEPARATOR}${REPORTED_DISCRIMINATOR_PREFIX}${DEDUPE_SEPARATOR}${fingerprint}`,
    );
    // 第四段是判别串 `rep:<指纹>`——所以按冒号切是 5 段（第四段自带一个冒号）。
    const parts = key.split(DEDUPE_SEPARATOR);
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe("task.updated");
    expect(parts[1]).toBe("agent");
    expect(parts[2]).toBe("agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
    expect(parts[3]).toBe(REPORTED_DISCRIMINATOR_PREFIX);
    expect(parts[4]).toMatch(/^[0-9a-f]{32}$/);
  });

  it("TC-EVENT-DOM-12 指纹只覆盖客户端提交的字段（服务端补的时间戳不参与）", () => {
    // 客户端**没提交** occurred_at 时，它按"没有"参与计算——
    // 绝不能偷偷换成"服务器现在几点"（否则每次重试都是新指纹，幂等失效）。
    expect(buildEventFingerprint({ event_type: "task.updated", payload: { a: 1 } })).toBe(
      buildEventFingerprint({
        event_type: "task.updated",
        occurred_at: undefined,
        payload: { a: 1 },
      }),
    );

    // 客户端**自己提交**的 occurred_at 则必须参与——它是这次上报的一部分。
    expect(
      buildEventFingerprint({
        event_type: "task.updated",
        occurred_at: "2026-12-27T00:00:00.000Z",
        payload: { a: 1 },
      }),
    ).not.toBe(buildEventFingerprint({ event_type: "task.updated", payload: { a: 1 } }));

    // 幂等键同理：带与不带客户端时刻是两个不同的键。
    const withoutAt = buildReportedEventDedupeKey({
      event_type: "task.updated",
      aggregate_type: "agent",
      aggregate_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      payload: { a: 1 },
    });
    const withAt = buildReportedEventDedupeKey({
      event_type: "task.updated",
      aggregate_type: "agent",
      aggregate_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      occurred_at: "2026-12-27T00:00:00.000Z",
      payload: { a: 1 },
    });
    expect(withoutAt).not.toBe(withAt);
  });
});
