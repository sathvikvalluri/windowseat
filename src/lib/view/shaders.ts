import { BEND_KM } from "./camera";
import { SHARP_COUNT } from "./colors";
import { CELLS, LEVELS, STORED } from "./heights";

const f = (v: number) => (Number.isInteger(v) ? `${v}.0` : String(v));

/** Widths in km at which the two repeating patterns are laid over the map. The order matches P_* below. */
export const PATTERN_KM = [56, 74, 260, 47, 12.9, 17, 3.75, 4.95, 4.1, 1.1, 0.31, 5, 2.2];

/** Heights in km: cloud base above ground, greatest thickness. */
export const CLOUD = { low: [1.3, 1.3], mid: [4.3, 0.55], high: 9.2 } as const;

const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
const float R = 6371.0088;
const float BEND = ${f(BEND_KM)};
uniform float uAlt;              // km
uniform vec3 uAt;                // sine and cosine of latitude, and the latitude on the web map in radians
uniform vec3 uSun;               // direction, as east, north and up
uniform vec3 uSunLight, uSkyLight, uSource, uGlow, uFill;

const vec3 AIR = vec3(0.0058, 0.0135, 0.0331);
const float AIR_KM = 8.0, HAZE = 0.034, HAZE_KM = 1.5;

/** Amount of an exponentially thinning layer between two heights, along a slanted path. */
float along(float scale, float a, float b, float km) {
  float ea = exp(-max(a, 0.0) / scale), eb = exp(-max(b, 0.0) / scale), rise = abs(a - b);
  return rise < 0.05 ? km * (ea + eb) / 2.0 : km * scale * abs(ea - eb) / rise;
}
/** Share of light that survives the way to a point. */
vec3 through(float km, float h) { return exp(-(along(AIR_KM, uAlt, h, km) * AIR + along(HAZE_KM, uAlt, h, km) * HAZE)); }
/** Color of air so thick that nothing shows through. */
vec3 air(float mu) {
  float g = 0.74;
  float forward = min(9.0, (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  return uSource * 0.75 * (1.0 + mu * mu) + uGlow * forward + uFill;
}
`;

const PATTERNS = `
uniform sampler2D uHeaped, uStreaks;
uniform vec2 uPattern[${PATTERN_KM.length}];  // where the aircraft is within each pattern
uniform float uMapKm;            // km per radian on the web map, where shapes have their true size
const float P_KM[${PATTERN_KM.length}] = float[](${PATTERN_KM.map(f).join(", ")});
float heaped(int i, vec2 rel) { return texture(uHeaped, uPattern[i] + rel * uMapKm / P_KM[i]).r; }
float heaped0(int i, vec2 rel, vec2 add) { return textureLod(uHeaped, uPattern[i] + rel * uMapKm / P_KM[i] + add, 0.0).r; }
uniform sampler2D uCover;        // cloud cover of each layer around the aircraft
uniform float uCoverSpan;        // radians across
vec3 cover(vec2 rel) { return textureLod(uCover, rel / uCoverSpan + 0.5, 0.0).rgb; }
`;

const GROUND = `
uniform sampler2DArray uHeights;
uniform int uFinest;             // levels below this one are not in use
uniform ivec2 uFirst[${LEVELS}];     // where each level's first point is stored
uniform vec3 uPlace[${LEVELS}];      // first point from the aircraft, and the step, in radians on the web map
vec2 point(int k, ivec2 i) { return texelFetch(uHeights, ivec3((uFirst[k] + clamp(i, 0, ${STORED - 1})) & ${STORED - 1}, k), 0).rg; }
vec2 between(int k, vec2 at) {
  ivec2 i = ivec2(floor(at));
  vec2 t = at - vec2(i);
  return mix(mix(point(k, i), point(k, i + ivec2(1, 0)), t.x), mix(point(k, i + ivec2(0, 1)), point(k, i + ivec2(1, 1)), t.x), t.y);
}
/** Grid position of a place. Rows run south. */
vec2 gridAt(int k, vec2 rel) { return vec2(rel.x - uPlace[k].x, uPlace[k].y - rel.y) / uPlace[k].z; }
/** 0 inside a level, rising to 1 at its edge, where it must match the next one. */
float edge(vec2 at) { vec2 a = abs(at - ${f(CELLS / 2)}) / ${f(CELLS / 2)}; return smoothstep(0.74, 0.97, max(a.x, a.y)); }
vec2 ground(int k, vec2 at, vec2 rel) {
  vec2 h = between(k, at);
  float m = k < ${LEVELS - 1} ? edge(at) : 0.0;
  return m > 0.0 ? mix(h, between(k + 1, gridAt(k + 1, rel)), m) : h;
}
/** East, north and distance along the ground, in km, of a place given in radians on the web map. */
vec3 flat3(vec2 rel) {
  float p2 = uAt.z + rel.y, c1 = uAt.y, c2 = 1.0 / cosh(p2), half_ = sin(rel.x / 2.0);
  float e = c2 * sin(rel.x);
  float n = 2.0 * cosh(uAt.z + rel.y / 2.0) * sinh(rel.y / 2.0) * c1 * c2 + uAt.x * c2 * 2.0 * half_ * half_;
  float s = length(vec2(e, n));
  float d = R * asin(min(s, 1.0));
  return s < 1e-9 ? vec3(0.0) : vec3(vec2(e, n) / s * d, d);
}
`;

export const GROUND_VERTEX = `${COMMON}${GROUND}
layout(location = 0) in vec2 aCell;
layout(location = 1) in vec3 aPatch;
uniform mat4 uView;
out vec2 vRel;
out vec3 vPos;
out float vHeight;
flat out int vLevel;
void main() {
  int k = int(aPatch.z);
  vec2 at = aCell + aPatch.xy;
  vec2 rel = uPlace[k].xy + vec2(at.x, -at.y) * uPlace[k].z;
  float h = ground(k, at, rel).x;
  vec3 p = flat3(rel);
  vPos = vec3(p.xy, h - uAlt - p.z * p.z / BEND);
  vRel = rel;
  vHeight = h;
  vLevel = k;
  gl_Position = uView * vec4(vPos, 1.0);
}`;

export const GROUND_FRAGMENT = `${COMMON}${PATTERNS}${GROUND}
in vec2 vRel;
in vec3 vPos;
in float vHeight;
flat in int vLevel;
uniform sampler2D uCoarse, uFine;
uniform sampler2DArray uNear, uSharp;
uniform vec4 uSharpAt[${SHARP_COUNT}];           // position in each sharp square, its scale, and how far it has faded in
uniform vec3 uCoarseAt, uFineAt;   // position in the tile mosaic, and its scale
uniform vec3 uNearAt[2];           // position in each airport's square, and its scale; a scale of 0 means none
uniform sampler2D uFineShare;      // how far each fine tile has faded in
uniform float uLowBase;            // km above sea level
uniform float uClouds;
out vec4 color;

vec3 landColor(float km) {
  float e = km * 1000.0 + max(0.0, degrees(asin(tanh(abs(uAt.z + vRel.y)))) - 45.0) * 70.0;
  vec3 c = mix(vec3(88, 116, 78), vec3(128, 138, 92), clamp(e / 400.0, 0.0, 1.0));
  c = mix(c, vec3(158, 146, 106), clamp((e - 400.0) / 800.0, 0.0, 1.0));
  c = mix(c, vec3(138, 120, 98), clamp((e - 1200.0) / 1000.0, 0.0, 1.0));
  c = mix(c, vec3(168, 158, 146), clamp((e - 2200.0) / 1000.0, 0.0, 1.0));
  return mix(c, vec3(244, 246, 248), clamp((e - 3200.0) / 1000.0, 0.0, 1.0)) / 255.0;
}
/** Display value of a satellite pixel to the share of light it reflects. Undoes the curve in build_satellite.py. */
vec3 reflected(vec3 c) { vec3 x = pow(c, vec3(1.7)); return x / (1.0 - 0.25 * x) / 3.0; }

void main() {
  // The next finer level covers the middle.
  if (vLevel > uFinest) {
    vec2 a = gridAt(vLevel - 1, vRel);
    if (all(greaterThan(a, vec2(0.0))) && all(lessThan(a, vec2(${f(CELLS)})))) discard;
  }
  float km = length(vPos), flatKm = length(vPos.xy);
  vec3 view = vPos / km;
  vec2 down = vec2(1.0, -1.0);

  // Ground color: the sharpest image there is. Each holds how much of the pixel it knows in its alpha.
  vec4 c = texture(uCoarse, uCoarseAt.xy + vRel * down * uCoarseAt.z);
  vec2 fineUv = uFineAt.xy + vRel * down * uFineAt.z;
  vec4 s = texture(uFine, fineUv) * texture(uFineShare, fineUv).r;
  c = s + c * (1.0 - s.a);
  for (int i = 0; i < 2; i++) {
    vec2 uv = uNearAt[i].xy + vRel * down * uNearAt[i].z;
    vec4 n = texture(uNear, vec3(uv, float(i)));
    vec2 side = min(uv, 1.0 - uv);
    n *= uNearAt[i].z > 0.0 ? smoothstep(0.0, 0.06, min(side.x, side.y)) : 0.0;
    c = n + c * (1.0 - n.a);
  }
  for (int i = 0; i < ${SHARP_COUNT}; i++) {
    vec2 uv = uSharpAt[i].xy + vRel * down * uSharpAt[i].z;
    vec4 n = texture(uSharp, vec3(uv, float(i)));
    vec2 side = min(uv, 1.0 - uv);
    n *= uSharpAt[i].w * smoothstep(0.0, 0.08, min(side.x, side.y));
    c = n + c * (1.0 - n.a);
  }
  float known = c.a;
  vec3 photo = c.rgb / max(known, 0.001);

  vec2 at = gridAt(vLevel, vRel);
  float kmPerStep = uPlace[vLevel].z * R / cosh(uAt.z + vRel.y);
  vec2 here = ground(vLevel, at, vRel);
  float sea = smoothstep(0.35, 0.65, here.y);
  float blue = smoothstep(1.45, 2.1, photo.b / max(0.004, photo.r)) * smoothstep(0.95, 1.12, photo.b / max(0.004, photo.g));
  float water = mix(sea, blue, known);
  vec3 base = reflected(mix(landColor(here.x), photo, known));
  base = max(vec3(0.0), mix(vec3(dot(base, vec3(0.3333))), base, 1.02)) * 1.25;

  // Slope of the ground. The images already hold some shading, so slopes count for a little less than they are.
  float w = max(1.0, flatKm * 0.0012 / kmPerStep);
  float east = ground(vLevel, at + vec2(w, 0), vRel + vec2(w, 0) * uPlace[vLevel].z).x - ground(vLevel, at - vec2(w, 0), vRel - vec2(w, 0) * uPlace[vLevel].z).x;
  float north = ground(vLevel, at - vec2(0, w), vRel + vec2(0, w) * uPlace[vLevel].z).x - ground(vLevel, at + vec2(0, w), vRel - vec2(0, w) * uPlace[vLevel].z).x;
  vec2 slope = vec2(east, north) / (2.0 * w * kmPerStep) * mix(1.0, 0.8, known);
  float facing = clamp(dot(normalize(vec3(-slope, 1.0)), uSun), 0.0, 1.0);

  // Detail finer than the images, so near ground is not a smear. Invented, and faint.
  vec2 px = fwidth(vRel) * uMapKm;
  float size = sqrt(max(px.x * px.y, 1e-9)) + 1e-5;
  float grain = 1.0 + 0.5 * (1.0 - smoothstep(0.02, 0.16, size)) * (heaped(8, vRel) - 0.5)
    + 0.34 * (1.0 - smoothstep(0.004, 0.03, size)) * (heaped(9, vRel) - 0.5)
    + 0.5 * (1.0 - smoothstep(0.002, 0.012, size)) * (heaped(10, vRel) - 0.5);

  float shade = 1.0;
  if (uClouds > 0.0 && uSun.z > 0.05) {
    vec2 to = uSun.xy * max(0.0, uLowBase + 0.4 - here.x) / max(0.12, uSun.z) / uMapKm;
    float n = heaped0(0, vRel + to, vec2(0.0)), cov = cover(vRel).r;
    shade = 1.0 - 0.62 * uClouds * (1.0 - smoothstep(cov - 0.05, cov + 0.03, n));
  }
  vec3 lit = base * mix(grain, 1.0, water) * (uSunLight * facing * shade + uSkyLight) / 0.62;

  // Water mirrors the sky at low angles, and the sun where the angle is right.
  float graze = pow(1.0 - clamp(-view.z, 0.0, 1.0), 5.0);
  float ripple = 0.86 + 0.28 * heaped(11, vRel * vec2(1.0, 2.3));
  vec3 mirror = normalize(vec3(view.xy, -view.z) * vec3(1.0, 1.0, 1.0));
  float glint = exp(-pow(degrees(acos(clamp(dot(mirror, uSun), -1.0, 1.0))), 2.0) / 130.0) * smoothstep(0.0, 0.08, uSun.z);
  vec3 deep = mix(vec3(0.012, 0.035, 0.05), base * 0.55, known) * (uSunLight * max(0.0, uSun.z) * shade + uSkyLight) / 0.62;
  vec3 wet = deep + (0.03 + 0.6 * graze) * uSkyLight * 2.2 * ripple + glint * uSunLight * 0.5 * ripple * shade;
  lit = mix(lit, wet, water);

  vec3 t = through(km, vHeight);
  color = vec4(lit * t + air(dot(view, uSun)) * (1.0 - t), km);
}`;

export const BOX_VERTEX = `${COMMON}${GROUND}
layout(location = 0) in vec3 aCorner;    // -1 to 1 across, 0 to 1 up
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aWhere;     // from the middle of its group, in radians on the web map
layout(location = 3) in vec4 aShape;     // half length and half width in km, direction of the length, seed
layout(location = 4) in vec3 aHeights;   // bottom and top above the ground in km, and how far the top narrows
uniform mat4 uView;
uniform vec2 uGroup;
out vec3 vPos;
out vec3 vNormal;
out vec3 vWall;                          // across and up in meters, and the seed
out float vHeight;
void main() {
  vec2 rel = uGroup + aWhere;
  vec3 p = flat3(rel);
  float h = 0.0;
  for (int k = uFinest; k < ${LEVELS}; k++) {
    vec2 at = gridAt(k, rel);
    if (all(greaterThan(at, vec2(1.0))) && all(lessThan(at, vec2(${f(CELLS - 1)})))) { h = ground(k, at, rel).x; break; }
  }
  float s = sin(aShape.z), c = cos(aShape.z);
  vec2 size = aShape.xy * mix(1.0, aHeights.z, aCorner.z);
  vec2 along_ = vec2(s, c) * aCorner.y * size.x, across_ = vec2(c, -s) * aCorner.x * size.y;
  vec2 flat_ = p.xy + along_ + across_;
  // Sink the foot a little, so that sloping ground leaves no gap.
  float up = h + (aCorner.z > 0.5 ? aHeights.y : aHeights.x > 0.0 ? aHeights.x : -0.02);
  vPos = vec3(flat_, up - uAlt - p.z * p.z / BEND);
  vNormal = vec3(vec2(c, -s) * aNormal.x + vec2(s, c) * aNormal.y, aNormal.z);
  vWall = vec3((abs(aNormal.x) > 0.5 ? aCorner.y * aShape.x : aCorner.x * aShape.y) * 1000.0, (up - h) * 1000.0, aShape.w);
  vHeight = up;
  gl_Position = uView * vec4(vPos, 1.0);
}`;

export const BOX_FRAGMENT = `${COMMON}
in vec3 vPos;
in vec3 vNormal;
in vec3 vWall;
in float vHeight;
uniform float uNight;
out vec4 color;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  float km = length(vPos);
  vec3 view = vPos / km, n = normalize(vNormal);
  float seed = vWall.z;
  // Negative seeds mark landmarks with a known color: -1 iron, -2 red-orange paint, -3 pale stone.
  vec3 stone = seed < -2.5 ? vec3(0.62, 0.53, 0.4) : seed < -1.5 ? vec3(0.5, 0.11, 0.05) : seed < 0.0 ? vec3(0.2, 0.15, 0.11)
    : seed < 0.45 ? mix(vec3(0.25, 0.245, 0.235), vec3(0.4, 0.375, 0.34), seed / 0.45)
    : seed < 0.75 ? mix(vec3(0.13, 0.145, 0.16), vec3(0.22, 0.235, 0.25), (seed - 0.45) / 0.3) : mix(vec3(0.24, 0.19, 0.16), vec3(0.34, 0.3, 0.27), (seed - 0.75) / 0.25);
  vec2 cell = vec2(vWall.x / 3.2, vWall.y / 3.8);
  float px = max(fwidth(cell.x), fwidth(cell.y));
  float near = (1.0 - smoothstep(0.25, 0.8, px)) * (abs(n.z) < 0.5 && seed >= 0.0 ? 1.0 : 0.0);
  vec2 q = fract(cell);
  float glass = step(0.22, q.x) * step(q.x, 0.82) * step(0.25, q.y) * step(q.y, 0.8);
  vec3 base = mix(stone, mix(stone * 1.15, vec3(0.09, 0.12, 0.15), glass), near);
  if (n.z > 0.5) base = stone * 0.85 + 0.05;
  float facing = clamp(dot(n, uSun), 0.0, 1.0);
  float open = mix(0.5, 1.0, clamp(vWall.y / 60.0, 0.0, 1.0)) * (0.65 + 0.35 * n.z);
  vec3 lit = base * (uSunLight * facing + uSkyLight * open) / 0.62;
  // Glass towers mirror some sky.
  if (seed >= 0.45 && seed < 0.75 && n.z < 0.5) lit += 0.14 * uSkyLight;
  if (uNight > 0.0 && seed >= 0.0 && n.z < 0.5) {
    float on = step(0.62, hash(floor(cell) + seed * 91.0));
    lit += uNight * vec3(1.0, 0.74, 0.42) * mix(0.085, 0.42 * on * glass, near);
  }
  vec3 t = through(km, vHeight);
  color = vec4(lit * t + air(dot(view, uSun)) * (1.0 - t), km);
}`;

export const LIGHT_VERTEX = `${COMMON}${GROUND}
layout(location = 0) in vec3 aLight;      // from the middle of the city, in radians on the web map, and a random share
uniform mat4 uView;
uniform vec2 uGroup;
uniform float uNight, uPixels;
out vec3 vColor;
void main() {
  vec2 rel = uGroup + aLight.xy;
  vec3 p = flat3(rel);
  float h = 0.0;
  for (int k = uFinest; k < ${LEVELS}; k++) {
    vec2 at = gridAt(k, rel);
    if (all(greaterThan(at, vec2(1.0))) && all(lessThan(at, vec2(${f(CELLS - 1)})))) { h = ground(k, at, rel).x; break; }
  }
  vec3 pos = vec3(p.xy, h + 0.012 - uAlt - p.z * p.z / BEND);
  float km = length(pos);
  gl_Position = uView * vec4(pos, 1.0);
  gl_Position.z -= 0.0006 * gl_Position.w;
  // One light fills a pixel or two near by. Far away, many share a pixel and each adds less.
  gl_PointSize = clamp(0.02 / km * uPixels, 1.0, 3.5);
  float u = aLight.z;
  vec3 tint = mix(vec3(1.0, 0.6, 0.26), vec3(1.0, 0.86, 0.66), fract(u * 7.0));
  vColor = tint * uNight * clamp(10.0 / km, 0.05, 0.8) * (0.35 + u) * through(km, h);
}`;
export const LIGHT_FRAGMENT = `#version 300 es
precision highp float;
in vec3 vColor;
out vec4 color;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  color = vec4(vColor * (1.0 - smoothstep(0.5, 1.0, d) * 0.7), 0.0);
}`;

export const SCREEN_VERTEX = `#version 300 es
out vec2 vAt;
void main() {
  vAt = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  gl_Position = vec4(vAt, 0.0, 1.0);
}`;

/** Sky, sun and clouds over the drawn ground, then light to display color. */
export const SKY_FRAGMENT = `${COMMON}${PATTERNS}
in vec2 vAt;
uniform sampler2D uGround;               // light, and distance in km; 0 where there is only sky
uniform vec3 uRight, uUp, uInto;         // the first two scaled to the edges of the picture
uniform float uClouds, uGroundKm, uExposure, uDip, uSteps;
out vec4 color;

