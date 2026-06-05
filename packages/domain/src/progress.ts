// @kanban/domain — logic tiến độ (Progress) và biểu tượng trạng thái tiêu đề.
//
// Pure, I/O-free. Suy ra hai đại lượng hiển thị trực tiếp từ danh sách
// Subtask của một Task:
//   - `computeProgress`  : phần trăm hoàn thành (Req 15).
//   - `deriveTitleIcon`  : biểu tượng trạng thái góc trên-trái tiêu đề (Req 16).
// Cả hai là hàm thuần để có thể kiểm thử thuộc tính độc lập với I/O.

import type { Subtask, SubtaskStatus, TitleIcon } from './types.js';

/**
 * Trọng số tiến độ theo Subtask_Status (Req 15.1):
 * `not done`=0, `doing`=50, `waiting for input`=50, `done`=100.
 * `disabled` không có trọng số vì bị loại khỏi phép tính.
 */
const PROGRESS_WEIGHT: Readonly<Record<Exclude<SubtaskStatus, 'disabled'>, number>> = {
  'not done': 0,
  doing: 50,
  'waiting for input': 50,
  done: 100,
};

/** Subtask được "đếm" trong tính tiến độ là Subtask không ở trạng thái `disabled`. */
function isCountable(subtask: Subtask): boolean {
  return subtask.status !== 'disabled';
}

/**
 * Tính Progress của một Task từ danh sách Subtask (Req 15).
 *
 * Quy tắc:
 * - Loại các Subtask `disabled` khỏi phép tính (Req 15.1).
 * - Nếu không còn Subtask "đếm được" (không có Subtask, hoặc tất cả `disabled`)
 *   ⇒ trả về 0 (Req 15.3).
 * - Ngược lại trả về trung bình cộng các trọng số của Subtask đếm được, làm
 *   tròn đến số nguyên gần nhất, nằm trong [0,100] (Req 15.2). Khi mọi Subtask
 *   đếm được đều `done`, trung bình bằng 100 (Req 15.6).
 *
 * @param subtasks Danh sách Subtask của Task.
 * @returns Số nguyên trong [0,100].
 */
export function computeProgress(subtasks: readonly Subtask[]): number {
  const countable = subtasks.filter(isCountable);
  if (countable.length === 0) {
    return 0;
  }
  const total = countable.reduce(
    (sum, subtask) => sum + PROGRESS_WEIGHT[subtask.status as Exclude<SubtaskStatus, 'disabled'>],
    0,
  );
  const mean = total / countable.length;
  // Trung bình của các trọng số (mỗi cái trong [0,100]) luôn nằm trong [0,100];
  // clamp chỉ để phòng thủ trước sai số dấu phẩy động.
  const rounded = Math.round(mean);
  return Math.min(100, Math.max(0, rounded));
}

/**
 * Suy ra biểu tượng trạng thái cho tiêu đề Task theo thứ tự ưu tiên (Req 16):
 *
 *   1. Có ≥1 Subtask `waiting for input`            ⇒ `waiting` (Req 16.1).
 *   2. Ngược lại, có ≥1 Subtask `doing`             ⇒ `doing`   (Req 16.2).
 *   3. Ngược lại, có ≥1 Subtask không `disabled` và
 *      mọi Subtask không `disabled` đều `done`      ⇒ `done`    (Req 16.5).
 *   4. Ngược lại                                     ⇒ `none`    (Req 16.3).
 *
 * @param subtasks Danh sách Subtask của Task.
 * @returns Biểu tượng trạng thái suy ra.
 */
export function deriveTitleIcon(subtasks: readonly Subtask[]): TitleIcon {
  if (subtasks.some((s) => s.status === 'waiting for input')) {
    return 'waiting';
  }
  if (subtasks.some((s) => s.status === 'doing')) {
    return 'doing';
  }
  const countable = subtasks.filter(isCountable);
  if (countable.length > 0 && countable.every((s) => s.status === 'done')) {
    return 'done';
  }
  return 'none';
}
