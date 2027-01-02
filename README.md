# Resqo

Shops publish surplus food with photos; customers reserve it with a pickup code.

## Local development

1. Use Node.js 22.
2. Copy `.env.example` to `.env` and fill in the required private values.
3. Run `npm install`, `npm run build`, then `npm start`.

## Vercel deployment

Connect this repository to Vercel and configure these environment variables:

- `DATABASE_URL`: Neon Postgres connection string. Prefer the pooled connection string for serverless deployments.
- `ADMIN_PASSWORD`: unique administrator password, at least 16 characters.
- `CUSTOMER_PASSWORD_SECRET`: stable random secret of at least 32 characters. Do not rotate it casually; it is used to verify password fingerprints and email codes.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`: Gmail SMTP credentials for customer verification and password recovery.
- `GEMINI_API_KEY`: optional server-side key for AI listing descriptions.

Never commit `.env` or put private keys in frontend variables such as `VITE_*`. Shop accounts are created by the administrator inside Resqo; there is no shared shop password.

## Notes

- Payment happens at the shop counter.
- City lists cover larger places; smaller places can be entered manually.
- API authentication, role checks, reservations, stock updates, validation and rate limits are enforced server-side.
