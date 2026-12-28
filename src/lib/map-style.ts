import type { ExpressionSpecification, StyleSpecification } from "maplibre-gl";
import { dataUrl } from "./assets";

export type Theme = "light" | "dark";

/**
 * The map is built from open data with no tile vendor or API key: elevation tiles
 * from the AWS Open Data registry (see tiles.ts), plus Natural Earth outlines bundled with the app.
 */
const PALETTE = {
  light: {
    relief: [
      -8000, "#8fb0bf", -4000, "#a5c2ce", -1500, "#b9d2da", -200, "#cbdfe4", -1, "#d9e8ea",
      0, "#dde3d5", 300, "#d8dcc8", 900, "#d2cdb4", 1800, "#c4b69c", 3000, "#b7a595", 4200, "#e9e8e6", 6000, "#ffffff",
    ],
    ocean: "#b9d2da", land: "#d8dcc8", lake: "#bcd5dd", river: "#9fc0cc", coast: "#7d979f",
    border: "#7f8f90", text: "#24383f", halo: "#eef3f1", shadow: "#4c5f63", highlight: "#ffffff",
    space: "#e4ebec", glow: "#ffffff", port: "#c2352b", stbd: "#0a7452", both: "#24383f", route: "#10242b", plane: "#10242b",
  },
  dark: {
    relief: [
      -8000, "#050c11", -4000, "#07131a", -1500, "#0a1b24", -200, "#0e2530", -1, "#12303c",
      0, "#1b3032", 300, "#223635", 900, "#30403a", 1800, "#4a4d43", 3000, "#6b655b", 4200, "#a7a8a6", 6000, "#e2e6e8",
    ],
    ocean: "#0a1b24", land: "#223635", lake: "#0d2632", river: "#1c4353", coast: "#48666d",
    border: "#5f7a7c", text: "#d2dfe0", halo: "#0b181d", shadow: "#020608", highlight: "#7f9698",
    space: "#081216", glow: "#2d5563", port: "#ff7a6c", stbd: "#3ecf9a", both: "#e6eef0", route: "#e6eef0", plane: "#ffffff",
  },
} as const;

export const mapPalette = (theme: Theme) => PALETTE[theme];
const empty = { type: "FeatureCollection" as const, features: [] };
const FONT = ["Archivo Variable"];

