"""Local C3 visual inference. No student images or assessments are persisted."""
from __future__ import annotations

import io
import json
import os
import threading
import time
import warnings
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

import numpy as np
import torch
from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel
from starlette.exceptions import HTTPException

from image_data import ACTIVITY_FACTORS, ArtworkPreprocessor, PROJECT_ROOT
from train_baselines import digest
from train_vision_models import ResNetRegressor, EfficientNetRegressor, MobileNetRegressor

ROOT = PROJECT_ROOT / 'ai-service'
MAX_FILE_BYTES = 15 * 1024 * 1024
MAX_BODY_BYTES = MAX_FILE_BYTES + 64 * 1024
MAX_PIXELS = 40_000_000
LEVELS = {1: 'Emerging', 2: 'Developing', 3: 'Evident', 4: 'Strong Evidence'}
SELECTED = {'creative_coloring': ('mobilenet_v3_large',),
            'creative_drawing': ('efficientnet_b0',),
            'picture_completion': ('resnet18', 'mobilenet_v3_large')}
MODEL_IDS = {'creative_coloring': 'c3-visual-colouring', 'creative_drawing': 'c3-visual-drawing',
             'picture_completion': 'c3-visual-picture-completion'}
CLASSES = {'resnet18': ResNetRegressor, 'efficientnet_b0': EfficientNetRegressor,
           'mobilenet_v3_large': MobileNetRegressor}


@dataclass(frozen=True)
class ModelVersion:
    """One small version registry; a future version supplies a new verified manifest."""
    version: str = '1'
    rubric_version: str = 'visual-draft-1'
    manifest_path: Path = ROOT / 'results/final_test_results.json'
    models_dir: Path = ROOT / 'models'
    activities: dict = field(default_factory=lambda: dict(SELECTED))


class ApiError(Exception):
    def __init__(self, status, code, message):
        self.status, self.code, self.message = status, code, message


class FactorScore(BaseModel):
    factor_id: str
    display_name: str
    continuous_score: float
    rubric_level: int
    rubric_level_name: str


class Assessment(BaseModel):
    assessment_id: str
    activity_type: str
    activity_id: str | None
    session_id: str | None
    model_id: str
    model_version: str
    rubric_version: str
    score_scale: dict
    factor_scores: list[FactorScore]
    assessed_at: str
    processing_duration_ms: float
    assessment_source: str
    teacher_review_status: str
    warnings: list[str]


