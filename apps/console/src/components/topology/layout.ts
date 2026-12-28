/**
 * 拓扑画布的**确定性布局**。
 *
 * 真源：`docs/platform/console-views.md` §6.3（交互契约）、
 * `docs/platform/console-visual-spec.md` §4.1（"依赖 / 调用关系 → 有向图，
 * **禁止**力导向随机布局"）。
 *
 * ## 为什么不用力导向布局
 *
 * 力导向布局每次渲染的位置都不一样——同一份拓扑刷新一次，节点就跳了位置。
 * 那让"这张图"无法被指认（"刚才那个节点去哪了"），也让截图与工单对不上。
 * 所以这里用**分层布局**：节点类型决定列，列内按 `label` + `id` 排序。
 *
 * 排序键里带 `id` 是为了**打破平局**——同一层里两个节点同名时，
 * 它们的相对顺序仍然稳定。
 */
import type { TopologyNode, TopologyNodeType } from "../../api/topology";

/** 节点框宽度。 */
export const NODE_WIDTH = 176;
/** 节点框高度。 */
export const NODE_HEIGHT = 56;
/** 列间距。 */
export const COLUMN_GAP = 64;
/** 行间距。 */
export const ROW_GAP = 20;
/** 画布四周留白。 */
export const CANVAS_PADDING = 16;

/**
 * 节点类型 → 列序。
 *
 * 顺序即**拓扑方向**：项目 → 环境 → 智能体 → 能力，
 * 外部依赖排在最后（它不在作用域内，是"边上的邻居"）。
 *
 * 取自契约闭集（C-142），**不是**自由顺序。
 */
const COLUMN_ORDER: readonly TopologyNodeType[] = [
  "project",
  "environment",
  "agent",
  "capability",
  "dependency",
];

/** 节点类型 → 列号；未知类型排到最后一列（不丢节点）。 */
export function columnOf(type: TopologyNodeType): number {
  const index = COLUMN_ORDER.indexOf(type);
  return index === -1 ? COLUMN_ORDER.length : index;
}

/** 布局后的一个节点。 */
export interface NodeBox {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly node: TopologyNode;
}

/** 一次布局的结果。 */
export interface TopologyLayout {
  readonly boxes: readonly NodeBox[];
  readonly byId: ReadonlyMap<string, NodeBox>;
  readonly width: number;
  readonly height: number;
}

/**
 * 计算布局。
 *
 * 节点**一个都不丢**：类型不在契约闭集里的节点排到最后一列，
 * 而不是被过滤掉——拓扑是"这个项目长什么样"的完整回答。
 */
export function layoutTopology(nodes: readonly TopologyNode[]): TopologyLayout {
  const columns = new Map<number, TopologyNode[]>();
  for (const node of nodes) {
    const column = columnOf(node.type);
    const bucket = columns.get(column);
    if (bucket === undefined) {
      columns.set(column, [node]);
    } else {
      bucket.push(node);
    }
  }

  const boxes: NodeBox[] = [];
  const byId = new Map<string, NodeBox>();
  let maxRows = 0;

  const orderedColumns = [...columns.keys()].sort((a, b) => a - b);
  for (const column of orderedColumns) {
    const bucket = columns.get(column) ?? [];
    // 列内排序：`label` 优先，`id` 兜底 —— 保证同一份拓扑每次布局都一致。
    const sorted = [...bucket].sort((a, b) => {
      if (a.label !== b.label) {
        return a.label < b.label ? -1 : 1;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    sorted.forEach((node, index) => {
      const box: NodeBox = {
        id: node.id,
        x: CANVAS_PADDING + column * (NODE_WIDTH + COLUMN_GAP),
        y: CANVAS_PADDING + index * (NODE_HEIGHT + ROW_GAP),
        node,
      };
      boxes.push(box);
      byId.set(node.id, box);
    });
    maxRows = Math.max(maxRows, sorted.length);
  }

  const columnCount = Math.max(orderedColumns.length, 1);
  return {
    boxes,
    byId,
    width: CANVAS_PADDING * 2 + columnCount * NODE_WIDTH + (columnCount - 1) * COLUMN_GAP,
    height:
      CANVAS_PADDING * 2 +
      Math.max(maxRows, 1) * NODE_HEIGHT +
      (Math.max(maxRows, 1) - 1) * ROW_GAP,
  };
}

/**
 * 连线的 SVG 路径。
 *
 * 统一从**源框右侧**连到**目标框左侧**：拓扑方向恒为左 → 右，
 * 回边（同一列内的依赖边）因此会自然地绕回去——
 * 那正是"这条依赖指回同一列的另一个智能体"的直观画法。
 */
export function edgePath(source: NodeBox, target: NodeBox): string {
  const x1 = source.x + NODE_WIDTH;
  const y1 = source.y + NODE_HEIGHT / 2;
  const x2 = target.x;
  const y2 = target.y + NODE_HEIGHT / 2;
  const dx = Math.max((x2 - x1) / 2, 40);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}
