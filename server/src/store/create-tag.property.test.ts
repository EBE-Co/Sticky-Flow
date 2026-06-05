// Feature: kanban-ai-agent-board, Property 16: Tạo Tag với chuẩn hóa và tính duy nhất không phân biệt hoa/thường
//
// Property statement (design.md → Property 16):
//   For any tên Tag, `normalizeTagName` SHALL trả về chuỗi đã trim và chuyển
//   thường; việc tạo Tag SHALL thành công với id duy nhất khi tên có độ dài
//   1..30 ký tự sau trim và chưa trùng tên chuẩn hóa với Tag đang tồn tại;
//   SHALL bị từ chối khi tên rỗng sau trim, dài quá 30 ký tự, hoặc trùng tên
//   chuẩn hóa với một Tag đang tồn tại.
//
// Validates: Requirements 23.2, 23.3
//
// Strategy: maintain an independent model of the set of existing normalized tag
// names (seeded with the defaults 'bug' / 'feature'). For an arbitrary sequence
// of candidate names — drawn so empties, oversize names, duplicates and fresh
// names all occur frequently — call createTag and compare its outcome against
// the model's prediction:
//   * trimmed length 0 or > 30      ⇒ VALIDATION_ERROR (field 'name');
//   * normalized name already taken  ⇒ DUPLICATE_NAME (field 'name');
//   * otherwise                      ⇒ success with a unique id and the stored
//                                      name equal to normalizeTagName(name).
// A standalone property pins down normalizeTagName = trim + lowercase.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AppError, ErrorCode, normalizeTagName } from '@kanban/domain';
import {
  seededDb,
  makeStore,
  userCtx,
} from './__testkit__/taskStoreHarness.js';

const WS = fc.constantFrom(' ', '\t', '\n', '');
const letter = fc.constantFrom('a', 'b', 'B', 'U', 'g', 'X', 'é', 'Z', '1', ' ');

/** A short core token (mixed case, may contain inner spaces). */
const coreArb = fc
  .array(letter, { minLength: 0, maxLength: 8 })
  .map((cs) => cs.join(''));

/** Pad a core token with arbitrary leading/trailing whitespace. */
const paddedArb = fc
  .tuple(WS, coreArb, WS)
  .map(([lead, core, trail]) => `${lead}${core}${trail}`);

/** Names colliding (case-insensitively, padded) with the seeded defaults. */
const dupArb = fc
  .tuple(WS, fc.constantFrom('bug', 'BUG', 'Bug', 'feature', 'FEATURE'), WS)
  .map(([lead, core, trail]) => `${lead}${core}${trail}`);

/** A name guaranteed to be > 30 chars after trim. */
const oversizeArb = fc
  .integer({ min: 31, max: 80 })
  .map((n) => 'x'.repeat(n));

/** Whitespace-only (or empty) → trims to empty. */
const blankArb = fc
  .array(fc.constantFrom(' ', '\t', '\n'), { minLength: 0, maxLength: 5 })
  .map((cs) => cs.join(''));

const candidateArb = fc.oneof(
  { weight: 5, arbitrary: paddedArb },
  { weight: 3, arbitrary: dupArb },
  { weight: 2, arbitrary: oversizeArb },
  { weight: 2, arbitrary: blankArb },
);

describe('createTag — Property 16: Tạo Tag với chuẩn hóa và tính duy nhất không phân biệt hoa/thường', () => {
  it('matches the trim/lowercase + uniqueness model for an arbitrary sequence of names', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(candidateArb, { minLength: 1, maxLength: 25 }),
        async (names) => {
          const db = seededDb();
          const store = makeStore(db);

          // Independent model of existing normalized names.
          const taken = new Set<string>(['bug', 'feature']);
          const seenIds = new Set<string>();

          for (const name of names) {
            const trimmedLen = name.trim().length;
            const normalized = normalizeTagName(name);

            const result = await store
              .createTag(name, userCtx)
              .then((tag) => ({ ok: true as const, tag }))
              .catch((e: unknown) => ({ ok: false as const, err: e }));

            if (trimmedLen < 1 || trimmedLen > 30) {
              // Invalid length ⇒ VALIDATION_ERROR, model unchanged.
              expect(result.ok).toBe(false);
              if (!result.ok) {
                expect(result.err).toBeInstanceOf(AppError);
                expect((result.err as AppError).code).toBe(
                  ErrorCode.VALIDATION_ERROR,
                );
                expect((result.err as AppError).field).toBe('name');
              }
            } else if (taken.has(normalized)) {
              // Duplicate normalized name ⇒ DUPLICATE_NAME, model unchanged.
              expect(result.ok).toBe(false);
              if (!result.ok) {
                expect((result.err as AppError).code).toBe(
                  ErrorCode.DUPLICATE_NAME,
                );
              }
            } else {
              // Fresh, valid name ⇒ success with the normalized name + unique id.
              expect(result.ok).toBe(true);
              if (result.ok) {
                expect(result.tag.name).toBe(normalized);
                expect(db.tags.get(result.tag.id)?.name).toBe(normalized);
                expect(seenIds.has(result.tag.id)).toBe(false);
                seenIds.add(result.tag.id);
                taken.add(normalized);
              }
            }

            // The set of stored normalized names always equals the model.
            const stored = new Set(
              [...db.tags.values()].map((t) => String(t.name)),
            );
            expect(stored).toEqual(taken);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('normalizeTagName trims and lowercases for any input', () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const normalized = normalizeTagName(raw);
        expect(normalized).toBe(raw.trim().toLowerCase());
        // Idempotent and lower-case with no surrounding whitespace.
        expect(normalizeTagName(normalized)).toBe(normalized);
        expect(normalized).toBe(normalized.toLowerCase());
        expect(normalized).toBe(normalized.trim());
      }),
      { numRuns: 200 },
    );
  });
});
