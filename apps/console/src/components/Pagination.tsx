/**
 * 分页器。
 *
 * 规则：
 * - **VS-22**：必须使用**服务端 offset 分页**（`page` / `page_size` / `has_next`），
 *   前端不得一次性拉全量再前端分页。
 * - **VS-07**：数字右对齐、等宽。
 */
import { useI18n } from "../i18n/I18nContext";

export interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  hasNext: boolean;
  readonly onPageChange: (page: number) => void;
  readonly onPageSizeChange?: (pageSize: number) => void;
  disabled?: boolean;
}

const PAGE_SIZE_OPTIONS = [20, 50, 100, 200];

export function Pagination({
  page,
  pageSize,
  total,
  hasNext,
  onPageChange,
  onPageSizeChange,
  disabled = false,
}: PaginationProps): JSX.Element {
  const { t } = useI18n();
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));

  return (
    <div className="vs-pagination">
      {onPageSizeChange !== undefined ? (
        <label className="vs-pagination__size">
          <span className="visually-hidden">{t("common.page.size")}</span>
          <select
            className="vs-select"
            value={pageSize}
            disabled={disabled}
            onChange={(event) => {
              onPageSizeChange(Number(event.target.value));
            }}
          >
            {PAGE_SIZE_OPTIONS.map((option) => (
              <option value={option} key={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <span className="vs-pagination__total">{t("common.total.count", { count: total })}</span>

      <nav className="vs-pagination__nav" aria-label={t("common.page.of", { page })}>
        <button
          type="button"
          className="vs-button vs-button--ghost"
          disabled={disabled || page <= 1}
          onClick={() => {
            onPageChange(page - 1);
          }}
        >
          {t("common.prev.page")}
        </button>
        <span className="vs-pagination__page">
          {t("common.page.of", { page })}
          <span className="visually-hidden"> / {totalPages}</span>
        </span>
        <button
          type="button"
          className="vs-button vs-button--ghost"
          disabled={disabled || !hasNext}
          onClick={() => {
            onPageChange(page + 1);
          }}
        >
          {t("common.next.page")}
        </button>
      </nav>
    </div>
  );
}
