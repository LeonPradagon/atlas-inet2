# Plan peta sambungan core terpadu

Status: implementasi selesai; pemeriksaan kode dan integrasi lokal selesai. Pemeriksaan visual di browser masih perlu dilakukan pengguna.

## Tujuan

Pengguna memahami core tersambung ke mana, melihat hubungan balik, dan mencatat sambungan dalam satu popup. Dasar riset: [riset peta hubungan core](riset-peta-hubungan-core.md). Dokumen ini menggantikan pola navigasi “Ikuti sambungan” pada bagian popup di plan tube lama. Aturan keselamatan alokasi dan transaksi dari plan lama tetap berlaku. Format tampilan Tube Biru, Core 5; tanpa pemisah titik tengah.

## Tampilan dan interaksi

1. Header berisi kabel asal, pilihan tube dan core, serta tombol Tampilkan semua sambungan. Kabel asal tetap menjadi konteks ketika pengguna memilih kabel tujuan.
2. Peta selebar popup menampilkan ruas serat yang ditelusuri dengan warna, sisa kabel sebagai konteks abu-abu, marker titik sambung, dan label tube/core. Untuk sambungan tengah, garis warna dipotong menurut posisi dan sisi serat yang dicatat. Fit seluruh hasil saat membuka popup atau mengganti core; memilih marker hanya menyorot lokasi dan tidak mengubah zoom tanpa aksi pengguna.
3. Diagram simpul di bawah peta memperlihatkan kabel/core asal, aset sambungan, dan kabel/core tujuan. Diagram dan peta saling menyorot saat diklik. Percabangan memiliki cabang sendiri; hubungan balik tidak digambar dua kali.
4. Panel rincian ringkas muncul ketika marker dipilih. Muat nama aset, pasangan core, kondisi pencatatan, hubungan balik, dan aksi Edit sambungan. Desktop menggunakan panel samping yang dapat ditutup; layar kecil menggunakan panel di bawah peta. Hindari beberapa area scroll vertikal yang bersarang.
5. Warna tube hanya menjadi swatch identitas dengan teks. Warna garis membedakan core awal, core yang tersambung, dan kabel konteks; marker amber menandai arah yang perlu diperiksa. Warna saja tidak menjadi pembeda.

## Pencatatan dari peta

1. Pilih marker ujung atau titik sambungan yang sudah tercatat. Tambah sambungan memakai kandidat aset dari mekanisme yang ada; kedekatan hanya menyaring kandidat, bukan membuktikan sambungan.
2. Form telah terisi kabel/core asal dan aset sambungan. Pilih jenis sambungan, kabel tujuan, tube/core tujuan, dan sisi serat jika berada di tengah kabel.
3. Tampilkan ringkasan visual sebelum disimpan. Penggantian hubungan menampilkan pasangan lama dan baru serta dampak booking.
4. Simpan melalui validasi server yang ada: hak akses, revisi data, alasan untuk perubahan core aktif, dan pembaruan kedua sisi dalam satu transaksi. Jangan membuat API penulisan alternatif yang melewati aturan ini.
5. Setelah sukses, perbarui graph, kedua inventaris kabel, dan ringkasan peta. Jika gagal, pertahankan isian dan tampilkan alasan. Verifikasi fisik tetap merupakan langkah terpisah.

## Model penelusuran

