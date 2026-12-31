import React, { useEffect, useState } from "react";
import { api } from "../../services/api";
import { Button, Card } from "../../components";

async function readAnswerSheet(file, marksPerQuestion) {
  const text = (await file.text()).replace(/^\uFEFF/, "");
  const rows = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (rows.length < 2) {
    throw new Error("The answer sheet must include a header and at least one answer row.");
  }

  const header = rows[0].split(",").map((value) => value.trim().toLowerCase().replace(/[ _-]/g, ""));
  const numberColumn = header.findIndex((value) => ["questionnumber", "question", "number"].includes(value));
  const answerColumn = header.findIndex((value) => ["correctoption", "correctanswer", "answer"].includes(value));
  if (numberColumn < 0 || answerColumn < 0) {
    throw new Error("CSV headers must include questionNumber and correctOption.");
  }

  const questions = rows.slice(1).map((line, index) => {
    const cells = line.split(",").map((value) => value.trim());
    const questionNumber = Number(cells[numberColumn]);
    const rawOption = (cells[answerColumn] || "").toUpperCase();
    const correctOption = /^[1-4]$/.test(rawOption)
      ? String.fromCharCode(64 + Number(rawOption))
      : rawOption;
    if (!Number.isInteger(questionNumber) || questionNumber < 1) {
      throw new Error(`Answer sheet row ${index + 2} needs a positive question number.`);
    }
    if (!["A", "B", "C", "D"].includes(correctOption)) {
      throw new Error(`Answer sheet row ${index + 2} must have answer A, B, C, or D.`);
    }
    return { questionNumber, correctOption, marks: marksPerQuestion };
  }).sort((left, right) => left.questionNumber - right.questionNumber);

  if (questions.some((question, index) => question.questionNumber !== index + 1)) {
    throw new Error("Question numbers in the answer sheet must be unique and run from 1 upward.");
  }
  return questions;
}

