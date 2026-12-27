import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveTab,
  ActorBundle,
  CartItem,
  DemoPaymentSession,
  DelaySummary,
  LatLng,
  MenuItem,
  OfferItem,
  OrderDto,
  OrderStatus,
  RestaurantCatalogItem,
  SupportResponse,
  ToastMessage,
  TrackingEvent,
} from '../types';
import { CITY_CENTER, RESTAURANTS } from '../data/catalog';
import { ApiError, tomatoApi } from '../lib/api';

interface TomatoContextValue {
  mode: 'live' | 'demo';
  setMode: (mode: 'live' | 'demo') => void;
  backendOnline: boolean;
  checkBackendHealth: () => Promise<boolean>;

  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;

  actors: ActorBundle;
  restaurants: RestaurantCatalogItem[];
  activeCustomerId: string;
  activeRestaurantId: string;
  activeRiderId: string;
  setActiveCustomerId: (id: string) => void;
  setActiveRestaurantId: (id: string) => void;
  setActiveRiderId: (id: string) => void;
  provisionEvalActors: (count?: { riders: number; restaurants: number; customers: number; capacity: number }) => Promise<void>;

  cart: CartItem[];
  cartOpen: boolean;
  setCartOpen: (open: boolean) => void;
  addToCart: (restaurant: RestaurantCatalogItem, item: MenuItem) => void;
  updateCartQty: (itemId: string, delta: number) => void;
  clearCart: () => void;
  cartTotal: number;
  cartCount: number;
  cartRestaurant: RestaurantCatalogItem | null;

  orders: OrderDto[];
  trackedOrderId: string | null;
  setTrackedOrderId: (id: string | null) => void;
  trackedOrder: OrderDto | null;
  trackingEvents: TrackingEvent[];

  offersByRider: Record<string, OfferItem[]>;
  riderLocations: Record<string, LatLng & { updated_at: string; online: boolean; speed_kmh: number }>;
  riderActiveCounts: Record<string, number>;

  placeOrder: (deliveryLocation: LatLng, idempotencyKey: string) => Promise<OrderDto | null>;
  createDemoPaymentSession: (orderId: string) => Promise<DemoPaymentSession>;
  simulatePayment: (orderId: string, type?: 'payment.succeeded' | 'payment.failed') => Promise<void>;
  transitionOrder: (orderId: string, toStatus: OrderStatus, actorRole: 'restaurant' | 'rider' | 'customer' | 'admin') => Promise<void>;
  sendRiderPing: (riderId: string, loc: LatLng, speedKmh?: number) => Promise<void>;
  refreshRiderOffers: (riderId: string) => Promise<void>;
  acceptRiderOffer: (riderId: string, offerId: string) => Promise<void>;
  askSupport: (orderId: string, question: string) => Promise<SupportResponse>;
  getDelaySummary: () => DelaySummary;

  toasts: ToastMessage[];
  dismissToast: (id: string) => void;
  notify: (type: ToastMessage['type'], title: string, message?: string) => void;
}

const DEMO_ACTORS: ActorBundle = {
  customers: [
    { id: 'demo-cust-1', token: 'demo-customer-jwt', name: 'Aarav (Customer)' },
    { id: 'demo-cust-2', token: 'demo-customer-2-jwt', name: 'Meera (Customer)' },
  ],
  restaurants: RESTAURANTS.map((r) => ({ id: r.id, token: `demo-rest-${r.id}`, name: r.name })),
  riders: [
    { id: 'demo-rider-1', token: 'demo-rider-1', capacity: 2, name: 'Vikram S. (EV Bike)' },
    { id: 'demo-rider-2', token: 'demo-rider-2', capacity: 2, name: 'Priya K. (Scooter)' },
    { id: 'demo-rider-3', token: 'demo-rider-3', capacity: 2, name: 'Rohan M. (Bike)' },
  ],
};

function isUuid(value: string): boolean {
  return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
}

function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function computeDemoEta(order: OrderDto, riderLoc?: LatLng): number {
  if (order.status === 'DELIVERED' || order.status === 'CANCELLED') return 0;
  const rest =
    RESTAURANTS.find((r) => r.id === order.restaurant_id)?.location ?? CITY_CENTER;
  const cust = { lat: order.delivery_lat, lng: order.delivery_lng };
  if (order.status === 'PLACED' || order.status === 'ACCEPTED') {
    return Math.round(540 + haversineKm(rest, cust) * 1.35 * 165);
  }
  if (order.status === 'READY') {
    const rKm = riderLoc ? haversineKm(riderLoc, rest) : 1.1;
    return Math.round(120 + (rKm + haversineKm(rest, cust)) * 1.35 * 165);
  }
  const origin = riderLoc ?? rest;
  return Math.round(60 + haversineKm(origin, cust) * 1.35 * 165);
}

const TomatoContext = createContext<TomatoContextValue | null>(null);

