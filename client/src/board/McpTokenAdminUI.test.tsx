// UI tests for MCP token administration (Task 9.6)
// Validates: Requirements 4.2, 5.6, 11.1, 11.3, 11.6, 11.7

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render as baseRender, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import type {
  AdminCreateMcpTokenInput,
  AdminMcpToken,
  AdminMcpTokenCreateResponse,
  AdminUpdateMcpTokenInput,
  ApiClient,
  PaginatedResponse,
} from '../api/client.js';
import { McpTokenAdminUI, SCOPE_PRESETS } from './McpTokenAdminUI.js';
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

function makeToken(overrides: Partial<AdminMcpToken> = {}): AdminMcpToken {
  return {
    id: 'tok-abc123def456',
    displayName: 'CI Agent Token',
    ownerType: 'agent',
    ownerUserId: null,
    ownerAgentId: 'agent-42',
    scope: { projectIds: ['proj-1'], permissions: ['project:read', 'task:write'] },
    createdAt: '2025-06-01T10:00:00Z',
    expiresAt: '2026-06-01T10:00:00Z',
    revokedAt: null,
    revokedBy: null,
    lastUsedAt: '2025-06-15T08:30:00Z',
    ...overrides,
  };
}

function makeRevokedToken(): AdminMcpToken {
  return makeToken({
    id: 'tok-revoked999',
    displayName: 'Old Token',
    revokedAt: '2025-05-20T12:00:00Z',
    revokedBy: 'admin-1',
    lastUsedAt: null,
  });
}

function makeCreateResponse(token: AdminMcpToken): AdminMcpTokenCreateResponse {
  return { ...token, plaintext: 'mcp_live_supersecretplaintextvalue123' };
}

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
    adminListMcpTokens: vi.fn(async (): Promise<PaginatedResponse<AdminMcpToken>> => ({
      items: [makeToken(), makeRevokedToken()],
      total: 2,
      page: 1,
      pageSize: 20,
    })),
    adminCreateMcpToken: vi.fn(async (_input: AdminCreateMcpTokenInput): Promise<AdminMcpTokenCreateResponse> =>
      makeCreateResponse(makeToken({ id: 'tok-new123' })),
    ),
    adminRotateMcpToken: vi.fn(async (_id: string): Promise<AdminMcpTokenCreateResponse> =>
      makeCreateResponse(makeToken({ id: 'tok-abc123def456' })),
    ),
    adminUpdateMcpToken: vi.fn(async (_id: string, _input: AdminUpdateMcpTokenInput): Promise<AdminMcpToken> =>
      makeToken({ displayName: 'Updated Name' }),
    ),
    adminRevokeMcpToken: vi.fn(async (_id: string): Promise<AdminMcpToken> =>
      makeToken({ revokedAt: '2025-07-01T00:00:00Z', revokedBy: 'admin-1' }),
    ),
    ...overrides,
  } as ApiClient;
}

// ---------------------------------------------------------------------------
// Requirement 11.1: Token table renders required fields
// ---------------------------------------------------------------------------

