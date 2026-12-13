/**
 * A finished picture of a sculpt, the way a product shot or a sculptor's
 * portfolio render looks: soft area lights, real soft shadows on a seamless
 * backdrop, reflections, clear resin you can see through, chrome, glazed
 * vinyl. The studio's own pictures are drawn live for working in; this is for
 * judging the work and for showing it.
 *
 *   import { renderGlb } from "./render.mjs";
 *   const { png, width, height } = await renderGlb(glbBytes, {
 *     view: "three-quarter", stage: "studio", size: 900,
 *     materials: { Body: "vinyl", Eyes: "gloss", Crystal: "resin" },
 *   });
 *
 * It is a small path tracer written in plain JavaScript, with no packages and
 * no graphics card: a BVH over the triangles, area lights sampled with
 * multiple importance sampling, a GGX microfacet skin with an optional clear
 * coat, rough or smooth glass with color absorbed inside it, a shadow-catcher
 * floor that keeps the backdrop seamless, and a denoiser guided by color,
 * normal and depth. It uses every core through worker threads.
 *
 * Input is a GLB as the Clayground studio exports it (one mesh per layer,
 * named after the layer, with vertex colors), or any GLB with positions.
 */
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import { deflateSync } from "node:zlib";
import { availableParallelism } from "node:os";

/* ---------------------------------------------------------------- GLB ---- */

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const READERS = {
  5120: ["getInt8", 1, 127],
  5121: ["getUint8", 1, 255],
  5122: ["getInt16", 2, 32767],
  5123: ["getUint16", 2, 65535],
  5125: ["getUint32", 4, 4294967295],
  5126: ["getFloat32", 4, 1],
};

function mat4mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
function trs(node) {
  if (node.matrix) return node.matrix.slice();
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx,
    2 * (x * y + z * w) * sx,
    2 * (x * z - y * w) * sx,
    0,
    2 * (x * y - z * w) * sy,
    (1 - 2 * (x * x + z * z)) * sy,
    2 * (y * z + x * w) * sy,
    0,
    2 * (x * z + y * w) * sz,
    2 * (y * z - x * w) * sz,
    (1 - 2 * (x * x + y * y)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ];
}

/** The meshes of a GLB as world-space triangles: { name, material, positions, normals, colors }. */
export function readGlb(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("Not a GLB file.");
  let off = 12,
    json = null,
    bin = null;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32LE(off),
      type = buf.readUInt32LE(off + 4);
    const chunk = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(chunk.toString("utf8"));
    else if (type === 0x004e4942) bin = chunk;
    off += 8 + len;
  }
  if (!json) throw new Error("The GLB has no JSON chunk.");
  const dv = bin && new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  // Integers are only scaled to 0..1 where the file says so (or for colors,
  // which glTF always stores normalized); indices stay whole numbers.
  const read = (index, unit = false) => {
    const acc = json.accessors[index];
    const comps = COMPONENTS[acc.type];
    const out = new Float32Array(acc.count * comps);
    if (acc.bufferView === undefined) return { data: out, comps };
    const bv = json.bufferViews[acc.bufferView];
    const [fn, size, max] = READERS[acc.componentType];
    const stride = bv.byteStride || size * comps;
    const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const norm = acc.normalized === true || unit;
    for (let i = 0; i < acc.count; i++)
      for (let c = 0; c < comps; c++) {
        const v = dv[fn](base + i * stride + c * size, true);
        out[i * comps + c] = norm && acc.componentType !== 5126 ? v / max : v;
      }
    return { data: out, comps };
  };
  const parts = [];
  const visit = (ni, parent) => {
    const node = json.nodes[ni];
    const m = mat4mul(parent, trs(node));
    if (node.mesh !== undefined) {
      const mesh = json.meshes[node.mesh];
      for (const prim of mesh.primitives) {
        if ((prim.mode ?? 4) !== 4 || prim.attributes.POSITION === undefined)
          continue;
        const P = read(prim.attributes.POSITION).data;
        const N =
          prim.attributes.NORMAL !== undefined
            ? read(prim.attributes.NORMAL).data
            : null;
        const C =
          prim.attributes.COLOR_0 !== undefined
            ? read(prim.attributes.COLOR_0, true)
            : null;
        const idx =
          prim.indices !== undefined ? read(prim.indices).data : null;
        const count = idx ? idx.length : P.length / 3;
        const positions = new Float32Array(count * 3),
          normals = new Float32Array(count * 3),
          colors = new Float32Array(count * 3);
        const mat = json.materials?.[prim.material] ?? {};
        const pbr = mat.pbrMetallicRoughness ?? {};
        const base = pbr.baseColorFactor ?? [1, 1, 1, 1];
        // Normals go through the inverse transpose; for the rigid and uniformly
        // scaled poses the studio writes, the matrix itself then a normalize is enough.
        for (let k = 0; k < count; k++) {
          const i = idx ? idx[k] : k;
          const x = P[i * 3],
            y = P[i * 3 + 1],
            z = P[i * 3 + 2];
          positions[k * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
          positions[k * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
          positions[k * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
          if (N) {
            const a = N[i * 3],
              b = N[i * 3 + 1],
              c = N[i * 3 + 2];
            const nx = m[0] * a + m[4] * b + m[8] * c,
              ny = m[1] * a + m[5] * b + m[9] * c,
              nz = m[2] * a + m[6] * b + m[10] * c;
            const l = Math.hypot(nx, ny, nz) || 1;
            normals[k * 3] = nx / l;
            normals[k * 3 + 1] = ny / l;
            normals[k * 3 + 2] = nz / l;
          }
          for (let c = 0; c < 3; c++)
            colors[k * 3 + c] =
              (C ? C.data[i * C.comps + c] : 1) * (base[c] ?? 1);
        }
        if (!N) flatNormals(positions, normals);
        parts.push({
          name: node.name ?? mesh.name ?? `part ${parts.length + 1}`,
          material: {
            name: mat.name ?? "",
            roughness: pbr.roughnessFactor ?? 1,
            metalness: pbr.metallicFactor ?? 1,
            clearcoat:
              mat.extensions?.KHR_materials_clearcoat?.clearcoatFactor ?? 0,
            transmission:
              mat.extensions?.KHR_materials_transmission?.transmissionFactor ??
              0,
            emissive: mat.emissiveFactor ?? [0, 0, 0],
          },
          hasColors: !!C,
          generator: json.asset?.generator ?? "",
          positions,
          normals,
          colors,
        });
      }
    }
    for (const c of node.children ?? []) visit(c, m);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  const roots = scene?.nodes ?? json.nodes.map((_, i) => i);
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const r of roots) visit(r, I);
  return parts;
}

function flatNormals(p, n) {
  for (let i = 0; i < p.length; i += 9) {
    const ux = p[i + 3] - p[i],
      uy = p[i + 4] - p[i + 1],
      uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i],
      vy = p[i + 7] - p[i + 1],
      vz = p[i + 8] - p[i + 2];
    let x = uy * vz - uz * vy,
      y = uz * vx - ux * vz,
      z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z) || 1;
    x /= l;
    y /= l;
    z /= l;
    for (let k = 0; k < 9; k += 3) {
      n[i + k] = x;
      n[i + k + 1] = y;
      n[i + k + 2] = z;
    }
  }
}

/* ---------------------------------------------------------- materials ---- */

/**
 * The skins a part can be rendered in. Each is a few numbers for one physical
 * surface model; `color` (when set) replaces the part's own paint.
 */
