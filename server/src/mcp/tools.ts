// @kanban/server — MCP_Tool catalog (Task 12.1).
//
// Khai báo danh mục TĨNH gồm đúng 14 MCP_Tool mà MCP_Server phơi bày cho
// AI_Agent (Req 7.1, 7.2). Mỗi công cụ có:
//   - `name`        : tên duy nhất, định danh logic của thao tác.
//   - `description` : mô tả không rỗng (gợi ý cho mô hình ngôn ngữ).
//   - `inputSchema` : một JSON Schema (`type: "object"`) nêu rõ từng trường
//                     tham số gồm tên, kiểu dữ liệu, và cờ bắt buộc/tùy chọn
//                     (thông qua mảng `required`).
//
// Module này CHỈ chứa phần khai báo (catalog). Luồng xử lý lời gọi
// (xác thực → khớp tên → validate theo schema → thực thi qua Task_Store) là
// Task 12.3 và sẽ *import* danh mục này. Vì vậy danh mục được giữ tách rời
// (decoupled), không phụ thuộc runtime vào SDK hay Task_Store. Hình dạng của
// `inputSchema` cố ý trùng khớp với trường `inputSchema` của kiểu `Tool`
// trong `@modelcontextprotocol/sdk` để Task 12.3 có thể đăng ký trực tiếp.

import type { BaseGroup, SubtaskStatus } from '@kanban/domain';

/** Kiểu nguyên thủy hợp lệ trong JSON Schema dùng cho tham số công cụ. */
export type JsonSchemaType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'object'
  | 'array'
  | 'null';

/**
 * Một trường tham số trong `inputSchema`. Nêu rõ kiểu dữ liệu (một kiểu hoặc
 * tập kiểu — ví dụ `['string', 'null']` cho trường có thể null), mô tả, và
 * (tùy chọn) tập giá trị hợp lệ qua `enum`.
 */
export interface JsonSchemaProperty {
  /** Kiểu dữ liệu của trường; mảng nghĩa là chấp nhận nhiều kiểu (union). */
  readonly type: JsonSchemaType | readonly JsonSchemaType[];
  /** Mô tả ngắn gọn ý nghĩa của trường. */
  readonly description: string;
  /** Tập giá trị hợp lệ (khi trường là một enum chuỗi). */
  readonly enum?: readonly string[];
}

/** Lược đồ tham số của một MCP_Tool (JSON Schema, gốc luôn là object). */
export interface McpToolInputSchema {
  readonly type: 'object';
  /** Bản đồ tên-trường → mô tả lược đồ của trường đó. */
  readonly properties: Readonly<Record<string, JsonSchemaProperty>>;
  /** Danh sách tên các trường bắt buộc; trường ngoài danh sách là tùy chọn. */
  readonly required: readonly string[];
  /** Không cho phép trường lạ ngoài lược đồ. */
  readonly additionalProperties: false;
}

/** Định nghĩa bất biến của một MCP_Tool trong danh mục. */
export interface McpToolDefinition {
  /** Tên duy nhất của công cụ (định danh khi gọi `tools/call`). */
  readonly name: string;
  /** Mô tả không rỗng về mục đích của công cụ. */
  readonly description: string;
  /** Lược đồ tham số đầu vào. */
  readonly inputSchema: McpToolInputSchema;
}

// --- Tập giá trị enum, ràng buộc theo kiểu domain (type-only) -----------------
// `satisfies` đảm bảo các giá trị runtime luôn khớp với union type tương ứng
// trong @kanban/domain mà không cần sửa package domain.

/** Giá trị Subtask_Status hợp lệ cho `update_subtask_status`. */
const SUBTASK_STATUS_VALUES = [
  'not done',
  'doing',
  'waiting for input',
  'done',
  'disabled',
] as const satisfies readonly SubtaskStatus[];

/** Giá trị Base_Group hợp lệ cho `create_column`. */
const BASE_GROUP_VALUES = [
  'To Do',
  'Doing',
  'Done',
] as const satisfies readonly BaseGroup[];

// --- Trợ giúp dựng lược đồ trường ---------------------------------------------

/** Trường chuỗi bắt buộc/tùy chọn (cờ bắt buộc do mảng `required` quyết định). */
function strProp(description: string): JsonSchemaProperty {
  return { type: 'string', description };
}

/** Trường chấp nhận chuỗi hoặc null (ví dụ gỡ người phụ trách bằng null). */
function nullableStrProp(description: string): JsonSchemaProperty {
  return { type: ['string', 'null'], description };
}

