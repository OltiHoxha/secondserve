import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { countries } from 'countries-list';

const hash = s => createHash('sha256').update(String(s ?? '')).digest();
const text = (v, max) => typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null;

export function createHandler(db, { password, key, fetchFn = fetch }) {
  // Limits live in the database because Vercel forgets memory between requests.
  const count = async (who, seconds = 600) => (await db.q(`SELECT count(*)::int AS n FROM hits WHERE who=$1 AND at > now() - ($2 * interval '1 second')`, [who, seconds]))[0].n;
  const hit = who => db.q('INSERT INTO hits (who) VALUES ($1)', [who]);
  async function limit(who, max) {
  const [row] = await db.q(
    `INSERT INTO rate_limits (who, window_start, hits)
     VALUES ($1, now(), 1)
     ON CONFLICT (who) DO UPDATE
     SET
       hits = CASE
         WHEN rate_limits.window_start <= now() - interval '10 minutes'
         THEN 1
         ELSE rate_limits.hits + 1
       END,
       window_start = CASE
         WHEN rate_limits.window_start <= now() - interval '10 minutes'
         THEN now()
         ELSE rate_limits.window_start
       END
     RETURNING hits`,
    [who]
  );

  if (row.hits > max) throw 429;
}
  
async function shop(b, ip) {
  if (!(password?.length >= 12)) throw 503;

  const badPasswordKey = 'bad' + ip;
  const shopLockError = async () => {
    const [row] = await db.q(`SELECT GREATEST(1, CEIL(EXTRACT(EPOCH FROM (min(at) + interval '30 seconds' - now())))::int) AS remaining FROM hits WHERE who=$1 AND at > now() - interval '30 seconds'`, [badPasswordKey]);
    return Object.assign(new Error('Shop password locked'), { status: 429, code: 'SHOP_LOCKED', retryAfter: row.remaining });
  };
  if (await count(badPasswordKey, 30) >= 5) throw await shopLockError();

  // Only accept individually configured shop accounts.
  const list = password.split(';');

  for (const entry of list) {
    const parts = entry.split('|').map(x => x.trim());

    if (parts.length !== 3) throw 503;

    const [name, paidUntil, secret] = parts;

    if (!name || !paidUntil || secret.length < 12) throw 503;

    // Validate the expiry date.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidUntil)) throw 503;

    const expiry = Date.parse(`${paidUntil}T23:59:59.999Z`);

    if (
      !Number.isFinite(expiry) ||
      new Date(expiry).toISOString().slice(0, 10) !== paidUntil
    ) throw 503;

    // Check the shop's individual password.
    if (timingSafeEqual(hash(b.password), hash(secret))) {
      if (Date.now() > expiry) throw 402;

      return name;
    }
  }

  await hit(badPasswordKey);
  if (await count(badPasswordKey, 30) >= 5) throw await shopLockError();
  throw 401;
}

  const routes = {
    
    reserve: async (b, ip) => {
  await limit('r' + ip, 5);

  // Generate a secure, easy-to-read 8-character pickup code.
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  const code = Array.from(
    { length: 8 },
    () => chars[randomInt(chars.length)]
  ).join('');

  // Atomically reserve one portion and create the pickup code.
  const [row] = await db.q(
    `WITH taken AS (
      UPDATE offers
      SET left_count = left_count - 1
      WHERE id = $1
        AND left_count > 0
        AND until > now()
      RETURNING id
    )
    INSERT INTO claims (code, offer)
    SELECT $2, id FROM taken
    RETURNING code`,
    [b.id | 0, code]
  );

  if (!row) throw 409;

  return row;

    },
    publish: async (b, ip) => {
            const account = await shop(b, ip);
      if (account) b.shop = account;
      const v = [text(b.shop, 60), Object.hasOwn(countries, b.country) ? b.country : null, text(b.city, 100), text(b.address, 120), text(b.title, 60), text(b.about, 200), text(b.allergens, 100)];
      const price = Number(b.price), n = Number(b.count), minutes = Number(b.minutes);
      if (v.includes(null) || b.price === '' || !(price >= 0 && price < 1000000) || !Number.isInteger(n) || n < 1 || n > 50 || !Number.isInteger(minutes) || minutes < 5 || minutes > 1440) throw 400;
      const photo = b.photo ? Buffer.from(String(b.photo), 'base64') : null;
      if (photo && (photo.length > 400000 || photo.subarray(0, 3).toString('hex') !== 'ffd8ff')) throw 415;
      await db.q(`INSERT INTO offers (shop, country, city, address, title, about, allergens, price, left_count, until, photo)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + make_interval(mins => $10), $11)`, [...v, price, n, minutes, photo]);
      return {};
    },
    describe: async (b, ip) => {
      await shop(b, ip);
      if (!key) throw 503;
      if (!text(b.title, 60)) throw 400;
      await limit('ai' + ip, 20);
      const r = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite'}:generateContent`, {
        method: 'POST', signal: AbortSignal.timeout(9000), headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ parts: [{ text: `Write one warm sentence, under 25 words, selling surplus food named ${JSON.stringify(b.title)}. No ingredients, allergens or health claims.` }] }] }) }).catch(() => null);
      if (!r?.ok) throw 502;
      return { about: (await r.json()).candidates[0].content.parts.map(p => p.text ?? '').join('').trim().slice(0, 200) };
    },
   collect: async (b, ip) => {
  const account = await shop(b, ip);

  // Block repeated failed pickup-code attempts.
  const attemptKey = 'badcode' + ip;

  if (await count(attemptKey) >= 10) throw 429;

  const [row] = await db.q(
    `UPDATE claims
     SET collected = true
     WHERE code = $1
       AND NOT collected
       AND offer IN (
         SELECT id FROM offers WHERE shop = $2
       )
     RETURNING code`,
    [String(b.code ?? '').trim().toUpperCase(), account]
  );

  if (!row) {
    await hit(attemptKey);
    throw 404;
  }

  return {};
}
  };
  return async function handler(req, res) {
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)); };
    try {
      const url = new URL(req.url, 'http://x'), action = url.pathname.split('/').pop();
      if (req.method === 'GET' && action === 'offers') return send(200, {
        offers: await db.q(`SELECT id, shop, country, city, address, title, about, allergens, price::float, left_count, until, photo IS NOT NULL AS has_photo FROM offers WHERE until > now() AND left_count > 0 ORDER BY until LIMIT 200`),
        saved: (await db.q('SELECT count(*)::int AS n FROM claims WHERE collected'))[0].n });
      if (req.method === 'GET' && action === 'photo') {
        const [row] = await db.q('SELECT photo FROM offers WHERE id=$1 AND until > now()', [Number(url.searchParams.get('id')) | 0]);
        if (!row?.photo) throw 404;
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=300' }); return res.end(Buffer.from(row.photo));
      }
      if (req.method !== 'POST' || !Object.hasOwn(routes, action) || !req.headers['content-type']?.startsWith('application/json')) throw 404;
      let body = req.body;
      if (body === undefined) { let raw = ''; for await (const c of req) { raw += c; if (raw.length > 600000) throw 413; } body = JSON.parse(raw); }
      if (!body || typeof body !== 'object') throw 400;
      const ip = (process.env.VERCEL && req.headers['x-real-ip']) || req.socket.remoteAddress;
      send(200, await routes[action](body, ip));
    } catch (e) {
      if (typeof e !== 'number') console.error(e.message);
      const status = typeof e === 'number' ? e : Number.isInteger(e?.status) ? e.status : 500;
      send(status, e?.code ? { code: e.code, retryAfter: e.retryAfter } : {});
    }
  };
}