vec3 throughSky(float deg) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 2; i++) {
    float scale = i == 0 ? AIR_KM : HAZE_KM;
    float here = exp(-uAlt / scale) * scale;
    float cap = sqrt(3.14159 * R / (2.0 * scale));
    float e = abs(deg);
    float mass = min(36.0, 1.0 / (sin(radians(e)) + 0.50572 * pow(e + 6.07995, -1.6364)));
    float amount = here * min(cap, mass);
    if (deg < 0.0) {
      float lowest = uAlt - R * (1.0 - cos(radians(deg)));
      amount = max(0.0, 2.0 * cap * scale * exp(-max(0.0, lowest) / scale) - amount);
    }
    sum += amount * (i == 0 ? AIR : vec3(HAZE));
  }
  return exp(-sum);
}

vec2 uDir;     // compass direction of this pixel, east and north
float uSlope;  // fall per km
/** Place on the web map, from the aircraft, a distance away along this pixel's direction. */
vec2 exactAt(float d) {
  float a = d / R, s = sin(a), h = 2.0 * sin(a / 2.0) * sin(a / 2.0);
  float rise = uAt.y * s * uDir.y - uAt.x * h;
  float s2 = clamp(uAt.x + rise, -0.9999, 0.9999);
  return vec2(atan(uDir.x * s, uAt.y * (1.0 - h) - uAt.x * s * uDir.y), atanh(clamp(rise / (1.0 - uAt.x * s2), -0.99999, 0.99999)));
}
// Positions bend very little along a sight line, so three exact ones are enough for a stretch of it.
vec2 q0, q1, q2; float qFrom, qSpan;
void stretch(float a, float b) { qFrom = a; qSpan = max(b - a, 0.001); q0 = exactAt(a); q1 = exactAt((a + b) / 2.0); q2 = exactAt(b); }
vec2 placeAt(float d) {
  float t = (d - qFrom) / qSpan;
  return q0 * (2.0 * t - 1.0) * (t - 1.0) + q1 * 4.0 * t * (1.0 - t) + q2 * t * (2.0 * t - 1.0);
}
float heightAt(float d) { return uAlt - d * uSlope + d * d / BEND; }
/** Distance at which the sight line meets a height, or a very large number. */
float meets(float height) {
  float drop_ = uAlt - height, root = BEND * BEND * uSlope * uSlope / 4.0 - BEND * drop_;
  if (root < 0.0) return 1e9;
  float d = drop_ > 0.0 ? BEND * uSlope / 2.0 - sqrt(root) : BEND * uSlope / 2.0 + sqrt(root);
  return d > 0.0 ? d : 1e9;
}

