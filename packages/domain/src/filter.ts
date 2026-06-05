// @kanban/domain — display filtering (Req 20).
//
// Pure, I/O-free filtering used to decide which Task_Card are shown on the
// Kanban_Board. Filtering NEVER mutates the input array or any Task — it only
// narrows the set of Task that is returned for display (Req 20.7, 18.6).

import type { Task, TaskFilter } from './types.js';

/**
 * Áp dụng Task_Filter để chọn tập Task sẽ hiển thị (Req 20.2–20.5, 20.7, 20.8).
 *
 * Quy tắc (giao điều kiện — AND):
 * 1. Luôn loại các Task có `archived === true` (Req 20.8).
 * 2. Lọc theo tiêu đề: nếu `filter.titleQuery` sau `trim()` có ≥1 ký tự, chỉ
 *    giữ Task có `title` chứa chuỗi đó theo kiểu KHÔNG phân biệt hoa/thường
 *    (Req 20.2). Chuỗi rỗng sau trim ⇒ không lọc theo tiêu đề (Req 20.5).
 * 3. Lọc theo Creator: nếu `filter.creatorId !== null`, chỉ giữ Task có
 *    `creator.id` trùng đúng giá trị đó (Req 20.3). `null` ⇒ không lọc theo
 *    Creator. Khi cả hai bộ lọc cùng đặt thì áp dụng đồng thời (Req 20.4).
 *
 * Hàm thuần: KHÔNG đột biến mảng đầu vào hay bất kỳ Task nào; trả về một mảng
 * mới gồm các tham chiếu Task gốc theo đúng thứ tự xuất hiện ban đầu
 * (Req 20.7).
 *
 * @param tasks  Danh sách Task nguồn (không bị thay đổi).
 * @param filter Bộ lọc hiển thị (tiêu đề + Creator).
 * @returns Mảng mới gồm các Task thỏa mọi điều kiện lọc.
 */
export function applyTaskFilter(tasks: Task[], filter: TaskFilter): Task[] {
  // Chuẩn hóa một lần để tránh tính lại trong vòng lặp.
  const normalizedQuery = filter.titleQuery.trim().toLowerCase();
  const hasTitleFilter = normalizedQuery.length > 0;
  const hasCreatorFilter = filter.creatorId !== null;

  return tasks.filter((task) => {
    // (1) Luôn loại Task đã lưu trữ.
    if (task.archived) {
      return false;
    }
    // (2) Lọc tiêu đề (không phân biệt hoa/thường), nếu có.
    if (hasTitleFilter && !task.title.toLowerCase().includes(normalizedQuery)) {
      return false;
    }
    // (3) Lọc theo Creator, nếu có.
    if (hasCreatorFilter && task.creator.id !== filter.creatorId) {
      return false;
    }
    return true;
  });
}
