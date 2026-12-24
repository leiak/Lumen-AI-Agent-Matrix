/**
 * 通知**投递**的测试：重试次数、指数退避、渠道隔离。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §10（R-33 `notify_state` 结构、R-34 投递失败
 *     不影响状态流转、R-35 重试 3 次 + 指数退避）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 11 第 36 ~ 39 条（重试 3 次、指数退避、`console` 永远可达、幂等键）。
 *
 * ## 为什么退避要**可断言**
 *
 * "重试 3 次"如果只写在文档里，就没人知道它到底是重试了 3 次还是 30 次。
 * 所以这里把 `sleep` 换成记录调用的假函数——于是"等了多久"变成一个
 * **可被断言的事实**，而不是"跑一次看看要多久"。
 *
 * 用例编号：TC-ALERT-NOTIFY-1 ~ TC-ALERT-NOTIFY-12。
 */

import {
  dispatchAlertNotifications,
  type AlertNotificationChannel,
  type AlertNotificationPayload,
} from "@agentvisor/alert/application";

const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

const PAYLOAD: AlertNotificationPayload = {
  idempotency_key: `alt_${ULID}:firing`,
  alert_id: `alt_${ULID}`,
  rule_id: `alr_${ULID}`,
  rule_name: "错误率超阈值",
  target_type: "agent",
  target_id: `agt_${ULID}`,
  metric: "error_rate",
  metric_value: 0.9,
  threshold: 0.5,
  window_sec: 300,
  severity: "critical",
  transition: "firing",
  trace_id: undefined,
};

/** 假渠道：可配置"前 N 次失败，之后成功"。 */
class FakeChannel implements AlertNotificationChannel {
  readonly name: "console" | "webhook" | "email" | "im";
  attempts = 0;
  payloads: AlertNotificationPayload[] = [];

  constructor(
    name: "console" | "webhook" | "email" | "im",
    private readonly failuresBeforeSuccess: number = 0,
  ) {
    this.name = name;
  }

  async deliver(payload: AlertNotificationPayload): Promise<void> {
    this.attempts += 1;
    this.payloads.push(payload);
    if (this.attempts <= this.failuresBeforeSuccess) {
      throw new Error(`投递失败 #${String(this.attempts)}`);
    }
  }
}

/** 记录退避时长的假等待。 */
function fakeSleep(): { sleep: (ms: number) => Promise<void>; waits: number[] } {
  const waits: number[] = [];
  return {
    waits,
    sleep: async (ms: number): Promise<void> => {
      waits.push(ms);
    },
  };
}

describe("投递成功", () => {
  it("TC-ALERT-NOTIFY-1：一次成功 → `sent`，尝试 1 次", async () => {
    const channel = new FakeChannel("console");
    const result = await dispatchAlertNotifications([channel], PAYLOAD);
    expect(result.failed).toBe(false);
    expect(result.deliveries).toHaveLength(1);
    expect(result.deliveries[0]?.state).toBe("sent");
    expect(result.deliveries[0]?.attempts).toBe(1);
    expect(result.deliveries[0]?.last_error).toBeNull();
    expect(result.deliveries[0]?.sent_at).not.toBeNull();
  });

  it("TC-ALERT-NOTIFY-2：载荷原样送到渠道（含幂等键）", async () => {
    const channel = new FakeChannel("webhook");
    await dispatchAlertNotifications([channel], PAYLOAD);
    expect(channel.payloads[0]).toBe(PAYLOAD);
    expect(channel.payloads[0]?.idempotency_key).toBe(`alt_${ULID}:firing`);
  });
});

