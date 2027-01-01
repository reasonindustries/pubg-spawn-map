# PUBG Spawn Map

An unofficial community map of where vehicles are actually found in PUBG.
Original viewer, official map images, and spawn data derived from public match telemetry.

## Run it

    python3 -m http.server 4173

Then open http://localhost:4173. It is a plain static site (no build step), so it can be hosted anywhere.

## Fill in the data

The dots come from the official PUBG Developer API (free key at https://developer.pubg.com).

    echo "PUBG_API_KEY=your-key" > .env
    node scripts/collect.mjs --limit 500     # download and cache a sample of recent matches
    node scripts/build.mjs                   # cluster them into data/<map>.json

Run `collect` again any time to add more matches; nothing is downloaded twice. The API's sample list holds
roughly 550 matches and refreshes over time, so run it on different days to grow the dataset. More matches means more
spots found and steadier percentages. Use `--shard console` or `--shard kakao` with `--cache data/cache-console` (or `-kakao`) for other platforms; the build merges every `data/cache*` folder, since spawn positions are the same on PC and console.

### How a spot is found

For every match, the script takes the positions where a vehicle is entered while it is still on its spawn spot.
Telemetry has no per-vehicle ID, so "never driven" is inferred: the vehicle is empty, standing still with its
engine off, and no vehicle of the same model was left nearby earlier in the match. Those positions are clustered across matches (7 m radius), and a spot is kept
once it has been seen in at least two matches. Fixed spawns are recognised by the game's dedicated fixed-spawn vehicle models (the `*_Esports_C` IDs, Gold Mirado,
Pony Coupe); fixed gliders by how often a glider is found there. Secret rooms are the places where players use a
secret-room key (`LogItemUse` of a `*Key_C` item). Garages and gas stations do not appear in telemetry and are
not mapped.

The percentage shown is "matches where someone drove off from
here / matches analysed", which is a floor on the real spawn chance. Called-in and player-carried vehicles
(BRDM, mountain bike, emergency pickup, trains, loot trucks) are ignored.

## Map images

`scripts/fetch-maps.sh` downloads the official images from https://github.com/pubg/api-assets and converts them
to WebP. They are © KRAFTON, Inc. and are used under the PUBG API terms of use. This project is not affiliated
with or endorsed by KRAFTON.

## Xbox leaderboard

`leaderboard.html` is a casual (normal, unranked squad) leaderboard for Xbox on North American servers.
PUBG only publishes ranked leaderboards, so `node scripts/leaderboard.mjs` builds this one: it pools the Xbox
players seen in the sampled console matches on NA servers, then looks up each one's current-season squad stats
(10 players per rate-limited request, so the full pool takes a few hours; it can be stopped and re-run).
Add `--fresh` to rebuild the pool after a new `collect.mjs --shard console` run, then commit and push.

## 2D replay

`replay.html` plays a match back from above: every player's movement, the circles, knocks, kills, shots that landed
and care packages, with a scrubber, a list of every team (with clan tags) and a kill feed. It starts as the plane
takes off. Build one with `node scripts/replay.mjs --player "Gamertag"` (most recent match), `--list` to see recent
matches, `--match <id>`, or `--last 10` for the ten most recent. Clan tags need two rate-limited lookups per clan
(cached in `data/cache-clans/`), so a batch of new matches takes a while; `--no-clans` skips them.
The API only keeps matches for 14 days, so build a replay before then; the built file in `data/replays/` is permanent.

### Rondo: Jadena City correction

The official Rondo image in pubg/api-assets was last updated in October 2024 (patch 31.2). In the current game
Jadena City sits about 136 m west and 24 m north of where that image draws it (measured from where players stand
on upper floors; every other part of Rondo still lines up). `maps/rondo-*.webp` therefore have the city block
(x 6815-7405 m, y 5595-6005 m) copied 136 m west / 24 m north. The 136 m strip the city no longer covers on its
east side is filled with blurred ground mirrored from the quarry next to it: a placeholder, not the real terrain
(on-foot positions from 99 matches show no buildings there). The seams and the cut bridge are artifacts too. Re-running
`scripts/fetch-maps.sh Rondo` restores the unmodified official image.
