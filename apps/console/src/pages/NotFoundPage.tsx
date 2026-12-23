/**
 * 404 页。
 *
 * 契约里没有"资源不存在"的独立路由页，但路由表必须**闭合**——
 * 未知路径不能白屏（VS-18 的精神：任何落空都要有话说）。
 */
import { Link } from "react-router-dom";

import { DEFAULT_PROJECT_ID } from "../config/env";
import { useI18n } from "../i18n/I18nContext";

export function NotFoundPage(): JSX.Element {
  const { t } = useI18n();
  return (
    <main className="vs-login">
      <h1 className="vs-login__title">404</h1>
      <p className="vs-muted">{t("error.not.found")}</p>
      <Link
        className="vs-button vs-button--secondary"
        to={`/projects/${DEFAULT_PROJECT_ID}/agents`}
      >
        {t("nav.agents")}
      </Link>
    </main>
  );
}
