import { parseNotes, categorize, buildMemory, normalizeText } from './parser.js';
import * as store from './store.js';
import { exportExcel } from './export.js';
import { categorizeWithAI } from './ai.js';
import * as lock from './lock.js';
import { createDonut } from './donut.js';
import { APP_VERSION } from './version.js';
import {
  t, setLang, getLang, setNumberFormat, groupSep, decimalSep, groupDigits, rp, fmtInput, pct, monthLabel, shortMonth, fmtDate,
} from './i18n.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const parseAmount = (v) => Number(String(v).replace(/[^\d-]/g, '')) || 0;
const pct0 = (v) => `${Math.round(v * 100)}%`;
/** Tanggal hari ini menurut jam perangkat (bukan UTC, yang masih "kemarin" sebelum jam 7 pagi WIB). */
const todayISO = () => { const d = new Date(); return `${store.monthKey(d)}-${String(d.getDate()).padStart(2, '0')}`; };

store.load();
const applyPrefs = () => {
  const s = store.getState().settings;
  setLang(s.lang);
  setNumberFormat(s.numberFormat);
};
applyPrefs();

// ---------- pemisah ribuan otomatis untuk semua kolom nominal (inputmode="numeric") ----------
function liveFormat(inp) {
  const pos = inp.selectionStart ?? inp.value.length;
  const digitsBefore = inp.value.slice(0, pos).replace(/\D/g, '').length;
  const digits = inp.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  const out = groupDigits(digits);
  if (out === inp.value) return;
  inp.value = out;
  let caret = 0, seen = 0; // kembalikan kursor ke posisi setelah digit yang sama
  while (caret < out.length && seen < digitsBefore) { if (/\d/.test(out[caret])) seen++; caret++; }
  try { inp.setSelectionRange(caret, caret); } catch {}
}
const isAmount = (el) => el instanceof HTMLInputElement && el.inputMode === 'numeric';
document.addEventListener('beforeinput', (e) => {
  const inp = e.target;
  if (!isAmount(inp) || e.inputType !== 'deleteContentBackward') return;
  const p = inp.selectionStart;
  // Hapus mundur tepat setelah pemisah: hapus angka sebelum pemisah, bukan pemisahnya.
  if (p === inp.selectionEnd && p > 1 && inp.value[p - 1] === groupSep()) {
    e.preventDefault();
    inp.value = inp.value.slice(0, p - 2) + inp.value.slice(p - 1);
    inp.setSelectionRange(p - 2, p - 2);
    liveFormat(inp);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }
}, true);
document.addEventListener('input', (e) => { if (isAmount(e.target)) liveFormat(e.target); }, true);

// ---------- backup ----------
function backupFile() {
  const st = store.getState();
  const copy = { ...st, settings: { ...st.settings, apiKey: '' } }; // jangan ikutkan API key
  const name = `catatan-finansial-backup-${todayISO()}.txt`;
  // .txt karena Chrome Android tidak mengizinkan file .json dibagikan; isinya tetap JSON.
  return new File([JSON.stringify(copy, null, 1)], name, { type: 'text/plain' });
}
function downloadFile(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function downloadBackup() {
  downloadFile(backupFile());
  store.markBackup();
  toast(t('bk.dl'));
  render();
}
async function shareBackup() {
  const file = backupFile();
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: t('bk.title') });
      store.markBackup();
      toast(t('bk.shared'));
      render();
    } catch (e) {
      if (e.name !== 'AbortError') toast(t('bk.shareFail', { e: e.message }));
    }
    return;
  }
  toast(t('bk.noShare'));
  downloadBackup();
}
function backupAgeDays() {
  const ts = store.getState().settings.lastBackupAt;
  return ts ? Math.floor((Date.now() - new Date(ts).getTime()) / 86400000) : null;
}
function needsBackup() {
  const age = backupAgeDays();
  return store.getState().transactions.length > 0 && (age === null || age > 7);
}

const ui = {
  view: 'dashboard', // dashboard | input | tx | budget | settings | detail | trend
  month: store.monthKey(),
  sel: null,         // irisan donut yang disorot
  add: 'write',      // write | review | bills
  review: null,
  bills: null,
  detail: null,      // { catId, itemId }
  stack: [],         // jalur kembali dari halaman detail / tren
  point: null,       // bulan yang disorot di grafik
  budCat: null,      // id kategori, atau '_income'
  budEdit: false,
  set: 'backup',     // halaman Settings yang terbuka
  setSub: false,     // di HP: halaman Settings dibuka penuh
  ask: null,         // konfirmasi di Settings: 'restore' | 'erase'
  restore: null,     // { text, name, n }
  txFilter: { cat: '', q: '' },
};

// ---------- util ----------
function toast(msg, ms = 2600) {
  const el = $('#toast');
  ($('dialog[open]') || document.body).append(el); // dialog berada di lapisan teratas
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), ms);
}

/** Konfirmasi dua ketukan untuk tindakan yang menghapus / menimpa. true = sudah dikonfirmasi. */
function armed(btn, label = t('c.again')) {
  if (btn.dataset.armed) return true;
  const old = btn.textContent;
  btn.dataset.armed = '1';
  btn.textContent = label;
  btn.classList.add('dn');
  setTimeout(() => { if (!btn.isConnected) return; delete btn.dataset.armed; btn.textContent = old; btn.classList.remove('dn'); }, 4000);
  return false;
}

const cats = () => store.getState().categories;
const catOf = (id) => cats().find((c) => c.id === id);
const num = (v) => groupDigits(String(Math.abs(Math.round(Number(v) || 0))));
const big = (v) => `<div class="money"><i>Rp</i>${num(v)}</div>`;
const currentMonth = () => store.monthKey();
const shortDate = (d) => (d ? fmtDate(d + 'T00:00', { day: 'numeric', month: 'short' }) : '');
/** Nama bulan; tahun ditulis hanya bila bukan tahun berjalan. */
const monthName = (key) => (key.slice(0, 4) === currentMonth().slice(0, 4) ? monthLabel(key).replace(/\s*\d{4}$/, '') : monthLabel(key));
/** Angka ringkas untuk label grafik: 55 M / 55 jt; di bawah 10 juta dengan satu desimal. */
const brief = (v) => (v >= 1e6 ? `${String(v >= 1e7 ? Math.round(v / 1e6) : Math.round(v / 1e5) / 10).replace('.', decimalSep())} ${t('tr.M')}` : `${Math.round(v / 1e3)} ${t('tr.K')}`);

function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  return store.monthKey(new Date(y, m - 1 + delta, 1));
}

const PLAIN = 'var(--c0)'; // kategori kecil, tanpa warna sendiri
const SERIES = ['--c1', '--c2', '--c3', '--c4', '--c5', '--c6', '--c7'];
function catColorMap(summary) {
  // Tujuh kategori dengan pengeluaran terbesar bulan ini diberi warna (urutan warna mengikuti
  // urutan daftar kategori, bukan peringkat); sisanya satu warna redup.
  const s = summary || store.summarize(ui.month);
  const top = new Set(s.cats.filter((c) => c.actual > 0).sort((a, b) => b.actual - a.actual).slice(0, SERIES.length).map((c) => c.id));
  const map = {};
  let slot = 0;
  for (const c of cats()) map[c.id] = top.has(c.id) ? `var(${SERIES[slot++]})` : PLAIN;
  return map;
}
const swatch = (color) => `<span class="sw" style="background:${color}"></span>`;

