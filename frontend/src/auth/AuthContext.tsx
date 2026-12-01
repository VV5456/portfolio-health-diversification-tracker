import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { authApi, setUnauthorizedHandler } from '../api/client';
import { User } from '../types';

interface AuthState {
  /** null = logged out; undefined = still checking the session on first load. */
  user: User | null | undefined;
  login: (username: string, password: string) => Promise<User>;
  /** Creates the account; the caller shows the recovery code, then calls setUser(user). */
  signup: (username: string, password: string) => Promise<{ user: User; recoveryCode: string }>;
  logout: () => Promise<void>;
  logoutEverywhere: () => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
  /** Set the user after sign-up or recovery (once the recovery code has been shown). */
  setUser: (user: User | null) => void;
  /** Re-read /auth/me. */
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

/**
 * Who is logged in, for the whole app. The session itself is an httpOnly cookie: this only
 * keeps the public user record that /api/auth/me returns.
 */
export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  const refresh = useCallback(async () => {
    try {
      setUser(await authApi.me());
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    void refresh();
    // Any data request that comes back 401 means the session is gone: show the login page.
    setUnauthorizedHandler(() => setUser(null));
    return () => setUnauthorizedHandler(null);
  }, [refresh]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      setUser,
      refresh,
      login: async (username, password) => {
        const u = await authApi.login(username, password);
        setUser(u);
        return u;
      },
      // Not logged into the UI yet: the sign-up page must show the recovery code first
      // (setting the user now would redirect away from it).
      signup: (username, password) => authApi.signup(username, password),
      logout: async () => {
        await authApi.logout().catch(() => undefined);
        setUser(null);
      },
      logoutEverywhere: async () => {
        await authApi.logoutAll();
        setUser(null);
      },
      deleteAccount: async (password) => {
        await authApi.deleteAccount(password);
        setUser(null);
      },
    }),
    [user, refresh]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
