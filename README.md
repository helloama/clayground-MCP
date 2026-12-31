# Clayground MCP

An MCP server that lets an AI agent sculpt 3D clay in the [Clayground](https://www.clayvr.com/sculpt) browser studio. It opens the studio in a browser it controls, gives the agent tools to change the clay and look at it, and saves pictures and exports to a folder on your computer. Nothing is uploaded: the clay stays in that browser.

[![Clayground MCP on Glama](https://glama.ai/mcp/servers/helloama/clayground-MCP/badges/score.svg)](https://glama.ai/mcp/servers/helloama/clayground-MCP)

![A pangolin, blocked out in 11 ops and then worked with scales and a finer layer for the head](pictures/pangolin-before-after.jpg)

![A psychedelic designer toy, six views](pictures/toy-sheet.jpg)

![A designer-toy figure in a hoodie with checkered sleeves, four views](pictures/figure-sheet.jpg)

All three were sculpted by an agent through these tools. The scripts that did it are in [examples/](examples/).

Everything an agent makes is marked `madeWith: "agent"` in the saved file. The door cannot publish to the gallery, mint anything or sign in. Clayground's gallery is for work made by hand; this is a separate door for developers and agent builders.

## Give the agent an art lesson

Start with `sculpt_manual {}`. The [sculpting skill](skills/clayground-sculpting/SKILL.md) ships inside the bridge. It can be read before opening Studio. Clients that support skills can also use the folder directly. Installing the MCP does not change your client’s skill settings.

Try asking for “a lanternfish afraid of its own light. Show me where the silhouettes touch, revise that shape, then give me a three-quarter render and the editable layers.” The [worked example](examples/lanternfish.mjs) exports four batches of operations. Send each as the ops of a separate sculpt_do call in a fresh scene. Study the outline after block and lift, the planes after expression and the color after finish.

## Set up

You need Node 20 or newer and either Google Chrome or Chromium (`npx playwright install chromium`).

Claude Code:

```
claude mcp add clayground -- npx -y github:helloama/clayground-MCP
```

Claude Desktop, Cursor and other clients take the same command in their MCP settings:

```json
{
  "mcpServers": {
    "clayground": {
      "command": "npx",
      "args": ["-y", "github:helloama/clayground-MCP"]
    }
  }
}
```

Then ask: "Read the sculpt manual, then sculpt a pangolin. Block out the big forms, look from several angles after every step, run the critic, and keep a checkpoint before each big change."

Options, added after the package name:

| Option                | What it does                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| `--headed`            | Shows the browser window, so you can watch the sculpt grow.                                    |
| `--cdp <endpoint>`    | Drives your own Chrome, started with `--remote-debugging-port=9222` (`http://127.0.0.1:9222`). |
| `--out <folder>`      | Where pictures and exports go. Default `~/clayground-agent`.                                   |
| `--url <studio url>`  | The studio page. Default `https://www.clayvr.com/sculpt`. Use your own dev server to test.     |
| `--width`, `--height` | The window size. Default 1280 by 900.                                                          |

The same settings can come from the environment as `CLAYGROUND_URL`, `CLAYGROUND_CDP` and `CLAYGROUND_OUT`.

## Tools

| Tool                 | What it does                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `sculpt_manual`      | The manual, by topic (`card`, `shape`, `sweep`, `layer`, `detail`, `seeing`, `recipes`, `looks`, `armature`, `accessory`, `craft`, `head`, `hair`, `hand`, `limits`, `all`). |
| `sculpt_recipes`     | Lists the recipes (vase, mug, planter, fella and the five looks), or shows one with every setting's range, unit and default.              |
| `sculpt_looks`       | The five looks (`grin`, `balloon`, `goo`, `bruiser`, `trip`): shapes, proportions, palette, material, stage and ideas for each.           |
| `sculpt_style_check` | Reads the colors on the skin against a look and says PASS or FAIL, with one fix for each FAIL.                                            |
| `sculpt_craft_check` | Does it look hand-sculpted or generated? Measures matching sides, lean, outline, small-scale detail and parts, with one op for each tell. |
| `sculpt_state`       | Layers, camera, triangles, undo depth.                                                                                                    |
| `sculpt_do`          | Run ops, then optionally look, in one call. A refused op names the field and the allowed range and changes nothing.                       |
| `sculpt_study`       | Inspect four angles in two grids. Choose silhouette, form or finish. Repeat the same phase with compare set to true to include its last primary grid. |
| `sculpt_probe`       | Find the nearest points and surface normals on a named layer using world coordinates. |
| `sculpt_look`        | Pictures of the clay as color, normals, depth, layers or silhouette, from any views, or closed in on a spot.                              |
| `sculpt_render`      | A finished picture, rendered on this computer: soft studio light, real shadows, reflections, and clear resin, jelly, chrome or vinyl. `grey: true` shows the bare form. `video` saves a turntable MP4 or GIF. |
| `sculpt_critique`    | Reads the surface: how much of the clay shows form at this scale, the biggest smooth stretches, and a heat map.                           |
| `sculpt_check`       | Will it print? PASS or FAIL for each question a slicer asks, with one fix and a place for each FAIL.                                      |
| `sculpt_compare`     | Scores the silhouette against a picture and draws where it differs.                                                                       |
| `sculpt_checkpoint`  | Keep, list or restore a named copy of the whole sculpt.                                                                                   |
| `sculpt_status`      | The notebook: goal, what was done, what is left to check. After a restart, `resume: true` rebuilds the sculpt.                            |
| `sculpt_script`      | Run your own code in the page, with `clayground` in scope.                                                                                |
| `sculpt_export`      | GLB, OBJ, STL, PNG, `.clayground` or a bone-locked accessory GLB into the output folder.                                                                                  |

What the ops can do, in short: one `stroke` op is hand brushwork on the skin: crease, pinch, clay, flatten, inflate or any other brush along paths that are laid onto the surface, each dab facing out of it, with pen pressure that thins the ends, rows built side by side (`hatch`) and a smoothing pass, all as one undo step. One `texture` op lays hundreds of marks (scales, plates, studs, fur, wrinkles, pores) as a single undo step. `array` repeats a shape along a ring, a line, a path or over the skin. `loft` stretches fins, petals and ears. `refine` moves one part of a model to a finer layer so it can take two to four times the detail. `surface` and `nearest` tell the agent where the skin is without a picture. The whole manual is plain text at [clayvr.com/llms-full.txt](https://www.clayvr.com/llms-full.txt).

### Brushwork on the skin

A sculptor in Nomad works a face in strokes: creases that thin at both ends, clay laid on in rows and softened, edges pinched sharp. The `stroke` op gives an agent the same strokes. The agent writes its paths roughly where the surface is, and the studio lays them onto the skin, so a stroke into an eye socket or around a cheek lands where it should.

```json
{ "do": "stroke", "tool": "crease", "radius": 0.03, "pressure": "taper", "mirror": "x",
  "strokes": [[[0.05, -0.04, 0.42], [0.09, -0.1, 0.41], [0.11, -0.16, 0.38]]] }
```

Both heads below got the same paths, from the same guess at where the skin is. With `brush`, the lips fell inside the jaw and vanished, and the cheekbones came out as slabs facing forward. With `stroke`, they landed on the skin.

![The same head and the same rough paths, drawn with brush (top) and with stroke (bottom)](pictures/brush-vs-stroke.jpg)

## Looks

![Five original characters, one in each look: a grinning hooded mascot, a balloon strongman, a drooping goo figure, a tiny-headed bruiser and an airbrushed creature with a bead-chain face](pictures/five-looks.jpg)

A look is a way of working, a set of choices about shapes, proportions, color, material and light, taken from reading glossy VR-sculpted toy scenes and one artist's own airbrushed toys. It is not a character: the point is to make a new one in it, never a copy of someone else's. `sculpt_looks` lists the five; each says what to build, what to avoid, a stage to shoot it on and a few ideas for characters of your own. `{ "do": "recipe", "name": "grin" }` (or `balloon`, `goo`, `bruiser`, `trip`) builds an original character in that look to start from, with every colored part (hair, head, eyes, clothes, props) on a layer of its own. `{ "do": "stage", "style": "goo" }` sets the backdrop, light and camera. `sculpt_style_check` reads the colors on the skin and says whether the look's rules hold (one dominant hue, the number of color families, enough saturation), with one fix for each failure. It reads color, not likeness; whether the character is charming is the agent's judgment of the pictures.

## Working like a sculptor: spheres, bones, then detail

A recipe is a start, and a start that is the same every time looks generated. Sculptors begin with an armature of big spheres, expand it, and only then add what the big forms carry. The bridge has the same moves.

`{ "do": "armature", "joints": [...] }` writes a figure as spheres joined by bones (joints with a position and a radius, each with a parent), then presses `lumps` of uneven small spheres along the bones and moves the mirrored side with `asym`, so the two sides do not match. It returns where every joint ended up. Lay the brow, nose and ears on the real skin (`nearest` first), cut the mouth and creases as grooves, and give every color its own layer. `sculpt_craft_check` then measures the tells of generated work (mirror-perfect sides, no lean, one lump of an outline, equal smoothness at every size, one layer for everything) and says what to try for each. `sculpt_manual` with topic `craft` is the whole workflow; `examples/bog-troll.mjs` runs it from start to finish.

![A bog troll made with one armature op, then brow, nose and ears on the real skin, carved folds and a layer for every color, from the front and the side](pictures/bog-troll.jpg)

## Accessory Mode for VRM avatars

Use MCP 2.8 or later with a Studio build that offers `sculpt_manual` topic `accessory`. Send this to `sculpt_do` to add a separate test cap to the current project.

```json
{"ops":[
  {"do":"layer","action":"add","name":"Cap"},
  {"do":"shape","shape":"sphere","at":[0,0,0],"size":0.2,"color":"#c26076"},
  {"do":"accessory","bone":"head"},
  {"do":"layer","action":"pose","position":[0,0.77,0],"rotation":[0,0,10],"scale":0.6}
]}
```

The accessory operation keeps the selected layer in place and returns the joint's world position in meters. Add `"vrm":"/path/to/avatar.vrm"` to use the rest joints of a local VRM 1.0 avatar. Omit it to keep the current guide or pass `"vrm":null` to return to the 1.7 m mannequin. A named `layer` selects that layer before binding. Use `"bone":null` to unlock it. The manual lists all 16 supported joints and default pivots.

Send `{"kind":"accessory"}` to `sculpt_export` to save only the active visible layer. In a character builder, read the GLB root's `extras.claygroundAccessory.bone` and parent that node to the normalized VRM joint. Its local translation in meters, quaternion (x, y, z, w) and scale already encode the fit. The same values appear in `extras.claygroundAccessory` as `position`, `rotation` and `scale` for inspection. Apply them only once. The [Three.js guide](https://www.clayvr.com/attach-glb-to-vrm-bone) has a loader example.

## Recipes, the print check and the notebook

These three are for small models, short contexts and anyone who wants a good first result without writing geometry.

A recipe is one op that builds a whole object from a few numbers: `{ "do": "recipe", "name": "mug", "height": 0.8 }`. Every setting has a range, a unit and a default, a wrong one is refused with the allowed range, and the object is made of ordinary ops, so the agent can look at it and keep going by hand. Each recipe's defaults and examples are built in the tests and pass the print check.

`sculpt_check` asks what a slicer would. Is the surface closed. Is it one body. Are there sealed hollows. Does it stand. Is there a flat first layer. Is any part thinner than 1.2 mm. Does too much hang out over nothing. Each question comes back as `PASS` or `FAIL`, and each `FAIL` says what to change and where.

Every answer ends with a `Next:` line, one thing to try, worked out from what has been done since the last look, critique and check. An agent with no plan of its own can follow it.

The notebook is `journal.json` in the output folder. It keeps the goal and every change that worked, in order, and it is rewritten after each one. If the bridge restarts, the new browser has no clay; the first answer says a saved run is waiting, and `sculpt_status` with `resume: true` rebuilds it. Use one output folder (`--out`) for each agent.

The studio opens with a ball of clay. The bridge clears it before the first op (it says so), so a mug starts from nothing; send `{ "do": "new", "detail": 64 }` yourself to choose how fine the clay is.

## A head with a face in one op

Faces are where agent sculpts look least like a sculptor's: a ball with two eye shapes stuck on it, a sphere for a nose and a cut for a mouth. `sculpt_do` takes a `head` op that blocks a head in the way a portrait sculptor does, from a few settings, as ordinary studio ops:

- a cranium, jaw, chin, cheekbones, cheeks and the rounded muzzle the lips lie on, blended into one skin;
- eyes set in sockets under a brow ridge, each an eyeball with a cornea standing out of it (iris, pupil and a spark of light) on a fine glossy layer of its own, under lids of skin with an almond-shaped opening;
- a nose with a bridge, tip, wings and nostrils; lips with a cupid's bow; ears with a rolled rim and a lobe;
- brows built up in clay strokes, and the creases that make a face read laid on the skin with `stroke`: lid folds, the line between the lips, smile lines, the philtrum, and forehead lines and crow's feet with `age`.

`style` is `real`, `stylized` or `cartoon`, and `eyes`, `nose`, `mouth`, `lips`, `ears`, `open`, `smile`, `jaw`, `cheeks`, `brows`, `age`, `neck`, `facing` and the colors change it.

```
sculpt_do { "ops": [
  { "do": "head", "at": [0, 1.6, 0], "size": 0.25, "style": "stylized", "smile": 0.4, "irisColor": "#6b4a2b" }
] }
```

![Before: a face from 12 ops, the way the manual used to suggest. After: one head op, and the same op in other styles.](pictures/head-before-after.jpg)

It is a start, not a finish: sculpt over it with `stroke` (crease, clay, pinch, smooth) on the head layer, and add `hair` on top. `sculpt_manual { "topic": "head" }` gives every setting.

## Hair and hands in one op

Hair and hands are where hand-built sculpts look most like a beginner's: a smooth cap with a few blobs for bangs, and mitts for hands. `sculpt_do` takes two ops that build them the way a character sculptor does, and that the studio runs as ordinary shapes, lofts and sweeps on their own layer, so `undo` and every other tool work on them as usual.

- `hair` grows a head of hair from the head's place and size: a cap that frames the face, then 18 to 22 flat locks that run from the crown over the skull and fall with weight, bangs swept by the part, and buns if asked. `style`: `short`, `bob`, `long`, `swept` or `spiky`; `drop`, `volume`, `bangs`, `part`, `flip`, `buns`, `color` and `seed` change it.
- `hand` makes a hand at the wrist: a palm with a thumb pad and knuckles in an arc, jointed fingers that taper, and a thumb off the side of the palm. `fingers` (3, 4 or 5), `curl`, `spread`, `thumb`, `chunk` and `nails` shape it, and `mirror: "x"` makes the other hand too.

```
sculpt_do { "ops": [
  { "do": "hair", "head": { "at": [0, 1.62, 0.02], "size": [0.21, 0.24, 0.22] }, "style": "bob", "color": "#2b2230" },
  { "do": "hand", "at": [0.42, 1.08, 0.02], "point": [0.3, -1, 0.1], "palm": [-1, 0, 0.2], "curl": 0.35, "mirror": "x" }
] }
```

The answer says how many steps each one made and on which layer, and one `undo` per step takes it away. `sculpt_manual { "topic": "hair" }` and `{ "topic": "hand" }` give every setting.

## Finished pictures: `sculpt_render`

`sculpt_look` shows the studio's live view, drawn for working in. `sculpt_render` exports the sculpt as a GLB and renders it on this computer the way a portfolio or product shot looks: big soft lights that keep their place over the camera's shoulder, a seamless backdrop the model stands on with soft contact shadows, reflections, and see-through materials. It is a small path tracer in plain JavaScript (`render.mjs`), with no packages and no graphics card, using every core.

- `grey: true` renders every layer in one neutral clay, the way sculptors judge form: no paint to hide a weak shape. Use it after each big change of shape.
- `stage`: `studio` (neutral grey, soft key and rim light), `product` (bright pastel seamless, soft overhead light), `sunlit` (warm low sun, crisp shadow), `dark` (deep backdrop, colored rims). `backdrop` takes a color or a `[top, bottom]` pair.
- `materials` by layer name, or `"*"` for all: `clay`, `matte`, `satin`, `vinyl`, `gloss`, `ceramic`, `pearl`, `wax`, `chrome`, `metal`, `gold`, `silver`, `copper`, `resin`, `jelly`, `frosted`, `glass`, `glow`, or `{ "kind": "resin", "color": "#ff3046", "roughness": 0.05 }`. A layer with none takes the nearest to its studio finish.
- `views` (up to four, side by side), or `turntable: 8` for a sheet of views round the model. `quality`: `draft` (a few seconds), `good`, `final` (a minute or two).
- `video: "auto"` renders one smooth turn of the model and saves it as an MP4 (when ffmpeg is on this computer) or an animated GIF, for a portfolio, a post or a store page. `duration` is the length of the turn in seconds (1 to 10). The noise pattern stays still from frame to frame, so the video does not shimmer.
- `file` renders any GLB on this computer, with no studio at all.

```
sculpt_render { "grey": true, "views": ["front", "side", "three-quarter"], "quality": "draft" }
sculpt_render { "stage": "product", "backdrop": ["#ffe9ec", "#f7cfd6"], "materials": { "*": "jelly" }, "quality": "final" }
sculpt_render { "video": "auto", "duration": 4, "quality": "good" }
```

## Without an MCP client

An agent that already has a browser tool (Claude in Chrome, Playwright) needs none of this. Open [clayvr.com/sculpt](https://www.clayvr.com/sculpt), run `clayground.help()` in the page and follow it. `window.clayground` is the same door these tools use.

To run an example on its own:

```
git clone https://github.com/helloama/clayground-MCP
cd clayground-MCP
npm install
node examples/pangolin.mjs
```

Pictures land in `~/clayground-agent` (or `CLAYGROUND_OUT`). `examples/psychedelic-toy.mjs` builds the toy and `examples/designer-figure.mjs` builds the figure (eyes with half lids, a bob with coil buns, checkered sleeves, sneakers); each takes several minutes, and `STOP=2` stops after the second stage.

## Limits

These are the studio's limits, the same for an agent as for a person sculpting by hand.

- **Clay:** about 128 MB on a computer and 64 MB on a phone. A layer holds 32 to 192 voxels across its box (160 and 192 only on a computer): a 128-voxel layer is about 15 MB, a 192-voxel one about 50 MB. 16 layers, up to 40 undo steps (fewer when big layers fill the memory) and six checkpoints.
- **Size of a mark:** in a layer's own units a shape's half-size runs 0.02 to 0.9 and a sweep's radius 0.01 to 0.6. A mark thinner than about 1.2 voxels disappears. For finer work, put the part on a small posed layer (`refine` does this in one op): a layer posed at scale 0.25 has voxels a quarter of the size, so its marks can be a quarter as thin.
- **Marks in one op:** up to 2000 in one texture or array op; up to 400 strokes and 20,000 brush dabs in one stroke op. A stroke reads the skin as it was before the op, so a stroke that rides on another one goes in the next op.
- Render passes need WebGL. On a computer with no graphics card the studio draws in software, and an op takes seconds, not milliseconds.
- `sculpt_render` works on the CPU: a good picture of a 200,000-triangle sculpt takes about 10 to 30 seconds on four cores, a final one a minute or two. It renders what the GLB export holds, so a layer's finish shows as the nearest render material, not the studio's exact shader. A 3-second draft video (72 frames at 320 pixels) takes about a minute and a half on four cores; a good one at 480 pixels, about four minutes.
- `hair` and `hand` each take a layer of their own, so a character with both hands mirrored uses three. `head` takes two (the head at detail 192 and the eyes at 160, about 80 MB together); on a phone give it `detail: 128` (about 30 MB). Long hair on a head bigger than about 0.4 across is more than one layer holds; the op says so and changes nothing.
- `sculpt_looks`, `sculpt_style_check`, `sculpt_craft_check` and the `armature`, `stage` and `stroke` ops (and `head`, which lays its creases with `stroke`) need a studio build that has them. On one that does not, the tool says so and names what to use instead.
- The critic reads surface detail (smooth stretches, thin spots). Whether the model looks like what it should is the agent's judgment of the pictures.

### Why the detail stops at 192

Clay is a grid of voxels, so each step finer costs the cube: a 384-voxel layer needs about 400 MB, three times what the whole sculpt may use on a computer, and a project file of about 850 MB. We tried it with the browser's limits switched off. The thinnest grooves come out a little crisper than at 192, and a whole face looks almost the same. A small posed layer at 192 already gives one part the same fineness for about 50 MB, so that is the way to go finer.

![The same grooves and ridges at detail 128, 192 and 384](pictures/detail-128-192-384.png)

## Where the code comes from

This repository is a copy of the bridge from the Clayground project, published so anyone can run it. The studio it drives is the live site.

## License

The code is MIT licensed: see [LICENSE](LICENSE). The pictures in `pictures/` are by Emotionull and are not covered by it. The Clayground name, studio and site are not licensed by this repository.
