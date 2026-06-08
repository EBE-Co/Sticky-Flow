import { describe, it, expect, vi } from 'vitest';
import { render as baseRender, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import type { ChangeLogEntry, Note, Tag, Task } from '@kanban/domain';
import { validationError } from '@kanban/domain';
import { TaskDetailPanel } from './TaskDetailPanel.js';
import type { ApiClient, AuthStatus } from '../api/client.js';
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

const USER = { id: 'u1', username: 'alice', displayName: 'Alice' };

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'Research Phase',
    description: 'Analyze competitor boards.',
    category: 'RESEARCH',
    assignee: null,
    creator: { id: 'c1', displayName: 'Cora Creator', type: 'user' },
    status: 'todo',
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T08:30:00Z',
    updatedAt: '2024-01-02T00:00:00Z',
    ...overrides,
  };
}

/** Build a fake ApiClient with overridable methods; changelog empty by default. */
function fakeClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const authed: AuthStatus = { authenticated: true, user: USER };
  return {
    getAuthStatus: vi.fn(async () => authed),
    login: vi.fn(async () => USER),
    logout: vi.fn(async () => undefined),
    listColumns: vi.fn(async () => []),
    listTasks: vi.fn(async () => []),
    listTags: vi.fn(async (): Promise<Tag[]> => []),
    moveTask: vi.fn(async () => {
      throw new Error('moveTask not stubbed');
    }),
    addNote: vi.fn(async () => {
      throw new Error('addNote not stubbed');
    }),
    getChangeLog: vi.fn(async (): Promise<ChangeLogEntry[]> => []),
    ...overrides,
  };
}

describe('<TaskDetailPanel>', () => {
  it('shows the Creator (name + type) and the created date (Req 13.1)', async () => {
    const client = fakeClient();
    render(<TaskDetailPanel task={makeTask()} client={client} onClose={vi.fn()} />);

    expect(screen.getByTestId('detail-creator')).toHaveTextContent('Cora Creator');
    expect(screen.getByTestId('detail-creator')).toHaveTextContent('Người dùng');
    expect(screen.getByTestId('detail-created')).toHaveTextContent('2024-01-01');
  });

  it('renders subtasks with their statuses and notes with author + timestamp (Req 13.1)', async () => {
    const notes: Note[] = [
      {
        id: 'n1',
        content: 'Existing note',
        authorId: 'u9',
        authorName: 'Nina Note',
        createdAt: '2024-01-02T09:15:00Z',
      },
    ];
    const task = makeTask({
      subtasks: [
        { id: 's1', title: 'Gather data', status: 'doing' },
        { id: 's2', title: 'Write summary', status: 'not done' },
      ],
      notes,
    });
    const client = fakeClient();
    render(<TaskDetailPanel task={task} client={client} onClose={vi.fn()} />);

    const rows = screen.getAllByTestId('detail-subtask-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('data-status', 'doing');
    // Each row exposes a checkbox control reflecting its done state.
    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes).toHaveLength(2);
    expect(screen.getByText('Gather data')).toBeInTheDocument();

    expect(screen.getByText('Existing note')).toBeInTheDocument();
    expect(screen.getByText(/Nina Note/)).toBeInTheDocument();
  });

  it('shows empty indicators for subtasks, notes and history (Req 13.2, 13.3, 22.4)', async () => {
    const client = fakeClient();
    render(<TaskDetailPanel task={makeTask()} client={client} onClose={vi.fn()} />);

    expect(screen.getByTestId('detail-subtasks-empty')).toHaveTextContent('Chưa có công việc con');
    expect(screen.getByTestId('detail-notes-empty')).toHaveTextContent('Chưa có ghi chú');
    // Change history is collapsed by default (Bug 5); expand it to see the
    // empty-history indicator (Req 22.4).
    fireEvent.click(screen.getByTestId('detail-changelog-toggle'));
    expect(await screen.findByTestId('changelog-empty')).toHaveTextContent(
      'Chưa có lịch sử thay đổi',
    );
  });

  it('adds a note on submit and shows it in the list (Req 13.4, 13.6)', async () => {
    const created: Note = {
      id: 'n-new',
      content: 'A brand new note',
      authorId: 'u1',
      authorName: 'Alice',
      createdAt: '2024-01-05T12:00:00Z',
    };
    const addNote = vi.fn(async () => created);
    const client = fakeClient({ addNote });
    render(<TaskDetailPanel task={makeTask()} client={client} onClose={vi.fn()} />);

    fireEvent.change(screen.getByTestId('add-note-input'), {
      target: { value: '  A brand new note  ' },
    });
    fireEvent.submit(screen.getByTestId('add-note-form'));

    await waitFor(() => expect(screen.getByText('A brand new note')).toBeInTheDocument());
    // Content is trimmed before being sent (Req 13.4).
    expect(addNote).toHaveBeenCalledWith('t1', 'A brand new note');
    // The empty-notes indicator is replaced by the real list.
    expect(screen.queryByTestId('detail-notes-empty')).not.toBeInTheDocument();
  });

  it('rejects empty/whitespace content without calling the API (Req 13.5)', async () => {
    const addNote = vi.fn(async () => {
      throw new Error('should not be called');
    });
    const client = fakeClient({ addNote });
    render(<TaskDetailPanel task={makeTask()} client={client} onClose={vi.fn()} />);

    fireEvent.change(screen.getByTestId('add-note-input'), { target: { value: '   ' } });
    fireEvent.submit(screen.getByTestId('add-note-form'));

    expect(await screen.findByTestId('add-note-error')).toHaveTextContent(
      'Vui lòng nhập nội dung ghi chú.',
    );
    expect(addNote).not.toHaveBeenCalled();
  });

  it('surfaces an API error when adding a note fails', async () => {
    const addNote = vi.fn(async () => {
      throw validationError('Ghi chú không hợp lệ.', 'content');
    });
    const client = fakeClient({ addNote });
    render(<TaskDetailPanel task={makeTask()} client={client} onClose={vi.fn()} />);

    fireEvent.change(screen.getByTestId('add-note-input'), { target: { value: 'Valid text' } });
    fireEvent.submit(screen.getByTestId('add-note-form'));

    expect(await screen.findByTestId('add-note-error')).toHaveTextContent('Ghi chú không hợp lệ.');
  });

  it('does not mutate Task data when closed via the close button (Req 13.7)', async () => {
    const onClose = vi.fn();
    const client = fakeClient();
    const task = makeTask();
    const snapshot = structuredClone(task);
    render(<TaskDetailPanel task={task} client={client} onClose={onClose} />);

    fireEvent.click(screen.getByTestId('detail-close'));

    expect(onClose).toHaveBeenCalledOnce();
    // No write methods were invoked and the Task object is untouched.
    expect(client.addNote).not.toHaveBeenCalled();
    expect(client.moveTask).not.toHaveBeenCalled();
    expect(task).toEqual(snapshot);
  });

  it('closes when the backdrop is clicked without mutating data (Req 13.7)', async () => {
    const onClose = vi.fn();
    const client = fakeClient();
    render(<TaskDetailPanel task={makeTask()} client={client} onClose={onClose} />);

    fireEvent.click(screen.getByTestId('task-detail-backdrop'));

    expect(onClose).toHaveBeenCalledOnce();
    expect(client.addNote).not.toHaveBeenCalled();
  });
});
