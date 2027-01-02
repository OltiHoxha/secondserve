# Resqo
Shops publish unsold food with a photo; people reserve it with a pickup code.

Local: copy .env.example to .env, then `npm install`, `npm run build`, `npm start`. Node 22.
Vercel: import the GitHub repo, add a Postgres database (Neon), and set DATABASE_URL, SHOP_PASSWORD and GEMINI_API_KEY.
Limits: payment at the counter, city list covers places of about 1,000 people or more (others can be typed).
Additional limit for the demo: one shared password for all shops, which will change as soon as the site goes live
