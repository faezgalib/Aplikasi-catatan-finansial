// Parser catatan: mengubah teks bebas (satu item per baris) menjadi daftar transaksi.
// Modul murni tanpa akses DOM / storage supaya bisa dites dengan Node.

const MONTHS_ID = {
  jan: 1, januari: 1, feb: 2, februari: 2, mar: 3, maret: 3, apr: 4, april: 4,
  mei: 5, may: 5, jun: 6, juni: 6, jul: 7, juli: 7, agu: 8, agt: 8, agus: 8, agustus: 8, aug: 8,
  sep: 9, sept: 9, september: 9, okt: 10, oct: 10, oktober: 10, nov: 11, november: 11,
  des: 12, dec: 12, desember: 12,
};

// Angka + satuan opsional. Contoh: 35000, 35.000, 35,000, 35rb, 35 ribu, 35k, 1,5jt, 1.5 juta, Rp 35.000
const AMOUNT_RE = /(?:rp\.?\s*)?(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?)\s*(rb|ribu|k|jt|juta)?(?![\w])/gi;

const pad = (n) => String(n).padStart(2, '0');

export function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9À-ɏ\s']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Ubah token angka + satuan menjadi rupiah.
 * @param {string} num  bagian angka, mis. "35.000" atau "1,5"
 * @param {string} unit satuan, mis. "rb", "jt"
 * @param {object} opts { smallNumberThousands }
 * @returns {{value:number, assumed:boolean}}
 */
export function toRupiah(num, unit, opts = {}) {
  const u = (unit || '').toLowerCase();
  const grouped = /^\d{1,3}([.,]\d{3})+$/.test(num);
  let base;
  if (grouped) {
    base = Number(num.replace(/[.,]/g, ''));
  } else if (/^\d{1,3}([.,]\d{3})+[.,]\d{1,2}$/.test(num)) {
    // 35.000,50 -> buang sen
    base = Number(num.replace(/[.,]\d{1,2}$/, '').replace(/[.,]/g, ''));
  } else {
    base = Number(num.replace(',', '.'));
  }
  if (!Number.isFinite(base)) return { value: NaN, assumed: false };
  let mult = 1;
  if (u === 'rb' || u === 'ribu' || u === 'k') mult = 1e3;
  else if (u === 'jt' || u === 'juta') mult = 1e6;
  let assumed = false;
  if (!u && !grouped && base > 0 && base < 1000 && opts.smallNumberThousands !== false) {
    // "kopi 35" biasanya berarti 35 ribu
    mult = 1e3;
    assumed = true;
  }
  return { value: Math.round(base * mult), assumed };
}

/** Cari tanggal di awal baris. Mengembalikan {date:'YYYY-MM-DD', rest} atau null. */
export function extractLeadingDate(line, refYear) {
  const s = line.trim();
  // 12/11, 12-11, 12/11/26, 12/11/2026
  let m = s.match(/^(\d{1,2})[/\-](\d{1,2})(?:[/\-](\d{2,4}))?(?=\s|$|[:.,-])\s*[:.,-]?\s*/);
  if (m) {
    const d = +m[1], mo = +m[2];
    let y = m[3] ? +m[3] : refYear;
    if (y < 100) y += 2000;
    if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12) {
      return { date: `${y}-${pad(mo)}-${pad(d)}`, rest: s.slice(m[0].length) };
    }
  }
  // "12 nov", "12 november 2026", opsional diawali nama hari
  m = s.match(/^(?:(?:senin|selasa|rabu|kamis|jumat|jum'at|sabtu|minggu|ahad)\s*,?\s*)?(\d{1,2})\s+([a-z]+)\.?(?:\s+(\d{4}))?(?=\s|$|[:.,-])\s*[:.,-]?\s*/i);
  if (m && MONTHS_ID[m[2].toLowerCase()]) {
    const d = +m[1], mo = MONTHS_ID[m[2].toLowerCase()];
    const y = m[3] ? +m[3] : refYear;
    if (d >= 1 && d <= 31) return { date: `${y}-${pad(mo)}-${pad(d)}`, rest: s.slice(m[0].length) };
  }
  return null;
}

function cleanDesc(s) {
  return s
    .replace(/\brp\.?\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:=\-–—.,+*•]+|[\s:=\-–—.,*•@]+$/g, '')
    .trim();
}

/** Pecah satu baris menjadi beberapa segmen jika ada pemisah "; " atau ", " dan tiap segmen punya angka. */
function splitSegments(line) {
  const parts = line.split(/;\s*|,\s+(?=\D)/);
  if (parts.length > 1 && parts.every((p) => /\d/.test(p))) return parts;
  return [line];
}

/** Parse satu segmen "item jumlah". */
function parseSegment(seg, opts) {
  const matches = [...seg.matchAll(AMOUNT_RE)];
  if (!matches.length) return null;
  // Ambil angka terakhir yang wajar (item bisa mengandung angka, mis. "aqua 2 galon 40rb")
  let pick = null;
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i];
    const r = toRupiah(m[1], m[2], opts);
    if (r.value > 0) { pick = { m, r }; break; }
  }
  if (!pick) return null;
  const { m, r } = pick;
  const desc = cleanDesc(seg.slice(0, m.index) + ' ' + seg.slice(m.index + m[0].length));
  return { desc, amount: r.value, assumedThousands: r.assumed };
}

