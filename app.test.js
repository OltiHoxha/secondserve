import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { createHandler } from './app.js';
import { createServer } from './server.js';

function cookieHeader(response) {
  return response.headers.getSetCookie?.() || [response.headers.get('set-cookie') || ''];
}
function cookieValue(response, name) {
  return cookieHeader(response).map(value => value.split(';', 1)[0]).find(value => value.startsWith(name + '=')) || '';
}
function cookiePair(response) {
  return ['resqo_session', 'resqo_device'].map(name => cookieValue(response, name)).filter(Boolean).join('; ');
}
function deviceCookie(response) {
  return cookieValue(response, 'resqo_device');
}
function sessionCookie(response) {
  return cookieValue(response, 'resqo_session');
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
    const publicShopDirectory = await fetch(base + 'shops');
    assert.equal(publicShopDirectory.status, 200);
    const directoryShops = (await publicShopDirectory.json()).shops;
    assert.ok(directoryShops.some(shop => shop.name === 'Furra' && shop.address === 'Rr. B 1'));
    assert.equal(Object.hasOwn(directoryShops[0], 'password_hash'), false);
    const hostileShopName = "Shop'); DROP TABLE offers; --";
    assert.equal((await post('createShop', { name: hostileShopName, password: shopPassword, country: 'XK', city: 'Pristina', address: 'Test 2' }, adminCookie)).status, 200);
    assert.equal((await db.q('SELECT name FROM shop_accounts WHERE name=$1', [hostileShopName]))[0].name, hostileShopName);
    assert.equal((await db.q('SELECT count(*)::int AS n FROM offers'))[0].n, 0);

    const shopLogin = await post('login', { role: 'shop', name: 'Furra', password: shopPassword });
    assert.equal(shopLogin.status, 200);
    assert.equal((await shopLogin.json()).verificationRequired, undefined);
    const shopCookie = sessionCookie(shopLogin);
    assert.ok(shopCookie.startsWith('resqo_session='));

    const listing = { title: 'Bread', about: 'Fresh.', allergens: 'gluten', price: '2', originalPrice: '3', count: '2', minutes: '20' };
    assert.equal((await post('publish', { ...listing, originalPrice: '' }, shopCookie)).status, 400);
    assert.equal((await post('publish', { ...listing, originalPrice: '2' }, shopCookie)).status, 400);
    assert.equal((await post('publish', { ...listing, originalPrice: '1.50' }, shopCookie)).status, 400);
    assert.equal((await post('publish', listing, shopCookie)).status, 200);
    assert.equal((await post('deleteMyOffer', { id: 1 }, shopCookie)).status, 200);
    assert.equal((await post('publish', listing, shopCookie)).status, 200);
    const clothing = { itemType: 'clothing', itemCondition: 'defective', conditionNotes: 'Small tear on sleeve', title: 'Jacket', about: 'Warm jacket with disclosed defect.', price: '8', originalPrice: '20', count: '1', minutes: '60' };
    assert.equal((await post('publish', clothing, shopCookie)).status, 200);
    const publicOffers = await (await fetch(base + 'offers')).json();
    assert.ok(publicOffers.offers.some(offer => offer.title === 'Jacket' && offer.item_type === 'clothing' && offer.item_condition === 'defective' && offer.condition_notes === 'Small tear on sleeve'));
    assert.equal((await post('reserve', { id: 2 })).status, 401);

    assert.equal((await post('registerCustomer', { email: 'bad@example.com', password: 'short7!', confirmPassword: 'short7!' })).status, 400);
    assert.equal((await post('registerCustomer', { email: 'mismatch@example.com', password: customerPassword, confirmPassword: 'DifferentPass123!' })).status, 400);
    const registered = await post('registerCustomer', { name: 'Test Customer', email: 'test@example.com', password: customerPassword, confirmPassword: customerPassword });
    assert.equal(registered.status, 200);
    assert.equal((await registered.json()).verificationRequired, true);
    const registrationCode = emailPayload.text.match(/\b\d{6}\b/)[0];
    const verified = await post('verifyCustomerRegistration', { email: 'test@example.com', code: registrationCode });
    assert.equal(verified.status, 200);
    const customerCookie = sessionCookie(verified);
    assert.equal((await post('reserve', { id: 2, timeZone: 'America/New_York' }, customerCookie)).status, 200);
    assert.equal((await post('reserve', { id: 2, timeZone: 'America/New_York' }, customerCookie)).status, 409);
    assert.equal((await post('reserve', { id: 3, timeZone: 'America/New_York' }, customerCookie)).status, 200);
    const bothReservations = await (await post('customerReservations', {}, customerCookie)).json();
    assert.equal(bothReservations.reservations.length, 2);
    const jacketCode = bothReservations.reservations.find(item => item.title === 'Jacket').code;
    const jacketStock = (await db.q('SELECT total_count,collected_count,left_count FROM offers WHERE id=3'))[0];
    assert.equal(jacketStock.total_count, 1);
    assert.equal(jacketStock.collected_count, 0);
    assert.equal(jacketStock.left_count, 0);
    const jacketPickup = await post('collect', { code: jacketCode }, shopCookie);
    assert.equal(jacketPickup.status, 200);
    assert.equal((await jacketPickup.json()).listingRemoved, true);
    assert.equal((await db.q('SELECT id FROM offers WHERE id=3')).length, 0);
    assert.equal((await db.q('SELECT code FROM claims WHERE code=$1',[jacketCode])).length, 0);
    const customerReservations = await post('customerReservations', {}, customerCookie);
    assert.equal(customerReservations.status, 200);
    assert.equal((await customerReservations.json()).reservations.length, 1);

    await db.q("UPDATE claims SET expires_at=now()-interval '1 second' WHERE offer=2 AND customer_id=(SELECT id FROM customer_accounts WHERE email=$1)",['test@example.com']);
    await post('customerReservations', {}, customerCookie);
    assert.equal((await db.q('SELECT left_count FROM offers WHERE id=2'))[0].left_count, 2);
    assert.equal((await post('reserve', { id: 2, timeZone: 'America/New_York' }, customerCookie)).status, 200);
    await db.q("UPDATE claims SET expires_at=now()-interval '1 second' WHERE offer=2 AND customer_id=(SELECT id FROM customer_accounts WHERE email=$1)",['test@example.com']);
    await post('customerReservations', {}, customerCookie);
    assert.equal((await db.q("SELECT count(*)::int AS n FROM customer_no_shows WHERE customer_id=(SELECT id FROM customer_accounts WHERE email=$1)",['test@example.com']))[0].n, 2);
    const suspendedReservation = await post('reserve', { id: 2, timeZone: 'America/New_York' }, customerCookie);
    assert.equal(suspendedReservation.status, 423);
    assert.match((await suspendedReservation.json()).message,/pezulluar/);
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
    for (const offer of offers) {
      assert.equal((await post('deleteOffer', { id: offer.id }, shopCookie)).status, 401);
      assert.equal((await post('deleteOffer', { id: offer.id }, adminCookie)).status, 200);
    }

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
      name: 'Deletion Test Shop', password: 'ShopPassword123!',
      country: 'XK', city: 'Pristina', address: 'Test Street 1'
    }, adminCookie)).status, 200);
    const shopLogin = await loginAndVerify({ role: 'shop', name: 'Deletion Test Shop', password: 'ShopPassword123!' });
    assert.equal(shopLogin.status, 200);
    const shopCookie = sessionCookie(shopLogin);

    assert.equal((await post('publish', {
      title: 'Test bread', about: 'Fresh bread', allergens: 'gluten',
      price: '1', originalPrice: '2', count: '2', minutes: '60'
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

    assert.equal((await post('reserve', { id: 1, timeZone: 'Europe/Berlin' }, customerCookie)).status, 200);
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
