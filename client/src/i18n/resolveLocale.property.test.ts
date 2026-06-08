import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { resolveLocale } from './I18nContext';

/**
 * Property 2: Locale Resolution Determinism
 *
 * For any browser language string, the locale resolution function produces a valid Locale:
 * if the prefix matches `vi` or `en`, the result is that locale; otherwise `en`.
 *
 * **Validates: Requirements 2.3, 2.4**
 */
describe('Property 2: Locale Resolution Determinism', () => {
  it('always returns a valid locale (vi or en) for any arbitrary string', () => {
    fc.assert(
      fc.property(fc.string(), (lang) => {
        const result = resolveLocale(lang);
        expect(result === 'vi' || result === 'en').toBe(true);
      }),
    );
  });

  it('returns "vi" when string starts with "vi" (case-insensitive)', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 20 }).map((suffix) => 'vi' + suffix),
        (lang) => {
          expect(resolveLocale(lang)).toBe('vi');
        },
      ),
    );
  });

  it('returns "vi" when string starts with "VI" or mixed case "Vi"/"vI"', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('VI', 'Vi', 'vI', 'vi').chain((prefix) =>
          fc.string({ minLength: 0, maxLength: 20 }).map((suffix) => prefix + suffix),
        ),
        (lang) => {
          expect(resolveLocale(lang)).toBe('vi');
        },
      ),
    );
  });

  it('returns "en" when string starts with "en" (case-insensitive)', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 20 }).map((suffix) => 'en' + suffix),
        (lang) => {
          expect(resolveLocale(lang)).toBe('en');
        },
      ),
    );
  });

  it('returns "en" when string starts with "EN" or mixed case "En"/"eN"', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('EN', 'En', 'eN', 'en').chain((prefix) =>
          fc.string({ minLength: 0, maxLength: 20 }).map((suffix) => prefix + suffix),
        ),
        (lang) => {
          expect(resolveLocale(lang)).toBe('en');
        },
      ),
    );
  });

  it('returns "en" (default) when string prefix does not match "vi" or "en"', () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => {
          const prefix = s.toLowerCase().slice(0, 2);
          return prefix !== 'vi' && prefix !== 'en';
        }),
        (lang) => {
          expect(resolveLocale(lang)).toBe('en');
        },
      ),
    );
  });
});
