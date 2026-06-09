# StickyFlow MCP — AI Agent Workflow Guide

Instructions for AI agents operating StickyFlow via MCP tools.

## Board Structure

- Columns represent task status. Three base groups always exist: **To Do**, **Doing**, **Done**.
- The "Doing" group may contain spec-stage columns: `creating spec` → `code design` → `task list` → `execute`.
- Call `list_columns` to discover available columns and their IDs before moving tasks.

## Subtask Statuses

Valid values for `update_subtask_status`:

`not done` | `doing` | `waiting for input` | `done` | `disabled`

- New subtasks start as `not done`.
- Use `waiting for input` to signal the agent is blocked and needs human action.
- `disabled` excludes the subtask from progress calculation.

## Workflow Patterns

### Creating and managing work

1. `create_task` with a clear title → returns task with ID
2. `create_subtask` to break work into steps
3. `update_subtask_status` as you progress through each step
4. `move_task_to_column` to reflect overall task stage
5. `complete_task` when all work is done

### Flag-before-execute

When you need human input or permission:

1. Set subtask to `waiting for input` **before** pausing
2. Wait for human to respond
3. After receiving input, set subtask to `doing` or `done`

### Notes and tags

- `add_note` to record decisions, blockers, or progress updates
- `list_tags` → `add_tag_to_task` to categorize (e.g. `bug`, `feature`)
- Tags are normalized to lowercase; duplicates are ignored

## Idempotent Operations

Safe to retry without side effects:
- `complete_task` on an already-completed task
- `archive_task` on an already-archived task
- `move_task_to_column` to the task's current column
- `add_tag_to_task` with a tag already attached

## Token-Efficient Responses (`verbosity`)

The Task-returning tools (`create_task`, `assign_task`, `move_task_to_column`,
`complete_task`, `archive_task`, `update_subtask_status`, `add_tag_to_task`,
`remove_tag_from_task`) accept an optional `verbosity` argument:

- `"full"` (default) — returns the complete task: description, every note body,
  per-entity timestamps, creator, etc.
- `"summary"` — returns a compact projection (~50% smaller) that still conveys
  full operational context: `id`, `title`, `columnId`, `archived`, `category`,
  `assigneeId`, `progress { done, total }`, `subtasks [{ id, title, status }]`,
  `tags [{ id, name }]`, and `notes { count, latest { authorName, preview } }`.

Prefer `verbosity: "summary"` for routine status updates and progress reporting:
you keep every actionable reference (subtask/tag ids) and the task's current
state while cutting token cost roughly in half. Use the default `"full"` only
when you genuinely need verbatim note bodies or the long description.

Example:
```json
{ "name": "complete_task", "arguments": { "taskId": "…", "verbosity": "summary" } }
```

## Rules

- Always authenticate before calling tools (handled by Bearer token in config).
- Validate IDs exist before referencing them — use `list_columns` and `list_tags`.
- Every change is recorded with `Origin: MCP` and your agent identity.
- Never embed secrets in tool arguments.
