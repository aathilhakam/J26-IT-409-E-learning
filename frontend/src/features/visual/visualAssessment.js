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
  creative_coloring: { name: "Creative Colouring", factors: artworkFactors, instruction: "Look at the outline. Choose any colours you like and colour the picture in your own way.", demo: "demo-colouring" },
  creative_drawing: { name: "Creative Drawing", factors: artworkFactors, instruction: "This page is blank. Draw anything you imagine. There is no one right answer.", note: "Supplementary activity. Rubric application is provisional." },
  picture_completion: { name: "Picture Completion", factors: ["originality", "elaboration", "transformation", "organisation"], instruction: "Look at the unfinished shape. Use your imagination to complete the picture in any way you choose. There is no set object to draw.", note: "Transformation anchors are provisional.", demo: "demo-circle" },
};
export const statuses = {
  awaiting_independent_scores: "Awaiting independent scores",
  pending_review: "Ready for teacher review",
  reviewed: "Reviewed",
};

export function comparison(record) {
  if (!record.independent || !record.ai) return [];
  return activities[record.activityType].factors.map((id) => {
    const ai = Array.isArray(record.ai.factor_scores) ? record.ai.factor_scores.find((score) => score.factor_id === id) : null;
    const teacher = record.independent.scores[id];
    const difference = Number.isFinite(ai?.continuous_score) && Number.isInteger(teacher)
      ? ai.continuous_score - teacher : null;
    return { id, ai, teacher, final: record.review?.scores?.[id], difference };
  });
}

const supportForLevel = {
  1: { group: "priority", action: "Prioritize additional support", guidance: "Offer guided, step-by-step practice" },
  2: { group: "development", action: "Targeted practice", guidance: "Provide a short, focused practice activity" },
  3: { group: "strength", action: "Reinforce existing skills", guidance: "Reinforce this skill in the next activity" },
  4: { group: "strength", action: "Maintain or extend skills", guidance: "Maintain this skill or offer a gentle extension" },
};

function validLevel(value) {
  return Number.isInteger(value) && value >= 1 && value <= 4;
}

export function aiVisible(record) {
  return Boolean(record?.independent && record?.ai && record.reviewStatus !== "awaiting_independent_scores");
}

/** Uses only visible rubric levels. AI insights remain provisional until final teacher review. */
export function decisionSupport(record) {
  const activity = activities[record?.activityType];
  if (!activity) return { source: null, factors: [], strengths: [], development: [], priorities: [], complete: false };
  const source = record.review && record.independent ? "review" : aiVisible(record) ? "ai" : null;
  if (!source) return { source: null, factors: [], strengths: [], development: [], priorities: [], complete: false };
  const aiScores = Array.isArray(record.ai?.factor_scores) ? record.ai.factor_scores : [];
  const factorsForActivity = activity.factors.map((id) => {
    const aiFactor = source === "ai" ? aiScores.find((item) => item.factor_id === id) : null;
    const score = source === "review"
      ? record.review?.scores?.[id]
      : aiFactor?.rubric_level;
    if (!validLevel(score)) return { id, score: null, level: null, definition: null, action: null, group: null };
    const [name, ...definitions] = factors[id];
    const strategy = supportForLevel[score];
    return {
      id, name, score,
      level: source === "ai" && typeof aiFactor?.rubric_level_name === "string" && aiFactor.rubric_level_name.trim()
        ? aiFactor.rubric_level_name : levels[score - 1],
      definition: definitions[score - 1],
      group: strategy.group, action: strategy.action,
      guidance: `${strategy.guidance} for ${name}, because the ${source === "review" ? "final teacher-reviewed" : "AI-estimated"} level is ${score} — ${levels[score - 1]}.`,
    };
  });
  const scored = factorsForActivity.filter((item) => item.score !== null);
  return {
    source,
    factors: factorsForActivity,
    strengths: scored.filter((item) => item.group === "strength"),
    development: scored.filter((item) => item.group === "development" || item.group === "priority"),
    priorities: scored.filter((item) => item.group === "priority"),
    complete: scored.length === activity.factors.length,
  };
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

