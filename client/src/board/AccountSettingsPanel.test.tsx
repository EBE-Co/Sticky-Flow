import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render as baseRender, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { duplicateName, validationError } from '@kanban/domain';
import type { ApiClient, CreatedAccount, RoleAwareSessionUser } from '../api/client.js';
import { AccountSettingsPanel } from './AccountSettingsPanel.js';
import { I18nProvider } from '../i18n/index.js';

/** Render wrapped in the i18n provider (Vietnamese default). */
function render(
  ui: ReactElement,
  options?: Parameters<typeof baseRender>[1],
): ReturnType<typeof baseRender> {
  return baseRender(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <I18nProvider defaultLocale="vi">{children}</I18nProvider>
    ),
    ...options,
  });
}

function client(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    login: vi.fn(), logout: vi.fn(), getAuthStatus: vi.fn(), listColumns: vi.fn(), listTasks: vi.fn(), listTags: vi.fn(), moveTask: vi.fn(), addNote: vi.fn(), getChangeLog: vi.fn(), ...overrides,
  } as ApiClient;
}

const admin: RoleAwareSessionUser = { id: 'u1', username: 'admin', displayName: 'Admin', roles: ['admin'], permissions: ['account:create'], isAdmin: true };
const user: RoleAwareSessionUser = { id: 'u2', username: 'bob', displayName: 'Bob', roles: ['user'], permissions: [], isAdmin: false };
const created: CreatedAccount = { id: 'u3', username: 'newuser', displayName: 'New User', roles: ['user'], permissions: [], isAdmin: false };

describe('<AccountSettingsPanel>', () => {
  it('submits password changes without rendering typed secrets', async () => {
    const changePassword = vi.fn(async () => undefined);
    render(<AccountSettingsPanel client={client({ changePassword })} user={user} />);
    fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), { target: { value: 'old-secret' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'new-secret-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
    await waitFor(() => expect(changePassword).toHaveBeenCalledWith({ currentPassword: 'old-secret', newPassword: 'new-secret-123' }));
    expect(screen.queryByText('old-secret')).not.toBeInTheDocument();
    expect(screen.queryByText('new-secret-123')).not.toBeInTheDocument();
  });

  it('shows field-specific validation feedback for invalid new passwords', async () => {
    const changePassword = vi.fn(async () => { throw validationError('Mật khẩu phải có ít nhất 8 ký tự.', 'newPassword'); });
    render(<AccountSettingsPanel client={client({ changePassword })} user={user} />);
    fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), { target: { value: 'old-secret' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
    expect(await screen.findByText('Mật khẩu phải có ít nhất 8 ký tự.')).toBeInTheDocument();
  });

  it('hides account creation form from non-admin users and never submits', () => {
    const createAccount = vi.fn(async () => created);
    render(<AccountSettingsPanel client={client({ createAccount })} user={user} />);
    expect(screen.getByText('Bạn không có quyền tạo tài khoản.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tạo tài khoản' })).not.toBeInTheDocument();
    expect(createAccount).not.toHaveBeenCalled();
  });

  it('allows admins to create accounts with roles', async () => {
    const createAccount = vi.fn(async () => created);
    render(<AccountSettingsPanel client={client({ createAccount })} user={admin} />);
    fireEvent.change(screen.getByLabelText('Tên đăng nhập duy nhất'), { target: { value: 'newuser' } });
    fireEvent.change(screen.getByLabelText('Tên hiển thị'), { target: { value: 'New User' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'password-123' } });
    fireEvent.change(screen.getByLabelText('Role (cách nhau bằng dấu phẩy)'), { target: { value: 'user, project-manager' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo tài khoản' }));
    await waitFor(() => expect(createAccount).toHaveBeenCalledWith({ username: 'newuser', displayName: 'New User', password: 'password-123', roles: ['user', 'project-manager'] }));
    expect(await screen.findByText('Đã tạo tài khoản newuser.')).toBeInTheDocument();
  });

  it('shows duplicate username feedback on the username field', async () => {
    const createAccount = vi.fn(async () => { throw duplicateName('Tên đăng nhập đã tồn tại.', 'username'); });
    render(<AccountSettingsPanel client={client({ createAccount })} user={admin} />);
    fireEvent.change(screen.getByLabelText('Tên đăng nhập duy nhất'), { target: { value: 'existing' } });
    fireEvent.change(screen.getByLabelText('Tên hiển thị'), { target: { value: 'Existing' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'password-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo tài khoản' }));
    expect(await screen.findByText('Tên đăng nhập đã tồn tại.')).toBeInTheDocument();
  });
});
