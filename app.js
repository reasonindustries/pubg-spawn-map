// PUBG Spawn Map viewer. No dependencies; everything is drawn on one canvas.
// Icons are line drawings on a 24 x 24 grid, used both on the canvas and in the legend.
const ring = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const LAYERS = {
  car:    { label: 'Cars & trucks',   color: '#ffc021',
            icon: `M2.5 15.5v-3.2l2.4-.9 2.4-4.4h8.2l3.3 4.2 2.7 1v3.3M10 15.5h4M8 11.5h9.5${ring(7.2, 16, 2.3)}${ring(16.8, 16, 2.3)}` },
  bike:   { label: 'Bikes & small rides', color: '#ff7d5e',
            icon: `${ring(5.5, 16, 3.2)}${ring(18.5, 16, 3.2)}M5.5 16l4.5-6.5h4.5l4 6.5M10 9.5l-1.5-3h-2.5M14.5 9.5l2.5-3.5h2M9 16h5l-2-4` },
  boat:   { label: 'Boats',           color: '#4fc3ff',
            icon: `M2.5 12.5h19l-3.2 5.5h-12.6zM8 12.5v-4.5h5.5l2.5 4.5M10.5 8v-3M2.5 21c2-1.4 3.5-1.4 5 0s3 1.4 4.5 0 3-1.4 4.5 0 3 1.4 5 0` },
  glider: { label: 'Motor gliders',   color: '#d3a4ff',
            icon: `M12 2.5c1 0 1.6 1.2 1.6 3v3.2l8 4.3v2l-8-1.8v4.3l2.6 1.8v1.4l-4.2-.9-4.2.9v-1.4l2.6-1.8v-4.3l-8 1.8v-2l8-4.3v-3.200c0-1.800.600-3 1.600-3z`, fill: true },
};
for (const l of Object.values(LAYERS)) l.path = new Path2D(l.icon);
const SIZES = [2048, 4096, 8192];
const MAX_ZOOM = 48;
const $ = (id) => document.getElementById(id);
const stage = $('stage'), canvas = $('canvas'), ctx = canvas.getContext('2d');
const tip = $('tip'), empty = $('empty');

const state = {
  index: null, names: {}, slug: 'erangel', data: null,
  layers: new Set(Object.keys(LAYERS)), mode: 'all', minRate: 5, grid: true, measuring: false,
  view: { scale: 1, x: 0, y: 0 },          // scale = CSS px per world unit; x/y = screen px of world origin
  w: 0, h: 0, dpr: 1,
  images: {},                               // slug -> { size -> HTMLImageElement | 'loading' | 'failed' }
  visible: [], hover: null, pinned: null, measure: [], pointerWorld: null,
};
const dataCache = new Map();

// ---------- data ----------
const getJSON = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); };

async function init() {
  [state.index, state.names] = await Promise.all([
    getJSON('data/index.json'),
    getJSON('data/vehicle-names.json').catch(() => ({})),
  ]);
  const wanted = new URLSearchParams(location.search).get('map');
  if (state.index.maps[wanted]) state.slug = wanted;
  buildMapNav(); buildLayers(); resize(); await selectMap(state.slug, false);
}

async function selectMap(slug, push = true) {
  state.slug = slug; state.data = null; state.hover = state.pinned = null; state.measure = [];
  tip.hidden = true;
  if (push) { const u = new URL(location.href); u.searchParams.set('map', slug); history.replaceState(null, '', u); }
  for (const b of $('maps').children) b.classList.toggle('on', b.dataset.slug === slug);
  fitView(); refresh();
  const meta = state.index.maps[slug];
  if (meta.spots > 0) {
    try {
      if (!dataCache.has(slug)) dataCache.set(slug, await getJSON(`data/${slug}.json`));
      if (state.slug === slug) state.data = dataCache.get(slug);
    } catch { /* handled by the empty-state banner */ }
  }
  refresh();
}

