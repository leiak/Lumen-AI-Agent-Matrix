/**
 * 告警的**去抖判定**与**实例状态机**（纯函数）。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §6（R-15 ~ R-21：去抖 N=2 / M=3 / 60s）、
 *     §7（R-22 ~ R-25：实例生命周期）、§11（R-39 / R-40：计算示例）、
 *     R-36（同一规则 + 同一目标最多一条 `firing`）、R-37（哪些迁移要通知）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 8（去抖计数落在 `alert_rules` 一侧，归零时机逐条列明）、
 *     决策 9（实例生命周期与抑制）、决策 11（通知语义）。
 *
 * ## 为什么这里是**纯函数**
 *
 * 这一层决定"要不要建实例、要不要恢复、要不要通知"——
 * 它是整个引擎里**最容易出错**、也**最不该**有副作用的一层。
 * 做成纯函数之后：
 *   - 去抖的每一条边界（N / M 的临界、计数归零时机）都能被**逐格**断言；
 *   - 它不碰数据库、不碰指标后端，所以"查询失败"与"条件不满足"这两种
 *     **输入**根本不会混进来——查询失败在**调用方**就被拦住了（决策 12）。
 *
 * ## 计数挂在**规则**一侧，不挂实例一侧（决策 8）
 *
 * 未达 N 次时**还不存在实例**（R-15 的静默期），计数无处可放；
 * 恢复侧在实例尚为 `firing` 时才有恢复计数。规则级计数是唯一能同时
 * 承载"触发前"与"恢复前"两个阶段的位置。
 */

/** 触发去抖 N：连续 N 个评估周期满足条件才创建告警实例（R-15）。 */
export const ALERT_STRIKE_THRESHOLD = 2;

/** 恢复去抖 M：连续 M 个评估周期不满足条件才置为 `resolved`（R-17）。 */
export const ALERT_RECOVERY_THRESHOLD = 3;

/** 评估周期（秒）——R-43 的默认周期。 */
export const ALERT_EVALUATION_INTERVAL_SEC = 60;

/** 一次状态迁移的**名字**（通知幂等键的组成部分，决策 11 第 39 条）。 */
export type AlertTransition = "firing" | "resolved" | "refiring";

/** 引擎在流转时关心的**实例状态**。 */
export interface AlertInstanceState {
  readonly id: string;
  /** 只有 `firing` / `acked` 会被引擎读到（`resolved` 是终态，R-22）。 */
  readonly status: "firing" | "acked";
  /** 实例首次创建时刻（R-39：静默期不计入）。 */
  readonly started_at: string;
  readonly ack_by: string | undefined;
  readonly ack_at: string | undefined;
}

/** 去抖判定的输入。 */
export interface AlertEvaluationInput {
  /** 本轮条件是否满足（**不含**"查询失败"——失败在调用方就被拦下）。 */
  readonly conditionMet: boolean;
  /** 规则当前的 `strike_count`。 */
  readonly strikeCount: number;
  /** 规则当前的 `recovery_count`。 */
  readonly recoveryCount: number;
  /** 当前活跃实例（`firing` / `acked`）；没有则为 `undefined`。 */
  readonly instance: AlertInstanceState | undefined;
}

/** 去抖判定的结果。 */
export interface AlertEvaluationOutcome {
  /** 本轮的动作。 */
  readonly action: "none" | "create" | "update" | "resolve" | "retrigger";
  /** 迁移后的 `strike_count`。 */
  readonly nextStrikeCount: number;
  /** 迁移后的 `recovery_count`。 */
  readonly nextRecoveryCount: number;
  /** 是否需要发通知（R-37）。 */
  readonly notify: boolean;
  /** 本轮发生的**状态迁移**（无迁移则为 `undefined`）。 */
  readonly transition: AlertTransition | undefined;
}

/**
 * 比较符求值。
 *
 * `null`（查询无结果）在**调用方**已被归一成 `0`（R-40），
 * 所以这里收不到 `null`。
 */
export function satisfiesCondition(
  value: number,
  operator: "gt" | "gte" | "lt" | "lte" | "eq",
  threshold: number,
): boolean {
  switch (operator) {
    case "gt":
      return value > threshold;
    case "gte":
      return value >= threshold;
    case "lt":
      return value < threshold;
    case "lte":
      return value <= threshold;
    case "eq":
      return value === threshold;
    default:
      return false;
  }
}

