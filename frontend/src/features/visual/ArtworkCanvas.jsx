import React, { useEffect, useRef, useState } from "react";
import { Button } from "../../components";

const width = 800;
const height = 560;
export const maxImageBytes = 15 * 1024 * 1024;

export async function validateImage(file) {
  if (!file || !/^image\/(png|jpeg)$/i.test(file.type) || !file.size) throw new Error("Choose a PNG or JPEG image.");
  if (file.size > maxImageBytes) throw new Error("The image must be 15 MiB or smaller.");
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("This image could not be opened."); });
  const pixels = bitmap.width * bitmap.height;
  bitmap.close();
  if (pixels > 40_000_000) throw new Error("The image must contain at most 40 million pixels.");
}

function toPng(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob((blob) =>
    blob ? resolve(new File([blob], "artwork.png", { type: "image/png" })) : reject(new Error("Could not export the artwork.")), "image/png"));
}

export function ArtworkCanvas({ activity, onPreview, disabled, onError }) {
  const base = useRef(null);
  const ink = useRef(null);
  const current = useRef(null);
  const snapshots = useRef([]);
  const change = useRef(0);
  const [hasStrokes, setHasStrokes] = useState(false);
  const [undoCount, setUndoCount] = useState(0);
  const [colour, setColour] = useState("#1774ce");
  const [size, setSize] = useState(12);
  const [eraser, setEraser] = useState(false);
  const [template, setTemplate] = useState("");
  const [templateBusy, setTemplateBusy] = useState(false);

  function clearInk() {
    current.current = null;
    ink.current.getContext("2d").clearRect(0, 0, width, height);
    snapshots.current = [];
    setUndoCount(0);
    setHasStrokes(false);
  }

  function drawBase() {
    const ctx = base.current.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "#23354a";
    ctx.lineWidth = 4;
    if (activity.demo) {
      ctx.beginPath();
      if (activity.demo === "demo-circle") ctx.arc(400, 280, 100, 0, 2 * Math.PI);
      else {
        for (let i = 0; i < 6; i++) {
          const angle = i * Math.PI / 3;
          ctx.moveTo(400 + 104 * Math.cos(angle) + 65, 265 + 104 * Math.sin(angle));
          ctx.arc(400 + 104 * Math.cos(angle), 265 + 104 * Math.sin(angle), 65, 0, 2 * Math.PI);
        }
      }
      ctx.stroke();
    }
  }

  useEffect(() => {
    drawBase();
    return () => { change.current++; };
  }, [activity]);

  function point(event) {
    const rect = ink.current.getBoundingClientRect();
    return [(event.clientX - rect.left) * width / rect.width, (event.clientY - rect.top) * height / rect.height];
  }

  function stroke(from, to) {
    const ctx = ink.current.getContext("2d");
    ctx.globalCompositeOperation = eraser ? "destination-out" : "source-over";
    ctx.strokeStyle = colour;
    ctx.lineWidth = size;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(...from);
    ctx.lineTo(to[0] + (from === to ? 0.01 : 0), to[1]);
    ctx.stroke();
  }

  function start(event) {
    if (disabled || templateBusy || event.button !== 0 || current.current) return;
    const canvas = ink.current;
    snapshots.current.push({ pixels: canvas.getContext("2d").getImageData(0, 0, width, height), hasStrokes });
    if (snapshots.current.length > 12) snapshots.current.shift();
    setUndoCount(snapshots.current.length);
    canvas.setPointerCapture(event.pointerId);
    const at = point(event);
    current.current = { id: event.pointerId, at };
    stroke(at, at);
    setHasStrokes(true);
  }

  async function loadTemplate(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const ticket = ++change.current;
    setTemplateBusy(true);
    try {
      await validateImage(file);
      const bitmap = await createImageBitmap(file);
      try {
        if (ticket !== change.current) return;
        const ctx = base.current.getContext("2d");
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, width, height);
        const ratio = Math.min(width / bitmap.width, height / bitmap.height);
        const w = bitmap.width * ratio, h = bitmap.height * ratio;
        ctx.drawImage(bitmap, (width - w) / 2, (height - h) / 2, w, h);
        clearInk();
        setTemplate("custom");
      } finally { bitmap.close(); }
    } catch (error) { if (ticket === change.current) onError(error.message); }
    finally { if (ticket === change.current) setTemplateBusy(false); }
  }

  async function preview() {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(base.current, 0, 0);
      ctx.drawImage(ink.current, 0, 0);
      onPreview(await toPng(canvas), template === "custom" ? "" : activity.demo ?? "");
    } catch (error) { onError(error.message); }
  }

  return <div className="visual-stack">
    <div className="visual-tools">
      <label>Colour <input type="color" value={colour} onChange={(e) => { setColour(e.target.value); setEraser(false); }} /></label>
      <label>Brush size <input type="range" min="2" max="45" value={size} onChange={(e) => setSize(Number(e.target.value))} /></label>
      <Button variant="secondary" aria-pressed={eraser} onClick={() => setEraser(!eraser)}>Eraser</Button>
      <Button variant="secondary" disabled={!undoCount || templateBusy} onClick={() => {
        const last = snapshots.current.pop();
        ink.current.getContext("2d").putImageData(last.pixels, 0, 0);
        setUndoCount(snapshots.current.length);
        setHasStrokes(last.hasStrokes);
      }}>Undo</Button>
      <Button variant="secondary" disabled={!hasStrokes || templateBusy} onClick={clearInk}>Reset marks</Button>
    </div>
    {activity.demo && <div className="visual-tools">
      <label>Load a worksheet you’re authorized to use <input type="file" accept="image/png,image/jpeg" onChange={loadTemplate} disabled={templateBusy} /></label>
      {template && <Button variant="quiet" onClick={() => { clearInk(); drawBase(); setTemplate(""); }}>Restore demonstration</Button>}
      {!template && <p>Demonstration stimulus. Use an approved worksheet for research collection.</p>}
    </div>}
    <div className="visual-canvas">
      <canvas ref={base} width={width} height={height} aria-hidden="true" />
      <canvas ref={ink} width={width} height={height} aria-label="Drawing area. Upload a completed image if you cannot use the drawing tools."
        onPointerDown={start} onPointerMove={(e) => {
          if (current.current?.id !== e.pointerId) return;
          const at = point(e); stroke(current.current.at, at); current.current.at = at;
        }} onLostPointerCapture={() => { current.current = null; }} />
    </div>
    <Button disabled={!hasStrokes || disabled || templateBusy} onClick={preview}>Preview drawing</Button>
  </div>;
}