const meta = () => state.index.maps[state.slug];
function spotCount(s) { return state.mode === 'all' ? s.n + s.r : state.mode === 'normal' ? s.n : s.r; }
function totalMatches() { const t = state.data?.totals; return !t ? 0 : state.mode === 'all' ? t.normal + t.ranked : t[state.mode]; }
function spotRate(s) { const t = totalMatches(); return t ? spotCount(s) / t : 0; }

function refresh() {
  const d = state.data, counts = Object.fromEntries(Object.keys(LAYERS).map((k) => [k, 0]));
  state.visible = [];
  if (d) for (const s of d.spots) {
    if (spotCount(s) === 0 || spotRate(s) * 100 < state.minRate) continue;
    counts[s.cat]++;
    if (state.layers.has(s.cat)) state.visible.push(s);
  }
  for (const k in counts) $('count-' + k).textContent = counts[k];
  const m = meta(), day = (s) => s.slice(0, 10);
  $('dataInfo').textContent = d
    ? `${m.name}: ${totalMatches().toLocaleString()} matches analysed (${day(d.from)} to ${day(d.to)}), ${state.visible.length} spots shown.`
    : `${m.name}: no match data collected yet.`;
  empty.hidden = !!d;
  if (!d) empty.innerHTML = `<b>No spawn data for ${m.name} yet.</b><br>Spots are worked out from recent public matches, and none on this map have been collected so far. The map, grid and measuring tool still work.`;
  draw();
}

