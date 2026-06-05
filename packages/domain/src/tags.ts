// @kanban/domain — Tag name normalization and validation.
//
// Pure, I/O-free helpers implementing the Tag rules from the design document:
//   normalizeTagName(name) = trim(name).toLowerCase()
//   valid length = 1..30 characters after trim
// Uniqueness is enforced by comparing normalized names; that comparison lives
// in the Tag_Store and uses `normalizeTagName` as its canonical form.
//
// Validates: Requirements 23.2, 23.3

/** Độ dài tối đa của tên Tag (sau trim). */
export const TAG_NAME_MAX_LENGTH = 30;

/**
 * Chuẩn hóa tên Tag: loại bỏ khoảng trắng đầu/cuối rồi chuyển thành chữ
 * thường. Đây là dạng chuẩn dùng để so sánh tính duy nhất không phân biệt
 * hoa/thường (Req 23).
 */
export function normalizeTagName(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Tên Tag hợp lệ ⇔ 1..30 ký tự sau khi trim (Req 23.2, 23.3).
 * Tên rỗng hoặc chỉ gồm khoảng trắng ⇒ không hợp lệ.
 */
export function isValidTagName(raw: string): boolean {
  const length = raw.trim().length;
  return length >= 1 && length <= TAG_NAME_MAX_LENGTH;
}
