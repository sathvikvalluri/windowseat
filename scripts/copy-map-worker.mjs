// MapLibre starts its worker from a URL, and bundlers rename that file. Serving
// the original from /vendor keeps the path stable. Runs before dev and build.
import { cpSync, mkdirSync } from "node:fs";

mkdirSync("public/vendor", { recursive: true });
for (const f of ["maplibre-gl-worker.mjs", "maplibre-gl-shared.mjs"]) {
  cpSync(`node_modules/maplibre-gl/dist/${f}`, `public/vendor/${f}`);
}
