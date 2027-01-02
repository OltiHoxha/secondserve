// Local server only. Vercel uses api/[action].js instead.
import http from 'node:http';
import fs from 'node:fs';
import { openDb } from './db.js';
import { createHandler } from './app.js';
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', json: 'application/json' };
export function createServer(api) {
  return http.createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    if (path.startsWith('/api/')) return api(req, res);
    const name = path === '/' ? 'index.html' : path.slice(1);
    if (!/^(index\.html|(assets|geo)\/[\w-]+(\.[\w-]+)*)$/.test(name)) { res.writeHead(404); return res.end(); }
    try { const body = await fs.promises.readFile(new URL('./dist/' + name, import.meta.url)); res.writeHead(200, { 'content-type': TYPES[name.split('.').pop()] }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
}
if (process.argv[1]?.endsWith('server.js')) {
  try { process.loadEnvFile(); } catch {}
  const { ADMIN_PASSWORD: adminPassword, GEMINI_API_KEY: key, CUSTOMER_PASSWORD_SECRET: customerPasswordSecret, SMTP_HOST: smtpHost, SMTP_PORT: smtpPort, SMTP_USER: smtpUser, SMTP_PASS: smtpPass, SMTP_FROM: smtpFrom, PORT: port = 3000 } = process.env;
  createServer(createHandler(await openDb(), { adminPassword, customerPasswordSecret, smtpHost, smtpPort, smtpUser, smtpPass, smtpFrom, key })).listen(port, '127.0.0.1', () =>
    console.log(`Open http://localhost:${port}` + (adminPassword?.length >= 16 ? '' : ' | set ADMIN_PASSWORD (16+ characters) for the admin dashboard')));
}
