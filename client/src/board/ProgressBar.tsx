// <ProgressBar> — visual percent indicator for a Task (Req 15.4).
//
// Renders the integer Progress computed by `computeProgress` (@kanban/domain)
// as both a labelled percentage and a filled bar. The component does NOT
// compute progress itself — it receives the already-computed value so the
// pure domain logic stays the single source of truth.

/**
 * Surface the bar is rendered against. `default` keeps the dark-on-light tokens
 * tuned for the light sticky-note Task_Card. `on-surface` switches to
 * light-on-dark tokens so the bar and its percent label stay legible on the
 * detail panel's dark `bg-surface` background (Defect 3).
 */
export type ProgressBarTone = 'default' | 'on-surface';

export interface ProgressBarProps {
  /** Integer percent in [0,100] (from `computeProgress`). */
  value: number;
  /** Color treatment for the surface the bar sits on (defaults to the card). */
  tone?: ProgressBarTone;
}

/** Track / fill / label tokens per tone. */
const TONE_STYLE: Record<ProgressBarTone, { track: string; fill: string; label: string }> = {
  default: { track: 'bg-black/15', fill: 'bg-black/55', label: 'text-black/70' },
  'on-surface': {
    track: 'bg-on-surface/20',
    fill: 'bg-primary',
    label: 'text-on-surface-variant',
  },
};

/** Clamp a possibly out-of-range value into [0,100] for safe rendering. */
function clampPercent(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function ProgressBar({ value, tone = 'default' }: ProgressBarProps): JSX.Element {
  const percent = clampPercent(value);
  const style = TONE_STYLE[tone];
  return (
    <div className="flex items-center gap-2" data-testid="progress-bar">
      <div
        className={`h-1.5 flex-1 overflow-hidden rounded-full ${style.track}`}
        role="progressbar"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Tiến độ"
      >
        <div className={`h-full rounded-full ${style.fill}`} style={{ width: `${percent}%` }} />
      </div>
      <span className={`text-[11px] font-bold tabular-nums ${style.label}`}>{percent}%</span>
    </div>
  );
}
