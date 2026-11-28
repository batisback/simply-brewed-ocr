// Admin-only management of logins: one login per cart (role "cart") plus
// named admin/reviewer logins. Needs the service role, so it runs here.
import { cors, json, serviceClientAndUser, check } from '../_shared/http.ts';

const CART_DOMAIN = 'carts.simplybrewed.app'; // cart logins use "<username>@carts.simplybrewed.app" internally
const toEmail = (login: string) => (login.includes('@') ? login.trim().toLowerCase() : `${login.trim().toLowerCase()}@${CART_DOMAIN}`);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { db, user } = await serviceClientAndUser(req);
    if (!user) return json(401, { error: 'Please sign in again.' });
    const me = check(await db.from('profiles').select('role, active').eq('user_id', user.id).maybeSingle());
    if (!me?.active || me.role !== 'admin') return json(403, { error: 'Administrators only.' });
    const body = await req.json();

    if (body.action === 'list') {
      const { data, error } = await db.auth.admin.listUsers({ perPage: 1000 });
      if (error) throw error;
      const profiles = check(await db.from('profiles').select('user_id, display_name, role, active'));
      const links = check(await db.from('user_branches').select('user_id, branch_id'));
      return json(200, data.users.map((u) => {
        const p = profiles.find((x) => x.user_id === u.id);
        return {
          user_id: u.id,
          login: u.email?.endsWith(`@${CART_DOMAIN}`) ? u.email.split('@')[0] : u.email,
          display_name: p?.display_name ?? '(no profile)',
          role: p?.role ?? null,
          active: p?.active ?? false,
          branch_ids: links.filter((l) => l.user_id === u.id).map((l) => l.branch_id),
          last_sign_in_at: u.last_sign_in_at,
        };
      }));
    }

    if (body.action === 'create' || body.action === 'update') {
      const role = body.role;
      if (!['admin', 'reviewer', 'cart'].includes(role)) return json(400, { error: 'Invalid role.' });
      if (!String(body.display_name ?? '').trim()) return json(400, { error: 'Name is required.' });
      if (body.password && String(body.password).length < 8) return json(400, { error: 'Password must be at least 8 characters.' });
      let userId = body.user_id;
      if (body.action === 'create') {
        if (!body.login || !body.password) return json(400, { error: 'Login and password are required.' });
        const { data, error } = await db.auth.admin.createUser({ email: toEmail(body.login), password: body.password, email_confirm: true });
        if (error) return json(400, { error: error.message });
        userId = data.user.id;
      } else if (body.password) {
        const { error } = await db.auth.admin.updateUserById(userId, { password: body.password });
        if (error) return json(400, { error: error.message });
      }
      if (userId === user.id && (role !== 'admin' || body.active === false)) return json(400, { error: 'You cannot remove your own admin access.' });
      check(await db.from('profiles').upsert({ user_id: userId, display_name: body.display_name.trim(), role, active: body.active !== false }));
      check(await db.from('user_branches').delete().eq('user_id', userId));
      const ids: string[] = role === 'cart' ? body.branch_ids ?? [] : [];
      if (ids.length) check(await db.from('user_branches').insert(ids.map((b) => ({ user_id: userId, branch_id: b }))));
      return json(200, { ok: true, user_id: userId });
    }
    return json(400, { error: 'Unknown action.' });
  } catch (e) {
    console.error(e);
    return json(500, { error: (e as Error).message });
  }
});
