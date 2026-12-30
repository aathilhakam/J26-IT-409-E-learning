import React, { useEffect, useId, useRef, useState } from "react";
import { Badge, Button, Card, Field } from "../../components";
import { api } from "../../services/api";
import { WorkspaceAction, WorkspaceBack, WorkspaceIcon } from "./ActivityWorkspace";
import { assessmentDate, useAssessmentArtwork } from "./assessmentPresentation";
import { activities, factors, levels } from "./visualAssessment";
import pattern from "./home-assets/colouring-pattern.svg";
import "./creativityPathway.css";

const states = {
  pending: { label: "For teacher review", action: "Approve activity", transition: "approved", editable: true },
  approved: { label: "Approved", action: "Start activity", transition: "in_progress", editable: true },
  modified: { label: "Modified", action: "Start activity", transition: "in_progress", editable: true },
  rejected: { label: "Rejected" },
  declined: { label: "Rejected" },
  in_progress: { label: "In progress", action: "Mark completed", transition: "completed" },
  completed: { label: "Completed" },
  feedback: { label: "Teacher feedback" },
  link: { label: "Outcome linked" },
};
const eventDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
const factorName = (id) => factors[id]?.[0] ?? id;
const statusLabel = (status) => states[status]?.label ?? "Status unavailable";

function formatDate(value, formatter = assessmentDate) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? formatter.format(date) : "Date unavailable";
}

function practiceFeedback(form) {
  return { comments: String(form.get("comments") ?? "").trim(), rating: form.get("rating") ? Number(form.get("rating")) : null };
}

function PracticeStatus({ status }) {
  return <Badge className="c3-pathway-status" tone={status}>{statusLabel(status)}</Badge>;
}

function Relevance({ initial = null }) {
  const [rating, setRating] = useState(initial ?? 0);
  const name = useId();
  return <div className="c3-pathway-rating">
    <span>Relevance</span>
    <div role="radiogroup" aria-label="Relevance">
      {[1, 2, 3, 4, 5].map((value) => <label key={value} title={`${value} of 5`}>
        <input type="radio" name={name} value={value} checked={rating === value} aria-label={`${value} out of 5`}
          onChange={() => setRating(value)} onClick={() => { if (!initial && rating === value) setRating(0); }} />
        <WorkspaceIcon name={rating >= value ? "pathway-star" : "pathway-star-empty"} />
      </label>)}
      <input type="hidden" name="rating" value={rating || ""} />
    </div>
  </div>;
}

function TeacherNotes({ initial }) {
  return <>
    <Field label="Teacher notes"><textarea name="comments" rows={2} maxLength={2000} defaultValue={initial.comments} /></Field>
    <Relevance initial={initial.rating} />
  </>;
}

function EvidenceLinks({ plan, reviewed, disabled, onOpen }) {
  return <details className="c3-pathway-evidence">
    <summary>View supporting reviews <WorkspaceIcon name="pathway-support" /></summary>
    <ul>
      {plan.assessmentIds.map((id) => {
        const record = reviewed.find((item) => item.assessmentId === id);
        return <li key={id}>{record ? <Button variant="quiet" disabled={disabled} onClick={() => onOpen(record)}>
          {formatDate(record.createdAt, eventDate)}
        </Button> : "Supporting review unavailable"}</li>;
      })}
    </ul>
  </details>;
}

function RecommendationHistory({ item, createdAt }) {
  return <details className="c3-pathway-history">
    <summary>Original recommendation and review history</summary>
    <div>
      <p>Plan created {formatDate(createdAt, eventDate)}</p>
      <p><strong>{item.title}</strong> · {item.difficulty} · {item.minutes} min</p>
      <p>{item.instructions}</p>
      <p>{item.materials}</p>
      <p>{item.rationale}</p>
      {item.events?.map((event, index) => <section className="c3-pathway-event" key={index}>
        <strong>{statusLabel(event.action)} · {formatDate(event.at, eventDate)}</strong>
        {event.revision && <p>{event.revision.title} · {event.revision.difficulty} · {event.revision.minutes} min · {event.revision.instructions} · {event.revision.materials}</p>}
        {event.rating && <p>Relevance {event.rating}/5</p>}
        {event.comments && <p>{event.comments}</p>}
      </section>)}
    </div>
  </details>;
}