function catOptions(selected, { blank = false } = {}) {
  return (blank ? `<option value="">${esc(t('rv.pick'))}</option>` : '') +
    cats().map((c) => `<option value="${esc(c.id)}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
}
function itemOptions(catId, selected) {
  return (catOf(catId)?.items || []).map((i) => `<option value="${esc(i.id)}" ${i.id === selected ? 'selected' : ''}>${esc(i.name)}</option>`).join('');
}

function learn(desc, catId, itemId) {
  const key = normalizeText(desc);
  if (!key || !catId || !itemId) return;
  store.getState().learned[key] = { catId, itemId };
}

/** Teks status terhadap plan: [teks, kelas]. */
function status(actual, plan, good) {
  const d = plan - actual;
  if (!plan) return [actual > 0 ? t('st.none') : '', ''];
  if (Math.round(d) === 0) return [t('st.on'), ''];
  if (good) return d < 0 ? [t('st.above', { v: num(d) }), 'good'] : [t('st.to', { v: num(d) }), ''];
  return d < 0 ? [t('st.over', { v: num(d) }), 'over'] : [t('st.left', { v: num(d) }), ''];
}

/** Persentase terpakai dari plan: [teks, kelas]. Kuning mulai 80%, merah bila lewat, hijau bila lewat dan itu baik. */
function planPct(actual, plan, good) {
  if (!plan) return ['', ''];
  const over = Math.round(actual - plan) > 0;
  return [pct0(actual / plan), good ? (over ? 'good' : '') : over ? 'over' : actual / plan >= 0.8 ? 'warn' : ''];
}

// ---------- potongan tampilan ----------
const act = (a) => `data-a="${esc(a)}"`;
const btn = (label, a, cls = '', attr = '') => `<button type="button" class="${cls}" ${act(a)} ${attr}>${label}</button>`;
const toggle = (on, a, label) => `<button type="button" class="sw2 ${on ? 'on' : ''}" role="switch" aria-checked="${!!on}" aria-label="${esc(label)}" ${act(a)}></button>`;
const monthHead = (right = '') => `<header class="head"><label class="mon"><h1>${esc(monthName(ui.month))}</h1><input type="month" data-ch="month" value="${ui.month}" aria-label="${esc(t('nav.pick'))}"></label><div>${btn('‹', 'shift:-1', 'arr', `aria-label="${esc(t('nav.prev'))}"`)}${btn('›', 'shift:1', 'arr', `aria-label="${esc(t('nav.next'))}"`)}</div>${right}</header>`;
const backHead = (label, a) => `<header class="head">${btn(esc(label), a, 'back')}</header>`;
/** Pengingat bila sedang mengisi data untuk bulan selain bulan berjalan. */
const monthGuard = () => (ui.month === currentMonth() ? '' : `<p class="guard">${t('mo.other', { m: esc(monthLabel(ui.month)) })} ${btn(t('mo.go', { m: esc(monthName(currentMonth())) }), 'today')}</p>`);

/** Grafik batang per bulan. rows: [{key, v, plan?, of?, bad?}] */
function barChart(rows, { sel, a, H, color, label = false, cls = '' }) {
  const max = Math.max(1, ...rows.map((r) => Math.max(r.v, r.plan || 0, r.of || 0)));
  const h = (v) => Math.round((v / max) * H);
  return `<div class="bars ${cls}" ${color ? `style="--k:${color}"` : ''}>${rows.map((r) => {
    const on = r.key === sel;
    const bar = r.of
      ? `<span class="ghost" style="height:${h(Math.max(r.of, r.v))}px"><i class="${r.bad ? 'bad' : ''}" style="height:${Math.round((r.v / Math.max(r.of, r.v)) * 100)}%"></i></span>`
      : `<i style="height:${h(r.v)}px"></i>`;
    const tag = a ? 'button' : 'div';
    return `<${tag} class="${on ? 'on' : ''}" ${a ? `type="button" ${act(`${a}:${r.key}`)} aria-label="${esc(monthLabel(r.key))}: ${rp(r.v)}"` : ''}>${label && on ? `<u>${brief(r.v)}</u>` : ''}<span class="col">${bar}${r.plan ? `<s style="bottom:${h(r.plan)}px"></s>` : ''}</span>${esc(shortMonth(r.key))}</${tag}>`;
  }).join('')}</div>`;
}

// ---------- navigasi ----------
function applyStaticText() {
  $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  $$('[data-i18n-aria]').forEach((el) => el.setAttribute('aria-label', t(el.dataset.i18nAria)));
}

const TABS = ['dashboard', 'input', 'tx', 'budget', 'settings'];
function setView(v) {
  ui.view = v;
  ui.stack = [];
  ui.sel = null; ui.ask = null; ui.restore = null;
  if (v === 'settings') { ui.set = 'backup'; ui.setSub = false; }
  if (v !== 'budget') ui.budEdit = false;
  try { localStorage.setItem('catfin.view', v); } catch {}
  render(true);
}
/** Buka halaman di atas tab sekarang (detail, tren), dengan tombol kembali. */
function push(view, detail = null) {
  ui.stack.push({ view: ui.view, detail: ui.detail, point: ui.point, y: window.scrollY });
  Object.assign(ui, { view, detail, point: null, sel: null });
  render(true);
}
function pop() {
  const p = ui.stack.pop();
  if (!p) return setView('dashboard');
  Object.assign(ui, { view: p.view, detail: p.detail, point: p.point });
  render();
  window.scrollTo({ top: p.y });
}
const tabOf = () => (TABS.includes(ui.view) ? ui.view : ui.stack.find((p) => TABS.includes(p.view))?.view || 'dashboard');
function backLabel() {
  const p = ui.stack[ui.stack.length - 1];
  if (p?.view === 'detail') return catOf(p.detail.catId)?.name || t('dt.back');
  if (p?.view === 'trend') return t('tr.title');
  return t({ dashboard: 'nav.home', tx: 'nav.tx' }[p?.view] || 'dt.back');
}

function setMonth(key) {
  if (!/^\d{4}-\d{2}$/.test(key)) return;
  ui.month = key; ui.point = null; ui.sel = null; ui.bills = null;
  store.ensureMonth(key);
  render();
}

const VIEWS = {
  dashboard: viewHome, input: viewAdd, tx: viewTx, budget: viewBudget, settings: viewSettings, detail: viewDetail, trend: viewTrend,
};
function render(top = false) {
  $('#app').innerHTML = VIEWS[ui.view]();
  if ($('#ring')) mountRing();
  const tab = tabOf();
  $$('.rail button').forEach((b) => {
    const on = b.dataset.view === tab;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  $('.rail [data-view="settings"]').classList.toggle('dot', needsBackup());
  if (top) window.scrollTo({ top: 0 });
}

// ---------- ringkasan (Overview) ----------
/** Kategori tanpa warna sendiri digabung menjadi satu irisan "Others", supaya donut tidak penuh serpihan. */
const OTHERS = '_others';
let ring = null, ringData = null;
const ringMembers = (id) => (id === OTHERS ? ringData.others : [id]);

function ringOptions() {
  const { base, spent, over } = ringData;
  return {
    ...ringData,
    label: t('h.chart'),
    sel: ui.sel,
    idle: { key: '_idle', value: base ? spent / base : 0, format: (v) => (base ? pct0(v) : ''), name: '', sub: base ? t('h.used') : '', cls: over ? 'big over' : 'big' },
    read: (x) => ({ key: x.id, value: x.v, format: (v) => num(Math.round(v)), name: x.name, sub: base ? t('h.ofInc', { p: x.label }) : x.label }),
  };
}
/** Sorot baris yang sesuai dengan irisan terpilih, tanpa menggambar ulang halaman. */
function markRows() {
  const ids = ui.sel && ui.sel !== '_left' ? ringMembers(ui.sel) : [];
  $('#homeRows').classList.toggle('dim', ids.length > 0);
  $$('#homeRows .row').forEach((el) => el.classList.toggle('hit', ids.includes(split(el.dataset.a)[1])));
}
function pickSlice(id) {
  ui.sel = !id || ui.sel === id ? null : id;
  ring.select(ui.sel);
  markRows();
}
function mountRing() {
  ring ||= createDonut(pickSlice);
  $('#ring').replaceWith(ring.el);
  ring.el.getBoundingClientRect();
  ring.update(ringOptions());
  if (!ringData.slices.some((x) => x.id === ui.sel)) ui.sel = null;
  markRows();
}

function viewHome() {
  const s = store.summarize(ui.month);
  const colors = catColorMap(s);
  const spent = s.totalActual;
  const planned = !s.incomeActual && s.incomeProjected > 0; // gaji belum masuk: pakai rencana pemasukan
  const base = s.incomeActual || s.incomeProjected;
  const left = base - spent;
  const rows = s.cats.filter((c) => c.actual || c.projected).sort((a, b) => b.actual - a.actual || b.projected - a.projected);
  const whole = Math.max(base, spent) || 1;
  const slice = (id, name, v, color) => ({ id, name, v, color, share: v / whole, label: pct0(v / (base || whole)), rest: id === '_left' });
  const used = rows.filter((c) => c.actual > 0);
  const small = used.filter((c) => colors[c.id] === PLAIN);
  const others = small.length > 1 ? small.map((c) => c.id) : [];
  const slices = used.filter((c) => !others.includes(c.id)).map((c) => slice(c.id, c.name, c.actual, colors[c.id]));
  if (others.length) slices.push(slice(OTHERS, t('c.others'), small.reduce((a, c) => a + c.actual, 0), PLAIN));
  if (left > 0) slices.push(slice('_left', t('h.leftW'), left, 'var(--ink)'));
  if (!base && !spent) slices.push({ ...slice('_left', t('h.leftW'), 0, 'var(--ink)'), share: 1, label: '' });
  ringData = { slices, others, base, spent, over: base > 0 && left < 0 };

  let sub;
  if (!base) sub = `${t('h.spent')}. ${btn(t('h.addIncome'), 'income', 'lnk')}`;
  else if (left < 0) sub = t('h.over', { v: rp(base) });
  else sub = t(planned ? 'h.leftPlan' : 'h.left', { v: rp(base) });
  const note = !spent ? t('h.empty') : base && s.fixedActual ? t('h.fixed', { p: pct0(s.fixedActual / base) }) : '';

  const tot = status(spent, s.totalProjected), totP = planPct(spent, s.totalProjected);
  const totalRow = !s.totalProjected ? '' : `<button type="button" class="row cat tot" ${act('budget')}><span class="nm">${t('h.vsPlan')}</span><span class="n">${num(spent)}</span><span class="st">${tot[0]}</span><span class="pc ${totP[1]}">${totP[0]}</span><i class="pbar ${totP[1]}"><b style="width:${Math.min(100, (spent / s.totalProjected) * 100).toFixed(1)}%"></b></i></button>`;

  const trend = store.trend(ui.month, 6).map((d) => ({ key: d.key, v: d.expense }));
  const rec = store.recurringEntries(ui.month);
  const due = rec.filter((r) => !r.paid);
  const dueHTML = !rec.length ? `<p class="none">${t('h.noRec')}</p>`
    : !due.length ? `<p class="none">${t('h.allPaid')}</p>`
      : due.slice(0, due.length > 4 ? 3 : 4).map((r) => `<div class="row"><span>${esc(r.desc)}</span><span class="n">${num(r.amount)}</span></div>`).join('')
        + (due.length > 4 ? `<div class="row"><span class="mut">${t('h.more', { n: due.length - 3 })}</span></div>` : '');

  return `<section class="home">
    <div class="plane">${monthHead()}${big(base ? left : spent)}<p class="under">${sub}</p>${note ? `<p class="under fix">${note}</p>` : ''}</div>
    <div id="ring"></div>
    <div class="body">${totalRow}<div id="homeRows">${rows.map((c) => {
      const good = catOf(c.id).overIsGood, st = status(c.actual, c.projected, good), p = planPct(c.actual, c.projected, good);
      return `<button type="button" class="row cat" ${act('detail:' + c.id)}>${swatch(colors[c.id])}<span class="nm">${esc(c.name)}</span><span class="n">${num(c.actual)}</span><span class="st ${st[1]}">${st[0]}</span><span class="pc ${p[1]}">${p[0]}</span></button>`;
    }).join('')}</div></div>
    <aside>
      <button type="button" ${act('trend')}><h2 class="h more">${t('h.spending')}</h2>${trend.length ? barChart(trend, { sel: ui.month, H: 92, label: true }) : `<p class="none">${t('d.noItems')}</p>`}</button>
      <button type="button" ${act('bills')}><h2 class="h more">${t('h.due')}</h2><div class="due">${dueHTML}</div></button>
    </aside>
  </section>`;
}

// ---------- tren ----------
function viewTrend() {
  const data = store.trend(ui.month, 12);
  const cmp = store.compareWithPrevious(ui.month);
  const colors = catColorMap();
  const cur = data.find((d) => d.key === ui.month)?.expense || 0;
  const prev = data.find((d) => d.key === cmp.prevKey)?.expense || 0;
  const diff = cur - prev;
  const running = ui.month === currentMonth();
  const pm = esc(monthName(cmp.prevKey));
  const sub = !prev ? t('h.spent') : diff === 0 ? t('tr.same', { m: pm }) : t(`tr.${diff < 0 ? 'less' : 'more'}${running ? 'Now' : ''}`, { m: pm });
  const pt = data.find((d) => d.key === ui.point) || data.find((d) => d.key === ui.month) || data[data.length - 1];
  const cap = pt ? `<b>${esc(monthName(pt.key))}</b><br>${pt.income ? t('tr.cap', { a: num(pt.expense), b: num(pt.income) }) : t('tr.capNo', { a: num(pt.expense) })}${pt.savingRatio != null ? `, ${t('tr.saved', { p: pct0(pt.savingRatio) })}` : ''}${pt.income ? `, ${t('tr.fixed', { p: pct0(pt.fixed / pt.income) })}` : ''}` : '';
  return `<section><div class="plane">${backHead(backLabel(), 'back')}${big(prev ? diff : cur)}<p class="under">${sub}</p></div>
    <div class="body two"><div>${cmp.rows.length ? `<div class="row cmp hd"><i></i><i></i><span>${esc(shortMonth(cmp.prevKey))}</span><span>${esc(shortMonth(ui.month))}</span><span>${t('tr.change')}</span></div>${cmp.rows.sort((a, b) => b.cur - a.cur || b.prev - a.prev).map((r) => {
      const cls = !r.delta ? '' : (r.overIsGood ? r.delta > 0 : r.delta < 0) ? 'good' : 'over';
      return `<button type="button" class="row cmp" ${act('detail:' + r.id)}>${swatch(colors[r.id])}<span class="nm">${esc(r.name)}</span><span class="n p">${num(r.prev)}</span><span class="n">${num(r.cur)}</span><span class="st ${cls}">${r.delta ? (r.delta > 0 ? '+' : '−') + num(r.delta) : '0'}</span></button>`;
    }).join('')}` : `<p class="none">${t('tr.noCmp')}</p>`}</div>
    <div class="sd"><h2 class="h">${t('tr.incExp')}</h2>${data.length ? `<p class="cap">${cap}</p>${barChart(data.map((d) => ({ key: d.key, v: d.expense, of: d.income, bad: d.income > 0 && d.expense > d.income })), { sel: pt.key, a: 'point', H: 180, cls: 'big' })}` : `<p class="none">${t('d.noItems')}</p>`}</div></div></section>`;
}

// ---------- detail kategori / item ----------
function viewDetail() {
  const { catId, itemId } = ui.detail || {};
  const cat = catOf(catId);
  const item = itemId ? cat?.items.find((i) => i.id === itemId) : null;
  if (!cat || (itemId && !item)) { ui.view = 'dashboard'; ui.stack = []; return viewHome(); }
  const st = store.getState();
  const good = !!cat.overIsGood;
  const c0 = catColorMap()[catId];
  const color = /c0|c8/.test(c0) ? 'var(--acc)' : c0;
  const s = store.summarize(ui.month);
  const hist = store.historyFor(catId, itemId, ui.month, 12);
  const now = hist[hist.length - 1] || { key: ui.month, actual: 0, plan: 0 };
  const prev = hist.length > 1 ? hist[hist.length - 2] : null;
  // rata-rata dari bulan-bulan sebelum bulan yang dipilih (bulan berjalan tidak ikut karena belum selesai)
  const last6 = hist.filter((h) => h.key !== ui.month && h.key !== currentMonth()).slice(-6);
  const avg = last6.length ? last6.reduce((a, h) => a + h.actual, 0) / last6.length : null;
  const hi = [...hist].sort((a, b) => b.actual - a.actual)[0];
  const withPlan = last6.filter((h) => h.plan > 0);
  const miss = withPlan.filter((h) => (good ? h.actual < h.plan : h.actual > h.plan));
  const base = s.incomeActual || s.incomeProjected;
  const fact = (l, v) => `<div class="row"><span>${l}</span><span>${v}</span></div>`;
  const pt = hist.find((h) => h.key === ui.point) || now;
  const stat = status(now.actual, now.plan, good);
  const txs = st.transactions.filter((x) => x.month === ui.month && x.catId === catId && (!itemId || x.itemId === itemId))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.createdAt - a.createdAt);
  const items = item ? [] : s.cats.find((c) => c.id === catId).items.filter((i) => i.actual || i.projected || cat.items.length < 5)
    .sort((a, b) => b.actual - a.actual || b.projected - a.projected);
  return `<section><div class="plane">${backHead(backLabel(), 'back')}${big(now.actual)}
      <p class="under">${esc(item ? item.name : cat.name)}, ${esc(monthName(ui.month))}${!stat[0] ? '' : now.plan && Math.round(now.plan - now.actual) === 0 ? `, ${stat[0]}` : `. <b class="${stat[1]}">${stat[0]}</b>${now.plan ? ` ${t(good ? 'dt.of' : 'dt.from', { v: num(now.plan) })}` : ''}`}</p></div>
    <div class="body two"><div>
      ${items.length ? `<h2 class="h">${t('dt.items')}</h2>${items.map((i) => { const x = status(i.actual, i.projected, good); return `<button type="button" class="row it" ${act(`item:${i.id}`)}><span class="nm">${esc(i.name)}</span><span class="n">${num(i.actual)}</span><span class="st ${x[1]}">${x[0]}</span></button>`; }).join('')}` : ''}
      <h2 class="h">${t('nav.tx')}</h2>${txs.length ? txs.map((x) => `<button type="button" class="row it" ${act('edit:' + x.id)}><span class="nm">${esc(x.desc)}</span><span class="n">${num(x.amount)}</span><span class="st">${esc(shortDate(x.date))}</span></button>`).join('') : `<p class="none">${t('dt.noTx')}</p>`}
    </div><div class="sd"><h2 class="h">${t('dt.trend')}</h2>
      <p class="cap"><b>${esc(monthName(pt.key))}</b><br>${pt.plan ? t('tr.cap', { a: num(pt.actual), b: num(pt.plan) }) : num(pt.actual)}</p>
      ${barChart(hist.map((h) => ({ key: h.key, v: h.actual, plan: h.plan })), { sel: pt.key, a: 'point', H: 170, color, cls: 'big' })}
      <div class="facts">
        ${fact(t('dt.plan'), now.plan ? num(now.plan) : t('st.none'))}
        ${now.plan ? fact(t('dt.used'), `<span class="pc ${planPct(now.actual, now.plan, good)[1]}">${planPct(now.actual, now.plan, good)[0]}</span>`) : ''}
        ${base ? fact(t('dt.share'), pct0(now.actual / base)) : ''}
        ${prev ? fact(esc(monthName(prev.key)), num(prev.actual)) : ''}
        ${avg == null ? '' : fact(t('dt.avg', { n: last6.length }), num(avg))}
        ${hi?.actual ? fact(t('dt.highest'), `${num(hi.actual)}, ${esc(shortMonth(hi.key))}`) : ''}
        ${withPlan.length ? fact(t(good ? 'dt.under' : 'dt.over'), t('dt.overOf', { a: miss.length, b: withPlan.length })) : ''}
      </div></div></div></section>`;
}

// ---------- catat (Add) ----------
const getDraft = () => { try { return localStorage.getItem('catfin.draft') || ''; } catch { return ''; } };
const setDraft = (v) => { try { if (v) localStorage.setItem('catfin.draft', v); else localStorage.removeItem('catfin.draft'); } catch {} };

const readNotes = (text) => parseNotes(text, { refYear: Number(ui.month.slice(0, 4)), smallNumberThousands: store.getState().settings.smallNumberThousands });
function viewAdd() {
  if (ui.add === 'review' && ui.review) return viewReview();
  if (ui.add === 'bills') return viewBills();
  const rec = store.recurringEntries(ui.month);
  const due = rec.filter((r) => !r.paid).length;
  return `<section class="full"><header class="head"><h1>${t('in.title', { m: esc(monthName(ui.month)) })}</h1></header><p class="under">${t('in.how')}</p>${monthGuard()}
    <textarea id="notes" aria-label="${esc(t('in.notes'))}" placeholder="Kopi 35rb&#10;Bensin 150rb&#10;+ Gaji 70jt" spellcheck="false">${esc(getDraft())}</textarea>
    <div class="acts">${btn(t('in.next'), 'review', 'go', getDraft().trim() ? '' : 'disabled')}${btn(t('in.paste'), 'paste')}${btn(t('in.clear'), 'clear', '', getDraft() ? '' : 'hidden')}${btn(t('in.single'), 'new')}${btn(due ? t('in.bills', { n: due }) : t('in.billsNone'), 'bills')}</div></section>`;
}

function recurringPaidMap() {
  return Object.fromEntries(store.recurringEntries(ui.month).map((r) => [r.itemId, r]));
}

function buildReview(text) {
  const st = store.getState();
  const { entries, skipped } = readNotes(text);
  const paid = recurringPaidMap();
  const memory = buildMemory(st.learned, st.transactions);
  const rows = entries.map((e) => {
    if (e.isIncome) return { ...e, include: true, source: 'income' };
    const c = categorize(e.desc, st.categories, st.learned, memory);
    // Item rutin yang sudah dibayar bulan ini: jangan ikut tersimpan kecuali dicentang lagi (cegah dobel).
    return { ...e, include: !paid[c.itemId]?.paid, catId: c.catId, itemId: c.itemId, source: c.source, hint: c.keyword, touched: false };
  });
  ui.review = { rows, skipped };
}

const isUnknown = (r) => r.include && !r.isIncome && !r.catId;
function viewReview() {
  const st = store.getState();
  const { rows, skipped, asking } = ui.review;
  const on = rows.filter((r) => r.include);
  const unknown = rows.filter(isUnknown).length;
  const exp = on.filter((r) => !r.isIncome).reduce((a, r) => a + r.amount, 0);
  const inc = on.filter((r) => r.isIncome).reduce((a, r) => a + r.amount, 0);
  const month = store.ensureMonth(ui.month);
  const paid = recurringPaidMap();
  const noteOf = (r) => {
    const p = !r.isIncome && paid[r.itemId];
    if (p?.paid) return `<small class="warn">${t('b.recPaid', { d: esc(shortDate(p.paidDate)) })}</small>`;
    if (r.source === 'guess') return `<small class="warn">${t('b.guess', { w: esc(r.hint) })}</small>`;
    if (r.source === 'ai') return `<small>${t('b.ai')}</small>`;
    return '';
  };
  return `<section class="full">${backHead(t('nav.add'), 'write')}${big(exp || inc)}
    <p class="under">${t(on.length === 1 ? 'rv.sum1' : 'rv.sum', { n: on.length, m: esc(monthName(ui.month)) })}${exp && inc ? `, ${t('rv.inc', { v: rp(inc) })}` : ''}${unknown ? `, ${t(unknown === 1 ? 'rv.unk1' : 'rv.unk', { n: unknown })}` : ''}</p>${monthGuard()}
    <div class="list">${rows.map((r, i) => `<div class="row rv ${r.include ? '' : 'off'}">
      <button type="button" class="tick ${r.include ? 'on' : ''}" role="checkbox" aria-checked="${!!r.include}" ${act('tick:' + i)} aria-label="${esc(t('rv.include'))} ${esc(r.desc)}">✓</button>
      <span class="ds"><input data-ch="rdesc:${i}" value="${esc(r.desc)}" aria-label="${esc(t('dl.desc'))}">${noteOf(r)}</span>
      ${r.isIncome
        ? `<select class="ct" data-ch="rinc:${i}" aria-label="${esc(t('rv.income'))}">${month.income.map((x) => `<option value="${x.id}" ${x.id === r.incomeId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}<option value="_new" ${r.incomeId === '_new' ? 'selected' : ''}>${esc(t('rv.newIncome'))}</option></select><span class="im">${t('rv.income')}</span>`
        : `<select class="ct ${r.catId ? '' : 'need'}" data-ch="rcat:${i}" aria-label="${esc(t('dl.cat'))}">${catOptions(r.catId, { blank: !r.catId })}</select>${r.catId ? `<select class="im" data-ch="ritem:${i}" aria-label="${esc(t('dl.item'))}">${itemOptions(r.catId, r.itemId)}</select>` : '<span class="im"></span>'}`}
      <span class="d">${esc(shortDate(r.date))}</span>
      <input class="n" data-ch="ramt:${i}" id="ramt${i}" inputmode="numeric" autocomplete="off" value="${fmtInput(r.amount)}" aria-label="${esc(t('dl.amount'))}"></div>`).join('')}</div>
    ${skipped.length ? `<p class="note">${t('rv.skipped')} ${skipped.map(esc).join(', ')}</p>` : ''}
    <div class="acts">${btn(t(on.length === 1 ? 'rv.save1' : 'rv.save', { n: on.length }), 'save', 'go', unknown || !on.length ? 'disabled' : '')}${unknown && st.settings.apiKey ? btn(asking ? t('rv.asking') : t('rv.ai'), 'askai', 'strong', asking ? 'disabled' : '') : ''}</div></section>`;
}

async function runAI() {
  const st = store.getState();
  const review = ui.review;
  if (!st.settings.apiKey || !review || review.asking) return;
  const targets = review.rows.filter(isUnknown);
  if (!targets.length) return;
  review.asking = true;
  render();
  try {
    const res = await categorizeWithAI(targets, st.categories, st.settings.apiKey);
    for (const x of res) if (targets[x.index]) Object.assign(targets[x.index], { catId: x.catId, itemId: x.itemId, source: 'ai' });
    toast(t('ai.done', { a: res.length, b: targets.length }));
  } catch (e) {
    toast(t('ai.fail', { e: e.message || e }), 5000);
  }
  review.asking = false;
  if (ui.view === 'input' && ui.review === review) render();
}

/** Simpan baris yang dicentang. Mengembalikan jumlah, atau null bila ada nominal kosong. */
function commitRows(rows, focusPrefix) {
  const st = store.getState();
  // Baris yang dicentang tapi nominalnya kosong: jangan dilewati diam-diam.
  const zero = rows.findIndex((r) => r.include && !r.amount);
  if (zero >= 0) {
    toast(t('rv.needAmount', { n: rows[zero].desc || '?' }), 4000);
    $(`#${focusPrefix}${zero}`)?.focus();
    return null;
  }
  const month = store.ensureMonth(ui.month);
  let nTx = 0, nInc = 0;
  for (const r of rows) {
    if (!r.include) continue;
    if (r.isIncome) {
      let line = month.income.find((x) => x.id === (r.incomeId || month.income[0]?.id));
      if (!line) { line = { id: store.uid(), name: r.desc || t('bu.extra'), projected: 0, actual: 0 }; month.income.push(line); }
      line.actual = Number(line.actual || 0) + r.amount;
      nInc++;
      continue;
    }
    st.transactions.push({
      id: store.uid(), month: ui.month, date: r.date || '', desc: r.desc, amount: r.amount,
      catId: r.catId, itemId: r.itemId, source: r.source, createdAt: Date.now(),
    });
    // Simpan ke "ingatan" bila dikoreksi manual atau ditentukan AI, supaya lain kali tidak perlu AI.
    if (r.touched || r.source === 'ai') learn(r.desc, r.catId, r.itemId);
    nTx++;
  }
  store.save();
  return { nTx, nInc };
}

function saveReview() {
  const n = commitRows(ui.review.rows, 'ramt');
  if (!n) return;
  ui.review = null; ui.add = 'write';
  setDraft('');
  toast(t('sv.done', { n: n.nTx }) + (n.nInc ? t('sv.inc', { n: n.nInc }) : ''));
  setView('dashboard');
}

function openBills() {
  const today = ui.month === currentMonth() ? todayISO() : '';
  ui.bills = store.recurringEntries(ui.month).filter((r) => !r.paid).map((r) => ({ ...r, include: false, date: today, source: 'rutin' }));
}
function viewBills() {
  if (!ui.bills) openBills();
  const all = store.recurringEntries(ui.month);
  const paid = all.filter((r) => r.paid);
  const s = store.summarize(ui.month);
  const actual = Object.fromEntries(s.cats.flatMap((c) => c.items.map((i) => [i.id, i.actual])));
  const rows = ui.bills;
  const n = rows.filter((r) => r.include).length;
  const m = esc(monthName(ui.month));
  const sub = !all.length ? t('bi.none') : rows.length ? t('bi.sum', { m, a: paid.length, b: all.length }) : t('bi.all', { m });
  return `<section class="full">${backHead(t('nav.add'), 'write')}${big(rows.reduce((a, r) => a + r.amount, 0))}<p class="under">${sub}</p>${monthGuard()}
    ${rows.length ? `<div class="list">${rows.map((r, i) => `<div class="row bl"><button type="button" class="tick ${r.include ? 'on' : ''}" role="checkbox" aria-checked="${r.include}" ${act('btick:' + i)} aria-label="${esc(r.desc)}">✓</button><span class="nm">${esc(r.desc)}</span><em class="nm">${esc(catOf(r.catId)?.name)}</em><input class="n" data-ch="bamt:${i}" id="bamt${i}" inputmode="numeric" autocomplete="off" value="${fmtInput(r.amount)}" aria-label="${esc(t('dl.amount'))}"></div>`).join('')}</div>` : ''}
    <div class="acts">${rows.length ? btn(n ? t('bi.mark', { n }) : t('bi.tick'), 'pay', 'go', n ? '' : 'disabled') : ''}${btn(t('bi.choose'), 'manage')}</div>
    ${paid.length ? `<h2 class="h gap">${t('bi.paid')}</h2>${paid.map((r) => `<div class="row bl paid"><span>✓</span><span class="nm">${esc(r.desc)}</span><em>${esc(shortDate(r.paidDate))}</em><span class="n">${num(actual[r.itemId])}</span></div>`).join('')}` : ''}</section>`;
}

// ---------- transaksi ----------
function txList() {
  const q = normalizeText(ui.txFilter.q);
  return store.getState().transactions
    .filter((x) => x.month === ui.month)
    .filter((x) => !ui.txFilter.cat || x.catId === ui.txFilter.cat)
    .filter((x) => !q || normalizeText(x.desc).includes(q))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.createdAt - a.createdAt);
}
function txDays(list) {
  if (!list.length) return `<p class="none">${t('tx.empty')}</p>`;
  const colors = catColorMap();
  const groups = new Map();
  for (const x of list) { const k = x.date || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
  const label = (d) => (!d ? t('tx.noDate') : d === todayISO() ? t('tx.today') : fmtDate(d + 'T00:00', { weekday: 'long', day: 'numeric' }));
  return [...groups].map(([d, xs]) => `<div class="day"><span>${esc(label(d))}</span><span>${num(xs.reduce((a, x) => a + x.amount, 0))}</span></div>${xs.map((x) => {
    const { cat, item } = store.findItem(x.catId, x.itemId);
    return `<button type="button" class="row tx" ${act('edit:' + x.id)}>${swatch(colors[x.catId] || 'var(--c0)')}<span class="nm">${esc(x.desc)}</span><em class="nm">${esc(cat?.name || '?')}, ${esc(item?.name || '?')}</em><span class="n">${num(x.amount)}</span></button>`;
  }).join('')}`).join('');
}
const txSub = () => {
  const c = catOf(ui.txFilter.cat);
  return c ? `${t('tx.on', { c: esc(c.name) })} ${btn(t('tx.trend'), 'detail:' + c.id, 'lnk more')}` : ui.txFilter.q ? t('tx.found') : t('tx.all');
};
function viewTx() {
  const used = new Set(store.getState().transactions.filter((x) => x.month === ui.month).map((x) => x.catId));
  if (ui.txFilter.cat && !catOf(ui.txFilter.cat)) ui.txFilter.cat = '';
  const list = txList();
  const chip = (id, name) => `<button type="button" class="${ui.txFilter.cat === id ? 'on' : ''}" aria-pressed="${ui.txFilter.cat === id}" ${act('filter:' + id)}>${esc(name)}</button>`;
  return `<section><div class="plane">${monthHead(btn(t('nav.add'), 'new', 'r'))}<div id="txMoney">${big(list.reduce((a, x) => a + x.amount, 0))}</div><p class="under" id="txSub">${txSub()}</p></div>
    <div class="body"><div class="filter"><div class="chips">${chip('', t('tx.allCats'))}${cats().filter((c) => used.has(c.id) || c.id === ui.txFilter.cat).map((c) => chip(c.id, c.name)).join('')}</div>
    <input class="search" id="txSearch" type="search" placeholder="${esc(t('tx.search'))}" aria-label="${esc(t('tx.search'))}" value="${esc(ui.txFilter.q)}"></div><div id="txDays">${txDays(list)}</div></div></section>`;
}

function openTxDialog(tx) {
  const dlg = $('#txDialog');
  const f = $('#txForm');
  const st = store.getState();
  applyStaticText();
  $('#txTitle').textContent = tx ? t('dl.edit') : t('dl.add');
  f.desc.value = tx?.desc || '';
  f.amount.value = fmtInput(tx?.amount || '');
  f.date.value = tx ? tx.date || '' : ui.month === currentMonth() ? todayISO() : '';
  const catId = tx?.catId || cats()[0]?.id;
  f.catId.innerHTML = catOptions(catId);
  f.itemId.innerHTML = itemOptions(catId, tx?.itemId);
  f.learn.checked = true;
  const del = $('#txDelete');
  del.hidden = !tx;
  delete del.dataset.armed; del.classList.remove('dn'); del.textContent = t('dl.del');
  const guard = !tx && ui.month !== currentMonth();
  $('#txGuard').hidden = !guard;
  $('#txGuard').textContent = guard ? t('mo.other', { m: monthLabel(ui.month) }) : '';

  f.catId.onchange = () => { f.itemId.innerHTML = itemOptions(f.catId.value); };
  const memory = buildMemory(st.learned, st.transactions);
  f.desc.oninput = () => {
    if (tx) return;
    const c = categorize(f.desc.value, st.categories, st.learned, memory);
    if (c.catId) { f.catId.value = c.catId; f.itemId.innerHTML = itemOptions(c.catId, c.itemId); }
  };
  $('#txCancel').onclick = () => dlg.close();
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
  del.onclick = () => {
    if (!armed(del)) return;
    st.transactions = st.transactions.filter((x) => x.id !== tx.id);
    store.save(); dlg.close(); toast(t('dl.deleted')); render();
  };
  f.onsubmit = (e) => {
    e.preventDefault();
    const amount = parseAmount(f.amount.value);
    if (!f.desc.value.trim() || !amount) return toast(t('dl.need'));
    const data = { desc: f.desc.value.trim(), amount, date: f.date.value, catId: f.catId.value, itemId: f.itemId.value };
    if (data.date) data.month = data.date.slice(0, 7);
    if (tx) Object.assign(tx, data);
    else st.transactions.push({ id: store.uid(), month: data.month || ui.month, source: 'manual', createdAt: Date.now(), ...data });
    if (f.learn.checked) learn(data.desc, data.catId, data.itemId);
    if (data.month) store.ensureMonth(data.month);
    ui.bills = null;
    store.save(); dlg.close(); toast(t('c.saved')); render();
  };
  dlg.showModal();
  if (!tx) f.amount.focus();
}

// ---------- budget ----------
const planOf = (c, m) => c.items.reduce((a, i) => a + Number(m.budget[i.id] || 0), 0);
/** Pemasukan bulan ini: yang sudah diterima; bila belum ada, perkiraannya (aturan yang sama dengan Ringkasan). */
function incomeOf(m) {
  const sum = (k) => m.income.reduce((a, x) => a + Number(x[k] || 0), 0);
  const got = sum('actual');
  return { v: got || sum('projected'), got: got > 0 };
}
function incomeCard(m) {
  const { v, got } = incomeOf(m);
  return `<span>${t('bu.income')}</span><b>${num(v)}</b><small class="${v ? '' : 'none'}">${t(got ? 'bu.incGot' : v ? 'bu.incWait' : 'bu.incNone')}</small>`;
}
function budgetHero(m) {
  const plan = cats().reduce((a, c) => a + planOf(c, m), 0), inc = incomeOf(m).v;
  return `${big(plan)}<p class="under">${!inc ? t('bu.planned') : inc < plan ? t('bu.overInc', { v: rp(plan - inc) }) : t('bu.free', { v: rp(inc - plan) })}</p>`;
}
/** Perbarui total tanpa menggambar ulang, supaya kolom yang sedang diisi tidak kehilangan fokus. */
function refreshBudget() {
  const m = store.ensureMonth(ui.month);
  $('#budHero').innerHTML = budgetHero(m);
  $$('#budMenu [data-sum]').forEach((el) => { el.textContent = num(planOf(catOf(el.dataset.sum), m)); });
  $('#budMenu .inccard').innerHTML = incomeCard(m);
}

function viewBudget() {
  const m = store.ensureMonth(ui.month);
  const colors = catColorMap();
  if (ui.budCat !== '_income' && !catOf(ui.budCat)) ui.budCat = cats()[0]?.id || '_income';
  const item = (id, name, color, sum) => `<button type="button" class="${ui.budCat === id ? 'on' : ''}" ${act('budcat:' + id)}><span class="nm">${color ? swatch(color) : ''}${esc(name)}</span><em data-sum="${esc(id)}">${num(sum)}</em></button>`;
  const prev = shiftMonth(ui.month, -1);
  return `<section><div class="plane">${monthHead(btn(t('bu.copy', { m: esc(monthName(prev)) }), 'copyplan', 'r'))}<div id="budHero">${budgetHero(m)}</div></div>
    <div class="body split"><div class="menu" id="budMenu"><button type="button" class="inccard ${ui.budCat === '_income' ? 'on' : ''}" ${act('budcat:_income')}>${incomeCard(m)}</button><h2 class="h">${t('bu.byCat')}</h2>${cats().map((c) => item(c.id, c.name, colors[c.id], planOf(c, m))).join('')}${btn(t('bu.addCat'), 'newcat', 'add')}</div>
    <div id="budPane">${ui.budCat === '_income' ? incomePane(m) : ui.budEdit ? editPane(catOf(ui.budCat)) : planPane(catOf(ui.budCat), m)}</div></div></section>`;
}
const amountField = (ch, v, label, empty = '0') => `<input class="n" data-ch="${esc(ch)}" inputmode="numeric" autocomplete="off" placeholder="${empty}" value="${fmtInput(v)}" aria-label="${esc(label)}">`;
function incomePane(m) {
  return `<div class="pt"><h2>${t('bu.incFor', { m: esc(monthName(ui.month)) })}</h2></div>
    <div class="row inc hd"><i></i><span>${t('bu.expected')}</span><span>${t('bu.actual')}</span><i></i></div>
    ${m.income.map((x) => `<div class="row inc"><input data-ch="iname:${x.id}" value="${esc(x.name)}" aria-label="${esc(t('bu.incName'))}">${amountField('iplan:' + x.id, x.projected, `${x.name}, ${t('bu.expected')}`, '–')}${amountField('iact:' + x.id, x.actual, `${x.name}, ${t('bu.actual')}`, '–')}${btn('×', 'delinc:' + x.id, 'xx', `aria-label="${esc(t('dl.del'))} ${esc(x.name)}"`)}</div>`).join('')}
    ${btn(t('bu.addIncome'), 'addinc', 'txt')}
    <div class="field prevbal"><span>${t('bu.prevBal')}</span>${amountField('prevbal', m.prevBalance, t('bu.prevBal'))}</div>`;
}
function planPane(c, m) {
  const tag = (i) => [i.fixed && t('bu.fixed'), i.recurring && t('bu.rutin')].filter(Boolean).join(', ');
  return `<div class="pt"><h2>${esc(t('bu.planFor', { c: c.name }))}</h2>${btn(t('bu.edit'), 'budedit', 'txt')}</div>
    ${c.items.map((i) => `<div class="row bi"><span>${esc(i.name)}</span><em>${tag(i)}</em>${amountField('plan:' + i.id, m.budget[i.id], i.name)}</div>`).join('')}`;
}
function editPane(c) {
  return `<div class="pt"><h2>${esc(t('bu.editing', { c: c.name }))}</h2>${btn(t('bu.done'), 'budedit', 'txt acc')}</div>
    <label class="field"><span>${t('bu.catName')}</span><input id="catName" data-ch="cname" value="${esc(c.name)}"></label>
    <label class="field"><span>${t('bu.type')}</span><select data-ch="ctype">${['food', 'saving', 'variable'].map((k) => `<option value="${k}" ${c.type === k ? 'selected' : ''}>${t('type.' + k)}</option>`).join('')}</select></label>
    <div class="field sws"><span>${t('bu.good')}</span>${toggle(c.overIsGood, 'cgood', t('bu.good'))}</div>
    <h2 class="h gap">${t('bu.itemsKw')}</h2>
    ${c.items.map((i) => `<div class="row ed"><input data-ch="itname:${i.id}" value="${esc(i.name)}" aria-label="${esc(t('bu.itemName'))}">
      <span class="tgs">${btn(t('bu.fixed'), 'fixed:' + i.id, `tg ${i.fixed ? 'on' : ''}`, `aria-pressed="${!!i.fixed}"`)}${btn(t('bu.rutin'), 'recur:' + i.id, `tg ${i.recurring ? 'on' : ''}`, `aria-pressed="${!!i.recurring}"`)}</span>${btn('×', 'delitem:' + i.id, 'xx', `aria-label="${esc(t('bu.delItemBtn'))} ${esc(i.name)}"`)}
      <input class="kw" data-ch="itkw:${i.id}" value="${esc((i.keywords || []).join(', '))}" placeholder="${esc(t('bu.kw'))}" aria-label="${esc(i.name)}, ${esc(t('bu.kw'))}"></div>`).join('')}
    <div class="acts slim">${btn(t('bu.addItem'), 'additem')}${btn(t('bu.delCat'), 'delcat')}</div>`;
}

// ---------- pengaturan ----------
function viewSettings() {
  const st = store.getState().settings;
  const age = backupAgeDays();
  const item = (k, label, val = '', warn = false) => `<button type="button" class="${ui.set === k ? 'on ' : ''}${warn ? 'warn' : ''}" ${act('set:' + k)}><span>${label}</span><em>${val}</em></button>`;
  const on = (v) => t(v ? 'se.on' : 'se.off');
  return `<section class="set ${ui.setSub ? 'sub' : 'top'}"><div class="l"><h1>${t('nav.settings')}</h1><div class="menu">
      ${item('backup', t('se.backup'), age === null ? t('se.never') : age === 0 ? t('se.today') : age === 1 ? t('se.yesterday') : t('se.ago', { n: age }), needsBackup())}${item('export', t('se.export'))}${item('lock', t('se.lock'), on(lock.isEnabled()))}<hr>
      ${item('lang', t('se.lang'), getLang() === 'id' ? 'Indonesia' : 'English')}${item('num', t('se.numFmt'), num(1000000))}<hr>
      ${item('ai', t('se.ai'), on(st.apiKey))}${item('read', t('se.reading'))}<hr>${item('about', t('se.version'), APP_VERSION)}</div></div>
    <div class="pane"><div class="ponly">${ui.setSub ? backHead(t('nav.settings'), 'setback') : ''}</div>${PANES[ui.set]()}</div></section>`;
}
const hero = (title, sub = '') => `<h2>${title}</h2>${sub ? `<p class="sub">${sub}</p>` : ''}`;
const small = (s) => `<p class="sub sm">${s}</p>`;
const PANES = {
  backup() {
    if (ui.ask === 'restore') return `${hero(t('se.restoreQ'), t('se.restoreSub', { n: ui.restore.n, f: esc(ui.restore.name) }))}<div class="acts">${btn(t('se.restoreGo'), 'restore', 'go')}${btn(t('c.cancel'), 'ask:')}</div>`;
    const st = store.getState().settings;
    const age = backupAgeDays();
    const title = age === null ? t('se.neverT') : age === 0 ? t('se.todayT') : age === 1 ? t('se.yesterdayT') : t('se.agoT', { n: age });
    const sub = needsBackup() ? t('se.onlyHere') : st.lastBackupAt ? fmtDate(st.lastBackupAt, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
    return `${hero(title, esc(sub))}<div class="acts">${btn(t('se.backupGo'), 'share', 'go')}</div>
      <div class="opts"><button type="button" ${act('download')}><span>${t('se.download')}</span></button><label><span>${t('se.restore')}</span><input type="file" class="vh" data-ch="file" accept=".txt,.json,text/plain,application/json"></label></div>
      ${small(t('se.plainFile'))}${ui.persisted === false ? small(t('se.persistOff')) : ''}`;
  },
  export() {
    const year = ui.month.slice(0, 4);
    return `${hero(t('se.export'))}<div class="opts">${[['month', esc(monthLabel(ui.month))], ['year', t('se.year', { y: year })], ['all', t('se.allMonths')]].map(([k, l]) => `<button type="button" ${act('export:' + k)}><span>${l}</span></button>`).join('')}</div>`;
  },
  lock() {
    if (!lock.isEnabled()) return `${hero(t('se.lockOff'), t('se.lockOffSub'))}<div class="acts">${btn(t('se.pinNew'), 'pinon', 'go')}</div>`;
    return `${hero(t('se.lockOn'))}<div class="opts"><div><span>${t('se.pin6')}</span>${toggle(true, 'pinoff', t('se.pin6'))}</div>
      <div><span>${t('se.pinAfter')}</span><span class="seg">${[[90, t('se.s90')], [120, t('se.m2')], [300, t('se.m5')]].map(([v, l]) => btn(l, 'after:' + v, lock.lockAfterSec() === v ? 'on' : '', `aria-pressed="${lock.lockAfterSec() === v}"`)).join('')}</span></div>
      <button type="button" ${act('pinchange')}><span>${t('se.pinChange')}</span></button></div>${small(t('se.pinHint'))}`;
  },
  lang: () => choices([['en', 'English'], ['id', 'Bahasa Indonesia']], getLang(), 'lang'),
  num: () => choices([['dot', '70.000.000'], ['comma', '70,000,000']], store.getState().settings.numberFormat === 'comma' ? 'comma' : 'dot', 'num'),
  ai() {
    const st = store.getState().settings;
    if (!st.apiKey) return `${hero(t('se.aiOff'), t('se.aiOffSub'))}<div class="opts"><label><span>${t('se.apiKey')}</span><input id="apiKey" type="password" autocomplete="off" placeholder="sk-ant-…"></label></div><div class="acts">${btn(t('se.turnOn'), 'aion', 'go')}</div>${small(t('se.aiHint'))}`;
    const auto = st.aiMode === 'auto';
    const opt = (v, l, on) => `<button type="button" ${act('aimode:' + v)} aria-pressed="${on}"><span>${l}</span><em>${on ? '✓' : ''}</em></button>`;
    return `${hero(t('se.aiOn'), t('se.aiOnSub'))}<div class="opts">${opt('unknown', t('se.aiBtn'), !auto)}${opt('auto', t('se.aiAuto'), auto)}${btn(t('se.aiRemove'), 'aioff')}</div>${small(t('se.aiHint'))}`;
  },
  read() {
    const st = store.getState();
    const k = st.settings.smallNumberThousands, n = Object.keys(st.learned).length;
    return `${hero(t('se.means', { v: k ? num(35000) : '35' }))}<div class="opts"><div><span>${t('se.smallK')}</span>${toggle(k, 'smallk', t('se.smallK'))}</div><div><span>${n ? t('se.learned', { n }) : t('se.learned0')}</span>${n ? btn(t('se.forget'), 'forget', 'mut') : ''}</div></div>`;
  },
  about() {
    if (ui.ask === 'erase') return `${hero(t('se.resetQ'), t('se.resetSub'))}<div class="acts">${btn(t('se.backupFirst'), 'share', 'go')}${btn(t('se.resetGo'), 'erase', 'dn')}${btn(t('c.cancel'), 'ask:')}</div>`;
    return `${hero(t('se.versionT', { v: APP_VERSION }), 'Catatan Finansial')}<div class="acts">${btn(ui.checking ? t('se.checking') : t('se.check'), 'update', 'go', ui.checking ? 'disabled' : '')}</div><div class="opts">${btn(t('se.reset'), 'ask:erase', 'dn')}</div>`;
  },
};
const choices = (list, cur, a) => list.map(([v, l]) => `<button type="button" class="choice" ${act(`${a}:${v}`)} aria-pressed="${v === cur}"><h2 class="${v === cur ? '' : 'lt'}">${l}</h2></button>`).join('');

async function doExport(kind) {
  const all = Object.keys(store.getState().months);
  const keys = kind === 'month' ? [ui.month] : kind === 'year' ? all.filter((k) => k.startsWith(ui.month.slice(0, 4))) : all;
  if (!keys.length) return toast(t('se.noData'));
  try { const r = await exportExcel(keys); if (r !== 'cancelled') toast(r === 'shared' ? t('se.xShared') : t('se.xDl')); } catch (e) { toast(t('se.xFail', { e: e.message })); }
}
async function pickBackup(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!Array.isArray(data?.categories) || !Array.isArray(data?.transactions)) throw 0;
    ui.restore = { text, name: file.name, n: data.transactions.length };
    ui.ask = 'restore';
    render(true);
  } catch { toast(t('se.badFile'), 4000); }
}
function restoreBackup() {
  try {
    const prefs = { ...store.getState().settings };
    store.importJSON(ui.restore.text);
    const s = store.getState().settings;
    if (!s.apiKey) s.apiKey = prefs.apiKey;
    // Bahasa & format angka mengikuti perangkat ini, bukan file backup.
    s.lang = prefs.lang; s.numberFormat = prefs.numberFormat;
    store.save(); applyPrefs();
    dataReplaced();
    toast(t('se.restored'));
  } catch (err) { toast(t('se.failed', { e: err.message })); }
}
function eraseAll() {
  const prefs = { ...store.getState().settings };
  store.resetAll();
  Object.assign(store.getState().settings, { lang: prefs.lang, numberFormat: prefs.numberFormat });
  store.save();
  dataReplaced();
  toast(t('se.erased'));
}
function dataReplaced() {
  Object.assign(ui, { ask: null, restore: null, review: null, bills: null, add: 'write', budCat: null, txFilter: { cat: '', q: '' } });
  store.ensureMonth(ui.month);
  render(true);
}

// ---------- cek pembaruan ----------
/** Pasang service worker terbaru dan buang cache lama, supaya muat ulang memakai file versi baru. */
async function installLatest() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await reg.update().catch(() => {});
      const sw = reg.installing || reg.waiting;
      if (sw && sw.state !== 'activated') {
        await new Promise((res) => {
          const done = () => { if (sw.state === 'activated' || sw.state === 'redundant') res(); };
          sw.addEventListener('statechange', done);
          setTimeout(res, 8000);
        });
      }
    }
    // Isi ulang file aplikasi langsung dari server (melewati cache HTTP browser).
    const files = ['./', 'index.html', 'css/style.css', 'js/app.js', 'js/parser.js', 'js/store.js', 'js/defaults.js', 'js/export.js', 'js/ai.js', 'js/lock.js', 'js/version.js', 'js/i18n.js', 'fonts/schibsted-grotesk.woff2'];
    await Promise.all(files.map((f) => fetch(f, { cache: 'reload' }).catch(() => {})));
  } catch {}
}

