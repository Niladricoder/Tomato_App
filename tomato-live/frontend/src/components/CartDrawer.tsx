import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Flame,
  KeyRound,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import { useTomatoStore } from '../store/useTomatoStore';
import { CITY_CENTER } from '../data/catalog';

export function CartDrawer() {
  const {
    cart,
    cartOpen,
    setCartOpen,
    updateCartQty,
    clearCart,
    cartTotal,
    cartRestaurant,
    placeOrder,
    simulatePayment,
    setActiveTab,
  } = useTomatoStore();

  const [idempotencyKey, setIdempotencyKey] = useState(() => `idem-${crypto.randomUUID().slice(0, 12)}`);
  const [submitting, setSubmitting] = useState(false);

  const handleCheckout = async (payImmediately: boolean) => {
    setSubmitting(true);
    try {
      const order = await placeOrder(
        { lat: CITY_CENTER.lat + 0.015, lng: CITY_CENTER.lng + 0.014 },
        idempotencyKey,
      );
      if (order) {
        if (payImmediately) {
          await simulatePayment(order.id, order.total, 'payment.succeeded');
        }
        setIdempotencyKey(`idem-${crypto.randomUUID().slice(0, 12)}`);
        setActiveTab('track');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {cartOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-sm"
          onClick={() => setCartOpen(false)}
        >
          <motion.aside
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 360, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-neutral-100 px-5 py-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-tomato-50 text-tomato-500">
                  <ShoppingBag className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-lg font-bold text-ink">Your Order</h3>
                  {cartRestaurant && (
                    <p className="text-xs text-muted">{cartRestaurant.name}</p>
                  )}
                </div>
              </div>
              <button
                onClick={() => setCartOpen(false)}
                className="rounded-full p-2 text-neutral-500 transition hover:bg-neutral-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {cart.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                <ShoppingBag className="h-14 w-14 text-neutral-200" />
                <p className="mt-4 font-display text-lg font-bold text-ink">Your cart is empty</p>
                <p className="mt-1 text-sm text-muted">
                  Pick a dish from any kitchen on Discover to test idempotent ordering and live dispatch.
                </p>
              </div>
            ) : (
              <>
                <div className="flex-1 space-y-3 overflow-y-auto p-5">
                  {cart.map((c) => (
                    <div
                      key={c.item.id}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-neutral-100 p-3"
                    >
                      <img
                        src={c.item.image}
                        alt={c.item.name}
                        className="h-14 w-14 rounded-xl object-cover"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-display text-sm font-bold text-ink">
                          {c.item.name}
                        </p>
                        <p className="text-xs font-semibold text-neutral-500">
                          ₹{c.item.price} each
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 rounded-lg border border-tomato-200 bg-tomato-50/50 px-1.5 py-1">
                        <button
                          onClick={() => updateCartQty(c.item.id, -1)}
                          className="text-tomato-600 hover:text-tomato-700"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="min-w-[20px] text-center text-xs font-bold text-ink">
                          {c.qty}
                        </span>
                        <button
                          onClick={() => updateCartQty(c.item.id, 1)}
                          className="text-tomato-600 hover:text-tomato-700"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}

                  {/* Idempotency Key box */}
                  <div className="rounded-2xl border border-neutral-200 bg-neutral-50 p-3">
                    <div className="flex items-center justify-between text-xs font-semibold text-neutral-700">
                      <span className="flex items-center gap-1.5">
                        <KeyRound className="h-3.5 w-3.5 text-tomato-500" />
                        Idempotency-Key Header
                      </span>
                      <button
                        onClick={() => setIdempotencyKey(`idem-${crypto.randomUUID().slice(0, 12)}`)}
                        className="text-[11px] font-bold text-tomato-600 hover:underline"
                      >
                        Regenerate
                      </button>
                    </div>
                    <input
                      value={idempotencyKey}
                      onChange={(e) => setIdempotencyKey(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-neutral-700 focus:border-tomato-400 focus:outline-none"
                    />
                  </div>

                  {cartRestaurant && cartRestaurant.surgeMultiplier > 1.0 && (
                    <div className="flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                      <Flame className="h-4 w-4 text-amber-500" />
                      Surge zone ({cartRestaurant.surgeMultiplier}x) — priority BullMQ dispatch enabled
                    </div>
                  )}
                </div>

                <div className="space-y-2.5 border-t border-neutral-100 bg-neutral-50/70 p-5">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted">Order Total</span>
                    <span className="font-display text-xl font-extrabold text-ink">
                      ₹{cartTotal.toFixed(2)}
                    </span>
                  </div>

                  <button
                    disabled={submitting}
                    onClick={() => void handleCheckout(true)}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-tomato-500 py-3 text-sm font-bold text-white shadow-float transition hover:bg-tomato-600 disabled:opacity-60"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    Place Order &amp; Pay (HMAC Webhook)
                  </button>

                  <div className="flex gap-2">
                    <button
                      disabled={submitting}
                      onClick={() => void handleCheckout(false)}
                      className="flex-1 rounded-xl border border-neutral-300 bg-white py-2 text-xs font-bold text-neutral-700 transition hover:border-tomato-300 hover:text-tomato-600"
                    >
                      Place Unpaid (Test M6 Gate)
                    </button>
                    <button
                      onClick={clearCart}
                      className="flex items-center justify-center rounded-xl border border-neutral-200 bg-white px-3 text-neutral-500 transition hover:text-red-600"
                      title="Clear cart"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
