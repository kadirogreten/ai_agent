# AgentArmy Lojistik

Ship spares operasyonu için ayrı arayüz. Veri ve iş kuralları backend'dedir (`portal/api`, `/api/logistics/*`).
Veritabanı düz PostgreSQL'dir; giriş kendi kullanıcı tablomuzla yapılır (Supabase kullanılmaz).

## İlk kurulum

```bash
# 1) Veritabanı
docker compose up -d db                       # repo kökünde; 127.0.0.1:5433
# portal/.env.local içine ekleyin:
#   DATABASE_URL=postgres://agentarmy:agentarmy@127.0.0.1:5433/agentarmy
#   AUTH_JWT_SECRET=<openssl rand -hex 32>
npm install --prefix portal                   # yeni bağımlılık: pg
npm run db:migrate --prefix portal
npm run db:create-user --prefix portal -- --email siz@firma.com --name "Ad Soyad" --org "Firma"

# 2) API (port 3001)
npm run server:dev --prefix portal

# 3) Arayüz
cd logistics && npm install && npm run dev    # http://localhost:5180
```

## Yapı

- `src/index.css` — tasarım değişkenleri (renkler). Sayfalarda doğrudan renk kodu yazılmaz.
- `src/design/ui.tsx` — ortak bileşenler: Button, Card, StatusPill, StageBar, durum ekranları.
- `src/components/AppShell.tsx` — menü + üst bar.
- `src/lib/api.ts`, `src/lib/session.ts` — tipli API istemcisi ve oturum.
- `@shared/*` — `portal/api/lib/logistics` altındaki saf hesap ve doğrulama kodu; API ile ortaktır.

## PML numarasını mevcut sıradan devam ettirmek

```sql
insert into lg_ref_counters (org_id, year, last_seq)
select id, 2026, 2330 from organizations where name = 'Firma'
on conflict (org_id, year) do update set last_seq = excluded.last_seq;
```
