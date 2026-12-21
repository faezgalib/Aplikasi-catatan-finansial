import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNotes, categorize, buildMemory, toRupiah } from '../js/parser.js';
import { DEFAULT_CATEGORIES as C } from '../js/defaults.js';

test('format angka', () => {
  const cases = [['35000', '', 35000], ['35.000', '', 35000], ['35,000', '', 35000], ['35', 'rb', 35000],
    ['35', 'k', 35000], ['1,5', 'jt', 1500000], ['1.5', 'juta', 1500000], ['1.250.000', '', 1250000],
    ['35', '', 35000], ['2.500', 'rb', 2500000]];
  for (const [n, u, v] of cases) assert.equal(toRupiah(n, u).value, v, `${n}${u}`);
  assert.equal(toRupiah('35', '', { smallNumberThousands: false }).value, 35);
});

test('parse catatan per baris', () => {
  const { entries, skipped } = parseNotes(`Kopi 35000
- Bensin 150rb
Listrik 503.000
Aqua 2 galon 40rb
Rp 87.000 grab food
12/11 Sate 45k
Catatan tanpa angka
+ Bonus 5jt
kopi 25rb, roti 15rb`, { refYear: 2026 });
  const got = entries.map((e) => [e.desc, e.amount]);
  assert.deepEqual(got, [['Kopi', 35000], ['Bensin', 150000], ['Listrik', 503000], ['Aqua 2 galon', 40000],
    ['grab food', 87000], ['Sate', 45000], ['Bonus', 5000000], ['kopi', 25000], ['roti', 15000]]);
  assert.equal(entries[5].date, '2026-11-12');
  assert.equal(entries[6].isIncome, true);
  assert.deepEqual(skipped, ['Catatan tanpa angka']);
});

test('judul tanggal berlaku untuk baris berikutnya', () => {
  const { entries } = parseNotes(`Senin, 10 Nov\nkopi 30rb\n11/11\nmakan siang 50rb`, { refYear: 2026 });
  assert.equal(entries[0].date, '2026-11-10');
  assert.equal(entries[1].date, '2026-11-11');
});

test('kategori dari kata kunci dan hasil belajar', () => {
  assert.equal(categorize('Kopi Kenangan', C).itemId, 'kopi');
  assert.equal(categorize('grab food', C).itemId, 'dining-out');
  assert.equal(categorize('grab ke bandara', C).itemId, 'ojol');
  assert.equal(categorize('Token listrik', C).itemId, 'listrik');
  assert.equal(categorize('Sedekah jumat', C).catId, 'donations');
  assert.equal(categorize('xyz abc', C).source, 'none');
  const learned = { 'mang ujang': { catId: 'food', itemId: 'dining-out' } };
  const r = categorize('Mang Ujang sore', C, learned);
  assert.equal(r.itemId, 'dining-out');
  assert.equal(r.source, 'learned');
});

test('kategori sesuai sheet Groceries & Education', () => {
  assert.equal(categorize('Naga belanja 2 bulanan', C).itemId, 'naga-bulanan');
  assert.equal(categorize('Sabun cuci piring', C).itemId, 'rumah-tangga');
  assert.equal(categorize('Les renang', C).itemId, 'les');
  assert.equal(categorize('Tahsin', C).itemId, 'les');
  assert.equal(categorize('Kumon bulan nov', C).itemId, 'les');
  assert.equal(categorize('Buku tulis', C).itemId, 'buku-atk');
});

test('kategori sesuai sheet Transport & Lain-lain', () => {
  assert.equal(categorize('Cuci mobil', C).itemId, 'cuci-mobil');
  assert.equal(categorize('Tol jagorawi', C).itemId, 'parkir-tol');
  assert.equal(categorize('Perpanjang SIM', C).itemId, 'dokumen');
  assert.equal(categorize('Kado kondangan', C).itemId, 'kado-kondangan');
  assert.equal(categorize('Grab food', C).itemId, 'dining-out');
});

const id = (d, learned = {}, tx = []) => categorize(d, C, learned, buildMemory(learned, tx)).itemId;

test('kata inti: bahasa Indonesia di depan', () => {
  const cases = {
    'dining-out': ['Nasi goreng ayam', 'Pastel ayam', 'Ayam goreng', 'Ayam geprek', 'Bubur ayam', 'Sate ayam', 'Mie ayam bakso', 'Soto daging', 'Tahu goreng', 'Ikan bakar', 'Roti bakar', 'Martabak telur', 'Nasi telur', 'Sop buah', 'Beli nasi ayam', 'Telur dadar', 'Es teh manis'],
    'bahan-pokok': ['Ayam', 'Telur ayam', 'Daging sapi', 'Ayam 1 kg', 'Susu kopi', 'Bumbu nasi goreng', 'Bumbu rendang', 'Minyak goreng', 'Beras', 'Beli ayam di pasar'],
    kopi: ['Kopi susu', 'Kopi roti'], 'parkir-tol': ['Parkir rumah sakit'], 'kado-kondangan': ['Kado buku'],
    'jajan-sekolah': ['Jajan sekolah'], 'buku-atk': ['Buku sekolah'],
  };
  for (const [item, list] of Object.entries(cases)) for (const d of list) assert.equal(id(d), item, d);
});

