// Feature: kanban-ai-agent-board, Property 21: Xác thực tham số MCP không gây thay đổi một phần
//
// Property statement (design.md → Property 21):
//   For any MCP_Tool và any đối tượng tham số: nếu tham số vi phạm lược đồ của
//   công cụ (thiếu trường bắt buộc, sai kiểu, ngoài enum, hoặc có trường lạ) thì
//   dispatch SHALL KHÔNG thực thi bất kỳ thao tác Task_Store nào (không thay đổi
//   một phần) và trả về lỗi VALIDATION_ERROR nêu rõ (các) trường vi phạm; và nếu
//   tham số hoàn toàn hợp lệ thì dispatch SHALL thực thi đúng một thao tác
//   Task_Store khớp với công cụ, đúng một lần.
//
// Validates: Requirements 7.3, 7.4, 7.5, 7.6
//
// Strategy: the 14-tool catalog is static, so the "for any MCP_Tool" quantifier
// is driven by fast-check choosing an arbitrary tool from MCP_TOOLS. For each
// tool we derive, directly from its `inputSchema`, two argument generators:
//
//   * validArgsArb — fills every required field with a correctly-typed/enum
//     value and includes optional fields on some runs (fc.record requiredKeys).
//     The matching Task_Store method must run exactly once and the result must
//     be { entityId, entityState } (mutating tools) or a list (read tools).
//
//   * an invalid generator that takes a fully-valid argument object and applies
//     exactly ONE schema violation — drop a required field, set a wrong type,
//     pick an out-of-enum value, or inject an unknown field — while remembering
//     which field it broke. dispatch must reject with VALIDATION_ERROR whose
//     message NAMES that field, and NO Task_Store method may have run (no
//     partial change, Req 7.5).
//
// The Task_Store and Auth_Service are fakes: every store method is a vi.fn()
// spy (so we can assert exactly-once / never), and authenticateAgent returns a
// valid MCP OperationContext. numRuns is kept >= 100.

import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { AppError, ErrorCode } from '@kanban/domain';
import type {
  Column,
  Note,
  OperationContext,
  Subtask,
  Tag,
  Task,
} from '@kanban/domain';
import {
  createMcpToolDispatcher,
  type McpAuthenticator,
  type McpTaskStore,
} from './handler.js';
import {
  MCP_TOOLS,
  type JsonSchemaProperty,
  type JsonSchemaType,
  type McpToolDefinition,
  type McpToolInputSchema,
} from './tools.js';

// --- Fakes --------------------------------------------------------------------

/** A valid MCP OperationContext as returned by Auth_Service.authenticateAgent. */
const MCP_CTX: OperationContext = {
  actor: { id: 'agent', displayName: 'AI Agent', type: 'agent' },
  origin: 'MCP',
  // Token-scoped project so the create_task project gate (Bug 1) resolves a
  // project; all tools forward this context unchanged.
  projectScope: ['project-1'],
};

/** A spy-backed McpTaskStore (every method is a vi.fn()). */
type FakeStore = McpTaskStore & {
  [K in keyof McpTaskStore]: ReturnType<typeof vi.fn>;
};

/** Builds a fake Task_Store whose 14 methods are all `vi.fn()` spies. */
function makeFakeStore(): FakeStore {
  const task: Task = {
    id: 'task-1',
    title: 'Demo',
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'agent', displayName: 'AI Agent', type: 'agent' },
    status: 'col-todo',
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };
  const column: Column = {
    id: 'col-x',
    name: 'Extra',
    position: 3,
    baseGroup: 'Doing',
  };
  const subtask: Subtask = { id: 'sub-1', title: 'Sub', status: 'not done' };
  const note: Note = {
    id: 'note-1',
    content: 'Hi',
    authorId: 'agent',
    authorName: 'AI Agent',
    createdAt: '2024-01-01T00:00:00Z',
  };
  const tag: Tag = { id: 'tag-1', name: 'bug' };

  return {
    listColumns: vi.fn(async () => [column]),
    listTags: vi.fn(async () => [tag]),
    createTask: vi.fn(async () => task),
    assignTask: vi.fn(async () => task),
    moveTask: vi.fn(async () => task),
    completeTask: vi.fn(async () => task),
    archiveTask: vi.fn(async () => task),
    createColumn: vi.fn(async () => column),
    createSubtask: vi.fn(async () => subtask),
    updateSubtaskStatus: vi.fn(async () => task),
    addNote: vi.fn(async () => note),
    createTag: vi.fn(async () => tag),
    addTagToTask: vi.fn(async () => task),
    removeTagFromTask: vi.fn(async () => task),
  } as unknown as FakeStore;
}

/** Fake authenticator: any credential resolves to the valid MCP context. */
function makeFakeAuth(): McpAuthenticator {
  return {
    authenticateAgent: vi.fn(async () => MCP_CTX),
  };
}

