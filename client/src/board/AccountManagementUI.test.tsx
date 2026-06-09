// UI tests for AccountManagementUI – verifies required columns, admin-only
// actions, create/update/disable/delete flows, validation errors, and
// disabled-user visual distinction.
// Validates: Requirements 6.1, 6.8, 14.7

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render as baseRender, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import type {
  ApiClient,
  AdminUser,
  AdminRole,
  PaginatedResponse,
} from '../api/client.js';
import { AccountManagementUI } from './AccountManagementUI.js';
import { I18nProvider } from '../i18n/index.js';

/** Render wrapped in the i18n provider (Vietnamese default; admin strings are shared). */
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const roles: AdminRole[] = [
  { id: 'r1', key: 'admin', name: 'Admin', description: 'Administrator', editable: false, permissions: ['user:manage'] },
  { id: 'r2', key: 'member', name: 'Member', description: 'Standard member', editable: true, permissions: ['project:read'] },
];

function makeUser(overrides: Partial<AdminUser> = {}): AdminUser {
  return {
    id: 'u1',
    username: 'alice',
    email: 'alice@example.com',
    displayName: 'Alice Doe',
    roles: [{ id: 'r1', key: 'admin', name: 'Admin' }],
    status: 'active',
    createdAt: '2024-01-15T10:00:00Z',
    updatedAt: '2024-01-15T10:00:00Z',
    lastLoginAt: '2024-06-01T08:30:00Z',
    ...overrides,
  };
}

const activeUser = makeUser();
const disabledUser = makeUser({
  id: 'u2',
  username: 'bob',
  email: 'bob@example.com',
  displayName: 'Bob Smith',
  status: 'disabled',
  lastLoginAt: null,
});

