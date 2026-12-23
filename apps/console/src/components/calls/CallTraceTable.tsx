/**
 * 调用链路的**等价表格**。
 *
 * 真源：`docs/platform/console-views.md` §7.2 的字段表。
 *
 * ## 为什么图旁边一定要有这张表
 *
 * **VS-15**：精确读数必须用表格；图表只承载位置与分布。
 * **VS-26**：图表要有数据生成的摘要，但摘要给不出"这一段耗时 120 ms、
 * 那一段没有开始时间"这种逐行读数。所以甘特图与这张表**成对出现**，
 * 两者的行序**完全一致**（同一份 `traceTimeline.rows`）。
 *
 * ## 降级规则在这一层的落点（CV-21）
 *
 * | 情况            | 表格里的呈现                                        |
 * | --------------- | --------------------------------------------------- |
 * | 缺 `name`       | 显示 `span`                                          |
 * | 缺 `start_time` | 开始时间显示 `—`，并在旁边标"时间缺失"              |
 * | 缺 `duration_ms`| 耗时显示 `—`（**不是** `0 ms`）                      |
 *
 * **CV-21a**：`span_id` 是平台自己的 `call_…` id，**不校验形态、不丢弃**。
 */
import { Link } from "react-router-dom";

import { IdCell } from "../IdCell";
import { formatDateTime, formatDurationMs, formatId } from "../../format/format";
import { useI18n } from "../../i18n/I18nContext";
import type { TraceSpanRow } from "./traceTimeline";

export interface CallTraceTableProps {
  readonly rows: readonly TraceSpanRow[];
  /** 智能体链接要拼的项目路径。 */
  readonly projectId: string;
}

export function CallTraceTable({ rows, projectId }: CallTraceTableProps): JSX.Element {
  const { t } = useI18n();

  return (
    <div className="vs-table-wrapper">
      <table className="vs-table vs-table--compact">
        <caption className="visually-hidden">{t("call.trace.table.caption")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("call.trace.column.span.id")}</th>
            <th scope="col">{t("call.trace.column.parent.span.id")}</th>
            <th scope="col">{t("call.trace.column.name")}</th>
            <th scope="col">{t("call.trace.column.service")}</th>
            <th scope="col">{t("call.trace.column.agent")}</th>
            <th scope="col">{t("call.trace.column.capability")}</th>
            <th scope="col">{t("call.trace.column.start.time")}</th>
            <th scope="col">{t("call.trace.column.duration")}</th>
            <th scope="col">{t("call.trace.column.status")}</th>
            <th scope="col">{t("call.trace.column.attributes")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.spanId}>
              <td className="vs-table__td">
                <IdCell value={row.spanId} />
              </td>
              <td className="vs-table__td">
                {/* 根跨度没有父跨度 → `—`（§7.2）。 */}
                <IdCell value={row.parentSpanId} />
              </td>
              <td className="vs-table__td">
                {/* 层级用缩进表达（不新增列——§7.2 的字段表里没有"层级"这一列）。 */}
                <span style={{ paddingInlineStart: `${row.depth * 16}px` }}>
                  {row.name ?? t("call.trace.span.fallback")}
                </span>
              </td>
              <td className="vs-table__td">
                <Text value={row.service} />
              </td>
              <td className="vs-table__td">
                {row.agentId === undefined ? (
                  <span className="vs-muted">—</span>
                ) : (
                  <Link className="vs-link" to={`/projects/${projectId}/agents/${row.agentId}`}>
                    {formatId(row.agentId)}
                  </Link>
                )}
              </td>
              <td className="vs-table__td">
                <Text value={row.capability} />
              </td>
              <td className="vs-table__td">
                {row.startTimeMissing ? (
                  <>
                    <span className="vs-muted">—</span>{" "}
                    <span className="vs-badge vs-badge--call-warning">
                      {t("call.trace.time.missing")}
                    </span>
                  </>
                ) : (
                  formatDateTime(row.startTime)
                )}
              </td>
              <td className="vs-table__td vs-num">
                {/* 缺耗时 → `—`；耗时为 0 → `0 ms`（CV-06 / CV-21）。 */}
                {formatDurationMs(row.durationMs)}
              </td>
              <td className="vs-table__td">
                <TraceStatus status={row.status} />
              </td>
              <td className="vs-table__td">
                <Attributes attributes={row.attributes} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 缺失值 → 弱化的 em dash（CV-06：与 0 视觉可区分）。 */
function Text({ value }: { value: string | undefined }): JSX.Element {
  if (value === undefined || value === "") {
    return <span className="vs-muted">—</span>;
  }
  return <>{value}</>;
}

/**
 * 跨度状态徽章。
 *
 * 状态是**自由字符串**（契约里 `status: { type: string }`），不是受控枚举，
 * 所以这里**原样显示**（VS-28：标识符不做本地化变换），
 * 只用底色分档，且**始终带文字**（VS-03：颜色只是冗余编码）。
 */
function TraceStatus({ status }: { status: string | undefined }): JSX.Element {
  if (status === undefined || status === "") {
    return <span className="vs-muted">—</span>;
  }
  const lower = status.toLowerCase();
  const tone =
    lower.includes("error") || lower.includes("fail")
      ? "vs-badge--call-danger"
      : lower.includes("ok") || lower.includes("success")
        ? "vs-badge--call-success"
        : "vs-badge--call";
  return <span className={`vs-badge ${tone}`}>{status}</span>;
}

/**
 * 跨度属性：自由形状 → 折叠键值表（§7.2）。
 */
function Attributes({
  attributes,
}: {
  attributes: Readonly<Record<string, unknown>>;
}): JSX.Element {
  const { t } = useI18n();
  const entries = Object.entries(attributes);

  if (entries.length === 0) {
    return <span className="vs-muted">—</span>;
  }

  return (
    <details className="vs-trace-attributes">
      <summary className="vs-trace-attributes__summary">
        {t("call.trace.attributes.summary")}
      </summary>
      <dl className="vs-trace-attributes__list">
        {entries.map(([key, value]) => (
          <div className="vs-trace-attributes__entry" key={key}>
            <dt>{key}</dt>
            <dd>{renderAttributeValue(value)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** 属性值的呈现：字符串原样，其余用 JSON（自由形状，契约不约束其结构）。 */
function renderAttributeValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}
