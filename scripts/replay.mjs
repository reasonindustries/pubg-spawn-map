#!/usr/bin/env node
// Turns one match's telemetry into a compact replay file for replay.html.
//   node scripts/replay.mjs --player "Gamertag" [--platform xbox] [--list] [--match <id>] [--nth 0] [--last 10] [--no-clans]
//   node scripts/replay.mjs --squad "Me,Friend 1,Friend 2" --new [--since 2027-01-01T00:00:00Z] [--keep 100]
// --squad follows several players (first name = the owner): --new builds every match any of them played that is
// not built yet (newer than --since), and keeps the --keep newest replays. scripts/auto-update.sh runs this on a timer.
// --list prints the player's recent matches; without --match the most recent one (or --nth) is built;
// --last N builds the N most recent. Writes data/replays/<matchId>.json and updates data/replays/index.json.
// Clan tags are not in the telemetry: they are looked up afterwards (rate limited, about 6 lookups a minute)
// and cached in data/cache-clans/, so the first run of a batch of matches can take a while.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAPS } from './lib.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const squadNames = (arg('squad') || '').split(',').map((s) => s.trim()).filter(Boolean);
const playerName = arg('player') || squadNames[0], platform = arg('platform', 'xbox');
const tracked = squadNames.length ? squadNames : [playerName];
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

const found = (await getJson(`https://api.pubg.com/shards/${platform}/players?filter[playerNames]=${tracked.map(encodeURIComponent).join(',')}`, true)).data;
const player = found.find((p) => p.attributes.name === playerName) || found[0];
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
// readable weapon names from the official dictionary (cached)
const namesFile = path.join(root, 'data', 'weapon-names.json');
if (!fs.existsSync(namesFile)) fs.writeFileSync(namesFile, JSON.stringify(await getJson('https://raw.githubusercontent.com/pubg/api-assets/master/dictionaries/telemetry/damageCauserName.json')));
const weaponNames = JSON.parse(fs.readFileSync(namesFile, 'utf8'));
const weapon = (id) => weaponNames[id] || (id || '').replace(/^Weap|_C$/g, '') || '';
const CAUSE = { Damage_BlueZone: 'Blue zone', Damage_Instant_Fall: 'Fall', Damage_Drown: 'Drowning', Damage_RedZone: 'Red zone', Damage_BlackZone: 'Black zone', Damage_VehicleHit: 'Vehicle', Damage_VehicleCrashHit: 'Vehicle crash', Damage_Explosion_Vehicle: 'Vehicle explosion' };
const CHAR_KEYS = ['character', 'attacker', 'victim', 'killer', 'finisher', 'dBNOMaker', 'reviver'];
const m = (v) => Math.round(v / 100); // centimetres -> metres
const dir = path.join(root, 'data', 'replays');
fs.mkdirSync(dir, { recursive: true });
const indexFile = path.join(dir, 'index.json');

