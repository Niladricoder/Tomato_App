import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { AppError } from '../../lib/errors.js';
import {
  ensureRiderExists,
  getActiveOffersForRider,
  recordRiderLocation,
} from './riders.service.js';
import { acceptOffer } from '../dispatch/dispatch.service.js';

const riderIdParamSchema = z.object({
  id: z.string().uuid(),
});

const offerParamSchema = z.object({
  id: z.string().uuid(),
  offerId: z.string().uuid(),
});

const locationBodySchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  speed_kmh: z.number().nonnegative().max(150).optional(),
  heading: z.number().min(0).max(360).optional(),
  recorded_at: z.string().optional(),
});

function assertRiderOwnership(actorId: string, actorRole: string, targetRiderId: string): void {
  if (actorRole !== 'admin' && actorId !== targetRiderId) {
    throw new AppError(403, 'FORBIDDEN', 'Riders can only access their own resource');
  }
}

export async function riderRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/riders/:id/location',
    {
      preHandler: [
        requireRole('rider', 'admin'),
        rateLimit({
          scope: 'rider_location',
          limit: 60,
          windowSeconds: 60,
          keyFn: (req) => (req.params as { id?: string }).id ?? req.ip,
        }),
      ],
      schema: {
        tags: ['Riders'],
        summary: 'Ingest high-frequency rider GPS location ping (Redis GEO + Pub/Sub fan-out)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
        },
        body: {
          type: 'object',
          required: ['lat', 'lng'],
          properties: {
            lat: { type: 'number', example: 12.9716 },
            lng: { type: 'number', example: 77.5946 },
            speed_kmh: { type: 'number', example: 24.5 },
            heading: { type: 'number', example: 90 },
          },
        },
      },
    },
    async (req) => {
      const { id } = riderIdParamSchema.parse(req.params);
      assertRiderOwnership(req.user!.sub, req.user!.role, id);
      const body = locationBodySchema.parse(req.body);
      await ensureRiderExists(id);
      return recordRiderLocation(id, body);
    },
  );

  app.get(
    '/api/riders/:id/offers',
    {
      preHandler: [requireRole('rider', 'admin')],
      schema: {
        tags: ['Riders'],
        summary: 'List active non-expired dispatch offers for a rider',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
        },
      },
    },
    async (req) => {
      const { id } = riderIdParamSchema.parse(req.params);
      assertRiderOwnership(req.user!.sub, req.user!.role, id);
      const offers = await getActiveOffersForRider(id);
      return { offers };
    },
  );

  app.post(
    '/api/riders/:id/offers/:offerId/accept',
    {
      preHandler: [requireRole('rider', 'admin')],
      schema: {
        tags: ['Dispatch'],
        summary: 'Atomically accept a dispatch offer (row-locked, zero double assignment)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            offerId: { type: 'string', format: 'uuid' },
          },
          required: ['id', 'offerId'],
        },
      },
    },
    async (req) => {
      const { id, offerId } = offerParamSchema.parse(req.params);
      assertRiderOwnership(req.user!.sub, req.user!.role, id);
      return acceptOffer(id, offerId);
    },
  );
}
