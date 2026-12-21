-- 0015: Gönderilen yanıta eklenen dosyanın adı (ör. Booking-PML262331.pdf). Dosyanın kendisi saklanmaz; işten yeniden üretilebilir.
ALTER TABLE lg_mail_outbox ADD COLUMN attachment_name TEXT;
