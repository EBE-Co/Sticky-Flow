import { describe, it, expect } from 'vitest';
import {
  MCP_TOOLS,
  MCP_TOOL_COUNT,
  MCP_TOOL_NAMES,
  getMcpTool,
} from './tools.js';

// Sanity unit tests for the MCP_Tool catalog (Task 12.1). The exhaustive
// property test (Property 20) lives in Task 12.2.
describe('MCP_Tool catalog', () => {
  it('declares exactly 14 tools', () => {
    expect(MCP_TOOLS).toHaveLength(MCP_TOOL_COUNT);
    expect(MCP_TOOL_COUNT).toBe(14);
  });

  it('exposes the expected 14 tool names', () => {
    expect([...MCP_TOOL_NAMES].sort()).toEqual(
      [
        'add_note',
        'add_tag_to_task',
        'archive_task',
        'assign_task',
        'complete_task',
        'create_column',
        'create_subtask',
        'create_tag',
        'create_task',
        'list_columns',
        'list_tags',
        'move_task_to_column',
        'remove_tag_from_task',
        'update_subtask_status',
      ].sort(),
    );
  });

  it('has a unique name for every tool', () => {
    const names = new Set(MCP_TOOLS.map((t) => t.name));
    expect(names.size).toBe(MCP_TOOLS.length);
  });

  it('gives every tool a non-empty description', () => {
    for (const tool of MCP_TOOLS) {
      expect(tool.description.trim().length).toBeGreaterThan(0);
    }
  });

  it('declares an object input schema with a required array for every tool', () => {
    for (const tool of MCP_TOOLS) {
      expect(tool.inputSchema.type).toBe('object');
      expect(Array.isArray(tool.inputSchema.required)).toBe(true);
      // Every required field must be declared in properties.
      for (const field of tool.inputSchema.required) {
        expect(tool.inputSchema.properties[field]).toBeDefined();
      }
      // Every declared property must specify a type.
      for (const prop of Object.values(tool.inputSchema.properties)) {
        expect(prop.type).toBeDefined();
      }
    }
  });

  it('matches the documented required/optional parameters per tool', () => {
    const expected: Record<string, string[]> = {
      create_task: ['title'],
      assign_task: ['taskId', 'assigneeId'],
      move_task_to_column: ['taskId', 'columnId'],
      complete_task: ['taskId'],
      archive_task: ['taskId'],
      create_column: ['name', 'baseGroup'],
      list_columns: [],
      create_subtask: ['taskId', 'title'],
      update_subtask_status: ['taskId', 'subtaskId', 'status'],
      add_note: ['taskId', 'content'],
      list_tags: [],
      create_tag: ['name'],
      add_tag_to_task: ['taskId', 'tagId'],
      remove_tag_from_task: ['taskId', 'tagId'],
    };
    for (const tool of MCP_TOOLS) {
      expect([...tool.inputSchema.required].sort()).toEqual(
        [...expected[tool.name]].sort(),
      );
    }
  });

  it('constrains enum-valued parameters to the domain value sets', () => {
    const subtaskStatus = getMcpTool('update_subtask_status');
    expect(subtaskStatus?.inputSchema.properties.status.enum).toEqual([
      'not done',
      'doing',
      'waiting for input',
      'done',
      'disabled',
    ]);

    const createColumn = getMcpTool('create_column');
    expect(createColumn?.inputSchema.properties.baseGroup.enum).toEqual([
      'To Do',
      'Doing',
      'Done',
    ]);
  });

  it('allows null for assign_task.assigneeId (unassign)', () => {
    const assign = getMcpTool('assign_task');
    expect(assign?.inputSchema.properties.assigneeId.type).toEqual([
      'string',
      'null',
    ]);
  });

  it('is immutable at runtime (frozen catalog)', () => {
    expect(Object.isFrozen(MCP_TOOLS)).toBe(true);
    expect(Object.isFrozen(MCP_TOOLS[0])).toBe(true);
    expect(Object.isFrozen(MCP_TOOLS[0].inputSchema)).toBe(true);
  });

  it('returns undefined for unknown tool names', () => {
    expect(getMcpTool('does_not_exist')).toBeUndefined();
  });
});
