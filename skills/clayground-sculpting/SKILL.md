---
name: clayground-sculpting
description: Sculpt original editable 3D characters, creatures and props with Clayground MCP. Use for building, inspecting, revising or rendering clay in Clayground, including reference matching and print preparation.
---

# Sculpt in passes

Start with the user’s subject, medium and intended use. A good test is whether the pose reads without paint. When editing, inspect `sculpt_status` and `sculpt_state` first. Preserve existing work. A new scene clears the current one. Use `sculpt_checkpoint` with `{"action":"save","name":"block"}` before trying a risky direction. Restore by name if the revision loses the gesture.

For a complete worked example, read `sculpt_manual` topic `lanternfish` on MCP 2.7+. It returns four batches and the review questions between them. Adapt the method to the brief.

## Give the form a job

Pick a verb, a viewing angle and one defining relationship. For example, a tiny fish afraid of its own lamp looks up while pulling its chin away. Sketch the arch of the cable against the round body. Leave a gap between the lamp and the forehead. A name and a palette alone won’t carry that story.

For a brief with a reference, match landmarks first. Compare head width to body width, shoulder slope, negative spaces and the silhouette at the same camera angle with `sculpt_compare`. Preserve intentional symmetry or stylization. Use recipes when they help the brief. For a new design, invent its gesture and major proportions before choosing a shortcut.

## Work from large to small

1. **Mass and weight.** Set the line of action with a tapered sweep or the armature tool. Place the dominant volume, its counterweight and the base of support. A standing figure needs weight over a planted foot. A seated one needs compressed forms at the seat. For a vessel, start with the side profile and spin it. For a prop, model grip, thickness and joins before decoration.
2. **Read the silhouette.** Call `sculpt_study` with `{"phase":"silhouette"}`. Inspect the actual grids. From front, side, three-quarter and back, find the weakest outline. If two edges just kiss, make a clear overlap or open a gap. A front view can hide a flat face or a tail running straight back. Move the big part before refining its edges.
3. **Compare one edit.** Change the thing that broke the read. Repeat the same phase with `"compare":true` immediately after editing. The previous primary grid appears first if available. Keep the better version. Framing can refit as bounds change. Judge proportions, not pixel displacement.
4. **Turn the planes.** Use phase `form` to inspect normals beside color. Cut a socket before setting the eye. Wrap the lid over the eyeball. Let the upper lid occlude part of the iris. Aim both pupils at the same target. Carry a cheek into the side plane. Vary soft transitions and sharp edges around the focal point. A silhouette that works from only one side needs volume before detail.
5. **Set the rhythm.** Try a broad quiet area next to a cluster of small, varied marks. Taper the cluster away from the focal point. Repeat a curve from the body in a secondary form. Reserve the strongest light-dark contrast for the intended focus. `sculpt_critique` reports smoothness. A smooth cheek may already be finished.
6. **Check the whole object.** Use phase `finish` to inspect the back, layers, stray pieces and where the eye lands. In a grey `sculpt_render`, check how shadows describe the actual form. Test one lit three-quarter view before a costly turntable. If a beauty angle hides a flaw, correct the clay.

## Place features on real clay

Send small batches to `sculpt_do`. Front is +Z, up is +Y and +X points right. Shape sizes are half-extents. A 96 grid spans roughly two units, so a 0.02-wide stroke may disappear. Keep broad masses coarse. Use a finer local layer for small features. Read `sculpt_manual` topics `shape`, `sweep`, `layer`, `detail` or `armature` as needed.

Probe the intended support layer before placing details. For example, on the bundled lanternfish, `sculpt_probe` with `{"layer":"Reef","points":[[0.40,-0.159,0.415]]}` found skin near [0.404, -0.157, 0.419]. Place a small raised spot centered there so half of it sinks into the clay. To lift a bead of radius r, try moving its center 0.35 times r along the returned normal. Check the contact in profile. A miss or a normal pointing the wrong way means move the probe closer to the intended side. A probe finds the nearest surface, which can be across a fold.

Probe points come back in world coordinates. Use an unposed layer for placement or read the world-space rules before editing a transformed layer. Name parts an artist might change separately. Keep features on the same layer when they need to melt together. A cut affects the active layer. The memory limit can arrive before the 16-layer limit. In the lanternfish example, 64 for fins and belly, 96 for most forms and 128 for glints and spots left room for all 15 layers. If memory runs short, lower the detail of a broad layer before sacrificing the face. Check the result of each batch. On failure, resume at the reported index because earlier steps can remain.

## Deliver what the artist needs

Keep the editable project with `sculpt_export` kind `clayground` (older bridges use `clayweb`). Add the requested GLB, image or clip. For a print, run `sculpt_check`, fix the reported faults and inspect the sliced result before describing print readiness. Report paths, what you inspected and any remaining issue. Agent files keep their attribution and cannot go to the hand-made gallery.

If study or probe tools are unavailable, use `sculpt_look` with matching views and passes, and the Studio manual’s `nearest` method. If you cannot see images, say so. Tool success alone cannot establish visual quality.
