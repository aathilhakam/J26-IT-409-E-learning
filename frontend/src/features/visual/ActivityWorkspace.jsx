import React, { useEffect, useState } from "react";
import { Button } from "../../components";
import bloom from "./home-assets/bloom.svg";
import chevron from "./home-assets/chevron.svg";
import arrow from "./home-assets/suggestion-arrow.svg";
import reviewArrow from "./home-assets/review-arrow.svg";
import "./activityWorkspace.css";

const assets = import.meta.glob("./workspace-assets/*.svg", { eager: true, import: "default", query: "?url" });

export const workspaceActivities = {
  creative_coloring: {
    prompt: "Colour the butterfly your way.",
    customPrompt: "Colour the picture your way.",
    worksheet: "Butterfly",
    template: assets["./workspace-assets/butterfly.svg"],
  },
  picture_completion: {
    prompt: "What can your circle become?",
    customPrompt: "What can your picture become?",
    worksheet: "Single circle",
    template: assets["./workspace-assets/circle.svg"],
  },
  creative_drawing: { prompt: "Draw anything you like.", worksheet: "Blank page", experimental: true },
};

const methods = [
  { id: "canvas", label: "Draw on screen", action: "Start drawing", icon: "draw" },
  { id: "upload", label: "Upload artwork", action: "Upload artwork", icon: "upload" },
  { id: "camera", label: "Take a photo", action: "Take a photo", icon: "camera" },
];

export function WorkspaceIcon({ name, className }) {
  const src = { bloom, arrow, chevron, "review-arrow": reviewArrow }[name] ?? assets[`./workspace-assets/${name}.svg`];
  return <img className={className} src={src} alt="" draggable="false" />;
}

export function WorkspaceAction({ children, icon = "arrow", secondary = false, className = "", ...props }) {
  return <Button variant="quiet" className={`c3-workspace-action ${secondary ? "c3-action-secondary" : ""} ${className}`} {...props}>
    {children}<span className="c3-workspace-action-icon"><WorkspaceIcon name={icon} /></span>
  </Button>;
}

export function WorkspaceBack({ children, ...props }) {
  return <Button variant="quiet" className="c3-workspace-back" {...props}>
    <WorkspaceIcon name="back" />{children}
  </Button>;
}

function WorksheetPreview({ activity, file, title }) {
  const [uploaded, setUploaded] = useState(null);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setUploaded({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const src = file ? (uploaded?.file === file ? uploaded.url : null) : activity.template;
  return <div className="c3-worksheet-preview">
    {src && <img src={src} alt={file ? title || "Selected worksheet" : activity.worksheet} />}
  </div>;
}

export function ActivitySetup({
  activity, design, studentName, method, worksheetFile, worksheetTitle, worksheetError,
  disabled, onBack, onMethodChange, onLibrary, onStart,
}) {
  return <section className="c3-container c3-preparation">
    <WorkspaceBack disabled={disabled} onClick={onBack}>All activities</WorkspaceBack>
    <div className="c3-setup-title">
      <h1 data-c3-stage-title tabIndex={-1}>{activity.name}</h1>
      {design.experimental && <span className="c3-experimental" title={activity.note}>Experimental</span>}
    </div>
    <div className="c3-setup-grid">
      <figure className="c3-worksheet-panel">
        <WorksheetPreview activity={design} file={worksheetFile} title={worksheetTitle} />
        <figcaption>{worksheetFile ? worksheetTitle : <>{design.worksheet}{design.template && " · Demo worksheet"}</>}</figcaption>
      </figure>
      <div className="c3-setup-controls">
        <h2>How will {studentName} take part?</h2>
        <div className="c3-input-methods" role="group" aria-label="Artwork input">
          {methods.map(({ id, label, icon }) => <Button key={id} variant="quiet" aria-pressed={method === id}
            disabled={disabled} onClick={() => onMethodChange(id)}>
            <WorkspaceIcon name={icon} />{label}
            <span className="c3-method-indicator" aria-hidden="true">{method === id && <WorkspaceIcon name="choice-check" />}</span>
          </Button>)}
        </div>
        <div className="c3-worksheet-controls">
          {design.template ? <>
            <p>Worksheet</p>
            <WorkspaceAction secondary icon="chevron" disabled={disabled} onClick={onLibrary}>Choose from library</WorkspaceAction>
            <p className="c3-worksheet-note">{worksheetFile ? "Research approval is not recorded in this library." : "Demo worksheets are for practice only."}</p>
          </> : <p>Free drawing starts with a blank page.</p>}
          {worksheetError && <p role="alert">{worksheetError}</p>}
        </div>
        <WorkspaceAction disabled={disabled} onClick={onStart}>{methods.find(({ id }) => id === method).action}</WorkspaceAction>
      </div>
    </div>
  </section>;
}

export function WorksheetLibrary({ activity, design, items, busy, error, onBack, onSelect }) {
  return <section className="c3-container c3-preparation c3-library">
    <WorkspaceBack disabled={busy} onClick={onBack}>Activity setup</WorkspaceBack>
    <h1 data-c3-stage-title tabIndex={-1}>Choose a worksheet</h1>
    <p>{activity.name}　/　Practice materials</p>
    <div className="c3-library-grid">
      <div className="c3-worksheet-panel">
        <WorksheetPreview activity={design} />
        <div className="c3-library-demo">
          <strong>{design.worksheet}</strong>
          <WorkspaceAction disabled={busy} onClick={() => onSelect(activity.demo)}>Use for demo</WorkspaceAction>
        </div>
      </div>
      <div className="c3-library-saved">
        <h2>Your worksheets</h2>
        {error && <p role="alert">{error}</p>}
        {busy ? <p role="status">Loading worksheet…</p> : items.length ? (
          <ul>
            {items.map(({ id, title }) => <li key={id}><WorkspaceAction secondary onClick={() => onSelect(id)}>{title}</WorkspaceAction></li>)}
          </ul>
        ) : !error && <p>No saved worksheets for this activity yet.</p>}
        <p className="c3-library-guidance">Use separately approved materials for research. To add a PNG or JPEG, open <a href="/dashboard/content" target="_blank" rel="noreferrer">Upload &amp; Content Management</a>.</p>
      </div>
    </div>
  </section>;
}

export function ArtworkHandoff({ preview, onContinue, onTeacher }) {
  return <section className="c3-handoff">
    <WorkspaceIcon name="bloom" className="c3-handoff-bloom" />
    <h1 data-c3-stage-title tabIndex={-1}>You made it!</h1>
    <p>Show your picture to your teacher.</p>
    <div className="c3-handoff-picture">
      {preview ? <img src={preview} alt="Your finished artwork" /> : <p role="status">Preparing your picture…</p>}
    </div>
    <div className="c3-handoff-actions">
      <WorkspaceAction secondary icon="keep-drawing" onClick={onContinue}>Keep drawing</WorkspaceAction>
      <WorkspaceAction disabled={!preview} onClick={onTeacher}>Teacher review</WorkspaceAction>
    </div>
  </section>;
}
