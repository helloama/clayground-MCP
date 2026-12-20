// A study repeats the same cameras after each edit. Only the last sheet
// lives in memory. Image data never enters the replay journal.
const studies = {
  silhouette: {
    passes: ["silhouette", "color"],
    question:
      "Which angle loses the action? Find a tangent or a missing gap. Change one large mass before adding detail.",
  },
  form: {
    passes: ["normal", "color"],
    question:
      "Follow the light across the surface. Where does a plane collapse or a part float? Check contact with sculpt_probe.",
  },
  finish: {
    passes: ["color", "layers"],
    question:
      "Where does your eye land first? Check the back, seams and stray fragments. Quiet a competing accent before rendering.",
  },
};

export function createStudy() {
  let last;
  return async (studio, { phase = "silhouette", compare = false } = {}) => {
    if (typeof phase !== "string" || !Object.hasOwn(studies, phase))
      throw Error("phase must be silhouette, form or finish");
    const { passes, question } = studies[phase];
    const views = ["front", "side", "three-quarter", "back"];
    const prior = compare && last?.phase === phase ? last.image : null;
    const now = [];
    let legend;
    for (const pass of passes) {
      const sheet = await studio.look({ views, pass, size: 320, grid: true });
      if (!sheet?.images?.[0]?.dataUrl || sheet.images.length !== 1)
        throw Error(
          "Expected one grid per pass. Use sculpt_look for individual views.",
        );
      if (sheet.legend) legend = sheet.legend;
      now.push(sheet.images[0]);
    }
    last = { phase, image: now[0] };
    return {
      ok: true,
      phase,
      views,
      question,
      ...(legend ? { legend } : {}),
      order: [...(prior ? ["previous " + passes[0]] : []), ...passes],
      ...(compare && !prior
        ? { note: "No previous study of this phase. This is the baseline." }
        : {}),
      images: prior ? [prior, ...now] : now,
    };
  };
}

export async function probe(studio, { points, layer = "active" }) {
  if (
    !Array.isArray(points) ||
    points.length < 1 ||
    points.length > 32 ||
    points.some(
      (p) => !Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite),
    )
  )
    throw Error(
      "Give 1 to 32 world points, each [x,y,z] with finite coordinates.",
    );
  if (
    !(typeof layer === "string" && layer.trim()) &&
    !(Number.isInteger(layer) && layer > 0)
  )
    throw Error("Use a layer name, id or positive layer number.");
  const r = await studio.call("nearest", points, { layer, space: "world" });
  return {
    ...r,
    layer,
    space: "world",
    guide:
      "In input order. at and normal are world coordinates. distance uses layer units. A null means no nearby surface. Verify the normal faces the intended side before placing a feature.",
  };
}
