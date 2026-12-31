#!/usr/bin/env node
// Builds a casual (normal, unranked squad) leaderboard for one platform and server region.
// The PUBG API only publishes ranked leaderboards, so this one is assembled from season stats:
//   1. pool: every player of that platform seen in the sampled normal squad matches on that
//      region's servers (match ids come from data/cache-console, see collect.mjs)
//   2. stats: each pooled player's current-season squad stats, 10 players per rate-limited
//      request (about 90 players a minute), most-seen players first
// Progress is kept in data/cache-leaderboard/, so the script can be stopped and re-run.
//   node scripts/leaderboard.mjs [--platform xbox] [--region na] [--min-seen 1] [--first "Gamertag"] [--fresh]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const platform = arg('platform', 'xbox'), region = arg('region', 'na'), minSeen = Number(arg('min-seen', 1));
const REGION_NAMES = { na: 'North America', eu: 'Europe', sa: 'South America', apac: 'Asia Pacific' };
const MIN_GAMES = 20; // players below this are left out of the published file
const work = path.join(root, 'data', 'cache-leaderboard');
fs.mkdirSync(work, { recursive: true });
const poolFile = path.join(work, `pool-${platform}-${region}.json`), statsFile = path.join(work, `stats-${platform}-${region}.json`);
if (process.argv.includes('--fresh')) for (const f of [poolFile, statsFile]) fs.rmSync(f, { force: true });

let apiKey = process.env.PUBG_API_KEY;
const envFile = path.join(root, '.env');
if (!apiKey && fs.existsSync(envFile)) apiKey = fs.readFileSync(envFile, 'utf8').match(/^PUBG_API_KEY=(.+)$/m)?.[1].trim();
if (!apiKey) { console.error('Missing PUBG_API_KEY (see README).'); process.exit(1); }
const headers = { Accept: 'application/vnd.api+json', Authorization: 'Bearer ' + apiKey };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. pool -------------------------------------------------------------------------
let pool;
if (fs.existsSync(poolFile)) pool = JSON.parse(fs.readFileSync(poolFile, 'utf8'));
else {
  const cacheDir = path.join(root, 'data', 'cache-console');
  const ids = fs.readdirSync(cacheDir).map((f) => JSON.parse(fs.readFileSync(path.join(cacheDir, f), 'utf8')))
    .filter((m) => m.matchType === 'official' && m.gameMode === 'squad').map((m) => m.id);
  console.log(`Reading players from ${ids.length} sampled normal squad matches`);
  pool = {};
  async function worker() {
    while (ids.length) {
      const id = ids.pop();
      try {
        const match = await (await fetch(`https://api.pubg.com/shards/console/matches/${id}`, { headers: { Accept: headers.Accept } })).json();
        // the server region is only in the telemetry's first event, so read just the start of it
        const res = await fetch(match.included.find((i) => i.type === 'asset').attributes.URL);
        const reader = res.body.getReader(), dec = new TextDecoder(); let head = '';
        while (head.length < 4000 && !/"MatchId":"[^"]+"/.test(head)) { const { value, done } = await reader.read(); if (done) break; head += dec.decode(value, { stream: true }); }
        reader.cancel().catch(() => {});
        if (head.match(/"MatchId":"([^"]+)"/)?.[1].split('.')[6] !== region) continue;
        for (const p of match.included) {
          if (p.type !== 'participant' || p.attributes.shardId !== platform) continue;
          const s = p.attributes.stats;
          if (s.playerId.startsWith('ai.')) continue;
          (pool[s.playerId] ||= { name: s.name, seen: 0 }).seen++;
          pool[s.playerId].name = s.name;
        }
      } catch (e) { console.error(id, e.message); }
    }
  }
  await Promise.all(Array.from({ length: 24 }, worker));
  fs.writeFileSync(poolFile, JSON.stringify(pool));
}
const order = Object.entries(pool).filter(([, p]) => p.seen >= minSeen).sort((a, b) => b[1].seen - a[1].seen).map(([id]) => id);
console.log(`Pool: ${Object.keys(pool).length} ${platform} players on ${region} servers, ${order.length} seen at least ${minSeen}x`);

