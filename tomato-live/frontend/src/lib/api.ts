import type {
  ActorBundle,
  DemoPaymentDetails,
  DemoPaymentSession,
  DelaySummary,
  LatLng,
  OfferItem,
  OrderItemInput,
  OrderStatus,
  OrderDto,
  SupportResponse,
} from '../types';

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';
const PUBLIC_APP_URL = (import.meta.env.VITE_PUBLIC_URL as string | undefined)?.trim();

export function buildDemoPaymentUrl(token: string): URL {
  const url = new URL(PUBLIC_APP_URL || window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('demo-payment', token);
  return url;
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === '0.0.0.0' ||
    normalized === '::1' ||
    /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

function resolveUrl(path: string): string {
  // In local Vite dev, relative paths hit the proxy cleanly; in production use VITE_API_URL if set.
  if (!API_BASE || import.meta.env.DEV) return path;
  return `${API_BASE}${path}`;
}

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body != null && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const res = await fetch(resolveUrl(path), {
    ...init,
    headers,
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : {};
  if (!res.ok) {
    const errObj = data as { error?: { code?: string; message?: string } };
    throw new ApiError(
      res.status,
      errObj.error?.code ?? 'HTTP_ERROR',
      errObj.error?.message ?? `Request failed (${res.status})`,
    );
  }
  return data as T;
}

export const tomatoApi = {
  health: () => request<{ status: string; timestamp?: string }>('/health'),
  ready: () => request<{ status: string; postgres?: string; redis?: string }>('/ready'),

  provisionActors: (params: {
    riders: number;
    restaurants: number;
    restaurant_names: string[];
    customers: number;
    near: LatLng;
    rider_capacity?: number;
  }) =>
    request<ActorBundle>('/api/eval/actors', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  createDemoPaymentSession: (customerToken: string, orderId: string) =>
    request<DemoPaymentSession>(`/api/eval/orders/${orderId}/payment-session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${customerToken}` },
    }),

  getDemoPaymentSession: (token: string) =>
    request<DemoPaymentDetails>(`/api/eval/payment-sessions/${encodeURIComponent(token)}`),

  confirmDemoPayment: (token: string) =>
    request<{ order_id: string; payment_status: 'SUCCEEDED'; simulated: true }>(
      `/api/eval/payment-sessions/${encodeURIComponent(token)}/pay`,
      { method: 'POST' },
    ),

  createOrder: (params: {
    token: string;
    idempotencyKey: string;
    restaurantId: string;
    items: OrderItemInput[];
    total: number;
    deliveryLocation: LatLng;
  }) =>
    request<OrderDto>('/api/orders', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${params.token}`,
        'idempotency-key': params.idempotencyKey,
      },
      body: JSON.stringify({
        restaurant_id: params.restaurantId,
        items: params.items,
        total: params.total,
        delivery_location: params.deliveryLocation,
      }),
    }),

  getOrder: (token: string, orderId: string) =>
    request<OrderDto>(`/api/orders/${orderId}`, {
      headers: { authorization: `Bearer ${token}` },
    }),

  updateOrderStatus: (token: string, orderId: string, status: OrderStatus, reason?: string) =>
    request<OrderDto>(`/api/orders/${orderId}/status`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ status, ...(reason ? { reason } : {}) }),
    }),

  sendRiderLocation: (token: string, riderId: string, loc: LatLng & { speed_kmh?: number }) =>
    request<{ ok: boolean; status: string; active_orders: number }>(`/api/riders/${riderId}/location`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(loc),
    }),

  getRiderOffers: (token: string, riderId: string) =>
    request<{ offers: OfferItem[] }>(`/api/riders/${riderId}/offers`, {
      headers: { authorization: `Bearer ${token}` },
    }),

  acceptOffer: (token: string, riderId: string, offerId: string) =>
    request<{ offer_id: string; order_id: string; status: string; is_batched: boolean; order: OrderDto }>(
      `/api/riders/${riderId}/offers/${offerId}/accept`,
      { method: 'POST', headers: { authorization: `Bearer ${token}` } },
    ),

  askSupport: (token: string, orderId: string, question: string) =>
    request<SupportResponse>('/api/support/ask', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ order_id: orderId, question }),
    }),

  getOpsDelays: (token: string) =>
    request<DelaySummary>('/api/ops/delays', {
      headers: { authorization: `Bearer ${token}` },
    }),

  openTrackingStream: (token: string, orderId: string) => {
    const url = resolveUrl(`/api/orders/${orderId}/track?token=${encodeURIComponent(token)}`);
    return new EventSource(url);
  },
};
