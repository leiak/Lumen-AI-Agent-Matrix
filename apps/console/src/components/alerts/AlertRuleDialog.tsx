/**
 * 告警规则的创建 / 编辑表单（V-07b）。
 *
 * 真源：`docs/platform/console-views.md` §9.2、
 * `docs/platform/alert-rules.md` §4（指标对照表）/ R-06 ~ R-12。
 *
 * ## 两条硬规则决定了表单长什么样
 *
 * 1. **CV-24**：`expr` **不在表单里**。它是平台按 `metric` 预置的 PromQL
 *    （R-06 / R-07），用户**不能编辑**——API 层也以
 *    `AlertRuleUpsert.additionalProperties: false` 拒掉传入的 `expr`。
 *    表单只提供"指标 + 比较符 + 阈值 + 窗口"的声明式组合。
 * 2. **CV-25**：指标**不可自由输入**。下拉的选项来自**平台能力表**
 *    （`packages/alert` 的 `ALERT_METRICS`），
 *    并把每个指标的 **PromQL 语义**（模板 + 单位 + 聚合方式）一并列出——
 *    否则用户会写出平台 Prometheus 里不存在的 metric，规则永远不触发
 *    （正是 C-29 要防的事）。
 *
 * ## 表单只做**形状**校验
 *
 * 必填、类型、取值范围是表单该管的；**阈值量纲**（R-11：比例类 0~1、
 * 时延类毫秒……）是**业务口径**，由服务端判——前端不做那套换算（CV-01）。
 * 这里只把**单位**显示出来，让人知道该填什么。
 */
import { useState } from "react";

import {
  ALERT_CAPABILITIES,
  ALERT_CHANNELS,
  ALERT_METRICS,
  ALERT_OPERATORS,
  ALERT_SEVERITIES,
  ALERT_TARGET_TYPES,
  type AlertMetric,
  type AlertOperator,
  type AlertRule,
  type AlertRuleUpsert,
  type AlertSeverity,
  type AlertTargetType,
} from "../../api/alerts";
import { useI18n } from "../../i18n/I18nContext";
import { Modal } from "../Modal";

export interface AlertRuleDialogProps {
  /** 缺省是"创建"，带值是"编辑"。 */
  readonly rule: AlertRule | undefined;
  readonly onCancel: () => void;
  readonly onSubmit: (body: AlertRuleUpsert) => void;
  readonly busy: boolean;
}

/** 表单初值。 */
interface FormState {
  name: string;
  targetType: AlertTargetType;
  targetId: string;
  metric: AlertMetric;
  operator: AlertOperator;
  threshold: string;
  windowSec: string;
  severity: AlertSeverity;
  channels: readonly string[];
  enabled: boolean;
}

function initialState(rule: AlertRule | undefined): FormState {
  if (rule === undefined) {
    return {
      name: "",
      targetType: "agent",
      targetId: "",
      metric: ALERT_METRICS[0],
      operator: "gt",
      threshold: "",
      windowSec: String(ALERT_CAPABILITIES[ALERT_METRICS[0]].defaultWindowSec),
      severity: "warning",
      channels: ["console"],
      enabled: true,
    };
  }
  return {
    name: rule.name,
    targetType: rule.target_type,
    targetId: rule.target_id ?? "",
    metric: rule.metric,
    operator: rule.operator,
    threshold: String(rule.threshold),
    windowSec: String(rule.window_sec),
    severity: rule.severity,
    channels: rule.channels,
    enabled: rule.enabled,
  };
}

