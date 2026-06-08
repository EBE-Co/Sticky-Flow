import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nProvider } from './I18nContext';
import { useI18n } from './I18nContext';
import viTranslations from './locales/vi.json';
import enTranslations from './locales/en.json';

/**
 * **Validates: Requirements 4.1, 4.2, 9.1**
 *
 * Property 4: Translation Lookup Correctness
 * For any string key K, t(K) returns the value from the active TranslationMap
 * if K exists, or K itself if not, and never throws.
 */
describe('Property 4: Translation Lookup Correctness', () => {
  const viKeys = Object.keys(viTranslations);
  const enKeys = Object.keys(enTranslations);

  function wrapper(locale: 'vi' | 'en') {
    return ({ children }: { children: ReactNode }) => (
      <I18nProvider defaultLocale={locale}>{children}</I18nProvider>
    );
  }

  it('for any valid key K from vi.json, t(K) returns the value from the vi translation map', () => {
    fc.assert(
      fc.property(fc.constantFrom(...viKeys), (key) => {
        const { result } = renderHook(() => useI18n(), { wrapper: wrapper('vi') });
        const translated = result.current.t(key);
        expect(translated).toBe((viTranslations as Record<string, string>)[key]);
      }),
      { numRuns: 50 },
    );
  });

  it('for any valid key K from en.json, t(K) returns the value from the en translation map', () => {
    fc.assert(
      fc.property(fc.constantFrom(...enKeys), (key) => {
        const { result } = renderHook(() => useI18n(), { wrapper: wrapper('en') });
        const translated = result.current.t(key);
        expect(translated).toBe((enTranslations as Record<string, string>)[key]);
      }),
      { numRuns: 50 },
    );
  });

  it('for any arbitrary string K not in the map, t(K) returns K itself', () => {
    const viKeySet = new Set(viKeys);
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 100 }).filter((s) => !viKeySet.has(s)),
        (key) => {
          const { result } = renderHook(() => useI18n(), { wrapper: wrapper('vi') });
          const translated = result.current.t(key);
          expect(translated).toBe(key);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('t(K) never throws for any string input', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 200 }), (key) => {
        const { result } = renderHook(() => useI18n(), { wrapper: wrapper('vi') });
        expect(() => result.current.t(key)).not.toThrow();
      }),
      { numRuns: 100 },
    );
  });
});
