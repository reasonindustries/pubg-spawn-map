#!/usr/bin/env node
// Fetches the current-season ranked leaderboards (top 500 per region and mode) from the
// official PUBG Developer API and writes data/leaderboard-<platform>.json.
//   node scripts/leaderboard.mjs [--platform xbox] [--regions na]     (regions: na,eu,as,oc,sa)
// Each board is one rate-limited request, paced to stay under 10 per minute.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const platform = arg('platform', 'xbox');
const ALL_REGIONS = { na: 'North America', eu: 'Europe', as: 'Asia', oc: 'Oceania', sa: 'South America' };
const REGIONS = Object.fromEntries(arg('regions', 'na').split(',').map((r) => [r, ALL_REGIONS[r]]));
// Ranked is squad only: the API returns the same board for every mode, so one request per region is enough.
const MODES = ['squad'];

let apiKey = process.env.PUBG_API_KEY;
const envFile = path.join(root, '.env');
if (!apiKey && fs.existsSync(envFile)) apiKey = fs.readFileSync(envFile, 'utf8').match(/^PUBG_API_KEY=(.+)$/m)?.[1].trim();
if (!apiKey) { console.error('Missing PUBG_API_KEY (see README).'); process.exit(1); }
const headers = { Accept: 'application/vnd.api+json', Authorization: 'Bearer ' + apiKey };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(p) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch('https://api.pubg.com' + p, { headers });
    if (res.status === 429) { await sleep(30000); continue; }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(p + ' -> HTTP ' + res.status);
    return res.json();
  }
  throw new Error(p + ' -> rate limited');
}

const seasons = await api(`/shards/${platform}/seasons`);
const season = seasons.data.find((s) => s.attributes.isCurrentSeason).id;
const out = { platform, season, generatedAt: new Date().toISOString(), regions: REGIONS, boards: {} };
const round = (v, d = 0) => Math.round(v * 10 ** d) / 10 ** d;
for (const region of Object.keys(REGIONS)) for (const mode of MODES) {
  await sleep(6500);
  let board;
  try { board = await api(`/shards/${platform}-${region}/leaderboards/${season}/${mode}`); } catch (e) { console.error(e.message); continue; }
  const players = (board?.included || []).map((p) => {
    const s = p.attributes.stats;
    return { rank: p.attributes.rank, name: p.attributes.name, tier: s.tier, sub: s.subTier, rp: s.rankPoints, games: s.games, wins: s.wins,
      win: round(s.winRatio * 100, 1), dmg: round(s.averageDamage), kills: s.kills, avgKills: round(s.averageKill, 2), avgRank: round(s.averageRank, 1) };
  }).sort((a, b) => a.rank - b.rank);
  console.log(`${platform}-${region} ${mode}: ${players.length} players`);
  if (players.length) out.boards[`${region}|${mode}`] = players;
}
fs.writeFileSync(path.join(root, 'data', `leaderboard-${platform}.json`), JSON.stringify(out));
console.log('Wrote data/leaderboard-' + platform + '.json for season', season);
