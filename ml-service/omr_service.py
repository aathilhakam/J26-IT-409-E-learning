"""OMR reader for the SmartPlay three-question V1 paper template."""
from __future__ import annotations

import re

import cv2
import numpy as np
import pytesseract
import fitz
from fastapi import FastAPI, File, HTTPException, UploadFile
from pydantic import BaseModel

app = FastAPI(title="SmartPlay OMR", version="1.0.0")
CANONICAL_WIDTH = 1240
CANONICAL_HEIGHT = 1754
QUESTION_Y = (719, 1019, 1319)
OPTION_RANGES = ((120, 235), (370, 490), (620, 755), (870, 990))
OPTION_LETTERS = ("A", "B", "C", "D")
V2_PAGE_ROWS_75DPI = (
    (258, 310, 362, 414, 466, 518, 570, 622, 674, 726, 778, 831),
    (113, 165, 217, 269, 321, 373, 425, 477, 529, 581, 633, 685, 737),
)
V2_OPTION_CENTERS_75DPI = (98, 228, 358, 488)
V2_OPTION_RANGES_75DPI = ((45, 160), (175, 290), (305, 420), (435, 560))


class ScanResult(BaseModel):
    answers: list[str]
    studentIndexNumber: str | None = None
    confidence: float
    message: str


def _decode(data: bytes) -> np.ndarray:
    image = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise HTTPException(400, "The uploaded file is not a readable image")
    return image


def _warp_to_template(image: np.ndarray) -> np.ndarray:
    """Find the four printed page markers and correct perspective."""
    height, width = image.shape[:2]
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    _, binary = cv2.threshold(gray, 75, 255, cv2.THRESH_BINARY_INV)
    contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    candidates = []
    image_area = width * height
    for contour in contours:
        area = cv2.contourArea(contour)
        if area < image_area * 0.00008 or area > image_area * 0.008:
            continue
        x, y, w, h = cv2.boundingRect(contour)
        if not 0.65 <= w / max(h, 1) <= 1.45:
            continue
        candidates.append((area, np.array([x + w / 2, y + h / 2], dtype=np.float32)))
    if len(candidates) < 4:
        raise HTTPException(422, "Could not find all four page markers. Use a clear, full-page SmartPlay V1 scan.")
    points = [point for _, point in sorted(candidates, key=lambda item: item[0], reverse=True)[:20]]
    target = np.array([[68.5, 68.5], [1172.5, 68.5], [1172.5, 1685.5], [68.5, 1685.5]], dtype=np.float32)
    scaled = [(p, np.array([p[0] * 1240 / width, p[1] * 1754 / height])) for p in points]
    source = []
    for tx, ty in target:
        source.append(min(scaled, key=lambda pair: (pair[1][0] - tx) ** 2 + (pair[1][1] - ty) ** 2)[0])
    transform = cv2.getPerspectiveTransform(np.array(source, dtype=np.float32), target)
    return cv2.warpPerspective(image, transform, (CANONICAL_WIDTH, CANONICAL_HEIGHT), borderValue=(255, 255, 255))


def _read_answers(image: np.ndarray) -> tuple[list[str], float]:
    page = _warp_to_template(image)
    gray = cv2.cvtColor(page, cv2.COLOR_BGR2GRAY)
    found, confidences = [], []
    for y in QUESTION_Y:
        runs = []
        for left, right in OPTION_RANGES:
            roi = gray[y - 12:y + 13, left:right] < 145
            longest = 0
            for row in roi:
                run = best = 0
                for ink in row:
                    run = run + 1 if ink else 0
                    best = max(best, run)
                longest = max(longest, best)
            runs.append(longest)
        ranked = sorted(runs, reverse=True)
        if ranked[0] < 24 or ranked[1] >= ranked[0] * 0.65:
            raise HTTPException(422, "A question has no clear single underline. Check the sheet and try a flat, full-page scan.")
        found.append(OPTION_LETTERS[runs.index(ranked[0])])
        confidences.append(min(1.0, ranked[0] / 70.0))
    return found, round(sum(confidences) / len(confidences), 3)


