import { describe, it, expect, beforeEach } from 'vitest';
import fc from 'fast-check';
import { renderHook, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nProvider, useI18n } from './I18nContext';
import { LOCALE_STORAGE_KEY } from './types';

/**
 * **Validates: Requirements 2.1, 3.1**
 *
 * Property 1: Locale Persistence Round-Trip
 * For any valid Locale L, calling setLocale(L) then reading localStorage under
 * `kanban-locale` produces L. Re-mounting the provider also yields locale === L.
 */
describe('Property 1: Locale Persistence Round-Trip', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  function wrapper({ children }: { children: ReactNode }) {
    return <I18nProvider>{children}</I18nProvider>;
  }

  it('for any valid locale L, setLocale(L) persists L to localStorage', () => {
    fc.assert(
      fc.property(fc.constantFrom('vi' as const, 'en' as const), (locale) => {
        localStorage.clear();

        const { result } = renderHook(() => useI18n(), { wrapper });

        act(() => {
          result.current.setLocale(locale);
        });

        expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe(locale);
      }),
      { numRuns: 50 },
    );
  });

  it('for any valid locale L, setLocale(L) then re-mounting produces locale === L', () => {
    fc.assert(
      fc.property(fc.constantFrom('vi' as const, 'en' as const), (locale) => {
        localStorage.clear();

        const { result, unmount } = renderHook(() => useI18n(), { wrapper });

        act(() => {
          result.current.setLocale(locale);
        });

        // Verify localStorage was written
        expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe(locale);

        // Unmount and re-mount to simulate a fresh session
        unmount();

        const { result: freshResult } = renderHook(() => useI18n(), { wrapper });
        expect(freshResult.current.locale).toBe(locale);
      }),
      { numRuns: 50 },
    );
  });

  it('setLocale followed by read always round-trips for any sequence of locale changes', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('vi' as const, 'en' as const), { minLength: 1, maxLength: 10 }),
        (localeSequence) => {
          localStorage.clear();

          const { result, unmount } = renderHook(() => useI18n(), { wrapper });

          // Apply each locale change in sequence
          for (const locale of localeSequence) {
            act(() => {
              result.current.setLocale(locale);
            });
          }

          // The final locale should be persisted
          const lastLocale = localeSequence[localeSequence.length - 1];
          expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe(lastLocale);
          expect(result.current.locale).toBe(lastLocale);

          // Re-mount and verify persistence
          unmount();
          const { result: freshResult } = renderHook(() => useI18n(), { wrapper });
          expect(freshResult.current.locale).toBe(lastLocale);
        },
      ),
      { numRuns: 50 },
    );
  });
});