class Registry:
    def __init__(self, version, device):
        self.version = version
        self.requested_device = device
        self.device = None
        self.models = {}
        self.errors = {}
        self.lock = threading.Lock()

    def load(self):
        try:
            if self.requested_device not in ('cpu', 'cuda'):
                raise ApiError(503, 'invalid_device', 'Configured inference device is unsupported.')
            if self.requested_device == 'cuda' and not torch.cuda.is_available():
                raise ApiError(503, 'cuda_unavailable', 'Configured CUDA device is unavailable.')
            self.device = torch.device(self.requested_device)
            manifest = json.loads(self.version.manifest_path.read_text(encoding='utf-8'))['manifest']
            expected = {k.replace('\\', '/'): v for k, v in manifest['checkpoint_sha256'].items()}
            if manifest['seed'] != 42 or manifest['selections'] != {k:list(v) for k,v in self.version.activities.items()}:
                raise ValueError('manifest selection mismatch')
            if manifest['ensemble_weights'].get('picture_completion') != [.5,.5]:
                raise ValueError('ensemble weights mismatch')
        except ApiError as exc:
            self.errors = {a: exc.code for a in self.version.activities}; return
        except Exception:
            self.errors = {a: 'manifest_invalid' for a in self.version.activities}; return
        for activity, arches in self.version.activities.items():
            try:
                loaded = []
                for arch in arches:
                    path = self.version.models_dir / f'{activity}_{arch}.pt'
                    key = f'ai-service/models/{path.name}'
                    if not path.is_file(): raise ApiError(503, 'checkpoint_missing', 'Required model is unavailable.')
                    if digest(path) != expected.get(key): raise ApiError(503, 'checkpoint_hash_mismatch', 'Model integrity check failed.')
                    content = torch.load(path, map_location='cpu', weights_only=True)
                    if content['seed'] != 42 or content['architecture'] != arch or content['activity'] != activity or content['factor_order'] != list(ACTIVITY_FACTORS[activity]):
                        raise ValueError('incompatible checkpoint metadata')
                    model = CLASSES[arch](content['recipe'])
                    model.load_state_dict(content['model_state'], strict=True)
                    loaded.append(model.to(self.device).eval())
                self.models[activity] = loaded
            except ApiError as exc: self.errors[activity] = exc.code
            except Exception: self.errors[activity] = 'checkpoint_incompatible'

    def predict(self, activity, image):
        if activity not in self.models:
            raise ApiError(503, self.errors.get(activity, 'model_unavailable'), 'The requested model is not ready.')
        tensor = ArtworkPreprocessor(self.version.activities[activity][0])(image).unsqueeze(0).to(self.device)
        with torch.inference_mode(), torch.autocast('cuda', dtype=torch.float16, enabled=self.device.type=='cuda'):
            scores = torch.stack([m(tensor).float().clamp(1,4) for m in self.models[activity]]).mean(0)[0]
        values = scores.cpu().numpy().astype(float)
        if values.shape != (4,) or not np.isfinite(values).all():
            raise ApiError(500, 'inference_failed', 'Model inference failed.')
        return values


class BodyLimit:
    """Bound chunked and declared multipart bodies before multipart parsing/spooling."""
    def __init__(self, app): self.app = app
    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http' or scope.get('method') != 'POST':
            return await self.app(scope, receive, send)
        total = 0; chunks = []
        while True:
            message = await receive()
            if message['type'] == 'http.disconnect': return
            body = message.get('body', b''); total += len(body)
            if total > MAX_BODY_BYTES:
                return await JSONResponse(status_code=413, content={'error':{'code':'upload_too_large','message':'Upload exceeds the allowed size.'}})(scope, receive, send)
            chunks.append(body)
            if not message.get('more_body'): break
        delivered = False
        async def bounded_receive():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {'type':'http.request','body':b''.join(chunks),'more_body':False}
            return await receive()
        await self.app(scope, bounded_receive, send)


