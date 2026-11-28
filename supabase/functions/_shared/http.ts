import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });
}

/** Service-role client (bypasses RLS) plus the signed-in caller, verified from their token. */
export async function serviceClientAndUser(req: Request): Promise<{ db: SupabaseClient; user: { id: string; email?: string } | null }> {
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return { db, user: null };
  const { data, error } = await db.auth.getUser(token);
  return { db, user: error ? null : data.user };
}

/** Returns data, or throws an Error carrying the Postgres error code (e.g. 23505 unique violation). */
export function check<T>(res: { data: T; error: { code?: string; message: string } | null }): T {
  if (res.error) throw Object.assign(new Error(res.error.message), { code: res.error.code });
  return res.data;
}
