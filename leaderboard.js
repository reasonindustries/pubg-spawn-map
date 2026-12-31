// Xbox ranked leaderboard viewer. Data: data/leaderboard-xbox.json (scripts/leaderboard.mjs).
(async () => {
  const $ = (s) => document.querySelector(s);
  const MODE_NAMES = { squad: 'Squad', 'squad-fpp': 'Squad FPP', duo: 'Duo', 'duo-fpp': 'Duo FPP', solo: 'Solo', 'solo-fpp': 'Solo FPP' };
  const TIER_COLORS = { Survivor: '#ff6b6b', Master: '#ff8fd0', Diamond: '#7cc7ff', Crystal: '#b7a6ff', Platinum: '#6fe0d0', Gold: '#f2d974', Silver: '#c5ccd6', Bronze: '#c98f5f' };
  let data;
  try { data = await (await fetch('data/leaderboard-xbox.json', { cache: 'no-cache' })).json(); }
  catch { $('#lbempty').hidden = false; $('#lbempty').textContent = 'The leaderboard could not be loaded.'; return; }

  const params = new URLSearchParams(location.search);
  const regions = Object.keys(data.regions).filter((r) => Object.keys(data.boards).some((k) => k.startsWith(r + '|')));
  const state = { region: regions.includes(params.get('region')) ? params.get('region') : regions[0], mode: params.get('mode'), sort: 'rank', dir: 1, q: '' };
  const modesFor = (r) => Object.keys(MODE_NAMES).filter((m) => data.boards[r + '|' + m]);

  function render() {
    const modes = modesFor(state.region);
    if (!modes.includes(state.mode)) state.mode = modes[0];
    $('#regions').innerHTML = '';
    $('#regions').hidden = regions.length < 2;
    for (const r of regions) {
      const b = document.createElement('button');
      b.textContent = data.regions[r]; b.className = r === state.region ? 'on' : '';
      b.onclick = () => { state.region = r; render(); };
      $('#regions').append(b);
    }
    $('#lbmodes').innerHTML = '';
    for (const m of modes) {
      const b = document.createElement('button');
      b.textContent = MODE_NAMES[m]; b.className = m === state.mode ? 'on' : '';
      b.onclick = () => { state.mode = m; render(); };
      $('#lbmodes').append(b);
    }
    $('#lbmodes').hidden = modes.length < 2;
    history.replaceState(null, '', `?region=${state.region}&mode=${state.mode}`);

    const all = data.boards[state.region + '|' + state.mode] || [];
    const q = state.q.trim().toLowerCase();
    const rows = all.filter((p) => !q || p.name.toLowerCase().includes(q))
      .sort((a, b) => (typeof a[state.sort] === 'string' ? a[state.sort].localeCompare(b[state.sort]) : a[state.sort] - b[state.sort]) * state.dir);
    const body = $('#board tbody');
    body.innerHTML = '';
    for (const p of rows) {
      const tr = document.createElement('tr');
      const cell = (v, cls) => { const td = document.createElement('td'); td.textContent = v; if (cls) td.className = cls; tr.append(td); return td; };
      cell(p.rank, 'num rank');
      cell(p.name, 'name');
      const t = cell(p.tier + ((p.tier === 'Master' || p.tier === 'Survivor') ? '' : ' ' + p.sub)); t.style.color = TIER_COLORS[p.tier] || '';
      cell(p.rp.toLocaleString(), 'num');
      cell(p.games, 'num'); cell(p.wins, 'num'); cell(p.win.toFixed(1), 'num');
      cell(p.avgKills.toFixed(2), 'num'); cell(p.dmg, 'num'); cell(p.avgRank.toFixed(1), 'num');
      body.append(tr);
    }
    document.querySelectorAll('#board th').forEach((th) => th.classList.toggle('sorted', th.dataset.k === state.sort));
    $('#lbempty').hidden = rows.length > 0;
    $('#lbempty').textContent = q ? `No player matching "${state.q}" in this top ${all.length}.` : 'No ranked players on this board yet.';
    const day = new Date(data.generatedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    $('#lbinfo').textContent = `Top ${all.length} ranked squad players, ${data.regions[state.region]}. Updated ${day}.`;
  }
  document.querySelectorAll('#board th').forEach((th) => th.onclick = () => {
    const k = th.dataset.k;
    if (state.sort === k) state.dir *= -1;
    else { state.sort = k; state.dir = (k === 'rank' || k === 'name' || k === 'avgRank') ? 1 : -1; }
    render();
  });
  $('#search').oninput = (e) => { state.q = e.target.value; render(); };
  render();
})();