async function build(matchId, since) {
  const match = await getJson(`https://api.pubg.com/shards/${matchShard}/matches/${matchId}`);
  const attrs = match.data.attributes, map = MAPS[attrs.mapName];
  if (since && attrs.createdAt < since) return null;
  if (!map) { console.log(`skipped ${matchId}: no map image for ${attrs.mapName} (${attrs.matchType})`); return null; }
  const tel = await getJson(match.included.find((i) => i.type === 'asset').attributes.URL);
  const shardOf = new Map(match.included.filter((i) => i.type === 'participant').map((i) => [i.attributes.stats.playerId, i.attributes.shardId]));

  const t0 = Date.parse(tel.find((e) => e._T === 'LogMatchStart')._D);
  const sec = (e) => Math.round((Date.parse(e._D) - t0) / 100) / 10;
  const isPlane = (e) => /TransportAircraft/.test(e.vehicle?.vehicleType || '') || /TransportAircraft/.test(e.vehicle?.vehicleId || '');
  const hasPlane = tel.some((e) => e._T === 'LogVehicleRide' && isPlane(e));

  const players = [], byAccount = new Map();
  const idx = (c) => {
    if (!c || !c.accountId) return -1;
    let i = byAccount.get(c.accountId);
    if (i === undefined) {
      i = players.length; byAccount.set(c.accountId, i);
      players.push({ name: c.name, team: c.teamId, bot: c.accountId.startsWith('ai.') || c.type !== 'user', rank: 0, kills: 0, track: [], lastT: -9, id: c.accountId });
    }
    return i;
  };
  const zones = [], kills = [], knocks = [], revives = [], shots = [], packages = [];
  const inPlane = new Set(), planeSamples = [];
  let duration = 0;
  for (const e of tel) {
    const t = sec(e);
    if (t < 0) continue;
    duration = Math.max(duration, t);
    if (e._T === 'LogVehicleRide' && isPlane(e)) inPlane.add(e.character.accountId);
    if (e._T === 'LogVehicleLeave' && isPlane(e)) inPlane.delete(e.character.accountId);
    // every event carries a snapshot of the players involved: keep at most one sample a second each
    for (const k of CHAR_KEYS) {
      const c = e[k];
      if (!c || !c.location || (c.location.x === 0 && c.location.y === 0)) continue;
      const i = idx(c), p = players[i];
      // the replay starts on the plane: drop the leftover positions from the pre-game lobby
      if (hasPlane && !p.boarded) { if (c.isInVehicle || t >= 90) p.boarded = true; else continue; }
      if (c.isInVehicle && inPlane.has(c.accountId)) planeSamples.push([t, c.location.x / 100, c.location.y / 100]);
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
      if (k >= 0 && k !== v && (v < 0 || players[k].team !== players[v].team)) players[k].kills++; // teammates don't count, as in the official stats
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
  // the plane flies a straight line at constant speed: put everyone on it from the first second
  let plane = null;
  if (planeSamples.length > 1) {
    const a = planeSamples[0], b = planeSamples.reduce((best, s) => (s[0] > best[0] ? s : best), a), dt = b[0] - a[0];
    if (dt > 3) {
      const vx = (b[1] - a[1]) / dt, vy = (b[2] - a[2]) / dt;
      plane = [Math.round(a[1] - vx * a[0]), Math.round(a[2] - vy * a[0]), Math.round(vx * 10) / 10, Math.round(vy * 10) / 10];
      for (const p of players) if (p.track.length && p.track[4] === 1 && p.track[0] > 0 && p.track[0] < 30) p.track.unshift(0, plane[0], plane[1], p.track[3], 1);
    }
  }
  const ids = players.map((p) => ({ id: p.id, shard: shardOf.get(p.id) || platform, bot: p.bot }));
  for (const p of players) { delete p.lastT; delete p.boarded; delete p.id; }
  // whose match it is: the owner if they played, otherwise the first followed teammate who did
  const focusName = tracked.find((n) => players.some((p) => p.name === n)) || player.attributes.name;
  const focus = players.findIndex((p) => p.name === focusName);
  if (focus < 0) { console.log(`skipped ${matchId}: none of the followed players are in the telemetry`); return null; }
  const out = { id: matchId, map: map.slug, mapName: map.name, size: map.size / 100, createdAt: attrs.createdAt, mode: attrs.gameMode, matchType: attrs.matchType,
    duration: Math.ceil(duration), focus, other: focusName !== tracked[0] ? 1 : undefined, plane, players, zones, kills, knocks, revives, shots, packages };
  save(out);
  const me = players[focus];
  console.log(`${attrs.createdAt.slice(0, 16)} ${map.name} ${attrs.gameMode} ${attrs.matchType}, ${Math.round(duration / 60)} min, ${players.length} players, ${kills.length} kills -> ${matchId}.json; ${me.name} #${me.rank}, ${me.kills} kills`);
  return { out, ids };
}
function save(out) {
  fs.writeFileSync(path.join(dir, out.id + '.json'), JSON.stringify(out));
  const index = (fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, 'utf8')) : []).filter((r) => r.id !== out.id);
  const me = out.players[out.focus];
  index.push({ id: out.id, createdAt: out.createdAt, mapName: out.mapName, mode: out.mode, matchType: out.matchType, player: me.name, other: out.other, rank: me.rank, kills: me.kills,
    squad: out.players.filter((p) => p.team === me.team).map((p) => p.name) });
  index.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  fs.writeFileSync(indexFile, JSON.stringify(index));
}

