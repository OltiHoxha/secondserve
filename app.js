import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import { countries } from 'countries-list';
import { sendSmtpEmail } from './smtp.js';
const scryptRaw = promisify(scryptCallback);
let activeScrypt = 0;
const scrypt = async (...args) => {
  if (activeScrypt >= 4) throw 429;
  activeScrypt++;
  try { return await scryptRaw(...args); } finally { activeScrypt--; }
};
const hash = s => createHash('sha256').update(String(s ?? '')).digest();
const text = (v, max) => typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null;
const cookieName = 'resqo_session';
const deviceCookieName = 'resqo_device';
const sessionDays = 7;
const trustedDeviceDays = 30;

function endOfLocalDay(now, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  const parts = Object.fromEntries(formatter.formatToParts(now).map(part => [part.type, part.value]));
  const nextDay = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1));
  const targetWallTime = Date.UTC(nextDay.getUTCFullYear(), nextDay.getUTCMonth(), nextDay.getUTCDate());
  let instant = targetWallTime;
  for (let i = 0; i < 4; i++) {
    const local = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(part => [part.type, part.value]));
    const represented = Date.UTC(Number(local.year), Number(local.month) - 1, Number(local.day), Number(local.hour), Number(local.minute), Number(local.second));
    const correction = represented - instant;
    if (!correction) break;
    instant -= correction;
  }
  return new Date(instant);
}

