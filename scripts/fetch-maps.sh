#!/bin/bash
# Downloads the official high-res map images from KRAFTON's pubg/api-assets repo
# and converts each into 2048 / 4096 / 8192 px WebP files under maps/.
# Requires: curl, cwebp (brew install webp).
set -euo pipefail
cd "$(dirname "$0")/.."
BASE="https://media.githubusercontent.com/media/pubg/api-assets/master/Assets/Maps"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
MAPS="${*:-Erangel Miramar Sanhok Vikendi Taego Deston Rondo Karakin Paramo Haven}"
for name in $MAPS; do
  slug="$(echo "$name" | tr '[:upper:]' '[:lower:]')"
  if [ -f "maps/$slug-8192.webp" ]; then echo "$slug: already done"; continue; fi
  echo "$slug: downloading"
  curl -fsSL --retry 3 -o "$TMP/$slug.png" "$BASE/${name}_Main_High_Res.png"
  for size in 2048 4096 8192; do
    cwebp -quiet -mt -q 82 -resize $size $size "$TMP/$slug.png" -o "maps/$slug-$size.webp"
  done
  rm -f "$TMP/$slug.png"
  echo "$slug: done"
done
