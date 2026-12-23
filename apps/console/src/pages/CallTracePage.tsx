/**
 * V-05b 调用链路页。
 *
 * 真源：`docs/platform/console-views.md` §7.2（链路详情字段表 + CV-21 / CV-21a）。
 *
 * ## 端点形态
 *
 * `GET /v1/calls/{trace_id}` 是 **C 类路径**——**不带** `project_id`：
 * 调用方手里只有 `trace_id`，归属项目由服务端反查（C-32 / AI-02）。
 * 前端因此**不能**自造 `/v1/projects/{id}/calls/{trace_id}` 那个端点。
 *
 * ## 这一页的契约要点
 *
 * 1. **CV-21**：跨度渲染**降级安全**——缺 `name` 显示 `span`；缺 `start_time`
 *    的跨度排最后并标"时间缺失"；缺 `duration_ms` 显示 `—` 而不是 `0 ms`；
 *    渲染**永不抛错**。
 * 2. **CV-21a**：`span_id` 是平台自己的调用记录 id（`call_…` 形态），**不是**
 *    W3C 的 16 位十六进制 span id。平台进程当前没有接入 OTel tracer provider，
 *    所以这一页展示的是"**平台自己记录的调用序列**"，不是完整的分布式链路。
 *    前端**不得**因为形态不对就报错或丢弃跨度。
 * 3. **VS-15 / VS-26**：甘特图旁边**永远**有等价表格，图表摘要由数据生成。
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Link, useParams } from "react-router-dom";

import { ERROR_CODES } from "@agentvisor/protocol";

import { getCallTrace } from "../api/calls";
import { ApiError } from "../api/envelope";
import { useApiClient } from "../api/ApiContext";
import { CallTraceTable } from "../components/calls/CallTraceTable";
import { TraceGanttChart } from "../components/calls/TraceGanttChart";
import { buildTraceTimeline } from "../components/calls/traceTimeline";
import { CopyButton } from "../components/CopyButton";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { useI18n } from "../i18n/I18nContext";

export function CallTracePage(): JSX.Element {
  const { projectId = "", traceId = "" } = useParams<{ projectId: string; traceId: string }>();
  const client = useApiClient();
  const { t } = useI18n();

  const query = useQuery({
    queryKey: ["call-trace", traceId],
    queryFn: ({ signal }) => getCallTrace(client, traceId, signal),
    // VS-21：刷新时保留旧数据，避免整页闪成骨架屏。
    placeholderData: (previous) => previous,
  });

  // 降级规则在**数据层**落地（CV-21）：组件只负责呈现。
  const timeline = useMemo(() => buildTraceTimeline(query.data?.spans ?? []), [query.data]);

  const notFound =
    query.error instanceof ApiError &&
    (query.error.code === ERROR_CODES.NOT_FOUND ||
      query.error.code === ERROR_CODES.AGENT_NOT_FOUND);

  return (
    <main className="vs-page">
      <header className="vs-page__header">
        <Link className="vs-link" to={`/projects/${projectId}/calls`}>
          ← {t("nav.calls")}
        </Link>
        <div className="vs-trace-heading">
          <h1 className="vs-page__title">{traceId}</h1>
          <CopyButton
            value={traceId}
            label={t("call.trace.copy.trace.id")}
            copiedLabel={t("call.trace.copied")}
          />
        </div>
        <p className="vs-page__subtitle">{t("call.trace.subtitle")}</p>
      </header>

      {query.isError ? (
        notFound ? (
          <EmptyState
            title={t("call.trace.not.found")}
            description={t("call.trace.not.found.hint")}
          />
        ) : (
          <ErrorState
            error={query.error}
            level="page"
            onRetry={() => {
              void query.refetch();
            }}
          />
        )
      ) : null}

      {query.isPending ? <SkeletonRows rows={4} columns={4} /> : null}

      {query.isSuccess ? (
        timeline.rows.length === 0 ? (
          <EmptyState title={t("call.trace.empty")} description={t("call.trace.empty.hint")} />
        ) : (
          <>
            <TraceGanttChart timeline={timeline} />
            <CallTraceTable rows={timeline.rows} projectId={projectId} />
          </>
        )
      ) : null}
    </main>
  );
}
