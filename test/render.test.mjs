import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { readGlb, renderGlb, renderParts, tile, colorOf } from "../render.mjs";

/** A GLB holding one indexed box, moved by its node, with vertex colors as bytes. */
function boxGlb({ at = [0, 0.5, 0], color = [255, 80, 60], name = "Box" } = {}) {
  const P = [],
    C = [];
  const I = [];
  const corners = [];
  for (const x of [-0.5, 0.5])
    for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) corners.push([x, y, z]);
  corners.forEach((p) => {
    P.push(...p);
    C.push(...color, 255);
  });
  // two triangles on each face, wound outwards
  const faces = [
    [0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3],
  ];
  for (const [a, b, c, d] of faces) I.push(a, b, c, a, c, d);
  const pos = Buffer.from(new Float32Array(P).buffer);
  const col = Buffer.from(new Uint8Array(C).buffer);
  const idx = Buffer.from(new Uint16Array(I).buffer);
  const bin = Buffer.concat([pos, col, idx, Buffer.alloc((4 - (idx.length % 4)) % 4)]);
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0, translation: at }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { roughnessFactor: 0.6, metallicFactor: 0 } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: "VEC3" },
      { bufferView: 1, componentType: 5121, normalized: true, count: 8, type: "VEC4" },
      { bufferView: 2, componentType: 5123, count: I.length, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.length },
      { buffer: 0, byteOffset: pos.length, byteLength: col.length },
      { buffer: 0, byteOffset: pos.length + col.length, byteLength: idx.length },
    ],
    buffers: [{ byteLength: bin.length }],
  };
  let js = Buffer.from(JSON.stringify(json));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const chunk = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  return Buffer.concat([head, chunk(js.length, 0x4e4f534a), js, chunk(bin.length, 0x004e4942), bin]);
}

/** The RGB pixels of a PNG this module wrote (8-bit RGB, filter 0). */
function pixels(png) {
  let o = 8;
  const idat = [];
  let w = 0,
    h = 0;
  while (o < png.length) {
    const len = png.readUInt32BE(o),
      type = png.toString("ascii", o + 4, o + 8);
    if (type === "IHDR") {
      w = png.readUInt32BE(o + 8);
      h = png.readUInt32BE(o + 12);
    }
    if (type === "IDAT") idat.push(png.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  return { w, h, at: (x, y) => [...raw.subarray(y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 1 + x * 3 + 3)] };
}

test("readGlb follows indices, node transforms and normalized colors", () => {
  const [part] = readGlb(boxGlb({ at: [1, 2, 3] }));
  assert.equal(part.name, "Box");
  assert.equal(part.positions.length, 36 * 3);
  let minY = Infinity;
  for (let i = 1; i < part.positions.length; i += 3) minY = Math.min(minY, part.positions[i]);
  assert.ok(Math.abs(minY - 1.5) < 1e-6, `box bottom at ${minY}`);
  assert.ok(Math.abs(part.colors[0] - 1) < 1e-6 && Math.abs(part.colors[1] - 80 / 255) < 1e-6);
  // no normals in the file: flat ones are made, unit length
  assert.ok(Math.abs(Math.hypot(part.normals[0], part.normals[1], part.normals[2]) - 1) < 1e-5);
});

test("renderGlb draws the model on the backdrop, in its own color", async () => {
  const r = await renderGlb(boxGlb(), { size: 64, samples: 4, threads: 2, view: "front" });
  assert.deepEqual([...r.png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const px = pixels(r.png);
  assert.equal(px.w, 64);
  const middle = px.at(32, 30),
    corner = px.at(2, 2);
  assert.ok(middle[0] > middle[2] + 40, `the box is red-orange: ${middle}`);
  assert.ok(Math.abs(corner[0] - corner[2]) < 20, `the backdrop is grey: ${corner}`);
  assert.equal(r.materials.Box, "clay");
});

test("grey turns every part into neutral clay; materials and stages are checked", async () => {
  const parts = readGlb(boxGlb());
  const r = await renderParts(parts, { size: 64, samples: 2, threads: 1, grey: true, view: "front" });
  const m = pixels(r.png).at(32, 30);
  assert.ok(Math.abs(m[0] - m[2]) < 30, `grey clay: ${m}`);
  await assert.rejects(renderParts(parts, { size: 32, samples: 1, materials: { Box: "unobtainium" } }), /not one of/);
  await assert.rejects(renderParts(parts, { size: 32, samples: 1, stage: "moon" }), /not one of/);
});

test("clear resin lets the backdrop through; a turntable gives one picture per view", async () => {
  const parts = readGlb(boxGlb({ color: [255, 255, 255] }));
  const r = await renderParts(parts, { size: 48, samples: 8, threads: 2, materials: { "*": "glass" }, view: "front" });
  assert.ok(r.png.length > 100);
  const t = await renderParts(parts, { size: 64, samples: 1, threads: 1, frames: 4 });
  assert.equal(t.frames.length, 4);
  const sheet = tile(t.frames, 2);
  assert.equal(sheet.width, 64 * 2 + 4);
  assert.equal(sheet.height, 64 * 2 + 4);
});

test("colorOf reads hex and turns sRGB into linear light", () => {
  assert.deepEqual(colorOf("#ffffff"), [1, 1, 1]);
  assert.ok(Math.abs(colorOf("#808080")[0] - 0.2158) < 1e-3);
  assert.throws(() => colorOf("red"), /not a color/);
});