async function checkForUpdate() {
  if (ui.checking) return;
  ui.checking = true; render();
  try {
    const src = await (await fetch(`js/version.js?t=${Date.now()}`, { cache: 'no-store' })).text();
    const latest = (src.match(/APP_VERSION\s*=\s*'([^']+)'/) || [])[1];
    if (!latest) throw new Error('no version');
    if (latest === APP_VERSION) {
      toast(t('se.upToDate'));
    } else {
      toast(t('se.updating', { v: latest }), 6000);
      await installLatest();
      // Muat ulang tanpa menanyakan PIN lagi: pembaruan ini dimulai dari aplikasi yang sudah terbuka kuncinya.
      try { sessionStorage.setItem('catfin.selfReload', String(Date.now())); } catch {}
      location.reload();
      return;
    }
  } catch {
    toast(t('se.checkFail'));
  }
  ui.checking = false;
  if (ui.view === 'settings') render();
}

// ---------- tindakan (data-a="nama:argumen") ----------
const itemById = (id) => catOf(ui.budCat)?.items.find((i) => i.id === id);
const incomeById = (id) => store.ensureMonth(ui.month).income.find((x) => x.id === id);
function openAdd(mode) {
  ui.view = 'input'; ui.stack = []; ui.sel = null; ui.add = mode;
  try { localStorage.setItem('catfin.view', 'input'); } catch {}
  render(true);
}
const ACTIONS = {
  shift: (d) => setMonth(shiftMonth(ui.month, Number(d))),
  today: () => setMonth(currentMonth()),
  back: pop,
  slice: pickSlice,
  detail: (catId) => push('detail', { catId, itemId: null }),
  item: (itemId) => push('detail', { catId: ui.detail.catId, itemId }),
  trend: () => push('trend'),
  point: (key) => { ui.point = key; render(); },
  budget: () => setView('budget'),
  income: () => { ui.budCat = '_income'; setView('budget'); },

  write: () => { ui.review = null; ui.bills = null; openAdd('write'); },
  bills: () => { openBills(); openAdd('bills'); },
  review: () => {
    const text = getDraft();
    if (!text.trim()) { toast(t('in.emptyNotes')); $('#notes').focus(); return; }
    buildReview(text);
    if (!ui.review.rows.length) { ui.review = null; toast(t('in.noAmounts')); return; }
    openAdd('review');
    if (store.getState().settings.aiMode === 'auto') runAI();
  },
  paste: async () => {
    try {
      const txt = await navigator.clipboard.readText();
      const cur = getDraft();
      setDraft((cur ? cur + '\n' : '') + txt);
      render();
    } catch { toast(t('in.clipFail'), 4000); }
  },
  clear: () => { setDraft(''); render(); },
  tick: (i) => { const r = ui.review.rows[i]; r.include = !r.include; render(); },
  askai: runAI,
  save: saveReview,
  btick: (i) => { ui.bills[i].include = !ui.bills[i].include; render(); },
  pay: () => {
    const n = commitRows(ui.bills, 'bamt');
    if (!n) return;
    openBills(); render(true); toast(t('bi.done', { n: n.nTx }));
  },
  manage: () => {
    const first = cats().find((c) => c.items.some((i) => i.recurring)) || cats()[0];
    ui.budCat = first?.id; setView('budget'); ui.budEdit = true; render(true);
  },
  new: () => openTxDialog(null),
  edit: (id) => { const x = store.getState().transactions.find((q) => q.id === id); if (x) openTxDialog(x); },
  filter: (id) => {
    const x = $('.chips').scrollLeft;
    ui.txFilter.cat = id; render(); $('.chips').scrollLeft = x;
  },

  budcat: (id) => { ui.budCat = id; ui.budEdit = false; render(); if (window.innerWidth <= 760) $('#budPane').scrollIntoView({ block: 'start', behavior: 'smooth' }); },
  budedit: () => { ui.budEdit = !ui.budEdit; render(); },
  copyplan: (_, el) => {
    const st = store.getState(), prev = st.months[shiftMonth(ui.month, -1)];
    if (!prev) return toast(t('bu.noPrev'));
    if (!armed(el)) return;
    st.months[ui.month].budget = { ...prev.budget }; store.save(); render(); toast(t('bu.copied'));
  },
  newcat: () => {
    const c = { id: store.uid(), name: t('bu.newCat'), type: 'variable', items: [{ id: store.uid(), name: t('c.others'), keywords: [] }] };
    cats().push(c); ui.budCat = c.id; ui.budEdit = true; store.save(); render();
    const n = $('#catName'); n.focus(); n.select();
  },
  delcat: (_, el) => {
    const st = store.getState();
    if (st.transactions.some((x) => x.catId === ui.budCat)) return toast(t('bu.catHasTx'));
    if (!armed(el)) return;
    st.categories = st.categories.filter((c) => c.id !== ui.budCat); ui.budCat = null; ui.budEdit = false; store.save(); render(true);
  },
  cgood: () => { const c = catOf(ui.budCat); c.overIsGood = !c.overIsGood; store.save(); render(); },
  fixed: (id) => { const i = itemById(id); i.fixed = !i.fixed; store.save(); render(); },
  recur: (id) => { const i = itemById(id); i.recurring = !i.recurring; ui.bills = null; store.save(); render(); },
  additem: () => { const id = store.uid(); catOf(ui.budCat).items.push({ id, name: t('bu.newItem'), keywords: [] }); store.save(); render(); const n = $(`[data-ch="itname:${id}"]`); n.focus(); n.select(); },
  delitem: (id, el) => {
    const c = catOf(ui.budCat);
    if (store.getState().transactions.some((x) => x.itemId === id)) return toast(t('bu.itemHasTx'));
    if (c.items.length === 1) return toast(t('bu.minOne'));
    if (!armed(el, t('c.del'))) return;
    c.items = c.items.filter((i) => i.id !== id); store.save(); render();
  },
  addinc: () => { store.ensureMonth(ui.month).income.push({ id: store.uid(), name: t('bu.extra'), projected: 0, actual: 0 }); store.save(); render(); },
  delinc: (id, el) => {
    if (!armed(el, t('c.del'))) return;
    const m = store.ensureMonth(ui.month); m.income = m.income.filter((x) => x.id !== id); store.save(); render();
  },

  set: (k) => { Object.assign(ui, { set: k, setSub: true, ask: null, restore: null }); render(true); },
  setback: () => { Object.assign(ui, { set: 'backup', setSub: false, ask: null, restore: null }); render(true); },
  ask: (k) => { ui.ask = k || null; ui.restore = k ? ui.restore : null; render(true); },
  share: shareBackup,
  download: downloadBackup,
  restore: restoreBackup,
  erase: eraseAll,
  export: doExport,
  pinon: async () => { toast((await lock.enableFlow()) ? t('se.pinOnT') : t('c.cancelled')); render(); },
  pinoff: async () => { toast((await lock.disableFlow()) ? t('se.pinOffT') : t('c.cancelled')); render(); },
  pinchange: async () => { toast((await lock.changeFlow()) ? t('se.pinChanged') : t('c.cancelled')); },
  after: (s) => { lock.setLockAfter(Number(s)); render(); },
  lang: (l) => { store.getState().settings.lang = l; store.save(); applyPrefs(); applyStaticText(); render(); },
  num: (f) => { store.getState().settings.numberFormat = f; store.save(); applyPrefs(); render(); },
  aion: () => {
    const v = $('#apiKey').value.trim();
    if (!v) { $('#apiKey').focus(); return; }
    store.getState().settings.apiKey = v; store.save(); render();
  },
  aioff: (_, el) => { if (!armed(el)) return; store.getState().settings.apiKey = ''; store.save(); render(); },
  aimode: (m) => { store.getState().settings.aiMode = m; store.save(); render(); },
  smallk: () => { const s = store.getState().settings; s.smallNumberThousands = !s.smallNumberThousands; store.save(); render(); },
  forget: (_, el) => { if (!armed(el)) return; store.getState().learned = {}; store.save(); render(); },
  update: checkForUpdate,
};

