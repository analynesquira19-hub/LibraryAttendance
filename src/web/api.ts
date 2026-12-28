import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface Me { email: string; fullName: string; role: 'admin' | 'librarian' }

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

let auth: SupabaseClient['auth'];
let onSignedOut = () => {};

export async function startAuth(signedOut: () => void) {
  onSignedOut = signedOut;
  const config = await fetch('/api/config').then((r) => r.json());
  auth = createClient(config.supabaseUrl, config.supabaseKey).auth;
}

export async function signIn(email: string, password: string) {
  const { error } = await auth.signInWithPassword({ email, password });
  if (error) {
    throw new Error(error.code === 'invalid_credentials' ? 'The email or password is not correct.'
      : error.status === 429 ? 'Too many tries. Wait a few minutes, then sign in again.'
      : 'Could not sign in. Check the internet connection and try again.');
  }
}

export async function signOut() {
  await auth.signOut({ scope: 'local' });
  onSignedOut();
}

export async function hasSession() {
  return (await auth.getSession()).data.session !== null;
}

async function request(path: string, method: string, body?: unknown, timeout = 15_000): Promise<Response> {
  const { data } = await auth.getSession();
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { authorization: `Bearer ${data.session?.access_token ?? ''}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check the internet connection and try again.');
  }
  if (res.status === 401) {
    await signOut();
    throw new ApiError(401, 'Your session has ended. Sign in again.');
  }
  if (!res.ok) {
    const message = await res.json().then((b) => b.error as string).catch(() => 'The server had a problem. Try again.');
    throw new ApiError(res.status, message);
  }
  return res;
}

export const get = <T>(path: string, timeout?: number) => request(path, 'GET', undefined, timeout).then((r) => r.json() as Promise<T>);
export const post = <T = unknown>(path: string, body: unknown = {}) => request(path, 'POST', body).then((r) => r.json() as Promise<T>);
export const put = <T = unknown>(path: string, body: unknown) => request(path, 'PUT', body).then((r) => r.json() as Promise<T>);

export async function download(path: string, filename: string) {
  const blob = await request(path, 'GET', undefined, 60_000).then((r) => r.blob());
  saveFile(blob, filename);
}

export function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function query(params: Record<string, string | number | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
  return `?${q}`;
}