test('kata inti: bahasa Inggris di belakang', () => {
  const cases = {
    'dining-out': ['Chicken fried rice', 'Fried chicken', 'Chicken noodle', 'Chicken soup', 'Beef steak', 'Grilled fish', 'Fried rice with chicken', 'Egg sandwich', 'Chicken fried rice for kids', 'Rice bowl chicken', 'Rice bowl ayam', 'Fried rice chicken', 'Milk tea', 'Fish and chips'],
    'bahan-pokok': ['Chicken', 'Chicken eggs', 'Rice', 'Fresh milk', 'Milk for coffee'],
    kopi: ['Milk coffee'], 'buku-atk': ['School books'], running: ['Running shoes', 'Running shirt'], membership: ['Gym membership'], 'online-shop': ['Belanja online'],
  };
  for (const [item, list] of Object.entries(cases)) for (const d of list) assert.equal(id(d), item, d);
});

test('alat dapur bukan bahan makanan', () => { assert.equal(id('Rice cooker'), null); });

test('Pastel Mak Cik: sekali dicatat, bagian namanya ikut dikenali', () => {
  const dining = { catId: 'food', itemId: 'dining-out' };
  const list = ['Pastel Mak Cik', 'Mak CIk', 'pastel', 'Pastel ayam', 'Beli pastel', 'mak cik sore'];
  // dari koreksi manual
  for (const d of list) assert.equal(id(d, { 'pastel mak cik': dining }), 'dining-out', d);
  // dari riwayat saja, tanpa pernah dikoreksi
  for (const d of list) assert.equal(id(d, {}, [{ desc: 'Pastel Mak Cik', ...dining }]), 'dining-out', d);
  assert.equal(id('Mak Cik'), null);
});

test('belajar per kata', () => {
  const pets = { catId: 'pets', itemId: 'pakan' };
  const learned = { 'xyzzy cempaka': pets, 'beli zork': pets };
  const cat = (d, tx = []) => categorize(d, C, learned, buildMemory(learned, tx));
  assert.equal(cat('Xyzzy').source, 'guess');
  assert.equal(cat('cempaka 2').itemId, 'pakan');
  assert.equal(cat('xyzzy cempaka').source, 'learned');
  assert.equal(cat('beli kunci').source, 'none', 'kata umum tidak menebak');
  assert.equal(cat('Xyzzy bensin').itemId, 'pakan', 'kata depan yang dipelajari didahulukan');
  assert.equal(cat('Bensin xyzzy').itemId, 'bensin', 'kata kunci di depan didahulukan');
  const mixed = [{ desc: 'Cempaka hotel', catId: 'food', itemId: 'dining-out' }];
  assert.equal(cat('cempaka 2', mixed).source, 'none', 'kata yang dipakai item lain tidak menebak');
  assert.equal(id('Hotel bensin', {}, mixed), 'bensin', 'riwayat saja tidak mengalahkan kata kunci');
  const gone = { foobar: { catId: 'pets', itemId: 'hilang' } };
  assert.equal(id('foobar baz', gone), null, 'item yang sudah dihapus tidak ditebak');
});

test('belanja online: barangnya yang menentukan, bukan tokonya', () => {
  const cases = {
    running: ['Tokopedia sepatu lari', 'Sepatu lari tokopedia', 'Tokped sepatu lari', 'Running shoes tokopedia', 'Tokopedia running shoes'],
    clothing: ['Shopee baju anak', 'Belanja online baju'], 'bahan-pokok': ['Tokopedia beras'],
    'online-shop': ['Tokopedia', 'Shopee', 'Belanja online', 'Tiktok shop', 'Tokopedia xyzzy', 'Belanja online tokopedia'],
  };
  for (const [item, list] of Object.entries(cases)) for (const d of list) assert.equal(id(d), item, d);
  const pets = { catId: 'pets', itemId: 'pakan' };
  assert.equal(id('Shopee xyzzy', {}, [{ desc: 'Xyzzy', ...pets }]), 'pakan', 'riwayat barang mengalahkan nama toko');
  // satu koreksi untuk barang tidak mengubah arti nama tokonya
  const learned = { 'tokopedia xyzzy': pets };
  assert.equal(id('Tokopedia xyzzy', learned), 'pakan');
  assert.equal(id('Tokopedia', learned), 'online-shop');
  assert.equal(id('Tokopedia plugh', learned), 'online-shop');
});