/** Rounded shapes that vary in all three directions: slices of the pattern taken at unrelated places, blended by height. */
float lump(int p, vec2 rel, float h, float slice) {
  float at = h / slice, i = floor(at);
  return mix(heaped0(p, rel, i * vec2(0.3819, 0.7236)), heaped0(p, rel, (i + 1.0) * vec2(0.3819, 0.7236)), at - i);
}
/** Height of a cloud's top above its base. */
float cloudTop(int layer, float thick, float c, vec2 rel, float h) {
  float s = heaped0(layer, rel, vec2(0.0));
  if (s > c + 0.06) return 0.0;
  float lumps = lump(4 + layer, rel, h, 0.22) - 0.5 + 0.5 * (lump(6 + layer, rel, h, 0.09) - 0.5);
  float room = c - s - lumps * 0.12 * min(1.0, 3.0 * (1.0 - c) + 0.15);
  // Wide clouds grow tall, small ones stay flat.
  return room <= 0.0 ? 0.0 : thick * min(1.0, 0.1 + 1.5 * pow(room, 0.75)) * (1.0 - 0.35 * lumps);
}
float inside(int layer, float base, float thick, float c, float d, out vec2 rel) {
  float h = heightAt(d);
  rel = placeAt(d);
  return h < base ? 0.0 : base + cloudTop(layer, thick, c, rel, h) - h;
}

