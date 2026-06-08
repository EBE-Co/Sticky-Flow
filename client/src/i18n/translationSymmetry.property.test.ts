import { describe, it, expect } from 'vitest';
import vi from './locales/vi.json';
import en from './locales/en.json';

/**
 * Property 6: Translation File Key-Set Symmetry
 *
 * For all keys in vi.json, that key exists in en.json (and vice versa),
 * and every value is a non-empty string.
 *
 * **Validates: Requirements 5.3, 5.4**
 */
describe('Property 6: Translation File Key-Set Symmetry', () => {
  const viKeys = Object.keys(vi);
  const enKeys = Object.keys(en);

  it('every key in vi.json exists in en.json', () => {
    const missingInEn = viKeys.filter((key) => !(key in en));
    expect(missingInEn).toEqual([]);
  });

  it('every key in en.json exists in vi.json', () => {
    const missingInVi = enKeys.filter((key) => !(key in vi));
    expect(missingInVi).toEqual([]);
  });

  it('every value in vi.json is a non-empty string', () => {
    const emptyValues = viKeys.filter((key) => {
      const value = (vi as Record<string, string>)[key];
      return typeof value !== 'string' || value.trim() === '';
    });
    expect(emptyValues).toEqual([]);
  });

  it('every value in en.json is a non-empty string', () => {
    const emptyValues = enKeys.filter((key) => {
      const value = (en as Record<string, string>)[key];
      return typeof value !== 'string' || value.trim() === '';
    });
    expect(emptyValues).toEqual([]);
  });
});