- Endpoint baca trace di server menerima ID kabel dan ID/nomor core internal; referensi warna hanya label. Validasi akses pada semua data yang dikembalikan.
- Hasil memuat nodes, edges, geometri ruas, lokasi sambungan, referensi tube/core, status data, batas trace, dan peringatan. Sertakan ID serta revisi kabel untuk editor.
- Gunakan identitas kabel, core internal, titik/posisi dan sisi untuk state traversal. Gunakan connectionGroupId untuk satu hubungan dua arah. Core yang sama pada dua sisi potongan tidak otomatis dianggap serat kontinu.
- Pada midspan, potong geometri sesuai posisi dan sisi serat. Sisi belum diketahui: tampilkan hubungan tercatat dan kabel sebagai konteks abu-abu, tandai ketidakpastian, hentikan traversal melalui sisi tersebut. Jangan mewarnai kabel penuh seolah-olah seratnya sudah terbukti tersambung.
- Siklus memiliki penanda kembali ke core yang sudah ditampilkan dan tidak diulang. Percabangan hanya ditampilkan jika benar-benar tercatat dan sesuai jenis perangkat; jangan menyimpulkan splitter dari banyak kandidat dekat kabel.
- Batas awal 100 state kabel/core/sisi dan 20 perpindahan sambungan. Jika tercapai, hasil ditandai terpotong dan pengguna dapat memilih titik awal baru. Nilai batas harus dapat disesuaikan server.
- Rencana, catatan sambungan, dan konfirmasi fisik dibedakan hanya menurut status yang benar-benar tersedia di data. Relasi balik hilang atau berbeda diberi peringatan; pembacaan tidak memperbaikinya otomatis.

## Tahap implementasi

1. Buat layanan pembentuk graph dan endpoint trace baca dengan data parsial serta batas penelusuran yang eksplisit.
2. Gabungkan geometri pada MapLibre; tambahkan marker sambungan dan label core serta fit seluruh hasil.
3. Buat diagram simpul tersinkron, seleksi hubungan, legenda, dan panel rincian responsif memakai skill Impeccable.
4. Integrasikan editor dari marker menggunakan alur simpan lama; tangani refresh, konflik revisi, dan isian belum disimpan ketika ganti core atau tutup popup.
5. Uji graph dan penyimpanan dengan fixture bermakna, lalu periksa visual desktop dan layar kecil. Tidak mengubah data operasional untuk fixture.

## Uji plan melalui skenario

| Skenario | Hasil yang wajib terlihat | Risiko yang ditutup |
| --- | --- | --- |
| Backbone Tube Biru Core 2 tersambung ke Feeder Tube Biru Core 1 di closure | Dua kabel dan satu marker closure dalam satu peta; satu hubungan dalam diagram; balik konsisten | Harus pindah detail untuk memahami pasangan |
| A tersambung B lalu C | Tiga kabel tetap terlihat; klik C hanya menyorot C | Konteks kabel asal hilang |
| Sambungan tengah pada 97,2 m menuju A | Garis warna berhenti di posisi sambungan; sisa kabel abu-abu sebagai konteks | Seluruh kabel disalahartikan tersambung |
| Sisi sambungan tengah belum diketahui | Label arah belum diketahui, garis konteks terpisah dari hasil pasti | Mengarang kontinuitas |
| Kabel berdekatan tetapi tanpa relasi | Tidak masuk hasil trace; boleh muncul sebagai kandidat saat edit | Kedekatan dianggap bukti |
| Dua core bernomor 5 di tube berbeda | Tetap menjadi dua identitas core berbeda | Salah pasangan karena nomor lokal sama |
| A kembali ke B kemudian A | Diagram menandai siklus; tidak ada request atau node berulang tanpa batas | Loop penelusuran |
| Hubungan balik hilang/berbeda | Peringatan pada pasangan; hasil yang diketahui tetap tampil | Klaim sambungan timbal balik palsu |
| Kabel tujuan terhapus, gagal dimuat, atau tidak boleh diakses | Batas hasil jelas; tidak membocorkan rincian tanpa izin | Seluruh popup gagal atau kebocoran data |
| Dua geometri kabel tidak bertemu persis pada aset sambungan | Marker memakai lokasi aset yang diketahui; tampilkan peringatan selisih, jangan ubah geometri kabel | Menggambar sambungan geografis palsu |
| Core aktif diganti oleh petugas biasa | Server menolak; admin mengikuti aturan alasan dan dampak | Alokasi booking berubah tanpa kewenangan |
| Data berubah saat editor terbuka | Konflik revisi; isian dipertahankan untuk ditinjau setelah muat ulang | Menimpa perubahan pengguna lain |
| Simpan sisi tujuan gagal | Seluruh transaksi batal; kedua sisi tetap seperti semula | Sambungan setengah tersimpan |
| Belum ada sambungan atau posisi pemakaian lama tidak diketahui | Status kosong eksplisit; pemakaian level kabel berlabel posisi belum tercatat | Mengarang jalur penggunaan |
| Melebihi batas trace | Bagian tersedia tetap terlihat; tanda hasil belum lengkap | Klaim hasil lengkap dan beban tanpa batas |
| Peta dasar gagal | Diagram dan editor tetap bisa digunakan | Ketergantungan pencatatan pada tile peta |
| Layar kecil, keyboard, atau buta warna | Aksi dan fokus dapat dijangkau, label terbaca, diagram bisa digeser horizontal | Informasi hanya terbaca melalui warna/hover |

