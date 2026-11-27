# InvoiceKu

Rilis awal InvoiceKu untuk Android dan web. Pemilik usaha menggunakan akun yang sama di kedua platform. Pelanggan membuka tautan invoice di browser.

## Menjalankan web

Memerlukan Node.js 22+ dan pnpm.

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Buka [http://127.0.0.1:4173](http://127.0.0.1:4173). Buat akun dan simpan kode pemulihan yang muncul. Isi profil usaha dan instruksi transfer di **Pengaturan**, lalu pilih **Buat invoice**. Pelanggan dapat ditambahkan langsung dari editor. Gunakan **Simpan dan pratinjau**, kemudian **Terbitkan**. Detail invoice menyediakan PDF, tautan pelanggan, pembayaran, dan kuitansi.

`pnpm dev` menjalankan aplikasi dalam mode pengembangan. `pnpm test` menguji perhitungan, penerbitan serentak, pembayaran berulang, snapshot PDF, hak akses, tautan publik, dan pemulihan akun.

## Mencoba APK Android

File uji tersedia di `output/android/InvoiceKu-debug.apk`. Android 7 (API 24) atau lebih baru memerlukan WebView yang mutakhir.

Untuk ponsel fisik dalam Wi-Fi yang sama, jalankan server di Windows dengan:

```powershell
$env:HOST='0.0.0.0'
pnpm start
```

Buka `http://IP-KOMPUTER:4173` di browser ponsel untuk memastikan server terjangkau. Gunakan URL itu sebagai **Alamat server** di APK. Pada Android Emulator standar gunakan `http://10.0.2.2:4173`. Masuk dengan akun yang dibuat di web. Gunakan akun dan data uji untuk build debug lewat HTTP. Aplikasi Android meminta login lagi setelah proses aplikasi dimulai ulang.

Untuk membangun ulang, siapkan JDK 21 dan Android SDK Platform 36, lalu atur `JAVA_HOME` serta `ANDROID_HOME` atau buka folder `android` lewat Android Studio. Dari root proyek:

```powershell
pnpm android:sync
./android/gradlew.bat -p android assembleDebug
```

Hasil Gradle berada di `android/app/build/outputs/apk/debug/app-debug.apk`. `VITE_API_ORIGIN` dapat menetapkan alamat bawaan saat build. Alamat backend produksi menggunakan HTTPS. Untuk distribusi, buat bundle rilis yang ditandatangani dengan keystore milik pemilik aplikasi.

## Penyimpanan dan pengaturan server

- Data lokal disimpan di `data/postgres` menggunakan PGlite, dengan satu proses server sebagai pemilik database. Simpan cadangan direktori ketika server berhenti.
- Untuk PostgreSQL terpisah, isi `DATABASE_URL`. Skema dibuat saat server mulai. PDF tersimpan privat sebagai data biner di PostgreSQL. Worker membaca antrean dari database dan memakai snapshot invoice.
- `HOST` dan `PORT` mengatur alamat dengar. `DATA_DIR` mengatur lokasi data PGlite. `PUBLIC_ORIGIN` menetapkan URL yang dipakai tautan pelanggan, misalnya `https://invoice.example.com`.
- Untuk penggunaan melalui internet, set `PUBLIC_ORIGIN` ke URL HTTPS. Backend mewajibkan HTTPS dan cookie `Secure` saat pengaturan tersebut aktif. `TRUST_PROXY=1` mempercayai proxy loopback. Jika proxy berjalan di host terpisah, isi alamat IP atau subnet proxy yang tepercaya. Batasi akses langsung ke port Node dan konfigurasikan proxy untuk menimpa header `X-Forwarded-*`.
- Tautan pelanggan berlaku 90 hari dan dapat dicabut dari detail invoice. Tautan dari server lokal dapat dibuka oleh perangkat yang dapat menjangkau server tersebut.
- Perlakukan URL tautan pelanggan sebagai rahasia. Redaksi path `/i/…` dan `/api/public/…` dari log pada reverse proxy. Jika cadangan database dari versi sebelum audit pernah diakses pihak lain, cabut tautan lama dari detail invoice.
- Pembatasan permintaan berlaku per proses. Untuk beberapa proses backend, terapkan juga pembatasan terpusat di depan backend.
- Penerbitan dan transaksi memerlukan koneksi ke server. Kelebihan bayar disimpan terpisah dari alokasi invoice dan dapat dicatat sebagai refund manual. Rilis awal menggunakan kode pemulihan akun yang disimpan pengguna.

Tahap berikutnya dalam blueprint mencakup operasional tim, penawaran, nota kredit, pengingat dan laporan, lalu otomasi pembayaran. iOS menyusul setelah Android dan web.
