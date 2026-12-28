/**
 * 自由形状 JSON 的折叠树渲染。
 *
 * 规则：
 * - **CV-03**：自由形状对象的内部键**不固定**，按"至少含哪些键"的宽松类型处理。
 * - **CV-06**：数值 `0` 原样显示，与"缺失"（`—`）可区分。
 * - **CV-08**：降级渲染**不得**白屏——遇到 JSON 里不存在的类型按缺失呈现，
 *   不猜内容、不抛错。
 *
 * ## 谁在用
 *
 * 任务结果（`components/task/TaskResultTree.tsx`）与审计详情
 * （`pages/AuditEventListPage.tsx`）都是自由形状对象，渲染口径必须一致——
 * 所以抽到这里，两边共用同一份实现。
 */
import { useI18n } from "../i18n/I18nContext";

export interface JsonTreeProps {
  readonly value: Readonly<Record<string, unknown>>;
  /** 空对象时的说明文案。 */
  readonly emptyLabel?: string;
}

export function JsonTree({ value, emptyLabel }: JsonTreeProps): JSX.Element {
  const { t } = useI18n();
  const entries = Object.entries(value);

  if (entries.length === 0) {
    return <p className="vs-muted">{emptyLabel ?? t("common.json.empty")}</p>;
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

/**
 * 渲染一个自由形状的值。
 *
 * 缺失（`null` / `undefined`）显示 `—`；**空容器**显示 `[]` / `{}`
 * 而不是 `—`——空数组是**有**这个值，与"没有这个值"是两件事（CV-06）。
 */
export function renderValue(value: unknown): JSX.Element {
  const { t } = useI18n();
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
  return <span className="vs-muted">{t("common.missing")}</span>;
}
