import pino from 'pino';
import { getEnv } from './config/env.js';
import { startWorkerRuntime } from './modules/dispatch/worker.js';
import { closePool } from './db/pool.js';
import { closeRedis } from './redis/client.js';

const env = getEnv();
const logger = pino({ level: env.LOG_LEVEL });
const worker = startWorkerRuntime(logger);

let stopping = false;

async function shutdown() {
  if (stopping) return;
  stopping = true;

  try {
    await worker.stop();
    await closeRedis();
    await closePool();
    logger.info('Worker stopped');
  } catch (err) {
    logger.error({ err }, 'Worker shutdown failed');
    process.exitCode = 1;
  }
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());