export function AlertRuleDialog({
  rule,
  onCancel,
  onSubmit,
  busy,
}: AlertRuleDialogProps): JSX.Element {
  const { t } = useI18n();
  const [form, setForm] = useState<FormState>(initialState(rule));

  const thresholdNumber = Number(form.threshold);
  const windowNumber = Number(form.windowSec);

  /**
   * 形状校验：必填 + 类型 + 取值范围。
   *
   * **不含**量纲校验（R-11 归服务端）。
   */
  const invalid =
    form.name.trim() === "" ||
    form.threshold.trim() === "" ||
    !Number.isFinite(thresholdNumber) ||
    form.windowSec.trim() === "" ||
    !Number.isInteger(windowNumber) ||
    windowNumber < 1;

  const submit = (): void => {
    if (invalid) {
      return;
    }
    onSubmit({
      name: form.name.trim(),
      target_type: form.targetType,
      ...(form.targetId.trim() === "" ? {} : { target_id: form.targetId.trim() }),
      metric: form.metric,
      operator: form.operator,
      threshold: thresholdNumber,
      window_sec: windowNumber,
      severity: form.severity,
      channels: form.channels,
      enabled: form.enabled,
    });
  };

  return (
    <Modal
      title={
        rule === undefined ? t("alert.rule.form.title.create") : t("alert.rule.form.title.edit")
      }
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="vs-button vs-button--secondary" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="vs-button vs-button--primary"
            disabled={invalid || busy}
            onClick={submit}
          >
            {t("common.confirm")}
          </button>
        </>
      }
    >
      <label className="vs-field">
        <span className="vs-field__label">{t("alert.rule.column.name")}</span>
        <input
          className="vs-input"
          value={form.name}
          onChange={(event) => {
            setForm({ ...form, name: event.target.value });
          }}
        />
      </label>

      <label className="vs-field">
        <span className="vs-field__label">{t("alert.rule.column.target.type")}</span>
        <select
          className="vs-select"
          value={form.targetType}
          onChange={(event) => {
            setForm({ ...form, targetType: event.target.value as AlertTargetType });
          }}
        >
          {ALERT_TARGET_TYPES.map((option) => (
            <option value={option} key={option}>
              {t.enum("alert.target.type", option)}
            </option>
          ))}
        </select>
      </label>

      <label className="vs-field">
        <span className="vs-field__label">{t("alert.rule.column.target")}</span>
        <input
          className="vs-input"
          value={form.targetId}
          placeholder={t("alert.rule.form.target.hint")}
          onChange={(event) => {
            setForm({ ...form, targetId: event.target.value });
          }}
        />
      </label>

      <label className="vs-field">
        <span className="vs-field__label">{t("alert.rule.column.metric")}</span>
        <select
          className="vs-select"
          value={form.metric}
          onChange={(event) => {
            const metric = event.target.value as AlertMetric;
            setForm({
              ...form,
              metric,
              // 换指标时把窗口带到该指标的默认窗口——
              // 默认窗口是**平台能力表**的一部分，不是前端发明的数字。
              windowSec: String(ALERT_CAPABILITIES[metric].defaultWindowSec),
            });
          }}
        >
          {ALERT_METRICS.map((option) => (
            <option value={option} key={option}>
              {t.enum("alert.metric", option)}
            </option>
          ))}
        </select>
      </label>

      <label className="vs-field">
        <span className="vs-field__label">{t("alert.rule.column.operator")}</span>
        <select
          className="vs-select"
          value={form.operator}
          onChange={(event) => {
            setForm({ ...form, operator: event.target.value as AlertOperator });
          }}
        >
          {ALERT_OPERATORS.map((option) => (
            <option value={option} key={option}>
              {t.enum("alert.operator", option)}
            </option>
          ))}
        </select>
      </label>

      <label className="vs-field">
        <span className="vs-field__label">{t("alert.rule.column.threshold")}</span>
        <input
          className="vs-input"
          type="number"
          inputMode="decimal"
          value={form.threshold}
          onChange={(event) => {
            setForm({ ...form, threshold: event.target.value });
          }}
        />
      </label>
      <p className="vs-muted">
        {t("alert.rule.form.unit.hint", { unit: t.enum("alert.rule.unit", form.metric) })}
      </p>

      <label className="vs-field">
        <span className="vs-field__label">{t("alert.rule.column.window.sec")}</span>
        <input
          className="vs-input"
          type="number"
          inputMode="numeric"
          min={1}
          value={form.windowSec}
          onChange={(event) => {
            setForm({ ...form, windowSec: event.target.value });
          }}
        />
      </label>

      <label className="vs-field">
        <span className="vs-field__label">{t("alert.rule.column.severity")}</span>
        <select
          className="vs-select"
          value={form.severity}
          onChange={(event) => {
            setForm({ ...form, severity: event.target.value as AlertSeverity });
          }}
        >
          {ALERT_SEVERITIES.map((option) => (
            <option value={option} key={option}>
              {t.enum("alert.severity", option)}
            </option>
          ))}
        </select>
      </label>

      <fieldset className="vs-field">
        <legend className="vs-field__label">{t("alert.rule.column.channels")}</legend>
        {ALERT_CHANNELS.map((channel) => (
          <label className="vs-checkbox" key={channel}>
            <input
              type="checkbox"
              checked={form.channels.includes(channel)}
              onChange={(event) => {
                setForm({
                  ...form,
                  channels: event.target.checked
                    ? [...form.channels, channel]
                    : form.channels.filter((item) => item !== channel),
                });
              }}
            />
            {t.enum("alert.channel", channel)}
          </label>
        ))}
      </fieldset>

      <label className="vs-checkbox">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(event) => {
            setForm({ ...form, enabled: event.target.checked });
          }}
        />
        {t("alert.rule.column.enabled")}
      </label>

      <MetricDictionary />
    </Modal>
  );
}

/**
 * 指标字典（CV-25）。
 *
 * 把平台能力表**整张**列出来：每个指标的单位、聚合方式与 PromQL 模板。
 * 有了它，用户在写阈值之前就知道"这个指标到底是什么口径"，
 * 而不是照着一个名字猜。
 */
function MetricDictionary(): JSX.Element {
  const { t } = useI18n();
  return (
    <section className="vs-alert-dictionary">
      <h3 className="vs-card__title">{t("alert.rule.dictionary.title")}</h3>
      <div className="vs-table-wrapper">
        <table className="vs-table vs-table--compact">
          <caption className="visually-hidden">{t("alert.rule.dictionary.title")}</caption>
          <thead>
            <tr>
              <th scope="col" className="vs-table__th">
                {t("alert.rule.dictionary.column.metric")}
              </th>
              <th scope="col" className="vs-table__th">
                {t("alert.rule.dictionary.column.unit")}
              </th>
              <th scope="col" className="vs-table__th">
                {t("alert.rule.dictionary.column.expr")}
              </th>
            </tr>
          </thead>
          <tbody>
            {ALERT_METRICS.map((metric) => {
              const entry = ALERT_CAPABILITIES[metric];
              return (
                <tr key={metric}>
                  <td className="vs-table__td">
                    <code className="vs-code">{metric}</code>
                  </td>
                  <td className="vs-table__td">{t.enum("alert.rule.unit", metric)}</td>
                  <td className="vs-table__td">
                    <code className="vs-code vs-code--wrap">{entry.template}</code>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="vs-muted">{t("alert.rule.dictionary.hint")}</p>
    </section>
  );
}
