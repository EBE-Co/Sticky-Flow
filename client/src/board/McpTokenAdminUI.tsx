// <McpTokenAdminUI> — Admin-only MCP token management panel.
//
// Renders token id, display name, owner, scope, created/expiration timestamps,
// revocation status, and last-used timestamp. Supports create, rotate, update
// scope/display name, revoke, preset selection, and plaintext display exactly
// once for create/rotate responses.
//
// Requirements: 4.2, 5.6, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7

import { useCallback, useEffect, useState } from 'react';
import type {
  AdminCreateMcpTokenInput,
  AdminMcpToken,
  AdminMcpTokenCreateResponse,
  AdminUpdateMcpTokenInput,
  ApiClient,
  PaginatedResponse,
} from '../api/client.js';
import { formatDateTime } from './dateFormat.js';
import { useI18n } from '../i18n/index.js';

// ---------------------------------------------------------------------------
// Scope presets (Req 5.6)
// ---------------------------------------------------------------------------

export interface ScopePreset {
  key: string;
  label: string;
  labelKey: string;
  permissions: string[];
}

export const SCOPE_PRESETS: ScopePreset[] = [
  { key: 'read-only', label: 'Read-only', labelKey: 'admin.token.preset.readOnly', permissions: ['project:read'] },
  { key: 'task-write', label: 'Task write', labelKey: 'admin.token.preset.taskWrite', permissions: ['project:read', 'task:write'] },
  { key: 'admin-token-management', label: 'Admin token management', labelKey: 'admin.token.preset.adminTokenManagement', permissions: ['project:read', 'mcp_token:manage'] },
];

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

/** Shows plaintext token exactly once with copy button (Req 4.2, 11.3, 11.6). */
function PlaintextDisplay({ plaintext, onDismiss }: { plaintext: string; onDismiss: () => void }): JSX.Element {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(plaintext);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard may be unavailable in some contexts */ }
  };

  return (
    <div className="rounded-2xl border border-primary bg-primary-container p-4" data-testid="plaintext-display" role="alert" aria-live="assertive">
      <p className="mb-2 text-body-sm font-semibold text-on-primary-container">
        {t('admin.tokenPlaintextWarning')}
      </p>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all rounded-lg bg-surface px-3 py-2 font-mono text-body-sm text-on-surface" data-testid="plaintext-value">
          {plaintext}
        </code>
        <button
          type="button"
          onClick={() => void copy()}
          className="rounded-lg border border-outline px-3 py-2 text-body-sm text-on-surface hover:bg-surface-variant"
          aria-label={t('admin.tokenCopy')}
        >
          {copied ? t('admin.tokenCopied') : t('admin.tokenCopy')}
        </button>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="mt-3 rounded-lg bg-primary px-4 py-2 text-body-sm text-on-primary"
      >
        {t('admin.tokenSaved')}
      </button>
    </div>
  );
}

