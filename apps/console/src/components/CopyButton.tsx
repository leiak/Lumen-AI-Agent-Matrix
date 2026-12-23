/**
 * 复制按钮。
 *
 * 规则（**VS-25**）：可访问名称必须说清"复制的是哪个东西"——
 * 页面上常同时出现标题旁的复制按钮与表格里每一行的复制按钮，
 * 都叫"复制"的话，屏幕阅读器用户分不清复制的是哪一个。
 * 所以文案由调用方传入（已本地化），组件里**不**硬编码。
 */
import { useState } from "react";

export interface CopyButtonProps {
  /** 被复制的值。 */
  readonly value: string;
  /** 可访问名称（未复制时）。 */
  readonly label: string;
  /** 可访问名称（已复制时）。 */
  readonly copiedLabel: string;
}

export function CopyButton({ value, label, copiedLabel }: CopyButtonProps): JSX.Element {
  const [copied, setCopied] = useState(false);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
      }, 1500);
    } catch {
      // 剪贴板不可用（权限 / 非安全上下文）：静默失败，不打断用户。
    }
  };

  return (
    <button
      type="button"
      className="vs-id__copy"
      aria-label={copied ? copiedLabel : label}
      title={copied ? copiedLabel : label}
      onClick={() => {
        void copy();
      }}
    >
      {copied ? "✓" : "⧉"}
    </button>
  );
}
