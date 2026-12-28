/**
 * 拓扑画布（V-04）。
 *
 * 真源：`docs/platform/console-views.md` §6（节点 / 连线 / 交互契约）、
 * `docs/platform/console-visual-spec.md` §4.1（依赖与调用关系 → 有向图）。
 *
 * ## 三条贯穿全组件的规则
 *
 * 1. **CV-17**：画布**不发起写操作**。这里只有"看"和"跳"——
 *    没有"连一条线"、没有"删一条边"。拓扑的真源是
 *    `agent_versions.manifest`，在这里改会让图与真源不一致。
 * 2. **CV-18 / CV-50**：两类依赖必须用**不同线型**：
 *    声明依赖 `depends_on` = **实线**，观测依赖 `invokes` = **虚线**。
 *    线型是主要区分手段，颜色只是辅助——色觉障碍用户也要能分辨。
 * 3. **CV-50**：节点类型 / 连线类型的图标与线型取自**契约枚举**，
 *    不由前端另发明一套。
 *
 * ## 为什么画布下面还有两张表
 *
 * 图形是"关系"，表格是"事实"。拓扑里的每个节点与每条边都能被读出、
 * 被复制、被引用——尤其是 `id` 与边的类型，那是要贴到工单里的东西。
 */
import { useId } from "react";

import type { TopologyEdge, TopologyNode } from "../../api/topology";
import { useI18n } from "../../i18n/I18nContext";
import { NODE_HEIGHT, NODE_WIDTH, edgePath, layoutTopology } from "./layout";

export interface TopologyCanvasProps {
  readonly nodes: readonly TopologyNode[];
  readonly edges: readonly TopologyEdge[];
  /** 点击节点（跳转到智能体详情）。 */
  readonly onNodeActivate: (node: TopologyNode) => void;
  /** 悬浮节点（显示 `metrics` 卡片）；离开时传 `null`。 */
  readonly onNodeHover: (node: TopologyNode | null) => void;
  /** 点击连线（显示依赖详情）。 */
  readonly onEdgeSelect: (edge: TopologyEdge) => void;
  /** 当前选中的连线 ID。 */
  readonly selectedEdgeId: string | undefined;
}

/** 连线类型 → 描边类名。线型由 CSS 决定（VS-C6：颜色只在 tokens.css 里）。 */
const EDGE_CLASS: Readonly<Record<string, string>> = {
  deploys: "vs-topology__edge--deploys",
  depends_on: "vs-topology__edge--depends-on",
  invokes: "vs-topology__edge--invokes",
};

export function TopologyCanvas({
  nodes,
  edges,
  onNodeActivate,
  onNodeHover,
  onEdgeSelect,
  selectedEdgeId,
}: TopologyCanvasProps): JSX.Element {
  const { t } = useI18n();
  // `useId` 的返回值含冒号（`:r0:`），在 SVG 的 `url(#…)` 引用里不合法——
  // 去掉所有非字母数字字符再拼后缀。
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9]/g, "");

  const layout = layoutTopology(nodes);

  return (
    <div className="vs-topology">
      <svg
        className="vs-topology__canvas"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        width={layout.width}
        height={layout.height}
        role="group"
        aria-label={t("topology.canvas.label")}
      >
        <defs>
          <marker
            id={`${uid}-arrow-deploys`}
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="4"
            orient="auto"
          >
            <path
              d="M 0 0 L 8 4 L 0 8 z"
              className="vs-topology__arrow vs-topology__arrow--deploys"
            />
          </marker>
          <marker
            id={`${uid}-arrow-depends-on`}
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="4"
            orient="auto"
          >
            <path
              d="M 0 0 L 8 4 L 0 8 z"
              className="vs-topology__arrow vs-topology__arrow--depends-on"
            />
          </marker>
          <marker
            id={`${uid}-arrow-invokes`}
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="4"
            orient="auto"
          >
            <path
              d="M 0 0 L 8 4 L 0 8 z"
              className="vs-topology__arrow vs-topology__arrow--invokes"
            />
          </marker>
        </defs>

        <g className="vs-topology__edges">
          {edges.map((edge) => {
            const source = layout.byId.get(edge.source);
            const target = layout.byId.get(edge.target);
            if (source === undefined || target === undefined) {
              // 端点不在当前可见节点集里（被状态筛选掉了）→ 不画这条边。
              return null;
            }
            const marker = `url(#${uid}-arrow-${edge.kind === "invokes" ? "invokes" : edge.kind === "depends_on" ? "depends-on" : "deploys"})`;
            return (
              <path
                key={edge.id}
                className={`vs-topology__edge ${EDGE_CLASS[edge.kind] ?? "vs-topology__edge--deploys"} ${edge.id === selectedEdgeId ? "vs-topology__edge--selected" : ""}`}
                d={edgePath(source, target)}
                markerEnd={marker}
                onClick={() => {
                  onEdgeSelect(edge);
                }}
              >
                <title>
                  {edge.label === undefined
                    ? t.enum("topology.edge.kind", edge.kind)
                    : `${t.enum("topology.edge.kind", edge.kind)}: ${edge.label}`}
                </title>
              </path>
            );
          })}
        </g>

        <g className="vs-topology__nodes">
          {layout.boxes.map((box) => {
            const node = box.node;
            const typeLabel = t.enum("topology.node.type", node.type);
            const statusLabel =
              node.status === undefined ? undefined : t.enum("runtime_status", node.status);
            const label = statusLabel === undefined ? typeLabel : `${typeLabel} · ${statusLabel}`;
            return (
              <g
                key={node.id}
                className={`vs-topology__node vs-topology__node--${node.type}`}
                role="button"
                tabIndex={0}
                aria-label={`${node.label}（${label}）`}
                onClick={() => {
                  onNodeActivate(node);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onNodeActivate(node);
                  }
                }}
                onMouseEnter={() => {
                  onNodeHover(node);
                }}
                onMouseLeave={() => {
                  onNodeHover(null);
                }}
                onFocus={() => {
                  onNodeHover(node);
                }}
                onBlur={() => {
                  onNodeHover(null);
                }}
              >
                <rect
                  className="vs-topology__node-box"
                  x={box.x}
                  y={box.y}
                  width={NODE_WIDTH}
                  height={NODE_HEIGHT}
                  rx={6}
                />
                <text className="vs-topology__node-label" x={box.x + 12} y={box.y + 24}>
                  {node.label}
                </text>
                <text className="vs-topology__node-type" x={box.x + 12} y={box.y + 42}>
                  {label}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
