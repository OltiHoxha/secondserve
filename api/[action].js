import { openDb } from '../db.js';
import { createHandler } from '../app.js';
let ready;
export default async function (req, res) {
  ready ??= openDb().then(db => createHandler(db, {
    adminPassword: process.env.ADMIN_PASSWORD,
    customerPasswordSecret: process.env.CUSTOMER_PASSWORD_SECRET,
    key: process.env.GEMINI_API_KEY
  }));
  try { return (await ready)(req, res); }
  catch (e) { ready = undefined; console.error(e.message); res.writeHead(500); res.end(); }
}
