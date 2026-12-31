#!/usr/bin/env node
/**
 * The Clayground studio as an MCP server (stdio), so an agent with no browser
 * of its own can sculpt: Claude Code, Claude Desktop or any MCP client.
 *
 *   claude mcp add clayground -- npx -y github:helloama/clayground-MCP
 *
 * It opens the studio (/sculpt) in a Chromium it controls and speaks to
 * window.clayground there (the manual is https://www.clayvr.com/llms-full.txt). Tools: read the manual,
 * look at the clay (color, normals, depth, layers, close-ups), change it with
 * ops and look again in one call, build from tested recipes (vase, mug,
 * planter, fella), critique the work, test whether it prints (PASS or FAIL
 * with one fix each), score its shape against a picture, keep and restore
 * checkpoints, run your own code in the page, and export files to a folder on
 * this computer. Every answer ends with a "Next:" line, and a notebook in the
 * output folder keeps the goal and every change that worked, so a run can be
 * rebuilt after a restart (sculpt_status). Nothing is uploaded: the studio
 * runs in that browser. The door cannot publish, mint or sign in.
 *
 * Options (or the same in the environment, as CLAYGROUND_URL, _OUT, _CDP):
 *   --url <studio url>   default https://www.clayvr.com/sculpt
 *   --headed             show the browser window so a person can watch
 *   --cdp <endpoint>     attach to your own Chrome started with
 *                        --remote-debugging-port=9222 (http://127.0.0.1:9222)
 *   --out <folder>       where pictures and exports go (default ~/clayground-agent)
 *   --width, --height    the window size (default 1280 by 900)
 *
 * Speaks MCP's newline-delimited JSON-RPC on stdin and stdout. Logs go to
 * stderr, never stdout.
 */
import { createInterface } from "node:readline";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { openStudio, pictureSource, vrmSource, bytesOf } from "./page.mjs";
import { createJournal } from "./journal.mjs";
import { MATERIALS, STAGES, VIEWS, readGlb, renderParts, tile } from "./render.mjs";
import { writeVideo, hasFfmpeg } from "./video.mjs";
import { expand, GENERATED, HAIR_HELP, HAND_HELP, HEAD_HELP } from "./generators.mjs";

import { createStudy, probe } from "./studies.mjs";

const lesson = () => readFileSync(new URL("./skills/clayground-sculpting/SKILL.md", import.meta.url), "utf8");
let study = createStudy();

const SERVER = { name: "clayground-studio", version: "2.8.0" };
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const config = {
  url: option("url"),
  cdp: option("cdp"),
  out: option("out"),
  headed: flag("headed"),
  width: option("width") ? Number(option("width")) : undefined,
  height: option("height") ? Number(option("height")) : undefined,
};
for (const k of Object.keys(config))
  if (config[k] === undefined) delete config[k];

const log = (m) => process.stderr.write(`[clayground-mcp] ${m}\n`);

/** The notebook sits with the pictures and exports (one agent per output folder). */
const OUT =
  config.out ??
  process.env.CLAYGROUND_OUT ??
  join(homedir(), "clayground-agent");
const journal = createJournal(join(OUT, "journal.json"));

/* ---------- the studio, opened on first use ---------- */

let opening = null;
const studio = () => (opening ??= openStudio({ ...config, log }));

/** Calls take their turn: the studio does one thing at a time. */
let queue = Promise.resolve();
const alone = (fn) => {
  const next = queue.then(fn, fn);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};

/* ---------- turning an answer into text and pictures ---------- */

const ARRAY_LIMIT = 120;
let saved = 0;

/**
 * An answer from the door for the model: every `dataUrl` in it becomes an
 * image block (and a file in the output folder), and the rest is compact JSON.
 */
function present(value, s, label = "picture") {
  const images = [],
    files = [];
  const walk = (v, key) => {
    if (typeof v === "string") return v;
    if (Array.isArray(v))
      return v.length > ARRAY_LIMIT
        ? [
            ...v.slice(0, ARRAY_LIMIT).map((x) => walk(x)),
            `(${v.length - ARRAY_LIMIT} more)`,
          ]
        : v.map((x) => walk(x));
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        if (
          k === "dataUrl" &&
          typeof x === "string" &&
          x.startsWith("data:image/")
        ) {
          const type = x.slice(5, x.indexOf(";"));
          images.push({ type: "image", data: x.split(",")[1], mimeType: type });
          // A picture that already has a file (studio.look saves its own) is not saved twice.
          if (typeof v.file === "string") {
            files.push(v.file);
            continue;
          }
          const file = join(
            s?.out ?? OUT,
            `${String(++saved).padStart(3, "0")}-${label}-${String(key ?? "image").replace(/[^a-z0-9]+/gi, "-")}.${type === "image/jpeg" ? "jpg" : "png"}`,
          );
          writeFileSync(file, bytesOf(x));
          files.push(file);
          out.file = file;
        } else out[k] = walk(x, k);
      }
      return out;
    }
    return v;
  };
  const text = JSON.stringify(walk(value, label));
  return {
    content: [
      {
        type: "text",
        text: text.length > 24000 ? `${text.slice(0, 24000)} ... (cut)` : text,
      },
      ...images,
    ],
  };
}

