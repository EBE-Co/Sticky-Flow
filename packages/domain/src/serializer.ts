// @kanban/domain — Task_Serializer.
//
// Pure, I/O-free conversion between an in-memory `Task` and its JSON form
// used for persistence and MCP responses. See design.md "Task_Serializer"
// and Correctness Property 1 (round-trip). Implements Requirements 9.3 and
// 9.5: serialize includes every Task field; deserialize validates structure
// and reports the offending field on invalid input.
//
// This module performs *structural* validation only (presence, type, the
// Subtask_Status enum, and — when the set of existing Column ids is known —
// that `status` names an existing Column). Business-rule validation such as
// length limits lives in the dedicated validation module.

import type {
  ActorType,
  Assignee,
  Creator,
  Note,
  Subtask,
  SubtaskStatus,
  Tag,
  Task,
} from './types.js';
import { validationError } from './errors.js';

/** Tập hợp lệ của Subtask_Status (giá trị runtime, soi chiếu kiểu trong types.ts). */
export const SUBTASK_STATUSES: readonly SubtaskStatus[] = [
  'not done',
  'doing',
  'waiting for input',
  'done',
  'disabled',
];

/** Tập hợp lệ của Actor_Type. */
const ACTOR_TYPES: readonly ActorType[] = ['user', 'agent'];

/** Dạng JSON của một Assignee (avatarUrl chỉ xuất hiện khi có giá trị). */
export interface SerializedAssignee {
  id: string;
  displayName: string;
  avatarUrl?: string;
}

/** Dạng JSON của một Creator. */
export interface SerializedCreator {
  id: string;
  displayName: string;
  type: ActorType;
}

/** Dạng JSON của một Subtask. */
export interface SerializedSubtask {
  id: string;
  title: string;
  status: SubtaskStatus;
}

/** Dạng JSON của một Note. */
export interface SerializedNote {
  id: string;
  content: string;
  authorId: string;
  authorName: string;
  createdAt: string;
}

/** Dạng JSON của một Tag. */
export interface SerializedTag {
  id: string;
  name: string;
}

/**
 * Dạng JSON của một Task: chứa đầy đủ mọi trường, không mất mát thông tin,
 * và có thể đưa qua `JSON.stringify` an toàn (Req 9.3).
 */
