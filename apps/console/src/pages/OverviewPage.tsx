/**
 * V-01 项目概览页。
 *
 * 真源：`docs/platform/console-views.md` §3（指标卡区 / Top 错误区 / 联动的子区块）、
 * `docs/platform/console-visual-spec.md` §4.1（图表选型）/ §5.3（结论条）。
 *
 * ## 三条贯穿全页的规则
 *
 * 1. **CV-49**：九张卡共用**一个** UTC 自然日窗口（服务端算好）。前端**不**按本地
 *    时区换算窗口，**不**把 `success_rate` 再乘 100——它已经是百分数。
 * 2. **CV-06**：`success_rate` 与 `p99_latency_ms` **缺失时显示 `—`，不是 `0`**。
 *    "今天还没有调用"与"成功率 0%"是两件事。计数类字段同理：缺失是 `—`，
 *    真的是 `0` 就显示 `0`。
 * 3. **VS-17**：结论条给出**判断**（正常 / 需关注 / 异常），并且**可点击**跳到
 *    对应明细——它不是把指标卡数字拼成一句话。
 */
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";

import { getErrorMeta, isKnownErrorCode } from "@agentvisor/protocol";

import { listAlerts } from "../api/alerts";
import { useApiClient } from "../api/ApiContext";
import { listCalls } from "../api/calls";
import { getProjectOverview, type Overview } from "../api/overview";
import { getTopology } from "../api/topology";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import {
  formatDateTime,
  formatDurationMs,
  formatMissing,
  formatPercent,
  MISSING_VALUE,
} from "../format/format";
import { useI18n } from "../i18n/I18nContext";

/** 结论条的判断档位。 */
type Verdict = "normal" | "attention" | "critical";

/**
 * 判断档位 → 文案 key。
 *
 * **显式列出**而不是用模板串拼 key（`overview.verdict.${verdict}`）：
 * 拼出来的 key 在字典里搜不到，改名时也不会被 TypeScript 发现。
 */
const VERDICT_KEY: Readonly<Record<Verdict, string>> = {
  normal: "overview.verdict.normal",
  attention: "overview.verdict.attention",
  critical: "overview.verdict.critical",
};

