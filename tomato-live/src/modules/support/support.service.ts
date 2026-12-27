import { GoogleGenAI, type Interactions } from '@google/genai';
import { getPool } from '../../db/pool.js';
import { getEnv } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { computeEtaSeconds, haversineKm } from '../../lib/geo.js';
import type { OrderStatus, PaymentStatus, Role } from '../../lib/state-machine.js';
import { assertCanViewOrder } from '../orders/orders.service.js';
import { getRiderLiveLocation } from '../riders/riders.service.js';
import { classifyOrderDelay, type DelayClassification } from './delay-classifier.js';

export interface SupportAskResponse {
  order_id: string;
  status: OrderStatus;
  answer: string;
  delay_reason: DelayClassification['reason'];
  delay_details: DelayClassification;
  grounded: true;
  source: 'gemini' | 'fallback';
  tool_calls_used: string[];
}

interface SupportOrderContext {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: number;
  rest_lat: number;
  rest_lng: number;
  delivery_lat: number;
  delivery_lng: number;
  placed_at: Date;
  accepted_at: Date | null;
  ready_at: Date | null;
  assigned_at: Date | null;
  picked_up_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
}

const KNOWN_STATUSES: readonly OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
];

async function loadOrderContext(orderId: string): Promise<SupportOrderContext> {
  const { rows } = await getPool().query<SupportOrderContext & { total: string }>(
    `SELECT o.id, o.customer_id, o.restaurant_id, o.rider_id, o.status, o.payment_status,
            o.total, r.lat AS rest_lat, r.lng AS rest_lng,
            o.delivery_lat, o.delivery_lng,
            o.placed_at, o.accepted_at, o.ready_at, o.assigned_at,
            o.picked_up_at, o.delivered_at, o.cancelled_at
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = $1`,
    [orderId],
  );
  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found', { order_id: orderId });
  }
  return { ...row, total: Number(row.total) };
}

async function fetchSnapshotTool(orderId: string) {
  const ctx = await loadOrderContext(orderId);
  return {
    order_id: ctx.id,
    status: ctx.status,
    payment_status: ctx.payment_status,
    total: ctx.total,
    rider_assigned: ctx.rider_id !== null,
    placed_at: ctx.placed_at.toISOString(),
    accepted_at: ctx.accepted_at?.toISOString() ?? null,
    ready_at: ctx.ready_at?.toISOString() ?? null,
    assigned_at: ctx.assigned_at?.toISOString() ?? null,
    picked_up_at: ctx.picked_up_at?.toISOString() ?? null,
    delivered_at: ctx.delivered_at?.toISOString() ?? null,
    cancelled_at: ctx.cancelled_at?.toISOString() ?? null,
  };
}

async function fetchEventsTool(orderId: string) {
  const { rows } = await getPool().query<{
    from_status: string | null;
    to_status: string;
    actor_role: string | null;
    reason: string | null;
    created_at: Date;
  }>(
    `SELECT from_status, to_status, actor_role, reason, created_at
     FROM order_events
     WHERE order_id = $1
     ORDER BY created_at ASC
     LIMIT 30`,
    [orderId],
  );
  return {
    events: rows.map((e) => ({
      from_status: e.from_status,
      to_status: e.to_status,
      actor_role: e.actor_role,
      reason: e.reason,
      created_at: e.created_at.toISOString(),
    })),
  };
}

async function fetchDispatchHistoryTool(orderId: string) {
  const { rows } = await getPool().query<{
    id: string;
    status: string;
    attempt_number: number;
    distance_km: number | null;
    offered_at: Date;
    expires_at: Date;
  }>(
    `SELECT id, status, attempt_number, distance_km, offered_at, expires_at
     FROM dispatch_offers
     WHERE order_id = $1
     ORDER BY offered_at ASC
     LIMIT 20`,
    [orderId],
  );
  const expiredCount = rows.filter((r) => r.status === 'EXPIRED').length;
  return {
    total_offers: rows.length,
    expired_offers: expiredCount,
    offers: rows.map((o) => ({
      offer_id: o.id,
      status: o.status,
      attempt_number: o.attempt_number,
      distance_km: o.distance_km,
      offered_at: o.offered_at.toISOString(),
      expires_at: o.expires_at.toISOString(),
    })),
  };
}

