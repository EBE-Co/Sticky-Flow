import { describe, it, expect } from 'vitest';
import {
  deserializeTask,
  deserializeTaskFromString,
  type SerializedTask,
} from './serializer.js';
import { AppError } from './errors.js';

// Unit tests for Task 4.3 — giải tuần tự dữ liệu JSON không hợp lệ (Req 9.5).
//
// `deserializeTask` performs structural validation only. For every invalid
// input shape it MUST throw an `AppError` with code `VALIDATION_ERROR` and a
// `field` naming the offending data, while leaving the input object untouched
// (it is a pure function — "không thay đổi dữ liệu đã lưu khác"). The
// exhaustive round-trip property test (4.2) and the wiring sanity checks (in
// serializer.test.ts) live elsewhere; this file focuses solely on the failure
// paths described by Requirement 9.5.

/** A fully-valid serialized Task; cloned fresh per test so cases stay isolated. */
function validSerializedTask(): SerializedTask {
  return {
    id: 'task-1',
    title: 'Viết test giải tuần tự',
    description: 'mô tả',
    category: 'backend',
    assignee: { id: 'u1', displayName: 'Anh', avatarUrl: 'https://x/a.png' },
    creator: { id: 'u2', displayName: 'Bình', type: 'user' },
    status: 'col-todo',
    subtasks: [
      { id: 's1', title: 'phân tích', status: 'done' },
      { id: 's2', title: 'cài đặt', status: 'doing' },
    ],
    notes: [
      {
        id: 'n1',
        content: 'ghi chú',
        authorId: 'u2',
        authorName: 'Bình',
        createdAt: '2024-01-01T00:00:00Z',
      },
    ],
    tags: [{ id: 't1', name: 'urgent' }],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-02T00:00:00Z',
  };
}

/** Deep clone via JSON round-trip; the fixture is plain JSON data. */
function clone(value: SerializedTask): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

/**
 * Assert that `fn` throws an AppError with code VALIDATION_ERROR and, when
 * `expectedField` is provided, that `field` names the offending data.
 */
function expectValidationError(fn: () => unknown, expectedField?: string): void {
  expect(fn).toThrowError(AppError);
  try {
    fn();
    throw new Error('expected deserialize to throw, but it returned');
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.code).toBe('VALIDATION_ERROR');
    expect(appErr.message).toBeTruthy();
    if (expectedField !== undefined) {
      expect(appErr.field).toBe(expectedField);
    }
  }
}

