import { test } from "node:test";
import assert from "node:assert/strict";
import { expand, GENERATED } from "../generators.mjs";
import { gif } from "../video.mjs";

/**
 * Walks generated ops the way the studio would: every shape, loft and sweep
 * is written in world space onto the layer that the last pose made, so its
 * sizes divided by that layer's scale must sit inside the studio's limits.
 */
function checkLimits(ops) {
  let scale = null;
  let layers = 0;
  for (const op of ops) {
    for (const v of JSON.stringify(op).match(/-?[\d.]+(e-?\d+)?/g) ?? [])
      assert.ok(Number.isFinite(Number(v)), `a number that is not finite in ${op.do}`);
    if (op.do === "layer" && op.action === "add") {
      layers++;
      scale = null;
      assert.ok([64, 96, 128, 160, 192].includes(op.detail), `detail ${op.detail}`);
    }
    if (op.do === "layer" && op.action === "pose") {
      assert.ok(op.scale >= 0.1 && op.scale <= 1, `pose scale ${op.scale}`);
      scale = op.scale;
    }
    if (op.do === "shape") {
      assert.equal(op.space, "world");
      for (const s of [op.size].flat()) {
        const u = s / scale;
        assert.ok(u >= 0.02 && u <= 0.9, `${op.shape} half-size ${u} in layer units`);
      }
    }
    if (op.do === "stroke") {
      assert.equal(op.space, "world");
      const u = op.radius / scale;
      assert.ok(u >= 0.005 && u <= 0.7, `stroke radius ${u} in layer units`);
      assert.ok(op.within / scale <= 2, `stroke within ${op.within / scale} in layer units`);
      assert.ok(op.strokes.length >= 1 && op.strokes.length <= 400);
    }
    if (op.do === "loft") {
      assert.ok(op.path.length >= 2 && op.path.length === op.size.length);
      for (const s of op.size.flat()) {
        const u = s / scale;
        assert.ok(u >= 0.02 && u <= 0.9, `loft size ${u} in layer units`);
      }
      assert.ok(op.step > 0);
    }
    if (op.do === "sweep") {
      for (const r of [op.radius].flat()) {
        const u = r / scale;
        assert.ok(u >= 0.01 && u <= 0.6, `sweep radius ${u} in layer units`);
      }
    }
  }
  return layers;
}

test("generated ops are listed", () => {
  assert.deepEqual(GENERATED, ["hair", "hand", "head"]);
  assert.equal(expand({ do: "shape" }), null);
});

for (const style of ["short", "bob", "long", "swept", "spiky"])
  test(`hair ${style} stays inside the studio's limits`, () => {
    const { ops, summary } = expand({
      do: "hair",
      head: { at: [0, 1.6, 0.05], size: [0.2, 0.24, 0.22] },
      style,
      buns: style === "bob" ? 2 : 0,
    });
    assert.equal(summary.made, "hair");
    assert.equal(summary.steps, ops.length);
    assert.equal(checkLimits(ops), 1);
    assert.ok(ops.filter((o) => o.do === "loft").length >= 10, "enough locks");
  });

test("hair fits small and big heads, and says so when one layer is too small", () => {
  for (const size of [0.06, 0.3]) checkLimits(expand({ do: "hair", head: { at: [0, 1, 0], size }, style: "long" }).ops);
  assert.throws(() => expand({ do: "hair", head: { at: [0, 1, 0], size: 0.6 }, style: "long" }), /bigger than one layer holds/);
});

