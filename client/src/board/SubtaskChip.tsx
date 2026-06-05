// <SubtaskChip> — a small chip representing one Subtask on a Task_Card.
//
// Renders the Subtask title plus a visual indicator that distinguishes all
// five Subtask_Status values (Req 14.3): not done, doing, waiting for input,
// done, disabled. The indicator combines a colored dot, chip styling and an
// accessible label so the status is conveyed without relying on color alone.

import type { Subtask, SubtaskStatus } from '@kanban/domain';

/** Human-readable Vietnamese label for each Subtask_Status. */
const STATUS_LABEL: Record<SubtaskStatus, string> = {
  'not done': 'Chưa làm',
  doing: 'Đang làm',
  'waiting for input': 'Chờ nhập liệu',
  done: 'Đã xong',
  disabled: 'Vô hiệu hóa',
};

/**
 * Distinguishing visual treatment per status (Req 14.3). Colors are expressed
 * against the dark sticky-note text color; each status also gets a distinct dot
 * glyph so it is differentiable beyond hue.
 */
const STATUS_STYLE: Record<SubtaskStatus, { chip: string; dot: string }> = {
  'not done': { chip: 'bg-black/10 text-black/70', dot: 'bg-black/30' },
  doing: { chip: 'bg-blue-900/20 text-blue-950', dot: 'bg-blue-700' },
  'waiting for input': { chip: 'bg-amber-900/20 text-amber-950', dot: 'bg-amber-600' },
  done: { chip: 'bg-green-900/20 text-green-950 line-through', dot: 'bg-green-700' },
  disabled: { chip: 'bg-black/5 text-black/35 line-through', dot: 'bg-black/20' },
};

export interface SubtaskChipProps {
  subtask: Subtask;
}

export function SubtaskChip({ subtask }: SubtaskChipProps): JSX.Element {
  const style = STATUS_STYLE[subtask.status];
  const statusLabel = STATUS_LABEL[subtask.status];
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${style.chip}`}
      data-testid="subtask-chip"
      data-status={subtask.status}
      title={`${subtask.title} — ${statusLabel}`}
    >
      <span className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${style.dot}`} aria-hidden="true" />
      <span className="truncate">{subtask.title}</span>
      <span className="sr-only">{statusLabel}</span>
    </span>
  );
}
