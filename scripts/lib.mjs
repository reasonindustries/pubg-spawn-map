// Shared logic: turning one match's telemetry into "first ride" points, and
// clustering those points across many matches into spawn spots.

export const MAPS = {
  Baltic_Main:     { slug: 'erangel', name: 'Erangel', size: 816000 },
  Erangel_Main:    { slug: 'erangel', name: 'Erangel', size: 816000 },
  Desert_Main:     { slug: 'miramar', name: 'Miramar', size: 816000 },
  Tiger_Main:      { slug: 'taego',   name: 'Taego',   size: 816000 },
  DihorOtok_Main:  { slug: 'vikendi', name: 'Vikendi', size: 816000 },
  Kiki_Main:       { slug: 'deston',  name: 'Deston',  size: 816000 },
  Neon_Main:       { slug: 'rondo',   name: 'Rondo',   size: 816000 },
  Savage_Main:     { slug: 'sanhok',  name: 'Sanhok',  size: 408000 },
  Chimera_Main:    { slug: 'paramo',  name: 'Paramo',  size: 306000 },
  Summerland_Main: { slug: 'karakin', name: 'Karakin', size: 204000 },
  Heaven_Main:     { slug: 'haven',   name: 'Haven',   size: 102000 },
};

// Vehicles that players bring, call in, or that move on their own: their first
// ride position says nothing about a map spawn spot.
const EXCLUDED = /Bicycle|BRDM|EmergencyPickup|Food_Truck|KillTruck|LootTruck|Train|FbrBike|Aircraft|Parachute|Mortar/i;

export function categorize(vehicleId, vehicleType) {
  if (!vehicleId || EXCLUDED.test(vehicleId)) return null;
  if (/Motorglider/i.test(vehicleId)) return 'glider';
  if (vehicleType === 'FloatingVehicle') return 'boat';
  if (vehicleType !== 'WheeledVehicle') return null;
  if (/Motorbike|Dirtbike|Scooter|Snowbike|Snowmobile|ATV|TukTuk|Panigale|RoadGlide/i.test(vehicleId)) return 'bike';
  return 'car';
}

// The spawn-table variants differ between normal and ranked play.
export function modeGroup(matchType, gameMode) {
  if (!/^(solo|duo|squad)(-fpp)?$/.test(gameMode || '')) return null;
  if (matchType === 'competitive') return 'ranked';
  if (matchType === 'official') return 'normal';
  return null;
}

/**
 * Extract the positions where vehicles were entered while still on their spawn spot.
 *
 * Telemetry has no per-vehicle ID, so "never driven" is inferred: the vehicle is
 * empty, standing still with its engine off, and no vehicle of the same model was
 * left anywhere near it earlier in the match.
 */
export function extractFirstRides(events) {
  const sorted = [...events].sort((a, b) => (a._D < b._D ? -1 : a._D > b._D ? 1 : 0));
  const parked = new Map();                 // vehicleId -> [{x, y, reach}]
  const rides = [], keys = [];
  let started = false;
  for (const e of sorted) {
    if (e._T === 'LogMatchStart') { started = true; continue; }
    if (!started) continue;
    // using a secret-room key or security keycard happens at the locked room's door
    if (e._T === 'LogItemUse' && /Key(card)?_C$/i.test(e.item?.itemId || '') && e.character?.location) {
      const l = e.character.location;
      keys.push({ x: Math.round(l.x), y: Math.round(l.y), z: Math.round(l.z) });
      continue;
    }
    if (e._T !== 'LogVehicleRide' && e._T !== 'LogVehicleLeave') continue;
    const v = e.vehicle, loc = v?.location || e.character?.location;
    if (!v || !loc) continue;
    const cat = categorize(v.vehicleId, v.vehicleType);
    if (!cat) continue;
    const list = parked.get(v.vehicleId) || parked.set(v.vehicleId, []).get(v.vehicleId);
    if (e._T === 'LogVehicleLeave') {
      // a vehicle abandoned at speed keeps rolling (velocity is cm/s); allow for ~10 s of travel
      if (!e.fellowPassengers?.length) list.push({ x: loc.x, y: loc.y, reach: 8000 + Math.abs(v.velocity || 0) * 10 });
      continue;
    }
    if (e.fellowPassengers?.length) continue;           // someone is already inside
    let hit = -1, hitD = Infinity;
    for (let i = 0; i < list.length; i++) {
      const d = Math.hypot(list[i].x - loc.x, list[i].y - loc.y);
      if (d <= list[i].reach && d < hitD) { hit = i; hitD = d; }
    }
    if (hit >= 0) { list.splice(hit, 1); continue; }    // re-entering a parked vehicle
    if (v.isEngineOn || Math.abs(v.velocity || 0) > 300) continue;
    rides.push({ v: v.vehicleId, c: cat, x: Math.round(loc.x), y: Math.round(loc.y), z: Math.round(loc.z) });
  }
  return { rides, keys };
}

/**
 * Greedy spatial clustering. points: [{x, y, z, v, c, match, group}]
 * radius is in game units (centimetres).
 */
export function cluster(points, radius = 700) {
  const cell = radius, grid = new Map(), clusters = [];
  const key = (cx, cy) => cx + ':' + cy;
  for (const p of points) {
    const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell);
    let best = null, bestD = radius;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const c of grid.get(key(cx + dx, cy + dy)) || []) {
        const d = Math.hypot(c.x - p.x, c.y - p.y);
        if (d <= bestD) { best = c; bestD = d; }
      }
    }
    if (!best) {
      best = { x: p.x, y: p.y, z: p.z, n: 0, anchorKey: key(cx, cy), pts: [] };
      clusters.push(best);
      if (!grid.has(best.anchorKey)) grid.set(best.anchorKey, []);
      grid.get(best.anchorKey).push(best);
    }
    // running mean; the cluster stays registered in its first cell, which is
    // fine because the centroid cannot drift further than one radius.
    best.n++;
    best.x += (p.x - best.x) / best.n;
    best.y += (p.y - best.y) / best.n;
    best.z += (p.z - best.z) / best.n;
    best.pts.push(p);
  }
  return clusters;
}

/** Turn clusters into the compact spot records the viewer loads. */
export function summarize(clusters, totals, minSeen = 2) {
  const spots = [];
  for (const c of clusters) {
    const seen = { normal: new Set(), ranked: new Set() };
    const types = {}, cats = {};
    for (const p of c.pts) {
      seen[p.group].add(p.match);
      types[p.v] = (types[p.v] || 0) + 1;
      cats[p.c] = (cats[p.c] || 0) + 1;
    }
    const n = seen.normal.size, r = seen.ranked.size;
    if (n + r < minSeen) continue;
    const cat = Object.entries(cats).sort((a, b) => b[1] - a[1])[0][0];
    const spot = { x: Math.round(c.x), y: Math.round(c.y), z: Math.round(c.z), cat, n, r };
    if (cat !== 'secret') spot.types = types;
    spots.push(spot);
  }
  spots.sort((a, b) => (b.n + b.r) - (a.n + a.r));
  return { totals, spots };
}
