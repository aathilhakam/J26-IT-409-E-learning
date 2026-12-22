import React, { useEffect, useMemo, useState } from "react";
import { api } from "../../services/api";
import { Badge, Button, Card } from "../../components";

function mondayOf(date) {
  const monday = new Date(date);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

function dateInputValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function weekStartFor(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : mondayOf(date);
}

function isInWeek(value, weekStart) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  const end = new Date(weekStart);
  end.setDate(end.getDate() + 7);
  return date >= weekStart && date < end;
}

function percentage(record) {
  return record.maxScore > 0 ? (record.score / record.maxScore) * 100 : 0;
}

function average(records) {
  return records.length
    ? records.reduce((total, record) => total + percentage(record), 0) / records.length
    : null;
}

function formatDate(value, options = { month: "short", day: "numeric", year: "numeric" }) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : new Intl.DateTimeFormat("en", options).format(date);
}

export function WeeklyReviewPage() {
  const [weekStartValue, setWeekStartValue] = useState(() => dateInputValue(mondayOf(new Date())));
  const [students, setStudents] = useState([]);
  const [records, setRecords] = useState([]);
  const [recommendations, setRecommendations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [reportBusy, setReportBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    async function loadReviewData() {
      setLoading(true);
      setError("");
      try {
        const roster = await api.students();
        const learnerData = await Promise.all(roster.map(async (student) => {
          const [studentRecords, studentRecommendations] = await Promise.all([
            api.records(student.id),
            api.recommendations(student.id),
          ]);
          return {
            records: studentRecords.map((record) => ({ ...record, studentId: student.id, studentName: student.name })),
            recommendations: studentRecommendations.map((recommendation) => ({
              ...recommendation,
              studentId: student.id,
              studentName: student.name,
            })),
          };
        }));
        if (!active) return;
        setStudents(roster);
        setRecords(learnerData.flatMap((data) => data.records));
        setRecommendations(learnerData.flatMap((data) => data.recommendations));
      } catch (cause) {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : "Could not load weekly learning data.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void loadReviewData();
    return () => {
      active = false;
    };
  }, []);

  const weekStart = weekStartFor(weekStartValue) ?? mondayOf(new Date());
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 6);
  const previousWeekStart = new Date(weekStart);
  previousWeekStart.setDate(previousWeekStart.getDate() - 7);

  const weeklyRecords = useMemo(
    () => records.filter((record) => isInWeek(record.assessedAt, weekStart)),
    [records, weekStartValue],
  );
  const weeklyRecommendations = useMemo(
    () => recommendations.filter((recommendation) => isInWeek(recommendation.createdAt, weekStart)),
    [recommendations, weekStartValue],
  );
  const learnerSummaries = useMemo(() => students.map((student) => {
    const studentRecords = weeklyRecords.filter((record) => record.studentId === student.id);
    const previousRecords = records.filter((record) =>
      record.studentId === student.id && isInWeek(record.assessedAt, previousWeekStart));
    return {
      student,
      records: studentRecords,
      average: average(studentRecords),
      previousAverage: average(previousRecords),
      areas: new Set(studentRecords.map((record) => record.domain)).size,
    };
  }), [students, weeklyRecords, records, weekStartValue]);
  const areaSummaries = useMemo(() => {
    const areas = new Map();
    weeklyRecords.forEach((record) => {
      const current = areas.get(record.domain) ?? [];
      current.push(record);
      areas.set(record.domain, current);
    });
    return [...areas.entries()]
      .map(([domain, areaRecords]) => ({ domain, count: areaRecords.length, average: average(areaRecords) }))
      .sort((first, second) => first.average - second.average);
  }, [weeklyRecords]);
  const supportLearners = learnerSummaries.filter((summary) => summary.average !== null && summary.average < 60);
  const activeLearners = new Set(weeklyRecords.map((record) => record.studentId)).size;
  const weeklyAverage = average(weeklyRecords);
  const pendingCount = weeklyRecommendations.filter((recommendation) => recommendation.status === "PENDING").length;

  const history = useMemo(() => {
    const weeks = new Map();
    records.forEach((record) => {
      const start = weekStartFor(record.assessedAt);
      if (!start) return;
      const key = dateInputValue(start);
      const entry = weeks.get(key) ?? { start, records: [], recommendations: [] };
      entry.records.push(record);
      weeks.set(key, entry);
    });
    recommendations.forEach((recommendation) => {
      const start = weekStartFor(recommendation.createdAt);
      if (!start) return;
      const key = dateInputValue(start);
      const entry = weeks.get(key) ?? { start, records: [], recommendations: [] };
      entry.recommendations.push(recommendation);
      weeks.set(key, entry);
    });
    return [...weeks.values()].sort((first, second) => second.start - first.start).slice(0, 8);
  }, [records, recommendations]);

  async function handleDownload() {
    setReportBusy(true);
    setError("");
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const report = await api.weeklyReport(dateInputValue(weekStart), timeZone);
      const url = URL.createObjectURL(report);
      const link = document.createElement("a");
      link.href = url;
      link.download = `smartplay-weekly-review-${dateInputValue(weekStart)}.xlsx`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not download the weekly report.");
    } finally {
      setReportBusy(false);
    }
  }

  return (
    <div className="weekly-review-page">
      <header className="weekly-review-heading">
        <div>
          <span className="dashboard-section-kicker">CLASSROOM INSIGHTS</span>
          <h1>Weekly Review</h1>
          <p>Review saved learning records and recommendations for a selected week.</p>
        </div>
        <div className="weekly-review-controls">
          <label htmlFor="weekly-review-week">Week of</label>
          <input
            id="weekly-review-week"
            type="date"
            value={weekStartValue}
            onChange={(event) => {
              const start = weekStartFor(event.target.value);
              if (start) setWeekStartValue(dateInputValue(start));
            }}
          />
          <Button variant="secondary" onClick={() => void handleDownload()} disabled={loading || reportBusy}>
            {reportBusy ? "Preparing workbook…" : "↓ Download Excel report"}
          </Button>
        </div>
      </header>

      <div className="weekly-review-range" aria-live="polite">
        {formatDate(weekStart)} – {formatDate(weekEnd)}
        <span>Dates use your local timezone.</span>
      </div>

      {error && <div className="alert" role="alert">{error}</div>}
      {loading ? (
        <div className="loading-state">Loading your weekly learning data…</div>
      ) : (
        <>
          <section className="weekly-review-stats" aria-label="Weekly overview">
            <ReviewStat label="Learning records" value={weeklyRecords.length} detail="Saved in this week" icon="▤" />
            <ReviewStat label="Active learners" value={`${activeLearners} / ${students.length}`} detail="With a record this week" icon="♧" />
            <ReviewStat label="Average score" value={weeklyAverage === null ? "—" : `${weeklyAverage.toFixed(0)}%`} detail={weeklyAverage === null ? "No scores in this week" : "Across this week's records"} icon="↗" />
            <ReviewStat label="Pending recommendations" value={pendingCount} detail={`${weeklyRecommendations.length} generated this week`} icon="✧" />
          </section>

          <div className="weekly-review-grid">
            <Card as="section" className="weekly-review-card">
              <ReviewSectionHeading title="Student learning summary" detail="Progress comes from records dated within the selected week." />
              {learnerSummaries.length ? (
                <div className="weekly-review-table-wrap">
                  <table className="weekly-review-table">
                    <thead><tr><th>Student</th><th>Records</th><th>Areas</th><th>Weekly average</th><th>vs previous week</th></tr></thead>
                    <tbody>
                      {learnerSummaries.map(({ student, records: studentRecords, average: studentAverage, previousAverage, areas }) => {
                        const change = studentAverage === null || previousAverage === null ? null : studentAverage - previousAverage;
                        return (
                          <tr key={student.id}>
                            <th scope="row">{student.name}</th>
                            <td>{studentRecords.length}</td>
                            <td>{areas}</td>
                            <td>{studentAverage === null ? "No activity" : `${studentAverage.toFixed(0)}%`}</td>
                            <td>{change === null ? "—" : `${change > 0 ? "+" : ""}${change.toFixed(0)} pts`}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : <ReviewEmpty message="No learners are in this teacher's roster yet." />}
            </Card>

            <Card as="section" className="weekly-review-card">
              <ReviewSectionHeading title="Learning-area performance" detail="Averages are calculated from this week's saved assessment records." />
              {areaSummaries.length ? (
                <div className="weekly-area-list">
                  {areaSummaries.map((area) => (
                    <div className="weekly-area-row" key={area.domain}>
                      <div><strong>{area.domain}</strong><span>{area.average.toFixed(0)}% · {area.count} {area.count === 1 ? "record" : "records"}</span></div>
                      <div className="weekly-area-track"><span style={{ width: `${Math.min(100, Math.max(0, area.average))}%` }} /></div>
                    </div>
                  ))}
                </div>
              ) : <ReviewEmpty message="No learning-area scores were recorded in this week." />}
            </Card>

            <Card as="section" className="weekly-review-card">
              <ReviewSectionHeading title="Learners needing additional support" detail="Based on the existing 60% support threshold and records in this week." />
              {supportLearners.length ? (
                <ul className="weekly-support-list">
                  {supportLearners.map(({ student, average: studentAverage, records: studentRecords }) => (
                    <li key={student.id}>
                      <div><strong>{student.name}</strong><span>{studentRecords.length} records this week</span></div>
                      <Badge tone="pending">{studentAverage.toFixed(0)}% average</Badge>
                    </li>
                  ))}
                </ul>
              ) : <ReviewEmpty message="No learners with weekly records are below the 60% support threshold." />}
            </Card>

            <Card as="section" className="weekly-review-card weekly-review-recommendations">
              <ReviewSectionHeading title="Generated recommendations" detail="Existing score-based suggestions and their current teacher-review status." />
              {weeklyRecommendations.length ? (
                <div className="weekly-recommendation-list">
                  {weeklyRecommendations.map((recommendation) => (
                    <article className="weekly-recommendation" key={recommendation.id}>
                      <div className="weekly-recommendation-top">
                        <div><strong>{recommendation.activityTitle}</strong><span>{recommendation.studentName} · {recommendation.domain}</span></div>
                        <Badge tone={recommendation.status.toLowerCase()}>{recommendation.status}</Badge>
                      </div>
                      <p>{recommendation.description}</p>
                      <small>Generated {formatDate(recommendation.createdAt)}</small>
                    </article>
                  ))}
                </div>
              ) : <ReviewEmpty message="No recommendations were generated in this week. Nothing has been added or invented for this report." />}
            </Card>

            <Card as="section" className="weekly-review-card weekly-review-history">
              <ReviewSectionHeading title="Weekly activity history" detail="Weeks are reconstructed from dated records and recommendations; no snapshots are stored." />
              {history.length ? (
                <div className="weekly-history-list">
                  {history.map((entry) => (
                    <button
                      type="button"
                      className={`weekly-history-row ${dateInputValue(entry.start) === dateInputValue(weekStart) ? "selected" : ""}`}
                      key={dateInputValue(entry.start)}
                      onClick={() => setWeekStartValue(dateInputValue(entry.start))}
                    >
                      <span>{formatDate(entry.start)} – {formatDate(new Date(entry.start.getTime() + 6 * 86400000))}</span>
                      <span>{entry.records.length} {entry.records.length === 1 ? "record" : "records"}</span>
                      <span>{entry.recommendations.length} {entry.recommendations.length === 1 ? "suggestion" : "suggestions"}</span>
                      <span className="weekly-history-average">{average(entry.records) === null ? "—" : `${average(entry.records).toFixed(0)}%`}</span>
                    </button>
                  ))}
                </div>
              ) : <ReviewEmpty message="Weekly activity history will appear after learning records or recommendations are saved." />}
            </Card>
          </div>
          <p className="weekly-review-disclaimer">
            Reports include only records and recommendations returned for your authenticated teacher account. The application stores learning activity, not finalized weekly review snapshots.
          </p>
        </>
      )}
    </div>
  );
}

function ReviewStat({ label, value, detail, icon }) {
  return (
    <Card className="weekly-review-stat">
      <div className="weekly-review-stat-top"><span>{label}</span><span aria-hidden="true">{icon}</span></div>
      <strong>{value}</strong>
      <small>{detail}</small>
    </Card>
  );
}

function ReviewSectionHeading({ title, detail }) {
  return <div className="weekly-review-section-heading"><h2>{title}</h2><p>{detail}</p></div>;
}

function ReviewEmpty({ message }) {
  return <div className="weekly-review-empty"><span aria-hidden="true">▤</span><p>{message}</p></div>;
}