def create_app(version=None, device=None):
    registry = Registry(version or ModelVersion(), device or os.getenv('C3_IMAGE_DEVICE','cpu'))
    @asynccontextmanager
    async def lifespan(app):
        # Eager one-time loading; one worker recommended for a 4 GB GPU.
        torch.set_num_threads(2)
        registry.load()
        yield
        registry.models.clear()
    app = FastAPI(title='SmartPlay C3 Visual Creativity API', version='1.0', lifespan=lifespan)
    app.state.registry = registry
    app.add_middleware(BodyLimit)

    @app.exception_handler(ApiError)
    async def known_error(request, exc):
        return JSONResponse(status_code=exc.status, content={'error':{'code':exc.code,'message':exc.message}})
    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        return JSONResponse(status_code=422, content={'error':{'code':'invalid_request','message':'Provide file and a supported activity_type; optional identifiers must be at most 128 characters.'}})
    @app.exception_handler(HTTPException)
    async def http_error(request, exc):
        return JSONResponse(status_code=exc.status_code, content={'error':{'code':'invalid_request','message':'The HTTP request could not be processed.'}})
    @app.exception_handler(Exception)
    async def unexpected_error(request, exc):
        return JSONResponse(status_code=500, content={'error':{'code':'internal_error','message':'Assessment could not be completed.'}})

    @app.get('/health')
    def health():
        ready = len(registry.models)==len(registry.version.activities)
        return JSONResponse(status_code=200 if ready else 503, content={
            'status':'ready' if ready else 'degraded', 'service_available':True,
            'model_version':registry.version.version, 'device':str(registry.device) if registry.device else None,
            'cuda_available':torch.cuda.is_available(),
            'supported_activities':list(registry.version.activities),
            'model_readiness':{a:a in registry.models for a in registry.version.activities},
            'errors':registry.errors})

    @app.post('/predict/image', response_model=Assessment)
    def predict(file: UploadFile=File(...), activity_type: str=Form(...),
                activity_id: str | None=Form(None,max_length=128), session_id: str | None=Form(None,max_length=128)):
        started = time.perf_counter()
        try:
            if activity_type not in ACTIVITY_FACTORS:
                raise ApiError(422,'unsupported_activity','Use creative_coloring, creative_drawing or picture_completion.')
            raw = file.file.read(MAX_FILE_BYTES+1)
            if len(raw)>MAX_FILE_BYTES: raise ApiError(413,'upload_too_large','Image exceeds 15 MiB.')
            if not raw: raise ApiError(400,'empty_image','Provide a completed activity image.')
            notices = ['AI estimate requires teacher review; capture-method and unfamiliar-template equivalence has not been established.']
            # Serialize decoding and GPU inference to bound per-process memory and avoid global PIL-warning races.
            with registry.lock:
                try:
                    with warnings.catch_warnings():
                        warnings.simplefilter('error',Image.DecompressionBombWarning)
                        with Image.open(io.BytesIO(raw)) as probe:
                            if probe.format not in ('PNG','JPEG'): raise ApiError(415,'unsupported_image_format','Only PNG and JPEG are supported.')
                            if probe.width*probe.height>MAX_PIXELS: raise ApiError(413,'image_dimensions_exceeded','Image exceeds 40 million decoded pixels.')
                            probe.verify()
                        with Image.open(io.BytesIO(raw)) as source:
                            source.load()
                            if 'A' in source.getbands() or 'transparency' in source.info:
                                notices.append('Alpha is discarded by the evaluated RGB conversion; use an opaque white canvas for comparable rendering.')
                            try: values = registry.predict(activity_type,source)
                            except ApiError: raise
                            except Exception: raise ApiError(500,'inference_failed','Model inference failed.')
                except ApiError: raise
                except (Image.DecompressionBombError,Image.DecompressionBombWarning):
                    raise ApiError(413,'image_dimensions_exceeded','Decoded image dimensions exceed the safety limit.')
                except (UnidentifiedImageError,OSError,SyntaxError,ValueError):
                    raise ApiError(400,'invalid_image','Image is corrupt or unreadable.')
                except Exception:
                    raise ApiError(500,'inference_failed','Model inference failed.')
            if activity_type=='creative_drawing': notices.append('Supplementary activity; rubric application remains provisional pending expert confirmation.')
            if activity_type=='picture_completion': notices.append('Transformation anchors remain provisional pending expert confirmation.')
            rounded = np.clip(np.rint(values),1,4).astype(int)
            scores = [FactorScore(factor_id=f,display_name=f.replace('_',' ').title(),continuous_score=float(v),rubric_level=int(q),rubric_level_name=LEVELS[int(q)])
                      for f,v,q in zip(ACTIVITY_FACTORS[activity_type],values,rounded)]
            return Assessment(assessment_id=str(uuid4()),activity_type=activity_type,activity_id=activity_id,session_id=session_id,
                model_id=MODEL_IDS[activity_type],model_version=registry.version.version,rubric_version=registry.version.rubric_version,
                score_scale={'minimum':1,'maximum':4,'rounding':'nearest, ties to even'},factor_scores=scores,
                assessed_at=datetime.now(timezone.utc).isoformat(),processing_duration_ms=round((time.perf_counter()-started)*1000,3),
                assessment_source='AI estimate',teacher_review_status='pending',warnings=notices)
        finally: file.file.close()
    return app


app = create_app()
