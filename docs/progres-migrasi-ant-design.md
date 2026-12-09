# Progres migrasi frontend ATLAS ke Ant Design

## Tahap 1 — Fondasi

- [x] Tambahkan Ant Design dan tema bersama yang mengikuti mode terang dan gelap ATLAS.
- [x] Gunakan Ant Design Layout untuk kerangka aplikasi, header, dan area konten. Pertahankan navigasi desktop dan mobile, label menu, ikon, nama ATLAS, dan logo Sinergy.
- [x] Gunakan komponen bersama Ant Design untuk susunan judul halaman, tombol tema, tombol pagination, dan tampilan tabel kosong.
- [x] Migrasikan form login, preview kata sandi, alert pembatasan login, serta indikator pemuatan sesi ke kontrol Ant Design.
- [x] Migrasikan notifikasi aksi bersama, aksi logout, dan pesan kegagalan logout ke Button/Alert Ant Design.
- [x] Cek form login dan preview kata sandi di Chrome desktop/mobile; tidak ada overflow horizontal.
- [x] Cek Dashboard dan Booking Core di Chrome lokal pada 1440 × 960 dan 390 × 844, mode terang dan gelap. Cek overflow horizontal dan kontras judul header.
- [x] Cek navigasi keyboard pada submenu Ant di desktop dan mobile; submenu terbuka dengan Enter dan kontrol tetap fokus.

## Tahap 2 — Dashboard dan Booking Core

- [x] Dashboard memakai kartu ringkasan, filter perusahaan/provinsi/metode instalasi, tombol ekspor, dan indikator muat dari Ant Design.
- [x] Booking Core memakai kartu ringkasan, filter status, tombol buat/kirim/batal booking, dan input informasi pelanggan dari Ant Design.
- [x] Coba pilihan provinsi, pilihan status Aktif, serta buka dan tutup dialog Buat booking di Chrome dengan respons API simulasi.
- [x] Migrasikan tabel permintaan dan tombol aksi per baris Booking Core ke Ant Design.
- [x] Migrasikan tabel daftar segmen, tabel sebaran wilayah, dan indikator utilisasi Dashboard ke Ant Design.
- [x] Migrasikan indikator status booking ke Tag Ant Design dan kartu aktivitas dashboard ke layout Ant Design.
- [x] Migrasikan dialog booking jalur, booking per segmen, detail jalur, dan konfirmasi aksi ke Ant Design.
- [x] Migrasikan kontrol jumlah core, durasi booking, katalog kabel, pencarian/pemilih perangkat, opsi jumlah core per ruas, pesan validasi jalur, serta tombol aksi utama pada form Booking Core ke Ant Design.
- [x] Migrasikan form booking per segmen legacy ke Input, InputNumber, Select, Checkbox, dan Button Ant Design; pilihan titik ujung per segmen tetap ikut payload yang disimpan.
- [x] Ulangi cek Dashboard dan dialog Booking Core di desktop/mobile, tema terang/gelap setelah perubahan kontrol; tidak ada overflow horizontal.
- [x] Cek urutan fokus submenu dengan keyboard desktop/mobile dan tampilan tabel pada mobile.
- [x] Uji Chrome dengan API dan database lokal asli. Ajukan 1 core pada kabel uji terverifikasi ATLAS-LCL-VERIFY-C, buka Detail jalur, lalu setujui dari tabel. Booking d1a53786-f921-4dc6-a3c9-6376124dee92 berubah dari Menunggu Persetujuan menjadi Aktif.
- [x] Uji Chrome dengan API lokal asli. Booking aktif beralih ke Terpakai setelah PO terbit, lalu ke Dilepas setelah Release. Permintaan 2 core saat kapasitas tidak cukup masuk Waiting List, tetap antre setelah hanya 1 core dilepas, lalu berhasil ditolak.
- [x] Buka hasil Analisis Koordinat langsung dari survei terverifikasi dan klik Siapkan booking. Uji Lokal FO 48 dengan panjang 96,461 m dan tarif Rp 1.200.000/km menghasilkan subtotal Rp 115.753,20 di draf, Estimasi Harga, dan snapshot booking yang disimpan API. Booking uji tersebut juga berhasil ditolak dari Menunggu Persetujuan.
- [x] Tarif historis pada booking lama tetap mengikuti snapshot saat pengajuan, sementara draf baru dan Estimasi Harga memakai tarif aktif.