/** Pictures asked for after an op, in the shape clayground.render takes. */
const lookOf = (look) =>
  look && typeof look === "object"
    ? {
        size: 640,
        format: (look.pass ?? "color") === "color" ? "jpeg" : "png",
        ...look,
      }
    : null;

const LOOK = {
  type: "object",
  description:
    "Pictures to take after the change, so one call acts and looks: { views: ['front', 'side', 'three-quarter', { azimuth, elevation }], pass: 'color' | 'normal' | 'depth' | 'layers' | 'silhouette', size: 640, grid: true, focus: { at: [x, y, z], radius } }.",
  properties: {
    views: { type: "array", items: {} },
    pass: {
      type: "string",
      enum: ["color", "normal", "depth", "layers", "silhouette"],
    },
    size: { type: "number" },
    grid: { type: "boolean" },
    focus: { type: "object" },
  },
};

/** The studio's state in a line, for the notebook's answers. */
const brief = (st) => ({
  triangles: st.triangles,
  layers: st.layers?.map((l) => l.name),
});

/* ---------- the tools ---------- */

const TOOLS = [
  {
    name: "sculpt_manual",
    description:
      "Start with no arguments or topic 'artist' for the bundled sculpting skill, available offline. Read 'lanternfish' for worked batches and review notes, 'accessory' for VRM bone locks, 'start' for Studio API basics, 'card' for the short loop. Topics include shape, sweep, layer, detail, seeing, workflow, craft, recipes, looks, armature, limits, head, hair, hand and all.",
    inputSchema: {
      type: "object",
      properties: { topic: { type: "string" } },
    },
    annotations: { readOnlyHint: true },
    local: ({ topic }) =>
      !topic || ["artist", "lanternfish", "head", "hair", "hand"].includes(topic),
    run: async (s, { topic }) => {
      if (!topic || topic === "artist") return { text: lesson() };
      if (topic === "lanternfish") {
        const { block, lift, expression, finish } = await import("./examples/lanternfish.mjs");
        return {
          text: [
            "Study only. The first batch resets the scene. Use a fresh session for reproduction.",
            "1. Send this to sculpt_do. Inspect sculpt_study phase silhouette for the bulb touching the head.",
            JSON.stringify({ ops: block }),
            "2. Lift the light. Repeat phase silhouette with compare:true. Check for air above the forehead.",
            JSON.stringify({ ops: lift }),
            "3. Follow the gaze and underbite in sculpt_study phase form.",
            JSON.stringify({ ops: expression }),
            '4. Check contacts with sculpt_probe {"layer":"Reef","points":[[0.40,-0.159,0.415]]}. Add the marks, then inspect phase finish.',
            JSON.stringify({ ops: finish }),
            "5. Save the editable clayground project. Try this sculpt_render input.",
            JSON.stringify({ stage: "studio", backdrop: ["#81dfe1", "#84aafa"], views: [{azimuth:27,elevation:6}], materials: { "*":"satin", Ink:"gloss", Eyes:"vinyl", Spots:"pearl", Light:"glow", Fins:"vinyl" } }),
          ].join("\n"),
        };
      }
      if (topic === "hair") return { text: HAIR_HELP };
      if (topic === "hand") return { text: HAND_HELP };
      if (topic === "head") return { text: HEAD_HELP };
      const text = await s.call("help", topic);
      return { text: topic === "all" ? lesson() + "\n\n" + text : text };
    },
  },
  {
    name: "sculpt_recipes",
    description:
      "Tested recipes that make a whole object from a few numbers: vase, mug, planter, fella (a little designer-toy character), and five characters made for the looks in sculpt_looks: grin (a glossy one-color mascot with a huge grin), balloon (an inflated strongman), goo (a sagging clay goof in candy colors), bruiser (a tiny-headed heavyweight) and trip (a soft airbrushed creature with a bead-chain face and bubble hair). With no name it lists them; with a name it shows every setting with its range, unit and default, and examples. Build one with sculpt_do: { do: 'recipe', name: 'mug', height: 0.8 }. The vase, mug, planter and fella pass the print check with their defaults, so start here, look, then change it by hand.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
    },
    annotations: { readOnlyHint: true },
    run: async (s, { name }) => {
      const { recipes } = await s.call("recipes");
      if (!name)
        return {
          recipes,
          shown: recipes.map((r) => ({
            name: r.name,
            about: r.about,
            settings: Object.keys(r.settings),
          })),
        };
      const one = recipes.find((r) => r.name === name);
      if (!one)
        throw new Error(
          `"${name}" is not a recipe; the recipes are ${recipes.map((r) => r.name).join(", ")}`,
        );
      return { recipes, shown: one };
    },
    show: ({ shown }) => shown,
  },
  {
    name: "sculpt_looks",
    description:
      "Five art directions for sculpting a character, from glossy VR-sculpted toys and an artist's own airbrushed toys: grin (a one-color vinyl mascot with a huge grin), balloon (inflated pillow shapes, primary colors), goo (sagging matte clay in candy colors with one chrome trinket) bruiser (a tiny head on a huge V of a chest under hero light) and trip (loud airbrushed colors, a pale egg head with tiny bead eyes, a bead chain for brows and nose, donut lips, bubble hair, tubes that loop through each other). With no name it lists them; with a name it gives that look's shapes, proportions, palette rules, material, stage and concept ideas. A look is a way of working: build your own character in it with the recipe it names (sculpt_recipes), then change it by hand. Stage the pictures with sculpt_do { do: 'stage', style } and read the colors against the look with sculpt_style_check.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
    },
    annotations: { readOnlyHint: true },
    run: async (s, { name }) => {
      const { looks } = await s.call("looks");
      if (!name)
        return {
          looks,
          shown: looks.map((l) => ({
            name: l.name,
            title: l.title,
            about: l.about,
            recipe: l.recipe,
            ideas: l.ideas,
          })),
        };
      const one = looks.find((l) => l.name === name);
      if (!one)
        throw new Error(
          `"${name}" is not a look; the looks are ${looks.map((l) => l.name).join(", ")}`,
        );
      return { looks, shown: one };
    },
    show: ({ shown }) => shown,
  },
  {
    name: "sculpt_style_check",
    description:
      "Does the clay follow a look? Reads the colors on the skin of every visible layer, in proportion to their area, and answers PASS or FAIL for the dominant color, the number of color families and the saturation, with one fix for each FAIL and the one thing to do next. Run it after the colors are blocked in and again after each fix. It reads color, not shape: judge the proportions from the pictures.",
    inputSchema: {
      type: "object",
      properties: {
        style: {
          type: "string",
          enum: ["grin", "balloon", "goo", "bruiser", "trip"],
        },
      },
      required: ["style"],
    },
    annotations: { readOnlyHint: true },
    run: (s, { style }) => s.call("styleCheck", { style }),
    show: (a) => ({
      text: [...(a.lines ?? []), a.stats ? JSON.stringify(a.stats) : ""]
        .filter(Boolean)
        .join("\n"),
    }),
  },
  {
    name: "sculpt_craft_check",
    description:
      "Does it look hand-sculpted, or generated? Measures the tells from points on the skin of every visible layer: whether the two sides match to the voxel (mirror), whether it stands as a straight stack with no lean (stack), whether its outline is one lump from every side (lump), whether the skin is equally smooth at every size (smooth), and whether one layer carries everything (one-part). It answers with the numbers, and for each tell one op to try. It is a hint, not a score: a toy meant to be even may keep its symmetry. Call it after the big forms read from three sides, check the most relevant tell against your brief, look, call it again. sculpt_manual topic 'craft' is how a sculptor works, in order; { do: 'armature' } blocks a figure in from spheres and bones.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run: (s) => s.call("craftCheck"),
    show: (a) => ({
      text: [
        a.reading,
        a.ok
          ? `sides ${a.symmetry}, sway ${a.sway}, hunch ${a.hunch}, outline fill ${a.solidity.front}/${a.solidity.side}/${a.solidity.three} (front/side/three-quarter), fine detail ${a.detail.fine}, ${a.layers} layers (biggest ${a.share}), ${a.colors} colors`
          : "",
        ...(a.tells ?? []).slice(1).map((t) => `${t.id}: ${t.says} ${t.try}`),
      ]
        .filter(Boolean)
        .join("\n"),
    }),
  },
  {
    name: "sculpt_state",
    description:
      "The layers, undo and redo counts, triangles, camera and whether the clay is still busy.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run: (s) => s.call("state"),
  },
  {
    name: "sculpt_do",
    description:
      "Change the sculpt with a list of operations, in order (shape, sweep, spin, fill, brush, stroke, layer, array, loft, texture, refine, recipe, armature, accessory, stage, camera, look, backdrop, reference, new, undo, redo, checkpoint, restore). Use {do:'accessory', bone:'head', layer:'Hat'} to lock a layer to the VRM wireframe, optionally with vrm set to a local .vrm path. See sculpt_manual topic 'accessory'. A `recipe` op builds a whole vase, mug, planter, fella or character from a few settings: { do: 'recipe', name: 'vase', height: 1.2 } (sculpt_recipes lists them). An `armature` op blocks a figure in from spheres and bones, the way a sculptor starts one: { do: 'armature', joints: [{ id: 'chest', at: [0, 0.1, 0], r: 0.27 }, { id: 'head', at: [0, 0.5, 0.2], r: 0.2, parent: 'chest' }], lumps: 0.5, asym: 0.4 } (sculpt_manual topic 'armature'). A `stage` op sets the backdrop, light and camera for a look: { do: 'stage', style: 'balloon' } (sculpt_looks lists the looks). A `hair` op grows a whole head of hair (cap, flowing locks, bangs, buns or spikes) on its own fine layer: { do: 'hair', head: { at: [0, 0.5, 0], size: 0.25 }, style: 'bob' } (sculpt_manual topic 'hair'). A `hand` op makes a hand with a palm, jointed fingers and a thumb at a wrist, curled and spread as asked: { do: 'hand', at: [0.4, -0.1, 0], point: [0, -1, 0], palm: [0, 0, 1], length: 0.25, curl: 0.3 } (topic 'hand'). A `head` op makes a whole head with a face laid out the way portrait sculptors block one in: cranium, jaw, cheekbones, eyes with an iris, pupil and lids in their sockets, a nose with wings and nostrils, lips with a cupid's bow, ears, brows and the creases that make a face read, in real, stylized or cartoon proportions: { do: 'head', at: [0, 1.6, 0], size: 0.25, style: 'stylized', smile: 0.4 } (topic 'head'); start a face from it and refine it with stroke ops rather than placing eye and nose shapes on a ball. A `stroke` op is hand brushwork on the skin, the way a sculptor works in Nomad: { do: 'stroke', tool: 'crease', strokes: [[[x, y, z], ...], ...], radius: 0.03, pressure: 'taper' } lays each path onto the skin where it lies nearest (write the points roughly on the surface), turns every dab to face out of the skin, thins the ends like pen pressure, and makes all the strokes one undo step; hatch: { count, gap } builds a form up in rows and smooth softens it (topic 'detail'). Use it for wrinkles, lid folds, smile lines, sharpened edges (pinch), cheekbones and brows built in clay, and planes (flatten). Each is one undo step, except refine, recipe, armature, hair, hand and head (several). A refused one stops the list and says which field was wrong; it changes nothing. Add `look` to get pictures after the change. Work in short runs and look between them.",
    inputSchema: {
      type: "object",
      properties: {
        ops: {
          type: "array",
          description:
            "The operations. Each has a `do` field; sculpt_manual has the rest. A `reference` op may take a local file path as `src`.",
          items: {
            type: "object",
            properties: { do: { type: "string" } },
            required: ["do"],
          },
        },
        keepGoing: {
          type: "boolean",
          description: "Carry on past an operation that is refused.",
        },
        look: LOOK,
      },
      required: ["ops"],
    },
    run: async (s, { ops, keepGoing, look }) => {
      if (!Array.isArray(ops) || !ops.length)
        throw new Error(
          "Pass ops: a list of operations, each with a `do` field.",
        );
      // hair, hand and head become the studio's ordinary ops here.
      const made = [];
      const origin = []; // for each op sent: [the agent's op number, step within it]
      const prepared = ops.flatMap((op, i) => {
        const one = (list) => {
          list.forEach((_, k) => origin.push([i, k]));
          return list;
        };
        if (op?.do === "accessory" && op.vrm != null)
          return one([{ ...op, vrm: vrmSource(op.vrm) }]);
        if (op?.do === "reference" && typeof op.src === "string")
          return one([{ ...op, src: pictureSource(op.src) }]);
        if (GENERATED.includes(op?.do)) {
          let g;
          try {
            g = expand(op);
          } catch (e) {
            throw new Error(`op ${i + 1} (${op.do}): ${e.message}; nothing was changed`);
          }
          made.push({ op: i + 1, ...g.summary });
          return one(g.ops);
        }
        return one([op]);
      });
      let answer = await s.run(prepared, { keepGoing: keepGoing === true });
      if (made.length && Array.isArray(answer?.results)) {
        // Back to the agent's own numbering: one result per op it wrote.
        const results = ops.map(() => null);
        answer.results.forEach((r, k) => {
          const [i, step] = origin[k];
          const g = made.find((m) => m.op === i + 1);
          if (!g) results[i] = r;
          else if (!r.ok) results[i] = { ...r, error: `${g.made}, step ${step + 1} of ${g.steps}: ${r.error}` };
          else if (!results[i] || results[i].ok) results[i] = { ok: true, made: g.made, steps: step + 1 };
        });
        const at = answer.failedAt;
        answer = {
          ...answer,
          done: results.filter((r) => r?.ok).length,
          results: results.filter(Boolean),
          ...(at !== undefined
            ? {
                failedAt: origin[at][0],
                error: results[origin[at][0]]?.error ?? answer.error,
                ...(made.some((m) => m.op === origin[at][0] + 1)
                  ? { undo: `the ${origin[at][1]} steps of it before that were kept; undo ${origin[at][1]} to take them away` }
                  : {}),
              }
            : {}),
        };
      }
      const slim = {
        ...(made.length
          ? {
              generated: made,
              note: `${made.map((m) => `${m.made} on layer "${m.layer}" took ${m.steps} steps`).join("; ")}; undo that many to take it away.`,
            }
          : {}),
        ...answer,
        state: answer.state && {
          ...answer.state,
          layers: answer.state.layers?.map(({ id: _id, ...l }) => l),
        },
      };
      const shots = lookOf(look);
      return shots ? { ...slim, look: await s.look(shots) } : slim;
    },
  },
  {
    name: "sculpt_study",
    description:
      "Review the actual clay from front, side, three-quarter and back. Each phase returns two image grids. Call again after an edit with compare:true to see the previous primary grid first. Only the immediately preceding study in this session can be compared. Inspect the pictures yourself.",
    inputSchema: {
      type: "object",
      properties: {
        phase: { type: "string", enum: ["silhouette", "form", "finish"] },
        compare: { type: "boolean" },
      },
    },
    annotations: { readOnlyHint: true },
    run: (s, input) => study(s, input),
  },
  {
    name: "sculpt_probe",
    description:
      "Locate contact points on a layer before adding a seam, eye or other feature. Pass 1 to 32 world xyz points near the intended skin. Each hit has an at position and outward normal in world space, or null on a miss. Defaults to active layer.",
    inputSchema: {
      type: "object",
      properties: {
        layer: { anyOf: [{ type: "string" }, { type: "integer", minimum: 1 }] },
        points: {
          type: "array", minItems: 1, maxItems: 32,
          items: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
        },
      },
      required: ["points"],
    },
    annotations: { readOnlyHint: true },
    run: probe,
  },
  {
    name: "sculpt_look",
    description:
      "Take pictures of the clay. pass 'color' is the studio's look; 'normal' shows which way the skin faces (form without paint: ridges and folds show plainly); 'depth' near is white; 'layers' colors each layer (a legend says which); 'silhouette' is white on black. views is a list of names (front, back, side, left, top, bottom, three-quarter, hero) or { azimuth, elevation }. focus: { at: [x, y, z], radius } closes in on a spot in world units. grid: true joins the views into one picture.",
    inputSchema: {
      type: "object",
      properties: {
        views: {
          type: "array",
          items: {},
          description: "Default: front, side, three-quarter.",
        },
        pass: {
          type: "string",
          enum: ["color", "normal", "depth", "layers", "silhouette"],
        },
        size: {
          type: "number",
          description: "Longest side in pixels, 64 to 2400 (default 640).",
        },
        grid: { type: "boolean" },
        focus: {
          type: "object",
          properties: {
            at: { type: "array", items: { type: "number" } },
            radius: { type: "number" },
          },
        },
      },
    },
    annotations: { readOnlyHint: true },
    run: async (s, o) =>
      s.look({
        views: ["front", "side", "three-quarter"],
        size: 640,
        grid: o.grid ?? false,
        ...o,
      }),
  },
  {
    name: "sculpt_render",
    description:
      "A finished picture of the sculpt, the way a portfolio or product shot looks, rendered on this computer with real soft shadows, reflections and clear materials: big soft lights, a seamless backdrop the model stands on, chrome that mirrors the room, resin and jelly you can see through. The studio's own pictures (sculpt_look) are drawn live for working; judge the work and show it with this. grey: true renders every layer in one neutral clay, which is how sculptors judge form (no paint to hide a weak shape): use it after each big change of shape. Stages: " +
      Object.entries(STAGES)
        .map(([k, v]) => `${k} (${v.about})`)
        .join("; ") +
      ". Materials, by layer name or '*' for all (a layer with none takes the nearest to its studio finish): " +
      Object.entries(MATERIALS)
        .map(([k, v]) => `${k} (${v.about})`)
        .join("; ") +
      ". A material can also be { kind, color: '#rrggbb', roughness }. quality: draft (fast, a few seconds), good (default), final (slow, clean). It exports the sculpt as a GLB and renders that, so it shows exactly what a download would hold. `file` renders a GLB on this computer instead, with no studio.",
    inputSchema: {
      type: "object",
      properties: {
        views: {
          type: "array",
          items: {},
          description: `Up to 4: ${Object.keys(VIEWS).join(", ")} or { azimuth, elevation }. Default: three-quarter.`,
        },
        stage: { type: "string", enum: Object.keys(STAGES) },
        grey: {
          type: "boolean",
          description: "Every layer in one neutral grey clay, to judge the form.",
        },
        materials: {
          type: "object",
          description:
            "Layer name (or '*') to a material name or { kind, color, roughness }.",
        },
        backdrop: {
          description:
            "The backdrop color '#rrggbb', or [top, bottom] for a gradient.",
        },
        quality: { type: "string", enum: ["draft", "good", "final"] },
        size: {
          type: "number",
          description: "Longest side in pixels, 128 to 2000.",
        },
        turntable: {
          type: "number",
          description:
            "Instead of views: this many pictures round the model (4 to 12), on one sheet.",
        },
        video: {
          type: "string",
          enum: ["mp4", "gif", "auto"],
          description:
            "Instead of pictures: a turntable video, one smooth turn of the model, saved as a file (mp4 when ffmpeg is on this computer, otherwise gif; auto picks). Slow: about one to four minutes. The answer gives the file and its first frame.",
        },
        duration: {
          type: "number",
          description: "How many seconds one turn of the video takes, 1 to 10 (default 3).",
        },
        zoom: { type: "number", description: "1 frames the whole model; 2 is twice as close." },
        hide: {
          type: "array",
          items: { type: "string" },
          description: "Layer names to leave out.",
        },
        file: {
          type: "string",
          description: "A .glb on this computer to render instead of the studio's sculpt.",
        },
      },
    },
    annotations: { readOnlyHint: true },
    local: (o) => typeof o.file === "string" && o.file.length > 0,
    run: async (s, o) => {
      const started = Date.now();
      const QUALITY = {
        draft: { samples: 12, size: 420 },
        good: { samples: 40, size: 720 },
        final: { samples: 160, size: 1100 },
      };
      const q = QUALITY[o.quality ?? "good"] ?? QUALITY.good;
      let bytes,
        finishes = null,
        exported = null;
      if (o.file) bytes = readFileSync(o.file);
      else {
        const st = await s.call("state");
        finishes = Object.fromEntries(
          (st.layers ?? [])
            .filter((l) => typeof l.finish === "string")
            .map((l) => [l.name, l.finish]),
        );
        exported = (await s.export("glb")).path;
        bytes = readFileSync(exported);
      }
      const parts = readGlb(bytes);
      const turntable = o.turntable
        ? Math.max(4, Math.min(12, Math.round(o.turntable)))
        : 0;
      const views = turntable
        ? [null]
        : (Array.isArray(o.views) && o.views.length ? o.views : ["three-quarter"]).slice(0, 4);
      const count = turntable || views.length;
      // A sheet of many stays a sensible size: each picture gets smaller.
      const size = Math.max(
        128,
        Math.min(2000, Math.round((o.size ?? q.size) / (count > 2 ? Math.sqrt(count / 2) : 1))),
      );
      const common = {
        stage: o.stage ?? "studio",
        grey: o.grey === true,
        materials: o.materials,
        backdrop: o.backdrop,
        finishes,
        hide: o.hide,
        zoom: o.zoom,
        samples: q.samples,
        size,
      };
      if (o.video) {
        // One smooth turn. Frames are cheaper than stills (fewer samples, one
        // noise pattern throughout so it does not crawl) and smaller.
        const length = Math.max(1, Math.min(10, Number(o.duration ?? 3)));
        const fps = o.video === "gif" || (o.video === "auto" && !hasFfmpeg()) ? 15 : 24;
        const frames = Math.round(length * fps);
        const vsize = Math.max(240, Math.min(1080, Math.round(o.size ?? { draft: 320, good: 480, final: 720 }[o.quality ?? "good"] ?? 480)));
        const turn = await renderParts(parts, {
          ...common,
          size: vsize,
          view: { azimuth: 0, elevation: 8 },
          frames,
          steady: true,
          samples: Math.max(6, Math.round(q.samples / 3)),
        });
        const name = join(s?.out ?? OUT, `turntable-${Date.now()}`);
        const saved = await writeVideo(turn.frames, name, { fps, format: o.video });
        return {
          ok: true,
          stage: turn.stage,
          materials: turn.materials,
          video: saved.path,
          format: saved.format,
          frames,
          seconds: Math.round((Date.now() - started) / 100) / 10,
          ...(o.file ? { file: o.file } : { exported }),
          picture: {
            dataUrl: `data:image/png;base64,${Buffer.from(turn.frames[0].png).toString("base64")}`,
          },
        };
      }
      const pictures = [];
      let made;
      if (turntable) {
        made = await renderParts(parts, {
          ...common,
          view: { azimuth: 0, elevation: 8 },
          frames: turntable,
          samples: Math.max(8, Math.round(q.samples / 2)),
        });
        pictures.push(...made.frames);
      } else
        for (const view of views) {
          made = await renderParts(parts, { ...common, view });
          pictures.push(made);
        }
      const sheet =
        pictures.length === 1
          ? pictures[0]
          : tile(pictures, turntable ? Math.min(4, Math.ceil(Math.sqrt(turntable))) : pictures.length);
      return {
        ok: true,
        stage: made.stage,
        materials: made.materials,
        views: turntable ? `turntable of ${turntable}` : views,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        ...(o.file ? { file: o.file } : { exported }),
        picture: {
          dataUrl: `data:image/png;base64,${Buffer.from(sheet.png).toString("base64")}`,
        },
      };
    },
  },
  {
    name: "sculpt_critique",
    description:
      "A critic's reading of the work in one view: the share of the clay that shows form or texture at this scale, the biggest smooth stretches with the clay point under each (consider leaving these quiet), and a heat picture (smooth is cool blue, worked is warm). Run it after each stage.",
    inputSchema: {
      type: "object",
      properties: {
        view: {
          description:
            "A view name or { azimuth, elevation }. Default: the current camera.",
        },
        size: { type: "number" },
      },
    },
    annotations: { readOnlyHint: true },
    run: (s, o) => s.call("critique", o),
  },
  {
    name: "sculpt_check",
    description:
      "Will it print? The slicer's questions about the clay as it is (60 mm tall, as an export would be): is the surface closed, is it one body, are there sealed hollows, does it stand, is there a flat first layer, is any part thinner than 1.2 mm, does too much hang out over nothing. Answers PASS or FAIL for each, with one fix for each FAIL and where it is, then the one thing to do next. Run it when the form is done and again after each fix.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run: (s) => s.call("check"),
    show: (a) => ({
      text: [
        ...(a.report?.lines ?? []),
        `size ${(a.sizeMm ?? []).join(" x ")} mm` +
          (a.thin?.length
            ? `; thin at ${a.thin
                .slice(0, 3)
                .map((t) => `(${t.at.join(", ")}) mm`)
                .join(", ")}`
            : ""),
      ].join("\n"),
    }),
  },
  {
    name: "sculpt_compare",
    description:
      "Score the clay's shape against a picture: iou (1 is the same silhouette), which side has extra outline, and a red and blue difference picture. Both outlines are fitted to their own boxes, so only shape counts. `reference` is a file path or URL; leave it out to use the picture set with a `reference` op.",
    inputSchema: {
      type: "object",
      properties: {
        reference: { type: "string" },
        view: {},
        size: { type: "number" },
      },
    },
    annotations: { readOnlyHint: true },
    run: (s, { reference, view, size }) =>
      s.call("compare", {
        ...(reference ? { src: pictureSource(reference) } : {}),
        view,
        size,
      }),
  },
  {
    name: "sculpt_checkpoint",
    description:
      "Keep the clay as it is under a name, put a kept copy back, or list them. Six at most. Keep one before trying a direction; restore it if the direction was worse.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["save", "restore", "list"] },
        name: { type: "string" },
      },
      required: ["action"],
    },
    run: async (s, { action, name }) =>
      action === "list"
        ? { checkpoints: await s.call("checkpoints") }
        : s.call(
            action === "save" ? "checkpoint" : "restore",
            name ?? "checkpoint",
          ),
  },
  {
    name: "sculpt_status",
    description:
      "The notebook: the goal, what was done (the last few calls), whether the clay has been looked at, critiqued and checked since it changed, the checkpoints, and what to do next. It is saved in the output folder after every change, so after the bridge restarts (a new browser has no clay) call it with resume: true to rebuild the sculpt from the saved steps. Set the goal in a sentence with `goal` so a later run knows what this was for. Cheap and read-only unless you pass `goal` or `resume`.",
    inputSchema: {
      type: "object",
      properties: {
        goal: {
          type: "string",
          description: "What this sculpt is for, one sentence.",
        },
        resume: {
          type: "boolean",
          description:
            "Rebuild the sculpt from the saved steps (the studio must be empty, or pass replace).",
        },
        replace: {
          type: "boolean",
          description:
            "With resume: start over from the saved steps even if the studio has clay.",
        },
      },
    },
    run: async (s, { goal, resume, replace }) => {
      if (typeof goal === "string" && goal.trim()) journal.setGoal(goal);
      if (resume !== true)
        return { ...journal.status(), studio: brief(await s.call("state")) };
      const have = await s.call("state");
      if (have.undo > 0 && replace !== true)
        throw new Error(
          `The studio already has work in it (${have.undo} undo steps, ${have.triangles} triangles). Pass replace: true to start over from the saved steps, or leave resume out to carry on from this clay.`,
        );
      const steps = journal.replay();
      if (!steps.length) throw new Error("There is no saved run to rebuild.");
      if (!journal.status().replayable)
        throw new Error(
          "The saved run is too long or has a script that was too long to keep, so it cannot be rebuilt exactly. Start again with { do: 'new' }.",
        );
      pending = false;
      untouched = false;
      if (!steps[0].ops?.some((o) => o?.do === "new"))
        await s.run([{ do: "new" }]);
      let n = 0;
      for (const step of steps) {
        n++;
        let failed = null;
        if (step.ops) {
          const r = await s.run(
            step.ops.map((op) =>
              op?.do === "reference" && typeof op.src === "string"
                ? { ...op, src: pictureSource(op.src) }
                : op,
            ),
          );
          if (!r.ok) failed = `${r.error} (op ${r.failedAt})`;
        } else if (step.script) await s.script(step.script);
        else if (step.checkpoint) await s.call("checkpoint", step.checkpoint);
        else if (step.restore) await s.call("restore", step.restore);
        if (failed)
          return {
            ok: false,
            rebuilt: n - 1,
            of: steps.length,
            stoppedAt: n,
            error: failed,
            ...journal.status(),
          };
      }
      journal.replayed();
      return {
        ok: true,
        rebuilt: steps.length,
        ops: journal.status().ops,
        studio: brief(await s.call("state")),
        ...journal.status(),
      };
    },
  },
  {
    name: "sculpt_script",
    description:
      "Run your own JavaScript in the studio page, where `clayground` is in scope (an async function body: use await and return a JSON-serializable value). For anything the other tools do not cover: clayground.surface({ ... }) for points on the skin, clayground.nearest, clayground.ray, clayground.geo helpers, loops that compute an op list from measurements. Any dataUrl in the answer becomes a picture.",
    inputSchema: {
      type: "object",
      properties: { code: { type: "string" } },
      required: ["code"],
    },
    run: (s, { code }) => s.script(String(code)),
  },
  {
    name: "sculpt_export",
    description:
      "Save the sculpt as a file in the output folder on this computer: accessory (only the active VRM-locked layer, as a bone-local GLB), glb, obj, stl, stl-layers, png or clayground (clayweb is an alias). Returns the file's path.",
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["accessory", "glb", "obj", "stl", "stl-layers", "png", "clayground", "clayweb"],
        },
      },
      required: ["kind"],
    },
    run: (s, { kind }) => s.export(kind),
  },
];

