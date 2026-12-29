export type AppUser = {
  id: number;
  telegramId: number;
  username: string | null;
  firstName: string;
  lastName: string | null;
  photoUrl: string | null;
  status: 'active' | 'suspended' | 'deleted';
  role: string;
  permissions: string[];
};

type AuthResponse = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  user: AppUser;
};

const ACCESS_KEY = 'jmbot.access';
const REFRESH_KEY = 'jmbot.refresh';

export const tokenStore = {
  get access() {
    return localStorage.getItem(ACCESS_KEY);
  },
  get refresh() {
    return localStorage.getItem(REFRESH_KEY);
  },
  save(access: string, refresh: string) {
    localStorage.setItem(ACCESS_KEY, access);
    localStorage.setItem(REFRESH_KEY, refresh);
  },
  clear() {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
  },
};

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, body.error ?? 'unknown', body.message ?? res.statusText);
  }
  return body as T;
}

export async function loginWithInitData(initData: string): Promise<AuthResponse> {
  const res = await fetch('/api/auth/telegram', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData }),
  });
  const data = await parse<AuthResponse>(res);
  tokenStore.save(data.accessToken, data.refreshToken);
  return data;
}

async function refreshTokens(): Promise<boolean> {
  const refreshToken = tokenStore.refresh;
  if (!refreshToken) return false;

  const res = await fetch('/api/auth/refresh', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  });
  if (!res.ok) {
    tokenStore.clear();
    return false;
  }
  const data = (await res.json()) as AuthResponse;
  tokenStore.save(data.accessToken, data.refreshToken);
  return true;
}

/** fetch wrapper that attaches the access token and retries once after a refresh. */
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const call = () =>
    fetch(path, {
      ...init,
      headers: {
        ...init.headers,
        ...(tokenStore.access ? { authorization: `Bearer ${tokenStore.access}` } : {}),
      },
    });

  let res = await call();
  if (res.status === 401 && (await refreshTokens())) {
    res = await call();
  }
  return parse<T>(res);
}
