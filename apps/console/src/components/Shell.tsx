/**
 * 控制台外壳：TopBar + SideNav。
 *
 * 规则：
 * - **VS-16**：侧导航项按权限过滤，无权限的项**不渲染**（而不是置灰——
 *   置灰会泄露"存在这个功能"）。
 *
 * ## 当前为什么还不按权限过滤
 *
 * 权限过滤需要知道当前用户的角色，而角色来自 JWT 的 `roles` / `projects` claim。
 * 这两个 claim 在 realm 配置与平台侧**都还不存在**（后端未读、前端拿不到）。
 * 在拿不到权限之前，导航只渲染**已实现**的视图——
 * 这是"不渲染无权项"的一个保守子集（没有权限信息的项一律不显示），
 * 而不是"显示全部再按权限置灰"。
 *
 * 批次 A ~ E 落地后，视图清单里的 **18 个视图已全部实现**，
 * 于是"已实现"这个集合等于全部视图：侧栏的 **14 个入口全部可见**，
 * 其余 **4 个**（V-03 / V-05b / V-06 / V-09b）是详情页，
 * 从各自的列表页**钻取**进入，不单独占导航位。
 * 这意味着"渲染全部 + 服务端裁决"，**不是**"渲染全部 + 按权限置灰"——
 * 真正的按权限过滤仍要等后端把角色 claim 放进 JWT。
 */
import { useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import { LOCALES, type Locale } from "../i18n";
import { useI18n } from "../i18n/I18nContext";

export interface ShellProps {
  children: ReactNode;
  /** 当前项目 ID（用于导航链接）。 */
  projectId: string;
}

/**
 * 侧导航项。
 *
 * 每项 = 一个**已实现**的视图。权限过滤要等 JWT 里的角色 claim 可用后再加
 * （见文件头说明）；在那之前这里只列已实现的视图。
 *
 * `path` 是**相对**项目作用域的片段，最终路径是 `/projects/{projectId}/{path}`。
 *
 * `exclude` 用于"前缀撞车"：`agents` 是 `agents/register` 的**父路径**，
 * 若不排除，在注册向导页上"智能体"与"注册智能体"会同时高亮，
 * 页面会出现**两个** `aria-current="page"`——辅助技术读出来是"你在两个地方"。
 */
const NAV_ITEMS: readonly {
  readonly path: string;
  readonly labelKey: string;
  readonly exclude?: string;
}[] = [
  { path: "overview", labelKey: "nav.overview" },
  { path: "agents", labelKey: "nav.agents", exclude: "agents/register" },
  { path: "agents/register", labelKey: "nav.register" },
  { path: "calls", labelKey: "nav.calls" },
  { path: "topology", labelKey: "nav.topology" },
  { path: "orchestrations", labelKey: "nav.orchestrations" },
  { path: "alerts", labelKey: "nav.alerts" },
  { path: "alert-rules", labelKey: "nav.alert.rules" },
  { path: "audit-events", labelKey: "nav.audit" },
  { path: "events", labelKey: "nav.events" },
  { path: "settings", labelKey: "nav.project.settings" },
  { path: "environments", labelKey: "nav.environments" },
  { path: "members", labelKey: "nav.members" },
  { path: "bootstrap-credentials", labelKey: "nav.bootstrap" },
];

export function Shell({ children, projectId }: ShellProps): JSX.Element {
  const { t, locale, setLocale } = useI18n();
  const { subject, logout } = useAuth();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);

  return (
    <div className="vs-shell">
      <header className="vs-topbar">
        <button
          type="button"
          className="vs-button vs-button--ghost vs-topbar__menu"
          aria-expanded={navOpen}
          onClick={() => {
            setNavOpen(!navOpen);
          }}
        >
          ☰
        </button>
        <span className="vs-topbar__brand">AgentVisor</span>
        <div className="vs-topbar__spacer" />
        <label className="vs-topbar__locale">
          <span className="visually-hidden">{t("common.locale")}</span>
          <select
            className="vs-select"
            value={locale}
            onChange={(event) => {
              setLocale(event.target.value as Locale);
            }}
          >
            {LOCALES.map((option) => (
              <option value={option} key={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        {subject !== null ? (
          <span className="vs-topbar__user" title={subject}>
            {t("auth.signed.in.as")}: {subject}
          </span>
        ) : null}
        <button type="button" className="vs-button vs-button--ghost" onClick={logout}>
          {t("auth.logout")}
        </button>
      </header>

      <div className="vs-shell__body">
        <nav
          className={`vs-sidenav ${navOpen ? "vs-sidenav--open" : ""}`}
          aria-label={t("nav.main")}
        >
          {NAV_ITEMS.map((item) => {
            const href = `/projects/${projectId}/${item.path}`;
            // 被 `exclude` 排除的路径（父路径撞车）不算命中。
            const excluded =
              item.exclude !== undefined &&
              location.pathname === `/projects/${projectId}/${item.exclude}`;
            const active =
              !excluded && (location.pathname === href || location.pathname.startsWith(`${href}/`));
            return (
              <Link
                className={`vs-sidenav__item${active ? " active" : ""}`}
                to={href}
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  setNavOpen(false);
                }}
                key={item.path}
              >
                {t(item.labelKey)}
              </Link>
            );
          })}
        </nav>
        <main className="vs-content">{children}</main>
      </div>
    </div>
  );
}
