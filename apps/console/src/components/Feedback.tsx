/**
 * 空态 / 错误态 / 加载态。
 *
 * 规则：
 * - **VS-18**：禁止"暂无数据"作为空态标题——它分不清"没有"、"加载失败"与"被过滤掉"。
 * - **VS-19**：**筛选导致的空态**与真正的空态必须视觉不同，标题里要出现
 *   "匹配当前筛选条件"字样。
 * - **VS-20**：每一级错误态都必须展示 `trace_id`，且**不得**直接展示后端
 *   `details` 的原始 JSON（可能含内部路径）。
 * - **VS-21**：刷新时**不清空**已有数据（有旧数据时叠加式加载）。
 * - **VS-23**：表格必须有空 / 加载 / 错误三态，且三者视觉可区分。
 */
import type { ReactNode } from "react";

import { ERROR_CODES } from "@agentvisor/protocol";

import { ApiError } from "../api/envelope";
import { useI18n } from "../i18n/I18nContext";

export interface ErrorStateProps {
  error: unknown;
  onRetry?: () => void;
  /** 区块级（L2）还是页面级（L3）。 */
  level?: "block" | "page";
}

/**
 * 把错误映射到一句可读的话。
 *
 * 摘要取自包络的 `message`（服务端已本地化），不展示 `details`。
 */
export function useErrorSummary(error: unknown): string {
  const { t } = useI18n();
  if (error instanceof ApiError) {
    if (error.code === ERROR_CODES.ROLE_FORBIDDEN || error.code === ERROR_CODES.PROJECT_FORBIDDEN) {
      return t("error.forbidden");
    }
    if (error.code === ERROR_CODES.AGENT_NOT_FOUND || error.code === ERROR_CODES.NOT_FOUND) {
      return t("error.not_found");
    }
    if (error.code === ERROR_CODES.RATE_LIMITED) {
      return t("error.rate_limited");
    }
    if (error.code === ERROR_CODES.QUOTA_EXCEEDED) {
      return t("error.quota");
    }
    if (error.kind === "network") {
      return t("error.network");
    }
    return error.message === "" ? t("error.unknown") : error.message;
  }
  return t("error.unknown");
}

export function ErrorState({ error, onRetry, level = "block" }: ErrorStateProps): JSX.Element {
  const { t } = useI18n();
  const summary = useErrorSummary(error);
  const traceId = error instanceof ApiError ? error.traceId : "";

  return (
    <div className={`vs-error vs-error--${level}`} role="alert" aria-live="assertive">
      <span className="vs-error__icon" aria-hidden="true">
        ⚠
      </span>
      <div className="vs-error__body">
        <p className="vs-error__title">{level === "page" ? t("error.title") : summary}</p>
        {level === "page" ? <p className="vs-error__summary">{summary}</p> : null}
        {error instanceof ApiError && error.kind === "network" ? (
          <p className="vs-error__hint">{t("error.network.hint")}</p>
        ) : null}
        {traceId !== "" ? (
          <p className="vs-error__trace">
            <span className="vs-error__trace-label">{t("common.trace.id")}:</span>
            <code>{traceId}</code>
          </p>
        ) : null}
      </div>
      {onRetry !== undefined ? (
        <button type="button" className="vs-button vs-button--secondary" onClick={onRetry}>
          {t("error.retry")}
        </button>
      ) : null}
    </div>
  );
}

export interface EmptyStateProps {
  title: string;
  description?: string;
  action?: ReactNode;
  /** 区分"筛选空态"与"真空态"，让两者视觉可区分（VS-19）。 */
  variant?: "empty" | "filtered";
}

export function EmptyState({
  title,
  description,
  action,
  variant = "empty",
}: EmptyStateProps): JSX.Element {
  return (
    <div className={`vs-empty vs-empty--${variant}`}>
      <span className="vs-empty__icon" aria-hidden="true">
        ⌀
      </span>
      <p className="vs-empty__title">{title}</p>
      {description !== undefined ? <p className="vs-empty__description">{description}</p> : null}
      {action !== undefined ? <div className="vs-empty__action">{action}</div> : null}
    </div>
  );
}

/**
 * 骨架屏：形状与真实布局一致，不用转圈遮罩（§6.3 / §6.4）。
 */
export function SkeletonRows({
  rows = 5,
  columns = 6,
}: {
  rows?: number;
  columns?: number;
}): JSX.Element {
  return (
    <div className="vs-skeleton" aria-hidden="true">
      {Array.from({ length: rows }, (_, rowIndex) => (
        <div className="vs-skeleton__row" key={rowIndex}>
          {Array.from({ length: columns }, (_, columnIndex) => (
            <span className="vs-skeleton__cell" key={columnIndex} />
          ))}
        </div>
      ))}
    </div>
  );
}
