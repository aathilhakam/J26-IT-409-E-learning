export const levels = ["Emerging", "Developing", "Evident", "Strong Evidence"];
const rubric = {
  originality: ["Originality", "Mostly common or obvious elements with minimal transformation.", "Some personal choices or variation.", "Several distinctive choices relevant to the prompt.", "Highly distinctive and meaningful transformation or combination."],
  elaboration: ["Elaboration", "Minimal detail beyond the basic response.", "A small number of relevant additional details.", "Multiple relevant details extending the idea.", "Rich and purposeful details developing the idea without clutter."],
  colour_exploration: ["Colour Exploration", "Very limited or mechanical colour use.", "Some variation in colour choices.", "Varied colours supporting expression and organisation.", "Purposeful and distinctive colour choices strengthening the visual idea."],
  visual_organisation: ["Visual Organisation", "Elements are difficult to interpret as a whole.", "Basic organisation with some unclear relationships.", "Coherent arrangement of elements.", "Strong composition and integration supporting the intended idea."],
  transformation: ["Transformation", "The original circle remains mostly unchanged, with minimal meaningful transformation.", "The circle becomes a recognisable idea through simple, meaningful additions.", "Distinctive and relevant visual features turn the circle into a developed creative idea.", "Purposeful, well-integrated visual features turn the circle into a distinctive, coherent creative idea."],
};
rubric.organisation = ["Organisation", ...rubric.visual_organisation.slice(1)];
export const factors = rubric;
const artworkFactors = ["originality", "elaboration", "colour_exploration", "visual_organisation"];
export const activities = {
  creative_coloring: { name: "Creative Colouring", factors: artworkFactors, instruction: "Choose colours to fill in the picture.", demo: "demo-colouring" },
  creative_drawing: { name: "Creative Drawing", factors: artworkFactors, instruction: "Use your imagination and draw anything you like.", note: "Supplementary activity. Rubric application is provisional." },
  picture_completion: { name: "Picture Completion", factors: ["originality", "elaboration", "transformation", "organisation"], instruction: "Use your imagination to turn the circle into anything you like.", note: "Transformation anchors are provisional.", demo: "demo-circle" },
};
export const statuses = {
  awaiting_independent_scores: "Awaiting independent scores",
  pending_review: "Ready for teacher review",
  reviewed: "Reviewed",
};

export function comparison(record) {
  if (!record.independent || !record.ai) return [];
  return activities[record.activityType].factors.map((id) => {
    const ai = record.ai.factor_scores.find((score) => score.factor_id === id);
    const teacher = record.independent.scores[id];
    return { id, ai, teacher, final: record.review?.scores[id], difference: ai ? ai.continuous_score - teacher : null };
  });
}

export function progressSeries(records, activity, version, factor) {
  return records.filter((r) => r.activityType === activity && r.ai?.rubric_version === version &&
      r.independent && activities[activity].factors.includes(factor))
    .map((r) => ({
      id: r.assessmentId, date: r.createdAt,
      ai: r.ai.factor_scores.find((s) => s.factor_id === factor)?.continuous_score,
      independent: r.independent.scores[factor], reviewed: r.review?.scores[factor],
    }))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
}

export function scoringPayload(ids, form) {
  const scores = Object.fromEntries(ids.map((id) => [id, Number(form.get(id))]));
  if (Object.values(scores).some((v) => !Number.isInteger(v) || v < 1 || v > 4)) {
    throw new Error("Choose a rubric level for every factor.");
  }
  return { scores, comments: String(form.get("comments") ?? "").trim() };
}