/**
 * Parse catatan lengkap.
 * - Satu item per baris: "Kopi 35000", "Bensin 150rb", "Listrik 503.000"
 * - Tanggal opsional di awal baris ("12/11 kopi 35k") atau sebagai judul baris ("12 Nov")
 * - Baris diawali "+" dianggap pemasukan
 * @returns {{entries: Array, skipped: Array<string>}}
 */
export function parseNotes(text, opts = {}) {
  const refYear = opts.refYear || new Date().getFullYear();
  const entries = [];
  const skipped = [];
  let currentDate = opts.defaultDate || null;

  const lines = String(text || '').split(/\r?\n/);
  for (const raw of lines) {
    let line = raw.replace(/^\s*(?:[-*•▪◦·]|\d{1,2}[.)](?=\s))\s*/, '').trim();
    if (!line) continue;

    let date = null;
    const d = extractLeadingDate(line, refYear);
    if (d) {
      if (!d.rest.trim()) { currentDate = d.date; continue; } // baris judul tanggal
      date = d.date;
      line = d.rest;
    }

    let isIncome = false;
    if (/^\+/.test(line)) { isIncome = true; line = line.replace(/^\+\s*/, ''); }

    for (const seg of splitSegments(line)) {
      const p = parseSegment(seg, opts);
      if (!p || !p.desc) { skipped.push(raw.trim()); continue; }
      entries.push({
        desc: p.desc,
        amount: p.amount,
        date: date || currentDate,
        isIncome,
        assumedThousands: p.assumedThousands,
        raw: raw.trim(),
      });
    }
  }
  return { entries, skipped };
}

const set = (s) => new Set(s.split(/\s+/));
// Kata umum yang tidak menunjuk ke kategori mana pun.
const COMMON = set(`dan di ke dari yang untuk buat sama lagi beli bayar bayaran makan minum isi ulang baru lama besar kecil pagi siang sore malam
  hari minggu bulan tahun bulanan mingguan harian senin selasa rabu kamis jumat sabtu anak anak2 istri suami papa mama kakak adik rumah kantor
  transfer cash tunai via online total sisa biaya uang harga pcs bungkus porsi botol kotak the for and with buy pay from`);

// ---------- pengetahuan bawaan tentang makanan ----------
// Bahan mentah + cara masak = makanan jadi: "ayam goreng", "fried chicken".
const RAW_ID = set('ayam ikan daging sapi kambing bebek telur tahu tempe udang cumi kepiting kerang lele gurame iga sayur terong kentang singkong pisang jagung roti ubi');
const COOKED_ID = set('goreng bakar geprek penyet panggang kukus rebus krispi crispy asap kremes balado kecap mentega rica pop katsu pecel suwir tepung betutu taliwang kuah dadar ceplok mendoan bulat gejrot asem lodeh');
const RAW_EN = set('chicken beef fish rice egg eggs duck pork lamb shrimp prawn squid tofu potato potatoes vegetable vegetables ribs wings corn banana noodle noodles');
const COOKED_EN = set('fried grilled roast roasted baked steamed boiled crispy smoked bbq barbecue scrambled stir');
// Nama masakan yang selalu berarti makanan jadi.
const DISH = set(`pastel risol risoles lumpia gorengan bubur lontong ketoprak pempek siomay batagor seblak pecel rawon gulai rendang sop gado ketupat dimsum
  ramen sushi bento katsu kebab donat cireng cilok kwetiau bihun pecak geprek soup sandwich steak curry salad satay porridge pasta spaghetti donut bowl boba`);