export const MATERIALS = {
  clay: { roughness: 0.62, spec: 0.35, about: "soft, slightly sheeny modeling clay" },
  matte: { roughness: 0.9, spec: 0.2, about: "chalky, no shine (a primer grey, a stone)" },
  satin: { roughness: 0.38, spec: 0.5, about: "a soft semi-gloss (vinyl before the varnish)" },
  vinyl: { roughness: 0.45, coat: 1, coatRoughness: 0.06, about: "a glossy designer-toy finish: color under a clear coat" },
  gloss: { roughness: 0.3, coat: 1, coatRoughness: 0.015, about: "wet-look gloss for eyes, candy, enamel" },
  ceramic: { roughness: 0.5, coat: 1, coatRoughness: 0.03, about: "glazed ceramic" },
  pearl: { roughness: 0.32, coat: 0.8, coatRoughness: 0.08, sheen: 0.5, about: "pearlescent, glossy" },
  wax: { roughness: 0.55, spec: 0.3, wrap: 0.45, about: "soft light that wraps into the shadows (wax, skin, gummy)" },
  chrome: { metal: 1, roughness: 0.03, about: "mirror metal; the paint tints it" },
  metal: { metal: 1, roughness: 0.28, about: "brushed metal; the paint tints it" },
  gold: { metal: 1, roughness: 0.16, color: [1.0, 0.77, 0.34], about: "polished gold" },
  silver: { metal: 1, roughness: 0.12, color: [0.95, 0.94, 0.92], about: "polished silver" },
  copper: { metal: 1, roughness: 0.22, color: [0.96, 0.62, 0.48], about: "polished copper" },
  resin: { glass: 1, roughness: 0.01, density: 1.2, about: "clear cast resin, tinted by the paint (a 3D print in clear resin)" },
  jelly: { glass: 1, roughness: 0.05, density: 3.5, about: "deeply tinted jelly or gummy candy" },
  frosted: { glass: 1, roughness: 0.3, density: 1.6, about: "frosted glass or sanded resin" },
  glass: { glass: 1, roughness: 0, density: 0.25, about: "near-colorless glass" },
  glow: { emit: 3, roughness: 0.5, about: "gives its own light" },
};

/** The studio's layer finishes, as the closest render material. */
const FROM_FINISH = {
  clay: "clay",
  matte: "matte",
  glossy: "vinyl",
  plastic: "satin",
  wax: "wax",
  toon: "matte",
  metal: "metal",
  silver: "silver",
  gold: "gold",
  copper: "copper",
  glow: "glow",
  soap: "jelly",
  opal: "pearl",
  ferro: "chrome",
  hammered: "metal",
  scales: "satin",
  crackle: "ceramic",
  damascus: "metal",
  terrazzo: "satin",
};

function materialFor(part, given, finishes, fallback) {
  let m =
    given?.[part.name] ??
    given?.["*"] ??
    (finishes?.[part.name] ? FROM_FINISH[finishes[part.name]] : undefined);
  if (m === undefined) {
    const g = part.material;
    if (FROM_FINISH[g.name]) m = FROM_FINISH[g.name];
    else if (g.transmission > 0.5) m = "resin";
    else if (g.metalness > 0.5) m = g.roughness < 0.1 ? "chrome" : "metal";
    else if (g.clearcoat > 0.3 || g.roughness < 0.3) m = "vinyl";
    else m = fallback;
  }
  const spec = typeof m === "string" ? { kind: m } : { ...m };
  const kind = spec.kind ?? "clay";
  if (!MATERIALS[kind])
    throw new Error(
      `material "${kind}" for ${part.name} is not one of ${Object.keys(MATERIALS).join(", ")}`,
    );
  const base = MATERIALS[kind];
  const color = spec.color ? colorOf(spec.color) : base.color ?? null;
  return {
    kind,
    metal: spec.metal ?? base.metal ?? 0,
    roughness: clamp(spec.roughness ?? base.roughness ?? 0.5, 0, 1),
    spec: spec.spec ?? base.spec ?? 0.5,
    coat: spec.coat ?? base.coat ?? 0,
    coatRoughness: spec.coatRoughness ?? base.coatRoughness ?? 0.05,
    glass: spec.glass ?? base.glass ?? 0,
    density: spec.density ?? base.density ?? 1,
    emit: spec.emit ?? base.emit ?? 0,
    wrap: spec.wrap ?? base.wrap ?? 0,
    sheen: spec.sheen ?? base.sheen ?? 0,
    color,
  };
}

/* -------------------------------------------------------------- stages ---- */

/**
 * A stage is the backdrop and the lights. Light positions are in camera
 * terms: [right, up, towards the camera], in sculpt heights, round the
 * model's middle, so the key stays over the camera's left shoulder whatever
 * the view, as a photographer would keep it.
 */
export const STAGES = {
  studio: {
    about: "a sculptor's portfolio shot: neutral grey seamless, big soft key, rim light, soft shadows",
    top: "#a6a8ac",
    bottom: "#7a7c81",
    floor: 0.8,
    ambient: [0.17, 0.175, 0.185],
    lights: [
      { at: [-2.7, 2.3, 1.3], radius: 1.1, power: 9, color: "#fff7ee" },
      { at: [2.8, 0.8, 1.9], radius: 1.5, power: 0.9, color: "#e8efff" },
      { at: [1.8, 1.9, -2.6], radius: 0.6, power: 11, color: "#ffffff" },
    ],
  },
  product: {
    about: "a bright product shot on a pastel seamless (pick the color with backdrop), soft overhead light, soft contact shadow",
    top: "#f3e9e2",
    bottom: "#e6d7cd",
    floor: 0.7,
    ambient: [0.16, 0.158, 0.155],
    lights: [
      { at: [-1.6, 3.2, 1.6], radius: 1.5, power: 7, color: "#ffffff" },
      { at: [2.6, 1.2, 2.2], radius: 1.4, power: 1.6, color: "#ffffff" },
      { at: [0.5, 2.2, -2.8], radius: 0.9, power: 4, color: "#ffffff" },
    ],
  },
  sunlit: {
    about: "warm low sunlight with a crisp long shadow and blue sky fill, like a print photographed by a window",
    top: "#efe3d2",
    bottom: "#d8c3a8",
    floor: 0.75,
    ambient: [0.34, 0.38, 0.46],
    lights: [
      { at: [-5.5, 4.0, 2.0], radius: 0.35, power: 30, color: "#ffe2bd" },
      { at: [3, 2, 3], radius: 2.0, power: 0.8, color: "#cfe0ff" },
    ],
  },
  dark: {
    about: "a dark hero stage: deep backdrop, colored rim lights, a dim key",
    top: "#2a2d36",
    bottom: "#0f1015",
    floor: 0.45,
    ambient: [0.05, 0.05, 0.07],
    lights: [
      { at: [-1.8, 2.2, 2.4], radius: 0.9, power: 3.5, color: "#fff2e6" },
      { at: [-2.4, 1.2, -2.4], radius: 0.6, power: 14, color: "#7fb4ff" },
      { at: [2.6, 1.6, -2.0], radius: 0.6, power: 14, color: "#ffb26b" },
    ],
  },
};

export const VIEWS = {
  front: { azimuth: 0, elevation: 4 },
  back: { azimuth: 180, elevation: 4 },
  side: { azimuth: 90, elevation: 4 },
  right: { azimuth: 90, elevation: 4 },
  left: { azimuth: -90, elevation: 4 },
  top: { azimuth: 0, elevation: 80 },
  "three-quarter": { azimuth: 32, elevation: 10 },
  hero: { azimuth: 25, elevation: 6 },
  low: { azimuth: 20, elevation: -6 },
};

/* ------------------------------------------------------------- helpers ---- */

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const s2l = (c) =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const l2s = (c) =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
export function colorOf(c) {
  if (Array.isArray(c))
    return c.map((x) => (x > 1 ? x / 255 : x)).map((x) => s2l(clamp(x, 0, 1)));
  const h = String(c).replace("#", "");
  const full = h.length === 3 ? [...h].map((x) => x + x).join("") : h;
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`"${c}" is not a color`);
  return [0, 2, 4].map((i) => s2l(parseInt(full.slice(i, i + 2), 16) / 255));
}

/* ----------------------------------------------------------------- BVH ---- */

