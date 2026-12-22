import assert from "node:assert/strict";
import test from "node:test";
import { createStudy, probe } from "../studies.mjs";

test("a comparison is scoped to a session and the last completed phase", async () => {
  const study = createStudy(),
    calls = [];
  const studio = {
    look: async (opts) => {
      calls.push(opts);
      return {
        images: [{ dataUrl: "image-" + calls.length }],
        ...(opts.pass === "layers" ? { legend: ["Reef"] } : {}),
      };
    },
  };
  const first = await study(studio, { compare: true });
  assert.equal(first.images.length, 2);
  assert.deepEqual(calls[0].views, ["front", "side", "three-quarter", "back"]);
  assert.equal(calls[0].grid, true);
  assert.deepEqual(
    calls.map((c) => c.pass),
    ["silhouette", "color"],
  );
  await assert.rejects(study({ look: async () => ({ images: [] }) }, {}));
  const second = await study(studio, { compare: true });
  assert.deepEqual(
    second.images.map((x) => x.dataUrl),
    ["image-1", "image-3", "image-4"],
  );
  const form = await study(studio, { phase: "form", compare: true });
  assert.deepEqual(form.order, ["normal", "color"]);
  const finish = await study(studio, { phase: "finish" });
  assert.deepEqual(finish.legend, ["Reef"]);
  assert.equal(
    (await createStudy()(studio, { phase: "finish", compare: true })).images
      .length,
    2,
  );
  await assert.rejects(study(studio, { phase: "constructor" }));
});
test("surface probe preserves world hits and misses and bounds work before entering Studio", async () => {
  const points = [
      [0, 0.2, 0.3],
      [1, 2, 3],
    ],
    hits = [{ at: [0, 0.1, 0.3], normal: [0, 1, 0] }, null];
  let calls = 0;
  const studio = {
    call: async (...args) => {
      calls++;
      assert.deepEqual(args, [
        "nearest",
        points,
        { layer: "Reef", space: "world" },
      ]);
      return { ok: true, hits };
    },
  };
  assert.deepEqual((await probe(studio, { points, layer: "Reef" })).hits, hits);
  for (const bad of [[], [[1, 2]], [[0, NaN, 1]], Array(33).fill([1, 1, 1])])
    await assert.rejects(probe(studio, { points: bad }));
  assert.equal(calls, 1);
});
