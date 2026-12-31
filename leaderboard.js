// Xbox casual leaderboard viewer. Data: data/leaderboard-xbox.json (scripts/leaderboard.mjs).
(async () => {
  const $ = (s) => document.querySelector(s);
  let data;
  try { data = await (await fetch('data/leaderboard-xbox.json', { cache: 'no-cache' })).json(); }
  catch { $('#lbempty').hidden = false; $('#lbempty').textContent = 'The leaderboard could not be loaded.'; return; }

  const params = new URLSearchParams(location.search);
  const state = { sort: 'wins', dir: -1, q: '', min: 50, show: 500 };
  if ([...$('#mingames').options].some((o) => o.value === params.get('min'))) state.min = Number(params.get('min'));
  if (document.querySelector(`#board th[data-k="${params.get('sort')}"]`)) state.sort = params.get('sort');
  $('#mingames').value = state.min;

  function render() {
    history.replaceState(null, '', `?sort=${state.sort}&min=${state.min}`);
    const k = state.sort;
    // rank everyone who qualifies first, then filter by name, so a search keeps the real position
    const ranked = data.players.filter((p) => p.games >= state.min)
      .sort((a, b) => (k === 'name' ? a.name.localeCompare(b.name) : a[k] - b[k]) * state.dir || b.games - a.games);
    ranked.forEach((p, i) => { p.pos = i + 1; });
    const q = state.q.trim().toLowerCase();
    const rows = q ? ranked.filter((p) => p.name.toLowerCase().includes(q)) : ranked;
    const body = $('#board tbody');
    body.innerHTML = '';
    for (const p of rows.slice(0, state.show)) {
      const tr = document.createElement('tr');
      const cell = (v, key) => { const td = document.createElement('td'); td.textContent = v; td.className = (key === 'name' ? 'name' : 'num') + (key === k ? ' sortcol' : '') + (key === 'pos' ? ' rank' : ''); tr.append(td); };
      cell(p.pos, 'pos'); cell(p.name, 'name');
      cell(p.wins.toLocaleString(), 'wins'); cell(p.games.toLocaleString(), 'games'); cell(p.win.toFixed(1), 'win'); cell(p.top10.toFixed(1), 'top10');
      cell(p.kills.toLocaleString(), 'kills'); cell(p.kd.toFixed(2), 'kd'); cell(p.avgKills.toFixed(2), 'avgKills'); cell(p.dmg, 'dmg');
      cell(p.hs, 'hs'); cell(p.best, 'best'); cell(p.longest + ' m', 'longest');
      body.append(tr);
    }
    document.querySelectorAll('#board th').forEach((th) => th.classList.toggle('sorted', th.dataset.k === k));
    $('#lbempty').hidden = rows.length > 0;
    $('#lbempty').textContent = q ? `No player matching "${state.q}" with ${state.min}+ games.` : 'No players on this board yet.';
    const day = new Date(data.generatedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    $('#lbinfo').textContent = `${ranked.length.toLocaleString()} players with ${state.min}+ games this season` + (rows.length > state.show ? `, top ${state.show} shown` : '') + `. Updated ${day}.`;
    $('#lbnote').textContent = `Unranked squad matches, current season, ${data.regionName} servers. These season stats combine normal matches with Casual Mode (mostly bots), which the PUBG API does not separate, so heavy Casual Mode players rank higher than they would on normal matches alone. PUBG publishes no unranked leaderboard, so this one covers the `
      + `${data.checked.toLocaleString()} Xbox players found in a sample of recent matches` + (data.checked < data.pool ? ` (${data.pool.toLocaleString()} once the collection finishes)` : '')
      + `. A player who is missing has not been picked up by the sample yet. Positions follow the column you sort by.`;
  }
  document.querySelectorAll('#board th[data-k]').forEach((th) => th.onclick = () => {
    const key = th.dataset.k;
    if (state.sort === key) state.dir *= -1;
    else { state.sort = key; state.dir = key === 'name' ? 1 : -1; }
    render();
  });
  $('#search').oninput = (e) => { state.q = e.target.value; render(); };
  $('#mingames').onchange = (e) => { state.min = Number(e.target.value); render(); };
  render();
})();
