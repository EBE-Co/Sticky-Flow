import { useState, type FormEvent } from 'react';
import { AppError } from '@kanban/domain';
import type { ApiClient, RoleAwareSessionUser } from '../api/client.js';
import { useI18n } from '../i18n/index.js';

interface FieldErrors { currentPassword?: string; newPassword?: string; username?: string; displayName?: string; password?: string; roles?: string; form?: string }

export interface AccountSettingsPanelProps {
  client: ApiClient;
  user: RoleAwareSessionUser | null;
}

function safeError(error: unknown, fallback: string): { message: string; field?: string } {
  if (error instanceof AppError) return { message: error.message, field: error.field };
  return { message: fallback };
}

function roleList(raw: string): string[] {
  return raw.split(',').map((role) => role.trim()).filter(Boolean);
}
export function AccountSettingsPanel({ client, user }: AccountSettingsPanelProps): JSX.Element {
  const { t } = useI18n();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [roles, setRoles] = useState('user');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [accountCreated, setAccountCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState<'password' | 'account' | null>(null);
  const isAdmin = user?.isAdmin === true || user?.roles?.includes('admin') === true || user?.permissions?.includes('account:create') === true;

  const submitPassword = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setPasswordChanged(false);
    setErrors({});
    if (client.changePassword === undefined) {
      setErrors({ form: t('account.changePasswordNotReady') });
      return;
    }
    setBusy('password');
    try {
      await client.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setPasswordChanged(true);
    } catch (error) {
      const safe = safeError(error, t('account.changePasswordError'));
      setErrors({ [safe.field ?? 'currentPassword']: safe.message });
    } finally {
      setBusy(null);
    }
  };

  const submitAccount = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setAccountCreated(null);
    setErrors({});
    if (!isAdmin) {
      setErrors({ form: t('account.adminOnly') });
      return;
    }
    if (client.createAccount === undefined) {
      setErrors({ form: t('account.createAccountNotReady') });
      return;
    }
    setBusy('account');
    try {
      const created = await client.createAccount({ username, displayName, password, roles: roleList(roles) });
      setUsername('');
      setDisplayName('');
      setPassword('');
      setRoles('user');
      setAccountCreated(created.username);
    } catch (error) {
      const safe = safeError(error, t('account.createAccountError'));
      setErrors({ [safe.field ?? 'form']: safe.message });
    } finally {
      setBusy(null);
    }
  };
  return (
    <main className="flex-1 overflow-auto bg-surface px-margin-page py-8" data-testid="account-settings-panel">
      <div className="mx-auto grid max-w-5xl gap-6 lg:grid-cols-2">
        <section className="rounded-3xl bg-surface-container-low p-6 shadow-sm">
          <h2 className="text-title-lg font-bold text-on-surface">{t('account.changePassword')}</h2>
          <p className="mt-1 text-body-sm text-on-surface-variant">{t('account.changePasswordDescription')}</p>
          <form className="mt-6 space-y-4" onSubmit={(event) => void submitPassword(event)}>
            <label className="block text-body-sm font-semibold text-on-surface">
              {t('account.currentPassword')}
              <input className="mt-1 w-full rounded-xl bg-surface-container-high px-4 py-2 outline-none focus:ring-2 focus:ring-primary" type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} aria-invalid={errors.currentPassword !== undefined} />
            </label>
            {errors.currentPassword !== undefined && <p className="text-body-sm text-error" role="alert">{errors.currentPassword}</p>}
            <label className="block text-body-sm font-semibold text-on-surface">
              {t('account.newPassword')}
              <input className="mt-1 w-full rounded-xl bg-surface-container-high px-4 py-2 outline-none focus:ring-2 focus:ring-primary" type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} aria-invalid={errors.newPassword !== undefined} />
            </label>
            {errors.newPassword !== undefined && <p className="text-body-sm text-error" role="alert">{errors.newPassword}</p>}
            {passwordChanged && <p className="text-body-sm text-primary" role="status">{t('account.passwordChanged')}</p>}
            <button className="rounded-xl bg-primary px-4 py-2 text-title-sm text-on-primary disabled:opacity-50" type="submit" disabled={busy === 'password'}>{t('account.updatePassword')}</button>
          </form>
        </section>

        <section className="rounded-3xl bg-surface-container-low p-6 shadow-sm" aria-disabled={!isAdmin}>
          <h2 className="text-title-lg font-bold text-on-surface">{t('account.createAccount')}</h2>
          <p className="mt-1 text-body-sm text-on-surface-variant">{t('account.createAccountDescription')}</p>
          {!isAdmin && <p className="mt-4 rounded-xl bg-error-container p-3 text-body-sm text-on-error-container" role="alert">{t('account.createAccountNoPermission')}</p>}
          {isAdmin && <form className="mt-6 space-y-4" onSubmit={(event) => void submitAccount(event)}>
            <label className="block text-body-sm font-semibold text-on-surface">{t('account.username')}<input className="mt-1 w-full rounded-xl bg-surface-container-high px-4 py-2 outline-none focus:ring-2 focus:ring-primary" value={username} onChange={(event) => setUsername(event.target.value)} aria-invalid={errors.username !== undefined} /></label>
            {errors.username !== undefined && <p className="text-body-sm text-error" role="alert">{errors.username}</p>}
            <label className="block text-body-sm font-semibold text-on-surface">{t('account.displayName')}<input className="mt-1 w-full rounded-xl bg-surface-container-high px-4 py-2 outline-none focus:ring-2 focus:ring-primary" value={displayName} onChange={(event) => setDisplayName(event.target.value)} aria-invalid={errors.displayName !== undefined} /></label>
            {errors.displayName !== undefined && <p className="text-body-sm text-error" role="alert">{errors.displayName}</p>}
            <label className="block text-body-sm font-semibold text-on-surface">{t('account.password')}<input className="mt-1 w-full rounded-xl bg-surface-container-high px-4 py-2 outline-none focus:ring-2 focus:ring-primary" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} aria-invalid={errors.password !== undefined} /></label>
            {errors.password !== undefined && <p className="text-body-sm text-error" role="alert">{errors.password}</p>}
            <label className="block text-body-sm font-semibold text-on-surface">{t('account.roles')}<input className="mt-1 w-full rounded-xl bg-surface-container-high px-4 py-2 outline-none focus:ring-2 focus:ring-primary" value={roles} onChange={(event) => setRoles(event.target.value)} aria-invalid={errors.roles !== undefined} /></label>
            {errors.roles !== undefined && <p className="text-body-sm text-error" role="alert">{errors.roles}</p>}
            {errors.form !== undefined && <p className="text-body-sm text-error" role="alert">{errors.form}</p>}
            {accountCreated !== null && <p className="text-body-sm text-primary" role="status">{t('account.accountCreated', { username: accountCreated })}</p>}
            <button className="rounded-xl bg-secondary px-4 py-2 text-title-sm text-on-secondary disabled:opacity-50" type="submit" disabled={busy === 'account'}>{t('account.createAccountSubmit')}</button>
          </form>}
        </section>
      </div>
    </main>
  );
}
