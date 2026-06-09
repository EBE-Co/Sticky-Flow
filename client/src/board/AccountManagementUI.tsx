// <AccountManagementUI> — admin-only user management panel.
//
// Renders a paginated user table with username, email, display name, role,
// status, created timestamp, and last-login timestamp. Provides create, read,
// update, disable, enable, delete/anonymize, and password reset flows.
// Disabled users are shown distinctly (Req 14.7).

import { useState, useEffect, useCallback, type FormEvent } from 'react';
import type {
  ApiClient,
  AdminUser,
  AdminRole,
  AdminCreateUserInput,
  AdminUpdateUserInput,
  AdminResetPasswordInput,
  PaginatedResponse,
} from '../api/client.js';
import { formatDateTime } from './dateFormat.js';
import { useI18n } from '../i18n/index.js';

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

const PAGE_SIZE = 10;

type ModalView =
  | { kind: 'none' }
  | { kind: 'create' }
  | { kind: 'view'; user: AdminUser }
  | { kind: 'edit'; user: AdminUser }
  | { kind: 'reset-password'; user: AdminUser };

interface Props {
  client: ApiClient;
}

function StatusBadge({ status }: { status: AdminUser['status'] }): JSX.Element {
  const { t } = useI18n();
  if (status === 'disabled') {
    return (
      <span
        className="inline-flex items-center rounded-full bg-error-container px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-on-error-container"
        aria-label={t('account.status.disabledAria')}
      >
        {t('account.status.disabled')}
      </span>
    );
  }
  if (status === 'deleted') {
    return (
      <span
        className="inline-flex items-center rounded-full bg-surface-container-highest px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant line-through"
        aria-label={t('account.status.deletedAria')}
      >
        {t('account.status.deleted')}
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center rounded-full bg-secondary-container px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-on-secondary-container"
      aria-label={t('account.status.activeAria')}
    >
      {t('account.status.active')}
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
    <nav aria-label={t('account.userListPagination')} className="mt-4 flex items-center justify-center gap-3">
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

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function AccountManagementUI({ client }: Props): JSX.Element {
  const { t } = useI18n();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalView>({ kind: 'none' });
  const [roles, setRoles] = useState<AdminRole[]>([]);

  const fetchUsers = useCallback(
    async (targetPage: number) => {
      if (client.adminListUsers === undefined) {
        setError(t('admin.userNotAvailable'));
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const result: PaginatedResponse<AdminUser> = await client.adminListUsers(targetPage, PAGE_SIZE);
        setUsers(result.items);
        setTotal(result.total);
        setPage(result.page);
      } catch {
        setError(t('admin.failedLoadUsers'));
      } finally {
        setLoading(false);
      }
    },
    [client, t],
  );

  const fetchRoles = useCallback(async () => {
    if (client.adminListRoles === undefined) return;
    try {
      setRoles(await client.adminListRoles());
    } catch {
      /* roles are optional for the list; ignore */
    }
  }, [client]);

  useEffect(() => {
    void fetchUsers(1);
    void fetchRoles();
  }, [fetchUsers, fetchRoles]);

  const handlePageChange = (p: number): void => {
    void fetchUsers(p);
  };

  const handleDisable = async (user: AdminUser): Promise<void> => {
    if (client.adminDisableUser === undefined) return;
    if (!window.confirm(t('admin.disableConfirm', { username: user.username }))) return;
    try {
      const updated = await client.adminDisableUser(user.id);
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
    } catch {
      setError(t('admin.failedDisableUser', { username: user.username }));
    }
  };

  const handleEnable = async (user: AdminUser): Promise<void> => {
    if (client.adminEnableUser === undefined) return;
    try {
      const updated = await client.adminEnableUser(user.id);
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
    } catch {
      setError(t('admin.failedEnableUser', { username: user.username }));
    }
  };

  const handleDelete = async (user: AdminUser): Promise<void> => {
    if (client.adminDeleteUser === undefined) return;
    if (!window.confirm(t('admin.deleteConfirm', { username: user.username }))) return;
    try {
      await client.adminDeleteUser(user.id);
      void fetchUsers(page);
    } catch {
      setError(t('admin.failedDeleteUser', { username: user.username }));
    }
  };

  const closeModal = (): void => setModal({ kind: 'none' });

  const afterMutate = (): void => {
    closeModal();
    void fetchUsers(page);
  };

  return (
    <div data-testid="account-management-ui">
      {/* Toolbar */}
      <div className="mb-4 flex items-center justify-between">
        <p className="text-body-sm text-on-surface-variant">{t('admin.usersTotal', { count: String(total) })}</p>
        <button
          type="button"
          onClick={() => setModal({ kind: 'create' })}
          className="rounded-xl bg-primary px-4 py-2 text-body-sm font-semibold text-on-primary"
          data-testid="create-user-btn"
        >
          {t('admin.createUser')}
        </button>
      </div>

      {error !== null && (
        <p role="alert" className="mb-4 text-body-sm text-error">{error}</p>
      )}

      {loading && users.length === 0 ? (
        <p className="text-body-md text-on-surface-variant" role="status">{t('admin.loadingUsers')}</p>
      ) : (
        <>
          {/* User table */}
          <div className="overflow-x-auto rounded-2xl border border-outline-variant">
            <table className="w-full text-left text-body-sm" aria-label={t('account.userAccountsTable')}>
              <thead className="bg-surface-container-high text-on-surface-variant">
                <tr>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.username')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.email')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.displayName')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.role')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.status')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.created')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.lastLogin')}</th>
                  <th className="px-3 py-2 font-semibold">{t('admin.table.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr
                    key={user.id}
                    className={[
                      'border-t border-outline-variant transition-colors',
                      user.status === 'disabled' ? 'opacity-60 bg-error-container/10' : '',
                    ].join(' ')}
                    data-testid={`user-row-${user.id}`}
                    aria-disabled={user.status === 'disabled'}
                  >
                    <td className="px-3 py-2 font-medium text-on-surface">{user.username}</td>
                    <td className="px-3 py-2">{user.email}</td>
                    <td className="px-3 py-2">{user.displayName}</td>
                    <td className="px-3 py-2">
                      {user.roles.map((r) => r.name).join(', ') || '—'}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge status={user.status} />
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(user.createdAt)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {user.lastLoginAt !== null ? formatDateTime(user.lastLoginAt) : '—'}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() => setModal({ kind: 'view', user })}
                          className="rounded-lg border border-outline px-2 py-0.5 text-[11px] hover:bg-surface-variant"
                          aria-label={t('account.action.viewAria', { username: user.username })}
                        >
                          {t('admin.user.view')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setModal({ kind: 'edit', user })}
                          className="rounded-lg border border-outline px-2 py-0.5 text-[11px] hover:bg-surface-variant"
                          aria-label={t('account.action.editAria', { username: user.username })}
                        >
                          {t('admin.user.edit')}
                        </button>
                        {user.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => void handleDisable(user)}
                            className="rounded-lg border border-error px-2 py-0.5 text-[11px] text-error hover:bg-error-container/20"
                            aria-label={t('account.action.disableAria', { username: user.username })}
                          >
                            {t('admin.user.disable')}
                          </button>
                        )}
                        {user.status === 'disabled' && (
                          <button
                            type="button"
                            onClick={() => void handleEnable(user)}
                            className="rounded-lg border border-secondary px-2 py-0.5 text-[11px] text-secondary hover:bg-secondary-container/20"
                            aria-label={t('account.action.enableAria', { username: user.username })}
                          >
                            {t('admin.user.enable')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setModal({ kind: 'reset-password', user })}
                          className="rounded-lg border border-outline px-2 py-0.5 text-[11px] hover:bg-surface-variant"
                          aria-label={t('account.action.resetPwAria', { username: user.username })}
                        >
                          {t('admin.user.resetPw')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(user)}
                          className="rounded-lg border border-error px-2 py-0.5 text-[11px] text-error hover:bg-error-container/20"
                          aria-label={t('account.action.deleteAria', { username: user.username })}
                        >
                          {t('admin.user.delete')}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {users.length === 0 && !loading && (
                  <tr>
                    <td colSpan={8} className="px-3 py-6 text-center text-on-surface-variant">
                      {t('admin.noUsersFound')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={handlePageChange} />
        </>
      )}

      {/* Modals */}
      {modal.kind === 'create' && (
        <CreateUserModal client={client} roles={roles} onClose={closeModal} onCreated={afterMutate} />
      )}
      {modal.kind === 'view' && (
        <ViewUserModal user={modal.user} onClose={closeModal} />
      )}
      {modal.kind === 'edit' && (
        <EditUserModal client={client} user={modal.user} roles={roles} onClose={closeModal} onUpdated={afterMutate} />
      )}
      {modal.kind === 'reset-password' && (
        <ResetPasswordModal client={client} user={modal.user} onClose={closeModal} onReset={afterMutate} />
      )}
    </div>
  );
}


// ---------------------------------------------------------------------------
// Modal backdrop
// ---------------------------------------------------------------------------

function ModalBackdrop({ children, label }: { children: React.ReactNode; label: string }): JSX.Element {
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/50 px-margin-page">
      <section
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="w-full max-w-lg rounded-3xl bg-surface-container p-6 text-on-surface shadow-xl"
      >
        {children}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Create User Modal
// ---------------------------------------------------------------------------

function CreateUserModal({
  client,
  roles,
  onClose,
  onCreated,
}: {
  client: ApiClient;
  roles: AdminRole[];
  onClose: () => void;
  onCreated: () => void;
}): JSX.Element {
  const { t } = useI18n();
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (client.adminCreateUser === undefined) return;
    setBusy(true);
    setError(null);
    const input: AdminCreateUserInput = {
      username: username.trim(),
      email: email.trim(),
      displayName: displayName.trim(),
      password,
      roleIds: selectedRoleIds,
    };
    try {
      await client.adminCreateUser(input);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.failedLoadUsers'));
    } finally {
      setBusy(false);
    }
  };

  const toggleRole = (roleId: string): void => {
    setSelectedRoleIds((prev) =>
      prev.includes(roleId) ? prev.filter((id) => id !== roleId) : [...prev, roleId],
    );
  };

  return (
    <ModalBackdrop label={t('admin.user.createTitle')}>
      <h2 className="mb-4 text-title-sm font-semibold">{t('admin.user.createTitle')}</h2>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <label className="block text-body-sm">
          {t('admin.table.username')}
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="create-username"
          />
        </label>
        <label className="block text-body-sm">
          {t('admin.table.email')}
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="create-email"
          />
        </label>
        <label className="block text-body-sm">
          {t('admin.table.displayName')}
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            required
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="create-displayname"
          />
        </label>
        <label className="block text-body-sm">
          {t('account.password')}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="new-password"
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="create-password"
          />
        </label>
        <fieldset className="text-body-sm">
          <legend className="mb-1 font-semibold">{t('admin.user.roles')}</legend>
          <div className="flex flex-wrap gap-2">
            {roles.map((role) => (
              <label key={role.id} className="flex items-center gap-1 text-body-sm">
                <input
                  type="checkbox"
                  checked={selectedRoleIds.includes(role.id)}
                  onChange={() => toggleRole(role.id)}
                />
                {role.name}
              </label>
            ))}
            {roles.length === 0 && (
              <input
                placeholder={t('account.roleIdsPlaceholder')}
                value={selectedRoleIds.join(',')}
                onChange={(e) => setSelectedRoleIds(e.target.value.split(',').map((s) => s.trim()).filter(Boolean))}
                className="w-full rounded-xl bg-surface-container-high px-3 py-2"
                data-testid="create-role-ids"
              />
            )}
          </div>
        </fieldset>
        {error !== null && <p role="alert" className="text-body-sm text-error">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-outline px-4 py-2 text-body-sm">{t('common.cancel')}</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-body-sm text-on-primary disabled:opacity-60" data-testid="create-submit">
            {busy ? t('common.loading') : t('common.create')}
          </button>
        </div>
      </form>
    </ModalBackdrop>
  );
}

// ---------------------------------------------------------------------------
// View User Modal
// ---------------------------------------------------------------------------

function ViewUserModal({ user, onClose }: { user: AdminUser; onClose: () => void }): JSX.Element {
  const { t } = useI18n();
  return (
    <ModalBackdrop label={`${t('admin.user.viewTitle')}: ${user.username}`}>
      <h2 className="mb-4 text-title-sm font-semibold">{t('admin.user.viewTitle')}</h2>
      <dl className="space-y-2 text-body-sm">
        <div className="flex gap-2"><dt className="font-semibold w-28">{t('admin.table.username')}:</dt><dd>{user.username}</dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">{t('admin.table.email')}:</dt><dd>{user.email}</dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">{t('admin.table.displayName')}:</dt><dd>{user.displayName}</dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">{t('admin.user.roles')}:</dt><dd>{user.roles.map((r) => r.name).join(', ') || '—'}</dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">{t('admin.table.status')}:</dt><dd><StatusBadge status={user.status} /></dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">{t('admin.table.created')}:</dt><dd>{formatDateTime(user.createdAt)}</dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">{t('admin.table.lastLogin')}:</dt><dd>{user.lastLoginAt !== null ? formatDateTime(user.lastLoginAt) : '—'}</dd></div>
      </dl>
      <div className="mt-4 flex justify-end">
        <button type="button" onClick={onClose} className="rounded-lg border border-outline px-4 py-2 text-body-sm">{t('common.close')}</button>
      </div>
    </ModalBackdrop>
  );
}

// ---------------------------------------------------------------------------
// Edit User Modal
// ---------------------------------------------------------------------------

function EditUserModal({
  client,
  user,
  roles,
  onClose,
  onUpdated,
}: {
  client: ApiClient;
  user: AdminUser;
  roles: AdminRole[];
  onClose: () => void;
  onUpdated: () => void;
}): JSX.Element {
  const { t } = useI18n();
  const [email, setEmail] = useState(user.email);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>(user.roles.map((r) => r.id));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (client.adminUpdateUser === undefined) return;
    setBusy(true);
    setError(null);
    const input: AdminUpdateUserInput = {
      email: email.trim(),
      displayName: displayName.trim(),
      roleIds: selectedRoleIds,
    };
    try {
      await client.adminUpdateUser(user.id, input);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.failedUpdateToken'));
    } finally {
      setBusy(false);
    }
  };

  const toggleRole = (roleId: string): void => {
    setSelectedRoleIds((prev) =>
      prev.includes(roleId) ? prev.filter((id) => id !== roleId) : [...prev, roleId],
    );
  };

  return (
    <ModalBackdrop label={t('admin.user.editTitle', { username: user.username })}>
      <h2 className="mb-4 text-title-sm font-semibold">{t('admin.user.editTitle', { username: user.username })}</h2>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <label className="block text-body-sm">
          {t('admin.table.email')}
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="edit-email"
          />
        </label>
        <label className="block text-body-sm">
          {t('admin.table.displayName')}
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="edit-displayname"
          />
        </label>
        <fieldset className="text-body-sm">
          <legend className="mb-1 font-semibold">{t('admin.user.roles')}</legend>
          <div className="flex flex-wrap gap-2">
            {roles.map((role) => (
              <label key={role.id} className="flex items-center gap-1 text-body-sm">
                <input
                  type="checkbox"
                  checked={selectedRoleIds.includes(role.id)}
                  onChange={() => toggleRole(role.id)}
                />
                {role.name}
              </label>
            ))}
            {roles.length === 0 && (
              <input
                placeholder={t('account.roleIdsPlaceholder')}
                value={selectedRoleIds.join(',')}
                onChange={(e) => setSelectedRoleIds(e.target.value.split(',').map((s) => s.trim()).filter(Boolean))}
                className="w-full rounded-xl bg-surface-container-high px-3 py-2"
                data-testid="edit-role-ids"
              />
            )}
          </div>
        </fieldset>
        {error !== null && <p role="alert" className="text-body-sm text-error">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-outline px-4 py-2 text-body-sm">{t('common.cancel')}</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-body-sm text-on-primary disabled:opacity-60" data-testid="edit-submit">
            {busy ? t('admin.token.saving') : t('common.save')}
          </button>
        </div>
      </form>
    </ModalBackdrop>
  );
}

// ---------------------------------------------------------------------------
// Reset Password Modal
// ---------------------------------------------------------------------------

function ResetPasswordModal({
  client,
  user,
  onClose,
  onReset,
}: {
  client: ApiClient;
  user: AdminUser;
  onClose: () => void;
  onReset: () => void;
}): JSX.Element {
  const { t } = useI18n();
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (client.adminResetPassword === undefined) return;
    setBusy(true);
    setError(null);
    const input: AdminResetPasswordInput = { newPassword };
    try {
      await client.adminResetPassword(user.id, input);
      onReset();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('account.resetPasswordFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalBackdrop label={t('admin.user.resetPasswordTitle', { username: user.username })}>
      <h2 className="mb-4 text-title-sm font-semibold">{t('admin.user.resetPasswordTitle', { username: user.username })}</h2>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <label className="block text-body-sm">
          {t('admin.user.newPassword')}
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
            autoComplete="new-password"
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="reset-password-input"
          />
        </label>
        {error !== null && <p role="alert" className="text-body-sm text-error">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-outline px-4 py-2 text-body-sm">{t('common.cancel')}</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-body-sm text-on-primary disabled:opacity-60" data-testid="reset-password-submit">
            {busy ? t('admin.user.resetting') : t('admin.user.resetPassword')}
          </button>
        </div>
      </form>
    </ModalBackdrop>
  );
}
