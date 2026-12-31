#!/usr/bin/env node
// Turns one match's telemetry into a compact replay file for replay.html.
//   node scripts/replay.mjs --player "Gamertag" [--platform xbox] [--list] [--match <id>] [--nth 0]
// --list prints the player's recent matches; without --match the most recent one (or --nth) is built.
// Writes data/replays/<matchId>.json and updates data/replays/index.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAPS } from './lib.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const playerName = arg('player'), platform = arg('platform', 'xbox');
if (!playerName) { console.error('Usage: node scripts/replay.mjs --player "Gamertag" [--list] [--match <id>]'); process.exit(1); }
let apiKey = process.env.PUBG_API_KEY;
const envFile = path.join(root, '.env');
if (!apiKey && fs.existsSync(envFile)) apiKey = fs.readFileSync(envFile, 'utf8').match(/^PUBG_API_KEY=(.+)$/m)?.[1].trim();
const JSONAPI = { Accept: 'application/vnd.api+json' };
const getJson = async (url, auth) => {
  const res = await fetch(url, { headers: auth ? { ...JSONAPI, Authorization: 'Bearer ' + apiKey } : JSONAPI, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(url.split('?')[0] + ' -> HTTP ' + res.status);
  return res.json();
};
const matchShard = platform === 'xbox' || platform === 'psn' ? 'console' : platform;

const player = (await getJson(`https://api.pubg.com/shards/${platform}/players?filter[playerNames]=${encodeURIComponent(playerName)}`, true)).data[0];
const matchIds = player.relationships.matches.data.map((m) => m.id);
if (process.argv.includes('--list')) {
  for (const [i, id] of matchIds.slice(0, 30).entries()) {
    const m = await getJson(`https://api.pubg.com/shards/${matchShard}/matches/${id}`);
    const me = m.included.find((p) => p.type === 'participant' && p.attributes.stats.playerId === player.id).attributes.stats;
    const a = m.data.attributes;
    console.log(String(i).padStart(2), id, a.createdAt.slice(0, 16), (MAPS[a.mapName]?.name || a.mapName).padEnd(9), a.matchType.padEnd(11), a.gameMode.padEnd(9), `#${me.winPlace}`, `${me.kills} kills`);
  }
  process.exit(0);
}
const matchId = arg('match', matchIds[Number(arg('nth', 0))]);
const match = await getJson(`https://api.pubg.com/shards/${matchShard}/matches/${matchId}`);
const attrs = match.data.attributes, map = MAPS[attrs.mapName];
if (!map) { console.error('No map image for', attrs.mapName); process.exit(1); }
const tel = await getJson(match.included.find((i) => i.type === 'asset').attributes.URL);

// readable weapon names from the official dictionary (cached)
const namesFile = path.join(root, 'data', 'weapon-names.json');
if (!fs.existsSync(namesFile)) fs.writeFileSync(namesFile, JSON.stringify(await getJson('https://raw.githubusercontent.com/pubg/api-assets/master/dictionaries/telemetry/damageCauserName.json')));
const weaponNames = JSON.parse(fs.readFileSync(namesFile, 'utf8'));
const weapon = (id) => weaponNames[id] || (id || '').replace(/^Weap|_C$/g, '') || '';
const CAUSE = { Damage_BlueZone: 'Blue zone', Damage_Instant_Fall: 'Fall', Damage_Drown: 'Drowning', Damage_RedZone: 'Red zone', Damage_BlackZone: 'Black zone', Damage_VehicleHit: 'Vehicle', Damage_VehicleCrashHit: 'Vehicle crash', Damage_Explosion_Vehicle: 'Vehicle explosion' };

const t0 = Date.parse(tel.find((e) => e._T === 'LogMatchStart')._D);
const sec = (e) => Math.round((Date.parse(e._D) - t0) / 100) / 10;
const m = (v) => Math.round(v / 100); // centimetres -> metres

const players = [], byAccount = new Map();
const idx = (c) => {
  if (!c || !c.accountId) return -1;
  let i = byAccount.get(c.accountId);
  if (i === undefined) {
    i = players.length; byAccount.set(c.accountId, i);
    players.push({ name: c.name, team: c.teamId, bot: c.accountId.startsWith('ai.') || c.type !== 'user', rank: 0, kills: 0, track: [], lastT: -9 });
  }
  return i;
};
const CHAR_KEYS = ['character', 'attacker', 'victim', 'killer', 'finisher', 'dBNOMaker', 'reviver'];
const zones = [], kills = [], knocks = [], revives = [], shots = [], packages = [];
let duration = 0;
for (const e of tel) {
  const t = sec(e);
  if (t < 0) continue;
  duration = Math.max(duration, t);
  // every event carries a snapshot of the players involved: keep at most one sample a second each
  for (const k of CHAR_KEYS) {
    const c = e[k];
    if (!c || !c.location || (c.location.x === 0 && c.location.y === 0)) continue;
    const i = idx(c), p = players[i];
    if (t - p.lastT < 1) continue;
    p.lastT = t;
    p.track.push(Math.round(t), m(c.location.x), m(c.location.y), Math.round(c.health), c.isInVehicle ? 1 : 0);
  }
  if (e._T === 'LogGameStatePeriodic') {
    const g = e.gameState;
    zones.push([Math.round(t), m(g.safetyZonePosition.x), m(g.safetyZonePosition.y), m(g.safetyZoneRadius), m(g.poisonGasWarningPosition.x), m(g.poisonGasWarningPosition.y), m(g.poisonGasWarningRadius),
      m(g.redZonePosition.x), m(g.redZonePosition.y), m(g.redZoneRadius), g.numAlivePlayers, g.numAliveTeams]);
  } else if (e._T === 'LogPlayerKillV2') {
    const by = e.killer || e.finisher, info = e.killerDamageInfo || e.finishDamageInfo || {};
    const k = idx(by), v = idx(e.victim);
    if (k >= 0 && k !== v) players[k].kills++;
    kills.push({ t, v, k: k === v ? -1 : k, w: CAUSE[info.damageTypeCategory] || weapon(info.damageCauserName), d: Math.round((info.distance || 0) / 100), hs: info.damageReason === 'HeadShot' ? 1 : 0,
      x: m(e.victim.location.x), y: m(e.victim.location.y) });
  } else if (e._T === 'LogPlayerMakeGroggy') {
    knocks.push({ t, v: idx(e.victim), k: idx(e.attacker), w: CAUSE[e.damageTypeCategory] || weapon(e.damageCauserName), d: Math.round((e.distance || 0) / 100) });
  } else if (e._T === 'LogPlayerRevive') {
    revives.push({ t, v: idx(e.victim), k: idx(e.reviver) });
  } else if (e._T === 'LogPlayerTakeDamage' && e.attacker && /Gun|Explosion|Melee|Punch|Crossbow/.test(e.damageTypeCategory) && e.attacker.accountId !== e.victim.accountId) {
    shots.push(Math.round(t * 10), idx(e.attacker), idx(e.victim));
  } else if (e._T === 'LogCarePackageLand') {
    packages.push({ t: Math.round(t), x: m(e.itemPackage.location.x), y: m(e.itemPackage.location.y) });
  } else if (e._T === 'LogMatchEnd') {
    for (const c of e.characters) { const i = idx(c.character); if (i >= 0) players[i].rank = c.character.ranking; }
  }
}
for (const p of players) delete p.lastT;
const focus = players.findIndex((p) => p.name === player.attributes.name);
const out = { id: matchId, map: map.slug, mapName: map.name, size: map.size / 100, createdAt: attrs.createdAt, mode: attrs.gameMode, matchType: attrs.matchType,
  duration: Math.ceil(duration), focus, players, zones, kills, knocks, revives, shots, packages };
const dir = path.join(root, 'data', 'replays');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, matchId + '.json'), JSON.stringify(out));
const indexFile = path.join(dir, 'index.json');
const index = (fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, 'utf8')) : []).filter((r) => r.id !== matchId);
const me = players[focus];
index.push({ id: matchId, createdAt: attrs.createdAt, mapName: map.name, mode: attrs.gameMode, player: me.name, rank: me.rank, kills: me.kills,
  squad: players.filter((p) => p.team === me.team).map((p) => p.name) });
index.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
fs.writeFileSync(indexFile, JSON.stringify(index));
const kb = Math.round(fs.statSync(path.join(dir, matchId + '.json')).size / 1024);
console.log(`${map.name} ${attrs.gameMode}, ${Math.round(duration / 60)} min, ${players.length} players, ${kills.length} kills, ${knocks.length} knocks -> data/replays/${matchId}.json (${kb} KB)`);
console.log(`${me.name}: team placed #${me.rank}, ${me.kills} kills`);