async function fetchTrackingTool(orderId: string) {
  const ctx = await loadOrderContext(orderId);
  const riderLoc = ctx.rider_id ? await getRiderLiveLocation(ctx.rider_id) : null;
  const etaSeconds = computeEtaSeconds({
    status: ctx.status,
    restaurant: { lat: ctx.rest_lat, lng: ctx.rest_lng },
    customer: { lat: ctx.delivery_lat, lng: ctx.delivery_lng },
    rider: riderLoc ? { lat: riderLoc.lat, lng: riderLoc.lng } : null,
    riderSpeedKmh: riderLoc?.speed_kmh ?? null,
  });
  const distToCustomerKm = riderLoc
    ? Number(
        haversineKm(
          { lat: riderLoc.lat, lng: riderLoc.lng },
          { lat: ctx.delivery_lat, lng: ctx.delivery_lng },
        ).toFixed(2),
      )
    : null;
  return {
    status: ctx.status,
    rider_assigned: ctx.rider_id !== null,
    rider_online: riderLoc?.online ?? false,
    rider_location: riderLoc ? { lat: riderLoc.lat, lng: riderLoc.lng } : null,
    rider_speed_kmh: riderLoc?.speed_kmh ?? null,
    rider_last_updated_at: riderLoc?.updated_at ?? null,
    distance_to_customer_km: distToCustomerKm,
    eta_seconds: etaSeconds,
    eta_minutes: Math.ceil(etaSeconds / 60),
  };
}

async function computeDelayTool(orderId: string): Promise<DelayClassification> {
  const [ctx, dispatch] = await Promise.all([
    loadOrderContext(orderId),
    fetchDispatchHistoryTool(orderId),
  ]);
  const riderLoc = ctx.rider_id ? await getRiderLiveLocation(ctx.rider_id) : null;
  const classification = classifyOrderDelay({
    status: ctx.status,
    paymentStatus: ctx.payment_status,
    placedAt: ctx.placed_at,
    acceptedAt: ctx.accepted_at,
    readyAt: ctx.ready_at,
    assignedAt: ctx.assigned_at,
    pickedUpAt: ctx.picked_up_at,
    deliveredAt: ctx.delivered_at,
    riderId: ctx.rider_id,
    riderLastSeenAt: riderLoc ? new Date(riderLoc.updated_at) : null,
    riderSpeedKmh: riderLoc?.speed_kmh ?? null,
    riderLocation: riderLoc ? { lat: riderLoc.lat, lng: riderLoc.lng } : null,
    restaurantLocation: { lat: ctx.rest_lat, lng: ctx.rest_lng },
    expiredOffersCount: dispatch.expired_offers,
  });

  if (classification.is_delayed && ctx.status !== 'DELIVERED' && ctx.status !== 'CANCELLED') {
    await getPool().query(
      `UPDATE orders SET delay_reason = $1, updated_at = now() WHERE id = $2`,
      [classification.reason, orderId],
    );
  }
  return classification;
}

const SUPPORT_TOOLS: Interactions.Tool[] = [
  {
    type: 'function',
    name: 'get_order_snapshot',
    description: 'Returns the authoritative current order status, payment status, total, and timestamps.',
    parameters: {
      type: 'object',
      properties: { order_id: { type: 'string' } },
      required: ['order_id'],
    },
  },
  {
    type: 'function',
    name: 'get_order_events',
    description: 'Returns the chronological state transition history of the order.',
    parameters: {
      type: 'object',
      properties: { order_id: { type: 'string' } },
      required: ['order_id'],
    },
  },
  {
    type: 'function',
    name: 'get_live_tracking',
    description: 'Returns live rider location, online status, distance remaining, and ETA.',
    parameters: {
      type: 'object',
      properties: { order_id: { type: 'string' } },
      required: ['order_id'],
    },
  },
  {
    type: 'function',
    name: 'get_dispatch_history',
    description: 'Returns rider offer attempts and timeout/expiry counts for this order.',
    parameters: {
      type: 'object',
      properties: { order_id: { type: 'string' } },
      required: ['order_id'],
    },
  },
  {
    type: 'function',
    name: 'classify_delay',
    description: 'Deterministically classifies whether the order is delayed and gives the exact ops reason.',
    parameters: {
      type: 'object',
      properties: { order_id: { type: 'string' } },
      required: ['order_id'],
    },
  },
];

function buildFallbackAnswer(
  snapshot: Awaited<ReturnType<typeof fetchSnapshotTool>>,
  tracking: Awaited<ReturnType<typeof fetchTrackingTool>>,
  delay: DelayClassification,
): string {
  const etaPart =
    snapshot.status === 'DELIVERED' || snapshot.status === 'CANCELLED'
      ? ''
      : ` Estimated delivery time is about ${tracking.eta_minutes} minute(s).`;

  const riderPart = tracking.rider_assigned
    ? tracking.rider_online
      ? tracking.distance_to_customer_km !== null
        ? ` Your rider is online and roughly ${tracking.distance_to_customer_km} km away.`
        : ' Your rider is online.'
      : ' Your assigned rider has not sent a recent GPS ping (> 60s).'
    : snapshot.status === 'READY'
      ? ' We are currently matching a nearby rider.'
      : '';

  return `Your order ${snapshot.order_id} is currently ${snapshot.status} (payment: ${snapshot.payment_status}).${riderPart}${etaPart} Delay check: ${delay.reason} — ${delay.summary}`;
}