// ---------- isian (data-ch="nama:argumen", saat nilai selesai diubah) ----------
const saveQuiet = () => { store.save(); toast(t('c.saved'), 1000); };
// Hanya angka besar yang diperbarui: menggambar ulang di sini membuat ketukan ke tombol Simpan hilang.
const refreshSum = (rows) => { $('.money', app).outerHTML = big(rows.reduce((a, r) => a + r.amount, 0)); };
/** Baris lain dengan tulisan yang sama ikut kategori yang baru dipilih, kecuali sudah dipilih sendiri. */
function sameText(i) {
  const rows = ui.review.rows, src = rows[i], key = normalizeText(src.desc);
  for (const r of rows) if (r !== src && !r.isIncome && !r.touched && normalizeText(r.desc) === key) Object.assign(r, { catId: src.catId, itemId: src.itemId, source: 'manual' });
}
const CHANGES = {
  month: (_, el) => { if (el.value) setMonth(el.value); },
  rdesc: (i, el) => { ui.review.rows[i].desc = el.value.trim(); },
  ramt: (i, el) => { ui.review.rows[i].amount = parseAmount(el.value); refreshSum(ui.review.rows.filter((r) => r.include && !r.isIncome)); },
  rinc: (i, el) => { ui.review.rows[i].incomeId = el.value; },
  rcat: (i, el) => {
    const c = catOf(el.value);
    if (!c) return;
    Object.assign(ui.review.rows[i], { catId: c.id, itemId: (c.items.find((x) => /lainnya|other/i.test(x.name)) || c.items[0]).id, touched: true, source: 'manual' });
    sameText(i);
    render();
  },
  ritem: (i, el) => { Object.assign(ui.review.rows[i], { itemId: el.value, touched: true, source: 'manual' }); sameText(i); render(); },
  bamt: (i, el) => { ui.bills[i].amount = parseAmount(el.value); refreshSum(ui.bills); },
  plan: (id, el) => {
    const m = store.ensureMonth(ui.month), v = parseAmount(el.value);
    if (v) m.budget[id] = v; else delete m.budget[id];
    saveQuiet(); refreshBudget();
  },
  iname: (id, el) => { incomeById(id).name = el.value.trim() || incomeById(id).name; saveQuiet(); },
  iplan: (id, el) => { incomeById(id).projected = parseAmount(el.value); saveQuiet(); refreshBudget(); },
  iact: (id, el) => { incomeById(id).actual = parseAmount(el.value); saveQuiet(); refreshBudget(); },
  prevbal: (_, el) => { store.ensureMonth(ui.month).prevBalance = parseAmount(el.value); saveQuiet(); },
  cname: (_, el) => { const c = catOf(ui.budCat); c.name = el.value.trim() || c.name; saveQuiet(); $('#budMenu .on .nm').lastChild.textContent = c.name; },
  ctype: (_, el) => { catOf(ui.budCat).type = el.value; saveQuiet(); },
  itname: (id, el) => { const i = itemById(id); i.name = el.value.trim() || i.name; saveQuiet(); },
  itkw: (id, el) => { itemById(id).keywords = el.value.split(',').map((s) => s.trim()).filter(Boolean); saveQuiet(); },
  file: (_, el) => pickBackup(el.files[0]),
};