## Hasil uji plan

Plan awal diperketat pada empat titik: arah midspan tidak ditebak; kabel konteks dibedakan dari arah serat yang diketahui; relasi balik diperiksa; trace dibatasi 100 state dan 20 perpindahan.

### Implementasi

- Endpoint trace hanya membaca data. Popup menampilkan kabel dengan warna netral dan mewarnai hanya rentang serat yang dilalui. Sambungan midspan membatasi garis sesuai posisi dan sisi serat; arah yang belum diketahui tetap sebagai konteks, tanpa garis jalur yang menyesatkan. Marker titik sambungan, label tube/core, dan diagram arah berada dalam satu tampilan.
- Memilih garis, marker, atau baris diagram menyorot kabel/titik yang sama dan memperbarui panel rincian di samping peta. Pada layar kecil panel berpindah ke bawah peta.
- Catatan satu sisi, pasangan yang tidak cocok, dan arah midspan yang belum diketahui ditandai serta diberi peringatan. Relasi yang tidak diketahui arahnya menghentikan penelusuran.
- Diagram menandai sambungan yang kembali ke core yang sudah ditampilkan sebagai siklus. Jalur berulang tidak diteruskan tanpa batas.
- Isian sambungan atau aset ujung yang belum disimpan memerlukan konfirmasi sebelum popup ditutup, core diganti, target sambungan lain dibuka, atau pengguna berpindah kembali ke editor.
- Pengeditan dan pengaturan aset ujung memakai endpoint serta transaksi lama; tidak ada jalur tulis khusus dari peta.

### Hasil verifikasi

| Pemeriksaan | Hasil |
| --- | --- |
| Build TypeScript server | Lulus |
| TypeScript frontend | Lulus |
| Unit graph trace | 5 skenario lulus: sambungan dua arah, midspan tanpa arah (kabel tujuan tetap konteks), batas posisi midspan, relasi satu sisi, siklus nyata, dan batas trace |
| Unit pemotongan geometri | 2 skenario lulus: ruas dipotong di kedua sisi titik ukur; rentang dibatasi ke geometri dan data koordinat/rentang tidak valid ditolak |
| Integrasi lokal | Lulus; booking, alokasi, dan sambungan dibandingkan sebelum/sesudah trace tetap sama; seluruh fixture di-rollback |
| `git diff --check` | Lulus; hanya peringatan konversi line ending dari Git |
| Build bundler Vite | Lulus. Build memberi peringatan OpenCV mengexternalisasi modul Node dan beberapa chunk di atas 500 kB; tidak ada error build. |
| Visual browser desktop dan mobile | Belum diinspeksi melalui browser pada sesi ini |

Kriteria data booking dan penelusuran graph sudah diverifikasi. Pemeriksaan visual akhir tetap diperlukan untuk memastikan hasil peta sesuai data nyata serta ukuran layar yang dipakai.
