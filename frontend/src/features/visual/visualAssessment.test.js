import test from "node:test";
import assert from "node:assert/strict";
import { activities, aiVisible, comparison, decisionSupport, factors, progressSeries, scoringPayload } from "./visualAssessment.js";

const activity = "picture_completion";
const ids = activities[activity].factors;
const independent = { scores: Object.fromEntries(ids.map((id) => [id, 2])) };
const record = {
  assessmentId: "1", activityType: activity, createdAt: "2026-01-01",
  independent, ai: { rubric_version: "v1", factor_scores: [...ids].reverse().map((factor_id, i) => ({ factor_id, continuous_score: 2 + i / 4 })) },
};

test("compares by factor identifier and excludes AI until independent scoring", () => {
  assert.deepEqual(comparison({ ...record, independent: null }), []);
  const values = comparison(record);
  assert.deepEqual(values.map((value) => value.id), ids);
  assert.equal(values[0].difference, .75);
  assert.equal(values[0].final, undefined);
});

test("progress uses comparable records and preserves missing final scores", () => {
  const records = [
    { ...record, assessmentId: "2", createdAt: "2026-01-02", review: { scores: { originality: 4 } } },
    { ...record, activityType: "creative_drawing" },
    { ...record, ai: { ...record.ai, rubric_version: "v2" } },
    record,
  ];
  const values = progressSeries(records, activity, "v1", "originality");
  assert.deepEqual(values.map((value) => value.id), ["1", "2"]);
  assert.equal(values[0].reviewed, undefined);
  assert.equal(values[1].reviewed, 4);
});

test("teacher submission requires all exact activity factors and integer levels", () => {
  for (const option of Object.values(activities)) {
    const form = new FormData();
    option.factors.forEach((id) => form.set(id, "3"));
    form.set("unrelated", "4");
    assert.deepEqual(Object.keys(scoringPayload(option.factors, form).scores), option.factors);
    form.set(option.factors[0], "2.5");
    assert.throws(() => scoringPayload(option.factors, form));
    form.delete(option.factors[0]);
    assert.throws(() => scoringPayload(option.factors, form));
  }
});

test("decision support follows each activity's four factor mapping and supplied rubric definitions", () => {
  for (const [activityType, option] of Object.entries(activities)) {
    const synthetic = {
      activityType,
      independent: { scores: Object.fromEntries(option.factors.map((id) => [id, 2])) },
      ai: { factor_scores: option.factors.map((factor_id) => ({ factor_id, rubric_level: 2 })) },
    };
    const result = decisionSupport(synthetic);
    assert.equal(result.source, "ai");
    assert.deepEqual(result.factors.map(({ id }) => id), option.factors);
    for (const item of result.factors) {
      assert.equal(item.name, factors[item.id][0]);
      assert.equal(item.definition, factors[item.id][2]);
      assert.match(item.guidance, /because the AI-estimated level is 2/);
    }
  }
});

test("AI is hidden before independent scoring and final insights use only reviewed scores", () => {
  assert.equal(decisionSupport({ ...record, independent: null }).source, null);
  assert.equal(aiVisible({ ...record, reviewStatus: "awaiting_independent_scores" }), false);
  assert.equal(aiVisible({ ...record, reviewStatus: "pending_review" }), true);
  const reviewed = {
    ...record,
    review: { scores: Object.fromEntries(ids.map((id, index) => [id, index === 0 ? 1 : 4])) },
  };
  const result = decisionSupport(reviewed);
  assert.equal(result.source, "review");
  assert.equal(result.factors[0].score, 1);
  assert.match(result.factors[0].guidance, /final teacher-reviewed level is 1/);
  assert.equal(result.priorities.length, 1);
  assert.equal(result.strengths.length, 3);
});

test("decision support handles ties, every score-level action, and no-priority cases", () => {
  const create = (score) => ({
    activityType: activity,
    independent: { scores: Object.fromEntries(ids.map((id) => [id, 2])) },
    review: { scores: Object.fromEntries(ids.map((id) => [id, score])) },
  });
  const expectedActions = ["Prioritize additional support", "Targeted practice", "Reinforce existing skills", "Maintain or extend skills"];
  for (let score = 1; score <= 4; score++) {
    const result = decisionSupport(create(score));
    assert.equal(result.factors.length, 4);
    assert.ok(result.factors.every((item) => item.score === score && item.action === expectedActions[score - 1]));
  }
  const tied = decisionSupport(create(2));
  assert.equal(tied.development.length, 4);
  assert.equal(tied.priorities.length, 0);
  const noPriority = decisionSupport(create(3));
  assert.equal(noPriority.complete, true);
  assert.deepEqual(noPriority.development, []);
  assert.equal(noPriority.strengths.length, 4);
});

test("independent-to-AI differences remain in rubric points and missing levels are not inferred", () => {
  const values = comparison(record);
  assert.equal(values[0].difference, .75);
  assert.equal(values[0].final, undefined);
  const incomplete = {
    activityType: activity,
    independent: { scores: { originality: 4 } },
    ai: { factor_scores: [{ factor_id: "originality", rubric_level: 4 }] },
    review: { scores: { originality: 4 } },
  };
  const result = decisionSupport(incomplete);
  assert.equal(result.complete, false);
  assert.equal(result.factors[0].score, 4);
  assert.equal(result.factors[1].score, null);
  const opposite = comparison({
    ...record,
    independent: { scores: Object.fromEntries(ids.map((id) => [id, 4])) },
    ai: { factor_scores: ids.map((factor_id) => ({ factor_id, continuous_score: 1, rubric_level: 1 })) },
  });
  assert.ok(opposite.every(({ difference }) => difference < 0));
});

test("historical records with unavailable artwork or AI data do not fabricate scores or insights", () => {
  const legacy = {
    activityType: "creative_coloring", artworkAvailable: false,
    sourceArtworkAvailable: false, worksheetAvailable: false,
    reviewStatus: "reviewed", independent: null, ai: null, review: null,
  };
  assert.equal(aiVisible(legacy), false);
  assert.equal(decisionSupport(legacy).source, null);
  assert.deepEqual(comparison(legacy), []);
});
