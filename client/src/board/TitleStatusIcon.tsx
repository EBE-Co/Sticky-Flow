// <TitleStatusIcon> — status glyph at the top-left of a Task title (Req 16).
//
// Renders the icon derived by `deriveTitleIcon` (@kanban/domain):
//   • 'waiting' — task is waiting for input (Req 16.1)
//   • 'doing'   — a spinner showing work in progress (Req 16.2)
//   • 'done'    — completion indicator (Req 16.5)
//   • 'none'    — nothing is rendered (Req 16.3)
// The component does NOT derive the icon itself; it receives the resolved
// `TitleIcon` so the pure domain logic remains the single source of truth.

import type { TitleIcon } from '@kanban/domain';

export interface TitleStatusIconProps {
  /** Resolved status icon (from `deriveTitleIcon`). */
  icon: TitleIcon;
}

/** Material Symbols glyph + accessible label for each visible icon. */
const ICON_META: Record<Exclude<TitleIcon, 'none'>, { glyph: string; label: string; spin: boolean }> =
  {
    waiting: { glyph: 'pending', label: 'Chờ nhập liệu', spin: false },
    doing: { glyph: 'progress_activity', label: 'Đang xử lý', spin: true },
    done: { glyph: 'check_circle', label: 'Hoàn thành', spin: false },
  };

export function TitleStatusIcon({ icon }: TitleStatusIconProps): JSX.Element | null {
  if (icon === 'none') {
    return null;
  }
  const meta = ICON_META[icon];
  return (
    <span
      className={`material-symbols-outlined text-[18px] leading-none text-black/70${
        meta.spin ? ' animate-spin' : ''
      }`}
      role="img"
      aria-label={meta.label}
      title={meta.label}
      data-testid={`title-icon-${icon}`}
    >
      {meta.glyph}
    </span>
  );
}
