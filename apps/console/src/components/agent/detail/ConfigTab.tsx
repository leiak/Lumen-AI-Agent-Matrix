/**
 * Tab-4 配置。
 *
 * 真源：`docs/platform/console-views.md` §5.4（配置 Tab 的字段与端点）。
 *
 * ## 为什么这一页目前是"未实现"而不是"空态"
 *
 * 配置端点 `GET /v1/agents/{agent_id}/config` 已在契约里冻结
 * （`docs/contracts/openapi.yaml`），但**平台侧还没有实现**（U-2）。
 *
 * 如果这里渲染成"暂无配置"，用户会以为这个智能体确实没有配置——
 * 那是**撒谎**（VS-18 禁止的正是这种分不清"没有"与"没做"的空态）。
 * 所以这里明确写"端点尚未实现"，并说明后端落地后此处可直接读取。
 *
 * 契约一旦落地，本组件只需要把端点接上：读 `data.scope` / `data.scope_id` /
 * `data.items` / `data.version` / `data.updated_at`，
 * 并在写入时回带 `ETag`（CV-13）。
 *
 * **CV-14**：`data.items` 里的值可能是 `secret://` 引用，
 * 前端**永远不解析**，只显示引用串本身。
 */
import { useI18n } from "../../../i18n/I18nContext";

export function ConfigTab(): JSX.Element {
  const { t } = useI18n();

  return (
    <section className="vs-card" aria-label={t("agent.detail.tab.config")}>
      <h2 className="vs-card__title">{t("agent.detail.tab.config")}</h2>
      <p className="vs-card__description">{t("agent.config.unavailable")}</p>
      <p className="vs-muted">{t("agent.config.unavailable.hint")}</p>
      <p className="vs-muted">{t("agent.config.secret.ref.rule")}</p>
    </section>
  );
}
