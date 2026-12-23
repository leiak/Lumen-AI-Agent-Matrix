/**
 * 通用模态框。
 *
 * 用途：写操作的表单（调整权重、编辑元信息、确认删除）。
 *
 * 为什么自己写而不引组件库：控制台的视觉规范（PLAT-VISUAL-001）要求
 * "数据墨水比最大化、禁用装饰性元素"（VS-02），第三方组件库的默认外观
 * 都要覆盖一遍——那不如自己写一个只有 40 行的、没有装饰的对话框。
 */
import { type ReactNode, useEffect, useRef } from "react";

import { useI18n } from "../i18n/I18nContext";

export interface ModalProps {
  title: string;
  children: ReactNode;
  /** 底部按钮区。 */
  footer?: ReactNode;
  readonly onClose: () => void;
}

export function Modal({ title, children, footer, onClose }: ModalProps): JSX.Element {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  // Esc 关闭；打开时把焦点移进对话框（键盘可达性）。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    const focusable = dialogRef.current?.querySelector<HTMLElement>(
      "input, select, textarea, button",
    );
    focusable?.focus();
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div className="vs-modal" role="presentation" onClick={onClose}>
      <div
        className="vs-modal__dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={dialogRef}
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <div className="vs-modal__header">
          <h2 className="vs-modal__title">{title}</h2>
          <button
            type="button"
            className="vs-button vs-button--ghost"
            aria-label={t("common.close")}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <div className="vs-modal__body">{children}</div>
        {footer !== undefined ? <div className="vs-modal__footer">{footer}</div> : null}
      </div>
    </div>
  );
}
