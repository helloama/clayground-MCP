// A lanternfish who is afraid of its own light. +Z faces the camera.
// Each group can be passed as sculpt_do { ops } in a fresh session.
const ink = "#221735",
  skin = "#4372c8",
  cool = "#66dacb",
  coral = "#fa6453",
  peach = "#ffad62",
  cream = "#fff1bf";
const shape = (at, size, color, extra = {}) => ({
  do: "shape",
  shape: "sphere",
  at,
  size,
  color,
  blend: 0.025,
  ...extra,
});
const tube = (path, radius, color, extra = {}) => ({
  do: "sweep",
  path,
  radius,
  color,
  blend: 0.035,
  ...extra,
});
const layer = (name, detail = 96) => ({
  do: "layer",
  action: "add",
  name,
  detail,
});
const mirror = { mirror: "x" };
export const block = [
  { do: "new", detail: 96 },
  { do: "layer", action: "rename", name: "Reef" },
  shape([0, -0.13, -0.05], [0.55, 0.5, 0.56], skin),
  shape([0, -0.29, 0.21], [0.51, 0.34, 0.39], skin, { blend: 0.14 }),
  tube(
    [
      [0, -0.16, -0.25],
      [0.07, -0.15, -0.48],
      [0.23, -0.09, -0.66],
      [0.39, 0.03, -0.71],
    ],
    [0.37, 0.28, 0.18, 0.105],
    skin,
    { blend: 0.15 },
  ),
  layer("Tail", 64),
  shape([0.54, 0.108, -0.71], [0.27, 0.12, 0.074], coral, {
    turn: [0, -9, 39],
  }),
  shape([0.53, -0.052, -0.71], [0.219, 0.108, 0.066], coral, {
    turn: [0, 4, -25],
    blend: 0.07,
  }),
  layer("Lantern"),
  tube(
    [
      [0, 0.15, 0],
      [0.038, 0.49, 0.034],
      [-0.01, 0.68, 0.19],
      [-0.113, 0.74, 0.39],
      [-0.158, 0.612, 0.552],
      [-0.172, 0.519, 0.6],
    ],
    [0.077, 0.047, 0.037, 0.034, 0.038, 0.044],
    ink,
  ),
  shape([-0.172, 0.491, 0.605], [0.078, 0.063, 0.07], coral),
  layer("Light", 64),
  shape([-0.172, 0.399, 0.61], [0.119, 0.123, 0.119], "#ffcd45"),
];
// The first bulb kisses the forehead in front view. Lift it, then swing it
// towards the left. Compare the two silhouette grids before going on.
export const lift = [
  {
    do: "layer",
    action: "pose",
    layer: "Lantern",
    position: [-0.026, 0.118, 0],
    rotation: [0, 0, 16],
  },
  {
    do: "layer",
    action: "pose",
    layer: "Light",
    position: [-0.026, 0.118, 0],
    rotation: [0, 0, 16],
  },
];
export const expression = [
  layer("Belly", 64),
  shape([0, -0.385, 0.155], [0.465, 0.29, 0.465], cool),
  layer("Fins", 64),
  ...[-1, 1].flatMap((s) =>
    [0, 1, 2].map((i) =>
      shape(
        [s * (0.643 - 0.036 * i), -0.224 - 0.074 * i, 0.018 - 0.061 * i],
        [0.217 - 0.016 * i, 0.077, 0.086],
        i === 0 ? peach : coral,
        {
          turn: [-10, s * 12, s * (10 - i * 15 + (s === 1 ? -20 : 12))],
          blend: 0.04,
        },
      ),
    ),
  ),
  ...[0, 1, 2].map((i) =>
    shape(
      [0.045 + 0.052 * i, 0.325 - 0.068 * i, -0.32 - i * 0.12],
      [0.061, 0.142 - 0.01 * i, 0.103],
      coral,
      { turn: [-35, 0, -12] },
    ),
  ),
  layer("Brow", 64),
  shape([0.223, 0.044, 0.397], [0.253, 0.242, 0.162], skin, mirror),
  layer("Eyes", 96),
  ...[-1, 1].map((s) =>
    shape(
      [s * 0.218, 0.046 - (s === 1 ? 0.035 : 0), 0.484],
      [0.202, 0.207, 0.131],
      cream,
    ),
  ),
  layer("Ink", 96),
  ...[-1, 1].map((s) =>
    shape(
      [s * 0.206 - 0.048, 0.088 - (s === 1 ? 0.036 : 0), 0.568],
      [0.125, 0.134, 0.066],
      ink,
    ),
  ),
  layer("Glints", 128),
  ...[-1, 1].flatMap((s) => [
    shape(
      [s * 0.206 - 0.093, 0.143 - (s === 1 ? 0.036 : 0), 0.623],
      0.033,
      "#ffffff",
    ),
    shape(
      [s * 0.206 - 0.014, 0.058 - (s === 1 ? 0.036 : 0), 0.633],
      0.022,
      cool,
    ),
  ]),
  layer("Pout", 96),
  tube(
    [
      [-0.279, -0.29, 0.535],
      [-0.18, -0.25, 0.59],
      [-0.055, -0.208, 0.624],
      [0.123, -0.228, 0.609],
      [0.245, -0.287, 0.555],
    ],
    [0.06, 0.084, 0.09, 0.09, 0.066],
    coral,
  ),
  tube(
    [
      [-0.26, -0.327, 0.527],
      [-0.185, -0.353, 0.566],
      [0, -0.38, 0.601],
      [0.145, -0.365, 0.574],
      [0.246, -0.31, 0.54],
    ],
    [0.05, 0.085, 0.098, 0.089, 0.048],
    coral,
  ),
  layer("Mouth", 96),
  shape([-0.009, -0.286, 0.641], [0.232, 0.082, 0.06], ink, {
    turn: [0, 0, 3],
  }),
  layer("Fangs", 96),
  shape([0.12, -0.249, 0.693], [0.046, 0.086, 0.038], cream, {
    taper: -0.63,
    turn: [0, 0, -10],
  }),
  shape([-0.168, -0.314, 0.674], [0.047, 0.074, 0.041], cream, {
    taper: 0.65,
    turn: [0, 0, 9],
  }),
];
// The side spots and brow follow points measured with sculpt_probe.
// The dark brow lifts at the inside corner, looking up into the light.
export const finish = [
  layer("Worry", 96),
  tube(
    [
      [0.356, 0.211, 0.477],
      [0.28, 0.24, 0.485],
      [0.188, 0.254, 0.474],
      [0.13, 0.249, 0.459],
    ],
    [0.023, 0.034, 0.045, 0.036],
    ink,
    mirror,
  ),
  layer("Spots", 128),
  ...[
    [0.404, -0.157, 0.419, 0.027],
    [0.446, -0.194, 0.385, 0.023],
    [0.406, -0.219, 0.44, 0.021],
    [0.495, 0.004, 0.144, 0.049],
    [0.507, 0.048, 0.035, 0.04],
    [0.511, 0.054, -0.074, 0.03],
    [0.491, 0.06, -0.185, 0.021],
  ].map(([x, y, z, r]) =>
    shape([x, y, z], r, y < -0.1 ? peach : cool, { ...mirror, blend: 0 }),
  ),
];
