/**
 * V-12 实时事件流页。
 *
 * 真源：`docs/platform/console-views.md` §15.2（实时事件流）/ §1（视图清单），
 * 以及 `docs/contracts/openapi.yaml` 的 `streamEvents`。
 *
 * ## 这一页消费的是**裸事件**，不是包络
 *
 * SSE 的 `data:` 里**没有** `code` / `data` / `message` / `request_id` /
 * `timestamp` / `trace_id` 六个包络字段——SSE 是长连接，HTTP 响应头早已发出，
 * 包络既无处安放也无意义。所以路径只有**一层** `data` 前缀：
 * `data.event_id` / `data.event_type` / `data.occurred_at`……
 *
 * ## 四条贯穿全页的规则
 *
 * 1. **CV-36**：SSE 是 **at-least-once** 投递，同一个 `event_id` 可能到达多次。
 *    前端**必须**按 `event_id` 去重，否则计数会漂移。
 * 2. **CV-37**：**不得**假定字段一定存在。事件负载按"至少含
 *    `event_id` / `event_type` / `occurred_at`"处理，其余按可选处理；
 *    解析失败（不是合法 JSON）**静默丢弃**，不打断整条通道。
 * 3. **CV-23**：通道不可用（403 / 404 / 网络中断）时**显式提示**并降级，
 *    **不得**静默显示一个空列表。
 * 4. 断线**续传**：重连时带上 `Last-Event-ID`（上一条的 `event_id`），
 *    服务端从该位置**之后**续传。游标失效时服务端返回 `400`——
 *    那时**必须**如实告诉用户"续传失败，已从头开始"，而不是假装没丢过事件。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { useApiClient } from "../api/ApiContext";
import {
  openProjectEventStream,
  REALTIME_EVENT_TYPES,
  type RealtimeEvent,
  type RealtimeEventType,
} from "../api/events";
import { EmptyState, ErrorState } from "../components/Feedback";
import { JsonTree } from "../components/JsonTree";
import { formatDateTime, formatMissing, MISSING_VALUE } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

/** 页面最多保留的事件条数（超出丢最旧的）。 */
const MAX_EVENTS = 200;

/** 通道状态。 */
type StreamStatus = "connecting" | "open" | "closed" | "error";

/**
 * 状态 → 文案 key。
 *
 * 显式列出而不是模板串拼接：拼出来的 key 在字典里搜不到，
 * 改名时也不会被任何静态检查发现。
 */
const STATUS_KEY: Readonly<Record<StreamStatus, string>> = {
  connecting: "event.stream.status.connecting",
  open: "event.stream.status.open",
  closed: "event.stream.status.closed",
  error: "event.stream.status.error",
};

