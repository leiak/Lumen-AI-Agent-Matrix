/**
 * V-05 调用记录页的列定义。
 *
 * 真源：`docs/platform/console-views.md` §7.1（19 列）。
 *
 * ## 为什么列定义是一份**数据**而不是一堆 JSX
 *
 * 与 `components/agent/columns.ts` 同理：列要被「列设置」开关（CV-09），
 * 顺序与默认可见性都是契约的一部分，写成 JSX 里的 `<th>` 串就没法在运行期切换。
 *
 * ## 默认可见列怎么定的（CV-09a）
 *
 * §7.1 给出了 19 列，但**没有**给出默认可见列的集合——这是文档的一处缺口。
 * §16 的 CV-09 写的是"默认可见列固定为 1~11"，那是 §4.1 智能体列表的**具体**结论
 * （19 列的智能体表），把它逐字套到调用流水上会得到一个**不可用的默认视图**：
 * 结果（列 12）、业务码（13）、HTTP 状态（14）、耗时（15）全被隐藏——
 * 而"这次调用成没成、快不快"恰恰是调用流水页存在的理由。
 *
 * 因此本实现按**这一页的阅读任务**取默认可见集（结论写进 §7.1 的 CV-09a）：
 * 定位（调用 ID / 追踪 ID）→ 主体（智能体 / 能力）→ 分类（调用类型）→
 * 结论（结果 / 业务码 / HTTP 状态）→ 代价（耗时 / 错误信息）→ 时间（开始时间）。
 *
 * 其余 8 列（请求 ID / 版本 / 部署 / 环境 / 项目 / 调用方 / 命中权重 / 结束时间）
 * 进「列设置」按需开启。结束时间被藏起来是有意的：耗时（15）已经是它的等价物，
 * 而"什么时候开始的"才是排障时更常问的那个。
 */
import type { CallRecord } from "../../api/calls";

export interface CallColumnDef {
  /** 列序号（1 起），与 §7.1 表格的 `#` 列一致。 */
  readonly index: number;
  /** 表头文案 key（VS-29：不硬编码文案）。 */
  readonly labelKey: string;
  /** 数据字段名（`CallRecord` 上的键）。 */
  readonly field: keyof CallRecord;
  /** 默认是否可见。 */
  readonly defaultVisible: boolean;
  /** 数值列右对齐（VS-07）。 */
  readonly numeric?: boolean;
}

/** 19 列定义，顺序与 §7.1 完全一致。 */
export const CALL_COLUMNS: readonly CallColumnDef[] = [
  { index: 1, labelKey: "call.column.id", field: "id", defaultVisible: true },
  { index: 2, labelKey: "call.column.trace.id", field: "trace_id", defaultVisible: true },
  { index: 3, labelKey: "call.column.request.id", field: "request_id", defaultVisible: false },
  { index: 4, labelKey: "call.column.agent", field: "agent_id", defaultVisible: true },
  { index: 5, labelKey: "call.column.version", field: "version_id", defaultVisible: false },
  { index: 6, labelKey: "call.column.deployment", field: "deployment_id", defaultVisible: false },
  {
    index: 7,
    labelKey: "call.column.environment",
    field: "environment_id",
    defaultVisible: false,
  },
  { index: 8, labelKey: "call.column.project", field: "project_id", defaultVisible: false },
  { index: 9, labelKey: "call.column.capability", field: "capability", defaultVisible: true },
  { index: 10, labelKey: "call.column.caller", field: "caller_id", defaultVisible: false },
  { index: 11, labelKey: "call.column.kind", field: "call_kind", defaultVisible: true },
  { index: 12, labelKey: "call.column.result", field: "result", defaultVisible: true },
  {
    index: 13,
    labelKey: "call.column.biz.code",
    field: "biz_code",
    defaultVisible: true,
    numeric: true,
  },
  {
    index: 14,
    labelKey: "call.column.http.status",
    field: "http_status",
    defaultVisible: true,
    numeric: true,
  },
  {
    index: 15,
    labelKey: "call.column.duration",
    field: "duration_ms",
    defaultVisible: true,
    numeric: true,
  },
  {
    index: 16,
    labelKey: "call.column.hit.weight",
    field: "hit_weight",
    defaultVisible: false,
    numeric: true,
  },
  {
    index: 17,
    labelKey: "call.column.error.message",
    field: "error_message",
    defaultVisible: true,
  },
  { index: 18, labelKey: "call.column.started.at", field: "started_at", defaultVisible: true },
  { index: 19, labelKey: "call.column.finished.at", field: "finished_at", defaultVisible: false },
];

/** 默认可见的列（CV-09a，理由见本文件头）。 */
export const DEFAULT_VISIBLE_COLUMNS: readonly number[] = CALL_COLUMNS.filter(
  (column) => column.defaultVisible,
).map((column) => column.index);
