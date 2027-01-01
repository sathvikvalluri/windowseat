#!/usr/bin/env bash
# Rebuild everything in public/data. Downloads are cached in pipeline/cache.
set -euo pipefail
cd "$(dirname "$0")"
python="${PYTHON:-../.venv/bin/python}"
for step in build_terrain build_airports build_near_terrain build_fallback_tiles build_routes build_landmarks build_basemap validate_landmarks build_clouds build_satellite build_satellite_fine build_satellite_sharp fetch_buildings build_buildings; do
  echo "== $step"
  "$python" "$step.py"
done