export function Camera({ onCapture, onError }) {
  const video = useRef(null);
  const stream = useRef(null);
  const generation = useRef(0);
  const [state, setState] = useState("closed");
  const stop = () => {
    generation.current++;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  };
  useEffect(() => stop, []);

  async function open() {
    if (!navigator.mediaDevices?.getUserMedia) {
      onError("Camera access requires a supported browser and a secure connection. You can upload a photo instead.");
      return;
    }
    const ticket = ++generation.current;
    setState("opening");
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      if (ticket !== generation.current) { media.getTracks().forEach((track) => track.stop()); return; }
      stream.current = media;
      video.current.srcObject = media;
      setState("open");
    } catch {
      if (ticket === generation.current) {
        stop();
        setState("closed");
        onError("Camera access was unavailable. Check browser permission or upload a photo.");
      }
    }
  }
  return <div className="visual-stack">
    {state === "closed" ? <Button variant="secondary" onClick={open}>Open camera</Button> : <>
      <video ref={video} autoPlay playsInline muted className="visual-preview" aria-label="Live camera preview" />
      {state === "opening" && <p role="status">Waiting for camera permission…</p>}
      <div className="visual-tools">
        <Button disabled={state !== "open"} onClick={async () => {
          const source = video.current;
          if (!source.videoWidth) { onError("Wait for the camera preview before taking a photo."); return; }
          const image = document.createElement("canvas");
          image.width = source.videoWidth; image.height = source.videoHeight;
          image.getContext("2d").drawImage(source, 0, 0);
          stop(); setState("closed");
          try { onCapture(await toPng(image)); } catch (error) { onError(error.message); }
        }}>Take photo</Button>
        <Button variant="quiet" onClick={() => { stop(); setState("closed"); }}>Close camera</Button>
      </div>
    </>}
  </div>;
}