// ---- 2. season stats -----------------------------------------------------------------
const seasonsRes = await fetch(`https://api.pubg.com/shards/${platform}/seasons`, { headers, signal: AbortSignal.timeout(30000) });
const season = (await seasonsRes.json()).data.find((s) => s.attributes.isCurrentSeason).id;
let stats = fs.existsSync(statsFile) ? JSON.parse(fs.readFileSync(statsFile, 'utf8')) : { season, players: {} };
if (stats.season !== season) stats = { season, players: {} };
const round = (v, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

function publish() {
  const players = [];
  for (const [id, s] of Object.entries(stats.players)) {
    if (!s || s.g < MIN_GAMES || !pool[id]) continue;
    players.push({ name: pool[id].name, games: s.g, wins: s.w, win: round(s.w / s.g * 100, 1), top10: round(s.t / s.g * 100, 1), kills: s.k,
      kd: round(s.k / Math.max(1, s.l), 2), avgKills: round(s.k / s.g, 2), dmg: round(s.d / s.g), hs: s.k ? round(s.h / s.k * 100) : 0, longest: round(s.lk), best: s.mk });
  }
  const done = order.filter((id) => id in stats.players).length;
  fs.writeFileSync(path.join(root, 'data', `leaderboard-${platform}.json`), JSON.stringify({
    kind: 'casual', platform, region, regionName: REGION_NAMES[region] || region, mode: 'squad', season, generatedAt: new Date().toISOString(),
    minGames: MIN_GAMES, checked: done, pool: order.length, players }));
  return players.length;
}

// --first "Name One,Name Two" looks those gamertags up before the rest of the queue
const first = (arg('first', '') || '').toLowerCase().split(',').filter(Boolean);
const todo = order.filter((id) => !(id in stats.players)).sort((a, b) => first.includes(pool[b].name.toLowerCase()) - first.includes(pool[a].name.toLowerCase()));
console.log(`Season ${season}: ${todo.length} players still to look up (about ${Math.ceil(todo.length / 10 * 6.6 / 60)} min)`);
let fails = 0;
for (let i = 0, n = 0; i < todo.length; i += 10, n++) {
  const batch = todo.slice(i, i + 10), t0 = Date.now();
  try {
    const res = await fetch(`https://api.pubg.com/shards/${platform}/seasons/${season}/gameMode/squad/players?filter[playerIds]=${batch.join(',')}`, { headers, signal: AbortSignal.timeout(30000) });
    if (res.status === 429) { console.error('rate limited, waiting'); await sleep(30000); i -= 10; n--; continue; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    for (const id of batch) stats.players[id] = null; // looked up, nothing returned
    for (const p of (await res.json()).data) {
      const s = p.attributes.gameModeStats.squad;
      stats.players[p.relationships.player.data.id] = { g: s.roundsPlayed, w: s.wins, t: s.top10s, k: s.kills, l: s.losses, d: s.damageDealt, h: s.headshotKills, lk: s.longestKill, mk: s.roundMostKills };
    }
  } catch (e) { console.error('batch', n, e.message); await sleep(5000); i -= 10; n--; if ((fails = (fails || 0) + 1) > 200) break; continue; }
  if (n % 20 === 19 || i + 10 >= todo.length) {
    fs.writeFileSync(statsFile, JSON.stringify(stats));
    console.log(`${Math.min(i + 10, todo.length)}/${todo.length} looked up, ${publish()} players on the board`);
  }
  await sleep(Math.max(0, 6600 - (Date.now() - t0)));
}
console.log(`Finished: ${publish()} players on the board. Wrote data/leaderboard-${platform}.json`);