// Kata setelah bahan makanan yang membuatnya bukan makanan: "rice cooker", "fish tank".
const NOT_FOOD = set('cooker tank oil tray maker');
// Kata atau frasa yang artinya sama dengan kata kunci lain; kategorinya mengikuti kata kunci itu.
const SAME_AS = {
  'milk tea': 'makan', 'thai tea': 'makan', 'es teh': 'makan', 'es jeruk': 'makan', 'es krim': 'makan', 'ice cream': 'makan', 'fish and chips': 'makan',
  'belanja online': 'shopee', 'online shop': 'shopee', 'online shopping': 'shopee',
  chicken: 'ayam', beef: 'daging', meat: 'daging', fish: 'ikan', rice: 'beras', egg: 'telur', eggs: 'telur', milk: 'susu', bread: 'roti',
  vegetable: 'sayur', vegetables: 'sayur', fruit: 'buah', fruits: 'buah', noodle: 'mie', noodles: 'mie', breakfast: 'sarapan', restaurant: 'resto',
  fuel: 'bensin', petrol: 'bensin', gasoline: 'bensin', parking: 'parkir', electricity: 'listrik', haircut: 'cukur', gift: 'kado', medicine: 'obat',
  doctor: 'dokter', soap: 'sabun', detergent: 'deterjen', school: 'sekolah', book: 'buku', books: 'buku', toy: 'mainan', donation: 'donasi',
  savings: 'tabungan', gold: 'emas', movie: 'bioskop', movies: 'bioskop',
};
const EN = new Set([...Object.keys(SAME_AS), ...RAW_EN, ...COOKED_EN, ...set(`soup sandwich steak curry salad satay porridge pasta spaghetti donut coffee tea juice water ice
  cream cake snack snacks lunch dinner food the and for of with from at in on to my new car wash shoes shirt bag kids running race ticket tickets monthly bill bills
  house home birthday wedding course game games beans toys powder bar oil pet turtle dog cat bowl cooker tank gym membership member subscription`)]);
const ID = new Set([...RAW_ID, ...COOKED_ID, ...Object.values(SAME_AS), ...COMMON, ...set(`nasi kopi teh sate bakso soto es jus kue warung pasar bubur gado sop rendang
  goreng padang tol parkir listrik air galon gaji les`)].filter((w) => !EN.has(w)));
// Toko online: hanya tempat belinya, jadi barangnya yang menentukan ("tokopedia sepatu lari" = Running).
const SHOPS = new Set(['shopee', 'tokopedia', 'tokped', 'lazada', 'tiktok shop', 'blibli', 'belanja online', 'online shop', 'online shopping']);
const PREPOSITION = set('for of with from at in on to');

/** Bahasa Inggris bila kata Inggrisnya lebih banyak daripada kata Indonesia; selain itu dianggap Indonesia. */
function isEnglish(words) {
  const n = (dict) => words.filter((w) => dict.has(w)).length;
  return n(EN) > n(ID);
}

const wordsOf = (norm) => [...new Set(norm.split(' '))].filter((w) => w.length >= 3 && /[a-z]/.test(w) && !COMMON.has(w));

/**
 * Ingatan per kata dari catatan sebelumnya, untuk tulisan yang belum pernah persis sama.
 * Sebuah kata dipakai hanya bila hampir selalu (>= 80%) menunjuk item yang sama, supaya kata umum tidak menebak sembarangan.
 * sure = pernah ada di koreksi manual; selain itu hanya dari riwayat transaksi.
 * @returns {Map<string, {catId, itemId, sure}>}
 */
export function buildMemory(learned = {}, transactions = []) {
  const phrases = new Map();
  for (const x of transactions) phrases.set(normalizeText(x.desc), x);
  for (const [key, hit] of Object.entries(learned)) phrases.set(key, hit); // koreksi terakhir menang
  const votes = new Map();
  for (const [phrase, { catId, itemId }] of phrases) {
    for (const w of wordsOf(phrase)) {
      if (!votes.has(w)) votes.set(w, new Map());
      const v = votes.get(w), k = JSON.stringify([catId, itemId]);
      v.set(k, (v.get(k) || 0) + 1);
    }
  }
  const sure = new Set(Object.keys(learned).flatMap(wordsOf));
  const memory = new Map();
  for (const [w, tally] of votes) {
    const v = [...tally].sort((a, b) => b[1] - a[1]);
    if (v[0][1] / v.reduce((a, x) => a + x[1], 0) < 0.8) continue;
    const [catId, itemId] = JSON.parse(v[0][0]);
    memory.set(w, { catId, itemId, sure: sure.has(w) });
  }
  return memory;
}

/**
 * Tentukan kategori untuk deskripsi.
 * 1. Tulisan yang persis sama pernah dikoreksi: ikuti koreksi itu.
 * 2. Kumpulkan semua kata yang dikenal (koreksi, kata kunci, nama masakan), lalu pilih KATA INTI-nya:
 *    bahasa Indonesia = yang paling depan ("nasi goreng ayam" = nasi goreng, "pastel ayam" = pastel),
 *    bahasa Inggris = yang paling belakang ("chicken fried rice" = fried rice), sebelum kata seperti "with" / "for".
 *    Nama toko online tidak dihitung selama barangnya dikenali.
 * 3. Tidak ada yang dikenal: tebak dari kata di riwayat transaksi, terakhir nama toko online.
 * @param {string} desc
 * @param {Array} categories
 * @param {Object} learned  { "kopi kenangan": {catId, itemId} }
 * @param {Map} [memory]  hasil buildMemory
 * @returns {{catId, itemId, source:'learned'|'keyword'|'guess'|'none', keyword?}}
 */