def _read_pdf_pages(data: bytes) -> list[np.ndarray]:
    try:
        document = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:
        raise HTTPException(400, "Could not open this PDF") from exc
    if len(document) != 2:
        raise HTTPException(422, "The Grade 1 paper must have exactly two A4 pages")
    pages = []
    for page in document:
        rect = page.rect
        if abs(rect.width / rect.height - 595.2 / 841.92) > 0.03:
            raise HTTPException(422, "The Grade 1 paper must use the supplied portrait A4 layout")
        pix = page.get_pixmap(matrix=fitz.Matrix(1240 / rect.width, 1754 / rect.height), alpha=False)
        rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
        pages.append(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
    return pages


def _read_v2_answers(pages: list[np.ndarray], teacher_key: bool = False) -> tuple[list[str], float]:
    if len(pages) != 2:
        raise HTTPException(422, "Expected both pages of the two-page Grade 1 paper")
    answers: list[str] = []
    confidences: list[float] = []
    for page_index, page in enumerate(pages):
        if teacher_key:
            blue, green, red = cv2.split(page)
            ink = (red > 100) & (red > green * 1.25) & (red > blue * 1.25)
            ranges = V2_OPTION_RANGES_75DPI
            y_tolerance = 14
        else:
            gray = cv2.cvtColor(page, cv2.COLOR_BGR2GRAY)
            ink = gray < 165
            ranges = tuple((center - 48, center + 48) for center in V2_OPTION_CENTERS_75DPI)
            y_tolerance = 8
        for y75 in V2_PAGE_ROWS_75DPI[page_index]:
            y = y75 * 2
            runs = []
            for x1_75, x2_75 in ranges:
                roi = ink[y - y_tolerance:y + y_tolerance + 1, x1_75 * 2:x2_75 * 2]
                longest = 0
                for row in roi:
                    current = best = 0
                    for pixel in row:
                        current = current + 1 if pixel else 0
                        best = max(best, current)
                    longest = max(longest, best)
                runs.append(longest)
            ranked = sorted(runs, reverse=True)
            min_run = 8 if teacher_key else 12
            if ranked[0] < min_run or ranked[1] >= ranked[0] * 0.62:
                raise HTTPException(422, f"Could not find one clear underline for question {len(answers) + 1}.")
            answers.append(OPTION_LETTERS[runs.index(ranked[0])])
            confidences.append(min(1.0, ranked[0] / 20.0))
    return answers, round(sum(confidences) / len(confidences), 3)


def _read_pdf_index(page: np.ndarray) -> str:
    crop = page[300:365, 70:650]
    text = pytesseract.image_to_string(crop, config="--psm 7 -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-").upper()
    match = re.search(r"(SP|TEST)-?\s*0*([0-9]{1,8})", text)
    if not match:
        raise HTTPException(422, "Could not read the student index number. Write the full roster index clearly on page one.")
    return f"{match.group(1)}-{int(match.group(2)):03d}"


def _read_pdf_index_text(data: bytes) -> str | None:
    """Read an index from a PDF text layer before falling back to image OCR."""
    try:
        with fitz.open(stream=data, filetype="pdf") as document:
            if not document:
                return None
            text = document[0].get_text("text").upper()
    except Exception:
        return None

    match = re.search(r"\b(SP|TEST)\s*-?\s*0*([0-9]{1,8})\b", text)
    if not match:
        return None
    return f"{match.group(1)}-{int(match.group(2)):03d}"


def _read_index(page: np.ndarray) -> str:
    crop = page[310:390, 500:1150]
    text = pytesseract.image_to_string(crop, config="--psm 7 -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-").upper()
    match = re.search(r"(SP|TEST)-?\s*0*([0-9]{1,8})", text)
    if not match:
        raise HTTPException(422, "Could not read the printed student index number. Check the scan is clear.")
    return f"{match.group(1)}-{int(match.group(2)):03d}"


async def _bytes(file: UploadFile) -> bytes:
    data = await file.read()
    if not data or len(data) > 20 * 1024 * 1024:
        raise HTTPException(413, "Upload one image up to 20 MB")
    return data


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ready", "templates": "SmartPlay V1 image and Grade 1 two-page A4 PDFs"}


@app.post("/scan/key", response_model=ScanResult)
async def scan_key(file: UploadFile = File(...)) -> ScanResult:
    data = await _bytes(file)
    if data.startswith(b"%PDF-"):
        answers, confidence = _read_v2_answers(_read_pdf_pages(data), teacher_key=True)
    else:
        answers, confidence = _read_answers(_decode(data))
    return ScanResult(answers=answers, confidence=confidence, message="Teacher answer key scanned")


@app.post("/scan/student", response_model=ScanResult)
async def scan_student(file: UploadFile = File(...)) -> ScanResult:
    data = await _bytes(file)
    if data.startswith(b"%PDF-"):
        pages = _read_pdf_pages(data)
        answers, confidence = _read_v2_answers(pages)
        index_number = _read_pdf_index_text(data) or _read_pdf_index(pages[0])
    else:
        page = _warp_to_template(_decode(data))
        answers, confidence = _read_answers(page)
        index_number = _read_index(page)
    return ScanResult(answers=answers, studentIndexNumber=index_number, confidence=confidence, message="Student answers scanned")
