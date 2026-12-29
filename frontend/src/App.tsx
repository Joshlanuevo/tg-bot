import { useAuth } from './hooks/useAuth';

export default function App() {
  const auth = useAuth();

  return (
    <main className="mx-auto flex min-h-full max-w-md flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">JM Bot</h1>
        <p className="text-sm opacity-60">Telegram Mini App</p>
      </header>

      {auth.status === 'loading' && <p className="text-sm opacity-60">Signing you in…</p>}

      {auth.status === 'error' && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/5 p-4">
          <p className="text-sm text-red-500">{auth.message}</p>
        </div>
      )}

      {auth.status === 'authenticated' && (
        <section className="rounded-xl border border-black/10 p-4 dark:border-white/15">
          <div className="flex items-center gap-3">
            {auth.user.photoUrl && (
              <img src={auth.user.photoUrl} alt="" className="size-12 rounded-full" />
            )}
            <div>
              <p className="font-medium">
                {auth.user.firstName} {auth.user.lastName ?? ''}
              </p>
              {auth.user.username && (
                <p className="text-sm opacity-60">@{auth.user.username}</p>
              )}
            </div>
          </div>

          <dl className="mt-4 space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="opacity-60">Role</dt>
              <dd className="font-mono">{auth.user.role}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="opacity-60">Permissions</dt>
              <dd className="text-right font-mono text-xs">
                {auth.user.permissions.join(', ') || '—'}
              </dd>
            </div>
          </dl>
        </section>
      )}
    </main>
  );
}
