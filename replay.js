// 2D match replay viewer. Data: data/replays/<id>.json (scripts/replay.mjs).
(async () => {
  const $ = (s) => document.querySelector(s);
  const canvas = $('#view'), ctx = canvas.getContext('2d');
  const params = new URLSearchParams(location.search);
  const GOLD = '#f2a900', RED = '#ff6b6b';

  let index;
  try { index = await (await fetch('data/replays/index.json', { cache: 'no-cache' })).json(); } catch { index = []; }
  if (!index.length) { $('#rpinfo').textContent = 'No replays have been built yet.'; return; }
  const fmtDay = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  for (const r of index) {
    const o = document.createElement('option');
    o.value = r.id; o.textContent = `${fmtDay(r.createdAt)} · ${r.mapName} ${r.matchType === 'airoyale' ? 'casual' : r.mode} · #${r.rank} · ${r.kills} kill${r.kills === 1 ? '' : 's'}${r.other ? ` · ${r.player}` : ''}`;
    $('#matchpick').append(o);
  }
  const matchId = index.some((r) => r.id === params.get('match')) ? params.get('match') : index[0].id;
  $('#matchpick').value = matchId;
  $('#matchpick').onchange = (e) => { location.search = '?match=' + e.target.value; };

  const R = await (await fetch(`data/replays/${matchId}.json`)).json();
  const P = R.players;
  const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

  // ---- per-player timelines ----------------------------------------------------------
  for (const p of P) { p.deaths = []; p.knocks = []; p.killTimes = []; }
  for (const k of R.kills) { if (k.v >= 0) P[k.v].deaths.push([k.t, Infinity]); if (k.k >= 0) P[k.k].killTimes.push(k.t); }
  for (const k of R.knocks) if (k.v >= 0) P[k.v].knocks.push([k.t, Infinity]);
  for (const r of R.revives) if (r.v >= 0) { const open = P[r.v].knocks.filter((n) => n[0] <= r.t && n[1] === Infinity).pop(); if (open) open[1] = r.t; }
  for (const p of P) {
    // a killed player can be brought back (recall / comeback): they are alive again from their first healthy sample
    for (const d of p.deaths) for (let i = 0; i < p.track.length; i += 5) if (p.track[i] > d[0] + 3 && p.track[i + 3] > 0) { d[1] = p.track[i]; break; }
    for (const n of p.knocks) for (const d of p.deaths) if (d[0] >= n[0] && d[0] < n[1]) n[1] = d[0];
  }
  const deadAt = (p, t) => p.deaths.find((d) => t >= d[0] && t < d[1]);
  const teamHue = (team) => (team * 137.5) % 360;
  const events = [
    ...R.kills.map((k) => ({ ...k, type: 'kill' })),
    ...R.knocks.map((k) => ({ ...k, type: 'knock' })),
  ].sort((a, b) => a.t - b.t);

  const state = {
    t: Math.min(Number(params.get('t')) || 0, R.duration), playing: false, speed: 10,
    team: P[R.focus]?.team, scale: 1, ox: 0, oy: 0, w: 0, h: 0, dpr: 1, img: null, imgSize: 0,
  };

  // position, health and status of one player at time t
  function at(p, t) {
    const tr = p.track, n = tr.length / 5;
    if (!n || t < tr[0]) return null;
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tr[mid * 5] <= t) lo = mid; else hi = mid - 1; }
    const a = lo * 5, life = deadAt(p, t), dead = !!life;
    let x = tr[a + 1], y = tr[a + 2];
    if (!dead && lo < n - 1) {
      const b = a + 5, f = (t - tr[a]) / Math.max(1, tr[b] - tr[a]);
      x += (tr[b + 1] - x) * f; y += (tr[b + 2] - y) * f;
    }
    const knocked = !dead && p.knocks.some((k) => t >= k[0] && t < k[1]);
    return { x, y, hp: dead ? 0 : tr[a + 3], veh: tr[a + 4] === 1, dead, knocked, life };
  }
  function zoneAt(t) {
    const z = R.zones;
    if (!z.length) return null;
    let i = 0;
    while (i < z.length - 1 && z[i + 1][0] <= t) i++;
    const a = z[i], b = z[Math.min(i + 1, z.length - 1)], f = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 0;
    const mix = (k) => a[k] + (b[k] - a[k]) * f;
    return { bx: mix(1), by: mix(2), br: mix(3), wx: a[4], wy: a[5], wr: a[6], rx: a[7], ry: a[8], rr: a[9], alive: a[10], teams: a[11] };
  }

  // ---- view ----------------------------------------------------------------------------
  function resize() {
    const r = canvas.getBoundingClientRect();
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const first = !state.w;
    state.w = r.width; state.h = r.height;
    canvas.width = Math.round(r.width * state.dpr); canvas.height = Math.round(r.height * state.dpr);
    if (first) fit();
    sizeTicks(); draw();
  }
  function fit() {
    state.scale = Math.min(state.w, state.h) / R.size * 0.98;
    state.ox = (state.w - R.size * state.scale) / 2; state.oy = (state.h - R.size * state.scale) / 2;
  }
  const sx = (x) => x * state.scale + state.ox, sy = (y) => y * state.scale + state.oy;
  function loadImage(size) {
    const img = new Image();
    img.onload = () => { if (size > state.imgSize) { state.img = img; state.imgSize = size; draw(); } };
    img.src = `maps/${R.map}-${size}.webp?v=4`;
  }
  loadImage(2048); loadImage(4096);
  let wantHi = false;

  function ring(x, y, r, color, width, dash) {
    ctx.beginPath(); ctx.arc(sx(x), sy(y), Math.max(0, r * state.scale), 0, Math.PI * 2);
    ctx.setLineDash(dash || []); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(); ctx.setLineDash([]);
  }
  function label(text, x, y, color) {
    ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(10,13,18,.9)'; ctx.strokeText(text, x, y);
    ctx.fillStyle = color; ctx.fillText(text, x, y);
  }

  let hits = []; // screen positions of drawn players, for clicks
  function draw() {
    const t = state.t, mine = (p) => p.team === state.team;
    if (state.follow) {
      const live = P.filter(mine).map((p) => at(p, t)).filter((s) => s && !s.dead);
      if (live.length) {
        const cx = live.reduce((a, s) => a + s.x, 0) / live.length, cy = live.reduce((a, s) => a + s.y, 0) / live.length;
        state.ox = state.w / 2 - cx * state.scale; state.oy = state.h / 2 - cy * state.scale;
      }
    }
    if (!wantHi && R.size * state.scale * state.dpr > 5200) { wantHi = true; loadImage(8192); }
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.fillStyle = '#0a0d12'; ctx.fillRect(0, 0, state.w, state.h);
    if (state.img) ctx.drawImage(state.img, state.ox, state.oy, R.size * state.scale, R.size * state.scale);
    ctx.fillStyle = 'rgba(8,10,14,.28)'; ctx.fillRect(state.ox, state.oy, R.size * state.scale, R.size * state.scale);

    const z = zoneAt(t);
    if (z) {
      if (z.rr > 0) { ctx.beginPath(); ctx.arc(sx(z.rx), sy(z.ry), z.rr * state.scale, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,60,60,.22)'; ctx.fill(); }
      if (z.br > 0 && z.br < R.size) {
        // shade everything outside the blue circle
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, state.w, state.h); ctx.arc(sx(z.bx), sy(z.by), z.br * state.scale, 0, Math.PI * 2, true);
        ctx.fillStyle = 'rgba(40,90,220,.20)'; ctx.fill('evenodd'); ctx.restore();
        ring(z.bx, z.by, z.br, '#4d8dff', 2);
      }
      if (z.wr > 0) ring(z.wx, z.wy, z.wr, '#ffffff', 1.5, [6, 5]);
    }
    if (R.plane && t < 150) {
      // flight path of the plane, until everyone is on the ground
      const [px, py, vx, vy] = R.plane, len = Math.hypot(vx, vy) || 1, far = R.size * 2 / len;
      ctx.save(); ctx.beginPath(); ctx.rect(state.ox, state.oy, R.size * state.scale, R.size * state.scale); ctx.clip();
      ctx.beginPath(); ctx.moveTo(sx(px - vx * far), sy(py - vy * far)); ctx.lineTo(sx(px + vx * far), sy(py + vy * far));
      ctx.setLineDash([10, 8]); ctx.strokeStyle = 'rgba(255,255,255,.4)'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore(); ctx.setLineDash([]);
    }
    for (const c of R.packages) if (c.t <= t) {
      const x = sx(c.x), y = sy(c.y);
      ctx.fillStyle = '#e04848'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2;
      ctx.fillRect(x - 5, y - 5, 10, 10); ctx.strokeRect(x - 5, y - 5, 10, 10);
    }
    if ($('#optDeaths').checked) for (const k of R.kills) if (k.t <= t) {
      const x = sx(k.x), y = sy(k.y), ours = k.v >= 0 && mine(P[k.v]);
      ctx.strokeStyle = ours ? RED : 'rgba(230,233,238,.45)'; ctx.lineWidth = ours ? 2 : 1.2;
      ctx.beginPath(); ctx.moveTo(x - 3.5, y - 3.5); ctx.lineTo(x + 3.5, y + 3.5); ctx.moveTo(x + 3.5, y - 3.5); ctx.lineTo(x - 3.5, y + 3.5); ctx.stroke();
    }
    if ($('#optTrails').checked) for (const p of P) if (mine(p)) {
      const tr = p.track; ctx.beginPath(); let started = false;
      for (let i = 0; i < tr.length; i += 5) {
        if (tr[i] > t) break;
        if (tr[i] < t - 180) continue;
        if (deadAt(p, tr[i])) { started = false; continue; }
        const x = sx(tr[i + 1]), y = sy(tr[i + 2]);
        if (started) ctx.lineTo(x, y); else { ctx.moveTo(x, y); started = true; }
      }
      ctx.strokeStyle = 'rgba(242,169,0,.55)'; ctx.lineWidth = 1.6; ctx.stroke();
    }
    // shots that landed in the last 0.7 s
    const s = R.shots, t10 = t * 10;
    for (let i = 0; i < s.length; i += 3) {
      if (s[i] > t10) break;
      if (s[i] < t10 - 7 * Math.max(1, state.speed / 4)) continue;
      const a = at(P[s[i + 1]], t), v = at(P[s[i + 2]], t);
      if (!a || !v) continue;
      const ours = mine(P[s[i + 1]]), onUs = mine(P[s[i + 2]]);
      ctx.strokeStyle = ours ? GOLD : onUs ? RED : 'rgba(255,255,255,.75)'; ctx.lineWidth = ours || onUs ? 2 : 1.2;
      ctx.beginPath(); ctx.moveTo(sx(a.x), sy(a.y)); ctx.lineTo(sx(v.x), sy(v.y)); ctx.stroke();
    }

    hits = [];
    const placed = [];
    const allNames = $('#optNames').checked, order = P.map((p, i) => i).sort((a, b) => mine(P[a]) - mine(P[b]));
    for (const i of order) {
      const p = P[i], st = at(p, t);
      if (!st || st.dead) continue;
      const x = sx(st.x), y = sy(st.y), ours = mine(p), r = ours ? 6 : 4.5;
      if (x < -20 || y < -20 || x > state.w + 20 || y > state.h + 20) continue;
      const color = ours ? GOLD : `hsl(${teamHue(p.team)} 70% 68%)`;
      ctx.beginPath();
      if (st.veh) ctx.rect(x - r, y - r, r * 2, r * 2); else ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = st.knocked ? 'rgba(10,13,18,.85)' : color; ctx.fill();
      ctx.lineWidth = st.knocked ? 2.2 : 1.4; ctx.strokeStyle = st.knocked ? RED : p.bot ? '#8b94a3' : 'rgba(10,13,18,.9)';
      if (p.bot && !st.knocked) ctx.setLineDash([2, 2]);
      ctx.stroke(); ctx.setLineDash([]);
      if (ours || allNames) {
        // squadmates standing together: stack their names instead of overprinting them
        let ly = y - r - 5;
        while (placed.some((q) => Math.abs(q.x - x) < 70 && Math.abs(q.y - ly) < 12)) ly -= 13;
        placed.push({ x, y: ly });
        label(p.name, x, ly, ours ? '#ffe2a0' : '#d7dce4');
      }
      hits.push({ x, y, i });
    }
    updatePanels(z);
  }

  // ---- side panels ---------------------------------------------------------------------
  const squadEl = $('#squad'), feedEl = $('#feed'), teamsEl = $('#teams');
  // every team in the match, best placement first; built once, then only statuses change
  const teamIds = [...new Set(P.map((p) => p.team))];
  const teamRank = (id) => Math.min(...P.filter((p) => p.team === id).map((p) => p.rank || 999));
  teamIds.sort((a, b) => teamRank(a) - teamRank(b) || a - b);
  const teamRows = teamIds.map((id) => {
    const members = P.filter((p) => p.team === id), rank = teamRank(id);
    const row = document.createElement('div'); row.className = 'team';
    const head = document.createElement('div'); head.className = 'head';
    const sw = document.createElement('i'); sw.style.background = `hsl(${teamHue(id)} 70% 68%)`;
    const title = document.createElement('b');
    const tags = [...new Set(members.map((p) => p.clan).filter(Boolean))];
    title.textContent = `${rank < 999 ? '#' + rank : ''} ${tags.length === 1 && members.filter((p) => p.clan).length > 1 ? '[' + tags[0] + ']' : 'Team ' + id}`.trim();
    const info = document.createElement('span');
    head.append(sw, title, info); row.append(head);
    const mems = members.map((p) => {
      const d = document.createElement('div'); d.className = 'mem';
      if (p.clan) { const c = document.createElement('em'); c.textContent = `[${p.clan}]`; d.append(c, ' '); }
      d.append(p.name);
      if (p.bot) { const b = document.createElement('small'); b.textContent = 'bot'; d.append(' ', b); }
      const k = document.createElement('span'); d.append(k);
      row.append(d);
      return { p, el: d, k, cls: '', kills: -1 };
    });
    row.onclick = () => { state.team = id; sizeTicks(); draw(); };
    teamsEl.append(row);
    return { id, row, sw, info, mems, cls: '', text: '' };
  });
  $('#teamstitle').textContent = `Teams (${teamIds.length})`;
  function updateTeams(t) {
    for (const T of teamRows) {
      let alive = 0, kills = 0, coming = 0;
      for (const mrow of T.mems) {
        const st = at(mrow.p, t), k = mrow.p.killTimes.filter((x) => x <= t).length;
        kills += k;
        if (st && !st.dead) alive++;
        if ((!st && mrow.p.track.length) || (st && st.dead && st.life[1] < Infinity)) coming++;
        const cls = 'mem' + (!st ? '' : st.dead ? (st.life[1] < Infinity ? ' away' : ' dead') : st.knocked ? ' knocked' : '');
        if (cls !== mrow.cls) { mrow.cls = cls; mrow.el.className = cls; }
        if (k !== mrow.kills) { mrow.kills = k; mrow.k.textContent = k || ''; }
      }
      const out = alive === 0 && coming === 0;
      const cls = 'team' + (T.id === state.team ? ' sel' : '') + (out ? ' out' : '');
      if (cls !== T.cls) { T.cls = cls; T.row.className = cls; T.sw.style.background = T.id === state.team ? GOLD : `hsl(${teamHue(T.id)} 70% 68%)`; }
      const text = `${out ? 'out' : alive + ' alive'} · ${kills} kill${kills === 1 ? '' : 's'}`;
      if (text !== T.text) { T.text = text; T.info.textContent = text; }
    }
  }
  let feedCount = -1, feedTeam;
  function updatePanels(z) {
    const t = state.t, team = P.filter((p) => p.team === state.team);
    $('#squadtitle').textContent = team.some((p, i) => P.indexOf(p) === R.focus) ? (R.other ? `${P[R.focus].name}'s squad` : 'Your squad') : `Team ${state.team}`;
    squadEl.innerHTML = '';
    for (const p of team) {
      const st = at(p, t), kills = p.killTimes.filter((k) => k <= t).length;
      const d = document.createElement('div');
      d.className = 'sq' + (st?.dead ? ' dead' : st?.knocked ? ' knocked' : '');
      const status = !st ? 'not in yet' : st.dead ? (st.life[1] < Infinity ? `back at ${fmt(st.life[1])}` : `died ${fmt(st.life[0])}`) : st.knocked ? 'knocked' : `${kills} kill${kills === 1 ? '' : 's'}`;
      d.innerHTML = '<div class="top"><span></span><span></span></div><div class="bar"><i></i></div>';
      d.querySelector('.top span').textContent = (p.clan ? `[${p.clan}] ` : '') + p.name; d.querySelector('.top span:last-child').textContent = st?.dead ? `${kills} kills · ${status}` : status;
      d.querySelector('i').style.width = (st ? st.hp : 0) + '%';
      squadEl.append(d);
    }
    updateTeams(t);
    const shown = events.filter((e) => e.t <= t);
    if (shown.length !== feedCount || feedTeam !== state.team) {
      feedCount = shown.length; feedTeam = state.team;
      feedEl.innerHTML = '';
      for (const e of shown.slice(-80).reverse()) {
        const d = document.createElement('div'), k = e.k >= 0 ? P[e.k] : null, v = P[e.v];
        if (k && k.team === state.team) d.classList.add('ours');
        if (v && v.team === state.team) d.classList.add('lost');
        const time = document.createElement('time'); time.textContent = fmt(e.t);
        const kb = document.createElement('b'); kb.className = 'k'; kb.textContent = k ? k.name : e.w || 'Unknown';
        const vb = document.createElement('b'); vb.className = 'v'; vb.textContent = v ? v.name : '?';
        const detail = k ? ` · ${e.w}${e.d ? ', ' + e.d + ' m' : ''}${e.hs ? ', headshot' : ''}` : '';
        d.append(time, kb, e.type === 'kill' ? ' killed ' : ' knocked ', vb, detail);
        d.onclick = () => { seek(Math.max(0, e.t - 6)); };
        feedEl.append(d);
      }
    }
    $('#clock').textContent = `${fmt(t)} / ${fmt(R.duration)}`;
    $('#alive').textContent = z ? `${z.alive} alive · ${z.teams} teams` : '';
    $('#seek').value = t;
  }
  $('#rpinfo').textContent = `${R.mapName} · ${R.mode} · ${fmtDay(R.createdAt)} · ${P.filter((p) => !p.bot).length} players, ${P.filter((p) => p.bot).length} bots`;

  // ---- timeline ------------------------------------------------------------------------
  const ticks = $('#ticks'), tctx = ticks.getContext('2d');
  function sizeTicks() {
    const r = ticks.getBoundingClientRect();
    ticks.width = r.width * state.dpr; ticks.height = r.height * state.dpr;
    tctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    tctx.clearRect(0, 0, r.width, r.height);
    const pad = 8, w = r.width - pad * 2;
    for (const k of R.kills) {
      const ours = k.k >= 0 && P[k.k].team === state.team, lost = k.v >= 0 && P[k.v].team === state.team;
      tctx.fillStyle = ours ? GOLD : lost ? RED : 'rgba(139,148,163,.5)';
      const h = ours || lost ? 9 : 5;
      tctx.fillRect(pad + (k.t / R.duration) * w - 1, r.height - h, 2, h);
    }
  }
  $('#seek').max = R.duration;

  // ---- controls ------------------------------------------------------------------------
  function seek(t) { state.t = Math.min(R.duration, Math.max(0, t)); draw(); }
  let last = 0;
  function frame(now) {
    if (state.playing) {
      state.t += ((now - last) / 1000) * state.speed;
      if (state.t >= R.duration) { state.t = R.duration; setPlaying(false); }
      draw(); requestAnimationFrame(frame);
    }
    last = now;
  }
  function setPlaying(on) {
    if (on && state.t >= R.duration) state.t = 0;
    state.playing = on; $('#play').textContent = on ? 'Pause' : 'Play';
    if (on) { last = performance.now(); requestAnimationFrame(frame); }
    else history.replaceState(null, '', `?match=${matchId}&t=${Math.round(state.t)}`);
  }
  $('#play').onclick = () => setPlaying(!state.playing);
  $('#speed').onchange = (e) => { state.speed = Number(e.target.value); };
  $('#seek').oninput = (e) => seek(Number(e.target.value));
  for (const id of ['optNames', 'optTrails', 'optDeaths']) $('#' + id).onchange = draw;
  $('#optFollow').onchange = (e) => { state.follow = e.target.checked; if (state.follow && state.scale < 0.25) zoomAt(state.w / 2, state.h / 2, 0.25 / state.scale); draw(); };
  addEventListener('keydown', (e) => {
    if (e.target.tagName === 'SELECT' || e.target.type === 'checkbox') return;
    if (e.code === 'Space') { e.preventDefault(); setPlaying(!state.playing); }
    if (e.code === 'ArrowRight') seek(state.t + 10);
    if (e.code === 'ArrowLeft') seek(state.t - 10);
  });

  function zoomAt(px, py, factor) {
    const next = Math.min(3, Math.max(Math.min(state.w, state.h) / R.size * 0.5, state.scale * factor)), f = next / state.scale;
    state.ox = px - (px - state.ox) * f; state.oy = py - (py - state.oy) * f; state.scale = next;
  }
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); const r = canvas.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015)); draw(); }, { passive: false });
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, moved: false }; canvas.setPointerCapture(e.pointerId); canvas.classList.add('drag'); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.moved && !state.follow) { state.ox += dx; state.oy += dy; drag.x = e.clientX; drag.y = e.clientY; draw(); }
  });
  canvas.addEventListener('pointerup', (e) => {
    canvas.classList.remove('drag');
    if (drag && !drag.moved) {
      const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      const hit = hits.map((h) => ({ h, d: Math.hypot(h.x - x, h.y - y) })).filter((o) => o.d < 12).sort((a, b) => a.d - b.d)[0];
      if (hit) { state.team = P[hit.h.i].team; sizeTicks(); draw(); }
    }
    drag = null;
  });
  addEventListener('resize', resize);
  resize();
})();
