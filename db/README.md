# Veritabanı (PostgreSQL)

Düz PostgreSQL; Supabase'e bağımlılık yoktur. Migration'lar `db/migrations/` altında sıralı SQL dosyalarıdır.

```bash
docker compose up -d db                 # yerel Postgres (127.0.0.1:5433)
npm run db:migrate --prefix portal      # bekleyen migration'ları uygular
npm run db:create-user --prefix portal -- --email siz@firma.com --name "Ad Soyad" --org "Firma"
```

Ortam değişkenleri (`portal/.env.local`):

```
DATABASE_URL=postgres://agentarmy:agentarmy@127.0.0.1:5433/agentarmy
AUTH_JWT_SECRET=<openssl rand -hex 32 çıktısı>
```

`DATABASE_URL` tanımlı değilse ve `NODE_ENV=production` değilse yukarıdaki yerel adres kullanılır.
`AUTH_JWT_SECRET` her ortamda zorunludur (en az 32 karakter).

Kurallar:
- Uygulanmış bir migration dosyası değiştirilmez; değişiklik yeni dosyayla yapılır (çalıştırıcı sağlama toplamını denetler).
- Her dosya tek transaction içinde uygulanır; hata olursa hiçbir şey yazılmaz.
- Erişim denetimi API katmanındadır: her sorgu `org_id` ile süzülür. Satır düzeyi güvenlik (RLS) kullanılmaz.
