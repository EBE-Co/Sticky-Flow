// <AuditLogUI> — Admin-only audit log panel.
//
// Renders a filterable table of audit events with redacted metadata only.
// Filters: time range, actor, origin, project, action type, and target entity.
// Shows a legacy global token warning when legacy mode is enabled-with-warning.
//
// Requirements: 8.5, 8.6, 12.3

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  AdminAuditEvent,
  AuditLogFilters,
  ApiClient,
  LegacyTokenStatus,
  PaginatedResponse,
} from '../api/client.js';
import { formatDateTime } from './dateFormat.js';
import { useI18n } from '../i18n/index.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PAGE_SIZE = 20;

const ORIGIN_OPTIONS = ['UI', 'API', 'MCP'] as const;
const ACTION_OPTIONS = [
  'create',
  'update',
  'delete',
  'disable',
  'enable',
  'revoke',
  'rotate',
  'login',
  'logout',
  'reset-password',
  'convert',
] as const;
const TARGET_TYPE_OPTIONS = ['user', 'role', 'project', 'mcp_token', 'task', 'system'] as const;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AuditLogUIProps {
  client: ApiClient;
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function ResultBadge({ result }: { result: AdminAuditEvent['result'] }): JSX.Element {
  const { t } = useI18n();
  if (result === 'success') {
    return (
      <span className="inline-flex items-center rounded-full bg-secondary-container px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-on-secondary-container">
        {t('admin.audit.success')}
      </span>
    );
  }
  if (result === 'failure') {
    return (
      <span className="inline-flex items-center rounded-full bg-error-container px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-on-error-container">
        {t('admin.audit.failure')}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-surface-container-highest px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">
      {t('admin.audit.rejected')}
    </span>
  );
}

function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (p: number) => void;
}): JSX.Element | null {
  const { t } = useI18n();
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) return null;
  return (
    <nav aria-label={t('admin.audit.pagination')} className="mt-4 flex items-center justify-center gap-3">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
        className="rounded-lg border border-outline px-3 py-1 text-body-sm disabled:opacity-40"
        aria-label={t('admin.pagination.previous')}
      >
        {t('admin.pagination.prev')}
      </button>
      <span className="text-body-sm text-on-surface-variant">
        {t('admin.pagination.page', { current: String(page), total: String(totalPages) })}
      </span>
      <button
        type="button"
        disabled={page >= totalPages}
        onClick={() => onPageChange(page + 1)}
        className="rounded-lg border border-outline px-3 py-1 text-body-sm disabled:opacity-40"
        aria-label={t('admin.pagination.nextPage')}
      >
        {t('admin.pagination.next')}
      </button>
    </nav>
  );
}

