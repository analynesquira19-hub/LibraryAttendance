import { Router, type NextFunction, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { requireStation } from './auth.js';
import { call, HttpError } from './db.js';

// RC522 cards have 4, 7 or 10 byte IDs. "04 a3 1b 9c", "04:A3:1B:9C" and "04A31B9C" are the same card.
export const cardUid = z.string().transform((s) => s.replace(/[\s:-]/g, '').toUpperCase())
  .pipe(z.string().regex(/^([0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/));
const requestId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const scanBody = z.object({ requestId, uid: cardUid });

export function stationRoutes(db: SupabaseClient) {
  const router = Router();
  router.use(requireStation(db));

  router.post('/scans', async (req, res) => {
    const body = scanBody.safeParse(req.body);
    if (!body.success) throw new HttpError(400, 'Send a requestId (8 to 64 letters or digits) and a card uid in hex.');
    res.json(await call(db, 'record_scan', {
      p_station: res.locals.stationId, p_request: body.data.requestId, p_uid: body.data.uid,
    }));
  });

  router.get('/scans/:requestId', async (req, res) => {
    const scan = await call(db, 'find_scan', { p_station: res.locals.stationId, p_request: req.params.requestId });
    if (!scan) throw new HttpError(404, 'This tap was not recorded.');
    res.json(scan);
  });

  router.get('/status', async (_req, res) => {
    res.json(await call(db, 'station_status', { p_station: res.locals.stationId }));
  });

  // Failures use the same shape as results, so the firmware can always show `lcd`.
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      const missing = err.status === 404;
      const refused = err.status === 401 || err.status === 403;
      res.status(err.status).json({
        ok: false, error: err.message,
        result: missing ? 'NOT_RECORDED' : refused ? 'STATION_REFUSED' : 'BAD_REQUEST',
        lcd: missing ? ['Not recorded', 'Tap again'] : refused ? ['Station refused', 'Ask librarian'] : ['Card not read', 'Tap again'],
      });
      return;
    }
    console.error(err);
    res.status(503).json({ ok: false, result: 'SERVER_PROBLEM', error: 'Send the same requestId again.', lcd: ['Server problem', 'Not confirmed'] });
  });
  return router;
}
