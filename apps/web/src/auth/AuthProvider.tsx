import { createContext, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { UserProfile, ChangePasswordRequest, LoginRequest } from '@syncflow/shared';
import { api, ApiRequestError } from '../lib/api';

type Status = 'loading' | 'authenticated' | 'anonymous';

interface AuthContextValue {
  status: Status;
  user: UserProfile | null;
  login: (data: LoginRequest) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (data: ChangePasswordRequest) => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [status, setStatus] = useState<Status>('loading');

  useEffect(() => {
    let active = true;
    api
      .me()
      .then((a) => {
        if (!active) return;
        setUser(a);
        setStatus('authenticated');
      })
      .catch((e: unknown) => {
        if (!active) return;
        if (!(e instanceof ApiRequestError && e.status === 401)) console.error(e);
        setStatus('anonymous');
      });
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (data: LoginRequest) => {
    const a = await api.login(data);
    setUser(a);
    setStatus('authenticated');
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setUser(null);
      setStatus('anonymous');
    }
  }, []);

  const changePassword = useCallback(async (data: ChangePasswordRequest) => {
    const a = await api.changePassword(data);
    setUser(a);
    setStatus('authenticated');
  }, []);

  const value = useMemo(
    () => ({ status, user, login, logout, changePassword }),
    [status, user, login, logout, changePassword],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
