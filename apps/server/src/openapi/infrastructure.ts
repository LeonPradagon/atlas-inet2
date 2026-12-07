export const infrastructureSpecification = `## Permintaan penyediaan 3 server ATLAS

Mohon siapkan tiga VM dengan spesifikasi awal berikut untuk deployment ATLAS.

| Server | Layanan | CPU | RAM | Storage |
| --- | --- | ---: | ---: | ---: |
| Production App | Nginx, frontend, backend, Photon, GraphHopper | 8 vCPU | 24 GB | 200 GB SSD NVMe |
| Production DB | PostgreSQL 17 dan PostGIS 3.5 khusus ATLAS | 4 vCPU | 16 GB | 250 GB SSD NVMe |
| Staging | Nginx, frontend, backend, PostgreSQL/PostGIS, Photon, GraphHopper | 4 vCPU | 16 GB | 120 GB SSD NVMe |

### Sistem operasi dan akses

- Gunakan Ubuntu Server 24.04 LTS x86_64 untuk ketiga VM, dengan storage yang dapat diperbesar. Siapkan Docker Engine dan Docker Compose v2 pada Production App dan Staging.
- Siapkan domain HTTPS terpisah untuk Production App dan Staging. Batasi akses Staging dan SSH ke tim yang berwenang.
- Tempatkan Production DB di jaringan privat tanpa IP publik. Izinkan akses TCP 5432 hanya dari Production App dan gunakan volume persisten untuk data PostgreSQL.
- Pisahkan database dan kredensial production dari staging. Gunakan data uji atau data yang sudah disamarkan di staging.

### Backup dan serah terima

- Jadwalkan backup Production DB harian ke penyimpanan di luar VM, dengan retensi awal 30 hari. Uji pemulihan sebelum go-live.
- Saat serah terima, mohon konfirmasi hostname, IP privat, domain, akses admin, kapasitas volume, dan status backup.
- Spek ini adalah titik awal pengadaan. Tinjau penggunaan disk setelah indeks Photon dan GraphHopper dipasang serta paket KMZ dimuat.

### Catatan deployment

Compose produksi di repositori masih menyertakan PostGIS lokal. Untuk topologi dua VM production, siapkan deployment aplikasi yang tidak menjalankan PostGIS lokal dan arahkan koneksi backend melalui ATLAS_DATABASE_URL ke Production DB. Simpan kredensial di konfigurasi lingkungan server.
`;
