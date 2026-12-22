-- 0021: Giden kutusuna "rezervasyon talebi" türü.
ALTER TABLE lg_mail_outbox DROP CONSTRAINT lg_mail_outbox_kind_check;
ALTER TABLE lg_mail_outbox ADD CONSTRAINT lg_mail_outbox_kind_check CHECK (kind IN ('missing_info','job_created','cost_request','offer','booking_request','other'));
