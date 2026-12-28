import { useEffect, useState } from 'react';

type Health = { status: string; db: string; redis: string };

export default function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then(setHealth)
      .catch((e: Error) => setError(e.message));
  }, []);

  return (
    <main className="mx-auto flex min-h-full max-w-md flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">JM Bot</h1>
        <p className="text-sm opacity-60">Telegram Mini App</p>
      </header>

      <section className="rounded-xl border border-black/10 p-4 dark:border-white/15">
        <h2 className="mb-3 text-sm font-medium uppercase tracking-wide opacity-60">
          Backend status
        </h2>
        {error && <p className="text-sm text-red-500">API unreachable: {error}</p>}
        {!error && !health && <p className="text-sm opacity-60">Checking…</p>}
        {health && (
          <ul className="space-y-1 text-sm">
            <li>API: <span className="font-mono">{health.status}</span></li>
            <li>MySQL: <span className="font-mono">{health.db}</span></li>
            <li>Redis: <span className="font-mono">{health.redis}</span></li>
          </ul>
        )}
      </section>
    </main>
  );
}