/** Trường chuỗi giới hạn trong một tập giá trị (enum). */
function enumProp(values: readonly string[], description: string): JsonSchemaProperty {
  return { type: 'string', enum: values, description };
}

/**
 * Optional `verbosity` parameter for the heavy Task-returning tools.
 *
 * `"full"` (default when omitted) returns the complete entity state. `"summary"`
 * returns a compact, context-complete projection: identifiers, current column,
 * progress counts, child subtask/tag references, and a last-note preview — i.e.
 * everything an agent needs to keep reasoning and acting, at a fraction of the
 * token cost. Verbose, agent-already-known, or derivable fields (full note
 * bodies, per-entity timestamps, creator objects, the long description) are
 * dropped.
 */
function verbosityProp(): JsonSchemaProperty {
  return {
    type: 'string',
    enum: ['summary', 'full'],
    description:
      'Response detail level. "full" (default) returns the complete entity; ' +
      '"summary" returns a compact projection (id, title, column, progress, ' +
      'subtask/tag references, last-note preview) that still conveys full ' +
      'operational context at much lower token cost.',
  };
}

/**
 * Tools whose result is a full Task object — the only payloads heavy enough to
 * benefit from a `summary` projection. The optional `verbosity` parameter is
 * injected into exactly these schemas (see {@link MCP_TOOLS}).
 */
const VERBOSITY_AWARE_TOOLS: ReadonlySet<string> = new Set([
  'create_task',
  'assign_task',
  'move_task_to_column',
  'complete_task',
  'archive_task',
  'update_subtask_status',
  'add_tag_to_task',
  'remove_tag_from_task',
]);

// --- Danh mục 14 MCP_Tool -----------------------------------------------------

const TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: 'create_task',
    description:
      'Tạo một công việc (Task) mới với tiêu đề bắt buộc; có thể kèm mô tả, ' +
      'nhãn phân loại và người phụ trách. Task mới mặc định nằm ở cột "To Do".',
    inputSchema: {
      type: 'object',
      properties: {
        title: strProp('Tiêu đề công việc (1..200 ký tự sau khi loại khoảng trắng).'),
        description: strProp('Mô tả chi tiết (tối đa 2000 ký tự).'),
        category: strProp('Nhãn phân loại (tối đa 50 ký tự).'),
        assigneeId: strProp('Định danh người dùng được gán phụ trách.'),
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'assign_task',
    description:
      'Gán hoặc đổi người phụ trách cho một công việc. Truyền assigneeId là ' +
      'null để gỡ người phụ trách hiện tại.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: strProp('Định danh công việc cần gán.'),
        assigneeId: nullableStrProp(
          'Định danh người phụ trách mới, hoặc null để gỡ người phụ trách.',
        ),
      },
      required: ['taskId', 'assigneeId'],
      additionalProperties: false,
    },
  },
  {
    name: 'move_task_to_column',
    description: 'Di chuyển một công việc tới một cột (Column) đang tồn tại.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: strProp('Định danh công việc cần di chuyển.'),
        columnId: strProp('Định danh cột đích.'),
      },
      required: ['taskId', 'columnId'],
      additionalProperties: false,
    },
  },
  {
    name: 'complete_task',
    description:
      'Đánh dấu một công việc là hoàn thành (đặt trạng thái về cột "Done"). ' +
      'Thao tác bền vững (idempotent): gọi lại trên công việc đã "Done" không đổi gì.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: strProp('Định danh công việc cần đánh dấu hoàn thành.'),
      },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'archive_task',
    description:
      'Lưu trữ (archive) một công việc, ẩn khỏi bảng mà không xóa dữ liệu. ' +
      'Thao tác bền vững (idempotent): gọi lại trên công việc đã lưu trữ không đổi gì.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: strProp('Định danh công việc cần lưu trữ.'),
      },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_column',
    description:
      'Tạo một cột (Column) mới với tên duy nhất và một nhóm cơ sở (Base_Group).',
    inputSchema: {
      type: 'object',
      properties: {
        name: strProp('Tên cột, duy nhất, 1..50 ký tự sau khi loại khoảng trắng.'),
        baseGroup: enumProp(
          BASE_GROUP_VALUES,
          'Nhóm cơ sở mà cột thuộc về, dùng để ánh xạ giữa hai chế độ xem.',
        ),
      },
      required: ['name', 'baseGroup'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_columns',
    description:
      'Liệt kê toàn bộ cột hiện có theo thứ tự vị trí tăng dần, kèm đầy đủ ' +
      'các trường (id, name, position, baseGroup). Không nhận tham số.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'create_subtask',
    description: 'Tạo một công việc con (Subtask) thuộc một công việc cho trước.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: strProp('Định danh công việc cha.'),
        title: strProp('Tiêu đề công việc con (1..200 ký tự sau khi loại khoảng trắng).'),
      },
      required: ['taskId', 'title'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_subtask_status',
    description: 'Cập nhật trạng thái của một công việc con sang một giá trị hợp lệ.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: strProp('Định danh công việc cha.'),
        subtaskId: strProp('Định danh công việc con cần cập nhật.'),
        status: enumProp(SUBTASK_STATUS_VALUES, 'Trạng thái mới của công việc con.'),
      },
      required: ['taskId', 'subtaskId', 'status'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_note',
    description: 'Thêm một ghi chú (Note) dạng văn bản vào một công việc.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: strProp('Định danh công việc nhận ghi chú.'),
        content: strProp('Nội dung ghi chú (1..2000 ký tự sau khi loại khoảng trắng).'),
      },
      required: ['taskId', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_tags',
    description:
      'Liệt kê toàn bộ nhãn (Tag) hiện có kèm định danh và tên. Không nhận tham số.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'create_tag',
    description:
      'Tạo một nhãn (Tag) mới. Tên được chuẩn hóa (trim + chuyển thường) và ' +
      'phải duy nhất không phân biệt hoa/thường, độ dài 1..30 ký tự sau trim.',
    inputSchema: {
      type: 'object',
      properties: {
        name: strProp('Tên nhãn (1..30 ký tự sau khi loại khoảng trắng).'),
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_tag_to_task',
    description:
      'Gán một nhãn đang tồn tại vào một công việc. Thao tác bền vững ' +
      '(idempotent): gán lại cùng nhãn không tạo bản sao.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: strProp('Định danh công việc.'),
        tagId: strProp('Định danh nhãn cần gán.'),
      },
      required: ['taskId', 'tagId'],
      additionalProperties: false,
    },
  },
  {
    name: 'remove_tag_from_task',
    description: 'Gỡ một nhãn khỏi một công việc.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: strProp('Định danh công việc.'),
        tagId: strProp('Định danh nhãn cần gỡ.'),
      },
      required: ['taskId', 'tagId'],
      additionalProperties: false,
    },
  },
];

