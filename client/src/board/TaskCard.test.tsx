import { describe, it, expect, vi } from 'vitest';
import { render as baseRender, screen, fireEvent } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import type { Task } from '@kanban/domain';
import { TaskCard } from './TaskCard.js';
import { I18nProvider } from '../i18n/index.js';
import viTranslations from '../i18n/locales/vi.json';

/** The unassigned indicator label as rendered in the default (vi) locale. */
const UNASSIGNED_LABEL = viTranslations['task.unassigned'];

/** Render a component tree wrapped in the i18n provider (Vietnamese default). */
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

/** Backwards-compatible alias used by existing tests. */
const renderWithI18n = render;

/** Build a Task with sensible defaults for card-render tests. */
function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'Research Phase',
    description: 'Analyze competitor boards.',
    category: 'RESEARCH',
    assignee: null,
    creator: { id: 'c1', displayName: 'Creator', type: 'user' },
    status: 'todo',
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('<TaskCard>', () => {
  it('shows "Chưa gán" when the task has no assignee (Req 1.4)', () => {
    renderWithI18n(<TaskCard task={makeTask({ assignee: null })} />);
    expect(screen.getByText(UNASSIGNED_LABEL)).toBeInTheDocument();
    expect(screen.getByTestId('assignee-unassigned')).toBeInTheDocument();
  });

  it('shows the assignee name (and not "Chưa gán") when assigned (Req 6.2)', () => {
    renderWithI18n(
      <TaskCard task={makeTask({ assignee: { id: 'u2', displayName: 'Bob' } })} />,
    );
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.queryByText(UNASSIGNED_LABEL)).not.toBeInTheDocument();
  });

  it('renders fields in the Req 1.3 order: title, progress, description, category, assignee, subtasks', () => {
    const task = makeTask({
      title: 'Ordered Task',
      description: 'A description',
      category: 'DESIGN',
      assignee: { id: 'u2', displayName: 'Bob' },
      subtasks: [{ id: 's1', title: 'Sub A', status: 'not done' }],
    });
    const { container } = renderWithI18n(<TaskCard task={task} />);

    // Collect the order in which the key markers appear in the DOM.
    const markers = [
      container.querySelector('h3'), // title
      container.querySelector('[data-testid="progress-bar"]'), // progress
      container.querySelector('[data-testid="task-description"]'), // description
      container.querySelector('[data-testid="task-category"]'), // category
      container.querySelector('[data-testid="assignee"]'), // assignee
      container.querySelector('[data-testid="subtask-list"]'), // subtasks
    ];

    // None are missing.
    markers.forEach((el) => expect(el).not.toBeNull());

    // Each marker appears before the next one in document order.
    for (let i = 0; i < markers.length - 1; i += 1) {
      const position = markers[i]!.compareDocumentPosition(markers[i + 1]!);
      // eslint-disable-next-line no-bitwise
      expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('renders an integer progress percentage from subtasks (Req 15.4)', () => {
    const task = makeTask({
      subtasks: [
        { id: 's1', title: 'A', status: 'done' },
        { id: 's2', title: 'B', status: 'not done' },
      ],
    });
    render(<TaskCard task={task} />);
    // mean(100, 0) = 50
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  });

  it('renders the waiting status icon when a subtask is waiting for input (Req 16.1)', () => {
    const task = makeTask({
      subtasks: [{ id: 's1', title: 'A', status: 'waiting for input' }],
    });
    render(<TaskCard task={task} />);
    expect(screen.getByTestId('title-icon-waiting')).toBeInTheDocument();
  });

  it('renders no status icon when there are no subtasks (Req 16.3)', () => {
    render(<TaskCard task={makeTask({ subtasks: [] })} />);
    expect(screen.queryByTestId('title-icon-waiting')).not.toBeInTheDocument();
    expect(screen.queryByTestId('title-icon-doing')).not.toBeInTheDocument();
    expect(screen.queryByTestId('title-icon-done')).not.toBeInTheDocument();
  });

  it('renders a chip for every tag (Req 23.11)', () => {
    const task = makeTask({
      tags: [
        { id: 'tag-bug', name: 'bug' },
        { id: 'tag-feat', name: 'feature' },
      ],
    });
    render(<TaskCard task={task} />);
    const chips = screen.getAllByTestId('tag-chip');
    expect(chips).toHaveLength(2);
    expect(screen.getByText('#bug')).toBeInTheDocument();
    expect(screen.getByText('#feature')).toBeInTheDocument();
  });

  it('renders a chip per subtask with a distinguishable status (Req 14.3)', () => {
    const task = makeTask({
      subtasks: [
        { id: 's1', title: 'A', status: 'doing' },
        { id: 's2', title: 'B', status: 'disabled' },
      ],
    });
    render(<TaskCard task={task} />);
    const chips = screen.getAllByTestId('subtask-chip');
    expect(chips).toHaveLength(2);
    expect(chips[0]).toHaveAttribute('data-status', 'doing');
    expect(chips[1]).toHaveAttribute('data-status', 'disabled');
  });

  it('invokes onOpen when activated', () => {
    const onOpen = vi.fn();
    render(<TaskCard task={makeTask()} onOpen={onOpen} />);
    fireEvent.click(screen.getByTestId('task-card'));
    expect(onOpen).toHaveBeenCalledOnce();
  });
});
