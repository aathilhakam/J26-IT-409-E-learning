"""Train C3 mean and multi-output forest baselines using train/val only.

Run: .venv/Scripts/python.exe -B src/train_baselines.py
No test CSV or test image is opened. Handcrafted features are visual inputs,
not creativity labels. Bundles contain the forest, training means, feature
schema and source fingerprints needed to reproduce validation predictions.
"""
from __future__ import annotations

import hashlib
import json
import time
from datetime import datetime, timezone
from importlib.metadata import version
from pathlib import Path

import joblib
import numpy as np
from PIL import Image, ImageOps
from sklearn.ensemble import RandomForestRegressor
from sklearn.model_selection import ParameterGrid

from image_data import ACTIVITY_FACTORS, PROJECT_ROOT, SmartPlayImageDataset

SEED = 42
AI_ROOT = PROJECT_ROOT / "ai-service"


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def extract_features(path: Path) -> tuple[np.ndarray, list[str]]:
    """Deterministic 224px aspect-preserving analysis; padding excluded.

Foreground means distance >30/255 from white, a reproducible heuristic that
also captures photographed page/background variation. Spatial bins cover
the full content rectangle, with no crop, augmentation or color alteration.
"""
    with Image.open(path) as source:
        image = ImageOps.exif_transpose(source).convert("RGB")
        image.thumbnail((224, 224), Image.Resampling.LANCZOS)
        rgb = np.asarray(image, dtype=np.float64) / 255.0
        hsv = np.asarray(image.convert("HSV"), dtype=np.float64) / 255.0
    values, names = [], []

    def add(name, value):
        names.append(name)
        values.append(float(value))

    for space, array in (("rgb", rgb), ("hsv", hsv)):
        for channel in range(3):
            data = array[:, :, channel]
            hist = np.histogram(data, bins=8, range=(0, 1))[0].astype(float)
            hist /= hist.sum()
            for index, fraction in enumerate(hist):
                add(f"{space}_{channel}_hist_{index}", fraction)
            add(f"{space}_{channel}_mean", data.mean())
            add(f"{space}_{channel}_std", data.std())
    colors = np.floor(rgb * 7).astype(int)
    color_codes = colors[:, :, 0] * 64 + colors[:, :, 1] * 8 + colors[:, :, 2]
    fractions = np.bincount(color_codes.ravel(), minlength=512).astype(float)
    fractions /= fractions.sum()
    positive = fractions[fractions > 0]
    add("color_entropy", -(positive * np.log2(positive)).sum())
    add("occupied_color_bins_fraction", len(positive) / 512)
    gray = rgb @ np.array([0.299, 0.587, 0.114])
    gy, gx = np.gradient(gray)
    gradient = np.hypot(gx, gy)
    edge = gradient > 0.08
    foreground = np.max(1 - rgb, axis=2) > (30 / 255)
    add("edge_density", edge.mean())
    add("gradient_mean", gradient.mean())
    add("gradient_std", gradient.std())
    add("foreground_coverage", foreground.mean())
    core = gray[1:-1, 1:-1]
    laplacian = gray[:-2, 1:-1] + gray[2:, 1:-1] + gray[1:-1, :-2] + gray[1:-1, 2:] - 4 * core
    add("laplacian_variance", laplacian.var())
    # 8-neighbor local binary pattern histogram, 16 fixed bins.
    lbp = np.zeros(core.shape, dtype=np.uint8)
    for bit, (dy, dx) in enumerate(((-1,-1),(-1,0),(-1,1),(0,1),(1,1),(1,0),(1,-1),(0,-1))):
        neighbor = gray[1 + dy:gray.shape[0] - 1 + dy, 1 + dx:gray.shape[1] - 1 + dx]
        lbp |= (neighbor >= core).astype(np.uint8) << bit
    for index, value in enumerate(np.histogram(lbp, bins=16, range=(0,256))[0] / lbp.size):
        add(f"lbp_hist_{index}", value)
    for y, ys in enumerate(np.array_split(np.arange(gray.shape[0]), 3)):
        for x, xs in enumerate(np.array_split(np.arange(gray.shape[1]), 3)):
            region = np.ix_(ys, xs)
            add(f"grid_{y}_{x}_foreground", foreground[region].mean())
            add(f"grid_{y}_{x}_edge", edge[region].mean())
            add(f"grid_{y}_{x}_saturation", hsv[:, :, 1][region].mean())
    if foreground.any():
        yy, xx = np.nonzero(foreground)
        add("foreground_centroid_x", (xx / max(1, gray.shape[1] - 1)).mean())
        add("foreground_centroid_y", (yy / max(1, gray.shape[0] - 1)).mean())
    else:
        add("foreground_centroid_x", 0.5)
        add("foreground_centroid_y", 0.5)
    output = np.asarray(values, dtype=np.float64)
    if not np.isfinite(output).all():
        raise ValueError(f"Nonfinite features for {path.name}")
    return output, names


def metrics(target, prediction, factors):
    error = prediction - target
    per_factor = {}
    defined_r2 = []
    for index, factor in enumerate(factors):
        denominator = np.square(target[:, index] - target[:, index].mean()).sum()
        r2 = float(1 - np.square(error[:, index]).sum() / denominator) if denominator > 0 and len(target) > 1 else None
        if r2 is not None:
            defined_r2.append(r2)
        per_factor[factor] = {"mae": float(np.abs(error[:, index]).mean()), "rmse": float(np.sqrt(np.square(error[:, index]).mean())), "r2": r2}
    return {"overall": {"mae": float(np.abs(error).mean()), "rmse": float(np.sqrt(np.square(error).mean())), "r2": float(np.mean(defined_r2)) if defined_r2 else None}, "per_factor": per_factor}


