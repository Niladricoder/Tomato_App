import { ChefHat, CheckCircle2, CreditCard, Flame, XCircle } from 'lucide-react';
import { useTomatoStore } from '../store/useTomatoStore';

export function RestaurantPortal() {
  const {
    mode,
    orders,
    actors,
    activeRestaurantId,
    setActiveRestaurantId,
    transitionOrder,
    simulatePayment,
    setTrackedOrderId,
    setActiveTab,
  } = useTomatoStore();

  return (
    <div className="mx-auto max-w-6xl px-4 pb-20 pt-24 sm:px-6 lg:px-8">
      <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-tomato-500">
            <ChefHat className="h-4 w-4" /> Kitchen Dispatch Portal
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-ink">
            Manage Incoming Orders
          </h1>
          <p className="mt-1 text-sm text-muted">
            Enforces payment gate before ACCEPTED, and queues async BullMQ dispatch when marked READY.
          </p>
        </div>

        <select
          value={activeRestaurantId}
          onChange={(e) => setActiveRestaurantId(e.target.value)}
          className="rounded-xl border border-neutral-200 bg-white px-3.5 py-2 text-sm font-semibold text-ink shadow-sm"
        >
          {actors.restaurants.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name ?? r.id.slice(0, 12)}
            </option>
          ))}
        </select>
      </div>

      {orders.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-neutral-300 bg-white p-14 text-center">
          <ChefHat className="mx-auto h-10 w-10 text-neutral-300" />
          <p className="mt-3 font-display text-lg font-bold text-ink">No kitchen orders yet</p>
          <p className="mt-1 text-sm text-muted">Place an order from Discover to see it appear here.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {orders.map((order) => (
            <div
              key={order.id}
              className="flex flex-col justify-between rounded-3xl border border-neutral-200/80 bg-white p-5 shadow-card"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={() => {
                      setTrackedOrderId(order.id);
                      setActiveTab('track');
                    }}
                    className="font-mono text-sm font-bold text-ink hover:text-tomato-500"
                  >
                    #{order.id.slice(0, 12)}
                  </button>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                        order.payment_status === 'SUCCEEDED'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      PAY: {order.payment_status}
                    </span>
                    <span className="rounded-full bg-ink px-2.5 py-0.5 text-[10px] font-bold text-white">
                      {order.status}
                    </span>
                  </div>
                </div>

                <ul className="mt-3 space-y-1 text-xs text-neutral-600">
                  {order.items.map((item, i) => (
                    <li key={i} className="flex justify-between">
                      <span>
                        {item.qty}× {item.name}
                      </span>
                      <span className="font-semibold">₹{item.price * item.qty}</span>
                    </li>
                  ))}
                </ul>

                <div className="mt-3 flex items-center justify-between border-t border-neutral-100 pt-2.5 text-sm font-bold text-ink">
                  <span>Total</span>
                  <span>₹{order.total}</span>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                {mode === 'demo' && order.status === 'PLACED' && order.payment_status !== 'SUCCEEDED' && (
                  <button
                    onClick={() => void simulatePayment(order.id)}
                    className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                  >
                    <CreditCard className="h-3.5 w-3.5" /> Simulate Payment
                  </button>
                )}
                {mode === 'live' && order.status === 'PLACED' && order.payment_status !== 'SUCCEEDED' && (
                  <p className="w-full rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    Waiting for a payment provider to confirm payment.
                  </p>
                )}

                {order.status === 'PLACED' && order.payment_status === 'SUCCEEDED' && (
                  <button
                    onClick={() => void transitionOrder(order.id, 'ACCEPTED', 'restaurant')}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-ink px-3 py-2 text-xs font-bold text-white transition hover:bg-neutral-800"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Accept Order
                  </button>
                )}
                {mode === 'demo' && order.status === 'PLACED' && order.payment_status !== 'SUCCEEDED' && (
                  <p className="w-full rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    Order acceptance is locked until payment succeeds.
                  </p>
                )}

                {order.status === 'ACCEPTED' && (
                  <button
                    onClick={() => void transitionOrder(order.id, 'READY', 'restaurant')}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-tomato-500 px-3 py-2 text-xs font-bold text-white shadow-float transition hover:bg-tomato-600"
                  >
                    <Flame className="h-3.5 w-3.5" /> Mark Ready (Dispatch!)
                  </button>
                )}

                {(order.status === 'PLACED' || order.status === 'ACCEPTED' || order.status === 'READY') && (
                  <button
                    onClick={() => void transitionOrder(order.id, 'CANCELLED', 'restaurant')}
                    className="flex items-center justify-center gap-1 rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-bold text-red-600 hover:bg-red-50"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Cancel
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
