// Root component of the Kanban_Board.
//
// Routes between the login screen and the (placeholder) board based on the
// server session. An unauthenticated request never sees the board or any Task
// — it is sent to `<LoginScreen>` (Req 12.8). The full board layout arrives in
// tasks 16.x; here the authenticated area is a minimal shell.

import type { ApiClient } from './api/client.js';
import { I18nProvider, useI18n } from './i18n';
import { AuthProvider, useAuth } from './auth/AuthContext.js';
import { LoginScreen } from './components/LoginScreen.js';
import { BoardShell } from './components/BoardShell.js';

/** Chooses what to render based on auth status. */
function AppRoutes({ client }: { client?: ApiClient }): JSX.Element {
  const { status } = useAuth();
  const { t } = useI18n();

  if (status === 'checking') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background text-on-surface">
        <p className="text-body-md text-on-surface-variant" role="status">
          {t('auth.loading')}
        </p>
      </main>
    );
  }

  // Only authenticated sessions reach the board; everything else logs in.
  return status === 'authenticated' ? <BoardShell client={client} /> : <LoginScreen />;
}

export interface AppProps {
  /** Optional API client override (used by tests to inject a fake). */
  client?: ApiClient;
}

export function App({ client }: AppProps = {}): JSX.Element {
  return (
    <I18nProvider>
      <AuthProvider client={client}>
        <AppRoutes client={client} />
      </AuthProvider>
    </I18nProvider>
  );
}
