/**
 * Parts that are slow and fiddly to write op by op, made from a few settings:
 * hair (a cap and flowing locks, bangs, buns or spikes) and hands (a palm,
 * jointed fingers and a thumb, curled and spread). Each one becomes a list of
 * the studio's ordinary ops (layer, shape, sweep, loft), so the studio needs
 * nothing new, every op is its own undo step, and the agent can read what was
 * made and change it by hand.
 *
 * By default a part goes on a layer of its own, posed just big enough to hold
 * it, so its voxels are as small as they can be (a hand on its own layer is
 * three to five times as crisp as on the body's), and the ops are written in
 * world units with space: "world".
 */

export const GENERATED = ["hair", "hand"];

const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const mul = (a, k) => a.map((v) => v * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a, field = "a direction") => {
  const l = Math.hypot(...a);
  if (!(l > 1e-9)) throw new Error(`${field}: has length 0; give a direction such as [0, -1, 0]`);
  return mul(a, 1 / l);
};
/** a turned about unit axis k by deg degrees (Rodrigues). */
const turn = (a, k, deg) => {
  const t = (deg * Math.PI) / 180,
    c = Math.cos(t),
    s = Math.sin(t);
  return add(add(mul(a, c), mul(cross(k, a), s)), mul(k, dot(k, a) * (1 - c)));
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const rad = (d) => (d * Math.PI) / 180;
const round = (v) =>
  Array.isArray(v) ? v.map(round) : Math.round(v * 10000) / 10000;

function fail(field, why) {
  throw new Error(`${field}: ${why}`);
}
function vec(v, field) {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite))
    fail(field, `needs [x, y, z] (got ${JSON.stringify(v)})`);
  return v;
}
function num(v, field, lo, hi, def) {
  if (v === undefined || v === null) return def;
  if (!Number.isFinite(v) || v < lo || v > hi)
    fail(field, `must be a number from ${lo} to ${hi} (got ${JSON.stringify(v)})`);
  return v;
}
/** The same numbers for the same seed. */
function random(seed) {
  let a = (Math.round(seed) >>> 0) + 0x6d2b79f5;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A #rrggbb color times k. */
function shade(hex, k) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex));
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * k));
  return `#${ch.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** A fine material with no grain (the clay's grain is drawn in layer units, so it would turn to bumps on a small layer). */
const PLAIN = (roughness) => ({
  roughness,
  metalness: 0,
  glow: 0,
  grain: 0,
  edge: 0.1,
  tint: "#ffffff",
  tintMix: 0,
});

/**
 * The layer a part goes on, posed around everything it will hold. `points`
 * are world points, each with the half-thickness that sits around it.
 */
function layerFor(points, o, name, roughness) {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (const [p, r] of points)
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], p[i] - r);
      hi[i] = Math.max(hi[i], p[i] + r);
    }
  const at = lo.map((v, i) => (v + hi[i]) / 2);
  const half = Math.max(...hi.map((v, i) => (v - lo[i]) / 2));
  const scale = clamp(half * 1.08 + 0.01, 0.1, 1);
  if (half * 1.02 > scale)
    fail(
      o.what,
      `is ${round(half * 2)} across, bigger than one layer holds (2); make it smaller`,
    );
  const detail = o.detail ?? 128;
  if (![64, 96, 128, 160, 192].includes(detail))
    fail(`${o.what}.detail`, "must be 64, 96, 128, 160 or 192");
  return {
    scale,
    ops: [
      { do: "layer", action: "add", detail, name },
      { do: "layer", action: "pose", position: round(at), scale: round(scale) },
      { do: "layer", action: "finish", finish: o.finish ?? PLAIN(roughness) },
    ],
  };
}

/* ---------------- hair ---------------- */

const HAIR_STYLES = {
  short: { drop: 0.35, volume: 0.1, fringe: 0.4, flip: 0, locks: 18 },
  bob: { drop: 1.0, volume: 0.16, fringe: 0.2, flip: 0.45, locks: 20 },
  long: { drop: 2.6, volume: 0.14, fringe: 0.22, flip: 0.15, locks: 22 },
  swept: { drop: 0.6, volume: 0.14, fringe: 0.42, flip: 0.1, locks: 18, part: 0.6 },
  spiky: { drop: 0.3, volume: 0.12, length: 0.95, locks: 22 },
};

export const HAIR_HELP = `{ do: "hair", head: { at: [x, y, z], size: r or [rx, ry, rz] }, style, ... } grows a head of hair from a few settings: a cap that frames the face, then locks that flow from the crown over the skull and fall with weight, bangs over the forehead, and buns or spikes if asked. Every lock is a flat loft that tapers to its tip, so the hair reads as clumps with grooves between them, the way a sculptor does stylized hair.
  head: the skull as a sphere or an ellipsoid (world units; an armature's head joint [x, y, z, r] works as at and size). Front is +z.
  style: ${Object.keys(HAIR_STYLES).join(" | ")} (default bob). Any of these overrides it:
  drop: how far below the middle of the head the locks end, in head radii (0.2 to 4: 0.35 ear, 1 chin, 2.6 shoulders)
  volume: how far the hair stands off the skull (0 to 0.4 of the radius)
  locks: how many locks round the head (6 to 40); bangs: how many over the forehead (0 to 12, default about a third of locks)
  fringe: where the bangs end, 0 (at the brow) to 1 (up at the crown)
  part: -1 to 1, 0 a center part, the sign is the side the bangs sweep to
  flip: -1 to 1, the tips flick out (+) or curl under (-)
  buns: 0, 1 (on top) or 2 (one each side); length: how long spikes are, in head radii (spiky only)
  color, finish (a layer finish; default plain with roughness 0.45), seed, detail (default 128), layer: "new" (default, its own posed layer) or "active" (drawn on the active layer as it is), name (default "hair").
  It answers with the layer and the ops made. Put the face on its own layer first: the cap is cut away round the face, but only on the hair's layer.`;

export function hair(o) {
  o = { ...o, what: "hair" };
  const preset = HAIR_STYLES[o.style ?? "bob"];
  if (!preset)
    fail("hair.style", `must be one of ${Object.keys(HAIR_STYLES).join(", ")}`);
  if (!o.head || typeof o.head !== "object")
    fail("hair.head", "needs { at: [x, y, z], size: r or [rx, ry, rz] }");
  const c = vec(o.head.at, "hair.head.at");
  const r = Array.isArray(o.head.size)
    ? vec(o.head.size, "hair.head.size")
    : [o.head.size, o.head.size, o.head.size];
  if (!r.every((v) => Number.isFinite(v) && v >= 0.04 && v <= 0.9))
    fail("hair.head.size", "each radius must be from 0.04 to 0.9");
  const spiky = (o.style ?? "bob") === "spiky";
  const drop = num(o.drop, "hair.drop", 0.2, 4, preset.drop);
  const volume = num(o.volume, "hair.volume", 0, 0.4, preset.volume);
  const locks = Math.round(num(o.locks, "hair.locks", 6, 40, preset.locks));
  const bangs = Math.round(
    num(o.bangs, "hair.bangs", 0, 12, spiky ? 0 : Math.round(locks / 3)),
  );
  const fringe = num(o.fringe, "hair.fringe", 0, 1, preset.fringe ?? 0.4);
  const part = num(o.part, "hair.part", -1, 1, preset.part ?? 0);
  const flip = num(o.flip, "hair.flip", -1, 1, preset.flip ?? 0);
  const buns = Math.round(num(o.buns, "hair.buns", 0, 2, 0));
  const spike = num(o.length, "hair.length", 0.2, 2, preset.length ?? 0.9);
  const color = o.color ?? "#f2cf72";
  const rand = random(o.seed ?? 7);
  const jit = (amt) => 1 + (rand() * 2 - 1) * amt;
  const R = Math.max(...r);

  // A point on the skull at azimuth az (0 front, 90 the +x side) and
  // elevation el, puffed out by `puff` of the radius.
  const skull = (az, el, puff = 0) => [
    c[0] + r[0] * (1 + puff) * Math.cos(rad(el)) * Math.sin(rad(az)),
    c[1] + r[1] * (1 + puff * 0.7) * Math.sin(rad(el)),
    c[2] + r[2] * (1 + puff) * Math.cos(rad(el)) * Math.cos(rad(az)),
  ];
  const outward = (p) =>
    norm([
      (p[0] - c[0]) / (r[0] * r[0]),
      (p[1] - c[1]) / (r[1] * r[1]),
      (p[2] - c[2]) / (r[2] * r[2]),
    ]);

  const lofts = []; // { path, size: [[w, t]...], up }
  const sweeps = [];
  const ring = (2 * Math.PI * Math.sqrt((r[0] * r[0] + r[2] * r[2]) / 2)) / locks;
  const thick = (w) => Math.max(w * 0.46, 0.026 * R, 0.012);

  if (spiky) {
    // Spikes over the top of the head, on a sunflower spiral so none line
    // up, swept up and back like a flame; the ones over the brow lean forward.
    const n = locks;
    for (let i = 0; i < n; i++) {
      const el = 88 - Math.sqrt((i + 0.5) / n) * 78; // crown down to the hairline
      const az = (i * 137.508 + part * 40) % 360;
      const fwd = Math.cos(rad(az));
      if (fwd > 0.6 && el < 30) continue; // keep the face clear
      const root = skull(az, el, volume * 0.4);
      const nrm = outward(root);
      const len = spike * R * jit(0.22) * (0.75 + 0.35 * Math.sin(rad(el)));
      const sweep = fwd > 0.5 ? [0, -0.15, 0.55] : [0, 0.55, -0.6];
      const dir = norm(add(mul(nrm, 0.75), sweep));
      const mid = add(root, add(mul(nrm, len * 0.3), mul(dir, len * 0.25)));
      const tip = add(root, mul(dir, len));
      const w = ring * 1.5 * jit(0.2);
      lofts.push({
        path: [root, mid, tip],
        size: [
          [w, thick(w)],
          [w * 0.62, thick(w) * 0.8],
          [0.02, 0.02],
        ],
        up: nrm,
      });
    }
  } else {
    // Locks round the back and sides: up over the skull from the crown,
    // then down with weight once past the widest part.
    const front = 50; // half the angle the bangs cover
    const yEnd = c[1] - drop * r[1];
    for (let i = 0; i < locks; i++) {
      const az = front + ((360 - 2 * front) * (i + 0.5)) / locks + (rand() - 0.5) * 6;
      const elRoot = 78 + rand() * 8;
      // Every other lock sits a little prouder, so they lie over each other.
      const lift = (i % 2 ? 0.05 : 0) + rand() * 0.03;
      const path = [];
      for (let t = 0; t <= 1.0001; t += 0.2) {
        const el = elRoot * (1 - t);
        path.push(skull(az, el, volume * (0.35 + 0.65 * t) + lift * t));
      }
      // The fall: straight down, hugging in a little under the skull.
      const eq = path[path.length - 1];
      const fall = (c[1] - yEnd) * jit(0.12);
      const steps = Math.max(1, Math.ceil(fall / (0.35 * r[1])));
      const out = norm([eq[0] - c[0], 0, eq[2] - c[2]]);
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const y = c[1] - fall * t;
        const hug = 0.1 * Math.min(1, (c[1] - y) / r[1]) * (1 - 0.6 * Math.max(0, (c[1] - y) / r[1] - 1));
        // Below the chin, hair behind the ears falls back over the shoulders.
        const below = Math.max(0, (c[1] - y) / r[1] - 1);
        const back = Math.cos(rad(az)) < 0.2 ? 0.3 * below * r[2] : 0;
        const p = [
          eq[0] - out[0] * hug * r[0] + out[0] * 0.12 * below * r[0],
          y,
          eq[2] - out[2] * hug * r[2] - back,
        ];
        path.push(p);
      }
      // The tip flicks out or curls under.
      const end = path[path.length - 1];
      path[path.length - 1] = add(end, add(mul(out, flip * 0.22 * R), [0, Math.abs(flip) * 0.1 * R, 0]));
      const w = ring * 0.6 * jit(0.2);
      const n = path.length;
      lofts.push({
        path,
        size: path.map((_, k) => {
          const t = k / (n - 1);
          const ww = w * (t < 0.15 ? 0.7 + t * 2 : 1 - 0.75 * Math.pow(Math.max(0, t - 0.6) / 0.4, 1.6));
          return [Math.max(ww, 0.02), thick(w) * (1 - 0.3 * t)];
        }),
        up: outward(path[0]),
      });
    }
    // Bangs: from the crown forward and down over the forehead, swept to
    // the side of the part.
    for (let i = 0; i < bangs; i++) {
      const u = bangs === 1 ? 0 : (i / (bangs - 1)) * 2 - 1; // -1 .. 1 across the brow
      const az0 = u * front * 0.95 + part * 18;
      const elEnd = 8 + fringe * 55 + (1 - u * u) * 4 + (rand() - 0.5) * 6;
      const elRoot = 80 + rand() * 6;
      const path = [];
      for (let t = 0; t <= 1.0001; t += 0.2) {
        const el = elRoot + (elEnd - elRoot) * t;
        const az = az0 + part * 22 * t * t;
        path.push(skull(az, el, volume * (0.4 + 0.6 * t) + 0.04));
      }
      // The tip lifts off the brow a little, the way a fringe hangs.
      const last = path[path.length - 1];
      path[path.length - 1] = add(last, [0, -0.04 * R, 0.05 * R]);
      const w = ring * 0.7 * jit(0.2);
      const n = path.length;
      lofts.push({
        path,
        size: path.map((_, k) => {
          const t = k / (n - 1);
          return [Math.max(w * (t < 0.6 ? 1 : 1 - 0.7 * ((t - 0.6) / 0.4)), 0.02), thick(w) * (1 - 0.25 * t)];
        }),
        up: outward(path[0]),
      });
    }
  }
  // Buns: a coil that grows round and rises to a dome.
  for (let b = 0; b < buns; b++) {
    const side = buns === 1 ? 0 : b === 0 ? 1 : -1;
    const base = buns === 1 ? skull(0, 85, volume) : skull(side * 62, 52, volume);
    const up = outward(base);
    const a = norm(cross(up, Math.abs(up[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]));
    const bb = cross(up, a);
    const rb = R * 0.42;
    const path = [];
    for (let s = 0; s <= 40; s++) {
      const t = s / 40;
      const ang = t * 4 * Math.PI * (side < 0 ? -1 : 1);
      const rr = rb * (1 - 0.82 * t);
      const h = rb * 0.2 + rb * 0.85 * Math.sin((t * Math.PI) / 2);
      path.push(add(base, add(add(mul(a, rr * Math.cos(ang)), mul(bb, rr * Math.sin(ang))), mul(up, h))));
    }
    sweeps.push({ path, radius: [rb * 0.34, rb * 0.3, rb * 0.22], end: "ball" });
  }

  // The layer: round everything, the cap and the face window.
  const capAt = add(c, [0, 0.05 * r[1], -0.03 * r[2]]);
  const capSize = r.map((v) => v * (1 + volume * 0.55));
  const pts = [
    [capAt, Math.max(...capSize)],
    ...lofts.flatMap((l) => l.path.map((p, k) => [p, Math.max(...l.size[k])])),
    ...sweeps.flatMap((s) => s.path.map((p) => [p, s.radius[0]])),
  ];
  const own = (o.layer ?? "new") === "new";
  const made = own ? layerFor(pts, o, o.name ?? "hair", 0.45) : { ops: [], scale: 1 };
  const W = own ? { space: "world" } : {};
  const ops = [...made.ops];
  // A cut may reach past the layer's box; it is kept to what the layer allows.
  const fit = (v) => v.map((x) => Math.min(x, 0.88 * made.scale));
  // The cap a shade darker than the locks, so the gaps between them read as depth.
  ops.push({ do: "shape", shape: "sphere", at: round(capAt), size: round(capSize), color: o.capColor ?? shade(color, 0.78), blend: 0, ...W });
  {
    // The face window, an oval cut from the brow down, so the hair frames it.
    ops.push({
      do: "shape",
      shape: "sphere",
      at: round(add(c, [0, -0.52 * r[1], 0.82 * r[2]])),
      size: round(fit([0.9 * r[0], 1.0 * r[1], 0.92 * r[2]])),
      mode: "cut",
      blend: 0.03 * R,
      ...W,
    });
  }
  // Nothing of the cap hangs below the locks.
  const below = spiky ? c[1] - 0.45 * r[1] : Math.max(c[1] - drop * r[1], c[1] - 0.95 * r[1]);
  if (below > c[1] - 1.0 * r[1]) {
    const h = 0.6 * r[1];
    ops.push({
      do: "shape",
      shape: "box",
      at: round([c[0], below - h, c[2]]),
      size: round(fit([r[0] * 1.4, h, r[2] * 1.4])),
      mode: "cut",
      blend: 0.02 * R,
      ...W,
    });
  }
  // Dabs close together along each lock, so its sides are smooth and not beaded.
  const step = round(Math.max(0.004, 0.006) * made.scale);
  for (const l of lofts)
    ops.push({
      do: "loft",
      path: round(l.path),
      size: round(l.size),
      up: round(l.up),
      step,
      color,
      blend: 0.012 * R,
      ...W,
    });
  for (const s of sweeps)
    ops.push({ do: "sweep", path: round(s.path), radius: round(s.radius), end: s.end, color, blend: 0.02 * R, ...W });
  return {
    ops: floorSizes(ops, made.scale),
    summary: {
      made: "hair",
      layer: own ? (o.name ?? "hair") : "active",
      locks: lofts.length,
      buns,
      steps: ops.length,
      voxel: round((2 * made.scale) / ((o.detail ?? 128) - 1)),
    },
  };
}

/* ---------------- hands ---------------- */

export const HAND_HELP = `{ do: "hand", at: [x, y, z], point: [x, y, z], palm: [x, y, z], ... } makes a hand at the wrist: a palm with a thumb pad, knuckles in an arc, jointed fingers that taper and a thumb that comes off the side of the palm, curled and spread as asked.
  at: the wrist (world units). point: which way the fingers point. palm: which way the palm faces (straightened against point).
  side: "right" (default) or "left", which side the thumb is on. length: wrist to fingertip (0.08 to 0.9, default 0.3).
  fingers: 3, 4 or 5 with the thumb (default 5; 4 for a cartoon hand). curl: 0 open to 1 a fist (default 0.25). spread: 0 to 1 how far the fingers fan (default 0.35). thumb: 0 to 1 how far the thumb folds across the palm (default 0.3). chunk: 0.6 to 1.6, how thick the fingers are (default 1; 1.3 and up is cartoony). nails: true lays a flat nail on each tip.
  color, nailColor, finish, seed, detail (default 128), layer: "new" (default, its own posed layer) or "active", name (default "hand R" or "hand L"), mirror: "x" (a second hand mirrored across x = 0, on its own layer).
  Place the wrist at the end of the arm and point the fingers the way the forearm runs; palm [0, 0, 1] faces the viewer.`;

export function hand(o) {
  o = { ...o, what: "hand" };
  const W = vec(o.at, "hand.at");
  const D = norm(vec(o.point ?? [0, -1, 0], "hand.point"), "hand.point");
  let F = vec(o.palm ?? [0, 0, 1], "hand.palm");
  F = sub(F, mul(D, dot(F, D)));
  if (Math.hypot(...F) < 1e-6) fail("hand.palm", "must not point the same way as point");
  F = norm(F);
  const side = o.side ?? "right";
  if (side !== "right" && side !== "left") fail("hand.side", 'must be "right" or "left"');
  // Toward the thumb.
  const T = side === "right" ? cross(F, D) : cross(D, F);
  const L = num(o.length, "hand.length", 0.08, 0.9, 0.3);
  const fingers = o.fingers ?? 5;
  if (![3, 4, 5].includes(fingers)) fail("hand.fingers", "must be 3, 4 or 5");
  const curl = num(o.curl, "hand.curl", 0, 1, 0.25);
  const spread = num(o.spread, "hand.spread", 0, 1, 0.35);
  const fold = num(o.thumb, "hand.thumb", 0, 1, 0.3);
  const chunk = num(o.chunk, "hand.chunk", 0.6, 1.6, 1);
  const color = o.color ?? "#e8b79c";
  const rand = random(o.seed ?? 3);
  const jit = (a) => 1 + (rand() * 2 - 1) * a;

  const P = 0.44 * L; // palm length
  const halfW = 0.2 * L * (fingers === 5 ? 1 : 0.95);
  const lofts = [],
    sweeps = [],
    shapes = [];
  // Palm: a flat loft from the wrist to the knuckles, wider at the knuckles.
  lofts.push({
    // The core of the palm, kept inside the finger bones so its edges are theirs.
    path: [add(W, mul(D, P * 0.05)), add(W, mul(D, P * 0.45)), add(W, mul(D, P * 0.8))],
    size: [
      [halfW * 0.55, 0.085 * L * chunk],
      [halfW * 0.75, 0.095 * L * chunk],
      [halfW * 0.45, 0.06 * L * chunk],
    ],
    up: F,
  });
  // The thumb pad (thenar) and the heel of the hand.
  shapes.push({ at: add(add(add(W, mul(D, P * 0.3)), mul(T, halfW * 0.5)), mul(F, 0.05 * L)), size: 0.075 * L * chunk });
  shapes.push({ at: add(add(add(W, mul(D, P * 0.22)), mul(T, -halfW * 0.5)), mul(F, 0.04 * L)), size: 0.06 * L * chunk });

  // Fingers, from the index (thumb side) to the little one.
  const n = fingers - 1;
  const lengths = { 2: [1, 0.92], 3: [0.97, 1, 0.85], 4: [0.94, 1, 0.95, 0.76] }[n];
  const bend = [48, 72, 46];
  const tips = [];
  for (let i = 0; i < n; i++) {
    const u = n === 1 ? 0 : 1 - (2 * i) / (n - 1); // +1 at the index, -1 at the little finger
    const knuckle = add(
      add(W, mul(D, P * (0.98 - 0.08 * Math.abs(u) - (u < 0 ? 0.05 * -u : 0)))),
      mul(T, u * halfW * 0.74),
    );
    let dir = norm(turn(D, F, u * spread * 18));
    const axis = norm(cross(dir, F)); // bending about this takes the finger toward the palm
    // Chunky (cartoon) fingers are shorter as well as thicker.
    const Lf = (0.56 * L * lengths[i] * jit(0.03)) / (0.6 + 0.4 * chunk);
    const seg = [0.46, 0.3, 0.24].map((k) => k * Lf);
    const c0 = curl * jit(0.08);
    const path = [knuckle];
    let p = knuckle;
    for (let j = 0; j < 3; j++) {
      dir = norm(turn(dir, axis, bend[j] * c0));
      p = add(p, mul(dir, seg[j]));
      path.push(p);
    }
    const rr = 0.06 * L * chunk * (i === n - 1 && n > 2 ? 0.86 : 1);
    // The bone through the palm, from near the wrist to the knuckle, so the
    // palm takes its shape from the fingers and has no hard edge where they start.
    const root = add(add(add(W, mul(D, P * 0.12)), mul(T, u * halfW * 0.35)), mul(F, -0.01 * L));
    sweeps.push({ path: [root, ...path], radius: [rr * 1.05, rr * 1.12, rr * 0.93, rr * 0.86, rr * 0.8] });
    // A knuckle on the back of the hand.
    shapes.push({ at: add(knuckle, mul(F, -0.035 * L)), size: rr * 0.95 });
    tips.push({ tip: p, dir, rr: rr * 0.8 });
  }
  // The thumb: off the side of the palm, two joints.
  {
    const base = add(add(add(W, mul(D, P * 0.22)), mul(T, halfW * 0.78)), mul(F, 0.04 * L));
    let dir = norm(add(add(mul(D, 0.85), mul(T, 0.5)), mul(F, 0.3 + 0.4 * fold)));
    // Folding swings it across the palm.
    dir = norm(turn(dir, F, fold * 35 * (side === "right" ? -1 : 1)));
    const axis = norm(cross(dir, F));
    const seg = [0.2, 0.16, 0.13].map((k) => k * L);
    const path = [base];
    let p = base;
    for (let j = 0; j < 3; j++) {
      if (j) dir = norm(turn(dir, axis, (18 + 30 * curl) * (0.5 + fold)));
      p = add(p, mul(dir, seg[j]));
      path.push(p);
    }
    const rr = 0.062 * L * chunk;
    sweeps.push({ path, radius: [rr * 1.15, rr * 1.02, rr * 0.92, rr * 0.82] });
    tips.push({ tip: p, dir, rr: rr * 0.82 });
  }

  const pts = [
    ...lofts.flatMap((l) => l.path.map((p, k) => [p, Math.max(...l.size[k])])),
    ...sweeps.flatMap((s) => s.path.map((p) => [p, s.radius[0]])),
    ...shapes.map((s) => [s.at, s.size]),
  ];
  const own = (o.layer ?? "new") === "new";
  const name = o.name ?? (side === "right" ? "hand R" : "hand L");
  const made = own ? layerFor(pts, o, name, 0.5) : { ops: [], scale: 1 };
  const Wd = own ? { space: "world" } : {};
  const blend = 0.03 * L;
  const ops = [...made.ops];
  const step = round(0.006 * made.scale);
  for (const l of lofts)
    ops.push({ do: "loft", path: round(l.path), size: round(l.size), up: round(l.up), step, color, blend, ...Wd });
  for (const s of shapes)
    ops.push({ do: "shape", shape: "sphere", at: round(s.at), size: round(s.size), color, blend, ...Wd });
  for (const s of sweeps)
    ops.push({ do: "sweep", path: round(s.path), radius: round(s.radius), ...(s.end ? { end: s.end } : {}), color, blend: blend * 0.8, ...Wd });
  if (o.nails)
    for (const t of tips) {
      // A flat nail on the back of the last joint, just short of the tip.
      const back = norm(sub(mul(F, -1), mul(t.dir, dot(mul(F, -1), t.dir))));
      const at = add(add(t.tip, mul(t.dir, -t.rr * 0.55)), mul(back, t.rr * 0.82));
      ops.push({
        do: "loft",
        path: round([add(at, mul(t.dir, -t.rr * 0.5)), add(at, mul(t.dir, t.rr * 0.35))]),
        size: round([
          [t.rr * 0.62, Math.max(t.rr * 0.16, 0.0005)],
          [t.rr * 0.58, Math.max(t.rr * 0.16, 0.0005)],
        ]),
        up: round(back),
        step: round(0.006 * made.scale),
        color: o.nailColor ?? "#f2c9bd",
        blend: 0,
        ...Wd,
      });
    }
  const out = {
    ops: floorSizes(ops, made.scale),
    summary: {
      made: "hand",
      layer: own ? name : "active",
      side,
      fingers,
      steps: ops.length,
      voxel: round((2 * made.scale) / ((o.detail ?? 128) - 1)),
    },
  };
  if (o.mirror === "x") {
    const flipX = (v) => (v ? [-v[0], v[1], v[2]] : v);
    const other = hand({
      ...o,
      mirror: undefined,
      at: flipX(o.at),
      point: flipX(o.point ?? [0, -1, 0]),
      palm: flipX(o.palm ?? [0, 0, 1]),
      side: side === "right" ? "left" : "right",
      name: o.name ? `${o.name} 2` : undefined,
    });
    if (!own) fail("hand.mirror", 'needs layer "new": each hand gets its own layer');
    out.ops.push(...other.ops);
    out.summary = { ...out.summary, mirrored: other.summary.layer, steps: out.ops.length };
  } else if (o.mirror !== undefined) fail("hand.mirror", 'must be "x"');
  return out;
}

/**
 * Keeps every size at or above what the studio takes on a layer posed at
 * `scale` (half-sizes 0.02, sweep radii 0.01, in that layer's units).
 */
function floorSizes(ops, scale) {
  const lift = (v, m) => (Array.isArray(v) ? v.map((x) => lift(x, m)) : Math.max(v, m));
  return ops.map((op) => {
    if (op.do === "loft") return { ...op, size: round(lift(op.size, 0.0205 * scale)) };
    if (op.do === "shape" && op.size !== undefined)
      return { ...op, size: round(lift(op.size, 0.0205 * scale)) };
    if (op.do === "sweep") return { ...op, radius: round(lift(op.radius, 0.0103 * scale)) };
    return op;
  });
}

/** Turns a generated op into the studio ops it stands for. */
export function expand(op) {
  if (op?.do === "hair") return hair(op);
  if (op?.do === "hand") return hand(op);
  return null;
}
