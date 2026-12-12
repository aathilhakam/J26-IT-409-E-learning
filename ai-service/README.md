# Component 3 AI service workspace

This directory is the isolated workspace for Component 3 image and multimodal assessment research. No legacy datasets, labels, models, scripts, notebooks, or experiment outputs are included.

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
