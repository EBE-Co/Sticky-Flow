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
  if (status === 'disabled') {
    return (
      <span
        className="inline-flex items-center rounded-full bg-error-container px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-on-error-container"
        aria-label="Account disabled"
      >
        Disabled
      </span>
    );
  }
  if (status === 'deleted') {
    return (
      <span
        className="inline-flex items-center rounded-full bg-surface-container-highest px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant line-through"
        aria-label="Account deleted"
      >
        Deleted
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center rounded-full bg-secondary-container px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-on-secondary-container"
      aria-label="Account active"
    >
      Active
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
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) return null;
  return (
    <nav aria-label="User list pagination" className="mt-4 flex items-center justify-center gap-3">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
        className="rounded-lg border border-outline px-3 py-1 text-body-sm disabled:opacity-40"
        aria-label="Previous page"
      >
        ← Prev
      </button>
      <span className="text-body-sm text-on-surface-variant">
        Page {page} of {totalPages}
      </span>
      <button
        type="button"
        disabled={page >= totalPages}
        onClick={() => onPageChange(page + 1)}
        className="rounded-lg border border-outline px-3 py-1 text-body-sm disabled:opacity-40"
        aria-label="Next page"
      >
        Next →
      </button>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function AccountManagementUI({ client }: Props): JSX.Element {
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
        setError('Admin user management is not available.');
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
        setError('Failed to load users.');
      } finally {
        setLoading(false);
      }
    },
    [client],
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
    if (!window.confirm(`Disable user "${user.username}"? They will not be able to log in.`)) return;
    try {
      const updated = await client.adminDisableUser(user.id);
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
    } catch {
      setError(`Failed to disable ${user.username}.`);
    }
  };

  const handleEnable = async (user: AdminUser): Promise<void> => {
    if (client.adminEnableUser === undefined) return;
    try {
      const updated = await client.adminEnableUser(user.id);
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
    } catch {
      setError(`Failed to enable ${user.username}.`);
    }
  };

  const handleDelete = async (user: AdminUser): Promise<void> => {
    if (client.adminDeleteUser === undefined) return;
    if (!window.confirm(`Delete/anonymize user "${user.username}"? This action cannot be undone.`)) return;
    try {
      await client.adminDeleteUser(user.id);
      void fetchUsers(page);
    } catch {
      setError(`Failed to delete ${user.username}.`);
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
        <p className="text-body-sm text-on-surface-variant">{total} user{total !== 1 ? 's' : ''} total</p>
        <button
          type="button"
          onClick={() => setModal({ kind: 'create' })}
          className="rounded-xl bg-primary px-4 py-2 text-body-sm font-semibold text-on-primary"
          data-testid="create-user-btn"
        >
          + Create user
        </button>
      </div>

      {error !== null && (
        <p role="alert" className="mb-4 text-body-sm text-error">{error}</p>
      )}

      {loading && users.length === 0 ? (
        <p className="text-body-md text-on-surface-variant" role="status">Loading users…</p>
      ) : (
        <>
          {/* User table */}
          <div className="overflow-x-auto rounded-2xl border border-outline-variant">
            <table className="w-full text-left text-body-sm" aria-label="User accounts">
              <thead className="bg-surface-container-high text-on-surface-variant">
                <tr>
                  <th className="px-3 py-2 font-semibold">Username</th>
                  <th className="px-3 py-2 font-semibold">Email</th>
                  <th className="px-3 py-2 font-semibold">Display Name</th>
                  <th className="px-3 py-2 font-semibold">Role</th>
                  <th className="px-3 py-2 font-semibold">Status</th>
                  <th className="px-3 py-2 font-semibold">Created</th>
                  <th className="px-3 py-2 font-semibold">Last Login</th>
                  <th className="px-3 py-2 font-semibold">Actions</th>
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
                          aria-label={`View ${user.username}`}
                        >
                          View
                        </button>
                        <button
                          type="button"
                          onClick={() => setModal({ kind: 'edit', user })}
                          className="rounded-lg border border-outline px-2 py-0.5 text-[11px] hover:bg-surface-variant"
                          aria-label={`Edit ${user.username}`}
                        >
                          Edit
                        </button>
                        {user.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => void handleDisable(user)}
                            className="rounded-lg border border-error px-2 py-0.5 text-[11px] text-error hover:bg-error-container/20"
                            aria-label={`Disable ${user.username}`}
                          >
                            Disable
                          </button>
                        )}
                        {user.status === 'disabled' && (
                          <button
                            type="button"
                            onClick={() => void handleEnable(user)}
                            className="rounded-lg border border-secondary px-2 py-0.5 text-[11px] text-secondary hover:bg-secondary-container/20"
                            aria-label={`Enable ${user.username}`}
                          >
                            Enable
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setModal({ kind: 'reset-password', user })}
                          className="rounded-lg border border-outline px-2 py-0.5 text-[11px] hover:bg-surface-variant"
                          aria-label={`Reset password for ${user.username}`}
                        >
                          Reset PW
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(user)}
                          className="rounded-lg border border-error px-2 py-0.5 text-[11px] text-error hover:bg-error-container/20"
                          aria-label={`Delete ${user.username}`}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {users.length === 0 && !loading && (
                  <tr>
                    <td colSpan={8} className="px-3 py-6 text-center text-on-surface-variant">
                      No users found.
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
      setError(err instanceof Error ? err.message : 'Failed to create user.');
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
    <ModalBackdrop label="Create user">
      <h2 className="mb-4 text-title-sm font-semibold">Create User</h2>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <label className="block text-body-sm">
          Username
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="create-username"
          />
        </label>
        <label className="block text-body-sm">
          Email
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
          Display Name
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            required
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="create-displayname"
          />
        </label>
        <label className="block text-body-sm">
          Password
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
          <legend className="mb-1 font-semibold">Roles</legend>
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
                placeholder="Role ID (comma-separated)"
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
          <button type="button" onClick={onClose} className="rounded-lg border border-outline px-4 py-2 text-body-sm">Cancel</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-body-sm text-on-primary disabled:opacity-60" data-testid="create-submit">
            {busy ? 'Creating…' : 'Create'}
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
  return (
    <ModalBackdrop label={`User details: ${user.username}`}>
      <h2 className="mb-4 text-title-sm font-semibold">User Details</h2>
      <dl className="space-y-2 text-body-sm">
        <div className="flex gap-2"><dt className="font-semibold w-28">Username:</dt><dd>{user.username}</dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">Email:</dt><dd>{user.email}</dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">Display Name:</dt><dd>{user.displayName}</dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">Roles:</dt><dd>{user.roles.map((r) => r.name).join(', ') || '—'}</dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">Status:</dt><dd><StatusBadge status={user.status} /></dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">Created:</dt><dd>{formatDateTime(user.createdAt)}</dd></div>
        <div className="flex gap-2"><dt className="font-semibold w-28">Last Login:</dt><dd>{user.lastLoginAt !== null ? formatDateTime(user.lastLoginAt) : '—'}</dd></div>
      </dl>
      <div className="mt-4 flex justify-end">
        <button type="button" onClick={onClose} className="rounded-lg border border-outline px-4 py-2 text-body-sm">Close</button>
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
      setError(err instanceof Error ? err.message : 'Failed to update user.');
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
    <ModalBackdrop label={`Edit user: ${user.username}`}>
      <h2 className="mb-4 text-title-sm font-semibold">Edit User: {user.username}</h2>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <label className="block text-body-sm">
          Email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="edit-email"
          />
        </label>
        <label className="block text-body-sm">
          Display Name
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="mt-1 w-full rounded-xl bg-surface-container-high px-3 py-2"
            data-testid="edit-displayname"
          />
        </label>
        <fieldset className="text-body-sm">
          <legend className="mb-1 font-semibold">Roles</legend>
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
                placeholder="Role ID (comma-separated)"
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
          <button type="button" onClick={onClose} className="rounded-lg border border-outline px-4 py-2 text-body-sm">Cancel</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-body-sm text-on-primary disabled:opacity-60" data-testid="edit-submit">
            {busy ? 'Saving…' : 'Save'}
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
      setError(err instanceof Error ? err.message : 'Failed to reset password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalBackdrop label={`Reset password: ${user.username}`}>
      <h2 className="mb-4 text-title-sm font-semibold">Reset Password: {user.username}</h2>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <label className="block text-body-sm">
          New Password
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
          <button type="button" onClick={onClose} className="rounded-lg border border-outline px-4 py-2 text-body-sm">Cancel</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-body-sm text-on-primary disabled:opacity-60" data-testid="reset-password-submit">
            {busy ? 'Resetting…' : 'Reset Password'}
          </button>
        </div>
      </form>
    </ModalBackdrop>
  );
}
