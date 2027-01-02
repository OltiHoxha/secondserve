import { openDb } from '../db.js';
import { createHandler } from '../app.js';
let ready;
export default async function (req, res) {
  ready ??= openDb().then(db => createHandler(db, {
    adminPassword: process.env.ADMIN_PASSWORD,
    adminEmail: process.env.ADMIN_EMAIL || process.env.SMTP_USER,
    customerPasswordSecret: process.env.CUSTOMER_PASSWORD_SECRET,
    smtpHost: process.env.SMTP_HOST,
    smtpPort: process.env.SMTP_PORT || 465,
    smtpUser: process.env.SMTP_USER,
    smtpPass: process.env.SMTP_PASS,
    smtpFrom: process.env.SMTP_FROM,
    key: process.env.GEMINI_API_KEY
  }));
  try { return (await ready)(req, res); }
  catch (e) { ready = undefined; console.error(e.message); res.writeHead(500); res.end(); }
}
