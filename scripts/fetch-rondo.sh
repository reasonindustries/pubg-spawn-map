#!/bin/bash
# Rondo only: the official pubg/api-assets image predates the July 2026 (Update 42.2) rework, so Rondo is built
# from the current-game tiles mirrored in https://github.com/adzpm/pubg-map (which credits https://pubg.gs/maps/rondo/).
# Stitches the 32x32 zoom-5 tiles into 8192 px and writes maps/rondo-{2048,4096,8192}.webp.
# Requires: git, cwebp, python3 with Pillow.
set -euo pipefail
cd "$(dirname "$0")/.."
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
git clone -q --depth 1 --filter=blob:none --sparse https://github.com/adzpm/pubg-map.git "$TMP/m"
git -C "$TMP/m" sparse-checkout set web/public/assets/tiles/rondo/5
python3 - "$TMP" <<'PY'
import sys
from PIL import Image
t = sys.argv[1]
im = Image.new('RGB', (8192, 8192))
for y in range(32):
    for x in range(32):
        im.paste(Image.open(f'{t}/m/web/public/assets/tiles/rondo/5/{y}/{x}.webp').convert('RGB'), (x * 256, y * 256))
im.save(f'{t}/rondo.png')
PY
for size in 2048 4096 8192; do
  cwebp -quiet -mt -q 82 -resize $size $size "$TMP/rondo.png" -o "maps/rondo-$size.webp"
done
echo "rondo: done"
