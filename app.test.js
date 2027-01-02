import { test } from 'node:test';
import assert from 'node:assert';
import { openDb } from './db.js';
import { createHandler } from './app.js';
import { createServer } from './server.js';
const pw = 'a-long-shop-password';
const item = { password: pw, shop: 'Furra', country: 'XK', city: 'Pristina', address: 'Rr. B 1', title: 'Bread', about: 'Fresh.', allergens: 'gluten', price: '2', count: '1', minutes: '20', photo: Buffer.from('ffd8ffe000104a46', 'hex').toString('base64') };
test('publish with photo and minutes, reserve once, collect once', async () => {
  const db = await openDb('', null), app = createServer(createHandler(db, {
  password: `Furra|2099-12-31|${pw}`
})).listen(0);
  await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${app.address().port}/api/`;
  const post = (a, b) => fetch(base + a, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  assert.equal((await post('publish', { ...item, minutes: '2' })).status, 400);
  assert.equal((await post('publish', { ...item, country: 'ZZ' })).status, 400);
  assert.equal((await post('publish', { ...item, photo: 'PHN2Zz4=' })).status, 415);
  assert.equal((await post('publish', item)).status, 200);
  const { offers } = await (await fetch(base + 'offers')).json();
  assert.ok(Math.abs((new Date(offers[0].until) - Date.now()) / 60000 - 20) < 1);
  assert.equal((await fetch(base + 'photo?id=' + offers[0].id)).headers.get('content-type'), 'image/jpeg');
  const both = await Promise.all([post('reserve', { id: offers[0].id }), post('reserve', { id: offers[0].id })]);
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
  const { code } = await both.find(r => r.ok).json();
  assert.equal((await post('collect', { password: pw, code })).status, 200);
  for (let i = 0; i < 5; i++) assert.equal((await post('collect', { password: 'no', code })).status, 401);
  assert.equal((await post('collect', { password: pw, code })).status, 429);
  app.closeAllConnections(); app.close(); await db.close();
});