export function OverviewPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const navigate = useNavigate();
  const { t } = useI18n();

  const overview = useQuery({
    queryKey: ["overview", projectId],
    queryFn: ({ signal }) => getProjectOverview(client, projectId, signal),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  const recentAlerts = useQuery({
    queryKey: ["overview", "alerts", projectId],
    queryFn: ({ signal }) => listAlerts(client, projectId, { page: 1, page_size: 5 }, signal),
  });

  const recentCalls = useQuery({
    queryKey: ["overview", "calls", projectId],
    queryFn: ({ signal }) => listCalls(client, projectId, { page: 1, page_size: 5 }, signal),
  });

  const topology = useQuery({
    queryKey: ["overview", "topology", projectId],
    queryFn: ({ signal }) => getTopology(client, projectId, {}, signal),
  });

  const data = overview.data;
  const verdict = judge(data);

  if (overview.isError) {
    return (
      <div className="vs-page">
        <header className="vs-page__header">
          <h1 className="vs-page__title">{t("overview.title")}</h1>
        </header>
        <ErrorState
          error={overview.error}
          level="page"
          onRetry={() => {
            void overview.refetch();
          }}
        />
      </div>
    );
  }

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        {/* 项目名走 H1（§3.1）；缺失时回落通用标题，不显示"—"。 */}
        <h1 className="vs-page__title">
          {data?.project_name !== undefined && data.project_name !== ""
            ? data.project_name
            : t("overview.title")}
        </h1>
        <p className="vs-page__subtitle">{t("overview.subtitle")}</p>
      </header>

      {data !== undefined ? (
        <OverviewConclusion
          data={data}
          verdict={verdict}
          onFocus={() => {
            if (verdict === "critical") {
              void navigate(`/projects/${projectId}/agents?runtime_status=offline`);
              return;
            }
            if (verdict === "attention") {
              void navigate(`/projects/${projectId}/alerts`);
              return;
            }
            void navigate(`/projects/${projectId}/agents`);
          }}
        />
      ) : null}

      {overview.isPending ? <SkeletonRows rows={2} columns={4} /> : null}

      {data !== undefined ? (
        <>
          <section className="vs-overview__cards" aria-label={t("overview.cards.title")}>
            <MetricCard
              label={t("overview.card.environments")}
              value={formatMissing(data.environment_count)}
            />
            <MetricCard label={t("overview.card.agents")} value={formatMissing(data.agent_count)} />
            <MetricCard
              label={t("overview.card.online")}
              value={formatMissing(data.online_count)}
              tone="ok"
            />
            <MetricCard
              label={t("overview.card.offline")}
              value={formatMissing(data.offline_count)}
              tone="bad"
            />
            <MetricCard
              label={t("overview.card.today.calls")}
              value={formatMissing(data.today_calls)}
            />
            <MetricCard
              label={t("overview.card.success.rate")}
              value={formatPercent(data.success_rate)}
              tone={successTone(data)}
            />
            <MetricCard
              label={t("overview.card.p99")}
              value={formatDurationMs(data.p99_latency_ms)}
            />
            <MetricCard
              label={t("overview.card.alerts")}
              value={formatMissing(data.alert_count)}
              tone={(data.alert_count ?? 0) > 0 ? "bad" : undefined}
            />
          </section>

          <TopErrors items={data.top_errors ?? []} />
        </>
      ) : null}

      <section className="vs-overview__links">
        <h2 className="vs-card__title">{t("overview.recent.alerts.title")}</h2>
        {recentAlerts.isError ? (
          <ErrorState
            error={recentAlerts.error}
            level="block"
            onRetry={() => {
              void recentAlerts.refetch();
            }}
          />
        ) : null}
        {recentAlerts.isSuccess ? (
          (recentAlerts.data.items ?? []).length === 0 ? (
            <EmptyState title={t("overview.recent.alerts.empty")} />
          ) : (
            <ul className="vs-overview__list">
              {recentAlerts.data.items.map((alert) => (
                <li key={alert.id}>
                  <span className={`vs-badge vs-badge--alert-${alert.severity}`}>
                    {t.enum("alert.severity", alert.severity)}
                  </span>
                  <span>{alert.message}</span>
                  <span className="vs-muted">{formatDateTime(alert.started_at)}</span>
                </li>
              ))}
            </ul>
          )
        ) : null}
        <button
          type="button"
          className="vs-button vs-button--ghost"
          onClick={() => {
            void navigate(`/projects/${projectId}/alerts`);
          }}
        >
          {t("overview.recent.alerts.more")}
        </button>

        <h2 className="vs-card__title">{t("overview.recent.calls.title")}</h2>
        {recentCalls.isError ? (
          <ErrorState
            error={recentCalls.error}
            level="block"
            onRetry={() => {
              void recentCalls.refetch();
            }}
          />
        ) : null}
        {recentCalls.isSuccess ? (
          (recentCalls.data.items ?? []).length === 0 ? (
            <EmptyState title={t("overview.recent.calls.empty")} />
          ) : (
            <ul className="vs-overview__list">
              {recentCalls.data.items.map((record) => (
                <li key={record.id}>
                  <span className="vs-muted">{record.agent_id ?? MISSING_VALUE}</span>
                  <span>{record.capability ?? MISSING_VALUE}</span>
                  <span className="vs-muted">{formatDateTime(record.started_at)}</span>
                </li>
              ))}
            </ul>
          )
        ) : null}
        <button
          type="button"
          className="vs-button vs-button--ghost"
          onClick={() => {
            void navigate(`/projects/${projectId}/calls`);
          }}
        >
          {t("overview.recent.calls.more")}
        </button>

        <h2 className="vs-card__title">{t("overview.topology.title")}</h2>
        {topology.isError ? (
          <ErrorState
            error={topology.error}
            level="block"
            onRetry={() => {
              void topology.refetch();
            }}
          />
        ) : null}
        {topology.isSuccess ? (
          <p className="vs-overview__topology-summary">
            {t("overview.topology.summary", {
              nodes: topology.data.nodes.length,
              edges: topology.data.edges.length,
            })}
          </p>
        ) : null}
        <button
          type="button"
          className="vs-button vs-button--ghost"
          onClick={() => {
            void navigate(`/projects/${projectId}/topology`);
          }}
        >
          {t("overview.topology.more")}
        </button>
      </section>
    </div>
  );
}

/**
 * 结论条的判断。
 *
 * 口径全部取自服务端算好的字段，**前端不做任何比例换算**（CV-01 / CV-49）。
 */
function judge(data: Overview | undefined): Verdict {
  if (data === undefined) {
    return "normal";
  }
  if ((data.offline_count ?? 0) > 0) {
    return "critical";
  }
  if ((data.alert_count ?? 0) > 0) {
    return "attention";
  }
  return "normal";
}

/**
 * 成功率的色调。
 *
 * **缺失不是 0%**（CV-06）：缺失显示 `—` 且**不**标红——
 * "今天还没有调用"不是异常。全失败（`0%`）才标红。
 */
