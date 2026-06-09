import { useI18n } from '../i18n/index.js';
import type { SyncStatus } from './useSyncChannel.js';

export interface SyncIndicatorProps {
  status: SyncStatus;
}

export function SyncIndicator({ status }: SyncIndicatorProps): JSX.Element {
  const { t } = useI18n();
  const connected = status === 'connected';
  return (
    <span
      className={[
        'flex items-center gap-1 rounded-full px-2 py-1 text-body-sm',
        connected
          ? 'bg-secondary-container text-secondary-fixed-dim'
          : 'bg-error-container text-on-error-container',
      ].join(' ')}
      data-testid="sync-indicator"
      title={t('sync.statusTitle')}
      role="status"
      aria-label={connected ? t('sync.syncedAria') : t('sync.disconnectedAria')}
    >
      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
        {connected ? 'sync' : 'sync_problem'}
      </span>
      <span className="hidden lg:inline">
        {connected ? t('sync.synced') : t('sync.disconnected')}
      </span>
    </span>
  );
}
