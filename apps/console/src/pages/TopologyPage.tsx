/**
 * V-04 拓扑视图。
 *
 * 真源：`docs/platform/console-views.md` §6（节点 / 连线 / 交互契约）、
 * `docs/platform/console-visual-spec.md` §4.1（有向图，禁力导向随机布局）。
 *
 * ## 过滤分两处，这是**契约**决定的，不是实现偷懒
 *
 * | 过滤维度     | 走哪里                | 理由                                          |
 * | ------------ | --------------------- | --------------------------------------------- |
 * | **节点类型** | 服务端（`node_type`） | 端点会**连带去掉**已消失的边（AI-30 / C-142） |
 * | **环境**     | 服务端（`environment`）| 环境是**环境 id**，不是环境名                  |
 * | **状态**     | 本地                  | `status` **不在**契约的过滤参数里             |
 *
 * 状态筛选是**本地**的，因此**不重发请求**——否则每点一次状态筛选
 * 就多一次拓扑查询，而服务端并不会因此给出不同的结果。
 *
 * ## 这一页**只读**
 *
 * 规则 CV-17：拓扑画布不发起写操作。声明依赖要改 Manifest，
 * 在这里"连一条线"会让图与真源不一致。
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { useApiClient } from "../api/ApiContext";
import { listEnvironments } from "../api/environments";
import {
  getTopology,
  type TopologyEdge,
  type TopologyNode,
  type TopologyNodeType,
} from "../api/topology";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { FilterBar, SelectFilter } from "../components/FilterBar";
import { IdCell } from "../components/IdCell";
import { JsonTree } from "../components/JsonTree";
import { TopologyCanvas } from "../components/topology/TopologyCanvas";
import { formatMissing, MISSING_VALUE } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

/** 节点类型闭集（契约 C-142）。 */
const NODE_TYPES: readonly TopologyNodeType[] = [
  "project",
  "environment",
  "agent",
  "capability",
  "dependency",
];

/** 观测态闭集（与智能体列表一致）。 */
const RUNTIME_STATUSES: readonly string[] = [
  "online",
  "degraded",
  "offline",
  "disabled",
  "unknown",
];