/** Clouds with depth: find where the sight line first enters one, then collect cloud in short steps from there. */
vec3 heap(vec3 light, int layer, vec2 shape, float dense, float reach, float mu) {
  float base = uGroundKm + shape.x, thick = shape.y, top = base + thick;
  float toTop = meets(top), toBase = meets(base), from, to;
  if (uAlt > top) { from = toTop; to = toBase > 1e8 ? toTop + 80.0 : toBase; }
  else if (uAlt < base) { from = toBase; to = toTop; }
  else { from = 0.0; to = min(toTop, toBase); }
  // Leave some clear air in front of the window, or a flight through cloud would show nothing at all.
  from = max(from, 2.5);
  to = min(min(to, from + 70.0), min(330.0, reach));
  if (to <= from) return light;
  stretch(from, to);
  float c = cover(placeAt(from))[layer];
  if (c < 0.03) return light;
  vec2 rel;
  // Steps start at a slightly different place in each pixel, or their edges would show as lines.
  float shift = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float count = layer == 0 ? uSteps : uSteps * 0.5, out_ = from, d = -1.0;
  for (float i = 0.0; i <= count; i++) {
    float t = from + (to - from) * pow(max(0.0, i - shift * 0.9) / count, 1.6);
    if (inside(layer, base, thick, c, t, rel) > 0.0) { d = t; break; }
    out_ = t;
  }
  if (d < 0.0) return light;
  if (d > from) for (int i = 0; i < 5; i++) {
    float half_ = (out_ + d) / 2.0;
    if (inside(layer, base, thick, c, half_, rel) > 0.0) d = half_; else out_ = half_;
  }
  float clear = 1.0, bright = 0.0, ambient = 0.0, where = 0.0, stride = clamp(d * 0.004, 0.03, 0.3);
  for (int i = 0; i < 22 && clear > 0.03 && d < to; i++, d += stride, stride *= 1.25) {
    float in_ = inside(layer, base, thick, c, d, rel);
    if (in_ <= 0.0) continue;
    float h = heightAt(d);
    float a = 1.0 - exp(-min(1.0, in_ / 0.16) * min(1.0, (h - base) / 0.12 + 0.08) * dense * stride);
    // How much cloud lies toward the sun decides how bright this bit is.
    float over = 0.0;
    for (int j = 0; j < 2; j++) {
      float r = j == 0 ? 0.18 : 0.55, higher = h + r * max(0.12, uSun.z);
      over += max(0.0, base + cloudTop(layer, thick, c, rel + r * uSun.xy / uMapKm, higher) - higher);
    }
    bright += clear * a * (0.1 + 0.9 * exp(-2.4 * over));
    ambient += clear * a * (0.3 + 0.7 * clamp((h - base) / thick * 1.5, 0.0, 1.0));
    where += clear * a * d;
    clear *= 1.0 - a;
  }
  float a = 1.0 - clear;
  if (a < 0.004) return light;
  float km = where / a;
  vec3 t = through(km, (base + top) / 2.0);
  vec3 lit = 0.31 * uSunLight * (0.35 + 0.65 * smoothstep(-0.05, 0.4, uSun.z)) * (bright / a) + uSkyLight * (ambient / a);
  return mix(light, lit * t + air(mu) * (1.0 - t), a * (1.0 - smoothstep(230.0, 330.0, km)));
}

