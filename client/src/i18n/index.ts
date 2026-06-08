/**
 * i18n barrel export.
 * Re-exports all public types, constants, and context utilities.
 */
export { I18nProvider, useI18n, resolveLocale } from './I18nContext';
export type { I18nContextValue, I18nProviderProps } from './I18nContext';
export { SUPPORTED_LOCALES, LOCALE_STORAGE_KEY } from './types';
export type { Locale, LocaleInfo, TranslationMap } from './types';