// ---------- UI ----------
function buildMapNav() {
  for (const [slug, m] of Object.entries(state.index.maps)) {
    const b = document.createElement('button');
    b.dataset.slug = slug;
    b.innerHTML = m.name + (m.spots ? `<small>${m.spots}</small>` : '');
    b.onclick = () => selectMap(slug);
    $('maps').append(b);
  }
}
function buildLayers() {
  for (const [k, l] of Object.entries(LAYERS)) {
    const el = document.createElement('label');
    el.className = 'layer';
    el.innerHTML = `<input type="checkbox" checked><svg viewBox="0 0 24 24" style="color:${l.color}" class="${l.fill ? 'solid' : ''}"><path d="${l.icon}"/></svg>${l.label}<span id="count-${k}">0</span>`;
    el.querySelector('input').onchange = (e) => { e.target.checked ? state.layers.add(k) : state.layers.delete(k); refresh(); };
    $('layers').append(el);
  }
}
$('modes').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  state.mode = b.dataset.mode;
  for (const x of $('modes').children) x.classList.toggle('on', x === b);
  refresh();
};
$('minRate').oninput = (e) => { state.minRate = +e.target.value; $('minLabel').textContent = state.minRate + '%'; refresh(); };
$('grid').onchange = (e) => { state.grid = e.target.checked; draw(); };
$('measure').onchange = (e) => { state.measuring = e.target.checked; state.measure = []; stage.classList.toggle('measuring', state.measuring); draw(); };
$('zin').onclick = () => zoomAt(1.6, state.w / 2, state.h / 2);
$('zout').onclick = () => zoomAt(1 / 1.6, state.w / 2, state.h / 2);
$('zreset').onclick = () => { fitView(); draw(); };
$('save').onclick = () => canvas.toBlob((blob) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `pubg-${state.slug}-spawns.png`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

// ---------- view ----------
function fitScale() { return Math.min(state.w, state.h) / meta().size; }
function fitView() {
  if (!state.index) return;
  const s = fitScale(), size = meta().size;
  state.view = { scale: s, x: (state.w - size * s) / 2, y: (state.h - size * s) / 2 };
}
function clampView() {
  const v = state.view, size = meta().size, min = fitScale();
  v.scale = Math.max(min, Math.min(min * MAX_ZOOM, v.scale));
  const span = size * v.scale;
  // keep the map covering the stage when it is bigger, centred when smaller
  v.x = span <= state.w ? (state.w - span) / 2 : Math.min(0, Math.max(state.w - span, v.x));
  v.y = span <= state.h ? (state.h - span) / 2 : Math.min(0, Math.max(state.h - span, v.y));
}
function zoomAt(factor, sx, sy) {
  const v = state.view, before = v.scale;
  v.scale *= factor; clampView();
  const f = v.scale / before;
  v.x = sx - (sx - v.x) * f; v.y = sy - (sy - v.y) * f;
  clampView(); draw();
}
const toWorld = (sx, sy) => ({ x: (sx - state.view.x) / state.view.scale, y: (sy - state.view.y) / state.view.scale });
const toScreen = (wx, wy) => ({ x: state.view.x + wx * state.view.scale, y: state.view.y + wy * state.view.scale });

function resize() {
  const r = stage.getBoundingClientRect(), old = { w: state.w, h: state.h };
  state.w = r.width; state.h = r.height; state.dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(state.w * state.dpr); canvas.height = Math.round(state.h * state.dpr);
  if (!state.index) return;
  if (!old.w) fitView(); else clampView();
  draw();
}
new ResizeObserver(resize).observe(stage);

// ---------- map imagery ----------
function mapImage() {
  const slug = state.slug, set = (state.images[slug] ||= {});
  const need = meta().size * state.view.scale * state.dpr;
  const want = SIZES.find((s) => s >= need * 0.75) || SIZES.at(-1);
  // always make sure the small one is there first so something shows quickly
  for (const size of want === SIZES[0] ? [want] : [SIZES[0], want]) {
    if (set[size]) continue;
    set[size] = 'loading';
    const img = new Image();
    img.onload = () => { set[size] = img; if (state.slug === slug) draw(); };
    img.onerror = () => { set[size] = 'failed'; if (state.slug === slug) draw(); };
    img.src = `maps/${slug}-${size}.webp`;
  }
  const loaded = SIZES.filter((s) => set[s] instanceof Image);
  const best = loaded.filter((s) => s <= want).at(-1) ?? loaded[0];
  $('quality').textContent = best ? (best / 1024) + 'K map' + (set[want] === 'loading' ? ' (sharper one loading…)' : '') : '';
  return best ? set[best] : null;
}

// ---------- drawing ----------
function draw() {
  if (!state.index || !state.w) return;
  const v = state.view, size = meta().size, span = size * v.scale;
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  ctx.fillStyle = '#06080b'; ctx.fillRect(0, 0, state.w, state.h);
  const img = mapImage();
  if (img) { ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, v.x, v.y, span, span); }
  else { ctx.fillStyle = '#131922'; ctx.fillRect(v.x, v.y, span, span); }
  if (state.grid) drawGrid();
  drawSpots();
  drawMeasure();
}

function drawGrid() {
  const v = state.view, size = meta().size, km = 100000, n = Math.round(size / km);
  ctx.lineWidth = 1; ctx.strokeStyle = '#ffffff2e'; ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const p = Math.round(v.x + i * km * v.scale) + .5, q = Math.round(v.y + i * km * v.scale) + .5;
    ctx.moveTo(p, v.y); ctx.lineTo(p, v.y + size * v.scale);
    ctx.moveTo(v.x, q); ctx.lineTo(v.x + size * v.scale, q);
  }
  ctx.stroke();
  // labels pinned to the visible edge, letters continue from columns into rows like the in-game map
  ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const cell = km * v.scale, letter = (i) => String.fromCharCode(65 + i);
  const label = (text, x, y) => { ctx.fillStyle = '#000a'; ctx.fillRect(x - 9, y - 8, 18, 16); ctx.fillStyle = '#fffc'; ctx.fillText(text, x, y); };
  for (let i = 0; i < n; i++) {
    const cx = v.x + (i + .5) * cell, cy = v.y + (i + .5) * cell;
    if (cx > 0 && cx < state.w) label(letter(i), cx, Math.max(v.y, 0) + 11);
    if (cy > 0 && cy < state.h) label(letter(n + i), Math.max(v.x, 0) + 12, cy);
  }
}

