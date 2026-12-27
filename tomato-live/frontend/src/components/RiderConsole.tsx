import { useEffect, useRef, useState } from 'react';
import {
  Bike,
  CheckCircle2,
  Clock,
  Navigation,
  PackageCheck,
  RefreshCw,
} from 'lucide-react';
import { useTomatoStore } from '../store/useTomatoStore';
import { CITY_CENTER } from '../data/catalog';

export function RiderConsole() {
  const {
    actors,
    activeRiderId,
    setActiveRiderId,
    offersByRider,
    riderLocations,
    riderActiveCounts,
    orders,
    sendRiderPing,
    refreshRiderOffers,
    acceptRiderOffer,
    transitionOrder,
    mode,
    notify,
  } = useTomatoStore();

  const [autoPing, setAutoPing] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());
  const riderLocationsRef = useRef(riderLocations);

  useEffect(() => {
    riderLocationsRef.current = riderLocations;
  }, [riderLocations]);

  // Tick every second for 30s offer countdown bars
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // Poll live offers every 3s in live mode
  useEffect(() => {
    if (mode !== 'live' || !activeRiderId) return;
    void refreshRiderOffers(activeRiderId);
    const t = window.setInterval(() => void refreshRiderOffers(activeRiderId), 3000);
    return () => window.clearInterval(t);
  }, [mode, activeRiderId, refreshRiderOffers]);

  // Auto GPS ping every 5s when enabled
  useEffect(() => {
    if (!autoPing || !activeRiderId) return;
    if (mode === 'live') {
      if (!navigator.geolocation) {
        notify('error', 'Location unavailable', 'This browser does not support geolocation.');
        setAutoPing(false);
        return;
      }
      const watchId = navigator.geolocation.watchPosition(
        ({ coords }) => {
          void sendRiderPing(activeRiderId, { lat: coords.latitude, lng: coords.longitude });
        },
        (error) => {
          notify('error', 'Location permission required', error.message);
          setAutoPing(false);
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 },
      );
      return () => navigator.geolocation.clearWatch(watchId);
    }

    const t = window.setInterval(() => {
      const curr = riderLocationsRef.current[activeRiderId] ?? CITY_CENTER;
      void sendRiderPing(activeRiderId, {
        lat: Number((curr.lat + (Math.random() - 0.5) * 0.0012).toFixed(5)),
        lng: Number((curr.lng + (Math.random() - 0.5) * 0.0012).toFixed(5)),
      });
    }, 5000);
    return () => window.clearInterval(t);
  }, [mode, autoPing, activeRiderId, sendRiderPing, notify]);

  const activeRider = actors.riders.find((r) => r.id === activeRiderId) ?? actors.riders[0];
  const offers = activeRider ? offersByRider[activeRider.id] ?? [] : [];
  const activeCount = activeRider ? riderActiveCounts[activeRider.id] ?? 0 : 0;
  const capacity = activeRider?.capacity ?? 2;
  const assignedOrders = orders.filter(
    (o) => o.rider_id === activeRider?.id && (o.status === 'READY' || o.status === 'PICKED_UP'),
  );
  const currLoc = activeRider ? riderLocations[activeRider.id] : undefined;

  const sendCurrentLocation = () => {
    if (!activeRider) return;
    if (mode === 'demo') {
      void sendRiderPing(activeRider.id, {
        lat: Number(((currLoc?.lat ?? CITY_CENTER.lat) + 0.001).toFixed(5)),
        lng: Number(((currLoc?.lng ?? CITY_CENTER.lng) + 0.001).toFixed(5)),
      });
      return;
    }
    if (!navigator.geolocation) {
      notify('error', 'Location unavailable', 'This browser does not support geolocation.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        void sendRiderPing(activeRider.id, { lat: coords.latitude, lng: coords.longitude });
      },
      (error) => notify('error', 'Location permission required', error.message),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  return (
    <div className="mx-auto max-w-6xl px-4 pb-20 pt-24 sm:px-6 lg:px-8">
      <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-tomato-500">
            <Bike className="h-4 w-4" /> Rider Dispatch Console
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-ink">
            Offers, Capacity &amp; 5s GPS Pings
          </h1>
          <p className="mt-1 text-sm text-muted">
            Accepts run atomically with row locks; riders silent &gt; 60s go offline automatically.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={activeRiderId}
            onChange={(e) => setActiveRiderId(e.target.value)}
            className="rounded-xl border border-neutral-200 bg-white px-3.5 py-2 text-sm font-semibold text-ink shadow-sm"
          >
            {actors.riders.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name ?? r.id.slice(0, 12)}
              </option>
            ))}
          </select>
          <button
            onClick={() => activeRider && void refreshRiderOffers(activeRider.id)}
            className="rounded-xl border border-neutral-200 bg-white p-2.5 text-neutral-600 shadow-sm hover:border-tomato-400 hover:text-tomato-600"
            title="Refresh offers"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Status Row */}
      <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-2xl border border-neutral-200/80 bg-white p-5 shadow-card">
          <p className="text-xs font-bold uppercase tracking-wider text-muted">Capacity Meter</p>
          <p className="mt-1 font-display text-3xl font-extrabold text-ink">
            {activeCount} <span className="text-lg text-muted">/ {capacity}</span>
          </p>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-neutral-100">
            <div
              className="h-full rounded-full bg-tomato-500 transition-all"
              style={{ width: `${Math.min(100, (activeCount / capacity) * 100)}%` }}
            />
          </div>
        </div>

        <div className="rounded-2xl border border-neutral-200/80 bg-white p-5 shadow-card">
          <p className="text-xs font-bold uppercase tracking-wider text-muted">Latest GPS</p>
          <p className="mt-1 font-mono text-sm font-bold text-ink">
            {currLoc ? `${currLoc.lat.toFixed(4)}, ${currLoc.lng.toFixed(4)}` : 'Offline — send ping'}
          </p>
          <p className="mt-1 text-xs text-emerald-700">
            {currLoc ? `Online • ${currLoc.speed_kmh} km/h` : 'Waiting for first ping'}
          </p>
        </div>

        <div className="flex flex-col justify-between rounded-2xl border border-neutral-200/80 bg-white p-5 shadow-card">
          <p className="text-xs font-bold uppercase tracking-wider text-muted">Location Heartbeat</p>
          <div className="mt-2 flex gap-2">
            <button
              onClick={sendCurrentLocation}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-ink px-3 py-2 text-xs font-bold text-white hover:bg-neutral-800"
            >
              <Navigation className="h-3.5 w-3.5" /> Send Ping
            </button>
            <button
              onClick={() => setAutoPing((v) => !v)}
              className={`rounded-xl px-3 py-2 text-xs font-bold transition ${
                autoPing
                  ? 'bg-emerald-600 text-white'
                  : 'border border-neutral-200 bg-neutral-50 text-neutral-700'
              }`}
            >
              {autoPing ? 'Auto: ON' : 'Auto 5s'}
            </button>
          </div>
        </div>
      </div>

      {/* Pending Offers + Active Deliveries */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-3xl border border-neutral-200/80 bg-white p-5 shadow-card">
          <h2 className="mb-4 font-display text-lg font-bold text-ink">
            Incoming Dispatch Offers ({offers.length})
          </h2>
          {offers.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted">
              No pending offers right now. Mark an order <strong>READY</strong> in Restaurant tab to trigger dispatch.
            </p>
          ) : (
            <div className="space-y-3">
              {offers.map((offer) => {
                const secsLeft = offer.expires_at
                  ? Math.max(0, Math.round((Date.parse(offer.expires_at) - nowMs) / 1000))
                  : 0;
                const totalDurationMs =
                  offer.offered_at && offer.expires_at
                    ? Date.parse(offer.expires_at) - Date.parse(offer.offered_at)
                    : 1;
                const remainingPercent = offer.expires_at
                  ? Math.max(
                      0,
                      Math.min(100, ((Date.parse(offer.expires_at) - nowMs) / totalDurationMs) * 100),
                    )
                  : 0;
                return (
                  <div
                    key={offer.offer_id}
                    className="rounded-2xl border border-tomato-200 bg-tomato-50/40 p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="font-mono text-xs font-bold text-ink">
                          Order #{offer.order_id.slice(0, 12)}
                        </p>
                        <p className="text-[11px] text-muted">
                          Offer #{offer.offer_id.slice(0, 10)} •{' '}
                          {offer.distance_km !== null && offer.distance_km !== undefined
                            ? `${offer.distance_km} km away`
                            : 'Nearest match'}
                          {offer.is_batched && ' • Batched route'}
                        </p>
                      </div>
                      <span className="flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs font-bold text-tomato-600 shadow-sm">
                        <Clock className="h-3.5 w-3.5" /> {secsLeft}s
                      </span>
                    </div>

                    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white">
                      <div
                        className="h-full rounded-full bg-tomato-500 transition-all duration-700"
                        style={{ width: `${remainingPercent}%` }}
                      />
                    </div>

                    <button
                      onClick={() => activeRider && void acceptRiderOffer(activeRider.id, offer.offer_id)}
                      className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl bg-tomato-500 py-2.5 text-xs font-bold text-white shadow-float hover:bg-tomato-600"
                    >
                      <CheckCircle2 className="h-4 w-4" /> Accept Offer Atomically
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-3xl border border-neutral-200/80 bg-white p-5 shadow-card">
          <h2 className="mb-4 font-display text-lg font-bold text-ink">
            Active Deliveries ({assignedOrders.length})
          </h2>
          {assignedOrders.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted">
              No active deliveries assigned to this rider.
            </p>
          ) : (
            <div className="space-y-3">
              {assignedOrders.map((o) => (
                <div
                  key={o.id}
                  className="rounded-2xl border border-neutral-200 bg-neutral-50 p-4"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-ink">#{o.id.slice(0, 12)}</span>
                    <span className="rounded-full bg-ink px-2.5 py-0.5 text-[10px] font-bold text-white">
                      {o.status}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    Total ₹{o.total} • ETA {Math.ceil(o.eta_seconds / 60)} min
                  </p>
                  <div className="mt-3 flex gap-2">
                    {o.status === 'READY' && (
                      <button
                        onClick={() => void transitionOrder(o.id, 'PICKED_UP', 'rider')}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-ink py-2 text-xs font-bold text-white hover:bg-neutral-800"
                      >
                        <PackageCheck className="h-3.5 w-3.5" /> Mark Picked Up
                      </button>
                    )}
                    {o.status === 'PICKED_UP' && (
                      <button
                        onClick={() => void transitionOrder(o.id, 'DELIVERED', 'rider')}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Mark Delivered
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