const split = (s) => { const i = s.indexOf(':'); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; };
const app = $('#app');
app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (el && !el.disabled) { const [name, arg] = split(el.dataset.a); ACTIONS[name](arg, el); return; }
  const mon = e.target.closest('.mon');
  if (mon) { try { $('input', mon).showPicker(); } catch {} }
});
app.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('g[data-a]')) { e.preventDefault(); const [name, arg] = split(e.target.dataset.a); ACTIONS[name](arg, e.target); }
});
app.addEventListener('change', (e) => { const c = e.target.dataset.ch; if (c) { const [name, arg] = split(c); CHANGES[name](arg, e.target); } });
app.addEventListener('input', (e) => {
  if (e.target.id === 'notes') {
    setDraft(e.target.value);
    const go = $('[data-a="review"]', app);
    go.disabled = !e.target.value.trim();
    $('[data-a="clear"]', app).hidden = !e.target.value;
  }
  if (e.target.id === 'txSearch') {
    ui.txFilter.q = e.target.value;
    const list = txList();
    $('#txMoney').innerHTML = big(list.reduce((a, x) => a + x.amount, 0));
    $('#txSub').innerHTML = txSub();
    $('#txDays').innerHTML = txDays(list);
  }
});

// ---------- init ----------
$$('.rail button').forEach((b) => (b.onclick = () => {
  // Tab Add: ketuk lagi saat sudah di sana = kembali ke catatan; pemeriksaan yang belum disimpan tetap ada.
  if (b.dataset.view === 'input' && (ui.view === 'input' || !ui.review)) { ui.add = 'write'; ui.review = null; ui.bills = null; }
  setView(b.dataset.view);
}));

