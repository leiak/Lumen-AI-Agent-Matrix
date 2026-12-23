/**
 * Tab-2 能力。
 *
 * 真源：`docs/platform/console-views.md` §5.2。
 *
 * 规则：
 * - **CV-12**：`dangerous = true` 的能力**必须显示**警示徽章——
 *   前端不得隐藏它（这是安全信号，不是装饰）。
 * - **CV-03**：`capabilities[]` 是**具名对象数组**，逐字段渲染。
 * - Schema 是自由形状对象 → 按 JSON 代码块呈现，可折叠。
 */
import type { Capability } from "../../../api/agents";
import { EmptyState } from "../../Feedback";
import { useI18n } from "../../../i18n/I18nContext";

export interface CapabilitiesTabProps {
  capabilities: readonly Capability[] | undefined;
}

export function CapabilitiesTab({ capabilities }: CapabilitiesTabProps): JSX.Element {
  const { t } = useI18n();

  if (capabilities === undefined || capabilities.length === 0) {
    return <EmptyState title={t("agent.capability.empty")} />;
  }

  return (
    <div className="vs-detail">
      {capabilities.map((capability) => (
        <section className="vs-card vs-card--capability" key={capability.id ?? capability.name}>
          <div className="vs-card__header">
            <h2 className="vs-card__title">{capability.name}</h2>
            {capability.dangerous === true ? (
              <span
                className="vs-badge vs-badge--danger"
                title={t("agent.capability.dangerous.hint")}
              >
                {t("agent.capability.dangerous")}
              </span>
            ) : null}
          </div>

          {capability.description === undefined || capability.description === "" ? null : (
            <p className="vs-card__description">{capability.description}</p>
          )}

          <div className="vs-field-grid">
            <div className="vs-field-row">
              <span className="vs-field-row__label">{t("agent.capability.supports.stream")}</span>
              <span className="vs-field-row__value">
                <span className="vs-badge vs-badge--neutral">
                  {capability.supports_stream
                    ? t("agent.capability.yes")
                    : t("agent.capability.no")}
                </span>
              </span>
            </div>
            <div className="vs-field-row">
              <span className="vs-field-row__label">{t("agent.capability.supports.async")}</span>
              <span className="vs-field-row__value">
                <span className="vs-badge vs-badge--neutral">
                  {capability.supports_async ? t("agent.capability.yes") : t("agent.capability.no")}
                </span>
              </span>
            </div>
            {capability.id === undefined ? null : (
              <div className="vs-field-row">
                <span className="vs-field-row__label">{t("agent.capability.id")}</span>
                <span className="vs-field-row__value">
                  <code className="vs-id__text">{capability.id}</code>
                </span>
              </div>
            )}
          </div>

          {capability.tags === undefined || capability.tags.length === 0 ? null : (
            <div className="vs-tags">
              {capability.tags.map((tag) => (
                <span className="vs-tag" key={tag}>
                  {tag}
                </span>
              ))}
            </div>
          )}

          <details className="vs-card__schema">
            <summary>{t("agent.capability.input.schema")}</summary>
            <pre className="vs-code">{JSON.stringify(capability.input_schema, null, 2)}</pre>
          </details>
          <details className="vs-card__schema">
            <summary>{t("agent.capability.output.schema")}</summary>
            <pre className="vs-code">{JSON.stringify(capability.output_schema, null, 2)}</pre>
          </details>
        </section>
      ))}
    </div>
  );
}
