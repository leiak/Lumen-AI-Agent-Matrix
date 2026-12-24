/**
 * 通知**渠道**实现的测试。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §10（R-32 空渠道不发通知、R-34 投递失败
 *     不影响状态流转、R-35 重试 3 次）、R-38（通知内容必须包含的字段）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 11 第 35 ~ 39 条（`console` 永远可达；幂等键在载荷里）。
 *
 * ## 为什么"未接入"要**显式失败**
 *
 * 静默跳过会让 `notify_state` 停在 `pending`，排障时看不出
 * "这个通道根本没接"与"这个通道刚排上队"的区别。显式失败让
 * `last_error` 如实写上"未接入"。
 *
 * 用例编号：TC-ALERT-CH-1 ~ TC-ALERT-CH-13。
 */

import type {
  AlertNotificationChannel,
  AlertNotificationPayload,
} from "@agentvisor/alert/application";

import {
  ConsoleAlertChannel,
  UnconfiguredAlertChannel,
  WebhookAlertChannel,
  createAlertChannels,
  type ChannelLogger,
} from "../src/notification-channels";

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

/** 记录日志调用的假日志器。 */
class FakeLogger implements ChannelLogger {
  readonly infos: { payload: object; message?: string }[] = [];
  readonly warns: { payload: object; message?: string }[] = [];

  info(payload: object, message?: string): void {
    this.infos.push({ payload, message });
  }

  warn(payload: object, message?: string): void {
    this.warns.push({ payload, message });
  }
}

describe("`console` 渠道（永远可达）", () => {
  it("TC-ALERT-CH-1：投递**成功**（不依赖任何外部系统）", async () => {
    const logger = new FakeLogger();
    const channel = new ConsoleAlertChannel(logger);
    await expect(channel.deliver(PAYLOAD)).resolves.toBeUndefined();
  });

  it("TC-ALERT-CH-2：日志里带上 R-38 要求的字段", async () => {
    const logger = new FakeLogger();
    const channel = new ConsoleAlertChannel(logger);
    await channel.deliver(PAYLOAD);
    const payload = logger.infos[0]?.payload as Record<string, unknown>;
    expect(payload["alert_id"]).toBe(PAYLOAD.alert_id);
    expect(payload["rule_id"]).toBe(PAYLOAD.rule_id);
    expect(payload["metric"]).toBe("error_rate");
    expect(payload["metric_value"]).toBe(0.9);
    expect(payload["threshold"]).toBe(0.5);
    expect(payload["window_sec"]).toBe(300);
    expect(payload["severity"]).toBe("critical");
    expect(payload["transition"]).toBe("firing");
  });

  it("TC-ALERT-CH-3：幂等键随日志一起出去（对端据此去重）", async () => {
    const logger = new FakeLogger();
    const channel = new ConsoleAlertChannel(logger);
    await channel.deliver(PAYLOAD);
    const payload = logger.infos[0]?.payload as Record<string, unknown>;
    expect(payload["idempotency_key"]).toBe(`alt_${ULID}:firing`);
  });

  it("TC-ALERT-CH-4：没有 `target_id` 时写 `null`（不写 `undefined`）", async () => {
    const logger = new FakeLogger();
    const channel = new ConsoleAlertChannel(logger);
    await channel.deliver({ ...PAYLOAD, target_id: undefined });
    const payload = logger.infos[0]?.payload as Record<string, unknown>;
    expect(payload["target_id"]).toBeNull();
  });
});

describe("`webhook` 渠道", () => {
  /** 记录调用参数的假 fetch。 */
  function fakeFetch(ok: boolean, status: number) {
    return jest.fn(
      async (
        _url: string,
        _init?: { method?: string; body?: string; headers?: Record<string, string> },
      ) => ({ ok, status }),
    );
  }

  it("TC-ALERT-CH-5：地址未配置 → **显式失败**（不是静默跳过）", async () => {
    const channel = new WebhookAlertChannel(undefined);
    await expect(channel.deliver(PAYLOAD)).rejects.toThrow("ALERT_WEBHOOK_URL 未设置");
  });

  it("TC-ALERT-CH-6：地址是空串 → 同样失败", async () => {
    const channel = new WebhookAlertChannel("   ");
    await expect(channel.deliver(PAYLOAD)).rejects.toThrow("ALERT_WEBHOOK_URL 未设置");
  });

  it("TC-ALERT-CH-7：2xx → 投递成功", async () => {
    const fetchImpl = fakeFetch(true, 204);
    const channel = new WebhookAlertChannel("http://hooks.example/alert", fetchImpl as never);
    await expect(channel.deliver(PAYLOAD)).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("TC-ALERT-CH-8：非 2xx → 失败，且错误里带**状态码**", async () => {
    const fetchImpl = fakeFetch(false, 500);
    const channel = new WebhookAlertChannel("http://hooks.example/alert", fetchImpl as never);
    await expect(channel.deliver(PAYLOAD)).rejects.toThrow("webhook 投递失败：HTTP 500");
  });

  it("TC-ALERT-CH-9：请求体是**通知载荷本身**（含幂等键）", async () => {
    const fetchImpl = fakeFetch(true, 200);
    const channel = new WebhookAlertChannel("http://hooks.example/alert", fetchImpl as never);
    await channel.deliver(PAYLOAD);
    const init = fetchImpl.mock.calls[0]?.[1] ?? {};
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body ?? "{}")).toMatchObject({
      idempotency_key: `alt_${ULID}:firing`,
      alert_id: `alt_${ULID}`,
    });
  });

  it("TC-ALERT-CH-10：请求打向配置的地址", async () => {
    const fetchImpl = fakeFetch(true, 200);
    const channel = new WebhookAlertChannel("http://hooks.example/alert", fetchImpl as never);
    await channel.deliver(PAYLOAD);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("http://hooks.example/alert");
  });
});

describe("`email` / `im` 渠道（平台尚未接入）", () => {
  it("TC-ALERT-CH-11：显式失败，原因写明**未接入**", () => {
    // 渠道**同步抛出**：调用方 `await` 时同步抛出与 rejected promise 一样被捕获，
    // 但不会留下"无人接住的 rejected promise"。
    const email = new UnconfiguredAlertChannel("email", "邮件");
    expect(() => email.deliver(PAYLOAD)).toThrow("平台尚未接入邮件通道");
    const im = new UnconfiguredAlertChannel("im", "企业 IM");
    expect(() => im.deliver(PAYLOAD)).toThrow("平台尚未接入企业 IM通道");
  });

  it("TC-ALERT-CH-12：渠道**名字**如实保留（`notify_state` 的键）", async () => {
    expect(new UnconfiguredAlertChannel("email", "邮件").name).toBe("email");
    expect(new UnconfiguredAlertChannel("im", "企业 IM").name).toBe("im");
  });
});

describe("渠道装配", () => {
  it("TC-ALERT-CH-13：四个渠道齐全，顺序固定", () => {
    const channels = createAlertChannels({
      logger: new FakeLogger(),
      webhookUrl: "http://hooks.example/alert",
    });
    expect(channels.map((channel: AlertNotificationChannel) => channel.name)).toEqual([
      "console",
      "webhook",
      "email",
      "im",
    ]);
  });
});
