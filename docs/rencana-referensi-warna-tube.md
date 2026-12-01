# Rencana referensi warna tube dan nomor core

Tanggal 30 November 2026.

Status keputusan utama uji plan telah disetujui. Implementasi fitur sesuai plan belum dimulai.

## Keputusan pengguna

- Tube ditampilkan memakai nama warna.
- Core tetap memakai angka yang dimulai dari 1 pada setiap tube.
- Format referensi pengguna adalah **Tube Merah · Core 3**.
- Tube Merah · Core 3 dan Tube Biru · Core 3 merujuk ke dua serat berbeda.
- Nama kabel disertakan ketika referensi dapat melibatkan beberapa kabel.

## Kondisi saat ini

Panel Tube & Core mengelompokkan serat berdasarkan nomor core kabel dengan asumsi 12 core per tube. Referensi panel dan sambungan saat ini memakai nomor tube. Catatan core memiliki ID unik dan nomor berurutan dalam kabel untuk kebutuhan penyimpanan dan alokasi.

Asumsi 12 core per tube perlu ditampilkan sebagai informasi konfigurasi yang belum dikonfirmasi ketika spesifikasi fisik kabel belum tersedia.

## Rancangan implementasi

1. Tambahkan konfigurasi susunan tube pada kabel, mencakup jumlah core per tube dan urutan warna tube. Kebutuhan konfigurasi ini merupakan usulan teknis yang perlu disesuaikan dengan spesifikasi kabel perusahaan.
2. Tetapkan pemetaan setiap serat ke tube dan nomor core di dalam tube. Identitas serat mengacu pada ID unik sehingga perubahan label tidak memindahkan alokasi.
3. Buat pemformat referensi bersama untuk menampilkan nama warna tube dan nomor core.
4. Terapkan referensi bersama pada panel Tube & Core, editor sambungan, pilihan core, usulan alokasi, dan detail booking.
5. Tampilkan indikator warna kecil beserta nama warna yang terbaca dalam tema terang dan gelap.
6. Untuk kabel yang susunan warnanya belum dikonfirmasi, tampilkan penanda konfigurasi belum tercatat dan sediakan referensi tube sementara yang jelas.
7. Pertahankan keterlacakan booking dan sambungan lama melalui ID serat. Data lama mendapatkan label warna setelah pemetaan kabel tersedia.

## Penempatan editor dan alur navigasi yang disetujui

Tab **Tube & Core** menjadi tempat melihat dan mengedit serat individual. Isinya mencakup daftar tube berdasarkan warna, nomor core dalam tube, status pemakaian, sambungan ujung A/B dan titik tengah jalur, serta aksi edit per core.

Tab **Detail & verifikasi** memuat informasi kabel, koordinat dan pemilihan aset Ujung A/B, sumber pemeriksaan, catatan pemeriksaan, dan status verifikasi kabel. Pemilihan aset ujung berlaku untuk seluruh core dalam kabel.

Alur pengguna:

1. Buka Tube & Core, pilih tube berdasarkan warna, lalu pilih core.
2. Buka editor sambungan pada core tersebut. Editor menampilkan aset ujung kabel yang menjadi lokasi sambungan.
3. Jika aset ujung belum tercatat, tampilkan alasan field terkunci dan tombol **Atur ujung kabel**. Tombol membuka tab Detail & verifikasi dan menggulir ke pemilihan aset ujung.
4. Pilih aset ujung dari kandidat yang tersedia atau pencarian aset manual. Konfirmasi harus didasarkan pada catatan lapangan atau inventaris.
5. Kembali ke editor core dan isi jenis sambungan, port, atau kabel serta referensi core tujuan sesuai jenis sambungan.
6. Gunakan **Simpan sambungan** di dekat editor untuk menyimpan perubahan core.
7. Gunakan **Verifikasi kabel** setelah pemeriksaan keseluruhan selesai, dengan sumber dan catatan pemeriksaan.

Penyimpanan perubahan ujung kabel dan sambungan harus menangani ketergantungan aset ujung secara konsisten. Perubahan aset ujung perlu meninjau sambungan lama yang bergantung pada aset tersebut agar tidak meninggalkan referensi yang keliru.

