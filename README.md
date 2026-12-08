# ATLAS Phase 2

Monorepo ATLAS dengan React/TanStack, NestJS, Better Auth, Drizzle, dan PostgreSQL/PostGIS.

## Development lokal

```sh
cp .env.example .env
make install
make up
```

`make` tanpa argumen menampilkan semua perintah.

Lint dan format memakai Ultracite (Biome): `make check` untuk memeriksa, `make fix` untuk memperbaiki otomatis.

Di terminal pertama jalankan server:

```sh
make dev-server
```

Di terminal kedua:

```sh
make dev-web
```

Buka <http://localhost:5176>. Backend menjalankan migrasi saat startup. Isi kredensial bootstrap admin di `.env`, lalu jalankan `make bootstrap-admin`. ADMIN dapat membuat akun lewat `POST /api/users`; pendaftaran publik dinonaktifkan. PostGIS dipetakan ke port host `5434` agar tidak bentrok dengan PostgreSQL lokal; API dan frontend memakai port `3000` dan `5176`.

## Skema database

Skema Drizzle ada di `apps/server/src/database/schema.ts`. Untuk mengubah tabel, edit file itu lalu jalankan `make db-generate`; drizzle-kit menulis file SQL bertimestamp ke `apps/server/src/database/migrations`, dan backend menerapkannya saat startup (atau lewat `make db-migrate`). Jangan memakai `drizzle-kit push` atau `drizzle-kit migrate` karena keduanya melewati tabel `schema_migrations`. Query baru dapat memakai `Database.orm` (Drizzle); query SQL lama tetap berjalan lewat `Database.query`.

Untuk entitas bisnis baru, gunakan UUID sebagai nilai ID dan `gen_random_uuid()` sebagai default database bila kolom mendukung tipe PostgreSQL `uuid`. Di skema Drizzle, gunakan `uuid().defaultRandom().primaryKey()`. Better Auth memakai ID teks opaque sesuai adapter dan tidak mengikuti aturan UUID entitas bisnis. Kode wilayah mempertahankan `code`; nomor core dan log internal memakai ID angka sesuai fungsinya. ID booking baru berupa UUID; ID booking lama tetap berlaku.

## Menjalankan stack Docker

Compose hanya menyalakan PostGIS secara default. Untuk menjalankan stack Compose lengkap (frontend, backend, PostGIS):

```sh
make up-stack
docker compose --profile deploy exec backend npm run bootstrap-admin
```

Ganti password database dan secret Better Auth sebelum penggunaan di luar komputer lokal.
Untuk profile `deploy`, isi `BETTER_AUTH_SECRET` di `.env` dengan secret acak minimal 32 karakter, misalnya hasil `openssl rand -base64 48`.

### Image produksi

Gunakan `compose.prod.yaml` untuk menjalankan image statis Nginx, backend Node produksi, dan PostGIS dengan volume database terpisah. Isi `ATLAS_DATABASE_NAME`, `ATLAS_DATABASE_URL`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, dan `TRUSTED_ORIGINS` di `.env`. Frontend melayani HTTP port 80 hanya untuk ACME challenge dan mengalihkan trafik lain ke HTTPS port 443; sertifikat dipasang dari `LETSENCRYPT_DIR` (default `/etc/letsencrypt`).

Untuk deployment langsung menggunakan IP publik, pasang Certbot 5.4 atau lebih baru, siapkan webroot challenge di `./var/certbot`, lalu terbitkan sertifikat IP Let’s Encrypt dengan profil `shortlived` dan metode `webroot` sebelum menjalankan Compose. Sertifikat IP berlaku sekitar enam hari, jadi renewal otomatis harus aktif dan memakai deploy hook untuk me-reload Nginx setelah sertifikat diperbarui. Tetapkan `BETTER_AUTH_URL` dan `TRUSTED_ORIGINS` ke origin HTTPS yang sama.

Jalankan:

```sh
make prod-up
make prod-bootstrap-admin
```

Setelah akun ADMIN pertama dibuat, hapus `BOOTSTRAP_ADMIN_EMAIL` dan `BOOTSTRAP_ADMIN_PASSWORD` dari `.env`. Port HTTP frontend dapat diatur dengan `WEB_PORT` (default 80). Data PostGIS memakai volume `atlas_phase2_postgis_data` dan tidak ikut terhapus oleh `docker compose down` tanpa `-v`.

## Monitoring Uptime Kuma

Uptime Kuma berjalan terpisah dari stack produksi, tetapi terhubung ke jaringan `atlas-phase2_default` untuk memantau layanan internal. Mulai stack produksi terlebih dahulu, lalu jalankan:

```sh
docker volume create uptime-kuma
docker compose -f deploy/compose.uptime-kuma.yaml up -d
```