def main():
    started = time.perf_counter()
    report = {"seed": SEED, "created_at_utc": datetime.now(timezone.utc).isoformat(), "selection_metric": "lowest validation MAE; ties prefer shallower trees and larger leaves", "r2_definition": "Per-factor null for constant targets; overall uniform mean of defined factor R2 values. RMSE is pooled across samples/factors.", "test_accessed": False, "versions": {name: version(name) for name in ("numpy", "Pillow", "scikit-learn", "joblib")}, "activities": {}}
    fingerprints = {}
    for activity, factors in ACTIVITY_FACTORS.items():
        activity_start = time.perf_counter()
        datasets, matrices, targets, schema = {}, {}, {}, None
        for split in ("train", "val"):
            csv_path = AI_ROOT / "data" / "splits" / activity / f"{split}.csv"
            fingerprints[str(csv_path.relative_to(PROJECT_ROOT))] = digest(csv_path)
            dataset = SmartPlayImageDataset(csv_path, activity)
            datasets[split] = dataset
            features = []
            for row in dataset.rows:
                path = PROJECT_ROOT / row["image_path"]
                fingerprints[row["image_path"]] = digest(path)
                vector, names = extract_features(path)
                if schema is not None and names != schema:
                    raise ValueError("Feature schema mismatch")
                schema = names
                features.append(vector)
            matrices[split] = np.stack(features)
            targets[split] = np.array([[int(row[f]) for f in factors] for row in dataset.rows], dtype=float)
        assert not ({r['student_id'] for r in datasets['train'].rows} & {r['student_id'] for r in datasets['val'].rows})
        first_path = PROJECT_ROOT / datasets['train'].rows[0]['image_path']
        assert np.array_equal(extract_features(first_path)[0], matrices['train'][0])
        means = targets['train'].mean(axis=0)
        mean_prediction = np.tile(means, (len(targets['val']), 1))
        search = []
        best = None
        for params in ParameterGrid({"n_estimators": [200], "max_depth": [3, 6, None], "min_samples_leaf": [2, 4, 8], "max_features": [0.5, 1.0]}):
            model = RandomForestRegressor(**params, random_state=SEED, n_jobs=1)
            model.fit(matrices['train'], targets['train'])
            predicted = np.clip(model.predict(matrices['val']), 1, 4)
            score = metrics(targets['val'], predicted, factors)
            search.append({"parameters": params, "validation_mae": score['overall']['mae']})
            rank = (score['overall']['mae'], params['max_depth'] or 1000, -params['min_samples_leaf'])
            if best is None or rank < best[0]:
                best = (rank, model, predicted, score, params)
        _, forest, prediction, forest_metrics, selected = best
        bundle = {"activity": activity, "factors": factors, "mean_scores": means, "random_forest": forest, "feature_names": schema, "feature_version": 1, "seed": SEED, "selected_parameters": selected, "source_sha256": {k: v for k,v in fingerprints.items() if f'/{activity}/' in k}, "versions": report['versions'], "score_range": [1,4]}
        model_path = AI_ROOT / "models" / f"{activity}_baselines.joblib"
        joblib.dump(bundle, model_path)
        restored = joblib.load(model_path)
        assert np.array_equal(np.clip(restored['random_forest'].predict(matrices['val']),1,4), prediction)
        result = {"training_samples": len(targets['train']), "validation_samples": len(targets['val']), "feature_count": len(schema), "mean_scores": means.tolist(), "mean_predictor": metrics(targets['val'], mean_prediction, factors), "random_forest": forest_metrics, "selected_parameters": selected, "hyperparameter_search": search, "model_path": str(model_path.relative_to(PROJECT_ROOT)), "validation_predictions": [{"image_id": row['image_id'], "target": targets['val'][i].tolist(), "mean_prediction": mean_prediction[i].tolist(), "forest_prediction": prediction[i].tolist()} for i,row in enumerate(datasets['val'].rows)], "duration_seconds": time.perf_counter()-activity_start}
        report['activities'][activity] = result
        print(activity, json.dumps({k:result[k] for k in ('feature_count','mean_predictor','random_forest','selected_parameters','duration_seconds')}), flush=True)
    for path, original_hash in fingerprints.items():
        assert digest(PROJECT_ROOT / path) == original_hash, f"Source changed: {path}"
    report['source_sha256'] = fingerprints
    report['source_integrity_verified'] = True
    report['duration_seconds'] = time.perf_counter()-started
    report['limitations'] = ["Validation was used for model selection; reported validation performance is not an independent final estimate.", "Small validation samples and sparse score levels limit reliability; R2 may be negative.", "Foreground/color/texture features can reflect camera, paper and background differences."]
    destination = AI_ROOT / 'results' / 'baseline_validation_results.json'
    destination.write_text(json.dumps(report, indent=2, allow_nan=False)+'\n', encoding='utf-8')
    print('total_seconds', report['duration_seconds'], flush=True)


if __name__ == '__main__':
    main()
