import test from "node:test";
import assert from "node:assert/strict";
import { activities, comparison, progressSeries, scoringPayload } from "./visualAssessment.js";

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
