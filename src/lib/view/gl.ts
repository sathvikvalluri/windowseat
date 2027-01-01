import {
  type CloudNormals, type Landmark, type TrajectorySample, EARTH_RADIUS_KM, clamp, destination, distanceKm, horizonDipDeg, norm180,
  smoothstep, sunPosition, toDeg, toRad,
} from "@/engine";
import { Atmosphere } from "./atmosphere";
import { BOX_FLOATS, type BoxGroup, cellsNear } from "./buildings";
import { type Camera, axes } from "./camera";
import { patterns } from "./cloud-field";
import { Colors, SHARP_COUNT, type LoadImage } from "./colors";
import { CELLS, Heights, LEVELS, STORED, finestLevel } from "./heights";
import type { SatelliteIndex } from "./satellite";
import {
  BOX_FRAGMENT, BOX_VERTEX, CLOUD, GROUND_FRAGMENT, GROUND_VERTEX, LIGHT_FRAGMENT, LIGHT_VERTEX, PATTERN_KM, SCREEN_VERTEX, SKY_FRAGMENT,
} from "./shaders";
import type { DetailTerrain } from "./terrain-tiles";

export interface Picture {
  state: TrajectorySample;
  camera: Camera;
  epochMs: number;
  /** Typical cloud, or null for clear skies. */
  clouds: CloudNormals | null;
  /** Latitude at which invented shapes have their true size. Keep it for a whole flight, so they stay in place. */
  shapesLat: number;
  width: number;
  height: number;
  /** The flight is moving, so cloud edges may be a little rougher. */
  playing: boolean;
}

const FAR_KM = 430;
/** Squares along each side of a patch. Patches out of sight are not drawn. */
const PATCH = 18;
const mercator = (lat: number) => Math.asinh(Math.tan(toRad(clamp(lat, -85, 85))));

