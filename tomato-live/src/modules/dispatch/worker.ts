import { Worker } from 'bullmq';
import { getBullRedis } from '../../redis/client.js';
import { getPool } from '../../db/pool.js';
import {
  DISPATCH_QUEUE_NAME,
  enqueueDispatchOrder,
  type DispatchOrderJob,
  type OfferTimeoutJob,
} from './queue.js';
import { dispatchOrder, handleOfferTimeout } from './dispatch.service.js';
import { flushRiderLocationsToDb, reapOfflineRiders } from '../riders/riders.service.js';

export interface WorkerRuntime {
  stop: () => Promise<void>;
}

/**
 * Relays unpublished transactional outbox events to BullMQ so dispatch jobs survive crashes.
 */
async function relayOutboxEvents(): Promise<number> {
  const { rows } = await getPool().query<{
    id: string;
    topic: string;
    payload: DispatchOrderJob;
  }>(
    `SELECT id, topic, payload
     FROM outbox_events
     WHERE published_at IS NULL
     ORDER BY id ASC
     LIMIT 100`,
  );

  if (rows.length === 0) return 0;

  for (const row of rows) {
    if (row.topic === 'dispatch.order') {
      await enqueueDispatchOrder(row.payload);
    }
    await getPool().query(`UPDATE outbox_events SET published_at = now() WHERE id = $1`, [row.id]);
  }
  return rows.length;
}

export function startWorkerRuntime(logger: { info: (...args: unknown[]) => void; error: (...args: unknown[]) => void }): WorkerRuntime {
  const worker = new Worker(
    DISPATCH_QUEUE_NAME,
    async (job) => {
      if (job.name === 'dispatch.order') {
        const data = job.data as DispatchOrderJob;
        return dispatchOrder(data.orderId, data.attempt);
      }
      if (job.name === 'offer.timeout') {
        const data = job.data as OfferTimeoutJob;
        return handleOfferTimeout(data.offerId);
      }
      return null;
    },
    {
      connection: getBullRedis(),
      concurrency: 10,
    },
  );

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, name: job?.name, err }, 'Dispatch worker job failed');
  });

  const reaperTimer = setInterval(() => {
    reapOfflineRiders().catch((err) => logger.error({ err }, 'Offline rider reaper error'));
  }, 10_000);

  const flusherTimer = setInterval(() => {
    flushRiderLocationsToDb().catch((err) => logger.error({ err }, 'Location batch flusher error'));
  }, 15_000);

  const outboxTimer = setInterval(() => {
    relayOutboxEvents().catch((err) => logger.error({ err }, 'Outbox relay error'));
  }, 5_000);

  logger.info('Dispatch worker, offline reaper (10s), location flusher (15s), and outbox relay started');

  return {
    stop: async () => {
      clearInterval(reaperTimer);
      clearInterval(flusherTimer);
      clearInterval(outboxTimer);
      await worker.close();
    },
  };
}