## Tahap 3 — Peta dan analisis

- [x] Migrasikan tombol toolbar peta, kontrol Filter ikon, pemilih perusahaan, checklist paket KMZ, serta filter, tabel, status pemakaian, dan aksi pada Tube & Core ke Ant Design. Pemilihan paket tetap diterapkan saat daftar ditutup.
- [x] Cek Dashboard dan Peta Jaringan di Chrome dengan backend lokal asli pada 1440 × 960 dan 390 × 844, mode terang dan gelap. Coba pilih perusahaan, centang semua paket, tutup daftar, cari kategori ikon, serta pilih Tube 2 dan filter pemakaian. Halaman tidak melebar keluar viewport. Tabel lebar bergulir di dalam panel.
- [x] Migrasikan kontrol editor lokasi ujung kabel ke Ant Design: pencarian aset, input alasan, konfirmasi dampak, dan aksi simpan.
- [x] Cek editor lokasi ujung kabel di Chrome dengan backend lokal pada 1440 × 960 dan 390 × 844, mode terang dan gelap. Tidak ada overflow horizontal; aset ujung tersimpan tetap tampil.
- [x] Migrasikan tombol, pemilih tube/core, pemilih hubungan, dan checkbox pada panel Peta Sambungan Core ke komponen Ant Design.
- [x] Migrasikan tombol lanjutan pada peta dan filter jenis/status/kapasitas pada daftar aset ke Button/Select Ant Design.
- [x] Migrasikan form edit detail kabel pada panel peta ke Form, Input, InputNumber, dan Select Ant Design; cek tampil desktop/mobile tanpa menyimpan data.
- [x] Migrasikan dialog impor/unduh ke Ant Design Modal dan kontrol editor sambungan core ke Button, Select, Input, Checkbox, serta InputNumber Ant Design.
- [x] Ganti tabel bersama `DataTable` dengan Ant Design Table dan pagination ukuran halaman dengan Ant Design Select. Perubahan ini mencakup tabel Dashboard, Booking Core, survei, dan analisis massal yang memakai komponen bersama.
- [x] Migrasikan daftar Survei & Verifikasi ke Card, Select, Alert, Spin, Button, Input, Checkbox, dan TextArea Ant Design; sebagian kontrol unggah foto khusus tetap memakai drop zone agar alur OCR tidak berubah.
- [x] Migrasikan tabel utama Riwayat Analisis, filter jenis, aksi per baris, dan kartu daftar ke Ant Design.
- [x] Migrasikan panel detail Riwayat Analisis dan tabel hasil massal tersimpan ke Card/Table Ant Design.
- [x] Migrasikan kontrol pencarian/status, tombol unggah dan aksi pekerjaan Analisis Massal ke komponen Ant Design; drop zone file khusus dipertahankan.
- [x] Migrasikan pencarian wilayah dan input utama Analisis Alamat ke Input, Select, dan Button Ant Design; peta pemilih titik dan saran alamat tetap mempertahankan interaksi khususnya.
- [x] Migrasikan kartu input, hasil koordinat, hasil koneksi dua titik, dan perbandingan rute Analisis Alamat ke Card/Alert/Spin Ant Design. Tampilan desktop dan mobile mode gelap dicek: form tidak melebar dan hierarki judul/aksi tetap terbaca.
- [x] Migrasikan kontrol pengajuan usulan terminasi, aksi booking dari hasil survei, pemilih rute, dan feedback peta koneksi ke kontrol Ant Design.
- [x] Migrasikan peringatan lokasi pada Analisis Alamat dan status kapasitas pada rencana kabel ke Alert Ant Design.
- [x] Migrasikan feedback error/retry dan loading pada peta dashboard, inventaris tube/core, serta peta sambungan core ke Alert/Spin/Button Ant Design.
- [x] Migrasikan alert impor/peta dan tombol tutup pop-up aset pada Peta Jaringan ke komponen Ant Design.
- [x] Migrasikan notifikasi header ke Button Ant Design; disclosure notifikasi dan submenu mobile masih memakai `<details>` native.
- [x] Ganti disclosure native untuk submenu navigasi, rincian analisis/riwayat/survei, detail kabel, daftar waiting list, folder KMZ, dan filter ikon dengan Collapse/Dropdown Ant Design. Input file tetap memakai elemen file browser yang tersembunyi di balik alur unggah.
- [x] Audit dependency styling lama: hapus stylesheet dan dependency AdminLTE yang tidak dipakai. Bootstrap CSS dipertahankan untuk utilitas layout/form yang masih digunakan; ikon Bootstrap tetap untuk ikon aplikasi dan nama/logo tetap.
- [x] Uji dialog impor/unduh, penutupan dengan Escape, dan editor sambungan core di Chrome pada 1440 × 960 dan 390 × 844, mode terang/gelap. Tidak ada overflow horizontal.
- [x] Ulangi uji Dashboard, toolbar peta, checklist paket, dan tabel Tube & Core setelah migrasi DataTable bersama di desktop/mobile dan mode terang/gelap.
- [x] Ulangi cek Peta Jaringan dan dialog editor setelah migrasi kontrol Peta Sambungan Core; desktop/mobile dan tema terang/gelap lolos.
- [x] Ulangi cek Dashboard/Peta Jaringan, daftar paket, Tube 2, dan filter status di Chrome desktop/mobile mode terang/gelap setelah migrasi terbaru.
- [x] Ulangi cek Analisis Alamat, Analisis Massal, Riwayat Analisis, dan Survei desktop/mobile mode terang/gelap; tidak ada overflow horizontal.
- [x] Uji dialog booking per segmen desktop/mobile dengan API simulasi; titik awal/akhir A/B ikut tersimpan pada payload.
- [x] Cek pemuatan peta, pemilihan paket/aset, Tube & Core, serta alur analisis sampai booking melalui pengujian browser yang dicatat di tahap-tahap di atas.

