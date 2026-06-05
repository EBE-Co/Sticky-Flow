// @kanban/domain — input validation for Task-related text fields.
//
// Pure, I/O-free predicates that enforce the length bounds defined in the
// requirements. Length is measured in JavaScript string units (`.length`),
// matching the rest of the domain layer. Fields with a lower bound of 1 are
// validated *after* trimming leading/trailing whitespace, so a value made up
// solely of whitespace is rejected. Max-only limits (description, category)
// are measured on the raw input, matching Req 2.5 ("dài quá N ký tự").
//
// Validates: Requirements 2.4, 2.5, 13.5, 14.2

/** Độ dài tối đa của tiêu đề Task (sau trim). */
export const TASK_TITLE_MAX_LENGTH = 200;
/** Độ dài tối đa của tiêu đề Subtask (sau trim). */
export const SUBTASK_TITLE_MAX_LENGTH = 200;
/** Độ dài tối đa của nội dung Note (sau trim). */
export const NOTE_CONTENT_MAX_LENGTH = 2000;
/** Độ dài tối đa của mô tả Task. */
export const DESCRIPTION_MAX_LENGTH = 2000;
/** Độ dài tối đa của category (nhãn phân loại) Task. */
export const CATEGORY_MAX_LENGTH = 50;

/**
 * True iff `raw`, after trimming, has length in `[1, max]`.
 * Whitespace-only input is invalid (trimmed length is 0).
 */
function isTrimmedLengthInRange(raw: string, max: number): boolean {
  const length = raw.trim().length;
  return length >= 1 && length <= max;
}

/**
 * Tiêu đề Task hợp lệ ⇔ 1..200 ký tự sau khi trim (Req 2.4, 2.5).
 * Chuỗi rỗng hoặc chỉ gồm khoảng trắng ⇒ không hợp lệ.
 */
export function isValidTaskTitle(raw: string): boolean {
  return isTrimmedLengthInRange(raw, TASK_TITLE_MAX_LENGTH);
}

/**
 * Tiêu đề Subtask hợp lệ ⇔ 1..200 ký tự sau khi trim (Req 14.2).
 */
export function isValidSubtaskTitle(raw: string): boolean {
  return isTrimmedLengthInRange(raw, SUBTASK_TITLE_MAX_LENGTH);
}

/**
 * Nội dung Note hợp lệ ⇔ 1..2000 ký tự sau khi trim (Req 13.5).
 */
export function isValidNoteContent(raw: string): boolean {
  return isTrimmedLengthInRange(raw, NOTE_CONTENT_MAX_LENGTH);
}

/**
 * Mô tả Task hợp lệ ⇔ tối đa 2000 ký tự (Req 2.5). Mô tả rỗng hợp lệ
 * (mặc định là ''); không có cận dưới.
 */
export function isValidDescription(raw: string): boolean {
  return raw.length <= DESCRIPTION_MAX_LENGTH;
}

/**
 * Category Task hợp lệ ⇔ tối đa 50 ký tự (Req 2.5). Category rỗng hợp lệ
 * (mặc định là ''); không có cận dưới.
 */
export function isValidCategory(raw: string): boolean {
  return raw.length <= CATEGORY_MAX_LENGTH;
}

/** Độ dài tối đa của tên Project hoặc Board (sau trim). */
export const MANAGEMENT_NAME_MAX_LENGTH = 120;
/** Độ dài tối đa của key Role/Permission (sau trim). */
export const MANAGEMENT_KEY_MAX_LENGTH = 100;
/** Độ dài tối đa của mô tả Project/Role/Permission. */
export const MANAGEMENT_DESCRIPTION_MAX_LENGTH = 1000;

/** Tên Project/Board hợp lệ ⇔ 1..120 ký tự sau khi trim. */
export function isValidManagementName(raw: string): boolean {
  return isTrimmedLengthInRange(raw, MANAGEMENT_NAME_MAX_LENGTH);
}

/** Key Role/Permission hợp lệ, ví dụ `project:manage` hoặc `admin`. */
export function isValidManagementKey(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    trimmed.length >= 1 &&
    trimmed.length <= MANAGEMENT_KEY_MAX_LENGTH &&
    /^[a-z][a-z0-9:_-]*$/.test(trimmed)
  );
}

/** Mô tả quản trị hợp lệ; chuỗi rỗng được phép. */
export function isValidManagementDescription(raw: string): boolean {
  return raw.length <= MANAGEMENT_DESCRIPTION_MAX_LENGTH;
}

/** Username hợp lệ cho account creation và uniqueness lookup. */
export function isValidUsername(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.length >= 3 && trimmed.length <= 255 && /^[a-zA-Z0-9._-]+$/.test(trimmed);
}