/** Scope preset selector for create/update forms. */
function ScopePresetSelector({
  selectedPreset,
  onSelect,
}: {
  selectedPreset: string;
  onSelect: (preset: ScopePreset) => void;
}): JSX.Element {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap gap-2" data-testid="scope-preset-selector">
      {SCOPE_PRESETS.map((preset) => (
        <button
          key={preset.key}
          type="button"
          onClick={() => onSelect(preset)}
          className={[
            'rounded-lg border px-3 py-1.5 text-body-sm transition-colors',
            selectedPreset === preset.key
              ? 'border-primary bg-primary-container text-on-primary-container'
              : 'border-outline text-on-surface hover:bg-surface-variant',
          ].join(' ')}
          aria-pressed={selectedPreset === preset.key}
        >
          {t(preset.labelKey)}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Create Token Dialog
// ---------------------------------------------------------------------------

interface CreateTokenFormProps {
  onSubmit: (input: AdminCreateMcpTokenInput) => Promise<void>;
  onCancel: () => void;
  busy: boolean;
  error: string | null;
}

function CreateTokenForm({ onSubmit, onCancel, busy, error }: CreateTokenFormProps): JSX.Element {
  const { t } = useI18n();
  const [displayName, setDisplayName] = useState('');
  const [ownerType, setOwnerType] = useState<'user' | 'agent'>('user');
  const [ownerId, setOwnerId] = useState('');
  const [selectedPreset, setSelectedPreset] = useState('read-only');
  const [permissions, setPermissions] = useState<string[]>(SCOPE_PRESETS[0].permissions);
  const [projectIds, setProjectIds] = useState('');
  const [expiresAt, setExpiresAt] = useState('');

  const handlePresetSelect = (preset: ScopePreset): void => {
    setSelectedPreset(preset.key);
    setPermissions(preset.permissions);
  };

  const handleSubmit = (): void => {
    const input: AdminCreateMcpTokenInput = {
      displayName: displayName.trim(),
      ownerType,
      ownerId: ownerId.trim(),
      scope: {
        projectIds: projectIds.split(',').map((s) => s.trim()).filter(Boolean),
        permissions,
      },
      expiresAt: expiresAt.trim() === '' ? null : expiresAt.trim(),
    };
    void onSubmit(input);
  };

  return (
    <div className="rounded-2xl border border-outline-variant bg-surface p-4" data-testid="create-token-form">
      <h3 className="mb-4 font-title-md text-title-md text-on-surface">{t('admin.createMcpToken')}</h3>
      <div className="space-y-3">
        <label className="block text-body-sm font-semibold text-on-surface">
          {t('admin.table.displayName')}
          <input
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 outline-none focus:ring-2 focus:ring-primary"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            aria-label={t('admin.token.displayNameAria')}
          />
        </label>

        <label className="block text-body-sm font-semibold text-on-surface">
          {t('admin.token.ownerType')}
          <select
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 outline-none focus:ring-2 focus:ring-primary"
            value={ownerType}
            onChange={(e) => setOwnerType(e.target.value as 'user' | 'agent')}
            aria-label={t('admin.token.ownerTypeAria')}
          >
            <option value="user">{t('admin.token.ownerUser')}</option>
            <option value="agent">{t('admin.token.ownerAgent')}</option>
          </select>
        </label>

        <label className="block text-body-sm font-semibold text-on-surface">
          {t('admin.token.ownerId')}
          <input
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 outline-none focus:ring-2 focus:ring-primary"
            value={ownerId}
            onChange={(e) => setOwnerId(e.target.value)}
            aria-label={t('admin.token.ownerIdAria')}
          />
        </label>

        <div>
          <p className="mb-2 text-body-sm font-semibold text-on-surface">{t('admin.token.scopePreset')}</p>
          <ScopePresetSelector selectedPreset={selectedPreset} onSelect={handlePresetSelect} />
        </div>

        <label className="block text-body-sm font-semibold text-on-surface">
          {t('admin.token.projectIds')}
          <input
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 outline-none focus:ring-2 focus:ring-primary"
            value={projectIds}
            onChange={(e) => setProjectIds(e.target.value)}
            aria-label={t('admin.token.projectIdsAria')}
          />
        </label>

        <label className="block text-body-sm font-semibold text-on-surface">
          {t('admin.token.expiration')}
          <input
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 outline-none focus:ring-2 focus:ring-primary"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
            placeholder="e.g. 2025-12-31T23:59:59Z"
            aria-label={t('admin.token.expirationAria')}
          />
        </label>

        {error !== null && <p className="text-body-sm text-error" role="alert">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onCancel} className="rounded-lg border border-outline px-4 py-2 text-body-sm">
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={busy}
            className="rounded-lg bg-primary px-4 py-2 text-body-sm text-on-primary disabled:opacity-60"
          >
            {busy ? t('common.loading') : t('admin.createToken')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Update Token Dialog
// ---------------------------------------------------------------------------

interface UpdateTokenFormProps {
  token: AdminMcpToken;
  onSubmit: (tokenId: string, input: AdminUpdateMcpTokenInput) => Promise<void>;
  onCancel: () => void;
  busy: boolean;
  error: string | null;
}

function UpdateTokenForm({ token, onSubmit, onCancel, busy, error }: UpdateTokenFormProps): JSX.Element {
  const { t } = useI18n();
  const [displayName, setDisplayName] = useState(token.displayName);
  const [selectedPreset, setSelectedPreset] = useState('');
  const [permissions, setPermissions] = useState<string[]>(token.scope.permissions);
  const [projectIds, setProjectIds] = useState(token.scope.projectIds.join(', '));

  useEffect(() => {
    // Try to match existing permissions to a preset
    const match = SCOPE_PRESETS.find(
      (p) => p.permissions.length === token.scope.permissions.length &&
        p.permissions.every((perm) => token.scope.permissions.includes(perm))
    );
    if (match) setSelectedPreset(match.key);
  }, [token.scope.permissions]);

  const handlePresetSelect = (preset: ScopePreset): void => {
    setSelectedPreset(preset.key);
    setPermissions(preset.permissions);
  };

  const handleSubmit = (): void => {
    void onSubmit(token.id, {
      displayName: displayName.trim(),
      scope: {
        projectIds: projectIds.split(',').map((s) => s.trim()).filter(Boolean),
        permissions,
      },
    });
  };

  return (
    <div className="rounded-2xl border border-outline-variant bg-surface p-4" data-testid="update-token-form">
      <h3 className="mb-4 font-title-md text-title-md text-on-surface">{t('admin.updateToken', { id: token.id.slice(0, 8) + '…' })}</h3>
      <div className="space-y-3">
        <label className="block text-body-sm font-semibold text-on-surface">
          {t('admin.table.displayName')}
          <input
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 outline-none focus:ring-2 focus:ring-primary"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            aria-label={t('admin.token.displayNameAria')}
          />
        </label>

        <div>
          <p className="mb-2 text-body-sm font-semibold text-on-surface">{t('admin.token.scopePreset')}</p>
          <ScopePresetSelector selectedPreset={selectedPreset} onSelect={handlePresetSelect} />
        </div>

        <label className="block text-body-sm font-semibold text-on-surface">
          {t('admin.token.projectIds')}
          <input
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2 outline-none focus:ring-2 focus:ring-primary"
            value={projectIds}
            onChange={(e) => setProjectIds(e.target.value)}
            aria-label={t('admin.token.projectIdsAria')}
          />
        </label>

        {error !== null && <p className="text-body-sm text-error" role="alert">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onCancel} className="rounded-lg border border-outline px-4 py-2 text-body-sm">
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={busy}
            className="rounded-lg bg-primary px-4 py-2 text-body-sm text-on-primary disabled:opacity-60"
          >
            {busy ? t('admin.token.saving') : t('admin.token.saveChanges')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Token row
// ---------------------------------------------------------------------------

function TokenRow({
  token,
  onRotate,
  onRevoke,
  onEdit,
}: {
  token: AdminMcpToken;
  onRotate: (id: string) => void;
  onRevoke: (id: string) => void;
  onEdit: (token: AdminMcpToken) => void;
}): JSX.Element {
  const { t } = useI18n();
  const isRevoked = token.revokedAt !== null;

  return (
    <tr className={['border-b border-outline-variant', isRevoked ? 'opacity-60' : ''].join(' ')} data-testid="token-row">
      <td className="px-3 py-3 text-body-sm font-mono" data-testid="token-id">{token.id.slice(0, 8)}…</td>
      <td className="px-3 py-3 text-body-sm" data-testid="token-display-name">{token.displayName}</td>
      <td className="px-3 py-3 text-body-sm" data-testid="token-owner">
        <span className="rounded bg-surface-container-high px-1.5 py-0.5 text-[11px] uppercase tracking-wide">
          {token.ownerType}
        </span>
        {' '}
        {token.ownerUserId ?? token.ownerAgentId ?? '—'}
      </td>
      <td className="px-3 py-3 text-body-sm" data-testid="token-scope">
        {token.scope.permissions.join(', ') || '—'}
      </td>
      <td className="px-3 py-3 text-body-sm" data-testid="token-created-at">
        {formatDateTime(token.createdAt)}
      </td>
      <td className="px-3 py-3 text-body-sm" data-testid="token-expires-at">
        {token.expiresAt !== null ? formatDateTime(token.expiresAt) : '—'}
      </td>
      <td className="px-3 py-3 text-body-sm" data-testid="token-revocation-status">
        {isRevoked ? (
          <span className="rounded bg-error-container px-2 py-0.5 text-[11px] font-semibold text-on-error-container">
            {t('admin.token.revoked')}
          </span>
        ) : (
          <span className="rounded bg-tertiary-container px-2 py-0.5 text-[11px] font-semibold text-on-tertiary-container">
            {t('admin.token.active')}
          </span>
        )}
      </td>
      <td className="px-3 py-3 text-body-sm" data-testid="token-last-used">
        {token.lastUsedAt !== null ? formatDateTime(token.lastUsedAt) : t('admin.token.never')}
      </td>
      <td className="px-3 py-3">
        <div className="flex gap-1">
          {!isRevoked && (
            <>
              <button
                type="button"
                onClick={() => onEdit(token)}
                className="rounded-lg border border-outline px-2 py-1 text-[11px] text-on-surface hover:bg-surface-variant"
                aria-label={t('admin.token.editAria', { name: token.displayName })}
              >
                {t('admin.token.edit')}
              </button>
              <button
                type="button"
                onClick={() => onRotate(token.id)}
                className="rounded-lg border border-outline px-2 py-1 text-[11px] text-on-surface hover:bg-surface-variant"
                aria-label={t('admin.token.rotateAria', { name: token.displayName })}
              >
                {t('admin.token.rotate')}
              </button>
              <button
                type="button"
                onClick={() => onRevoke(token.id)}
                className="rounded-lg border border-error px-2 py-1 text-[11px] text-error hover:bg-error-container"
                aria-label={t('admin.token.revokeAria', { name: token.displayName })}
              >
                {t('admin.token.revoke')}
              </button>
            </>
          )}
        </div>
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export interface McpTokenAdminUIProps {
  client: ApiClient;
}

export function McpTokenAdminUI({ client }: McpTokenAdminUIProps): JSX.Element {
  const { t } = useI18n();
  const [tokens, setTokens] = useState<AdminMcpToken[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Form state
  const [showCreate, setShowCreate] = useState(false);
  const [editingToken, setEditingToken] = useState<AdminMcpToken | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Plaintext display state — shown exactly once after create/rotate (Req 11.6, 11.7)
  const [plaintextResponse, setPlaintextResponse] = useState<AdminMcpTokenCreateResponse | null>(null);

  const loadTokens = useCallback(async (): Promise<void> => {
    if (client.adminListMcpTokens === undefined) return;
    setLoading(true);
    setError(null);
    try {
      const result: PaginatedResponse<AdminMcpToken> = await client.adminListMcpTokens(page, pageSize);
      setTokens(result.items);
      setTotal(result.total);
    } catch {
      setError(t('admin.failedLoadTokens'));
    } finally {
      setLoading(false);
    }
  }, [client, page, pageSize, t]);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  // Create token (Req 11.2)
  const handleCreate = async (input: AdminCreateMcpTokenInput): Promise<void> => {
    if (client.adminCreateMcpToken === undefined) return;
    setFormBusy(true);
    setFormError(null);
    try {
      const response = await client.adminCreateMcpToken(input);
      setPlaintextResponse(response);
      setShowCreate(false);
      await loadTokens();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('admin.failedCreateToken'));
    } finally {
      setFormBusy(false);
    }
  };

  // Rotate token (Req 11.3)
  const handleRotate = async (tokenId: string): Promise<void> => {
    if (client.adminRotateMcpToken === undefined) return;
    setError(null);
    try {
      const response = await client.adminRotateMcpToken(tokenId);
      setPlaintextResponse(response);
      await loadTokens();
    } catch {
      setError(t('admin.failedRotateToken'));
    }
  };

  // Revoke token (Req 11.5)
  const handleRevoke = async (tokenId: string): Promise<void> => {
    if (client.adminRevokeMcpToken === undefined) return;
    setError(null);
    try {
      await client.adminRevokeMcpToken(tokenId);
      await loadTokens();
    } catch {
      setError(t('admin.failedRevokeToken'));
    }
  };

  // Update token scope/display name (Req 11.4)
  const handleUpdate = async (tokenId: string, input: AdminUpdateMcpTokenInput): Promise<void> => {
    if (client.adminUpdateMcpToken === undefined) return;
    setFormBusy(true);
    setFormError(null);
    try {
      await client.adminUpdateMcpToken(tokenId, input);
      setEditingToken(null);
      await loadTokens();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('admin.failedUpdateToken'));
    } finally {
      setFormBusy(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div data-testid="mcp-token-admin-ui">
      {/* Plaintext display — shown exactly once (Req 4.2, 11.6) */}
      {plaintextResponse !== null && (
        <div className="mb-4">
          <PlaintextDisplay
            plaintext={plaintextResponse.plaintext}
            onDismiss={() => setPlaintextResponse(null)}
          />
        </div>
      )}

      {/* Action bar */}
      <div className="mb-4 flex items-center justify-between">
        <p className="text-body-sm text-on-surface-variant">
          {t('admin.tokensTotal', { count: String(total) })}
        </p>
        {!showCreate && (
          <button
            type="button"
            onClick={() => { setShowCreate(true); setFormError(null); }}
            className="rounded-xl bg-primary px-4 py-2 text-body-sm text-on-primary"
          >
            {t('admin.createToken')}
          </button>
        )}
      </div>

      {/* Create form */}
      {showCreate && (
        <div className="mb-4">
          <CreateTokenForm
            onSubmit={handleCreate}
            onCancel={() => setShowCreate(false)}
            busy={formBusy}
            error={formError}
          />
        </div>
      )}

      {/* Update form */}
      {editingToken !== null && (
        <div className="mb-4">
          <UpdateTokenForm
            token={editingToken}
            onSubmit={handleUpdate}
            onCancel={() => setEditingToken(null)}
            busy={formBusy}
            error={formError}
          />
        </div>
      )}

      {/* Error banner */}
      {error !== null && (
        <p className="mb-4 text-body-sm text-error" role="alert">{error}</p>
      )}

      {/* Loading */}
      {loading && (
        <p className="mb-4 text-body-sm text-on-surface-variant" role="status">{t('admin.loadingTokens')}</p>
      )}

      {/* Token table */}
      {!loading && tokens.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border border-outline-variant">
          <table className="w-full text-left" aria-label={t('admin.token.tableLabel')}>
            <thead className="bg-surface-container-high">
              <tr>
                <th className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">{t('admin.table.id')}</th>
                <th className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">{t('admin.table.displayName')}</th>
                <th className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">{t('admin.table.owner')}</th>
                <th className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">{t('admin.table.scope')}</th>
                <th className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">{t('admin.table.created')}</th>
                <th className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">{t('admin.table.expires')}</th>
                <th className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">{t('admin.table.status')}</th>
                <th className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">{t('admin.table.lastUsed')}</th>
                <th className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">{t('admin.table.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((token) => (
                <TokenRow
                  key={token.id}
                  token={token}
                  onRotate={(id) => void handleRotate(id)}
                  onRevoke={(id) => void handleRevoke(id)}
                  onEdit={(tok) => { setEditingToken(tok); setFormError(null); }}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Empty state */}
      {!loading && tokens.length === 0 && error === null && (
        <p className="text-body-md text-on-surface-variant">{t('admin.noTokensFound')}</p>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-2" data-testid="token-pagination">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1}
            className="rounded-lg border border-outline px-3 py-1 text-body-sm disabled:opacity-50"
            aria-label={t('admin.pagination.previous')}
          >
            ←
          </button>
          <span className="text-body-sm text-on-surface-variant">
            {t('admin.pagination.page', { current: String(page), total: String(totalPages) })}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages}
            className="rounded-lg border border-outline px-3 py-1 text-body-sm disabled:opacity-50"
            aria-label={t('admin.pagination.nextPage')}
          >
            →
          </button>
        </div>
      )}
    </div>
  );
}