## Tahap 4 — Halaman pendukung dan pembersihan

- [x] Migrasikan Manajemen Harga dan Estimasi Harga ke tabel, input, status, dan kartu Ant Design.
- [x] Migrasikan Audit Trails, Profil, dan Pengaturan ke tabel, form, deskripsi akun, alert, serta aksi Ant Design.
- [x] Cek Dashboard, Harga, Estimasi Harga, Audit Trails, Profil, dan Pengaturan di Chrome pada 1440 × 960 dan 390 × 844 dalam mode terang dan gelap. Tidak ada overflow horizontal.
- [x] Cek Dashboard, halaman pendukung, Survei, Analisis Alamat, Analisis Massal, dan Riwayat di Chrome pada desktop dan mobile, mode terang/gelap. Tidak ada overflow horizontal atau error render.
- [x] Buka detail riwayat tersimpan di desktop dan mobile; panel Card dan tabel hasil tampil tanpa error.
- [ ] Inventaris komponen dan CSS lama yang sudah tidak dipakai sebelum melepas Bootstrap dan AdminLTE.

## Status keseluruhan

Fondasi bersama dan seluruh rute aplikasi memakai layout/komponen Ant Design untuk navigasi, kartu, tabel, tombol, formulir, dialog, filter, disclosure, dan feedback. Logo Sinergy, nama ATLAS/menu, ikon yang digunakan, serta alur bisnis tetap. Perkiraan progres migrasi UI: 100% untuk migrasi komponen. Bootstrap CSS masih dipakai khusus untuk utility yang belum dipindah dari markup lama; AdminLTE sudah dilepas.

Pemeriksaan terbaru: build produksi lolos. Chrome lokal lolos untuk Dashboard/Peta Jaringan dan panel Tube & Core desktop/mobile dalam mode terang/gelap; checklist paket, tutup dropdown saat klik di luar, filter ikon, Tube 2, serta filter pemakaian dicek kembali setelah dropdown/disclosure dipindah ke Ant Design. Navigasi submenu dengan keyboard lolos di desktop/mobile. Analisis alamat, analisis massal, riwayat, survei, dialog booking per segmen, dan alur booking dengan backend lokal sebelumnya juga lolos pada desktop/mobile. Bundle masih mengeluarkan peringatan ukuran chunk dan externalisasi modul OpenCV yang sudah ada.

Bootstrap CSS tetap menjadi dependensi untuk kelas utilitas yang masih digunakan di markup ATLAS, bukan sebagai sistem komponen. Input file native tetap dipakai hanya di balik alur unggah. Penghapusan Bootstrap secara menyeluruh perlu pekerjaan terpisah untuk mengganti kelas utilitas di seluruh aplikasi; itu bukan bagian dari migrasi komponen ini.
