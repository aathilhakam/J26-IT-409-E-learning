import React, { useLayoutEffect, useRef, useState } from "react";
import { Button, Card } from "../../components";
import { WorkspaceAction, WorkspaceIcon } from "./ActivityWorkspace";
import { activities, factors, levels, statuses, visualProfile } from "./visualAssessment";
import "./creativityJourney.css";

const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const fullDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
const listFormat = new Intl.ListFormat("en-GB", { type: "conjunction" });
const summaryLabels = { colour_exploration: "Colour use" };

function factorList(rows) {
  const names = rows.map(({ id }) => summaryLabels[id] ?? factors[id][0]);
  return listFormat.format(names.map((name, index) => index ? name.toLowerCase() : name));
}

function ReviewedScores({ studentName, profile, active, busy, onOpen, onVersion }) {
  const viewport = useRef(null);
  const { timeline, current, versions, version, rows } = profile;

  useLayoutEffect(() => {
    if (active && viewport.current) viewport.current.scrollLeft = viewport.current.scrollWidth;
  }, [active, current, version, timeline.length]);

  return <Card as="section" className="c3-reviewed-scores" aria-labelledby="c3-reviewed-title">
    <div className="c3-reviewed-heading">
      <div>
        <h2 id="c3-reviewed-title">Reviewed scores</h2>
        <p>{studentName} <span aria-hidden="true">·</span> {timeline.length} {timeline.length === 1 ? "review" : "reviews"}
          {version && <> <span aria-hidden="true">·</span> <span title={`Rubric version: ${version}`}>Same rubric</span></>}
        </p>
      </div>
      {versions.length > 1 && <label className="c3-journey-rubric">
        Rubric version
        <select value={version} onChange={(event) => onVersion(event.target.value)}>
          {versions.map((item) => <option key={item}>{item}</option>)}
        </select>
      </label>}
    </div>
    {!profile.assessments.length ? <p className="c3-journey-evidence">No assessments yet for this activity. Start one in Activities.</p> :
      !current ? <p className="c3-journey-evidence">Complete a final teacher review with a recorded rubric version to see factor scores.</p> :
      <>
        <div className="c3-journey-score-scroll" ref={viewport} tabIndex={timeline.length > 3 ? 0 : undefined}
          role="region" aria-label="Chronological reviewed scores">
          <table className="c3-journey-score-table" style={{ "--c3-review-count": timeline.length }}>
            <colgroup><col className="c3-journey-factor-col" /><col span={timeline.length} /></colgroup>
            <thead><tr>
              <th scope="col"><span className="sr-only">Factor</span></th>
              {timeline.map((review) => {
                const date = new Date(review.createdAt);
                return <th scope="col" key={review.assessmentId}>
                  <Button variant="quiet" className="c3-journey-review-date" disabled={Boolean(busy)}
                    onClick={() => onOpen(review)} aria-label={`View assessment from ${fullDate.format(date)}`}>
                    <time dateTime={date.toISOString()}>{shortDate.format(date)}</time>
                  </Button>
                </th>;
              })}
            </tr></thead>
            <tbody>{rows.map(({ id }) => (
              <tr key={id}>
                <th scope="row">{factors[id][0]}</th>
                {timeline.map((review) => {
                  const score = review.review.scores[id];
                  return <td key={review.assessmentId}><span className="c3-journey-level" data-level={score}>
                    {score}<span className="sr-only"> of 4, {levels[score - 1]}</span>
                  </span></td>;
                })}
              </tr>
            ))}</tbody>
          </table>
        </div>
        {timeline.length > 3 && <p className="c3-journey-evidence">Scroll to see earlier reviews.</p>}
        {profile.ambiguousOrder && <p className="c3-journey-evidence">Some reviews share an assessment time, so no change is shown.</p>}
        {!profile.previous && <p className="c3-journey-evidence">One final review is available. A second on this rubric is needed to compare scores.</p>}
      </>}
  </Card>;
}

