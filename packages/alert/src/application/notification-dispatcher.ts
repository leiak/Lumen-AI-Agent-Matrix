/**
 * 告警通知的**投递**（重试与退避）。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §10（R-32 空渠道不发通知、R-33 `notify_state` 结构、
 *     R-34 投递失败不影响状态流转、R-35 重试 3 次指数退避）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 11（通知语义：重试 3 次、指数退避、`console` 永远可达）。
 *
 * ## 为什么投递**不**在状态事务里
 *
 * R-34：渠道投递失败**不影响**实例的状态流转。
 * 所以投递必须发生在**事务之外**——否则一个卡住的 webhook 会把
 * 数据库事务一起挂住，而事务一挂住，去抖计数就写不进去。
 *
 * ## 为什么重试次数是 **3**、而不是可配置
 *
 * R-35 与决策 11 第 37 条把它钉成平台级默认值。
 * 告警的"及时性"和"可靠性"是一对矛盾，而**这条链路上没有人在等**——
 * 通知晚到几秒没关系，漏掉一次才要命。所以重试 3 次是**够用**的取值，
 * 把它变成可配置项只会多出一个没人调、但**调错了就静默丢通知**的旋钮。
 *
 * ## `sleep` 是注入的
 *
 * 退避要真的等 1s / 2s——单元测试里等 3 秒是不可接受的。
 * 所以等待函数与时钟都是**注入的**：测试里换成一个立即 resolve 的假函数，
 * 于是"重试 3 次"这条路径可以被**确定性地**断言。
 */

import type { AlertChannel } from "../domain/alert-capability";
import type { AlertChannelDeliveryResult, AlertNotificationPayload } from "./alert-evaluation.port";

/** 一个通知渠道（`console` / `webhook` / `email` / `im`）。 */
export interface AlertNotificationChannel {
  readonly name: AlertChannel;
  /**
   * 投递一次。
   *
   * @throws 投递失败（渠道不可达、目标未配置、外部返回错误……）。
   */
  deliver(payload: AlertNotificationPayload): Promise<void>;
}

/** 投递选项（测试可覆盖生产默认值）。 */
export interface NotificationDispatchOptions {
  /** 最大尝试次数（R-35：3）。 */
  readonly maxAttempts?: number;
  /** 退避基数（毫秒；第 n 次失败后等待 `base * 2^(n-1)`）。 */
  readonly baseDelayMs?: number;
  /** 等待函数（测试注入立即 resolve 的假实现）。 */
  readonly sleep?: (ms: number) => Promise<void>;
  /** 时钟（测试注入固定时刻）。 */
  readonly now?: () => Date;
}

/** 投递结果。 */
export interface NotificationDispatchResult {
  readonly deliveries: readonly AlertChannelDeliveryResult[];
  /** 是否有渠道投递失败（失败**不**影响状态流转，R-34）。 */
  readonly failed: boolean;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 1000;

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * 逐渠道投递通知。
 *
 * 渠道之间**互不影响**：一个渠道失败不会阻断其它渠道——
 * 通知是"尽力而为"的补充，不是状态流转的前提（R-34）。
 */
export async function dispatchAlertNotifications(
  channels: readonly AlertNotificationChannel[],
  payload: AlertNotificationPayload,
  options: NotificationDispatchOptions = {},
): Promise<NotificationDispatchResult> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const sleep = options.sleep ?? realSleep;
  const now = options.now ?? ((): Date => new Date());

  const deliveries: AlertChannelDeliveryResult[] = [];
  for (const channel of channels) {
    deliveries.push(await deliverWithRetry(channel, payload, maxAttempts, baseDelayMs, sleep, now));
  }

  return {
    deliveries,
    failed: deliveries.some((item) => item.state === "failed"),
  };
}

/** 单个渠道的投递（含重试与退避）。 */
async function deliverWithRetry(
  channel: AlertNotificationChannel,
  payload: AlertNotificationPayload,
  maxAttempts: number,
  baseDelayMs: number,
  sleep: (ms: number) => Promise<void>,
  now: () => Date,
): Promise<AlertChannelDeliveryResult> {
  let attempts = 0;
  let lastError: string | null = null;

  while (attempts < maxAttempts) {
    attempts += 1;
    try {
      await channel.deliver(payload);
      return {
        channel: channel.name,
        state: "sent",
        attempts,
        last_error: null,
        sent_at: now().toISOString(),
      };
    } catch (error) {
      lastError = describeError(error);
      if (attempts < maxAttempts) {
        // 指数退避：第 1 次失败等 1×base，第 2 次等 2×base……
        await sleep(baseDelayMs * 2 ** (attempts - 1));
      }
    }
  }

  // 达重试上限仍失败：置 `failed` 并保留 `last_error`（R-35）。
  return {
    channel: channel.name,
    state: "failed",
    attempts,
    last_error: lastError,
    sent_at: null,
  };
}

/** 把异常压成一句人类可读的话（不泄漏堆栈与敏感信息）。 */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
