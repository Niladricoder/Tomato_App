import { useEffect, useState } from 'react';
import { CheckCircle2, CreditCard, ShieldCheck } from 'lucide-react';
import { tomatoApi } from '../lib/api';
import type { DemoPaymentDetails } from '../types';

export function DemoPaymentPage({ token }: { token: string }) {
  const [payment, setPayment] = useState<DemoPaymentDetails | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);

  useEffect(() => {
    void tomatoApi.getDemoPaymentSession(token)
      .then(setPayment)
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'Could not load this payment link.');
      });
  }, [token]);

  const confirmPayment = async () => {
    setWorking(true);
    setError('');
    try {
      await tomatoApi.confirmDemoPayment(token);
      setPayment((current) =>
        current ? { ...current, payment_status: 'SUCCEEDED', expired: false } : current,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not confirm demo payment.');
    } finally {
      setWorking(false);
    }
  };

  const paid = payment?.payment_status === 'SUCCEEDED';
  const expired = payment?.expired === true;
  const unavailable = Boolean(payment && !paid && !expired && !payment.payable);

  return (
    <main className="flex min-h-screen items-center justify-center bg-neutral-50 px-4 py-10">
      <section className="w-full max-w-md rounded-3xl border border-neutral-200 bg-white p-7 text-center shadow-card sm:p-9">
        <div className={`mx-auto flex h-14 w-14 items-center justify-center rounded-2xl ${
          paid ? 'bg-emerald-50 text-emerald-600' : 'bg-tomato-50 text-tomato-600'
        }`}>
          {paid ? <CheckCircle2 className="h-7 w-7" /> : <CreditCard className="h-7 w-7" />}
        </div>
        <p className="mt-5 flex items-center justify-center gap-1.5 text-xs font-bold uppercase tracking-wider text-tomato-600">
          <ShieldCheck className="h-4 w-4" /> Tomato demo checkout
        </p>
        <h1 className="mt-2 font-display text-2xl font-bold text-ink">
          {paid
            ? 'Demo payment successful'
            : expired
              ? 'Payment link expired'
              : unavailable
                ? 'Order cannot be paid'
                : 'Confirm demo payment'}
        </h1>
        <p className="mt-2 text-sm text-muted">
          This is a simulation. No money will be charged or transferred.
        </p>

        {payment && (
          <div className="mt-6 rounded-2xl bg-neutral-50 p-4 text-left">
            <div className="flex justify-between gap-3 text-sm">
              <span className="text-muted">Order</span>
              <span className="font-mono font-semibold text-ink">#{payment.order_id.slice(0, 12)}</span>
            </div>
            <div className="mt-3 flex justify-between gap-3 border-t border-neutral-200 pt-3">
              <span className="text-sm text-muted">Amount</span>
              <span className="font-display text-xl font-extrabold text-ink">
                ₹{payment.amount.toFixed(2)}
              </span>
            </div>
          </div>
        )}

        {error && (
          <p className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
            {error}
          </p>
        )}

        {payment && !paid && !expired && payment.payable && (
          <button
            className="mt-5 w-full rounded-xl bg-tomato-500 py-3 text-sm font-bold text-white shadow-float transition hover:bg-tomato-600 disabled:cursor-wait disabled:opacity-60"
            disabled={working}
            onClick={() => void confirmPayment()}
            type="button"
          >
            {working ? 'Confirming…' : `Pay ₹${payment.amount.toFixed(2)} (Demo)`}
          </button>
        )}

        {paid && (
          <p className="mt-5 rounded-xl bg-emerald-50 px-3 py-3 text-sm font-semibold text-emerald-800" role="status">
            Payment confirmed. Return to the order page to see its live status update.
          </p>
        )}
      </section>
    </main>
  );
}
