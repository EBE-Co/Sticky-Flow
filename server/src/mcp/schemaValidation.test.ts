import { describe, it, expect } from 'vitest';
import { getMcpTool } from './tools.js';
import { validateToolArguments } from './schemaValidation.js';

// Unit tests for the focused JSON-Schema validator used by the MCP call
// pipeline (Task 12.3). It validates a `tools/call` argument object against a
// tool's inputSchema, reporting EVERY offending field (Req 7.3, 7.5).

const createTask = getMcpTool('create_task')!;
const assignTask = getMcpTool('assign_task')!;
const createColumn = getMcpTool('create_column')!;
const updateSubtaskStatus = getMcpTool('update_subtask_status')!;
const listColumns = getMcpTool('list_columns')!;

describe('validateToolArguments — happy paths', () => {
  it('accepts a valid required-only payload', () => {
    expect(validateToolArguments(createTask.inputSchema, { title: 'Hi' })).toEqual(
      { valid: true },
    );
  });

  it('accepts valid optional fields alongside required ones', () => {
    expect(
      validateToolArguments(createTask.inputSchema, {
        title: 'Hi',
        description: 'd',
        category: 'c',
        assigneeId: 'u1',
      }),
    ).toEqual({ valid: true });
  });

  it('accepts a string for a nullable field (assign_task.assigneeId)', () => {
    expect(
      validateToolArguments(assignTask.inputSchema, {
        taskId: 't',
        assigneeId: 'u1',
      }),
    ).toEqual({ valid: true });
  });

  it('accepts null for a nullable field (assign_task.assigneeId)', () => {
    expect(
      validateToolArguments(assignTask.inputSchema, {
        taskId: 't',
        assigneeId: null,
      }),
    ).toEqual({ valid: true });
  });

  it('accepts a valid enum value', () => {
    expect(
      validateToolArguments(updateSubtaskStatus.inputSchema, {
        taskId: 't',
        subtaskId: 's',
        status: 'waiting for input',
      }),
    ).toEqual({ valid: true });
  });

  it('treats undefined/empty args as {} for no-parameter tools', () => {
    expect(validateToolArguments(listColumns.inputSchema, undefined)).toEqual({
      valid: true,
    });
    expect(validateToolArguments(listColumns.inputSchema, {})).toEqual({
      valid: true,
    });
  });
});

describe('validateToolArguments — failures name the field(s)', () => {
  it('reports a missing required field', () => {
    const outcome = validateToolArguments(createTask.inputSchema, {});
    expect(outcome.valid).toBe(false);
    if (!outcome.valid) {
      expect(outcome.errors.map((e) => e.field)).toContain('title');
    }
  });

  it('reports a wrong-typed field', () => {
    const outcome = validateToolArguments(createTask.inputSchema, { title: 5 });
    expect(outcome.valid).toBe(false);
    if (!outcome.valid) {
      expect(outcome.errors.map((e) => e.field)).toContain('title');
    }
  });

  it('reports a value outside an enum', () => {
    const outcome = validateToolArguments(updateSubtaskStatus.inputSchema, {
      taskId: 't',
      subtaskId: 's',
      status: 'nope',
    });
    expect(outcome.valid).toBe(false);
    if (!outcome.valid) {
      expect(outcome.errors.map((e) => e.field)).toContain('status');
    }
  });

  it('reports an unknown extra field (additionalProperties: false)', () => {
    const outcome = validateToolArguments(createTask.inputSchema, {
      title: 'Hi',
      extra: 1,
    });
    expect(outcome.valid).toBe(false);
    if (!outcome.valid) {
      expect(outcome.errors.map((e) => e.field)).toContain('extra');
    }
  });

  it('rejects null for a non-nullable string field', () => {
    const outcome = validateToolArguments(createTask.inputSchema, {
      title: null,
    });
    expect(outcome.valid).toBe(false);
  });

  it('rejects a non-object argument set', () => {
    const outcome = validateToolArguments(createTask.inputSchema, 'not-object');
    expect(outcome.valid).toBe(false);
  });

  it('rejects an array argument set', () => {
    const outcome = validateToolArguments(createTask.inputSchema, ['title']);
    expect(outcome.valid).toBe(false);
  });

  it('collects EVERY offending field at once', () => {
    const outcome = validateToolArguments(createColumn.inputSchema, {
      baseGroup: 'Invalid',
      junk: true,
    });
    expect(outcome.valid).toBe(false);
    if (!outcome.valid) {
      const fields = outcome.errors.map((e) => e.field);
      expect(fields).toContain('name'); // missing required
      expect(fields).toContain('baseGroup'); // bad enum
      expect(fields).toContain('junk'); // unknown field
    }
  });
});
