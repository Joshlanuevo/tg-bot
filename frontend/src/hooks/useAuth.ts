import { useEffect, useState } from 'react';
import { retrieveRawInitData } from '@telegram-apps/sdk-react';
import { loginWithInitData, type AppUser } from '../lib/api';

type AuthState =
  | { status: 'loading' }
  | { status: 'authenticated'; user: AppUser }
  | { status: 'error'; message: string };

export function useAuth(): AuthState {
  const [state, setState] = useState<AuthState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;

    (async () => {
      let initData: string | undefined;
      try {
        initData = retrieveRawInitData();
      } catch {
        initData = undefined;
      }

      if (!initData) {
        if (!cancelled) {
          setState({
            status: 'error',
            message: 'Not running inside Telegram. Open this app from the bot.',
          });
        }
        return;
      }

      try {
        const { user } = await loginWithInitData(initData);
        if (!cancelled) setState({ status: 'authenticated', user });
      } catch (err) {
        if (!cancelled) {
          setState({ status: 'error', message: err instanceof Error ? err.message : 'Login failed' });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
