/** Supported application locales */
export type Locale = 'vi' | 'en';

/** Metadata for a supported locale */
export interface LocaleInfo {
  code: Locale;
  nativeLabel: string;
  englishLabel: string;
  flag: string;
}

/** Flat key-value map for translations */
export type TranslationMap = Record<string, string>;

/** All supported locales with metadata */
export const SUPPORTED_LOCALES: readonly LocaleInfo[] = [
  { code: 'vi', nativeLabel: 'Tiếng Việt', englishLabel: 'Vietnamese', flag: '🇻🇳' },
  { code: 'en', nativeLabel: 'English', englishLabel: 'English', flag: '🇬🇧' },
] as const;

/** localStorage key for persisting the user's locale preference */
export const LOCALE_STORAGE_KEY = 'kanban-locale';
