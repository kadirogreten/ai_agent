-- Çekirdek: organizasyon ve kullanıcılar. Düz PostgreSQL (Supabase auth şeması yok).
-- Kayıtlar kişiye değil organizasyona aittir: aynı ekipteki herkes aynı işleri görür.

CREATE OR REPLACE FUNCTION touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TABLE organizations (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT        NOT NULL CHECK (length(btrim(name)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_organizations_name ON organizations (lower(btrim(name)));
CREATE TRIGGER trg_organizations_touch BEFORE UPDATE ON organizations
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE users (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        UUID        NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  email         TEXT        NOT NULL CHECK (email = lower(btrim(email)) AND position('@' in email) > 1),
  password_hash TEXT        NOT NULL,
  full_name     TEXT        NOT NULL CHECK (length(btrim(full_name)) > 0),
  role          TEXT        NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
  is_active     BOOLEAN     NOT NULL DEFAULT true,
  last_login_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_users_email ON users (email);
CREATE INDEX idx_users_org ON users (org_id);
CREATE TRIGGER trg_users_touch BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON COLUMN users.password_hash IS 'scrypt$N$r$p$salt$hash (base64). Düz şifre hiçbir yerde saklanmaz.';
