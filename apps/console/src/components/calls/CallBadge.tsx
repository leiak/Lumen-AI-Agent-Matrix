/**
 * 调用类型 / 调用结果的徽章。
 *
 * 为什么不复用 `components/StatusBadge.tsx`：
 * 那个组件把"期望态 / 观测态"的**双色系 + 双形状**语义写死了（CV-07），
 * 而调用流水里的 `call_kind` / `result` **不是**期望态 / 观测态那一对——
 * 硬套会把"平台错误"画成"观测态离线"，读起来像在讲部署状态。
 *
 * 规则：
 * - **VS-25**：徽章必须带可访问名称，否则辅助技术只读到颜色。
 * - **VS-27**：枚举文案走统一映射表（`t.enum`），组件里不散落拼 key。
 * - **VS-14**：不用饼图 / 环形图表达占比（这里不画图，只有徽章）。
 */
import type { CallKind, CallOutcome } from "../../api/calls";
import { useI18n } from "../../i18n/I18nContext";

/** 结果色调：成功 / 需要关注 / 失败。 */
export type CallTone = "success" | "warning" | "danger" | "neutral";

/**
 * 结果 → 色调。
 *
 * 分档依据是**责任方**：平台侧错误（`platform_error` / `adapter_error`）是
 * 平台自己的问题，最严重；智能体侧的业务错误（`biz_error` / `timeout` /
 * `rejected`）是"需要关注"但不一定是平台的问题。
 */
const RESULT_TONE: Readonly<Record<CallOutcome, CallTone>> = {
  success: "success",
  biz_error: "warning",
  timeout: "warning",
  rejected: "warning",
  adapter_error: "danger",
  platform_error: "danger",
};

/** 调用类型不分好坏，一律中性色——它是**分类**不是**状态**。 */
const KIND_TONE: Readonly<Record<CallKind, CallTone>> = {
  invoke: "neutral",
  stream: "neutral",
  async: "neutral",
  debug: "neutral",
  orchestration: "neutral",
};

export interface CallBadgeProps {
  /** 徽章的语义种类，决定枚举域与可访问名称前缀。 */
  readonly kind: "kind" | "result";
  /** 后端返回的原始枚举值。 */
  readonly value: string;
}

export function CallBadge({ kind, value }: CallBadgeProps): JSX.Element {
  const { t } = useI18n();
  const tone =
    kind === "result"
      ? (RESULT_TONE[value as CallOutcome] ?? "neutral")
      : (KIND_TONE[value as CallKind] ?? "neutral");
  const label = kind === "result" ? t.enum("call_outcome", value) : t.enum("call_kind", value);
  const prefix = kind === "result" ? t("badge.call.result.prefix") : t("badge.call.kind.prefix");

  return (
    <span className={`vs-badge vs-badge--call vs-badge--call-${tone}`} data-status={value}>
      <span className="visually-hidden">{prefix}</span>
      <span className="vs-badge__label">{label}</span>
    </span>
  );
}