/** Thin high cloud, drawn as one sheet. */
vec3 veil(vec3 light, float reach, float mu, float flatMu) {
  float height = uGroundKm + ${f(CLOUD.high)};
  float d = meets(height);
  float gap = smoothstep(0.1, 0.5, abs(height - uAlt));
  if (gap == 0.0 || d > 495.0 || d > reach) return light;
  vec2 rel = exactAt(d);
  float c = cover(rel).b;
  if (c < 0.02) return light;
  float n = textureLod(uStreaks, uPattern[2] + rel * uMapKm / P_KM[2], 0.0).r;
  float wisps = textureLod(uStreaks, uPattern[3] + rel * uMapKm / P_KM[3], 0.0).r;
  // The sheet is thin, so it hides more the longer the way through it.
  float a = (1.0 - exp(-(0.3 - 0.26 * wisps) / max(0.12, abs(sin(atan(uSlope)))))) * 0.8 * gap * (1.0 - smoothstep(264.0, 495.0, d))
    * smoothstep(0.0, 0.5, (c + 0.08 - n) / max(0.15, c));
  vec3 t = through(d, height);
  vec3 lit = 0.3 * uSunLight * (0.6 + 0.4 * max(0.0, flatMu)) + 1.05 * uSkyLight;
  return mix(light, lit * t + air(mu) * (1.0 - t), a);
}

