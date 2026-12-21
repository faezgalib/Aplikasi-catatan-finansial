// Donut di Overview. Ditulis sendiri, tanpa library.
// Elemennya dibuat sekali lalu dipakai terus: saat bulan atau datanya berganti, setiap irisan
// bergerak dari posisi terakhirnya ke posisi baru, dan nilai di tengah bergulir ke yang aktif.

const R = 172, r = 126, CORNER = 7, GAP = 5; // satuan viewBox 360 x 360
const TAU = Math.PI * 2;
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (name) => document.createElementNS(NS, name);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Bentuk irisan dari sudut a sampai b (radian, dari atas searah jarum jam). Sudut bulat = garis tepi tebal `2c` yang sambungannya bulat. */
export function slicePath(a, b, R1 = R, R0 = r) {
  const w = b - a;
  if (w <= 1e-4) return { d: '', c: 0 };
  const p = (rad, t) => `${(rad * Math.sin(t)).toFixed(2)} ${(-rad * Math.cos(t)).toFixed(2)}`;
  if (w >= TAU - 1e-3) {
    const ring = (rad, dir) => `M${p(rad, 0)}A${rad} ${rad} 0 1 ${dir} ${p(rad, Math.PI)}A${rad} ${rad} 0 1 ${dir} ${p(rad, 0)}Z`;
    return { d: ring(R1, 1) + ring(R0, 0), c: 0 };
  }
  const room = R0 * (w >= Math.PI ? 1 : Math.sin(w / 2)); // setengah lebar irisan di sisi dalam
  const gap = Math.min(GAP / 2, room / 2, ((TAU - w) * R0) / 2); // irisan sangat tipis tetap terlihat, tidak habis dimakan celah
  const c = clamp(room - gap, 0, CORNER);
  const o = Math.asin((gap + c) / (R1 - c)), i = Math.asin(Math.min(1, (gap + c) / (R0 + c)));
  const Ro = (R1 - c).toFixed(2), Ri = (R0 + c).toFixed(2);
  return { c, d: `M${p(+Ro, a + o)}A${Ro} ${Ro} 0 ${w - 2 * o > Math.PI ? 1 : 0} 1 ${p(+Ro, b - o)}L${p(+Ri, b - i)}A${Ri} ${Ri} 0 ${w - 2 * i > Math.PI ? 1 : 0} 0 ${p(+Ri, a + i)}Z` };
}

// Pegas: posisi x, kecepatan v, tujuan to. Kecepatan dipertahankan bila tujuan berubah di tengah jalan.
const spring = (x, v = 0) => ({ x, v, to: x });
const SOFT = { k: 95, d: 19.5 }, QUICK = { k: 420, d: 32 };
function step(s, { k, d }, dt, eps) {
  s.v += (k * (s.to - s.x) - d * s.v) * dt;
  s.x += s.v * dt;
  if (Math.abs(s.to - s.x) < eps && Math.abs(s.v) < eps * 4) { s.x = s.to; s.v = 0; return false; }
  return true;
}

/**
 * @param {(id: string|null) => void} onPick  irisan diketuk (null = bagian tengah / Escape)
 * update(slices, { label, sel, idle })
 *   slices: [{ id, name, share (0..1), color, label, rest }]
 *   sel: id terpilih; idle dan read(slice): isi bagian tengah { key, value, format, name, sub, big, cls }
 */
