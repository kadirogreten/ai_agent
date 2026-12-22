-- 0019: Giden kutusuna "teklif" türü; hangi teklifin gönderildiği kaydı.
ALTER TABLE lg_mail_outbox DROP CONSTRAINT lg_mail_outbox_kind_check;
ALTER TABLE lg_mail_outbox ADD CONSTRAINT lg_mail_outbox_kind_check CHECK (kind IN ('missing_info','job_created','cost_request','offer','other'));
ALTER TABLE lg_mail_outbox ADD COLUMN offer_id UUID REFERENCES lg_offers(id) ON DELETE SET NULL;
