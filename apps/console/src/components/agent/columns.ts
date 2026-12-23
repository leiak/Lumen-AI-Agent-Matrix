/**
 * V-02 列表页的列定义。
 *
 * 真源：`docs/platform/console-views.md` §4.1（19 列）。
 *
 * ## 为什么列定义是一份**数据**而不是一堆 JSX
 *
 * 列要能被「列设置」开关（CV-09），列的**顺序**与**默认可见性**都是契约的一部分。
 * 把它们写成 JSX 里的一串 `<th>`，就没法在运行期切换可见性，也没法用一份清单
 * 校验"默认可见 = 1..11"。
 *
 * ## 默认可见列的取值（CV-09）
 *
 * 文档里有一处**内部不一致**，本实现按**更严格**的那一条执行：
 * - §4.1 表后的说明写"列 13、16、17、18、19 为默认隐藏列"；
 * - 同一句又写"默认可见列为 1~11"。
 *
 * 两者对列 12（标签）、14（供应商）、15（环境）的处置不一致。
 * 取"默认可见列 = 1..11"是**两者的交集**（更严格、更保守），
 * 因此列 12~19 全部进「列设置」按需开启。
 * 该不一致已登记为文档缺口（见 `VERIFICATION.md`）。
 */
import type { AgentSummary } from "../../api/agents";

export interface AgentColumnDef {
  /** 列序号（1 起），与 §4.1 表格的 `#` 列一致。 */
  readonly index: number;
  /** 表头文案 key（VS-29：不硬编码文案）。 */
  readonly labelKey: string;
  /** 数据字段名（`AgentSummary` 上的键）。 */
  readonly field: keyof AgentSummary;
  /** 默认是否可见。 */
  readonly defaultVisible: boolean;
}

/**
 * 19 列定义，顺序与 §4.1 完全一致。
 *
 * `defaultVisible` 只对列 1..11 为 `true`（CV-09）。
 */
export const AGENT_COLUMNS: readonly AgentColumnDef[] = [
  { index: 1, labelKey: "agent.column.name", field: "display_name", defaultVisible: true },
  { index: 2, labelKey: "agent.column.type", field: "type", defaultVisible: true },
  { index: 3, labelKey: "agent.column.expected.status", field: "status", defaultVisible: true },
  {
    index: 4,
    labelKey: "agent.column.observed.status",
    field: "runtime_status",
    defaultVisible: true,
  },
  {
    index: 5,
    labelKey: "agent.column.latest.version",
    field: "latest_version",
    defaultVisible: true,
  },
  { index: 6, labelKey: "agent.column.weight", field: "weight", defaultVisible: true },
  { index: 7, labelKey: "agent.column.qps", field: "qps", defaultVisible: true },
  { index: 8, labelKey: "agent.column.error.rate", field: "error_rate", defaultVisible: true },
  {
    index: 9,
    labelKey: "agent.column.p99.latency",
    field: "p99_latency_ms",
    defaultVisible: true,
  },
  {
    index: 10,
    labelKey: "agent.column.last.heartbeat",
    field: "last_heartbeat_at",
    defaultVisible: true,
  },
  { index: 11, labelKey: "agent.column.owner.team", field: "owner_team", defaultVisible: true },
  { index: 12, labelKey: "agent.column.tags", field: "tags", defaultVisible: false },
  { index: 13, labelKey: "agent.column.description", field: "description", defaultVisible: false },
  { index: 14, labelKey: "agent.column.vendor", field: "vendor", defaultVisible: false },
  {
    index: 15,
    labelKey: "agent.column.environment",
    field: "environment_id",
    defaultVisible: false,
  },
  {
    index: 16,
    labelKey: "agent.column.deployment.id",
    field: "deployment_id",
    defaultVisible: false,
  },
  { index: 17, labelKey: "agent.column.version.id", field: "version_id", defaultVisible: false },
  { index: 18, labelKey: "agent.column.agent.id", field: "id", defaultVisible: false },
  { index: 19, labelKey: "agent.column.internal.name", field: "name", defaultVisible: false },
];

/** 默认可见的列（CV-09：列 1..11）。 */
export const DEFAULT_VISIBLE_COLUMNS: readonly number[] = AGENT_COLUMNS.filter(
  (column) => column.defaultVisible,
).map((column) => column.index);
