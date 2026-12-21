-- 0016: Gelen mailin bilgi (CC) alıcıları saklanır; giden kutusuna "maliyet sorgusu" türü eklenir.
ALTER TABLE lg_mail_messages ADD COLUMN cc_emails TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE lg_mail_outbox DROP CONSTRAINT lg_mail_outbox_kind_check;
ALTER TABLE lg_mail_outbox ADD CONSTRAINT lg_mail_outbox_kind_check CHECK (kind IN ('missing_info','job_created','cost_request','other'));
ALTER TABLE lg_mail_outbox ADD COLUMN party_id UUID REFERENCES lg_parties(id) ON DELETE SET NULL;
