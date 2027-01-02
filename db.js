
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
      total_count int NOT NULL DEFAULT 0 CHECK (total_count >= 0),
      collected_count int NOT NULL DEFAULT 0 CHECK (collected_count >= 0),
      until timestamptz NOT NULL,
      photo bytea,
      deleted_at timestamptz
    )`,
    `ALTER TABLE offers ADD COLUMN IF NOT EXISTS deleted_at timestamptz`,
    `ALTER TABLE offers ADD COLUMN IF NOT EXISTS original_price numeric(8,2) CHECK (original_price IS NULL OR original_price > 0)`,
    `ALTER TABLE offers ADD COLUMN IF NOT EXISTS item_type text NOT NULL DEFAULT 'food' CHECK (item_type IN ('food','clothing','retail'))`,
    `ALTER TABLE offers ADD COLUMN IF NOT EXISTS item_condition text NOT NULL DEFAULT 'good' CHECK (item_condition IN ('new','good','used','defective'))`,
    `ALTER TABLE offers ADD COLUMN IF NOT EXISTS condition_notes text NOT NULL DEFAULT ''`,
    `ALTER TABLE offers ADD COLUMN IF NOT EXISTS total_count int NOT NULL DEFAULT 0 CHECK (total_count >= 0)`,
    `ALTER TABLE offers ADD COLUMN IF NOT EXISTS collected_count int NOT NULL DEFAULT 0 CHECK (collected_count >= 0)`,

    `CREATE TABLE IF NOT EXISTS shop_accounts (
      id serial PRIMARY KEY,
      name text NOT NULL UNIQUE,
      password_hash text NOT NULL,
      country text NOT NULL,
      city text NOT NULL,
      address text NOT NULL,
      email text,
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,

    `ALTER TABLE shop_accounts ADD COLUMN IF NOT EXISTS email text`,
    `CREATE UNIQUE INDEX IF NOT EXISTS shop_accounts_email_lower_idx ON shop_accounts (lower(email)) WHERE email IS NOT NULL`,

    `CREATE TABLE IF NOT EXISTS customer_accounts (
      id serial PRIMARY KEY,
      email text,
      full_name text,
      password_hash text NOT NULL,
      password_fingerprint text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS sessions (
      token_hash text PRIMARY KEY,
      role text NOT NULL CHECK (role IN ('admin', 'shop', 'customer')),
      shop_id int REFERENCES shop_accounts(id) ON DELETE CASCADE,
      customer_id int REFERENCES customer_accounts(id) ON DELETE CASCADE,
      admin_password_hash text,
      mfa_verified boolean NOT NULL DEFAULT false,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,

    `ALTER TABLE sessions ADD COLUMN IF NOT EXISTS admin_password_hash text`,
    `ALTER TABLE sessions ADD COLUMN IF NOT EXISTS mfa_verified boolean NOT NULL DEFAULT false`,

    `CREATE TABLE IF NOT EXISTS login_challenges (
      challenge_hash text PRIMARY KEY,
      role text NOT NULL CHECK (role IN ('admin', 'shop', 'customer')),
      shop_id int REFERENCES shop_accounts(id) ON DELETE CASCADE,
      customer_id int REFERENCES customer_accounts(id) ON DELETE CASCADE,
      code_hash text NOT NULL,
      expires_at timestamptz NOT NULL,
      attempts int NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS trusted_devices (
      token_hash text PRIMARY KEY,
      role text NOT NULL CHECK (role IN ('admin', 'shop', 'customer')),
      shop_id int REFERENCES shop_accounts(id) ON DELETE CASCADE,
      customer_id int REFERENCES customer_accounts(id) ON DELETE CASCADE,
      admin_password_hash text,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS claims (
      code text PRIMARY KEY,
      offer int NOT NULL REFERENCES offers,
      customer_id int REFERENCES customer_accounts(id) ON DELETE CASCADE,
      collected boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL DEFAULT ((date_trunc('day', now() AT TIME ZONE 'Europe/Belgrade') + interval '1 day') AT TIME ZONE 'Europe/Belgrade'),
      time_zone text NOT NULL DEFAULT 'Europe/Belgrade'
    )`,
    `ALTER TABLE claims ADD COLUMN IF NOT EXISTS expires_at timestamptz`,
    `ALTER TABLE claims ADD COLUMN IF NOT EXISTS time_zone text NOT NULL DEFAULT 'Europe/Belgrade'`,
    `CREATE TABLE IF NOT EXISTS customer_no_shows (
      claim_code text PRIMARY KEY,
      customer_id int NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
      missed_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX IF NOT EXISTS customer_no_shows_recent_idx ON customer_no_shows (customer_id, missed_at DESC)`,
    `UPDATE claims SET expires_at = ((date_trunc('day', created_at AT TIME ZONE 'Europe/Belgrade') + interval '1 day') AT TIME ZONE 'Europe/Belgrade') WHERE expires_at IS NULL`,
    `ALTER TABLE claims ALTER COLUMN expires_at SET DEFAULT ((date_trunc('day', now() AT TIME ZONE 'Europe/Belgrade') + interval '1 day') AT TIME ZONE 'Europe/Belgrade')`,
    `ALTER TABLE claims ALTER COLUMN expires_at SET NOT NULL`,
    `UPDATE offers SET total_count=left_count+(SELECT count(*)::int FROM claims WHERE claims.offer=offers.id) WHERE total_count=0`,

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


    `CREATE TABLE IF NOT EXISTS platform_stats (
      key text PRIMARY KEY,
      value bigint NOT NULL DEFAULT 0
    )`,
    `INSERT INTO platform_stats (key,value) SELECT 'rescued_meals',count(*) FROM claims WHERE collected ON CONFLICT (key) DO NOTHING`,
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
    `CREATE INDEX IF NOT EXISTS claims_expires_idx ON claims (expires_at)`,
    `CREATE INDEX IF NOT EXISTS offers_deleted_idx ON offers (deleted_at) WHERE deleted_at IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at)`,
    `CREATE INDEX IF NOT EXISTS login_challenges_expires_idx ON login_challenges (expires_at)`,
    `CREATE INDEX IF NOT EXISTS trusted_devices_expires_idx ON trusted_devices (expires_at)`,
    `CREATE INDEX IF NOT EXISTS trusted_devices_customer_idx ON trusted_devices (customer_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS trusted_devices_shop_idx ON trusted_devices (shop_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS trusted_devices_role_idx ON trusted_devices (role, created_at DESC)`,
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


  return {
    q: async (s, a) => (await query(s, a)).rows,
    close
  };
}
