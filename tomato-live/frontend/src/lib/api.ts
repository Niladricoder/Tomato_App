import type {
  ActorBundle,
  DelaySummary,
  LatLng,
  OfferItem,
  OrderDto,
  OrderItemInput,
  OrderStatus,
  SupportResponse,
} from '../types';
import { signWebhookHeaderBrowser } from './hmac';

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';
export const DEFAULT_WEBHOOK_SECRET =
  (import.meta.env.VITE_WEBHOOK_SECRET as string | undefined) ?? 'whsec_aiopen_r2_test';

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
  const res = await fetch(resolveUrl(path), {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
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
    customers: number;
    near: LatLng;
    rider_capacity?: number;
  }) =>
    request<ActorBundle>('/api/eval/actors', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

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

  sendPaymentWebhook: async (params: {
    orderId: string;
    amount: number;
    type?: 'payment.succeeded' | 'payment.failed';
    eventId?: string;
    secret?: string;
  }) => {
    const rawBody = JSON.stringify({
      id: params.eventId ?? `evt_${crypto.randomUUID()}`,
      type: params.type ?? 'payment.succeeded',
      data: { order_id: params.orderId, amount: params.amount },
    });
    const sig = await signWebhookHeaderBrowser(params.secret ?? DEFAULT_WEBHOOK_SECRET, rawBody);
    return request<{ received: boolean; duplicate: boolean; payment_status: string }>(
      '/api/payments/webhook',
      {
        method: 'POST',
        headers: { 'x-signature': sig },
        body: rawBody,
      },
    );
  },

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
