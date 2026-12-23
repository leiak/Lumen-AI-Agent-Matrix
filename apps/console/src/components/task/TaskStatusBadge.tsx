/**
 * 任务状态徽章。
 *
 * 为什么不复用 `components/StatusBadge.tsx`：
 * 那个组件把"期望态 / 观测态"的**双色系 + 双形状**语义写死了（CV-07），
 * 而任务状态是**单一维度**的一组互斥状态——没有"期望 vs 观测"这一对。
 * 硬套会把"已取消"画成"观测态离线"，读起来像在讲部署状态。
 *
 * 规则：
 * - **VS-03**：状态永远伴随文字，颜色只是冗余编码。
 * - **VS-25**：可访问名称必须带"任务状态"前缀，否则辅助技术只读到颜色。
 * - **VS-27**：枚举文案走统一映射表（`t.enum`），组件里不散落拼 key。
 */
import type { TaskStatus } from "../../api/tasks";
import { useI18n } from "../../i18n/I18nContext";

/** 状态色调。 */
export type TaskTone = "neutral" | "info" | "success" | "warning" | "danger";

/**
 * 状态 → 色调。
 *
 * 依据是**责任方**：失败与超时是需要处理的状态，排队与已取消是中性态。
 */
const TONE: Readonly<Record<TaskStatus, TaskTone>> = {
  pending: "neutral",
  running: "info",
  succeeded: "success",
  failed: "danger",
  canceled: "neutral",
  timeout: "warning",
};

export interface TaskStatusBadgeProps {
  /** 后端返回的原始枚举值。 */
  readonly value: string;
}

export function TaskStatusBadge({ value }: TaskStatusBadgeProps): JSX.Element {
  const { t } = useI18n();
  const tone = TONE[value as TaskStatus] ?? "neutral";
  const label = t.enum("task_status", value);

  return (
    <span className={`vs-badge vs-badge--task vs-badge--task-${tone}`} data-status={value}>
      <span className="visually-hidden">{t("badge.task.status.prefix")}</span>
      <span className="vs-badge__label">{label}</span>
    </span>
  );
}
