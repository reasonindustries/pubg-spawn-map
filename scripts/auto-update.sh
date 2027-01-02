#!/bin/zsh
# Builds replays for any new match the squad played and publishes them. Run by launchd every few minutes
# (~/Library/LaunchAgents/com.reasonindustries.pubg-replays.plist); safe to run by hand.
# The squad and the start date live in scripts/squad.conf.
export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
cd "$(dirname "$0")/.." || exit 1
source scripts/squad.conf
lock="data/cache-replays/auto.lock"
mkdir -p data/cache-replays
# one run at a time: a batch with many clan lookups can outlast the timer
if ! mkdir "$lock" 2>/dev/null; then
  if [ -n "$(find "$lock" -maxdepth 0 -mmin +120)" ]; then rmdir "$lock"; mkdir "$lock" || exit 0; else exit 0; fi
fi
trap 'rmdir "$lock"' EXIT
echo "--- $(date '+%Y-%m-%d %H:%M:%S')"
node scripts/replay.mjs --squad "$SQUAD" --new --since "$SINCE" --keep "$KEEP" || echo "builder failed"
git add -A data/replays
if ! git diff --cached --quiet -- data/replays; then
  git commit -q -m "Replays: automatic update" -- data/replays && echo "committed"
fi
# publish anything not on the site yet (also retries a push that failed last time)
if [ -n "$(git log origin/main..main --oneline -- data/replays 2>/dev/null)" ]; then
  export GH_TOKEN=$(gh auth token --user reasonindustries)
  git -c credential.helper= -c credential.helper='!gh auth git-credential' push -q origin main && echo "pushed"
fi
