// Versi aplikasi. Naikkan setiap rilis. CHANGELOG hanya catatan pengembang (tidak ditampilkan di aplikasi).
export const APP_VERSION = '1.7.2';

export const CHANGELOG = [
  { v: '1.7.2', date: 'Dec 2026',
    en: ['Opens from the device copy after 3 seconds when the internet is slow or missing', 'Asks the browser to protect the app storage from automatic cleanup'],
    id: ['Terbuka dari salinan di perangkat setelah 3 detik bila internet lambat atau tidak ada', 'Meminta browser melindungi penyimpanan aplikasi dari pembersihan otomatis'] },
  { v: '1.7.1', date: 'Dec 2026',
    en: ['Check for update now bypasses the browser cache and does not ask for the PIN again'],
    id: ['Cek pembaruan kini melewati cache browser dan tidak menanyakan PIN lagi'] },
  { v: '1.7', date: 'Dec 2026',
    en: ['Returns to the current month after being away; reminder when entering data for another month', 'No Chrome Touch to Search on text', 'Recurring: tick per item, paid status per month, duplicate warning in notes', 'Category and item detail pages with monthly trend vs plan'],
    id: ['Kembali ke bulan berjalan setelah ditinggal; pengingat saat mengisi bulan lain', 'Touch to Search Chrome tidak muncul lagi', 'Rutin: centang per item, status bayar per bulan, peringatan dobel di notes', 'Halaman detail kategori dan item dengan tren bulanan vs plan'] },
  { v: '1.6', date: 'Nov 2026',
    en: ['"Manage" shortcut for recurring items', 'Add a single transaction as its own card', 'Check for update button; version history removed from Settings'],
    id: ['Pintasan "Atur" untuk item rutin', 'Tambah satu transaksi jadi kartu sendiri', 'Tombol cek pembaruan; riwayat versi dihapus dari Pengaturan'] },
  { v: '1.5', date: 'Nov 2026',
    en: ['New cleaner look on every screen: one headline number, categories with budget bars', 'English and Indonesian (Settings → Language)', 'Number format option: Rp70.000.000 or Rp70,000,000', 'Daily totals in Transactions; simpler Budget with Fixed / Recurring toggles'],
    id: ['Tampilan baru yang lebih rapi di semua layar: satu angka utama, kategori dengan bar budget', 'Bahasa Inggris dan Indonesia (Pengaturan → Bahasa)', 'Pilihan format angka: Rp70.000.000 atau Rp70,000,000', 'Total per hari di Transaksi; Budget lebih ringkas dengan tombol Fixed / Rutin'] },
  { v: '1.4', date: 'Nov 2026',
    en: ['Month-over-month trends and comparison with last month', '6-digit PIN app lock', 'Backup reminder moved to Settings', 'No more pull-to-refresh while scrolling'],
    id: ['Tren antar bulan dan perbandingan dengan bulan lalu', 'Kunci aplikasi dengan PIN 6 digit', 'Pengingat backup dipindah ke Pengaturan', 'Tidak ada lagi efek tarik-untuk-memuat-ulang saat menggulir'] },
  { v: '1.3', date: 'Nov 2026',
    en: ['Share backup via Gmail/WhatsApp/Drive', 'Automatic thousand separators', 'Recurring transactions', 'Budget status', 'Gaji Mbak renamed to Gaji ART'],
    id: ['Bagikan backup lewat Gmail/WhatsApp/Drive', 'Titik ribuan otomatis', 'Transaksi rutin', 'Status budget', 'Gaji Mbak menjadi Gaji ART'] },
  { v: '1.2', date: 'Nov 2026', en: ['Security restrictions (Content Security Policy)'], id: ['Pembatasan keamanan (Content Security Policy)'] },
  { v: '1.1', date: 'Nov 2026', en: ['Fixed cost per item, matching the Excel formula', 'Categories aligned with the sheet'], id: ['Fixed cost per item sesuai rumus Excel', 'Kategori disesuaikan dengan sheet'] },
  { v: '1.0', date: 'Nov 2026', en: ['First release: input from notes, dashboard, budget, Excel export'], id: ['Rilis pertama: input dari notes, dashboard, budget, export Excel'] },
];
