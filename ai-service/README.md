# Component 3 AI service workspace

This directory contains Component 3 image assessment research and its local inference API. Research data and trained artifacts remain local and Git-ignored.

## Structure

- `data/images/creative_coloring/` — approved coloring samples, if authorized
- `data/images/creative_drawing/` — approved drawing samples, if authorized
- `data/images/picture_completion/` — approved picture-completion samples, if authorized
- `data/labels/` — local annotation files
- `data/splits/` — local train, validation, and test split files
- `models/` — local model checkpoints
- `notebooks/` — future exploratory notebooks
- `results/` — local experiment outputs
- `src/` and `src/voice/` — future service and modality code
- `tests/` — future tests

Raw images, audio, annotations, split CSVs, model checkpoints, results, the Python environment, and generated Python cache files are excluded from Git by the repository ignore rules. Add only authorized, non-sensitive research artifacts to version control.

## Python environment

The project environment uses Python 3.11 and is stored at `.venv` within this directory.

PowerShell:

```powershell
.\ai-service\.venv\Scripts\Activate.ps1
```

Command Prompt:

```bat
ai-service\.venv\Scripts\activate.bat
```

Bash:

```bash
source ai-service/.venv/bin/activate
```

Install or update dependencies only when the Component 3 package set has been reviewed and pinned.

## Visual inference API v1

From the repository root, using the existing Python 3.11 environment:

```powershell
$env:C3_IMAGE_DEVICE = 'cpu' # optional: 'cuda'; unavailable CUDA reports degraded health
.\ai-service\.venv\Scripts\python.exe -B -m uvicorn image_creativity_api:app --app-dir ai-service/src --host 127.0.0.1 --port 8003 --workers 1 --no-access-log
```

Stop with Ctrl+C. `GET http://127.0.0.1:8003/health` returns 200 when all models
are ready, otherwise 503 with safe error codes. Local OpenAPI: `/docs`.
One worker is recommended; models load once per process and inference is serialized.

`POST /predict/image` accepts multipart `file` (PNG/JPEG), required `activity_type`
(`creative_coloring`, `creative_drawing`, `picture_completion`), and optional
`activity_id` and `session_id` (maximum 128 characters each). Example:

```powershell
curl.exe -F "file=@C:\path\development-artwork.png" -F "activity_type=creative_coloring" http://127.0.0.1:8003/predict/image
```

Responses contain a UUID assessment ID, echoed activity/session identifiers, stable
model ID, model/rubric versions, scale, ordered `factor_scores`, UTC timestamp,
processing duration, `assessment_source: "AI estimate"`, `teacher_review_status:
"pending"`, and warnings. Each factor has `factor_id`, `display_name`,
`continuous_score`, `rubric_level`, and `rubric_level_name`. Rounding uses nearest
integer with ties to even. No overall creativity score or assessment comment is generated.

Errors use `{"error":{"code":"...","message":"..."}}`: 400 invalid/empty image,
413 byte/pixel limits, 415 unsupported image format, 422 invalid/missing fields,
503 unavailable model/device, or 500 inference failure. Limits: 15 MiB image,
40 million decoded pixels; total multipart body is bounded before parsing.
Uploads are not retained. Multipart spooling, when used by the framework, is
temporary and closed after the request. There is no student identity or persistence API.

Required local artifacts: `results/final_test_results.json` and
`models/creative_coloring_mobilenet_v3_large.pt`,
`models/creative_drawing_efficientnet_b0.pt`,
`models/picture_completion_resnet18.pt`,
`models/picture_completion_mobilenet_v3_large.pt`.
SHA-256 and checkpoint metadata are verified against the frozen final manifest;
missing or incompatible artifacts never produce fallback scores. The embedded
`ModelVersion` configuration carries version, rubric, mappings and artifact locations;
a future version uses a new frozen manifest without changing the response schema.

EXIF correction, RGB conversion, white aspect-preserving padding and normalization
reuse `image_data.py`. Alpha is discarded exactly as in evaluated RGB conversion;
transparent uploads return a warning. Export opaque white canvases for predictable
rendering. CPU uses float32; CUDA uses evaluation-compatible FP16 autocast.
`processing_duration_ms` starts after multipart parsing and includes lock wait,
image decoding, preprocessing and inference; client wall time also includes transport/parsing.

Creative Drawing is supplementary; its rubric application and Picture Completion's
Transformation anchors remain provisional. Capture-method/template equivalence and
independent teacher validity are not established. Future React adapters must send an
explicit activity type and consume the four-factor 1–4 contract; legacy five-factor
and 1–10 outputs are incompatible. Spring Boot should later persist this AI snapshot
separately from independent teacher scores, decisions and personal identifiers.

Tests use generated in-memory development graphics, never student/test images:

```powershell
.\ai-service\.venv\Scripts\python.exe -B -m unittest discover -s ai-service/tests -p test_image_creativity_api.py -v
```
