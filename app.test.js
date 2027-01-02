import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { createHandler } from './app.js';
import { createServer } from './server.js';

test('shop administration, email customer accounts, reservations and password recovery', async () => {
  const adminPassword = 'a'.repeat(32);
  const shopPassword = 's'.repeat(16);
  const db = await openDb('', null);
  let emailPayload;
  const fetchFn = async (_url, options) => {
    emailPayload = JSON.parse(options.body);
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const app = createServer(createHandler(db, { adminPassword, customerPasswordSecret: 'c'.repeat(64), smtpUser:'test@gmail.com', smtpPass:'app-password', smtpFrom:'Resqo <test@gmail.com>', sendEmailFn: async payload => { emailPayload = payload; } })).listen(0);
  await new Promise(resolve => app.once('listening', resolve));
  const base = 'http://127.0.0.1:' + app.address().port + '/api/';
  const post = (action, body, cookie) => fetch(base + action, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('publish', {})).status, 401);
    const admin = await post('login', { role: 'admin', password: adminPassword });
    assert.equal(admin.status, 200);
    const adminCookie = admin.headers.get('set-cookie').split(';')[0];
    const created = await post('createShop', { name:'Furra', password:shopPassword, country:'XK', city:'Pristina', address:'Rr. B 1' }, adminCookie);
    assert.equal(created.status, 200);
    const shopLogin = await post('login', { role:'shop', name:'Furra', password:shopPassword });
    assert.equal(shopLogin.status, 200);
    const shopCookie = shopLogin.headers.get('set-cookie').split(';')[0];
    const listing = { title:'Bread', about:'Fresh.', allergens:'gluten', price:'2', count:'2', minutes:'20' };
    assert.equal((await post('publish', listing, shopCookie)).status, 200);
    assert.equal((await post('reserve', { id: 1 })).status, 401);
    const customerPassword = 'CustomerPass123!';
    assert.equal((await post('registerCustomer', { email:'bad@example.com', password:'short7!', confirmPassword:'short7!' })).status, 400);
    assert.equal((await post('registerCustomer', { email:'mismatch@example.com', password:customerPassword, confirmPassword:'DifferentPass123!' })).status, 400);
    const registered = await post('registerCustomer', { name:'Test Customer', email:'test@example.com', password:customerPassword, confirmPassword:customerPassword });
    assert.equal(registered.status, 200);
    assert.equal((await registered.json()).verificationRequired, true);
    const registrationCode = emailPayload.text.match(/\b\d{6}\b/)[0];
    const verified = await post('verifyCustomerRegistration', { email:'test@example.com', code:registrationCode });
    assert.equal(verified.status, 200);
    const customerCookie = verified.headers.get('set-cookie').split(';')[0];
    assert.equal((await post('reserve', { id: 1 }, customerCookie)).status, 200);
    assert.equal((await post('reserve', { id: 1 }, customerCookie)).status, 409);
    const customerReservations = await post('customerReservations', {}, customerCookie);
    assert.equal(customerReservations.status, 200);
    assert.equal((await customerReservations.json()).reservations.length, 1);
    assert.equal((await post('registerCustomer', { name:'Another Customer', email:'another@example.com', password:customerPassword, confirmPassword:customerPassword })).status, 422);
    assert.equal((await post('login', { role:'customer', email:'TEST@example.com', password:'customerpass123!' })).status, 401);
    assert.equal((await post('login', { role:'customer', email:'TEST@example.com', password:customerPassword })).status, 200);
    assert.equal((await post('requestPasswordReset', { email:'test@example.com' })).status, 200);
    const resetCode = emailPayload.text.match(/\b\d{6}\b/)[0];
    assert.equal((await post('verifyPasswordResetCode', { email:'test@example.com', code:resetCode })).status, 200);
    assert.equal((await post('resetCustomerPassword', { email:'test@example.com', code:resetCode, password:customerPassword, confirmPassword:customerPassword })).status, 422);
    const newPassword = 'NewCustomerPass456!';
    assert.equal((await post('resetCustomerPassword', { email:'test@example.com', code:resetCode, password:newPassword, confirmPassword:newPassword })).status, 200);
    assert.equal((await post('customerReservations', {}, customerCookie)).status, 401);
    assert.equal((await post('login', { role:'customer', email:'test@example.com', password:customerPassword })).status, 401);
    assert.equal((await post('login', { role:'customer', email:'test@example.com', password:newPassword })).status, 200);
    assert.equal((await post('adminOffers', {}, shopCookie)).status, 401);
    const adminOffers = await post('adminOffers', {}, adminCookie);
    assert.equal(adminOffers.status, 200);
    const offers = (await adminOffers.json()).offers;
    assert.equal(offers.length, 1);
    assert.equal((await post('deleteOffer', { id:offers[0].id }, shopCookie)).status, 401);
    assert.equal((await post('deleteOffer', { id:offers[0].id }, adminCookie)).status, 200);
    const crossSite = await fetch(base + 'me', { method:'POST', headers:{'content-type':'application/json',origin:'https://attacker.example'}, body:'{}' });
    assert.equal(crossSite.status, 403);
    for (let i=0;i<5;i++) assert.equal((await post('login',{role:'admin',password:'wrong-admin-password-123'})).status,401);
    assert.equal((await post('login',{role:'admin',password:'wrong-admin-password-123'})).status,429);
  } finally {
    app.closeAllConnections();
    await new Promise(resolve => app.close(resolve));
    await db.close();
  }
});