export interface SerializedTask {
  id: string;
  title: string;
  description: string;
  category: string;
  assignee: SerializedAssignee | null;
  creator: SerializedCreator;
  status: string;
  subtasks: SerializedSubtask[];
  notes: SerializedNote[];
  tags: SerializedTag[];
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Tùy chọn cho `deserializeTask`. */
export interface DeserializeTaskOptions {
  /**
   * Tập định danh Column đang tồn tại. Khi được cung cấp, `status` của Task
   * phải thuộc tập này (Req 9.5); khi bỏ trống, bỏ qua kiểm tra tồn tại
   * Column (ví dụ khi danh sách Column chưa biết tại thời điểm giải tuần tự).
   */
  validColumnIds?: Set<string> | readonly string[];
}

/**
 * Tuần tự hóa một Task thành đối tượng JSON-serializable chứa toàn bộ trường
 * (Req 9.3). Hàm thuần, lossless: sao chép sâu các mảng/đối tượng con để kết
 * quả độc lập với Task gốc và round-trip được qua `deserializeTask`.
 */
export function serializeTask(task: Task): SerializedTask {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    category: task.category,
    assignee:
      task.assignee === null
        ? null
        : serializeAssignee(task.assignee),
    creator: {
      id: task.creator.id,
      displayName: task.creator.displayName,
      type: task.creator.type,
    },
    status: task.status,
    subtasks: task.subtasks.map((s) => ({
      id: s.id,
      title: s.title,
      status: s.status,
    })),
    notes: task.notes.map((n) => ({
      id: n.id,
      content: n.content,
      authorId: n.authorId,
      authorName: n.authorName,
      createdAt: n.createdAt,
    })),
    tags: task.tags.map((t) => ({ id: t.id, name: t.name })),
    archived: task.archived,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

function serializeAssignee(assignee: Assignee): SerializedAssignee {
  return assignee.avatarUrl === undefined
    ? { id: assignee.id, displayName: assignee.displayName }
    : {
        id: assignee.id,
        displayName: assignee.displayName,
        avatarUrl: assignee.avatarUrl,
      };
}

/**
 * Tiện ích đối xứng với `serializeTask`: trả về chuỗi JSON của một Task.
 */
export function serializeTaskToString(task: Task): string {
  return JSON.stringify(serializeTask(task));
}

// ---------------------------------------------------------------------------
// Deserialization + structural validation (Req 9.5)
// ---------------------------------------------------------------------------

/** Kiểm tra một giá trị là object thuần (không null, không mảng). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Lấy ra string bắt buộc tại `key`, ném VALIDATION_ERROR nếu thiếu/sai kiểu. */
function requireString(
  source: Record<string, unknown>,
  key: string,
  fieldPath: string = key,
): string {
  if (!(key in source)) {
    throw validationError(`Thiếu trường bắt buộc: ${fieldPath}`, fieldPath);
  }
  const value = source[key];
  if (typeof value !== 'string') {
    throw validationError(`Trường ${fieldPath} phải là chuỗi`, fieldPath);
  }
  return value;
}

/** Lấy ra boolean bắt buộc tại `key`. */
function requireBoolean(
  source: Record<string, unknown>,
  key: string,
  fieldPath: string = key,
): boolean {
  if (!(key in source)) {
    throw validationError(`Thiếu trường bắt buộc: ${fieldPath}`, fieldPath);
  }
  const value = source[key];
  if (typeof value !== 'boolean') {
    throw validationError(`Trường ${fieldPath} phải là boolean`, fieldPath);
  }
  return value;
}

/** Lấy ra mảng bắt buộc tại `key`. */
function requireArray(
  source: Record<string, unknown>,
  key: string,
  fieldPath: string = key,
): unknown[] {
  if (!(key in source)) {
    throw validationError(`Thiếu trường bắt buộc: ${fieldPath}`, fieldPath);
  }
  const value = source[key];
  if (!Array.isArray(value)) {
    throw validationError(`Trường ${fieldPath} phải là mảng`, fieldPath);
  }
  return value;
}

/** Lấy ra object bắt buộc tại `key`. */
function requireObject(
  source: Record<string, unknown>,
  key: string,
  fieldPath: string = key,
): Record<string, unknown> {
  if (!(key in source)) {
    throw validationError(`Thiếu trường bắt buộc: ${fieldPath}`, fieldPath);
  }
  const value = source[key];
  if (!isPlainObject(value)) {
    throw validationError(`Trường ${fieldPath} phải là đối tượng`, fieldPath);
  }
  return value;
}

function deserializeActorType(
  source: Record<string, unknown>,
  key: string,
  fieldPath: string = key,
): ActorType {
  const value = requireString(source, key, fieldPath);
  if (!(ACTOR_TYPES as readonly string[]).includes(value)) {
    throw validationError(
      `Trường ${fieldPath} không thuộc tập Actor_Type hợp lệ: ${value}`,
      fieldPath,
    );
  }
  return value as ActorType;
}

function deserializeCreator(source: Record<string, unknown>): Creator {
  const creator = requireObject(source, 'creator');
  return {
    id: requireString(creator, 'id', 'creator.id'),
    displayName: requireString(creator, 'displayName', 'creator.displayName'),
    type: deserializeActorType(creator, 'type', 'creator.type'),
  };
}

function deserializeAssignee(source: Record<string, unknown>): Assignee | null {
  if (!('assignee' in source)) {
    throw validationError('Thiếu trường bắt buộc: assignee', 'assignee');
  }
  const value = source['assignee'];
  if (value === null) {
    return null;
  }
  if (!isPlainObject(value)) {
    throw validationError(
      'Trường assignee phải là đối tượng hoặc null',
      'assignee',
    );
  }
  const assignee: Assignee = {
    id: requireString(value, 'id', 'assignee.id'),
    displayName: requireString(value, 'displayName', 'assignee.displayName'),
  };
  if ('avatarUrl' in value && value['avatarUrl'] !== undefined) {
    if (typeof value['avatarUrl'] !== 'string') {
      throw validationError(
        'Trường assignee.avatarUrl phải là chuỗi',
        'assignee.avatarUrl',
      );
    }
    assignee.avatarUrl = value['avatarUrl'];
  }
  return assignee;
}

function deserializeSubtask(value: unknown, index: number): Subtask {
  const field = `subtasks[${index}]`;
  if (!isPlainObject(value)) {
    throw validationError(`Trường ${field} phải là đối tượng`, field);
  }
  const status = requireString(value, 'status', `${field}.status`);
  if (!(SUBTASK_STATUSES as readonly string[]).includes(status)) {
    throw validationError(
      `Trường ${field}.status ngoài tập Subtask_Status hợp lệ: ${status}`,
      `${field}.status`,
    );
  }
  return {
    id: requireString(value, 'id', `${field}.id`),
    title: requireString(value, 'title', `${field}.title`),
    status: status as SubtaskStatus,
  };
}

function deserializeNote(value: unknown, index: number): Note {
  const field = `notes[${index}]`;
  if (!isPlainObject(value)) {
    throw validationError(`Trường ${field} phải là đối tượng`, field);
  }
  return {
    id: requireString(value, 'id', `${field}.id`),
    content: requireString(value, 'content', `${field}.content`),
    authorId: requireString(value, 'authorId', `${field}.authorId`),
    authorName: requireString(value, 'authorName', `${field}.authorName`),
    createdAt: requireString(value, 'createdAt', `${field}.createdAt`),
  };
}

function deserializeTag(value: unknown, index: number): Tag {
  const field = `tags[${index}]`;
  if (!isPlainObject(value)) {
    throw validationError(`Trường ${field} phải là đối tượng`, field);
  }
  return {
    id: requireString(value, 'id', `${field}.id`),
    name: requireString(value, 'name', `${field}.name`),
  };
}

/**
 * Giải tuần tự JSON (object đã parse) trở lại một Task, kiểm tra cấu trúc đầy
 * đủ (Req 9.5). Ném `AppError` mã `VALIDATION_ERROR` với `field` mô tả trường
 * vi phạm khi: thiếu trường bắt buộc, sai kiểu dữ liệu, `status` không thuộc
 * một Column đang tồn tại (chỉ khi `validColumnIds` được cung cấp), hoặc một
 * Subtask_Status ngoài tập hợp lệ. Hàm thuần: không thay đổi đầu vào và không
 * gây tác dụng phụ.
 */
export function deserializeTask(
  json: unknown,
  options: DeserializeTaskOptions = {},
): Task {
  if (!isPlainObject(json)) {
    throw validationError('Dữ liệu Task phải là một đối tượng JSON');
  }

  const status = requireString(json, 'status');
  const validColumnIds = options.validColumnIds;
  if (validColumnIds !== undefined) {
    const known =
      validColumnIds instanceof Set
        ? validColumnIds
        : new Set(validColumnIds);
    if (!known.has(status)) {
      throw validationError(
        `Trường status không thuộc một Column đang tồn tại: ${status}`,
        'status',
      );
    }
  }

  const subtasksRaw = requireArray(json, 'subtasks');
  const notesRaw = requireArray(json, 'notes');
  const tagsRaw = requireArray(json, 'tags');

  return {
    id: requireString(json, 'id'),
    title: requireString(json, 'title'),
    description: requireString(json, 'description'),
    category: requireString(json, 'category'),
    assignee: deserializeAssignee(json),
    creator: deserializeCreator(json),
    status,
    subtasks: subtasksRaw.map((s, i) => deserializeSubtask(s, i)),
    notes: notesRaw.map((n, i) => deserializeNote(n, i)),
    tags: tagsRaw.map((t, i) => deserializeTag(t, i)),
    archived: requireBoolean(json, 'archived'),
    createdAt: requireString(json, 'createdAt'),
    updatedAt: requireString(json, 'updatedAt'),
  };
}

/**
 * Tiện ích đối xứng với `serializeTaskToString`: parse chuỗi JSON rồi giải
 * tuần tự. JSON sai cú pháp ⇒ `VALIDATION_ERROR`.
 */
export function deserializeTaskFromString(
  text: string,
  options: DeserializeTaskOptions = {},
): Task {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw validationError('Chuỗi JSON không hợp lệ');
  }
  return deserializeTask(parsed, options);
}
