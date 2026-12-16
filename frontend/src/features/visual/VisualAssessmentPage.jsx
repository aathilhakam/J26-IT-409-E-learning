import React, { useEffect, useRef, useState } from "react";
import { Badge, Button, Card, Field } from "../../components";
import { api } from "../../services/api";
import { ArtworkCanvas, Camera, validateImage } from "./ArtworkCanvas";
import { activities, comparison, factors, levels, progressSeries, scoringPayload, statuses } from "./visualAssessment";
import "./visual.css";

const date = (value) => new Date(value).toLocaleString();

export function VisualAssessmentPage({ students, student, onStudentChange, loading, error, onRetry }) {
  return <div className="visual-page">
    <header className="visual-heading">
      <div><h1>Creativity Lab</h1><p>Collect artwork, score it independently, and review the AI estimate.</p></div>
      <Field label="Learner">
        <select value={student?.id ?? ""} onChange={(e) => onStudentChange(e.target.value)} disabled={loading || !students.length}>
          {!student && <option value="">Select a learner</option>}
          {students.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </Field>
    </header>
    {error && <div role="alert" className="alert">{error}<Button variant="quiet" onClick={onRetry}>Retry</Button></div>}
    {loading ? <p role="status">Loading learners…</p> : student ? <StudentVisual key={student.id} studentId={student.id} /> :
      <Card><p>Add a learner on the dashboard to start a visual assessment.</p></Card>}
  </div>;
}

const tabs = [["activities", "Activities"], ["history", "History"], ["journey", "Creativity Journey"]];

function StudentVisual({ studentId }) {
  const [tab, setTab] = useState("activities");
  const [selectingActivity, setSelectingActivity] = useState(true);
  const [workspaceStarted, setWorkspaceStarted] = useState(false);
  const [activity, setActivity] = useState("creative_coloring");
  const [method, setMethod] = useState("canvas");
  const [draft, setDraft] = useState(null);
  const [preview, setPreview] = useState("");
  const [artwork, setArtwork] = useState(null);
  const [artworkUrl, setArtworkUrl] = useState("");
  const [record, setRecord] = useState(null);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const lock = useRef(false);
  const attemptedSession = useRef(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setHistoryError("");
    api.visualHistory(studentId).then((items) => { if (active) setHistory(items); })
      .catch((err) => { if (active) setHistoryError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [studentId, reload]);

  useEffect(() => {
    if (!draft) { setPreview(""); return; }
    const url = URL.createObjectURL(draft.file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [draft]);
  useEffect(() => {
    if (!artwork) { setArtworkUrl(""); return; }
    const url = URL.createObjectURL(artwork.file);
    setArtworkUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [artwork]);

  function selectActivity(id) {
    const current = record?.activityType ?? activity;
    if (workspaceStarted && id !== current && !window.confirm("Switch activities? Unsubmitted artwork and unsaved scores in the current workspace will be discarded.")) return;
    if (id !== current) {
      setRecord(null);
      setDraft(null);
      setArtwork(null);
      setMethod("canvas");
      attemptedSession.current = null;
    }
    setActivity(id);
    setError("");
    setWorkspaceStarted(true);
    setSelectingActivity(false);
  }

  function draftArtwork(file, template = "") {
    attemptedSession.current = null;
    setDraft({ file, template, session: window.crypto.randomUUID() });
    setError("");
  }

  function remember(item) {
    setRecord(item);
    setHistory((items) => [item, ...items.filter((r) => r.assessmentId !== item.assessmentId)]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)));
  }

  async function run(label, perform) {
    if (lock.current) return;
    lock.current = true;
    setBusy(label);
    setError("");
    try { await perform(); }
    catch (err) { setError(err.message); }
    finally { lock.current = false; setBusy(""); }
  }

  async function submit(event) {
    event.preventDefault();
    if (!draft) return;
    const template = String(new FormData(event.currentTarget).get("activity_id") ?? "").trim();
    await run("Assessing artwork…", async () => {
      if (attemptedSession.current === draft.session) {
        const items = await api.visualHistory(studentId);
        const match = items.find((r) => r.sessionId === draft.session && r.activityType === activity);
        if (match) {
          remember(match);
          setArtwork({ id: match.assessmentId, file: draft.file });
          setDraft(null);
          return;
        }
      }
      const body = new FormData();
      body.set("file", draft.file);
      body.set("activity_type", activity);
      body.set("session_id", draft.session);
      if (template) body.set("activity_id", template);
      attemptedSession.current = draft.session;
      try {
        const item = await api.createVisualAssessment(studentId, body);
        setArtwork({ id: item.assessmentId, file: draft.file });
        remember(item);
        setDraft(null);
      } catch (err) {
        if (!err.status || err.status >= 500) throw new Error("The submission could not be confirmed. Retrying will first check your history for this session.");
        throw err;
      }
    });
  }

  function saveScores(event, review) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    return run(review ? "Saving review…" : "Saving independent scores…", async () => {
      const payload = scoringPayload(activities[record.activityType].factors, form);
      try {
        remember(await api.saveVisualScores(studentId, record.assessmentId, review, payload));
      } catch (err) {
        if (err.status && err.status < 500 && err.status !== 409) throw err;
        const current = await api.visualAssessment(studentId, record.assessmentId);
        if (review ? current.review : current.independent) remember(current);
        else throw err;
      }
    });
  }

  function activityCard(id, icon, description) {
    const resumable = workspaceStarted && (record?.activityType ?? activity) === id;
    return <Card as="article" className="visual-panel visual-activity-card">
      <svg className="visual-activity-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        {icon === "palette" ? <><path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7c-1-.6-.5-2.3.8-2.3H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8Z" /><circle cx="7" cy="10" r="1" /><circle cx="11" cy="7" r="1" /><circle cx="16" cy="9" r="1" /></> :
          icon === "circle" ? <><circle cx="12" cy="12" r="8" strokeDasharray="4 3" /><path d="m9 12 2 2 4-4" /></> : <><path d="m4 16 12-12 4 4L8 20H4v-4Zm10-10 4 4" /></>}
      </svg>
      <h3>{activities[id].name}</h3>
      <p>{description}</p>
      {id === "creative_drawing" && <p>{activities[id].note}</p>}
      <Button variant="secondary" disabled={Boolean(busy)} onClick={() => selectActivity(id)}>
        {resumable ? "Continue" : "Start"} {activities[id].name}
      </Button>
    </Card>;
  }

  return <div className="visual-stack">
    <div className="visual-tools" role="tablist" aria-label="Creativity Lab sections">
      {tabs.map(([id, label], index) => <Button key={id} id={`visual-tab-${id}`} role="tab"
        aria-selected={tab === id} aria-controls={`visual-panel-${id}`} tabIndex={tab === id ? 0 : -1}
        variant={tab === id ? "primary" : "secondary"} onClick={() => setTab(id)}
        onKeyDown={(event) => {
          let next;
          if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
          if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
          if (event.key === "Home") next = 0;
          if (event.key === "End") next = tabs.length - 1;
          if (next === undefined) return;
          event.preventDefault();
          setTab(tabs[next][0]);
          document.getElementById(`visual-tab-${tabs[next][0]}`)?.focus();
        }}>{label}</Button>)}
    </div>
    {error && <p className="alert" role="alert">{error}</p>}
    {busy && <p role="status">{busy}</p>}
    <div role="tabpanel" id="visual-panel-activities" aria-labelledby="visual-tab-activities" hidden={tab !== "activities"}>
    {selectingActivity && <section className="visual-stack" aria-label="Choose an activity">
      <h2>Choose an activity</h2>
      <div className="visual-activity-grid">
        {activityCard("creative_coloring", "palette", "Explore colour and bring a picture to life.")}
        {activityCard("picture_completion", "circle", "Turn a starting circle into an imaginative picture.")}
      </div>
      <h3>Additional experimental activities</h3>
      <div className="visual-activity-grid">
        {activityCard("creative_drawing", "pencil", "Start with a blank page and draw freely using your imagination.")}
      </div>
    </section>}
    <div hidden={selectingActivity}>
    <div className="visual-tools visual-workspace-nav">
      <Button variant="secondary" disabled={Boolean(busy)} onClick={() => setSelectingActivity(true)}>Back to activities</Button>
      <p>Your current workspace is kept while you browse activities.</p>
    </div>
    {record ? <Card as="section" className="visual-panel">
      <div className="visual-heading">
        <div><h2>{activities[record.activityType].name}</h2><p>{date(record.createdAt)}{record.activityId ? ` · ${record.activityId}` : ""}</p></div>
        <Badge>{statuses[record.reviewStatus]}</Badge>
      </div>
      {artwork?.id === record.assessmentId && artworkUrl
        ? <img className="visual-preview" alt="Submitted artwork" src={artworkUrl} />
        : <p className="visual-notice">Artwork is unavailable for reopened assessments. Review the original artwork separately before scoring or correcting scores.</p>}
      {record.reviewStatus === "awaiting_independent_scores" && <ScoreForm key={record.assessmentId} record={record} busy={busy} onSave={saveScores} />}
      {record.independent && record.ai && record.reviewStatus !== "awaiting_independent_scores" && <>
        <Comparison record={record} />
        {record.reviewStatus === "pending_review" && <ScoreForm key={record.assessmentId + "-review"} record={record} review busy={busy} onSave={saveScores} />}
      </>}
      <Button variant="secondary" disabled={Boolean(busy)} onClick={() => { setRecord(null); setError(""); }}>
        Return to new artwork
      </Button>
    </Card> : <Card as="section" className="visual-panel">
      <div className="visual-heading">
        <div><h2>{activities[activity].name}</h2><p>{activities[activity].instruction}</p></div>
      </div>
      {activities[activity].note && <p>{activities[activity].note}</p>}
      <div className="visual-tools" role="group" aria-label="Artwork input">
        {[["canvas", "Draw here"], ["upload", "Upload image"], ["camera", "Use camera"]].map(([id, label]) =>
          <Button key={id} variant={method === id ? "primary" : "secondary"} aria-pressed={method === id}
            disabled={Boolean(busy)} onClick={() => { if (method !== id) { setMethod(id); setDraft(null); setError(""); } }}>
            {label}
          </Button>)}
      </div>
      <fieldset className="visual-fieldset" disabled={Boolean(busy)}>
        {method === "canvas" && <ArtworkCanvas key={activity} activity={activities[activity]} onPreview={draftArtwork} onError={setError} disabled={Boolean(busy)} />}
        {method === "upload" && <Field label="Completed PNG or JPEG artwork">
          <input type="file" accept="image/png,image/jpeg" onChange={(event) => {
            const file = event.target.files[0]; event.target.value = "";
            if (file) { setDraft(null); void run("Checking image…", async () => { await validateImage(file); draftArtwork(file); }); }
          }} />
        </Field>}
        {method === "camera" && <Camera key={activity} onCapture={draftArtwork} onError={setError} />}
      </fieldset>
      {draft && preview && <form key={draft.session} onSubmit={submit} className="visual-stack">
        <h3>Artwork preview</h3>
        <img className="visual-preview" alt="Artwork ready to submit" src={preview} />
        <Field label="Activity template ID (optional)">
          <input name="activity_id" maxLength={128} defaultValue={draft.template} readOnly={Boolean(draft.template)} disabled={Boolean(busy)} />
        </Field>
        <Button type="submit" disabled={Boolean(busy) || loading}>{busy ? "Please wait…" : attemptedSession.current === draft.session ? "Check and retry submission" : "Submit artwork"}</Button>
      </form>}
    </Card>}
    </div>
    </div>
    <div role="tabpanel" id="visual-panel-history" aria-labelledby="visual-tab-history" hidden={tab !== "history"}>
    <Card as="section" className="visual-panel">
      <h2>Assessment history</h2>
      {loading ? <p role="status">Loading assessments…</p> : historyError ? <p role="alert">{historyError} <Button variant="secondary" onClick={() => setReload((n) => n + 1)}>Retry history</Button></p> :
        !history.length ? <p>No visual assessments for this learner.</p> :
          <ul className="visual-history">{history.map((item) => <li key={item.assessmentId}>
            <div><strong>{activities[item.activityType].name}</strong> <Badge>{statuses[item.reviewStatus]}</Badge>
              <p>{date(item.createdAt)}</p>
              {item.independent && item.ai && <p>{comparison(item).map(({ id, teacher, final, ai }) =>
                `${factors[id][0]}: AI ${ai?.continuous_score.toFixed(2) ?? "—"} · independent ${teacher}${final == null ? "" : ` · reviewed ${final}`}`).join(" / ")}</p>}
            </div>
            <Button variant="secondary" disabled={Boolean(busy)} onClick={() => run("Opening assessment…", async () => { if (workspaceStarted && record?.assessmentId !== item.assessmentId && !window.confirm("Open this assessment? Unsubmitted artwork and unsaved scores in the current workspace will be discarded.")) return;
              const opened = await api.visualAssessment(studentId, item.assessmentId);
              remember(opened); setActivity(opened.activityType); setDraft(null); setWorkspaceStarted(true); setSelectingActivity(false); setTab("activities"); })}>
              {item.reviewStatus === "reviewed" ? "View assessment" : "Resume assessment"}
            </Button>
          </li>)}</ul>}
    </Card>
    </div>
    <div role="tabpanel" id="visual-panel-journey" aria-labelledby="visual-tab-journey" hidden={tab !== "journey"}>
      <Progress history={history} />
    </div>
  </div>;
}

function ScoreForm({ record, busy, review = false, onSave }) {
  const activity = activities[record.activityType];
  return <form className="visual-stack" onSubmit={(e) => onSave(e, review)}>
    <h3>{review ? "Final teacher review" : "Independent teacher assessment"}</h3>
    <p>{review ? "Record your final scores and any feedback." : "Score each factor using the draft rubric. AI scores appear after you save."}</p>
    <fieldset disabled={Boolean(busy)} className="visual-fieldset visual-stack">
      <div className="visual-rubric">{activity.factors.map((id) => <div key={id} className="visual-rubric-item">
        <Field label={factors[id][0]}>
          <select name={id} required defaultValue={review ? record.independent.scores[id] : ""}>
            <option value="" disabled>Choose a level</option>
            {levels.map((name, i) => <option key={name} value={i + 1}>{i + 1} — {name}</option>)}
          </select>
        </Field>
        <details><summary>Draft rubric descriptions</summary>
          <ol>{levels.map((name, i) => <li key={name}><strong>{name}.</strong> {factors[id][i + 1]}</li>)}</ol>
        </details>
      </div>)}</div>
      {activity.note && <p>{activity.note}</p>}
      <Field label={review ? "Review feedback (optional)" : "Teacher comments (optional)"}>
        <textarea name="comments" maxLength={2000} rows={3} />
      </Field>
      <Button type="submit">{review ? "Save final review" : "Save independent scores"}</Button>
    </fieldset>
  </form>;
}

function Comparison({ record }) {
  return <div className="visual-stack">
    <h3>AI and teacher comparison</h3>
    <p>Model {record.ai.model_id} · Version {record.ai.model_version} · Rubric {record.ai.rubric_version}</p>
    <p>Difference is the continuous AI estimate minus the independent teacher score.</p>
    <div className="visual-table" tabIndex={0} role="region" aria-label="Factor-level score comparison">
      <table>
        <thead><tr>{["Factor", "AI estimate", "AI rubric level", "Independent teacher", "Difference", "Final reviewed"].map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{comparison(record).map(({ id, ai, teacher, final, difference }) => <tr key={id}>
          <th scope="row">{factors[id][0]}</th>
          <td>{ai ? <><meter min={1} max={4} value={ai.continuous_score} aria-label={`AI ${factors[id][0]}`} /> {ai.continuous_score.toFixed(2)}</> : "—"}</td>
          <td>{ai ? `${ai.rubric_level} · ${ai.rubric_level_name}` : "—"}</td>
          <td><meter min={1} max={4} value={teacher} aria-label={`Independent teacher ${factors[id][0]}`} /> {teacher}</td>
          <td>{difference == null ? "—" : `${difference > 0 ? "+" : ""}${difference.toFixed(2)}`}</td>
          <td>{final ?? "—"}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {record.independent.comments && <p><strong>Independent comments</strong> {record.independent.comments}</p>}
    {record.review?.comments && <p><strong>Review feedback</strong> {record.review.comments}</p>}
    {record.ai.warnings?.length > 0 && <ul className="visual-notice">{record.ai.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
  </div>;
}

function Progress({ history }) {
  const [activity, setActivity] = useState("creative_coloring");
  const [version, setVersion] = useState("");
  const [factor, setFactor] = useState("originality");
  const versions = [...new Set(history.filter((r) => r.activityType === activity && r.ai?.rubric_version)
    .map((r) => r.ai.rubric_version))].sort();
  const selected = versions.includes(version) ? version : versions[0] ?? "";
  const points = progressSeries(history, activity, selected, factor);
  return <Card as="section" className="visual-panel">
    <h2>Factor progress</h2>
    <p>Compare recorded scores by activity and rubric version. Changes describe the available assessments.</p>
    <div className="visual-tools">
      <Field label="Progress activity"><select value={activity} onChange={(e) => { setActivity(e.target.value); setFactor("originality"); setVersion(""); }}>
        {Object.entries(activities).map(([id, option]) => <option value={id} key={id}>{option.name}</option>)}
      </select></Field>
      <Field label="Rubric version"><select value={selected} onChange={(e) => setVersion(e.target.value)} disabled={!versions.length}>
        {!versions.length && <option value="">None recorded</option>}
        {versions.map((v) => <option key={v}>{v}</option>)}
      </select></Field>
      <Field label="Factor"><select value={factor} onChange={(e) => setFactor(e.target.value)}>
        {activities[activity].factors.map((id) => <option key={id} value={id}>{factors[id][0]}</option>)}
      </select></Field>
    </div>
    {points.length ? <div className="visual-table" tabIndex={0} role="region" aria-label="Longitudinal factor scores">
      <table><thead><tr>{["Date", "AI estimate", "Independent teacher", "Final reviewed"].map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{points.map((point) => <tr key={point.id}>
          <th scope="row">{date(point.date)}</th>
          {["ai", "independent", "reviewed"].map((key) => <td key={key}>{point[key] == null ? "—" : <>
            <meter min={1} max={4} value={point[key]} aria-label={`${factors[factor][0]} ${key}`} /> {point[key].toFixed(key === "ai" ? 2 : 0)}
          </>}</td>)}
        </tr>)}</tbody></table>
    </div> : <p>Score an assessment independently to start seeing comparable results here.</p>}
  </Card>;
}
