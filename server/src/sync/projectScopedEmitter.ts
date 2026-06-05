// StickyFlow — ProjectScopedEmitter (Task 8.3).
//
// A SyncEmitter wrapper that enriches events with project context before
// passing them to the underlying SyncPublisher. For task events, it resolves
// the task's project (via the board → project linkage) and attaches the
// projectId to the event so the SyncPublisher can filter by project access.
//
// Column events and events that cannot be resolved to a project are passed
// through without a projectId (broadcast to all authenticated clients).
//
// Requirements: 1.6, 7.8, 9.4

import type { SyncEmitter, SyncEvent } from '../store/index.js';

/**
 * Resolves a task id to its project id (via the board → project linkage).
 * Returns null/undefined when the task has no project context (legacy tasks).
 */
export type TaskProjectResolver = (taskId: string) => Promise<string | null | undefined>;

/** Options for constructing a ProjectScopedEmitter. */
export interface ProjectScopedEmitterOptions {
  /** The underlying emitter (SyncPublisher) that handles project-scoped delivery. */
  readonly target: SyncEmitter;
  /**
   * Resolves a task id to its project id. Called for task.* events to enrich
   * them with project context. When resolution fails or returns null, the
   * event is passed through without projectId (broadcast).
   */
  readonly resolveTaskProject: TaskProjectResolver;
  /**
   * Optional error handler for project resolution failures.
   * When resolution throws, the event is still emitted without projectId
   * (fail-open for backward compatibility) and this handler is called.
   */
  readonly onResolveError?: (error: unknown, event: SyncEvent) => void;
}

/**
 * Creates a SyncEmitter that enriches task events with project context
 * before delegating to the target emitter (SyncPublisher).
 *
 * This allows the TaskStore to emit events without knowing about project
 * scoping, while the publisher layer handles authorization filtering.
 */
export class ProjectScopedEmitter implements SyncEmitter {
  private readonly target: SyncEmitter;
  private readonly resolveTaskProject: TaskProjectResolver;
  private readonly onResolveError: (error: unknown, event: SyncEvent) => void;

  constructor(options: ProjectScopedEmitterOptions) {
    this.target = options.target;
    this.resolveTaskProject = options.resolveTaskProject;
    this.onResolveError = options.onResolveError ?? (() => { /* swallow */ });
  }

  /**
   * Emits the event to the underlying target. For task events, resolves and
   * attaches the projectId before emission so the target (SyncPublisher) can
   * filter by project access.
   *
   * If project resolution fails, the event is emitted without projectId
   * (broadcast to all clients) — fail-open so the committed operation's
   * notification is not lost.
   */
  async emit(event: SyncEvent): Promise<void> {
    // Only task events need project enrichment. Column events and other
    // non-task events are broadcast to all authenticated clients.
    if (!event.type.startsWith('task.')) {
      await this.target.emit(event);
      return;
    }

    // If the event already has a projectId, pass through directly.
    if (event.projectId !== undefined && event.projectId !== null) {
      await this.target.emit(event);
      return;
    }

    // Resolve the task's project context.
    let projectId: string | null | undefined;
    try {
      projectId = await this.resolveTaskProject(event.entityId);
    } catch (error) {
      // Fail-open: emit without projectId (broadcast) so the event is not lost.
      this.onResolveError(error, event);
      await this.target.emit(event);
      return;
    }

    // Emit with the resolved projectId (or without if null/undefined).
    const enrichedEvent: SyncEvent = {
      type: event.type,
      entityId: event.entityId,
      entity: event.entity,
      projectId: projectId ?? null,
    };
    await this.target.emit(enrichedEvent);
  }
}

/**
 * Creates a ProjectScopedEmitter. Convenience factory.
 */
export function createProjectScopedEmitter(options: ProjectScopedEmitterOptions): ProjectScopedEmitter {
  return new ProjectScopedEmitter(options);
}