export function TopologyPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const navigate = useNavigate();
  const { t } = useI18n();

  const [nodeType, setNodeType] = useState<TopologyNodeType | "">("");
  const [environmentId, setEnvironmentId] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [hoveredNode, setHoveredNode] = useState<TopologyNode | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<TopologyEdge | null>(null);

  const query = useQuery({
    queryKey: ["topology", projectId, nodeType, environmentId],
    queryFn: ({ signal }) =>
      getTopology(
        client,
        projectId,
        {
          ...(nodeType === "" ? {} : { node_type: nodeType }),
          ...(environmentId === "" ? {} : { environment: environmentId }),
        },
        signal,
      ),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  /**
   * 环境列表只用于**填筛选框**。
   *
   * 它是**可选**的辅助数据：没有 `env:read` 权限时这个查询会失败，
   * 那时页面照常工作，只是没有环境筛选器——而不是整页报错。
   */
  const environments = useQuery({
    queryKey: ["environments", projectId],
    queryFn: ({ signal }) => listEnvironments(client, projectId, signal),
    retry: false,
  });

  const nodes = query.data?.nodes ?? [];
  const edges = query.data?.edges ?? [];

  /**
   * 状态筛选是**本地**的：过滤掉节点时，**连带去掉**端点不可见的边
   * （否则画布上会出现指向虚空的线）。
   */
  const visible = useMemo(() => {
    if (statusFilter === "") {
      return { nodes, edges };
    }
    const kept = nodes.filter((node) => node.status === statusFilter);
    const ids = new Set(kept.map((node) => node.id));
    return {
      nodes: kept,
      edges: edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
    };
  }, [edges, nodes, statusFilter]);

  const activateNode = (node: TopologyNode): void => {
    // 智能体节点与外部依赖节点的 `id` 都是智能体 ID → 可跳详情。
    if (node.type !== "agent" && node.type !== "dependency") {
      return;
    }
    void navigate(`/projects/${projectId}/agents/${node.id}`);
  };

  const filtersActive = nodeType !== "" || environmentId !== "" || statusFilter !== "";

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("topology.title")}</h1>
        <p className="vs-page__subtitle">{t("topology.subtitle")}</p>
      </header>

      <FilterBar
        active={filtersActive}
        onReset={() => {
          setNodeType("");
          setEnvironmentId("");
          setStatusFilter("");
        }}
      >
        <SelectFilter
          id="topology-filter-node-type"
          label={t("topology.filter.node.type")}
          value={nodeType}
          options={NODE_TYPES}
          enumNamespace="topology.node.type"
          onChange={(next) => {
            setNodeType(next as TopologyNodeType | "");
          }}
        />
        {environments.isSuccess && environments.data.length > 0 ? (
          <SelectFilter
            id="topology-filter-environment"
            label={t("topology.filter.environment")}
            value={environmentId}
            options={environments.data.map((environment) => environment.id)}
            display="raw"
            onChange={(next) => {
              setEnvironmentId(next);
            }}
          />
        ) : null}
        <SelectFilter
          id="topology-filter-status"
          label={t("topology.filter.status")}
          value={statusFilter}
          options={RUNTIME_STATUSES}
          enumNamespace="runtime_status"
          onChange={(next) => {
            setStatusFilter(next);
          }}
        />
      </FilterBar>

      {query.isError ? (
        <ErrorState
          error={query.error}
          level="page"
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isPending ? <SkeletonRows rows={4} columns={3} /> : null}

      {query.isSuccess ? (
        <>
          <TopologyLegend />

          {visible.nodes.length === 0 ? (
            <EmptyState
              variant={filtersActive ? "filtered" : "empty"}
              title={filtersActive ? t("topology.empty.filtered") : t("topology.empty.project")}
              description={
                filtersActive ? t("topology.empty.filtered.hint") : t("topology.empty.project.hint")
              }
            />
          ) : (
            <>
              <TopologyCanvas
                nodes={visible.nodes}
                edges={visible.edges}
                selectedEdgeId={selectedEdge?.id}
                onNodeActivate={activateNode}
                onNodeHover={setHoveredNode}
                onEdgeSelect={(edge) => {
                  setSelectedEdge(edge);
                }}
              />

              <section className="vs-topology__detail">
                <h2 className="vs-card__title">{t("topology.node.metrics.title")}</h2>
                {hoveredNode === null ? (
                  <p className="vs-muted">{t("topology.node.metrics.hint")}</p>
                ) : (
                  <>
                    <p className="vs-topology__detail-label">{hoveredNode.label}</p>
                    {hoveredNode.metrics === undefined ? (
                      <p className="vs-muted">{t("topology.node.metrics.empty")}</p>
                    ) : (
                      <JsonTree value={hoveredNode.metrics} />
                    )}
                  </>
                )}
              </section>

              <section className="vs-topology__detail">
                <h2 className="vs-card__title">{t("topology.edge.detail.title")}</h2>
                {selectedEdge === null ? (
                  <p className="vs-muted">{t("topology.edge.detail.hint")}</p>
                ) : (
                  <dl className="vs-field-grid">
                    <div className="vs-field-row">
                      <dt className="vs-field-row__label">{t("topology.column.kind")}</dt>
                      <dd className="vs-field-row__value">
                        {t.enum("topology.edge.kind", selectedEdge.kind)}
                      </dd>
                    </div>
                    <div className="vs-field-row">
                      <dt className="vs-field-row__label">{t("topology.column.source")}</dt>
                      <dd className="vs-field-row__value">{selectedEdge.source}</dd>
                    </div>
                    <div className="vs-field-row">
                      <dt className="vs-field-row__label">{t("topology.column.target")}</dt>
                      <dd className="vs-field-row__value">{selectedEdge.target}</dd>
                    </div>
                    <div className="vs-field-row">
                      <dt className="vs-field-row__label">{t("topology.column.edge.label")}</dt>
                      <dd className="vs-field-row__value">{formatMissing(selectedEdge.label)}</dd>
                    </div>
                  </dl>
                )}
              </section>

              <section className="vs-card">
                <h2 className="vs-card__title">{t("topology.table.nodes.title")}</h2>
                <div className="vs-table-wrapper">
                  <table className="vs-table">
                    <caption className="visually-hidden">{t("topology.table.nodes.title")}</caption>
                    <thead>
                      <tr>
                        <th scope="col" className="vs-table__th">
                          {t("topology.column.id")}
                        </th>
                        <th scope="col" className="vs-table__th">
                          {t("topology.column.type")}
                        </th>
                        <th scope="col" className="vs-table__th">
                          {t("topology.column.label")}
                        </th>
                        <th scope="col" className="vs-table__th">
                          {t("topology.column.status")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.nodes.map((node) => (
                        <tr key={node.id}>
                          <td className="vs-table__td">
                            {node.type === "agent" || node.type === "dependency" ? (
                              <Link
                                className="vs-link"
                                to={`/projects/${projectId}/agents/${node.id}`}
                              >
                                <IdCell value={node.id} />
                              </Link>
                            ) : (
                              <IdCell value={node.id} />
                            )}
                          </td>
                          <td className="vs-table__td">
                            {t.enum("topology.node.type", node.type)}
                          </td>
                          <td className="vs-table__td">{node.label}</td>
                          <td className="vs-table__td">
                            {node.status === undefined ? (
                              <span className="vs-muted">{MISSING_VALUE}</span>
                            ) : (
                              t.enum("runtime_status", node.status)
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="vs-card">
                <h2 className="vs-card__title">{t("topology.table.edges.title")}</h2>
                <div className="vs-table-wrapper">
                  <table className="vs-table">
                    <caption className="visually-hidden">{t("topology.table.edges.title")}</caption>
                    <thead>
                      <tr>
                        <th scope="col" className="vs-table__th">
                          {t("topology.column.source")}
                        </th>
                        <th scope="col" className="vs-table__th">
                          {t("topology.column.kind")}
                        </th>
                        <th scope="col" className="vs-table__th">
                          {t("topology.column.target")}
                        </th>
                        <th scope="col" className="vs-table__th">
                          {t("topology.column.edge.label")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.edges.map((edge) => (
                        <tr key={edge.id}>
                          <td className="vs-table__td">{edge.source}</td>
                          <td className="vs-table__td">
                            {t.enum("topology.edge.kind", edge.kind)}
                          </td>
                          <td className="vs-table__td">{edge.target}</td>
                          <td className="vs-table__td">{formatMissing(edge.label)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}

/**
 * 图例（CV-18 / CV-50）。
 *
 * **线型**是主要区分手段：声明依赖 = 实线，观测依赖 = 虚线。
 * 图例用同样的线型画一遍，用户不必靠颜色去猜。
 */
function TopologyLegend(): JSX.Element {
  const { t } = useI18n();
  return (
    <section className="vs-topology__legend" aria-label={t("topology.legend.title")}>
      <span className="vs-topology__legend-title">{t("topology.legend.title")}</span>
      <span className="vs-topology__legend-item">
        <span className="vs-topology__legend-line vs-topology__legend-line--deploys" />
        {t.enum("topology.edge.kind", "deploys")}
      </span>
      <span className="vs-topology__legend-item">
        <span className="vs-topology__legend-line vs-topology__legend-line--depends-on" />
        {t.enum("topology.edge.kind", "depends_on")}
      </span>
      <span className="vs-topology__legend-item">
        <span className="vs-topology__legend-line vs-topology__legend-line--invokes" />
        {t.enum("topology.edge.kind", "invokes")}
      </span>
    </section>
  );
}
