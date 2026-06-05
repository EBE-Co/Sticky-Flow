// @kanban/server — MCP_Tool argument validation (Task 12.3).
//
// A focused JSON-Schema validator over the {@link McpToolInputSchema} shape
// declared by the MCP_Tool catalog (`tools.ts`). It checks a `tools/call`
// argument object against a tool's `inputSchema` and reports EVERY offending
// field at once so the MCP_Server can reject an invalid call BEFORE touching
// Task_Store, naming each invalid parameter (Req 7.3, 7.5).
//
// The validator is deliberately tiny and dependency-free (no heavyweight JSON
// Schema library) because the catalog only uses a small, fixed subset of JSON
// Schema: an object root with `additionalProperties: false`, a flat
// `properties` map of primitive/union types, an optional string `enum`, and a
// `required` list. Keeping it standalone makes it trivial to unit-test and to
// reuse from the dedicated property test (Task 12.4).

import type {
  JsonSchemaProperty,
  JsonSchemaType,
  McpToolInputSchema,
} from './tools.js';

/** One offending parameter: the field name plus a human-readable reason. */
export interface FieldValidationError {
  /** Name of the invalid field (empty string for a root-level error). */
  readonly field: string;
  /** Human-readable reason the field is invalid. */
  readonly message: string;
}

/**
 * Result of validating a `tools/call` argument object against a tool schema.
 * On failure, `errors` lists EVERY offending field (not just the first) so the
 * caller can name them all (Req 7.5).
 */
export type ValidationOutcome =
  | { readonly valid: true }
  | { readonly valid: false; readonly errors: readonly FieldValidationError[] };

/** True when `value` matches a single JSON Schema primitive `type`. */
function matchesType(value: unknown, type: JsonSchemaType): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'array':
      return Array.isArray(value);
    case 'null':
      return value === null;
    default:
      return false;
  }
}

/**
 * True when `value` matches the property's declared type, where a union type
 * (e.g. `['string', 'null']` for a nullable field) matches if ANY listed type
 * matches.
 */
function matchesPropertyType(value: unknown, prop: JsonSchemaProperty): boolean {
  const types: readonly JsonSchemaType[] = Array.isArray(prop.type)
    ? prop.type
    : [prop.type];
  return types.some((t) => matchesType(value, t));
}

/**
 * Validates `args` against a tool's `inputSchema`, collecting every offending
 * field. The checks, applied independently so all failures surface together:
 *
 *   * the root must be a JSON object (a missing/`undefined`/`null` argument set
 *     is treated as the empty object `{}`, so no-parameter tools accept "no
 *     args"; an array or primitive is a root-level error);
 *   * no unknown fields beyond `properties` (`additionalProperties: false`);
 *   * every `required` field is present and not `undefined`;
 *   * every present, declared field matches its type (honoring union/nullable
 *     types) and, when an `enum` is declared, is one of the allowed values.
 *
 * Returns `{ valid: true }` when nothing is wrong, otherwise
 * `{ valid: false, errors }` naming each invalid field (Req 7.3, 7.5).
 */
export function validateToolArguments(
  schema: McpToolInputSchema,
  args: unknown,
): ValidationOutcome {
  // Treat an absent argument set as the empty object so no-parameter tools
  // (list_columns, list_tags) accept being called with nothing.
  const raw = args === null || args === undefined ? {} : args;

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      valid: false,
      errors: [{ field: '', message: 'Tham số phải là một đối tượng JSON' }],
    };
  }

  const record = raw as Record<string, unknown>;
  const errors: FieldValidationError[] = [];

  // Reject unknown fields (additionalProperties: false).
  for (const key of Object.keys(record)) {
    if (!Object.prototype.hasOwnProperty.call(schema.properties, key)) {
      errors.push({ field: key, message: `Trường không xác định: ${key}` });
    }
  }

  // Require every declared-required field.
  for (const required of schema.required) {
    if (!(required in record) || record[required] === undefined) {
      errors.push({
        field: required,
        message: `Thiếu trường bắt buộc: ${required}`,
      });
    }
  }

  // Type- and enum-check every present, declared field.
  for (const [name, prop] of Object.entries(schema.properties)) {
    if (!(name in record) || record[name] === undefined) {
      // Missing optional fields are fine; missing required ones are already
      // reported above.
      continue;
    }
    const value = record[name];
    if (!matchesPropertyType(value, prop)) {
      errors.push({
        field: name,
        message: `Trường ${name} sai kiểu dữ liệu`,
      });
      continue;
    }
    if (
      prop.enum !== undefined &&
      typeof value === 'string' &&
      !prop.enum.includes(value)
    ) {
      errors.push({
        field: name,
        message: `Trường ${name} có giá trị ngoài tập cho phép`,
      });
    }
  }

  return errors.length === 0 ? { valid: true } : { valid: false, errors };
}
