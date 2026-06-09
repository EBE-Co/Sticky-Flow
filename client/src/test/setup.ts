import '@testing-library/jest-dom/vitest';

// The Kanban app defaults to Vietnamese ('vi'). jsdom reports navigator.language
// as 'en-US' by default, which would make any bare <I18nProvider> resolve to the
// English locale and break tests that assert on the (default) Vietnamese UI text.
// Override the browser language to 'vi' so locale resolution matches the app's
// default. Defined as a configurable getter so individual tests can still spy on
// navigator.language (e.g. locale-detection tests) and restore afterwards.
Object.defineProperty(window.navigator, 'language', {
  configurable: true,
  get: () => 'vi',
});
