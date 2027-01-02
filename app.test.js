import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { createHandler } from './app.js';
import { createServer } from './server.js';

test('publishing and administration require authenticated accounts', async () => {
  const adminPassword = 'a'.repeat(32);
  const shopPassword = 's'.repeat(16);
  const db = await openDb('', null);
  let emailPayload;\n  const fetchFn = async (_url, options) => { emailPayload = JSON.parse(options.body); return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }); };\n  const app = createServer(createHandler(db, { adminPassword, customerPasswordSecret: 'c'.repeat(64), resendApiKey: 're_test', resendFromEmail: 'Resqo <onboarding@resend.dev>', fetchFn })).listen(0);
  await new Promise(resolve => app.once('listening', resolve));
  const base = 'http://127.0.0.1:' + app.address().port + '/api/';
  const post = (action, body, cookie) => fetch(base + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body)
  });
  try {
    assert.equal((await post('publish', {})).status, 401);
    const admin = await post('login', { role: 'admin', password: adminPassword });
    assert.equal(admin.status, 200);
    const adminCookie = admin.headers.get('set-cookie').split(';')[0];
    const created = await post('createShop', { name:'Furra', password:shopPassword, country:'XK', city:'Pristina', address:'Rr. B 1' }, adminCookie);
    assert.equal(created.status, 200);
    const login = await post('login', { role:'shop', name:'Furra', password:shopPassword });
    assert.equal(login.status, 200);
    const shopCookie = login.headers.get('set-cookie').split(';')[0];
    const listing = { title:'Bread', about:'Fresh.', allergens:'gluten', price:'2', count:'1', minutes:'20' };
    assert.equal((await post('publish', listing, shopCookie)).status, 200);
    assert.equal((await post('reserve', { id: 1 })).status, 401);
    assert.equal((await post('registerCustomer', { fullName: 'Short Password', password: 'short7!' })).status, 400);
    assert.equal((await post('registerCustomer', { fullName: 'Long Password', password: 'x'.repeat(201) })).status, 400);
    const customerPassword = 'CustomerPass123!';
    const registered = await post('registerCustomer', { fullName: 'Test Customer', password: customerPassword });
    assert.equal(registered.status, 200);
    const customerCookie = registered.headers.get('set-cookie').split(';')[0];
    assert.equal((await post('reserve', { id: 1 }, customerCookie)).status, 200);
    const customerReservations = await post('customerReservations', {}, customerCookie);
    assert.equal(customerReservations.status, 200);
    assert.equal((await customerReservations.json()).reservations.length, 1);
    const duplicatePassword = await post('registerCustomer', { email: 'another@example.com', password: customerPassword, confirmPassword: customerPassword });
    assert.equal(duplicatePassword.status, 422);
    const wrongCaseLogin = await post('login', { role: 'customer', fullName: 'Test Customer', password: 'customerpass123!' });
    assert.equal(wrongCaseLogin.status, 401);
    assert.equal((await post('adminOffers', {}, shopCookie)).status, 401);
    const adminOffers = await post('adminOffers', {}, adminCookie);
    assert.equal(adminOffers.status, 200);
    const offers = (await adminOffers.json()).offers;
    assert.equal(offers.length, 1);
    assert.equal((await post('deleteOffer', { id:offers[0].id }, shopCookie)).status, 401);
    assert.equal((await post('deleteOffer', { id:offers[0].id }, adminCookie)).status, 200);
  } finally {
    app.closeAllConnections();
    await new Promise(resolve => app.close(resolve));
    await db.close();
  }
});
