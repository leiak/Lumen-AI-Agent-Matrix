/**
 * V-06 异步任务页。
 *
 * 真源：`docs/platform/console-views.md` §8（V-06 异步任务 + CV-22 / CV-23），
 * `docs/contracts/openapi.yaml` 的 `getTask` / `cancelTask`。
 *
 * ## 端点形态
 *
 * `GET /v1/tasks/{task_id}` 与 `POST /v1/tasks/{task_id}/cancel` 都是 **C 类路径**
 * ——**不带** `project_id`：调用方手里只有 `task_id`，归属项目由服务端反查
 * （C-32 / AI-02）。前端因此**不能**自造 `/v1/projects/{id}/tasks/{task_id}`。
 *
 * ## 这一页的契约要点
 *
 * 1. **CV-22**：结果被外置（`__ref`）时渲染成"结果已外置"链接，
 *    **不**把 `__ref` 当普通字段展开。
 * 2. **CV-23**：任务页**不轮询**——优先用 SSE 接收任务状态变更；
 *    只有 SSE 通道不可用时才降级为 3 秒轮询，**并且必须在页面上标注**。
 * 3. **CV-06**：`0` 与缺失必须可区分——进度 `0` 显示 `0%`，缺失的错误码显示 `—`。
 * 4. **CV-10**：取消是写操作，**不做乐观更新**——成功后重新拉取，
 *    页面渲染的永远是服务端 `GET` 回来的那份数据。
 * 5. **AI-21 / I-17**：任务**执行失败**时 `GET` 依然返回 HTTP 200，
 *    失败信息在 `status` 与 `error_code` 里。因此**只有** 403 / 404 是 HTTP 失败，
 *    其余"看起来像失败"的状态都走正常渲染路径。
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";

import { ERROR_CODES } from "@agentvisor/protocol";

import { useApiClient } from "../api/ApiContext";
import { ApiError } from "../api/envelope";
import { openTaskEventStream } from "../api/events";
import { cancelTask, getTask, isTerminalTaskStatus } from "../api/tasks";
import { CopyButton } from "../components/CopyButton";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { FieldRow, MissingValue } from "../components/FieldRow";
import { TaskConclusionBar } from "../components/task/TaskConclusionBar";
import { TaskResultTree } from "../components/task/TaskResultTree";
import { TaskStatusBadge } from "../components/task/TaskStatusBadge";
import { formatDateTime } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

/** 降级轮询的间隔（毫秒）——CV-23 规定 3 秒。 */
const POLL_INTERVAL_MS = 3000;

