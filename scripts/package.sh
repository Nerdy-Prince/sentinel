#!/usr/bin/env bash
# Build a distributable zip of the Sentinel extension (unpacked-extension bundle).
#   ./scripts/package.sh
# Output: dist/sentinel-vX.Y.Z.zip
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VER="$(node -p "require('./package.json').version")"
OUT_DIR="dist"
OUT="$OUT_DIR/sentinel-v$VER.zip"
mkdir -p "$OUT_DIR"
rm -f "$OUT"

zip -rq "$OUT" \
  manifest.json background.js service_worker.js content.js injected.js \
  guard-core.js guard-core.isolated.js blocked.html blocked.js rules.json \
  popup.html popup.css popup.js icons README.md LICENSE CHANGELOG.md \
  -x '*.DS_Store'

echo "built: $OUT ($(du -h "$OUT" | cut -f1))"
