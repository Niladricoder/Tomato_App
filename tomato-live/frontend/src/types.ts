export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'REFUNDED';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface OrderItemInput {
  name: string;
  qty: number;
  price: number;
}

export interface OrderDto {
  id: string;
  status: OrderStatus;
  total: number;
  payment_status: PaymentStatus;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  delivery_lat: number;
  delivery_lng: number;
  items: OrderItemInput[];
  surge_multiplier: number;
  batched_with_order_id: string | null;
  delay_reason: string | null;
  eta_seconds: number;
  eta_at: string | null;
  rider_location: {
    lat: number;
    lng: number;
    updated_at: string;
    online: boolean;
  } | null;
  placed_at: string;
  accepted_at: string | null;
  ready_at: string | null;
  assigned_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  updated_at: string;
}

export interface DemoPaymentSession {
  order_id: string;
  amount: number;
  token: string;
  expires_at: string;
}

export interface DemoPaymentDetails {
  order_id: string;
  amount: number;
  payment_status: PaymentStatus;
  expired: boolean;
  payable: boolean;
}

export interface RiderActor {
  id: string;
  token: string;
  capacity: number;
  name?: string;
}

export interface SimpleActor {
  id: string;
  token: string;
  name?: string;
  location?: LatLng;
}

export interface ActorBundle {
  riders: RiderActor[];
  restaurants: SimpleActor[];
  customers: SimpleActor[];
}

export interface OfferItem {
  offer_id: string;
  order_id: string;
  offered_at?: string;
  expires_at?: string;
  distance_km?: number | null;
  is_batched?: boolean;
}

export interface TrackingEvent {
  id: string;
  event: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface SupportResponse {
  order_id: string;
  status: OrderStatus;
  answer: string;
  delay_reason: string;
  delay_details?: {
    reason: string;
    is_delayed: boolean;
    summary: string;
    metrics: Record<string, number | null>;
  };
  grounded: true;
  source: 'gemini' | 'fallback';
  tool_calls_used: string[];
}

export interface DelaySummary {
  counts: { delay_reason: string; count: number }[];
  orders: { id: string; status: string; delay_reason: string; updated_at: string }[];
}

export interface MenuItem {
  id: string;
  name: string;
  description: string;
  price: number;
  veg: boolean;
  bestseller?: boolean;
  image: string;
}

export interface RestaurantCatalogItem {
  id: string;
  name: string;
  cuisines: string[];
  rating: number;
  reviewsCount: number;
  deliveryMinutes: number;
  priceForTwo: number;
  distanceKm: number;
  offerText?: string;
  pureVeg?: boolean;
  surgeMultiplier: number;
  location: LatLng;
  image: string;
  menu: MenuItem[];
}

export interface CartItem {
  restaurantId: string;
  restaurantName: string;
  item: MenuItem;
  qty: number;
}

export type ActiveTab = 'discover' | 'track' | 'restaurant' | 'rider' | 'ops';

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  title: string;
  message?: string;
}
