// <LanguageSettingsPanel> — language selection UI.

import { useI18n } from '../i18n/index.js';
import { SUPPORTED_LOCALES } from '../i18n/types.js';
import type { Locale } from '../i18n/types.js';

export function LanguageSettingsPanel(): JSX.Element {
  const { locale, setLocale, t } = useI18n();

  return (
    <div data-testid="language-settings-panel">
      <p className="mb-4 text-body-md text-on-surface-variant">
        {t('settings.language.description')}
      </p>
      <div role="radiogroup" aria-label={t('settings.language.title')}>
        {SUPPORTED_LOCALES.map((loc) => {
          const isActive = loc.code === locale;
          return (
            <label
              key={loc.code}
              className={[
                'flex cursor-pointer items-center gap-3 rounded-xl px-4 py-3 transition-all',
                isActive
                  ? 'bg-primary-container text-on-primary-container font-bold'
                  : 'hover:bg-surface-variant text-on-surface-variant',
              ].join(' ')}
            >
              <input
                type="radio"
                name="locale"
                value={loc.code}
                checked={isActive}
                onChange={() => setLocale(loc.code as Locale)}
                aria-checked={isActive}
                className="sr-only"
              />
              <span className="text-xl" aria-hidden="true">{loc.flag}</span>
              <span className="font-label-caps text-label-caps">{loc.nativeLabel}</span>
              {isActive && (
                <span className="material-symbols-outlined ml-auto text-primary" aria-hidden="true">check</span>
              )}
            </label>
          );
        })}
      </div>
    </div>
  );
}