export function createHandler(db, { adminPassword, adminEmail, customerPasswordSecret, smtpHost, smtpPort, smtpUser, smtpPass, smtpFrom, key, fetchFn = fetch, sendEmailFn = sendSmtpEmail }) {
  const sendMail = (to, subject, code, purpose) => sendEmailFn({ host:smtpHost, port:smtpPort, user:smtpUser, pass:smtpPass, from:smtpFrom, to, subject, text:'Your Resqo ' + purpose + ' code is ' + code + '. It expires in 3 minutes. If you did not request this, ignore this email.', html:'<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#14251b"><h2>' + (purpose === 'email verification' ? 'Verify your Resqo email' : purpose === 'login verification' ? 'Verify your Resqo login' : 'Reset your Resqo password') + '</h2><p>Enter this verification code in Resqo:</p><p style="font-size:32px;font-weight:bold;letter-spacing:8px">' + code + '</p><p>This code expires in 3 minutes.</p><p>If you did not request this, ignore this email.</p></div>' });
  let lastRateLimitCleanup = 0;
  async function expireClaims(customerId = null) {
    await db.q(`WITH expired AS MATERIALIZED (
        SELECT code,offer,customer_id FROM claims
        WHERE expires_at<=now() AND ($1::int IS NULL OR customer_id=$1)
        FOR UPDATE
      ), logged AS (
        INSERT INTO customer_no_shows (claim_code,customer_id)
        SELECT code,customer_id FROM expired WHERE customer_id IS NOT NULL
        ON CONFLICT (claim_code) DO NOTHING RETURNING claim_code
      ), removed AS (
        DELETE FROM claims c USING expired e
        WHERE c.code=e.code AND (SELECT count(*) FROM logged)>=0
        RETURNING c.offer
      ), restored AS (
        UPDATE offers o SET left_count=LEAST(o.total_count-o.collected_count,o.left_count+x.amount)
        FROM (SELECT offer,count(*)::int AS amount FROM removed GROUP BY offer) x
        WHERE o.id=x.offer AND o.deleted_at IS NULL AND o.until>now()
        RETURNING o.id
      )
      SELECT count(*)::int AS expired_count FROM removed`, [customerId]);
  }
  async function limit(who, max, windowSeconds = 600) {
    const bucket = createHmac('sha256', String(customerPasswordSecret || adminPassword || 'resqo-rate-limit-v1')).update(String(who)).digest('hex');
    const window = Math.max(1, Math.min(86400, Number(windowSeconds) || 600));
    const [row] = await db.q(`INSERT INTO rate_limits (who, window_start, hits) VALUES ($1, now(), 1)
      ON CONFLICT (who) DO UPDATE SET
      hits = CASE WHEN rate_limits.window_start <= now() - ($2 * interval '1 second') THEN 1 ELSE rate_limits.hits + 1 END,
      window_start = CASE WHEN rate_limits.window_start <= now() - ($2 * interval '1 second') THEN now() ELSE rate_limits.window_start END
      RETURNING hits`, [bucket, window]);
    if (row.hits > max) throw 429;
    if (Date.now() - lastRateLimitCleanup > 3600000) {
      lastRateLimitCleanup = Date.now();
      const cleanupKey=createHmac('sha256',String(customerPasswordSecret || adminPassword || 'resqo-rate-limit-v1')).update('cleanup-lock').digest('hex');
      const [claim]=await db.q(`INSERT INTO rate_limits (who,window_start,hits) VALUES ($1,now(),1)
        ON CONFLICT (who) DO UPDATE SET window_start=now(),hits=1
        WHERE rate_limits.window_start <= now()-interval '1 hour' RETURNING who`,[cleanupKey]);
      if(claim){
        await db.q("DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'");
        await db.q('DELETE FROM sessions WHERE expires_at < now()');
        await db.q("DELETE FROM pending_customer_registrations WHERE expires_at < now()");
        await db.q("DELETE FROM customer_password_resets WHERE expires_at < now()");
        await db.q("DELETE FROM login_challenges WHERE expires_at < now()");
        await db.q("DELETE FROM trusted_devices WHERE expires_at < now()");
        await expireClaims();
        await db.q("DELETE FROM customer_no_shows WHERE missed_at < now() - interval '30 days'");
        await db.q("DELETE FROM offers WHERE (deleted_at IS NOT NULL OR until < now() - interval '1 day') AND NOT EXISTS (SELECT 1 FROM claims WHERE claims.offer=offers.id)");
      }
    }
  }
  const clientIp = req => {
    const candidate = process.env.VERCEL ? String(req.headers['x-real-ip'] || '') : String(req.socket?.remoteAddress || '');
    return isIP(candidate) ? candidate : 'unknown';
  };
  const getCookieValue = (req, name) => {
    const item=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='));
    if(!item) return null;
    try { return decodeURIComponent(item.slice(name.length+1)); } catch { return null; }
  };
  const getCookie = req => getCookieValue(req, cookieName);
  const getDeviceCookie = req => getCookieValue(req, deviceCookieName);
  const appendCookie = (res, value) => {
    const existing = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', [...(Array.isArray(existing) ? existing : existing ? [existing] : []), value]);
  };
  const adminSessionFingerprint = () => createHmac('sha256', String(customerPasswordSecret || 'resqo-admin-session-v1')).update(String(adminPassword || '')).digest('hex');
  const clearDeviceCookie = res => appendCookie(res, `${deviceCookieName}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
  async function session(req, role) {
    const token = getCookie(req);
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw 401;
    const [row] = await db.q(`SELECT s.role, s.shop_id, s.customer_id, a.name, a.country, a.city, a.address, c.full_name, c.email
      FROM sessions s LEFT JOIN shop_accounts a ON a.id=s.shop_id
      LEFT JOIN customer_accounts c ON c.id=s.customer_id
      WHERE s.token_hash=$1 AND s.expires_at > now() AND s.mfa_verified=true AND ((s.role='admin' AND s.admin_password_hash=$2) OR (s.role='shop' AND a.active=true) OR (s.role='customer' AND c.id IS NOT NULL))`, [hash(token).toString('hex'), adminSessionFingerprint()]);
    if (!row || (role && row.role !== role)) throw 401;
    return row;
  }
  async function issueSession(res, role, shopId = null, customerId = null) {
    if (role === 'customer') await db.q(`DELETE FROM sessions WHERE customer_id=$1 AND token_hash IN (SELECT token_hash FROM sessions WHERE customer_id=$1 ORDER BY created_at DESC OFFSET 4)`, [customerId]);
    else if (role === 'shop') await db.q(`DELETE FROM sessions WHERE shop_id=$1 AND token_hash IN (SELECT token_hash FROM sessions WHERE shop_id=$1 ORDER BY created_at DESC OFFSET 4)`, [shopId]);
    else await db.q(`DELETE FROM sessions WHERE role='admin' AND token_hash IN (SELECT token_hash FROM sessions WHERE role='admin' ORDER BY created_at DESC OFFSET 4)`);
    const token = randomBytes(32).toString('base64url');
    await db.q('INSERT INTO sessions (token_hash, role, shop_id, customer_id, admin_password_hash, mfa_verified, expires_at) VALUES ($1,$2,$3,$4,$5,true,now()+interval \'7 days\')', [hash(token).toString('hex'), role, shopId, customerId, role === 'admin' ? adminSessionFingerprint() : null]);
    appendCookie(res, `${cookieName}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${sessionDays * 86400}`);
  }
  async function issueTrustedDevice(res, role, shopId = null, customerId = null) {
    await db.q('DELETE FROM trusted_devices WHERE expires_at < now()');
    if (role === 'customer') await db.q('DELETE FROM trusted_devices WHERE customer_id=$1 AND token_hash IN (SELECT token_hash FROM trusted_devices WHERE customer_id=$1 ORDER BY created_at DESC OFFSET 9)', [customerId]);
    else if (role === 'shop') await db.q('DELETE FROM trusted_devices WHERE shop_id=$1 AND token_hash IN (SELECT token_hash FROM trusted_devices WHERE shop_id=$1 ORDER BY created_at DESC OFFSET 9)', [shopId]);
    else await db.q("DELETE FROM trusted_devices WHERE role='admin' AND token_hash IN (SELECT token_hash FROM trusted_devices WHERE role='admin' ORDER BY created_at DESC OFFSET 9)");
    const token = randomBytes(32).toString('base64url');
    await db.q("INSERT INTO trusted_devices (token_hash,role,shop_id,customer_id,admin_password_hash,expires_at) VALUES ($1,$2,$3,$4,$5,now()+interval '30 days')", [hash(token).toString('hex'), role, shopId, customerId, role === 'admin' ? adminSessionFingerprint() : null]);
    appendCookie(res, `${deviceCookieName}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${trustedDeviceDays * 86400}`);
  }
  async function hasTrustedDevice(req, role, shopId = null, customerId = null) {
    const token = getDeviceCookie(req);
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
    const [device] = await db.q(`SELECT d.token_hash FROM trusted_devices d
      LEFT JOIN shop_accounts a ON a.id=d.shop_id LEFT JOIN customer_accounts c ON c.id=d.customer_id
      WHERE d.token_hash=$1 AND d.role=$2 AND d.expires_at>now()
      AND ((d.role='admin' AND d.admin_password_hash=$3)
        OR (d.role='shop' AND d.shop_id=$4 AND a.active=true)
        OR (d.role='customer' AND d.customer_id=$5 AND c.id IS NOT NULL))`,
      [hash(token).toString('hex'), role, adminSessionFingerprint(), shopId, customerId]);
    if (!device) return false;
    await db.q('UPDATE trusted_devices SET last_used_at=now() WHERE token_hash=$1', [device.token_hash]);
    return true;
  }
  const clearSession = res => appendCookie(res, `${cookieName}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
  async function startLoginVerification(ip, role, email, shopId = null, customerId = null) {
    if (!customerPasswordSecret || customerPasswordSecret.length < 32 || !smtpUser || !smtpPass || !smtpFrom) throw 503;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw 428;
    await limit('login-code-ip:' + ip, 10, 600);
    await limit('login-code-account:' + role + ':' + (customerId || shopId || 'admin'), 5, 600);
    const code = String(randomInt(100000, 1000000));
    const challengeId = randomBytes(32).toString('base64url');
    const codeHash = createHmac('sha256', customerPasswordSecret).update('login:' + role + ':' + code).digest('hex');
    const challengeHash = hash(challengeId).toString('hex');
    await db.q("INSERT INTO login_challenges (challenge_hash,role,shop_id,customer_id,code_hash,expires_at,attempts) VALUES ($1,$2,$3,$4,$5,now()+interval '3 minutes',0)", [challengeHash, role, shopId, customerId, codeHash]);
    try { await sendMail(email, 'Your Resqo login verification code', code, 'login verification'); }
    catch (error) {
      await db.q('DELETE FROM login_challenges WHERE challenge_hash=$1', [challengeHash]);
      console.error('SMTP login verification delivery failed:', error.message);
      throw 502;
    }
    const [local, domain] = email.split('@');
    return { verificationRequired:true, challengeId, emailHint:local.slice(0,1) + '•••@' + domain };
  }
  async function finishLogin(req, res, role, shopId = null, customerId = null, rememberDevice = false) {
    if (rememberDevice) await issueTrustedDevice(res, role, shopId, customerId);
    await issueSession(res, role, shopId, customerId);
  }
  async function verifyPassword(password, encoded) {
    const [salt, expected] = String(encoded).split(':');
    if (!/^[a-f0-9]{32}$/i.test(salt || '') || !/^[a-f0-9]{128}$/i.test(expected || '')) return false;
    const actual = await scrypt(String(password), salt, 64);
    return timingSafeEqual(actual, Buffer.from(expected, 'hex'));
  }
  const customerPasswordFingerprint = password => createHmac('sha256', customerPasswordSecret).update(password).digest('hex');
  const passwordHash = async password => {
    const salt = randomBytes(16).toString('hex');
    return salt + ':' + (await scrypt(password, salt, 64)).toString('hex');
  };
  const routes = {
    login: async (b, ip, req, res) => {
      await limit('login:' + ip, 20, 600);
      if (!['admin','customer','shop'].includes(b.role)) throw 400;
      if (b.role === 'admin') {
        if (!adminPassword || adminPassword.length < 16) throw 503;
        const supplied = String(b.password ?? '');
        if (supplied.length > 200 || supplied.length < 16 || !timingSafeEqual(hash(supplied), hash(adminPassword))) { await limit('bad-admin:' + ip, 5, 600); throw 401; }
        const email = text(adminEmail || smtpUser, 254)?.toLowerCase();
        if (await hasTrustedDevice(req, 'admin')) { await issueSession(res, 'admin'); return { role:'admin' }; }
        return startLoginVerification(ip, 'admin', email);
      }
      if (b.role === 'customer') {
        const email = text(b.email, 254)?.toLowerCase();
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 200) throw 400;
        await limit('customer-login-email:' + email, 10, 600);
        const [account] = await db.q('SELECT id, email, full_name, password_hash FROM customer_accounts WHERE lower(email)=lower($1)', [email]);
        if (!account || !(await verifyPassword(b.password, account.password_hash))) { await limit('bad-customer-login:' + ip, 5, 600); throw 401; }
        if (await hasTrustedDevice(req, 'customer', null, account.id)) { await issueSession(res, 'customer', null, account.id); return { role:'customer', customer:{ email:account.email, name:account.full_name || account.email.split('@')[0] } }; }
        return startLoginVerification(ip, 'customer', account.email, null, account.id);
      }
      const username = text(b.name, 60);
      if (!username || typeof b.password !== 'string' || b.password.length < 12 || b.password.length > 200) throw 400;
      await limit('shop-login-name:' + username.toLowerCase(), 10, 600);
      const [account] = await db.q('SELECT id, password_hash FROM shop_accounts WHERE lower(name)=lower($1) AND active=true', [username]);
      if (!account || !(await verifyPassword(b.password, account.password_hash))) { await limit('bad-shop-login:' + ip, 5, 600); throw 401; }
      await issueSession(res, 'shop', account.id);
      return { role:'shop' };
    },
    verifyLogin: async (b, ip, req, res) => {
      await limit('login-verify-ip:' + ip, 10, 600);
      const challengeId = typeof b.challengeId === 'string' ? b.challengeId : '';
      const code = typeof b.code === 'string' ? b.code.trim() : '';
      if (!/^[A-Za-z0-9_-]{43}$/.test(challengeId) || !/^\d{6}$/.test(code)) throw 400;
      const challengeHash = hash(challengeId).toString('hex');
      const [challenge] = await db.q('SELECT role,shop_id,customer_id,code_hash FROM login_challenges WHERE challenge_hash=$1 AND expires_at>now() AND attempts<5', [challengeHash]);
      if (!challenge) throw 401;
      const supplied = createHmac('sha256', customerPasswordSecret).update('login:' + challenge.role + ':' + code).digest('hex');
      const expected = Buffer.from(challenge.code_hash, 'hex'), actual = Buffer.from(supplied, 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        await db.q('UPDATE login_challenges SET attempts=LEAST(attempts+1,5) WHERE challenge_hash=$1 AND attempts<5', [challengeHash]);
        throw 401;
      }
      const [consumed] = await db.q('DELETE FROM login_challenges WHERE challenge_hash=$1 AND code_hash=$2 AND expires_at>now() AND attempts<5 RETURNING role,shop_id,customer_id', [challengeHash, challenge.code_hash]);
      if (!consumed) throw 401;
      if (consumed.role === 'shop') {
        const [active] = await db.q('SELECT id FROM shop_accounts WHERE id=$1 AND active=true', [consumed.shop_id]);
        if (!active) throw 401;
      } else if (consumed.role === 'customer') {
        const [active] = await db.q('SELECT id FROM customer_accounts WHERE id=$1', [consumed.customer_id]);
        if (!active) throw 401;
      } else if (!adminPassword || adminPassword.length < 16) throw 503;
      await finishLogin(req, res, consumed.role, consumed.shop_id, consumed.customer_id, b.rememberDevice === true);
      if (consumed.role === 'customer') {
        const [account] = await db.q('SELECT email,full_name FROM customer_accounts WHERE id=$1', [consumed.customer_id]);
        return { role:'customer', customer:{ email:account.email, name:account.full_name || account.email.split('@')[0] } };
      }
      return { role:consumed.role };
    },
    forgetDevices: async (b, ip, req, res) => {
      const account = await session(req);
      if (account.role === 'customer') await db.q('DELETE FROM trusted_devices WHERE customer_id=$1', [account.customer_id]);
      else if (account.role === 'shop') await db.q('DELETE FROM trusted_devices WHERE shop_id=$1', [account.shop_id]);
      else await db.q("DELETE FROM trusted_devices WHERE role='admin'");
      clearDeviceCookie(res);
      return { revoked:true };
    },
    registerCustomer: async (b, ip) => {
      await limit('customer-register:' + ip, 5, 600);
      if (!customerPasswordSecret || customerPasswordSecret.length < 32 || !smtpUser || !smtpPass || !smtpFrom) throw 503;
      const name = text(b.name, 80), email = text(b.email, 254)?.toLowerCase();
      if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 200 || b.password !== b.confirmPassword) throw 400;
      await limit('customer-register-email:' + email, 3, 3600);
      const fingerprint = customerPasswordFingerprint(b.password);
      const [existing] = await db.q('SELECT id FROM customer_accounts WHERE lower(email)=lower($1)', [email]);
      if (existing) throw 409;
      const [samePassword] = await db.q('SELECT id FROM customer_accounts WHERE password_fingerprint=$1', [fingerprint]);
      if (samePassword) throw 422;
      const code = String(randomInt(100000, 1000000));
      const codeHash = createHmac('sha256', customerPasswordSecret).update('registration:' + code).digest('hex');
      const pending = await db.q("INSERT INTO pending_customer_registrations (email,full_name,password_hash,password_fingerprint,code_hash,expires_at,last_sent_at,attempts) VALUES ($1,$2,$3,$4,$5,now()+interval '3 minutes',now(),0) ON CONFLICT (email) DO UPDATE SET full_name=EXCLUDED.full_name,password_hash=EXCLUDED.password_hash,password_fingerprint=EXCLUDED.password_fingerprint,code_hash=EXCLUDED.code_hash,expires_at=EXCLUDED.expires_at,last_sent_at=now(),attempts=0 WHERE pending_customer_registrations.last_sent_at <= now()-interval '30 seconds' RETURNING email", [email,name,await passwordHash(b.password),fingerprint,codeHash]);
      if (!pending.length) throw 429;
      try { await sendMail(email, 'Verify your Resqo email', code, 'email verification'); }
      catch (error) { await db.q('DELETE FROM pending_customer_registrations WHERE email=$1 AND code_hash=$2',[email,codeHash]); console.error('SMTP verification delivery failed:',error.message); throw 502; }
      return { verificationRequired:true, email };
    },
    verifyCustomerRegistration: async (b, ip, req, res) => {
      await limit('customer-verify:' + ip, 10, 600);
      if (!customerPasswordSecret || customerPasswordSecret.length < 32) throw 503;
      const email=text(b.email,254)?.toLowerCase(), code=typeof b.code==='string'?b.code.trim():'';
      if (!email || !/^\d{6}$/.test(code)) throw 400;
      const [pending]=await db.q('SELECT full_name,password_hash,password_fingerprint,code_hash FROM pending_customer_registrations WHERE email=$1 AND expires_at>now() AND attempts<5',[email]);
      if (!pending) throw 401;
      const supplied=createHmac('sha256',customerPasswordSecret).update('registration:'+code).digest('hex');
      const expected=Buffer.from(pending.code_hash,'hex'),actual=Buffer.from(supplied,'hex');
      if(expected.length!==actual.length||!timingSafeEqual(expected,actual)){await db.q('UPDATE pending_customer_registrations SET attempts=LEAST(attempts+1,5) WHERE email=$1 AND attempts<5',[email]);throw 401;}
      const [created]=await db.q("WITH pending AS (DELETE FROM pending_customer_registrations WHERE email=$1 AND code_hash=$2 AND expires_at>now() AND attempts<5 RETURNING email,full_name,password_hash,password_fingerprint) INSERT INTO customer_accounts (email,full_name,password_hash,password_fingerprint) SELECT email,full_name,password_hash,password_fingerprint FROM pending RETURNING id",[email,pending.code_hash]);
      if(!created) throw 401;
      await issueSession(res,'customer',null,created.id);
      return {role:'customer',customer:{email,name:pending.full_name}};
    },
    requestPasswordReset: async (b, ip) => {
      await limit('password-reset-request:' + ip, 10, 600);
      if (!customerPasswordSecret || customerPasswordSecret.length < 32 || !smtpUser || !smtpPass || !smtpFrom) throw 503;
      const email = text(b.email, 254)?.toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw 400;
      await limit('password-reset-email:' + email, 3, 3600);
      const [account] = await db.q('SELECT id FROM customer_accounts WHERE lower(email)=lower($1)', [email]);
      if (!account) return { message: 'If an account exists for that email, a verification code will be sent.' };
      const code = String(randomInt(100000, 1000000));
      const codeHash = createHmac('sha256', customerPasswordSecret).update('password-reset:' + code).digest('hex');
      const [slot] = await db.q(`INSERT INTO customer_password_resets (email,code_hash,expires_at,last_sent_at,attempts)
        VALUES ($1,$2,now()+interval '3 minutes',now(),0)
        ON CONFLICT (email) DO UPDATE SET code_hash=EXCLUDED.code_hash,expires_at=EXCLUDED.expires_at,last_sent_at=now(),attempts=0
        WHERE customer_password_resets.last_sent_at <= now()-interval '30 seconds'
        RETURNING email`, [email, codeHash]);
      if (!slot) throw 429;
      try { await sendMail(email, 'Your Resqo password reset code', code, 'password reset'); }
      catch (error) {
        await db.q('DELETE FROM customer_password_resets WHERE email=$1 AND code_hash=$2', [email, codeHash]);
        console.error('SMTP password reset delivery failed:', error.message);
        throw 502;
      }
      return { message: 'If an account exists for that email, a verification code will be sent.' };
    },
    verifyPasswordResetCode: async (b, ip) => {
      await limit('password-reset-code:' + ip, 10, 600);
      if (!customerPasswordSecret || customerPasswordSecret.length < 32) throw 503;
      const email=text(b.email,254)?.toLowerCase(), code=typeof b.code==='string'?b.code.trim():'';
      if(!email||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!/^\d{6}$/.test(code)) throw 400;
      const [reset]=await db.q('SELECT code_hash FROM customer_password_resets WHERE email=$1 AND expires_at>now() AND attempts<5',[email]);
      if(!reset) throw 401;
      const supplied=createHmac('sha256',customerPasswordSecret).update('password-reset:'+code).digest('hex');
      const expected=Buffer.from(reset.code_hash,'hex'),actual=Buffer.from(supplied,'hex');
      if(expected.length!==actual.length||!timingSafeEqual(expected,actual)){
        await db.q('UPDATE customer_password_resets SET attempts=LEAST(attempts+1,5) WHERE email=$1 AND attempts<5',[email]);
        throw 401;
      }
      return {verified:true};
    },
    resetCustomerPassword: async (b, ip) => {
      await limit('password-reset-complete:' + ip, 5, 600);
      if (!customerPasswordSecret || customerPasswordSecret.length < 32) throw 503;
      const email = text(b.email, 254)?.toLowerCase();
      const code = typeof b.code === 'string' ? b.code.trim() : '';
      const password = b.password;
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code) || typeof password !== 'string' || password.length < 8 || password.length > 200 || password !== b.confirmPassword) throw 400;
      const [reset] = await db.q('SELECT code_hash FROM customer_password_resets WHERE email=$1 AND expires_at>now() AND attempts<5', [email]);
      if (!reset) throw 401;
      const suppliedHash = createHmac('sha256', customerPasswordSecret).update('password-reset:' + code).digest('hex');
      const expected = Buffer.from(reset.code_hash, 'hex'), actual = Buffer.from(suppliedHash, 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        await db.q('UPDATE customer_password_resets SET attempts=LEAST(attempts+1,5) WHERE email=$1 AND attempts<5', [email]);
        throw 401;
      }
      const fingerprint = customerPasswordFingerprint(password);
      const [samePassword] = await db.q('SELECT id FROM customer_accounts WHERE password_fingerprint=$1', [fingerprint]);
      if (samePassword) throw 422;
      const [changed] = await db.q(`WITH valid AS (
          DELETE FROM customer_password_resets WHERE email=$1 AND code_hash=$2 AND expires_at>now() AND attempts<5 RETURNING email
        )
        UPDATE customer_accounts SET password_hash=$3,password_fingerprint=$4
        WHERE lower(email)=lower((SELECT email FROM valid)) RETURNING id`,
        [email, reset.code_hash, await passwordHash(password), fingerprint]);
      if (!changed) throw 401;
      await db.q('DELETE FROM sessions WHERE customer_id=$1', [changed.id]);
      await db.q('DELETE FROM trusted_devices WHERE customer_id=$1', [changed.id]);
      return { message: 'Password changed. Please log in with your new password.' };
    },
    logout: async (b, ip, req, res) => {
      const token = getCookie(req);
      if (token) await db.q('DELETE FROM sessions WHERE token_hash=$1', [hash(token).toString('hex')]);
      clearSession(res); return {};
    },
    deleteCustomerAccount: async (b, ip, req, res) => {
      const account = await session(req, 'customer');
      await limit('customer-delete-account:' + account.customer_id, 3, 3600);
      const [deleted] = await db.q(`WITH target AS MATERIALIZED (
          SELECT id, email FROM customer_accounts WHERE id=$1 FOR UPDATE
        ), removed_claims AS (
          DELETE FROM claims c USING target t WHERE c.customer_id=t.id
          RETURNING c.offer, c.collected
        ), restored AS (
          UPDATE offers o SET left_count=o.left_count+x.amount
          FROM (SELECT offer, count(*)::int AS amount FROM removed_claims WHERE collected=false GROUP BY offer) x
          WHERE o.id=x.offer AND o.until>now()
          RETURNING o.id
        ), removed_resets AS (
          DELETE FROM customer_password_resets WHERE email=(SELECT email FROM target) RETURNING email
        ), removed_pending AS (
          DELETE FROM pending_customer_registrations WHERE email=(SELECT email FROM target) RETURNING email
        ), removed_sessions AS (
          DELETE FROM sessions WHERE customer_id=$1 RETURNING token_hash
        ), removed_account AS (
          DELETE FROM customer_accounts WHERE id=$1 AND (SELECT count(*) FROM restored)>=0 AND (SELECT count(*) FROM removed_resets)>=0 AND (SELECT count(*) FROM removed_pending)>=0 AND (SELECT count(*) FROM removed_sessions)>=0 RETURNING id
        )
        SELECT id FROM removed_account`, [account.customer_id]);
      if (!deleted) throw 404;
      clearSession(res);
      return { deleted: true };
    },
    deleteShopAccount: async (b, ip, req, res) => {
      const account = await session(req, 'shop');
      await limit('shop-delete-account:' + account.shop_id, 3, 3600);
      const [deleted] = await db.q(`WITH target AS MATERIALIZED (
          SELECT id, name FROM shop_accounts WHERE id=$1 FOR UPDATE
        ), removed_claims AS (
          DELETE FROM claims WHERE offer IN (SELECT id FROM offers WHERE shop=(SELECT name FROM target))
          RETURNING offer
        ), removed_offers AS (
          DELETE FROM offers WHERE shop=(SELECT name FROM target) AND (SELECT count(*) FROM removed_claims)>=0 RETURNING id
        ), removed_sessions AS (
          DELETE FROM sessions WHERE shop_id=$1 RETURNING token_hash
        ), removed_account AS (
          DELETE FROM shop_accounts WHERE id=$1 AND (SELECT count(*) FROM removed_offers)>=0 AND (SELECT count(*) FROM removed_sessions)>=0 RETURNING id
        )
        SELECT id FROM removed_account`, [account.shop_id]);
      if (!deleted) throw 404;
      clearSession(res);
      return { deleted: true };
    },
    me: async (b, ip, req) => {
      try { const s = await session(req); return { role: s.role, shop: s.role === 'shop' ? { name: s.name, country: s.country, city: s.city, address: s.address } : null, customer: s.role === 'customer' && s.email ? { email: s.email, name: s.full_name || s.email.split('@')[0] } : null }; }
      catch { return { role: null }; }
    },
    createShop: async (b, ip, req) => {
      await session(req, 'admin');
      await limit('create-shop:' + ip, 20, 600);
      const name=text(b.name,60), country='XK', city=text(b.city,100), address=text(b.address,120);
      if (!name || b.country!=='XK' || !city || !address || typeof b.password!=='string' || b.password.length<12 || b.password.length>200) throw 400;
      const [existing]=await db.q('SELECT id FROM shop_accounts WHERE lower(name)=lower($1)',[name]);
      if(existing) throw 409;
      await db.q('INSERT INTO shop_accounts (name,password_hash,country,city,address) VALUES ($1,$2,$3,$4,$5)',[name,await passwordHash(b.password),country,city,address]);
      return {};
    },
    adminShops: async (b, ip, req) => {
      await session(req,'admin');
      await limit('admin-list-shops:' + ip, 60, 600);
      return { shops: await db.q('SELECT id,name,country,city,address,active,created_at FROM shop_accounts WHERE country=$1 ORDER BY name LIMIT 500', ['XK']) };
    },
    setShopActive: async (b, ip, req) => {
      await session(req,'admin');
      await limit('admin-shop-change:' + ip, 30, 600);
      if(!Number.isSafeInteger(Number(b.id)) || Number(b.id)<1 || typeof b.active!=='boolean') throw 400;
      await db.q('UPDATE shop_accounts SET active=$2 WHERE id=$1',[Number(b.id),b.active]);
      if(!b.active) { await db.q('DELETE FROM sessions WHERE shop_id=$1',[Number(b.id)]); await db.q('DELETE FROM trusted_devices WHERE shop_id=$1',[Number(b.id)]); }
      return {};
    },
    setShopPassword: async (b, ip, req) => {
      await session(req,'admin');
      await limit('admin-shop-password:' + ip, 20, 600);
      const id=Number(b.id);
      if(!Number.isSafeInteger(id)||id<1||typeof b.password!=='string'||b.password.length<12||b.password.length>200) throw 400;
      const [updated]=await db.q('UPDATE shop_accounts SET password_hash=$2 WHERE id=$1 RETURNING id',[id,await passwordHash(b.password)]);
      if(!updated) throw 404;
      await db.q('DELETE FROM sessions WHERE shop_id=$1',[id]);
      await db.q('DELETE FROM trusted_devices WHERE shop_id=$1',[id]);
      return {};
    },
    myOffers: async (b, ip, req) => {
      const account = await session(req, 'shop');
      await limit('shop-list-offers:' + account.shop_id, 60, 600);
      return { offers: await db.q('SELECT id,title,item_type,item_condition,condition_notes,price::float,original_price::float,left_count,until FROM offers WHERE shop=$1 AND deleted_at IS NULL ORDER BY until DESC LIMIT 100', [account.name]) };
    },
    deleteMyOffer: async (b, ip, req) => {
      const account = await session(req, 'shop');
      await limit('shop-delete-listing:' + account.shop_id, 30, 600);
      const id = Number(b.id);
      if (!Number.isSafeInteger(id) || id < 1) throw 400;
      const [hidden] = await db.q('UPDATE offers SET deleted_at=COALESCE(deleted_at,now()) WHERE id=$1 AND shop=$2 AND deleted_at IS NULL RETURNING id', [id, account.name]);
      if (!hidden) throw 404;
      return {};
    },
        adminOffers: async (b, ip, req) => {
      await session(req,'admin');
      await limit('admin-list-offers:' + ip, 60, 600);
      return { offers: await db.q('SELECT id,shop,country,city,address,title,item_type,item_condition,condition_notes,price::float,original_price::float,left_count,until FROM offers WHERE country=$1 AND until>now() AND deleted_at IS NULL ORDER BY until DESC LIMIT 500', ['XK']) };
    },
    deleteOffer: async (b, ip, req) => {
      await session(req,'admin');
      await limit('admin-delete-listing:' + ip, 30, 600);
      const id=Number(b.id); if(!Number.isSafeInteger(id)||id<1) throw 400;
      const [hidden]=await db.q('UPDATE offers SET deleted_at=COALESCE(deleted_at,now()) WHERE id=$1 AND deleted_at IS NULL RETURNING id',[id]);
      if(!hidden) throw 404;
      return {};
    },
        customerReservations: async (b, ip, req) => {
      const account = await session(req, 'customer');
      await limit('customer-reservations:' + account.customer_id, 60, 600);
      await expireClaims(account.customer_id);
      await db.q('DELETE FROM offers WHERE deleted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM claims WHERE claims.offer=offers.id)');
      return { reservations: await db.q(`SELECT c.code, c.collected, o.id, o.shop, o.title, o.address, o.city, o.until, c.expires_at, c.time_zone FROM claims c JOIN offers o ON o.id=c.offer WHERE c.customer_id=$1 AND c.expires_at>now() ORDER BY c.created_at DESC LIMIT 200`, [account.customer_id]) };
    },
    cancelReservation: async (b, ip, req) => {
      const account=await session(req,'customer');
      await limit('cancel-reservation:' + account.customer_id, 10, 600);
      const code=typeof b.code==='string'?b.code.trim().toUpperCase():'';
      if(!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(code)) throw 400;
      const [result]=await db.q(`WITH removed AS (
        DELETE FROM claims c USING offers o
        WHERE c.offer=o.id AND c.code=$1 AND c.customer_id=$2 AND c.collected=false AND c.expires_at>now()
        RETURNING c.offer
      ), restored AS (
        UPDATE offers SET left_count=left_count+1 WHERE id IN (SELECT offer FROM removed) AND deleted_at IS NULL AND until>now() RETURNING id
      ) SELECT (SELECT count(*)::int FROM removed) AS cancelled, (SELECT count(*)::int FROM restored) AS restored`,[code,account.customer_id]);
      if(!result?.cancelled) throw 409;
      return {cancelled:true};
    },
    reserve: async (b, ip, req) => {
      const account = await session(req, 'customer');
      await limit('reserve-customer:' + account.customer_id, 20, 600);
      await expireClaims(account.customer_id);
      const [missed] = await db.q("SELECT count(*)::int AS count,max(missed_at) AS latest FROM customer_no_shows WHERE customer_id=$1 AND missed_at>now()-interval '30 days'",[account.customer_id]);
      if (missed?.count >= 2 && missed.latest && new Date(missed.latest).getTime() > Date.now()-7*86400000) throw Object.assign(new Error('Për shkak të dy rezervimeve të patërhequra në 30 ditët e fundit, rezervimet e reja janë pezulluar përkohësisht. Mund të provoni përsëri 7 ditë pas mosparaqitjes së fundit.'),{status:423});
      const [activeReservations] = await db.q("SELECT count(*)::int AS count FROM claims WHERE customer_id=$1 AND collected=false AND expires_at>now()",[account.customer_id]);
      if (activeReservations?.count >= 3) throw Object.assign(new Error('Mund të keni deri në 3 rezervime aktive njëkohësisht. Anuloni një rezervim ose prisni përfundimin e tij.'),{status:409});
      const offerId=Number(b.id); if(!Number.isSafeInteger(offerId)||offerId<1) throw 400;
      const timeZone=text(b.timeZone,100);
      if(!timeZone) throw 400;
      try { new Intl.DateTimeFormat('en-US',{timeZone}).format(new Date()); } catch { throw 400; }
      const expiresAt=endOfLocalDay(new Date(),timeZone);
      const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const code=Array.from({length:8},()=>chars[randomInt(chars.length)]).join('');
      const [row]=await db.q(`WITH taken AS (UPDATE offers SET left_count=left_count-1 WHERE id=$1 AND country='XK' AND left_count>0 AND until>now() AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM claims WHERE claims.offer=offers.id AND claims.customer_id=$3) RETURNING id)
        INSERT INTO claims (code,offer,customer_id,expires_at,time_zone) SELECT $2,id,$3,$4,$5 FROM taken RETURNING code`,[offerId,code,account.customer_id,expiresAt,timeZone]);
      if(!row) throw 409; return row;
    },
    publish: async (b, ip, req) => {
      const account=await session(req,'shop');
      if(account.country!=='XK') throw 403;
      await limit('publish-shop:' + account.shop_id, 20, 600);
      if (b.itemType !== undefined && !['food','clothing','retail'].includes(b.itemType)) throw 400;
      if (b.itemCondition !== undefined && !['new','good','used','defective'].includes(b.itemCondition)) throw 400;
      const itemType=b.itemType??'food';
      const itemCondition=b.itemCondition??'good';
      const conditionNotes=itemType==='food'?'':text(b.conditionNotes,300);
      const allergens=itemType==='food'?text(b.allergens,100):'';
      const v=[account.name,'XK',account.city,account.address,text(b.title,60),text(b.about,200),allergens];
      const price=Number(b.price),originalPrice=Number(b.originalPrice),n=Number(b.count),minutes=Number(b.minutes);
      if(v.includes(null)||(itemType!=='food'&&itemCondition==='defective'&&!conditionNotes)||b.price===''||b.originalPrice===''||!Number.isFinite(price)||!Number.isFinite(originalPrice)||!(price>=0&&price<1000000)||!(originalPrice>price&&originalPrice<1000000)||!Number.isInteger(n)||n<1||n>50||!Number.isInteger(minutes)||minutes<5||minutes>1440) throw 400;
      if (b.photo && (typeof b.photo!=='string' || b.photo.length>540000 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(b.photo))) throw 415;
      const photo=b.photo?Buffer.from(b.photo,'base64'):null;
      if(photo&&(photo.length>400000||photo.subarray(0,3).toString('hex')!=='ffd8ff')) throw 415;
      await db.q(`INSERT INTO offers (shop,country,city,address,title,about,allergens,price,original_price,left_count,total_count,collected_count,until,photo,item_type,item_condition,condition_notes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,0,now()+make_interval(mins=>$11),$12,$13,$14,$15)`,[...v,price,originalPrice,n,minutes,photo,itemType,itemCondition,conditionNotes]);
      return {};
    },
    describe: async (b, ip, req) => {
      const account=await session(req,'shop'); if(!key) throw 503;
      await limit('ai-shop:' + account.shop_id, 20, 600);
      if(!text(b.title,60)) throw 400;
      await limit('ai-ip:' + ip,20,600);
      const r=await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_MODEL||'gemini-3.1-flash-lite'}:generateContent`,{
        method:'POST',signal:AbortSignal.timeout(9000),headers:{'content-type':'application/json','x-goog-api-key':key},
        body:JSON.stringify({contents:[{parts:[{text:`Write one warm sentence, under 25 words, describing discounted second-chance product named ${JSON.stringify(b.title)}. Do not invent materials, size, condition, defects, ingredients, allergens or safety claims.` }]}]})}).catch(()=>null);
      if(!r?.ok) throw 502;
      return {about:(await r.json()).candidates[0].content.parts.map(p=>p.text??'').join('').trim().slice(0,200)};
    },
    collect: async (b, ip, req) => {
      const account=await session(req,'shop');
      await limit('collect-shop:' + account.shop_id, 60, 600);
      await limit('collect-ip:' + ip, 30, 600);
      const code=typeof b.code==='string'?b.code.trim().toUpperCase():'';
      if(!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(code)) throw 400;
      const [picked]=await db.q(`UPDATE claims SET collected=true WHERE code=$1 AND NOT collected
        AND expires_at>now() AND offer IN (SELECT id FROM offers WHERE shop=$2) RETURNING code,offer`,[code,account.name]);
      if(!picked) throw 404;
      const [counted]=await db.q('UPDATE offers SET collected_count=collected_count+1 WHERE id=$1 RETURNING total_count,collected_count,left_count',[picked.offer]);
      let listingRemoved=false;
      if(counted && counted.total_count>0 && counted.collected_count>=counted.total_count && counted.left_count===0){
        await db.q('DELETE FROM claims WHERE offer=$1',[picked.offer]);
        const [removed]=await db.q('DELETE FROM offers WHERE id=$1 AND total_count>0 AND collected_count>=total_count AND left_count=0 AND NOT EXISTS (SELECT 1 FROM claims WHERE claims.offer=offers.id) RETURNING id',[picked.offer]);
        listingRemoved=!!removed;
      }
      await db.q("UPDATE platform_stats SET value=value+1 WHERE key='rescued_meals'");
      return { listingRemoved };
    }
  };
  return async function handler(req,res) {
    const send=(status,data)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',...(status===429?{'retry-after':'60'}:{})});res.end(JSON.stringify(data));};
    try {
      const url=new URL(req.url,'http://x');
      const parts=url.pathname.split('/').filter(Boolean);
      if(parts.length!==2 || parts[0]!=='api') throw 404;
      const action=parts[1], ip=clientIp(req);
      if(req.method==='POST'){
        const origin=req.headers.origin;
        if(origin){let parsed;try{parsed=new URL(origin);}catch{throw 403;}if(parsed.host!==req.headers.host)throw 403;}
        if(req.headers['sec-fetch-site']==='cross-site') throw 403;
      }
      await limit('api-global:' + ip, 180, 60);
      if(req.method==='GET'&&action==='offers'){
        await limit('api-offers:' + ip, 60, 60);
        return send(200,{offers:await db.q(`SELECT id,shop,country,city,address,title,about,allergens,item_type,item_condition,condition_notes,price::float,original_price::float,left_count,until,photo IS NOT NULL AS has_photo FROM offers WHERE country=$1 AND until>now() AND deleted_at IS NULL ORDER BY until LIMIT 200`,['XK']),saved:Number((await db.q("SELECT value FROM platform_stats WHERE key='rescued_meals'"))[0]?.value||0)});
      }
      if(req.method==='GET'&&action==='shops'){
        await limit('api-shops:' + ip, 60, 60);
        return send(200,{shops:await db.q('SELECT name,city,address FROM shop_accounts WHERE country=$1 AND active=true ORDER BY name,city,address LIMIT 500',['XK'])});
      }
      if(req.method==='GET'&&action==='photo'){
        await limit('api-photo:' + ip, 90, 60);
        const id=Number(url.searchParams.get('id'));if(!Number.isSafeInteger(id)||id<1)throw 400;
        const [row]=await db.q('SELECT photo FROM offers WHERE id=$1 AND country=$2 AND until>now() AND deleted_at IS NULL',[id,'XK']);if(!row?.photo)throw 404;
        res.writeHead(200,{'content-type':'image/jpeg','cache-control':'public,max-age=300','x-content-type-options':'nosniff'});return res.end(Buffer.from(row.photo));
      }
      if(req.method!=='POST'||!Object.hasOwn(routes,action)||req.headers['content-type']!=='application/json') throw 404;
      let body=req.body;
      if(body===undefined){let raw='';for await(const c of req){raw+=c;if(Buffer.byteLength(raw)>550000)throw 413;}body=JSON.parse(raw);}
      if(!body||typeof body!=='object'||Array.isArray(body))throw 400;
      if(Buffer.byteLength(JSON.stringify(body))>550000)throw 413;
      send(200,await routes[action](body,ip,req,res));
    } catch(e) {
      if(typeof e!=='number') console.error(e.message);
      const status=typeof e==='number'?e:e instanceof SyntaxError?400:e?.code==='23505'?409:Number.isInteger(e?.status)?e.status:500;
      const message=typeof e?.message==='string' && status!==500 ? e.message : status===429?'Too many requests':undefined;
      send(status,message?{message,retryAfter:status===429?60:undefined}:{});
    }
  };
}
