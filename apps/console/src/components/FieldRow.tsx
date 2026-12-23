/**
 * 字段行：标签 + 值。
 *
 * 详情页的"标签-值"对**只有一种画法**（console-views §2.5），
 * 所以抽成一个组件，避免各 Tab 各写一遍。
 *
 * 缺失值统一渲染 `—`（em dash）——**0 原样显示**（CV-06）。
 */
import type { ReactNode } from "react";

export interface FieldRowProps {
  label: string;
  children: ReactNode;
}

export function FieldRow({ label, children }: FieldRowProps): JSX.Element {
  return (
    <div className="vs-field-row">
      <span className="vs-field-row__label">{label}</span>
      <span className="vs-field-row__value">{children}</span>
    </div>
  );
}

/** 缺失值占位（CV-06：与 0 视觉可区分）。 */
export function MissingValue(): JSX.Element {
  return <span className="vs-muted">—</span>;
}
