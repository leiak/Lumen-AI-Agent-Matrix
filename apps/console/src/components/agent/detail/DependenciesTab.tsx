/**
 * Tab-6 依赖。
 *
 * 真源：`docs/platform/console-views.md` §5.6。
 *
 * 规则：
 * - **CV-16**：`runtime_dep`（调用链观测反填）与 `business_dep`（Manifest 声明）
 *   **必须用不同图标区分**——前者是观测态（会漂移），后者是期望态。
 * - 上游 / 下游智能体都链到对应详情页。
 */
import type { AgentDependency } from "../../../api/agents";
import { EmptyState } from "../../Feedback";
import { Link } from "react-router-dom";
import { useI18n } from "../../../i18n/I18nContext";

export interface DependenciesTabProps {
  dependencies: readonly AgentDependency[] | undefined;
  projectId: string;
}

/** 依赖类型图标（CV-16：两种类型必须不同）。 */
const KIND_ICONS: Readonly<Record<string, string>> = {
  runtime_dep: "⛓",
  business_dep: "◆",
};

export function DependenciesTab({ dependencies, projectId }: DependenciesTabProps): JSX.Element {
  const { t } = useI18n();

  if (dependencies === undefined || dependencies.length === 0) {
    return <EmptyState title={t("agent.dependency.empty")} />;
  }

  return (
    <div className="vs-table-wrapper">
      <table className="vs-table">
        <thead>
          <tr>
            <th scope="col">{t("agent.dependency.kind")}</th>
            <th scope="col">{t("agent.dependency.source.agent")}</th>
            <th scope="col">{t("agent.dependency.source.capability")}</th>
            <th scope="col">{t("agent.dependency.target.agent")}</th>
            <th scope="col">{t("agent.dependency.target.capability")}</th>
            <th scope="col">{t("agent.dependency.origin")}</th>
          </tr>
        </thead>
        <tbody>
          {dependencies.map((dependency, index) => (
            <tr key={`${dependency.kind}-${dependency.source_agent_id ?? ""}-${index}`}>
              <td>
                <span
                  className="vs-dep-icon"
                  data-dep-kind={dependency.kind}
                  title={t.enum("dependency_kind", dependency.kind)}
                  aria-hidden="true"
                >
                  {KIND_ICONS[dependency.kind] ?? "•"}
                </span>
                <span className="vs-badge vs-badge--neutral">
                  {t.enum("dependency_kind", dependency.kind)}
                </span>
              </td>
              <td>
                {dependency.source_agent_id === undefined ? (
                  <span className="vs-muted">—</span>
                ) : (
                  <Link
                    className="vs-link"
                    to={`/projects/${projectId}/agents/${dependency.source_agent_id}`}
                  >
                    {dependency.source_agent_id}
                  </Link>
                )}
              </td>
              <td>
                {dependency.source_capability === undefined ? (
                  <span className="vs-muted">—</span>
                ) : (
                  dependency.source_capability
                )}
              </td>
              <td>
                {dependency.target_agent_id === undefined ? (
                  <span className="vs-muted">—</span>
                ) : (
                  <Link
                    className="vs-link"
                    to={`/projects/${projectId}/agents/${dependency.target_agent_id}`}
                  >
                    {dependency.target_agent_id}
                  </Link>
                )}
              </td>
              <td>
                {dependency.target_capability === undefined ? (
                  <span className="vs-muted">—</span>
                ) : (
                  dependency.target_capability
                )}
              </td>
              <td>{t.enum("dependency_source", dependency.source)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