test('customer and shop account deletion removes related data and restores uncollected stock', async () => {
  const adminPassword = 'a'.repeat(32);
  const db = await openDb('', null);
  let emailPayload;
  const app = createServer(createHandler(db, {
    adminPassword,
    customerPasswordSecret: 'c'.repeat(64),
    smtpUser: 'test@gmail.com',
    smtpPass: 'app-password',
    smtpFrom: 'Resqo <test@gmail.com>',
    sendEmailFn: async payload => { emailPayload = payload; }
  })).listen(0);
  await new Promise(resolve => app.once('listening', resolve));
  const base = 'http://127.0.0.1:' + app.address().port + '/api/';
  const post = (action, body, cookie) => fetch(base + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body)
  });
  try {
    const admin = await post('login', { role: 'admin', password: adminPassword });
    assert.equal(admin.status, 200);
    const adminCookie = admin.headers.get('set-cookie').split(';')[0];

    assert.equal((await post('createShop', {
      name: 'Deletion Test Shop', password: 'ShopPassword123!',
      country: 'XK', city: 'Pristina', address: 'Test Street 1'
    }, adminCookie)).status, 200);
    const shopLogin = await post('login', {
      role: 'shop', name: 'Deletion Test Shop', password: 'ShopPassword123!'
    });
    assert.equal(shopLogin.status, 200);
    const shopCookie = shopLogin.headers.get('set-cookie').split(';')[0];

    assert.equal((await post('publish', {
      title: 'Test bread', about: 'Fresh bread', allergens: 'gluten',
      price: '1', count: '2', minutes: '60'
    }, shopCookie)).status, 200);

    assert.equal((await post('registerCustomer', {
      name: 'Deletion Test Customer', email: 'delete-test@example.com',
      password: 'CustomerPassword123!', confirmPassword: 'CustomerPassword123!'
    })).status, 200);
    const registrationCode = emailPayload.text.match(/\\b\\d{6}\\b/)[0];
    const verified = await post('verifyCustomerRegistration', {
      email: 'delete-test@example.com', code: registrationCode
    });
    assert.equal(verified.status, 200);
    const customerCookie = verified.headers.get('set-cookie').split(';')[0];

    assert.equal((await post('reserve', { id: 1 }, customerCookie)).status, 200);
    assert.equal((await post('deleteCustomerAccount', {}, customerCookie)).status, 200);
    assert.equal((await post('customerReservations', {}, customerCookie)).status, 401);
    assert.equal((await db.q('SELECT id FROM customer_accounts WHERE email=$1', ['delete-test@example.com'])).length, 0);
    assert.equal((await db.q('SELECT count(*)::int AS n FROM claims'))[0].n, 0);
    assert.equal((await db.q('SELECT left_count FROM offers WHERE id=1'))[0].left_count, 2);

    assert.equal((await post('deleteShopAccount', {}, shopCookie)).status, 200);
    assert.equal((await post('myOffers', {}, shopCookie)).status, 401);
    assert.equal((await db.q('SELECT id FROM shop_accounts WHERE name=$1', ['Deletion Test Shop'])).length, 0);
    assert.equal((await db.q('SELECT id FROM offers WHERE shop=$1', ['Deletion Test Shop'])).length, 0);
    assert.equal((await db.q('SELECT count(*)::int AS n FROM sessions'))[0].n, 1); // Admin session remains.
  } finally {
    app.closeAllConnections();
    await new Promise(resolve => app.close(resolve));
    await db.close();
  }
});
