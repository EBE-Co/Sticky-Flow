import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { I18nProvider } from '../i18n/index.js';
import { LanguageSettingsPanel } from './LanguageSettingsPanel';

function renderPanel(defaultLocale: 'vi' | 'en' = 'vi') {
  return render(
    <I18nProvider defaultLocale={defaultLocale}>
      <LanguageSettingsPanel />
    </I18nProvider>,
  );
}

describe('LanguageSettingsPanel', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders an accessible radiogroup', () => {
    renderPanel('vi');
    expect(screen.getByRole('radiogroup')).toBeInTheDocument();
  });

  it('renders all supported locales with their native labels', () => {
    renderPanel('vi');
    const group = screen.getByRole('radiogroup');
    expect(within(group).getByText('Tiếng Việt')).toBeInTheDocument();
    expect(within(group).getByText('English')).toBeInTheDocument();

    // One radio per supported locale.
    expect(within(group).getAllByRole('radio')).toHaveLength(2);
  });

  it('marks the currently active locale via aria-checked', () => {
    renderPanel('vi');
    const radios = screen.getAllByRole('radio');
    const viRadio = radios.find((r) => (r as HTMLInputElement).value === 'vi')!;
    const enRadio = radios.find((r) => (r as HTMLInputElement).value === 'en')!;

    expect(viRadio).toHaveAttribute('aria-checked', 'true');
    expect(enRadio).toHaveAttribute('aria-checked', 'false');
  });

  it('switches the active selection when a different locale is clicked', () => {
    renderPanel('vi');
    const radios = screen.getAllByRole('radio');
    const enRadio = radios.find((r) => (r as HTMLInputElement).value === 'en')!;

    fireEvent.click(enRadio);

    // After selecting English, the English radio becomes active.
    const updatedRadios = screen.getAllByRole('radio');
    const viRadioAfter = updatedRadios.find((r) => (r as HTMLInputElement).value === 'vi')!;
    const enRadioAfter = updatedRadios.find((r) => (r as HTMLInputElement).value === 'en')!;

    expect(enRadioAfter).toHaveAttribute('aria-checked', 'true');
    expect(viRadioAfter).toHaveAttribute('aria-checked', 'false');
  });

  it('persists the selected locale to localStorage when switching', () => {
    renderPanel('vi');
    const enRadio = screen
      .getAllByRole('radio')
      .find((r) => (r as HTMLInputElement).value === 'en')!;

    fireEvent.click(enRadio);

    expect(localStorage.getItem('kanban-locale')).toBe('en');
  });
});
