#!/usr/bin/env node
// Aggregates data/cache/*.json into one spot file per map plus data/index.json.
// By default every data/cache* folder is merged (PC, console, ...): spawn positions are the same on all platforms.
//   node scripts/build.mjs [--cache data/cache,data/cache-console] [--out data] [--min 2] [--radius 700]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAPS, modeGroup, cluster, summarize } from './lib.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const dataDir = path.join(root, 'data');
const cacheDirs = arg('cache') ? arg('cache').split(',').map((d) => path.resolve(root, d))
  : fs.readdirSync(dataDir).filter((d) => d.startsWith('cache')).map((d) => path.join(dataDir, d));
const outDir = path.resolve(root, arg('out', 'data'));
const minSeen = Number(arg('min', 2)), radius = Number(arg('radius', 700));

const perMap = {};
for (const cacheDir of cacheDirs) for (const f of fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir) : []) {
  if (!f.endsWith('.json')) continue;
  const m = JSON.parse(fs.readFileSync(path.join(cacheDir, f), 'utf8'));
  const map = MAPS[m.map], group = modeGroup(m.matchType, m.gameMode);
  if (m.skipped || !map || !group) continue;
  const e = (perMap[map.slug] ||= { points: [], keyPoints: [], totals: { normal: 0, ranked: 0 }, from: m.createdAt, to: m.createdAt });
  e.totals[group]++;
  if (m.createdAt < e.from) e.from = m.createdAt;
  if (m.createdAt > e.to) e.to = m.createdAt;
  // skinned motorcycles were cached as cars by older runs
  for (const r of m.rides) e.points.push({ ...r, c: /Panigale|RoadGlide/i.test(r.v) ? 'bike' : r.c, match: m.id, group });
  for (const k of m.keys || []) e.keyPoints.push({ ...k, v: 'key', c: 'secret', match: m.id, group });
}

fs.mkdirSync(outDir, { recursive: true });
const index = { generatedAt: new Date().toISOString(), maps: {} };
const seenSlugs = new Set();
for (const map of Object.values(MAPS)) {
  if (seenSlugs.has(map.slug)) continue;
  seenSlugs.add(map.slug);
  const e = perMap[map.slug];
  const file = path.join(outDir, map.slug + '.json');
  if (!e) { fs.rmSync(file, { force: true }); index.maps[map.slug] = { name: map.name, size: map.size, matches: 0, spots: 0 }; continue; }
  // one-off sightings are mostly vehicles that were pushed or abandoned; require more as the sample grows
  const need = Math.max(minSeen, Math.ceil((e.totals.normal + e.totals.ranked) * 0.003));
  const result = summarize(cluster(e.points, radius), e.totals, need);
  // players stand anywhere around a secret-room door, so use a wider radius
  const secret = summarize(cluster(e.keyPoints, 2500), e.totals, minSeen).spots;
  result.spots.push(...secret);
  fs.writeFileSync(file, JSON.stringify({ map: map.slug, size: map.size, from: e.from, to: e.to, ...result }));
  index.maps[map.slug] = { name: map.name, size: map.size, matches: e.totals.normal + e.totals.ranked, spots: result.spots.length, from: e.from, to: e.to };
  console.log(`${map.name}: ${e.totals.normal + e.totals.ranked} matches, ${e.points.length} first rides, ${result.spots.length} spots (${secret.length} secret rooms)`);
}
fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index, null, 1));
console.log('Wrote', path.join(outDir, 'index.json'));
