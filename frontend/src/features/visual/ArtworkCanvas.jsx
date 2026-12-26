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

function toPng(canvas, name = "artwork.png") {
  return new Promise((resolve, reject) => canvas.toBlob((blob) =>
    blob ? resolve(new File([blob], name, { type: "image/png" })) : reject(new Error("Could not export the artwork.")), "image/png"));
}

const palette = [
  ["Red", "#e53935"], ["Orange", "#f57c00"], ["Yellow", "#fbc02d"], ["Green", "#43a047"],
  ["Turquoise", "#00acc1"], ["Blue", "#1e88e5"], ["Purple", "#5e35b1"], ["Violet", "#8e24aa"],
  ["Pink", "#ec407a"], ["Brown", "#6d4c41"], ["Black", "#263238"], ["White", "#ffffff"],
];
const maxHistory = 15;

export function ArtworkCanvas({ activity, onPreview, onDirtyChange, disabled, onError }) {
  const base = useRef(null);
  const ink = useRef(null);
  const current = useRef(null);
  const undoStack = useRef([]);
  const redoStack = useRef([]);
  const [hasStrokes, setHasStrokes] = useState(false);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  const [colour, setColour] = useState("#1e88e5");
  const [size, setSize] = useState(10);
  const [eraser, setEraser] = useState(false);
  const [templateBusy, setTemplateBusy] = useState(false);

  function snapshot() {
    return { pixels: ink.current.getContext("2d").getImageData(0, 0, width, height), hasStrokes };
  }

  function restore(state) {
    ink.current.getContext("2d").putImageData(state.pixels, 0, 0);
    setHasStrokes(state.hasStrokes);
    onDirtyChange?.(state.hasStrokes);
  }

  function clearInk() {
    current.current = null;
    ink.current.getContext("2d").clearRect(0, 0, width, height);
    undoStack.current = [];
    redoStack.current = [];
    setUndoCount(0);
    setRedoCount(0);
    setHasStrokes(false);
    onDirtyChange?.(false);
  }

  async function drawBase(isCurrent = () => true) {
    const ctx = base.current.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
    if (activity.worksheetFile) {
      setTemplateBusy(true);
      try {
        const bitmap = await createImageBitmap(activity.worksheetFile);
        if (!isCurrent()) { bitmap.close(); return; }
        const ratio = Math.min(width / bitmap.width, height / bitmap.height);
        const w = bitmap.width * ratio, h = bitmap.height * ratio;
        ctx.drawImage(bitmap, (width - w) / 2, (height - h) / 2, w, h);
        bitmap.close();
      } catch { if (isCurrent()) onError?.("The selected worksheet could not be opened."); }
      finally { if (isCurrent()) setTemplateBusy(false); }
      return;
    }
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
    let active = true;
    void drawBase(() => active);
    return () => { active = false; };
  }, [activity.demo, activity.worksheetFile]);

  function point(event) {
    const rect = ink.current.getBoundingClientRect();
    return [(event.clientX - rect.left) * width / rect.width, (event.clientY - rect.top) * height / rect.height];
  }

  function stroke(from, to, pressure = 0.5) {
    const ctx = ink.current.getContext("2d");
    ctx.globalCompositeOperation = eraser ? "destination-out" : "source-over";
    ctx.strokeStyle = colour;
    ctx.lineWidth = size * (eraser || pressure <= 0 ? 1 : Math.max(0.35, Math.min(1.4, pressure * 1.5)));
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(...from);
    const mid = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    ctx.quadraticCurveTo(from[0], from[1], mid[0], mid[1]);
    ctx.lineTo(...to);
    ctx.stroke();
  }

  function start(event) {
    if (disabled || templateBusy || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0) || current.current) return;
    const canvas = ink.current;
    undoStack.current.push(snapshot());
    if (undoStack.current.length > maxHistory) undoStack.current.shift();
    redoStack.current = [];
    setUndoCount(undoStack.current.length);
    setRedoCount(0);
    canvas.setPointerCapture(event.pointerId);
    const at = point(event);
    current.current = { id: event.pointerId, at };
    stroke(at, at, event.pressure);
    setHasStrokes(true);
    onDirtyChange?.(true);
  }

  function move(event) {
    if (current.current?.id !== event.pointerId) return;
    const coalesced = event.getCoalescedEvents?.();
    const samples = coalesced?.length ? coalesced : [event];
    for (const sample of samples) {
      const at = point(sample);
      stroke(current.current.at, at, sample.pressure);
      current.current.at = at;
    }
  }

  function undo() {
    if (!undoStack.current.length) return;
    redoStack.current.push(snapshot());
    restore(undoStack.current.pop());
    setUndoCount(undoStack.current.length);
    setRedoCount(redoStack.current.length);
  }

  function redo() {
    if (!redoStack.current.length) return;
    undoStack.current.push(snapshot());
    restore(redoStack.current.pop());
    setUndoCount(undoStack.current.length);
    setRedoCount(redoStack.current.length);
  }

  async function preview() {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(base.current, 0, 0);
      ctx.drawImage(ink.current, 0, 0);
      onPreview(await toPng(canvas), activity.worksheetId || activity.demo || "", activity.worksheetFile ? activity.worksheetId : "");
    } catch (error) { onError(error.message); }
  }

  return <div className="visual-stack">
    <div className="visual-canvas-toolbar" aria-label="Drawing tools">
      <div className="visual-palette" role="group" aria-label="Colour palette">
        {palette.map(([name, value]) => <button key={value} type="button" className={`visual-colour-swatch${colour === value && !eraser ? " is-selected" : ""}`}
          style={{ "--swatch": value }} aria-label={`Use ${name}`} aria-pressed={colour === value && !eraser}
          onClick={() => { setColour(value); setEraser(false); }} />)}
        <label className="visual-custom-colour">Custom colour
          <input type="color" aria-label="Choose a custom colour" value={colour} onChange={(e) => { setColour(e.target.value); setEraser(false); }} />
        </label>
      </div>
      <div className="visual-canvas-controls">
        <label className="visual-brush-control">Brush size <output htmlFor="visual-brush-size">{size}px</output>
          <input id="visual-brush-size" type="range" min="2" max="36" step="1" value={size} onChange={(e) => setSize(Number(e.target.value))} />
        </label>
        <Button variant="secondary" aria-pressed={eraser} disabled={templateBusy} onClick={() => setEraser(!eraser)}>{eraser ? "Eraser on" : "Eraser"}</Button>
        <Button variant="secondary" disabled={!undoCount || templateBusy} onClick={undo}>Undo</Button>
        <Button variant="secondary" disabled={!redoCount || templateBusy} onClick={redo}>Redo</Button>
        <Button variant="quiet" disabled={!hasStrokes || templateBusy} onClick={clearInk}>Reset drawing</Button>
      </div>
    </div>
    {activity.demo && !activity.worksheetFile && <p className="visual-notice">Demonstration worksheet — not researcher-approved. Select an approved worksheet from the teacher content library before research collection.</p>}
    {activity.worksheetFile && <p className="visual-notice">Teacher-uploaded worksheet: {activity.worksheetTitle}. Research approval status is not recorded.</p>}
    <div className="visual-canvas">
      <canvas ref={base} width={width} height={height} aria-hidden="true" />
      <canvas ref={ink} width={width} height={height} aria-label="Drawing area. Upload a completed image if you cannot use the drawing tools."
        onPointerDown={start} onPointerMove={move} onPointerUp={(event) => {
          if (current.current?.id === event.pointerId) current.current = null;
        }} onPointerCancel={() => { current.current = null; }} onLostPointerCapture={() => { current.current = null; }} />
    </div>
    <Button disabled={!hasStrokes || disabled || templateBusy} onClick={preview}>Preview drawing</Button>
  </div>;
}

