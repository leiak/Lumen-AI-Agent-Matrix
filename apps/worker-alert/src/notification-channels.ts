/**
 * 告警通知的**渠道实现**。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §10（R-32 空渠道不发通知、R-33 `notify_state` 结构、
 *     R-34 投递失败不影响状态流转、R-35 重试 3 次指数退避）、R-38（通知内容必须包含的字段）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 11 第 35 ~ 39 条。
 *
 * ## 四个渠道，三种现实
 *
 * | 渠道      | 实现                                    | 失败可能                       |
 * | --------- | --------------------------------------- | ------------------------------ |
 * | `console` | 写结构化日志（控制台读的是 `alerts` 表）| **无**——永远可达（决策 11 §38） |
 * | `webhook` | HTTP POST 到平台级回调地址              | 有（网络 / 地址未配置 / 非 2xx）|
 * | `email`   | 平台尚未接入邮件通道                     | 有（恒失败，明确说明原因）     |
 * | `im`      | 平台尚未接入 IM 机器人通道               | 有（恒失败，明确说明原因）     |
 *
 * ## 为什么"未接入"要**显式失败**而不是静默跳过
 *
 * R-34 规定投递失败**不影响**状态流转，投递结果只体现在 `notify_state` 上。
 * 所以一个恒失败的渠道是**合法**的——但它**必须**显式失败：
 * 静默跳过会让控制台上的 `notify_state` 停在 `pending`，
 * 排障时看不出"这个渠道根本没接"与"这个渠道刚排上队"的区别。
 *
 * ## 幂等键在**载荷**里
 *
 * 决策 11 第 39 条：通知的幂等键是 `(alert_id, 状态迁移)`。
 * 它由用例层算好放进 `payload.idempotency_key`，渠道原样带给对端——
 * 对端据此去重，引擎重启重试也不会重复处理。
 *
 * 本文件属于 infrastructure 层：允许碰外部系统（工程规范 ES-12）。
 */

import type {
  AlertNotificationChannel,
  AlertNotificationPayload,
} from "@agentvisor/alert/application";

/** 渠道实现用到的最小日志接口（结构化日志由 `@agentvisor/logger` 提供）。 */
export interface ChannelLogger {
  info(payload: object, message?: string): void;
  warn(payload: object, message?: string): void;
}

/** webhook 投递的超时（毫秒）——平台级常量，**不是**可调项（决策 8 的同一纪律）。 */
const WEBHOOK_TIMEOUT_MS = 5000;

/** 渠道实现的可注入依赖（测试可替换）。 */
export interface AlertChannelOptions {
  /** `console` 渠道的日志器。 */
  readonly logger: ChannelLogger;
  /** `webhook` 渠道的目标地址；未配置时该渠道恒失败。 */
  readonly webhookUrl: string | undefined;
}

/**
 * `console` 渠道：写结构化日志。
 *
 * 它**永远成功**——控制台的告警中心读的是 `alerts` 表本身，
 * 不依赖任何外部投递（决策 11 第 38 条）。
 */
export class ConsoleAlertChannel implements AlertNotificationChannel {
  readonly name = "console" as const;

  constructor(private readonly logger: ChannelLogger) {}

  deliver(payload: AlertNotificationPayload): Promise<void> {
    this.logger.info(
      {
        alert_id: payload.alert_id,
        rule_id: payload.rule_id,
        rule_name: payload.rule_name,
        transition: payload.transition,
        severity: payload.severity,
        metric: payload.metric,
        metric_value: payload.metric_value,
        threshold: payload.threshold,
        window_sec: payload.window_sec,
        target_type: payload.target_type,
        target_id: payload.target_id ?? null,
        idempotency_key: payload.idempotency_key,
      },
      "告警通知（console 渠道）",
    );
    return Promise.resolve();
  }
}

/**
 * `webhook` 渠道：HTTP POST 到平台级回调地址。
 *
 * 地址来自配置 `ALERT_WEBHOOK_URL`（未配置 → 恒失败，原因明确）。
 * 请求体是**通知载荷本身**，其中带幂等键 `idempotency_key`。
 */
export class WebhookAlertChannel implements AlertNotificationChannel {
  readonly name = "webhook" as const;

  constructor(
    private readonly webhookUrl: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async deliver(payload: AlertNotificationPayload): Promise<void> {
    const url = this.webhookUrl;
    if (url === undefined || url.trim() === "") {
      throw new Error("未配置投递目标：ALERT_WEBHOOK_URL 未设置");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`webhook 投递失败：HTTP ${String(response.status)}`);
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * `email` / `im` 渠道：平台**尚未接入**的外部投递。
 *
 * 显式失败（而不是静默跳过），让 `notify_state.<channel>.last_error` 如实写上
 * "未接入"——排障时能一眼看出是**通道没配**而不是**投递超时**。
 */
export class UnconfiguredAlertChannel implements AlertNotificationChannel {
  constructor(
    readonly name: "email" | "im",
    private readonly label: string,
  ) {}

  deliver(_payload: AlertNotificationPayload): Promise<void> {
    // 同步抛出：调用方在 `try` 里 `await`，同步抛出与 rejected promise
    // 会被**同样**地捕获，而同步抛出不会产生"无人接住的 rejected promise"。
    throw new Error(`未配置投递目标：平台尚未接入${this.label}通道`);
  }
}

/** 构造平台的全部通知渠道。 */
export function createAlertChannels(
  options: AlertChannelOptions,
): readonly AlertNotificationChannel[] {
  return [
    new ConsoleAlertChannel(options.logger),
    new WebhookAlertChannel(options.webhookUrl),
    new UnconfiguredAlertChannel("email", "邮件"),
    new UnconfiguredAlertChannel("im", "企业 IM"),
  ];
}