export function ExaminationsPage({ onViewScannedPapers }) {
  const [examinations, setExaminations] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [submissions, setSubmissions] = useState([]);
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState(null);
  const selected = examinations.find((exam) => exam.id === selectedId);

  async function loadExaminations(preferredId = "") {
    setBusy(true); setError("");
    try {
      const list = await api.examinations();
      setExaminations(list);
      const nextId = preferredId || (list.some((exam) => exam.id === selectedId) ? selectedId : list[0]?.id || "");
      setSelectedId(nextId);
      setSubmissions(nextId ? await api.examSubmissions(nextId) : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load examinations.");
    } finally { setBusy(false); }
  }

  useEffect(() => { void loadExaminations(); }, []);
  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url); }, [preview]);

  async function chooseExam(id) {
    setSelectedId(id); setSubmissions([]); setError("");
    if (!id) return;
    try { setSubmissions(await api.examSubmissions(id)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load student papers."); }
  }

  async function createFromKey(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const data = new FormData(formElement);
    setSaving(true); setError(""); setNotice("");
    try {
      const title = String(data.get("title") || "").trim();
      const subject = String(data.get("subject") || "").trim();
      const marksPerQuestion = Number(data.get("marksPerQuestion"));
      const questionPaper = data.get("questionPaper");
      const answerSheet = data.get("answerSheet");
      if (!(questionPaper instanceof File) || !questionPaper.size) throw new Error("Choose the question paper PDF.");
      if (!(answerSheet instanceof File) || !answerSheet.size) throw new Error("Choose the CSV answer sheet.");
      if (!Number.isFinite(marksPerQuestion) || marksPerQuestion <= 0) throw new Error("Marks per question must be greater than zero.");
      const answerSheetName = answerSheet.name.toLowerCase();
      const isExcel = answerSheetName.endsWith(".xlsx");
      if (!isExcel && !answerSheetName.endsWith(".csv")) {
        throw new Error("Choose a CSV or Excel .xlsx answer sheet.");
      }
      const questions = isExcel ? null : await readAnswerSheet(answerSheet, marksPerQuestion);

      const paperForm = new FormData();
      paperForm.append("title", `${title} question paper`);
      paperForm.append("category", "Worksheet");
      paperForm.append("description", `Question paper for ${title}`);
      paperForm.append("file", questionPaper);
      const asset = await api.uploadContent(paperForm);
      let exam;
      try {
        if (isExcel) {
          const answerForm = new FormData();
          answerForm.append("title", title);
          answerForm.append("subject", subject);
          answerForm.append("marksPerQuestion", String(marksPerQuestion));
          answerForm.append("questionPaperAssetId", asset.id);
          answerForm.append("questionPaperFileName", questionPaper.name);
          answerForm.append("file", answerSheet);
          exam = await api.createExamFromAnswerSheet(answerForm);
        } else {
          exam = await api.createExamination({
            title,
            subject,
            questions,
            questionPaperAssetId: asset.id,
            questionPaperFileName: questionPaper.name,
          });
        }
      } catch (cause) {
        await api.deleteContent(asset.id).catch(() => {});
        throw cause;
      }
      formElement.reset();
      setNotice(`Saved ${exam.questions.length} answers and the question paper. Student papers will be scanned against this key.`);
      await loadExaminations(exam.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the examination."); }
    finally { setSaving(false); }
  }

  async function uploadAndMark(event) {
    event.preventDefault();
    if (!selectedId) return;
    const formElement = event.currentTarget;
    const files = formElement.elements.files.files;
    if (!files?.length) return;
    const form = new FormData();
    Array.from(files).forEach((file) => form.append("files", file));
    setSaving(true); setError(""); setNotice("");
    try {
      const result = await api.autoMarkSubmissions(selectedId, form);
      setSubmissions((current) => [...result, ...current]);
      formElement.reset();
      const marked = result.filter((item) => item.status === "CONFIRMED").length;
      const needsHelp = result.length - marked;
      const unknownIndexCount = result.filter((item) =>
        item.recognitionError?.includes("No student was found with index number")
      ).length;
      if (unknownIndexCount) {
        setError(`${unknownIndexCount} scanned paper${unknownIndexCount === 1 ? " has" : "s have"} an index number that is not in your student database. No marks were assigned to those papers; check the index shown on each paper.`);
      }
      setNotice(`${marked} paper${marked === 1 ? "" : "s"} read and marked automatically.${needsHelp ? ` ${needsHelp} need scan or index review; see each paper for details.` : ""}`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not scan the student papers."); }
    finally { setSaving(false); }
  }

  async function openQuestionPaper(exam) {
    if (!exam?.questionPaperAssetId) return;
    setError("");
    try {
      const blob = await api.downloadContent(exam.questionPaperAssetId);
      setPreview({ name: exam.questionPaperFileName || "Question paper", url: URL.createObjectURL(blob), contentType: blob.type });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not open the question paper."); }
  }

  return <section className="exams-page">
    <header className="exams-heading"><div><span className="exams-kicker">ASSESSMENT WORKSPACE</span><h1>Examinations</h1><p>Upload the question paper and teacher answer sheet once. SmartPlay reads student underlines, matches index numbers, and records marks for each paper.</p></div></header>
    {error && <div className="alert" role="alert">{error}<Button variant="quiet" onClick={() => setError("")} aria-label="Dismiss error">×</Button></div>}
    {notice && <div className="exams-notice" role="status">{notice}</div>}
    <div className="exams-grid">
      <Card as="section" className="exam-create-card">
        <div className="exam-section-heading"><div><span className="exams-kicker">STEP 1 · TEACHER SETUP</span><h2>Upload question paper and answer sheet</h2></div></div>
        <form className="exam-form" onSubmit={createFromKey}>
          <label>Examination title<input name="title" required maxLength="120" placeholder="e.g. Grade 1 Mathematics" /></label>
          <label>Learning area / subject<select name="subject" required defaultValue=""><option value="" disabled>Select a learning area</option><option value="Literacy">Literacy</option><option value="Numeracy">Numeracy</option><option value="Creativity">Creativity</option><option value="Motor Skills">Motor Skills</option><option value="Critical Thinking">Critical Thinking</option></select></label>
          <label>Marks for each question<input name="marksPerQuestion" type="number" min="0.1" step="0.1" defaultValue="4" required /></label>
          <label>Question paper PDF<input name="questionPaper" type="file" accept="application/pdf,.pdf" required /></label>
          <label>Teacher answer sheet CSV or Excel<input name="answerSheet" type="file" accept="text/csv,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.xlsx" required /></label>
          <p className="exam-muted">Use columns for question number and correct option. Options may be A–D or 1–4 (1=A, 2=B, 3=C, 4=D). Choose the marks above; that value is used for every question. Student scans must use the current two-page SmartPlay answer-sheet layout.</p>
          <Button type="submit" disabled={saving}>{saving ? "Saving examination…" : "Save question paper and answer key"}</Button>
        </form>
      </Card>
      <Card as="section" className="exam-work-card">
        <div className="exam-section-heading"><div><span className="exams-kicker">STEP 2 · STUDENT PAPERS</span><h2>Batch scan and mark</h2></div></div>
        {busy ? <p className="exam-muted">Loading examinations…</p> : examinations.length === 0 ? <p className="exam-muted">Upload the question paper and answer key first.</p> : <>
          <label className="exam-select-label">Choose examination<select value={selectedId} onChange={(event) => void chooseExam(event.target.value)}>{examinations.map((exam) => <option key={exam.id} value={exam.id}>{exam.title} · {exam.subject}</option>)}</select></label>
          <div className="exam-key-summary"><strong>Saved key:</strong> {selected?.questions?.map((question) => `Q${question.questionNumber} ${question.correctOption}`).join(" · ")} <span>({selected?.questions?.length || 0} questions)</span>{selected?.questionPaperAssetId && <Button variant="secondary" size="small" onClick={() => void openQuestionPaper(selected)}>View question paper</Button>}</div>
          <form className="exam-upload-form" onSubmit={uploadAndMark}><label>Student answer-sheet PDFs<input name="files" type="file" accept="application/pdf,.pdf" multiple required /></label><p>Upload up to 50 two-page PDFs. Each paper must use the same subject layout and show the learner’s roster index on page one.</p><Button type="submit" disabled={saving}>{saving ? "Scanning and marking…" : "Scan and mark papers"}</Button></form>
          <div className="exam-submission-heading"><h3>Scanned papers</h3><span>{submissions.length}</span></div>
          <Button type="button" variant="secondary" onClick={() => onViewScannedPapers?.(selectedId)}>Open scanned papers</Button>
        </>}
      </Card>
    </div>
    {preview && <div className="exam-preview-backdrop exam-preview-backdrop-drawer" role="presentation" onClick={() => setPreview(null)}><section className="exam-preview-dialog exam-preview-drawer" role="dialog" aria-modal="true" aria-label={`Paper: ${preview.name}`} onClick={(event) => event.stopPropagation()}><div><strong>{preview.name}</strong><Button variant="quiet" onClick={() => setPreview(null)} aria-label="Close paper">×</Button></div>{preview.contentType === "application/pdf" ? <iframe src={preview.url} title={preview.name} /> : <img src={preview.url} alt={`Uploaded paper ${preview.name}`} />}</section></div>}
  </section>;
}
