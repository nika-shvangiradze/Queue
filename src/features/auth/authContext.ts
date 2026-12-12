import { createContext } from 'react';
import type { Session, User } from '@supabase/supabase-js';

export type AuthContextValue = {
  session: Session | null;
  user: User | null;
  ready: boolean;
  isRegistered: boolean;
};

export const AuthContext = createContext<AuthContextValue>({
  session: null,
  user: null,
  ready: false,
  isRegistered: false,
});
