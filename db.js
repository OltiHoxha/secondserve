
// Hosted Postgres when DATABASE_URL is set (needed on Vercel).
// A local PGlite database otherwise.
export async function openDb(url = process.env.DATABASE_URL, dir = 'data') {
  let query, close;

  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({
      connectionString: url,
      max: 3,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 5000,
      query_timeout: 7000
    });

    query = (s, a) => pool.query(s, a);
    close = () => pool.end();
  } else {
    if (process.env.VERCEL) {
      throw new Error('DATABASE_URL is missing');
    }

    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite(dir === null ? undefined : dir);

    query = (s, a) => db.query(s, a);
    close = () => db.close();
  }

  // Create database tables and indexes.
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS offers (
      id serial PRIMARY KEY,
      shop text NOT NULL,
      country text NOT NULL,
      city text NOT NULL,
      address text NOT NULL,
      title text NOT NULL,
      about text NOT NULL,
      allergens text NOT NULL,
      price numeric(8,2) NOT NULL CHECK (price >= 0),
      left_count int NOT NULL CHECK (left_count >= 0),
      until timestamptz NOT NULL,
      photo bytea
    )`,

    `CREATE TABLE IF NOT EXISTS shop_accounts (
      id serial PRIMARY KEY,
      name text NOT NULL UNIQUE,
      password_hash text NOT NULL,
      country text NOT NULL,
      city text NOT NULL,
      address text NOT NULL,
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS customer_accounts (
      id serial PRIMARY KEY,
      full_name text NOT NULL UNIQUE,
      password_hash text NOT NULL,
      password_fingerprint text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS sessions (
      token_hash text PRIMARY KEY,
      role text NOT NULL CHECK (role IN ('admin', 'shop', 'customer')),
      shop_id int REFERENCES shop_accounts(id) ON DELETE CASCADE,
      customer_id int REFERENCES customer_accounts(id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS claims (
      code text PRIMARY KEY,
      offer int NOT NULL REFERENCES offers,
      customer_id int REFERENCES customer_accounts(id) ON DELETE CASCADE,
      collected boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,

    `ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_role_check`,
    `ALTER TABLE sessions ADD CONSTRAINT sessions_role_check CHECK (role IN ('admin', 'shop', 'customer'))`,
    `ALTER TABLE sessions ADD COLUMN IF NOT EXISTS customer_id int REFERENCES customer_accounts(id) ON DELETE CASCADE`,
    `ALTER TABLE claims ADD COLUMN IF NOT EXISTS customer_id int REFERENCES customer_accounts(id) ON DELETE CASCADE`,
    `ALTER TABLE claims ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()`,
    `DROP INDEX IF EXISTS customer_accounts_full_name_lower_idx`,
    `ALTER TABLE customer_accounts DROP CONSTRAINT IF EXISTS customer_accounts_full_name_key`,
    `ALTER TABLE customer_accounts ALTER COLUMN full_name DROP NOT NULL`,
    `ALTER TABLE customer_accounts ADD COLUMN IF NOT EXISTS email text`,
    `CREATE UNIQUE INDEX IF NOT EXISTS customer_accounts_email_lower_idx ON customer_accounts (lower(email)) WHERE email IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS pending_customer_registrations (
      email text PRIMARY KEY,
      full_name text NOT NULL,
      password_hash text NOT NULL,
      password_fingerprint text NOT NULL,
      code_hash text NOT NULL,
      expires_at timestamptz NOT NULL,
      last_sent_at timestamptz NOT NULL,
      attempts int NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE IF NOT EXISTS customer_password_resets (
      email text PRIMARY KEY,
      code_hash text NOT NULL,
      expires_at timestamptz NOT NULL,
      last_sent_at timestamptz NOT NULL,
      attempts int NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,


    `CREATE TABLE IF NOT EXISTS hits (
      who text NOT NULL,
      at timestamptz NOT NULL DEFAULT now()
    )`,

    `CREATE INDEX IF NOT EXISTS hits_who_at_idx
      ON hits (who, at DESC)`,

    `CREATE TABLE IF NOT EXISTS rate_limits (
      who text PRIMARY KEY,
      window_start timestamptz NOT NULL DEFAULT now(),
      hits int NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS offers_until_idx ON offers (until)`,
    `CREATE INDEX IF NOT EXISTS offers_shop_until_idx ON offers (shop, until DESC)`,
    `CREATE INDEX IF NOT EXISTS claims_customer_created_idx ON claims (customer_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS claims_offer_idx ON claims (offer)`,
    `CREATE INDEX IF NOT EXISTS claims_collected_idx ON claims (collected) WHERE collected=true`,
    `CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at)`,
    `CREATE INDEX IF NOT EXISTS sessions_customer_created_idx ON sessions (customer_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS sessions_shop_created_idx ON sessions (shop_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS sessions_role_created_idx ON sessions (role, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS pending_registrations_expires_idx ON pending_customer_registrations (expires_at)`,
    `CREATE INDEX IF NOT EXISTS password_resets_expires_idx ON customer_password_resets (expires_at)`,
    `CREATE INDEX IF NOT EXISTS rate_limits_window_idx ON rate_limits (window_start)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS shop_accounts_name_lower_idx ON shop_accounts (lower(name))`
  ]) {
    await query(sql);
  }

  // Remove expired rate-limit records.
  await query(`
    DELETE FROM hits
    WHERE at < now() - interval '1 day'
  `);

  await query(`
    DELETE FROM rate_limits
    WHERE window_start < now() - interval '1 day'
  `);

  return {
    q: async (s, a) => (await query(s, a)).rows,
    close
  };
}