Panel tersedia di <https://kuma.110-239-80-32.sslip.io/> melalui frontend Nginx dan dilindungi autentikasi HTTP tambahan sebelum login Uptime Kuma. File password hash di server disimpan di `/opt/uptime-kuma/auth/.htpasswd`; direktori tersebut dipasang ke frontend melalui `KUMA_AUTH_DIR`. Gunakan kata sandi kuat yang berbeda untuk kedua login dan aktifkan 2FA. Frontend memakai sertifikat untuk hostname tersebut dan server saat ini memuat ulang Nginx melalui hook Certbot.

Alternatifnya, panel tetap mendengarkan di localhost server. Dari komputer operator, buka tunnel SSH lalu akses <http://localhost:3001>:

```sh
ssh -N -L 3001:127.0.0.1:3001 root@110.239.80.32
```

Tambahkan `-i <path-kunci-ssh>` bila diperlukan. Pada pemasangan pertama, pilih SQLite dan buat akun admin. Konfigurasi akun, monitor, dan riwayat tersimpan dalam volume eksternal `uptime-kuma`, bukan di repository; cadangkan volume tersebut secara terpisah.

Server saat ini memiliki container mandiri bernama `uptime-kuma`. Untuk beralih ke Compose, pastikan volume tersebut sudah dicadangkan, lalu hentikan dan hapus **container saja** sebelum menjalankan perintah Compose di atas:

```sh
docker stop uptime-kuma
docker rm uptime-kuma
```

Jangan hapus volume `uptime-kuma`. Konfigurasi Compose akan memakai volume yang sama. Monitor dan notifikasi dikelola melalui panel; monitor internal memakai `http://backend:3000/api/health`, `http://photon:2322/status`, dan `http://graphhopper:8989/health`.

## Provider geospasial

Compose produksi menjalankan Photon dan GraphHopper pada jaringan internal. Letakkan data Photon (JAR dan `photon_data/`) di `./var/providers/photon`, serta data GraphHopper (JAR, PBF jalan, dan `graph-cache/`) di `./var/providers/graphhopper`. Backend memakai API Photon dan profil jalan `car` GraphHopper; provider tidak membuka port publik. Data provider tidak termasuk dalam repository.

ATLAS menyertakan konfigurasi GraphHopper di `deploy/graphhopper.yml`. Pastikan graph cache cocok dengan konfigurasi/profil tersebut. Layanan routing hanya membuat pratinjau mengikuti graf jalan OSM; hasilnya tetap perlu ditinjau untuk kelayakan pemasangan kabel.

MapLibre menggunakan basemap OpenFreeMap. Impor KML/KMZ disimpan di PostGIS dengan geometri sumber disertakan. Analisis massal XLSX diproses backend dan hasilnya dapat diunduh sebagai XLSX.
ADMIN juga dapat mengimpor data jaringan melalui template Excel di halaman peta; kolom geometri menerima GeoJSON dengan koordinat longitude, latitude. Detail aset mendukung tinggi tiang 7 m dan 9 m, dan dashboard dapat mengekspor laporan utilisasi jaringan ke XLSX.

## Struktur

- `apps/web` — `app`, `components`, `features`, dan `lib` untuk React/TanStack
- `apps/server` — `auth`, `atlas`, `network`, `geospatial`, `database`, dan `health` untuk NestJS
- `compose.yaml` — PostGIS lokal; profile `deploy` menambahkan frontend dan backend

Endpoint utama: `GET /api/health`, `GET /api/me`, `GET /api/dashboard`, `GET /api/assets`, `POST /api/assets/import`, `GET/POST /api/bookings`, `POST /api/bookings/:id/release`, `POST /api/analysis/address`, `POST /api/analysis/bulk`, dan `POST /api/routes/preview`. Endpoint analisis menerima sesi login atau `X-API-Key`; endpoint lain (selain health dan auth) tetap memerlukan sesi.

Untuk mengaktifkan integrasi analisis dari server lain, isi `ANALYSIS_API_KEY` di `.env` dengan secret acak minimal 32 karakter, lalu restart backend. Contoh membuat secret: `openssl rand -hex 32`. Key hanya membuka API analisis: `/api/analysis/address`, `/api/analysis/connection`, endpoint geocoding pendukung, `/api/analysis/bulk`, dan `/api/analysis/bulk/jobs` beserta endpoint progres, baris hasil, peta, perluasan, dan pembatalannya. Riwayat analisis tetap memerlukan sesi.

Panduan endpoint, format XLSX, status job, dan contoh integrasi tersedia di [Dokumentasi API Analisis](docs/api-analisis.md).

Kirim key melalui header `X-API-Key`. Analisis satu alamat menggunakan JSON; analisis bulk menerima XLSX pada field `file`:

```sh
curl -X POST https://<host>/api/analysis/address \
  -H "X-API-Key: $ANALYSIS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"address":"Jl. Sudirman, Jakarta","structured":{"province":"DKI Jakarta","city":"Jakarta Selatan","district":"Kebayoran Baru","subdistrict":"Senayan"}}'

curl -X POST https://<host>/api/analysis/bulk/jobs \
  -H "X-API-Key: $ANALYSIS_API_KEY" \
  -F "file=@alamat.xlsx"
```
