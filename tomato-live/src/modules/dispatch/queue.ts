import { Queue } from 'bullmq';
import { getBullRedis } from '../../redis/client.js';
import { getEnv } from '../../config/env.js';

export const DISPATCH_QUEUE_NAME = 'tomato-dispatch';

export interface DispatchOrderJob {
  orderId: string;
  attempt: number;
  surgeMultiplier?: number;
}

export interface OfferTimeoutJob {
  offerId: string;
  orderId: string;
  riderId: string;
}

let queueInstance: Queue | null = null;

export function getDispatchQueue(): Queue {
  if (!queueInstance) {
    queueInstance = new Queue(DISPATCH_QUEUE_NAME, {
      connection: getBullRedis(),
      defaultJobOptions: {
        removeOnComplete: { age: 3600, count: 5000 },
        removeOnFail: { age: 86400, count: 5000 },
      },
    });
  }
  return queueInstance;
}

export async function enqueueDispatchOrder(
  data: DispatchOrderJob,
  delayMs = 0,
): Promise<void> {
  const queue = getDispatchQueue();
  // BullMQ lower priority number = higher priority (surge orders get dispatched first!).
  const priority = data.surgeMultiplier && data.surgeMultiplier > 1.2 ? 1 : 5;
  await queue.add('dispatch.order', data, {
    jobId: `dispatch-${data.orderId}-a${data.attempt}-${Date.now()}`,
    delay: delayMs,
    priority,
  });
}

export async function enqueueOfferTimeout(data: OfferTimeoutJob): Promise<void> {
  const queue = getDispatchQueue();
  const delayMs = getEnv().OFFER_TIMEOUT_SECONDS * 1000;
  await queue.add('offer.timeout', data, {
    jobId: `timeout-${data.offerId}`,
    delay: delayMs,
  });
}

export async function closeDispatchQueue(): Promise<void> {
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = null;
  }
}
