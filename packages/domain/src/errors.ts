// @kanban/domain — coded error system.
//
// Pure, I/O-free error model shared by server and client. Every business
// error is represented by a machine-readable `code`, a human-readable
// `message`, and (for validation errors) an optional `field` naming the
// offending parameter. The same error model maps to HTTP (REST) and
// JSON-RPC (MCP) at the edges. See design.md "Error Handling".

/**
 * Tập mã lỗi nghiệp vụ. Giữ là object hằng + union để vừa có giá trị
 * runtime (dùng làm khóa ánh xạ HTTP/JSON-RPC) vừa có kiểu chặt chẽ, mà
 * không vi phạm `isolatedModules`/`verbatimModuleSyntax`.
 */
export const ErrorCode = {
  /** Tham số/biểu mẫu không hợp lệ; kèm trường lỗi nếu có. */
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  /** Task không tồn tại. */
  TASK_NOT_FOUND: 'TASK_NOT_FOUND',
  /** Column đích không tồn tại. */
  COLUMN_NOT_FOUND: 'COLUMN_NOT_FOUND',
  /** Người dùng được gán không tồn tại. */
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  /** Tag không tồn tại. */
  TAG_NOT_FOUND: 'TAG_NOT_FOUND',
  /** Không phân giải được Project (ví dụ: MCP create_task không có project). */
  PROJECT_NOT_FOUND: 'PROJECT_NOT_FOUND',
  /** Subtask không tồn tại. */
  SUBTASK_NOT_FOUND: 'SUBTASK_NOT_FOUND',
  /** Tên Column/Tag trùng. */
  DUPLICATE_NAME: 'DUPLICATE_NAME',
  /** Tên MCP_Tool không khớp. */
  TOOL_NOT_FOUND: 'TOOL_NOT_FOUND',
  /** Xác thực thất bại (UI/MCP). */
  AUTH_FAILED: 'AUTH_FAILED',
  /** Ghi/nạp Database thất bại. */
  PERSISTENCE_ERROR: 'PERSISTENCE_ERROR',
  /** Ghi Change_Log_Entry thất bại. */
  AUDIT_WRITE_ERROR: 'AUDIT_WRITE_ERROR',
  /** Thiếu biến môi trường bắt buộc. */
  CONFIG_ERROR: 'CONFIG_ERROR',
} as const;

/** Union các mã lỗi nghiệp vụ. */
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Tùy chọn bổ sung khi khởi tạo một AppError. */
export interface AppErrorOptions {
  /** Tên trường gây lỗi (dùng cho VALIDATION_ERROR nêu rõ trường). */
  field?: string;
  /** Lỗi gốc gây ra lỗi này (giữ chuỗi nguyên nhân). */
  cause?: unknown;
}

/**
 * Lỗi nghiệp vụ có mã. Mang `code`, `message` dễ đọc và (tùy chọn) `field`.
 * Dùng `instanceof AppError` để phân loại; dùng `toJSON()` để tuần tự hóa
 * an toàn cho HTTP/JSON-RPC.
 */
export class AppError extends Error {
  /** Mã lỗi máy đọc được. */
  readonly code: ErrorCode;
  /** Tên trường gây lỗi (nếu có). */
  readonly field?: string;

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    if (options.field !== undefined) {
      this.field = options.field;
    }
    // Giữ prototype chuẩn khi biên dịch xuống ES cũ / qua nhiều realm.
    Object.setPrototypeOf(this, AppError.prototype);
  }

  /** Dạng tuần tự hóa an toàn (không lộ stack/cause). */
  toJSON(): { code: ErrorCode; message: string; field?: string } {
    return this.field === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, field: this.field };
  }
}

/** Type guard: kiểm tra một giá trị có phải AppError. */
export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

/**
 * Lỗi xác thực tham số/biểu mẫu. `field` nêu rõ trường vi phạm khi áp dụng.
 */
export function validationError(message: string, field?: string): AppError {
  return new AppError(ErrorCode.VALIDATION_ERROR, message, { field });
}

/** Task không tồn tại. */
export function taskNotFound(taskId: string): AppError {
  return new AppError(ErrorCode.TASK_NOT_FOUND, `Task không tồn tại: ${taskId}`);
}

/** Column đích không tồn tại. */
export function columnNotFound(columnId: string): AppError {
  return new AppError(ErrorCode.COLUMN_NOT_FOUND, `Column đích không tồn tại: ${columnId}`);
}

/** Người dùng được gán không tồn tại. */
export function userNotFound(userId: string): AppError {
  return new AppError(ErrorCode.USER_NOT_FOUND, `Người dùng không tồn tại: ${userId}`);
}

/** Tag không tồn tại. */
export function tagNotFound(tagId: string): AppError {
  return new AppError(ErrorCode.TAG_NOT_FOUND, `Tag không tồn tại: ${tagId}`);
}

/** Không phân giải được Project cho thao tác (ví dụ MCP create_task). */
export function projectNotFound(
  message = 'Không tìm thấy Project nào để tạo Task',
): AppError {
  return new AppError(ErrorCode.PROJECT_NOT_FOUND, message);
}

/** Subtask không tồn tại. */
export function subtaskNotFound(subtaskId: string): AppError {
  return new AppError(ErrorCode.SUBTASK_NOT_FOUND, `Subtask không tồn tại: ${subtaskId}`);
}

/** Tên Column/Tag trùng. */
export function duplicateName(message: string, field?: string): AppError {
  return new AppError(ErrorCode.DUPLICATE_NAME, message, { field });
}

/** Tên MCP_Tool không khớp. */
export function toolNotFound(toolName: string): AppError {
  return new AppError(ErrorCode.TOOL_NOT_FOUND, `Công cụ không tồn tại: ${toolName}`);
}

/** Xác thực thất bại — thông điệp chung, không tiết lộ trường sai. */
export function authFailed(message = 'Xác thực thất bại'): AppError {
  return new AppError(ErrorCode.AUTH_FAILED, message);
}

/** Ghi/nạp Database thất bại. */
export function persistenceError(message: string, cause?: unknown): AppError {
  return new AppError(ErrorCode.PERSISTENCE_ERROR, message, { cause });
}

/** Ghi Change_Log_Entry thất bại. */
export function auditWriteError(message: string, cause?: unknown): AppError {
  return new AppError(ErrorCode.AUDIT_WRITE_ERROR, message, { cause });
}

/** Thiếu biến môi trường bắt buộc. */
export function configError(message: string): AppError {
  return new AppError(ErrorCode.CONFIG_ERROR, message);
}
