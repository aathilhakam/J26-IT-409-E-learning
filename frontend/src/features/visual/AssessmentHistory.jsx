import React, { useEffect, useRef, useState } from "react";
import { Badge, Button } from "../../components";
import { WorkspaceAction } from "./ActivityWorkspace";
import { assessmentDate, useAssessmentArtwork } from "./assessmentPresentation";
import { activities } from "./visualAssessment";
import "./assessmentHistory.css";

const reviewStates = {
  awaiting_independent_scores: { label: "Awaiting scores", action: "Score artwork", tone: "pending" },
  pending_review: { label: "Review pending", action: "Finish review", tone: "pending" },
  reviewed: { label: "Reviewed", action: "View journey", tone: "reviewed" },
};

function ArtworkThumbnail({ assessment, studentId }) {
  const thumbnail = useRef(null);
  const [requested, setRequested] = useState(false);
  const available = Boolean(assessment.artworkAvailable);
  const image = useAssessmentArtwork(studentId, available && requested ? assessment.assessmentId : null);

  useEffect(() => {
    if (!available || requested) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setRequested(true);
        observer.disconnect();
      }
    }, { rootMargin: "120px" });
    observer.observe(thumbnail.current);
    return () => observer.disconnect();
  }, [available, requested]);

  return <span className="c3-history-thumbnail" ref={thumbnail}>
    {image?.url ? <img src={image.url} alt="" /> :
      <span>{!available ? "No artwork" : image?.error ? "Preview unavailable" : "Loading preview…"}</span>}
  </span>;
}

function HistoryRow({ assessment, studentId, busy, onOpen, onJourney }) {
  const state = reviewStates[assessment.reviewStatus];
  const reviewed = assessment.reviewStatus === "reviewed";
  const name = activities[assessment.activityType]?.name ?? "Visual assessment";
  const date = new Date(assessment.createdAt);
  const dated = assessment.createdAt && Number.isFinite(date.getTime());
  const dateLabel = dated ? assessmentDate.format(date) : "Date unavailable";
  const subject = <>
    <ArtworkThumbnail {...{ assessment, studentId }} />
    <span>{name}</span>
  </>;

  return <tr role="row">
    <th scope="row" role="rowheader">
      {reviewed ? <Button variant="quiet" className="c3-history-subject c3-history-details" disabled={Boolean(busy)}
        aria-label={`View assessment details for ${name}${dated ? ` on ${dateLabel}` : ""}`} onClick={() => onOpen(assessment)}>
        {subject}
      </Button> : <div className="c3-history-subject">{subject}</div>}
    </th>
    <td role="cell" className="c3-history-date">{dated ? <time dateTime={date.toISOString()} title={date.toLocaleString()}>{dateLabel}</time> : dateLabel}</td>
    <td role="cell"><Badge className="c3-history-status" tone={state?.tone}>{state?.label ?? "Status unavailable"}</Badge></td>
    <td role="cell" className="c3-history-row-action">
      <WorkspaceAction secondary={reviewed} className={reviewed ? "" : "c3-history-pending"}
        icon={reviewed ? "history-arrow" : "review-arrow"} disabled={Boolean(busy)}
        onClick={reviewed ? onJourney : () => onOpen(assessment)}>
        {state?.action ?? "View assessment"}
      </WorkspaceAction>
    </td>
  </tr>;
}

export function AssessmentHistory({ student, history, loading, error, actionError, busy, onRetry, onOpen, onJourney }) {
  return <section className="c3-container c3-history" aria-labelledby="c3-history-title">
    <header>
      <h1 id="c3-history-title">Assessment <span>history</span></h1>
      <p className="c3-history-learner">{student.name}{student.grade && <> <span aria-hidden="true">/</span> {student.grade}</>}</p>
    </header>
    {actionError && <p className="c3-history-operation" role="alert">{actionError}</p>}
    {busy && <p className="c3-history-operation" role="status">{busy}</p>}
    {loading ? <p className="c3-history-message" role="status">Loading assessments…</p> :
      error ? <div className="c3-history-message">
        <p role="alert">{error}</p>
        <WorkspaceAction onClick={onRetry}>Retry history</WorkspaceAction>
      </div> :
      !history.length ? <p className="c3-history-message">No visual assessments for this learner.</p> :
      <div className="c3-history-scroll">
        <table role="table" className="c3-history-table" aria-labelledby="c3-history-title">
          <thead role="rowgroup"><tr role="row">
            <th scope="col" role="columnheader">Artwork</th>
            <th scope="col" role="columnheader">Date</th>
            <th scope="col" role="columnheader">Review status</th>
            <th scope="col" role="columnheader"><span className="sr-only">Actions</span></th>
          </tr></thead>
          <tbody role="rowgroup">
            {history.map((assessment) => <HistoryRow key={assessment.assessmentId} studentId={student.id}
              {...{ assessment, busy, onOpen, onJourney }} />)}
          </tbody>
        </table>
      </div>}
  </section>;
}