export function ImageCorrection({ file, onApply, onCancel, onError }) {
  const canvas = useRef(null);
  const bitmap = useRef(null);
  const geometry = useRef(null);
  const drag = useRef(null);
  const [rotation, setRotation] = useState(0);
  const [crop, setCrop] = useState(null);
  const [dimensions, setDimensions] = useState(null);
  const [processing, setProcessing] = useState(false);
  const stageWidth = 720;
  const stageHeight = 440;
  const modified = rotation !== 0 || crop !== null;

  function render() {
    const target = canvas.current;
    const source = bitmap.current;
    if (!target || !source) return;
    const ctx = target.getContext("2d");
    const rotated = rotation % 180 !== 0;
    const imageWidth = rotated ? source.height : source.width;
    const imageHeight = rotated ? source.width : source.height;
    const scale = Math.min(stageWidth / imageWidth, stageHeight / imageHeight);
    const drawnWidth = imageWidth * scale;
    const drawnHeight = imageHeight * scale;
    const x = (stageWidth - drawnWidth) / 2;
    const y = (stageHeight - drawnHeight) / 2;
    geometry.current = { scale, x, y, imageWidth, imageHeight };
    const oriented = document.createElement("canvas");
    oriented.width = imageWidth;
    oriented.height = imageHeight;
    const orientedContext = oriented.getContext("2d");
    orientedContext.translate(imageWidth / 2, imageHeight / 2);
    orientedContext.rotate(rotation * Math.PI / 180);
    orientedContext.drawImage(source, -source.width / 2, -source.height / 2);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, stageWidth, stageHeight);
    ctx.drawImage(oriented, x, y, drawnWidth, drawnHeight);
    if (crop) {
      const cx = x + crop.x * scale, cy = y + crop.y * scale;
      const cw = crop.width * scale, ch = crop.height * scale;
      ctx.fillStyle = "rgba(16, 28, 43, .46)";
      ctx.fillRect(x, y, drawnWidth, drawnHeight);
      ctx.clearRect(cx, cy, cw, ch);
      ctx.drawImage(oriented, crop.x, crop.y, crop.width, crop.height, cx, cy, cw, ch);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 4]);
      ctx.strokeRect(cx, cy, cw, ch);
      ctx.setLineDash([]);
    }
  }

  useEffect(() => {
    let active = true;
    createImageBitmap(file).then((image) => {
      if (!active) { image.close(); return; }
      bitmap.current = image;
      setDimensions({ width: image.width, height: image.height });
      render();
    }).catch(() => onError("This image could not be opened for correction."));
    return () => { active = false; bitmap.current?.close(); bitmap.current = null; };
  }, [file]);

  useEffect(() => { render(); }, [rotation, crop, dimensions]);

  function toImagePoint(event) {
    const rect = canvas.current.getBoundingClientRect();
    const g = geometry.current;
    return [
      Math.max(0, Math.min(g.imageWidth, ((event.clientX - rect.left) * stageWidth / rect.width - g.x) / g.scale)),
      Math.max(0, Math.min(g.imageHeight, ((event.clientY - rect.top) * stageHeight / rect.height - g.y) / g.scale)),
    ];
  }

  function onCropStart(event) {
    if (!geometry.current || !event.isPrimary || drag.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const [x, y] = toImagePoint(event);
    drag.current = { x, y };
    setCrop({ x, y, width: 0, height: 0 });
  }

  function onCropMove(event) {
    if (!drag.current) return;
    const [x, y] = toImagePoint(event);
    const start = drag.current;
    setCrop({ x: Math.min(start.x, x), y: Math.min(start.y, y), width: Math.abs(x - start.x), height: Math.abs(y - start.y) });
  }

  function onCropEnd() {
    if (!drag.current) return;
    drag.current = null;
    setCrop((selected) => selected && selected.width >= 24 && selected.height >= 24 ? selected : null);
  }

  async function apply() {
    if (processing) return;
    setProcessing(true);
    try {
      if (!modified) { onApply(file, null); return; }
      const source = bitmap.current;
      const rotated = rotation % 180 !== 0;
      const imageWidth = rotated ? source.height : source.width;
      const imageHeight = rotated ? source.width : source.height;
      const area = crop || { x: 0, y: 0, width: imageWidth, height: imageHeight };
      const oriented = document.createElement("canvas");
      oriented.width = imageWidth; oriented.height = imageHeight;
      const orientedContext = oriented.getContext("2d");
      orientedContext.translate(imageWidth / 2, imageHeight / 2);
      orientedContext.rotate(rotation * Math.PI / 180);
      orientedContext.drawImage(source, -source.width / 2, -source.height / 2);
      const output = document.createElement("canvas");
      output.width = Math.round(area.width); output.height = Math.round(area.height);
      const ctx = output.getContext("2d");
      ctx.fillStyle = "white"; ctx.fillRect(0, 0, output.width, output.height);
      ctx.drawImage(oriented, area.x, area.y, area.width, area.height, 0, 0, output.width, output.height);
      const corrected = await toPng(output, "assessment-artwork.png");
      await validateImage(corrected);
      if (corrected.size + file.size > 20 * 1024 * 1024) {
        onError("The original and corrected images together exceed the upload limit. Use a smaller image or submit the original.");
        return;
      }
      onApply(corrected, file);
    } catch (error) { onError(error.message); }
    finally { setProcessing(false); }
  }

  return <div className="visual-stack">
    <div className="visual-heading"><div><h3>Check the image</h3><p>Drag over the part to keep. Cropping is optional.</p></div>
      {dimensions && <span>{dimensions.width} × {dimensions.height}px</span>}
    </div>
    <p className="visual-image-guidance">If you apply a rotation or crop, the unedited original is kept separately with this assessment.</p>
    <canvas ref={canvas} width={stageWidth} height={stageHeight} className="visual-image-editor"
      aria-label="Image crop preview. Drag to select the part of the worksheet to keep."
      onPointerDown={onCropStart} onPointerMove={onCropMove} onPointerUp={onCropEnd} onPointerCancel={onCropEnd} />
    <p className="visual-image-guidance">Check that the whole artwork is visible and the photo is in focus and well lit. Image checks do not score the artwork.</p>
    {dimensions && Math.min(dimensions.width, dimensions.height) < 420 && <p className="visual-notice" role="status">This image has a low pixel size. Please check that details remain clear.</p>}
    <div className="visual-canvas-controls">
      <Button variant="secondary" disabled={processing} onClick={() => { setRotation((value) => (value + 270) % 360); setCrop(null); }}>Rotate left</Button>
      <Button variant="secondary" disabled={processing} onClick={() => { setRotation((value) => (value + 90) % 360); setCrop(null); }}>Rotate right</Button>
      <Button variant="quiet" disabled={!crop || processing} onClick={() => setCrop(null)}>Reset crop</Button>
      <Button disabled={processing} onClick={apply}>{processing ? "Preparing image…" : modified ? "Use corrected image" : "Use this image"}</Button>
      <Button variant="quiet" disabled={processing} onClick={onCancel}>Remove image</Button>
    </div>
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