function mockClient(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    login: vi.fn(),
    logout: vi.fn(),
    getAuthStatus: vi.fn(),
    listColumns: vi.fn(),
    listTasks: vi.fn(),
    listTags: vi.fn(),
    moveTask: vi.fn(),
    addNote: vi.fn(),
    getChangeLog: vi.fn(),
    adminListUsers: vi.fn(async (): Promise<PaginatedResponse<AdminUser>> => ({
      items: [activeUser, disabledUser],
      total: 2,
      page: 1,
      pageSize: 10,
    })),
    adminListRoles: vi.fn(async () => roles),
    adminCreateUser: vi.fn(async () => makeUser({ id: 'u3', username: 'newuser' })),
    adminUpdateUser: vi.fn(async () => makeUser({ displayName: 'Updated Name' })),
    adminDisableUser: vi.fn(async () => makeUser({ status: 'disabled' })),
    adminEnableUser: vi.fn(async () => makeUser({ status: 'active' })),
    adminDeleteUser: vi.fn(async () => undefined),
    adminResetPassword: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as ApiClient;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('<AccountManagementUI>', () => {
  beforeEach(() => {
    // Stub window.confirm to auto-confirm
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  // -------------------------------------------------------------------------
  // Requirement 6.1: Required columns render
  // -------------------------------------------------------------------------

  describe('user table columns (Req 6.1)', () => {
    it('renders all required column headers', async () => {
      render(<AccountManagementUI client={mockClient()} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      const table = screen.getByRole('table', { name: 'Tài khoản người dùng' });
      const headers = within(table).getAllByRole('columnheader');
      const headerTexts = headers.map((h) => h.textContent);

      expect(headerTexts).toContain('Tên đăng nhập');
      expect(headerTexts).toContain('Email');
      expect(headerTexts).toContain('Tên hiển thị');
      expect(headerTexts).toContain('Role');
      expect(headerTexts).toContain('Trạng thái');
      expect(headerTexts).toContain('Ngày tạo');
      expect(headerTexts).toContain('Đăng nhập cuối');
      expect(headerTexts).toContain('Thao tác');
    });

    it('renders user data in the correct columns', async () => {
      render(<AccountManagementUI client={mockClient()} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      // Active user fields — scope to Alice's row since both mock users share
      // the Admin role and created timestamp, so unscoped queries are ambiguous.
      const aliceRow = screen.getByTestId('user-row-u1');
      expect(within(aliceRow).getByText('alice')).toBeInTheDocument();
      expect(within(aliceRow).getByText('alice@example.com')).toBeInTheDocument();
      expect(within(aliceRow).getByText('Alice Doe')).toBeInTheDocument();
      expect(within(aliceRow).getByText('Admin')).toBeInTheDocument();
      // Formatted timestamps
      expect(within(aliceRow).getByText('2024-01-15 10:00')).toBeInTheDocument();
      expect(within(aliceRow).getByText('2024-06-01 08:30')).toBeInTheDocument();
    });

    it('shows dash for null lastLoginAt', async () => {
      render(<AccountManagementUI client={mockClient()} />);
      await waitFor(() => expect(screen.getByText('bob')).toBeInTheDocument());

      const row = screen.getByTestId('user-row-u2');
      // Last login column shows '—' for null
      expect(within(row).getByText('—')).toBeInTheDocument();
    });
  });

  // -------------------------------------------------------------------------
  // Requirement 14.7: Disabled-user visual distinction
  // -------------------------------------------------------------------------

  describe('disabled-user visual distinction (Req 14.7)', () => {
    it('renders disabled users with aria-disabled and reduced opacity', async () => {
      render(<AccountManagementUI client={mockClient()} />);
      await waitFor(() => expect(screen.getByText('bob')).toBeInTheDocument());

      const disabledRow = screen.getByTestId('user-row-u2');
      expect(disabledRow).toHaveAttribute('aria-disabled', 'true');
      expect(disabledRow.className).toContain('opacity-60');
    });

    it('renders "Disabled" status badge with appropriate aria-label', async () => {
      render(<AccountManagementUI client={mockClient()} />);
      await waitFor(() => expect(screen.getByText('bob')).toBeInTheDocument());

      const badge = screen.getByLabelText('Tài khoản bị vô hiệu hóa');
      expect(badge).toBeInTheDocument();
      expect(badge.textContent).toBe('Vô hiệu hóa');
    });

    it('renders "Active" status badge for active users', async () => {
      render(<AccountManagementUI client={mockClient()} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      const badge = screen.getByLabelText('Tài khoản đang hoạt động');
      expect(badge).toBeInTheDocument();
      expect(badge.textContent).toBe('Đang hoạt động');
    });
  });

  // -------------------------------------------------------------------------
  // Requirement 6.8: Admin-only actions (create, update, disable, delete)
  // -------------------------------------------------------------------------

  describe('admin-only actions (Req 6.8)', () => {
    it('shows Create user button', async () => {
      render(<AccountManagementUI client={mockClient()} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      expect(screen.getByTestId('create-user-btn')).toBeInTheDocument();
    });

    it('shows View, Edit, Disable, Reset PW, and Delete buttons for active users', async () => {
      render(<AccountManagementUI client={mockClient()} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      const row = screen.getByTestId('user-row-u1');
      expect(within(row).getByLabelText('Xem alice')).toBeInTheDocument();
      expect(within(row).getByLabelText('Sửa alice')).toBeInTheDocument();
      expect(within(row).getByLabelText('Vô hiệu hóa alice')).toBeInTheDocument();
      expect(within(row).getByLabelText('Đặt lại mật khẩu cho alice')).toBeInTheDocument();
      expect(within(row).getByLabelText('Xóa alice')).toBeInTheDocument();
    });

    it('shows Enable button for disabled users instead of Disable', async () => {
      render(<AccountManagementUI client={mockClient()} />);
      await waitFor(() => expect(screen.getByText('bob')).toBeInTheDocument());

      const row = screen.getByTestId('user-row-u2');
      expect(within(row).getByLabelText('Kích hoạt bob')).toBeInTheDocument();
      expect(within(row).queryByLabelText('Vô hiệu hóa bob')).not.toBeInTheDocument();
    });
  });

  // -------------------------------------------------------------------------
  // Create user flow
  // -------------------------------------------------------------------------

  describe('create user flow', () => {
    it('opens create modal and submits valid data', async () => {
      const client = mockClient();
      render(<AccountManagementUI client={client} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('create-user-btn'));
      await waitFor(() => expect(screen.getByRole('dialog', { name: /tạo người dùng/i })).toBeInTheDocument());

      fireEvent.change(screen.getByTestId('create-username'), { target: { value: 'newuser' } });
      fireEvent.change(screen.getByTestId('create-email'), { target: { value: 'new@test.com' } });
      fireEvent.change(screen.getByTestId('create-displayname'), { target: { value: 'New User' } });
      fireEvent.change(screen.getByTestId('create-password'), { target: { value: 'SecurePass123' } });

      // Select admin role
      const roleCheckbox = screen.getByLabelText('Admin');
      fireEvent.click(roleCheckbox);

      fireEvent.click(screen.getByTestId('create-submit'));

      await waitFor(() => {
        expect(client.adminCreateUser).toHaveBeenCalledWith({
          username: 'newuser',
          email: 'new@test.com',
          displayName: 'New User',
          password: 'SecurePass123',
          roleIds: ['r1'],
        });
      });
    });

    it('displays validation error from API on create failure', async () => {
      const client = mockClient({
        adminCreateUser: vi.fn(async () => { throw new Error('Username already exists'); }),
      });
      render(<AccountManagementUI client={client} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('create-user-btn'));
      await waitFor(() => expect(screen.getByRole('dialog', { name: /tạo người dùng/i })).toBeInTheDocument());

      fireEvent.change(screen.getByTestId('create-username'), { target: { value: 'alice' } });
      fireEvent.change(screen.getByTestId('create-email'), { target: { value: 'dup@test.com' } });
      fireEvent.change(screen.getByTestId('create-displayname'), { target: { value: 'Dup' } });
      fireEvent.change(screen.getByTestId('create-password'), { target: { value: 'pass12345' } });
      fireEvent.click(screen.getByTestId('create-submit'));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Username already exists');
      });
    });
  });

  // -------------------------------------------------------------------------
  // Update user flow
  // -------------------------------------------------------------------------

  describe('update user flow', () => {
    it('opens edit modal and submits updated fields', async () => {
      const client = mockClient();
      render(<AccountManagementUI client={client} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      fireEvent.click(screen.getByLabelText('Sửa alice'));
      await waitFor(() => expect(screen.getByRole('dialog', { name: /sửa người dùng/i })).toBeInTheDocument());

      fireEvent.change(screen.getByTestId('edit-displayname'), { target: { value: 'Alice Updated' } });
      fireEvent.click(screen.getByTestId('edit-submit'));

      await waitFor(() => {
        expect(client.adminUpdateUser).toHaveBeenCalledWith('u1', expect.objectContaining({
          displayName: 'Alice Updated',
        }));
      });
    });

    it('displays error on update failure', async () => {
      const client = mockClient({
        adminUpdateUser: vi.fn(async () => { throw new Error('Email already exists'); }),
      });
      render(<AccountManagementUI client={client} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      fireEvent.click(screen.getByLabelText('Sửa alice'));
      await waitFor(() => expect(screen.getByRole('dialog', { name: /sửa người dùng/i })).toBeInTheDocument());

      fireEvent.change(screen.getByTestId('edit-email'), { target: { value: 'taken@test.com' } });
      fireEvent.click(screen.getByTestId('edit-submit'));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Email already exists');
      });
    });
  });

  // -------------------------------------------------------------------------
  // Disable user flow
  // -------------------------------------------------------------------------

  describe('disable user flow', () => {
    it('calls adminDisableUser when Disable button is clicked', async () => {
      const client = mockClient();
      render(<AccountManagementUI client={client} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      fireEvent.click(screen.getByLabelText('Vô hiệu hóa alice'));

      await waitFor(() => {
        expect(client.adminDisableUser).toHaveBeenCalledWith('u1');
      });
    });

    it('calls adminEnableUser when Enable button is clicked', async () => {
      const client = mockClient();
      render(<AccountManagementUI client={client} />);
      await waitFor(() => expect(screen.getByText('bob')).toBeInTheDocument());

      fireEvent.click(screen.getByLabelText('Kích hoạt bob'));

      await waitFor(() => {
        expect(client.adminEnableUser).toHaveBeenCalledWith('u2');
      });
    });
  });

  // -------------------------------------------------------------------------
  // Delete user flow
  // -------------------------------------------------------------------------

  describe('delete user flow', () => {
    it('calls adminDeleteUser and refreshes the list', async () => {
      const client = mockClient();
      render(<AccountManagementUI client={client} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      fireEvent.click(screen.getByLabelText('Xóa alice'));

      await waitFor(() => {
        expect(client.adminDeleteUser).toHaveBeenCalledWith('u1');
      });
      // After delete, list should be refreshed
      await waitFor(() => {
        // adminListUsers called initially + after delete
        expect(client.adminListUsers).toHaveBeenCalledTimes(2);
      });
    });

    it('does not delete when confirm is cancelled', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(false);
      const client = mockClient();
      render(<AccountManagementUI client={client} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      fireEvent.click(screen.getByLabelText('Xóa alice'));

      expect(client.adminDeleteUser).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Reset password flow
  // -------------------------------------------------------------------------

  describe('reset password flow', () => {
    it('opens reset password modal and submits new password', async () => {
      const client = mockClient();
      render(<AccountManagementUI client={client} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      fireEvent.click(screen.getByLabelText('Đặt lại mật khẩu cho alice'));
      await waitFor(() => expect(screen.getByRole('dialog', { name: /đặt lại mật khẩu/i })).toBeInTheDocument());

      fireEvent.change(screen.getByTestId('reset-password-input'), { target: { value: 'NewPass456' } });
      fireEvent.click(screen.getByTestId('reset-password-submit'));

      await waitFor(() => {
        expect(client.adminResetPassword).toHaveBeenCalledWith('u1', { newPassword: 'NewPass456' });
      });
    });

    it('displays error on reset password failure', async () => {
      const client = mockClient({
        adminResetPassword: vi.fn(async () => { throw new Error('Password too short'); }),
      });
      render(<AccountManagementUI client={client} />);
      await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

      fireEvent.click(screen.getByLabelText('Đặt lại mật khẩu cho alice'));
      await waitFor(() => expect(screen.getByRole('dialog', { name: /đặt lại mật khẩu/i })).toBeInTheDocument());

      fireEvent.change(screen.getByTestId('reset-password-input'), { target: { value: 'abc' } });
      fireEvent.click(screen.getByTestId('reset-password-submit'));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Password too short');
      });
    });
  });

  // -------------------------------------------------------------------------
  // Loading and error states
  // -------------------------------------------------------------------------

  describe('loading and error states', () => {
    it('shows loading state initially', () => {
      const client = mockClient({
        adminListUsers: vi.fn((): Promise<PaginatedResponse<AdminUser>> => new Promise(() => {})), // never resolves
      });
      render(<AccountManagementUI client={client} />);
      expect(screen.getByRole('status')).toHaveTextContent('Đang tải người dùng…');
    });

    it('shows error when adminListUsers is unavailable', async () => {
      const client = mockClient({ adminListUsers: undefined });
      render(<AccountManagementUI client={client} />);
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Chức năng quản lý người dùng chưa sẵn sàng.');
      });
    });

    it('shows error on fetch failure', async () => {
      const client = mockClient({
        adminListUsers: vi.fn(async () => { throw new Error('Network error'); }),
      });
      render(<AccountManagementUI client={client} />);
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Không thể tải danh sách người dùng.');
      });
    });
  });
});
