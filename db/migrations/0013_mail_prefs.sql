-- 0013: Eşitleme aralığı ve silinen maillerin saklama süresi panelden ayarlanır.
ALTER TABLE lg_mail_accounts
  ADD COLUMN sync_interval_minutes  INT NOT NULL DEFAULT 5 CHECK (sync_interval_minutes BETWEEN 1 AND 120),
  -- Kutudan silinen mail kaç gün "Silinenler"de kalır. NULL = süresiz.
  ADD COLUMN removed_retention_days INT DEFAULT 30 CHECK (removed_retention_days IS NULL OR removed_retention_days BETWEEN 0 AND 3650);

-- Süresi dolan mail fiziksel olarak silinmez; purged_at ile işaretlenir ve listelerde görünmez (soft delete).
ALTER TABLE lg_mail_messages ADD COLUMN purged_at TIMESTAMPTZ;