function LatestReview({ profile, suggestions, onNext, onHistory }) {
  const { current, latestTied, strengths, development } = profile;
  const evidenceAvailable = Boolean(current) && !latestTied;
  const orderedStrengths = [...strengths].sort((a, b) => b.score - a.score);
  const feedback = evidenceAvailable && current.review.comments?.trim();

  return <Card as="aside" className="c3-journey-latest" aria-labelledby="c3-latest-review-title">
    <h2 id="c3-latest-review-title">Latest review</h2>
    {evidenceAvailable ? <>
      <section className="c3-journey-strengths">
        <h3>Strengths</h3>
        <p>{factorList(orderedStrengths) || "No factors at levels 3–4."}</p>
      </section>
      <section className="c3-journey-focus">
        <h3>Practice focus</h3>
        <p>{factorList(development) || "No factors at levels 1–2."}</p>
      </section>
      {feedback ? <blockquote>“{feedback}”</blockquote> : <p className="c3-journey-feedback-empty">No final feedback recorded.</p>}
    </> : <p className="c3-journey-evidence">
      {latestTied ? "The latest reviews share an assessment time. No single review is shown here." : "No compatible final review is available yet."}
    </p>}
    <WorkspaceAction onClick={suggestions && evidenceAvailable ? onNext : onHistory}>
      {suggestions && evidenceAvailable ? "See suggested activity" : "View history"}
    </WorkspaceAction>
  </Card>;
}

function ReviewDetails({ profile }) {
  const { current, previous, ambiguousOrder, latestTied, rows, recurring, canAssessRecurrence, recentCount, development } = profile;
  if (!current || latestTied || (!previous && !current.independent?.comments)) return null;

  return <details className="c3-journey-review-details">
    <summary>{previous ? "Score changes and recurring priorities" : "Independent notes"}</summary>
    {previous && !ambiguousOrder && <>
      <p>{fullDate.format(new Date(previous.createdAt))} to {fullDate.format(new Date(current.createdAt))}</p>
      <ul className="c3-journey-changes">{rows.map(({ id, prior, score, change }) => (
        <li key={id}><strong>{factors[id][0]}</strong><span>{prior} → {score} ({change === 0 ? "unchanged" : change > 0 ? `+${change}` : change})</span></li>
      ))}</ul>
      <p>These differences describe the reviewed artworks. They cannot establish that creativity developed.</p>
    </>}
    {previous && (canAssessRecurrence ?
      <p><strong>Recurring priorities. </strong>{recurring.length ?
        recurring.map(({ id, lowCount }) => `${factors[id][0]} (${lowCount} of ${recentCount})`).join(", ") : "None identified."}
        {development.length > 0 && <> These factors score at levels 1–2 in the latest review and at least once more in the last {recentCount} reviews.</>}
      </p> : <p>Equal assessment times prevent identifying recurring priorities.</p>)}
    {current.independent?.comments && <p><strong>Independent notes. </strong>{current.independent.comments}</p>}
  </details>;
}

function PendingReviews({ pending, busy, onOpen, onHistory }) {
  if (!pending.length) return null;
  return <section className="c3-journey-pending" aria-labelledby="c3-journey-pending-title">
    <h2 id="c3-journey-pending-title">Pending for this activity ({pending.length})</h2>
    <ul className="visual-history">{pending.slice(0, 3).map((item) => {
      const date = new Date(item.createdAt);
      return <li key={item.assessmentId}>
        <div><strong>{Number.isFinite(date.getTime()) ? fullDate.format(date) : "Date unavailable"}</strong>
          <p>{statuses[item.reviewStatus]}{item.ai?.rubric_version && ` · Rubric ${item.ai.rubric_version}`}</p>
        </div>
        <Button variant="secondary" disabled={Boolean(busy)} onClick={() => onOpen(item)}>Resume assessment</Button>
      </li>;
    })}</ul>
    {pending.length > 3 && <Button variant="quiet" onClick={onHistory}>View earlier assessments in History</Button>}
  </section>;
}

