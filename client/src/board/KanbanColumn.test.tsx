import { describe, it, expect, vi } from 'vitest';
import { render as baseRender, screen, fireEvent, within } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import type { Column, Task } from '@kanban/domain';
import { KanbanColumn } from './KanbanColumn.js';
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

const COLUMN: Column = { id: 'todo', name: 'To Do', position: 0, baseGroup: 'To Do' };

function makeTask(id: string): Task {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'c1', displayName: 'Creator', type: 'user' },
    status: 'todo',
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };
}

describe('<KanbanColumn>', () => {
  it('shows the column name and a count badge of visible cards', () => {
    render(<KanbanColumn column={COLUMN} tasks={[makeTask('a'), makeTask('b')]} />);
    expect(screen.getByText('To Do')).toBeInTheDocument();
    expect(screen.getByTestId('column-count')).toHaveTextContent('2');
  });

  it('shows an empty-state message when there are no cards (Req 1.5)', () => {
    render(<KanbanColumn column={COLUMN} tasks={[]} />);
    expect(screen.getByTestId('column-empty')).toBeInTheDocument();
    expect(screen.getByTestId('column-count')).toHaveTextContent('0');
    expect(screen.queryByTestId('task-card')).not.toBeInTheDocument();
  });

  it('renders one card per task', () => {
    render(<KanbanColumn column={COLUMN} tasks={[makeTask('a'), makeTask('b'), makeTask('c')]} />);
    expect(screen.getAllByTestId('task-card')).toHaveLength(3);
    expect(screen.queryByTestId('column-empty')).not.toBeInTheDocument();
  });

  it('places the empty-column add-task action in the empty state with the required label', () => {
    const onAddTask = vi.fn();
    render(<KanbanColumn column={COLUMN} tasks={[]} onAddTask={onAddTask} />);
    const emptyState = screen.getByTestId('column-empty');
    fireEvent.click(within(emptyState).getByRole('button', { name: 'Thêm task' }));
    expect(onAddTask).toHaveBeenCalledWith(COLUMN);
  });

  it('reports a dropped task id to onTaskDrop (Req 3.1)', () => {
    const onTaskDrop = vi.fn();
    render(<KanbanColumn column={COLUMN} tasks={[makeTask('a')]} onTaskDrop={onTaskDrop} />);

    const column = screen.getByTestId('kanban-column');
    const dataTransfer = { getData: vi.fn(() => 'a'), dropEffect: '' };

    fireEvent.dragOver(column, { dataTransfer });
    expect(column).toHaveAttribute('data-drag-over', 'true');

    fireEvent.drop(column, { dataTransfer });
    expect(onTaskDrop).toHaveBeenCalledWith('a', COLUMN);
    expect(column).toHaveAttribute('data-drag-over', 'false');
  });

  it('passes the dragged task id into the drag payload (Req 3.1)', () => {
    const onTaskDragStart = vi.fn();
    render(
      <KanbanColumn column={COLUMN} tasks={[makeTask('a')]} onTaskDragStart={onTaskDragStart} />,
    );

    const setData = vi.fn();
    const dataTransfer = { setData, effectAllowed: '' };
    fireEvent.dragStart(screen.getByTestId('task-card'), { dataTransfer });

    expect(setData).toHaveBeenCalledWith('text/plain', 'a');
    expect(onTaskDragStart).toHaveBeenCalledOnce();
  });
});