describe("重试与退避（R-35）", () => {
  it("TC-ALERT-NOTIFY-3：连续失败 → 一共尝试 **3** 次", async () => {
    const channel = new FakeChannel("email", Number.POSITIVE_INFINITY);
    const { sleep } = fakeSleep();
    const result = await dispatchAlertNotifications([channel], PAYLOAD, { sleep });
    expect(channel.attempts).toBe(3);
    expect(result.deliveries[0]?.state).toBe("failed");
    expect(result.deliveries[0]?.attempts).toBe(3);
    expect(result.failed).toBe(true);
  });

  it("TC-ALERT-NOTIFY-4：退避是**指数**的 —— 1000ms 然后 2000ms", async () => {
    const channel = new FakeChannel("email", Number.POSITIVE_INFINITY);
    const { sleep, waits } = fakeSleep();
    await dispatchAlertNotifications([channel], PAYLOAD, { sleep, baseDelayMs: 1000 });
    expect(waits).toEqual([1000, 2000]);
  });

  it("TC-ALERT-NOTIFY-5：最后一次失败后**不再等待**", async () => {
    const channel = new FakeChannel("email", Number.POSITIVE_INFINITY);
    const { sleep, waits } = fakeSleep();
    await dispatchAlertNotifications([channel], PAYLOAD, { sleep });
    // 3 次尝试 = 2 次等待（第 3 次失败后不再等）
    expect(waits).toHaveLength(2);
  });

  it("TC-ALERT-NOTIFY-6：第 2 次成功 → `sent`，尝试 2 次", async () => {
    const channel = new FakeChannel("email", 1);
    const { sleep } = fakeSleep();
    const result = await dispatchAlertNotifications([channel], PAYLOAD, { sleep });
    expect(channel.attempts).toBe(2);
    expect(result.deliveries[0]?.state).toBe("sent");
    expect(result.failed).toBe(false);
  });

  it("TC-ALERT-NOTIFY-7：失败原因被记进 `last_error`", async () => {
    const channel = new FakeChannel("email", Number.POSITIVE_INFINITY);
    const { sleep } = fakeSleep();
    const result = await dispatchAlertNotifications([channel], PAYLOAD, { sleep });
    expect(result.deliveries[0]?.last_error).toContain("投递失败 #3");
  });

  it("TC-ALERT-NOTIFY-8：失败时 `sent_at` 为 `null`", async () => {
    const channel = new FakeChannel("email", Number.POSITIVE_INFINITY);
    const { sleep } = fakeSleep();
    const result = await dispatchAlertNotifications([channel], PAYLOAD, { sleep });
    expect(result.deliveries[0]?.sent_at).toBeNull();
  });
});

describe("渠道之间**互不影响**（R-34）", () => {
  it("TC-ALERT-NOTIFY-9：一个渠道失败，其它渠道照常投递", async () => {
    const broken = new FakeChannel("webhook", Number.POSITIVE_INFINITY);
    const healthy = new FakeChannel("console");
    const { sleep } = fakeSleep();
    const result = await dispatchAlertNotifications([broken, healthy], PAYLOAD, { sleep });
    expect(result.deliveries).toHaveLength(2);
    expect(result.deliveries[0]?.state).toBe("failed");
    expect(result.deliveries[1]?.state).toBe("sent");
    expect(healthy.attempts).toBe(1);
    expect(result.failed).toBe(true);
  });

  it("TC-ALERT-NOTIFY-10：渠道**按顺序**投递（先 console 后 webhook）", async () => {
    const console_ = new FakeChannel("console");
    const webhook = new FakeChannel("webhook");
    const result = await dispatchAlertNotifications([console_, webhook], PAYLOAD);
    expect(result.deliveries.map((item) => item.channel)).toEqual(["console", "webhook"]);
  });

  it("TC-ALERT-NOTIFY-11：空渠道列表 → 没有投递，也没有失败", async () => {
    const result = await dispatchAlertNotifications([], PAYLOAD);
    expect(result.deliveries).toEqual([]);
    expect(result.failed).toBe(false);
  });
});

describe("时钟是**注入**的（便于断言 `sent_at`）", () => {
  it("TC-ALERT-NOTIFY-12：`sent_at` 来自注入的时钟", async () => {
    const channel = new FakeChannel("console");
    const fixed = new Date("2026-12-20T08:00:00.000Z");
    const result = await dispatchAlertNotifications([channel], PAYLOAD, { now: () => fixed });
    expect(result.deliveries[0]?.sent_at).toBe("2026-12-20T08:00:00.000Z");
  });
});