store.ensureMonth(ui.month);
applyStaticText();

// Teks yang dibagikan dari aplikasi Notes (Android "Bagikan" → Catatan Finansial)
const params = new URLSearchParams(location.search);
const shared = [params.get('title'), params.get('text')].filter(Boolean).join('\n');
let startView = 'dashboard';
try { startView = localStorage.getItem('catfin.view') || 'dashboard'; } catch {}
if (!TABS.includes(startView)) startView = 'dashboard';
if (shared) {
  setDraft(shared);
  history.replaceState(null, '', location.pathname);
  startView = 'input';
}
setView(startView);

/** Lupa PIN: dipanggil dari layar kunci setelah dikonfirmasi dua kali. */
function forgotPin() {
  store.resetAll();
  lock.clearLock();
  location.reload();
}
let selfReload = false;
try {
  const ts = Number(sessionStorage.getItem('catfin.selfReload') || 0);
  sessionStorage.removeItem('catfin.selfReload');
  selfReload = ts > 0 && Date.now() - ts < 20000;
} catch {}
lock.initAutoLock(forgotPin, { skipFirst: selfReload });

// Kembali ke bulan berjalan bila aplikasi ditinggal lebih lama dari batas kunci otomatis.
let awaySince = null;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { awaySince = Date.now(); return; }
  const away = awaySince ? Date.now() - awaySince : 0;
  awaySince = null;
  if (away < lock.lockAfterSec() * 1000) return;
  if (ui.review || $('dialog[open]')) return; // jangan ubah bulan saat sedang memeriksa hasil (pengingat bulan tetap tampil)
  if (ui.month !== currentMonth()) { ui.month = currentMonth(); store.ensureMonth(ui.month); }
  ui.bills = null; ui.point = null;
  if (!TABS.includes(ui.view)) setView(tabOf()); else render();
});

// Minta Chrome/Android tidak membersihkan penyimpanan aplikasi ini secara otomatis
// (melindungi salinan offline dan data keuangan saat memori perangkat penuh).
(async () => {
  try {
    if (!navigator.storage?.persisted) return;
    ui.persisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
    if (ui.view === 'settings' && ui.persisted === false && !$('#app input:focus')) render();
  } catch {}
})();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
