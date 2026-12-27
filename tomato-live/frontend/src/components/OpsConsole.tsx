import { useState } from 'react';
import { Activity, AlertTriangle, Server, ShieldCheck, Users } from 'lucide-react';
import { useTomatoStore } from '../store/useTomatoStore';

const isUuid = (value: string) =>
  /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);

export function OpsConsole() {
  const {
    mode,
    setMode,
    backendOnline,
    checkBackendHealth,
    actors,
    provisionEvalActors,
    getDelaySummary,
    orders,
    notify,
  } = useTomatoStore();
  const [provisioning, setProvisioning] = useState(false);

  const summary = getDelaySummary();
  const liveActorsReady =
    actors.customers.length > 0 &&
    actors.restaurants.length > 0 &&
    actors.riders.length > 0 &&
    [...actors.customers, ...actors.restaurants, ...actors.riders].every((actor) =>
      isUuid(actor.id),
    );

  return (
    <div className="mx-auto max-w-6xl px-4 pb-20 pt-24 sm:px-6 lg:px-8">
      <div className="mb-8">
        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-tomato-500">
          <ShieldCheck className="h-4 w-4" /> Ops, Health &amp; Eval Provisioning
        </p>
        <h1 className="mt-1 font-display text-3xl font-bold text-ink">
          System Control Center
        </h1>
        <p className="mt-1 text-sm text-muted">
          Switch between the real Fastify backend and built-in Demo Simulator, provision eval actors, and inspect delay classifications.
        </p>
      </div>

      {/* Mode & Backend Health */}
      <div className="mb-6 grid grid-cols-1 gap-5 md:grid-cols-2">
        <div className="rounded-3xl border border-neutral-200/80 bg-white p-6 shadow-card">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-display text-lg font-bold text-ink">
              <Server className="h-5 w-5 text-tomato-500" /> Backend Connection
            </h2>
            <span
              className={`rounded-full px-3 py-1 text-xs font-bold ${
                backendOnline
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-800'
              }`}
            >
              {backendOnline ? 'Online' : 'Offline'}
            </span>
          </div>

          <p className="mt-2 text-xs text-muted">
            Targets <code className="rounded bg-neutral-100 px-1.5 py-0.5">/api/*</code> (proxied to{' '}
            <code className="rounded bg-neutral-100 px-1.5 py-0.5">http://localhost:3000</code> in dev).
          </p>
          <p className="mt-2 text-xs text-muted">
            Live mode requires a ready PostgreSQL schema and Redis connection.
          </p>
          <p className="mt-2 text-xs text-muted">
            {mode === 'live' && liveActorsReady
              ? 'Backend actors are loaded. Test actor provisioning is for evaluation environments, not production user onboarding.'
              : 'Live ordering requires backend-issued UUIDs and tokens; demo actors are never sent to the API.'}
          </p>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              onClick={() => setMode('demo')}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
                mode === 'demo' ? 'bg-ink text-white' : 'border border-neutral-200 bg-white text-ink'
              }`}
            >
              Demo Simulator
            </button>
            <button
              onClick={() => {
                void checkBackendHealth().then((ok) => {
                  if (ok) {
                    setMode('live');
                    notify('success', 'Switched to Live API Mode');
                  } else {
                    notify('error', 'Backend not ready', 'Start the API, Redis, and PostgreSQL; then apply the database migrations.');
                  }
                });
              }}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
                mode === 'live'
                  ? 'bg-emerald-600 text-white'
                  : 'border border-neutral-200 bg-white text-ink'
              }`}
            >
              Live API Mode
            </button>
            <button
              onClick={() => void checkBackendHealth()}
              className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-semibold text-neutral-700 hover:border-tomato-400"
            >
              Re-probe readiness
            </button>
          </div>
        </div>

        <div className="rounded-3xl border border-neutral-200/80 bg-white p-6 shadow-card">
          <h2 className="flex items-center gap-2 font-display text-lg font-bold text-ink">
            <Users className="h-5 w-5 text-tomato-500" /> Eval Actors Hook
          </h2>
          <p className="mt-2 text-xs text-muted">
            Creates temporary test actors and seeds rider GPS in Redis. Requires <code>ENABLE_EVAL_HOOKS=true</code>; not for real account setup.
          </p>
          <div className="mt-3 flex gap-4 text-xs font-semibold text-ink">
            <span>Customers: {actors.customers.length}</span>
            <span>Restaurants: {actors.restaurants.length}</span>
            <span>Riders: {actors.riders.length}</span>
          </div>
          <button
            disabled={provisioning || mode !== 'live'}
            onClick={() => {
              setProvisioning(true);
              void provisionEvalActors({ riders: 4, restaurants: 6, customers: 2, capacity: 2 })
                .finally(() => setProvisioning(false));
            }}
            className="mt-4 w-full rounded-xl bg-tomato-500 py-2.5 text-xs font-bold text-white shadow-float transition hover:bg-tomato-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {provisioning ? 'Provisioning…' : 'Provision Test Actors (4 Riders, 6 Kitchens, 2 Customers)'}
          </button>
        </div>
      </div>

      {/* Delay Reasons Classifier Summary */}
      <div className="rounded-3xl border border-neutral-200/80 bg-white p-6 shadow-card">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="flex items-center gap-2 font-display text-lg font-bold text-ink">
            <Activity className="h-5 w-5 text-tomato-500" /> Active Delay Classifications
          </h2>
          <span className="text-xs font-semibold text-muted">{orders.length} total orders in session</span>
        </div>

        {summary.counts.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">No active delayed orders.</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {summary.counts.map((c) => (
              <div
                key={c.delay_reason}
                className="flex items-center justify-between rounded-2xl border border-neutral-100 bg-neutral-50 px-4 py-3"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle
                    className={`h-4 w-4 ${
                      c.delay_reason === 'ON_TIME' ? 'text-emerald-600' : 'text-amber-500'
                    }`}
                  />
                  <span className="font-mono text-xs font-bold text-ink">{c.delay_reason}</span>
                </div>
                <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-extrabold text-ink shadow-sm">
                  {c.count}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