function buildBvh(tri, count) {
  // tri: Float32Array, 9 floats per triangle (positions).
  const cx = new Float32Array(count),
    cy = new Float32Array(count),
    cz = new Float32Array(count);
  const bmin = new Float32Array(count * 3),
    bmax = new Float32Array(count * 3);
  for (let t = 0; t < count; t++) {
    const o = t * 9;
    for (let a = 0; a < 3; a++) {
      const v0 = tri[o + a],
        v1 = tri[o + 3 + a],
        v2 = tri[o + 6 + a];
      bmin[t * 3 + a] = Math.min(v0, v1, v2);
      bmax[t * 3 + a] = Math.max(v0, v1, v2);
    }
    cx[t] = (bmin[t * 3] + bmax[t * 3]) / 2;
    cy[t] = (bmin[t * 3 + 1] + bmax[t * 3 + 1]) / 2;
    cz[t] = (bmin[t * 3 + 2] + bmax[t * 3 + 2]) / 2;
  }
  const C = [cx, cy, cz];
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  const maxNodes = Math.max(1, 2 * count);
  const box = new Float32Array(maxNodes * 6);
  const meta = new Uint32Array(maxNodes * 2); // [left child or first, count (0 = inner)]
  let nodes = 0;
  const BINS = 12;
  const binCount = new Uint32Array(BINS),
    binBox = new Float32Array(BINS * 6);
  const leftArea = new Float32Array(BINS),
    leftN = new Uint32Array(BINS);
  const stack = [[0, count, nodes++]];
  while (stack.length) {
    const [start, end, node] = stack.pop();
    let mnx = Infinity,
      mny = Infinity,
      mnz = Infinity,
      mxx = -Infinity,
      mxy = -Infinity,
      mxz = -Infinity;
    let cmn = [Infinity, Infinity, Infinity],
      cmx = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) {
      const t = order[i];
      if (bmin[t * 3] < mnx) mnx = bmin[t * 3];
      if (bmin[t * 3 + 1] < mny) mny = bmin[t * 3 + 1];
      if (bmin[t * 3 + 2] < mnz) mnz = bmin[t * 3 + 2];
      if (bmax[t * 3] > mxx) mxx = bmax[t * 3];
      if (bmax[t * 3 + 1] > mxy) mxy = bmax[t * 3 + 1];
      if (bmax[t * 3 + 2] > mxz) mxz = bmax[t * 3 + 2];
      for (let a = 0; a < 3; a++) {
        const c = C[a][t];
        if (c < cmn[a]) cmn[a] = c;
        if (c > cmx[a]) cmx[a] = c;
      }
    }
    box.set([mnx, mny, mnz, mxx, mxy, mxz], node * 6);
    const n = end - start;
    if (n <= 4) {
      meta[node * 2] = start;
      meta[node * 2 + 1] = n;
      continue;
    }
    // Binned surface-area split on the longest centroid axis.
    let axis = 0;
    const ext = [cmx[0] - cmn[0], cmx[1] - cmn[1], cmx[2] - cmn[2]];
    if (ext[1] > ext[axis]) axis = 1;
    if (ext[2] > ext[axis]) axis = 2;
    let split = -1;
    if (ext[axis] > 1e-9) {
      binCount.fill(0);
      for (let b = 0; b < BINS; b++)
        binBox.set(
          [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity],
          b * 6,
        );
      const k = BINS / ext[axis];
      const ca = C[axis];
      for (let i = start; i < end; i++) {
        const t = order[i];
        const b = Math.min(BINS - 1, ((ca[t] - cmn[axis]) * k) | 0);
        binCount[b]++;
        for (let a = 0; a < 3; a++) {
          if (bmin[t * 3 + a] < binBox[b * 6 + a])
            binBox[b * 6 + a] = bmin[t * 3 + a];
          if (bmax[t * 3 + a] > binBox[b * 6 + 3 + a])
            binBox[b * 6 + 3 + a] = bmax[t * 3 + a];
        }
      }
      const area = (b) => {
        const dx = b[3] - b[0],
          dy = b[4] - b[1],
          dz = b[5] - b[2];
        return dx < 0 ? 0 : dx * dy + dy * dz + dz * dx;
      };
      let acc = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity],
        an = 0;
      for (let b = 0; b < BINS - 1; b++) {
        an += binCount[b];
        for (let a = 0; a < 3; a++) {
          acc[a] = Math.min(acc[a], binBox[b * 6 + a]);
          acc[3 + a] = Math.max(acc[3 + a], binBox[b * 6 + 3 + a]);
        }
        leftArea[b] = area(acc);
        leftN[b] = an;
      }
      acc = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      an = 0;
      let best = Infinity;
      for (let b = BINS - 1; b > 0; b--) {
        an += binCount[b];
        for (let a = 0; a < 3; a++) {
          acc[a] = Math.min(acc[a], binBox[b * 6 + a]);
          acc[3 + a] = Math.max(acc[3 + a], binBox[b * 6 + 3 + a]);
        }
        const cost = leftArea[b - 1] * leftN[b - 1] + area(acc) * an;
        if (leftN[b - 1] && an && cost < best) {
          best = cost;
          split = b;
        }
      }
      if (split > 0) {
        let i = start,
          j = end - 1;
        while (i <= j) {
          const b = Math.min(BINS - 1, ((ca[order[i]] - cmn[axis]) * k) | 0);
          if (b < split) i++;
          else {
            const tmp = order[i];
            order[i] = order[j];
            order[j] = tmp;
            j--;
          }
        }
        split = i;
      }
    }
    if (split <= start || split >= end) split = (start + end) >> 1;
    const left = nodes++,
      right = nodes++;
    meta[node * 2] = left;
    meta[node * 2 + 1] = 0;
    stack.push([start, split, left], [split, end, right]);
  }
  return { box: box.slice(0, nodes * 6), meta: meta.slice(0, nodes * 2), order };
}

/* ------------------------------------------------------------ the scene ---- */

/** Everything the workers need, in shared memory so each core reads the same copy. */
function prepareScene(parts, o) {
  const finishes = o.finishes ?? null;
  const fallback = o.fallback ?? "clay";
  // The studio writes vertex colors as picked (sRGB); its own shader turns them
  // into linear light. Do the same unless told the file already holds linear.
  const linear = o.colorSpace === "linear";
  const keep = parts.filter(
    (p) =>
      p.positions.length >= 9 &&
      !(o.hide ?? []).includes(p.name) &&
      (!o.only || o.only.includes(p.name)),
  );
  if (!keep.length) throw new Error("There is nothing to render: no visible mesh.");
  const mats = keep.map((p) => materialFor(p, o.materials, finishes, fallback));
  let count = 0;
  for (const p of keep) count += p.positions.length / 9;
  const sab = (n) => new Float32Array(new SharedArrayBuffer(n * 4));
  const P = sab(count * 9),
    N = sab(count * 9),
    Cl = sab(count * 9);
  const M = new Uint8Array(new SharedArrayBuffer(count));
  let t = 0;
  keep.forEach((p, mi) => {
    const tris = p.positions.length / 9;
    P.set(p.positions, t * 9);
    N.set(p.normals, t * 9);
    const mat = mats[mi];
    for (let i = 0; i < tris * 9; i++) {
      const c = mat.color
        ? mat.color[i % 3]
        : linear
          ? p.colors[i]
          : s2l(clamp(p.colors[i], 0, 1));
      Cl[t * 9 + i] = c;
    }
    M.fill(mi, t, t + tris);
    t += tris;
  });
  const bvh = buildBvh(P, count);
  const toShared = (a, Type) => {
    const s = new Type(new SharedArrayBuffer(a.byteLength));
    s.set(a);
    return s;
  };
  // Reorder triangles by the BVH's order so leaves read contiguous memory.
  const P2 = sab(count * 9),
    N2 = sab(count * 9),
    C2 = sab(count * 9);
  const M2 = new Uint8Array(new SharedArrayBuffer(count));
  for (let i = 0; i < count; i++) {
    const s = bvh.order[i];
    P2.set(P.subarray(s * 9, s * 9 + 9), i * 9);
    N2.set(N.subarray(s * 9, s * 9 + 9), i * 9);
    C2.set(Cl.subarray(s * 9, s * 9 + 9), i * 9);
    M2[i] = M[s];
  }
  let lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P2.length; i += 3)
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], P2[i + a]);
      hi[a] = Math.max(hi[a], P2[i + a]);
    }
  return {
    P: P2,
    N: N2,
    C: C2,
    M: M2,
    box: toShared(bvh.box, Float32Array),
    meta: toShared(bvh.meta, Uint32Array),
    count,
    mats,
    names: keep.map((p) => p.name),
    lo,
    hi,
  };
}