// half the icon's drawn size in CSS px; icons grow a little as you zoom in
function spotRadius() { return Math.max(8, Math.min(14, 8 + Math.log2(state.view.scale / fitScale()) * 1.5)); }

function drawSpots() {
  const r = spotRadius(), v = state.view, sorted = [...state.visible].sort((a, b) => spotCount(a) - spotCount(b));
  const focusSpots = sorted.filter((s) => s === state.hover || s === state.pinned);
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const s of [...sorted, ...focusSpots]) {
    const x = v.x + s.x * v.scale, y = v.y + s.y * v.scale;
    if (x < -r || y < -r || x > state.w + r || y > state.h + r) continue;
    const layer = LAYERS[s.cat], focus = focusSpots.includes(s), k = (focus ? r * 1.35 : r) / 12;
    ctx.save();
    ctx.translate(x - 12 * k, y - 12 * k); ctx.scale(k, k);
    ctx.globalAlpha = focus ? 1 : 0.7 + Math.min(1, spotRate(s) / 0.2) * 0.3;
    // dark halo first so the icon reads on any terrain
    ctx.strokeStyle = focus ? '#fff' : '#05070a'; ctx.lineWidth = focus ? 5.5 : 5; ctx.stroke(layer.path);
    if (layer.fill) { ctx.fillStyle = layer.color; ctx.fill(layer.path); }
    else { ctx.fillStyle = '#05070acc'; ctx.fill(layer.path); ctx.strokeStyle = layer.color; ctx.lineWidth = 2; ctx.stroke(layer.path); }
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

function drawMeasure() {
  if (!state.measuring || !state.measure.length) return;
  const a = state.measure[0], b = state.measure[1] || state.pointerWorld; if (!b) return;
  const p = toScreen(a.x, a.y), q = toScreen(b.x, b.y);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.setLineDash([6, 5]);
  ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); ctx.setLineDash([]);
  for (const pt of [p, q]) { ctx.beginPath(); ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); }
  const text = Math.round(Math.hypot(b.x - a.x, b.y - a.y) / 100).toLocaleString() + ' m';
  ctx.font = '600 13px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2 - 14, w = ctx.measureText(text).width + 12;
  ctx.fillStyle = '#000c'; ctx.fillRect(mx - w / 2, my - 10, w, 20); ctx.fillStyle = '#fff'; ctx.fillText(text, mx, my);
}

// ---------- tooltip ----------
function spotAt(sx, sy) {
  let best = null, bestD = spotRadius() + 3;
  for (const s of state.visible) {
    const p = toScreen(s.x, s.y), d = Math.hypot(p.x - sx, p.y - sy);
    if (d < bestD) { best = s; bestD = d; }
  }
  return best;
}
function gridRef(s) {
  const n = Math.round(meta().size / 100000), cx = Math.min(n - 1, Math.floor(s.x / 100000)), cy = Math.min(n - 1, Math.floor(s.y / 100000));
  return String.fromCharCode(65 + cx) + String.fromCharCode(65 + n + cy);
}
// Premium skins replace the vehicle's ID in telemetry, so the underlying model is not knowable.
function vehicleName(id) {
  if (state.names[id]) return state.names[id];
  if (/Mirado/.test(id)) return 'Mirado';
  if (/Blanc/.test(id)) return 'Coupe SUV';
  if (/PicoBus/.test(id)) return 'Pico Bus';
  return 'Skinned vehicle (model hidden)';
}
function showTip(s) {
  if (!s) { tip.hidden = true; return; }
  const count = spotCount(s), total = totalMatches(), all = Object.values(s.types).reduce((a, b) => a + b, 0);
  const byName = {};
  for (const [id, c] of Object.entries(s.types)) { const name = vehicleName(id); byName[name] = (byName[name] || 0) + c; }
  const types = Object.entries(byName).sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([name, c]) => `${name} <span class="dim">${Math.round(c / all * 100)}%</span>`).join('<br>');
  tip.innerHTML = `<b style="color:${LAYERS[s.cat].color}">${LAYERS[s.cat].label}</b>${types}<br>
    <span class="dim">Driven from here in ${count} of ${total.toLocaleString()} matches (${(count / total * 100).toFixed(1)}%)<br>
    Grid ${gridRef(s)} · ${Math.round(s.x / 100)} m east, ${Math.round(s.y / 100)} m south</span>`;
  tip.hidden = false;
  const p = toScreen(s.x, s.y), tw = tip.offsetWidth, th = tip.offsetHeight;
  tip.style.left = Math.max(6, Math.min(state.w - tw - 6, p.x + 14)) + 'px';
  tip.style.top = Math.max(6, Math.min(state.h - th - 6, p.y + 14)) + 'px';
}

