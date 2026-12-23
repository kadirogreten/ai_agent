-- 0023: Sistemden giden tüm mail türleri giden kutusunda kendi adıyla saklanır (yeni tür için yeniden göç gerekmesin diye liste genişletildi).
ALTER TABLE lg_mail_outbox DROP CONSTRAINT lg_mail_outbox_kind_check;
ALTER TABLE lg_mail_outbox ADD CONSTRAINT lg_mail_outbox_kind_check CHECK (kind IN (
  'missing_info','job_created','cost_request','offer','offer_ack','booking_request','schedule_confirm','flight_info',
  'dob_request','pre_alert','status_update','pod_request','other'));
