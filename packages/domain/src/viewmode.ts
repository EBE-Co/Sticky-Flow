// @kanban/domain — View_Mode mapping (Req 18).
//
// Pure, I/O-free mapping that decides which display "lane" a Task belongs to
// under each View_Mode. Mapping NEVER mutates data or Status — it only derives
// a LaneId from a Task's current Column (Req 18.6).
//
// Two view modes (Req 18.1):
//   • "Humanize"  — three base groups: "To Do", "Doing", "Done". A Task's lane
//     is the `baseGroup` of its current Column (Req 18.2).
//   • "Dev/Agent" — the "Doing" group splits into four ordered Spec_Stage lanes
//     [creating spec, code design, task list, execute]; "To Do" and "Done" are
//     shown unchanged (Req 18.3, 18.4). Every Spec_Stage rolls up to "Doing"
//     (Req 18.5).
//
// Invariant (verified by Property 6 / task 3.7):
//   rollupLane(resolveLane(task, columns, 'Dev/Agent'))
//     === resolveLane(task, columns, 'Humanize')
//     === currentColumn.baseGroup

import type { BaseGroup, Column, LaneId, SpecStage, Task, ViewMode } from './types.js';
import { columnNotFound } from './errors.js';

/**
 * Bốn Spec_Stage theo đúng thứ tự quy trình spec-driven mà nhóm "Doing" tách
 * ra ở chế độ "Dev/Agent" (Req 18.3). Mọi Spec_Stage rollup về "Doing".
 */
export const SPEC_STAGES: readonly SpecStage[] = [
  'creating spec',
  'code design',
  'task list',
  'execute',
] as const;

/**
 * Spec_Stage mặc định cho một Task thuộc Base_Group "Doing" khi Column hiện tại
 * của nó KHÔNG nêu rõ một Spec_Stage qua tên cột. Là giai đoạn đầu của quy
 * trình spec-driven ("creating spec").
 */
const DEFAULT_DOING_STAGE: SpecStage = SPEC_STAGES[0];

/** Tra cứu nhanh tên Spec_Stage đã chuẩn hóa (trim + lowercase) → Spec_Stage. */
const SPEC_STAGE_BY_NORMALIZED_NAME: ReadonlyMap<string, SpecStage> = new Map(
  SPEC_STAGES.map((stage) => [stage, stage] as const),
);

/** Tập các Spec_Stage để nhận biết một LaneId có phải Spec_Stage hay không. */
const SPEC_STAGE_SET: ReadonlySet<string> = new Set<string>(SPEC_STAGES);

/** Một LaneId có phải là một Spec_Stage (thuộc nhóm "Doing" đã tách) không? */
export function isSpecStage(lane: LaneId): lane is SpecStage {
  return SPEC_STAGE_SET.has(lane);
}

/**
 * Rollup một LaneId về Base_Group của nó (Req 18.5): mọi Spec_Stage → "Doing";
 * các Base_Group ("To Do" / "Doing" / "Done") ánh xạ về chính nó.
 */
export function rollupLane(lane: LaneId): BaseGroup {
  return isSpecStage(lane) ? 'Doing' : lane;
}

/**
 * Quy ước suy ra Spec_Stage cho một Task thuộc Base_Group "Doing" ở chế độ
 * "Dev/Agent". Vì `Column` chỉ mang `baseGroup` (không mang Spec_Stage), ta suy
 * Spec_Stage từ TÊN cột: nếu tên cột (sau trim + lowercase) trùng đúng một
 * trong bốn Spec_Stage thì dùng giá trị đó; ngược lại mặc định về giai đoạn đầu
 * "creating spec" (`DEFAULT_DOING_STAGE`).
 *
 * Mọi nhánh đều trả về một Spec_Stage, do đó luôn rollup về "Doing" — giữ đúng
 * bất biến giữa hai chế độ xem.
 */
function deriveDoingStage(column: Column): SpecStage {
  const normalized = column.name.trim().toLowerCase();
  return SPEC_STAGE_BY_NORMALIZED_NAME.get(normalized) ?? DEFAULT_DOING_STAGE;
}

/**
 * Xác định "lane" hiển thị của một Task theo View_Mode (Req 18.2–18.5).
 *
 * - Tìm Column hiện tại của Task qua `task.status` (= `Column.id`).
 * - "Humanize": trả về `baseGroup` của Column đó (Req 18.2).
 * - "Dev/Agent": "To Do" và "Done" giữ nguyên; "Doing" ánh xạ thành một
 *   Spec_Stage theo {@link deriveDoingStage} (Req 18.3, 18.4).
 *
 * Hàm thuần: không đột biến Task/Column và không thay đổi Status (Req 18.6).
 *
 * @param task    Task cần xếp lane (dựa trên `task.status`).
 * @param columns Tập Column hợp lệ của bảng.
 * @param mode    View_Mode đang áp dụng.
 * @returns LaneId mà Task được xếp vào theo `mode`.
 * @throws {AppError} mã `COLUMN_NOT_FOUND` nếu `task.status` không khớp Column
 *   nào trong `columns` (dữ liệu không nhất quán; ngoài không gian đầu vào hợp
 *   lệ của Property 6).
 */
export function resolveLane(task: Task, columns: Column[], mode: ViewMode): LaneId {
  const column = columns.find((c) => c.id === task.status);
  if (column === undefined) {
    throw columnNotFound(task.status);
  }

  // "Humanize": lane là chính Base_Group của Column hiện tại.
  if (mode === 'Humanize') {
    return column.baseGroup;
  }

  // "Dev/Agent": chỉ nhóm "Doing" tách thành Spec_Stage; "To Do"/"Done" giữ nguyên.
  if (column.baseGroup === 'Doing') {
    return deriveDoingStage(column);
  }
  return column.baseGroup;
}
