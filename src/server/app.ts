import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { HttpError, serverClient, type Config } from './db.js';
import { staffRoutes } from './staff-routes.js';
import { stationRoutes } from './station-routes.js';

// Both src/server and dist/server sit two levels below the project root.
const webFolder = fileURLToPath(new URL('../../dist/web', import.meta.url));

export function createApp(config: Config) {
  const db = serverClient(config);
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': `default-src 'self'; connect-src 'self' ${config.url}; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });

  app.use('/api', express.json({ limit: '20kb' }), (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/health', (_req, res) => { res.json({ ok: true }); });
  // These two values are public by design; the browser needs them to sign staff in.
  app.get('/api/config', (_req, res) => { res.json({ supabaseUrl: config.url, supabaseKey: config.publishableKey }); });
  app.use('/api/station', stationRoutes(db));
  app.use('/api', staffRoutes(db));
  app.use('/api', () => { throw new HttpError(404, 'Not found.'); });
  app.use(express.static(webFolder));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
    } else if (err instanceof Error && 'status' in err && err.status === 400) {
      res.status(400).json({ error: 'The request could not be read.' });
    } else {
      console.error(err);
      res.status(503).json({ error: 'The server could not reach the database. Try again.' });
    }
  });
  return app;
}
