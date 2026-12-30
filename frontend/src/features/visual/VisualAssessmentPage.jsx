import React, { useEffect, useRef, useState } from "react";
import { Button, Card, Field } from "../../components";
import { api } from "../../services/api";
import { ArtworkCanvas, Camera, ImageCorrection, validateImage } from "./ArtworkCanvas";
import { activities, scoringPayload } from "./visualAssessment";
import "./visual.css";
import { ActivitySetup, ArtworkHandoff, WorksheetLibrary, WorkspaceBack, workspaceActivities } from "./ActivityWorkspace";
import { TeacherAssessment } from "./TeacherAssessment";
import { CreativityLabHeader, CreativityLabHome, LearnerSelect } from "./CreativityLabHome";
import { AssessmentHistory } from "./AssessmentHistory";
import { CreativityJourney } from "./CreativityJourney";
import { CreativityPathway } from "./CreativityPathway";
import "./c3Responsive.css";
import { useAssessmentArtwork } from "./assessmentPresentation";

const assessmentProcessing = "Processing artwork for AI estimates…";

export function VisualAssessmentPage({ students, student, onStudentChange, loading, error, onRetry, onDashboard }) {
  const [tab, setTab] = useState("activities");
  const learner = { students, student, onStudentChange, loading };
  return <div className="visual-page">
    <header className="visual-heading">
      <div><h1>Creativity Lab</h1><p>Collect artwork, score it independently, and review the AI estimate.</p></div>
      <Field label="Learner">
        <LearnerSelect {...learner} />
      </Field>
    </header>
    {error && <div role="alert" className="alert">{error}<Button variant="quiet" onClick={onRetry}>Retry</Button></div>}
    {loading ? <p role="status">Loading learners…</p> : student ? <StudentVisual key={student.id} studentId={student.id}
      studentName={student.name} learner={learner} onDashboard={onDashboard} tab={tab} setTab={setTab} /> :
      <Card><p>Add a learner on the dashboard to start a visual assessment.</p></Card>}
  </div>;
}

const tabs = [["activities", "Activities"], ["history", "History"], ["journey", "Creativity Journey"]];