function QuietAction({ children, ...props }) {
  return <Button variant="quiet" className="c3-pathway-quiet" {...props}>{children}</Button>;
}

function RecommendationTitle({ title }) {
  const words = title.trim().split(/\s+/);
  if (words.length < 4) return <h2>{title}</h2>;
  return <h2>{words.slice(0, -2).join(" ")} <span>{words.slice(-2).join(" ")}</span></h2>;
}

function RecommendationDecision({ plan, item, task, initial, reviewed, disabled, onOpen, onEdit, save }) {
  const state = states[item.status];
  const pending = item.status === "pending";

  function submit(event) {
    event.preventDefault();
    const action = event.nativeEvent.submitter?.value || "feedback";
    const feedback = practiceFeedback(new FormData(event.currentTarget));
    if (action === "feedback" && !feedback.comments && !feedback.rating) return;
    save(action === "in_progress" && feedback.comments === initial.comments.trim() && feedback.rating === initial.rating
      ? { action } : { action, ...feedback });
  }

  function beginEdit(event) {
    onEdit("modify", practiceFeedback(new FormData(event.currentTarget.form)));
  }

  return <form onSubmit={submit} className="c3-pathway-decision">
    <fieldset disabled={disabled} className="visual-fieldset c3-pathway-decision-grid">
      <Card as="section" className="c3-pathway-recommendation">
        <img src={pattern} className="c3-pathway-pattern" alt="" />
        <PracticeStatus status={item.status} />
        <RecommendationTitle title={task.title} />
        <p className="c3-pathway-instructions">{task.instructions}</p>
        <p className="c3-pathway-meta"><span>{task.materials}</span><span>{task.minutes} min</span><span>{task.difficulty}</span></p>
        <div className="c3-pathway-decision-actions">
          {state?.action && <WorkspaceAction type="submit" value={state.transition}>{state.action}</WorkspaceAction>}
          {pending && <WorkspaceAction secondary icon="keep-drawing" onClick={beginEdit}>Modify</WorkspaceAction>}
          {pending && <QuietAction onClick={(event) => onEdit("reject", practiceFeedback(new FormData(event.currentTarget.form)))}>Reject</QuietAction>}
        </div>
      </Card>
      <aside className="c3-pathway-reason">
        <h3>Why this activity?</h3>
        <p className="c3-pathway-rationale"><strong>{factorName(item.factor)}. </strong>{item.rationale}</p>
        <EvidenceLinks {...{ plan, reviewed, disabled, onOpen }} />
        <div className="c3-pathway-notes">
          <TeacherNotes initial={initial} />
          {!pending && <div className="c3-pathway-notes-actions">
            <QuietAction type="submit" value="feedback">Save feedback</QuietAction>
            {state?.editable && <WorkspaceAction secondary icon="keep-drawing" onClick={beginEdit}>Modify</WorkspaceAction>}
          </div>}
        </div>
      </aside>
    </fieldset>
  </form>;
}

