import { openDb } from '../db.js';
import { createHandler } from '../app.js';
let ready;
export default async function (req, res) {
  ready ??= openDb().then(db => createHandler(db, { password: process.env.SHOP_PASSWORD, key: process.env.GEMINI_API_KEY }));
  try { return (await ready)(req, res); }
  catch (e) { ready = undefined; console.error(e.message); res.writeHead(500); res.end(); }
}