/** What to use instead of a tool the studio at this address cannot run yet. */
const FALLBACK = {
  sculpt_looks:
    "build from sculpt_recipes and judge the result with sculpt_render (grey: true for the form, then a stage and material)",
  sculpt_style_check:
    "judge the colors from a sculpt_render picture: one dominant color, two or three color families",
  sculpt_craft_check:
    "render grey from front, side and three-quarter with sculpt_render and look for an outline that is one lump, two sides that match to the voxel, and a straight stack with no lean",
};

/* ---------- JSON-RPC over stdio ---------- */

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

/** A saved run is waiting for this studio, which has had nothing done in it (the bridge was restarted). */
let pending = false;
let started = false;
/** The studio is as it opened: with its starting ball of clay and nothing made yet. */
let untouched = false;

async function callTool(name, input) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool)
    throw Object.assign(new Error(`Unknown tool ${name}`), { code: -32602 });
  return alone(async () => {
    try {
      const local = tool.local?.(input ?? {}) === true;
      const s = local ? null : await studio();
      if (local) mkdirSync(OUT, { recursive: true });
      const notes = [];
      if (!local && !started) {
        started = true;
        const have = await s.call("state").catch(() => null);
        untouched = have?.undo === 0;
        pending = untouched && journal.state.steps.length > 0;
        if (pending && name !== "sculpt_status")
          notes.push(
            `A saved run is waiting: ${journal.describe()}. sculpt_status { resume: true } rebuilds it.`,
          );
      }
      let given = input ?? {};
      if (name === "sculpt_do" && Array.isArray(given.ops)) {
        const fresh = given.ops.some((o) => o?.do === "new");
        if (pending) {
          // Never write over a saved run without being told to: starting with `new` is being told.
          if (!fresh)
            throw new Error(
              `A saved run is waiting for this empty studio (${journal.describe()}). Call sculpt_status { resume: true } to carry on from it, or start your ops with { do: "new" } to begin again (the saved run is kept as a file).`,
            );
          notes.push(`The saved run was kept as ${journal.setAside()}.`);
          pending = false;
        } else if (untouched && !fresh && !config.cdp) {
          // The studio opens with a ball of clay to build on; an agent almost never means that.
          given = { ...given, ops: [{ do: "new" }, ...given.ops] };
          notes.push(
            "The studio opens with a ball of clay, so the first op started from a clean sculpt ({ do: 'new' } first; send your own to choose the detail).",
          );
        }
        untouched = false;
      } else if (name === "sculpt_script") untouched = false;
      const answer = await tool.run(s, given);
      if (name === "sculpt_do" && given.ops?.slice(0, answer.done).some(op => op?.do === "new"))
        study = createStudy();
      let next = "";
      try {
        next = journal.note(name, given, answer);
      } catch (e) {
        log(`notebook: ${e instanceof Error ? e.message : e}`);
      }
      const shown = tool.show ? tool.show(answer) : answer;
      const out =
        shown &&
        typeof shown === "object" &&
        typeof shown.text === "string" &&
        Object.keys(shown).length === 1
          ? { content: [{ type: "text", text: shown.text }] }
          : present(shown, s, name.replace(/^sculpt_/, ""));
      return {
        ...out,
        content: [
          ...out.content,
          ...notes.map((text) => ({ type: "text", text })),
          ...(next ? [{ type: "text", text: `Next: ${next}` }] : []),
        ],
      };
    } catch (e) {
      let message = e instanceof Error ? e.message : String(e);
      // A tool whose door function the studio at this address does not have
      // yet: say so plainly, so the agent stops retrying it and works on.
      const missing = /clayground\.(\w+) is not a function/.exec(message);
      if (missing)
        message = `The studio at ${config.url ?? process.env.CLAYGROUND_URL ?? "https://www.clayvr.com/sculpt"} does not have clayground.${missing[1]} yet, so ${name} cannot run there (it comes with a studio update that is not live yet). Carry on without it: ${
          FALLBACK[name] ?? "sculpt_look and sculpt_render show the work"
        }.`;
      log(`${name}: ${message.slice(0, 200)}`);
      return {
        isError: true,
        content: [
          { type: "text", text: message },
          { type: "text", text: `Next: ${journal.refused(name)}` },
        ],
      };
    }
  });
}

