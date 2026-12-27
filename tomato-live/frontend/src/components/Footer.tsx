export function Footer() {
  return (
    <footer className="mt-20 border-t border-neutral-200 bg-white">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="flex flex-col justify-between gap-8 sm:flex-row sm:items-center">
          <div>
            <span className="font-display text-3xl font-extrabold italic text-ink">
              tomato<span className="ml-1 text-tomato-500">.</span>
            </span>
            <p className="mt-2 max-w-md text-sm text-muted">
              High-concurrency order dispatch and live tracking platform engineered for 50,000 daily orders. Built with React, Vite, Tailwind CSS, Framer Motion, Fastify, PostgreSQL, Redis GEO &amp; BullMQ.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-8 text-xs text-muted sm:grid-cols-3">
            <div>
              <p className="mb-2 font-bold uppercase tracking-wider text-ink">Platform</p>
              <p className="mb-1">Order State Machine</p>
              <p className="mb-1">Redis GEO Tracking</p>
              <p>Async BullMQ Dispatch</p>
            </div>
            <div>
              <p className="mb-2 font-bold uppercase tracking-wider text-ink">Security</p>
              <p className="mb-1">JWT Role Guards</p>
              <p className="mb-1">HMAC-SHA256 Webhooks</p>
              <p>Idempotent Checkout</p>
            </div>
            <div>
              <p className="mb-2 font-bold uppercase tracking-wider text-ink">APIs</p>
              <p className="mb-1">OpenAPI /docs</p>
              <p className="mb-1">SSE /api/orders/:id/track</p>
              <p>AI /api/support/ask</p>
            </div>
          </div>
        </div>
        <div className="mt-10 border-t border-neutral-100 pt-6 text-xs text-neutral-400">
          Tomato Live • Order Dispatch &amp; Live Tracking Demo Interface
        </div>
      </div>
    </footer>
  );
}
