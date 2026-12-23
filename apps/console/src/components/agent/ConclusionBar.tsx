/**
 * 结论条（一屏一结论，VS-05）。
 *
 * 规则：
 * - **VS-05**：每个页面顶部一行结论，结论条给出**判断**，不是数据复述。
 * - **VS-17**：结论条必须**含判断**（正常 / 需关注）并且**可点击跳到对应明细**。
 *
 * ## 统计口径（重要）
 *
 * 结论统计的是**当前页**的部署行，**不是整个项目**。
 * 原因：平台没有"项目级智能体汇总"端点（`GET /v1/projects` 与
 * `GET /v1/projects/{id}/overview` 尚未实现），前端**不得**自己造一个
 * "全项目在线率"的口径——那会与后端的口径对不上（CV-01）。
 * 因此结论条必须显式标注统计范围，避免被误读成项目级结论。
 */
import type { AgentSummary, RuntimeStatus } from "../../api/agents";
import { useI18n } from "../../i18n/I18nContext";

export interface ConclusionBarProps {
  /** 当前页的部署行。 */
  items: readonly AgentSummary[];
  /** 点击判断徽章 → 跳到对应明细（由页面转成筛选条件）。 */
  readonly onFocus: (runtimeStatus: RuntimeStatus) => void;
}

interface Counters {
  online: number;
  degraded: number;
  offline: number;
  unknown: number;
  disabled: number;
  total: number;
}

function count(items: readonly AgentSummary[]): Counters {
  const counters: Counters = {
    online: 0,
    degraded: 0,
    offline: 0,
    unknown: 0,
    disabled: 0,
    total: items.length,
  };
  for (const item of items) {
    switch (item.runtime_status) {
      case "online":
        counters.online += 1;
        break;
      case "degraded":
        counters.degraded += 1;
        break;
      case "offline":
        counters.offline += 1;
        break;
      case "disabled":
        counters.disabled += 1;
        break;
      default:
        counters.unknown += 1;
        break;
    }
  }
  return counters;
}

export function ConclusionBar({ items, onFocus }: ConclusionBarProps): JSX.Element {
  const { t } = useI18n();
  const counters = count(items);
  const attention = counters.degraded + counters.offline;
  const needsAttention = attention > 0;

  const text = needsAttention
    ? t("agent.list.conclusion.attention", {
        count: attention,
        offline: counters.offline,
        degraded: counters.degraded,
      })
    : counters.total > 0 && counters.online === counters.total
      ? t("agent.list.conclusion.all.healthy", { count: counters.total })
      : t("agent.list.conclusion.healthy", {
          online: counters.online,
          degraded: counters.degraded,
          offline: counters.offline,
          rest: counters.unknown + counters.disabled,
        });

  // 跳转目标：优先跳到更严重的一类（离线 > 降级 > 在线）。
  const focusStatus: RuntimeStatus = needsAttention
    ? counters.offline > 0
      ? "offline"
      : "degraded"
    : "online";

  return (
    <div
      className={`vs-conclusion ${needsAttention ? "vs-conclusion--attention" : "vs-conclusion--normal"}`}
      role="status"
    >
      <button
        type="button"
        className="vs-conclusion__verdict"
        title={t("agent.list.verdict.hint")}
        onClick={() => {
          onFocus(focusStatus);
        }}
      >
        {needsAttention ? t("agent.list.verdict.attention") : t("agent.list.verdict.normal")}
      </button>
      <p className="vs-conclusion__text">{text}</p>
      <span className="vs-conclusion__scope">{t("agent.list.conclusion.scope")}</span>
    </div>
  );
}
