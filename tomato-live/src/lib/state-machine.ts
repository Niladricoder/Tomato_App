import { AppError } from './errors.js';

export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'REFUNDED';

const ALLOWED_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

const TRANSITION_ROLES: Record<string, readonly Role[]> = {
  'PLACED->ACCEPTED': ['restaurant', 'admin'],
  'ACCEPTED->READY': ['restaurant', 'admin'],
  'READY->PICKED_UP': ['rider', 'admin'],
  'PICKED_UP->DELIVERED': ['rider', 'admin'],
  'PLACED->CANCELLED': ['customer', 'restaurant', 'admin'],
  'ACCEPTED->CANCELLED': ['customer', 'restaurant', 'admin'],
  'READY->CANCELLED': ['restaurant', 'admin'],
};

export interface TransitionCheckInput {
  orderId: string;
  from: OrderStatus;
  to: OrderStatus;
  paymentStatus: PaymentStatus;
  actorRole: Role;
  actorId: string;
  customerId: string;
  restaurantId: string;
  riderId: string | null;
}

export function validateOrderTransition(input: TransitionCheckInput): void {
  const { orderId, from, to, paymentStatus, actorRole, actorId, customerId, restaurantId, riderId } =
    input;

  const allowed = ALLOWED_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new AppError(
      409,
      'INVALID_STATE_TRANSITION',
      `Cannot transition order from ${from} to ${to}`,
      { order_id: orderId, from, to, allowed },
    );
  }

  const key = `${from}->${to}`;
  const allowedRoles = TRANSITION_ROLES[key] ?? [];
  if (!allowedRoles.includes(actorRole)) {
    throw new AppError(
      403,
      'ROLE_NOT_ALLOWED_FOR_TRANSITION',
      `Role '${actorRole}' is not permitted to transition order from ${from} to ${to}`,
      { order_id: orderId, from, to, role: actorRole },
    );
  }

  // Ownership checks for non-admin actors
  if (actorRole === 'customer' && actorId !== customerId) {
    throw new AppError(403, 'FORBIDDEN', 'You can only cancel your own order');
  }
  if (actorRole === 'restaurant' && actorId !== restaurantId) {
    throw new AppError(403, 'FORBIDDEN', 'Order does not belong to this restaurant');
  }
  if (actorRole === 'rider' && actorId !== riderId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the assigned rider can pick up or deliver this order',
    );
  }

  // Payment gate (M6): order cannot be accepted until payment succeeds
  if (from === 'PLACED' && to === 'ACCEPTED' && paymentStatus !== 'SUCCEEDED') {
    throw new AppError(
      409,
      'PAYMENT_REQUIRED',
      'Order cannot be accepted before payment succeeds',
      { order_id: orderId, payment_status: paymentStatus },
    );
  }

  // Cannot pick up an unassigned order
  if (to === 'PICKED_UP' && !riderId) {
    throw new AppError(
      409,
      'RIDER_NOT_ASSIGNED',
      'Order cannot be picked up before a rider is assigned',
      { order_id: orderId },
    );
  }
}

export function isTerminalStatus(status: OrderStatus): boolean {
  return status === 'DELIVERED' || status === 'CANCELLED';
}
