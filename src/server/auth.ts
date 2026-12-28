import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './db.js';

export interface Staff {
  user_id: string;
  email: string;
  full_name: string;
  role: 'admin' | 'librarian';
}

declare global {
  namespace Express {
    interface Locals {
      staff: Staff;
      stationId: string;
    }
  }
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();

export function newStationKey() {
  const key = randomBytes(24).toString('base64url');
  return { key, hash: sha256(key).toString('hex') };
}

/** Checks the Supabase session, then the staff table, on every request. */
export function requireStaff(db: SupabaseClient) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];
    if (!token) throw new HttpError(401, 'Sign in to continue.');
    const { data, error } = await db.auth.getClaims(token).catch(() => ({ data: null, error: true }));
    if (error || !data) throw new HttpError(401, 'Your session has ended. Sign in again.');

    const staff = await db.from('staff').select('user_id, email, full_name, role')
      .eq('user_id', data.claims.sub).eq('active', true).maybeSingle();
    if (staff.error) throw new Error(`staff lookup: ${staff.error.message}`);
    if (!staff.data) throw new HttpError(403, 'This account does not have staff access.');
    res.locals.staff = staff.data as Staff;
    next();
  };
}

export function requireAdmin(_req: Request, res: Response, next: NextFunction) {
  if (res.locals.staff.role !== 'admin') throw new HttpError(403, 'Only an administrator can do this.');
  next();
}

/** Each ESP32 sends its own station ID and key. Only the key's hash is stored. */
export function requireStation(db: SupabaseClient) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const id = req.get('x-station-id') ?? '';
    const key = req.get('x-station-key') ?? '';
    const { data, error } = await db.from('stations').select('key_hash').eq('id', id).eq('active', true).maybeSingle();
    if (error) throw new Error(`station lookup: ${error.message}`);
    const expected = Buffer.from(data?.key_hash ?? '', 'hex');
    const actual = sha256(key);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new HttpError(401, 'Station ID or key is not valid.');
    }
    res.locals.stationId = id;
    next();
  };
}