function PathwayEditor({ editor, item, studentName, activity, task, disabled, onCancel, onSubmit }) {
  const editing = editor.mode === "modify";
  const [validation, setValidation] = useState("");
  const formRef = useRef(null);

  useEffect(() => {
    formRef.current?.querySelector("h2")?.focus({ preventScroll: true });
    formRef.current?.closest(".c3-layout")?.scrollIntoView({ block: "start" });
  }, []);

  function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const feedback = practiceFeedback(form);
    if (editing) {
      const revision = { title: form.get("title").trim(), instructions: form.get("instructions").trim(),
        materials: form.get("materials").trim(), difficulty: form.get("difficulty"), minutes: Number(form.get("minutes")) };
      if (!revision.title || !revision.instructions || !revision.materials) {
        setValidation("Enter a title, instructions and materials.");
        return;
      }
      onSubmit({ action: "modified", ...feedback, revision });
    } else {
      const reason = String(form.get("reason")).trim();
      const comments = [reason, feedback.comments].filter(Boolean).join("\n\n");
      if (comments.length > 2000) {
        setValidation("Reason and teacher note can contain up to 2000 characters in total.");
        return;
      }
      onSubmit({ action: "rejected", ...feedback, comments });
    }
    setValidation("");
  }

  return <section ref={formRef} className="c3-pathway-editor">
    <WorkspaceBack disabled={disabled} onClick={onCancel}>Next activities</WorkspaceBack>
    <h2 tabIndex={-1}>{editing ? "Modify activity" : "Decline suggestion"}</h2>
    <p className="c3-pathway-editor-meta"><span>{studentName}</span><span>{activities[activity].name}</span><span>{factorName(item.factor)}</span></p>
    <form onSubmit={submit}>
      <fieldset className="visual-fieldset c3-pathway-editor-fields" disabled={disabled}>
        {editing ? <>
          <Field label="Instructions"><textarea required name="instructions" rows={2} maxLength={2000} defaultValue={task.instructions} /></Field>
          <Field label="Materials"><input required name="materials" maxLength={500} defaultValue={task.materials} /></Field>
          <Field label="Duration"><span className="c3-pathway-duration">
            <input required name="minutes" type="number" min={1} max={120} defaultValue={task.minutes} aria-label="Duration in minutes" />
            <span aria-hidden="true">minutes</span>
          </span></Field>
          <Field label="Difficulty"><select name="difficulty" defaultValue={task.difficulty}><option>Guided</option><option>Independent</option></select></Field>
        </> : <>
          <Field label="Reason"><textarea name="reason" rows={2} maxLength={2000} /></Field>
          <Field label="Teacher note"><textarea name="comments" rows={2} maxLength={2000} defaultValue={editor.notes.comments} /></Field>
        </>}
        {validation && <p className="c3-pathway-validation" role="alert">{validation}</p>}
        <div className="c3-pathway-editor-actions">
          <WorkspaceAction type="submit">{editing ? "Save and approve" : "Confirm rejection"}</WorkspaceAction>
          <QuietAction onClick={onCancel}>Cancel</QuietAction>
        </div>
        <details className="c3-pathway-editor-extras">
          <summary>{editing ? "Activity title, teacher notes and relevance" : "Relevance"}</summary>
          {editing ? <>
            <Field label="Activity title"><input name="title" maxLength={120} defaultValue={task.title} /></Field>
            <TeacherNotes initial={editor.notes} />
          </> : <Relevance initial={editor.notes.rating} />}
        </details>
      </fieldset>
    </form>
  </section>;
}

function FollowUpCard({ record, studentId, factor, activity, disabled, onOpen, onLink }) {
  const artwork = useAssessmentArtwork(studentId, record.artworkAvailable ? record.assessmentId : null);
  return <Card as="article" className="c3-pathway-follow-up-card">
    <div className="c3-pathway-follow-up-artwork">
      {artwork?.url ? <img src={artwork.url} alt="Follow-up artwork" /> :
        <p>{!record.artworkAvailable || artwork?.error ? "Artwork unavailable" : "Loading artwork…"}</p>}
    </div>
    <div>
      <h3><Button variant="quiet" disabled={disabled} onClick={() => onOpen(record)}>{activities[activity].name}</Button></h3>
      <p className="c3-pathway-meta"><span>{formatDate(record.createdAt)}</span><span>Reviewed</span>
        <span>{factorName(factor)} {record.review.scores[factor]}</span></p>
    </div>
    <WorkspaceAction disabled={disabled} onClick={onLink}>Link follow-up</WorkspaceAction>
  </Card>;
}

function OutcomeScore({ side, record, score, disabled, onOpen }) {
  const label = side === "before" ? "Before" : "Follow-up";
  const details = <>
    <span>{record ? `${formatDate(record.createdAt)} · ` : ""}{label}</span>
    <strong>{score} <span>{levels[score - 1]}</span></strong>
  </>;
  return record ? <Button variant="quiet" className={`c3-pathway-outcome-score c3-outcome-${side}`}
    disabled={disabled} onClick={() => onOpen(record)}>{details}</Button> :
    <div className={`c3-pathway-outcome-score c3-outcome-${side}`}>{details}</div>;
}