function StudentVisual({ studentId, studentName, learner, onDashboard, tab, setTab }) {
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
  const [stage, setStage] = useState("setup");
  const layoutRef = useRef(null);
  const [draft, setDraft] = useState(null);
  const [editorFile, setEditorFile] = useState(null);
  const [editorKey, setEditorKey] = useState(0);
  const [draggingFile, setDraggingFile] = useState(false);
  const [preview, setPreview] = useState("");
  const [artwork, setArtwork] = useState(null);
  const assessmentArtwork = useAssessmentArtwork(studentId, artwork?.id, artwork?.file);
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
  }, [record?.assessmentId, record?.worksheetAvailable, studentId]);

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
  }, [record?.assessmentId, record?.sourceArtworkAvailable, studentId]);

  function selectActivity(id) {
    const current = record?.activityType ?? activity;
    if (workspaceStarted && id !== current && !window.confirm("Switch activities? Unsubmitted artwork and unsaved scores in the current workspace will be discarded.")) return;
    if (id !== current) {
      setRecord(null);
      setStage("setup");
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

  function draftArtwork(file, template = worksheetId, selectedWorksheet = worksheetFile ? worksheetId : "", sourceFile = null, fromDrawing = false) {
    if (draft && !fromDrawing && !window.confirm("Replace the current artwork preview?")) return;
    attemptedSession.current = null;
    setDraft({ file, sourceFile, template, worksheetId: selectedWorksheet, session: window.crypto.randomUUID() });
    setEditorFile(null);
    setError("");
    if (fromDrawing) setStage("handoff");
  }

  function changeMethod(id) {
    if (method === id || ((draft || editorFile || canvasDirty) && !window.confirm("Change artwork input? Unsaved artwork will be discarded."))) return;
    setMethod(id);
    setDraft(null);
    setEditorFile(null);
    setCanvasDirty(false);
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
    if (id === worksheetId) return true;
    if ((draft || editorFile || canvasDirty) && !window.confirm("Change worksheet? Unsaved artwork in this workspace will be discarded.")) return;
    if (id.startsWith("demo-")) {
      setWorksheetId(id); setWorksheetFile(null); setWorksheetTitle("");
      setDraft(null); setEditorFile(null); setCanvasDirty(false); setWorksheetError(""); return true;
    }
    const item = worksheetItems.find((candidate) => candidate.id === id);
    if (!item) return;
    setWorksheetBusy(true); setWorksheetError("");
    try {
      const blob = await api.downloadContent(item.id);
      await validateImage(new File([blob], item.originalFileName || "worksheet", { type: item.contentType }));
      setWorksheetFile(new File([blob], item.originalFileName || "worksheet", { type: item.contentType }));
      setWorksheetId(item.id); setWorksheetTitle(item.title); setDraft(null); setEditorFile(null); setCanvasDirty(false);
      return true;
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
        if (!err.status || err.status >= 500) {
          throw new Error(`${err.message || "The AI assessment could not be confirmed."} A retry first checks for an assessment saved for this artwork.`);
        }
        attemptedSession.current = null;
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

  function openAssessment(item) {
    return run("Opening assessment…", async () => {
      if (workspaceStarted && record?.assessmentId !== item.assessmentId &&
          !window.confirm("Open this assessment? Unsubmitted artwork and unsaved scores in the current workspace will be discarded.")) return;
      const opened = await api.visualAssessment(studentId, item.assessmentId);
      remember(opened);
      setArtwork(opened.artworkAvailable ? { id: opened.assessmentId, file: null } : null);
      setActivity(opened.activityType);
      setStage("setup");
      setMethod("canvas");
      setWorksheetId(activities[opened.activityType].demo || "");
      setWorksheetFile(null);
      setWorksheetTitle("");
      setCanvasDirty(false);
      setDraft(null);
      setEditorFile(null);
      setWorkspaceStarted(true);
      setSelectingActivity(false);
      setTab("activities");
    });
  }

  const isHome = tab === "activities" && selectingActivity;
  const isAssessment = tab === "activities" && !selectingActivity && Boolean(record);
  const visibleTab = isAssessment ? "history" : tab;
  const isHistory = tab === "history";
  const isJourney = tab === "journey";
  const isWorkspace = tab === "activities" && !selectingActivity && !record;
  const childMode = isWorkspace && (stage === "draw" || stage === "handoff");
  const useC3Layout = isHome || isWorkspace || isAssessment || isHistory || isJourney;
  const design = workspaceActivities[activity];
  const blocked = Boolean(busy) || worksheetBusy;

  useEffect(() => {
    if (!isWorkspace && !isAssessment && !isHistory && !isJourney) return;
    if (!isHistory && !isJourney) {
      const titles = layoutRef.current?.querySelectorAll("[data-c3-stage-title]");
      Array.from(titles ?? []).find((title) => !title.closest("[hidden]"))?.focus({ preventScroll: true });
    }
    layoutRef.current?.scrollIntoView({ block: "start" });
  }, [isWorkspace, isAssessment, isHistory, isJourney, stage, record?.assessmentId, record?.reviewStatus]);

  return <div ref={layoutRef} className={useC3Layout ? "c3-layout" : "visual-stack"}>
    {useC3Layout && !childMode && <CreativityLabHeader learner={{ ...learner, onStudentChange: (id) => {
      if (isAssessment) setTab("history");
      learner.onStudentChange(id);
    } }} onDashboard={onDashboard} />}
    <div className={useC3Layout ? "c3-tabs" : "visual-tools"} hidden={childMode} role="tablist" aria-label="Creativity Lab sections">
      {tabs.map(([id, label], index) => <Button key={id} id={`visual-tab-${id}`} role="tab"
        aria-selected={visibleTab === id} aria-controls={`visual-panel-${id}`} tabIndex={visibleTab === id ? 0 : -1}
        variant={visibleTab === id ? "primary" : "secondary"} onClick={() => {
          if (id === "activities" && (isWorkspace || isAssessment)) setSelectingActivity(true);
          setTab(id);
        }}
        onKeyDown={(event) => {
          let next;
          if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
          if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
          if (event.key === "Home") next = 0;
          if (event.key === "End") next = tabs.length - 1;
          if (next === undefined) return;
          event.preventDefault();
          if (tabs[next][0] === "activities" && isAssessment) setSelectingActivity(true);
          setTab(tabs[next][0]);
          document.getElementById(`visual-tab-${tabs[next][0]}`)?.focus();
        }}>{useC3Layout && id === "journey" ? <>
          <span className="c3-desktop-only">{label}</span><span className="c3-phone-only">Journey</span>
        </> : label}</Button>)}
    </div>
    {error && !isAssessment && !isHistory && !(isWorkspace && stage === "teacher" && draft) && <p className="alert" role="alert">{error}</p>}
    {busy && !isAssessment && !isHistory && !(isWorkspace && stage === "teacher" && draft && busy === assessmentProcessing) && <p role="status">{busy}</p>}
    <div role="tabpanel" id="visual-panel-activities" aria-labelledby="visual-tab-activities" hidden={visibleTab !== "activities"}>
    {isHome && <CreativityLabHome studentName={studentName}
      pendingReviews={loading || historyError ? null : history.filter((item) => item.reviewStatus === "pending_review").length}
      activeActivity={workspaceStarted ? record?.activityType ?? activity : null}
      busy={Boolean(busy)} onSelect={selectActivity}
      onHistory={() => setTab("history")} onJourney={() => setTab("journey")} />}
    <div hidden={selectingActivity}>
    {!record && <>
      {stage === "setup" && <ActivitySetup activity={activities[activity]} design={design} studentName={studentName}
        method={method} worksheetFile={worksheetFile} worksheetTitle={worksheetTitle} worksheetError={worksheetError}
        disabled={blocked} onBack={() => setSelectingActivity(true)}
        onMethodChange={changeMethod} onLibrary={() => setStage("library")}
        onStart={() => { setError(""); setStage(method === "canvas" ? "draw" : "teacher"); }} />}
      {stage === "library" && <WorksheetLibrary activity={activities[activity]} design={design}
        items={worksheetItems} busy={worksheetBusy} error={worksheetError}
        onBack={() => setStage("setup")} onSelect={async (id) => { if (await chooseWorksheet(id)) setStage("setup"); }} />}
      {method === "canvas" && <div hidden={stage !== "draw"}>
        <ArtworkCanvas key={`${activity}-${worksheetId}`}
          activity={{ ...activities[activity], worksheetId, worksheetFile }} design={design}
          onPreview={(file, template, worksheet) => draftArtwork(file, template, worksheet, null, true)}
          onDirtyChange={setCanvasDirty} onError={setError} disabled={blocked}
          onBack={() => { setError(""); setStage("setup"); }} />
      </div>}
      {stage === "handoff" && <ArtworkHandoff preview={preview}
        onContinue={() => { setDraft(null); setStage("draw"); }}
        onTeacher={() => setStage("teacher")} />}
      {stage === "teacher" && <section className="c3-container c3-preparation c3-teacher-workspace">
      <WorkspaceBack disabled={blocked} onClick={() => { setError(""); setStage("setup"); }}>Activity setup</WorkspaceBack>
      <h1 data-c3-stage-title tabIndex={-1}>{method === "canvas" ? "Teacher review" : "Add paper artwork"}</h1>
      <p>{studentName} / {activities[activity].name}</p>
      <fieldset className="visual-fieldset" disabled={blocked}>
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
        {method === "camera" && !editorFile && !selectingActivity && tab === "activities" && <Camera key={activity} onCapture={prepareImage} onError={setError} />}
      </fieldset>
      {draft && preview && <form key={draft.session} onSubmit={submit} className="visual-stack">
        <h3>Artwork preview</h3>
        {busy === assessmentProcessing && <div className="c3-inference-status" role="status">
          <strong>{assessmentProcessing}</strong><p>Your artwork will be ready for independent scoring when processing finishes.</p>
        </div>}
        {error && <p className="c3-assessment-error" role="alert">{error}</p>}
        <img className="visual-preview" alt="Artwork ready to submit" src={preview} />
        <Button type="button" variant="quiet" disabled={Boolean(busy)} onClick={() => { setDraft(null); attemptedSession.current = null; if (method === "canvas") setStage("setup"); }}>
          Remove image preview
        </Button>
        <Field label="Activity template ID (optional)">
          <input name="activity_id" maxLength={128} defaultValue={draft.template} readOnly={Boolean(draft.template)} disabled={Boolean(busy)} />
        </Field>
        {draft.worksheetId && <input type="hidden" name="worksheet_id" value={draft.worksheetId} />}
        <Button type="submit" disabled={Boolean(busy) || loading}>{busy ? "Please wait…" : attemptedSession.current === draft.session ? "Check and retry submission" : "Submit artwork"}</Button>
      </form>}
      </section>}
    </>}
    </div>
    </div>
    <div role="tabpanel" id="visual-panel-history" aria-labelledby="visual-tab-history" hidden={visibleTab !== "history"}>
    {record && <div hidden={!isAssessment}>
      <TeacherAssessment key={record.assessmentId} {...{ record, studentName, busy, error }}
        artwork={{ label: "Assessed artwork", available: record.artworkAvailable,
          ...(assessmentArtwork?.assessmentId === record.assessmentId ? assessmentArtwork : null) }}
        worksheet={{ label: record.worksheetTitle ? `Original worksheet · ${record.worksheetTitle}` : "Original worksheet", url: worksheetUrl, error: worksheetLoadError, available: record.worksheetAvailable }}
        original={{ label: "Original image before rotation or cropping", url: sourceArtworkUrl, error: sourceArtworkError, available: record.sourceArtworkAvailable }}
        onSave={saveScores} onHistory={() => { setError(""); setTab("history"); }}
        onRefresh={() => run("Checking assessment?", async () => remember(await api.visualAssessment(studentId, record.assessmentId)))}
        onNewArtwork={() => { setRecord(null); setError(""); setStage("setup"); }} />
    </div>}
    <div hidden={!isHistory}>
      <AssessmentHistory student={learner.student} history={history} loading={loading}
        error={historyError} actionError={isHistory ? error : ""} busy={isHistory ? busy : ""}
        onRetry={() => { setError(""); setReload((n) => n + 1); }}
        onOpen={openAssessment} onJourney={() => { setError(""); setTab("journey"); }} />
    </div>
    </div>
    <div role="tabpanel" id="visual-panel-journey" aria-labelledby="visual-tab-journey" hidden={!isJourney}>
      <CreativityJourney {...{ history, studentName, loading, busy }} active={isJourney} error={historyError}
        onOpen={openAssessment}
        onRefresh={() => { setError(""); setReload((n) => n + 1); }}
        onHistory={() => { setError(""); setTab("history"); }}
        renderPractice={(profile, selected, onProgress) => <CreativityPathway key={selected + ":" + profile.version}
          {...{ profile, studentId, studentName, busy, onProgress }} activity={selected}
          onOpen={openAssessment} onRefresh={() => setReload((n) => n + 1)} />} />
    </div>
  </div>;
}
