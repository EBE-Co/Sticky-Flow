/**
 * Placeholder for I18nProvider and useI18n hook.
 * Full implementation will be completed in task 1.3.
 */
import { createContext, useContext, useState, useCallback, type ReactNode } from 'react';
import type { Locale, TranslationMap } from './types';
import { LOCALE_STORAGE_KEY } from './types';
import viTranslations from './locales/vi.json';
import enTranslations from './locales/en.json';

/** Context value shape */
export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}

export interface I18nProviderProps {
  children: ReactNode;
  defaultLocale?: Locale;
}

const I18nContext = createContext<I18nContextValue | null>(null);

/** Resolve a browser language string to a supported Locale */
export function resolveLocale(lang: string): Locale {
  const prefix = lang.toLowerCase().slice(0, 2);
  if (prefix === 'en') return 'en';
  if (prefix === 'vi') return 'vi';
  return 'en';
}

/** Determine the initial locale from localStorage or browser settings */
function getInitialLocale(defaultLocale?: Locale): Locale {
  if (defaultLocale) return defaultLocale;

  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored === 'vi' || stored === 'en') return stored;
    // Invalid or missing — fall through to browser detection
  } catch {
    // localStorage unavailable
  }

  if (typeof navigator !== 'undefined' && navigator.language) {
    return resolveLocale(navigator.language);
  }

  return 'en';
}

const translationMaps: Record<Locale, TranslationMap> = {
  vi: viTranslations,
  en: enTranslations,
};

/** Interpolate {paramName} placeholders in a translation string */
function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key) => {
    const value = params[key];
    return value !== undefined ? String(value) : match;
  });
}

/** I18nProvider — manages locale state and provides translation functions */
export function I18nProvider({ children, defaultLocale }: I18nProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const initial = getInitialLocale(defaultLocale);
    // Self-heal: write valid locale back if localStorage had invalid value
    try {
      const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
      if (stored !== null && stored !== 'vi' && stored !== 'en') {
        localStorage.setItem(LOCALE_STORAGE_KEY, initial);
      }
    } catch {
      // localStorage unavailable
    }
    return initial;
  });

  const setLocale = useCallback((newLocale: Locale) => {
    setLocaleState(newLocale);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, newLocale);
    } catch {
      // localStorage unavailable
    }
  }, []);

  const t = useCallback(
    (key: string, params?: Record<string, string | number>): string => {
      const map = translationMaps[locale];
      if (!Object.hasOwn(map, key)) {
        if (process.env.NODE_ENV === 'development') {
          console.warn(`[i18n] Missing translation key: "${key}" for locale "${locale}"`);
        }
        return interpolate(key, params);
      }
      return interpolate(map[key], params);
    },
    [locale],
  );

  const contextValue: I18nContextValue = { locale, setLocale, t };

  return <I18nContext.Provider value={contextValue}>{children}</I18nContext.Provider>;
}

/** Hook to consume i18n context. Must be used within <I18nProvider>. */
export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an <I18nProvider>');
  }
  return ctx;
}