export function mapStyle(theme: Theme): StyleSpecification {
  const c = PALETTE[theme];
  const dem = {
    type: "raster-dem" as const,
    tiles: ["terrain://{z}/{x}/{y}"],
    encoding: "terrarium" as const,
    tileSize: 256,
    maxzoom: 12,
    attribution:
      '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Terrain Tiles data sources</a>, <a href="https://www.naturalearthdata.com/">Natural Earth</a>',
  };
  const geo = (name: string) => ({ type: "geojson" as const, data: dataUrl(`map/${name}.json`), tolerance: 0.3 });
  return {
    version: 8,
    projection: { type: "globe" },
    sky: {
      "sky-color": c.glow, "horizon-color": c.glow, "fog-color": c.glow,
      "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, theme === "dark" ? 0.7 : 0.4, 5, 0.3, 7, 0],
    },
    sources: {
      dem, "dem-3d": dem, land: geo("land"), lakes: geo("lakes"), rivers: geo("rivers"),
      borders: geo("borders"), places: geo("places"),
      route: { type: "geojson", data: empty }, view: { type: "geojson", data: empty },
      landmarks: { type: "geojson", data: empty }, plane: { type: "geojson", data: empty },
    },
    layers: [
      { id: "ocean", type: "background", paint: { "background-color": c.ocean } },
      { id: "land", type: "fill", source: "land", paint: { "fill-color": c.land } },
      {
        id: "relief", type: "color-relief", source: "dem",
        paint: {
          "color-relief-color": ["interpolate", ["linear"], ["elevation"], ...c.relief] as unknown as ExpressionSpecification,
        },
      },
      {
        id: "hillshade", type: "hillshade", source: "dem",
        paint: {
          "hillshade-exaggeration": 0.42, "hillshade-shadow-color": c.shadow,
          "hillshade-highlight-color": c.highlight, "hillshade-accent-color": c.shadow,
        },
      },
      { id: "lakes", type: "fill", source: "lakes", paint: { "fill-color": c.lake } },
      {
        id: "rivers", type: "line", source: "rivers",
        paint: { "line-color": c.river, "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.4, 7, 1.6] },
      },
      { id: "coast", type: "line", source: "land", paint: { "line-color": c.coast, "line-width": 0.7, "line-opacity": ["interpolate", ["linear"], ["zoom"], 5, 1, 7, 0] } },
      {
        id: "borders", type: "line", source: "borders",
        paint: {
          "line-color": c.border, "line-width": ["case", ["==", ["get", "k"], 0], 0.9, 0.5],
          "line-opacity": ["case", ["==", ["get", "k"], 0], 0.7, 0.45], "line-dasharray": [3, 2],
        },
      },
      { id: "view-left", type: "fill", source: "view", filter: ["==", ["get", "side"], "left"], paint: { "fill-color": c.port, "fill-opacity": 0.2 } },
      { id: "view-right", type: "fill", source: "view", filter: ["==", ["get", "side"], "right"], paint: { "fill-color": c.stbd, "fill-opacity": 0.2 } },
      {
        id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": c.route, "line-width": 2, "line-opacity": ["case", ["get", "flown"], 1, 0.45] },
      },
      {
        id: "places", type: "symbol", source: "places",
        filter: ["<=", ["get", "r"], ["+", ["zoom"], -1]],
        layout: {
          "text-field": ["get", "n"], "text-font": FONT, "text-size": 12, "symbol-sort-key": ["get", "r"],
        },
        paint: { "text-color": c.text, "text-opacity": 0.8, "text-halo-color": c.halo, "text-halo-width": 1.2 },
      },
      {
        id: "landmarks", type: "circle", source: "landmarks",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["get", "value"], 0, 3, 0.6, 7],
          "circle-color": ["match", ["get", "side"], "left", c.port, "right", c.stbd, c.both],
          "circle-stroke-color": c.halo, "circle-stroke-width": 1.5,
          "circle-opacity": ["case", ["get", "near"], 1, 0.75],
        },
      },
      {
        id: "landmark-names", type: "symbol", source: "landmarks",
        layout: {
          "text-field": ["get", "name"], "text-font": FONT, "text-size": 13, "text-anchor": "top",
          "text-offset": [0, 0.7], "symbol-sort-key": ["-", ["case", ["get", "near"], -10, 0], ["get", "value"]],
        },
        paint: { "text-color": c.text, "text-halo-color": c.halo, "text-halo-width": 1.6 },
      },
      {
        id: "plane", type: "symbol", source: "plane",
        layout: {
          "icon-image": "plane", "icon-size": 0.5, "icon-rotate": ["get", "heading"],
          "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true,
        },
      },
    ],
  };
}

/** Top-down aircraft with port and starboard wingtip lights, drawn once per theme. */
export function planeImage(theme: Theme): ImageData {
  const c = PALETTE[theme];
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  g.translate(size / 2, size / 2);
  const body = new Path2D(
    "M0-56C5-56 7-46 7-36V-14L54 16V25L7 11V34L22 46V53L0 47L-22 53V46L-7 34V11L-54 25V16L-7-14V-36C-7-46-5-56 0-56Z",
  );
  g.strokeStyle = c.halo;
  g.lineWidth = 7;
  g.lineJoin = "round";
  g.stroke(body);
  g.fillStyle = c.plane;
  g.fill(body);
  for (const [x, color] of [[-52, c.port], [52, c.stbd]] as const) {
    g.fillStyle = color;
    g.beginPath();
    g.arc(x, 20, 7, 0, Math.PI * 2);
    g.fill();
  }
  return g.getImageData(0, 0, size, size);
}