// --- Tool → Task_Store method mapping (mirrors the dispatcher switch) ----------

interface ToolMeta {
  /** The single Task_Store method the dispatcher must invoke for this tool. */
  readonly method: keyof McpTaskStore;
  /** Whether the result is an entity (mutating) or a list (read) outcome. */
  readonly kind: 'entity' | 'list';
}

const TOOL_META: Readonly<Record<string, ToolMeta>> = {
  create_task: { method: 'createTask', kind: 'entity' },
  assign_task: { method: 'assignTask', kind: 'entity' },
  move_task_to_column: { method: 'moveTask', kind: 'entity' },
  complete_task: { method: 'completeTask', kind: 'entity' },
  archive_task: { method: 'archiveTask', kind: 'entity' },
  create_column: { method: 'createColumn', kind: 'entity' },
  list_columns: { method: 'listColumns', kind: 'list' },
  create_subtask: { method: 'createSubtask', kind: 'entity' },
  update_subtask_status: { method: 'updateSubtaskStatus', kind: 'entity' },
  add_note: { method: 'addNote', kind: 'entity' },
  list_tags: { method: 'listTags', kind: 'list' },
  create_tag: { method: 'createTag', kind: 'entity' },
  add_tag_to_task: { method: 'addTagToTask', kind: 'entity' },
  remove_tag_from_task: { method: 'removeTagFromTask', kind: 'entity' },
};

const ALL_STORE_METHODS: readonly (keyof McpTaskStore)[] = [
  'listColumns',
  'listTags',
  'createTask',
  'assignTask',
  'moveTask',
  'completeTask',
  'archiveTask',
  'createColumn',
  'createSubtask',
  'updateSubtaskStatus',
  'addNote',
  'createTag',
  'addTagToTask',
  'removeTagFromTask',
];

/** Asserts no Task_Store method spy was ever invoked (no partial change). */
function expectNoStoreCalls(store: FakeStore): void {
  for (const m of ALL_STORE_METHODS) {
    expect(store[m]).not.toHaveBeenCalled();
  }
}

// --- Schema-driven argument generators ----------------------------------------

/** A correctly-typed value for a single JSON Schema primitive type. */
function typeValueArb(t: JsonSchemaType): fc.Arbitrary<unknown> {
  switch (t) {
    case 'string':
      return fc.string({ maxLength: 24 });
    case 'number':
      return fc.double({ noNaN: true, noDefaultInfinity: true });
    case 'integer':
      return fc.integer();
    case 'boolean':
      return fc.boolean();
    case 'object':
      return fc.dictionary(fc.string({ maxLength: 6 }), fc.string({ maxLength: 6 }));
    case 'array':
      return fc.array(fc.string({ maxLength: 6 }), { maxLength: 4 });
    case 'null':
      return fc.constant(null);
    default:
      return fc.constant(null);
  }
}

/** A valid value for a property: an enum member, or a value of a declared type. */
function valueArb(prop: JsonSchemaProperty): fc.Arbitrary<unknown> {
  if (prop.enum !== undefined && prop.enum.length > 0) {
    return fc.constantFrom(...prop.enum);
  }
  const types: readonly JsonSchemaType[] = Array.isArray(prop.type)
    ? prop.type
    : [prop.type];
  return fc.oneof(...types.map(typeValueArb));
}

/**
 * A fully schema-conforming argument object: required fields always present,
 * optional fields present on some runs (via fc.record requiredKeys), each value
 * matching its declared type / enum.
 */
function validArgsArb(
  schema: McpToolInputSchema,
): fc.Arbitrary<Record<string, unknown>> {
  const model: Record<string, fc.Arbitrary<unknown>> = {};
  for (const [name, prop] of Object.entries(schema.properties)) {
    model[name] = valueArb(prop);
  }
  return fc.record(model, {
    requiredKeys: [...schema.required],
  }) as fc.Arbitrary<Record<string, unknown>>;
}

/** A value that does NOT satisfy any of the property's declared types. */
function wrongTypedValue(prop: JsonSchemaProperty): unknown {
  const types = new Set<JsonSchemaType>(
    Array.isArray(prop.type) ? prop.type : [prop.type],
  );
  if (!types.has('number') && !types.has('integer')) return 42;
  if (!types.has('boolean')) return true;
  if (!types.has('string')) return 'definitely-wrong';
  if (!types.has('array')) return [];
  return {};
}

/** One corrupted argument object plus the single field expected to be reported. */
interface InvalidCase {
  readonly args: Record<string, unknown>;
  readonly field: string;
}

/**
 * Generates an argument object with EXACTLY ONE schema violation, derived from a
 * valid baseline. The available violations depend on the schema shape:
 *   - drop a required field      (when the tool has ≥1 required field)
 *   - set a present field to a wrong-typed value (when the tool has ≥1 field)
 *   - set an enum field out of range            (when the tool has ≥1 enum field)
 *   - inject an unknown extra field             (always available)
 */