// ---------- input ----------
const pointers = new Map();
let moved = false, downAt = null;
const local = (e) => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const p = local(e);
  zoomAt(Math.exp(-Math.max(-200, Math.min(200, e.deltaY)) * 0.0025), p.x, p.y);
  showTip(state.pinned);
}, { passive: false });

stage.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button')) return;
  stage.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e)); moved = false; downAt = local(e);
});
stage.addEventListener('pointermove', (e) => {
  const p = local(e), prev = pointers.get(e.pointerId);
  const w = toWorld(p.x, p.y), size = meta().size;
  state.pointerWorld = w;
  $('coords').textContent = w.x >= 0 && w.y >= 0 && w.x <= size && w.y <= size ? `${Math.round(w.x / 100)} m, ${Math.round(w.y / 100)} m` : '';
  if (!prev) {                                    // plain hover
    const s = spotAt(p.x, p.y);
    if (s !== state.hover) { state.hover = s; showTip(s || state.pinned); }
    draw(); return;
  }
  if (pointers.size === 2) {                      // pinch
    const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)[1];
    const d0 = Math.hypot(prev.x - other.x, prev.y - other.y), d1 = Math.hypot(p.x - other.x, p.y - other.y);
    pointers.set(e.pointerId, p); moved = true;
    if (d0 > 4) zoomAt(d1 / d0, (p.x + other.x) / 2, (p.y + other.y) / 2);
    return;
  }
  if (!moved && Math.hypot(p.x - downAt.x, p.y - downAt.y) < 5) return;
  moved = true; stage.classList.add('dragging'); tip.hidden = true;
  state.view.x += p.x - prev.x; state.view.y += p.y - prev.y;
  pointers.set(e.pointerId, p); clampView(); draw();
});
const up = (e) => {
  if (!pointers.has(e.pointerId)) return;
  const p = local(e); pointers.delete(e.pointerId); stage.classList.remove('dragging');
  if (moved) { showTip(state.pinned); return; }
  if (state.measuring) {
    const w = toWorld(p.x, p.y);
    state.measure = state.measure.length === 1 ? [state.measure[0], w] : [w];
  } else { state.pinned = spotAt(p.x, p.y); showTip(state.pinned); }
  draw();
};
stage.addEventListener('pointerup', up);
stage.addEventListener('pointercancel', up);
stage.addEventListener('pointerleave', () => { state.hover = null; state.pointerWorld = null; $('coords').textContent = ''; showTip(state.pinned); draw(); });
stage.addEventListener('keydown', (e) => {
  const step = 60, v = state.view;
  if (e.key === '+' || e.key === '=') zoomAt(1.4, state.w / 2, state.h / 2);
  else if (e.key === '-') zoomAt(1 / 1.4, state.w / 2, state.h / 2);
  else if (e.key === 'ArrowLeft') v.x += step; else if (e.key === 'ArrowRight') v.x -= step;
  else if (e.key === 'ArrowUp') v.y += step; else if (e.key === 'ArrowDown') v.y -= step;
  else if (e.key === 'Escape') { state.measure = []; state.pinned = null; showTip(null); }
  else return;
  e.preventDefault(); clampView(); draw();
});

init().catch((err) => { empty.hidden = false; empty.textContent = 'Could not load the map data: ' + err.message; });
