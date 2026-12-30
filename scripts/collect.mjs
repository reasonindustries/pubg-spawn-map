#!/usr/bin/env node
// Pulls a sample of recent public matches from the official PUBG Developer API,
// downloads each match's telemetry, and caches the "first ride" points.
//
//   PUBG_API_KEY=... node scripts/collect.mjs [--limit 300] [--shard steam] [--concurrency 6]
//
// The key can also live in a .env file in the project root (PUBG_API_KEY=...).
// Re-running adds new matches to data/cache; nothing is downloaded twice.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAPS, modeGroup, extractFirstRides } from './lib.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = path.join(root, 'data', 'cache');
fs.mkdirSync(cacheDir, { recursive: true });

const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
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

const samples = await api(`/shards/${shard}/samples`);
const ids = samples.data.relationships.matches.data.map((m) => m.id).filter((id) => !fs.existsSync(path.join(cacheDir, id + '.json')));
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
    const { rides } = extractFirstRides(await res.json());
    rec.rides = rides; kept++;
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
