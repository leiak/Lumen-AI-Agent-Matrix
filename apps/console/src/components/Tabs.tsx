/**
 * 标签页。
 *
 * 键盘可达（a11y §9）：`role="tablist"` + `role="tab"` + `aria-selected`，
 * 只渲染**当前激活**的标签内容——详情页的 6 个 Tab 共享同一份 `AgentDetail`
 * （console-views §5），切换不重新请求主端点。
 */
import type { ReactNode } from "react";

export interface TabItem {
  /** 稳定的标识（用于 React key 与 aria-controls）。 */
  readonly id: string;
  /** 标签文案（由 i18n 提供，组件里不写死中文）。 */
  readonly label: string;
}

export interface TabsProps {
  items: readonly TabItem[];
  activeId: string;
  readonly onChange: (id: string) => void;
  /** 面板内容。 */
  children: ReactNode;
}

export function Tabs({ items, activeId, onChange, children }: TabsProps): JSX.Element {
  return (
    <div className="vs-tabs">
      <div className="vs-tabs__list" role="tablist">
        {items.map((item) => (
          <button
            type="button"
            role="tab"
            key={item.id}
            id={`tab-${item.id}`}
            aria-selected={item.id === activeId}
            aria-controls={`panel-${item.id}`}
            className={`vs-tabs__tab ${item.id === activeId ? "vs-tabs__tab--active" : ""}`}
            onClick={() => {
              onChange(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`panel-${activeId}`}
        aria-labelledby={`tab-${activeId}`}
        className="vs-tabs__panel"
      >
        {children}
      </div>
    </div>
  );
}