Penempatan tab dan navigasi ini sudah disetujui. Implementasi editor dan pencarian aset manual masih direncanakan.

## Popup peta segmen yang disetujui

Peta utama digunakan untuk melihat jaringan dan memilih kabel. Pada semua core, tombol **Lihat di peta** membuka popup peta khusus, termasuk core tanpa sambungan atau alokasi. Popup otomatis memusatkan dan memperbesar tampilan ke segmen kabel yang dipilih.

Popup memuat:

- Pilihan tube berdasarkan warna dan pilihan nomor core dalam tube.
- Jalur kabel, aset Ujung A/B, dan titik sambungan di tengah jalur.
- Sorotan ruas yang dibooking atau terpakai oleh core terpilih, termasuk pelanggan dan status booking apabila tercatat.
- Rincian sambungan ke kabel lain dengan format Tube [warna] · Core [angka] pada kedua sisi.
- Aksi **Ikuti sambungan** pada titik peralihan untuk memeriksa segmen berikutnya.
- Status data belum tercatat ketika informasi sambungan atau penggunaan ruas belum tersedia.

Mengganti pilihan tube atau core memperbarui sorotan dan rincian di popup. Posisi peta utama tetap tersimpan ketika popup dibuka atau ditutup.

Peta menampilkan geometri ruas dan lokasi sambungan dari data tersimpan. Penggunaan yang hanya tercatat pada level kabel harus diberi keterangan bahwa posisi ruas belum tercatat.

Kriteria penerimaan tambahan:

- Saat dibuka, popup fokus ke segmen yang dipilih.
- Pilihan tube dan core selalu mengacu pada ID serat yang sesuai.
- Penggunaan dan sambungan berubah sesuai core terpilih.
- Core tanpa sambungan atau alokasi menampilkan status yang jelas.
- Popup dapat digunakan pada desktop dan mobile, dengan fokus keyboard serta tombol tutup yang mudah dijangkau.

Fitur ini dicatat sebagai rencana implementasi.

## Hasil uji plan

Keputusan saat uji plan:

- Perubahan susunan pada kabel yang sudah memiliki booking atau sambungan harus menampilkan pratinjau pemetaan serat lama ke referensi tube/core baru, kemudian dikonfirmasi pengguna. ID serat dipertahankan. Keputusan ini disetujui.
- Penggunaan template susunan kabel disetujui melalui contoh 2 tube × 12 core untuk kabel 24 core. Susunan tetap dapat disesuaikan dengan spesifikasi kabel.
- Akses popup untuk semua core, termasuk yang belum memiliki sambungan, disetujui setelah tinjauan mockup. Data contoh pada mockup merupakan ilustrasi.

- Admin mengatur template susunan tube pada **Detail & verifikasi**. Pengaturan mencakup jumlah core per tube, urutan warna, dan pratinjau pemetaan serat. Disetujui pengguna.
- Template awal memakai 12 core per tube dan urutan warna sementara yang disepakati. Jumlah tube mengikuti kapasitas kabel, misalnya kabel 24 core menjadi dua tube.
- Susunan dan warna dapat disesuaikan per kabel dengan spesifikasi fisiknya serta daftar warna perusahaan ketika tersedia.
- Kabel lama diberi penanda **Susunan tube belum dikonfirmasi** sampai konfigurasi diperiksa. Penanda ini terpisah dari status pemeriksaan sambungan dan status alokasi booking.

## Template warna sementara yang disetujui

Urutan awal adalah Biru, Oranye, Hijau, Cokelat, Abu-abu, Putih, Merah, Hitam, Kuning, Ungu, Merah muda, dan Toska.

Template ini dapat disesuaikan dengan nama serta urutan warna dari pengguna atau perusahaan. Template sementara diberi penanda bahwa susunan fisik belum dikonfirmasi. Penggantian template pada kabel yang sudah memiliki data mengikuti pratinjau pemetaan dan konfirmasi yang telah disetujui.

Contoh awal memakai 12 core per tube. Kabel 24 core menggunakan dua warna pertama, kabel 48 core menggunakan empat warna pertama, dan kabel 96 core menggunakan delapan warna pertama. Jumlah core per tube tetap merupakan konfigurasi kabel.

