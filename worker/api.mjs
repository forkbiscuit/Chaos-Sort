export function createApi(Core) {
  const json = (value, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
  return async function api(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/collection') return json({ error: 'Not found' }, 404);
    // Sites dispatch strips caller-supplied identity headers and supplies verified identity.
    const user = request.headers.get('oai-authenticated-user-id');
    if (!user) return json({ error: 'Sign in to sync your collection.' }, 401);
    if (request.method === 'GET') {
      const row = await env.DB.prepare('SELECT payload, revision FROM collections WHERE user_id = ?').bind(user).first();
      return json({ account: user, revision: row?.revision ?? null, payload: row ? JSON.parse(row.payload) : null });
    }
    if (request.method !== 'PUT') return json({ error: 'Method not allowed' }, 405);
    if (request.headers.get('Origin') !== url.origin) return json({ error: 'Request origin rejected.' }, 403);
    if (!request.headers.get('Content-Type')?.startsWith('application/json')) return json({ error: 'JSON required.' }, 415);
    if (Number(request.headers.get('Content-Length')) > 8 * 1024 * 1024) return json({ error: 'Collection is too large.' }, 413);
    let body;
    try {
      const text = await request.text();
      if (new TextEncoder().encode(text).length > 8 * 1024 * 1024) return json({ error: 'Collection is too large.' }, 413);
      body = JSON.parse(text);
      body.payload = Core.validateCollection(body.payload);
      if (body.revision !== null && (typeof body.revision !== 'string' || !/^[\da-f-]{36}$/i.test(body.revision))) throw Error();
    } catch { return json({ error: 'Invalid collection. No changes were saved.' }, 400); }
    const revision = crypto.randomUUID(), updated = new Date().toISOString();
    let result;
    if (body.revision === null) {
      result = await env.DB.prepare('INSERT INTO collections (user_id, payload, revision, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO NOTHING')
        .bind(user, JSON.stringify(body.payload), revision, updated).run();
    } else {
      result = await env.DB.prepare('UPDATE collections SET payload = ?, revision = ?, updated_at = ? WHERE user_id = ? AND revision = ?')
        .bind(JSON.stringify(body.payload), revision, updated, user, body.revision).run();
    }
    if (result.meta.changes !== 1) return json({ error: 'Collection changed on another device. Sync again.' }, 409);
    return json({ revision });
  };
}