function PracticeProgress({ plan, item, task, outcome, completed, reviewed, studentId, activity, initial, disabled, onOpen, onProgress, save }) {
  const baseline = reviewed.find((record) => record.assessmentId === plan.assessmentIds[0]);
  const candidates = completed ? reviewed.filter((record) => {
    const time = Date.parse(record.createdAt);
    return time > Date.parse(completed.at) && (!baseline || time > Date.parse(baseline.createdAt));
  }) : [];
  const change = outcome && outcome.after - outcome.before;
  return <section className="c3-pathway-progress">
    <PracticeStatus status={item.status} />
    <h2>{task.title}</h2>
    {outcome ? <>
      <p className="c3-pathway-editor-meta"><span>{factorName(item.factor)}</span><span>{activities[activity].name}</span></p>
      <div className="c3-pathway-outcome">
        <OutcomeScore side="before" score={outcome.before} record={reviewed.find((r) => r.assessmentId === outcome.beforeId)} {...{ onOpen, disabled }} />
        <WorkspaceIcon name="pathway-outcome-arrow" />
        <OutcomeScore side="after" score={outcome.after} record={reviewed.find((r) => r.assessmentId === outcome.afterId)} {...{ onOpen, disabled }} />
        <WorkspaceAction onClick={onProgress}>Back to progress</WorkspaceAction>
      </div>
      <p className="c3-pathway-observation">{factorName(item.factor)} {change ? `${change > 0 ? "rose" : "fell"} by ${Math.abs(change)} ${Math.abs(change) === 1 ? "level" : "levels"}` : "stayed at the same level"}.
        {" "}These two scores alone cannot show what caused the change.</p>
    </> : <>
      <p className="c3-pathway-progress-intro">After the activity, link a reviewed {activities[activity].name} assessment.</p>
      {!completed ? <div className="c3-pathway-progress-task">
        <p>{task.instructions}</p>
        <p className="c3-pathway-meta"><span>{factorName(item.factor)}</span><span>{task.materials}</span><span>{task.minutes} min</span><span>{task.difficulty}</span></p>
        <WorkspaceAction disabled={disabled} onClick={() => save({ action: "completed" })}>Mark completed</WorkspaceAction>
      </div> : candidates.length ? <div className="c3-pathway-candidates">
        {candidates.map((record) => <FollowUpCard key={record.assessmentId} {...{ record, studentId, activity, disabled, onOpen }}
          factor={item.factor} onLink={() => save({ action: "link", assessmentId: record.assessmentId })} />)}
      </div> : <p className="c3-pathway-message">Waiting for a new assessment on this activity and rubric, submitted after completion and reviewed.</p>}
    </>}
    <details className="c3-pathway-history c3-pathway-progress-feedback">
      <summary>Add feedback</summary>
      <form onSubmit={(event) => {
        event.preventDefault();
        const feedback = practiceFeedback(new FormData(event.currentTarget));
        if (feedback.comments || feedback.rating) save({ action: "feedback", ...feedback });
      }}>
        <fieldset className="visual-fieldset" disabled={disabled}>
          <TeacherNotes initial={initial} />
          <QuietAction type="submit">Save feedback</QuietAction>
        </fieldset>
      </form>
    </details>
  </section>;
}

function recommendationDetails(item) {
  const events = item.events ?? [];
  return {
    task: events.findLast((event) => event.revision)?.revision ?? item,
    initial: {
      comments: events.findLast((event) => event.comments != null)?.comments ?? "",
      rating: events.findLast((event) => event.rating != null)?.rating ?? null,
    },
    completed: events.find((event) => event.action === "completed"),
    outcome: events.find((event) => event.outcome)?.outcome,
  };
}

function Recommendation({ plan, item, onEdit, ...props }) {
  const { task, initial, completed, outcome } = recommendationDetails(item);
  const progress = ["in_progress", "completed"].includes(item.status);
  const args = { plan, item, task, initial, ...props };
  return <article className="c3-pathway-item">
    {progress ? <PracticeProgress {...args} {...{ completed, outcome }} /> : <RecommendationDecision {...args} onEdit={onEdit} />}
    {progress && <EvidenceLinks plan={plan} reviewed={props.reviewed} disabled={props.disabled} onOpen={props.onOpen} />}
    <RecommendationHistory item={item} createdAt={plan.createdAt} />
  </article>;
}

