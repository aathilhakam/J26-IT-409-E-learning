import React, { useRef, useState } from "react";
import { Button } from "../../components";
import { WorkspaceAction, WorkspaceBack, WorkspaceIcon } from "./ActivityWorkspace";
import { activities, aiVisible, comparison, decisionSupport, factors, levels } from "./visualAssessment";
import { assessmentDate } from "./assessmentPresentation";
import "./teacherAssessment.css";

const feedbackId = "c3-teacher-feedback";

function AssessmentMedia({ artwork, worksheet, original }) {
  const dialog = useRef(null);
  const [viewing, setViewing] = useState(null);

  function open(item) {
    setViewing(item);
    dialog.current.showModal();
  }

  function picture(item) {
    if (item.url) return <img src={item.url} alt={item.label} />;
    if (item.error) return <p role="alert">{item.error}</p>;
    return item.available ? <p role="status">Loading {item.label.toLowerCase()}…</p> : <p>No artwork is stored for this assessment.</p>;
  }

  return <aside className="c3-assessment-media" aria-label="Assessment images">
    <figure className="c3-assessment-artwork">
      <div className="c3-assessment-picture">{picture(artwork)}</div>
      <figcaption>
        <span>{artwork.label}</span>
        {artwork.url && <Button variant="quiet" className="c3-view-picture" onClick={() => open(artwork)}>View picture</Button>}
      </figcaption>
    </figure>
    {[worksheet, original].filter((item) => item.available).map((item) => (
      <details className="c3-assessment-context" key={item.label}>
        <summary>{item.label}</summary>
        <div className="c3-assessment-picture">{picture(item)}</div>
        {item.url && <Button variant="quiet" className="c3-view-picture" onClick={() => open(item)}>Enlarge image</Button>}
      </details>
    ))}
    <dialog ref={dialog} className="c3-artwork-viewer" aria-label={viewing?.label || "Assessment image"}
      onClose={() => setViewing(null)}>
      <div className="c3-container">
        <WorkspaceAction className="c3-viewer-back" onClick={() => dialog.current.close()}>Back to review</WorkspaceAction>
        <div className="c3-assessment-picture">{viewing && picture(viewing)}</div>
      </div>
    </dialog>
  </aside>;
}

function RubricChoices({ id }) {
  return <div className="c3-rubric-choices" role="radiogroup" aria-label={factors[id][0]}>
    {levels.map((level, index) => <label key={level} title={factors[id][index + 1]}>
      <input type="radio" name={id} value={index + 1} required aria-label={`${index + 1} — ${level}`} />
      <span aria-hidden="true">{index + 1}</span>
    </label>)}
  </div>;
}

function FinalScore({ id, score }) {
  return <label className="c3-final-score">
    <select name={id} required defaultValue={score ?? ""} aria-label={`Final ${factors[id][0]} score`}>
      <option value="" disabled>Choose</option>
      {levels.map((level, index) => <option key={level} value={index + 1}>{index + 1}</option>)}
    </select>
    <WorkspaceIcon name="chevron" />
  </label>;
}

function ScoreRows({ rows, independent, editable, showAi }) {
  if (independent) return <>
    <p className="c3-score-heading c3-scoring-message">Save your scores to see the AI estimates.</p>
    <div className="c3-rubric-rows">
      {rows.map(({ id }) => <div className="c3-rubric-row" key={id}>
        <span>{factors[id][0]}</span><RubricChoices id={id} />
      </div>)}
    </div>
    <ul className="c3-rubric-key" aria-label="Rubric levels">
      {levels.map((level, index) => <li key={level}>{index + 1} {level}</li>)}
    </ul>
  </>;

  return <>
    <table className="c3-score-table">
      <thead><tr><th scope="col">Factor</th><th scope="col">Yours</th><th scope="col">AI estimate</th><th scope="col">Final</th></tr></thead>
      <tbody>{rows.map(({ id, ai, teacher, final }) => (
        <tr key={id}>
          <th scope="row">{factors[id][0]}</th>
          <td>{teacher ?? "—"}</td>
          <td className="c3-ai-value">
            {Number.isFinite(ai?.continuous_score) && Number.isInteger(ai?.rubric_level) ? <>
              <span title={`${ai.continuous_score} continuous rubric points`}>{ai.continuous_score.toFixed(1)}</span>
              <span aria-hidden="true"> → </span>
              <span title={ai.rubric_level_name || levels[ai.rubric_level - 1]}><span className="sr-only">Rubric level </span>{ai.rubric_level}</span>
            </> : <span aria-label="Unavailable">—</span>}
          </td>
          <td>{editable ? <FinalScore id={id} score={teacher} /> : <span className="c3-saved-score">{final ?? "—"}</span>}</td>
        </tr>
      ))}</tbody>
    </table>
    {showAi && <p className="c3-rubric-key">AI estimates are rounded to the nearest rubric level.</p>}
  </>;
}