export function EventStreamPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const { t } = useI18n();

  const [typeFilter, setTypeFilter] = useState<RealtimeEventType | "">("");
  const [events, setEvents] = useState<readonly RealtimeEvent[]>([]);
  const [status, setStatus] = useState<StreamStatus>("connecting");
  const [error, setError] = useState<unknown>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  /**
   * 续传游标：最近一条事件的 `event_id`。
   *
   * 用 ref 而不是 state——它每来一条事件就变一次，放进 state 会把整棵组件树
   * 重渲染一遍，而它的唯一用途是"下次连接时读一下"。
   */
  const lastEventIdRef = useRef<string | undefined>(undefined);

  /**
   * 已见过的 `event_id`（**页面级**去重，CV-36）。
   *
   * API 层按连接去重；这里再按**页面**去一次，因为重连会开一条**新**连接——
   * 新连接的去重集合是空的，服务端若重发了同一条事件，页面上就会出现重复行。
   * 页面级的集合跨重连保留，只有**换了订阅范围**（改了类型筛选）才清空。
   */
  const seenEventIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    setStatus("connecting");
    setError(null);

    const run = async (): Promise<void> => {
      try {
        await openProjectEventStream({
          client,
          projectId,
          signal: controller.signal,
          eventTypes: typeFilter === "" ? undefined : [typeFilter],
          lastEventId: lastEventIdRef.current,
          onOpen: () => {
            if (!cancelled) {
              setStatus("open");
            }
          },
          onEvent: (event) => {
            const id = event.event_id;
            if (id !== undefined && id !== "") {
              if (seenEventIdsRef.current.has(id)) {
                return;
              }
              seenEventIdsRef.current.add(id);
              lastEventIdRef.current = id;
            }
            setEvents((previous) => [event, ...previous].slice(0, MAX_EVENTS));
          },
        });
        // 流正常结束（服务端主动关闭或 keepalive 结束）。
        if (!cancelled) {
          setStatus("closed");
        }
      } catch (cause) {
        // 主动取消不算错误：那是组件卸载或筛选条件变化导致的正常收尾。
        if (cancelled || controller.signal.aborted) {
          return;
        }
        setError(cause);
        setStatus("error");
      }
    };

    void run();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [client, projectId, retryNonce, typeFilter]);

  const reconnect = useCallback((): void => {
    // 续传游标**保留**：重连要接着上次的位置，而不是从头再来。
    setRetryNonce((value) => value + 1);
  }, []);

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("event.stream.title")}</h1>
        <p className="vs-page__subtitle">{t("event.stream.subtitle")}</p>
      </header>

      <section className="vs-filters" aria-label={t("common.filter")}>
        <label className="vs-field" htmlFor="event-stream-type">
          <span className="vs-field__label">{t("event.stream.filter.type")}</span>
          <select
            id="event-stream-type"
            className="vs-select"
            value={typeFilter}
            onChange={(event) => {
              setTypeFilter(event.target.value as RealtimeEventType | "");
              // 换了订阅范围 = 换了一条流：游标不再适用于新范围，重新开始。
              // 去重集合也一并清空——新范围是新的一条流，旧范围的 id 不该拦住它。
              lastEventIdRef.current = undefined;
              seenEventIdsRef.current = new Set<string>();
              setEvents([]);
            }}
          >
            <option value="">{t("common.filter.all")}</option>
            {REALTIME_EVENT_TYPES.map((type) => (
              <option value={type} key={type}>
                {t.enum("event.type", type)}
              </option>
            ))}
          </select>
        </label>

        <span
          className={`vs-event-stream__status vs-event-stream__status--${status}`}
          role="status"
        >
          {t(STATUS_KEY[status])}
        </span>

        <button
          type="button"
          className="vs-button vs-button--ghost"
          onClick={() => {
            setEvents([]);
          }}
        >
          {t("event.stream.clear")}
        </button>
        <button type="button" className="vs-button vs-button--ghost" onClick={reconnect}>
          {t("event.stream.reconnect")}
        </button>
      </section>

      {status === "error" ? (
        <ErrorState
          error={error}
          level="page"
          onRetry={() => {
            reconnect();
          }}
        />
      ) : null}

      {status === "closed" ? (
        <p className="vs-notice vs-notice--warning" role="status">
          {t("event.stream.closed.hint")}
        </p>
      ) : null}

      {events.length > 0 ? (
        <div className="vs-table-wrapper">
          <table className="vs-table">
            <caption className="visually-hidden">{t("event.stream.title")}</caption>
            <thead>
              <tr>
                <th scope="col" className="vs-table__th">
                  {t("event.stream.column.type")}
                </th>
                <th scope="col" className="vs-table__th">
                  {t("event.stream.column.time")}
                </th>
                <th scope="col" className="vs-table__th">
                  {t("event.stream.column.aggregate")}
                </th>
                <th scope="col" className="vs-table__th">
                  {t("event.stream.column.trace.id")}
                </th>
                <th scope="col" className="vs-table__th">
                  {t("event.stream.column.payload")}
                </th>
              </tr>
            </thead>
            <tbody>
              {events.map((event, index) => (
                <tr key={event.event_id ?? `idx-${String(index)}`}>
                  <td className="vs-table__td">
                    <span className="vs-badge vs-badge--neutral">
                      {event.event_type === undefined
                        ? MISSING_VALUE
                        : t.enum("event.type", event.event_type)}
                    </span>
                  </td>
                  <td className="vs-table__td">{formatDateTime(event.occurred_at)}</td>
                  <td className="vs-table__td">
                    {event.aggregate === undefined ? (
                      <span className="vs-muted">{MISSING_VALUE}</span>
                    ) : (
                      <span>
                        {formatMissing(event.aggregate.type)} / {formatMissing(event.aggregate.id)}
                      </span>
                    )}
                  </td>
                  <td className="vs-table__td">
                    {event.trace_id === undefined || event.trace_id === "" ? (
                      <span className="vs-muted">{MISSING_VALUE}</span>
                    ) : (
                      <Link
                        className="vs-link"
                        to={`/projects/${projectId}/calls/${event.trace_id}`}
                      >
                        {event.trace_id}
                      </Link>
                    )}
                  </td>
                  <td className="vs-table__td">
                    {event.payload === undefined ? (
                      <span className="vs-muted">{MISSING_VALUE}</span>
                    ) : (
                      <details className="vs-trace-attributes__summary">
                        <summary>{t("event.stream.payload.summary")}</summary>
                        <JsonTree value={event.payload} />
                      </details>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : status === "error" ? null : (
        <EmptyState title={t("event.stream.empty")} description={t("event.stream.empty.hint")} />
      )}
    </div>
  );
}