describe('McpTokenAdminUI — required token fields (Req 11.1)', () => {
  it('renders token table with id, display name, owner, scope, created, expires, revocation status, and last-used', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));

    const rows = screen.getAllByTestId('token-row');
    const firstRow = rows[0];

    // ID (truncated)
    expect(within(firstRow).getByTestId('token-id')).toHaveTextContent('tok-abc1');
    // Display name
    expect(within(firstRow).getByTestId('token-display-name')).toHaveTextContent('CI Agent Token');
    // Owner
    expect(within(firstRow).getByTestId('token-owner')).toHaveTextContent('agent');
    expect(within(firstRow).getByTestId('token-owner')).toHaveTextContent('agent-42');
    // Scope
    expect(within(firstRow).getByTestId('token-scope')).toHaveTextContent('project:read, task:write');
    // Created
    expect(within(firstRow).getByTestId('token-created-at')).toHaveTextContent('2025-06-01 10:00');
    // Expires
    expect(within(firstRow).getByTestId('token-expires-at')).toHaveTextContent('2026-06-01 10:00');
    // Revocation status
    expect(within(firstRow).getByTestId('token-revocation-status')).toHaveTextContent('Đang hoạt động');
    // Last used
    expect(within(firstRow).getByTestId('token-last-used')).toHaveTextContent('2025-06-15 08:30');
  });

  it('displays revoked status for revoked tokens', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));

    const rows = screen.getAllByTestId('token-row');
    const revokedRow = rows[1];
    expect(within(revokedRow).getByTestId('token-revocation-status')).toHaveTextContent('Đã thu hồi');
  });

  it('displays "Never" when lastUsedAt is null', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));

    const rows = screen.getAllByTestId('token-row');
    const revokedRow = rows[1];
    expect(within(revokedRow).getByTestId('token-last-used')).toHaveTextContent('Không bao giờ');
  });

  it('displays dash when expiresAt is null', async () => {
    const client = mockClient({
      adminListMcpTokens: vi.fn(async () => ({
        items: [makeToken({ expiresAt: null })],
        total: 1,
        page: 1,
        pageSize: 20,
      })),
    });
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(1));
    expect(screen.getByTestId('token-expires-at')).toHaveTextContent('—');
  });
});

// ---------------------------------------------------------------------------
// Requirement 5.6: Scope presets
// ---------------------------------------------------------------------------

describe('McpTokenAdminUI — scope presets (Req 5.6)', () => {
  it('renders scope preset buttons in create form', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getByTestId('mcp-token-admin-ui')).toBeInTheDocument());

    // Open create form
    fireEvent.click(screen.getByRole('button', { name: 'Tạo token' }));

    const selector = screen.getByTestId('scope-preset-selector');
    expect(selector).toBeInTheDocument();

    // All presets are rendered (labels are localized to Vietnamese under 'vi')
    const presetLabelVi: Record<string, string> = {
      'read-only': 'Chỉ đọc',
      'task-write': 'Ghi công việc',
      'admin-token-management': 'Quản trị token',
    };
    for (const preset of SCOPE_PRESETS) {
      expect(within(selector).getByText(presetLabelVi[preset.key])).toBeInTheDocument();
    }
  });

  it('clicking a scope preset sets aria-pressed to true', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getByTestId('mcp-token-admin-ui')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Tạo token' }));

    const taskWriteButton = screen.getByRole('button', { name: 'Ghi công việc' });
    fireEvent.click(taskWriteButton);
    expect(taskWriteButton).toHaveAttribute('aria-pressed', 'true');
  });
});

// ---------------------------------------------------------------------------
// Requirements 4.2, 11.3, 11.6: Create/rotate plaintext display exactly once
// ---------------------------------------------------------------------------