export function createDonut(onPick) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.createElement('div');
  root.className = 'ring';
  const svg = svgEl('svg');
  svg.setAttribute('viewBox', '-180 -180 360 360');
  svg.setAttribute('role', 'group');
  const center = document.createElement('div');
  center.className = 'ctr';
  root.append(svg, center);

  let parts = [];      // { id, a, b, lift, g, path, text, leaving, share }
  let opts = null, sel = null, preview = null, face = null, raf = 0, last = 0;

  const alive = () => parts.filter((x) => !x.leaving);

  function paint() {
    for (const x of parts) {
      const l = Math.max(0, x.lift.x), { d, c } = slicePath(x.a.x, x.b.x, R + l * 3, r - l);
      x.path.setAttribute('d', d);
      x.path.setAttribute('stroke-width', (c * 2).toFixed(2));
      const m = (x.a.x + x.b.x) / 2;
      x.g.setAttribute('transform', `translate(${(Math.sin(m) * l * 6).toFixed(2)} ${(-Math.cos(m) * l * 6).toFixed(2)})`);
      x.text.setAttribute('x', (149 * Math.sin(m)).toFixed(1));
      x.text.setAttribute('y', (-149 * Math.cos(m)).toFixed(1));
    }
    if (face?.num) face.big.textContent = face.format(face.num.x);
  }

  function frame(now) {
    raf = 0;
    let left = Math.min(0.05, last ? (now - last) / 1000 : 1 / 60), moving = false;
    last = now;
    if (!root.isConnected) return finish();
    while (left > 0) {
      const dt = Math.min(left, 1 / 240);
      left -= dt;
      moving = false;
      for (const x of parts) {
        const a = step(x.a, SOFT, dt, 2e-4), b = step(x.b, SOFT, dt, 2e-4), l = step(x.lift, QUICK, dt, 2e-3);
        moving = a || b || l || moving;
      }
      if (face?.num) moving = step(face.num, QUICK, dt, face.eps) || moving;
    }
    if (!moving) return finish();
    paint();
    raf = requestAnimationFrame(frame);
  }
  /** Langsung ke posisi akhir. */
  function finish() {
    for (const x of parts) for (const s of [x.a, x.b, x.lift]) { s.x = s.to; s.v = 0; }
    if (face?.num) { face.num.x = face.num.to; face.num.v = 0; }
    parts.filter((x) => x.leaving).forEach((x) => x.g.remove());
    parts = alive();
    paint();
  }
  function run() {
    if (calm.matches || !root.isConnected) { cancelAnimationFrame(raf); raf = 0; finish(); return; }
    paint();
    if (!raf) { last = 0; raf = requestAnimationFrame(frame); }
  }

  /** Isi bagian tengah: kunci sama = angkanya menghitung, kunci beda = bergulir. */
  function show() {
    const id = preview ?? sel;
    const i = alive().findIndex((x) => x.id === id);
    const want = i < 0 ? opts.idle : opts.read(opts.slices[i]);
    root.classList.toggle('dim', i >= 0);
    for (const x of parts) x.g.classList.toggle('hit', x.id === id);
    if (face && face.key === want.key) {
      face.format = want.format;
      face.num.to = want.value;
      face.eps = Math.max(Math.abs(want.value - face.num.x) * 1e-3, 1e-6);
      face.name.textContent = want.name; face.sub.textContent = want.sub; face.el.className = `face ${want.cls || ''}`;
      return;
    }
    const el = document.createElement('div');
    const [name, big, sub] = ['span', 'b', 'span'].map((tag) => el.appendChild(document.createElement(tag)));
    name.textContent = want.name; sub.textContent = want.sub; big.textContent = want.format(want.value);
    el.className = `face ${want.cls || ''}`;
    const down = face && i < face.index, old = face?.el;
    if (old && root.isConnected && !calm.matches) {
      old.setAttribute('aria-hidden', 'true');
      old.classList.add('out', down ? 'dn' : 'up');
      setTimeout(() => old.remove(), 260);
      el.classList.add(down ? 'up' : 'dn', 'wait');
      center.append(el);
      el.getBoundingClientRect(); // catat posisi awal supaya perpindahannya bergulir
      el.classList.remove('up', 'dn', 'wait');
    } else center.replaceChildren(el);
    face = { key: want.key, index: i, el, name, big, sub, format: want.format, num: spring(want.value), eps: 1e-6 };
  }

  function select(id) {
    sel = id; preview = null;
    for (const x of parts) {
      x.lift.to = x.id === sel && !x.leaving ? 1 : 0;
      x.g.setAttribute('aria-pressed', String(x.id === sel));
    }
    show();
    run();
  }

  function update(next) {
    opts = next;
    svg.setAttribute('aria-label', next.label);
    const old = new Map(parts.map((x) => [x.id, x]));
    const list = [];
    let at = 0, edge = spring(0);
    for (const s of next.slices) {
      let x = old.get(s.id);
      if (!x) { // irisan baru terbuka dari tepi irisan sebelumnya
        const g = svgEl('g'), path = svgEl('path'), text = svgEl('text');
        g.append(path, text);
        g.dataset.a = `slice:${s.id}`;
        g.setAttribute('tabindex', '0'); g.setAttribute('role', 'button');
        x = { id: s.id, a: spring(edge.x, edge.v), b: spring(edge.x, edge.v), lift: spring(0), g, path, text };
      }
      old.delete(s.id);
      x.leaving = false;
      x.a.to = at * TAU; at += s.share; x.b.to = Math.min(at, 1) * TAU;
      x.g.setAttribute('class', s.rest ? 'rest' : '');
      x.g.setAttribute('aria-label', `${s.name} ${s.label}`);
      x.path.setAttribute('fill', s.color); x.path.setAttribute('stroke', s.color);
      x.text.textContent = s.label;
      x.text.setAttribute('class', s.share < 0.05 ? 'off' : '');
      list.push(x);
      edge = x.b;
    }
    // Irisan yang hilang menutup di tempatnya, lalu dihapus.
    let prev = null;
    for (const x of parts) {
      if (!old.has(x.id)) { prev = x; continue; }
      x.leaving = true;
      x.a.to = x.b.to = prev ? prev.b.to : 0;
      list.splice(prev ? list.indexOf(prev) + 1 : 0, 0, x);
      prev = x;
    }
    parts = list;
    svg.replaceChildren(...parts.map((x) => x.g));
    select(next.slices.some((s) => s.id === next.sel) ? next.sel : null);
  }

  // Sudut yang menentukan irisan, jadi celah dan irisan tipis tetap mudah diketuk.
  function hit(e) {
    const box = svg.getBoundingClientRect(), k = 360 / box.width;
    const x = (e.clientX - box.left) * k - 180, y = (e.clientY - box.top) * k - 180, far = Math.hypot(x, y);
    if (far < r - 6 || far > R + 10) return null;
    const turn = (Math.atan2(x, -y) + TAU) % TAU;
    return alive().find((s) => turn >= s.a.to && turn < s.b.to)?.id ?? null;
  }
  svg.addEventListener('click', (e) => {
    e.stopPropagation();
    onPick(e.target.closest('g')?.dataset.a.slice(6) ?? hit(e));
  });
  const peek = (id) => { if (id !== preview) { preview = id; show(); run(); } };
  svg.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') peek(hit(e)); });
  svg.addEventListener('pointerleave', () => peek(null));
  svg.addEventListener('keydown', (e) => { if (e.key === 'Escape') onPick(null); });

  return { el: root, update, select };
}