export function CreativityJourney({ history, studentName, active, loading, error, busy, onOpen, onRefresh, onHistory, renderPractice }) {
  const [activity, setActivity] = useState("");
  const [version, setVersion] = useState("");
  const [section, setSection] = useState("progress");
  const selected = activity || history.find((item) => activities[item.activityType])?.activityType || "creative_coloring";
  const profile = visualProfile(history, selected, version);
  const suggestions = selected === "picture_completion";
  const next = suggestions && section === "next";
  const practice = active && profile.current && !loading && !error ? renderPractice(profile, selected, () => {
    showSection("progress", suggestions);
    document.getElementById("c3-journey-title")?.closest(".c3-layout")?.scrollIntoView({ block: "start" });
  }) : null;

  function showSection(value, focus = false) {
    setSection(value);
    if (focus) document.getElementById(`c3-journey-${value}-tab`)?.focus();
  }

  const sections = [["progress", "Progress"], ["next", "Next activities"]];
  return <section className="c3-container c3-journey" aria-labelledby="c3-journey-title">
    <header className="c3-journey-heading">
      <h1 id="c3-journey-title">Creativity <span>Journey</span></h1>
      <div className="c3-journey-activity">
        <select aria-label="Activity" value={selected} onChange={(event) => {
          setActivity(event.target.value); setVersion(""); showSection("progress");
        }}>
          {Object.entries(activities).map(([id, item]) => <option key={id} value={id}>{item.name}</option>)}
        </select>
        <span aria-hidden="true"><WorkspaceIcon name="worksheet-chevron" /></span>
      </div>
    </header>
    {suggestions ? <div className="c3-journey-tabs" role="tablist" aria-label="Journey sections">
      {sections.map(([id, label]) => <Button key={id} variant="quiet" role="tab" id={`c3-journey-${id}-tab`}
        aria-selected={section === id} aria-controls={`c3-journey-${id}`} tabIndex={section === id ? 0 : -1}
        onClick={() => showSection(id)} onKeyDown={(event) => {
          const target = event.key === "Home" ? "progress" : event.key === "End" ? "next"
            : ["ArrowLeft", "ArrowRight"].includes(event.key) ? (id === "progress" ? "next" : "progress") : null;
          if (target) { event.preventDefault(); showSection(target, true); }
        }}>{label}</Button>)}
    </div> : <div className="c3-journey-tabs"><span className="c3-journey-current-section">Progress</span></div>}
    {loading ? <p className="c3-journey-message" role="status">Loading profile…</p> : error ?
      <div className="c3-journey-message"><p role="alert">{error}</p><WorkspaceAction onClick={onRefresh}>Retry history</WorkspaceAction></div> : <>
        <div id="c3-journey-progress" role={suggestions ? "tabpanel" : undefined}
          aria-labelledby={suggestions ? "c3-journey-progress-tab" : undefined} hidden={next}>
          <div className="c3-journey-grid">
            <ReviewedScores {...{ studentName, profile, busy, onOpen }} active={active && !next} onVersion={setVersion} />
            <LatestReview {...{ profile, suggestions, onHistory }} onNext={() => showSection("next", true)} />
          </div>
          <p className="c3-journey-observation">Scores describe these artworks. Different tasks can affect the results.</p>
          <div className="c3-journey-support">
            <ReviewDetails profile={profile} />
            {activities[selected].note && <p>{activities[selected].note}</p>}
            {profile.excluded.length > 0 && <p>{profile.excluded.length} {profile.excluded.length === 1 ? "review has" : "reviews have"} missing or incompatible data. See History for details.</p>}
            <PendingReviews pending={profile.pending} {...{ busy, onOpen, onHistory }} />
            {!suggestions && practice}
          </div>
        </div>
        {suggestions && <div id="c3-journey-next" className="c3-journey-next" role="tabpanel"
          aria-labelledby="c3-journey-next-tab" hidden={!next}>
          {practice ?? <p className="c3-journey-message">Complete a final teacher review to see practice options.</p>}
        </div>}
      </>}
  </section>;
}