async function handle(message) {
  const { id, method, params } = message;
  const reply = (result) => id !== undefined && send({ id, result });
  const fail = (code, text) =>
    id !== undefined && send({ id, error: { code, message: text } });
  try {
    if (method === "initialize") {
      const asked = params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: SERVER,
        instructions:
          "Start original work with sculpt_manual {} for the bundled artist skill. Check sculpt_status before editing existing work. Block the gesture with sculpt_do. Inspect sculpt_study silhouette, revise the largest issue and repeat with compare:true. Use sculpt_probe for contact, sculpt_study form for planes and finish for color. Checkpoint before risky edits. Recipes are optional starting points. Judge actual images. Deliver an editable project and the requested render or export. Use sculpt_check for prints. Agent work cannot be published to the gallery.",
      });
    }
    if (
      method === "notifications/initialized" ||
      method?.startsWith("notifications/")
    )
      return;
    if (method === "ping") return reply({});
    if (method === "tools/list")
      return reply({
        tools: TOOLS.map(({ run: _run, show: _show, local: _local, ...tool }) => tool),
      });
    if (method === "tools/call")
      return reply(await callTool(params?.name, params?.arguments));
    return fail(-32601, `Method not found: ${method}`);
  } catch (e) {
    return fail(e?.code ?? -32603, e instanceof Error ? e.message : String(e));
  }
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return send({ id: null, error: { code: -32700, message: "Parse error" } });
  }
  // Requests are answered when done; a long sculpt step does not block the next read.
  void handle(message);
});
lines.on("close", async () => {
  try {
    if (opening) await (await opening).close();
  } finally {
    process.exit(0);
  }
});
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