describe('@kanban/domain Task_Serializer — giải tuần tự JSON không hợp lệ (Req 9.5)', () => {
  it('giải tuần tự dữ liệu hợp lệ thành công (baseline cho các ca lỗi)', () => {
    expect(() => deserializeTask(validSerializedTask())).not.toThrow();
  });

  it('từ chối giá trị gốc không phải đối tượng JSON', () => {
    for (const notObject of [null, undefined, 42, 'chuỗi', true, [1, 2, 3]]) {
      expectValidationError(() => deserializeTask(notObject));
    }
  });

  // --- Thiếu trường bắt buộc ở cấp cao nhất --------------------------------

  const requiredTopLevelFields = [
    'id',
    'title',
    'description',
    'category',
    'assignee',
    'creator',
    'status',
    'subtasks',
    'notes',
    'tags',
    'archived',
    'createdAt',
    'updatedAt',
  ] as const;

  for (const field of requiredTopLevelFields) {
    it(`báo lỗi nêu rõ trường khi thiếu "${field}"`, () => {
      const json = clone(validSerializedTask());
      delete json[field];
      expectValidationError(() => deserializeTask(json), field);
    });
  }

  // --- Sai kiểu dữ liệu ở cấp cao nhất -------------------------------------

  it('từ chối title sai kiểu (số thay vì chuỗi)', () => {
    const json = clone(validSerializedTask());
    json['title'] = 123;
    expectValidationError(() => deserializeTask(json), 'title');
  });

  it('từ chối description sai kiểu (số thay vì chuỗi)', () => {
    const json = clone(validSerializedTask());
    json['description'] = 0;
    expectValidationError(() => deserializeTask(json), 'description');
  });

  it('từ chối archived sai kiểu (chuỗi thay vì boolean)', () => {
    const json = clone(validSerializedTask());
    json['archived'] = 'false';
    expectValidationError(() => deserializeTask(json), 'archived');
  });

  it('từ chối subtasks không phải mảng', () => {
    const json = clone(validSerializedTask());
    json['subtasks'] = { not: 'an array' };
    expectValidationError(() => deserializeTask(json), 'subtasks');
  });

  it('từ chối notes không phải mảng', () => {
    const json = clone(validSerializedTask());
    json['notes'] = 'nope';
    expectValidationError(() => deserializeTask(json), 'notes');
  });

  it('từ chối tags không phải mảng', () => {
    const json = clone(validSerializedTask());
    json['tags'] = 5;
    expectValidationError(() => deserializeTask(json), 'tags');
  });

  it('từ chối creator không phải đối tượng', () => {
    const json = clone(validSerializedTask());
    json['creator'] = 'Bình';
    expectValidationError(() => deserializeTask(json), 'creator');
  });

  it('từ chối assignee sai kiểu (số — không phải đối tượng/null)', () => {
    const json = clone(validSerializedTask());
    json['assignee'] = 7;
    expectValidationError(() => deserializeTask(json), 'assignee');
  });

  it('từ chối createdAt sai kiểu (số thay vì chuỗi)', () => {
    const json = clone(validSerializedTask());
    json['createdAt'] = 1700000000;
    expectValidationError(() => deserializeTask(json), 'createdAt');
  });

  // --- Sai kiểu / thiếu trường lồng nhau -----------------------------------

  it('từ chối creator.type ngoài tập Actor_Type', () => {
    const json = clone(validSerializedTask());
    (json['creator'] as Record<string, unknown>)['type'] = 'robot';
    expectValidationError(() => deserializeTask(json), 'creator.type');
  });

  it('từ chối assignee thiếu id', () => {
    const json = clone(validSerializedTask());
    delete (json['assignee'] as Record<string, unknown>)['id'];
    expectValidationError(() => deserializeTask(json), 'assignee.id');
  });

  it('từ chối assignee.avatarUrl sai kiểu', () => {
    const json = clone(validSerializedTask());
    (json['assignee'] as Record<string, unknown>)['avatarUrl'] = 42;
    expectValidationError(() => deserializeTask(json), 'assignee.avatarUrl');
  });

  it('từ chối subtask thiếu id', () => {
    const json = clone(validSerializedTask());
    delete (json['subtasks'] as Record<string, unknown>[])[0]['id'];
    expectValidationError(() => deserializeTask(json), 'subtasks[0].id');
  });

  it('từ chối subtask.status sai kiểu (không phải chuỗi)', () => {
    const json = clone(validSerializedTask());
    (json['subtasks'] as Record<string, unknown>[])[0]['status'] = 99;
    expectValidationError(() => deserializeTask(json), 'subtasks[0].status');
  });

  it('từ chối phần tử subtask không phải đối tượng', () => {
    const json = clone(validSerializedTask());
    (json['subtasks'] as unknown[])[1] = 'không phải object';
    expectValidationError(() => deserializeTask(json), 'subtasks[1]');
  });

  it('từ chối note thiếu content', () => {
    const json = clone(validSerializedTask());
    delete (json['notes'] as Record<string, unknown>[])[0]['content'];
    expectValidationError(() => deserializeTask(json), 'notes[0].content');
  });

  it('từ chối tag thiếu name', () => {
    const json = clone(validSerializedTask());
    delete (json['tags'] as Record<string, unknown>[])[0]['name'];
    expectValidationError(() => deserializeTask(json), 'tags[0].name');
  });

  // --- Subtask_Status ngoài tập hợp lệ -------------------------------------

  it('từ chối Subtask_Status ngoài tập hợp lệ, nêu rõ trường status của subtask', () => {
    const json = clone(validSerializedTask());
    (json['subtasks'] as Record<string, unknown>[])[0]['status'] = 'almost done';
    expectValidationError(() => deserializeTask(json), 'subtasks[0].status');
  });

  // --- status không thuộc Column đang tồn tại (khi cung cấp validColumnIds) -

  it('từ chối status không thuộc validColumnIds, nêu rõ trường "status"', () => {
    const json = validSerializedTask();
    expectValidationError(
      () => deserializeTask(json, { validColumnIds: ['col-doing', 'col-done'] }),
      'status',
    );
  });

  it('chấp nhận status khi nó thuộc validColumnIds', () => {
    const json = validSerializedTask();
    expect(
      deserializeTask(json, { validColumnIds: ['col-todo'] }).status,
    ).toBe('col-todo');
  });

  it('chấp nhận status với validColumnIds dạng Set', () => {
    const json = validSerializedTask();
    expect(
      deserializeTask(json, { validColumnIds: new Set(['col-todo']) }).status,
    ).toBe('col-todo');
  });

  // --- Chuỗi JSON sai cú pháp ----------------------------------------------

  it('deserializeTaskFromString ném VALIDATION_ERROR với JSON sai cú pháp', () => {
    expectValidationError(() => deserializeTaskFromString('{ không phải json'));
    expectValidationError(() => deserializeTaskFromString(''));
    expectValidationError(() => deserializeTaskFromString('[1, 2,'));
  });

  it('deserializeTaskFromString lan truyền lỗi cấu trúc kèm tên trường', () => {
    const json = clone(validSerializedTask());
    delete json['title'];
    expectValidationError(
      () => deserializeTaskFromString(JSON.stringify(json)),
      'title',
    );
  });

  // --- Tính thuần khiết: không thay đổi dữ liệu đầu vào --------------------

  it('không thay đổi đối tượng đầu vào khi gặp dữ liệu không hợp lệ', () => {
    const json = clone(validSerializedTask());
    json['archived'] = 'không phải boolean';
    const before = JSON.stringify(json);
    expectValidationError(() => deserializeTask(json), 'archived');
    expect(JSON.stringify(json)).toBe(before);
  });
});