export function TomatoProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<'live' | 'demo'>('demo');
  const [backendOnline, setBackendOnline] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>('discover');
  const [searchQuery, setSearchQuery] = useState('');

  const [actors, setActors] = useState<ActorBundle>(DEMO_ACTORS);
  const [activeCustomerId, setActiveCustomerId] = useState(DEMO_ACTORS.customers[0].id);
  const [activeRestaurantId, setActiveRestaurantId] = useState(DEMO_ACTORS.restaurants[0].id);
  const [activeRiderId, setActiveRiderId] = useState(DEMO_ACTORS.riders[0].id);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [cartOpen, setCartOpen] = useState(false);

  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [trackedOrderId, setTrackedOrderId] = useState<string | null>(null);
  const [trackingEvents, setTrackingEvents] = useState<TrackingEvent[]>([]);

  const [offersByRider, setOffersByRider] = useState<Record<string, OfferItem[]>>({});
  const [riderLocations, setRiderLocations] = useState<
    Record<string, LatLng & { updated_at: string; online: boolean; speed_kmh: number }>
  >({
    'demo-rider-1': { lat: 12.9718, lng: 77.596, updated_at: new Date().toISOString(), online: true, speed_kmh: 26 },
    'demo-rider-2': { lat: 12.9752, lng: 77.591, updated_at: new Date().toISOString(), online: true, speed_kmh: 22 },
    'demo-rider-3': { lat: 12.9682, lng: 77.6012, updated_at: new Date().toISOString(), online: true, speed_kmh: 24 },
  });
  const [riderActiveCounts, setRiderActiveCounts] = useState<Record<string, number>>({});
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const idempMapRef = useRef<Map<string, OrderDto>>(new Map());
  const eventSourceRef = useRef<EventSource | null>(null);
  const demoOfferTimersRef = useRef<Map<string, number>>(new Map());
  const demoOfferStartTimersRef = useRef<Set<number>>(new Set());

  const setMode = useCallback(
    (nextMode: 'live' | 'demo') => {
      for (const timer of demoOfferTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      demoOfferTimersRef.current.clear();
      for (const timer of demoOfferStartTimersRef.current) {
        window.clearTimeout(timer);
      }
      demoOfferStartTimersRef.current.clear();
      idempMapRef.current.clear();

      if (nextMode === 'live') {
        setCart((currentCart) =>
          currentCart.map((item) => {
            const catalogItem = RESTAURANTS.find(
              (restaurant) =>
                restaurant.id === item.restaurantId ||
                restaurant.name === item.restaurantName,
            );
            const actor = actors.restaurants.find(
              (candidate) =>
                candidate.name === catalogItem?.name && isUuid(candidate.id),
            );
            return actor ? { ...item, restaurantId: actor.id } : item;
          }),
        );
        const backendActors = [
          ...actors.customers,
          ...actors.restaurants,
          ...actors.riders,
        ];
        const hasBackendActors =
          actors.customers.length > 0 &&
          actors.restaurants.length > 0 &&
          actors.riders.length > 0 &&
          backendActors.every((actor) => isUuid(actor.id));
        if (!hasBackendActors) {
          setActors({ customers: [], restaurants: [], riders: [] });
          setActiveCustomerId('');
          setActiveRestaurantId('');
          setActiveRiderId('');
        }
      } else {
        setCart((currentCart) =>
          currentCart.map((item) => {
            const restaurant = RESTAURANTS.find(
              (candidate) =>
                candidate.name === item.restaurantName ||
                candidate.id === item.restaurantId,
            );
            return restaurant ? { ...item, restaurantId: restaurant.id } : item;
          }),
        );
        setActors(DEMO_ACTORS);
        setActiveCustomerId(DEMO_ACTORS.customers[0].id);
        setActiveRestaurantId(DEMO_ACTORS.restaurants[0].id);
        setActiveRiderId(DEMO_ACTORS.riders[0].id);
      }
      setOrders([]);
      setTrackedOrderId(null);
      setOffersByRider({});
      setRiderActiveCounts({});
      setModeState(nextMode);
    },
    [actors.restaurants],
  );

  const restaurants = useMemo(() => {
    if (mode === 'demo') return RESTAURANTS;
    return actors.restaurants.flatMap((actor) => {
      if (!isUuid(actor.id)) return [];
      const catalogItem = RESTAURANTS.find(
        (restaurant) => restaurant.name.toLowerCase() === actor.name?.toLowerCase(),
      );
      if (catalogItem) {
        return [{ ...catalogItem, id: actor.id, location: actor.location ?? catalogItem.location }];
      }
      if (!actor.name || !actor.location) return [];
      return [{
        id: actor.id,
        name: actor.name,
        cuisines: [],
        rating: 0,
        reviewsCount: 0,
        deliveryMinutes: 0,
        priceForTwo: 0,
        distanceKm: 0,
        surgeMultiplier: 1,
        location: actor.location,
        image: RESTAURANTS[0].image,
        menu: [],
      }];
    });
  }, [mode, actors.restaurants]);

  const notify = useCallback((type: ToastMessage['type'], title: string, message?: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev.slice(-4), { id, type, title, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushTrackingEvent = useCallback((event: string, payload: Record<string, unknown>) => {
    setTrackingEvents((prev) => [
      {
        id: crypto.randomUUID(),
        event,
        timestamp: new Date().toLocaleTimeString(),
        payload,
      },
      ...prev.slice(0, 39),
    ]);
  }, []);

  const checkBackendHealth = useCallback(async () => {
    try {
      await tomatoApi.ready();
      setBackendOnline(true);
      return true;
    } catch {
      setBackendOnline(false);
      return false;
    }
  }, []);

  const createDemoOffer = useCallback(
    (orderId: string, alreadyTried: string[] = []) => {
      const offerNext = (tried: string[]) => {
        const rider = actors.riders.find(
          (candidate) =>
            !tried.includes(candidate.id) &&
            (riderActiveCounts[candidate.id] ?? 0) < candidate.capacity,
        );
        if (!rider) {
          notify('error', 'No rider available', 'The order remains READY; no eligible demo riders remain.');
          return;
        }

        const offer: OfferItem = {
          offer_id: `off-${crypto.randomUUID().slice(0, 8)}`,
          order_id: orderId,
          offered_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 30_000).toISOString(),
          distance_km: 1.2,
          is_batched: (riderActiveCounts[rider.id] ?? 0) > 0,
        };
        setOffersByRider((previous) => ({
          ...previous,
          [rider.id]: [offer, ...(previous[rider.id] ?? [])],
        }));
        notify('info', 'Dispatch Offer Created', `30s offer sent to ${rider.name ?? rider.id}`);

        const timer = window.setTimeout(() => {
          demoOfferTimersRef.current.delete(offer.offer_id);
          setOffersByRider((previous) => ({
            ...previous,
            [rider.id]: (previous[rider.id] ?? []).filter(
              (pending) => pending.offer_id !== offer.offer_id,
            ),
          }));
          offerNext([...tried, rider.id]);
        }, 30_000);
        demoOfferTimersRef.current.set(offer.offer_id, timer);
      };

      offerNext(alreadyTried);
    },
    [actors.riders, notify, riderActiveCounts],
  );

  // Probe backend availability without switching modes or using demo actors against the API.
  useEffect(() => {
    void checkBackendHealth().then((online) => {
      if (online) {
        notify('info', 'Backend is ready', 'Choose Live API Mode, then provision test actors before ordering.');
      }
    });
  }, [checkBackendHealth, notify]);

  useEffect(
    () => () => {
      for (const timer of demoOfferTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      demoOfferTimersRef.current.clear();
      for (const timer of demoOfferStartTimersRef.current) {
        window.clearTimeout(timer);
      }
      demoOfferStartTimersRef.current.clear();
    },
    [],
  );

  // Seed one lively active order in Demo mode so Track Live is immediately exciting!
  useEffect(() => {
    if (mode !== 'demo' || orders.length > 0) return;
    const now = new Date().toISOString();
    const rest = RESTAURANTS[0];
    const seedOrder: OrderDto = {
      id: 'ord-demo-live-01',
      status: 'PICKED_UP',
      total: 648,
      payment_status: 'SUCCEEDED',
      customer_id: DEMO_ACTORS.customers[0].id,
      restaurant_id: rest.id,
      rider_id: DEMO_ACTORS.riders[0].id,
      delivery_lat: 12.9845,
      delivery_lng: 77.6062,
      items: [
        { name: 'Hyderabadi Saffron Dum Biryani', qty: 1, price: 349 },
        { name: 'Subz Zafrani Handi Biryani', qty: 1, price: 299 },
      ],
      surge_multiplier: 1.0,
      batched_with_order_id: null,
      delay_reason: null,
      eta_seconds: 420,
      eta_at: new Date(Date.now() + 420_000).toISOString(),
      rider_location: {
        lat: 12.9762,
        lng: 77.6004,
        updated_at: now,
        online: true,
      },
      placed_at: new Date(Date.now() - 12 * 60_000).toISOString(),
      accepted_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      ready_at: new Date(Date.now() - 6 * 60_000).toISOString(),
      assigned_at: new Date(Date.now() - 5 * 60_000).toISOString(),
      picked_up_at: new Date(Date.now() - 3 * 60_000).toISOString(),
      delivered_at: null,
      cancelled_at: null,
      updated_at: now,
    };
    setOrders([seedOrder]);
    setTrackedOrderId(seedOrder.id);
    setRiderActiveCounts({ 'demo-rider-1': 1 });
    pushTrackingEvent('snapshot', {
      type: 'snapshot',
      order_id: seedOrder.id,
      status: seedOrder.status,
      rider_id: seedOrder.rider_id,
      eta_seconds: seedOrder.eta_seconds,
    });
  }, [mode, orders.length, pushTrackingEvent]);

  // Demo mode live rider GPS animation every 3s for active orders
  useEffect(() => {
    if (mode !== 'demo') return;
    const timer = window.setInterval(() => {
      setOrders((prevOrders) => {
        const active = prevOrders.find((o) => o.id === trackedOrderId && (o.status === 'PICKED_UP' || o.status === 'READY') && o.rider_id);
        if (!active || !active.rider_id) return prevOrders;
        const riderId = active.rider_id;
        const target =
          active.status === 'PICKED_UP'
            ? { lat: active.delivery_lat, lng: active.delivery_lng }
            : RESTAURANTS.find((r) => r.id === active.restaurant_id)?.location ?? CITY_CENTER;

        const curr = active.rider_location ?? CITY_CENTER;
        const dLat = target.lat - curr.lat;
        const dLng = target.lng - curr.lng;
        const dist = Math.hypot(dLat, dLng);
        if (dist < 0.0005) return prevOrders;
        const step = Math.min(dist, 0.0009);
        const nextLoc = {
          lat: Number((curr.lat + (dLat / dist) * step).toFixed(5)),
          lng: Number((curr.lng + (dLng / dist) * step).toFixed(5)),
          updated_at: new Date().toISOString(),
          online: true,
        };
        const eta = computeDemoEta(active, nextLoc);

        setRiderLocations((prev) => ({
          ...prev,
          [riderId]: { ...nextLoc, speed_kmh: 24 + Math.round(Math.random() * 6) },
        }));

        pushTrackingEvent('location', {
          type: 'location',
          order_id: active.id,
          rider_id: riderId,
          lat: nextLoc.lat,
          lng: nextLoc.lng,
          eta_seconds: eta,
        });

        return prevOrders.map((o) =>
          o.id === active.id
            ? { ...o, rider_location: nextLoc, eta_seconds: eta, eta_at: new Date(Date.now() + eta * 1000).toISOString() }
            : o,
        );
      });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [mode, trackedOrderId, pushTrackingEvent]);

  // Live mode real SSE subscription (`GET /api/orders/:id/track`)
  useEffect(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (mode !== 'live' || !trackedOrderId || !isUuid(trackedOrderId)) return;
    const customer = actors.customers.find((c) => c.id === activeCustomerId) ?? actors.customers[0];
    if (!customer) return;

    const es = tomatoApi.openTrackingStream(customer.token, trackedOrderId);
    eventSourceRef.current = es;

    const handlePayload = (eventName: string) => (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data) as Record<string, unknown>;
        pushTrackingEvent(eventName, data);
        setOrders((prev) =>
          prev.map((o) => {
            if (o.id !== trackedOrderId) return o;
            return {
              ...o,
              ...(typeof data.status === 'string' ? { status: data.status as OrderStatus } : {}),
              ...(typeof data.payment_status === 'string' ? { payment_status: data.payment_status as OrderDto['payment_status'] } : {}),
              ...(typeof data.rider_id === 'string' ? { rider_id: data.rider_id } : {}),
              ...(typeof data.eta_seconds === 'number' ? { eta_seconds: data.eta_seconds } : {}),
              ...(typeof data.eta_at === 'string' ? { eta_at: data.eta_at } : {}),
              ...(typeof data.lat === 'number' && typeof data.lng === 'number'
                ? {
                    rider_location: {
                      lat: data.lat,
                      lng: data.lng,
                      updated_at: String(data.updated_at ?? new Date().toISOString()),
                      online: true,
                    },
                  }
                : {}),
              ...(data.rider_location && typeof data.rider_location === 'object'
                ? { rider_location: data.rider_location as OrderDto['rider_location'] }
                : {}),
            };
          }),
        );
      } catch {
        // ignore malformed heartbeat/comment
      }
    };

    es.addEventListener('snapshot', handlePayload('snapshot'));
    es.addEventListener('status', handlePayload('status'));
    es.addEventListener('location', handlePayload('location'));
    es.addEventListener('payment', handlePayload('payment'));
    es.addEventListener('update', handlePayload('update'));

    return () => {
      es.close();
    };
  }, [mode, trackedOrderId, actors.customers, activeCustomerId, pushTrackingEvent]);

  const addToCart = useCallback(
    (restaurant: RestaurantCatalogItem, item: MenuItem) => {
      setCart((prev) => {
        if (prev.length > 0 && prev[0].restaurantId !== restaurant.id) {
          notify('info', 'Cart refreshed', `Switched cart to ${restaurant.name}`);
          return [{ restaurantId: restaurant.id, restaurantName: restaurant.name, item, qty: 1 }];
        }
        const existing = prev.find((c) => c.item.id === item.id);
        if (existing) {
          return prev.map((c) => (c.item.id === item.id ? { ...c, qty: c.qty + 1 } : c));
        }
        return [...prev, { restaurantId: restaurant.id, restaurantName: restaurant.name, item, qty: 1 }];
      });
      notify('success', 'Added to cart', item.name);
    },
    [notify],
  );

  const updateCartQty = useCallback((itemId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.item.id === itemId ? { ...c, qty: c.qty + delta } : c))
        .filter((c) => c.qty > 0),
    );
  }, []);

  const clearCart = useCallback(() => setCart([]), []);

  const cartTotal = useMemo(() => cart.reduce((sum, c) => sum + c.item.price * c.qty, 0), [cart]);
  const cartCount = useMemo(() => cart.reduce((sum, c) => sum + c.qty, 0), [cart]);
  const cartRestaurant = useMemo(
    () => (cart.length > 0 ? restaurants.find((r) => r.id === cart[0].restaurantId) ?? null : null),
    [cart, restaurants],
  );

  const provisionEvalActors = useCallback(
    async (count = { riders: 4, restaurants: RESTAURANTS.length, customers: 2, capacity: 2 }) => {
      if (mode === 'demo') {
        notify('info', 'Demo mode active', 'Pre-loaded demo customers, restaurants & riders are ready');
        return;
      }
      try {
        const restaurantCatalog = RESTAURANTS.slice(0, Math.min(count.restaurants, RESTAURANTS.length));
        const bundle = await tomatoApi.provisionActors({
          riders: count.riders,
          restaurants: restaurantCatalog.length,
          restaurant_names: restaurantCatalog.map((restaurant) => restaurant.name),
          customers: count.customers,
          near: CITY_CENTER,
          rider_capacity: count.capacity,
        });
        const decorated: ActorBundle = {
          riders: bundle.riders.map((r, i) => ({ ...r, name: `Rider ${i + 1} (cap ${r.capacity})` })),
          restaurants: bundle.restaurants,
          customers: bundle.customers.map((c, i) => ({ ...c, name: `Customer ${i + 1}` })),
        };
        setActors(decorated);
        setCart((currentCart) =>
          currentCart.map((item) => {
            const actor = decorated.restaurants.find((candidate) => candidate.name === item.restaurantName);
            return actor ? { ...item, restaurantId: actor.id } : item;
          }),
        );
        if (decorated.customers[0]) setActiveCustomerId(decorated.customers[0].id);
        const selectedRestaurant = decorated.restaurants.find(
          (restaurant) => restaurant.name === cart[0]?.restaurantName,
        );
        if (selectedRestaurant) setActiveRestaurantId(selectedRestaurant.id);
        else if (decorated.restaurants[0]) setActiveRestaurantId(decorated.restaurants[0].id);
        if (decorated.riders[0]) setActiveRiderId(decorated.riders[0].id);

        // Immediately seed initial GPS pings so Redis GEO has online riders!
        await Promise.all(
          decorated.riders.map((r, idx) => {
            const loc = {
              lat: CITY_CENTER.lat + (idx - 1) * 0.004,
              lng: CITY_CENTER.lng + (idx - 1) * 0.004,
              speed_kmh: 24,
            };
            setRiderLocations((prev) => ({
              ...prev,
              [r.id]: { ...loc, updated_at: new Date().toISOString(), online: true },
            }));
            return tomatoApi.sendRiderLocation(r.token, r.id, loc);
          }),
        );
        notify('success', 'Provisioned Eval Actors', `${bundle.riders.length} online riders, ${bundle.restaurants.length} restaurants, ${bundle.customers.length} customers`);
      } catch (err) {
        notify('error', 'Provision failed', err instanceof Error ? err.message : 'Enable ENABLE_EVAL_HOOKS=true on backend');
      }
    },
    [mode, cart, notify],
  );

  const placeOrder = useCallback(
    async (deliveryLocation: LatLng, idempotencyKey: string): Promise<OrderDto | null> => {
      if (cart.length === 0) return null;
      const items = cart.map((c) => ({ name: c.item.name, qty: c.qty, price: c.item.price }));
      const total = Math.round(cartTotal * 100) / 100;

      if (mode === 'live') {
        const customer = actors.customers.find((c) => c.id === activeCustomerId);
        const restaurantId = cart[0]?.restaurantId;
        const restaurant = actors.restaurants.find((r) => r.id === restaurantId);
        if (
          !customer ||
          !isUuid(customer.id) ||
          !restaurant ||
          !isUuid(restaurant.id)
        ) {
          notify('error', 'Live actors required', 'Open Ops, enable Live API Mode, and provision backend test actors before ordering.');
          setActiveTab('ops');
          return null;
        }
        try {
          const order = await tomatoApi.createOrder({
            token: customer.token,
            idempotencyKey,
            restaurantId: restaurant.id,
            items,
            total,
            deliveryLocation,
          });
          setOrders((prev) => [order, ...prev.filter((o) => o.id !== order.id)]);
          setTrackedOrderId(order.id);
          setCart([]);
          setCartOpen(false);
          notify(
            'success',
            'Order placed (PLACED)',
            `Total ₹${order.total} — waiting for payment confirmation`,
          );
          return order;
        } catch (err) {
          notify('error', 'Order failed', err instanceof ApiError ? `${err.code}: ${err.message}` : String(err));
          return null;
        }
      }

      // Demo mode idempotency check
      const existing = idempMapRef.current.get(idempotencyKey);
      if (existing) {
        notify('info', 'Idempotent Replay', `Returned existing order ${existing.id}`);
        return existing;
      }

      const restCatalog = cartRestaurant ?? RESTAURANTS[0];
      const now = new Date().toISOString();
      const newOrder: OrderDto = {
        id: `ord-${Math.random().toString(36).slice(2, 10)}`,
        status: 'PLACED',
        total,
        payment_status: 'PENDING',
        customer_id: activeCustomerId,
        restaurant_id: restCatalog.id,
        rider_id: null,
        delivery_lat: deliveryLocation.lat,
        delivery_lng: deliveryLocation.lng,
        items,
        surge_multiplier: restCatalog.surgeMultiplier,
        batched_with_order_id: null,
        delay_reason: null,
        eta_seconds: 900,
        eta_at: new Date(Date.now() + 900_000).toISOString(),
        rider_location: null,
        placed_at: now,
        accepted_at: null,
        ready_at: null,
        assigned_at: null,
        picked_up_at: null,
        delivered_at: null,
        cancelled_at: null,
        updated_at: now,
      };
      idempMapRef.current.set(idempotencyKey, newOrder);
      setOrders((prev) => [newOrder, ...prev]);
      setTrackedOrderId(newOrder.id);
      setActiveRestaurantId(restCatalog.id);
      setCart([]);
      setCartOpen(false);
      pushTrackingEvent('status', { type: 'status', order_id: newOrder.id, status: 'PLACED', payment_status: 'PENDING' });
      notify('success', 'Order placed', 'Confirm it in the Restaurant tab.');
      return newOrder;
    },
    [cart, cartTotal, mode, actors, activeCustomerId, setActiveTab, notify, pushTrackingEvent],
  );

  const simulatePayment = useCallback(
    async (orderId: string, type: 'payment.succeeded' | 'payment.failed' = 'payment.succeeded') => {
      if (mode === 'live') {
        notify('error', 'Live payment unavailable', 'A payment provider must send the signed webhook; the browser cannot sign it.');
        return;
      }

      const nextPay = type === 'payment.succeeded' ? 'SUCCEEDED' : 'FAILED';
      setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, payment_status: nextPay } : o)));
      pushTrackingEvent('payment', { type: 'payment', order_id: orderId, payment_status: nextPay, simulated: true });
      notify('success', 'Demo payment processed', `Payment status: ${nextPay}`);
    },
    [mode, notify, pushTrackingEvent],
  );

  const createDemoPaymentSession = useCallback(
    async (orderId: string) => {
      if (mode !== 'live') {
        throw new Error('QR demo payment sessions are only available for Live API test orders.');
      }
      const customer = actors.customers.find((actor) => actor.id === activeCustomerId);
      if (!customer) {
        throw new Error('No live test customer is selected. Provision eval actors first.');
      }
      return tomatoApi.createDemoPaymentSession(customer.token, orderId);
    },
    [mode, actors.customers, activeCustomerId],
  );

  const transitionOrder = useCallback(
    async (orderId: string, toStatus: OrderStatus, actorRole: 'restaurant' | 'rider' | 'customer' | 'admin') => {
      if (mode === 'live') {
        const actor =
          actorRole === 'restaurant'
            ? actors.restaurants.find((r) => r.id === activeRestaurantId) ?? actors.restaurants[0]
            : actorRole === 'rider'
              ? actors.riders.find((r) => r.id === activeRiderId) ?? actors.riders[0]
              : actors.customers.find((c) => c.id === activeCustomerId) ?? actors.customers[0];
        if (!isUuid(orderId) || !actor || !isUuid(actor.id)) {
          notify('error', 'Live actor required', 'Provision backend actors in Ops before changing order status.');
          return;
        }
        try {
          const updated = await tomatoApi.updateOrderStatus(actor.token, orderId, toStatus);
          setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
          notify('success', `Order → ${updated.status}`, toStatus === 'READY' ? 'Queued async BullMQ dispatch' : undefined);
          if (toStatus === 'READY') {
            window.setTimeout(() => void refreshRiderOffers(activeRiderId), 800);
          }
        } catch (err) {
          notify('error', 'Transition rejected', err instanceof ApiError ? `${err.code}: ${err.message}` : String(err));
        }
        return;
      }

      const target = orders.find((o) => o.id === orderId);
      if (!target) return;
      if (toStatus === 'ACCEPTED' && target.payment_status !== 'SUCCEEDED') {
        notify('error', '409 PAYMENT_REQUIRED', 'Order cannot be accepted before payment webhook succeeds');
        return;
      }

      const now = new Date().toISOString();
      setOrders((prev) =>
        prev.map((o) => {
          if (o.id !== orderId) return o;
          return {
            ...o,
            status: toStatus,
            ...(toStatus === 'ACCEPTED' ? { accepted_at: now } : {}),
            ...(toStatus === 'READY' ? { ready_at: now } : {}),
            ...(toStatus === 'PICKED_UP' ? { picked_up_at: now } : {}),
            ...(toStatus === 'DELIVERED' ? { delivered_at: now, eta_seconds: 0 } : {}),
            ...(toStatus === 'CANCELLED' ? { cancelled_at: now, eta_seconds: 0 } : {}),
            updated_at: now,
          };
        }),
      );

      if ((toStatus === 'DELIVERED' || toStatus === 'CANCELLED') && target.rider_id) {
        setRiderActiveCounts((prev) => ({
          ...prev,
          [target.rider_id!]: Math.max(0, (prev[target.rider_id!] ?? 1) - 1),
        }));
      }

      // Demo async dispatch: when READY, create 30s offer for nearest rider
      if (toStatus === 'READY') {
        const timer = window.setTimeout(() => {
          demoOfferStartTimersRef.current.delete(timer);
          createDemoOffer(orderId);
        }, 500);
        demoOfferStartTimersRef.current.add(timer);
      }

      pushTrackingEvent('status', { type: 'status', order_id: orderId, status: toStatus });
      notify('success', `Order → ${toStatus}`);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, actors, activeRestaurantId, activeRiderId, activeCustomerId, orders, notify, pushTrackingEvent, riderActiveCounts, createDemoOffer],
  );

  const sendRiderPing = useCallback(
    async (riderId: string, loc: LatLng, speedKmh = 25) => {
      if (mode === 'live') {
        const rider = actors.riders.find((r) => r.id === riderId);
        if (!rider || !isUuid(rider.id)) {
          notify('error', 'Live rider required', 'Provision backend rider actors in Ops before sending GPS pings.');
          return;
        }
        try {
          await tomatoApi.sendRiderLocation(rider.token, riderId, { ...loc, speed_kmh: speedKmh });
        } catch (err) {
          notify('error', 'Ping failed', err instanceof Error ? err.message : String(err));
          return;
        }
      }
      const now = new Date().toISOString();
      setRiderLocations((prev) => ({
        ...prev,
        [riderId]: { ...loc, speed_kmh: speedKmh, updated_at: now, online: true },
      }));
      if (mode === 'demo') {
        setOrders((prev) =>
          prev.map((o) => {
            if (o.rider_id !== riderId || o.status === 'DELIVERED' || o.status === 'CANCELLED') return o;
            const eta = computeDemoEta(o, loc);
            return { ...o, rider_location: { ...loc, updated_at: now, online: true }, eta_seconds: eta };
          }),
        );
      }
    },
    [mode, actors.riders, notify],
  );

  const refreshRiderOffers = useCallback(
    async (riderId: string) => {
      if (mode === 'demo') return;
      const rider = actors.riders.find((r) => r.id === riderId);
      if (!rider || !isUuid(rider.id)) return;
      try {
        const res = await tomatoApi.getRiderOffers(rider.token, riderId);
        setOffersByRider((prev) => ({ ...prev, [riderId]: res.offers }));
      } catch {
        // silent poll failure
      }
    },
    [mode, actors.riders],
  );

  const acceptRiderOffer = useCallback(
    async (riderId: string, offerId: string) => {
      if (mode === 'live') {
        const rider = actors.riders.find((r) => r.id === riderId);
        if (!rider || !isUuid(rider.id) || !isUuid(offerId)) {
          notify('error', 'Live rider required', 'Provision backend rider actors in Ops before accepting offers.');
          return;
        }
        try {
          const res = await tomatoApi.acceptOffer(rider.token, riderId, offerId);
          setOrders((prev) => prev.map((o) => (o.id === res.order_id ? { ...o, ...res.order } : o)));
          setOffersByRider((prev) => ({
            ...prev,
            [riderId]: (prev[riderId] ?? []).filter((f) => f.offer_id !== offerId),
          }));
          setRiderActiveCounts((prev) => ({ ...prev, [riderId]: (prev[riderId] ?? 0) + 1 }));
          notify('success', 'Offer accepted!', res.is_batched ? 'Batched onto active route' : 'Assigned atomically');
        } catch (err) {
          notify('error', 'Accept rejected', err instanceof ApiError ? `${err.code}: ${err.message}` : String(err));
        }
        return;
      }

      const offer = (offersByRider[riderId] ?? []).find((f) => f.offer_id === offerId);
      if (!offer) return;
      if (offer.expires_at && Date.parse(offer.expires_at) <= Date.now()) {
        const timer = demoOfferTimersRef.current.get(offerId);
        if (timer !== undefined) window.clearTimeout(timer);
        demoOfferTimersRef.current.delete(offerId);
        setOffersByRider((prev) => ({
          ...prev,
          [riderId]: (prev[riderId] ?? []).filter((f) => f.offer_id !== offerId),
        }));
        notify('error', '409 OFFER_EXPIRED', '30s timeout passed — offering to the next rider');
        createDemoOffer(offer.order_id, [riderId]);
        return;
      }
      const cap = actors.riders.find((r) => r.id === riderId)?.capacity ?? 2;
      if ((riderActiveCounts[riderId] ?? 0) >= cap) {
        notify('error', '409 RIDER_AT_CAPACITY', `Rider is already carrying ${cap}/${cap} orders`);
        return;
      }

      const timer = demoOfferTimersRef.current.get(offerId);
      if (timer !== undefined) window.clearTimeout(timer);
      demoOfferTimersRef.current.delete(offerId);
      const rLoc = riderLocations[riderId] ?? { ...CITY_CENTER, updated_at: new Date().toISOString(), online: true };
      setOffersByRider((prev) => ({
        ...prev,
        [riderId]: (prev[riderId] ?? []).filter((f) => f.offer_id !== offerId),
      }));
      setRiderActiveCounts((prev) => ({ ...prev, [riderId]: (prev[riderId] ?? 0) + 1 }));
      setOrders((prev) =>
        prev.map((o) =>
          o.id === offer.order_id
            ? {
                ...o,
                rider_id: riderId,
                assigned_at: new Date().toISOString(),
                rider_location: { lat: rLoc.lat, lng: rLoc.lng, updated_at: rLoc.updated_at, online: true },
              }
            : o,
        ),
      );
      pushTrackingEvent('status', { type: 'status', event: 'order.assigned', order_id: offer.order_id, rider_id: riderId });
      notify('success', 'Offer accepted!', `Order ${offer.order_id} assigned to you`);
    },
    [mode, actors.riders, offersByRider, riderActiveCounts, riderLocations, notify, pushTrackingEvent, createDemoOffer],
  );

  const askSupport = useCallback(
    async (orderId: string, question: string): Promise<SupportResponse> => {
      if (mode === 'live') {
        const customer = actors.customers.find((c) => c.id === activeCustomerId) ?? actors.customers[0];
        if (!customer || !isUuid(customer.id)) {
          throw new Error('Provision a backend customer actor in Ops before contacting live support.');
        }
        return tomatoApi.askSupport(customer.token, orderId, question);
      }

      const order = orders.find((o) => o.id === orderId);
      if (!order) throw new Error('Order not found');
      const mins = Math.ceil(order.eta_seconds / 60);
      const reason =
        order.payment_status !== 'SUCCEEDED' && order.status === 'PLACED'
          ? 'PAYMENT_PENDING'
          : order.status === 'READY' && !order.rider_id
            ? 'NO_RIDER_AVAILABLE'
            : order.delay_reason ?? 'ON_TIME';

      const summary =
        reason === 'PAYMENT_PENDING'
          ? `Payment is still ${order.payment_status}. Complete the signed payment webhook so the restaurant can accept.`
          : reason === 'NO_RIDER_AVAILABLE'
            ? 'Order is READY and queued for the nearest free online rider.'
            : `Order is progressing normally in ${order.status}.`;

      return {
        order_id: order.id,
        status: order.status,
        answer: `Your order ${order.id} is currently ${order.status} (payment: ${order.payment_status}).${order.status === 'DELIVERED' || order.status === 'CANCELLED' ? '' : ` Estimated arrival is about ${mins} min.`}${order.rider_id ? ' Your rider is online with live GPS streaming.' : ''} Delay check: ${reason} — ${summary}`,
        delay_reason: reason,
        delay_details: {
          reason,
          is_delayed: reason !== 'ON_TIME',
          summary,
          metrics: { eta_seconds: order.eta_seconds },
        },
        grounded: true,
        source: 'fallback',
        tool_calls_used: ['get_order_snapshot', 'get_live_tracking', 'classify_delay'],
      };
    },
    [mode, actors.customers, activeCustomerId, orders],
  );

  const getDelaySummary = useCallback((): DelaySummary => {
    const countsMap = new Map<string, number>();
    const delayedOrders: DelaySummary['orders'] = [];
    for (const o of orders) {
      if (o.status === 'DELIVERED' || o.status === 'CANCELLED') continue;
      const reason =
        o.delay_reason ??
        (o.payment_status !== 'SUCCEEDED' && o.status === 'PLACED'
          ? 'PAYMENT_PENDING'
          : o.status === 'READY' && !o.rider_id
            ? 'NO_RIDER_AVAILABLE'
            : 'ON_TIME');
      countsMap.set(reason, (countsMap.get(reason) ?? 0) + 1);
      delayedOrders.push({ id: o.id, status: o.status, delay_reason: reason, updated_at: o.updated_at });
    }
    return {
      counts: Array.from(countsMap.entries()).map(([delay_reason, count]) => ({ delay_reason, count })),
      orders: delayedOrders,
    };
  }, [orders]);

  const trackedOrder = useMemo(
    () => orders.find((o) => o.id === trackedOrderId) ?? orders[0] ?? null,
    [orders, trackedOrderId],
  );

  const value: TomatoContextValue = {
    mode,
    setMode,
    backendOnline,
    checkBackendHealth,
    activeTab,
    setActiveTab,
    searchQuery,
    setSearchQuery,
    actors,
    restaurants,
    activeCustomerId,
    activeRestaurantId,
    activeRiderId,
    setActiveCustomerId,
    setActiveRestaurantId,
    setActiveRiderId,
    provisionEvalActors,
    cart,
    cartOpen,
    setCartOpen,
    addToCart,
    updateCartQty,
    clearCart,
    cartTotal,
    cartCount,
    cartRestaurant,
    orders,
    trackedOrderId,
    setTrackedOrderId,
    trackedOrder,
    trackingEvents,
    offersByRider,
    riderLocations,
    riderActiveCounts,
    placeOrder,
    createDemoPaymentSession,
    simulatePayment,
    transitionOrder,
    sendRiderPing,
    refreshRiderOffers,
    acceptRiderOffer,
    askSupport,
    getDelaySummary,
    toasts,
    dismissToast,
    notify,
  };

  return <TomatoContext.Provider value={value}>{children}</TomatoContext.Provider>;
}

export function useTomatoStore(): TomatoContextValue {
  const ctx = useContext(TomatoContext);
  if (!ctx) throw new Error('useTomatoStore must be used inside TomatoProvider');
  return ctx;
}
