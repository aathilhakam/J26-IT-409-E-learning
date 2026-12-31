import React, { useEffect, useState } from "react";
import { api } from "../../services/api";
import { Button, Card } from "../../components";

export function ScannedPapersPage({ examinationId, onBack }) {
  const [examination, setExamination] = useState(null);
  const [submissions, setSubmissions] = useState([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(null);
  const [deletingId, setDeletingId] = useState("");

  useEffect(() => {
    let active = true;
    setBusy(true);
    Promise.all([api.examinations(), api.examSubmissions(examinationId)])
      .then(([examinations, papers]) => {
        if (!active) return;
        setExamination(examinations.find((item) => item.id === examinationId) || null);
        setSubmissions(papers);
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : "Could not load scanned papers.");
      })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [examinationId]);

  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url); }, [preview]);

  async function openPaper(submission) {
    setError("");
    try {
      const blob = await api.examOriginal(examinationId, submission.id);
      const viewablePdf = blob.type === "application/pdf" ? blob : new Blob([blob], { type: "application/pdf" });
      setPreview({ submissionId: submission.id, name: submission.originalFileName, url: URL.createObjectURL(viewablePdf) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open this student paper.");
    }
  }

  async function deletePaper(submission) {
    const hasMarks = submission.status === "CONFIRMED";
    const message = hasMarks
      ? `Delete ${submission.originalFileName}? Its saved marks and learning record will also be removed.`
      : `Delete ${submission.originalFileName}? This will remove the uploaded paper.`;
    if (!window.confirm(message)) return;

    setDeletingId(submission.id);
    setError("");
    try {
      await api.deleteExamSubmission(examinationId, submission.id);
      setSubmissions((current) => current.filter((item) => item.id !== submission.id));
      if (preview?.submissionId === submission.id) setPreview(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete this student paper.");
    } finally {
      setDeletingId("");
    }
  }

  return <section className="exams-page">
    <header className="exams-heading">
      <div>
        <span className="exams-kicker">STUDENT PAPER RECORDS</span>
        <h1>Scanned papers</h1>
        <p>Review the student papers uploaded for this examination.</p>
      </div>
      <Button type="button" variant="secondary" onClick={onBack}>Back to examinations</Button>
    </header>
    {error && <div className="alert" role="alert">{error}<Button variant="quiet" onClick={() => setError("")} aria-label="Dismiss error">×</Button></div>}
    <Card as="section" className="exam-work-card">
      <div className="exam-section-heading"><div><span className="exams-kicker">EXAMINATION</span><h2>{examination?.subject || "Subject"}</h2><p className="exam-muted">{examination?.title || "Examination title"}</p></div><span className="exam-count">{submissions.length} papers</span></div>
      {busy ? <p className="exam-muted">Loading student papers…</p> : !examination ? <p className="exam-muted">This examination could not be found.</p> : submissions.length === 0 ? <p className="exam-muted">No student papers uploaded yet.</p> : <div className="exam-submission-list">{submissions.map((submission) => <article className="exam-submission" key={submission.id}>
        <div className="exam-submission-top"><div><strong>{submission.originalFileName}</strong><span>{new Date(submission.uploadedAt).toLocaleString()}</span></div><span className={`exam-status ${submission.status === "CONFIRMED" ? "confirmed" : "pending"}`}>{submission.status === "CONFIRMED" ? "Auto-marked" : "Needs scan review"}</span></div>
        <div className="exam-submission-actions"><Button variant="secondary" size="small" onClick={() => void openPaper(submission)}>View paper</Button><Button variant="reject" size="small" disabled={deletingId === submission.id} onClick={() => void deletePaper(submission)}>{deletingId === submission.id ? "Deleting…" : "Delete paper"}</Button></div>
        {submission.status === "CONFIRMED" ? <div className="exam-result">{submission.studentIndexNumber} · {submission.score} / {submission.maxScore} ({submission.percentage}%) · {submission.correctCount} correct, {submission.incorrectCount} incorrect, {submission.unansweredCount} unanswered</div> : <div className="exam-scan-error">{submission.recognitionError || "The paper could not be read. Upload a clearer full-page scan."}</div>}
      </article>)}</div>}
    </Card>
    {preview && <div className="exam-preview-backdrop exam-preview-backdrop-drawer" role="presentation" onClick={() => setPreview(null)}><section className="exam-preview-dialog exam-preview-drawer" role="dialog" aria-modal="true" aria-label={`Paper: ${preview.name}`} onClick={(event) => event.stopPropagation()}><div><strong>{preview.name}</strong><Button variant="quiet" onClick={() => setPreview(null)} aria-label="Close paper">×</Button></div><iframe src={preview.url} title={preview.name} /></section></div>}
  </section>;
}