type Uniform = number | readonly number[] | Float32Array | Int32Array;
/** A compiled program whose inputs are set by name. */
class Program {
  readonly id: WebGLProgram;
  private readonly at = new Map<string, { where: WebGLUniformLocation; type: number }>();
  constructor(private readonly gl: WebGL2RenderingContext, vertex: string, fragment: string) {
    this.id = gl.createProgram()!;
    const shaders = ([[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const).map(([type, source]) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(this.id, s);
      return s;
    });
    gl.linkProgram(this.id);
    if (!gl.getProgramParameter(this.id, gl.LINK_STATUS)) {
      throw new Error(`Window view: ${shaders.map((s) => gl.getShaderInfoLog(s)).join(" ") || gl.getProgramInfoLog(this.id)}`);
    }
    for (let i = gl.getProgramParameter(this.id, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) {
      const u = gl.getActiveUniform(this.id, i)!;
      this.at.set(u.name.replace("[0]", ""), { where: gl.getUniformLocation(this.id, u.name)!, type: u.type });
    }
  }
  /** Names the program does not use are skipped, so shared inputs can be set on every program. */
  set(values: Record<string, Uniform>) {
    const { gl } = this;
    gl.useProgram(this.id);
    for (const [name, value] of Object.entries(values)) {
      const u = this.at.get(name);
      if (!u) continue;
      const v = typeof value === "number" ? [value] : value;
      if (u.type === gl.FLOAT) gl.uniform1fv(u.where, v);
      else if (u.type === gl.FLOAT_VEC2) gl.uniform2fv(u.where, v);
      else if (u.type === gl.FLOAT_VEC3) gl.uniform3fv(u.where, v);
      else if (u.type === gl.FLOAT_VEC4) gl.uniform4fv(u.where, v);
      else if (u.type === gl.FLOAT_MAT4) gl.uniformMatrix4fv(u.where, false, v);
      else if (u.type === gl.INT_VEC2) gl.uniform2iv(u.where, v);
      else gl.uniform1iv(u.where, v); // whole numbers and textures
    }
  }
}

/** Texture units. */
const UNITS = { uHeights: 0, uCoarse: 1, uFine: 2, uNear: 3, uFineShare: 4, uHeaped: 5, uStreaks: 6, uCover: 7, uGround: 8, uSharp: 9 };
const COVER = 24;

/** Draws the window views on the graphics card. */
export class ViewRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly programs: Record<"ground" | "box" | "light" | "sky", Program>;
  private readonly textures: Record<"heights" | "heaped" | "streaks" | "cover" | "target", WebGLTexture>;
  private readonly patchArray: WebGLVertexArrayObject;
  private readonly patches: WebGLBuffer;
  private readonly patchList = new Float32Array(LEVELS * (CELLS / PATCH) ** 2 * 3);
  private patchPoints = 0;
  private readonly corners: WebGLBuffer;
  private readonly frame: WebGLFramebuffer;
  private readonly depth: WebGLRenderbuffer;
  private size = [0, 0];
  private terrain: DetailTerrain | null = null;
  private heights: Heights | null = null;
  private colors: Colors | null = null;
  private cities: Landmark[] = [];
  private readonly lights = new Map<number, { vao: WebGLVertexArrayObject; count: number }>();
  private cells = new Set<string>();
  private loadBoxes: ((cell: string) => Promise<BoxGroup>) | null = null;
  private readonly boxes = new Map<string, { vao: WebGLVertexArrayObject; buffer: WebGLBuffer; group: BoxGroup } | null>();
  private readonly coverBytes = new Uint8Array(COVER * COVER * 4);

  /** `changed` is called when something has loaded that would change the picture. */
  constructor(canvas: OffscreenCanvas | HTMLCanvasElement, private readonly changed: () => void) {
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: false, powerPreference: "high-performance" }) as WebGL2RenderingContext | null;
    if (!gl || !(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"))) throw new Error("Window views need WebGL 2");
    this.gl = gl;
    gl.getExtension("EXT_color_buffer_half_float");
    this.programs = {
      ground: new Program(gl, GROUND_VERTEX, GROUND_FRAGMENT), box: new Program(gl, BOX_VERTEX, BOX_FRAGMENT),
      light: new Program(gl, LIGHT_VERTEX, LIGHT_FRAGMENT), sky: new Program(gl, SCREEN_VERTEX, SKY_FRAGMENT),
    };
    const texture = (target: number, filter: number, wrap: number) => {
      const t = gl.createTexture()!;
      gl.bindTexture(target, t);
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
      return t;
    };
    const heights = texture(gl.TEXTURE_2D_ARRAY, gl.NEAREST, gl.CLAMP_TO_EDGE);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RG32F, STORED, STORED, LEVELS);
    const pattern = (values: Float32Array) => {
      const t = texture(gl.TEXTURE_2D, gl.LINEAR, gl.REPEAT);
      const side = Math.sqrt(values.length);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, side, side, 0, gl.RED, gl.FLOAT, values);
      // Coarser copies need a format that can be drawn to, which a few devices lack for this one.
      if (gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float")) gl.generateMipmap(gl.TEXTURE_2D);
      return t;
    };
    const { heaped, streaks } = patterns();
    this.textures = {
      heights, heaped: pattern(heaped), streaks: pattern(streaks),
      cover: texture(gl.TEXTURE_2D, gl.LINEAR, gl.CLAMP_TO_EDGE), target: texture(gl.TEXTURE_2D, gl.NEAREST, gl.CLAMP_TO_EDGE),
    };
    this.frame = gl.createFramebuffer()!;
    this.depth = gl.createRenderbuffer()!;

    // One patch of the ground grid, drawn many times at different places and sizes.
    const cells: number[] = [];
    for (let y = 0; y < PATCH; y++) for (let x = 0; x < PATCH; x++) cells.push(x, y, x, y + 1, x + 1, y, x + 1, y, x, y + 1, x + 1, y + 1);
    this.patchPoints = cells.length / 2;
    this.patchArray = gl.createVertexArray()!;
    gl.bindVertexArray(this.patchArray);
    this.attribute(this.buffer(new Float32Array(cells)), 0, 2, 2, 0);
    this.patches = this.buffer(this.patchList);
    this.attribute(this.patches, 1, 3, 3, 0, 1);

    // A box without its floor: corner and direction of each face.
    const box: number[] = [];
    const face = (n: number[], a: number[], b: number[], c: number[], d: number[]) => { for (const p of [a, b, c, c, b, d]) box.push(...p, ...n); };
    for (const s of [-1, 1]) {
      face([s, 0, 0], [s, -1, 0], [s, 1, 0], [s, -1, 1], [s, 1, 1]);
      face([0, s, 0], [-1, s, 0], [1, s, 0], [-1, s, 1], [1, s, 1]);
    }
    face([0, 0, 1], [-1, -1, 1], [1, -1, 1], [-1, 1, 1], [1, 1, 1]);
    this.corners = this.buffer(new Float32Array(box));
  }

