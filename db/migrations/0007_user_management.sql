-- 0007: kullanıcı yönetimi — geçici şifre ve şifre değişince eski oturumların düşmesi.
ALTER TABLE users
  ADD COLUMN must_change_password BOOLEAN     NOT NULL DEFAULT false,
  ADD COLUMN password_changed_at  TIMESTAMPTZ;
COMMENT ON COLUMN users.must_change_password IS 'Yönetici geçici şifre verdiyse true: kullanıcı kendi şifresini belirleyene kadar başka işlem yapamaz.';
COMMENT ON COLUMN users.password_changed_at IS 'Bu andan önce üretilmiş oturum belirteçleri geçersizdir.';
