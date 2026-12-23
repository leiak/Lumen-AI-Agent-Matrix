/**
 * 标识符单元格：等宽截断 + hover 全值 + 复制。
 *
 * 规则（console-views §2.5）：ID 显示前 8 字符 + `…` + 后 4 字符，
 * hover 显示全值，可复制；**不允许只显示前缀**。
 */
import { useState } from "react";

import { formatId } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

export interface IdCellProps {
  value: string | undefined;
  /** 复制到剪贴板的内容，缺省用原值。 */
  copyValue?: string;
}

export function IdCell({ value, copyValue }: IdCellProps): JSX.Element {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  if (value === undefined || value === "") {
    return <span className="vs-muted">—</span>;
  }

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(copyValue ?? value);
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
      }, 1500);
    } catch {
      // 剪贴板不可用（权限/非安全上下文）：静默失败，不打断用户。
    }
  };

  return (
    <span className="vs-id">
      <code className="vs-id__text" title={value}>
        {formatId(value)}
      </code>
      <button
        type="button"
        className="vs-id__copy"
        aria-label={copied ? t("common.copied") : t("common.copy")}
        title={copied ? t("common.copied") : t("common.copy")}
        onClick={() => {
          void copy();
        }}
      >
        {copied ? "✓" : "⧉"}
      </button>
    </span>
  );
}
