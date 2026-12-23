/**
 * 调用流水页的结论条（一屏一结论，VS-05）。
 *
 * 规则：
 * - **VS-05**：页面顶部一行结论，给出**判断**而不是数据复述。
 * - **VS-17**：结论条必须**含判断**并且**可点击跳到对应明细**。
 *
 * ## 判断怎么分档
 *
 * 分档依据是**责任方**，不是失败的"严重程度"直觉：
 * - `platform_error` / `adapter_error`：**平台侧**出错——平台自己的问题，判"异常"；
 * - `timeout` / `rejected` / `biz_error`：智能体侧或调用方的结果，判"需关注"；
 * - `success`：正常。
 *
 * ## 统计口径（重要）
 *
 * 统计的是**当前页**的记录，**不是整个项目**。平台没有"项目级调用汇总"端点，
 * 前端**不得**自己造一个"项目成功率"的口径（CV-01），因此结论条必须显式标注
 * 统计范围，避免被误读成项目级结论。
 *
 * 另外：默认隐藏调试调用（CV-19），所以这里的计数**不含**调试调用。
 */
import type { CallOutcome, CallRecord } from "../../api/calls";
import { useI18n } from "../../i18n/I18nContext";

export interface CallConclusionBarProps {
  /** 当前页的调用记录。 */
  readonly items: readonly CallRecord[];
  /** 点击判断 → 跳到对应明细（由页面转成 `result` 筛选条件）。 */
  readonly onFocus: (result: CallOutcome) => void;
}

/** 平台侧错误：判"异常"。 */
const CRITICAL_OUTCOMES: readonly CallOutcome[] = ["platform_error", "adapter_error"];

/** 需要关注但不一定是平台问题的结果。 */
const ATTENTION_OUTCOMES: readonly CallOutcome[] = ["timeout", "rejected", "biz_error"];

/**
 * 严重度顺序（点击判断时跳到**最严重**的那一类）。
 *
 * 顺序本身就是契约的一部分：它是"平台上一次调用失败，先看哪一类"的答案。
 */
const SEVERITY_ORDER: readonly CallOutcome[] = [
  "platform_error",
  "adapter_error",
  "timeout",
  "rejected",
  "biz_error",
];

export function CallConclusionBar({ items, onFocus }: CallConclusionBarProps): JSX.Element {
  const { t } = useI18n();

  const counts = new Map<CallOutcome, number>();
  for (const item of items) {
    counts.set(item.result, (counts.get(item.result) ?? 0) + 1);
  }

  const critical = CRITICAL_OUTCOMES.reduce((sum, outcome) => sum + (counts.get(outcome) ?? 0), 0);
  const attention = ATTENTION_OUTCOMES.reduce(
    (sum, outcome) => sum + (counts.get(outcome) ?? 0),
    0,
  );
  const focus = SEVERITY_ORDER.find((outcome) => (counts.get(outcome) ?? 0) > 0);

  const verdict = critical > 0 ? "critical" : attention > 0 ? "attention" : "normal";

  const text =
    verdict === "critical"
      ? t("call.list.conclusion.critical", { count: critical })
      : verdict === "attention"
        ? t("call.list.conclusion.attention", { count: attention })
        : t("call.list.conclusion.normal", { count: items.length });

  return (
    <div
      className={`vs-conclusion vs-conclusion--${verdict === "normal" ? "normal" : "attention"}`}
      role="status"
    >
      <button
        type="button"
        className="vs-conclusion__verdict"
        title={t("call.list.verdict.hint")}
        disabled={focus === undefined}
        onClick={() => {
          if (focus !== undefined) {
            onFocus(focus);
          }
        }}
      >
        {verdict === "critical"
          ? t("call.list.verdict.critical")
          : verdict === "attention"
            ? t("call.list.verdict.attention")
            : t("call.list.verdict.normal")}
      </button>
      <p className="vs-conclusion__text">{text}</p>
      <span className="vs-conclusion__scope">{t("call.list.conclusion.scope")}</span>
    </div>
  );
}