function successTone(data: Overview): "ok" | "bad" | undefined {
  if (data.success_rate === undefined) {
    return undefined;
  }
  return data.success_rate === 0 ? "bad" : "ok";
}

/**
 * 结论条（VS-17）。
 *
 * 给出**判断**并可点击跳到对应明细；统计口径是**项目级**的
 * （`Overview` 是服务端算好的项目级快照），因此这里**不**标"当前页"。
 */
function OverviewConclusion({
  data,
  verdict,
  onFocus,
}: {
  data: Overview;
  verdict: Verdict;
  onFocus: () => void;
}): JSX.Element {
  const { t } = useI18n();
  const text =
    verdict === "critical"
      ? t("overview.conclusion.critical", {
          agent: data.agent_count ?? 0,
          online: data.online_count ?? 0,
          offline: data.offline_count ?? 0,
        })
      : verdict === "attention"
        ? t("overview.conclusion.attention", { count: data.alert_count ?? 0 })
        : t("overview.conclusion.normal", {
            agent: data.agent_count ?? 0,
            online: data.online_count ?? 0,
          });

  return (
    <div
      className={`vs-conclusion vs-conclusion--${verdict === "critical" ? "critical" : verdict}`}
      role="status"
    >
      <button type="button" className="vs-conclusion__verdict" onClick={onFocus}>
        {t(VERDICT_KEY[verdict])}
      </button>
      <p className="vs-conclusion__text">{text}</p>
    </div>
  );
}

/** 指标卡（§4.1："单个指标的当前值"用指标卡，**不用**仪表盘 / 圆环进度）。 */
function MetricCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "ok" | "bad";
}): JSX.Element {
  return (
    <div className="vs-card vs-overview__card">
      <p className="vs-card__title">{label}</p>
      <p
        className={`vs-overview__card-value ${tone === "bad" ? "vs-overview__card-value--bad" : tone === "ok" ? "vs-overview__card-value--ok" : ""}`}
      >
        {value}
      </p>
    </div>
  );
}

/**
 * Top 错误区（§3.2）。
 *
 * 选型是**横向条形图**（visual-spec §4.1："类别间单值比较"），
 * **不是**饼图（VS-14）。条长按 `count` 相对最大值缩放，
 * 同时**每条都给出数值**——精确读数必须能落到数字上（VS-15）。
 *
 * ## 错误码：**文案 + 标识符**两样都给
 *
 * §3.2 要求错误码"关联码表翻译为文案"：光给一个 `10001`，运维看不懂。
 * 所以每条给两样：
 *
 * - **文案** = 码表的 `name_zh` / `name_en`（按当前语言选）——
 *   那是码表**自带**的双语名，不是控制台自造的翻译；
 * - **标识符** = 原始码值，等宽呈现、**不本地化**（VS-28）——
 *   排障时要能直接把它抄进工单。
 *
 * 不在码表里的码（历史遗留）只显示原始码值，额外标注"未知错误码"，
 * **不得**丢弃该条、也**不得**白屏（CV-08）。
 */
function TopErrors({ items }: { items: readonly { code: number; count: number }[] }): JSX.Element {
  const { t, locale } = useI18n();
  if (items.length === 0) {
    return (
      <section className="vs-card vs-overview__errors">
        <h2 className="vs-card__title">{t("overview.errors.title")}</h2>
        <EmptyState title={t("overview.errors.empty")} />
      </section>
    );
  }

  const max = items.reduce((acc, item) => (item.count > acc ? item.count : acc), 0);

  return (
    <section className="vs-card vs-overview__errors">
      <h2 className="vs-card__title">{t("overview.errors.title")}</h2>
      <ul className="vs-overview__bars">
        {items.map((item) => {
          const meta = getErrorMeta(item.code);
          const known = isKnownErrorCode(item.code);
          const text = known
            ? locale === "zh-CN"
              ? (meta?.nameZh ?? String(item.code))
              : (meta?.nameEn ?? String(item.code))
            : String(item.code);
          return (
            <li className="vs-overview__bar" key={item.code}>
              <span className="vs-overview__bar-label" title={String(item.code)}>
                {text}
              </span>
              <span className="vs-overview__bar-code">
                {known ? <code className="vs-code">{item.code}</code> : null}
              </span>
              <span className="vs-overview__bar-track">
                <span
                  className="vs-overview__bar-fill"
                  style={{ width: max === 0 ? "0%" : `${(item.count / max) * 100}%` }}
                />
              </span>
              <span className="vs-num">{item.count}</span>
              {!known ? (
                <span className="vs-muted vs-overview__bar-unknown">
                  {t("overview.errors.unknown.code")}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
