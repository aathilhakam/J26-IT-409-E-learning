import React from "react";
import { Avatar, Button } from "../../components";
import { activities } from "./visualAssessment";
import "./creativityLab.css";

const artwork = import.meta.glob("./home-assets/*.svg", { eager: true, import: "default", query: "?url" });
const asset = (name) => artwork[`./home-assets/${name}.svg`];

const cards = [
  { id: "creative_coloring", art: "colouring", description: "Colour a picture your way." },
  { id: "picture_completion", art: "completion", description: "Turn a circle into your own idea.", lightArrow: true },
  { id: "creative_drawing", art: "drawing", description: "Start with a blank page.", supplementary: true },
];

function Artwork({ name, phone, className }) {
  return phone ? (
    <picture className={className}>
      <source media="(max-width: 767px)" srcSet={asset(phone)} />
      <img src={asset(name)} alt="" />
    </picture>
  ) : <img className={className} src={asset(name)} alt="" />;
}

export function LearnerSelect({ students, student, onStudentChange, loading, styled = false }) {
  const control = (
    <select aria-label="Learner" value={student?.id ?? ""} onChange={(event) => onStudentChange(event.target.value)}
      disabled={loading || !students.length}>
      {!student && <option value="">Select a learner</option>}
      {students.map(({ id, name, grade }) => <option key={id} value={id}>{name}{grade ? ` • ${grade}` : ""}</option>)}
    </select>
  );
  if (!styled) return control;

  return (
    <div className="c3-learner">
      <Avatar className="c3-learner-avatar" label={student.name.slice(0, 1).toUpperCase()} aria-hidden="true" />
      <span className="c3-learner-name" aria-hidden="true">{student.name}<span className="c3-learner-grade">{student.grade && ` • ${student.grade}`}</span></span>
      <Artwork className="c3-chevron" name="chevron" phone="chevron-phone" />
      {control}
    </div>
  );
}

export function CreativityLabHeader({ learner, onDashboard }) {
  return (
    <header className="c3-header">
      <div className="c3-header-inner">
        <a href="/dashboard" className="c3-brand" aria-label="SmartPlay dashboard" onClick={(event) => {
          if (!onDashboard || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onDashboard();
        }}>
          <Artwork name="bloom" />
          SmartPlay
        </a>
        <LearnerSelect {...learner} styled />
      </div>
    </header>
  );
}

function ActivityCard({ card, activeActivity, busy, onSelect }) {
  const { id, art, description, lightArrow, supplementary } = card;
  const { name, note } = activities[id];
  const [lead, ...rest] = name.split(" ");

  return (
    <li className="c3-activity-item">
      <Button variant="quiet" className={`c3-activity c3-activity-${art}`} disabled={busy} onClick={() => onSelect(id)}
        aria-label={`${activeActivity === id ? "Continue" : "Start"} ${name}`} aria-describedby={supplementary ? "c3-supplementary" : undefined}>
        <Artwork name={`${art}-pattern`} className="c3-pattern" />
        <span className="c3-sticker">
          <Artwork name={`${art}-sticker`} className="c3-sticker-backing" />
          <Artwork name={art} phone={`${art}-phone`} className="c3-sticker-icon" />
        </span>
        <span className="c3-card-title">{lead}<span>{rest.join(" ")}</span></span>
        <span className="c3-card-description">{description}</span>
        <span className="c3-card-arrow"><Artwork name="open-arrow" phone={lightArrow ? "open-arrow-phone-light" : "open-arrow-phone"} /></span>
      </Button>
      {supplementary && <p className="c3-supplementary" id="c3-supplementary">
        <span className="c3-desktop-only">Supplementary activity</span>
        <span className="c3-phone-only">Drawing is supplementary.</span>
        <span className="sr-only"> {note}</span>
      </p>}
    </li>
  );
}

export function CreativityLabHome({ studentName, pendingReviews, activeActivity, busy, onSelect, onHistory, onJourney }) {
  const reviewLabel = pendingReviews == null ? "Assessment history" :
    `${pendingReviews} pending ${pendingReviews === 1 ? "review" : "reviews"}`;

  return (
    <section className="c3-home c3-container" aria-labelledby="c3-title">
      <div className="c3-intro">
        <h1 id="c3-title">Creativity <span className="c3-title-accent">Lab<Artwork name="underline" className="c3-underline" /></span>
          <Artwork name="sparkles" className="c3-sparkles" />
        </h1>
        <p>Choose an activity for {studentName}.</p>
      </div>
      <Button variant="quiet" className="c3-pill c3-review" onClick={onHistory}>{reviewLabel}
        <span className="c3-pill-arrow"><Artwork name="review-arrow" /></span>
      </Button>
      <ul className="c3-activities">
        {cards.map((card) => <ActivityCard key={card.id} {...{ card, activeActivity, busy, onSelect }} />)}
      </ul>
      <aside className="c3-suggestion" aria-label="Personalized practice">
        <Artwork name="bloom" className="c3-suggestion-bloom" />
        <div>
          <h2>Next for {studentName}</h2>
          <p>Explore personalized practice in Creativity Journey.</p>
        </div>
        <Button variant="quiet" className="c3-pill c3-suggestion-action" onClick={onJourney}>View suggestion
          <span className="c3-pill-arrow"><Artwork name="suggestion-arrow" /></span>
        </Button>
      </aside>
    </section>
  );
}