test("hair is the same for the same seed", () => {
  const a = expand({ do: "hair", head: { at: [0, 1, 0], size: 0.2 }, seed: 4 });
  const b = expand({ do: "hair", head: { at: [0, 1, 0], size: 0.2 }, seed: 4 });
  const c = expand({ do: "hair", head: { at: [0, 1, 0], size: 0.2 }, seed: 5 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

for (const fingers of [3, 4, 5])
  test(`hand with ${fingers} fingers stays inside the studio's limits`, () => {
    const { ops, summary } = expand({
      do: "hand",
      at: [0.4, 1.1, 0],
      point: [1, -0.3, 0],
      palm: [0, 0, 1],
      fingers,
      curl: 0.6,
      nails: true,
    });
    assert.equal(summary.fingers, fingers);
    checkLimits(ops);
    // one sweep per finger and the thumb
    assert.equal(ops.filter((o) => o.do === "sweep").length, fingers);
  });

test("a mirrored hand makes a second layer on the other side", () => {
  const { ops, summary } = expand({ do: "hand", at: [0.4, 1.1, 0], point: [1, 0, 0], palm: [0, 0, 1], mirror: "x" });
  assert.equal(checkLimits(ops), 2);
  assert.equal(summary.mirrored, "hand L");
  const poses = ops.filter((o) => o.do === "layer" && o.action === "pose");
  assert.ok(Math.abs(poses[0].position[0] + poses[1].position[0]) < 1e-3);
});

for (const style of ["real", "stylized", "cartoon"])
  for (const size of [0.1, 0.6, 1.6])
    test(`head ${style} at size ${size} stays inside the studio's limits`, () => {
      const { ops, summary } = expand({ do: "head", at: [0, 1.2, 0], size, style, age: 0.6, neck: size === 0.6 ? 0.5 : 0 });
      assert.equal(summary.made, "head");
      assert.equal(summary.steps, ops.length);
      // the head layer and the eyes layer
      assert.equal(checkLimits(ops), 2);
      const eyes = ops.filter((o) => o.shape === "eye");
      assert.equal(eyes.length, 4, "two eyeballs, each with a cornea");
      assert.ok(ops.some((o) => o.do === "stroke" && o.tool === "crease"), "creases laid on the skin");
      assert.ok(ops.some((o) => o.do === "stroke" && o.tool === "clay" && o.color), "brows in clay");
      // everything on the head layer comes before the eyes layer is added
      const second = ops.findLastIndex((o) => o.do === "layer" && o.action === "add");
      assert.ok(ops.slice(second).every((o) => o.do === "layer" || o.shape === "eye"));
    });

test("a head turns with facing and up, and stays the same for the same settings", () => {
  const a = expand({ do: "head", at: [0, 1, 0], size: 0.5 });
  const b = expand({ do: "head", at: [0, 1, 0], size: 0.5, facing: [1, 0, 0] });
  assert.deepEqual(a, expand({ do: "head", at: [0, 1, 0], size: 0.5 }));
  // the nose tip is the shape farthest along facing
  const tip = (ops, f) => Math.max(...ops.filter((o) => o.do === "shape" && o.mode !== "cut").map((o) => o.at[0] * f[0] + o.at[1] * f[1] + o.at[2] * f[2]));
  assert.ok(Math.abs(tip(a.ops, [0, 0, 1]) - tip(b.ops, [1, 0, 0])) < 1e-3);
  checkLimits(b.ops);
  checkLimits(expand({ do: "head", at: [0, 1, 0], size: 0.5, facing: [0, -0.3, 1], up: [0.2, 1, 0] }).ops);
});

test("head settings move the parts they name", () => {
  const open = (o) => {
    const cut = expand({ do: "head", at: [0, 0, 0], size: 1, ...o }).ops.find((op) => op.do === "sweep" && op.mode === "cut");
    return Math.max(...cut.radius);
  };
  assert.ok(open({ open: 1 }) > open({ open: 0 }));
  const ears = (o) => expand({ do: "head", at: [0, 0, 0], size: 1, ...o }).ops.filter((op) => op.shape === "ear").length;
  assert.equal(ears({}), 2);
  assert.equal(ears({ ears: 0 }), 0);
  const brows = (o) => expand({ do: "head", at: [0, 0, 0], size: 1, ...o }).ops.filter((op) => op.do === "stroke" && op.tool === "clay").length;
  assert.equal(brows({ brows: 0 }), 0);
  const creases = (o) => expand({ do: "head", at: [0, 0, 0], size: 1, ...o }).ops.filter((op) => op.do === "stroke").length;
  assert.ok(creases({ age: 1 }) > creases({ age: 0 }));
});

test("bad settings are refused with the field named", () => {
  assert.throws(() => expand({ do: "head", at: [0, 1] }), /head.at/);
  assert.throws(() => expand({ do: "head", at: [0, 1, 0], style: "anime" }), /head.style/);
  assert.throws(() => expand({ do: "head", at: [0, 1, 0], eyes: 3 }), /head.eyes/);
  assert.throws(() => expand({ do: "head", at: [0, 1, 0], facing: [0, 1, 0] }), /head.up/);
  assert.throws(() => expand({ do: "head", at: [0, 1, 0], layer: "active" }), /head.layer/);
  assert.throws(() => expand({ do: "hair", head: { at: [0, 1] } }), /head/);
  assert.throws(() => expand({ do: "hair", head: { at: [0, 1, 0], size: 0.2 }, style: "mohawk" }), /style/);
  assert.throws(() => expand({ do: "hand", at: [0, 1, 0], point: [0, 0, 0], palm: [0, 0, 1] }), /point/);
  assert.throws(() => expand({ do: "hand", at: [0, 1, 0], point: [1, 0, 0], palm: [0, 0, 1], fingers: 7 }), /fingers/);
});

/** Reads a GIF back: its size, how many frames and the first frame's pixels (palette indices to RGB). */
function readGif(bytes) {
  const b = Buffer.from(bytes);
  assert.equal(b.subarray(0, 6).toString(), "GIF89a");
  const w = b.readUInt16LE(6),
    h = b.readUInt16LE(8);
  const flags = b[10];
  let p = 13;
  const gct = flags & 0x80 ? b.subarray(p, (p += 3 * (1 << ((flags & 7) + 1)))) : null;
  let frames = 0,
    first = null;
  while (p < b.length) {
    const t = b[p++];
    if (t === 0x3b) break;
    if (t === 0x21) {
      p++;
      while (b[p]) p += b[p] + 1;
      p++;
    } else if (t === 0x2c) {
      const f = b[p + 8];
      p += 9;
      const pal = f & 0x80 ? b.subarray(p, (p += 3 * (1 << ((f & 7) + 1)))) : gct;
      const min = b[p++];
      const data = [];
      while (b[p]) {
        data.push(...b.subarray(p + 1, p + 1 + b[p]));
        p += b[p] + 1;
      }
      p++;
      if (!frames) first = lzw(data, min, w * h).flatMap((i) => [pal[3 * i], pal[3 * i + 1], pal[3 * i + 2]]);
      frames++;
    } else throw new Error(`unknown block ${t}`);
  }
  return { w, h, frames, first };
}

function lzw(data, min, count) {
  const clear = 1 << min,
    end = clear + 1;
  let size = min + 1,
    dict = [],
    prev = null,
    out = [],
    bit = 0;
  const reset = () => {
    dict = Array.from({ length: clear + 2 }, (_, i) => [i]);
    size = min + 1;
    prev = null;
  };
  reset();
  while (out.length < count) {
    let code = 0;
    for (let i = 0; i < size; i++, bit++) code |= ((data[bit >> 3] >> (bit & 7)) & 1) << i;
    if (code === clear) {
      reset();
      continue;
    }
    if (code === end) break;
    const entry = dict[code] ?? [...dict[prev], dict[prev][0]];
    out.push(...entry);
    if (prev !== null) dict.push([...dict[prev], entry[0]]);
    prev = code;
    if (dict.length === 1 << size && size < 12) size++;
  }
  return out;
}

test("gif writes every frame and keeps the picture", () => {
  const w = 40,
    h = 30;
  const frames = [0, 1, 2].map((k) => {
    const rgb = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = 3 * (y * w + x);
        rgb[i] = (x * 6 + k * 40) % 256;
        rgb[i + 1] = y * 8;
        rgb[i + 2] = 120;
      }
    return { rgb, width: w, height: h };
  });
  const g = readGif(gif(frames, 15));
  assert.equal(g.w, w);
  assert.equal(g.h, h);
  assert.equal(g.frames, 3);
  let diff = 0;
  for (let i = 0; i < g.first.length; i++) diff += Math.abs(g.first[i] - frames[0].rgb[i]);
  assert.ok(diff / g.first.length < 16, `mean difference ${diff / g.first.length}`);
});