function invalidArgsArb(
  schema: McpToolInputSchema,
  valid: Record<string, unknown>,
): fc.Arbitrary<InvalidCase> {
  const propNames = Object.keys(schema.properties);
  const enumFields = propNames.filter(
    (n) => schema.properties[n].enum !== undefined,
  );
  const strategies: fc.Arbitrary<InvalidCase>[] = [];

  // Drop a required field.
  if (schema.required.length > 0) {
    strategies.push(
      fc.constantFrom(...schema.required).map((field) => {
        const args = { ...valid };
        delete args[field];
        return { args, field };
      }),
    );
  }

  // Set a present field to a wrong-typed value.
  if (propNames.length > 0) {
    strategies.push(
      fc.constantFrom(...propNames).map((field) => ({
        args: { ...valid, [field]: wrongTypedValue(schema.properties[field]) },
        field,
      })),
    );
  }

  // Set an enum field to a value outside its allowed set.
  if (enumFields.length > 0) {
    strategies.push(
      fc.constantFrom(...enumFields).chain((field) => {
        const allowed = new Set(schema.properties[field].enum);
        return fc
          .string({ maxLength: 12 })
          .filter((s) => !allowed.has(s))
          .map((bad) => ({ args: { ...valid, [field]: bad }, field }));
      }),
    );
  }

  // Inject an unknown extra field (additionalProperties: false).
  strategies.push(
    fc
      .string({ minLength: 1, maxLength: 8 })
      .map((token) => `__unknown_${token}`)
      .filter((key) => !(key in schema.properties))
      .map((key) => ({ args: { ...valid, [key]: 'junk' }, field: key })),
  );

  return fc.oneof(...strategies);
}

// --- Combined per-tool cases --------------------------------------------------

/** { tool, valid args }. Drives the conforming-arguments property. */
const validCaseArb = fc
  .constantFrom(...MCP_TOOLS)
  .chain((tool) =>
    validArgsArb(tool.inputSchema).map((args) => ({ tool, args })),
  );

/** { tool, invalid args, offending field }. Drives the violation property. */
const invalidCaseArb = fc.constantFrom(...MCP_TOOLS).chain((tool) =>
  validArgsArb(tool.inputSchema).chain((valid) =>
    invalidArgsArb(tool.inputSchema, valid).map((bad) => ({
      tool,
      args: bad.args,
      field: bad.field,
    })),
  ),
);

// --- The property ------------------------------------------------------------

describe('MCP param validation — Property 21: xác thực tham số không gây thay đổi một phần', () => {
  it('conforming arguments execute exactly the matching Task_Store op once (Req 7.4, 7.6)', async () => {
    await fc.assert(
      fc.asyncProperty(validCaseArb, async ({ tool, args }) => {
        const store = makeFakeStore();
        const authService = makeFakeAuth();
        const dispatcher = createMcpToolDispatcher({ store, authService });
        const ctx = await dispatcher.authenticate('secret');

        const meta = TOOL_META[tool.name];
        const result = await dispatcher.dispatch(tool.name, args, ctx);

        // Exactly the matching method ran, exactly once.
        expect(store[meta.method]).toHaveBeenCalledTimes(1);
        // No other Task_Store method ran.
        for (const m of ALL_STORE_METHODS) {
          if (m !== meta.method) {
            expect(store[m]).not.toHaveBeenCalled();
          }
        }

        // The result shape matches the tool kind (Req 7.6).
        if (meta.kind === 'entity') {
          expect(result.kind).toBe('entity');
          if (result.kind === 'entity') {
            expect(typeof result.entityId).toBe('string');
            expect(result.entityState).toBeDefined();
          }
        } else {
          expect(result.kind).toBe('list');
          if (result.kind === 'list') {
            expect(Array.isArray(result.entities)).toBe(true);
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it('any schema violation rejects with VALIDATION_ERROR naming the field and runs nothing (Req 7.3, 7.5)', async () => {
    await fc.assert(
      fc.asyncProperty(invalidCaseArb, async ({ tool, args, field }) => {
        const store = makeFakeStore();
        const authService = makeFakeAuth();
        const dispatcher = createMcpToolDispatcher({ store, authService });
        const ctx = await dispatcher.authenticate('secret');

        const error = await dispatcher
          .dispatch(tool.name, args, ctx)
          .then(
            () => undefined,
            (e: unknown) => e,
          );

        // It must have thrown a VALIDATION_ERROR (no silent success).
        expect(error).toBeInstanceOf(AppError);
        const appError = error as AppError;
        expect(appError.code).toBe(ErrorCode.VALIDATION_ERROR);
        // The error names the offending field (Req 7.5).
        expect(appError.message).toContain(field);

        // No partial change: not a single Task_Store method ran (Req 7.5).
        expectNoStoreCalls(store);
      }),
      { numRuns: 200 },
    );
  });
});
