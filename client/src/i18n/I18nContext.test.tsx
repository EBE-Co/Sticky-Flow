import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, renderHook, screen, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nProvider, useI18n } from './I18nContext';
import { LOCALE_STORAGE_KEY } from './types';
import viTranslations from './locales/vi.json';
import enTranslations from './locales/en.json';

const vi_ = viTranslations as Record<string, string>;
const en_ = enTranslations as Record<string, string>;

describe('I18nProvider', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders children with the default locale provided via defaultLocale prop', () => {
    function Probe() {
      const { locale } = useI18n();
      return <span data-testid="locale">{locale}</span>;
    }

    render(
      <I18nProvider defaultLocale="en">
        <Probe />
      </I18nProvider>,
    );

    expect(screen.getByTestId('locale')).toHaveTextContent('en');
  });

  it('renders its children content', () => {
    render(
      <I18nProvider defaultLocale="vi">
        <div data-testid="child">hello</div>
      </I18nProvider>,
    );

    expect(screen.getByTestId('child')).toHaveTextContent('hello');
  });
});

describe('useI18n - t() translation lookup', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  function wrapper(locale: 'vi' | 'en') {
    return ({ children }: { children: ReactNode }) => (
      <I18nProvider defaultLocale={locale}>{children}</I18nProvider>
    );
  }

  it('returns Vietnamese translations when locale is "vi"', () => {
    const { result } = renderHook(() => useI18n(), { wrapper: wrapper('vi') });
    expect(result.current.t('auth.login')).toBe(vi_['auth.login']);
    expect(result.current.t('auth.login')).toBe('Đăng nhập');
  });

  it('returns English translations when locale is "en"', () => {
    const { result } = renderHook(() => useI18n(), { wrapper: wrapper('en') });
    expect(result.current.t('auth.login')).toBe(en_['auth.login']);
    expect(result.current.t('auth.login')).toBe('Sign in');
  });

  it('returns the raw key for a missing/unknown key', () => {
    const { result } = renderHook(() => useI18n(), { wrapper: wrapper('vi') });
    expect(result.current.t('this.key.does.not.exist')).toBe('this.key.does.not.exist');
  });

  it('interpolates {param} placeholders', () => {
    const { result } = renderHook(() => useI18n(), { wrapper: wrapper('en') });
    // "board.selectedBoard": "Selected board: {name}"
    expect(result.current.t('board.selectedBoard', { name: 'Sprint 1' })).toBe(
      'Selected board: Sprint 1',
    );
  });

  it('interpolates numeric param values', () => {
    const { result } = renderHook(() => useI18n(), { wrapper: wrapper('vi') });
    // "task.column": "Cột: {name}"
    expect(result.current.t('task.column', { name: 42 })).toBe('Cột: 42');
  });
});

describe('useI18n - setLocale()', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  function wrapper({ children }: { children: ReactNode }) {
    return <I18nProvider defaultLocale="vi">{children}</I18nProvider>;
  }

  it('updates the context locale', () => {
    const { result } = renderHook(() => useI18n(), { wrapper });
    expect(result.current.locale).toBe('vi');

    act(() => {
      result.current.setLocale('en');
    });

    expect(result.current.locale).toBe('en');
  });

  it('persists the selected locale to localStorage under "kanban-locale"', () => {
    const { result } = renderHook(() => useI18n(), { wrapper });

    act(() => {
      result.current.setLocale('en');
    });

    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(LOCALE_STORAGE_KEY).toBe('kanban-locale');
  });

  it('switching locale changes subsequent t() output', () => {
    const { result } = renderHook(() => useI18n(), { wrapper });
    expect(result.current.t('auth.login')).toBe('Đăng nhập');

    act(() => {
      result.current.setLocale('en');
    });

    expect(result.current.t('auth.login')).toBe('Sign in');
  });
});

describe('useI18n - usage outside provider', () => {
  it('throws a descriptive error when used outside <I18nProvider>', () => {
    // Suppress the expected React error boundary console noise.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useI18n())).toThrow(/I18nProvider/);
    spy.mockRestore();
  });
});

describe('locale detection from navigator.language', () => {
  let languageSpy: ReturnType<typeof vi.spyOn> | undefined;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    languageSpy?.mockRestore();
    languageSpy = undefined;
  });

  function mockLanguage(value: string) {
    languageSpy = vi.spyOn(navigator, 'language', 'get').mockReturnValue(value);
  }

  function Probe() {
    const { locale } = useI18n();
    return <span data-testid="locale">{locale}</span>;
  }

  it('resolves "en" when navigator.language is "en-US"', () => {
    mockLanguage('en-US');
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId('locale')).toHaveTextContent('en');
  });

  it('resolves "vi" when navigator.language is "vi-VN"', () => {
    mockLanguage('vi-VN');
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId('locale')).toHaveTextContent('vi');
  });

  it('defaults to "en" when navigator.language is an unsupported locale', () => {
    mockLanguage('fr-FR');
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId('locale')).toHaveTextContent('en');
  });
});
