// Authentication context for the Kanban_Board.
//
// Owns the client-side view of the server session: it checks auth status on
// mount (Req 12.5/12.6), exposes a `login` action used by `<LoginScreen>`
// (Req 12.1-12.3), and a `logout` action (Req 12.7). `<App>` reads this state
// to decide whether to render the board or redirect to login (Req 12.8).
//
// The API client is injectable (`client` prop) so tests can supply a fake
// without touching the network.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { apiClient, type ApiClient, type RoleAwareSessionUser } from '../api/client.js';

/** Lifecycle of the auth check / actions. */
export type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated';

/** Value exposed by the auth context. */
export interface AuthContextValue {
  /** Current auth lifecycle state. */
  status: AuthStatus;
  /** Signed-in user, or null when not authenticated. */
  user: RoleAwareSessionUser | null;
  /** Authenticate; resolves on success, throws `AppError` on failure. */
  login(username: string, password: string): Promise<void>;
  /** Log out and return to the unauthenticated state. */
  logout(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export interface AuthProviderProps {
  children: ReactNode;
  /** API client to use; defaults to the real `fetch`-backed client. */
  client?: ApiClient;
}

/**
 * Provides auth state to the tree. On mount it queries the current session so
 * a returning user with a valid cookie skips the login screen; any failure or
 * unauthenticated response leaves the user logged out.
 */
export function AuthProvider({ children, client = apiClient }: AuthProviderProps): JSX.Element {
  const [status, setStatus] = useState<AuthStatus>('checking');
  const [user, setUser] = useState<RoleAwareSessionUser | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const result = await client.getAuthStatus();
        if (!active) return;
        if (result.authenticated && result.user) {
          setUser(result.user);
          setStatus('authenticated');
        } else {
          setUser(null);
          setStatus('unauthenticated');
        }
      } catch {
        // Treat any error (network/401/...) as unauthenticated (Req 12.6).
        if (!active) return;
        setUser(null);
        setStatus('unauthenticated');
      }
    })();
    return () => {
      active = false;
    };
  }, [client]);

  const login = useCallback(
    async (username: string, password: string): Promise<void> => {
      const signedIn = await client.login(username, password);
      setUser(signedIn);
      setStatus('authenticated');
    },
    [client],
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await client.logout();
    } finally {
      // Always drop local auth state, even if the server call fails.
      setUser(null);
      setStatus('unauthenticated');
    }
  }, [client]);

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, login, logout }),
    [status, user, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Access the auth context. Throws if used outside an `<AuthProvider>`. */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (ctx === undefined) {
    throw new Error('useAuth must be used within an <AuthProvider>');
  }
  return ctx;
}
