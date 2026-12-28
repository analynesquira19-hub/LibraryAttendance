import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface Config {
  url: string;
  publishableKey: string;
  secretKey: string;
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function readConfig(env = process.env): Config {
  const need = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is missing. Add it to the .env file.`);
    return value;
  };
  return {
    url: need('SUPABASE_URL'),
    publishableKey: need('SUPABASE_PUBLISHABLE_KEY'),
    secretKey: need('SUPABASE_SECRET_KEY'),
  };
}

/** Supabase client with the secret key. Server only. */
export function serverClient(config: Config): SupabaseClient {
  return createClient(config.url, config.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(8000) }) },
  });
}

/** Runs one of the database functions. PTxxx codes carry a message meant for the user. */
export async function call<T>(db: SupabaseClient, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    const status = /^PT(4\d\d)$/.exec(error.code ?? '')?.[1];
    if (status) throw new HttpError(Number(status), error.message);
    throw new Error(`${fn}: ${error.code} ${error.message}`);
  }
  return data as T;
}
