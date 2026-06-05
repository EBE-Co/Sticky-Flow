// <LoginScreen> — the StickyFlow login form.
//
// Collects username + password and calls `auth.login`. On failure it shows a
// single generic error message and never reveals which field was wrong
// (Req 12.3). Styling uses the Tailwind theme tokens ported from the template
// (Material dark palette, spacing/typography tokens).

import { useRef, useState, type FormEvent } from 'react';
import { isAppError } from '@kanban/domain';
import { useAuth } from '../auth/AuthContext.js';

/** Generic, field-agnostic error message shown on any login failure. */
const GENERIC_ERROR = 'Tên đăng nhập hoặc mật khẩu không đúng.';

export function LoginScreen(): JSX.Element {
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(username, password);
      // On success the provider flips status → board renders; nothing to do.
    } catch (cause) {
      // Show a generic message regardless of the underlying cause (Req 12.3).
      // Only non-auth, unexpected errors get a distinct (still generic) note.
      if (isAppError(cause) && cause.code !== 'AUTH_FAILED') {
        setError('Không thể đăng nhập lúc này. Vui lòng thử lại.');
      } else {
        setError(GENERIC_ERROR);
      }
    } finally {
      setSubmitting(false);
    }
  }

  function togglePasswordVisibility(): void {
    setPasswordVisible((visible) => !visible);
    passwordRef.current?.focus();
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-margin-page text-on-surface">
      <section className="w-full max-w-sm rounded-xl bg-surface-container p-card-padding shadow-lg">
        <h1 className="marker-font mb-2 text-center text-display-lg text-primary">StickyFlow</h1>
        <p className="mb-6 text-center text-body-sm text-on-surface-variant">
          Đăng nhập để xem bảng công việc của bạn.
        </p>

        <form className="flex flex-col gap-gutter" onSubmit={handleSubmit} noValidate>
          <div className="flex flex-col gap-unit">
            <label htmlFor="username" className="text-label-caps uppercase text-on-surface-variant">
              Tên đăng nhập
            </label>
            <input
              id="username"
              name="username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="rounded-lg border border-outline-variant bg-surface-container-high px-3 py-2 text-body-md text-on-surface outline-none focus:border-primary focus:ring-1 focus:ring-primary"
            />
          </div>

          <div className="flex flex-col gap-unit">
            <label htmlFor="password" className="text-label-caps uppercase text-on-surface-variant">
              Mật khẩu
            </label>
            <div className="flex items-center rounded-lg border border-outline-variant bg-surface-container-high focus-within:border-primary focus-within:ring-1 focus-within:ring-primary">
              <input
                ref={passwordRef}
                id="password"
                name="password"
                type={passwordVisible ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="min-w-0 flex-1 rounded-lg bg-transparent px-3 py-2 text-body-md text-on-surface outline-none"
              />
              <button
                type="button"
                onClick={togglePasswordVisibility}
                aria-label={passwordVisible ? 'Hide password' : 'Show password'}
                aria-pressed={passwordVisible}
                className="flex h-10 w-10 items-center justify-center rounded-lg text-on-surface-variant transition-colors hover:bg-surface-variant hover:text-on-surface"
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  {passwordVisible ? 'visibility_off' : 'visibility'}
                </span>
              </button>
            </div>
          </div>

          {error !== null && (
            <p role="alert" className="text-body-sm text-error">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="mt-2 rounded-lg bg-primary px-4 py-2 text-title-sm text-on-primary transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? 'Đang đăng nhập…' : 'Đăng nhập'}
          </button>
        </form>
      </section>
    </main>
  );
}
