import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { authApi, setUnauthorizedHandler } from '../api/client';
import { User } from '../types';

interface AuthState {
  /** null = logged out; undefined = still checking the session on first load. */
  user: User | null | undefined;
  login: (email: string, password: string) => Promise<User>;
  signup: (email: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  logoutEverywhere: () => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
  /** Replace the user after a server change (verified email, password reset). */
  setUser: (user: User | null) => void;
  /** Re-read /auth/me (e.g. after verifying the email in another tab). */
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
      login: async (email, password) => {
        const u = await authApi.login(email, password);
        setUser(u);
        return u;
      },
      signup: async (email, password) => {
        const u = await authApi.signup(email, password);
        setUser(u);
        return u;
      },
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
