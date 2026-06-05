// Feature: kanban-ai-agent-board, Property 20: Danh mục công cụ MCP đúng và hợp lệ
//
// Property statement (design.md → Property 20):
//   For any phiên liệt kê công cụ, MCP_Server SHALL trả về đúng 14 MCP_Tool;
//   và for any công cụ trong danh mục, công cụ đó SHALL có tên duy nhất (không
//   trùng công cụ khác), mô tả không rỗng, và một lược đồ tham số trong đó mỗi
//   trường nêu rõ tên, kiểu dữ liệu và cờ bắt buộc/tùy chọn.
//
// Validates: Requirements 7.1, 7.2
//
// Strategy: the catalog is a static, finite set, so the universal quantifiers
// ("for any công cụ", "for any field") are driven by fast-check choosing an
// arbitrary tool (and an arbitrary declared field within it) and asserting the
// per-tool / per-field invariants. Global invariants (exactly 14 tools, names
// globally unique) are checked once per run. Lookups are exercised by quant
// ifying over every catalog name (getMcpTool must return the matching
// definition) and over arbitrary random strings outside the name set
// (getMcpTool must return undefined). numRuns is kept >= 100.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  MCP_TOOLS,
  MCP_TOOL_COUNT,
  MCP_TOOL_NAMES,
  getMcpTool,
  type JsonSchemaType,
  type McpToolDefinition,
} from './tools.js';

/** The set of JSON Schema primitive types a parameter field may declare. */
const VALID_JSON_SCHEMA_TYPES: ReadonlySet<JsonSchemaType> = new Set<JsonSchemaType>([
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'array',
  'null',
]);

/** Every declared type (single or union) must be a valid JSON Schema type. */
function declaresValidType(type: JsonSchemaType | readonly JsonSchemaType[]): boolean {
  const types = Array.isArray(type) ? type : [type as JsonSchemaType];
  return types.length > 0 && types.every((t) => VALID_JSON_SCHEMA_TYPES.has(t));
}

/** Arbitrary tool drawn from the catalog (drives "for any công cụ"). */
const toolArb: fc.Arbitrary<McpToolDefinition> = fc.constantFrom(...MCP_TOOLS);

/** Arbitrary catalog name (drives lookups over known names). */
const knownNameArb: fc.Arbitrary<string> = fc.constantFrom(...MCP_TOOL_NAMES);

const NAME_SET: ReadonlySet<string> = new Set(MCP_TOOL_NAMES);

/** Arbitrary string that is NOT one of the 14 catalog names. */
const unknownNameArb: fc.Arbitrary<string> = fc
  .string()
  .filter((s) => !NAME_SET.has(s));

describe('MCP_Tool catalog — Property 20: danh mục công cụ MCP đúng và hợp lệ', () => {
  it('always exposes exactly 14 tools with globally unique, non-empty names', () => {
    fc.assert(
      fc.property(fc.constant(null), () => {
        // Global cardinality invariant (Req 7.1): exactly 14 tools.
        expect(MCP_TOOLS).toHaveLength(14);
        expect(MCP_TOOL_COUNT).toBe(14);
        expect(MCP_TOOL_NAMES).toHaveLength(14);

        // Global uniqueness invariant (Req 7.2): no two tools share a name.
        const names = MCP_TOOLS.map((tool) => tool.name);
        expect(new Set(names).size).toBe(names.length);

        // Every name is a non-empty string.
        for (const name of names) {
          expect(typeof name).toBe('string');
          expect(name.trim().length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('gives any tool a unique non-empty name and a non-empty description', () => {
    fc.assert(
      fc.property(toolArb, (tool) => {
        // Name is a non-empty string (Req 7.2).
        expect(typeof tool.name).toBe('string');
        expect(tool.name.trim().length).toBeGreaterThan(0);

        // The chosen tool's name identifies exactly one tool in the catalog.
        const matches = MCP_TOOLS.filter((t) => t.name === tool.name);
        expect(matches).toHaveLength(1);

        // Description is a non-empty string (Req 7.2).
        expect(typeof tool.description).toBe('string');
        expect(tool.description.trim().length).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  });

  it('gives any tool an object input schema whose fields all declare a valid type', () => {
    fc.assert(
      fc.property(toolArb, (tool) => {
        const schema = tool.inputSchema;

        // Root schema is always an object with a required[] and no extra props.
        expect(schema.type).toBe('object');
        expect(Array.isArray(schema.required)).toBe(true);
        expect(schema.additionalProperties).toBe(false);
        expect(typeof schema.properties).toBe('object');

        // Every declared field names itself (non-empty key) and declares a
        // valid data type (Req 7.2 — "mỗi trường nêu rõ tên, kiểu dữ liệu").
        for (const [fieldName, prop] of Object.entries(schema.properties)) {
          expect(fieldName.trim().length).toBeGreaterThan(0);
          expect(prop.type).toBeDefined();
          expect(declaresValidType(prop.type)).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('keeps required/optional well-formed: every required field exists in properties', () => {
    fc.assert(
      fc.property(toolArb, (tool) => {
        const schema = tool.inputSchema;
        const propertyNames = new Set(Object.keys(schema.properties));

        // The required[] array encodes the mandatory/optional flag; every name
        // it lists must be a declared property (no dangling requireds).
        for (const requiredField of schema.required) {
          expect(propertyNames.has(requiredField)).toBe(true);
        }

        // required has no duplicates (a field is required at most once).
        expect(new Set(schema.required).size).toBe(schema.required.length);
      }),
      { numRuns: 100 },
    );
  });

  it('resolves every catalog name to its matching definition via getMcpTool', () => {
    fc.assert(
      fc.property(knownNameArb, (name) => {
        const tool = getMcpTool(name);
        expect(tool).toBeDefined();
        expect(tool?.name).toBe(name);
        // The resolved definition is the very one stored in the catalog.
        expect(tool).toBe(MCP_TOOLS.find((t) => t.name === name));
      }),
      { numRuns: 100 },
    );
  });

  it('returns undefined from getMcpTool for any name outside the catalog', () => {
    fc.assert(
      fc.property(unknownNameArb, (name) => {
        expect(getMcpTool(name)).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });
});
