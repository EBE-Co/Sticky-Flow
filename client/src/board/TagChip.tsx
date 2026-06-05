// <TagChip> — a small chip representing one Tag on a Task_Card (Req 23.11).
//
// The board shows every Tag currently attached to a Task on its card; this
// renders one such Tag. A leading "#" makes the chip read clearly as a label.

import type { Tag } from '@kanban/domain';

export interface TagChipProps {
  tag: Tag;
}

export function TagChip({ tag }: TagChipProps): JSX.Element {
  return (
    <span
      className="inline-flex items-center rounded bg-black/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-black/70"
      data-testid="tag-chip"
    >
      #{tag.name}
    </span>
  );
}
