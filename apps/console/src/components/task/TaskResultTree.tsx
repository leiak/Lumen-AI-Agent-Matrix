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
 *
 * 树本身的渲染在 `components/JsonTree.tsx`——审计详情用的是同一份实现，
 * 两处的降级口径必须一致。
 */
import { JsonTree } from "../JsonTree";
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

  return <JsonTree value={result} emptyLabel={t("task.detail.result.empty")} />;
}