function LegacyTokenWarning(): JSX.Element {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="mb-4 flex items-start gap-3 rounded-2xl border border-error bg-error-container p-4"
      data-testid="legacy-token-warning"
    >
      <span className="material-symbols-outlined text-xl text-on-error-container" aria-hidden="true">
        warning
      </span>
      <div>
        <p className="text-body-sm font-semibold text-on-error-container">
          {t('admin.legacyTokenWarningTitle')}
        </p>
        <p className="mt-1 text-body-sm text-on-error-container">
          {t('admin.legacyTokenWarningBody')}
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Filter form
// ---------------------------------------------------------------------------

interface FilterState {
  startTime: string;
  endTime: string;
  actorId: string;
  origin: string;
  projectId: string;
  action: string;
  targetType: string;
  targetId: string;
}

const EMPTY_FILTERS: FilterState = {
  startTime: '',
  endTime: '',
  actorId: '',
  origin: '',
  projectId: '',
  action: '',
  targetType: '',
  targetId: '',
};

function FilterPanel({
  filters,
  onChange,
  onApply,
  onReset,
}: {
  filters: FilterState;
  onChange: (filters: FilterState) => void;
  onApply: () => void;
  onReset: () => void;
}): JSX.Element {
  const { t } = useI18n();
  const update = (key: keyof FilterState, value: string): void => {
    onChange({ ...filters, [key]: value });
  };

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault();
    onApply();
  };

  return (
    <form
      className="mb-4 grid gap-3 rounded-2xl border border-outline-variant bg-surface-container-low p-4 sm:grid-cols-2 lg:grid-cols-4"
      onSubmit={handleSubmit}
      aria-label={t('admin.audit.filtersLabel')}
      data-testid="audit-filters"
    >
      <label className="block text-body-sm">
        {t('admin.audit.startTime')}
        <input
          type="datetime-local"
          value={filters.startTime}
          onChange={(e) => update('startTime', e.target.value)}
          className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 text-body-sm"
          data-testid="filter-start-time"
        />
      </label>

      <label className="block text-body-sm">
        {t('admin.audit.endTime')}
        <input
          type="datetime-local"
          value={filters.endTime}
          onChange={(e) => update('endTime', e.target.value)}
          className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 text-body-sm"
          data-testid="filter-end-time"
        />
      </label>

      <label className="block text-body-sm">
        {t('admin.audit.actorId')}
        <input
          type="text"
          placeholder={t('admin.audit.actorIdPlaceholder')}
          value={filters.actorId}
          onChange={(e) => update('actorId', e.target.value)}
          className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 text-body-sm"
          data-testid="filter-actor"
        />
      </label>

      <label className="block text-body-sm">
        {t('admin.audit.origin')}
        <select
          value={filters.origin}
          onChange={(e) => update('origin', e.target.value)}
          className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 text-body-sm"
          data-testid="filter-origin"
        >
          <option value="">{t('admin.audit.all')}</option>
          {ORIGIN_OPTIONS.map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
      </label>

      <label className="block text-body-sm">
        {t('admin.audit.projectId')}
        <input
          type="text"
          placeholder={t('admin.audit.projectIdPlaceholder')}
          value={filters.projectId}
          onChange={(e) => update('projectId', e.target.value)}
          className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 text-body-sm"
          data-testid="filter-project"
        />
      </label>

      <label className="block text-body-sm">
        {t('admin.audit.actionType')}
        <select
          value={filters.action}
          onChange={(e) => update('action', e.target.value)}
          className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 text-body-sm"
          data-testid="filter-action"
        >
          <option value="">{t('admin.audit.all')}</option>
          {ACTION_OPTIONS.map((a) => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
      </label>

      <label className="block text-body-sm">
        {t('admin.audit.targetType')}
        <select
          value={filters.targetType}
          onChange={(e) => update('targetType', e.target.value)}
          className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 text-body-sm"
          data-testid="filter-target-type"
        >
          <option value="">{t('admin.audit.all')}</option>
          {TARGET_TYPE_OPTIONS.map((tt) => (
            <option key={tt} value={tt}>{tt}</option>
          ))}
        </select>
      </label>

      <label className="block text-body-sm">
        {t('admin.audit.targetId')}
        <input
          type="text"
          placeholder={t('admin.audit.targetIdPlaceholder')}
          value={filters.targetId}
          onChange={(e) => update('targetId', e.target.value)}
          className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 text-body-sm"
          data-testid="filter-target-id"
        />
      </label>

      <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4">
        <button
          type="submit"
          className="rounded-xl bg-primary px-4 py-2 text-body-sm font-semibold text-on-primary"
          data-testid="filter-apply"
        >
          {t('admin.applyFilters')}
        </button>
        <button
          type="button"
          onClick={onReset}
          className="rounded-xl border border-outline px-4 py-2 text-body-sm"
          data-testid="filter-reset"
        >
          {t('admin.resetFilters')}
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function AuditLogUI({ client }: AuditLogUIProps): JSX.Element {
  const { t } = useI18n();
  const [events, setEvents] = useState<AdminAuditEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [legacyStatus, setLegacyStatus] = useState<LegacyTokenStatus | null>(null);

  const buildApiFilters = useCallback(
    (targetPage: number): AuditLogFilters => {
      const apiFilters: AuditLogFilters = { page: targetPage, pageSize: PAGE_SIZE };
      if (filters.startTime) apiFilters.startTime = new Date(filters.startTime).toISOString();
      if (filters.endTime) apiFilters.endTime = new Date(filters.endTime).toISOString();
      if (filters.actorId.trim()) apiFilters.actorId = filters.actorId.trim();
      if (filters.origin) apiFilters.origin = filters.origin;
      if (filters.projectId.trim()) apiFilters.projectId = filters.projectId.trim();
      if (filters.action) apiFilters.action = filters.action;
      if (filters.targetType) apiFilters.targetType = filters.targetType;
      if (filters.targetId.trim()) apiFilters.targetId = filters.targetId.trim();
      return apiFilters;
    },
    [filters],
  );

  const fetchAuditLog = useCallback(
    async (targetPage: number) => {
      if (client.adminGetAuditLog === undefined) {
        setError(t('admin.auditLogNotAvailable'));
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const result: PaginatedResponse<AdminAuditEvent> = await client.adminGetAuditLog(
          buildApiFilters(targetPage),
        );
        setEvents(result.items);
        setTotal(result.total);
        setPage(result.page);
      } catch {
        setError(t('admin.failedLoadAuditLog'));
      } finally {
        setLoading(false);
      }
    },
    [client, buildApiFilters, t],
  );

  const fetchLegacyStatus = useCallback(async () => {
    if (client.adminGetLegacyTokenStatus === undefined) return;
    try {
      const status = await client.adminGetLegacyTokenStatus();
      setLegacyStatus(status);
    } catch {
      /* non-critical — just don't show the warning */
    }
  }, [client]);

  useEffect(() => {
    void fetchAuditLog(1);
    void fetchLegacyStatus();
  }, [fetchAuditLog, fetchLegacyStatus]);

  const handleApplyFilters = (): void => {
    void fetchAuditLog(1);
  };

  const handleResetFilters = (): void => {
    setFilters(EMPTY_FILTERS);
    // Fetch with empty filters on next tick after state update
    setTimeout(() => void fetchAuditLog(1), 0);
  };

  const handlePageChange = (p: number): void => {
    void fetchAuditLog(p);
  };

  const showLegacyWarning = legacyStatus?.mode === 'enabled-with-warning';

  return (
    <div data-testid="audit-log-ui">
      {/* Legacy global token warning (Req 12.3) */}
      {showLegacyWarning && <LegacyTokenWarning />}

      {/* Filter controls (Req 8.6) */}
      <FilterPanel
        filters={filters}
        onChange={setFilters}
        onApply={handleApplyFilters}
        onReset={handleResetFilters}
      />

      {error !== null && (
        <p role="alert" className="mb-4 text-body-sm text-error">{error}</p>
      )}

      {loading && events.length === 0 ? (
        <p className="text-body-md text-on-surface-variant" role="status">{t('admin.loadingAuditLog')}</p>
      ) : (
        <>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-body-sm text-on-surface-variant">
              {t('admin.eventsTotal', { count: String(total) })}
            </p>
          </div>

          {/* Audit event table (Req 8.5 — redacted metadata only) */}
          <div className="overflow-x-auto rounded-2xl border border-outline-variant">
            <table className="w-full text-left text-body-sm" aria-label={t('admin.audit.eventsTable')}>
              <thead className="bg-surface-container-high text-on-surface-variant">
                <tr>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.time')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.actor')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.origin')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.action')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.target')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.project')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.result')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.metadata')}</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr
                    key={event.id}
                    className="border-t border-outline-variant transition-colors hover:bg-surface-container-low"
                    data-testid={`audit-row-${event.id}`}
                  >
                    <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(event.createdAt)}</td>
                    <td className="px-3 py-2">
                      <span title={event.actorId}>
                        {event.actorDisplayName}
                      </span>
                      <span className="ml-1 text-[10px] text-on-surface-variant">
                        ({event.actorType})
                      </span>
                    </td>
                    <td className="px-3 py-2">{event.origin}</td>
                    <td className="px-3 py-2">{event.action}</td>
                    <td className="px-3 py-2">
                      <span className="text-[11px] text-on-surface-variant">{event.targetType}:</span>{' '}
                      <span className="font-mono text-[11px]" title={event.targetId}>
                        {event.targetId.length > 12
                          ? `${event.targetId.slice(0, 12)}…`
                          : event.targetId}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      {event.projectId !== null ? (
                        <span className="font-mono text-[11px]" title={event.projectId}>
                          {event.projectId.length > 12
                            ? `${event.projectId.slice(0, 12)}…`
                            : event.projectId}
                        </span>
                      ) : (
                        <span className="text-on-surface-variant">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <ResultBadge result={event.result} />
                    </td>
                    <td className="px-3 py-2">
                      <RedactedMetadata metadata={event.metadata} />
                    </td>
                  </tr>
                ))}
                {events.length === 0 && !loading && (
                  <tr>
                    <td colSpan={8} className="px-3 py-6 text-center text-on-surface-variant">
                      {t('admin.noAuditEvents')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={handlePageChange} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Redacted metadata display (Req 8.5)
// ---------------------------------------------------------------------------

/** Renders only redacted audit metadata — secrets are already stripped server-side. */
function RedactedMetadata({ metadata }: { metadata: Record<string, unknown> }): JSX.Element {
  const { t } = useI18n();
  const entries = Object.entries(metadata);
  if (entries.length === 0) {
    return <span className="text-on-surface-variant">—</span>;
  }

  return (
    <details className="cursor-pointer" data-testid="metadata-details">
      <summary className="text-[11px] text-on-surface-variant hover:text-on-surface">
        {t('admin.audit.fields', { count: String(entries.length) })}
      </summary>
      <dl className="mt-1 space-y-0.5 text-[11px]">
        {entries.map(([key, value]) => (
          <div key={key} className="flex gap-1">
            <dt className="font-semibold text-on-surface-variant">{key}:</dt>
            <dd className="break-all text-on-surface">
              {typeof value === 'string' ? value : JSON.stringify(value)}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
