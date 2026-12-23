/**
 * 期望态 / 观测态徽章。
 *
 * 规则：
 * - **CV-07**：期望态与观测态必须**色系与形状都不同**——期望态是**方块**，
 *   观测态是**圆点**。只靠颜色区分对色觉障碍用户不可用。
 * - **VS-04**：红色期望态（deleted）必须带删除线标记；红色观测态（offline）
 *   必须带断链标记——两者在红上重合，光靠颜色分不开。
 * - **VS-09**：`unknown` 与 `disabled` 不得同色（令牌里是两个不同的值）。
 * - **VS-25**：可访问名称必须含"期望态"/"观测态"前缀，否则辅助技术只读到颜色。
 * - **VS-27**：枚举文案经统一映射表取（`t.enum`），不在组件里散落拼接 key。
 */
import { useI18n } from "../i18n/I18nContext";

export type StatusKind = "expected" | "observed";

/**
 * 徽章标记字符。
 *
 * 期望态用**方块**字符，观测态用**圆形**字符——形状本身就是区分手段（VS-04），
 * 不依赖颜色。
 */
const MARKS: Readonly<Record<string, string>> = {
  // 期望态：方块
  active: "■",
  archived: "□",
  deleted: "■",
  // 观测态：圆形
  online: "●",
  degraded: "◐",
  offline: "○",
  disabled: "⊘",
  unknown: "◌",
};

export interface StatusBadgeProps {
  kind: StatusKind;
  /** 后端返回的原始枚举值。 */
  value: string;
  /** 枚举域：`status` 或 `runtime_status`。 */
  namespace: "status" | "runtime_status";
}

export function StatusBadge({ kind, value, namespace }: StatusBadgeProps): JSX.Element {
  const { t } = useI18n();
  const mark = MARKS[value] ?? "◌";
  const label = t.enum(namespace, value);
  const prefix = kind === "expected" ? t("badge.expected.prefix") : t("badge.observed.prefix");

  return (
    <span className={`vs-badge vs-badge--${kind} vs-badge--${kind}-${value}`} data-status={value}>
      <span className="vs-badge__mark" aria-hidden="true">
        {mark}
      </span>
      <span className="visually-hidden">{prefix}</span>
      <span className="vs-badge__label">{label}</span>
    </span>
  );
}