void main() {
  vec3 view = normalize(uInto + vAt.x * uRight + vAt.y * uUp);
  vec4 g = texelFetch(uGround, ivec2(gl_FragCoord.xy), 0);
  float mu = dot(view, uSun), level = length(view.xy), up = degrees(asin(view.z));
  uDir = view.xy / level;
  uSlope = -view.z / level;
  vec3 light;
  float reach = 1e9;
  if (g.a > 0.0) { light = g.rgb; reach = g.a * level; }
  else {
    vec3 t = throughSky(max(up, -uDip));
    light = air(mu) * (1.0 - t);
    float off = degrees(acos(clamp(mu, -1.0, 1.0)));
    float seen = smoothstep(-uDip - 0.3, -uDip + 0.1, up);
    light += (14.0 * (1.0 - smoothstep(0.25, 0.5, off)) * seen + 0.9 * exp(-off * 1.1)) * t * vec3(1.0, 0.92, 0.78) * step(-uDip - 1.0, degrees(asin(uSun.z)));
  }
  if (uClouds > 0.0) {
    float flatMu = dot(uDir, normalize(uSun.xy + 1e-6));
    vec2 low = vec2(${CLOUD.low.map(f).join(", ")}), mid = vec2(${CLOUD.mid.map(f).join(", ")});
    vec3 clear = light;
    // Farther layers first.
    bool overMid = uAlt > uGroundKm + mid.x, overHigh = uAlt > uGroundKm + ${f(CLOUD.high)};
    if (!overHigh) light = veil(light, reach, mu, flatMu);
    if (!overMid) light = heap(light, 1, mid, 3.2, reach, mu);
    light = heap(light, 0, low, 9.0, reach, mu);
    if (overMid) light = heap(light, 1, mid, 3.2, reach, mu);
    if (overHigh) light = veil(light, reach, mu, flatMu);
    light = mix(clear, light, uClouds);
  }
  // Film-like response, and a trace of noise so that smooth skies show no bands.
  vec3 shown = pow(1.0 - exp(-light * uExposure), vec3(1.0 / 2.2));
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  color = vec4(shown + noise / 255.0, 1.0);
}`;