export function TaskDetailPage(): JSX.Element {
  const { projectId = "", taskId = "" } = useParams<{ projectId: string; taskId: string }>();
  const client = useApiClient();
  const { t } = useI18n();

  /** SSE 通道是否已断开（已降级为轮询）。 */
  const [degraded, setDegraded] = useState(false);

  const query = useQuery({
    queryKey: ["task", taskId],
    queryFn: ({ signal }) => getTask(client, taskId, signal),
    // VS-21：刷新时保留旧数据，避免整页闪成骨架屏。
    placeholderData: (previous) => previous,
    // CV-23：只有降级之后才轮询；终态任务没有"还在跑"这回事，不再轮询。
    refetchInterval: (q) => {
      if (!degraded) {
        return false;
      }
      const data = q.state.data;
      if (data === undefined || isTerminalTaskStatus(data.status)) {
        return false;
      }
      return POLL_INTERVAL_MS;
    },
  });

  const task = query.data;
  const hasData = task !== undefined;
  const terminal = task !== undefined && isTerminalTaskStatus(task.status);

  // 实时通道收到事件后要重新拉取——用 ref 取最新的 `refetch`，
  // 免得把函数塞进 effect 依赖里导致连接反复重连。
  const refetchRef = useRef(query.refetch);
  refetchRef.current = query.refetch;

  useEffect(() => {
    // 终态任务不需要实时通道；没有数据时也还不知道要不要等。
    if (!hasData || terminal) {
      return;
    }
    const controller = new AbortController();
    let disposed = false;

    void openTaskEventStream({
      client,
      projectId,
      taskId,
      signal: controller.signal,
      onTaskEvent: () => {
        void refetchRef.current();
      },
    })
      .catch(() => {
        // 通道不可用（端点不存在 / 403 / 网络中断）——下面的 finally 统一降级。
      })
      .finally(() => {
        if (!disposed) {
          setDegraded(true);
        }
      });

    return () => {
      disposed = true;
      controller.abort();
    };
  }, [client, projectId, taskId, hasData, terminal]);

  const mutation = useMutation({
    mutationFn: () => cancelTask(client, taskId),
    onSuccess: () => {
      // CV-10：写操作不做乐观更新——成功后重新拉取，
      // 页面渲染的永远是服务端 GET 回来的那份数据。
      void query.refetch();
    },
  });

  const notFound =
    query.error instanceof ApiError &&
    (query.error.code === ERROR_CODES.TASK_NOT_FOUND || query.error.code === ERROR_CODES.NOT_FOUND);

  return (
    <main className="vs-page">
      <header className="vs-page__header">
        <div className="vs-trace-heading">
          <h1 className="vs-page__title">{taskId}</h1>
          <CopyButton
            value={taskId}
            label={t("task.detail.copy.task.id")}
            copiedLabel={t("task.detail.copied")}
          />
        </div>
        <p className="vs-page__subtitle">{t("task.detail.subtitle")}</p>
      </header>

      {task !== undefined ? <TaskConclusionBar task={task} /> : null}

      {degraded ? (
        <p className="vs-notice vs-notice--warning" aria-live="polite">
          {t("task.detail.degraded")}
        </p>
      ) : null}

      {query.isError ? (
        notFound ? (
          <EmptyState
            title={t("task.detail.not.found")}
            description={t("task.detail.not.found.hint")}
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

      {query.isPending ? <SkeletonRows rows={4} columns={2} /> : null}

      {task !== undefined ? (
        <>
          <section className="vs-card vs-task-detail">
            <FieldRow label={t("task.detail.status")}>
              <TaskStatusBadge value={task.status} />
            </FieldRow>

            <FieldRow label={t("task.detail.progress")}>
              <span className="vs-num" id="task-progress">
                {`${task.progress}%`}
              </span>
            </FieldRow>

            {task.status === "running" ? (
              <div
                className="vs-progress"
                role="progressbar"
                aria-valuenow={task.progress}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={t("task.detail.progress.label")}
              >
                <span className="vs-progress__fill" style={{ width: `${task.progress}%` }} />
              </div>
            ) : null}

            <div id="task-error">
              <FieldRow label={t("task.detail.error.code")}>
                {task.error_code === undefined ? (
                  <MissingValue />
                ) : (
                  <span className="vs-num">{task.error_code}</span>
                )}
              </FieldRow>
              <FieldRow label={t("task.detail.error.message")}>
                {task.error_message === undefined || task.error_message === "" ? (
                  <MissingValue />
                ) : (
                  task.error_message
                )}
              </FieldRow>
            </div>

            <FieldRow label={t("task.detail.created.at")}>
              {formatDateTime(task.created_at)}
            </FieldRow>
            <FieldRow label={t("task.detail.updated.at")}>
              {formatDateTime(task.updated_at)}
            </FieldRow>
            <FieldRow label={t("task.detail.finished.at")}>
              {task.finished_at === undefined ? <MissingValue /> : formatDateTime(task.finished_at)}
            </FieldRow>
          </section>

          {task.result !== undefined && task.result !== null ? (
            <section className="vs-card vs-task-result">
              <h2 className="vs-card__title">{t("task.detail.result.title")}</h2>
              <TaskResultTree result={task.result} />
            </section>
          ) : null}

          {/*
            终态任务**不显示**取消按钮：
            服务端对 `succeeded` / `failed` / `timeout` 的取消一律返回 `30011`（409），
            对 `canceled` 的重复取消是幂等成功——两种情况下这个按钮都只会换来
            一个用户无法处理的错误或一次毫无意义的点击。
          */}
          {!terminal ? (
            <section className="vs-task-actions">
              {mutation.isError ? <ErrorState error={mutation.error} level="block" /> : null}
              <button
                type="button"
                className="vs-button vs-button--danger"
                disabled={mutation.isPending}
                onClick={() => {
                  mutation.mutate();
                }}
              >
                {mutation.isPending ? t("task.detail.cancel.busy") : t("task.detail.cancel")}
              </button>
            </section>
          ) : null}
        </>
      ) : null}
    </main>
  );
}