function TeacherAssessmentDetails({ record, activity, rows, showAi, independent }) {
  const warnings = showAi && Array.isArray(record.ai.warnings) ? record.ai.warnings.filter((item) => typeof item === "string" && item.trim()) : [];
  return <div className="c3-assessment-details">
    <details className="visual-rubric-details">
      <summary>Rubric descriptions</summary>
      {activity.note && <p>{activity.note}</p>}
      {rows.map(({ id }) => <section key={id}>
        <h3>{factors[id][0]}</h3>
        <ol>{levels.map((level, index) => <li key={level}><strong>{level}.</strong> {factors[id][index + 1]}</li>)}</ol>
      </section>)}
    </details>
    {!independent && <>
      {record.independent?.comments && <p><strong>Independent teacher feedback.</strong> {record.independent.comments}</p>}
      {warnings.length > 0 && <section className="visual-warning-panel" aria-label="Assessment warnings">
        <h3>Assessment warnings</h3><ul>{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
      </section>}
      <details className="visual-technical-details">
        <summary>Assessment details and teacher insights</summary>
        {showAi && <div className="visual-stack">
          <p>Factor scores use the four-level rubric. Each difference below is the continuous AI estimate minus the independent teacher score.</p>
          <ul>{rows.filter(({ difference }) => difference != null).map(({ id, difference }) => (
            <li key={id}>{factors[id][0]}: {difference > 0 ? "+" : ""}{difference.toFixed(2)} rubric points</li>
          ))}</ul>
        </div>}
        <DecisionSupportPanel record={record} insights={decisionSupport(record)} />
        <dl>
          <dt>Assessment ID</dt><dd>{record.assessmentId}</dd>
          <dt>Activity ID</dt><dd>{record.activityId || "Not recorded"}</dd>
          <dt>Session ID</dt><dd>{record.sessionId || "Not recorded"}</dd>
          {showAi && <>
            <dt>Model</dt><dd>{record.ai.model_id || "Not available"}</dd>
            <dt>Model version</dt><dd>{record.ai.model_version || "Not available"}</dd>
            <dt>Rubric version</dt><dd>{record.ai.rubric_version || "Not available"}</dd>
            <dt>Assessment source</dt><dd>{record.ai.assessment_source || "Not available"}</dd>
            <dt>AI review status</dt><dd>{record.ai.teacher_review_status || "Not available"}</dd>
            <dt>Assessed at</dt><dd>{record.ai.assessed_at ? new Date(record.ai.assessed_at).toLocaleString() : "Not available"}</dd>
            <dt>Processing duration</dt><dd>{Number.isFinite(record.ai.processing_duration_ms) ? `${record.ai.processing_duration_ms.toFixed(1)} ms` : "Not available"}</dd>
          </>}
        </dl>
      </details>
    </>}
  </div>;
}

export function TeacherAssessment({
  record, studentName, busy, error, artwork, worksheet, original, onSave, onHistory, onNewArtwork, onRefresh,
}) {
  const activity = activities[record.activityType];
  const independent = record.reviewStatus === "awaiting_independent_scores";
  const complete = Boolean(record.review);
  const showAi = aiVisible(record);
  const editable = !complete && showAi && record.reviewStatus === "pending_review";
  const rows = showAi ? comparison(record) : activity.factors.map((id) => ({
    id, teacher: record.independent?.scores[id], final: record.review?.scores[id],
  }));
  const date = new Date(record.createdAt);
  const heading = complete ? "Assessment complete" : independent ? "Your assessment" : "Compare and review";

  return <section className="c3-container c3-assessment" aria-labelledby="c3-assessment-title">
    <WorkspaceBack disabled={Boolean(busy)} onClick={onHistory}>Assessment history</WorkspaceBack>
    <h1 id="c3-assessment-title" data-c3-stage-title tabIndex={-1}>{heading}</h1>
    <p className="c3-assessment-meta">
      <span>{studentName}</span><span>{activity.name}</span>
      {Number.isFinite(date.getTime()) && <time dateTime={date.toISOString()}>{assessmentDate.format(date)}</time>}
    </p>
    <div className="c3-assessment-grid">
      <AssessmentMedia {...{ artwork, worksheet, original }} />
      <div className="c3-assessment-scores">
        <form key={heading} onSubmit={(event) => {
          if (!independent && !editable) return event.preventDefault();
          onSave(event, editable);
        }}>
          <fieldset className="visual-fieldset" disabled={Boolean(busy)} aria-label={heading}>
            {complete && <p className="c3-assessment-saved" role="status"><WorkspaceIcon name="done" />Final teacher review saved.</p>}
            <ScoreRows {...{ rows, independent, editable, showAi }} />
            {(independent || editable) && <div className="c3-assessment-feedback">
              <label htmlFor={feedbackId}>Teacher feedback</label>
              <textarea id={feedbackId} name="comments" maxLength={2000} rows={2}
                placeholder="Add feedback (optional)" defaultValue={editable ? record.independent?.comments || "" : ""} />
            </div>}
            {complete && <p className="c3-review-feedback"><strong>Final teacher feedback.</strong> {record.review.comments || "No feedback added."}</p>}
            {!complete && !independent && !showAi && <div className="c3-inference-status" role="status">
              <p>AI estimates aren’t available for this assessment.</p>
              <Button variant="secondary" onClick={onRefresh}>Check again</Button>
            </div>}
            {error && <p className="c3-assessment-error" role="alert">{error}</p>}
            {busy && <p className="c3-assessment-operation" role="status">{busy}</p>}
            {(independent || editable) && <div className="c3-assessment-actions">
              <WorkspaceAction type="submit">{independent ? "Save and compare" : "Save final review"}</WorkspaceAction>
            </div>}
          </fieldset>
        </form>
        {complete && <div className="c3-assessment-actions">
          <WorkspaceAction onClick={onHistory}>Back to history</WorkspaceAction>
        </div>}
      </div>
    </div>
    <TeacherAssessmentDetails {...{ record, activity, rows, showAi, independent }} />
    <WorkspaceBack disabled={Boolean(busy)} onClick={onNewArtwork}>Return to new artwork</WorkspaceBack>
  </section>;
}

function DecisionSupportPanel({ record, insights }) {
  if (!insights.source) return <section className="visual-recommendation-placeholder">
    <h4>Rubric-based teacher insights</h4>
    <p>Insights are unavailable until permitted assessment scores are recorded.</p>
  </section>;
  const provisional = insights.source === "ai";
  const label = provisional ? "Provisional — based on AI estimates" : "Based on final teacher-reviewed scores";
  return <section className="visual-decision-support" aria-label="Teacher decision support">
    <div className="visual-heading"><div><h3>Teacher decision support</h3><p className={provisional ? "visual-provisional-label" : "visual-final-label"}>{label}</p></div></div>
    <p>Use these factor-level prompts to support teacher judgment; they are not a definitive judgment about the child.</p>
    {provisional && <p>These provisional insights summarize rubric levels only. The model does not explain which visual features caused an estimate.</p>}
    <div className="visual-decision-groups">
      <section><h4>Demonstrated strengths</h4>
        {insights.strengths.length ? <ul>{insights.strengths.map((item) => <li key={item.id}><strong>{item.name} — {item.score} ({item.level})</strong></li>)}</ul> : <p>No factors are currently at Evident or Strong evidence.</p>}
      </section>
      <section><h4>Potential development areas</h4>
        {insights.development.length ? <ul>{insights.development.map((item) => <li key={item.id}><strong>{item.name} — {item.score} ({item.level})</strong></li>)}</ul>
          : insights.complete ? <p>No potential development area is identified at levels 1–2.</p> : <p>Some factor scores are unavailable; this summary is incomplete.</p>}
      </section>
      <section><h4>Priority factors requiring teacher attention</h4>
        {insights.priorities.length ? <ul>{insights.priorities.map((item) => <li key={item.id}><strong>{item.name} — Emerging (1)</strong></li>)}</ul>
          : insights.complete ? <p>No Level 1 priority is identified from these scores.</p> : <p>Priority status cannot be determined for every factor.</p>}
      </section>
    </div>
    {!insights.complete && <p className="visual-warning-panel" role="status">One or more scores are missing or unavailable. Do not treat the factor summary as complete.</p>}
    <section className="visual-actions-list">
      <h4>Suggested teacher actions</h4>
      {insights.factors.length ? <ul>{insights.factors.map((item) => <li key={item.id}>
        <strong>{item.name}: {item.action}.</strong> {item.guidance}
      </li>)}</ul> : <p>No action can be suggested until factor scores are available.</p>}
    </section>
    {record.review && <p>See Creativity Journey for personalized practice based on final reviews.</p>}
  </section>;
}