export function CreativityPathway({ profile, studentId, studentName, activity, busy, onOpen, onProgress, onRefresh }) {
  const [plans, setPlans] = useState([]);
  const [waiting, setWaiting] = useState(true);
  const [problem, setProblem] = useState(null);
  const [editor, setEditor] = useState(null);
  const query = new URLSearchParams({ activity, version: profile.version }).toString();

  useEffect(() => {
    let active = true;
    setWaiting(true);
    setProblem(null);
    api.practiceHistory(studentId, query)
      .then((result) => { if (active) setPlans(result); })
      .catch(() => { if (active) setProblem("Could not confirm the current practice plan."); })
      .finally(() => { if (active) setWaiting(false); });
    return () => { active = false; };
  }, [studentId, query]);

  const evidence = profile.reviewed.slice(0, profile.recentCount);
  const current = plans.some((plan) => plan.assessmentIds.length === evidence.length &&
    evidence.every((item, i) => item.assessmentId === plan.assessmentIds[i]));
  const covered = new Set(plans.flatMap((plan) => plan.suggestions)
    .filter((item) => ["pending", "approved", "modified", "in_progress"].includes(item.status))
    .map((item) => item.factor));

  async function save(plan, item, change) {
    setWaiting(true);
    setProblem(null);
    try {
      if (plan) {
        const updated = await api.updatePractice(studentId, plan.id, item.factor,
          { ...change, eventCount: item.events?.length ?? 0 });
        setPlans((old) => old.map((saved) => saved.id === plan.id ? updated : saved));
        setEditor(null);
      } else {
        const params = new URLSearchParams(query);
        for (const record of evidence) params.append("evidence", record.assessmentId);
        const created = await api.generatePractice(studentId, params);
        setPlans((old) => [created, ...old.filter((saved) => saved.id !== created.id)]);
      }
    } catch (error) {
      setProblem(error.message || "Could not confirm the current practice plan.");
    } finally {
      setWaiting(false);
    }
  }

  const disabled = waiting || Boolean(busy);
  const planBeingEdited = editor && plans.find((plan) => plan.id === editor.planId);
  const itemBeingEdited = planBeingEdited?.suggestions.find((item) => item.factor === editor.factor);
  const canGenerate = !current && profile.canAssessRecurrence &&
    profile.development.some((row) => !covered.has(row.id));
  const visiblePlan = plans.find((plan) => plan.suggestions.length > 0);

  function recommendationList(plan) {
    return plan.suggestions.map((item) => <Recommendation key={`${item.factor}:${item.events?.length ?? 0}`}
      {...{ plan, item, studentId, activity, disabled, onOpen, onProgress }}
      reviewed={profile.reviewed} save={(change) => save(plan, item, change)}
      onEdit={(mode, notes) => setEditor({ planId: plan.id, factor: item.factor, mode, notes })} />);
  }

  return <section className="c3-pathway" aria-label="Personalized practice">
    {problem && <div className="c3-pathway-message">
      <p role="alert">{problem}</p><QuietAction disabled={disabled} onClick={onRefresh}>Refresh profile</QuietAction>
    </div>}
    {waiting && <p role="status" className="c3-pathway-message">{plans.length ? "Saving practice…" : "Checking saved practice…"}</p>}
    <div hidden={Boolean(itemBeingEdited)}>
      {visiblePlan && recommendationList(visiblePlan)}
      {!waiting && !problem && !current && (
        <div className="c3-pathway-message">
          {canGenerate ? <>
            <p>Generate activities for up to two uncovered priorities from the final reviews.</p>
            <WorkspaceAction disabled={disabled} onClick={() => save()}>Generate activities for review</WorkspaceAction>
          </> : <p>{!profile.canAssessRecurrence ? "Practice needs two comparable reviews with a clear latest assessment and review window." :
            !profile.development.length ? "All current factors are at levels 3–4. No new practice is suggested." :
              "Existing practice covers the current priorities."}</p>}
        </div>
      )}
      {!waiting && !problem && current && !visiblePlan && <p className="c3-pathway-message">No activities were suggested for this review window.</p>}
      {plans.filter((plan) => plan !== visiblePlan).map((plan) => <details className="c3-pathway-history" key={plan.id}>
        <summary>Earlier plan · {formatDate(plan.createdAt, eventDate)} · {plan.suggestions.map((item) => statusLabel(item.status)).join(" / ") || "No suggestions"}</summary>
        {recommendationList(plan)}
      </details>)}
    </div>
    {itemBeingEdited && <PathwayEditor {...{ editor, studentName, activity, disabled }}
      item={itemBeingEdited} task={recommendationDetails(itemBeingEdited).task} onCancel={() => setEditor(null)}
      onSubmit={(change) => save(planBeingEdited, itemBeingEdited, change)} />}
  </section>;
}