// --- Đóng băng sâu để đảm bảo bất biến lúc chạy -------------------------------

/** Đóng băng đệ quy một giá trị (object/array) để chống thay đổi runtime. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

/**
 * Danh mục bất biến gồm đúng 14 MCP_Tool. Đây là nguồn dữ liệu duy nhất cho
 * phản hồi `tools/list` và cho luồng xử lý lời gọi ở Task 12.3.
 *
 * The optional `verbosity` parameter is injected (without touching the
 * `required` set) into the Task-returning tools so callers can opt into a
 * compact, token-efficient response while the default stays fully backward
 * compatible.
 */
const TOOL_DEFINITIONS_WITH_VERBOSITY: readonly McpToolDefinition[] =
  TOOL_DEFINITIONS.map((tool) =>
    VERBOSITY_AWARE_TOOLS.has(tool.name)
      ? {
          ...tool,
          inputSchema: {
            ...tool.inputSchema,
            properties: { ...tool.inputSchema.properties, verbosity: verbosityProp() },
          },
        }
      : tool,
  );

export const MCP_TOOLS: readonly McpToolDefinition[] = deepFreeze(
  TOOL_DEFINITIONS_WITH_VERBOSITY,
);

/** Số lượng MCP_Tool theo yêu cầu (Req 7.1). */
export const MCP_TOOL_COUNT = 14;

/** Bộ tên 14 công cụ (theo đúng thứ tự trong danh mục). */
export const MCP_TOOL_NAMES: readonly string[] = Object.freeze(
  MCP_TOOLS.map((tool) => tool.name),
);

/**
 * Tra cứu nhanh theo tên công cụ. Task 12.3 dùng để khớp tên trong
 * `tools/call`; tên không có trong map ⇒ TOOL_NOT_FOUND.
 */
export const MCP_TOOL_REGISTRY: ReadonlyMap<string, McpToolDefinition> = (() => {
  const map = new Map<string, McpToolDefinition>();
  for (const tool of MCP_TOOLS) {
    map.set(tool.name, tool);
  }
  return map;
})();

/** Lấy định nghĩa công cụ theo tên, hoặc `undefined` nếu không tồn tại. */
export function getMcpTool(name: string): McpToolDefinition | undefined {
  return MCP_TOOL_REGISTRY.get(name);
}
