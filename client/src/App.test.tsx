import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { App } from './App.js';
import type { ApiClient, AuthStatus, SessionUser } from './api/client.js';
import { authFailed } from '@kanban/domain';

const USER: SessionUser = { id: 'u1', username: 'alice', displayName: 'Alice' };

/** Build a fake ApiClient with overridable methods for each test. */
function fakeClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const unauthenticated: AuthStatus = { authenticated: false, user: null };
  return {
    getAuthStatus: vi.fn(async () => unauthenticated),
    login: vi.fn(async () => USER),
    logout: vi.fn(async () => undefined),
    listColumns: vi.fn(async () => []),
    listTasks: vi.fn(async () => []),
    listTags: vi.fn(async () => []),
    moveTask: vi.fn(async () => {
      throw new Error('moveTask not stubbed');
    }),
    addNote: vi.fn(async () => {
      throw new Error('addNote not stubbed');
    }),
    getChangeLog: vi.fn(async () => []),
    ...overrides,
  };
}

describe('<App> route protection (Req 12.8)', () => {
  it('shows the login screen and NOT the board/tasks when unauthenticated', async () => {
    const client = fakeClient({
      getAuthStatus: vi.fn(async () => ({ authenticated: false, user: null })),
    });

    render(<App client={client} />);

    // Login form appears.
    expect(await screen.findByLabelText('Tên đăng nhập')).toBeInTheDocument();
    expect(screen.getByLabelText('Mật khẩu')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Đăng nhập' })).toBeInTheDocument();

    // The authenticated board (and its logout) is NOT shown.
    expect(screen.queryByRole('button', { name: 'Đăng xuất' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('board-area')).not.toBeInTheDocument();

    // No board data was fetched while unauthenticated.
    expect(client.listTasks).not.toHaveBeenCalled();
    expect(client.listColumns).not.toHaveBeenCalled();
  });

  it('renders the board shell when the session is already authenticated', async () => {
    const client = fakeClient({
      getAuthStatus: vi.fn(async () => ({ authenticated: true, user: USER })),
    });

    render(<App client={client} />);

    expect(await screen.findByTestId('board-area')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Đăng xuất' })).toBeInTheDocument();
    // Login form is gone once authenticated.
    expect(screen.queryByLabelText('Mật khẩu')).not.toBeInTheDocument();
  });

  it('treats an auth-status failure as unauthenticated (Req 12.6)', async () => {
    const client = fakeClient({
      getAuthStatus: vi.fn(async () => {
        throw authFailed();
      }),
    });

    render(<App client={client} />);

    expect(await screen.findByLabelText('Tên đăng nhập')).toBeInTheDocument();
    expect(screen.queryByTestId('board-area')).not.toBeInTheDocument();
  });

  it('logs in via the form and reveals the board', async () => {
    const client = fakeClient({
      getAuthStatus: vi.fn(async () => ({ authenticated: false, user: null })),
      login: vi.fn(async () => USER),
    });

    render(<App client={client} />);

    fireEvent.change(await screen.findByLabelText('Tên đăng nhập'), {
      target: { value: 'alice' },
    });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    expect(await screen.findByTestId('board-area')).toBeInTheDocument();
    expect(client.login).toHaveBeenCalledWith('alice', 'secret');
  });

  it('shows a generic error on failed login without revealing the field (Req 12.3)', async () => {
    const client = fakeClient({
      getAuthStatus: vi.fn(async () => ({ authenticated: false, user: null })),
      login: vi.fn(async () => {
        throw authFailed();
      }),
    });

    render(<App client={client} />);

    fireEvent.change(await screen.findByLabelText('Tên đăng nhập'), {
      target: { value: 'alice' },
    });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Tên đăng nhập hoặc mật khẩu không đúng.');
    // Still on the login screen; board not shown.
    expect(screen.queryByTestId('board-area')).not.toBeInTheDocument();
  });

  it('logs out and returns to the login screen (Req 12.7)', async () => {
    const client = fakeClient({
      getAuthStatus: vi.fn(async () => ({ authenticated: true, user: USER })),
    });

    render(<App client={client} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Đăng xuất' }));

    expect(await screen.findByLabelText('Tên đăng nhập')).toBeInTheDocument();
    expect(client.logout).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByTestId('board-area')).not.toBeInTheDocument());
  });
});
