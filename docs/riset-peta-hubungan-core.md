# Riset peta hubungan core

## Temuan implementasi saat ini

`CoreSegmentMap.tsx` hanya memasukkan geometri kabel terpilih, alokasi core, ujung kabel, dan titik sambungan tengah ke sumber GeoJSON. Kabel tujuan dimuat oleh panel rincian, tetapi geometrinya tidak digabung ke peta. Tombol detail tujuan mengganti kabel terpilih. Ini menjelaskan mengapa hubungan tidak terlihat menyatu.

## Bukti primer

- Esri mendefinisikan trace sebagai penelusuran fitur berdasarkan konektivitas dari titik awal. Hasil dapat berupa geometri parsial di antara sambungan, bukan selalu seluruh kabel: https://doc.esri.com/en/arcgis-pro/latest/tool-reference/utility-networks/trace.html
- Hasil trace dapat berupa grafik konektivitas maupun geometri. Keduanya melayani kebutuhan berbeda: hubungan logis dan lokasi geografis: https://doc.esri.com/en/arcgis-pro/latest/help/data/utility-network/configure-a-trace.html
- Diagram jaringan merupakan representasi simbolis jaringan, sedangkan path adalah rangkaian ruas dan titik penghubung: https://doc.esri.com/en/arcgis-pro/latest/help/data/utility-network/utility-network-vocabulary.html
- MapLibre menerima GeoJSON sebagai sumber peta dan mendukung penyesuaian batas tampilan. Teknologi peta aplikasi dapat dipertahankan: https://maplibre.org/maplibre-style-spec/sources/ dan https://maplibre.org/maplibre-gl-js/docs/examples/fit-to-the-bounds-of-a-linestring/

## Rekomendasi untuk ATLAS

Satu popup berisi peta lebar dengan seluruh hubungan core yang tercatat, serta strip diagram hubungan yang tersinkron. Pilihan tube dan core menentukan titik awal trace. Memilih kabel tujuan menyorotnya dalam peta yang sama, tanpa mengganti konteks.

Peta menampilkan kabel asal dan tujuan dengan label nama kabel serta tube/core. Titik sambung diberi marker khusus. Klik marker membuka panel pencatatan: aset sambungan, kabel asal, tube/core asal, kabel tujuan, tube/core tujuan, lalu tinjauan sebelum simpan.

Warna tube ditampilkan sebagai swatch identitas. Sorotan jalur terpilih memakai warna semantik tersendiri; status pemakaian memakai badge agar tidak bertabrakan dengan warna tube.

Trace mengikuti relasi core yang tersimpan, bukan kedekatan geometri. Pada sambungan tengah, sisi menuju A/B menentukan bagian serat yang dilalui. Jika sisi belum diketahui, tampilkan relasi dan geometri kabel sebagai konteks tetapi beri status arah belum diketahui; jangan menandai seluruh kabel sebagai jalur pasti. Berhenti pada data hilang dan tandai batas penelusuran. Deduplikasi dengan ID sambungan dan identitas kabel/core/sisi, batasi penelusuran, tangani siklus serta percabangan secara eksplisit.

Sambungan perlu dibedakan antara rencana, tercatat, dan terkonfirmasi fisik sesuai status data yang benar-benar tersedia. Relasi balik diperiksa melalui grup sambungan, bukan diasumsikan valid. Perubahan menggunakan API validasi yang ada, pemeriksaan revisi, dan perlindungan alokasi aktif.

## Urutan implementasi yang diusulkan

1. Gabungkan geometri kabel asal dan semua kabel tujuan langsung; marker sambungan dan diagram sederhana dalam satu popup.
2. Tambahkan trace beberapa sambungan dengan pemotongan geometri sesuai sisi dan posisi sambungan.
3. Tambahkan pencatatan dari marker peta menggunakan editor yang ada dan tinjauan pasangan core sebelum simpan.

Dokumen ini merupakan hasil riset dan usulan desain, bukan pernyataan bahwa fitur telah diimplementasikan.