const last = Number(arg('last', 0));
const built = [];
if (process.argv.includes('--new')) {
  // every match any followed player was in, minus the ones already built or already ruled out
  const skipFile = path.join(root, 'data', 'cache-replays', 'skipped.json');
  fs.mkdirSync(path.dirname(skipFile), { recursive: true });
  const skipped = new Set(fs.existsSync(skipFile) ? JSON.parse(fs.readFileSync(skipFile, 'utf8')) : []);
  const have = new Set((fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, 'utf8')) : []).map((r) => r.id));
  const all = [...new Set(found.flatMap((p) => p.relationships.matches.data.map((m) => m.id)))];
  const todo = all.filter((id) => !have.has(id) && !skipped.has(id));
  console.log(`${found.map((p) => p.attributes.name).join(', ')}: ${all.length} recent matches, ${todo.length} to look at`);
  for (const id of todo) {
    try {
      const b = await build(id, arg('since'));
      if (b) built.push(b); else skipped.add(id);
    } catch (err) { console.log(`not ready ${id}: ${err.message} (will try again next run)`); }
  }
  // keep the newest --keep replays so the site does not grow without limit
  const keep = Number(arg('keep', 100));
  const index = fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, 'utf8')) : [];
  for (const r of index.slice(keep)) { skipped.add(r.id); fs.rmSync(path.join(dir, r.id + '.json'), { force: true }); console.log(`dropped old replay ${r.id}`); }
  if (index.length > keep) fs.writeFileSync(indexFile, JSON.stringify(index.slice(0, keep)));
  fs.writeFileSync(skipFile, JSON.stringify([...skipped]));
  const kept = new Set(index.slice(0, keep).map((r) => r.id));
  for (let i = built.length - 1; i >= 0; i--) if (!kept.has(built[i].out.id)) built.splice(i, 1);
} else {
  const wanted = arg('match') ? [arg('match')] : last ? matchIds.slice(0, last) : [matchIds[Number(arg('nth', 0))]];
  for (const id of wanted) { const b = await build(id); if (b) built.push(b); }
}

// ---- clan tags: player -> clanId -> tag, both rate limited, both cached -------------------
if (!process.argv.includes('--no-clans') && built.length) {
  const cdir = path.join(root, 'data', 'cache-clans');
  fs.mkdirSync(cdir, { recursive: true });
  const load = (f) => (fs.existsSync(path.join(cdir, f)) ? JSON.parse(fs.readFileSync(path.join(cdir, f), 'utf8')) : {});
  const clanOf = load('players.json'), tags = load('clans.json'); // accountId -> clanId|'' ; clanId -> tag
  let lastCall = 0;
  const limited = async (url) => {
    for (let attempt = 0; ; attempt++) {
      const wait = lastCall + 6600 - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastCall = Date.now();
      try {
        const res = await fetch(url, { headers: { ...JSONAPI, Authorization: 'Bearer ' + apiKey }, signal: AbortSignal.timeout(30000) });
        if (res.status === 404) return null;
        if (res.ok) return await res.json();
        if (attempt >= 5) throw new Error('HTTP ' + res.status);
        if (res.status === 429) await new Promise((r) => setTimeout(r, 20000));
      } catch (err) { if (attempt >= 5) throw err; }
    }
  };
  const need = new Map(); // shard -> ids
  for (const b of built) for (const p of b.ids) if (!p.bot && !(p.id in clanOf)) { if (!need.has(p.shard)) need.set(p.shard, new Set()); need.get(p.shard).add(p.id); }
  const total = [...need.values()].reduce((a, s) => a + s.size, 0);
  console.log(`clan lookup: ${total} players to check`);
  let done = 0;
  for (const [shard, set] of need) {
    const list = [...set];
    for (let i = 0; i < list.length; i += 10) {
      const chunk = list.slice(i, i + 10);
      const res = await limited(`https://api.pubg.com/shards/${shard}/players?filter[playerIds]=${chunk.join(',')}`);
      for (const id of chunk) clanOf[id] = '';
      for (const d of res?.data || []) clanOf[d.id] = d.attributes.clanId || '';
      fs.writeFileSync(path.join(cdir, 'players.json'), JSON.stringify(clanOf));
      done += chunk.length;
      if (i % 100 === 0) console.log(`  players ${done}/${total}`);
    }
  }
  const clanShard = new Map();
  for (const b of built) for (const p of b.ids) { const c = clanOf[p.id]; if (c && !(c in tags)) clanShard.set(c, p.shard); }
  console.log(`clan lookup: ${clanShard.size} clans to check`);
  let n = 0;
  for (const [clanId, shard] of clanShard) {
    const res = await limited(`https://api.pubg.com/shards/${shard}/clans/${clanId}`);
    tags[clanId] = res?.data?.attributes?.clanTag || '';
    fs.writeFileSync(path.join(cdir, 'clans.json'), JSON.stringify(tags));
    if (++n % 10 === 0) console.log(`  clans ${n}/${clanShard.size}`);
  }
  for (const b of built) {
    b.out.players.forEach((p, i) => { const tag = tags[clanOf[b.ids[i].id]]; if (tag) p.clan = tag; else delete p.clan; });
    save(b.out);
  }
  console.log('clan tags written');
}