function cameraFor(scene, o) {
  const v =
    typeof o.view === "object" && o.view
      ? { azimuth: 0, elevation: 8, ...o.view }
      : VIEWS[o.view ?? "three-quarter"];
  if (!v)
    throw new Error(
      `view "${o.view}" is not one of ${Object.keys(VIEWS).join(", ")} or { azimuth, elevation }`,
    );
  const center = scene.lo.map((l, i) => (l + scene.hi[i]) / 2);
  const ext = scene.hi.map((h, i) => h - scene.lo[i]);
  const radius = Math.max(0.5 * Math.hypot(...ext), 1e-3);
  const fov = clamp(o.fov ?? 26, 8, 80);
  const az = (v.azimuth * Math.PI) / 180,
    el = (v.elevation * Math.PI) / 180;
  const dir = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
  const aspect = (o.width ?? 1) / (o.height ?? 1);
  const half = Math.tan(((fov / 2) * Math.PI) / 180);
  // Fit the bounding sphere's projection in the tighter side, with a margin.
  const margin = o.margin ?? 1.12;
  const fit = (radius * margin) / (half * Math.min(1, aspect));
  const dist = Math.max(fit, radius * 1.2) / (o.zoom ?? 1);
  const target = o.target ?? center;
  const eye = target.map((c, i) => c + dir[i] * dist);
  const f = norm(sub(target, eye));
  const r = norm(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  return { eye, f, r, u, half, aspect, dist, target, radius, center };
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a) => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

function lightsFor(stage, cam, o) {
  const s = cam.radius * 2; // a sculpt height
  return stage.lights.map((L) => {
    const [x, y, z] = L.at;
    // camera terms: right, up, towards the camera (back is -f)
    const back = cam.f.map((c) => -c);
    const pos = cam.center.map(
      (c, i) => c + (cam.r[i] * x + [0, 1, 0][i] * y + back[i] * z) * s,
    );
    const col = colorOf(L.color);
    const radius = L.radius * s * (o.softness ?? 1);
    // power is how bright the light looks on a surface facing it at the model:
    // scale radiance so irradiance there does not depend on the light's size.
    const d = Math.hypot(...sub(pos, cam.center));
    const solid = Math.PI * (radius / d) ** 2;
    const L0 = (L.power * (o.light ?? 1)) / Math.max(solid, 1e-4) / Math.PI;
    return { pos, radius, rad: col.map((c) => c * L0) };
  });
}

/* ------------------------------------------------------------- render ---- */

/**
 * Render a GLB. Options: view (a name or { azimuth, elevation }), size
 * (longest side, 64 to 2400), width and height, stage (studio, product,
 * sunlit, dark), backdrop ("#rrggbb", or [top, bottom]), materials ({ layer
 * name or "*": material name or { kind, roughness, color, ... } }), finishes
 * (layer name to studio finish, used when materials does not name a part),
 * samples (per pixel, default 48), bounces, denoise (default true), fov,
 * zoom, margin, light (brightness), exposure, shadow (0 to 1), softness (how
 * big the lights are), floor (false for none), threads, frames (a turntable:
 * that many views round the model, as one picture each).
 */
export async function renderGlb(bytes, o = {}) {
  const parts = readGlb(bytes);
  return renderParts(parts, o);
}

export async function renderParts(parts, o = {}) {
  if (o.grey && !o.materials)
    // A sculptor judges form in one neutral clay, with no paint to hide it.
    o = { ...o, materials: { "*": { kind: "clay", color: "#b9b4ad" } } };
  const stageName = o.stage ?? "studio";
  const stage0 = STAGES[stageName];
  if (!stage0)
    throw new Error(`stage "${stageName}" is not one of ${Object.keys(STAGES).join(", ")}`);
  const stage = { ...stage0 };
  if (o.backdrop) {
    const [a, b] = Array.isArray(o.backdrop) ? o.backdrop : [o.backdrop, null];
    stage.top = a;
    stage.bottom = b ?? shade(a, 0.86);
  }
  const size = clamp(Math.round(o.size ?? 900), 64, 2400);
  const width = o.width ?? size,
    height = o.height ?? size;
  const scene = prepareScene(parts, o);
  const frames = clamp(Math.round(o.frames ?? 1), 1, 240);
  const base = typeof o.view === "object" && o.view ? o.view : VIEWS[o.view ?? "three-quarter"];
  if (!base) throw new Error(`view "${o.view}" is not one of ${Object.keys(VIEWS).join(", ")} or { azimuth, elevation }`);
  const out = [];
  for (let f = 0; f < frames; f++) {
    const view =
      frames === 1 ? base : { ...base, azimuth: base.azimuth + (360 * f) / frames };
    const cam = cameraFor(scene, { ...o, view, width, height });
    const lights = lightsFor(stage, cam, o);
    const job = {
      width,
      height,
      cam,
      lights,
      stage: {
        top: colorOf(stage.top),
        bottom: colorOf(stage.bottom),
        floorY: scene.lo[1],
        floor: o.floor === false ? null : (o.shadow ?? stage.floor),
        ambient: stage.ambient,
      },
      mats: scene.mats,
      samples: clamp(Math.round(o.samples ?? 48), 1, 4096),
      bounces: clamp(Math.round(o.bounces ?? 5), 1, 12),
      exposure: o.exposure ?? 1,
      // A video keeps one noise pattern from frame to frame, so it does not crawl.
      seed: (o.seed ?? 1) + (o.steady ? 0 : f * 7919),
    };
    const raw = await trace(scene, job, o.threads);
    const rgb = finish(raw, job, o.denoise !== false);
    out.push({
      view,
      width,
      height,
      rgb,
      png: encodePng(rgb, width, height),
    });
  }
  return frames === 1
    ? { ...out[0], parts: scene.names, materials: Object.fromEntries(scene.names.map((n, i) => [n, scene.mats[i].kind])), stage: stageName }
    : { frames: out, width, height, parts: scene.names, materials: Object.fromEntries(scene.names.map((n, i) => [n, scene.mats[i].kind])), stage: stageName };
}

function shade(hex, k) {
  const c = colorOf(hex).map((x) => l2s(x * k));
  return "#" + c.map((x) => Math.round(clamp(x, 0, 1) * 255).toString(16).padStart(2, "0")).join("");
}

async function trace(scene, job, threads) {
  const n = clamp(threads ?? Math.max(1, availableParallelism() - 0), 1, 32);
  const { width, height } = job;
  const px = width * height;
  const shared = {
    radiance: new Float32Array(new SharedArrayBuffer(px * 3 * 4)),
    albedo: new Float32Array(new SharedArrayBuffer(px * 3 * 4)),
    normal: new Float32Array(new SharedArrayBuffer(px * 3 * 4)),
    depth: new Float32Array(new SharedArrayBuffer(px * 4)),
    mirror: new Float32Array(new SharedArrayBuffer(px * 4)),
  };
  const data = {
    scene: { P: scene.P, N: scene.N, C: scene.C, M: scene.M, box: scene.box, meta: scene.meta, count: scene.count },
    job,
    out: shared,
    threads: n,
  };
  await Promise.all(
    Array.from({ length: n }, (_, k) =>
      new Promise((done, fail) => {
        const w = new Worker(new URL(import.meta.url), {
          workerData: { ...data, index: k },
        });
        w.once("message", done);
        w.once("error", fail);
        w.once("exit", (code) => code && fail(new Error(`render worker stopped (${code})`)));
      }),
    ),
  );
  return shared;
}

/* ------------------------------------------------------- the tracer ---- */

function tracer({ scene, job, out, threads, index }) {
  const { P, N, C, M, box, meta } = scene;
  const { width, height, cam, lights, stage, mats, samples, bounces } = job;
  const EPS = Math.max(cam.radius * 2e-4, 1e-5);
  let seed = (job.seed * 2654435761 + index * 97531) >>> 0 || 1;
  const rnd = () => {
    seed ^= seed << 13;
    seed >>>= 0;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    seed >>>= 0;
    return seed / 4294967296;
  };
  const stack = new Int32Array(128);
  // hit record
  let hT = 0,
    hTri = -1,
    hU = 0,
    hV = 0;
  const intersect = (ox, oy, oz, dx, dy, dz, tmax, any) => {
    const ix = 1 / dx,
      iy = 1 / dy,
      iz = 1 / dz;
    let sp = 0;
    stack[sp++] = 0;
    hTri = -1;
    hT = tmax;
    while (sp) {
      const node = stack[--sp];
      const b = node * 6;
      let t0 = (box[b] - ox) * ix,
        t1 = (box[b + 3] - ox) * ix;
      if (t0 > t1) {
        const s = t0;
        t0 = t1;
        t1 = s;
      }
      let ty0 = (box[b + 1] - oy) * iy,
        ty1 = (box[b + 4] - oy) * iy;
      if (ty0 > ty1) {
        const s = ty0;
        ty0 = ty1;
        ty1 = s;
      }
      if (ty0 > t0) t0 = ty0;
      if (ty1 < t1) t1 = ty1;
      let tz0 = (box[b + 2] - oz) * iz,
        tz1 = (box[b + 5] - oz) * iz;
      if (tz0 > tz1) {
        const s = tz0;
        tz0 = tz1;
        tz1 = s;
      }
      if (tz0 > t0) t0 = tz0;
      if (tz1 < t1) t1 = tz1;
      if (t1 < 0 || t0 > t1 || t0 > hT) continue;
      const cnt = meta[node * 2 + 1];
      if (cnt) {
        const first = meta[node * 2];
        for (let k = first; k < first + cnt; k++) {
          const o = k * 9;
          const ax = P[o],
            ay = P[o + 1],
            az = P[o + 2];
          const e1x = P[o + 3] - ax,
            e1y = P[o + 4] - ay,
            e1z = P[o + 5] - az;
          const e2x = P[o + 6] - ax,
            e2y = P[o + 7] - ay,
            e2z = P[o + 8] - az;
          const px = dy * e2z - dz * e2y,
            py = dz * e2x - dx * e2z,
            pz = dx * e2y - dy * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (det > -1e-12 && det < 1e-12) continue;
          const inv = 1 / det;
          const sx = ox - ax,
            sy = oy - ay,
            sz = oz - az;
          const u = (sx * px + sy * py + sz * pz) * inv;
          if (u < 0 || u > 1) continue;
          const qx = sy * e1z - sz * e1y,
            qy = sz * e1x - sx * e1z,
            qz = sx * e1y - sy * e1x;
          const v = (dx * qx + dy * qy + dz * qz) * inv;
          if (v < 0 || u + v > 1) continue;
          const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
          if (t > EPS * 0.1 && t < hT) {
            hT = t;
            hTri = k;
            hU = u;
            hV = v;
            if (any) return true;
          }
        }
      } else {
        const l = meta[node * 2];
        // near child first
        const ax0 = Math.abs(dx) > Math.abs(dy) ? (Math.abs(dx) > Math.abs(dz) ? 0 : 2) : Math.abs(dy) > Math.abs(dz) ? 1 : 2;
        const neg = (ax0 === 0 ? dx : ax0 === 1 ? dy : dz) < 0;
        if (neg) {
          stack[sp++] = l;
          stack[sp++] = l + 1;
        } else {
          stack[sp++] = l + 1;
          stack[sp++] = l;
        }
      }
    }
    return hTri >= 0;
  };

  const floorY = stage.floorY;
  const hasFloor = stage.floor !== null;
  const bgAt = (sy) => {
    // sy: 0 top of frame, 1 bottom
    const k = clamp(sy, 0, 1);
    const t = k * k * (3 - 2 * k);
    return [
      stage.top[0] + (stage.bottom[0] - stage.top[0]) * t,
      stage.top[1] + (stage.bottom[1] - stage.top[1]) * t,
      stage.top[2] + (stage.bottom[2] - stage.top[2]) * t,
    ];
  };
  // The world a reflection sees: the backdrop's color all round, a little
  // brighter above and darker below, so glossy skins pick up a soft horizon.
  const mid = bgAt(0.5);
  // What a ray that leaves the model sees: the seamless floor below the
  // horizon, and above it a soft room, brighter overhead. Chrome and clear
  // coats need that horizon line to read as shiny.
  const floorCol = bgAt(0.8);
  const envAt = (dy) => {
    const t = clamp((dy + 0.04) / 0.08, 0, 1);
    const up = Math.max(0, dy);
    const k = 0.45 + 1.4 * up * up;
    const sky0 = (mid[0] * 0.35 + stage.ambient[0] * 0.65) * k,
      sky1 = (mid[1] * 0.35 + stage.ambient[1] * 0.65) * k,
      sky2 = (mid[2] * 0.35 + stage.ambient[2] * 0.65) * k;
    return [
      floorCol[0] * 0.8 * (1 - t) + sky0 * t,
      floorCol[1] * 0.8 * (1 - t) + sky1 * t,
      floorCol[2] * 0.8 * (1 - t) + sky2 * t,
    ];
  };

  // ----- microfacet pieces
  const D = (nh, a2) => {
    const d = nh * nh * (a2 - 1) + 1;
    return a2 / (Math.PI * d * d);
  };
  const G1 = (nx, a2) => (2 * nx) / (nx + Math.sqrt(a2 + (1 - a2) * nx * nx));
  const schlick = (f0, c) => f0 + (1 - f0) * Math.pow(1 - clamp(c, 0, 1), 5);

  // Light sampling: a point toward a sphere light (cone sampling).
  const lightHit = (ox, oy, oz, dx, dy, dz, tmax) => {
    // nearest light sphere along a ray, or -1
    let best = -1,
      bt = tmax;
    for (let i = 0; i < lights.length; i++) {
      const L = lights[i];
      const lx = L.pos[0] - ox,
        ly = L.pos[1] - oy,
        lz = L.pos[2] - oz;
      const b = lx * dx + ly * dy + lz * dz;
      const c = lx * lx + ly * ly + lz * lz - L.radius * L.radius;
      const disc = b * b - c;
      if (disc < 0) continue;
      const t = b - Math.sqrt(disc);
      if (t > 0 && t < bt) {
        bt = t;
        best = i;
      }
    }
    return best;
  };
  const conePdf = (L, ox, oy, oz) => {
    const d2 =
      (L.pos[0] - ox) ** 2 + (L.pos[1] - oy) ** 2 + (L.pos[2] - oz) ** 2;
    const s2 = Math.min(1, (L.radius * L.radius) / d2);
    const cosMax = Math.sqrt(1 - s2);
    return 1 / (2 * Math.PI * (1 - cosMax));
  };

  // Build an orthonormal basis round n.
  const basis = (nx, ny, nz) => {
    const s = nz >= 0 ? 1 : -1;
    const a = -1 / (s + nz),
      b = nx * ny * a;
    return [
      1 + s * nx * nx * a,
      s * b,
      -s * nx,
      b,
      s + ny * ny * a,
      -ny,
    ];
  };

  /**
   * The opaque surface model: diffuse + specular (GGX) + optional clear coat.
   * Returns f*cos for an outgoing pair; pdf for the lobe mixture.
   */
  const evalOpaque = (m, alb, n, wo, wi, out) => {
    const nl = n[0] * wi[0] + n[1] * wi[1] + n[2] * wi[2];
    const nv = n[0] * wo[0] + n[1] * wo[1] + n[2] * wo[2];
    if (nl <= 0 || nv <= 0) {
      if (m.wrap > 0 && nv > 0) {
        // light wrapping round into the shadow side
        const w = Math.max(0, (nl + m.wrap) / (1 + m.wrap));
        const k = (w * (1 - m.metal)) / Math.PI;
        out[0] = alb[0] * k;
        out[1] = alb[1] * k;
        out[2] = alb[2] * k;
        return 0;
      }
      out[0] = out[1] = out[2] = 0;
      return 0;
    }
    let hx = wo[0] + wi[0],
      hy = wo[1] + wi[1],
      hz = wo[2] + wi[2];
    const hl = Math.hypot(hx, hy, hz) || 1;
    hx /= hl;
    hy /= hl;
    hz /= hl;
    const nh = Math.max(0, n[0] * hx + n[1] * hy + n[2] * hz);
    const vh = Math.max(0, wo[0] * hx + wo[1] * hy + wo[2] * hz);
    const a = Math.max(m.roughness * m.roughness, 0.0006),
      a2 = a * a;
    const dterm = D(nh, a2) * G1(nl, a2) * G1(nv, a2) / (4 * nl * nv);
    const f0s = 0.08 * m.spec;
    let coatF = 0,
      coatTerm = 0,
      ca2 = 0;
    if (m.coat > 0) {
      const ca = Math.max(m.coatRoughness * m.coatRoughness, 0.0004);
      ca2 = ca * ca;
      coatF = schlick(0.04, vh) * m.coat;
      coatTerm = D(nh, ca2) * G1(nl, ca2) * G1(nv, ca2) / (4 * nl * nv) * coatF;
    }
    const wrapK = m.wrap > 0 ? (nl + m.wrap) / (1 + m.wrap) / nl : 1;
    for (let c = 0; c < 3; c++) {
      const f0 = m.metal ? alb[c] : f0s;
      const F = schlick(f0, vh);
      const diff = ((1 - m.metal) * alb[c] * (1 - F) * wrapK) / Math.PI;
      out[c] = ((diff + F * dterm) * (1 - coatF) + coatTerm) * nl;
    }
    // pdf of the lobe mixture
    const pd = (1 - m.metal) * 0.5,
      pc = m.coat > 0 ? 0.3 : 0;
    const psp = 1 - pd - pc;
    let pdf = pd * (nl / Math.PI) + psp * (D(nh, a2) * nh) / (4 * vh || 1e-6);
    if (pc) pdf += pc * (D(nh, ca2) * nh) / (4 * vh || 1e-6);
    return pdf;
  };
  const sampleGgx = (n, a, wo, out) => {
    const u1 = rnd(),
      u2 = rnd();
    const a2 = a * a;
    const ct = Math.sqrt((1 - u1) / (1 + (a2 - 1) * u1));
    const st = Math.sqrt(1 - ct * ct);
    const ph = 2 * Math.PI * u2;
    const B = basis(n[0], n[1], n[2]);
    const lx = st * Math.cos(ph),
      ly = st * Math.sin(ph);
    const hx = B[0] * lx + B[3] * ly + n[0] * ct;
    const hy = B[1] * lx + B[4] * ly + n[1] * ct;
    const hz = B[2] * lx + B[5] * ly + n[2] * ct;
    const d = wo[0] * hx + wo[1] * hy + wo[2] * hz;
    out[0] = 2 * d * hx - wo[0];
    out[1] = 2 * d * hy - wo[1];
    out[2] = 2 * d * hz - wo[2];
  };
  const sampleCos = (n, out) => {
    const u1 = rnd(),
      u2 = rnd();
    const r = Math.sqrt(u1),
      ph = 2 * Math.PI * u2;
    const B = basis(n[0], n[1], n[2]);
    const lx = r * Math.cos(ph),
      ly = r * Math.sin(ph),
      lz = Math.sqrt(Math.max(0, 1 - u1));
    out[0] = B[0] * lx + B[3] * ly + n[0] * lz;
    out[1] = B[1] * lx + B[4] * ly + n[1] * lz;
    out[2] = B[2] * lx + B[5] * ly + n[2] * lz;
  };

  // Direct light at a point on an opaque skin, with MIS against the BSDF.
  const fcos = [0, 0, 0],
    wi = [0, 0, 0];
  const direct = (m, alb, px, py, pz, n, ng, wo, acc, tp) => {
    for (let i = 0; i < lights.length; i++) {
      const L = lights[i];
      let lx = L.pos[0] - px,
        ly = L.pos[1] - py,
        lz = L.pos[2] - pz;
      const d2 = lx * lx + ly * ly + lz * lz;
      const d = Math.sqrt(d2);
      lx /= d;
      ly /= d;
      lz /= d;
      const s2 = Math.min(1, (L.radius * L.radius) / d2);
      const cosMax = Math.sqrt(1 - s2);
      const u1 = rnd(),
        u2 = rnd();
      const ct = 1 - u1 * (1 - cosMax),
        st = Math.sqrt(Math.max(0, 1 - ct * ct)),
        ph = 2 * Math.PI * u2;
      const B = basis(lx, ly, lz);
      wi[0] = B[0] * st * Math.cos(ph) + B[3] * st * Math.sin(ph) + lx * ct;
      wi[1] = B[1] * st * Math.cos(ph) + B[4] * st * Math.sin(ph) + ly * ct;
      wi[2] = B[2] * st * Math.cos(ph) + B[5] * st * Math.sin(ph) + lz * ct;
      if (ng[0] * wi[0] + ng[1] * wi[1] + ng[2] * wi[2] <= 0 && m.wrap === 0) continue;
      const pl = 1 / (2 * Math.PI * (1 - cosMax));
      const pb = evalOpaque(m, alb, n, wo, wi, fcos);
      if (fcos[0] + fcos[1] + fcos[2] <= 0) continue;
      if (
        intersect(px + ng[0] * EPS, py + ng[1] * EPS, pz + ng[2] * EPS, wi[0], wi[1], wi[2], d, true)
      )
        continue;
      const w = (pl * pl) / (pl * pl + pb * pb);
      const k = w / pl;
      acc[0] += tp[0] * fcos[0] * L.rad[0] * k;
      acc[1] += tp[1] * fcos[1] * L.rad[1] * k;
      acc[2] += tp[2] * fcos[2] * L.rad[2] * k;
    }
  };

  // How lit a point on the floor is (0 to 1 of what it would be with nothing on it).
  const floorLight = (px, pz) => {
    let lit = 0,
      full = 0;
    const py = floorY;
    for (let i = 0; i < lights.length; i++) {
      const L = lights[i];
      let lx = L.pos[0] - px,
        ly = L.pos[1] - py,
        lz = L.pos[2] - pz;
      const d = Math.hypot(lx, ly, lz);
      lx /= d;
      ly /= d;
      lz /= d;
      if (ly <= 0) continue;
      const s2 = Math.min(1, (L.radius * L.radius) / (d * d));
      const cosMax = Math.sqrt(1 - s2);
      const u1 = rnd(),
        u2 = rnd();
      const ct = 1 - u1 * (1 - cosMax),
        st = Math.sqrt(Math.max(0, 1 - ct * ct)),
        ph = 2 * Math.PI * u2;
      const B = basis(lx, ly, lz);
      const wx = B[0] * st * Math.cos(ph) + B[3] * st * Math.sin(ph) + lx * ct;
      const wy = B[1] * st * Math.cos(ph) + B[4] * st * Math.sin(ph) + ly * ct;
      const wz = B[2] * st * Math.cos(ph) + B[5] * st * Math.sin(ph) + lz * ct;
      const e = (L.rad[0] + L.rad[1] + L.rad[2]) * Math.max(0, wy) * (1 - cosMax);
      full += e;
      if (!intersect(px, py + EPS, pz, wx, wy, wz, d, true)) lit += e;
    }
    // sky occlusion (ambient), one cosine sample
    const amb = (stage.ambient[0] + stage.ambient[1] + stage.ambient[2]) * 1.5;
    for (let a = 0; a < 3; a++) {
      full += amb / 3;
      sampleCos([0, 1, 0], wi);
      if (!intersect(px, py + EPS, pz, wi[0], wi[1], wi[2], cam.radius * 6, true)) lit += amb / 3;
    }
    return full > 0 ? lit / full : 1;
  };

  const radiance = out.radiance,
    albedoOut = out.albedo,
    normalOut = out.normal,
    depthOut = out.depth,
    mirrorOut = out.mirror;
  const n = [0, 0, 0],
    ng = [0, 0, 0],
    wo = [0, 0, 0],
    alb = [0, 0, 0],
    nd = [0, 0, 0];
  const acc = [0, 0, 0],
    tp = [0, 0, 0];

  for (let y = index; y < height; y += threads) {
    for (let x = 0; x < width; x++) {
      let R = 0,
        G = 0,
        Bc = 0;
      let A0 = 0,
        A1 = 0,
        A2 = 0,
        N0 = 0,
        N1 = 0,
        N2 = 0,
        Dp = 0,
        Mr = 0;
      for (let s = 0; s < samples; s++) {
        const sx = ((x + rnd()) / width) * 2 - 1;
        const sy = 1 - ((y + rnd()) / height) * 2;
        let dx = cam.f[0] + cam.r[0] * sx * cam.half * cam.aspect + cam.u[0] * sy * cam.half;
        let dy = cam.f[1] + cam.r[1] * sx * cam.half * cam.aspect + cam.u[1] * sy * cam.half;
        let dz = cam.f[2] + cam.r[2] * sx * cam.half * cam.aspect + cam.u[2] * sy * cam.half;
        const dl = Math.hypot(dx, dy, dz);
        dx /= dl;
        dy /= dl;
        dz /= dl;
        let ox = cam.eye[0],
          oy = cam.eye[1],
          oz = cam.eye[2];
        acc[0] = acc[1] = acc[2] = 0;
        tp[0] = tp[1] = tp[2] = 1;
        let lastPdf = 0; // pdf of the BSDF sample that made this ray (0 = camera or delta)
        let inside = -1; // material index of the glass the ray is in
        let first = true;
        let glassHops = 0;
        for (let bounce = 0; bounce <= bounces; bounce++) {
          const hit = intersect(ox, oy, oz, dx, dy, dz, 1e30, false);
          let t = hit ? hT : Infinity;
          // floor
          const floorT =
            hasFloor && dy < 0 && oy > floorY ? (floorY - oy) / dy : Infinity;
          // lights seen directly (only by reflections; the camera does not see them)
          if (!first) {
            const li = lightHit(ox, oy, oz, dx, dy, dz, Math.min(t, floorT));
            if (li >= 0) {
              const L = lights[li];
              const w =
                lastPdf > 0
                  ? (lastPdf * lastPdf) /
                    (lastPdf * lastPdf + conePdf(L, ox, oy, oz) ** 2)
                  : 1;
              acc[0] += tp[0] * L.rad[0] * w;
              acc[1] += tp[1] * L.rad[1] * w;
              acc[2] += tp[2] * L.rad[2] * w;
              break;
            }
          }
          if (floorT < t) {
            const fx = ox + dx * floorT,
              fz = oz + dz * floorT;
            if (first) {
              // The seamless backdrop: its own color, darkened where the model shadows it.
              const bg = bgAt((y + 0.5) / height);
              const k = 1 - stage.floor * (1 - floorLight(fx, fz));
              acc[0] += bg[0] * k;
              acc[1] += bg[1] * k;
              acc[2] += bg[2] * k;
              A0 += bg[0];
              A1 += bg[1];
              A2 += bg[2];
              N1 += 1;
              Dp += floorT;
            } else {
              // A bounce off the floor: its color, lit like the backdrop.
              // The floor is the backdrop: it looks like the backdrop's own color.
              const fb = bgAt(0.75);
              acc[0] += tp[0] * fb[0] * 0.85;
              acc[1] += tp[1] * fb[1] * 0.85;
              acc[2] += tp[2] * fb[2] * 0.85;
            }
            break;
          }
          if (!hit) {
            if (first) {
              const bg = bgAt((y + 0.5) / height);
              acc[0] += bg[0];
              acc[1] += bg[1];
              acc[2] += bg[2];
              A0 += bg[0];
              A1 += bg[1];
              A2 += bg[2];
              N2 += 1;
              Dp += 1e4;
            } else {
              const e = envAt(dy);
              acc[0] += tp[0] * e[0];
              acc[1] += tp[1] * e[1];
              acc[2] += tp[2] * e[2];
            }
            break;
          }
          // The surface under the hit.
          const k = hTri * 9,
            u = hU,
            v = hV,
            w0 = 1 - u - v;
          const px = ox + dx * t,
            py = oy + dy * t,
            pz = oz + dz * t;
          // geometric normal
          {
            const e1x = P[k + 3] - P[k],
              e1y = P[k + 4] - P[k + 1],
              e1z = P[k + 5] - P[k + 2];
            const e2x = P[k + 6] - P[k],
              e2y = P[k + 7] - P[k + 1],
              e2z = P[k + 8] - P[k + 2];
            ng[0] = e1y * e2z - e1z * e2y;
            ng[1] = e1z * e2x - e1x * e2z;
            ng[2] = e1x * e2y - e1y * e2x;
            const l = Math.hypot(ng[0], ng[1], ng[2]) || 1;
            ng[0] /= l;
            ng[1] /= l;
            ng[2] /= l;
          }
          for (let c = 0; c < 3; c++) {
            n[c] = N[k + c] * w0 + N[k + 3 + c] * u + N[k + 6 + c] * v;
            alb[c] = C[k + c] * w0 + C[k + 3 + c] * u + C[k + 6 + c] * v;
          }
          {
            const l = Math.hypot(n[0], n[1], n[2]);
            if (l > 1e-8) {
              n[0] /= l;
              n[1] /= l;
              n[2] /= l;
            } else {
              n[0] = ng[0];
              n[1] = ng[1];
              n[2] = ng[2];
            }
          }
          // Shading normal on the geometric side the smooth normal says is out.
          if (ng[0] * n[0] + ng[1] * n[1] + ng[2] * n[2] < 0) {
            ng[0] = -ng[0];
            ng[1] = -ng[1];
            ng[2] = -ng[2];
          }
          const back = dx * ng[0] + dy * ng[1] + dz * ng[2] > 0; // leaving through the skin
          const mi = M[hTri];
          const m = mats[mi];
          wo[0] = -dx;
          wo[1] = -dy;
          wo[2] = -dz;
          if (first) {
            A0 += alb[0];
            A1 += alb[1];
            A2 += alb[2];
            N0 += n[0];
            N1 += n[1];
            N2 += n[2];
            Dp += t;
            // Glass and smooth metal show the world in them, not their paint:
            // the denoiser must not smear what they reflect or refract.
            if (m.glass || (m.metal && m.roughness < 0.2)) {
              Mr += 1;
              A0 += 1 - alb[0];
              A1 += 1 - alb[1];
              A2 += 1 - alb[2];
            }
          }
          if (m.emit) {
            acc[0] += tp[0] * alb[0] * m.emit;
            acc[1] += tp[1] * alb[1] * m.emit;
            acc[2] += tp[2] * alb[2] * m.emit;
          }
          if (m.glass) {
            // Light that travelled inside glass is colored by what it passed through.
            if (back && inside === mi) {
              for (let c = 0; c < 3; c++) {
                const sigma = -Math.log(clamp(alb[c], 0.02, 1)) * m.density / (cam.radius * 0.5);
                tp[c] *= Math.exp(-sigma * t);
              }
            }
            // Rough dielectric: sample a microfacet, then reflect or refract.
            const nn = back ? [-n[0], -n[1], -n[2]] : [n[0], n[1], n[2]];
            const eta = back ? 1.5 : 1 / 1.5;
            const a = Math.max(m.roughness * m.roughness, 0.0004);
            let mx = nn[0],
              my = nn[1],
              mz = nn[2];
            if (m.roughness > 0.005) {
              const u1 = rnd(),
                u2 = rnd();
              const a2 = a * a;
              const ct = Math.sqrt((1 - u1) / (1 + (a2 - 1) * u1));
              const st = Math.sqrt(1 - ct * ct),
                ph = 2 * Math.PI * u2;
              const B = basis(nn[0], nn[1], nn[2]);
              mx = B[0] * st * Math.cos(ph) + B[3] * st * Math.sin(ph) + nn[0] * ct;
              my = B[1] * st * Math.cos(ph) + B[4] * st * Math.sin(ph) + nn[1] * ct;
              mz = B[2] * st * Math.cos(ph) + B[5] * st * Math.sin(ph) + nn[2] * ct;
            }
            let ci = wo[0] * mx + wo[1] * my + wo[2] * mz;
            if (ci < 0) {
              mx = nn[0];
              my = nn[1];
              mz = nn[2];
              ci = Math.max(0, wo[0] * mx + wo[1] * my + wo[2] * mz);
            }
            const s2t = eta * eta * (1 - ci * ci);
            let F = 1;
            if (s2t < 1) {
              const ct2 = Math.sqrt(1 - s2t);
              const rs = (eta * ci - ct2) / (eta * ci + ct2),
                rp = (ci - eta * ct2) / (ci + eta * ct2);
              F = (rs * rs + rp * rp) / 2;
            }
            const off = (side) => [
              px + ng[0] * EPS * side,
              py + ng[1] * EPS * side,
              pz + ng[2] * EPS * side,
            ];
            if (rnd() < F) {
              dx = 2 * ci * mx - wo[0];
              dy = 2 * ci * my - wo[1];
              dz = 2 * ci * mz - wo[2];
              [ox, oy, oz] = off(back ? -1 : 1);
            } else {
              const ct2 = Math.sqrt(1 - s2t);
              dx = -eta * wo[0] + (eta * ci - ct2) * mx;
              dy = -eta * wo[1] + (eta * ci - ct2) * my;
              dz = -eta * wo[2] + (eta * ci - ct2) * mz;
              const l = Math.hypot(dx, dy, dz) || 1;
              dx /= l;
              dy /= l;
              dz /= l;
              [ox, oy, oz] = off(back ? 1 : -1);
              inside = back ? -1 : mi;
              // tint the transmitted light a little on entry, so thin parts still read
              if (!back)
                for (let c = 0; c < 3; c++) tp[c] *= 0.85 + 0.15 * alb[c];
            }
            lastPdf = 0;
            first = false;
            // Light bounces round inside clear things many times; those hops
            // do not use up the bounces, or thick resin turns black.
            if (glassHops++ < 24) bounce--;
            continue;
          }
          // Opaque: light it directly, then choose the next direction.
          if (back) {
            // hit from inside an opaque part (an overlap): step through
            ox = px + dx * EPS * 2;
            oy = py + dy * EPS * 2;
            oz = pz + dz * EPS * 2;
            first = first && true;
            if (first) {
              A0 = A1 = A2 = 0;
              N0 = N1 = N2 = 0;
              Dp = 0;
            }
            continue;
          }
          direct(m, alb, px, py, pz, n, ng, wo, acc, tp);
          // ambient (sky) as a soft fill, through the BSDF sample below
          const pd = (1 - m.metal) * 0.5,
            pc = m.coat > 0 ? 0.3 : 0;
          const r = rnd();
          if (r < pd) sampleCos(n, nd);
          else if (r < pd + pc)
            sampleGgx(n, Math.max(m.coatRoughness * m.coatRoughness, 0.0004), wo, nd);
          else sampleGgx(n, Math.max(m.roughness * m.roughness, 0.0006), wo, nd);
          if (ng[0] * nd[0] + ng[1] * nd[1] + ng[2] * nd[2] <= 0) break;
          const pdf = evalOpaque(m, alb, n, wo, nd, fcos);
          if (!(pdf > 1e-8)) break;
          tp[0] *= fcos[0] / pdf;
          tp[1] *= fcos[1] / pdf;
          tp[2] *= fcos[2] / pdf;
          // Russian roulette after a few bounces
          if (bounce > 2) {
            const q = Math.min(0.95, Math.max(tp[0], tp[1], tp[2]));
            if (rnd() > q) break;
            tp[0] /= q;
            tp[1] /= q;
            tp[2] /= q;
          }
          ox = px + ng[0] * EPS;
          oy = py + ng[1] * EPS;
          oz = pz + ng[2] * EPS;
          dx = nd[0];
          dy = nd[1];
          dz = nd[2];
          lastPdf = pdf;
          first = false;
        }
        // clamp fireflies
        const mx = Math.max(acc[0], acc[1], acc[2]);
        const lim = 24;
        const sc = mx > lim ? lim / mx : 1;
        R += acc[0] * sc;
        G += acc[1] * sc;
        Bc += acc[2] * sc;
      }
      const i = y * width + x;
      radiance[i * 3] = R / samples;
      radiance[i * 3 + 1] = G / samples;
      radiance[i * 3 + 2] = Bc / samples;
      albedoOut[i * 3] = A0 / samples;
      albedoOut[i * 3 + 1] = A1 / samples;
      albedoOut[i * 3 + 2] = A2 / samples;
      const nl = Math.hypot(N0, N1, N2) || 1;
      normalOut[i * 3] = N0 / nl;
      normalOut[i * 3 + 1] = N1 / nl;
      normalOut[i * 3 + 2] = N2 / nl;
      depthOut[i] = Dp / samples;
      mirrorOut[i] = Mr / samples;
    }
  }
}

/* ------------------------------------------------- denoise and tone ---- */

function finish(raw, job, denoise) {
  const { width: W, height: H } = job;
  const { radiance, albedo, normal, depth, mirror } = raw;
  const px = W * H;
  // Light without paint (radiance over albedo), so the denoiser keeps every painted edge.
  let L = new Float32Array(px * 3);
  for (let i = 0; i < px * 3; i++)
    L[i] = radiance[i] / Math.max(albedo[i], 0.02);
  if (denoise) {
    const tmp = new Float32Array(px * 3);
    for (let pass = 0; pass < 4; pass++) {
      const step = 1 << pass;
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (pass > 0 && mirror[i] > 0.5) {
            // mirrors and glass: only the finest pass, so reflections stay sharp
            tmp[i * 3] = L[i * 3];
            tmp[i * 3 + 1] = L[i * 3 + 1];
            tmp[i * 3 + 2] = L[i * 3 + 2];
            continue;
          }
          let s0 = 0,
            s1 = 0,
            s2 = 0,
            ws = 0;
          const n0 = normal[i * 3],
            n1 = normal[i * 3 + 1],
            n2 = normal[i * 3 + 2];
          const d0 = depth[i];
          const a0 = albedo[i * 3],
            a1 = albedo[i * 3 + 1],
            a2 = albedo[i * 3 + 2];
          for (let dy = -2; dy <= 2; dy++)
            for (let dx = -2; dx <= 2; dx++) {
              const xx = x + dx * step,
                yy = y + dy * step;
              if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
              const j = yy * W + xx;
              const k = [1 / 16, 1 / 4, 3 / 8, 1 / 4, 1 / 16];
              let w = k[dx + 2] * k[dy + 2];
              if (j === i) {
                s0 += L[j * 3] * w;
                s1 += L[j * 3 + 1] * w;
                s2 += L[j * 3 + 2] * w;
                ws += w;
                continue;
              }
              const nd = n0 * normal[j * 3] + n1 * normal[j * 3 + 1] + n2 * normal[j * 3 + 2];
              w *= Math.pow(Math.max(0, nd), 32);
              const dd = Math.abs(depth[j] - d0) / (Math.abs(d0) * 0.02 + 1e-6);
              w *= Math.exp(-dd);
              const da =
                Math.abs(albedo[j * 3] - a0) +
                Math.abs(albedo[j * 3 + 1] - a1) +
                Math.abs(albedo[j * 3 + 2] - a2);
              w *= Math.exp(-da * 6);
              s0 += L[j * 3] * w;
              s1 += L[j * 3 + 1] * w;
              s2 += L[j * 3 + 2] * w;
              ws += w;
            }
          tmp[i * 3] = s0 / ws;
          tmp[i * 3 + 1] = s1 / ws;
          tmp[i * 3 + 2] = s2 / ws;
        }
      L.set(tmp);
    }
  }
  const rgb = new Uint8Array(px * 3);
  const ex = job.exposure;
  const aces = (x) => {
    x *= ex * 0.8;
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0, 1);
  };
  for (let i = 0; i < px * 3; i++) {
    const v = L[i] * Math.max(albedo[i], 0.02);
    rgb[i] = Math.round(clamp(l2s(aces(v)), 0, 1) * 255);
  }
  return rgb;
}

/** Pictures of one size side by side, `columns` to a row, on a thin gap of `gap` color. */
export function tile(pictures, columns = pictures.length, gap = [24, 24, 26]) {
  const w = pictures[0].width,
    h = pictures[0].height,
    g = pictures.length > 1 ? 4 : 0;
  const cols = Math.max(1, Math.min(columns, pictures.length));
  const rows = Math.ceil(pictures.length / cols);
  const W = cols * w + (cols - 1) * g,
    H = rows * h + (rows - 1) * g;
  const rgb = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) rgb.set(gap, i * 3);
  pictures.forEach((p, k) => {
    const ox = (k % cols) * (w + g),
      oy = Math.floor(k / cols) * (h + g);
    for (let y = 0; y < h; y++)
      rgb.set(p.rgb.subarray(y * w * 3, (y + 1) * w * 3), ((oy + y) * W + ox) * 3);
  });
  return { width: W, height: H, rgb, png: encodePng(rgb, W, H) };
}

/* ----------------------------------------------------------------- PNG ---- */

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function encodePng(rgb, w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

if (!isMainThread && workerData?.job) {
  tracer(workerData);
  parentPort.postMessage("done");
}
