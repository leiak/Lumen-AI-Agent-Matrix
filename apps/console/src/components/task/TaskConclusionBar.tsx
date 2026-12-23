/**
 * 异步任务页的结论条（一屏一结论，VS-05）。
 *
 * 规则：
 * - **VS-05**：页面顶部一行结论，给出**判断**而不是数据复述。
 * - **VS-17**：结论条必须**含判断**并且**可点击跳到对应明细**——
 *   失败时点"异常"跳到错误信息区，进行中时点"需关注"跳到进度区。
 *
 * ## 判断怎么分档
 *
 * 分档依据是**任务是否收敛**：
 * - `succeeded`：正常；
 * - `failed` / `timeout`：异常——任务没能给出结果，需要人看；
 * - `pending` / `running`：需关注——还没结束；
 * - `canceled`：已取消——是被明确取消的，不算异常。
 */
import type { Task, TaskStatus } from "../../api/tasks";
import { useI18n } from "../../i18n/I18nContext";

/** 结论档位。 */
export type TaskVerdict = "normal" | "attention" | "critical" | "canceled";

const VERDICT: Readonly<Record<TaskStatus, TaskVerdict>> = {
  pending: "attention",
  running: "attention",
  succeeded: "normal",
  failed: "critical",
  canceled: "canceled",
  timeout: "critical",
};

export interface TaskConclusionBarProps {
  readonly task: Task;
}

export function TaskConclusionBar({ task }: TaskConclusionBarProps): JSX.Element {
  const { t } = useI18n();
  const verdict = VERDICT[task.status] ?? "attention";

  const label =
    verdict === "normal"
      ? t("task.detail.verdict.normal")
      : verdict === "critical"
        ? t("task.detail.verdict.critical")
        : verdict === "canceled"
          ? t("task.detail.verdict.canceled")
          : t("task.detail.verdict.attention");

  const text =
    verdict === "normal"
      ? t("task.detail.conclusion.normal")
      : verdict === "critical"
        ? t("task.detail.conclusion.critical")
        : verdict === "canceled"
          ? t("task.detail.conclusion.canceled")
          : t("task.detail.conclusion.attention");

  // 结论必须能跳到对应明细（VS-17）：异常 → 错误信息区，需关注 → 进度区。
  const anchor =
    verdict === "critical" ? "#task-error" : verdict === "attention" ? "#task-progress" : "";

  return (
    <div className={`vs-conclusion vs-conclusion--${verdict}`} role="status">
      {anchor === "" ? (
        <span className="vs-conclusion__verdict">{label}</span>
      ) : (
        <a className="vs-conclusion__verdict" href={anchor}>
          {label}
        </a>
      )}
      <p className="vs-conclusion__text">{text}</p>
    </div>
  );
}
