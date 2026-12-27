import Fastify from 'fastify';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { ZodError } from 'zod';

import { getEnv } from './config/env.js';
import { AppError, formatError } from './lib/errors.js';
import { closePool, getPool } from './db/pool.js';
import { closeRedis, getRedis } from './redis/client.js';
import { startWorkerRuntime } from './modules/dispatch/worker.js';

import { orderRoutes } from './modules/orders/orders.routes.js';
import { paymentRoutes } from './modules/payments/payments.routes.js';
import { riderRoutes } from './modules/riders/riders.routes.js';
import { trackingRoutes } from './modules/tracking/tracking.routes.js';
import { supportRoutes } from './modules/support/support.routes.js';
import { evalRoutes } from './modules/eval/eval.routes.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { adminRoutes } from './modules/admin/admin.routes.js';

const env = getEnv();


const app = Fastify({
  ajv: {
    customOptions: {
      keywords: ["example"],
    },
  },
});


await app.register(cors, { origin: true });

await app.register(swagger, {
  openapi: {
    info: {
      title: 'Tomato Live API',
      version: '1.0.0',
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
    },
  },
});

await app.register(swaggerUi, { routePrefix: '/docs' });

app.setErrorHandler((err, req, reply) => {
  if (err instanceof AppError) {
    return reply.code(err.statusCode).send(
      formatError(err.code, err.message, err.details, req.id)
    );
  }

  if (err instanceof ZodError) {
    return reply.code(400).send(
      formatError('VALIDATION_ERROR', 'Invalid request', err.issues, req.id)
    );
  }

  if (
    typeof err === 'object'
    && err !== null
    && 'validation' in err
    && err.validation
  ) {
    return reply.code(400).send(
      formatError(
        'VALIDATION_ERROR',
        'message' in err && typeof err.message === 'string'
          ? err.message
          : 'Invalid request',
        undefined,
        req.id
      )
    );
  }

  req.log.error({ err });
  return reply.code(500).send(
    formatError('INTERNAL_ERROR', 'Internal server error', undefined, req.id)
  );
});

app.get('/health', async () => ({ status: 'ok' }));

app.get('/ready', async (req, reply) => {
  let postgres = 'ok';
  let redis = 'ok';

  try {
    await getPool().query('SELECT 1 FROM users LIMIT 0');
    await getPool().query('SELECT 1 FROM demo_payment_sessions LIMIT 0');
  } catch (error) {
    postgres = 'error';
    req.log.warn({ err: error }, 'Readiness check failed for PostgreSQL or schema');
  }

  try {
    await getRedis().ping();
  } catch (error) {
    redis = 'error';
    req.log.warn({ err: error }, 'Readiness check failed for Redis');
  }

  const ready = postgres === 'ok' && redis === 'ok';
  return reply.code(ready ? 200 : 503).send({
    status: ready ? 'ok' : 'error',
    postgres,
    redis,
  });
});

await app.register(orderRoutes);
await app.register(riderRoutes);
await app.register(authRoutes);
await app.register(adminRoutes);
await app.register(trackingRoutes);
await app.register(supportRoutes);
await app.register(evalRoutes);

// Keep the raw JSON parser isolated to the payment routes.
await app.register(async (scope) => {
  scope.removeContentTypeParser('application/json');
  await paymentRoutes(scope);
});

const worker = env.RUN_WORKER
  ? startWorkerRuntime(app.log)
  : undefined;

app.addHook('onClose', async () => {
  await worker?.stop();
  await closeRedis();
  await closePool();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().catch((err) => {
      app.log.error(err);
      process.exitCode = 1;
    });
  });
}

try {
  await app.listen({ port: Number(env.PORT) || 3000, host: env.HOST });
} catch (err) {
  app.log.error(err);
  await app.close();
  process.exitCode = 1;
}