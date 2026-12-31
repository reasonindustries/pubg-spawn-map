#!/usr/bin/env node
// Pulls a sample of recent public matches from the official PUBG Developer API,
// downloads each match's telemetry, and caches the "first ride" points.
//
//   PUBG_API_KEY=... node scripts/collect.mjs [--limit 300] [--days 0..13] [--shard steam] [--cache data/cache] [--concurrency 6]
//
// The key can also live in a .env file in the project root (PUBG_API_KEY=...).
// Re-running adds new matches to data/cache; nothing is downloaded twice.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAPS, modeGroup, extractFirstRides } from './lib.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const cacheDir = path.resolve(root, arg('cache', 'data/cache'));
fs.mkdirSync(cacheDir, { recursive: true });
const limit = Number(arg('limit', 300)), shard = arg('shard', 'steam'), concurrency = Number(arg('concurrency', 6));

let apiKey = process.env.PUBG_API_KEY;
const envFile = path.join(root, '.env');
if (!apiKey && fs.existsSync(envFile)) apiKey = fs.readFileSync(envFile, 'utf8').match(/^PUBG_API_KEY=(.+)$/m)?.[1].trim();
if (!apiKey) { console.error('Missing PUBG_API_KEY. Get a free key at https://developer.pubg.com and put PUBG_API_KEY=... in .env'); process.exit(1); }

const headers = { Accept: 'application/vnd.api+json', Authorization: 'Bearer ' + apiKey };
const api = async (p) => {
  const res = await fetch('https://api.pubg.com' + p, { headers });
  if (!res.ok) throw new Error(p + ' -> HTTP ' + res.status);
  return res.json();
};

// The API keeps about two weeks of history and serves one sample list per day.
// --days N walks back N days (one rate-limited request each, paced to stay under 10/min).
const days = Math.min(13, Number(arg('days', 0)));
const found = new Set();
for (let d = 0; d <= days; d++) {
  const start = new Date(Date.now() - d * 864e5).toISOString().slice(0, 10) + 'T00:00:00Z';
  try {
    const samples = await api(`/shards/${shard}/samples` + (d ? `?filter[createdAt-start]=${start}` : ''));
    for (const m of samples.data.relationships.matches.data) found.add(m.id);
  } catch (e) { console.error('samples for', start, e.message); }
  if (d < days) await new Promise((r) => setTimeout(r, 7000));
}
// Cache files written by an older extractor (lower ver) are fetched again.
const CACHE_VER = 3;
// ver 2 only missed keycard rooms, which exist on these maps; other maps' ver 2 files are still good
const KEYCARD_MAPS = new Set(['Kiki_Main', 'DihorOtok_Main']);
const isDone = (id) => {
  const f = path.join(cacheDir, id + '.json');
  if (!fs.existsSync(f)) return false;
  try { const c = JSON.parse(fs.readFileSync(f, 'utf8')); return c.skipped || c.ver === CACHE_VER || (c.ver === 2 && !KEYCARD_MAPS.has(c.map)); } catch { return false; }
};
const ids = [...found].filter((id) => !isDone(id));
const todo = ids.slice(0, limit);
console.log(`${ids.length} new sample matches available, processing ${todo.length}`);

let done = 0, kept = 0, failed = 0;
async function processMatch(id) {
  const out = path.join(cacheDir, id + '.json');
  const match = await api(`/shards/${shard}/matches/${id}`);
  const a = match.data.attributes;
  const rec = { id, map: a.mapName, gameMode: a.gameMode, matchType: a.matchType, createdAt: a.createdAt, rides: [] };
  if (MAPS[a.mapName] && modeGroup(a.matchType, a.gameMode)) {
    const url = match.included.find((i) => i.type === 'asset')?.attributes.URL;
    if (!url) throw new Error('no telemetry asset');
    const res = await fetch(url, { headers: { Accept: 'application/vnd.api+json', 'Accept-Encoding': 'gzip' } });
    if (!res.ok) throw new Error('telemetry HTTP ' + res.status);
    const { rides, keys } = extractFirstRides(await res.json());
    rec.rides = rides; rec.keys = keys; rec.ver = CACHE_VER; kept++;
  } else rec.skipped = true; // remembered so it is not fetched again
  fs.writeFileSync(out, JSON.stringify(rec));
}
async function worker() {
  while (todo.length) {
    const id = todo.pop();
    try { await processMatch(id); } catch (e) { failed++; console.error(id, e.message); }
    if (++done % 25 === 0) console.log(`${done} processed, ${kept} usable, ${failed} failed`);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
console.log(`Finished: ${done} processed, ${kept} usable, ${failed} failed. Now run: node scripts/build.mjs`);