/**
 * 把"查询成功但无结果"的 `null` 归一成 `0`（R-40）。
 *
 * **只有**查询**成功**时才会走到这里——查询**失败**是抛错，
 * 根本到不了归一这一步（ADR-0018 决策 12 第 42 条）。
 */
export function normalizeMetricValue(value: number | null): number {
  return value ?? 0;
}

/**
 * 去抖判定 + 状态机（**纯函数**）。
 *
 * ## 逐条对应决策 8 第 28 条的五条归零规则
 *
 * | 条件     | 实例          | 动作                                              |
 * | -------- | ------------- | ------------------------------------------------- |
 * | 满足     | 无            | `strike+1`；达 N → **建实例**（两个计数归零）      |
 * | 满足     | 无（未达 N）  | `strike+1`，**不建实例**                           |
 * | 满足     | `firing`      | 更新 `metric_value` / `message`，两个计数归零      |
 * | 满足     | `acked`       | `strike+1`；达 N → **回到 `firing`**（清 ack）     |
 * | 不满足   | `firing`/`acked` | `recovery+1`；达 M → **置 `resolved`**            |
 * | 不满足   | 无            | `recovery+1`（无实例可恢复）                       |
 */
export function evaluateAlertState(input: AlertEvaluationInput): AlertEvaluationOutcome {
  if (input.conditionMet) {
    return evaluateSatisfied(input);
  }
  return evaluateUnsatisfied(input);
}

/** 条件满足分支。 */
function evaluateSatisfied(input: AlertEvaluationInput): AlertEvaluationOutcome {
  const instance = input.instance;

  // 没有实例：走触发去抖（R-15 的静默期）。
  if (instance === undefined) {
    const strike = input.strikeCount + 1;
    if (strike >= ALERT_STRIKE_THRESHOLD) {
      // 达 N：建实例，两个计数归零（决策 8 第 28 条第 1 款）。
      return {
        action: "create",
        nextStrikeCount: 0,
        nextRecoveryCount: 0,
        notify: true,
        transition: "firing",
      };
    }
    // 未达 N：只加计数，**不创建实例**、**不发通知**。
    return {
      action: "none",
      nextStrikeCount: strike,
      nextRecoveryCount: 0,
      notify: false,
      transition: undefined,
    };
  }

  // 已有 `firing` 实例：更新既有实例，不新建（R-36）。
  if (instance.status === "firing") {
    return {
      action: "update",
      nextStrikeCount: 0,
      nextRecoveryCount: 0,
      notify: false,
      transition: undefined,
    };
  }

  // `acked` 实例：条件再次**连续**满足 N 次才回到 `firing`（R-18）。
  const strike = input.strikeCount + 1;
  if (strike >= ALERT_STRIKE_THRESHOLD) {
    return {
      action: "retrigger",
      nextStrikeCount: 0,
      nextRecoveryCount: 0,
      notify: true,
      transition: "refiring",
    };
  }
  return {
    action: "none",
    nextStrikeCount: strike,
    nextRecoveryCount: 0,
    notify: false,
    transition: undefined,
  };
}

/** 条件不满足分支。 */
function evaluateUnsatisfied(input: AlertEvaluationInput): AlertEvaluationOutcome {
  const instance = input.instance;
  const recovery = input.recoveryCount + 1;

  // 没有实例：没有可恢复的对象，只记计数。
  if (instance === undefined) {
    if (recovery >= ALERT_RECOVERY_THRESHOLD) {
      // 达 M 但无实例可恢复：计数归零，动作仍为空。
      return {
        action: "none",
        nextStrikeCount: 0,
        nextRecoveryCount: 0,
        notify: false,
        transition: undefined,
      };
    }
    return {
      action: "none",
      nextStrikeCount: 0,
      nextRecoveryCount: recovery,
      notify: false,
      transition: undefined,
    };
  }

  // 已有实例：未达 M 时**保持原状态**（R-16）。
  if (recovery < ALERT_RECOVERY_THRESHOLD) {
    return {
      action: "none",
      nextStrikeCount: 0,
      nextRecoveryCount: recovery,
      notify: false,
      transition: undefined,
    };
  }

  // 达 M：置 `resolved`，恢复计数归零（R-17）。
  return {
    action: "resolve",
    nextStrikeCount: 0,
    nextRecoveryCount: 0,
    notify: true,
    transition: "resolved",
  };
}
