// <TopNav> — top bar (ported from `template.html`).
//
// Hosts the board title and the board-wide controls: a title filter input, a
// Creator filter dropdown, a View_Mode toggle (Humanize ↔ Dev/Agent) and a
// Sync_Channel indicator placeholder. The filter/view-mode wiring is completed
// in task 16.4 and the live sync indicator in task 16.5; here the controls
// render and surface their changes through optional callbacks so those tasks
// can plug in without restructuring.

import type { Creator, ViewMode } from '@kanban/domain';
import type { SyncStatus } from './useSyncChannel.js';
import { SyncIndicator } from './SyncIndicator.js';
import { useI18n } from '../i18n/index.js';

/** A Creator option for the filter dropdown (id + display name). */
export type CreatorOption = Pick<Creator, 'id' | 'displayName'>;

export interface TopNavProps {
  /** Current title filter text. */
  titleQuery?: string;
  onTitleQueryChange?: (value: string) => void;
  /** Creator options for the dropdown. */
  creators?: CreatorOption[];
  /** Selected Creator id, or null for "all". */
  creatorId?: string | null;
  onCreatorChange?: (creatorId: string | null) => void;
  /** Current view mode (default "Humanize"). */
  viewMode?: ViewMode;
  onViewModeChange?: (mode: ViewMode) => void;
  /** Signed-in user's display name (shown in the bar). */
  userName?: string;
  /** Live Sync_Channel connection state (Req 8.7, 8.8). */
  syncStatus?: SyncStatus;
  /** Sign out of the session (Req 12.7). */
  onLogout?: () => void;
}

const VIEW_MODES: readonly ViewMode[] = ['Humanize', 'Dev/Agent'];

export function TopNav({
  titleQuery = '',
  onTitleQueryChange,
  creators = [],
  creatorId = null,
  onCreatorChange,
  viewMode = 'Humanize',
  onViewModeChange,
  syncStatus = 'disconnected',
  userName,
  onLogout,
}: TopNavProps): JSX.Element {
  const { t } = useI18n();

  return (
    <header
      className="z-10 flex h-16 w-full items-center justify-between gap-4 bg-surface px-gutter shadow-sm"
      data-testid="top-nav"
    >
      <div className="flex items-center gap-8">
        <h1 className="marker-font text-headline-md text-primary">StickyFlow</h1>
      </div>

      <div className="flex items-center gap-3">
        {/* Title filter (Req 20 — wiring in task 16.4). */}
        <div className="relative hidden sm:block">
          <span
            className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-sm text-on-surface-variant"
            aria-hidden="true"
          >
            search
          </span>
          <input
            type="text"
            value={titleQuery}
            onChange={(e) => onTitleQueryChange?.(e.target.value)}
            placeholder={t('common.filter.byTitle')}
            aria-label={t('common.filter.byTitleLabel')}
            className="w-56 rounded-full border-none bg-surface-container-high py-1.5 pl-10 pr-4 text-body-sm text-on-surface outline-none focus:ring-1 focus:ring-primary"
          />
        </div>

        {/* Creator filter (Req 20.3 — wiring in task 16.4). */}
        <select
          aria-label={t('common.filter.byCreator')}
          value={creatorId ?? ''}
          onChange={(e) => onCreatorChange?.(e.target.value === '' ? null : e.target.value)}
          className="rounded-full bg-surface-container-high px-3 py-1.5 text-body-sm text-on-surface outline-none focus:ring-1 focus:ring-primary"
        >
          <option value="">{t('common.filter.allCreators')}</option>
          {creators.map((creator) => (
            <option key={creator.id} value={creator.id}>
              {creator.displayName}
            </option>
          ))}
        </select>

        {/* View_Mode toggle (Req 18.1 — wiring in task 16.4). */}
        <div
          className="flex items-center rounded-full bg-surface-container-high p-0.5"
          role="group"
          aria-label={t('common.viewMode')}
          data-testid="view-mode-toggle"
        >
          {VIEW_MODES.map((mode) => {
            const active = mode === viewMode;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={active}
                onClick={() => onViewModeChange?.(mode)}
                className={[
                  'rounded-full px-3 py-1 text-body-sm transition-colors',
                  active
                    ? 'bg-secondary-container text-secondary-fixed-dim'
                    : 'text-on-surface-variant hover:text-on-surface',
                ].join(' ')}
              >
                {mode}
              </button>
            );
          })}
        </div>

        <SyncIndicator status={syncStatus} />

        {userName !== undefined && (
          <span className="hidden text-body-sm text-on-surface-variant lg:inline">{userName}</span>
        )}
        {onLogout !== undefined && (
          <button
            type="button"
            onClick={onLogout}
            className="rounded-lg border border-outline-variant px-3 py-1 text-body-sm text-on-surface transition-colors hover:bg-surface-container-high"
          >
            {t('auth.logout')}
          </button>
        )}
      </div>
    </header>
  );
}
