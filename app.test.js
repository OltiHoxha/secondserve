import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { createHandler } from './app.js';
import { createServer } from './server.js';

function cookieHeader(response) {
  return response.headers.getSetCookie?.().join('; ') || response.headers.get('set-cookie') || '';
}
function cookiePair(response) {
  const header = cookieHeader(response);
  return ['resqo_session', 'resqo_device'].map(name => header.match(new RegExp(name + '=[^;,\\s]+'))?.[0]).filter(Boolean).join('; ');
}
function deviceCookie(response) {
  return cookieHeader(response).match(/resqo_device=[^;,\\s]+/)?.[0] || '';
}
function sessionCookie(response) {
  return cookieHeader(response).match(/resqo_session=[^;,\\s]+/)?.[0] || '';
}

test('email verification protects customer, shop and admin logins; remembered devices expire and can be revoked', async () => {
  const adminPassword = 'a'.repeat(32);
  const shopPassword = 's'.repeat(16);
  const customerPassword = 'CustomerPass123!';
  const db = await openDb('', null);
  let emailPayload;
  const app = createServer(createHandler(db, {
    adminPassword,
    customerPasswordSecret: 'c'.repeat(64),
    smtpUser: 'admin@example.com',
    smtpPass: 'app-password',
    smtpFrom: 'Resqo <admin@example.com>',
    sendEmailFn: async payload => { emailPayload = payload; }
  })).listen(0);
  await new Promise(resolve => app.once('listening', resolve));
  const base = 'http://127.0.0.1:' + app.address().port + '/api/';
  const post = (action, body, cookie = '') => fetch(base + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body)
  });
  const loginAndVerify = async (body, rememberDevice = false, cookie = '') => {
    const started = await post('login', body, cookie);
    if (started.status !== 200) return started;
    const data = await started.json();
    if (!data.verificationRequired) return started;
    assert.ok(data.challengeId);
    assert.match(emailPayload.text, /login verification code/);
    const code = emailPayload.text.match(/\b\d{6}\b/)[0];
    return post('verifyLogin', { challengeId: data.challengeId, code, rememberDevice }, cookie);
  };
  try {
    assert.equal((await post('publish', {})).status, 401);

    const adminChallenge = await post('login', { role: 'admin', password: adminPassword });
    assert.equal(adminChallenge.status, 200);
    const adminChallengeData = await adminChallenge.json();
    assert.equal(adminChallengeData.verificationRequired, true);
    const adminCode = emailPayload.text.match(/\b\d{6}\b/)[0];
    const admin = await post('verifyLogin', { challengeId: adminChallengeData.challengeId, code: adminCode, rememberDevice: true });
    assert.equal(admin.status, 200);
    const adminCookie = cookiePair(admin);
    const adminDevice = deviceCookie(admin);
    assert.ok(adminCookie.includes('resqo_session='));
    assert.ok(adminDevice);

    const created = await post('createShop', {
      name: 'Furra', email: 'furra@example.com', password: shopPassword,
      country: 'XK', city: 'Pristina', address: 'Rr. B 1'
    }, adminCookie);
    assert.equal(created.status, 200);

    const shopChallenge = await post('login', { role: 'shop', name: 'Furra', password: shopPassword });
    assert.equal(shopChallenge.status, 200);
    const shopChallengeData = await shopChallenge.json();
    assert.equal(shopChallengeData.verificationRequired, true);
    assert.match(emailPayload.to, /furra@example.com/);
    const shopCode = emailPayload.text.match(/\b\d{6}\b/)[0];
    const shop = await post('verifyLogin', { challengeId: shopChallengeData.challengeId, code: shopCode, rememberDevice: true });
    assert.equal(shop.status, 200);
    const shopCookie = cookiePair(shop);
    const shopDevice = deviceCookie(shop);

    // A remembered device skips the email code, but the password is still required.
    const rememberedShopLogin = await post('login', { role: 'shop', name: 'Furra', password: shopPassword }, shopDevice);
    assert.equal(rememberedShopLogin.status, 200);
    assert.equal((await rememberedShopLogin.json()).verificationRequired, undefined);
    const shopSession = cookiePair(rememberedShopLogin);
    assert.ok(shopSession.includes('resqo_session='));

    const listing = { title: 'Bread', about: 'Fresh.', allergens: 'gluten', price: '2', count: '2', minutes: '20' };
    assert.equal((await post('publish', listing, shopCookie)).status, 200);
    assert.equal((await post('reserve', { id: 1 })).status, 401);

    assert.equal((await post('registerCustomer', { email: 'bad@example.com', password: 'short7!', confirmPassword: 'short7!' })).status, 400);
    assert.equal((await post('registerCustomer', { email: 'mismatch@example.com', password: customerPassword, confirmPassword: 'DifferentPass123!' })).status, 400);
    const registered = await post('registerCustomer', { name: 'Test Customer', email: 'test@example.com', password: customerPassword, confirmPassword: customerPassword });
    assert.equal(registered.status, 200);
    assert.equal((await registered.json()).verificationRequired, true);
    const registrationCode = emailPayload.text.match(/\b\d{6}\b/)[0];
    const verified = await post('verifyCustomerRegistration', { email: 'test@example.com', code: registrationCode });
    assert.equal(verified.status, 200);
    const customerCookie = sessionCookie(verified);
    console.log('registration session debug', { customerCookie, cookies: cookieHeader(verified), sessions: await db.q('SELECT role,mfa_verified FROM sessions') });
    assert.equal((await post('reserve', { id: 1 }, customerCookie)).status, 200);
    assert.equal((await post('reserve', { id: 1 }, customerCookie)).status, 409);
    const customerReservations = await post('customerReservations', {}, customerCookie);
    assert.equal(customerReservations.status, 200);
    assert.equal((await customerReservations.json()).reservations.length, 1);
    assert.equal((await post('registerCustomer', { name: 'Another Customer', email: 'another@example.com', password: customerPassword, confirmPassword: customerPassword })).status, 422);

    assert.equal((await post('login', { role: 'customer', email: 'TEST@example.com', password: 'customerpass123!' })).status, 401);
    const customerChallenge = await post('login', { role: 'customer', email: 'TEST@example.com', password: customerPassword });
    assert.equal(customerChallenge.status, 200);
    const customerChallengeData = await customerChallenge.json();
    assert.equal(customerChallengeData.verificationRequired, true);
    const customerCode = emailPayload.text.match(/\b\d{6}\b/)[0];
    assert.equal((await post('verifyLogin', { challengeId: customerChallengeData.challengeId, code: '000000' })).status, 401);
    const customerLogin = await post('verifyLogin', { challengeId: customerChallengeData.challengeId, code: customerCode, rememberDevice: true });
    assert.equal(customerLogin.status, 200);
    const customerLoginCookie = cookiePair(customerLogin);
    const customerDevice = deviceCookie(customerLogin);

    // Reusing the same one-time challenge must fail.
    assert.equal((await post('verifyLogin', { challengeId: customerChallengeData.challengeId, code: customerCode })).status, 401);
    const rememberedCustomer = await post('login', { role: 'customer', email: 'test@example.com', password: customerPassword }, customerDevice);
    assert.equal(rememberedCustomer.status, 200);
    assert.equal((await rememberedCustomer.json()).verificationRequired, undefined);
    assert.equal((await post('forgetDevices', {}, customerLoginCookie)).status, 200);
    const afterRevocation = await post('login', { role: 'customer', email: 'test@example.com', password: customerPassword }, customerDevice);
    assert.equal(afterRevocation.status, 200);
    assert.equal((await afterRevocation.json()).verificationRequired, true);

    assert.equal((await post('requestPasswordReset', { email: 'test@example.com' })).status, 200);
    const resetCode = emailPayload.text.match(/\b\d{6}\b/)[0];
    assert.equal((await post('verifyPasswordResetCode', { email: 'test@example.com', code: resetCode })).status, 200);
    assert.equal((await post('resetCustomerPassword', { email: 'test@example.com', code: resetCode, password: customerPassword, confirmPassword: customerPassword })).status, 422);
    const newPassword = 'NewCustomerPass456!';
    assert.equal((await post('resetCustomerPassword', { email: 'test@example.com', code: resetCode, password: newPassword, confirmPassword: newPassword })).status, 200);
    assert.equal((await post('customerReservations', {}, customerLoginCookie)).status, 401);
    assert.equal((await post('login', { role: 'customer', email: 'test@example.com', password: customerPassword })).status, 401);

    // Password changes revoke all remembered devices, so a fresh code is required.
    const newCustomerChallenge = await post('login', { role: 'customer', email: 'test@example.com', password: newPassword }, customerDevice);
    assert.equal(newCustomerChallenge.status, 200);
    assert.equal((await newCustomerChallenge.json()).verificationRequired, true);

    assert.equal((await post('forgetDevices', {}, customerLoginCookie)).status, 401); // Old session was revoked by password reset.
    assert.equal((await post('adminOffers', {}, shopCookie)).status, 401);
    assert.equal((await post('adminOffers', {}, adminCookie)).status, 200);
    const offers = (await (await post('adminOffers', {}, adminCookie)).json()).offers;
    assert.equal(offers.length, 1);
    assert.equal((await post('deleteOffer', { id: offers[0].id }, shopCookie)).status, 401);
    assert.equal((await post('deleteOffer', { id: offers[0].id }, adminCookie)).status, 200);
    assert.equal((await post('setShopEmail', { id: 1, email: 'new-furra@example.com' }, adminCookie)).status, 200);

    const crossSite = await fetch(base + 'me', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://attacker.example' }, body: '{}' });
    assert.equal(crossSite.status, 403);
    for (let i = 0; i < 5; i++) assert.equal((await post('login', { role: 'admin', password: 'wrong-admin-password-123' })).status, 401);
    assert.equal((await post('login', { role: 'admin', password: 'wrong-admin-password-123' })).status, 429);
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
    smtpUser: 'admin@example.com',
    smtpPass: 'app-password',
    smtpFrom: 'Resqo <admin@example.com>',
    sendEmailFn: async payload => { emailPayload = payload; }
  })).listen(0);
  await new Promise(resolve => app.once('listening', resolve));
  const base = 'http://127.0.0.1:' + app.address().port + '/api/';
  const post = (action, body, cookie = '') => fetch(base + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body)
  });
  const loginAndVerify = async (body, rememberDevice = false) => {
    const started = await post('login', body);
    const data = await started.json();
    if (!data.verificationRequired) return started;
    const code = emailPayload.text.match(/\b\d{6}\b/)[0];
    return post('verifyLogin', { challengeId: data.challengeId, code, rememberDevice });
  };
  try {
    const admin = await loginAndVerify({ role: 'admin', password: adminPassword }, true);
    assert.equal(admin.status, 200);
    const adminCookie = cookiePair(admin);

    assert.equal((await post('createShop', {
      name: 'Deletion Test Shop', email: 'delete-shop@example.com', password: 'ShopPassword123!',
      country: 'XK', city: 'Pristina', address: 'Test Street 1'
    }, adminCookie)).status, 200);
    const shopLogin = await loginAndVerify({ role: 'shop', name: 'Deletion Test Shop', password: 'ShopPassword123!' });
    assert.equal(shopLogin.status, 200);
    const shopCookie = sessionCookie(shopLogin);

    assert.equal((await post('publish', {
      title: 'Test bread', about: 'Fresh bread', allergens: 'gluten',
      price: '1', count: '2', minutes: '60'
    }, shopCookie)).status, 200);

    assert.equal((await post('registerCustomer', {
      name: 'Deletion Test Customer', email: 'delete-test@example.com',
      password: 'CustomerPassword123!', confirmPassword: 'CustomerPassword123!'
    })).status, 200);
    const registrationCode = emailPayload.text.match(/\b\d{6}\b/)[0];
    const verified = await post('verifyCustomerRegistration', {
      email: 'delete-test@example.com', code: registrationCode
    });
    assert.equal(verified.status, 200);
    const customerCookie = sessionCookie(verified);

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
    assert.equal((await db.q('SELECT count(*)::int AS n FROM sessions'))[0].n, 1);
  } finally {
    app.closeAllConnections();
    await new Promise(resolve => app.close(resolve));
    await db.close();
  }
});
