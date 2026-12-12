import { createContext } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import type { AccountAccess } from './access';

export type AuthContextValue = {
  session: Session | null;
  user: User | null;
  ready: boolean;
  isRegistered: boolean;
  isAnonymous: boolean;
  hasLegacySession: boolean | null;
  access: AccountAccess | null;
  accessReady: boolean;
  accessError: string | null;
  refreshAccess: () => Promise<AccountAccess | null>;
  refreshLegacySession: () => Promise<void>;
};

export const AuthContext = createContext<AuthContextValue>({
  session: null,
  user: null,
  ready: false,
  isRegistered: false,
  isAnonymous: false,
  hasLegacySession: null,
  access: null,
  accessReady: false,
  accessError: null,
  refreshAccess: async () => null,
  refreshLegacySession: async () => undefined,
});
