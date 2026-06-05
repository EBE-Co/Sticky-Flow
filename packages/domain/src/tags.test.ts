import { describe, it, expect } from 'vitest';
import { normalizeTagName, isValidTagName, TAG_NAME_MAX_LENGTH } from './tags.js';

describe('@kanban/domain tag normalization & validation', () => {
  describe('normalizeTagName (trim + lowercase)', () => {
    it('trims surrounding whitespace and lowercases', () => {
      expect(normalizeTagName('  Bug  ')).toBe('bug');
      expect(normalizeTagName('FEATURE')).toBe('feature');
      expect(normalizeTagName('\tHigh Priority\n')).toBe('high priority');
    });
    it('is idempotent', () => {
      const once = normalizeTagName('  MixedCase  ');
      expect(normalizeTagName(once)).toBe(once);
    });
  });

  describe('isValidTagName (1..30 after trim)', () => {
    it('accepts normal names', () => {
      expect(isValidTagName('bug')).toBe(true);
      expect(isValidTagName('  feature  ')).toBe(true);
    });
    it('accepts a name at the 30-char boundary and rejects past it', () => {
      expect(isValidTagName('a'.repeat(TAG_NAME_MAX_LENGTH))).toBe(true);
      expect(isValidTagName('a'.repeat(TAG_NAME_MAX_LENGTH + 1))).toBe(false);
    });
    it('rejects empty and whitespace-only names', () => {
      expect(isValidTagName('')).toBe(false);
      expect(isValidTagName('   ')).toBe(false);
    });
  });
});
