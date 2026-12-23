/**
 * 任务结果的自由形状渲染。
 *
 * 规则：
 * - **CV-22**：结果超过 256KB 时后端把 `result` 置为 `{"__ref": "s3://..."}`
 *   （C-56）。前端遇到 `__ref` 键时**渲染为"结果已外置"链接**，
 *   **不得**把 `__ref` 当普通字段展开显示 `{"__ref": ...}` 原文——
 *   那会误导用户以为是业务字段。
 * - **CV-03**：结果对象内部键**不固定**，按宽松方式处理。
 * - **CV-06**：数值 `0` 原样显示，与"缺失"可区分。
 */
import { useI18n } from "../../i18n/I18nContext";

/** 结果被外置时后端给的键（C-56 / CV-22）。 */
const EXTERNALIZED_KEY = "__ref";

export interface TaskResultTreeProps {
  readonly result: Record<string, unknown>;
}

export function TaskResultTree({ result }: TaskResultTreeProps): JSX.Element {
  const { t } = useI18n();

  const ref = result[EXTERNALIZED_KEY];
  if (typeof ref === "string" && ref !== "") {
    return (
      <div className="vs-result-external">
        <a className="vs-link" href={ref}>
          {t("task.detail.result.externalized")}
        </a>
        <code className="vs-code">{ref}</code>
      </div>
    );
  }

  const entries = Object.entries(result);
  if (entries.length === 0) {
    return <p className="vs-muted">{t("task.detail.result.empty")}</p>;
  }

  return (
    <dl className="vs-result-tree">
      {entries.map(([key, value]) => (
        <div className="vs-result-tree__row" key={key}>
          <dt className="vs-result-tree__key">{key}</dt>
          <dd className="vs-result-tree__value">{renderValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * 渲染一个自由形状的值。
 *
 * 缺失（`null` / `undefined`）显示 `—`；**空容器**显示 `[]` / `{}`
 * 而不是 `—`——空数组是**有**这个值，与"没有这个值"是两件事（CV-06）。
 */
function renderValue(value: unknown): JSX.Element {
  if (value === null || value === undefined) {
    return <span className="vs-muted">—</span>;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="vs-code">[]</span>;
    }
    return (
      <ol className="vs-result-tree__list">
        {value.map((item, index) => (
          // 自由形状数组没有业务 id 可用，下标就是这里唯一稳定的键。
          <li key={String(index)}>{renderValue(item)}</li>
        ))}
      </ol>
    );
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
      return <span className="vs-code">{"{}"}</span>;
    }
    return (
      <dl className="vs-result-tree">
        {entries.map(([key, item]) => (
          <div className="vs-result-tree__row" key={key}>
            <dt className="vs-result-tree__key">{key}</dt>
            <dd className="vs-result-tree__value">{renderValue(item)}</dd>
          </div>
        ))}
      </dl>
    );
  }
  if (typeof value === "boolean") {
    return <span className="vs-code">{value ? "true" : "false"}</span>;
  }
  if (typeof value === "string") {
    return <span className="vs-code">{value}</span>;
  }
  if (typeof value === "number") {
    return <span className="vs-code">{String(value)}</span>;
  }
  if (typeof value === "bigint") {
    return <span className="vs-code">{value.toString()}</span>;
  }
  if (typeof value === "symbol") {
    return <span className="vs-code">{value.description ?? ""}</span>;
  }
  // 函数等 JSON 里不存在的类型：不猜内容，按缺失呈现。
  return <span className="vs-muted">—</span>;
}
