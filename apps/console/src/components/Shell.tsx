/**
 * 控制台外壳：TopBar + SideNav。
 *
 * 规则：
 * - **VS-16**：侧导航项按权限过滤，无权限的项**不渲染**（而不是置灰——
 *   置灰会泄露"存在这个功能"）。
 *
 * ## 当前为什么只有一项导航
 *
 * 权限过滤需要知道当前用户的角色，而角色来自 JWT 的 `roles` / `projects` claim。
 * 这两个 claim 在 realm 配置与平台侧**都还不存在**（后端未读、前端拿不到）。
 * 在拿不到权限之前，导航只渲染**已实现**的视图——
 * 这是"不渲染无权项"的一个保守子集（没有权限信息的项一律不显示），
 * 而不是"显示全部再按权限置灰"。
 */
import { useState, type ReactNode } from "react";
import { NavLink } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import { LOCALES, type Locale } from "../i18n";
import { useI18n } from "../i18n/I18nContext";

export interface ShellProps {
  children: ReactNode;
  /** 当前项目 ID（用于导航链接）。 */
  projectId: string;
}

export function Shell({ children, projectId }: ShellProps): JSX.Element {
  const { t, locale, setLocale } = useI18n();
  const { subject, logout } = useAuth();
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
          <NavLink
            className="vs-sidenav__item"
            to={`/projects/${projectId}/agents`}
            onClick={() => {
              setNavOpen(false);
            }}
          >
            {t("nav.agents")}
          </NavLink>
          <NavLink
            className="vs-sidenav__item"
            to={`/projects/${projectId}/calls`}
            onClick={() => {
              setNavOpen(false);
            }}
          >
            {t("nav.calls")}
          </NavLink>
        </nav>
        <main className="vs-content">{children}</main>
      </div>
    </div>
  );
}