  setTerrain(terrain: DetailTerrain) { this.terrain = terrain; this.heights = new Heights(terrain); }
  heightLoaded(zoom: number, x: number, y: number) { this.heights?.tileLoaded(zoom, x, y); }
  setSatellite(index: SatelliteIndex, load: LoadImage) { this.colors = new Colors(this.gl, index, load, this.changed); }
  setCities(cities: Landmark[]) { this.cities = cities; }
  setBuildings(cells: string[], load: (cell: string) => Promise<BoxGroup>) { this.cells = new Set(cells); this.loadBoxes = load; }

  private buffer(data: Float32Array): WebGLBuffer {
    const b = this.gl.createBuffer()!;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, b);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, data, this.gl.STATIC_DRAW);
    return b;
  }
  private attribute(buffer: WebGLBuffer, index: number, size: number, stride: number, offset: number, each = 0) {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride * 4, offset * 4);
    gl.vertexAttribDivisor(index, each);
  }

  /** Wait for the graphics card, so that the time a picture takes can be measured. */
  finish() { this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, this.coverBytes); }

  /** Fetch what the next pictures need. */
  prepare(at: TrajectorySample, airports: Parameters<Colors["airports"]>[0]) {
    void this.terrain?.request(at);
    this.colors?.airports(airports);
    this.colors?.places(at);
    if (!this.loadBoxes) return;
    for (const cell of cellsNear(at, 75)) {
      if (!this.cells.has(cell) || this.boxes.has(cell)) continue;
      this.boxes.set(cell, null);
      this.loadBoxes(cell).then((group) => { this.addBoxes(cell, group); this.changed(); }, () => this.boxes.delete(cell));
    }
    for (const [cell, b] of this.boxes) {
      if (this.boxes.size <= 40) break;
      if (b) { this.gl.deleteVertexArray(b.vao); this.gl.deleteBuffer(b.buffer); }
      this.boxes.delete(cell);
    }
  }

  private addBoxes(cell: string, group: BoxGroup) {
    const { gl } = this;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    this.attribute(this.corners, 0, 3, 6, 0);
    this.attribute(this.corners, 1, 3, 6, 3);
    const buffer = this.buffer(group.boxes);
    this.attribute(buffer, 2, 2, BOX_FLOATS, 0, 1);
    this.attribute(buffer, 3, 4, BOX_FLOATS, 2, 1);
    this.attribute(buffer, 4, 3, BOX_FLOATS, 6, 1);
    this.boxes.set(cell, { vao, buffer, group });
  }

  /** Lights scattered over a city, denser toward the middle. Its place and size are real, the pattern is not. */
  private cityLights(city: Landmark) {
    const known = this.lights.get(city.id);
    if (known) return known;
    const { gl } = this;
    const p = city.points[0];
    const count = Math.round(clamp(city.extentKm * 130, 400, 5000));
    const list = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const u = Math.abs((Math.sin((i + 1) * 12.9898 + city.id * 78.233) * 43758.5453) % 1);
      const q = destination(p, i * 137.508, (city.extentKm / 1.5) * u ** 1.1);
      list.set([toRad(norm180(q.lon - p.lon)), mercator(q.lat) - mercator(p.lat), (i * 0.618034) % 1], i * 3);
    }
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    this.attribute(this.buffer(list), 0, 3, 3, 0);
    const made = { vao, count };
    this.lights.set(city.id, made);
    return made;
  }

  /** Draw one picture. Returns true while something is still fading in, so that another should follow. */
  draw(p: Picture): boolean {
    const { gl, heights, terrain } = this;
    if (!heights || !terrain) return false;
    const { state, camera, width, height } = p;
    const at = { lat: clamp(state.lat, -84.5, 84.5), lon: norm180(state.lon) };
    const now = performance.now();

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.textures.heights);
    const aboveKm = Math.max(0, state.altM - terrain.elevation(at.lat, at.lon)) / 1000;
    const finest = finestLevel(aboveKm, at.lat);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, STORED);
    for (const c of heights.update(at.lat, at.lon, finest)) {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, c.x, c.y, c.k, c.w, c.h, 1, gl.RG, gl.FLOAT, heights.data[c.k], (c.y * STORED + c.x) * 2);
    }
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    const coarse = this.colors?.coarse.update(at, now) ?? false;
    const fading = (this.colors?.fine.update(at, now) ?? false) || coarse || (this.colors?.sharpFading(now) ?? false);

    const groundM = terrain.elevation(at.lat, at.lon);
    const altM = Math.max(60, state.altM, groundM + 12);
    const sun = sunPosition(p.epochMs, state.lat, state.lon);
    const light = new Atmosphere(altM / 1000, sun.elevationDeg);
    const [se, sa] = [toRad(sun.elevationDeg), toRad(sun.azimuthDeg)];
    const mapKm = EARTH_RADIUS_KM * Math.max(0.2, Math.cos(toRad(p.shapesLat)));
    const [x, y] = [toRad(at.lon), mercator(at.lat)];
    const aspect = width / height;
    const { right, up, into } = axes(camera);
    const t = Math.tan(toRad(camera.fov / 2));
    const [near, far] = [0.02, 600];
    const a = (far + near) / (near - far);
    const view = [
      right[0] / t / aspect, up[0] / t, -a * into[0], into[0],
      right[1] / t / aspect, up[1] / t, -a * into[1], into[1],
      right[2] / t / aspect, up[2] / t, -a * into[2], into[2],
      0, 0, (2 * far * near) / (near - far), 0,
    ];
    const places = Array.from({ length: LEVELS }, (_, k) => heights.place(k, at.lat, at.lon));
    const night = 1 - smoothstep(-9, -3, sun.elevationDeg);
    const coverSpan = (2 * 470) / (EARTH_RADIUS_KM * Math.cos(toRad(at.lat)));
    if (p.clouds) this.updateCover(p.clouds, x, y, coverSpan);
    const shared: Record<string, Uniform> = {
      ...UNITS, uAlt: altM / 1000, uAt: [Math.sin(toRad(at.lat)), Math.cos(toRad(at.lat)), y],
      uSun: [Math.cos(se) * Math.sin(sa), Math.cos(se) * Math.cos(sa), Math.sin(se)],
      uSunLight: light.sun, uSkyLight: light.sky, uSource: light.source, uGlow: light.glow, uFill: light.fill, uView: view, uMapKm: mapKm,
      uPattern: PATTERN_KM.flatMap((km) => [x, y].map((v) => { const s = (v * mapKm) / km; return s - Math.floor(s); })),
      uCoverSpan: coverSpan, uClouds: p.clouds ? 1 : 0, uNight: night,
      uFinest: finest, uFirst: new Int32Array(heights.first.flatMap(([fx, fy]) => [fx & (STORED - 1), fy & (STORED - 1)])),
      uPlace: places.flatMap((q) => [q.east || 0, q.north || 0, q.step]),
    };
    [
      [gl.TEXTURE_2D_ARRAY, this.textures.heights], [gl.TEXTURE_2D, this.colors?.coarse.texture], [gl.TEXTURE_2D, this.colors?.fine.texture],
      [gl.TEXTURE_2D_ARRAY, this.colors?.near], [gl.TEXTURE_2D, this.colors?.fine.share], [gl.TEXTURE_2D, this.textures.heaped],
      [gl.TEXTURE_2D, this.textures.streaks], [gl.TEXTURE_2D, this.textures.cover],
    ].forEach(([target, tex], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(target as number, (tex as WebGLTexture) ?? null); });
    gl.activeTexture(gl.TEXTURE0 + UNITS.uSharp);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.colors?.sharp ?? null);
    this.resize(width, height);

    // Ground, buildings and lights, with the distance to each.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    this.programs.ground.set({
      ...shared, uCoarseAt: this.colors?.coarse.place(at) ?? [0, 0, 0], uFineAt: this.colors?.fine.place(at) ?? [0, 0, 0],
      uNearAt: this.colors?.nearPlaces(at) ?? [0, 0, 0, 0, 0, 0], uSharpAt: this.colors?.sharpPlaces(at, now) ?? Array(SHARP_COUNT * 4).fill(0), uLowBase: groundM / 1000 + CLOUD.low[0],
    });
    gl.bindVertexArray(this.patchArray);
    const count = this.choosePatches(places, finest, camera, aspect, at.lat);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.patches);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.patchList, 0, count * 3);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, this.patchPoints, count);

    const group = (q: { lat: number; lon: number }) => [toRad(norm180(q.lon - at.lon)), mercator(q.lat) - y];
    this.programs.box.set(shared);
    for (const cell of cellsNear(at, 75)) {
      const b = this.boxes.get(cell);
      if (!b) continue;
      this.programs.box.set({ uGroup: group(b.group) });
      gl.bindVertexArray(b.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 30, b.group.count);
    }
    if (night > 0) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
      gl.depthMask(false);
      this.programs.light.set({ ...shared, uPixels: height / t / 2 });
      for (const city of this.cities) {
        const c = city.points[0];
        if (Math.abs(c.lat - at.lat) > 4 || distanceKm(at, c) > 330) continue;
        const { vao, count: n } = this.cityLights(city);
        this.programs.light.set({ uGroup: group(c) });
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.POINTS, 0, n);
      }
      gl.disable(gl.BLEND);
    }

    // Sky, clouds and display colors.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.DEPTH_TEST);
    gl.activeTexture(gl.TEXTURE0 + UNITS.uGround);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.target);
    this.programs.sky.set({
      ...shared, uRight: right.map((v) => v * t * aspect), uUp: up.map((v) => v * t), uInto: into, uGroundKm: groundM / 1000,
      uExposure: light.exposure, uDip: horizonDipDeg(altM), uSteps: p.playing ? 32 : 56,
    });
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return fading;
  }

  private resize(width: number, height: number) {
    const { gl } = this;
    if (this.size[0] === width && this.size[1] === height) return;
    this.size = [width, height];
    gl.activeTexture(gl.TEXTURE0 + UNITS.uGround);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.target);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.textures.target, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** List the patches in view, leaving out those that a finer level covers. */
  private choosePatches(places: { east: number; north: number; step: number }[], finest: number, camera: Camera, aspect: number, lat: number): number {
    const { right, up, into } = axes(camera);
    const t = Math.tan(toRad(camera.fov / 2));
    const yaw = toRad(camera.yaw);
    // The lower corners reach the farthest round.
    let half = 0;
    for (const v of [-1, 1]) {
      const d = [0, 1].map((i) => into[i] + right[i] * t * aspect + up[i] * t * v);
      const turn = Math.abs(toRad(norm180(toDeg(Math.atan2(d[0], d[1]) - yaw))));
      half = Math.max(half, turn);
    }
    const kmPer = EARTH_RADIUS_KM * Math.cos(toRad(lat));
    let n = 0;
    for (let k = finest; k < LEVELS; k++) {
      const q = places[k];
      const inner = k > finest ? places[k - 1] : undefined;
      for (let py = 0; py < CELLS; py += PATCH) {
        for (let px = 0; px < CELLS; px += PATCH) {
          const e = (q.east + (px + PATCH / 2) * q.step) * kmPer;
          const s = (q.north - (py + PATCH / 2) * q.step) * kmPer;
          // Map scale changes with latitude, so allow some margin.
          const r = PATCH * 0.5 * q.step * kmPer * 1.42 * 1.25 + Math.hypot(e, s) * 0.06;
          const d = Math.hypot(e, s);
          if (d - r > FAR_KM) continue;
          if (d > r && Math.abs(toRad(norm180(toDeg(Math.atan2(e, s) - yaw)))) - Math.asin(r / d) > half) continue;
          if (inner) {
            const x0 = (q.east + px * q.step - inner.east) / inner.step;
            const y0 = (inner.north - q.north + py * q.step) / inner.step;
            if (x0 >= 0 && y0 >= 0 && x0 + 2 * PATCH <= CELLS && y0 + 2 * PATCH <= CELLS) continue;
          }
          this.patchList.set([px, py, k], n * 3);
          n++;
        }
      }
    }
    return n;
  }

  /** Share of sky that each layer covers, on a small map around the aircraft. */
  private updateCover(clouds: CloudNormals, x: number, y: number, span: number) {
    const { gl, coverBytes: b } = this;
    for (let r = 0; r < COVER; r++) {
      for (let c = 0; c < COVER; c++) {
        const lat = toDeg(Math.atan(Math.sinh(y + ((r + 0.5) / COVER - 0.5) * span)));
        const s = clouds.shares(lat, norm180(toDeg(x + ((c + 0.5) / COVER - 0.5) * span)));
        // High cloud is stored half opaque; undo that to get the area it covers.
        b.set([1 - s[0], 1 - s[1] / s[0], clamp(2 * (1 - s[2] / s[1]), 0, 1), 1].map((v) => Math.round(clamp(v, 0, 1) * 255)), (r * COVER + c) * 4);
      }
    }
    gl.activeTexture(gl.TEXTURE0 + UNITS.uCover);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.cover);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, COVER, COVER, 0, gl.RGBA, gl.UNSIGNED_BYTE, b);
  }
}
