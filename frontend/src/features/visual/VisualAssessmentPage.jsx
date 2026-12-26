import React, { useEffect, useRef, useState } from "react";
import { Badge, Button, Card, Field } from "../../components";
import { api } from "../../services/api";
import { ArtworkCanvas, Camera, ImageCorrection, validateImage } from "./ArtworkCanvas";
import { activities, aiVisible, comparison, decisionSupport, factors, levels, progressSeries, scoringPayload, statuses } from "./visualAssessment";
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
  const [worksheetItems, setWorksheetItems] = useState([]);
  const [worksheetId, setWorksheetId] = useState("demo-colouring");
  const [worksheetFile, setWorksheetFile] = useState(null);
  const [worksheetTitle, setWorksheetTitle] = useState("");
  const [worksheetBusy, setWorksheetBusy] = useState(false);
  const [worksheetError, setWorksheetError] = useState("");
  const [canvasDirty, setCanvasDirty] = useState(false);
  const [method, setMethod] = useState("canvas");
  const [draft, setDraft] = useState(null);
  const [editorFile, setEditorFile] = useState(null);
  const [editorKey, setEditorKey] = useState(0);
  const [draggingFile, setDraggingFile] = useState(false);
  const [preview, setPreview] = useState("");
  const [artwork, setArtwork] = useState(null);
  const [artworkUrl, setArtworkUrl] = useState("");
  const [artworkError, setArtworkError] = useState("");
  const [worksheetUrl, setWorksheetUrl] = useState("");
  const [worksheetLoadError, setWorksheetLoadError] = useState("");
  const [sourceArtworkUrl, setSourceArtworkUrl] = useState("");
  const [sourceArtworkError, setSourceArtworkError] = useState("");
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
    let active = true;
    api.content().then((items) => {
      if (active) setWorksheetItems(items.filter((item) => item.category === "Worksheet" && ["image/png", "image/jpeg"].includes(item.contentType)));
    }).catch((err) => { if (active) setWorksheetError(err.message); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!draft) { setPreview(""); return; }
    const url = URL.createObjectURL(draft.file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [draft]);
  useEffect(() => {
    if (!artwork) { setArtworkUrl(""); setArtworkError(""); return; }
    let active = true;
    let url = "";
    setArtworkUrl("");
    setArtworkError("");
    const load = artwork.file
      ? Promise.resolve(artwork.file)
      : api.visualArtwork(studentId, artwork.id);
    load.then((blob) => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      setArtworkUrl(url);
    }).catch(() => { if (active) setArtworkError("The stored artwork could not be loaded."); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [artwork, studentId]);

  useEffect(() => {
    if (!record?.worksheetAvailable) { setWorksheetUrl(""); setWorksheetLoadError(""); return; }
    let active = true;
    let url = "";
    setWorksheetUrl("");
    api.visualWorksheet(studentId, record.assessmentId).then((blob) => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      setWorksheetUrl(url);
    }).catch(() => { if (active) setWorksheetLoadError("The original worksheet could not be loaded."); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [record, studentId]);

  useEffect(() => {
    if (!record?.sourceArtworkAvailable) { setSourceArtworkUrl(""); setSourceArtworkError(""); return; }
    let active = true;
    let url = "";
    api.visualSourceArtwork(studentId, record.assessmentId).then((blob) => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      setSourceArtworkUrl(url);
    }).catch(() => { if (active) setSourceArtworkError("The original captured image could not be loaded."); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [record, studentId]);

  function selectActivity(id) {
    const current = record?.activityType ?? activity;
    if (workspaceStarted && id !== current && !window.confirm("Switch activities? Unsubmitted artwork and unsaved scores in the current workspace will be discarded.")) return;
    if (id !== current) {
      setRecord(null);
      setDraft(null);
      setEditorFile(null);
      setArtwork(null);
      setMethod("canvas");
      setWorksheetId(activities[id].demo || "");
      setWorksheetFile(null);
      setWorksheetTitle("");
      setCanvasDirty(false);
      attemptedSession.current = null;
    }
    setActivity(id);
    setError("");
    setWorkspaceStarted(true);
    setSelectingActivity(false);
  }

  function draftArtwork(file, template = worksheetId, selectedWorksheet = worksheetFile ? worksheetId : "", sourceFile = null) {
    if (draft && !window.confirm("Replace the current artwork preview?")) return;
    attemptedSession.current = null;
    setDraft({ file, sourceFile, template, worksheetId: selectedWorksheet, session: window.crypto.randomUUID() });
    setEditorFile(null);
    setError("");
  }

  async function prepareImage(file) {
    if (!file) return;
    if ((draft || editorFile) && !window.confirm("Replace the current image? Unsaved edits will be removed.")) return;
    await run("Checking image…", async () => {
      await validateImage(file);
      setDraft(null);
      setEditorFile(file);
      setEditorKey((key) => key + 1);
      setError("");
    });
  }

  function useCorrectedImage(file, originalFile) {
    draftArtwork(file, worksheetId, worksheetFile ? worksheetId : "", originalFile);
  }

  async function chooseWorksheet(id) {
    if (id === worksheetId) return;
    if ((draft || editorFile || canvasDirty) && !window.confirm("Change worksheet? Unsaved artwork in this workspace will be discarded.")) return;
    if (id.startsWith("demo-")) {
      setWorksheetId(id); setWorksheetFile(null); setWorksheetTitle("");
      setDraft(null); setEditorFile(null); setCanvasDirty(false); return;
    }
    const item = worksheetItems.find((candidate) => candidate.id === id);
    if (!item) return;
    setWorksheetBusy(true); setWorksheetError("");
    try {
      const blob = await api.downloadContent(item.id);
      await validateImage(new File([blob], item.originalFileName || "worksheet", { type: item.contentType }));
      setWorksheetFile(new File([blob], item.originalFileName || "worksheet", { type: item.contentType }));
      setWorksheetId(item.id); setWorksheetTitle(item.title); setDraft(null); setEditorFile(null); setCanvasDirty(false);
    } catch (err) { setWorksheetError(err.message || "The worksheet could not be opened."); }
    finally { setWorksheetBusy(false); }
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
    const fields = new FormData(event.currentTarget);
    const template = String(fields.get("activity_id") ?? "").trim();
    const selectedWorksheet = String(fields.get("worksheet_id") ?? "").trim();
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
      if (draft.sourceFile) body.set("original_file", draft.sourceFile);
      body.set("activity_type", activity);
      body.set("session_id", draft.session);
      if (template) body.set("activity_id", template);
      if (selectedWorksheet) body.set("worksheet_id", selectedWorksheet);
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
      <p>Your workspace is kept while browsing. Changing activity or worksheet asks before discarding unfinished artwork.</p>
    </div>
    {record ? <Card as="section" className="visual-panel">
      <div className="visual-heading">
        <div><h2>{activities[record.activityType].name}</h2><p>{date(record.createdAt)}</p></div>
        <Badge>{statuses[record.reviewStatus] || "Status unavailable"}</Badge>
      </div>
      <div className="visual-assessment-layout">
        <aside className="visual-assessment-media" aria-label="Assessment artwork">
          {artwork?.id === record.assessmentId && artworkUrl
            ? <div className="visual-stack"><h3>Artwork used for assessment</h3><img className="visual-preview" alt="Artwork input assessed by the model" src={artworkUrl} /></div>
            : artworkError ? <p className="visual-notice" role="alert">{artworkError}</p>
            : record.artworkAvailable ? <p role="status">Loading assessment artwork…</p>
            : <p className="visual-notice">Assessment artwork is unavailable for this older record.</p>}
          {record.worksheetAvailable && <div className="visual-stack">
            <h3>Original worksheet context{record.worksheetTitle ? `: ${record.worksheetTitle}` : ""}</h3>
            {worksheetUrl ? <img className="visual-preview" alt="Original worksheet used for this assessment" src={worksheetUrl} />
              : worksheetLoadError ? <p className="visual-notice" role="alert">{worksheetLoadError}</p> : <p role="status">Loading original worksheet…</p>}
          </div>}
          {record.sourceArtworkAvailable && <details className="visual-source-artwork">
            <summary>View the original image before rotation or cropping</summary>
            {sourceArtworkUrl ? <img className="visual-preview" alt="Original uncropped artwork image" src={sourceArtworkUrl} />
              : sourceArtworkError ? <p className="visual-notice" role="alert">{sourceArtworkError}</p> : <p role="status">Loading original image…</p>}
          </details>}
        </aside>
        <div className="visual-assessment-results">
          {record.reviewStatus === "awaiting_independent_scores" && <ScoreForm key={record.assessmentId} record={record} busy={busy} onSave={saveScores} />}
          {aiVisible(record) && <>
            <AssessmentResults record={record} />
            {record.reviewStatus === "pending_review" && <ScoreForm key={record.assessmentId + "-review"} record={record} review busy={busy} onSave={saveScores} />}
          </>}
          {record.independent && !aiVisible(record) && record.reviewStatus !== "awaiting_independent_scores" && <AssessmentResults record={record} />}
        </div>
      </div>
      <Button variant="secondary" disabled={Boolean(busy)} onClick={() => { setRecord(null); setError(""); }}>
        Return to new artwork
      </Button>
    </Card> : <Card as="section" className="visual-panel">
      <div className="visual-heading">
        <div><h2>{activities[activity].name}</h2><p>{activities[activity].instruction}</p></div>
      </div>
      {activities[activity].note && <p>{activities[activity].note}</p>}
      {activities[activity].demo && <Field label="Worksheet from teacher content library">
        <select value={worksheetId || activities[activity].demo} disabled={Boolean(busy) || worksheetBusy}
          onChange={(event) => void chooseWorksheet(event.target.value)}>
          <option value={activities[activity].demo}>Demonstration worksheet — not researcher-approved</option>
          {worksheetItems.map((item) => <option key={item.id} value={item.id}>{item.title} — approval status not recorded</option>)}
        </select>
      </Field>}
      {activities[activity].demo && <p className="visual-notice">
        Teacher worksheets come from <a href="/dashboard/content" target="_blank" rel="noreferrer">Upload &amp; Content Management</a>. Upload a PNG or JPEG under Worksheet. Use only material separately approved for research; this library does not record research approval.
      </p>}
      {worksheetError && <p className="alert" role="alert">{worksheetError}</p>}
      {worksheetBusy && <p role="status">Loading worksheet…</p>}
      <div className="visual-tools" role="group" aria-label="Artwork input">
        {[["canvas", "Draw here"], ["upload", "Upload image"], ["camera", "Use camera"]].map(([id, label]) =>
          <Button key={id} variant={method === id ? "primary" : "secondary"} aria-pressed={method === id}
            disabled={Boolean(busy) || worksheetBusy} onClick={() => { if (method !== id) {
              if ((draft || editorFile || canvasDirty) && !window.confirm("Change artwork input? Unsaved artwork will be discarded.")) return;
              setMethod(id); setDraft(null); setEditorFile(null); setCanvasDirty(false); setError("");
            } }}>
            {label}
          </Button>)}
      </div>
      <fieldset className="visual-fieldset" disabled={Boolean(busy) || worksheetBusy}>
        {method === "canvas" && <ArtworkCanvas key={`${activity}-${worksheetId}`} activity={{ ...activities[activity], worksheetId, worksheetFile, worksheetTitle }} onPreview={draftArtwork} onDirtyChange={setCanvasDirty} onError={setError} disabled={Boolean(busy) || worksheetBusy} />}
        {method === "upload" && <label className={`visual-dropzone${draggingFile ? " is-dragging" : ""}`}
          onDragOver={(event) => { event.preventDefault(); setDraggingFile(true); }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDraggingFile(false); }}
          onDrop={(event) => { event.preventDefault(); setDraggingFile(false); void prepareImage(event.dataTransfer.files[0]); }}>
          <span><strong>Drop a photo here</strong> or choose a PNG or JPEG image</span>
          <input type="file" accept="image/png,image/jpeg" aria-label="Choose artwork image" onChange={(event) => {
            const file = event.target.files[0]; event.target.value = ""; void prepareImage(file);
          }} />
        </label>}
        {editorFile && <ImageCorrection key={editorKey} file={editorFile}
          onApply={useCorrectedImage} onCancel={() => setEditorFile(null)} onError={setError} />}
        {method === "camera" && !editorFile && <Camera key={activity} onCapture={prepareImage} onError={setError} />}
      </fieldset>
      {draft && preview && <form key={draft.session} onSubmit={submit} className="visual-stack">
        <h3>Artwork preview</h3>
        <img className="visual-preview" alt="Artwork ready to submit" src={preview} />
        <Button type="button" variant="quiet" disabled={Boolean(busy)} onClick={() => { setDraft(null); attemptedSession.current = null; }}>
          Remove image preview
        </Button>
        <Field label="Activity template ID (optional)">
          <input name="activity_id" maxLength={128} defaultValue={draft.template} readOnly={Boolean(draft.template)} disabled={Boolean(busy)} />
        </Field>
        {draft.worksheetId && <input type="hidden" name="worksheet_id" value={draft.worksheetId} />}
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
              remember(opened); setArtwork(opened.artworkAvailable ? { id: opened.assessmentId, file: null } : null); setActivity(opened.activityType); setWorksheetId(activities[opened.activityType].demo || ""); setWorksheetFile(null); setWorksheetTitle(""); setCanvasDirty(false); setDraft(null); setEditorFile(null); setWorkspaceStarted(true); setSelectingActivity(false); setTab("activities"); })}>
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

function ScoreIndicator({ score, label, levelName }) {
  if (!Number.isInteger(score) || score < 1 || score > 4) return <span className="visual-score-missing">Not recorded</span>;
  const name = levelName || levels[score - 1];
  return <span className="visual-score-level">
    <span className="visual-score-dots" aria-hidden="true">{[1, 2, 3, 4].map((value) =>
      <i key={value} className={value <= score ? "is-filled" : ""} />)}</span>
    <strong>{score} — {name}</strong>
    <span className="sr-only">{label} rubric level {score} of 4</span>
  </span>;
}

function ScoreDescription({ factorId, score }) {
  const definition = Number.isInteger(score) && factors[factorId]?.[score];
  return definition ? <p className="visual-score-definition">{definition}</p> : null;
}

function AssessmentResults({ record }) {
  const activity = activities[record.activityType];
  const showAi = aiVisible(record);
  const rows = showAi ? comparison(record) : [];
  const insights = decisionSupport(record);
  const warnings = showAi && Array.isArray(record.ai?.warnings) ? record.ai.warnings.filter((warning) => typeof warning === "string" && warning.trim()) : [];
  const disagreements = rows.filter(({ difference }) => difference !== null && Math.abs(difference) > 0.000001);
  return <section className="visual-stack" aria-label="Assessment results">
    <div className="visual-heading">
      <div><h3>Factor-level results</h3><p>Scores use the four-level rubric; they are not percentages or an overall creativity score.</p></div>
    </div>
    {activity.note && <p className="visual-notice">{activity.note}</p>}
    <div className="visual-result-grid">
      {activity.factors.map((id) => {
        const item = rows.find((row) => row.id === id) ?? { id, ai: null, teacher: null, final: null, difference: null };
        return <article className="visual-result-card" key={id}>
          <h4>{factors[id][0]}</h4>
          {showAi && <div className="visual-result-source visual-ai-source">
            <div><span className="visual-source-label">AI estimate</span>
              <strong>{Number.isFinite(item.ai?.continuous_score) ? `${item.ai.continuous_score.toFixed(2)} / 4 continuous` : "Continuous score unavailable"}</strong>
            </div>
            <ScoreIndicator score={item.ai?.rubric_level} levelName={item.ai?.rubric_level_name} label="AI-estimated" />
            <ScoreDescription factorId={id} score={item.ai?.rubric_level} />
          </div>}
          {record.independent && <div className="visual-result-source visual-teacher-source">
            <span className="visual-source-label">Independent teacher score</span>
            <ScoreIndicator score={item.teacher} label="Independent teacher" />
            <ScoreDescription factorId={id} score={item.teacher} />
          </div>}
          {record.review && <div className="visual-result-source visual-final-source">
            <span className="visual-source-label">Final teacher-reviewed score</span>
            <ScoreIndicator score={item.final} label="Final teacher-reviewed" />
            <ScoreDescription factorId={id} score={item.final} />
          </div>}
          {item.difference !== null && <p className="visual-score-difference">
            AI minus independent teacher: <strong>{item.difference > 0 ? "+" : ""}{item.difference.toFixed(2)} rubric points</strong>
            {Math.abs(item.difference) > 0.000001 ? " — scores differ" : " — same level"}
          </p>}
          <details className="visual-rubric-details">
            <summary>Rubric definitions</summary>
            <ol>{levels.map((level, index) => <li key={level}><strong>{index + 1} — {level}:</strong> {factors[id][index + 1]}</li>)}</ol>
          </details>
        </article>;
      })}
    </div>
    {showAi && record.independent && <section className="visual-stack" aria-label="Score differences">
      <h4>AI and independent teacher differences</h4>
      {disagreements.length ? <ul className="visual-difference-list">{disagreements.map(({ id, difference }) =>
        <li key={id}><strong>{factors[id][0]}:</strong> AI estimate is {Math.abs(difference).toFixed(2)} rubric points {difference > 0 ? "higher than" : "lower than"} the independent teacher score.</li>)}</ul>
        : <p>No difference is recorded for the available factor scores.</p>}
    </section>}
    {record.independent?.comments && <p><strong>Independent teacher comments:</strong> {record.independent.comments}</p>}
    {record.review?.comments && <p><strong>Final review comments:</strong> {record.review.comments}</p>}
    {warnings.length > 0 && <section className="visual-warning-panel" aria-label="Assessment warnings">
      <h4>Assessment warnings</h4><ul>{warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}</ul>
    </section>}
    <DecisionSupportPanel record={record} insights={insights} />
    <details className="visual-technical-details">
      <summary>Technical assessment details</summary>
      <dl>
        <dt>Assessment ID</dt><dd>{record.assessmentId || "Not available"}</dd>
        <dt>Activity ID</dt><dd>{record.activityId || "Not recorded"}</dd>
        <dt>Session ID</dt><dd>{record.sessionId || "Not recorded"}</dd>
        {showAi && <>
          <dt>Model</dt><dd>{record.ai.model_id || "Not available"}</dd>
          <dt>Model version</dt><dd>{record.ai.model_version || "Not available"}</dd>
          <dt>Rubric version</dt><dd>{record.ai.rubric_version || "Not available"}</dd>
          <dt>Assessment source</dt><dd>{record.ai.assessment_source || "Not available"}</dd>
          <dt>AI review status</dt><dd>{record.ai.teacher_review_status || "Not available"}</dd>
          <dt>Assessed at</dt><dd>{record.ai.assessed_at ? date(record.ai.assessed_at) : "Not available"}</dd>
          <dt>Processing duration</dt><dd>{Number.isFinite(record.ai.processing_duration_ms) ? `${record.ai.processing_duration_ms.toFixed(1)} ms` : "Not available"}</dd>
        </>}
      </dl>
    </details>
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
    <section className="visual-recommendation-placeholder">
      <h4>Personalized activity recommendations</h4>
      <p>Recommendations are not available here yet. The actions above are rubric-based suggestions for teacher consideration.</p>
    </section>
  </section>;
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
