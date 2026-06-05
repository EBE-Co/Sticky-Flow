import { describe, it, expect } from 'vitest';
import {
  isValidTaskTitle,
  isValidSubtaskTitle,
  isValidNoteContent,
  isValidDescription,
  isValidCategory,
  TASK_TITLE_MAX_LENGTH,
  SUBTASK_TITLE_MAX_LENGTH,
  NOTE_CONTENT_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  CATEGORY_MAX_LENGTH,
} from './validation.js';

describe('@kanban/domain input validation', () => {
  describe('isValidTaskTitle (1..200 after trim)', () => {
    it('accepts a normal title', () => {
      expect(isValidTaskTitle('Fix the bug')).toBe(true);
    });
    it('accepts a title at the 200-char boundary', () => {
      expect(isValidTaskTitle('a'.repeat(TASK_TITLE_MAX_LENGTH))).toBe(true);
    });
    it('rejects empty and whitespace-only titles', () => {
      expect(isValidTaskTitle('')).toBe(false);
      expect(isValidTaskTitle('   ')).toBe(false);
      expect(isValidTaskTitle('\t\n ')).toBe(false);
    });
    it('rejects titles longer than 200 chars after trim', () => {
      expect(isValidTaskTitle('a'.repeat(TASK_TITLE_MAX_LENGTH + 1))).toBe(false);
    });
    it('measures length after trimming surrounding whitespace', () => {
      expect(isValidTaskTitle(`  ${'a'.repeat(TASK_TITLE_MAX_LENGTH)}  `)).toBe(true);
    });
  });

  describe('isValidSubtaskTitle (1..200 after trim)', () => {
    it('accepts a normal subtask title', () => {
      expect(isValidSubtaskTitle('Write tests')).toBe(true);
    });
    it('accepts a title at the boundary and rejects past it', () => {
      expect(isValidSubtaskTitle('a'.repeat(SUBTASK_TITLE_MAX_LENGTH))).toBe(true);
      expect(isValidSubtaskTitle('a'.repeat(SUBTASK_TITLE_MAX_LENGTH + 1))).toBe(false);
    });
    it('rejects whitespace-only titles', () => {
      expect(isValidSubtaskTitle('   ')).toBe(false);
    });
  });

  describe('isValidNoteContent (1..2000 after trim)', () => {
    it('accepts a normal note', () => {
      expect(isValidNoteContent('Looks good to me')).toBe(true);
    });
    it('accepts content at the boundary and rejects past it', () => {
      expect(isValidNoteContent('a'.repeat(NOTE_CONTENT_MAX_LENGTH))).toBe(true);
      expect(isValidNoteContent('a'.repeat(NOTE_CONTENT_MAX_LENGTH + 1))).toBe(false);
    });
    it('rejects empty and whitespace-only content', () => {
      expect(isValidNoteContent('')).toBe(false);
      expect(isValidNoteContent('  \n ')).toBe(false);
    });
  });

  describe('isValidDescription (<= 2000, no lower bound)', () => {
    it('accepts an empty description', () => {
      expect(isValidDescription('')).toBe(true);
    });
    it('accepts content at the boundary and rejects past it', () => {
      expect(isValidDescription('a'.repeat(DESCRIPTION_MAX_LENGTH))).toBe(true);
      expect(isValidDescription('a'.repeat(DESCRIPTION_MAX_LENGTH + 1))).toBe(false);
    });
  });

  describe('isValidCategory (<= 50, no lower bound)', () => {
    it('accepts an empty category', () => {
      expect(isValidCategory('')).toBe(true);
    });
    it('accepts content at the boundary and rejects past it', () => {
      expect(isValidCategory('a'.repeat(CATEGORY_MAX_LENGTH))).toBe(true);
      expect(isValidCategory('a'.repeat(CATEGORY_MAX_LENGTH + 1))).toBe(false);
    });
  });
});