export function categorize(desc, categories, learned = {}, memory = new Map()) {
  const norm = normalizeText(desc);
  const none = { catId: null, itemId: null, source: 'none' };
  if (!norm) return none;
  const valid = (hit) => categories.find((x) => x.id === hit.catId)?.items.some((i) => i.id === hit.itemId);
  if (learned[norm] && valid(learned[norm])) return { catId: learned[norm].catId, itemId: learned[norm].itemId, source: 'learned' };

  const words = norm.split(' ');
  const found = []; // { from, to, rank, catId, itemId, source, keyword }; rank kecil menang bila letaknya sama persis
  const add = (from, len, rank, hit, source) => found.push({ from, to: from + len, rank, catId: hit.catId, itemId: hit.itemId, source, keyword: words.slice(from, from + len).join(' ') });
  const search = (phrase, rank, hit, source) => {
    const p = phrase.split(' ');
    for (let i = 0; i + p.length <= words.length; i++) if (p.every((w, k) => w === words[i + k])) add(i, p.length, rank, hit, source);
  };

  for (const [key, hit] of Object.entries(learned)) if (key.length >= 3 && valid(hit)) search(key, 0, hit, 'learned');
  const owner = new Map(); // kata kunci -> item
  for (const c of categories) {
    for (const it of c.items) {
      for (const kw of it.keywords || []) {
        const k = normalizeText(kw);
        if (k && !owner.has(k)) { owner.set(k, { catId: c.id, itemId: it.id }); search(k, 1, owner.get(k), 'keyword'); }
      }
    }
  }
  for (const [phrase, kw] of Object.entries(SAME_AS)) if (owner.has(kw)) search(phrase, 3, owner.get(kw), 'keyword');
  const meal = owner.get('makan') || owner.get('nasi') || owner.get('resto');
  words.forEach((w, i) => {
    const next = words[i + 1];
    if (meal && ((RAW_ID.has(w) && COOKED_ID.has(next)) || (COOKED_EN.has(w) && RAW_EN.has(next)))) add(i, 2, 2, meal, 'keyword');
    if (meal && DISH.has(w)) add(i, 1, 2, meal, 'keyword');
    const m = memory.get(w);
    if (m?.sure && valid(m)) add(i, 1, 2.5, m, 'guess');
  });

  // Buang yang merupakan bagian dari frasa lebih panjang ("ayam" di dalam "ayam goreng").
  const span = (x) => x.to - x.from;
  let hits = found.filter((a) => !found.some((b) => b !== a && b.from <= a.from && b.to >= a.to && (span(b) > span(a) || b.rank < a.rank)));
  const shop = hits.find((x) => SHOPS.has(x.keyword));
  hits = hits.filter((x) => !SHOPS.has(x.keyword));
  if (hits.length) {
    const en = isEnglish(words);
    if (en) {
      // Bahan mentah bukan inti bila ada nama masakan ("rice bowl chicken") atau bila berikutnya nama alat ("rice cooker").
      const raw = (x) => span(x) === 1 && x.source === 'keyword' && (RAW_EN.has(x.keyword) || RAW_ID.has(x.keyword)) && x.itemId !== meal?.itemId;
      const dish = meal && hits.some((x) => x.itemId === meal.itemId);
      hits = hits.filter((x) => !raw(x) || !(dish || NOT_FOOD.has(words[x.to])));
      if (!hits.length) return none;
      const cut = words.findIndex((w) => PREPOSITION.has(w));
      const before = cut > 0 ? hits.filter((x) => x.to <= cut) : [];
      if (before.length) hits = before;
    }
    const head = hits.reduce((a, b) => ((en ? b.to > a.to : b.from < a.from) ? b : a));
    return { catId: head.catId, itemId: head.itemId, source: head.source, keyword: head.keyword };
  }

  const past = wordsOf(norm).filter((w) => !shop?.keyword.split(' ').includes(w) && memory.has(w) && valid(memory.get(w)));
  const first = past.length && memory.get(past[0]);
  // Semua kata yang diingat harus sepakat; bila bertentangan, biarkan pengguna memilih.
  if (first && past.every((w) => memory.get(w).itemId === first.itemId)) return { catId: first.catId, itemId: first.itemId, source: 'guess', keyword: past[0] };
  return shop ? { catId: shop.catId, itemId: shop.itemId, source: shop.source, keyword: shop.keyword } : none;
}

export function formatRp(n, { sign = false } = {}) {
  const v = Math.round(Number(n) || 0);
  const s = Math.abs(v).toLocaleString('id-ID');
  if (v < 0) return `-Rp${s}`;
  return `${sign && v > 0 ? '+' : ''}Rp${s}`;
}