Untuk lebih dari 12 tube, warna diulang dengan penanda kelompok, misalnya **Biru · Kelompok 2**. Keputusan ini disetujui. Menurut pengguna, kapasitas maksimum dalam data saat ini adalah 144 core sehingga 12 tube mencukupi ketika tiap tube berisi 12 core. Batas data tersebut belum diperiksa langsung dan tidak dijadikan batas kapasitas sistem.

## Keputusan lanjutan uji plan

- Perubahan aset ujung yang sudah memiliki sambungan harus menampilkan daftar sambungan terdampak untuk ditinjau sebelum disimpan. Disetujui pengguna.
- Untuk pemakaian lama tanpa posisi ruas, popup menampilkan status pemakaian pada level kabel dengan keterangan **Posisi ruas belum tercatat**. Sorotan ruas muncul setelah data posisi tersedia. Disetujui pengguna.
- Pemisahan **Simpan sambungan** dan **Verifikasi kabel** disetujui pengguna. Teknisi dapat menyimpan sambungan core yang sudah diperiksa secara bertahap. Status kabel tetap belum diverifikasi sampai pemeriksaan keseluruhan selesai dan sumber pemeriksaan diisi. Sebagai contoh, sambungan Tube Biru Core 1–4 dapat disimpan lebih dahulu ketika core lain masih menunggu pemeriksaan.

## Aturan verifikasi dan perubahan sambungan yang disetujui

- Perubahan sambungan pada kabel terverifikasi disimpan dengan status pemeriksaan kabel menjadi **Perlu diperiksa ulang**. Riwayat pemeriksaan sebelumnya dipertahankan.
- Perubahan sambungan fisik pada core yang dibooking atau terpakai hanya dapat dilakukan admin. Sebelum menyimpan, tampilkan booking terdampak dan wajibkan catatan alasan perubahan.
- Setiap core memiliki penanda **Sudah diperiksa**. Pengguna dapat menandai beberapa core sekaligus, termasuk seluruh tube.
- **Verifikasi kabel** tersedia setelah seluruh core sudah diperiksa, data sambungan yang diisi valid, dan sumber pemeriksaan dipilih.
- Core tersedia dapat dikonfirmasi kosong tanpa mengisi sambungan.
- Server menerapkan aturan pemeriksaan dan hak akses yang sama dengan antarmuka.

## Hak akses dan konsistensi sambungan yang disetujui

- Jika sambungan terkait perlu diperiksa ulang, booking aktif tetap tercatat dan kapasitasnya tetap teralokasi. Detail booking menampilkan peringatan pemeriksaan sambungan. Status pemeriksaan tidak membebaskan alokasi core. Disetujui pengguna.

- Konfigurasi warna, susunan tube, dan aset Ujung A/B hanya dapat diubah admin.
- Petugas yang memiliki kewenangan pencatatan hasil pemeriksaan dapat mengedit sambungan pada core tersedia.
- Sambungan antarcore dicatat secara timbal balik pada kedua kabel dalam satu transaksi. Jika satu sisi gagal disimpan, seluruh perubahan dibatalkan.
- Jika data sambungan berubah sejak editor dibuka, penyimpanan ditolak dan pengguna diminta memuat data terbaru sebelum meninjau kembali perubahan. Disetujui pengguna.
- Tujuan yang sudah tersambung pada titik dan sisi yang dipilih harus melalui aksi **Ganti sambungan** dengan pratinjau hubungan lama dan baru serta konfirmasi. Kedua sisi diperbarui dalam satu transaksi. Aturan admin dan alasan perubahan berlaku jika core terkait dibooking atau terpakai. Disetujui pengguna.

## Kriteria penerimaan

- Referensi tampil sebagai Tube [warna] · Core [angka].
- Nomor core dimulai dari 1 pada setiap tube sesuai konfigurasi.
- Dua tube dengan nomor core yang sama tetap dapat dipilih dan dicatat sebagai serat berbeda.
- Referensi pada panel, sambungan, dan booking menunjuk ID serat yang sama.
- Label warna tetap terbaca saat indikator berwarna kurang terlihat.
- Kabel yang belum memiliki konfigurasi memperlihatkan status tersebut dengan jelas.
- Booking, status pemakaian, dan sambungan yang sudah tersimpan tetap terhubung ke serat asalnya.