describe('McpTokenAdminUI — plaintext display exactly once (Req 4.2, 11.3, 11.6)', () => {
  it('displays plaintext token after successful creation', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getByTestId('mcp-token-admin-ui')).toBeInTheDocument());

    // Open and submit create form
    fireEvent.click(screen.getByRole('button', { name: 'Tạo token' }));
    fireEvent.change(screen.getByLabelText('Tên hiển thị token'), { target: { value: 'New Token' } });
    fireEvent.change(screen.getByLabelText('ID chủ sở hữu'), { target: { value: 'user-1' } });
    fireEvent.change(screen.getByLabelText('ID dự án'), { target: { value: 'proj-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo token' }));

    // Plaintext is displayed
    await waitFor(() => expect(screen.getByTestId('plaintext-display')).toBeInTheDocument());
    expect(screen.getByTestId('plaintext-value')).toHaveTextContent('mcp_live_supersecretplaintextvalue123');
  });

  it('displays plaintext token after successful rotation', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));

    // Click rotate on the first (active) token
    fireEvent.click(screen.getByLabelText('Xoay vòng token CI Agent Token'));

    // Plaintext is displayed
    await waitFor(() => expect(screen.getByTestId('plaintext-display')).toBeInTheDocument());
    expect(screen.getByTestId('plaintext-value')).toHaveTextContent('mcp_live_supersecretplaintextvalue123');
  });

  it('plaintext is hidden after dismissing via "I have saved the token" button', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));

    // Rotate to get plaintext
    fireEvent.click(screen.getByLabelText('Xoay vòng token CI Agent Token'));
    await waitFor(() => expect(screen.getByTestId('plaintext-display')).toBeInTheDocument());

    // Dismiss
    fireEvent.click(screen.getByRole('button', { name: 'Tôi đã lưu token' }));

    // Plaintext is gone
    expect(screen.queryByTestId('plaintext-display')).not.toBeInTheDocument();
    expect(screen.queryByTestId('plaintext-value')).not.toBeInTheDocument();
  });

  it('plaintext is not shown again after dismissal even when tokens reload', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));

    // Create token to get plaintext
    fireEvent.click(screen.getByRole('button', { name: 'Tạo token' }));
    fireEvent.change(screen.getByLabelText('Tên hiển thị token'), { target: { value: 'Temp' } });
    fireEvent.change(screen.getByLabelText('ID chủ sở hữu'), { target: { value: 'user-1' } });
    fireEvent.change(screen.getByLabelText('ID dự án'), { target: { value: 'proj-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo token' }));

    await waitFor(() => expect(screen.getByTestId('plaintext-display')).toBeInTheDocument());

    // Dismiss
    fireEvent.click(screen.getByRole('button', { name: 'Tôi đã lưu token' }));
    expect(screen.queryByTestId('plaintext-display')).not.toBeInTheDocument();

    // Token list is still visible with no plaintext
    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));
    expect(screen.queryByText('mcp_live_supersecretplaintextvalue123')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Requirement 11.7: No plaintext in list/detail/update/revoke views
// ---------------------------------------------------------------------------

describe('McpTokenAdminUI — no plaintext in list/detail/update/revoke (Req 11.7)', () => {
  it('token list view never contains plaintext token values', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));

    // No plaintext value anywhere in the token list
    expect(screen.queryByTestId('plaintext-display')).not.toBeInTheDocument();
    expect(screen.queryByTestId('plaintext-value')).not.toBeInTheDocument();
    expect(screen.queryByText('mcp_live_supersecretplaintextvalue123')).not.toBeInTheDocument();
  });

  it('update form does not display plaintext token', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));

    // Open edit form for active token
    fireEvent.click(screen.getByLabelText('Sửa token CI Agent Token'));

    await waitFor(() => expect(screen.getByTestId('update-token-form')).toBeInTheDocument());

    // No plaintext in update form
    expect(screen.queryByTestId('plaintext-display')).not.toBeInTheDocument();
    expect(screen.queryByTestId('plaintext-value')).not.toBeInTheDocument();
  });

  it('update submission does not expose plaintext token', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));

    // Open edit form and submit
    fireEvent.click(screen.getByLabelText('Sửa token CI Agent Token'));
    await waitFor(() => expect(screen.getByTestId('update-token-form')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('Tên hiển thị token'), { target: { value: 'Updated Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => expect(screen.queryByTestId('update-token-form')).not.toBeInTheDocument());

    // No plaintext shown after update
    expect(screen.queryByTestId('plaintext-display')).not.toBeInTheDocument();
    expect(screen.queryByTestId('plaintext-value')).not.toBeInTheDocument();
  });

  it('revoke action does not display plaintext token', async () => {
    const client = mockClient();
    render(<McpTokenAdminUI client={client} />);

    await waitFor(() => expect(screen.getAllByTestId('token-row')).toHaveLength(2));

    // Click revoke
    fireEvent.click(screen.getByLabelText('Thu hồi token CI Agent Token'));

    // Wait for reload
    await waitFor(() => expect(client.adminRevokeMcpToken).toHaveBeenCalled());

    // No plaintext exposed
    expect(screen.queryByTestId('plaintext-display')).not.toBeInTheDocument();
    expect(screen.queryByTestId('plaintext-value')).not.toBeInTheDocument();
  });
});
