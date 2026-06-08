import { describe, it, expect, beforeEach } from 'vitest';
import fc from 'fast-check';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nProvider, useI18n } from './I18nContext';
import { LOCALE_STORAGE_KEY } from './types';

/**
 * **Validates: Requirements 3.2, 9.2**
 *
 * Property 3: Invalid Locale Self-Heal
 * For any arbitrary string stored in localStorage under key 'kanban-locale'
 * that is not a valid Locale ('vi' or 'en'), the I18nProvider resolves to a
 * valid locale via browser detection or fallback, and writes that valid locale
 * back to localStorage.
 */
describe('Property 3: Invalid Locale Self-Heal', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  function wrapper({ children }: { children: ReactNode }) {
    return <I18nProvider>{children}</I18nProvider>;
  }

  it('for any arbitrary string that is not "vi" or "en", the provider resolves to a valid locale', () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => s !== 'vi' && s !== 'en'),
        (invalidString) => {
          localStorage.setItem(LOCALE_STORAGE_KEY, invalidString);

          const { result } = renderHook(() => useI18n(), { wrapper });

          // The resolved locale must be a valid locale
          expect(result.current.locale === 'vi' || result.current.locale === 'en').toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('for any arbitrary string that is not "vi" or "en", the provider writes a valid locale back to localStorage', () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => s !== 'vi' && s !== 'en'),
        (invalidString) => {
          localStorage.setItem(LOCALE_STORAGE_KEY, invalidString);

          renderHook(() => useI18n(), { wrapper });

          // localStorage must now contain a valid locale
          const storedValue = localStorage.getItem(LOCALE_STORAGE_KEY);
          expect(storedValue === 'vi' || storedValue === 'en').toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});
