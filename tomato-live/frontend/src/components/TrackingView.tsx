import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { motion } from 'framer-motion';
import { QRCodeSVG } from 'qrcode.react';
import {
  Bot,
  CheckCircle2,
  Clock,
  CreditCard,
  MapPin,
  QrCode,
  Radio,
  Send,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { buildDemoPaymentUrl, isLoopbackHostname } from '../lib/api';
import { useTomatoStore } from '../store/useTomatoStore';
import { CITY_CENTER } from '../data/catalog';
import type { DemoPaymentSession, OrderStatus, SupportResponse } from '../types';

const STEPS: { status: OrderStatus; label: string }[] = [
  { status: 'PLACED', label: 'Placed' },
  { status: 'ACCEPTED', label: 'Accepted' },
  { status: 'READY', label: 'Ready' },
  { status: 'PICKED_UP', label: 'Picked Up' },
  { status: 'DELIVERED', label: 'Delivered' },
];

export function TrackingView() {
  const {
    restaurants,
    orders,
    trackedOrder,
    setTrackedOrderId,
    trackingEvents,
    simulatePayment,
    createDemoPaymentSession,
    askSupport,
    setActiveTab,
    mode,
  } = useTomatoStore();

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersRef = useRef<{
    rest?: L.Marker;
    cust?: L.Marker;
    rider?: L.Marker;
    line?: L.Polyline;
  }>({});

  const [question, setQuestion] = useState('');
  const [supportLoading, setSupportLoading] = useState(false);
  const [demoPaymentSession, setDemoPaymentSession] = useState<DemoPaymentSession | null>(null);
  const [paymentSessionError, setPaymentSessionError] = useState('');
  const [paymentSessionLoading, setPaymentSessionLoading] = useState(false);
  const [chatLog, setChatLog] = useState<
    { role: 'user' | 'assistant'; text: string; meta?: SupportResponse }[]
  >([]);

  useEffect(() => {
    setDemoPaymentSession(null);
    setPaymentSessionError('');
  }, [trackedOrder?.id]);

  useEffect(() => {
    if (
      mode !== 'live' ||
      !trackedOrder ||
      trackedOrder.status !== 'PLACED' ||
      trackedOrder.payment_status !== 'PENDING' ||
      demoPaymentSession?.order_id === trackedOrder.id
    ) {
      return;
    }

    let cancelled = false;
    setPaymentSessionLoading(true);
    void createDemoPaymentSession(trackedOrder.id)
      .then((session) => {
        if (!cancelled) setDemoPaymentSession(session);
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setPaymentSessionError(
            cause instanceof Error ? cause.message : 'Could not create a demo payment QR.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setPaymentSessionLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    mode,
    trackedOrder?.id,
    trackedOrder?.status,
    trackedOrder?.payment_status,
    demoPaymentSession?.order_id,
    createDemoPaymentSession,
  ]);

  const restLoc =
    restaurants.find((r) => r.id === trackedOrder?.restaurant_id)?.location ?? CITY_CENTER;
  const custLoc = trackedOrder
    ? { lat: trackedOrder.delivery_lat, lng: trackedOrder.delivery_lng }
    : { lat: CITY_CENTER.lat + 0.014, lng: CITY_CENTER.lng + 0.014 };
  const riderLoc = trackedOrder?.rider_location ?? null;

  // Initialize Leaflet Map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [restLoc.lat, restLoc.lng],
      zoom: 14,
      zoomControl: true,
    });
    L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      maxZoom: 19,
    }).addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      markersRef.current = {};
    };
  }, []);

  // Update markers & polyline whenever order/rider location shifts
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !trackedOrder) return;

    const restIcon = L.divIcon({
      className: '',
      html: `<div style="width:32px;height:32px;border-radius:12px;background:#1c1c1c;color:white;display:flex;align-items:center;justify-content:center;font-size:15px;box-shadow:0 4px 14px rgba(0,0,0,0.3);border:2px solid white;">🍽️</div>`,
      iconSize: [32, 32],
      iconAnchor: [16, 16],
    });
    const custIcon = L.divIcon({
      className: '',
      html: `<div style="width:32px;height:32px;border-radius:50%;background:#16a34a;color:white;display:flex;align-items:center;justify-content:center;font-size:15px;box-shadow:0 4px 14px rgba(22,163,74,0.4);border:2px solid white;">🏠</div>`,
      iconSize: [32, 32],
      iconAnchor: [16, 16],
    });
    const riderIcon = L.divIcon({
      className: '',
      html: `<div style="position:relative;width:36px;height:36px;display:flex;align-items:center;justify-content:center;">
        <span class="rider-pulse-ring" style="position:absolute;inset:0;border-radius:50%;background:rgba(226,55,68,0.45);"></span>
        <span style="position:relative;width:34px;height:34px;border-radius:50%;background:#e23744;color:white;display:flex;align-items:center;justify-content:center;font-size:16px;border:2px solid white;box-shadow:0 4px 14px rgba(226,55,68,0.5);">🛵</span>
      </div>`,
      iconSize: [36, 36],
      iconAnchor: [18, 18],
    });

    if (!markersRef.current.rest) {
      markersRef.current.rest = L.marker([restLoc.lat, restLoc.lng], { icon: restIcon })
        .addTo(map)
        .bindPopup('Restaurant');
    } else {
      markersRef.current.rest.setLatLng([restLoc.lat, restLoc.lng]);
    }

    if (!markersRef.current.cust) {
      markersRef.current.cust = L.marker([custLoc.lat, custLoc.lng], { icon: custIcon })
        .addTo(map)
        .bindPopup('Delivery Address');
    } else {
      markersRef.current.cust.setLatLng([custLoc.lat, custLoc.lng]);
    }

    const points: [number, number][] = [[restLoc.lat, restLoc.lng]];
    if (riderLoc) {
      points.push([riderLoc.lat, riderLoc.lng]);
      if (!markersRef.current.rider) {
        markersRef.current.rider = L.marker([riderLoc.lat, riderLoc.lng], { icon: riderIcon })
          .addTo(map)
          .bindPopup('Live Rider');
      } else {
        markersRef.current.rider.setLatLng([riderLoc.lat, riderLoc.lng]);
      }
    } else if (markersRef.current.rider) {
      map.removeLayer(markersRef.current.rider);
      markersRef.current.rider = undefined;
    }
    points.push([custLoc.lat, custLoc.lng]);

    if (!markersRef.current.line) {
      markersRef.current.line = L.polyline(points, {
        color: '#e23744',
        weight: 4,
        dashArray: '8 8',
        opacity: 0.85,
      }).addTo(map);
    } else {
      markersRef.current.line.setLatLngs(points);
    }

    const bounds = L.latLngBounds(points);
    map.fitBounds(bounds, { padding: [48, 48], maxZoom: 15 });
  }, [trackedOrder, restLoc.lat, restLoc.lng, custLoc.lat, custLoc.lng, riderLoc?.lat, riderLoc?.lng]);

  const handleAsk = async (qText?: string) => {
    const prompt = (qText ?? question).trim();
    if (!prompt || !trackedOrder) return;
    setQuestion('');
    setChatLog((prev) => [...prev, { role: 'user', text: prompt }]);
    setSupportLoading(true);
    try {
      const res = await askSupport(trackedOrder.id, prompt);
      setChatLog((prev) => [...prev, { role: 'assistant', text: res.answer, meta: res }]);
    } catch (err) {
      setChatLog((prev) => [
        ...prev,
        { role: 'assistant', text: err instanceof Error ? err.message : 'Unable to reach support.' },
      ]);
    } finally {
      setSupportLoading(false);
    }
  };

  const handleCreateDemoPaymentSession = async () => {
    if (!trackedOrder) return;
    setPaymentSessionError('');
    setPaymentSessionLoading(true);
    try {
      setDemoPaymentSession(await createDemoPaymentSession(trackedOrder.id));
    } catch (cause) {
      setPaymentSessionError(
        cause instanceof Error ? cause.message : 'Could not create a demo payment QR.',
      );
    } finally {
      setPaymentSessionLoading(false);
    }
  };

  const activeDemoPaymentSession =
    trackedOrder && demoPaymentSession?.order_id === trackedOrder.id
      ? demoPaymentSession
      : null;
  const demoPaymentLink = activeDemoPaymentSession
    ? buildDemoPaymentUrl(activeDemoPaymentSession.token)
    : null;
  const demoPaymentUrl = demoPaymentLink?.toString() ?? null;
  const demoPaymentLinkIsLocal = demoPaymentLink
    ? isLoopbackHostname(demoPaymentLink.hostname)
    : false;

  if (!trackedOrder) {
    return (
      <div className="mx-auto max-w-4xl px-4 pb-20 pt-28 text-center">
        <MapPin className="mx-auto h-12 w-12 text-neutral-300" />
        <h2 className="mt-4 font-display text-2xl font-bold text-ink">No active orders yet</h2>
        <p className="mt-1 text-sm text-muted">Place an order from Discover to watch live SSE tracking &amp; ETA.</p>
        <button
          onClick={() => setActiveTab('discover')}
          className="mt-5 rounded-xl bg-tomato-500 px-6 py-2.5 text-sm font-bold text-white shadow-float hover:bg-tomato-600"
        >
          Browse Restaurants
        </button>
      </div>
    );
  }

  const currentIdx = STEPS.findIndex((s) => s.status === trackedOrder.status);
  const etaMins = Math.ceil(trackedOrder.eta_seconds / 60);

  return (
    <div className="mx-auto max-w-7xl px-4 pb-16 pt-24 sm:px-6 lg:px-8">
      {/* Header + Order Selector */}
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-tomato-500">
            <Radio className="h-4 w-4 animate-pulse" />
            <span>{mode === 'live' ? 'Live SSE Stream' : 'Simulated SSE Stream'} • GET /api/orders/:id/track</span>
          </div>
          <h1 className="mt-1 font-display text-3xl font-bold text-ink">
            Track Order <span className="font-mono text-xl text-muted">#{trackedOrder.id.slice(0, 12)}</span>
          </h1>
        </div>

        <select
          value={trackedOrder.id}
          onChange={(e) => setTrackedOrderId(e.target.value)}
          className="rounded-xl border border-neutral-200 bg-white px-3.5 py-2 text-sm font-semibold text-ink shadow-sm focus:border-tomato-500 focus:outline-none"
        >
          {orders.map((o) => (
            <option key={o.id} value={o.id}>
              {o.id.slice(0, 12)} — {o.status} (₹{o.total})
            </option>
          ))}
        </select>
      </div>

      {/* Main layout: Map + Details on Left, AI Support + SSE Inspector on Right */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          {/* Live ETA Banner */}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl bg-gradient-to-r from-[#1c1c1c] to-[#2c191a] p-6 text-white shadow-xl">
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-tomato-400">
                Status: {trackedOrder.status}
              </p>
              <h2 className="mt-1 font-display text-3xl font-extrabold">
                {trackedOrder.status === 'DELIVERED'
                  ? 'Delivered! Enjoy your meal'
                  : trackedOrder.status === 'CANCELLED'
                    ? 'Order Cancelled'
                    : `Arriving in ${etaMins} min`}
              </h2>
              <p className="mt-1 flex items-center gap-2 text-xs text-white/75">
                <Clock className="h-3.5 w-3.5" />
                Payment: <strong className="text-white">{trackedOrder.payment_status}</strong> • Total: <strong className="text-white">₹{trackedOrder.total}</strong>
                {trackedOrder.rider_id && <span>• Rider assigned</span>}
              </p>
            </div>

            {mode === 'demo' && trackedOrder.payment_status !== 'SUCCEEDED' && trackedOrder.status === 'PLACED' && (
              <button
                onClick={() => void simulatePayment(trackedOrder.id)}
                className="flex items-center gap-2 rounded-xl bg-tomato-500 px-4 py-2.5 text-xs font-bold text-white shadow-float transition hover:bg-tomato-600"
              >
                <CreditCard className="h-4 w-4" />
                Simulate Successful Payment
              </button>
            )}
            {mode === 'live' && trackedOrder.payment_status === 'PENDING' && trackedOrder.status === 'PLACED' && (
              <div className="flex flex-col items-center gap-2 rounded-2xl bg-white p-3 text-center text-ink shadow-lg">
                {!activeDemoPaymentSession ? (
                  <button
                    disabled={paymentSessionLoading}
                    onClick={() => void handleCreateDemoPaymentSession()}
                    className="flex items-center gap-2 rounded-xl bg-tomato-500 px-4 py-2.5 text-xs font-bold text-white shadow-float transition hover:bg-tomato-600 disabled:cursor-wait disabled:opacity-60"
                    type="button"
                  >
                    <QrCode className="h-4 w-4" />
                    {paymentSessionLoading ? 'Preparing QR…' : 'Generate demo payment QR'}
                  </button>
                ) : (
                  <>
                    {demoPaymentUrl && (
                      <QRCodeSVG value={demoPaymentUrl} size={176} level="M" includeMargin />
                    )}
                    <p className="text-xs font-bold">Scan to pay ₹{activeDemoPaymentSession.amount.toFixed(2)}</p>
                    <p className="max-w-48 text-[10px] text-muted">
                      Demo only—no money is transferred. Link expires in 5 minutes.
                    </p>
                    {demoPaymentLinkIsLocal && (
                      <p className="max-w-56 text-[10px] text-amber-800" role="alert">
                        This address only works on this computer. Set VITE_PUBLIC_URL in frontend/.env to your LAN URL, or open the app using that URL.
                      </p>
                    )}
                    <button
                      disabled={paymentSessionLoading}
                      onClick={() => void handleCreateDemoPaymentSession()}
                      className="text-[11px] font-semibold text-tomato-600 underline disabled:opacity-50"
                      type="button"
                    >
                      {paymentSessionLoading ? 'Preparing…' : 'Generate a new QR'}
                    </button>
                  </>
                )}
                {paymentSessionError && (
                  <p className="max-w-56 text-xs text-red-700" role="alert">{paymentSessionError}</p>
                )}
              </div>
            )}
            {mode === 'live' &&
              trackedOrder.payment_status === 'PENDING' &&
              trackedOrder.status !== 'PLACED' && (
                <div className="max-w-xs rounded-2xl bg-white p-3 text-center text-sm text-ink shadow-lg">
                  <p className="font-bold">Demo QR payment unavailable</p>
                  <p className="mt-1 text-xs text-muted">
                    This order is {trackedOrder.status.toLowerCase()}. Place a new order to generate a payment QR.
                  </p>
                </div>
              )}
          </div>

          {/* Stepper */}
          <div className="rounded-2xl border border-neutral-200/80 bg-white p-5 shadow-card">
            <div className="relative flex items-center justify-between">
              <div className="absolute inset-x-4 top-4 h-1 rounded-full bg-neutral-100" />
              <motion.div
                className="absolute left-4 top-4 h-1 rounded-full bg-tomato-500"
                initial={{ width: 0 }}
                animate={{
                  width:
                    currentIdx <= 0
                      ? '0%'
                      : `${Math.min(100, (currentIdx / (STEPS.length - 1)) * 92)}%`,
                }}
                transition={{ duration: 0.5 }}
              />
              {STEPS.map((s, idx) => {
                const done = currentIdx >= idx;
                return (
                  <div key={s.status} className="relative z-10 flex flex-col items-center gap-2">
                    <div
                      className={`flex h-9 w-9 items-center justify-center rounded-full border-2 text-xs font-bold transition ${
                        done
                          ? 'border-tomato-500 bg-tomato-500 text-white shadow-float'
                          : 'border-neutral-200 bg-white text-neutral-400'
                      }`}
                    >
                      {done ? <CheckCircle2 className="h-4 w-4" /> : idx + 1}
                    </div>
                    <span className={`text-[11px] font-semibold ${done ? 'text-ink' : 'text-neutral-400'}`}>
                      {s.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Interactive Leaflet Map */}
          <div className="overflow-hidden rounded-3xl border border-neutral-200/80 bg-white shadow-card">
            <div ref={mapContainerRef} className="h-[380px] w-full" />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 px-4 py-3 text-xs text-muted">
              <div className="flex items-center gap-4">
                <span>🍽️ Restaurant</span>
                <span>🛵 Live Rider</span>
                <span>🏠 Delivery</span>
              </div>
              {riderLoc ? (
                <span className="font-mono text-[11px] text-emerald-700">
                  GPS: {riderLoc.lat.toFixed(4)}, {riderLoc.lng.toFixed(4)}
                </span>
              ) : (
                <span>Waiting for rider assignment...</span>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: AI Support + SSE Event Stream */}
        <div className="space-y-6 lg:col-span-4">
          {/* AI Support Widget (M7) */}
          <div className="flex flex-col overflow-hidden rounded-3xl border border-neutral-200/80 bg-white shadow-card">
            <div className="flex items-center justify-between border-b border-neutral-100 bg-tomato-50/60 px-4 py-3.5">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-tomato-500 text-white">
                  <Bot className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="font-display text-sm font-bold text-ink">AI Order Support</h3>
                  <p className="text-[10px] font-semibold text-tomato-600">
                    Tool-called • Never invents status
                  </p>
                </div>
              </div>
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
            </div>

            <div className="flex flex-wrap gap-1.5 border-b border-neutral-100 px-3 py-2.5">
              {['Where is my order?', 'Why is it late?'].map((chip) => (
                <button
                  key={chip}
                  onClick={() => void handleAsk(chip)}
                  className="rounded-full border border-neutral-200 bg-neutral-50 px-3 py-1 text-[11px] font-semibold text-neutral-700 transition hover:border-tomato-400 hover:bg-tomato-50 hover:text-tomato-600"
                >
                  {chip}
                </button>
              ))}
            </div>

            <div className="max-h-72 min-h-[180px] space-y-3 overflow-y-auto p-3.5">
              {chatLog.length === 0 && (
                <div className="py-6 text-center text-xs text-muted">
                  <Sparkles className="mx-auto mb-2 h-6 w-6 text-tomato-300" />
                  Ask a question above to inspect grounded tool outputs &amp; delay classification.
                </div>
              )}
              {chatLog.map((msg, i) => (
                <div
                  key={i}
                  className={`rounded-2xl p-3 text-xs leading-relaxed ${
                    msg.role === 'user'
                      ? 'ml-6 bg-tomato-500 text-white'
                      : 'mr-2 border border-neutral-100 bg-neutral-50 text-ink'
                  }`}
                >
                  <p>{msg.text}</p>
                  {msg.meta && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-neutral-200/70 pt-2">
                      <span className="rounded-full bg-ink px-2 py-0.5 text-[10px] font-bold text-white">
                        {msg.meta.delay_reason}
                      </span>
                      <span className="flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                        <Wrench className="h-2.5 w-2.5" />
                        {msg.meta.tool_calls_used.length} tools
                      </span>
                    </div>
                  )}
                </div>
              ))}
              {supportLoading && (
                <p className="text-xs italic text-muted">Calling order snapshot &amp; delay tools...</p>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAsk();
              }}
              className="flex items-center gap-2 border-t border-neutral-100 p-3"
            >
              <input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask about this order..."
                className="flex-1 rounded-xl border border-neutral-200 px-3 py-2 text-xs focus:border-tomato-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={supportLoading}
                className="flex h-8 w-8 items-center justify-center rounded-xl bg-tomato-500 text-white transition hover:bg-tomato-600"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>

          {/* Live SSE Inspector */}
          <div className="overflow-hidden rounded-3xl border border-neutral-200/80 bg-[#141414] text-white shadow-card">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <span className="flex items-center gap-2 text-xs font-bold">
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                SSE Event Feed
              </span>
              <span className="text-[10px] text-white/50">{trackingEvents.length} events</span>
            </div>
            <div className="max-h-64 space-y-2 overflow-y-auto p-3 font-mono text-[10px]">
              {trackingEvents.map((ev) => (
                <div key={ev.id} className="rounded-lg bg-white/5 p-2">
                  <div className="flex items-center justify-between text-tomato-400">
                    <span className="font-bold">event: {ev.event}</span>
                    <span className="text-white/40">{ev.timestamp}</span>
                  </div>
                  <p className="mt-0.5 break-all text-white/80">{JSON.stringify(ev.payload)}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
