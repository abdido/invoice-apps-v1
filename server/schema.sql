CREATE TABLE IF NOT EXISTS businesses (
  id uuid PRIMARY KEY, name text NOT NULL, address text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '', bank text NOT NULL DEFAULT '',
  timezone text NOT NULL DEFAULT 'Asia/Makassar', prefix text NOT NULL DEFAULT 'INV',
  terms integer NOT NULL DEFAULT 14 CHECK (terms BETWEEN 0 AND 365)
);
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY, business_id uuid UNIQUE NOT NULL REFERENCES businesses(id),
  email text UNIQUE NOT NULL, password text NOT NULL, recovery_hash text NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY, business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL, email text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '', archived boolean NOT NULL DEFAULT false,
  UNIQUE (business_id, id)
);
CREATE TABLE IF NOT EXISTS catalog (
  id uuid PRIMARY KEY, business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL, unit text NOT NULL, price bigint NOT NULL CHECK (price >= 0),
  archived boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS invoice_series (
  business_id uuid NOT NULL REFERENCES businesses(id), prefix text NOT NULL,
  year integer NOT NULL, last_number integer NOT NULL,
  PRIMARY KEY (business_id, prefix, year)
);
CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY, business_id uuid NOT NULL, customer_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','void')),
  version integer NOT NULL DEFAULT 1, number text, issue_date date, due_date date NOT NULL,
  snapshot jsonb, lines jsonb NOT NULL, notes text NOT NULL, total bigint NOT NULL,
  void_reason text, replacement_of uuid, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, number), UNIQUE (business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id),
  FOREIGN KEY (business_id, replacement_of) REFERENCES invoices(business_id, id)
);
CREATE INDEX IF NOT EXISTS invoices_business_due ON invoices(business_id, due_date);
CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY, business_id uuid NOT NULL, invoice_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0), allocated bigint NOT NULL CHECK (allocated BETWEEN 0 AND amount),
  received_on date NOT NULL, method text NOT NULL, reference text NOT NULL,
  reversed_at timestamptz, reversal_reason text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, invoice_id) REFERENCES invoices(business_id, id)
);
CREATE INDEX IF NOT EXISTS payments_invoice ON payments(business_id, invoice_id);
CREATE TABLE IF NOT EXISTS refunds (
  id uuid PRIMARY KEY, business_id uuid NOT NULL, payment_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0), refunded_on date NOT NULL,
  reference text NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, payment_id) REFERENCES payments(business_id, id)
);
CREATE TABLE IF NOT EXISTS invoice_links (
  token_hash text PRIMARY KEY, business_id uuid NOT NULL, invoice_id uuid NOT NULL,
  expires_at timestamptz NOT NULL, revoked_at timestamptz,
  FOREIGN KEY (business_id, invoice_id) REFERENCES invoices(business_id, id)
);
CREATE TABLE IF NOT EXISTS invoice_files (
  invoice_id uuid PRIMARY KEY REFERENCES invoices(id),
  content bytea, attempts integer NOT NULL DEFAULT 0, last_error text,
  retry_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS operations (
  business_id uuid NOT NULL REFERENCES businesses(id), scope text NOT NULL,
  request_key text NOT NULL, request_hash text NOT NULL, response jsonb,
  PRIMARY KEY (business_id, scope, request_key)
);
-- Earlier versions stored the raw public link in the replay response.
DELETE FROM operations WHERE scope LIKE 'links:%';
CREATE TABLE IF NOT EXISTS audit (
  id uuid PRIMARY KEY, business_id uuid NOT NULL REFERENCES businesses(id),
  actor_id uuid NOT NULL REFERENCES users(id), entity_id uuid NOT NULL,
  event text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now()
);