function hasInventedStatus(answer: string, actualStatus: OrderStatus): boolean {
  const upper = answer.toUpperCase();
  for (const s of KNOWN_STATUSES) {
    if (s === actualStatus) continue;
    // Detect assertive claims like "is DELIVERED" / "status is PICKED_UP" / "has been CANCELLED"
    const pattern = new RegExp(`\\b(?:STATUS\\s+IS|CURRENTLY|HAS\\s+BEEN|IS\\s+NOW)\\s+${s}\\b`);
    if (pattern.test(upper)) return true;
  }
  return false;
}

export async function askOrderSupport(params: {
  orderId: string;
  question: string;
  actorId: string;
  actorRole: Role;
}): Promise<SupportAskResponse> {
  const ctx = await loadOrderContext(params.orderId);
  assertCanViewOrder(ctx, params.actorId, params.actorRole);

  // Always compute authoritative grounding data up front
  const [snapshot, tracking, delay] = await Promise.all([
    fetchSnapshotTool(params.orderId),
    fetchTrackingTool(params.orderId),
    computeDelayTool(params.orderId),
  ]);

  const env = getEnv();
  const toolsUsed = ['get_order_snapshot', 'get_live_tracking', 'classify_delay'];

  if (!env.GEMINI_API_KEY) {
    return {
      order_id: ctx.id,
      status: ctx.status,
      answer: buildFallbackAnswer(snapshot, tracking, delay),
      delay_reason: delay.reason,
      delay_details: delay,
      grounded: true,
      source: 'fallback',
      tool_calls_used: toolsUsed,
    };
  }

  try {
    const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    const systemInstruction = [
      'You are Tomato Live customer support.',
      `Only answer for order_id "${ctx.id}".`,
      'ALWAYS call the provided tools before stating order status, ETA, rider state, or delay reasons.',
      'NEVER invent, guess, or contradict the status returned by get_order_snapshot.',
      'Keep your reply concise (2-4 sentences), factual, and clearly mention the exact current status and delay reason.',
    ].join(' ');

    const history: Interactions.Step[] = [
      {
        type: 'user_input',
        content: [{ type: 'text', text: `Order ID: ${ctx.id}\nCustomer question: ${params.question}` }],
      },
    ];

    const calledByModel: string[] = [];
    let finalAnswer: string | null = null;

    for (let turn = 0; turn < 4; turn++) {
      const response = await ai.interactions.create({
        model: env.GEMINI_MODEL,
        input: history,
        system_instruction: systemInstruction,
        tools: SUPPORT_TOOLS,
        store: false,
      });

      history.push(...response.steps);

      const functionCalls = response.steps.filter(
        (s): s is Extract<Interactions.Step, { type: 'function_call' }> =>
          s.type === 'function_call',
      );

      if (functionCalls.length === 0) {
        finalAnswer = response.output_text ?? null;
        break;
      }

      for (const call of functionCalls) {
        const name = call.name ?? '';
        calledByModel.push(name);
        let result: unknown;
        switch (name) {
          case 'get_order_snapshot':
            result = await fetchSnapshotTool(ctx.id);
            break;
          case 'get_order_events':
            result = await fetchEventsTool(ctx.id);
            break;
          case 'get_live_tracking':
            result = await fetchTrackingTool(ctx.id);
            break;
          case 'get_dispatch_history':
            result = await fetchDispatchHistoryTool(ctx.id);
            break;
          case 'classify_delay':
            result = await computeDelayTool(ctx.id);
            break;
          default:
            result = { error: `Unknown tool: ${name}` };
        }
        history.push({
          type: 'function_result',
          name,
          call_id: call.id ?? name,
          result: JSON.stringify(result),
        });
      }
    }

    if (finalAnswer && finalAnswer.trim().length > 0 && !hasInventedStatus(finalAnswer, ctx.status)) {
      return {
        order_id: ctx.id,
        status: ctx.status,
        answer: finalAnswer.trim(),
        delay_reason: delay.reason,
        delay_details: delay,
        grounded: true,
        source: 'gemini',
        tool_calls_used: calledByModel.length > 0 ? calledByModel : toolsUsed,
      };
    }
  } catch {
    // Graceful grounded fallback if LLM errors or times out
  }

  return {
    order_id: ctx.id,
    status: ctx.status,
    answer: buildFallbackAnswer(snapshot, tracking, delay),
    delay_reason: delay.reason,
    delay_details: delay,
    grounded: true,
    source: 'fallback',
    tool_calls_used: toolsUsed,
  };
}
