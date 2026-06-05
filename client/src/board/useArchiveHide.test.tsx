import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, act } from '@testing-library/react';
import type { Task } from '@kanban/domain';
import { useArchiveHide } from './useArchiveHide.js';

function makeTask(id: string, archived = false): Task {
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
    archived,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };
}

/** A fake delay backed by `setTimeout` so fake timers control the retries. */
function fakeDelay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Harness owning Task state. The `stubborn` flag simulates a hide that never
 * sticks: even though the hook marks the Task archived, a competing effect
 * keeps re-adding it as visible, forcing the retry budget to run out (Req 5.4).
 */
function Harness({ stubborn }: { stubborn: boolean }): JSX.Element {
  const [tasks, setTasks] = useState<Task[]>([makeTask('t1')]);
  // When stubborn, ignore archive updates so the card never disappears.
  const guardedSetTasks: typeof setTasks = (update) => {
    if (stubborn) {
      return;
    }
    setTasks(update);
  };
  const { hideArchived, hideError } = useArchiveHide({
    setTasks: guardedSetTasks,
    delay: fakeDelay,
  });

  return (
    <div>
      <span data-testid="visible-ids">
        {tasks.filter((t) => !t.archived).map((t) => t.id).join(',')}
      </span>
      <span data-testid="hide-error">{hideError ?? ''}</span>
      <button type="button" onClick={() => void hideArchived('t1')}>
        hide
      </button>
    </div>
  );
}

describe('useArchiveHide', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('hides an archived card from the board on the first attempt (Req 5.2)', async () => {
    render(<Harness stubborn={false} />);
    expect(screen.getByTestId('visible-ids')).toHaveTextContent('t1');

    await act(async () => {
      screen.getByText('hide').click();
      await vi.runAllTimersAsync();
    });

    expect(screen.getByTestId('visible-ids')).toHaveTextContent('');
    expect(screen.getByTestId('hide-error')).toHaveTextContent('');
  });

  it('errors after 3 failed retries when the card cannot be hidden (Req 5.3, 5.4)', async () => {
    render(<Harness stubborn />);
    expect(screen.getByTestId('visible-ids')).toHaveTextContent('t1');

    await act(async () => {
      screen.getByText('hide').click();
      await vi.runAllTimersAsync();
    });

    // Card is still visible and the hook surfaced the could-not-hide error.
    expect(screen.getByTestId('visible-ids')).toHaveTextContent('t1');
    expect(screen.getByTestId('hide-error')).toHaveTextContent(
      'Không thể ẩn thẻ công việc đã lưu trữ.',
    );
  });
});
