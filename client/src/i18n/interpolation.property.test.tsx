import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nProvider, useI18n } from './I18nContext';
import viTranslations from './locales/vi.json';

/**
 * Property 5: Interpolation Completeness
 *
 * For any translation value with N `{paramName}` placeholders, calling
 * `t(key, params)` with all N params produces zero remaining `{...}` patterns
 * and contains each param value.
 *
 * **Validates: Requirements 4.3, 4.4**
 */

/**
 * Extract all keys from vi.json whose values contain simple `{paramName}` patterns.
 * We only match `{word}` (no commas, spaces inside braces) to exclude ICU
 * MessageFormat patterns like `{count, plural, one {} other {s}}` which are not
 * handled by the simple interpolation engine.
 */
const simpleParamRegex = /\{(\w+)\}/g;
const icuPatternRegex = /\{\w+,\s*\w+/; // e.g. {count, plural

interface InterpolatedEntry {
  key: string;
  paramNames: string[];
}

const interpolatedKeys: InterpolatedEntry[] = Object.entries(viTranslations)
  .filter(([, value]) => !icuPatternRegex.test(value)) // exclude ICU MessageFormat keys
  .map(([key, value]) => {
    const matches = [...value.matchAll(simpleParamRegex)];
    if (matches.length === 0) return null;
    const paramNames = [...new Set(matches.map((m) => m[1]))]; // deduplicate
    return { key, paramNames };
  })
  .filter((entry): entry is InterpolatedEntry => entry !== null);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider defaultLocale="vi">{children}</I18nProvider>;
}

/**
 * Generate arbitrary string values that do NOT contain `{` or `}` characters.
 * This isolates the property to testing the interpolation engine itself,
 * not whether user-supplied values happen to look like placeholders.
 */
const safeParamValue = fc
  .string({ minLength: 1, maxLength: 50 })
  .filter((s) => s.trim().length > 0 && !s.includes('{') && !s.includes('}'));

describe('Property 5: Interpolation Completeness', () => {
  it('has interpolated keys to test', () => {
    expect(interpolatedKeys.length).toBeGreaterThan(0);
  });

  it.each(interpolatedKeys)(
    'for key "$key" with params $paramNames — substitutes all placeholders and contains each param value',
    ({ key, paramNames }) => {
      fc.assert(
        fc.property(
          fc.record(
            Object.fromEntries(paramNames.map((name) => [name, safeParamValue])),
          ),
          (params) => {
            const { result } = renderHook(() => useI18n(), { wrapper });
            const translated = result.current.t(key, params as Record<string, string>);

            // 1. No remaining {…} patterns in the result
            expect(translated).not.toMatch(/\{[^}]+\}/);

            // 2. Contains each generated param value
            for (const paramName of paramNames) {
              expect(translated).toContain(params[paramName]);
            }
          },
        ),
        { numRuns: 30 },
      );
    },
  );
});
